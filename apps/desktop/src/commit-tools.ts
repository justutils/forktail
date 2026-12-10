import { invoke } from '@tauri-apps/api/core';
import { logGit } from './output';

type Squash = { branch: string; head: string; count: number };
type Checkpoint = { reference: string; sha: string };

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

export function squashPanel(path: string, first: string, refresh: () => void) {
  const panel = element('details');
  const summary = element('summary', 'Squash fino a HEAD…');
  const info = element('p');
  const label = element('label', 'Messaggio del nuovo commit ');
  const message = element('input');
  message.required = true;
  const form = element('form');
  const submit = element('button', 'Accorpa commit');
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
    info.textContent = 'Caricamento…';
    try {
      preview = await invoke<Squash>('preview_squash', { path, first });
      info.textContent = preview.count + ' commit consecutivi su ' + preview.branch.replace(/^refs\/heads\//, '')
        + '. Il vecchio HEAD sarà disponibile in Recupero.';
      form.hidden = false;
      submit.disabled = !message.value.trim();
    } catch (error) {
      info.textContent = String(error);
    }
  };
  message.oninput = () => { submit.disabled = !preview || !message.value.trim(); };
  form.onsubmit = async event => {
    event.preventDefault();
    if (!preview || submit.disabled) return;
    const { head, branch } = preview;
    if (!window.confirm('Accorpare questi commit? Verrà creato un nuovo commit con un identificatore diverso.')) return;
    submit.disabled = true;
    try {
      await logGit(path, 'Squash fino a HEAD', 'squash_commits', { path, first, head, branch, message: message.value });
      if (panel.isConnected) refresh();
    } catch (error) {
      info.textContent = String(error);
      submit.disabled = false;
    }
  };
  return panel;
}

export function showRecovery(host: HTMLElement, path: string | undefined, refresh: () => void) {
  host.replaceChildren();
  if (!path) return;
  const panel = element('details');
  const summary = element('summary', 'Recupero della cronologia');
  const status = element('p');
  const form = element('form');
  form.className = 'actions branch-controls';
  form.hidden = true;
  const choices = element('select');
  choices.setAttribute('aria-label', 'Punto di recupero');
  const branch = element('input');
  branch.placeholder = 'Nome del branch di recupero';
  branch.setAttribute('aria-label', branch.placeholder);
  branch.required = true;
  const submit = element('button', 'Crea branch dal punto salvato');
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
      status.textContent = entries.length ? '' : 'Nessun punto di recupero.';
    } catch (error) {
      status.textContent = String(error);
    }
  };
  form.onsubmit = async event => {
    event.preventDefault();
    const name = branch.value.trim();
    if (!name || !choices.value || submit.disabled) return;
    submit.disabled = true;
    try {
      await logGit(path, 'Crea branch di recupero · ' + name, 'restore_checkpoint', { path, reference: choices.value, branch: name });
      if (panel.isConnected) refresh();
    } catch (error) {
      status.textContent = String(error);
      submit.disabled = false;
    }
  };
}
