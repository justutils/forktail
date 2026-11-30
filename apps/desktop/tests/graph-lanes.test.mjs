import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diagonalEdges } from '../src/graph-lanes.ts';

test('successive diagonals meet halfway while vertical lanes meet at their center', () => {
  for (const [symbol, columns] of [['\\', [1, 2, 3]], ['/', [5, 4, 3]]]) {
    const rows = columns.map(column => ' '.repeat(column) + symbol);
    const edges = columns.map((column, index) => diagonalEdges(column, symbol, rows[index - 1], rows[index + 1]));
    assert.equal(edges[0].end, edges[1].start);
    assert.equal(edges[1].end, edges[2].start);
    assert.equal(edges[0].start, columns[0] - Math.sign(columns[1] - columns[0]));
    assert.equal(edges[2].end, columns[2] + Math.sign(columns[1] - columns[0]));
  }
});
