import {cardAt, type CanvasNode, type CanvasState, type EdgeSide, type Rect, type ResizeHandle} from './index';

/** How near a group's edge a tap is on the group, in points on screen: further in is the canvas in it. */
const GROUP_EDGE = 14;
/** How near a tap counts as on a line, in points. */
export const LINE_REACH = 14;
/** How far outside a card's corner its handle reaches, in points: a 44-point target around it. */
const HANDLE_REACH = 24;

/** A group's label stands on its top edge: about this high, with the gap. (Defined above the worklets that use it: one takes what it needs as it's made.) */
const LABEL_HEIGHT = 34;

/**
 * What a tap at a point is on, in a canvas that can be edited: the card in
 * front there, or a group by its edge or its label. A group's inside is
 * empty canvas, or a group that fills the screen would be all there is to
 * tap, and to drag.
 */
export function selectableAt(state: CanvasState, x: number, y: number, scale: number): CanvasNode | null {
  const hit = cardAt(state, x, y);
  if (hit && hit.type !== 'group') return hit;
  const edge = GROUP_EDGE / scale;
  const near = state
    .getNodesInViewport({x: x - edge, y: y - edge - LABEL_HEIGHT, width: edge * 2, height: edge * 2 + LABEL_HEIGHT * 2})
    .filter(n => n.type === 'group')
    .filter(n => {
      const outside = x < n.x - edge || y < n.y - edge || x > n.x + n.width + edge || y > n.y + n.height + edge;
      const deepInside = x > n.x + edge && y > n.y + edge && x < n.x + n.width - edge && y < n.y + n.height - edge;
      const onLabel = !!n.label && x >= n.x && x <= n.x + Math.min(n.width, labelWidth(n.label)) && y <= n.y && y >= n.y - LABEL_HEIGHT;
      return onLabel || (!outside && !deepInside);
    });
  return near.length > 0 ? near.reduce((a, b) => (a.width * a.height <= b.width * b.height ? a : b)) : null;
}

/**
 * What a hold at a point is on: in a canvas that can be edited, what a tap
 * there selects (a group by its name or its edge, as its inside is where new
 * cards go). In one that can't, the front-most card, or the group around it.
 */
export function heldAt(state: CanvasState, x: number, y: number, scale: number, editable: boolean): CanvasNode | null {
  return editable ? selectableAt(state, x, y, scale) : cardAt(state, x, y);
}

/** The cards as a press finds them on the UI thread: five numbers each (place, size, and the width of a group's label, or -1 for a card), in the file's order. */
export type PressMap = number[];

export function pressMap(nodes: CanvasNode[]): PressMap {
  return nodes.flatMap(n => [n.x, n.y, n.width, n.height, n.type === 'group' ? (n.label ? Math.min(n.width, labelWidth(n.label)) : 0) : -1]);
}

/**
 * Which card a press at a point is on, by its place in the map, or -1: what
 * `selectableAt` finds there, known without leaving the UI thread. A mouse
 * moves a card with the press that selects it, and a drag can't wait.
 */
export function pressedAt(map: PressMap, x: number, y: number, scale: number): number {
  'worklet';
  const edge = GROUP_EDGE / scale;
  let group = -1;
  let least = Infinity;
  for (let i = map.length / 5 - 1; i >= 0; i--) {
    const left = map[i * 5]!;
    const top = map[i * 5 + 1]!;
    const right = left + map[i * 5 + 2]!;
    const bottom = top + map[i * 5 + 3]!;
    const label = map[i * 5 + 4]!;
    if (label < 0) {
      if (x >= left && x <= right && y >= top && y <= bottom) return i;
      continue;
    }
    const outside = x < left - edge || y < top - edge || x > right + edge || y > bottom + edge;
    const deepInside = x > left + edge && y > top + edge && x < right - edge && y < bottom - edge;
    const onLabel = label > 0 && x >= left && x <= left + label && y <= top && y >= top - LABEL_HEIGHT;
    const area = (right - left) * (bottom - top);
    if ((onLabel || (!outside && !deepInside)) && area <= least) {
      least = area;
      group = i;
    }
  }
  return group;
}

