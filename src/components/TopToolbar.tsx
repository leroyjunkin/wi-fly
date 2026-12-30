import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  Check,
  ChevronDown,
  Download,
  Eraser,
  FileDown,
  FolderOpen,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  Play,
  RefreshCw,
  Search,
  Settings,
  SlidersHorizontal,
  Sun,
  Wifi,
  X,
  ZapOff,
} from 'lucide-react';
import type { AdapterInfo } from '../types';
import { cx } from '../lib/format';
import { localizeBackendValue } from '../lib/i18n';
import { useEnterOpen } from '../hooks/useEnterOpen';
import { useI18n } from '../hooks/useI18n';
import { useMediaQuery } from '../hooks/useMediaQuery';

/** Keyboard shortcut request (Ctrl/Cmd+F or `/`) to focus the search field. */
export interface SearchFocusRequest {
  seq: number;
  select: boolean;
}

export interface TopToolbarProps {
  adapters: AdapterInfo[];
  adapter: AdapterInfo | null;
  adaptersLoading: boolean;
  onSelectAdapter: (id: string) => void;
  onRefreshAdapters: () => void;
  paused: boolean;
  scanning: boolean;
  onTogglePause: () => void;
  onRefresh: () => void;
  onClearInactive: () => void;
  onSaveSnapshot: () => void;
  onOpenSnapshot: () => void;
  onExportCsv: () => void;
  search: string;
  onSearchChange: (value: string) => void;
  searchFocus: SearchFocusRequest | null;
  filterCount: number;
  filtersExpanded: boolean;
  onToggleFilters: () => void;
  /** Left navigation rail: 48px icon strip (collapsed) ↔ 180px with labels. */
  railCollapsed: boolean;
  onToggleRail: () => void;
  /** False when navigation lives in the classic top TabsBar. */
  showRailToggle: boolean;
  animations: boolean;
  onToggleAnimations: () => void;
  resolvedTheme: 'dark' | 'light';
  onToggleTheme: () => void;
  /** Reserved for the future unified Monitor Mode engine (not rendered yet). */
  monitorMode?: boolean;
  onToggleMonitor?: () => void;
  monitorAvailable?: boolean;
  snapshotActive: boolean;
  hasNetworks: boolean;
  onOpenPrefs: () => void;
}

