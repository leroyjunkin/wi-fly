import { invoke, isTauri } from '@tauri-apps/api/core';
import en from '../locales/en.json';

/* ------------------------------------------------------------------ */
/* Types: translation keys are derived from the reference en.json      */
/* ------------------------------------------------------------------ */

export type PluralForms = {
  one?: string;
  few?: string;
  many?: string;
  two?: string;
  zero?: string;
  other: string;
  [form: string]: string | undefined;
};

type IsPlural<T> = T extends { other: string } ? true : false;

type NestedKey<T> = T extends object
  ? {
      [K in keyof T & string]: T[K] extends string
        ? K
        : IsPlural<T[K]> extends true
          ? K
          : `${K}.${NestedKey<T[K]>}`;
    }[keyof T & string]
  : never;

export type Dict = typeof en;
export type TranslationKey = NestedKey<Dict>;
export type TParams = Record<string, string | number | null | undefined>;
export type Translate = (key: TranslationKey, params?: TParams) => string;
/** A value is either plain text or a plural form picked with Intl.PluralRules. */
export type LocaleValue = string | PluralForms | NestedLocale;
export interface NestedLocale {
  [key: string]: LocaleValue;
}

/* ------------------------------------------------------------------ */
/* Auto-discovery: every src/locales/<code>.json becomes a language    */
/* ------------------------------------------------------------------ */

const DEFAULT_LOCALE = 'en';
const LOCALE_STORAGE_KEY = 'wifly.settings.v1';
const LEGACY_LOCALE_STORAGE_KEY = 'spectra.settings.v1';

function readMeta(dict: unknown, code: string): { name: string; nativeName: string; bcp47: string } {
  const meta =
    dict && typeof dict === 'object' && 'meta' in dict
      ? ((dict as { meta?: Record<string, unknown> }).meta ?? {})
      : {};
  return {
    name: typeof meta.name === 'string' && meta.name ? meta.name : code,
    nativeName:
      typeof meta.nativeName === 'string' && meta.nativeName ? meta.nativeName : code.toUpperCase(),
    bcp47: typeof meta.bcp47 === 'string' && meta.bcp47 ? meta.bcp47 : code,
  };
}

const modules = import.meta.glob('../locales/*.json', {
  eager: true,
  import: 'default',
}) as Record<string, unknown>;

const dictionaries: Record<string, NestedLocale> = {};
for (const [path, mod] of Object.entries(modules)) {
  const code = path
    .split('/')
    .pop()!
    .replace(/\.json$/i, '')
    .toLowerCase();
  if (mod && typeof mod === 'object') {
    dictionaries[code] = mod as NestedLocale;
  }
}
if (!dictionaries[DEFAULT_LOCALE]) {
  dictionaries[DEFAULT_LOCALE] = en as unknown as NestedLocale;
}

/** Built-in dictionaries from src/locales; user files are merged over them. */
const builtinDictionaries: Record<string, NestedLocale> = { ...dictionaries };

export interface LanguageInfo {
  code: string;
  name: string;
  nativeName: string;
  bcp47: string;
}

/** Available languages, English first, then alphabetical by code. */
export const LANGUAGES: LanguageInfo[] = [];

/**
 * Rebuilds LANGUAGES in place so components holding the exported array
 * reference see languages added or removed by external locale files.
 */
function rebuildLanguages(): void {
  const list = Object.keys(dictionaries)
    .sort((a, b) => {
      if (a === DEFAULT_LOCALE) return -1;
      if (b === DEFAULT_LOCALE) return 1;
      return a.localeCompare(b);
    })
    .map((code) => ({ code, ...readMeta(dictionaries[code], code) }));
  LANGUAGES.splice(0, LANGUAGES.length, ...list);
}
rebuildLanguages();

function metaFor(code: string): LanguageInfo {
  return LANGUAGES.find((lang) => lang.code === code) ?? LANGUAGES[0];
}

/* ------------------------------------------------------------------ */
/* Locale resolution and store                                         */
/* ------------------------------------------------------------------ */

function detectLocale(): string {
  const candidates: string[] = [];
  if (typeof navigator !== 'undefined') {
    if (Array.isArray(navigator.languages)) candidates.push(...navigator.languages);
    if (navigator.language) candidates.push(navigator.language);
  }
  for (const candidate of candidates) {
    if (!candidate) continue;
    const lower = candidate.toLowerCase();
    if (dictionaries[lower]) return lower;
    const primary = lower.split(/[-_]/)[0];
    if (dictionaries[primary]) return primary;
  }
  return DEFAULT_LOCALE;
}

/** Turns a setting value ("auto" or a locale code) into an available locale. */
export function resolveLocale(language: string | null | undefined): string {
  if (language && language !== 'auto') {
    const lower = language.toLowerCase();
    if (dictionaries[lower]) return lower;
    const primary = lower.split(/[-_]/)[0];
    if (dictionaries[primary]) return primary;
  }
  return detectLocale();
}

