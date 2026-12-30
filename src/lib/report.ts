import { isTauri } from '@tauri-apps/api/core';
import { open, save, type DialogFilter } from '@tauri-apps/plugin-dialog';
import { readTextFile, writeTextFile } from '@tauri-apps/plugin-fs';
import type { DetailState, IeTreeNode, NetworkInfo } from '../types';
import {
  bandLabel,
  displaySsid,
  downloadText,
  formatDateTime,
  formatRate,
  qualityWord,
  segmentsText,
  securityShort,
  widthLabel,
} from './format';
import { localizeBackendValue, t } from './i18n';

function csvCell(value: unknown): string {
  const text = value == null ? '' : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Builds a CSV export of the table rows currently displayed to the user. */
export function buildCsv(networks: NetworkInfo[]): string {
  const header = [
    t('report.csv.ssid'),
    t('report.csv.bssid'),
    t('report.csv.vendor'),
    t('report.csv.rssi'),
    t('report.csv.quality'),
    t('report.csv.band'),
    t('report.csv.channel'),
    t('report.csv.frequency'),
    t('report.csv.centerFrequency'),
    t('report.csv.width'),
    t('report.csv.segments'),
    t('report.csv.standard'),
    t('report.csv.generation'),
    t('report.csv.phy'),
    t('report.csv.security'),
    t('report.csv.pmf'),
    t('report.csv.enterprise'),
    t('report.csv.akmSuites'),
    t('report.csv.cipherSuites'),
    t('report.csv.maxRate'),
    t('report.csv.rates'),
    t('report.csv.beaconInterval'),
    t('report.csv.clients'),
    t('report.csv.channelUtilization'),
    t('report.csv.availableCapacity'),
    t('report.csv.country'),
    t('report.csv.inRegDomain'),
    t('report.csv.bssType'),
    t('report.csv.features'),
    t('report.csv.firstSeen'),
    t('report.csv.lastSeen'),
    t('report.csv.seenCount'),
    t('report.csv.ieCount'),
  ];
  const lines = [header.map(csvCell).join(',')];
  for (const net of networks) {
    lines.push(
      [
        net.hidden ? '' : net.ssid,
        net.bssid,
        net.vendor ?? '',
        net.rssi,
        net.quality,
        net.band,
        net.channel,
        net.frequencyMhz,
        net.centerFrequencyMhz,
        net.widthMhz,
        segmentsText(net),
        net.standard,
        net.generation,
        net.phyType,
        net.security,
        localizeBackendValue(net.pmf),
        net.enterprise ? t('common.yes') : t('common.no'),
        net.akmSuites.join(' + '),
        net.cipherSuites.join(' + '),
        net.maxRateMbps,
        net.ratesMbps.join(' '),
        net.beaconIntervalMs,
        net.stationCount ?? '',
        net.channelUtilization ?? '',
        net.availableCapacity ?? '',
        net.country ?? '',
        net.inRegDomain ? t('common.yes') : t('common.no'),
        localizeBackendValue(net.bssType),
        net.features.join('; '),
        net.firstSeenAt ? formatDateTime(net.firstSeenAt) : '',
        net.lastSeenAt ? formatDateTime(net.lastSeenAt) : '',
        net.seenCount ?? '',
        net.ies.length,
      ]
        .map(csvCell)
        .join(','),
    );
  }
  // UTF-8 BOM keeps Cyrillic SSIDs readable in Excel.
  return `\ufeff${lines.join('\r\n')}\r\n`;
}

/**
 * Serialises the decoded Information Elements tree as tab-indented text
 * (the same layout Wireshark uses for "Copy → as Text").
 */
export function formatIeTree(tree: IeTreeNode[]): string {
  const out: string[] = [];
  const walk = (nodes: IeTreeNode[], depth: number) => {
    for (const node of nodes) {
      out.push(`${'\t'.repeat(depth)}${node.label}`);
      if (node.hex) out.push(`${'\t'.repeat(depth + 1)}${node.hex}`);
      if (node.children.length) walk(node.children, depth + 1);
    }
  };
  walk(tree, 0);
  return out.join('\n');
}

/** Human-readable report of the fixed detail snapshot (for the clipboard). */
export function buildNetworkReport(detail: DetailState, connected: boolean): string {
  const net = detail.snapshot;
  const lines: string[] = [];
  const row = (label: string, value: unknown) => {
    lines.push(`${label.padEnd(22, ' ')}: ${value === '' || value == null ? '—' : String(value)}`);
  };
  const hist = detail.history.length
    ? detail.history.map((h) => h.rssi)
    : [net.rssi];

  lines.push(t('report.network.title'));
  lines.push('='.repeat(42));
  row(t('report.network.ssid'), displaySsid(net));
  row(t('report.network.bssid'), net.bssid);
  row(t('report.network.vendor'), net.vendor);
  row(
    t('report.network.state'),
    connected ? t('report.network.stateConnected') : t('report.network.stateDisconnected'),
  );
  row(t('report.network.snapshot'), formatDateTime(detail.capturedAt));
  row(
    t('report.network.updatedManually'),
    detail.updated ? t('common.yes') : t('common.no'),
  );
  lines.push('');
  lines.push(t('report.network.signalSection'));
  row(
    t('report.network.rssi'),
    `${t('format.rssi', { rssi: net.rssi })} (${qualityWord(net.quality)})`,
  );
  row(t('report.network.quality'), t('format.percent', { value: net.quality }));
  row(
    t('report.network.rssiHistory'),
    t('report.network.rssiHistoryValue', {
      min: Math.min(...hist),
      max: Math.max(...hist),
      avg: Math.round(hist.reduce((a, b) => a + b, 0) / hist.length),
    }),
  );
  row(t('report.network.historySamples'), detail.history.length);
  row(
    t('report.network.channelBand'),
    `${net.channel} · ${bandLabel(net.band)}`,
  );
  row(t('report.network.frequency'), t('report.network.frequencyValue', { mhz: net.frequencyMhz }));
  row(
    t('report.network.centerFrequency'),
    t('report.network.frequencyValue', { mhz: net.centerFrequencyMhz }),
  );
  row(t('report.network.width'), `${widthLabel(net.width)} (${segmentsText(net)})`);
  row(
    t('report.network.channelLoad'),
    net.channelUtilization != null
      ? t('format.percent', { value: net.channelUtilization })
      : '—',
  );
  row(t('report.network.clients'), net.stationCount ?? '—');
  row(t('report.network.availableCapacity'), net.availableCapacity ?? '—');
  lines.push('');
  lines.push(t('report.network.radioSection'));
  row(
    t('report.network.standard'),
    `${net.generation} (${net.standard}, ${net.phyType})`,
  );
  row(t('report.network.bssType'), localizeBackendValue(net.bssType));
  row(
    t('report.network.country'),
    net.country
      ? `${net.country}${net.inRegDomain ? ` · ${t('report.network.inRegDomain')}` : ''}`
      : '—',
  );
  row(
    t('report.network.beaconInterval'),
    t('report.network.beaconValue', {
      tu: net.beaconIntervalTu,
      ms: net.beaconIntervalMs,
    }),
  );
  row(t('report.network.maxRate'), formatRate(net.maxRateMbps));
  row(
    t('report.network.phyRates'),
    net.ratesMbps.length
      ? t('format.rateMbps', { value: net.ratesMbps.join(', ') })
      : '—',
  );
  lines.push('');
  lines.push(t('report.network.securitySection'));
  row(
    t('report.network.security'),
    `${net.security} — ${localizeBackendValue(net.securityLabel)}`,
  );
  row(t('report.network.pmf'), localizeBackendValue(net.pmf));
  row(
    t('report.network.enterprise'),
    net.enterprise ? t('common.yes') : t('common.no'),
  );
  row(t('report.network.akm'), net.akmSuites.join(', ') || '—');
  row(t('report.network.ciphers'), net.cipherSuites.join(', ') || '—');
  lines.push('');
  lines.push(t('report.network.capabilitiesSection'));
  row(t('report.network.features'), net.features.join(', ') || '—');
  row(t('report.network.capabilities'), net.capabilityFlags.join(', ') || '—');
  if (net.firstSeenAt) {
    row(t('report.network.firstSeen'), formatDateTime(net.firstSeenAt));
  }
  if (net.lastSeenAt) {
    row(t('report.network.lastSeen'), formatDateTime(net.lastSeenAt));
  }
  if (net.seenCount != null) {
    row(t('report.network.scansWith'), net.seenCount);
  }
  lines.push('');
  const ieCount = net.ieCount ?? net.ies.length;
  lines.push(
    t('report.network.ieSection', {
      count: ieCount,
      bytes: net.ieTotalBytes ?? 0,
    }),
  );
  if (net.ieTree && net.ieTree.length > 0) {
    lines.push(formatIeTree(net.ieTree));
  } else if (net.ies.length === 0) {
    lines.push(t('report.network.noData'));
  } else {
    net.ies.forEach((ie, i) => {
      const id = ie.id === 255 && ie.extId != null ? `255/${ie.extId}` : String(ie.id);
      lines.push(
        t('report.network.ieLine', {
          index: String(i + 1).padStart(2, ' '),
          id,
          name: ie.name,
          length: ie.length,
        }),
      );
      lines.push(`    ${ie.hex}`);
    });
  }
  lines.push('');
  lines.push(t('report.network.neighborsSection'));
  if (detail.neighbors.length === 0) {
    lines.push(t('report.network.noNeighbors'));
  } else {
    for (const n of detail.neighbors) {
      lines.push(
        `  ${displaySsid(n)} · ${t('format.rssi', { rssi: n.rssi })} · ${widthLabel(n.width)} · ${n.bssid} · ${securityShort(n.securityCategory)}`,
      );
    }
  }
  return lines.join('\r\n');
}

/* -------------------------- Snapshot / CSV files ------------------------- */

function snapshotFilter(): DialogFilter {
  return { name: t('report.filters.snapshot'), extensions: ['json'] };
}

function csvFilter(): DialogFilter {
  return { name: t('report.filters.csv'), extensions: ['csv'] };
}

export interface SavedTextFile {
  /** Base file name (without the folder). */
  name: string;
  /** Absolute path inside Tauri; the download name in a regular browser. */
  path: string;
}

function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

function pickTextFileInBrowser(
  accept: string,
): Promise<{ name: string; text: string } | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.style.display = 'none';
    const dispose = () => input.remove();
    input.addEventListener(
      'change',
      () => {
        const file = input.files?.[0];
        dispose();
        if (!file) {
          resolve(null);
          return;
        }
        file.text().then(
          (text) => resolve({ name: file.name, text }),
          (error) => reject(error),
        );
      },
      { once: true },
    );
    input.addEventListener(
      'cancel',
      () => {
        dispose();
        resolve(null);
      },
      { once: true },
    );
    document.body.appendChild(input);
    input.click();
  });
}

