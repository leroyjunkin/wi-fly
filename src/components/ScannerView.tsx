import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import {
  Activity,
  Braces,
  Globe,
  Info,
  Maximize2,
  Minimize2,
  Minus,
  PanelBottomOpen,
  PanelTopOpen,
  RadioTower,
  SlidersHorizontal,
} from 'lucide-react';
import type {
  GraphBand,
  GraphMode,
  NetworkInfo,
  ScannerSubTab,
  Settings,
} from '../types';
import type { ScannerApi } from '../hooks/useScanner';
import { countActiveFilters, type FilterState, type SortLevel } from '../lib/select';
import { BAND_DOT, BAND_VALUE, GRAPH_BANDS, networkInBand } from '../lib/channelPlan';
import { cx, displaySsid, networksWord } from '../lib/format';
import { useI18n } from '../hooks/useI18n';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { detectCountryFromAir, useCountryChannels } from '../hooks/useCountryPlan';
import { FilterSidebar } from './FilterSidebar';
import {
  NetworkCards,
  NetworkContextMenu,
  NetworkTable,
  type NetMenuState,
} from './NetworkTable';
import { IeTree, NetworkDetails } from './NetworkDetails';
import { SpectrumCanvas, type ChartTheme } from './charts-canvas';
import { EmptyState } from './ui';

export interface SelectedHistoryPoint {
  t: number;
  rssi: number;
  quality: number;
}

export interface ScannerViewProps {
  scanner: ScannerApi;
  settings: Settings;
  filter: FilterState;
  displayed: NetworkInfo[];
  selected: NetworkInfo | null;
  selectedHistory: SelectedHistoryPoint[];
  selectedBssid: string | null;
  theme: ChartTheme;
  isDesktop: boolean;
  sidebarCollapsed: boolean;
  drawerOpen: boolean;
  onFilterChange: (patch: Partial<FilterState>) => void;
  onResetFilters: () => void;
  onResetAllFilters: () => void;
  onDismissSidebar: () => void;
  /** Expands the desktop Filters column (compact 40px plank → 230px). */
  onToggleFilters: () => void;
  /** Changes the channel-plan country setting (Auto / ALL / regdb code). */
  onCountryChange: (country: string) => void;
  onSelect: (bssid: string) => void;
  onOpenDetails: (net: NetworkInfo) => void;
  onConnect: (net: NetworkInfo) => void;
  onRemove: (net: NetworkInfo) => void;
  onIgnore: (net: NetworkInfo) => void;
  onCopySsid: (net: NetworkInfo) => void;
  onCopyBssid: (net: NetworkInfo) => void;
  onRefresh: () => void;
}

const MODE_OPTIONS: readonly GraphMode[] = ['all', '24', '5', '6'];

/* ---- Split view: persisted list/bottom proportion + collapse state ---- */
const SPLIT_KEY = 'wifly.split.v1';
const SPLIT_MIN = 0.2;
const SPLIT_MAX = 0.8;
const SPLIT_DEFAULT = 0.55;
const SPLIT_DEFAULT_PHONE = 0.45;
const SPLITTER_FALLBACK_PX = 7;
const PANE_MIN_PX = 120;

type HiddenPane = 'list' | 'bottom';

function clampSplit(value: number): number {
  return Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, value));
}

function defaultSplit(): number {
  if (typeof window === 'undefined') return SPLIT_DEFAULT;
  try {
    return window.matchMedia('(max-width: 767px)').matches
      ? SPLIT_DEFAULT_PHONE
      : SPLIT_DEFAULT;
  } catch {
    return SPLIT_DEFAULT;
  }
}

/** List-pane fraction of the scanner workspace (0.2 … 0.8), persisted across sessions. */
function initialSplit(): number {
  try {
    const raw = localStorage.getItem(SPLIT_KEY);
    if (raw != null) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed)) return clampSplit(parsed);
    }
  } catch {
    /* storage may be unavailable – fall back to the default proportion */
  }
  return defaultSplit();
}

