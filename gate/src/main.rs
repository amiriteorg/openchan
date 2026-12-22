//! openchan-gate — the Rust front door for OpenChan.
//!
//! Sits where nginx sits in a stock jschan install:
//!   * serves jschan's pre-rendered HTML/JSON, CSS/JS and uploaded files
//!     straight from `static/` (nginx `try_files` semantics, ported);
//!   * proxies everything else to the jschan backend (HTTP/1.1, websocket
//!     upgrades for socket.io live threads);
//!   * buffers multipart posts (the `/forms/*` uploads) and checks every file
//!     against a SHA-256 + perceptual-hash blocklist before jschan sees it,
//!     refusing any body it can't parse;
//!   * replaces client identity with a keyed pseudonymous IPv6 (see ident.rs),
//!     so no real address reaches the engine, and writes no access log.

mod auth;
mod boards;
mod ident;
mod moderation;
mod scan;

use std::net::SocketAddr;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::{Arc, LazyLock};
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{header, HeaderMap, HeaderName, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Router;
use hyper_util::client::legacy::connect::HttpConnector;
use hyper_util::client::legacy::Client;
use hyper_util::rt::{TokioExecutor, TokioIo};
use regex::Regex;
use tower::ServiceExt;
use tower_http::services::ServeFile;

type HttpClient = Client<HttpConnector, Body>;

struct App {
    upstream: String,
    static_root: PathBuf,
    /// The Node API (and, with `feed`, the legacy /feed/ studio) behind /api/.
    studio: Option<String>,
    /// Serve the legacy /feed/ studio (STUDIO_FEED=1); otherwise /feed/ goes home.
    feed: bool,
    /// The openchan web app (built `web/dist`), served at "/" and "/_/…".
    web_root: Option<PathBuf>,
    ident_secret: Vec<u8>,
    max_upload: usize,
    scanner: Arc<scan::Scanner>,
    client: HttpClient,
    started: Instant,
    auth: Arc<auth::Auth>,
    jschan_admin: Option<boards::JschanAdmin>,
}

fn env_or(key: &str, default: &str) -> String {
    std::env::var(key).unwrap_or_else(|_| default.to_string())
}

/// Fail closed: without GATE_IDENT_SECRET every pseudonymous IP would be an
/// unkeyed (reversible by brute force) hash, so refuse to start unless GATE_DEV=1.
fn check_ident_secret(secret: &str, dev: bool) -> Result<Option<&'static str>, &'static str> {
    if secret.trim().is_empty() {
        if dev {
            return Ok(Some(
                "GATE_IDENT_SECRET is unset (GATE_DEV=1): pseudonymous IPs are NOT keyed; never run this in production",
            ));
        }
        return Err("GATE_IDENT_SECRET is empty or unset; refusing to start (set it in gate.env, or GATE_DEV=1 for local development)");
    }
    if secret.len() < 16 {
        return Ok(Some(
            "GATE_IDENT_SECRET is shorter than 16 characters; pseudonymous IPs are weaker",
        ));
    }
    Ok(None)
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::try_from_env("GATE_LOG").unwrap_or_else(|_| "info".into()))
        .with_target(false)
        .init();

    let listen: SocketAddr = env_or("GATE_LISTEN", "127.0.0.1:4180").parse().expect("GATE_LISTEN");
    let secret = std::env::var("GATE_IDENT_SECRET").unwrap_or_default();
    let dev = std::env::var("GATE_DEV").is_ok_and(|v| v == "1");
    match check_ident_secret(&secret, dev) {
        Err(msg) => {
            eprintln!("openchan-gate: {msg}");
            std::process::exit(2);
        }
        Ok(Some(warning)) => tracing::warn!("{warning}"),
        Ok(None) => {}
    }
    let blocklist = std::env::var("GATE_BLOCKLIST").ok().map(PathBuf::from);
    let quarantine = std::env::var("GATE_QUARANTINE_LOG").ok().map(PathBuf::from);
    let scanner = Arc::new(scan::Scanner::new(
        blocklist,
        env_or("GATE_DHASH_MAX_DISTANCE", "4").parse().unwrap_or(4),
        quarantine,
    ));
    scanner.spawn_reloader();

    let mut connector = HttpConnector::new();
    connector.set_nodelay(true);
    connector.set_connect_timeout(Some(Duration::from_secs(5)));
    let client: HttpClient = Client::builder(TokioExecutor::new())
        .pool_idle_timeout(Duration::from_secs(60))
        .pool_max_idle_per_host(64)
        .build(connector);

    let app = Arc::new(App {
        upstream: env_or("JSCHAN_UPSTREAM", "127.0.0.1:7000"),
        static_root: PathBuf::from(env_or("JSCHAN_STATIC", "/work/jschan/static")),
        studio: std::env::var("STUDIO_UPSTREAM").ok().filter(|s| !s.is_empty()),
        feed: std::env::var("STUDIO_FEED").is_ok_and(|v| v == "1"),
        web_root: std::env::var("WEB_ROOT")
            .ok()
            .filter(|s| !s.is_empty())
            .map(PathBuf::from),
        ident_secret: secret.into_bytes(),
        max_upload: env_or("GATE_MAX_UPLOAD_MB", "64").parse::<usize>().unwrap_or(64) * 1024 * 1024,
        scanner,
        client,
        started: Instant::now(),
        auth: auth::Auth::open(
            Path::new(&env_or("GATE_DB", "/work/openchan-data/accounts.sqlite")),
            &["openchan.app", "ochan.app"],
        )
        .expect("accounts db"),
        jschan_admin: boards::JschanAdmin::from_env(&env_or("JSCHAN_UPSTREAM", "127.0.0.1:7000")),
    });

    tracing::info!(%listen, upstream = %app.upstream, static_root = %app.static_root.display(),
        blocklist_entries = app.scanner.entries(), "openchan-gate up");

    let router = Router::new().fallback(handle).with_state(app);
    let listener = tokio::net::TcpListener::bind(listen).await.expect("bind");
    axum::serve(listener, router)
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await
        .expect("serve");
}

// ---------------------------------------------------------------------------
// routing (port of jschan's configs/nginx/snippets/jschan_common_routes.conf)
// ---------------------------------------------------------------------------