function AdapterPicker({
  adapters,
  adapter,
  loading,
  onSelect,
  onRefreshAdapters,
}: {
  adapters: AdapterInfo[];
  adapter: AdapterInfo | null;
  loading: boolean;
  onSelect: (id: string) => void;
  onRefreshAdapters: () => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: globalThis.MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="adapter-picker" ref={boxRef}>
      <button
        type="button"
        className={cx('adapter-btn', open && 'is-open')}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={t('toolbar.adapterPicker.aria')}
        title={adapter ? `${adapter.name} · ${adapter.id}` : t('toolbar.adapterPicker.aria')}
      >
        <span
          className={cx(
            'adapter-btn-icon',
            adapter?.connected ? 'is-connected' : adapter ? 'is-idle' : 'is-none',
          )}
        >
          <Wifi size={14} />
        </span>
        <span className="adapter-btn-text">
          <span className="adapter-btn-name">
            {adapter
              ? localizeBackendValue(adapter.name)
              : loading
                ? t('toolbar.adapterPicker.searching')
                : t('toolbar.adapterPicker.noneSelected')}
          </span>
          <span className="adapter-btn-meta">
            {adapter
              ? t('toolbar.adapterPicker.meta', {
                  state: localizeBackendValue(adapter.state),
                  generation: localizeBackendValue(adapter.maxGeneration),
                })
              : t('toolbar.nativeApi')}
          </span>
        </span>
        <ChevronDown size={14} className={cx('adapter-chevron', open && 'is-open')} />
      </button>

      {open && (
        <div className="adapter-menu" role="listbox" aria-label={t('toolbar.adapterPicker.menuAria')}>
          <div className="adapter-menu-head">
            <span>{t('toolbar.adapterPicker.heading')}</span>
            <span className="adapter-menu-count">{adapters.length}</span>
          </div>
          {adapters.length === 0 ? (
            <div className="adapter-menu-empty">
              {loading ? t('toolbar.adapterPicker.polling') : t('toolbar.adapterPicker.notFound')}
            </div>
          ) : (
            adapters.map((item) => {
              const active = adapter?.id === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={active}
                  className={cx('adapter-item', active && 'is-active')}
                  onClick={() => {
                    onSelect(item.id);
                    setOpen(false);
                  }}
                >
                  <span className={cx('adapter-item-state', item.connected ? 'is-connected' : 'is-idle')}>
                    <Wifi size={14} />
                  </span>
                  <span className="adapter-item-body">
                    <span className="adapter-item-name">{localizeBackendValue(item.name)}</span>
                    <span className="adapter-item-meta">
                      {t('toolbar.adapterPicker.meta', {
                        state: localizeBackendValue(item.state),
                        generation: localizeBackendValue(item.maxGeneration),
                      })}
                    </span>
                    <span className="adapter-item-id">{item.id}</span>
                  </span>
                  {active && <Check size={15} className="adapter-item-check" />}
                </button>
              );
            })
          )}
          <button
            type="button"
            className="adapter-menu-refresh"
            onClick={() => void onRefreshAdapters()}
            disabled={loading}
          >
            <RefreshCw size={13} className={loading ? 'spin' : undefined} />
            {loading ? t('toolbar.adapterPicker.refreshing') : t('toolbar.adapterPicker.refresh')}
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * Dropdown search panel for narrow screens (< 900px). Mounted only while
 * open so every open re-runs the enter transition and autofocus.
 */
function CompactSearchPopover({
  search,
  onSearchChange,
  selectOnOpen,
  focusSeq,
}: {
  search: string;
  onSearchChange: (value: string) => void;
  selectOnOpen: boolean;
  focusSeq: number;
}) {
  const { t } = useI18n();
  const enterOpen = useEnterOpen();
  const inputRef = useRef<HTMLInputElement | null>(null);

  // Layout effect: focus in the same commit so typing right after
  // Ctrl/Cmd+F (or `/`) never lands on the previous element.
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    if (selectOnOpen) input.select();
  }, [focusSeq, selectOnOpen]);

  return (
    <div
      className={cx('tb-search-pop', enterOpen && 'is-open')}
      role="dialog"
      aria-label={t('toolbar.searchAria')}
    >
      <Search size={14} className="tb-search-icon" />
      <input
        ref={inputRef}
        type="search"
        className="tb-search-input"
        placeholder={t('toolbar.searchPlaceholder')}
        value={search}
        onChange={(event) => onSearchChange(event.target.value)}
        aria-label={t('toolbar.searchAria')}
        spellCheck={false}
        autoComplete="off"
      />
      {search && (
        <button
          type="button"
          className="tb-search-clear"
          onClick={() => {
            onSearchChange('');
            inputRef.current?.focus();
          }}
          aria-label={t('toolbar.searchClearAria')}
          title={t('toolbar.searchClearTitle')}
        >
          <X size={13} />
        </button>
      )}
    </div>
  );
}

export function TopToolbar({
  adapters,
  adapter,
  adaptersLoading,
  onSelectAdapter,
  onRefreshAdapters,
  paused,
  scanning,
  onTogglePause,
  onRefresh,
  onClearInactive,
  onSaveSnapshot,
  onOpenSnapshot,
  onExportCsv,
  search,
  onSearchChange,
  searchFocus,
  filterCount,
  filtersExpanded,
  onToggleFilters,
  railCollapsed,
  onToggleRail,
  showRailToggle,
  animations,
  onToggleAnimations,
  resolvedTheme,
  onToggleTheme,
  snapshotActive,
  hasNetworks,
  onOpenPrefs,
}: TopToolbarProps) {
  const { t } = useI18n();

  /* --------------------------- Adaptive search ---------------------- */
  // Wide (>= 900px): inline search field in the toolbar. Narrow: a 32×32
  // search button that opens a dropdown panel (full-width under the toolbar
  // on phones) with autofocus, clear button, Esc and outside-click closing.
  const isWideSearch = useMediaQuery('(min-width: 900px)');
  const [compactOpen, setCompactOpen] = useState(false);
  const [compactSelect, setCompactSelect] = useState(false);
  const wideSearchRef = useRef<HTMLInputElement | null>(null);
  const searchBoxRef = useRef<HTMLDivElement | null>(null);
  const searchBtnRef = useRef<HTMLButtonElement | null>(null);
  const hasQuery = search.trim().length > 0;

  // Shortcut requests from App: focus inline input, or open the compact panel.
  useEffect(() => {
    if (!searchFocus) return;
    if (isWideSearch) {
      const input = wideSearchRef.current;
      input?.focus();
      if (searchFocus.select) input?.select();
      return;
    }
    setCompactSelect(searchFocus.select);
    setCompactOpen(true);
  }, [searchFocus, isWideSearch]);

  // Crossing into the wide layout dismisses the compact panel.
  useEffect(() => {
    if (isWideSearch) setCompactOpen(false);
  }, [isWideSearch]);

  useEffect(() => {
    if (isWideSearch || !compactOpen) return;
    const onDown = (event: globalThis.MouseEvent) => {
      const target = event.target as Node | null;
      if (target && searchBoxRef.current?.contains(target)) return;
      setCompactOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setCompactOpen(false);
        searchBtnRef.current?.focus();
      }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [isWideSearch, compactOpen]);

  return (
    <div className="toolbar" role="toolbar" aria-label={t('toolbar.controlsAria')}>
      <div className="tb-qui" role="group" aria-label={t('toolbar.panelsAria')}>
        {showRailToggle && (
          <button
            type="button"
            className={cx('tb-icon tb-qui-btn tb-rail-btn', !railCollapsed && 'is-active')}
            onClick={onToggleRail}
            aria-label={railCollapsed ? t('tabs.expand') : t('tabs.collapse')}
            title={
              railCollapsed ? t('toolbar.railExpandTitle') : t('toolbar.railCollapseTitle')
            }
          >
            {railCollapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
          </button>
        )}
        <button
          type="button"
          className={cx('tb-icon tb-qui-btn', filtersExpanded && 'is-active')}
          onClick={onToggleFilters}
          aria-label={filtersExpanded ? t('toolbar.filtersCollapse') : t('toolbar.filtersExpand')}
          title={filtersExpanded ? t('toolbar.filtersCollapse') : t('toolbar.filtersExpand')}
          aria-expanded={filtersExpanded}
        >
          <SlidersHorizontal size={16} />
          {filterCount > 0 && <span className="tb-qui-badge">{filterCount}</span>}
        </button>
        <button
          type="button"
          className="tb-icon tb-qui-btn"
          onClick={onOpenPrefs}
          aria-label={t('tabs.settings')}
          title={t('tabs.settings')}
        >
          <Settings size={16} />
        </button>
      </div>

      <div className="tb-adapter">
        <AdapterPicker
          adapters={adapters}
          adapter={adapter}
          loading={adaptersLoading}
          onSelect={onSelectAdapter}
          onRefreshAdapters={onRefreshAdapters}
        />
      </div>

      <div className="tb-actions">
        <span className="tb-sep" aria-hidden="true" />

        <button
          type="button"
          className={cx('tb-btn', !paused && 'is-active')}
          onClick={onTogglePause}
          title={
            paused
              ? snapshotActive
                ? t('toolbar.startLiveTitle')
                : t('toolbar.pauseTitleStart')
              : t('toolbar.pauseTitlePause')
          }
          aria-pressed={paused}
        >
          {paused ? <Play size={14} /> : <Pause size={14} />}
          <span>{paused ? t('toolbar.start') : t('toolbar.pause')}</span>
        </button>

        <button
          type="button"
          className="tb-btn"
          onClick={onRefresh}
          disabled={scanning || (!adapter && !snapshotActive)}
          title={snapshotActive ? t('toolbar.refreshSnapshotTitle') : t('toolbar.refreshTitle')}
        >
          <RefreshCw size={14} className={scanning ? 'spin' : undefined} />
          <span>{t('toolbar.refresh')}</span>
        </button>

        <button
          type="button"
          className="tb-btn"
          onClick={onClearInactive}
          disabled={snapshotActive || !hasNetworks}
          title={t('toolbar.clearTitle')}
        >
          <Eraser size={14} />
          <span>{t('toolbar.clear')}</span>
        </button>

        <button
          type="button"
          className="tb-btn"
          onClick={onSaveSnapshot}
          disabled={!hasNetworks}
          title={t('toolbar.snapshotSaveTitle')}
        >
          <Download size={14} />
          <span>{t('toolbar.snapshot')}</span>
        </button>

        <button
          type="button"
          className="tb-btn"
          onClick={onOpenSnapshot}
          title={t('toolbar.openTitle')}
        >
          <FolderOpen size={14} />
          <span>{t('toolbar.open')}</span>
        </button>

        <button
          type="button"
          className="tb-btn"
          onClick={onExportCsv}
          disabled={!hasNetworks}
          title={t('toolbar.exportCsvTitle')}
        >
          <FileDown size={14} />
          <span>{t('toolbar.csv')}</span>
        </button>
      </div>

      <div className="tb-spacer" />

      <div
        className={cx('tb-search', !isWideSearch && 'tb-search-compact')}
        ref={searchBoxRef}
      >
        {isWideSearch ? (
          <>
            <Search size={14} className="tb-search-icon" />
            <input
              ref={wideSearchRef}
              type="search"
              className="tb-search-input"
              placeholder={t('toolbar.searchPlaceholder')}
              value={search}
              onChange={(event) => onSearchChange(event.target.value)}
              aria-label={t('toolbar.searchAria')}
              spellCheck={false}
              autoComplete="off"
            />
            {search && (
              <button
                type="button"
                className="tb-search-clear"
                onClick={() => onSearchChange('')}
                aria-label={t('toolbar.searchClearAria')}
                title={t('toolbar.searchClearTitle')}
              >
                <X size={12} />
              </button>
            )}
          </>
        ) : (
          <>
            <button
              ref={searchBtnRef}
              type="button"
              className={cx(
                'tb-search-btn',
                compactOpen && 'is-open',
                hasQuery && 'has-query',
              )}
              onClick={() => {
                if (compactOpen) {
                  setCompactOpen(false);
                  return;
                }
                setCompactSelect(false);
                setCompactOpen(true);
              }}
              aria-label={t('toolbar.searchAria')}
              aria-haspopup="dialog"
              aria-expanded={compactOpen}
              title={t('toolbar.searchToggleTitle')}
            >
              <Search size={15} />
              {hasQuery && <span className="tb-search-dot" aria-hidden="true" />}
            </button>
            {compactOpen && (
              <CompactSearchPopover
                search={search}
                onSearchChange={onSearchChange}
                selectOnOpen={compactSelect}
                focusSeq={searchFocus?.seq ?? 0}
              />
            )}
          </>
        )}
      </div>

      <div className="tb-right">
        <button
          type="button"
          className={cx('tb-icon', !animations && 'is-active')}
          onClick={onToggleAnimations}
          aria-pressed={!animations}
          aria-label={t('toolbar.reducedMotionAria')}
          title={animations ? t('toolbar.reducedMotionOff') : t('toolbar.reducedMotionOn')}
        >
          <ZapOff size={15} />
        </button>
        <button
          type="button"
          className="tb-icon"
          onClick={onToggleTheme}
          aria-label={t('toolbar.themeToggleAria')}
          title={resolvedTheme === 'dark' ? t('toolbar.themeLightTitle') : t('toolbar.themeDarkTitle')}
        >
          {resolvedTheme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
        </button>
      </div>
    </div>
  );
}
