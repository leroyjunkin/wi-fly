import { useEffect, useState, type MouseEvent } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Copy, Minus, Square, X } from 'lucide-react';
import { IS_TAURI } from '../lib/api';
import { useI18n } from '../hooks/useI18n';

export interface TitleBarProps {
  onOpenAbout: () => void;
}

export function TitleBar({ onOpenAbout }: TitleBarProps) {
  const { t } = useI18n();
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!IS_TAURI) return;
    const win = getCurrentWindow();
    let disposed = false;
    let unlisten: (() => void) | undefined;
    win
      .isMaximized()
      .then((value) => {
        if (!disposed) setMaximized(value);
      })
      .catch(() => undefined);
    win
      .onResized(() => {
        win
          .isMaximized()
          .then((value) => {
            if (!disposed) setMaximized(value);
          })
          .catch(() => undefined);
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const minimize = () => {
    if (IS_TAURI) void getCurrentWindow().minimize();
  };
  const toggleMaximize = () => {
    if (IS_TAURI) void getCurrentWindow().toggleMaximize();
  };
  const close = () => {
    if (IS_TAURI) void getCurrentWindow().close();
  };
  const onDoubleClick = (event: MouseEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    if (!target.closest('button') && target.closest('[data-tauri-drag-region]')) {
      toggleMaximize();
    }
  };

  return (
    <header className="titlebar" data-tauri-drag-region onDoubleClick={onDoubleClick}>
      <button
        type="button"
        className="brand"
        onClick={onOpenAbout}
        aria-label={t('titlebar.openAbout')}
        title={t('titlebar.openAbout')}
      >
        <img src="/wifly.svg" alt="" className="brand-logo" draggable={false} />
        <span className="brand-name">Wi-Fly</span>
      </button>
      <span className="brand-sub" data-tauri-drag-region>
        {t('titlebar.brandSub')}
      </span>

      <div className="titlebar-spacer" data-tauri-drag-region />

      {IS_TAURI && (
        <div className="window-controls">
          <button
            type="button"
            className="win-btn"
            onClick={minimize}
            aria-label={t('titlebar.window.minimize')}
            title={t('titlebar.window.minimize')}
          >
            <Minus size={15} />
          </button>
          <button
            type="button"
            className="win-btn"
            onClick={toggleMaximize}
            aria-label={maximized ? t('titlebar.window.restore') : t('titlebar.window.maximize')}
            title={maximized ? t('titlebar.window.restore') : t('titlebar.window.maximize')}
          >
            {maximized ? <Copy size={12} /> : <Square size={12} />}
          </button>
          <button
            type="button"
            className="win-btn win-btn-close"
            onClick={close}
            aria-label={t('titlebar.window.close')}
            title={t('titlebar.window.close')}
          >
            <X size={16} />
          </button>
        </div>
      )}
    </header>
  );
}
