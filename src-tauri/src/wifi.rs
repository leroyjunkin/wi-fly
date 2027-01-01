use std::collections::HashMap;
use std::ffi::c_void;
use std::ptr;
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use windows::core::GUID;
use windows::Win32::Foundation::HANDLE;
use windows::Win32::NetworkManagement::WiFi::*;

use crate::model::{
    now_ms, AdapterInfo, ConnectionInfo, NetworkInfo, ScanResult, SpectrumSegment,
};
use crate::parse::{build_network, phy_type_name};

// ---------------------------------------------------------------------------
// WLAN handle
// ---------------------------------------------------------------------------

struct WlanHandle(HANDLE);

impl Drop for WlanHandle {
    fn drop(&mut self) {
        unsafe {
            let _ = WlanCloseHandle(self.0, None);
        }
    }
}

fn open_wlan() -> Result<WlanHandle, String> {
    let mut negotiated = 0u32;
    let mut handle = HANDLE::default();
    let err = unsafe { WlanOpenHandle(2, None, &mut negotiated, &mut handle) };
    if err != 0 {
        return Err(wlan_error(
            err,
            "Не удалось подключиться к службе WLAN AutoConfig",
        ));
    }
    Ok(WlanHandle(handle))
}

fn wlan_error(code: u32, action: &str) -> String {
    let hint = match code {
        5 => " Доступ запрещён: Windows блокирует сканирование без разрешения на геолокацию. Включите службу геолокации и разрешите доступ для классических приложений (Параметры → Конфиденциальность и защита → Геолокация).",
        50 => " Операция не поддерживается драйвером адаптера.",
        87 => " Некорректный параметр запроса.",
        1168 => " Элемент не найден (адаптер мог быть отключён).",
        1062 => " Служба WLAN AutoConfig остановлена — запустите её.",
        31 | 1167 => " Устройство или служба недоступны.",
        _ => "",
    };
    format!("{action} (код Windows {code}).{hint}")
}

// ---------------------------------------------------------------------------
// GUID helpers
// ---------------------------------------------------------------------------

fn guid_to_string(guid: &GUID) -> String {
    let d4 = guid.data4;
    format!(
        "{{{:08x}-{:04x}-{:04x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}}}",
        guid.data1, guid.data2, guid.data3, d4[0], d4[1], d4[2], d4[3], d4[4], d4[5], d4[6], d4[7]
    )
}

fn parse_guid(value: &str) -> Result<GUID, String> {
    let hex: String = value.chars().filter(|c| c.is_ascii_hexdigit()).collect();
    if hex.len() != 32 {
        return Err(format!("Некорректный идентификатор адаптера: {value}"));
    }
    let raw = u128::from_str_radix(&hex, 16)
        .map_err(|_| format!("Некорректный идентификатор адаптера: {value}"))?;
    Ok(GUID::from_u128(raw))
}

fn wide_to_string(buffer: &[u16]) -> String {
    let len = buffer.iter().position(|&c| c == 0).unwrap_or(buffer.len());
    String::from_utf16_lossy(&buffer[..len]).trim().to_string()
}

fn format_bssid(bytes: &[u8; 6]) -> String {
    format!(
        "{:02x}:{:02x}:{:02x}:{:02x}:{:02x}:{:02x}",
        bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5]
    )
}

// ---------------------------------------------------------------------------
// Labels for native enums
// ---------------------------------------------------------------------------

fn state_label(code: u32) -> &'static str {
    match code {
        0 => "Не готов",
        1 => "Подключён",
        2 => "Ad-hoc сеть",
        3 => "Отключение",
        4 => "Отключён",
        5 => "Подключение",
        6 => "Поиск сети",
        7 => "Авторизация",
        _ => "Неизвестно",
    }
}

