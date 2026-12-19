//! Upload scanning: every part of a multipart post is hashed (SHA-256; file
//! parts also get a 64-bit difference hash when they decode as an image) and
//! checked against the blocklist before jschan ever sees the request. A match
//! rejects the whole post; only the hashes and the target path are recorded,
//! never the file. Fails closed: a body we can't parse is refused, not passed.

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, RwLock};
use std::time::{Duration, SystemTime};

use bytes::Bytes;
use sha2::{Digest, Sha256};
use tokio::sync::Semaphore;

/// Images over this many pixels are refused, not decoded (a 50 MP RGBA frame
/// is 200 MB; a 48 MP phone photo still fits). Header dimensions are read first, so a tiny decompression bomb
/// never gets its buffer.
pub const MAX_PIXELS: u64 = 50_000_000;
/// Longest side we decode.
const MAX_SIDE: u32 = 16_384;
/// Decoder allocation ceiling per image.
const MAX_ALLOC: u64 = 256 * 1024 * 1024;
/// Posts scanned at once; the rest wait their turn (bounds CPU and memory).
const SCAN_PERMITS: usize = 2;

#[derive(Default)]
pub struct Blocklist {
    sha256: HashSet<[u8; 32]>,
    dhash: Vec<u64>,
}

impl Blocklist {
    /// Lines: `sha256:<64 hex>` or `dhash:<16 hex>`; `#` starts a comment.
    /// A bare 64-hex line is treated as sha256.
    pub fn parse(text: &str) -> Self {
        let mut bl = Blocklist::default();
        for raw in text.lines() {
            let line = raw.split('#').next().unwrap_or("").trim();
            if line.is_empty() {
                continue;
            }
            let (kind, value) = match line.split_once(':') {
                Some((k, v)) => (k.trim().to_ascii_lowercase(), v.trim()),
                None => ("sha256".to_string(), line),
            };
            match kind.as_str() {
                "sha256" => {
                    if let Ok(v) = hex::decode(value) {
                        if let Ok(arr) = <[u8; 32]>::try_from(v.as_slice()) {
                            bl.sha256.insert(arr);
                        }
                    }
                }
                "dhash" => {
                    if let Ok(v) = u64::from_str_radix(value, 16) {
                        bl.dhash.push(v);
                    }
                }
                _ => {}
            }
        }
        bl
    }

    pub fn len(&self) -> usize {
        self.sha256.len() + self.dhash.len()
    }
}

pub struct Scanner {
    pub path: Option<PathBuf>,
    pub max_distance: u32,
    pub quarantine_log: Option<PathBuf>,
    list: RwLock<Blocklist>,
    loaded_mtime: RwLock<Option<SystemTime>>,
    pub files_scanned: AtomicU64,
    pub files_blocked: AtomicU64,
    permits: Arc<Semaphore>,
}

#[derive(Debug)]
pub struct FileVerdict {
    pub sha256: String,
    pub dhash: Option<String>,
    pub blocked_by: Option<&'static str>,
    /// An image too big to hash perceptually; the post is refused.
    pub too_large: bool,
}

/// One multipart part. `file` is true for anything that may be a file to
/// jschan (busboy): a `filename`/`filename*` param, or a non-text type.
pub struct Part {
    pub file: bool,
    pub data: Bytes,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    Clean,
    Blocked,
    TooLarge,
}

impl Scanner {
    pub fn new(path: Option<PathBuf>, max_distance: u32, quarantine_log: Option<PathBuf>) -> Self {
        let s = Scanner {
            path,
            max_distance,
            quarantine_log,
            list: RwLock::new(Blocklist::default()),
            loaded_mtime: RwLock::new(None),
            files_scanned: AtomicU64::new(0),
            files_blocked: AtomicU64::new(0),
            permits: Arc::new(Semaphore::new(SCAN_PERMITS)),
        };
        s.reload_if_changed();
        s
    }

    pub fn entries(&self) -> usize {
        self.list.read().map(|l| l.len()).unwrap_or(0)
    }

