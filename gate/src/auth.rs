//! Optional anonymous accounts: passkeys (WebAuthn) and/or username + password.
//!
//! * No email, no IP, no profile. An account only syncs the user's Saved list
//!   and preferences; posting stays anonymous and is never linked to it.
//! * Passwords: Argon2id (m=19 MiB, t=2, p=1 — OWASP baseline), per-user salt.
//!   Unknown usernames are verified against a dummy hash so timing is flat.
//! * Passkeys: webauthn-rs (user verification required), counters updated.
//! * Sessions: 256-bit random token in an HttpOnly/Secure/SameSite=Lax cookie;
//!   only its SHA-256 is stored. 30-day lifetime.
//! * Every state-changing request must be JSON with a same-site Origin, and is
//!   rate limited per network cell. Password guesses are capped per (username,
//!   cell) with a looser per-username backstop, so nobody can lock an owner out
//!   from another network. Passkeys can't be guessed, so passkey sign-in only
//!   has the per-cell limit and stays open when passwords are locked. Anubis
//!   (proof-of-work) sits in front of the sign-up / sign-in endpoints.
//! * Admins (GATE_ADMIN_USERS) are matched by username, so those names can't
//!   be registered through the API: the admin account is created once with
//!   GATE_ADMIN_BOOTSTRAP=1 set, which is then removed. Otherwise an unclaimed
//!   (or deleted) admin name would be free for anyone to take.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use argon2::password_hash::{rand_core::OsRng as PwRng, PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use argon2::{Algorithm, Argon2, Params, Version};
use axum::body::Body;
use axum::extract::Request;
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use rand::RngCore;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use webauthn_rs::prelude::*;

const COOKIE: &str = "oc_session";
const SESSION_DAYS: i64 = 30;
const PENDING_TTL: Duration = Duration::from_secs(300);
/// Password sign-in: tries per (username, cell), and per username overall.
const LOGIN_PER_CELL: usize = 10;
const LOGIN_PER_USER: usize = 100;
const LOGIN_WINDOW: Duration = Duration::from_secs(900);
const RESERVED: &[&str] = &[
    "admin",
    "administrator",
    "root",
    "mod",
    "mods",
    "moderator",
    "openchan",
    "ochan",
    "anonymous",
    "anon",
    "system",
    "staff",
    "support",
    "jschan",
];

struct PendingReg {
    at: Instant,
    host: String,
    user_id: Uuid,
    username: String,
    existing: bool,
    state: PasskeyRegistration,
}

struct PendingAuth {
    at: Instant,
    host: String,
    user_id: String,
    state: PasskeyAuthentication,
}

pub struct Auth {
    db: Mutex<Connection>,
    rps: HashMap<String, Webauthn>,
    allowed_origins: Vec<String>,
    pending_reg: Mutex<HashMap<String, PendingReg>>,
    pending_auth: Mutex<HashMap<String, PendingAuth>>,
    limits: Mutex<HashMap<String, Vec<Instant>>>,
    dummy_hash: String,
    admins: Vec<String>,
    /// GATE_ADMIN_BOOTSTRAP=1: admin-listed names may be registered.
    admin_bootstrap: bool,
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn random_hex(n: usize) -> String {
    let mut b = vec![0u8; n];
    rand::rngs::OsRng.fill_bytes(&mut b);
    hex::encode(b)
}

fn sha_hex(s: &str) -> String {
    hex::encode(Sha256::digest(s.as_bytes()))
}

fn argon() -> Argon2<'static> {
    Argon2::new(
        Algorithm::Argon2id,
        Version::V0x13,
        Params::new(19 * 1024, 2, 1, None).expect("argon2 params"),
    )
}

fn hash_password(pw: &str) -> String {
    let salt = SaltString::generate(&mut PwRng);
    argon()
        .hash_password(pw.as_bytes(), &salt)
        .expect("argon2 hash")
        .to_string()
}

fn verify_password(pw: &str, phc: &str) -> bool {
    PasswordHash::new(phc)
        .map(|h| argon().verify_password(pw.as_bytes(), &h).is_ok())
        .unwrap_or(false)
}

fn json_res(status: StatusCode, v: Value) -> Response {
    let mut r = (status, v.to_string()).into_response();
    r.headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
    r.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    r
}
fn ok(v: Value) -> Response {
    json_res(StatusCode::OK, v)
}
fn fail(status: StatusCode, msg: &str) -> Response {
    json_res(status, json!({ "error": msg }))
}

fn session_cookie(token: &str) -> HeaderValue {
    HeaderValue::from_str(&format!(
        "{COOKIE}={token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age={}",
        SESSION_DAYS * 86400
    ))
    .unwrap()
}
fn clear_cookie() -> HeaderValue {
    HeaderValue::from_static("oc_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0")
}

pub fn read_cookie(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .find_map(|c| {
            c.split(';').find_map(|kv| {
                let (k, v) = kv.trim().split_once('=')?;
                (k == name).then(|| v.to_string())
            })
        })
}

fn valid_username(u: &str) -> Result<String, &'static str> {
    let u = u.trim().to_ascii_lowercase();
    if u.len() < 3
        || u.len() > 24
        || !u
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
    {
        return Err("Usernames are 3–24 characters: a–z, 0–9 and _.");
    }
    if RESERVED.contains(&u.as_str()) {
        return Err("That username is reserved.");
    }
    Ok(u)
}

