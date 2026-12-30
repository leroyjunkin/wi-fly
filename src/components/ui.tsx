import type { ReactNode } from 'react';
import { cx } from '../lib/format';
import { useI18n } from '../hooks/useI18n';

export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={cx('switch', checked && 'is-on')}
      onClick={(event) => {
        event.stopPropagation();
        onChange(!checked);
      }}
    >
      <span className="switch-thumb" />
    </button>
  );
}

export function EmptyState({
  icon,
  title,
  text,
  action,
  children,
  compact,
}: {
  icon: ReactNode;
  title: string;
  text?: string;
  action?: ReactNode;
  children?: ReactNode;
  compact?: boolean;
}) {
  return (
    <div className={cx('empty-state', compact && 'is-compact')}>
      <div className="empty-icon">{icon}</div>
      <div className="empty-title">{title}</div>
      {text && <p className="empty-text">{text}</p>}
      {children}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

export function SignalBars({ quality, className }: { quality: number; className?: string }) {
  const { t } = useI18n();
  const label = t('common.signalQualityAria', { quality });
  const active = quality >= 80 ? 4 : quality >= 60 ? 3 : quality >= 40 ? 2 : quality >= 20 ? 1 : 0;
  const color =
    quality >= 80
      ? 'var(--c-green)'
      : quality >= 60
        ? 'var(--c-cyan)'
        : quality >= 40
          ? 'var(--c-amber)'
          : quality >= 20
            ? 'var(--c-orange)'
            : 'var(--c-rose)';
  return (
    <span
      className={cx('sig-bars', className)}
      role="img"
      aria-label={label}
      title={label}
    >
      {[0, 1, 2, 3].map((i) => (
        <i
          key={i}
          className={cx('sig-bar', i < active && 'is-on')}
          style={i < active ? { background: color } : undefined}
        />
      ))}
    </span>
  );
}

export function Pill({
  children,
  tone = 'neutral',
  title,
}: {
  children: ReactNode;
  tone?: 'neutral' | 'green' | 'cyan' | 'amber' | 'rose' | 'violet';
  title?: string;
}) {
  return (
    <span className={cx('pill', `pill-${tone}`)} title={title}>
      {children}
    </span>
  );
}