    pub fn reload_if_changed(&self) {
        let Some(path) = &self.path else { return };
        let Ok(meta) = std::fs::metadata(path) else { return };
        let mtime = meta.modified().ok();
        if *self.loaded_mtime.read().unwrap() == mtime && mtime.is_some() {
            return;
        }
        match std::fs::read_to_string(path) {
            Ok(text) => {
                let bl = Blocklist::parse(&text);
                tracing::info!(entries = bl.len(), path = %path.display(), "blocklist loaded");
                *self.list.write().unwrap() = bl;
                *self.loaded_mtime.write().unwrap() = mtime;
            }
            Err(e) => tracing::warn!(error = %e, "blocklist read failed"),
        }
    }

    pub fn spawn_reloader(self: &std::sync::Arc<Self>) {
        let me = self.clone();
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(Duration::from_secs(30));
            loop {
                tick.tick().await;
                me.reload_if_changed();
            }
        });
    }

    /// Hash one part. Only file parts get the (costly) perceptual hash.
    pub fn check(&self, data: &[u8], file: bool) -> FileVerdict {
        if file {
            self.files_scanned.fetch_add(1, Ordering::Relaxed);
        }
        let sha: [u8; 32] = Sha256::digest(data).into();
        let (dh, too_large) = match file.then(|| dhash(data)) {
            Some(Ok(h)) => (h, false),
            Some(Err(TooLarge)) => (None, true),
            None => (None, false),
        };
        let list = self.list.read().unwrap();
        let mut blocked_by = None;
        if list.sha256.contains(&sha) {
            blocked_by = Some("sha256");
        } else if let Some(h) = dh {
            if list.dhash.iter().any(|b| (b ^ h).count_ones() <= self.max_distance) {
                blocked_by = Some("dhash");
            }
        }
        if blocked_by.is_some() {
            self.files_blocked.fetch_add(1, Ordering::Relaxed);
        }
        FileVerdict {
            sha256: hex::encode(sha),
            dhash: dh.map(|h| format!("{h:016x}")),
            blocked_by,
            too_large,
        }
    }

    /// Check every part; stops at the first hit. Blocking (CPU-heavy).
    pub fn scan_parts(&self, target: &str, parts: &[Part]) -> Outcome {
        for p in parts {
            let v = self.check(&p.data, p.file);
            if v.blocked_by.is_some() {
                self.record_block(target, &v);
                return Outcome::Blocked;
            }
            if v.too_large {
                return Outcome::TooLarge;
            }
        }
        Outcome::Clean
    }

    /// `scan_parts` off the async runtime, at most SCAN_PERMITS at a time.
    /// The permit moves into the blocking task, so a dropped request can't
    /// free its slot while the scan still runs.
    pub async fn scan(self: &Arc<Self>, target: String, parts: Vec<Part>) -> Outcome {
        let Ok(permit) = self.permits.clone().acquire_owned().await else {
            return Outcome::Blocked;
        };
        let me = self.clone();
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            me.scan_parts(&target, &parts)
        })
        .await
        .unwrap_or(Outcome::Blocked)
    }

    pub fn record_block(&self, target: &str, v: &FileVerdict) {
        tracing::warn!(target_path = target, sha256 = %v.sha256, dhash = ?v.dhash, by = ?v.blocked_by, "upload blocked");
        let Some(p) = &self.quarantine_log else { return };
        let line = serde_json::json!({
            "at": SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0),
            "target": target,
            "sha256": v.sha256,
            "dhash": v.dhash,
            "matched": v.blocked_by,
        })
        .to_string();
        use std::io::Write;
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(p) {
            let _ = writeln!(f, "{line}");
        }
    }
}

/// The image is over MAX_PIXELS / MAX_SIDE / MAX_ALLOC.
#[derive(Debug, PartialEq, Eq)]
pub struct TooLarge;

fn limits() -> image::Limits {
    let mut l = image::Limits::default();
    l.max_image_width = Some(MAX_SIDE);
    l.max_image_height = Some(MAX_SIDE);
    l.max_alloc = Some(MAX_ALLOC);
    l
}