function readSavedLanguage(): string {
  if (typeof localStorage === 'undefined') return 'auto';
  try {
    const raw =
      localStorage.getItem(LOCALE_STORAGE_KEY) ?? localStorage.getItem(LEGACY_LOCALE_STORAGE_KEY);
    if (!raw) return 'auto';
    const parsed = JSON.parse(raw) as { language?: unknown } | null;
    if (parsed && typeof parsed.language === 'string' && parsed.language) {
      return parsed.language;
    }
  } catch {
    /* storage unavailable – auto-detect */
  }
  return 'auto';
}

let currentLocale: string = resolveLocale(readSavedLanguage());
/** Bumped when dictionaries change without the locale code changing. */
let localeRevision = 0;
const listeners = new Set<() => void>();

function applyDocumentLang(): void {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = currentLocale;
    document.title = t('meta.title');
  }
}
applyDocumentLang();

export function subscribeLocale(callback: () => void): () => void {
  listeners.add(callback);
  return () => {
    listeners.delete(callback);
  };
}

export function getLocale(): string {
  return currentLocale;
}

/**
 * Snapshot for `useSyncExternalStore`: changes on locale switches and when
 * external locale files rewrite strings of the active locale.
 */
export function getLocaleSnapshot(): string {
  return `${currentLocale}:${localeRevision}`;
}

/** Sets the active locale and notifies subscribers. Returns the applied locale. */
export function setLocale(language: string): string {
  const next = resolveLocale(language);
  if (next === currentLocale) return currentLocale;
  currentLocale = next;
  applyDocumentLang();
  listeners.forEach((listener) => listener());
  return currentLocale;
}

/** BCP 47 tag used for Intl date/number formatting in the current locale. */
export function dateLocale(): string {
  return metaFor(currentLocale).bcp47;
}

export function numberLocale(): string {
  return dateLocale();
}

/* ------------------------------------------------------------------ */
/* Translation lookup                                                  */
/* ------------------------------------------------------------------ */

function getPath(dict: NestedLocale | undefined, key: string): LocaleValue | undefined {
  if (!dict) return undefined;
  let node: LocaleValue | undefined = dict;
  for (const part of key.split('.')) {
    if (!node || typeof node !== 'object' || !(part in node)) return undefined;
    node = node[part];
  }
  return node;
}

function interpolate(template: string, params?: TParams): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = params[name];
    return value === undefined || value === null ? match : String(value);
  });
}

function isPluralForms(value: LocaleValue): value is PluralForms {
  return typeof value === 'object' && value !== null && typeof value.other === 'string';
}

function translateRaw(key: string, params?: TParams): string {
  const dict = dictionaries[currentLocale];
  const fallback = dictionaries[DEFAULT_LOCALE];
  const value = getPath(dict, key) ?? getPath(fallback, key);
  if (value === undefined) return key;
  if (typeof value === 'string') return interpolate(value, params);
  if (isPluralForms(value)) {
    const count = Number(params?.count ?? 0);
    let rule = 'other';
    try {
      rule = new Intl.PluralRules(currentLocale).select(count);
    } catch {
      /* fall back to "other" */
    }
    const template = value[rule] ?? value.other ?? value.one ?? '';
    return interpolate(template, params);
  }
  return key;
}

/**
 * Translates `key` in the active locale with a fallback to English.
 * Keys are type-checked against `src/locales/en.json`.
 * Plural entries (`{ one, few, many, other }`) are picked via `params.count`.
 */
export function t(key: TranslationKey, params?: TParams): string {
  return translateRaw(key, params);
}
export const translate: Translate = t;

/* ------------------------------------------------------------------ */
/* Backend data localisation helpers                                   */
/* ------------------------------------------------------------------ */

