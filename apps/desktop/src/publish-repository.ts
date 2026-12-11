import { invoke } from '@tauri-apps/api/core';

type Destination = { key: string; name: string; namespace_id?: number };
type Destinations = {
  account: string; identity: string; branch: string; sha: string; destinations: Destination[];
};
type Result = { url: string; linked: boolean; pushed: boolean; message: string };

export function showPublishRepository(path: string) {
  const dialog = document.createElement('dialog');
  dialog.className = 'prompt-dialog form-dialog remotes-dialog';
  const heading = document.createElement('h2');
  heading.textContent = 'Pubblica repository';
  const form = document.createElement('form');
  const fields = document.createElement('fieldset');
  fields.className = 'create-pull-fields';
  const provider = newSelect([['', 'Scegli un provider'], ['github', 'GitHub'], ['bitbucket', 'Bitbucket Cloud'], ['gitlab', 'GitLab.com']]);
  const owner = newSelect([]);
  const project = newSelect([]);
  const name = document.createElement('input');
  name.required = true;
  name.pattern = '[A-Za-z0-9_\\-]+';
  name.maxLength = 100;
  name.value = (path.split(/[\\/]/).filter(Boolean).pop() ?? '').replace(/[^A-Za-z0-9_-]/g, '-');
  const description = document.createElement('input');
  description.maxLength = 200;
  const visibility = newSelect([['private', 'Privato'], ['public', 'Pubblico']]);
  const protocol = newSelect([['ssh', 'SSH'], ['https', 'HTTPS']]);
  const account = document.createElement('p');
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  const summary = document.createElement('div');
  const actions = document.createElement('div');
  actions.className = 'dialog-footer';
  const cancel = button('Chiudi', () => dialog.close());
  const configure = button('Configura account', () => {
    dialog.close();
    document.dispatchEvent(new CustomEvent('open-settings', { detail: 'account' }));
  });
  const retry = button('Riprova il push');
  retry.hidden = true;
  const back = button('Indietro', () => showSummary(false));
  const submit = button('Rivedi dati');
  submit.type = 'submit';
  submit.className = 'primary';
  const projectField = field('Progetto Bitbucket', project);
  const ownerField = field('Account o organizzazione', owner);
  fields.append(field('Provider', provider), account, ownerField, projectField, field('Nome', name),
    field('Descrizione', description), field('Visibilità', visibility), field('Protocollo Git', protocol));
  actions.append(configure, cancel, back, retry, submit);
  form.append(fields, summary, status, actions);
  dialog.append(heading, form);
  document.body.append(dialog);

  let destinations: Destinations | undefined;
  let revision = 0;
  let confirmed = false;
  let busy = false;
  let done = false;
  dialog.addEventListener('close', () => { revision++; dialog.remove(); }, { once: true });
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  provider.onchange = () => void loadProvider();
  owner.onchange = () => void loadProjects();
  fields.oninput = update;
  showSummary(false);
  update();
  dialog.showModal();

  function settingsLink(visible: boolean) {
    configure.hidden = !visible;
  }

  function update() {
    const bitbucket = provider.value === 'bitbucket';
    projectField.hidden = !bitbucket;
    if (bitbucket) name.value = name.value.toLowerCase();
    submit.disabled = busy || !destinations || !owner.value || (bitbucket && !project.value) || !name.value;
  }

  async function loadProvider() {
    const request = ++revision;
    const selected = provider.value;
    destinations = undefined;
    project.replaceChildren();
    owner.replaceChildren();
    ownerField.firstChild!.textContent = selected === 'bitbucket' ? 'Workspace' : selected === 'gitlab' ? 'Namespace GitLab' : 'Account o organizzazione';
    account.textContent = '';
    settingsLink(false);
    update();
    status.textContent = selected ? 'Verifica dell’account…' : '';
    if (!selected) return;
    try {
      const result = await invoke<Destinations>('publication_destinations', { path, provider: selected });
      if (request !== revision) return;
      destinations = result;
      account.textContent = 'Account collegato · ' + result.account;
      owner.replaceChildren(new Option('Scegli una destinazione', ''), ...options(result.destinations));
      status.textContent = result.destinations.length ? '' : 'Nessuna destinazione disponibile.';
    } catch (error) {
      if (request !== revision) return;
      status.textContent = String(error);
      settingsLink(true);
    } finally {
      if (request === revision) update();
    }
  }

  async function loadProjects() {
    if (provider.value !== 'bitbucket') return;
    const request = ++revision;
    project.replaceChildren();
    update();
    status.textContent = owner.value ? 'Caricamento dei progetti…' : '';
    if (!owner.value) return;
    try {
      const projects = await invoke<Destination[]>('publication_projects', { owner: owner.value });
      if (request !== revision) return;
      project.replaceChildren(new Option('Scegli un progetto', ''), ...options(projects));
      status.textContent = projects.length ? '' : 'Nessun progetto disponibile nel workspace.';
    } catch (error) {
      if (request === revision) status.textContent = String(error);
    } finally {
      if (request === revision) update();
    }
  }

  function showSummary(show: boolean) {
    confirmed = show;
    fields.hidden = show;
    fields.disabled = show;
    back.hidden = !show;
    summary.hidden = !show;
    submit.textContent = show ? 'Crea e pubblica' : 'Rivedi dati';
    status.textContent = '';
    if (show) back.focus();
  }

  form.onsubmit = async event => {
    event.preventDefault();
    if (busy || done || submit.disabled || !destinations) return;
    const bitbucket = provider.value === 'bitbucket';
    const host = bitbucket ? 'bitbucket.org' : provider.value === 'gitlab' ? 'gitlab.com' : 'github.com';
    const target = owner.value + '/' + name.value;
    const ssh = protocol.value === 'ssh';
    const url = (ssh ? 'git@' + host + ':' : 'https://' + host + '/') + target + '.git';
    const draft = {
      provider: provider.value, identity: destinations.identity, owner: owner.value, project: project.value,
      namespace_id: destinations.destinations.find(item => item.key === owner.value)?.namespace_id,
      name: name.value, description: description.value, private: visibility.value === 'private', ssh,
      branch: destinations.branch, sha: destinations.sha,
    };
    if (!confirmed) {
      const items = [
        ['Provider', provider.selectedOptions[0].text], ['Account', destinations.account],
        ['Destinazione', target], ['Visibilità', visibility.selectedOptions[0].text],
        ['Branch', draft.branch + ' · ' + draft.sha.slice(0, 8)], ['Remoto origin', url],
      ];
      if (bitbucket) items.splice(3, 0, ['Progetto', project.selectedOptions[0].text]);
      if (draft.description) items.push(['Descrizione', draft.description]);
      const list = document.createElement('dl');
      for (const [label, value] of items) {
        const term = document.createElement('dt');
        const detail = document.createElement('dd');
        term.textContent = label;
        detail.textContent = value;
        list.append(term, detail);
      }
      summary.replaceChildren(list);
      showSummary(true);
      return;
    }
    busy = true;
    back.disabled = cancel.disabled = true;
    update();
    status.textContent = 'Creazione del remoto e pubblicazione…';
    try {
      const result = await invoke<Result>('publish_repository', { path, draft });
      done = true;
      back.hidden = submit.hidden = true;
      status.textContent = result.message + (!result.linked && result.url ? ' ' + result.url : '');
      if (result.linked) document.dispatchEvent(new Event('remotes-changed'));
      if (result.pushed) document.dispatchEvent(new CustomEvent('git-operation', { detail: path }));
      if (result.linked && !result.pushed) {
        retry.hidden = false;
        retry.onclick = async () => {
          if (busy) return;
          busy = retry.disabled = cancel.disabled = true;
          status.textContent = 'Push in corso…';
          try {
            await invoke('retry_publication_push', { path, url: result.url, branch: draft.branch, sha: draft.sha });
            retry.hidden = true;
            status.textContent = 'Branch ' + draft.branch + ' pubblicato.';
            document.dispatchEvent(new CustomEvent('git-operation', { detail: path }));
          } catch (error) {
            status.textContent = String(error);
          } finally {
            busy = retry.disabled = cancel.disabled = false;
          }
        };
      }
    } catch (error) {
      status.textContent = String(error);
    } finally {
      busy = false;
      back.disabled = cancel.disabled = false;
      update();
    }
  };
}

function options(destinations: Destination[]) {
  return destinations.map(item => new Option(item.name === item.key ? item.name : item.name + ' · ' + item.key, item.key));
}

function newSelect(items: string[][]) {
  const select = document.createElement('select');
  select.append(...items.map(([value, name]) => new Option(name, value)));
  return select;
}

function field(label: string, input: HTMLElement) {
  const row = document.createElement('label');
  row.append(label, input);
  return row;
}

function button(label: string, click?: () => void) {
  const control = document.createElement('button');
  control.type = 'button';
  control.textContent = label;
  if (click) control.onclick = click;
  return control;
}
