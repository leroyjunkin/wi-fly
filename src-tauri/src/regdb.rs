//! Embedded wireless-regdb (`regdb.txt`) parser and 802.11 channel planner.
//!
//! The database is gzipped by `build.rs`, embedded into the binary with
//! `include_bytes!` and parsed into `HashMap<String, Vec<RegRule>>` once on first
//! use. An updated `regdb.txt.gz` from `app_data_dir()` takes priority over the
//! built-in copy, which stays as the offline fallback.

use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::sync::{Arc, OnceLock, RwLock};

use serde::Serialize;

/// Name of the compressed wireless-regdb stored in `app_data_dir()` after an update.
pub const REGDB_CACHE_FILE: &str = "regdb.txt.gz";
/// Built-in copy, gzipped by `build.rs` from `src-tauri/regdb.txt` (or the project root).
const REGDB_EMBEDDED_GZ: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/regdb.txt.gz"));
/// Sanity thresholds for a downloaded database (the real one has ~180 countries
/// and ~1000 rules).
const MIN_REGDB_COUNTRIES: usize = 50;
const MIN_REGDB_RULES: usize = 100;

const EPS: f64 = 1e-6;

pub const BAND_24: &str = "2.4";
pub const BAND_5: &str = "5";
pub const BAND_6: &str = "6";

/// One frequency rule from wireless-regdb: `(start - end @ max_bw), (power), FLAGS...`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RegRule {
    pub start_mhz: f64,
    pub end_mhz: f64,
    pub max_bandwidth_mhz: f64,
    pub max_power_dbm: f64,
    pub dfs: bool,
    pub no_ir: bool,
    pub no_ofdm: bool,
    pub auto_bw: bool,
    pub no_outdoor: bool,
    pub no_indoor: bool,
}

/// One allowed 20 MHz 802.11 channel and the rule limits that apply to it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CountryChannel {
    pub channel: u32,
    pub frequency_mhz: f64,
    pub max_bandwidth_mhz: f64,
    pub max_power_dbm: f64,
    pub dfs: bool,
    pub no_ir: bool,
    pub no_ofdm: bool,
}

/// Channel plan for a regulatory domain, as returned to the frontend.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CountryChannels {
    /// Channel plan actually applied: `"ALL"`, an ISO code from the database, or `"00"` (world).
    pub code: String,
    /// Allowed channels by band: keys `"2.4"`, `"5"`, `"6"`, ordered by frequency.
    pub bands: BTreeMap<String, Vec<CountryChannel>>,
    /// Every country code present in the embedded database, sorted.
    pub countries: Vec<String>,
}

/* ------------------------------------------------------------------ */
/* Parsing                                                             */
/* ------------------------------------------------------------------ */

/// Parses a power limit: a bare number is dBm, a number with an `mW` suffix is
/// converted to dBm. The result is rounded to 0.1 dBm for stable JSON output.
fn parse_power(raw: &str) -> f64 {
    let token = raw.split('@').next().unwrap_or(raw).trim();
    let lower = token.to_ascii_lowercase();
    let dbm = if let Some(mw_text) = lower.strip_suffix("mw") {
        let mw: f64 = mw_text.trim().parse().unwrap_or(0.0);
        if mw > 0.0 {
            10.0 * mw.log10()
        } else {
            0.0
        }
    } else {
        token.parse::<f64>().unwrap_or(0.0)
    };
    (dbm * 10.0).round() / 10.0
}

