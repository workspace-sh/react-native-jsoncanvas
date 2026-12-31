import type {CanvasNode} from '../../core';
import {coveredBy} from '../utils/covering';

const card = (id: string, x: number, y: number, more: object = {}): CanvasNode =>
  ({id, type: 'text', text: id, x, y, width: 100, height: 60, ...more}) as CanvasNode;

describe('coveredBy', () => {
  it('is empty when no cards overlap, touching edges included', () => {
    expect(coveredBy([card('a', 0, 0), card('b', 100, 0), card('c', 0, 60)]).size).toBe(0);
  });

  it('has the later card in the file over the earlier, wherever they are', () => {
    const right = coveredBy([card('a', 0, 0), card('b', 50, 30)]);
    expect([...right.keys()]).toEqual(['a']);
    expect(right.get('a')![0]).toContain('M 58 30');
    const left = coveredBy([card('a', 50, 30), card('b', 0, 0)]);
    expect([...left.keys()]).toEqual(['a']);
  });

  it('has every card of a pile', () => {
    const pile = coveredBy([card('a', 0, 0), card('b', 10, 10), card('c', 20, 20)]);
    expect(pile.get('a')).toHaveLength(2);
    expect(pile.get('b')).toHaveLength(1);
    expect(pile.has('c')).toBe(false);
  });

  it('leaves out groups, and cards that can be seen through or are turned', () => {
    const group = {id: 'g', type: 'group', x: 0, y: 0, width: 400, height: 400} as CanvasNode;
    expect(coveredBy([card('a', 0, 0), group]).size).toBe(0);
    for (const renderProps of [{transparent: true}, {nocolor: true}, {rotateCard: 10}]) {
      expect(coveredBy([card('a', 0, 0), card('b', 10, 10, {renderProps})]).size).toBe(0);
    }
  });

  it('agrees with comparing every pair', () => {
    let seed = 7;
    const next = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    const nodes = Array.from({length: 200}, (_, i) => card(String(i), next(1500), next(1500), {width: 40 + next(200), height: 40 + next(200)}));
    const found = coveredBy(nodes);
    nodes.forEach((a, i) => {
      const over = nodes.slice(i + 1).filter(b => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height);
      expect(found.get(a.id)?.length ?? 0).toBe(over.length);
    });
  });
});
