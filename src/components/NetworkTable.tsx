import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  ArrowDown,
  ArrowUp,
  Copy,
  EyeOff,
  Info,
  MoreVertical,
  Radar,
  RefreshCw,
  SearchX,
  Trash2,
  Wifi,
} from 'lucide-react';
import type { NetworkInfo, RowDensity, Settings, SignalDisplayStyle } from '../types';
import {
  bandLabel,
  clamp,
  cx,
  displaySsid,
  formatDateTime,
  formatRate,
  formatRateShort,
  genHex,
  qualityColor,
  qualityWord,
  securityHex,
  securityShort,
  segmentsText,
  standardShort,
  widthLabel,
} from '../lib/format';
import {
  COLUMN_KEYS,
  COLUMN_MENU_ORDER,
  COLUMN_MIN_WIDTHS,
  COLUMNS_RESET_EVENT,
  DEFAULT_COLUMN_ORDER,
  DEFAULT_COLUMN_WIDTHS,
  defaultHiddenColumns,
  loadColumnOrder,
  loadColumnWidths,
  loadHiddenColumns,
  resetColumnLayout,
  saveColumnOrder,
  saveColumnWidths,
  saveHiddenColumns,
  type ColumnKey,
  type ColumnResetDetail,
  type ColumnWidths,
} from '../lib/columns';
import type { SortKey, SortLevel } from '../lib/select';
import { achievableRateMbps } from '../lib/achievable';
import { EmptyState, SignalBars } from './ui';
import { useI18n } from '../hooks/useI18n';
import { localizeBackendValue, type TranslationKey } from '../lib/i18n';

/* ------------------------------------------------------------------ */
/* Shared props                                                        */
/* ------------------------------------------------------------------ */

export interface NetworkListProps {
  /** Every accumulated network (used to tell "no networks" from "no matches"). */
  networks: NetworkInfo[];
  /** Filtered + sorted rows currently displayed. */
  rows: NetworkInfo[];
  selectedBssid: string | null;
  connectedBssid: string | null;
  hiddenFromGraph: ReadonlySet<string>;
  scanning: boolean;
  rowDensity: RowDensity;
  settings: Settings;
  sort: SortLevel[];
  onSortChange: (sort: SortLevel[]) => void;
  onSelect: (bssid: string) => void;
  onOpenDetails: (net: NetworkInfo) => void;
  onToggleGraph: (bssid: string) => void;
  onToggleAllGraph: (show: boolean) => void;
  onMenu: (x: number, y: number, net: NetworkInfo) => void;
  onResetFilters: () => void;
  onRefresh: () => void;
}

function graphKey(bssid: string): string {
  return bssid.toLowerCase();
}

/**
 * Offline (missing) networks always sink to the bottom of the list, regardless
 * of the active sort. The relative order inside both groups is preserved, so
 * active networks stay sorted by the chosen rules and a pinned connected
 * network remains first among them.
 */
function offlineLast(rows: NetworkInfo[]): NetworkInfo[] {
  const active: NetworkInfo[] = [];
  const offline: NetworkInfo[] = [];
  for (const net of rows) (net.offline ? offline : active).push(net);
  if (offline.length === 0 || active.length === 0) return rows;
  return [...active, ...offline];
}

/** Signal strength indicator next to dBm: 4 bars or a compact progress bar. */
function SignalIndicator({
  quality,
  style,
  fluid = false,
}: {
  quality: number;
  style: SignalDisplayStyle;
  fluid?: boolean;
}) {
  if (style === 'progress') {
    const pct = clamp(quality, 0, 100);
    const label = `${Math.round(pct)}%`;
    return (
      <span
        className="sig-progress"
        role="img"
        aria-label={label}
        title={label}
        style={fluid ? { flex: '1 1 0%', minWidth: 40, width: 'auto' } : undefined}
      >
        <span
          className="sig-progress-fill"
          style={{ width: `${pct}%`, background: qualityColor(quality) }}
        />
      </span>
    );
  }
  return <SignalBars quality={quality} />;
}

function isTouchClick(event: ReactMouseEvent<HTMLElement>): boolean {
  const native = event.nativeEvent as PointerEvent | MouseEvent;
  return 'pointerType' in native && (native as PointerEvent).pointerType === 'touch';
}

function EmptyForList({
  networks,
  scanning,
  onResetFilters,
  onRefresh,
}: Pick<NetworkListProps, 'networks' | 'scanning' | 'onResetFilters' | 'onRefresh'>) {
  const { t } = useI18n();
  if (networks.length === 0) {
    if (scanning) {
      return (
        <EmptyState
          icon={<Radar size={26} />}
          title={t('table.empty.scanningTitle')}
          text={t('table.empty.scanningText')}
        />
      );
    }
    return (
      <EmptyState
        icon={<Radar size={26} />}
        title={t('table.empty.noneTitle')}
        text={t('table.empty.noneText')}
        action={
          <button type="button" className="btn btn-primary btn-sm" onClick={onRefresh}>
            <RefreshCw size={14} />
            {t('table.empty.scanAgain')}
          </button>
        }
      />
    );
  }
  return (
    <EmptyState
      icon={<SearchX size={26} />}
      title={t('table.empty.noMatchTitle')}
      text={t('table.empty.noMatchText')}
      action={
        <button type="button" className="btn btn-outline btn-sm" onClick={onResetFilters}>
          {t('table.empty.resetFilters')}
        </button>
      }
    />
  );
}

/* ------------------------------------------------------------------ */
/* Desktop / tablet table                                              */
/* ------------------------------------------------------------------ */

