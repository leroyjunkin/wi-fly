import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { BarChart3, CircleAlert, RefreshCw } from 'lucide-react';
import type { StatCounterRow, StatStandard, StatisticsSnapshot } from '../types';
import { getStatistics, IS_TAURI } from '../lib/api';
import { CHART_PALETTE, cx, normalizeError } from '../lib/format';
import {
  TimeSeriesCanvas,
  type ChartTheme,
  type TimeSeries,
  type TimeSeriesPoint,
} from './charts-canvas';
import { dateLocale, localizeBackendValue, t } from '../lib/i18n';
import { EmptyState } from './ui';

type Layer = 'phy' | 'mac';

const STANDARDS: StatStandard[] = ['a', 'b', 'g', 'n', 'ac', 'ax', 'be'];
const STANDARD_TITLE: Record<StatStandard, string> = {
  a: '802.11a',
  b: '802.11b',
  g: '802.11g',
  n: '802.11n',
  ac: '802.11ac',
  ax: '802.11ax',
  be: '802.11be',
};

const DEFAULT_SELECTED: Record<Layer, string[]> = {
  phy: ['tx_frames', 'rx_frames', 'tx_retry', 'fcs_error'],
  mac: ['mac_tx', 'mac_rx', 'decrypt_success', 'decrypt_failure'],
};

const HISTORY_LIMIT = 48;