fn reader(data: &[u8]) -> Option<image::ImageReader<std::io::Cursor<&[u8]>>> {
    let mut r = image::ImageReader::new(std::io::Cursor::new(data))
        .with_guessed_format()
        .ok()?;
    r.format()?;
    r.limits(limits());
    Some(r)
}

/// 64-bit difference hash: grayscale 9x8, compare horizontal neighbours.
/// Survives re-encoding, resizing and light edits; good enough to catch
/// re-posts of a known image. Ok(None) for non-images and undecodable data;
/// Err(TooLarge) when the header (or the decoder's budget) says it's too big,
/// so an upscaled copy can't slip past the perceptual check unhashed.
pub fn dhash(data: &[u8]) -> Result<Option<u64>, TooLarge> {
    let over = |e: &image::ImageError| matches!(e, image::ImageError::Limits(_));
    let Some(r) = reader(data) else { return Ok(None) };
    // header only: no pixel buffer yet
    let (w, h) = match r.into_dimensions() {
        Ok(d) => d,
        Err(e) if over(&e) => return Err(TooLarge),
        Err(_) => return Ok(None),
    };
    if w > MAX_SIDE || h > MAX_SIDE || u64::from(w) * u64::from(h) > MAX_PIXELS {
        return Err(TooLarge);
    }
    let Some(r) = reader(data) else { return Ok(None) };
    let img = match r.decode() {
        Ok(i) => i,
        Err(e) if over(&e) => return Err(TooLarge),
        Err(_) => return Ok(None),
    };
    let small = img.resize_exact(9, 8, image::imageops::FilterType::Triangle).to_luma8();
    let mut h: u64 = 0;
    for y in 0..8 {
        for x in 0..8 {
            let l = small.get_pixel(x, y)[0];
            let r = small.get_pixel(x + 1, y)[0];
            h = (h << 1) | u64::from(l > r);
        }
    }
    Ok(Some(h))
}

/// Why a multipart body was refused.
#[derive(Debug)]
pub enum BadBody {
    Parse(multer::Error),
    /// Delimiter count disagrees with the parts multer found: another parser
    /// (jschan's busboy) might split this body differently.
    Ambiguous,
}

impl std::fmt::Display for BadBody {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            BadBody::Parse(e) => write!(f, "{e}"),
            BadBody::Ambiguous => f.write_str("delimiter count mismatch"),
        }
    }
}

