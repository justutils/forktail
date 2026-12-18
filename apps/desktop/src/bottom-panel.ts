import { icon } from './icons';
import { t } from './i18n';

/** What the bottom panel shows: the Git output log or a terminal/agent session. */
export type PanelView = 'output' | 'terminal';

const minHeight = 120;
let view: PanelView = localStorage.getItem('panel-view') === 'terminal' ? 'terminal' : 'output';
let open = localStorage.getItem('panel-open') === 'true';
const listeners = new Set<() => void>();

const byId = (id: string) => document.getElementById(id)!;

export function panelView() {
  return view;
}

export function panelOpen() {
  return open;
}

export function onPanelChange(listener: () => void) {
  listeners.add(listener);
}

export function showPanel(next: PanelView) {
  view = next;
  open = true;
  apply();
}

export function closePanel() {
  open = false;
  apply();
}

/** Opens `next`, or collapses the panel when `next` is already showing. */
export function togglePanel(next: PanelView = view) {
  if (open && view === next) closePanel();
  else showPanel(next);
}

function maxHeight() {
  return Math.max(minHeight, window.innerHeight - 220);
}

function setHeight(height: number, save = true) {
  const value = Math.round(Math.min(maxHeight(), Math.max(minHeight, height)));
  byId('panel-body').style.height = value + 'px';
  if (save) localStorage.setItem('panel-height', String(value));
}

function apply() {
  const body = byId('panel-body');
  body.hidden = !open;
  byId('full-footer').classList.toggle('open', open);
  byId('git-output').hidden = view !== 'output';
  byId('terminal').hidden = view !== 'terminal';
  const output = byId('output-tab');
  output.setAttribute('aria-selected', String(open && view === 'output'));
  const toggle = byId('panel-toggle');
  toggle.replaceChildren(icon(open ? 'down' : 'up'));
  toggle.setAttribute('aria-label', t(open ? 'app.panel.close' : 'app.panel.open'));
  localStorage.setItem('panel-view', view);
  localStorage.setItem('panel-open', String(open));
  for (const listener of listeners) listener();
}

export function setupPanel() {
  setHeight(Number(localStorage.getItem('panel-height')) || 260, false);
  byId('output-tab').onclick = () => togglePanel('output');
  byId('git-output-recent').onclick = () => showPanel('output');
  byId('panel-toggle').onclick = () => togglePanel();
  document.addEventListener('keydown', event => {
    if (event.ctrlKey && (event.key === '`' || event.code === 'Backquote')) {
      event.preventDefault();
      togglePanel();
    }
  });

  const handle = byId('panel-resize');
  handle.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    event.preventDefault();
    if (!open) showPanel(view);
    const start = event.clientY;
    const initial = byId('panel-body').getBoundingClientRect().height;
    try { handle.setPointerCapture(event.pointerId); } catch { /* pointer already gone */ }
    document.body.classList.add('resizing-rows');
    const move = (next: PointerEvent) => setHeight(initial + start - next.clientY, false);
    const stop = () => {
      handle.removeEventListener('pointermove', move);
      document.body.classList.remove('resizing-rows');
      setHeight(byId('panel-body').getBoundingClientRect().height);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', stop, { once: true });
    handle.addEventListener('pointercancel', stop, { once: true });
  });
  handle.addEventListener('dblclick', () => { localStorage.removeItem('panel-height'); setHeight(260); });
  handle.addEventListener('keydown', event => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    setHeight(byId('panel-body').getBoundingClientRect().height + (event.key === 'ArrowUp' ? 24 : -24));
  });
  window.addEventListener('resize', () => { if (open) setHeight(byId('panel-body').getBoundingClientRect().height, false); });
  apply();
}