export function ScannerView({
  scanner,
  settings,
  filter,
  displayed,
  selected,
  selectedHistory,
  selectedBssid,
  theme,
  isDesktop,
  sidebarCollapsed,
  drawerOpen,
  onFilterChange,
  onResetFilters,
  onResetAllFilters,
  onDismissSidebar,
  onToggleFilters,
  onCountryChange,
  onSelect,
  onOpenDetails,
  onConnect,
  onRemove,
  onIgnore,
  onCopySsid,
  onCopyBssid,
  onRefresh,
}: ScannerViewProps) {
  const { t } = useI18n();
  const subTabs: Array<{ id: ScannerSubTab; label: string; icon: ReactNode }> = [
    { id: 'graphs', label: t('scanner.graphsTab'), icon: <Activity size={13} /> },
    { id: 'details', label: t('scanner.detailsTab'), icon: <Info size={13} /> },
    { id: 'ies', label: t('scanner.iesTab'), icon: <Braces size={13} /> },
  ];
  const [sub, setSub] = useState<ScannerSubTab>('graphs');
  const [graphMode, setGraphMode] = useState<GraphMode>('all');
  /** Band currently maximized over the whole Channel Graphs area (null = normal grid). */
  const [expandedBand, setExpandedBand] = useState<GraphBand | null>(null);
  const [hiddenFromGraph, setHiddenFromGraph] = useState<Set<string>>(() => new Set());
  const [menu, setMenu] = useState<NetMenuState | null>(null);

  const isMobile = useMediaQuery('(max-width: 767px)');
  // The inline usage hint only fits next to the graph controls on a wide header.
  const wideGraphs = useMediaQuery('(min-width: 1200px)');

  /* ------------------- Split view: resize / collapse ------------------ */
  const [split, setSplit] = useState<number>(initialSplit);
  const [hiddenPane, setHiddenPane] = useState<HiddenPane | null>(null);
  const [resizing, setResizing] = useState(false);
  const scannerMainRef = useRef<HTMLDivElement | null>(null);
  const splitterRef = useRef<HTMLDivElement | null>(null);
  const dragPointerRef = useRef<number | null>(null);

  // Save the proportion once the drag settles (and after keyboard resizes).
  useEffect(() => {
    if (resizing) return;
    const id = window.setTimeout(() => {
      try {
        localStorage.setItem(SPLIT_KEY, split.toFixed(4));
      } catch {
        /* ignore storage errors */
      }
    }, 120);
    return () => window.clearTimeout(id);
  }, [split, resizing]);

  useEffect(() => {
    if (!resizing) return;
    document.body.classList.add('split-resizing');
    return () => document.body.classList.remove('split-resizing');
  }, [resizing]);

  /** Clamp a raw list fraction so neither pane drops below PANE_MIN_PX. */
  const clampRatio = useCallback((raw: number): number => {
    const el = scannerMainRef.current;
    if (!el) return clampSplit(raw);
    const rect = el.getBoundingClientRect();
    const handle = splitterRef.current?.getBoundingClientRect().height || SPLITTER_FALLBACK_PX;
    const available = Math.max(1, rect.height - handle);
    const minPx = Math.min(PANE_MIN_PX, available * 0.45);
    const minRatio = Math.max(0.05, Math.min(0.5, minPx / available));
    return Math.min(1 - minRatio, Math.max(minRatio, raw));
  }, []);

  const onSplitterPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragPointerRef.current = event.pointerId;
    setResizing(true);
  }, []);

  const onSplitterPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (dragPointerRef.current !== event.pointerId) return;
      const el = scannerMainRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const handle =
        splitterRef.current?.getBoundingClientRect().height || SPLITTER_FALLBACK_PX;
      const available = Math.max(1, rect.height - handle);
      const raw = (event.clientY - rect.top - handle / 2) / available;
      setSplit(clampRatio(raw));
    },
    [clampRatio],
  );

  const endSplitDrag = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragPointerRef.current !== event.pointerId) return;
    dragPointerRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setResizing(false);
  }, []);

  const onSplitterKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      const step = event.shiftKey ? 0.08 : 0.03;
      let next: number | null = null;
      if (event.key === 'ArrowUp') next = split - step;
      else if (event.key === 'ArrowDown') next = split + step;
      else if (event.key === 'Home') next = SPLIT_MIN;
      else if (event.key === 'End') next = SPLIT_MAX;
      if (next === null) return;
      event.preventDefault();
      setSplit(clampRatio(next));
    },
    [split, clampRatio],
  );

  const resetSplit = useCallback(() => {
    setSplit(clampRatio(defaultSplit()));
  }, [clampRatio]);

  const collapseList = useCallback(() => setHiddenPane('list'), []);
  const collapseBottom = useCallback(() => setHiddenPane('bottom'), []);
  const toggleMaximizeList = useCallback(
    () => setHiddenPane((prev) => (prev === 'bottom' ? null : 'bottom')),
    [],
  );
  const toggleMaximizeBottom = useCallback(
    () => setHiddenPane((prev) => (prev === 'list' ? null : 'list')),
    [],
  );
  const restorePanes = useCallback(() => setHiddenPane(null), []);

  // Effective flex-grow: the collapsed pane shrinks to 0 while the other one
  // takes over the whole workspace; both keep transitioning smoothly.
  const listGrow = hiddenPane === 'list' ? 0 : hiddenPane === 'bottom' ? 1 : split;
  const bottomGrow = hiddenPane === 'bottom' ? 0 : hiddenPane === 'list' ? 1 : 1 - split;
  const listMaximized = hiddenPane === 'bottom';
  const bottomMaximized = hiddenPane === 'list';
  const activeSubLabel = subTabs.find((item) => item.id === sub)?.label ?? '';

  const adapterId = scanner.adapterId;
  useEffect(() => {
    setHiddenFromGraph(new Set());
  }, [adapterId]);

  const connectedBssid = scanner.connectedBssid;

  const toggleGraph = useCallback((bssid: string) => {
    const key = bssid.toLowerCase();
    setHiddenFromGraph((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const toggleAllGraph = useCallback(
    (show: boolean) => {
      setHiddenFromGraph((prev) => {
        const next = new Set(prev);
        for (const net of displayed) {
          if (net.offline) continue;
          const key = net.bssid.toLowerCase();
          if (show) next.delete(key);
          else next.add(key);
        }
        return next;
      });
    },
    [displayed],
  );

  const handleMenu = useCallback(
    (x: number, y: number, net: NetworkInfo) => {
      onSelect(net.bssid);
      setMenu({ x, y, net });
    },
    [onSelect],
  );
  const closeMenu = useCallback(() => setMenu(null), []);

  // Offline networks stay in the list but are never drawn on the spectrum.
  const graphNetworks = useMemo(
    () =>
      displayed.filter(
        (net) => !net.offline && !hiddenFromGraph.has(net.bssid.toLowerCase()),
      ),
    [displayed, hiddenFromGraph],
  );

  const bandCounts = useMemo(() => {
    const out: Record<GraphBand, number> = { '24': 0, '5': 0, '6': 0 };
    for (const net of graphNetworks) {
      for (const band of GRAPH_BANDS) {
        if (networkInBand(net, band)) out[band] += 1;
      }
    }
    return out;
  }, [graphNetworks]);

  const offlineCount = useMemo(
    () => scanner.networks.filter((net) => net.offline).length,
    [scanner.networks],
  );

  /* ---- Channel plan country (Auto by Country IE / manual regdb code / All) ---- */
  const detectedCountry = useMemo(
    () => detectCountryFromAir(scanner.networks),
    [scanner.networks],
  );
  const { plan } = useCountryChannels(settings.country, detectedCountry);
  const countryCodes = plan?.countries ?? [];
  const autoCountryLabel = detectedCountry
    ? `${t('scanner.countryAuto')} · ${detectedCountry}`
    : t('scanner.countryAuto');
  const countryTitle = plan
    ? t('scanner.countryPlan', { code: plan.code })
    : t('scanner.countryTitle');

  const bandTitle = useCallback(
    (band: GraphBand): string =>
      band === '24' ? t('scanner.band24') : band === '5' ? t('scanner.band5') : t('scanner.band6'),
    [t],
  );
  const modeLabel = useCallback(
    (mode: GraphMode): string =>
      mode === 'all' ? t('scanner.graphModeAll') : bandTitle(mode),
    [t, bandTitle],
  );

  /* ---- Channel Graphs: mode switcher + expand by clicking a chart title ---- */
  const selectMode = useCallback((next: GraphMode) => {
    setGraphMode(next);
    setExpandedBand(null);
  }, []);

  const toggleExpand = useCallback((band: GraphBand) => {
    setExpandedBand((prev) => (prev === band ? null : band));
  }, []);

  const shownBands: GraphBand[] =
    expandedBand !== null
      ? [expandedBand]
      : graphMode === 'all'
        ? [...GRAPH_BANDS]
        : [graphMode];

  const listProps = {
    networks: scanner.networks,
    rows: displayed,
    selectedBssid,
    connectedBssid,
    hiddenFromGraph,
    scanning: scanner.scanning,
    rowDensity: settings.rowDensity,
    settings,
    sort: filter.sort,
    onSortChange: (sort: SortLevel[]) => onFilterChange({ sort }),
    onSelect,
    onOpenDetails,
    onToggleGraph: toggleGraph,
    onToggleAllGraph: toggleAllGraph,
    onMenu: handleMenu,
    onResetFilters,
    onRefresh,
  };

  const menuConnected = Boolean(
    menu && connectedBssid && menu.net.bssid.toLowerCase() === connectedBssid.toLowerCase(),
  );

  const filtersDrawerOpen = !isDesktop && drawerOpen;
  const filterCount = countActiveFilters(filter);
  const spectrumOptions = {
    fillSelectedDome: settings.fillSelectedDome,
    spectrumMask: settings.spectrumMask,
    noiseLevelDbm: settings.noiseLevelDbm,
  };

  const filterProps = {
    networks: scanner.networks,
    connectedBssid,
    filter,
    onChange: onFilterChange,
    onReset: onResetFilters,
    onResetAll: onResetAllFilters,
    onDismiss: onDismissSidebar,
  };

  return (
    <div className="scanner-view">
      {isDesktop ? (
        // Persistent column: 230px ↔ compact 40px vertical plank (200ms).
        <div className={cx('filters-col', sidebarCollapsed && 'is-collapsed')}>
          <FilterSidebar {...filterProps} open={false} collapsed={false} />
          <button
            type="button"
            className="filters-strip"
            onClick={onToggleFilters}
            aria-label={t('scanner.filtersExpand')}
            aria-hidden={!sidebarCollapsed || undefined}
            title={
              sidebarCollapsed
                ? filterCount > 0
                  ? t('scanner.filtersExpandActive', { count: filterCount })
                  : t('scanner.filtersExpand')
                : undefined
            }
            tabIndex={sidebarCollapsed ? 0 : -1}
            inert={!sidebarCollapsed}
          >
            <SlidersHorizontal size={15} />
            <span className="filters-strip-label">{t('scanner.filters')}</span>
            {filterCount > 0 && (
              <span
                className="filters-strip-badge mono"
                title={t('scanner.activeFiltersTitle', { count: filterCount })}
              >
                {filterCount}
              </span>
            )}
          </button>
        </div>
      ) : (
        // Below 1024px the same sidebar slides in as a drawer.
        <FilterSidebar {...filterProps} open={filtersDrawerOpen} collapsed={false} />
      )}

      <div
        className={cx('scanner-main', resizing && 'is-resizing')}
        ref={scannerMainRef}
      >
        {hiddenPane === 'list' && (
          <div className="pane-strip pane-strip-top">
            <button
              type="button"
              className="pane-strip-btn"
              onClick={restorePanes}
              title={t('scanner.showList')}
            >
              <PanelTopOpen size={14} aria-hidden="true" />
              <span>{t('scanner.showList')}</span>
            </button>
            <span className="pane-strip-meta mono">
              {displayed.length} / {scanner.networks.length}
            </span>
          </div>
        )}

        <section
          className={cx('list-pane', hiddenPane === 'list' && 'is-pane-hidden')}
          aria-label={t('scanner.listAria')}
          aria-hidden={hiddenPane === 'list' || undefined}
          inert={hiddenPane === 'list'}
          style={{ flexGrow: listGrow }}
        >
          <div className="pane-head list-head">
            <div className="pane-title">
              <RadioTower size={14} />
              <span>{t('scanner.networksTitle')}</span>
              <span className="count-chip mono">
                {displayed.length}
                <span>/{scanner.networks.length}</span>
              </span>
              {offlineCount > 0 && (
                <span
                  className="offline-badge mono"
                  title={t('scanner.offlineBadgeTitle')}
                >
                  {offlineCount} {t('scanner.offlineWord')}
                </span>
              )}
            </div>
            <span className="pane-hint">
              {isMobile ? t('scanner.hintTap') : t('scanner.hintDesktop')}
            </span>
            <div className="pane-actions">
              <button
                type="button"
                className="pane-btn"
                onClick={collapseList}
                aria-label={t('scanner.paneCollapse')}
                title={t('scanner.paneCollapse')}
              >
                <Minus size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className={cx('pane-btn', listMaximized && 'is-active')}
                onClick={toggleMaximizeList}
                aria-label={listMaximized ? t('scanner.paneRestore') : t('scanner.paneMaximize')}
                aria-pressed={listMaximized}
                title={listMaximized ? t('scanner.paneRestore') : t('scanner.paneMaximize')}
              >
                {listMaximized ? (
                  <Minimize2 size={13} aria-hidden="true" />
                ) : (
                  <Maximize2 size={13} aria-hidden="true" />
                )}
              </button>
            </div>
          </div>
          {isMobile ? <NetworkCards {...listProps} /> : <NetworkTable {...listProps} />}
        </section>

        {hiddenPane === null && (
          <div
            ref={splitterRef}
            className={cx('pane-splitter', resizing && 'is-dragging')}
            role="separator"
            aria-orientation="horizontal"
            aria-label={t('scanner.splitterAria')}
            aria-valuemin={Math.round(SPLIT_MIN * 100)}
            aria-valuemax={Math.round(SPLIT_MAX * 100)}
            aria-valuenow={Math.round(split * 100)}
            tabIndex={0}
            title={t('scanner.splitterTitle')}
            onPointerDown={onSplitterPointerDown}
            onPointerMove={onSplitterPointerMove}
            onPointerUp={endSplitDrag}
            onPointerCancel={endSplitDrag}
            onLostPointerCapture={endSplitDrag}
            onDoubleClick={resetSplit}
            onKeyDown={onSplitterKeyDown}
          />
        )}

        <section
          className={cx('bottom-pane', hiddenPane === 'bottom' && 'is-pane-hidden')}
          aria-label={t('scanner.bottomAria')}
          aria-hidden={hiddenPane === 'bottom' || undefined}
          inert={hiddenPane === 'bottom'}
          style={{ flexGrow: bottomGrow }}
        >
          <div className="pane-head bottom-head">
            <div className="subtabs" role="tablist" aria-label={t('scanner.bottomTabsAria')}>
              {subTabs.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={sub === item.id}
                  className={cx('subtab', sub === item.id && 'is-active')}
                  onClick={() => setSub(item.id)}
                >
                  {item.icon}
                  <span>{item.label}</span>
                  {item.id === 'ies' && selected && (
                    <span className="subtab-count mono">{selected.ieCount ?? selected.ies.length}</span>
                  )}
                </button>
              ))}
            </div>

            {sub === 'graphs' && (
              <div className="graph-controls">
                <div className="seg graph-mode" role="group" aria-label={t('scanner.graphModeAria')}>
                  {MODE_OPTIONS.map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      className={cx('seg-btn', graphMode === mode && 'is-active')}
                      aria-pressed={graphMode === mode}
                      onClick={() => selectMode(mode)}
                    >
                      {modeLabel(mode)}
                    </button>
                  ))}
                </div>
                <label className="graph-country" title={countryTitle}>
                  <Globe size={13} aria-hidden="true" />
                  <select
                    className="graph-country-select"
                    aria-label={t('scanner.countryAria')}
                    value={settings.country}
                    onChange={(event) => onCountryChange(event.target.value)}
                  >
                    <option value="auto">{autoCountryLabel}</option>
                    <option value="ALL">{t('scanner.countryAll')}</option>
                    {countryCodes.map((code) => (
                      <option key={code} value={code}>
                        {code === '00' ? t('scanner.countryWorld') : code}
                      </option>
                    ))}
                  </select>
                </label>
                {wideGraphs && expandedBand === null && (
                  <span className="pane-hint graph-hint">{t('scanner.graphsHint')}</span>
                )}
              </div>
            )}

            {sub !== 'graphs' && selected && (
              <span className="pane-selected" title={selected.bssid}>
                {displaySsid(selected)}
                <span className="mono">· {selected.bssid}</span>
                {selected.offline && <span className="offline-badge">{t('scanner.offlineWord')}</span>}
              </span>
            )}

            <div className="pane-actions">
              <button
                type="button"
                className="pane-btn"
                onClick={collapseBottom}
                aria-label={t('scanner.paneCollapse')}
                title={t('scanner.paneCollapse')}
              >
                <Minus size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className={cx('pane-btn', bottomMaximized && 'is-active')}
                onClick={toggleMaximizeBottom}
                aria-label={bottomMaximized ? t('scanner.paneRestore') : t('scanner.paneMaximize')}
                aria-pressed={bottomMaximized}
                title={bottomMaximized ? t('scanner.paneRestore') : t('scanner.paneMaximize')}
              >
                {bottomMaximized ? (
                  <Minimize2 size={13} aria-hidden="true" />
                ) : (
                  <Maximize2 size={13} aria-hidden="true" />
                )}
              </button>
            </div>
          </div>

          <div className="bottom-body">
            {sub === 'graphs' && (
              <div
                className={cx(
                  'charts-grid',
                  shownBands.length > 1 && 'is-multi',
                  shownBands.length > 1 && settings.chartLayout === 'vertical' && 'is-vertical',
                  shownBands.length === 1 && 'is-single',
                  expandedBand !== null && 'is-expanded',
                )}
              >
                {shownBands.map((band) => {
                  const title = bandTitle(band);
                  const count = bandCounts[band];
                  const isBandExpanded = expandedBand === band;
                  const label = t(
                    isBandExpanded ? 'scanner.collapseGraphBand' : 'scanner.expandGraphBand',
                    { band: title },
                  );
                  return (
                    <div
                      key={band}
                      className={cx('chart-cell', isBandExpanded && 'is-expanded')}
                      data-band={band}
                    >
                      <div className="chart-cell-head">
                        <button
                          type="button"
                          className="chart-title"
                          onClick={() => toggleExpand(band)}
                          aria-expanded={isBandExpanded}
                          aria-label={label}
                          title={label}
                        >
                          <span className="chart-dot" style={{ background: BAND_DOT[band] }} />
                          <b>{title}</b>
                          {isBandExpanded ? (
                            <Minimize2 size={12} aria-hidden="true" />
                          ) : (
                            <Maximize2 size={12} aria-hidden="true" />
                          )}
                        </button>
                        <span className="mono chart-count">
                          {count} {networksWord(count)}
                        </span>
                        {plan && (
                          <span className="chart-plan mono" title={countryTitle}>
                            {plan.code}
                          </span>
                        )}
                      </div>
                      <div className="chart-cell-body">
                        <SpectrumCanvas
                          band={band}
                          channels={plan?.bands[BAND_VALUE[band]]}
                          networks={graphNetworks}
                          theme={theme}
                          selectedBssid={selectedBssid}
                          connectedBssid={connectedBssid}
                          onSelect={onSelect}
                          onOpenDetails={onOpenDetails}
                          {...spectrumOptions}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {sub === 'details' &&
              (selected ? (
                <div className="bottom-scroll">
                  {selected.offline && (
                    <div className="offline-note" role="status">
                      {t('scanner.offlineNote')}
                    </div>
                  )}
                  <NetworkDetails
                    net={selected}
                    history={selectedHistory}
                    settings={settings}
                    theme={theme}
                  />
                </div>
              ) : (
                <EmptyState
                  compact
                  icon={<Info size={22} />}
                  title={t('scanner.noSelectionTitle')}
                  text={t('scanner.noSelectionText')}
                />
              ))}

            {sub === 'ies' &&
              (selected ? (
                <div className="bottom-scroll">
                  <div className="ies-summary">
                    <span>
                      {t('scanner.iesSummaryPrefix')}{' '}
                      <b className="mono">{selected.ieCount ?? selected.ies.length}</b>{' '}
                      {t('scanner.iesSummarySuffix')}
                    </span>
                    <span className="mono ies-summary-id">{selected.bssid}</span>
                  </div>
                  <IeTree
                    tree={selected.ieTree ?? []}
                    bssid={selected.bssid}
                    count={selected.ieCount}
                    totalBytes={selected.ieTotalBytes}
                    ies={selected.ies}
                    rawBytes={selected.rawBytes}
                  />
                </div>
              ) : (
                <EmptyState
                  compact
                  icon={<Braces size={22} />}
                  title={t('scanner.noSelectionTitle')}
                  text={t('scanner.noSelectionIesText')}
                />
              ))}
          </div>
        </section>

        {hiddenPane === 'bottom' && (
          <div className="pane-strip pane-strip-bottom">
            <button
              type="button"
              className="pane-strip-btn"
              onClick={restorePanes}
              title={t('scanner.showBottom')}
            >
              <PanelBottomOpen size={14} aria-hidden="true" />
              <span>{t('scanner.showBottom')}</span>
            </button>
            {activeSubLabel && <span className="pane-strip-meta">{activeSubLabel}</span>}
          </div>
        )}
      </div>

      {menu && (
        <NetworkContextMenu
          menu={menu}
          connected={menuConnected}
          onClose={closeMenu}
          onConnect={onConnect}
          onCopySsid={onCopySsid}
          onCopyBssid={onCopyBssid}
          onOpenDetails={onOpenDetails}
          onIgnore={onIgnore}
          onRemove={onRemove}
        />
      )}
    </div>
  );
}
