import { useI18n } from '../hooks/useI18n';

/**
 * Placeholder for the unified Monitor Mode engine planned for a future release.
 * Client station capture is not implemented on Windows yet.
 */
export function StationsView(_props: Record<string, unknown>) {
  const { t } = useI18n();

  return (
    <section className="stations-view">
      <p className="stations-planned">{t('stations.planned')}</p>
    </section>
  );
}
