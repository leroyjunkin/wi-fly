//! Shared helpers for the embedded/updatable databases: gzip (de)compression,
//! HTTPS download and atomic cache-file writes.

use std::fs;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;

/// Upper bound for a decompressed database (protects against a corrupted or
/// malicious cache file).
const MAX_DECOMPRESSED_BYTES: u64 = 64 * 1024 * 1024;
/// Size of the chunks read from an HTTP response while reporting progress.
const DOWNLOAD_CHUNK_BYTES: usize = 16 * 1024;

static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Compresses `data` with the best gzip compression level.
pub fn gzip_best(data: &[u8]) -> Result<Vec<u8>, String> {
    let mut encoder = GzEncoder::new(Vec::with_capacity(data.len() / 2), Compression::best());
    encoder
        .write_all(data)
        .map_err(|e| format!("Failed to compress database: {e}"))?;
    encoder
        .finish()
        .map_err(|e| format!("Failed to compress database: {e}"))
}

/// Decompresses a gzip database, rejecting anything larger than 64 MB.
pub fn gunzip(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    GzDecoder::new(bytes)
        .take(MAX_DECOMPRESSED_BYTES + 1)
        .read_to_end(&mut out)
        .map_err(|e| format!("Failed to decompress database: {e}"))?;
    if out.len() as u64 > MAX_DECOMPRESSED_BYTES {
        return Err("Decompressed database exceeds the 64 MB limit".to_string());
    }
    Ok(out)
}

/// Downloads an HTTPS resource in-process with `ureq` (no external processes,
/// so no console windows pop up). The body is read in 16 KB chunks and
/// `on_progress(downloaded_bytes, total_bytes)` is called after every chunk;
/// `total_bytes` is `None` when the server does not send `Content-Length`.
pub fn download_https<F>(url: &str, mut on_progress: F) -> Result<Vec<u8>, String>
where
    F: FnMut(u64, Option<u64>),
{
    let response = ureq::get(url)
        .set(
            "User-Agent",
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Wi-Fly/1.0.0",
        )
        .set("Accept", "text/plain, */*")
        .timeout(std::time::Duration::from_secs(60))
        .call()
        .map_err(|e| format!("Failed to download {url}: {e}"))?;

    let total = response
        .header("Content-Length")
        .and_then(|value| value.trim().parse::<u64>().ok());

    let mut reader = response
        .into_reader()
        .take(MAX_DECOMPRESSED_BYTES + 1);
    let capacity = total
        .unwrap_or(0)
        .min(MAX_DECOMPRESSED_BYTES)
        .min(usize::MAX as u64) as usize;
    let mut out = Vec::with_capacity(capacity);
    let mut buf = [0u8; DOWNLOAD_CHUNK_BYTES];

    on_progress(0, total);

    loop {
        let read = reader
            .read(&mut buf)
            .map_err(|e| format!("Failed to read response from {url}: {e}"))?;
        if read == 0 {
            break;
        }
        out.extend_from_slice(&buf[..read]);
        if out.len() as u64 > MAX_DECOMPRESSED_BYTES {
            return Err(format!(
                "Database downloaded from {url} exceeds the 64 MB limit"
            ));
        }
        on_progress(out.len() as u64, total);
    }

    Ok(out)
}

/// Writes `data` to `path` via a temporary file in the same directory and an
/// atomic rename, creating parent directories as needed.
pub fn atomic_write(path: &Path, data: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create directory {}: {e}", parent.display()))?;
    }
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("database");
    let nonce = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let tmp = path.with_file_name(format!("{name}.{}.{nonce}.tmp", std::process::id()));
    fs::write(&tmp, data).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Failed to write {}: {e}", tmp.display())
    })?;
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Failed to save {}: {e}", path.display())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gzip_roundtrip() {
        let data = b"hello database\n".repeat(100);
        let gz = gzip_best(&data).unwrap();
        assert!(gz.len() < data.len());
        assert_eq!(gunzip(&gz).unwrap(), data);
        assert!(gunzip(b"not a gzip stream").is_err());
    }

    #[test]
    fn atomic_write_replaces_existing_file() {
        let dir = std::env::temp_dir().join(format!("wifly-db-test-{}", std::process::id()));
        let path = dir.join("nested").join("cache.bin");
        atomic_write(&path, b"old").unwrap();
        atomic_write(&path, b"new").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"new");
        let _ = fs::remove_dir_all(&dir);
    }
}
