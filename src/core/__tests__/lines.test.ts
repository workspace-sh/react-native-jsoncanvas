import {bringToFront, colorCard, inLine, sendToBack} from '../arranging';
import {createCanvasState, type CanvasState} from '../canvas-state';
import {arrowsOf, asksForCard, changeLine, connect, connectToNew, lineAt, newCardAt, newCardBeside, sideTowards} from '../lines';
import {connectionPoint} from '../line-geometry';
import {parseCanvas, serializeCanvas} from '../serialization';
import type {CanvasDocument, CanvasEdge, CanvasNode} from '../types';

const card = (id: string, x: number, y: number, width = 100, height = 60): CanvasNode => ({id, type: 'text', x, y, width, height, text: id});

const doc = (): CanvasDocument => ({
  nodes: [
    {...card('a', 0, 0), theirs: 1} as CanvasNode,
    card('b', 300, 0),
    card('c', 0, 300),
  ],
  edges: [
    {id: 'ab', fromNode: 'a', fromSide: 'right', toNode: 'b', toSide: 'left', theirs: {kept: true}} as CanvasEdge,
    {id: 'ca', fromNode: 'c', toNode: 'a', color: '1'},
  ],
});

/** One step: undone it's the file as it was, done again what it became. */
function undoes(change: (state: CanvasState) => void) {
  const state = createCanvasState(doc());
  const before = serializeCanvas(state.document);
  change(state);
  const after = serializeCanvas(state.document);
  expect(after).not.toBe(before);
  state.undo();
  expect(serializeCanvas(state.document)).toBe(before);
  expect(state.history.canUndo).toBe(false);
  state.redo();
  expect(serializeCanvas(state.document)).toBe(after);
  return state;
}

describe('connecting cards', () => {
  it('meets the other card at the side that faces it', () => {
    let id: string | null = null;
    const state = undoes(s => {
      id = connect(s, 'b', 'bottom', 'c');
    });
    expect(state.getEdge(id!)).toEqual({id, fromNode: 'b', fromSide: 'bottom', toNode: 'c', toSide: 'top'});
    // As the format reads it with nothing said: an arrow where it goes to.
    expect(arrowsOf(state.getEdge(id!)!)).toBe('to');
  });

  it('makes no line to the card itself, to none, or twice', () => {
    const state = createCanvasState(doc());
    expect(connect(state, 'a', 'top', 'a')).toBeNull();
    expect(connect(state, 'a', 'top', 'gone')).toBeNull();
    expect(connect(state, 'a', 'right', 'b')).toBeNull();
    expect(state.history.canUndo).toBe(false);
    // Back the other way is another line.
    expect(connect(state, 'b', 'left', 'a')).not.toBeNull();
  });

  it('knows a side by the shape of the card, not by a square', () => {
    const wide = {x: 0, y: 0, width: 400, height: 40};
    expect(sideTowards(wide, {x: 350, y: -60})).toBe('top');
    expect(sideTowards(wide, {x: 460, y: 25})).toBe('right');
  });

  it('makes a new card where the line was let go, met in the middle of its side', () => {
    let id: string | null = null;
    const state = undoes(s => {
      id = connectToNew(s, 'a', 'right', newCardAt(s.getNode('a')!, 'right', {x: 200, y: 200}));
    });
    const made = state.getNode(id!)!;
    const line = state.getEdgesForNode(id!)[0];
    expect(line).toMatchObject({fromNode: 'a', fromSide: 'right', toNode: id});
    expect(connectionPoint(made, line.toSide)).toEqual({x: 200, y: 200});
  });

  it('leaves neither card nor line when the new card is given up', () => {
    const state = createCanvasState(doc());
    const before = serializeCanvas(state.document);
    const id = connectToNew(state, 'a', 'bottom', newCardBeside(state, state.getNode('a')!, 'bottom'), made => `write ${made}`);
    expect(state.forget(`write ${id}`)).toBe(true);
    expect(serializeCanvas(state.document)).toBe(before);
    expect(state.history.canUndo).toBe(false);
  });

  it('puts the card on the far side of where it was let go, whichever way the line comes', () => {
    const from = {x: 0, y: 0, width: 100, height: 60};
    const size = {width: 260, height: 60};
    expect(newCardAt(from, 'right', {x: 500, y: 30}, size).x).toBe(500);
    expect(newCardAt(from, 'left', {x: -500, y: 30}, size).x).toBe(-760);
    expect(newCardAt(from, 'bottom', {x: 50, y: 400}, size).y).toBe(400);
    expect(newCardAt(from, 'top', {x: 50, y: -400}, size).y).toBe(-460);
  });
});

it('makes no card for a line let go where it began, or over the card it came from', () => {
  const from = {x: 0, y: 0, width: 100, height: 60};
  expect(asksForCard(from, 'bottom', {x: 50, y: 70}, 36)).toBe(false);
  expect(asksForCard(from, 'bottom', {x: 90, y: 5}, 36)).toBe(false);
  expect(asksForCard(from, 'bottom', {x: 50, y: 100}, 36)).toBe(true);
  // Let go beside or above it: a card there, though the line left by the bottom.
  expect(asksForCard(from, 'bottom', {x: 50, y: -60}, 36)).toBe(true);
});

