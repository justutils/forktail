// Provider-neutral helpers for the CI view. No DOM, so node can test them.

import { t } from './i18n/index.ts';

export type CiItem = {
  id: string; name: string; status: string; commit: string; branch: string; web_url: string | null;
  number?: string; author?: string; target_branch?: string; event?: string; stage?: string;
  created_at?: string; started_at?: string; finished_at?: string;
};
export type StatusKind = 'success' | 'failed' | 'running' | 'pending' | 'canceled' | 'skipped' | 'manual' | 'unknown';

const kinds: [StatusKind, string[]][] = [
  ['success', ['success', 'successful', 'completed', 'passed']],
  ['failed', ['failure', 'failed', 'error', 'timed_out', 'startup_failure', 'action_required']],
  ['running', ['in_progress', 'running', 'started']],
  ['pending', ['queued', 'pending', 'created', 'waiting', 'waiting_for_resource', 'preparing', 'requested', 'scheduled', 'halted']],
  ['canceled', ['cancelled', 'canceled', 'stopped', 'neutral', 'stale']],
  ['skipped', ['skipped', 'not_run']],
  ['manual', ['manual', 'paused']],
];
export const statusLabels: Record<StatusKind, string> = {
  success: t('ci.status.success'), failed: t('ci.status.failed'), running: t('ci.status.running'), pending: t('ci.status.pending'),
  canceled: t('ci.status.canceled'), skipped: t('ci.status.skipped'), manual: t('ci.status.manual'), unknown: t('ci.status.unknown'),
};

export function statusKind(status: string): StatusKind {
  const value = status.toLowerCase().split(/[\s·]/)[0];
  return kinds.find(([, names]) => names.includes(value))?.[0] ?? 'unknown';
}

/** States GitHub, GitLab and Bitbucket use for pull requests and changed files. */
const providerStates = {
  open: 'provider.state.open', opened: 'provider.state.open', closed: 'provider.state.closed', merged: 'provider.state.merged',
  draft: 'provider.state.draft', declined: 'provider.state.declined', superseded: 'provider.state.superseded', locked: 'provider.state.locked',
  added: 'provider.state.added', modified: 'provider.state.modified', removed: 'provider.state.removed', deleted: 'provider.state.removed',
  renamed: 'provider.state.renamed', copied: 'provider.state.copied', changed: 'provider.state.modified', unchanged: 'provider.state.unchanged',
} as const;

/** A state as the provider names it, translated; one the app does not know is shown as received. */
export function providerStateLabel(state: string) {
  const key = providerStates[state.toLowerCase() as keyof typeof providerStates];
  if (key) return t(key);
  const kind = statusKind(state);
  return kind === 'unknown' ? state : statusLabels[kind];
}

export function isActive(kind: StatusKind) {
  return kind === 'running' || kind === 'pending';
}

/** Overall state of a group of jobs, most urgent first. */
export function combinedKind(kinds: StatusKind[]): StatusKind {
  if (!kinds.length) return 'unknown';
  for (const kind of ['failed', 'running', 'pending', 'canceled'] as StatusKind[]) if (kinds.includes(kind)) return kind;
  if (kinds.every(kind => kind === 'manual')) return 'manual';
  if (kinds.every(kind => kind === 'success' || kind === 'skipped' || kind === 'manual')) return 'success';
  return 'unknown';
}

function time(value?: string) {
  const parsed = value ? Date.parse(value) : NaN;
  return Number.isNaN(parsed) ? null : parsed;
}

/** Milliseconds between the first start and the last end, or now while running. */
export function duration(items: Pick<CiItem, 'started_at' | 'finished_at' | 'status'>[], now = Date.now()) {
  const starts = items.map(item => time(item.started_at)).filter((value): value is number => value !== null);
  if (!starts.length) return null;
  const running = items.some(item => isActive(statusKind(item.status)));
  const ends = items.map(item => time(item.finished_at)).filter((value): value is number => value !== null);
  const end = running || !ends.length ? now : Math.max(...ends);
  return Math.max(0, end - Math.min(...starts));
}

export function formatDuration(ms: number | null) {
  if (ms === null) return '';
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return seconds + 's';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export type Stage = { name: string; jobs: CiItem[]; kind: StatusKind; done: number };

/**
 * Groups jobs by stage, in execution order. Jobs without a stage share one group.
 * Ids grow as providers create jobs, so the smallest id tells which stage came first.
 */
export function stages(jobs: CiItem[]): Stage[] {
  const groups = new Map<string, CiItem[]>();
  for (const job of jobs) {
    const name = job.stage || 'Job';
    groups.set(name, [...(groups.get(name) ?? []), job]);
  }
  const order = (items: CiItem[]) => {
    const numeric = items.map(item => Number(item.id)).filter(Number.isFinite);
    const started = items.map(item => time(item.started_at)).filter((value): value is number => value !== null);
    return numeric.length ? Math.min(...numeric) : started.length ? Math.min(...started) : 0;
  };
  return [...groups.entries()]
    .map(([name, items]) => {
      const sorted = [...items].sort((a, b) => order([a]) - order([b]));
      const kinds = sorted.map(item => statusKind(item.status));
      return { name, jobs: sorted, kind: combinedKind(kinds), done: kinds.filter(kind => !isActive(kind)).length };
    })
    .sort((a, b) => order(a.jobs) - order(b.jobs));
}

export type LogSpan = { text: string; color?: string; bold?: boolean };
export type LogLine = { time?: string; spans: LogSpan[] };

const ansiColors: Record<number, string> = {
  30: 'black', 31: 'red', 32: 'green', 33: 'yellow', 34: 'blue', 35: 'magenta', 36: 'cyan', 37: 'white',
  90: 'gray', 91: 'red', 92: 'green', 93: 'yellow', 94: 'blue', 95: 'magenta', 96: 'cyan', 97: 'white',
};
const timestamp = /^(\d{4}-\d\d-\d\dT(\d\d:\d\d:\d\d(?:\.\d+)?)Z?) ?/;

/** Splits a CI log into lines with ANSI colours and leading ISO timestamps. */
export function parseLog(raw: string): LogLine[] {
  const cleaned = raw
    .replace(/\x1b\[0K/g, '')
    .replace(/section_(start|end):\d+:[^\r\n\x1b]*\r?/g, '')
    .replace(/\r\n/g, '\n');
  return cleaned.split('\n').map(source => {
    // A carriage return redraws the line: keep what was drawn last.
    let line = source.slice(source.lastIndexOf('\r') + 1);
    let lineTime: string | undefined;
    const stamp = timestamp.exec(line.replace(/\x1b\[[0-9;]*m/g, ''));
    if (stamp) {
      lineTime = stamp[2].replace(/(\.\d{3})\d*$/, '$1');
      const at = line.indexOf(stamp[1]);
      line = line.slice(0, at) + line.slice(at + stamp[0].length);
    }
    const spans: LogSpan[] = [];
    let color: string | undefined;
    let bold = false;
    for (const part of line.split(/(\x1b\[[0-9;]*m)/)) {
      const code = /^\x1b\[([0-9;]*)m$/.exec(part);
      if (!code) {
        if (part) spans.push({ text: part, ...(color ? { color } : {}), ...(bold ? { bold } : {}) });
        continue;
      }
      for (const value of (code[1] || '0').split(';').map(Number)) {
        if (value === 0) { color = undefined; bold = false; }
        else if (value === 1) bold = true;
        else if (value === 22) bold = false;
        else if (value === 39) color = undefined;
        else if (ansiColors[value]) color = ansiColors[value];
      }
    }
    return { ...(lineTime ? { time: lineTime } : {}), spans };
  });
}
