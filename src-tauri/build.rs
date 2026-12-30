use std::env;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;

use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;

const OUI_URL: &str = "https://standards-oui.ieee.org/oui/oui.txt";
const REGDB_URL: &str =
    "https://raw.githubusercontent.com/CaffeeLake/wireless-regdb/refs/heads/master/db.txt";

struct DatabaseSpec {
    /// Source file name in the project (optional local override).
    name: &'static str,
    /// HTTPS source used when neither a local file nor a cached archive exists.
    url: &'static str,
    /// Rejects HTML error pages and truncated downloads.
    validate: fn(&[u8]) -> bool,
}

const DATABASES: [DatabaseSpec; 2] = [
    DatabaseSpec {
        name: "oui.txt",
        url: OUI_URL,
        validate: validate_oui,
    },
    DatabaseSpec {
        name: "regdb.txt",
        url: REGDB_URL,
        validate: validate_regdb,
    },
];

fn validate_oui(data: &[u8]) -> bool {
    let text = String::from_utf8_lossy(data);
    let entries = text
        .lines()
        .filter(|line| {
            let Some(pos) = line.find("(hex)") else {
                return false;
            };
            !line[pos + "(hex)".len()..].trim().is_empty()
                && line[..pos].trim().split('-').count() == 3
        })
        .count();
    entries >= 1_000
}

fn validate_regdb(data: &[u8]) -> bool {
    let text = String::from_utf8_lossy(data);
    text.len() > 100
        && text
            .lines()
            .any(|line| line.trim_start().starts_with("country "))
        && text.contains('(')
}

/// Compresses `data` (possibly empty) as a valid gzip archive at `dest`.
fn write_gzip(dest: &Path, data: &[u8]) -> Result<(), String> {
    let file = File::create(dest)
        .map_err(|e| format!("не удалось создать {}: {e}", dest.display()))?;
    let mut encoder = GzEncoder::new(file, Compression::best());
    encoder
        .write_all(data)
        .map_err(|e| format!("ошибка сжатия {}: {e}", dest.display()))?;
    let mut file = encoder
        .finish()
        .map_err(|e| format!("ошибка записи {}: {e}", dest.display()))?;
    file.flush()
        .map_err(|e| format!("ошибка записи {}: {e}", dest.display()))
}

/// Reads and decompresses an existing archive; `None` means it is missing or
/// corrupt.
fn read_gzip(path: &Path) -> Option<Vec<u8>> {
    let bytes = fs::read(path).ok()?;
    let mut decoder = GzDecoder::new(bytes.as_slice());
    let mut out = Vec::new();
    decoder.read_to_end(&mut out).ok()?;
    Some(out)
}

fn local_source(manifest_dir: &Path, name: &str) -> Option<PathBuf> {
    let mut candidates = vec![manifest_dir.join(name)];
    if let Some(root) = manifest_dir.parent() {
        candidates.push(root.join(name));
    }
    // Cargo reruns the script when a local override is added, changed or removed.
    for candidate in &candidates {
        println!("cargo:rerun-if-changed={}", candidate.display());
    }
    candidates.into_iter().find(|path| path.is_file())
}

/// Downloads over HTTPS with the system `curl` (bundled with Windows 10 1803+
/// and present on typical Linux/macOS build hosts). Any failure is non-fatal:
/// the caller falls back to an empty gzip so offline builds still succeed.
fn download_https(url: &str, tmp_dir: &Path, name: &str) -> Option<Vec<u8>> {
    let tmp = tmp_dir.join(format!("wifly-build-{}-{name}", std::process::id()));
    let _ = fs::remove_file(&tmp);
    let status = Command::new("curl")
        .args([
            "-fsSL",
            "--retry",
            "2",
            "--retry-delay",
            "1",
            "--connect-timeout",
            "20",
            "--max-time",
            "180",
            "-o",
        ])
        .arg(&tmp)
        .arg(url)
        .status();
    let data = match status {
        Ok(status) if status.success() => fs::read(&tmp).ok(),
        _ => None,
    };
    let _ = fs::remove_file(&tmp);
    data
}

fn ensure_database(spec: &DatabaseSpec, manifest_dir: &Path, out_dir: &Path) {
    let dest = out_dir.join(format!("{}.gz", spec.name));

    // 1. Local source file, when checked out or placed manually by the builder.
    if let Some(source) = local_source(manifest_dir, spec.name) {
        match fs::read(&source) {
            Ok(data) if (spec.validate)(&data) => {
                write_gzip(&dest, &data).unwrap_or_else(|e| panic!("{e}"));
                return;
            }
            Ok(_) => println!(
                "cargo:warning=файл {} не похож на базу {}, пробую другой источник",
                source.display(),
                spec.name
            ),
            Err(e) => println!(
                "cargo:warning=не удалось прочитать {}: {e}",
                source.display()
            ),
        }
    }

    // 2. A previously built non-empty archive in OUT_DIR.
    if let Some(data) = read_gzip(&dest) {
        if !data.is_empty() && (spec.validate)(&data) {
            return;
        }
    }

    // 3. Download the latest database over HTTPS.
    if let Some(data) = download_https(spec.url, out_dir, spec.name) {
        if (spec.validate)(&data) {
            write_gzip(&dest, &data).unwrap_or_else(|e| panic!("{e}"));
            return;
        }
        println!(
            "cargo:warning=загруженный {} не прошёл проверку, использую офлайн-заглушку",
            spec.name
        );
    } else {
        println!(
            "cargo:warning=не удалось скачать {} ({}), использую офлайн-заглушку; база будет загружена при первом запуске",
            spec.name, spec.url
        );
    }

    // 4. Offline fallback: a valid gzip archive with an empty payload. The
    //    application detects it at startup and runs `update_databases`.
    write_gzip(&dest, &[]).unwrap_or_else(|e| panic!("{e}"));
}

fn main() {
    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap());
    let out_dir = PathBuf::from(env::var("OUT_DIR").unwrap());

    for spec in &DATABASES {
        ensure_database(spec, &manifest_dir, &out_dir);
    }

    tauri_build::build()
}
