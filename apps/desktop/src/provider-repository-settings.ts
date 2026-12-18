import { invoke } from '@tauri-apps/api/core';
import { askForm } from './context-menu';
import { backendText, errorText, t } from './i18n';

type Settings = {
  provider: string; account: string; identity: string; id: string;
  full_name: string; name: string; description: string; visibility: string;
  update_blocked: string | null; delete_blocked: string | null;
};
type Update = { action: 'update'; name: string; description: string; visibility: string };
type Change = Update | { action: 'delete'; confirmation: string };

export function canManageProvider(url: string) {
  try {
    const normalized = url.includes('://') ? url : url.replace(/^([^:]+):/, 'ssh://$1/');
    const { hostname } = new URL(normalized);
    return ['github.com', 'ssh.github.com', 'bitbucket.org', 'ssh.bitbucket.org', 'altssh.bitbucket.org', 'gitlab.com'].includes(hostname);
  } catch {
    return false;
  }
}

export function showProviderRepositorySettings(path: string, remote: string, refresh: () => void) {
  const dialog = node('dialog');
  dialog.className = 'prompt-dialog form-dialog remotes-dialog';
  const heading = node('h2', t('prs.title'));
  const account = node('p');
  const status = node('p', t('prs.loading'));
  status.setAttribute('role', 'status');
  const form = node('form');
  const name = node('input');
  name.required = true;
  name.maxLength = 100;
  const description = node('textarea');
  description.rows = 3;
  description.maxLength = 350;
  const visibility = node('select');
  const save = node('button', t('prs.review'));
  save.className = 'primary';
  const remove = button(t('prs.delete'), () => void confirmDelete());
  remove.className = 'danger-solid';
  const close = button(t('common.close'), () => dialog.close());
  const configure = button(t('account.configure'), () => {
    dialog.close();
    document.dispatchEvent(new CustomEvent('open-settings', { detail: 'account' }));
  });
  const actions = node('div');
  actions.className = 'dialog-footer';
  const permissions = node('div');
  actions.append(remove, save);
  form.append(field(t('publish.field.name'), name), field(t('publish.field.description'), description), field(t('publish.field.visibility'), visibility), permissions, actions);
  const footer = node('div');
  footer.className = 'dialog-footer';
  footer.append(configure, close);
  dialog.append(heading, account, form, status, footer);
  document.body.append(dialog);

  let settings: Settings | undefined;
  let busy = false;
  form.hidden = configure.hidden = true;
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  form.onsubmit = event => {
    event.preventDefault();
    void confirmUpdate();
  };
  dialog.showModal();
  void load();

  async function load() {
    try {
      const current = await invoke<Settings>('read_provider_repository', { path, remote });
      if (!dialog.open) return;
      settings = current;
      account.textContent = current.provider + ' · ' + current.account + ' · ' + current.full_name;
      name.value = current.name;
      description.value = current.description;
      visibility.replaceChildren(new Option(t('visibility.private'), 'private'), new Option(t('visibility.public'), 'public'));
      if (current.visibility === 'internal') visibility.add(new Option(t('visibility.internal'), 'internal'));
      visibility.value = current.visibility;
      updateControls();
      form.hidden = false;
      status.textContent = '';
    } catch (error) {
      status.textContent = errorText(error);
      configure.hidden = false;
    }
  }

  function updateControls() {
    const updateBlock = settings?.update_blocked;
    const deleteBlock = settings?.delete_blocked;
    save.disabled = busy || !!updateBlock;
    remove.disabled = busy || !!deleteBlock;
    name.disabled = description.disabled = visibility.disabled = save.disabled;
    close.disabled = busy;
    permissions.replaceChildren();
    if (updateBlock) permissions.append(node('p', t('prs.blocked.update', { reason: backendText(updateBlock) })));
    if (deleteBlock) permissions.append(node('p', t('prs.blocked.delete', { reason: backendText(deleteBlock) })));
  }

  async function confirmUpdate() {
    if (!settings || busy || settings.update_blocked) return;
    const draft: Update = { action: 'update', name: name.value.trim(), description: description.value, visibility: visibility.value };
    const differences = [];
    if (draft.name !== settings.name) differences.push(t('prs.diff.name', { from: settings.name, to: draft.name }));
    if (draft.description !== settings.description) differences.push(t('prs.diff.description', { from: settings.description || '—', to: draft.description || '—' }));
    if (draft.visibility !== settings.visibility) differences.push(t('prs.diff.visibility', { from: label(settings.visibility), to: label(draft.visibility) }));
    if (!differences.length) {
      status.textContent = t('prs.noChanges');
      return;
    }
    const confirmation = await askForm({
      title: t('prs.confirm.title'),
      text: [account.textContent, ...differences].join('\n'),
      confirm: t('prs.confirm.save'),
    });
    if (confirmation) await apply(draft);
  }

  async function confirmDelete() {
    if (!settings || busy || settings.delete_blocked) return;
    const fullName = settings.full_name;
    const confirmation = await askForm({
      title: t('prs.delete.title'),
      text: account.textContent,
      warning: settings.provider === 'GitLab.com'
        ? t('prs.delete.warningGitlab')
        : t('prs.delete.warning'),
      input: { label: t('prs.delete.type', { name: fullName }), match: fullName },
      confirm: t('prs.delete'),
      danger: true,
    });
    if (confirmation) {
      if (confirmation.value !== fullName) {
        status.textContent = t('prs.delete.mismatch', { name: fullName });
        return;
      }
      await apply({ action: 'delete', confirmation: confirmation.value });
    }
  }

  async function apply(change: Change) {
    if (!settings || busy) return;
    busy = true;
    updateControls();
    status.textContent = t('prs.working');
    try {
      status.textContent = backendText(await invoke<string>('manage_provider_repository', { path, remote, expected: settings, change }));
      form.hidden = true;
      document.dispatchEvent(new Event('remotes-changed'));
      refresh();
    } catch (error) {
      status.textContent = errorText(error);
    } finally {
      busy = false;
      updateControls();
    }
  }
}

function label(visibility: string) {
  return ({ public: t('visibility.public'), private: t('visibility.private'), internal: t('visibility.internal') })[visibility] ?? visibility;
}

function node<K extends keyof HTMLElementTagNameMap>(tag: K, text = '') {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
}

function field(title: string, control: HTMLElement) {
  const element = node('label', title);
  element.append(control);
  return element;
}

function button(title: string, click: () => void) {
  const element = node('button', title);
  element.type = 'button';
  element.onclick = click;
  return element;
}