static RE_NO_REDIRECT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^/(captcha|randombanner|forms|logout|socket\.io)").unwrap());
static RE_PRIVATE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^/((\w+/manage/.*|globalmanage/(reports|bans|recent|boards|filters|globallogs|custompages|news|editnews/.*|accounts|editaccount/.*|roles|editrole/.*|settings))|sessions|mypermissions|account|create|twofactor|csrf)\.(html|json)$").unwrap()
});
static RE_CUSTOMPAGE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^/(\w+)/custompage/(.*\.html)$").unwrap());
static RE_FILES: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\.(png|jpg|jpeg|webmanifest|xml|ico|apng|bmp|webp|pjpeg|jfif|gif|mp4|webm|mov|mkv|svg|flac|mp3|m4a|ogg|oga|wav|opus|ttf|woff2)$").unwrap()
});
static RE_ATTACH: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)\.(txt|pdf|tgkr)$").unwrap());
/// A file someone uploaded (named by its SHA-256). jschan keeps the uploader's own extension.
static RE_UPLOAD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^/file/(thumb/)?[a-f0-9]{64}").unwrap());
/// The uploads a browser may open as what they are: pictures, sound and video.
static RE_UPLOAD_MEDIA: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^/file/(thumb/)?[a-f0-9]{64}\.(png|jpg|jpeg|apng|bmp|webp|pjpeg|jfif|gif|mp4|webm|mov|mkv|flac|mp3|m4a|ogg|oga|wav|opus)$").unwrap()
});
static RE_CAPTCHA_ID: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[a-f0-9]{24}$").unwrap());

#[derive(Clone, Copy)]
enum Cache {
    Revalidate,
    Short,
    Week,
    Forever,
    Private,
    Passthrough,
}

const ROBOTS: &str = "\
# OpenChan: classic search engines welcome; AI training crawlers are not.
# Bulk readers: use /<board>/catalog.json and /<board>/thread/<id>.json instead of scraping HTML.
User-agent: GPTBot
User-agent: ChatGPT-User
User-agent: OAI-SearchBot
User-agent: ClaudeBot
User-agent: anthropic-ai
User-agent: Claude-Web
User-agent: Google-Extended
User-agent: CCBot
User-agent: Bytespider
User-agent: PerplexityBot
User-agent: Amazonbot
User-agent: Applebot-Extended
User-agent: meta-externalagent
User-agent: Diffbot
User-agent: cohere-ai
Disallow: /

