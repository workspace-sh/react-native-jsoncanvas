import {addTextCard, freePlace, NEW_TEXT_CARD, writeText} from './editing';
import type {CanvasState} from './canvas-state';
import type {Rect, TextNode} from './types';

/** A card being written in, apart from how that's shown. */
export interface Written {
  nodeId: string;
  /** The card as it was last written to the canvas. */
  card: TextNode;
  /** Its text as the editor last told it. */
  text: string;
  /** The card's text in the document when this was last written there: anything else there since is another device's. */
  base: string;
  /** Made to be written in: with nothing in it, it doesn't stay. */
  isNew: boolean;
}

/** How high a card of this width has to be to show all of a text. */
export type HeightOf = (text: string, width: number) => number;

/** One writing is one step to undo, and a card made for it is part of that. */
export const writingStep = (nodeId: string): string => `write ${nodeId}`;

const isEmpty = (written: Written): boolean => written.isNew && written.text.trim() === '';

/**
 * The card two people wrote in, for one that a merge of their versions has put
 * under it: that one's id is the first's, and eight hexadecimal digits after a
 * dash. Any other card's own id.
 */
const writtenIn = (nodeId: string): string => nodeId.replace(/(-[0-9a-f]{8}(-\d+)?)+$/, '');

/**
 * Two people wrote in one card, and a host that merges their versions has put
 * one's words in a card of their own (or back in the first, where it has the
 * two the other way round): the writing goes on where its words are now.
 * Whether that's another card than it was.
 */
export function followWords(state: CanvasState, written: Written): boolean {
  const there = state.getNode(written.nodeId);
  if (written.base === '' || (there?.type === 'text' && there.text === written.base)) return false;
  const first = writtenIn(written.nodeId);
  const now = state.document.nodes?.find(node => node.type === 'text' && node.text === written.base && writtenIn(node.id) === first);
  if (now?.type !== 'text') return false;
  written.nodeId = now.id;
  written.card = now;
  return true;
}

/** How long an editor is on its way to another card's place, in milliseconds. */
export const ON_THE_WAY_MS = 300;

/** Where an editor is, `ms` after it left `from` for the place of `card`: fast at first, and softly there. */
export function onTheWay(from: {x: number; y: number}, card: Rect, ms: number): {x: number; y: number} {
  const left = (1 - Math.max(0, Math.min(1, ms / ON_THE_WAY_MS))) ** 3;
  return {x: card.x + (from.x - card.x) * left, y: card.y + (from.y - card.y) * left};
}

/** The text as it's written so far, into the canvas. */
export function keepWritten(state: CanvasState, written: Written, heightOf: HeightOf): void {
  if (written.text === written.base) return;
  followWords(state, written);
  const {text, base, card} = written;
  const there = state.getNode(written.nodeId);
  const needed = heightOf(text, card.width);
  if (there?.type === 'text' && there.text === base) {
    writeText(state, written.nodeId, text, needed, writingStep(written.nodeId));
  } else if (!there) {
    // Deleted on another device while it was written in: what's written stays.
    state.transact(() => state.addNode({...card, text, height: Math.max(card.height, needed)}), writingStep(written.nodeId));
  } else {
    // Changed on another device while it was written in: both are kept, this one beside it.
    const size = {width: card.width, height: Math.max(NEW_TEXT_CARD.height, needed)};
    const place = freePlace(state, {x: card.x + size.width / 2, y: there.y + there.height + 20 + size.height / 2}, size);
    written.nodeId = addTextCard(state, place, text, writingStep);
  }
  written.base = text;
  const now = state.getNode(written.nodeId);
  if (now?.type === 'text') written.card = now;
}

/** The writing is over: its text is in the canvas, and a new card with nothing in it is gone. Whether the card stays. */
export function endWritten(state: CanvasState, written: Written, heightOf: HeightOf): boolean {
  if (isEmpty(written)) {
    if (!state.forget(writingStep(written.nodeId))) state.removeNode(written.nodeId);
    // What comes back after this is new, whatever was there before.
    written.base = written.text;
    return false;
  }
  keepWritten(state, written, heightOf);
  return true;
}

/**
 * What the editor shows, once the writing is over (`endWritten`). It's what was told all along, and nothing is done;
 * where it isn't, the editor is right: that's what the person sees. A card that had gone as empty comes back with it.
 * Whether the canvas changed.
 */
export function takeShown(state: CanvasState, written: Written, shown: string | null, heightOf: HeightOf): boolean {
  if (shown === null || shown === written.text) return false;
  const gone = isEmpty(written);
  written.text = shown;
  // Still nothing to keep.
  if (gone && isEmpty(written)) return false;
  // A card emptied: it's the same as one that ended empty.
  if (isEmpty(written)) endWritten(state, written, heightOf);
  else keepWritten(state, written, heightOf);
  return true;
}
