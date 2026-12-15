// Small line and word diff (LCS based). No DOM: shared by the conflict editor and diff views.

export type LineOp = { type: 'same' | 'removed' | 'added' | 'uncompared'; a?: number; b?: number };

/** Longest-common-subsequence line diff. Fine for conflict hunks and single files of modest size. */
export function diffLines(a: string[], b: string[]): LineOp[] {
  const ops: LineOp[] = [];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    ops.push({ type: 'same', a: start, b: start });
    start++;
  }
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const n = endA - start;
  const m = endB - start;
  if (!n || !m) {
    for (let i = start; i < endA; i++) ops.push({ type: 'removed', a: i });
    for (let j = start; j < endB; j++) ops.push({ type: 'added', b: j });
  } else if ((n + 1) * (m + 1) > 4_000_000) {
    for (let index = start; index < Math.max(endA, endB); index++) {
      ops.push({
        type: 'uncompared',
        a: index < endA ? index : undefined,
        b: index < endB ? index : undefined,
      });
    }
  } else {
    const table: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        table[i][j] = a[start + i] === b[start + j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (a[start + i] === b[start + j]) ops.push({ type: 'same', a: start + i++, b: start + j++ });
      else if (table[i + 1][j] >= table[i][j + 1]) ops.push({ type: 'removed', a: start + i++ });
      else ops.push({ type: 'added', b: start + j++ });
    }
    while (i < n) ops.push({ type: 'removed', a: start + i++ });
    while (j < m) ops.push({ type: 'added', b: start + j++ });
  }
  for (let i = endA, j = endB; i < a.length; i++, j++) {
    ops.push({ type: 'same', a: i, b: j });
  }
  return ops;
}

export type Piece = { text: string; changed: boolean };

function tokens(line: string) {
  return line.match(/\s+|[A-Za-z0-9_]+|[^\sA-Za-z0-9_]/g) ?? [];
}

/** Word-level highlight of two versions of one line: which pieces of each side changed. */
export function diffWords(a: string, b: string): { a: Piece[]; b: Piece[] } {
  const left = tokens(a);
  const right = tokens(b);
  const ops = diffLines(left, right);
  if (ops.some(op => op.type === 'uncompared')) {
    return { a: [{ text: a, changed: false }], b: [{ text: b, changed: false }] };
  }
  const pieces = (side: 'a' | 'b') => {
    const source = side === 'a' ? left : right;
    const result: Piece[] = [];
    for (const op of ops) {
      const index = op[side];
      if (index === undefined) continue;
      const changed = op.type !== 'same';
      const last = result[result.length - 1];
      if (last && last.changed === changed) last.text += source[index];
      else result.push({ text: source[index], changed });
    }
    return result;
  };
  return { a: pieces('a'), b: pieces('b') };
}

export type Row = {
  uncompared?: boolean;
  left?: { line: number; text: string; changed: boolean; pieces?: Piece[] };
  right?: { line: number; text: string; changed: boolean; pieces?: Piece[] };
};

/**
 * Aligns two texts side by side: equal lines face each other, and runs of
 * removed/added lines are paired so changed words can be highlighted.
 */
export function sideBySide(a: string[], b: string[], startA = 1, startB = 1): Row[] {
  const ops = diffLines(a, b);
  const rows: Row[] = [];
  let removed: number[] = [];
  let added: number[] = [];
  const flush = () => {
    const count = Math.max(removed.length, added.length);
    for (let k = 0; k < count; k++) {
      const i = removed[k];
      const j = added[k];
      const words = i !== undefined && j !== undefined ? diffWords(a[i], b[j]) : undefined;
      rows.push({
        ...(i !== undefined ? { left: { line: startA + i, text: a[i], changed: true, pieces: words?.a } } : {}),
        ...(j !== undefined ? { right: { line: startB + j, text: b[j], changed: true, pieces: words?.b } } : {}),
      });
    }
    removed = [];
    added = [];
  };
  for (const op of ops) {
    if (op.type === 'removed') removed.push(op.a!);
    else if (op.type === 'added') added.push(op.b!);
    else if (op.type === 'uncompared') {
      flush();
      const { a: i, b: j } = op;
      rows.push({
        uncompared: true,
        left: i === undefined ? undefined : { line: startA + i, text: a[i], changed: false },
        right: j === undefined ? undefined : { line: startB + j, text: b[j], changed: false },
      });
    } else {
      flush();
      rows.push({ left: { line: startA + op.a!, text: a[op.a!], changed: false }, right: { line: startB + op.b!, text: b[op.b!], changed: false } });
    }
  }
  flush();
  return rows;
}
