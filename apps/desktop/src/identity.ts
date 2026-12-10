import { invoke } from '@tauri-apps/api/core';

type Field = { own: string; inherited: { value: string; source: string } };
type RepositoryIdentity = { name: Field; email: Field };
export type ProviderIdentity = { provider: string; name: string; email: string };

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function input(label: string, type: string, value: string, placeholder: string) {
  const field = element('input');
  field.type = type;
  field.value = value;
  field.placeholder = placeholder;
  field.spellcheck = false;
  field.setAttribute('aria-label', label);
  return field;
}

/** Name and email for the commits of one repository, showing what applies when left empty. */
export async function showIdentity(repo: string) {
  const state = await invoke<RepositoryIdentity>('read_identity', { path: repo });
  const dialog = element('dialog', 'prompt-dialog form-dialog');
  const form = element('form');
  form.append(element('h2', '', 'Identità per i commit di ' + (repo.split(/[\\/]/).filter(Boolean).pop() ?? repo)));
  const used = element('p', 'form-text identity-used');
  form.append(used);
  const field = (label: string, type: string, data: Field) => {
    const row = element('label', '', label);
    const control = input(label, type, data.own, data.inherited.value || 'Non configurato');
    row.append(control);
    row.append(element('small', 'identity-source', data.inherited.value
      ? `Se vuoto: ${data.inherited.value} (da ${data.inherited.source})`
      : 'Se vuoto non c’è nessun valore: il commit fallisce.'));
    form.append(row);
    return control;
  };
  const name = field('Nome', 'text', state.name);
  const email = field('Email', 'email', state.email);
  const preview = () => {
    const who = name.value.trim() || state.name.inherited.value || '?';
    const mail = email.value.trim() || state.email.inherited.value || '?';
    used.textContent = `I commit saranno firmati come ${who} <${mail}>`;
  };
  form.oninput = preview;
  preview();
  const message = element('p', 'branch-error');
  message.setAttribute('role', 'alert');
  const footer = element('div', 'dialog-footer');
  const cancel = element('button', '', 'Annulla');
  cancel.type = 'button';
  cancel.onclick = () => dialog.close();
  footer.append(cancel, element('button', 'primary', 'Salva'));
  form.append(message, footer);
  form.onsubmit = async event => {
    event.preventDefault();
    try {
      await invoke('save_identity', { path: repo, name: name.value, email: email.value });
      dialog.close();
    } catch (error) {
      message.textContent = String(error);
    }
  };
  dialog.append(form);
  document.body.append(dialog);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.showModal();
}

/** Collapsible name and email for every repository of one provider, shown in the account card. */
export function providerIdentityForm(current: ProviderIdentity) {
  const box = element('details', 'account-identity');
  const summary = element('summary');
  const describe = (name: string, email: string) => {
    const value = [name, email && `<${email}>`].filter(Boolean).join(' ');
    summary.textContent = 'Identità per i commit · ' + (value || 'come Git globale');
  };
  describe(current.name, current.email);
  const form = element('form', 'account-form');
  const name = input('Nome per i commit su ' + current.provider, 'text', current.name, 'Nome');
  const email = input('Email per i commit su ' + current.provider, 'email', current.email, 'Email');
  const save = element('button', '', 'Salva');
  const note = element('p', 'account-note');
  note.setAttribute('role', 'status');
  form.append(name, email, save);
  form.onsubmit = async event => {
    event.preventDefault();
    note.className = 'account-note';
    try {
      await invoke('save_provider_identity', { provider: current.provider, name: name.value, email: email.value });
      describe(name.value.trim(), email.value.trim());
      note.textContent = name.value.trim() || email.value.trim() ? 'Salvato.' : 'Rimosso: vale di nuovo Git globale.';
    } catch (error) {
      note.className = 'account-note error';
      note.textContent = String(error);
    }
  };
  box.append(summary, form,
    element('small', 'account-help', 'Vale per i repository con un remote su questo provider, anche da terminale e agenti: l’app aggiunge alcune righe a ~/.gitconfig e le toglie se svuoti i campi. L’identità del singolo repository ha la precedenza.'), note);
  return box;
}
