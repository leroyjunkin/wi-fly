use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, OnceLock, RwLock};

use crate::model::{IeInfo, IeTreeNode, NetworkInfo, SpectrumSegment};

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

fn u16_le(data: &[u8], offset: usize) -> Option<u16> {
    data.get(offset..offset + 2)
        .map(|b| u16::from_le_bytes([b[0], b[1]]))
}

fn hex_string(data: &[u8]) -> String {
    let mut out = String::with_capacity(data.len() * 2);
    for byte in data {
        use std::fmt::Write as _;
        let _ = write!(out, "{byte:02x}");
    }
    out
}

fn oui_string(oui: [u8; 3], suite_type: u8) -> String {
    format!("{}-{}-{}:{}", oui[0], oui[1], oui[2], suite_type)
}

fn is_ieee_oui(oui: [u8; 3]) -> bool {
    oui == [0x00, 0x0f, 0xac]
}

// ---------------------------------------------------------------------------
// Frequency / channel helpers
// ---------------------------------------------------------------------------

pub fn band_from_frequency(freq_mhz: u32) -> Option<&'static str> {
    if (2400..=2500).contains(&freq_mhz) {
        Some("2.4")
    } else if (4900..=5900).contains(&freq_mhz) {
        Some("5")
    } else if (5925..=7200).contains(&freq_mhz) {
        Some("6")
    } else {
        None
    }
}

fn channel_from_frequency(band: &str, freq_mhz: u32) -> u32 {
    match band {
        "2.4" => {
            if freq_mhz == 2484 {
                14
            } else {
                freq_mhz.saturating_sub(2407) / 5
            }
        }
        "5" => freq_mhz.saturating_sub(5000) / 5,
        "6" => {
            if freq_mhz == 5935 {
                2
            } else {
                (freq_mhz as i64 - 5950).max(0) as u32 / 5
            }
        }
        _ => 0,
    }
}

/// Converts a channel / center-channel-index into its center frequency.
/// For 6 GHz the index is the 802.11 channel number (5 MHz grid, channel 1 = 5955 MHz).
fn channel_to_frequency(band: &str, channel: u32) -> u32 {
    match band {
        "2.4" => {
            if channel == 14 {
                2484
            } else {
                2407 + channel * 5
            }
        }
        "5" => 5000 + channel * 5,
        "6" => {
            if channel == 2 {
                5935
            } else {
                5950 + channel * 5
            }
        }
        _ => 0,
    }
}

// ---------------------------------------------------------------------------
// Information elements
// ---------------------------------------------------------------------------

#[derive(Default, Debug, Clone)]
struct HtOp {
    primary: u8,
    secondary: u8,
}

#[derive(Default, Debug, Clone)]
struct VhtOp {
    width: u8,
    seg0: u8,
    seg1: u8,
}

#[derive(Default, Debug, Clone)]
struct He6Op {
    primary: u8,
    control: u8,
    seg0: u8,
    #[allow(dead_code)]
    seg1: u8,
    #[allow(dead_code)]
    min_rate: u8,
}

#[derive(Default, Debug, Clone)]
struct HeOp {
    six: Option<He6Op>,
    vht: Option<VhtOp>,
}

#[derive(Default, Debug, Clone)]
struct EhtInfo {
    control: u8,
    seg0: u8,
    seg1: u8,
}

#[derive(Default, Debug, Clone)]
struct Rsne {
    group: String,
    pairwise: Vec<String>,
    group_id: u32,
    pairwise_ids: Vec<u32>,
    akm: Vec<String>,
    akm_ids: Vec<u32>,
    caps: u16,
    pmf_capable: bool,
    pmf_required: bool,
}

#[derive(Default, Debug, Clone)]
struct WpsInfo {
    version: Option<String>,
    config_methods: Option<String>,
    device_name: Option<String>,
    model_name: Option<String>,
    model_number: Option<String>,
    manufacturer: Option<String>,
}

#[derive(Default, Debug)]
struct ParsedIes {
    ies: Vec<IeInfo>,
    ie_tree: Vec<IeTreeNode>,
    raw_bytes: Vec<u8>,
    ie_total_bytes: u32,
    ssid_ie: Option<Vec<u8>>,
    rates: Vec<f64>,
    ds_channel: Option<u8>,
    country: Option<String>,
    bss_load: Option<(u32, u32, u32)>,
    ht_cap: bool,
    ht_op: Option<HtOp>,
    ht_mcs: Option<[u8; 10]>,
    vht_cap: bool,
    vht_op: Option<VhtOp>,
    vht_rx_map: Option<u16>,
    vht_tx_map: Option<u16>,
    he_cap: bool,
    he_op: Option<HeOp>,
    he_rx_map: Option<u16>,
    he_tx_map: Option<u16>,
    eht_cap: bool,
    eht_op: Option<EhtInfo>,
    ext_6ghz_cap: bool,
    rsn: Option<Rsne>,
    wpa: Option<Rsne>,
    wmm: bool,
    wps: bool,
    wps_info: Option<WpsInfo>,
    ft: bool,
    interworking: bool,
    hs20: bool,
    ext_cap: Option<Vec<u8>>,
}

fn ie_name(id: u8, ext_id: Option<u8>) -> String {
    if id == 255 {
        return match ext_id {
            Some(35) => "HE Capabilities",
            Some(36) => "HE Operation",
            Some(59) => "HE 6 GHz Band Capabilities",
            Some(106) => "EHT Operation",
            Some(107) => "Multi-Link",
            Some(108) => "EHT Capabilities",
            Some(109) => "EHT Multi-Link",
            Some(other) => return format!("Extension IE {other}"),
            None => "Extension (пусто)",
        }
        .to_string();
    }
    match id {
        0 => "SSID",
        1 => "Supported Rates",
        2 => "FH Parameter Set",
        3 => "DS Parameter Set",
        4 => "CF Parameter Set",
        5 => "TIM",
        6 => "IBSS Parameter Set",
        7 => "Country",
        8 => "Hopping Pattern Parameters",
        9 => "Hopping Pattern Table",
        10 => "Request",
        11 => "BSS Load",
        12 => "EDCA Parameter Set",
        32 => "Power Constraint",
        33 => "Power Capability",
        35 => "TPC Report",
        36 => "Supported Channels",
        38 => "A-MSDU",
        39 => "Event Request",
        40 => "Event Report",
        41 => "Diagnostic Request",
        42 => "ERP Information",
        45 => "HT Capabilities",
        46 => "QoS Traffic Capability",
        47 => "Reserved (47)",
        48 => "RSN (WPA2/WPA3)",
        50 => "Extended Supported Rates",
        51 => "AP Channel Report",
        52 => "Neighbor Report",
        54 => "Mobility Domain (802.11r)",
        55 => "Fast BSS Transition",
        57 => "RSN Extended",
        59 => "Supported Operating Classes",
        60 => "Extended Channel Switch",
        61 => "HT Operation",
        62 => "Secondary Channel Offset",
        70 => "RM Enabled Capabilities",
        72 => "20/40 BSS Coexistence",
        74 => "Overlapping BSS Scan Parameters",
        76 => "MMIE",
        107 => "Interworking",
        108 => "Advertisement Protocol",
        111 => "Roaming Consortium",
        114 => "Mesh ID",
        127 => "Extended Capabilities",
        191 => "VHT Capabilities",
        192 => "VHT Operation",
        193 => "Extended BSS Load",
        194 => "Wide Bandwidth Channel Switch",
        195 => "VHT Transmit Power Envelope",
        196 => "Channel Switch Wrapper",
        199 => "Operating Mode Notification",
        201 => "Reduced Neighbor Report",
        221 => "Vendor Specific",
        255 => "Extension",
        _ => "Information Element",
    }
    .to_string()
}

fn parse_rsn(data: &[u8]) -> Option<Rsne> {
    if data.len() < 8 {
        return None;
    }
    let version = u16_le(data, 0)?;
    if version != 1 {
        return None;
    }
    let mut rsne = Rsne::default();

    let group_oui = [data[2], data[3], data[4]];
    let group_type = data[5];
    rsne.group_id = if is_ieee_oui(group_oui) {
        group_type as u32
    } else {
        0
    };
    rsne.group = cipher_name(group_oui, group_type);

    let pairwise_count = u16_le(data, 6)? as usize;
    let mut pos = 8usize;
    if data.len() < pos + pairwise_count * 4 {
        return Some(rsne);
    }
    for _ in 0..pairwise_count {
        let suite = &data[pos..pos + 4];
        let oui = [suite[0], suite[1], suite[2]];
        let id = if is_ieee_oui(oui) { suite[3] as u32 } else { 0 };
        if id != 0 {
            rsne.pairwise_ids.push(id);
        }
        let name = cipher_name(oui, suite[3]);
        if !rsne.pairwise.contains(&name) {
            rsne.pairwise.push(name);
        }
        pos += 4;
    }

    if data.len() < pos + 2 {
        return Some(rsne);
    }
    let akm_count = u16_le(data, pos)? as usize;
    pos += 2;
    if data.len() < pos + akm_count * 4 {
        return Some(rsne);
    }
    for _ in 0..akm_count {
        let suite = &data[pos..pos + 4];
        let oui = [suite[0], suite[1], suite[2]];
        let id = if is_ieee_oui(oui) { suite[3] as u32 } else { 0 };
        rsne.akm_ids.push(id);
        let name = akm_name(oui, suite[3]);
        if !rsne.akm.contains(&name) {
            rsne.akm.push(name);
        }
        pos += 4;
    }

    // RSN Capabilities are the last 2 octets of the fixed 20-octet RSNE body.
    if data.len() >= 20 && pos + 2 <= data.len() {
        if let Some(caps) = u16_le(data, pos) {
            rsne.caps = caps;
            rsne.pmf_capable = caps & 0x0080 != 0;
            rsne.pmf_required = caps & 0x00c0 == 0x00c0;
        }
    }
    Some(rsne)
}

