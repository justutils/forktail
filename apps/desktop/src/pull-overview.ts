import { invoke } from '@tauri-apps/api/core';
import { icon } from './icons';

import type { Overview, MergePreview } from './pull-model';
import { requirements } from './pull-model';
import { askText, showContextMenu } from './context-menu';
const stateNames = { open: 'Aperta', draft: 'Bozza', merged: 'Unita', closed: 'Chiusa' } as const;
const reviewerStates = { APPROVED: 'ha approvato', CHANGES_REQUESTED: 'ha chiesto modifiche', PENDING: 'in attesa' } as const;

function node<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = '') {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  if (className) element.className = className;
  return element;
}

type Context = { path: string; remote: string; pull: string; sha: string; provider: 'git_hub' | 'bitbucket' | 'demo'; target?: string };

function relative(date: string) {
  const time = Date.parse(date);
  if (Number.isNaN(time)) return '';
  return new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(time));
}

/** Header, description, merge status and people/labels of a pull request, like the top of GitHub's page. */
export type ReviewActions = {
  approve: () => Promise<void>;
  requestChanges: (reason: string) => Promise<void>;
  merge: () => void;
  mergeRequested: () => boolean;
  onOutcome: (listener: (message: string, failed: boolean) => void) => void;
};

export function pullOverview(context: Context, actions?: () => ReviewActions): HTMLElement {
  const host = node('section', '', 'pull-overview');
  if (context.provider === 'demo') { host.hidden = true; return host; }
  const args = { path: context.path, remote: context.remote, pull: context.pull };
  let revision = 0;
  host.append(node('p', 'Caricamento della pull request…', 'ci-message'));

  async function load() {
    const request = ++revision;
    try {
      const [overview, preview] = await Promise.all([
        invoke<Overview>('collaboration_pull_overview', args),
        invoke<MergePreview>('collaboration_merge_preview', { ...args, sha: context.sha, target: context.target || null })
          .catch(error => ({ blockers: [], warning: 'Requisiti di merge non verificabili: ' + String(error), checks: [] }) as MergePreview),
      ]);
      if (request !== revision || !host.isConnected) return;
      host.replaceChildren(header(overview), description(overview), ...(overview.state === 'open' || overview.state === 'draft' ? [mergeCard(overview, preview)] : []), people(overview));
    } catch (error) {
      if (request === revision) host.replaceChildren(node('p', String(error), 'ci-message'));
    }
  }

  function header(overview: Overview) {
    const line = node('div', '', 'pull-head');
    const state = node('span', stateNames[overview.state], 'pull-state');
    state.dataset.state = overview.state;
    const text = node('span', '', 'pull-head-text');
    const verb = overview.state === 'merged' ? 'ha unito' : overview.state === 'closed' ? 'voleva unire' : 'vuole unire';
    const commits = overview.commits === null ? '' : overview.commits === 1 ? ' 1 commit' : ` ${overview.commits} commit`;
    text.append(node('strong', overview.author || 'Qualcuno'), ` ${verb}${commits} in `, node('code', overview.target), ' da ', node('code', overview.source));
    const when = relative(overview.created_at);
    if (when) text.append(node('span', ' · ' + when, 'pull-meta'));
    line.append(state, text);
    if (overview.additions !== null || overview.deletions !== null) {
      const lines = node('span', '', 'pull-lines');
      lines.append(node('span', '+' + (overview.additions ?? 0), 'added'), ' ', node('span', '−' + (overview.deletions ?? 0), 'removed'));
      line.append(lines);
    }
    return line;
  }

  function description(overview: Overview) {
    const box = node('div', '', 'pull-description');
    const text = overview.description.trim();
    if (!text) { box.classList.add('empty'); box.textContent = 'Nessuna descrizione.'; return box; }
    const body = node('div', text, 'pull-description-body');
    box.append(body);
    if (text.split('\n').length > 8 || text.length > 700) {
      body.classList.add('clamped');
      const toggle = node('button', 'Mostra tutto', 'link-button');
      toggle.type = 'button';
      toggle.onclick = () => { const open = body.classList.toggle('clamped'); toggle.textContent = open ? 'Mostra tutto' : 'Riduci'; };
      box.append(toggle);
    }
    return box;
  }

  function mergeCard(overview: Overview, preview: MergePreview) {
    const { blocked, items } = requirements(overview, preview);
    const card = node('div', '', 'pull-merge');
    const pending = !blocked && items.some(item => item.kind === 'warn');
    card.dataset.state = blocked ? 'blocked' : pending ? 'pending' : 'ready';
    const title = blocked ? 'Merge bloccato' : pending ? 'Verifica in corso' : 'Pronta al merge';
    card.append(node('strong', title, 'pull-merge-title'));
    for (const item of items) {
      const row = node('div', '', 'pull-requirement');
      row.dataset.kind = item.kind;
      const mark = node('span', item.kind === 'warn' ? '!' : '', 'pull-requirement-mark');
      if (item.kind === 'ok') mark.append(icon('check'));
      if (item.kind === 'bad') mark.append(icon('close'));
      const copy = node('span', '', 'pull-requirement-copy');
      copy.append(node('strong', item.title));
      if (item.detail) copy.append(node('span', item.detail));
      row.append(mark, copy);
      card.append(row);
    }
    if (!items.length) card.append(node('p', 'Nessun requisito da verificare.', 'pull-meta'));
    card.append(cardActions(blocked, items.find(item => item.kind === 'bad')?.title));
    return card;
  }

  /** Approve, request changes and merge without leaving the page's top. */
  function cardActions(blocked: boolean, reason?: string) {
    const bar = node('div', '', 'pull-merge-actions');
    const review = actions?.();
    if (!review) return bar;
    const message = node('span', '', 'pull-merge-message');
    message.setAttribute('role', 'status');
    const approve = node('button', 'Approva');
    approve.type = 'button';
    const more = node('button', '', 'icon-button');
    more.type = 'button';
    more.append(icon('more'));
    more.setAttribute('aria-label', 'Altre azioni di revisione');
    more.title = 'Altre azioni di revisione';
    const merge = node('button', 'Merge…', 'primary');
    merge.type = 'button';
    merge.disabled = blocked || review.mergeRequested();
    merge.title = blocked ? 'Merge non disponibile: ' + (reason ?? 'requisiti non soddisfatti') : 'Unisci la pull request';
    const sync = (busy: boolean) => { approve.disabled = busy; more.disabled = busy; if (!blocked) merge.disabled = busy || review.mergeRequested(); };
    const run = async (work: Promise<void>) => { sync(true); message.className = 'pull-merge-message'; message.textContent = ''; try { await work; } finally { sync(false); } };
    approve.onclick = () => void run(review.approve());
    more.onclick = () => {
      const box = more.getBoundingClientRect();
      showContextMenu(box.left, box.bottom + 4, [{
        label: 'Richiedi modifiche…', icon: 'edit',
        action: () => void (async () => {
          const reason = await askText('Richiedi modifiche', 'Motivo', { placeholder: 'Spiega cosa va cambiato', confirm: 'Richiedi modifiche' });
          if (reason?.trim()) await run(review.requestChanges(reason.trim()));
        })(),
      }]);
    };
    merge.onclick = () => review.merge();
    review.onOutcome((text, failed) => {
      if (!host.isConnected) return;
      message.textContent = text;
      message.className = 'pull-merge-message' + (failed ? ' failed' : '');
    });
    bar.append(message, approve, more, merge);
    return bar;
  }

  function people(overview: Overview) {
    const grid = node('div', '', 'pull-people');
    const cell = (label: string, content: Node | string) => {
      const box = node('div');
      box.append(node('span', label, 'pull-people-label'), typeof content === 'string' ? node('span', content, 'pull-people-value') : content);
      grid.append(box);
    };
    const reviewers = node('span', '', 'pull-people-value');
    reviewers.append(...overview.reviewers.flatMap((person, index) => {
      const entry = node('span', person.name, 'pull-person');
      entry.dataset.state = person.state;
      entry.title = person.name + ' · ' + reviewerStates[person.state];
      return index ? [', ', entry] : [entry];
    }));
    cell('Revisori', overview.reviewers.length ? reviewers : 'Nessuno');
    cell('Assegnatari', overview.assignees.length ? overview.assignees.join(', ') : 'Nessuno');
    const labels = node('span', '', 'pull-people-value pull-labels');
    for (const label of overview.labels) {
      const chip = node('span', label.name, 'pull-label');
      if (/^[0-9a-f]{6}$/i.test(label.color)) chip.style.setProperty('--c', '#' + label.color);
      labels.append(chip);
    }
    cell('Etichette', overview.labels.length ? labels : 'Nessuna');
    if (overview.milestone) cell('Milestone', overview.milestone);
    return grid;
  }

  // Reviews, comments and merges made from the page change the requirements: look again.
  const onChange = (event: Event) => {
    if (!host.isConnected) { document.removeEventListener('pull-review-changed', onChange); return; }
    const detail = (event as CustomEvent<{ path: string; pull: string }>).detail;
    if (detail?.path === context.path && detail.pull === context.pull) void load();
  };
  document.addEventListener('pull-review-changed', onChange);
  void load();
  return host;
}
