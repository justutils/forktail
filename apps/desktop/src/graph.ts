import { icon } from './icons';
import { createLayout, laneColor, laneStep, renderRow } from './graph-lanes';
import { invoke } from '@tauri-apps/api/core';
import { logGit } from './output';
import { tagPanel } from './tags';
import { squashPanel } from './commit-tools';
import { showCommitRuns } from './collaboration';
import { showCreatePull } from './create-pull';
import { providerRead } from './provider-read';
import { pullTerms, type PullProvider } from './pull-model';
import { refChips, renderPatch } from './diff';
import { fileActions } from './file-viewer';
import { makeResizable } from './resize';
import { openHistoryEditor } from './history-editor';
import { askChoice, askForm, askText, showContextMenu, type MenuItem } from './context-menu';
import { confirmSync } from './sync-bar';
import { backendFilter, forgetCatalog, hasFilter, historyToolbar } from './history-filter';
import { backendText, errorText, locale, t } from './i18n';

type Line = { sha: string; parents: string[]; refs: string; subject: string; author: string; date: number };
type Page = { lines: Line[]; branch: string; head: string | null; dirty: boolean; snapshot: string; next: number | null; total: number | null; incoming: string[]; outgoing: string[] };
type PullRemote = { remote: string; provider: PullProvider };

const dateFormat = new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

function cell(className: string, text: string) {
  const span = document.createElement('span');
  span.className = className;
  span.textContent = text;
  return span;
}
type Selection = { sha: string; file?: string; parent?: number };
let generation = 0;
let stopHistoryUpdates = () => {};

