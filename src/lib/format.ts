import type { NetworkInfo } from '../types';
import { dateLocale, localizeBackendMessage, t } from './i18n';

export const clamp = (v: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, v));

export const cx = (...parts: Array<string | false | null | undefined>): string =>
  parts.filter(Boolean).join(' ');

export const BAND_ORDER = ['2.4', '5', '6'] as const;

export function bandIndex(band: string): number {
  const i = (BAND_ORDER as readonly string[]).indexOf(band);
  return i < 0 ? 99 : i;
}

export function bandLabel(band: string): string {
  if (!band) return '—';
  return t('format.band', { band });
}

export function bandShort(band: string): string {
  return band === '2.4' ? '2.4' : band === '5' ? '5' : band === '6' ? '6' : band;
}

/* ------------------------------------------------------------------ */
/* Colour palettes                                                     */
/* ------------------------------------------------------------------ */

export const GEN_HEX: Record<number, string> = {
  7: '#f472b6',
  6: '#a78bfa',
  5: '#38bdf8',
  4: '#34d399',
  3: '#fbbf24',
  2: '#fb923c',
  1: '#fb7185',
  0: '#94a3b8',
};

export const SEC_HEX: Record<string, string> = {
  open: '#94a3b8',
  wep: '#fb7185',
  wpa: '#f59e0b',
  'wpa-wpa2': '#fbbf24',
  wpa2: '#38bdf8',
  'wpa2-wpa3': '#a78bfa',
  wpa3: '#34d399',
  owe: '#2dd4bf',
  'wpa3-ent-192': '#f472b6',
};

export function genHex(rank: number): string {
  return GEN_HEX[rank] ?? '#94a3b8';
}

export function genColor(rank: number): string {
  if (rank >= 7) return 'var(--c-pink)';
  if (rank === 6) return 'var(--c-violet)';
  if (rank === 5) return 'var(--c-cyan)';
  if (rank === 4) return 'var(--c-green)';
  if (rank === 3) return 'var(--c-amber)';
  return 'var(--c-slate)';
}

export function securityHex(category: string): string {
  return SEC_HEX[category] ?? '#94a3b8';
}

export function securityColor(category: string): string {
  switch (category) {
    case 'open':
      return 'var(--c-slate)';
    case 'wep':
      return 'var(--c-rose)';
    case 'wpa':
    case 'wpa-wpa2':
      return 'var(--c-amber)';
    case 'wpa2':
      return 'var(--c-cyan)';
    case 'wpa2-wpa3':
      return 'var(--c-violet)';
    case 'wpa3':
      return 'var(--c-green)';
    case 'owe':
      return 'var(--c-teal)';
    case 'wpa3-ent-192':
      return 'var(--c-pink)';
    default:
      return 'var(--c-slate)';
  }
}

/* ------------------------------------------------------------------ */
/* Band helpers                                                        */
/* ------------------------------------------------------------------ */

export const BAND_HEX: Record<string, string> = {
  '2.4': '#38bdf8',
  '5': '#a78bfa',
  '6': '#34d399',
};

export function bandHex(band: string): string {
  return BAND_HEX[band] ?? '#94a3b8';
}

export function bandColor(band: string): string {
  if (band === '2.4') return 'var(--c-cyan)';
  if (band === '5') return 'var(--c-violet)';
  if (band === '6') return 'var(--c-green)';
  return 'var(--c-slate)';
}

/** Signal colour based on quality (0..100). */
export function qualityHex(quality: number): string {
  if (quality >= 80) return '#34d399';
  if (quality >= 60) return '#38bdf8';
  if (quality >= 40) return '#fbbf24';
  if (quality >= 20) return '#fb923c';
  return '#fb7185';
}

/** Signal colour based on quality (0..100). */
export function qualityColor(quality: number): string {
  if (quality >= 80) return 'var(--c-green)';
  if (quality >= 60) return 'var(--c-cyan)';
  if (quality >= 40) return 'var(--c-amber)';
  if (quality >= 20) return 'var(--c-orange)';
  return 'var(--c-rose)';
}

export function qualityHexFromRssi(rssi: number): string {
  const q = rssiToQuality(rssi);
  if (q >= 80) return '#34d399';
  if (q >= 60) return '#38bdf8';
  if (q >= 40) return '#fbbf24';
  if (q >= 20) return '#fb923c';
  return '#fb7185';
}

export function rssiToQuality(rssi: number): number {
  return clamp(Math.round((rssi + 100) * 2), 0, 100);
}

/** RSSI readings outside this range are driver garbage and must be ignored. */
export function isValidRssi(rssi: number | null | undefined): rssi is number {
  return typeof rssi === 'number' && Number.isFinite(rssi) && rssi >= -120 && rssi <= 0;
}

