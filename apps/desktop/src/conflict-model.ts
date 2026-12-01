// Conflict file model: split a file with Git conflict markers into shared text
// and conflicts, and rebuild it from the user's choices. No DOM.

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
};
export type Segment = { kind: 'text'; lines: string[] } | Conflict;
export type Choice = 'current' | 'incoming' | 'current-incoming' | 'incoming-current' | { custom: string };

export function parseConflicts(text: string): Segment[] {
  const lines = text.split('\n');
  const segments: Segment[] = [];
  let shared: string[] = [];
  let currentLine = 1;
  let incomingLine = 1;
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.startsWith('<<<<<<<')) {
      shared.push(line);
      index++;
      continue;
    }
    const start = index;
    const current: string[] = [];
    const incoming: string[] = [];
    let base: string[] | undefined;
    let part: 'current' | 'base' | 'incoming' = 'current';
    let end = -1;
    for (index = start + 1; index < lines.length; index++) {
      const next = lines[index];
      if (part === 'current' && next.startsWith('|||||||')) { part = 'base'; base = []; continue; }
      if ((part === 'current' || part === 'base') && /^={7}$/.test(next)) { part = 'incoming'; continue; }
      if (part === 'incoming' && next.startsWith('>>>>>>>')) { end = index; break; }
      (part === 'current' ? current : part === 'base' ? base! : incoming).push(next);
    }
    if (end < 0) {
      // Unterminated marker: keep everything as plain text.
      shared.push(...lines.slice(start));
      break;
    }
    if (shared.length) {
      segments.push({ kind: 'text', lines: shared });
      currentLine += shared.length;
      incomingLine += shared.length;
      shared = [];
    }
    segments.push({
      kind: 'conflict', current, incoming, ...(base ? { base } : {}),
      currentLabel: line.slice(7).trim(), incomingLabel: lines[end].slice(7).trim(),
      currentStart: currentLine, incomingStart: incomingLine,
    });
    currentLine += current.length;
    incomingLine += incoming.length;
    index = end + 1;
  }
  if (shared.length) segments.push({ kind: 'text', lines: shared });
  return segments;
}

export function chosenLines(conflict: Conflict, choice: Choice): string[] {
  if (typeof choice === 'object') return choice.custom === '' ? [] : choice.custom.split('\n');
  if (choice === 'current') return conflict.current;
  if (choice === 'incoming') return conflict.incoming;
  if (choice === 'current-incoming') return [...conflict.current, ...conflict.incoming];
  return [...conflict.incoming, ...conflict.current];
}

/** Rebuilds the file. Conflicts without a choice keep their markers. */
export function buildText(segments: Segment[], choices: (Choice | null)[]): string {
  const out: string[] = [];
  let conflict = 0;
  for (const segment of segments) {
    if (segment.kind === 'text') { out.push(...segment.lines); continue; }
    const choice = choices[conflict++];
    if (choice) { out.push(...chosenLines(segment, choice)); continue; }
    out.push('<<<<<<< ' + segment.currentLabel, ...segment.current);
    if (segment.base) out.push('||||||| base', ...segment.base);
    out.push('=======', ...segment.incoming, '>>>>>>> ' + segment.incomingLabel);
  }
  return out.join('\n');
}

export function conflictCount(segments: Segment[]) {
  return segments.filter(segment => segment.kind === 'conflict').length;
}
