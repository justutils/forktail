import { invoke } from '@tauri-apps/api/core';
import { logGit } from './output';

export type Worktree = { path: string; branch: string | null; available: boolean };

export function showWorktrees(
  host: HTMLElement,
  trees: Worktree[],
  current: string,
  switchTo: (path: string) => void,
  created: (branch: string) => Promise<void>,
) {
  const picker = document.createElement('select');
  picker.setAttribute('aria-label', 'Worktree');
  for (const tree of trees) {
    const option = new Option((tree.branch ?? 'HEAD scollegato') + (tree === trees[0] ? ' · principale' : ''), tree.path);
    option.title = tree.path;
    option.disabled = !tree.available;
    picker.append(option);
  }
  picker.value = current;
  picker.onchange = () => switchTo(picker.value);

  const details = document.createElement('details');
  const summary = document.createElement('summary');
  summary.textContent = 'Nuovo worktree…';
  const form = document.createElement('form');
  form.className = 'actions branch-controls';
  const branch = document.createElement('input');
  branch.required = true;
  branch.placeholder = 'Nome del nuovo branch';
  branch.setAttribute('aria-label', branch.placeholder);
  const destination = document.createElement('input');
  destination.required = true;
  destination.placeholder = 'Percorso della nuova cartella';
  destination.setAttribute('aria-label', destination.placeholder);
  const create = document.createElement('button');
  create.textContent = 'Crea worktree';
  const message = document.createElement('span');
  message.setAttribute('role', 'alert');
  form.append(branch, destination, create, message);
  form.onsubmit = async event => {
    event.preventDefault();
    if (create.disabled || !branch.value.trim() || !destination.value.trim()) return;
    create.disabled = true;
    picker.disabled = true;
    message.textContent = '';
    const name = branch.value.trim();
    const path = destination.value.trim();
    try {
      await logGit(current, 'git worktree add · ' + name, 'add_worktree', { path: current, destination: path, branch: name });
      await created(name);
    } catch (error) {
      message.textContent = String(error);
    } finally {
      create.disabled = false;
      picker.disabled = false;
    }
  };
  details.append(summary, form);
  host.replaceChildren(picker, details);
}

export function listWorktrees(path: string) {
  return invoke<Worktree[]>('list_worktrees', { path });
}
