type Options = {
  /** Side of the panel where the handle sits. */
  edge: 'left' | 'right';
  key: string;
  min: number;
  /** Maximum width, computed when dragging starts so it follows the window size. */
  max: () => number;
  signal?: AbortSignal;
};

const step = 16;

/**
 * Adds a drag handle next to `panel` and remembers the chosen width.
 * The handle is a sibling, so it hides together with the panel through CSS.
 * Double-click restores the default width.
 */
export function makeResizable(panel: HTMLElement, options: Options) {
  const handle = document.createElement('div');
  handle.className = 'resize-handle';
  handle.setAttribute('role', 'separator');
  handle.setAttribute('aria-orientation', 'vertical');
  handle.setAttribute('aria-label', 'Ridimensiona pannello');
  handle.title = 'Trascina per ridimensionare · doppio clic per ripristinare';
  handle.tabIndex = 0;
  if (options.edge === 'right') panel.after(handle);
  else panel.before(handle);

  const storageKey = 'panel-width:' + options.key;
  const clamp = (width: number) => Math.round(Math.min(Math.max(width, options.min), Math.max(options.min, options.max())));
  const apply = (width: number | null) => {
    panel.style.flex = width === null ? '' : `0 0 ${width}px`;
    panel.style.width = width === null ? '' : `${width}px`;
  };
  const save = (width: number) => {
    apply(width);
    localStorage.setItem(storageKey, String(width));
  };
  const stored = Number(localStorage.getItem(storageKey));
  if (stored) apply(clamp(stored));

  const { signal } = options;
  let cancelDrag: (() => void) | undefined;
  handle.addEventListener('pointerdown', event => {
    if (cancelDrag || event.button !== 0) return;
    event.preventDefault();
    const start = event.clientX;
    const initial = panel.getBoundingClientRect().width;
    handle.setPointerCapture(event.pointerId);
    document.body.classList.add('resizing');
    const move = (next: PointerEvent) => {
      const delta = next.clientX - start;
      apply(clamp(options.edge === 'right' ? initial + delta : initial - delta));
    };
    const cleanup = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', stop);
      handle.removeEventListener('pointercancel', stop);
      handle.removeEventListener('lostpointercapture', stop);
      cancelDrag = undefined;
      document.body.classList.remove('resizing');
    };
    const stop = () => {
      cleanup();
      if (panel.isConnected) save(Math.round(panel.getBoundingClientRect().width));
    };
    cancelDrag = () => {
      cleanup();
      if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
    handle.addEventListener('lostpointercapture', stop);
  }, { signal });
  signal?.addEventListener('abort', () => cancelDrag?.(), { once: true });
  handle.addEventListener('dblclick', () => {
    localStorage.removeItem(storageKey);
    apply(null);
  }, { signal });
  handle.addEventListener('keydown', event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const grow = (event.key === 'ArrowRight') === (options.edge === 'right');
    save(clamp(panel.getBoundingClientRect().width + (grow ? step : -step)));
  }, { signal });
  return handle;
}