User-agent: *
Disallow: /forms/
Disallow: /globalmanage/
Disallow: /captcha
Disallow: /*/manage/
";

async fn handle(State(app): State<Arc<App>>, req: Request) -> Response {
    let raw_path = req.uri().path().to_string();
    let decoded = percent_encoding::percent_decode_str(&raw_path)
        .decode_utf8_lossy()
        .to_string();
    if decoded.contains('\0') || decoded.contains('\\') {
        return plain(StatusCode::BAD_REQUEST, "bad path");
    }
    let query = req.uri().query().map(|q| format!("?{q}")).unwrap_or_default();

    // internal endpoints
    if decoded == "/.gate/health" {
        return health(&app).await;
    }
    if decoded == "/.gate/whoami" {
        // Shows the requester their own pseudonym (never a real address).
        let h = req.headers();
        let id = ident::from_headers(
            &app.ident_secret,
            h.get("x-client-cell").and_then(|v| v.to_str().ok()),
            h.get("x-client-id").and_then(|v| v.to_str().ok()),
            h.get("x-client-tor").is_some(),
        );
        let body = serde_json::json!({
            "edge_cell": h.contains_key("x-client-cell"),
            "edge_id": h.contains_key("x-client-id"),
            "tor": h.contains_key("x-client-tor"),
            "pseudonym": id.ip.map(|i| i.to_string()),
            "anonymizer": id.ip.is_none(),
        });
        let mut r = (StatusCode::OK, body.to_string()).into_response();
        r.headers_mut()
            .insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
        return finish(r, Cache::Private);
    }
    // The app's service worker (web/public/sw.js: opens offline, survives a restart of ours).
    // Without a web app, one that unregisters itself: the old studio's mustn't shadow jschan pages.
    if decoded == "/sw.js" {
        if let Some(web) = app.web_root.clone().filter(|w| w.join("sw.js").is_file()) {
            return serve_file(&web.join("sw.js"), req, Cache::Revalidate, &app).await;
        }
        let mut r = (StatusCode::OK, SW_KILLSWITCH).into_response();
        r.headers_mut()
            .insert(header::CONTENT_TYPE, HeaderValue::from_static("text/javascript"));
        return finish(r, Cache::Private);
    }
    // anyone can report a post from the app (no captcha: the gate files it as staff,
    // limited per network); reports land in the admins' moderation queue
    if decoded == "/auth/report" && req.method() == Method::POST {
        let cell = req
            .headers()
            .get("x-client-cell")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("none")
            .to_string();
        let r = moderation::report(&app.auth, app.jschan_admin.as_ref(), &app.client, req, &cell).await;
        return finish_web(r, Cache::Private);
    }
    if decoded.starts_with("/auth/admin/") {
        let r = moderation::handle(&app.auth, app.jschan_admin.as_ref(), &app.client, req, &decoded).await;
        return finish_web(r, Cache::Private);
    }
    if decoded == "/auth/boards" && req.method() == Method::POST {
        return finish_web(create_board(&app, req).await, Cache::Private);
    }
    if decoded.starts_with("/auth/") {
        let host = req
            .headers()
            .get("x-forwarded-host")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("openchan.app")
            .split(':')
            .next()
            .unwrap_or("openchan.app")
            .to_string();
        let cell = req
            .headers()
            .get("x-client-cell")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("none")
            .to_string();
        let r = auth::handle(&app.auth, req, &decoded, &host, &cell).await;
        return finish_web(r, Cache::Private);
    }
    if let Some(web) = app.web_root.clone() {
        // "/account" is a real path (not a hash route) so Anubis can challenge it
        if decoded == "/account" {
            return serve_file(&web.join("index.html"), req, Cache::Private, &app).await;
        }
        if decoded == "/" {
            return serve_file(&web.join("index.html"), req, Cache::Revalidate, &app).await;
        }
        if let Some(rest) = decoded.strip_prefix("/_/") {
            let Some(rel) = safe_rel(rest) else {
                return plain(StatusCode::BAD_REQUEST, "bad path");
            };
            return serve_file(&web.join(rel), req, Cache::Forever, &app).await;
        }
    }
    // the old studio is retired unless asked for: its links land on the app
    if !app.feed && (decoded == "/feed" || decoded.starts_with("/feed/")) {
        return redirect("/");
    }
    if let Some(studio) = app.studio.clone() {
        // the MCP server for AI assistants (server/mcp.ts): anonymous, rate-limited by the API
        if decoded == "/mcp" || decoded == "/mcp/" {
            let mut req = req;
            req.headers_mut().remove("x-openchan-admin");
            let r = proxy_to(&app, req, &studio, true).await;
            return finish(r, Cache::Passthrough);
        }
        // the page pens run in (server/pens.ts): a sandbox of its own, so its own policy
        if decoded == "/api/pen/frame" {
            let r = proxy_to(&app, req, &studio, true).await;
            let mut r = finish(r, Cache::Passthrough);
            r.headers_mut().insert(
                HeaderName::from_static("content-security-policy"),
                HeaderValue::from_static(PEN_FRAME_CSP),
            );
            return r;
        }
        if decoded == "/feed" {
            return redirect(&format!("/feed/{query}"));
        }
        // The studio API is admin-only except for the handful of reads the public app
        // makes. Writes (crawl, clear, retag…) and heavy or private reads (backup,
        // index status with recent searches, raw index queries) need an admin.
        let is_read = req.method() == Method::GET || req.method() == Method::HEAD;
        let admin = app.auth.is_admin(req.headers());
        if decoded.starts_with("/api/")
            && !(is_read && public_api_read(&decoded))
            && !(req.method() == Method::POST && public_api_write(&decoded))
            && !admin
        {
            let mut r = (StatusCode::FORBIDDEN, r#"{"error":"admin only"}"#).into_response();
            r.headers_mut()
                .insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
            return finish(r, Cache::Private);
        }
        if decoded.starts_with("/feed/") || decoded.starts_with("/api/") {
            // the API trusts this header for admin-only actions inside public routes
            // (canvas lock/clear): set it here, never pass a client's copy through
            let mut req = req;
            req.headers_mut().remove("x-openchan-admin");
            if admin {
                req.headers_mut()
                    .insert("x-openchan-admin", HeaderValue::from_static("1"));
            }
            let cache = if decoded.starts_with("/feed/assets/") {
                Cache::Forever
            } else {
                Cache::Passthrough
            };
            let r = proxy_to(&app, req, &studio, true).await;
            return finish_studio(r, cache);
        }
    }
    // Uploads that aren't media (code, text, PDFs, 3D models, fonts), whatever they're named:
    // a download, typed as plain text and sandboxed, so an uploaded .html or .js can never run
    // as openchan. The app reads them with fetch() and shows them itself. PDFs may open in place.
    if RE_UPLOAD.is_match(&decoded) && !RE_UPLOAD_MEDIA.is_match(&decoded) {
        let Some(rel) = safe_rel(&decoded) else {
            return plain(StatusCode::BAD_REQUEST, "bad path");
        };
        let pdf = decoded.to_ascii_lowercase().ends_with(".pdf") && query == "?inline";
        let mut r = static_or(&app, req, &[&rel], Cache::Forever, false).await;
        if r.status().is_success() || r.status() == StatusCode::NOT_MODIFIED {
            let h = r.headers_mut();
            if pdf {
                h.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/pdf"));
                h.insert(header::CONTENT_DISPOSITION, HeaderValue::from_static("inline"));
            } else {
                h.insert(
                    header::CONTENT_TYPE,
                    HeaderValue::from_static("text/plain; charset=utf-8"),
                );
                h.insert(header::CONTENT_DISPOSITION, HeaderValue::from_static("attachment"));
                h.insert(
                    HeaderName::from_static("content-security-policy"),
                    HeaderValue::from_static("sandbox; default-src 'none'"),
                );
            }
        }
        return r;
    }
    if decoded == "/robots.txt" {
        let mut r = (StatusCode::OK, ROBOTS).into_response();
        r.headers_mut().insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("text/plain; charset=utf-8"),
        );
        return finish(r, Cache::Week);
    }

    // server-level rewrites
    if !RE_NO_REDIRECT.is_match(&decoded) {
        if !decoded.contains('.') && !decoded.ends_with('/') {
            return redirect(&format!("{raw_path}/{query}"));
        }
        if decoded.len() > 1 && decoded.ends_with('/') {
            return redirect(&format!("{raw_path}index.html{query}"));
        }
    }
    if decoded == "/" {
        return redirect(if app.studio.is_some() { "/feed/" } else { "/index.html" });
        // only without WEB_ROOT
    }
    if decoded == "/favicon.ico" {
        return static_or(&app, req, &["file", "favicon.ico"], Cache::Forever, false).await;
    }

    if RE_PRIVATE.is_match(&decoded) {
        return finish(proxy(&app, req).await, Cache::Private);
    }
    if let Some(c) = RE_CUSTOMPAGE.captures(&decoded) {
        return redirect(&format!("/{}/page/{}", &c[1], &c[2]));
    }
    let lower = decoded.to_ascii_lowercase();
    let Some(rel) = safe_rel(&decoded) else {
        return plain(StatusCode::BAD_REQUEST, "bad path");
    };
    if lower.ends_with(".html") {
        return static_or(&app, req, &["html", &rel], Cache::Revalidate, true).await;
    }
    if lower.ends_with(".json") {
        return static_or(&app, req, &["json", &rel], Cache::Revalidate, true).await;
    }
    if lower.ends_with(".css") || lower.ends_with(".js") {
        // jschan versions its main bundles (?v=<commit>); themes and other
        // unversioned assets get a short cache so restyles show up quickly
        let versioned = query.contains("v=");
        return static_or(
            &app,
            req,
            &[&rel],
            if versioned { Cache::Week } else { Cache::Short },
            false,
        )
        .await;
    }
    if RE_FILES.is_match(&decoded) {
        return static_or(&app, req, &[&rel], Cache::Forever, false).await;
    }
    if RE_ATTACH.is_match(&decoded) {
        let mut r = static_or(&app, req, &[&rel], Cache::Forever, false).await;
        r.headers_mut()
            .insert(header::CONTENT_DISPOSITION, HeaderValue::from_static("attachment"));
        return r;
    }
    if decoded.starts_with("/captcha") {
        if let Some(id) = cookie(req.headers(), "captchaid").filter(|id| RE_CAPTCHA_ID.is_match(id)) {
            return redirect(&format!("/captcha/{id}.jpg"));
        }
    }

    // default: backend (uploads are scanned on the way)
    let resp = if is_upload(req.method(), req.headers()) {
        scanned_upload(&app, req, &decoded).await
    } else {
        proxy(&app, req).await
    };
    finish(resp, Cache::Passthrough)
}

/// Any body bound for jschan that so much as mentions multipart is an upload,
/// whatever the path or its case (express routes case-insensitively); it must
/// then parse as multipart/form-data or it's refused.
fn is_upload(method: &Method, headers: &HeaderMap) -> bool {
    method != Method::GET
        && method != Method::HEAD
        && headers.get_all(header::CONTENT_TYPE).iter().any(|v| {
            String::from_utf8_lossy(v.as_bytes())
                .to_ascii_lowercase()
                .contains("multipart")
        })
}

/** The /api reads anyone may make: what the web app and the public boards use. */
fn public_api_read(path: &str) -> bool {
    matches!(
        path,
        "/api/search"
            | "/api/suggest"
            | "/api/img"
            | "/api/stream"
            | "/api/sources"
            | "/api/health"
            | "/api/apps"
            | "/api/pen"
    ) || path.starts_with("/api/public/")
        || path.starts_with("/api/apps/")
        || path.starts_with("/api/pen/")
        || path == "/api/canvas"
        || path.starts_with("/api/canvas/")
}

