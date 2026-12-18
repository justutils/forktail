import { refreshButton } from './refresh-button';
import { invoke } from '@tauri-apps/api/core';
import { icon, type Icon } from './icons';
import { locale, t } from './i18n';

export type HistoryFilter = { message?: string; author?: string; file?: string; reference?: string; month?: string };
type Field = keyof HistoryFilter;
type Suggestion = { icon: Icon; label: string; detail?: string; apply: () => void };

const fieldIcons: Record<Field, Icon> = { message: 'message', author: 'user', file: 'file', reference: 'branch', month: 'calendar' };
const fieldNames: Record<Field, string> = { message: t('filter.field.message'), author: t('filter.field.author'), file: t('filter.field.file'), reference: t('filter.field.reference'), month: t('filter.field.date') };
const monthFormat = new Intl.DateTimeFormat(locale(), { month: 'long', year: 'numeric' });
const filters = new Map<string, HistoryFilter>();
const catalogs = new Map<string, Promise<{ authors: string[]; files: string[]; references: string[] }>>();

/** Drops cached authors, files and references so the next search reloads them. */
export function forgetCatalog(repo: string) {
  catalogs.delete(repo);
}

export function activeFilter(repo: string) {
  return filters.get(repo) ?? {};
}

export function hasFilter(filter: HistoryFilter) {
  return Object.values(filter).some(Boolean);
}

/** Converts the UI filter into the backend contract (month → date range). */
export function backendFilter(filter: HistoryFilter) {
  if (!hasFilter(filter)) return null;
  const { month, ...rest } = filter;
  if (!month) return rest;
  const [year, number] = month.split('-').map(Number);
  const next = number === 12 ? `${year + 1}-01` : `${year}-${String(number + 1).padStart(2, '0')}`;
  return { ...rest, since: month + '-01', until: next + '-01' };
}

