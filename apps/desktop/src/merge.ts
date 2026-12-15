import { refreshButton } from './refresh-button';
import { setTabBadge } from './tab-badges';
import { invoke } from '@tauri-apps/api/core';
import { logGit } from './output';
import { icon } from './icons';
import { renderConflictFile, type Versions } from './conflict-editor';
import { delegateConflicts } from './conflict-agent';
import { assistantButton } from './assistant-picker';
import { agentSessions } from './terminal';

type Commit = { sha: string; subject: string };
type Preview = { source: string; target: string; base: string; commits: Commit[]; blockers: string[]; warnings: string[]; prediction: string; message: string; fast_forward: boolean };
type State = { operation: 'merge' | 'cherry_pick' | 'revert' | 'rebase' | null; status: 'idle' | 'conflict' | 'resolved'; files: string[] };
type View = 'comparison' | 'conflicts' | 'attention';
function capitalize(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function operationName(operation: State['operation']) {
  if (operation === 'cherry_pick') return 'cherry-pick';
  return operation ?? 'merge';
}

let generation = 0;
let stopWatching = () => {};
let refreshCurrent = () => {};

/** Brings the merge view and its banner up to date after an operation run elsewhere in the app. */
export function refreshMerge() {
  refreshCurrent();
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function button(label: string, action: () => void, primary = false) {
  const node = element('button', label);
  node.type = 'button';
  if (primary) node.className = 'primary';
  node.onclick = action;
  return node;
}

function branchName(ref: string) {
  return ref.replace(/^refs\/(heads|remotes)\//, '');
}

export function showMerge(host: HTMLElement, path: string | undefined, refreshHistory: () => void) {
  stopWatching();
  stopWatching = () => {};
  refreshCurrent = () => {};
  const current = ++generation;
  host.replaceChildren();
  const banner = document.getElementById('operation-banner');
  if (banner) { banner.hidden = true; banner.replaceChildren(); }
  setTabBadge('work', null);
  if (!path) return;
  const repo = path;
  const lifecycle = new AbortController();
  const { signal } = lifecycle;
  const viewKey = 'merge-view:' + repo;
  const sourceKey = 'merge-source:' + repo;
  const bar = element('div');
  bar.className = 'actions';
  const body = element('section');
  body.className = 'merge-panel';
  body.hidden = true;
  const error = element('p');
  error.setAttribute('role', 'alert');
  const graph = button('Torna al grafo', () => showView());
  const compare = button('Confronta branch…', () => void guard(comparison));
  const pending = button('● 1 attività richiede attenzione', () => void guard(attention), true);
  pending.hidden = true;
  bar.append(compare, pending, graph);
  host.append(bar, error, body);
  let running = false;
  let revision = 0;
  let stopConflictWatching = () => {};

  async function guard(work: () => Promise<void>) {
    if (signal.aborted || running) return;
    running = true;
    error.textContent = '';
    try { await work(); }
    catch (reason) { if (!signal.aborted) error.textContent = String(reason); }
    finally { running = false; }
  }

  function showView(view?: View) {
    if (signal.aborted) return;
    revision++;
    stopConflictWatching();
    stopConflictWatching = () => {};
    body.replaceChildren();
    body.hidden = !view;
    graph.hidden = !view;
    if (view) localStorage.setItem(viewKey, view);
    else localStorage.removeItem(viewKey);
  }

  async function updateStatus() {
    const result = await invoke<State>('read_merge_state', { path: repo });
    if (current !== generation) return result;
    publishStatus(result);
    return result;
  }

  function publishStatus(result: State) {
    pending.hidden = result.status === 'idle';
    pending.style.display = 'none'; // superseded by the operation banner; kept for the pending state it tracks
    renderBanner(result);
    host.dispatchEvent(new CustomEvent('merge-status', { bubbles: true, detail: { path: repo, pending: !pending.hidden } }));
  }

  type Delegation = { id: string; name: string; detail: string; changed?: boolean };
  const delegationKey = 'conflict-agent:' + repo;
  function delegation(): Delegation | null {
    const raw = localStorage.getItem(delegationKey);
    if (!raw) return null;
    try { return JSON.parse(raw) as Delegation; } catch { return { id: '', name: raw, detail: raw }; }
  }
  /** 'working' while the agent session runs, 'done' when it is ready, waiting for you, or closed. */
  function agentState(record: Delegation) {
    const session = agentSessions().find(entry => entry.worktree === repo && entry.agent === record.id);
    if (!session) return 'closed';
    return session.status === 'working' ? 'working' : session.status ? 'done' : 'started';
  }
  let lastState: State | null = null;
  document.addEventListener('agent-sessions-change', () => {
    if (current !== generation || !lastState) return;
    renderBanner(lastState);
    const record = delegation();
    if (record && agentState(record) !== 'working') document.dispatchEvent(new Event('conflict-files-check'));
  }, { signal });

  /** Persistent notice shown in every view while a merge, rebase, cherry-pick or revert is paused. */
  function renderBanner(result: State) {
    lastState = result;
    // Tab mark: conflicts to solve, or an operation waiting only for its confirmation.
    const label = operationName(result.operation);
    setTabBadge('work', result.status === 'conflict'
      ? { kind: 'warning', text: String(result.files.length), title: `${capitalize(label)} in corso: ${result.files.length === 1 ? '1 file in conflitto' : result.files.length + ' file in conflitto'}` }
      : result.status === 'resolved' ? { kind: 'info', title: `${capitalize(label)} in corso: conflitti risolti, da completare` } : null);
    const banner = document.getElementById('operation-banner');
    if (!banner) return;
    if (result.status === 'idle') { banner.hidden = true; banner.replaceChildren(); return; }
    const name = operationName(result.operation);
    const conflict = result.status === 'conflict';
    banner.hidden = false;
    banner.dataset.status = result.status;
    const text = element('div');
    text.className = 'banner-text';
    const count = result.files.length;
    text.append(element('strong', capitalize(name) + ' in corso'), element('span', conflict
      ? (count === 1 ? '1 file in conflitto da risolvere' : count + ' file in conflitto da risolvere')
      : 'Conflitti risolti: completa il ' + name + ' per creare il commit'));
    const open = button(conflict ? 'Risolvi conflitti' : 'Completa ' + name, () => {
      document.dispatchEvent(new Event('show-merge'));
      void guard(conflicts);
    }, true);
    const cancel = button('Annulla ' + name, () => void guard(() => abortOperation(result.operation)));
    cancel.classList.add('danger');
    const mark = element('span');
    mark.className = 'banner-icon';
    mark.append(icon(conflict ? 'combine' : 'commit'));
    const record = delegation();
    if (record && conflict) {
      const state = agentState(record);
      const line = element('span', (state === 'working' || state === 'started') && record.changed
        ? `${record.name} ha modificato i file (forse sta ancora lavorando): rivedi le modifiche.`
        : state === 'working' || state === 'started'
        ? `${record.detail} sta lavorando ai conflitti…`
        : state === 'done'
          ? `${record.name} ha finito: rivedi le modifiche e segna i file come risolti.`
          : `La sessione di ${record.name} è chiusa: rivedi le modifiche che ha lasciato.`);
      line.className = 'banner-agent';
      line.dataset.state = state;
      line.prepend(icon('sparkles'));
      text.append(line);
    }
    banner.replaceChildren(mark, text, cancel, open);
  }

  async function abortOperation(operation: State['operation']) {
    const name = operationName(operation);
    if (!window.confirm('Annullare il ' + name + ' corrente? Il branch torna com’era prima.')) return;
    await logGit(repo, 'git ' + name + ' --abort', 'abort_merge', { path: repo, operation });
    if (signal.aborted) return;
    await updateStatus();
    if (signal.aborted) return;
    refreshHistory();
    showView();
  }

  async function attention() {
    const state = await updateStatus();
    if (current !== generation) return;
    if (state.status === 'idle') { showView(); return; }
    showView('attention');
    body.append(element('h2', 'Attività da gestire'),
      button('Apri il ' + operationName(state.operation) + ' in sospeso', () => void guard(conflicts)));
  }

  async function comparison() {
    showView('comparison');
    const request = revision;
    const branches = await invoke<string[]>('list_branches', { path: repo });
    if (current !== generation || revision !== request) return;
    const select = element('select');
    select.setAttribute('aria-label', 'Branch sorgente');
    select.append(new Option('Seleziona il branch sorgente', ''));
    for (const branch of branches) select.append(new Option(branchName(branch), branch));
    const savedSource = localStorage.getItem(sourceKey) ?? '';
    if (/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(savedSource) && !branches.includes(savedSource)) {
      select.append(new Option('Commit ' + savedSource.slice(0, 8), savedSource));
    }
    select.value = savedSource;
    const contents = element('div');
    body.append(element('h2', 'Confronta branch'), select, contents);
    let loading = 0;
    const load = async () => {
      const ticket = ++loading;
      error.textContent = '';
      const source = select.value;
      localStorage.setItem(sourceKey, source);
      contents.replaceChildren();
      if (!source) return;
      let preview: Preview;
      try {
        preview = await invoke<Preview>('preview_merge', { path: repo, source });
      } catch (reason) {
        if (current === generation && request === revision && ticket === loading) error.textContent = String(reason);
        return;
      }
      if (current !== generation || request !== revision || ticket !== loading) return;
      const target = branchName(preview.target);
      const heading = element('h3', branchName(source) + ' → ' + target);
      const details = element('details');
      details.open = localStorage.getItem('merge-details') === 'true';
      details.ontoggle = () => localStorage.setItem('merge-details', String(details.open));
      details.append(element('summary', 'Mostra dettagli'), element('p', 'Base comune ' + preview.base.slice(0, 12)));
      const messageField = element('label');
      messageField.className = 'merge-message';
      const messageTitle = element('span', 'Messaggio del merge');
      const message = element('textarea');
      message.rows = 2;
      message.value = preview.message;
      message.disabled = preview.fast_forward;
      message.setAttribute('aria-label', 'Messaggio del commit di merge');
      const restore = button('Ripristina', () => { message.value = preview.message; message.rows = 2; restore.hidden = true; message.focus(); });
      restore.hidden = true;
      const fit = () => { message.rows = Math.min(8, Math.max(2, message.value.split('\n').length)); };
      message.oninput = () => {
        fit();
        restore.hidden = message.value === preview.message;
        merge.disabled = !!preview.blockers.length || (!preview.fast_forward && !message.value.trim());
      };
      const messageNote = element('small', preview.fast_forward
        ? 'Fast-forward: ' + target + ' avanza fino a ' + branchName(source) + ' senza creare un commit di merge.'
        : 'Puoi modificarlo: verrà usato anche se il merge si ferma su un conflitto.');
      const messageHead = element('span');
      messageHead.className = 'merge-message-head';
      messageHead.append(messageTitle, restore);
      messageField.append(messageHead, message, messageNote);
      const merge = button('Unisci in ' + target, () => void guard(async () => {
        const result = await logGit<State>(repo, 'git merge · ' + branchName(source) + ' → ' + target, 'start_merge',
          { path: repo, preview: { ...preview, message: message.value } });
        if (signal.aborted) return;
        refreshHistory();
        if (result.status !== 'idle') await conflicts();
        else showView();
      }), true);
      merge.disabled = !!preview.blockers.length;
      const rebase = button('Ribasa ' + target + ' su ' + branchName(source) + '…', () => void guard(async () => {
        if (!window.confirm('Ribasare ' + target + ' su ' + branchName(source) + '? I commit ribasati avranno nuovi identificatori.')) return;
        const result = await logGit<State>(repo, 'git rebase · ' + target + ' su ' + branchName(source),
          'start_rebase', { path: repo, preview });
        if (signal.aborted) return;
        refreshHistory();
        if (result.status !== 'idle') await conflicts();
        else showView();
      }));
      rebase.disabled = preview.source === preview.target;
      const grid = element('div');
      grid.className = 'merge-grid';
      const commits = element('div');
      const files = element('div');
      const diff = element('pre');
      grid.append(commits, files, diff);
      contents.append(heading, element('p', preview.commits.length + ' commit in ingresso · Merge standard · ' + preview.prediction),
        ...preview.blockers.map(reason => element('p', reason)),
        ...preview.warnings.map(reason => element('p', reason)), details, messageField, merge, rebase);
      if (preview.blockers.length) contents.append(refreshButton('Aggiorna il confronto', () => void load()));
      contents.append(grid);
      let selection = 0;
      async function showFiles(commit?: Commit) {
        const ticket = ++selection;
        files.replaceChildren();
        diff.replaceChildren();
        const names = commit
          ? await invoke<string[]>('read_commit_files', { path: repo, sha: commit.sha })
          : (await invoke<string>('compare_patch', { path: repo, source })).split('\0').filter(Boolean);
        if (signal.aborted || request !== revision || ticket !== selection) return;
        let diffRequest = 0;
        for (const file of names) {
          files.append(button(file, () => {
            const selected = ++diffRequest;
            const result = commit
              ? invoke<string>('read_patch', { path: repo, sha: commit.sha, file })
              : invoke<string>('compare_patch', { path: repo, source, file });
            const isSelected = () => !signal.aborted && request === revision && ticket === selection && selected === diffRequest;
            void result.then(text => { if (isSelected()) diff.textContent = text; })
              .catch(reason => { if (isSelected()) diff.textContent = String(reason); });
          }));
        }
      }
      const pick = (commit?: Commit) => void showFiles(commit).catch(reason => { if (!signal.aborted && request === revision) diff.textContent = String(reason); });
      commits.append(button('Tutte le modifiche', () => pick()));
      for (const commit of preview.commits) commits.append(button(commit.subject, () => pick(commit)));
      await showFiles();
    };
    select.onchange = () => void load().catch(reason => { if (!signal.aborted && request === revision) error.textContent = String(reason); });
    await load();
  }

  async function conflicts(preferred?: string) {
    const state = await updateStatus();
    if (current !== generation) return;
    if (state.status === 'idle') { showView(); return; }
    showView('conflicts');
    const request = revision;
    const operation = state.operation;
    const name = operationName(operation);
    const rebase = operation === 'rebase';
    const labels = rebase ? ['Base del rebase', 'Commit in applicazione'] : ['Versione attuale', 'In arrivo'];

    const view = element('section');
    view.className = 'conflict-view';
    const header = element('header');
    header.className = 'conflict-header';
    const titles = element('div');
    const count = state.files.length;
    titles.append(element('h2', 'Risoluzione conflitti · ' + name), element('p', count
      ? (count === 1 ? '1 file da risolvere. ' : count + ' file da risolvere. ') + 'Scegli per ogni blocco quale versione tenere, oppure modifica il risultato.'
      : 'Tutti i conflitti sono risolti. Completa il ' + name + ' per creare il commit.'));
    const abort = button('Annulla ' + name, () => void guard(() => abortOperation(operation)));
    abort.classList.add('danger');
    const finish = button('Completa ' + name, () => void guard(async () => {
      await logGit(repo, operation === 'merge' ? 'Completa merge · git commit --no-edit' : 'git ' + name + ' --continue', 'finish_merge', { path: repo, operation });
      if (signal.aborted) return;
      const next = await updateStatus();
      if (signal.aborted) return;
      refreshHistory();
      if (next.status !== 'idle') await conflicts();
      else showView();
    }), true);
    finish.disabled = state.status !== 'resolved';
    finish.title = finish.disabled ? 'Risolvi prima tutti i file' : '';
    const delegate = assistantButton({
      action: 'resolve-conflicts',
      agentsOnly: true,
      level: 'balanced',
      className: 'delegate-button',
      label: () => 'Delega all’IA',
      run: agent => {
        if (signal.aborted || revision !== request) return;
        try {
          const started = delegateConflicts(repo, name, state.files, agent);
          if (started) {
            const detail = started === 'new'
              ? agent.name + ' (' + (delegate.profile()?.label ?? '') + ')'
              : agent.name + ' (sessione già aperta, con il suo modello)';
            localStorage.setItem(delegationKey, JSON.stringify({ id: agent.id, name: agent.name, detail }));
            showAgentNotice(detail);
            if (lastState) renderBanner(lastState);
            startWatching();
          }
        } catch (reason) {
          error.textContent = String(reason instanceof Error ? reason.message : reason);
        }
      },
    });
    delegate.element.hidden = !count;
    header.append(titles, delegate.element, abort, finish);
    view.append(header);
    const notice = element('div');
    notice.className = 'agent-notice';
    notice.hidden = true;
    view.append(notice);
    function showAgentNotice(agent: string) {
      notice.hidden = false;
      const reload = refreshButton('Ricarica i file', () => void guard(() => conflicts(shownFile ?? state.files[0])));
      const text = element('span', agent + ' lavora ai conflitti nel pannello in basso. L’app ricarica da sola i file quando li modifica; poi rivedi le modifiche e segnale come risolte.');
      const dismiss = button('', () => {
        localStorage.removeItem(delegationKey);
        stopFileTimer();
        notice.hidden = true;
        if (lastState) renderBanner(lastState);
      });
      dismiss.className = 'icon-button';
      dismiss.append(icon('close'));
      dismiss.setAttribute('aria-label', 'Nascondi avviso');
      notice.replaceChildren(icon('sparkles'), text, reload, dismiss);
    }
    const working = delegation();
    if (working && count) showAgentNotice(working.detail);
    if (!count) localStorage.removeItem(delegationKey);
    body.append(view);
    if (!count) {
      const done = element('div');
      done.className = 'conflict-done';
      done.append(icon('commit'), element('strong', 'Nessun conflitto rimasto'), element('span', 'Premi «Completa ' + name + '» per terminare.'));
      view.append(done);
      return;
    }

    let shownFile: string | undefined;
    let shownResult: string | null = null;
    let handle: { hasChanges: () => boolean } | undefined;
    let checking = false;
    let fileTimer: number | undefined;
    const viewIsActive = () => !signal.aborted && revision === request;

    /** Reloads the shown file when something else (an agent) rewrote it on disk. */
    async function checkFiles() {
      if (checking || !viewIsActive() || !shownFile) return;
      const file = shownFile;
      checking = true;
      try {
        const latest = await invoke<Versions>('read_conflict', { path: repo, file });
        if (!viewIsActive() || file !== shownFile || latest.result === shownResult) return;
        const record = delegation();
        if (record && !record.changed) {
          localStorage.setItem(delegationKey, JSON.stringify({ ...record, changed: true }));
          if (lastState) renderBanner(lastState);
        }
        if (handle?.hasChanges()) {
          showChangedNotice();
          return;
        }
        await guard(() => conflicts(file));
      } catch {
        // The file may have just been resolved or removed: the status refresh handles it.
      } finally {
        checking = false;
      }
    }
    function showChangedNotice() {
      notice.hidden = false;
      const reload = button('Ricarica e scarta le mie scelte', () => void guard(() => conflicts(shownFile)), true);
      notice.replaceChildren(icon('sparkles'), element('span', 'Il file è stato modificato su disco, probabilmente dall’agente. Ricaricalo per vedere le sue modifiche.'), reload);
    }
    function startWatching() {
      if (fileTimer !== undefined || !viewIsActive()) return;
      fileTimer = window.setInterval(() => {
        if (!delegation()) { stopFileTimer(); return; }
        void checkFiles();
      }, 3000);
    }
    function stopFileTimer() {
      window.clearInterval(fileTimer);
      fileTimer = undefined;
    }
    const onCheck = () => void checkFiles();
    document.addEventListener('conflict-files-check', onCheck);
    stopConflictWatching = () => {
      stopFileTimer();
      document.removeEventListener('conflict-files-check', onCheck);
    };
    if (delegation()) startWatching();

    const layout = element('div');
    layout.className = 'conflict-body';
    const list = element('nav');
    list.className = 'conflict-files';
    list.setAttribute('aria-label', 'File in conflitto');
    const editor = element('div');
    editor.className = 'conflict-editor';
    layout.append(list, editor);
    view.append(layout);

    async function edit(file: string) {
      for (const item of list.querySelectorAll<HTMLElement>('button')) item.setAttribute('aria-current', String(item.dataset.file === file));
      const versions = await invoke<Versions>('read_conflict', { path: repo, file });
      if (!viewIsActive()) return;
      shownFile = file;
      shownResult = versions.result;
      handle = renderConflictFile(editor, {
        file,
        versions,
        labels: labels as [string, string],
        resolve: result => guard(async () => {
          if (!viewIsActive()) return;
          await logGit(repo, (result === null ? 'git rm -- ' : 'git add -- ') + JSON.stringify(file), 'resolve_conflict',
            { path: repo, file, expected: versions.result, result });
          if (!viewIsActive()) return;
          const remaining = state.files.filter(other => other !== file);
          refreshHistory();
          await conflicts(remaining[0]);
        }),
      });
    }

    for (const file of state.files) {
      const item = button('', () => void guard(() => edit(file)));
      item.dataset.file = file;
      const slash = file.lastIndexOf('/');
      const mark = element('span', '!');
      mark.className = 'conflict-mark';
      const text = element('span');
      text.className = 'conflict-file-name';
      text.append(element('span', file.slice(slash + 1)), element('small', slash > 0 ? file.slice(0, slash) : ''));
      item.title = file;
      item.append(mark, text);
      list.append(item);
    }
    const first = preferred && state.files.includes(preferred) ? preferred : state.files[0];
    if (first) await edit(first);
  }

  let checking = false;
  async function refreshExternalStatus() {
    if (signal.aborted || running || checking || document.hidden) return;
    checking = true;
    const wasPending = !pending.hidden;
    const checkedRevision = revision;
    try {
      const result = await invoke<State>('read_merge_state', { path: repo });
      if (current !== generation || running || revision !== checkedRevision) return;
      publishStatus(result);
      if (!wasPending || result.status !== 'idle') return;
      const view = localStorage.getItem(viewKey);
      refreshHistory();
      if (view === 'attention' || view === 'conflicts') showView();
      if (view === 'comparison') await guard(comparison);
    } catch {
      // Keep the previous status if a transient error prevents the check.
    } finally {
      checking = false;
    }
  }
  const refreshOnFocus = () => void refreshExternalStatus();
  const timer = window.setInterval(refreshOnFocus, 2500);
  window.addEventListener('focus', refreshOnFocus, { signal });
  document.addEventListener('visibilitychange', refreshOnFocus, { signal });
  const openConflicts = (event: Event) => { void guard(() => conflicts((event as CustomEvent<string | undefined>).detail)); };
  document.addEventListener('resolve-conflicts', openConflicts, { signal });
  stopWatching = () => {
    lifecycle.abort();
    stopConflictWatching();
    window.clearInterval(timer);
  };

  refreshCurrent = () => void guard(async () => {
    const state = await updateStatus();
    if (current !== generation) return;
    const saved = localStorage.getItem(viewKey);
    // An open conflict editor is left alone, with whatever is being typed in it.
    if (state.status !== 'idle') { if (body.hidden || saved !== 'conflicts') await conflicts(); }
    else if (saved === 'comparison') await comparison();
    else showView();
  });

  graph.hidden = true;
  void guard(async () => {
    const state = await updateStatus();
    if (current !== generation) return;
    const saved = localStorage.getItem(viewKey);
    if (state.status !== 'idle') await conflicts();
    else if (saved === 'comparison') await comparison();
    else showView();
  });
}