const BACKEND_VALUE_KEYS: Record<string, TranslationKey> = {
  'Нет': 'data.backend.no',
  'Поддерживается': 'data.backend.supported',
  'Обязательно': 'data.backend.required',
  'Подключён': 'data.backend.connected',
  'Отключён': 'data.backend.disconnected',
  'Не готов': 'data.backend.notReady',
  'Ad-hoc сеть': 'data.backend.adHoc',
  'Отключение': 'data.backend.disconnecting',
  'Подключение': 'data.backend.connecting',
  'Поиск сети': 'data.backend.searching',
  'Авторизация': 'data.backend.authenticating',
  'Неизвестно': 'data.backend.unknown',
  'Инфраструктура': 'data.backend.infrastructure',
  'Wi-Fi адаптер': 'data.backend.wifiAdapter',
  'Открытая сеть (без шифрования)': 'data.securityLabels.open',
  'WEP (устаревшее шифрование)': 'data.securityLabels.wep',
  'WPA-Personal (TKIP)': 'data.securityLabels.wpaPersonal',
  'WPA-Enterprise (802.1X)': 'data.securityLabels.wpaEnterprise',
  'WPA2 + WPA (режим совместимости)': 'data.securityLabels.wpa2WpaCompat',
  'WPA3-Personal (SAE) + WPA2 (переходный режим)': 'data.securityLabels.wpa3Wpa2Transition',
  'WPA3-Enterprise + WPA2 (переходный режим)': 'data.securityLabels.wpa3EntWpa2Transition',
  'WPA2-Personal (PSK) + WPA2-Enterprise (802.1X)': 'data.securityLabels.wpa2PersonalEnterprise',
  'WPA2-Personal (PSK / SHA256)': 'data.securityLabels.wpa2Personal',
  'WPA2-Enterprise (802.1X)': 'data.securityLabels.wpa2Enterprise',
  'RSN (WPA2)': 'data.securityLabels.rsnWpa2',
  'WPA3-Personal (SAE)': 'data.securityLabels.wpa3Personal',
  'Enhanced Open (OWE)': 'data.securityLabels.enhancedOpen',
  'WPA3-Enterprise (802.1X-SHA256/384)': 'data.securityLabels.wpa3Enterprise',
  'WPA3-Enterprise 192-bit (GCMP-256)': 'data.securityLabels.wpa3Ent192',
};

/**
 * Localises a known human-readable value coming from the backend or the
 * demo data (connection state, PMF mode, security label, …). Unknown values
 * are returned unchanged.
 */
export function localizeBackendValue(value: string | null | undefined): string {
  if (value == null) return '';
  const key = BACKEND_VALUE_KEYS[value];
  return key ? t(key) : value;
}

const BACKEND_ACTION_KEYS: Record<string, TranslationKey> = {
  'Не удалось подключиться к службе WLAN AutoConfig': 'errors.backend.actions.wlanConnect',
  'Не удалось получить список Wi-Fi адаптеров': 'errors.backend.actions.adapters',
  'Не удалось получить список BSS сетей': 'errors.backend.actions.bssList',
  'Не удалось запустить сканирование Wi-Fi': 'errors.backend.actions.scan',
  'Не удалось получить данные текущего подключения': 'errors.backend.actions.connection',
  'Не удалось отключить Wi-Fi': 'errors.backend.actions.disconnect',
};

const BACKEND_HINT_KEYS: Record<string, TranslationKey> = {
  '5': 'errors.backend.hints.code5',
  '31': 'errors.backend.hints.code31_1167',
  '50': 'errors.backend.hints.code50',
  '87': 'errors.backend.hints.code87',
  '1062': 'errors.backend.hints.code1062',
  '1167': 'errors.backend.hints.code31_1167',
  '1168': 'errors.backend.hints.code1168',
};

const BACKEND_MESSAGE_PATTERNS: Array<{
  pattern: RegExp;
  key: TranslationKey;
  params: string[];
}> = [
  { pattern: /^Некорректный идентификатор адаптера: ([\s\S]+)$/, key: 'errors.backend.invalidAdapter', params: ['value'] },
  { pattern: /^Не удалось открыть список сетей Windows: ([\s\S]*)$/, key: 'errors.backend.openFlyout', params: ['error'] },
  { pattern: /^Не удалось открыть параметры геолокации: ([\s\S]*)$/, key: 'errors.backend.openLocation', params: ['error'] },
  { pattern: /^Внутренняя ошибка потока: ([\s\S]*)$/, key: 'errors.backend.thread', params: ['error'] },
  { pattern: /^Адаптер вернул предупреждение сканирования \(код (\d+)\); показаны последние доступные данные\.$/, key: 'warnings.scanCode', params: ['code'] },
  { pattern: /^Не удалось получить каталог данных приложения: ([\s\S]*)$/, key: 'errors.backend.appDataDir', params: ['error'] },
  { pattern: /^Не удалось подготовить папку переводов: ([\s\S]*)$/, key: 'errors.backend.prepareLocales', params: ['error'] },
  { pattern: /^Не удалось прочитать папку переводов: ([\s\S]*)$/, key: 'errors.backend.readLocales', params: ['error'] },
  { pattern: /^Не удалось открыть папку переводов: ([\s\S]*)$/, key: 'errors.backend.openLocales', params: ['error'] },
];

const BACKEND_EXACT_MESSAGES: Record<string, TranslationKey> = {
  'Выбранный Wi-Fi адаптер больше не найден': 'errors.backend.adapterGone',
  'Windows не разрешил новый поиск сетей (код 5 — нет доступа к геолокации); показаны последние доступные данные.': 'warnings.noLocation',
  'Адаптер сообщил о сбое сканирования; показаны последние доступные данные.': 'warnings.scanFailed',
  'Драйвер вернул неполные данные текущего подключения': 'errors.backend.incompleteConnection',
};

