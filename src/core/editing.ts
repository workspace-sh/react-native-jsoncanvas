import type {CanvasDocument, CanvasNode, GroupNode, Rect, TextNode} from './types';
import type {CanvasState} from './canvas-state';
import {newId} from './ids';

/** A new text card's size: as wide as a phrase, one line high. It grows as it's written in. */
export const NEW_TEXT_CARD = {width: 260, height: 60} as const;

/** What a new card holds: a card without its id, its place or its size. */
export type NewCard =
  | {type: 'text'; text: string}
  | {type: 'link'; url: string}
  | {type: 'file'; file: string; subpath?: string}
  | {type: 'group'; label?: string};

/** The size a new card of each kind is made, when nothing else says. */
export const NEW_CARD_SIZE: Record<NewCard['type'], {width: number; height: number}> = {
  text: NEW_TEXT_CARD,
  link: {width: 260, height: 80},
  file: {width: 280, height: 200},
  group: {width: 420, height: 300},
};

/** The smallest a card can be made by its handles. */
export const MIN_CARD = {width: 80, height: 44} as const;

/** The room kept between cards that are put beside each other. */
const GAP = 20;

/** A card's corners, as the handles that resize it are named. */
export type ResizeHandle = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

const rounded = (r: Rect): Rect => ({x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height)});

/**
 * Where something of `size` can go near `centre` without covering a card:
 * there, or the nearest free place in rings around it. A group is no
 * obstacle: things go in it. With no room nearby, beside the last tried.
 */
export function freePlace(state: CanvasState, centre: {x: number; y: number}, size: {width: number; height: number}): Rect {
  const at = (col: number, row: number): Rect => ({
    x: centre.x - size.width / 2 + col * (size.width + GAP),
    y: centre.y - size.height / 2 + row * (size.height + GAP),
    ...size,
  });
  const free = (r: Rect) =>
    !state.getNodesInViewport(r).some(n => n.type !== 'group' && overlaps(r, n));
  for (let ring = 0; ring <= 6; ring++) {
    const places: Rect[] = [];
    for (let row = -ring; row <= ring; row++) {
      for (let col = -ring; col <= ring; col++) {
        if (Math.max(Math.abs(row), Math.abs(col)) === ring) places.push(at(col, row));
      }
    }
    // The nearest first; below before above, right before left.
    const far = (r: Rect) => Math.hypot(r.x - at(0, 0).x, r.y - at(0, 0).y);
    places.sort((a, b) => far(a) - far(b) || b.y - a.y || b.x - a.x);
    const place = places.find(free);
    if (place) return rounded(place);
  }
  return rounded(at(0, 7));
}

/** A new text card at `frame`, on top, as a step of its own or named `step(id)`. Its id. */
export function addTextCard(state: CanvasState, frame: Rect, text = '', step?: (id: string) => string): string {
  const id = newId(taken => state.getNode(taken) !== undefined);
  const node: TextNode = {id, type: 'text', ...rounded(frame), text};
  state.transact(() => state.addNode(node), step?.(id));
  return id;
}

/** A new card of any kind at `frame`, on top, in a step of its own. Its id. */
export function addCard(state: CanvasState, frame: Rect, card: NewCard): string {
  const id = newId(taken => state.getNode(taken) !== undefined);
  state.transact(() => state.addNode({id, ...rounded(frame), ...card}));
  return id;
}

/** The fields that are a kind's own: what a card leaves behind when it becomes another kind. */
const OWN_FIELDS = ['type', 'text', 'url', 'file', 'subpath'];

/**
 * A card made another kind, in one step: its place, its size, its colour, its
 * lines and any field we don't know stay. A group is no kind of card's
 * content, so it neither becomes one nor is made of one.
 */
export function changeCard(state: CanvasState, nodeId: string, to: Exclude<NewCard, {type: 'group'}>): void {
  const node = state.getNode(nodeId);
  if (!node || node.type === 'group') return;
  const kept = Object.fromEntries(Object.entries(node).filter(([key]) => !OWN_FIELDS.includes(key)));
  state.replaceNode({...kept, ...to} as CanvasNode);
}

/** A group's name, on its label; an empty one takes the label away. */
export function nameGroup(state: CanvasState, nodeId: string, name: string): void {
  const node = state.getNode(nodeId);
  if (node?.type !== 'group') return;
  const label = name.trim();
  if (label === (node.label ?? '')) return;
  const rest = {...node};
  delete rest.label;
  state.replaceNode(label === '' ? rest : {...rest, label});
}

/** `frame` with the corner `handle` dragged by (dx, dy): the opposite corner stays, and it's never smaller than `min`. */
export function resizedBy(frame: Rect, handle: ResizeHandle, dx: number, dy: number, min: {width: number; height: number} = MIN_CARD): Rect {
  'worklet';
  const left = handle === 'top-left' || handle === 'bottom-left';
  const top = handle === 'top-left' || handle === 'top-right';
  // A card already smaller than the least isn't made larger by a touch.
  const minWidth = Math.min(min.width, frame.width);
  const minHeight = Math.min(min.height, frame.height);
  const width = Math.max(minWidth, frame.width + (left ? -dx : dx));
  const height = Math.max(minHeight, frame.height + (top ? -dy : dy));
  return {
    x: left ? frame.x + frame.width - width : frame.x,
    y: top ? frame.y + frame.height - height : frame.y,
    width,
    height,
  };
}

