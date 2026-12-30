/**
 * Demo backend used ONLY in a plain browser (never inside Tauri).
 * It produces realistic Wi-Fi scan data so the whole interface — spectrum,
 * sorting, statistics, connection charts and details — can be previewed and
 * tested without a Wi-Fi adapter or Windows location permission.
 */
import type {
  AdapterInfo,
  ConnectionInfo,
  CountryChannel,
  CountryChannels,
  IeInfo,
  IeTreeNode,
  NetworkInfo,
  ScanResult,
  SpectrumSegment,
  StationInfo,
  StatCounterRow,
  StatStandard,
  StatisticsSnapshot,
} from '../types';
import { localizeBackendValue, t, type TranslationKey } from '../lib/i18n';
import {
  MOCK_REGDB,
  MOCK_REGDB_ALL,
  MOCK_REGDB_COUNTRIES,
  type MockRegPlan,
} from './regdb.generated';

type Band = '2.4' | '5' | '6';

interface SecDef {
  security: string;
  securityLabel: string;
  securityCategory: string;
  securityRank: number;
  enterprise: boolean;
  pmf: string;
  akmSuites: string[];
  cipherSuites: string[];
}

const SEC: Record<string, SecDef> = {
  open: {
    security: 'Open',
    securityLabel: 'Открытая сеть (без шифрования)',
    securityCategory: 'open',
    securityRank: 0,
    enterprise: false,
    pmf: 'Нет',
    akmSuites: [],
    cipherSuites: [],
  },
  wep: {
    security: 'WEP',
    securityLabel: 'WEP (устаревшее шифрование)',
    securityCategory: 'wep',
    securityRank: 1,
    enterprise: false,
    pmf: 'Нет',
    akmSuites: [],
    cipherSuites: ['WEP-40/104'],
  },
  wpa: {
    security: 'WPA',
    securityLabel: 'WPA-Personal (TKIP)',
    securityCategory: 'wpa',
    securityRank: 2,
    enterprise: false,
    pmf: 'Нет',
    akmSuites: ['PSK'],
    cipherSuites: ['TKIP'],
  },
  'wpa-wpa2': {
    security: 'WPA/WPA2',
    securityLabel: 'WPA2 + WPA (режим совместимости)',
    securityCategory: 'wpa-wpa2',
    securityRank: 3,
    enterprise: false,
    pmf: 'Нет',
    akmSuites: ['PSK'],
    cipherSuites: ['TKIP', 'CCMP-128'],
  },
  wpa2: {
    security: 'WPA2',
    securityLabel: 'WPA2-Personal (PSK / SHA256)',
    securityCategory: 'wpa2',
    securityRank: 4,
    enterprise: false,
    pmf: 'Поддерживается',
    akmSuites: ['PSK', 'PSK-SHA256'],
    cipherSuites: ['CCMP-128'],
  },
  'wpa2-ent': {
    security: 'WPA2',
    securityLabel: 'WPA2-Enterprise (802.1X)',
    securityCategory: 'wpa2',
    securityRank: 4,
    enterprise: true,
    pmf: 'Поддерживается',
    akmSuites: ['802.1X', '802.1X-SHA256'],
    cipherSuites: ['CCMP-128'],
  },
  'wpa2-wpa3': {
    security: 'WPA3/WPA2',
    securityLabel: 'WPA3-Personal (SAE) + WPA2 (переходный режим)',
    securityCategory: 'wpa2-wpa3',
    securityRank: 6,
    enterprise: false,
    pmf: 'Поддерживается',
    akmSuites: ['SAE', 'PSK'],
    cipherSuites: ['CCMP-128'],
  },
  wpa3: {
    security: 'WPA3',
    securityLabel: 'WPA3-Personal (SAE)',
    securityCategory: 'wpa3',
    securityRank: 7,
    enterprise: false,
    pmf: 'Обязательно',
    akmSuites: ['SAE', 'SAE-EXT-KEY'],
    cipherSuites: ['CCMP-128', 'GCMP-256'],
  },
  'wpa3-ent': {
    security: 'WPA3 Ent',
    securityLabel: 'WPA3-Enterprise (802.1X-SHA256/384)',
    securityCategory: 'wpa3',
    securityRank: 7,
    enterprise: true,
    pmf: 'Обязательно',
    akmSuites: ['802.1X-SHA256', '802.1X-SHA384'],
    cipherSuites: ['CCMP-128', 'GCMP-256'],
  },
  owe: {
    security: 'OWE',
    securityLabel: 'Enhanced Open (OWE)',
    securityCategory: 'owe',
    securityRank: 5,
    enterprise: false,
    pmf: 'Обязательно',
    akmSuites: ['OWE'],
    cipherSuites: ['CCMP-128'],
  },
  'wpa3-ent-192': {
    security: 'WPA3 Ent 192',
    securityLabel: 'WPA3-Enterprise 192-bit (GCMP-256)',
    securityCategory: 'wpa3-ent-192',
    securityRank: 8,
    enterprise: true,
    pmf: 'Обязательно',
    akmSuites: ['802.1X-Suite-B-192'],
    cipherSuites: ['GCMP-256'],
  },
};

interface Def {
  ssid: string;
  bssid: string;
  vendor: string | null;
  rssi: number;
  band: Band;
  channel: number;
  width: string;
  widthMhz: number;
  segs: Array<[centerChannel: number, widthMhz: number]>;
  rank: number;
  sec: string;
  maxRate: number;
  stations?: number | null;
  util?: number | null;
  hidden?: boolean;
  country?: string;
}

const CONNECTED_BSSID = '24:a4:3c:0f:5e:01';

