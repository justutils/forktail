import { icon } from './icons';
import { t } from './i18n';

export type SheetFile = {
  path: string;
  status: 'added' | 'modified' | 'deleted';
  additions?: number | null;
  deletions?: number | null;
};

type Options = {
  kind: 'push' | 'pull';
  title: string;
  subtitle: string;
  listTitle: string;
  files: SheetFile[];
  /** Shown instead of the list when there are no files. */
  empty: string;
  /** Adds a checkbox per file, all checked. */
  selectable?: boolean;
  /** Collapses the list behind a "Show files" toggle. */
  collapsed?: boolean;
  confirmLabel: string;
};

const statusNames = { added: () => t('sync.status.added'), modified: () => t('sync.status.modified'), deleted: () => t('sync.status.deleted') } as const;
const statusMarks = { added: '+', modified: '•', deleted: '−' } as const;

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

/** The status of a file as the backend reports it (its labels are protocol values, not shown as they are). */
export function statusFromLabel(label: string): SheetFile['status'] {
  return label === 'Nuovo' || label === 'added' ? 'added' : label === 'Eliminato' || label === 'deleted' ? 'deleted' : 'modified';
}

/**
 * Shared confirmation sheet for push and pull, used by both the full and the
 * minimal view. The caller adds its own fields to `body` and wires `confirm`.
 */
export function syncSheet(options: Options) {
  const dialog = element('dialog', 'sync-sheet');
  dialog.addEventListener('close', () => dialog.remove(), { once: true });

  const header = element('div', 'sheet-header');
  const badge = element('span', 'sheet-icon');
  badge.dataset.kind = options.kind;
  badge.append(icon(options.kind));
  const heading = element('div');
  heading.append(element('h2', '', options.title), element('p', '', options.subtitle));
  header.append(badge, heading);

  const listHeader = element('div', 'sheet-list-header');
  const title = element('h3', '', options.listTitle);
  title.append(element('span', 'sheet-count', String(options.files.length)));
  listHeader.append(title);
  const list = element('div', 'sheet-files');
  const boxes: { input: HTMLInputElement; path: string }[] = [];
  if (!options.files.length) list.append(element('p', 'sheet-empty', options.empty));
  for (const file of options.files) {
    const row = element(options.selectable ? 'label' : 'div', 'sheet-file');
    if (options.selectable) {
      const input = element('input');
      input.type = 'checkbox';
      input.checked = true;
      input.setAttribute('aria-label', t('sync.sheet.include', { path: file.path }));
      boxes.push({ input, path: file.path });
      row.append(input);
    }
    const mark = element('span', 'sheet-status', statusMarks[file.status]);
    mark.dataset.status = file.status;
    mark.title = statusNames[file.status]();
    const slash = file.path.lastIndexOf('/');
    const text = element('span', 'sheet-file-text');
    const detail = element('small', '', statusNames[file.status]());
    if (slash > 0) detail.append(element('span', '', file.path.slice(0, slash)));
    text.append(element('span', 'sheet-file-name', file.path.slice(slash + 1)), detail);
    text.title = file.path;
    const numbers = element('span', 'sheet-numbers');
    if (file.additions != null && file.additions > 0) numbers.append(element('span', 'added', '+' + file.additions));
    if (file.deletions != null && file.deletions > 0) numbers.append(element('span', 'removed', '−' + file.deletions));
    if (file.additions === null && file.deletions === null) numbers.append(element('span', '', t('sync.sheet.binary')));
    row.append(mark, text, numbers);
    list.append(row);
  }

  let all: HTMLInputElement | undefined;
  if (options.selectable && boxes.length) {
    const label = element('label', 'sheet-select-all');
    all = element('input');
    all.type = 'checkbox';
    all.checked = true;
    label.append(all, t('sync.sheet.includeAll'));
    listHeader.append(label);
    all.onchange = () => {
      for (const box of boxes) box.input.checked = all!.checked;
      dialog.dispatchEvent(new Event('selection-change'));
    };
    for (const box of boxes) {
      box.input.onchange = () => {
        const count = boxes.filter(entry => entry.input.checked).length;
        all!.checked = count === boxes.length;
        all!.indeterminate = count > 0 && count < boxes.length;
        dialog.dispatchEvent(new Event('selection-change'));
      };
    }
  }

  const listSection = element('div', 'sheet-list');
  listSection.append(listHeader, list);
  if (options.collapsed && options.files.length) {
    const toggle = element('button', 'sheet-toggle', t('sync.sheet.showFiles', { count: options.files.length }));
    toggle.type = 'button';
    toggle.setAttribute('aria-expanded', 'false');
    list.hidden = true;
    toggle.onclick = () => {
      list.hidden = !list.hidden;
      toggle.setAttribute('aria-expanded', String(!list.hidden));
      toggle.textContent = t(list.hidden ? 'sync.sheet.showFiles' : 'sync.sheet.hideFiles', { count: options.files.length });
    };
    listHeader.append(toggle);
  }

  const body = element('div', 'sheet-body');
  const note = element('p', 'sheet-note');
  note.setAttribute('role', 'status');
  const cancel = element('button', '', t('common.cancel'));
  cancel.type = 'button';
  cancel.onclick = () => dialog.close();
  const confirm = element('button', 'primary');
  confirm.type = 'button';
  confirm.append(icon(options.kind), options.confirmLabel);
  const footer = element('div', 'dialog-footer');
  footer.append(cancel, confirm);
  dialog.append(header, listSection, body, note, footer);
  document.body.append(dialog);

  let busy = false;
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  return {
    dialog,
    body,
    note,
    confirm,
    cancel,
    selected: () => boxes.filter(box => box.input.checked).map(box => box.path),
    setBusy(value: boolean) {
      busy = value;
      cancel.disabled = value;
      for (const box of boxes) box.input.disabled = value;
      if (all) all.disabled = value;
      dialog.classList.toggle('busy', value);
    },
    show() { dialog.showModal(); },
  };
}
