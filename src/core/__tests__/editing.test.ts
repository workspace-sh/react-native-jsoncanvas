import {createCanvasState, type CanvasState} from '../canvas-state';
import {addCard, addTextCard, cardAt, changeCard, duplicate, freePlace, moveBy, movesWith, nameGroup, NEW_CARD_SIZE, resizedBy, setFrame, writeText} from '../editing';
import {newId, withDistinctIds} from '../ids';
import {parseCanvas, serializeCanvas} from '../serialization';
import type {CanvasDocument, CanvasEdge, CanvasNode} from '../types';

const card = (id: string, x: number, y: number, width = 100, height = 60, text = id): CanvasNode => ({id, type: 'text', x, y, width, height, text});
const line = (id: string, fromNode: string, toNode: string): CanvasEdge => ({id, fromNode, toNode});

const doc = (): CanvasDocument => ({
  nodes: [
    {id: 'g', type: 'group', x: 0, y: 0, width: 400, height: 300, label: 'Plans'},
    card('a', 20, 20),
    card('b', 200, 20),
    card('c', 600, 20),
  ],
  edges: [line('ab', 'a', 'b'), line('bc', 'b', 'c'), line('ca', 'c', 'a')],
});

/** Every change, then its undo and redo: the file back to exactly what it was, and forward to exactly what it became. */
function undoes(change: (state: CanvasState) => void, from = doc()) {
  const state = createCanvasState(from);
  const before = serializeCanvas(state.document);
  change(state);
  const after = serializeCanvas(state.document);
  expect(after).not.toBe(before);
  expect(state.undo()).toBe(true);
  expect(serializeCanvas(state.document)).toBe(before);
  // One step, whatever it did.
  expect(state.history.canUndo).toBe(false);
  expect(state.redo()).toBe(true);
  expect(serializeCanvas(state.document)).toBe(after);
  return state;
}

describe('one step to undo each', () => {
  it('adds a card on top', () => {
    const state = undoes(s => {
      addTextCard(s, {x: 10.4, y: 9.6, width: 260, height: 60});
    });
    const added = state.document.nodes!.at(-1)!;
    expect(added).toMatchObject({type: 'text', x: 10, y: 10, width: 260, height: 60, text: ''});
    expect(added.id).toMatch(/^[0-9a-f]{16}$/);
  });

  it('deletes a card with its lines, and brings both back where they were', () => {
    const state = undoes(s => s.removeNode('a'));
    expect(state.document.edges!.map(e => e.id)).toEqual(['bc']);
  });

  it('deletes a line, and brings it back in its place', () => {
    undoes(s => s.removeEdge('bc'));
  });

  it('moves a card', () => {
    const state = undoes(s => moveBy(s, 'c', 5.6, -3.2));
    expect(state.getNode('c')).toMatchObject({x: 606, y: 17});
  });

  it('moves a group with what is in it, and nothing else', () => {
    const state = undoes(s => moveBy(s, 'g', 50, 10));
    expect(state.getNode('a')).toMatchObject({x: 70, y: 30});
    expect(state.getNode('c')).toMatchObject({x: 600, y: 20});
  });

  it('resizes from a corner that moves it too', () => {
    const state = undoes(s => setFrame(s, 'c', {x: 580, y: 10, width: 120, height: 70}));
    expect(state.getNode('c')).toMatchObject({x: 580, y: 10, width: 120, height: 70});
  });

  it('writes in a card and grows it', () => {
    const state = undoes(s => writeText(s, 'a', 'Longer now', 91.6));
    expect(state.getNode('a')).toMatchObject({text: 'Longer now', height: 92});
  });

  it('duplicates a group with its cards and the lines between them', () => {
    let copy: string | null = null;
    const state = undoes(s => {
      copy = duplicate(s, 'g');
    });
    expect(movesWith(state, copy!).length).toBeGreaterThanOrEqual(3);
    expect(state.document.nodes).toHaveLength(7);
    // a–b is inside the group; the lines to c aren't copied.
    expect(state.document.edges).toHaveLength(4);
    expect(new Set(state.document.nodes!.map(n => n.id)).size).toBe(7);
  });
});

describe('what leaves no step', () => {
  it('is one step for moves of the same name, as the arrow keys make', () => {
    const state = createCanvasState(doc());
    const was = state.getNode('a')!.x;
    for (let i = 0; i < 3; i++) moveBy(state, 'a', 1, 0, 'nudge a');
    expect(state.getNode('a')!.x).toBe(was + 3);
    state.undo();
    expect(state.getNode('a')!.x).toBe(was);
  });

  it('a move of nothing, or text that did not change', () => {
    const state = createCanvasState(doc());
    moveBy(state, 'a', 0.2, 0.3);
    writeText(state, 'a', 'a', 10);
    setFrame(state, 'a', {x: 20, y: 20, width: 100, height: 60});
    expect(state.history.canUndo).toBe(false);
    expect(state.undo()).toBe(false);
  });
});