/** The writes anyone may make: canvases, pens, and asking for a home feed (rate-limited by the API). */
fn public_api_write(path: &str) -> bool {
    if matches!(path, "/api/canvas" | "/api/pen" | "/api/foryou") {
        return true;
    }
    if let Some(rest) = path.strip_prefix("/api/pen/") {
        // saving and deleting need the pen's edit key (or an admin): the API checks
        return matches!(rest.split_once('/'), Some((id, "save" | "delete" | "report")) if !id.is_empty() && !id.contains('/'));
    }
    let Some(rest) = path.strip_prefix("/api/canvas/") else {
        return false;
    };
    // drawing, presence and (owner-checked) settings; /admin stays admin-only
    matches!(rest.split_once('/'), Some((id, "ops" | "presence" | "settings")) if !id.is_empty() && !id.contains('/'))
}

/// Turn a decoded URL path into a safe relative path (no `..`, no root escape).
fn safe_rel(decoded: &str) -> Option<String> {
    let p = Path::new(decoded.trim_start_matches('/'));
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            Component::Normal(s) => out.push(s),
            Component::CurDir => {}
            _ => return None,
        }
    }
    Some(out.to_string_lossy().into_owned())
}

fn cookie(headers: &HeaderMap, name: &str) -> Option<String> {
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

/// Redirect targets are always same-origin paths. A raw path like `//evil.com/`
/// would otherwise come back as `Location: //evil.com/…`, which browsers read as
/// another host, so leading slashes (and backslashes) collapse to a single `/`.
fn same_origin(location: &str) -> String {
    format!("/{}", location.trim_start_matches(['/', '\\']))
}

fn redirect(location: &str) -> Response {
    let mut r = StatusCode::FOUND.into_response();
    if let Ok(v) = HeaderValue::from_str(&same_origin(location)) {
        r.headers_mut().insert(header::LOCATION, v);
    }
    r
}

fn plain(status: StatusCode, msg: &'static str) -> Response {
    (status, msg).into_response()
}

async fn static_or(app: &App, req: Request, parts: &[&str], cache: Cache, fallback: bool) -> Response {
    let mut path = app.static_root.clone();
    for p in parts {
        path.push(p);
    }
    let is_file = tokio::fs::metadata(&path).await.map(|m| m.is_file()).unwrap_or(false);
    if is_file && (req.method() == Method::GET || req.method() == Method::HEAD) {
        let mut file_req = Request::builder().method(req.method().clone()).uri(req.uri().clone());
        for h in [
            header::IF_NONE_MATCH,
            header::IF_MODIFIED_SINCE,
            header::RANGE,
            header::IF_RANGE,
            header::ACCEPT_ENCODING,
        ] {
            if let Some(v) = req.headers().get(&h) {
                file_req = file_req.header(h, v);
            }
        }
        let file_req = file_req.body(Body::empty()).unwrap();
        return match ServeFile::new(&path).oneshot(file_req).await {
            Ok(r) => finish(r.map(Body::new), cache),
            Err(_) => error_page(app, StatusCode::INTERNAL_SERVER_ERROR).await,
        };
    }
    if fallback {
        let r = proxy(app, req).await;
        return finish(r, Cache::Passthrough);
    }
    error_page(app, StatusCode::NOT_FOUND).await
}

async fn serve_file(path: &Path, req: Request, cache: Cache, app: &App) -> Response {
    let is_file = tokio::fs::metadata(path).await.map(|m| m.is_file()).unwrap_or(false);
    if !is_file {
        return error_page(app, StatusCode::NOT_FOUND).await;
    }
    let mut file_req = Request::builder().method(req.method().clone()).uri(req.uri().clone());
    for h in [
        header::IF_NONE_MATCH,
        header::IF_MODIFIED_SINCE,
        header::RANGE,
        header::IF_RANGE,
        header::ACCEPT_ENCODING,
    ] {
        if let Some(v) = req.headers().get(&h) {
            file_req = file_req.header(h, v);
        }
    }
    match ServeFile::new(path)
        .oneshot(file_req.body(Body::empty()).unwrap())
        .await
    {
        Ok(r) => finish_web(r.map(Body::new), cache),
        Err(_) => error_page(app, StatusCode::INTERNAL_SERVER_ERROR).await,
    }
}

/// The web app shows images from /api/img (same origin) plus chan files; it
/// needs nothing external, so it gets the tightest policy.
fn finish_web(r: Response, cache: Cache) -> Response {
    let mut r = finish(r, cache);
    r.headers_mut().insert(
        HeaderName::from_static("content-security-policy"),
        HeaderValue::from_static("default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self'; script-src 'self'; connect-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"),
    );
    r
}

/// Someone else's code, on nobody's origin: no cookies, storage, network, forms or popups, and
/// only openchan's own pages may frame it. Keep in step with FRAME_CSP in server/pens.ts.
const PEN_FRAME_CSP: &str = "sandbox allow-scripts allow-pointer-lock; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob: data:; style-src 'unsafe-inline' data:; img-src data: blob: https://openchan.app; media-src data: blob:; font-src data:; worker-src blob:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'; frame-ancestors 'self'";

/// POST /auth/boards {uri, name, description}: create a jschan board for a signed-in account.
async fn create_board(app: &App, req: Request) -> Response {
    use boards::err;
    let origin_ok = req
        .headers()
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|o| o == "https://openchan.app" || o == "https://ochan.app");
    let json_ok = req
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|c| c.starts_with("application/json"));
    if !origin_ok || !json_ok {
        return err(StatusCode::FORBIDDEN, "Cross-site request refused.");
    }
    let Some((user_id, username)) = app.auth.whoami(req.headers()) else {
        return err(StatusCode::UNAUTHORIZED, "Sign in to create a board.");
    };
    let Some(admin) = &app.jschan_admin else {
        return err(
            StatusCode::SERVICE_UNAVAILABLE,
            "Board creation isn't enabled on this server.",
        );
    };
    let is_admin = app.auth.is_admin_name(&username);
    let quota: i64 = env_or("GATE_BOARDS_PER_USER", "3").parse().unwrap_or(3);
    if !is_admin {
        if app.auth.boards_owned(&user_id) >= quota {
            return err(
                StatusCode::FORBIDDEN,
                &format!("Accounts can create up to {quota} boards."),
            );
        }
        if !app
            .auth
            .allow(&format!("board:{user_id}"), 1, Duration::from_secs(3600))
        {
            return err(
                StatusCode::TOO_MANY_REQUESTS,
                "One new board per hour. Try again later.",
            );
        }
    }
    let Ok(bytes) = axum::body::to_bytes(req.into_body(), 8 * 1024).await else {
        return err(StatusCode::PAYLOAD_TOO_LARGE, "Request too large.");
    };
    let Ok(nb) = serde_json::from_slice::<boards::NewBoard>(&bytes) else {
        return err(StatusCode::BAD_REQUEST, "Bad request.");
    };
    match admin.create(&app.client, &nb).await {
        Ok(uri) => {
            app.auth.record_board(&uri, &user_id);
            tracing::info!(board = %uri, "board created");
            boards::json_response(StatusCode::OK, serde_json::json!({ "uri": uri }))
        }
        Err((status, msg)) => err(status, &msg),
    }
}