fn cipher_name(oui: [u8; 3], suite_type: u8) -> String {
    if is_ieee_oui(oui) {
        let name = match suite_type {
            0 => "Use Group",
            1 => "WEP-40",
            2 => "TKIP",
            4 => "CCMP-128",
            5 => "WEP-104",
            6 => "BIP-CMAC-128",
            8 => "GCMP-128",
            9 => "GCMP-256",
            10 => "CCMP-256",
            11 => "BIP-GMAC-128",
            12 => "BIP-GMAC-256",
            13 => "BIP-CMAC-256",
            _ => return format!("Cipher {suite_type}"),
        };
        return name.to_string();
    }
    if oui == [0x00, 0x50, 0xf2] && suite_type == 2 {
        return "TKIP (WPA)".to_string();
    }
    format!("OUI {}", oui_string(oui, suite_type))
}

fn akm_name(oui: [u8; 3], suite_type: u8) -> String {
    if is_ieee_oui(oui) {
        let name = match suite_type {
            1 => "802.1X",
            2 => "PSK",
            3 => "FT-802.1X",
            4 => "FT-PSK",
            5 => "802.1X-SHA256",
            6 => "PSK-SHA256",
            7 => "TDLS",
            8 => "SAE",
            9 => "FT-SAE",
            10 => "AP-Peer-Key",
            11 => "802.1X-Suite-B",
            12 => "802.1X-Suite-B-192",
            13 => "FT-802.1X-SHA384",
            14 => "FILS-SHA256",
            15 => "FILS-SHA384",
            16 => "FT-FILS-SHA256",
            17 => "FT-FILS-SHA384",
            18 => "OWE",
            19 => "FT-PSK-SHA384",
            20 => "PSK-SHA384",
            24 => "SAE-EXT-KEY",
            25 => "FT-SAE-EXT-KEY",
            _ => return format!("AKM {suite_type}"),
        };
        return name.to_string();
    }
    if oui == [0x50, 0x6f, 0x9a] && suite_type == 2 {
        return "DPP".to_string();
    }
    format!("OUI {}", oui_string(oui, suite_type))
}

