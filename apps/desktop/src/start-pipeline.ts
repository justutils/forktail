import { invoke } from '@tauri-apps/api/core';
import { askForm } from './context-menu';
import { errorText, t } from './i18n';

type Provider = 'git_hub' | 'bitbucket' | 'git_lab';
type Branches = { target: string; branches: string[] };

export function showStartPipeline(path: string, remote: string, provider: Provider, onStarted: (branch: string, sentAt: number) => void) {
  const dialog = document.createElement('dialog');
  dialog.className = 'prompt-dialog form-dialog';
  const heading = document.createElement('h2');
  heading.textContent = t('pipeline.start.title');
  const form = document.createElement('form');
  const fields = document.createElement('fieldset');
  fields.className = 'create-pull-fields';
  fields.disabled = true;
  const branch = document.createElement('select');
  const workflow = document.createElement('input');
  workflow.required = provider === 'git_hub';
  workflow.maxLength = 200;
  if (provider === 'git_hub') workflow.placeholder = 'build.yml';
  const parameters = document.createElement('textarea');
  parameters.rows = 4;
  parameters.placeholder = t('pipeline.start.parametersPlaceholder');
  parameters.setAttribute('spellcheck', 'false');
  const parameterLabel = provider === 'bitbucket' ? t('pipeline.start.variables') : t('pipeline.start.inputs');
  fields.append(field(t('pipeline.start.branch'), branch));
  if (provider !== 'git_lab') {
    fields.append(field(provider === 'git_hub' ? t('pipeline.start.workflow') : t('pipeline.start.customPipeline'), workflow));
  }
  fields.append(field(parameterLabel, parameters));

  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  status.textContent = t('pipeline.start.loading');
  const footer = document.createElement('div');
  footer.className = 'dialog-footer';
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = t('pipeline.start.close');
  close.onclick = () => dialog.close();
  const submit = document.createElement('button');
  submit.className = 'primary';
  submit.textContent = t('pipeline.start.review');
  submit.disabled = true;
  footer.append(close, submit);
  form.append(heading, fields, status, footer);
  dialog.append(form);
  document.body.append(dialog);

  let target: string | undefined;
  let busy = false;
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  dialog.showModal();
  void invoke<Branches>('collaboration_pipeline_branches', { path, remote }).then(result => {
    if (!dialog.open) return;
    target = result.target;
    branch.replaceChildren(...result.branches.map(name => new Option(name)));
    fields.disabled = submit.disabled = result.branches.length === 0;
    status.textContent = result.branches.length ? result.target : t('pipeline.start.noBranches');
  }).catch(error => { status.textContent = errorText(error); });

  form.onsubmit = async event => {
    event.preventDefault();
    if (busy || !target || !branch.value) return;
    let input: Record<string, unknown>;
    try {
      const parsed = JSON.parse(parameters.value.trim() || '{}');
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
        || Object.values(parsed).some(value => !['boolean', 'number', 'string'].includes(typeof value))) {
        throw new Error('Invalid input');
      }
      input = parsed;
    } catch {
      status.textContent = t('pipeline.start.invalidJson');
      return;
    }
    const request = { target, branch: branch.value, workflow: workflow.value.trim(), parameters: input };
    const lines = [target, t('pipeline.start.line.branch', { value: request.branch })];
    if (request.workflow) lines.push(t('pipeline.start.line.workflow', { value: request.workflow }));
    if (Object.keys(input).length) lines.push(t('pipeline.start.line.parameters', { value: Object.keys(input).join(', ') }));
    if (!await askForm({ title: t('pipeline.start.confirm.title'), text: lines.join('\n'), confirm: t('pipeline.start.title') })
      || busy || !dialog.open) return;
    busy = fields.disabled = submit.disabled = close.disabled = true;
    status.textContent = t('pipeline.start.sending');
    const sentAt = Math.floor(Date.now() / 1000) * 1000;
    try {
      await invoke('collaboration_start_pipeline', { path, remote, request });
      dialog.close();
      onStarted(request.branch, sentAt);
    } catch (error) {
      status.textContent = errorText(error);
    } finally {
      busy = fields.disabled = submit.disabled = close.disabled = false;
    }
  };
}

function field(title: string, input: HTMLElement) {
  const label = document.createElement('label');
  label.append(title, input);
  return label;
}
