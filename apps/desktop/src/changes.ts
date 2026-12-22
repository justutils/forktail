import { refreshButton } from './refresh-button';
import { invoke } from '@tauri-apps/api/core';
import { logGit } from './output';
import { stashPanel } from './stash';
import { icon, type Icon } from './icons';
import { renderPatch } from './diff';
import { fileActions } from './file-viewer';
import { makeResizable } from './resize';
import { suggestCommitMessage } from './commit-ai';
import { assistantButton } from './assistant-picker';
import { settings } from './settings';
import { pullCommand } from './git-options';
import { errorText, t } from './i18n';


type Changes = { unstaged: string[]; staged: string[]; untracked: string[]; conflicted: string[]; codes: Record<string, string> };
type WorktreeDiff = { patch: string; hunks: number; snapshot: number[] };
type Entry = { path: string; staged: boolean; unstaged: boolean; code: string };

function node<K extends keyof HTMLElementTagNameMap>(tag: K, text = '') {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
}

function actionButton(label: string, callback: () => void, glyph?: Icon) {
  const button = node('button', label);
  button.type = 'button';
  if (glyph) button.prepend(icon(glyph));
  button.onclick = callback;
  return button;
}

const drafts = new Map<string, string>();
let stopWatching = () => {};

/** Letter, colour kind and description for a `git status` code. */
function describe(code: string): [string, string, string] {
  if (code === '??') return ['U', 'added', t('changes.status.untracked')];
  const letter = [code[0], code[1]].find(value => value && value !== ' ' && value !== '?') ?? 'M';
  if (letter === 'A') return ['A', 'added', t('changes.status.added')];
  if (letter === 'D') return ['D', 'deleted', t('changes.status.deleted')];
  if (letter === 'R') return ['R', 'modified', t('changes.status.renamed')];
  return ['M', 'modified', t('changes.status.modified')];
}

