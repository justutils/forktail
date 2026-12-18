// Pure translation helpers: no DOM, no storage, so they can be tested on their own.

export const fallbackLanguage = 'en';
/** Languages the app ships with; the order is the order shown in Settings. */
export const supported = ['it', 'en'] as const;
export type Language = (typeof supported)[number];
export type LanguagePreference = Language | 'system';
export type Params = Record<string, string | number>;

function isSupported(code: string): code is Language {
  return (supported as readonly string[]).includes(code);
}

/** The language to use: the explicit choice, else the first system language the app supports, else English. */
export function resolveLanguage(preference: string | undefined, systemLanguages: readonly string[]): Language {
  if (preference && isSupported(preference)) return preference;
  for (const tag of systemLanguages) {
    const code = tag.toLowerCase().split('-')[0];
    if (isSupported(code)) return code;
  }
  return fallbackLanguage;
}

function fill(text: string, params?: Params) {
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in params ? String(params[name]) : whole));
}

/**
 * Looks `key` up in `catalog`. With a numeric `count` it picks the plural form
 * (`key.one`, `key.other`, ...) the language prescribes. A missing key shows itself.
 */
export function translate(catalog: Readonly<Record<string, string>>, language: string, key: string, params?: Params) {
  let text = catalog[key];
  // The backend sends every parameter as text, so a numeric string counts too.
  const count = params?.count === undefined ? NaN : Number(params.count);
  if (text === undefined && Number.isFinite(count)) {
    const form = new Intl.PluralRules(language).select(count);
    text = catalog[`${key}.${form}`] ?? catalog[`${key}.other`];
  }
  return fill(text ?? key, params);
}

const marker = '\u001fi18n:';

export type Coded = { code: string; params: Params; detail?: string };

/** Reads a message coded by the backend (`i18n.rs`); `null` for plain text such as git's own output. */
export function decodeMessage(text: string): Coded | null {
  if (!text.startsWith(marker)) return null;
  try {
    const value = JSON.parse(text.slice(marker.length)) as Partial<Coded>;
    if (typeof value.code !== 'string') return null;
    return { code: value.code, params: value.params ?? {}, detail: value.detail };
  } catch {
    return null;
  }
}

/** Text for a message from the backend: a coded one is translated, anything else shown as it is. */
export function backendMessage(catalog: Readonly<Record<string, string>>, language: string, text: string): string {
  const coded = decodeMessage(text);
  if (!coded) return text;
  const body = translate(catalog, language, `error.${coded.code}`, coded.params);
  return coded.detail ? `${body}\n\n${backendMessage(catalog, language, coded.detail)}` : body;
}
