import {createCanvasState} from '../canvas-state';
import {addTextCard} from '../editing';
import {serializeCanvas} from '../serialization';
import type {CanvasNode} from '../types';
import {endWritten, keepWritten, takeShown, writingStep, type Written} from '../writing';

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

  test('changed on another device meanwhile: both are kept', () => {
    const {state, written, texts} = writing('Milk', false);
    endWritten(state, written, heightOf);
    state.updateTextNodeText('b', 'Theirs');
    expect(takeShown(state, written, 'Milk and eggs', heightOf)).toBe(true);
    expect(texts()).toEqual(['Here before', 'Theirs', 'Milk and eggs']);
  });
});