fn parse_ies(ies: &[u8]) -> ParsedIes {
    let mut out = ParsedIes::default();
    out.raw_bytes = ies.to_vec();
    let mut pos = 0usize;
    let mut guard = 0usize;
    while pos + 2 <= ies.len() && guard < 512 {
        guard += 1;
        let tag_start = pos;
        let id = ies[pos];
        let len = ies[pos + 1] as usize;
        let data_start = pos + 2;
        if data_start + len > ies.len() {
            break;
        }
        let data = &ies[data_start..data_start + len];
        pos = data_start + len;

        let ext_id = if id == 255 { data.first().copied() } else { None };
        let name = if id == 221 && data.len() >= 4 {
            vendor_ie_name(data)
        } else {
            ie_name(id, ext_id)
        };
        out.ies.push(IeInfo {
            id: id as u32,
            ext_id: ext_id.map(|v| v as u32),
            name,
            length: len as u32,
            hex: hex_string(data),
        });
        out.ie_total_bytes = out.ie_total_bytes.saturating_add(2 + len as u32);
        out.ie_tree.push(crate::ie_tree::build_ie_tree(
            id as u32,
            ext_id.map(|v| v as u32),
            data,
            tag_start,
        ));

        match id {
            0 => {
                out.ssid_ie = Some(data.to_vec());
            }
            1 | 50 => {
                // Supported rates: each octet is in units of 500 kbps.
                for &r in data {
                    let rate = (r & 0x7f) as f64 * 0.5;
                    if rate > 0.0 && !out.rates.iter().any(|x| (*x - rate).abs() < 0.01) {
                        out.rates.push(rate);
                    }
                }
            }
            3 => {
                if let Some(&ch) = data.first() {
                    out.ds_channel = Some(ch);
                }
            }
            7 => {
                if data.len() >= 2 {
                    let cc = format!("{}{}", data[0] as char, data[1] as char);
                    if cc.chars().all(|c| c.is_ascii_alphabetic()) {
                        out.country = Some(cc.to_uppercase());
                    }
                }
            }
            11 => {
                if data.len() >= 5 {
                    let stations = u16_le(data, 0).unwrap_or(0) as u32;
                    let util = data[2] as u32;
                    let avail = u16_le(data, 3).unwrap_or(0) as u32;
                    out.bss_load = Some((stations, util, avail));
                }
            }
            45 => {
                out.ht_cap = data.len() >= 2;
                if data.len() >= 13 {
                    let mut mcs = [0u8; 10];
                    mcs.copy_from_slice(&data[3..13]);
                    out.ht_mcs = Some(mcs);
                }
            }
            47 => {
                // ERP Information implies 802.11g.
            }
            48 => {
                if let Some(rsn) = parse_rsn(data) {
                    out.rsn = Some(rsn);
                }
            }
            54 => {
                out.ft = true;
            }
            61 => {
                if data.len() >= 2 {
                    out.ht_op = Some(HtOp {
                        primary: data[0],
                        secondary: data[1] & 0x03,
                    });
                }
            }
            107 => {
                out.interworking = true;
            }
            127 => {
                out.ext_cap = Some(data.to_vec());
            }
            191 => {
                out.vht_cap = data.len() >= 2;
                out.vht_rx_map = u16_le(data, 4);
                out.vht_tx_map = u16_le(data, 8);
            }
            192 => {
                if data.len() >= 3 {
                    out.vht_op = Some(VhtOp {
                        width: data[0],
                        seg0: data[1],
                        seg1: data[2],
                    });
                }
            }
            221 => {
                // Vendor specific: 00:50:F2 (Microsoft) types 1 = WPA, 2 = WMM, 4 = WPS.
                if data.len() >= 4 && data[0] == 0x00 && data[1] == 0x50 && data[2] == 0xf2 {
                    match data[3] {
                        1 => {
                            if let Some(wpa) = parse_rsn(&data[4..]) {
                                out.wpa = Some(wpa);
                            }
                        }
                        2 => out.wmm = data.len() >= 5,
                        4 => {
                            out.wps = true;
                            let mut info = out.wps_info.take().unwrap_or_default();
                            parse_wps_info(data, &mut info);
                            out.wps_info = Some(info);
                        }
                        _ => {}
                    }
                }
                // Wi-Fi Alliance Hotspot 2.0: 50:6F:9A type 16.
                if data.len() >= 4 && data[0] == 0x50 && data[1] == 0x6f && data[2] == 0x9a {
                    if data[3] == 16 {
                        out.hs20 = true;
                    }
                }
            }
            255 => {
                if let Some(ext) = ext_id {
                    match ext {
                        35 => {
                            out.he_cap = data.len() >= 18;
                            out.he_rx_map = u16_le(data, 18);
                            out.he_tx_map = u16_le(data, 20);
                        }
                        36 => {
                            out.he_op = parse_he_operation(&data[1..]);
                        }
                        59 => out.ext_6ghz_cap = true,
                        106 => {
                            out.eht_op = parse_eht_operation(&data[1..]);
                        }
                        108 => out.eht_cap = data.len() >= 12,
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }
    out
}

fn vendor_ie_name(data: &[u8]) -> String {
    let name = if data[0] == 0x00 && data[1] == 0x50 && data[2] == 0xf2 {
        match data[3] {
            1 => "Vendor: WPA",
            2 => "Vendor: WMM",
            4 => "Vendor: WPS",
            8 => "Vendor: Microsoft TPC",
            _ => "Vendor Specific",
        }
    } else if data[0] == 0x50 && data[1] == 0x6f && data[2] == 0x9a {
        match data[3] {
            16 => "Vendor: Hotspot 2.0",
            9 => "Vendor: P2P",
            0x1a => "Vendor: DPP",
            _ => "Vendor Specific (WFA)",
        }
    } else if data[0] == 0x00 && data[1] == 0x0c && data[2] == 0x43 {
        "Vendor: MediaTek"
    } else if data[0] == 0x00 && data[1] == 0x10 && data[2] == 0x18 {
        "Vendor: Broadcom"
    } else if data[0] == 0x8c && data[1] == 0xfd && data[2] == 0xf0 {
        "Vendor: Qualcomm"
    } else {
        "Vendor Specific"
    };
    format!("{name} ({}-{}-{}:{})", data[0], data[1], data[2], data[3])
}

/// Title of an IE for the tree root (vendor IEs get their vendor-specific name).
pub(crate) fn ie_display_name(id: u8, ext_id: Option<u8>, data: &[u8]) -> String {
    if id == 221 && data.len() >= 4 {
        let raw = vendor_ie_name(data);
        // The generic label appends " (aa-bb-cc:dd)"; the tree shows the OUI separately.
        raw.split(" (").next().unwrap_or(&raw).to_string()
    } else {
        ie_name(id, ext_id)
    }
}

/// Resolves an OUI (first three octets) to its vendor name from the IEEE OUI registry.
pub(crate) fn oui_vendor_name(oui: [u8; 3]) -> Option<&'static str> {
    oui_db().get(&oui).copied()
}

pub(crate) fn cipher_name_pub(oui: [u8; 3], suite_type: u8) -> String {
    cipher_name(oui, suite_type)
}

pub(crate) fn akm_name_pub(oui: [u8; 3], suite_type: u8) -> String {
    akm_name(oui, suite_type)
}

fn wps_string(val: &[u8]) -> String {
    String::from_utf8_lossy(val)
        .trim_end_matches('\0')
        .trim()
        .to_string()
}

fn wps_config_methods(val: &[u8]) -> String {
    const METHODS: &[(u16, &str)] = &[
        (0x0001, "USBA"),
        (0x0002, "Ethernet"),
        (0x0004, "Label"),
        (0x0008, "Display"),
        (0x0010, "Ext NFC Token"),
        (0x0020, "Ext NFC Interface"),
        (0x0040, "NFC Interface"),
        (0x0080, "NFC Token"),
        (0x0100, "Push Button"),
        (0x0280, "Keypad"),
        (0x0480, "Virtual Push Button"),
        (0x0880, "Physical Push Button"),
        (0x1000, "Virtual Display"),
        (0x2000, "Physical Display"),
    ];
    if val.len() < 2 {
        return "—".to_string();
    }
    let v = u16::from_be_bytes([val[0], val[1]]);
    let names: Vec<&str> = METHODS
        .iter()
        .filter(|(mask, _)| v & mask == *mask)
        .map(|(_, name)| *name)
        .collect();
    if names.is_empty() {
        format!("0x{v:04x}")
    } else {
        names.join(", ")
    }
}

/// Extracts human readable WPS attributes (version, config methods, device info).
fn parse_wps_info(data: &[u8], info: &mut WpsInfo) {
    let mut pos = 4usize;
    let mut guard = 0usize;
    while pos + 4 <= data.len() && guard < 128 {
        guard += 1;
        let attr = u16::from_be_bytes([data[pos], data[pos + 1]]);
        let len = u16::from_be_bytes([data[pos + 2], data[pos + 3]]) as usize;
        let start = pos + 4;
        if start + len > data.len() {
            break;
        }
        let val = &data[start..start + len];
        match attr {
            0x104A => {
                info.version = Some(match val.first() {
                    Some(0x10) => "1.0".to_string(),
                    Some(0x20) => "2.0".to_string(),
                    Some(v) => format!("0x{v:02x}"),
                    None => "—".to_string(),
                })
            }
            0x1008 => info.config_methods = Some(wps_config_methods(val)),
            0x1011 => {
                let s = wps_string(val);
                if !s.is_empty() {
                    info.device_name = Some(s);
                }
            }
            0x1023 => {
                let s = wps_string(val);
                if !s.is_empty() {
                    info.model_name = Some(s);
                }
            }
            0x1024 => {
                let s = wps_string(val);
                if !s.is_empty() {
                    info.model_number = Some(s);
                }
            }
            0x1021 => {
                let s = wps_string(val);
                if !s.is_empty() {
                    info.manufacturer = Some(s);
                }
            }
            _ => {}
        }
        pos = start + len;
    }
}

fn parse_he_operation(payload: &[u8]) -> Option<HeOp> {
    // HE Operation Parameters (3) + BSS Color Information (1) + Basic HE-MCS/NSS (2)
    if payload.len() < 6 {
        return None;
    }
    // 24-bit little-endian parameter field; the next byte is BSS Color Info.
    let params = u32::from_le_bytes([payload[0], payload[1], payload[2], 0]);
    let mut idx = 6usize;
    let mut op = HeOp::default();

    if params & 0x0000_4000 != 0 {
        if payload.len() >= idx + 3 {
            op.vht = Some(VhtOp {
                width: payload[idx],
                seg0: payload[idx + 1],
                seg1: payload[idx + 2],
            });
            idx += 3;
        }
    }
    if params & 0x0000_8000 != 0 {
        idx += 1;
    }
    if params & 0x0002_0000 != 0 && payload.len() >= idx + 5 {
        op.six = Some(He6Op {
            primary: payload[idx],
            control: payload[idx + 1],
            seg0: payload[idx + 2],
            seg1: payload[idx + 3],
            min_rate: payload[idx + 4],
        });
    }
    Some(op)
}

fn parse_eht_operation(payload: &[u8]) -> Option<EhtInfo> {
    // EHT Operation Parameters (1) + Basic EHT-MCS/NSS Set (4) + optional EHT Operation Information (3 or 5).
    if payload.len() < 8 {
        return None;
    }
    let params = payload[0];
    if params & 0x01 == 0 {
        return None;
    }
    Some(EhtInfo {
        control: payload[5],
        seg0: payload[6],
        seg1: payload[7],
    })
}

// ---------------------------------------------------------------------------
// Security classification
// ---------------------------------------------------------------------------

struct SecurityResult {
    security: String,
    label: String,
    category: String,
    rank: u8,
    enterprise: bool,
    pmf: String,
    akm: Vec<String>,
    ciphers: Vec<String>,
}

fn classify_security(p: &ParsedIes, privacy: bool) -> SecurityResult {
    let rsn = p.rsn.as_ref();
    let wpa = p.wpa.as_ref();

    if let Some(rsn) = rsn {
        let ids = &rsn.akm_ids;
        let has = |id: u32| ids.contains(&id);

        let has_sae = has(8) || has(9) || has(24) || has(25);
        let has_owe = has(18);
        let has_192 = has(12);
        let wpa3_ent = has(5) || has(11) || has(12) || has(13) || has(14) || has(15) || has(16) || has(17);
        let legacy_ent = has(1) || has(3);
        let has_psk = has(2) || has(4) || has(6) || has(7) || has(19) || has(20);

        let mut akm: Vec<String> = rsn.akm.clone();
        if let Some(w) = wpa {
            for item in &w.akm {
                if !akm.contains(item) {
                    akm.push(item.clone());
                }
            }
        }
        let mut ciphers: Vec<String> = Vec::new();
        ciphers.push(rsn.group.clone());
        for c in &rsn.pairwise {
            if !ciphers.contains(c) {
                ciphers.push(c.clone());
            }
        }

        let pmf = if rsn.pmf_required {
            "Обязательно"
        } else if rsn.pmf_capable {
            "Поддерживается"
        } else {
            "Нет"
        }
        .to_string();

        let mut enterprise = false;
        let (security, label, category, rank) = if has_192 {
            enterprise = true;
            (
                "WPA3 Ent 192",
                "WPA3-Enterprise 192-bit (GCMP-256)",
                "wpa3-ent-192",
                8,
            )
        } else if has_sae && (has_psk || legacy_ent) {
            (
                "WPA3/WPA2",
                "WPA3-Personal (SAE) + WPA2 (переходный режим)",
                "wpa2-wpa3",
                6,
            )
        } else if has_sae {
            ("WPA3", "WPA3-Personal (SAE)", "wpa3", 7)
        } else if has_owe && !(has_psk || legacy_ent || wpa3_ent) {
            ("OWE", "Enhanced Open (OWE)", "owe", 5)
        } else if wpa3_ent && (legacy_ent || has_psk) {
            enterprise = true;
            (
                "WPA3/WPA2",
                "WPA3-Enterprise + WPA2 (переходный режим)",
                "wpa2-wpa3",
                6,
            )
        } else if wpa3_ent {
            enterprise = true;
            (
                "WPA3 Ent",
                "WPA3-Enterprise (802.1X-SHA256/384)",
                "wpa3",
                7,
            )
        } else if has_psk || legacy_ent {
            if wpa.is_some() {
                (
                    "WPA/WPA2",
                    "WPA2 + WPA (режим совместимости)",
                    "wpa-wpa2",
                    3,
                )
            } else if has_psk && legacy_ent {
                enterprise = true;
                (
                    "WPA2",
                    "WPA2-Personal (PSK) + WPA2-Enterprise (802.1X)",
                    "wpa2",
                    4,
                )
            } else if has_psk {
                ("WPA2", "WPA2-Personal (PSK / SHA256)", "wpa2", 4)
            } else {
                enterprise = true;
                ("WPA2", "WPA2-Enterprise (802.1X)", "wpa2", 4)
            }
        } else if has_owe {
            ("OWE", "Enhanced Open (OWE)", "owe", 5)
        } else {
            ("WPA2", "RSN (WPA2)", "wpa2", 4)
        };

        return SecurityResult {
            security: security.to_string(),
            label: label.to_string(),
            category: category.to_string(),
            rank,
            enterprise,
            pmf,
            akm,
            ciphers,
        };
    }

    if let Some(wpa) = wpa {
        let enterprise = wpa.akm_ids.iter().any(|id| [1, 3, 5, 11, 12, 13].contains(id));
        let mut ciphers = vec![wpa.group.clone()];
        for c in &wpa.pairwise {
            if !ciphers.contains(c) {
                ciphers.push(c.clone());
            }
        }
        return SecurityResult {
            security: "WPA".to_string(),
            label: if enterprise {
                "WPA-Enterprise (802.1X)".to_string()
            } else {
                "WPA-Personal (TKIP)".to_string()
            },
            category: "wpa".to_string(),
            rank: 2,
            enterprise,
            pmf: "Нет".to_string(),
            akm: wpa.akm.clone(),
            ciphers,
        };
    }

    if privacy {
        return SecurityResult {
            security: "WEP".to_string(),
            label: "WEP (устаревшее шифрование)".to_string(),
            category: "wep".to_string(),
            rank: 1,
            enterprise: false,
            pmf: "Нет".to_string(),
            akm: Vec::new(),
            ciphers: vec!["WEP-40/104".to_string()],
        };
    }

    SecurityResult {
        security: "Open".to_string(),
        label: "Открытая сеть (без шифрования)".to_string(),
        category: "open".to_string(),
        rank: 0,
        enterprise: false,
        pmf: "Нет".to_string(),
        akm: Vec::new(),
        ciphers: Vec::new(),
    }
}

// ---------------------------------------------------------------------------
// Channel width resolution
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum WidthKind {
    Bw20,
    Bw40,
    Bw80,
    Bw160,
    Bw8080,
    Bw240,
    Bw160_80,
    Bw160_160,
    Bw320,
}

impl WidthKind {
    fn label(self) -> &'static str {
        match self {
            WidthKind::Bw20 => "20",
            WidthKind::Bw40 => "40",
            WidthKind::Bw80 => "80",
            WidthKind::Bw160 => "160",
            WidthKind::Bw8080 => "80+80",
            WidthKind::Bw240 => "240",
            WidthKind::Bw160_80 => "160+80",
            WidthKind::Bw160_160 => "160+160",
            WidthKind::Bw320 => "320",
        }
    }

    fn mhz(self) -> u32 {
        match self {
            WidthKind::Bw20 => 20,
            WidthKind::Bw40 => 40,
            WidthKind::Bw80 | WidthKind::Bw8080 => 80,
            WidthKind::Bw160 | WidthKind::Bw160_160 => 160,
            WidthKind::Bw240 | WidthKind::Bw160_80 => 240,
            WidthKind::Bw320 => 320,
        }
    }

    fn aggregate_mhz(self) -> u32 {
        match self {
            WidthKind::Bw8080 | WidthKind::Bw160_160 => self.mhz() * 2,
            _ => self.mhz(),
        }
    }
}

struct WidthResult {
    kind: WidthKind,
    segments: Vec<SpectrumSegment>,
}

fn vht_width(kind: u8) -> Option<WidthKind> {
    match kind {
        1 => Some(WidthKind::Bw80),
        2 => Some(WidthKind::Bw160),
        3 => Some(WidthKind::Bw8080),
        _ => None,
    }
}

/// Finds a center channel for a wide channel when the beacon omitted CCFS.
fn fallback_center_channel(band: &str, primary: u32, kind: WidthKind) -> u32 {
    let centers: Vec<u32> = match (band, kind) {
        ("5", WidthKind::Bw80) => vec![42, 58, 106, 122, 138, 155, 171],
        ("5", WidthKind::Bw160) => vec![50, 114, 163],
        ("6", WidthKind::Bw80) => (0..16).map(|i| 7 + i * 16).collect(),
        ("6", WidthKind::Bw160) => (0..8).map(|i| 15 + i * 32).collect(),
        ("6", WidthKind::Bw320) => vec![31, 63, 95, 127, 159, 191, 223],
        _ => Vec::new(),
    };
    centers
        .iter()
        .copied()
        .min_by_key(|c| (*c as i64 - primary as i64).abs())
        .unwrap_or(primary)
}

fn resolve_width(band: &str, primary_ch: u32, primary_freq: u32, p: &ParsedIes) -> WidthResult {
    let mut kind = WidthKind::Bw20;
    let mut center_segs: Vec<u32> = Vec::new();
    let mut centers_mhz: Vec<u32> = Vec::new();
    let mut ht_center: Option<u32> = None;

    // 1. HT Operation -> 40 MHz.
    if let Some(ht) = &p.ht_op {
        match ht.secondary {
            1 => {
                kind = WidthKind::Bw40;
                ht_center = Some(primary_freq + 10);
            }
            3 => {
                kind = WidthKind::Bw40;
                ht_center = Some(primary_freq.saturating_sub(10));
            }
            _ => {}
        }
    }

    // 2. VHT Operation -> 80 / 160 / 80+80.
    if let Some(vht) = &p.vht_op {
        if let Some(k) = vht_width(vht.width) {
            kind = k;
            center_segs = vec![vht.seg0 as u32];
            if k == WidthKind::Bw8080 {
                if vht.seg1 != 0 {
                    center_segs.push(vht.seg1 as u32);
                } else {
                    kind = WidthKind::Bw160;
                }
            }
        }
    }

    // 3. HE Operation.
    if let Some(he) = &p.he_op {
        if let Some(six) = &he.six {
            if band == "6" {
                kind = match six.control & 0x03 {
                    0 => WidthKind::Bw20,
                    1 => WidthKind::Bw40,
                    2 => WidthKind::Bw80,
                    _ => WidthKind::Bw160,
                };
                center_segs = if kind == WidthKind::Bw20 {
                    Vec::new()
                } else {
                    vec![six.seg0 as u32]
                };
                centers_mhz.clear();
                ht_center = None;
            }
        } else if p.vht_op.is_none() {
            if let Some(vht) = &he.vht {
                if let Some(k) = vht_width(vht.width) {
                    kind = k;
                    center_segs = vec![vht.seg0 as u32];
                    if k == WidthKind::Bw8080 {
                        if vht.seg1 != 0 {
                            center_segs.push(vht.seg1 as u32);
                        } else {
                            kind = WidthKind::Bw160;
                        }
                    }
                }
            }
        }
    }

    // 4. EHT Operation -> up to 320 MHz. Reserved control codes are mapped to
    // vendor / non-standard widths that are exposed in the UI.
    if let Some(eht) = &p.eht_op {
        let code = eht.control & 0x07;
        let (new_kind, seg_count) = match code {
            0 => (WidthKind::Bw20, 0usize),
            1 => (WidthKind::Bw40, 1),
            2 => (WidthKind::Bw80, 1),
            3 => (WidthKind::Bw160, 1),
            4 => (WidthKind::Bw320, 1),
            5 => (WidthKind::Bw240, 1),
            6 => (WidthKind::Bw160_80, 2),
            7 => (WidthKind::Bw160_160, 2),
            _ => (WidthKind::Bw20, 0),
        };
        kind = new_kind;
        center_segs.clear();
        if seg_count >= 1 && eht.seg0 != 0 {
            center_segs.push(eht.seg0 as u32);
        }
        if seg_count >= 2 && eht.seg1 != 0 {
            center_segs.push(eht.seg1 as u32);
        }
        if kind == WidthKind::Bw160_160 && center_segs.len() < 2 {
            kind = WidthKind::Bw160;
        }
        if kind == WidthKind::Bw160_80 && center_segs.len() < 2 {
            kind = WidthKind::Bw240;
        }
        centers_mhz.clear();
        ht_center = None;
    }

    // Convert channel indices to frequencies.
    if kind != WidthKind::Bw20 {
        for seg in &center_segs {
            let f = if band == "5" || band == "6" {
                channel_to_frequency(band, *seg)
            } else {
                0
            };
            if f > 0 {
                centers_mhz.push(f);
            }
        }
    }

    // Fallbacks if the beacon did not provide usable center channel indices.
    if kind == WidthKind::Bw40 {
        if centers_mhz.is_empty() {
            centers_mhz.push(ht_center.unwrap_or_else(|| fallback_center_channel(band, primary_ch, kind)));
        }
    } else if kind == WidthKind::Bw20 {
        centers_mhz.clear();
        centers_mhz.push(primary_freq);
    } else if centers_mhz.is_empty() {
        centers_mhz.push(channel_to_frequency(
            band,
            fallback_center_channel(band, primary_ch, kind),
        ));
        if matches!(kind, WidthKind::Bw8080 | WidthKind::Bw160_160) {
            centers_mhz.push(centers_mhz[0]);
        }
    } else if matches!(kind, WidthKind::Bw8080 | WidthKind::Bw160_160) && centers_mhz.len() == 1 {
        centers_mhz.push(centers_mhz[0]);
    }

    let segments: Vec<SpectrumSegment> = match kind {
        WidthKind::Bw8080 => centers_mhz
            .iter()
            .take(2)
            .map(|c| SpectrumSegment {
                center_mhz: *c,
                width_mhz: 80,
            })
            .collect(),
        WidthKind::Bw160_160 => centers_mhz
            .iter()
            .take(2)
            .map(|c| SpectrumSegment {
                center_mhz: *c,
                width_mhz: 160,
            })
            .collect(),
        WidthKind::Bw160_80 => {
            let a = centers_mhz.first().copied().unwrap_or(primary_freq);
            let b = centers_mhz.get(1).copied().unwrap_or(a);
            vec![
                SpectrumSegment {
                    center_mhz: a,
                    width_mhz: 160,
                },
                SpectrumSegment {
                    center_mhz: b,
                    width_mhz: 80,
                },
            ]
        }
        _ => {
            let c = centers_mhz.first().copied().unwrap_or(primary_freq);
            vec![SpectrumSegment {
                center_mhz: c,
                width_mhz: kind.mhz(),
            }]
        }
    };

    WidthResult { kind, segments }
}

// ---------------------------------------------------------------------------
// PHY type / generation
// ---------------------------------------------------------------------------

const PHY_ERP: i32 = 6;
const PHY_HT: i32 = 7;
const PHY_VHT: i32 = 8;
const PHY_HE: i32 = 10;
const PHY_EHT: i32 = 11;

pub fn phy_type_name(code: i32) -> &'static str {
    match code {
        1 => "FHSS",
        2 => "DSSS",
        3 => "IR Baseband",
        4 => "OFDM",
        5 => "HR-DSSS",
        6 => "ERP",
        7 => "HT",
        8 => "VHT",
        9 => "DMG",
        10 => "HE",
        11 => "EHT",
        _ => "Unknown",
    }
}

fn resolve_generation(band: &str, phy_code: i32, p: &ParsedIes) -> (String, String, u8) {
    let mut rank: u8 = match phy_code {
        PHY_EHT => 7,
        PHY_HE => 6,
        PHY_VHT => 5,
        PHY_HT => 4,
        PHY_ERP => 3,
        4 => 2,
        2 | 5 => 1,
        _ => 0,
    };
    if p.ht_cap || p.ht_op.is_some() {
        rank = rank.max(4);
    }
    if p.vht_cap || p.vht_op.is_some() {
        rank = rank.max(5);
    }
    if p.he_cap || p.he_op.is_some() {
        rank = rank.max(6);
    }
    if p.eht_cap || p.eht_op.is_some() {
        rank = rank.max(7);
    }

    let (gen, standard) = match rank {
        7 => ("Wi-Fi 7", "802.11be"),
        6 => {
            if band == "6" {
                ("Wi-Fi 6E", "802.11ax")
            } else {
                ("Wi-Fi 6", "802.11ax")
            }
        }
        5 => ("Wi-Fi 5", "802.11ac"),
        4 => ("Wi-Fi 4", "802.11n"),
        3 => ("802.11g", "802.11g"),
        2 => ("802.11a", "802.11a"),
        1 => ("802.11b", "802.11b"),
        _ => ("Legacy", "802.11"),
    };
    (gen.to_string(), standard.to_string(), rank)
}

// ---------------------------------------------------------------------------
// OUI vendor lookup
// ---------------------------------------------------------------------------

/// Name of the compressed OUI database stored in `app_data_dir()` after an update.
pub const OUI_CACHE_FILE: &str = "oui.txt.gz";
/// Built-in copy gzipped by `build.rs` (from a local `oui.txt`, a downloaded
/// copy, or an empty offline placeholder that triggers a first-run update).
const OUI_EMBEDDED_GZ: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/oui.txt.gz"));
/// The real IEEE registry has ~40k `(hex)` entries; anything smaller means the
/// file is broken (e.g. an HTML error page saved instead of the database).
const MIN_OUI_ENTRIES: usize = 1_000;

type OuiMap = HashMap<[u8; 3], &'static str>;

/// Counts plausible `AA-BB-CC   (hex)   Vendor` registry lines without
/// allocating vendor strings.
fn count_oui_entries(text: &str) -> usize {
    text.lines()
        .filter(|line| {
            let Some(pos) = line.find("(hex)") else {
                return false;
            };
            !line[pos + "(hex)".len()..].trim().is_empty()
                && line[..pos].trim().split('-').count() == 3
        })
        .count()
}

static OUI_DB: OnceLock<RwLock<Option<Arc<OuiMap>>>> = OnceLock::new();

/// Parses the official IEEE OUI registry (`oui.txt`): one vendor per line of the
/// form `28-6F-B9   (hex)\t\tNokia Shanghai Bell Co., Ltd.`. The `(base 16)`
/// duplicates and address lines are ignored.
fn parse_oui_text(text: &str) -> OuiMap {
    let mut map: OuiMap = HashMap::with_capacity(40_000);
    for line in text.lines() {
        let Some(pos) = line.find("(hex)") else {
            continue;
        };
        let vendor = line[pos + "(hex)".len()..].trim();
        if vendor.is_empty() {
            continue;
        }
        let mut parts = line[..pos].trim().split('-');
        let (Some(a), Some(b), Some(c)) = (parts.next(), parts.next(), parts.next()) else {
            continue;
        };
        if parts.next().is_some() {
            continue;
        }
        let (Ok(a), Ok(b), Ok(c)) = (
            u8::from_str_radix(a, 16),
            u8::from_str_radix(b, 16),
            u8::from_str_radix(c, 16),
        ) else {
            continue;
        };
        // Lookup results are `&'static str`; updates are rare, so leaking the
        // vendor names once per loaded database is acceptable.
        map.entry([a, b, c])
            .or_insert_with(|| Box::leak(vendor.to_string().into_boxed_str()));
    }
    map
}

fn set_oui_db(map: OuiMap) {
    let lock = OUI_DB.get_or_init(|| RwLock::new(None));
    *lock.write().unwrap() = Some(Arc::new(map));
}

fn oui_db() -> Arc<OuiMap> {
    let lock = OUI_DB.get_or_init(|| RwLock::new(None));
    if let Some(db) = lock.read().unwrap().as_ref() {
        return Arc::clone(db);
    }
    let mut guard = lock.write().unwrap();
    if guard.is_none() {
        let bytes = crate::db::gunzip(OUI_EMBEDDED_GZ).expect("встроенная база OUI повреждена");
        let text = String::from_utf8_lossy(&bytes);
        *guard = Some(Arc::new(parse_oui_text(&text)));
    }
    Arc::clone(guard.as_ref().expect("база OUI инициализирована"))
}

/// Loads an updated `oui.txt.gz` from `app_data_dir()` if present and valid.
/// The built-in database stays as the offline fallback.
pub fn load_cached(dir: &Path) {
    let Ok(bytes) = std::fs::read(dir.join(OUI_CACHE_FILE)) else {
        return;
    };
    let Ok(raw) = crate::db::gunzip(&bytes) else {
        return;
    };
    let map = parse_oui_text(&String::from_utf8_lossy(&raw));
    if map.len() >= MIN_OUI_ENTRIES {
        set_oui_db(map);
    }
}

/// Returns `true` when the copy embedded at compile time contains no usable
/// registry data (an offline-build placeholder). The startup routine uses
/// this to trigger a background `update_databases` download.
pub fn embedded_is_empty() -> bool {
    let Ok(bytes) = crate::db::gunzip(OUI_EMBEDDED_GZ) else {
        return true;
    };
    count_oui_entries(&String::from_utf8_lossy(&bytes)) < MIN_OUI_ENTRIES
}

/// Returns `true` when `app_data_dir()/oui.txt.gz` exists, decompresses and
/// contains a plausible OUI registry. Corrupt caches trigger a background
/// re-download on startup instead of silently falling back to an empty build.
pub fn cache_is_usable(dir: &Path) -> bool {
    let Ok(bytes) = std::fs::read(dir.join(OUI_CACHE_FILE)) else {
        return false;
    };
    let Ok(raw) = crate::db::gunzip(&bytes) else {
        return false;
    };
    count_oui_entries(&String::from_utf8_lossy(&raw)) >= MIN_OUI_ENTRIES
}

/// Validated, parsed OUI database ready to be written to disk and activated.
pub struct OuiUpdate {
    map: OuiMap,
}

impl OuiUpdate {
    pub fn entries(&self) -> usize {
        self.map.len()
    }
}

/// Parses raw IEEE `oui.txt` bytes downloaded by `update_databases`.
pub fn prepare_update(raw: &[u8]) -> Result<OuiUpdate, String> {
    let map = parse_oui_text(&String::from_utf8_lossy(raw));
    if map.len() < MIN_OUI_ENTRIES {
        return Err(format!(
            "Файл OUI не похож на реестр IEEE: найдено только {} записей",
            map.len()
        ));
    }
    Ok(OuiUpdate { map })
}

/// Activates a previously validated OUI database in memory.
pub fn commit_update(update: OuiUpdate) -> usize {
    let entries = update.entries();
    set_oui_db(update.map);
    entries
}

/// Resolves the vendor by the OUI (first three octets) of `bssid`
/// ("aa:bb:cc:dd:ee:ff").
pub fn lookup_vendor(bssid: &str) -> Option<&'static str> {
    let mut parts = bssid.split(':');
    let (Some(a), Some(b), Some(c)) = (parts.next(), parts.next(), parts.next()) else {
        return None;
    };
    let (Ok(a), Ok(b), Ok(c)) = (
        u8::from_str_radix(a.trim(), 16),
        u8::from_str_radix(b.trim(), 16),
        u8::from_str_radix(c.trim(), 16),
    ) else {
        return None;
    };
    oui_db().get(&[a, b, c]).copied()
}

