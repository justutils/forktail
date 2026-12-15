import { invoke } from '@tauri-apps/api/core';
import { providerRead } from './provider-read';

type Comment = { author: string; body: string; date: string; state: string };
type Discussion = { comments: Comment[]; more: boolean; next: string | null };
type Outcome = { message: string; merged: boolean };
type MergePreview = {
  source: string;
  target: string;
  can_delete: boolean;
  blockers: string[];
  warning: string | null;
  checks: { name: string; state: string; required: boolean; blocking: boolean }[];
};
type Action = 'comment' | 'approve' | 'request_changes' | 'merge';
type Context = {
  path: string; remote: string; pull: string; sha: string;
  provider: 'git_hub' | 'bitbucket' | 'demo';
  target?: string;
};

function node<K extends keyof HTMLElementTagNameMap>(tag: K, text = '') {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
}

function button(label: string, handler: () => void) {
  const element = node('button', label);
  element.type = 'button';
  element.onclick = handler;
  return element;
}

const states: Record<string, string> = {
  APPROVED: 'Ha approvato', CHANGES_REQUESTED: 'Ha chiesto modifiche',
  COMMENTED: 'Ha completato la review', DISMISSED: 'Review revocata',
};

export function pullReview(context: Context, onMerged: (message: string) => void, onChanged: () => void) {
  const host = node('section');
  host.className = 'pull-review';
  const list = node('div');
  list.className = 'pull-comments';
  const status = node('p');
  status.setAttribute('role', 'status');
  const more = button('Carica altri commenti', () => void load());
  more.hidden = true;
  host.append(list, more, status);

  const demo = context.provider === 'demo';
  const args = { path: context.path, remote: context.remote, pull: context.pull };
  let page = 1;
  let continuation: string | null = null;
  let loaded = false;
  let loading = false;
  let busy = false;
  let mergeRequested = false;
  /** Listeners told the outcome of each action, so other parts of the page can show it. */
  const outcomes = new Set<(message: string, failed: boolean) => void>();
  const input = node('textarea');
  input.rows = 4;
  input.maxLength = 16_384;
  input.placeholder = 'Scrivi un commento';
  input.setAttribute('aria-label', 'Commento alla pull request');

  const comment = button('Pubblica commento', () => void send('comment'));
  const approve = button('Approva', () => void send('approve'));
  const changes = button('Richiedi modifiche', () => void send('request_changes'));
  const merge = button('Merge…', confirmMerge);
  const actions = node('div');
  actions.className = 'actions';
  actions.append(comment, approve, changes, merge);
  input.oninput = update;
  if (!demo) host.append(input, actions);
  update();

  function update() {
    input.disabled = busy;
    comment.disabled = busy || loading || !input.value.trim();
    approve.disabled = busy || loading;
    changes.disabled = busy || loading || (context.provider === 'git_hub' && !input.value.trim());
    if (context.provider === 'git_hub') changes.title = 'Scrivi il motivo nel campo commento';
    merge.disabled = busy || loading || mergeRequested;
  }

  function render(row: Comment) {
    const card = node('article');
    const heading = node('div');
    heading.className = 'actions';
    heading.append(node('strong', row.author || 'Utente'));
    if (row.state) heading.append(node('span', states[row.state] ?? row.state));
    if (row.date) {
      const date = new Date(row.date);
      if (!Number.isNaN(date.valueOf())) heading.append(node('time', date.toLocaleString('it-IT')));
    }
    card.append(heading);
    if (row.body) card.append(node('p', row.body));
    return card;
  }

  async function load(reset = false) {
    if (loading) return;
    loading = true;
    update();
    more.disabled = true;
    status.textContent = 'Caricamento…';
    try {
      const result = demo ? { comments: [{ author: 'Demo', body: 'Verificato il nuovo timeout.', date: '', state: 'APPROVED' }], more: false, next: null }
        : await providerRead<Discussion>('collaboration_pull_discussion', { ...args, page: reset ? 1 : page, continuation: reset ? null : continuation });
      if (!host.isConnected) return;
      if (reset) {
        list.replaceChildren();
        page = 1;
      }
      list.append(...result.comments.map(render));
      status.textContent = list.childElementCount ? '' : 'Nessun commento.';
      more.hidden = !result.more || page >= 100;
      more.textContent = 'Carica altri commenti';
      continuation = result.next;
      page++;
      loaded = true;
    } catch (error) {
      status.textContent = String(error);
      more.textContent = 'Riprova';
      more.hidden = false;
    } finally {
      loading = false;
      update();
      more.disabled = false;
    }
  }

  async function send(action: Action, strategy = '', deleteSource = false) {
    if (busy || loading || !host.isConnected) return;
    busy = true;
    update();
    status.textContent = 'Invio al provider…';
    try {
      const body = action === 'merge' || (context.provider === 'bitbucket' && action !== 'comment') ? '' : input.value;
      const outcome = await invoke<Outcome>('collaboration_review_pull', {
        ...args, review: { sha: context.sha, action, body, strategy, target: context.target || null, delete_source: deleteSource },
      });
      if (!host.isConnected) return;
      if (body && action !== 'merge') input.value = '';
      if (action === 'merge') mergeRequested = true;
      if (outcome.merged) onMerged(outcome.message);
      else if (action !== 'merge') {
        await load(true);
      }
      if (host.isConnected) onChanged();
      status.textContent = outcome.message;
      for (const listener of outcomes) listener(outcome.message, false);
    } catch (error) {
      status.textContent = String(error);
      for (const listener of outcomes) listener(String(error), true);
    } finally {
      busy = false;
      update();
    }
  }

  function confirmMerge() {
    const confirmedHead = { sha: context.sha, target: context.target || null };
    const current = () => host.isConnected && confirmedHead.sha === context.sha && confirmedHead.target === (context.target || null);
    const dialog = node('dialog');
    const heading = node('h2', 'Conferma merge della PR #' + context.pull);
    const target = node('p', context.target ? 'Destinazione: ' + context.target : 'Destinazione della pull request');
    const strategy = node('select');
    strategy.setAttribute('aria-label', 'Metodo di merge');
    const options = context.provider === 'git_hub'
      ? [['merge', 'Merge commit'], ['squash', 'Squash'], ['rebase', 'Rebase']]
      : [['', 'Metodo predefinito del repository'], ['merge_commit', 'Merge commit'], ['squash', 'Squash'], ['fast_forward', 'Fast-forward']];
    strategy.append(...options.map(([value, name]) => new Option(name, value)));
    const preflight = node('div');
    preflight.className = 'merge-preflight';
    preflight.setAttribute('role', 'status');
    preflight.textContent = 'Controllo dei requisiti di merge…';
    const deleteSource = node('input');
    deleteSource.type = 'checkbox';
    const deletion = node('label');
    deletion.className = 'actions';
    deletion.hidden = true;
    const controls = node('div');
    controls.className = 'dialog-footer';
    const submit = button('Conferma merge', () => {
      if (!current()) {
        submit.disabled = true;
        preflight.textContent = 'La pull request è cambiata. Riapri la conferma per verificare i requisiti.';
        return;
      }
      const value = strategy.value;
      dialog.close();
      void send('merge', value, deleteSource.checked);
    });
    submit.disabled = true;
    controls.append(button('Annulla', () => dialog.close()), submit);
    dialog.append(heading, target, preflight, strategy, deletion, controls);
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    document.body.append(dialog);
    dialog.showModal();
    void providerRead<MergePreview>('collaboration_merge_preview', {
      ...args, ...confirmedHead,
    }).then(preview => {
      if (!dialog.open || !current()) return;
      if (preview.target) target.textContent = 'Destinazione: ' + preview.target;
      const blocked = preview.blockers.length > 0 || preview.checks.some(check => check.blocking);
      preflight.replaceChildren(node('strong', blocked ? 'Merge bloccato' : 'Requisiti di merge'));
      for (const reason of preview.blockers) preflight.append(node('p', reason));
      if (preview.warning) preflight.append(node('p', preview.warning));
      if (preview.checks.length) {
        const list = node('ul');
        for (const check of preview.checks) {
          const label = check.required ? 'Obbligatorio' : 'Facoltativo';
          const item = node('li', check.name + ' · ' + label + ' · ' + (check.state || 'Sconosciuto'));
          if (check.blocking) item.className = 'merge-check-blocked';
          list.append(item);
        }
        preflight.append(list);
      } else if (!blocked && !preview.warning) {
        preflight.append(node('p', 'Il provider non ha segnalato check che bloccano il merge.'));
      }
      if (preview.can_delete) {
        deletion.append(deleteSource, 'Elimina il branch remoto «' + preview.source + '» dopo il merge');
        deletion.hidden = false;
      }
      submit.disabled = blocked;
    }).catch(error => {
      if (dialog.open) preflight.textContent = String(error);
    });
  }

  return {
    host,
    activate: () => { if (!loaded) void load(); },
    refresh: () => { if (!busy) void load(true); },
    /** Actions for buttons placed elsewhere on the page. */
    approve: () => send('approve'),
    requestChanges: (reason: string) => { input.value = reason; return send('request_changes'); },
    merge: confirmMerge,
    mergeRequested: () => mergeRequested,
    onOutcome: (listener: (message: string, failed: boolean) => void) => {
      outcomes.add(listener);
      return () => { outcomes.delete(listener); };
    },
  };
}