const DEFS: Def[] = [
  // ---- 2.4 GHz -----------------------------------------------------------
  { ssid: 'Keenetic-4410', bssid: '50:ff:20:44:10:24', vendor: 'Keenetic', rssi: -52, band: '2.4', channel: 11, width: '40', widthMhz: 40, segs: [[9, 40]], rank: 6, sec: 'wpa3', maxRate: 574, stations: 5, util: 28 },
  { ssid: 'TP-Link_A4F2', bssid: '50:c7:bf:a4:f2:10', vendor: 'TP-Link', rssi: -58, band: '2.4', channel: 6, width: '20', widthMhz: 20, segs: [[6, 20]], rank: 4, sec: 'wpa2', maxRate: 300, stations: 3, util: 32 },
  { ssid: 'iPhone-Мария', bssid: '7c:d1:c3:aa:bb:20', vendor: 'Apple', rssi: -63, band: '2.4', channel: 6, width: '20', widthMhz: 20, segs: [[6, 20]], rank: 6, sec: 'wpa3', maxRate: 574, stations: 1, util: 44 },
  { ssid: 'MTS_Home_2.4', bssid: '50:ff:20:11:aa:01', vendor: 'Keenetic', rssi: -67, band: '2.4', channel: 1, width: '20', widthMhz: 20, segs: [[1, 20]], rank: 5, sec: 'wpa2-wpa3', maxRate: 287, stations: 4, util: 22 },
  { ssid: 'Xiaomi_Router', bssid: '64:cc:2e:aa:01:0b', vendor: 'Xiaomi', rssi: -69, band: '2.4', channel: 11, width: '20', widthMhz: 20, segs: [[11, 20]], rank: 5, sec: 'wpa2-wpa3', maxRate: 867, stations: 6, util: 30 },
  { ssid: 'Guest_Open', bssid: 'f4:f2:6d:00:00:01', vendor: 'TP-Link', rssi: -71, band: '2.4', channel: 1, width: '20', widthMhz: 20, segs: [[1, 20]], rank: 4, sec: 'open', maxRate: 300, stations: 2, util: 12 },
  { ssid: 'DIR-300', bssid: 'c8:be:19:30:01:06', vendor: 'D-Link', rssi: -74, band: '2.4', channel: 6, width: '20', widthMhz: 20, segs: [[6, 20]], rank: 4, sec: 'wpa-wpa2', maxRate: 300, stations: 1, util: 38 },
  { ssid: 'AndroidAP_7F2C', bssid: '52:54:00:aa:bb:cc', vendor: 'Realtek', rssi: -77, band: '2.4', channel: 6, width: '40', widthMhz: 40, segs: [[8, 40]], rank: 5, sec: 'wpa2', maxRate: 574, stations: 1, util: 26 },
  { ssid: 'Скрытая сеть', bssid: '3c:22:fb:de:ad:03', vendor: 'Apple', rssi: -78, band: '2.4', channel: 3, width: '20', widthMhz: 20, segs: [[3, 20]], rank: 5, sec: 'wpa2', maxRate: 867, stations: 2, util: 15, hidden: true },
  { ssid: 'SmartHome-IoT', bssid: 'ec:fa:bc:10:20:09', vendor: 'Espressif', rssi: -80, band: '2.4', channel: 9, width: '20', widthMhz: 20, segs: [[9, 20]], rank: 1, sec: 'wpa2', maxRate: 72, stations: 12, util: 19 },
  { ssid: 'MikroTik-2G', bssid: '48:8f:5a:2c:01:0d', vendor: 'MikroTik', rssi: -82, band: '2.4', channel: 13, width: '20', widthMhz: 20, segs: [[13, 20]], rank: 3, sec: 'wpa', maxRate: 54, stations: 1, util: 8 },
  { ssid: 'D-Link_Print', bssid: '00:1e:58:00:00:06', vendor: 'D-Link', rssi: -85, band: '2.4', channel: 1, width: '20', widthMhz: 20, segs: [[1, 20]], rank: 3, sec: 'wep', maxRate: 54, stations: null, util: null },

  // ---- 5 GHz -------------------------------------------------------------
  { ssid: 'WiFly-Lab-5G', bssid: CONNECTED_BSSID, vendor: 'Ubiquiti', rssi: -48, band: '5', channel: 36, width: '80', widthMhz: 80, segs: [[42, 80]], rank: 6, sec: 'wpa3', maxRate: 1201, stations: 7, util: 18 },
  { ssid: 'TP-Link_BE9500', bssid: '50:c7:bf:be:95:01', vendor: 'TP-Link', rssi: -55, band: '5', channel: 36, width: '160+80', widthMhz: 240, segs: [[50, 160], [155, 80]], rank: 7, sec: 'wpa3', maxRate: 4324, stations: 9, util: 22 },
  { ssid: 'Starlink', bssid: 'd4:3a:2c:00:00:95', vendor: null, rssi: -58, band: '5', channel: 149, width: '80', widthMhz: 80, segs: [[155, 80]], rank: 6, sec: 'wpa3', maxRate: 1201, stations: 3, util: 16 },
  { ssid: 'Keenetic-4410-5G', bssid: '50:ff:20:44:10:25', vendor: 'Keenetic', rssi: -59, band: '5', channel: 52, width: '160', widthMhz: 160, segs: [[50, 160]], rank: 6, sec: 'wpa3', maxRate: 2402, stations: 6, util: 14 },
  { ssid: 'MTS_Home_5G', bssid: '50:ff:20:11:aa:02', vendor: 'Keenetic', rssi: -61, band: '5', channel: 44, width: '80', widthMhz: 80, segs: [[42, 80]], rank: 6, sec: 'wpa2-wpa3', maxRate: 1201, stations: 5, util: 25 },
  { ssid: 'Beeline_5G_Plus', bssid: '8c:fd:f0:24:01:64', vendor: null, rssi: -64, band: '5', channel: 100, width: '240', widthMhz: 240, segs: [[106, 240]], rank: 7, sec: 'wpa3', maxRate: 4324, stations: 4, util: 18 },
  { ssid: '6G-Backhaul', bssid: '64:d1:54:06:01:65', vendor: 'MikroTik', rssi: -65, band: '6', channel: 101, width: '80', widthMhz: 80, segs: [[103, 80]], rank: 6, sec: 'wpa3-ent', maxRate: 2402, stations: 2, util: 13 },
  { ssid: 'Gov-6G-Secure', bssid: '00:1b:21:19:20:85', vendor: 'Cisco', rssi: -67, band: '6', channel: 133, width: '80', widthMhz: 80, segs: [[135, 80]], rank: 7, sec: 'wpa3-ent-192', maxRate: 4324, stations: 5, util: 15 },
  // moved to 6 GHz group below (kept here in code order only for readability of band data)
  { ssid: 'Office-AC', bssid: '00:0b:86:10:00:64', vendor: 'Aruba', rssi: -66, band: '5', channel: 100, width: '80', widthMhz: 80, segs: [[106, 80]], rank: 5, sec: 'wpa2-ent', maxRate: 867, stations: 24, util: 52 },
  { ssid: 'Corp-Guest', bssid: '00:0b:86:10:00:78', vendor: 'Aruba', rssi: -68, band: '5', channel: 120, width: '80', widthMhz: 80, segs: [[122, 80]], rank: 6, sec: 'wpa3-ent', maxRate: 1201, stations: 15, util: 37 },
  { ssid: 'CityLink-AC', bssid: '9c:3d:cf:80:80:28', vendor: 'Netgear', rssi: -70, band: '5', channel: 40, width: '80+80', widthMhz: 160, segs: [[42, 80], [155, 80]], rank: 5, sec: 'wpa2', maxRate: 867, stations: 2, util: 20 },
  { ssid: 'City_Free_WiFi', bssid: 'd8:c7:c8:11:22:24', vendor: 'Aruba', rssi: -72, band: '5', channel: 36, width: '80', widthMhz: 80, segs: [[42, 80]], rank: 5, sec: 'owe', maxRate: 867, stations: 8, util: 34 },
  { ssid: 'Guest-5', bssid: 'c8:be:19:30:01:75', vendor: 'D-Link', rssi: -73, band: '5', channel: 116, width: '40', widthMhz: 40, segs: [[118, 40]], rank: 5, sec: 'wpa2', maxRate: 867, stations: 3, util: 21 },
  { ssid: 'XfinityWiFi', bssid: '00:40:96:aa:12:3c', vendor: 'Cisco', rssi: -75, band: '5', channel: 60, width: '160', widthMhz: 160, segs: [[50, 160]], rank: 6, sec: 'open', maxRate: 1201, stations: 6, util: 29 },
  { ssid: 'Home_5G_2', bssid: '44:94:fc:01:02:40', vendor: 'Netgear', rssi: -79, band: '5', channel: 64, width: '80', widthMhz: 80, segs: [[58, 80]], rank: 5, sec: 'wpa2', maxRate: 867, stations: 2, util: 27 },
  { ssid: 'TP-Link_5G_Ext', bssid: '50:c7:bf:77:88:99', vendor: 'TP-Link', rssi: -81, band: '5', channel: 157, width: '20', widthMhz: 20, segs: [[157, 20]], rank: 4, sec: 'wpa2', maxRate: 300, stations: 1, util: 7 },
  { ssid: 'IoT-Hub-5', bssid: '24:0a:c4:00:05:a5', vendor: 'Espressif', rssi: -83, band: '5', channel: 165, width: '20', widthMhz: 20, segs: [[165, 20]], rank: 4, sec: 'wpa2', maxRate: 144, stations: 4, util: 6 },

  // ---- 6 GHz -------------------------------------------------------------
  { ssid: 'WiFly-Lab-WiFi7', bssid: '24:a4:3c:07:07:01', vendor: 'Ubiquiti', rssi: -43, band: '6', channel: 69, width: '320', widthMhz: 320, segs: [[63, 320]], rank: 7, sec: 'wpa3', maxRate: 5765, stations: 4, util: 9 },
  { ssid: 'WiFly-Lab-6E', bssid: '24:a4:3c:0f:6e:01', vendor: 'Ubiquiti', rssi: -50, band: '6', channel: 37, width: '160', widthMhz: 160, segs: [[47, 160]], rank: 6, sec: 'wpa3', maxRate: 2402, stations: 3, util: 9 },
  { ssid: '6G-Mesh-Backup', bssid: '24:a4:3c:0f:6e:02', vendor: 'Ubiquiti', rssi: -62, band: '6', channel: 37, width: '160+160', widthMhz: 320, segs: [[47, 160], [143, 160]], rank: 7, sec: 'wpa3', maxRate: 4324, stations: 2, util: 11 },
  { ssid: '6E-Guest', bssid: '50:c7:bf:06:00:05', vendor: 'TP-Link', rssi: -72, band: '6', channel: 5, width: '20', widthMhz: 20, segs: [[5, 20]], rank: 6, sec: 'wpa2-wpa3', maxRate: 574, stations: 1, util: 5 },
  { ssid: '6GHz-Mesh', bssid: '24:a4:3c:0f:6e:95', vendor: 'Ubiquiti', rssi: -70, band: '6', channel: 149, width: '160', widthMhz: 160, segs: [[143, 160]], rank: 6, sec: 'wpa3', maxRate: 2402, stations: 2, util: 10 },
  { ssid: 'Скрытая сеть', bssid: '24:a4:3c:0f:6e:ff', vendor: 'Ubiquiti', rssi: -76, band: '6', channel: 21, width: '40', widthMhz: 40, segs: [[23, 40]], rank: 6, sec: 'wpa3', maxRate: 574, stations: null, util: null, hidden: true },
  // Locally administered MAC (second hex digit = 2) with no OUI vendor.
  { ssid: 'Mobile-Hotspot-5G', bssid: '02:11:22:33:44:55', vendor: null, rssi: -73, band: '5', channel: 149, width: '80', widthMhz: 80, segs: [[155, 80]], rank: 5, sec: 'wpa2', maxRate: 867, stations: 2, util: 18 },
];

