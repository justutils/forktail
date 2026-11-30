const ns = 'http://www.w3.org/2000/svg';
const step = 10;
const height = 34;
const palette = ['#63d8c1', '#83aafa', '#df9ce8', '#efb978', '#95cd83'];
const center = (column: number) => step * column + 7;
const color = (column: number) => palette[Math.max(0, Math.round(column / 2)) % palette.length];

function connects(row: string | undefined, column: number, edge: 'top' | 'bottom') {
  if (!row) return false;
  if ('|*:'.includes(row[column] ?? ' ')) return true;
  return edge === 'top'
    ? row[column - 1] === '/' || row[column + 1] === '\\'
    : row[column - 1] === '\\' || row[column + 1] === '/';
}

export function diagonalEdges(column: number, symbol: '/' | '\\', previous?: string, next?: string) {
  const direction = symbol === '/' ? -1 : 1;
  const from = column - direction;
  const to = column + direction;
  return {
    start: previous?.[from] === symbol ? (from + column) / 2 : from,
    end: next?.[to] === symbol ? (to + column) / 2 : to,
  };
}

export function renderLanes(lanes: string, width: number, previous: string | undefined, next: string | undefined) {
  const svg = document.createElementNS(ns, 'svg');
  svg.classList.add('graph-lanes');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('width', String(width));
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('preserveAspectRatio', 'none');

  function stroke(d: string, column: number) {
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', d);
    path.setAttribute('stroke', color(column));
    svg.append(path);
  }

  const nodes: number[] = [];
  for (const [index, symbol] of Array.from(lanes).entries()) {
    const x = center(index);
    switch (symbol) {
      case '|':
      case ':':
        stroke(`M${x} 0V${height}`, index);
        break;
      case '/':
      case '\\': {
        const { start, end } = diagonalEdges(index, symbol, previous, next);
        const x1 = center(start);
        const x2 = center(end);
        const fromDiagonal = !Number.isInteger(start);
        const toDiagonal = !Number.isInteger(end);
        const bend = (x2 - x1) / 3;
        stroke(`M${x1} 0C${x1 + (fromDiagonal ? bend : 0)} 11 ${x2 - (toDiagonal ? bend : 0)} 23 ${x2} ${height}`, index + 1);
        break;
      }
      case '_':
      case '-':
      case '.':
        stroke(`M${x - step / 2} 17H${x + step / 2}`, index);
        break;
      case '*':
        if (connects(previous, index, 'bottom')) stroke(`M${x} 0V17`, index);
        if (connects(next, index, 'top') || next === undefined) stroke(`M${x} 17V${height}`, index);
        nodes.push(index);
        break;
    }
  }
  for (const index of nodes) {
    const node = document.createElementNS(ns, 'circle');
    node.setAttribute('cx', String(center(index)));
    node.setAttribute('cy', '17');
    node.setAttribute('r', '4.3');
    node.setAttribute('fill', color(index));
    svg.append(node);
  }
  return svg;
}