fn auth_label(code: i32) -> String {
    match code {
        1 => "Open".to_string(),
        2 => "Shared Key".to_string(),
        3 => "WPA".to_string(),
        4 => "WPA-PSK".to_string(),
        5 => "WPA-None".to_string(),
        6 => "WPA2-Enterprise (RSNA)".to_string(),
        7 => "WPA2-Personal (RSNA-PSK)".to_string(),
        8 => "WPA3-Enterprise".to_string(),
        9 => "WPA3-Personal (SAE)".to_string(),
        10 => "OWE".to_string(),
        11 => "WPA3-Enterprise".to_string(),
        _ => format!("Неизвестно ({code})"),
    }
}

fn cipher_label(code: i32) -> String {
    match code {
        0 => "Нет".to_string(),
        1 => "WEP-40".to_string(),
        2 => "TKIP".to_string(),
        4 => "CCMP-128 (AES)".to_string(),
        5 => "WEP-104".to_string(),
        6 => "BIP".to_string(),
        8 => "GCMP-128".to_string(),
        9 => "GCMP-256".to_string(),
        10 => "CCMP-256".to_string(),
        11 => "BIP-GMAC-128".to_string(),
        12 => "BIP-GMAC-256".to_string(),
        13 => "BIP-CMAC-256".to_string(),
        256 => "Use Group Key".to_string(),
        257 => "WEP".to_string(),
        _ => format!("Неизвестно ({code})"),
    }
}

fn phy_display(code: i32) -> &'static str {
    match code {
        4 => "802.11a (OFDM)",
        6 => "802.11g (ERP)",
        7 => "802.11n (HT)",
        8 => "802.11ac (VHT)",
        9 => "802.11ad (DMG)",
        10 => "802.11ax (HE)",
        11 => "802.11be (EHT)",
        1 => "FHSS",
        2 | 5 => "802.11b (DSSS)",
        _ => "Legacy",
    }
}

fn phy_capability(code: i32) -> Option<(&'static str, &'static str, u8)> {
    match code {
        11 => Some(("802.11be (Wi-Fi 7)", "Wi-Fi 7", 7)),
        10 => Some(("802.11ax (Wi-Fi 6/6E)", "Wi-Fi 6/6E", 6)),
        8 => Some(("802.11ac (Wi-Fi 5)", "Wi-Fi 5", 5)),
        7 => Some(("802.11n (Wi-Fi 4)", "Wi-Fi 4", 4)),
        4 | 6 => Some(("802.11a/g", "Legacy", 3)),
        2 | 5 => Some(("802.11b", "Legacy", 3)),
        _ => None,
    }
}

// ---------------------------------------------------------------------------
// Adapters
// ---------------------------------------------------------------------------

fn adapter_from_info(handle: &WlanHandle, info: &WLAN_INTERFACE_INFO) -> AdapterInfo {
    let description = wide_to_string(&info.strInterfaceDescription);
    let name = if description.is_empty() {
        "Wi-Fi адаптер".to_string()
    } else {
        description.clone()
    };
    let state_code = info.isState.0 as u32;
    let connected = state_code == 1;

    // Interface capabilities (supported PHY types).
    let mut supported_phys: Vec<String> = Vec::new();
    let mut max_generation = "Неизвестно".to_string();
    let mut max_generation_rank = 0u8;
    let mut cap_ptr: *mut WLAN_INTERFACE_CAPABILITY = ptr::null_mut();
    let cap_err = unsafe {
        WlanGetInterfaceCapability(handle.0, &info.InterfaceGuid, None, &mut cap_ptr)
    };
    if cap_err == 0 && !cap_ptr.is_null() {
        unsafe {
            let count = ((*cap_ptr).dwNumberOfSupportedPhys as usize).min(64);
            let phys = std::slice::from_raw_parts((*cap_ptr).dot11PhyTypes.as_ptr(), count);
            for phy in phys {
                if let Some((label, gen, rank)) = phy_capability(phy.0) {
                    if !supported_phys.iter().any(|x| x == label) {
                        supported_phys.push(label.to_string());
                    }
                    if rank > max_generation_rank {
                        max_generation_rank = rank;
                        max_generation = gen.to_string();
                    }
                }
            }
            WlanFreeMemory(cap_ptr as *const c_void);
        }
    }

    AdapterInfo {
        id: guid_to_string(&info.InterfaceGuid),
        name,
        description,
        state: state_label(state_code).to_string(),
        state_code,
        connected,
        supported_phys,
        max_generation,
        max_generation_rank,
    }
}

