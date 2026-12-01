// Lane layout for the commit graph, in the style of VS Code's Git Graph:
// every commit takes exactly one row and lanes are computed from parent links.

export const palette = ['#2f8cff', '#d946ef', '#14c8d8', '#f5b800', '#ff7a45', '#3ecf6a', '#9b6bff', '#ff4d6d'];

export type GraphCommit = { sha: string; parents: string[] };
export type Edge = { column: number; color: number };
export type RowLayout = {
  column: number;
  color: number;
  /** Lanes that pass through the row untouched. */
  through: Edge[];
  /** Lanes that end in this commit, entering from the top. */
  incoming: Edge[];
  /** Lanes that leave this commit towards its parents, exiting at the bottom. */
  outgoing: Edge[];
  width: number;
};

type Lane = { sha: string; color: number } | null;

export function createLayout() {
  const lanes: Lane[] = [];
  let colors = 0;

  /** Free lane closest to `column` (either side), so merge lines stay short. */
  function freeSlot(column: number) {
    for (let distance = 1; distance < lanes.length; distance++) {
      if (column + distance < lanes.length && !lanes[column + distance]) return column + distance;
      if (column - distance >= 0 && !lanes[column - distance]) return column - distance;
    }
    return lanes.length;
  }

  return function place(commit: GraphCommit): RowLayout {
    const before = lanes.length;
    const incoming: Edge[] = [];
    lanes.forEach((lane, index) => {
      if (lane?.sha === commit.sha) incoming.push({ column: index, color: lane.color });
    });
    const column = incoming.length ? incoming[0].column : lanes.findIndex(lane => !lane) >= 0 ? lanes.findIndex(lane => !lane) : lanes.length;
    const color = incoming.length ? incoming[0].color : colors++;
    const through: Edge[] = [];
    lanes.forEach((lane, index) => {
      if (lane && lane.sha !== commit.sha) through.push({ column: index, color: lane.color });
    });
    for (const edge of incoming) lanes[edge.column] = null;

    const outgoing: Edge[] = [];
    const [first, ...others] = commit.parents;
    if (first) {
      lanes[column] = { sha: first, color };
      outgoing.push({ column, color });
    }
    for (const parent of others) {
      let target = lanes.findIndex(lane => lane?.sha === parent);
      if (target < 0) {
        target = freeSlot(column);
        lanes[target] = { sha: parent, color: colors++ };
      }
      outgoing.push({ column: target, color: lanes[target]!.color });
    }
    const width = Math.max(before, lanes.length, column + 1);
    while (lanes.length && !lanes[lanes.length - 1]) lanes.pop();
    return { column, color, through, incoming, outgoing, width };
  };
}

export const laneStep = 12;
export let rowHeight = 28;

/** Set from the density and text size preferences. */
export function setRowHeight(height: number) {
  rowHeight = height;
}
const ns = 'http://www.w3.org/2000/svg';
const x = (column: number) => laneStep * column + laneStep / 2 + 4;

export function laneColor(index: number) {
  return palette[index % palette.length];
}

export function renderRow(row: RowLayout, options: { head?: boolean; virtual?: boolean; merge?: boolean } = {}) {
  const svg = document.createElementNS(ns, 'svg');
  svg.classList.add('graph-lanes');
  svg.setAttribute('aria-hidden', 'true');
  const width = x(row.width);
  const mid = rowHeight / 2;
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(rowHeight));
  svg.setAttribute('viewBox', `0 0 ${width} ${rowHeight}`);
  // Very wide graphs are cropped on the right instead of squeezing the description.
  svg.setAttribute('preserveAspectRatio', 'xMinYMid slice');

  function stroke(d: string, color: number, dashed = false) {
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', d);
    path.setAttribute('stroke', laneColor(color));
    if (dashed) path.setAttribute('stroke-dasharray', '2 3');
    svg.append(path);
  }

  for (const edge of row.through) stroke(`M${x(edge.column)} 0V${rowHeight}`, edge.color);
  const cx = x(row.column);
  for (const edge of row.incoming) {
    const from = x(edge.column);
    stroke(edge.column === row.column ? `M${cx} 0V${mid}` : `M${from} 0C${from} ${mid} ${from} ${mid} ${cx} ${mid}`, edge.color);
  }
  for (const edge of row.outgoing) {
    const to = x(edge.column);
    stroke(edge.column === row.column ? `M${cx} ${mid}V${rowHeight}` : `M${cx} ${mid}C${to} ${mid} ${to} ${mid} ${to} ${rowHeight}`, edge.color, options.virtual);
  }

  const node = document.createElementNS(ns, 'circle');
  node.setAttribute('cx', String(cx));
  node.setAttribute('cy', String(mid));
  const color = laneColor(row.color);
  if (options.virtual || options.merge) {
    node.setAttribute('r', options.virtual ? '3.8' : '3.4');
    node.classList.add('hollow-node');
    node.setAttribute('stroke', color);
    node.setAttribute('stroke-width', '1.5');
    if (options.virtual) node.setAttribute('stroke-dasharray', '2 2');
  } else {
    node.setAttribute('r', '4');
    node.setAttribute('fill', color);
    node.classList.add('commit-node');
  }
  if (options.head) {
    const ring = document.createElementNS(ns, 'circle');
    ring.setAttribute('cx', String(cx));
    ring.setAttribute('cy', String(mid));
    ring.setAttribute('r', '6.5');
    ring.setAttribute('fill', 'none');
    ring.setAttribute('stroke', color);
    ring.setAttribute('stroke-width', '1.2');
    ring.setAttribute('opacity', '.55');
    svg.append(ring);
  }
  svg.append(node);
  return svg;
}
