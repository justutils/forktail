import { invoke } from '@tauri-apps/api/core';
import { providerRead } from './provider-read';
import { pullTerms, type MergePreview, type PullAction, type PullContext, type PullPermissions } from './pull-model';

type Comment = { author: string; body: string; date: string; state: string };
type Discussion = { comments: Comment[]; more: boolean; next: string | null };
type Outcome = { message: string; merged: boolean; comment_pending?: boolean };
type Confirmation = MergePreview & { source: string; target: string; can_delete: boolean };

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
const denied: Record<PullAction, string> = {
  comment: 'L’account GitLab non può pubblicare commenti.',
  approve: 'L’account GitLab non può approvare questa merge request.',
  request_changes: 'L’account GitLab non può richiedere modifiche.',
  merge: 'L’account GitLab non può eseguire il merge.',
};

export function pullReview(context: PullContext, onMerged: (message: string) => void, onChanged: () => void) {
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
  const gitlab = context.provider === 'git_lab';
  const terms = pullTerms(context.provider);
  const args = { path: context.path, remote: context.remote, pull: context.pull };
  let page = 1;
  let continuation: string | null = null;
  let loaded = false;
  let loading = false;
  let busy = false;
  let mergeRequested = false;
  let mergeBlock: string | undefined;
  let permissions: PullPermissions | null | undefined;
  let changeReasonDraft: string | undefined;
  /** Listeners told the outcome of each action, so other parts of the page can show it. */
  const outcomes = new Set<(message: string, failed: boolean) => void>();
  const input = node('textarea');
  input.rows = 4;
  input.maxLength = 16_384;
  input.placeholder = 'Scrivi un commento';
  input.setAttribute('aria-label', 'Commento alla ' + terms.name);

  const comment = button('Pubblica commento', () => void send('comment'));
  const approve = button('Approva', () => void send('approve'));
  const changes = button('Richiedi modifiche', () => void send('request_changes'));
  const merge = button('Merge…', confirmMerge);
  const actions = node('div');
  actions.className = 'actions';
  actions.append(comment, approve, changes, merge);
  const actionButtons = { comment, approve, request_changes: changes, merge };
  const help = node('p');
  help.id = 'pull-review-restrictions';
  help.className = 'pull-meta';
  input.oninput = update;
  if (!demo) host.append(input, actions, help);
  update();

  function restriction(action: PullAction) {
    if (!gitlab) return;
    if (permissions?.[`can_${action}`] === false) return denied[action];
    if (action !== 'comment' && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(context.sha)) {
      return 'Il commit sorgente della merge request non è ancora disponibile.';
    }
    if (action === 'merge') return mergeBlock;
  }

  function update() {
    const reasons = new Set<string>();
    for (const [action, button] of Object.entries(actionButtons) as [PullAction, HTMLButtonElement][]) {
      const reason = restriction(action);
      button.disabled = busy || loading || !!reason;
      if (reason) {
        reasons.add(reason);
        button.title = reason;
        button.setAttribute('aria-describedby', help.id);
      } else {
        button.removeAttribute('title');
        button.removeAttribute('aria-describedby');
      }
    }
    help.textContent = [...reasons].join(' ');
    help.hidden = !reasons.size;
    input.disabled = busy || !!restriction('comment');
    comment.disabled ||= !input.value.trim();
    changes.disabled ||= context.provider === 'git_hub' && !input.value.trim();
    if (context.provider === 'git_hub') changes.title = 'Scrivi il motivo nel campo commento';
    merge.disabled ||= mergeRequested;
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

  async function send(action: PullAction, strategy = '', deleteSource = false, reason?: string) {
    if (busy || loading || !host.isConnected || restriction(action)) return;
    if (gitlab && action === 'merge' && mergeRequested) return;
    busy = true;
    update();
    status.textContent = 'Invio al provider…';
    try {
      const withBody = action === 'comment' || (context.provider === 'git_hub' && action !== 'merge')
        || (gitlab && action === 'request_changes' && !restriction('comment'));
      const body = withBody ? (reason ?? input.value) : '';
      const outcome = await invoke<Outcome>('collaboration_review_pull', {
        ...args, review: { sha: context.sha, action, body, strategy, target: context.target || null, delete_source: deleteSource },
      });
      if (outcome.merged) onMerged(outcome.message);
      if (!host.isConnected) return;
      if (!outcome.comment_pending) {
        if (body && reason === undefined) input.value = '';
        if (reason !== undefined) changeReasonDraft = undefined;
      }
      if (action === 'merge') mergeRequested = true;
      if (action !== 'merge') await load(true);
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
    if (gitlab && (busy || loading || mergeRequested || restriction('merge'))) return;
    const confirmedHead = { sha: context.sha, target: context.target || null };
    const current = () => host.isConnected && confirmedHead.sha === context.sha && confirmedHead.target === (context.target || null);
    const dialog = node('dialog');
    const heading = node('h2', `Conferma merge della ${terms.short} ${terms.marker}${context.pull}`);
    const target = node('p', context.target ? 'Destinazione: ' + context.target : 'Destinazione della ' + terms.name);
    const strategy = node('select');
    strategy.setAttribute('aria-label', 'Metodo di merge');
    const options = context.provider === 'git_hub'
      ? [['merge', 'Merge commit'], ['squash', 'Squash'], ['rebase', 'Rebase']]
      : [['', 'Metodo predefinito del repository'], ['merge_commit', 'Merge commit'], ['squash', 'Squash'], ['fast_forward', 'Fast-forward']];
    if (!gitlab) strategy.append(...options.map(([value, name]) => new Option(name, value)));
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
    const changed = () => {
      submit.disabled = true;
      preflight.textContent = `La ${terms.name} è cambiata. Riapri la conferma per verificare i requisiti.`;
    };
    const submit = button('Conferma merge', () => {
      if (!current() || restriction('merge')) {
        changed();
        return;
      }
      const value = strategy.value;
      dialog.close();
      void send('merge', value, deleteSource.checked);
    });
    submit.disabled = true;
    controls.append(button('Annulla', () => dialog.close()), submit);
    dialog.append(heading, target, preflight, gitlab ? node('p', 'Metodo di merge del progetto GitLab') : strategy, deletion, controls);
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    document.body.append(dialog);
    dialog.showModal();
    void providerRead<Confirmation>('collaboration_merge_preview', {
      ...args, ...confirmedHead,
    }).then(preview => {
      if (!dialog.open) return;
      if (!current()) { changed(); return; }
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
    setState(next?: PullPermissions | null, blocked?: string) {
      permissions = next;
      mergeBlock = blocked;
      update();
    },
    restriction,
    /** Actions for buttons placed elsewhere on the page. */
    approve: () => send('approve'),
    requestChangesDraft: () => changeReasonDraft,
    requestChanges: (reason: string) => {
      if (gitlab) {
        changeReasonDraft = reason;
        return send('request_changes', '', false, reason);
      }
      input.value = reason;
      return send('request_changes');
    },
    merge: confirmMerge,
    mergeRequested: () => mergeRequested,
    onOutcome: (listener: (message: string, failed: boolean) => void) => {
      outcomes.add(listener);
      return () => { outcomes.delete(listener); };
    },
  };
}
