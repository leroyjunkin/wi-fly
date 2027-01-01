//! Structured, Wireshark-style decoder for 802.11 Information Elements.
//!
//! Every IE becomes a root node with a human readable title and a list of
//! decoded fields (bit masks such as `.......1 - Capability: Enabled`, numeric
//! values, nested TLV lists for WPS, per-AC parameters for WMM, ...).

use crate::model::IeTreeNode;
use crate::parse::{ie_display_name, oui_vendor_name};

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

fn hex(data: &[u8]) -> String {
    let mut out = String::with_capacity(data.len() * 2);
    for byte in data {
        use std::fmt::Write as _;
        let _ = write!(out, "{byte:02x}");
    }
    out
}

fn ascii(data: &[u8]) -> String {
    let text: String = data
        .iter()
        .map(|&b| if (0x20..0x7f).contains(&b) { b as char } else { '.' })
        .collect();
    text
}

fn leaf(s: impl Into<String>) -> IeTreeNode {
    IeTreeNode::leaf(s)
}

/// Human-readable byte count with a singular/plural English unit.
fn bytes_label(len: usize) -> String {
    if len == 1 {
        "1 byte".to_string()
    } else {
        format!("{len} bytes")
    }
}

/// Attaches a half-open byte range `[start, start + len)` to a node.
fn ranged(mut node: IeTreeNode, start: usize, len: usize) -> IeTreeNode {
    node.byte_range = Some([start, start + len]);
    node
}

/// Attaches both a byte range and an inclusive LSB-first bit span to a node.
fn ranged_bits(
    mut node: IeTreeNode,
    start: usize,
    len: usize,
    bit_lo: u8,
    bit_hi: u8,
) -> IeTreeNode {
    node.byte_range = Some([start, start + len]);
    node.bit_range = Some([bit_lo, bit_hi]);
    node
}

fn leaf_at(start: usize, len: usize, s: impl Into<String>) -> IeTreeNode {
    ranged(leaf(s), start, len)
}

fn mask_leaf(start: usize, lo: u8, hi: u8, s: impl Into<String>) -> IeTreeNode {
    ranged_bits(leaf(s), start, 1, lo, hi)
}

fn hexleaf(start: usize, label: impl Into<String>, data: &[u8]) -> IeTreeNode {
    ranged(IeTreeNode::node(label, Some(hex(data)), Vec::new()), start, data.len())
}

/// Branch whose hex dump is `data` and whose byte range is exactly `data`.
fn branch_at(
    start: usize,
    label: impl Into<String>,
    data: &[u8],
    children: Vec<IeTreeNode>,
) -> IeTreeNode {
    ranged(IeTreeNode::node(label, Some(hex(data)), children), start, data.len())
}

/// Branch with an explicit span and optional hex payload (container nodes).
fn branch_span(
    start: usize,
    len: usize,
    label: impl Into<String>,
    hex_data: Option<&[u8]>,
    children: Vec<IeTreeNode>,
) -> IeTreeNode {
    ranged(IeTreeNode::node(label, hex_data.map(hex), children), start, len)
}

fn node_at(
    start: usize,
    len: usize,
    label: impl Into<String>,
    hex_value: Option<String>,
    children: Vec<IeTreeNode>,
) -> IeTreeNode {
    ranged(IeTreeNode::node(label, hex_value, children), start, len)
}

/// Offsets every byte range in the subtree by `base` (used when a sub-builder
/// was called on a slice of a larger payload).
fn shift_node(node: &mut IeTreeNode, base: usize) {
    if base == 0 {
        return;
    }
    if let Some([start, end]) = node.byte_range {
        node.byte_range = Some([start + base, end + base]);
    }
    for child in &mut node.children {
        shift_node(child, base);
    }
}

fn shifted(mut nodes: Vec<IeTreeNode>, base: usize) -> Vec<IeTreeNode> {
    if base == 0 {
        return nodes;
    }
    for node in &mut nodes {
        shift_node(node, base);
    }
    nodes
}



fn le16(data: &[u8], off: usize) -> Option<u16> {
    data.get(off..off + 2)
        .map(|b| u16::from_le_bytes([b[0], b[1]]))
}

fn be16(data: &[u8], off: usize) -> Option<u16> {
    data.get(off..off + 2)
        .map(|b| u16::from_be_bytes([b[0], b[1]]))
}

fn le32(data: &[u8], off: usize) -> Option<u32> {
    data.get(off..off + 4)
        .map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
}

fn be32(data: &[u8], off: usize) -> Option<u32> {
    data.get(off..off + 4)
        .map(|b| u32::from_be_bytes([b[0], b[1], b[2], b[3]]))
}

/// `.......1` / `.......0` style bit mask for one bit of `byte`.
fn mask(byte: u8, bit: u8) -> String {
    mask_range(byte, bit, bit)
}

/// `...11...` style bit mask for bits `lo..=hi` of `byte`.
fn mask_range(byte: u8, lo: u8, hi: u8) -> String {
    let mut s = String::with_capacity(8);
    for i in (0..8u8).rev() {
        if i >= lo && i <= hi {
            s.push(if byte & (1 << i) != 0 { '1' } else { '0' });
        } else {
            s.push('.');
        }
    }
    s
}

/// Reads `width` bits (LSB first) starting at absolute bit offset `bit_off`
/// of a little-endian byte array (used for HE MAC/PHY capability bitfields).
fn bits_le(data: &[u8], bit_off: usize, width: u8) -> u64 {
    let mut v = 0u64;
    for i in 0..width as usize {
        let p = bit_off + i;
        if let Some(byte) = data.get(p / 8) {
            if (byte >> (p % 8)) & 1 != 0 {
                v |= 1u64 << i;
            }
        }
    }
    v
}

/// Readable mask prefix for a (possibly multi-byte) little-endian bit field.
fn bits_mask_label(data: &[u8], bit_off: usize, width: u8) -> String {
    let first = bit_off / 8;
    let last = (bit_off + width as usize - 1) / 8;
    if first == last {
        let lo = (bit_off % 8) as u8;
        let byte = data.get(first).copied().unwrap_or(0);
        mask_range(byte, lo, lo + width - 1)
    } else {
        format!("bits {bit_off}..{}", bit_off + width as usize - 1)
    }
}

/// Builds one field node for a little-endian multi-byte bitfield. The byte
/// range starts at `bit_off / 8` and the bit span is relative to its first byte.
fn le_field(data: &[u8], bit_off: usize, width: u8, name: &str, value: impl std::fmt::Display) -> IeTreeNode {
    let first = bit_off / 8;
    let last = (bit_off + width as usize - 1) / 8;
    let lo = (bit_off % 8) as u8;
    ranged_bits(
        leaf(format!(
            "{} - {}: {}",
            bits_mask_label(data, bit_off, width),
            name,
            value
        )),
        first,
        last + 1 - first,
        lo,
        lo + width - 1,
    )
}

fn bit_node(byte_off: usize, byte: u8, bit: u8, name: &str, on: &str, off: &str) -> IeTreeNode {
    let enabled = byte & (1 << bit) != 0;
    ranged_bits(
        leaf(format!(
            "{} - {}: {}",
            mask(byte, bit),
            name,
            if enabled { on } else { off }
        )),
        byte_off,
        1,
        bit,
        bit,
    )
}

fn enabled(byte_off: usize, byte: u8, bit: u8, name: &str) -> IeTreeNode {
    bit_node(byte_off, byte, bit, name, "Enabled", "Disabled")
}

fn yesno(byte_off: usize, byte: u8, bit: u8, name: &str) -> IeTreeNode {
    bit_node(byte_off, byte, bit, name, "Yes", "No")
}

fn supported(byte_off: usize, byte: u8, bit: u8, name: &str) -> IeTreeNode {
    bit_node(byte_off, byte, bit, name, "Supported", "Not Supported")
}

fn allowed(byte_off: usize, byte: u8, bit: u8, name: &str) -> IeTreeNode {
    bit_node(byte_off, byte, bit, name, "Allowed", "Not Allowed")
}

/// Appends a `bit field` summary node with the raw value as hex.
fn field(name: &str, value: u64, bits: u8) -> IeTreeNode {
    leaf(format!("{name}: {value} (0x{value:0width$x})", width = (bits as usize + 3) / 4))
}

fn text_value(data: &[u8]) -> String {
    let s = String::from_utf8_lossy(data);
    let trimmed = s.trim_end_matches('\0');
    if trimmed.is_empty() {
        "—".to_string()
    } else {
        trimmed.to_string()
    }
}

fn tag_title(id: u8, ext_id: Option<u8>, data: &[u8]) -> String {
    ie_display_name(id, ext_id, data)
}

// ---------------------------------------------------------------------------
// Generic IEs
// ---------------------------------------------------------------------------

fn ssid_node(data: &[u8]) -> Vec<IeTreeNode> {
    let text = String::from_utf8_lossy(data);
    let text = text.trim_end_matches('\0');
    vec![
        leaf_at(
            0,
            data.len(),
            format!(
                "SSID: {}",
                if text.is_empty() { "<hidden SSID>" } else { text }
            ),
        ),
        leaf_at(0, data.len(), format!("SSID Length: {}", data.len())),
    ]
}

fn rate_label(rate: f32) -> String {
    if rate.fract() == 0.0 {
        format!("{}", rate as u32)
    } else {
        format!("{rate:.1}")
    }
}

fn rates_node(data: &[u8]) -> Vec<IeTreeNode> {
    let mut entries: Vec<(usize, u8, f32)> = data
        .iter()
        .enumerate()
        .map(|(idx, &b)| (idx, b, (b & 0x7f) as f32 * 0.5))
        .collect();
    entries.sort_by(|a, b| a.2.total_cmp(&b.2));

    let mut out = Vec::with_capacity(entries.len());
    for (idx, b, rate) in entries {
        let basic = b & 0x80 != 0;
        let rate_text = rate_label(rate);
        out.push(node_at(
            idx,
            1,
            format!("Supported Rate: {rate_text} Mbps"),
            Some(format!("{b:02x}")),
            vec![
                mask_leaf(
                    idx,
                    7,
                    7,
                    format!(
                        "{} - Basic: {}",
                        mask(b, 7),
                        if basic { "Enabled" } else { "Disabled" }
                    ),
                ),
                mask_leaf(
                    idx,
                    0,
                    6,
                    format!("Rate: {} × 500 kbps = {rate_text} Mbps", b & 0x7f),
                ),
            ],
        ));
    }
    out
}

fn ds_node(data: &[u8]) -> Vec<IeTreeNode> {
    match data.first() {
        Some(&ch) => vec![
            leaf_at(0, 1, format!("Current Channel: {ch}")),
            leaf_at(0, 1, format!("Frequency: {} MHz", 2407 + ch as u32 * 5)),
        ],
        None => vec![leaf_at(0, 0, "Current Channel: —")],
    }
}

fn tim_node(data: &[u8]) -> Vec<IeTreeNode> {
    let mut out = Vec::new();
    if let Some(&c) = data.first() {
        out.push(leaf_at(0, 1, format!("DTIM Count: {c}")));
    }
    if let Some(&p) = data.get(1) {
        out.push(leaf_at(1, 1, format!("DTIM Period: {p}")));
    }
    if let Some(&b) = data.get(2) {
        out.push(node_at(
            2,
            1,
            format!("Bitmap Control: 0x{b:02x}"),
            Some(format!("{b:02x}")),
            vec![
                mask_leaf(2, 0, 0, format!("{} - Traffic Indicator: {}", mask(b, 0), b & 1)),
                mask_leaf(
                    2,
                    1,
                    7,
                    format!(
                        "{} - Bitmap Offset: {}",
                        (mask(b, 7).chars().take(1).collect::<String>()),
                        b >> 1
                    ),
                ),
            ],
        ));
    }
    if data.len() > 3 {
        out.push(hexleaf(3, "Partial Virtual Bitmap", &data[3..]));
    }
    out
}

