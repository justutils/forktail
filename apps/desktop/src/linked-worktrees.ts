import { invoke } from '@tauri-apps/api/core';
import { logGit } from './output';
import { icon } from './icons';
import { setTabBadge } from './tab-badges';
import { openSession } from './terminal';
import { availableAssistants, assistantIcon } from './assistant-picker';
import { showContextMenu } from './context-menu';
import { openFolder } from './folder-actions';

export type Worktree = { path: string; branch: string | null; available: boolean; missing_submodules: number };

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function chip(text: string, kind: string, title = '') {
  const node = element('span', 'worktree-chip', text);
  node.dataset.kind = kind;
  if (title) node.title = title;
  return node;
}

/**
 * The Worktree tab: every working folder of the repository with its branch and state,
 * where to open, create or remove them. `reload` reads the list again.
 */
export function showWorktrees(
  host: HTMLElement,
  trees: Worktree[],
  current: string,
  switchTo: (path: string) => void,
  created: (branch: string) => Promise<void>,
) {
  setTabBadge('worktrees', trees.length > 1 ? { kind: 'count', text: String(trees.length), title: `${trees.length} worktree` } : null);
  const head = element('div', 'worktree-head');
  const intro = element('div');
  intro.append(element('h3', '', 'Worktree'), element('p', 'worktree-hint',
    'Cartelle di lavoro dello stesso repository, ognuna con il suo branch aperto: ti permettono di tenere più branch contemporaneamente senza stash né checkout. Un branch può essere aperto in un solo worktree alla volta.'));
  const add = element('button', 'primary', 'Nuovo worktree…');
  add.type = 'button';
  head.append(intro, add);

  const form = element('form', 'worktree-form');
  form.hidden = true;
  const branch = element('input');
  branch.required = true;
  branch.placeholder = 'Nome del nuovo branch';
  branch.setAttribute('aria-label', branch.placeholder);
  const destination = element('input');
  destination.required = true;
  destination.placeholder = 'Percorso della nuova cartella, es. /home/utente/progetto-feature';
  destination.setAttribute('aria-label', 'Percorso della nuova cartella');
  const create = element('button', 'primary', 'Crea worktree');
  const initLabel = element('label', 'worktree-init');
  const init = element('input');
  init.type = 'checkbox';
  init.checked = true;
  initLabel.append(init, 'Inizializza i submodule', element('small', '', 'Li scarica dal server: un nuovo worktree parte con le loro cartelle vuote.'));
  const message = element('span', 'worktree-message');
  message.setAttribute('role', 'alert');
  form.append(branch, destination, create, initLabel, message);
  add.onclick = () => { form.hidden = !form.hidden; if (!form.hidden) branch.focus(); };
  form.onsubmit = async event => {
    event.preventDefault();
    if (create.disabled || !branch.value.trim() || !destination.value.trim()) return;
    create.disabled = true;
    message.textContent = '';
    const name = branch.value.trim();
    try {
      const where = destination.value.trim();
      await logGit(current, 'git worktree add · ' + name, 'add_worktree', { path: current, destination: where, branch: name });
      if (init.checked) {
        message.textContent = 'Inizializzazione dei submodule…';
        try { await logGit(where, 'git submodule update --init --recursive', 'init_worktree_submodules', { path: where }); }
        catch (error) { document.dispatchEvent(new CustomEvent('app-error', { detail: 'Worktree creato, ma i submodule non sono stati inizializzati: ' + String(error) })); }
      }
      await created(name);
    } catch (error) {
      message.textContent = String(error);
    } finally {
      create.disabled = false;
    }
  };

  const list = element('div', 'worktree-list');
  list.setAttribute('role', 'list');
  trees.forEach((tree, index) => {
    const row = element('div', 'worktree-row');
    row.setAttribute('role', 'listitem');
    const active = tree.path === current;
    row.dataset.current = String(active);
    const title = element('div', 'worktree-title');
    title.append(icon('folder'), element('strong', '', tree.branch ?? 'HEAD scollegato'));
    if (index === 0) title.append(chip('principale', 'main', 'La cartella originale del repository'));
    if (active) title.append(chip('in uso', 'current', 'È il worktree mostrato nell’app'));
    if (!tree.available) title.append(chip('non trovato', 'missing', 'La cartella non esiste più'));
    const path = element('code', 'worktree-path', tree.path);
    path.title = tree.path;
    const state = element('span', 'worktree-state');
    if (tree.available) {
      void invoke<{ changed: number }>('read_change_counts', { path: tree.path }).then(counts => {
        state.textContent = counts.changed ? (counts.changed === 1 ? '1 file modificato' : counts.changed + ' file modificati') : 'Pulito';
        state.dataset.dirty = String(counts.changed > 0);
      }).catch(() => {});
    }
    const info = element('div', 'worktree-info');
    info.append(title, path);
    const actions = element('div', 'worktree-actions');
    actions.append(state);
    if (tree.available && tree.missing_submodules > 0) {
      const submodules = element('button', '', 'Inizializza');
      submodules.type = 'button';
      submodules.title = `Inizializza i ${tree.missing_submodules} submodule vuoti di questo worktree (git submodule update --init --recursive)`;
      submodules.onclick = async () => {
        submodules.disabled = true;
        submodules.textContent = 'Inizializzazione…';
        try {
          await logGit(tree.path, 'git submodule update --init --recursive', 'init_worktree_submodules', { path: tree.path });
          await created('');
        } catch (error) {
          submodules.disabled = false;
          submodules.textContent = 'Inizializza';
          message.textContent = String(error);
          form.hidden = false;
        }
      };
      actions.append(submodules);
    }
    const open = element('button', '', 'Apri');
    open.type = 'button';
    open.disabled = active || !tree.available;
    open.onclick = () => switchTo(tree.path);
    const terminal = element('button', 'icon-button');
    terminal.type = 'button';
    terminal.append(icon('terminal'));
    terminal.title = 'Apri un terminale o un agente in questo worktree';
    terminal.setAttribute('aria-label', 'Apri un terminale o un agente in ' + (tree.branch ?? tree.path));
    terminal.disabled = !tree.available;
    terminal.onclick = async () => {
      const box = terminal.getBoundingClientRect();
      const agents = await availableAssistants().then(found => found.filter(agent => agent.id !== 'ollama')).catch(() => []);
      const start = (program: 'shell' | 'claude' | 'codex' | 'cursor') => { switchTo(tree.path); openSession(tree.path, program); };
      showContextMenu(box.left, box.bottom + 4, [
        { label: 'Terminale', icon: 'terminal', action: () => start('shell') },
        ...agents.map(agent => ({ label: agent.name, icon: assistantIcon(agent.id), action: () => start(agent.id as 'claude' | 'codex' | 'cursor') })),
      ]);
    };
    const folder = element('button', 'icon-button');
    folder.type = 'button';
    folder.append(icon('folder'));
    folder.title = 'Apri la cartella nel file manager';
    folder.setAttribute('aria-label', 'Apri la cartella di ' + (tree.branch ?? tree.path));
    folder.disabled = !tree.available;
    folder.onclick = () => void openFolder(tree.path);
    actions.append(open, terminal, folder);
    if (index > 0) {
      const remove = element('button', 'icon-button');
      remove.type = 'button';
      remove.append(icon('remove'));
      remove.title = active ? 'Apri un altro worktree prima di rimuovere questo' : 'Rimuovi il worktree (la cartella; il branch resta)';
      remove.setAttribute('aria-label', 'Rimuovi il worktree ' + (tree.branch ?? tree.path));
      remove.disabled = active;
      remove.onclick = async () => {
        if (!window.confirm(`Rimuovere il worktree «${tree.branch ?? tree.path}»?\n\nVerrà eliminata la cartella ${tree.path}. Il branch e i suoi commit restano nel repository. Git rifiuta se ci sono modifiche non salvate.`)) return;
        remove.disabled = true;
        try {
          await logGit(current, 'git worktree remove · ' + tree.path, 'remove_worktree', { path: current, target: tree.path });
          await created('');
        } catch (error) {
          remove.disabled = false;
          message.textContent = String(error);
          form.hidden = false;
        }
      };
      actions.append(remove);
    }
    row.append(info, actions);
    list.append(row);
  });
  host.replaceChildren(head, form, list);
}

export function listWorktrees(path: string) {
  return invoke<Worktree[]>('list_worktrees', { path });
}
