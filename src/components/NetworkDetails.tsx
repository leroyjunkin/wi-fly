import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import {
  Check,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Copy,
  History,
} from 'lucide-react';
import type { IeInfo, IeTreeNode, NetworkInfo, Settings } from '../types';
import { DEFAULT_SETTINGS } from '../hooks/useSettings';
import {
  bandLabel,
  copyText,
  cx,
  displaySsid,
  formatBssType,
  formatRate,
  qualityColor,
  qualityHex,
  segmentsText,
} from '../lib/format';
import { formatIeTree } from '../lib/report';
import { TimeSeriesCanvas, type ChartTheme, type TimeSeries } from './charts-canvas';
import { useI18n } from '../hooks/useI18n';
import { t } from '../lib/i18n';
import { achievableRateMbps, type AchievableRate } from '../lib/achievable';

export { achievableRateMbps };
export type { AchievableRate };

/* ------------------------------------------------------------------ */
/* Comment (local, persisted per BSSID)                                */
/* ------------------------------------------------------------------ */

function commentKey(bssid: string): string {
  return `wifly.comment.${bssid.toLowerCase()}`;
}

function loadComment(bssid: string): string {
  try {
    return localStorage.getItem(commentKey(bssid)) ?? '';
  } catch {
    return '';
  }
}

function saveComment(bssid: string, value: string): void {
  try {
    const key = commentKey(bssid);
    const text = value.trim();
    if (text) localStorage.setItem(key, text);
    else localStorage.removeItem(key);
  } catch {
    /* storage unavailable — the comment stays for this session only */
  }
  try {
    window.dispatchEvent(new Event('wifly:comment-change'));
  } catch {
    /* ignore */
  }
}

function NetworkComment({ bssid }: { bssid: string }) {
  const { t } = useI18n();
  const [value, setValue] = useState(() => loadComment(bssid));
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    setValue(loadComment(bssid));
    setSaved(false);
  }, [bssid]);

  const commit = () => {
    const text = value.trim();
    if (text === loadComment(bssid)) return;
    saveComment(bssid, text);
    setValue(text);
    setSaved(true);
    window.setTimeout(() => setSaved(false), 1500);
  };

  return (
    <span className="nd-comment">
      <input
        type="text"
        className="nd-comment-input"
        value={value}
        maxLength={180}
        placeholder={t('details.comment.placeholder')}
        aria-label={t('details.comment.aria')}
        title={t('details.comment.title')}
        onChange={(event) => {
          setValue(event.target.value);
          setSaved(false);
        }}
        onBlur={commit}
        onKeyDown={(event: ReactKeyboardEvent<HTMLInputElement>) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            event.currentTarget.blur();
          } else if (event.key === 'Escape') {
            event.stopPropagation();
            setValue(loadComment(bssid));
            event.currentTarget.blur();
          }
        }}
      />
      {saved && (
        <span className="nd-comment-saved" title={t('details.comment.saved')}>
          <Check size={11} />
        </span>
      )}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* LizardSystems-style Network details panel                           */
/* ------------------------------------------------------------------ */

function Field({
  label,
  value,
  mono,
  title,
  accent,
}: {
  label: string;
  value: ReactNode;
  mono?: boolean;
  title?: string;
  accent?: string;
}) {
  return (
    <div className="nd-field" title={title}>
      <dt>{label}</dt>
      <dd className={cx(mono && 'mono')} style={accent ? { color: accent } : undefined}>
        {value === '' || value == null ? '—' : value}
      </dd>
    </div>
  );
}

export interface NetworkDetailsProps {
  net: NetworkInfo;
  /** Live RSSI/quality samples for the timeline (newest last). */
  history?: Array<{ t: number; rssi: number; quality: number }>;
  settings?: Settings;
  theme?: ChartTheme;
}

type Metric = 'strength' | 'quality';

