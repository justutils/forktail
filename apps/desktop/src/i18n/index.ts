// Translation state: the language is fixed for the life of the window (changing it reloads), so
// `t` can be used anywhere, including module constants.

import { catalogs, languages } from './catalogs.ts';
import { backendMessage, resolveLanguage, translate, type Language, type LanguagePreference, type Params } from './core.ts';
import type { it } from './it.ts';

export { languages, type Language, type LanguagePreference };

type Key = keyof typeof it;
/** `foo.one` / `foo.other` entries are asked for as `foo` together with a `count`. */
type PluralBase<K> = K extends `${infer Base}.${'one' | 'other'}` ? Base : never;
export type MessageKey = Key | PluralBase<Key>;

const storageKey = 'app-settings';

/** The saved choice, read straight from the settings store so it is known before anything else loads. */
function savedPreference(): string | undefined {
  try {
    return (JSON.parse(localStorage.getItem(storageKey) ?? '{}') as { language?: string }).language;
  } catch {
    return undefined;
  }
}

const language = resolveLanguage(savedPreference(), typeof navigator === 'undefined' ? [] : navigator.languages);

export function currentLanguage(): Language {
  return language;
}

/** Locale for `Intl` formatters (dates, numbers, plurals). */
export function locale() {
  return language;
}

export function t(key: Key, params?: Params): string;
/** A plural cannot be asked for without its `count`, or its key would show up in the interface. */
export function t(key: MessageKey, params: Params & { count: number }): string;
export function t(key: string, params?: Params) {
  return translate(catalogs[language], language, key, params);
}

/** Translates the static markup: `data-i18n` (text), `data-i18n-title`, `-placeholder` and `-aria-label`. */
export function applyDocument(root: ParentNode = document) {
  document.documentElement.lang = language;
  const attributes = ['title', 'placeholder', 'aria-label'] as const;
  for (const node of root.querySelectorAll<HTMLElement>('[data-i18n]')) node.textContent = t(node.dataset.i18n as Key);
  for (const attribute of attributes) {
    for (const node of root.querySelectorAll<HTMLElement>(`[data-i18n-${attribute}]`)) {
      node.setAttribute(attribute, t(node.getAttribute(`data-i18n-${attribute}`) as Key));
    }
  }
}

/** Text of a message or error from the backend (a rejected `invoke`, a blocker, a warning): translated when coded. */
export function backendText(value: unknown) {
  return backendMessage(catalogs[language], language, value instanceof Error ? value.message : String(value));
}

export const errorText = backendText;
