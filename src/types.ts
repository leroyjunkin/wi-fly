export interface AdapterInfo {
  id: string;
  name: string;
  description: string;
  state: string;
  stateCode: number;
  connected: boolean;
  supportedPhys: string[];
  maxGeneration: string;
  maxGenerationRank: number;
}

export interface SpectrumSegment {
  centerMhz: number;
  widthMhz: number;
}

export interface IeInfo {
  id: number;
  extId: number | null;
  name: string;
  length: number;
  hex: string;
}

/** Decoded Information Element tree node (Wireshark / LizardSystems style). */
export interface IeTreeNode {
  label: string;
  children: IeTreeNode[];
  hex: string | null;
  /** Half-open `[start, end)` byte range inside `NetworkInfo.rawBytes`. */
  byteRange?: [number, number] | null;
  /** Inclusive LSB-first `[first, last]` bit span relative to `byteRange[0]`. */
  bitRange?: [number, number] | null;
}

export interface NetworkInfo {
  bssid: string;
  ssid: string;
  hidden: boolean;
  bssType: string;
  vendor: string | null;
  rssi: number;
  quality: number;
  linkQualityRaw: number;
  band: '2.4' | '5' | '6' | string;
  channel: number;
  frequencyMhz: number;
  centerFrequencyMhz: number;
  segments: SpectrumSegment[];
  width: string;
  widthMhz: number;
  generation: string;
  standard: string;
  generationRank: number;
  phyType: string;
  security: string;
  securityLabel: string;
  securityCategory: string;
  securityRank: number;
  enterprise: boolean;
  pmf: string;
  akmSuites: string[];
  cipherSuites: string[];
  features: string[];
  beaconIntervalTu: number;
  beaconIntervalMs: number;
  /** Received beacon frames (Linux monitor/airodump-ng) or accumulated scan discoveries (Windows). */
  beacons?: number | null;
  capabilityFlags: string[];
  ratesMbps: number[];
  maxRateMbps: number;
  country: string | null;
  inRegDomain: boolean;
  stationCount: number | null;
  channelUtilization: number | null;
  availableCapacity: number | null;
  ieCount: number;
  ieTotalBytes: number;
  ies: IeInfo[];
  ieTree: IeTreeNode[];
  /** Raw Information Elements bytes (id + length + payload of every IE, back to back). */
  rawBytes?: number[];
  wpsSupported: boolean;
  wpsVersion: string | null;
  wpsConfigMethods: string | null;
  deviceName: string | null;
  deviceModelName: string | null;
  deviceModelNumber: string | null;
  deviceManufacturer: string | null;
  maxStreams: number;
  isLaa: boolean;

  /* Decoration added by the scanner hook (not sent by Rust). */
  firstSeenAt?: number;
  lastSeenAt?: number;
  seenCount?: number;
  /** Missing from the latest scan — kept in the list until cleared or expired. */
  offline?: boolean;
  offlineSince?: number;
  /** Consecutive scans in which the BSSID was not reported (USB adapters return results in chunks). */
  missedScans?: number;
}

export interface ScanResult {
  networks: NetworkInfo[];
  adapter: AdapterInfo;
  timestampMs: number;
  scanOk: boolean;
  warning: string | null;
}

export interface ConnectionInfo {
  adapterId: string;
  connected: boolean;
  state: string;
  stateCode: number;
  ssid: string | null;
  bssid: string | null;
  profileName: string | null;
  signalQuality: number;
  rssiDbm: number | null;
  rxRateMbps: number | null;
  txRateMbps: number | null;
  phyType: string | null;
  authAlgorithm: string | null;
  cipherAlgorithm: string | null;
  securityEnabled: boolean;
  oneXEnabled: boolean;
  bssType: string | null;
  network: NetworkInfo | null;
  timestampMs: number;
}

export interface ConnectionSample {
  t: number;
  rssi: number;
  quality: number;
  rx: number | null;
  tx: number | null;
}

export type StatStandard = 'a' | 'b' | 'g' | 'n' | 'ac' | 'ax' | 'be';

/** One PHY or MAC counter row of the Wireless statistics table. */
export interface StatCounterRow {
  id: string;
  name: string;
  description: string;
  values: Record<StatStandard, number>;
  total: number;
}

