use serde::Serialize;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AdapterInfo {
    pub id: String,
    pub name: String,
    pub description: String,
    pub state: String,
    pub state_code: u32,
    pub connected: bool,
    pub supported_phys: Vec<String>,
    pub max_generation: String,
    pub max_generation_rank: u8,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ScanResult {
    pub networks: Vec<NetworkInfo>,
    pub adapter: AdapterInfo,
    pub timestamp_ms: u64,
    pub scan_ok: bool,
    pub warning: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct IeInfo {
    pub id: u32,
    pub ext_id: Option<u32>,
    pub name: String,
    pub length: u32,
    pub hex: String,
}

/// A node of the decoded Information Elements tree (Wireshark / LizardSystems style).
///
/// `byte_range` is a half-open `[start, end)` range into `NetworkInfo::raw_bytes`,
/// covering the tag header + payload for tag nodes and the exact decoded bytes for
/// inner fields. `bit_range` is a `[first, last]` (inclusive) LSB-first bit span
/// relative to the first byte of `byte_range`; it is present for bit flags and masks.
#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct IeTreeNode {
    pub label: String,
    pub children: Vec<IeTreeNode>,
    pub hex: Option<String>,
    pub byte_range: Option<[usize; 2]>,
    pub bit_range: Option<[u8; 2]>,
}

impl IeTreeNode {
    pub fn leaf(label: impl Into<String>) -> Self {
        IeTreeNode {
            label: label.into(),
            children: Vec::new(),
            hex: None,
            byte_range: None,
            bit_range: None,
        }
    }

    pub fn node(label: impl Into<String>, hex: Option<String>, children: Vec<IeTreeNode>) -> Self {
        IeTreeNode {
            label: label.into(),
            children,
            hex,
            byte_range: None,
            bit_range: None,
        }
    }
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SpectrumSegment {
    pub center_mhz: u32,
    pub width_mhz: u32,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NetworkInfo {
    pub bssid: String,
    pub ssid: String,
    pub hidden: bool,
    pub bss_type: String,
    pub vendor: Option<String>,
    pub rssi: i32,
    pub quality: u32,
    pub link_quality_raw: u32,
    pub band: String,
    pub channel: u32,
    pub frequency_mhz: u32,
    pub center_frequency_mhz: u32,
    pub segments: Vec<SpectrumSegment>,
    pub width: String,
    pub width_mhz: u32,
    pub generation: String,
    pub standard: String,
    pub generation_rank: u8,
    pub phy_type: String,
    pub security: String,
    pub security_label: String,
    pub security_category: String,
    pub security_rank: u8,
    pub enterprise: bool,
    pub pmf: String,
    pub akm_suites: Vec<String>,
    pub cipher_suites: Vec<String>,
    pub features: Vec<String>,
    /// Beacon interval from the fixed beacon/probe-response field, in Time
    /// Units (1 TU = 1024 µs; 100 TU = 102.4 ms). Not a received-frame count.
    pub beacon_interval_tu: u16,
    pub beacon_interval_ms: u32,
    /// Real beacon frame counter reported by the platform backend (Linux
    /// monitor mode / airodump-ng `# beacons`). Windows wlanapi does not expose
    /// such a counter, so it is `None` there and the UI accumulates scan
    /// discoveries itself.
    pub beacons: Option<u32>,
    pub capability_flags: Vec<String>,
    pub rates_mbps: Vec<f64>,
    pub max_rate_mbps: f64,
    pub country: Option<String>,
    pub in_reg_domain: bool,
    pub station_count: Option<u32>,
    pub channel_utilization: Option<u32>,
    pub available_capacity: Option<u32>,
    pub ie_count: u32,
    pub ie_total_bytes: u32,
    pub ies: Vec<IeInfo>,
    pub ie_tree: Vec<IeTreeNode>,
    /// Full raw Information Elements buffer (concatenated tag id/length/payload),
    /// indexed by `IeTreeNode::byte_range`.
    pub raw_bytes: Vec<u8>,
    /// WPS (Wi-Fi Protected Setup) / device information decoded from vendor IEs.
    pub wps_supported: bool,
    pub wps_version: Option<String>,
    pub wps_config_methods: Option<String>,
    pub device_name: Option<String>,
    pub device_model_name: Option<String>,
    pub device_model_number: Option<String>,
    pub device_manufacturer: Option<String>,
    /// Spatial streams advertised by the AP (HT / VHT / HE / EHT capabilities).
    pub max_streams: u8,
    /// Locally administered MAC address (second hex digit 2/6/A/E) without a known OUI vendor.
    pub is_laa: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionInfo {
    pub adapter_id: String,
    pub connected: bool,
    pub state: String,
    pub state_code: u32,
    pub ssid: Option<String>,
    pub bssid: Option<String>,
    pub profile_name: Option<String>,
    pub signal_quality: u32,
    pub rssi_dbm: Option<i32>,
    pub rx_rate_mbps: Option<f64>,
    pub tx_rate_mbps: Option<f64>,
    pub phy_type: Option<String>,
    pub auth_algorithm: Option<String>,
    pub cipher_algorithm: Option<String>,
    pub security_enabled: bool,
    pub one_x_enabled: bool,
    pub bss_type: Option<String>,
    pub network: Option<NetworkInfo>,
    pub timestamp_ms: u64,
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}
