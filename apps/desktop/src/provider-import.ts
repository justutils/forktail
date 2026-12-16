import { invoke } from '@tauri-apps/api/core';
import { providerLogo } from './icons';

type ProviderKey = 'github' | 'bitbucket' | 'gitlab';
type Account = { provider: ProviderKey; source: string | null };
type Entry = { full_name: string; ssh_url: string; https_url: string; private: boolean; updated: string; imported: boolean };
type Listing = { repositories: Entry[]; warning: string | null };

const names: Record<ProviderKey, string> = { github: 'GitHub', bitbucket: 'Bitbucket', gitlab: 'GitLab' };
const saved = (key: string) => localStorage.getItem('provider-import:' + key);
const keep = (key: string, value: string) => localStorage.setItem('provider-import:' + key, value);
const dates = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short', year: 'numeric' });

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

function field(label: string, ...controls: Node[]) {
  const row = element('label', 'import-field');
  row.append(element('span', '', label), ...controls);
  return row;
}

/**
 * Dialog listing the repositories of a connected account, to clone and register several at once.
 * `onImported` receives the new project list and the first folder added, once, when something was imported.
 */
export function showProviderImport<P extends { path: string }>(groups: string[], openSettings: () => void, onImported: (projects: P[], first: string) => void) {
  const dialog = element('dialog', 'prompt-dialog provider-import');
  const body = element('div', 'import-body');
  dialog.append(element('h2', '', 'Importa da un provider'), body);
  document.body.append(dialog);
  let busy = false;
  let stop = false;
  let result: { projects: P[]; first: string } | undefined;
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  dialog.addEventListener('close', () => {
    stop = true;
    dialog.remove();
    if (result) onImported(result.projects, result.first);
  }, { once: true });
  dialog.showModal();
  body.append(element('p', 'form-text', 'Lettura degli account…'));

  void invoke<{ accounts: Account[] }>('read_accounts').then(({ accounts }) => {
    const connected = accounts.filter(account => account.source).map(account => account.provider);
    if (connected.length) return build(connected);
    const footer = element('div', 'dialog-footer');
    footer.append(button('Chiudi', () => dialog.close()), button('Apri Impostazioni', () => { dialog.close(); openSettings(); }, 'primary'));
    body.replaceChildren(element('p', 'form-text', 'Nessun account collegato. Inserisci un token in Impostazioni → Account.'), footer);
  }).catch(error => body.replaceChildren(element('p', 'branch-error', String(error))));

  function build(connected: ProviderKey[]) {
    let entries: Entry[] = [];
    let request = 0;
    const chosen = new Set<string>();
    /** Outcome of each clone, by repository. */
    const outcomes = new Map<string, { text: string; kind: 'busy' | 'done' | 'error' }>();

    const provider = element('select');
    provider.setAttribute('aria-label', 'Provider');
    for (const key of connected) provider.append(new Option(names[key], key));
    const previous = saved('provider') as ProviderKey | null;
    if (previous && connected.includes(previous)) provider.value = previous;
    const search = element('input');
    search.type = 'search';
    search.placeholder = 'Cerca…';
    search.setAttribute('aria-label', 'Cerca un repository');
    const onlyNew = element('input');
    onlyNew.type = 'checkbox';
    onlyNew.checked = saved('only-new') !== 'false';
    const toggle = element('span', 'switch');
    toggle.append(onlyNew, element('span'));
    const toggleLabel = element('label', 'import-only');
    toggleLabel.append(toggle, 'Solo non importati');
    const mark = element('span', 'provider');
    const tools = element('div', 'import-tools');
    tools.append(mark, provider, search, toggleLabel);

    const warning = element('p', 'form-warning');
    warning.hidden = true;
    const list = element('div', 'import-list');

    const destination = element('input');
    destination.placeholder = 'Percorso assoluto';
    destination.spellcheck = false;
    const message = element('p', 'branch-error');
    message.setAttribute('role', 'alert');
    const browse = button('Sfoglia…', () => void invoke<string | null>('choose_folder').then(folder => {
      if (folder) { destination.value = folder; update(); }
    }).catch(error => { message.textContent = String(error); }));
    const folderRow = element('div', 'folder');
    folderRow.append(destination, browse);
    const group = element('input');
    group.placeholder = 'Senza gruppo';
    group.setAttribute('list', 'import-groups');
    const options = element('datalist');
    options.id = 'import-groups';
    options.append(...groups.map(name => new Option(name, name)));
    const protocol = element('select');
    protocol.append(new Option('SSH (la tua chiave)', 'ssh'), new Option('HTTPS (credenziali salvate in Git)', 'https'));
    protocol.value = saved('protocol') === 'https' ? 'https' : 'ssh';
    const settings = element('div', 'import-settings');
    settings.append(field('Cartella di destinazione', folderRow), field('Gruppo', group, options), field('Clona con', protocol));

    const cancel = button('Annulla', () => {
      if (busy) { stop = true; cancel.disabled = true; cancel.textContent = 'Mi fermo dopo questo…'; }
      else dialog.close();
    });
    const confirm = button('Clona e importa', () => void run(), 'primary');
    const follow = button('Aggiungi come remoti', () => void addRemote());
    follow.title = 'Registra i repository senza clonarli: pull request, pipeline e release tramite le API del provider.';
    const footer = element('div', 'dialog-footer');
    footer.append(cancel, follow, confirm);

    function visible() {
      const needle = search.value.trim().toLowerCase();
      return entries.filter(entry => (!onlyNew.checked || !entry.imported || outcomes.has(entry.full_name))
        && entry.full_name.toLowerCase().includes(needle));
    }

    function update() {
      confirm.textContent = chosen.size ? `Clona e importa ${chosen.size}` : 'Clona e importa';
      confirm.disabled = busy || !chosen.size || !destination.value.trim();
      follow.textContent = chosen.size ? `Aggiungi ${chosen.size} come remoti` : 'Aggiungi come remoti';
      follow.disabled = busy || !chosen.size;
      for (const control of [provider, destination, browse, group, protocol]) control.disabled = busy;
    }

    function draw() {
      const rows = visible().map(entry => {
        const row = element('label', 'import-row');
        const box = element('input');
        box.type = 'checkbox';
        box.checked = entry.imported || chosen.has(entry.full_name);
        box.disabled = entry.imported || busy;
        box.onchange = () => { if (box.checked) chosen.add(entry.full_name); else chosen.delete(entry.full_name); update(); };
        const name = element('span', 'import-name', entry.full_name);
        name.title = entry.full_name;
        const outcome = outcomes.get(entry.full_name);
        const date = new Date(entry.updated);
        const detail = element('small', 'import-detail' + (outcome ? ' ' + outcome.kind : ''), outcome?.text ?? [
          entry.imported ? 'già importato' : '',
          entry.private ? 'privato' : 'pubblico',
          Number.isNaN(date.getTime()) ? '' : dates.format(date),
        ].filter(Boolean).join(' · '));
        detail.title = detail.textContent ?? '';
        row.append(box, name, detail);
        return row;
      });
      const empty = !entries.length ? 'Nessun repository in questo account.'
        : onlyNew.checked && entries.every(entry => entry.imported) ? 'Sono già tutti importati.' : 'Nessun repository corrisponde.';
      list.replaceChildren(...(rows.length ? rows : [element('p', 'form-text', empty)]));
    }

    async function load() {
      const current = ++request;
      const key = provider.value as ProviderKey;
      keep('provider', key);
      mark.dataset.provider = names[key];
      mark.replaceChildren(providerLogo(names[key]));
      destination.value = saved('folder:' + key) ?? destination.value;
      entries = [];
      chosen.clear();
      outcomes.clear();
      message.textContent = '';
      warning.hidden = true;
      list.replaceChildren(element('p', 'form-text', `Lettura dei repository da ${names[key]}…`));
      update();
      try {
        const listing = await invoke<Listing>('list_provider_repositories', { provider: key });
        if (current !== request) return;
        entries = listing.repositories;
        warning.hidden = !listing.warning;
        warning.textContent = listing.warning ?? '';
        draw();
      } catch (error) {
        if (current !== request) return;
        list.replaceChildren(element('p', 'branch-error', String(error)));
      }
    }

    async function run() {
      if (busy) return;
      const queue = entries.filter(entry => chosen.has(entry.full_name));
      const folder = destination.value.trim();
      busy = true;
      stop = false;
      cancel.textContent = 'Interrompi';
      keep('folder:' + provider.value, folder);
      keep('protocol', protocol.value);
      for (const entry of queue) outcomes.set(entry.full_name, { text: 'In attesa', kind: 'busy' });
      update();
      let failed = 0;
      for (const entry of queue) {
        if (stop) { outcomes.delete(entry.full_name); continue; }
        outcomes.set(entry.full_name, { text: 'Clonazione…', kind: 'busy' });
        draw();
        try {
          const url = protocol.value === 'https' ? entry.https_url : entry.ssh_url;
          const [projects, path] = await invoke<[P[], string]>('clone_provider_repository', { url, folder, group: group.value });
          result = { projects, first: result?.first ?? path };
          entry.imported = true;
          chosen.delete(entry.full_name);
          outcomes.set(entry.full_name, { text: '✓ Importato', kind: 'done' });
        } catch (error) {
          failed++;
          outcomes.set(entry.full_name, { text: String(error), kind: 'error' });
        }
      }
      busy = false;
      cancel.disabled = false;
      cancel.textContent = 'Chiudi';
      message.textContent = failed ? (failed === 1 ? '1 repository non importato: ' : failed + ' repository non importati: ') + 'il motivo è nella sua riga.' : '';
      update();
      draw();
    }

    /** Registers the chosen repositories without cloning them. */
    async function addRemote() {
      if (busy) return;
      const queue = entries.filter(entry => chosen.has(entry.full_name));
      busy = true;
      message.textContent = '';
      update();
      try {
        const projects = await invoke<P[]>('add_remote_repositories', { urls: queue.map(entry => entry.https_url), group: group.value });
        const tail = '/' + queue[0].full_name.toLowerCase();
        const added = projects.find(project => project.path.startsWith('remote:') && project.path.toLowerCase().endsWith(tail));
        if (added) result = { projects, first: result?.first ?? added.path };
        for (const entry of queue) {
          entry.imported = true;
          chosen.delete(entry.full_name);
          outcomes.set(entry.full_name, { text: '☁ Aggiunto come remoto', kind: 'done' });
        }
      } catch (error) {
        message.textContent = String(error);
      }
      busy = false;
      cancel.textContent = 'Chiudi';
      update();
      draw();
    }

    provider.onchange = () => void load();
    search.oninput = draw;
    onlyNew.onchange = () => { keep('only-new', String(onlyNew.checked)); draw(); };
    destination.oninput = update;
    body.replaceChildren(tools, warning, list, settings, message, footer);
    void load();
  }
}