function GraphAllCheckbox({
  rows,
  hiddenFromGraph,
  onToggleAllGraph,
}: {
  rows: NetworkInfo[];
  hiddenFromGraph: ReadonlySet<string>;
  onToggleAllGraph: (show: boolean) => void;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLInputElement>(null);
  const shown = rows.filter((net) => !hiddenFromGraph.has(graphKey(net.bssid))).length;
  const all = rows.length > 0 && shown === rows.length;
  const some = shown > 0 && shown < rows.length;

  useEffect(() => {
    if (ref.current) ref.current.indeterminate = some;
  }, [some]);

  return (
    <input
      ref={ref}
      type="checkbox"
      className="cbx"
      checked={all}
      disabled={rows.length === 0}
      onChange={() => onToggleAllGraph(!all)}
      aria-label={all ? t('table.hideAllGraphAria') : t('table.showAllGraphAria')}
      title={all ? t('table.hideAllGraphTitle') : t('table.showAllGraphTitle')}
    />
  );
}

interface ColumnMeta {
  /** Short header label. */
  labelKey: TranslationKey;
  /** Full column name shown in the header context menu. */
  menuKey: TranslationKey;
  titleKey?: TranslationKey;
  sortKey: SortKey | null;
}

const COLUMN_META: Record<ColumnKey, ColumnMeta> = {
  graph: {
    labelKey: 'table.columns.graph',
    menuKey: 'table.columns.graph',
    titleKey: 'table.colTitle.graph',
    sortKey: null,
  },
  ssid: {
    labelKey: 'table.columns.ssid',
    menuKey: 'details.fields.name',
    sortKey: 'ssid',
  },
  signal: {
    labelKey: 'table.columns.signal',
    menuKey: 'details.fields.strength',
    sortKey: 'signal',
  },
  quality: {
    labelKey: 'table.columns.quality',
    menuKey: 'details.fields.quality',
    sortKey: 'quality',
  },
  bssid: {
    labelKey: 'table.columns.bssid',
    menuKey: 'details.fields.bssid',
    sortKey: 'bssid',
  },
  vendor: {
    labelKey: 'table.columns.vendor',
    menuKey: 'details.fields.vendor',
    sortKey: 'vendor',
  },
  rate: {
    labelKey: 'table.columns.rate',
    menuKey: 'details.fields.maxRate',
    titleKey: 'table.colTitle.rate',
    sortKey: 'rate',
  },
  std: {
    labelKey: 'table.columns.std',
    menuKey: 'table.columns.stdName',
    titleKey: 'table.colTitle.std',
    sortKey: 'generation',
  },
  sec: {
    labelKey: 'table.columns.sec',
    menuKey: 'details.fields.security',
    sortKey: 'security',
  },
  ch: {
    labelKey: 'table.columns.ch',
    menuKey: 'details.fields.channel',
    titleKey: 'table.colTitle.ch',
    sortKey: 'channel',
  },
  band: {
    labelKey: 'table.columns.band',
    menuKey: 'details.fields.band',
    sortKey: 'band',
  },
  freq: {
    labelKey: 'table.columns.freq',
    menuKey: 'details.fields.frequency',
    titleKey: 'table.colTitle.freq',
    sortKey: 'freq',
  },
  width: {
    labelKey: 'table.columns.width',
    menuKey: 'details.fields.width',
    sortKey: 'width',
  },
  beacons: {
    labelKey: 'table.columns.beacons',
    menuKey: 'table.columns.beacons',
    titleKey: 'table.colTitle.beacons',
    sortKey: 'beacons',
  },
  data: {
    labelKey: 'table.columns.data',
    menuKey: 'details.fields.clients',
    titleKey: 'table.colTitle.data',
    sortKey: 'stations',
  },
  achievable: {
    labelKey: 'details.fields.achievable',
    menuKey: 'details.fields.achievable',
    sortKey: 'achievable',
  },
  type: {
    labelKey: 'details.fields.type',
    menuKey: 'details.fields.type',
    sortKey: 'type',
  },
  mode: {
    labelKey: 'details.fields.mode',
    menuKey: 'details.fields.mode',
    sortKey: 'mode',
  },
  streams: {
    labelKey: 'details.fields.streams',
    menuKey: 'details.fields.streams',
    sortKey: 'streams',
  },
  utilization: {
    labelKey: 'details.fields.utilization',
    menuKey: 'details.fields.utilization',
    sortKey: 'utilization',
  },
  comment: {
    labelKey: 'details.fields.comment',
    menuKey: 'details.fields.comment',
    sortKey: 'comment',
  },
  encryption: {
    labelKey: 'details.fields.encryption',
    menuKey: 'details.fields.encryption',
    sortKey: 'encryption',
  },
  auth: {
    labelKey: 'details.fields.auth',
    menuKey: 'details.fields.auth',
    sortKey: 'auth',
  },
  wpsSupport: {
    labelKey: 'details.fields.wpsSupport',
    menuKey: 'details.fields.wpsSupport',
    sortKey: 'wpsSupport',
  },
  wps: {
    labelKey: 'table.columns.wps',
    menuKey: 'table.columns.wps',
    sortKey: 'wps',
  },
  deviceName: {
    labelKey: 'details.fields.deviceName',
    menuKey: 'details.fields.deviceName',
    sortKey: 'deviceName',
  },
  deviceModelName: {
    labelKey: 'details.fields.deviceModelName',
    menuKey: 'details.fields.deviceModelName',
    sortKey: 'deviceModelName',
  },
  deviceModelNumber: {
    labelKey: 'details.fields.deviceModelNumber',
    menuKey: 'details.fields.deviceModelNumber',
    sortKey: 'deviceModelNumber',
  },
  deviceManufacturer: {
    labelKey: 'details.fields.deviceManufacturer',
    menuKey: 'details.fields.deviceManufacturer',
    sortKey: 'deviceManufacturer',
  },
  country: {
    labelKey: 'details.fields.country',
    menuKey: 'details.fields.country',
    sortKey: 'country',
  },
  minRate: {
    labelKey: 'details.fields.minRate',
    menuKey: 'details.fields.minRate',
    sortKey: 'minRate',
  },
  supportedRates: {
    labelKey: 'details.fields.supportedRates',
    menuKey: 'details.fields.supportedRates',
    sortKey: 'supportedRates',
  },
  firstSeen: {
    labelKey: 'table.columns.firstSeen',
    menuKey: 'table.columns.firstSeen',
    sortKey: 'firstSeen',
  },
  lastSeen: {
    labelKey: 'table.columns.lastSeen',
    menuKey: 'table.columns.lastSeen',
    sortKey: 'lastSeen',
  },
};

function readNetComment(bssid: string): string {
  try {
    if (typeof localStorage === 'undefined') return '';
    return localStorage.getItem(`wifly.comment.${bssid.toLowerCase()}`) ?? '';
  } catch {
    return '';
  }
}

interface RowProps {
  net: NetworkInfo;
  selected: boolean;
  connected: boolean;
  onGraph: boolean;
  settings: Settings;
  columns: ColumnKey[];
  commentRev: number;
  onSelect: (bssid: string) => void;
  onOpenDetails: (net: NetworkInfo) => void;
  onToggleGraph: (bssid: string) => void;
  onMenu: (x: number, y: number, net: NetworkInfo) => void;
}

const NetworkRow = memo(function NetworkRow({
  net,
  selected,
  connected,
  onGraph,
  settings,
  columns,
  commentRev,
  onSelect,
  onOpenDetails,
  onToggleGraph,
  onMenu,
}: RowProps) {
  const { t } = useI18n();
  void commentRev;
  const name = displaySsid(net);
  const rate = net.maxRateMbps > 0 ? Math.round(net.maxRateMbps) : null;
  const vendorText = net.vendor ?? (net.isLaa ? t('table.laa') : null);
  const offlineTitle = net.offline
    ? t('table.offlineTitle', {
        since: net.offlineSince
          ? t('table.offlineSince', { time: formatDateTime(net.offlineSince) })
          : '',
      })
    : undefined;

  const commentText = readNetComment(net.bssid);
  const streamsN = Math.max(1, net.maxStreams || 1);
  const ratesList = Array.isArray(net.ratesMbps) ? net.ratesMbps : [];
  const minRateValue = ratesList.length ? Math.min(...ratesList) : null;
  const achievable = achievableRateMbps(net, settings);
  const achievableTitle =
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
      : t('details.achievable.belowThreshold', { snr: Math.round(achievable.snr) });
  const supportedParts: string[] = [];
  if (ratesList.length) {
    supportedParts.push(t('details.supported.rates', { rates: ratesList.join(', ') }));
  }
  if (net.generationRank >= 4) {
    supportedParts.push(
      t('details.supported.mcs', {
        max: Math.min(13, 11 + (net.generationRank >= 7 ? 2 : 0)),
        count: streamsN,
        streams: t('details.supported.streams', { count: streamsN }),
        standard: net.standard,
      }),
    );
  }
  const supportedText = supportedParts.join(' · ');
  const supportedTitle = supportedParts.join('\n') || undefined;
  const typeText = localizeBackendValue(net.bssType);
  const modeText = `${net.generation} · ${net.standard} · ${net.phyType}`;
  const cipherText = (net.cipherSuites ?? []).join(', ');
  const akmText = (net.akmSuites ?? []).join(', ');
  const authTitle = akmText
    ? t('details.titles.auth', {
        akm: akmText,
        enterprise: net.enterprise ? t('details.titles.enterpriseSuffix') : '',
      })
    : undefined;
  const countryText = net.country
    ? `${net.country}${net.inRegDomain ? ` · ${t('details.country.inRegDomain')}` : ''}`
    : '';
  const dash = <span className="dash">—</span>;

  const renderCell = (key: ColumnKey) => {
    switch (key) {
      case 'graph':
        return (
          <td className="col-graph" key={key}>
            <div className="cell-in">
              <input
                type="checkbox"
                className="cbx"
                checked={onGraph && !net.offline}
                disabled={Boolean(net.offline)}
                onChange={() => onToggleGraph(net.bssid)}
                onClick={(event) => event.stopPropagation()}
                onDoubleClick={(event) => event.stopPropagation()}
                aria-label={t('table.showOnGraphAria', { name })}
                title={net.offline ? t('table.offlineHiddenTitle') : t('table.showOnGraphTitle')}
              />
            </div>
          </td>
        );
      case 'ssid':
        return (
          <td className="col-ssid" key={key}>
            <div className="cell-in">
              <div className="ssid-cell">
                {net.hidden && (
                  <span className="ssid-hidden" title={t('table.hiddenSsidTitle')}>
                    <EyeOff size={12} />
                  </span>
                )}
                <span className={cx('ssid-name', net.hidden && 'is-hidden')} title={name}>
                  {name}
                </span>
                {net.offline && (
                  <span className="offline-badge" title={offlineTitle}>
                    {t('table.offlineBadge')}
                  </span>
                )}
                {connected && (
                  <span className="conn-tag" title={t('table.currentConnection')}>
                    <i />
                    {t('table.online')}
                  </span>
                )}
              </div>
            </div>
          </td>
        );
      case 'signal':
        return (
          <td className="col-signal" key={key}>
            <div className="cell-in">
              <div
                className="sig-cell"
                style={
                  settings.signalStyle === 'progress'
                    ? { width: '100%', minWidth: 0 }
                    : undefined
                }
              >
                {settings.signalStyle === 'progress' ? (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      width: '100%',
                      minWidth: 0,
                    }}
                  >
                    <SignalIndicator quality={net.quality} style={settings.signalStyle} fluid />
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'baseline',
                        gap: 3,
                        flexShrink: 0,
                        whiteSpace: 'nowrap',
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      <span className="sig-val mono" style={{ color: qualityColor(net.quality) }}>
                        {net.rssi}
                      </span>
                      <span className="sig-unit mono">{t('common.units.dbm')}</span>
                    </span>
                  </div>
                ) : (
                  <>
                    <SignalIndicator quality={net.quality} style={settings.signalStyle} />
                    <span className="sig-val mono" style={{ color: qualityColor(net.quality) }}>
                      {net.rssi}
                    </span>
                    <span className="sig-unit mono">{t('common.units.dbm')}</span>
                  </>
                )}
              </div>
            </div>
          </td>
        );
      case 'quality':
        return (
          <td className="col-quality mono" key={key} title={qualityWord(net.quality)}>
            <div className="cell-in">{t('format.percent', { value: net.quality })}</div>
          </td>
        );
      case 'bssid':
        return (
          <td className="col-bssid mono" key={key}>
            <div className="cell-in">{net.bssid}</div>
          </td>
        );
      case 'vendor':
        return (
          <td
            className="col-vendor"
            key={key}
            title={net.isLaa ? t('table.laaTitle') : net.vendor ?? undefined}
          >
            <div className="cell-in">{vendorText ?? dash}</div>
          </td>
        );
      case 'rate':
        return (
          <td
            className="col-rate mono"
            key={key}
            title={rate != null ? formatRateShort(net.maxRateMbps) : undefined}
          >
            <div className="cell-in">{rate ?? dash}</div>
          </td>
        );
      case 'std':
        return (
          <td className="col-std" key={key}>
            <div className="cell-in">
              <span
                className="std-badge mono"
                style={{ color: genHex(net.generationRank) }}
                title={modeText}
              >
                {standardShort(net.generationRank)}
              </span>
            </div>
          </td>
        );
      case 'sec':
        return (
          <td className="col-sec" key={key}>
            <div className="cell-in">
              <span
                className="sec-cell"
                title={`${net.security} — ${localizeBackendValue(net.securityLabel)}`}
              >
                <i style={{ background: securityHex(net.securityCategory) }} />
                <span>{securityShort(net.securityCategory)}</span>
              </span>
            </div>
          </td>
        );
      case 'ch':
        return (
          <td className="col-ch mono" key={key}>
            <div className="cell-in">{net.channel}</div>
          </td>
        );
      case 'band':
        return (
          <td className="col-band" key={key}>
            <div className="cell-in">{bandLabel(net.band)}</div>
          </td>
        );
      case 'freq':
        return (
          <td className="col-freq mono" key={key} title={t('format.mhz', { value: net.frequencyMhz })}>
            <div className="cell-in">{net.frequencyMhz}</div>
          </td>
        );
      case 'width':
        return (
          <td className="col-width" key={key} title={segmentsText(net)}>
            <div className="cell-in">{widthLabel(net.width)}</div>
          </td>
        );
      case 'beacons':
        return (
          <td className="col-beacons mono" key={key} title={t('table.columns.beacons')}>
            <div className="cell-in">
              {typeof net.beacons === 'number' ? net.beacons : dash}
            </div>
          </td>
        );
      case 'data':
        return (
          <td className="col-data mono" key={key} title={t('table.colTitle.data')}>
            <div className="cell-in">{net.stationCount ?? dash}</div>
          </td>
        );
      case 'achievable':
        return (
          <td className="col-achievable mono" key={key} title={achievableTitle}>
            <div className="cell-in">
              {achievable.mbps > 0 ? formatRateShort(achievable.mbps) : dash}
            </div>
          </td>
        );
      case 'type':
        return (
          <td className="col-type" key={key} title={typeText || undefined}>
            <div className="cell-in">{typeText || dash}</div>
          </td>
        );
      case 'mode':
        return (
          <td className="col-mode" key={key} title={modeText}>
            <div className="cell-in">{modeText}</div>
          </td>
        );
      case 'streams':
        return (
          <td className="col-streams mono" key={key} title={t('details.titles.streams')}>
            <div className="cell-in">{`${streamsN}x${streamsN}`}</div>
          </td>
        );
      case 'utilization':
        return (
          <td className="col-utilization mono" key={key} title={t('details.titles.utilization')}>
            <div className="cell-in">
              {net.channelUtilization != null ? `${net.channelUtilization}%` : dash}
            </div>
          </td>
        );
      case 'comment':
        return (
          <td className="col-comment" key={key} title={commentText || undefined}>
            <div className="cell-in">{commentText || dash}</div>
          </td>
        );
      case 'encryption':
        return (
          <td className="col-encryption" key={key} title={cipherText || undefined}>
            <div className="cell-in">{cipherText || dash}</div>
          </td>
        );
      case 'auth':
        return (
          <td className="col-auth" key={key} title={authTitle}>
            <div className="cell-in">{akmText || dash}</div>
          </td>
        );
      case 'wpsSupport':
        return (
          <td className="col-wpsSupport" key={key}>
            <div className="cell-in">
              <span className={cx('wps-cell', net.wpsSupported ? 'is-on' : 'is-off')}>
                {net.wpsSupported ? t('details.wps.enabled') : t('details.wps.disabled')}
              </span>
            </div>
          </td>
        );
      case 'wps':
        return (
          <td className="col-wps mono" key={key} title={t('details.fields.wpsVersion')}>
            <div className="cell-in">{net.wpsVersion || dash}</div>
          </td>
        );
      case 'deviceName':
        return (
          <td className="col-deviceName" key={key} title={net.deviceName ?? undefined}>
            <div className="cell-in">{net.deviceName || dash}</div>
          </td>
        );
      case 'deviceModelName':
        return (
          <td className="col-deviceModelName" key={key} title={net.deviceModelName ?? undefined}>
            <div className="cell-in">{net.deviceModelName || dash}</div>
          </td>
        );
      case 'deviceModelNumber':
        return (
          <td
            className="col-deviceModelNumber mono"
            key={key}
            title={net.deviceModelNumber ?? undefined}
          >
            <div className="cell-in">{net.deviceModelNumber || dash}</div>
          </td>
        );
      case 'deviceManufacturer':
        return (
          <td
            className="col-deviceManufacturer"
            key={key}
            title={net.deviceManufacturer ?? undefined}
          >
            <div className="cell-in">{net.deviceManufacturer || dash}</div>
          </td>
        );
      case 'country':
        return (
          <td className="col-country mono" key={key} title={countryText || undefined}>
            <div className="cell-in">{countryText || dash}</div>
          </td>
        );
      case 'minRate':
        return (
          <td
            className="col-minRate mono"
            key={key}
            title={
              minRateValue != null
                ? t('details.minRate', { rate: formatRate(minRateValue) })
                : undefined
            }
          >
            <div className="cell-in">
              {minRateValue != null ? formatRateShort(minRateValue) : dash}
            </div>
          </td>
        );
      case 'supportedRates':
        return (
          <td className="col-supportedRates mono" key={key} title={supportedTitle}>
            <div className="cell-in">{supportedText || dash}</div>
          </td>
        );
      case 'firstSeen':
        return (
          <td className="col-firstSeen mono" key={key}>
            <div className="cell-in">
              {net.firstSeenAt ? formatDateTime(net.firstSeenAt) : dash}
            </div>
          </td>
        );
      case 'lastSeen':
        return (
          <td className="col-lastSeen mono" key={key}>
            <div className="cell-in">
              {net.lastSeenAt ? formatDateTime(net.lastSeenAt) : dash}
            </div>
          </td>
        );
    }
  };

  return (
    <tr
      className={cx(
        'net-row',
        selected && 'is-selected',
        connected && 'is-connected',
        net.offline && 'is-offline',
        !onGraph && !net.offline && 'is-off-graph',
      )}
      title={offlineTitle}
      tabIndex={0}
      aria-selected={selected}
      onClick={(event) => {
        onSelect(net.bssid);
        if (isTouchClick(event)) onOpenDetails(net);
      }}
      onDoubleClick={() => onOpenDetails(net)}
      onContextMenu={(event) => {
        event.preventDefault();
        onSelect(net.bssid);
        onMenu(event.clientX, event.clientY, net);
      }}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === 'Enter') {
          event.preventDefault();
          onOpenDetails(net);
        } else if (event.key === ' ') {
          event.preventDefault();
          onToggleGraph(net.bssid);
        }
      }}
    >
      {columns.map((key) => renderCell(key))}
    </tr>
  );
});

