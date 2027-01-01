import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Activity,
  Antenna,
  ArrowDownToLine,
  ArrowUpFromLine,
  CircleAlert,
  Gauge,
  Info,
  RefreshCw,
  Signal,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { AdapterInfo, ConnectionInfo, ConnectionSample, NetworkInfo } from '../types';
import {
  clamp,
  cx,
  formatBssType,
  formatClock,
  formatRate,
  isValidRssi,
  qualityWord,
} from '../lib/format';
import { CHART_PALETTE } from '../lib/format';
import {
  TimeSeriesCanvas,
  type ChartTheme,
  type TimeSeries,
  type TimeSeriesPoint,
} from './charts-canvas';
import { EmptyState } from './ui';
import { useI18n } from '../hooks/useI18n';
import { localizeBackendValue } from '../lib/i18n';

export interface ConnectionViewProps {
  adapter: AdapterInfo | null;
  connection: ConnectionInfo | null;
  error: string | null;
  history: ConnectionSample[];
  theme: ChartTheme;
  onDisconnect: () => Promise<void>;
  onRetry: () => void;
  onOpenDetails: (net: NetworkInfo) => void;
}

const RADIO: Array<{ key: string; label: string; match: (phys: string) => boolean }> = [
  { key: 'a', label: '802.11a', match: (p) => p.includes('802.11a') },
  { key: 'b', label: '802.11b', match: (p) => p.includes('802.11b') },
  { key: 'g', label: '802.11g', match: (p) => p.includes('802.11g') || p.includes('802.11a/g') },
  { key: 'n', label: '802.11n', match: (p) => p.includes('802.11n') },
  { key: 'ac', label: '802.11ac', match: (p) => p.includes('802.11ac') },
  { key: 'ax', label: '802.11ax', match: (p) => p.includes('802.11ax') },
  { key: 'be', label: '802.11be', match: (p) => p.includes('802.11be') },
];

function Dash() {
  return <span className="dash">—</span>;
}

function PropRow({
  label,
  value,
  mono,
}: {
  label: string;
  value: ReactNode;
  mono?: boolean;
}) {
  const empty = value == null || value === '';
  return (
    <tr>
      <th scope="row">{label}</th>
      <td className={cx(mono && 'mono')}>{empty ? <Dash /> : value}</td>
    </tr>
  );
}

function MetricCard({
  title,
  unit,
  icon,
  points,
  color,
  domain,
  ticks,
  theme,
  emptyText,
  decimals = 0,
}: {
  title: string;
  unit: string;
  icon: ReactNode;
  points: TimeSeriesPoint[];
  color: string;
  domain: [number, number];
  ticks: number[];
  theme: ChartTheme;
  emptyText: string;
  decimals?: number;
}) {
  const { t } = useI18n();
  const stats = useMemo(() => {
    if (points.length === 0) return null;
    const values = points.map((p) => p.v);
    const sum = values.reduce((a, b) => a + b, 0);
    const fmt = (v: number) => v.toFixed(decimals);
    return {
      current: fmt(values[values.length - 1]),
      min: fmt(Math.min(...values)),
      max: fmt(Math.max(...values)),
      avg: fmt(sum / values.length),
      lastT: points[points.length - 1].t,
    };
  }, [points, decimals]);

  const series: TimeSeries[] = useMemo(
    () => [{ id: title, name: title, color, points }],
    [title, color, points],
  );

  return (
    <section className="metric-card" aria-label={t('connection.metric.aria', { title, unit })}>
      <div className="metric-head">
        <div className="metric-title">
          {icon}
          <h3>{title}</h3>
          <span className="metric-unit mono">{unit}</span>
        </div>
        <span className="metric-time mono">
          {stats
            ? t('connection.metric.updated', { time: formatClock(stats.lastT) })
            : t('connection.metric.noData')}
        </span>
      </div>

      <div className="metric-stats">
        {(
          [
            [t('connection.metric.current'), stats?.current, true],
            [t('connection.metric.min'), stats?.min, false],
            [t('connection.metric.max'), stats?.max, false],
            [t('connection.metric.avg'), stats?.avg, false],
          ] as Array<[string, string | undefined, boolean]>
        ).map(([label, value, accent]) => (
          <div className="metric-stat" key={label}>
            <span className="metric-stat-label">{label}</span>
            <span
              className="metric-stat-val mono"
              style={accent && value != null ? { color } : undefined}
            >
              {value ?? '—'}
            </span>
          </div>
        ))}
      </div>

      <div className="metric-chart">
        <TimeSeriesCanvas
          series={series}
          theme={theme}
          yDomain={domain}
          yTicks={ticks}
          emptyText={emptyText}
        />
      </div>
    </section>
  );
}

