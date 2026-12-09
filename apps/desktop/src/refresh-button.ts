import { icon } from './icons';

/** The one "refresh" control of the app: an icon button, never a text label. */
export function refreshButton(label: string, action?: (event?: MouseEvent) => void) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'icon-button refresh-button';
  button.append(icon('fetch'));
  button.title = label;
  button.setAttribute('aria-label', label);
  if (action) button.onclick = event => action(event);
  return button;
}
