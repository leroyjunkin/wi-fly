mod db;
mod ie_tree;
mod model;
mod parse;
mod regdb;
mod wifi;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use model::{AdapterInfo, ConnectionInfo, NetworkInfo, ScanResult};
use serde::Serialize;
use tauri::{Emitter, Manager};

/// HTTPS sources for `update_databases`.
const OUI_URL: &str = "https://standards-oui.ieee.org/oui/oui.txt";
const REGDB_URL: &str =
    "https://raw.githubusercontent.com/CaffeeLake/wireless-regdb/refs/heads/master/db.txt";

/// Serialises database updates so the cache on disk and the in-memory state
/// cannot get out of sync when the command is invoked concurrently.
static UPDATE_LOCK: Mutex<()> = Mutex::new(());

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct InterfacesChanged {
    adapters: Vec<AdapterInfo>,
    removed: bool,
}

fn adapter_signature(list: &[AdapterInfo]) -> String {
    list.iter()
        .map(|a| format!("{}|{}|{}", a.id, a.state_code, a.name))
        .collect::<Vec<_>>()
        .join(";")
}

fn poll_adapters() -> Result<Vec<AdapterInfo>, String> {
    wifi::list_adapters_blocking()
}

/// Background hot-plug watcher (USB Wi-Fi adapters plugged in / removed,
/// adapter state changes). Emits `interfaces-changed` only when something
/// actually changed compared to the previous poll.
fn start_hotplug_watcher(handle: tauri::AppHandle) {
    let _ = std::thread::Builder::new()
        .name("wifly-hotplug".to_string())
        .spawn(move || {
            let mut last_sig = String::new();
            let mut prev_ids: Vec<String> = Vec::new();
            loop {
                std::thread::sleep(std::time::Duration::from_secs(2));
                let list = match poll_adapters() {
                    Ok(list) => list,
                    Err(_) => continue,
                };
                let sig = adapter_signature(&list);
                if sig == last_sig {
                    continue;
                }
                let ids: Vec<String> = list.iter().map(|a| a.id.to_ascii_lowercase()).collect();
                let removed = prev_ids.iter().any(|id| !ids.contains(id));
                prev_ids = ids;
                last_sig = sig;
                let _ = handle.emit(
                    "interfaces-changed",
                    InterfacesChanged {
                        adapters: list,
                        removed,
                    },
                );
            }
        });
}

/// Возвращает список Wi-Fi адаптеров, доступных через Native Wifi API.
#[tauri::command]
async fn get_adapters() -> Result<Vec<AdapterInfo>, String> {
    tauri::async_runtime::spawn_blocking(wifi::list_adapters_blocking)
        .await
        .map_err(|e| format!("Внутренняя ошибка потока: {e}"))?
}

/// Запускает сканирование на выбранном адаптере и возвращает снимок всех BSS.
#[tauri::command]
async fn scan_networks(adapter_id: String, wait_ms: Option<u64>) -> Result<ScanResult, String> {
    let wait = wait_ms.unwrap_or(wifi::DEFAULT_SCAN_WAIT_MS);
    tauri::async_runtime::spawn_blocking(move || wifi::scan_blocking(&adapter_id, wait))
        .await
        .map_err(|e| format!("Внутренняя ошибка потока: {e}"))?
}

/// Возвращает информацию о текущем подключении выбранного адаптера.
#[tauri::command]
async fn get_connection(adapter_id: String) -> Result<ConnectionInfo, String> {
    tauri::async_runtime::spawn_blocking(move || wifi::connection_blocking(&adapter_id))
        .await
        .map_err(|e| format!("Внутренняя ошибка потока: {e}"))?
}

/// Обновляет данные одной сети (для кнопки «Обновить» в карточке подробностей).
#[tauri::command]
async fn refresh_network(
    adapter_id: String,
    bssid: String,
    wait_ms: Option<u64>,
) -> Result<Option<NetworkInfo>, String> {
    let wait = wait_ms.unwrap_or(wifi::DEFAULT_SCAN_WAIT_MS);
    tauri::async_runtime::spawn_blocking(move || {
        wifi::refresh_network_blocking(&adapter_id, &bssid, wait)
    })
    .await
    .map_err(|e| format!("Внутренняя ошибка потока: {e}"))?
}