async fn error_page(app: &App, status: StatusCode) -> Response {
    let path = app.static_root.join("html").join(format!("{}.html", status.as_u16()));
    let body = tokio::fs::read(&path)
        .await
        .unwrap_or_else(|_| status.to_string().into_bytes());
    let mut r = (status, body).into_response();
    r.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/html; charset=utf-8"),
    );
    finish(r, Cache::Private)
}

const SW_KILLSWITCH: &str = "self.addEventListener('install',()=>self.skipWaiting());\nself.addEventListener('activate',e=>e.waitUntil((async()=>{for(const k of await caches.keys())await caches.delete(k);await self.registration.unregister();for(const c of await self.clients.matchAll({type:'window'}))c.navigate(c.url);})()));\n";

/// Studio pages load remote images/previews, so they get their own (looser) CSP.
fn finish_studio(r: Response, cache: Cache) -> Response {
    let mut r = finish(r, cache);
    r.headers_mut().insert(
        HeaderName::from_static("content-security-policy"),
        HeaderValue::from_static("default-src 'self'; img-src 'self' data: blob: https: http:; media-src 'self' blob: https:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; script-src 'self'; connect-src 'self' https: http:; worker-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"),
    );
    r
}

fn finish(mut r: Response, cache: Cache) -> Response {
    let h = r.headers_mut();
    let cc = match cache {
        Cache::Revalidate => Some("public, max-age=0, must-revalidate"),
        Cache::Short => Some("public, max-age=300, stale-while-revalidate=86400"),
        Cache::Week => Some("public, max-age=604800"),
        Cache::Forever => Some("public, max-age=31536000, immutable"),
        Cache::Private => Some("private, no-store, max-age=0"),
        Cache::Passthrough => None,
    };
    if let Some(cc) = cc {
        h.insert(header::CACHE_CONTROL, HeaderValue::from_static(cc));
    }
    h.insert(
        HeaderName::from_static("content-security-policy"),
        HeaderValue::from_static("default-src 'self'; media-src 'self' blob:; img-src 'self' blob: data:; object-src 'self' blob:; script-src 'self'; style-src 'self' 'unsafe-inline'; frame-src 'self' https://www.youtube-nocookie.com/embed/; connect-src 'self' wss: ; font-src 'self'; frame-ancestors 'self'; base-uri 'self'; form-action 'self'"),
    );
    h.insert(
        HeaderName::from_static("referrer-policy"),
        HeaderValue::from_static("same-origin"),
    );
    h.insert(
        HeaderName::from_static("x-frame-options"),
        HeaderValue::from_static("SAMEORIGIN"),
    );
    h.insert(
        HeaderName::from_static("x-content-type-options"),
        HeaderValue::from_static("nosniff"),
    );
    h.insert(
        HeaderName::from_static("permissions-policy"),
        HeaderValue::from_static("camera=(), microphone=(), geolocation=(), interest-cohort=()"),
    );
    h.insert(
        HeaderName::from_static("x-served-by"),
        HeaderValue::from_static("openchan-gate"),
    );
    h.remove("x-powered-by");
    r
}