export function NetworkDetails({
  net,
  history = [],
  settings = DEFAULT_SETTINGS,
  theme = 'dark',
}: NetworkDetailsProps) {
  const { t } = useI18n();
  const [metric, setMetric] = useState<Metric>('strength');

  const markerColor = qualityHex(net.quality);
  const vendorText = net.isLaa ? t('table.laa') : net.vendor ?? t('table.vendorUnknown');

  const rates = net.ratesMbps ?? [];
  const minRate = rates.length ? Math.min(...rates) : null;
  const achievable = useMemo(() => achievableRateMbps(net, settings), [net, settings]);
  const streamsLabel = `${Math.max(1, net.maxStreams || 1)}x${Math.max(1, net.maxStreams || 1)}`;

  const windowMs = Math.max(1, settings.chartWindowMin ?? 3) * 60_000;
  const windowed = useMemo(() => {
    if (history.length === 0) return [];
    const lastT = history[history.length - 1].t;
    return history.filter((p) => p.t >= lastT - windowMs);
  }, [history, windowMs]);

  const values = windowed.map((p) => (metric === 'strength' ? p.rssi : p.quality));
  const stats = useMemo(() => {
    if (values.length === 0) return { min: null as number | null, max: null as number | null, avg: null as number | null };
    let min = Infinity;
    let max = -Infinity;
    let sum = 0;
    for (const v of values) {
      if (v < min) min = v;
      if (v > max) max = v;
      sum += v;
    }
    return {
      min,
      max,
      avg: metric === 'strength' ? Math.round((sum / values.length) * 10) / 10 : Math.round(sum / values.length),
    };
  }, [values, metric]);

  const chartColor = qualityHex(net.quality);
  const seriesName =
    metric === 'strength' ? t('details.timeline.seriesStrength') : t('details.timeline.seriesQuality');
  const series = useMemo<TimeSeries[]>(
    () => [
      {
        id: metric,
        name: seriesName,
        color: chartColor,
        points: windowed.map((p) => ({ t: p.t, v: metric === 'strength' ? p.rssi : p.quality })),
      },
    ],
    [metric, seriesName, chartColor, windowed],
  );

  const supportedRates: string[] = [];
  if (rates.length) {
    supportedRates.push(t('details.supported.rates', { rates: rates.join(', ') }));
  }
  if (net.generationRank >= 4) {
    const n = Math.max(1, net.maxStreams || 1);
    supportedRates.push(
      t('details.supported.mcs', {
        max: Math.min(13, 11 + (net.generationRank >= 7 ? 2 : 0)),
        count: n,
        streams: t('details.supported.streams', { count: n }),
        standard: net.standard,
      }),
    );
  }

  return (
    <div className="nd-liz">
      <div className="nd-liz-main">
        <div className="nd-liz-cols">
          <dl className="nd-col">
            <Field
              label={t('details.fields.marker')}
              value={
                <span className="nd-marker">
                  <i style={{ background: markerColor }} />
                  {net.generation}
                </span>
              }
              title={t('details.titles.marker')}
            />
            <Field
              label={t('details.fields.name')}
              value={displaySsid(net)}
              title={displaySsid(net)}
            />
            <Field label={t('details.fields.bssid')} value={net.bssid} mono />
            <div className="nd-field nd-field-comment">
              <dt>{t('details.fields.comment')}</dt>
              <dd>
                <NetworkComment bssid={net.bssid} />
              </dd>
            </div>
            <Field
              label={t('details.fields.vendor')}
              value={vendorText}
              title={net.isLaa ? t('details.titles.laa') : vendorText}
            />
            <Field
              label={t('details.fields.strength')}
              value={t('format.rssi', { rssi: net.rssi })}
              mono
              accent={qualityColor(net.quality)}
            />
          </dl>

          <dl className="nd-col">
            <Field label={t('details.fields.quality')} value={`${net.quality}%`} mono />
            <Field label={t('details.fields.type')} value={formatBssType(net.bssType)} />
            <Field
              label={t('details.fields.mode')}
              value={`${net.generation} · ${net.standard} · ${net.phyType}`}
              title={`${net.generation} / ${net.standard} / ${net.phyType}`}
            />
            <Field label={t('details.fields.channel')} value={net.channel} mono />
            <Field label={t('details.fields.band')} value={bandLabel(net.band)} />
            <Field
              label={t('details.fields.frequency')}
              value={
                net.centerFrequencyMhz !== net.frequencyMhz
                  ? t('details.titles.frequency', {
                      freq: net.frequencyMhz,
                      center: net.centerFrequencyMhz,
                    })
                  : t('format.mhz', { value: net.frequencyMhz })
              }
              mono
              title={t('details.titles.centerFrequency', {
                center: net.centerFrequencyMhz,
                segments: segmentsText(net),
              })}
            />
            <Field
              label={t('details.fields.beaconInterval')}
              value={
                net.beaconIntervalTu > 0
                  ? t('details.fields.beaconIntervalValue', {
                      tu: net.beaconIntervalTu,
                      ms: (net.beaconIntervalTu * 1.024).toFixed(1),
                    })
                  : null
              }
              mono
            />
            <Field
              label={t('details.fields.width')}
              value={t('format.mhz', { value: net.width })}
              mono
              title={segmentsText(net)}
            />
            <Field
              label={t('details.fields.streams')}
              value={streamsLabel}
              mono
              title={t('details.titles.streams')}
            />
            <Field
              label={t('details.fields.utilization')}
              value={net.channelUtilization != null ? `${net.channelUtilization}%` : null}
              mono
              title={t('details.titles.utilization')}
            />
          </dl>

          <dl className="nd-col">
            <Field
              label={t('details.fields.clients')}
              value={net.stationCount ?? null}
              mono
              title={t('details.titles.clients')}
            />
            <Field label={t('details.fields.security')} value={net.security} />
            <Field
              label={t('details.fields.encryption')}
              value={net.cipherSuites.length ? net.cipherSuites.join(', ') : null}
              title={net.cipherSuites.join(', ')}
            />
            <Field
              label={t('details.fields.auth')}
              value={net.akmSuites.length ? net.akmSuites.join(', ') : null}
              title={t('details.titles.auth', {
                akm: net.akmSuites.join(', '),
                enterprise: net.enterprise ? t('details.titles.enterpriseSuffix') : '',
              })}
            />
            <Field
              label={t('details.fields.wpsSupport')}
              value={
                <span className={cx('nd-wps', net.wpsSupported ? 'is-on' : 'is-off')}>
                  {net.wpsSupported ? t('details.wps.enabled') : t('details.wps.disabled')}
                </span>
              }
              title={t('details.titles.wps')}
            />
            <Field
              label={t('details.fields.wpsVersion')}
              value={net.wpsVersion ? `${net.wpsVersion}` : null}
              mono
            />
            <Field
              label={t('details.fields.deviceName')}
              value={net.deviceName}
              title={net.deviceName ?? undefined}
            />
            <Field
              label={t('details.fields.deviceModelName')}
              value={net.deviceModelName}
              title={net.deviceModelName ?? undefined}
            />
            <Field
              label={t('details.fields.deviceModelNumber')}
              value={net.deviceModelNumber}
              mono
              title={net.deviceModelNumber ?? undefined}
            />
            <Field
              label={t('details.fields.deviceManufacturer')}
              value={net.deviceManufacturer}
              title={net.deviceManufacturer ?? undefined}
            />
            <Field
              label={t('details.fields.country')}
              value={net.country || null}
              mono
            />
          </dl>
        </div>

        <dl className="nd-rates">
          <Field
            label={t('details.fields.achievable')}
            value={
              achievable.mbps > 0
                ? t(achievable.mcs >= 0 ? 'details.achievable.value' : 'details.achievable.valueNoMcs', {
                    rate: formatRate(achievable.mbps),
                    mcs:
                      achievable.mcs >= 0
                        ? t('details.achievable.mcsPrefix', { mcs: achievable.mcs })
                        : '',
                    streams: achievable.streams,
                    snr: Math.round(achievable.snr),
                  })
                : t('details.achievable.belowThreshold', { snr: Math.round(achievable.snr) })
            }
            mono
            accent={achievable.mbps > 0 ? 'var(--c-green)' : undefined}
            title={t('details.titles.achievable', {
              noise: settings.noiseLevelDbm,
              mode: t(
                settings.achievableMode === 'client'
                  ? 'details.achievable.modeClient'
                  : 'details.achievable.modeAp',
              ),
              client:
                settings.achievableMode === 'client'
                  ? t('details.achievable.clientSuffix', {
                      rx: settings.rxStreams,
                      tx: settings.txStreams,
                    })
                  : '',
            })}
          />
          <Field
            label={t('details.fields.minRate')}
            value={minRate != null ? t('details.minRate', { rate: formatRate(minRate) }) : null}
            mono
          />
          <Field
            label={t('details.fields.maxRate')}
            value={net.maxRateMbps > 0 ? formatRate(net.maxRateMbps) : null}
            mono
          />
          <Field
            label={t('details.fields.supportedRates')}
            value={supportedRates.length ? supportedRates.join(' · ') : null}
            mono
            title={supportedRates.join('\n')}
          />
        </dl>
      </div>

      <aside className="nd-timeline" aria-label={t('details.timeline.aria')}>
        <div className="nd-timeline-head">
          <h4>
            <History size={13} />
            {t('details.timeline.title')}
          </h4>
          <div className="nd-metric" role="group" aria-label={t('details.timeline.metricAria')}>
            <button
              type="button"
              className={cx('nd-metric-btn', metric === 'strength' && 'is-active')}
              aria-pressed={metric === 'strength'}
              onClick={() => setMetric('strength')}
            >
              {t('details.timeline.strength')}
            </button>
            <button
              type="button"
              className={cx('nd-metric-btn', metric === 'quality' && 'is-active')}
              aria-pressed={metric === 'quality'}
              onClick={() => setMetric('quality')}
            >
              {t('details.timeline.quality')}
            </button>
          </div>
        </div>
        <div className="nd-timeline-stats mono">
          <span>
            {t('details.timeline.min')}{' '}
            <b>
              {stats.min != null
                ? metric === 'strength'
                  ? t('format.rssi', { rssi: stats.min })
                  : t('format.percent', { value: stats.min })
                : '—'}
            </b>
          </span>
          <span>
            {t('details.timeline.max')}{' '}
            <b>
              {stats.max != null
                ? metric === 'strength'
                  ? t('format.rssi', { rssi: stats.max })
                  : t('format.percent', { value: stats.max })
                : '—'}
            </b>
          </span>
          <span>
            {t('details.timeline.avg')}{' '}
            <b>
              {stats.avg != null
                ? metric === 'strength'
                  ? t('format.rssi', { rssi: stats.avg })
                  : t('format.percent', { value: stats.avg })
                : '—'}
            </b>
          </span>
        </div>
        <div className="nd-timeline-canvas">
          <TimeSeriesCanvas
            series={series}
            theme={theme}
            yDomain={metric === 'quality' ? [0, 100] : undefined}
            yTicks={metric === 'quality' ? [0, 25, 50, 75, 100] : undefined}
            emptyText={t('details.timeline.empty')}
          />
        </div>
        <div className="nd-timeline-foot">
          {t('details.timeline.foot', {
            min: settings.chartWindowMin,
            count: windowed.length,
          })}
        </div>
      </aside>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Advanced details: decoded Information Elements tree                 */
/* ------------------------------------------------------------------ */

function spacedHex(hex: string): string {
  const clean = hex.replace(/[^0-9a-f]/gi, '').toLowerCase();
  const bytes = clean.match(/.{1,2}/g);
  return bytes ? bytes.join(' ') : '';
}

function hexToBytes(hex: string): number[] {
  const clean = hex.replace(/[^0-9a-f]/gi, '');
  const out: number[] = [];
  for (let i = 0; i + 1 < clean.length; i += 2) out.push(parseInt(clean.slice(i, i + 2), 16));
  return out;
}

/** Rebuilds the raw IE buffer from the flat list (for snapshots without `rawBytes`). */
function rawBytesFromIes(ies: IeInfo[]): number[] {
  const out: number[] = [];
  for (const ie of ies) {
    if (!ie || typeof ie.id !== 'number') continue;
    const payload = typeof ie.hex === 'string' ? hexToBytes(ie.hex) : [];
    out.push(ie.id & 0xff, payload.length & 0xff, ...payload);
  }
  return out;
}

const IE_ROOT_PATH = 'root';
const HEX_COLS = 16;
const EMPTY_IE_NODES: IeTreeNode[] = [];

/* ---- IE inspector splitter: persisted tree / hex proportion ---- */
const IE_SPLIT_KEY = 'wifly.ieSplit.v1';
const IE_SPLIT_MIN = 0.25;
const IE_SPLIT_MAX = 0.75;
const IE_SPLIT_DEFAULT = 0.512;
const IE_HANDLE_FALLBACK_PX = 7;
const IE_COL_MIN_PX = 200;

function clampIeSplit(value: number): number {
  return Math.min(IE_SPLIT_MAX, Math.max(IE_SPLIT_MIN, value));
}

function initialIeSplit(): number {
  try {
    const raw = localStorage.getItem(IE_SPLIT_KEY);
    if (raw != null) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed)) return clampIeSplit(parsed);
    }
  } catch {
    /* storage may be unavailable – fall back to the default proportion */
  }
  return IE_SPLIT_DEFAULT;
}

