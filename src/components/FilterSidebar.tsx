import { useMemo, type ReactNode } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  ChevronsLeft,
  PanelLeftClose,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import type { NetworkInfo } from '../types';
import {
  BAND_LIST,
  QUALITY_BUCKETS,
  QUALITY_OFFLINE,
  WIDTH_FILTERS,
  bandColor,
  bandLabel,
  cx,
  genFilters,
  inSecurityGroup,
  qualityBucket,
  qualityBucketHex,
  qualityBucketLabel,
  securityFilters,
  widthLabel,
} from '../lib/format';
import {
  DEFAULT_SORT,
  countActiveFilters,
  countFor,
  defaultDirFor,
  isDefaultSort,
  sortOptions,
  type FilterCategory,
  type FilterState,
  type SortKey,
  type SortLevel,
} from '../lib/select';
import { useI18n } from '../hooks/useI18n';

interface FilterSidebarProps {
  networks: NetworkInfo[];
  connectedBssid: string | null;
  filter: FilterState;
  onChange: (patch: Partial<FilterState>) => void;
  onReset: () => void;
  onResetAll: () => void;
  open: boolean;
  collapsed: boolean;
  onDismiss: () => void;
}

interface OptionProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  color: string;
  label: string;
  count: number;
  hint?: string;
}

function OptionRow({ checked, onChange, color, label, count, hint }: OptionProps) {
  return (
    <label className={cx('f-opt', checked && 'is-checked')} title={hint}>
      <input
        type="checkbox"
        className="cbx"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="f-dot" style={{ background: color }} />
      <span className="f-label">{label}</span>
      <span className="f-count mono">{count}</span>
    </label>
  );
}

function QuickRow({
  checked,
  onChange,
  label,
  hint,
  disabled,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  hint: string;
  disabled?: boolean;
}) {
  return (
    <label
      className={cx('f-opt f-quick', checked && 'is-checked', disabled && 'is-disabled')}
      title={hint}
    >
      <input
        type="checkbox"
        className="cbx"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="f-label">{label}</span>
    </label>
  );
}

function Section({
  title,
  hint,
  active,
  children,
}: {
  title: string;
  hint?: string;
  active: number;
  children: ReactNode;
}) {
  return (
    <section className="f-section">
      <div className="f-title-row">
        <h3 className="f-title" title={hint}>
          {title}
        </h3>
        {active > 0 && <span className="f-active mono">{active}</span>}
      </div>
      <div className="f-list">{children}</div>
    </section>
  );
}

function toggleValue<T>(list: T[], value: T): T[] {
  return list.includes(value) ? list.filter((item) => item !== value) : [...list, value];
}