describe('fields the spec does not name', () => {
  const unknown = JSON.stringify({
    metadata: {version: '1.0'},
    nodes: [{...card('a', 0, 0), 'x-owner': 'me', styleAttributes: {border: 'dashed'}}, card('b', 200, 0)],
    edges: [{...line('ab', 'a', 'b'), 'x-weight': 3}],
    'x-later': [1, 2],
  });

  it('are kept by every change', () => {
    const state = createCanvasState(parseCanvas(unknown));
    moveBy(state, 'a', 10, 10);
    writeText(state, 'a', 'new', 200);
    state.updateNodeColor('a', '3');
    const saved = JSON.parse(serializeCanvas(state.document));
    expect(saved.metadata).toEqual({version: '1.0'});
    expect(saved['x-later']).toEqual([1, 2]);
    expect(saved.nodes[0]).toMatchObject({'x-owner': 'me', styleAttributes: {border: 'dashed'}, text: 'new', color: '3'});
    expect(saved.edges[0]['x-weight']).toBe(3);
  });

  it('come back with a card that was deleted', () => {
    const state = createCanvasState(parseCanvas(unknown));
    state.removeNode('a');
    state.undo();
    expect(JSON.parse(serializeCanvas(state.document))).toEqual(JSON.parse(unknown));
  });
});

describe('ids used twice', () => {
  it('are told apart, so no card is lost', () => {
    const twice: CanvasDocument = {nodes: [card('a', 0, 0, 100, 60, 'one'), card('a', 200, 0, 100, 60, 'two'), card('a-2', 400, 0)], edges: []};
    const state = createCanvasState(twice);
    expect(state.document.nodes!.map(n => (n.type === 'text' ? n.text : ''))).toEqual(['one', 'two', 'a-2']);
    expect(state.document.nodes!.map(n => n.id)).toEqual(['a', 'a-3', 'a-2']);
    expect(withDistinctIds(doc()).nodes).toHaveLength(4);
  });

  it('are never made', () => {
    const given = [0, 0.5];
    let i = 0;
    // The first sixteen draws make an id that is taken, the next one that is not.
    const id = newId(taken => taken === '0'.repeat(16), () => given[i++ < 16 ? 0 : 1]);
    expect(id).toBe('8'.repeat(16));
  });
});

describe('a canvas read again, changed elsewhere', () => {
  it('can still have the last step undone, keeping the other change', () => {
    const state = createCanvasState(doc());
    moveBy(state, 'a', 100, 0);
    const elsewhere = parseCanvas(serializeCanvas(state.document));
    elsewhere.nodes!.push(card('new', 900, 900));
    const again = createCanvasState(elsewhere, state.history);
    expect(again.undo()).toBe(true);
    expect(again.getNode('a')).toMatchObject({x: 20});
    expect(again.getNode('new')).toBeDefined();
  });

  it('undoes nothing to a card that has gone', () => {
    const state = createCanvasState(doc());
    moveBy(state, 'a', 100, 0);
    const again = createCanvasState({nodes: [card('b', 0, 0)], edges: []}, state.history);
    again.undo();
    expect(again.document.nodes!.map(n => n.id)).toEqual(['b']);
  });
});

describe('where things go', () => {
  it('a new card where asked when it is free, else beside, never covering one', () => {
    const state = createCanvasState({nodes: [card('a', 0, 0, 260, 60)], edges: []});
    const size = {width: 260, height: 60};
    expect(freePlace(state, {x: 1000, y: 1000}, size)).toEqual({x: 870, y: 970, ...size});
    for (let i = 0; i < 30; i++) addTextCard(state, freePlace(state, {x: 130, y: 30}, size));
    const all = state.document.nodes!;
    for (const [i, a] of all.entries()) {
      for (const b of all.slice(i + 1)) {
        expect(a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y).toBe(false);
      }
    }
  });

  it('in a group: the group is no obstacle', () => {
    const state = createCanvasState({nodes: [{id: 'g', type: 'group', x: 0, y: 0, width: 600, height: 600}], edges: []});
    expect(freePlace(state, {x: 300, y: 300}, {width: 100, height: 50})).toEqual({x: 250, y: 275, width: 100, height: 50});
  });

  it.each([
    ['top-left', {x: 10, y: 5, width: 90, height: 95}],
    ['top-right', {x: 0, y: 5, width: 110, height: 95}],
    ['bottom-left', {x: 10, y: 0, width: 90, height: 105}],
    ['bottom-right', {x: 0, y: 0, width: 110, height: 105}],
  ] as const)('a corner dragged keeps the opposite one: %s', (handle, to) => {
    expect(resizedBy({x: 0, y: 0, width: 100, height: 100}, handle, 10, 5)).toEqual(to);
  });

  it('a corner dragged past the other stops at the least size, in place', () => {
    expect(resizedBy({x: 0, y: 0, width: 100, height: 100}, 'top-left', 500, 500)).toEqual({x: 20, y: 56, width: 80, height: 44});
    // Smaller already: left as small as it is.
    expect(resizedBy({x: 0, y: 0, width: 50, height: 20}, 'bottom-right', -5, -5)).toEqual({x: 0, y: 0, width: 50, height: 20});
  });

  it('a tap is on the card in front, and on a card before its group', () => {
    const state = createCanvasState({
      nodes: [card('under', 0, 0), card('over', 50, 0), {id: 'g', type: 'group', x: -50, y: -50, width: 90, height: 400}],
      edges: [],
    });
    expect(cardAt(state, 75, 30)?.id).toBe('over');
    expect(cardAt(state, 20, 30)?.id).toBe('under');
    expect(cardAt(state, -20, 200)?.id).toBe('g');
    expect(cardAt(state, 900, 900)).toBeNull();
  });
});

