import type { NetworkInfo } from '../types';
import { QUALITY_OFFLINE, bandIndex, bandLabel, displaySsid, inSecurityGroup, qualityBucket, standardShort, widthLabel } from './format';
import { dateLocale, t } from './i18n';
import {
  achievableRateMbps,
  DEFAULT_ACHIEVABLE_SETTINGS,
  type AchievableSettings,
} from './achievable';

export type SortKey =
  | 'signal'
  | 'quality'
  | 'generation'
  | 'security'
  | 'band'
  | 'width'
  | 'channel'
  | 'rate'
  | 'ssid'
  | 'bssid'
  | 'vendor'
  | 'beacons'
  | 'stations'
  | 'achievable'
  | 'type'
  | 'mode'
  | 'freq'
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

export type SortDir = 'asc' | 'desc';

export interface SortLevel {
  key: SortKey;
  dir: SortDir;
}

export type FilterCategory = 'quality' | 'standards' | 'security' | 'bands' | 'widths';

export interface FilterState {
  search: string;
  quality: number[];
  standards: number[];
  security: string[];
  bands: string[];
  widths: string[];
  onlyConnected: boolean;
  onlyHidden: boolean;
  hideHidden: boolean;
  sort: SortLevel[];
}

export const DEFAULT_SORT: SortLevel[] = [{ key: 'signal', dir: 'desc' }];

export const DEFAULT_FILTER: FilterState = {
  search: '',
  quality: [],
  standards: [],
  security: [],
  bands: [],
  widths: [],
  onlyConnected: false,
  onlyHidden: false,
  hideHidden: false,
  sort: DEFAULT_SORT,
};

export function sortOptions(): Array<{
  key: SortKey;
  label: string;
  hint: string;
  defaultDir: SortDir;
}> {
  return [
    { key: 'signal', label: t('sort.signal.label'), hint: t('sort.signal.hint'), defaultDir: 'desc' },
    { key: 'quality', label: t('sort.quality.label'), hint: t('sort.quality.hint'), defaultDir: 'desc' },
    { key: 'generation', label: t('sort.generation.label'), hint: t('sort.generation.hint'), defaultDir: 'desc' },
    { key: 'security', label: t('sort.security.label'), hint: t('sort.security.hint'), defaultDir: 'desc' },
    { key: 'band', label: t('sort.band.label'), hint: t('sort.band.hint'), defaultDir: 'asc' },
    { key: 'width', label: t('sort.width.label'), hint: t('sort.width.hint'), defaultDir: 'desc' },
    { key: 'channel', label: t('sort.channel.label'), hint: t('sort.channel.hint'), defaultDir: 'asc' },
    { key: 'rate', label: t('sort.rate.label'), hint: t('sort.rate.hint'), defaultDir: 'desc' },
    { key: 'beacons', label: t('sort.beacons.label'), hint: t('sort.beacons.hint'), defaultDir: 'asc' },
    { key: 'stations', label: t('sort.stations.label'), hint: t('sort.stations.hint'), defaultDir: 'desc' },
    { key: 'vendor', label: t('sort.vendor.label'), hint: t('sort.vendor.hint'), defaultDir: 'asc' },
    { key: 'ssid', label: t('sort.ssid.label'), hint: t('sort.ssid.hint'), defaultDir: 'asc' },
    { key: 'bssid', label: t('sort.bssid.label'), hint: t('sort.bssid.hint'), defaultDir: 'asc' },
    { key: 'achievable', label: t('sort.achievable.label'), hint: t('sort.achievable.hint'), defaultDir: 'desc' },
    { key: 'type', label: t('sort.type.label'), hint: t('sort.type.hint'), defaultDir: 'asc' },
    { key: 'mode', label: t('sort.mode.label'), hint: t('sort.mode.hint'), defaultDir: 'desc' },
    { key: 'freq', label: t('sort.freq.label'), hint: t('sort.freq.hint'), defaultDir: 'asc' },
    { key: 'streams', label: t('sort.streams.label'), hint: t('sort.streams.hint'), defaultDir: 'desc' },
    { key: 'utilization', label: t('sort.utilization.label'), hint: t('sort.utilization.hint'), defaultDir: 'desc' },
    { key: 'comment', label: t('sort.comment.label'), hint: t('sort.comment.hint'), defaultDir: 'asc' },
    { key: 'encryption', label: t('sort.encryption.label'), hint: t('sort.encryption.hint'), defaultDir: 'asc' },
    { key: 'auth', label: t('sort.auth.label'), hint: t('sort.auth.hint'), defaultDir: 'asc' },
    { key: 'wpsSupport', label: t('sort.wpsSupport.label'), hint: t('sort.wpsSupport.hint'), defaultDir: 'desc' },
    { key: 'wps', label: t('sort.wps.label'), hint: t('sort.wps.hint'), defaultDir: 'asc' },
    { key: 'deviceName', label: t('sort.deviceName.label'), hint: t('sort.deviceName.hint'), defaultDir: 'asc' },
    { key: 'deviceModelName', label: t('sort.deviceModelName.label'), hint: t('sort.deviceModelName.hint'), defaultDir: 'asc' },
    { key: 'deviceModelNumber', label: t('sort.deviceModelNumber.label'), hint: t('sort.deviceModelNumber.hint'), defaultDir: 'asc' },
    { key: 'deviceManufacturer', label: t('sort.deviceManufacturer.label'), hint: t('sort.deviceManufacturer.hint'), defaultDir: 'asc' },
    { key: 'country', label: t('sort.country.label'), hint: t('sort.country.hint'), defaultDir: 'asc' },
    { key: 'minRate', label: t('sort.minRate.label'), hint: t('sort.minRate.hint'), defaultDir: 'desc' },
    { key: 'supportedRates', label: t('sort.supportedRates.label'), hint: t('sort.supportedRates.hint'), defaultDir: 'desc' },
    { key: 'firstSeen', label: t('sort.firstSeen.label'), hint: t('sort.firstSeen.hint'), defaultDir: 'desc' },
    { key: 'lastSeen', label: t('sort.lastSeen.label'), hint: t('sort.lastSeen.hint'), defaultDir: 'desc' },
  ];
}