// ---------------------------------------------------------------------------
// PHY rates and spatial streams (HT / VHT / HE / EHT)
// ---------------------------------------------------------------------------

/// HE-MCS map (2 octets): 8 two-bit fields, one per NSS (SS1..SS8).
/// 0 = MCS 0-7, 1 = MCS 0-9, 2 = MCS 0-11, 3 = not supported.
/// The number of supported streams is the last field that is not `3`.
fn streams_from_he_map(map: u16) -> u8 {
    let mut n = 0u8;
    for i in 0..8u8 {
        if (map >> (2 * i)) & 3 != 3 {
            n = i + 1;
        }
    }
    n.min(4)
}

/// VHT-MCS map: 8 fields of 2 bits, one per NSS (0 = MCS 0-7, 1 = 0-8, 2 = 0-9,
/// 3 = not supported). The number of supported streams is the last non-`3` field.
fn streams_from_vht_map(map: u16) -> u8 {
    let mut n = 0u8;
    for i in 0..8u8 {
        if (map >> (2 * i)) & 3 != 3 {
            n = i + 1;
        }
    }
    n.min(4)
}

/// HT Rx MCS bitmask (77 bits): streams = highest supported MCS / 8 + 1.
fn streams_from_ht_mcs(mcs: &[u8; 10]) -> u8 {
    let mut highest: i32 = -1;
    for (byte_idx, &byte) in mcs.iter().enumerate() {
        for bit in 0..8u8 {
            let idx = byte_idx * 8 + bit as usize;
            if idx <= 76 && byte & (1 << bit) != 0 {
                highest = idx as i32;
            }
        }
    }
    if highest < 0 {
        0
    } else {
        ((highest / 8) + 1).min(4) as u8
    }
}

