import { icon, type Icon } from './icons';
import { t } from './i18n';

export type MenuItem =
  | { separator: true }
  | { label: string; icon?: Icon; action: () => void; disabled?: boolean; danger?: boolean; hint?: string };

let closeOpen = () => {};

/** Shows a context menu at the pointer. Arrow keys move, Enter runs, Escape closes. */
export function showContextMenu(x: number, y: number, items: MenuItem[]) {
  closeOpen();
  const previous = document.activeElement as HTMLElement | null;
  const menu = document.createElement('div');
  menu.className = 'context-menu';
  menu.setAttribute('role', 'menu');
  const buttons: HTMLButtonElement[] = [];
  for (const item of items) {
    if ('separator' in item) {
      menu.append(Object.assign(document.createElement('div'), { className: 'context-separator' }));
      continue;
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('role', 'menuitem');
    button.disabled = !!item.disabled;
    button.classList.toggle('danger', !!item.danger);
    if (item.icon) button.append(icon(item.icon));
    const label = document.createElement('span');
    label.textContent = item.label;
    button.title = item.label;
    button.append(label);
    if (item.hint) {
      const hint = document.createElement('small');
      hint.textContent = item.hint;
      button.append(hint);
    }
    button.onclick = () => { close(); item.action(); };
    button.onpointermove = () => { if (!button.disabled) button.focus(); };
    buttons.push(button);
    menu.append(button);
  }
  document.body.append(menu);
  const width = menu.offsetWidth;
  const height = menu.offsetHeight;
  menu.style.left = Math.max(4, Math.min(x, window.innerWidth - width - 4)) + 'px';
  menu.style.top = Math.max(4, Math.min(y, window.innerHeight - height - 4)) + 'px';
  buttons.find(button => !button.disabled)?.focus();

  function close() {
    menu.remove();
    document.removeEventListener('pointerdown', outside, true);
    window.removeEventListener('blur', close);
    window.removeEventListener('resize', close);
    document.removeEventListener('scroll', close, true);
    closeOpen = () => {};
  }
  function outside(event: Event) {
    if (!menu.contains(event.target as Node)) close();
  }
  menu.addEventListener('keydown', event => {
    const enabled = buttons.filter(button => !button.disabled);
    const index = enabled.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'Escape') { event.preventDefault(); close(); previous?.focus(); }
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      enabled[(index + step + enabled.length) % enabled.length]?.focus();
    } else if (event.key === 'Tab') event.preventDefault();
  });
  menu.addEventListener('contextmenu', event => event.preventDefault());
  document.addEventListener('pointerdown', outside, true);
  window.addEventListener('blur', close);
  window.addEventListener('resize', close);
  document.addEventListener('scroll', close, true);
  closeOpen = close;
}

/** Small modal asking for one line of text. Resolves to null when cancelled. */
export function askText(title: string, label: string, options: { placeholder?: string; confirm?: string; value?: string; optional?: boolean } = {}) {
  return new Promise<string | null>(resolve => {
    const dialog = document.createElement('dialog');
    dialog.className = 'prompt-dialog';
    const form = document.createElement('form');
    const heading = document.createElement('h2');
    heading.textContent = title;
    const field = document.createElement('label');
    field.textContent = label;
    const input = document.createElement('input');
    input.required = !options.optional;
    input.placeholder = options.placeholder ?? '';
    input.value = options.value ?? '';
    field.append(input);
    const error = document.createElement('p');
    error.setAttribute('role', 'alert');
    const footer = document.createElement('div');
    footer.className = 'dialog-footer';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = t('common.cancel');
    const confirm = document.createElement('button');
    confirm.className = 'primary';
    confirm.textContent = options.confirm ?? t('common.confirm');
    footer.append(cancel, confirm);
    form.append(heading, field, error, footer);
    dialog.append(form);
    document.body.append(dialog);
    let result: string | null = null;
    cancel.onclick = () => dialog.close();
    form.onsubmit = event => {
      event.preventDefault();
      const value = input.value.trim();
      if (value || options.optional) { result = value; dialog.close(); }
    };
    dialog.addEventListener('close', () => { dialog.remove(); resolve(result); }, { once: true });
    dialog.showModal();
    input.select();
  });
}

