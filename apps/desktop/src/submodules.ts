import { refreshButton } from './refresh-button';
import { invoke } from '@tauri-apps/api/core';
import { icon } from './icons';
import { logGit } from './output';

export type Submodule = {
  path: string;
  directory: string;
  expected: string | null;
  current: string | null;
  branch: string | null;
  initialized: boolean;
  dirty: boolean;
  conflicted: boolean;
  provider: string;
};

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function control(label: string, handler: () => void) {
  const button = element('button', label);
  button.type = 'button';
  button.onclick = handler;
  return button;
}

const commands = {
  init: 'git submodule update --init --checkout',
  align: 'git submodule update --checkout',
  stage: 'git add',
};
type Action = keyof typeof commands;
let serial = 0;

export function showSubmodules(
  host: HTMLElement,
  parent: string | undefined,
  open: (entry: Submodule) => void,
  report: (entries: Submodule[]) => void,
  refresh: () => void,
) {
  const request = ++serial;
  host.replaceChildren();
  if (!parent) return;
  const path = parent;
  const header = element('div');
  header.className = 'submodules-header';
  header.append(element('h2', 'Submodule'), refreshButton('Aggiorna l’elenco dei submodule', () => void load()));
  const status = element('p');
  status.setAttribute('role', 'status');
  const list = element('div');
  host.append(header, status, list);
  let busy = false;
  /** What the list currently shows: an identical read is not redrawn. */
  let drawn = '';
  void load();
  document.addEventListener('git-operation', function onOperation(event: Event) {
    if (request !== serial) { document.removeEventListener('git-operation', onOperation); return; }
    if ((event as CustomEvent<string>).detail === path && !busy) void load();
  });

  async function load() {
    try {
      const entries = await invoke<Submodule[]>('list_submodules', { path });
      if (request !== serial) return;
      const signature = JSON.stringify(entries);
      if (signature === drawn) return;
      drawn = signature;
      const cards = entries.map(render);
      list.replaceChildren(...cards);
      if (!entries.length) status.textContent = 'Nessun submodule in questo worktree.';
      report(entries);
    } catch (error) {
      if (request === serial) status.textContent = String(error);
    }
  }

  function render(entry: Submodule) {
    const row = element('article');
    row.className = 'submodule-row';
    const title = element('h3', entry.path);
    title.prepend(icon('git'));
    const state = entry.conflicted ? 'Riferimento in conflitto'
      : !entry.initialized ? 'Da inizializzare'
      : entry.current === entry.expected ? 'Allineato' : 'Commit diverso';
    const label = element('span', state + (entry.dirty ? ' · Modifiche locali' : ''));
    label.className = 'submodule-state';
    label.dataset.attention = String(entry.conflicted || entry.dirty || entry.current !== entry.expected);
    const refs = element('div');
    refs.className = 'submodule-refs';
    refs.append(element('span', 'Riferimento nell’indice del padre'), commit(entry.expected),
      element('span', 'Nel submodule'), commit(entry.current));
    if (entry.initialized) refs.append(element('span', 'Branch'), element('span', entry.branch ?? 'HEAD scollegato'));
    const actions = element('div');
    actions.className = 'actions';
    if (entry.initialized) {
      actions.append(control('Apri submodule', () => open(entry)));
      if (entry.current !== entry.expected && !entry.conflicted) {
        const align = control('Allinea al commit del padre…', () => {
          if (window.confirm('Allineare «' + entry.path + '» al commit ' + entry.expected?.slice(0, 12) + '?')) {
            void run(entry, 'align');
          }
        });
        align.disabled = entry.dirty || !entry.expected;
        if (entry.dirty) align.title = 'Salva prima le modifiche locali nel submodule';
        actions.append(align);
        if (entry.current) actions.append(control('Metti il riferimento nello staging', () => void run(entry, 'stage')));
      }
    } else if (!entry.conflicted) {
      actions.append(control('Inizializza', () => void run(entry, 'init')));
    }
    row.append(title, label, refs, actions);
    return row;
  }

  function commit(value: string | null) {
    const node = element('code', value?.slice(0, 12) ?? '—');
    if (value) node.title = value;
    return node;
  }

  async function run(entry: Submodule, action: Action) {
    if (busy) return;
    busy = true;
    const buttons = Array.from(host.querySelectorAll('button')).filter(button => !button.disabled);
    for (const button of buttons) button.disabled = true;
    status.textContent = 'Operazione in corso…';
    try {
      await logGit(path, commands[action] + ' -- ' + JSON.stringify(entry.path), 'submodule_action',
        { path, relative: entry.path, action });
      if (request !== serial) return;
      status.textContent = action === 'stage' ? 'Riferimento in staging. Puoi registrarlo con un commit nel padre.' : 'Operazione completata.';
      await load();
      refresh();
    } catch (error) {
      if (request === serial) status.textContent = String(error);
    } finally {
      busy = false;
      for (const button of buttons) button.disabled = false;
    }
  }
}
