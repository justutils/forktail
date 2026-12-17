import { invoke } from '@tauri-apps/api/core';
import { icon, type Icon } from './icons';
import { logGit } from './output';
import { syncSheet, type SheetFile } from './sync-sheet';
import { showRemotes } from './remotes';
import { showIdentity } from './identity';
import { settings } from './settings';
import { fetchCommand, fetchValue, pullCommand, pullDescription, pullValue } from './git-options';

type SyncStatus = { branch: string | null; upstream: string | null; ahead: number; behind: number };
type SyncPreview = {
  branch: string;
  destination: string | null;
  commits: { sha: string; subject: string }[];
  files: SheetFile[];
  /** Push of a branch with no remote branch: the remotes it can be published on. */
  publish: { remotes: string[]; remote: string } | null;
};
type Op = 'fetch' | 'pull' | 'push';

function command(op: Op) {
  const git = settings().git;
  return { fetch: fetchCommand(git), pull: pullCommand(git), push: 'git push' }[op];
}

function actionValue(op: Op) {
  const git = settings().git;
  return op === 'fetch' ? fetchValue(git) : op === 'pull' ? pullValue(git) : '';
}

/** Runs push or pull right away, without the preview sheet. */
async function runSync(repo: string, op: 'push' | 'pull', done: () => void) {
  await logGit(repo, command(op), 'git_action', { path: repo, action: op, value: actionValue(op) });
  done();
}
let generation = 0;
let stopAutoFetch = () => {};
let stopRefresh = () => {};

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function iconButton(glyph: Icon, label: string) {
  const button = element('button', 'sync-button');
  button.type = 'button';
  button.append(icon(glyph));
  button.setAttribute('aria-label', label);
  button.title = label;
  return button;
}

function commitCount(count: number) {
  return count === 1 ? '1 commit' : count + ' commit';
}

/** True when a pull stopped because local and remote branches have diverged. */
export function isDiverged(error: unknown) {
  return /fast-forward|diverging branches/i.test(String(error));
}

/** Opens the push/pull preview and runs the operation once confirmed. */
export async function confirmSync(repo: string, op: 'push' | 'pull', done: () => void, diverged = false) {
  const preview = await invoke<SyncPreview>('read_sync_preview', { path: repo, action: op });
  const push = op === 'push';
  const publish = push ? preview.publish : null;
  let remote = publish?.remote ?? '';
  const target = preview.destination ?? 'il remoto';
  const sheet = syncSheet({
    kind: op,
    title: publish ? 'Pubblica branch' : push ? 'Invia modifiche' : 'Ricevi modifiche',
    subtitle: publish
      ? `Il branch ${preview.branch} non ha un remote corrispondente. ${publish.remotes.length > 1 ? 'Scegli dove pubblicarlo.' : `Vuoi pubblicarlo su ${remote}?`}`
      : push
      ? `Invia ${commitCount(preview.commits.length)} da ${preview.branch} a ${target}.`
      : `Integra ${commitCount(preview.commits.length)} da ${target} in ${preview.branch} (${pullDescription(settings().git)}).`,
    listTitle: publish ? 'File da pubblicare' : push ? 'File da inviare' : 'File in arrivo',
    files: preview.files,
    empty: publish
      ? preview.commits.length ? 'Nessun file da mostrare.' : 'Il branch verrà pubblicato senza commit nuovi.'
      : !preview.destination
      ? 'Nessun branch remoto collegato a questo branch.'
      : push ? 'Nessuna modifica da inviare.' : 'Nessuna modifica in arrivo dall’ultimo Fetch.',
    confirmLabel: publish ? 'Pubblica' : push ? 'Push' : 'Pull',
  });
  if (!push) sheet.note.textContent = 'Anteprima basata sull’ultimo Fetch.';
  if (publish && publish.remotes.length > 1) {
    const label = element('label', '', 'Remote');
    const choice = element('select');
    choice.setAttribute('aria-label', 'Remote su cui pubblicare');
    for (const name of publish.remotes) choice.append(new Option(name, name, false, name === remote));
    choice.onchange = () => { remote = choice.value; };
    label.append(choice);
    sheet.body.append(label);
  }

  /** Local and remote have both moved: offer to integrate with a merge or a rebase instead of showing git's hints. */
  function offerIntegration() {
    const autostash = settings().git.autoStash;
    sheet.confirm.hidden = true;
    sheet.note.classList.remove('error');
    sheet.note.textContent = `${preview.branch} e ${target} hanno commit diversi, quindi non si può solo avanzare. Scegli come integrarli:`;
    const choices = element('div', 'sheet-choices');
    const choose = (label: string, hint: string, strategy: 'merge' | 'rebase') => {
      const button = element('button', strategy === 'merge' ? 'primary' : '', label);
      button.type = 'button';
      button.title = hint;
      button.onclick = async () => {
        sheet.setBusy(true);
        choices.querySelectorAll('button').forEach(each => { each.disabled = true; });
        sheet.note.textContent = strategy === 'merge' ? 'Merge in corso…' : 'Rebase in corso…';
        const flag = strategy === 'merge' ? '--no-rebase' : '--rebase';
        try {
          await logGit(repo, `git pull ${flag}${autostash ? ' --autostash' : ''}`, 'git_action', { path: repo, action: 'pull', value: strategy + (autostash ? '-autostash' : '') });
          sheet.setBusy(false);
          sheet.dialog.close();
          done();
        } catch (error) {
          sheet.setBusy(false);
          if (/conflict|conflitt/i.test(String(error))) {
            // The operation stays in progress: take the user to the guided conflict resolver.
            sheet.dialog.close();
            localStorage.setItem('merge-view:' + repo, 'conflicts');
            document.dispatchEvent(new Event('show-merge'));
            done();
            return;
          }
          choices.querySelectorAll('button').forEach(each => { each.disabled = false; });
          sheet.note.classList.add('error');
          sheet.note.textContent = String(error);
        }
      };
      return button;
    };
    choices.append(
      choose('Merge', 'Crea un commit di merge che unisce le due storie', 'merge'),
      choose('Rebase', 'Riapplica i tuoi commit sopra quelli del remoto, per una storia lineare', 'rebase'),
    );
    sheet.confirm.before(choices);
  }
  if (diverged) offerIntegration();
  sheet.confirm.onclick = async () => {
    sheet.setBusy(true);
    sheet.confirm.disabled = true;
    sheet.note.classList.remove('error');
    sheet.note.textContent = publish ? 'Pubblicazione in corso…' : push ? 'Invio in corso…' : 'Ricezione in corso…';
    try {
      if (publish) await logGit(repo, `git push --set-upstream ${remote} ${preview.branch}`, 'git_action', { path: repo, action: 'publish', value: remote });
      else await logGit(repo, command(op), 'git_action', { path: repo, action: op, value: actionValue(op) });
      sheet.setBusy(false);
      sheet.dialog.close();
      done();
    } catch (error) {
      sheet.setBusy(false);
      sheet.confirm.disabled = false;
      if (!push && isDiverged(error)) { offerIntegration(); return; }
      sheet.note.classList.add('error');
      sheet.note.textContent = String(error);
    }
  };
  sheet.show();
}

