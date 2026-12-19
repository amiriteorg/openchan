//! Admin moderation bridge: the app's admin screens reach jschan's staff pages
//! through the gate, which holds the site admin's jschan session (boards.rs).
//! Only GATE_ADMIN_USERS get in. jschan cookies, CSRF tokens and raw IPs never
//! reach the browser; posts come back reshaped to a compact form.
//!
//!   GET  /auth/admin/reports?board=&page=
//!   GET  /auth/admin/recent?board=&page=
//!   GET  /auth/admin/boards?page=&search=&sort=activity
//!   POST /auth/admin/action {board, postIds, action, reason?, banDays?, logMessage?}

use std::time::Duration;

use axum::body::Body;
use axum::extract::Request;
use axum::http::{Method, StatusCode};
use axum::response::Response;
use futures_util::future::join_all;
use hyper_util::client::legacy::{connect::HttpConnector, Client};
use percent_encoding::{percent_decode_str, utf8_percent_encode, NON_ALPHANUMERIC};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::auth::Auth;
use crate::boards::{err, json_response, message, JschanAdmin};

type HttpClient = Client<HttpConnector, Body>;

const MAX_POSTS: usize = 50;
const MAX_TEXT: usize = 500;
/// jschan's default limit for ban_reason and log_message.
const MAX_REASON: usize = 100;
const MAX_BAN_DAYS: f64 = 3650.0;

#[derive(Deserialize)]
struct ReportReq {
    board: String,
    #[serde(rename = "postId")]
    post_id: u64,
    reason: String,
}

/// POST /auth/report {board, postId, reason}: a report from anyone, filed with
/// jschan through the staff session (so no captcha), at most 6 an hour and 30
/// a day per network. The reason is the reporter's own words, trimmed.
pub async fn report(
    auth: &Auth,
    admin: Option<&JschanAdmin>,
    client: &HttpClient,
    req: Request,
    cell: &str,
) -> Response {
    if !auth.same_site_json(req.headers()) {
        return err(StatusCode::FORBIDDEN, "Cross-site request refused.");
    }
    let Some(admin) = admin else {
        return err(StatusCode::SERVICE_UNAVAILABLE, "Reporting isn't available right now.");
    };
    let Ok(body) = axum::body::to_bytes(req.into_body(), 4 * 1024).await else {
        return err(StatusCode::PAYLOAD_TOO_LARGE, "Request too large.");
    };
    let Ok(r) = serde_json::from_slice::<ReportReq>(&body) else {
        return err(StatusCode::BAD_REQUEST, "Bad request.");
    };
    let reason: String = r
        .reason
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(MAX_REASON)
        .collect();
    if !valid_board(&r.board) || r.post_id == 0 || r.post_id > (1 << 53) || reason.is_empty() {
        return err(StatusCode::BAD_REQUEST, "Say briefly what's wrong with the post.");
    }
    if !auth.allow(&format!("report-h:{cell}"), 6, Duration::from_secs(3600))
        || !auth.allow(&format!("report-d:{cell}"), 30, Duration::from_secs(86_400))
    {
        return err(
            StatusCode::TOO_MANY_REQUESTS,
            "That's a lot of reports from your network. Try again later.",
        );
    }
    let id = r.post_id.to_string();
    let path = format!("/forms/board/{}/actions", r.board);
    let referer = format!("/{}/index.html", r.board);
    let fields = [
        ("checkedposts", id.as_str()),
        ("report", "1"),
        ("report_reason", reason.as_str()),
    ];
    match admin.post_form(client, &path, &fields, &referer).await {
        Ok((status, _)) if status.is_success() || status.is_redirection() => json_response(
            StatusCode::OK,
            json!({ "ok": true, "message": "Reported. Thanks: a moderator will look at it." }),
        ),
        Ok((status, v)) => {
            let status = if status.as_u16() == 404 {
                status
            } else {
                StatusCode::BAD_GATEWAY
            };
            err(
                status,
                &message(&v).unwrap_or_else(|| "The report didn't go through.".into()),
            )
        }
        Err((status, msg)) => err(status, &msg),
    }
}

pub async fn handle(
    auth: &Auth,
    admin: Option<&JschanAdmin>,
    client: &HttpClient,
    req: Request,
    path: &str,
) -> Response {
    if !auth.is_admin(req.headers()) {
        return err(StatusCode::FORBIDDEN, "admin only");
    }
    let method = req.method().clone();
    if method != Method::GET && !auth.same_site_json(req.headers()) {
        return err(StatusCode::FORBIDDEN, "Cross-site request refused.");
    }
    let Some(admin) = admin else {
        return err(StatusCode::SERVICE_UNAVAILABLE, "moderation bridge not configured");
    };
    let q = req.uri().query().unwrap_or("").to_string();
    let r = match (method.as_str(), path) {
        ("GET", "/auth/admin/reports") => reports(admin, client, &q).await,
        ("GET", "/auth/admin/recent") => recent(admin, client, &q).await,
        ("GET", "/auth/admin/boards") => boards(admin, client, &q).await,
        ("POST", "/auth/admin/action") => {
            let Ok(body) = axum::body::to_bytes(req.into_body(), 16 * 1024).await else {
                return err(StatusCode::PAYLOAD_TOO_LARGE, "Request too large.");
            };
            let Ok(a) = serde_json::from_slice::<ActionReq>(&body) else {
                return err(StatusCode::BAD_REQUEST, "Bad request.");
            };
            match plan(&a) {
                Ok(p) => act(admin, client, p).await,
                Err(e) => Err((StatusCode::BAD_REQUEST, e.into())),
            }
        }
        _ => Err((StatusCode::NOT_FOUND, "Not found.".into())),
    };
    r.unwrap_or_else(|(status, msg)| err(status, &msg))
}

type Res = Result<Response, (StatusCode, String)>;

fn ok(v: Value) -> Res {
    Ok(json_response(StatusCode::OK, v))
}

/* ------------------------------- reads ------------------------------- */

