import {keyAction, KEYS} from '../editing/keys';
import type {CanvasEditor} from '../editing/types';

function pressing(press: Parameters<typeof keyAction>[0], inEditor = false): string[] {
  const done: string[] = [];
  const editor = new Proxy({}, {get: (_, name) => (...args: unknown[]) => done.push([String(name), ...args].join(' '))}) as CanvasEditor;
  keyAction(press, editor, inEditor);
  return done;
}

describe('keyAction', () => {
  it('does to the selected card what the key does elsewhere on a Mac', () => {
    expect(pressing({key: 'Backspace'})).toEqual(['remove']);
    expect(pressing({key: 'Delete'})).toEqual(['remove']);
    expect(pressing({key: 'Enter'})).toEqual(['write']);
    expect(pressing({key: 'Escape'})).toEqual(['select ']);
    expect(pressing({key: 'd', metaKey: true})).toEqual(['duplicate']);
    expect(pressing({key: 'ArrowUp'})).toEqual(['nudge 0 -1']);
    expect(pressing({key: 'ArrowRight', shiftKey: true})).toEqual(['nudge 10 0']);
  });

  it('leaves a card being written in alone, but for Escape', () => {
    for (const press of KEYS) expect(pressing(press, true)).toEqual(press.key === 'Escape' ? ['finishWriting'] : []);
  });

  it('takes no letter by itself', () => {
    expect(pressing({key: 'd'})).toEqual([]);
    expect(KEYS.some(k => k.key === 'd' && !k.metaKey)).toBe(false);
  });
});
