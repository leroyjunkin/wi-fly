import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ReactNode,
} from 'react';
import { listen } from '@tauri-apps/api/event';
import {
  Check,
  Columns3,
  Database,
  EyeOff,
  FolderOpen,
  Gauge,
  Info,
  LineChart,
  ListTree,
  Monitor,
  Moon,
  PanelLeft,
  RefreshCw,
  RotateCcw,
  Search,
  Settings2,
  Sun,
  TriangleAlert,
  X,
} from 'lucide-react';
import type {
  AchievableMode,
  ChartLayout,
  ChartWindowMin,
  NavStyle,
  RowDensity,
  Settings,
  SignalDisplayStyle,
  ThemeMode,
} from '../types';
import { DEFAULT_SETTINGS } from '../hooks/useSettings';
import { useEnterOpen } from '../hooks/useEnterOpen';
import { useI18n } from '../hooks/useI18n';
import { useCountryCodes } from '../hooks/useCountryPlan';
import {
  DATABASE_UPDATE_UNAVAILABLE,
  IS_TAURI,
  updateDatabases,
  type DatabaseUpdateResult,
} from '../lib/api';
import { cx, formatDateTime, normalizeError } from '../lib/format';
import {
  LOCALES_UNAVAILABLE,
  loadExternalLocales,
  openLocalesFolder,
} from '../lib/i18n';
import { Switch } from './ui';

const DB_UPDATE_KEY = 'wifly.dbUpdate.v1';

type Unlisten = () => void;

interface DatabaseProgress {
  stage: 'oui' | 'regdb';
  downloaded: number;
  total: number | null;
  percent: number | null;
}

/** Last successful database refresh, remembered across Preferences sessions. */
function loadLastDbUpdate(): DatabaseUpdateResult | null {
  try {
    const raw = localStorage.getItem(DB_UPDATE_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw) as Partial<DatabaseUpdateResult> | null;
    if (
      data &&
      typeof data.updatedAtMs === 'number' &&
      typeof data.ouiEntries === 'number' &&
      typeof data.regdbCountries === 'number' &&
      typeof data.regdbRules === 'number'
    ) {
      return {
        updatedAtMs: data.updatedAtMs,
        ouiEntries: data.ouiEntries,
        regdbCountries: data.regdbCountries,
        regdbRules: data.regdbRules,
      };
    }
  } catch {
    /* ignore unreadable storage */
  }
  return null;
}

export interface PreferencesProps {
  settings: Settings;
  onSave: (next: Settings) => void;
  onClose: () => void;
  onResetColumns: () => void;
  onOpenAbout: () => void;
}

interface PrefItem {
  key: string;
  title: string;
  description: string;
  control: ReactNode;
  keywords?: string;
}

interface PrefSection {
  id: string;
  title: string;
  icon: ReactNode;
  items: PrefItem[];
}

function Segmented<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  disabled,
}: {
  value: T;
  options: Array<{ value: T; label: string; icon?: ReactNode }>;
  onChange: (next: T) => void;
  ariaLabel: string;
  disabled?: boolean;
}) {
  return (
    <div className="seg prefs-seg" role="group" aria-label={ariaLabel}>
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          className={cx('seg-btn', value === opt.value && 'is-active')}
          aria-pressed={value === opt.value}
          disabled={disabled}
          onClick={() => onChange(opt.value)}
        >
          {opt.icon}
          <span>{opt.label}</span>
        </button>
      ))}
    </div>
  );
}

function NumberInput({
  value,
  min,
  max,
  step = 1,
  unit,
  label,
  disabled,
  onChange,
}: {
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  label: string;
  disabled?: boolean;
  onChange: (next: number) => void;
}) {
  const handle = (event: ChangeEvent<HTMLInputElement>) => {
    const raw = Number(event.target.value);
    if (!Number.isFinite(raw)) return;
    onChange(Math.min(max, Math.max(min, Math.round(raw))));
  };
  return (
    <span className={cx('prefs-num', disabled && 'is-disabled')}>
      <input
        type="number"
        className="prefs-input mono"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        aria-label={label}
        onChange={handle}
      />
      {unit && <span className="prefs-unit">{unit}</span>}
    </span>
  );
}

