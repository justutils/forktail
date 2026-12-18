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
  if (text === undefined && typeof params?.count === 'number') {
    const form = new Intl.PluralRules(language).select(params.count);
    text = catalog[`${key}.${form}`] ?? catalog[`${key}.other`];
  }
  return fill(text ?? key, params);
}
