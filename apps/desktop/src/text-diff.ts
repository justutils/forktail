// Small line and word diff (LCS based). No DOM: shared by the conflict editor and diff views.

export type LineOp = { type: 'same' | 'removed' | 'added'; a?: number; b?: number };

/** Longest-common-subsequence line diff. Fine for conflict hunks and single files of modest size. */
export function diffLines(a: string[], b: string[]): LineOp[] {
  const n = a.length;
  const m = b.length;
  // Large inputs: fall back to "all removed, all added" instead of an O(n·m) table.
  if (n * m > 4_000_000) {
    return [...a.map((_, i): LineOp => ({ type: 'removed', a: i })), ...b.map((_, j): LineOp => ({ type: 'added', b: j }))];
  }
  const table: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const ops: LineOp[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { ops.push({ type: 'same', a: i++, b: j++ }); }
    else if (table[i + 1][j] >= table[i][j + 1]) ops.push({ type: 'removed', a: i++ });
    else ops.push({ type: 'added', b: j++ });
  }
  while (i < n) ops.push({ type: 'removed', a: i++ });
  while (j < m) ops.push({ type: 'added', b: j++ });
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
    else {
      flush();
      rows.push({ left: { line: startA + op.a!, text: a[op.a!], changed: false }, right: { line: startB + op.b!, text: b[op.b!], changed: false } });
    }
  }
  flush();
  return rows;
}