/// Разрывает текущее Wi-Fi подключение выбранного адаптера.
#[tauri::command]
async fn disconnect(adapter_id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || wifi::disconnect_blocking(&adapter_id))
        .await
        .map_err(|e| format!("Внутренняя ошибка потока: {e}"))?
}

/// Открывает системный список доступных Wi-Fi сетей Windows.
#[tauri::command]
fn open_network_flyout() -> Result<(), String> {
    wifi::open_network_flyout_blocking()
}

/// Открывает системную страницу параметров геолокации Windows.
#[tauri::command]
fn open_location_settings() -> Result<(), String> {
    wifi::open_location_settings_blocking()
}

/// Возвращает план каналов 2.4 / 5 / 6 ГГц для страны из встроенной wireless-regdb
/// (`"ALL"` — все стандартные каналы, неизвестный код — мировой домен `00`)
/// и список всех доступных кодов стран.
#[tauri::command]
fn get_country_channels(country_code: String) -> regdb::CountryChannels {
    regdb::country_channels(&country_code)
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct DatabaseUpdateResult {
    oui_entries: usize,
    regdb_countries: usize,
    regdb_rules: usize,
    updated_at_ms: u64,
}

/// Progress chunk emitted while the OUI / RegDB files are downloaded.
#[derive(Serialize, Clone)]
struct DatabaseProgress {
    stage: &'static str,
    downloaded: u64,
    total: Option<u64>,
    percent: Option<u8>,
}

fn emit_database_progress(
    app: &tauri::AppHandle,
    stage: &'static str,
    downloaded: u64,
    total: Option<u64>,
) {
    let percent = total.filter(|&t| t > 0).map(|t| {
        let done = downloaded.min(t) as u128;
        ((done * 100 / t as u128).min(100)) as u8
    });
    let _ = app.emit(
        "databases-progress",
        DatabaseProgress {
            stage,
            downloaded,
            total,
            percent,
        },
    );
}

/// Скачивает свежие базы OUI (IEEE) и wireless-regdb по HTTPS, проверяет их,
/// сжимает gzip и атомарно сохраняет в `app_data_dir()`. Обновлённые базы
/// применяются сразу и загружаются при следующих запусках; встроенные в
/// бинарник копии остаются офлайн-фолбэком.
#[tauri::command]
async fn update_databases(app: tauri::AppHandle) -> Result<DatabaseUpdateResult, String> {
    let result = {
        let app_for_blocking = app.clone();
        async move {
            let dir = app_for_blocking
                .path()
                .app_data_dir()
                .map_err(|e| format!("Не удалось получить каталог данных приложения: {e}"))?;
            tauri::async_runtime::spawn_blocking(move || {
                update_databases_blocking(&dir, &app_for_blocking)
            })
            .await
            .map_err(|e| format!("Внутренняя ошибка потока: {e}"))?
        }
        .await
    };

    // Always signal completion after every `databases-progress` event, both on
    // success (with the update result) and on failure (`null`).
    match result {
        Ok(done) => {
            let _ = app.emit("databases-updated", Some(done.clone()));
            Ok(done)
        }
        Err(err) => {
            let _ = app.emit("databases-updated", Option::<DatabaseUpdateResult>::None);
            Err(err)
        }
    }
}

fn update_databases_blocking(
    dir: &Path,
    app: &tauri::AppHandle,
) -> Result<DatabaseUpdateResult, String> {
    let _guard = UPDATE_LOCK
        .lock()
        .map_err(|_| "Обновление баз уже выполняется".to_string())?;

    let oui_raw = db::download_https(OUI_URL, |downloaded, total| {
        emit_database_progress(app, "oui", downloaded, total);
    })?;
    let regdb_raw = db::download_https(REGDB_URL, |downloaded, total| {
        emit_database_progress(app, "regdb", downloaded, total);
    })?;

    let oui_update = parse::prepare_update(&oui_raw)?;
    let regdb_update = regdb::prepare_update(&regdb_raw)?;

    let oui_gz = db::gzip_best(&oui_raw)?;
    let regdb_gz = db::gzip_best(&regdb_raw)?;

    db::atomic_write(&dir.join(parse::OUI_CACHE_FILE), &oui_gz)?;
    db::atomic_write(&dir.join(regdb::REGDB_CACHE_FILE), &regdb_gz)?;

    let oui_entries = parse::commit_update(oui_update);
    let (regdb_countries, regdb_rules) = regdb::commit_update(regdb_update);

    Ok(DatabaseUpdateResult {
        oui_entries,
        regdb_countries,
        regdb_rules,
        updated_at_ms: model::now_ms(),
    })
}

fn regdb_payload_looks_valid(raw: &[u8]) -> bool {
    let text = String::from_utf8_lossy(raw);
    text.len() > 100
        && text
            .lines()
            .any(|line| line.trim_start().starts_with("country "))
        && text.contains('(')
}

fn regdb_cache_usable(dir: &Path) -> bool {
    let Ok(bytes) = fs::read(dir.join(regdb::REGDB_CACHE_FILE)) else {
        return false;
    };
    let Ok(raw) = db::gunzip(&bytes) else {
        return false;
    };
    regdb_payload_looks_valid(&raw)
}

/// `true` when the wireless-regdb copy embedded at compile time is only an
/// empty placeholder produced by an offline build.
fn regdb_embedded_is_empty() -> bool {
    const REGDB_EMBEDDED_GZ: &[u8] =
        include_bytes!(concat!(env!("OUT_DIR"), "/regdb.txt.gz"));
    match db::gunzip(REGDB_EMBEDDED_GZ) {
        Ok(raw) => !regdb_payload_looks_valid(&raw),
        Err(_) => true,
    }
}

fn database_cache_usable(dir: &Path) -> bool {
    parse::cache_is_usable(dir) && regdb_cache_usable(dir)
}

/// First-run bootstrap: when `app_data_dir()` has no usable OUI/RegDB cache
/// (or the binary was built offline with empty embedded placeholders), fetch
/// both databases in the background and notify the frontend once the new data
/// is active in memory. Never blocks application startup.
fn spawn_database_bootstrap(app: tauri::AppHandle) {
    tauri::async_runtime::spawn(async move {
        let Ok(dir) = app.path().app_data_dir() else {
            return;
        };
        let embedded_empty = parse::embedded_is_empty() || regdb_embedded_is_empty();
        if database_cache_usable(&dir) && !embedded_empty {
            return;
        }
        if let Err(err) = update_databases(app.clone()).await {
            eprintln!("Wi-Fly: не удалось автоматически обновить базы OUI/RegDB: {err}");
        }
    });
}

/* ------------------------------------------------------------------ */
/* External interface locales                                          */
/* ------------------------------------------------------------------ */

const LOCALES_DIR_NAME: &str = "locales";
const LOCALES_TEMPLATE_FILE: &str = "en.template.json";
/// Bundled English dictionary shipped as a reference template for users.
const LOCALES_TEMPLATE: &str = include_str!("../../src/locales/en.json");

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ExternalLocaleFile {
    code: String,
    file_name: String,
    content: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ExternalLocales {
    folder: String,
    fallback: bool,
    files: Vec<ExternalLocaleFile>,
}

/// Creates the locales folder and writes/updates the bundled reference
/// template. Fails when the folder is not writable so the caller can fall
/// back to `app_data_dir()`.
fn prepare_locales_dir(dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| {
        format!(
            "Не удалось подготовить папку переводов: не удалось создать «{}»: {e}",
            dir.display()
        )
    })?;
    fs::write(dir.join(LOCALES_TEMPLATE_FILE), LOCALES_TEMPLATE)
        .map_err(|e| format!("Не удалось подготовить папку переводов: {e}"))
}

/// Prefers `<exe dir>/locales`; if the installation folder is read-only
/// (Program Files, mounted image, …) uses `app_data_dir()/locales` instead.
/// Returns the folder and whether the fallback location was used.
fn resolve_locales_dir(app: &tauri::AppHandle) -> Result<(PathBuf, bool), String> {
    if let Some(exe_dir) = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(Path::to_path_buf))
    {
        let candidate = exe_dir.join(LOCALES_DIR_NAME);
        if prepare_locales_dir(&candidate).is_ok() {
            return Ok((candidate, false));
        }
    }
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Не удалось получить каталог данных приложения: {e}"))?;
    let fallback = base.join(LOCALES_DIR_NAME);
    prepare_locales_dir(&fallback)?;
    Ok((fallback, true))
}

