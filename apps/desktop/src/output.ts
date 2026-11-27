import { invoke } from '@tauri-apps/api/core';

type Status = 'In corso' | 'Completato' | 'Richiede attenzione' | 'Non riuscito';
type Entry = { command: string; time: Date; status: Status; output: string };
const entries = new Map<string, Entry[]>();
const limit = 60;
let shownPath: string | undefined;

export function showOutput(path?: string) {
  shownPath = path;
  const section = document.getElementById('git-output')!;
  const toggle = document.getElementById('output-toggle')! as HTMLButtonElement;
  toggle.disabled = !path;
  toggle.onclick = () => {
    section.hidden = !section.hidden;
    toggle.setAttribute('aria-expanded', String(!section.hidden));
    localStorage.setItem('git-output-open', String(!section.hidden));
  };
  section.hidden = !path || localStorage.getItem('git-output-open') !== 'true';
  toggle.setAttribute('aria-expanded', String(!section.hidden));
  render();
}

function render() {
  const recent = document.getElementById('git-output-recent')!;
  const log = document.getElementById('git-output-log')!;
  const operations = shownPath ? entries.get(shownPath) ?? [] : [];
  const latest = operations[0];
  recent.textContent = latest ? latest.status + ' · ' + latest.command : '';
  recent.dataset.status = latest?.status ?? '';
  log.replaceChildren();
  if (!operations.length) log.textContent = 'Le prossime operazioni Git compariranno qui.';
  for (const entry of operations) {
    const row = document.createElement('article');
    const title = document.createElement('strong');
    title.textContent = '[' + entry.time.toLocaleTimeString() + '] ' + entry.command;
    const status = document.createElement('p');
    status.textContent = entry.status;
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
  const entry: Entry = { command, time: new Date(), status: 'In corso', output: '' };
  const list = entries.get(path) ?? [];
  list.unshift(entry);
  if (list.length > limit) list.length = limit;
  entries.set(path, list);
  if (path === shownPath) render();
  try {
    const result = await invoke<T>(action, args);
    const details = result as { status?: string; output?: string } | null;
    entry.status = details?.status === 'conflict' ? 'Richiede attenzione' : 'Completato';
    entry.output = (typeof result === 'string' ? result : details?.output ?? '').slice(0, 24000);
    return result;
  } catch (error) {
    entry.status = 'Non riuscito';
    entry.output = String(error).slice(0, 24000);
    throw error;
  } finally {
    if (path === shownPath) render();
  }
}
