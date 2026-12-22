import { invoke } from '@tauri-apps/api/core';
import { icon, type Icon } from './icons';
import { errorText, t } from './i18n';
import { settings } from './settings';
import { appendTokens, loadSyntax } from './syntax';

type FileContent = { kind: 'text' | 'binary' | 'too_large'; text: string; size: number };
/** `sha` picks the version of a commit; without it the file is the one in the worktree. */
type Source = { repo: string; file: string; sha?: string };

function textButton(label: string, glyph: Icon, hint: string, action: () => void) {
  const button = document.createElement('button');
  button.type = 'button';
  button.append(icon(glyph), label);
  button.title = hint;
  button.onclick = action;
  return button;
}

function editorButton({ repo, file }: Source, report: (text: string) => void) {
  const button = textButton(t('viewer.openEditor'), 'edit', t('viewer.openEditorHint'), () => {
    report('');
    button.disabled = true;
    void invoke('open_in_editor', { path: repo, file, command: settings().editor })
      .catch(error => report(errorText(error)))
      .finally(() => { button.disabled = false; });
  });
  return button;
}

/** «View file» and «Open in editor», shown next to a diff. */
export function fileActions(source: Source, report: (text: string) => void) {
  return [
    textButton(t('viewer.open'), 'file', t(source.sha ? 'viewer.openCommitHint' : 'viewer.openWorktreeHint'), () => openFileViewer(source)),
    editorButton(source, report),
  ];
}

/** The whole file, read-only. */
export function openFileViewer(source: Source) {
  const dialog = document.createElement('dialog');
  dialog.className = 'file-viewer';
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  const header = document.createElement('header');
  header.className = 'settings-header';
  const titles = document.createElement('div');
  const title = document.createElement('h2');
  title.textContent = source.file;
  const version = document.createElement('small');
  version.textContent = source.sha ? t('viewer.commit', { sha: source.sha.slice(0, 12) }) : t('viewer.worktree');
  titles.append(title, version);
  const message = document.createElement('p');
  message.setAttribute('role', 'status');
  message.textContent = t('common.loading');
  const report = (text: string) => { message.textContent = text; message.hidden = !text; };
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'icon-button';
  close.append(icon('close'));
  close.setAttribute('aria-label', t('common.close'));
  close.onclick = () => dialog.close();
  header.append(titles, editorButton(source, report), close);
  const body = document.createElement('div');
  body.className = 'file-viewer-body';
  body.tabIndex = 0;
  body.setAttribute('aria-label', source.file);
  dialog.append(header, message, body);
  document.body.append(dialog);
  dialog.showModal();

  async function load() {
    const content = await invoke<FileContent>('read_file', { path: source.repo, file: source.file, sha: source.sha });
    if (content.kind !== 'text') {
      report(t(content.kind === 'binary' ? 'viewer.binary' : 'viewer.tooLarge'));
      return;
    }
    if (!content.text) { report(t('viewer.empty')); return; }
    report('');
    const text = content.text.replace(/\r\n/g, '\n').replace(/\n$/, '');
    const count = text.split('\n').length;
    const numbers = document.createElement('pre');
    numbers.className = 'file-viewer-numbers';
    numbers.setAttribute('aria-hidden', 'true');
    numbers.textContent = Array.from({ length: count }, (_, index) => index + 1).join('\n');
    const code = document.createElement('pre');
    code.className = 'file-viewer-code';
    code.textContent = text;
    body.replaceChildren(numbers, code);
    // Arrow and page keys scroll the file at once.
    body.focus();
    const lines = (await loadSyntax(source.file))?.(text);
    if (!lines || !dialog.isConnected) return;
    const colored = document.createDocumentFragment();
    lines.forEach((tokens, index) => {
      if (index) colored.append('\n');
      appendTokens(colored, tokens);
    });
    code.replaceChildren(colored);
  }
  void load().catch(error => report(errorText(error)));
}