// The two 6 GHz entries above that were listed among 5 GHz entries must not
// break band grouping – every Def already carries its true `band`.

const MOCK_ADAPTER: AdapterInfo = {
  id: '{fa22b3d6-c03a-4c82-ba12-555ab20b35ef}',
  name: 'MediaTek Wi-Fi 6/6E Wireless USB LAN Card',
  description: 'MediaTek Wi-Fi 6/6E Wireless USB LAN Card',
  state: t('data.backend.connected'),
  stateCode: 1,
  connected: true,
  supportedPhys: [
    '802.11b',
    '802.11a/g',
    '802.11n (Wi-Fi 4)',
    '802.11ac (Wi-Fi 5)',
    '802.11ax (Wi-Fi 6/6E)',
  ],
  maxGeneration: 'Wi-Fi 6/6E',
  maxGenerationRank: 6,
};

/* ------------------------------------------------------------------ */
/* Pure builders                                                       */
/* ------------------------------------------------------------------ */

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function channelToFrequency(band: Band, channel: number): number {
  if (band === '2.4') return channel === 14 ? 2484 : 2407 + channel * 5;
  if (band === '5') return 5000 + channel * 5;
  return channel === 2 ? 5935 : 5950 + channel * 5;
}

function buildSegments(def: Def): SpectrumSegment[] {
  return def.segs.map(([centerChannel, widthMhz]) => ({
    centerMhz: channelToFrequency(def.band, centerChannel),
    widthMhz,
  }));
}

function genInfo(rank: number, band: Band): { generation: string; standard: string; phyType: string } {
  switch (rank) {
    case 7:
      return { generation: 'Wi-Fi 7', standard: '802.11be', phyType: 'EHT' };
    case 6:
      return {
        generation: band === '6' ? 'Wi-Fi 6E' : 'Wi-Fi 6',
        standard: '802.11ax',
        phyType: 'HE',
      };
    case 5:
      return { generation: 'Wi-Fi 5', standard: '802.11ac', phyType: 'VHT' };
    case 4:
      return { generation: 'Wi-Fi 4', standard: '802.11n', phyType: 'HT' };
    case 3:
      return { generation: '802.11g', standard: '802.11g', phyType: 'ERP' };
    case 2:
      return { generation: '802.11a', standard: '802.11a', phyType: 'OFDM' };
    default:
      return { generation: '802.11b', standard: '802.11b', phyType: 'HR-DSSS' };
  }
}

function hexOf(bytes: number[]): string {
  return bytes.map((b) => (b & 0xff).toString(16).padStart(2, '0')).join('');
}

function asciiBytes(text: string): number[] {
  return Array.from(new TextEncoder().encode(text));
}

const CIPHER_ID: Record<string, number> = {
  'WEP-40': 1,
  'TKIP': 2,
  'CCMP-128': 4,
  'WEP-104': 5,
  'GCMP-128': 8,
  'GCMP-256': 9,
};

const AKM_ID: Record<string, number> = {
  '802.1X': 1,
  'PSK': 2,
  'FT-802.1X': 3,
  'FT-PSK': 4,
  '802.1X-SHA256': 5,
  'PSK-SHA256': 6,
  'SAE': 8,
  'FT-SAE': 9,
  '802.1X-Suite-B': 11,
  '802.1X-Suite-B-192': 12,
  '802.1X-SHA384': 13,
  'OWE': 18,
  'PSK-SHA384': 20,
  'SAE-EXT-KEY': 24,
  'FT-SAE-EXT-KEY': 25,
};

