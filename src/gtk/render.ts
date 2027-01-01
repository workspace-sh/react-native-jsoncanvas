/**
 * JSON Canvas → pixels, drawn with Cairo.
 *
 * The document model is the library's own core — `parseCanvas` and its types,
 * unmodified — because only *drawing* is platform-bound. What changes per
 * platform is the rasteriser in front of that model: Skia in `renderer/` for
 * iOS, Android and macOS, Cairo here for GTK.
 *
 * Cairo rather than Skia is a constraint of the host, not a preference. GTKX
 * builds a strictly self-contained bundle and refuses both an inlined native
 * addon and any runtime module resolution, which rules out `@napi-rs/canvas`
 * (real Skia, which does work on Linux). Cairo ships with GTK, needs no addon,
 * and covers everything this renderer draws: rounded rects, cubic edges, and
 * text.
 */

import * as cairo from '@gtkx/cairo';
import * as PangoCairo from '@gtkx/gi/pangocairo';
import { COLOR_PRESETS as PRESETS } from '../core/colors.js';
import { parseCanvas } from '../core/serialization.js';
import {
  connectionPoint,
  controlPoints,
  endAngle,
  type Point,
} from '../core/line-geometry.js';
import type {
  CanvasDocument,
  CanvasNode,
  CanvasEdge,
  EdgeSide,
  Rect,
} from '../core/types.js';
import type { Guide } from '../core/arranging.js';
import { sideTowards } from '../core/lines.js';
import { DOT_AWAY } from '../renderer/editing/hits.js';
import type { Lining } from './useCanvasEditing.js';
import type { Picture, PictureOf } from './pictures.js';
import { drawCardText, labelLayout } from './text.js';

export type Rgb = readonly [number, number, number];

/** HSL (degrees, %, %) → RGB in Cairo's 0–1 range. */
function hslToRgb(h: number, s: number, l: number): Rgb {
  const sn = s / 100;
  const ln = l / 100;
  const a = sn * Math.min(ln, 1 - ln);
  const f = (n: number): number => {
    const k = (n + h / 30) % 12;
    return ln - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
  };
  return [f(0), f(8), f(4)];
}

function hexToRgb(hex: string): Rgb {
  return [
    parseInt(hex.slice(1, 3), 16) / 255,
    parseInt(hex.slice(3, 5), 16) / 255,
    parseInt(hex.slice(5, 7), 16) / 255,
  ];
}

/** A node's colour: an explicit hex wins, otherwise the preset for its code. */
function colorOf(color: string | undefined): Rgb {
  if (color && color.startsWith('#') && color.length >= 7)
    return hexToRgb(color);
  const [h, s, l] = PRESETS[color ?? '0'] ?? PRESETS['0']!;
  return hslToRgb(h, s, l);
}

/** The canvas's own colour. */
const background = (dark: boolean): Rgb =>
  dark ? [0.11, 0.11, 0.12] : [0.98, 0.98, 0.98];

/**
 * The same hue, moved away from the background, for a card's fill.
 *
 * Lightened on a light canvas and darkened on a dark one. Always lightening
 * puts a pale wash on a dark ground, which is the one combination that reads
 * as a bug rather than a theme.
 */
function fillOf(color: string | undefined, dark: boolean): Rgb {
  if (color && color.startsWith('#') && color.length >= 7)
    return hexToRgb(color);
  const [h, s, l] = PRESETS[color ?? '0'] ?? PRESETS['0']!;
  return hslToRgb(h, s, dark ? Math.max(l - 26, 12) : Math.min(l + 28, 92));
}

/** A parsed canvas, kept between frames so panning does not re-parse. */
function roundedRect(
  ctx: cairo.Context,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  const HALF_PI = Math.PI / 2;
  ctx.newPath();
  ctx.arc(x + w - radius, y + radius, radius, -HALF_PI, 0);
  ctx.arc(x + w - radius, y + h - radius, radius, 0, HALF_PI);
  ctx.arc(x + radius, y + h - radius, radius, HALF_PI, Math.PI);
  ctx.arc(x + radius, y + radius, radius, Math.PI, Math.PI + HALF_PI);
  ctx.closePath();
}

