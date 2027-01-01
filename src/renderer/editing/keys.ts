import type {CanvasEditor} from './types';

export interface KeyPress {
  key: string;
  shiftKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
}

/** How far an arrow moves a card, in the canvas's units, and with Shift. */
const STEP = 1;
const LONG_STEP = 10;

const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/** The keys a canvas takes: any other goes on to the menus and the system. */
export const KEYS: KeyPress[] = [
  ...['Backspace', 'Delete', 'Enter', 'Escape', ...Object.keys(ARROWS)].flatMap(key => [{key}, {key, shiftKey: true}]),
  {key: 'd', metaKey: true},
];

/** What a key does to the canvas: in a card's own editor, only Escape does anything. */
export function keyAction({key, shiftKey, metaKey}: KeyPress, editor: CanvasEditor, inEditor = false): void {
  if (inEditor) {
    if (key === 'Escape') editor.finishWriting();
    return;
  }
  const arrow = ARROWS[key];
  if (arrow) {
    const by = shiftKey ? LONG_STEP : STEP;
    editor.nudge(arrow[0] * by, arrow[1] * by);
  } else if (key === 'Backspace' || key === 'Delete') editor.remove();
  else if (key === 'Enter') editor.write();
  else if (key === 'Escape') editor.select(null);
  else if (key === 'd' && metaKey) editor.duplicate();
}
