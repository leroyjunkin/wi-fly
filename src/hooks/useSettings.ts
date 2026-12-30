import { useCallback, useEffect, useState } from 'react';
import type {
  AchievableMode,
  ChartLayout,
  ChartWindowMin,
  IgnoredNetwork,
  NavStyle,
  RowDensity,
  Settings,
  SignalDisplayStyle,
  ThemeMode,
} from '../types';
import { LANGUAGES } from '../lib/i18n';

export const SETTINGS_KEY = 'wifly.settings.v1';
const LEGACY_SETTINGS_KEY = 'spectra.settings.v1';

export const DEFAULT_SETTINGS: Settings = {
  language: 'auto',
  theme: 'dark',
  navStyle: 'compact',
  animations: true,
  rowDensity: 'normal',
  signalStyle: 'bars',
  intervalSec: 3,
  paused: false,
  intervalConnectionSec: 5,
  intervalStatsSec: 3,
  intervalChartSec: 1,
  pinConnected: true,
  autoRemoveMissing: false,
  expireMinutes: 5,
  ignoredNetworks: [],
  chartWindowMin: 3,
  fillSelectedDome: false,
  spectrumMask: false,
  chartLayout: 'horizontal',
  country: 'auto',
  noiseLevelDbm: -85,
  achievableMode: 'ap',
  rxStreams: 2,
  txStreams: 2,
};

function isTheme(value: unknown): value is ThemeMode {
  return value === 'dark' || value === 'light' || value === 'system';
}

function isNavStyle(value: unknown): value is NavStyle {
  return value === 'compact' || value === 'tabs';
}

function isRowDensity(value: unknown): value is RowDensity {
  return value === 'compact' || value === 'normal';
}

function isSignalStyle(value: unknown): value is SignalDisplayStyle {
  return value === 'bars' || value === 'progress';
}

/** Sanitizes the local blacklist stored in settings (dedupes BSSIDs, drops broken rows). */
function normalizeIgnoredNetworks(value: unknown): IgnoredNetwork[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: IgnoredNetwork[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Partial<IgnoredNetwork>;
    if (typeof item.bssid !== 'string') continue;
    const bssid = item.bssid.trim();
    if (!bssid) continue;
    const key = bssid.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const ssid = typeof item.ssid === 'string' ? item.ssid : '';
    out.push({ bssid, ssid, hidden: Boolean(item.hidden || !ssid) });
  }
  return out;
}

function isChartLayout(value: unknown): value is ChartLayout {
  return value === 'horizontal' || value === 'vertical';
}

function isChartWindow(value: unknown): value is ChartWindowMin {
  return value === 1 || value === 3 || value === 5 || value === 10 || value === 15;
}

function isAchievableMode(value: unknown): value is AchievableMode {
  return value === 'ap' || value === 'client';
}

function isLanguage(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const code = value.toLowerCase();
  return code === 'auto' || LANGUAGES.some((lang) => lang.code === code);
}

/**
 * Channel plan country setting: `auto` (Country IE from the air), `ALL`
 * (every standard channel) or a two-character wireless-regdb code (`RU`, `US`…).
 */
export function normalizeCountry(value: unknown): string {
  if (typeof value !== 'string') return DEFAULT_SETTINGS.country;
  const trimmed = value.trim();
  if (!trimmed) return DEFAULT_SETTINGS.country;
  if (trimmed.toLowerCase() === 'auto') return 'auto';
  const upper = trimmed.toUpperCase();
  if (upper === 'ALL') return 'ALL';
  if (/^[A-Z0-9]{2}$/.test(upper)) return upper;
  return DEFAULT_SETTINGS.country;
}

function intIn(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function bool(value: unknown, fallback: boolean): boolean {
  return value === undefined ? fallback : Boolean(value);
}

function readStored(): Partial<Settings> | null {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY) ?? localStorage.getItem(LEGACY_SETTINGS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Partial<Settings>) : null;
  } catch {
    return null;
  }
}

