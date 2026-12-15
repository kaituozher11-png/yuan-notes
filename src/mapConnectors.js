export const SIDES = ['top', 'right', 'bottom', 'left'];
const vectors = { top: [0, -1], right: [1, 0], bottom: [0, 1], left: [-1, 0] };

export function validRouting(edge) {
  return [edge.fromSide, edge.toSide].every(side => side === undefined || side === 'auto' || SIDES.includes(side)) &&
    (edge.bend === undefined || (edge.bend && [edge.bend.x, edge.bend.y].every(n => Number.isFinite(n) && Math.abs(n) <= 32000)));
}

export function portPoint(box, side, offset = 0) {
  const [dx, dy] = vectors[side];
  return { x: box.x + box.width / 2 + dx * (box.width / 2 + offset),
    y: box.y + box.height / 2 + dy * (box.height / 2 + offset) };
}

const middle = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const coord = p => p.x + ' ' + p.y;
const distance = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

function crosses(a, b, box) {
  return Math.min(a.x, b.x) < box.x + box.width && Math.max(a.x, b.x) > box.x &&
    Math.min(a.y, b.y) < box.y + box.height && Math.max(a.y, b.y) > box.y;
}

// Try the shortest doglegs first, then channels outside obstructing nodes.
function orthogonal(a, b, obstacles) {
  const mid = middle(a, b);
  const horizontal = y => [a, { x: a.x, y }, { x: b.x, y }, b];
  const vertical = x => [a, { x, y: a.y }, { x, y: b.y }, b];
  const options = [vertical(mid.x), horizontal(mid.y), vertical(a.x), horizontal(a.y)];
  const blockers = new Set();
  function clear(path) {
    for (let i = 1; i < path.length; i++) {
      for (const box of obstacles) {
        if (crosses(path[i - 1], path[i], box)) { blockers.add(box); return false; }
      }
    }
    return true;
  }
  for (const path of options) if (clear(path)) return path;
  const detours = [];
  for (const box of blockers) {
    detours.push(vertical(box.x - 16), vertical(box.x + box.width + 16),
      horizontal(box.y - 16), horizontal(box.y + box.height + 16));
  }
  const length = path => path.slice(1).reduce((sum, p, i) => sum + distance(path[i], p), 0);
  return detours.sort((p, q) => length(p) - length(q)).find(clear) || options[0];
}

function compact(points) {
  const result = [];
  for (const p of points) {
    const a = result.at(-2), b = result.at(-1);
    if (b && !distance(b, p)) continue;
    if (a && (a.x === b.x && b.x === p.x || a.y === b.y && b.y === p.y) &&
        distance(a, p) === distance(a, b) + distance(b, p)) result.pop();
    result.push(p);
  }
  return result;
}

function halfway(points) {
  let remaining = points.slice(1).reduce((sum, p, i) => sum + distance(points[i], p), 0) / 2;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i], length = distance(a, b);
    if (length && remaining <= length) return { x: a.x + (b.x - a.x) * remaining / length, y: a.y + (b.y - a.y) * remaining / length };
    remaining -= length;
  }
  return points[0];
}

export function connectorGeometry(from, to, edge, obstacles = [from, to]) {
  const gapX = Math.max(to.x - from.x - from.width, from.x - to.x - to.width);
  const gapY = Math.max(to.y - from.y - from.height, from.y - to.y - to.height);
  const vertical = gapY > 0 && (gapX <= 0 || gapY > gapX * 4);
  const sides = vertical ? (to.y > from.y ? ['bottom', 'top'] : ['top', 'bottom'])
    : (to.x > from.x ? ['right', 'left'] : ['left', 'right']);
  const fromSide = SIDES.includes(edge.fromSide) ? edge.fromSide : sides[0];
  const toSide = SIDES.includes(edge.toSide) ? edge.toSide : sides[1];
  const start = portPoint(from, fromSide), end = portPoint(to, toSide);
  const center = middle(start, end);
  const bend = edge.bend && validRouting(edge) ? { x: center.x + edge.bend.x, y: center.y + edge.bend.y } : null;
  const base = { start, end, center, fromSide, toSide };
  if (edge.style === 'straight') {
    return { ...base, path: 'M ' + coord(start) + ' L ' + coord(end), label: center, points: [start, end] };
  }
  if (edge.style === 'elbow') {
    const stub = Math.min(20, Math.max(2, (vertical ? gapY : gapX) / 3));
    const a = portPoint(from, fromSide, stub), b = portPoint(to, toSide, stub);
    const route = bend ? [...orthogonal(a, bend, obstacles), ...orthogonal(bend, b, obstacles)] : orthogonal(a, b, obstacles);
    const points = compact([start, ...route, end]);
    const label = halfway(points);
    return { ...base, points, path: 'M ' + points.map(coord).join(' L '), label, handle: bend || label };
  }
  const offset = Math.max(24, Math.min(260, Math.hypot(end.x - start.x, end.y - start.y) * .45));
  const a = portPoint(from, fromSide, offset), b = portPoint(to, toSide, offset);
  const handle = bend || { x: (start.x + 3 * a.x + 3 * b.x + end.x) / 8,
    y: (start.y + 3 * a.y + 3 * b.y + end.y) / 8 };
  let points = [start, a, b, end];
  let path = 'M ' + coord(start) + ' C ' + [a, b, end].map(coord).join(', ');
  if (bend) {
    const before = { x: bend.x - (end.x - start.x) / 6, y: bend.y - (end.y - start.y) / 6 };
    const after = { x: 2 * bend.x - before.x, y: 2 * bend.y - before.y };
    points = [start, a, before, bend, after, b, end];
    path = 'M ' + coord(start) + ' C ' + points.slice(1).map(coord).join(', ');
  }
  return { ...base, path, points, handle, label: handle };
}

