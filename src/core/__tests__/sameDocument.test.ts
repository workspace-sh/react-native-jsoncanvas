import {createCanvasState} from '../canvas-state';
import {addTextCard, moveBy, sameDocument} from '../editing';
import {parseCanvas, serializeCanvas} from '../serialization';
import type {TextNode} from '../types';
import {endWritten, writingStep, type Written} from '../writing';

/** What the format allows and no app here writes: one line, with spaces. */
const SPACED = '{ "edges": [], "theirs": { "kept": true }, "nodes": [ { "id": "a", "type": "text", "text": "one", "x": 0.5, "y": 0, "width": 200, "height": 20, "mine": 1 } ] }';

const open = () => {
  const state = createCanvasState(parseCanvas(SPACED));
  return {state, given: state.document};
};
const writing = (card: TextNode, more: Partial<Written> = {}): Written => ({nodeId: card.id, card, text: card.text, base: card.text, isNew: false, ...more});
const tall = () => 500;

test('a card opened and closed is no change, in a file laid out some other way', () => {
  const {state, given} = open();
  endWritten(state, writing(state.getNode('a') as TextNode), tall);
  expect(sameDocument(state.document, given)).toBe(true);
  // Which its text alone would say it was.
  expect(serializeCanvas(state.document, SPACED)).not.toBe(SPACED);
});

test('a new card left empty is no change', () => {
  const {state, given} = open();
  const id = addTextCard(state, {x: 0, y: 100, width: 260, height: 60}, '', writingStep);
  expect(sameDocument(state.document, given)).toBe(false);
  endWritten(state, writing(state.getNode(id) as TextNode, {isNew: true}), tall);
  expect(sameDocument(state.document, given)).toBe(true);
});

test('a card emptied, and one taken away, are changes', () => {
  const emptied = open();
  endWritten(emptied.state, writing(emptied.state.getNode('a') as TextNode, {text: ''}), tall);
  expect(sameDocument(emptied.state.document, emptied.given)).toBe(false);
  const gone = open();
  gone.state.removeNode('a');
  expect(sameDocument(gone.state.document, gone.given)).toBe(false);
});

test('a move is a change, and undone it is none', () => {
  const {state, given} = open();
  moveBy(state, 'a', 10, 0);
  expect(sameDocument(state.document, given)).toBe(false);
  state.undo();
  expect(sameDocument(state.document, given)).toBe(true);
});

test.each([
  ["a card's", '"mine": 1', '"mine": 2'],
  ["the canvas's", '"kept": true', '"kept": false'],
])("a change in a field we don't know is one: %s", (_whose, was, is) => {
  expect(sameDocument(parseCanvas(SPACED), parseCanvas(SPACED.replace(was, is)))).toBe(false);
});
