import { invoke } from '@tauri-apps/api/core';
import { backendText, errorText, locale, t } from './i18n';

// The status values double as `data-status` selectors in the stylesheet; the label shown comes from `statusLabels`.
type Status = 'running' | 'done' | 'attention' | 'failed';
const statusLabels: Record<Status, () => string> = {
  'running': () => t('app.output.running'),
  'done': () => t('app.output.done'),
  'attention': () => t('app.output.attention'),
  'failed': () => t('app.output.failed'),
};
type Entry = { command: string; time: Date; status: Status; output: string };
const entries = new Map<string, Entry[]>();
const limit = 60;
let shownPath: string | undefined;

export function showOutput(path?: string) {
  shownPath = path;
  render();
}

function render() {
  const recent = document.getElementById('git-output-recent')!;
  const log = document.getElementById('git-output-log')!;
  const operations = shownPath ? entries.get(shownPath) ?? [] : [];
  const latest = operations[0];
  recent.textContent = latest ? statusLabels[latest.status]() + ' · ' + latest.command : '';
  recent.dataset.status = latest?.status ?? '';
  log.replaceChildren();
  if (!operations.length) log.textContent = t('app.output.empty');
  for (const entry of operations) {
    const row = document.createElement('article');
    const title = document.createElement('strong');
    title.textContent = '[' + entry.time.toLocaleTimeString(locale()) + '] ' + entry.command;
    const status = document.createElement('p');
    status.textContent = statusLabels[entry.status]();
    row.append(title, status);
    if (entry.output) {
      const output = document.createElement('pre');
      output.textContent = entry.output;
      row.append(output);
    }
    log.append(row);
  }
}

export async function logGit<T>(path: string, command: string, action: string, args: Record<string, unknown>): Promise<T> {
  const entry: Entry = { command, time: new Date(), status: 'running', output: '' };
  const list = entries.get(path) ?? [];
  list.unshift(entry);
  if (list.length > limit) list.length = limit;
  entries.set(path, list);
  if (path === shownPath) render();
  try {
    const result = await invoke<T>(action, args);
    const details = result as { status?: string; output?: string } | null;
    entry.status = details?.status === 'conflict' || details?.status === 'partial' ? 'attention' : 'done';
    // A command may answer with a coded message (squash, partial branch deletion); git's own output passes through.
    entry.output = backendText(typeof result === 'string' ? result : details?.output ?? '').slice(0, 24000);
    return result;
  } catch (error) {
    entry.status = 'failed';
    entry.output = errorText(error).slice(0, 24000);
    throw error;
  } finally {
    if (path === shownPath) render();
    // Anything that changed the repository can change ahead/behind counts and badges.
    document.dispatchEvent(new CustomEvent('git-operation', { detail: path }));
  }
}
