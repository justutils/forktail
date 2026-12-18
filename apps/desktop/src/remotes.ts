import { invoke } from '@tauri-apps/api/core';
import { icon, type Icon } from './icons';
import { logGit } from './output';
import { askForm } from './context-menu';
import { showProviderRepositorySettings, canManageProvider } from './provider-repository-settings';
import { showPublishRepository } from './publish-repository';
import { maskedUrl } from './remotes-model';
import { errorText, t } from './i18n';

type Remote = { name: string; url: string; push_url: string | null };
type State = { remotes: Remote[]; branch: string | null; upstream: string | null };
type Fields = { name: string; url: string; push_url: string };

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function button(text: string, onClick: () => void, className = '') {
  const node = element('button', className, text);
  node.type = 'button';
  node.onclick = onClick;
  return node;
}

function iconButton(glyph: Icon, label: string, onClick: () => void) {
  const node = button('', onClick, 'icon-button');
  node.append(icon(glyph));
  node.title = label;
  node.setAttribute('aria-label', label);
  return node;
}

/** Dialog to administer the remotes of the repository (or submodule) at `repo`. */
export function showRemotes(repo: string) {
  const dialog = element('dialog', 'prompt-dialog form-dialog remotes-dialog');
  const heading = element('h2', '', t('remotes.title', { name: repo.split(/[\\/]/).filter(Boolean).pop() ?? repo }));
  const body = element('div', 'remotes-body');
  const message = element('p', 'branch-error');
  message.setAttribute('role', 'alert');
  dialog.append(heading, body, message);
  document.body.append(dialog);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  let busy = false;

  /** Runs one change, tells the app and shows the resulting list. */
  async function change(command: string, action: string, name: string, fields?: Fields) {
    if (busy) return false;
    busy = true;
    message.textContent = '';
    dialog.classList.add('busy');
    try {
      await logGit(repo, command, 'remote_action', { path: repo, action, name, fields });
      return true;
    } catch (error) {
      message.textContent = errorText(error);
      return false;
    } finally {
      busy = false;
      dialog.classList.remove('busy');
      // The provider shown for the repository depends on its remotes.
      document.dispatchEvent(new Event('remotes-changed'));
    }
  }

  function edit(remote?: Remote) {
    message.textContent = '';
    const form = element('form');
    const field = (label: string, value: string, placeholder: string) => {
      const row = element('label', '', label);
      const input = element('input');
      input.value = value;
      input.placeholder = placeholder;
      input.spellcheck = false;
      row.append(input);
      form.append(row);
      return input;
    };
    const name = field(t('remotes.name'), remote?.name ?? '', 'origin');
    const url = field('URL', remote?.url ?? '', t('remotes.urlPlaceholder'));
    const push = remote ? field(t('remotes.pushUrl'), remote.push_url ?? '', t('remotes.pushUrlPlaceholder')) : undefined;
    const footer = element('div', 'dialog-footer');
    const save = element('button', 'primary', t(remote ? 'remotes.save' : 'remotes.add'));
    footer.append(button(t('remotes.cancel'), () => void render()), save);
    form.append(footer);
    const update = () => { save.disabled = !name.value.trim() || !url.value.trim(); };
    form.oninput = update;
    update();
    form.onsubmit = async event => {
      event.preventDefault();
      if (save.disabled) return;
      const fields = { name: name.value.trim(), url: url.value.trim(), push_url: push?.value.trim() ?? '' };
      const done = remote
        ? await change(`git remote set-url ${fields.name} ${maskedUrl(fields.url)}`, 'update', remote.name, fields)
        : await change(`git remote add ${fields.name} ${maskedUrl(fields.url)}`, 'add', fields.name, fields);
      if (!done) return;
      await render();
      // A new remote is empty until fetched; a failure here keeps the remote and shows why.
      if (!remote && await change('git fetch ' + fields.name, 'fetch', fields.name)) await render();
    };
    body.replaceChildren(form);
    (remote ? url : name).focus();
  }

  async function remove(remote: Remote) {
    const answer = await askForm({
      title: t('remotes.removeTitle', { name: remote.name }),
      text: t('remotes.removeText', { name: remote.name }),
      confirm: t('remotes.removeConfirm'),
      danger: true,
    });
    if (answer && await change('git remote remove ' + remote.name, 'remove', remote.name)) await render();
  }

  async function render() {
    let state: State;
    try {
      state = await invoke<State>('read_remotes', { path: repo });
    } catch (error) {
      message.textContent = errorText(error);
      return;
    }
    const list = element('div', 'remote-list');
    for (const remote of state.remotes) {
      const row = element('div', 'remote-row');
      const title = element('div', 'remote-title');
      title.append(element('strong', '', remote.name));
      if (state.branch && state.upstream === remote.name) {
        title.append(element('span', 'remote-used', t('remotes.usedBy', { branch: state.branch })));
      } else if (state.branch) {
        const follow = button(t('remotes.follow', { branch: state.branch }), () => void (async () => {
          if (await change(`git branch --set-upstream-to=${remote.name}/…`, 'set_upstream', remote.name)) await render();
        })(), 'remote-follow');
        follow.title = t('remotes.followHint', { branch: state.branch, remote: remote.name });
        title.append(follow);
      }
      const address = element('code', 'remote-url', maskedUrl(remote.url));
      address.title = maskedUrl(remote.url);
      const text = element('div', 'remote-text');
      text.append(title, address);
      if (remote.push_url) text.append(element('code', 'remote-url', 'push: ' + maskedUrl(remote.push_url)));
      row.append(text, iconButton('edit', t('remotes.edit', { name: remote.name }), () => edit(remote)),
        iconButton('remove', t('remotes.remove', { name: remote.name }), () => void remove(remote)));
      if (canManageProvider(remote.url)) {
        const settings = iconButton('settings', t('remotes.providerSettings'), () => showProviderRepositorySettings(repo, remote.name, render));
        row.insertBefore(settings, row.lastElementChild);
      }
      list.append(row);
    }
    if (!state.remotes.length) list.append(element('p', 'form-text', t('remotes.none')));
    const add = button(t('remotes.addRemote'), () => edit());
    add.prepend(icon('plus'));
    const footer = element('div', 'dialog-footer');
    if (!state.remotes.length) {
      footer.append(button(t('remotes.publish'), () => {
        dialog.close();
        showPublishRepository(repo);
      }));
    }
    footer.append(add, button(t('remotes.close'), () => dialog.close(), 'primary'));
    body.replaceChildren(list, footer);
  }

  dialog.showModal();
  void render();
}
