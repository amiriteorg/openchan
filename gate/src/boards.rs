//! Board creation from the openchan app.
//!
//! jschan only lets its own staff accounts create boards. Signed-in openchan
//! accounts create them through the gate instead: it validates the request,
//! applies a per-account quota and rate limit, then talks to jschan with the
//! site admin's session (credentials from JSCHAN_ADMIN_USER / _PASSWORD, never
//! sent to the browser). Ownership is recorded in the accounts database.

use std::sync::Mutex;
use std::time::Duration;

use axum::body::Body;
use axum::http::{header, HeaderMap, HeaderValue, Method, Request, StatusCode};
use http_body_util::BodyExt;
use hyper_util::client::legacy::{connect::HttpConnector, Client};
use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
use serde::Deserialize;
use serde_json::{json, Value};

const RESERVED: &[&str] = &[
    "api",
    "auth",
    "feed",
    "account",
    "file",
    "css",
    "js",
    "forms",
    "captcha",
    "randombanner",
    "socket",
    "overboard",
    "boards",
    "news",
    "rules",
    "faq",
    "login",
    "register",
    "create",
    "logout",
    "mypermissions",
    "csrf",
    "globalmanage",
    "static",
    "banner",
    "flag",
    "asset",
    "gate",
    "index",
    "catalog",
    "thread",
    "manage",
    "admin",
    "mod",
    "openchan",
    "www",
];

pub struct JschanAdmin {
    upstream: String,
    user: String,
    password: String,
    session: Mutex<Option<String>>,
}

#[derive(Deserialize)]
pub struct NewBoard {
    uri: String,
    name: String,
    #[serde(default)]
    description: String,
}

/// application/x-www-form-urlencoded: everything but RFC 3986 unreserved characters.
const FORM: &AsciiSet = &NON_ALPHANUMERIC.remove(b'-').remove(b'_').remove(b'.').remove(b'~');

fn enc(pairs: &[(&str, &str)]) -> String {
    pairs
        .iter()
        .map(|(k, v)| format!("{}={}", utf8_percent_encode(k, FORM), utf8_percent_encode(v, FORM)))
        .collect::<Vec<_>>()
        .join("&")
}

impl JschanAdmin {
    pub fn from_env(upstream: &str) -> Option<Self> {
        let password = std::env::var("JSCHAN_ADMIN_PASSWORD").ok().filter(|p| !p.is_empty())?;
        let user = std::env::var("JSCHAN_ADMIN_USER").unwrap_or_else(|_| "admin".into());
        Some(Self::new(upstream, &user, &password))
    }

    pub fn new(upstream: &str, user: &str, password: &str) -> Self {
        JschanAdmin {
            upstream: upstream.to_string(),
            user: user.to_string(),
            password: password.to_string(),
            session: Mutex::new(None),
        }
    }

    async fn call(
        &self,
        client: &Client<HttpConnector, Body>,
        method: Method,
        path: &str,
        form: Option<String>,
        cookie: Option<&str>,
        referer: &str,
    ) -> Result<(StatusCode, HeaderMap, Value), String> {
        let mut b = Request::builder()
            .method(method)
            .uri(format!("http://{}{}", self.upstream, path))
            .header(header::HOST, "openchan.app")
            .header(header::ACCEPT, "application/json")
            .header(header::REFERER, format!("https://openchan.app{referer}"))
            // jschan answers form posts with JSON (not an HTML page) when this is set
            .header("x-using-xhr", "1")
            .header("x-forwarded-proto", "https")
            .header("x-real-ip", "fd00::a")
            .header("x-country-code", "XX");
        if let Some(c) = cookie {
            b = b.header(header::COOKIE, c);
        }
        let body = match form {
            Some(f) => {
                b = b.header(header::CONTENT_TYPE, "application/x-www-form-urlencoded");
                Body::from(f)
            }
            None => Body::empty(),
        };
        let res = tokio::time::timeout(Duration::from_secs(10), client.request(b.body(body).unwrap()))
            .await
            .map_err(|_| "board service timed out".to_string())?
            .map_err(|e| e.to_string())?;
        let status = res.status();
        let headers = res.headers().clone();
        let bytes = tokio::time::timeout(Duration::from_secs(10), res.into_body().collect())
            .await
            .map_err(|_| "board service timed out".to_string())?
            .map_err(|e| e.to_string())?
            .to_bytes();
        let v = serde_json::from_slice::<Value>(&bytes).unwrap_or(Value::Null);
        Ok((status, headers, v))
    }

    async fn login(&self, client: &Client<HttpConnector, Body>) -> Result<String, String> {
        let form = enc(&[("username", &self.user), ("password", &self.password)]);
        let (_, headers, _) = self
            .call(client, Method::POST, "/forms/login", Some(form), None, "/login.html")
            .await?;
        let sid = headers
            .get_all(header::SET_COOKIE)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .find(|c| c.starts_with("connect.sid="))
            .and_then(|c| c.split(';').next())
            .map(str::to_string)
            .ok_or_else(|| "board service sign-in failed".to_string())?;
        *self.session.lock().unwrap() = Some(sid.clone());
        Ok(sid)
    }

    async fn csrf(&self, client: &Client<HttpConnector, Body>, sid: &str) -> Option<String> {
        let (_, _, v) = self
            .call(client, Method::GET, "/csrf.json", None, Some(sid), "/create.html")
            .await
            .ok()?;
        v.get("token").and_then(|t| t.as_str()).map(str::to_string)
    }

    /// The cached session on the first try, a fresh sign-in after that.
    async fn sid(&self, client: &Client<HttpConnector, Body>, attempt: u8) -> Result<String, (StatusCode, String)> {
        let cached = self.session.lock().unwrap().clone();
        match cached {
            Some(s) if attempt == 0 => Ok(s),
            _ => self.login(client).await.map_err(|e| (StatusCode::BAD_GATEWAY, e)),
        }
    }

