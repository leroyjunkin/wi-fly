import { useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import type { AdapterInfo } from '../types';
import type { SnapshotMeta } from '../hooks/useScanner';
import { IS_TAURI } from '../lib/api';
import { cx, formatDateTime } from '../lib/format';
import { localizeBackendValue } from '../lib/i18n';
import { useI18n } from '../hooks/useI18n';

type Unlisten = () => void;

interface DatabaseProgress {
  stage: 'oui' | 'regdb';
  downloaded: number;
  total: number | null;
  percent: number | null;
  error?: string | null;
}

const PROGRESS_INACTIVITY_MS = 2500;

export interface StatusBarProps {
  total: number;
  active: number;
  displayed: number;
  adapter: AdapterInfo | null;
  adapterLoading: boolean;
  scanning: boolean;
  paused: boolean;
  intervalSec: number;
  snapshot: SnapshotMeta | null;
  scanError: string | null;
}

export function StatusBar({
  total,
  active,
  displayed,
  adapter,
  adapterLoading,
  scanning,
  paused,
  intervalSec,
  snapshot,
  scanError,
}: StatusBarProps) {
  const { t } = useI18n();
  const [dbProgress, setDbProgress] = useState<DatabaseProgress | null>(null);
  const hideTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!IS_TAURI) return;

    let disposed = false;
    let unlistenProgress: Unlisten | null = null;
    let unlistenUpdated: Unlisten | null = null;
    let unlistenError: Unlisten | null = null;

    const clearHideTimer = () => {
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
    };

    const resetProgress = () => {
      clearHideTimer();
      setDbProgress(null);
    };

    const restartInactivityTimer = () => {
      clearHideTimer();
      hideTimerRef.current = window.setTimeout(() => {
        hideTimerRef.current = null;
        if (disposed) return;
        setDbProgress(null);
      }, PROGRESS_INACTIVITY_MS);
    };

    void listen<DatabaseProgress>('databases-progress', (event) => {
      if (disposed) return;
      const payload = event.payload;
      if (!payload || payload.error || (payload.stage !== 'oui' && payload.stage !== 'regdb')) {
        resetProgress();
        return;
      }
      setDbProgress(payload);
      restartInactivityTimer();
    }).then((unlisten) => {
      if (disposed) unlisten();
      else unlistenProgress = unlisten;
    });

    void listen<unknown>('databases-updated', () => {
      if (disposed) return;
      resetProgress();
    }).then((unlisten) => {
      if (disposed) unlisten();
      else unlistenUpdated = unlisten;
    });

    void listen<unknown>('databases-error', () => {
      if (disposed) return;
      resetProgress();
    }).then((unlisten) => {
      if (disposed) unlisten();
      else unlistenError = unlisten;
    });

    return () => {
      disposed = true;
      clearHideTimer();
      unlistenProgress?.();
      unlistenUpdated?.();
      unlistenError?.();
    };
  }, []);

  const tone = scanError
    ? 'rose'
    : snapshot
      ? 'amber'
      : paused
        ? 'amber'
        : scanning
          ? 'cyan'
          : 'green';

  const modeText = scanError
    ? t('statusbar.mode.scanError')
    : snapshot
      ? t('statusbar.mode.snapshot', { time: formatDateTime(snapshot.capturedAt) })
      : paused
        ? t('statusbar.mode.paused')
        : scanning
          ? t('statusbar.mode.scanning')
          : t('statusbar.mode.autoRefresh', { sec: intervalSec });

  const dbPercent = dbProgress
    ? dbProgress.percent ??
      (dbProgress.total != null && dbProgress.total > 0
        ? Math.min(
            100,
            Math.max(0, Math.round((dbProgress.downloaded / dbProgress.total) * 100)),
          )
        : null)
    : null;
  const dbStageLabel = dbProgress
    ? t(dbProgress.stage === 'oui' ? 'statusbar.database.oui' : 'statusbar.database.regdb')
    : '';
  const dbValueText = dbProgress
    ? dbPercent != null
      ? `${dbPercent}%`
      : t('statusbar.database.mb', {
          value: (dbProgress.downloaded / (1024 * 1024)).toFixed(1),
        })
    : '';

  return (
    <footer className="statusbar" aria-label={t('statusbar.aria')}>
      <div className="sb-group">
        <span className="sb-item">
          {t('statusbar.networksFound')} <b className="mono">{total}</b>
        </span>
        <span className="sb-sep" aria-hidden="true">
          |
        </span>
        <span className="sb-item">
          {t('statusbar.active')} <b className="mono">{active}</b>
        </span>
        <span className="sb-sep" aria-hidden="true">
          |
        </span>
        <span className="sb-item">
          {t('statusbar.displayed')} <b className="mono">{displayed}</b>
        </span>
      </div>

      <div className="sb-group sb-right">
        {dbProgress && (
          <>
            <span
              className="sb-item sb-db-progress"
              role="status"
              aria-live="polite"
              aria-label={t('statusbar.database.progressAria')}
              title={`${dbStageLabel} ${dbValueText}`}
            >
              <span className="sb-db-track" aria-hidden="true">
                <span
                  className={cx('sb-db-fill', dbPercent == null && 'is-indeterminate')}
                  style={{ width: `${dbPercent ?? 100}%` }}
                />
              </span>
              <span className="sb-db-text">
                {dbStageLabel} {dbValueText}
              </span>
            </span>
            <span className="sb-sep" aria-hidden="true">
              |
            </span>
          </>
        )}
        <span className="sb-item sb-adapter" title={adapter ? `${adapter.name} · ${adapter.id}` : undefined}>
          <i className={cx('sb-dot', `tone-${tone}`)} />
          {adapter ? (
            <>
              <span className="sb-adapter-name">{adapter.name}</span>
              <span className="sb-muted">· {localizeBackendValue(adapter.state)}</span>
            </>
          ) : (
            <span className="sb-muted">
              {adapterLoading ? t('statusbar.searchingAdapter') : t('statusbar.adapterNotFound')}
            </span>
          )}
        </span>
        <span className="sb-sep" aria-hidden="true">
          |
        </span>
        <span className={cx('sb-item', `sb-mode tone-${tone}`)} title={scanError ?? undefined}>
          {modeText}
        </span>
      </div>
    </footer>
  );
}
