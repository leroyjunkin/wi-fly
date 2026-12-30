import { useCallback, useSyncExternalStore } from 'react';
import {
  LANGUAGES,
  getLocaleSnapshot,
  setLocale as setI18nLocale,
  subscribeLocale,
  t,
} from '../lib/i18n';

/**
 * Reactive access to the active locale. Components using this hook re-render
 * when the language changes; `t(key, params?)` is type-checked against
 * `src/locales/en.json`.
 */
export function useI18n() {
  const snapshot = useSyncExternalStore(subscribeLocale, getLocaleSnapshot, getLocaleSnapshot);
  const locale = snapshot.slice(0, snapshot.indexOf(':'));
  const setLocale = useCallback((code: string) => {
    setI18nLocale(code);
  }, []);
  return { t, locale, setLocale, languages: LANGUAGES };
}

export type { LanguageInfo } from '../lib/i18n';