    fn drop_session(&self) {
        *self.session.lock().unwrap() = None;
    }

    #[cfg(test)]
    pub fn set_session(&self, sid: &str) {
        *self.session.lock().unwrap() = Some(sid.to_string());
    }

    /// GET a staff-only JSON page with the admin session.
    pub async fn get_json(
        &self,
        client: &Client<HttpConnector, Body>,
        path: &str,
    ) -> Result<Value, (StatusCode, String)> {
        for attempt in 0..2 {
            let sid = self.sid(client, attempt).await?;
            let (status, headers, v) = self
                .call(client, Method::GET, path, None, Some(&sid), "/globalmanage/recent.html")
                .await
                .map_err(|e| (StatusCode::BAD_GATEWAY, e))?;
            if lapsed(status, &headers) {
                self.drop_session();
                continue;
            }
            if status.is_success() && !v.is_null() {
                return Ok(v);
            }
            if status == StatusCode::NOT_FOUND {
                return Err((StatusCode::NOT_FOUND, "Not found.".into()));
            }
            return Err((
                StatusCode::BAD_GATEWAY,
                message(&v).unwrap_or_else(|| "Board service error.".into()),
            ));
        }
        Err((StatusCode::BAD_GATEWAY, "Board service unavailable.".into()))
    }

    /// GET a public JSON page (no session).
    pub async fn get_public(&self, client: &Client<HttpConnector, Body>, path: &str) -> Option<Value> {
        let (status, _, v) = self.call(client, Method::GET, path, None, None, "/").await.ok()?;
        (status.is_success() && !v.is_null()).then_some(v)
    }

    /// POST a form with the admin session and a CSRF token. Returns jschan's
    /// status and JSON body; a lapsed session is signed in again once.
    pub async fn post_form(
        &self,
        client: &Client<HttpConnector, Body>,
        path: &str,
        fields: &[(&str, &str)],
        referer: &str,
    ) -> Result<(StatusCode, Value), (StatusCode, String)> {
        for attempt in 0..2 {
            let sid = self.sid(client, attempt).await?;
            let Some(token) = self.csrf(client, &sid).await else {
                self.drop_session();
                continue;
            };
            let mut pairs = vec![("_csrf", token.as_str())];
            pairs.extend_from_slice(fields);
            let (status, headers, v) = self
                .call(client, Method::POST, path, Some(enc(&pairs)), Some(&sid), referer)
                .await
                .map_err(|e| (StatusCode::BAD_GATEWAY, e))?;
            if lapsed(status, &headers) {
                self.drop_session();
                continue;
            }
            return Ok((status, v));
        }
        Err((StatusCode::BAD_GATEWAY, "Board service unavailable.".into()))
    }

    /// Returns Ok(uri) or Err((status, message)).
    pub async fn create(
        &self,
        client: &Client<HttpConnector, Body>,
        nb: &NewBoard,
    ) -> Result<String, (StatusCode, String)> {
        let uri = nb.uri.trim().to_ascii_lowercase();
        if uri.is_empty() || uri.len() > 16 || !uri.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit()) {
            return Err((
                StatusCode::BAD_REQUEST,
                "Board address: 1–16 letters or numbers.".into(),
            ));
        }
        if RESERVED.contains(&uri.as_str()) {
            return Err((StatusCode::BAD_REQUEST, "That address is reserved.".into()));
        }
        let name: String = nb.name.trim().chars().take(50).collect();
        if name.is_empty() {
            return Err((StatusCode::BAD_REQUEST, "Give the board a name.".into()));
        }
        let description: String = nb.description.trim().chars().take(100).collect();
        let form = [
            ("uri", uri.as_str()),
            ("name", name.as_str()),
            ("description", description.as_str()),
        ];
        let (status, v) = self.post_form(client, "/forms/create", &form, "/create.html").await?;
        // success is a redirect to the new board
        if status.is_success() || status.is_redirection() {
            return Ok(uri);
        }
        if status == StatusCode::CONFLICT {
            return Err((StatusCode::CONFLICT, "That board address is taken.".into()));
        }
        let msg = message(&v).unwrap_or_else(|| "Could not create the board.".into());
        Err((StatusCode::BAD_REQUEST, msg))
    }
}

/// jschan sends a signed-out session to the login page, and a stale CSRF
/// secret answers 403.
fn lapsed(status: StatusCode, headers: &HeaderMap) -> bool {
    let to_login = headers
        .get(header::LOCATION)
        .and_then(|l| l.to_str().ok())
        .is_some_and(|l| l.contains("login"));
    status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN || (status.is_redirection() && to_login)
}

/// The human message in a jschan JSON reply: `message`, `messages[]`, `errors[]` or `error`.
pub fn message(v: &Value) -> Option<String> {
    let list = |k: &str| {
        v.get(k)
            .and_then(|m| m.as_array())
            .map(|a| a.iter().filter_map(|m| m.as_str()).collect::<Vec<_>>().join("; "))
    };
    v.get("message")
        .and_then(|m| m.as_str())
        .map(str::to_string)
        .or_else(|| list("messages"))
        .or_else(|| list("errors"))
        .or_else(|| v.get("error").and_then(|m| m.as_str()).map(str::to_string))
        .filter(|m| !m.is_empty())
}

pub fn json_response(status: StatusCode, v: Value) -> axum::response::Response {
    let mut r = axum::response::Response::new(Body::from(v.to_string()));
    *r.status_mut() = status;
    r.headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
    r.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    r
}

pub fn err(status: StatusCode, msg: &str) -> axum::response::Response {
    json_response(status, json!({ "error": msg }))
}