fn enum_adapters(handle: &WlanHandle) -> Result<Vec<AdapterInfo>, String> {
    let mut list_ptr: *mut WLAN_INTERFACE_INFO_LIST = ptr::null_mut();
    let err = unsafe { WlanEnumInterfaces(handle.0, None, &mut list_ptr) };
    if err != 0 {
        return Err(wlan_error(
            err,
            "Не удалось получить список Wi-Fi адаптеров",
        ));
    }
    if list_ptr.is_null() {
        return Ok(Vec::new());
    }

    let adapters = unsafe {
        let count = (*list_ptr).dwNumberOfItems as usize;
        let infos = std::slice::from_raw_parts((*list_ptr).InterfaceInfo.as_ptr(), count);
        infos
            .iter()
            .map(|info| adapter_from_info(handle, info))
            .collect::<Vec<_>>()
    };
    unsafe { WlanFreeMemory(list_ptr as *const c_void) };
    Ok(adapters)
}

// ---------------------------------------------------------------------------
// BSS entries
// ---------------------------------------------------------------------------

struct RawBss {
    entry: WLAN_BSS_ENTRY,
    ies: Vec<u8>,
}

/// Reads the variable-length WLAN_BSS_LIST.
///
/// `wlanBssEntries` is declared as `[WLAN_BSS_ENTRY; 1]`, but the API returns
/// `dwNumberOfItems` contiguous `WLAN_BSS_ENTRY` records starting at that field
/// (`size_of::<WLAN_BSS_ENTRY>()` = 360 bytes each).
///
/// Every record is followed by its optional IE blob. `ulIeOffset` is measured
/// from the beginning of its own `WLAN_BSS_ENTRY` (MSDN) and `ulIeSize` is the
/// blob length; blobs live after the whole entry array, 8-byte aligned.
fn query_bss_entries(handle: &WlanHandle, guid: &GUID) -> Result<Vec<RawBss>, String> {
    let mut list_ptr: *mut WLAN_BSS_LIST = ptr::null_mut();
    let err = unsafe {
        WlanGetNetworkBssList(
            handle.0,
            guid,
            None,
            dot11_BSS_type_any,
            false,
            None,
            &mut list_ptr,
        )
    };
    if err != 0 {
        return Err(wlan_error(err, "Не удалось получить список BSS сетей"));
    }
    if list_ptr.is_null() {
        return Ok(Vec::new());
    }

    let mut entries: Vec<RawBss> = Vec::new();
    unsafe {
        let total = (*list_ptr).dwTotalSize as usize;
        let count = (*list_ptr).dwNumberOfItems as usize;
        let fixed_size = std::mem::size_of::<WLAN_BSS_ENTRY>();
        let list_base = list_ptr as *const u8;
        let entries_start = (*list_ptr).wlanBssEntries.as_ptr() as *const u8;
        let header_offset = (entries_start as usize).saturating_sub(list_base as usize);

        if count > 0 && count.saturating_mul(fixed_size) <= total.saturating_sub(header_offset) {
            let items = std::slice::from_raw_parts((*list_ptr).wlanBssEntries.as_ptr(), count);
            for (index, entry) in items.iter().enumerate() {
                let ie_off = entry.ulIeOffset as usize;
                let ie_len = entry.ulIeSize as usize;
                let mut ies = Vec::new();
                // The IE blob is located relative to the start of its own entry
                // and must lie inside the returned allocation.
                let entry_offset = header_offset.saturating_add(index.saturating_mul(fixed_size));
                if ie_len > 0 && ie_len <= 8192 && ie_off >= fixed_size {
                    if let Some(start) = entry_offset.checked_add(ie_off) {
                        if let Some(end) = start.checked_add(ie_len) {
                            if end <= total {
                                let slice = std::slice::from_raw_parts(list_base.add(start), ie_len);
                                ies = slice.to_vec();
                            }
                        }
                    }
                }
                entries.push(RawBss { entry: *entry, ies });
            }
        }
        WlanFreeMemory(list_ptr as *const c_void);
    }
    Ok(entries)
}