/// Parses one rule line such as `(2402 - 2482 @ 40), (20), NO-IR, AUTO-BW`.
fn parse_rule_line(line: &str) -> Option<RegRule> {
    let body = line.trim().strip_prefix('(')?;
    let close = body.find(')')?;
    let inside = &body[..close];
    let (range, bw) = inside.split_once('@')?;
    let (start, end) = range.split_once('-')?;
    let start_mhz: f64 = start.trim().parse().ok()?;
    let end_mhz: f64 = end.trim().parse().ok()?;
    let max_bandwidth_mhz: f64 = bw.trim().parse().ok()?;

    let rest = body[close + 1..].trim_start().strip_prefix(',')?.trim_start();
    let rest = rest.strip_prefix('(')?;
    let pclose = rest.find(')')?;
    let max_power_dbm = parse_power(&rest[..pclose]);
    let mut flags = rest[pclose + 1..].trim();
    if let Some(stripped) = flags.strip_prefix(',') {
        flags = stripped.trim();
    }

    let mut rule = RegRule {
        start_mhz,
        end_mhz,
        max_bandwidth_mhz,
        max_power_dbm,
        dfs: false,
        no_ir: false,
        no_ofdm: false,
        auto_bw: false,
        no_outdoor: false,
        no_indoor: false,
    };
    for flag in flags.split(',') {
        match flag.trim() {
            "DFS" => rule.dfs = true,
            "NO-IR" => rule.no_ir = true,
            "NO-OFDM" => rule.no_ofdm = true,
            "AUTO-BW" => rule.auto_bw = true,
            "NO-OUTDOOR" => rule.no_outdoor = true,
            "NO-INDOOR" => rule.no_indoor = true,
            _ => {}
        }
    }
    Some(rule)
}

/// Parses the whole wireless-regdb text. Repeated `country XX:` blocks are merged.
fn parse_regdb(text: &str) -> HashMap<String, Vec<RegRule>> {
    let mut out: HashMap<String, Vec<RegRule>> = HashMap::new();
    let mut current: Option<String> = None;

    for raw in text.lines() {
        let line = raw.split('#').next().unwrap_or("").trim();
        if line.is_empty() {
            continue;
        }
        if let Some(header) = line.strip_prefix("country ") {
            let parsed = header.split_once(':').and_then(|(code, _)| {
                let code = code.trim().to_ascii_uppercase();
                (code.len() == 2 && code.chars().all(|c| c.is_ascii_alphanumeric())).then_some(code)
            });
            if let Some(code) = parsed {
                out.entry(code.clone()).or_default();
                current = Some(code);
            } else {
                current = None;
            }
            continue;
        }
        // `wmmrule ...` blocks and any other non-rule lines inside a country are ignored.
        if !line.starts_with('(') {
            continue;
        }
        if let Some(code) = current.as_deref() {
            if let Some(rule) = parse_rule_line(line) {
                out.entry(code.to_string()).or_default().push(rule);
            }
        }
    }
    out
}

type RegdbMap = HashMap<String, Vec<RegRule>>;

static REGDB: OnceLock<RwLock<Option<Arc<RegdbMap>>>> = OnceLock::new();

fn set_regdb(db: RegdbMap) {
    let lock = REGDB.get_or_init(|| RwLock::new(None));
    *lock.write().unwrap() = Some(Arc::new(db));
}

fn regdb() -> Arc<RegdbMap> {
    let lock = REGDB.get_or_init(|| RwLock::new(None));
    if let Some(db) = lock.read().unwrap().as_ref() {
        return Arc::clone(db);
    }
    let mut guard = lock.write().unwrap();
    if guard.is_none() {
        let bytes =
            crate::db::gunzip(REGDB_EMBEDDED_GZ).expect("встроенная база wireless-regdb повреждена");
        let text = String::from_utf8_lossy(&bytes);
        *guard = Some(Arc::new(parse_regdb(&text)));
    }
    Arc::clone(guard.as_ref().expect("база wireless-regdb инициализирована"))
}

/// Loads an updated `regdb.txt.gz` from `app_data_dir()` if present and valid.
/// The built-in database stays as the offline fallback.
pub fn load_cached(dir: &Path) {
    let Ok(bytes) = std::fs::read(dir.join(REGDB_CACHE_FILE)) else {
        return;
    };
    let Ok(raw) = crate::db::gunzip(&bytes) else {
        return;
    };
    let db = parse_regdb(&String::from_utf8_lossy(&raw));
    let rules: usize = db.values().map(Vec::len).sum();
    if db.len() >= MIN_REGDB_COUNTRIES && rules >= MIN_REGDB_RULES {
        set_regdb(db);
    }
}

/// Validated wireless-regdb ready to be written to disk and activated.
pub struct RegdbUpdate {
    db: RegdbMap,
    countries: usize,
    rules: usize,
}

