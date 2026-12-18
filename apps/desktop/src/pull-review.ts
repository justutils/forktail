import { invoke } from '@tauri-apps/api/core';
import { backendText, errorText, locale, t } from './i18n';
import { providerStateLabel } from './ci-model';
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
  APPROVED: t('pull.review.approved'), CHANGES_REQUESTED: t('pull.review.changes'),
  COMMENTED: t('pull.review.commented'), DISMISSED: t('pull.review.dismissed'),
};
const denied: Record<PullAction, string> = {
  comment: t('pull.denied.comment'),
  approve: t('pull.denied.approve'),
  request_changes: t('pull.denied.changes'),
  merge: t('pull.denied.merge'),
};

export function pullReview(context: PullContext, onMerged: (message: string) => void, onChanged: () => void) {
  const host = node('section');
  host.className = 'pull-review';
  const list = node('div');
  list.className = 'pull-comments';
  const status = node('p');
  status.setAttribute('role', 'status');
  const more = button(t('pull.comments.more'), () => void load());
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
  input.placeholder = t('pull.comment.placeholder');
  input.setAttribute('aria-label', t('pull.comment.label', { name: terms.name }));

  const comment = button(t('pull.comment.post'), () => void send('comment'));
  const approve = button(t('pull.action.approve'), () => void send('approve'));
  const changes = button(t('pull.action.requestChanges'), () => void send('request_changes'));
  const merge = button(t('pull.action.merge'), confirmMerge);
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
      return t('pull.sourceCommitMissing');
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
    if (context.provider === 'git_hub') changes.title = t('pull.changes.writeReason');
    merge.disabled ||= mergeRequested;
  }

  function render(row: Comment) {
    const card = node('article');
    const heading = node('div');
    heading.className = 'actions';
    heading.append(node('strong', row.author || t('pull.comment.anonymous')));
    if (row.state) heading.append(node('span', states[row.state] ?? row.state));
    if (row.date) {
      const date = new Date(row.date);
      if (!Number.isNaN(date.valueOf())) heading.append(node('time', date.toLocaleString(locale())));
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
    status.textContent = t('pull.loading.list');
    try {
      const result = demo ? { comments: [{ author: 'Demo', body: t('pull.demo.comment'), date: '', state: 'APPROVED' }], more: false, next: null }
        : await providerRead<Discussion>('collaboration_pull_discussion', { ...args, page: reset ? 1 : page, continuation: reset ? null : continuation });
      if (!host.isConnected) return;
      if (reset) {
        list.replaceChildren();
        page = 1;
      }
      list.append(...result.comments.map(render));
      status.textContent = list.childElementCount ? '' : t('pull.comments.none');
      more.hidden = !result.more || page >= 100;
      more.textContent = t('pull.comments.more');
      continuation = result.next;
      page++;
      loaded = true;
    } catch (error) {
      status.textContent = errorText(error);
      more.textContent = t('pull.retry');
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
    status.textContent = t('pull.sending');
    try {
      const withBody = action === 'comment' || (context.provider === 'git_hub' && action !== 'merge')
        || (gitlab && action === 'request_changes' && !restriction('comment'));
      const body = withBody ? (reason ?? input.value) : '';
      const outcome = await invoke<Outcome>('collaboration_review_pull', {
        ...args, review: { sha: context.sha, action, body, strategy, target: context.target || null, delete_source: deleteSource },
      });
      if (outcome.merged) onMerged(backendText(outcome.message));
      if (!host.isConnected) return;
      if (!outcome.comment_pending) {
        if (body && reason === undefined) input.value = '';
        if (reason !== undefined) changeReasonDraft = undefined;
      }
      if (action === 'merge') mergeRequested = true;
      if (action !== 'merge') await load(true);
      if (host.isConnected) onChanged();
      status.textContent = backendText(outcome.message);
      for (const listener of outcomes) listener(backendText(outcome.message), false);
    } catch (error) {
      status.textContent = errorText(error);
      for (const listener of outcomes) listener(errorText(error), true);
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
    const heading = node('h2', t('pull.confirm.title', { short: terms.short, marker: terms.marker, pull: context.pull }));
    const target = node('p', context.target ? t('pull.confirm.target', { target: context.target }) : t('pull.confirm.targetOf', { name: terms.name }));
    const strategy = node('select');
    strategy.setAttribute('aria-label', t('pull.confirm.method'));
    const options = context.provider === 'git_hub'
      ? [['merge', 'Merge commit'], ['squash', 'Squash'], ['rebase', 'Rebase']]
      : [['', t('pull.confirm.defaultMethod')], ['merge_commit', 'Merge commit'], ['squash', 'Squash'], ['fast_forward', 'Fast-forward']];
    if (!gitlab) strategy.append(...options.map(([value, name]) => new Option(name, value)));
    const preflight = node('div');
    preflight.className = 'merge-preflight';
    preflight.setAttribute('role', 'status');
    preflight.textContent = t('pull.confirm.checking');
    const deleteSource = node('input');
    deleteSource.type = 'checkbox';
    const deletion = node('label');
    deletion.className = 'actions';
    deletion.hidden = true;
    const controls = node('div');
    controls.className = 'dialog-footer';
    const changed = () => {
      submit.disabled = true;
      preflight.textContent = t('pull.confirm.changed', { name: terms.name });
    };
    const submit = button(t('pull.confirm.submit'), () => {
      if (!current() || restriction('merge')) {
        changed();
        return;
      }
      const value = strategy.value;
      dialog.close();
      void send('merge', value, deleteSource.checked);
    });
    submit.disabled = true;
    controls.append(button(t('pull.confirm.cancel'), () => dialog.close()), submit);
    dialog.append(heading, target, preflight, gitlab ? node('p', t('pull.confirm.gitlabMethod')) : strategy, deletion, controls);
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    document.body.append(dialog);
    dialog.showModal();
    void providerRead<Confirmation>('collaboration_merge_preview', {
      ...args, ...confirmedHead,
    }).then(preview => {
      if (!dialog.open) return;
      if (!current()) { changed(); return; }
      if (preview.target) target.textContent = t('pull.confirm.target', { target: preview.target });
      const blocked = preview.blockers.length > 0 || preview.checks.some(check => check.blocking);
      preflight.replaceChildren(node('strong', blocked ? t('pull.merge.blocked') : t('pull.confirm.requirements')));
      for (const reason of preview.blockers) preflight.append(node('p', backendText(reason)));
      if (preview.warning) preflight.append(node('p', backendText(preview.warning)));
      if (preview.checks.length) {
        const list = node('ul');
        for (const check of preview.checks) {
          const label = check.required ? t('pull.confirm.required') : t('pull.confirm.optional');
          const item = node('li', backendText(check.name) + ' · ' + label + ' · ' + (check.state ? providerStateLabel(check.state) : t('pull.confirm.unknown')));
          if (check.blocking) item.className = 'merge-check-blocked';
          list.append(item);
        }
        preflight.append(list);
      } else if (!blocked && !preview.warning) {
        preflight.append(node('p', t('pull.confirm.noChecks')));
      }
      if (preview.can_delete) {
        deletion.append(deleteSource, t('pull.confirm.deleteBranch', { source: preview.source }));
        deletion.hidden = false;
      }
      submit.disabled = blocked;
    }).catch(error => {
      if (dialog.open) preflight.textContent = errorText(error);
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
