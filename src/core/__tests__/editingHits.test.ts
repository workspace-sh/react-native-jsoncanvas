import {createCanvasState} from '../index';
import {cursorFor, deskWritingCamera, edgeScroll, followingCamera, grabAt, heldAt, pressedAt, pressMap, revealCamera, selectableAt, writingCamera} from '../hits';

const text = (id: string, x: number, y: number) => ({id, type: 'text' as const, x, y, width: 100, height: 60, text: id});

describe('selectableAt', () => {
  const state = createCanvasState({
    nodes: [
      {id: 'g', type: 'group', x: 0, y: 0, width: 1000, height: 1000, label: 'Plans'},
      text('a', 100, 100),
    ],
    edges: [],
  });

  it('is a card in a group, and the group by its edge or its label', () => {
    expect(selectableAt(state, 150, 130, 1)?.id).toBe('a');
    expect(selectableAt(state, 5, 500, 1)?.id).toBe('g');
    expect(selectableAt(state, -5, 500, 1)?.id).toBe('g');
    expect(selectableAt(state, 30, -20, 1)?.id).toBe('g');
  });

  it('is empty canvas inside a group and away from everything', () => {
    expect(selectableAt(state, 500, 500, 1)).toBeNull();
    expect(selectableAt(state, 500, -20, 1)).toBeNull();
    expect(selectableAt(state, 2000, 2000, 1)).toBeNull();
  });

  it('takes the edge as wide on screen at any zoom', () => {
    expect(selectableAt(state, 50, 500, 1)).toBeNull();
    expect(selectableAt(state, 50, 500, 0.2)?.id).toBe('g');
  });
});

describe('heldAt', () => {
  const state = createCanvasState({
    nodes: [
      {id: 'g', type: 'group', x: 0, y: 0, width: 1000, height: 1000, label: 'Plans'},
      text('under', 150, 130),
      {...text('over', 100, 100), width: 300, height: 200},
    ],
    edges: [],
  });

  it('is a group by its name, where the canvas can be edited', () => {
    expect(heldAt(state, 30, -20, 1, true)?.id).toBe('g');
    expect(heldAt(state, 500, 500, 1, true)).toBeNull();
  });

  it('is the card in front, however small the one under it', () => {
    expect(heldAt(state, 200, 160, 1, true)?.id).toBe('over');
    expect(heldAt(state, 200, 160, 1, false)?.id).toBe('over');
  });

  it('is the group around it, where the canvas can only be read', () => {
    expect(heldAt(state, 500, 500, 1, false)?.id).toBe('g');
  });
});

describe('grabAt', () => {
  const card = {x: 100, y: 100, width: 200, height: 120};

  it('moves by the middle and resizes by the corners, in and out of the card', () => {
    expect(grabAt(card, 200, 160)).toBe('move');
    expect(grabAt(card, 90, 90)).toBe('top-left');
    expect(grabAt(card, 110, 110)).toBe('top-left');
    expect(grabAt(card, 310, 90)).toBe('top-right');
    expect(grabAt(card, 90, 230)).toBe('bottom-left');
    expect(grabAt(card, 299, 219)).toBe('bottom-right');
  });

  it('draws a line from the dot at the middle of each side', () => {
    expect(grabAt(card, 200, 76)).toBe('top');
    expect(grabAt(card, 324, 160)).toBe('right');
    expect(grabAt(card, 200, 244)).toBe('bottom');
    expect(grabAt(card, 76, 160)).toBe('left');
    // Never from inside the card: that moves it.
    expect(grabAt(card, 200, 101)).toBe('move');
  });

  it('leaves the rest beside the card to the canvas', () => {
    expect(grabAt(card, 160, 85)).toBeNull();
    expect(grabAt(card, 85, 135)).toBeNull();
    expect(grabAt(card, 400, 400)).toBeNull();
  });

  it('can always move a small card', () => {
    const small = {x: 100, y: 100, width: 30, height: 20};
    expect(grabAt(small, 115, 110)).toBe('move');
    expect(grabAt(small, 125, 116)).toBe('bottom-right');
    // Its dots are near its corners: each is still what the finger is on.
    expect(grabAt(small, 115, 76)).toBe('top');
    expect(grabAt(small, 131, 121)).toBe('bottom-right');
  });
});

describe('edgeScroll', () => {
  it('is nothing in the middle, and faster nearer the edge', () => {
    expect(edgeScroll(200, 0, 400, 16)).toBe(0);
    const near = edgeScroll(40, 0, 400, 16);
    expect(near).toBeGreaterThan(0);
    expect(edgeScroll(10, 0, 400, 16)).toBeGreaterThan(near);
    expect(edgeScroll(390, 0, 400, 16)).toBeLessThan(0);
    // Past the edge is no faster than at it.
    expect(edgeScroll(-100, 0, 400, 16)).toBe(edgeScroll(0, 0, 400, 16));
  });
});