fn country_node(data: &[u8]) -> Vec<IeTreeNode> {
    let mut out = Vec::new();
    if data.len() < 3 {
        if data.is_empty() {
            out.push(leaf_at(0, 0, "Country: —"));
        } else {
            out.push(hexleaf(0, "Data", data));
        }
        return out;
    }
    let code = format!("{}{}", data[0] as char, data[1] as char);
    out.push(leaf_at(0, 2, format!("Country Code: {code}")));
    let env = data[2];
    let env_text = match env {
        0x20 => "Any (' ')".to_string(),
        0x49 => "Indoor ('I')".to_string(),
        0x4f => "Outdoor ('O')".to_string(),
        other => format!("0x{other:02X}"),
    };
    out.push(node_at(
        2,
        1,
        format!("Environment: 0x{env:02X} — {env_text}"),
        Some(format!("{env:02x}")),
        Vec::new(),
    ));

    // Country information triples start right after the 3-byte header:
    // First Channel Number (1), Number of Channels (1), Max Tx Power (1, signed dBm).
    let mut pos = 3usize;
    let mut guard = 0;
    while pos + 3 <= data.len() && guard < 64 {
        guard += 1;
        let first_ch = data[pos];
        let count = data[pos + 1];
        let power = data[pos + 2] as i8;
        if first_ch <= 200 {
            let last_ch = first_ch as u16 + count.saturating_sub(1) as u16;
            out.push(branch_at(
                pos,
                format!("Subband: channels {first_ch}..{last_ch}"),
                &data[pos..pos + 3],
                vec![
                    leaf_at(pos, 1, format!("First Channel Number: {first_ch}")),
                    leaf_at(pos + 1, 1, format!("Number of Channels: {count}")),
                    leaf_at(pos + 2, 1, format!("Maximum Transmit Power Level: {power} dBm")),
                ],
            ));
        } else {
            // 802.11j Regulatory Extension / Class triplet (Operating Extension ID > 200).
            out.push(branch_at(
                pos,
                format!("Regulatory Extension Triplet: 0x{first_ch:02x} / {count} / {power}"),
                &data[pos..pos + 3],
                vec![
                    leaf_at(pos, 1, format!("Operating Extension Identifier: {first_ch}")),
                    leaf_at(pos + 1, 1, format!("Operating Class: {count}")),
                    leaf_at(pos + 2, 1, format!("Coverage Class: {power}")),
                ],
            ));
        }
        pos += 3;
    }
    if pos < data.len() {
        out.push(hexleaf(pos, "Padding", &data[pos..]));
    }
    out
}

fn bss_load_node(data: &[u8]) -> Vec<IeTreeNode> {
    let mut out = Vec::new();
    if let Some(v) = le16(data, 0) {
        out.push(leaf_at(0, 2, format!("Station Count: {v}")));
    }
    if let Some(&v) = data.get(2) {
        out.push(leaf_at(
            2,
            1,
            format!("Channel Utilization: {v} / 255 ({:.1}%)", v as f64 * 100.0 / 255.0),
        ));
    }
    if let Some(v) = le16(data, 3) {
        let microsec_per_sec = v as u32 * 32;
        let percent = microsec_per_sec as f64 / 1_000_000.0 * 100.0;
        out.push(node_at(
            3,
            2,
            format!("Available Admission Capacity: {v} × 32 = {microsec_per_sec} µs/s ({percent:.1}% of 1 000 000 µs/s)"),
            Some(format!("{v:04x}")),
            vec![
                leaf_at(3, 2, format!("Raw value: {v}")),
                leaf_at(3, 2, format!("Available Admission Capacity: {microsec_per_sec} µs/s")),
                leaf_at(3, 2, format!("Share of 1 second: {percent:.2}%")),
            ],
        ));
    }
    out
}

fn tpc_node(data: &[u8]) -> Vec<IeTreeNode> {
    let mut out = Vec::new();
    if let Some(&p) = data.first() {
        out.push(leaf_at(0, 1, format!("Transmit Power: {} dBm", p as i8)));
    }
    if let Some(&m) = data.get(1) {
        out.push(leaf_at(1, 1, format!("Link Margin: {m} dB")));
    }
    out
}

fn erp_node(data: &[u8]) -> Vec<IeTreeNode> {
    match data.first() {
        Some(&b) => vec![
            leaf_at(0, 1, format!("ERP Information: 0x{b:02x}")),
            enabled(0, b, 0, "Non-ERP Present"),
            enabled(0, b, 1, "Use Protection"),
            enabled(0, b, 2, "Barker Preamble Mode"),
        ],
        None => vec![leaf_at(0, 0, "ERP Information: —")],
    }
}

// ---------------------------------------------------------------------------
// HT (45, 61)
// ---------------------------------------------------------------------------

fn ht_cap_node(data: &[u8]) -> Vec<IeTreeNode> {
    let mut out = Vec::new();
    let Some(info) = le16(data, 0) else {
        return out;
    };
    let b0 = (info & 0xff) as u8;
    let b1 = (info >> 8) as u8;
    out.push(node_at(
        0,
        2,
        format!("HT Capabilities Info: 0x{info:04x}"),
        Some(format!("{info:04x}")),
        vec![
            supported(0, b0, 0, "LDPC Coding Capability"),
            bit_node(0, b0, 1, "Supported Channel Width Set", "20/40 MHz", "20 MHz only"),
            mask_leaf(0, 2, 3, format!(
                "{} - SM Power Save: {}",
                mask_range(b0, 2, 3),
                match (info >> 2) & 0x03 {
                    0 => "Static",
                    1 => "Dynamic",
                    2 => "Reserved",
                    _ => "Disabled",
                }
            )),
            supported(0, b0, 4, "Green Field"),
            supported(0, b0, 5, "Short GI for 20 MHz"),
            supported(0, b0, 6, "Short GI for 40 MHz"),
            supported(0, b0, 7, "Tx STBC"),
            mask_leaf(1, 0, 1, format!(
                "{} - Rx STBC: {}",
                mask_range(b1, 0, 1),
                match (info >> 8) & 0x03 {
                    0 => "Not supported",
                    1 => "1 spatial stream",
                    2 => "1-2 spatial streams",
                    _ => "1-3 spatial streams",
                }
            )),
            mask_leaf(1, 2, 2, format!("{} - Reserved (bit 10): {}", mask(b1, 2), (info >> 10) & 1)),
            mask_leaf(1, 3, 3, format!(
                "{} - Maximum A-MSDU Length: {}",
                mask(b1, 3),
                if b1 & 0x08 != 0 { "7935 bytes" } else { "3839 bytes" }
            )),
            bit_node(1, b1, 4, "DSSS/CCK Mode in 40 MHz", "Allowed", "Not Allowed"),
            mask_leaf(1, 5, 5, format!("{} - Reserved (bit 13): {}", mask(b1, 5), (info >> 13) & 1)),
            enabled(1, b1, 6, "40 MHz Intolerant"),
            mask_leaf(1, 7, 7, format!("{} - Reserved (bit 15): {}", mask(b1, 7), (info >> 15) & 1)),
        ],
    ));
    if let Some(&ampdu) = data.get(2) {
        let exp = ampdu & 0x03;
        let max_len = (1u32 << (13 + exp as u32)) - 1;
        out.push(node_at(
            2,
            1,
            format!("A-MPDU Parameters: 0x{ampdu:02x}"),
            Some(format!("{ampdu:02x}")),
            vec![
                mask_leaf(2, 0, 1, format!(
                    "{} - Maximum A-MPDU Length Exponent: {} → {} octets",
                    mask_range(ampdu, 0, 1),
                    exp,
                    max_len
                )),
                mask_leaf(2, 2, 4, format!(
                    "{} - Minimum MPDU Start Spacing: {}",
                    mask_range(ampdu, 2, 4),
                    match (ampdu >> 2) & 0x07 {
                        0 => "No restriction",
                        1 => "1/4 µs",
                        2 => "1/2 µs",
                        3 => "1 µs",
                        4 => "2 µs",
                        5 => "4 µs",
                        6 => "8 µs",
                        _ => "16 µs",
                    }
                )),
                mask_leaf(2, 5, 7, format!("{} - Reserved: {}", mask_range(ampdu, 5, 7), (ampdu >> 5) & 0x07)),
            ],
        ));
    }
    // IEEE 802.11 HT Capabilities fixed layout (26 octets):
    // data[0..2]  HT Capability Info (LE u16)
    // data[2]     A-MPDU Parameters
    // data[3..19] Supported MCS Set (16 octets): data[3..13] = 80-bit Rx MCS
    //             bitmask, data[13..19] = Highest Rx Rate + Tx MCS parameters
    // data[19..21] HT Extended Capabilities (LE u16)
    // data[21..25] Transmit Beamforming Capabilities (LE u32)
    // data[25]    ASEL Capabilities
    if data.len() >= 19 {
        let mcs_set = &data[3..19];
        let rx_mask = &data[3..13];
        let mut mcs_children = Vec::new();
        let mut max_mcs: i32 = -1;
        let mut supported_count: u32 = 0;
        for (byte_idx, &byte) in rx_mask.iter().enumerate() {
            for bit in 0..8u8 {
                let idx = byte_idx * 8 + bit as usize;
                if idx > 76 {
                    break;
                }
                if byte & (1 << bit) != 0 {
                    max_mcs = idx as i32;
                    supported_count += 1;
                    mcs_children.push(ranged_bits(
                        leaf(format!("MCS {idx}: Supported")),
                        3 + byte_idx,
                        1,
                        bit,
                        bit,
                    ));
                }
            }
        }
        let mut mask_label = format!("Rx MCS Bitmask (80 bits, data[3..13]): 0x{}", hex(rx_mask));
        if max_mcs < 0 {
            mask_label.push_str(" — no supported MCS");
        } else {
            mask_label.push_str(&format!(
                " — max MCS {max_mcs}, {supported_count}/77 supported"
            ));
        }
        let mut set_children = vec![branch_at(3, mask_label, rx_mask, mcs_children)];
        let rate_raw = le16(data, 13).unwrap_or(0);
        let rate = rate_raw & 0x03ff;
        set_children.push(ranged_bits(
            leaf(format!(
                "Highest Supported Data Rate (data[13..15]): {rate} Mbps (raw 0x{rate_raw:04x})"
            )),
            13,
            2,
            0,
            15,
        ));
        if let Some(&tx) = data.get(15) {
            set_children.push(node_at(
                15,
                1,
                format!("Tx MCS Parameters (data[15]): 0x{tx:02x}"),
                Some(format!("{tx:02x}")),
                vec![
                    mask_leaf(15, 0, 0, format!(
                        "{} - Tx MCS Set Defined: {}",
                        mask(tx, 0),
                        if tx & 0x01 != 0 { "Yes" } else { "No" }
                    )),
                    mask_leaf(15, 1, 1, format!(
                        "{} - Tx Rx MCS Set Not Equal: {}",
                        mask(tx, 1),
                        if tx & 0x02 != 0 { "Yes" } else { "No" }
                    )),
                    mask_leaf(15, 2, 3, format!(
                        "{} - Tx Maximum Number Of Spatial Streams Supported: {}",
                        mask_range(tx, 2, 3),
                        ((tx >> 2) & 0x03) + 1
                    )),
                    mask_leaf(15, 4, 4, format!(
                        "{} - Tx Unequal Modulation Supported: {}",
                        mask(tx, 4),
                        if tx & 0x10 != 0 { "Yes" } else { "No" }
                    )),
                    mask_leaf(15, 5, 7, format!(
                        "{} - Reserved: {}",
                        mask_range(tx, 5, 7),
                        (tx >> 5) & 0x07
                    )),
                ],
            ));
        }
        set_children.push(hexleaf(16, "Reserved (data[16..19])", &data[16..19]));
        out.push(branch_at(
            3,
            format!("Supported MCS Set (data[3..19]): 0x{}", hex(mcs_set)),
            mcs_set,
            set_children,
        ));
    }
    if let Some(ext) = le16(data, 19) {
        let hi = (ext >> 8) as u8;
        out.push(node_at(
            19,
            2,
            format!("HT Extended Capabilities: 0x{ext:04x}"),
            Some(format!("{ext:04x}")),
            vec![
                mask_leaf(20, 0, 1, format!(
                    "{} - MCS Feedback Capability: {}",
                    mask_range(hi, 0, 1),
                    match (ext >> 8) & 0x03 {
                        0 => "STA does not provide MCS feedback",
                        1 => "Reserved",
                        2 => "Unsolicited MCS feedback only",
                        _ => "Responds to MRQ and provides unsolicited feedback",
                    }
                )),
                supported(20, hi, 2, "HT Variant HT Control Field"),
                supported(20, hi, 3, "Reverse Direction Responder"),
                mask_leaf(20, 4, 7, format!(
                    "{} - Reserved: 0x{:02x}",
                    mask_range(hi, 4, 7),
                    (ext >> 12) & 0x0f
                )),
            ],
        ));
    }
    if let Some(txbf) = le32(data, 21) {
        let feedback = |v: u32| match v & 0x03 {
            0 => "No (not supported)",
            1 => "Delayed",
            2 => "Immediate",
            _ => "Delayed + Immediate",
        };
        let n_plus_one = |v: u32| (v & 0x03) + 1;
        let b0 = (txbf & 0xff) as u8;
        let b1 = ((txbf >> 8) & 0xff) as u8;
        let b2 = ((txbf >> 16) & 0xff) as u8;
        let b3 = ((txbf >> 24) & 0xff) as u8;
        out.push(node_at(
            21,
            4,
            format!("Transmit Beamforming Capability (data[21..25]): 0x{txbf:08x}"),
            Some(format!("{txbf:08x}")),
            vec![
                supported(21, b0, 0, "Implicit Transmit Beamforming Receiving"),
                supported(21, b0, 1, "Receive Staggered Sounding"),
                supported(21, b0, 2, "Transmit Staggered Sounding"),
                supported(21, b0, 3, "Receive NDP Capable"),
                supported(21, b0, 4, "Transmit NDP Capable"),
                supported(21, b0, 5, "Implicit Transmit Beamforming"),
                mask_leaf(21, 6, 7, format!(
                    "{} - Calibration: {}",
                    mask_range(b0, 6, 7),
                    match (txbf >> 6) & 0x03 {
                        0 => "Not supported",
                        1 => "Can respond to a calibration request, cannot initiate",
                        2 => "Reserved",
                        _ => "Can both initiate and respond",
                    }
                )),
                supported(22, b1, 0, "Explicit CSI Transmit Beamforming Capable"),
                supported(22, b1, 1, "Explicit Noncompressed Steering Capable"),
                supported(22, b1, 2, "Explicit Compressed Steering Capable"),
                mask_leaf(22, 3, 4, format!(
                    "{} - Explicit Transmit Beamforming CSI Feedback: {}",
                    mask_range(b1, 3, 4),
                    feedback(txbf >> 11)
                )),
                mask_leaf(22, 5, 6, format!(
                    "{} - Explicit Noncompressed Beamforming Feedback: {}",
                    mask_range(b1, 5, 6),
                    feedback(txbf >> 13)
                )),
                ranged_bits(
                    leaf(format!(
                        "bits 15..16 - Explicit Compressed Beamforming Feedback Capable: {}",
                        feedback(txbf >> 15)
                    )),
                    22,
                    2,
                    7,
                    8,
                ),
                mask_leaf(23, 1, 2, format!(
                    "{} - Minimal Grouping: {}",
                    mask_range(b2, 1, 2),
                    match (txbf >> 17) & 0x03 {
                        0 => "1",
                        1 => "1, 2",
                        2 => "1, 4",
                        _ => "1, 2, 4",
                    }
                )),
                mask_leaf(23, 3, 4, format!(
                    "{} - CSI Number of Beamformer Antennas Supported: {} (val + 1)",
                    mask_range(b2, 3, 4),
                    n_plus_one(txbf >> 19)
                )),
                mask_leaf(23, 5, 6, format!(
                    "{} - Noncompressed Steering Number of Beamformer Antennas Supported: {} (val + 1)",
                    mask_range(b2, 5, 6),
                    n_plus_one(txbf >> 21)
                )),
                ranged_bits(
                    leaf(format!(
                        "bits 23..24 - Compressed Steering Number of Beamformer Antennas Supported: {} (val + 1)",
                        n_plus_one(txbf >> 23)
                    )),
                    23,
                    2,
                    7,
                    8,
                ),
                mask_leaf(24, 1, 2, format!(
                    "{} - CSI Max Number of Rows Beamformer Supported: {} (val + 1)",
                    mask_range(b3, 1, 2),
                    n_plus_one(txbf >> 25)
                )),
                mask_leaf(24, 3, 4, format!(
                    "{} - Channel Estimation Capability: {} (val + 1)",
                    mask_range(b3, 3, 4),
                    n_plus_one(txbf >> 27)
                )),
                mask_leaf(24, 5, 7, format!(
                    "{} - Reserved: 0x{:x}",
                    mask_range(b3, 5, 7),
                    (txbf >> 29) & 0x07
                )),
            ],
        ));
    }
    if let Some(&asel) = data.get(25) {
        out.push(node_at(
            25,
            1,
            format!("ASEL Capability (data[25]): 0x{asel:02x}"),
            Some(format!("{asel:02x}")),
            vec![
                supported(25, asel, 0, "Antenna Selection Capable"),
                supported(25, asel, 1, "Explicit CSI Feedback Based Tx ASEL"),
                supported(25, asel, 2, "Antenna Indices Feedback Based Tx ASEL"),
                supported(25, asel, 3, "Explicit CSI Feedback"),
                supported(25, asel, 4, "Antenna Indices Feedback"),
                supported(25, asel, 5, "Rx ASEL"),
                supported(25, asel, 6, "Tx Sounding PPDUs"),
                mask_leaf(25, 7, 7, format!("{} - Reserved: {}", mask(asel, 7), (asel >> 7) & 1)),
            ],
        ));
    }
    if data.len() > 26 {
        out.push(hexleaf(26, "Trailing bytes", &data[26..]));
    }
    out
}

