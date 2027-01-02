import {createCanvasState} from '../canvas-state';
import {addTextCard, writeText} from '../editing';
import type {CanvasDocument, TextNode} from '../types';

// The same canvas, read again with another device's changes in it: Undo takes back what was done here, and nothing else.

const card = (id: string, text: string, y = 0, height = 80): TextNode => ({id, type: 'text', text, x: 0, y, width: 260, height});
const textsOf = (doc: CanvasDocument) => doc.nodes!.map(n => [n.id, n.type === 'text' ? n.text : null]);

/** `here` done to a canvas with one card, then the canvas as it comes back from elsewhere. */
function after(here: (state: ReturnType<typeof createCanvasState>) => void, ...nodes: TextNode[]) {
  const mine = createCanvasState({nodes: [card('a', 'start')], edges: []});
  here(mine);
  return createCanvasState({nodes, edges: []}, mine.history);
}

describe('undo in a canvas another device has changed', () => {
  it('takes back words where a merge has put them, and leaves the other device’s', () => {
    const state = after(s => writeText(s, 'a', 'mine', 120), card('a', 'theirs', 0, 300), card('a-0123abcd', 'mine', 400));
    state.undo();
    expect(textsOf(state.document)).toEqual([['a', 'theirs'], ['a-0123abcd', 'start']]);
    expect(state.getNode('a')!.height).toBe(300);
    state.redo();
    expect(textsOf(state.document)).toEqual([['a', 'theirs'], ['a-0123abcd', 'mine']]);
  });

  it('takes them back in the card itself, where the merge put the other’s in the second', () => {
    const state = after(s => writeText(s, 'a', 'mine', 80), card('a', 'mine'), card('a-0123abcd', 'theirs', 100));
    state.undo();
    expect(textsOf(state.document)).toEqual([['a', 'start'], ['a-0123abcd', 'theirs']]);
  });

  it('does nothing to words written over since', () => {
    const state = after(s => writeText(s, 'a', 'mine', 80), card('a', 'theirs'));
    state.undo();
    expect(textsOf(state.document)).toEqual([['a', 'theirs']]);
  });

  it('keeps a card made here that another device has written in', () => {
    const mine = createCanvasState({nodes: [], edges: []});
    const id = addTextCard(mine, {x: 0, y: 0, width: 260, height: 80}, 'new');
    const state = createCanvasState({nodes: [card(id, 'new, and theirs')], edges: []}, mine.history);
    state.undo();
    expect(textsOf(state.document)).toEqual([[id, 'new, and theirs']]);
  });
});