fn valid_rssi(rssi: i32) -> bool {
    (-120..=0).contains(&rssi)
}

fn networks_from_entries(entries: Vec<RawBss>) -> Vec<NetworkInfo> {
    let mut by_bssid: HashMap<String, NetworkInfo> = HashMap::new();
    let mut order: Vec<String> = Vec::new();

    for raw in entries {
        let e = &raw.entry;
        // Skip bogus readings: corrupted/unsupported entries must not pollute
        // the list or the average signal calculation.
        if !valid_rssi(e.lRssi) {
            continue;
        }
        // ucSSID is a fixed 32-byte buffer; everything after uSSIDLength is
        // stale memory, so the slice must be cut strictly by the length.
        let ssid_len = (e.dot11Ssid.uSSIDLength as usize).min(32);
        let ssid = String::from_utf8_lossy(&e.dot11Ssid.ucSSID[..ssid_len])
            .trim_end_matches('\0')
            .trim()
            .to_string();
        let bssid = format_bssid(&e.dot11Bssid);

        let rate_len = (e.wlanRateSet.uRateSetLength as usize).min(126);
        let rates = &e.wlanRateSet.usRateSet[..rate_len];

        let network = build_network(
            &bssid,
            &ssid,
            e.dot11BssType.0 as u32,
            e.dot11BssPhyType.0,
            e.ulChCenterFrequency,
            e.lRssi,
            e.uLinkQuality,
            e.usCapabilityInformation,
            // `usBeaconPeriod` is the Beacon Interval from the fixed beacon
            // field, in Time Units (100 TU = 102.4 ms) — never a beacon count.
            // wlanapi.dll does not expose a received-frames counter.
            e.usBeaconPeriod,
            rates,
            e.bInRegDomain != 0,
            &raw.ies,
        );

        // Keep the strongest duplicate if the driver returns the same BSSID twice.
        match by_bssid.get(&bssid) {
            Some(existing) if existing.rssi >= network.rssi => {}
            Some(_) => {
                by_bssid.insert(bssid, network);
            }
            None => {
                order.push(bssid.clone());
                by_bssid.insert(bssid, network);
            }
        }
    }

    order
        .into_iter()
        .filter_map(|bssid| by_bssid.remove(&bssid))
        .collect()
}

// ---------------------------------------------------------------------------
// Scan completion notifications
// ---------------------------------------------------------------------------

/// Default budget for waiting on `wlan_notification_acm_scan_complete`.
/// The notification normally arrives as soon as the driver refreshes its BSS
/// cache (usually 1–3 s); the budget is only a fallback for adapters that never
/// raise it. Callers may override it via the `wait_ms` command argument.
pub const DEFAULT_SCAN_WAIT_MS: u64 = 3000;

#[derive(Default)]
struct ScanWait {
    complete: bool,
    failed: bool,
}

struct ScanNotificationState {
    guid: GUID,
    wait: Mutex<ScanWait>,
    cv: Condvar,
}

/// Unregisters the notification callback when the scan attempt ends.
struct NotificationSubscription<'a> {
    handle: &'a WlanHandle,
    /// Keeps the callback context alive until after `WlanUnregisterNotification`.
    _state: Arc<ScanNotificationState>,
}

impl Drop for NotificationSubscription<'_> {
    fn drop(&mut self) {
        unsafe {
            let _ = WlanRegisterNotification(
                self.handle.0,
                WLAN_NOTIFICATION_SOURCE_NONE,
                true,
                None,
                None,
                None,
                None,
            );
        }
    }
}

