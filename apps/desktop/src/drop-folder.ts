import { getCurrentWebview } from '@tauri-apps/api/webview';
import { t } from './i18n';

/** Shows a drop target while folders are dragged over the window and hands over their paths. */
export function acceptDroppedFolders(onDrop: (paths: string[]) => void) {
  const overlay = document.createElement('div');
  overlay.id = 'drop-overlay';
  overlay.hidden = true;
  const label = document.createElement('p');
  label.textContent = t('app.drop.label');
  overlay.append(label);
  document.body.append(overlay);
  void getCurrentWebview().onDragDropEvent(({ payload }) => {
    // Dragging text or elements inside the window carries no paths.
    if (payload.type === 'enter') overlay.hidden = !payload.paths.length;
    else if (payload.type === 'leave') overlay.hidden = true;
    else if (payload.type === 'drop') {
      overlay.hidden = true;
      if (payload.paths.length) onDrop(payload.paths);
    }
  });
}