fn basic_mcs_nodes(basic: &[u8]) -> Vec<IeTreeNode> {
    let mut children = Vec::new();
    for (byte_idx, &byte) in basic.iter().enumerate() {
        for bit in 0..8u8 {
            let idx = byte_idx * 8 + bit as usize;
            if idx > 76 {
                break;
            }
            if byte & (1 << bit) != 0 {
                children.push(ranged_bits(
                    leaf(format!("Basic MCS {idx}: Supported")),
                    byte_idx,
                    1,
                    bit,
                    bit,
                ));
            }
        }
    }
    children
}

fn ht_op_node(data: &[u8]) -> Vec<IeTreeNode> {
    let mut out = Vec::new();
    let Some(&primary) = data.first() else {
        return out;
    };
    out.push(leaf_at(0, 1, format!("Primary Channel: {primary}")));
    let Some(&info1) = data.get(1) else {
        return out;
    };
    let info1_children = || {
        vec![
            mask_leaf(1, 0, 1, format!(
                "{} - Secondary Channel Offset: {}",
                mask_range(info1, 0, 1),
                match info1 & 0x03 {
                    0 => "0 (No secondary channel)",
                    1 => "1 (Above primary)",
                    3 => "3 (Below primary)",
                    _ => "Reserved",
                }
            )),
            bit_node(1, info1, 2, "STA Channel Width", "Any (20, 40, 80, 160 MHz)", "20 MHz only"),
            allowed(1, info1, 3, "RIFS Mode"),
            mask_leaf(1, 4, 7, format!("{} - Reserved: {}", mask_range(info1, 4, 7), (info1 >> 4) & 0x0f)),
        ]
    };

    if data.len() >= 22 {
        // IEEE 802.11: 5-byte HT Operation Information (subset 1 + two LE u16)
        // followed by the 16-byte Basic HT-MCS Set at offset 6.
        let info2 = le16(data, 2).unwrap_or(0);
        let info3 = le16(data, 4).unwrap_or(0);
        let i2lo = (info2 & 0xff) as u8;
        let i2hi = (info2 >> 8) as u8;
        let i3lo = (info3 & 0xff) as u8;
        let i3hi = (info3 >> 8) as u8;
        let mut children = info1_children();
        children.extend([
            mask_leaf(2, 0, 1, format!(
                "{} - HT Protection: {}",
                mask_range(i2lo, 0, 1),
                match info2 & 0x03 {
                    0 => "No protection",
                    1 => "Non-member protection",
                    2 => "20 MHz protection",
                    _ => "Non-HT mixed mode",
                }
            )),
            enabled(2, i2lo, 2, "Non-Greenfield STAs Present"),
            mask_leaf(2, 3, 3, format!(
                "{} - Reserved: {}",
                mask_range(i2lo, 3, 3),
                (info2 >> 3) & 1
            )),
            enabled(2, i2lo, 4, "OBSS Non-HT STAs Present"),
            ranged_bits(
                leaf(format!(
                    "bits 13..20 - Channel Center Frequency Segment 2: {}",
                    (info2 >> 5) & 0xff
                )),
                3,
                2,
                5,
                12,
            ),
            mask_leaf(3, 5, 7, format!(
                "{} - Reserved",
                mask_range(i2hi, 5, 7)
            )),
            mask_leaf(4, 0, 5, format!(
                "{} - Reserved",
                mask_range(i3lo, 0, 5)
            )),
            enabled(4, i3lo, 6, "Dual Beacon"),
            yesno(4, i3lo, 7, "Dual Clear To Send (CTS) Protection"),
            yesno(5, i3hi, 0, "STBC Beacon"),
            mask_leaf(5, 1, 7, format!("{} - Reserved", mask_range(i3hi, 1, 7))),
        ]);
        out.push(branch_at(
            1,
            format!("HT Operation Information: 0x{}", hex(&data[1..6])),
            &data[1..6],
            children,
        ));
        let basic = &data[6..22];
        out.push(branch_at(
            6,
            format!("Basic HT-MCS Set: 0x{}", hex(basic)),
            basic,
            shifted(basic_mcs_nodes(basic), 6),
        ));
    } else {
        // Compact/truncated IE: only the first HT Operation Information byte
        // and, when present, the compact 16-byte Basic HT-MCS Set at data[2..18].
        out.push(node_at(
            1,
            1,
            format!("HT Operation Information: 0x{info1:02x}"),
            Some(format!("{info1:02x}")),
            info1_children(),
        ));
        if data.len() >= 18 {
            let basic = &data[2..18];
            out.push(branch_at(
                2,
                format!("Basic HT-MCS Set: 0x{}", hex(basic)),
                basic,
                shifted(basic_mcs_nodes(basic), 2),
            ));
            if data.len() > 18 {
                out.push(hexleaf(18, "Trailing bytes", &data[18..]));
            }
        } else if data.len() > 2 {
            out.push(hexleaf(2, "HT Operation Information (truncated)", &data[2..]));
        }
    }
    out
}

// ---------------------------------------------------------------------------
// RSN (48)
// ---------------------------------------------------------------------------

fn rsn_node(data: &[u8]) -> Vec<IeTreeNode> {
    let mut out = Vec::new();
    let Some(version) = le16(data, 0) else {
        return out;
    };
    out.push(ranged_bits(leaf(format!("Version: {version}")), 0, 2, 0, 15));
    if data.len() < 6 {
        return out;
    }
    let group_oui = [data[2], data[3], data[4]];
    let group_type = data[5];
    let group_name = crate::parse::cipher_name_pub(group_oui, group_type);
    out.push(branch_at(
        2,
        format!(
            "Group Cipher Suite: {}-{}-{}:{} ({group_name})",
            group_oui[0], group_oui[1], group_oui[2], group_type
        ),
        &data[2..6],
        Vec::new(),
    ));
    let Some(pairwise_count) = le16(data, 6) else {
        return out;
    };
    out.push(ranged_bits(
        leaf(format!("Pairwise Cipher Suite Count: {pairwise_count}")),
        6,
        2,
        0,
        15,
    ));
    let mut pos = 8usize;
    let pair_list_start = pos;
    let mut pair_children = Vec::new();
    for _ in 0..(pairwise_count as usize).min(64) {
        if pos + 4 > data.len() {
            break;
        }
        let s = &data[pos..pos + 4];
        let oui = [s[0], s[1], s[2]];
        let name = crate::parse::cipher_name_pub(oui, s[3]);
        pair_children.push(hexleaf(
            pos,
            format!("Pairwise Cipher Suite: {}-{}-{}:{} ({name})", oui[0], oui[1], oui[2], s[3]),
            s,
        ));
        pos += 4;
    }
    out.push(branch_span(
        pair_list_start,
        pos - pair_list_start,
        "Pairwise Cipher Suite List",
        None,
        pair_children,
    ));
    let Some(akm_count) = le16(data, pos) else {
        return out;
    };
    let akm_count_pos = pos;
    out.push(ranged_bits(
        leaf(format!("AKM Suite Count: {akm_count}")),
        akm_count_pos,
        2,
        0,
        15,
    ));
    pos += 2;
    let akm_list_start = pos;
    let mut akm_children = Vec::new();
    for _ in 0..(akm_count as usize).min(64) {
        if pos + 4 > data.len() {
            break;
        }
        let s = &data[pos..pos + 4];
        let oui = [s[0], s[1], s[2]];
        let name = crate::parse::akm_name_pub(oui, s[3]);
        akm_children.push(hexleaf(
            pos,
            format!("AKM Suite: {}-{}-{}:{} ({name})", oui[0], oui[1], oui[2], s[3]),
            s,
        ));
        pos += 4;
    }
    out.push(branch_span(
        akm_list_start,
        pos - akm_list_start,
        "AKM Suite List",
        None,
        akm_children,
    ));
    // RSN Capabilities follow the AKM suite list and are optional: per IEEE
    // 802.11 they occupy the last 2 bytes of the fixed part (data.len() >= 20).
    if data.len() >= 20 && pos + 2 <= data.len() {
        let caps_off = pos;
        let caps = le16(data, caps_off).unwrap_or(0);
        let lo = (caps & 0xff) as u8;
        let hi = (caps >> 8) as u8;
        out.push(node_at(
            caps_off,
            2,
            format!("RSN Capabilities: 0x{caps:04x}"),
            Some(format!("{caps:04x}")),
            vec![
                mask_leaf(caps_off, 0, 0, format!("{} - Pre-Authentication: {}", mask(lo, 0), if lo & 1 != 0 { "Enabled" } else { "Disabled" })),
                mask_leaf(caps_off, 1, 1, format!("{} - No Pairwise: {}", mask(lo, 1), if lo & 2 != 0 { "Enabled" } else { "Disabled" })),
                mask_leaf(caps_off, 2, 3, format!("{} - PTKSA Replay Counter: {}", mask_range(lo, 2, 3), (caps >> 2) & 0x03)),
                mask_leaf(caps_off, 4, 5, format!("{} - GTKSA Replay Counter: {}", mask_range(lo, 4, 5), (caps >> 4) & 0x03)),
                mask_leaf(caps_off, 6, 6, format!(
                    "{} - Management Frame Protection Required: {}",
                    mask(lo, 6),
                    if caps & 0x0040 != 0 { 1 } else { 0 }
                )),
                mask_leaf(caps_off, 7, 7, format!(
                    "{} - Management Frame Protection Capable: {}",
                    mask(lo, 7),
                    if caps & 0x0080 != 0 { 1 } else { 0 }
                )),
                mask_leaf(caps_off + 1, 0, 0, format!("{} - Joint Multi-Band RSNA Policy: {}", mask(hi, 0), if hi & 0x01 != 0 { "Enabled" } else { "Disabled" })),
                mask_leaf(caps_off + 1, 1, 1, format!("{} - PeerKey: {}", mask(hi, 1), if hi & 0x02 != 0 { "Enabled" } else { "Disabled" })),
                mask_leaf(caps_off + 1, 2, 2, format!("{} - Extended Key ID: {}", mask(hi, 2), if hi & 0x04 != 0 { "Enabled" } else { "Disabled" })),
                mask_leaf(caps_off + 1, 3, 7, format!("{} - Reserved: 0x{:x}", mask_range(hi, 3, 7), (caps >> 11) & 0x1f)),
            ],
        ));
        pos += 2;
        // Optional PMKID Count (u16 LE) + PMKID list (16 octets each) and the
        // Group Management Cipher Suite (4 octets) if present.
        if pos + 2 <= data.len() {
            let pmkid_count = le16(data, pos).unwrap_or(0);
            out.push(ranged_bits(
                leaf(format!("PMKID Count: {pmkid_count}")),
                pos,
                2,
                0,
                15,
            ));
            pos += 2;
            for i in 0..(pmkid_count as usize).min(64) {
                if pos + 16 > data.len() {
                    break;
                }
                out.push(hexleaf(pos, format!("PMKID {}", i + 1), &data[pos..pos + 16]));
                pos += 16;
            }
        }
        if pos + 4 <= data.len() {
            let s = &data[pos..pos + 4];
            let oui = [s[0], s[1], s[2]];
            let name = crate::parse::cipher_name_pub(oui, s[3]);
            out.push(hexleaf(
                pos,
                format!(
                    "Group Management Cipher Suite: {}-{}-{}:{} ({name})",
                    oui[0], oui[1], oui[2], s[3]
                ),
                s,
            ));
            pos += 4;
        }
    }
    if pos < data.len() {
        out.push(hexleaf(pos, "Trailing bytes", &data[pos..]));
    }
    out
}