unsafe extern "system" fn scan_notification_callback(
    notification: *mut L2_NOTIFICATION_DATA,
    context: *mut c_void,
) {
    if notification.is_null() || context.is_null() {
        return;
    }
    let data = &*notification;
    if data.NotificationSource != WLAN_NOTIFICATION_SOURCE_ACM {
        return;
    }
    let complete = data.NotificationCode == wlan_notification_acm_scan_complete.0 as u32;
    let failed = data.NotificationCode == wlan_notification_acm_scan_fail.0 as u32;
    if !complete && !failed {
        return;
    }
    let state = &*(context as *const ScanNotificationState);
    if data.InterfaceGuid != state.guid {
        return;
    }
    if let Ok(mut wait) = state.wait.lock() {
        if complete {
            wait.complete = true;
        }
        if failed {
            wait.failed = true;
        }
        state.cv.notify_all();
    }
}

fn subscribe_scan_notifications<'a>(
    handle: &'a WlanHandle,
    guid: &GUID,
) -> Option<(Arc<ScanNotificationState>, NotificationSubscription<'a>)> {
    let state = Arc::new(ScanNotificationState {
        guid: *guid,
        wait: Mutex::new(ScanWait::default()),
        cv: Condvar::new(),
    });
    let err = unsafe {
        WlanRegisterNotification(
            handle.0,
            WLAN_NOTIFICATION_SOURCE_ACM,
            true,
            Some(scan_notification_callback),
            Some(Arc::as_ptr(&state) as *const c_void),
            None,
            None,
        )
    };
    if err != 0 {
        return None;
    }
    let subscription = NotificationSubscription {
        handle,
        _state: Arc::clone(&state),
    };
    Some((state, subscription))
}

/// Blocks until AutoConfig reports scan completion/failure for this adapter or
/// the timeout expires. Returns `(completed, failed)`.
fn wait_for_scan_complete(state: &ScanNotificationState, timeout: Duration) -> (bool, bool) {
    let deadline = Instant::now() + timeout;
    let mut wait = match state.wait.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    loop {
        if wait.complete || wait.failed {
            break;
        }
        let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
            break;
        };
        if remaining.is_zero() {
            break;
        }
        let (guard, result) = match state.cv.wait_timeout(wait, remaining) {
            Ok(pair) => pair,
            Err(poisoned) => poisoned.into_inner(),
        };
        wait = guard;
        if result.timed_out() {
            break;
        }
    }
    (wait.complete, wait.failed)
}

// ---------------------------------------------------------------------------
// Public operations
// ---------------------------------------------------------------------------

pub fn list_adapters_blocking() -> Result<Vec<AdapterInfo>, String> {
    let handle = open_wlan()?;
    let mut adapters = enum_adapters(&handle)?;
    // Connected adapters first, then stable order by description.
    adapters.sort_by(|a, b| {
        b.connected
            .cmp(&a.connected)
            .then_with(|| a.description.cmp(&b.description))
    });
    Ok(adapters)
}

/// Runs `WlanScan` and waits for the AutoConfig `scan_complete` notification
/// (or the timeout) before reading the BSS list. Returns the cached entries,
/// the `WlanScan` error code, and whether the adapter reported `scan_fail`.
fn scan_with_handle(
    handle: &WlanHandle,
    guid: &GUID,
    wait_ms: u64,
) -> Result<(Vec<RawBss>, u32, bool), String> {
    let budget = Duration::from_millis(wait_ms.clamp(150, 5000));
    let subscription = subscribe_scan_notifications(handle, guid);
    let scan_err = unsafe { WlanScan(handle.0, guid, None, None, None) };

    let mut scan_failed = false;
    if scan_err == 0 {
        match &subscription {
            // `WlanScan` is asynchronous. Reading the BSS list as soon as the
            // driver reports completion keeps Wi-Fly in sync with the Windows
            // network list instead of blindly sleeping for a fixed time.
            Some((state, _guard)) => {
                let (_, failed) = wait_for_scan_complete(state, budget);
                scan_failed = failed;
            }
            None => thread::sleep(budget),
        }
    }
    drop(subscription);

    // Even when WlanScan reports an error (e.g. a scan is already in progress),
    // the cached BSS list can still be useful.
    match query_bss_entries(handle, guid) {
        Ok(entries) => Ok((entries, scan_err, scan_failed)),
        Err(list_err) => {
            if scan_err != 0 {
                Err(wlan_error(scan_err, "Не удалось запустить сканирование Wi-Fi"))
            } else {
                Err(list_err)
            }
        }
    }
}