async fn reports(admin: &JschanAdmin, client: &HttpClient, q: &str) -> Res {
    let (board, page) = (board_param(q)?, page_param(q)?);
    // global reports page by 20; a board's reports come all at once
    let path = match &board {
        Some(b) => format!("/{b}/manage/reports.json"),
        None => format!("/globalmanage/reports.json?page={page}"),
    };
    let v = admin.get_json(client, &path).await?;
    ok(json!({ "posts": compact_list(v.get("reports")), "page": page }))
}

async fn recent(admin: &JschanAdmin, client: &HttpClient, q: &str) -> Res {
    let (board, page) = (board_param(q)?, page_param(q)?);
    let path = match &board {
        Some(b) => format!("/{b}/manage/recent.json?page={page}"),
        None => format!("/globalmanage/recent.json?page={page}"),
    };
    let v = admin.get_json(client, &path).await?;
    // jschan's recent.json is oldest-first; newest-first reads better
    let mut posts = compact_list(Some(&v));
    posts.reverse();
    ok(json!({ "posts": posts, "page": page }))
}

async fn boards(admin: &JschanAdmin, client: &HttpClient, q: &str) -> Res {
    let page = page_param(q)?;
    let mut path = format!("/globalmanage/boards.json?page={page}");
    if let Some(s) = query(q, "search").filter(|s| !s.is_empty()) {
        if s.chars().count() > 50 {
            return Err((StatusCode::BAD_REQUEST, "Search: 50 characters at most.".into()));
        }
        path.push_str(&format!("&search={}", utf8_percent_encode(&s, NON_ALPHANUMERIC)));
    }
    if query(q, "sort").as_deref() == Some("activity") {
        path.push_str("&sort=activity");
    }
    let v = admin.get_json(client, &path).await?;
    let list: Vec<Value> = v
        .get("localBoards")
        .and_then(|b| b.as_array())
        .map(|a| a.iter().map(compact_board).collect())
        .unwrap_or_default();
    ok(json!({ "boards": list, "page": page, "maxPage": v.get("maxPage").cloned().unwrap_or(Value::Null) }))
}

fn compact_board(b: &Value) -> Value {
    let s = &b["settings"];
    let num = |k: &str| b.get(k).filter(|v| v.is_number()).cloned().unwrap_or(Value::Null);
    json!({
        "uri": b.get("_id").or_else(|| b.get("uri")).cloned().unwrap_or(Value::Null),
        "name": s.get("name").cloned().unwrap_or(Value::Null),
        "description": s.get("description").cloned().unwrap_or(Value::Null),
        // sequence_value is the next post number
        "posts": b.get("sequence_value").and_then(|v| v.as_i64()).map(|n| (n - 1).max(0)),
        "pph": num("pph"),
        "ppd": num("ppd"),
        "ips": num("ips"),
        "sfw": s.get("sfw").and_then(|v| v.as_bool()).unwrap_or(false),
        "unlisted": s.get("unlistedLocal").and_then(|v| v.as_bool()).unwrap_or(false),
        "tags": b.get("tags").filter(|t| t.is_array()).cloned().unwrap_or(json!([])),
        "lastActivity": b.pointer("/lastPostTimestamp/text").cloned().unwrap_or(Value::Null),
    })
}

fn compact_list(v: Option<&Value>) -> Vec<Value> {
    v.and_then(|v| v.as_array())
        .map(|a| a.iter().map(compact_post).collect())
        .unwrap_or_default()
}

/// One jschan post document, minus everything the admin screens don't need
/// (and never the raw IP).
pub fn compact_post(p: &Value) -> Value {
    let text = p
        .get("nomarkup")
        .and_then(|m| m.as_str())
        .filter(|m| !m.trim().is_empty())
        .map(str::to_string)
        .or_else(|| p.get("message").and_then(|m| m.as_str()).map(plain_text))
        .map(|m| clip(&m, MAX_TEXT));
    let post_spoiler = p.get("spoiler").and_then(|s| s.as_bool()).unwrap_or(false);
    let files: Vec<Value> = p
        .get("files")
        .and_then(|f| f.as_array())
        .map(|a| a.iter().filter_map(|f| compact_file(f, post_spoiler)).collect())
        .unwrap_or_default();
    let mut reports = Vec::new();
    for (key, global) in [("reports", false), ("globalreports", true)] {
        for r in p.get(key).and_then(|r| r.as_array()).into_iter().flatten() {
            reports.push(json!({
                "id": r.get("id").cloned().unwrap_or(Value::Null),
                "reason": r.get("reason").cloned().unwrap_or(Value::Null),
                "date": r.get("date").cloned().unwrap_or(Value::Null),
                "global": global,
            }));
        }
    }
    let thread = p
        .get("thread")
        .filter(|t| t.is_number())
        .cloned()
        .unwrap_or(Value::Null);
    let mut out = json!({
        "board": p.get("board").cloned().unwrap_or(Value::Null),
        "postId": p.get("postId").cloned().unwrap_or(Value::Null),
        "thread": thread,
        "subject": p.get("subject").filter(|s| s.is_string()).cloned().unwrap_or(Value::Null),
        "message": text,
        "name": p.get("name").filter(|s| s.is_string()).cloned().unwrap_or(Value::Null),
        "date": p.get("date").cloned().unwrap_or(Value::Null),
        "files": files,
        "reports": reports,
    });
    if thread.is_null() {
        out["locked"] = json!(truthy(p.get("locked")));
        out["sticky"] = json!(p.get("sticky").and_then(|s| s.as_i64()).unwrap_or(0));
        out["replies"] = json!(p.get("replyposts").and_then(|s| s.as_i64()).unwrap_or(0));
    }
    if let Some(cloak) = p.pointer("/ip/cloak").and_then(|c| c.as_str()) {
        out["ipHash"] = json!(cloak);
    }
    out
}

fn compact_file(f: &Value, post_spoiler: bool) -> Option<Value> {
    let safe = |s: &str| {
        !s.is_empty()
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'_' || b == b'-')
    };
    let filename = f.get("filename").and_then(|v| v.as_str()).filter(|s| safe(s))?;
    let mime = f.get("mimetype").and_then(|v| v.as_str()).unwrap_or("");
    let file = format!("/file/{filename}");
    let thumb = if f.get("hasThumb").and_then(|v| v.as_bool()).unwrap_or(false) {
        let hash = f.get("hash").and_then(|v| v.as_str()).unwrap_or("");
        let ext = f.get("thumbextension").and_then(|v| v.as_str()).unwrap_or("");
        (safe(hash) && (ext.is_empty() || safe(ext))).then(|| format!("/file/thumb/{hash}{ext}"))
    } else {
        // small images are shown as themselves
        mime.starts_with("image/").then(|| file.clone())
    };
    Some(json!({
        "thumb": thumb,
        "file": file,
        "spoiler": post_spoiler || f.get("spoiler").and_then(|v| v.as_bool()).unwrap_or(false),
        "type": mime,
    }))
}

