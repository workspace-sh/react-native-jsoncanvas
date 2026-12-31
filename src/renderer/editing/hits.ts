import {cardAt, type CanvasNode, type CanvasState, type Rect, type ResizeHandle} from '../../core';

/** How near a group's edge a tap is on the group, in points on screen: further in is the canvas in it. */
const GROUP_EDGE = 14;
/** How far outside a card's corner its handle reaches, in points: a 44-point target around it. */
const HANDLE_REACH = 24;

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

/** A group's label stands on its top edge: about this high, with the gap. */
const LABEL_HEIGHT = 34;
/** About how wide a label is. */
const labelWidth = (label: string): number => 20 + label.length * 9;

/** What a drag that starts at a point on screen does to the selected card, drawn at `card` on screen. */
export function grabAt(card: Rect, x: number, y: number): 'move' | ResizeHandle | null {
  'worklet';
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
  area: {width: number; top: number; bottom: number},
  minScale: number,
): {tx: number; ty: number; s: number} | null {
  const margin = 20;
  const width = area.width - margin * 2;
  const height = area.bottom - area.top - margin * 2;
  if (width <= 0 || height <= 0) return null;
  const s = Math.max(minScale, Math.min(now.s, width / card.width, height / card.height));
  // Zoomed about the middle of what's seen, so the rest stays where it was.
  const midX = area.width / 2;
  const midY = (area.top + area.bottom) / 2;
  const left = midX - ((midX - now.tx) / now.s - card.x) * s;
  const top = midY - ((midY - now.ty) / now.s - card.y) * s;
  const within = (at: number, size: number, from: number, room: number) => Math.max(from, Math.min(at, from + room - size));
  const tx = within(left, card.width * s, margin, width) - card.x * s;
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