/** Counter snapshot. Only the browser demo produces it (null in Tauri). */
export interface StatisticsSnapshot {
  timestampMs: number;
  phy: StatCounterRow[];
  mac: StatCounterRow[];
}

/** Client station captured by airodump-ng (Monitor Mode, Linux). */
export interface StationInfo {
  mac: string;
  vendor: string | null;
  bssid: string | null;
  ssid: string | null;
  pwr: number;
  rate: string;
  lost: number;
  frames: number;
  probed: string[];
  channel: number | null;
}

export interface SnapshotPayload {
  app: 'wifly' | 'spectra';
  version: 1;
  capturedAt: number;
  adapterName: string | null;
  networks: NetworkInfo[];
}

export interface DetailState {
  snapshot: NetworkInfo;
  capturedAt: number;
  history: { t: number; rssi: number; quality: number }[];
  neighbors: NetworkInfo[];
  refreshing: boolean;
  error: string | null;
  updated: boolean;
}

export type ThemeMode = 'dark' | 'light' | 'system';
export type NavStyle = 'compact' | 'tabs';
export type RowDensity = 'compact' | 'normal';
export type ChartLayout = 'horizontal' | 'vertical';
export type ChartWindowMin = 1 | 3 | 5 | 10 | 15;
export type AchievableMode = 'ap' | 'client';
/** Signal strength indicator in the table / phone cards. */
export type SignalDisplayStyle = 'bars' | 'progress';

/** A BSSID hidden from scanning results, counters and charts. */
export interface IgnoredNetwork {
  bssid: string;
  ssid: string;
  hidden?: boolean;
}

export interface Settings {
  /* Appearance & navigation */
  /** UI language: "auto" (system) or a locale code from src/locales/*.json. */
  language: string;
  theme: ThemeMode;
  navStyle: NavStyle;
  animations: boolean;
  rowDensity: RowDensity;
  signalStyle: SignalDisplayStyle;

  /* Intervals */
  intervalSec: number;
  paused: boolean;
  intervalConnectionSec: number;
  intervalStatsSec: number;
  intervalChartSec: number;

  /* Network list */
  pinConnected: boolean;
  autoRemoveMissing: boolean;
  expireMinutes: number;
  /** Locally ignored networks (blacklist): excluded from the list, counters and charts. */
  ignoredNetworks: IgnoredNetwork[];

  /* Charts & spectrum */
  chartWindowMin: ChartWindowMin;
  fillSelectedDome: boolean;
  spectrumMask: boolean;
  chartLayout: ChartLayout;
  /** Channel plan country: "auto" (Country IE from the air), "ALL", or a regdb code. */
  country: string;

  /* Rates & SNR */
  noiseLevelDbm: number;
  achievableMode: AchievableMode;
  rxStreams: number;
  txStreams: number;
}

export type TabId = 'scanner' | 'connection' | 'stats' | 'stations';

export type ScannerSubTab = 'graphs' | 'details' | 'ies';

/** Spectrum chart bands: 2.4 GHz, 5 GHz, 6 GHz. */
export type GraphBand = '24' | '5' | '6';

/** Channel Graphs header switcher: all three charts or one band. */
export type GraphMode = 'all' | GraphBand;

/** One allowed 20 MHz 802.11 channel from wireless-regdb for a country. */
export interface CountryChannel {
  channel: number;
  frequencyMhz: number;
  maxBandwidthMhz: number;
  maxPowerDbm: number;
  dfs: boolean;
  noIr: boolean;
  noOfdm: boolean;
}

export type CountryBandKey = '2.4' | '5' | '6';

/** Channel plan returned by `get_country_channels`. */
export interface CountryChannels {
  /** Plan actually applied: "ALL", a country code from the database, or "00" (world). */
  code: string;
  /** Allowed channels per band, ordered by frequency. */
  bands: Record<CountryBandKey, CountryChannel[]>;
  /** Every country code available in the embedded wireless-regdb, sorted. */
  countries: string[];
}

export type ToastTone = 'success' | 'info' | 'error';

export interface ToastMessage {
  id: number;
  tone: ToastTone;
  title: string;
  text?: string;
}
