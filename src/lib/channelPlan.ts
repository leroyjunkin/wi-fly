import type { CountryChannel, GraphBand, NetworkInfo } from '../types';

/** Order of the three independent channel graphs. */
export const GRAPH_BANDS: readonly GraphBand[] = ['24', '5', '6'];

/** `NetworkInfo.band` value (and `CountryChannels.bands` key) for each graph. */
export const BAND_VALUE: Record<GraphBand, '2.4' | '5' | '6'> = {
  '24': '2.4',
  '5': '5',
  '6': '6',
};

/** Legend dot colour of each graph (matches the band palette). */
export const BAND_DOT: Record<GraphBand, string> = {
  '24': 'var(--c-cyan)',
  '5': 'var(--c-violet)',
  '6': 'var(--c-green)',
};

/** Frequency windows (MHz) used when a snapshot carries an unknown band label. */
const BAND_WINDOW: Record<GraphBand, [number, number]> = {
  '24': [2380, 2505],
  '5': [4400, 5924.5],
  '6': [5924.5, 7200],
};

/** Axis used while the country plan is loading or when a band has no channels at all. */
const FALLBACK_DOMAIN: Record<GraphBand, [number, number]> = {
  '24': [2394, 2502],
  '5': [5140, 5905],
  '6': [5917, 7133],
};

/** Half of the narrowest (20 MHz) 802.11 channel. */
const HALF_20MHZ = 10;
/** Free space kept around the outermost occupied channel edges. */
const AXIS_PAD_MHZ = 8;

/** Does a network belong to the 2.4 / 5 / 6 GHz graph? */
export function networkInBand(net: NetworkInfo, band: GraphBand): boolean {
  const value = BAND_VALUE[band];
  if (net.band === value) return true;
  // Known band label of another band is authoritative.
  if (net.band === '2.4' || net.band === '5' || net.band === '6') return false;
  // Unknown/legacy label (e.g. imported snapshot): fall back to frequencies.
  const [lo, hi] = BAND_WINDOW[band];
  if (net.segments.length > 0) {
    return net.segments.some((seg) => seg.centerMhz >= lo && seg.centerMhz <= hi);
  }
  return net.frequencyMhz >= lo && net.frequencyMhz <= hi;
}

export interface AxisChannel {
  channel: number;
  frequencyMhz: number;
  /** False for a channel that is not in the country plan but is seen in the air. */
  inPlan: boolean;
}

export interface BandAxis {
  fLo: number;
  fHi: number;
  /** Channel ticks sorted by frequency. */
  channels: AxisChannel[];
}

/**
 * Builds the X axis of one band graph.
 *
 * The axis starts from the channels allowed by the selected country's
 * wireless-regdb plan (2.4 / 5 / 6 GHz). Every channel actually observed in
 * the air is merged in, and the frequency domain always covers the full
 * occupied bandwidth of those channels and of all visible segments — so a
 * network on a non-standard channel extends the scale instead of being clipped.
 */
export function buildBandAxis(
  band: GraphBand,
  planChannels: readonly CountryChannel[] | undefined,
  networks: readonly NetworkInfo[],
): BandAxis {
  let lo = Infinity;
  let hi = -Infinity;
  const byChannel = new Map<number, AxisChannel>();

  const include = (channel: number, frequencyMhz: number, inPlan: boolean) => {
    if (!Number.isFinite(frequencyMhz) || frequencyMhz <= 0) return;
    lo = Math.min(lo, frequencyMhz - HALF_20MHZ);
    hi = Math.max(hi, frequencyMhz + HALF_20MHZ);
    if (!byChannel.has(channel)) {
      byChannel.set(channel, { channel, frequencyMhz, inPlan });
    }
  };

  for (const entry of planChannels ?? []) {
    include(entry.channel, entry.frequencyMhz, true);
  }

  for (const net of networks) {
    if (net.offline || !networkInBand(net, band)) continue;
    for (const seg of net.segments) {
      const half = Math.max(HALF_20MHZ, seg.widthMhz / 2);
      lo = Math.min(lo, seg.centerMhz - half);
      hi = Math.max(hi, seg.centerMhz + half);
    }
    if (net.channel > 0) {
      const frequency = net.frequencyMhz > 0 ? net.frequencyMhz : net.centerFrequencyMhz;
      include(net.channel, frequency, false);
    }
  }

  if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
    lo = FALLBACK_DOMAIN[band][0];
    hi = FALLBACK_DOMAIN[band][1];
  } else {
    lo -= AXIS_PAD_MHZ;
    hi += AXIS_PAD_MHZ;
  }

  const channels = [...byChannel.values()].sort(
    (a, b) => a.frequencyMhz - b.frequencyMhz || a.channel - b.channel,
  );
  return { fLo: lo, fHi: hi, channels };
}
