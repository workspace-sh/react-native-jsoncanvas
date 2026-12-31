import type {RefObject} from 'react';
import type {SharedValue} from 'react-native-reanimated';
import type {CanvasNode, NewCard, Rect} from '../../core';

/** The selected card's place and size, as it's drawn now: ahead of the document while it's dragged. On the UI thread. */
export interface FrameValues {
  x: SharedValue<number>;
  y: SharedValue<number>;
  width: SharedValue<number>;
  height: SharedValue<number>;
}

export function frameOf(f: FrameValues): Rect {
  'worklet';
  return {x: f.x.value, y: f.y.value, width: f.width.value, height: f.height.value};
}

export function setFrameValues(f: FrameValues, to: Rect): void {
  'worklet';
  f.x.value = to.x;
  f.y.value = to.y;
  f.width.value = to.width;
  f.height.value = to.height;
}

/**
 * How the selected card stands apart from the recorded canvas.
 *
 * `until` is the version of the document whose recording has what was done to
 * the card: while the recording drawn is older, the card is drawn lifted, at
 * `frame`, over a recording without it. A drag sets it to Infinity as it
 * starts and to the new version when it's let go, so the lifted card goes in
 * the very frame the new recording arrives, neither before nor after.
 */
export interface Lifting {
  frame: FrameValues;
  until: SharedValue<number>;
  /** 1 while a finger has the card, for its shadow. */
  held: SharedValue<number>;
  /** Draws the lifted card at another size, with its outline: set by the layer that draws it. */
  resizeTo: RefObject<((frame: Rect) => void) | null>;
}

/** What a canvas's editing is doing, for the host's own controls (`CanvasView`'s `onEditingChange`). */
export interface CanvasEditingState {
  /** The selected card, as it is now. */
  selected: CanvasNode | null;
  /** A card's text is being written. */
  writing: boolean;
  canUndo: boolean;
  canRedo: boolean;
}

/** What a host's controls can do to a canvas (`onReady`'s `editor`). On the selected card, or the one named. All do nothing in a canvas that isn't `editable`. */
export interface CanvasEditor {
  /** A new text card in the middle of what's on screen, ready to type in. */
  addTextCard: () => void;
  /** A new card of any kind where there's room in the middle of what's on screen, selected; `size` when it's known (a picture's shape). */
  add: (card: NewCard, size?: {width: number; height: number}) => void;
  /** Make a card another kind, in its place and with its lines. A group stays one. */
  change: (nodeId: string, to: Exclude<NewCard, {type: 'group'}>) => void;
  /** Name a group; an empty name takes its label away. */
  name: (nodeId: string, name: string) => void;
  /** Write in a text card. */
  write: (nodeId?: string) => void;
  /** Done writing: the text is kept, and a new card left empty goes. */
  finishWriting: () => void;
  duplicate: (nodeId?: string) => void;
  remove: (nodeId?: string) => void;
  select: (nodeId: string | null) => void;
  undo: () => void;
  redo: () => void;
}

/** What happened under the finger, for a host's haptics. */
export type CanvasFeedback = 'select' | 'lift' | 'add';

/** What a host's own text editor is given, to write a card in place (`renderTextEditor`). */
export interface CanvasTextEditorProps {
  nodeId: string;
  /** The card's text when the writing began: the editor keeps its own from there. */
  text: string;
  onChangeText: (text: string) => void;
  /** The size of the card's body text on screen, in points. */
  fontSize: number;
  /** It's in its place and seen: false while the canvas moves to it. */
  shown: boolean;
  /** The space inside the card's edges, in points. */
  padding: number;
  /** The most it can be high: past that it scrolls. */
  maxHeight: number;
  /** How high its text is, padding included, when the editor knows: the card is made that high at least while it's written in. */
  onHeight: (height: number) => void;
}
