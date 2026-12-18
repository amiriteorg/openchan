//! Upload scanning: every file in a multipart post is hashed (SHA-256, plus a
//! 64-bit difference hash for decodable images) and checked against the
//! blocklist before jschan ever sees the request. A match rejects the whole
//! post; only the hashes and the target path are recorded, never the file.

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::RwLock;
use std::time::{Duration, SystemTime};

use bytes::Bytes;
use sha2::{Digest, Sha256};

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
}

#[derive(Debug)]
pub struct FileVerdict {
    pub sha256: String,
    pub dhash: Option<String>,
    pub blocked_by: Option<&'static str>,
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

    pub fn check(&self, data: &[u8]) -> FileVerdict {
        self.files_scanned.fetch_add(1, Ordering::Relaxed);
        let sha: [u8; 32] = Sha256::digest(data).into();
        let dh = dhash(data);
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
        }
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

/// 64-bit difference hash: grayscale 9x8, compare horizontal neighbours.
/// Survives re-encoding, resizing and light edits; good enough to catch
/// re-posts of a known image. Returns None for non-images.
pub fn dhash(data: &[u8]) -> Option<u64> {
    let mut reader = image::ImageReader::new(std::io::Cursor::new(data)).with_guessed_format().ok()?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(20_000);
    limits.max_image_height = Some(20_000);
    limits.max_alloc = Some(512 * 1024 * 1024);
    reader.limits(limits);
    let img = reader.decode().ok()?;
    let small = img.resize_exact(9, 8, image::imageops::FilterType::Triangle).to_luma8();
    let mut h: u64 = 0;
    for y in 0..8 {
        for x in 0..8 {
            let l = small.get_pixel(x, y)[0];
            let r = small.get_pixel(x + 1, y)[0];
            h = (h << 1) | u64::from(l > r);
        }
    }
    Some(h)
}

/// Walk a buffered multipart body and return each file part's bytes.
pub async fn multipart_files(body: Bytes, boundary: String) -> Result<Vec<(String, Bytes)>, multer::Error> {
    let stream = futures_util::stream::once(async move { Ok::<Bytes, std::convert::Infallible>(body) });
    let mut mp = multer::Multipart::new(stream, boundary);
    let mut out = Vec::new();
    while let Some(field) = mp.next_field().await? {
        let name = field.file_name().map(|s| s.to_string());
        let data = field.bytes().await?;
        if let Some(name) = name {
            if !data.is_empty() {
                out.push((name, data));
            }
        }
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
        img.write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
        let big = image::imageops::resize(&img, 128, 96, image::imageops::FilterType::Triangle);
        let mut png2 = Vec::new();
        big.write_to(&mut std::io::Cursor::new(&mut png2), image::ImageFormat::Png).unwrap();
        let a = dhash(&png).unwrap();
        let b = dhash(&png2).unwrap();
        assert!((a ^ b).count_ones() <= 4, "{a:x} vs {b:x}");
        assert!(dhash(b"not an image").is_none());
    }
}
