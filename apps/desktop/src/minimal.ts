import { invoke } from '@tauri-apps/api/core';

type Project = { path: string; name: string };
type File = { path: string; status: string };
type Summary = { files: File[]; remote: boolean; outgoing: boolean; identity: boolean };

type Actions = {
  clone: () => void;
  import: () => void;
  full: () => void;
  remove: (path: string) => Promise<void>;
};

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function button(text: string, action: () => void) {
  const node = element('button', text);
  node.type = 'button';
  node.onclick = action;
  return node;
}

function field(label: string, value = '', type = 'text') {
  const row = element('label', label);
  const input = element('input');
  input.type = type;
  input.value = value;
  row.append(input);
  return { row, input };
}

function modal(title: string) {
  const dialog = element('dialog');
  dialog.append(element('h2', title));
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  document.body.append(dialog);
  return dialog;
}

function explain(title: string, reason: unknown) {
  const dialog = modal(title);
  const raw = String(reason);
  const firstLine = raw.split('\n')[0];
  const plain = /^(Ci sono modifiche|Il branch|Completa|Non ho potuto|Invio non riuscito|I file sono cambiati)/.test(firstLine)
    ? firstLine : 'L’operazione si è fermata. Puoi consultare il dettaglio o riprovare dalla vista completa.';
  const details = element('details');
  details.append(element('summary', 'Dettaglio tecnico'), element('pre', raw));
  dialog.append(element('p', plain), details, button('Chiudi', () => dialog.close()));
  dialog.showModal();
}

const defaultMessage = 'Sync {data} {ora}';
const messageKey = 'minimal-commit-template';

function initialMessage() {
  const date = new Date();
  const pad = (number: number) => String(number).padStart(2, '0');
  const day = date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
  const time = pad(date.getHours()) + ':' + pad(date.getMinutes());
  return (localStorage.getItem(messageKey) ?? defaultMessage).replace(/\{data\}/g, day).replace(/\{ora\}/g, time);
}

export function showMinimal(host: HTMLElement, projects: Project[], actions: Actions) {
  host.replaceChildren();
  const header = element('div');
  header.className = 'minimal-header';
  const menu = element('details');
  menu.className = 'minimal-menu';
  const trigger = element('summary', '☰');
  trigger.setAttribute('aria-label', 'Menu');
  const menuItems = element('div');
  const choose = (name: string, callback: () => void) => button(name, () => {
    menu.open = false;
    callback();
  });
  menuItems.append(choose('Clona da URL…', actions.clone), choose('Importa repository…', actions.import),
    choose('Opzioni', showOptions), choose('Passa alla vista completa', actions.full));
  menu.append(trigger, menuItems);
  header.append(menu, element('h1', 'Repository'));
  const list = element('ul');
  const status = element('p');
  status.className = 'minimal-status';
  status.setAttribute('role', 'status');
  host.append(header, list, status);
  if (!projects.length) list.append(element('li', 'Apri il menu per importare o clonare un repository.'));

  for (const project of projects) {
    const row = element('li');
    const name = element('strong', project.name);
    name.title = project.path;
    const pull = button('Pull', () => void runPull());
    const push = button('Push', () => void showPush());
    pull.disabled = true;
    let busy = false;
    let hasRemote = false;
    row.append(name, pull, push);
    list.append(row);
    void invoke<Summary>('minimal_summary', { path: project.path }).then(snapshot => {
      hasRemote = snapshot.remote;
      if (!busy) pull.disabled = !hasRemote;
    }).catch(() => {});

    async function runPull() {
      if (busy) return;
      busy = true;
      pull.disabled = push.disabled = true;
      status.textContent = 'Ricezione modifiche…';
      try {
        await invoke('minimal_pull', { path: project.path });
        status.textContent = project.name + ' · Repository aggiornato.';
      } catch (error) {
        status.textContent = project.name + ' · Pull non riuscito.';
        explain('Pull non riuscito', error);
      } finally {
        busy = false;
        push.disabled = false;
        pull.disabled = !hasRemote;
      }
    }

    async function showPush() {
      if (busy) return;
      busy = true;
      push.disabled = true;
      try {
        const snapshot = await invoke<Summary>('minimal_summary', { path: project.path });
        if (!row.isConnected) return;
        hasRemote = snapshot.remote;
        pull.disabled = !hasRemote;
        pushDialog(project, snapshot, message => { status.textContent = project.name + ' · ' + message; });
      } catch (error) {
        explain('Impossibile aprire Push', error);
      } finally {
        push.disabled = false;
        busy = false;
      }
    }
  }

  function showOptions() {
    const dialog = modal('Opzioni');
    const selection = element('select');
    selection.setAttribute('aria-label', 'Repository');
    for (const project of projects) selection.append(new Option(project.name, project.path));
    const name = field('Nome nei commit');
    const email = field('Email nei commit', '', 'email');
    const template = field('Messaggio predefinito', localStorage.getItem(messageKey) ?? defaultMessage);
    const message = element('p');
    const save = button('Salva', () => void (async () => {
      try {
        if (name.input.value || email.input.value) {
          await invoke('minimal_identity', { path: selection.value, name: name.input.value, email: email.input.value });
        }
        localStorage.setItem(messageKey, template.input.value.trim() || defaultMessage);
        dialog.close();
      } catch (error) { message.textContent = String(error); }
    })());
    const remove = button('Rimuovi dall’elenco…', () => void (async () => {
      if (!selection.value || !window.confirm('Rimuovere il repository dall’elenco? I suoi file resteranno sul disco.')) return;
      try {
        await actions.remove(selection.value);
        dialog.close();
      } catch (error) { message.textContent = String(error); }
    })());
    selection.disabled = name.input.disabled = email.input.disabled = remove.disabled = !projects.length;
    dialog.append(selection, name.row, email.row, template.row, message, remove, button('Chiudi', () => dialog.close()), save);
    dialog.showModal();
  }
}