describe('a text as it is typed', () => {
  const step = (id: string) => `write ${id}`;

  it('is one step with the card it was typed in, new or not', () => {
    const state = createCanvasState(doc());
    const before = serializeCanvas(state.document);
    const id = addTextCard(state, {x: 0, y: 400, width: 260, height: 60}, '', step);
    for (const [text, height] of [['H', 60], ['He', 60], ['Hello\nthere', 78]] as const) writeText(state, id, text, height, step(id));
    expect(state.getNode(id)).toMatchObject({text: 'Hello\nthere', height: 78});
    state.undo();
    expect(serializeCanvas(state.document)).toBe(before);
    state.redo();
    expect(state.getNode(id)).toMatchObject({text: 'Hello\nthere', height: 78});
  });

  it('is a step of its own after anything else was done or undone', () => {
    const state = createCanvasState(doc());
    writeText(state, 'a', 'one', undefined, step('a'));
    moveBy(state, 'b', 10, 0);
    writeText(state, 'a', 'two', undefined, step('a'));
    state.undo();
    expect(state.getNode('a')).toMatchObject({text: 'one'});
    writeText(state, 'a', 'three', undefined, step('a'));
    state.undo();
    expect(state.getNode('a')).toMatchObject({text: 'one'});
    expect(state.getNode('b')).toMatchObject({x: 210});
  });

  it('left empty, takes its card with it and leaves nothing to redo', () => {
    const state = createCanvasState(doc());
    moveBy(state, 'a', 10, 0);
    const before = serializeCanvas(state.document);
    const id = addTextCard(state, {x: 0, y: 400, width: 260, height: 60}, '', step);
    writeText(state, id, 'x', undefined, step(id));
    writeText(state, id, '', undefined, step(id));
    expect(state.forget(step(id))).toBe(true);
    expect(serializeCanvas(state.document)).toBe(before);
    expect(state.history.canRedo).toBe(false);
    // The move before it is still there to undo, and not to forget.
    expect(state.forget(step(id))).toBe(false);
    state.undo();
    expect(serializeCanvas(state.document)).toBe(serializeCanvas(doc()));
  });
});

describe('nameGroup', () => {
  const doc = {nodes: [{id: 'g', type: 'group', x: 0, y: 0, width: 400, height: 300, background: 'a.png'}, {id: 't', type: 'text', x: 0, y: 0, width: 200, height: 80, text: 't'}]} as unknown as CanvasDocument;
  it('names a group and takes its name away, one step each', () => {
    const state = createCanvasState(doc);
    nameGroup(state, 'g', '  This week ');
    expect(state.getNode('g')).toMatchObject({label: 'This week', background: 'a.png'});
    nameGroup(state, 'g', '');
    expect(state.getNode('g')).not.toHaveProperty('label');
    state.undo();
    expect(state.getNode('g')).toMatchObject({label: 'This week'});
    state.undo();
    expect(state.document.nodes).toEqual(doc.nodes);
  });
  it('names nothing else', () => {
    const state = createCanvasState(doc);
    nameGroup(state, 't', 'x');
    expect(state.document.nodes).toEqual(doc.nodes);
  });
});

describe('other kinds of card', () => {
  const doc = {
    nodes: [
      {id: 'a', type: 'text', x: 0, y: 0, width: 200, height: 80, text: 'https://example.com', color: '3', 'x-note': 'kept'},
      {id: 'b', type: 'text', x: 300, y: 0, width: 200, height: 80, text: 'b'},
    ],
    edges: [{id: 'ab', fromNode: 'a', toNode: 'b', label: 'l'}],
  } as unknown as CanvasDocument;

  it('adds each kind, one step to undo', () => {
    for (const card of [{type: 'link', url: 'https://example.com'}, {type: 'file', file: 'A.md'}, {type: 'group', label: 'G'}] as const) {
      const state = createCanvasState(doc);
      const id = addCard(state, {x: 0, y: 200, ...NEW_CARD_SIZE[card.type]}, card);
      expect(state.getNode(id)).toMatchObject(card);
      state.undo();
      expect(state.document).toEqual(doc);
    }
  });

  it('changes a card into another kind, keeping its place, colour, lines and unknown fields', () => {
    const state = createCanvasState(doc);
    changeCard(state, 'a', {type: 'link', url: 'https://example.com'});
    expect(state.document.nodes![0]).toEqual({id: 'a', type: 'link', x: 0, y: 0, width: 200, height: 80, url: 'https://example.com', color: '3', 'x-note': 'kept'});
    expect(state.document.edges).toEqual(doc.edges);
    state.undo();
    expect(state.document).toEqual(doc);
    state.redo();
    expect(state.document.nodes![0]!.type).toBe('link');
  });
});
