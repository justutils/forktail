import { invoke } from '@tauri-apps/api/core';
import { backendText, errorText, t } from './i18n';
import { pullTerms, type PullProvider } from './pull-model';

type Draft = {
  source: string;
  sha: string;
  published: boolean;
  destination: string;
  branches: string[];
  title: string;
  repository: string;
  provider: PullProvider;
  blocked?: string | null;
};

/** `source` is the branch to open the pull request from; omit it for the current branch. */
export function showCreatePull(path: string, remote: string, provider: PullProvider, onCreated: (id: string) => void, source?: string) {
  const dialog = document.createElement('dialog');
  const heading = document.createElement('h2');
  heading.id = 'create-pull-title';
  dialog.setAttribute('aria-labelledby', heading.id);
  const form = document.createElement('form');
  const context = document.createElement('p');
  const destination = document.createElement('select');
  const title = document.createElement('input');
  title.required = true;
  title.maxLength = 250;
  const description = document.createElement('textarea');
  description.rows = 5;
  description.maxLength = 16_384;
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  status.textContent = t('pull.create.checking');
  const actions = document.createElement('div');
  actions.className = 'dialog-footer';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.textContent = t('pull.create.close');
  cancel.onclick = () => dialog.close();
  const submit = document.createElement('button');
  submit.type = 'submit';
  heading.textContent = submit.textContent = t('pull.create.title', { name: pullTerms(provider).name });
  submit.className = 'primary';
  const fields = document.createElement('fieldset');
  fields.className = 'create-pull-fields';
  fields.disabled = true;
  fields.append(field(t('pull.create.destination'), destination), field(t('pull.create.titleField'), title), field(t('pull.create.description'), description));
  actions.append(cancel, submit);
  form.append(context, fields, status, actions);
  dialog.append(heading, form);

  let draft: Draft | undefined;
  let busy = false;
  function updateSubmit() {
    submit.disabled = busy || !draft?.published || !!draft.blocked || !destination.value || !title.value.trim();
  }
  updateSubmit();
  title.oninput = updateSubmit;
  destination.onchange = updateSubmit;

  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  form.onsubmit = async event => {
    event.preventDefault();
    if (!draft || submit.disabled) return;
    busy = true;
    updateSubmit();
    cancel.disabled = true;
    fields.disabled = true;
    status.textContent = t('pull.create.creating');
    try {
      const id = await invoke<string>('collaboration_create_pull', {
        path, remote, draft: {
          source: draft.source, sha: draft.sha, repository: draft.repository, provider: draft.provider,
          destination: destination.value, title: title.value, description: description.value,
        },
      });
      dialog.close();
      onCreated(id);
    } catch (error) {
      status.textContent = errorText(error);
    } finally {
      busy = false;
      fields.disabled = false;
      cancel.disabled = false;
      updateSubmit();
    }
  };

  document.body.append(dialog);
  dialog.showModal();
  void invoke<Draft>('collaboration_prepare_pull', { path, remote, source }).then(result => {
    if (!dialog.open) return;
    draft = result;
    heading.textContent = submit.textContent = t('pull.create.title', { name: pullTerms(result.provider).name });
    context.textContent = t('pull.create.context', { repository: result.repository, source: result.source, sha: result.sha.slice(0, 8) });
    destination.replaceChildren(...result.branches.map(branch => new Option(branch)));
    destination.value = result.destination;
    title.value = result.title.slice(0, title.maxLength);
    fields.disabled = false;
    status.textContent = result.blocked ? backendText(result.blocked) : (result.published
      ? result.branches.length ? '' : t('pull.create.noBranches')
      : t('pull.create.notPublished'));
    updateSubmit();
  }).catch(error => {
    if (dialog.open) status.textContent = errorText(error);
  });
}

function field(label: string, input: HTMLElement) {
  const field = document.createElement('label');
  field.append(label, input);
  return field;
}
