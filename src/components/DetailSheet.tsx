import { useEffect, useMemo, useRef } from 'react';
import {
  Clock,
  Copy,
  EyeOff,
  History,
  RadioTower,
  RefreshCw,
  ShieldCheck,
  TriangleAlert,
  Wifi,
  X,
} from 'lucide-react';
import type { DetailState, NetworkInfo, Settings } from '../types';
import { useEnterOpen } from '../hooks/useEnterOpen';
import {
  bandLabel,
  cx,
  displaySsid,
  formatDateTime,
  genHex,
  qualityColor,
  qualityHex,
  qualityWord,
  securityHex,
  securityShort,
  widthLabel,
} from '../lib/format';
import { Sparkline, type ChartTheme } from './charts-canvas';
import { IeTree, NetworkDetails } from './NetworkDetails';
import { SignalBars } from './ui';
import { useI18n } from '../hooks/useI18n';

export interface DetailSheetProps {
  detail: DetailState;
  connected: boolean;
  theme: ChartTheme;
  settings: Settings;
  /** Live RSSI samples of the selected network for the LizardSystems timeline. */
  history: Array<{ t: number; rssi: number; quality: number }>;
  refreshing: boolean;
  onRefresh: () => void;
  onClose: () => void;
  onCopyReport: () => void;
  onCopySsid: (net: NetworkInfo) => void;
  onCopyBssid: (net: NetworkInfo) => void;
  onConnect: (net: NetworkInfo) => void;
  /** Adds the BSSID to the local ignore list (blacklist). */
  onIgnore: (net: NetworkInfo) => void;
}