fn resolve_max_streams(p: &ParsedIes, rank: u8) -> u8 {
    if let Some(rx) = p.he_rx_map {
        let r = streams_from_he_map(rx);
        let t = p
            .he_tx_map
            .map(streams_from_he_map)
            .filter(|v| *v > 0)
            .unwrap_or(r);
        let n = r.min(t);
        if n > 0 {
            return n;
        }
    }
    if let Some(rx) = p.vht_rx_map {
        let r = streams_from_vht_map(rx);
        let t = p
            .vht_tx_map
            .map(streams_from_vht_map)
            .filter(|v| *v > 0)
            .unwrap_or(r);
        let n = r.min(t);
        if n > 0 {
            return n;
        }
    }
    if let Some(mcs) = &p.ht_mcs {
        let n = streams_from_ht_mcs(mcs);
        if n > 0 {
            return n;
        }
    }
    // Sensible defaults when the AP hides its MCS maps.
    match rank {
        6 | 7 => 2,
        _ => 1,
    }
}

/// Maximum PHY rate (Mbps) for a Wi-Fi generation, channel width and number of
/// spatial streams, per 802.11n/ac/ax/be MCS tables (long / 0.8 µs GI).
fn max_phy_rate_mbps(rank: u8, width_mhz: u32, streams: u8) -> f64 {
    let per_stream = match rank {
        4 => {
            if width_mhz <= 20 {
                65.0
            } else {
                135.0
            }
        }
        5 => match width_mhz {
            0..=20 => 86.7,
            21..=40 => 200.0,
            41..=80 => 433.3,
            81..=160 => 866.7,
            161..=240 => 1300.0,
            _ => 1733.4,
        },
        6 => match width_mhz {
            0..=20 => 143.4,
            21..=40 => 286.8,
            41..=80 => 600.4,
            81..=160 => 1201.0,
            161..=240 => 1801.5,
            _ => 2402.0,
        },
        7 => match width_mhz {
            0..=20 => 172.1,
            21..=40 => 344.2,
            41..=80 => 688.4,
            81..=160 => 1441.2,
            161..=240 => 2161.8,
            _ => 2882.4,
        },
        _ => return 0.0,
    };
    let value = per_stream * streams.max(1) as f64;
    (value * 10.0).round() / 10.0
}