export function loadSettings(): Settings {
  const parsed = readStored();
  if (!parsed) return { ...DEFAULT_SETTINGS };
  const connectionInterval = parsed.intervalConnectionSec === 10 ? 10 : 5;
  return {
    language: isLanguage(parsed.language) ? parsed.language.toLowerCase() : DEFAULT_SETTINGS.language,
    theme: isTheme(parsed.theme) ? parsed.theme : DEFAULT_SETTINGS.theme,
    navStyle: isNavStyle(parsed.navStyle) ? parsed.navStyle : DEFAULT_SETTINGS.navStyle,
    animations: bool(parsed.animations, DEFAULT_SETTINGS.animations),
    rowDensity: isRowDensity(parsed.rowDensity) ? parsed.rowDensity : DEFAULT_SETTINGS.rowDensity,
    signalStyle: isSignalStyle(parsed.signalStyle)
      ? parsed.signalStyle
      : DEFAULT_SETTINGS.signalStyle,
    intervalSec: intIn(parsed.intervalSec, 1, 30, DEFAULT_SETTINGS.intervalSec),
    paused: bool(parsed.paused, DEFAULT_SETTINGS.paused),
    intervalConnectionSec: connectionInterval,
    intervalStatsSec: intIn(parsed.intervalStatsSec, 1, 30, DEFAULT_SETTINGS.intervalStatsSec),
    intervalChartSec: intIn(parsed.intervalChartSec, 1, 10, DEFAULT_SETTINGS.intervalChartSec),
    pinConnected: bool(parsed.pinConnected, DEFAULT_SETTINGS.pinConnected),
    autoRemoveMissing: bool(parsed.autoRemoveMissing, DEFAULT_SETTINGS.autoRemoveMissing),
    expireMinutes: intIn(parsed.expireMinutes, 1, 180, DEFAULT_SETTINGS.expireMinutes),
    ignoredNetworks: normalizeIgnoredNetworks(parsed.ignoredNetworks),
    chartWindowMin: isChartWindow(parsed.chartWindowMin)
      ? parsed.chartWindowMin
      : DEFAULT_SETTINGS.chartWindowMin,
    fillSelectedDome: bool(parsed.fillSelectedDome, DEFAULT_SETTINGS.fillSelectedDome),
    spectrumMask: bool(parsed.spectrumMask, DEFAULT_SETTINGS.spectrumMask),
    chartLayout: isChartLayout(parsed.chartLayout)
      ? parsed.chartLayout
      : DEFAULT_SETTINGS.chartLayout,
    country: normalizeCountry(parsed.country),
    noiseLevelDbm: intIn(parsed.noiseLevelDbm, -100, -70, DEFAULT_SETTINGS.noiseLevelDbm),
    achievableMode: isAchievableMode(parsed.achievableMode)
      ? parsed.achievableMode
      : DEFAULT_SETTINGS.achievableMode,
    rxStreams: intIn(parsed.rxStreams, 1, 4, DEFAULT_SETTINGS.rxStreams),
    txStreams: intIn(parsed.txStreams, 1, 4, DEFAULT_SETTINGS.txStreams),
  };
}

export function useSettings() {
  const [settings, setSettings] = useState<Settings>(loadSettings);

  const update = useCallback((patch: Partial<Settings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const reset = useCallback(() => {
    setSettings({ ...DEFAULT_SETTINGS });
  }, []);

  // Persist to localStorage (same key that the pre-paint script in index.html reads).
  useEffect(() => {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      /* storage may be unavailable – settings still work for the session */
    }
  }, [settings]);

  // Apply the theme to <html data-theme="...">, following OS changes in "system" mode.
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: light)');
    const apply = () => {
      const resolved = settings.theme === 'system' ? (media.matches ? 'light' : 'dark') : settings.theme;
      const root = document.documentElement;
      root.dataset.theme = resolved;
      root.style.colorScheme = resolved;
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute('content', resolved === 'light' ? '#ffffff' : '#09090b');
    };
    apply();
    if (settings.theme === 'system') {
      media.addEventListener('change', apply);
      return () => media.removeEventListener('change', apply);
    }
  }, [settings.theme]);

  // Global motion switch (CSS disables transitions/animations when data-motion="off").
  useEffect(() => {
    document.documentElement.dataset.motion = settings.animations ? 'on' : 'off';
  }, [settings.animations]);

  return { settings, update, reset };
}
