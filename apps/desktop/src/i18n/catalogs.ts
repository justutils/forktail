import { en } from './en.ts';
import { it } from './it.ts';
import type { Language } from './core.ts';

/** Every language, named in its own language so it is recognisable whatever the interface language. */
export const languages: { code: Language; name: string }[] = [
  { code: 'it', name: 'Italiano' },
  { code: 'en', name: 'English' },
];

export const catalogs: Record<Language, Readonly<Record<string, string>>> = { it, en };