fn truthy(v: Option<&Value>) -> bool {
    match v {
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_i64().unwrap_or(0) != 0,
        _ => false,
    }
}

/// jschan's rendered message HTML as text: tags dropped, line breaks kept, entities decoded.
fn plain_text(html: &str) -> String {
    let mut out = String::new();
    let mut tag: Option<String> = None;
    for c in html.chars() {
        match (&mut tag, c) {
            (None, '<') => tag = Some(String::new()),
            (Some(t), '>') => {
                let t = t.to_ascii_lowercase();
                if t.starts_with("br") || t.starts_with("/p") || t.starts_with("/div") {
                    out.push('\n');
                }
                tag = None;
            }
            (Some(t), c) => t.push(c),
            (None, c) => out.push(c),
        }
    }
    decode_entities(&out)
}

fn decode_entities(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        rest = &rest[i..];
        let end = rest.find(';').filter(|&e| e <= 10);
        let decoded = end.and_then(|e| {
            let name = &rest[1..e];
            let c = match name {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                "nbsp" => Some(' '),
                _ => name
                    .strip_prefix("#x")
                    .or_else(|| name.strip_prefix("#X"))
                    .and_then(|h| u32::from_str_radix(h, 16).ok())
                    .or_else(|| name.strip_prefix('#').and_then(|d| d.parse().ok()))
                    .and_then(char::from_u32),
            };
            c.map(|c| (c, e))
        });
        match decoded {
            Some((c, e)) => {
                out.push(c);
                rest = &rest[e + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

fn clip(s: &str, max: usize) -> String {
    let s = s.trim();
    if s.chars().count() <= max {
        return s.to_string();
    }
    let mut t: String = s.chars().take(max).collect();
    t.truncate(t.trim_end().len());
    t.push('…');
    t
}

/* ------------------------------ params ------------------------------ */

fn query(q: &str, key: &str) -> Option<String> {
    q.split('&').find_map(|kv| {
        let (k, v) = kv.split_once('=').unwrap_or((kv, ""));
        (k == key).then(|| {
            percent_decode_str(&v.replace('+', " "))
                .decode_utf8_lossy()
                .into_owned()
        })
    })
}

fn valid_board(b: &str) -> bool {
    !b.is_empty() && b.len() <= 50 && b.bytes().all(|c| c.is_ascii_alphanumeric())
}

fn board_param(q: &str) -> Result<Option<String>, (StatusCode, String)> {
    match query(q, "board").filter(|b| !b.is_empty()) {
        None => Ok(None),
        Some(b) if valid_board(&b) => Ok(Some(b)),
        Some(_) => Err((StatusCode::BAD_REQUEST, "Bad board.".into())),
    }
}

fn page_param(q: &str) -> Result<u32, (StatusCode, String)> {
    match query(q, "page").filter(|p| !p.is_empty()) {
        None => Ok(1),
        Some(p) => p
            .parse::<u32>()
            .ok()
            .filter(|n| (1..=10_000).contains(n))
            .ok_or_else(|| (StatusCode::BAD_REQUEST, "Bad page.".into())),
    }
}

/* ------------------------------ actions ------------------------------ */

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionReq {
    board: String,
    post_ids: Vec<u64>,
    action: String,
    #[serde(default)]
    reason: Option<String>,
    #[serde(default)]
    ban_days: Option<f64>,
    #[serde(default)]
    log_message: Option<String>,
}

/// An action as jschan modactions form posts (checkedposts added when sent).
#[derive(Debug, PartialEq)]
pub struct Plan {
    board: String,
    posts: Vec<u64>,
    /// One POST each; "dismiss" needs two (board and global reports).
    steps: Vec<Vec<(&'static str, String)>>,
    /// lock/unlock: jschan's lock is a toggle, so only threads not already
    /// in this state are sent.
    lock_target: Option<bool>,
}

/// Trimmed, None if blank, Err if over jschan's limit.
fn short_text(v: &Option<String>) -> Result<Option<String>, ()> {
    let Some(t) = v.as_deref().map(str::trim).filter(|t| !t.is_empty()) else {
        return Ok(None);
    };
    if t.chars().count() > MAX_REASON {
        return Err(());
    }
    Ok(Some(t.to_string()))
}

/// jschan reads ban_duration as e.g. "7d" or "36h" (paramconverter timeFields).
fn ban_duration(days: f64) -> Option<String> {
    if !days.is_finite() || days <= 0.0 || days > MAX_BAN_DAYS {
        return None;
    }
    let hours = ((days * 24.0).round() as u64).max(1);
    Some(if hours.is_multiple_of(24) {
        format!("{}d", hours / 24)
    } else {
        format!("{hours}h")
    })
}

pub fn plan(a: &ActionReq) -> Result<Plan, &'static str> {
    if !valid_board(&a.board) {
        return Err("Bad board.");
    }
    if a.post_ids.is_empty() {
        return Err("Select at least one post.");
    }
    if a.post_ids.len() > MAX_POSTS {
        return Err("At most 50 posts at a time.");
    }
    const MAX_SAFE: u64 = (1 << 53) - 1;
    if a.post_ids.iter().any(|&id| id == 0 || id > MAX_SAFE) {
        return Err("Bad post number.");
    }
    let mut posts = a.post_ids.clone();
    posts.sort_unstable();
    posts.dedup();
    let reason = short_text(&a.reason).map_err(|_| "Reason: 100 characters at most.")?;
    // deletions and the rest are logged publicly with the reason unless told otherwise
    let log = short_text(&a.log_message)
        .map_err(|_| "Log message: 100 characters at most.")?
        .or_else(|| reason.clone());
    let with_log = |mut f: Vec<(&'static str, String)>| {
        if let Some(l) = &log {
            f.push(("log_message", l.clone()));
        }
        f
    };
    let one = |k: &'static str, v: &str| vec![(k, v.to_string())];
    let mut lock_target = None;
    let steps = match a.action.as_str() {
        "delete" => vec![with_log(one("delete", "1"))],
        "delete_file" => vec![with_log(one("delete_file", "1"))],
        "spoiler" => vec![with_log(one("spoiler", "1"))],
        "ban" | "global_ban" => {
            let mut f = one(if a.action == "ban" { "ban" } else { "global_ban" }, "1");
            if let Some(r) = &reason {
                f.push(("ban_reason", r.clone()));
            }
            if let Some(d) = a.ban_days {
                f.push((
                    "ban_duration",
                    ban_duration(d).ok_or("Ban length: 1 hour to 3650 days.")?,
                ));
            }
            vec![with_log(f)]
        }
        // a post can carry board reports and global ones; each is its own action
        "dismiss" => vec![with_log(one("dismiss", "1")), with_log(one("global_dismiss", "1"))],
        "sticky" => vec![with_log(one("sticky", "1"))],
        "unsticky" => vec![with_log(one("sticky", "0"))],
        "lock" | "unlock" => {
            lock_target = Some(a.action == "lock");
            vec![with_log(one("lock", "1"))]
        }
        _ => return Err("Unknown action."),
    };
    Ok(Plan {
        board: a.board.clone(),
        posts,
        steps,
        lock_target,
    })
}

async fn act(admin: &JschanAdmin, client: &HttpClient, plan: Plan) -> Res {
    let mut posts = plan.posts.clone();
    if let Some(want) = plan.lock_target {
        // threads whose lock state differs (a reply or unknown id has no thread page)
        let checks = posts.iter().map(|id| {
            let path = format!("/{}/thread/{id}.json", plan.board);
            async move { admin.get_public(client, &path).await }
        });
        let states = join_all(checks).await;
        posts = posts
            .into_iter()
            .zip(states)
            .filter(|(_, t)| t.as_ref().is_some_and(|t| truthy(t.get("locked")) != want))
            .map(|(id, _)| id)
            .collect();
        if posts.is_empty() {
            let msg = if want { "Already locked." } else { "Already unlocked." };
            return ok(json!({ "ok": true, "message": msg }));
        }
    }
    let ids: Vec<String> = posts.iter().map(u64::to_string).collect();
    let path = format!("/forms/board/{}/modactions", plan.board);
    let referer = format!("/{}/manage/reports.html", plan.board);
    let mut messages: Vec<String> = Vec::new();
    for step in &plan.steps {
        let mut fields: Vec<(&str, &str)> = ids.iter().map(|i| ("checkedposts", i.as_str())).collect();
        fields.extend(step.iter().map(|(k, v)| (*k, v.as_str())));
        let (status, v) = admin.post_form(client, &path, &fields, &referer).await?;
        if !(status.is_success() || status.is_redirection()) {
            let status = match status.as_u16() {
                400 | 404 | 409 => status,
                _ => StatusCode::BAD_GATEWAY,
            };
            let msg = message(&v).unwrap_or_else(|| "The board service refused the action.".into());
            return Err((status, msg));
        }
        messages.push(message(&v).unwrap_or_else(|| "Done.".into()));
    }
    // "No reports to dismiss" from one half of a dismiss is noise if the other half did something
    if messages.iter().any(|m| !m.starts_with("No ")) {
        messages.retain(|m| !m.starts_with("No "));
    }
    messages.dedup();
    ok(json!({ "ok": true, "message": messages.join("; ") }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::{header, HeaderValue};
    use axum::response::IntoResponse;
    use hyper_util::rt::TokioExecutor;
    use std::sync::{Arc, Mutex};

    type Seen = Arc<Mutex<Vec<(String, String, String)>>>;

    fn reports_fixture() -> Value {
        // shape of jschan 1.7 /globalmanage/reports.json (Posts.getGlobalReports)
        json!({
            "reports": [
                {
                    "_id": "6b246e10f329770e8b242300",
                    "date": "2026-12-18T10:00:00.000Z",
                    "u": 1797588000000u64,
                    "name": "Anonymous",
                    "country": null,
                    "board": "b",
                    "postId": 7,
                    "tripcode": null,
                    "capcode": null,
                    "subject": "hello",
                    "message": "<span class=\"greentext\">&gt;be me</span><br>line &amp; two",
                    "messagehash": "x",
                    "nomarkup": ">be me\nline & two",
                    "thread": null,
                    "email": null,
                    "spoiler": false,
                    "signature": null,
                    "address": null,
                    "banmessage": null,
                    "userId": null,
                    "ip": { "cloak": "a1b2c3d4.e5f6a7b.c8d9e0f.IP6", "raw": "fd00::1234", "type": 1 },
                    "files": [
                        {
                            "filename": "abc.jpg", "spoiler": false, "hash": "abc", "originalFilename": "cat.jpg",
                            "mimetype": "image/jpeg", "size": 1000, "extension": ".jpg", "thumbextension": ".jpg",
                            "hasThumb": true, "geometry": { "width": 800, "height": 600 }
                        },
                        { "filename": "small.png", "spoiler": true, "hash": "small", "mimetype": "image/png", "hasThumb": false },
                        { "filename": "../x", "hash": "x", "mimetype": "image/png", "hasThumb": false }
                    ],
                    "globalreports": [
                        { "id": "6b246e10f329770e8b242301", "reason": "spam", "date": "2026-12-18T11:00:00.000Z",
                          "ip": { "cloak": "reporter.IP4", "type": 0 } }
                    ],
                    "quotes": [], "crossquotes": [], "backlinks": [],
                    "replyposts": 3, "replyfiles": 0, "sticky": 0, "locked": 1, "bumplocked": 0, "cyclic": 0
                },
                {
                    "_id": "6b246e10f329770e8b242302",
                    "date": "2026-12-18T12:00:00.000Z",
                    "name": "Anonymous",
                    "board": "b",
                    "postId": 8,
                    "subject": null,
                    "message": "<p>a &lt;b&gt; tag &#39;quoted&#x27; </p>",
                    "nomarkup": null,
                    "thread": 1,
                    "spoiler": false,
                    "ip": { "raw": "fd00::99" },
                    "files": [],
                    "globalreports": [{ "id": "r2", "reason": "off topic", "date": "2026-12-18T12:30:00.000Z" }]
                }
            ],
            "page": 1,
            "ip": null,
            "queryString": ""
        })
    }

    /// A tiny jschan: login, csrf, the staff JSON pages and modactions.
    async fn mock_jschan() -> (String, Seen) {
        use axum::extract::State;
        let seen: Seen = Arc::default();
        async fn route(State(seen): State<Seen>, req: Request) -> Response {
            let method = req.method().to_string();
            let pq = req.uri().path_and_query().unwrap().to_string();
            let cookie = req
                .headers()
                .get(header::COOKIE)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_string();
            let body = axum::body::to_bytes(req.into_body(), 1 << 16).await.unwrap();
            let body = String::from_utf8_lossy(&body).to_string();
            seen.lock().unwrap().push((method.clone(), pq.clone(), body.clone()));
            let json = |status: StatusCode, v: Value| {
                let mut r = (status, v.to_string()).into_response();
                r.headers_mut()
                    .insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
                r
            };
            let path = pq.split('?').next().unwrap().to_string();
            if method == "POST" && path == "/forms/login" {
                let mut r = (StatusCode::FOUND, "").into_response();
                r.headers_mut().insert(
                    header::SET_COOKIE,
                    HeaderValue::from_static("connect.sid=fresh; Path=/; HttpOnly"),
                );
                r.headers_mut().insert(header::LOCATION, HeaderValue::from_static("/"));
                return r;
            }
            if let Some(id) = path.strip_prefix("/b/thread/").and_then(|p| p.strip_suffix(".json")) {
                return match id {
                    "1" => json(StatusCode::OK, json!({ "postId": 1, "thread": null, "locked": 1 })),
                    "2" => json(StatusCode::OK, json!({ "postId": 2, "thread": null, "locked": 0 })),
                    _ => json(StatusCode::NOT_FOUND, json!({})),
                };
            }
            if cookie != "connect.sid=fresh" {
                let mut r = (StatusCode::FOUND, "").into_response();
                r.headers_mut()
                    .insert(header::LOCATION, HeaderValue::from_static("/login.html"));
                return r;
            }
            match (method.as_str(), path.as_str()) {
                ("GET", "/csrf.json") => json(StatusCode::OK, json!({ "token": "tok" })),
                ("GET", "/globalmanage/reports.json") => json(StatusCode::OK, reports_fixture()),
                ("GET", "/globalmanage/recent.json") => {
                    let r = reports_fixture()["reports"].clone();
                    json(StatusCode::OK, json!([r[0], r[1]])) // oldest first, as jschan sends it
                }
                ("GET", "/globalmanage/boards.json") => json(
                    StatusCode::OK,
                    json!({ "localBoards": [{ "_id": "b", "sequence_value": 43, "pph": 1, "ppd": 9, "ips": 4,
                        "settings": { "sfw": false, "name": "Random", "description": "anything", "unlistedLocal": false },
                        "tags": ["misc"], "lastPostTimestamp": { "text": "2h ago", "color": "#fff" }, "owner": "x", "staff": {} }],
                        "page": 1, "maxPage": 1 }),
                ),
                ("POST", "/forms/board/b/actions") => {
                    json(StatusCode::OK, json!({ "title": "Success", "messages": ["Reported"] }))
                }
                ("POST", "/forms/board/b/modactions") => {
                    if !body.starts_with("_csrf=tok&") {
                        return json(StatusCode::FORBIDDEN, json!({ "error": "Invalid CSRF token" }));
                    }
                    if body.contains("checkedposts=999") {
                        return json(
                            StatusCode::NOT_FOUND,
                            json!({ "title": "Not found", "error": "Selected posts not found" }),
                        );
                    }
                    let msg = if body.contains("global_dismiss=1") {
                        "No reports to dismiss"
                    } else {
                        "Done it"
                    };
                    json(StatusCode::OK, json!({ "title": "Success", "messages": [msg] }))
                }
                _ => json(StatusCode::NOT_FOUND, json!({})),
            }
        }
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = l.local_addr().unwrap().to_string();
        let app = axum::Router::new().fallback(route).with_state(seen.clone());
        tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
        (addr, seen)
    }

    fn client() -> HttpClient {
        Client::builder(TokioExecutor::new()).build(HttpConnector::new())
    }

    fn get_req(path: &str, cookie: Option<&str>) -> Request {
        let mut b = Request::builder().uri(path);
        if let Some(c) = cookie {
            b = b.header(header::COOKIE, c);
        }
        b.body(Body::empty()).unwrap()
    }

    fn post_req(path: &str, cookie: &str, body: Value) -> Request {
        Request::builder()
            .method(Method::POST)
            .uri(path)
            .header(header::COOKIE, cookie)
            .header(header::ORIGIN, "https://openchan.app")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_string()))
            .unwrap()
    }

    async fn body(r: Response) -> Value {
        serde_json::from_slice(&axum::body::to_bytes(r.into_body(), 1 << 20).await.unwrap()).unwrap()
    }

    fn path_of(req: &Request) -> String {
        req.uri().path().to_string()
    }

    async fn run(auth: &Auth, admin: Option<&JschanAdmin>, req: Request) -> (StatusCode, Value, Option<String>) {
        let p = path_of(&req);
        let r = handle(auth, admin, &client(), req, &p).await;
        let status = r.status();
        assert_eq!(r.headers()[header::CACHE_CONTROL], "no-store");
        let set_cookie = r
            .headers()
            .get(header::SET_COOKIE)
            .map(|v| v.to_str().unwrap().to_string());
        (status, body(r).await, set_cookie)
    }

    #[tokio::test]
    async fn only_admins_get_through() {
        let (addr, seen) = mock_jschan().await;
        let auth = Auth::for_tests(&["boss_x"]);
        let admin = JschanAdmin::new(&addr, "staff", "pw");
        let alice = auth.test_cookie("alice");
        for req in [
            get_req("/auth/admin/reports", None),
            get_req("/auth/admin/reports", Some(&alice)),
            get_req("/auth/admin/boards", Some("oc_session=forged")),
            post_req(
                "/auth/admin/action",
                &alice,
                json!({ "board": "b", "postIds": [1], "action": "delete" }),
            ),
        ] {
            let (s, v, _) = run(&auth, Some(&admin), req).await;
            assert_eq!(s, StatusCode::FORBIDDEN);
            assert_eq!(v, json!({ "error": "admin only" }));
        }
        assert!(seen.lock().unwrap().is_empty(), "nothing reached jschan");
    }

    #[tokio::test]
    async fn unconfigured_bridge_is_503() {
        let auth = Auth::for_tests(&["boss_x"]);
        let boss = auth.test_cookie("boss_x");
        let (s, v, _) = run(&auth, None, get_req("/auth/admin/reports", Some(&boss))).await;
        assert_eq!(s, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(v["error"], "moderation bridge not configured");
    }

    #[tokio::test]
    async fn admin_reads_reports_and_session_is_renewed() {
        let (addr, seen) = mock_jschan().await;
        let auth = Auth::for_tests(&["boss_x"]);
        let boss = auth.test_cookie("boss_x");
        let admin = JschanAdmin::new(&addr, "staff", "pw");
        admin.set_session("connect.sid=stale");
        let (s, v, set_cookie) = run(&auth, Some(&admin), get_req("/auth/admin/reports", Some(&boss))).await;
        assert_eq!(s, StatusCode::OK, "{v}");
        assert!(set_cookie.is_none(), "jschan's cookie stays in the gate");
        let calls: Vec<String> = seen.lock().unwrap().iter().map(|c| c.1.clone()).collect();
        assert_eq!(
            calls,
            [
                "/globalmanage/reports.json?page=1",
                "/forms/login",
                "/globalmanage/reports.json?page=1"
            ]
        );
        assert_eq!(v["page"], 1);
        let posts = v["posts"].as_array().unwrap();
        assert_eq!(posts.len(), 2);
        assert_eq!(
            posts[0],
            json!({
                "board": "b", "postId": 7, "thread": null, "subject": "hello",
                "message": ">be me\nline & two", "name": "Anonymous", "date": "2026-12-18T10:00:00.000Z",
                "files": [
                    { "thumb": "/file/thumb/abc.jpg", "file": "/file/abc.jpg", "spoiler": false, "type": "image/jpeg" },
                    { "thumb": "/file/small.png", "file": "/file/small.png", "spoiler": true, "type": "image/png" }
                ],
                "reports": [{ "id": "6b246e10f329770e8b242301", "reason": "spam", "date": "2026-12-18T11:00:00.000Z", "global": true }],
                "locked": true, "sticky": 0, "replies": 3,
                "ipHash": "a1b2c3d4.e5f6a7b.c8d9e0f.IP6"
            })
        );
        assert_eq!(posts[1]["thread"], 1);
        assert_eq!(posts[1]["message"], "a <b> tag 'quoted'");
        assert!(posts[1].get("ipHash").is_none(), "no cloak, no ipHash");
        assert!(posts[1].get("locked").is_none());
        let text = v.to_string();
        assert!(!text.contains("fd00::"), "raw IPs never leave the gate");
        assert!(!text.contains("reporter.IP4"));
    }

    #[tokio::test]
    async fn recent_and_boards_are_reshaped() {
        let (addr, seen) = mock_jschan().await;
        let auth = Auth::for_tests(&["boss_x"]);
        let boss = auth.test_cookie("boss_x");
        let admin = JschanAdmin::new(&addr, "staff", "pw");
        let (s, v, _) = run(&auth, Some(&admin), get_req("/auth/admin/recent?page=2", Some(&boss))).await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(v["page"], 2);
        // newest first
        assert_eq!(v["posts"][0]["date"], "2026-12-18T12:00:00.000Z");
        let (s, v, _) = run(
            &auth,
            Some(&admin),
            get_req("/auth/admin/boards?search=ra%20n&sort=activity", Some(&boss)),
        )
        .await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(
            v,
            json!({ "boards": [{ "uri": "b", "name": "Random", "description": "anything", "posts": 42, "pph": 1,
                "ppd": 9, "ips": 4, "sfw": false, "unlisted": false, "tags": ["misc"], "lastActivity": "2h ago" }],
                "page": 1, "maxPage": 1 })
        );
        let calls: Vec<String> = seen.lock().unwrap().iter().map(|c| c.1.clone()).collect();
        assert!(calls.contains(&"/globalmanage/recent.json?page=2".to_string()));
        assert!(calls.contains(&"/globalmanage/boards.json?page=1&search=ra%20n&sort=activity".to_string()));
        // a board's recent posts use its manage page
        let (s, _, _) = run(&auth, Some(&admin), get_req("/auth/admin/recent?board=b", Some(&boss))).await;
        assert_eq!(s, StatusCode::NOT_FOUND); // the mock has no /b/manage/recent.json
        assert!(seen
            .lock()
            .unwrap()
            .iter()
            .any(|c| c.1 == "/b/manage/recent.json?page=1"));
    }

    fn req(v: Value) -> ActionReq {
        serde_json::from_value(v).unwrap()
    }

    fn steps(v: Value) -> Vec<Vec<(&'static str, String)>> {
        plan(&req(v)).unwrap().steps
    }

    fn f(pairs: &[(&'static str, &str)]) -> Vec<(&'static str, String)> {
        pairs.iter().map(|(k, v)| (*k, v.to_string())).collect()
    }

    #[test]
    fn actions_translate_to_jschan_fields() {
        let base = |action: &str| json!({ "board": "b", "postIds": [3, 1, 3], "action": action });
        let p = plan(&req(base("delete"))).unwrap();
        assert_eq!(p.posts, [1, 3]);
        assert_eq!(p.steps, [f(&[("delete", "1")])]);
        let mut d = base("delete");
        d["reason"] = json!("  spam  ");
        assert_eq!(steps(d), [f(&[("delete", "1"), ("log_message", "spam")])]);
        let mut d = base("delete_file");
        d["reason"] = json!("illegal");
        d["logMessage"] = json!("file removed");
        assert_eq!(steps(d), [f(&[("delete_file", "1"), ("log_message", "file removed")])]);
        assert_eq!(steps(base("spoiler")), [f(&[("spoiler", "1")])]);
        let mut b = base("ban");
        b["reason"] = json!("spam");
        b["banDays"] = json!(7);
        assert_eq!(
            steps(b),
            [f(&[
                ("ban", "1"),
                ("ban_reason", "spam"),
                ("ban_duration", "7d"),
                ("log_message", "spam")
            ])]
        );
        let mut b = base("global_ban");
        b["banDays"] = json!(1.5);
        assert_eq!(steps(b), [f(&[("global_ban", "1"), ("ban_duration", "36h")])]);
        assert_eq!(steps(base("global_ban")), [f(&[("global_ban", "1")])]);
        assert_eq!(
            steps(base("dismiss")),
            [f(&[("dismiss", "1")]), f(&[("global_dismiss", "1")])]
        );
        assert_eq!(steps(base("sticky")), [f(&[("sticky", "1")])]);
        assert_eq!(steps(base("unsticky")), [f(&[("sticky", "0")])]);
        let p = plan(&req(base("lock"))).unwrap();
        assert_eq!((p.steps, p.lock_target), (vec![f(&[("lock", "1")])], Some(true)));
        let p = plan(&req(base("unlock"))).unwrap();
        assert_eq!((p.steps, p.lock_target), (vec![f(&[("lock", "1")])], Some(false)));
    }

    #[test]
    fn actions_are_validated() {
        let bad = |v: Value| plan(&req(v)).unwrap_err();
        assert_eq!(
            bad(json!({ "board": "b/../x", "postIds": [1], "action": "delete" })),
            "Bad board."
        );
        assert_eq!(
            bad(json!({ "board": "", "postIds": [1], "action": "delete" })),
            "Bad board."
        );
        assert_eq!(
            bad(json!({ "board": "b", "postIds": [], "action": "delete" })),
            "Select at least one post."
        );
        let many: Vec<u64> = (1..=51).collect();
        assert_eq!(
            bad(json!({ "board": "b", "postIds": many, "action": "delete" })),
            "At most 50 posts at a time."
        );
        assert_eq!(
            bad(json!({ "board": "b", "postIds": [0], "action": "delete" })),
            "Bad post number."
        );
        assert_eq!(
            bad(json!({ "board": "b", "postIds": [1u64 << 53], "action": "delete" })),
            "Bad post number."
        );
        assert_eq!(
            bad(json!({ "board": "b", "postIds": [1], "action": "move" })),
            "Unknown action."
        );
        assert_eq!(
            bad(json!({ "board": "b", "postIds": [1], "action": "edit" })),
            "Unknown action."
        );
        let long = "x".repeat(101);
        assert_eq!(
            bad(json!({ "board": "b", "postIds": [1], "action": "delete", "reason": long })),
            "Reason: 100 characters at most."
        );
        for days in [json!(0), json!(-1), json!(5000)] {
            assert_eq!(
                bad(json!({ "board": "b", "postIds": [1], "action": "ban", "banDays": days })),
                "Ban length: 1 hour to 3650 days."
            );
        }
        // non-numeric ids don't parse at all
        assert!(
            serde_json::from_value::<ActionReq>(json!({ "board": "b", "postIds": ["1"], "action": "delete" })).is_err()
        );
        assert!(
            serde_json::from_value::<ActionReq>(json!({ "board": "b", "postIds": [1.5], "action": "delete" })).is_err()
        );
    }

    #[tokio::test]
    async fn action_posts_the_modactions_form() {
        let (addr, seen) = mock_jschan().await;
        let auth = Auth::for_tests(&["boss_x"]);
        let boss = auth.test_cookie("boss_x");
        let admin = JschanAdmin::new(&addr, "staff", "pw");
        let body = json!({ "board": "b", "postIds": [1, 2], "action": "delete", "reason": "spam & junk" });
        let (s, v, _) = run(&auth, Some(&admin), post_req("/auth/admin/action", &boss, body)).await;
        assert_eq!(s, StatusCode::OK, "{v}");
        assert_eq!(v, json!({ "ok": true, "message": "Done it" }));
        let posted = seen
            .lock()
            .unwrap()
            .iter()
            .find(|c| c.1 == "/forms/board/b/modactions")
            .map(|c| c.2.clone())
            .unwrap();
        assert_eq!(
            posted,
            "_csrf=tok&checkedposts=1&checkedposts=2&delete=1&log_message=spam%20%26%20junk"
        );
    }

    fn report_req(cell_body: Value) -> Request {
        Request::builder()
            .method(Method::POST)
            .uri("/auth/report")
            .header(header::ORIGIN, "https://openchan.app")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(cell_body.to_string()))
            .unwrap()
    }

    #[tokio::test]
    async fn anyone_can_report_within_limits() {
        let (addr, seen) = mock_jschan().await;
        let auth = Auth::for_tests(&["boss_x"]);
        let admin = JschanAdmin::new(&addr, "staff", "pw");
        let ok_body = json!({ "board": "b", "postId": 5, "reason": "  spam   link  " });
        let r = report(&auth, Some(&admin), &client(), report_req(ok_body.clone()), "cell-1").await;
        assert_eq!(r.status(), StatusCode::OK);
        let posted: Vec<String> = seen
            .lock()
            .unwrap()
            .iter()
            .filter(|c| c.1 == "/forms/board/b/actions")
            .map(|c| c.2.clone())
            .collect();
        assert_eq!(posted, ["_csrf=tok&checkedposts=5&report=1&report_reason=spam%20link"]);
        // no reason, bad board
        let r = report(
            &auth,
            Some(&admin),
            &client(),
            report_req(json!({ "board": "b", "postId": 5, "reason": " " })),
            "cell-1",
        )
        .await;
        assert_eq!(r.status(), StatusCode::BAD_REQUEST);
        let r = report(
            &auth,
            Some(&admin),
            &client(),
            report_req(json!({ "board": "../x", "postId": 5, "reason": "x" })),
            "cell-1",
        )
        .await;
        assert_eq!(r.status(), StatusCode::BAD_REQUEST);
        // six an hour per network, then 429; another network is unaffected
        for _ in 0..5 {
            report(&auth, Some(&admin), &client(), report_req(ok_body.clone()), "cell-1").await;
        }
        let r = report(&auth, Some(&admin), &client(), report_req(ok_body.clone()), "cell-1").await;
        assert_eq!(r.status(), StatusCode::TOO_MANY_REQUESTS);
        let r = report(&auth, Some(&admin), &client(), report_req(ok_body), "cell-2").await;
        assert_eq!(r.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn reports_refuse_cross_site_and_need_the_bridge() {
        let auth = Auth::for_tests(&["boss_x"]);
        let mut req = report_req(json!({ "board": "b", "postId": 5, "reason": "x" }));
        req.headers_mut()
            .insert(header::ORIGIN, "https://evil.example".parse().unwrap());
        assert_eq!(
            report(&auth, None, &client(), req, "c").await.status(),
            StatusCode::FORBIDDEN
        );
        let req = report_req(json!({ "board": "b", "postId": 5, "reason": "x" }));
        assert_eq!(
            report(&auth, None, &client(), req, "c").await.status(),
            StatusCode::SERVICE_UNAVAILABLE
        );
    }

    #[tokio::test]
    async fn dismiss_clears_both_report_kinds() {
        let (addr, seen) = mock_jschan().await;
        let auth = Auth::for_tests(&["boss_x"]);
        let boss = auth.test_cookie("boss_x");
        let admin = JschanAdmin::new(&addr, "staff", "pw");
        let body = json!({ "board": "b", "postIds": [5], "action": "dismiss" });
        let (s, v, _) = run(&auth, Some(&admin), post_req("/auth/admin/action", &boss, body)).await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(v["message"], "Done it");
        let posted: Vec<String> = seen
            .lock()
            .unwrap()
            .iter()
            .filter(|c| c.1 == "/forms/board/b/modactions")
            .map(|c| c.2.clone())
            .collect();
        assert_eq!(
            posted,
            [
                "_csrf=tok&checkedposts=5&dismiss=1",
                "_csrf=tok&checkedposts=5&global_dismiss=1"
            ]
        );
    }

    #[tokio::test]
    async fn lock_only_toggles_threads_that_need_it() {
        let (addr, seen) = mock_jschan().await;
        let auth = Auth::for_tests(&["boss_x"]);
        let boss = auth.test_cookie("boss_x");
        let admin = JschanAdmin::new(&addr, "staff", "pw");
        // 1 is locked, 2 is not, 7 is a reply (no thread page)
        for (action, want) in [("lock", "checkedposts=2&"), ("unlock", "checkedposts=1&")] {
            seen.lock().unwrap().clear();
            let body = json!({ "board": "b", "postIds": [1, 2, 7], "action": action });
            let (s, _, _) = run(&auth, Some(&admin), post_req("/auth/admin/action", &boss, body)).await;
            assert_eq!(s, StatusCode::OK);
            let posted = seen
                .lock()
                .unwrap()
                .iter()
                .find(|c| c.1 == "/forms/board/b/modactions")
                .map(|c| c.2.clone())
                .unwrap();
            assert_eq!(posted, format!("_csrf=tok&{want}lock=1"));
        }
        let body = json!({ "board": "b", "postIds": [1], "action": "lock" });
        let (s, v, _) = run(&auth, Some(&admin), post_req("/auth/admin/action", &boss, body)).await;
        assert_eq!(
            (s, v),
            (StatusCode::OK, json!({ "ok": true, "message": "Already locked." }))
        );
    }

    #[tokio::test]
    async fn action_errors_and_csrf() {
        let (addr, _) = mock_jschan().await;
        let auth = Auth::for_tests(&["boss_x"]);
        let boss = auth.test_cookie("boss_x");
        let admin = JschanAdmin::new(&addr, "staff", "pw");
        // jschan's own message comes back
        let body = json!({ "board": "b", "postIds": [999], "action": "delete" });
        let (s, v, _) = run(&auth, Some(&admin), post_req("/auth/admin/action", &boss, body)).await;
        assert_eq!(
            (s, v),
            (StatusCode::NOT_FOUND, json!({ "error": "Selected posts not found" }))
        );
        // validation happens before jschan
        let body = json!({ "board": "b", "postIds": [1], "action": "nuke" });
        let (s, v, _) = run(&auth, Some(&admin), post_req("/auth/admin/action", &boss, body)).await;
        assert_eq!((s, v), (StatusCode::BAD_REQUEST, json!({ "error": "Unknown action." })));
        let (s, _, _) = run(&auth, Some(&admin), post_req("/auth/admin/action", &boss, json!([]))).await;
        assert_eq!(s, StatusCode::BAD_REQUEST);
        let (s, _, _) = run(
            &auth,
            Some(&admin),
            get_req("/auth/admin/reports?board=a.b", Some(&boss)),
        )
        .await;
        assert_eq!(s, StatusCode::BAD_REQUEST);
        let (s, _, _) = run(&auth, Some(&admin), get_req("/auth/admin/recent?page=0", Some(&boss))).await;
        assert_eq!(s, StatusCode::BAD_REQUEST);
        // writes need our Origin and a JSON body, admin or not
        let mut r = post_req(
            "/auth/admin/action",
            &boss,
            json!({ "board": "b", "postIds": [1], "action": "delete" }),
        );
        r.headers_mut()
            .insert(header::ORIGIN, HeaderValue::from_static("https://evil.example"));
        let (s, v, _) = run(&auth, Some(&admin), r).await;
        assert_eq!(
            (s, v),
            (StatusCode::FORBIDDEN, json!({ "error": "Cross-site request refused." }))
        );
    }

    #[test]
    fn text_helpers() {
        assert_eq!(plain_text("a<br>b<p>c</p>&amp;&#60;&#x3e;&bogus;"), "a\nbc\n&<>&bogus;");
        assert_eq!(clip("  abc  ", 5), "abc");
        assert_eq!(clip("abcdef", 3), "abc…");
        assert_eq!(ban_duration(30.0).unwrap(), "30d");
        assert_eq!(ban_duration(0.01).unwrap(), "1h");
        assert_eq!(query("a=1&search=x+y%21", "search").as_deref(), Some("x y!"));
        assert_eq!(query("board", "board").as_deref(), Some(""));
    }
}