const COLUMN_MAX_WIDTH = 460;

type DropSide = 'before' | 'after';
interface DropTarget {
  key: ColumnKey;
  side: DropSide;
}

function ColumnMenu({
  x,
  y,
  hidden,
  onToggle,
  onShowAll,
  onStandard,
  onRestoreOrder,
  onClose,
}: {
  x: number;
  y: number;
  hidden: ReadonlySet<ColumnKey>;
  onToggle: (key: ColumnKey, hide: boolean) => void;
  onShowAll: () => void;
  onStandard: () => void;
  onRestoreOrder: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const rect = node.getBoundingClientRect();
    const left = clamp(x, 6, Math.max(6, window.innerWidth - rect.width - 6));
    const top = clamp(y, 6, Math.max(6, window.innerHeight - rect.height - 6));
    setPos({ left, top });
  }, [x, y]);

  // The column menu closes only on an outside click or Escape. Clicks inside
  // (checkboxes, footer buttons) and scrolling keep it open.
  useEffect(() => {
    const onDown = (event: PointerEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [onClose]);

  const visibleCount = COLUMN_KEYS.filter((key) => !hidden.has(key)).length;

  return (
    <div
      ref={ref}
      className="ctx-menu col-menu"
      role="menu"
      aria-label={t('table.colMenu.title')}
      style={{ left: pos.left, top: pos.top }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="col-menu-head">{t('table.colMenu.title')}</div>
      <div className="col-menu-list">
        {COLUMN_MENU_ORDER.map((key) => {
          const shown = !hidden.has(key);
          const locked = shown && visibleCount <= 1;
          return (
            <label
              key={key}
              className={cx('col-menu-item', !shown && 'is-off', locked && 'is-locked')}
              title={locked ? t('table.colMenu.lastColumnTitle') : undefined}
            >
              <input
                type="checkbox"
                className="cbx"
                checked={shown}
                disabled={locked}
                onChange={(event) => onToggle(key, !event.target.checked)}
              />
              <span>{t(COLUMN_META[key].menuKey)}</span>
            </label>
          );
        })}
      </div>
      <div className="ctx-sep" role="separator" />
      <div className="col-menu-foot">
        <button type="button" className="col-menu-btn" onClick={onShowAll}>
          {t('table.colMenu.showAll')}
        </button>
        <button type="button" className="col-menu-btn" onClick={onStandard}>
          {t('table.colMenu.standardOnly')}
        </button>
        <button
          type="button"
          className="col-menu-btn"
          title={t('table.colMenu.restoreOrderTitle')}
          onClick={onRestoreOrder}
        >
          {t('table.colMenu.restoreOrder')}
        </button>
      </div>
    </div>
  );
}

export const NetworkTable = memo(function NetworkTable({
  networks,
  rows,
  selectedBssid,
  connectedBssid,
  hiddenFromGraph,
  scanning,
  rowDensity,
  settings,
  sort,
  onSortChange,
  onSelect,
  onOpenDetails,
  onToggleGraph,
  onToggleAllGraph,
  onMenu,
  onResetFilters,
  onRefresh,
}: NetworkListProps) {
  const { t } = useI18n();
  const selectedKey = selectedBssid?.toLowerCase() ?? null;
  const connectedKey = connectedBssid?.toLowerCase() ?? null;

  const [widths, setWidths] = useState<ColumnWidths>(() => loadColumnWidths());
  const widthsRef = useRef(widths);
  widthsRef.current = widths;

  const [order, setOrder] = useState<ColumnKey[]>(() => loadColumnOrder());
  const orderRef = useRef(order);
  orderRef.current = order;

  const [hidden, setHidden] = useState<Set<ColumnKey>>(() => loadHiddenColumns());
  const hiddenRef = useRef(hidden);
  hiddenRef.current = hidden;

  // Bump when a comment is edited in Network details so the Comment column refreshes.
  const [commentRev, setCommentRev] = useState(0);
  useEffect(() => {
    const onComment = () => setCommentRev((n) => n + 1);
    window.addEventListener('wifly:comment-change', onComment);
    return () => window.removeEventListener('wifly:comment-change', onComment);
  }, []);

  const [dragKey, setDragKey] = useState<ColumnKey | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  const draggedRef = useRef(false);

  const [colMenu, setColMenu] = useState<{ x: number; y: number } | null>(null);
  const closeColMenu = useCallback(() => setColMenu(null), []);

  // Width of the scroll container (used only so the table fills the pane).
  const wrapRef = useRef<HTMLDivElement>(null);
  const [wrapW, setWrapW] = useState(0);
  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => setWrapW(Math.round(el.clientWidth));
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const ro = new ResizeObserver(() => measure());
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Scroll the list so the selected row is visible (e.g. after picking a network on a graph).
  useEffect(() => {
    if (!selectedKey) return;
    const wrap = wrapRef.current;
    if (!wrap) return;
    const row = wrap.querySelector<HTMLElement>('tbody tr.net-row.is-selected');
    if (!row) return;
    const wrapRect = wrap.getBoundingClientRect();
    const rowRect = row.getBoundingClientRect();
    const head = wrap.querySelector<HTMLElement>('thead');
    const headH = head ? head.getBoundingClientRect().height : 0;
    const topLimit = wrapRect.top + headH;
    const bottomLimit = wrapRect.bottom;
    if (rowRect.top < topLimit) {
      wrap.scrollTop -= topLimit - rowRect.top + 4;
    } else if (rowRect.bottom > bottomLimit) {
      wrap.scrollTop += rowRect.bottom - bottomLimit + 4;
    }
  }, [selectedKey]);

  // "Сбросить ширины колонок" in Preferences dispatches a reset event.
  useEffect(() => {
    const onReset = (event: Event) => {
      const detail = (event as CustomEvent<ColumnResetDetail | undefined>).detail;
      if (!detail || detail.widths) {
        const next = { ...DEFAULT_COLUMN_WIDTHS };
        widthsRef.current = next;
        setWidths(next);
      }
      if (detail?.order) {
        const nextOrder = [...DEFAULT_COLUMN_ORDER];
        orderRef.current = nextOrder;
        setOrder(nextOrder);
      }
    };
    window.addEventListener(COLUMNS_RESET_EVENT, onReset);
    return () => {
      window.removeEventListener(COLUMNS_RESET_EVENT, onReset);
      document.body.classList.remove('col-resizing');
    };
  }, []);

  const startResize = (key: ColumnKey, event: ReactPointerEvent<HTMLSpanElement>) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startWidth = widthsRef.current[key];
    const min = COLUMN_MIN_WIDTHS[key];
    document.body.classList.add('col-resizing');

    const onMove = (ev: globalThis.PointerEvent) => {
      const next = Math.round(clamp(startWidth + ev.clientX - startX, min, COLUMN_MAX_WIDTH));
      if (next === widthsRef.current[key]) return;
      widthsRef.current = { ...widthsRef.current, [key]: next };
      setWidths(widthsRef.current);
    };
    const finish = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      document.body.classList.remove('col-resizing');
      saveColumnWidths(widthsRef.current);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  };

  const resetColumn = (key: ColumnKey, event: ReactMouseEvent<HTMLSpanElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const next = { ...widthsRef.current, [key]: DEFAULT_COLUMN_WIDTHS[key] };
    widthsRef.current = next;
    setWidths(next);
    saveColumnWidths(next);
  };

  const resizer = (key: ColumnKey, label: string) => (
    <span
      className="col-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label={t('table.resizeAria', { column: label })}
      title={t('table.resizeTitle')}
      draggable={false}
      onDragStart={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onPointerDown={(event) => startResize(key, event)}
      onDoubleClick={(event) => resetColumn(key, event)}
      onClick={(event) => event.stopPropagation()}
    />
  );

  /* -------------------------- sorting -------------------------- */

  const toggleSort = (key: SortKey) => {
    const index = sort.findIndex((level) => level.key === key);
    if (index === -1) {
      onSortChange([{ key, dir: 'asc' }]);
      return;
    }
    const level = sort[index];
    if (level.dir === 'asc') {
      onSortChange(sort.map((item, i) => (i === index ? { ...item, dir: 'desc' } : item)));
    } else {
      onSortChange(sort.filter((_, i) => i !== index));
    }
  };

  const sortInfo = useMemo(() => {
    const map = new Map<SortKey, { dir: 'asc' | 'desc'; rank: number }>();
    sort.forEach((level, index) => {
      if (!map.has(level.key)) map.set(level.key, { dir: level.dir, rank: index + 1 });
    });
    return map;
  }, [sort]);

  const handleHeaderClick = (key: ColumnKey) => {
    if (draggedRef.current) return;
    const sortKey = COLUMN_META[key].sortKey;
    if (!sortKey) return;
    toggleSort(sortKey);
  };

  /* ----------------------- drag & drop ------------------------- */

  const handleDragStart = (key: ColumnKey, event: ReactDragEvent<HTMLTableCellElement>) => {
    setDragKey(key);
    draggedRef.current = true;
    setDropTarget(null);
    event.dataTransfer.effectAllowed = 'move';
    try {
      event.dataTransfer.setData('text/plain', key);
    } catch {
      /* ignore */
    }
  };

  const handleDragOver = (key: ColumnKey, event: ReactDragEvent<HTMLTableCellElement>) => {
    if (!dragKey || key === dragKey) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const rect = event.currentTarget.getBoundingClientRect();
    const side: DropSide = event.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
    setDropTarget((prev) =>
      prev && prev.key === key && prev.side === side ? prev : { key, side },
    );
  };

  const handleDrop = (key: ColumnKey, event: ReactDragEvent<HTMLTableCellElement>) => {
    event.preventDefault();
    const source = dragKey;
    const target = dropTarget && dropTarget.key === key ? dropTarget : null;
    setDragKey(null);
    setDropTarget(null);
    if (!source || !target || source === target.key) return;
    const next = orderRef.current.filter((item) => item !== source);
    const targetIndex = next.indexOf(target.key);
    if (targetIndex === -1) return;
    next.splice(target.side === 'before' ? targetIndex : targetIndex + 1, 0, source);
    orderRef.current = next;
    setOrder(next);
    saveColumnOrder(next);
  };

  const handleDragEnd = () => {
    setDragKey(null);
    setDropTarget(null);
    window.setTimeout(() => {
      draggedRef.current = false;
    }, 0);
  };

  /* -------------------- column visibility ---------------------- */

  const setColumnHidden = (key: ColumnKey, hide: boolean) => {
    const next = new Set(hiddenRef.current);
    if (hide) next.add(key);
    else next.delete(key);
    hiddenRef.current = next;
    setHidden(next);
    saveHiddenColumns(next);
  };

  const showAllColumns = () => {
    const next = new Set<ColumnKey>();
    hiddenRef.current = next;
    setHidden(next);
    saveHiddenColumns(next);
  };

  const showStandardColumns = () => {
    const next = defaultHiddenColumns();
    hiddenRef.current = next;
    setHidden(next);
    saveHiddenColumns(next);
  };

  const restoreOrder = () => {
    const nextOrder = [...DEFAULT_COLUMN_ORDER];
    orderRef.current = nextOrder;
    setOrder(nextOrder);
    const nextWidths = { ...DEFAULT_COLUMN_WIDTHS };
    widthsRef.current = nextWidths;
    setWidths(nextWidths);
    resetColumnLayout();
  };

  /* --------------------------- render -------------------------- */

  const orderedRows = useMemo(() => offlineLast(rows), [rows]);
  const visibleCols = useMemo(
    () => order.filter((key) => !hidden.has(key)),
    [order, hidden],
  );
  const totalVisible = visibleCols.reduce((sum, key) => sum + widths[key], 0);
  // Every visible column keeps its own width; the table only shrinks to the
  // pane width when there is spare room (the filler column takes the rest).
  const tableWidth = Math.max(wrapW, totalVisible);

  const renderHeader = (key: ColumnKey) => {
    const meta = COLUMN_META[key];
    const label = t(meta.labelKey);
    const info = meta.sortKey ? sortInfo.get(meta.sortKey) : undefined;
    const isDrop = Boolean(dragKey) && dragKey !== key && dropTarget?.key === key;
    const withSortHint = (hint: string | undefined, base: string | undefined) =>
      hint && base ? `${base} · ${hint}` : hint ?? base;
    const baseTitle = meta.titleKey ? t(meta.titleKey) : undefined;
    const title = withSortHint(
      info
        ? info.dir === 'asc'
          ? t('table.sort.ascTitle')
          : t('table.sort.descTitle')
        : meta.sortKey
          ? t('table.sort.noneTitle')
          : undefined,
      baseTitle,
    );
    return (
      <th
        key={key}
        className={cx(
          `col-${key}`,
          meta.sortKey && 'is-sortable',
          info && 'is-sorted',
          dragKey === key && 'is-dragging',
          isDrop && dropTarget?.side === 'before' && 'is-drop-before',
          isDrop && dropTarget?.side === 'after' && 'is-drop-after',
        )}
        title={title}
        draggable
        aria-sort={info ? (info.dir === 'asc' ? 'ascending' : 'descending') : undefined}
        onClick={() => handleHeaderClick(key)}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setColMenu({ x: event.clientX, y: event.clientY });
        }}
        onDragStart={(event) => handleDragStart(key, event)}
        onDragOver={(event) => handleDragOver(key, event)}
        onDrop={(event) => handleDrop(key, event)}
        onDragEnd={handleDragEnd}
      >
        {key === 'graph' ? (
          <GraphAllCheckbox
            rows={rows}
            hiddenFromGraph={hiddenFromGraph}
            onToggleAllGraph={onToggleAllGraph}
          />
        ) : (
          <span className="th-label">
            <span className="th-text">{label}</span>
            {info && (
              <>
                <span className="th-sort-icon" aria-hidden="true">
                  {info.dir === 'asc' ? <ArrowUp size={11} /> : <ArrowDown size={11} />}
                </span>
                {sort.length > 1 && <span className="th-sort-rank">{info.rank}</span>}
              </>
            )}
          </span>
        )}
        {resizer(key, label)}
      </th>
    );
  };

  return (
    <>
      <div
        ref={wrapRef}
        className="table-wrap"
        role="region"
        aria-label={t('table.listAria')}
        tabIndex={-1}
      >
        <table
          className={cx('net-table', rowDensity === 'compact' && 'is-compact')}
          style={{ width: tableWidth }}
        >
          <colgroup>
            {visibleCols.map((key) => (
              <col key={key} style={{ width: widths[key], minWidth: widths[key] }} />
            ))}
            <col className="col-filler" />
          </colgroup>
          <thead>
            <tr>
              {visibleCols.map((key) => renderHeader(key))}
              <th className="col-filler" aria-hidden="true" />
            </tr>
          </thead>
          <tbody>
            {orderedRows.map((net) => (
              <NetworkRow
                key={net.bssid}
                net={net}
                selected={selectedKey === net.bssid.toLowerCase()}
                connected={connectedKey === net.bssid.toLowerCase()}
                onGraph={!hiddenFromGraph.has(graphKey(net.bssid))}
                settings={settings}
                columns={visibleCols}
                commentRev={commentRev}
                onSelect={onSelect}
                onOpenDetails={onOpenDetails}
                onToggleGraph={onToggleGraph}
                onMenu={onMenu}
              />
            ))}
          </tbody>
        </table>
        {rows.length === 0 && (
          <EmptyForList
            networks={networks}
            scanning={scanning}
            onResetFilters={onResetFilters}
            onRefresh={onRefresh}
          />
        )}
      </div>
      {colMenu && (
        <ColumnMenu
          x={colMenu.x}
          y={colMenu.y}
          hidden={hidden}
          onToggle={setColumnHidden}
          onShowAll={showAllColumns}
          onStandard={showStandardColumns}
          onRestoreOrder={restoreOrder}
          onClose={closeColMenu}
        />
      )}
    </>
  );
});

