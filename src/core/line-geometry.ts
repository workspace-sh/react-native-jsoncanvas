import type {EdgeEnd, EdgeSide, Rect} from './types';

// Where a line runs between two cards. The live tree, the recorded Picture
// and a line that follows a card being dragged (worked out on the UI thread,
// hence the worklets) all draw from these, so a line never shifts as one
// takes over from another.

export interface Point {
  x: number;
  y: number;
}

/** Where a line meets a card: the middle of a side or, with none named, its centre. */
export function connectionPoint(node: Rect, side?: EdgeSide): Point {
  'worklet';
  const cx = node.x + node.width / 2;
  const cy = node.y + node.height / 2;
  switch (side) {
    case 'top':
      return {x: cx, y: node.y};
    case 'bottom':
      return {x: cx, y: node.y + node.height};
    case 'left':
      return {x: node.x, y: cy};
    case 'right':
      return {x: node.x + node.width, y: cy};
    default:
      return {x: cx, y: cy};
  }
}

function sideOffset(side: EdgeSide | undefined, curvature: number, fallback: Point): Point {
  'worklet';
  switch (side) {
    case 'left':
      return {x: -curvature, y: 0};
    case 'right':
      return {x: curvature, y: 0};
    case 'top':
      return {x: 0, y: -curvature};
    case 'bottom':
      return {x: 0, y: curvature};
    default:
      return fallback;
  }
}

/**
 * The control points of the curve between two points: bowed by the sides it
 * leaves and arrives at, or towards the other end where none is named.
 */
export function controlPoints(from: Point, to: Point, fromSide?: EdgeSide, toSide?: EdgeSide): {cp1: Point; cp2: Point} {
  'worklet';
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const curvature = Math.min(Math.sqrt(dx * dx + dy * dy) * 0.4, 120);
  const o1 = sideOffset(fromSide, curvature, {x: dx * 0.4, y: dy * 0.4});
  const o2 = sideOffset(toSide, curvature, {x: -dx * 0.4, y: -dy * 0.4});
  return {cp1: {x: from.x + o1.x, y: from.y + o1.y}, cp2: {x: to.x + o2.x, y: to.y + o2.y}};
}

/** The curve's direction where it ends at `p`, coming from its control point. */
export function endAngle(p: Point, cp: Point): number {
  'worklet';
  return Math.atan2(p.y - cp.y, p.x - cp.x);
}

/** An arrow head's length. */
const ARROW = 8;

function arrow(p: Point, angle: number): string {
  'worklet';
  const a1 = angle + Math.PI * 0.8;
  const a2 = angle - Math.PI * 0.8;
  return `M ${p.x} ${p.y} L ${p.x + ARROW * Math.cos(a1)} ${p.y + ARROW * Math.sin(a1)} L ${p.x + ARROW * Math.cos(a2)} ${p.y + ARROW * Math.sin(a2)} Z`;
}

/** A line's parts as SVG paths, and its middle, where its label sits. */
export function edgePaths(
  from: Rect,
  to: Rect,
  ends: {fromSide?: EdgeSide; toSide?: EdgeSide; fromEnd?: EdgeEnd; toEnd?: EdgeEnd},
): {curve: string; arrows: string; middle: Point} {
  'worklet';
  const a = connectionPoint(from, ends.fromSide);
  const b = connectionPoint(to, ends.toSide);
  const {cp1, cp2} = controlPoints(a, b, ends.fromSide, ends.toSide);
  return {
    curve: `M ${a.x} ${a.y} C ${cp1.x} ${cp1.y} ${cp2.x} ${cp2.y} ${b.x} ${b.y}`,
    // An arrow at the end unless it says none; at the start only if it says so.
    arrows: `${ends.fromEnd === 'arrow' ? arrow(a, endAngle(a, cp1)) : ''}${ends.toEnd !== 'none' ? arrow(b, endAngle(b, cp2)) : ''}`,
    middle: {
      x: 0.125 * a.x + 0.375 * cp1.x + 0.375 * cp2.x + 0.125 * b.x,
      y: 0.125 * a.y + 0.375 * cp1.y + 0.375 * cp2.y + 0.125 * b.y,
    },
  };
}

/** How far a point is from a line as it's drawn. */
export function distanceToLine(p: Point, from: Rect, to: Rect, ends: {fromSide?: EdgeSide; toSide?: EdgeSide}): number {
  const a = connectionPoint(from, ends.fromSide);
  const b = connectionPoint(to, ends.toSide);
  const {cp1, cp2} = controlPoints(a, b, ends.fromSide, ends.toSide);
  const at = (t: number): Point => {
    const u = 1 - t;
    return {
      x: u * u * u * a.x + 3 * u * u * t * cp1.x + 3 * u * t * t * cp2.x + t * t * t * b.x,
      y: u * u * u * a.y + 3 * u * u * t * cp1.y + 3 * u * t * t * cp2.y + t * t * t * b.y,
    };
  };
  // The curve as short straight pieces: near enough for a finger.
  let nearest = Infinity;
  let start = a;
  for (let i = 1; i <= 24; i++) {
    const end = at(i / 24);
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const long = dx * dx + dy * dy;
    const along = long === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - start.x) * dx + (p.y - start.y) * dy) / long));
    nearest = Math.min(nearest, Math.hypot(p.x - start.x - along * dx, p.y - start.y - along * dy));
    start = end;
  }
  return nearest;
}