// Public builder
// ---------------------------------------------------------------------------

#[allow(clippy::too_many_arguments)]
pub fn build_network(
    bssid: &str,
    ssid: &str,
    bss_type_code: u32,
    phy_type_code: i32,
    raw_freq_khz: u32,
    rssi: i32,
    link_quality_raw: u32,
    capability_info: u16,
    beacon_period_tu: u16,
    rate_set: &[u16],
    in_reg_domain: bool,
    ies_bytes: &[u8],
) -> NetworkInfo {
    let mut p = parse_ies(ies_bytes);

    // SSID: trust the BSS entry, fall back to the IE if the entry was empty.
    let mut ssid = ssid.trim_end_matches('\0').to_string();
    if ssid.is_empty() {
        if let Some(ssid_ie) = &p.ssid_ie {
            let decoded = String::from_utf8_lossy(ssid_ie);
            ssid = decoded.trim_end_matches('\0').to_string();
        }
    }
    let ssid = ssid.trim().to_string();
    let hidden = ssid.is_empty();

    let raw_freq = raw_freq_khz / 1000;
    let raw_band = band_from_frequency(raw_freq);

    // Pick the band.
    let band = if let Some(b) = raw_band {
        b.to_string()
    } else if p.he_op.as_ref().and_then(|h| h.six.as_ref()).is_some() {
        "6".to_string()
    } else if p.ds_channel.map(|c| (1..=14).contains(&c)).unwrap_or(false) {
        "2.4".to_string()
    } else {
        "5".to_string()
    };

    // Primary 20 MHz channel. Native Wifi may report the center frequency of the
    // whole wide channel, therefore the IEs are the authoritative source.
    let raw_channel = channel_from_frequency(&band, raw_freq);
    let primary_ch = match band.as_str() {
        "2.4" => p
            .ds_channel
            .map(u32::from)
            .filter(|c| (1..=14).contains(c))
            .or_else(|| {
                p.ht_op
                    .as_ref()
                    .map(|h| h.primary as u32)
                    .filter(|c| (1..=14).contains(c))
            })
            .unwrap_or(if (1..=14).contains(&raw_channel) { raw_channel } else { 1 }),
        "5" => p
            .ht_op
            .as_ref()
            .map(|h| h.primary as u32)
            .filter(|c| (1..=200).contains(c))
            .unwrap_or(if (1..=200).contains(&raw_channel) { raw_channel } else { 36 }),
        _ => p
            .he_op
            .as_ref()
            .and_then(|h| h.six.as_ref())
            .map(|s| s.primary as u32)
            .filter(|c| (1..=233).contains(c))
            .or_else(|| {
                p.ht_op
                    .as_ref()
                    .map(|h| h.primary as u32)
                    .filter(|c| (1..=233).contains(c))
            })
            .unwrap_or(if (1..=233).contains(&raw_channel) { raw_channel } else { 1 }),
    };
    let primary_ch = if primary_ch == 0 { 1 } else { primary_ch };
    let primary_freq = channel_to_frequency(&band, primary_ch);

    let width = resolve_width(&band, primary_ch, primary_freq, &p);
    let segments = width.segments;
    let center_frequency_mhz = segments
        .first()
        .map(|s| s.center_mhz)
        .unwrap_or(primary_freq);

    let (generation, standard, generation_rank) = resolve_generation(&band, phy_type_code, &p);
    let privacy = capability_info & 0x0010 != 0;
    let sec = classify_security(&p, privacy);

    // Supported rates: BSS rate set (500 kbps units) + IEs.
    // Each usRateSet entry is a 16-bit value whose high bits are reserved by the
    // driver; only the lower 14 bits are the rate (in 500 kbps units).
    let mut rates: Vec<f64> = p.rates.clone();
    for &r in rate_set {
        let rate = (r & 0x3fff) as f64 * 0.5;
        if rate > 0.0 && !rates.iter().any(|x| (*x - rate).abs() < 0.01) {
            rates.push(rate);
        }
    }
    rates.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    rates.dedup_by(|a, b| (*a - *b).abs() < 0.01);

    let max_streams = resolve_max_streams(&p, generation_rank);
    let legacy_max = rates.last().copied().unwrap_or(0.0);
    let max_rate_mbps = if generation_rank >= 4 {
        let phy_max = max_phy_rate_mbps(generation_rank, width.kind.aggregate_mhz(), max_streams);
        if phy_max > 0.0 {
            phy_max
        } else {
            legacy_max
        }
    } else {
        legacy_max
    };

    // Capability flags (802.11 Capability Information field).
    let mut capability_flags = Vec::new();
    let flag_names = [
        (0, "ESS"),
        (1, "IBSS"),
        (2, "CF-Pollable"),
        (3, "CF-Poll Request"),
        (4, "Privacy"),
        (5, "Short Preamble"),
        (6, "PBCC"),
        (7, "Channel Agility"),
        (8, "Spectrum Management"),
        (9, "QoS"),
        (10, "Short Slot Time"),
        (11, "APSD"),
        (12, "Radio Measurement"),
        (13, "DSSS-OFDM"),
        (14, "Delayed Block Ack"),
        (15, "Immediate Block Ack"),
    ];
    for (bit, name) in flag_names {
        if capability_info & (1 << bit) != 0 {
            capability_flags.push(name.to_string());
        }
    }

    // Feature badges.
    let mut features: Vec<String> = Vec::new();
    if p.ht_cap || p.ht_op.is_some() {
        features.push("802.11n (HT)".to_string());
    }
    if p.vht_cap || p.vht_op.is_some() {
        features.push("802.11ac (VHT)".to_string());
    }
    if p.he_cap || p.he_op.is_some() {
        features.push("802.11ax (HE)".to_string());
    }
    if p.eht_cap || p.eht_op.is_some() {
        features.push("802.11be (EHT)".to_string());
    }
    if p.wmm {
        features.push("WMM (QoS)".to_string());
    }
    if p.wps {
        features.push("WPS".to_string());
    }
    if p.ext_6ghz_cap {
        features.push("6 GHz Band Capabilities".to_string());
    }
    let ft_akm = p
        .rsn
        .as_ref()
        .map(|r| r.akm_ids.iter().any(|id| [3, 4, 9, 13, 16, 17, 19].contains(id)))
        .unwrap_or(false);
    if p.ft || ft_akm {
        features.push("802.11r (FT)".to_string());
    }
    if p.ies.iter().any(|ie| ie.id == 70) {
        features.push("802.11k (RRM)".to_string());
    }
    if let Some(caps) = &p.ext_cap {
        let bit = |idx: usize| caps.get(idx / 8).map(|b| b & (1 << (idx % 8)) != 0).unwrap_or(false);
        if bit(19) {
            features.push("802.11v (BTM)".to_string());
        }
    }
    if p.rsn.as_ref().map(|r| r.pmf_capable).unwrap_or(false) {
        features.push("802.11w (PMF capability)".to_string());
    }
    if p.interworking {
        features.push("Interworking".to_string());
    }
    if p.hs20 {
        features.push("Hotspot 2.0".to_string());
    }

    let beacon_interval_tu: u16 = beacon_period_tu;
    let beacon_interval_ms = (beacon_interval_tu as u32) * 1024 / 1000;
    let (station_count, channel_utilization, available_capacity) = match p.bss_load {
        Some((s, u, a)) => (Some(s), Some(u), Some(a)),
        None => (None, None, None),
    };

    let vendor = lookup_vendor(bssid).map(|v| v.to_string());
    // Locally administered MAC: the U/L bit is the 0x02 bit of the first octet,
    // i.e. the second hex digit is 2, 6, A or E — and no OUI vendor matched.
    let is_laa = vendor.is_none()
        && bssid
            .chars()
            .nth(1)
            .map(|c| matches!(c.to_ascii_lowercase(), '2' | '6' | 'a' | 'e'))
            .unwrap_or(false);
    let wps_info = p.wps_info.take().unwrap_or_default();
    let wps_supported = p.wps;
    let ie_count = p.ies.len() as u32;
    let ie_total_bytes = p.ie_total_bytes;
    let ies = std::mem::take(&mut p.ies);
    let ie_tree = std::mem::take(&mut p.ie_tree);
    let raw_bytes = std::mem::take(&mut p.raw_bytes);

    NetworkInfo {
        bssid: bssid.to_string(),
        ssid,
        hidden,
        bss_type: if bss_type_code == 1 {
            "Инфраструктура".to_string()
        } else if bss_type_code == 2 {
            "Ad-hoc".to_string()
        } else {
            "Неизвестно".to_string()
        },
        vendor,
        rssi,
        quality: rssi_to_quality(rssi),
        link_quality_raw,
        band,
        channel: primary_ch,
        frequency_mhz: primary_freq,
        center_frequency_mhz,
        segments,
        width: width.kind.label().to_string(),
        width_mhz: width.kind.aggregate_mhz(),
        generation,
        standard,
        generation_rank,
        phy_type: phy_type_name(phy_type_code).to_string(),
        security: sec.security,
        security_label: sec.label,
        security_category: sec.category,
        security_rank: sec.rank,
        enterprise: sec.enterprise,
        pmf: sec.pmf,
        akm_suites: sec.akm,
        cipher_suites: sec.ciphers,
        features,
        beacon_interval_tu,
        beacon_interval_ms,
        // wlanapi does not report received beacon frames; Linux monitor mode
        // backends provide the airodump-ng `# beacons` counter here.
        beacons: None,
        capability_flags,
        rates_mbps: rates,
        max_rate_mbps,
        country: p.country,
        in_reg_domain,
        station_count,
        channel_utilization,
        available_capacity,
        ie_count,
        ie_total_bytes,
        ies,
        ie_tree,
        raw_bytes,
        wps_supported,
        wps_version: wps_info.version,
        wps_config_methods: wps_info.config_methods,
        device_name: wps_info.device_name,
        device_model_name: wps_info.model_name,
        device_model_number: wps_info.model_number,
        device_manufacturer: wps_info.manufacturer,
        max_streams,
        is_laa,
    }
}