/** What moves with a card: itself and, for a group, everything wholly inside it. */
export function movesWith(state: CanvasState, nodeId: string): CanvasNode[] {
  const node = state.getNode(nodeId);
  if (!node) return [];
  if (node.type !== 'group') return [node];
  const inside = (n: CanvasNode) =>
    n.id !== node.id && n.x >= node.x && n.y >= node.y && n.x + n.width <= node.x + node.width && n.y + n.height <= node.y + node.height;
  return [node, ...state.getNodesInViewport(node).filter(inside)];
}

/** Move a card by (dx, dy), and with a group what's in it: one step, and one with the last of the same `step`. */
export function moveBy(state: CanvasState, nodeId: string, dx: number, dy: number, step?: string): void {
  const x = Math.round(dx);
  const y = Math.round(dy);
  if (x === 0 && y === 0) return;
  state.transact(() => {
    for (const node of movesWith(state, nodeId)) state.moveNode(node.id, Math.round(node.x + x), Math.round(node.y + y));
  }, step);
}

/** Put a card at `frame`, its place and its size: one step. */
export function setFrame(state: CanvasState, nodeId: string, frame: Rect): void {
  const node = state.getNode(nodeId);
  if (!node) return;
  const to = rounded(frame);
  state.transact(() => {
    if (to.x !== node.x || to.y !== node.y) state.moveNode(nodeId, to.x, to.y);
    if (to.width !== node.width || to.height !== node.height) state.resizeNode(nodeId, to.width, to.height);
  });
}

/** A card's text as it was written, and the height it then needs, if it's to be taller: one step, and one with the last of the same `step`. */
export function writeText(state: CanvasState, nodeId: string, text: string, height?: number, step?: string): void {
  const node = state.getNode(nodeId);
  if (node?.type !== 'text') return;
  state.transact(() => {
    if (node.text !== text) state.updateTextNodeText(nodeId, text);
    if (height !== undefined && Math.round(height) > node.height) state.resizeNode(nodeId, node.width, Math.round(height));
  }, step);
}

/** A copy of a card beside it, on top: a group with what's in it, and the lines between them. The copy's id. */
export function duplicate(state: CanvasState, nodeId: string): string | null {
  const node = state.getNode(nodeId);
  if (!node) return null;
  const originals = movesWith(state, nodeId);
  const by = {x: 24, y: 24};
  // Not on top of an earlier copy.
  const taken = () => (state.document.nodes ?? []).some(n => n.x === node.x + by.x && n.y === node.y + by.y && n.type === node.type);
  while (taken()) {
    by.x += 24;
    by.y += 24;
  }
  const ids = new Map<string, string>();
  for (const n of originals) ids.set(n.id, newId(id => state.getNode(id) !== undefined));
  const lines = (state.document.edges ?? []).filter(e => ids.has(e.fromNode) && ids.has(e.toNode));
  state.transact(() => {
    for (const n of originals) state.addNode({...n, id: ids.get(n.id)!, x: n.x + by.x, y: n.y + by.y});
    for (const e of lines) {
      state.addEdge({...e, id: newId(id => state.getEdge(id) !== undefined), fromNode: ids.get(e.fromNode)!, toNode: ids.get(e.toNode)!});
    }
  });
  return ids.get(nodeId)!;
}

/** The front-most card at a point, a card in a group before the group: what a tap there is on. */
export function cardAt(state: CanvasState, x: number, y: number): CanvasNode | null {
  const hits = state.hitTest(x, y);
  if (hits.length === 0) return null;
  const order = new Map((state.document.nodes ?? []).map((n, i) => [n.id, i] as const));
  const cards = hits.filter(n => n.type !== 'group');
  if (cards.length > 0) return cards.reduce((a, b) => (order.get(a.id)! > order.get(b.id)! ? a : b));
  // Groups in groups: the innermost.
  return (hits as GroupNode[]).reduce((a, b) => (a.width * a.height <= b.width * b.height ? a : b));
}

const sameItem = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * Whether two versions of a canvas hold the same: every card and line, in the
 * same order, and every other field, those we don't know too. Their text can
 * differ all the same: a file laid out as `serializeCanvas` wouldn't isn't
 * changed by being read.
 */
export function sameDocument(a: CanvasDocument, b: CanvasDocument): boolean {
  const items = (x: readonly unknown[] = [], y: readonly unknown[] = []) =>
    x === y || (x.length === y.length && x.every((item, i) => sameItem(item, y[i])));
  const others = ({nodes: _nodes, edges: _edges, ...rest}: CanvasDocument) => rest;
  return a === b || (items(a.nodes, b.nodes) && items(a.edges, b.edges) && sameItem(others(a), others(b)));
}

/**
 * `next` with every card and line that is as it was in `before` being the very
 * same object: a canvas read again after another device changed one card is
 * drawn again only where it changed.
 */
export function keepUnchanged(next: CanvasDocument, before: CanvasDocument): CanvasDocument {
  const keep = <T extends {id: string}>(items: T[] | undefined, was: T[] | undefined): T[] | undefined => {
    const old = new Map((was ?? []).map(item => [item.id, item] as const));
    return items?.map(item => {
      const same = old.get(item.id);
      return same && sameItem(same, item) ? same : item;
    });
  };
  return {...next, nodes: keep(next.nodes, before.nodes), edges: keep(next.edges, before.edges)};
}