function stripMaskPrefix(label: string): string {
  return label.replace(/^(?:[.01]+\s+-\s+|bits\s+\d+\.\.\d+\s+-\s+)/, '').trim();
}

function slugifyIeSegment(label: string, fallbackIndex: number): string {
  const head = stripMaskPrefix(label).split(/\s+[—–]\s+|:\s*/)[0] ?? '';
  const slug = head
    .toLowerCase()
    .replace(/[^a-z0-9\u0400-\u04ff]+/gi, '-')
    .replace(/^-+|-+$/g, '');
  return slug || `node-${fallbackIndex + 1}`;
}

/**
 * Deterministic path of a node inside the decoded IE tree, for example
 * `root/tag-45/ht-capabilities-info`. Built from tag IDs and semantic field
 * names instead of object references, so it survives background rebuilds of
 * `ieTree` for the same network.
 */
function ieNodePath(
  parentPath: string,
  node: IeTreeNode,
  index: number,
  siblingCounts: Map<string, number>,
): string {
  const label = node.label.trim();
  let base: string;
  if (parentPath === IE_ROOT_PATH) {
    const tag = /\[Tag\s+(\d+)(?:,\s*Ext\s+(\d+))?\]/i.exec(label);
    if (tag) {
      base = tag[2] ? `tag-${tag[1]}-ext-${tag[2]}` : `tag-${tag[1]}`;
    } else {
      const mock = /^Tag:\s*(.+?)\s*\((\d+)\)/i.exec(label);
      base = mock ? `tag-${mock[2]}` : `tag-${slugifyIeSegment(label, index)}`;
    }
  } else {
    base = slugifyIeSegment(label, index);
  }
  const seen = siblingCounts.get(base) ?? 0;
  siblingCounts.set(base, seen + 1);
  const unique = seen === 0 ? base : `${base}-${seen + 1}`;
  return `${parentPath}/${unique}`;
}