pub fn rssi_to_quality(rssi: i32) -> u32 {
    // -100 dBm -> 0 %, -50 dBm and better -> 100 %.
    (((rssi + 100) * 2).clamp(0, 100)) as u32
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn ie(id: u8, data: &[u8]) -> Vec<u8> {
        let mut v = vec![id, data.len() as u8];
        v.extend_from_slice(data);
        v
    }

    fn ext_ie(ext: u8, data: &[u8]) -> Vec<u8> {
        let mut payload = vec![ext];
        payload.extend_from_slice(data);
        let mut v = vec![255, payload.len() as u8];
        v.extend_from_slice(&payload);
        v
    }

    fn rsn_ie(akm: &[u8], group: u8) -> Vec<u8> {
        let mut data = vec![1, 0]; // version
        data.extend_from_slice(&[0x00, 0x0f, 0xac, group]); // group cipher
        data.extend_from_slice(&[1, 0]); // pairwise count
        data.extend_from_slice(&[0x00, 0x0f, 0xac, 4]); // CCMP-128
        data.extend_from_slice(&[(akm.len() / 4) as u8, 0]);
        for suite in akm.chunks(4) {
            data.extend_from_slice(suite);
        }
        data.extend_from_slice(&[0x80, 0x00]); // MFPC
        ie(48, &data)
    }

    #[test]
    fn parses_wpa3_ax_80mhz() {
        let mut ies = Vec::new();
        ies.extend(ie(0, b"TestNet"));
        ies.extend(rsn_ie(&[0x00, 0x0f, 0xac, 8], 4));
        ies.extend(ie(45, &[0u8; 26]));
        ies.extend(ie(61, &[36, 0x00]));
        ies.extend(ie(191, &[0u8; 12]));
        ies.extend(ie(192, &[1, 42, 0]));
        ies.extend(ext_ie(35, &[0u8; 25]));
        ies.extend(ext_ie(36, &[0u8; 10]));
        let net = build_network(
            "aa:bb:cc:dd:ee:ff",
            "TestNet",
            1,
            10,
            5_210_000,
            -55,
            80,
            0x0411,
            100,
            &[],
            true,
            &ies,
        );
        assert_eq!(net.band, "5");
        assert_eq!(net.channel, 36);
        assert_eq!(net.width, "80");
        assert_eq!(net.width_mhz, 80);
        assert_eq!(net.center_frequency_mhz, 5210);
        assert_eq!(net.generation, "Wi-Fi 6");
        assert_eq!(net.security, "WPA3");
        assert_eq!(net.pmf, "Поддерживается");
        assert_eq!(net.quality, 90);
        assert_ie_ranges(&net);
    }

    #[test]
    fn parses_wifi7_320mhz_6ghz() {
        let mut ies = Vec::new();
        ies.extend(ie(0, b"SixE"));
        ies.extend(rsn_ie(&[0x00, 0x0f, 0xac, 8], 4));
        ies.extend(ie(61, &[37, 0x00]));
        ies.extend(ext_ie(35, &[0u8; 25]));
        // HE Operation: params (bit 17 = 6 GHz info), BSS color, mcs, then 6 GHz info
        let mut he = vec![0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 37, 0x03, 31, 0, 6];
        ies.extend(ext_ie(36, &he));
        ies.extend(ext_ie(106, &[0x01, 0, 0, 0, 0, 0x04, 31, 0]));
        ies.extend(ext_ie(108, &[0u8; 12]));
        let net = build_network(
            "aa:bb:cc:dd:ee:01",
            "SixE",
            1,
            11,
            6_105_000,
            -48,
            96,
            0x0411,
            100,
            &[],
            true,
            &ies,
        );
        he.clear();
        assert_eq!(net.band, "6");
        assert_eq!(net.channel, 37);
        assert_eq!(net.frequency_mhz, 6135);
        assert_eq!(net.width, "320");
        assert_eq!(net.width_mhz, 320);
        assert_eq!(net.center_frequency_mhz, 6105);
        assert_eq!(net.generation, "Wi-Fi 7");
        assert_eq!(segments_summary(&net), vec![(6105, 320)]);
        assert_ie_ranges(&net);
    }

    fn segments_summary(net: &NetworkInfo) -> Vec<(u32, u32)> {
        net.segments
            .iter()
            .map(|s| (s.center_mhz, s.width_mhz))
            .collect()
    }

    #[test]
    fn parses_80_plus_80() {
        let mut ies = Vec::new();
        ies.extend(rsn_ie(&[0x00, 0x0f, 0xac, 2], 4));
        ies.extend(ie(61, &[36, 0x00]));
        ies.extend(ie(192, &[3, 42, 155]));
        let net = build_network(
            "aa:bb:cc:dd:ee:02",
            "Split",
            1,
            8,
            5_180_000,
            -60,
            70,
            0x0411,
            100,
            &[],
            true,
            &ies,
        );
        assert_eq!(net.width, "80+80");
        assert_eq!(net.width_mhz, 160);
        assert_eq!(segments_summary(&net), vec![(5210, 80), (5775, 80)]);
        assert_ie_ranges(&net);
    }

    #[test]
    fn parses_open_and_wep() {
        let ies = ie(0, b"Open");
        let open = build_network(
            "aa:bb:cc:dd:ee:03", "Open", 1, 6, 2_437_000, -70, 50, 0x0401, 100, &[], true, &ies,
        );
        assert_eq!(open.security, "Open");
        assert_eq!(open.band, "2.4");
        assert_eq!(open.channel, 6);
        let wep = build_network(
            "aa:bb:cc:dd:ee:04", "Wep", 1, 6, 2_437_000, -70, 50, 0x0411, 100, &[], true, &ies,
        );
        assert_eq!(wep.security, "WEP");
    }

    #[test]
    fn oui_vendor_lookup_reads_ieee_registry() {
        // 64:6E:EA -> Iskratel d.o.o. (present in the IEEE oui.txt, case-insensitive hex).
        assert_eq!(lookup_vendor("64:6e:ea:c1:8a:34"), Some("Iskratel d.o.o."));
        assert_eq!(lookup_vendor("00:00:00:00:00:00"), Some("XEROX CORPORATION"));
        assert_eq!(lookup_vendor("28:6f:b9:11:22:33"), Some("Nokia Shanghai Bell Co., Ltd."));
        // Locally administered / multicast prefixes are not in the IEEE registry.
        assert_eq!(lookup_vendor("02:aa:bb:cc:dd:ee"), None);
        assert_eq!(lookup_vendor("not-a-mac"), None);
        assert_eq!(lookup_vendor(""), None);
    }

    #[test]
    fn ieee_oui_parser_reads_only_hex_lines() {
        let text = "OUI/MA-L\tOrganization\n\
            28-6F-B9   (hex)\t\tNokia Shanghai Bell Co., Ltd.\n\
            286FB9     (base 16)\t\tNokia Shanghai Bell Co., Ltd.\n\
            \t\t\t\tNo.388 Ning Qiao Road\n\
            64-6E-EA   (hex)\t\tIskratel d.o.o.\n\
            broken     (hex)\t\tIgnored\n";
        let map = parse_oui_text(text);
        assert_eq!(map.len(), 2);
        assert_eq!(
            map.get(&[0x28, 0x6f, 0xb9]).copied(),
            Some("Nokia Shanghai Bell Co., Ltd.")
        );
        assert_eq!(map.get(&[0x64, 0x6e, 0xea]).copied(), Some("Iskratel d.o.o."));
    }

    #[test]
    fn oui_update_validation_rejects_non_registry_data() {
        assert!(prepare_update(b"<html><body>404 Not Found</body></html>").is_err());

        let mut text = String::new();
        for i in 0..MIN_OUI_ENTRIES {
            text.push_str(&format!(
                "{:02X}-{:02X}-{:02X}   (hex)\t\tVendor {i}\n",
                (i >> 16) & 0xff,
                (i >> 8) & 0xff,
                i & 0xff
            ));
        }
        let update = prepare_update(text.as_bytes()).unwrap();
        assert_eq!(update.entries(), MIN_OUI_ENTRIES);
    }

    #[test]
    fn rate_set_masks_reserved_bits_sorts_and_dedups() {
        // 16390 = 0x4006 -> 0x0006 -> 3.0 Mbps, 16396 = 0x400C -> 6.0 Mbps,
        // 16408 = 0x4018 -> 12.0 Mbps. The driver sets bit 14/15, which used to
        // produce absurd rates like 16390 Mbps in the UI.
        let net = build_network(
            "aa:bb:cc:dd:ee:05",
            "Legacy",
            1,
            6,
            2_412_000,
            -70,
            50,
            0x0401,
            100,
            &[16390, 16408, 16396, 16390, 16390],
            true,
            &[],
        );
        assert_eq!(net.rates_mbps, vec![3.0, 6.0, 12.0]);
        assert_eq!(net.max_rate_mbps, 12.0);
        assert!(net.max_rate_mbps < 1000.0);
    }

    #[test]
    fn detects_laa_mac_without_vendor() {
        let laa = build_network(
            "02:aa:bb:cc:dd:ee", "LAA", 1, 6, 2_437_000, -70, 50, 0x0401, 100, &[], true, &[],
        );
        assert!(laa.is_laa);
        assert!(laa.vendor.is_none());

        let laa_upper = build_network(
            "06:aa:bb:cc:dd:ee", "LAA2", 1, 6, 2_437_000, -70, 50, 0x0401, 100, &[], true, &[],
        );
        assert!(laa_upper.is_laa);

        // Unicast/global bit set (second hex digit is not 2/6/A/E): not LAA.
        let global = build_network(
            "01:aa:bb:cc:dd:ee", "Global", 1, 6, 2_437_000, -70, 50, 0x0401, 100, &[], true, &[],
        );
        assert!(!global.is_laa);
        assert!(global.vendor.is_none());
    }

    fn collect_labels(nodes: &[crate::model::IeTreeNode], out: &mut Vec<String>) {
        for node in nodes {
            out.push(node.label.clone());
            collect_labels(&node.children, out);
        }
    }

    fn check_ie_ranges(
        nodes: &[crate::model::IeTreeNode],
        parent: Option<(usize, usize)>,
        raw_len: usize,
    ) {
        for node in nodes {
            let [start, end] = node
                .byte_range
                .unwrap_or_else(|| panic!("missing byte_range on {:?}", node.label));
            assert!(start <= end && end <= raw_len, "bad range on {:?}", node.label);
            if let Some((ps, pe)) = parent {
                assert!(
                    start >= ps && end <= pe,
                    "range [{start}, {end}) escapes parent [{ps}, {pe}) for {:?}",
                    node.label
                );
            }
            if let Some([lo, hi]) = node.bit_range {
                assert!(lo <= hi, "inverted bit range on {:?}", node.label);
                let width = (end - start) * 8;
                assert!(
                    (hi as usize) < width,
                    "bit range [{lo}, {hi}] exceeds {width} bits on {:?}",
                    node.label
                );
            }
            check_ie_ranges(&node.children, Some((start, end)), raw_len);
        }
    }

    /// Every tree node must carry a byte range inside `raw_bytes` and inside
    /// its parent; bit ranges must fit into the node's own bytes.
    fn assert_ie_ranges(net: &NetworkInfo) {
        assert_eq!(net.raw_bytes.len() as u32, net.ie_total_bytes);
        check_ie_ranges(&net.ie_tree, None, net.raw_bytes.len());
    }

    #[test]
    fn ie_tree_decodes_ht_mcs_wps_and_streams() {
        let mut ies = Vec::new();
        ies.extend(ie(0, b"TreeNet"));
        // HT Capabilities (45): info 0x2d, A-MPDU 0x17, Rx MCS bitmask 0xffff (2 streams).
        // Rx MCS Bitmask = 0xffff (MCS 0..15 -> 2 streams), rest of the set is zero.
        let mut ht = vec![0x2d, 0x00, 0x17, 0xff, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];
        ht.extend_from_slice(&[0u8; 13]);
        ies.extend(ie(45, &ht));
        // HT Operation (61): primary 36, secondary channel above -> 40 MHz.
        ies.extend(ie(61, &[36, 0x01, 0, 0, 0, 0]));
        // Vendor Specific WPS (221): OUI 00:50:f2, type 4, TLVs.
        let mut wps = vec![0x00, 0x50, 0xf2, 0x04];
        wps.extend_from_slice(&[0x10, 0x4a, 0x00, 0x01, 0x10]); // WPS Version 1.0
        wps.extend_from_slice(&[0x10, 0x11, 0x00, 0x06]); // Device Name, len 6
        wps.extend_from_slice(b"TreeAP");
        ies.extend(ie(221, &wps));

        let net = build_network(
            "aa:bb:cc:dd:ee:06",
            "TreeNet",
            1,
            7,
            5_180_000,
            -50,
            60,
            0x0411,
            100,
            &[],
            true,
            &ies,
        );

        assert_eq!(net.ie_total_bytes, ies.len() as u32);
        assert!(!net.ie_tree.is_empty());
        assert!(net.wps_supported);
        assert_eq!(net.wps_version.as_deref(), Some("1.0"));
        assert_eq!(net.device_name.as_deref(), Some("TreeAP"));
        assert_eq!(net.max_streams, 2);
        // HT 40 MHz, 2 streams -> 135 * 2 = 270 Mbps (not a garbage 16390).
        assert_eq!(net.width, "40");
        assert!((net.max_rate_mbps - 270.0).abs() < 0.01, "got {}", net.max_rate_mbps);

        let mut labels = Vec::new();
        collect_labels(&net.ie_tree, &mut labels);
        assert!(labels.iter().any(|l| l.contains("SSID")), "missing SSID node");
        assert!(
            labels.iter().any(|l| l.contains("Rx MCS Bitmask")),
            "missing Rx MCS Bitmask node: {labels:?}"
        );
        assert!(
            labels.iter().any(|l| l.contains("Device Name") && l.contains("TreeAP")),
            "missing WPS Device Name TLVs: {labels:?}"
        );
        assert!(
            labels.iter().any(|l| l.contains("WPS Version") && l.contains("1.0")),
            "missing WPS Version TLV"
        );

        // Every node must carry a byte range into the raw IE buffer; header
        // nodes and child fields must stay inside their parent tag.
        assert_eq!(net.raw_bytes, ies);
        assert_eq!(net.ie_tree[0].byte_range, Some([0, 2 + b"TreeNet".len()]));
        assert_eq!(net.ie_tree[0].children[0].byte_range, Some([0, 1]));
        assert_eq!(net.ie_tree[0].children[1].byte_range, Some([1, 2]));
        assert_ie_ranges(&net);
    }
}