function rsnBytes(sec: SecDef): number[] {
  const ciphers = sec.cipherSuites.filter((c) => CIPHER_ID[c] != null);
  const akms = sec.akmSuites.filter((a) => AKM_ID[a] != null);
  const group = ciphers[0] ?? 'CCMP-128';
  const pairwise = ciphers.length > 1 ? ciphers.slice(1) : ciphers;
  const bytes: number[] = [1, 0];
  bytes.push(0x00, 0x0f, 0xac, CIPHER_ID[group] ?? 4);
  bytes.push(pairwise.length & 0xff, 0);
  for (const c of pairwise) bytes.push(0x00, 0x0f, 0xac, CIPHER_ID[c] ?? 4);
  bytes.push(akms.length & 0xff, 0);
  for (const a of akms) bytes.push(0x00, 0x0f, 0xac, AKM_ID[a] ?? 2);
  const caps = sec.pmf === 'Обязательно' ? 0x00c0 : sec.pmf === 'Поддерживается' ? 0x0080 : 0x0000;
  bytes.push(caps & 0xff, (caps >> 8) & 0xff);
  return bytes;
}

function buildIes(def: Def, sec: SecDef, stationCount: number | null, util: number | null): IeInfo[] {
  const ies: IeInfo[] = [];
  const add = (id: number, name: string, bytes: number[], extId: number | null = null) => {
    ies.push({ id, extId, name, length: bytes.length, hex: hexOf(bytes) });
  };

  const ssidText = def.hidden ? '' : def.ssid;
  add(0, 'SSID', asciiBytes(ssidText));
  add(1, 'Supported Rates', [0x82, 0x84, 0x8b, 0x96, 0x24, 0x30, 0x48, 0x6c]);
  if (def.band === '2.4') add(3, 'DS Parameter Set', [def.channel]);
  add(7, 'Country', [0x52, 0x55, 0x20, 0x20, 0x20, 0x20, 0x20, 0x01, 0x0d, 0x14]);

  if (stationCount != null && util != null) {
    const avail = Math.max(0, 8192 - util * 60 - (stationCount * 40));
    add(11, 'BSS Load', [stationCount & 0xff, (stationCount >> 8) & 0xff, util, avail & 0xff, (avail >> 8) & 0xff]);
  }

  if (sec.securityCategory !== 'open' && sec.securityCategory !== 'wep') {
    add(48, 'RSN (WPA2/WPA3)', rsnBytes(sec));
    if (sec.securityCategory === 'wpa-wpa2' || sec.securityCategory === 'wpa') {
      const vendor = [0x00, 0x50, 0xf2, 0x01, 0x01, 0x00, 0x00, 0x50, 0xf2, 0x02, 0x01, 0x00, 0x00, 0x50, 0xf2, 0x02, 0x01, 0x00, 0x00, 0x50, 0xf2, 0x01, 0x00, 0x00];
      add(221, 'Vendor: WPA', vendor);
    }
  }

  if (def.rank >= 4) {
    add(45, 'HT Capabilities', [0x2d, 0x00, 0x17, 0xff, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
    add(61, 'HT Operation', [def.channel, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
  }
  if (def.rank >= 5) {
    add(191, 'VHT Capabilities', [0x33, 0x80, 0xff, 0x0a, 0x80, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
    const code = def.width === '80+80' ? 3 : def.width === '160' || def.width === '160+80' || def.width === '160+160' ? 2 : def.width === '80' || def.width === '240' ? 1 : 0;
    const seg0 = def.segs[0]?.[0] ?? 0;
    const seg1 = def.segs[1]?.[0] ?? 0;
    add(192, 'VHT Operation', [code, seg0, seg1, 0x00, 0x00, 0x00, 0x00, 0x00]);
  }
  if (def.rank >= 6) {
    add(255, 'HE Capabilities', [0x23, 0x0e, 0x19, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00], 35);
    const params = [0x00, 0x00, 0x02, 0x00, 0x00];
    const seg0 = def.segs[0]?.[0] ?? 0;
    const bytes = [...params, 0x00, 0x00, seg0, 0x00, 0x00, 0x00];
    if (def.band === '6') bytes.push(0x00, 0x0d, 0x00);
    add(255, 'HE Operation', [0x24, ...bytes], 36);
    if (def.band === '6') {
      add(255, 'HE 6 GHz Band Capabilities', [0x3b, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00], 59);
    }
  }
  if (def.rank >= 7) {
    add(255, 'EHT Capabilities', [0x6c, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00], 108);
    const code = def.width === '320' ? 4 : def.width === '240' ? 5 : def.width === '160+80' ? 6 : def.width === '160+160' ? 7 : def.width === '160' ? 3 : def.width === '80' ? 2 : 1;
    const seg0 = def.segs[0]?.[0] ?? 0;
    const seg1 = def.segs[1]?.[0] ?? 0;
    add(255, 'EHT Operation', [0x6a, 0x01, 0x00, 0x00, 0x00, 0x00, code, seg0, seg1], 106);
  }

  add(221, 'Vendor: WMM', [0x00, 0x50, 0xf2, 0x02, 0x01, 0x01, 0x80, 0x00, 0x00, 0x50, 0xf2, 0x02, 0x01, 0x00, 0x00, 0x50, 0xf2, 0x02]);
  add(127, 'Extended Capabilities', [0x04, 0x00, 0x0a, 0x02, 0x00, 0x00, 0x00, 0x40]);
  return ies;
}

function hexBytes(hex: string): number[] {
  const clean = hex.replace(/[^0-9a-f]/gi, '');
  const out: number[] = [];
  for (let i = 0; i + 1 < clean.length; i += 2) out.push(parseInt(clean.slice(i, i + 2), 16));
  return out;
}

function mockField(
  label: string,
  start: number,
  len: number,
  bits: [number, number] | null = null,
): IeTreeNode {
  return {
    label,
    hex: null,
    children: [],
    byteRange: [start, start + len],
    bitRange: bits,
  };
}

/** Mock sub-fields and bit flags for a few common IEs (payload starts after id/len). */
function mockDecodedFields(ie: IeInfo, payload: number[], start: number): IeTreeNode[] {
  const out: IeTreeNode[] = [];
  if (ie.id === 0 && payload.length > 0) {
    const text = payload.map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join('');
    out.push(mockField(`SSID: ${text}`, start, payload.length));
  } else if ((ie.id === 1 || ie.id === 50) && payload.length > 0) {
    payload.forEach((b, idx) => {
      const basic = (b & 0x80) !== 0;
      const rate = ((b & 0x7f) * 0.5).toFixed(1);
      out.push({
        label: `Supported Rate: ${rate} Mbps`,
        hex: (b & 0xff).toString(16).padStart(2, '0'),
        children: [
          mockField(
            `${basic ? '1' : '0'} - Basic: ${basic ? 'Enabled' : 'Disabled'}`,
            start + idx,
            1,
            [7, 7],
          ),
          mockField(
            `Rate: ${b & 0x7f} × 500 kbps = ${rate} Mbps`,
            start + idx,
            1,
            [0, 6],
          ),
        ],
        byteRange: [start + idx, start + idx + 1],
        bitRange: null,
      });
    });
  } else if (ie.id === 3 && payload.length > 0) {
    out.push(mockField(`Current Channel: ${payload[0]}`, start, 1));
    out.push(mockField(`Frequency: ${2407 + payload[0] * 5} MHz`, start, 1));
  } else if (ie.id === 11 && payload.length >= 3) {
    out.push(mockField(`Station Count: ${payload[0] | (payload[1] << 8)}`, start, 2, [0, 15]));
    out.push(mockField(`Channel Utilization: ${payload[2]} / 255`, start + 2, 1));
  } else if (ie.id === 45 && payload.length >= 2) {
    const info = payload[0] | (payload[1] << 8);
    const yn = (v: number) => (v ? 'Supported' : 'Not Supported');
    out.push({
      label: `HT Capabilities Info: 0x${info.toString(16).padStart(4, '0')}`,
      hex: null,
      children: [
        mockField(`${info & 1 ? '1' : '0'} - LDPC Coding Capability: ${yn(info & 1)}`, start, 1, [0, 0]),
        mockField(
          `${info & 2 ? '1' : '0'} - Supported Channel Width Set: ${info & 2 ? '20/40 MHz' : '20 MHz only'}`,
          start,
          1,
          [1, 1],
        ),
        mockField(
          `${(info >> 2) & 3} - SM Power Save: ${['Static', 'Dynamic', 'Reserved', 'Disabled'][(info >> 2) & 3]}`,
          start,
          1,
          [2, 3],
        ),
        mockField(`${info & 16 ? '1' : '0'} - Green Field: ${yn(info & 16)}`, start, 1, [4, 4]),
        mockField(`${info & 32 ? '1' : '0'} - Short GI for 20 MHz: ${yn(info & 32)}`, start, 1, [5, 5]),
        mockField(`${info & 64 ? '1' : '0'} - Short GI for 40 MHz: ${yn(info & 64)}`, start, 1, [6, 6]),
        mockField(`${info & 128 ? '1' : '0'} - Tx STBC: ${yn(info & 128)}`, start, 1, [7, 7]),
        mockField(
          `${(info >> 8) & 3} - Rx STBC: ${['Not supported', '1 spatial stream', '1-2 spatial streams', '1-3 spatial streams'][(info >> 8) & 3]}`,
          start + 1,
          1,
          [0, 1],
        ),
        mockField(`${(info >> 10) & 1} - Reserved (bit 10): ${(info >> 10) & 1}`, start + 1, 1, [2, 2]),
        mockField(
          `${(info >> 11) & 1} - Maximum A-MSDU Length: ${info & 0x800 ? '7935 bytes' : '3839 bytes'}`,
          start + 1,
          1,
          [3, 3],
        ),
        mockField(
          `${(info >> 12) & 1} - DSSS/CCK Mode in 40 MHz: ${info & 0x1000 ? 'Allowed' : 'Not Allowed'}`,
          start + 1,
          1,
          [4, 4],
        ),
        mockField(`${(info >> 14) & 1} - 40 MHz Intolerant: ${yn(info & 0x4000)}`, start + 1, 1, [6, 6]),
      ],
      byteRange: [start, start + 2],
      bitRange: null,
    });
  }
  return out;
}

/** Builds the raw IE buffer and the range-annotated mock IE tree in one pass. */
function buildMockIeInspector(ies: IeInfo[]): { ieTree: IeTreeNode[]; rawBytes: number[] } {
  const rawBytes: number[] = [];
  const ieTree: IeTreeNode[] = ies.map((ie) => {
    const payload = hexBytes(ie.hex);
    const tagStart = rawBytes.length;
    rawBytes.push(ie.id & 0xff, payload.length & 0xff, ...payload);
    const dataStart = tagStart + 2;
    const children: IeTreeNode[] = [
      mockField(`Element ID: ${ie.id}`, tagStart, 1),
      mockField(`Length: ${ie.length}`, tagStart + 1, 1),
    ];
    if (ie.extId != null) {
      children.push(mockField(`Extension ID: ${ie.extId}`, dataStart, 1));
      if (payload.length > 1) {
        children.push(mockField('Data', dataStart + 1, payload.length - 1));
      }
    } else {
      children.push(...mockDecodedFields(ie, payload, dataStart));
    }
    return {
      label: `Tag: ${ie.name} (${ie.id})${ie.extId != null ? ` [Ext ${ie.extId}]` : ''} (${ie.length} bytes)`,
      hex: ie.hex,
      children,
      byteRange: [tagStart, dataStart + payload.length],
      bitRange: null,
    };
  });
  return { ieTree, rawBytes };
}

function buildNetwork(def: Def, rssi: number, stationCount: number | null, util: number | null): NetworkInfo {
  const sec = SEC[def.sec] ?? SEC.open;
  const segments = buildSegments(def);
  const frequencyMhz = channelToFrequency(def.band, def.channel);
  const gen = genInfo(def.rank, def.band);
  const hidden = Boolean(def.hidden);
  const quality = clamp(Math.round((rssi + 100) * 2), 0, 100);
  const rates = Array.from(new Set([6, 9, 12, 18, 24, 36, 48, 54, Math.round(def.maxRate * 10) / 10]))
    .filter((r) => r <= def.maxRate)
    .sort((a, b) => a - b);
  if (!rates.includes(def.maxRate)) rates.push(def.maxRate);

  const features: string[] = [];
  if (def.rank >= 7) features.push('802.11be (EHT)');
  if (def.rank >= 6) features.push('802.11ax (HE)');
  if (def.rank >= 5) features.push('802.11ac (VHT)');
  if (def.rank >= 4) features.push('802.11n (HT)');
  features.push('WMM (QoS)');
  if (def.band === '6') features.push('6 GHz Band Capabilities');
  if (!sec.enterprise && sec.securityCategory !== 'open' && sec.securityCategory !== 'owe') {
    if (def.rank >= 4) features.push('WPS');
    if (def.rank >= 5) features.push('802.11r (FT)');
  }
  if (def.rank >= 5) features.push('802.11k (RRM)', '802.11v (BTM)');
  if (sec.pmf !== 'Нет') features.push('802.11w (PMF capability)');
  if (def.ssid === 'XfinityWiFi') features.push('Hotspot 2.0', 'Interworking');

  const capabilityFlags = ['ESS'];
  if (sec.securityCategory !== 'open') capabilityFlags.push('Privacy');
  capabilityFlags.push('Short Preamble');
  if (def.rank >= 4) capabilityFlags.push('Short Slot Time', 'QoS');
  if (def.rank >= 7) capabilityFlags.push('DSSS-OFDM');

  const ies = buildIes(def, sec, stationCount, util);
  const { ieTree, rawBytes } = buildMockIeInspector(ies);
  const ieTotalBytes = ies.reduce((sum, ie) => sum + ie.length + (ie.extId != null ? 3 : 2), 0);
  const wpsSupported =
    def.rank >= 4 && !sec.enterprise && sec.securityCategory !== 'open' && sec.securityCategory !== 'owe';
  const streams = def.rank >= 4 ? 2 : 1;
  const secondHex = def.bssid.replace(/[^0-9a-f]/gi, '').charAt(1).toLowerCase();
  const isLaa = def.vendor == null && ['2', '6', 'a', 'e'].includes(secondHex);

  return {
    bssid: def.bssid,
    ssid: hidden ? '' : def.ssid,
    hidden,
    bssType: t('data.backend.infrastructure'),
    vendor: def.vendor,
    rssi,
    quality,
    linkQualityRaw: quality,
    band: def.band,
    channel: def.channel,
    frequencyMhz,
    centerFrequencyMhz: segments[0]?.centerMhz ?? frequencyMhz,
    segments,
    width: def.width,
    widthMhz: def.widthMhz,
    generation: gen.generation,
    standard: gen.standard,
    generationRank: def.rank,
    phyType: gen.phyType,
    security: sec.security,
    securityLabel: localizeBackendValue(sec.securityLabel),
    securityCategory: sec.securityCategory,
    securityRank: sec.securityRank,
    enterprise: sec.enterprise,
    pmf: localizeBackendValue(sec.pmf),
    akmSuites: [...sec.akmSuites],
    cipherSuites: [...sec.cipherSuites],
    features,
    beaconIntervalTu: 100,
    beaconIntervalMs: 102,
    capabilityFlags,
    ratesMbps: rates,
    maxRateMbps: def.maxRate,
    country: def.country ?? 'RU',
    inRegDomain: true,
    stationCount,
    channelUtilization: util,
    availableCapacity: stationCount != null && util != null ? Math.max(0, 8192 - util * 60 - stationCount * 40) : null,
    ieCount: ies.length,
    ieTotalBytes,
    ies,
    ieTree,
    rawBytes,
    wpsSupported,
    wpsVersion: wpsSupported ? '1.0' : null,
    wpsConfigMethods: wpsSupported ? 'Label, Display, Push Button, PIN' : null,
    deviceName: wpsSupported ? `${def.ssid} AP` : null,
    deviceModelName: wpsSupported ? `Model-${def.channel}` : null,
    deviceModelNumber: wpsSupported ? `v${def.rank}.0` : null,
    deviceManufacturer: wpsSupported ? (def.vendor ?? 'Generic') : null,
    maxStreams: streams,
    isLaa,
  };
}

/* ------------------------------------------------------------------ */
/* Mutable demo state                                                  */
/* ------------------------------------------------------------------ */

let tick = 0;
let connectedBssid: string | null = CONNECTED_BSSID;
let stationTick = 0;
const rssiState = new Map<string, number>();
const defByBssid = new Map(DEFS.map((d) => [d.bssid, d]));

function connectedAdapter(): AdapterInfo {
  const online = connectedBssid != null;
  return {
    ...MOCK_ADAPTER,
    connected: online,
    state: online ? t('data.backend.connected') : t('data.backend.disconnected'),
    stateCode: online ? 1 : 4,
    supportedPhys: [...MOCK_ADAPTER.supportedPhys],
  };
}

/**
 * Every 5th synthetic AP leaves the air for 5 scans in a row and then returns.
 * A single-scan drop is NOT enough to become Offline (3 missed scans debounce),
 * so the demo exercises the debounce + Offline + instant recovery cycle.
 */
function isInAir(bssid: string, currentTick: number): boolean {
  if (bssid === connectedBssid) return true;
  const index = DEFS.findIndex((d) => d.bssid === bssid);
  if (index < 0 || index % 5 !== 3) return true;
  const phase = currentTick % 12;
  return phase < 4 || phase > 8;
}

function buildAll(advance: boolean): NetworkInfo[] {
  if (advance) tick += 1;
  const out: NetworkInfo[] = [];
  for (const def of DEFS) {
    if (!isInAir(def.bssid, tick)) continue;
    let rssi = rssiState.get(def.bssid) ?? def.rssi;
    if (advance && tick > 1) {
      const span = def.rssi >= -55 ? 2 : 3;
      const step = Math.round((Math.random() - 0.5) * span * 2);
      rssi = clamp(rssi + step, Math.max(-95, def.rssi - 4), Math.min(-34, def.rssi + 4));
    }
    rssiState.set(def.bssid, rssi);

    let stations = def.stations ?? null;
    let util = def.util ?? null;
    if (stations != null && advance && tick % 6 === 0) {
      stations = Math.max(0, stations + (Math.random() > 0.5 ? 1 : -1) * (Math.random() > 0.6 ? 1 : 0));
    }
    if (util != null && advance) {
      util = clamp(util + Math.round((Math.random() - 0.5) * 2), 1, 95);
    }
    const net = buildNetwork(def, rssi, stations, util);
    if (def.bssid === connectedBssid) {
      // Keep the connected AP present with a stable, strong enough signal.
      net.rssi = Math.max(net.rssi, -62);
      net.quality = clamp(Math.round((net.rssi + 100) * 2), 0, 100);
    }
    out.push(net);
  }
  return out;
}

let currentNetworks: NetworkInfo[] = buildAll(false);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* ------------------------------------------------------------------ */
/* Mock API                                                            */
/* ------------------------------------------------------------------ */

export async function mockGetAdapters(): Promise<AdapterInfo[]> {
  await sleep(90);
  return [connectedAdapter()];
}

export async function mockScanNetworks(_adapterId: string): Promise<ScanResult> {
  await sleep(140);
  currentNetworks = buildAll(true);
  return {
    networks: currentNetworks,
    adapter: connectedAdapter(),
    timestampMs: Date.now(),
    scanOk: true,
    warning: null,
  };
}

export async function mockRefreshNetwork(
  _adapterId: string,
  bssid: string,
): Promise<NetworkInfo | null> {
  await sleep(520);
  currentNetworks = buildAll(true);
  const target = bssid.toLowerCase();
  return currentNetworks.find((n) => n.bssid.toLowerCase() === target) ?? null;
}

export async function mockGetConnection(adapterId: string): Promise<ConnectionInfo> {
  await sleep(40);
  if (!connectedBssid) {
    return {
      adapterId,
      connected: false,
      state: t('data.backend.disconnected'),
      stateCode: 4,
      ssid: null,
      bssid: null,
      profileName: null,
      signalQuality: 0,
      rssiDbm: null,
      rxRateMbps: null,
      txRateMbps: null,
      phyType: null,
      authAlgorithm: null,
      cipherAlgorithm: null,
      securityEnabled: false,
      oneXEnabled: false,
      bssType: null,
      network: null,
      timestampMs: Date.now(),
    };
  }
  const def = defByBssid.get(connectedBssid) ?? defByBssid.get(CONNECTED_BSSID)!;
  const net =
    currentNetworks.find((n) => n.bssid.toLowerCase() === def.bssid.toLowerCase()) ??
    buildNetwork(def, -48, 7, 18);
  const phase = tick + Date.now() / 4000;
  const rx = Math.round(clamp(620 + (net.quality - 90) * 11 + Math.sin(phase * 0.7) * 48, 120, 2402));
  const tx = Math.round(clamp(430 + (net.quality - 90) * 8 + Math.cos(phase * 0.5 + 1) * 30, 90, 2402));
  return {
    adapterId,
    connected: true,
    state: t('data.backend.connected'),
    stateCode: 1,
    ssid: net.ssid,
    bssid: net.bssid,
    profileName: net.ssid,
    signalQuality: net.quality,
    rssiDbm: net.rssi,
    rxRateMbps: rx,
    txRateMbps: tx,
    phyType: net.phyType,
    authAlgorithm: net.security,
    cipherAlgorithm: net.cipherSuites[0] ?? 'CCMP-128',
    securityEnabled: net.securityCategory !== 'open',
    oneXEnabled: net.enterprise,
    bssType: net.bssType,
    network: net,
    timestampMs: Date.now(),
  };
}

export async function mockDisconnect(_adapterId: string): Promise<void> {
  await sleep(160);
  connectedBssid = null;
  currentNetworks = buildAll(false);
}

export async function mockConnect(_adapterId: string, bssid: string): Promise<void> {
  await sleep(420);
  const match = DEFS.find((d) => d.bssid.toLowerCase() === bssid.toLowerCase());
  if (match) {
    connectedBssid = match.bssid;
    currentNetworks = buildAll(false);
  }
}

/* ------------------------------------------------------------------ */
/* Stations / Clients (airodump-ng style demo)                         */
/* ------------------------------------------------------------------ */

interface StationDef {
  mac: string;
  vendor: string;
  bssid: string;
  pwr: number;
  rate: string;
  lost: number;
  frames: number;
  probed: string[];
}

const STATION_DEFS: StationDef[] = [
  { mac: 'a4:83:e7:1c:2a:90', vendor: 'Apple', bssid: '24:a4:3c:0f:5e:01', pwr: -48, rate: '866e-2e', lost: 0, frames: 1840, probed: ['WiFly-Lab-5G', 'WiFly-Lab-6E'] },
  { mac: 'f0:18:98:3b:71:04', vendor: 'Apple', bssid: '24:a4:3c:0f:5e:01', pwr: -55, rate: '780e-2e', lost: 2, frames: 1210, probed: ['WiFly-Lab-5G'] },
  { mac: '3c:22:fb:9a:01:de', vendor: 'Apple', bssid: '50:ff:20:44:10:25', pwr: -66, rate: '433e-2e', lost: 4, frames: 832, probed: ['Keenetic-4410-5G'] },
  { mac: '64:09:80:aa:7c:15', vendor: 'Xiaomi', bssid: '24:a4:3c:0f:5e:01', pwr: -59, rate: '780e-2e', lost: 1, frames: 1503, probed: ['WiFly-Lab-5G', 'WiFly-Lab-WiFi7'] },
  { mac: '8c:85:90:14:52:7e', vendor: 'Apple', bssid: '50:c7:bf:be:95:01', pwr: -71, rate: '1200e-2e', lost: 7, frames: 640, probed: ['TP-Link_BE9500'] },
  { mac: 'd8:3a:dd:66:11:b2', vendor: 'Raspberry Pi', bssid: '50:ff:20:44:10:24', pwr: -74, rate: '1e-1e', lost: 0, frames: 412, probed: [] },
  { mac: '24:0a:c4:51:90:3f', vendor: 'Espressif', bssid: 'ec:fa:bc:10:20:09', pwr: -63, rate: '54e-1e', lost: 12, frames: 208, probed: ['SmartHome-IoT'] },
  { mac: '48:8f:5a:2c:01:0d', vendor: 'MikroTik', bssid: '64:d1:54:06:01:65', pwr: -78, rate: '240e-2e', lost: 3, frames: 1290, probed: ['6G-Backhaul', '6GHz-Mesh'] },
  { mac: '7c:d1:c3:aa:bb:20', vendor: 'Apple', bssid: '7c:d1:c3:aa:bb:20', pwr: -52, rate: '537e-2e', lost: 0, frames: 998, probed: ['iPhone-Мария', 'Guest_Open'] },
];

export async function mockGetStations(): Promise<StationInfo[]> {
  await sleep(70);
  stationTick += 1;
  return STATION_DEFS.map((s, i) => {
    const def = defByBssid.get(s.bssid);
    return {
      mac: s.mac,
      vendor: s.vendor,
      bssid: s.bssid,
      ssid: def?.ssid ?? null,
      pwr: clamp(s.pwr + Math.round(Math.sin(stationTick * 0.45 + i) * 2), -95, -20),
      rate: s.rate,
      lost: s.lost + (stationTick % 5 === 0 && i % 2 === 0 ? 1 : 0),
      frames: s.frames + stationTick * (7 + (i % 4) * 3),
      probed: [...s.probed],
      channel: def?.channel ?? null,
    };
  });
}

/* ------------------------------------------------------------------ */
/* Wireless statistics (DEMO ONLY — browser preview)                   */
/* ------------------------------------------------------------------ */

const STAT_STANDARDS: StatStandard[] = ['a', 'b', 'g', 'n', 'ac', 'ax', 'be'];

interface StatDef {
  id: string;
  name: string;
  description: string;
  /** Average increments per 1.5 s poll, per standard a/b/g/n/ac/ax/be. */
  rates: [number, number, number, number, number, number, number];
}

const PHY_DEFS: StatDef[] = [
  { id: 'tx_frames', name: 'Transmitted frames', description: 'Кадры, переданные PHY-уровнем, включая повторы', rates: [3, 1, 8, 24, 95, 280, 140] },
  { id: 'tx_multicast', name: 'Multicast transmitted', description: 'Широковещательные и групповые кадры на передачу', rates: [1, 1, 3, 7, 22, 58, 31] },
  { id: 'tx_failed', name: 'Failed count', description: 'Кадры, которые не удалось передать', rates: [0, 0, 0, 2, 6, 14, 8] },
  { id: 'tx_retry', name: 'Retry count', description: 'Повторные передачи после отсутствия ACK', rates: [1, 0, 2, 8, 24, 66, 41] },
  { id: 'tx_multiple_retry', name: 'Multiple retry count', description: 'Кадры, переданные более одного раза', rates: [0, 0, 0, 2, 8, 24, 17] },
  { id: 'tx_max_lifetime', name: 'Max TX lifetime exceeded', description: 'Кадры, отброшенные по превышению времени жизни TX', rates: [0, 0, 0, 0, 0, 1, 1] },
  { id: 'tx_fragments', name: 'Transmitted fragments', description: 'Фрагменты переданных кадров', rates: [2, 1, 5, 15, 48, 142, 78] },
  { id: 'rts_success', name: 'RTS success count', description: 'Успешные обмены RTS/CTS', rates: [0, 0, 0, 2, 8, 22, 16] },
  { id: 'rts_failure', name: 'RTS failure count', description: 'Неудачные запросы RTS', rates: [0, 0, 0, 0, 1, 2, 1] },
  { id: 'ack_failure', name: 'ACK failure count', description: 'Не получено подтверждение ACK', rates: [0, 0, 1, 3, 9, 26, 16] },
  { id: 'rx_frames', name: 'Received frames', description: 'Кадры, принятые PHY-уровнем', rates: [5, 2, 16, 52, 135, 410, 255] },
  { id: 'rx_multicast', name: 'Multicast received', description: 'Принятые широковещательные и групповые кадры', rates: [1, 1, 4, 9, 28, 74, 40] },
  { id: 'rx_promiscuous', name: 'Promiscuous received', description: 'Кадры в режиме монитора (недоступно в обычном режиме)', rates: [0, 0, 0, 0, 0, 0, 0] },
  { id: 'rx_max_lifetime', name: 'Max RX lifetime exceeded', description: 'Кадры, отброшенные по превышению времени жизни RX', rates: [0, 0, 0, 0, 0, 1, 0] },
  { id: 'rx_duplicate', name: 'Frame duplicate count', description: 'Обнаруженные дубликаты кадров', rates: [0, 0, 0, 1, 3, 6, 4] },
  { id: 'rx_fragments', name: 'Received fragments', description: 'Принятые фрагменты кадров', rates: [1, 1, 4, 12, 36, 101, 62] },
  { id: 'rx_promiscuous_fragments', name: 'Promiscuous received fragments', description: 'Фрагменты, принятые в режиме монитора', rates: [0, 0, 0, 0, 0, 0, 0] },
  { id: 'fcs_error', name: 'FCS error count', description: 'Ошибки контрольной суммы кадра (CRC)', rates: [1, 1, 3, 8, 21, 49, 33] },
];

const MAC_DEFS: StatDef[] = [
  { id: 'mac_tx', name: 'Transmitted frames (MAC)', description: 'Кадры, переданные MAC-уровнем', rates: [3, 1, 9, 29, 108, 310, 180] },
  { id: 'mac_rx', name: 'Received frames (MAC)', description: 'Кадры, принятые MAC-уровнем', rates: [4, 2, 12, 41, 122, 350, 215] },
  { id: 'wep_excluded', name: 'WEP excluded', description: 'Кадры, исключённые из-за WEP', rates: [0, 0, 0, 0, 0, 0, 0] },
  { id: 'tkip_local_mic', name: 'TKIP local MIC failures', description: 'Ошибки локальной проверки MIC (TKIP)', rates: [0, 0, 0, 0, 0, 0, 0] },
  { id: 'tkip_replays', name: 'TKIP replay errors', description: 'Обнаруженные повторы TKIP', rates: [0, 0, 0, 0, 0, 0, 0] },
  { id: 'tkip_icv', name: 'TKIP ICV errors', description: 'Ошибки целостности TKIP (ICV)', rates: [0, 0, 0, 0, 0, 0, 0] },
  { id: 'ccmp_replays', name: 'CCMP replay errors', description: 'Обнаруженные повторы CCMP', rates: [0, 0, 0, 0, 0, 0, 0] },
  { id: 'ccmp_decrypt', name: 'CCMP decrypt errors', description: 'Ошибки расшифровки CCMP', rates: [0, 0, 0, 0, 0, 1, 1] },
  { id: 'wep_undecryptable', name: 'WEP undecryptable', description: 'Не расшифрованные WEP-кадры', rates: [0, 0, 0, 0, 0, 0, 0] },
  { id: 'wep_icv', name: 'WEP ICV errors', description: 'Ошибки целостности WEP (ICV)', rates: [0, 0, 0, 0, 0, 0, 0] },
  { id: 'decrypt_success', name: 'Decrypt success count', description: 'Успешно расшифрованные кадры', rates: [4, 1, 8, 24, 86, 240, 140] },
  { id: 'decrypt_failure', name: 'Decrypt failure count', description: 'Неудачные попытки расшифровки', rates: [0, 0, 0, 0, 0, 1, 0] },
  { id: 'handshake_failures', name: '4-way handshake failures', description: 'Неудачные четырёхэтапные рукопожатия WPA', rates: [0, 0, 0, 0, 0, 0, 0] },
  { id: 'tkip_countermeasures', name: 'TKIP countermeasures invoked', description: 'Срабатывания контрмер TKIP', rates: [0, 0, 0, 0, 0, 0, 0] },
];

type StatValues = Record<StatStandard, number>;

function seedStats(defs: StatDef[]): StatValues[] {
  // 6 minutes of history at 1.5 s per poll so the first render already has
  // realistic cumulative values.
  return defs.map((def) => {
    const values = {} as StatValues;
    for (let i = 0; i < STAT_STANDARDS.length; i += 1) {
      const std = STAT_STANDARDS[i];
      values[std] = def.rates[i] > 0 ? Math.round(def.rates[i] * 240 * (0.9 + Math.random() * 0.2)) : 0;
    }
    return values;
  });
}

const phyState = seedStats(PHY_DEFS);
const macState = seedStats(MAC_DEFS);

function advanceStats(defs: StatDef[], state: StatValues[]): StatCounterRow[] {
  return defs.map((def, i) => {
    const values = {} as StatValues;
    let total = 0;
    for (let s = 0; s < STAT_STANDARDS.length; s += 1) {
      const std = STAT_STANDARDS[s];
      const inc = def.rates[s] > 0 ? Math.round(def.rates[s] * (0.7 + Math.random() * 0.6)) : 0;
      state[i][std] += inc;
      values[std] = state[i][std];
      total += state[i][std];
    }
    return {
      id: def.id,
      name: t(`mock.statNames.${def.id}` as TranslationKey),
      description: t(`mock.stats.${def.id}` as TranslationKey),
      values,
      total,
    };
  });
}

export async function mockGetStatistics(): Promise<StatisticsSnapshot> {
  await sleep(30);
  return {
    timestampMs: Date.now(),
    phy: advanceStats(PHY_DEFS, phyState),
    mac: advanceStats(MAC_DEFS, macState),
  };
}

function mockPlanChannels(band: Band, groups: MockRegPlan[Band]): CountryChannel[] {
  const out: CountryChannel[] = [];
  for (const [first, last, step, maxBandwidthMhz, maxPowerDbm, flags] of groups) {
    for (let channel = first; channel <= last; channel += step) {
      out.push({
        channel,
        frequencyMhz: channelToFrequency(band, channel),
        maxBandwidthMhz,
        maxPowerDbm,
        dfs: (flags & 1) !== 0,
        noIr: (flags & 2) !== 0,
        noOfdm: (flags & 4) !== 0,
      });
    }
  }
  return out;
}

/**
 * Embedded wireless-regdb for the browser demo: the same channel plans the
 * Rust backend computes from `regdb.txt` (generated table, see regdb.generated.ts).
 */
export async function mockGetCountryChannels(countryCode: string): Promise<CountryChannels> {
  await sleep(10);
  const requested = countryCode.trim().toUpperCase();
  let code: string;
  let plan: MockRegPlan;
  if (!requested || requested === 'ALL') {
    code = 'ALL';
    plan = MOCK_REGDB_ALL;
  } else if (MOCK_REGDB[requested]) {
    code = requested;
    plan = MOCK_REGDB[requested];
  } else {
    code = '00';
    plan = MOCK_REGDB['00'];
  }
  return {
    code,
    bands: {
      '2.4': mockPlanChannels('2.4', plan['2.4']),
      '5': mockPlanChannels('5', plan['5']),
      '6': mockPlanChannels('6', plan['6']),
    },
    countries: [...MOCK_REGDB_COUNTRIES],
  };
}
