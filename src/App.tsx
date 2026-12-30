import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Info, TriangleAlert, X } from 'lucide-react';
import { useSettings } from './hooks/useSettings';
import { useI18n } from './hooks/useI18n';
import { useScanner } from './hooks/useScanner';
import { useMediaQuery } from './hooks/useMediaQuery';
import {
  channelNeighbors,
  countActiveFilters,
  DEFAULT_FILTER,
  selectNetworks,
  type FilterState,
} from './lib/select';
import { IS_TAURI, refreshNetwork } from './lib/api';
import {
  copyText,
  cx,
  displaySsid,
  formatDateTime,
  isLocationError,
  networksWord,
  normalizeError,
  timestampSlug,
} from './lib/format';
import { buildCsv, buildNetworkReport, openSnapshotTextFile, saveTextFile } from './lib/report';
import { clearColumnWidths } from './lib/columns';
import type {
  DetailState,
  NetworkInfo,
  SnapshotPayload,
  TabId,
  ToastMessage,
  ToastTone,
} from './types';
import type { ChartTheme } from './components/charts-canvas';
import { TitleBar } from './components/TitleBar';
import { TopToolbar, type SearchFocusRequest } from './components/TopToolbar';
import { BottomTabBar, NavRail, TabsBar } from './components/Tabs';
import { ScannerView } from './components/ScannerView';
import { DetailSheet } from './components/DetailSheet';
import { ConnectionView } from './components/ConnectionView';
import { WirelessStatsView } from './components/WirelessStatsView';
import { StationsView } from './components/StationsView';
import { StatusBar } from './components/StatusBar';
import { Preferences } from './components/Preferences';
import { AboutModal } from './components/AboutModal';

const MAX_DETAIL_HISTORY = 60;
const MAX_NET_HISTORY = 360;
const SIDEBAR_KEY = 'wifly.sidebar.v1';
const LEGACY_SIDEBAR_KEY = 'spectra.sidebar.v1';
const RAIL_KEY = 'wifly.rail.v1';
const LEGACY_RAIL_KEY = 'spectra.rail.v1';
const MONITOR_KEY = 'wifly.monitor.v1';
const LEGACY_MONITOR_KEY = 'spectra.monitor.v1';

type SignalPoint = { t: number; rssi: number; quality: number };

function initialSidebarCollapsed(): boolean {
  try {
    const value = localStorage.getItem(SIDEBAR_KEY) ?? localStorage.getItem(LEGACY_SIDEBAR_KEY);
    return value === '1';
  } catch {
    return false;
  }
}

/** Left navigation rail: collapsed (48px icon strip) by default. */
function initialRailCollapsed(): boolean {
  try {
    const value = localStorage.getItem(RAIL_KEY) ?? localStorage.getItem(LEGACY_RAIL_KEY);
    return value == null ? true : value === '1';
  } catch {
    return true;
  }
}

function initialMonitorMode(): boolean {
  // Monitor Mode exists only as a browser-demo simulation.
  if (IS_TAURI) return false;
  try {
    return (localStorage.getItem(MONITOR_KEY) ?? localStorage.getItem(LEGACY_MONITOR_KEY)) === '1';
  } catch {
    return false;
  }
}

function neighborSignature(list: NetworkInfo[]): string {
  return list.map((n) => `${n.bssid}:${n.rssi}`).join('|');
}