// ---------------------------------------------------------------------------
// RM Enabled Capabilities (70), OBSS (74), Extended Capabilities (127)
// ---------------------------------------------------------------------------

fn rm_bit_name(bit: usize) -> Option<&'static str> {
    Some(match bit {
        0 => "Link Measurement",
        1 => "Neighbor Report",
        2 => "Parallel Measurements",
        3 => "Repeating Measurements",
        4 => "Passive Beacon Measurement",
        5 => "Active Beacon Measurement",
        6 => "Beacon Table Measurement",
        7 => "Beacon Measurement Reporting Conditions",
        8 => "Frame Measurement",
        9 => "Channel Load Measurement",
        10 => "Noise Histogram Measurement",
        11 => "Statistic Measurement",
        12 => "LCI Measurement",
        13 => "LCI Azimuth",
        14 => "Transmit Stream / Category Measurement",
        15 => "Triggered TX Power Report",
        16 => "AP Channel Report",
        17 => "RM MIB",
        18 => "Diagnostic Request / Report",
        19 => "Multicast Diagnostic",
        20 => "Event Request / Report",
        21 => "Location Indication",
        _ => return None,
    })
}

fn octet_nodes(prefix: &str, data: &[u8], base_bit: usize, known: fn(usize) -> Option<&'static str>) -> Vec<IeTreeNode> {
    let mut out = Vec::new();
    for (octet_idx, &byte) in data.iter().enumerate() {
        let mut bits = Vec::new();
        for bit in 0..8u8 {
            if byte & (1 << bit) == 0 {
                continue;
            }
            let global = base_bit + octet_idx * 8 + bit as usize;
            let name = known(global).map(|s| s.to_string()).unwrap_or_else(|| format!("Bit {global}"));
            bits.push(enabled(octet_idx, byte, bit, &name));
        }
        if bits.is_empty() {
            bits.push(leaf_at(octet_idx, 1, "All bits 0"));
        }
        out.push(branch_at(
            octet_idx,
            format!("{prefix} {}: 0x{byte:02x}", octet_idx + 1),
            &data[octet_idx..octet_idx + 1],
            bits,
        ));
    }
    out
}

fn rm_cap_node(data: &[u8]) -> Vec<IeTreeNode> {
    octet_nodes("Octet", data, 0, rm_bit_name)
}

fn obss_node(data: &[u8]) -> Vec<IeTreeNode> {
    // IEEE 802.11 OBSS Scan Parameters: exactly 7 little-endian u16 fields (14 octets).
    let mut out = Vec::new();
    let mut pos = 0usize;
    let fields: [(&str, &str); 5] = [
        ("OBSS Scan Passive Dwell", "TU"),
        ("OBSS Scan Active Dwell", "TU"),
        ("BSS Channel Width Trigger Scan Interval", "s"),
        ("OBSS Scan Passive Total Per Channel", "TU"),
        ("OBSS Scan Active Total Per Channel", "TU"),
    ];
    for (name, unit) in fields {
        if let Some(v) = le16(data, pos) {
            out.push(ranged_bits(leaf(format!("{name}: {v} {unit}")), pos, 2, 0, 15));
            pos += 2;
        }
    }
    if let Some(v) = le16(data, pos) {
        out.push(ranged_bits(
            leaf(format!("BSS Width Channel Transition Delay Factor: {v}")),
            pos,
            2,
            0,
            15,
        ));
        pos += 2;
    }
    if let Some(v) = le16(data, pos) {
        out.push(ranged_bits(
            leaf(format!(
                "OBSS Scan Activity Threshold: {} ({}%)",
                v,
                v as f32 / 100.0
            )),
            pos,
            2,
            0,
            15,
        ));
        pos += 2;
    }
    if pos == 0 && !data.is_empty() {
        out.push(hexleaf(0, "Data", data));
    } else if pos < data.len() {
        out.push(hexleaf(pos, "Trailing bytes", &data[pos..]));
    }
    out
}

fn ext_cap_bit_name(bit: usize) -> Option<&'static str> {
    Some(match bit {
        0 => "20/40 BSS Coexistence Management Support",
        1 => "General Link (GLK)",
        2 => "Extended Channel Switching",
        3 => "GLK-GCR",
        4 => "PSMP Capability",
        5 => "Reserved",
        6 => "S-PSMP Support",
        7 => "Event",
        8 => "Diagnostics",
        9 => "Multicast Diagnostics",
        10 => "Location Tracking",
        11 => "FMS",
        12 => "Proxy ARP Service",
        13 => "Colocated Interference Reporting",
        14 => "Civic Location",
        15 => "Geospatial Location",
        16 => "TFS",
        17 => "WNM Sleep Mode",
        18 => "TIM Broadcast",
        19 => "BSS Transition (802.11v)",
        20 => "QoS Traffic Capability",
        21 => "AC Station Count",
        22 => "Multiple BSSID",
        23 => "Timing Measurement",
        24 => "Channel Usage",
        25 => "SSID List",
        26 => "DMS",
        27 => "UTC TSF Offset",
        28 => "TPU Buffer STA Support",
        29 => "TDLS Peer PSM Support",
        30 => "TDLS Channel Switching",
        31 => "Interworking (802.11u)",
        32 => "QoS Map",
        33 => "EBR",
        34 => "SSPN Interface",
        35 => "Reserved",
        36 => "MSGCF Capability",
        37 => "TDLS Support",
        38 => "TDLS Prohibited",
        39 => "TDLS Channel Switching Prohibited",
        40 => "Reject Unadmitted Frame",
        41..=43 => "Reserved",
        44 => "Identifier Location",
        45 => "U-APSD Coexistence",
        46 => "WNM Notification",
        47 => "QAB Capability",
        48 => "UTF-8 SSID",
        49 => "QMF Activated",
        50 => "QMF Reconfiguration Activated",
        51 => "Robust AV Streaming",
        52 => "Advanced GCR",
        53 => "Mesh GCR",
        54 => "SCS",
        55 => "QLoad Report",
        56 => "Alternate EDCA",
        57 => "Unprotected TXOP Negotiation",
        58 => "Protected TXOP Negotiation",
        59 => "Reserved",
        60 => "Protected QLoad Report",
        61 => "TDLS Wider Bandwidth",
        62 => "Operating Mode Notification",
        63 => "Max Number Of MSDUs In A-MSDU",
        64 => "Reserved",
        65 => "Channel Schedule Management",
        66 => "Geodatabase Inband Enabling Signal",
        67 => "Network Channel Control",
        68 => "White Space Map",
        69 => "Channel Availability Query",
        70 => "Fine Timing Measurement Responder",
        71 => "Fine Timing Measurement Initiator",
        72 => "FILS Capability",
        73 => "Extended Spectrum Management Capable",
        74 => "Future Channel Guidance",
        75 => "Preassociation Discovery (PAD)",
        76 => "Reserved",
        77 => "TWT Requester Support",
        78 => "TWT Responder Support",
        79 => "OBSS Narrow Bandwidth RU in OFDMA Tolerance Support",
        80 => "Complete List of NonTxBSSID Profiles",
        81 => "SAE Password Identifiers In Use",
        82 => "SAE Passwords Used Exclusively",
        83 => "Enhanced Multi-BSSID Advertisement Support",
        84 => "Beacon Protection Enabled",
        85 => "Mirrored SCS",
        86 => "OCT",
        87 => "Local MAC Address Policy",
        88 => "SAE-PK Passwords Used Exclusively",
        89 => "TWT Parameters Range Support",
        90 => "non-TB Ranging Responder",
        91 => "TB Ranging Responder",
        92 => "TB Ranging Responder Measurement Support",
        93 => "TB Ranging Initiator Measurement Support",
        94 => "AOA Measurement Available",
        95 => "Phase Shift Feedback Support",
        96 => "DMG/location supporting APs in the area",
        97 => "I2R LMR Feedback Policy",
        98 => "EBCS Support",
        99 => "EBCS Relaying Support",
        100 => "Peer-to-peer TWT Support",
        101 => "Multiple BSSID Role Switch Support",
        102 => "Known STA Identification Enabled",
        103 => "Reserved",
        104 => "Capability Notification Support",
        105 => "GAS Query Request Fragmentation",
        _ => return None,
    })
}

fn ext_cap_node(data: &[u8]) -> Vec<IeTreeNode> {
    octet_nodes("Octet", data, 0, ext_cap_bit_name)
}

// ---------------------------------------------------------------------------
// VHT (191, 192)
// ---------------------------------------------------------------------------

