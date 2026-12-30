import { invoke, isTauri } from '@tauri-apps/api/core';
import type {
  AdapterInfo,
  ConnectionInfo,
  CountryChannels,
  NetworkInfo,
  ScanResult,
  StationInfo,
  StatisticsSnapshot,
} from '../types';

/**
 * `true` inside the Tauri shell (real Windows Native Wi-Fi backend).
 * `false` in a regular browser / Vite preview, where a built-in demo
 * backend is used so the interface can be previewed without hardware.
 * The mock module is loaded lazily and is never reachable from Tauri.
 */
export const IS_TAURI: boolean = isTauri();

async function demo() {
  return import('../mock/mockBackend');
}

export async function getAdapters(): Promise<AdapterInfo[]> {
  if (IS_TAURI) return invoke<AdapterInfo[]>('get_adapters');
  return (await demo()).mockGetAdapters();
}

export async function scanNetworks(adapterId: string, waitMs = 3000): Promise<ScanResult> {
  if (IS_TAURI) return invoke<ScanResult>('scan_networks', { adapterId, waitMs });
  return (await demo()).mockScanNetworks(adapterId);
}

export async function getConnection(adapterId: string): Promise<ConnectionInfo> {
  if (IS_TAURI) return invoke<ConnectionInfo>('get_connection', { adapterId });
  return (await demo()).mockGetConnection(adapterId);
}

export async function refreshNetwork(
  adapterId: string,
  bssid: string,
  waitMs = 3000,
): Promise<NetworkInfo | null> {
  if (IS_TAURI) return invoke<NetworkInfo | null>('refresh_network', { adapterId, bssid, waitMs });
  return (await demo()).mockRefreshNetwork(adapterId, bssid);
}

/** Disconnects the current Wi-Fi connection on the adapter. */
export async function disconnectConnection(adapterId: string): Promise<void> {
  if (IS_TAURI) return invoke<void>('disconnect', { adapterId });
  return (await demo()).mockDisconnect(adapterId);
}

/**
 * Connects to a network. Windows requires a WLAN profile and does not expose
 * a direct "connect by BSSID" call, so the native build opens the system Wi-Fi
 * flyout; the browser demo switches its simulated connection instantly.
 */
export async function connectNetwork(
  adapterId: string,
  bssid: string,
): Promise<'flyout' | 'mock'> {
  if (IS_TAURI) {
    await invoke<void>('open_network_flyout');
    return 'flyout';
  }
  await (await demo()).mockConnect(adapterId, bssid);
  return 'mock';
}

export async function openLocationSettings(): Promise<void> {
  if (IS_TAURI) return invoke<void>('open_location_settings');
}

/**
 * Client stations (airodump-ng) exist only in the browser demo. On Windows
 * there is no Monitor Mode / raw frame capture in this backend, so the native
 * build never returns fake stations.
 */
export async function getStations(): Promise<StationInfo[]> {
  if (IS_TAURI) return [];
  return (await demo()).mockGetStations();
}

/**
 * PHY / MAC layer counters. The Windows backend does not expose per-standard
 * frame counters (802.11a/b/g/n/ac/ax/be), so the native build honestly
 * reports "unavailable" (null) and the UI shows an explanatory empty state
 * instead of made-up numbers. Only the browser demo generates live counters.
 */
export async function getStatistics(): Promise<StatisticsSnapshot | null> {
  if (IS_TAURI) return null;
  return (await demo()).mockGetStatistics();
}

/** Result of `update_databases`: sizes of the refreshed built-in databases. */
export interface DatabaseUpdateResult {
  ouiEntries: number;
  regdbCountries: number;
  regdbRules: number;
  updatedAtMs: number;
}

/** Sentinel error thrown by `updateDatabases` in the browser demo. */
export const DATABASE_UPDATE_UNAVAILABLE = 'DATABASE_UPDATE_UNAVAILABLE';

/**
 * Downloads fresh IEEE OUI and wireless-regdb files over HTTPS, validates
 * them and hot-swaps the in-memory databases. Desktop (Tauri) builds only:
 * the browser demo has no backend to persist the cache in.
 */
export async function updateDatabases(): Promise<DatabaseUpdateResult> {
  if (IS_TAURI) return invoke<DatabaseUpdateResult>('update_databases');
  throw new Error(DATABASE_UPDATE_UNAVAILABLE);
}

/**
 * Allowed 2.4 / 5 / 6 GHz channels for a regulatory domain from the embedded
 * wireless-regdb (`"ALL"` = every standard channel, unknown code = world "00").
 * Answers are cached per code: the database is immutable for the app lifetime.
 */
const countryPlanCache = new Map<string, Promise<CountryChannels>>();

export async function getCountryChannels(countryCode: string): Promise<CountryChannels> {
  const key = countryCode.trim().toUpperCase() || 'ALL';
  const cached = countryPlanCache.get(key);
  if (cached) return cached;
  const pending = IS_TAURI
    ? invoke<CountryChannels>('get_country_channels', { countryCode: key })
    : (await demo()).mockGetCountryChannels(key);
  countryPlanCache.set(key, pending);
  pending.catch(() => {
    // Let the next call retry after a transient IPC failure.
    if (countryPlanCache.get(key) === pending) countryPlanCache.delete(key);
  });
  return pending;
}
