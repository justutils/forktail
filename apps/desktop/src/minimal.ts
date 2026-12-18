import { invoke } from '@tauri-apps/api/core';
import { statusFromLabel, syncSheet } from './sync-sheet';
import { icon } from './icons';
import { backendText, currentLanguage, errorText, t } from './i18n';
import { decodeMessage } from './i18n/core.ts';

type Project = { path: string; name: string };
type File = { path: string; status: string };
type Summary = { files: File[]; remote: boolean; outgoing: boolean; identity: boolean };
type SyncStatus = { ahead: number; behind: number };

type Actions = {
  /** Repositories whose folder is gone. */
  missing: ReadonlySet<string>;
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

/** Arrow icon button with a count badge, like the sync buttons of the full view. */
function syncButton(glyph: 'pull' | 'push', label: string, action: () => void) {
  const node = button('', action);
  node.className = 'sync-button minimal-sync';
  node.setAttribute('aria-label', label);
  node.title = label;
  const count = element('span');
  count.className = 'sync-count';
  node.append(icon(glyph), count);
  return { node, count };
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
  const raw = errorText(reason);
  // A message the backend wrote itself (coded) is readable as it is; anything else is git's own output.
  const coded = decodeMessage(reason instanceof Error ? reason.message : String(reason)) !== null;
  const plain = coded ? raw.split('\n')[0] : t('minimal.explain.generic');
  const details = element('details');
  details.append(element('summary', t('minimal.explain.details')), element('pre', raw));
  dialog.append(element('p', plain), details, button(t('minimal.close'), () => dialog.close()));
  dialog.showModal();
}

// The template tokens are written in the interface language ({data} {ora} in Italian) but are understood in either.
const defaultMessage = t('minimal.defaultMessage', currentLanguage() === 'it' ? { date: '{data}', time: '{ora}' } : { date: '{date}', time: '{time}' });
const messageKey = 'minimal-commit-template';

function initialMessage() {
  const date = new Date();
  const pad = (number: number) => String(number).padStart(2, '0');
  const day = date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
  const time = pad(date.getHours()) + ':' + pad(date.getMinutes());
  // The tokens are accepted in either language, whichever one the saved template was written in.
  return (localStorage.getItem(messageKey) ?? defaultMessage).replace(/\{(data|date)\}/g, day).replace(/\{(ora|time)\}/g, time);
}

export function showMinimal(host: HTMLElement, projects: Project[], actions: Actions) {
  host.replaceChildren();
  const header = element('div');
  header.className = 'minimal-header';
  const menu = element('details');
  menu.className = 'minimal-menu';
  const trigger = element('summary', '☰');
  trigger.setAttribute('aria-label', t('minimal.menu.label'));
  const menuItems = element('div');
  const choose = (name: string, callback: () => void) => button(name, () => {
    menu.open = false;
    callback();
  });
  menuItems.append(choose(t('minimal.menu.clone'), actions.clone), choose(t('minimal.menu.import'), actions.import),
    choose(t('minimal.menu.options'), showOptions), choose(t('minimal.menu.full'), actions.full));
  menu.append(trigger, menuItems);
  header.append(menu, element('h1', t('minimal.title')));
  const list = element('ul');
  const status = element('p');
  status.className = 'minimal-status';
  status.setAttribute('role', 'status');
  host.append(header, list, status);
  if (!projects.length) list.append(element('li', t('minimal.empty')));

  const gone = actions.missing;
  for (const project of projects) {
    const row = element('li');
    const name = element('strong', project.name);
    name.title = project.path;
    if (gone.has(project.path)) {
      const mark = element('span');
      mark.className = 'missing-mark';
      mark.append(icon('alert'), t('minimal.missing'));
      row.append(name, mark);
      list.append(row);
      continue;
    }
    const pullButton = syncButton('pull', 'Pull', () => void runPull());
    const pushButton = syncButton('push', 'Push', () => void showPush());
    const pull = pullButton.node;
    const push = pushButton.node;
    pull.disabled = true;
    let busy = false;
    let hasRemote = false;
    const actions = element('span');
    actions.className = 'minimal-actions';
    actions.append(pull, push);
    row.append(name, actions);
    list.append(row);
    void refresh();

    /** Badges: commits to receive (as of the last fetch), and files plus commits to send. */
    async function refresh() {
      try {
        const [snapshot, sync] = await Promise.all([
          invoke<Summary>('minimal_summary', { path: project.path }),
          invoke<SyncStatus>('read_sync_status', { path: project.path }).catch(() => ({ ahead: 0, behind: 0 })),
        ]);
        if (!row.isConnected) return;
        hasRemote = snapshot.remote;
        if (!busy) pull.disabled = !hasRemote;
        const files = snapshot.files.length;
        pullButton.count.textContent = sync.behind ? String(sync.behind) : '';
        pull.title = sync.behind ? t('minimal.pull.incoming', { count: sync.behind }) : 'Pull';
        const outgoing = files + sync.ahead;
        pushButton.count.textContent = outgoing ? String(outgoing) : '';
        push.title = ['Push', ...(files ? [t('minimal.push.files', { count: files })] : []), ...(sync.ahead ? [t('minimal.push.commits', { count: sync.ahead })] : [])].join(' · ');
      } catch {
        // The row keeps its buttons; errors show up when the user acts.
      }
    }

    async function runPull() {
      if (busy) return;
      busy = true;
      pull.disabled = push.disabled = true;
      status.textContent = t('minimal.pull.running');
      try {
        await invoke('minimal_pull', { path: project.path });
        status.textContent = t('minimal.pull.done', { name: project.name });
      } catch (error) {
        status.textContent = t('minimal.pull.failedStatus', { name: project.name });
        explain(t('minimal.pull.failedTitle'), error);
      } finally {
        busy = false;
        push.disabled = false;
        pull.disabled = !hasRemote;
        void refresh();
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
        pushDialog(project, snapshot, message => { status.textContent = project.name + ' · ' + message; void refresh(); });
      } catch (error) {
        explain(t('minimal.push.openFailed'), error);
      } finally {
        push.disabled = false;
        busy = false;
      }
    }
  }

  function showOptions() {
    const dialog = modal(t('minimal.options.title'));
    const selection = element('select');
    selection.setAttribute('aria-label', t('minimal.options.repository'));
    for (const project of projects) selection.append(new Option(project.name, project.path));
    const name = field(t('minimal.options.name'));
    const email = field(t('minimal.options.email'), '', 'email');
    const template = field(t('minimal.options.template'), localStorage.getItem(messageKey) ?? defaultMessage);
    const message = element('p');
    const save = button(t('minimal.options.save'), () => void (async () => {
      try {
        if (name.input.value || email.input.value) {
          await invoke('minimal_identity', { path: selection.value, name: name.input.value, email: email.input.value });
        }
        localStorage.setItem(messageKey, template.input.value.trim() || defaultMessage);
        dialog.close();
      } catch (error) { message.textContent = errorText(error); }
    })());
    const remove = button(t('minimal.options.remove'), () => void (async () => {
      if (!selection.value || !window.confirm(t('minimal.options.removeConfirm'))) return;
      try {
        await actions.remove(selection.value);
        dialog.close();
      } catch (error) { message.textContent = errorText(error); }
    })());
    selection.disabled = name.input.disabled = email.input.disabled = remove.disabled = !projects.length;
    dialog.append(selection, name.row, email.row, template.row, message, remove, button(t('minimal.close'), () => dialog.close()), save);
    dialog.showModal();
  }
}

function pushDialog(project: Project, snapshot: Summary, report: (message: string) => void) {
  const sheet = syncSheet({
    kind: 'push',
    title: 'Push · ' + project.name,
    subtitle: snapshot.remote ? t('minimal.push.subtitle.remote') : t('minimal.push.subtitle.local'),
    listTitle: t('minimal.push.listTitle'),
    files: snapshot.files.map(file => ({ path: file.path, status: statusFromLabel(file.status) })),
    empty: snapshot.outgoing ? t('minimal.push.empty.outgoing') : t('minimal.push.empty.none'),
    selectable: true,
    collapsed: true,
    confirmLabel: t('minimal.push.confirm'),
  });
  const message = field(t('minimal.push.message'), initialMessage());
  const name = field(t('minimal.options.name'));
  const email = field(t('minimal.options.email'), '', 'email');
  sheet.body.append(message.row, name.row, email.row);
  if (!snapshot.remote && (snapshot.files.length || snapshot.outgoing)) sheet.note.textContent = t('minimal.push.localNote');
  let saving = false;
  function update() {
    const count = sheet.selected().length;
    name.row.hidden = email.row.hidden = snapshot.identity || !count;
    message.input.disabled = !count || saving;
    sheet.confirm.disabled = saving || (count ? !message.input.value.trim() : !snapshot.outgoing);
  }
  sheet.dialog.addEventListener('selection-change', update);
  message.input.oninput = update;
  sheet.confirm.onclick = () => void save();
  async function save() {
    if (sheet.confirm.disabled) return;
    saving = true;
    sheet.setBusy(true);
    update();
    try {
      const files = sheet.selected();
      if (files.length && !snapshot.identity) {
        await invoke('minimal_identity', { path: project.path, name: name.input.value, email: email.input.value });
        snapshot.identity = true;
      }
      const result = await invoke<string>('minimal_push', { path: project.path, selected: files, message: message.input.value });
      report(backendText(result));
      sheet.setBusy(false);
      sheet.dialog.close();
    } catch (error) {
      report(t('minimal.push.failedStatus'));
      sheet.setBusy(false);
      sheet.dialog.close();
      explain(t('minimal.push.failedTitle'), error);
    } finally {
      saving = false;
      update();
    }
  }
  update();
  sheet.show();
}