export function defaultDirFor(key: SortKey): SortDir {
  return sortOptions().find((o) => o.key === key)?.defaultDir ?? 'asc';
}

export function sortLabel(key: SortKey): string {
  return sortOptions().find((o) => o.key === key)?.label ?? key;
}

/* ------------------------------------------------------------------ */
/* Matching                                                            */
/* ------------------------------------------------------------------ */

function matchesSearch(net: NetworkInfo, query: string): boolean {
  if (!query) return true;
  const haystack = [
    displaySsid(net),
    net.ssid,
    net.bssid,
    net.vendor ?? '',
    net.security,
    net.securityLabel,
    net.standard,
    net.generation,
    standardShort(net.generationRank),
    bandLabel(net.band),
    t('sort.channelSearch', { channel: net.channel }),
    `channel ${net.channel}`,
    `ch ${net.channel}`,
    widthLabel(net.width),
    net.phyType,
    net.country ?? '',
  ]
    .join(' ')
    .toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((token) => haystack.includes(token));
}

function matchesStandard(net: NetworkInfo, buckets: number[]): boolean {
  return buckets.includes(net.generationRank);
}

/**
 * Returns true when the network passes all active filters. `skip` ignores one
 * category, which is what the sidebar uses to compute per-option counts.
 */
function matches(
  net: NetworkInfo,
  filter: FilterState,
  connectedBssid: string | null,
  skip?: FilterCategory,
): boolean {
  if (!matchesSearch(net, filter.search.trim())) return false;
  const hidden = net.hidden || !net.ssid;
  if (filter.onlyHidden && !hidden) return false;
  if (filter.hideHidden && hidden) return false;
  if (filter.onlyConnected) {
    if (!connectedBssid || net.bssid.toLowerCase() !== connectedBssid.toLowerCase()) return false;
  }
  if (
    skip !== 'quality' &&
    filter.quality.length &&
    !filter.quality.some((value) =>
      value === QUALITY_OFFLINE
        ? Boolean(net.offline)
        : qualityBucket(net.quality) === value,
    )
  ) {
    return false;
  }
  if (skip !== 'standards' && filter.standards.length && !matchesStandard(net, filter.standards)) {
    return false;
  }
  if (
    skip !== 'security' &&
    filter.security.length &&
    !filter.security.some((group) => inSecurityGroup(net.securityCategory, group))
  ) {
    return false;
  }
  if (skip !== 'bands' && filter.bands.length && !filter.bands.includes(net.band)) {
    return false;
  }
  if (skip !== 'widths' && filter.widths.length && !filter.widths.includes(net.width)) {
    return false;
  }
  return true;
}