/**
 * Localises a known human-readable message coming from the Rust backend
 * (Win32 error explanations, scan warnings). Unknown messages pass through.
 */
export function localizeBackendMessage(message: string | null | undefined): string {
  if (message == null) return '';
  const exact = BACKEND_EXACT_MESSAGES[message];
  if (exact) return t(exact);

  const wlan = /^(.*) \(код Windows (\d+)\)\.([\s\S]*)$/.exec(message);
  if (wlan) {
    const actionKey = BACKEND_ACTION_KEYS[wlan[1]];
    const hintKey = BACKEND_HINT_KEYS[wlan[2]];
    if (actionKey && hintKey) {
      return t('errors.backend.wlanError', {
        action: t(actionKey),
        code: wlan[2],
        hint: t(hintKey),
      });
    }
  }

  for (const rule of BACKEND_MESSAGE_PATTERNS) {
    const match = rule.pattern.exec(message);
    if (!match) continue;
    const params: TParams = {};
    rule.params.forEach((name, index) => {
      params[name] = match[index + 1] ?? '';
    });
    return t(rule.key, params);
  }
  return message;
}

/* ------------------------------------------------------------------ */
/* External locale files (desktop shell)                               */
/* ------------------------------------------------------------------ */

export const LOCALES_UNAVAILABLE = 'LOCALES_UNAVAILABLE';

export interface ExternalLocaleFile {
  code: string;
  fileName: string;
  content: string;
}

export interface ExternalLocalesResponse {
  folder: string;
  fallback: boolean;
  files: ExternalLocaleFile[];
}

export interface ExternalLocalesResult {
  folder: string;
  fallback: boolean;
  /** Locale codes applied from user files. */
  loaded: string[];
  /** File names skipped because they are not valid locale objects. */
  skipped: string[];
}

function isNestedLocaleObject(value: unknown): value is NestedLocale {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !isPluralForms(value as LocaleValue)
  );
}

/** Deep-merges a user dictionary over the built-in one of the same code. */
function mergeLocale(base: NestedLocale | undefined, extra: NestedLocale): NestedLocale {
  if (!base) return extra;
  const out: NestedLocale = { ...base };
  for (const [key, value] of Object.entries(extra)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    const prev = out[key];
    if (isNestedLocaleObject(prev) && isNestedLocaleObject(value)) {
      out[key] = mergeLocale(prev, value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

/** Restores dictionaries to the bundled src/locales/*.json files. */
function resetDictionaries(): void {
  for (const code of Object.keys(dictionaries)) {
    if (!(code in builtinDictionaries)) delete dictionaries[code];
  }
  for (const [code, dict] of Object.entries(builtinDictionaries)) {
    dictionaries[code] = dict;
  }
}

/**
 * Asks the Rust backend for the external locales folder (creating it and the
 * `en.template.json` reference if needed), then applies every user *.json file
 * over the built-in dictionaries, rebuilds LANGUAGES and notifies subscribers.
 */
export async function loadExternalLocales(): Promise<ExternalLocalesResult> {
  if (!isTauri()) throw new Error(LOCALES_UNAVAILABLE);
  const response = await invoke<ExternalLocalesResponse>('load_external_locales');
  resetDictionaries();
  const loaded: string[] = [];
  const skipped: string[] = [];
  for (const file of response.files ?? []) {
    const code = String(file.code ?? '').trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(code) || code === 'en.template') {
      skipped.push(file.fileName || code);
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(file.content);
    } catch {
      skipped.push(file.fileName || code);
      continue;
    }
    if (!isNestedLocaleObject(parsed)) {
      skipped.push(file.fileName || code);
      continue;
    }
    dictionaries[code] = mergeLocale(dictionaries[code], parsed);
    if (!loaded.includes(code)) loaded.push(code);
  }
  rebuildLanguages();
  // A newly added file may provide the saved language (or an removed one may
  // no longer exist), so re-resolve the active locale from the saved setting.
  currentLocale = resolveLocale(readSavedLanguage());
  localeRevision += 1;
  applyDocumentLang();
  listeners.forEach((listener) => listener());
  return {
    folder: response.folder,
    fallback: Boolean(response.fallback),
    loaded,
    skipped,
  };
}

/** Opens the external locales folder in the system file manager. */
export async function openLocalesFolder(): Promise<string> {
  if (!isTauri()) throw new Error(LOCALES_UNAVAILABLE);
  return invoke<string>('open_locales_folder');
}

// Desktop shell: pull user locales as soon as the module is evaluated.
if (isTauri()) {
  void loadExternalLocales().catch(() => {
    /* keep the built-in dictionaries when external files are unavailable */
  });
}