export function qualityWord(quality: number): string {
  if (quality >= 80) return t('quality.excellent');
  if (quality >= 60) return t('quality.good');
  if (quality >= 40) return t('quality.fair');
  if (quality >= 20) return t('quality.weak');
  return t('quality.veryWeak');
}

/** Quality bucket used by the filter sidebar (lower bound of the bucket). */
export function qualityBucket(quality: number): number {
  if (quality >= 80) return 80;
  if (quality >= 60) return 60;
  if (quality >= 40) return 40;
  if (quality >= 20) return 20;
  return 0;
}

export function qualityBucketLabel(bucket: number): string {
  switch (bucket) {
    case 80:
      return t('quality.excellent');
    case 60:
      return t('quality.good');
    case 40:
      return t('quality.fair');
    case 20:
      return t('quality.weak');
    default:
      return t('quality.veryWeak');
  }
}

export function qualityBucketHex(bucket: number): string {
  switch (bucket) {
    case 80:
      return '#34d399';
    case 60:
      return '#38bdf8';
    case 40:
      return '#fbbf24';
    case 20:
      return '#fb923c';
    default:
      return '#fb7185';
  }
}

export function securityGroupLabel(category: string): string {
  switch (category) {
    case 'open':
      return t('security.group.open');
    case 'wep':
      return t('security.group.wep');
    case 'wpa':
      return t('security.group.wpa');
    case 'wpa-wpa2':
      return t('security.group.wpa-wpa2');
    case 'wpa2':
      return t('security.group.wpa2');
    case 'wpa2-wpa3':
      return t('security.group.wpa2-wpa3');
    case 'wpa3':
      return t('security.group.wpa3');
    case 'owe':
      return t('security.group.owe');
    case 'wpa3-ent-192':
      return t('security.group.wpa3-ent-192');
    default:
      return category;
  }
}

export function securityShort(category: string): string {
  switch (category) {
    case 'open':
      return t('security.short.open');
    case 'wep':
      return t('security.short.wep');
    case 'wpa':
      return t('security.short.wpa');
    case 'wpa-wpa2':
      return t('security.short.wpa-wpa2');
    case 'wpa2':
      return t('security.short.wpa2');
    case 'wpa2-wpa3':
      return t('security.short.wpa2-wpa3');
    case 'wpa3':
      return t('security.short.wpa3');
    case 'owe':
      return t('security.short.owe');
    case 'wpa3-ent-192':
      return t('security.short.wpa3-ent-192');
    default:
      return category;
  }
}

/* ------------------------------------------------------------------ */
/* Frequency helpers                                                   */
/* ------------------------------------------------------------------ */

export function channelToFrequency(band: string, channel: number): number {
  if (band === '2.4') return channel === 14 ? 2484 : 2407 + channel * 5;
  if (band === '5') return 5000 + channel * 5;
  if (band === '6') return channel === 2 ? 5935 : 5950 + channel * 5;
  return 0;
}

export function bandRange(band: string): [number, number] {
  if (band === '2.4') return [2392, 2492];
  if (band === '6') return [5935, 7125];
  return [5160, 5895];
}

/* ------------------------------------------------------------------ */
/* Network display helpers                                             */
/* ------------------------------------------------------------------ */

export function displaySsid(net: Pick<NetworkInfo, 'ssid' | 'hidden'>): string {
  return net.hidden || !net.ssid ? t('common.hiddenNetwork') : net.ssid;
}

export function formatRssi(rssi: number): string {
  return t('format.rssi', { rssi });
}

/** Localises the canonical BSS type key coming from the backend (and legacy labels). */
export function formatBssType(value: string | null | undefined): string {
  if (!value) return '';
  switch (value.trim().toLowerCase()) {
    case 'infrastructure':
    case 'инфраструктура':
      return t('data.backend.infrastructure');
    case 'independent':
    case 'ad-hoc':
    case 'ad-hoc network':
    case 'ad-hoc сеть':
      return t('data.backend.independent');
    case 'unknown':
    case 'неизвестно':
      return t('data.backend.unknown');
    default:
      return value;
  }
}

export function formatRate(mbps: number | null | undefined, digits = 0): string {
  if (mbps == null || !Number.isFinite(mbps) || mbps <= 0) return '—';
  const value = digits > 0 && mbps < 1000 ? mbps.toFixed(digits) : Math.round(mbps).toString();
  return t('format.rateMbps', { value });
}

export function formatRateShort(mbps: number | null | undefined): string {
  if (mbps == null || !Number.isFinite(mbps) || mbps <= 0) return '—';
  if (mbps >= 1000) {
    return t('format.rateGbps', { value: (mbps / 1000).toFixed(mbps >= 10000 ? 0 : 1) });
  }
  return t('format.rateMbps', { value: Math.round(mbps) });
}

