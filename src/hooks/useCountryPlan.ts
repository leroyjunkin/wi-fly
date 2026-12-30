import { useEffect, useMemo, useState } from 'react';
import { getCountryChannels } from '../lib/api';
import type { CountryChannels, NetworkInfo } from '../types';

/**
 * Detects the regulatory domain advertised in the air: the Country IE code
 * (`NetworkInfo.country`) seen on the largest number of APs. Online networks
 * weigh more than offline leftovers. Returns `null` when no AP carries a
 * valid two-letter Country IE.
 */
export function detectCountryFromAir(networks: readonly NetworkInfo[]): string | null {
  const counts = new Map<string, number>();
  for (const net of networks) {
    const code = (net.country ?? '').trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(code)) continue;
    const weight = net.offline ? 1 : 3;
    counts.set(code, (counts.get(code) ?? 0) + weight);
  }
  let best: string | null = null;
  let bestWeight = 0;
  for (const [code, weight] of counts) {
    if (weight > bestWeight || (weight === bestWeight && best !== null && code < best)) {
      best = code;
      bestWeight = weight;
    }
  }
  return best;
}

/** Request code for the current setting: auto → Country IE or world "00". */
export function resolveCountryRequest(setting: string, detected: string | null): string {
  if (setting === 'auto') return detected ?? '00';
  const upper = setting.trim().toUpperCase();
  return upper || 'ALL';
}

/**
 * Channel plan for the selected country setting.
 * Keeps the previous plan while the next one loads, so the graphs do not
 * flash back to default axes when the selection changes.
 */
export function useCountryChannels(
  countrySetting: string,
  detectedCountry: string | null,
): { plan: CountryChannels | null; requestCode: string } {
  const requestCode = useMemo(
    () => resolveCountryRequest(countrySetting, detectedCountry),
    [countrySetting, detectedCountry],
  );
  const [loaded, setLoaded] = useState<{ code: string; plan: CountryChannels } | null>(null);

  useEffect(() => {
    let alive = true;
    getCountryChannels(requestCode)
      .then((plan) => {
        if (alive) setLoaded({ code: requestCode, plan });
      })
      .catch(() => {
        /* keep the previous plan; the graph falls back to its default axis */
      });
    return () => {
      alive = false;
    };
  }, [requestCode]);

  return { plan: loaded?.plan ?? null, requestCode };
}

/** All country codes available in the embedded wireless-regdb (for selectors). */
export function useCountryCodes(): string[] {
  const [codes, setCodes] = useState<string[]>([]);
  useEffect(() => {
    let alive = true;
    getCountryChannels('ALL')
      .then((plan) => {
        if (alive) setCodes(plan.countries);
      })
      .catch(() => {
        /* selector simply keeps the Auto / All options */
      });
    return () => {
      alive = false;
    };
  }, []);
  return codes;
}
