import { invoke } from '@tauri-apps/api/core';
import { icon, type Icon } from './icons';
import { logGit } from './output';
import type { SheetFile } from './sync-sheet';
import {
  combine, combineTarget, initialState, messageOf, move, moveTo, separate, setMessage, summarize, toSteps, toggleRemoved,
  type EditCommit, type EditState,
} from './history-edit-model';

type Preview = { branch: string; name: string; head: string; base: EditCommit; commits: EditCommit[]; dirty: boolean };
type State = { operation: string | null; status: string };

const dateFormat = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const fullDate = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function iconButton(glyph: Icon, label: string, action: () => void) {
  const button = element('button', 'icon-button');
  button.type = 'button';
  button.append(icon(glyph));
  button.title = label;
  button.setAttribute('aria-label', label);
  button.onclick = event => { event.stopPropagation(); action(); };
  return button;
}

function plural(count: number, one: string, many: string) {
  return count + ' ' + (count === 1 ? one : many);
}

/**
 * Opens the history editor from `first` to HEAD. `done(conflict)` runs after
 * the rewrite: `conflict` is true when the rebase paused on a conflict.
 */
export async function openHistoryEditor(repo: string, first: string, done: (conflict: boolean) => void) {
  const preview = await invoke<Preview>('preview_history_edit', { path: repo, first });
  const commits = preview.commits;
  const bySha = new Map(commits.map(commit => [commit.sha, commit]));
  let state: EditState = initialState(commits);
  const past: EditState[] = [];
  const future: EditState[] = [];
  let selected = commits[0]?.sha ?? '';
  let busy = false;

  const dialog = element('dialog', 'history-editor');
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });

  const header = element('header', 'editor-header');
  const heading = element('div');
  const branch = element('span', 'editor-branch');
  branch.append(icon('branch'), preview.name);
  heading.append(element('h2', '', 'Modifica cronologia'), branch);
  const undo = iconButton('undo', 'Annulla ultima modifica', () => restore(past, future));
  const redo = iconButton('redo', 'Ripeti', () => restore(future, past));
  header.append(heading, undo, redo);

  const list = element('div', 'editor-list');
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'Commit da modificare, dal più recente');
  const side = element('aside', 'editor-side');
  const body = element('div', 'editor-body');
  body.append(list, side);

  const footer = element('footer', 'editor-footer');
  const summary = element('div', 'editor-summary');
  const cancel = element('button', '', 'Annulla');
  cancel.type = 'button';
  cancel.onclick = () => dialog.close();
  const apply = element('button', 'primary', 'Applica');
  apply.type = 'button';
  footer.append(summary, cancel, apply);
  dialog.append(header, body, footer);
  document.body.append(dialog);

  function update(next: EditState) {
    if (next === state) return;
    past.push(state);
    future.length = 0;
    state = next;
    render();
  }
  function restore(from: EditState[], to: EditState[]) {
    const previous = from.pop();
    if (!previous) return;
    to.push(state);
    state = previous;
    if (!state.some(item => item.sha === selected)) selected = state[0]?.sha ?? '';
    render();
  }

  function row(index: number) {
    const item = state[index];
    const commit = bySha.get(item.sha)!;
    const node = element('div', 'editor-row');
    node.setAttribute('role', 'option');
    node.setAttribute('aria-selected', String(item.sha === selected));
    node.classList.toggle('removed', item.removed);
    node.dataset.index = String(index);
    const grip = element('span', 'editor-grip');
    grip.append(icon('grip'));
    grip.title = 'Trascina per spostare';
    const lane = element('span', 'editor-lane');
    const text = element('div', 'editor-text');
    const subject = element('span', 'editor-subject', messageOf(item, commits).split('\n')[0]);
    const meta = element('span', 'editor-meta');
    meta.append(element('code', '', commit.sha.slice(0, 8)), element('span', '', commit.author), element('span', '', dateFormat.format(new Date(commit.date * 1000))));
    text.append(subject, meta);
    const badges = element('span', 'editor-badges');
    if (item.removed) badges.append(element('span', 'editor-tag', 'Rimosso'));
    else {
      if (item.edited) badges.append(element('span', 'editor-mark', '✎'));
      if (item.combined.length) badges.append(element('span', 'editor-count', String(item.combined.length + 1)));
    }
    const actions = element('span', 'editor-actions');
    const up = iconButton('up', 'Sposta sopra', () => { update(move(state, index, -1)); });
    up.disabled = index === 0;
    const down = iconButton('down', 'Sposta sotto', () => { update(move(state, index, 1)); });
    down.disabled = index === state.length - 1;
    const merge = iconButton('combine', 'Combina con il commit sotto', () => {
      const target = combineTarget(state, index);
      selected = state[target].sha;
      update(combine(state, index, commits));
    });
    merge.disabled = combineTarget(state, index) < 0;
    const toggle = iconButton(item.removed ? 'restore' : 'remove', item.removed ? 'Ripristina' : 'Rimuovi', () => update(toggleRemoved(state, index)));
    actions.append(up, down, merge, toggle);
    node.append(grip, lane, text, badges, actions);
    node.onclick = () => { selected = item.sha; render(); };
    grip.onpointerdown = event => startDrag(event, index);
    return node;
  }

  function renderList() {
    list.replaceChildren(...state.map((_, index) => row(index)));
    const base = element('div', 'editor-row editor-base');
    const text = element('div', 'editor-text');
    text.append(element('span', 'editor-subject', preview.base.subject));
    const meta = element('span', 'editor-meta');
    const lock = element('span', 'editor-locked');
    lock.append(icon('lock'), 'Base · tutto ciò che sta sotto resta com’è');
    meta.append(element('code', '', preview.base.sha.slice(0, 8)), lock);
    text.append(meta);
    base.append(element('span', 'editor-grip'), element('span', 'editor-lane'), text);
    list.append(base);
  }

  let filesRequest = 0;
  function renderSide() {
    const index = state.findIndex(item => item.sha === selected);
    const item = state[index];
    if (!item) { side.replaceChildren(element('p', 'empty-state', 'Seleziona un commit.')); return; }
    const commit = bySha.get(item.sha)!;
    const message = element('textarea', 'editor-message');
    message.value = messageOf(item, commits);
    message.disabled = item.removed;
    message.setAttribute('aria-label', 'Messaggio del commit');
    let snapshot: EditState | null = null;
    message.onfocus = () => { snapshot = state; };
    message.oninput = () => {
      const next = setMessage(state, index, message.value, commits);
      if (snapshot) { past.push(snapshot); future.length = 0; snapshot = null; }
      state = next;
      renderList();
      renderSummary();
    };
    const author = element('p', 'editor-author', commit.author + ' · ' + fullDate.format(new Date(commit.date * 1000)));
    side.replaceChildren(element('h3', 'section-title', 'Messaggio'), message, author);
    const shas = [item.sha, ...item.combined];
    if (item.combined.length) {
      const title = element('h3', 'section-title', 'Commit combinati');
      title.append(element('span', '', String(shas.length)));
      const combined = element('div', 'editor-combined');
      for (const sha of [...shas].reverse()) {
        const entry = element('div');
        entry.append(element('code', '', sha.slice(0, 8)), element('span', '', bySha.get(sha)!.subject));
        combined.append(entry);
      }
      const split = element('button', '', 'Separa');
      split.type = 'button';
      split.onclick = () => update(separate(state, index));
      side.append(title, combined, split);
    }
    const filesTitle = element('h3', 'section-title', 'File modificati');
    const files = element('div', 'editor-files');
    files.append(element('p', 'editor-loading', 'Caricamento…'));
    side.append(filesTitle, files);
    const request = ++filesRequest;
    void Promise.all(shas.map(sha => invoke<SheetFile[]>('read_commit_changes', { path: repo, sha }))).then(groups => {
      if (request !== filesRequest) return;
      const merged = new Map<string, SheetFile>();
      for (const file of groups.flat()) {
        const known = merged.get(file.path);
        merged.set(file.path, known ? {
          ...known,
          additions: known.additions == null || file.additions == null ? null : known.additions + file.additions,
          deletions: known.deletions == null || file.deletions == null ? null : known.deletions + file.deletions,
        } : file);
      }
      filesTitle.append(element('span', '', String(merged.size)));
      files.replaceChildren(...[...merged.values()].map(file => {
        const entry = element('div', 'editor-file');
        const mark = element('span', 'file-status', file.status === 'added' ? 'A' : file.status === 'deleted' ? 'D' : 'M');
        mark.dataset.kind = file.status === 'added' ? 'staged' : file.status === 'deleted' ? 'deleted' : 'unstaged';
        const slash = file.path.lastIndexOf('/');
        const name = element('span', 'editor-file-name');
        name.append(element('span', '', file.path.slice(slash + 1)), element('small', '', slash > 0 ? file.path.slice(0, slash) : ''));
        name.title = file.path;
        const numbers = element('span', 'sheet-numbers');
        if (file.additions) numbers.append(element('span', 'added', '+' + file.additions));
        if (file.deletions) numbers.append(element('span', 'removed', '−' + file.deletions));
        entry.append(mark, name, numbers);
        return entry;
      }));
      if (!merged.size) files.replaceChildren(element('p', 'editor-loading', 'Nessun file modificato.'));
    }).catch(error => { if (request === filesRequest) files.replaceChildren(element('p', 'editor-loading', String(error))); });
  }

  function renderSummary() {
    const info = summarize(state, commits);
    const parts = [`${info.before} → ${plural(info.after, 'commit', 'commit')}`];
    if (info.edited) parts.push(plural(info.edited, 'messaggio modificato', 'messaggi modificati'));
    if (info.combined) parts.push(plural(info.combined, 'combinato', 'combinati'));
    if (info.removed) parts.push(plural(info.removed, 'rimosso', 'rimossi'));
    if (info.moved) parts.push(plural(info.moved, 'spostato', 'spostati'));
    const line = element('strong', '', info.changed ? parts.join(' · ') : 'Nessuna modifica');
    const note = element('small', '', preview.dirty
      ? 'Ci sono modifiche locali non salvate: salvale o mettile da parte prima di applicare.'
      : 'La versione originale resta disponibile in Recupero della cronologia.');
    note.classList.toggle('warning', preview.dirty);
    summary.replaceChildren(line, note);
    apply.disabled = busy || !info.changed || preview.dirty;
    undo.disabled = busy || !past.length;
    redo.disabled = busy || !future.length;
  }

  function render() {
    renderList();
    renderSide();
    renderSummary();
  }

  function startDrag(event: PointerEvent, from: number) {
    if (busy || event.button !== 0) return;
    event.preventDefault();
    const rows = [...list.querySelectorAll<HTMLElement>('.editor-row:not(.editor-base)')];
    const dragged = rows[from];
    const height = rows.length > 1 ? rows[1].getBoundingClientRect().top - rows[0].getBoundingClientRect().top : dragged.getBoundingClientRect().height;
    const top = rows[0].getBoundingClientRect().top;
    let to = from;
    dragged.classList.add('dragging');
    try { list.setPointerCapture(event.pointerId); } catch { /* synthetic or already released pointer */ }
    const moveRow = (next: PointerEvent) => {
      to = Math.max(0, Math.min(rows.length - 1, Math.floor((next.clientY - top) / height)));
      rows.forEach((row, index) => {
        let shift = 0;
        if (index !== from) {
          if (from < to && index > from && index <= to) shift = -height;
          if (from > to && index < from && index >= to) shift = height;
        }
        row.style.transform = index === from ? `translateY(${(to - from) * height}px)` : shift ? `translateY(${shift}px)` : '';
      });
    };
    const stop = () => {
      list.removeEventListener('pointermove', moveRow);
      if (list.hasPointerCapture(event.pointerId)) list.releasePointerCapture(event.pointerId);
      if (to !== from) update(moveTo(state, from, to));
      else renderList();
    };
    list.addEventListener('pointermove', moveRow);
    list.addEventListener('pointerup', stop, { once: true });
    list.addEventListener('pointercancel', stop, { once: true });
  }

  apply.onclick = async () => {
    if (apply.disabled) return;
    busy = true;
    cancel.disabled = true;
    renderSummary();
    apply.textContent = 'Applicazione…';
    try {
      const result = await logGit<State>(repo, 'Modifica cronologia · ' + preview.name, 'apply_history_edit', {
        path: repo,
        plan: { branch: preview.branch, head: preview.head, base: preview.base.sha, steps: toSteps(state) },
      });
      busy = false;
      dialog.close();
      done(result.status !== 'idle');
    } catch (error) {
      busy = false;
      cancel.disabled = false;
      apply.textContent = 'Applica';
      renderSummary();
      const message = element('small', 'warning', String(error));
      summary.append(message);
    }
  };

  dialog.addEventListener('keydown', event => {
    if (busy || (event.target as HTMLElement).tagName === 'TEXTAREA') return;
    const mod = event.ctrlKey || event.metaKey;
    if (mod && event.key.toLowerCase() === 'z') { event.preventDefault(); restore(event.shiftKey ? future : past, event.shiftKey ? past : future); }
    if (mod && event.key.toLowerCase() === 'y') { event.preventDefault(); restore(future, past); }
    const index = state.findIndex(item => item.sha === selected);
    if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      update(move(state, index, event.key === 'ArrowUp' ? -1 : 1));
    } else if (!event.altKey && !mod && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      const next = state[index + (event.key === 'ArrowUp' ? -1 : 1)];
      if (next) { event.preventDefault(); selected = next.sha; render(); }
    }
  });

  render();
  dialog.showModal();
}