/**
 * Saves a text file to a location picked by the user.
 *
 * In Tauri the native "Save As" dialog (`save`) chooses any folder; the dialog
 * plugin adds that path to the runtime fs scope, so `writeTextFile` can write
 * there. In a regular browser the file is downloaded as before.
 *
 * Returns the saved file (base name + full path) or `null` when cancelled.
 */
export async function saveTextFile(
  defaultName: string,
  text: string,
  mime: string,
  kind: 'snapshot' | 'csv',
): Promise<SavedTextFile | null> {
  if (!isTauri()) {
    downloadText(defaultName, text, mime);
    return { name: defaultName, path: defaultName };
  }
  const path = await save({
    title: kind === 'csv' ? t('report.dialogs.saveCsvTitle') : t('report.dialogs.saveSnapshotTitle'),
    defaultPath: defaultName,
    filters: kind === 'csv' ? [csvFilter()] : [snapshotFilter()],
  });
  if (!path) return null;
  await writeTextFile(path, text);
  return { name: baseName(path), path };
}

/**
 * Opens a snapshot JSON from any folder via the native "Open" dialog (`open`)
 * and reads it with the fs plugin. In a regular browser falls back to a file
 * picker input. Returns `null` when the dialog is cancelled.
 */
export async function openSnapshotTextFile(): Promise<{
  name: string;
  path: string;
  text: string;
} | null> {
  if (!isTauri()) {
    const picked = await pickTextFileInBrowser('.json,application/json');
    return picked ? { ...picked, path: picked.name } : null;
  }
  const selected: string | string[] | null = await open({
    title: t('report.dialogs.openSnapshotTitle'),
    multiple: false,
    directory: false,
    filters: [snapshotFilter()],
  });
  const path = Array.isArray(selected) ? selected[0] : selected;
  if (!path) return null;
  const text = await readTextFile(path);
  return { name: baseName(path), path, text };
}