export function Preferences({
  settings,
  onSave,
  onClose,
  onResetColumns,
  onOpenAbout,
}: PreferencesProps) {
  const { t, languages, locale } = useI18n();
  const countryCodes = useCountryCodes();
  const [draft, setDraft] = useState<Settings>(() => ({ ...settings }));
  /** All regdb codes plus the current draft value (keeps an exotic saved code selectable). */
  const countryOptions = useMemo(() => {
    const set = new Set(countryCodes);
    if (/^[A-Z0-9]{2}$/.test(draft.country)) set.add(draft.country);
    return [...set].sort();
  }, [countryCodes, draft.country]);
  const [query, setQuery] = useState('');
  const [columnsReset, setColumnsReset] = useState(false);
  const [lastDbUpdate, setLastDbUpdate] = useState<DatabaseUpdateResult | null>(loadLastDbUpdate);
  const [dbUpdating, setDbUpdating] = useState(false);
  const [dbProgress, setDbProgress] = useState<DatabaseProgress | null>(null);
  const [dbProgressActive, setDbProgressActive] = useState(false);
  const [dbStatus, setDbStatus] = useState<{
    tone: 'success' | 'error';
    text: string;
  } | null>(null);
  const [localesBusy, setLocalesBusy] = useState<'open' | 'refresh' | null>(null);
  const [localesStatus, setLocalesStatus] = useState<{
    tone: 'success' | 'error' | 'muted';
    text: string;
  } | null>(null);
  const [languagesTick, setLanguagesTick] = useState(0);
  const aliveRef = useRef(true);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const enterOpen = useEnterOpen();

  const fmtCount = (n: number) =>
    new Intl.NumberFormat(locale === 'ru' ? 'ru-RU' : 'en-US').format(n);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!IS_TAURI) return;

    let disposed = false;
    let unlistenProgress: Unlisten | null = null;
    let unlistenUpdated: Unlisten | null = null;

    void listen<DatabaseProgress>('databases-progress', (event) => {
      if (disposed) return;
      setDbProgress(event.payload);
      setDbProgressActive(true);
    }).then((unlisten) => {
      if (disposed) unlisten();
      else unlistenProgress = unlisten;
    });

    void listen<DatabaseUpdateResult>('databases-updated', (event) => {
      if (disposed) return;
      const result = event.payload;
      setDbProgressActive(false);
      setLastDbUpdate(result);
      try {
        localStorage.setItem(DB_UPDATE_KEY, JSON.stringify(result));
      } catch {
        /* ignore quota / privacy errors */
      }
    }).then((unlisten) => {
      if (disposed) unlisten();
      else unlistenUpdated = unlisten;
    });

    return () => {
      disposed = true;
      unlistenProgress?.();
      unlistenUpdated?.();
    };
  }, []);

  useEffect(() => {
    searchRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const set = <K extends keyof Settings>(key: K, value: Settings[K]) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
  };

  const setTheme = (theme: ThemeMode) => set('theme', theme);
  const setNavStyle = (navStyle: NavStyle) => set('navStyle', navStyle);
  const setRowDensity = (rowDensity: RowDensity) => set('rowDensity', rowDensity);
  const setSignalStyle = (signalStyle: SignalDisplayStyle) => set('signalStyle', signalStyle);
  const setChartLayout = (chartLayout: ChartLayout) => set('chartLayout', chartLayout);
  const setWindow = (chartWindowMin: ChartWindowMin) => set('chartWindowMin', chartWindowMin);
  const setAchievableMode = (achievableMode: AchievableMode) => set('achievableMode', achievableMode);

  const resetToDefaults = () => {
    setDraft({ ...DEFAULT_SETTINGS });
  };

  const handleResetColumns = () => {
    onResetColumns();
    setColumnsReset(true);
  };

  const restoreIgnored = (bssid: string) => {
    const key = bssid.toLowerCase();
    setDraft((prev) => ({
      ...prev,
      ignoredNetworks: (prev.ignoredNetworks ?? []).filter(
        (item) => item.bssid.toLowerCase() !== key,
      ),
    }));
  };

  const handleUpdateDatabases = async () => {
    if (dbUpdating || !IS_TAURI) return;
    setDbUpdating(true);
    setDbProgress(null);
    setDbProgressActive(false);
    setDbStatus(null);
    try {
      const result = await updateDatabases();
      if (!aliveRef.current) return;
      setLastDbUpdate(result);
      try {
        localStorage.setItem(DB_UPDATE_KEY, JSON.stringify(result));
      } catch {
        /* ignore quota / privacy errors */
      }
      setDbStatus({
        tone: 'success',
        text: t('preferences.databases.success', {
          oui: fmtCount(result.ouiEntries),
          countries: result.regdbCountries,
          rules: fmtCount(result.regdbRules),
          time: formatDateTime(result.updatedAtMs),
        }),
      });
    } catch (error) {
      if (!aliveRef.current) return;
      const message = normalizeError(error);
      setDbStatus({
        tone: 'error',
        text:
          message === DATABASE_UPDATE_UNAVAILABLE
            ? t('preferences.databases.unavailable')
            : t('preferences.databases.error', {
                message: message || t('preferences.databases.unknownError'),
              }),
      });
    } finally {
      if (aliveRef.current) {
        setDbUpdating(false);
        setDbProgressActive(false);
        setDbProgress(null);
      }
    }
  };

  const handleOpenLocalesFolder = async () => {
    if (localesBusy || !IS_TAURI) return;
    setLocalesBusy('open');
    setLocalesStatus(null);
    try {
      const folder = await openLocalesFolder();
      if (!aliveRef.current) return;
      setLocalesStatus({
        tone: 'success',
        text: t('preferences.language.folderOpened', { folder }),
      });
    } catch (error) {
      if (!aliveRef.current) return;
      const message = normalizeError(error);
      setLocalesStatus({
        tone: 'error',
        text:
          message === LOCALES_UNAVAILABLE
            ? t('preferences.language.unavailable')
            : t('preferences.language.openError', {
                message: message || t('preferences.language.unknownError'),
              }),
      });
    } finally {
      if (aliveRef.current) setLocalesBusy(null);
    }
  };

  const handleRefreshLocales = async () => {
    if (localesBusy || !IS_TAURI) return;
    setLocalesBusy('refresh');
    setLocalesStatus(null);
    try {
      const result = await loadExternalLocales();
      if (!aliveRef.current) return;
      const loaded = result.loaded.length;
      let text = result.fallback
        ? t('preferences.language.refreshedFallback', { loaded, folder: result.folder })
        : t('preferences.language.refreshed', { loaded });
      if (result.skipped.length > 0) {
        text = `${text} ${t('preferences.language.skipped', { count: result.skipped.length })}`;
      }
      setLanguagesTick((tick) => tick + 1);
      setLocalesStatus({
        tone: result.skipped.length > 0 ? 'error' : 'success',
        text,
      });
    } catch (error) {
      if (!aliveRef.current) return;
      const message = normalizeError(error);
      setLocalesStatus({
        tone: 'error',
        text:
          message === LOCALES_UNAVAILABLE
            ? t('preferences.language.unavailable')
            : t('preferences.language.refreshError', {
                message: message || t('preferences.language.unknownError'),
              }),
      });
    } finally {
      if (aliveRef.current) setLocalesBusy(null);
    }
  };

  const sections = useMemo<PrefSection[]>(() => {
    const q = query.trim().toLowerCase();
    const matches = (...parts: Array<string | undefined>) =>
      !q || parts.filter(Boolean).join(' ').toLowerCase().includes(q);
    const item = (entry: PrefItem): PrefItem => entry;

    const appearance: PrefItem[] = [
      item({
        key: 'language',
        title: t('preferences.language.title'),
        description: t('preferences.language.description'),
        keywords: t('preferences.language.keywords'),
        control: (
          <div className="prefs-locale">
            <select
              className="prefs-select"
              aria-label={t('preferences.language.aria')}
              value={draft.language}
              onChange={(event) => set('language', event.target.value)}
            >
              <option value="auto">{t('preferences.language.auto')}</option>
              {languages.map((lang) => (
                <option key={lang.code} value={lang.code}>
                  {lang.nativeName}
                </option>
              ))}
            </select>
            <div className="prefs-inline-control">
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => void handleOpenLocalesFolder()}
                disabled={localesBusy !== null || !IS_TAURI}
                title={
                  !IS_TAURI
                    ? t('preferences.language.unavailable')
                    : t('preferences.language.openFolderTitle')
                }
              >
                <FolderOpen size={13} />
                {localesBusy === 'open'
                  ? t('preferences.language.opening')
                  : t('preferences.language.openFolder')}
              </button>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => void handleRefreshLocales()}
                disabled={localesBusy !== null || !IS_TAURI}
                title={
                  !IS_TAURI
                    ? t('preferences.language.unavailable')
                    : t('preferences.language.refreshTitle')
                }
              >
                <RefreshCw
                  size={13}
                  className={localesBusy === 'refresh' ? 'spin' : undefined}
                />
                {localesBusy === 'refresh'
                  ? t('preferences.language.refreshing')
                  : t('preferences.language.refresh')}
              </button>
            </div>
            <div className="prefs-locale-hint">{t('preferences.language.externalHint')}</div>
            {localesStatus && (
              <div
                className={cx('prefs-db-status', `is-${localesStatus.tone}`)}
                role="status"
                aria-live="polite"
              >
                {localesStatus.tone === 'success' ? (
                  <Check size={13} />
                ) : localesStatus.tone === 'error' ? (
                  <TriangleAlert size={13} />
                ) : (
                  <Info size={13} />
                )}
                <span>{localesStatus.text}</span>
              </div>
            )}
          </div>
        ),
      }),
      item({
        key: 'theme',
        title: t('preferences.theme.title'),
        description: t('preferences.theme.description'),
        keywords: t('preferences.theme.keywords'),
        control: (
          <Segmented<ThemeMode>
            ariaLabel={t('preferences.theme.aria')}
            value={draft.theme}
            onChange={setTheme}
            options={[
              { value: 'dark', label: t('preferences.theme.dark'), icon: <Moon size={13} /> },
              { value: 'light', label: t('preferences.theme.light'), icon: <Sun size={13} /> },
              { value: 'system', label: t('preferences.theme.system'), icon: <Monitor size={13} /> },
            ]}
          />
        ),
      }),
      item({
        key: 'navStyle',
        title: t('preferences.navStyle.title'),
        description: t('preferences.navStyle.description'),
        keywords: t('preferences.navStyle.keywords'),
        control: (
          <Segmented<NavStyle>
            ariaLabel={t('preferences.navStyle.aria')}
            value={draft.navStyle}
            onChange={setNavStyle}
            options={[
              {
                value: 'compact',
                label: t('preferences.navStyle.compact'),
                icon: <PanelLeft size={13} />,
              },
              { value: 'tabs', label: t('preferences.navStyle.tabs'), icon: <ListTree size={13} /> },
            ]}
          />
        ),
      }),
      item({
        key: 'animations',
        title: t('preferences.animations.title'),
        description: t('preferences.animations.description'),
        keywords: t('preferences.animations.keywords'),
        control: (
          <Switch
            checked={!draft.animations}
            onChange={(next) => set('animations', !next)}
            label={t('preferences.animations.label')}
          />
        ),
      }),
      item({
        key: 'rowDensity',
        title: t('preferences.rowDensity.title'),
        description: t('preferences.rowDensity.description'),
        keywords: t('preferences.rowDensity.keywords'),
        control: (
          <Segmented<RowDensity>
            ariaLabel={t('preferences.rowDensity.aria')}
            value={draft.rowDensity}
            onChange={setRowDensity}
            options={[
              { value: 'compact', label: t('preferences.rowDensity.compact') },
              { value: 'normal', label: t('preferences.rowDensity.normal') },
            ]}
          />
        ),
      }),
      item({
        key: 'signalStyle',
        title: t('preferences.signalStyle.title'),
        description: t('preferences.signalStyle.description'),
        keywords: t('preferences.signalStyle.keywords'),
        control: (
          <Segmented<SignalDisplayStyle>
            ariaLabel={t('preferences.signalStyle.aria')}
            value={draft.signalStyle}
            onChange={setSignalStyle}
            options={[
              { value: 'bars', label: t('preferences.signalStyle.bars') },
              { value: 'progress', label: t('preferences.signalStyle.progress') },
            ]}
          />
        ),
      }),
      item({
        key: 'resetColumns',
        title: t('preferences.resetColumns.title'),
        description: t('preferences.resetColumns.description'),
        keywords: t('preferences.resetColumns.keywords'),
        control: (
          <span className="prefs-reset-col">
            {columnsReset && <span className="prefs-inline-note">{t('preferences.resetColumns.done')}</span>}
            <button type="button" className="btn btn-outline btn-sm" onClick={handleResetColumns}>
              <Columns3 size={14} />
              {t('preferences.resetColumns.button')}
            </button>
          </span>
        ),
      }),
    ];

    const intervals: PrefItem[] = [
      item({
        key: 'intervalSec',
        title: t('preferences.intervalSec.title'),
        description: t('preferences.intervalSec.description'),
        keywords: t('preferences.intervalSec.keywords'),
        control: (
          <NumberInput
            label={t('preferences.intervalSec.label')}
            value={draft.intervalSec}
            min={1}
            max={30}
            unit={t('preferences.intervalSec.unit')}
            onChange={(v) => set('intervalSec', v)}
          />
        ),
      }),
      item({
        key: 'intervalConnectionSec',
        title: t('preferences.intervalConnectionSec.title'),
        description: t('preferences.intervalConnectionSec.description'),
        keywords: t('preferences.intervalConnectionSec.keywords'),
        control: (
          <Segmented<string>
            ariaLabel={t('preferences.intervalConnectionSec.aria')}
            value={String(draft.intervalConnectionSec)}
            onChange={(v) => set('intervalConnectionSec', v === '10' ? 10 : 5)}
            options={[
              { value: '5', label: t('preferences.intervalConnectionSec.opt5') },
              { value: '10', label: t('preferences.intervalConnectionSec.opt10') },
            ]}
          />
        ),
      }),
      item({
        key: 'intervalStatsSec',
        title: t('preferences.intervalStatsSec.title'),
        description: t('preferences.intervalStatsSec.description'),
        keywords: t('preferences.intervalStatsSec.keywords'),
        control: (
          <NumberInput
            label={t('preferences.intervalStatsSec.label')}
            value={draft.intervalStatsSec}
            min={1}
            max={60}
            unit={t('preferences.intervalStatsSec.unit')}
            onChange={(v) => set('intervalStatsSec', v)}
          />
        ),
      }),
      item({
        key: 'intervalChartSec',
        title: t('preferences.intervalChartSec.title'),
        description: t('preferences.intervalChartSec.description'),
        keywords: t('preferences.intervalChartSec.keywords'),
        control: (
          <NumberInput
            label={t('preferences.intervalChartSec.label')}
            value={draft.intervalChartSec}
            min={1}
            max={10}
            unit={t('preferences.intervalChartSec.unit')}
            onChange={(v) => set('intervalChartSec', v)}
          />
        ),
      }),
    ];

    const list: PrefItem[] = [
      item({
        key: 'pinConnected',
        title: t('preferences.pinConnected.title'),
        description: t('preferences.pinConnected.description'),
        keywords: t('preferences.pinConnected.keywords'),
        control: (
          <input
            type="checkbox"
            className="cbx"
            checked={draft.pinConnected}
            onChange={(event) => set('pinConnected', event.target.checked)}
            aria-label={t('preferences.pinConnected.aria')}
          />
        ),
      }),
      item({
        key: 'autoRemoveMissing',
        title: t('preferences.autoRemoveMissing.title'),
        description: t('preferences.autoRemoveMissing.description'),
        keywords: t('preferences.autoRemoveMissing.keywords'),
        control: (
          <span className="prefs-inline-control">
            <label className="prefs-check">
              <input
                type="checkbox"
                className="cbx"
                checked={draft.autoRemoveMissing}
                onChange={(event) => set('autoRemoveMissing', event.target.checked)}
                aria-label={t('preferences.autoRemoveMissing.autoAria')}
              />
              <span>{t('preferences.autoRemoveMissing.autoLabel')}</span>
            </label>
            <label className="prefs-check prefs-check-num">
              <span>{t('preferences.autoRemoveMissing.expireBefore')}</span>
              <NumberInput
                label={t('preferences.autoRemoveMissing.expireLabel')}
                value={draft.expireMinutes}
                min={1}
                max={180}
                unit={t('preferences.autoRemoveMissing.unit')}
                disabled={!draft.autoRemoveMissing}
                onChange={(v) => set('expireMinutes', v)}
              />
            </label>
          </span>
        ),
      }),
    ];

    const charts: PrefItem[] = [
      item({
        key: 'country',
        title: t('preferences.country.title'),
        description: t('preferences.country.description'),
        keywords: t('preferences.country.keywords'),
        control: (
          <select
            className="prefs-select"
            aria-label={t('preferences.country.aria')}
            value={draft.country}
            onChange={(event) => set('country', event.target.value)}
          >
            <option value="auto">{t('preferences.country.auto')}</option>
            <option value="ALL">{t('preferences.country.all')}</option>
            {countryOptions.map((code) => (
              <option key={code} value={code}>
                {code === '00' ? t('preferences.country.world') : code}
              </option>
            ))}
          </select>
        ),
      }),
      item({
        key: 'chartWindowMin',
        title: t('preferences.chartWindowMin.title'),
        description: t('preferences.chartWindowMin.description'),
        keywords: t('preferences.chartWindowMin.keywords'),
        control: (
          <Segmented<string>
            ariaLabel={t('preferences.chartWindowMin.aria')}
            value={String(draft.chartWindowMin)}
            onChange={(v) => setWindow(Number(v) as ChartWindowMin)}
            options={[
              { value: '1', label: t('preferences.chartWindowMin.opt1') },
              { value: '3', label: t('preferences.chartWindowMin.opt3') },
              { value: '5', label: t('preferences.chartWindowMin.opt5') },
              { value: '10', label: t('preferences.chartWindowMin.opt10') },
              { value: '15', label: t('preferences.chartWindowMin.opt15') },
            ]}
          />
        ),
      }),
      item({
        key: 'fillSelectedDome',
        title: t('preferences.fillSelectedDome.title'),
        description: t('preferences.fillSelectedDome.description'),
        keywords: t('preferences.fillSelectedDome.keywords'),
        control: (
          <Switch
            checked={draft.fillSelectedDome}
            onChange={(next) => set('fillSelectedDome', next)}
            label={t('preferences.fillSelectedDome.label')}
          />
        ),
      }),
      item({
        key: 'spectrumMask',
        title: t('preferences.spectrumMask.title'),
        description: t('preferences.spectrumMask.description'),
        keywords: t('preferences.spectrumMask.keywords'),
        control: (
          <Switch
            checked={draft.spectrumMask}
            onChange={(next) => set('spectrumMask', next)}
            label={t('preferences.spectrumMask.label')}
          />
        ),
      }),
      item({
        key: 'chartLayout',
        title: t('preferences.chartLayout.title'),
        description: t('preferences.chartLayout.description'),
        keywords: t('preferences.chartLayout.keywords'),
        control: (
          <Segmented<ChartLayout>
            ariaLabel={t('preferences.chartLayout.aria')}
            value={draft.chartLayout}
            onChange={setChartLayout}
            options={[
              { value: 'horizontal', label: t('preferences.chartLayout.horizontal') },
              { value: 'vertical', label: t('preferences.chartLayout.vertical') },
            ]}
          />
        ),
      }),
    ];

    const rates: PrefItem[] = [
      item({
        key: 'noiseLevelDbm',
        title: t('preferences.noiseLevelDbm.title'),
        description: t('preferences.noiseLevelDbm.description'),
        keywords: t('preferences.noiseLevelDbm.keywords'),
        control: (
          <NumberInput
            label={t('preferences.noiseLevelDbm.label')}
            value={draft.noiseLevelDbm}
            min={-100}
            max={-70}
            unit={t('preferences.noiseLevelDbm.unit')}
            onChange={(v) => set('noiseLevelDbm', v)}
          />
        ),
      }),
      item({
        key: 'achievableMode',
        title: t('preferences.achievableMode.title'),
        description: t('preferences.achievableMode.description'),
        keywords: t('preferences.achievableMode.keywords'),
        control: (
          <Segmented<AchievableMode>
            ariaLabel={t('preferences.achievableMode.aria')}
            value={draft.achievableMode}
            onChange={setAchievableMode}
            options={[
              { value: 'ap', label: t('preferences.achievableMode.ap') },
              { value: 'client', label: t('preferences.achievableMode.client') },
            ]}
          />
        ),
      }),
      item({
        key: 'rxStreams',
        title: t('preferences.rxStreams.title'),
        description: t('preferences.rxStreams.description'),
        keywords: t('preferences.rxStreams.keywords'),
        control: (
          <NumberInput
            label={t('preferences.rxStreams.label')}
            value={draft.rxStreams}
            min={1}
            max={4}
            unit={t('preferences.rxStreams.unit', { rx: draft.rxStreams, tx: draft.txStreams })}
            disabled={draft.achievableMode !== 'client'}
            onChange={(v) => set('rxStreams', v)}
          />
        ),
      }),
      item({
        key: 'txStreams',
        title: t('preferences.txStreams.title'),
        description: t('preferences.txStreams.description'),
        keywords: t('preferences.txStreams.keywords'),
        control: (
          <NumberInput
            label={t('preferences.txStreams.label')}
            value={draft.txStreams}
            min={1}
            max={4}
            unit={t('preferences.txStreams.unit', { rx: draft.rxStreams, tx: draft.txStreams })}
            disabled={draft.achievableMode !== 'client'}
            onChange={(v) => set('txStreams', v)}
          />
        ),
      }),
    ];

    const filterItems = (items: PrefItem[]) =>
      q ? items.filter((it) => matches(it.title, it.description, it.keywords, it.key)) : items;

    const all: PrefSection[] = [
      {
        id: 'appearance',
        title: t('preferences.sections.appearance'),
        icon: <Settings2 size={14} />,
        items: filterItems(appearance),
      },
      {
        id: 'intervals',
        title: t('preferences.sections.intervals'),
        icon: <RefreshCw size={14} />,
        items: filterItems(intervals),
      },
      {
        id: 'networks',
        title: t('preferences.sections.networks'),
        icon: <ListTree size={14} />,
        items: filterItems(list),
      },
      {
        id: 'charts',
        title: t('preferences.sections.charts'),
        icon: <LineChart size={14} />,
        items: filterItems(charts),
      },
      {
        id: 'rates',
        title: t('preferences.sections.rates'),
        icon: <Gauge size={14} />,
        items: filterItems(rates),
      },
    ];
    return all.filter((section) => section.items.length > 0);
  }, [
    draft,
    query,
    columnsReset,
    languages,
    countryOptions,
    t,
    locale,
    localesBusy,
    localesStatus,
    languagesTick,
  ]);

  const showDatabases = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return [
      t('preferences.databases.title'),
      t('preferences.databases.itemTitle'),
      t('preferences.databases.description'),
      t('preferences.databases.keywords'),
      t('preferences.databases.button'),
    ]
      .join(' ')
      .toLowerCase()
      .includes(q);
  }, [query, t]);

  const showIgnored = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    const parts: string[] = [
      t('preferences.ignored.title'),
      t('preferences.ignored.description'),
      t('preferences.ignored.keywords'),
      t('preferences.ignored.empty'),
    ];
    for (const item of draft.ignoredNetworks ?? []) {
      parts.push(item.bssid, item.ssid || t('table.hiddenSsidTitle'));
    }
    return parts.join(' ').toLowerCase().includes(q);
  }, [query, t, draft.ignoredNetworks]);

  const visibleCount = sections.reduce((sum, section) => sum + section.items.length, 0);
  const totalCount = 21;
  const hasChanges = (Object.keys(settings) as Array<keyof Settings>).some(
    (key) => draft[key] !== settings[key],
  );

  /* ---------------------- Ignored networks (blacklist) --------------- */
  // Lives in settings.ignoredNetworks and is applied on Save, like the other
  // preferences. The scanner filters these BSSIDs out of the list, counters
  // and charts; restoring one brings it back on the next scan.
  const ignoredList = draft.ignoredNetworks ?? [];
  const ignoredSection = (
    <section className="prefs-section" aria-labelledby="prefs-ignored">
      <h3 className="prefs-section-title" id="prefs-ignored">
        <EyeOff size={14} />
        <span>{t('preferences.ignored.title')}</span>
        <span className="prefs-section-line" aria-hidden="true" />
      </h3>
      <p className="prefs-ignored-desc">{t('preferences.ignored.description')}</p>
      <div className="prefs-items prefs-ignored-list">
        {ignoredList.length === 0 ? (
          <div className="prefs-ignored-empty">{t('preferences.ignored.empty')}</div>
        ) : (
          ignoredList.map((item) => {
            const name = item.hidden || !item.ssid ? t('table.hiddenSsidTitle') : item.ssid;
            return (
              <div className="prefs-item" key={item.bssid.toLowerCase()}>
                <div className="prefs-item-text">
                  <div className="prefs-item-title" title={name}>
                    {name}
                  </div>
                  <div className="prefs-item-desc mono">{item.bssid}</div>
                </div>
                <div className="prefs-item-control">
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    onClick={() => restoreIgnored(item.bssid)}
                    title={t('preferences.ignored.restoreTitle', { name })}
                  >
                    <RotateCcw size={13} />
                    {t('preferences.ignored.restore')}
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </section>
  );

  /* ----------------------- Databases (OUI / RegDB) ------------------- */
  // Not a persisted preference: refreshes the on-disk/runtime databases
  // immediately and therefore stays outside the draft / Save-Cancel flow.
  const showDbProgress = dbProgressActive || dbUpdating;
  const dbPercent = dbProgress
    ? dbProgress.percent ??
      (dbProgress.total != null && dbProgress.total > 0
        ? Math.min(
            100,
            Math.max(0, Math.round((dbProgress.downloaded / dbProgress.total) * 100)),
          )
        : null)
    : null;
  const dbStageLabel = dbProgress
    ? t(
        dbProgress.stage === 'oui'
          ? 'preferences.databases.downloadingOui'
          : 'preferences.databases.downloadingRegdb',
      )
    : t('preferences.databases.updating');
  const dbProgressValue = dbProgress
    ? dbPercent != null
      ? `${dbPercent}%`
      : t('preferences.databases.mb', {
          value: (dbProgress.downloaded / (1024 * 1024)).toFixed(1),
        })
    : '';

  const databasesSection = (
    <section className="prefs-section" aria-labelledby="prefs-databases">
      <h3 className="prefs-section-title" id="prefs-databases">
        <Database size={14} />
        <span>{t('preferences.databases.title')}</span>
        <span className="prefs-section-line" aria-hidden="true" />
      </h3>
      <div className="prefs-items">
        <div className="prefs-item">
          <div className="prefs-item-text">
            <div className="prefs-item-title">{t('preferences.databases.itemTitle')}</div>
            <div className="prefs-item-desc">{t('preferences.databases.description')}</div>
            {dbStatus && (
              <div
                className={cx('prefs-db-status', `is-${dbStatus.tone}`)}
                role="status"
                aria-live="polite"
              >
                {dbStatus.tone === 'success' ? <Check size={13} /> : <TriangleAlert size={13} />}
                <span>{dbStatus.text}</span>
              </div>
            )}
            {!dbStatus && lastDbUpdate && (
              <div className="prefs-db-status is-muted">
                <Database size={13} />
                <span>
                  {t('preferences.databases.lastUpdated', {
                    oui: fmtCount(lastDbUpdate.ouiEntries),
                    countries: lastDbUpdate.regdbCountries,
                    rules: fmtCount(lastDbUpdate.regdbRules),
                    time: formatDateTime(lastDbUpdate.updatedAtMs),
                  })}
                </span>
              </div>
            )}
            {!IS_TAURI && (
              <div className="prefs-db-status is-muted">
                <span>{t('preferences.databases.unavailable')}</span>
              </div>
            )}
          </div>
          <div
            className="prefs-item-control"
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'flex-end',
              gap: 8,
            }}
          >
            <button
              type="button"
              className="btn btn-outline btn-sm prefs-db-update"
              onClick={() => void handleUpdateDatabases()}
              disabled={dbUpdating || !IS_TAURI}
              title={
                !IS_TAURI
                  ? t('preferences.databases.unavailable')
                  : t('preferences.databases.buttonTitle')
              }
            >
              <RefreshCw size={14} className={dbUpdating ? 'spin' : undefined} />
              {dbUpdating
                ? t('preferences.databases.updating')
                : t('preferences.databases.button')}
            </button>
            {showDbProgress && (
              <div
                className="prefs-db-progress"
                role="status"
                aria-live="polite"
                aria-label={t('preferences.databases.progressAria')}
                style={{
                  width: 220,
                  maxWidth: '100%',
                  padding: '7px 10px',
                  borderRadius: 10,
                  border: '1px solid rgba(128, 128, 128, 0.28)',
                  background: 'rgba(128, 128, 128, 0.1)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <span
                    style={{
                      fontSize: 11,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {dbStageLabel}
                  </span>
                  {dbProgressValue && (
                    <b className="mono" style={{ fontSize: 11, flexShrink: 0 }}>
                      {dbProgressValue}
                    </b>
                  )}
                </div>
                <div
                  aria-hidden="true"
                  style={{
                    height: 5,
                    borderRadius: 999,
                    background: 'rgba(128, 128, 128, 0.26)',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      height: '100%',
                      width: `${dbPercent ?? 100}%`,
                      borderRadius: 999,
                      background: 'var(--c-cyan, #06b6d4)',
                      opacity: dbPercent == null ? 0.55 : 1,
                      transition: 'width 180ms ease',
                    }}
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );

  return (
    <div className={cx('prefs-layer', enterOpen && 'is-open')}>
      <div className="prefs-backdrop" onClick={onClose} aria-hidden="true" />
      <section
        className="prefs-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="prefs-title"
      >
        <header className="prefs-head">
          <div className="prefs-head-title">
            <span className="prefs-head-icon">
              <Settings2 size={16} />
            </span>
            <div>
              <h2 id="prefs-title">{t('preferences.title')}</h2>
              <p>{t('preferences.subtitle')}</p>
            </div>
          </div>
          <button
            type="button"
            className="icon-btn prefs-close"
            onClick={onClose}
            aria-label={t('preferences.closeAria')}
            title={t('preferences.closeTitle')}
          >
            <X size={16} />
          </button>
        </header>

        <div className="prefs-search-wrap">
          <div className="prefs-search">
            <Search size={14} className="prefs-search-icon" />
            <input
              ref={searchRef}
              type="search"
              className="prefs-search-input"
              placeholder={t('preferences.search.placeholder')}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label={t('preferences.search.aria')}
              spellCheck={false}
              autoComplete="off"
            />
            {query && (
              <button
                type="button"
                className="prefs-search-clear"
                onClick={() => {
                  setQuery('');
                  searchRef.current?.focus();
                }}
                aria-label={t('preferences.search.clearAria')}
                title={t('preferences.search.clearTitle')}
              >
                <X size={13} />
              </button>
            )}
          </div>
          <span className="prefs-search-count mono" aria-live="polite">
            {query.trim()
              ? t('preferences.search.count', { shown: visibleCount, total: totalCount })
              : t('preferences.search.total', { count: totalCount })}
          </span>
        </div>

        <div className="prefs-body">
          {sections.length === 0 && !showIgnored && !showDatabases ? (
            <div className="prefs-empty">
              <Search size={24} />
              <b>{t('preferences.empty.title')}</b>
              <p>{t('preferences.empty.text', { query: query.trim() })}</p>
              <button type="button" className="btn btn-outline btn-sm" onClick={() => setQuery('')}>
                {t('preferences.empty.clear')}
              </button>
            </div>
          ) : (
            <>
              {sections.map((section) => (
                <section className="prefs-section" key={section.id} aria-labelledby={`prefs-${section.id}`}>
                  <h3 className="prefs-section-title" id={`prefs-${section.id}`}>
                    {section.icon}
                    <span>{section.title}</span>
                    <span className="prefs-section-line" aria-hidden="true" />
                  </h3>
                  <div className="prefs-items">
                    {section.items.map((it) => (
                      <div className="prefs-item" key={it.key}>
                        <div className="prefs-item-text">
                          <div className="prefs-item-title">{it.title}</div>
                          <div className="prefs-item-desc">{it.description}</div>
                        </div>
                        <div className="prefs-item-control">{it.control}</div>
                      </div>
                    ))}
                  </div>
                </section>
              ))}
              {showIgnored && ignoredSection}
              {showDatabases && databasesSection}
            </>
          )}
        </div>

        <footer className="prefs-foot">
          <button type="button" className="btn btn-ghost btn-sm prefs-reset" onClick={resetToDefaults}>
            <RotateCcw size={14} />
            {t('preferences.footer.reset')}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm prefs-about"
            onClick={onOpenAbout}
            title={t('about.buttonTitle')}
          >
            <Info size={14} />
            {t('about.button')}
          </button>
          <span className="prefs-foot-spacer" />
          <button type="button" className="btn btn-outline btn-sm" onClick={onClose}>
            {t('preferences.footer.cancel')}
          </button>
          <button
            type="button"
            className={cx('btn btn-sm prefs-save', hasChanges ? 'btn-primary' : 'btn-outline')}
            onClick={() => {
              if (hasChanges) onSave({ ...draft });
              else onClose();
            }}
          >
            {hasChanges && <Check size={14} />}
            {hasChanges ? t('preferences.footer.save') : t('preferences.footer.ok')}
          </button>
        </footer>
      </section>
    </div>
  );
}