export function DetailSheet({
  detail,
  connected,
  theme,
  settings,
  history,
  onRefresh,
  onClose,
  onCopyReport,
  onCopySsid,
  onCopyBssid,
  onConnect,
  onIgnore,
}: DetailSheetProps) {
  const { t } = useI18n();
  const net = detail.snapshot;
  const sheetRef = useRef<HTMLElement>(null);
  const enterOpen = useEnterOpen();

  useEffect(() => {
    sheetRef.current?.focus({ preventScroll: true });
  }, [net.bssid]);

  const { points, min, avg, max } = useMemo(() => {
    const values = detail.history.map((h) => h.rssi);
    const pts = detail.history.map((h) => ({ t: h.t, v: h.rssi }));
    if (values.length === 0) {
      return { points: [{ t: detail.capturedAt, v: net.rssi }], min: net.rssi, avg: net.rssi, max: net.rssi };
    }
    const sum = values.reduce((a, b) => a + b, 0);
    return {
      points: pts,
      min: Math.min(...values),
      max: Math.max(...values),
      avg: Math.round(sum / values.length),
    };
  }, [detail.history, detail.capturedAt, net.rssi]);

  const refreshing = detail.refreshing;
  const vendorText = net.isLaa ? t('table.laa') : net.vendor ?? t('table.vendorUnknown');

  return (
    <div className={cx('sheet-layer', enterOpen && 'is-open')}>
      <div className="sheet-backdrop" onClick={onClose} aria-hidden="true" />
      <aside
        ref={sheetRef}
        className={cx('detail-sheet', net.offline && 'is-offline')}
        role="dialog"
        aria-modal="true"
        aria-labelledby="detail-sheet-title"
        tabIndex={-1}
      >
        <header className="sheet-head">
          <div className="sheet-title-wrap">
            <div className="sheet-title-line">
              <h2 id="detail-sheet-title" className="sheet-title">
                {displaySsid(net)}
              </h2>
              {connected && <span className="pill pill-green">{t('sheet.connected')}</span>}
              {net.offline && (
                <span
                  className="pill pill-amber"
                  title={
                    net.offlineSince
                      ? t('sheet.offlineSince', { time: formatDateTime(net.offlineSince) })
                      : t('sheet.offlineNotSeen')
                  }
                >
                  {t('sheet.offline')}
                </span>
              )}
              {detail.updated && (
                <span className="pill pill-neutral">{t('sheet.updatedManually')}</span>
              )}
            </div>
            <div className="sheet-sub mono">
              <span>{net.bssid}</span>
              <span className="sheet-sub-sep">·</span>
              <span>{vendorText}</span>
            </div>
          </div>
          <div className="sheet-head-actions">
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={onRefresh}
              disabled={refreshing}
              title={t('sheet.refreshTitle')}
            >
              <RefreshCw size={14} className={refreshing ? 'spin' : undefined} />
              <span>{refreshing ? t('sheet.refreshing') : t('sheet.refresh')}</span>
            </button>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={onCopyReport}
              title={t('sheet.copyReportTitle')}
            >
              <Copy size={14} />
              <span className="sheet-btn-label">{t('sheet.copyReport')}</span>
            </button>
            <button
              type="button"
              className="icon-btn sheet-close"
              onClick={onClose}
              aria-label={t('sheet.closeAria')}
              title={t('sheet.closeTitle')}
            >
              <X size={17} />
            </button>
          </div>
        </header>

        {detail.error && (
          <div className="sheet-error" role="alert">
            <TriangleAlert size={15} />
            <span>{detail.error}</span>
          </div>
        )}

        <div className="sheet-scroll">
          <section className="sheet-hero">
            <div className="hero-top">
              <div className="hero-main">
                <div className="hero-rssi">
                  <span className="hero-rssi-val mono" style={{ color: qualityColor(net.quality) }}>
                    {net.rssi}
                  </span>
                  <span className="hero-unit mono">{t('common.units.dbm')}</span>
                  <SignalBars quality={net.quality} className="hero-bars" />
                </div>
                <div className="hero-meta">
                  <span>
                    <b className="mono">{t('format.percent', { value: net.quality })}</b> ·{' '}
                    {qualityWord(net.quality)}
                  </span>
                  <span>
                    {net.generation} · {net.standard} · {net.phyType}
                  </span>
                  <span>
                    {bandLabel(net.band)} · {t('sheet.channelWord', { channel: net.channel })} ·{' '}
                    {widthLabel(net.width)}
                  </span>
                  <span className="hero-tags">
                    <span className="sec-cell">
                      <i style={{ background: securityHex(net.securityCategory) }} />
                      {securityShort(net.securityCategory)}
                    </span>
                    <span className="std-badge mono" style={{ color: genHex(net.generationRank) }}>
                      {net.standard}
                    </span>
                  </span>
                </div>
              </div>
              <div className="hero-side">
                <span className="snapshot-chip">
                  <Clock size={13} />
                  <span className="mono">{formatDateTime(detail.capturedAt)}</span>
                </span>
              </div>
            </div>
            <p className="hero-note">{t('sheet.note')}</p>
          </section>

          <section className="sheet-trend">
            <div className="trend-head">
              <h3>
                <History size={14} />
                {t('sheet.trendTitle')}
              </h3>
              <div className="trend-stats mono">
                <span>
                  {t('sheet.min')} <b>{min}</b>
                </span>
                <span>
                  {t('sheet.avg')} <b>{avg}</b>
                </span>
                <span>
                  {t('sheet.max')} <b>{max}</b>
                </span>
                <span>
                  {t('sheet.samples')} <b>{detail.history.length}</b>
                </span>
              </div>
            </div>
            <Sparkline points={points} color={qualityHex(net.quality)} theme={theme} height={64} />
          </section>

          <div className="sheet-actions-row">
            <button type="button" className="btn btn-primary btn-sm" onClick={() => onConnect(net)}>
              <Wifi size={14} />
              {connected ? t('sheet.reconnect') : t('sheet.connect')}
            </button>
            <button type="button" className="btn btn-outline btn-sm" onClick={() => onCopySsid(net)}>
              <Copy size={13} />
              {t('sheet.copySsid')}
            </button>
            <button type="button" className="btn btn-outline btn-sm" onClick={() => onCopyBssid(net)}>
              <Copy size={13} />
              {t('sheet.copyBssid')}
            </button>
            <button
              type="button"
              className="btn btn-outline btn-sm sheet-ignore-btn"
              onClick={() => onIgnore(net)}
              title={t('sheet.ignoreTitle')}
            >
              <EyeOff size={13} />
              {t('sheet.ignore')}
            </button>
          </div>

          <NetworkDetails net={net} history={history} settings={settings} theme={theme} />

          <section className="sheet-section">
            <h3 className="sheet-section-title">
              <RadioTower size={14} />
              {t('sheet.neighborsTitle')}
              <span className="sheet-section-count mono">{detail.neighbors.length}</span>
            </h3>
            {detail.neighbors.length === 0 ? (
              <p className="sheet-muted">{t('sheet.noNeighbors')}</p>
            ) : (
              <div className="neighbor-list">
                {detail.neighbors.map((n) => (
                  <div className="neighbor-row" key={n.bssid}>
                    <span className="neighbor-name">{displaySsid(n)}</span>
                    <span className="neighbor-meta mono">
                      <b style={{ color: qualityColor(n.quality) }}>
                        {t('format.rssi', { rssi: n.rssi })}
                      </b>{' '}
                      · {t('format.percent', { value: n.quality })} · {widthLabel(n.width)} ·{' '}
                      {n.bssid}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="sheet-section">
            <h3 className="sheet-section-title">
              <ShieldCheck size={14} />
              {t('sheet.advancedTitle')}
              <span className="sheet-section-count mono">
                {t('sheet.ieCount', { count: net.ieCount ?? net.ies.length })}
              </span>
            </h3>
            <IeTree
              tree={net.ieTree ?? []}
              bssid={net.bssid}
              count={net.ieCount}
              totalBytes={net.ieTotalBytes}
              ies={net.ies}
              rawBytes={net.rawBytes}
            />
          </section>
        </div>
      </aside>
    </div>
  );
}