fn vht_cap_node(data: &[u8]) -> Vec<IeTreeNode> {
    let mut out = Vec::new();
    let Some(info) = le32(data, 0) else {
        return out;
    };
    let b0 = (info & 0xff) as u8;
    let b1 = ((info >> 8) & 0xff) as u8;
    let b2 = ((info >> 16) & 0xff) as u8;
    let b3 = ((info >> 24) & 0xff) as u8;
    let ampdu_exp = (info >> 23) & 0x07;
    let ampdu_max = (1u32 << (13 + ampdu_exp)) - 1;
    let bits = vec![
        mask_leaf(0, 0, 1, format!(
            "{} - Maximum MPDU Length: {}",
            mask_range(b0, 0, 1),
            match info & 0x03 {
                0 => "3 895 bytes",
                1 => "7 991 bytes",
                2 => "11 454 bytes",
                _ => "Reserved",
            }
        )),
        mask_leaf(0, 2, 3, format!(
            "{} - Supported Channel Width Set: {}",
            mask_range(b0, 2, 3),
            match (info >> 2) & 0x03 {
                0 => "0 — Neither 160 MHz nor 80+80 MHz",
                1 => "1 — 160 MHz",
                2 => "2 — 160 MHz and 80+80 MHz",
                _ => "3 — Reserved",
            }
        )),
        supported(0, b0, 4, "Rx LDPC"),
        supported(0, b0, 5, "Short GI for 80 MHz"),
        supported(0, b0, 6, "Short GI for 160 MHz / 80+80 MHz"),
        supported(0, b0, 7, "Tx STBC"),
        mask_leaf(1, 0, 2, format!(
            "{} - Rx STBC: {}",
            mask_range(b1, 0, 2),
            match (info >> 8) & 0x07 {
                0 => "None",
                1 => "1 spatial stream",
                2 => "1 to 2 spatial streams",
                3 => "1 to 3 spatial streams",
                4 => "1 to 4 spatial streams",
                _ => "Reserved",
            }
        )),
        supported(1, b1, 3, "SU Beamformer Capable"),
        supported(1, b1, 4, "SU Beamformee Capable"),
        mask_leaf(1, 5, 7, format!(
            "{} - Beamformee STS Capability: {}",
            mask_range(b1, 5, 7),
            ((info >> 13) & 0x07) + 1
        )),
        mask_leaf(2, 0, 2, format!(
            "{} - Number of Sounding Dimensions: {}",
            mask_range(b2, 0, 2),
            ((info >> 16) & 0x07) + 1
        )),
        supported(2, b2, 3, "MU Beamformer Capable"),
        supported(2, b2, 4, "MU Beamformee Capable"),
        supported(2, b2, 5, "TXOP PS"),
        supported(2, b2, 6, "+HTC-VHT Capable"),
        ranged_bits(
            leaf(format!(
                "bits 23..25 - Max A-MPDU Length Exponent: {} → {} octets",
                ampdu_exp, ampdu_max
            )),
            2,
            2,
            7,
            9,
        ),
        mask_leaf(3, 2, 3, format!(
            "{} - VHT Link Adaptation: {}",
            mask_range(b3, 2, 3),
            match (info >> 26) & 0x03 {
                0 => "No feedback",
                1 => "Reserved",
                2 => "Unsolicited feedback only",
                _ => "Both (can provide unsolicited feedback and respond to VHT MRQ)",
            }
        )),
        supported(3, b3, 4, "Rx Antenna Pattern Consistency"),
        supported(3, b3, 5, "Tx Antenna Pattern Consistency"),
        mask_leaf(3, 6, 7, format!(
            "{} - Extended NSS BW Support: {}",
            mask_range(b3, 6, 7),
            (info >> 30) & 0x03
        )),
    ];
    out.push(branch_at(
        0,
        format!("VHT Capabilities Info: 0x{info:08x}"),
        &data[0..4],
        bits,
    ));
    if let Some(rx) = le16(data, 4) {
        out.push(branch_at(
            4,
            format!("Rx MCS Map: 0x{rx:04x}"),
            &data[4..6],
            shifted(mcs_map_nodes(rx), 4),
        ));
    }
    if let Some(raw) = le16(data, 6) {
        let rate = raw & 0x1fff;
        let max_nsts = (raw >> 13) & 0x07;
        out.push(node_at(
            6,
            2,
            format!("Rx Highest Supported Long GI Data Rate: {rate} Mbps (raw 0x{raw:04x})"),
            Some(format!("{raw:04x}")),
            vec![
                ranged_bits(
                    leaf(format!(
                        "bits 0..12 - 13-bit data rate: 0x{rate:04x} = {rate} Mbps{}",
                        if rate == 0 { " (subfield not in use)" } else { "" }
                    )),
                    6,
                    2,
                    0,
                    12,
                ),
                ranged_bits(
                    leaf(format!("bits 13..15 - Max NSTS Total: {max_nsts}")),
                    6,
                    2,
                    13,
                    15,
                ),
            ],
        ));
    }
    if let Some(tx) = le16(data, 8) {
        out.push(branch_at(
            8,
            format!("Tx MCS Map: 0x{tx:04x}"),
            &data[8..10],
            shifted(mcs_map_nodes(tx), 8),
        ));
    }
    if let Some(raw) = le16(data, 10) {
        let rate = raw & 0x1fff;
        let ext_nss = (raw >> 13) & 1;
        out.push(node_at(
            10,
            2,
            format!("Tx Highest Supported Long GI Data Rate: {rate} Mbps (raw 0x{raw:04x})"),
            Some(format!("{raw:04x}")),
            vec![
                ranged_bits(
                    leaf(format!(
                        "bits 0..12 - 13-bit data rate: 0x{rate:04x} = {rate} Mbps{}",
                        if rate == 0 { " (subfield not in use)" } else { "" }
                    )),
                    10,
                    2,
                    0,
                    12,
                ),
                mask_leaf(11, 5, 5, format!(
                    "{} - Extended NSS BW Capable: {}",
                    mask_range(data[11], 5, 5),
                    if ext_nss != 0 { "Yes" } else { "No" }
                )),
                ranged_bits(
                    leaf(format!(
                        "bits 14..15 - Reserved: {}",
                        (raw >> 14) & 0x03
                    )),
                    11,
                    1,
                    6,
                    7,
                ),
            ],
        ));
    }
    out
}

/// VHT-style 2-bit-per-NSS MCS map: 0 = MCS 0-7, 1 = MCS 0-8, 2 = MCS 0-9, 3 = not supported.
fn mcs_map_nodes(map: u16) -> Vec<IeTreeNode> {
    let mut out = Vec::new();
    for nss in 0..8u8 {
        let v = (map >> (2 * nss)) & 3;
        let text = match v {
            0 => format!("NSS {}: MCS 0-7", nss + 1),
            1 => format!("NSS {}: MCS 0-8", nss + 1),
            2 => format!("NSS {}: MCS 0-9", nss + 1),
            _ => format!("NSS {}: Not supported", nss + 1),
        };
        let bit_pos = 2 * nss as usize;
        let byte_off = bit_pos / 8;
        let lo = (bit_pos % 8) as u8;
        out.push(ranged_bits(leaf(text), byte_off, 1, lo, lo + 1));
    }
    out
}

fn vht_op_node(data: &[u8]) -> Vec<IeTreeNode> {
    let mut out = Vec::new();
    if let Some(&w) = data.first() {
        let label = match w {
            0 => "0 (20 or 40 MHz)",
            1 => "1 (80 MHz)",
            2 => "2 (160 MHz)",
            3 => "3 (80+80 MHz)",
            _ => "Reserved",
        };
        out.push(leaf_at(0, 1, format!("Channel Width: {label}")));
    }
    if let Some(&c0) = data.get(1) {
        out.push(leaf_at(1, 1, format!("Channel Center Frequency Segment 0: {c0}")));
    }
    if let Some(&c1) = data.get(2) {
        out.push(leaf_at(2, 1, format!("Channel Center Frequency Segment 1: {c1}")));
    }
    if let Some(basic) = le16(data, 3) {
        out.push(branch_at(
            3,
            format!("Basic VHT-MCS and NSS Set: 0x{basic:04x}"),
            &data[3..5],
            shifted(mcs_map_nodes(basic), 3),
        ));
    }
    out
}

fn vht_tpe_node(data: &[u8]) -> Vec<IeTreeNode> {
    let mut out = Vec::new();
    let Some(&hdr) = data.first() else {
        return out;
    };
    let count = hdr & 0x07;
    let unit = (hdr >> 3) & 0x07;
    let category = (hdr >> 6) & 0x03;
    out.push(branch_at(
        0,
        format!("Transmit Power Envelope Info: 0x{hdr:02x}"),
        &data[..1],
        vec![
            mask_leaf(0, 0, 2, format!(
                "{} - Local Maximum Transmit Power Count: {count} ({})",
                mask_range(hdr, 0, 2),
                match count {
                    0 => "20 MHz",
                    1 => "20/40 MHz",
                    2 => "20/40/80 MHz",
                    _ => "20/40/80/160 MHz",
                }
            )),
            mask_leaf(0, 3, 5, format!(
                "{} - Maximum Transmit Power Unit Interpretation: {unit} ({})",
                mask_range(hdr, 3, 5),
                match unit {
                    0 => "EIRP",
                    1 => "EIRP PSD",
                    _ => "Reserved",
                }
            )),
            mask_leaf(0, 6, 7, format!(
                "{} - Max Tx Power Category: {category}",
                mask_range(hdr, 6, 7)
            )),
        ],
    ));
    let bands = ["20 MHz", "40 MHz", "80 MHz", "160 MHz / 80+80 MHz", "320 MHz"];
    let values = count as usize + 1;
    let mut pos = 1usize;
    if unit <= 1 {
        let unit_str = if unit == 1 { "dBm/MHz" } else { "dBm" };
        for (i, band) in bands.iter().enumerate().take(values) {
            let Some(&byte) = data.get(pos) else {
                break;
            };
            let signed = byte as i8;
            let text = if unit == 1 && signed == -128 {
                "channel cannot be used for transmission".to_string()
            } else if unit == 1 && signed == 127 {
                "maximum PSD for the channel is not specified".to_string()
            } else {
                let dbm = signed as f32 / 2.0;
                format!("{dbm:.1} {unit_str} (raw {signed})")
            };
            out.push(leaf_at(
                pos,
                1,
                format!(
                    "Local Maximum Transmit Power Constraint {band} [#{}]: {text}",
                    i + 1
                ),
            ));
            pos += 1;
        }
    }
    if pos < data.len() {
        out.push(hexleaf(pos, "Trailing bytes", &data[pos..]));
    }
    out
}

// ---------------------------------------------------------------------------
// Extension IEs (255): HE (35/36), 6 GHz (59), EHT (106/107/108/109)
// ---------------------------------------------------------------------------

/// HE-MCS map: 8 fields of 2 bits, one per spatial stream (SS1..SS8).
/// 0 = HE-MCS 0-7, 1 = HE-MCS 0-9, 2 = HE-MCS 0-11, 3 = not supported.
fn he_mcs_nodes(prefix: &str, map: u16) -> Vec<IeTreeNode> {
    let mut out = Vec::new();
    for nss in 0..8u8 {
        let v = (map >> (2 * nss)) & 3;
        let text = match v {
            0 => format!("{prefix} NSS {}: HE-MCS 0-7", nss + 1),
            1 => format!("{prefix} NSS {}: HE-MCS 0-9", nss + 1),
            2 => format!("{prefix} NSS {}: HE-MCS 0-11", nss + 1),
            _ => format!("{prefix} NSS {}: Not supported", nss + 1),
        };
        let bit_pos = 2 * nss as usize;
        let byte_off = bit_pos / 8;
        let lo = (bit_pos % 8) as u8;
        out.push(ranged_bits(leaf(text), byte_off, 1, lo, lo + 1));
    }
    out
}

fn push_bit_yn(out: &mut Vec<IeTreeNode>, data: &[u8], bit_off: usize, name: &str) {
    let v = bits_le(data, bit_off, 1);
    out.push(le_field(
        data,
        bit_off,
        1,
        name,
        if v != 0 { "Supported" } else { "Not Supported" },
    ));
}

fn he_mac_nodes(mac: &[u8]) -> Vec<IeTreeNode> {
    let mut out = Vec::new();
    push_bit_yn(&mut out, mac, 0, "+HTC HE Support");
    push_bit_yn(&mut out, mac, 1, "TWT Requester Support");
    push_bit_yn(&mut out, mac, 2, "TWT Responder Support");
    out.push(le_field(
        mac,
        3,
        2,
        "Dynamic Fragmentation Support",
        match bits_le(mac, 3, 2) {
            0 => "No support for dynamic fragmentation".to_string(),
            1 => "Level 1 dynamic fragmentation support".to_string(),
            2 => "Level 2 dynamic fragmentation support".to_string(),
            _ => "Level 3 dynamic fragmentation support".to_string(),
        },
    ));
    out.push(le_field(
        mac,
        5,
        3,
        "Maximum Number of Fragmented MSDUs",
        match bits_le(mac, 5, 3) {
            7 => "No restriction".to_string(),
            v => format!("{v} ({} MSDUs)", 1u64 << v),
        },
    ));
    out.push(le_field(
        mac,
        8,
        2,
        "Minimum Fragment Size",
        match bits_le(mac, 8, 2) {
            0 => "No restriction on minimum payload size",
            1 => "128 bytes",
            2 => "256 bytes",
            _ => "512 bytes",
        },
    ));
    out.push(le_field(
        mac,
        10,
        2,
        "Trigger Frame MAC Padding Duration",
        match bits_le(mac, 10, 2) {
            0 => "0 µs",
            1 => "8 µs",
            2 => "16 µs",
            _ => "Reserved",
        },
    ));
    out.push(le_field(mac, 12, 3, "Multi-TID Aggregation Rx Support", bits_le(mac, 12, 3)));
    out.push(le_field(
        mac,
        15,
        2,
        "HE Link Adaptation Support",
        match bits_le(mac, 15, 2) {
            0 => "No feedback if the STA does not provide HE MFB",
            1 => "Reserved",
            2 => "Unsolicited only",
            _ => "Both",
        },
    ));
    push_bit_yn(&mut out, mac, 17, "All Ack Support");
    push_bit_yn(&mut out, mac, 18, "TRS Support");
    push_bit_yn(&mut out, mac, 19, "BSR Support");
    push_bit_yn(&mut out, mac, 20, "Broadcast TWT Support");
    push_bit_yn(&mut out, mac, 21, "32-bit BA Bitmap Support");
    push_bit_yn(&mut out, mac, 22, "MU Cascading Support");
    push_bit_yn(&mut out, mac, 23, "Ack-Enabled Aggregation Support");
    push_bit_yn(&mut out, mac, 25, "OM Control Support");
    push_bit_yn(&mut out, mac, 26, "OFDMA RA Support");
    out.push(le_field(
        mac,
        27,
        2,
        "Maximum A-MPDU Length Exponent Extension",
        bits_le(mac, 27, 2),
    ));
    push_bit_yn(&mut out, mac, 29, "A-MSDU Fragmentation Support");
    push_bit_yn(&mut out, mac, 30, "Flexible TWT Schedule Support");
    push_bit_yn(&mut out, mac, 31, "Rx Control Frame to MultiBSS");
    push_bit_yn(&mut out, mac, 32, "BSRP BQRP A-MPDU Aggregation");
    push_bit_yn(&mut out, mac, 33, "QTP Support");
    push_bit_yn(&mut out, mac, 34, "BQR Support");
    push_bit_yn(&mut out, mac, 35, "PSR Responder");
    push_bit_yn(&mut out, mac, 36, "NDP Feedback Report Support");
    push_bit_yn(&mut out, mac, 37, "OPS Support");
    push_bit_yn(&mut out, mac, 38, "A-MSDU Not Under BA in Ack-Enabled A-MPDU Support");
    out.push(le_field(mac, 39, 3, "Multi-TID Aggregation Tx Support", bits_le(mac, 39, 3)));
    push_bit_yn(&mut out, mac, 42, "HE Subchannel Selective Transmission Support");
    push_bit_yn(&mut out, mac, 43, "UL 2x996-tone RU Support");
    push_bit_yn(&mut out, mac, 44, "OM Control UL MU Data Disable RX Support");
    push_bit_yn(&mut out, mac, 45, "HE Dynamic SM Power Save");
    push_bit_yn(&mut out, mac, 46, "Punctured Sounding Support");
    push_bit_yn(&mut out, mac, 47, "HT And VHT Trigger Frame RX Support");
    out
}

