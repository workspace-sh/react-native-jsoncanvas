import {parseCanvas, serializeCanvas} from '..';

const card = (id: string, y: number) => ({id, type: 'text' as const, text: 'one\ntwo {"a"}', x: 0, y, width: 10, height: 10});
const doc = {nodes: [card('a', 0), card('b', 20)], edges: [], 'x-app': {made: 'by hand'}};

const perCard = `{\n\t"nodes":[\n\t\t${JSON.stringify(doc.nodes[0])},\n\t\t${JSON.stringify(doc.nodes[1])}\n\t],\n\t"edges":[],\n\t"x-app":{"made":"by hand"}\n}`;
const layouts: [string, string][] = [
  ['tabs', JSON.stringify(doc, null, '\t')],
  ['two spaces, ending in a line break', `${JSON.stringify(doc, null, 2)}\n`],
  ['four spaces', JSON.stringify(doc, null, 4)],
  ['all on one line', JSON.stringify(doc)],
  ['a card to a line', perCard],
  ['a card to a line, ending in a line break', `${perCard}\n`],
  ["Windows' line breaks", `${JSON.stringify(doc, null, 2)}\n`.replace(/\n/g, '\r\n')],
];

describe('the layout a canvas is written in', () => {
  it.each(layouts)('is the one it was read in: %s', (_, text) => {
    expect(serializeCanvas(parseCanvas(text), text)).toBe(text);
  });

  it('leaves the lines of the cards not changed as they were', () => {
    const read = parseCanvas(perCard);
    const changed = {...read, nodes: read.nodes!.map(n => (n.id === 'b' ? {...n, y: 99} : n))};
    const was = perCard.split('\n');
    const now = serializeCanvas(changed, perCard).split('\n');
    expect(now.filter((line, i) => line !== was[i])).toEqual([`\t\t${JSON.stringify(changed.nodes[1])}`]);
  });

  it('is tabs for one that was empty, or was never text', () => {
    expect(serializeCanvas(doc, '')).toBe(JSON.stringify(doc, null, '\t'));
    expect(serializeCanvas(doc)).toBe(JSON.stringify(doc, null, '\t'));
  });
});