async fn health(app: &App) -> Response {
    let backend_check = async {
        tokio::time::timeout(
            Duration::from_secs(2),
            tokio::net::TcpStream::connect(app.upstream.as_str()),
        )
        .await
        .is_ok_and(|r| r.is_ok())
    };
    let api_check = async {
        match &app.studio {
            Some(studio) => Some(api_up(&app.client, studio).await),
            None => None,
        }
    };
    let (backend, api) = tokio::join!(backend_check, api_check);
    let down = degraded(backend, api);
    let ok = down.is_empty();
    let body = serde_json::json!({
        "ok": ok,
        "degraded": down,
        "engine": "jschan",
        "gate": env!("CARGO_PKG_VERSION"),
        "uptime_s": app.started.elapsed().as_secs(),
        "backend_up": backend,
        "api_up": api,
        "static_root": app.static_root.join("html").join("index.html").exists(),
        "blocklist_entries": app.scanner.entries(),
        "files_scanned": app.scanner.files_scanned.load(Ordering::Relaxed),
        "files_blocked": app.scanner.files_blocked.load(Ordering::Relaxed),
    });
    let mut r = (
        if ok {
            StatusCode::OK
        } else {
            StatusCode::SERVICE_UNAVAILABLE
        },
        body.to_string(),
    )
        .into_response();
    r.headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
    r.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    r
}

/// Which parts are down: jschan always counts; the Node API only when configured.
fn degraded(backend: bool, api: Option<bool>) -> Vec<&'static str> {
    let mut down = Vec::new();
    if !backend {
        down.push("jschan");
    }
    if api == Some(false) {
        down.push("api");
    }
    down
}

/// GET http://<upstream>/api/health answers 2xx within 3 s.
async fn api_up(client: &HttpClient, upstream: &str) -> bool {
    let Ok(req) = Request::get(format!("http://{upstream}/api/health")).body(Body::empty()) else {
        return false;
    };
    matches!(
        tokio::time::timeout(Duration::from_secs(3), client.request(req)).await,
        Ok(Ok(r)) if r.status().is_success()
    )
}

// ---------------------------------------------------------------------------
// upload scanning
// ---------------------------------------------------------------------------

async fn scanned_upload(app: &App, req: Request, decoded: &str) -> Response {
    let wants_json = req
        .headers()
        .get(header::ACCEPT)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.contains("application/json"));
    let boundary = req
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| multer::parse_boundary(v).ok());
    // Fail closed: what we can't parse, or can't read as sent, jschan never sees.
    let bad = |msg| deny(wants_json, StatusCode::BAD_REQUEST, "Upload rejected", msg);
    let Some(boundary) = boundary else {
        return bad("That post isn't a valid form upload.");
    };
    let encoded = req
        .headers()
        .get(header::CONTENT_ENCODING)
        .is_some_and(|v| !v.as_bytes().eq_ignore_ascii_case(b"identity"));
    if encoded {
        return bad("Compressed uploads aren't accepted.");
    }
    let (parts, body) = req.into_parts();
    let Ok(bytes) = axum::body::to_bytes(body, app.max_upload).await else {
        return deny(
            wants_json,
            StatusCode::PAYLOAD_TOO_LARGE,
            "Upload too large",
            "That post is larger than this server accepts.",
        );
    };
    let form = match scan::multipart_parts(bytes.clone(), boundary).await {
        Ok(p) => p,
        Err(e) => {
            tracing::debug!(error = %e, "multipart parse failed; refused");
            return bad("That post couldn't be read. Try again.");
        }
    };
    match app.scanner.scan(decoded.to_string(), form).await {
        scan::Outcome::Clean => {}
        scan::Outcome::Blocked => {
            return deny(
                wants_json,
                StatusCode::FORBIDDEN,
                "Upload rejected",
                "A file in this post matches a blocked-content hash list. The post was not accepted.",
            );
        }
        scan::Outcome::TooLarge => {
            return deny(
                wants_json,
                StatusCode::PAYLOAD_TOO_LARGE,
                "Image too large",
                "An image in this post is over 50 megapixels or 16384 pixels on a side. Resize it and try again.",
            );
        }
    }
    proxy(app, Request::from_parts(parts, Body::from(bytes))).await
}

fn deny(json: bool, status: StatusCode, title: &str, message: &str) -> Response {
    if json {
        let mut r = (
            status,
            serde_json::json!({ "title": title, "message": message }).to_string(),
        )
            .into_response();
        r.headers_mut()
            .insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
        r
    } else {
        let html = format!(
            "<!doctype html><meta charset=utf-8><title>{title}</title><link rel=stylesheet href=/css/style.css><div style=\"max-width:40em;margin:4em auto;font-family:sans-serif\"><h1>{title}</h1><p>{message}</p><p><a href=\"javascript:history.back()\">Back</a></p></div>"
        );
        let mut r = (status, html).into_response();
        r.headers_mut().insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("text/html; charset=utf-8"),
        );
        r
    }
}

// ---------------------------------------------------------------------------
// reverse proxy
// ---------------------------------------------------------------------------

const HOP: &[&str] = &[
    "connection",
    "keep-alive",
    "proxy-connection",
    "transfer-encoding",
    "te",
    "trailer",
    "upgrade",
];
const STRIP_IN: &[&str] = &[
    "x-real-ip",
    "x-forwarded-for",
    "forwarded",
    "x-country-code",
    "x-client-cell",
    "x-client-id",
    "x-client-tor",
    "cf-connecting-ip",
    "cf-ipcountry",
    "cf-ray",
    "cf-visitor",
    "true-client-ip",
];

async fn proxy(app: &App, req: Request) -> Response {
    let upstream = app.upstream.clone();
    proxy_to(app, req, &upstream, false).await
}