export function FilterSidebar({
  networks,
  connectedBssid,
  filter,
  onChange,
  onReset,
  onResetAll,
  open,
  collapsed,
  onDismiss,
}: FilterSidebarProps) {
  const { t } = useI18n();
  const genList = genFilters();
  const securityList = securityFilters();
  const sortList = sortOptions();
  const counts = useMemo(() => {
    const quality: Record<number, number> = {};
    for (const bucket of QUALITY_BUCKETS) {
      quality[bucket] = countFor(
        networks,
        filter,
        connectedBssid,
        'quality',
        (net) => qualityBucket(net.quality) === bucket,
      );
    }
    const offline = countFor(
      networks,
      filter,
      connectedBssid,
      'quality',
      (net) => Boolean(net.offline),
    );
    const standards: Record<number, number> = {};
    for (const item of genFilters()) {
      standards[item.value] = countFor(
        networks,
        filter,
        connectedBssid,
        'standards',
        (net) => net.generationRank === item.value,
      );
    }
    const security: Record<string, number> = {};
    for (const item of securityFilters()) {
      security[item.value] = countFor(
        networks,
        filter,
        connectedBssid,
        'security',
        (net) => inSecurityGroup(net.securityCategory, item.value),
      );
    }
    const bands: Record<string, number> = {};
    for (const band of BAND_LIST) {
      bands[band] = countFor(networks, filter, connectedBssid, 'bands', (net) => net.band === band);
    }
    const widths: Record<string, number> = {};
    for (const width of WIDTH_FILTERS) {
      widths[width] = countFor(
        networks,
        filter,
        connectedBssid,
        'widths',
        (net) => net.width === width,
      );
    }
    return { quality, offline, standards, security, bands, widths };
  }, [networks, filter, connectedBssid]);

  const activeCount = countActiveFilters(filter);
  const sortCustom = !isDefaultSort(filter.sort);
  const usedKeys = new Set(filter.sort.map((level) => level.key));

  const addLevel = () => {
    const next = sortOptions().find((option) => !usedKeys.has(option.key));
    if (!next) return;
    onChange({ sort: [...filter.sort, { key: next.key, dir: next.defaultDir }] });
  };
  const updateLevel = (index: number, patch: Partial<SortLevel>) => {
    onChange({
      sort: filter.sort.map((level, i) => (i === index ? { ...level, ...patch } : level)),
    });
  };
  const changeKey = (index: number, key: SortKey) => {
    updateLevel(index, { key, dir: defaultDirFor(key) });
  };
  const removeLevel = (index: number) => {
    // Removing the last level clears the explicit sort (the table falls back
    // to its default order and all header arrows disappear).
    onChange({ sort: filter.sort.filter((_, i) => i !== index) });
  };
  const moveLevel = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= filter.sort.length) return;
    const next = [...filter.sort];
    [next[index], next[target]] = [next[target], next[index]];
    onChange({ sort: next });
  };

  const hasAny = activeCount > 0 || filter.search.trim().length > 0 || sortCustom;

  return (
    <>
      <div
        className={cx('sidebar-backdrop', open && 'is-open')}
        onClick={onDismiss}
        aria-hidden="true"
      />
      <aside
        className={cx('sidebar', open && 'is-open', collapsed && 'is-collapsed')}
        aria-label={t('filtersPanel.aria')}
      >
        <div className="sidebar-head">
          <div className="sidebar-title">
            <SlidersHorizontal size={14} />
            <span>{t('filtersPanel.title')}</span>
            {activeCount > 0 && <span className="sidebar-active mono">{activeCount}</span>}
          </div>
          <button
            type="button"
            className="icon-btn sidebar-collapse-btn"
            onClick={onDismiss}
            title={t('filtersPanel.collapse')}
            aria-label={t('filtersPanel.collapse')}
          >
            <PanelLeftClose size={15} />
          </button>
          <button
            type="button"
            className="icon-btn sidebar-close-btn"
            onClick={onDismiss}
            title={t('filtersPanel.close')}
            aria-label={t('filtersPanel.close')}
          >
            <X size={16} />
          </button>
        </div>

        <div className="sidebar-scroll">
          <section className="f-section">
            <div className="f-title-row">
              <h3 className="f-title">{t('filtersPanel.quickTitle')}</h3>
            </div>
            <div className="f-list">
              <QuickRow
                checked={filter.onlyConnected}
                onChange={(checked) => onChange({ onlyConnected: checked })}
                label={t('filtersPanel.quick.connected.label')}
                hint={t('filtersPanel.quick.connected.hint')}
                disabled={!connectedBssid}
              />
              <QuickRow
                checked={filter.hideHidden}
                onChange={(checked) =>
                  onChange({ hideHidden: checked, ...(checked ? { onlyHidden: false } : {}) })
                }
                label={t('filtersPanel.quick.hideHidden.label')}
                hint={t('filtersPanel.quick.hideHidden.hint')}
              />
              <QuickRow
                checked={filter.onlyHidden}
                onChange={(checked) =>
                  onChange({ onlyHidden: checked, ...(checked ? { hideHidden: false } : {}) })
                }
                label={t('filtersPanel.quick.onlyHidden.label')}
                hint={t('filtersPanel.quick.onlyHidden.hint')}
              />
            </div>
          </section>

          <Section
            title={t('filtersPanel.quality.title')}
            hint={t('filtersPanel.quality.hint')}
            active={filter.quality.length}
          >
            {QUALITY_BUCKETS.map((bucket) => (
              <OptionRow
                key={bucket}
                checked={filter.quality.includes(bucket)}
                onChange={() => onChange({ quality: toggleValue(filter.quality, bucket) })}
                color={qualityBucketHex(bucket)}
                label={qualityBucketLabel(bucket)}
                count={counts.quality[bucket] ?? 0}
                hint={t(
                  bucket === 80
                    ? 'filtersPanel.quality.range80'
                    : bucket === 60
                      ? 'filtersPanel.quality.range60'
                      : bucket === 40
                        ? 'filtersPanel.quality.range40'
                        : bucket === 20
                          ? 'filtersPanel.quality.range20'
                          : 'filtersPanel.quality.range0',
                )}
              />
            ))}
            <OptionRow
              key="offline"
              checked={filter.quality.includes(QUALITY_OFFLINE)}
              onChange={() =>
                onChange({ quality: toggleValue(filter.quality, QUALITY_OFFLINE) })
              }
              color="var(--c-slate)"
              label={t('filtersPanel.quality.offline.label')}
              count={counts.offline}
              hint={t('filtersPanel.quality.offline.hint')}
            />
          </Section>

          <Section
            title={t('filtersPanel.standard.title')}
            hint={t('filtersPanel.standard.hint')}
            active={filter.standards.length}
          >
            {genList.map((item) => (
              <OptionRow
                key={item.value}
                checked={filter.standards.includes(item.value)}
                onChange={() => onChange({ standards: toggleValue(filter.standards, item.value) })}
                color={item.color}
                label={item.label}
                count={counts.standards[item.value] ?? 0}
                hint={item.hint}
              />
            ))}
          </Section>

          <Section
            title={t('filtersPanel.security.title')}
            hint={t('filtersPanel.security.hint')}
            active={filter.security.length}
          >
            {securityList.map((item) => (
              <OptionRow
                key={item.value}
                checked={filter.security.includes(item.value)}
                onChange={() => onChange({ security: toggleValue(filter.security, item.value) })}
                color={item.color}
                label={item.label}
                count={counts.security[item.value] ?? 0}
                hint={item.hint}
              />
            ))}
          </Section>

          <Section
            title={t('filtersPanel.band.title')}
            hint={t('filtersPanel.band.hint')}
            active={filter.bands.length}
          >
            {BAND_LIST.map((band) => (
              <OptionRow
                key={band}
                checked={filter.bands.includes(band)}
                onChange={() => onChange({ bands: toggleValue(filter.bands, band) })}
                color={bandColor(band)}
                label={bandLabel(band)}
                count={counts.bands[band] ?? 0}
              />
            ))}
          </Section>

          <Section
            title={t('filtersPanel.width.title')}
            hint={t('filtersPanel.width.hint')}
            active={filter.widths.length}
          >
            {WIDTH_FILTERS.map((width) => (
              <OptionRow
                key={width}
                checked={filter.widths.includes(width)}
                onChange={() => onChange({ widths: toggleValue(filter.widths, width) })}
                color="var(--text-3)"
                label={widthLabel(width)}
                count={counts.widths[width] ?? 0}
              />
            ))}
          </Section>

          <section className="f-section f-sort">
            <div className="f-title-row">
              <h3 className="f-title">{t('filtersPanel.sort.title')}</h3>
              {sortCustom && (
                <button
                  type="button"
                  className="f-link"
                  onClick={() => onChange({ sort: DEFAULT_SORT.map((level) => ({ ...level })) })}
                >
                  {t('filtersPanel.sort.reset')}
                </button>
              )}
            </div>
            <div className="sort-levels">
              {filter.sort.map((level, index) => (
                <div className="sort-level" key={index}>
                  <span className="sort-rank mono" aria-hidden="true">
                    {index + 1}
                  </span>
                  <select
                    className="sort-select"
                    value={level.key}
                    aria-label={t('filtersPanel.sort.levelAria', { index: index + 1 })}
                    onChange={(event) => changeKey(index, event.target.value as SortKey)}
                  >
                    {sortList
                      .filter(
                        (option) => option.key === level.key || !usedKeys.has(option.key),
                      )
                      .map((option) => (
                        <option key={option.key} value={option.key}>
                          {option.label}
                        </option>
                      ))}
                  </select>
                  <div className="sort-move">
                    <button
                      type="button"
                      className="sort-move-btn"
                      onClick={() => moveLevel(index, -1)}
                      disabled={index === 0}
                      title={t('filtersPanel.sort.moveUpTitle')}
                      aria-label={t('filtersPanel.sort.moveUpAria')}
                    >
                      <ChevronUp size={11} />
                    </button>
                    <button
                      type="button"
                      className="sort-move-btn"
                      onClick={() => moveLevel(index, 1)}
                      disabled={index === filter.sort.length - 1}
                      title={t('filtersPanel.sort.moveDownTitle')}
                      aria-label={t('filtersPanel.sort.moveDownAria')}
                    >
                      <ChevronDown size={11} />
                    </button>
                  </div>
                  <button
                    type="button"
                    className="icon-btn sort-dir"
                    onClick={() =>
                      updateLevel(index, { dir: level.dir === 'asc' ? 'desc' : 'asc' })
                    }
                    title={
                      level.dir === 'desc'
                        ? t('filtersPanel.sort.dirDescTitle')
                        : t('filtersPanel.sort.dirAscTitle')
                    }
                    aria-label={
                      level.dir === 'desc'
                        ? t('filtersPanel.sort.dirDescAria')
                        : t('filtersPanel.sort.dirAscAria')
                    }
                  >
                    {level.dir === 'asc' ? <ArrowUp size={13} /> : <ArrowDown size={13} />}
                  </button>
                  <button
                    type="button"
                    className="icon-btn sort-del"
                    onClick={() => removeLevel(index)}
                    title={t('filtersPanel.sort.removeTitle')}
                    aria-label={t('filtersPanel.sort.removeAria')}
                  >
                    <X size={13} />
                  </button>
                </div>
              ))}
            </div>
            <p className="f-hint">
              {t('filtersPanel.sort.hint')}
            </p>
            <button
              type="button"
              className="btn btn-outline btn-sm sort-add"
              onClick={addLevel}
              disabled={filter.sort.length >= sortList.length}
            >
              <Plus size={13} />
              {t('filtersPanel.sort.add')}
            </button>
          </section>
        </div>

        <div className="sidebar-foot">
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={onReset}
            disabled={activeCount === 0 && !filter.search}
          >
            <RotateCcw size={13} />
            {t('filtersPanel.reset')}
          </button>
          {hasAny && (
            <button
              type="button"
              className="icon-btn"
              onClick={onResetAll}
              title={t('filtersPanel.sort.resetAllTitle')}
              aria-label={t('filtersPanel.sort.resetAllAria')}
            >
              <ChevronsLeft size={15} />
            </button>
          )}
        </div>
      </aside>
    </>
  );
}