/** About how wide a label is. */
const labelWidth = (label: string): number => 20 + label.length * 9;

/** How far outside the middle of a card's side the dot is that a line is drawn from, in points. */
export const DOT_AWAY = 24;
/** How near a dot counts as on it. */
const DOT_REACH = 22;

/** The side whose dot is at a point on screen, for the selected card drawn at `card`: none where a corner is nearer. */
export function dotAt(card: Rect, x: number, y: number): EdgeSide | null {
  'worklet';
  const cx = card.x + card.width / 2;
  const cy = card.y + card.height / 2;
  const right = card.x + card.width;
  const bottom = card.y + card.height;
  const far = (px: number, py: number) => Math.hypot(x - px, y - py);
  const corner = Math.min(far(card.x, card.y), far(right, card.y), far(card.x, bottom), far(right, bottom));
  let side: EdgeSide | null = null;
  let nearest = Math.min(DOT_REACH, corner);
  const dots: [EdgeSide, number, number][] = [
    ['top', cx, card.y - DOT_AWAY],
    ['right', right + DOT_AWAY, cy],
    ['bottom', cx, bottom + DOT_AWAY],
    ['left', card.x - DOT_AWAY, cy],
  ];
  for (const [name, px, py] of dots) {
    if (far(px, py) < nearest) {
      nearest = far(px, py);
      side = name;
    }
  }
  return side;
}

/** What a drag does: moves the card, drags a corner, or draws a line from a side. */
export type Grab = 'move' | ResizeHandle | EdgeSide;

export function isSide(grab: Grab | null): grab is EdgeSide {
  'worklet';
  return grab === 'top' || grab === 'right' || grab === 'bottom' || grab === 'left';
}

/** What a drag that starts at a point on screen does to the selected card, drawn at `card` on screen. */
export function grabAt(card: Rect, x: number, y: number): Grab | null {
  'worklet';
  const dot = dotAt(card, x, y);
  if (dot !== null) return dot;
  const right = card.x + card.width;
  const bottom = card.y + card.height;
  if (x < card.x - HANDLE_REACH || y < card.y - HANDLE_REACH || x > right + HANDLE_REACH || y > bottom + HANDLE_REACH) return null;
  // Inside a small card the handles give way, so there's always a middle to move it by.
  const inX = Math.min(HANDLE_REACH, card.width / 4);
  const inY = Math.min(HANDLE_REACH, card.height / 4);
  const left = x <= card.x + inX;
  const atRight = x >= right - inX;
  const top = y <= card.y + inY;
  const atBottom = y >= bottom - inY;
  if (top && left) return 'top-left';
  if (top && atRight) return 'top-right';
  if (atBottom && left) return 'bottom-left';
  if (atBottom && atRight) return 'bottom-right';
  return x >= card.x && x <= right && y >= card.y && y <= bottom ? 'move' : null;
}

/** How far the canvas moves along in `ms`, for a finger that holds a card this near an edge. In points; positive moves it right or down. */
export function edgeScroll(at: number, from: number, to: number, ms: number): number {
  'worklet';
  const zone = 56;
  const speed = 0.7; // points a millisecond, at the very edge
  const before = from + zone - at;
  const after = at - (to - zone);
  if (before > 0) return Math.min(1, before / zone) * speed * ms;
  if (after > 0) return -Math.min(1, after / zone) * speed * ms;
  return 0;
}

/**
 * Where the camera goes for all of a card to be seen, in what the bars
 * leave: no further than it has to, further out only for a card too big for
 * the screen as it is, and nowhere if it's seen already (null).
 */