async fn proxy_to(app: &App, mut req: Request, upstream: &str, studio: bool) -> Response {
    let headers = req.headers();
    let is_upgrade = headers
        .get(header::CONNECTION)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.to_ascii_lowercase().contains("upgrade"))
        && headers.contains_key(header::UPGRADE);

    let ident = ident::from_headers(
        &app.ident_secret,
        headers.get("x-client-cell").and_then(|v| v.to_str().ok()),
        headers.get("x-client-id").and_then(|v| v.to_str().ok()),
        headers.get("x-client-tor").is_some(),
    );
    let host = headers
        .get("x-forwarded-host")
        .or_else(|| headers.get(header::HOST))
        .cloned()
        .unwrap_or_else(|| HeaderValue::from_static("openchan.app"));

    let pq = req
        .uri()
        .path_and_query()
        .map(|p| p.as_str())
        .unwrap_or("/")
        .to_string();
    let uri: hyper::Uri = match format!("http://{}{}", upstream, pq).parse() {
        Ok(u) => u,
        Err(_) => return plain(StatusCode::BAD_REQUEST, "bad uri"),
    };

    let client_upgrade = is_upgrade.then(|| hyper::upgrade::on(&mut req));
    let upgrade_proto = req.headers().get(header::UPGRADE).cloned();
    let (parts, body) = req.into_parts();
    let mut out = Request::builder()
        .method(parts.method)
        .uri(uri)
        .version(hyper::Version::HTTP_11);
    {
        let h = out.headers_mut().unwrap();
        for (k, v) in parts.headers.iter() {
            let name = k.as_str();
            if HOP.contains(&name) || STRIP_IN.contains(&name) || name == "host" || name.starts_with("cf-") {
                continue;
            }
            if name == "cookie" {
                // our account session never leaves the gate
                if let Some(c) = v.to_str().ok().and_then(auth::strip_session) {
                    if let Ok(v) = HeaderValue::from_str(&c) {
                        h.append(k.clone(), v);
                    }
                }
                continue;
            }
            h.append(k.clone(), v.clone());
        }
        h.insert(header::HOST, host);
        h.insert("x-forwarded-proto", HeaderValue::from_static("https"));
        h.insert("x-country-code", HeaderValue::from_static(ident.country));
        if studio {
            // the studio's rate buckets key on a coarse cell: the pseudonym's /64
            if let Some(ip) = ident.ip {
                let s = ip.segments();
                let cell = format!("{:04x}{:04x}{:04x}{:04x}", s[0], s[1], s[2], s[3]);
                h.insert("x-client-cell", HeaderValue::from_str(&cell).unwrap());
            }
        }
        if let Some(ip) = ident.ip {
            let v = HeaderValue::from_str(&ip.to_string()).unwrap();
            h.insert("x-real-ip", v.clone());
            h.insert("x-forwarded-for", v);
        }
        if let Some(proto) = upgrade_proto.filter(|_| is_upgrade) {
            h.insert(header::CONNECTION, HeaderValue::from_static("upgrade"));
            h.insert(header::UPGRADE, proto);
        }
    }
    let out = out.body(body).unwrap();

    let mut resp = match app.client.request(out).await {
        Ok(r) => r,
        Err(e) => {
            tracing::warn!(error = %e, "backend unavailable");
            return error_page(app, StatusCode::BAD_GATEWAY).await;
        }
    };

    if resp.status() == StatusCode::SWITCHING_PROTOCOLS {
        if let Some(client_upgrade) = client_upgrade {
            let backend_upgrade = hyper::upgrade::on(&mut resp);
            tokio::spawn(async move {
                if let (Ok(c), Ok(b)) = (client_upgrade.await, backend_upgrade.await) {
                    let _ = tokio::io::copy_bidirectional(&mut TokioIo::new(c), &mut TokioIo::new(b)).await;
                }
            });
        }
        let mut r = Response::builder().status(StatusCode::SWITCHING_PROTOCOLS);
        for (k, v) in resp.headers() {
            r = r.header(k, v);
        }
        return r.body(Body::empty()).unwrap();
    }

    let (mut parts, body) = resp.into_parts();
    for h in HOP {
        parts.headers.remove(*h);
    }
    Response::from_parts(parts, Body::new(body))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uploads_that_could_run_are_told_from_media() {
        let f = |ext: &str| format!("/file/{}{ext}", "a1".repeat(32));
        for ext in [".png", ".MP4", ".mp3", ".webp"] {
            assert!(RE_UPLOAD_MEDIA.is_match(&f(ext)), "{ext}");
        }
        for ext in [
            ".html",
            ".js",
            ".svg",
            ".xml",
            ".css",
            ".pdf",
            ".glb",
            ".png.html",
            "",
            ".xhtml",
        ] {
            assert!(
                RE_UPLOAD.is_match(&f(ext)) && !RE_UPLOAD_MEDIA.is_match(&f(ext)),
                "{ext}"
            );
        }
        assert!(!RE_UPLOAD.is_match("/file/spoiler.png"));
    }

    #[test]
    fn public_api_writes_are_named() {
        assert!(public_api_write("/api/foryou"));
        assert!(public_api_write("/api/pen"));
        assert!(public_api_write("/api/pen/abc/save"));
        assert!(!public_api_write("/api/pen/abc/list"));
        assert!(!public_api_write("/api/pen/a/b/save"));
        assert!(!public_api_write("/api/pen//save"));
        assert!(public_api_write("/api/canvas"));
        assert!(public_api_write("/api/canvas/t-art-12/ops"));
        assert!(!public_api_write("/api/canvas/t-art-12/admin"));
        assert!(public_api_write("/api/canvas/p-abc/presence"));
        assert!(public_api_write("/api/canvas/p-abc/settings"));
        assert!(public_api_read("/api/canvas"));
        assert!(!public_api_write("/api/canvas/a/b/ops"));
        assert!(!public_api_write("/api/canvas//ops"));
        assert!(!public_api_write("/api/admin/takedown"));
        assert!(!public_api_write("/api/index/start"));
        assert!(public_api_read("/api/canvas/t-art-12"));
    }

    #[test]
    fn public_api_reads() {
        for p in [
            "/api/search",
            "/api/suggest",
            "/api/img",
            "/api/stream",
            "/api/sources",
            "/api/health",
            "/api/public/boards",
            "/api/public/board/x/1",
        ] {
            assert!(public_api_read(p), "{p} should be public");
        }
        for p in [
            "/api/backup.json",
            "/api/index/status",
            "/api/index/search",
            "/api/index/bulk",
            "/api/cache/stats",
            "/api/web/status",
            "/api//search",
            "/api/search/../index/status",
            "/api/searchx",
        ] {
            assert!(!public_api_read(p), "{p} should need an admin");
        }
    }

    #[test]
    fn rel_paths() {
        assert_eq!(safe_rel("/b/thread/1.html").as_deref(), Some("b/thread/1.html"));
        assert!(safe_rel("/../etc/passwd").is_none());
        assert!(safe_rel("/b/../../x").is_none());
    }

    #[test]
    fn private_regex() {
        assert!(RE_PRIVATE.is_match("/b/manage/reports.html"));
        assert!(RE_PRIVATE.is_match("/globalmanage/settings.html"));
        assert!(RE_PRIVATE.is_match("/account.html"));
        assert!(!RE_PRIVATE.is_match("/b/index.html"));
    }

    #[test]
    fn multipart_bodies_are_uploads() {
        let h = |ct: &'static str| {
            let mut h = HeaderMap::new();
            h.insert(header::CONTENT_TYPE, HeaderValue::from_static(ct));
            h
        };
        assert!(is_upload(&Method::POST, &h("multipart/form-data; boundary=x")));
        assert!(is_upload(&Method::POST, &h("Multipart/Form-Data; boundary=x")));
        // no boundary, or a subtype multer won't parse: still an upload, so refused
        assert!(is_upload(&Method::POST, &h("multipart/form-data")));
        assert!(is_upload(&Method::PUT, &h("multipart/mixed; boundary=x")));
        assert!(!is_upload(&Method::POST, &h("application/x-www-form-urlencoded")));
        assert!(!is_upload(&Method::GET, &h("multipart/form-data; boundary=x")));
        assert!(!is_upload(&Method::POST, &HeaderMap::new()));
    }

    #[test]
    fn ident_secret_fails_closed() {
        assert!(check_ident_secret("", false).is_err());
        assert!(check_ident_secret("  ", false).is_err());
        assert!(check_ident_secret("", true).unwrap().is_some());
        assert!(check_ident_secret("short", false).unwrap().is_some());
        assert_eq!(check_ident_secret("0123456789abcdef0123", false), Ok(None));
    }

    #[test]
    fn redirects_stay_same_origin() {
        assert_eq!(same_origin("/b/"), "/b/");
        assert_eq!(same_origin("//evil.com/index.html"), "/evil.com/index.html");
        assert_eq!(same_origin("/\\evil.com/"), "/evil.com/");
        assert_eq!(same_origin("///\\//evil.com"), "/evil.com");
        let r = redirect("//evil.com/index.html");
        assert_eq!(r.headers()[header::LOCATION], "/evil.com/index.html");
    }

    fn test_app(upstream: &str, studio: Option<String>) -> Arc<App> {
        Arc::new(App {
            upstream: upstream.to_string(),
            static_root: PathBuf::from("/nonexistent"),
            studio,
            feed: false,
            web_root: None,
            ident_secret: b"test-secret-0123456789".to_vec(),
            max_upload: 1024,
            scanner: Arc::new(scan::Scanner::new(None, 4, None)),
            client: Client::builder(TokioExecutor::new()).build(HttpConnector::new()),
            started: Instant::now(),
            auth: auth::Auth::open(Path::new(":memory:"), &["openchan.app"]).unwrap(),
            jschan_admin: None,
        })
    }

    async fn get(app: &Arc<App>, path: &str) -> Response {
        let req = Request::builder().uri(path).body(Body::empty()).unwrap();
        handle(State(app.clone()), req).await
    }

    #[tokio::test]
    async fn directory_redirects_cannot_leave_origin() {
        let app = test_app("127.0.0.1:9", None);
        for (path, want) in [
            ("//evil.com/", "/evil.com/index.html"),
            ("//evil", "/evil/"),
            ("///evil/x?y=1", "/evil/x/?y=1"),
            ("/b/", "/b/index.html"),
        ] {
            let r = get(&app, path).await;
            assert_eq!(r.status(), StatusCode::FOUND, "{path}");
            assert_eq!(r.headers()[header::LOCATION], want, "{path}");
        }
    }

    /// A one-route HTTP server answering every request with `status`.
    async fn mock_http(status: &'static str) -> String {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = l.local_addr().unwrap().to_string();
        tokio::spawn(async move {
            while let Ok((mut s, _)) = l.accept().await {
                tokio::spawn(async move {
                    let mut buf = [0u8; 2048];
                    let _ = s.read(&mut buf).await;
                    let resp = format!("HTTP/1.1 {status}\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok");
                    let _ = s.write_all(resp.as_bytes()).await;
                });
            }
        });
        addr
    }

    async fn closed_port() -> String {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        l.local_addr().unwrap().to_string()
    }

    async fn health_of(app: &Arc<App>) -> (StatusCode, serde_json::Value) {
        let r = get(app, "/.gate/health").await;
        let status = r.status();
        let body = axum::body::to_bytes(r.into_body(), 1 << 16).await.unwrap();
        (status, serde_json::from_slice(&body).unwrap())
    }

    #[tokio::test]
    async fn health_checks_jschan_and_api() {
        let jschan = mock_http("200 OK").await;
        let api_ok = mock_http("200 OK").await;
        let api_err = mock_http("500 Internal Server Error").await;
        let down = closed_port().await;

        let (s, b) = health_of(&test_app(&jschan, Some(api_ok.clone()))).await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(b["degraded"], serde_json::json!([]));
        assert_eq!(b["api_up"], true);

        let (s, b) = health_of(&test_app(&jschan, Some(api_err))).await;
        assert_eq!(s, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(b["degraded"], serde_json::json!(["api"]));

        let (s, b) = health_of(&test_app(&jschan, Some(down.clone()))).await;
        assert_eq!(s, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(b["degraded"], serde_json::json!(["api"]));

        let (s, b) = health_of(&test_app(&down, Some(api_ok))).await;
        assert_eq!(s, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(b["degraded"], serde_json::json!(["jschan"]));

        // no API configured: only jschan counts
        let (s, b) = health_of(&test_app(&jschan, None)).await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(b["api_up"], serde_json::Value::Null);
    }

    #[tokio::test]
    async fn admin_routes_are_gated_before_jschan() {
        let jschan = mock_http("200 OK").await;
        let app = test_app(&jschan, None);
        for path in ["/auth/admin/reports", "/auth/admin/boards", "/auth/admin/nope"] {
            let r = get(&app, path).await;
            assert_eq!(r.status(), StatusCode::FORBIDDEN, "{path}");
            assert!(r.headers()[header::CACHE_CONTROL]
                .to_str()
                .unwrap()
                .contains("no-store"));
            let body = axum::body::to_bytes(r.into_body(), 1 << 16).await.unwrap();
            assert_eq!(&body[..], br#"{"error":"admin only"}"#);
        }
    }

    #[test]
    fn cookie_parse() {
        let mut h = HeaderMap::new();
        h.insert(
            header::COOKIE,
            HeaderValue::from_static("a=1; captchaid=0123456789abcdef01234567; z=2"),
        );
        assert_eq!(cookie(&h, "captchaid").as_deref(), Some("0123456789abcdef01234567"));
    }
}