/**
 * Branch selector and quick Fetch / Pull / Push buttons shown in the title bar.
 * `refresh` re-renders the workspace after an operation changed the repository.
 */
export function showSyncBar(host: HTMLElement, path: string | undefined, refresh: () => void) {
  const current = ++generation;
  stopAutoFetch();
  stopRefresh();
  host.replaceChildren();
  if (!path) return;
  const repo = path;
  const pill = element('div', 'sync-pill');

  const menu = element('details', 'branch-menu');
  const summary = element('summary', 'branch-button');
  summary.setAttribute('aria-label', 'Branch corrente, apri per cambiarlo');
  const name = element('span', 'branch-name', '…');
  name.id = 'current-branch';
  summary.append(icon('branch'), name);
  const panel = element('div', 'branch-panel');
  menu.append(summary, panel);

  const fetch = iconButton('fetch', 'Fetch · scarica i riferimenti remoti');
  const pull = iconButton('pull', 'Pull');
  const push = iconButton('push', 'Push');
  const pullCount = element('span', 'sync-count');
  const pushCount = element('span', 'sync-count');
  pull.append(pullCount);
  push.append(pushCount);
  pill.append(menu, element('span', 'pill-divider'), fetch, pull, push);
  host.append(pill);

  /** `undefined` until the first status arrives; `null` for a branch with no remote branch. */
  let upstream: string | null | undefined;
  let busy = false;
  const setBusy = (value: boolean, spinning?: HTMLElement) => {
    busy = value;
    for (const button of [fetch, pull, push]) button.disabled = value;
    spinning?.classList.toggle('spinning', value);
  };
  const fail = (error: unknown) => document.dispatchEvent(new CustomEvent('app-error', { detail: String(error) }));

  async function updateStatus() {
    try {
      const status = await invoke<SyncStatus>('read_sync_status', { path: repo });
      if (current !== generation) return;
      upstream = status.upstream;
      name.textContent = status.branch ?? 'HEAD scollegato';
      summary.title = status.upstream ? `${status.branch} → ${status.upstream}` : (status.branch ?? 'HEAD scollegato') + ' · nessun branch remoto collegato';
      pullCount.textContent = status.behind ? String(status.behind) : '';
      pushCount.textContent = status.ahead ? String(status.ahead) : '';
      pull.title = status.behind ? `Pull · ${commitCount(status.behind)} da ricevere` : 'Pull';
      push.title = status.ahead ? `Push · ${commitCount(status.ahead)} da inviare` : 'Push';
      pull.setAttribute('aria-label', pull.title);
      push.setAttribute('aria-label', push.title);
    } catch (error) {
      if (current === generation) summary.title = String(error);
    }
  }

  fetch.onclick = async () => {
    if (busy) return;
    setBusy(true, fetch);
    try {
      await logGit(repo, command('fetch'), 'git_action', { path: repo, action: 'fetch', value: actionValue('fetch') });
      await updateStatus();
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false, fetch);
    }
  };
  for (const [button, op] of [[pull, 'pull'], [push, 'push']] as const) {
    button.onclick = async () => {
      if (busy) return;
      setBusy(true);
      // A branch with no remote branch always asks first: publishing it is a choice, not a plain push.
      const ask = settings().git.confirmSync || (op === 'push' && upstream === null);
      try { await (ask ? confirmSync(repo, op, refresh) : runSync(repo, op, refresh)); }
      catch (error) {
        // Without the preview sheet a diverged pull lands here: reopen it with the merge/rebase choice.
        if (op === 'pull' && isDiverged(error)) await confirmSync(repo, op, refresh, true).catch(fail);
        else fail(error);
      }
      finally { setBusy(false); }
    };
  }

  async function switchTo(action: 'switch_branch' | 'create_branch', value: string, message: HTMLElement) {
    message.textContent = '';
    try {
      const command = action === 'create_branch' ? 'git switch -c ' : 'git switch ';
      await logGit(repo, command + JSON.stringify(value), 'git_action', { path: repo, action, value });
      menu.open = false;
      refresh();
    } catch (error) {
      message.textContent = String(error);
    }
  }

  menu.ontoggle = async () => {
    if (!menu.open) return;
    const message = element('p', 'branch-error');
    message.setAttribute('role', 'alert');
    const list = element('div', 'branch-list');
    list.append(element('p', 'branch-loading', 'Caricamento…'));
    const input = element('input');
    input.placeholder = 'Nuovo branch dal commit corrente';
    input.setAttribute('aria-label', 'Nome del nuovo branch');
    const create = element('button', '', 'Crea');
    create.type = 'button';
    create.disabled = true;
    input.oninput = () => { create.disabled = !input.value.trim(); };
    create.onclick = () => void switchTo('create_branch', input.value.trim(), message);
    input.onkeydown = event => { if (event.key === 'Enter' && input.value.trim()) create.click(); };
    const form = element('div', 'branch-create');
    form.append(input, create);
    const remotes = element('button', 'branch-item');
    remotes.type = 'button';
    remotes.append(icon('settings'), element('span', '', 'Gestisci remote…'));
    remotes.onclick = () => { menu.open = false; showRemotes(repo); };
    const identity = element('button', 'branch-item');
    identity.type = 'button';
    identity.append(icon('user'), element('span', '', 'Identità per i commit…'));
    identity.onclick = () => { menu.open = false; void showIdentity(repo).catch(fail); };
    panel.replaceChildren(element('h4', '', 'Branch locali'), list, element('div', 'menu-separator'), form, message,
      element('div', 'menu-separator'), remotes, identity);
    try {
      const refs = await invoke<string[]>('list_branches', { path: repo });
      const branches = refs.filter(ref => ref.startsWith('refs/heads/')).map(ref => ref.slice('refs/heads/'.length));
      list.replaceChildren(...branches.map(branch => {
        const item = element('button', 'branch-item');
        item.type = 'button';
        const active = branch === name.textContent;
        item.setAttribute('aria-current', String(active));
        item.append(icon('branch'), element('span', '', branch));
        item.title = active ? 'Branch corrente' : 'Passa a ' + branch;
        item.onclick = () => { if (!active) void switchTo('switch_branch', branch, message); };
        return item;
      }));
      if (!branches.length) list.replaceChildren(element('p', 'branch-loading', 'Nessun branch locale.'));
    } catch (error) {
      list.replaceChildren();
      message.textContent = String(error);
    }
  };
  document.addEventListener('pointerdown', function close(event) {
    if (!host.isConnected || current !== generation) { document.removeEventListener('pointerdown', close); return; }
    if (menu.open && !menu.contains(event.target as Node)) menu.open = false;
  });

  void updateStatus();

  // Recount after any Git operation, when the window regains focus, and every 30 s
  // (commits made from the terminal or by an agent do not go through the app).
  const recount = () => { if (current === generation && !busy) void updateStatus(); };
  document.addEventListener('git-operation', recount);
  window.addEventListener('focus', recount);
  const ticker = window.setInterval(() => { if (!document.hidden) recount(); }, 30000);
  stopRefresh = () => {
    document.removeEventListener('git-operation', recount);
    window.removeEventListener('focus', recount);
    window.clearInterval(ticker);
  };

  // Background fetch keeps the incoming-commit badge current.
  const minutes = settings().autoFetch;
  if (minutes > 0) {
    const timer = window.setInterval(() => {
      if (current !== generation || !host.isConnected) { window.clearInterval(timer); return; }
      if (busy || document.hidden) return;
      void invoke('git_action', { path: repo, action: 'fetch', value: actionValue('fetch') }).then(updateStatus).catch(() => {});
    }, minutes * 60000);
    stopAutoFetch = () => window.clearInterval(timer);
  }
}
