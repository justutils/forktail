import { invoke } from '@tauri-apps/api/core';
import { logGit } from './output';
import { errorText, t } from './i18n';

type Squash = { branch: string; head: string; count: number };
type Checkpoint = { reference: string; sha: string };

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

export function squashPanel(path: string, first: string, refresh: () => void) {
  const panel = element('details');
  panel.dataset.section = 'squash';
  const summary = element('summary', t('squash.title'));
  const info = element('p');
  const label = element('label', t('squash.message') + ' ');
  const message = element('input');
  message.required = true;
  const form = element('form');
  const submit = element('button', t('squash.submit'));
  submit.disabled = true;
  label.append(message);
  form.append(label, submit);
  panel.append(summary, info, form);
  form.hidden = true;
  let preview: Squash | undefined;
  panel.ontoggle = async () => {
    if (!panel.open) return;
    preview = undefined;
    form.hidden = true;
    info.textContent = t('squash.loading');
    try {
      preview = await invoke<Squash>('preview_squash', { path, first });
      info.textContent = t('squash.info', { count: preview.count, branch: preview.branch.replace(/^refs\/heads\//, '') });
      form.hidden = false;
      submit.disabled = !message.value.trim();
    } catch (error) {
      info.textContent = errorText(error);
    }
  };
  message.oninput = () => { submit.disabled = !preview || !message.value.trim(); };
  form.onsubmit = async event => {
    event.preventDefault();
    if (!preview || submit.disabled) return;
    const { head, branch } = preview;
    if (!window.confirm(t('squash.confirm'))) return;
    submit.disabled = true;
    try {
      await logGit(path, t('squash.log'), 'squash_commits', { path, first, head, branch, message: message.value });
      if (panel.isConnected) refresh();
    } catch (error) {
      info.textContent = errorText(error);
      submit.disabled = false;
    }
  };
  return panel;
}

export function showRecovery(host: HTMLElement, path: string | undefined, refresh: () => void) {
  host.replaceChildren();
  if (!path) return;
  const panel = element('details');
  const summary = element('summary', t('recovery.title'));
  const status = element('p');
  const form = element('form');
  form.className = 'actions branch-controls';
  form.hidden = true;
  const choices = element('select');
  choices.setAttribute('aria-label', t('recovery.point'));
  const branch = element('input');
  branch.placeholder = t('recovery.branchName');
  branch.setAttribute('aria-label', branch.placeholder);
  branch.required = true;
  const submit = element('button', t('recovery.create'));
  form.append(choices, branch, submit);
  panel.append(summary, status, form);
  host.append(panel);
  // A rewrite saves a new recovery point: an open list follows.
  document.addEventListener('git-operation', function onOperation(event: Event) {
    if (!panel.isConnected) { document.removeEventListener('git-operation', onOperation); return; }
    if ((event as CustomEvent<string>).detail === path && panel.open) panel.dispatchEvent(new Event('toggle'));
  });
  panel.ontoggle = async () => {
    if (!panel.open) return;
    try {
      const entries = await invoke<Checkpoint[]>('list_checkpoints', { path });
      choices.replaceChildren(...entries.map(entry => new Option(entry.reference.slice(entry.reference.lastIndexOf('-') + 1) + ' · ' + entry.sha.slice(0, 12), entry.reference)));
      form.hidden = !entries.length;
      status.textContent = entries.length ? '' : t('recovery.none');
    } catch (error) {
      status.textContent = errorText(error);
    }
  };
  form.onsubmit = async event => {
    event.preventDefault();
    const name = branch.value.trim();
    if (!name || !choices.value || submit.disabled) return;
    submit.disabled = true;
    try {
      await logGit(path, t('recovery.log', { name }), 'restore_checkpoint', { path, reference: choices.value, branch: name });
      if (panel.isConnected) refresh();
    } catch (error) {
      status.textContent = errorText(error);
      submit.disabled = false;
    }
  };
}
