import { invoke } from '@tauri-apps/api/core';
import { backendText, errorText, t } from './i18n';

type Destination = { key: string; name: string; namespace_id?: number };
type Destinations = {
  account: string; identity: string; branch: string; sha: string; destinations: Destination[];
};
type Result = { url: string; linked: boolean; pushed: boolean; message: string };

export function showPublishRepository(path: string) {
  const dialog = document.createElement('dialog');
  dialog.className = 'prompt-dialog form-dialog remotes-dialog';
  const heading = document.createElement('h2');
  heading.textContent = t('publish.title');
  const form = document.createElement('form');
  const fields = document.createElement('fieldset');
  fields.className = 'create-pull-fields';
  const provider = newSelect([['', t('publish.chooseProvider')], ['github', 'GitHub'], ['bitbucket', 'Bitbucket Cloud'], ['gitlab', 'GitLab.com']]);
  const owner = newSelect([]);
  const project = newSelect([]);
  const name = document.createElement('input');
  name.required = true;
  name.pattern = '[A-Za-z0-9_\\-]+';
  name.maxLength = 100;
  name.value = (path.split(/[\\/]/).filter(Boolean).pop() ?? '').replace(/[^A-Za-z0-9_-]/g, '-');
  const description = document.createElement('input');
  description.maxLength = 200;
  const visibility = newSelect([['private', t('visibility.private')], ['public', t('visibility.public')]]);
  const protocol = newSelect([['ssh', 'SSH'], ['https', 'HTTPS']]);
  const account = document.createElement('p');
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  const summary = document.createElement('div');
  const actions = document.createElement('div');
  actions.className = 'dialog-footer';
  const cancel = button(t('common.close'), () => dialog.close());
  const configure = button(t('account.configure'), () => {
    dialog.close();
    document.dispatchEvent(new CustomEvent('open-settings', { detail: 'account' }));
  });
  const retry = button(t('publish.retry'));
  retry.hidden = true;
  const back = button(t('common.back'), () => showSummary(false));
  const submit = button(t('publish.review'));
  submit.type = 'submit';
  submit.className = 'primary';
  const projectField = field(t('publish.field.bitbucketProject'), project);
  const ownerField = field(t('publish.field.owner'), owner);
  fields.append(field(t('publish.field.provider'), provider), account, ownerField, projectField, field(t('publish.field.name'), name),
    field(t('publish.field.description'), description), field(t('publish.field.visibility'), visibility), field(t('publish.field.protocol'), protocol));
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
    ownerField.firstChild!.textContent = selected === 'bitbucket' ? t('publish.field.workspace') : selected === 'gitlab' ? t('publish.field.gitlabNamespace') : t('publish.field.owner');
    account.textContent = '';
    settingsLink(false);
    update();
    status.textContent = selected ? t('publish.checking') : '';
    if (!selected) return;
    try {
      const result = await invoke<Destinations>('publication_destinations', { path, provider: selected });
      if (request !== revision) return;
      destinations = result;
      account.textContent = t('publish.account', { account: result.account });
      owner.replaceChildren(new Option(t('publish.chooseDestination'), ''), ...options(result.destinations));
      status.textContent = result.destinations.length ? '' : t('publish.noDestination');
    } catch (error) {
      if (request !== revision) return;
      status.textContent = errorText(error);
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
    status.textContent = owner.value ? t('publish.loadingProjects') : '';
    if (!owner.value) return;
    try {
      const projects = await invoke<Destination[]>('publication_projects', { owner: owner.value });
      if (request !== revision) return;
      project.replaceChildren(new Option(t('publish.chooseProject'), ''), ...options(projects));
      status.textContent = projects.length ? '' : t('publish.noProjects');
    } catch (error) {
      if (request === revision) status.textContent = errorText(error);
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
    submit.textContent = show ? t('publish.submit') : t('publish.review');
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
        [t('publish.field.provider'), provider.selectedOptions[0].text], [t('publish.summary.account'), destinations.account],
        [t('publish.summary.destination'), target], [t('publish.field.visibility'), visibility.selectedOptions[0].text],
        [t('publish.summary.branch'), draft.branch + ' · ' + draft.sha.slice(0, 8)], [t('publish.summary.remote'), url],
      ];
      if (bitbucket) items.splice(3, 0, [t('publish.summary.project'), project.selectedOptions[0].text]);
      if (draft.description) items.push([t('publish.field.description'), draft.description]);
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
    status.textContent = t('publish.creating');
    try {
      const result = await invoke<Result>('publish_repository', { path, draft });
      done = true;
      back.hidden = submit.hidden = true;
      status.textContent = backendText(result.message) + (!result.linked && result.url ? ' ' + result.url : '');
      if (result.linked) document.dispatchEvent(new Event('remotes-changed'));
      if (result.pushed) document.dispatchEvent(new CustomEvent('git-operation', { detail: path }));
      if (result.linked && !result.pushed) {
        retry.hidden = false;
        retry.onclick = async () => {
          if (busy) return;
          busy = retry.disabled = cancel.disabled = true;
          status.textContent = t('publish.pushing');
          try {
            await invoke('retry_publication_push', { path, url: result.url, branch: draft.branch, sha: draft.sha });
            retry.hidden = true;
            status.textContent = t('publish.published', { branch: draft.branch });
            document.dispatchEvent(new CustomEvent('git-operation', { detail: path }));
          } catch (error) {
            status.textContent = errorText(error);
          } finally {
            busy = retry.disabled = cancel.disabled = false;
          }
        };
      }
    } catch (error) {
      status.textContent = errorText(error);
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