/* ------------------------------------------------------------------ */
/* Phone cards                                                         */
/* ------------------------------------------------------------------ */

export const NetworkCards = memo(function NetworkCards({
  networks,
  rows,
  selectedBssid,
  connectedBssid,
  hiddenFromGraph,
  scanning,
  rowDensity,
  settings,
  onSelect,
  onOpenDetails,
  onToggleGraph,
  onMenu,
  onResetFilters,
  onRefresh,
}: NetworkListProps) {
  const { t } = useI18n();
  const selectedKey = selectedBssid?.toLowerCase() ?? null;
  const connectedKey = connectedBssid?.toLowerCase() ?? null;
  const listRef = useRef<HTMLDivElement>(null);
  const orderedRows = useMemo(() => offlineLast(rows), [rows]);

  // Keep the selected phone card in view when selection comes from the chart.
  useEffect(() => {
    if (!selectedKey) return;
    const wrap = listRef.current;
    if (!wrap) return;
    const card = wrap.querySelector<HTMLElement>('.net-card.is-selected');
    if (!card) return;
    const wrapRect = wrap.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    if (cardRect.top < wrapRect.top) {
      wrap.scrollTop -= wrapRect.top - cardRect.top + 6;
    } else if (cardRect.bottom > wrapRect.bottom) {
      wrap.scrollTop += cardRect.bottom - wrapRect.bottom + 6;
    }
  }, [selectedKey]);

  if (rows.length === 0) {
    return (
      <div className="cards-empty">
        <EmptyForList
          networks={networks}
          scanning={scanning}
          onResetFilters={onResetFilters}
          onRefresh={onRefresh}
        />
      </div>
    );
  }

  return (
    <div
      ref={listRef}
      className={cx('net-cards', rowDensity === 'compact' && 'is-compact')}
      role="list"
      aria-label={t('table.listAria')}
    >
      {orderedRows.map((net) => {
        const name = displaySsid(net);
        const selected = selectedKey === net.bssid.toLowerCase();
        const connected = connectedKey === net.bssid.toLowerCase();
        const onGraph = !hiddenFromGraph.has(graphKey(net.bssid));
        const vendorText =
          net.vendor ?? (net.isLaa ? t('table.laa') : t('table.vendorUnknown'));
        const offlineTitle = net.offline
          ? t('table.offlineTitle', {
              since: net.offlineSince
                ? t('table.offlineSince', { time: formatDateTime(net.offlineSince) })
                : '',
            })
          : undefined;
        return (
          <article
            key={net.bssid}
            role="listitem"
            className={cx(
              'net-card',
              selected && 'is-selected',
              connected && 'is-connected',
              net.offline && 'is-offline',
              !onGraph && !net.offline && 'is-off-graph',
            )}
            title={offlineTitle}
            tabIndex={0}
            onClick={() => {
              onSelect(net.bssid);
              onOpenDetails(net);
            }}
            onKeyDown={(event) => {
              if (event.target !== event.currentTarget) return;
              if (event.key === 'Enter') {
                event.preventDefault();
                onOpenDetails(net);
              } else if (event.key === ' ') {
                event.preventDefault();
                onToggleGraph(net.bssid);
              }
            }}
          >
            <div className="card-top">
              <label
                className="card-check"
                onClick={(event) => event.stopPropagation()}
                title={net.offline ? t('table.offlineHiddenTitle') : t('table.showOnGraphTitle')}
              >
                <input
                  type="checkbox"
                  className="cbx"
                  checked={onGraph && !net.offline}
                  disabled={Boolean(net.offline)}
                  onChange={() => onToggleGraph(net.bssid)}
                  aria-label={t('table.showOnGraphAria', { name })}
                />
              </label>
              <div className="card-ssid">
                {net.hidden && <EyeOff size={13} className="ssid-hidden" />}
                <span className={cx('ssid-name', net.hidden && 'is-hidden')}>{name}</span>
                {net.offline && (
                  <span className="offline-badge" title={offlineTitle}>
                    {t('table.offlineBadge')}
                  </span>
                )}
                {connected && (
                  <span className="conn-tag">
                    <i />
                    {t('table.online')}
                  </span>
                )}
              </div>
              <button
                type="button"
                className="icon-btn card-menu-btn"
                aria-label={t('table.actionsAria', { name })}
                onClick={(event) => {
                  event.stopPropagation();
                  const rect = event.currentTarget.getBoundingClientRect();
                  onMenu(rect.right - 4, rect.bottom + 4, net);
                }}
              >
                <MoreVertical size={16} />
              </button>
            </div>

            <div className="card-signal">
              <SignalIndicator quality={net.quality} style={settings.signalStyle} />
              <span className="sig-val mono" style={{ color: qualityColor(net.quality) }}>
                {t('format.rssi', { rssi: net.rssi })}
              </span>
              <span className="mono card-quality">
                {t('format.percent', { value: net.quality })}
              </span>
              <span className="card-vendor" title={vendorText}>
                {vendorText}
              </span>
            </div>

            <div className="card-tags">
              <span className="std-pill mono" style={{ color: genHex(net.generationRank) }}>
                {net.generation}
              </span>
              <span className="sec-cell">
                <i style={{ background: securityHex(net.securityCategory) }} />
                <span>{securityShort(net.securityCategory)}</span>
              </span>
              <span>{bandLabel(net.band)}</span>
              <span className="mono">{t('table.channelShort', { channel: net.channel })}</span>
              <span>{widthLabel(net.width)}</span>
              {net.stationCount != null && (
                <span className="mono">{t('table.clientsShort', { count: net.stationCount })}</span>
              )}
            </div>

            <div className="card-meta mono">
              <span>{net.bssid}</span>
              <span>
                {net.maxRateMbps > 0
                  ? t('format.rateMbps', { value: Math.round(net.maxRateMbps) })
                  : '—'}
              </span>
            </div>
          </article>
        );
      })}
    </div>
  );
});