fn valid_password(pw: &str, username: &str) -> Result<(), &'static str> {
    let n = pw.chars().count();
    if n < 10 {
        return Err("Use at least 10 characters.");
    }
    if n > 256 {
        return Err("That password is too long.");
    }
    if pw.to_ascii_lowercase().contains(username) {
        return Err("Don't put your username in your password.");
    }
    Ok(())
}

impl Auth {
    pub fn open(db_path: &Path, hosts: &[&str]) -> anyhow_like::Result<Arc<Self>> {
        let admins = std::env::var("GATE_ADMIN_USERS")
            .unwrap_or_default()
            .split(',')
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty())
            .collect();
        let bootstrap = std::env::var("GATE_ADMIN_BOOTSTRAP").is_ok_and(|v| v == "1");
        if bootstrap {
            tracing::warn!(
                "GATE_ADMIN_BOOTSTRAP is set: admin names can be registered; unset it once the admin account exists"
            );
        }
        let me = Arc::new(Self::build(Connection::open(db_path)?, hosts, admins, bootstrap)?);
        let sweeper = me.clone();
        tokio::spawn(async move {
            let mut t = tokio::time::interval(Duration::from_secs(600));
            loop {
                t.tick().await;
                sweeper.sweep();
            }
        });
        Ok(me)
    }

    fn build(
        conn: Connection,
        hosts: &[&str],
        admins: Vec<String>,
        admin_bootstrap: bool,
    ) -> anyhow_like::Result<Self> {
        conn.execute_batch(
            "PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA synchronous=NORMAL;
             CREATE TABLE IF NOT EXISTS users(
               id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, pw_hash TEXT,
               created INTEGER NOT NULL, saved TEXT NOT NULL DEFAULT '[]', prefs TEXT NOT NULL DEFAULT '{}');
             CREATE TABLE IF NOT EXISTS passkeys(
               id INTEGER PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
               cred_id TEXT NOT NULL UNIQUE, data TEXT NOT NULL, name TEXT NOT NULL,
               created INTEGER NOT NULL, last_used INTEGER);
             CREATE TABLE IF NOT EXISTS sessions(
               token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
               created INTEGER NOT NULL, expires INTEGER NOT NULL);
             CREATE TABLE IF NOT EXISTS boards(
               uri TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
               created INTEGER NOT NULL);
             CREATE INDEX IF NOT EXISTS passkeys_user ON passkeys(user_id);
             CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);",
        )?;
        let mut rps = HashMap::new();
        let mut allowed_origins = Vec::new();
        for host in hosts {
            let origin = Url::parse(&format!("https://{host}")).map_err(|e| anyhow_like::Error(e.to_string()))?;
            let rp = WebauthnBuilder::new(host, &origin)
                .map_err(|e| anyhow_like::Error(e.to_string()))?
                .rp_name("openchan")
                .build()
                .map_err(|e| anyhow_like::Error(e.to_string()))?;
            rps.insert(host.to_string(), rp);
            allowed_origins.push(format!("https://{host}"));
        }
        Ok(Auth {
            db: Mutex::new(conn),
            rps,
            allowed_origins,
            pending_reg: Mutex::new(HashMap::new()),
            pending_auth: Mutex::new(HashMap::new()),
            limits: Mutex::new(HashMap::new()),
            dummy_hash: hash_password(&random_hex(16)),
            admins,
            admin_bootstrap,
        })
    }

    fn sweep(&self) {
        let _ = self
            .db
            .lock()
            .unwrap()
            .execute("DELETE FROM sessions WHERE expires < ?1", params![now()]);
        self.pending_reg
            .lock()
            .unwrap()
            .retain(|_, p| p.at.elapsed() < PENDING_TTL);
        self.pending_auth
            .lock()
            .unwrap()
            .retain(|_, p| p.at.elapsed() < PENDING_TTL);
        self.limits
            .lock()
            .unwrap()
            .retain(|_, v| v.last().is_some_and(|t| t.elapsed() < Duration::from_secs(3600)));
    }

    /// Sliding-window limiter. Returns false when the key is over budget.
    pub fn allow(&self, key: &str, max: usize, window: Duration) -> bool {
        let mut m = self.limits.lock().unwrap();
        let v = m.entry(key.to_string()).or_default();
        v.retain(|t| t.elapsed() < window);
        if v.len() >= max {
            return false;
        }
        v.push(Instant::now());
        true
    }

    /// Charge one hit to every key, or to none if any is over its budget.
    /// Charging up front means a burst of parallel guesses can't all slip in
    /// before the first failure is counted.
    fn allow_all(&self, keys: &[(&str, usize)], window: Duration) -> bool {
        let mut m = self.limits.lock().unwrap();
        for (k, max) in keys {
            let v = m.entry(k.to_string()).or_default();
            v.retain(|t| t.elapsed() < window);
            if v.len() >= *max {
                return false;
            }
        }
        for (k, _) in keys {
            m.entry(k.to_string()).or_default().push(Instant::now());
        }
        true
    }

    /// Give back the latest hit on a key (a try that turned out fine).
    fn refund(&self, key: &str) {
        if let Some(v) = self.limits.lock().unwrap().get_mut(key) {
            v.pop();
        }
    }

    fn login_keys(username: &str, cell: &str) -> (String, String) {
        (format!("pw-cell:{cell}:{username}"), format!("pw-user:{username}"))
    }

    /// One password try for `username` from `cell`. Only failures should
    /// count, so a correct password is refunded with `login_ok`.
    fn login_allowed(&self, username: &str, cell: &str) -> bool {
        let (c, u) = Self::login_keys(username, cell);
        self.allow_all(&[(&c, LOGIN_PER_CELL), (&u, LOGIN_PER_USER)], LOGIN_WINDOW)
    }

    fn login_ok(&self, username: &str, cell: &str) {
        let (c, u) = Self::login_keys(username, cell);
        self.refund(&c);
        self.refund(&u);
    }

    /// A new account may take this name: free, and not an admin name (unless
    /// bootstrapping). Callers answer "taken" either way, so the admin list
    /// isn't revealed.
    fn name_open(&self, username: &str) -> bool {
        (self.admin_bootstrap || !self.is_admin_name(username)) && !self.username_taken(username)
    }

    fn rp(&self, host: &str) -> Option<&Webauthn> {
        self.rps.get(host).or_else(|| self.rps.values().next())
    }

    fn session_user(&self, headers: &HeaderMap) -> Option<(String, String)> {
        let token = read_cookie(headers, COOKIE)?;
        if token.len() != 64 {
            return None;
        }
        let db = self.db.lock().unwrap();
        db.query_row(
            "SELECT u.id, u.username FROM sessions s JOIN users u ON u.id = s.user_id
             WHERE s.token_hash = ?1 AND s.expires > ?2",
            params![sha_hex(&token), now()],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .ok()
        .flatten()
    }

    /// (user id, username) of the signed-in account, if any.
    pub fn whoami(&self, headers: &HeaderMap) -> Option<(String, String)> {
        self.session_user(headers)
    }

    pub fn is_admin_name(&self, name: &str) -> bool {
        self.admins.iter().any(|a| a == name)
    }

    pub fn boards_owned(&self, user_id: &str) -> i64 {
        self.db
            .lock()
            .unwrap()
            .query_row(
                "SELECT COUNT(*) FROM boards WHERE user_id = ?1",
                params![user_id],
                |r| r.get(0),
            )
            .unwrap_or(0)
    }

    pub fn record_board(&self, uri: &str, user_id: &str) {
        let _ = self.db.lock().unwrap().execute(
            "INSERT OR IGNORE INTO boards(uri, user_id, created) VALUES(?1, ?2, ?3)",
            params![uri, user_id, now()],
        );
    }

    /// Signed-in account listed in GATE_ADMIN_USERS.
    pub fn is_admin(&self, headers: &HeaderMap) -> bool {
        self.session_user(headers)
            .is_some_and(|(_, name)| self.admins.iter().any(|a| a == &name))
    }

    fn new_session(&self, user_id: &str) -> String {
        let token = random_hex(32);
        let t = now();
        let _ = self.db.lock().unwrap().execute(
            "INSERT INTO sessions(token_hash, user_id, created, expires) VALUES(?1, ?2, ?3, ?4)",
            params![sha_hex(&token), user_id, t, t + SESSION_DAYS * 86400],
        );
        token
    }

    fn username_taken(&self, username: &str) -> bool {
        self.db
            .lock()
            .unwrap()
            .query_row("SELECT 1 FROM users WHERE username = ?1", params![username], |_| Ok(()))
            .optional()
            .ok()
            .flatten()
            .is_some()
    }

    fn create_user(&self, id: &str, username: &str, pw_hash: Option<&str>) -> rusqlite::Result<()> {
        self.db.lock().unwrap().execute(
            "INSERT INTO users(id, username, pw_hash, created) VALUES(?1, ?2, ?3, ?4)",
            params![id, username, pw_hash, now()],
        )?;
        Ok(())
    }

    fn passkeys_of(&self, user_id: &str) -> Vec<(i64, Passkey)> {
        let db = self.db.lock().unwrap();
        let mut st = match db.prepare("SELECT id, data FROM passkeys WHERE user_id = ?1") {
            Ok(s) => s,
            Err(_) => return vec![],
        };
        st.query_map(params![user_id], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))
            .map(|rows| {
                rows.filter_map(|r| r.ok())
                    .filter_map(|(id, d)| serde_json::from_str::<Passkey>(&d).ok().map(|p| (id, p)))
                    .collect()
            })
            .unwrap_or_default()
    }

    fn me_json(&self, user_id: &str) -> Value {
        let db = self.db.lock().unwrap();
        let user = db
            .query_row(
                "SELECT username, created, pw_hash IS NOT NULL FROM users WHERE id = ?1",
                params![user_id],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, bool>(2)?)),
            )
            .optional()
            .ok()
            .flatten();
        let Some((username, created, has_pw)) = user else {
            return json!({ "user": null });
        };
        let mut st = db
            .prepare("SELECT id, name, created, last_used FROM passkeys WHERE user_id = ?1 ORDER BY created")
            .unwrap();
        let keys: Vec<Value> = st
            .query_map(params![user_id], |r| {
                Ok(json!({ "id": r.get::<_, i64>(0)?, "name": r.get::<_, String>(1)?, "created": r.get::<_, i64>(2)?, "lastUsed": r.get::<_, Option<i64>>(3)? }))
            })
            .map(|rows| rows.filter_map(|r| r.ok()).collect())
            .unwrap_or_default();
        let admin = self.is_admin_name(&username);
        json!({ "user": { "username": username, "created": created, "hasPassword": has_pw, "admin": admin, "passkeys": keys } })
    }

    /// CSRF rule for writes: a JSON body sent from one of our origins.
    pub fn same_site_json(&self, headers: &HeaderMap) -> bool {
        let origin_ok = headers
            .get(header::ORIGIN)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|o| self.allowed_origins.iter().any(|a| a == o));
        let json_ok = headers
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|c| c.starts_with("application/json"));
        origin_ok && json_ok
    }

    #[cfg(test)]
    pub fn for_tests(admins: &[&str]) -> Arc<Self> {
        let admins = admins.iter().map(|s| s.to_string()).collect();
        Arc::new(Self::build(Connection::open_in_memory().unwrap(), &["openchan.app"], admins, true).unwrap())
    }

    /// Test helper: an account plus a session; returns the Cookie header value.
    #[cfg(test)]
    pub fn test_cookie(&self, username: &str) -> String {
        let id = Uuid::new_v4().to_string();
        self.create_user(&id, username, None).unwrap();
        format!("{COOKIE}={}", self.new_session(&id))
    }
}