function collectBranchPaths(
  nodes: IeTreeNode[],
  parentPath: string,
  out: string[],
): void {
  const siblingCounts = new Map<string, number>();
  nodes.forEach((node, index) => {
    const key = ieNodePath(parentPath, node, index, siblingCounts);
    if (node.children.length === 0) return;
    out.push(key);
    collectBranchPaths(node.children, key, out);
  });
}

/** Indexes every node of the tree by the same stable path the renderer uses. */
function indexIeNodes(
  nodes: IeTreeNode[],
  parentPath: string,
  out: Map<string, IeTreeNode>,
): void {
  const siblingCounts = new Map<string, number>();
  nodes.forEach((node, index) => {
    const key = ieNodePath(parentPath, node, index, siblingCounts);
    out.set(key, node);
    indexIeNodes(node.children, key, out);
  });
}

interface IeNodeMatch {
  path: string;
  node: IeTreeNode;
  depth: number;
}

/**
 * Finds the deepest (leaf-most) node whose `byteRange` contains `byteIndex`
 * (`start <= byteIndex < end`). Paths are produced with the exact same stable
 * path scheme as `IeBranch` / `indexIeNodes`, so the result can be used both
 * for expanding ancestors and for selecting the node in the tree.
 */
function findDeepestNodeByByte(
  nodes: IeTreeNode[],
  byteIndex: number,
  parentPath: string = IE_ROOT_PATH,
  depth = 0,
): IeNodeMatch | null {
  const siblingCounts = new Map<string, number>();
  let best: IeNodeMatch | null = null;
  nodes.forEach((node, index) => {
    const path = ieNodePath(parentPath, node, index, siblingCounts);
    if (node.children.length > 0) {
      const child = findDeepestNodeByByte(node.children, byteIndex, path, depth + 1);
      if (child && (!best || child.depth > best.depth)) best = child;
    }
    const range = nodeByteRange(node);
    if (range && range[0] <= byteIndex && byteIndex < range[1]) {
      if (!best || depth > best.depth) best = { path, node, depth };
    }
  });
  return best;
}

/** Ancestor paths of `path`, from the root down to (but not including) `path`. */
function collectAncestorPaths(path: string): string[] {
  const parts = path.split('/');
  const out: string[] = [];
  for (let i = 1; i < parts.length; i += 1) {
    out.push(parts.slice(0, i).join('/'));
  }
  return out;
}