fn he_phy_nodes(phy: &[u8]) -> Vec<IeTreeNode> {
    let yn = |v: u64| if v != 0 { "Supported" } else { "Not Supported" };
    let mut out = Vec::new();
    out.push(le_field(phy, 0, 1, "Reserved", bits_le(phy, 0, 1)));
    for (bit_off, name) in [
        (1usize, "40 MHz in 2.4 GHz band"),
        (2, "40 & 80 MHz in 5 GHz and 6 GHz bands"),
        (3, "160 MHz in 5 GHz and 6 GHz bands"),
        (4, "160/80+80 MHz in 5 GHz and 6 GHz bands"),
        (5, "242-tone RUs in 2.4 GHz band"),
        (6, "242-tone RUs in 5 GHz and 6 GHz bands"),
        (7, "Reserved"),
    ] {
        let v = bits_le(phy, bit_off, 1);
        out.push(le_field(
            phy,
            bit_off,
            1,
            &format!("Channel Width Set: {name}"),
            if bit_off == 7 { v.to_string() } else { yn(v).to_string() },
        ));
    }
    out.push(le_field(phy, 8, 4, "Punctured Preamble Rx", bits_le(phy, 8, 4)));
    out.push(le_field(
        phy,
        12,
        1,
        "Device Class",
        match bits_le(phy, 12, 1) {
            0 => "Class B Device",
            _ => "Class A Device",
        },
    ));
    push_bit_yn(&mut out, phy, 13, "LDPC Coding In Payload");
    push_bit_yn(&mut out, phy, 14, "HE SU PPDU With 1x HE-LTF And 0.8 µs GI");
    out.push(le_field(
        phy,
        15,
        2,
        "Midamble Tx/Rx Max NSTS",
        bits_le(phy, 15, 2) + 1,
    ));
    push_bit_yn(&mut out, phy, 17, "NDP With 4x HE-LTF And 3.2 µs GI");
    push_bit_yn(&mut out, phy, 18, "STBC Tx <= 80 MHz");
    push_bit_yn(&mut out, phy, 19, "STBC Rx <= 80 MHz");
    push_bit_yn(&mut out, phy, 20, "Doppler Tx");
    push_bit_yn(&mut out, phy, 21, "Doppler Rx");
    push_bit_yn(&mut out, phy, 22, "Full Bandwidth UL MU-MIMO");
    push_bit_yn(&mut out, phy, 23, "Partial Bandwidth UL MU-MIMO");

    let dcm_const = |v: u64| match v {
        0 => "DCM is not supported",
        1 => "BPSK",
        2 => "QPSK",
        _ => "16-QAM",
    };
    out.push(le_field(phy, 24, 2, "DCM Max Constellation Tx", dcm_const(bits_le(phy, 24, 2))));
    out.push(le_field(phy, 26, 1, "DCM Max NSS Tx", bits_le(phy, 26, 1) + 1));
    out.push(le_field(phy, 27, 2, "DCM Max Constellation Rx", dcm_const(bits_le(phy, 27, 2))));
    out.push(le_field(phy, 29, 1, "DCM Max NSS Rx", bits_le(phy, 29, 1) + 1));
    push_bit_yn(&mut out, phy, 30, "Rx Partial BW SU In 20 MHz HE MU PPDU");
    push_bit_yn(&mut out, phy, 31, "SU Beamformer");
    push_bit_yn(&mut out, phy, 32, "SU Beamformee");
    push_bit_yn(&mut out, phy, 33, "MU Beamformer");
    out.push(le_field(phy, 34, 3, "Beamformee STS <= 80 MHz", bits_le(phy, 34, 3)));
    out.push(le_field(phy, 37, 3, "Beamformee STS > 80 MHz", bits_le(phy, 37, 3)));

    out.push(le_field(
        phy,
        40,
        3,
        "Number Of Sounding Dimensions <= 80 MHz",
        bits_le(phy, 40, 3),
    ));
    out.push(le_field(
        phy,
        43,
        3,
        "Number Of Sounding Dimensions > 80 MHz",
        bits_le(phy, 43, 3),
    ));
    push_bit_yn(&mut out, phy, 46, "Ng = 16 SU Feedback");
    push_bit_yn(&mut out, phy, 47, "Ng = 16 MU Feedback");
    push_bit_yn(&mut out, phy, 48, "Codebook Size SU Feedback");
    push_bit_yn(&mut out, phy, 49, "Codebook Size MU Feedback");
    push_bit_yn(&mut out, phy, 50, "Triggered SU Beamforming Feedback");
    push_bit_yn(&mut out, phy, 51, "Triggered MU Beamforming Feedback");
    push_bit_yn(&mut out, phy, 52, "Triggered CQI Feedback");
    push_bit_yn(&mut out, phy, 53, "Partial Bandwidth Extended Range");
    push_bit_yn(&mut out, phy, 54, "Partial Bandwidth DL MU-MIMO");
    push_bit_yn(&mut out, phy, 55, "PPE Thresholds Present");

    push_bit_yn(&mut out, phy, 56, "PSR-Based SR Support");
    push_bit_yn(&mut out, phy, 57, "Power Boost Factor ar Support");
    push_bit_yn(&mut out, phy, 58, "HE SU PPDU And HE MU PPDU With 4x HE-LTF And 0.8 µs GI");
    out.push(le_field(phy, 59, 3, "Max Nc", bits_le(phy, 59, 3)));
    push_bit_yn(&mut out, phy, 62, "STBC Tx > 80 MHz");
    push_bit_yn(&mut out, phy, 63, "STBC Rx > 80 MHz");
    push_bit_yn(&mut out, phy, 64, "HE ER SU PPDU With 4x HE-LTF And 0.8 µs GI");
    push_bit_yn(&mut out, phy, 65, "20 MHz In 40 MHz HE PPDU In 2.4 GHz Band");
    push_bit_yn(&mut out, phy, 66, "20 MHz In 160/80+80 MHz HE PPDU");
    push_bit_yn(&mut out, phy, 67, "80 MHz In 160/80+80 MHz HE PPDU");
    push_bit_yn(&mut out, phy, 68, "HE ER SU PPDU With 1x HE-LTF And 0.8 µs GI");
    push_bit_yn(&mut out, phy, 69, "Midamble Tx/Rx 2x And 1x HE-LTF");
    out.push(le_field(
        phy,
        70,
        2,
        "DCM Max RU",
        match bits_le(phy, 70, 2) {
            0 => "242-tone RU",
            1 => "484-tone RU",
            2 => "996-tone RU",
            _ => "2x996-tone RU",
        },
    ));

    push_bit_yn(&mut out, phy, 72, "Longer Than 16 HE SIG-B OFDM Symbols Support");
    push_bit_yn(&mut out, phy, 73, "Non-Triggered CQI Feedback");
    push_bit_yn(&mut out, phy, 74, "Tx 1024-QAM Support < 242-tone RU");
    push_bit_yn(&mut out, phy, 75, "Rx 1024-QAM Support < 242-tone RU");
    push_bit_yn(&mut out, phy, 76, "Rx Full BW SU Using HE MU PPDU With Compressed HE-SIG-B");
    push_bit_yn(&mut out, phy, 77, "Rx Full BW SU Using HE MU PPDU With Non-Compressed HE-SIG-B");
    out.push(le_field(
        phy,
        78,
        2,
        "Nominal Packet Padding",
        match bits_le(phy, 78, 2) {
            0 => "0 µs for all constellations, Nss and RU allocations",
            1 => "8 µs for all constellations, Nss and RU allocations",
            2 => "16 µs for all constellations, Nss and RU allocations",
            _ => "Reserved",
        },
    ));
    push_bit_yn(&mut out, phy, 80, "HE MU PPDU With More Than One RU Rx Max N_HE-LTF");
    out
}

fn he_cap_node(data: &[u8]) -> Vec<IeTreeNode> {
    // Payload without the Extension ID: MAC Capabilities (6) + PHY Capabilities (11)
    // + Supported HE-MCS/NSS Set (4, 8 or 12 bytes) + PPE Thresholds (remainder).
    let mut out = Vec::new();
    if data.len() >= 6 {
        out.push(branch_at(
            0,
            format!("HE MAC Capabilities Info: 0x{}", hex(&data[0..6])),
            &data[0..6],
            he_mac_nodes(&data[0..6]),
        ));
    }
    if data.len() >= 17 {
        let phy = &data[6..17];
        out.push(branch_at(
            6,
            format!("HE PHY Capabilities Info: 0x{}", hex(phy)),
            phy,
            shifted(he_phy_nodes(phy), 6),
        ));
    }
    if data.len() >= 17 {
        let phy0 = data[6];
        let has_160 = phy0 & 0x08 != 0;
        let has_80p80 = phy0 & 0x10 != 0;
        let mut segments: Vec<(&str, usize)> = vec![("≤ 80 MHz", 17)];
        let mut next = 21usize;
        if has_160 {
            segments.push(("160 MHz", next));
            next += 4;
        }
        if has_80p80 {
            segments.push(("80+80 MHz", next));
            next += 4;
        }
        for (label, start) in segments {
            if data.len() >= start + 4 {
                let rx = le16(data, start).unwrap_or(0);
                let tx = le16(data, start + 2).unwrap_or(0);
                let mut children = shifted(he_mcs_nodes("Rx", rx), start);
                children.extend(shifted(he_mcs_nodes("Tx", tx), start + 2));
                out.push(branch_at(
                    start,
                    format!("Supported HE-MCS And NSS Set ({label}): Rx 0x{rx:04x}, Tx 0x{tx:04x}"),
                    &data[start..start + 4],
                    children,
                ));
            } else if data.len() > start {
                out.push(hexleaf(
                    start,
                    format!("Supported HE-MCS And NSS Set ({label}) (truncated)"),
                    &data[start..],
                ));
                return out;
            }
        }
        if data.len() > next {
            out.push(hexleaf(next, "PPE Thresholds", &data[next..]));
        }
    } else if data.len() > 6 {
        out.push(hexleaf(6, "HE PHY Capabilities (truncated)", &data[6..]));
    } else if data.len() > 0 && data.len() < 6 {
        out.push(hexleaf(0, "HE MAC Capabilities (truncated)", data));
    }
    out
}

