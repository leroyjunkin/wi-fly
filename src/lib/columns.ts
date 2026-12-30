/** Persisted column widths, order and visibility for the desktop network table. */

export type ColumnKey =
  | 'graph'
  | 'ssid'
  | 'signal'
  | 'quality'
  | 'bssid'
  | 'vendor'
  | 'rate'
  | 'std'
  | 'sec'
  | 'ch'
  | 'band'
  | 'freq'
  | 'width'
  | 'beacons'
  | 'data'
  | 'achievable'
  | 'type'
  | 'mode'
  | 'streams'
  | 'utilization'
  | 'comment'
  | 'encryption'
  | 'auth'
  | 'wpsSupport'
  | 'wps'
  | 'deviceName'
  | 'deviceModelName'
  | 'deviceModelNumber'
  | 'deviceManufacturer'
  | 'country'
  | 'minRate'
  | 'supportedRates'
  | 'firstSeen'
  | 'lastSeen';

export type ColumnWidths = Record<ColumnKey, number>;

export const COLUMNS_KEY = 'wifly.columns.v1';
const LEGACY_COLUMNS_KEY = 'spectra.columns.v1';
export const COLUMNS_ORDER_KEY = 'wifly.columns.order.v1';
export const COLUMNS_HIDDEN_KEY = 'wifly.columns.hidden.v1';
export const COLUMNS_RESET_EVENT = 'wifly:columns-reset';

export interface ColumnResetDetail {
  widths: boolean;
  order: boolean;
}

/** Columns shown in the table by default ("standard" set). */
export const STANDARD_COLUMN_KEYS: ColumnKey[] = [
  'graph',
  'ssid',
  'signal',
  'quality',
  'bssid',
  'vendor',
  'rate',
  'std',
  'sec',
  'ch',
  'band',
  'freq',
  'width',
  'beacons',
  'data',
];

/**
 * Default left-to-right order. Keeps the familiar standard table intact and
 * appends the extra Network details fields (hidden until enabled).
 */
export const DEFAULT_COLUMN_ORDER: ColumnKey[] = [
  ...STANDARD_COLUMN_KEYS,
  'achievable',
  'type',
  'mode',
  'streams',
  'utilization',
  'comment',
  'encryption',
  'auth',
  'wpsSupport',
  'wps',
  'deviceName',
  'deviceModelName',
  'deviceModelNumber',
  'deviceManufacturer',
  'country',
  'minRate',
  'supportedRates',
  'firstSeen',
  'lastSeen',
];

export const COLUMN_KEYS: readonly ColumnKey[] = DEFAULT_COLUMN_ORDER;

/** Full column list shown in the header context menu (Network details order). */
export const COLUMN_MENU_ORDER: ColumnKey[] = [
  'graph',
  'ssid',
  'signal',
  'quality',
  'bssid',
  'vendor',
  'achievable',
  'rate',
  'std',
  'type',
  'mode',
  'ch',
  'band',
  'freq',
  'width',
  'beacons',
  'streams',
  'utilization',
  'data',
  'comment',
  'sec',
  'encryption',
  'auth',
  'wpsSupport',
  'wps',
  'deviceName',
  'deviceModelName',
  'deviceModelNumber',
  'deviceManufacturer',
  'country',
  'minRate',
  'supportedRates',
  'firstSeen',
  'lastSeen',
];

export const DEFAULT_COLUMN_WIDTHS: ColumnWidths = {
  graph: 30,
  ssid: 170,
  signal: 92,
  quality: 58,
  bssid: 128,
  vendor: 118,
  rate: 48,
  std: 46,
  sec: 78,
  ch: 34,
  band: 46,
  freq: 52,
  width: 66,
  beacons: 62,
  data: 46,
  achievable: 96,
  type: 104,
  mode: 150,
  streams: 64,
  utilization: 88,
  comment: 160,
  encryption: 130,
  auth: 160,
  wpsSupport: 92,
  wps: 76,
  deviceName: 140,
  deviceModelName: 140,
  deviceModelNumber: 130,
  deviceManufacturer: 140,
  country: 84,
  minRate: 72,
  supportedRates: 220,
  firstSeen: 140,
  lastSeen: 140,
};

export const COLUMN_MIN_WIDTHS: ColumnWidths = {
  graph: 28,
  ssid: 90,
  signal: 70,
  quality: 46,
  bssid: 104,
  vendor: 72,
  rate: 40,
  std: 38,
  sec: 58,
  ch: 28,
  band: 36,
  freq: 42,
  width: 52,
  beacons: 50,
  data: 36,
  achievable: 72,
  type: 64,
  mode: 96,
  streams: 48,
  utilization: 64,
  comment: 80,
  encryption: 72,
  auth: 80,
  wpsSupport: 72,
  wps: 52,
  deviceName: 80,
  deviceModelName: 80,
  deviceModelNumber: 80,
  deviceManufacturer: 80,
  country: 52,
  minRate: 52,
  supportedRates: 100,
  firstSeen: 104,
  lastSeen: 104,
};

