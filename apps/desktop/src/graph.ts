import { invoke } from '@tauri-apps/api/core';
import { logGit } from './output';

type Line = { lanes: string; sha: string | null; refs: string; subject: string };
type Page = { lines: Line[]; branch: string; dirty: boolean; next: number | null };
type Selection = { sha: string; file?: string };
let generation = 0;

export function showHistory(container: HTMLElement, path: string | undefined, setBranch: (branch: string) => void, onCommitOperation: (conflict: boolean) => void) {
  const current = ++generation;
  container.replaceChildren();
  if (!path) return;
  const repo = path;
  const key = 'history:' + path;
  let selected: Selection | null = JSON.parse(localStorage.getItem(key) ?? 'null');
  let detailGeneration = 0;
  let targetBranch = '';

  const summary = document.createElement('p');
  summary.textContent = 'Caricamento del grafo…';
  const layout = document.createElement('div');
  layout.className = 'history-layout';
  const graph = document.createElement('div');
  graph.className = 'graph';
  const detail = document.createElement('section');
  detail.className = 'commit-detail';
  detail.hidden = true;
  layout.append(graph, detail);
  container.append(summary, layout);

  function choose(selection: Selection | null) {
    selected = selection;
    if (selection) localStorage.setItem(key, JSON.stringify(selection));
    else localStorage.removeItem(key);
    for (const button of graph.querySelectorAll<HTMLButtonElement>('[data-sha]')) {
      button.setAttribute('aria-pressed', String(button.dataset.sha === selection?.sha));
    }
  }

  async function selectCommit(selection: Selection) {
    const request = ++detailGeneration;
    choose(selection);
    detail.hidden = false;
    const close = document.createElement('button');
    close.textContent = 'Chiudi dettaglio';
    close.onclick = () => {
      detailGeneration++;
      choose(null);
      detail.hidden = true;
    };
    const title = document.createElement('h2');
    title.textContent = 'File del commit ' + selection.sha.slice(0, 8);
    const files = document.createElement('div');
    files.className = 'files';
    const diff = document.createElement('pre');
    const message = document.createElement('p');
    message.setAttribute('role', 'alert');
    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.append(close);
    const operations = [
      { title: 'Cherry-pick…', command: 'cherry-pick', action: 'start_cherry_pick', verb: 'Applicare' },
      { title: 'Revert…', command: 'revert', action: 'start_revert', verb: 'Annullare le modifiche del' },
    ];
    const buttons = operations.map(operation => {
      const button = document.createElement('button');
      button.textContent = operation.title;
      button.onclick = async () => {
        const sha = selection.sha;
        const short = sha.slice(0, 12);
        if (!window.confirm(operation.verb + ' commit ' + short + ' sul branch ' + targetBranch + '?')) return;
        for (const control of buttons) control.disabled = true;
        message.textContent = '';
        try {
          const outcome = await logGit<{ status: string }>(repo, 'git ' + operation.command + ' ' + short + ' → ' + targetBranch,
            operation.action, { path: repo, sha, target: targetBranch });
          if (current === generation) onCommitOperation(outcome.status !== 'idle');
        } catch (error) {
          message.textContent = String(error);
        } finally {
          for (const control of buttons) control.disabled = false;
        }
      };
      return button;
    });
    actions.append(...buttons);
    detail.replaceChildren(actions, title, files, diff, message);

    async function selectFile(file: string) {
      choose({ sha: selection.sha, file });
      diff.textContent = 'Caricamento del diff…';
      try {
        const patch = await invoke<string>('read_patch', { path: repo, sha: selection.sha, file });
        if (current === generation && request === detailGeneration && selected?.file === file) {
          diff.replaceChildren(...patch.split('\n').map(line => {
            const row = document.createElement('span');
            row.textContent = line + '\n';
            if (line.startsWith('+')) row.className = 'added';
            if (line.startsWith('-')) row.className = 'removed';
            return row;
          }));
        }
      } catch (error) {
        if (current === generation && request === detailGeneration && selected?.file === file) diff.textContent = String(error);
      }
    }

    try {
      const names = await invoke<string[]>('read_commit_files', { path: repo, sha: selection.sha });
      if (current !== generation || request !== detailGeneration) return;
      if (!names.length) files.textContent = 'Nessun file modificato.';
      for (const file of names) {
        const button = document.createElement('button');
        button.textContent = file;
        button.onclick = () => void selectFile(file);
        files.append(button);
      }
      if (selection.file && names.includes(selection.file)) void selectFile(selection.file);
      else if (selection.file) choose({ sha: selection.sha });
    } catch {
      if (current === generation && request === detailGeneration) close.click();
    }
  }

  async function load(offset: number) {
    try {
      const page = await invoke<Page>('read_graph', { path: repo, offset });
      if (current !== generation) return;
      targetBranch = page.branch;
      setBranch(page.branch);
      summary.textContent = page.dirty ? 'Modifiche in sospeso' : '';
      if (!offset && !page.lines.length) graph.textContent = 'Nessun commit.';
      for (const line of page.lines) {
        const lanes = document.createElement('span');
        lanes.className = 'lanes';
        lanes.textContent = line.lanes;
        const row = document.createElement('div');
        row.className = 'graph-row';
        row.append(lanes);
        if (line.sha) {
          const sha = line.sha;
          const button = document.createElement('button');
          button.dataset.sha = sha;
          button.setAttribute('aria-pressed', String(selected?.sha === sha));
          button.textContent = (line.refs ? line.refs + ' · ' : '') + line.subject;
          button.onclick = () => void selectCommit({ sha });
          row.append(button);
        }
        graph.append(row);
      }
      if (page.next !== null) {
        const next = page.next;
        const more = document.createElement('button');
        more.textContent = 'Carica altri commit';
        more.onclick = () => {
          more.remove();
          void load(next);
        };
        graph.append(more);
      }
      if (!offset && selected) void selectCommit(selected);
    } catch (error) {
      if (current === generation) summary.textContent = String(error);
    }
  }

  void load(0);
}