/** Modal with a short explanation and one button per choice. Resolves to the chosen value or null. */
export function askChoice<T extends string>(title: string, text: string, choices: { value: T; label: string; detail?: string; primary?: boolean }[]) {
  return new Promise<T | null>(resolve => {
    const dialog = document.createElement('dialog');
    dialog.className = 'prompt-dialog choice-dialog';
    const heading = document.createElement('h2');
    heading.textContent = title;
    const body = document.createElement('p');
    body.textContent = text;
    const list = document.createElement('div');
    list.className = 'choice-list';
    let result: T | null = null;
    for (const choice of choices) {
      const button = document.createElement('button');
      button.type = 'button';
      if (choice.primary) button.className = 'primary';
      const label = document.createElement('strong');
      label.textContent = choice.label;
      button.append(label);
      if (choice.detail) {
        const detail = document.createElement('small');
        detail.textContent = choice.detail;
        button.append(detail);
      }
      button.onclick = () => { result = choice.value; dialog.close(); };
      list.append(button);
    }
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = t('common.cancel');
    cancel.onclick = () => dialog.close();
    const footer = document.createElement('div');
    footer.className = 'dialog-footer';
    footer.append(cancel);
    dialog.append(heading, body, list, footer);
    document.body.append(dialog);
    dialog.addEventListener('close', () => { dialog.remove(); resolve(result); }, { once: true });
    dialog.showModal();
  });
}

type FormCheck = { key: string; label: string; detail?: string; checked?: boolean; disabled?: boolean; required?: boolean };
type FormOptions = {
  title: string;
  text?: string;
  /** Warning shown in evidence, e.g. what would be lost. */
  warning?: string;
  input?: { label: string; placeholder?: string; value?: string; match?: string };
  checks?: FormCheck[];
  confirm: string;
  danger?: boolean;
};

/**
 * Small modal with an optional text field and checkboxes. Checks marked `required`
 * must be ticked before confirming. Resolves to null when cancelled.
 */
export function askForm(options: FormOptions) {
  return new Promise<{ value: string; checks: Record<string, boolean> } | null>(resolve => {
    const dialog = document.createElement('dialog');
    dialog.className = 'prompt-dialog form-dialog';
    const form = document.createElement('form');
    const heading = document.createElement('h2');
    heading.textContent = options.title;
    form.append(heading);
    if (options.text) {
      const text = Object.assign(document.createElement('p'), { className: 'form-text', textContent: options.text });
      text.style.whiteSpace = 'pre-line';
      form.append(text);
    }
    if (options.warning) form.append(Object.assign(document.createElement('p'), { className: 'form-warning', textContent: options.warning }));
    let input: HTMLInputElement | undefined;
    if (options.input) {
      const field = document.createElement('label');
      field.textContent = options.input.label;
      input = document.createElement('input');
      input.required = true;
      input.placeholder = options.input.placeholder ?? '';
      input.value = options.input.value ?? '';
      field.append(input);
      form.append(field);
    }
    const boxes = new Map<string, HTMLInputElement>();
    for (const check of options.checks ?? []) {
      const row = document.createElement('label');
      row.className = 'form-check';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = !!check.checked;
      box.disabled = !!check.disabled;
      boxes.set(check.key, box);
      const text = document.createElement('span');
      text.append(Object.assign(document.createElement('strong'), { textContent: check.label }));
      if (check.detail) text.append(Object.assign(document.createElement('small'), { textContent: check.detail }));
      row.append(box, text);
      form.append(row);
    }
    const footer = document.createElement('div');
    footer.className = 'dialog-footer';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = t('common.cancel');
    const confirm = document.createElement('button');
    confirm.className = options.danger ? 'danger-solid' : 'primary';
    confirm.textContent = options.confirm;
    footer.append(cancel, confirm);
    form.append(footer);
    dialog.append(form);
    document.body.append(dialog);
    const update = () => {
      const missing = (options.checks ?? []).some(check => check.required && !boxes.get(check.key)!.checked);
      const value = input?.value.trim();
      const expected = options.input?.match;
      confirm.disabled = missing || (!!input && (!value || (expected !== undefined && value !== expected)));
    };
    form.oninput = update;
    form.onchange = update;
    update();
    let result: { value: string; checks: Record<string, boolean> } | null = null;
    cancel.onclick = () => dialog.close();
    form.onsubmit = event => {
      event.preventDefault();
      if (confirm.disabled) return;
      result = { value: input?.value.trim() ?? '', checks: Object.fromEntries([...boxes].map(([key, box]) => [key, box.checked])) };
      dialog.close();
    };
    dialog.addEventListener('close', () => { dialog.remove(); resolve(result); }, { once: true });
    dialog.showModal();
    input?.select();
  });
}
