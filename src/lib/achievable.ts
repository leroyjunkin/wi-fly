import type { NetworkInfo, Settings } from '../types';
import { clamp } from './format';

/* ------------------------------------------------------------------ */
/* Achievable rate estimate (SNR based)                                */
/* ------------------------------------------------------------------ */

const MCS_SNR_DB = [2, 5, 9, 13, 17, 21, 25, 29, 33, 37, 41, 45, 49, 53];
/** Relative throughput of each MCS index compared to MCS 11 (1024-QAM 5/6). */
const MCS_FACTORS = [0.06, 0.12, 0.18, 0.25, 0.33, 0.42, 0.5, 0.58, 0.67, 0.75, 0.84, 0.92, 1.0, 1.08];

export interface AchievableRate {
  mbps: number;
  mcs: number;
  streams: number;
  snr: number;
}

export type AchievableSettings = Pick<
  Settings,
  'noiseLevelDbm' | 'achievableMode' | 'rxStreams' | 'txStreams'
>;

export const DEFAULT_ACHIEVABLE_SETTINGS: AchievableSettings = {
  noiseLevelDbm: -85,
  achievableMode: 'ap',
  rxStreams: 2,
  txStreams: 2,
};

export function achievableRateMbps(
  net: NetworkInfo,
  settings: AchievableSettings = DEFAULT_ACHIEVABLE_SETTINGS,
): AchievableRate {
  const snr = net.rssi - settings.noiseLevelDbm;
  if (!(net.maxRateMbps > 0)) return { mbps: 0, mcs: -1, streams: 0, snr };
  if (net.generationRank < 4) {
    const legacy = net.maxRateMbps * clamp((snr + 2) / 45, 0.08, 1);
    return { mbps: legacy, mcs: -1, streams: 1, snr };
  }
  let mcs = -1;
  for (let i = 0; i < MCS_SNR_DB.length; i += 1) {
    if (snr >= MCS_SNR_DB[i]) mcs = i;
  }
  if (mcs < 0) return { mbps: 0, mcs, streams: 0, snr };
  const apStreams = Math.max(1, Math.round(net.maxStreams || 1));
  const streams =
    settings.achievableMode === 'client'
      ? Math.max(1, Math.min(apStreams, settings.rxStreams, settings.txStreams))
      : apStreams;
  const factor = MCS_FACTORS[Math.min(mcs, MCS_FACTORS.length - 1)];
  const mbps = Math.min(net.maxRateMbps, net.maxRateMbps * factor * (streams / apStreams));
  return { mbps, mcs, streams, snr };
}