fn he_op_node(data: &[u8]) -> Vec<IeTreeNode> {
    let mut out = Vec::new();
    let Some(params) = data.get(0..3) else {
        return out;
    };
    // 24-bit little-endian HE Operation Parameters field.
    let p = u32::from_le_bytes([params[0], params[1], params[2], 0]);
    let vht_present = p & 0x4000 != 0;
    let co_hosted = p & 0x8000 != 0;
    let six_present = p & 0x0002_0000 != 0;
    let txop = (p >> 4) & 0x03ff;
    out.push(branch_at(
        0,
        format!("HE Operation Parameters: 0x{p:06x}"),
        params,
        vec![
            le_field(params, 0, 3, "Default PE Duration", bits_le(params, 0, 3)),
            le_field(
                params,
                3,
                1,
                "TWT Required",
                if p & 0x08 != 0 { "Required" } else { "Not required" },
            ),
            le_field(
                params,
                4,
                10,
                "TXOP Duration RTS Threshold",
                if txop == 1023 {
                    "1023 (disabled)".to_string()
                } else {
                    format!("{txop} µs")
                },
            ),
            le_field(
                params,
                14,
                1,
                "VHT Operation Information Present",
                if vht_present { "Yes" } else { "No" },
            ),
            le_field(
                params,
                15,
                1,
                "Co-Hosted BSS",
                if co_hosted { "Yes" } else { "No" },
            ),
            le_field(
                params,
                16,
                1,
                "ER SU Disable",
                if p & 0x0001_0000 != 0 { "Disabled" } else { "Enabled" },
            ),
            le_field(
                params,
                17,
                1,
                "6 GHz Operation Information Present",
                if six_present { "Yes" } else { "No" },
            ),
            le_field(params, 18, 6, "Reserved", (p >> 18) & 0x3f),
        ],
    ));
    if let Some(&color) = data.get(3) {
        out.push(branch_at(
            3,
            format!("BSS Color Information: 0x{color:02x}"),
            &data[3..4],
            vec![
                mask_leaf(3, 0, 5, format!("{} - BSS Color: {}", mask_range(color, 0, 5), color & 0x3f)),
                mask_leaf(3, 6, 6, format!(
                    "{} - Partial BSS Color: {}",
                    mask(color, 6),
                    if color & 0x40 != 0 { "Yes" } else { "No" }
                )),
                mask_leaf(3, 7, 7, format!(
                    "{} - BSS Color Disabled: {}",
                    mask(color, 7),
                    if color & 0x80 != 0 { "Yes" } else { "No" }
                )),
            ],
        ));
    }
    if data.len() >= 6 {
        let basic = le16(data, 4).unwrap_or(0);
        out.push(branch_at(
            4,
            format!("Basic HE-MCS And NSS Set: 0x{basic:04x}"),
            &data[4..6],
            shifted(he_mcs_nodes("Basic", basic), 4),
        ));
    }

    // Optional fields after the fixed 6 bytes, in this exact order.
    let mut pos = 6usize;
    if vht_present {
        if let Some(vht) = data.get(pos..pos + 3) {
            out.push(branch_at(
                pos,
                format!("VHT Operation Information: 0x{}", hex(vht)),
                vht,
                vec![
                    leaf_at(
                        pos,
                        1,
                        format!(
                            "VHT Channel Width: {} ({})",
                            vht[0],
                            match vht[0] {
                                0 => "20 or 40 MHz",
                                1 => "80 MHz",
                                2 => "160 MHz",
                                3 => "80+80 MHz",
                                _ => "Reserved",
                            }
                        ),
                    ),
                    leaf_at(pos + 1, 1, format!("Channel Center Frequency Segment 0: {}", vht[1])),
                    leaf_at(pos + 2, 1, format!("Channel Center Frequency Segment 1: {}", vht[2])),
                ],
            ));
            pos += 3;
        } else {
            if pos < data.len() {
                out.push(hexleaf(pos, "VHT Operation Information (truncated)", &data[pos..]));
            }
            return out;
        }
    }
    if co_hosted {
        if let Some(&ind) = data.get(pos) {
            out.push(leaf_at(pos, 1, format!("Max Co-Hosted BSSID Indicator: {ind}")));
            pos += 1;
        } else {
            return out;
        }
    }
    if six_present {
        if let Some(six) = data.get(pos..pos + 5) {
            let six_off = pos;
            let primary = six[0];
            let control = six[1];
            let width = control & 0x03;
            out.push(branch_at(
                six_off,
                format!("6 GHz Operation Information: {}", hex(six)),
                six,
                vec![
                    leaf_at(six_off, 1, format!("Primary Channel: {primary}")),
                    branch_at(
                        six_off + 1,
                        format!("Control: 0x{control:02x}"),
                        &six[1..2],
                        vec![
                            mask_leaf(six_off + 1, 0, 1, format!(
                                "{} - Channel Width: {width} ({})",
                                mask_range(control, 0, 1),
                                match width {
                                    0 => "20 MHz",
                                    1 => "40 MHz",
                                    2 => "80 MHz",
                                    _ => "160 MHz",
                                }
                            )),
                            mask_leaf(six_off + 1, 2, 2, format!(
                                "{} - Duplicate Beacon: {}",
                                mask(control, 2),
                                if control & 0x04 != 0 { "Yes" } else { "No" }
                            )),
                            mask_leaf(six_off + 1, 3, 6, format!(
                                "{} - Regulatory Info: 0x{:x}",
                                mask_range(control, 3, 6),
                                (control >> 3) & 0x0f
                            )),
                            mask_leaf(six_off + 1, 7, 7, format!(
                                "{} - Reserved: {}",
                                mask(control, 7),
                                (control >> 7) & 1
                            )),
                        ],
                    ),
                    leaf_at(six_off + 2, 1, format!("Channel Center Frequency Segment 0: {}", six[2])),
                    leaf_at(six_off + 3, 1, format!("Channel Center Frequency Segment 1: {}", six[3])),
                    leaf_at(
                        six_off + 4,
                        1,
                        format!(
                            "Minimum Rate: {} (raw 0x{:02x})",
                            six[4] & 0x3f,
                            six[4]
                        ),
                    ),
                ],
            ));
            pos += 5;
        } else if pos < data.len() {
            out.push(hexleaf(pos, "6 GHz Operation Information (truncated)", &data[pos..]));
            return out;
        }
    }
    if pos < data.len() {
        out.push(hexleaf(pos, "Trailing bytes", &data[pos..]));
    }
    out
}

fn eht_op_node(data: &[u8]) -> Vec<IeTreeNode> {
    let mut out = Vec::new();
    let Some(&params) = data.first() else {
        return out;
    };
    out.push(node_at(
        0,
        1,
        format!("EHT Operation Parameters: 0x{params:02x}"),
        Some(format!("{params:02x}")),
        vec![
            mask_leaf(0, 0, 0, format!("{} - EHT Operation Information Present: {}", mask(params, 0), if params & 1 != 0 { 1 } else { 0 })),
            mask_leaf(0, 1, 1, format!("{} - Disabled Subchannel Bitmap Present: {}", mask(params, 1), if params & 2 != 0 { 1 } else { 0 })),
            mask_leaf(0, 2, 2, format!("{} - EHT Default PE Duration: {}", mask(params, 2), if params & 4 != 0 { 1 } else { 0 })),
            mask_leaf(0, 3, 3, format!("{} - Group Addressed BU Indication Limit: {}", mask(params, 3), if params & 8 != 0 { 1 } else { 0 })),
        ],
    ));
    if data.len() >= 5 {
        out.push(branch_at(
            1,
            format!("Basic EHT-MCS And NSS Set: 0x{}", hex(&data[1..5])),
            &data[1..5],
            Vec::new(),
        ));
    }
    if params & 1 != 0 && data.len() >= 8 {
        let info = &data[5..8];
        let control = info[0];
        let width = control & 0x07;
        out.push(branch_at(
            5,
            "EHT Operation Information",
            info,
            vec![
                branch_at(
                    5,
                    format!("Control: 0x{control:02x}"),
                    &info[0..1],
                    vec![ranged_bits(
                        leaf(format!(
                            "Channel Width: {width} ({})",
                            match width {
                                0 => "20 MHz",
                                1 => "40 MHz",
                                2 => "80 MHz",
                                3 => "160 MHz",
                                4 => "320 MHz",
                                5 => "240 MHz",
                                6 => "160+80 MHz",
                                _ => "160+160 MHz",
                            }
                        )),
                        5,
                        1,
                        0,
                        2,
                    )],
                ),
                leaf_at(6, 1, format!("Channel Center Frequency Segment 0: {}", info[1])),
                leaf_at(7, 1, format!("Channel Center Frequency Segment 1: {}", info[2])),
            ],
        ));
    }
    if params & 2 != 0 && data.len() >= 10 {
        out.push(hexleaf(8, "Disabled Subchannel Bitmap", &data[8..10]));
    }
    out
}

