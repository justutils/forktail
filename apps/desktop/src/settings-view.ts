import { invoke } from '@tauri-apps/api/core';
import { icon, type Icon } from './icons';
import { errorText, languages, t, type LanguagePreference } from './i18n';
import type { PullStrategy } from './git-options';
import { accountSection } from './account-settings';
import {
  codeFonts, defaults, resetSettings, settings, terminalFonts, uiFonts, updateSettings,
  type Accent, type AiProviderId, type Density, type Settings, type Theme,
} from './settings';

type DetectedProvider = { id: AiProviderId; name: string; path: string | null; cloud: boolean };
type Section = 'appearance' | 'text' | 'behaviour' | 'git' | 'account' | 'ai';

const sections: { id: Section; label: string; icon: Icon }[] = [
  { id: 'appearance', label: t('settings.section.appearance'), icon: 'palette' },
  { id: 'text', label: t('settings.section.text'), icon: 'type' },
  { id: 'behaviour', label: t('settings.section.behaviour'), icon: 'sliders' },
  { id: 'git', label: t('settings.section.git'), icon: 'push' },
  { id: 'account', label: t('settings.section.account'), icon: 'user' },
  { id: 'ai', label: t('settings.section.ai'), icon: 'cpu' },
];

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function row(label: string, hint: string, control: Node) {
  const node = element('div', 'setting-row');
  const text = element('div', 'setting-text');
  text.append(element('strong', '', label));
  if (hint) text.append(element('small', '', hint));
  node.append(text, control);
  return node;
}

/** Segmented control: one button per option, the current one pressed. */
function segmented<T extends string>(options: { value: T; label: string; icon?: Icon }[], value: T, change: (value: T) => void) {
  const group = element('div', 'segmented');
  group.setAttribute('role', 'radiogroup');
  for (const option of options) {
    const button = element('button');
    button.type = 'button';
    button.setAttribute('role', 'radio');
    button.setAttribute('aria-checked', String(option.value === value));
    if (option.icon) button.append(icon(option.icon));
    button.append(option.label);
    button.onclick = () => change(option.value);
    group.append(button);
  }
  return group;
}

function select(options: [string, string][], value: string, change: (value: string) => void, label: string) {
  const node = element('select');
  node.setAttribute('aria-label', label);
  for (const [key, text] of options) node.append(new Option(text, key));
  node.value = value;
  node.onchange = () => change(node.value);
  return node;
}

function toggle(checked: boolean, change: (checked: boolean) => void, label: string, disabled = false) {
  const wrapper = element('label', 'switch');
  const input = element('input');
  input.type = 'checkbox';
  input.checked = checked;
  input.disabled = disabled;
  input.setAttribute('aria-label', label);
  input.onchange = () => change(input.checked);
  wrapper.append(input, element('span'));
  return wrapper;
}

function slider(min: number, max: number, value: number, unit: string, change: (value: number) => void, label: string) {
  const wrapper = element('div', 'slider');
  const input = element('input');
  input.type = 'range';
  input.min = String(min);
  input.max = String(max);
  input.step = '1';
  input.value = String(value);
  input.setAttribute('aria-label', label);
  const output = element('output', '', value + unit);
  input.oninput = () => { output.textContent = input.value + unit; change(Number(input.value)); };
  wrapper.append(input, output);
  return wrapper;
}

/** Font picker: suggested families plus a free text field for anything installed. */
function fontPicker(options: string[], value: string, change: (value: string) => void, label: string, defaultLabel = t('settings.font.system')) {
  const wrapper = element('div', 'font-picker');
  const known = options.includes(value) || !value;
  const choice = select([['', defaultLabel], ...options.map((font): [string, string] => [font, font]), ['custom', t('settings.font.other')]],
    known ? value : 'custom', next => {
      custom.hidden = next !== 'custom';
      if (next === 'custom') custom.focus();
      else change(next);
    }, label);
  const custom = element('input');
  custom.placeholder = t('settings.font.custom');
  custom.value = known ? '' : value;
  custom.hidden = known;
  custom.onchange = () => change(custom.value.trim());
  wrapper.append(choice, custom);
  return wrapper;
}

let open: HTMLDialogElement | null = null;