export function WirelessStatsView({
  theme,
  intervalSec = 3,
}: {
  theme: ChartTheme;
  intervalSec?: number;
}) {
  const [available, setAvailable] = useState<boolean | null>(IS_TAURI ? false : null);
  const [stats, setStats] = useState<StatisticsSnapshot | null>(null);
  const [history, setHistory] = useState<Record<string, TimeSeriesPoint[]>>({});
  const [error, setError] = useState<string | null>(null);
  const [layer, setLayer] = useState<Layer>('phy');
  const [selected, setSelected] = useState<Record<Layer, string[]>>(() => ({
    phy: [...DEFAULT_SELECTED.phy],
    mac: [...DEFAULT_SELECTED.mac],
  }));
  const [polls, setPolls] = useState(0);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async (manual = false) => {
    if (IS_TAURI) {
      setAvailable(false);
      return;
    }
    if (manual) setRefreshing(true);
    try {
      const snap = await getStatistics();
      if (!snap) {
        setAvailable(false);
        return;
      }
      setAvailable(true);
      setError(null);
      setStats(snap);
      setPolls((n) => n + 1);
      setHistory((prev) => {
        const next = { ...prev };
        const layers: Array<[Layer, StatCounterRow[]]> = [
          ['phy', snap.phy],
          ['mac', snap.mac],
        ];
        for (const [name, rows] of layers) {
          for (const row of rows) {
            const key = `${name}:${row.id}`;
            const points = next[key] ?? [];
            const last = points[points.length - 1];
            if (last && last.t === snap.timestampMs) continue;
            next[key] = [...points, { t: snap.timestampMs, v: row.total }].slice(-HISTORY_LIMIT);
          }
        }
        return next;
      });
    } catch (err) {
      setError(normalizeError(err));
    } finally {
      if (manual) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    if (IS_TAURI) return;
    void load();
    const timer = window.setInterval(() => void load(), Math.max(1, intervalSec) * 1000);
    return () => window.clearInterval(timer);
  }, [load, intervalSec]);

  const rows = useMemo(
    () => (layer === 'phy' ? stats?.phy ?? [] : stats?.mac ?? []),
    [layer, stats],
  );
  const selectedIds = selected[layer];
  const palette = CHART_PALETTE[theme];

  const series = useMemo<TimeSeries[]>(
    () =>
      selectedIds.map((id, index) => {
        const row = rows.find((item) => item.id === id);
        return {
          id,
          name: row?.name ?? id,
          color: palette.series[index % palette.series.length],
          points: history[`${layer}:${id}`] ?? [],
        };
      }),
    [selectedIds, rows, history, layer, palette],
  );

  const toggleCounter = useCallback(
    (id: string) => {
      setSelected((prev) => {
        const list = prev[layer];
        return {
          ...prev,
          [layer]: list.includes(id) ? list.filter((item) => item !== id) : [...list, id],
        };
      });
    },
    [layer],
  );

  const lastUpdate = stats ? new Date(stats.timestampMs) : null;

  let body: ReactNode;
  if (available === false) {
    body = (
      <div className="view-body">
        <EmptyState
          icon={<BarChart3 size={28} />}
          title={t('stats.unavailableTitle')}
          text={t('stats.unavailableText')}
        >
          <div className="std-chips" aria-hidden="true">
            {STANDARDS.map((std) => (
              <span key={std} className="chip mono">
                {STANDARD_TITLE[std]}
              </span>
            ))}
          </div>
        </EmptyState>
      </div>
    );
  } else if (!stats) {
    body = (
      <div className="view-body">
        {error ? (
          <EmptyState
            icon={<CircleAlert size={26} />}
            title={t('stats.errorTitle')}
            text={error}
            action={
              <button type="button" className="btn btn-outline btn-sm" onClick={() => void load(true)}>
                <RefreshCw size={14} />
                {t('stats.retry')}
              </button>
            }
          />
        ) : (
          <EmptyState
            icon={<RefreshCw size={26} className="spin" />}
            title={t('stats.loadingTitle')}
            text={t('stats.loadingText')}
          />
        )}
      </div>
    );
  } else {
    body = (
      <div className="view-body stats-body">
        {error && (
          <div className="banner banner-warn" role="alert">
            <CircleAlert size={14} />
            <span>{t('stats.banner', { error })}</span>
          </div>
        )}

        <div className="stats-bar">
          <div className="subtabs" role="tablist" aria-label={t('stats.tabsAria')}>
            {(['phy', 'mac'] as Layer[]).map((item) => (
              <button
                key={item}
                type="button"
                role="tab"
                aria-selected={layer === item}
                className={cx('subtab', layer === item && 'is-active')}
                onClick={() => setLayer(item)}
              >
                <span>{item === 'phy' ? t('stats.phyLayer') : t('stats.macLayer')}</span>
                <span className="subtab-count mono">
                  {item === 'phy' ? stats.phy.length : stats.mac.length}
                </span>
              </button>
            ))}
          </div>
          <span className="pane-hint">
            {layer === 'phy' ? t('stats.hintPhy') : t('stats.hintMac')}
            {t('stats.onChart', { count: selectedIds.length })}
            <b className="mono">{selectedIds.length}</b>
          </span>
        </div>

        <section className="panel stats-chart">
          <div className="stats-chart-head">
            <div>
              <h3>{t('stats.chartTitle')}</h3>
              <p>{t('stats.chartText')}</p>
            </div>
            <div className="stat-legend" aria-label={t('stats.legendAria')}>
              {series.length === 0 ? (
                <span className="stat-legend-empty">{t('stats.legendEmpty')}</span>
              ) : (
                series.map((item) => (
                  <span className="legend-item" key={item.id}>
                    <i style={{ background: item.color }} />
                    {localizeBackendValue(item.name)}
                  </span>
                ))
              )}
            </div>
          </div>
          <div className="stats-chart-body">
            <TimeSeriesCanvas
              series={series}
              theme={theme}
              emptyText={t('stats.chartEmpty')}
            />
          </div>
        </section>

        <section className="panel stats-table-panel">
          <div className="table-wrap">
            <table className="stats-table">
              <thead>
                <tr>
                  <th className="st-check" title={t('stats.checkTitle')}>
                    <BarChart3 size={13} />
                  </th>
                  <th className="st-name">{t('stats.columns.counter')}</th>
                  {STANDARDS.map((std) => (
                    <th key={std} className="num mono" title={STANDARD_TITLE[std]}>
                      {std}
                    </th>
                  ))}
                  <th className="num mono st-total">{t('stats.columns.total')}</th>
                  <th className="st-desc">{t('stats.columns.description')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const on = selectedIds.includes(row.id);
                  return (
                    <tr
                      key={row.id}
                      className={cx('stats-row', on && 'is-on')}
                      onClick={() => toggleCounter(row.id)}
                    >
                      <td className="st-check" onClick={(event) => event.stopPropagation()}>
                        <input
                          type="checkbox"
                          className="cbx"
                          checked={on}
                          onChange={() => toggleCounter(row.id)}
                          aria-label={t('stats.checkboxAria', { name: row.name })}
                        />
                      </td>
                      <td className="st-name">{row.name}</td>
                      {STANDARDS.map((std) => (
                        <td key={std} className="num mono">
                          {row.values[std].toLocaleString(dateLocale())}
                        </td>
                      ))}
                      <td className="num mono st-total">
                        {row.total.toLocaleString(dateLocale())}
                      </td>
                      <td className="st-desc">{localizeBackendValue(row.description)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="view view-fill stats-view">
      <div className="view-head">
        <div className="view-head-text">
          <h1>{t('stats.pageTitle')}</h1>
          <p>{t('stats.pageText')}</p>
        </div>
        <div className="view-head-actions">
          {available && (
            <span className="live-chip" title={t('stats.live.title')}>
              <i />
              {t('stats.live.tag')} · {t('stats.live.polls', { count: polls })}
              {lastUpdate
                ? ` · ${lastUpdate.toLocaleTimeString(dateLocale(), { hour12: false })}`
                : ''}
            </span>
          )}
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={() => void load(true)}
            disabled={available === false || refreshing}
          >
            <RefreshCw size={14} className={refreshing ? 'spin' : undefined} />
            {t('stats.refresh')}
          </button>
        </div>
      </div>
      {body}
    </div>
  );
}