function pushDialog(project: Project, snapshot: Summary, report: (message: string) => void) {
  const dialog = modal('Push · ' + project.name);
  const details = element('details');
  details.append(element('summary', 'Mostra file · ' + snapshot.files.length));
  const checkboxes = snapshot.files.map(file => {
    const row = element('label');
    const input = element('input');
    input.type = 'checkbox';
    input.checked = true;
    row.append(input, ' ' + file.path + ' · ' + file.status);
    details.append(row);
    return { input, path: file.path };
  });
  const all = element('input');
  all.type = 'checkbox';
  all.checked = !!checkboxes.length;
  all.disabled = !checkboxes.length;
  const include = element('label');
  include.append(all, ' Includi tutti');
  const message = field('Messaggio', initialMessage());
  const name = field('Nome nei commit');
  const email = field('Email nei commit', '', 'email');
  const note = element('p');
  note.setAttribute('role', 'status');
  let saving = false;
  const cancel = button('Annulla', () => dialog.close());
  const confirm = button('Conferma', () => void save());
  const footer = element('div');
  footer.className = 'dialog-footer';
  footer.append(cancel, confirm);
  dialog.append(details, include, message.row, name.row, email.row, note, footer);
  if (!snapshot.files.length && !snapshot.outgoing) note.textContent = 'Nessuna modifica da inviare.';
  else if (!snapshot.remote) note.textContent = 'Il commit verrà salvato solo su questo computer.';
  const selected = () => checkboxes.filter(file => file.input.checked).map(file => file.path);
  function update() {
    const count = selected().length;
    all.checked = count > 0 && count === checkboxes.length;
    all.indeterminate = count > 0 && count < checkboxes.length;
    name.row.hidden = email.row.hidden = snapshot.identity || !count;
    message.input.disabled = !count || saving;
    for (const file of checkboxes) file.input.disabled = saving;
    all.disabled = !checkboxes.length || saving;
    confirm.disabled = saving || (count ? !message.input.value.trim() : !snapshot.outgoing);
    cancel.disabled = saving;
  }
  all.onchange = () => {
    for (const file of checkboxes) file.input.checked = all.checked;
    update();
  };
  for (const entry of checkboxes) entry.input.onchange = update;
  message.input.oninput = update;
  dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
  async function save() {
    if (confirm.disabled) return;
    saving = true;
    update();
    try {
      const files = selected();
      if (files.length && !snapshot.identity) {
        await invoke('minimal_identity', { path: project.path, name: name.input.value, email: email.input.value });
        snapshot.identity = true;
      }
      const result = await invoke<string>('minimal_push', { path: project.path, selected: files, message: message.input.value });
      report(result);
      dialog.close();
    } catch (error) {
      report('Push non riuscito.');
      dialog.close();
      explain('Push non riuscito', error);
    } finally {
      saving = false;
      update();
    }
  }
  update();
  dialog.showModal();
}