export function openSettings(initial: Section = 'appearance') {
  if (open) { open.focus(); return; }
  const dialog = element('dialog', 'settings-dialog');
  open = dialog;
  dialog.addEventListener('close', () => { dialog.remove(); open = null; }, { once: true });
  const nav = element('nav', 'settings-nav');
  const content = element('div', 'settings-content');
  const header = element('header', 'settings-header');
  const close = element('button', 'icon-button');
  close.type = 'button';
  close.append(icon('close'));
  close.setAttribute('aria-label', t('settings.close'));
  close.onclick = () => dialog.close();
  header.append(element('h2', '', t('settings.title')), close);
  const reset = element('button', 'settings-reset', t('settings.reset'));
  reset.type = 'button';
  reset.prepend(icon('restore'));
  reset.onclick = () => {
    if (!window.confirm(t('settings.resetConfirm'))) return;
    resetSettings();
    render();
  };
  const navList = element('div', 'settings-nav-list');
  nav.append(navList, reset);
  const body = element('div', 'settings-body');
  body.append(nav, content);
  dialog.append(header, body);
  document.body.append(dialog);
  let section: Section = initial;
  let providers: DetectedProvider[] | null = null;

  const set = (change: (draft: Settings) => void) => { updateSettings(change); render(); };

  function render() {
    navList.replaceChildren(...sections.map(entry => {
      const button = element('button');
      button.type = 'button';
      button.append(icon(entry.icon), entry.label);
      button.setAttribute('aria-current', String(entry.id === section));
      button.onclick = () => { section = entry.id; render(); };
      return button;
    }));
    const current = settings();
    const title = element('h3', '', sections.find(entry => entry.id === section)!.label);
    const rows: Node[] = [];
    if (section === 'appearance') {
      rows.push(
        row(t('settings.language.label'), t('settings.language.hint'), segmented<LanguagePreference>([
          { value: 'system', label: t('settings.language.system'), icon: 'monitor' },
          ...languages.map(language => ({ value: language.code, label: language.name })),
        ], current.language, value => {
          if (value === current.language) return;
          updateSettings(draft => { draft.language = value; });
          location.reload();
        })),
        row(t('settings.theme.label'), t('settings.theme.hint'), segmented<Theme>([
          { value: 'dark', label: t('settings.theme.dark'), icon: 'moon' }, { value: 'light', label: t('settings.theme.light'), icon: 'sun' }, { value: 'system', label: t('settings.theme.system'), icon: 'monitor' },
        ], current.theme, value => set(draft => { draft.theme = value; }))),
        row(t('settings.accent.label'), t('settings.accent.hint'), accentPicker(current.accent, value => set(draft => { draft.accent = value; }))),
        row(t('settings.density.label'), t('settings.density.hint'), segmented<Density>([
          { value: 'compact', label: t('settings.density.compact') }, { value: 'normal', label: t('settings.density.normal') }, { value: 'comfortable', label: t('settings.density.comfortable') },
        ], current.density, value => set(draft => { draft.density = value; }))),
      );
    } else if (section === 'text') {
      const preview = element('div', 'font-preview');
      preview.append(element('p', '', t('settings.preview.text')), element('code', '', t('settings.preview.code')));
      rows.push(
        row(t('settings.uiFont.label'), t('settings.uiFont.hint'), fontPicker(uiFonts, current.uiFont, value => set(draft => { draft.uiFont = value; }), t('settings.uiFont.label'))),
        row(t('settings.uiSize.label'), '', slider(11, 17, current.uiSize, ' px', value => updateSettings(draft => { draft.uiSize = value; }), t('settings.uiSize.label'))),
        row(t('settings.codeFont.label'), t('settings.codeFont.hint'), fontPicker(codeFonts, current.codeFont, value => set(draft => { draft.codeFont = value; }), t('settings.codeFont.label'))),
        row(t('settings.terminalFont.label'), t('settings.terminalFont.hint'), fontPicker(terminalFonts, current.terminalFont, value => set(draft => { draft.terminalFont = value; }), t('settings.terminalFont.label'), t('settings.font.sameAsCode'))),
        row(t('settings.codeSize.label'), '', slider(10, 18, current.codeSize, ' px', value => updateSettings(draft => { draft.codeSize = value; }), t('settings.codeSize.label'))),
        preview,
      );
    } else if (section === 'behaviour') {
      rows.push(
        row(t('settings.fetchOnOpen.label'), t('settings.fetchOnOpen.hint'),
          toggle(current.fetchOnOpen, checked => set(draft => { draft.fetchOnOpen = checked; }), t('settings.fetchOnOpen.label'))),
        row(t('settings.autoFetch.label'), t('settings.autoFetch.hint'), select(
          [['0', t('settings.autoFetch.off')], ...[5, 15, 30].map((minutes): [string, string] => [String(minutes), t('settings.autoFetch.every', { count: minutes })])],
          String(current.autoFetch), value => set(draft => { draft.autoFetch = Number(value); }), t('settings.autoFetch.label'))),
        row(t('settings.openView.label'), '', segmented<'history' | 'work'>([
          { value: 'history', label: t('app.views.history') }, { value: 'work', label: t('app.views.work') },
        ], current.openView, value => set(draft => { draft.openView = value; }))),
        row(t('settings.editor.label'), t('settings.editor.hint'), editorField(current.editor)),
        row(t('settings.minimal.label'), t('settings.minimal.hint'), select(
          [['0', t('settings.minimal.off')], ...[560, 640, 760, 900].map((width): [string, string] => [String(width), t('settings.minimal.below', { width })])],
          String(current.minimalBelow), value => set(draft => { draft.minimalBelow = Number(value); }), t('settings.minimal.label'))),
      );
    } else if (section === 'git') {
      rows.push(
        row(t('settings.prune.label'), t('settings.prune.hint'),
          toggle(current.git.pruneOnFetch, checked => set(draft => { draft.git.pruneOnFetch = checked; }), t('settings.prune.label'))),
        row(t('settings.pull.label'), t('settings.pull.hint'), segmented<PullStrategy>([
          { value: 'ff', label: t('settings.pull.ff') }, { value: 'rebase', label: 'Rebase' }, { value: 'merge', label: 'Merge' },
        ], current.git.pullStrategy, value => set(draft => { draft.git.pullStrategy = value; }))),
        row(t('settings.autostash.label'), t('settings.autostash.hint'),
          toggle(current.git.autoStash, checked => set(draft => { draft.git.autoStash = checked; }), t('settings.autostash.label'))),
        row(t('settings.confirmSync.label'), t('settings.confirmSync.hint'),
          toggle(current.git.confirmSync, checked => set(draft => { draft.git.confirmSync = checked; }), t('settings.confirmSync.label'))),
        row(t('settings.afterCommit.label'), t('settings.afterCommit.hint'), segmented<'none' | 'push'>([
          { value: 'none', label: 'Commit' }, { value: 'push', label: 'Commit & Push' },
        ], current.git.afterCommit, value => set(draft => { draft.git.afterCommit = value; }))),
        row(t('settings.untracked.label'), t('settings.untracked.hint'), segmented<'show' | 'hide'>([
          { value: 'show', label: t('settings.untracked.show') }, { value: 'hide', label: t('settings.untracked.hide') },
        ], current.git.untracked, value => set(draft => { draft.git.untracked = value; }))),
      );
    } else if (section === 'account') {
      rows.push(...accountSection());
    } else {
      rows.push(...aiSection(current));
    }
    content.replaceChildren(title, ...rows);
  }

  function editorField(value: string) {
    const input = element('input');
    input.value = value;
    input.placeholder = t('settings.editor.placeholder');
    input.spellcheck = false;
    input.setAttribute('aria-label', t('settings.editor.label'));
    input.onchange = () => updateSettings(draft => { draft.editor = input.value.trim(); });
    return input;
  }

  function accentPicker(value: Accent, change: (value: Accent) => void) {
    const group = element('div', 'accent-picker');
    const names: Record<Accent, string> = { green: t('settings.accent.green'), blue: t('settings.accent.blue'), purple: t('settings.accent.purple'), orange: t('settings.accent.orange') };
    for (const accent of Object.keys(names) as Accent[]) {
      const swatch = element('button', 'accent-swatch');
      swatch.type = 'button';
      swatch.dataset.accent = accent;
      swatch.title = names[accent];
      swatch.setAttribute('aria-label', names[accent]);
      swatch.setAttribute('aria-pressed', String(accent === value));
      if (accent === value) swatch.append(icon('check'));
      swatch.onclick = () => change(accent);
      group.append(swatch);
    }
    return group;
  }

  function aiSection(current: Settings): Node[] {
    const intro = element('p', 'setting-intro', t('settings.ai.intro'));
    const list = element('div', 'provider-list');
    if (!providers) {
      list.append(element('p', 'setting-intro', t('settings.ai.searching')));
      void invoke<DetectedProvider[]>('detect_ai_providers').then(found => { providers = found; render(); })
        .catch(error => { list.replaceChildren(element('p', 'setting-intro', errorText(error))); });
    }
    for (const provider of providers ?? []) {
      const card = element('div', 'provider-card');
      const mark = element('span', 'provider-icon');
      mark.append(icon(provider.id === 'ollama' ? 'cpu' : provider.id));
      const text = element('div', 'provider-text');
      const status = element('small', provider.path ? 'provider-found' : 'provider-missing', provider.path ? t('settings.ai.installed', { path: provider.path }) : t('settings.ai.missing'));
      text.append(element('strong', '', provider.name), status, element('small', '', provider.cloud ? t('settings.ai.cloud') : t('settings.ai.local')));
      card.append(mark, text, toggle(!!provider.path && current.ai.enabled[provider.id], checked => set(draft => { draft.ai.enabled[provider.id] = checked; }), t('settings.ai.enable', { name: provider.name }), !provider.path));
      list.append(card);
      if (provider.id === 'ollama' && provider.path && current.ai.enabled.ollama) {
        const model = element('input');
        model.value = current.ai.ollamaModel;
        model.placeholder = defaults.ai.ollamaModel;
        model.onchange = () => set(draft => { draft.ai.ollamaModel = model.value.trim() || defaults.ai.ollamaModel; });
        list.append(row(t('settings.ai.ollamaModel.label'), t('settings.ai.ollamaModel.hint'), model));
      }
    }
    return [
      intro,
      list,
      element('p', 'setting-intro', t('settings.ai.choice')),
      row(t('settings.ai.confirmCloud.label'), t('settings.ai.confirmCloud.hint'), toggle(current.ai.confirmCloud, checked => set(draft => { draft.ai.confirmCloud = checked; }), t('settings.ai.confirmCloud.label'))),
    ];
  }

  render();
  dialog.showModal();
}