export function widthLabel(width: string): string {
  return t('format.width', { width });
}

export function segmentsText(net: Pick<NetworkInfo, 'segments'>): string {
  if (!net.segments.length) return '—';
  return net.segments
    .map((s) => t('format.segment', { width: s.widthMhz, center: s.centerMhz }))
    .join(' + ');
}

/** Short PHY suffix: be / ax / ac / n / g / a / b (matches the generation filters). */
export function standardShort(rank: number): string {
  if (rank >= 7) return 'be';
  if (rank === 6) return 'ax';
  if (rank === 5) return 'ac';
  if (rank === 4) return 'n';
  if (rank === 3) return 'g';
  if (rank === 2) return 'a';
  if (rank === 1) return 'b';
  return '—';
}

export function generationShort(rank: number): string {
  if (rank >= 7) return 'Wi-Fi 7';
  if (rank === 6) return 'Wi-Fi 6/6E';
  if (rank === 5) return 'Wi-Fi 5';
  if (rank === 4) return 'Wi-Fi 4';
  if (rank === 3) return '802.11g';
  if (rank === 2) return '802.11a';
  if (rank === 1) return '802.11b';
  return '—';
}

export function formatClock(timestampMs: number, withSeconds = true): string {
  try {
    return new Date(timestampMs).toLocaleTimeString(dateLocale(), {
      hour: '2-digit',
      minute: '2-digit',
      ...(withSeconds ? { second: '2-digit' } : {}),
      hour12: false,
    });
  } catch {
    return t('format.clockFallback');
  }
}