export function filterNetworks(
  networks: NetworkInfo[],
  filter: FilterState,
  connectedBssid: string | null,
): NetworkInfo[] {
  return networks.filter((net) => matches(net, filter, connectedBssid));
}

/**
 * Counts networks that match `predicate` when every active filter except
 * `category` is applied. Used for the badge counters in the filter sidebar.
 */
export function countFor(
  networks: NetworkInfo[],
  filter: FilterState,
  connectedBssid: string | null,
  category: FilterCategory,
  predicate: (net: NetworkInfo) => boolean,
): number {
  let count = 0;
  for (const net of networks) {
    if (predicate(net) && matches(net, filter, connectedBssid, category)) count += 1;
  }
  return count;
}

/* ------------------------------------------------------------------ */
/* Sorting                                                             */
/* ------------------------------------------------------------------ */

function readComment(bssid: string): string {
  try {
    if (typeof localStorage === 'undefined') return '';
    return localStorage.getItem(`wifly.comment.${bssid.toLowerCase()}`) ?? '';
  } catch {
    return '';
  }
}

function rates(net: NetworkInfo): number[] {
  return Array.isArray(net.ratesMbps) ? net.ratesMbps : [];
}

function minRate(net: NetworkInfo): number {
  const list = rates(net);
  return list.length ? Math.min(...list) : -1;
}

function textCmp(a: string, b: string): number {
  return a.localeCompare(b, dateLocale());
}

function nullableText(value: string | null | undefined): string {
  return value ?? '\uffff';
}

function compareBy(
  a: NetworkInfo,
  b: NetworkInfo,
  key: SortKey,
  settings: AchievableSettings,
): number {
  switch (key) {
    case 'signal':
      return a.rssi - b.rssi;
    case 'quality':
      return a.quality - b.quality;
    case 'generation': {
      const diff = a.generationRank - b.generationRank;
      return diff !== 0 ? diff : (a.maxRateMbps || 0) - (b.maxRateMbps || 0);
    }
    case 'security': {
      const diff = a.securityRank - b.securityRank;
      return diff !== 0 ? diff : Number(a.enterprise) - Number(b.enterprise);
    }
    case 'band': {
      const diff = bandIndex(a.band) - bandIndex(b.band);
      return diff !== 0 ? diff : a.channel - b.channel;
    }
    case 'width': {
      const diff = (a.widthMhz || 0) - (b.widthMhz || 0);
      return diff !== 0 ? diff : textCmp(a.width, b.width);
    }
    case 'channel': {
      const diff = bandIndex(a.band) - bandIndex(b.band);
      return diff !== 0 ? diff : a.channel - b.channel;
    }
    case 'freq': {
      const diff = (a.frequencyMhz || 0) - (b.frequencyMhz || 0);
      return diff !== 0 ? diff : a.channel - b.channel;
    }
    case 'rate':
      return (a.maxRateMbps || 0) - (b.maxRateMbps || 0);
    case 'achievable':
      return achievableRateMbps(a, settings).mbps - achievableRateMbps(b, settings).mbps;
    case 'beacons':
      return (a.beacons ?? -1) - (b.beacons ?? -1);
    case 'stations':
      return (a.stationCount ?? -1) - (b.stationCount ?? -1);
    case 'vendor':
      return textCmp(nullableText(a.vendor), nullableText(b.vendor));
    case 'ssid': {
      const locale = dateLocale();
      return displaySsid(a)
        .toLocaleLowerCase(locale)
        .localeCompare(displaySsid(b).toLocaleLowerCase(locale), locale);
    }
    case 'bssid':
      return textCmp(a.bssid, b.bssid);
    case 'type':
      return textCmp(a.bssType ?? '', b.bssType ?? '');
    case 'mode': {
      const diff = a.generationRank - b.generationRank;
      if (diff !== 0) return diff;
      const std = textCmp(a.standard ?? '', b.standard ?? '');
      return std !== 0 ? std : textCmp(a.phyType ?? '', b.phyType ?? '');
    }
    case 'streams':
      return (a.maxStreams || 0) - (b.maxStreams || 0);
    case 'utilization':
      return (a.channelUtilization ?? -1) - (b.channelUtilization ?? -1);
    case 'comment':
      return textCmp(readComment(a.bssid), readComment(b.bssid));
    case 'encryption':
      return textCmp((a.cipherSuites ?? []).join(', '), (b.cipherSuites ?? []).join(', '));
    case 'auth':
      return textCmp((a.akmSuites ?? []).join(', '), (b.akmSuites ?? []).join(', '));
    case 'wpsSupport':
      return Number(a.wpsSupported) - Number(b.wpsSupported);
    case 'wps':
      return textCmp(nullableText(a.wpsVersion), nullableText(b.wpsVersion));
    case 'deviceName':
      return textCmp(nullableText(a.deviceName), nullableText(b.deviceName));
    case 'deviceModelName':
      return textCmp(nullableText(a.deviceModelName), nullableText(b.deviceModelName));
    case 'deviceModelNumber':
      return textCmp(nullableText(a.deviceModelNumber), nullableText(b.deviceModelNumber));
    case 'deviceManufacturer':
      return textCmp(nullableText(a.deviceManufacturer), nullableText(b.deviceManufacturer));
    case 'country':
      return textCmp(nullableText(a.country), nullableText(b.country));
    case 'minRate':
      return minRate(a) - minRate(b);
    case 'supportedRates': {
      const diff = rates(a).length - rates(b).length;
      return diff !== 0 ? diff : textCmp(rates(a).join(','), rates(b).join(','));
    }
    case 'firstSeen':
      return (a.firstSeenAt ?? 0) - (b.firstSeenAt ?? 0);
    case 'lastSeen':
      return (a.lastSeenAt ?? 0) - (b.lastSeenAt ?? 0);
  }
}