function App() {
  const { settings, update } = useSettings();
  const { t, setLocale } = useI18n();
  // Loading a snapshot automatically puts live scanning on pause (Snapshot mode).
  const pauseForSnapshot = useCallback(() => update({ paused: true }), [update]);
  const scanner = useScanner(settings, pauseForSnapshot);

  useEffect(() => {
    setLocale(settings.language);
  }, [settings.language, setLocale]);

  const [tab, setTab] = useState<TabId>('scanner');
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [selectedBssid, setSelectedBssid] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterState>(DEFAULT_FILTER);
  const [detail, setDetail] = useState<DetailState | null>(null);
  const detailRef = useRef<DetailState | null>(detail);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [monitorMode, setMonitorMode] = useState<boolean>(initialMonitorMode);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(initialSidebarCollapsed);
  const [railCollapsed, setRailCollapsed] = useState<boolean>(initialRailCollapsed);
  const toastIdRef = useRef(0);
  const [searchFocus, setSearchFocus] = useState<SearchFocusRequest | null>(null);

  const isDesktop = useMediaQuery('(min-width: 1024px)');
  const monitorAvailable = !IS_TAURI;

  /* ----------------------------- Toasts ----------------------------- */

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((toast) => toast.id !== id));
  }, []);

  const pushToast = useCallback(
    (title: string, text?: string, tone: ToastTone = 'info') => {
      toastIdRef.current += 1;
      const id = toastIdRef.current;
      setToasts((prev) => [...prev.slice(-3), { id, title, text, tone }]);
      window.setTimeout(() => dismissToast(id), tone === 'error' ? 6200 : 3800);
    },
    [dismissToast],
  );

  /* ----------------------------- Theme ------------------------------ */

  const [systemLight, setSystemLight] = useState<boolean>(() =>
    typeof window !== 'undefined'
      ? window.matchMedia('(prefers-color-scheme: light)').matches
      : false,
  );

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = () => setSystemLight(media.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  const resolvedTheme: ChartTheme =
    settings.theme === 'system' ? (systemLight ? 'light' : 'dark') : settings.theme;

  const toggleTheme = useCallback(() => {
    update({ theme: resolvedTheme === 'dark' ? 'light' : 'dark' });
  }, [resolvedTheme, update]);

  const toggleAnimations = useCallback(() => {
    const next = !settings.animations;
    update({ animations: next });
    pushToast(
      next ? t('app.motion.onTitle') : t('app.motion.offTitle'),
      next ? t('app.motion.onText') : t('app.motion.offText'),
      'info',
    );
  }, [settings.animations, update, pushToast, t]);

  /* --------------------- Pause / Monitor Mode ----------------------- */

  const togglePause = useCallback(() => {
    if (scanner.snapshot) {
      // Start while a snapshot is open: leave Snapshot mode and return to live air.
      scanner.exitSnapshot();
      update({ paused: false });
      pushToast(
        t('app.snapshot.exitedTitle'),
        t('app.snapshot.exitedRunning'),
        'success',
      );
      return;
    }
    const next = !settings.paused;
    update({ paused: next });
    pushToast(
      next ? t('app.pause.pausedTitle') : t('app.pause.resumedTitle'),
      next
        ? t('app.pause.pausedText')
        : t('app.pause.resumedText', { sec: settings.intervalSec }),
      next ? 'info' : 'success',
    );
  }, [
    scanner.snapshot,
    scanner.exitSnapshot,
    settings.paused,
    settings.intervalSec,
    update,
    pushToast,
    t,
  ]);

  const setMonitor = useCallback(
    (next: boolean) => {
      if (!monitorAvailable) {
        pushToast(
          t('app.monitor.unavailableTitle'),
          t('app.monitor.unavailableText'),
          'info',
        );
        return;
      }
      setMonitorMode(next);
      try {
        localStorage.setItem(MONITOR_KEY, next ? '1' : '0');
      } catch {
        /* ignore */
      }
      pushToast(
        next ? t('app.monitor.onTitle') : t('app.monitor.offTitle'),
        next ? t('app.monitor.onText') : t('app.monitor.offText'),
        next ? 'success' : 'info',
      );
    },
    [monitorAvailable, pushToast, t],
  );
  const toggleMonitor = useCallback(() => setMonitor(!monitorMode), [monitorMode, setMonitor]);
  const enableMonitor = useCallback(() => setMonitor(true), [setMonitor]);

  /* ----------------------------- Filters ---------------------------- */

  const updateFilter = useCallback((patch: Partial<FilterState>) => {
    setFilter((prev) => ({ ...prev, ...patch }));
  }, []);

  const resetFilters = useCallback(() => {
    setFilter((prev) => ({ ...DEFAULT_FILTER, search: prev.search }));
  }, []);

  const resetAllFilters = useCallback(() => {
    setFilter({ ...DEFAULT_FILTER });
  }, []);

  const filterCount = countActiveFilters(filter);

  // 1st toolbar button: toggles the left navigation rail (48px ↔ 180px).
  const toggleRail = useCallback(() => {
    setRailCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(RAIL_KEY, next ? '1' : '0');
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);

  // 2nd toolbar button: toggles the Filters column (230px ↔ 40px compact
  // vertical plank) on desktop, or the filters drawer below 1024px. Fully
  // independent from the navigation rail.
  const toggleFilters = useCallback(() => {
    if (isDesktop) {
      setSidebarCollapsed((prev) => {
        const next = !prev;
        try {
          localStorage.setItem(SIDEBAR_KEY, next ? '1' : '0');
        } catch {
          /* ignore */
        }
        return next;
      });
    } else {
      setDrawerOpen((prev) => !prev);
    }
  }, [isDesktop]);

  const dismissSidebar = useCallback(() => {
    if (isDesktop) {
      setSidebarCollapsed((prev) => {
        if (prev) return prev;
        try {
          localStorage.setItem(SIDEBAR_KEY, '1');
        } catch {
          /* ignore */
        }
        return true;
      });
    } else {
      setDrawerOpen(false);
    }
  }, [isDesktop]);

  const filtersExpanded = isDesktop ? !sidebarCollapsed : drawerOpen;

  const handleTabChange = useCallback((next: TabId) => {
    setTab(next);
    setDrawerOpen(false);
  }, []);

  /* --------------------------- Derived lists ------------------------ */

  const displayed = useMemo(
    () =>
      selectNetworks(
        scanner.networks,
        filter,
        scanner.connectedBssid,
        settings.pinConnected,
        settings,
      ),
    [scanner.networks, filter, scanner.connectedBssid, settings],
  );

  const selectedKey = selectedBssid?.toLowerCase() ?? null;
  const selectedNet = useMemo(
    () => displayed.find((net) => net.bssid.toLowerCase() === selectedKey) ?? null,
    [displayed, selectedKey],
  );

  // Live RSSI/quality history per BSSID, accumulated from every scan, feeds the
  // timeline of the Network details panel (independent of the frozen snapshot).
  const netHistoryRef = useRef<Map<string, SignalPoint[]>>(new Map());
  const selectedHistory = useMemo<SignalPoint[]>(() => {
    const map = netHistoryRef.current;
    const present = new Set<string>();
    for (const net of scanner.networks) {
      const key = net.bssid.toLowerCase();
      present.add(key);
      if (net.offline) continue;
      const points = map.get(key) ?? [];
      const last = points[points.length - 1];
      if (!last || last.rssi !== net.rssi || last.quality !== net.quality) {
        const t = net.lastSeenAt ?? Date.now();
        points.push({
          t: last ? Math.max(t, last.t + 1) : t,
          rssi: net.rssi,
          quality: net.quality,
        });
        if (points.length > MAX_NET_HISTORY) points.shift();
        map.set(key, points);
      }
    }
    for (const key of Array.from(map.keys())) if (!present.has(key)) map.delete(key);
    const key = selectedBssid?.toLowerCase();
    if (!key) return [];
    const points = map.get(key);
    return points ? [...points] : [];
  }, [scanner.networks, selectedBssid]);

  // Keep a valid selection while rows are filtered or removed.
  useEffect(() => {
    if (displayed.length === 0) return;
    if (!selectedKey || !displayed.some((net) => net.bssid.toLowerCase() === selectedKey)) {
      setSelectedBssid(displayed[0].bssid);
    }
  }, [displayed, selectedKey]);

  const activeInLastScan = useMemo(() => {
    if (scanner.lastScanAt == null) return 0;
    let n = 0;
    for (const net of scanner.networks) if (net.lastSeenAt === scanner.lastScanAt) n += 1;
    return n;
  }, [scanner.networks, scanner.lastScanAt]);

  /* --------------------------- Adapter change ----------------------- */

  const prevAdapterRef = useRef(scanner.adapterId);
  useEffect(() => {
    if (prevAdapterRef.current && prevAdapterRef.current !== scanner.adapterId) {
      setDetail(null);
      setSelectedBssid(null);
      setDrawerOpen(false);
    }
    prevAdapterRef.current = scanner.adapterId;
  }, [scanner.adapterId]);

  // Track the open card so an in-flight refresh can detect that it was closed.
  useEffect(() => {
    detailRef.current = detail;
  }, [detail]);

  /* ----------------------------- Details ---------------------------- */

  const openDetails = useCallback(
    (net: NetworkInfo) => {
      const target =
        scanner.networks.find((item) => item.bssid.toLowerCase() === net.bssid.toLowerCase()) ??
        net;
      const now = Date.now();
      setSelectedBssid(target.bssid);
      setDetail({
        // The snapshot is frozen at the moment of opening; background scans never
        // overwrite it — only the explicit "Обновить" button does.
        snapshot: { ...target },
        capturedAt: now,
        history: [{ t: now, rssi: target.rssi, quality: target.quality }],
        neighbors: channelNeighbors(scanner.networks, target),
        refreshing: false,
        error: null,
        updated: false,
      });
    },
    [scanner.networks],
  );

  const closeDetails = useCallback(() => setDetail(null), []);

  // While the card is open, live scans append history points and refresh the
  // neighbour list, but never touch the frozen snapshot itself.
  const detailBssid = detail?.snapshot.bssid ?? null;
  useEffect(() => {
    if (!detailBssid) return;
    const live = scanner.networks.find(
      (net) => net.bssid.toLowerCase() === detailBssid.toLowerCase(),
    );
    if (!live) return;
    setDetail((prev) => {
      if (!prev) return prev;
      const last = prev.history[prev.history.length - 1];
      const changed = !last || last.rssi !== live.rssi || last.quality !== live.quality;
      const neighbors = channelNeighbors(scanner.networks, prev.snapshot);
      const neighborsChanged =
        neighborSignature(prev.neighbors) !== neighborSignature(neighbors);
      if (!changed && !neighborsChanged) return prev;
      const history = changed
        ? [
            ...prev.history,
            {
              t: last ? Math.max(live.lastSeenAt ?? Date.now(), last.t + 1) : Date.now(),
              rssi: live.rssi,
              quality: live.quality,
            },
          ].slice(-MAX_DETAIL_HISTORY)
        : prev.history;
      return { ...prev, history, neighbors };
    });
  }, [scanner.networks, detailBssid]);

  const refreshDetails = useCallback(async () => {
    if (!detail || detail.refreshing) return;
    const bssid = detail.snapshot.bssid;
    const openedAt = detail.capturedAt;
    const adapterId = scanner.adapterId;

    if (!adapterId) {
      setDetail((prev) =>
        prev && prev.snapshot.bssid === bssid
          ? {
              ...prev,
              error: t('app.details.noAdapter'),
            }
          : prev,
      );
      return;
    }

    setDetail((prev) =>
      prev && prev.snapshot.bssid === bssid ? { ...prev, refreshing: true, error: null } : prev,
    );

    try {
      const fresh = await refreshNetwork(adapterId, bssid);
      const now = Date.now();
      // The card may have been closed (or switched to another network) while the
      // request was in flight — drop the result quietly in that case.
      if (
        !detailRef.current ||
        detailRef.current.snapshot.bssid !== bssid ||
        detailRef.current.capturedAt !== openedAt
      ) {
        return;
      }

      if (!fresh) {
        const message = t('app.details.notFound', { bssid });
        setDetail((prev) =>
          prev && prev.snapshot.bssid === bssid
            ? { ...prev, refreshing: false, error: message }
            : prev,
        );
        pushToast(t('app.details.notFoundTitle'), message, 'error');
        return;
      }

      const freshNetworks = [
        ...scanner.networks.filter(
          (item) => item.bssid.toLowerCase() !== bssid.toLowerCase(),
        ),
        fresh,
      ];

      setDetail((prev) => {
        if (!prev || prev.snapshot.bssid !== bssid) return prev;
        const history = [
          ...prev.history,
          { t: now, rssi: fresh.rssi, quality: fresh.quality },
        ].slice(-MAX_DETAIL_HISTORY);
        return {
          ...prev,
          snapshot: { ...fresh },
          capturedAt: now,
          history,
          neighbors: channelNeighbors(freshNetworks, fresh),
          refreshing: false,
          error: null,
          updated: true,
        };
      });

      pushToast(
        t('app.details.refreshedTitle'),
        t('app.details.refreshedText', {
          name: displaySsid(fresh),
          rssi: fresh.rssi,
          channel: fresh.channel,
          width: fresh.width,
        }),
        'success',
      );
    } catch (error) {
      const message = t('app.details.refreshFailed', { error: normalizeError(error) });
      setDetail((prev) =>
        prev && prev.snapshot.bssid === bssid
          ? { ...prev, refreshing: false, error: message }
          : prev,
      );
      pushToast(t('app.details.refreshFailedTitle'), normalizeError(error), 'error');
    }
  }, [detail, scanner.adapterId, scanner.networks, pushToast, t]);

  const detailConnected = Boolean(
    detail &&
      scanner.connectedBssid &&
      detail.snapshot.bssid.toLowerCase() === scanner.connectedBssid.toLowerCase(),
  );

  const handleCopyReport = useCallback(async () => {
    if (!detail) return;
    const ok = await copyText(buildNetworkReport(detail, detailConnected));
    pushToast(
      ok ? t('app.details.copiedTitle') : t('app.copyFailed'),
      ok
        ? t('app.details.copiedText', {
            name: displaySsid(detail.snapshot),
            time: formatDateTime(detail.capturedAt),
            count: detail.snapshot.ieCount ?? detail.snapshot.ies.length,
          })
        : t('app.clipboardUnavailable'),
      ok ? 'success' : 'error',
    );
  }, [detail, detailConnected, pushToast, t]);

  /* ----------------------------- Scanning --------------------------- */

  const handleRefresh = useCallback(async () => {
    // Refresh / F5 while a snapshot is open leaves Snapshot mode and scans live air.
    if (scanner.snapshot) {
      scanner.exitSnapshot();
      update({ paused: false });
    }
    if (!scanner.adapterId) {
      pushToast(t('app.scan.noAdapterTitle'), t('app.scan.noAdapterText'), 'error');
      return;
    }
    const outcome = await scanner.scanNow();
    if (outcome.skipped) return;
    if (outcome.ok) {
      pushToast(
        t('app.scan.doneTitle'),
        t('app.scan.doneText', {
          count: outcome.found,
          networks: networksWord(outcome.found),
        }),
        'success',
      );
    } else if (outcome.error) {
      pushToast(
        t('app.scan.errorTitle'),
        isLocationError(outcome.error)
          ? `${outcome.error}${t('app.locationHint')}`
          : outcome.error,
        'error',
      );
    }
  }, [
    scanner.snapshot,
    scanner.exitSnapshot,
    scanner.adapterId,
    scanner.scanNow,
    update,
    pushToast,
    t,
  ]);

  const handleClearInactive = useCallback(() => {
    if (scanner.snapshot) return;
    const removed = scanner.clearInactive();
    pushToast(
      removed > 0
        ? t('app.clear.removedTitle', { count: removed, networks: networksWord(removed) })
        : t('app.clear.noneTitle'),
      removed > 0 ? t('app.clear.removedText') : t('app.clear.noneText'),
      removed > 0 ? 'success' : 'info',
    );
  }, [scanner.snapshot, scanner.clearInactive, pushToast, t]);

  /* ----------------------------- Snapshots -------------------------- */

  const handleSaveSnapshot = useCallback(async () => {
    if (scanner.networks.length === 0) return;
    const now = Date.now();
    const slug = timestampSlug(now);
    const payload: SnapshotPayload = {
      app: 'wifly',
      version: 1,
      capturedAt: scanner.lastScanAt ?? now,
      adapterName: scanner.adapter?.name ?? null,
      networks: scanner.networks,
    };
    try {
      const saved = await saveTextFile(
        `wifly-snapshot-${slug}.json`,
        JSON.stringify(payload, null, 2),
        'application/json',
        'snapshot',
      );
      if (!saved) return;
      pushToast(
        t('app.snapshot.savedTitle'),
        t('app.snapshot.savedText', {
          file: saved.name,
          count: scanner.networks.length,
          networks: networksWord(scanner.networks.length),
        }),
        'success',
      );
    } catch (error) {
      pushToast(t('app.snapshot.saveFailed'), normalizeError(error), 'error');
    }
  }, [scanner.networks, scanner.lastScanAt, scanner.adapter, pushToast, t]);

  const handleOpenSnapshot = useCallback(async () => {
    try {
      const picked = await openSnapshotTextFile();
      if (!picked) return;
      let data: unknown;
      try {
        data = JSON.parse(picked.text);
      } catch {
        throw new Error(t('app.snapshot.invalidJson'));
      }
      scanner.loadSnapshot(data as SnapshotPayload);
      setDetail(null);
      setSelectedBssid(null);
      setDrawerOpen(false);
      setTab('scanner');
      const count =
        data && typeof data === 'object' && Array.isArray((data as SnapshotPayload).networks)
          ? (data as SnapshotPayload).networks.length
          : 0;
      pushToast(
        t('app.snapshot.loadedTitle'),
        t('app.snapshot.loadedText', {
          file: picked.name,
          count,
          networks: networksWord(count),
        }),
        'success',
      );
    } catch (error) {
      pushToast(t('app.snapshot.openFailed'), normalizeError(error), 'error');
    }
  }, [scanner.loadSnapshot, pushToast, t]);

  const handleExitSnapshot = useCallback(() => {
    scanner.exitSnapshot();
    pushToast(
      t('app.snapshot.exitedTitle'),
      settings.paused ? t('app.snapshot.exitedPaused') : t('app.snapshot.exitedRunning'),
      'info',
    );
  }, [scanner.exitSnapshot, settings.paused, pushToast, t]);

  const handleExportCsv = useCallback(async () => {
    if (displayed.length === 0) return;
    const slug = timestampSlug(Date.now());
    try {
      const saved = await saveTextFile(
        `wifly-networks-${slug}.csv`,
        buildCsv(displayed),
        'text/csv',
        'csv',
      );
      if (!saved) return;
      pushToast(
        t('app.export.doneTitle'),
        t('app.export.doneText', {
          file: saved.name,
          count: displayed.length,
          networks: networksWord(displayed.length),
        }),
        'success',
      );
    } catch (error) {
      pushToast(t('app.export.failedTitle'), normalizeError(error), 'error');
    }
  }, [displayed, pushToast, t]);

  /* --------------------------- Row actions -------------------------- */

  const handleCopySsid = useCallback(
    async (net: NetworkInfo) => {
      const text = net.hidden || !net.ssid ? displaySsid(net) : net.ssid;
      const ok = await copyText(text);
      pushToast(
        ok ? t('app.copy.ssidTitle') : t('app.copyFailed'),
        ok ? text : t('app.clipboardUnavailable'),
        ok ? 'success' : 'error',
      );
    },
    [pushToast, t],
  );

  const handleCopyBssid = useCallback(
    async (net: NetworkInfo) => {
      const ok = await copyText(net.bssid);
      pushToast(
        ok ? t('app.copy.bssidTitle') : t('app.copyFailed'),
        ok ? net.bssid : t('app.clipboardUnavailable'),
        ok ? 'success' : 'error',
      );
    },
    [pushToast, t],
  );

  const handleRemove = useCallback(
    (net: NetworkInfo) => {
      if (
        scanner.connectedBssid &&
        scanner.connectedBssid.toLowerCase() === net.bssid.toLowerCase()
      ) {
        pushToast(
          t('app.remove.connectedTitle'),
          t('app.remove.connectedText'),
          'error',
        );
        return;
      }
      scanner.removeNetwork(net.bssid);
      pushToast(
        t('app.remove.doneTitle'),
        t('app.remove.doneText', { name: displaySsid(net), bssid: net.bssid }),
        'info',
      );
    },
    [scanner.connectedBssid, scanner.removeNetwork, pushToast, t],
  );

  const handleIgnore = useCallback(
    (net: NetworkInfo) => {
      const key = net.bssid.toLowerCase();
      const current = settings.ignoredNetworks ?? [];
      if (!current.some((item) => item.bssid.toLowerCase() === key)) {
        update({
          ignoredNetworks: [
            ...current,
            {
              bssid: net.bssid,
              ssid: net.ssid ?? '',
              hidden: Boolean(net.hidden || !net.ssid),
            },
          ],
        });
      }
      setDetail((prev) =>
        prev && prev.snapshot.bssid.toLowerCase() === key ? null : prev,
      );
      setSelectedBssid((prev) =>
        prev && prev.toLowerCase() === key ? null : prev,
      );
      pushToast(
        t('app.ignore.doneTitle'),
        t('app.ignore.doneText', { name: displaySsid(net), bssid: net.bssid }),
        'info',
      );
    },
    [settings.ignoredNetworks, update, pushToast, t],
  );

  const handleConnect = useCallback(
    async (net: NetworkInfo) => {
      try {
        const mode = await scanner.connect(net);
        if (mode === 'flyout') {
          pushToast(
            t('app.connect.flyoutTitle'),
            t('app.connect.flyoutText'),
            'info',
          );
        } else {
          pushToast(
            t('app.connect.doneTitle'),
            t('app.connect.doneText', { name: displaySsid(net), bssid: net.bssid }),
            'success',
          );
        }
      } catch (error) {
        pushToast(t('app.connect.failedTitle'), normalizeError(error), 'error');
      }
    },
    [scanner.connect, pushToast, t],
  );

  const handleDisconnect = useCallback(async () => {
    try {
      await scanner.disconnect();
      pushToast(t('app.disconnect.doneTitle'), t('app.disconnect.doneText'), 'success');
    } catch (error) {
      pushToast(t('app.disconnect.failedTitle'), normalizeError(error), 'error');
    }
  }, [scanner.disconnect, pushToast, t]);

  /* --------------------------- Shortcuts ---------------------------- */

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (prefsOpen || aboutOpen) return;
      const target = event.target as HTMLElement | null;
      const typing = Boolean(
        target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.isContentEditable),
      );

      if (event.key === 'F5') {
        event.preventDefault();
        void handleRefresh();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        setTab('scanner');
        setSearchFocus((prev) => ({ seq: (prev?.seq ?? 0) + 1, select: true }));
        return;
      }
      if (event.key === '/' && !typing) {
        event.preventDefault();
        setTab('scanner');
        setSearchFocus((prev) => ({ seq: (prev?.seq ?? 0) + 1, select: false }));
        return;
      }
      if (event.key === 'Escape') {
        if (detail) {
          setDetail(null);
          return;
        }
        if (drawerOpen) setDrawerOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handleRefresh, detail, drawerOpen, prefsOpen, aboutOpen]);

  const openPrefs = useCallback(() => setPrefsOpen(true), []);
  const closePrefs = useCallback(() => setPrefsOpen(false), []);
  const openAbout = useCallback(() => setAboutOpen(true), []);
  const closeAbout = useCallback(() => setAboutOpen(false), []);
  const handleCountryChange = useCallback(
    (country: string) => update({ country }),
    [update],
  );
  const handleSavePrefs = useCallback(
    (next: typeof settings) => {
      update(next);
      setPrefsOpen(false);
      pushToast(
        t('app.prefs.savedTitle'),
        t('app.prefs.savedText', {
          nav: next.navStyle === 'compact' ? t('app.prefs.navCompact') : t('app.prefs.navTabs'),
          theme:
            next.theme === 'dark'
              ? t('app.prefs.themeDark')
              : next.theme === 'light'
                ? t('app.prefs.themeLight')
                : t('app.prefs.themeSystem'),
          sec: next.intervalSec,
        }),
        'success',
      );
    },
    [update, pushToast, t],
  );

  /* ------------------------------ Render ---------------------------- */

  return (
    <div className="app" data-mode={IS_TAURI ? 'native' : 'demo'}>
      <TitleBar onOpenAbout={openAbout} />

      <TopToolbar
        adapters={scanner.adapters}
        adapter={scanner.adapter}
        adaptersLoading={scanner.adaptersLoading}
        onSelectAdapter={scanner.selectAdapter}
        onRefreshAdapters={scanner.refreshAdapters}
        paused={settings.paused}
        scanning={scanner.scanning}
        onTogglePause={togglePause}
        onRefresh={() => void handleRefresh()}
        onClearInactive={handleClearInactive}
        onSaveSnapshot={() => void handleSaveSnapshot()}
        onOpenSnapshot={() => void handleOpenSnapshot()}
        onExportCsv={() => void handleExportCsv()}
        search={filter.search}
        onSearchChange={(value) => updateFilter({ search: value })}
        searchFocus={searchFocus}
        filterCount={filterCount}
        filtersExpanded={filtersExpanded}
        onToggleFilters={toggleFilters}
        railCollapsed={railCollapsed}
        onToggleRail={toggleRail}
        showRailToggle={settings.navStyle !== 'tabs'}
        animations={settings.animations}
        onToggleAnimations={toggleAnimations}
        resolvedTheme={resolvedTheme}
        onToggleTheme={toggleTheme}
        monitorMode={monitorMode}
        onToggleMonitor={toggleMonitor}
        monitorAvailable={monitorAvailable}
        snapshotActive={Boolean(scanner.snapshot)}
        hasNetworks={scanner.networks.length > 0}
        onOpenPrefs={openPrefs}
      />

      {settings.navStyle === 'tabs' && (
        <TabsBar
          tab={tab}
          onChange={handleTabChange}
          networkCount={scanner.networks.length}
          monitorMode={monitorMode}
        />
      )}

      <div className="app-shell">
        {settings.navStyle !== 'tabs' && (
          <NavRail
            tab={tab}
            onChange={handleTabChange}
            networkCount={scanner.networks.length}
            monitorMode={monitorMode}
            collapsed={railCollapsed}
            onToggle={toggleRail}
            onOpenPrefs={openPrefs}
          />
        )}

        <main className="app-main" aria-label={t('app.mainAria')}>
        {scanner.snapshot && (
          <div className="snapshot-banner" role="status">
            <Info size={15} />
            <span className="snapshot-banner-text">
              {t('app.snapshot.bannerText', {
                time: formatDateTime(scanner.snapshot.capturedAt),
                count: scanner.snapshot.count,
                networks: networksWord(scanner.snapshot.count),
                adapter: scanner.snapshot.adapterName ? ` · ${scanner.snapshot.adapterName}` : '',
              })}
            </span>
            <button type="button" className="btn btn-outline btn-sm" onClick={handleExitSnapshot}>
              {t('app.snapshot.bannerExit')}
            </button>
          </div>
        )}

        {!scanner.snapshot && scanner.scanWarning && (
          <div className="banner banner-warn main-banner" role="status">
            <TriangleAlert size={14} />
            <span>
              {scanner.scanWarning}
              {isLocationError(scanner.scanWarning) ? t('app.locationHint') : ''}
            </span>
          </div>
        )}

        {tab === 'scanner' && (
          <ScannerView
            scanner={scanner}
            settings={settings}
            filter={filter}
            displayed={displayed}
            selected={selectedNet}
            selectedHistory={selectedHistory}
            selectedBssid={selectedKey}
            theme={resolvedTheme}
            isDesktop={isDesktop}
            sidebarCollapsed={sidebarCollapsed}
            drawerOpen={drawerOpen}
            onFilterChange={updateFilter}
            onResetFilters={resetFilters}
            onResetAllFilters={resetAllFilters}
            onDismissSidebar={dismissSidebar}
            onToggleFilters={toggleFilters}
            onCountryChange={handleCountryChange}
            onSelect={setSelectedBssid}
            onOpenDetails={openDetails}
            onConnect={(net) => void handleConnect(net)}
            onRemove={handleRemove}
            onIgnore={handleIgnore}
            onCopySsid={(net) => void handleCopySsid(net)}
            onCopyBssid={(net) => void handleCopyBssid(net)}
            onRefresh={() => void handleRefresh()}
          />
        )}

        {tab === 'connection' && (
          <ConnectionView
            adapter={scanner.adapter}
            connection={scanner.connection}
            error={scanner.connectionError}
            history={scanner.connectionHistory}
            theme={resolvedTheme}
            onDisconnect={handleDisconnect}
            onRetry={() => void scanner.pollConnection()}
            onOpenDetails={openDetails}
          />
        )}

        {tab === 'stats' && (
          <WirelessStatsView theme={resolvedTheme} intervalSec={settings.intervalStatsSec} />
        )}

        {tab === 'stations' && (
          <StationsView
            monitorMode={monitorMode}
            monitorAvailable={monitorAvailable}
            onEnableMonitor={enableMonitor}
          />
        )}
        </main>
      </div>

      <StatusBar
        total={scanner.networks.length}
        active={activeInLastScan}
        displayed={displayed.length}
        adapter={scanner.adapter}
        adapterLoading={scanner.adaptersLoading}
        scanning={scanner.scanning}
        paused={settings.paused}
        intervalSec={settings.intervalSec}
        snapshot={scanner.snapshot}
        scanError={scanner.scanError}
      />

      <BottomTabBar tab={tab} onChange={handleTabChange} monitorMode={monitorMode} />

      {detail && (
        <DetailSheet
          detail={detail}
          connected={detailConnected}
          theme={resolvedTheme}
          settings={settings}
          history={selectedHistory}
          refreshing={detail.refreshing}
          onRefresh={() => void refreshDetails()}
          onClose={closeDetails}
          onCopyReport={() => void handleCopyReport()}
          onCopySsid={(net) => void handleCopySsid(net)}
          onCopyBssid={(net) => void handleCopyBssid(net)}
          onConnect={(net) => void handleConnect(net)}
          onIgnore={handleIgnore}
        />
      )}

      {prefsOpen && (
        <Preferences
          settings={settings}
          onSave={handleSavePrefs}
          onClose={closePrefs}
          onResetColumns={clearColumnWidths}
          onOpenAbout={openAbout}
        />
      )}

      {aboutOpen && <AboutModal onClose={closeAbout} />}

      <div className="toast-stack" aria-live="polite" aria-atomic="false">
        {toasts.map((toast) => (
          <div className={cx('toast', `toast-${toast.tone}`)} key={toast.id} role="status">
            <span className="toast-icon">
              {toast.tone === 'success' ? (
                <Check size={16} />
              ) : toast.tone === 'error' ? (
                <TriangleAlert size={16} />
              ) : (
                <Info size={16} />
              )}
            </span>
            <div className="toast-text">
              <div className="toast-title">{toast.title}</div>
              {toast.text && <div className="toast-sub">{toast.text}</div>}
            </div>
            <button
              type="button"
              className="toast-close"
              onClick={() => dismissToast(toast.id)}
              aria-label={t('app.toastCloseAria')}
            >
              <X size={14} />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

export default App;