/** An arrow head at `p`, pointing the way `angle` does. */
function arrowHead(ctx: cairo.Context, p: Point, angle: number): void {
  const size = 9;
  ctx.newPath();
  ctx.moveTo(p.x, p.y);
  ctx.lineTo(
    p.x - size * Math.cos(angle - 0.45),
    p.y - size * Math.sin(angle - 0.45),
  );
  ctx.lineTo(
    p.x - size * Math.cos(angle + 0.45),
    p.y - size * Math.sin(angle + 0.45),
  );
  ctx.closePath();
  ctx.fill();
}

/** A line between two cards, along the curve every renderer draws and a click is measured against (`line-geometry.ts`). */
function drawEdge(
  ctx: cairo.Context,
  edge: CanvasEdge,
  byId: ReadonlyMap<string, CanvasNode>,
): void {
  const from = byId.get(edge.fromNode);
  const to = byId.get(edge.toNode);
  if (!from || !to) return;

  const a = connectionPoint(from, edge.fromSide);
  const b = connectionPoint(to, edge.toSide);
  const { cp1, cp2 } = controlPoints(a, b, edge.fromSide, edge.toSide);

  ctx.setSourceRgba(...colorOf(edge.color), 0.8);
  ctx.setLineWidth(2);
  ctx.newPath();
  ctx.moveTo(a.x, a.y);
  ctx.curveTo(cp1.x, cp1.y, cp2.x, cp2.y, b.x, b.y);
  ctx.stroke();

  drawArrows(ctx, edge, a, b, cp1, cp2);

  if (edge.label) {
    const x = 0.125 * a.x + 0.375 * cp1.x + 0.375 * cp2.x + 0.125 * b.x;
    const y = 0.125 * a.y + 0.375 * cp1.y + 0.375 * cp2.y + 0.125 * b.y;
    drawLabel(ctx, edge.label, { x, y }, colorOf(edge.color));
  }
}

/** A line's label on its middle: white on the line's own colour. */
function drawLabel(
  ctx: cairo.Context,
  text: string,
  middle: Point,
  color: Rgb,
): void {
  const { layout, width, height } = labelLayout(text);
  const w = width + 16;
  const h = height + 6;
  roundedRect(ctx, middle.x - w / 2, middle.y - h / 2, w, h, 6);
  ctx.setSourceRgba(...color, 1);
  ctx.fill();
  ctx.setSourceRgba(1, 1, 1, 1);
  ctx.moveTo(middle.x - width / 2, middle.y - height / 2);
  PangoCairo.showLayout(ctx, layout);
}

function drawArrows(
  ctx: cairo.Context,
  edge: Pick<CanvasEdge, 'fromEnd' | 'toEnd'>,
  a: Point,
  b: Point,
  cp1: Point,
  cp2: Point,
): void {
  // An arrow where it goes to unless it says none, and where it comes from only if it says so.
  if (edge.toEnd !== 'none') arrowHead(ctx, b, endAngle(b, cp2));
  if (edge.fromEnd === 'arrow') arrowHead(ctx, a, endAngle(a, cp1));
}

function label(node: CanvasNode): string {
  switch (node.type) {
    case 'text':
      return node.text;
    case 'file':
      return node.file.split('/').pop() ?? node.file;
    case 'link':
      return node.url;
    case 'group':
      return node.label ?? '';
    default:
      return '';
  }
}

export interface CanvasModel {
  readonly nodes: readonly CanvasNode[];
  readonly edges: readonly CanvasEdge[];
  readonly byId: ReadonlyMap<string, CanvasNode>;
}

/** The camera: world → screen, as a uniform scale plus a translation. */
export interface Camera {
  readonly scale: number;
  readonly tx: number;
  readonly ty: number;
}

export function parseCanvasDocument(source: string): CanvasModel {
  return canvasModel(parseCanvas(source));
}

/** A canvas as it's drawn. */
export function canvasModel(doc: CanvasDocument): CanvasModel {
  // Both are optional in the JSON Canvas spec, and the library models that
  // faithfully rather than defaulting them — so normalise once, here.
  const nodes = doc.nodes ?? [];
  const edges = doc.edges ?? [];
  return { nodes, edges, byId: new Map(nodes.map(n => [n.id, n])) };
}

