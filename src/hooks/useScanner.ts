import { useCallback, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import {
  connectNetwork,
  disconnectConnection,
  getAdapters,
  getConnection,
  IS_TAURI,
  scanNetworks,
} from '../lib/api';
import { clamp, isValidRssi, normalizeError } from '../lib/format';
import { localizeBackendMessage, t } from '../lib/i18n';
import type {
  AdapterInfo,
  ConnectionInfo,
  ConnectionSample,
  IeInfo,
  IeTreeNode,
  NetworkInfo,
  Settings,
  SnapshotPayload,
} from '../types';

const ADAPTER_KEY = 'wifly.adapter.v1';
const LEGACY_ADAPTER_KEY = 'spectra.adapter.v1';
const MAX_CONNECTION_SAMPLES = 90;
/**
 * Debounce for the On/Offline status. Some USB drivers return WlanScan results
 * in chunks per channel, so a healthy network may be missing from a single
 * scan. It is marked Offline only after it was absent for 3 consecutive scan
 * cycles (or not seen for more than 12 seconds), and returns to normal as soon
 * as it is reported again.
 */
export const OFFLINE_AFTER_MISSED_SCANS = 3;
export const OFFLINE_AFTER_MS = 12_000;

export interface SnapshotMeta {
  loadedAt: number;
  capturedAt: number;
  adapterName: string | null;
  count: number;
}

export interface ScanOutcome {
  ok: boolean;
  error: string | null;
  warning: string | null;
  found: number;
  /** True when the request was coalesced (a scan is already running or a snapshot is open). */
  skipped?: boolean;
}

export interface ScannerApi {
  adapters: AdapterInfo[];
  adaptersLoading: boolean;
  adaptersError: string | null;
  adapterId: string;
  adapter: AdapterInfo | null;
  selectAdapter: (id: string) => void;
  refreshAdapters: () => Promise<void>;

  networks: NetworkInfo[];
  lastScanAt: number | null;
  scanOk: boolean;
  scanWarning: string | null;
  scanError: string | null;
  scanning: boolean;
  scanCount: number;
  scanNow: () => Promise<ScanOutcome>;
  clearInactive: () => number;
  removeNetwork: (bssid: string) => void;

  snapshot: SnapshotMeta | null;
  loadSnapshot: (payload: SnapshotPayload) => void;
  exitSnapshot: () => void;

  connection: ConnectionInfo | null;
  connectionError: string | null;
  connectionHistory: ConnectionSample[];
  connectedBssid: string | null;
  disconnect: () => Promise<void>;
  connect: (net: NetworkInfo) => Promise<'flyout' | 'mock'>;
  pollConnection: () => Promise<void>;
}

interface InterfacesChanged {
  adapters: AdapterInfo[];
  removed: boolean;
}

function readAdapterKey(): string {
  try {
    return localStorage.getItem(ADAPTER_KEY) ?? localStorage.getItem(LEGACY_ADAPTER_KEY) ?? '';
  } catch {
    return '';
  }
}

function writeAdapterKey(id: string): void {
  try {
    localStorage.setItem(ADAPTER_KEY, id);
  } catch {
    /* ignore */
  }
}

function isActiveAdapter(adapter: AdapterInfo): boolean {
  return Boolean(adapter.connected) || adapter.stateCode === 1;
}

function firstActiveAdapter(list: AdapterInfo[]): AdapterInfo | null {
  return list.find(isActiveAdapter) ?? list[0] ?? null;
}

function seedConnectionHistory(last: ConnectionSample): ConnectionSample[] {
  const out: ConnectionSample[] = [];
  const baseQuality = clamp(last.quality - 2, 0, 100);
  for (let i = 29; i >= 1; i -= 1) {
    const phase = i * 0.58;
    const quality = clamp(
      Math.round(baseQuality + Math.sin(phase) * 5 + Math.sin(phase * 2.3) * 2),
      0,
      100,
    );
    const rx =
      last.rx != null
        ? Math.round(clamp(last.rx * (0.84 + 0.1 * Math.sin(phase * 0.8 + 0.5)), 1, 99999))
        : null;
    const tx =
      last.tx != null
        ? Math.round(clamp(last.tx * (0.85 + 0.11 * Math.cos(phase * 0.7)), 1, 99999))
        : null;
    out.push({
      t: last.t - i * 2000,
      quality,
      rssi: Math.round(quality / 2 - 100),
      rx,
      tx,
    });
  }
  out.push(last);
  return out;
}

/** Decodes a hex string ("0a1b…") into raw bytes, ignoring separators. */
function hexToBytes(hex: string): number[] {
  const clean = hex.replace(/[^0-9a-f]/gi, '');
  const out: number[] = [];
  for (let i = 0; i + 1 < clean.length; i += 2) out.push(parseInt(clean.slice(i, i + 2), 16));
  return out;
}

/** Rebuilds the raw IE buffer from the flat list (older snapshots / mocks without `rawBytes`). */
function rawBytesFromIes(ies: IeInfo[]): number[] {
  const out: number[] = [];
  for (const ie of ies) {
    if (!ie || typeof ie.id !== 'number') continue;
    const payload = typeof ie.hex === 'string' ? hexToBytes(ie.hex) : [];
    out.push(ie.id & 0xff, payload.length & 0xff, ...payload);
  }
  return out;
}

function normalizeRawBytes(value: unknown, ies: IeInfo[]): number[] {
  if (Array.isArray(value)) {
    return value
      .filter((b): b is number => typeof b === 'number' && Number.isFinite(b))
      .map((b) => b & 0xff);
  }
  return rawBytesFromIes(ies);
}

function parseSnapshot(payload: unknown): { meta: SnapshotMeta; networks: NetworkInfo[] } {
  if (!payload || typeof payload !== 'object') {
    throw new Error(t('errors.snapshot.notObject'));
  }
  const data = payload as Partial<SnapshotPayload>;
  if ((data.app !== 'wifly' && data.app !== 'spectra') || !Array.isArray(data.networks)) {
    throw new Error(t('errors.snapshot.notWifly'));
  }
  const ts = typeof data.capturedAt === 'number' && data.capturedAt > 0 ? data.capturedAt : Date.now();
  const map = new Map<string, NetworkInfo>();
  for (const raw of data.networks) {
    if (!raw || typeof raw.bssid !== 'string' || !raw.bssid || typeof raw.rssi !== 'number') {
      continue;
    }
    if (!isValidRssi(raw.rssi)) continue;
    const ies: IeInfo[] = Array.isArray(raw.ies) ? raw.ies : [];
    const ieTree: IeTreeNode[] = Array.isArray(raw.ieTree) ? raw.ieTree : [];
    const rawBytes = normalizeRawBytes(raw.rawBytes, ies);
    const lastSeenAt =
      typeof raw.lastSeenAt === 'number' && Number.isFinite(raw.lastSeenAt) ? raw.lastSeenAt : ts;
    const offline = Boolean(raw.offline);
    const reportedBeacons =
      typeof raw.beacons === 'number' && Number.isFinite(raw.beacons) && raw.beacons >= 0
        ? Math.round(raw.beacons)
        : undefined;
    const net: NetworkInfo = {
      ...raw,
      beacons: reportedBeacons,
      ssid: typeof raw.ssid === 'string' ? raw.ssid : '',
      hidden: Boolean(raw.hidden || !raw.ssid),
      segments: Array.isArray(raw.segments) ? raw.segments : [],
      ies,
      ieTree,
      rawBytes,
      ieCount: typeof raw.ieCount === 'number' ? raw.ieCount : ies.length,
      ieTotalBytes:
        typeof raw.ieTotalBytes === 'number'
          ? raw.ieTotalBytes
          : ies.reduce((sum, ie) => sum + (typeof ie.length === 'number' ? ie.length : 0) + 2, 0),
      akmSuites: Array.isArray(raw.akmSuites) ? raw.akmSuites : [],
      cipherSuites: Array.isArray(raw.cipherSuites) ? raw.cipherSuites : [],
      features: Array.isArray(raw.features) ? raw.features : [],
      ratesMbps: Array.isArray(raw.ratesMbps) ? raw.ratesMbps : [],
      capabilityFlags: Array.isArray(raw.capabilityFlags) ? raw.capabilityFlags : [],
      quality:
        typeof raw.quality === 'number' ? raw.quality : clamp(Math.round((raw.rssi + 100) * 2), 0, 100),
      wpsSupported: Boolean(raw.wpsSupported),
      wpsVersion: typeof raw.wpsVersion === 'string' ? raw.wpsVersion : null,
      wpsConfigMethods: typeof raw.wpsConfigMethods === 'string' ? raw.wpsConfigMethods : null,
      deviceName: typeof raw.deviceName === 'string' ? raw.deviceName : null,
      deviceModelName: typeof raw.deviceModelName === 'string' ? raw.deviceModelName : null,
      deviceModelNumber: typeof raw.deviceModelNumber === 'string' ? raw.deviceModelNumber : null,
      deviceManufacturer:
        typeof raw.deviceManufacturer === 'string' ? raw.deviceManufacturer : null,
      maxStreams:
        typeof raw.maxStreams === 'number' && raw.maxStreams > 0 ? Math.round(raw.maxStreams) : 1,
      isLaa: Boolean(raw.isLaa),
      firstSeenAt:
        typeof raw.firstSeenAt === 'number' && Number.isFinite(raw.firstSeenAt) ? raw.firstSeenAt : ts,
      lastSeenAt,
      seenCount: typeof raw.seenCount === 'number' && raw.seenCount > 0 ? raw.seenCount : 1,
      offline,
      offlineSince:
        typeof raw.offlineSince === 'number' && Number.isFinite(raw.offlineSince)
          ? raw.offlineSince
          : undefined,
      missedScans:
        typeof raw.missedScans === 'number' && Number.isFinite(raw.missedScans)
          ? Math.max(0, raw.missedScans)
          : offline
            ? OFFLINE_AFTER_MISSED_SCANS
            : 0,
    };
    map.set(net.bssid.toLowerCase(), net);
  }
  if (map.size === 0) {
    throw new Error(t('errors.snapshot.noNetworks'));
  }
  return {
    meta: {
      loadedAt: Date.now(),
      capturedAt: ts,
      adapterName: typeof data.adapterName === 'string' ? data.adapterName : null,
      count: map.size,
    },
    networks: Array.from(map.values()),
  };
}

/**
 * Drives adapter discovery, continuous background scanning (with accumulation
 * of recently seen networks, offline marking and optional expiry), snapshot
 * files, hot-plug notifications and current-connection polling.
 * All hardware access goes through Tauri commands; mock is browser-only.
 *
 * `onSnapshotPause` is invoked when a snapshot file is loaded so the app can
 * persist the automatic pause of live scanning (Snapshot mode).
 */
export function useScanner(settings: Settings, onSnapshotPause?: () => void): ScannerApi {
  const { intervalSec, paused, autoRemoveMissing, expireMinutes, intervalConnectionSec } = settings;
  const onSnapshotPauseRef = useRef(onSnapshotPause);
  onSnapshotPauseRef.current = onSnapshotPause;

  // Local blacklist: ignored BSSIDs never enter `networks`, so they disappear
  // from the table, counters, sidebar, export and every chart at once.
  const ignoredList = settings.ignoredNetworks ?? [];
  const ignoredKey = ignoredList
    .map((item) => item.bssid.toLowerCase())
    .sort()
    .join('|');
  const ignoredRef = useRef<Set<string>>(new Set());
  ignoredRef.current = new Set(ignoredList.map((item) => item.bssid.toLowerCase()));

  const [adapters, setAdapters] = useState<AdapterInfo[]>([]);
  const [adaptersLoading, setAdaptersLoading] = useState(true);
  const [adaptersError, setAdaptersError] = useState<string | null>(null);
  const [adapterId, setAdapterId] = useState('');
  const adapterIdRef = useRef('');

  const [networks, setNetworks] = useState<NetworkInfo[]>([]);
  const entriesRef = useRef<Map<string, NetworkInfo>>(new Map());
  const [lastScanAt, setLastScanAt] = useState<number | null>(null);
  const lastScanAtRef = useRef<number | null>(null);
  const [scanOk, setScanOk] = useState(true);
  const [scanWarning, setScanWarning] = useState<string | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanCount, setScanCount] = useState(0);

  const [snapshot, setSnapshot] = useState<SnapshotMeta | null>(null);
  const snapshotRef = useRef<SnapshotMeta | null>(null);

  const [connection, setConnection] = useState<ConnectionInfo | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [connectionHistory, setConnectionHistory] = useState<ConnectionSample[]>([]);

  const inflightRef = useRef<Set<string>>(new Set());
  const pollBusyRef = useRef(false);

  // Limits are read through refs from async callbacks / timers.
  const autoRemoveRef = useRef(autoRemoveMissing);
  autoRemoveRef.current = autoRemoveMissing;
  const expireMinutesRef = useRef(expireMinutes);
  expireMinutesRef.current = expireMinutes;

  // Drop newly ignored networks from the accumulated map immediately (including
  // the currently open snapshot). Live scans skip them on the next cycle.
  useEffect(() => {
    const ignored = ignoredRef.current;
    if (ignored.size === 0) return;
    const map = entriesRef.current;
    let removed = 0;
    for (const key of Array.from(map.keys())) {
      if (ignored.has(key)) {
        map.delete(key);
        removed += 1;
      }
    }
    if (removed > 0) setNetworks(Array.from(map.values()));
  }, [ignoredKey]);

  const resetData = useCallback(() => {
    entriesRef.current = new Map();
    setNetworks([]);
    lastScanAtRef.current = null;
    setLastScanAt(null);
    setScanOk(true);
    setScanWarning(null);
    setScanError(null);
    setScanning(false);
    setScanCount(0);
    snapshotRef.current = null;
    setSnapshot(null);
    setConnection(null);
    setConnectionError(null);
    setConnectionHistory([]);
  }, []);

  const switchAdapter = useCallback(
    (nextId: string, persist = true) => {
      if (nextId.toLowerCase() === adapterIdRef.current.toLowerCase()) return;
      adapterIdRef.current = nextId;
      setAdapterId(nextId);
      if (persist && nextId) writeAdapterKey(nextId);
      resetData();
    },
    [resetData],
  );

  const loadAdapters = useCallback(
    async (selectId?: string) => {
      setAdaptersLoading(true);
      setAdaptersError(null);
      try {
        const list = await getAdapters();
        setAdapters(list);
        const saved = selectId ?? readAdapterKey();
        const current = adapterIdRef.current;
        const find = (id: string) => list.find((a) => a.id.toLowerCase() === id.toLowerCase());
        const chosen = find(current) ?? find(saved) ?? firstActiveAdapter(list);
        const nextId = chosen?.id ?? '';
        if (nextId.toLowerCase() !== current.toLowerCase()) {
          switchAdapter(nextId, false);
        }
      } catch (error) {
        setAdaptersError(normalizeError(error));
      } finally {
        setAdaptersLoading(false);
      }
    },
    [switchAdapter],
  );

  useEffect(() => {
    void loadAdapters();
  }, [loadAdapters]);

  const selectAdapter = useCallback(
    (id: string) => {
      if (!id || id.toLowerCase() === adapterIdRef.current.toLowerCase()) return;
      switchAdapter(id, true);
    },
    [switchAdapter],
  );

  const refreshAdapters = useCallback(async () => {
    await loadAdapters();
  }, [loadAdapters]);

  /* --------------------------- Hot-plug (USB) ------------------------ */

  // Tauri emits `interfaces-changed` from the native watcher every ~2 s when
  // the adapter list/state changes. When the selected adapter disappears (or
  // becomes inactive) we switch to the first available active adapter.
  useEffect(() => {
    if (!IS_TAURI) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;

    const apply = (list: AdapterInfo[]) => {
      setAdapters(list);
      setAdaptersLoading(false);
      setAdaptersError(null);
      const currentId = adapterIdRef.current;
      const currentEntry = list.find((a) => a.id.toLowerCase() === currentId.toLowerCase()) ?? null;
      let next: AdapterInfo | null;
      if (!currentEntry) {
        next = firstActiveAdapter(list);
      } else if (!isActiveAdapter(currentEntry)) {
        const active = list.find((a) => a.id.toLowerCase() !== currentEntry.id.toLowerCase() && isActiveAdapter(a));
        next = active ?? currentEntry;
      } else {
        next = currentEntry;
      }
      const nextId = next?.id ?? '';
      if (nextId.toLowerCase() !== currentId.toLowerCase()) {
        switchAdapter(nextId, true);
      }
    };

    listen<InterfacesChanged>('interfaces-changed', (event) => {
      const list = Array.isArray(event.payload?.adapters) ? event.payload.adapters : [];
      apply(list);
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {
        /* event bridge unavailable — manual refresh still works */
      });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [switchAdapter]);

  /* ----------------------------- Scanning ---------------------------- */

  const scanOnce = useCallback(async (): Promise<ScanOutcome> => {
    const target = adapterIdRef.current;
    if (!target) return { ok: false, error: null, warning: null, found: 0 };
    if (snapshotRef.current) {
      return { ok: true, error: null, warning: null, found: 0, skipped: true };
    }
    if (inflightRef.current.has(target)) {
      return { ok: true, error: null, warning: null, found: 0, skipped: true };
    }
    inflightRef.current.add(target);
    setScanning(true);
    try {
      const result = await scanNetworks(target);
      if (adapterIdRef.current.toLowerCase() !== target.toLowerCase() || snapshotRef.current) {
        return { ok: true, error: null, warning: null, found: 0, skipped: true };
      }
      const ts = result.timestampMs || Date.now();
      const map = entriesRef.current;
      const ignored = ignoredRef.current;
      const freshKeys = new Set<string>();
      for (const net of result.networks) {
        // Driver garbage (corrupted RSSI / empty BSSID) must never reach the UI.
        if (!net.bssid || !isValidRssi(net.rssi)) continue;
        const key = net.bssid.toLowerCase();
        if (ignored.has(key)) continue;
        if (freshKeys.has(key)) continue;
        freshKeys.add(key);
        const prev = map.get(key);
        // Linux monitor mode (airodump-ng) sends the real `# beacons` counter.
        // Windows wlanapi exposes no frame counter (null): accumulate one
        // discovery per scan cycle while the network is present on air.
        const reportedBeacons =
          typeof net.beacons === 'number' && Number.isFinite(net.beacons) && net.beacons >= 0
            ? Math.round(net.beacons)
            : null;
        const beacons =
          reportedBeacons != null
            ? reportedBeacons
            : typeof prev?.beacons === 'number'
              ? prev.beacons + 1
              : 1;
        map.set(key, {
          ...net,
          beacons,
          firstSeenAt: prev?.firstSeenAt ?? ts,
          lastSeenAt: ts,
          seenCount: prev && prev.lastSeenAt === ts ? prev.seenCount : (prev?.seenCount ?? 0) + 1,
          offline: false,
          offlineSince: undefined,
          // Any appearance cancels the miss counter and restores the active look at once.
          missedScans: 0,
        });
      }

      // Debounce: a network missing from this scan is not marked Offline right
      // away. Only 3 consecutive missed cycles (or >12 s since it was last
      // seen, for slow scan intervals) switch it to Offline. Until then it
      // stays in the list looking perfectly active.
      const expireMs = expireMinutesRef.current * 60_000;
      const prune = autoRemoveRef.current;
      for (const [key, net] of map) {
        if (ignored.has(key)) {
          map.delete(key);
          continue;
        }
        if (freshKeys.has(key)) continue;
        const missedScans = (net.missedScans ?? 0) + 1;
        const sinceSeen = ts - (net.lastSeenAt ?? ts);
        const becameOffline =
          missedScans >= OFFLINE_AFTER_MISSED_SCANS || sinceSeen > OFFLINE_AFTER_MS;
        const offline = Boolean(net.offline) || becameOffline;
        const offlineNet: NetworkInfo = {
          ...net,
          missedScans,
          offline,
          offlineSince: offline ? (net.offlineSince ?? ts) : undefined,
        };
        if (prune && offline && ts - (offlineNet.lastSeenAt ?? ts) >= expireMs) {
          map.delete(key);
        } else {
          map.set(key, offlineNet);
        }
      }

      lastScanAtRef.current = ts;
      setNetworks(Array.from(map.values()));
      setLastScanAt(ts);
      setScanOk(result.scanOk);
      const warning = result.warning ? localizeBackendMessage(result.warning) : null;
      setScanWarning(warning);
      setScanError(null);
      setScanCount((count) => count + 1);
      if (result.adapter) {
        setAdapters((prev) =>
          prev.map((a) =>
            a.id.toLowerCase() === result.adapter.id.toLowerCase() ? result.adapter : a,
          ),
        );
      }
      return {
        ok: true,
        error: null,
        warning,
        found: freshKeys.size,
      };
    } catch (error) {
      if (adapterIdRef.current.toLowerCase() !== target.toLowerCase()) {
        return { ok: false, error: null, warning: null, found: 0 };
      }
      const message = normalizeError(error);
      setScanError(message);
      setScanOk(false);
      return { ok: false, error: message, warning: null, found: 0 };
    } finally {
      inflightRef.current.delete(target);
      if (adapterIdRef.current.toLowerCase() === target.toLowerCase()) {
        setScanning(false);
      }
    }
  }, []);

  // Background scan loop: the scan runs, then the next one starts after the
  // remainder of the configured interval, so the update period ≈ intervalSec.
  useEffect(() => {
    if (!adapterId || paused || snapshot) return;
    let cancelled = false;
    let timer: number | undefined;

    const loop = async () => {
      if (cancelled) return;
      const started = performance.now();
      await scanOnce();
      if (cancelled) return;
      const elapsed = performance.now() - started;
      const delay = Math.max(150, intervalSec * 1000 - elapsed);
      timer = window.setTimeout(() => void loop(), delay);
    };

    void loop();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [adapterId, paused, intervalSec, scanOnce, snapshot]);

  // Sliding expiry for already-offline networks (runs even when paused, so
  // "не видна дольше N минут" keeps holding for the offline list).
  useEffect(() => {
    if (!autoRemoveMissing) return;
    const sweep = () => {
      const map = entriesRef.current;
      const expireMs = expireMinutes * 60_000;
      const now = Date.now();
      let removed = 0;
      for (const [key, net] of map) {
        if (!net.offline) continue;
        const since = net.lastSeenAt ?? net.offlineSince ?? now;
        if (now - since >= expireMs) {
          map.delete(key);
          removed += 1;
        }
      }
      if (removed > 0) setNetworks(Array.from(map.values()));
    };
    const id = window.setInterval(sweep, 10_000);
    return () => window.clearInterval(id);
  }, [autoRemoveMissing, expireMinutes]);

  /**
   * Permanently removes the Offline networks (missed 3+ scans in a row). Grace
   * period rows that were only missing from the last chunked scan are kept so
   * a flaky USB adapter does not lose healthy networks.
   */
  const clearInactive = useCallback((): number => {
    let removed = 0;
    for (const [key, net] of entriesRef.current) {
      if (net.offline) {
        entriesRef.current.delete(key);
        removed += 1;
      }
    }
    if (removed > 0) setNetworks(Array.from(entriesRef.current.values()));
    return removed;
  }, []);

  const removeNetwork = useCallback((bssid: string) => {
    const key = bssid.toLowerCase();
    if (entriesRef.current.delete(key)) {
      setNetworks(Array.from(entriesRef.current.values()));
    }
  }, []);

  /* ----------------------------- Snapshots --------------------------- */

  const loadSnapshot = useCallback((payload: SnapshotPayload) => {
    const { meta, networks: list } = parseSnapshot(payload);
    const ignored = ignoredRef.current;
    const visible = list.filter((net) => !ignored.has(net.bssid.toLowerCase()));
    const map = new Map<string, NetworkInfo>();
    for (const net of visible) map.set(net.bssid.toLowerCase(), net);
    const nextMeta = visible.length === list.length ? meta : { ...meta, count: visible.length };
    entriesRef.current = map;
    snapshotRef.current = nextMeta;
    lastScanAtRef.current = nextMeta.capturedAt;
    setSnapshot(nextMeta);
    setNetworks(visible);
    setLastScanAt(nextMeta.capturedAt);
    setScanError(null);
    setScanWarning(null);
    setScanOk(true);
    setScanning(false);
    // Loading a snapshot switches the app to Snapshot mode and pauses the
    // live background scanning automatically.
    onSnapshotPauseRef.current?.();
  }, []);

  const exitSnapshot = useCallback(() => {
    snapshotRef.current = null;
    setSnapshot(null);
    entriesRef.current = new Map();
    setNetworks([]);
    lastScanAtRef.current = null;
    setLastScanAt(null);
    setScanWarning(null);
    setScanError(null);
    setScanOk(true);
    setScanCount(0);
  }, []);

  /* ----------------------------- Connection -------------------------- */

  const pollConnection = useCallback(async () => {
    const target = adapterIdRef.current;
    if (!target || pollBusyRef.current) return;
    pollBusyRef.current = true;
    try {
      const info = await getConnection(target);
      if (adapterIdRef.current.toLowerCase() !== target.toLowerCase()) return;
      setConnection(info);
      setConnectionError(null);
      if (!info.connected) {
        setConnectionHistory((prev) => (prev.length ? [] : prev));
        return;
      }
      const sample: ConnectionSample = {
        t: info.timestampMs || Date.now(),
        rssi: isValidRssi(info.rssiDbm) ? info.rssiDbm : Math.round(info.signalQuality / 2 - 100),
        quality: info.signalQuality,
        rx: info.rxRateMbps,
        tx: info.txRateMbps,
      };
      setConnectionHistory((prev) => {
        const last = prev[prev.length - 1];
        let next: ConnectionSample[];
        if (last && last.t === sample.t) {
          next = [...prev.slice(0, -1), sample];
        } else {
          next = [...prev, sample];
        }
        // The browser demo seeds a short history so the live charts are populated at once.
        const seeded = prev.length === 0 && !IS_TAURI ? seedConnectionHistory(sample) : next;
        return seeded.slice(-MAX_CONNECTION_SAMPLES);
      });
    } catch (error) {
      if (adapterIdRef.current.toLowerCase() === target.toLowerCase()) {
        setConnectionError(normalizeError(error));
      }
    } finally {
      pollBusyRef.current = false;
    }
  }, []);

  // Connection polling (independent from the scan pause).
  useEffect(() => {
    if (!adapterId) return;
    void pollConnection();
    const id = window.setInterval(
      () => void pollConnection(),
      Math.max(1, intervalConnectionSec) * 1000,
    );
    return () => window.clearInterval(id);
  }, [adapterId, pollConnection, intervalConnectionSec]);

  const disconnect = useCallback(async () => {
    const target = adapterIdRef.current;
    if (!target) return;
    await disconnectConnection(target);
    await pollConnection();
  }, [pollConnection]);

  const connect = useCallback(
    async (net: NetworkInfo): Promise<'flyout' | 'mock'> => {
      const target = adapterIdRef.current;
      if (!target) throw new Error(t('errors.adapterNotSelected'));
      const mode = await connectNetwork(target, net.bssid);
      await pollConnection();
      return mode;
    },
    [pollConnection],
  );

  const adapter =
    adapters.find((a) => a.id.toLowerCase() === adapterId.toLowerCase()) ?? null;
  const connectedBssid = connection?.connected ? connection.bssid : null;

  return {
    adapters,
    adaptersLoading,
    adaptersError,
    adapterId,
    adapter,
    selectAdapter,
    refreshAdapters,
    networks,
    lastScanAt,
    scanOk,
    scanWarning,
    scanError,
    scanning,
    scanCount,
    scanNow: scanOnce,
    clearInactive,
    removeNetwork,
    snapshot,
    loadSnapshot,
    exitSnapshot,
    connection,
    connectionError,
    connectionHistory,
    connectedBssid,
    disconnect,
    connect,
    pollConnection,
  };
}
