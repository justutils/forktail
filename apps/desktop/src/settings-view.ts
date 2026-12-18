import { invoke } from '@tauri-apps/api/core';
import { icon, type Icon } from './icons';
import { languages, t, type LanguagePreference } from './i18n';
import type { PullStrategy } from './git-options';
import { accountSection } from './account-settings';
import {
  codeFonts, defaults, resetSettings, settings, terminalFonts, uiFonts, updateSettings,
  type Accent, type AiProviderId, type Density, type Settings, type Theme,
} from './settings';

type DetectedProvider = { id: AiProviderId; name: string; path: string | null; cloud: boolean };
type Section = 'appearance' | 'text' | 'behaviour' | 'git' | 'account' | 'ai';

const sections: { id: Section; label: string; icon: Icon }[] = [
  { id: 'appearance', label: 'Aspetto', icon: 'palette' },
  { id: 'text', label: 'Testo', icon: 'type' },
  { id: 'behaviour', label: 'Comportamento', icon: 'sliders' },
  { id: 'git', label: 'Git', icon: 'push' },
  { id: 'account', label: 'Account', icon: 'user' },
  { id: 'ai', label: 'Assistenti AI', icon: 'cpu' },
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
function fontPicker(options: string[], value: string, change: (value: string) => void, label: string, defaultLabel = 'Predefinito di sistema') {
  const wrapper = element('div', 'font-picker');
  const known = options.includes(value) || !value;
  const choice = select([['', defaultLabel], ...options.map((font): [string, string] => [font, font]), ['custom', 'Altro…']],
    known ? value : 'custom', next => {
      custom.hidden = next !== 'custom';
      if (next === 'custom') custom.focus();
      else change(next);
    }, label);
  const custom = element('input');
  custom.placeholder = 'Nome del font installato';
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
  close.setAttribute('aria-label', 'Chiudi impostazioni');
  close.onclick = () => dialog.close();
  header.append(element('h2', '', 'Impostazioni'), close);
  const reset = element('button', 'settings-reset', 'Ripristina predefiniti');
  reset.type = 'button';
  reset.prepend(icon('restore'));
  reset.onclick = () => {
    if (!window.confirm('Ripristinare tutte le impostazioni predefinite?')) return;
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
        row('Tema', 'Automatico segue l’impostazione del sistema.', segmented<Theme>([
          { value: 'dark', label: 'Scuro', icon: 'moon' }, { value: 'light', label: 'Chiaro', icon: 'sun' }, { value: 'system', label: 'Automatico', icon: 'monitor' },
        ], current.theme, value => set(draft => { draft.theme = value; }))),
        row('Colore di accento', 'Selezioni, pulsanti principali ed evidenziazioni.', accentPicker(current.accent, value => set(draft => { draft.accent = value; }))),
        row('Densità', 'Altezza delle righe nella cronologia.', segmented<Density>([
          { value: 'compact', label: 'Compatta' }, { value: 'normal', label: 'Normale' }, { value: 'comfortable', label: 'Comoda' },
        ], current.density, value => set(draft => { draft.density = value; }))),
      );
    } else if (section === 'text') {
      const preview = element('div', 'font-preview');
      preview.append(element('p', '', 'Interfaccia · Il branch corrente è main'), element('code', '', '+ const timeout = 60; // codice e diff'));
      rows.push(
        row('Font dell’interfaccia', 'Menu, elenchi e pulsanti.', fontPicker(uiFonts, current.uiFont, value => set(draft => { draft.uiFont = value; }), 'Font dell’interfaccia')),
        row('Dimensione dell’interfaccia', '', slider(11, 17, current.uiSize, ' px', value => updateSettings(draft => { draft.uiSize = value; }), 'Dimensione dell’interfaccia')),
        row('Font del codice', 'Diff, log e messaggi.', fontPicker(codeFonts, current.codeFont, value => set(draft => { draft.codeFont = value; }), 'Font del codice')),
        row('Font del terminale', 'Per vedere le icone del prompt (Powerline, starship) serve un Nerd Font installato; altrimenti viene usato il font del codice.', fontPicker(terminalFonts, current.terminalFont, value => set(draft => { draft.terminalFont = value; }), 'Font del terminale', 'Come il font del codice')),
        row('Dimensione del codice', '', slider(10, 18, current.codeSize, ' px', value => updateSettings(draft => { draft.codeSize = value; }), 'Dimensione del codice')),
        preview,
      );
    } else if (section === 'behaviour') {
      rows.push(
        row('Fetch alla selezione', 'Quando apri un repository scarica i riferimenti remoti, anche dei submodule.',
          toggle(current.fetchOnOpen, checked => set(draft => { draft.fetchOnOpen = checked; }), 'Fetch alla selezione')),
        row('Fetch automatico', 'Aggiorna i riferimenti remoti in background per mostrare i commit da ricevere.', select(
          [['0', 'Disattivato'], ['5', 'Ogni 5 minuti'], ['15', 'Ogni 15 minuti'], ['30', 'Ogni 30 minuti']],
          String(current.autoFetch), value => set(draft => { draft.autoFetch = Number(value); }), 'Fetch automatico')),
        row('Vista all’apertura di un repository', '', segmented<'history' | 'work'>([
          { value: 'history', label: 'Cronologia' }, { value: 'work', label: 'Modifiche e merge' },
        ], current.openView, value => set(draft => { draft.openView = value; }))),
        row('Vista minimal automatica', 'Sotto questa larghezza della finestra l’app passa da sola alla vista minimal e torna alla completa quando la finestra si allarga.', select(
          [['0', 'Disattivata'], ['560', 'Sotto 560 px'], ['640', 'Sotto 640 px'], ['760', 'Sotto 760 px'], ['900', 'Sotto 900 px']],
          String(current.minimalBelow), value => set(draft => { draft.minimalBelow = Number(value); }), 'Vista minimal automatica')),
        row('Lingua', 'Per ora l’interfaccia è solo in italiano. Le altre lingue arriveranno in un passo successivo.', element('span', 'setting-soon', 'Italiano')),
      );
    } else if (section === 'git') {
      rows.push(
        row('Rimuovi i riferimenti remoti eliminati', 'Il fetch, anche quello automatico, toglie i branch remoti che non esistono più sul server (--prune).',
          toggle(current.git.pruneOnFetch, checked => set(draft => { draft.git.pruneOnFetch = checked; }), 'Rimuovi i riferimenti remoti eliminati')),
        row('Strategia del Pull', 'Come integrare i commit in arrivo. Con rebase o merge possono comparire conflitti, da risolvere nella vista completa.', segmented<PullStrategy>([
          { value: 'ff', label: 'Solo fast-forward' }, { value: 'rebase', label: 'Rebase' }, { value: 'merge', label: 'Merge' },
        ], current.git.pullStrategy, value => set(draft => { draft.git.pullStrategy = value; }))),
        row('Stash automatico nel Pull', 'Mette da parte le modifiche locali prima del Pull e le ripristina dopo (--autostash). La vista minimal resta solo fast-forward.',
          toggle(current.git.autoStash, checked => set(draft => { draft.git.autoStash = checked; }), 'Stash automatico nel Pull')),
        row('Conferma prima di Pull e Push', 'Se disattivata, i pulsanti della barra eseguono l’operazione senza mostrare l’anteprima.',
          toggle(current.git.confirmSync, checked => set(draft => { draft.git.confirmSync = checked; }), 'Conferma prima di Pull e Push')),
        row('Pulsante principale del commit', 'Quale pulsante è in evidenza nella vista Modifiche, e risponde a Ctrl+Invio.', segmented<'none' | 'push'>([
          { value: 'none', label: 'Commit' }, { value: 'push', label: 'Commit & Push' },
        ], current.git.afterCommit, value => set(draft => { draft.git.afterCommit = value; }))),
        row('File non tracciati', 'Mostrali nell’elenco delle modifiche oppure nascondili.', segmented<'show' | 'hide'>([
          { value: 'show', label: 'Mostra' }, { value: 'hide', label: 'Nascondi' },
        ], current.git.untracked, value => set(draft => { draft.git.untracked = value; }))),
      );
    } else if (section === 'account') {
      rows.push(...accountSection());
    } else {
      rows.push(...aiSection(current));
    }
    content.replaceChildren(title, ...rows);
  }

  function accentPicker(value: Accent, change: (value: Accent) => void) {
    const group = element('div', 'accent-picker');
    const names: Record<Accent, string> = { green: 'Verde', blue: 'Blu', purple: 'Viola', orange: 'Arancione' };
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
    const intro = element('p', 'setting-intro', 'L’app può usare gli assistenti che hai già installato, ad esempio per suggerire il messaggio di un commit o risolvere conflitti. Nessuna chiave da configurare: si usa il login delle loro CLI. Qui scegli quali rendere disponibili.');
    const list = element('div', 'provider-list');
    if (!providers) {
      list.append(element('p', 'setting-intro', 'Ricerca degli assistenti installati…'));
      void invoke<DetectedProvider[]>('detect_ai_providers').then(found => { providers = found; render(); })
        .catch(error => { list.replaceChildren(element('p', 'setting-intro', String(error))); });
    }
    for (const provider of providers ?? []) {
      const card = element('div', 'provider-card');
      const mark = element('span', 'provider-icon');
      mark.append(icon(provider.id === 'ollama' ? 'cpu' : provider.id));
      const text = element('div', 'provider-text');
      const status = element('small', provider.path ? 'provider-found' : 'provider-missing', provider.path ? 'Installato · ' + provider.path : 'Non trovato nel PATH');
      text.append(element('strong', '', provider.name), status, element('small', '', provider.cloud ? 'Invia il codice al servizio del fornitore' : 'Funziona sul tuo computer, il codice non esce'));
      card.append(mark, text, toggle(!!provider.path && current.ai.enabled[provider.id], checked => set(draft => { draft.ai.enabled[provider.id] = checked; }), 'Abilita ' + provider.name, !provider.path));
      list.append(card);
      if (provider.id === 'ollama' && provider.path && current.ai.enabled.ollama) {
        const model = element('input');
        model.value = current.ai.ollamaModel;
        model.placeholder = defaults.ai.ollamaModel;
        model.onchange = () => set(draft => { draft.ai.ollamaModel = model.value.trim() || defaults.ai.ollamaModel; });
        list.append(row('Modello di Ollama', 'Un modello piccolo per il codice basta per i messaggi di commit.', model));
      }
    }
    return [
      intro,
      list,
      element('p', 'setting-intro', 'Ogni azione con l’IA ha una tendina per scegliere l’assistente, e ricorda la scelta fatta per quell’azione.'),
      row('Conferma prima di inviare codice', 'Chiede il permesso prima di mandare il diff a un servizio cloud.', toggle(current.ai.confirmCloud, checked => set(draft => { draft.ai.confirmCloud = checked; }), 'Conferma prima di inviare codice')),
    ];
  }

  render();
  dialog.showModal();
}