/// Ensures the external locales folder exists (with `en.template.json`) and
/// returns every user `*.json` file found there; the frontend parses and
/// applies them to the active dictionaries.
#[tauri::command]
fn load_external_locales(app: tauri::AppHandle) -> Result<ExternalLocales, String> {
    let (folder, fallback) = resolve_locales_dir(&app)?;
    let entries =
        fs::read_dir(&folder).map_err(|e| format!("Не удалось прочитать папку переводов: {e}"))?;
    let mut files = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(file_name) = path
            .file_name()
            .and_then(|name| name.to_str())
            .map(|name| name.to_string())
        else {
            continue;
        };
        let lower = file_name.to_ascii_lowercase();
        if !lower.ends_with(".json") || lower == LOCALES_TEMPLATE_FILE {
            continue;
        }
        let code = lower.trim_end_matches(".json").to_string();
        // `foo.bar.json` is not a locale code (`en.template.json` never gets here).
        if code.is_empty() || code.contains('.') {
            continue;
        }
        let Ok(content) = fs::read_to_string(&path) else {
            continue;
        };
        files.push(ExternalLocaleFile {
            code,
            file_name,
            content,
        });
    }
    files.sort_by(|a, b| {
        a.code
            .cmp(&b.code)
            .then_with(|| a.file_name.cmp(&b.file_name))
    });
    Ok(ExternalLocales {
        folder: folder.to_string_lossy().to_string(),
        fallback,
        files,
    })
}

