import {createCanvasState} from '../canvas-state';
import {addTextCard} from '../editing';
import {serializeCanvas} from '../serialization';
import type {CanvasNode} from '../types';
import {endWritten, followWords, keepWritten, ON_THE_WAY_MS, onTheWay, takeShown, writingStep, type Written} from '../writing';

const heightOf = (text: string) => 20 + text.split('\n').length * 20;
const card = (id: string, text: string): CanvasNode => ({id, type: 'text', x: 0, y: 0, width: 200, height: 60, text});

/** A canvas with one card, and a second being written in. */
function writing(text: string, isNew: boolean) {
  const state = createCanvasState({nodes: isNew ? [card('a', 'Here before')] : [card('a', 'Here before'), card('b', text)], edges: []});
  const nodeId = isNew ? addTextCard(state, {x: 300, y: 0, width: 200, height: 60}, text, writingStep) : 'b';
  const node = state.getNode(nodeId);
  if (node?.type !== 'text') throw new Error('no card');
  const written: Written = {nodeId, card: node, text, base: text, isNew};
  const texts = () => (state.document.nodes ?? []).map(n => (n.type === 'text' ? n.text : n.type));
  return {state, written, texts};
}

describe('what an editor shows, once the writing is over', () => {
  test('a new card whose typing was never told is kept, with its place and one step to undo', () => {
    const {state, written, texts} = writing('', true);
    const before = serializeCanvas(createCanvasState({nodes: [card('a', 'Here before')], edges: []}).document);
    const {nodeId} = written;
    expect(endWritten(state, written, heightOf)).toBe(false);
    expect(texts()).toEqual(['Here before']);
    expect(takeShown(state, written, 'Milk', heightOf)).toBe(true);
    expect(texts()).toEqual(['Here before', 'Milk']);
    expect(state.getNode(nodeId)).toMatchObject({x: 300, y: 0, width: 200});
    expect(state.undo()).toBe(true);
    expect(serializeCanvas(state.document)).toBe(before);
    expect(state.undo()).toBe(false);
  });

  test('typed, told, cleared and typed again untold: the same words come back too', () => {
    const {state, written, texts} = writing('', true);
    written.text = 'Milk';
    keepWritten(state, written, heightOf);
    written.text = '';
    endWritten(state, written, heightOf);
    expect(texts()).toEqual(['Here before']);
    expect(takeShown(state, written, 'Milk', heightOf)).toBe(true);
    expect(texts()).toEqual(['Here before', 'Milk']);
  });

  test('a card told only part of it gets the rest, and grows for it', () => {
    const {state, written, texts} = writing('Milk', false);
    written.text = 'Milk and';
    expect(endWritten(state, written, heightOf)).toBe(true);
    expect(takeShown(state, written, 'Milk and\neggs\nbread', heightOf)).toBe(true);
    expect(texts()).toEqual(['Here before', 'Milk and\neggs\nbread']);
    expect(state.getNode('b')?.height).toBe(80);
  });

  test.each([['the same', 'Milk'], ['nothing it can say', null]])('%s: nothing is touched', (_what, shown) => {
    const {state, written} = writing('Milk', false);
    endWritten(state, written, heightOf);
    const nodes = state.document.nodes;
    expect(takeShown(state, written, shown, heightOf)).toBe(false);
    expect(state.document.nodes).toEqual(nodes);
    expect(state.history.canUndo).toBe(false);
  });

  test('a new card with only spaces in it stays gone', () => {
    const {state, written, texts} = writing('', true);
    endWritten(state, written, heightOf);
    expect(takeShown(state, written, '  \n', heightOf)).toBe(false);
    expect(texts()).toEqual(['Here before']);
  });

  test('a new card emptied without telling goes; one that was there before is emptied', () => {
    const made = writing('', true);
    made.written.text = 'Milk';
    endWritten(made.state, made.written, heightOf);
    expect(takeShown(made.state, made.written, '', heightOf)).toBe(true);
    expect(made.texts()).toEqual(['Here before']);

    const old = writing('Milk', false);
    endWritten(old.state, old.written, heightOf);
    expect(takeShown(old.state, old.written, '', heightOf)).toBe(true);
    expect(old.texts()).toEqual(['Here before', '']);
  });

  describe('a merge put the two people’s words in two cards meanwhile', () => {
    /** As a host gives it back: the same canvas, read again. */
    const merged = (nodes: CanvasNode[]) => createCanvasState({nodes, edges: []});
    const mine = (id: string) => ({...card(id, 'Milk'), y: 80});

    test('the writing goes on in the card with its words, and makes no other', () => {
      const {written} = writing('Milk', false);
      const state = merged([card('b', 'Theirs'), mine('b-0123abcd')]);
      written.text = 'Milk and eggs';
      keepWritten(state, written, heightOf);
      expect((state.document.nodes ?? []).map(n => (n.type === 'text' ? [n.id, n.text] : n.type))).toEqual([['b', 'Theirs'], ['b-0123abcd', 'Milk and eggs']]);
      expect(written.nodeId).toBe('b-0123abcd');
      // The other way round, once the devices have settled which was first.
      const again = merged([card('b', 'Milk and eggs'), {...mine('b-89abcdef'), text: 'Theirs'} as CanvasNode]);
      written.text = 'Milk, eggs';
      keepWritten(again, written, heightOf);
      expect((again.document.nodes ?? []).map(n => (n.type === 'text' ? [n.id, n.text] : n.type))).toEqual([['b', 'Milk, eggs'], ['b-89abcdef', 'Theirs']]);
    });

    test('told as soon as it comes in, and only once', () => {
      const {written} = writing('Milk', false);
      const state = merged([card('b', 'Theirs'), mine('b-0123abcd')]);
      expect(followWords(state, written)).toBe(true);
      expect(written).toMatchObject({nodeId: 'b-0123abcd', text: 'Milk', base: 'Milk', card: {y: 80}});
      expect(followWords(state, written)).toBe(false);
      // Still where they were: nothing to follow.
      expect(followWords(merged([card('b-0123abcd', 'Milk')]), written)).toBe(false);
    });

    test('a card that only says the same is somebody else’s', () => {
      const {written} = writing('Milk', false);
      const state = merged([card('b', 'Theirs'), mine('b2'), mine('c-0123abcd')]);
      written.text = 'Milk and eggs';
      keepWritten(state, written, heightOf);
      expect((state.document.nodes ?? []).map(n => (n.type === 'text' ? n.text : n.type))).toEqual(['Theirs', 'Milk', 'Milk', 'Milk and eggs']);
    });
  });

  test('changed on another device meanwhile: both are kept', () => {
    const {state, written, texts} = writing('Milk', false);
    endWritten(state, written, heightOf);
    state.updateTextNodeText('b', 'Theirs');
    expect(takeShown(state, written, 'Milk and eggs', heightOf)).toBe(true);
    expect(texts()).toEqual(['Here before', 'Theirs', 'Milk and eggs']);
  });
});

describe('an editor on its way to another card', () => {
  const to = {x: 0, y: 180, width: 200, height: 60};
  const at = (ms: number) => onTheWay({x: 40, y: 0}, to, ms);

  test('from where it was to the card’s place, slower as it gets there, and never past it', () => {
    expect(at(0)).toEqual({x: 40, y: 0});
    expect(at(ON_THE_WAY_MS)).toEqual({x: 0, y: 180});
    expect(at(ON_THE_WAY_MS * 5)).toEqual({x: 0, y: 180});
    expect(at(-5)).toEqual({x: 40, y: 0});
    let last = 0;
    let step = Infinity;
    for (let ms = 30; ms <= ON_THE_WAY_MS; ms += 30) {
      const {y} = at(ms);
      expect(y).toBeGreaterThan(last);
      expect(y - last).toBeLessThan(step);
      [last, step] = [y, y - last];
    }
  });
});