/* ----------------------------- request handling ----------------------------- */

#[derive(Deserialize)]
struct Creds {
    username: String,
    password: String,
}
#[derive(Deserialize)]
struct UsernameOnly {
    #[serde(default)]
    username: String,
}
#[derive(Deserialize)]
struct RegFinish {
    state: String,
    credential: RegisterPublicKeyCredential,
    #[serde(default)]
    name: String,
}
#[derive(Deserialize)]
struct AuthFinish {
    state: String,
    credential: PublicKeyCredential,
}
#[derive(Deserialize)]
struct PwChange {
    #[serde(default)]
    current: String,
    new: String,
}

fn with_cookie(mut r: Response, v: HeaderValue) -> Response {
    r.headers_mut().append(header::SET_COOKIE, v);
    r
}

pub async fn handle(auth: &Arc<Auth>, req: Request, path: &str, host: &str, cell: &str) -> Response {
    let method = req.method().clone();
    let headers = req.headers().clone();

    if method != Method::GET {
        // CSRF: JSON only, and the Origin must be one of ours
        if !auth.same_site_json(&headers) {
            return fail(StatusCode::FORBIDDEN, "Cross-site request refused.");
        }
        if !auth.allow(&format!("cell:{cell}"), 40, Duration::from_secs(600)) {
            return fail(StatusCode::TOO_MANY_REQUESTS, "Too many attempts. Wait a few minutes.");
        }
    }
    let limit = if path == "/auth/saved" || path == "/auth/collections" {
        1_200_000
    } else {
        64 * 1024
    };
    let body = match axum::body::to_bytes(req.into_body(), limit).await {
        Ok(b) => b,
        Err(_) => return fail(StatusCode::PAYLOAD_TOO_LARGE, "Request too large."),
    };
    let me = auth.session_user(&headers);

    match (method.as_str(), path) {
        ("GET", "/auth/me") => ok(me.map(|(id, _)| auth.me_json(&id)).unwrap_or(json!({ "user": null }))),

        ("POST", "/auth/register") => {
            let Ok(c) = serde_json::from_slice::<Creds>(&body) else {
                return fail(StatusCode::BAD_REQUEST, "Bad request.");
            };
            let username = match valid_username(&c.username) {
                Ok(u) => u,
                Err(e) => return fail(StatusCode::BAD_REQUEST, e),
            };
            if let Err(e) = valid_password(&c.password, &username) {
                return fail(StatusCode::BAD_REQUEST, e);
            }
            if !auth.name_open(&username) {
                return fail(StatusCode::CONFLICT, "That username is taken.");
            }
            let pw = c.password.clone();
            let hash = tokio::task::spawn_blocking(move || hash_password(&pw)).await.unwrap();
            let id = Uuid::new_v4().to_string();
            if auth.create_user(&id, &username, Some(&hash)).is_err() {
                return fail(StatusCode::CONFLICT, "That username is taken.");
            }
            let token = auth.new_session(&id);
            with_cookie(ok(auth.me_json(&id)), session_cookie(&token))
        }

        ("POST", "/auth/login") => {
            let Ok(c) = serde_json::from_slice::<Creds>(&body) else {
                return fail(StatusCode::BAD_REQUEST, "Bad request.");
            };
            let username = c.username.trim().to_ascii_lowercase();
            if !auth.login_allowed(&username, cell) {
                return fail(
                    StatusCode::TOO_MANY_REQUESTS,
                    "Too many attempts for this account. Wait 15 minutes.",
                );
            }
            let row: Option<(String, Option<String>)> = auth
                .db
                .lock()
                .unwrap()
                .query_row(
                    "SELECT id, pw_hash FROM users WHERE username = ?1",
                    params![username],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .ok()
                .flatten();
            let (id, phc) = match &row {
                Some((id, Some(h))) => (Some(id.clone()), h.clone()),
                _ => (None, auth.dummy_hash.clone()),
            };
            let pw = c.password.clone();
            let good = tokio::task::spawn_blocking(move || verify_password(&pw, &phc))
                .await
                .unwrap();
            match (good, id) {
                (true, Some(id)) => {
                    auth.login_ok(&username, cell);
                    let token = auth.new_session(&id);
                    with_cookie(ok(auth.me_json(&id)), session_cookie(&token))
                }
                _ => fail(StatusCode::UNAUTHORIZED, "Wrong username or password."),
            }
        }

        ("POST", "/auth/logout") => {
            if let Some(token) = read_cookie(&headers, COOKIE) {
                let _ = auth
                    .db
                    .lock()
                    .unwrap()
                    .execute("DELETE FROM sessions WHERE token_hash = ?1", params![sha_hex(&token)]);
            }
            with_cookie(ok(json!({ "user": null })), clear_cookie())
        }

        ("POST", "/auth/password") => {
            let Some((id, username)) = me else {
                return fail(StatusCode::UNAUTHORIZED, "Sign in first.");
            };
            let Ok(c) = serde_json::from_slice::<PwChange>(&body) else {
                return fail(StatusCode::BAD_REQUEST, "Bad request.");
            };
            if let Err(e) = valid_password(&c.new, &username) {
                return fail(StatusCode::BAD_REQUEST, e);
            }
            let current: Option<String> = auth
                .db
                .lock()
                .unwrap()
                .query_row("SELECT pw_hash FROM users WHERE id = ?1", params![id], |r| r.get(0))
                .ok()
                .flatten();
            if let Some(phc) = current {
                let cur = c.current.clone();
                if !tokio::task::spawn_blocking(move || verify_password(&cur, &phc))
                    .await
                    .unwrap()
                {
                    return fail(StatusCode::UNAUTHORIZED, "Current password is wrong.");
                }
            }
            let new = c.new.clone();
            let hash = tokio::task::spawn_blocking(move || hash_password(&new)).await.unwrap();
            let db = auth.db.lock().unwrap();
            let _ = db.execute("UPDATE users SET pw_hash = ?1 WHERE id = ?2", params![hash, id]);
            // sign out every other session
            if let Some(token) = read_cookie(&headers, COOKIE) {
                let _ = db.execute(
                    "DELETE FROM sessions WHERE user_id = ?1 AND token_hash != ?2",
                    params![id, sha_hex(&token)],
                );
            }
            drop(db);
            ok(auth.me_json(&id))
        }

        ("POST", "/auth/passkey/register/start") => {
            let u = serde_json::from_slice::<UsernameOnly>(&body).unwrap_or(UsernameOnly {
                username: String::new(),
            });
            let (user_id, username, existing, exclude) = match &me {
                Some((id, name)) => {
                    let ex: Vec<CredentialID> = auth.passkeys_of(id).iter().map(|(_, p)| p.cred_id().clone()).collect();
                    (
                        Uuid::parse_str(id).unwrap_or_else(|_| Uuid::new_v4()),
                        name.clone(),
                        true,
                        Some(ex),
                    )
                }
                None => {
                    let name = match valid_username(&u.username) {
                        Ok(n) => n,
                        Err(e) => return fail(StatusCode::BAD_REQUEST, e),
                    };
                    if !auth.name_open(&name) {
                        return fail(StatusCode::CONFLICT, "That username is taken.");
                    }
                    (Uuid::new_v4(), name, false, None)
                }
            };
            let Some(rp) = auth.rp(host) else {
                return fail(StatusCode::INTERNAL_SERVER_ERROR, "Passkeys unavailable.");
            };
            match rp.start_passkey_registration(user_id, &username, &username, exclude) {
                Ok((options, state)) => {
                    let sid = random_hex(16);
                    auth.pending_reg.lock().unwrap().insert(
                        sid.clone(),
                        PendingReg {
                            at: Instant::now(),
                            host: host.to_string(),
                            user_id,
                            username,
                            existing,
                            state,
                        },
                    );
                    ok(json!({ "state": sid, "options": options }))
                }
                Err(_) => fail(StatusCode::INTERNAL_SERVER_ERROR, "Could not start passkey setup."),
            }
        }

        ("POST", "/auth/passkey/register/finish") => {
            let Ok(f) = serde_json::from_slice::<RegFinish>(&body) else {
                return fail(StatusCode::BAD_REQUEST, "Bad request.");
            };
            let Some(p) = auth.pending_reg.lock().unwrap().remove(&f.state) else {
                return fail(StatusCode::BAD_REQUEST, "That passkey request expired. Try again.");
            };
            if p.at.elapsed() > PENDING_TTL || p.host != host {
                return fail(StatusCode::BAD_REQUEST, "That passkey request expired. Try again.");
            }
            if p.existing && me.as_ref().map(|(id, _)| id.as_str()) != Some(p.user_id.to_string().as_str()) {
                return fail(StatusCode::UNAUTHORIZED, "Sign in first.");
            }
            let Some(rp) = auth.rp(host) else {
                return fail(StatusCode::INTERNAL_SERVER_ERROR, "Passkeys unavailable.");
            };
            let passkey = match rp.finish_passkey_registration(&f.credential, &p.state) {
                Ok(k) => k,
                Err(_) => return fail(StatusCode::BAD_REQUEST, "The passkey could not be verified."),
            };
            let uid = p.user_id.to_string();
            if !p.existing && (!auth.name_open(&p.username) || auth.create_user(&uid, &p.username, None).is_err()) {
                return fail(StatusCode::CONFLICT, "That username is taken.");
            }
            let cred = serde_json::to_value(passkey.cred_id())
                .ok()
                .and_then(|v| v.as_str().map(str::to_string))
                .unwrap_or_default();
            let name = if f.name.trim().is_empty() {
                "Passkey".to_string()
            } else {
                f.name.trim().chars().take(40).collect()
            };
            let saved = auth.db.lock().unwrap().execute(
                "INSERT INTO passkeys(user_id, cred_id, data, name, created) VALUES(?1, ?2, ?3, ?4, ?5)",
                params![uid, cred, serde_json::to_string(&passkey).unwrap(), name, now()],
            );
            if saved.is_err() {
                return fail(StatusCode::CONFLICT, "That passkey is already registered.");
            }
            if p.existing {
                ok(auth.me_json(&uid))
            } else {
                let token = auth.new_session(&uid);
                with_cookie(ok(auth.me_json(&uid)), session_cookie(&token))
            }
        }

        ("POST", "/auth/passkey/login/start") => {
            let Ok(u) = serde_json::from_slice::<UsernameOnly>(&body) else {
                return fail(StatusCode::BAD_REQUEST, "Bad request.");
            };
            // no per-username budget: nothing here can be guessed, and one
            // would let anyone lock the owner out (the per-cell limit applies)
            let username = u.username.trim().to_ascii_lowercase();
            let uid: Option<String> = auth
                .db
                .lock()
                .unwrap()
                .query_row("SELECT id FROM users WHERE username = ?1", params![username], |r| {
                    r.get(0)
                })
                .optional()
                .ok()
                .flatten();
            let keys: Vec<Passkey> = uid
                .as_deref()
                .map(|id| auth.passkeys_of(id))
                .unwrap_or_default()
                .into_iter()
                .map(|(_, p)| p)
                .collect();
            if keys.is_empty() {
                return fail(
                    StatusCode::BAD_REQUEST,
                    "No passkey for that username. Try your password.",
                );
            }
            let Some(rp) = auth.rp(host) else {
                return fail(StatusCode::INTERNAL_SERVER_ERROR, "Passkeys unavailable.");
            };
            match rp.start_passkey_authentication(&keys) {
                Ok((options, state)) => {
                    let sid = random_hex(16);
                    auth.pending_auth.lock().unwrap().insert(
                        sid.clone(),
                        PendingAuth {
                            at: Instant::now(),
                            host: host.to_string(),
                            user_id: uid.unwrap(),
                            state,
                        },
                    );
                    ok(json!({ "state": sid, "options": options }))
                }
                Err(_) => fail(StatusCode::INTERNAL_SERVER_ERROR, "Could not start sign-in."),
            }
        }

        ("POST", "/auth/passkey/login/finish") => {
            let Ok(f) = serde_json::from_slice::<AuthFinish>(&body) else {
                return fail(StatusCode::BAD_REQUEST, "Bad request.");
            };
            let Some(p) = auth.pending_auth.lock().unwrap().remove(&f.state) else {
                return fail(StatusCode::BAD_REQUEST, "That sign-in request expired. Try again.");
            };
            if p.at.elapsed() > PENDING_TTL || p.host != host {
                return fail(StatusCode::BAD_REQUEST, "That sign-in request expired. Try again.");
            }
            let Some(rp) = auth.rp(host) else {
                return fail(StatusCode::INTERNAL_SERVER_ERROR, "Passkeys unavailable.");
            };
            let result = match rp.finish_passkey_authentication(&f.credential, &p.state) {
                Ok(r) => r,
                Err(_) => return fail(StatusCode::UNAUTHORIZED, "The passkey could not be verified."),
            };
            for (row, mut key) in auth.passkeys_of(&p.user_id) {
                if key.cred_id() == result.cred_id() {
                    key.update_credential(&result);
                    let _ = auth.db.lock().unwrap().execute(
                        "UPDATE passkeys SET data = ?1, last_used = ?2 WHERE id = ?3",
                        params![serde_json::to_string(&key).unwrap(), now(), row],
                    );
                }
            }
            let token = auth.new_session(&p.user_id);
            with_cookie(ok(auth.me_json(&p.user_id)), session_cookie(&token))
        }

        ("DELETE", pk) if pk.starts_with("/auth/passkey/") => {
            let Some((id, _)) = me else {
                return fail(StatusCode::UNAUTHORIZED, "Sign in first.");
            };
            let Ok(pid) = pk.trim_start_matches("/auth/passkey/").parse::<i64>() else {
                return fail(StatusCode::BAD_REQUEST, "Bad request.");
            };
            let db = auth.db.lock().unwrap();
            let has_pw: bool = db
                .query_row(
                    "SELECT pw_hash IS NOT NULL FROM users WHERE id = ?1",
                    params![id],
                    |r| r.get(0),
                )
                .unwrap_or(false);
            let n: i64 = db
                .query_row("SELECT COUNT(*) FROM passkeys WHERE user_id = ?1", params![id], |r| {
                    r.get(0)
                })
                .unwrap_or(0);
            if !has_pw && n <= 1 {
                return fail(
                    StatusCode::BAD_REQUEST,
                    "Add a password or another passkey first, or you'd be locked out.",
                );
            }
            let _ = db.execute("DELETE FROM passkeys WHERE id = ?1 AND user_id = ?2", params![pid, id]);
            drop(db);
            ok(auth.me_json(&id))
        }

        ("GET", "/auth/saved") => {
            let Some((id, _)) = me else {
                return fail(StatusCode::UNAUTHORIZED, "Sign in first.");
            };
            let s: String = auth
                .db
                .lock()
                .unwrap()
                .query_row("SELECT saved FROM users WHERE id = ?1", params![id], |r| r.get(0))
                .unwrap_or_else(|_| "[]".into());
            ok(json!({ "saved": serde_json::from_str::<Value>(&s).unwrap_or(json!([])) }))
        }

        ("PUT", "/auth/saved") => {
            let Some((id, _)) = me else {
                return fail(StatusCode::UNAUTHORIZED, "Sign in first.");
            };
            let Ok(v) = serde_json::from_slice::<Value>(&body) else {
                return fail(StatusCode::BAD_REQUEST, "Bad request.");
            };
            let Some(list) = v.get("saved").and_then(|s| s.as_array()) else {
                return fail(StatusCode::BAD_REQUEST, "Bad request.");
            };
            if list.len() > 2000 || !list.iter().all(|p| p.is_object()) {
                return fail(StatusCode::BAD_REQUEST, "Too many saved items.");
            }
            let _ = auth.db.lock().unwrap().execute(
                "UPDATE users SET saved = ?1 WHERE id = ?2",
                params![Value::Array(list.clone()).to_string(), id],
            );
            ok(json!({ "ok": true }))
        }

        ("GET", "/auth/collections") => {
            let Some((id, _)) = me else {
                return fail(StatusCode::UNAUTHORIZED, "Sign in first.");
            };
            let s: String = auth
                .db
                .lock()
                .unwrap()
                .query_row("SELECT prefs FROM users WHERE id = ?1", params![id], |r| r.get(0))
                .unwrap_or_else(|_| "{}".into());
            let prefs = serde_json::from_str::<Value>(&s).unwrap_or(json!({}));
            ok(json!({ "collections": prefs.get("collections").cloned().unwrap_or(json!([])) }))
        }

        ("PUT", "/auth/collections") => {
            let Some((id, _)) = me else {
                return fail(StatusCode::UNAUTHORIZED, "Sign in first.");
            };
            let Ok(v) = serde_json::from_slice::<Value>(&body) else {
                return fail(StatusCode::BAD_REQUEST, "Bad request.");
            };
            let Some(list) = v.get("collections").and_then(|s| s.as_array()) else {
                return fail(StatusCode::BAD_REQUEST, "Bad request.");
            };
            if list.len() > 200 || !list.iter().all(|c| c.is_object()) {
                return fail(StatusCode::BAD_REQUEST, "Too many collections.");
            }
            let db = auth.db.lock().unwrap();
            let s: String = db
                .query_row("SELECT prefs FROM users WHERE id = ?1", params![id], |r| r.get(0))
                .unwrap_or_else(|_| "{}".into());
            let mut prefs = serde_json::from_str::<Value>(&s).unwrap_or(json!({}));
            if !prefs.is_object() {
                prefs = json!({});
            }
            prefs["collections"] = Value::Array(list.clone());
            let _ = db.execute(
                "UPDATE users SET prefs = ?1 WHERE id = ?2",
                params![prefs.to_string(), id],
            );
            ok(json!({ "ok": true }))
        }

        ("POST", "/auth/delete") => {
            let Some((id, username)) = me else {
                return fail(StatusCode::UNAUTHORIZED, "Sign in first.");
            };
            let Ok(u) = serde_json::from_slice::<UsernameOnly>(&body) else {
                return fail(StatusCode::BAD_REQUEST, "Bad request.");
            };
            if u.username.trim().to_ascii_lowercase() != username {
                return fail(StatusCode::BAD_REQUEST, "Type your username to confirm.");
            }
            let _ = auth
                .db
                .lock()
                .unwrap()
                .execute("DELETE FROM users WHERE id = ?1", params![id]);
            with_cookie(ok(json!({ "user": null })), clear_cookie())
        }

        _ => fail(StatusCode::NOT_FOUND, "Not found."),
    }
}

/// Remove our session cookie from requests proxied to jschan / the studio.
pub fn strip_session(cookie: &str) -> Option<String> {
    let kept: Vec<&str> = cookie
        .split(';')
        .map(str::trim)
        .filter(|kv| !kv.starts_with("oc_session=") && !kv.is_empty())
        .collect();
    (!kept.is_empty()).then(|| kept.join("; "))
}

/// Minimal error type so `open` can use `?` on mixed error sources.
pub mod anyhow_like {
    #[derive(Debug)]
    pub struct Error(pub String);
    impl std::fmt::Display for Error {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            f.write_str(&self.0)
        }
    }
    impl From<rusqlite::Error> for Error {
        fn from(e: rusqlite::Error) -> Self {
            Error(e.to_string())
        }
    }
    pub type Result<T> = std::result::Result<T, Error>;
}