/// Parses raw wireless-regdb `db.txt` bytes downloaded by `update_databases`.
pub fn prepare_update(raw: &[u8]) -> Result<RegdbUpdate, String> {
    let db = parse_regdb(&String::from_utf8_lossy(raw));
    let rules: usize = db.values().map(Vec::len).sum();
    if db.len() < MIN_REGDB_COUNTRIES || rules < MIN_REGDB_RULES {
        return Err(format!(
            "Файл wireless-regdb не похож на db.txt: стран {}, правил {}",
            db.len(),
            rules
        ));
    }
    let countries = db.len();
    Ok(RegdbUpdate {
        db,
        countries,
        rules,
    })
}

/// Activates a previously validated wireless-regdb in memory.
pub fn commit_update(update: RegdbUpdate) -> (usize, usize) {
    let counts = (update.countries, update.rules);
    set_regdb(update.db);
    counts
}

/* ------------------------------------------------------------------ */
/* Channel planning                                                    */
/* ------------------------------------------------------------------ */

/// Standard 20 MHz 802.11 channel centres for a band: `(channel, centre MHz)`.
fn standard_channels(band: &str) -> Vec<(u32, f64)> {
    match band {
        BAND_24 => (1..=13u32)
            .map(|ch| (ch, 2407.0 + 5.0 * f64::from(ch)))
            .chain(std::iter::once((14, 2484.0)))
            .collect(),
        BAND_5 => [36..=64, 100..=144, 149..=177]
            .into_iter()
            .flat_map(|range| range.step_by(4))
            .map(|ch| (ch, 5000.0 + 5.0 * f64::from(ch)))
            .collect(),
        BAND_6 => std::iter::once((2u32, 5935.0))
            .chain((0..=58u32).map(|i| {
                let ch = 1 + 4 * i;
                (ch, 5950.0 + 5.0 * f64::from(ch))
            }))
            .collect(),
        _ => Vec::new(),
    }
}

/// All standard channels for a band with neutral limits (the unrestricted "ALL" plan).
fn all_bands() -> BTreeMap<String, Vec<CountryChannel>> {
    let mut bands = BTreeMap::new();
    for band in [BAND_24, BAND_5, BAND_6] {
        let channels = standard_channels(band)
            .into_iter()
            .map(|(channel, frequency_mhz)| CountryChannel {
                channel,
                frequency_mhz,
                max_bandwidth_mhz: 20.0,
                max_power_dbm: 20.0,
                dfs: false,
                no_ir: false,
                no_ofdm: false,
            })
            .collect();
        bands.insert(band.to_string(), channels);
    }
    bands
}

/// Maps the rules of one country to allowed 20 MHz channels of a band.
///
/// A 20 MHz channel (centre ± 10 MHz) is allowed when one rule fully covers its
/// occupied bandwidth. When several rules cover the same channel, the most
/// permissive limits win: the widest bandwidth, the highest power and a
/// restriction flag only if every covering rule carries it.
fn channels_for_band(rules: &[RegRule], band: &str) -> Vec<CountryChannel> {
    const HALF_WIDTH_MHZ: f64 = 10.0;
    let mut out = Vec::new();
    for (channel, frequency_mhz) in standard_channels(band) {
        let lo = frequency_mhz - HALF_WIDTH_MHZ;
        let hi = frequency_mhz + HALF_WIDTH_MHZ;
        let covering: Vec<&RegRule> = rules
            .iter()
            .filter(|r| r.start_mhz <= lo + EPS && r.end_mhz >= hi - EPS)
            .collect();
        if covering.is_empty() {
            continue;
        }
        let mut max_bandwidth_mhz = 0.0f64;
        let mut max_power_dbm = f64::MIN;
        let mut dfs = true;
        let mut no_ir = true;
        let mut no_ofdm = true;
        for rule in covering {
            max_bandwidth_mhz = max_bandwidth_mhz.max(rule.max_bandwidth_mhz);
            max_power_dbm = max_power_dbm.max(rule.max_power_dbm);
            dfs &= rule.dfs;
            no_ir &= rule.no_ir;
            no_ofdm &= rule.no_ofdm;
        }
        out.push(CountryChannel {
            channel,
            frequency_mhz,
            max_bandwidth_mhz,
            max_power_dbm,
            dfs,
            no_ir,
            no_ofdm,
        });
    }
    out
}

