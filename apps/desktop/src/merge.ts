import { invoke } from '@tauri-apps/api/core';
import { logGit } from './output';
import { conflictBlocks } from './conflict-blocks';

type Commit = { sha: string; subject: string };
type Preview = { source: string; target: string; base: string; commits: Commit[]; blockers: string[]; warnings: string[]; prediction: string };
type State = { operation: 'merge' | 'cherry_pick' | 'revert' | 'rebase' | null; status: 'idle' | 'conflict' | 'resolved'; files: string[] };
type Versions = { current: string | null; incoming: string | null; result: string | null };
type View = 'comparison' | 'conflicts' | 'attention';
function operationName(operation: State['operation']) {
  if (operation === 'cherry_pick') return 'cherry-pick';
  return operation ?? 'merge';
}

let generation = 0;
let stopWatching = () => {};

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
  const current = ++generation;
  host.replaceChildren();
  if (!path) return;
  const repo = path;
  const history = document.getElementById('history')!;
  history.hidden = false;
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

  async function guard(work: () => Promise<void>) {
    if (running) return;
    running = true;
    error.textContent = '';
    try { await work(); }
    catch (reason) { error.textContent = String(reason); }
    finally { running = false; }
  }

  function showView(view?: View) {
    revision++;
    body.replaceChildren();
    body.hidden = !view;
    history.hidden = !!view;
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
    host.dispatchEvent(new CustomEvent('merge-status', { bubbles: true, detail: { path: repo, pending: !pending.hidden } }));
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
    select.value = localStorage.getItem(sourceKey) ?? '';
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
      const merge = button('Unisci in ' + target, () => void guard(async () => {
        const result = await logGit<State>(repo, 'git merge · ' + branchName(source) + ' → ' + target, 'start_merge', { path: repo, preview });
        refreshHistory();
        if (result.status !== 'idle') await conflicts();
        else showView();
      }), true);
      merge.disabled = !!preview.blockers.length;
      const rebase = button('Ribasa ' + target + ' su ' + branchName(source) + '…', () => void guard(async () => {
        if (!window.confirm('Ribasare ' + target + ' su ' + branchName(source) + '? I commit ribasati avranno nuovi identificatori.')) return;
        const result = await logGit<State>(repo, 'git rebase · ' + target + ' su ' + branchName(source),
          'start_rebase', { path: repo, preview });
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
        ...preview.warnings.map(reason => element('p', reason)), details, merge, rebase);
      if (preview.blockers.length) contents.append(button('Aggiorna confronto', () => void load()));
      contents.append(grid);
      let selection = 0;
      async function showFiles(commit?: Commit) {
        const ticket = ++selection;
        files.replaceChildren();
        diff.replaceChildren();
        const names = commit
          ? await invoke<string[]>('read_commit_files', { path: repo, sha: commit.sha })
          : (await invoke<string>('compare_patch', { path: repo, source })).split('\0').filter(Boolean);
        if (ticket !== selection) return;
        let diffRequest = 0;
        for (const file of names) {
          files.append(button(file, () => {
            const selected = ++diffRequest;
            const result = commit
              ? invoke<string>('read_patch', { path: repo, sha: commit.sha, file })
              : invoke<string>('compare_patch', { path: repo, source, file });
            void result.then(text => { if (ticket === selection && selected === diffRequest) diff.textContent = text; })
              .catch(reason => { if (ticket === selection && selected === diffRequest) diff.textContent = String(reason); });
          }));
        }
      }
      const pick = (commit?: Commit) => void showFiles(commit).catch(reason => { diff.textContent = String(reason); });
      commits.append(button('Tutte le modifiche', () => pick()));
      for (const commit of preview.commits) commits.append(button(commit.subject, () => pick(commit)));
      await showFiles();
    };
    select.onchange = () => void load().catch(reason => { error.textContent = String(reason); });
    await load();
  }

  async function conflicts() {
    const state = await updateStatus();
    if (current !== generation) return;
    if (state.status === 'idle') { showView(); return; }
    showView('conflicts');
    const request = revision;
    const operation = state.operation;
    const name = operationName(operation);
    const heading = element('h2', 'Risolvi il ' + name);
    const files = element('div');
    files.className = 'actions';
    const editor = element('div');
    const abort = button('Annulla ' + name, () => void guard(async () => {
      if (!window.confirm('Annullare il ' + name + ' corrente?')) return;
      await logGit(repo, 'git ' + name + ' --abort', 'abort_merge', { path: repo, operation });
      await updateStatus();
      refreshHistory();
      showView();
    }));
    const finish = button('Continua ' + name, () => void guard(async () => {
      await logGit(repo, operation === 'merge' ? 'Completa merge · git commit --no-edit' : 'git ' + name + ' --continue', 'finish_merge', { path: repo, operation });
      await updateStatus();
      refreshHistory();
      showView();
    }), true);
    finish.disabled = state.status !== 'resolved';
    const actions = element('div');
    actions.className = 'actions';
    actions.append(abort, finish);
    body.append(heading, element('p', state.files.length + ' file in conflitto'), files, editor, actions);
    async function edit(file: string) {
      const versions = await invoke<Versions>('read_conflict', { path: repo, file });
      if (revision !== request) return;
      const grid = element('div');
      grid.className = 'merge-grid';
      const result = element('textarea');
      result.setAttribute('aria-label', 'Risultato modificabile');
      result.value = versions.result ?? '';
      let remove = false;
      const blockActions = element('div');
      function showBlocks() {
        blockActions.replaceChildren();
        for (const [index, block] of conflictBlocks(result.value).entries()) {
          const row = element('div');
          row.className = 'actions';
          const choose = (text: string) => {
            result.value = result.value.slice(0, block.start) + text + result.value.slice(block.end);
            showBlocks();
          };
          row.append(element('span', 'Blocco ' + (index + 1)),
            button('Destinazione', () => choose(block.current)),
            button('Sorgente', () => choose(block.incoming)));
          blockActions.append(row);
        }
      }
      result.oninput = () => {
        remove = false;
        status.textContent = '';
        showBlocks();
      };
      for (const [label, text] of [[operation === 'rebase' ? 'Base del rebase' : 'Destinazione', versions.current], [operation === 'rebase' ? 'Commit in applicazione' : 'Sorgente', versions.incoming]] as const) {
        const side = element('div');
        side.append(element('h3', label), element('pre', text ?? 'File eliminato'), button('Usa ' + label.toLowerCase(), () => {
          remove = text === null;
          result.value = text ?? '';
          status.textContent = remove ? 'Il file verrà eliminato.' : '';
          showBlocks();
        }));
        grid.append(side);
      }
      const status = element('p');
      const right = element('div');
      right.append(element('h3', 'Risultato modificabile'), result, blockActions, status, button('Segna come risolto', () => void guard(async () => {
        await logGit(repo, (remove ? 'git rm -- ' : 'git add -- ') + JSON.stringify(file), 'resolve_conflict', { path: repo, file, expected: versions.result, result: remove ? null : result.value });
        await conflicts();
      }), true));
      grid.append(right);
      editor.replaceChildren(element('h3', file), grid);
      showBlocks();
    }
    for (const file of state.files) files.append(button(file, () => void guard(() => edit(file))));
    if (state.files[0]) await edit(state.files[0]);
  }

  let checking = false;
  async function refreshExternalStatus() {
    if (running || checking || document.hidden) return;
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
  window.addEventListener('focus', refreshOnFocus);
  document.addEventListener('visibilitychange', refreshOnFocus);
  stopWatching = () => {
    window.clearInterval(timer);
    window.removeEventListener('focus', refreshOnFocus);
    document.removeEventListener('visibilitychange', refreshOnFocus);
  };

  graph.hidden = true;
  void guard(async () => {
    const state = await updateStatus();
    if (current !== generation) return;
    const saved = localStorage.getItem(viewKey);
    if (saved === 'attention' && state.status !== 'idle') await attention();
    else if (saved === 'conflicts' && state.status !== 'idle') await conflicts();
    else if (saved === 'comparison') await comparison();
    else showView();
  });
}
