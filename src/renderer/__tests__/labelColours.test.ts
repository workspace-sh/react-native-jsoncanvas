import {contrast, getNodeColors} from '../theme';

describe("a group's name on its label", () => {
  for (const scheme of ['light', 'dark'] as const)
    for (const color of [undefined, '1', '2', '3', '4', '5', '6', '#ffffff', '#000000', '#7f7f7f', '#ffff00'])
      it(`can be read on ${color ?? 'no colour'} in ${scheme}`, () => {
        const {active, onActive} = getNodeColors(color, scheme);
        expect(contrast(active, onActive)).toBeGreaterThanOrEqual(3.8);
      });
});
