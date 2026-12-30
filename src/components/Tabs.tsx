import { useCallback, type KeyboardEvent, type ReactNode } from 'react';
import {
  BarChart3,
  PanelLeftClose,
  PanelLeftOpen,
  Radar,
  Settings,
  Wifi,
} from 'lucide-react';
import type { TabId } from '../types';
import { IS_TAURI } from '../lib/api';
import { cx } from '../lib/format';
import type { Translate } from '../lib/i18n';
import { useI18n } from '../hooks/useI18n';

interface TabDef {
  id: TabId;
  label: string;
  short: string;
  icon: ReactNode;
}

function tabsList(t: Translate): TabDef[] {
  return [
    { id: 'scanner', label: t('tabs.scanner'), short: t('tabs.scanner'), icon: <Wifi size={16} /> },
    {
      id: 'connection',
      label: t('tabs.connection'),
      short: t('tabs.connectionShort'),
      icon: <Radar size={16} />,
    },
    {
      id: 'stats',
      label: t('tabs.stats'),
      short: t('tabs.statsShort'),
      icon: <BarChart3 size={16} />,
    },
  ];
}

function moveFocus(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
  const list = event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"], [data-tab]');
  const items = Array.from(list);
  const index = items.indexOf(document.activeElement as HTMLButtonElement);
  if (index < 0) return;
  event.preventDefault();
  const next = (index + (event.key === 'ArrowRight' ? 1 : items.length - 1)) % items.length;
  items[next]?.focus();
  items[next]?.click();
}

interface TabsProps {
  tab: TabId;
  onChange: (tab: TabId) => void;
  networkCount?: number;
  /** Reserved for the future unified Monitor Mode engine (not rendered yet). */
  monitorMode?: boolean;
}

interface NavRailProps extends TabsProps {
  /** Icon-only 48px rail (collapsed) or 180px rail with labels. */
  collapsed: boolean;
  onToggle: () => void;
  onOpenPrefs: () => void;
}

/**
 * qui-style vertical navigation rail pinned to the left edge. It always keeps
 * a 48px strip with section icons; expanding shows labels (180px). The toggle
 * lives at the top, Settings is docked to the bottom.
 */
export function NavRail({
  tab,
  onChange,
  networkCount = 0,
  collapsed,
  onToggle,
  onOpenPrefs,
}: NavRailProps) {
  const { t } = useI18n();
  const tabs = tabsList(t);
  const toggleLabel = collapsed ? t('tabs.expand') : t('tabs.collapse');
  return (
    <nav
      className={cx('nav-rail', collapsed && 'is-collapsed')}
      aria-label={t('tabs.navAria')}
      data-collapsed={collapsed ? 'true' : 'false'}
    >
      <div className="nav-rail-top">
        <button
          type="button"
          className="nav-rail-btn nav-rail-toggle"
          onClick={onToggle}
          aria-label={toggleLabel}
          title={toggleLabel}
          aria-expanded={!collapsed}
        >
          <span className="nav-rail-icon">
            {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
          </span>
          <span className="nav-rail-label">
            {collapsed ? t('tabs.expandShort') : t('tabs.collapseShort')}
          </span>
        </button>
      </div>

      <div className="nav-rail-items">
        {tabs.map((item) => {
          const active = item.id === tab;
          return (
            <button
              key={item.id}
              type="button"
              className={cx('nav-rail-item', active && 'is-active')}
              onClick={() => onChange(item.id)}
              aria-label={item.label}
              title={item.label}
              aria-current={active ? 'page' : undefined}
            >
              <span className="nav-rail-icon">{item.icon}</span>
              <span className="nav-rail-label">{item.label}</span>
              {item.id === 'scanner' && networkCount > 0 && (
                <span className="nav-rail-badge mono">{networkCount}</span>
              )}
            </button>
          );
        })}
      </div>

      <div className="nav-rail-foot">
        <button
          type="button"
          className="nav-rail-item nav-rail-settings"
          onClick={onOpenPrefs}
          aria-label={t('tabs.settings')}
          title={t('tabs.settings')}
        >
          <span className="nav-rail-icon">
            <Settings size={16} />
          </span>
          <span className="nav-rail-label">{t('tabs.settings')}</span>
        </button>
      </div>
    </nav>
  );
}

export function TabsBar({ tab, onChange, networkCount }: TabsProps) {
  const { t } = useI18n();
  const tabs = tabsList(t);
  return (
    <nav
      className="tabs"
      role="tablist"
      aria-label={t('tabs.navAria')}
      onKeyDown={moveFocus}
    >
      {tabs.map((item) => {
        const active = item.id === tab;
        let badge: ReactNode = null;
        if (item.id === 'scanner' && networkCount != null && networkCount > 0) {
          badge = <span className="tab-count">{networkCount}</span>;
        }
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            className={cx('tab', active && 'is-active')}
            onClick={() => onChange(item.id)}
          >
            {item.icon}
            <span>{item.label}</span>
            {badge}
          </button>
        );
      })}
    </nav>
  );
}

export function BottomTabBar({ tab, onChange }: TabsProps) {
  const { t } = useI18n();
  const tabs = tabsList(t);
  const select = useCallback(
    (id: TabId) => {
      onChange(id);
    },
    [onChange],
  );
  return (
    <nav className="bottom-tabs" aria-label={t('tabs.navAria')} onKeyDown={moveFocus}>
      {tabs.map((item) => {
        const active = item.id === tab;
        return (
          <button
            key={item.id}
            type="button"
            data-tab={item.id}
            aria-current={active ? 'page' : undefined}
            className={cx('bottom-tab', active && 'is-active')}
            onClick={() => select(item.id)}
          >
            <span className="bottom-tab-icon">
              {item.icon}
              {item.id === 'stats' && IS_TAURI && <i className="bottom-tab-dot bottom-tab-dot-muted" />}
            </span>
            <span className="bottom-tab-label">{item.short}</span>
          </button>
        );
      })}
    </nav>
  );
}
