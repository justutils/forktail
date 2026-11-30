import { invoke } from '@tauri-apps/api/core';
import { logGit } from './output';
import { stashPanel } from './stash';

type Changes = { unstaged: string[]; staged: string[]; untracked: string[] };

function node<K extends keyof HTMLElementTagNameMap>(tag: K, text = '') {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
}

function actionButton(label: string, callback: () => void) {
  const button = node('button', label);
  button.type = 'button';
  button.onclick = callback;
  return button;
}

export function showChanges(host: HTMLElement, branchControls: HTMLElement, path: string | undefined, refresh: () => void) {
  host.replaceChildren();
  branchControls.replaceChildren();
  if (!path) return;
  const repo = path;
  const panel = node('details');
  panel.className = 'changes-panel';
  const key = 'working-copy:' + repo;
  panel.open = localStorage.getItem(key) === 'open';
  const controls = node('div');
  controls.className = 'actions';
  const files = node('div');
  const diff = node('div');
  const message = node('p');
  message.setAttribute('role', 'status');
  panel.append(node('summary', 'Modifiche locali e sincronizzazione'), controls, files, diff, stashPanel(repo, refresh, load), message);
  host.append(panel);
  let busy = false;
  let request = 0;

  async function run(work: () => Promise<void>) {
    if (busy) return;
    busy = true;
    message.textContent = '';
    try { await work(); }
    catch (error) { message.textContent = String(error); }
    finally { busy = false; }
  }

  function gitCommand(action: string, value = '') {
    const argument = JSON.stringify(value);
    return ({
      stage: 'git add -- ' + argument,
      unstage: 'Rimuovi dallo staging ' + argument,
      commit: 'git commit',
      create_branch: 'git switch -c ' + argument,
      switch_branch: 'git switch ' + argument,
      pull: 'git pull --ff-only',
    } as Record<string, string>)[action] ?? 'git ' + action;
  }

  function git(action: string, value = '') {
    return run(async () => {
      await logGit(repo, gitCommand(action, value), 'git_action', { path: repo, action, value });
      refresh();
    });
  }

  async function readDiff(file: string, staged: boolean) {
    const selected = ++request;
    const patch = await invoke<string>('read_worktree_diff', { path: repo, file, staged });
    if (request !== selected) return;
    diff.replaceChildren(node('h3', file), node('pre', patch));
    if (staged) return;
    const count = [...patch.matchAll(/^@@ /gm)].length;
    for (let hunk = 0; hunk < count; hunk++) {
      diff.append(actionButton('Aggiungi blocco ' + (hunk + 1), () => void run(async () => {
        await logGit(repo, 'git apply --cached · ' + file + ' · blocco ' + (hunk + 1), 'stage_hunk', { path: repo, file, expected: patch, hunk });
        refresh();
      })));
    }
  }

  async function load() {
    const status = await invoke<Changes>('read_changes', { path: repo });
    files.replaceChildren();
    for (const [heading, names, kind] of [
      ['Nello staging', status.staged, 'staged'],
      ['Modificati', status.unstaged, 'unstaged'],
      ['Non tracciati', status.untracked, 'untracked'],
    ] as const) {
      if (!names.length) continue;
      files.append(node('h3', heading));
      for (const file of names) {
        const row = node('div');
        row.className = 'actions';
        if (kind === 'untracked') row.append(node('span', file));
        else row.append(actionButton(file, () => void run(() => readDiff(file, kind === 'staged'))));
        row.append(actionButton(kind === 'staged' ? 'Rimuovi dallo staging' : 'Aggiungi allo staging',
          () => void git(kind === 'staged' ? 'unstage' : 'stage', file)));
        files.append(row);
      }
    }
    const commit = node('input');
    commit.placeholder = 'Messaggio di commit';
    commit.setAttribute('aria-label', 'Messaggio di commit');
    const submit = actionButton('Commit', () => void git('commit', commit.value));
    submit.disabled = true;
    commit.oninput = () => { submit.disabled = !status.staged.length || !commit.value.trim(); };
    files.append(commit, submit);
  }

  for (const [label, op] of [['Fetch', 'fetch'], ['Pull · fast-forward', 'pull'], ['Push', 'push']]) {
    controls.append(actionButton(label, () => void run(async () => {
      const summary = await invoke<string>('read_sync_summary', { path: repo, action: op });
      if (!window.confirm(label + '\n\n' + summary)) return;
      await logGit(repo, gitCommand(op), 'git_action', { path: repo, action: op, value: '' });
      refresh();
    })));
  }
  const branch = node('select');
  branch.setAttribute('aria-label', 'Branch locale');
  branch.append(new Option('Seleziona branch', ''));
  const branchMessage = node('span');
  branchMessage.setAttribute('role', 'alert');

  async function changeBranch(action: string, value: string) {
    branchMessage.textContent = '';
    try {
      await logGit(repo, gitCommand(action, value), 'git_action', { path: repo, action, value });
      refresh();
    } catch (error) {
      branchMessage.textContent = String(error);
    }
  }

  const switchButton = actionButton('Cambia branch', () => { if (branch.value) void changeBranch('switch_branch', branch.value); });
  switchButton.disabled = true;
  branch.onchange = () => { switchButton.disabled = !branch.value; };
  const name = node('input');
  name.placeholder = 'Nome del nuovo branch';
  name.setAttribute('aria-label', 'Nome del nuovo branch');
  const newBranch = node('details');
  newBranch.className = 'branch-create';
  const create = actionButton('Crea branch', () => {
    if (name.value.trim()) void changeBranch('create_branch', name.value.trim());
  });
  const creation = node('div');
  creation.className = 'actions';
  creation.append(name, create);
  name.onkeydown = event => { if (event.key === 'Enter') create.click(); };
  newBranch.append(node('summary', 'Nuovo branch…'), creation);
  branchControls.append(branch, switchButton, newBranch, branchMessage);
  void invoke<string[]>('list_branches', { path: repo }).then(branches => {
    for (const ref of branches) {
      const name = ref.replace(/^refs\/heads\//, '');
      if (name !== ref) branch.append(new Option(name, name));
    }
  }).catch(error => { branchMessage.textContent = String(error); });
  panel.ontoggle = () => {
    localStorage.setItem(key, panel.open ? 'open' : 'closed');
    if (panel.open) void run(load);
  };
  if (panel.open) void run(load);
}