/// Channel plan for a country code (`"RU"`, `"DE"`, ...), `"ALL"` for every
/// standard channel, or the world domain (`"00"`) for an unknown/empty code.
pub fn country_channels(country_code: &str) -> CountryChannels {
    let db = regdb();
    let mut countries: Vec<String> = db.keys().cloned().collect();
    countries.sort();

    let requested = country_code.trim().to_ascii_uppercase();
    if requested.is_empty() || requested == "ALL" {
        return CountryChannels {
            code: "ALL".to_string(),
            bands: all_bands(),
            countries,
        };
    }

    let code = if db.contains_key(&requested) {
        requested
    } else if db.contains_key("00") {
        "00".to_string()
    } else {
        return CountryChannels {
            code: "ALL".to_string(),
            bands: all_bands(),
            countries,
        };
    };

    let rules = &db[&code];
    let mut bands = BTreeMap::new();
    for band in [BAND_24, BAND_5, BAND_6] {
        bands.insert(band.to_string(), channels_for_band(rules, band));
    }
    CountryChannels {
        code,
        bands,
        countries,
    }
}

/* ------------------------------------------------------------------ */
/* Tests                                                               */
/* ------------------------------------------------------------------ */

#[cfg(test)]
mod tests {
    use super::*;

    fn numbers(plan: &CountryChannels, band: &str) -> Vec<u32> {
        plan.bands
            .get(band)
            .map(|list| list.iter().map(|c| c.channel).collect())
            .unwrap_or_default()
    }

    /// Standard 5 GHz channels (36–64, 100–144, 149–177 every 4) filtered by ranges.
    fn expected_5(parts: &[(u32, u32)]) -> Vec<u32> {
        [36..=64u32, 100..=144, 149..=177]
            .into_iter()
            .flat_map(|r| r.step_by(4))
            .filter(|ch| parts.iter().any(|(lo, hi)| ch >= lo && ch <= hi))
            .collect()
    }

    #[test]
    fn update_validation_rejects_non_regdb_data() {
        assert!(prepare_update(b"<html><body>404 Not Found</body></html>").is_err());

        let mut text = String::new();
        let per_country = MIN_REGDB_RULES.div_ceil(MIN_REGDB_COUNTRIES);
        for i in 0..MIN_REGDB_COUNTRIES {
            text.push_str(&format!("country {i:02}: test\n"));
            for _ in 0..per_country {
                text.push_str("(2402 - 2482 @ 40), (20)\n");
            }
        }
        let update = prepare_update(text.as_bytes()).unwrap();
        assert_eq!(update.countries, MIN_REGDB_COUNTRIES);
        assert!(update.rules >= MIN_REGDB_RULES);
    }

    #[test]
    fn database_parses() {
        let db = regdb();
        assert_eq!(db.len(), 182);
        let total: usize = db.values().map(|rules| rules.len()).sum();
        assert_eq!(total, 1016);
        assert!(db.contains_key("RU"));
        assert!(db.contains_key("US"));
        assert!(db.contains_key("DE"));
        assert!(db.contains_key("JP"));
        assert!(db.contains_key("00"));
    }

    #[test]
    fn rule_fields_and_flags() {
        let db = regdb();
        let ru = &db["RU"];
        assert_eq!(ru.len(), 5); // 2.4 + two 5 GHz ranges + 6 GHz + 60 GHz
        let first = &ru[0];
        assert!((first.start_mhz - 2400.0).abs() < EPS);
        assert!((first.end_mhz - 2483.5).abs() < EPS);
        assert!((first.max_bandwidth_mhz - 40.0).abs() < EPS);
        assert!((first.max_power_dbm - 20.0).abs() < EPS); // 100 mW
        assert!(!first.dfs && !first.no_ir);

        let de = &db["DE"];
        let dfs = de
            .iter()
            .find(|r| (r.start_mhz - 5250.0).abs() < EPS)
            .expect("DE 5250 rule");
        assert!(dfs.dfs);
        assert!(dfs.no_outdoor);
        assert!(dfs.auto_bw);
        assert!((dfs.max_power_dbm - 20.0).abs() < EPS); // 100 mW

        let us_6g = db["US"]
            .iter()
            .find(|r| (r.start_mhz - 5925.0).abs() < EPS && (r.end_mhz - 7125.0).abs() < EPS)
            .expect("US 6 GHz rule");
        assert!(us_6g.no_outdoor && us_6g.no_ir);
        assert!((us_6g.max_bandwidth_mhz - 320.0).abs() < EPS);
        assert!((us_6g.max_power_dbm - 12.0).abs() < EPS);
    }

