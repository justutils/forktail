import { invoke } from '@tauri-apps/api/core';
import { icon } from './icons';
import { errorText, t } from './i18n';

const report = (error: unknown) => document.dispatchEvent(new CustomEvent('app-error', { detail: errorText(error) }));

export function openFolder(path: string) {
  return invoke('open_repository_folder', { path }).catch(report);
}

function iconButton(glyph: 'folder' | 'copy', label: string, action: () => void) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'icon-button path-action';
  button.append(icon(glyph));
  button.title = label;
  button.setAttribute('aria-label', label);
  button.onclick = action;
  return button;
}

/** Open-in-file-manager and copy-path buttons for a repository folder. */
export function folderActions(path: string) {
  const copy = iconButton('copy', t('app.path.copy'), () => {
    void navigator.clipboard.writeText(path).then(() => {
      copy.title = t('app.path.copied');
      window.setTimeout(() => { copy.title = t('app.path.copy'); }, 1500);
    }).catch(report);
  });
  return [iconButton('folder', t('app.path.reveal'), () => void openFolder(path)), copy];
}