it('puts a card beside one it is joined to, and not over another', () => {
  const state = createCanvasState({nodes: [card('a', 0, 0), card('b', 700, 0)]});
  expect(newCardBeside(state, state.getNode('a')!, 'right')).toEqual({x: 180, y: 0, width: 260, height: 60});
  expect(newCardBeside(state, state.getNode('a')!, 'top')).toEqual({x: -80, y: -140, width: 260, height: 60});
  state.addNode(card('c', 200, 0));
  const place = newCardBeside(state, state.getNode('a')!, 'right');
  expect(state.getNodesInViewport(place)).toEqual([]);
});

describe('a line', () => {
  it('is found near where it is drawn, and not beyond', () => {
    const state = createCanvasState(doc());
    expect(lineAt(state, 200, 36, 10)?.id).toBe('ab');
    expect(lineAt(state, 200, 60, 10)).toBeNull();
    expect(lineAt(state, 50, 180, 10)?.id).toBe('ca');
  });

  it('is found along its curve, not straight between its ends', () => {
    const state = createCanvasState({nodes: [card('a', 0, 0), card('b', 300, 300)], edges: [{id: 'l', fromNode: 'a', fromSide: 'right', toNode: 'b', toSide: 'top'}]});
    // From (100, 30) to (350, 300), leaving to the right and arriving from above: its middle is (270, 120), where a straight one's is (225, 165).
    expect(lineAt(state, 225, 165, 8)).toBeNull();
    expect(lineAt(state, 270, 120, 1)?.id).toBe('l');
  });

  it('changes its arrows, and says nothing that is only the default', () => {
    for (const arrows of ['none', 'from', 'both'] as const) {
      const state = undoes(s => changeLine(s, 'ab', {arrows}));
      expect(arrowsOf(state.getEdge('ab')!)).toBe(arrows);
      changeLine(state, 'ab', {arrows: 'to'});
      expect(state.getEdge('ab')).toEqual(doc().edges![0]);
    }
  });

  it('keeps its place, and fields we do not know', () => {
    const state = undoes(s => changeLine(s, 'ab', {label: ' leads to ', color: '4'}));
    expect(state.document.edges!.map(e => e.id)).toEqual(['ab', 'ca']);
    expect(state.getEdge('ab')).toMatchObject({label: 'leads to', color: '4', theirs: {kept: true}});
    changeLine(state, 'ab', {label: '', color: null});
    expect(state.getEdge('ab')).toEqual(doc().edges![0]);
  });

  it('takes no step for no change', () => {
    const state = createCanvasState(doc());
    changeLine(state, 'ab', {arrows: 'to', label: '', color: null});
    changeLine(state, 'gone', {label: 'x'});
    expect(state.history.canUndo).toBe(false);
  });
});

describe('arranging cards', () => {
  it('puts a card over the others and under them, with its lines', () => {
    const front = undoes(s => bringToFront(s, 'a'));
    expect(front.document.nodes!.map(n => n.id)).toEqual(['b', 'c', 'a']);
    expect(front.document.edges).toEqual(doc().edges);
    const back = undoes(s => sendToBack(s, 'c'));
    expect(back.document.nodes!.map(n => n.id)).toEqual(['c', 'a', 'b']);
    expect(back.document.edges).toEqual(doc().edges);
    bringToFront(back, 'b');
    expect(back.history.canRedo).toBe(false);
  });

  it('colours a card, and takes the colour away without a trace', () => {
    const state = undoes(s => colorCard(s, 'a', '5'));
    expect(state.getNode('a')).toEqual({...doc().nodes![0], color: '5'});
    colorCard(state, 'a', null);
    expect(serializeCanvas(state.document)).toBe(serializeCanvas(parseCanvas(serializeCanvas(doc()))));
    expect(Object.keys(state.getNode('a')!)).not.toContain('color');
  });
});

describe('in line with another card', () => {
  const others = [{x: 0, y: 0, width: 100, height: 60}, {x: 300, y: 0, width: 100, height: 60}];

  it('goes the last little way, each way by itself', () => {
    expect(inLine({x: 4, y: 200, width: 100, height: 60}, others, 6)).toEqual({dx: -4, dy: 0, guides: [
      {x: 0, from: 0, to: 260},
      {x: 50, from: 0, to: 260},
      {x: 100, from: 0, to: 260},
    ]});
  });

  it('stays where it is out of reach', () => {
    expect(inLine({x: 150, y: 200, width: 100, height: 60}, others, 6)).toEqual({dx: 0, dy: 0, guides: []});
  });

  it('lines up middles of cards of different sizes, and draws only that', () => {
    const {dx, dy, guides} = inLine({x: 150, y: 13, width: 60, height: 40}, others, 6);
    expect([dx, dy]).toEqual([0, -3]);
    expect(guides).toEqual([{y: 30, from: 0, to: 400}]);
  });

  it('takes the nearest of two', () => {
    expect(inLine({x: 102, y: 300, width: 50, height: 60}, [{x: 0, y: 0, width: 100, height: 60}, {x: 107, y: 0, width: 80, height: 60}], 8).dx).toBe(-2);
  });
});