    #[test]
    fn ru_channels() {
        let plan = country_channels("ru");
        assert_eq!(plan.code, "RU");
        assert_eq!(numbers(&plan, BAND_24), (1..=13).collect::<Vec<u32>>());
        assert_eq!(
            numbers(&plan, BAND_5),
            expected_5(&[(36, 64), (132, 165)])
        );
        let mut six = vec![2];
        six.extend((0..=23).map(|i| 1 + 4 * i));
        assert_eq!(numbers(&plan, BAND_6), six);
        let c6 = &plan.bands[BAND_6][0];
        assert_eq!((c6.channel, c6.frequency_mhz), (2, 5935.0));
        let c1 = &plan.bands[BAND_6][1];
        assert_eq!((c1.channel, c1.frequency_mhz), (1, 5955.0));
    }

    #[test]
    fn us_channels() {
        let plan = country_channels("US");
        assert_eq!(plan.code, "US");
        assert_eq!(numbers(&plan, BAND_24), (1..=11).collect::<Vec<u32>>());
        assert_eq!(
            numbers(&plan, BAND_5),
            expected_5(&[(36, 64), (100, 144), (149, 165), (173, 177)])
        );
        let six = numbers(&plan, BAND_6);
        assert_eq!(six.len(), 60);
        assert_eq!(six[0], 2);
        assert_eq!(*six.last().unwrap(), 233);
    }

    #[test]
    fn de_jp_channels() {
        let de = country_channels("DE");
        assert_eq!(numbers(&de, BAND_24), (1..=13).collect::<Vec<u32>>());
        assert_eq!(
            numbers(&de, BAND_5),
            expected_5(&[(36, 64), (100, 140), (149, 173)])
        );
        let de6 = numbers(&de, BAND_6);
        assert_eq!(de6, (0..=23).map(|i| 1 + 4 * i).collect::<Vec<u32>>());

        let jp = country_channels("JP");
        assert_eq!(numbers(&jp, BAND_24), (1..=14).collect::<Vec<u32>>());
        assert_eq!(
            numbers(&jp, BAND_5),
            expected_5(&[(36, 64), (100, 144)])
        );
        let mut jp6 = vec![2];
        jp6.extend((0..=23).map(|i| 1 + 4 * i));
        assert_eq!(numbers(&jp, BAND_6), jp6);

        // 6 GHz channel 233 is the top of the band: 7115 MHz.
        let us = country_channels("US");
        let top = us.bands[BAND_6].last().unwrap();
        assert_eq!((top.channel, top.frequency_mhz), (233, 7115.0));
        // DFS flag on a US 5 GHz channel, absent on a US 2.4 GHz channel.
        let dfs = us.bands[BAND_5].iter().find(|c| c.channel == 52).unwrap();
        assert!(dfs.dfs);
        assert!(!us.bands[BAND_24][0].dfs);
    }

    #[test]
    fn all_world_and_unknown_codes() {
        let all = country_channels("ALL");
        assert_eq!(all.code, "ALL");
        assert_eq!(numbers(&all, BAND_24).len(), 14);
        assert_eq!(numbers(&all, BAND_5).len(), 28);
        assert_eq!(numbers(&all, BAND_6).len(), 60);
        assert_eq!(all.countries.len(), 182);
        assert!(all.countries.contains(&"RU".to_string()));
        assert_eq!(all.countries[0], "00");

        // World domain: 2.4 GHz ch 1-14 (12/13 NO-IR, 14 NO-OFDM), no 6 GHz.
        let world = country_channels("00");
        assert_eq!(numbers(&world, BAND_24), (1..=14).collect::<Vec<u32>>());
        assert_eq!(
            numbers(&world, BAND_5),
            expected_5(&[(36, 64), (100, 144), (149, 165)])
        );
        assert!(numbers(&world, BAND_6).is_empty());

        // Unknown codes fall back to the world regulatory domain.
        let unknown = country_channels("ZZ");
        assert_eq!(unknown.code, "00");
        assert_eq!(numbers(&unknown, BAND_24).len(), 14);
        let empty = country_channels("  ");
        assert_eq!(empty.code, "ALL");
    }
}
