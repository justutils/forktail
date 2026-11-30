import { icon } from './icons';
import { renderLanes } from './graph-lanes';
import { invoke } from '@tauri-apps/api/core';
import { logGit } from './output';
import { tagPanel } from './tags';
import { squashPanel } from './commit-tools';
import { showCommitRuns } from './collaboration';

type Line = { lanes: string; sha: string | null; refs: string; subject: string };
type Page = { lines: Line[]; branch: string; dirty: boolean; next: number | null };
type Selection = { sha: string; file?: string; parent?: number };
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
  let lastLanes: string | undefined;
  let laneWidth = 26;

  const heading = document.createElement('h2');
  heading.className = 'history-heading';
  heading.textContent = 'Cronologia';
  const summary = document.createElement('p');
  summary.className = 'history-status';
  summary.textContent = 'Caricamento del grafo…';
  const layout = document.createElement('div');
  layout.className = 'history-layout';
  const graph = document.createElement('div');
  graph.className = 'graph';
  const detail = document.createElement('section');
  detail.className = 'commit-detail';
  detail.hidden = true;
  layout.append(graph, detail);
  container.append(heading, summary, layout);

  function choose(selection: Selection | null) {
    selected = selection;
    if (selection) localStorage.setItem(key, JSON.stringify(selection));
    else localStorage.removeItem(key);
    for (const button of graph.querySelectorAll<HTMLButtonElement>('[data-sha]')) {
      button.setAttribute('aria-pressed', String(button.dataset.sha === selection?.sha));
    }
  }

  async function selectCommit(selection: Selection, subject?: string) {
    const request = ++detailGeneration;
    choose(selection);
    detail.hidden = false;
    const close = document.createElement('button');
    close.append(icon('close'));
    close.className = 'close-detail';
    close.setAttribute('aria-label', 'Chiudi dettaglio');
    close.onclick = () => {
      detailGeneration++;
      choose(null);
      detail.hidden = true;
      graph.querySelector<HTMLButtonElement>('[data-sha="' + selection.sha + '"]')?.focus();
    };
    const title = document.createElement('h2');
    title.textContent = subject ?? graph.querySelector<HTMLElement>('[data-sha="' + selection.sha + '"] .commit-subject')?.textContent ?? 'Dettaglio commit';
    const hash = document.createElement('code');
    hash.className = 'commit-hash';
    hash.textContent = selection.sha.slice(0, 12);
    const files = document.createElement('div');
    files.className = 'files';
    const diff = document.createElement('pre');
    const message = document.createElement('p');
    message.setAttribute('role', 'alert');
    const actions = document.createElement('div');
    actions.className = 'actions';
    const pipelines = document.createElement('button');
    pipelines.append(icon('delivery'), 'Pipeline del commit');
    pipelines.onclick = () => {
      document.dispatchEvent(new Event('show-commit-pipelines'));
      showCommitRuns(selection.sha);
    };
    actions.append(pipelines);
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
        const base = selection.parent ? ' usando il genitore ' + selection.parent : '';
        if (!window.confirm(operation.verb + ' commit ' + short + ' sul branch ' + targetBranch + base + '?')) return;
        for (const control of buttons) control.disabled = true;
        message.textContent = '';
        try {
          const outcome = await logGit<{ status: string }>(repo, 'git ' + operation.command + ' ' + short + ' → ' + targetBranch,
            operation.action, { path: repo, sha, target: targetBranch, mainline: selection.parent });
          if (current === generation) onCommitOperation(outcome.status !== 'idle');
        } catch (error) {
          message.textContent = String(error);
        } finally {
          for (const control of buttons) control.disabled = false;
        }
      };
      button.disabled = true;
      return button;
    });
    actions.append(...buttons);
    const basePicker = document.createElement('div');
    detail.replaceChildren(close, title, hash, actions, basePicker, tagPanel(repo, selection.sha, () => onCommitOperation(false)), squashPanel(repo, selection.sha, () => onCommitOperation(false)), files, diff, message);

    async function selectFile(file: string) {
      choose({ ...selection, file });
      diff.textContent = 'Caricamento del diff…';
      try {
        const patch = await invoke<string>('read_patch', { path: repo, sha: selection.sha, file, parent: selection.parent });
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
      const parents = await invoke<string[]>('read_commit_parents', { path: repo, sha: selection.sha });
      if (current !== generation || request !== detailGeneration) return;
      if (parents.length > 1) {
        const label = document.createElement('label');
        label.textContent = 'Genitore di riferimento ';
        const picker = document.createElement('select');
        picker.append(new Option('Scegli il genitore', ''));
        for (const [index, sha] of parents.entries()) {
          picker.append(new Option('Genitore ' + (index + 1) + ' · ' + sha.slice(0, 12), String(index + 1)));
        }
        picker.value = selection.parent ? String(selection.parent) : '';
        picker.onchange = () => void selectCommit({ sha: selection.sha, parent: Number(picker.value) || undefined });
        label.append(picker);
        basePicker.append(label);
      }
      for (const button of buttons) button.disabled = parents.length > 1 && !selection.parent;
      const names = await invoke<string[]>('read_commit_files', { path: repo, sha: selection.sha, parent: selection.parent });
      if (current !== generation || request !== detailGeneration) return;
      if (!names.length) files.textContent = 'Nessun file modificato.';
      for (const file of names) {
        const button = document.createElement('button');
        button.textContent = file;
        button.onclick = () => void selectFile(file);
        files.append(button);
      }
      if (selection.file && names.includes(selection.file)) void selectFile(selection.file);
      else if (selection.file) choose({ sha: selection.sha, parent: selection.parent });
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
      laneWidth = Math.max(laneWidth, ...page.lines.map(line => line.lanes.trimEnd().length * 10 + 13));
      graph.style.setProperty('--lane-width', laneWidth + 'px');
      for (const [index, line] of page.lines.entries()) {
        const previous = index ? page.lines[index - 1].lanes : lastLanes;
        const next = page.lines[index + 1]?.lanes ?? (page.next === null ? '' : undefined);
        const row = document.createElement('div');
        row.className = line.sha ? 'graph-row' : 'graph-row graph-transition';
        const gutter = document.createElement('span');
        gutter.className = 'graph-gutter';
        gutter.append(renderLanes(line.lanes, laneWidth, previous, next));
        row.append(gutter);
        if (line.sha) {
          const sha = line.sha;
          const button = document.createElement('button');
          button.dataset.sha = sha;
          button.setAttribute('aria-pressed', String(selected?.sha === sha));
          const subject = document.createElement('span');
          subject.className = 'commit-subject';
          subject.textContent = line.subject;
          const hash = document.createElement('code');
          hash.className = 'commit-hash';
          hash.textContent = sha.slice(0, 8);
          button.append(subject);
          if (line.refs) {
            const refs = document.createElement('span');
            refs.className = 'commit-refs';
            refs.textContent = line.refs;
            button.append(refs);
          }
          button.append(hash);
          button.onclick = () => void selectCommit({ sha }, line.subject);
          row.append(button);
        }
        graph.append(row);
      }
      lastLanes = page.lines[page.lines.length - 1]?.lanes ?? lastLanes;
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