export function formatDateTime(timestampMs: number): string {
  try {
    return new Date(timestampMs).toLocaleString(dateLocale(), {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
  } catch {
    return '—';
  }
}

export function networksWord(n: number): string {
  return t('common.networksWord', { count: n });
}

export function normalizeError(error: unknown): string {
  let message: string;
  if (typeof error === 'string') message = error;
  else if (error instanceof Error) message = error.message;
  else if (error && typeof error === 'object' && 'message' in error) {
    message = String((error as { message: unknown }).message);
  } else {
    try {
      message = JSON.stringify(error);
    } catch {
      message = String(error);
    }
  }
  return localizeBackendMessage(message);
}

export function isLocationError(message: string | null | undefined): boolean {
  if (!message) return false;
  const lower = message.toLowerCase();
  return (
    message.includes('код Windows 5') ||
    lower.includes('windows code 5') ||
    lower.includes('геолокац') ||
    lower.includes('geolocation') ||
    lower.includes('location permission') ||
    lower.includes('location services') ||
    lower.includes('access is denied') ||
    lower.includes('доступ запрещён')
  );
}

export function formatHexPreview(hex: string, maxBytes = 24): string {
  const bytes = hex.match(/.{1,2}/g) ?? [];
  if (bytes.length <= maxBytes) return bytes.join(' ');
  return `${bytes.slice(0, maxBytes).join(' ')}${t('format.bytesMore', {
    count: bytes.length - maxBytes,
  })}`;
}

export function hexToBytes(hex: string): number[] {
  const out: number[] = [];
  const clean = hex.replace(/[^0-9a-f]/gi, '');
  for (let i = 0; i + 1 < clean.length; i += 2) {
    out.push(parseInt(clean.slice(i, i + 2), 16));
  }
  return out;
}

export const BAND_LIST: Array<'2.4' | '5' | '6'> = ['2.4', '5', '6'];

export const WIDTH_FILTERS = [
  '20',
  '40',
  '80',
  '160',
  '240',
  '320',
  '80+80',
  '160+80',
  '160+160',
] as const;

export const WIDTH_HEX: Record<string, string> = {
  '20': '#94a3b8',
  '40': '#34d399',
  '80': '#38bdf8',
  '160': '#a78bfa',
  '240': '#fbbf24',
  '320': '#f472b6',
  '80+80': '#2dd4bf',
  '160+80': '#fb923c',
  '160+160': '#fb7185',
};

export const QUALITY_BUCKETS = [80, 60, 40, 20, 0] as const;

/**
 * Pseudo-bucket for the "Offline" option of the Quality filter group: networks
 * that have not been seen in recent scans. Kept in `FilterState.quality` so it
 * follows the same inclusive (OR) selection logic as the signal buckets.
 */
export const QUALITY_OFFLINE = -1;

export function genFilters(): Array<{ value: number; label: string; hint: string; color: string }> {
  return [
    { value: 7, label: t('filters.gen.wifi7.label'), hint: t('filters.gen.wifi7.hint'), color: 'var(--c-pink)' },
    { value: 6, label: t('filters.gen.wifi6.label'), hint: t('filters.gen.wifi6.hint'), color: 'var(--c-violet)' },
    { value: 5, label: t('filters.gen.wifi5.label'), hint: t('filters.gen.wifi5.hint'), color: 'var(--c-cyan)' },
    { value: 4, label: t('filters.gen.wifi4.label'), hint: t('filters.gen.wifi4.hint'), color: 'var(--c-green)' },
    { value: 3, label: t('filters.gen.g.label'), hint: t('filters.gen.g.hint'), color: 'var(--c-amber)' },
    { value: 1, label: t('filters.gen.b.label'), hint: t('filters.gen.b.hint'), color: 'var(--c-rose)' },
    { value: 2, label: t('filters.gen.a.label'), hint: t('filters.gen.a.hint'), color: 'var(--c-orange)' },
  ];
}

export type SecurityGroup = 'wpa3' | 'wpa2' | 'wpa' | 'wep' | 'open';

/** Maps a fine-grained RSN category to the coarse security filter groups. */
export function securityGroups(category: string): SecurityGroup[] {
  switch (category) {
    case 'wpa3':
    case 'wpa3-ent-192':
    case 'owe':
      return ['wpa3'];
    case 'wpa2-wpa3':
      return ['wpa3', 'wpa2'];
    case 'wpa2':
      return ['wpa2'];
    case 'wpa-wpa2':
      return ['wpa2', 'wpa'];
    case 'wpa':
      return ['wpa'];
    case 'wep':
      return ['wep'];
    case 'open':
      return ['open'];
    default:
      return [];
  }
}

export function inSecurityGroup(category: string, group: string): boolean {
  return (securityGroups(category) as string[]).includes(group);
}

export function securityFilters(): Array<{
  value: SecurityGroup;
  label: string;
  hint: string;
  color: string;
}> {
  return [
    { value: 'wpa3', label: t('filters.security.wpa3.label'), hint: t('filters.security.wpa3.hint'), color: 'var(--c-green)' },
    { value: 'wpa2', label: t('filters.security.wpa2.label'), hint: t('filters.security.wpa2.hint'), color: 'var(--c-cyan)' },
    { value: 'wpa', label: t('filters.security.wpa.label'), hint: t('filters.security.wpa.hint'), color: 'var(--c-amber)' },
    { value: 'wep', label: t('filters.security.wep.label'), hint: t('filters.security.wep.hint'), color: 'var(--c-rose)' },
    { value: 'open', label: t('filters.security.open.label'), hint: t('filters.security.open.hint'), color: 'var(--c-slate)' },
  ];
}

/* ------------------------------------------------------------------ */
/* Clipboard / files                                                   */
/* ------------------------------------------------------------------ */

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the legacy path */
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

export function downloadText(filename: string, text: string, mime: string): void {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  window.setTimeout(() => {
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }, 1500);
}

export function timestampSlug(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/* ------------------------------------------------------------------ */
/* Canvas palettes (hex, theme aware)                                   */
/* ------------------------------------------------------------------ */

export interface ChartPalette {
  text: string;
  muted: string;
  grid: string;
  axis: string;
  surface: string;
  series: string[];
  gen: Record<number, string>;
  band: Record<string, string>;
}

export const CHART_PALETTE: Record<'dark' | 'light', ChartPalette> = {
  dark: {
    text: '#e4e4e7',
    muted: '#a1a1aa',
    grid: 'rgba(255,255,255,0.055)',
    axis: 'rgba(255,255,255,0.16)',
    surface: '#111113',
    series: ['#60a5fa', '#f472b6', '#34d399', '#fbbf24', '#a78bfa', '#22d3ee', '#fb7185', '#fb923c'],
    gen: { 7: '#f472b6', 6: '#a78bfa', 5: '#38bdf8', 4: '#34d399', 3: '#fbbf24', 2: '#fb923c', 1: '#fb7185', 0: '#94a3b8' },
    band: { '2.4': '#38bdf8', '5': '#a78bfa', '6': '#34d399' },
  },
  light: {
    text: '#18181b',
    muted: '#64748b',
    grid: 'rgba(9,9,11,0.07)',
    axis: 'rgba(9,9,11,0.2)',
    surface: '#ffffff',
    series: ['#2563eb', '#db2777', '#059669', '#d97706', '#7c3aed', '#0891b2', '#e11d48', '#ea580c'],
    gen: { 7: '#db2777', 6: '#7c3aed', 5: '#0284c7', 4: '#059669', 3: '#d97706', 2: '#ea580c', 1: '#e11d48', 0: '#64748b' },
    band: { '2.4': '#0284c7', '5': '#7c3aed', '6': '#059669' },
  },
};