pub fn scan_blocking(adapter_id: &str, wait_ms: u64) -> Result<ScanResult, String> {
    let handle = open_wlan()?;
    let guid = parse_guid(adapter_id)?;
    let id = guid_to_string(&guid);

    let (raw_entries, scan_err, scan_failed) = scan_with_handle(&handle, &guid, wait_ms)?;
    let networks = networks_from_entries(raw_entries);

    if scan_err != 0 && networks.is_empty() {
        return Err(wlan_error(scan_err, "Не удалось запустить сканирование Wi-Fi"));
    }

    let adapters = enum_adapters(&handle)?;
    let adapter = adapters
        .into_iter()
        .find(|a| a.id == id)
        .ok_or_else(|| "Выбранный Wi-Fi адаптер больше не найден".to_string())?;

    let warning = if scan_err != 0 {
        let reason = if scan_err == 5 {
            "Windows не разрешил новый поиск сетей (код 5 — нет доступа к геолокации); показаны последние доступные данные."
                .to_string()
        } else {
            format!(
                "Адаптер вернул предупреждение сканирования (код {scan_err}); показаны последние доступные данные."
            )
        };
        Some(reason)
    } else if scan_failed {
        Some(
            "Адаптер сообщил о сбое сканирования; показаны последние доступные данные."
                .to_string(),
        )
    } else {
        None
    };

    Ok(ScanResult {
        networks,
        adapter,
        timestamp_ms: now_ms(),
        scan_ok: scan_err == 0 && !scan_failed,
        warning,
    })
}

pub fn refresh_network_blocking(
    adapter_id: &str,
    bssid: &str,
    wait_ms: u64,
) -> Result<Option<NetworkInfo>, String> {
    let handle = open_wlan()?;
    let guid = parse_guid(adapter_id)?;
    let (raw_entries, _scan_err, _scan_failed) = scan_with_handle(&handle, &guid, wait_ms)?;
    let target = bssid.trim().to_ascii_lowercase();
    Ok(networks_from_entries(raw_entries)
        .into_iter()
        .find(|n| n.bssid.eq_ignore_ascii_case(&target)))
}

fn disconnected_info(adapter_id: &str, state_code: u32) -> ConnectionInfo {
    ConnectionInfo {
        adapter_id: adapter_id.to_string(),
        connected: false,
        state: state_label(state_code).to_string(),
        state_code,
        ssid: None,
        bssid: None,
        profile_name: None,
        signal_quality: 0,
        rssi_dbm: None,
        rx_rate_mbps: None,
        tx_rate_mbps: None,
        phy_type: None,
        auth_algorithm: None,
        cipher_algorithm: None,
        security_enabled: false,
        one_x_enabled: false,
        bss_type: None,
        network: None,
        timestamp_ms: now_ms(),
    }
}

fn query_interface_state(handle: &WlanHandle, guid: &GUID) -> u32 {
    let mut size = 0u32;
    let mut data: *mut c_void = ptr::null_mut();
    let err = unsafe {
        WlanQueryInterface(
            handle.0,
            guid,
            wlan_intf_opcode_interface_state,
            None,
            &mut size,
            &mut data,
            None,
        )
    };
    let mut state = 0u32;
    if err == 0 && !data.is_null() {
        if size as usize >= std::mem::size_of::<WLAN_INTERFACE_STATE>() {
            unsafe {
                let value = ptr::read_unaligned(data as *const WLAN_INTERFACE_STATE);
                state = value.0 as u32;
            }
        }
        unsafe { WlanFreeMemory(data) };
    }
    state
}