export function revealCamera(
  card: Rect,
  now: {tx: number; ty: number; s: number},
  area: {width: number; top: number; bottom: number; left?: number},
  minScale: number,
): {tx: number; ty: number; s: number} | null {
  const margin = 20;
  const from = area.left ?? 0;
  const width = area.width - from - margin * 2;
  const height = area.bottom - area.top - margin * 2;
  if (width <= 0 || height <= 0) return null;
  const s = Math.max(minScale, Math.min(now.s, width / card.width, height / card.height));
  // Zoomed about the middle of what's seen, so the rest stays where it was.
  const midX = (from + area.width) / 2;
  const midY = (area.top + area.bottom) / 2;
  const left = midX - ((midX - now.tx) / now.s - card.x) * s;
  const top = midY - ((midY - now.ty) / now.s - card.y) * s;
  const within = (at: number, size: number, start: number, room: number) => Math.max(start, Math.min(at, start + room - size));
  const tx = within(left, card.width * s, from + margin, width) - card.x * s;
  const ty = within(top, card.height * s, area.top + margin, height) - card.y * s;
  return s === now.s && Math.abs(tx - now.tx) < 0.5 && Math.abs(ty - now.ty) < 0.5 ? null : {tx, ty, s};
}

/** Where the camera goes for a card to be written in: its text a readable size, and it whole across the screen if it can be. */
export function writingCamera(card: Rect, area: {width: number; top: number; bottom: number}): {tx: number; ty: number; s: number} {
  const margin = 12;
  const s = Math.max(0.5, Math.min(1.3, (area.width - margin * 2) / card.width));
  const room = area.bottom - area.top;
  const width = card.width * s;
  // Low enough to be near where it was, high enough to grow.
  const down = Math.max(margin, Math.min(room * 0.25, (room - card.height * s) / 2));
  return {
    // A card too wide even so starts at the left.
    tx: (width <= area.width - margin * 2 ? (area.width - width) / 2 : margin) - card.x * s,
    ty: area.top + down - card.y * s,
    s,
  };
}

/** The least size a card's body text is written at on a desktop, as a part of its full size. */
const LEAST_WRITING_SCALE = 0.85;

/**
 * Where the camera is for a card to be written in where there's no keyboard
 * to make room for: where it is now, if all of the card is in sight and its
 * text can be read. Zoomed out further than that, in to its full size.
 */
export function deskWritingCamera(
  card: Rect,
  now: {tx: number; ty: number; s: number},
  area: {width: number; top: number; bottom: number; left: number},
  minScale: number,
): {tx: number; ty: number; s: number} {
  let from = now;
  if (now.s < LEAST_WRITING_SCALE) {
    // In about the card's own middle, so it stays under the pointer.
    const x = card.x + card.width / 2;
    const y = card.y + card.height / 2;
    from = {tx: now.tx + x * (now.s - 1), ty: now.ty + y * (now.s - 1), s: 1};
  }
  return revealCamera(card, from, area, minScale) ?? from;
}

/**
 * Where the camera is once the writing has gone on in another card: as it is,
 * where all of that one can be seen. Else moved no further than it takes, and
 * never zoomed: the text stays the size it was. A card higher than there's room
 * for is seen from its top.
 */
export function followingCamera(
  card: Rect,
  now: {tx: number; ty: number; s: number},
  area: {width: number; top: number; bottom: number; left?: number},
): {tx: number; ty: number; s: number} {
  const margin = 12;
  const within = (at: number, size: number, from: number, to: number) => Math.max(from + margin, Math.min(at, to - margin - size));
  const [x, y] = [card.x * now.s + now.tx, card.y * now.s + now.ty];
  const [width, height] = [card.width * now.s, card.height * now.s];
  const left = area.left ?? 0;
  const seen = (at: number, size: number, from: number, to: number) => at >= from && at + size <= to;
  const tx = seen(x, width, left, area.width) ? now.tx : now.tx + within(x, width, left, area.width) - x;
  const ty = seen(y, height, area.top, area.bottom) ? now.ty : now.ty + within(y, height, area.top, area.bottom) - y;
  return tx === now.tx && ty === now.ty ? now : {tx, ty, s: now.s};
}

/** The pointer's shape over a selected card: what a drag from there would do. */
export function cursorFor(grab: Grab | null): 'auto' | 'crosshair' | 'nwse-resize' | 'nesw-resize' {
  if (isSide(grab)) return 'crosshair';
  if (grab === 'top-left' || grab === 'bottom-right') return 'nwse-resize';
  if (grab === 'top-right' || grab === 'bottom-left') return 'nesw-resize';
  return 'auto';
}
