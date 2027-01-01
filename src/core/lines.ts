import type {CanvasState} from './canvas-state';
import type {CanvasColor, CanvasEdge, EdgeSide, Rect} from './types';
import {freePlace, NEW_TEXT_CARD} from './editing';
import {newId} from './ids';
import {connectionPoint, distanceToLine, type Point} from './line-geometry';

/** The side of a card that faces a point. */
export function sideTowards(card: Rect, to: Point): EdgeSide {
  'worklet';
  const dx = to.x - (card.x + card.width / 2);
  const dy = to.y - (card.y + card.height / 2);
  // Against the card's own shape: a point above the corner of a wide card is above it.
  if (Math.abs(dx) * card.height > Math.abs(dy) * card.width) return dx > 0 ? 'right' : 'left';
  return dy > 0 ? 'bottom' : 'top';
}

/** `line` without the fields that are only its default. */
function plain(line: CanvasEdge): CanvasEdge {
  const out = {...line};
  for (const key of ['fromSide', 'toSide', 'fromEnd', 'toEnd', 'color', 'label'] as const) if (out[key] === undefined) delete out[key];
  return out;
}

/**
 * A line from a card's side to another card, at the side that faces where it
 * comes from: one step. Its id; null to the card itself, to one that isn't
 * there, or where there's a line from that side to that card already.
 */
export function connect(state: CanvasState, fromId: string, fromSide: EdgeSide, toId: string): string | null {
  const from = state.getNode(fromId);
  const to = state.getNode(toId);
  if (!from || !to || fromId === toId) return null;
  if (state.getEdgesForNode(fromId).some(e => e.fromNode === fromId && e.toNode === toId && e.fromSide === fromSide)) return null;
  const id = newId(taken => state.getEdge(taken) !== undefined);
  state.addEdge({id, fromNode: fromId, fromSide, toNode: toId, toSide: sideTowards(to, connectionPoint(from, fromSide))});
  return id;
}

/**
 * Whether a line let go at `at`, over no other card, asks for a new one. Not
 * when it was let go over the card it came from, or within `least` of where it
 * began: that's a change of mind.
 */
export function asksForCard(from: Rect, fromSide: EdgeSide, at: Point, least: number): boolean {
  if (at.x >= from.x && at.x <= from.x + from.width && at.y >= from.y && at.y <= from.y + from.height) return false;
  const start = connectionPoint(from, fromSide);
  return Math.hypot(at.x - start.x, at.y - start.y) >= least;
}

/** Where a new card goes for a line let go at `at` to meet the middle of the side it comes to. */
export function newCardAt(from: Rect, fromSide: EdgeSide, at: Point, size: {width: number; height: number} = NEW_TEXT_CARD): Rect {
  const around = {x: at.x - size.width / 2, y: at.y - size.height / 2, ...size};
  switch (sideTowards(around, connectionPoint(from, fromSide))) {
    case 'left':
      return {...around, x: at.x};
    case 'right':
      return {...around, x: at.x - size.width};
    case 'top':
      return {...around, y: at.y};
    default:
      return {...around, y: at.y - size.height};
  }
}

/** How far from a card one joined to it is put, when nothing says where. */
const APART = 80;

/** Where a new card goes for a line from a card's side: straight out from it, or where there's room near there. */
export function newCardBeside(state: CanvasState, from: Rect, fromSide: EdgeSide, size: {width: number; height: number} = NEW_TEXT_CARD): Rect {
  const out = connectionPoint(from, fromSide);
  if (fromSide === 'left' || fromSide === 'right') out.x += fromSide === 'left' ? -APART : APART;
  else out.y += fromSide === 'top' ? -APART : APART;
  const at = newCardAt(from, fromSide, out, size);
  return freePlace(state, {x: at.x + size.width / 2, y: at.y + size.height / 2}, size);
}

/** A new text card at `place` with a line to it from a card's side: one step, named `step(id)`. The new card's id. */
export function connectToNew(state: CanvasState, fromId: string, fromSide: EdgeSide, place: Rect, step?: (id: string) => string): string | null {
  if (!state.getNode(fromId)) return null;
  const id = newId(taken => state.getNode(taken) !== undefined);
  state.transact(() => {
    state.addNode({id, type: 'text', x: Math.round(place.x), y: Math.round(place.y), width: place.width, height: place.height, text: ''});
    connect(state, fromId, fromSide, id);
  }, step?.(id));
  return id;
}

/** The line at a point, the nearest within `reach`, or null. */
export function lineAt(state: CanvasState, x: number, y: number, reach: number): CanvasEdge | null {
  let best: CanvasEdge | null = null;
  let nearest = reach;
  for (const edge of state.document.edges ?? []) {
    const from = state.getNode(edge.fromNode);
    const to = state.getNode(edge.toNode);
    if (!from || !to) continue;
    const far = distanceToLine({x, y}, from, to, edge);
    if (far <= nearest) {
      nearest = far;
      best = edge;
    }
  }
  return best;
}

/** Which ends of a line have an arrow. */
export type Arrows = 'none' | 'to' | 'from' | 'both';

export function arrowsOf(line: CanvasEdge): Arrows {
  // As the format has it: an arrow where it goes to unless it says none, none where it comes from unless it says so.
  const to = line.toEnd !== 'none';
  const from = line.fromEnd === 'arrow';
  return to ? (from ? 'both' : 'to') : from ? 'from' : 'none';
}

/** Change a line's arrows, its label or its colour, in one step: what isn't named stays, and so do fields we don't know. */
export function changeLine(state: CanvasState, edgeId: string, to: {arrows?: Arrows; label?: string; color?: CanvasColor | null}): void {
  const was = state.getEdge(edgeId);
  if (!was) return;
  const line: CanvasEdge = {...was};
  if (to.arrows !== undefined && to.arrows !== arrowsOf(was)) {
    line.toEnd = to.arrows === 'to' || to.arrows === 'both' ? undefined : 'none';
    line.fromEnd = to.arrows === 'from' || to.arrows === 'both' ? 'arrow' : undefined;
  }
  if (to.label !== undefined) line.label = to.label.trim() || undefined;
  if (to.color !== undefined) line.color = to.color ?? undefined;
  const next = plain(line);
  if (JSON.stringify(next) !== JSON.stringify(was)) state.replaceEdge(next);
}
