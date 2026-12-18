import { invoke } from '@tauri-apps/api/core';
import { providerLogo } from './icons';
import { backendText, errorText, t } from './i18n';
import { providerIdentityForm, type ProviderIdentity } from './identity';

type ProviderKey = 'github' | 'bitbucket' | 'gitlab';
type Account = { provider: ProviderKey; source: 'saved' | 'environment' | 'gh' | null; detail: string | null };
type Accounts = { accounts: Account[]; keyring_error: string | null };

const providers: Record<ProviderKey, { name: string; help: string }> = {
  github: { name: 'GitHub', help: t('account.help.github') },
  bitbucket: { name: 'Bitbucket', help: t('account.help.bitbucket') },
  gitlab: { name: 'GitLab', help: t('account.help.gitlab') },
};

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

function state(account: Account) {
  if (account.source === 'saved') return account.detail ? t('account.state.savedDetail', { detail: account.detail }) : t('account.state.saved');
  if (account.source === 'environment') return t('account.state.environment', { name: account.detail ?? '' });
  if (account.source === 'gh') return t('account.state.gh');
  return t('account.state.none');
}

/** Settings section with the provider tokens. It redraws itself, so typing is never lost to other settings. */
export function accountSection(): Node[] {
  const intro = element('p', 'setting-intro', t('account.intro'));
  const problem = element('p', 'form-warning');
  problem.hidden = true;
  const list = element('div', 'provider-list');
  list.append(element('p', 'setting-intro', t('account.reading')));
  /** Providers whose form was opened by the user. */
  const editing = new Set<ProviderKey>();
  const notes = new Map<ProviderKey, { text: string; error: boolean }>();
  /** One per provider, kept across redraws so what is being typed survives. */
  const identities = new Map<string, HTMLElement>();

  function changed() {
    // Pull requests and pipelines load again with the new credentials.
    document.dispatchEvent(new Event('accounts-changed'));
  }

  function card(account: Account) {
    const key = account.provider;
    const { name, help } = providers[key];
    const box = element('div', 'account-card');
    const head = element('div', 'account-head');
    const mark = element('span', 'provider-icon');
    mark.append(providerLogo(name));
    const text = element('div', 'provider-text');
    text.append(element('strong', '', name), element('small', account.source ? 'provider-found' : 'provider-missing', state(account)));
    head.append(mark, text);
    const open = !account.source || editing.has(key);
    if (account.source && !open) {
      head.append(button(t('account.enterToken'), () => { editing.add(key); void load(); }));
    }
    if (account.source === 'saved') {
      head.append(button(t('account.remove'), () => void (async () => {
        if (!window.confirm(t('account.removeConfirm', { name }))) return;
        try {
          await invoke('remove_account', { provider: key });
          notes.delete(key);
          changed();
        } catch (error) {
          notes.set(key, { text: errorText(error), error: true });
        }
        await load();
      })()));
    }
    box.append(head);
    if (open) {
      const form = element('form', 'account-form');
      const input = (label: string, type: string, placeholder: string) => {
        const field = element('input');
        field.type = type;
        field.placeholder = placeholder;
        field.autocomplete = 'off';
        field.spellcheck = false;
        field.setAttribute('aria-label', label);
        form.append(field);
        return field;
      };
      const email = key === 'bitbucket' ? input(t('account.emailLabel', { provider: name }), 'email', t('account.emailPlaceholder')) : null;
      const token = input(t('account.tokenLabel', { provider: name }), 'password', t('account.tokenPlaceholder'));
      const save = element('button', 'primary', t('common.save'));
      save.disabled = true;
      token.oninput = () => { save.disabled = !token.value.trim(); };
      form.append(save);
      if (editing.has(key)) form.append(button(t('common.cancel'), () => { editing.delete(key); notes.delete(key); void load(); }));
      form.onsubmit = async event => {
        event.preventDefault();
        if (save.disabled) return;
        save.disabled = true;
        save.textContent = t('account.verifying');
        try {
          const message = await invoke<string>('save_account', { provider: key, token: token.value, email: email?.value ?? '' });
          editing.delete(key);
          notes.set(key, { text: backendText(message), error: false });
          changed();
          await load();
        } catch (error) {
          // The form stays as typed.
          note.textContent = errorText(error);
          note.className = 'account-note error';
          save.disabled = false;
          save.textContent = t('common.save');
        }
      };
      box.append(form, element('small', 'account-help', help));
    }
    const note = element('p', 'account-note' + (notes.get(key)?.error ? ' error' : ''), notes.get(key)?.text ?? '');
    note.setAttribute('role', 'status');
    box.append(note);
    const identity = identities.get(key);
    if (identity) box.append(identity);
    return box;
  }

  async function load() {
    try {
      const result = await invoke<Accounts>('read_accounts');
      if (!identities.size) {
        const found = await invoke<ProviderIdentity[]>('read_provider_identities');
        for (const entry of found) identities.set(entry.provider, providerIdentityForm(entry));
      }
      problem.hidden = !result.keyring_error;
      problem.textContent = result.keyring_error ? backendText(result.keyring_error) : '';
      list.replaceChildren(...result.accounts.map(card));
    } catch (error) {
      list.replaceChildren(element('p', 'setting-intro', errorText(error)));
    }
  }

  void load();
  return [intro, problem, list];
}
