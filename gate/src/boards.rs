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
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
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

fn enc(pairs: &[(&str, &str)]) -> String {
    pairs
        .iter()
        .map(|(k, v)| {
            format!(
                "{}={}",
                utf8_percent_encode(k, NON_ALPHANUMERIC),
                utf8_percent_encode(v, NON_ALPHANUMERIC)
            )
        })
        .collect::<Vec<_>>()
        .join("&")
}

impl JschanAdmin {
    pub fn from_env(upstream: &str) -> Option<Self> {
        let password = std::env::var("JSCHAN_ADMIN_PASSWORD").ok().filter(|p| !p.is_empty())?;
        Some(JschanAdmin {
            upstream: upstream.to_string(),
            user: std::env::var("JSCHAN_ADMIN_USER").unwrap_or_else(|_| "admin".into()),
            password,
            session: Mutex::new(None),
        })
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
        let bytes = res.into_body().collect().await.map_err(|e| e.to_string())?.to_bytes();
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

        for attempt in 0..2 {
            let cached = self.session.lock().unwrap().clone();
            let sid = match cached {
                Some(s) if attempt == 0 => s,
                _ => self.login(client).await.map_err(|e| (StatusCode::BAD_GATEWAY, e))?,
            };
            let Some(token) = self.csrf(client, &sid).await else {
                *self.session.lock().unwrap() = None;
                continue;
            };
            let form = enc(&[
                ("_csrf", &token),
                ("uri", &uri),
                ("name", &name),
                ("description", &description),
            ]);
            let (status, headers, v) = self
                .call(
                    client,
                    Method::POST,
                    "/forms/create",
                    Some(form),
                    Some(&sid),
                    "/create.html",
                )
                .await
                .map_err(|e| (StatusCode::BAD_GATEWAY, e))?;
            let location = headers
                .get(header::LOCATION)
                .and_then(|l| l.to_str().ok())
                .unwrap_or("");
            if status.is_success() || (status.is_redirection() && !location.contains("login")) {
                return Ok(uri);
            }
            if status == StatusCode::CONFLICT {
                return Err((StatusCode::CONFLICT, "That board address is taken.".into()));
            }
            if status.is_redirection() || status == StatusCode::FORBIDDEN {
                // session expired: sign in again once
                *self.session.lock().unwrap() = None;
                continue;
            }
            let msg = v
                .get("message")
                .and_then(|m| m.as_str())
                .or_else(|| v.get("messages").and_then(|m| m.get(0)).and_then(|m| m.as_str()))
                .unwrap_or("Could not create the board.");
            return Err((StatusCode::BAD_REQUEST, msg.to_string()));
        }
        Err((StatusCode::BAD_GATEWAY, "Board service unavailable.".into()))
    }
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