export function showHistory(container: HTMLElement, path: string | undefined, setBranch: (branch: string) => void, onCommitOperation: (conflict: boolean) => void) {
  const current = ++generation;
  stopHistoryUpdates();
  stopHistoryUpdates = () => {};
  container.replaceChildren();
  if (!path) return;
  const repo = path;
  const key = 'history:' + path;
  let selected: Selection | null = JSON.parse(localStorage.getItem(key) ?? 'null');
  let detailGeneration = 0;
  let targetBranch = '';
  let place = createLayout();
  const commits = new Map<string, Line>();
  let lanes = 1;
  let loadToken = 0;
  forgetCatalog(repo);
  const toolbar = historyToolbar(repo, () => reload());

  const summary = document.createElement('p');
  summary.className = 'history-status';
  summary.textContent = t('graph.loading');
  const layout = document.createElement('div');
  layout.className = 'history-layout';
  const graph = document.createElement('div');
  graph.className = 'graph';
  graph.setAttribute('role', 'list');
  const header = document.createElement('div');
  header.className = 'graph-header';
  header.append(cell('', t('graph.column.graph')), cell('', t('graph.column.description')), cell('', t('graph.column.date')),
    cell('', t('graph.column.author')), cell('', t('graph.column.commit')));
  graph.append(header);
  const detail = document.createElement('section');
  detail.className = 'commit-detail';
  detail.hidden = true;
  layout.append(graph, detail);
  const lifetime = new AbortController();
  let pullRemotes: PullRemote[] = [];
  const readPullRemotes = () => providerRead<PullRemote[]>('collaboration_remotes', { path: repo });
  const updatePullRemotes = () => void readPullRemotes().then(found => { pullRemotes = found; }).catch(() => {});
  updatePullRemotes();
  document.addEventListener('remotes-changed', updatePullRemotes, { signal: lifetime.signal });
  makeResizable(detail, { edge: 'left', key: 'detail', min: 280, max: () => layout.clientWidth - 360, signal: lifetime.signal });
  container.append(toolbar.element, summary, layout);

  function choose(selection: Selection | null) {
    selected = selection;
    if (selection) localStorage.setItem(key, JSON.stringify(selection));
    else localStorage.removeItem(key);
    for (const button of graph.querySelectorAll<HTMLButtonElement>('[data-sha]')) {
      button.setAttribute('aria-pressed', String(button.dataset.sha === selection?.sha));
    }
  }

  const commitOperations = {
    'cherry-pick': { action: 'start_cherry_pick', confirm: 'graph.confirm.cherryPick', confirmParent: 'graph.confirm.cherryPickParent' },
    revert: { action: 'start_revert', confirm: 'graph.confirm.revert', confirmParent: 'graph.confirm.revertParent' },
  } as const;

  /** Runs cherry-pick or revert of `sha` on the current branch after confirmation. */
  async function applyCommit(command: keyof typeof commitOperations, sha: string, parent?: number) {
    const operation = commitOperations[command];
    const short = sha.slice(0, 12);
    if (!window.confirm(t(parent ? operation.confirmParent : operation.confirm, { sha: short, branch: backendText(targetBranch), parent: parent ?? '' }))) return;
    const outcome = await logGit<{ status: string }>(repo, 'git ' + command + ' ' + short + ' → ' + targetBranch,
      operation.action, { path: repo, sha, target: targetBranch, mainline: parent });
    if (current === generation) onCommitOperation(outcome.status !== 'idle');
  }

  /** Opens the commit detail and expands one of its sections (tag, squash…). */
  function openSection(sha: string, subject: string, name: 'tag' | 'squash') {
    void selectCommit({ sha }, subject);
    const section = detail.querySelector<HTMLDetailsElement>(`:scope > details[data-section="${name}"]`);
    if (!section) return;
    section.open = true;
    section.querySelector<HTMLInputElement>('input')?.focus();
    section.scrollIntoView({ block: 'nearest' });
  }

  function copy(text: string, what: 'hash' | 'message' | 'name') {
    void navigator.clipboard.writeText(text)
      .then(() => {
        const copied = t(`graph.copied.${what}`);
        summary.textContent = copied;
        window.setTimeout(() => { if (summary.textContent === copied) summary.textContent = ''; }, 2500);
      })
      .catch(error => { summary.textContent = errorText(error); });
  }

  const fail = (error: unknown) => { summary.textContent = errorText(error); };
  const done = () => { if (current === generation) onCommitOperation(false); };
  const compare = (source: string) => document.dispatchEvent(new CustomEvent('open-comparison', { detail: source }));

  async function refAction(label: string, action: string, name: string, value?: string) {
    try {
      await logGit(repo, label, 'ref_action', { path: repo, action, name, value });
      done();
    } catch (error) { fail(error); }
  }

  /** Drops one unpublished commit through the history editor backend. */
  async function dropCommit(sha: string, subject: string) {
    try {
      const preview = await invoke<{ branch: string; head: string; base: { sha: string }; commits: { sha: string }[] }>('preview_history_edit', { path: repo, first: sha });
      if (!window.confirm(t('graph.confirm.drop', { subject, branch: backendText(targetBranch) }))) return;
      const steps = [...preview.commits].reverse().filter(commit => commit.sha !== sha).map(commit => ({ sha: commit.sha, combined: [] }));
      const result = await logGit<{ status: string }>(repo, t('graph.log.drop', { sha: sha.slice(0, 12) }), 'apply_history_edit', {
        path: repo, plan: { branch: preview.branch, head: preview.head, base: preview.base.sha, steps },
      });
      if (current === generation) onCommitOperation(result.status !== 'idle');
    } catch (error) { fail(error); }
  }

  async function resetTo(sha: string) {
    const mode = await askChoice(t('graph.reset.title'), t('graph.reset.text', { branch: backendText(targetBranch), sha: sha.slice(0, 8) }), [
      { value: 'mixed', label: t('graph.reset.mixed'), detail: t('graph.reset.mixedDetail'), primary: true },
      { value: 'soft', label: t('graph.reset.soft'), detail: t('graph.reset.softDetail') },
    ]);
    if (mode) await refAction(`git reset --${mode} ${sha.slice(0, 12)}`, 'reset_branch', sha, mode);
  }

  /** New branch starting at `sha` (a commit, or the tip of the reference `from`), optionally switching to it. */
  async function createBranchFrom(sha: string, from?: string) {
    const origin = from ?? sha.slice(0, 8);
    const answer = await askForm({
      title: t('graph.createBranch.title'),
      text: t(from ? 'graph.createBranch.fromRef' : 'graph.createBranch.fromCommit', { name: origin }),
      input: { label: t('graph.createBranch.name'), placeholder: t('graph.createBranch.placeholder') },
      checks: [{ key: 'switch', label: t('graph.createBranch.switch'), detail: t('graph.createBranch.switchDetail'), checked: true }],
      confirm: t('graph.createBranch.confirm'),
    });
    if (!answer) return;
    try {
      await logGit(repo, `git branch ${answer.value} ${origin}`, 'create_branch_at', { path: repo, name: answer.value, sha });
      if (answer.checks.switch) await logGit(repo, 'git switch ' + answer.value, 'git_action', { path: repo, action: 'switch_branch', value: answer.value });
      done();
    } catch (error) { fail(error); }
  }

  /** Delete dialog: says what would be lost and offers the remote branch too. */
  async function deleteBranch(name: string) {
    let info: { current: boolean; unique_commits: number; remote: { name: string; sha: string } | null };
    try {
      info = await invoke('read_branch_info', { path: repo, name });
    } catch (error) { fail(error); return; }
    if (info.current) { fail(t('graph.deleteBranch.current', { name })); return; }
    const lost = info.unique_commits;
    const answer = await askForm({
      title: t('graph.deleteBranch.title', { name }),
      text: t('graph.deleteBranch.text'),
      warning: lost ? t('graph.deleteBranch.unique', { count: lost }) : undefined,
      checks: [
        ...(lost ? [{ key: 'force', label: t('graph.deleteBranch.force'), detail: t('graph.deleteBranch.forceDetail'), required: true }] : []),
        ...(info.remote ? [{ key: 'remote', label: t('graph.deleteBranch.alsoRemote', { name: info.remote.name }), detail: t('graph.deleteBranch.alsoRemoteDetail', { sha: info.remote.sha.slice(0, 12) }) }] : []),
      ],
      confirm: t('graph.deleteBranch.confirm'),
      danger: true,
    });
    if (!answer) return;
    const force = Boolean(answer.checks.force);
    const remote = answer.checks.remote ? info.remote : null;
    try {
      const result = await logGit<{ status: string; output: string }>(repo,
        remote ? t('graph.log.deleteBranchRemote', { command: `git branch ${force ? '-D' : '-d'} ${name}`, name: remote.name }) : `git branch ${force ? '-D' : '-d'} ${name}`,
        'delete_branch', { path: repo, name, force, remote });
      if (current !== generation) return;
      done();
      if (result.status === 'partial') document.dispatchEvent(new CustomEvent('app-error', { detail: backendText(result.output) }));
    } catch (error) { fail(error); }
  }

  async function deleteRemoteBranch(remoteBranch: string, sha: string) {
    const answer = await askForm({
      title: t('graph.deleteRemote.title', { name: remoteBranch }),
      text: t('graph.deleteRemote.text', { sha: sha.slice(0, 12) }),
      checks: [{ key: 'sure', label: t('graph.deleteRemote.sure'), required: true }],
      confirm: t('graph.deleteRemote.confirm'),
      danger: true,
    });
    if (answer) await refAction(t('graph.log.deleteRemote', { name: remoteBranch }), 'delete_remote_branch', remoteBranch, sha);
  }

  function commitMenu(event: MouseEvent, line: Line, head: string | null) {
    event.preventDefault();
    const sha = line.sha;
    const merge = line.parents.length > 1;
    const onHead = sha === head;
    const pickHint = merge ? t('graph.menu.pickParent') : undefined;
    const items: MenuItem[] = [
      { label: t('graph.menu.details'), icon: 'commit', action: () => void selectCommit({ sha }, line.subject) },
      { separator: true },
      { label: t('graph.menu.addTag'), icon: 'tag', action: () => openSection(sha, line.subject, 'tag') },
      { label: t('graph.menu.createBranch'), icon: 'branch', action: () => void createBranchFrom(sha) },
      { separator: true },
      { label: t('graph.menu.checkout'), icon: 'commit', hint: t('graph.menu.detached'), disabled: onHead, action: () => {
        if (window.confirm(t('graph.confirm.checkoutCommit', { sha: sha.slice(0, 8) }))) void refAction('git switch --detach ' + sha.slice(0, 12), 'checkout_detached', sha);
      } },
      { label: 'Cherry-pick…', icon: 'commit', hint: pickHint, disabled: onHead,
        action: () => merge ? void selectCommit({ sha }, line.subject) : void applyCommit('cherry-pick', sha).catch(fail) },
      { label: 'Revert…', icon: 'restore', hint: pickHint,
        action: () => merge ? void selectCommit({ sha }, line.subject) : void applyCommit('revert', sha).catch(fail) },
      { label: t('graph.menu.drop'), icon: 'remove', danger: true, disabled: merge, action: () => void dropCommit(sha, line.subject) },
      { separator: true },
      { label: t('graph.menu.mergeInto'), icon: 'combine', disabled: onHead, action: () => compare(sha) },
      { label: t('graph.menu.rebaseOnCommit', { branch: backendText(targetBranch) }), icon: 'up', disabled: onHead, action: () => compare(sha) },
      { label: t('graph.menu.resetTo', { branch: backendText(targetBranch) }), icon: 'restore', disabled: onHead, action: () => void resetTo(sha) },
      { separator: true },
      { label: t('graph.menu.editHistory'), icon: 'edit', action: () => void openHistoryEditor(repo, sha, conflict => {
        if (current === generation) onCommitOperation(conflict);
      }).catch(fail) },
      { label: t('graph.menu.squash'), icon: 'combine', disabled: onHead, action: () => openSection(sha, line.subject, 'squash') },
      { separator: true },
      { label: t('graph.menu.copyHash'), icon: 'commit', hint: sha.slice(0, 8), action: () => copy(sha, 'hash') },
      { label: t('graph.menu.copyMessage'), icon: 'message', action: () => copy(line.subject, 'message') },
      { separator: true },
      { label: t('graph.menu.pipelines'), icon: 'delivery', action: () => {
        document.dispatchEvent(new Event('show-commit-pipelines'));
        showCommitRuns(sha);
      } },
    ];
    showContextMenu(event.clientX, event.clientY, items);
  }

  function choosePullRemote(remotes: PullRemote[], preferred?: string) {
    return remotes.find(entry => entry.remote === preferred) ?? remotes.find(entry => entry.remote === 'origin') ?? remotes[0];
  }

  /**
   * Opens the pull request form for `source` (the current branch when omitted), on the
   * given remote or else the repository's remote with a supported provider.
   */
  async function openPullRequest(source?: string, preferred?: string) {
    try {
      const remote = choosePullRemote(await readPullRemotes(), preferred);
      if (current !== generation) return;
      if (!remote) throw new Error(t('graph.pull.noRemote'));
      showCreatePull(repo, remote.remote, remote.provider, created => {
        document.dispatchEvent(new CustomEvent('pull-requests-changed', { detail: { path: repo, remote: remote.remote, created } }));
      }, source);
    } catch (error) { document.dispatchEvent(new CustomEvent('app-error', { detail: errorText(error) })); }
  }

  function createPullItem(source: string, remote?: string): MenuItem {
    const request = pullTerms(choosePullRemote(pullRemotes, remote)?.provider);
    return { label: t('graph.menu.openPull', { name: request.name, source }), icon: 'pullRequest', action: () => void openPullRequest(source, remote) };
  }

  /** Menu for a branch or tag label: actions depend on the kind of reference. */
  async function refMenu(event: MouseEvent, chip: HTMLElement, line: Line) {
    event.preventDefault();
    event.stopPropagation();
    const kind = chip.dataset.kind;
    const name = chip.dataset.name ?? chip.textContent ?? '';
    if (!name || name === 'HEAD') return commitMenu(event, line, null);
    const copyName: MenuItem = { label: t('graph.menu.copyName'), icon: 'message', action: () => copy(name, 'name') };
    let items: MenuItem[];
    if (kind === 'head') {
      // The checked-out branch has no remote branch yet: the same sheet offers to publish it.
      const status = await invoke<{ upstream: string | null }>('read_sync_status', { path: repo }).catch(() => null);
      items = [
        { label: t(status?.upstream === null ? 'graph.menu.publish' : 'graph.menu.push', { name }), icon: 'push', action: () => void confirmSync(repo, 'push', done).catch(fail) },
        { label: t('graph.menu.pull', { name }), icon: 'pull', action: () => void confirmSync(repo, 'pull', done).catch(fail) },
        { separator: true },
        createPullItem(name),
        { separator: true },
        { label: t('graph.menu.branchFromHere'), icon: 'branch', action: () => void createBranchFrom(line.sha, name) },
        { label: t('graph.menu.rename'), icon: 'edit', action: () => void rename(name) },
        { label: t('graph.menu.deleteBranch'), icon: 'remove', hint: t('graph.menu.isCurrent'), disabled: true, action: () => {} },
        { separator: true },
        copyName,
      ];
    } else if (kind === 'local') {
      items = [
        { label: t('graph.menu.checkoutRef', { name }), icon: 'branch', action: () => void (async () => {
          try { await logGit(repo, 'git switch ' + name, 'git_action', { path: repo, action: 'switch_branch', value: name }); done(); }
          catch (error) { fail(error); }
        })() },
        { separator: true },
        { label: t('graph.menu.mergeRef', { name, branch: backendText(targetBranch) }), icon: 'combine', action: () => compare('refs/heads/' + name) },
        { label: t('graph.menu.rebaseOnRef', { name, branch: backendText(targetBranch) }), icon: 'up', action: () => compare('refs/heads/' + name) },
        createPullItem(name),
        { separator: true },
        { label: t('graph.menu.branchFromHere'), icon: 'branch', action: () => void createBranchFrom(line.sha, name) },
        { label: t('graph.menu.rename'), icon: 'edit', action: () => void rename(name) },
        { label: t('graph.menu.deleteBranch'), icon: 'remove', danger: true, action: () => void deleteBranch(name) },
        { separator: true },
        copyName,
      ];
    } else if (kind === 'remote') {
      const local = name.slice(name.indexOf('/') + 1);
      items = [
        { label: t('graph.menu.checkoutAs', { name: local }), icon: 'branch', hint: t('graph.menu.newLocal'), action: () => void refAction('git switch --track ' + name, 'checkout_remote', name) },
        { separator: true },
        { label: t('graph.menu.mergeRef', { name, branch: backendText(targetBranch) }), icon: 'combine', action: () => compare('refs/remotes/' + name) },
        { label: t('graph.menu.rebaseOnRef', { name, branch: backendText(targetBranch) }), icon: 'up', action: () => compare('refs/remotes/' + name) },
        createPullItem(local, name.slice(0, name.indexOf('/'))),
        { separator: true },
        { label: t('graph.menu.branchFromHere'), icon: 'branch', action: () => void createBranchFrom(line.sha, name) },
        { label: t('graph.menu.deleteRemote'), icon: 'remove', danger: true, action: () => void deleteRemoteBranch(name, line.sha) },
        { separator: true },
        copyName,
      ];
    } else {
      items = [
        { label: t('graph.menu.checkout'), icon: 'commit', hint: t('graph.menu.detached'), action: () => {
          if (window.confirm(t('graph.confirm.checkoutTag', { name }))) void refAction('git switch --detach ' + name, 'checkout_detached', line.sha);
        } },
        { label: t('graph.menu.branchFromHere'), icon: 'branch', action: () => void createBranchFrom(line.sha, name) },
        { separator: true },
        { label: t('graph.menu.deleteTag'), icon: 'remove', danger: true, action: () => {
          if (window.confirm(t('graph.confirm.deleteTag', { name }))) void refAction('git tag -d ' + name, 'delete_tag', name);
        } },
        { separator: true },
        copyName,
      ];
    }
    showContextMenu(event.clientX, event.clientY, items);
  }

  async function rename(name: string) {
    const next = await askText(t('graph.rename.title'), t('graph.rename.text', { name }), { value: name, confirm: t('graph.rename.confirm') });
    if (next && next !== name) await refAction(`git branch -m ${name} ${next}`, 'rename_branch', name, next);
  }

  async function selectCommit(selection: Selection, subject?: string) {
    const request = ++detailGeneration;
    choose(selection);
    detail.hidden = false;
    const close = document.createElement('button');
    close.append(icon('close'));
    close.className = 'close-detail';
    close.setAttribute('aria-label', t('graph.detail.close'));
    close.onclick = () => {
      detailGeneration++;
      choose(null);
      detail.hidden = true;
      graph.querySelector<HTMLButtonElement>('[data-sha="' + selection.sha + '"]')?.focus();
    };
    const title = document.createElement('h2');
    title.textContent = subject ?? graph.querySelector<HTMLElement>('[data-sha="' + selection.sha + '"] .commit-subject')?.textContent ?? t('graph.detail.title');
    const hash = document.createElement('code');
    hash.className = 'commit-hash';
    hash.textContent = selection.sha.slice(0, 12);
    const header = document.createElement('div');
    header.className = 'detail-header';
    const heading = document.createElement('div');
    const meta = document.createElement('div');
    meta.className = 'detail-meta';
    const info = commits.get(selection.sha);
    meta.append(hash);
    if (info) meta.append(cell('', info.author), cell('', dateFormat.format(new Date(info.date * 1000))));
    heading.append(title, meta);
    header.append(heading, close);
    const filesTitle = document.createElement('h3');
    filesTitle.className = 'section-title';
    filesTitle.textContent = t('graph.detail.files');
    const files = document.createElement('div');
    files.className = 'files';
    const tools = document.createElement('div');
    tools.className = 'actions file-tools';
    const diff = document.createElement('pre');
    const message = document.createElement('p');
    message.setAttribute('role', 'alert');
    const actions = document.createElement('div');
    actions.className = 'actions';
    const pipelines = document.createElement('button');
    pipelines.append(icon('delivery'), t('graph.menu.pipelines'));
    pipelines.onclick = () => {
      document.dispatchEvent(new Event('show-commit-pipelines'));
      showCommitRuns(selection.sha);
    };
    const rewrite = document.createElement('button');
    rewrite.append(icon('edit'), t('graph.detail.editHistory'));
    rewrite.title = t('graph.detail.editHistoryHint');
    rewrite.onclick = () => {
      message.textContent = '';
      void openHistoryEditor(repo, selection.sha, conflict => {
        if (current === generation) onCommitOperation(conflict);
      }).catch(error => { message.textContent = errorText(error); });
    };
    actions.append(pipelines, rewrite);
    const operations = [
      { title: 'Cherry-pick…', command: 'cherry-pick' },
      { title: 'Revert…', command: 'revert' },
    ] as const;
    const buttons = operations.map(operation => {
      const button = document.createElement('button');
      button.textContent = operation.title;
      button.onclick = async () => {
        for (const control of buttons) control.disabled = true;
        message.textContent = '';
        try {
          await applyCommit(operation.command, selection.sha, selection.parent);
        } catch (error) {
          message.textContent = errorText(error);
        } finally {
          for (const control of buttons) control.disabled = false;
        }
      };
      button.disabled = true;
      return button;
    });
    actions.append(...buttons);
    const basePicker = document.createElement('div');
    // A new tag shows in the detail; a squash replaces the commit, so its detail closes.
    detail.replaceChildren(header, actions, basePicker,
      tagPanel(repo, selection.sha, () => { onCommitOperation(false); void selectCommit(selection); }),
      squashPanel(repo, selection.sha, () => { onCommitOperation(false); close.click(); }),
      filesTitle, files, tools, diff, message);

    async function selectFile(file: string) {
      choose({ ...selection, file });
      for (const item of files.querySelectorAll<HTMLButtonElement>('button')) item.setAttribute('aria-pressed', String(item.dataset.file === file));
      tools.replaceChildren(...fileActions({ repo, file, sha: selection.sha }, text => { message.textContent = text; }));
      diff.textContent = t('graph.detail.loadingDiff');
      try {
        const patch = await invoke<string>('read_patch', { path: repo, sha: selection.sha, file, parent: selection.parent });
        if (current === generation && request === detailGeneration && selected?.file === file) {
          renderPatch(diff, patch, file);
        }
      } catch (error) {
        if (current === generation && request === detailGeneration && selected?.file === file) diff.textContent = errorText(error);
      }
    }

    try {
      const parents = await invoke<string[]>('read_commit_parents', { path: repo, sha: selection.sha });
      if (current !== generation || request !== detailGeneration) return;
      if (parents.length > 1) {
        const label = document.createElement('label');
        label.textContent = t('graph.detail.referenceParent') + ' ';
        const picker = document.createElement('select');
        picker.append(new Option(t('graph.detail.chooseParent'), ''));
        for (const [index, sha] of parents.entries()) {
          picker.append(new Option(t('graph.detail.parent', { number: index + 1, sha: sha.slice(0, 12) }), String(index + 1)));
        }
        picker.value = selection.parent ? String(selection.parent) : '';
        picker.onchange = () => void selectCommit({ sha: selection.sha, parent: Number(picker.value) || undefined });
        label.append(picker);
        basePicker.append(label);
      }
      for (const button of buttons) button.disabled = parents.length > 1 && !selection.parent;
      const names = await invoke<string[]>('read_commit_files', { path: repo, sha: selection.sha, parent: selection.parent });
      if (current !== generation || request !== detailGeneration) return;
      if (!names.length) files.textContent = t('graph.detail.noFiles');
      for (const file of names) {
        const button = document.createElement('button');
        button.className = 'file-item';
        button.dataset.file = file;
        const slash = file.lastIndexOf('/');
        const base = document.createElement('span');
        base.className = 'file-base';
        base.textContent = file.slice(slash + 1);
        const dir = document.createElement('span');
        dir.className = 'file-dir';
        dir.textContent = slash >= 0 ? file.slice(0, slash) : '';
        button.append(base, dir);
        button.title = file;
        button.onclick = () => void selectFile(file);
        files.append(button);
      }
      if (selection.file && names.includes(selection.file)) void selectFile(selection.file);
      else if (selection.file) choose({ sha: selection.sha, parent: selection.parent });
    } catch {
      if (current === generation && request === detailGeneration) close.click();
    }
  }

  /** Pages currently on screen, to redraw only when a new read differs. */
  let drawn: Page[] = [];
  let refreshing = false;
  let again = false;

  const read = (offset: number) => invoke<Page>('read_graph', { path: repo, offset, filter: backendFilter(toolbar.filter()) });

  function clear() {
    place = createLayout();
    commits.clear();
    lanes = 1;
    drawn = [];
    graph.replaceChildren(header);
  }

  function reload() {
    loadToken++;
    clear();
    summary.textContent = t('graph.loadingShort');
    void load(0);
  }

  /**
   * Reads the history again (new commits, tags, branches). Unchanged history is left untouched,
   * so clicks are never lost; changed history is swapped in one step, keeping the scroll position.
   */
  async function refreshHistory() {
    if (refreshing) { again = true; return; }
    refreshing = true;
    forgetCatalog(repo);
    toolbar.refresh.disabled = true;
    toolbar.refresh.classList.add('spinning');
    const token = loadToken;
    try {
      const firstPage = await read(0);
      if (current !== generation || token !== loadToken) return;
      const previous = drawn[0];
      // The snapshot includes all refs, the upstream and the filter, not just
      // the commits visible on this page.
      if (previous?.snapshot === firstPage.snapshot && JSON.stringify(previous) === JSON.stringify(firstPage)) return;
      const pages = [firstPage];
      for (let next = pages[0].next; next !== null && pages.length < drawn.length; next = pages[pages.length - 1].next) pages.push(await read(next));
      // Dropped when the filter changed or more commits were loaded meanwhile.
      const shorter = pages.length < drawn.length && pages[pages.length - 1].next !== null;
      if (current !== generation || token !== loadToken || shorter) return;
      if (pages.some(page => page.snapshot !== firstPage.snapshot)) { again = true; return; }
      if (JSON.stringify(pages) === JSON.stringify(drawn)) return;
      const first = !drawn.length;
      const scroll = graph.scrollTop;
      loadToken++;
      clear();
      for (const page of pages) draw(page);
      graph.scrollTop = scroll;
      if (first && selected) void selectCommit(selected);
    } catch (error) {
      if (current === generation && token === loadToken) summary.textContent = errorText(error);
    } finally {
      refreshing = false;
      toolbar.refresh.disabled = false;
      toolbar.refresh.classList.remove('spinning');
      if (again && current === generation) { again = false; void refreshHistory(); }
    }
  }
  toolbar.refresh.onclick = () => void refreshHistory();
  // Any Git operation run from the app (commit, tag, branch, push…) updates the history, once per burst of operations.
  let pending = 0;
  const onOperation = (event: Event) => {
    if (current !== generation || !container.isConnected) { document.removeEventListener('git-operation', onOperation); return; }
    if ((event as CustomEvent<string>).detail !== repo) return;
    window.clearTimeout(pending);
    pending = window.setTimeout(() => {
      if (current !== generation) return;
      // A hidden history (another view is open) is refreshed when it comes back.
      if (container.offsetParent) void refreshHistory(); else stale = true;
    }, 400);
  };
  let stale = false;
  const visibility = new IntersectionObserver(entries => {
    if (current !== generation) { visibility.disconnect(); return; }
    if (stale && entries.some(entry => entry.isIntersecting)) { stale = false; void refreshHistory(); }
  });
  visibility.observe(container);
  document.addEventListener('git-operation', onOperation);
  // Tags or commits made in the integrated terminal or by an agent are picked up when the app regains focus.
  const onFocus = () => {
    if (current !== generation || !container.isConnected) { window.removeEventListener('focus', onFocus); return; }
    if (!toolbar.refresh.disabled) {
      if (container.offsetParent) void refreshHistory(); else stale = true;
    }
  };
  window.addEventListener('focus', onFocus);
  stopHistoryUpdates = () => {
    lifetime.abort();
    window.clearTimeout(pending);
    visibility.disconnect();
    window.removeEventListener('focus', onFocus);
    document.removeEventListener('git-operation', onOperation);
  };

  async function load(offset: number) {
    const token = loadToken;
    try {
      const page = await read(offset);
      if (current !== generation || token !== loadToken) return;
      if (offset && drawn[0]?.snapshot !== page.snapshot) {
        await refreshHistory();
        return;
      }
      draw(page);
      if (!offset && selected) void selectCommit(selected);
    } catch (error) {
      if (current === generation && token === loadToken) summary.textContent = errorText(error);
    }
  }

  /** Appends one page of commits below those already shown. */
  function draw(page: Page) {
    const filter = toolbar.filter();
    const first = !drawn.length;
    drawn.push(page);
    graph.querySelector('.load-more')?.remove();
    targetBranch = page.branch;
    setBranch(page.branch);
    summary.textContent = '';
    toolbar.showCount(page.total);
    if (first && !page.lines.length) {
      graph.append(cell('empty-state', t(hasFilter(filter) ? 'graph.empty.filtered' : 'graph.empty')));
      return;
    }
    const rows: HTMLElement[] = [];
    if (first && page.dirty && page.head && !hasFilter(filter)) {
      const layout = place({ sha: '', parents: [page.head] });
      const row = document.createElement('button');
      row.className = 'graph-row graph-uncommitted';
      row.append(renderRow(layout, { virtual: true }), cell('commit-subject', t('graph.uncommitted')), cell('commit-date', ''), cell('commit-author', ''), cell('commit-hash', '*'));
      row.title = t('graph.openChanges');
      row.onclick = () => document.dispatchEvent(new Event('show-working-copy'));
      row.oncontextmenu = event => {
        event.preventDefault();
        showContextMenu(event.clientX, event.clientY, [
          { label: t('graph.menu.openChanges'), icon: 'work', action: () => document.dispatchEvent(new Event('show-working-copy')) },
        ]);
      };
      lanes = Math.max(lanes, layout.width);
      rows.push(row);
    }
    for (const line of page.lines) {
      const layout = place(line);
      commits.set(line.sha, line);
      lanes = Math.max(lanes, layout.width);
      const sha = line.sha;
      const row = document.createElement('button');
      row.className = 'graph-row';
      row.dataset.sha = sha;
      row.setAttribute('aria-pressed', String(selected?.sha === sha));
      const description = document.createElement('span');
      description.className = 'commit-description';
      if (line.refs) {
        const refs = document.createElement('span');
        refs.className = 'commit-refs';
        const chips = refChips(line.refs);
        for (const chip of chips) {
          if (chip.dataset.kind !== 'tag') chip.style.setProperty('--c', laneColor(layout.color));
          chip.oncontextmenu = event => void refMenu(event, chip, line);
          // The folded remote part (`│ origin`) has the remote branch menu.
          for (const part of chip.querySelectorAll<HTMLElement>('.ref-remote')) part.oncontextmenu = event => void refMenu(event, part, line);
          chip.prepend(icon(chip.dataset.kind === 'tag' ? 'tag' : 'branch'));
        }
        refs.append(...chips);
        description.append(refs);
      }
      description.append(cell('commit-subject', line.subject));
      if (line.parents.length > 1) row.classList.add('graph-merge');
      const date = new Date(line.date * 1000);
      const when = cell('commit-date', line.date ? dateFormat.format(date) : '');
      when.title = date.toLocaleString(locale());
      row.append(
        renderRow(layout, { head: sha === page.head, merge: line.parents.length > 1 }),
        description, when, cell('commit-author', line.author), cell('commit-hash', sha.slice(0, 8)),
      );
      const sync = page.incoming.includes(sha) ? 'incoming' : page.outgoing.includes(sha) ? 'outgoing' : '';
      if (sync) row.dataset.sync = sync;
      row.title = line.subject + (sync === 'incoming' ? '\n' + t('graph.sync.incoming') : sync === 'outgoing' ? '\n' + t('graph.sync.outgoing') : '');
      row.onclick = () => void selectCommit({ sha }, line.subject);
      row.oncontextmenu = event => commitMenu(event, line, page.head);
      rows.push(row);
    }
    graph.style.setProperty('--graph-width', Math.max(48, laneStep * lanes + 16) + 'px');
    graph.append(...rows);
    if (page.next !== null) {
      const next = page.next;
      const more = document.createElement('button');
      more.textContent = t('graph.loadMore');
      more.className = 'load-more';
      more.onclick = () => {
        more.remove();
        void load(next);
      };
      graph.append(more);
    }
  }

  void load(0);
}
