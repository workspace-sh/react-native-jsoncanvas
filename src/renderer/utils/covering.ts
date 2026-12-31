import type {CanvasNode} from '../../core';
import type {EnrichedTextNode} from '../extensions/cssclasses';
import {shapeClipPath} from '../nodes/shapes';

/**
 * The outlines of the cards drawn over each card, by the covered card's id:
 * those later in the file (JSON Canvas's order, bottom to top) that overlap
 * it. The recording draws every card, then every card's words and picture
 * (`LAYERS` in useCanvasPicture), so what's in a card isn't drawn where one
 * over it covers it. A canvas with no overlaps has none.
 *
 * A card that can be seen through covers nothing, and neither does a rotated
 * one, whose bounds aren't where it's drawn.
 */
export function coveredBy(nodes: readonly CanvasNode[]): Map<string, string[]> {
  const covered = new Map<string, string[]>();
  const cards = nodes
    .map((node, z) => ({node, z}))
    .filter(({node}) => node.type !== 'group')
    .sort((a, b) => a.node.x - b.node.x);
  // From left to right, against only the cards still open at this one's left edge.
  let open: typeof cards = [];
  for (const card of cards) {
    open = open.filter(({node}) => node.x + node.width > card.node.x);
    for (const other of open) {
      if (other.node.y >= card.node.y + card.node.height || card.node.y >= other.node.y + other.node.height) continue;
      const [under, over] = other.z < card.z ? [other.node, card.node] : [card.node, other.node];
      const outline = outlineOf(over);
      if (outline === null) continue;
      const before = covered.get(under.id);
      if (before) before.push(outline);
      else covered.set(under.id, [outline]);
    }
    open.push(card);
  }
  return covered;
}

/** A card's outline as an SVG path, or null where it doesn't hide what's under it. */
function outlineOf(node: CanvasNode): string | null {
  const props = (node as CanvasNode & Partial<EnrichedTextNode>).renderProps;
  if (props?.transparent || props?.nocolor || props?.rotateCard != null) return null;
  const {x, y, width: w, height: h} = node;
  const shape = shapeClipPath(props?.shape, x, y, w, h);
  if (shape) return shape;
  // As the card is drawn (`drawCard`, `SkiaCardRenderer`).
  const r = Math.min(props?.pill ? Math.min(w, h) / 2 : props?.shape === 'rectangle' ? 0 : 8, w / 2, h / 2);
  return `M ${x + r} ${y} H ${x + w - r} A ${r} ${r} 0 0 1 ${x + w} ${y + r} V ${y + h - r} A ${r} ${r} 0 0 1 ${x + w - r} ${y + h} H ${x + r} A ${r} ${r} 0 0 1 ${x} ${y + h - r} V ${y + r} A ${r} ${r} 0 0 1 ${x + r} ${y} Z`;
}
