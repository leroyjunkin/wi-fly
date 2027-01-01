import {
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type SyntheticEvent,
} from 'react';
import { getVersion } from '@tauri-apps/api/app';
import { openUrl } from '@tauri-apps/plugin-opener';
import {
  Code2,
  ExternalLink,
  Layers,
  ShieldCheck,
  User,
  X,
} from 'lucide-react';
import { IS_TAURI } from '../lib/api';
import { cx } from '../lib/format';
import { useEnterOpen } from '../hooks/useEnterOpen';
import { useI18n } from '../hooks/useI18n';

const SOURCE_URL = 'https://github.com/leroyjunkin/wi-fly';
const DEVELOPER_URL = 'https://github.com/leroyjunkin';

const BUILD_COMMIT =
  typeof __BUILD_COMMIT__ === 'string' && __BUILD_COMMIT__.trim()
    ? __BUILD_COMMIT__.trim()
    : 'dev';
const FALLBACK_VERSION = BUILD_COMMIT;

const NAME_STYLE = {
  color: '#ffffff',
  background: 'none',
  backgroundClip: 'border-box',
  WebkitBackgroundClip: 'border-box',
  WebkitTextFillColor: '#ffffff',
} as const;

export interface AboutModalProps {
  onClose: () => void;
}

/** Minimalist brand mark: radar rings + Wi-Fi arcs on a night-sky tile. */
function WiFlyMark() {
  return (
    <svg viewBox="0 0 64 64" fill="none" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="about-mark-bg" x1="8" y1="4" x2="56" y2="60" gradientUnits="userSpaceOnUse">
          <stop stopColor="#16233F" />
          <stop offset="1" stopColor="#070B16" />
        </linearGradient>
        <linearGradient id="about-mark-arc" x1="14" y1="20" x2="50" y2="46" gradientUnits="userSpaceOnUse">
          <stop stopColor="#5EEAD4" />
          <stop offset="0.5" stopColor="#38BDF8" />
          <stop offset="1" stopColor="#A78BFA" />
        </linearGradient>
        <radialGradient id="about-mark-glow" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(32 34) rotate(90) scale(24)">
          <stop stopColor="#22D3EE" stopOpacity="0.3" />
          <stop offset="1" stopColor="#22D3EE" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="64" height="64" rx="16" fill="url(#about-mark-bg)" />
      <rect x="0.75" y="0.75" width="62.5" height="62.5" rx="15.25" stroke="white" strokeOpacity="0.14" strokeWidth="1.5" />
      <circle cx="32" cy="34" r="24" fill="url(#about-mark-glow)" />
      <circle cx="32" cy="35" r="25" stroke="#7DD3FC" strokeOpacity="0.16" strokeWidth="0.9" />
      <circle cx="32" cy="35" r="16.5" stroke="#7DD3FC" strokeOpacity="0.1" strokeWidth="0.9" />
      <path d="M32 10v50M7 35h50" stroke="#7DD3FC" strokeOpacity="0.08" strokeWidth="0.9" />
      <path d="M12 32a28 28 0 0 1 40 0" stroke="url(#about-mark-arc)" strokeOpacity="0.38" strokeWidth="3.4" strokeLinecap="round" />
      <path d="M18 36.5a20 20 0 0 1 28 0" stroke="url(#about-mark-arc)" strokeOpacity="0.8" strokeWidth="3.6" strokeLinecap="round" />
      <path d="M23.5 40.5a12.5 12.5 0 0 1 17 0" stroke="url(#about-mark-arc)" strokeWidth="3.8" strokeLinecap="round" />
      <circle cx="32" cy="45.2" r="4.2" fill="#F0FDFA" />
      <circle cx="32" cy="45.2" r="2.1" fill="#0EA5E9" />
    </svg>
  );
}

export function AboutModal({ onClose }: AboutModalProps) {
  const { t } = useI18n();
  const enterOpen = useEnterOpen();
  const [version, setVersion] = useState(FALLBACK_VERSION);
  const dialogRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Tauri reports the real app version; the browser demo keeps the fallback.
  useEffect(() => {
    if (!IS_TAURI) return;
    let alive = true;
    getVersion()
      .then((value) => {
        if (alive && value) setVersion(value);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  // Move focus into the dialog and give it back to the trigger on close.
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus({ preventScroll: true });
    return () => {
      if (previous && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);

  // Capture phase: Escape closes only this modal and never the dialog underneath.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusables = Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      );
      if (focusables.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (event.shiftKey) {
        if (!active || active === first || active === dialog || !dialog.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (!active || active === last || !dialog.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  const stopBackdrop = (event: SyntheticEvent) => event.stopPropagation();

  const openExternal = async (
    event: ReactMouseEvent<HTMLAnchorElement>,
    url: string,
  ) => {
    event.preventDefault();
    if (IS_TAURI) {
      try {
        await openUrl(url);
        return;
      } catch {
        /* fall back to the browser below */
      }
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  return (
    <div className={cx('about-layer', enterOpen && 'is-open')}>
      <div className="about-backdrop" onClick={onClose} aria-hidden="true" />
      <section
        ref={dialogRef}
        className="about-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="about-title"
        aria-describedby="about-desc"
        tabIndex={-1}
        onClick={stopBackdrop}
      >
        <button
          type="button"
          className="icon-btn about-close"
          onClick={onClose}
          aria-label={t('about.closeAria')}
          title={t('about.closeTitle')}
        >
          <X size={16} />
        </button>

        <header className="about-hero">
          <span className="about-logo">
            <WiFlyMark />
          </span>
          <div className="about-hero-text">
            <div className="about-name-row">
              <h2 id="about-title" className="about-name" style={NAME_STYLE}>
                Wi-Fly
              </h2>
              <span className="about-license" title={t('about.version')}>
                {/^v/i.test(version) ? version : `v${version}`}
              </span>
            </div>
            <p className="about-tagline">{t('about.tagline')}</p>
          </div>
        </header>

        <div className="about-body">
          <p className="about-desc" id="about-desc">
            {t('about.description')}
          </p>

          <dl className="about-meta">
            <div className="about-row">
              <dt>
                <Layers size={13} aria-hidden="true" />
                <span>{t('about.build')}</span>
              </dt>
              <dd>
                <span className="about-version mono">{BUILD_COMMIT}</span>
              </dd>
            </div>
            <div className="about-row">
              <dt>
                <User size={13} aria-hidden="true" />
                <span>{t('about.developer')}</span>
              </dt>
              <dd>
                <a
                  className="about-link"
                  href={DEVELOPER_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(event) => void openExternal(event, DEVELOPER_URL)}
                  aria-label={t('about.developerAria')}
                  title={t('about.developerTitle')}
                >
                  <span>{t('about.developerName')}</span>
                  <ExternalLink size={12} aria-hidden="true" />
                </a>
              </dd>
            </div>
            <div className="about-row">
              <dt>
                <Code2 size={13} aria-hidden="true" />
                <span>{t('about.source')}</span>
              </dt>
              <dd>
                <a
                  className="about-link"
                  href={SOURCE_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(event) => void openExternal(event, SOURCE_URL)}
                  aria-label={t('about.sourceAria')}
                  title={t('about.sourceTitle')}
                >
                  <span>{t('about.sourceLink')}</span>
                  <ExternalLink size={12} aria-hidden="true" />
                </a>
              </dd>
            </div>
          </dl>
        </div>

        <footer className="about-foot">
          <ShieldCheck size={12} aria-hidden="true" />
          <span>{t('about.footer')}</span>
        </footer>
      </section>
    </div>
  );
}
