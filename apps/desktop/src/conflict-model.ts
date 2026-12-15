// Split a conflict file into shared text and conflicts while retaining the original line endings.
import { diffLines } from './text-diff.ts';

type Ending = '\r\n' | '\n' | '\r' | '';
type TextLine = { text: string; ending: Ending };

export type Conflict = {
  kind: 'conflict';
  current: string[];
  incoming: string[];
  /** Common ancestor, present with `merge.conflictStyle=diff3`. */
  base?: string[];
  currentLabel: string;
  incomingLabel: string;
  /** First line of each side in its own version of the file (1-based). */
  currentStart: number;
  incomingStart: number;
  original: TextLine[];
  currentSource: TextLine[];
  incomingSource: TextLine[];
};
export type Segment = { kind: 'text'; lines: string[]; original: TextLine[] } | Conflict;
export type Choice = 'current' | 'incoming' | 'current-incoming' | 'incoming-current' | { custom: string };

function splitLines(text: string, loneCarriageReturn = false): TextLine[] {
  const parts = text.split(loneCarriageReturn ? /(\r\n|\n|\r)/ : /(\r\n|\n)/);
  const lines: TextLine[] = [];
  for (let index = 0; index + 1 < parts.length || parts[index]; index += 2) {
    lines.push({ text: parts[index], ending: (parts[index + 1] ?? '') as Ending });
  }
  return lines;
}

function joinLines(lines: TextLine[]) {
  return lines.map(line => line.text + line.ending).join('');
}

function marker(line: string, size: number) {
  const run = /^[<|=>]+/.exec(line)?.[0];
  if (!run || run.length < size || (line.length !== size && line[size] !== ' ')) return undefined;
  const character = run[0];
  for (let index = 1; index < size; index++) if (line[index] !== character) return undefined;
  return character;
}

export function hasConflictMarkers(text: string, markerSize = 7) {
  return splitLines(text).some(line => marker(line.text, markerSize) !== undefined);
}

export function parseConflicts(text: string, markerSize = 7): Segment[] {
  const lines = splitLines(text);
  const segments: Segment[] = [];
  let shared: TextLine[] = [];
  let currentLine = 1;
  let incomingLine = 1;
  let index = 0;
  function flushShared() {
    if (!shared.length) return;
    segments.push({ kind: 'text', lines: shared.map(line => line.text), original: shared });
    currentLine += shared.length;
    incomingLine += shared.length;
    shared = [];
  }
  while (index < lines.length) {
    const line = lines[index];
    if (marker(line.text, markerSize) !== '<') {
      shared.push(line);
      index++;
      continue;
    }
    const start = index++;
    const current: TextLine[] = [];
    const incoming: TextLine[] = [];
    let base: TextLine[] | undefined;
    let part = current;
    while (index < lines.length) {
      const next = lines[index];
      const kind = marker(next.text, markerSize);
      if (part === current && kind === '|') { part = base = []; index++; continue; }
      if (part !== incoming && kind === '=' && next.text.length === markerSize) { part = incoming; index++; continue; }
      if (kind) break;
      part.push(next);
      index++;
    }
    if (index >= lines.length || part !== incoming || marker(lines[index].text, markerSize) !== '>') {
      for (let plain = start; plain < index; plain++) shared.push(lines[plain]);
      continue;
    }
    const end = index++;
    flushShared();
    segments.push({
      kind: 'conflict', current: current.map(line => line.text), incoming: incoming.map(line => line.text),
      ...(base ? { base: base.map(line => line.text) } : {}), currentSource: current, incomingSource: incoming,
      original: lines.slice(start, index),
      currentLabel: line.text.slice(markerSize).trim(), incomingLabel: lines[end].text.slice(markerSize).trim(),
      currentStart: currentLine, incomingStart: incomingLine,
    });
    currentLine += current.length;
    incomingLine += incoming.length;
  }
  flushShared();
  return segments;
}

function sideNames(choice: Exclude<Choice, { custom: string }>): ('current' | 'incoming')[] {
  if (choice === 'current' || choice === 'incoming') return [choice];
  return choice === 'current-incoming' ? ['current', 'incoming'] : ['incoming', 'current'];
}

export function chosenLines(conflict: Conflict, choice: Choice): string[] {
  if (typeof choice === 'object') return choice.custom === '' ? [] : choice.custom.split('\n');
  return sideNames(choice).flatMap(side => conflict[side]);
}

function preferredEnding(lines: TextLine[]): Ending {
  return lines.find(line => line.ending)?.ending ?? '\n';
}

/** Rebuild the worktree file, retaining untouched text and original marker lines. */
export function buildText(segments: Segment[], choices: (Choice | null)[], versions?: { current: string | null; incoming: string | null }): string {
  let conflict = 0;
  return segments.map((segment, index) => {
    if (segment.kind === 'text') return joinLines(segment.original);
    const choice = choices[conflict++];
    if (!choice) return joinLines(segment.original);
    const closingEnding = segment.original[segment.original.length - 1].ending;
    if (typeof choice === 'object') {
      if (!choice.custom) return '';
      const source = joinLines([...segment.currentSource, ...segment.incomingSource]);
      return restoreEditorText(source, choice.custom + (closingEnding ? '\n' : ''), preferredEnding(segment.original));
    }
    const sides = sideNames(choice);
    const selected = sides.flatMap(side => side === 'current' ? segment.currentSource : segment.incomingSource);
    if (!selected.length) return '';
    if (index === segments.length - 1) {
      // Git adds a newline ahead of the next marker even for an unterminated side.
      const finalSide = sides[sides.length - 1];
      const stage = versions?.[segment[finalSide].length ? finalSide : sides[0]];
      const last = selected[selected.length - 1];
      const stageEnding = stage?.slice(stage.lastIndexOf('\n') + 1);
      if (stageEnding === last.text + '\r' && last.ending === '\r\n') {
        selected[selected.length - 1] = { text: stageEnding, ending: '' };
      } else if (!closingEnding || (stageEnding && stageEnding === last.text)) {
        selected[selected.length - 1] = { ...last, ending: '' };
      }
    }
    return joinLines(selected);
  }).join('');
}

/** HTML textareas normalize CRLF and CR to LF. Recover original endings on unchanged lines. */
export function restoreEditorText(original: string, edited: string, defaultEnding: Ending = '\n'): string {
  const source = splitLines(original, true);
  const result = splitLines(edited);
  const ending = source.find(line => line.ending)?.ending ?? defaultEnding;
  const ops = diffLines(source.map(line => line.text), result.map(line => line.text));
  const removed: Ending[] = [];
  const added: number[] = [];
  function flush() {
    added.forEach((index, offset) => {
      if (result[index].ending) result[index].ending = removed[offset] || ending;
    });
    removed.length = added.length = 0;
  }
  for (const op of ops) {
    if (op.type === 'removed') {
      removed.push(source[op.a!].ending);
    } else if (op.type === 'added') {
      added.push(op.b!);
    } else {
      flush();
      if (op.b !== undefined && result[op.b].ending) {
        result[op.b].ending = op.a === undefined ? ending : source[op.a].ending || ending;
      }
    }
  }
  flush();
  return joinLines(result);
}

export function conflictCount(segments: Segment[]) {
  return segments.filter(segment => segment.kind === 'conflict').length;
}