export function showChanges(host: HTMLElement, path: string | undefined, refresh: () => void) {
  stopWatching();
  stopWatching = () => {};
  host.replaceChildren();
  if (!path) return;
  const repo = path;
  const lifecycle = new AbortController();
  const { signal } = lifecycle;
  const refreshIfActive = () => { if (!signal.aborted) refresh(); };
  const panel = node('details');
  panel.className = 'changes-panel';
  const key = 'working-copy:' + repo;
  panel.open = localStorage.getItem(key) === 'open';
  const body = node('div');
  body.className = 'changes-body';
  const files = node('div');
  files.className = 'file-list';
  const diff = node('div');
  diff.className = 'changes-diff';
  diff.hidden = true;
  body.append(files, diff);
  makeResizable(diff, { edge: 'left', key: 'detail', min: 280, max: () => body.clientWidth - 260, signal });
  const message = node('p');
  message.setAttribute('role', 'status');
  const summary = node('summary', t('changes.title'));
  const reload = refreshButton(t('changes.refresh'), event => {
    // Inside the summary: do not collapse the panel.
    event?.preventDefault();
    event?.stopPropagation();
    void run(load);
  });
  summary.append(reload);
  panel.append(summary, body, stashPanel(repo, refreshIfActive, load, signal), message);
  host.append(panel);
  let busy = false;
  let request = 0;
  /** What the file list currently shows: an identical read is not redrawn, so clicks are never lost. */
  let drawn = '';

  async function run(work: () => Promise<void>) {
    if (signal.aborted || busy) return;
    busy = true;
    message.textContent = '';
    try { await work(); }
    catch (error) { if (!signal.aborted) message.textContent = errorText(error); }
    finally { busy = false; }
  }

  function gitCommand(action: string, value = '') {
    const argument = JSON.stringify(value);
    return ({
      stage: 'git add -- ' + argument,
      unstage: t('changes.log.unstage', { file: argument }),
      commit: 'git commit',
      commit_signed: 'git commit -S',
      create_branch: 'git switch -c ' + argument,
      switch_branch: 'git switch ' + argument,
      pull: pullCommand(settings().git),
    } as Record<string, string>)[action] ?? 'git ' + action;
  }

  /** The file whose diff is open, and what the diff panel currently shows. */
  let shown: string | undefined;
  let drawnDiff = '';

  function closeDiff() {
    request++;
    shown = undefined;
    drawnDiff = '';
    diff.hidden = true;
    diff.replaceChildren();
    for (const row of files.querySelectorAll<HTMLElement>('.file-row')) row.classList.remove('selected');
  }

  /** Reads the list again and keeps the open diff open. Nothing else is rebuilt, so nothing flashes. */
  async function reloadChanges() {
    await load();
    if (signal.aborted || !shown) return;
    const row = files.querySelector<HTMLElement>('.file-row[data-file="' + CSS.escape(shown) + '"]');
    if (row) await readDiff(shown, row.dataset.staged === 'true'); else closeDiff();
  }

  function git(action: string, value = '', push = false) {
    return run(async () => {
      const finish = async () => { await reloadChanges(); refreshIfActive(); };
      await logGit(repo, gitCommand(action, value), 'git_action', { path: repo, action, value });
      if (action.startsWith('commit')) drafts.delete(repo);
      if (push) {
        try {
          await logGit(repo, 'git push', 'git_action', { path: repo, action: 'push', value: '' });
        } catch (error) {
          await finish();
          throw new Error(t('changes.pushFailed', { error: errorText(error) }));
        }
      }
      await finish();
    });
  }

  async function readDiff(file: string, staged: boolean) {
    const selected = ++request;
    const { patch, hunks: count, snapshot } = await invoke<WorktreeDiff>('read_worktree_diff', { path: repo, file, staged });
    if (signal.aborted || request !== selected) return;
    shown = file;
    for (const row of files.querySelectorAll<HTMLElement>('.file-row')) {
      row.classList.toggle('selected', row.dataset.file === file && row.dataset.staged === String(staged));
    }
    // Same diff as on screen: keep it, with its scroll position.
    const signature = JSON.stringify([file, staged, snapshot]);
    if (signature === drawnDiff) return;
    drawnDiff = signature;
    const header = node('div');
    header.className = 'detail-header';
    const close = actionButton('', closeDiff, 'close');
    close.className = 'close-detail';
    close.setAttribute('aria-label', t('changes.diff.close'));
    header.append(node('h3', file), close);
    const pre = node('pre');
    renderPatch(pre, patch, file);
    const hunks = node('div');
    hunks.className = 'actions hunk-actions';
    diff.hidden = false;
    const tools = node('div');
    tools.className = 'actions file-tools';
    tools.append(...fileActions({ repo, file }, text => {
      // The panel clears its own message at every refresh, the app's one stays.
      document.dispatchEvent(new CustomEvent('app-error', { detail: text }));
    }));
    diff.replaceChildren(header, tools, hunks, pre);
    for (let hunk = 0; hunk < count; hunk++) {
      hunks.append(actionButton(t('changes.hunk.add', { number: hunk + 1 }), () => void run(async () => {
        await logGit(repo, t('changes.log.stageHunk', { file, number: hunk + 1 }), 'stage_hunk', { path: repo, file, expected: snapshot, hunk });
        await reloadChanges();
      })));
    }
  }

  async function load() {
    if (signal.aborted) return;
    const status = await invoke<Changes>('read_changes', { path: repo });
    if (signal.aborted) return;
    const signature = JSON.stringify([status, localStorage.getItem('changes-tree'), settings().git.untracked, settings().git.afterCommit]);
    if (signature === drawn) return;
    drawn = signature;
    files.replaceChildren();
    const conflicted = status.conflicted ?? [];
    if (conflicted.length) {
      const notice = node('div');
      notice.className = 'conflict-notice';
      notice.append(node('strong', t('changes.conflicts.count', { count: conflicted.length })),
        node('span', t('changes.conflicts.hint')));
      const open = actionButton(t('changes.conflicts.resolveAll'), () => {
        document.dispatchEvent(new Event('show-merge'));
        document.dispatchEvent(new CustomEvent('resolve-conflicts'));
      });
      open.classList.add('primary');
      notice.append(open);
      files.append(notice);
      const title = node('h3', t('changes.conflicts.title'));
      title.className = 'section-title';
      title.append(node('span', String(conflicted.length)));
      files.append(title);
      for (const file of conflicted) {
        const row = node('div');
        row.className = 'file-row conflict-row';
        const badge = node('span', '!');
        badge.className = 'file-status';
        badge.dataset.kind = 'conflict';
        badge.title = t('changes.conflicts.title');
        const name = node('span', file);
        name.className = 'file-name';
        name.title = file;
        const resolve = actionButton(t('changes.conflicts.resolve'), () => document.dispatchEvent(new CustomEvent('resolve-conflicts', { detail: file })));
        resolve.className = 'conflict-resolve';
        row.append(badge, name, resolve);
        files.append(row);
      }
    }
    const entries = new Map<string, Entry>();
    const add = (file: string, staged: boolean) => {
      const entry = entries.get(file) ?? { path: file, staged: false, unstaged: false, code: status.codes?.[file] ?? (staged ? 'M ' : ' M') };
      if (staged) entry.staged = true; else entry.unstaged = true;
      entries.set(file, entry);
    };
    status.staged.forEach(file => add(file, true));
    status.unstaged.forEach(file => add(file, false));
    if (settings().git.untracked === 'show') status.untracked.forEach(file => add(file, false));
    const all = [...entries.values()].sort((a, b) => a.path.localeCompare(b.path));
    const stagedCount = all.filter(entry => entry.staged).length;

    const toolbar = node('div');
    toolbar.className = 'changes-toolbar';
    const total = node('strong', t('changes.total', { count: all.length }));
    const treeKey = 'changes-tree';
    const tree = localStorage.getItem(treeKey) !== 'list';
    const views = node('div');
    views.className = 'segmented changes-view';
    for (const [value, label] of [['tree', t('changes.view.tree')], ['list', t('changes.view.list')]] as const) {
      const option = actionButton(label, () => { localStorage.setItem(treeKey, value); void run(load); });
      option.setAttribute('aria-checked', String((value === 'tree') === tree));
      views.append(option);
    }
    toolbar.append(total, views);
    if (all.length) files.append(toolbar);

    // Stage or unstage several files, then refresh once.
    const toggleMany = (items: Entry[], stage: boolean) => run(async () => {
      for (const entry of items) {
        if (stage ? entry.unstaged || !entry.staged : entry.staged) {
          await logGit(repo, gitCommand(stage ? 'stage' : 'unstage', entry.path), 'git_action', { path: repo, action: stage ? 'stage' : 'unstage', value: entry.path });
        }
      }
      await reloadChanges();
    });
    const stageCircle = (items: Entry[], kind: 'file' | 'folder' | 'root', name = '') => {
      const full = items.every(entry => entry.staged && !entry.unstaged);
      const none = items.every(entry => !entry.staged);
      const circle = actionButton('', () => void toggleMany(items, !full));
      circle.className = 'stage-toggle';
      circle.dataset.state = full ? 'staged' : none ? 'none' : 'partial';
      if (full) circle.append(icon('check'));
      const text = t(`changes.${full ? 'unstage' : 'stage'}.${kind}`, { name });
      circle.title = text;
      circle.setAttribute('aria-label', text);
      return circle;
    };
    // Stage or unstage everything at once, from the toolbar.
    if (all.length) {
      const everything = all.every(entry => entry.staged && !entry.unstaged);
      const bulk = actionButton(t(everything ? 'changes.bulk.unstage' : 'changes.bulk.stage'), () => void toggleMany(all, !everything));
      bulk.className = 'stage-all';
      bulk.title = t(everything ? 'changes.bulk.unstageHint' : 'changes.bulk.stageHint');
      toolbar.insertBefore(bulk, views);
    }
    const fileRow = (entry: Entry, showFolder: boolean) => {
      const row = node('div');
      row.className = 'file-row';
      row.dataset.file = entry.path;
      row.dataset.staged = String(entry.staged && !entry.unstaged);
      const [letter, kind, description] = describe(entry.code);
      const badge = node('span', letter);
      badge.className = 'file-status';
      badge.dataset.kind = kind;
      badge.title = entry.staged && entry.unstaged ? t('changes.badge.partial', { description }) : entry.staged ? t('changes.badge.staged', { description }) : description;
      const slash = entry.path.lastIndexOf('/');
      const name = actionButton('', () => void run(() => readDiff(entry.path, entry.staged && !entry.unstaged)));
      name.className = 'file-name';
      name.title = entry.path;
      name.append(node('span', entry.path.slice(slash + 1)));
      if (showFolder && slash > 0) {
        const folder = node('small', entry.path.slice(0, slash));
        name.append(folder);
      }
      row.append(badge, name, stageCircle([entry], 'file', entry.path));
      return row;
    };
    if (tree) {
      const folders = new Map<string, Entry[]>();
      for (const entry of all) {
        const slash = entry.path.lastIndexOf('/');
        const folder = slash > 0 ? entry.path.slice(0, slash) : '';
        folders.set(folder, [...(folders.get(folder) ?? []), entry]);
      }
      const collapsedKey = 'changes-collapsed:' + repo;
      const collapsed = new Set<string>(JSON.parse(localStorage.getItem(collapsedKey) ?? '[]'));
      for (const [folder, items] of [...folders].sort(([a], [b]) => (a === '' ? -1 : b === '' ? 1 : a.localeCompare(b)))) {
        const group = node('div');
        group.className = 'file-group';
        const head = node('div');
        head.className = 'file-group-head';
        const toggle = actionButton('', () => {
          if (collapsed.has(folder)) collapsed.delete(folder); else collapsed.add(folder);
          localStorage.setItem(collapsedKey, JSON.stringify([...collapsed]));
          group.classList.toggle('collapsed', collapsed.has(folder));
          toggle.setAttribute('aria-expanded', String(!collapsed.has(folder)));
        });
        toggle.className = 'file-group-toggle';
        toggle.setAttribute('aria-expanded', String(!collapsed.has(folder)));
        toggle.append(icon('folder'), node('span', folder ? folder.split('/').join(' / ') : t('changes.folder.root')), node('small', String(items.length)));
        head.append(toggle, folder ? stageCircle(items, 'folder', folder) : stageCircle(items, 'root'));
        group.classList.toggle('collapsed', collapsed.has(folder));
        group.append(head, ...items.map(entry => fileRow(entry, false)));
        files.append(group);
      }
    } else {
      const flat = node('div');
      flat.className = 'file-group';
      flat.append(...all.map(entry => fileRow(entry, true)));
      files.append(flat);
    }
    if (!all.length && !conflicted.length) {
      const empty = node('p', t('changes.empty'));
      empty.className = 'empty-state';
      files.append(empty);
    }

    // Commit panel
    const box = node('div');
    box.className = 'commit-box';
    const head = node('div');
    head.className = 'commit-head';
    const staged = node('span', t(stagedCount ? 'changes.staged' : 'changes.stagedNone', { count: stagedCount }));
    staged.className = 'commit-count';
    staged.dataset.ready = String(stagedCount > 0);
    if (stagedCount) staged.prepend(icon('check'));
    head.append(node('h3', t('changes.commit.title')), staged);
    const field = node('div');
    field.className = 'commit-field';
    const commit = node('textarea');
    commit.placeholder = t(conflicted.length ? 'changes.commit.placeholderConflicts' : 'changes.commit.placeholder');
    commit.setAttribute('aria-label', t('changes.commit.label'));
    commit.rows = 4;
    commit.value = drafts.get(repo) ?? '';
    commit.disabled = !!conflicted.length;
    const suggest = assistantButton({
      action: 'commit-message',
      level: 'fast',
      className: 'commit-suggest',
      run: async assistant => {
        if (signal.aborted) return;
        if (commit.value.trim() && !window.confirm(t('changes.commit.replaceConfirm'))) return;
        message.textContent = t('changes.commit.reading', { name: assistant.name, profile: suggest.profile()?.label ?? '' });
        try {
          const text = await suggestCommitMessage(repo, assistant);
          if (signal.aborted) return;
          if (text) { commit.value = text; drafts.set(repo, text); update(); }
          message.textContent = '';
        } catch (error) {
          if (!signal.aborted) message.textContent = errorText(error);
        }
      },
    });
    suggest.setBlocked(!stagedCount || !!conflicted.length, t('changes.commit.suggestBlocked'));
    field.append(commit, suggest.element);
    const foot = node('div');
    foot.className = 'commit-foot';
    const signLabel = node('label');
    signLabel.className = 'commit-sign';
    const sign = node('input');
    sign.type = 'checkbox';
    sign.checked = localStorage.getItem('commit-sign') === 'true';
    sign.onchange = () => localStorage.setItem('commit-sign', String(sign.checked));
    signLabel.append(sign, t('changes.commit.sign'));
    signLabel.title = t('changes.commit.signHint');
    const record = (push: boolean) => {
      const button = actionButton(push ? 'Commit & Push' : 'Commit', () => {
        if (!button.disabled) void git(sign.checked ? 'commit_signed' : 'commit', commit.value, push);
      }, push ? 'push' : 'commit');
      return button;
    };
    const only = record(false);
    const andPush = record(true);
    // The Git setting picks the highlighted button, which is also the Ctrl+Enter one.
    const submit = settings().git.afterCommit === 'push' ? andPush : only;
    submit.classList.add('primary');
    const update = () => { only.disabled = andPush.disabled = !!conflicted.length || !stagedCount || !commit.value.trim(); };
    commit.oninput = () => { drafts.set(repo, commit.value); update(); };
    commit.onkeydown = event => { if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); submit.click(); } };
    update();
    foot.append(signLabel, only, andPush);
    box.append(head, field, foot);
    files.append(box);
  }

  panel.ontoggle = () => {
    if (signal.aborted) return;
    localStorage.setItem(key, panel.open ? 'open' : 'closed');
    if (panel.open) void run(load);
  };
  if (panel.open) void run(load);

  // Files committed or changed elsewhere (terminal, agent, other tool) must not linger in the list:
  // look again after Git operations, when the window regains focus, and every few seconds while visible.
  const typing = () => host.contains(document.activeElement) && document.activeElement instanceof HTMLTextAreaElement;
  const reloadIfIdle = () => {
    if (!panel.isConnected) { stop(); return; }
    if (panel.open && !busy && !typing()) void run(reloadChanges);
  };
  // Polling skips a hidden list; an operation updates it anyway, so it is current when shown.
  const quietRefresh = () => { if (!document.hidden && (!panel.isConnected || host.offsetParent)) reloadIfIdle(); };
  const onOperation = (event: Event) => { if ((event as CustomEvent<string>).detail === repo) reloadIfIdle(); };
  const timer = window.setInterval(quietRefresh, 4000);
  function stop() {
    lifecycle.abort();
    panel.ontoggle = null;
    window.clearInterval(timer);
  }
  stopWatching = stop;
  window.addEventListener('focus', quietRefresh, { signal });
  document.addEventListener('git-operation', onOperation, { signal });
}