pub fn connection_blocking(adapter_id: &str) -> Result<ConnectionInfo, String> {
    let handle = open_wlan()?;
    let guid = parse_guid(adapter_id)?;
    let id = guid_to_string(&guid);

    let state = query_interface_state(&handle, &guid);
    if state != 1 {
        return Ok(disconnected_info(&id, state));
    }

    let mut size = 0u32;
    let mut data: *mut c_void = ptr::null_mut();
    let err = unsafe {
        WlanQueryInterface(
            handle.0,
            &guid,
            wlan_intf_opcode_current_connection,
            None,
            &mut size,
            &mut data,
            None,
        )
    };
    if err != 0 || data.is_null() {
        // The state might have changed between the two calls (e.g. disconnect).
        let fresh_state = query_interface_state(&handle, &guid);
        if fresh_state != 1 {
            return Ok(disconnected_info(&id, fresh_state));
        }
        return Err(wlan_error(
            err,
            "Не удалось получить данные текущего подключения",
        ));
    }
    if (size as usize) < std::mem::size_of::<WLAN_CONNECTION_ATTRIBUTES>() {
        unsafe { WlanFreeMemory(data) };
        return Err("Драйвер вернул неполные данные текущего подключения".to_string());
    }

    let attrs = unsafe { ptr::read_unaligned(data as *const WLAN_CONNECTION_ATTRIBUTES) };
    unsafe { WlanFreeMemory(data) };

    let is_state = attrs.isState.0 as u32;
    if is_state != 1 {
        return Ok(disconnected_info(&id, is_state));
    }

    // RSSI in dBm (opcode returns LONG data).
    let mut rssi_dbm: Option<i32> = None;
    let mut rssi_size = 0u32;
    let mut rssi_ptr: *mut c_void = ptr::null_mut();
    let rssi_err = unsafe {
        WlanQueryInterface(
            handle.0,
            &guid,
            wlan_intf_opcode_rssi,
            None,
            &mut rssi_size,
            &mut rssi_ptr,
            None,
        )
    };
    if rssi_err == 0 && !rssi_ptr.is_null() {
        if rssi_size >= 4 {
            unsafe {
                rssi_dbm = Some(ptr::read_unaligned(rssi_ptr as *const i32));
            }
        }
        unsafe { WlanFreeMemory(rssi_ptr) };
    }

    let assoc = &attrs.wlanAssociationAttributes;
    let ssid_len = (assoc.dot11Ssid.uSSIDLength as usize).min(32);
    let ssid = String::from_utf8_lossy(&assoc.dot11Ssid.ucSSID[..ssid_len])
        .trim()
        .to_string();
    let bssid = format_bssid(&assoc.dot11Bssid);
    let profile_name = wide_to_string(&attrs.strProfileName);

    let phy_type = phy_display(assoc.dot11PhyType.0);
    let auth_algorithm = auth_label(attrs.wlanSecurityAttributes.dot11AuthAlgorithm.0);
    let cipher_algorithm = cipher_label(attrs.wlanSecurityAttributes.dot11CipherAlgorithm.0);

    // Enrich with BSS data (channel, width, generation, security suites).
    let network = if let Ok(entries) = query_bss_entries(&handle, &guid) {
        networks_from_entries(entries)
            .into_iter()
            .find(|n| n.bssid.eq_ignore_ascii_case(&bssid))
    } else {
        None
    };

    let rate_to_mbps = |rate: u32| -> Option<f64> {
        if rate == 0 {
            None
        } else {
            Some((rate as f64 / 1000.0 * 10.0).round() / 10.0)
        }
    };

    Ok(ConnectionInfo {
        adapter_id: id,
        connected: true,
        state: state_label(is_state).to_string(),
        state_code: is_state,
        ssid: if ssid.is_empty() { None } else { Some(ssid) },
        bssid: Some(bssid),
        profile_name: if profile_name.is_empty() {
            None
        } else {
            Some(profile_name)
        },
        signal_quality: assoc.wlanSignalQuality.min(100),
        rssi_dbm,
        rx_rate_mbps: rate_to_mbps(assoc.ulRxRate),
        tx_rate_mbps: rate_to_mbps(assoc.ulTxRate),
        phy_type: Some(phy_type.to_string()),
        auth_algorithm: Some(auth_algorithm),
        cipher_algorithm: Some(cipher_algorithm),
        security_enabled: attrs.wlanSecurityAttributes.bSecurityEnabled.as_bool(),
        one_x_enabled: attrs.wlanSecurityAttributes.bOneXEnabled.as_bool(),
        bss_type: Some(match assoc.dot11BssType.0 {
            1 => "infrastructure".to_string(),
            2 => "independent".to_string(),
            _ => "unknown".to_string(),
        }),
        network,
        timestamp_ms: now_ms(),
    })
}