fn ext_node(ext_id: Option<u32>, data: &[u8]) -> Vec<IeTreeNode> {
    let payload = data.get(1..).unwrap_or(&[]);
    match ext_id {
        Some(35) => shifted(he_cap_node(payload), 1),
        Some(36) => shifted(he_op_node(payload), 1),
        Some(59) => vec![hexleaf(1, "HE 6 GHz Band Capabilities", payload)],
        Some(106) => shifted(eht_op_node(payload), 1),
        Some(107) => vec![
            leaf_at(
                1,
                usize::from(!payload.is_empty()),
                format!("Multi-Link Type: {}", payload.first().copied().unwrap_or(0)),
            ),
            hexleaf(2, "Multi-Link Data", payload.get(1..).unwrap_or(&[])),
        ],
        Some(108) => {
            let mut out = vec![
                hexleaf(1, "EHT MAC Capabilities Info", payload.get(0..2).unwrap_or(&[])),
                hexleaf(3, "EHT PHY Capabilities Info", payload.get(2..11).unwrap_or(&[])),
            ];
            if payload.len() > 11 {
                out.push(hexleaf(12, "Supported EHT-MCS And NSS Set", &payload[11..]));
            }
            out
        }
        Some(109) => {
            let mut out = Vec::new();
            if payload.len() >= 2 {
                out.push(hexleaf(1, "Multi-Link Control", &payload[0..2]));
            }
            if payload.len() >= 3 {
                out.push(hexleaf(3, "Common Info", &payload[2..3]));
            }
            if payload.len() > 3 {
                out.push(hexleaf(4, "Link ID / BSS Parameters", &payload[3..]));
            }
            out
        }
        _ => {
            if payload.is_empty() {
                Vec::new()
            } else {
                vec![hexleaf(1, "Data", payload)]
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Vendor Specific (221): WPS TLV, WMM, Ralink/MediaTek, generic OUI
// ---------------------------------------------------------------------------

fn wps_attr_text(attr: u16, val: &[u8]) -> String {
    match attr {
        0x104A => match val.first() {
            Some(0x10) => "1.0 (0x10)".to_string(),
            Some(0x20) => "2.0 (0x20)".to_string(),
            Some(v) => format!("0x{v:02x}"),
            None => "—".to_string(),
        },
        0x1044 => match val.first() {
            Some(1) => "Not Configured (0x01)".to_string(),
            Some(2) => "Configured (0x02)".to_string(),
            Some(v) => format!("0x{v:02x}"),
            None => "—".to_string(),
        },
        0x1057 => match val.first() {
            Some(0) => "No (0x00)".to_string(),
            Some(1) => "Yes — Locked (0x01)".to_string(),
            Some(v) => format!("0x{v:02x}"),
            None => "—".to_string(),
        },
        0x103B => match val.first() {
            Some(0) => "Enrollee (0x00)".to_string(),
            Some(1) => "Registrar (0x01)".to_string(),
            Some(2) => "AP (0x02)".to_string(),
            Some(3) => "2.0 (0x03)".to_string(),
            Some(v) => format!("0x{v:02x}"),
            None => "—".to_string(),
        },
        0x1047 => format_uuid(val),
        0x1021 | 0x1023 | 0x1024 | 0x1042 | 0x1011 => text_value(val),
        0x1054 => {
            let oui = if val.len() >= 3 {
                format!("{:02x}-{:02x}-{:02x}", val[0], val[1], val[2])
            } else {
                "??-??-??".to_string()
            };
            let device = val.get(3).copied().unwrap_or(0);
            let sub = be16(val, 4).unwrap_or(0);
            format!("{oui}:{device} (subcategory 0x{sub:04x})")
        }
        0x1008 => config_methods_text(val),
        0x103C => rf_bands_text(val),
        0x1049 => format!("{} (vendor extension)", bytes_label(val.len())),
        _ => hex(val),
    }
}

fn format_uuid(val: &[u8]) -> String {
    if val.len() < 16 {
        return hex(val);
    }
    let h = hex(&val[..16]);
    format!(
        "{}-{}-{}-{}-{}",
        &h[0..8],
        &h[8..12],
        &h[12..16],
        &h[16..20],
        &h[20..32]
    )
}

const CONFIG_METHODS: &[(u16, &str)] = &[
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

fn config_methods_value(val: &[u8]) -> Option<u16> {
    be16(val, 0)
}

fn config_methods_names(val: &[u8]) -> Vec<&'static str> {
    let mut out = Vec::new();
    if let Some(v) = config_methods_value(val) {
        for &(mask, name) in CONFIG_METHODS {
            if v & mask == mask {
                out.push(name);
            }
        }
    }
    out
}

fn config_methods_text(val: &[u8]) -> String {
    let names = config_methods_names(val);
    match config_methods_value(val) {
        Some(v) if !names.is_empty() => format!("0x{v:04x} ({})", names.join(", ")),
        Some(v) => format!("0x{v:04x}"),
        None => hex(val),
    }
}

/// Maps a big-endian 16-bit configuration-method mask onto the LSB-first bit
/// numbering of the two-byte `byte_range` used by the hex inspector.
fn be16_mask_span(mask: u16, len: usize) -> Option<(u8, u8)> {
    if len < 2 {
        return None;
    }
    let mut lo = u8::MAX;
    let mut hi = 0u8;
    for p in 0..16u8 {
        if mask & (1 << p) == 0 {
            continue;
        }
        // In a BE u16 the least significant value bit lives in the second byte.
        let byte_idx = (15 - p) / 8;
        let idx = byte_idx * 8 + (p % 8);
        lo = lo.min(idx);
        hi = hi.max(idx);
    }
    if lo == u8::MAX {
        None
    } else {
        Some((lo, hi))
    }
}

fn config_methods_children(val: &[u8]) -> Vec<IeTreeNode> {
    let Some(v) = config_methods_value(val) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for &(mask, name) in CONFIG_METHODS {
        let on = v & mask == mask;
        if on {
            let node = leaf(format!("0x{mask:04x} - {name}: Supported"));
            out.push(match be16_mask_span(mask, val.len()) {
                Some((lo, hi)) => ranged_bits(node, 0, val.len(), lo, hi),
                None => ranged(node, 0, val.len()),
            });
        }
    }
    out
}

fn rf_bands_text(val: &[u8]) -> String {
    match val.first() {
        Some(1) => "2.4 GHz (0x01)".to_string(),
        Some(2) => "5 GHz (0x02)".to_string(),
        Some(3) => "2.4 GHz + 5 GHz (0x03)".to_string(),
        Some(4) => "6 GHz (0x04)".to_string(),
        Some(v) => format!("0x{v:02x}"),
        None => "—".to_string(),
    }
}

fn wps_attr_node(attr: u16, val: &[u8], val_off: usize) -> IeTreeNode {
    let name = match attr {
        0x104A => "WPS Version",
        0x1044 => "Wi-Fi Protected Setup State",
        0x1057 => "AP Setup Locked",
        0x103B => "Response Type",
        0x1047 => "UUID-E",
        0x1021 => "Manufacturer",
        0x1023 => "Model Name",
        0x1024 => "Model Number",
        0x1042 => "Serial Number",
        0x1054 => "Primary Device Type",
        0x1011 => "Device Name",
        0x1008 => "Config Methods",
        0x103C => "RF Bands",
        0x1049 => "Vendor Extension",
        0x1040 => "Device Password ID",
        0x1012 => "Device Type",
        _ => "Unknown Attribute",
    };
    let children = if attr == 0x1008 {
        shifted(config_methods_children(val), val_off)
    } else if attr == 0x1054 {
        vec![hexleaf(val_off, "Raw", val)]
    } else {
        Vec::new()
    };
    node_at(
        val_off,
        val.len(),
        format!("{name} (0x{attr:04x}): {}", wps_attr_text(attr, val)),
        Some(hex(val)),
        children,
    )
}

fn wps_attrs(data: &[u8]) -> Vec<IeTreeNode> {
    let mut out = Vec::new();
    let mut pos = 4usize;
    let mut guard = 0usize;
    while pos + 4 <= data.len() && guard < 128 {
        guard += 1;
        let attr = be16(data, pos).unwrap_or(0);
        let len = be16(data, pos + 2).unwrap_or(0) as usize;
        let start = pos + 4;
        if start + len > data.len() {
            out.push(hexleaf(pos, format!("Truncated TLV 0x{attr:04x}"), &data[pos..]));
            return out;
        }
        out.push(wps_attr_node(attr, &data[start..start + len], start));
        pos = start + len;
    }
    if pos < data.len() {
        out.push(hexleaf(pos, "Trailing bytes", &data[pos..]));
    }
    out
}

/// WMM / WME Parameter Element body (OUI 00-50-F2, type 2, subtype 1, starting
/// right after the 3-byte OUI, type and subtype):
/// data[0] = Version, data[1] = QoS Info, data[2] = Reserved,
/// data[3..19] = exactly 4 AC Parameter Records of 4 octets each.
fn wmm_ac_nodes(body: &[u8]) -> Vec<IeTreeNode> {
    let mut out = Vec::new();
    if let Some(&version) = body.first() {
        out.push(leaf_at(0, 1, format!("WMM Version: {version}")));
    }
    if let Some(&qos) = body.get(1) {
        out.push(branch_at(
            1,
            format!("QoS Info: 0x{qos:02x}"),
            &body[1..2],
            vec![
                mask_leaf(1, 0, 3, format!(
                    "{} - Parameter Set Count: {}",
                    mask_range(qos, 0, 3),
                    qos & 0x0f
                )),
                mask_leaf(1, 4, 6, format!(
                    "{} - Reserved: {}",
                    mask_range(qos, 4, 6),
                    (qos >> 4) & 0x07
                )),
                mask_leaf(1, 7, 7, format!(
                    "{} - U-APSD: {}",
                    mask(qos, 7),
                    if qos & 0x80 != 0 { "Enabled" } else { "Disabled" }
                )),
            ],
        ));
    }
    if let Some(&reserved) = body.get(2) {
        out.push(leaf_at(2, 1, format!("Reserved: 0x{reserved:02x}")));
    }
    let mut pos = 3usize;
    for slot in 0..4usize {
        if pos + 4 > body.len() {
            break;
        }
        let b0 = body[pos];
        let b1 = body[pos + 1];
        let raw_txop = le16(body, pos + 2).unwrap_or(0);
        let aifsn = b0 & 0x0f;
        let acm = (b0 >> 4) & 0x01;
        let aci = (b0 >> 5) & 0x03;
        let ecw_min = b1 & 0x0f;
        let ecw_max = (b1 >> 4) & 0x0f;
        let txop_us = raw_txop as u32 * 32;
        let name = match aci {
            0 => "AC_BE (Best Effort)",
            1 => "AC_BK (Background)",
            2 => "AC_VI (Video)",
            _ => "AC_VO (Voice)",
        };
        out.push(branch_at(
            pos,
            format!("{name} Parameter Record #{}", slot + 1),
            &body[pos..pos + 4],
            vec![
                mask_leaf(pos, 5, 6, format!(
                    "{} - ACI: {aci} ({name})",
                    mask_range(b0, 5, 6)
                )),
                mask_leaf(pos, 4, 4, format!(
                    "{} - ACM: {acm} ({})",
                    mask(b0, 4),
                    if acm != 0 { "Admission Control Mandatory" } else { "Admission Control not Mandatory" }
                )),
                mask_leaf(pos, 0, 3, format!("{} - AIFSN: {aifsn}", mask_range(b0, 0, 3))),
                mask_leaf(pos + 1, 0, 3, format!("{} - ECWmin: {ecw_min}", mask_range(b1, 0, 3))),
                mask_leaf(pos + 1, 4, 7, format!("{} - ECWmax: {ecw_max}", mask_range(b1, 4, 7))),
                ranged_bits(
                    leaf(format!(
                        "TXOP Limit: {raw_txop} × 32 = {txop_us} µs"
                    )),
                    pos + 2,
                    2,
                    0,
                    15,
                ),
            ],
        ));
        pos += 4;
    }
    if pos < body.len() {
        out.push(hexleaf(pos, "Trailing bytes", &body[pos..]));
    }
    out
}

fn vendor_node(data: &[u8]) -> Vec<IeTreeNode> {
    if data.len() < 3 {
        return vec![hexleaf(0, "Data", data)];
    }
    let oui = [data[0], data[1], data[2]];
    let mut out = vec![leaf_at(
        0,
        3,
        format!(
            "OUI: {:02x}-{:02x}-{:02x} ({})",
            oui[0],
            oui[1],
            oui[2],
            oui_vendor_name(oui).unwrap_or("OUI not found in oui.txt")
        ),
    )];
    if data.len() < 4 {
        return out;
    }
    let kind = data[3];
    let is_ms = oui == [0x00, 0x50, 0xf2];
    let type_name = if is_ms {
        match kind {
            1 => "WPA",
            2 => "WMM / WME",
            4 => "WPS",
            8 => "Microsoft TPC",
            _ => "Microsoft",
        }
    } else if oui == [0x50, 0x6f, 0x9a] {
        match kind {
            9 => "P2P",
            16 => "Hotspot 2.0",
            0x1a => "DPP",
            _ => "Wi-Fi Alliance",
        }
    } else if oui == [0x00, 0x0c, 0x43] {
        "Ralink / MediaTek"
    } else {
        "Vendor Specific"
    };
    out.push(leaf_at(3, 1, format!("OUI Type: 0x{kind:02x} ({type_name})")));
    if is_ms && kind == 4 {
        out.extend(wps_attrs(data));
    } else if is_ms && kind == 2 {
        let subtype = data.get(4).copied();
        if let Some(subtype) = subtype {
            out.push(leaf_at(4, 1, format!("OUI Subtype: 0x{subtype:02x}")));
        }
        if subtype == Some(1) {
            // WMM Parameter Element body starts at data[5] (Version, QoS Info,
            // Reserved, then 4 × 4-byte AC Parameter Records).
            if data.len() > 5 {
                out.extend(shifted(wmm_ac_nodes(&data[5..]), 5));
            }
        } else if data.len() > 5 {
            out.push(hexleaf(5, "Data", &data[5..]));
        }
    } else if oui == [0x00, 0x0c, 0x43] {
        out.push(leaf_at(4, 1, "Vendor: Ralink / MediaTek"));
        out.push(hexleaf(4, "Data", &data[4..]));
        out.push(leaf_at(4, data.len() - 4, format!("ASCII: {}", ascii(&data[4..]))));
    } else if is_ms && kind == 1 {
        // WPA vendor IE: reuse the RSN decoder on the payload (version + suites).
        out.extend(shifted(rsn_node(&data[4..]), 4));
    } else {
        out.push(hexleaf(4, "Data", &data[4..]));
        out.push(leaf_at(4, data.len() - 4, format!("ASCII: {}", ascii(&data[4..]))));
    }
    out
}

// ---------------------------------------------------------------------------
// Public entry
// ---------------------------------------------------------------------------

/// Builds the tree node for one IE. `data` is the IE payload (after id/len),
/// `tag_start` is the absolute offset of the Element ID byte in `raw_bytes`.
/// Sub-decoders return offsets relative to `data`; they are shifted once here.
pub fn build_ie_tree(
    id: u32,
    ext_id: Option<u32>,
    data: &[u8],
    tag_start: usize,
) -> IeTreeNode {
    let id8 = id as u8;
    let ext8 = ext_id.map(|v| v as u8);
    let data_start = tag_start + 2;
    let decoded = match id8 {
        0 => ssid_node(data),
        1 | 50 => rates_node(data),
        3 => ds_node(data),
        5 => tim_node(data),
        7 => country_node(data),
        11 => bss_load_node(data),
        35 => tpc_node(data),
        42 => erp_node(data),
        45 => ht_cap_node(data),
        48 => rsn_node(data),
        61 => ht_op_node(data),
        70 => rm_cap_node(data),
        74 => obss_node(data),
        127 => ext_cap_node(data),
        191 => vht_cap_node(data),
        192 => vht_op_node(data),
        195 => vht_tpe_node(data),
        221 => vendor_node(data),
        255 => ext_node(ext_id, data),
        _ => {
            if data.is_empty() {
                vec![leaf_at(0, 0, "Empty Information Element")]
            } else {
                vec![hexleaf(0, "Data", data)]
            }
        }
    };
    let title = tag_title(id8, ext8, data);
    let label = match ext_id {
        Some(ext) => format!("{title} [Tag {id}, Ext {ext}] — {}", bytes_label(data.len())),
        None => format!("{title} [Tag {id}] — {}", bytes_label(data.len())),
    };
    let mut children = vec![
        ranged(leaf(format!("Element ID: {id}")), tag_start, 1),
        ranged(leaf(format!("Length: {}", data.len())), tag_start + 1, 1),
    ];
    if let Some(ext) = ext_id {
        children.push(ranged(leaf(format!("Extension ID: {ext}")), data_start, 1));
    }
    children.extend(shifted(decoded, data_start));
    IeTreeNode {
        label,
        children,
        hex: Some(hex(data)),
        byte_range: Some([tag_start, data_start + data.len()]),
        bit_range: None,
    }
}

#[allow(dead_code)]
fn _keep_helpers_used() {
    let _ = field("", 0, 1);
    let _ = yesno(0, 0, 0, "");
    let _ = ascii(&[]);
    let _ = be32(&[], 0);
}
