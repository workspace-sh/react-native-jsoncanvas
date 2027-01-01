import type {CanvasState} from './canvas-state';
import type {CanvasColor, Rect} from './types';

/** A card's colour, or none: one step. */
export function colorCard(state: CanvasState, nodeId: string, color: CanvasColor | null): void {
  const node = state.getNode(nodeId);
  if (!node || node.color === (color ?? undefined)) return;
  const next = {...node};
  if (color === null) delete next.color;
  else next.color = color;
  state.replaceNode(next);
}

/** A card over every other. */
export function bringToFront(state: CanvasState, nodeId: string): void {
  state.placeNode(nodeId, (state.document.nodes?.length ?? 1) - 1);
}

/** A card under every other. */
export function sendToBack(state: CanvasState, nodeId: string): void {
  state.placeNode(nodeId, 0);
}

/** A line that shows what a card is in line with: down the canvas at `x`, or across it at `y`. */
export type Guide = {x: number; from: number; to: number} | {y: number; from: number; to: number};

/**
 * How much further a card at `card` goes to be in line with one of `others`:
 * an edge with an edge or a middle with a middle, whichever is nearest within
 * `reach`, each way by itself. And the guides to draw once it's there.
 */
export function inLine(card: Rect, others: readonly Rect[], reach: number): {dx: number; dy: number; guides: Guide[]} {
  'worklet';
  // Edges with edges and middles with middles only: a middle in line with an edge looks like chance.
  const along = (at: number, size: number, i: number) => at + (size * i) / 2;
  let dx = 0;
  let dy = 0;
  let nearX = reach;
  let nearY = reach;
  let foundX = false;
  let foundY = false;
  for (const o of others) {
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        if ((i === 1) !== (j === 1)) continue;
        const x = along(o.x, o.width, j) - along(card.x, card.width, i);
        const y = along(o.y, o.height, j) - along(card.y, card.height, i);
        if (Math.abs(x) < nearX || (!foundX && Math.abs(x) <= nearX)) {
          nearX = Math.abs(x);
          dx = x;
          foundX = true;
        }
        if (Math.abs(y) < nearY || (!foundY && Math.abs(y) <= nearY)) {
          nearY = Math.abs(y);
          dy = y;
          foundY = true;
        }
      }
    }
  }
  const guides: Guide[] = [];
  const at = {x: card.x + dx, y: card.y + dy, width: card.width, height: card.height};
  const same = (a: number, b: number) => Math.abs(a - b) < 0.01;
  for (let i = 0; i < 3; i++) {
    const x = along(at.x, at.width, i);
    const y = along(at.y, at.height, i);
    let top = at.y;
    let bottom = at.y + at.height;
    let left = at.x;
    let right = at.x + at.width;
    let downTo = false;
    let acrossTo = false;
    for (const o of others) {
      for (let j = 0; j < 3; j++) {
        if ((i === 1) !== (j === 1)) continue;
        if (foundX && same(along(o.x, o.width, j), x)) {
          top = Math.min(top, o.y);
          bottom = Math.max(bottom, o.y + o.height);
          downTo = true;
        }
        if (foundY && same(along(o.y, o.height, j), y)) {
          left = Math.min(left, o.x);
          right = Math.max(right, o.x + o.width);
          acrossTo = true;
        }
      }
    }
    if (downTo) guides.push({x, from: top, to: bottom});
    if (acrossTo) guides.push({y, from: left, to: right});
  }
  return {dx, dy, guides};
}