#[allow(dead_code)]
fn _assert_body(_: Body) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn password_roundtrip() {
        let h = hash_password("correct horse battery");
        assert!(h.starts_with("$argon2id$"));
        assert!(verify_password("correct horse battery", &h));
        assert!(!verify_password("wrong horse battery", &h));
    }

    #[test]
    fn usernames() {
        assert_eq!(valid_username(" Alice_1 ").unwrap(), "alice_1");
        assert!(valid_username("ab").is_err());
        assert!(valid_username("admin").is_err());
        assert!(valid_username("with space").is_err());
    }

    fn test_auth(admins: &[&str], bootstrap: bool) -> Arc<Auth> {
        let admins = admins.iter().map(|s| s.to_string()).collect();
        Arc::new(
            Auth::build(
                Connection::open_in_memory().unwrap(),
                &["openchan.app"],
                admins,
                bootstrap,
            )
            .unwrap(),
        )
    }

    fn post(path: &str, body: Value) -> Request {
        Request::builder()
            .method(Method::POST)
            .uri(path)
            .header(header::ORIGIN, "https://openchan.app")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_string()))
            .unwrap()
    }

    #[test]
    fn admin_names_need_bootstrap() {
        let a = test_auth(&["boss_x"], false);
        assert!(!a.name_open("boss_x"));
        assert!(a.name_open("alice"));
        a.create_user("u1", "alice", None).unwrap();
        assert!(!a.name_open("alice"));
        let b = test_auth(&["boss_x"], true);
        assert!(b.name_open("boss_x"));
    }

    #[tokio::test]
    async fn admin_names_refused_on_every_sign_up_path() {
        let a = test_auth(&["boss_x"], false);
        let pw = json!({ "username": "Boss_X", "password": "long enough secret" });
        let r = handle(&a, post("/auth/register", pw), "/auth/register", "openchan.app", "c1").await;
        assert_eq!(r.status(), StatusCode::CONFLICT);
        let pk = json!({ "username": "boss_x" });
        let r = handle(
            &a,
            post("/auth/passkey/register/start", pk),
            "/auth/passkey/register/start",
            "openchan.app",
            "c1",
        )
        .await;
        assert_eq!(r.status(), StatusCode::CONFLICT);
        assert!(!a.username_taken("boss_x"));
        // an ordinary name still signs up
        let ok = json!({ "username": "alice", "password": "long enough secret" });
        let r = handle(&a, post("/auth/register", ok), "/auth/register", "openchan.app", "c1").await;
        assert_eq!(r.status(), StatusCode::OK);
    }

    #[test]
    fn login_lockout_is_per_cell() {
        let a = test_auth(&[], false);
        for _ in 0..LOGIN_PER_CELL {
            assert!(a.login_allowed("victim", "attacker"));
        }
        assert!(!a.login_allowed("victim", "attacker"));
        // the owner, from their own network, is unaffected
        assert!(a.login_allowed("victim", "home"));
        // a correct password doesn't use up the budget
        for _ in 0..LOGIN_PER_CELL * 2 {
            assert!(a.login_allowed("victim", "home"));
            a.login_ok("victim", "home");
        }
    }

    #[tokio::test]
    async fn password_lockout_leaves_passkeys_open() {
        let a = test_auth(&[], false);
        while a.login_allowed("victim", "attacker") {}
        let pk = json!({ "username": "victim" });
        let r = handle(
            &a,
            post("/auth/passkey/login/start", pk),
            "/auth/passkey/login/start",
            "openchan.app",
            "attacker",
        )
        .await;
        assert_eq!(r.status(), StatusCode::BAD_REQUEST); // "no passkey", not 429
        let pw = json!({ "username": "victim", "password": "whatever at all" });
        let r = handle(&a, post("/auth/login", pw), "/auth/login", "openchan.app", "attacker").await;
        assert_eq!(r.status(), StatusCode::TOO_MANY_REQUESTS);
    }

    #[test]
    fn login_has_a_per_user_backstop() {
        let a = test_auth(&[], false);
        // 100 guesses spread over 10 cells hit the per-username ceiling
        for i in 0..LOGIN_PER_USER {
            assert!(a.login_allowed("victim", &format!("cell{}", i % 10)));
        }
        assert!(!a.login_allowed("victim", "fresh"));
        // other accounts are unaffected, and a refused try charges nothing
        assert!(a.login_allowed("other", "fresh"));
        assert_eq!(
            a.limits.lock().unwrap().get("pw-cell:fresh:victim").map_or(0, Vec::len),
            0
        );
    }

    #[test]
    fn me_flags_admins() {
        let a = test_auth(&["boss_x"], true);
        a.create_user("u1", "alice", None).unwrap();
        a.create_user("u2", "boss_x", None).unwrap();
        assert_eq!(a.me_json("u1")["user"]["admin"], false);
        assert_eq!(a.me_json("u2")["user"]["admin"], true);
    }

    #[tokio::test]
    async fn auth_me_reports_admin() {
        let a = Auth::for_tests(&["boss_x"]);
        for (name, want) in [("alice", false), ("boss_x", true)] {
            let req = Request::builder()
                .uri("/auth/me")
                .header(header::COOKIE, a.test_cookie(name))
                .body(Body::empty())
                .unwrap();
            let r = handle(&a, req, "/auth/me", "openchan.app", "c1").await;
            let v: Value =
                serde_json::from_slice(&axum::body::to_bytes(r.into_body(), 1 << 16).await.unwrap()).unwrap();
            assert_eq!(v["user"]["username"], name);
            assert_eq!(v["user"]["admin"], want);
        }
    }

    #[test]
    fn strips_session_cookie() {
        assert_eq!(strip_session("a=1; oc_session=abc; b=2").as_deref(), Some("a=1; b=2"));
        assert_eq!(strip_session("oc_session=abc"), None);
    }
}