/** The smallest box containing every node, or `null` when there are none. */
function contentBounds(
  nodes: readonly CanvasNode[],
): { x: number; y: number; width: number; height: number } | null {
  if (nodes.length === 0) return null;
  const minX = Math.min(...nodes.map(n => n.x));
  const minY = Math.min(...nodes.map(n => n.y));
  const maxX = Math.max(...nodes.map(n => n.x + n.width));
  const maxY = Math.max(...nodes.map(n => n.y + n.height));
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** Fit every node in view with a margin, capped so a lone node isn't blown up. */
export function fitCamera(
  nodes: readonly CanvasNode[],
  width: number,
  height: number,
): Camera {
  const bounds = contentBounds(nodes);
  if (bounds === null) return { scale: 1, tx: 0, ty: 0 };
  const margin = 48;
  const scale = Math.min(
    (width - margin * 2) / Math.max(bounds.width, 1),
    (height - margin * 2) / Math.max(bounds.height, 1),
    1.5,
  );
  return {
    scale,
    tx: (width - bounds.width * scale) / 2 - bounds.x * scale,
    ty: (height - bounds.height * scale) / 2 - bounds.y * scale,
  };
}

/**
 * Put the content back in the middle of the viewport at the scale it is
 * already at.
 *
 * The scale is an input rather than something recomputed, and that is the
 * whole difference from `fitCamera`: someone who has zoomed in to read one
 * card and then lost their place wants to be brought back to the middle at
 * the zoom they chose, not zoomed back out to the whole board. The macOS
 * `recenter` makes the same distinction.
 */
export function recenterCamera(
  nodes: readonly CanvasNode[],
  width: number,
  height: number,
  scale: number,
): Camera {
  const bounds = contentBounds(nodes);
  // Nothing to centre on: put the world origin in the middle rather than
  // centring a box of zero size and dividing by it.
  if (bounds === null) return { scale, tx: width / 2, ty: height / 2 };
  return {
    scale,
    tx: width / 2 - (bounds.x + bounds.width / 2) * scale,
    ty: height / 2 - (bounds.y + bounds.height / 2) * scale,
  };
}

export const MIN_SCALE = 0.1;
export const MAX_SCALE = 8;

/**
 * Zoom about a fixed screen point.
 *
 * The point under the cursor must stay under the cursor — that is what makes
 * scroll-zoom feel attached to the artwork rather than to the window. Solve
 * for the translation that keeps the world point mapped to the same screen
 * point at the new scale.
 */
export function zoomAt(
  camera: Camera,
  factor: number,
  screenX: number,
  screenY: number,
): Camera {
  const scale = Math.min(Math.max(camera.scale * factor, MIN_SCALE), MAX_SCALE);
  const applied = scale / camera.scale;
  return {
    scale,
    tx: screenX - (screenX - camera.tx) * applied,
    ty: screenY - (screenY - camera.ty) * applied,
  };
}

export function panBy(camera: Camera, dx: number, dy: number): Camera {
  return { scale: camera.scale, tx: camera.tx + dx, ty: camera.ty + dy };
}

/** All of the picture, in the middle of its card. */
function drawPicture(
  ctx: cairo.Context,
  { surface, width, height }: Picture,
  card: CanvasNode,
): void {
  const scale = Math.min(card.width / width, card.height / height);
  ctx.save();
  roundedRect(ctx, card.x, card.y, card.width, card.height, 8);
  ctx.clip();
  ctx.translate(
    card.x + (card.width - width * scale) / 2,
    card.y + (card.height - height * scale) / 2,
  );
  ctx.scale(scale, scale);
  ctx.setSourceSurface(surface, 0, 0);
  ctx.paint();
  ctx.restore();
}

/**
 * Draws the canvas onto a Cairo context at the given size and camera.
 *
 * Takes a context rather than making one: the drawing area hands us the
 * context it is already compositing into, so panning redraws in place instead
 * of allocating a surface and a texture per frame.
 */
export function drawCanvas(
  ctx: cairo.Context,
  model: CanvasModel,
  width: number,
  height: number,
  camera: Camera,
  scheme: 'light' | 'dark' = 'light',
  /** The card whose text an editor over it shows instead. */
  writing: string | null = null,
  /** The picture a file card shows; one without says its file's name. */
  pictureOf?: PictureOf,
  /** The selected line, edged in the accent colour. */
  selectedLine: string | null = null,
  accent: Rgb = [0.21, 0.52, 0.89],
): void {
  const dark = scheme === 'dark';
  ctx.setSourceRgba(...background(dark), 1);
  ctx.paint();

  ctx.save();
  ctx.translate(camera.tx, camera.ty);
  ctx.scale(camera.scale, camera.scale);
  ctx.selectFontFace('sans-serif', 0, 0);

  // Groups sit behind everything, as they do in the Skia tree.
  const groups = model.nodes.filter(n => n.type === 'group');
  const rest = model.nodes.filter(n => n.type !== 'group');

  for (const group of groups) {
    const [fr, fg, fb] = fillOf(group.color, dark);
    const [sr, sg, sb] = colorOf(group.color);
    roundedRect(ctx, group.x, group.y, group.width, group.height, 12);
    ctx.setSourceRgba(fr, fg, fb, dark ? 0.45 : 0.18);
    ctx.fill();
    roundedRect(ctx, group.x, group.y, group.width, group.height, 12);
    ctx.setSourceRgba(sr, sg, sb, 0.9);
    ctx.setLineWidth(2);
    ctx.setDash([8, 6], 0);
    ctx.stroke();
    ctx.setDash([], 0);

    const text = label(group);
    if (text) {
      ctx.setFontSize(15);
      ctx.setSourceRgba(sr, sg, sb, 1);
      ctx.moveTo(group.x + 10, group.y - 8);
      ctx.showText(text);
    }
  }

  for (const edge of model.edges) {
    if (edge.id === selectedLine)
      drawHalo(ctx, edge, model.byId, accent, camera);
    drawEdge(ctx, edge, model.byId);
  }

  // What's on screen, in the canvas's units.
  const left = -camera.tx / camera.scale;
  const top = -camera.ty / camera.scale;
  const right = left + width / camera.scale;
  const bottom = top + height / camera.scale;

  for (const node of rest) {
    if (
      node.x > right ||
      node.y > bottom ||
      node.x + node.width < left ||
      node.y + node.height < top
    )
      continue;
    const picture = pictureOf?.(node) ?? null;
    const [fr, fg, fb] = fillOf(node.color, dark);
    const [sr, sg, sb] = colorOf(node.color);

    roundedRect(ctx, node.x, node.y, node.width, node.height, 8);
    // A tint over the canvas's own colour, and solid: a card covers what's under it.
    ctx.setSourceRgba(...background(dark), 1);
    ctx.fillPreserve();
    ctx.setSourceRgba(fr, fg, fb, dark ? 0.55 : 0.25);
    ctx.fill();
    if (picture !== null) drawPicture(ctx, picture, node);
    roundedRect(ctx, node.x, node.y, node.width, node.height, 8);
    ctx.setSourceRgba(sr, sg, sb, 1);
    ctx.setLineWidth(2);
    ctx.stroke();

    const text = label(node);
    if (text && picture === null && node.id !== writing)
      drawCardText(ctx, text, node, node.type === 'text', scheme);
  }

  ctx.restore();
}

/** The selected line's edge, as wide on screen at every zoom. */
function drawHalo(
  ctx: cairo.Context,
  edge: CanvasEdge,
  byId: ReadonlyMap<string, CanvasNode>,
  accent: Rgb,
  camera: Camera,
): void {
  const from = byId.get(edge.fromNode);
  const to = byId.get(edge.toNode);
  if (!from || !to) return;
  const a = connectionPoint(from, edge.fromSide);
  const b = connectionPoint(to, edge.toSide);
  const { cp1, cp2 } = controlPoints(a, b, edge.fromSide, edge.toSide);
  ctx.setSourceRgba(...accent, 1);
  ctx.setLineWidth(Math.max(2, 8 / camera.scale));
  ctx.newPath();
  ctx.moveTo(a.x, a.y);
  ctx.curveTo(cp1.x, cp1.y, cp2.x, cp2.y, b.x, b.y);
  ctx.stroke();
}

/** The guides a moved card is in line by, a pixel wide at every zoom. */
export function drawGuides(
  ctx: cairo.Context,
  guides: readonly Guide[],
  camera: Camera,
  accent: Rgb,
): void {
  if (guides.length === 0) return;
  const x = (at: number) => Math.round(at * camera.scale + camera.tx) + 0.5;
  const y = (at: number) => Math.round(at * camera.scale + camera.ty) + 0.5;
  ctx.newPath();
  for (const guide of guides) {
    if ('x' in guide) {
      ctx.moveTo(x(guide.x), y(guide.from));
      ctx.lineTo(x(guide.x), y(guide.to));
    } else {
      ctx.moveTo(x(guide.from), y(guide.y));
      ctx.lineTo(x(guide.to), y(guide.y));
    }
  }
  ctx.setSourceRgba(...accent, 1);
  ctx.setLineWidth(1);
  ctx.stroke();
}

/** A line as it's being drawn from a card's side, and the card it would join. */
export function drawLining(
  ctx: cairo.Context,
  { from, side, tip, target }: Lining,
  camera: Camera,
  accent: Rgb,
): void {
  const a = connectionPoint(from, side);
  const end = target ?? { ...tip, width: 0, height: 0 };
  // On nothing it arrives as it would at a card there: along the way it's mostly going.
  const along = Math.abs(tip.x - a.x) > Math.abs(tip.y - a.y);
  const toSide: EdgeSide = target
    ? sideTowards(target, a)
    : along
    ? tip.x > a.x
      ? 'left'
      : 'right'
    : tip.y > a.y
    ? 'top'
    : 'bottom';
  const b = connectionPoint(end, toSide);
  const { cp1, cp2 } = controlPoints(a, b, side, toSide);
  ctx.save();
  ctx.translate(camera.tx, camera.ty);
  ctx.scale(camera.scale, camera.scale);
  ctx.setSourceRgba(...accent, 1);
  if (target) {
    roundedRect(ctx, target.x, target.y, target.width, target.height, 8);
    ctx.setLineWidth(3 / camera.scale);
    ctx.stroke();
  }
  ctx.setLineWidth(2);
  ctx.newPath();
  ctx.moveTo(a.x, a.y);
  ctx.curveTo(cp1.x, cp1.y, cp2.x, cp2.y, b.x, b.y);
  ctx.stroke();
  drawArrows(ctx, {}, a, b, cp1, cp2);
  ctx.restore();
}

/** A selected card's outline, the handles at its corners that resize it and the dots at its sides that lines are drawn from: the same size however far in the canvas is. */
export function drawSelection(
  ctx: cairo.Context,
  card: Rect,
  camera: Camera,
  accent: Rgb,
  handles: boolean,
): void {
  const x = card.x * camera.scale + camera.tx;
  const y = card.y * camera.scale + camera.ty;
  const width = card.width * camera.scale;
  const height = card.height * camera.scale;
  ctx.save();
  roundedRect(ctx, x - 2, y - 2, width + 4, height + 4, 8 * camera.scale + 2);
  ctx.setSourceRgba(...accent, 1);
  ctx.setLineWidth(2);
  ctx.stroke();
  if (handles) {
    for (const cx of [x - 2, x + width + 2]) {
      for (const cy of [y - 2, y + height + 2]) {
        ctx.newPath();
        ctx.arc(cx, cy, 5, 0, Math.PI * 2);
        ctx.setSourceRgba(1, 1, 1, 1);
        ctx.fillPreserve();
        ctx.setSourceRgba(...accent, 1);
        ctx.stroke();
      }
    }
    ctx.setSourceRgba(...accent, 1);
    for (const [cx, cy] of [
      [x + width / 2, y - DOT_AWAY],
      [x + width + DOT_AWAY, y + height / 2],
      [x + width / 2, y + height + DOT_AWAY],
      [x - DOT_AWAY, y + height / 2],
    ]) {
      ctx.newPath();
      ctx.arc(cx, cy, 4, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

/** The minimap's box, as React Native's: 160×120 for a wide canvas, upright for a tall one. */
const MINIMAP = {
  width: 160,
  height: 120,
  edge: 12,
  inner: 8,
  padding: 50,
  radius: 6,
} as const;

/**
 * The minimap, drawn over the canvas's bottom-left corner, as React Native's
 * `CanvasMinimap`: every card in its colour, and a frame round what the view
 * shows now. Its colours are the RN theme's (`getMinimapColors`).
 */
export function drawMinimap(
  ctx: cairo.Context,
  model: CanvasModel,
  width: number,
  height: number,
  camera: Camera,
  scheme: 'light' | 'dark' = 'light',
): void {
  if (model.nodes.length === 0) return;
  const dark = scheme === 'dark';
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const n of model.nodes) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + n.width);
    maxY = Math.max(maxY, n.y + n.height);
  }
  minX -= MINIMAP.padding;
  minY -= MINIMAP.padding;
  const bw = Math.max(1, maxX + MINIMAP.padding - minX);
  const bh = Math.max(1, maxY + MINIMAP.padding - minY);
  const box =
    bw / bh < 1
      ? { width: MINIMAP.height, height: MINIMAP.width }
      : { width: MINIMAP.width, height: MINIMAP.height };
  if (
    width < box.width + 2 * MINIMAP.edge ||
    height < box.height + 2 * MINIMAP.edge
  )
    return;
  // Bottom left: the bottom right holds the view's own zoom buttons.
  const x0 = MINIMAP.edge;
  const y0 = height - box.height - MINIMAP.edge;
  const k = Math.min(
    (box.width - 2 * MINIMAP.inner) / bw,
    (box.height - 2 * MINIMAP.inner) / bh,
  );
  const ox = x0 + (box.width - bw * k) / 2;
  const oy = y0 + (box.height - bh * k) / 2;
  const toX = (wx: number) => ox + (wx - minX) * k;
  const toY = (wy: number) => oy + (wy - minY) * k;

  ctx.save();
  roundedRect(ctx, x0, y0, box.width, box.height, MINIMAP.radius);
  ctx.setSourceRgba(...background(dark), 0.96);
  ctx.fillPreserve();
  ctx.setSourceRgba(
    ...(dark
      ? ([0x3f / 255, 0x3f / 255, 0x46 / 255] as Rgb)
      : ([0xd4 / 255, 0xd4 / 255, 0xd8 / 255] as Rgb)),
    1,
  );
  ctx.setLineWidth(1);
  ctx.stroke();
  roundedRect(ctx, x0, y0, box.width, box.height, MINIMAP.radius);
  ctx.clip();
  // Groups behind the cards, as on the canvas.
  for (const n of [
    ...model.nodes.filter(m => m.type === 'group'),
    ...model.nodes.filter(m => m.type !== 'group'),
  ]) {
    const [r, g, b] =
      n.type === 'group' ? fillOf(n.color, dark) : colorOf(n.color);
    ctx.rectangle(
      toX(n.x),
      toY(n.y),
      Math.max(1, n.width * k),
      Math.max(1, n.height * k),
    );
    ctx.setSourceRgba(r, g, b, n.type === 'group' ? 0.5 : 0.85);
    ctx.fill();
  }
  // What the view shows now, in world units, framed.
  const vx = -camera.tx / camera.scale;
  const vy = -camera.ty / camera.scale;
  ctx.rectangle(
    toX(vx),
    toY(vy),
    (width / camera.scale) * k,
    (height / camera.scale) * k,
  );
  ctx.setSourceRgba(
    ...(dark
      ? ([0xfb / 255, 0xbf / 255, 0x24 / 255] as Rgb)
      : ([0xf5 / 255, 0x9e / 255, 0x0b / 255] as Rgb)),
    1,
  );
  ctx.setLineWidth(1.5);
  ctx.stroke();
  ctx.restore();
}