/// Разрывает текущее Wi-Fi подключение на выбранном адаптере.
pub fn disconnect_blocking(adapter_id: &str) -> Result<(), String> {
    let handle = open_wlan()?;
    let guid = parse_guid(adapter_id)?;
    let err = unsafe { WlanDisconnect(handle.0, &guid, None) };
    // 1168 (ERROR_NOT_FOUND) means there was nothing to disconnect.
    if err != 0 && err != 1168 {
        return Err(wlan_error(err, "Не удалось отключить Wi-Fi"));
    }
    Ok(())
}

/// Открывает системный список доступных Wi-Fi сетей Windows (для подключения).
pub fn open_network_flyout_blocking() -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    std::process::Command::new("cmd")
        .args(["/C", "start", "", "ms-availablenetworks:"])
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Не удалось открыть список сетей Windows: {e}"))
}

/// Открывает системную страницу «Геолокация» в параметрах Windows.
pub fn open_location_settings_blocking() -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    std::process::Command::new("cmd")
        .args(["/C", "start", "", "ms-settings:privacy-location"])
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Не удалось открыть параметры геолокации: {e}"))
}

// Keep these helpers referenced for future extensions and diagnostics.
#[allow(dead_code)]
pub fn describe_spectrum_segments(segments: &[SpectrumSegment]) -> String {
    segments
        .iter()
        .map(|s| format!("{} MHz @ {} MHz", s.width_mhz, s.center_mhz))
        .collect::<Vec<_>>()
        .join(", ")
}

#[allow(dead_code)]
pub fn describe_phy(code: i32) -> &'static str {
    phy_type_name(code)
}

// ---------------------------------------------------------------------------
// Tests (only checks pure helpers; hardware calls are exercised by the app)
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn guid_roundtrip() {
        let guid = parse_guid("{fa22b3d6-c03a-4c82-ba12-555ab20b35ef}").unwrap();
        assert_eq!(
            guid_to_string(&guid),
            "{fa22b3d6-c03a-4c82-ba12-555ab20b35ef}"
        );
    }

    #[test]
    fn bssid_format() {
        assert_eq!(
            format_bssid(&[0xaa, 0xbb, 0x0c, 0x00, 0x01, 0xff]),
            "aa:bb:0c:00:01:ff"
        );
    }

    #[test]
    #[ignore = "requires a physical Wi-Fi adapter"]
    fn live_scan_debug() {
        let adapters = list_adapters_blocking().expect("adapters");
        eprintln!("adapters: {adapters:#?}");
        let adapter = adapters.first().expect("no Wi-Fi adapter");
        let result = scan_blocking(&adapter.id, DEFAULT_SCAN_WAIT_MS);
        match result {
            Ok(scan) => {
                eprintln!(
                    "scan ok={} networks={} warning={:?}",
                    scan.scan_ok,
                    scan.networks.len(),
                    scan.warning
                );
                for n in &scan.networks {
                    eprintln!(
                        "{} | {} | rssi={} q={} band={} ch={} f={} center={} width={} ({}MHz) gen={} sec={} segs={} ies={}",
                        n.bssid,
                        if n.hidden { "<hidden>" } else { &n.ssid },
                        n.rssi,
                        n.quality,
                        n.band,
                        n.channel,
                        n.frequency_mhz,
                        n.center_frequency_mhz,
                        n.width,
                        n.width_mhz,
                        n.generation,
                        n.security,
                        describe_spectrum_segments(&n.segments),
                        n.ie_count
                    );
                }
                eprintln!("connection: {:#?}", connection_blocking(&adapter.id));
            }
            Err(err) => eprintln!("scan error: {err}"),
        }
    }
}