/// Walk a buffered multipart body and return every non-empty part. Any parse
/// error is an error: the caller refuses the post instead of passing it on
/// unscanned. Text fields come back too (`file: false`) and get an exact-hash
/// check, so a part busboy calls a file can't hide behind odd headers.
pub async fn multipart_parts(body: Bytes, boundary: String) -> Result<Vec<Part>, BadBody> {
    // every part opens with CRLF--boundary (the first may skip the CRLF) and
    // one more closes the body; anything else means a stray delimiter
    let delim = format!("\r\n--{boundary}");
    let re = regex::bytes::Regex::new(&regex::escape(&delim)).map_err(|_| BadBody::Ambiguous)?;
    let mut delims = re.find_iter(&body).count();
    if body.starts_with(&delim.as_bytes()[2..]) {
        delims += 1;
    }
    let stream = {
        let body = body.clone();
        futures_util::stream::once(async move { Ok::<Bytes, std::convert::Infallible>(body) })
    };
    let mut mp = multer::Multipart::new(stream, boundary);
    let mut out = Vec::new();
    let mut seen = 0usize;
    while let Some(field) = mp.next_field().await.map_err(BadBody::Parse)? {
        seen += 1;
        let file = field.file_name().is_some()
            || field
                .headers()
                .get_all(axum::http::header::CONTENT_DISPOSITION)
                .iter()
                .any(|v| {
                    String::from_utf8_lossy(v.as_bytes())
                        .to_ascii_lowercase()
                        .contains("filename")
                })
            || field
                .headers()
                .get_all(axum::http::header::CONTENT_TYPE)
                .iter()
                .any(|v| {
                    let t = String::from_utf8_lossy(v.as_bytes()).trim().to_ascii_lowercase();
                    !(t.is_empty() || t.starts_with("text/plain"))
                });
        let data = field.bytes().await.map_err(BadBody::Parse)?;
        if !data.is_empty() {
            out.push(Part { file, data });
        }
    }
    if delims != seen + 1 {
        return Err(BadBody::Ambiguous);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_list() {
        let bl = Blocklist::parse(
            "# test\nsha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855\ndhash:00ff00ff00ff00ff # x\n\ngarbage\n",
        );
        assert_eq!(bl.sha256.len(), 1);
        assert_eq!(bl.dhash, vec![0x00ff00ff00ff00ff]);
    }

    #[test]
    fn dhash_stable_across_reencode() {
        let mut img = image::RgbImage::new(64, 48);
        for (x, y, p) in img.enumerate_pixels_mut() {
            *p = image::Rgb([(x * 4) as u8, (y * 5) as u8, ((x + y) * 2) as u8]);
        }
        let mut png = Vec::new();
        img.write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
            .unwrap();
        let big = image::imageops::resize(&img, 128, 96, image::imageops::FilterType::Triangle);
        let mut png2 = Vec::new();
        big.write_to(&mut std::io::Cursor::new(&mut png2), image::ImageFormat::Png)
            .unwrap();
        let a = dhash(&png).unwrap().unwrap();
        let b = dhash(&png2).unwrap().unwrap();
        assert!((a ^ b).count_ones() <= 4, "{a:x} vs {b:x}");
        assert_eq!(dhash(b"not an image"), Ok(None));
    }

    fn crc32(data: &[u8]) -> u32 {
        let mut c = 0xffff_ffffu32;
        for &b in data {
            c ^= u32::from(b);
            for _ in 0..8 {
                c = if c & 1 != 0 { 0xedb8_8320 ^ (c >> 1) } else { c >> 1 };
            }
        }
        !c
    }

    /// A PNG that is all header: claims w x h RGBA, carries a few bytes of IDAT.
    /// Decoding it for real would need w*h*4 bytes.
    fn bomb_png(w: u32, h: u32) -> Vec<u8> {
        let mut out = b"\x89PNG\r\n\x1a\n".to_vec();
        let mut chunk = |kind: &[u8], body: &[u8]| {
            out.extend_from_slice(&(body.len() as u32).to_be_bytes());
            let mut c = kind.to_vec();
            c.extend_from_slice(body);
            out.extend_from_slice(&c);
            out.extend_from_slice(&crc32(&c).to_be_bytes());
        };
        let mut ihdr = Vec::new();
        ihdr.extend_from_slice(&w.to_be_bytes());
        ihdr.extend_from_slice(&h.to_be_bytes());
        ihdr.extend_from_slice(&[8, 6, 0, 0, 0]);
        chunk(b"IHDR", &ihdr);
        chunk(b"IDAT", &[0x78, 0x9c, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01]);
        chunk(b"IEND", &[]);
        out
    }

    #[test]
    fn pixel_cap_refuses_before_decoding() {
        // over the side cap, and under it but over the pixel cap
        assert_eq!(dhash(&bomb_png(20_000, 20_000)), Err(TooLarge));
        assert_eq!(dhash(&bomb_png(8_000, 8_000)), Err(TooLarge));
        assert_eq!(dhash(&bomb_png(100_000, 1)), Err(TooLarge));
        // in budget: not refused (this one is just undecodable)
        assert_eq!(dhash(&bomb_png(64, 64)), Ok(None));
        // and a huge-image file part refuses the whole post
        let s = Scanner::new(None, 4, None);
        let parts = vec![Part {
            file: true,
            data: Bytes::from(bomb_png(30_000, 30_000)),
        }];
        assert_eq!(s.scan_parts("/forms/board/b/post", &parts), Outcome::TooLarge);
        // the same bytes in a text field only get an exact-hash check
        let parts = vec![Part {
            file: false,
            data: Bytes::from(bomb_png(30_000, 30_000)),
        }];
        assert_eq!(s.scan_parts("/forms/board/b/post", &parts), Outcome::Clean);
    }

    const B: &str = "----oc7MA4YWxkTrZu0gW";

    fn body(parts: &[(&str, &[u8])]) -> Bytes {
        let mut out = Vec::new();
        for (headers, data) in parts {
            out.extend_from_slice(format!("--{B}\r\n{headers}\r\n\r\n").as_bytes());
            out.extend_from_slice(data);
            out.extend_from_slice(b"\r\n");
        }
        out.extend_from_slice(format!("--{B}--\r\n").as_bytes());
        Bytes::from(out)
    }

    fn parse(b: Bytes) -> Result<Vec<Part>, BadBody> {
        tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap()
            .block_on(multipart_parts(b, B.to_string()))
    }

    #[test]
    fn post_without_files_passes() {
        // what jschan's post form sends with no file picked
        let b = body(&[
            ("Content-Disposition: form-data; name=\"message\"", b"hello"),
            ("Content-Disposition: form-data; name=\"name\"", b""),
            ("Content-Disposition: form-data; name=\"file\"; filename=\"\"\r\nContent-Type: application/octet-stream", b""),
        ]);
        let parts = parse(b).unwrap();
        assert_eq!(parts.len(), 1);
        assert!(!parts[0].file);
        let s = Scanner::new(None, 4, None);
        assert_eq!(s.scan_parts("/forms/board/b/post", &parts), Outcome::Clean);
    }

    #[test]
    fn every_file_like_part_is_scanned() {
        let png = b"\x89PNG fake";
        let b = body(&[
            ("Content-Disposition: form-data; name=\"message\"", b"hi"),
            (
                "Content-Disposition: form-data; name=\"file\"; filename*=UTF-8''x.png",
                png,
            ),
            (
                "Content-Disposition: form-data; name=\"file\"\r\nContent-Type: application/octet-stream",
                b"raw",
            ),
            (
                "Content-Disposition: form-data; name=\"file\"\r\nContent-Type: image/png",
                b"typed",
            ),
            (
                "Content-Disposition: form-data; name=\"file\"; FILENAME=\"a.jpg\"",
                b"upper",
            ),
        ]);
        let parts = parse(b).unwrap();
        let files: Vec<bool> = parts.iter().map(|p| p.file).collect();
        assert_eq!(files, vec![false, true, true, true, true]);
        // a blocklisted filename* part blocks the post
        let s = Scanner::new(None, 4, None);
        *s.list.write().unwrap() = Blocklist::parse(&format!("sha256:{}", hex::encode(Sha256::digest(png))));
        assert_eq!(s.scan_parts("/forms/board/b/post", &parts), Outcome::Blocked);
        assert_eq!(s.files_blocked.load(Ordering::Relaxed), 1);
        // so does one in a plain text field (exact hash)
        *s.list.write().unwrap() = Blocklist::parse(&format!("sha256:{}", hex::encode(Sha256::digest(b"hi"))));
        assert_eq!(s.scan_parts("/forms/board/b/post", &parts), Outcome::Blocked);
    }

    #[test]
    fn unparseable_bodies_are_refused() {
        // garbage, no delimiters at all
        assert!(parse(Bytes::from_static(b"not multipart at all")).is_err());
        // truncated: no closing delimiter
        let full = body(&[(
            "Content-Disposition: form-data; name=\"file\"; filename=\"a.png\"",
            b"data",
        )]);
        assert!(parse(full.slice(..full.len() - 8)).is_err());
        // broken part headers
        let b = format!("--{B}\r\nContent-Disposition form-data\r\n\r\nx\r\n--{B}--\r\n");
        assert!(parse(Bytes::from(b)).is_err());
        // a stray delimiter after the close, where another parser may look
        let mut v = body(&[("Content-Disposition: form-data; name=\"m\"", b"x")]).to_vec();
        v.extend_from_slice(format!("\r\n--{B}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"b.png\"\r\n\r\nhidden\r\n--{B}--\r\n").as_bytes());
        assert!(matches!(parse(Bytes::from(v)), Err(BadBody::Ambiguous)));
        // or one inside a part that multer reads as plain data
        let b = format!("--{B}\r\nContent-Disposition: form-data; name=\"m\"\r\n\r\nx\r\n--{B}x\r\n--{B}--\r\n");
        assert!(parse(Bytes::from(b)).is_err());
    }
}
