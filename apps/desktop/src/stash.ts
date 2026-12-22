import { refreshButton } from './refresh-button';
import { invoke } from '@tauri-apps/api/core';
import { logGit } from './output';
import { renderPatch } from './diff';
import { errorText, t } from './i18n';

type Entry = { sha: string; reference: string; message: string };

export function stashPanel(path: string, refresh: () => void, refreshChanges: () => Promise<void>, signal: AbortSignal) {
  const key = 'stash-open:' + path;
  const panel = document.createElement('details');
  panel.className = 'stash-panel';
  panel.open = localStorage.getItem(key) === 'true';
  const summary = document.createElement('summary');
  summary.textContent = 'Stash';
  const form = document.createElement('form');
  form.className = 'actions';
  const name = document.createElement('input');
  name.placeholder = t('stash.messagePlaceholder');
  name.setAttribute('aria-label', t('stash.messageLabel'));
  const include = document.createElement('input');
  include.type = 'checkbox';
  const label = document.createElement('label');
  label.append(include, ' ' + t('stash.includeUntracked'));
  const save = document.createElement('button');
  save.textContent = t('stash.save');
  const picker = document.createElement('select');
  picker.setAttribute('aria-label', t('stash.saved'));
  const apply = document.createElement('button');
  apply.type = 'button';
  apply.textContent = t('stash.apply');
  const patch = document.createElement('pre');
  patch.hidden = true;
  const message = document.createElement('p');
  message.setAttribute('role', 'status');
  const list = document.createElement('div');
  list.className = 'actions';
  const reload = refreshButton(t('stash.refresh'));
  form.append(name, label, save);
  list.append(picker, apply, reload);
  panel.append(summary, form, list, patch, message);
  let busy = false;
  let revision = 0;

  function update() {
    save.disabled = busy;
    apply.disabled = busy || !picker.value;
    picker.disabled = busy || picker.options.length <= 1;
    reload.disabled = busy;
    name.disabled = busy;
    include.disabled = busy;
  }

  async function run(task: () => Promise<void>) {
    if (signal.aborted || busy) return;
    busy = true;
    message.textContent = '';
    update();
    try {
      await task();
    } catch (error) {
      if (!signal.aborted) message.textContent = errorText(error);
    } finally {
      busy = false;
      if (!signal.aborted) update();
    }
  }

  async function load() {
    if (signal.aborted) return;
    const current = ++revision;
    const previous = picker.value;
    const entries = await invoke<Entry[]>('list_stashes', { path });
    if (signal.aborted || current !== revision) return;
    picker.replaceChildren(new Option(t(entries.length ? 'stash.choose' : 'stash.none'), ''));
    for (const entry of entries) picker.append(new Option(entry.reference + ' · ' + entry.message, entry.sha));
    picker.value = entries.some(entry => entry.sha === previous) ? previous : '';
    await preview();
  }

  async function preview() {
    if (signal.aborted) return;
    const current = ++revision;
    const sha = picker.value;
    patch.hidden = !sha;
    patch.textContent = sha ? t('stash.loadingDiff') : '';
    if (!sha) return;
    try {
      const diff = await invoke<string>('preview_stash', { path, sha });
      if (signal.aborted || current !== revision) return;
      if (diff) renderPatch(patch, diff, '');
      else patch.textContent = t('stash.emptyDiff');
    } catch (error) {
      if (!signal.aborted && current === revision) patch.textContent = errorText(error);
    }
  }

  picker.onchange = () => {
    update();
    void preview();
  };
  reload.onclick = () => void run(load);
  form.onsubmit = event => {
    event.preventDefault();
    void run(async () => {
      await logGit(path, 'git stash push' + (include.checked ? ' --include-untracked' : ''),
        'save_stash', { path, message: name.value, includeUntracked: include.checked });
      if (signal.aborted) return;
      name.value = '';
      await load();
      refresh();
    });
  };
  apply.onclick = () => void run(async () => {
    const sha = picker.value;
    if (!sha) return;
    try {
      await logGit(path, 'git stash apply ' + sha.slice(0, 12), 'apply_stash', { path, sha });
    } catch (error) {
      // A conflicted apply can still update the working copy and the index.
      await refreshChanges().catch(() => {});
      throw error;
    }
    await load();
    refresh();
  });
  panel.ontoggle = () => {
    if (signal.aborted) return;
    localStorage.setItem(key, String(panel.open));
    if (panel.open) void run(load);
  };
  update();
  if (panel.open) void run(load);
  return panel;
}