export function ConnectionView({
  adapter,
  connection,
  error,
  history,
  theme,
  onDisconnect,
  onRetry,
  onOpenDetails,
}: ConnectionViewProps) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const connected = Boolean(connection?.connected);

  // Reset the disconnect spinner whenever the adapter or link state changes.
  useEffect(() => {
    setBusy(false);
  }, [adapter?.id, connected]);

  const rssiPoints = useMemo<TimeSeriesPoint[]>(
    () =>
      connected
        ? history.map((sample) => ({ t: sample.t, v: sample.rssi }))
        : [],
    [connected, history],
  );
  const qualityPoints = useMemo<TimeSeriesPoint[]>(
    () =>
      connected
        ? history.map((sample) => ({ t: sample.t, v: clamp(sample.quality, 0, 100) }))
        : [],
    [connected, history],
  );

  const handleDisconnect = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onDisconnect();
    } finally {
      setBusy(false);
    }
  };

  const palette = CHART_PALETTE[theme];

  let body: ReactNode;
  if (!adapter) {
    body = (
      <EmptyState
        icon={<WifiOff size={26} />}
        title={t('connection.noAdapterTitle')}
        text={t('connection.noAdapterText')}
      />
    );
  } else if (!connection) {
    body = error ? (
      <EmptyState
        icon={<CircleAlert size={26} />}
        title={t('connection.loadErrorTitle')}
        text={error}
        action={
          <button type="button" className="btn btn-outline btn-sm" onClick={onRetry}>
            <RefreshCw size={14} />
            {t('connection.retry')}
          </button>
        }
      />
    ) : (
      <EmptyState
        icon={<RefreshCw size={26} className="spin" />}
        title={t('connection.loadingTitle')}
        text={t('connection.loadingText')}
      />
    );
  } else {
    const conn = connection;
    const phys = adapter.supportedPhys;
    const radioActive = (match: (p: string) => boolean) => phys.some(match);
    const rssiValid = isValidRssi(conn.rssiDbm);

    body = (
      <div className="conn-layout">
        <div className="conn-left">
          <section className="panel conn-card">
            <div className="conn-card-head">
              <div className="conn-card-title">
                <Wifi size={15} />
                <h2>{t('connection.cardTitle')}</h2>
                <span className={cx('pill', connected ? 'pill-green' : 'pill-amber')}>
                  {connected ? t('connection.connected') : t('connection.disconnected')}
                </span>
              </div>
              {conn.network && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => onOpenDetails(conn.network as NetworkInfo)}
                  title={t('connection.openCardTitle')}
                >
                  <Info size={13} />
                  {t('connection.networkProperties')}
                </button>
              )}
            </div>

            <div className="conn-signal-strip">
              <div className="conn-signal-main">
                <span
                  className="conn-big mono"
                  style={{ color: connected ? palette.series[0] : undefined }}
                >
                  {connected && rssiValid ? conn.rssiDbm : '—'}
                </span>
                <span className="conn-big-unit mono">{t('common.units.dbm')}</span>
              </div>
              <div className="conn-signal-side">
                <span className="conn-ssid">
                  {connected ? conn.ssid ?? '—' : t('connection.noActiveConnection')}
                </span>
                <span className="conn-meta">
                  {connected
                    ? `${t('format.percent', { value: conn.signalQuality })} · ${qualityWord(conn.signalQuality)}`
                    : t('connection.connectViaSystem')}
                </span>
              </div>
            </div>

            <div className="conn-table-wrap">
              <table className="prop-table">
                <thead>
                  <tr>
                    <th scope="col">{t('connection.table.property')}</th>
                    <th scope="col">{t('connection.table.value')}</th>
                  </tr>
                </thead>
                <tbody>
                  <PropRow
                    label={t('connection.table.adapter')}
                    value={localizeBackendValue(adapter.name)}
                  />
                  <PropRow
                    label={t('connection.table.state')}
                    value={`${localizeBackendValue(conn.state)} · ${localizeBackendValue(adapter.state)}`}
                  />
                  <PropRow label={t('connection.table.ssid')} value={connected ? conn.ssid : null} />
                  <PropRow
                    label={t('connection.table.bssid')}
                    value={connected ? conn.bssid : null}
                    mono
                  />
                  <PropRow
                    label={t('connection.table.profile')}
                    value={connected ? conn.profileName : null}
                  />
                  <PropRow
                    label={t('connection.table.bssType')}
                    value={connected ? formatBssType(conn.bssType) : null}
                  />
                  <PropRow
                    label={t('connection.table.phyType')}
                    value={connected ? conn.phyType : null}
                  />
                  <PropRow
                    label={t('connection.table.authentication')}
                    value={connected ? conn.authAlgorithm : null}
                  />
                  <PropRow
                    label={t('connection.table.cipher')}
                    value={connected ? conn.cipherAlgorithm : null}
                  />
                  <PropRow
                    label={t('connection.table.securityEnabled')}
                    value={
                      connected ? (conn.securityEnabled ? t('common.yes') : t('common.no')) : null
                    }
                  />
                  <PropRow
                    label={t('connection.table.oneX')}
                    value={connected ? (conn.oneXEnabled ? t('common.yes') : t('common.no')) : null}
                  />
                  <PropRow
                    label={t('connection.table.signalQuality')}
                    value={
                      connected ? t('format.percent', { value: conn.signalQuality }) : null
                    }
                    mono
                  />
                  <PropRow
                    label={t('connection.table.rssi')}
                    value={connected && rssiValid ? t('format.rssi', { rssi: conn.rssiDbm }) : null}
                    mono
                  />
                  <PropRow
                    label={t('connection.table.rxRate')}
                    value={connected ? formatRate(conn.rxRateMbps, 1) : null}
                    mono
                  />
                  <PropRow
                    label={t('connection.table.txRate')}
                    value={connected ? formatRate(conn.txRateMbps, 1) : null}
                    mono
                  />
                </tbody>
              </table>
            </div>

            <div className="radio-block">
              <div className="radio-title">
                <Antenna size={14} />
                <span>{t('connection.radio.title')}</span>
                <span className="radio-sub">{t('connection.radio.sub')}</span>
              </div>
              <div className="radio-chips" role="list" aria-label={t('connection.radio.aria')}>
                {RADIO.map((item) => {
                  const on = radioActive(item.match);
                  const activeNow =
                    connected &&
                    conn.phyType != null &&
                    item.label.toLowerCase().includes(conn.phyType.toLowerCase());
                  return (
                    <span
                      key={item.key}
                      role="listitem"
                      className={cx('radio-chip', on ? 'is-on' : 'is-off', activeNow && 'is-current')}
                      title={
                        on
                          ? t('connection.radio.supported', {
                              label: item.label,
                              current: activeNow ? t('connection.radio.current') : '',
                            })
                          : t('connection.radio.unsupported', { label: item.label })
                      }
                    >
                      <i />
                      {item.label}
                    </span>
                  );
                })}
              </div>
              {phys.length > 0 && (
                <div className="radio-raw mono" title={t('connection.radio.rawTitle')}>
                  {phys.join(' · ')}
                </div>
              )}
            </div>

            <button
              type="button"
              className="btn btn-danger conn-disconnect"
              onClick={() => void handleDisconnect()}
              disabled={!connected || busy}
              title={t('connection.disconnectTitle')}
            >
              <WifiOff size={15} />
              <span>{busy ? t('connection.disconnecting') : t('connection.disconnect')}</span>
            </button>
          </section>
        </div>

        <div className="conn-charts">
          {error && (
            <div className="conn-error" role="alert">
              <CircleAlert size={14} />
              <span>{error}</span>
            </div>
          )}
          <MetricCard
            title={t('connection.strength')}
            unit={t('common.units.dbm')}
            icon={<Signal size={15} />}
            points={rssiPoints}
            color={palette.series[0]}
            domain={[-100, -20]}
            ticks={[-100, -80, -60, -40, -20]}
            theme={theme}
            emptyText={t('connection.rssiEmpty')}
          />
          <MetricCard
            title={t('connection.quality')}
            unit={t('common.units.percent')}
            icon={<Gauge size={15} />}
            points={qualityPoints}
            color={palette.series[2]}
            domain={[0, 100]}
            ticks={[0, 25, 50, 75, 100]}
            theme={theme}
            emptyText={t('connection.qualityEmpty')}
          />
          <div className="conn-rates">
            <div className="conn-rate">
              <ArrowDownToLine size={15} />
              <span className="conn-rate-label">{t('connection.rxRate')}</span>
              <span className="conn-rate-value mono">
                {connected ? formatRate(conn.rxRateMbps, 1) : '—'}
              </span>
            </div>
            <div className="conn-rate">
              <ArrowUpFromLine size={15} />
              <span className="conn-rate-label">{t('connection.txRate')}</span>
              <span className="conn-rate-value mono">
                {connected ? formatRate(conn.txRateMbps, 1) : '—'}
              </span>
            </div>
            <div className="conn-rate">
              <Activity size={15} />
              <span className="conn-rate-label">{t('connection.samples')}</span>
              <span className="conn-rate-value mono">{connected ? history.length : 0}</span>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="view view-fill conn-view">
      <div className="view-head">
        <div className="view-head-text">
          <h1>{t('connection.pageTitle')}</h1>
          <p>{t('connection.pageText')}</p>
        </div>
        <div className="view-head-actions">
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={onRetry}
            title={t('connection.refreshTitle')}
          >
            <RefreshCw size={14} />
            {t('connection.refresh')}
          </button>
        </div>
      </div>
      <div className="view-body">{body}</div>
    </div>
  );
}
