import { invoke } from '@tauri-apps/api/core';
import { logGit } from './output';
import { errorText, t } from './i18n';

export function tagPanel(path: string, sha: string, refresh: () => void) {
  const panel = document.createElement('details');
  panel.dataset.section = 'tag';
  const summary = document.createElement('summary');
  const form = document.createElement('form');
  const name = document.createElement('input');
  const notes = document.createElement('input');
  const submit = document.createElement('button');
  const message = document.createElement('p');
  summary.textContent = t('tags.title');
  form.className = 'actions branch-controls';
  name.placeholder = t('tags.name');
  name.setAttribute('aria-label', name.placeholder);
  name.required = true;
  notes.placeholder = t('tags.notes');
  notes.setAttribute('aria-label', notes.placeholder);
  submit.textContent = t('tags.create');
  message.setAttribute('role', 'status');
  form.append(name, notes, submit);
  panel.append(summary, form, message);
  void invoke<string[]>('read_commit_tags', { path, sha }).then(tags => {
    if (tags.length) summary.textContent = t('tags.existing', { tags: tags.join(', ') });
  }).catch(error => { message.textContent = errorText(error); });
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
      message.textContent = errorText(error);
    } finally {
      submit.disabled = false;
    }
  };
  return panel;
}
