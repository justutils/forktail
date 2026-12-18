import { invoke } from '@tauri-apps/api/core';
import { logGit } from './output';
import { icon } from './icons';
import { setTabBadge } from './tab-badges';
import { openSession } from './terminal';
import { availableAssistants, assistantIcon } from './assistant-picker';
import { showContextMenu } from './context-menu';
import { openFolder } from './folder-actions';
import { errorText, t } from './i18n';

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
  setTabBadge('worktrees', trees.length > 1 ? { kind: 'count', text: String(trees.length), title: t('worktrees.badge', { count: trees.length }) } : null);
  const head = element('div', 'worktree-head');
  const intro = element('div');
  intro.append(element('h3', '', t('worktrees.title')), element('p', 'worktree-hint', t('worktrees.hint')));
  const add = element('button', 'primary', t('worktrees.new'));
  add.type = 'button';
  head.append(intro, add);

  const form = element('form', 'worktree-form');
  form.hidden = true;
  const branch = element('input');
  branch.required = true;
  branch.placeholder = t('worktrees.branchName');
  branch.setAttribute('aria-label', branch.placeholder);
  const destination = element('input');
  destination.required = true;
  destination.placeholder = t('worktrees.destinationPlaceholder');
  destination.setAttribute('aria-label', t('worktrees.destination'));
  const create = element('button', 'primary', t('worktrees.create'));
  const initLabel = element('label', 'worktree-init');
  const init = element('input');
  init.type = 'checkbox';
  init.checked = true;
  initLabel.append(init, t('worktrees.initSubmodules'), element('small', '', t('worktrees.initSubmodulesHint')));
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
        message.textContent = t('worktrees.initializing');
        try { await logGit(where, 'git submodule update --init --recursive', 'init_worktree_submodules', { path: where }); }
        catch (error) { document.dispatchEvent(new CustomEvent('app-error', { detail: t('worktrees.submodulesFailed', { error: errorText(error) }) })); }
      }
      await created(name);
    } catch (error) {
      message.textContent = errorText(error);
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
    title.append(icon('folder'), element('strong', '', tree.branch ?? t('worktrees.detached')));
    if (index === 0) title.append(chip(t('worktrees.main'), 'main', t('worktrees.mainHint')));
    if (active) title.append(chip(t('worktrees.current'), 'current', t('worktrees.currentHint')));
    if (!tree.available) title.append(chip(t('worktrees.missing'), 'missing', t('worktrees.missingHint')));
    const path = element('code', 'worktree-path', tree.path);
    path.title = tree.path;
    const state = element('span', 'worktree-state');
    if (tree.available) {
      void invoke<{ changed: number }>('read_change_counts', { path: tree.path }).then(counts => {
        state.textContent = counts.changed ? t('worktrees.changed', { count: counts.changed }) : t('worktrees.clean');
        state.dataset.dirty = String(counts.changed > 0);
      }).catch(() => {});
    }
    const info = element('div', 'worktree-info');
    info.append(title, path);
    const actions = element('div', 'worktree-actions');
    actions.append(state);
    if (tree.available && tree.missing_submodules > 0) {
      const submodules = element('button', '', t('worktrees.init'));
      submodules.type = 'button';
      submodules.title = t('worktrees.initHint', { count: tree.missing_submodules });
      submodules.onclick = async () => {
        submodules.disabled = true;
        submodules.textContent = t('worktrees.initProgress');
        try {
          await logGit(tree.path, 'git submodule update --init --recursive', 'init_worktree_submodules', { path: tree.path });
          await created('');
        } catch (error) {
          submodules.disabled = false;
          submodules.textContent = t('worktrees.init');
          message.textContent = errorText(error);
          form.hidden = false;
        }
      };
      actions.append(submodules);
    }
    const open = element('button', '', t('worktrees.open'));
    open.type = 'button';
    open.disabled = active || !tree.available;
    open.onclick = () => switchTo(tree.path);
    const terminal = element('button', 'icon-button');
    terminal.type = 'button';
    terminal.append(icon('terminal'));
    terminal.title = t('worktrees.terminalHint');
    terminal.setAttribute('aria-label', t('worktrees.terminalLabel', { name: tree.branch ?? tree.path }));
    terminal.disabled = !tree.available;
    terminal.onclick = async () => {
      const box = terminal.getBoundingClientRect();
      const agents = await availableAssistants().then(found => found.filter(agent => agent.id !== 'ollama')).catch(() => []);
      const start = (program: 'shell' | 'claude' | 'codex' | 'cursor') => { switchTo(tree.path); openSession(tree.path, program); };
      showContextMenu(box.left, box.bottom + 4, [
        { label: t('worktrees.terminal'), icon: 'terminal', action: () => start('shell') },
        ...agents.map(agent => ({ label: agent.name, icon: assistantIcon(agent.id), action: () => start(agent.id as 'claude' | 'codex' | 'cursor') })),
      ]);
    };
    const folder = element('button', 'icon-button');
    folder.type = 'button';
    folder.append(icon('folder'));
    folder.title = t('worktrees.folderHint');
    folder.setAttribute('aria-label', t('worktrees.folderLabel', { name: tree.branch ?? tree.path }));
    folder.disabled = !tree.available;
    folder.onclick = () => void openFolder(tree.path);
    actions.append(open, terminal, folder);
    if (index > 0) {
      const remove = element('button', 'icon-button');
      remove.type = 'button';
      remove.append(icon('remove'));
      remove.title = t(active ? 'worktrees.removeActive' : 'worktrees.removeHint');
      remove.setAttribute('aria-label', t('worktrees.removeLabel', { name: tree.branch ?? tree.path }));
      remove.disabled = active;
      remove.onclick = async () => {
        if (!window.confirm(t('worktrees.removeConfirm', { name: tree.branch ?? tree.path, path: tree.path }))) return;
        remove.disabled = true;
        try {
          await logGit(current, 'git worktree remove · ' + tree.path, 'remove_worktree', { path: current, target: tree.path });
          await created('');
        } catch (error) {
          remove.disabled = false;
          message.textContent = errorText(error);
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