describe('revealCamera', () => {
  const area = {width: 440, top: 100, bottom: 860};
  const now = {tx: 220, ty: 480, s: 1};
  const onScreen = (card: {x: number; y: number; width: number; height: number}, c: {tx: number; ty: number; s: number}) => {
    expect(card.x * c.s + c.tx).toBeGreaterThanOrEqual(20 - 0.01);
    expect((card.x + card.width) * c.s + c.tx).toBeLessThanOrEqual(420 + 0.01);
    expect(card.y * c.s + c.ty).toBeGreaterThanOrEqual(120 - 0.01);
    expect((card.y + card.height) * c.s + c.ty).toBeLessThanOrEqual(840 + 0.01);
  };
  it('stays where it is for a card that is seen', () => {
    expect(revealCamera({x: -100, y: -100, width: 200, height: 100}, now, area, 0.1)).toBeNull();
  });
  it('moves no further than it has to', () => {
    const card = {x: 100, y: 0, width: 200, height: 60};
    const to = revealCamera(card, now, area, 0.1)!;
    onScreen(card, to);
    expect(to).toEqual({tx: 120, ty: 480, s: 1});
  });
  it('goes further out for a card too big, never further in', () => {
    for (const card of [{x: 300, y: 500, width: 800, height: 300}, {x: -50, y: -4000, width: 100, height: 2000}]) {
      const to = revealCamera(card, now, area, 0.1)!;
      expect(to.s).toBeLessThan(1);
      onScreen(card, to);
    }
    expect(revealCamera({x: 900, y: 0, width: 40, height: 40}, {...now, s: 0.5}, area, 0.1)!.s).toBe(0.5);
  });
});

describe('writingCamera', () => {
  const area = {width: 390, top: 100, bottom: 500};
  it('puts a card across the screen, its text a readable size', () => {
    const {tx, ty, s} = writingCamera({x: 1000, y: 2000, width: 260, height: 60}, area);
    expect(s).toBe(1.3);
    expect(1000 * s + tx).toBeCloseTo((390 - 338) / 2);
    expect(2000 * s + ty).toBeGreaterThanOrEqual(112);
    expect((2000 + 60) * s + ty).toBeLessThan(500);
  });
  it('starts a card too wide or too high at its top left', () => {
    const {tx, ty, s} = writingCamera({x: 0, y: 0, width: 2000, height: 2000}, area);
    expect(s).toBe(0.5);
    expect(tx).toBe(12);
    expect(ty).toBe(112);
  });
});

describe('pressedAt', () => {
  const nodes = [
    {id: 'outer', type: 'group' as const, x: 0, y: 0, width: 600, height: 400, label: 'Plans'},
    text('under', 150, 130),
    {id: 'inner', type: 'group' as const, x: 300, y: 100, width: 200, height: 200},
    {...text('over', 100, 100), width: 120, height: 80},
    {id: 'site', type: 'link' as const, x: 560, y: 360, width: 100, height: 80, url: 'https://example.com'},
  ];
  const state = createCanvasState({nodes, edges: []});
  const map = pressMap(nodes);

  it.each([0.2, 1, 3])('finds what a tap finds, everywhere, at a zoom of %s', scale => {
    const found = new Set<string | null>();
    for (let x = -60.5; x <= 720; x += 7) {
      for (let y = -60.5; y <= 500; y += 7) {
        const at = pressedAt(map, x, y, scale);
        const id = at < 0 ? null : nodes[at]!.id;
        found.add(id);
        expect([x, y, id]).toEqual([x, y, selectableAt(state, x, y, scale)?.id ?? null]);
      }
    }
    expect(found.size).toBe(6);
  });
});

describe('deskWritingCamera', () => {
  const area = {width: 1000, top: 60, bottom: 700, left: 250};
  const card = {x: 400, y: 200, width: 260, height: 120};

  it('leaves the canvas where it is for a card in sight that can be read', () => {
    const now = {tx: 0, ty: 0, s: 1};
    expect(deskWritingCamera(card, now, area, 0.1)).toBe(now);
  });

  it('moves no further than a card partly under the sidebar needs', () => {
    expect(deskWritingCamera(card, {tx: -200, ty: 0, s: 1}, area, 0.1)).toEqual({tx: -130, ty: 0, s: 1});
  });

  it('comes in to the full size about the card, from too far out to read', () => {
    const to = deskWritingCamera(card, {tx: 300, ty: 200, s: 0.3}, area, 0.1);
    expect(to.s).toBe(1);
    // The card's middle is where it was on screen.
    expect(530 + to.tx).toBeCloseTo(530 * 0.3 + 300);
    expect(260 + to.ty).toBeCloseTo(260 * 0.3 + 200);
  });
});

describe('cursorFor', () => {
  it('says what a drag would do', () => {
    expect(['top', 'top-left', 'bottom-left', 'move', null].map(g => cursorFor(g as never))).toEqual(['crosshair', 'nwse-resize', 'nesw-resize', 'auto', 'auto']);
  });
});

describe('the camera, as the writing goes on in another card', () => {
  const area = {width: 390, top: 100, bottom: 560};
  const now = {tx: 12, ty: 200, s: 1.3};
  const card = (y: number, height = 70) => ({x: 0, y, width: 280, height});

  test('stays still where all of that card can be seen', () => {
    expect(followingCamera(card(160), now, area)).toBe(now);
  });

  test('goes up as far as it takes where the keyboard is over it, and isn’t zoomed', () => {
    const to = followingCamera(card(260), now, area);
    expect(to).toMatchObject({tx: now.tx, s: now.s});
    expect(260 * to.s + to.ty + 70 * to.s).toBeCloseTo(area.bottom - 12);
  });

  test('comes down where the bar at the top is over it', () => {
    const to = followingCamera(card(-120), now, area);
    expect(-120 * to.s + to.ty).toBeCloseTo(area.top + 12);
  });

  test('a card higher than there’s room for is seen from its top', () => {
    const to = followingCamera(card(200, 900), now, area);
    expect(200 * to.s + to.ty).toBeCloseTo(area.top + 12);
  });

  test('one beside it is brought in from the side', () => {
    const to = followingCamera({...card(0), x: 400, width: 200}, now, {...area, width: 600, left: 100});
    expect(to.ty).toBe(now.ty);
    expect(400 * to.s + to.tx + 200 * to.s).toBeCloseTo(600 - 12);
  });
});