#[cfg(target_os = "windows")]
fn launch_folder(folder: &Path) -> std::io::Result<()> {
    std::process::Command::new("explorer")
        .arg(folder)
        .spawn()
        .map(|_| ())
}

#[cfg(target_os = "macos")]
fn launch_folder(folder: &Path) -> std::io::Result<()> {
    std::process::Command::new("open")
        .arg(folder)
        .spawn()
        .map(|_| ())
}

#[cfg(all(unix, not(target_os = "macos")))]
fn launch_folder(folder: &Path) -> std::io::Result<()> {
    std::process::Command::new("xdg-open")
        .arg(folder)
        .spawn()
        .map(|_| ())
}

#[cfg(not(any(target_os = "windows", target_os = "macos", unix)))]
fn launch_folder(_folder: &Path) -> std::io::Result<()> {
    Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "opening folders is not supported on this platform",
    ))
}

/// Opens the external locales folder in the system file manager.
#[tauri::command]
fn open_locales_folder(app: tauri::AppHandle) -> Result<String, String> {
    let (folder, _) = resolve_locales_dir(&app)?;
    launch_folder(&folder).map_err(|e| format!("Не удалось открыть папку переводов: {e}"))?;
    Ok(folder.to_string_lossy().to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // `fs` must be registered before `dialog`: the dialog plugin grants
        // the runtime fs scope access to the file the user picked.
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            // Обновлённые базы из app_data_dir() приоритетнее встроенных;
            // при отсутствии/повреждении кэша используются встроенные .gz.
            if let Ok(dir) = app.path().app_data_dir() {
                parse::load_cached(&dir);
                regdb::load_cached(&dir);
            }
            spawn_database_bootstrap(app.handle().clone());
            start_hotplug_watcher(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_adapters,
            scan_networks,
            get_connection,
            refresh_network,
            disconnect,
            open_network_flyout,
            open_location_settings,
            get_country_channels,
            update_databases,
            load_external_locales,
            open_locales_folder
        ])
        .run(tauri::generate_context!())
        .expect("Не удалось запустить приложение Wi-Fly");
}