/* ------------------------------------------------------------------ */
/* Context menu                                                        */
/* ------------------------------------------------------------------ */

export interface NetMenuState {
  x: number;
  y: number;
  net: NetworkInfo;
}

export function NetworkContextMenu({
  menu,
  connected,
  onClose,
  onConnect,
  onCopySsid,
  onCopyBssid,
  onOpenDetails,
  onIgnore,
  onRemove,
}: {
  menu: NetMenuState;
  connected: boolean;
  onClose: () => void;
  onConnect: (net: NetworkInfo) => void;
  onCopySsid: (net: NetworkInfo) => void;
  onCopyBssid: (net: NetworkInfo) => void;
  onOpenDetails: (net: NetworkInfo) => void;
  onIgnore: (net: NetworkInfo) => void;
  onRemove: (net: NetworkInfo) => void;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: menu.x, top: menu.y });

  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const rect = node.getBoundingClientRect();
    const left = clamp(menu.x, 6, Math.max(6, window.innerWidth - rect.width - 6));
    const top = clamp(menu.y, 6, Math.max(6, window.innerHeight - rect.height - 6));
    setPos({ left, top });
  }, [menu]);

  useEffect(() => {
    const onDown = (event: PointerEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    const onScroll = () => onClose();
    const onResize = () => onClose();
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    window.addEventListener('blur', onResize);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('blur', onResize);
    };
  }, [onClose]);

  const run = (action: () => void) => () => {
    onClose();
    action();
  };

  return (
    <div
      ref={ref}
      className="ctx-menu"
      role="menu"
      aria-label={t('table.actionsAria', { name: displaySsid(menu.net) })}
      style={{ left: pos.left, top: pos.top }}
    >
      <div className="ctx-head">
        <span className="ctx-title">{displaySsid(menu.net)}</span>
        <span className="ctx-sub mono">{menu.net.bssid}</span>
      </div>
      <button type="button" role="menuitem" className="ctx-item" onClick={run(() => onConnect(menu.net))}>
        <Wifi size={14} />
        <span>{connected ? t('table.menu.reconnect') : t('table.menu.connect')}</span>
      </button>
      <div className="ctx-sep" role="separator" />
      <button type="button" role="menuitem" className="ctx-item" onClick={run(() => onCopySsid(menu.net))}>
        <Copy size={14} />
        <span>{t('table.menu.copySsid')}</span>
      </button>
      <button type="button" role="menuitem" className="ctx-item" onClick={run(() => onCopyBssid(menu.net))}>
        <Copy size={14} />
        <span>{t('table.menu.copyBssid')}</span>
      </button>
      <button
        type="button"
        role="menuitem"
        className="ctx-item"
        onClick={run(() => onOpenDetails(menu.net))}
      >
        <Info size={14} />
        <span>{t('table.menu.properties')}</span>
      </button>
      <button
        type="button"
        role="menuitem"
        className="ctx-item"
        title={t('table.menu.ignoreTitle')}
        onClick={run(() => onIgnore(menu.net))}
      >
        <EyeOff size={14} />
        <span>{t('table.menu.ignore')}</span>
      </button>
      <div className="ctx-sep" role="separator" />
      <button
        type="button"
        role="menuitem"
        className="ctx-item ctx-danger"
        disabled={connected}
        title={connected ? t('table.menu.removeDisabledTitle') : t('table.menu.removeTitle')}
        onClick={run(() => onRemove(menu.net))}
      >
        <Trash2 size={14} />
        <span>{t('table.menu.remove')}</span>
      </button>
    </div>
  );
}
