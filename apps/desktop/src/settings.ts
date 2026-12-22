// App preferences: stored locally, applied live through CSS variables.

import { gitDefaults, type GitSettings } from './git-options';
import type { LanguagePreference } from './i18n/core.ts';

export type Theme = 'dark' | 'light' | 'system';
export type Accent = 'green' | 'blue' | 'purple' | 'orange';
export type Density = 'compact' | 'normal' | 'comfortable';
export type AiProviderId = 'claude' | 'codex' | 'cursor' | 'ollama';

export type Settings = {
  /** Interface language; `system` follows the computer's, English when that is not supported. */
  language: LanguagePreference;
  theme: Theme;
  accent: Accent;
  density: Density;
  uiFont: string;
  uiSize: number;
  codeFont: string;
  codeSize: number;
  /** Font of the integrated terminal; empty uses the code font. */
  terminalFont: string;
  /** Minutes between background fetches; 0 disables them. */
  autoFetch: number;
  /** Fetch a repository and its submodules when it is selected. */
  fetchOnOpen: boolean;
  /** View shown when switching to another repository. */
  openView: 'history' | 'work';
  /** Command of the external editor; empty uses the system text editor. */
  editor: string;
  git: GitSettings;
  /** Window width in pixels under which the minimal view starts by itself; 0 disables it. */
  minimalBelow: number;
  ai: {
    enabled: Record<AiProviderId, boolean>;
    ollamaModel: string;
    /** Ask before sending code to a cloud provider. */
    confirmCloud: boolean;
  };
};

export const defaults: Settings = {
  language: 'system',
  theme: 'dark',
  accent: 'green',
  density: 'normal',
  uiFont: '',
  uiSize: 13,
  codeFont: '',
  codeSize: 12,
  terminalFont: '',
  autoFetch: 0,
  fetchOnOpen: true,
  openView: 'history',
  editor: '',
  git: gitDefaults,
  minimalBelow: 640,
  ai: {
    enabled: { claude: true, codex: true, cursor: true, ollama: true },
    ollamaModel: 'qwen2.5-coder:3b',
    confirmCloud: true,
  },
};

const key = 'app-settings';
const listeners = new Set<(settings: Settings) => void>();
let current = load();

function load(): Settings {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? '{}') as Partial<Settings>;
    return {
      ...defaults,
      ...saved,
      git: { ...defaults.git, ...saved.git },
      ai: { ...defaults.ai, ...saved.ai, enabled: { ...defaults.ai.enabled, ...saved.ai?.enabled } },
    };
  } catch {
    return structuredClone(defaults);
  }
}

export function settings(): Settings {
  return current;
}

export function updateSettings(change: (draft: Settings) => void) {
  const next = structuredClone(current);
  change(next);
  current = next;
  localStorage.setItem(key, JSON.stringify(current));
  applySettings();
  for (const listener of listeners) listener(current);
}

export function resetSettings() {
  updateSettings(draft => Object.assign(draft, structuredClone(defaults)));
}

export function onSettingsChange(listener: (settings: Settings) => void) {
  listeners.add(listener);
}

const accents: Record<Accent, { accent: string; strong: string; selection: string; primary: string; primaryHover: string }> = {
  green: { accent: '#34c759', strong: '#5ad67a', selection: '#1d6b33', primary: '#1f8a3c', primaryHover: '#24a047' },
  blue: { accent: '#4aa3ff', strong: '#7dbdff', selection: '#1d4f8a', primary: '#1f6fd1', primaryHover: '#2b80e8' },
  purple: { accent: '#b48cff', strong: '#c9abff', selection: '#56399a', primary: '#7a4fd1', primaryHover: '#8b62e3' },
  orange: { accent: '#ff9f43', strong: '#ffb877', selection: '#8a4b14', primary: '#c26a1b', primaryHover: '#d97c27' },
};
const rowHeights: Record<Density, number> = { compact: 24, normal: 28, comfortable: 34 };

export const uiFonts = ['Inter', 'Cantarell', 'Noto Sans', 'Ubuntu', 'Segoe UI', 'Roboto', 'Source Sans 3'];
export const codeFonts = ['JetBrains Mono', 'Fira Code', 'Cascadia Code', 'Source Code Pro', 'Ubuntu Mono', 'DejaVu Sans Mono', 'Hack'];
export const terminalFonts = ['JetBrainsMono Nerd Font Mono', 'FiraCode Nerd Font Mono', 'Hack Nerd Font Mono', 'MesloLGS NF', 'NotoMono Nerd Font Mono', 'AdwaitaMono Nerd Font Mono', 'Symbols Nerd Font Mono'];
// Last resort for the icons of Nerd Font prompts (Powerline, starship), whatever font is chosen.
const symbolFallback = "'Symbols Nerd Font Mono', 'JetBrainsMono Nerd Font Mono', 'FiraCode Nerd Font Mono', 'Hack Nerd Font Mono', 'MesloLGS NF', 'NotoMono Nerd Font Mono', 'AdwaitaMono Nerd Font Mono'";
const uiFallback = "Inter, 'Segoe UI Variable', 'Segoe UI', system-ui, -apple-system, Ubuntu, sans-serif";
const codeFallback = "ui-monospace, 'JetBrains Mono', 'Cascadia Code', 'SF Mono', Menlo, Consolas, monospace";

function quoted(font: string) {
  return font ? `'${font.replace(/'/g, '')}', ` : '';
}

/** Height of a history row in pixels, scaled with the interface text size. */
export function rowHeight() {
  return Math.round(rowHeights[current.density] * current.uiSize / 13);
}

export function codeFontFamily() {
  return quoted(current.codeFont) + codeFallback;
}

/** Terminal font: its own choice, else the code font, then Nerd Font fallbacks for prompt icons. */
export function terminalFontFamily() {
  return quoted(current.terminalFont || current.codeFont) + symbolFallback + ', ' + codeFallback;
}

const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
systemDark.addEventListener('change', () => { if (current.theme === 'system') applySettings(); });

export function applySettings() {
  const root = document.documentElement;
  const theme = current.theme === 'system' ? (systemDark.matches ? 'dark' : 'light') : current.theme;
  root.dataset.theme = theme;
  const accent = accents[current.accent];
  const style = root.style;
  style.setProperty('--accent', accent.accent);
  style.setProperty('--accent-strong', accent.strong);
  style.setProperty('--accent-soft', accent.accent + '24');
  style.setProperty('--selection', accent.selection);
  style.setProperty('--primary', accent.primary);
  style.setProperty('--primary-hover', accent.primaryHover);
  style.setProperty('--ui-font', quoted(current.uiFont) + uiFallback);
  style.setProperty('--mono', codeFontFamily());
  style.setProperty('--u', current.uiSize / 13 + 'px');
  style.setProperty('--code-size', current.codeSize + 'px');
  style.setProperty('--row-h', rowHeight() + 'px');
  root.dataset.density = current.density;
}