/** Short one-line summary shown in a collapsed tag header (LizardSystems style). */
function ieNodeSummary(node: IeTreeNode): string {
  const kids = node.children;
  if (kids.length === 0) return '';

  const isRatesNode =
    /\[Tag (?:1|50)\b/.test(node.label) || /supported rates/i.test(node.label);
  const rates: number[] = [];
  let allRates = true;
  for (const kid of kids) {
    const raw = kid.label.trim();
    if (/^(?:Tag Number|Element ID|Extension ID|Length):/i.test(raw)) continue;
    const m = /^Supported Rate:\s*([\d.]+)\s*Mbps/.exec(raw);
    if (m) {
      const value = Number(m[1]);
      if (Number.isFinite(value)) rates.push(value);
    } else {
      allRates = false;
    }
  }
  if ((isRatesNode || allRates) && rates.length > 0) {
    rates.sort((a, b) => a - b);
    return `${rates.map((rate) => String(rate)).join(', ')} Mbps`;
  }

  const parts: string[] = [];
  for (const kid of kids) {
    const raw = kid.label.trim();
    if (!raw || /^(Tag Number|Element ID|Extension ID|Length):/i.test(raw)) continue;
    const text = stripMaskPrefix(raw);
    if (!text) continue;
    parts.push(text);
    if (parts.length >= 2) break;
  }
  let summary = parts.join(' · ');
  if (summary.length > 110) summary = `${summary.slice(0, 109).trimEnd()}…`;
  return summary;
}

interface IeBranchProps {
  nodes: IeTreeNode[];
  path: string;
  expandedPaths: ReadonlySet<string>;
  onToggle: (path: string) => void;
  /** Path of the node currently shown in the hex viewer (hover preview or pinned selection). */
  activePath: string | null;
  /** Path pinned by a click (stays active after the pointer leaves the tree). */
  selectedPath: string | null;
  onSelect: (path: string) => void;
  onHover: (path: string | null) => void;
}

function IeBranch({
  nodes,
  path,
  expandedPaths,
  onToggle,
  activePath,
  selectedPath,
  onSelect,
  onHover,
}: IeBranchProps) {
  const { t } = useI18n();
  const siblingCounts = new Map<string, number>();
  return (
    <ul className="ie-tree" role="group">
      {nodes.map((node, index) => {
        const key = ieNodePath(path, node, index, siblingCounts);
        const hasKids = node.children.length > 0;
        const open = hasKids && expandedPaths.has(key);
        const summary = hasKids && !open ? ieNodeSummary(node) : '';
        const isActive = key === activePath;
        const isSelected = key === selectedPath;
        return (
          <li
            key={key}
            data-path={key}
            role="treeitem"
            aria-expanded={hasKids ? open : undefined}
            aria-selected={isActive}
            className={cx(
              'ie-node',
              hasKids && 'is-branch',
              hasKids && open && 'is-open',
              isActive && 'is-active',
              isSelected && 'is-selected',
            )}
          >
            <div
              className="ie-line"
              onMouseEnter={() => onHover(key)}
              onMouseLeave={() => onHover(null)}
            >
              {hasKids ? (
                <button
                  type="button"
                  className="ie-caret"
                  onClick={() => onToggle(key)}
                  aria-label={open ? t('details.ie.collapseNodeAria') : t('details.ie.expandNodeAria')}
                  title={open ? t('details.ie.collapseNode') : t('details.ie.expandNode')}
                >
                  <ChevronRight size={12} />
                </button>
              ) : (
                <span className="ie-caret-spacer" aria-hidden="true" />
              )}
              <button
                type="button"
                className="ie-label"
                onClick={() => onSelect(key)}
                onDoubleClick={hasKids ? () => onToggle(key) : undefined}
              >
                {node.label}
                {summary && <span className="ie-summary"> — {summary}</span>}
              </button>
            </div>
            {node.hex && (!hasKids || open) && (
              <div className="ie-hexline">{spacedHex(node.hex)}</div>
            )}
            {hasKids && open && (
              <IeBranch
                nodes={node.children}
                path={key}
                expandedPaths={expandedPaths}
                onToggle={onToggle}
                activePath={activePath}
                selectedPath={selectedPath}
                onSelect={onSelect}
                onHover={onHover}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}

/* ------------------------------------------------------------------ */
/* Hex / ASCII viewer with byte-range highlight and bit ruler          */
/* ------------------------------------------------------------------ */

function hexOffset(n: number): string {
  return n.toString(16).toUpperCase().padStart(4, '0');
}

function clampRange(
  range: [number, number] | null | undefined,
  total: number,
): [number, number] | null {
  if (!range) return null;
  const start = Math.max(0, Math.min(total, Math.floor(range[0])));
  const end = Math.max(start, Math.min(total, Math.floor(range[1])));
  return [start, end];
}

function nodeByteRange(node: IeTreeNode | null | undefined): [number, number] | null {
  const r = node?.byteRange;
  if (!Array.isArray(r) || r.length < 2) return null;
  const a = Number(r[0]);
  const b = Number(r[1]);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return [Math.max(0, Math.floor(a)), Math.max(0, Math.floor(b))];
}

function nodeBitRange(node: IeTreeNode | null | undefined): [number, number] | null {
  const r = node?.bitRange;
  if (!Array.isArray(r) || r.length < 2) return null;
  const a = Number(r[0]);
  const b = Number(r[1]);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return [Math.max(0, Math.floor(a)), Math.max(0, Math.floor(b))];
}

/**
 * Compact bit ruler for the active node's byte range. Bits are drawn MSB
 * first inside every byte (bit 7 … bit 0) while the backend's `bitRange` is
 * LSB-first and relative to the first byte of the node.
 */
function BitRuler({
  bytes,
  range,
  bitRange,
}: {
  bytes: number[];
  range: [number, number];
  bitRange: [number, number];
}) {
  const { t } = useI18n();
  const byteCount = range[1] - range[0];
  const totalBits = byteCount * 8;
  if (totalBits <= 0) return null;
  const lo = Math.max(0, Math.min(totalBits - 1, bitRange[0]));
  const hi = Math.max(lo, Math.min(totalBits - 1, bitRange[1]));
  const usedBytes = Math.min(byteCount, Math.floor(hi / 8) + 1);
  const wordBytes = bytes.slice(range[0], range[0] + usedBytes);
  if (wordBytes.length === 0) return null;

  // Value of the highlighted bit span (LSB-first over the word bytes).
  let span = 0n;
  for (let b = hi; b >= lo; b -= 1) {
    const bit = ((wordBytes[b >> 3] ?? 0) >> (b & 7)) & 1;
    span = (span << 1n) | BigInt(bit);
  }
  const width = hi - lo + 1;
  const bitsText = span.toString(2).padStart(width, '0');
  const spanHex = `0x${span.toString(16).toUpperCase()}`;
  const spanDec = span.toString(10);

  // Whole word value (little-endian byte order, as stored in the frame).
  let word = 0n;
  for (let i = wordBytes.length - 1; i >= 0; i -= 1) {
    word = (word << 8n) | BigInt(wordBytes[i] ?? 0);
  }
  const wordHex = `0x${word.toString(16).toUpperCase().padStart(wordBytes.length * 2, '0')}`;
  const wordDec = word.toString(10);
  const spanLabel = lo === hi ? `${lo}` : `${lo}–${hi}`;

  return (
    <div
      className="ie-bitruler"
      role="status"
      aria-label={t('details.ie.bitRulerAria')}
      title={t('details.ie.bitRulerTitle')}
    >
      <span className="ie-bitruler-caption">{t('details.ie.bitRulerCaption')}</span>
      <span className="ie-bitruler-bits" aria-hidden="true">
        {wordBytes.map((byte, byteIdx) => {
          const base = byteIdx * 8;
          const bitCell = (bit: number) => {
            const global = base + bit;
            const on = global >= lo && global <= hi;
            return (
              <span
                key={bit}
                className={cx('ie-bit', on && 'is-hit')}
                title={t('details.ie.bitIndex', { index: global })}
              >
                {(byte >> bit) & 1}
              </span>
            );
          };
          return (
            <span className="ie-bit-word" key={byteIdx}>
              <span className="ie-bit-nibble">{[7, 6, 5, 4].map(bitCell)}</span>
              <span className="ie-bit-nibble">{[3, 2, 1, 0].map(bitCell)}</span>
            </span>
          );
        })}
      </span>
      <span className="ie-bitruler-values">
        <span className="ie-bitruler-span">
          {t('details.ie.bitValue', {
            range: spanLabel,
            bits: bitsText,
            hex: spanHex,
            dec: spanDec,
          })}
        </span>
        <span className="ie-bitruler-word">
          {t('details.ie.wordValue', { hex: wordHex, dec: wordDec })}
        </span>
      </span>
    </div>
  );
}

function HexViewer({
  bytes,
  range,
  bitRange,
  onByteClick,
}: {
  bytes: number[];
  range: [number, number] | null;
  bitRange: [number, number] | null;
  onByteClick?: (byteIndex: number) => void;
}) {
  const { t } = useI18n();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const total = bytes.length;
  const hit = clampRange(range, total);
  const hasHit = hit != null && hit[1] > hit[0];
  const firstHitRow = hasHit && hit ? Math.floor(hit[0] / HEX_COLS) * HEX_COLS : -1;
  const rowCount = Math.ceil(total / HEX_COLS);
  const hitStart = hit ? hit[0] : -1;
  const hitEnd = hit ? hit[1] : -1;

  // Bring the first highlighted row and byte into view inside the dump only.
  // Deliberately never use scrollIntoView here: on narrow (stacked) layouts
  // that would scroll the whole details panel away from the tree on hover.
  useEffect(() => {
    if (firstHitRow < 0) return;
    const container = scrollRef.current;
    if (!container) return;
    const row = container.querySelector<HTMLElement>(`[data-offset="${firstHitRow}"]`);
    if (!row) return;
    const box = container.getBoundingClientRect();
    const rowRect = row.getBoundingClientRect();
    const padY = 3;
    if (rowRect.top < box.top + padY) {
      container.scrollTop -= box.top + padY - rowRect.top;
    } else if (rowRect.bottom > box.bottom - padY) {
      container.scrollTop += rowRect.bottom - box.bottom + padY;
    }
    const hits = row.querySelectorAll<HTMLElement>('.ie-hex-byte.is-hit');
    const first = hits[0];
    const last = hits[hits.length - 1];
    if (first && last) {
      const padX = 5;
      const viewLeft = box.left + padX;
      const viewRight = box.right - padX;
      const firstRect = first.getBoundingClientRect();
      const lastRect = last.getBoundingClientRect();
      const asciiEl = row.querySelector<HTMLElement>('.ie-hex-ascii');
      const asciiRect = asciiEl?.getBoundingClientRect();
      // Prefer showing the highlighted bytes together with their ASCII
      // characters; in very narrow columns fall back to the bytes alone.
      const withAscii =
        asciiRect && asciiRect.width > 0
          ? {
              left: Math.min(firstRect.left, asciiRect.left),
              right: Math.max(lastRect.right, asciiRect.right),
            }
          : null;
      if (withAscii && withAscii.right - withAscii.left <= viewRight - viewLeft) {
        if (withAscii.left < viewLeft) {
          container.scrollLeft -= viewLeft - withAscii.left;
        } else if (withAscii.right > viewRight) {
          container.scrollLeft += withAscii.right - viewRight;
        }
      } else if (firstRect.left < viewLeft) {
        container.scrollLeft -= viewLeft - firstRect.left;
      } else if (lastRect.right > viewRight) {
        container.scrollLeft += lastRect.right - viewRight;
      }
    }
  }, [firstHitRow, hitStart, hitEnd, total]);

  const renderByte = (off: number, j: number) => {
    const idx = off + j;
    const byte = idx < total ? bytes[idx] : undefined;
    const isHit = hasHit && idx >= hitStart && idx < hitEnd;
    const clickable = byte != null && onByteClick != null;
    return (
      <span
        key={j}
        className={cx('ie-hex-byte', byte == null && 'is-pad', isHit && 'is-hit')}
        data-byte-index={byte != null ? idx : undefined}
        onClick={clickable ? () => onByteClick(idx) : undefined}
        style={clickable ? { cursor: 'pointer' } : undefined}
      >
        {byte == null ? '' : byte.toString(16).padStart(2, '0').toUpperCase()}
      </span>
    );
  };

  return (
    <div className="ie-hex-box">
      {total === 0 ? (
        <div className="ie-hex-empty">{t('details.ie.hexEmpty')}</div>
      ) : (
        <>
          <div
            className="ie-hex-scroll"
            ref={scrollRef}
            role="region"
            aria-label={t('details.ie.hexAria')}
            tabIndex={0}
          >
            {Array.from({ length: rowCount }, (_, rowIndex) => {
              const off = rowIndex * HEX_COLS;
              return (
                <div className="ie-hex-row" key={off} data-offset={off}>
                  <span className="ie-hex-off">{hexOffset(off)}</span>
                  <span className="ie-hex-bytes" aria-hidden="true">
                    <span className="ie-hex-half">
                      {Array.from({ length: 8 }, (_, j) => renderByte(off, j))}
                    </span>
                    <span className="ie-hex-half">
                      {Array.from({ length: 8 }, (_, j) => renderByte(off, j + 8))}
                    </span>
                  </span>
                  <span className="ie-hex-ascii" aria-hidden="true">
                    {Array.from({ length: HEX_COLS }, (_, j) => {
                      const idx = off + j;
                      if (idx >= total) return null;
                      const byte = bytes[idx] ?? 0;
                      const isHit = hasHit && idx >= hitStart && idx < hitEnd;
                      const ch =
                        byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : '.';
                      return (
                        <span
                          key={j}
                          className={cx('ie-hex-char', isHit && 'is-hit')}
                          data-byte-index={idx}
                          onClick={onByteClick ? () => onByteClick(idx) : undefined}
                          style={onByteClick ? { cursor: 'pointer' } : undefined}
                        >
                          {ch}
                        </span>
                      );
                    })}
                  </span>
                </div>
              );
            })}
          </div>
          <div className="ie-hex-foot">
            {hit ? (
              hit[1] > hit[0] ? (
                <span className="ie-hex-range">
                  {t('details.ie.hexRange', {
                    from: hexOffset(hit[0]),
                    to: hexOffset(hit[1] - 1),
                    count: hit[1] - hit[0],
                  })}
                </span>
              ) : (
                <span className="ie-hex-range">
                  {t('details.ie.hexRangeEmpty', { at: hexOffset(hit[0]) })}
                </span>
              )
            ) : (
              <span className="ie-hex-hint">{t('details.ie.selectHint')}</span>
            )}
            {hasHit && hit && bitRange && (
              <BitRuler bytes={bytes} range={hit} bitRange={bitRange} />
            )}
          </div>
        </>
      )}
    </div>
  );
}

export interface IeTreeProps {

  tree: IeTreeNode[];
  /** BSSID of the network the tree belongs to; changing it resets expanded nodes. */
  bssid?: string;
  count?: number;
  totalBytes?: number;
  /** Optional raw fallback list when the backend did not send a decoded tree. */
  ies?: IeInfo[];
  /** Raw Information Elements bytes for the hex viewer (falls back to `ies[].hex`). */
  rawBytes?: number[];
}

export function IeTree({ tree, bssid, count, totalBytes, ies, rawBytes }: IeTreeProps) {
  const { t } = useI18n();
  const nodes = tree.length > 0 ? tree : EMPTY_IE_NODES;
  // Expanded branches are stored by stable semantic path, so rebuilding the
  // `ieTree` object for the same network keeps the user's open nodes intact.
  // Compact default: only the root is open, every tag starts collapsed.
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(
    () => new Set([IE_ROOT_PATH]),
  );
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [hoverPath, setHoverPath] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [split, setSplit] = useState<number>(initialIeSplit);
  const [resizing, setResizing] = useState(false);
  const inspectorRef = useRef<HTMLDivElement | null>(null);
  const splitterRef = useRef<HTMLDivElement | null>(null);
  const treeBoxRef = useRef<HTMLDivElement | null>(null);
  const dragPointerRef = useRef<number | null>(null);
  // Path of the node that should be scrolled into view once the tree has
  // re-rendered with its ancestors expanded (triggered by a hex byte click).
  const pendingScrollRef = useRef<string | null>(null);
  const [scrollTick, setScrollTick] = useState(0);

  // Save the tree / hex proportion once the drag settles (and after keyboard
  // resizes), persisting it across sessions like the list / bottom splitter.
  useEffect(() => {
    if (resizing) return;
    const id = window.setTimeout(() => {
      try {
        localStorage.setItem(IE_SPLIT_KEY, split.toFixed(4));
      } catch {
        /* ignore storage errors */
      }
    }, 120);
    return () => window.clearTimeout(id);
  }, [split, resizing]);

  useEffect(() => {
    if (!resizing) return;
    document.body.classList.add('ie-resizing');
    return () => document.body.classList.remove('ie-resizing');
  }, [resizing]);

  /** Clamp a raw tree fraction so neither column drops below IE_COL_MIN_PX. */
  const clampRatio = useCallback((raw: number): number => {
    const el = inspectorRef.current;
    if (!el) return clampIeSplit(raw);
    const rect = el.getBoundingClientRect();
    if (rect.width <= 1) return clampIeSplit(raw);
    const handle =
      splitterRef.current?.getBoundingClientRect().width || IE_HANDLE_FALLBACK_PX;
    const minPx = Math.min(IE_COL_MIN_PX, rect.width * 0.35);
    const min = Math.max(IE_SPLIT_MIN, Math.min(0.45, minPx / rect.width));
    const max = Math.min(
      IE_SPLIT_MAX,
      Math.max(0.55, 1 - (minPx + handle) / rect.width),
    );
    return Math.min(max, Math.max(min, raw));
  }, []);

  const onSplitterPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragPointerRef.current = event.pointerId;
    setResizing(true);
  }, []);

  const onSplitterPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (dragPointerRef.current !== event.pointerId) return;
      const el = inspectorRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 1) return;
      const handle =
        splitterRef.current?.getBoundingClientRect().width || IE_HANDLE_FALLBACK_PX;
      const raw = (event.clientX - rect.left - handle / 2) / rect.width;
      setSplit(clampRatio(raw));
    },
    [clampRatio],
  );

  const endSplitDrag = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragPointerRef.current !== event.pointerId) return;
    dragPointerRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setResizing(false);
  }, []);

  const onSplitterKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      const step = event.shiftKey ? 0.08 : 0.03;
      let next: number | null = null;
      if (event.key === 'ArrowLeft') next = split - step;
      else if (event.key === 'ArrowRight') next = split + step;
      else if (event.key === 'Home') next = IE_SPLIT_MIN;
      else if (event.key === 'End') next = IE_SPLIT_MAX;
      if (next === null) return;
      event.preventDefault();
      setSplit(clampRatio(next));
    },
    [split, clampRatio],
  );

  const resetSplit = useCallback(() => {
    setSplit(clampRatio(IE_SPLIT_DEFAULT));
  }, [clampRatio]);

  // Reset only when switching to another access point (BSSID). Background
  // refreshes of the same network pass a new `tree` object but keep `bssid`.
  useEffect(() => {
    setExpandedPaths(new Set([IE_ROOT_PATH]));
    setSelectedPath(null);
    setHoverPath(null);
  }, [bssid]);

  const nodeIndex = useMemo(() => {
    const map = new Map<string, IeTreeNode>();
    indexIeNodes(nodes, IE_ROOT_PATH, map);
    return map;
  }, [nodes]);

  const rawBuf = useMemo(
    () => (rawBytes && rawBytes.length > 0 ? rawBytes : rawBytesFromIes(ies ?? [])),
    [rawBytes, ies],
  );

  // Reverse lookup: clicking a byte in the hex dump reveals and selects the
  // deepest decoded field whose `byteRange` covers that byte.
  useEffect(() => {
    if (scrollTick === 0) return;
    const path = pendingScrollRef.current;
    if (!path) return;
    pendingScrollRef.current = null;
    const el = treeBoxRef.current?.querySelector<HTMLElement>(`[data-path="${path}"]`);
    if (!el) return;
    el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [scrollTick]);

  const handleByteClick = useCallback(
    (byteIndex: number) => {
      const match = findDeepestNodeByByte(nodes, byteIndex);
      if (!match) return;
      const ancestors = collectAncestorPaths(match.path);
      setExpandedPaths((prev) => {
        if (ancestors.every((p) => prev.has(p))) return prev;
        const next = new Set(prev);
        for (const p of ancestors) next.add(p);
        return next;
      });
      setHoverPath(null);
      setSelectedPath(match.path);
      pendingScrollRef.current = match.path;
      setScrollTick((n) => n + 1);
    },
    [nodes],
  );

  // Hover previews the node under the pointer; a click pins it so it stays
  // active after the pointer leaves the tree.
  const activePath = hoverPath ?? selectedPath;
  const activeNode = activePath ? (nodeIndex.get(activePath) ?? null) : null;
  const activeRange = nodeByteRange(activeNode);
  const activeBits = activeRange ? nodeBitRange(activeNode) : null;

  const rootOpen = expandedPaths.has(IE_ROOT_PATH);
  const totalCount = count ?? (nodes.length || ies?.length || 0);
  const bytes =
    totalBytes ??
    (ies ?? []).reduce((sum, ie) => sum + (typeof ie.length === 'number' ? ie.length : 0) + 2, 0);

  const copyAll = async () => {
    const text = nodes.length > 0 ? formatIeTree(nodes) : fallbackText(ies ?? []);
    const ok = await copyText(text);
    if (!ok) return;
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  const toggle = (path: string) => {
    setExpandedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const collapseAll = () => {
    setExpandedPaths(new Set([IE_ROOT_PATH]));
  };

  const expandAll = () => {
    const keys: string[] = [IE_ROOT_PATH];
    collectBranchPaths(nodes, IE_ROOT_PATH, keys);
    setExpandedPaths(new Set(keys));
  };

  if (nodes.length === 0 && (!ies || ies.length === 0)) {
    return <div className="ie-empty">{t('details.ie.empty')}</div>;
  }

  return (
    <div className="ie-tree-wrap">
      <div
        className="ie-inspector"
        ref={inspectorRef}
        style={{ '--ie-split': `${(split * 100).toFixed(2)}%` } as CSSProperties}
      >
      <div className="ie-tree-head">
        <div className="ie-tree-title">
          <b>{t('details.ie.title', { count: totalCount, bytes })}</b>
        </div>
        <div className="ie-tree-actions">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={expandAll}
            title={t('details.ie.expandAllTitle')}
          >
            <ChevronsUpDown size={13} />
            {t('details.ie.expandAll')}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={collapseAll}
            title={t('details.ie.collapseAllTitle')}
          >
            <ChevronsDownUp size={13} />
            {t('details.ie.collapseAll')}
          </button>
          <button
            type="button"
            className={cx('btn btn-outline btn-sm', copied && 'is-copied')}
            onClick={() => void copyAll()}
            title={t('details.ie.copyTitle')}
          >
            {copied ? <Check size={13} /> : <Copy size={13} />}
            {copied ? t('details.ie.copied') : t('details.ie.copy')}
          </button>
        </div>
      </div>
        <div
          ref={splitterRef}
          className={cx('ie-inspector-splitter', resizing && 'is-dragging')}
          role="separator"
          aria-orientation="vertical"
          aria-label={t('details.ie.splitterAria')}
          aria-valuemin={Math.round(IE_SPLIT_MIN * 100)}
          aria-valuemax={Math.round(IE_SPLIT_MAX * 100)}
          aria-valuenow={Math.round(split * 100)}
          tabIndex={0}
          title={t('details.ie.splitterTitle')}
          onPointerDown={onSplitterPointerDown}
          onPointerMove={onSplitterPointerMove}
          onPointerUp={endSplitDrag}
          onPointerCancel={endSplitDrag}
          onLostPointerCapture={endSplitDrag}
          onDoubleClick={resetSplit}
          onKeyDown={onSplitterKeyDown}
        />
        <div className="ie-inspector-tree">
          {nodes.length > 0 ? (
            <div
              className="ie-tree-box"
              role="tree"
              aria-label={t('details.ie.treeAria')}
              ref={treeBoxRef}
            >
              <ul className="ie-tree" role="group">
                <li
                  role="treeitem"
                  data-path={IE_ROOT_PATH}
                  aria-expanded={rootOpen}
                  className={cx('ie-node', 'is-branch', 'ie-root', rootOpen && 'is-open')}
                >
                  <div className="ie-line">
                    <button
                      type="button"
                      className="ie-caret"
                      onClick={() => toggle(IE_ROOT_PATH)}
                      aria-label={rootOpen ? t('details.ie.collapseNodeAria') : t('details.ie.expandNodeAria')}
                      title={rootOpen ? t('details.ie.collapseNode') : t('details.ie.expandNode')}
                    >
                      <ChevronRight size={12} />
                    </button>
                    <span className="ie-label">
                      {t('details.ie.root')}
                      <span className="ie-count"> ({nodes.length})</span>
                    </span>
                  </div>
                  {rootOpen && (
                    <IeBranch
                      nodes={nodes}
                      path={IE_ROOT_PATH}
                      expandedPaths={expandedPaths}
                      onToggle={toggle}
                      activePath={activePath}
                      selectedPath={selectedPath}
                      onSelect={setSelectedPath}
                      onHover={setHoverPath}
                    />
                  )}
                </li>
              </ul>
            </div>
          ) : (
            <div className="ie-tree-box">
              <NetworkIeList ies={ies ?? []} />
            </div>
          )}
        </div>
        <div className="ie-hex-dock">
          <div className="ie-hex-head">
            <span className="ie-hex-title">{t('details.ie.hexTitle')}</span>
          </div>
          <div className="ie-inspector-hex">
            <HexViewer
              bytes={rawBuf}
              range={activeRange}
              bitRange={activeBits}
              onByteClick={handleByteClick}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

function fallbackText(ies: IeInfo[]): string {
  return ies
    .map((ie) => {
      const id = ie.id === 255 && ie.extId != null ? `255/${ie.extId}` : String(ie.id);
      return `${t('details.ie.copyLine', {
        id,
        name: ie.name,
        length: ie.length,
      })}\n\t${spacedHex(ie.hex)}`;
    })
    .join('\n');
}

/* ------------------------------------------------------------------ */
/* Raw Information Elements (fallback list)                            */
/* ------------------------------------------------------------------ */

export function NetworkIeList({
  ies,
  limit,
}: {
  ies: IeInfo[];
  limit?: number;
}) {
  const { t } = useI18n();
  if (ies.length === 0) {
    return <div className="ie-empty">{t('details.ie.empty')}</div>;
  }
  const shown = limit != null ? ies.slice(0, limit) : ies;
  return (
    <div className="ie-list">
      {shown.map((ie, index) => {
        const idText =
          ie.id === 255 && ie.extId != null
            ? t('details.ie.extId', { ext: ie.extId })
            : String(ie.id);
        return (
          <div className="ie-item" key={`${ie.id}-${ie.extId ?? 'x'}-${index}`}>
            <div className="ie-head">
              <span className="ie-idx mono">{String(index + 1).padStart(2, '0')}</span>
              <span className="ie-name">{ie.name}</span>
              <span className="ie-meta mono">
                {t('details.ie.id', { id: idText, length: ie.length })}
              </span>
            </div>
            <div className="ie-hex mono">{spacedHex(ie.hex) || '—'}</div>
          </div>
        );
      })}
      {limit != null && ies.length > limit && (
        <div className="ie-more mono">{t('details.ie.more', { count: ies.length - limit })}</div>
      )}
    </div>
  );
}