const COLUMN_MAX_WIDTH = 460;

function isColumnKey(value: unknown): value is ColumnKey {
  return typeof value === 'string' && (COLUMN_KEYS as readonly string[]).includes(value);
}

export function loadColumnWidths(): ColumnWidths {
  const out: ColumnWidths = { ...DEFAULT_COLUMN_WIDTHS };
  try {
    const raw = localStorage.getItem(COLUMNS_KEY) ?? localStorage.getItem(LEGACY_COLUMNS_KEY);
    if (!raw) return out;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return out;
    const data = parsed as Record<string, unknown>;
    for (const key of COLUMN_KEYS) {
      const value = data[key];
      if (typeof value === 'number' && Number.isFinite(value)) {
        out[key] = Math.min(
          COLUMN_MAX_WIDTH,
          Math.max(COLUMN_MIN_WIDTHS[key], Math.round(value)),
        );
      }
    }
  } catch {
    /* storage unavailable or corrupted – fall back to defaults */
  }
  return out;
}

export function saveColumnWidths(widths: ColumnWidths): void {
  try {
    localStorage.setItem(COLUMNS_KEY, JSON.stringify(widths));
  } catch {
    /* ignore */
  }
}

export function loadColumnOrder(): ColumnKey[] {
  try {
    const raw = localStorage.getItem(COLUMNS_ORDER_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        const seen = new Set<ColumnKey>();
        const out: ColumnKey[] = [];
        for (const item of parsed) {
          if (isColumnKey(item) && !seen.has(item)) {
            seen.add(item);
            out.push(item);
          }
        }
        for (const key of DEFAULT_COLUMN_ORDER) {
          if (!seen.has(key)) out.push(key);
        }
        return out;
      }
    }
  } catch {
    /* storage unavailable or corrupted – fall back to defaults */
  }
  return [...DEFAULT_COLUMN_ORDER];
}

export function saveColumnOrder(order: ColumnKey[]): void {
  try {
    const seen = new Set<ColumnKey>();
    const clean: ColumnKey[] = [];
    for (const key of order) {
      if (isColumnKey(key) && !seen.has(key)) {
        seen.add(key);
        clean.push(key);
      }
    }
    for (const key of DEFAULT_COLUMN_ORDER) {
      if (!seen.has(key)) clean.push(key);
    }
    localStorage.setItem(COLUMNS_ORDER_KEY, JSON.stringify(clean));
  } catch {
    /* ignore */
  }
}

/** Columns hidden by default: everything outside the standard table set. */
export function defaultHiddenColumns(): Set<ColumnKey> {
  const standard = new Set<ColumnKey>(STANDARD_COLUMN_KEYS);
  return new Set(COLUMN_KEYS.filter((key) => !standard.has(key)));
}

export function loadHiddenColumns(): Set<ColumnKey> {
  try {
    const raw = localStorage.getItem(COLUMNS_HIDDEN_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        const hidden = new Set<ColumnKey>();
        for (const item of parsed) if (isColumnKey(item)) hidden.add(item);
        return hidden;
      }
    }
  } catch {
    /* storage unavailable or corrupted – fall back to defaults */
  }
  return defaultHiddenColumns();
}

export function saveHiddenColumns(hidden: ReadonlySet<ColumnKey>): void {
  try {
    const list = COLUMN_KEYS.filter((key) => hidden.has(key));
    localStorage.setItem(COLUMNS_HIDDEN_KEY, JSON.stringify(list));
  } catch {
    /* ignore */
  }
}

/** Clears persisted widths and notifies a mounted table to reset them. */
export function clearColumnWidths(): void {
  try {
    localStorage.removeItem(COLUMNS_KEY);
    localStorage.removeItem(LEGACY_COLUMNS_KEY);
  } catch {
    /* ignore */
  }
  window.dispatchEvent(
    new CustomEvent<ColumnResetDetail>(COLUMNS_RESET_EVENT, {
      detail: { widths: true, order: false },
    }),
  );
}

/** Resets column order and widths to defaults (visibility is kept). */
export function resetColumnLayout(): void {
  try {
    localStorage.removeItem(COLUMNS_KEY);
    localStorage.removeItem(LEGACY_COLUMNS_KEY);
    localStorage.removeItem(COLUMNS_ORDER_KEY);
  } catch {
    /* ignore */
  }
  window.dispatchEvent(
    new CustomEvent<ColumnResetDetail>(COLUMNS_RESET_EVENT, {
      detail: { widths: true, order: true },
    }),
  );
}