export function sortNetworks(
  networks: NetworkInfo[],
  sort: SortLevel[],
  settings: AchievableSettings = DEFAULT_ACHIEVABLE_SETTINGS,
): NetworkInfo[] {
  const levels = sort.length ? sort : DEFAULT_SORT;
  return [...networks].sort((a, b) => {
    for (const level of levels) {
      const diff = compareBy(a, b, level.key, settings);
      if (diff !== 0) return level.dir === 'asc' ? diff : -diff;
    }
    // Stable, meaningful tie-breakers: strongest first, then name, then BSSID.
    if (b.rssi !== a.rssi) return b.rssi - a.rssi;
    const locale = dateLocale();
    const byName = displaySsid(a)
      .toLocaleLowerCase(locale)
      .localeCompare(displaySsid(b).toLocaleLowerCase(locale), locale);
    if (byName !== 0) return byName;
    return a.bssid.localeCompare(b.bssid);
  });
}

export function selectNetworks(
  networks: NetworkInfo[],
  filter: FilterState,
  connectedBssid: string | null,
  pinConnected = false,
  settings: AchievableSettings = DEFAULT_ACHIEVABLE_SETTINGS,
): NetworkInfo[] {
  const sorted = sortNetworks(
    filterNetworks(networks, filter, connectedBssid),
    filter.sort,
    settings,
  );
  if (!pinConnected || !connectedBssid) return sorted;
  const key = connectedBssid.toLowerCase();
  const index = sorted.findIndex((net) => net.bssid.toLowerCase() === key);
  if (index <= 0) return sorted;
  const pinned = sorted[index];
  return [pinned, ...sorted.slice(0, index), ...sorted.slice(index + 1)];
}

/* ------------------------------------------------------------------ */
/* Active-state helpers                                                */
/* ------------------------------------------------------------------ */

export function countActiveFilters(filter: FilterState): number {
  let n = 0;
  if (filter.quality.length) n += 1;
  if (filter.standards.length) n += 1;
  if (filter.security.length) n += 1;
  if (filter.bands.length) n += 1;
  if (filter.widths.length) n += 1;
  if (filter.onlyConnected) n += 1;
  if (filter.onlyHidden) n += 1;
  if (filter.hideHidden) n += 1;
  return n;
}

export function isDefaultSort(sort: SortLevel[]): boolean {
  if (sort.length === 0) return true;
  return sort.length === 1 && sort[0].key === 'signal' && sort[0].dir === 'desc';
}

/** Finds the networks on the same primary channel in the same band. */
export function channelNeighbors(
  networks: NetworkInfo[],
  target: NetworkInfo,
  limit = 6,
): NetworkInfo[] {
  return networks
    .filter(
      (n) =>
        n.bssid.toLowerCase() !== target.bssid.toLowerCase() &&
        n.band === target.band &&
        n.channel === target.channel,
    )
    .sort((a, b) => b.rssi - a.rssi)
    .slice(0, limit);
}