function monthLabel(month: string) {
  const [year, number] = month.split('-').map(Number);
  const label = monthFormat.format(new Date(year, number - 1, 1));
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function catalog(repo: string) {
  let entry = catalogs.get(repo);
  if (!entry) {
    entry = Promise.all([
      invoke<string[]>('list_authors', { path: repo }).catch(() => []),
      invoke<string[]>('list_tracked_files', { path: repo }).catch(() => []),
      invoke<string[]>('list_branches', { path: repo }).catch(() => []),
    ]).then(([authors, files, refs]) => ({
      authors,
      files,
      references: refs.map(ref => ref.replace(/^refs\/(heads|remotes)\//, '')).filter(ref => !ref.endsWith('/HEAD')),
    }));
    entry.catch(() => catalogs.delete(repo));
    catalogs.set(repo, entry);
  }
  return entry;
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function highlight(text: string, query: string) {
  const span = element('span');
  const at = text.toLowerCase().indexOf(query.toLowerCase());
  if (at < 0 || !query) { span.textContent = text; return span; }
  span.append(text.slice(0, at), element('strong', '', text.slice(at, at + query.length)), text.slice(at + query.length));
  return span;
}

function select(label: string, glyph: Icon, empty: string, options: [string, string][], value: string | undefined, change: (value: string) => void) {
  const wrapper = element('label', 'filter-field');
  wrapper.append(element('span', 'filter-label', label));
  const box = element('span', 'filter-select');
  const input = element('select');
  input.append(new Option(empty, ''), ...options.map(([key, text]) => new Option(text, key)));
  input.value = value ?? '';
  input.onchange = () => change(input.value);
  box.append(icon(glyph), input);
  wrapper.append(box);
  return wrapper;
}

/**
 * Search field with suggestions plus a filter popover, in the spirit of Innesta.
 * `changed` runs with the new filter whenever the user applies or clears one.
 */
export function historyToolbar(repo: string, changed: (filter: HistoryFilter) => void) {
  let filter: HistoryFilter = { ...activeFilter(repo) };
  const toolbar = element('div', 'history-toolbar');
  const search = element('div', 'history-search');
  const chips = element('span', 'filter-chips');
  const input = element('input');
  input.type = 'search';
  input.placeholder = t('filter.search');
  input.setAttribute('aria-label', t('filter.search'));
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-expanded', 'false');
  input.setAttribute('aria-autocomplete', 'list');
  const clear = element('button', 'icon-button search-clear');
  clear.type = 'button';
  clear.append(icon('close'));
  clear.setAttribute('aria-label', t('filter.clearAll'));
  const list = element('div', 'search-suggestions');
  list.setAttribute('role', 'listbox');
  list.hidden = true;
  search.append(icon('search'), chips, input, clear, list);

  const toggle = element('button', 'icon-button filter-toggle');
  toggle.type = 'button';
  toggle.append(icon('filter'));
  toggle.setAttribute('aria-label', t('filter.title'));
  toggle.title = t('filter.title');
  const refresh = refreshButton(t('filter.refresh'));
  refresh.classList.add('filter-toggle', 'history-refresh');
  const count = element('span', 'history-count');
  count.setAttribute('role', 'status');
  const popover = element('div', 'filter-popover');
  popover.hidden = true;
  toolbar.append(search, toggle, refresh, count, popover);

  function apply(next: HistoryFilter) {
    filter = Object.fromEntries(Object.entries(next).filter(([, value]) => value)) as HistoryFilter;
    filters.set(repo, filter);
    input.value = '';
    closeSuggestions();
    render();
    changed(filter);
  }
  const set = (field: Field, value: string | undefined) => apply({ ...filter, [field]: value || undefined });

  function render() {
    chips.replaceChildren(...(Object.keys(fieldNames) as Field[]).filter(field => filter[field]).map(field => {
      const chip = element('span', 'filter-chip');
      const value = field === 'month' ? monthLabel(filter.month!) : filter[field]!;
      chip.title = fieldNames[field] + ': ' + value;
      const remove = element('button');
      remove.type = 'button';
      remove.append(icon('close'));
      remove.setAttribute('aria-label', t('filter.remove', { field: fieldNames[field].toLowerCase() }));
      remove.onclick = () => set(field, undefined);
      chip.append(icon(fieldIcons[field]), element('span', '', value), remove);
      return chip;
    }));
    const active = hasFilter(filter);
    clear.hidden = !active && !input.value;
    toggle.setAttribute('aria-pressed', String(active));
    input.placeholder = active ? '' : t('filter.search');
    if (!popover.hidden) renderPopover();
  }

  let suggestions: Suggestion[] = [];
  let current = 0;
  function closeSuggestions() {
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
  }
  function highlightCurrent() {
    list.querySelectorAll<HTMLElement>('[role=option]').forEach((option, index) => {
      option.setAttribute('aria-selected', String(index === current));
      if (index === current) option.scrollIntoView({ block: 'nearest' });
    });
  }
  async function suggest() {
    const query = input.value.trim();
    clear.hidden = !hasFilter(filter) && !query;
    if (!query) { closeSuggestions(); return; }
    const data = await catalog(repo);
    if (input.value.trim() !== query) return;
    const lower = query.toLowerCase();
    const matching = (items: string[], limit: number) => items.filter(item => item.toLowerCase().includes(lower)).slice(0, limit);
    suggestions = [
      { icon: 'message', label: t('filter.suggest.message', { query }), apply: () => set('message', query) },
      { icon: 'file', label: t('filter.suggest.file', { query }), apply: () => set('file', query) },
      ...matching(data.authors, 3).map((author): Suggestion => ({ icon: 'user', label: author, detail: t('filter.field.author'), apply: () => set('author', author) })),
      ...matching(data.references, 3).map((reference): Suggestion => ({ icon: 'branch', label: reference, detail: t('filter.field.reference'), apply: () => set('reference', reference) })),
    ];
    const files = matching(data.files, 6);
    list.replaceChildren();
    const option = (suggestion: Suggestion, index: number, content: Node[]) => {
      const item = element('div', 'suggestion');
      item.setAttribute('role', 'option');
      item.append(icon(suggestion.icon), ...content);
      item.onpointerdown = event => { event.preventDefault(); suggestion.apply(); };
      item.onpointermove = () => { if (current !== index) { current = index; highlightCurrent(); } };
      list.append(item);
    };
    suggestions.forEach((suggestion, index) => {
      if (index === 2) list.append(element('div', 'suggestion-separator'));
      const label = index < 2 ? element('span', '', suggestion.label) : highlight(suggestion.label, query);
      option(suggestion, index, suggestion.detail ? [label, element('small', '', suggestion.detail)] : [label]);
    });
    if (files.length) {
      list.append(element('div', 'suggestion-separator'), element('div', 'suggestion-heading', t('filter.field.file')));
      for (const file of files) {
        const slash = file.lastIndexOf('/');
        const suggestion: Suggestion = { icon: 'file', label: file, apply: () => set('file', file) };
        const text = element('span', 'suggestion-file');
        const folder = element('small');
        folder.append(highlight(slash > 0 ? file.slice(0, slash) : '', query));
        text.append(highlight(file.slice(slash + 1), query), folder);
        option(suggestion, suggestions.length, [text]);
        suggestions.push(suggestion);
      }
    }
    current = 0;
    highlightCurrent();
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  }

  input.oninput = () => void suggest();
  input.onfocus = () => { void catalog(repo); if (input.value.trim()) void suggest(); };
  input.onblur = () => closeSuggestions();
  input.onkeydown = event => {
    if (event.key === 'Backspace' && !input.value) {
      const last = (Object.keys(fieldNames) as Field[]).filter(field => filter[field]).pop();
      if (last) set(last, undefined);
      return;
    }
    if (event.key === 'Escape') { if (!list.hidden) { event.preventDefault(); closeSuggestions(); } return; }
    if (list.hidden) {
      if (event.key === 'Enter' && input.value.trim()) set('message', input.value.trim());
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      current = (current + (event.key === 'ArrowDown' ? 1 : -1) + suggestions.length) % suggestions.length;
      highlightCurrent();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      suggestions[current]?.apply();
    }
  };
  clear.onclick = () => { input.value = ''; apply({}); input.focus(); };
  search.onclick = event => { if (event.target === search) input.focus(); };

  function months() {
    const result: [string, string][] = [];
    const date = new Date();
    for (let index = 0; index < 36; index++) {
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
      result.push([key, monthLabel(key)]);
      date.setMonth(date.getMonth() - 1, 1);
    }
    if (filter.month && !result.some(([key]) => key === filter.month)) result.push([filter.month, monthLabel(filter.month)]);
    return result;
  }

  async function renderPopover() {
    const data = await catalog(repo);
    const message = element('input');
    message.placeholder = t('filter.messageWords');
    message.value = filter.message ?? '';
    message.onchange = () => set('message', message.value.trim());
    message.onkeydown = event => { if (event.key === 'Enter') message.blur(); };
    const messageField = element('label', 'filter-field');
    messageField.append(element('span', 'filter-label', t('filter.field.message')), message);
    const pairs = (items: string[]) => items.map((item): [string, string] => [item, item]);
    const reset = element('button', '', t('filter.reset'));
    reset.type = 'button';
    reset.disabled = !hasFilter(filter);
    reset.onclick = () => apply({});
    popover.replaceChildren(
      element('h3', '', t('filter.title')),
      messageField,
      select(t('filter.field.author'), 'user', t('filter.allAuthors'), pairs(data.authors), filter.author, value => set('author', value)),
      select(t('filter.field.reference'), 'branch', t('filter.allReferences'), pairs(data.references), filter.reference, value => set('reference', value)),
      select(t('filter.field.date'), 'calendar', t('filter.anyDate'), months(), filter.month, value => set('month', value)),
      reset,
    );
  }

  function closePopover(event: Event) {
    if (!toolbar.contains(event.target as Node)) {
      popover.hidden = true;
      document.removeEventListener('pointerdown', closePopover);
    }
  }
  toggle.onclick = () => {
    popover.hidden = !popover.hidden;
    if (popover.hidden) return;
    void renderPopover();
    document.addEventListener('pointerdown', closePopover);
  };
  popover.onkeydown = event => { if (event.key === 'Escape') { popover.hidden = true; toggle.focus(); } };

  render();
  return {
    element: toolbar,
    refresh,
    filter: () => filter,
    showCount(total: number | null) {
      count.textContent = total === null ? '' : t('filter.results', { count: total });
    },
  };
}
