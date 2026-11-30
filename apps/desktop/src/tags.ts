import { invoke } from '@tauri-apps/api/core';
import { logGit } from './output';

export function tagPanel(path: string, sha: string, refresh: () => void) {
  const panel = document.createElement('details');
  const summary = document.createElement('summary');
  const form = document.createElement('form');
  const name = document.createElement('input');
  const notes = document.createElement('input');
  const submit = document.createElement('button');
  const message = document.createElement('p');
  summary.textContent = 'Tag del commit';
  form.className = 'actions branch-controls';
  name.placeholder = 'Nome del tag';
  name.setAttribute('aria-label', name.placeholder);
  name.required = true;
  notes.placeholder = 'Annotazione facoltativa';
  notes.setAttribute('aria-label', notes.placeholder);
  submit.textContent = 'Crea tag locale';
  message.setAttribute('role', 'status');
  form.append(name, notes, submit);
  panel.append(summary, form, message);
  void invoke<string[]>('read_commit_tags', { path, sha }).then(tags => {
    if (tags.length) summary.textContent = 'Tag: ' + tags.join(', ');
  }).catch(error => { message.textContent = String(error); });
  form.onsubmit = async event => {
    event.preventDefault();
    const tag = name.value.trim();
    if (!tag || submit.disabled) return;
    submit.disabled = true;
    message.textContent = '';
    try {
      await logGit(path, 'git tag · ' + tag, 'create_tag', { path, sha, name: tag, message: notes.value.trim() });
      if (panel.isConnected) refresh();
    } catch (error) {
      message.textContent = String(error);
    } finally {
      submit.disabled = false;
    }
  };
  return panel;
}
