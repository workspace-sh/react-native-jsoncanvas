import {useCallback, useState, useEffect, useRef} from 'react';
import {ClipOp, Skia, createPicture, matchFont, PaintStyle, TileMode} from 'react-native-skia';
import {canvasFont} from './fonts';
import type {SkPicture, SkCanvas, SkFont, SkPaint, SkImage} from 'react-native-skia';
import type {CanvasNode, CanvasEdge, TextNode, LinkNode, FileNode, GroupNode, PicturePath} from '../core';
import type {EnrichedTextNode} from './extensions/cssclasses';
import {hasCallouts, parseCallouts, getHeader, getFooter, getLabels, getCenteredCallout} from './extensions/callouts';
import {
  getNodeColors, getMutedTextColor, getTextColor, getLinkColor,
  resolveEdgeColor, EDGE_LABEL_TEXT_COLOR, type ColorScheme,
} from './theme';
import {CHIP, EDGE_LABEL, FILE_IMAGE, GROUP_LABEL, LABEL, LINK, NODE, ZONE} from './metrics';
import {linkText} from './nodes/linkText';
import {FONT_SIZE, H4, SYSTEM_FONT, type FontConfig} from './typography';
import {cardLabel, hasInlineLabel, type ImageNames} from './utils/fileNodeLabel';
import {parseToSegments, toPlainText} from '../core/markdown';
import {buildParagraph, getParagraphColours} from './paragraphBuilder';
import {pictureUri, type RemoteImages} from './utils/remoteImages';
import {coveredBy} from './utils/covering';
import {shapeClipPath, parallelogramPath} from './nodes/shapes';
import {connectionPoint as getConnectionPoint, controlPoints as computeControlPoints, endAngle as bezierEndAngle} from '../core/line-geometry';

// ---------- Fonts ----------
//
// Sizes come from typography.ts, shared with the live tree. The SkFont
// objects themselves stay local: this path caches by FontConfig identity,
// the live tree by a string key, and a handle is not safely shared across.

const fontCache = new Map<FontConfig, SkFont>();
function getFont(config: FontConfig): SkFont {
  let f = fontCache.get(config);
  if (!f) {
    const spec: Parameters<typeof matchFont>[0] = {
      fontFamily: config.fontFamily ?? SYSTEM_FONT,
      fontSize: config.fontSize,
    };
    if (config.fontWeight) spec.fontWeight = config.fontWeight;
    f = canvasFont(spec);
    fontCache.set(config, f);
  }
  return f;
}

// Link/file/label fonts
let _hostnameFont: SkFont | null = null;
let _urlFont: SkFont | null = null;
let _fileNameFont: SkFont | null = null;
let _fileSubpathFont: SkFont | null = null;
let _labelFont: SkFont | null = null;

function getHostnameFont(): SkFont {
  if (!_hostnameFont) _hostnameFont = canvasFont({fontFamily: SYSTEM_FONT, fontSize: FONT_SIZE.linkHostname, fontWeight: 'bold'});
  return _hostnameFont;
}
function getUrlFont(): SkFont {
  if (!_urlFont) _urlFont = canvasFont({fontFamily: SYSTEM_FONT, fontSize: FONT_SIZE.linkUrl});
  return _urlFont;
}
function getFileNameFont(): SkFont {
  if (!_fileNameFont) _fileNameFont = canvasFont({fontFamily: SYSTEM_FONT, fontSize: FONT_SIZE.fileName, fontWeight: 'bold'});
  return _fileNameFont;
}
function getFileSubpathFont(): SkFont {
  if (!_fileSubpathFont) _fileSubpathFont = canvasFont({fontFamily: SYSTEM_FONT, fontSize: FONT_SIZE.fileSubpath});
  return _fileSubpathFont;
}
function getEdgeLabelFont(): SkFont {
  if (!_labelFont) _labelFont = canvasFont({fontFamily: SYSTEM_FONT, fontSize: FONT_SIZE.edgeLabel});
  return _labelFont;
}

// ---------- Paint helpers ----------

// Pre-allocated paint pool — reused across all draw calls during recording.
// Each paint is configured via setColor/setStyle/setStrokeWidth before use.
const _fillPaint = Skia.Paint();
const _strokePaint = Skia.Paint();
_strokePaint.setStyle(PaintStyle.Stroke);
const _textPaint = Skia.Paint();
const _gradientPaint = Skia.Paint();

/**
 * Paint for `drawImageRect`. Opaque white is not a colour choice — the image
 * supplies its own pixels and the paint only has to avoid tinting or fading
 * them. Named so it doesn't read as a themeable value that someone should
 * later route through `theme.ts`.
 */
const IMAGE_PAINT_COLOR = '#FFFFFF';

function useFillPaint(color: string): SkPaint {
  _fillPaint.setColor(Skia.Color(color));
  _fillPaint.setStyle(PaintStyle.Fill);
  _fillPaint.setPathEffect(null);
  _fillPaint.setShader(null);
  return _fillPaint;
}

const DEG_TO_RAD = Math.PI / 180;

/** Compute gradient start/end points for a given angle within a rect. Must
 *  match `SkiaCardRenderer.gradientPoints` exactly so the two paths produce
 *  identical gradients. */
function gradientPoints(x: number, y: number, w: number, h: number, deg: number) {
  const cx = x + w / 2;
  const cy = y + h / 2;
  const rad = deg * DEG_TO_RAD;
  const dx = Math.cos(rad) * w / 2;
  const dy = Math.sin(rad) * h / 2;
  return {start: {x: cx - dx, y: cy - dy}, end: {x: cx + dx, y: cy + dy}};
}

/** Build a fresh paint configured with a linear gradient shader fading from
 *  `activeColor` to `fadeColor`. Used in the Picture path to match the live
 *  tree's two-pass fill rendering. The caller passes `colors.activeTransparent`
 *  (same hue at alpha 0) as `fadeColor` so the midpoint interpolation stays
 *  inside the active colour's family — fading to a literal transparent black
 *  reads as muddy/brown on a light canvas background. See #163. */
function useGradientPaint(start: {x: number; y: number}, end: {x: number; y: number}, activeColor: string, fadeColor: string): SkPaint {
  const shader = Skia.Shader.MakeLinearGradient(
    start,
    end,
    [Skia.Color(activeColor), Skia.Color(fadeColor)],
    null,
    TileMode.Clamp,
  );
  _gradientPaint.setShader(shader);
  _gradientPaint.setStyle(PaintStyle.Fill);
  _gradientPaint.setPathEffect(null);
  return _gradientPaint;
}

function useStrokePaint(color: string, width: number): SkPaint {
  _strokePaint.setColor(Skia.Color(color));
  _strokePaint.setStrokeWidth(width);
  _strokePaint.setPathEffect(null);
  return _strokePaint;
}

function useTextPaint(color: string): SkPaint {
  _textPaint.setColor(Skia.Color(color));
  return _textPaint;
}

const SVG_RE = /\.svg$/i;
const RASTER_RE = /\.(png|jpg|jpeg|gif|webp|bmp|ico)$/i;

// ---------- Image cache ----------

// SVGs are excluded from Picture recording — they render live during pinch
// to preserve vector fidelity at any zoom level.
type ImageCacheEntry = {type: 'raster'; image: SkImage};
export type ImageCache = Map<string, ImageCacheEntry>;

/** Extract raster image URIs from nodes (group backgrounds + file node images).
 *  SVGs are excluded — they render live during pinch for vector fidelity. */
function collectImageUris(allNodes: CanvasNode[], basePath?: string | PicturePath, remoteImages?: RemoteImages): string[] {
  const uris: string[] = [];
  for (const node of allNodes) {
    const drawn = node.type === 'group' ? !!node.background && !SVG_RE.test(node.background) : node.type === 'file' && RASTER_RE.test(node.file);
    const uri = drawn ? pictureUri(node, basePath, remoteImages) : null;
    if (uri) uris.push(uri);
  }
  return [...new Set(uris)];
}

/** Load raster image URIs into a cache via Skia's imperative Data/Image APIs. */
async function loadImageCache(uris: string[]): Promise<ImageCache> {
  const cache: ImageCache = new Map();
  const promises = uris.map(async (uri) => {
    try {
      const data = await Skia.Data.fromURI(uri);
      if (!data) return;
      const image = Skia.Image.MakeFromEncoded(data);
      if (image) cache.set(uri, {type: 'raster', image});
    } catch (err) {
      console.warn(`[useCanvasPicture] Failed to load image ${uri}:`, err);
    }
  });
  await Promise.all(promises);
  return cache;
}

// Mirrors `makeSideBorderPath` in SkiaCardRenderer.tsx — see that file for
// the per-side geometry rationale. The two paths must stay in sync (Picture
// recording vs live tree).
function makeSideBorderPath(x: number, y: number, w: number, h: number, r: number, side: 'top' | 'bottom' | 'left' | 'right') {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  const right = x + w;
  const bottom = y + h;
  const inset = radius * (1 - Math.SQRT1_2);
  const ix = x + inset;
  const iy = y + inset;
  const ixr = right - inset;
  const iyb = bottom - inset;
  let d = '';
  switch (side) {
    case 'top':
      d = `M ${ix} ${iy} A ${radius} ${radius} 0 0 1 ${x + radius} ${y} L ${right - radius} ${y} A ${radius} ${radius} 0 0 1 ${ixr} ${iy}`;
      break;
    case 'right':
      d = `M ${ixr} ${iy} A ${radius} ${radius} 0 0 1 ${right} ${y + radius} L ${right} ${bottom - radius} A ${radius} ${radius} 0 0 1 ${ixr} ${iyb}`;
      break;
    case 'bottom':
      d = `M ${ixr} ${iyb} A ${radius} ${radius} 0 0 1 ${right - radius} ${bottom} L ${x + radius} ${bottom} A ${radius} ${radius} 0 0 1 ${ix} ${iyb}`;
      break;
    case 'left':
      d = `M ${ix} ${iyb} A ${radius} ${radius} 0 0 1 ${x} ${bottom - radius} L ${x} ${y + radius} A ${radius} ${radius} 0 0 1 ${ix} ${iy}`;
      break;
  }
  return Skia.Path.MakeFromSVGString(d);
}

function makeParaPath(x: number, y: number, w: number, h: number, dir: 'left' | 'right') {
  return Skia.Path.MakeFromSVGString(parallelogramPath(x, y, w, h, dir));
}

function drawCard(canvas: SkCanvas, node: CanvasNode, colorScheme: ColorScheme) {
  const isGroup = node.type === 'group';
  const colors = getNodeColors(node.color, colorScheme);

  const renderProps = (node as CanvasNode & Partial<EnrichedTextNode>).renderProps;
  const shape = renderProps?.shape;
  const isFill = renderProps?.fill;
  const isTransparent = renderProps?.transparent;
  const isNocolor = renderProps?.nocolor;
  const hideBorder = renderProps?.borderStyle === 'none';
  const borderStyle = renderProps?.borderStyle;
  const borderSides = renderProps?.borderSides;
  const isPill = renderProps?.pill;
  const rotation = renderProps?.rotateCard;
  const gradientDeg = renderProps?.gradientDeg;

  const fillColor = isTransparent || isNocolor
    ? 'transparent'
    : isFill
      ? colors.active
      : isGroup
        ? colors.background
        : colors.card;

  const borderRadius = isPill
    ? Math.min(node.width, node.height) / 2
    : shape === 'rectangle' ? 0 : (isGroup ? 12 : 8);
  const showFill = !isTransparent && !isNocolor;
  const hasGradient = gradientDeg != null && showFill;
  const gradPts = hasGradient
    ? gradientPoints(node.x, node.y, node.width, node.height, gradientDeg!)
    : null;

  // Card rotation — must match `SkiaCardRenderer.tsx` and `drawTextNode`
  // exactly so card outline + body text rotate around the same centre.
  if (rotation != null) {
    const cx = node.x + node.width / 2;
    const cy = node.y + node.height / 2;
    canvas.save();
    canvas.rotate(rotation, cx, cy);
  }

  if (shape === 'circle') {
    // Fills the full card bounds — true circle when square, stretched ellipse
    // otherwise. Matches Canvas Candy's CSS-driven origin (`border-radius: 50%`
    // on a sized box) and the test fixtures' own intent: see the matching
    // comment + rationale in `SkiaCardRenderer.tsx`. Mirrors that renderer
    // exactly per the two-paths-in-sync rule.
    const oval = {x: node.x, y: node.y, width: node.width, height: node.height};
    if (showFill) canvas.drawOval(oval, useFillPaint(fillColor));
    if (hasGradient && gradPts) {
      canvas.drawOval(oval, useGradientPaint(gradPts.start, gradPts.end, colors.active, colors.activeTransparent));
    }
    if (!hideBorder) {
      const sp = useStrokePaint(colors.border, 1);
      if (borderStyle === 'dashed') sp.setPathEffect(Skia.PathEffect.MakeDash([6, 4]));
      if (borderStyle === 'dotted') sp.setPathEffect(Skia.PathEffect.MakeDash([2, 3]));
      canvas.drawOval(oval, sp);
    }
  } else if (shape === 'parallelogram-left' || shape === 'parallelogram-right') {
    const dir = shape === 'parallelogram-left' ? 'left' : 'right';
    const path = makeParaPath(node.x, node.y, node.width, node.height, dir);
    if (path) {
      if (showFill) canvas.drawPath(path, useFillPaint(fillColor));
      if (hasGradient && gradPts) {
        canvas.drawPath(path, useGradientPaint(gradPts.start, gradPts.end, colors.active, colors.activeTransparent));
      }
      if (!hideBorder) {
        const sp = useStrokePaint(colors.border, 1);
        if (borderStyle === 'dashed') sp.setPathEffect(Skia.PathEffect.MakeDash([6, 4]));
        if (borderStyle === 'dotted') sp.setPathEffect(Skia.PathEffect.MakeDash([2, 3]));
        canvas.drawPath(path, sp);
      }
    }
  } else {
    const rr = {
      rect: {x: node.x, y: node.y, width: node.width, height: node.height},
      rx: borderRadius, ry: borderRadius,
    };
    if (showFill) canvas.drawRRect(rr, useFillPaint(fillColor));
    if (hasGradient && gradPts) {
      canvas.drawRRect(rr, useGradientPaint(gradPts.start, gradPts.end, colors.active, colors.activeTransparent));
    }
    if (!hideBorder && borderSides && borderSides.length > 0) {
      // Per-side borders that hug the rounded corners — mirrors
      // SkiaCardRenderer.tsx exactly per the two-paths-in-sync rule.
      const sp = useStrokePaint(colors.border, 1);
      for (const side of borderSides) {
        const path = makeSideBorderPath(node.x, node.y, node.width, node.height, borderRadius, side);
        if (path) canvas.drawPath(path, sp);
      }
    } else if (!hideBorder) {
      const sp = useStrokePaint(colors.border, 1);
      if (isGroup || borderStyle === 'dashed') sp.setPathEffect(Skia.PathEffect.MakeDash([6, 4]));
      else if (borderStyle === 'dotted') sp.setPathEffect(Skia.PathEffect.MakeDash([2, 3]));
      canvas.drawRRect(rr, sp);
      // Double border: inset second stroke
      if (borderStyle === 'double') {
        const innerRr = {
          rect: {x: node.x + 3, y: node.y + 3, width: node.width - 6, height: node.height - 6},
          rx: Math.max(0, borderRadius - 3), ry: Math.max(0, borderRadius - 3),
        };
        canvas.drawRRect(innerRr, useStrokePaint(colors.border, 1));
      }
    }
  }

  if (rotation != null) {
    canvas.restore();
  }
}

function drawGroupBackground(canvas: SkCanvas, node: GroupNode, imageCache: ImageCache, basePath?: string | PicturePath, remoteImages?: RemoteImages) {
  const uri = pictureUri(node, basePath, remoteImages);
  if (!uri) return;
  const entry = imageCache.get(uri);
  if (!entry || entry.type !== 'raster') return;

  const image = entry.image;
  const imgWidth = image.width();
  const imgHeight = image.height();
  const style = node.backgroundStyle ?? 'cover';

  // Clip to rounded rect
  const rr = {
    rect: {x: node.x, y: node.y, width: node.width, height: node.height},
    rx: 12,
    ry: 12,
  };
  canvas.save();
  canvas.clipRRect(rr, 1 /* ClipOp.Intersect */, true);

  if (style === 'cover') {
    const scl = Math.max(node.width / imgWidth, node.height / imgHeight);
    const dw = imgWidth * scl;
    const dh = imgHeight * scl;
    const dx = node.x + (node.width - dw) / 2;
    const dy = node.y + (node.height - dh) / 2;
    const src = {x: 0, y: 0, width: imgWidth, height: imgHeight};
    const dst = {x: dx, y: dy, width: dw, height: dh};
    canvas.drawImageRect(image, src, dst, useFillPaint(IMAGE_PAINT_COLOR));
  } else {
    // contain
    const scl = Math.min(node.width / imgWidth, node.height / imgHeight);
    const dw = imgWidth * scl;
    const dh = imgHeight * scl;
    const dx = node.x + (node.width - dw) / 2;
    const dy = node.y + (node.height - dh) / 2;
    const src = {x: 0, y: 0, width: imgWidth, height: imgHeight};
    const dst = {x: dx, y: dy, width: dw, height: dh};
    canvas.drawImageRect(image, src, dst, useFillPaint(IMAGE_PAINT_COLOR));
  }
  canvas.restore();
}

function drawFileImage(canvas: SkCanvas, node: FileNode, imageCache: ImageCache, basePath: string | PicturePath | undefined, imageNames: ImageNames, remoteImages?: RemoteImages) {
  if (!RASTER_RE.test(node.file)) return; // SVGs render live for vector fidelity
  const uri = pictureUri(node, basePath, remoteImages);
  if (!uri) return;
  const entry = imageCache.get(uri);
  if (!entry) return;

  // Reserve label room only when a label will actually be drawn — otherwise
  // the image is pushed up the card to clear empty space. Must match
  // `destBox` in SkiaImageRenderer, or the recording and the live tree place
  // the same image differently.
  const labelSpace = hasInlineLabel(node, imageNames) ? FILE_IMAGE.labelSpace : 0;
  const x = node.x + FILE_IMAGE.margin;
  const y = node.y + FILE_IMAGE.margin;
  const w = Math.max(0, node.width - FILE_IMAGE.margin * 2);
  const h = Math.max(0, node.height - FILE_IMAGE.margin * 2 - labelSpace);
  if (w === 0 || h === 0) return;

  // Raster images are drawn at source resolution. Zoom fidelity is bounded
  // by source pixel density — if images pixelate on zoom-in, the source
  // asset is too small, not the recording path.
  const image = entry.image;
  const imgW = image.width();
  const imgH = image.height();
  const scl = Math.min(w / imgW, h / imgH);
  const dw = imgW * scl;
  const dh = imgH * scl;
  const dx = x + (w - dw) / 2;
  const dy = y + (h - dh) / 2;
  const src = {x: 0, y: 0, width: imgW, height: imgH};
  const dst = {x: dx, y: dy, width: dw, height: dh};

  canvas.save();
  canvas.clipRect({x, y, width: w, height: h}, 1 /* ClipOp.Intersect */, true);
  canvas.drawImageRect(image, src, dst, useFillPaint(IMAGE_PAINT_COLOR));
  canvas.restore();
}

function drawTextNode(canvas: SkCanvas, node: TextNode, colorScheme: ColorScheme) {
  const enriched = node as TextNode & Partial<EnrichedTextNode>;
  const rawContent = enriched.displayText ?? node.text;
  if (!rawContent) return;

  // Process callouts (same as SkiaTextRenderer)
  const {bodyText, callouts} = hasCallouts(rawContent)
    ? parseCallouts(rawContent)
    : {bodyText: rawContent, callouts: []};
  const header = getHeader(callouts);
  const footer = getFooter(callouts);
  const labels = getLabels(callouts);
  const centered = getCenteredCallout(callouts);
  const headerSpace = header ? ZONE.height : 0;
  const footerSpace = footer ? ZONE.height : 0;

  // Clip the text-node output to the card outline — mirrors the
  // `<Group clip>` wrapper at the bottom of `SkiaTextRenderer` so the Picture
  // overlay produces the same clipped result during pinch (#167). For
  // circle / parallelogram cards, clip to the shape path so text respects the
  // curved / slanted edge (#53); otherwise the bounding rect. Every return
  // path below MUST be preceded by `canvas.restore()` to keep the save stack
  // balanced.
  const shape = enriched.renderProps?.shape;
  const shapeClip = shapeClipPath(shape, node.x, node.y, node.width, node.height);
  canvas.save();
  if (shapeClip) {
    const clipPath = Skia.Path.MakeFromSVGString(shapeClip);
    if (clipPath) {
      canvas.clipPath(clipPath, 1 /* ClipOp.Intersect */, true);
    } else {
      canvas.clipRect(
        {x: node.x, y: node.y, width: node.width, height: node.height},
        1 /* ClipOp.Intersect */,
        true,
      );
    }
  } else {
    canvas.clipRect(
      {x: node.x, y: node.y, width: node.width, height: node.height},
      1 /* ClipOp.Intersect */,
      true,
    );
  }

  // Side labels (cc-label-left / -right) — draw rotated, for BOTH label-only
  // and mixed-zone cards. Drawn here (before the body early-returns) so every
  // exit path includes labels; they occupy the card's edge columns and don't
  // overlap centred body text. Mirrors the dedicated SkiaCardLabelRenderer in
  // the live tree (#64). Inside the clip save() from above.
  if (labels.length > 0) {
    const lCx = node.x + node.width / 2;
    const lCy = node.y + node.height / 2;
    for (const label of labels) {
      const labelText = toPlainText(label.text);
      if (!labelText) continue;
      const labelFont = getFont(H4);
      const labelWidth = labelFont.measureText(labelText).width;
      const isLeft = label.zone === 'label-left';
      const angle = isLeft ? -90 : 90;

      canvas.save();
      canvas.rotate(angle, lCx, lCy);
      canvas.drawText(labelText, lCx - labelWidth / 2, lCy + H4.fontSize / 2,
        useTextPaint(getTextColor(colorScheme)), labelFont);
      canvas.restore();

      if (!label.noBorder) {
        const borderX = isLeft ? node.x + ZONE.height : node.x + node.width - ZONE.height;
        canvas.drawLine(borderX, node.y + 1, borderX, node.y + node.height - 1,
          useStrokePaint(getMutedTextColor(colorScheme), 0.5));
      }
    }
  }

  const textColor = getTextColor(colorScheme);
  const mutedColor = getMutedTextColor(colorScheme);

  const maxWidth = Math.max(1, node.width - NODE.padding * 2);
  const maxHeight = node.height - NODE.padding * 2 - headerSpace - footerSpace;
  if (maxHeight <= 0) {
    canvas.restore();
    return;
  }

  // Draw header zone
  if (header) {
    const hFont = getFont(H4);
    const hY = node.y + 6 + H4.fontSize;
    const hText = toPlainText(header.text);
    if (hText) {
      const hW = hFont.measureText(hText).width;
      const hX = node.x + NODE.padding + (maxWidth - hW) / 2;
      canvas.drawText(hText, hX, hY, useTextPaint(textColor), hFont);
    }
    if (!header.noBorder) {
      canvas.drawLine(node.x + 1, node.y + 28, node.x + node.width - 1, node.y + 28, useStrokePaint(mutedColor, 0.5));
    }
  }

  // Draw footer zone
  if (footer) {
    const fFont = getFont(H4);
    const fBaseY = node.y + node.height - footerSpace;
    const fY = fBaseY + 6 + H4.fontSize;
    const fText = toPlainText(footer.text);
    if (fText) {
      const fW = fFont.measureText(fText).width;
      const fX = node.x + NODE.padding + (maxWidth - fW) / 2;
      canvas.drawText(fText, fX, fY, useTextPaint(textColor), fFont);
    }
    if (!footer.noBorder) {
      canvas.drawLine(node.x + 1, fBaseY, node.x + node.width - 1, fBaseY, useStrokePaint(mutedColor, 0.5));
    }
  }

  // Body text — render via Skia Paragraph so the picture matches the live
  // tree (`SkiaTextRenderer`) exactly. Both paths share `buildParagraph`
  // from `paragraphBuilder.ts`, so HarfBuzz shaping, font fallback, and
  // line metrics are identical regardless of which path renders.
  const textContent = centered ? centered.text : bodyText;
  if (!textContent) {
    canvas.restore();
    return;
  }

  const segments = parseToSegments(textContent);
  const palette = getParagraphColours(colorScheme);
  const paragraph = buildParagraph(segments, maxWidth, palette);
  if (!paragraph) {
    canvas.restore();
    return;
  }

  const centerText = enriched.renderProps?.textAlign === 'center'
    || centered != null
    || shape === 'circle' || shape === 'parallelogram-left' || shape === 'parallelogram-right';

  const paragraphHeight = paragraph.getHeight();
  const baseX = node.x + NODE.padding;
  const bodyYStart = node.y + NODE.padding + headerSpace;
  const yOffset = centerText && paragraphHeight < maxHeight
    ? (maxHeight - paragraphHeight) / 2
    : 0;

  // Text/card rotation
  const rotateText = enriched.renderProps?.rotateText;
  const rotateCard = enriched.renderProps?.rotateCard;
  const rotation = rotateText ?? rotateCard;
  if (rotation != null) {
    const cx = node.x + node.width / 2;
    const cy = node.y + node.height / 2;
    canvas.save();
    canvas.rotate(rotation, cx, cy);
  }

  paragraph.paint(canvas, baseX, bodyYStart + yOffset);

  if (rotation != null) {
    canvas.restore();
  }

  canvas.restore(); // matches the save() + clipRect() at function top (#167)
}

function drawLinkNode(canvas: SkCanvas, node: LinkNode, colorScheme: ColorScheme) {
  const linkColor = getLinkColor(colorScheme);
  const mutedColor = getMutedTextColor(colorScheme);

  const {site, address} = linkText(node.url, node.width - NODE.padding * 2, {
    site: text => getHostnameFont().measureText(text).width,
    address: text => getUrlFont().measureText(text).width,
  });
  const x = node.x + NODE.padding;
  const top = node.y + NODE.padding;
  canvas.drawText(site, x, top + LINK.siteOffset, useTextPaint(linkColor), getHostnameFont());
  canvas.drawText(address, x, top + LINK.addressOffset, useTextPaint(mutedColor), getUrlFont());
}

function drawFileLabel(canvas: SkCanvas, node: FileNode, colorScheme: ColorScheme, imageNames: ImageNames, remoteImages?: RemoteImages, basePath?: string | PicturePath) {
  // Where the platform reveals filenames on demand, image nodes carry no
  // baked-in label (#49) — and the hover chip is never recorded here even
  // when one is showing. This snapshot stands in for the live tree during a
  // pinch, so a chip baked into it would freeze mid-gesture, still showing a
  // label the live tree beneath had already dismissed. Mirrors the early
  // return in `SkiaFileRenderer`; the two paths must agree.
  const label = cardLabel(node, imageNames, remoteImages, basePath);
  if (!label) return;

  const labelY = label.centred
    ? node.y + node.height / 2 + LABEL.centredBaselineNudge
    : node.y + node.height - LABEL.imageBaselineFromBottom;
  const labelX = node.x + node.width / 2;

  const nameFont = getFileNameFont();
  canvas.drawText(label.name, labelX - nameFont.measureText(label.name).width / 2, labelY, useTextPaint(getTextColor(colorScheme)), nameFont);

  if (label.detail) {
    const subFont = getFileSubpathFont();
    canvas.drawText(
      label.detail,
      labelX - subFont.measureText(label.detail).width / 2,
      labelY + CHIP.subpathLineHeight,
      useTextPaint(getMutedTextColor(colorScheme)),
      subFont,
    );
  }
}

function drawGroupLabel(canvas: SkCanvas, node: GroupNode, colorScheme: ColorScheme) {
  if (!node.label) return;
  const colors = getNodeColors(node.color, colorScheme);
  const font = canvasFont({fontFamily: SYSTEM_FONT, fontSize: FONT_SIZE.groupLabel, fontWeight: 'bold'});

  const textWidth = font.measureText(node.label).width;
  const pillWidth = textWidth + GROUP_LABEL.paddingX * 2;
  const pillHeight = FONT_SIZE.groupLabel + GROUP_LABEL.paddingY * 2;
  const x = node.x;
  const y = node.y - pillHeight - 8;

  canvas.drawRRect(
    {rect: {x, y, width: pillWidth, height: pillHeight}, rx: EDGE_LABEL.radius, ry: EDGE_LABEL.radius},
    useFillPaint(colors.active),
  );
  canvas.drawText(node.label, x + GROUP_LABEL.paddingX, y + GROUP_LABEL.paddingY + FONT_SIZE.groupLabel, useTextPaint(colors.onActive), font);
}

function drawEdge(canvas: SkCanvas, edge: CanvasEdge, fromNode: CanvasNode, toNode: CanvasNode) {
  const from = getConnectionPoint(fromNode, edge.fromSide);
  const to = getConnectionPoint(toNode, edge.toSide);
  const color = resolveEdgeColor(edge.color);
  const {cp1, cp2} = computeControlPoints(from, to, edge.fromSide, edge.toSide);

  // Curve
  const curvePath = Skia.PathBuilder.Make()
    .moveTo(from.x, from.y)
    .cubicTo(cp1.x, cp1.y, cp2.x, cp2.y, to.x, to.y)
    .detach();
  canvas.drawPath(curvePath, useStrokePaint(color, 2));

  // Arrows
  const drawArrow = (x: number, y: number, angle: number) => {
    const size = 8;
    const a1 = angle + Math.PI * 0.8;
    const a2 = angle - Math.PI * 0.8;
    const path = Skia.PathBuilder.Make()
      .moveTo(x, y)
      .lineTo(x + size * Math.cos(a1), y + size * Math.sin(a1))
      .lineTo(x + size * Math.cos(a2), y + size * Math.sin(a2))
      .close()
      .detach();
    canvas.drawPath(path, useFillPaint(color));
  };

  if (edge.fromEnd === 'arrow') {
    drawArrow(from.x, from.y, bezierEndAngle(from, cp1));
  }
  if (edge.toEnd !== 'none') {
    drawArrow(to.x, to.y, bezierEndAngle(to, cp2));
  }

  // Label at bezier midpoint
  if (edge.label) {
    const midX = 0.125 * from.x + 0.375 * cp1.x + 0.375 * cp2.x + 0.125 * to.x;
    const midY = 0.125 * from.y + 0.375 * cp1.y + 0.375 * cp2.y + 0.125 * to.y;
    const font = getEdgeLabelFont();
    const labelWidth = font.measureText(edge.label).width + EDGE_LABEL.paddingX * 2;
    const labelHeight = FONT_SIZE.edgeLabel + EDGE_LABEL.paddingY * 2;

    canvas.drawRRect(
      {rect: {x: midX - labelWidth / 2, y: midY - labelHeight / 2, width: labelWidth, height: labelHeight}, rx: EDGE_LABEL.radius, ry: EDGE_LABEL.radius},
      useFillPaint(color),
    );
    canvas.drawText(edge.label, midX - labelWidth / 2 + EDGE_LABEL.paddingX, midY + 4, useTextPaint(EDGE_LABEL_TEXT_COLOR), font);
  }
}

// ---------- Recording ----------

interface RecordingInputs {
  allNodes: CanvasNode[];
  edges: CanvasEdge[];
  nodeMap: Map<string, CanvasNode>;
  colorScheme: ColorScheme;
  /** Directory containing the .canvas file — used to resolve relative `file` paths. */
  basePath?: string | PicturePath;
  /** Whether image names are drawn in their cards (CanvasView's `imageNames`). */
  imageNames?: ImageNames;
  remoteImages?: RemoteImages;
  /** Which version of the document this is: the recording made of it says so (`CanvasPictures.revision`). */
  revision?: number;
}

/**
 * How much of the canvas a recording holds:
 * - `full`: everything (the Picture the canvas draws from).
 * - `overview`: everything but text (paragraphs, link and file labels, group
 *   labels), for when the canvas is zoomed out so far that text would be a
 *   pixel or two high: thousands of unreadable glyph runs were most of a
 *   zoomed-out frame's drawing.
 * - `shapes`: cards and edges only, for the minimap.
 */
export type RecordingDetail = 'full' | 'overview' | 'shapes';

/** What `recordCanvasPicture` and `recordLayers` draw from: the nodes' kinds sorted out once. */
function sortInputs(inputs: RecordingInputs) {
  const {allNodes, edges, nodeMap} = inputs;
  const groupNodes = allNodes.filter((n): n is GroupNode => n.type === 'group');
  const resolvedEdges = edges
    .map(e => {
      const f = nodeMap.get(e.fromNode);
      const t = nodeMap.get(e.toNode);
      return f && t ? {edge: e, fromNode: f, toNode: t} : null;
    })
    .filter(Boolean) as Array<{edge: CanvasEdge; fromNode: CanvasNode; toNode: CanvasNode}>;

  // Tight bounds from actual content — Skia uses this as a culling hint during replay
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const node of allNodes) {
    minX = Math.min(minX, node.x);
    minY = Math.min(minY, node.y);
    maxX = Math.max(maxX, node.x + node.width);
    maxY = Math.max(maxY, node.y + node.height);
  }
  const pad = 100; // headroom for group labels above nodes and edge overshoot
  const bounds = allNodes.length > 0
    ? {x: minX - pad, y: minY - pad, width: maxX - minX + pad * 2, height: maxY - minY + pad * 2}
    : {x: 0, y: 0, width: 1, height: 1};

  return {
    groupNodes,
    nonGroupNodes: allNodes.filter(n => n.type !== 'group'),
    textNodes: allNodes.filter((n): n is TextNode => n.type === 'text'),
    linkNodes: allNodes.filter((n): n is LinkNode => n.type === 'link'),
    fileNodes: allNodes.filter((n): n is FileNode => n.type === 'file'),
    labelledGroups: groupNodes.filter(n => !!n.label),
    resolvedEdges,
    covered: coveredBy(allNodes),
    bounds,
  };
}

type Sorted = ReturnType<typeof sortInputs>;

/** Draw what's in a card, less where the cards over it cover it. */
function drawUncovered(canvas: SkCanvas, d: Sorted, node: CanvasNode, draw: () => void) {
  const outlines = d.covered.get(node.id);
  if (!outlines) {
    draw();
    return;
  }
  canvas.save();
  for (const outline of outlines) {
    const path = Skia.Path.MakeFromSVGString(outline);
    if (path) canvas.clipPath(path, ClipOp.Difference, true);
  }
  draw();
  canvas.restore();
}

/**
 * The canvas's drawing, layer by layer, bottom to top. Each layer is its own
 * Picture, so a change that touches one (images finishing loading) records
 * that one again rather than everything, and the overview is the full
 * drawing less its text layers rather than a second recording. Drawn one
 * after another they make exactly the drawing one recording makes.
 */
const LAYERS = {
  /** Layer 1: group cards. */
  groups: (canvas: SkCanvas, d: Sorted, inputs: RecordingInputs) => {
    for (const node of d.groupNodes) drawCard(canvas, node, inputs.colorScheme);
  },
  /** Layer 2: group background images. */
  groupImages: (canvas: SkCanvas, d: Sorted, inputs: RecordingInputs, images: ImageCache) => {
    for (const node of d.groupNodes) drawGroupBackground(canvas, node, images, inputs.basePath, inputs.remoteImages);
  },
  /** Layers 3 and 4: edges, then the other cards. */
  shapes: (canvas: SkCanvas, d: Sorted, inputs: RecordingInputs) => {
    for (const {edge, fromNode, toNode} of d.resolvedEdges) drawEdge(canvas, edge, fromNode, toNode);
    for (const node of d.nonGroupNodes) drawCard(canvas, node, inputs.colorScheme);
  },
  /** Layer 5: text, links and file labels. */
  text: (canvas: SkCanvas, d: Sorted, inputs: RecordingInputs) => {
    for (const node of d.textNodes) drawUncovered(canvas, d, node, () => drawTextNode(canvas, node, inputs.colorScheme));
    for (const node of d.linkNodes) drawUncovered(canvas, d, node, () => drawLinkNode(canvas, node, inputs.colorScheme));
    for (const node of d.fileNodes) drawUncovered(canvas, d, node, () => drawFileLabel(canvas, node, inputs.colorScheme, inputs.imageNames ?? 'onReveal', inputs.remoteImages, inputs.basePath));
  },
  /** Layer 5: file images. */
  fileImages: (canvas: SkCanvas, d: Sorted, inputs: RecordingInputs, images: ImageCache) => {
    for (const node of d.fileNodes) drawUncovered(canvas, d, node, () => drawFileImage(canvas, node, images, inputs.basePath, inputs.imageNames ?? 'onReveal', inputs.remoteImages));
  },
  /** Layer 6: group labels. */
  groupLabels: (canvas: SkCanvas, d: Sorted, inputs: RecordingInputs) => {
    for (const node of d.labelledGroups) drawGroupLabel(canvas, node, inputs.colorScheme);
  },
};

type LayerName = keyof typeof LAYERS;
const LAYER_ORDER: LayerName[] = ['groups', 'groupImages', 'shapes', 'text', 'fileImages', 'groupLabels'];
/** The layers that draw images: recorded again when images finish loading. */
const IMAGE_LAYERS: LayerName[] = ['groupImages', 'fileImages'];
/** What each recording holds (see RecordingDetail). */
const DETAIL_LAYERS: Record<RecordingDetail, LayerName[]> = {
  full: LAYER_ORDER,
  overview: ['groups', 'groupImages', 'shapes', 'fileImages'],
  shapes: ['groups', 'shapes'],
};

function recordLayer(name: LayerName, d: Sorted, inputs: RecordingInputs, images: ImageCache): SkPicture {
  return createPicture((canvas: SkCanvas) => LAYERS[name](canvas, d, inputs, images), d.bounds);
}

function composeLayers(layers: Partial<Record<LayerName, SkPicture>>, names: LayerName[], bounds: Sorted['bounds']): SkPicture {
  return createPicture((canvas: SkCanvas) => {
    for (const name of names) {
      const layer = layers[name];
      if (layer) canvas.drawPicture(layer);
    }
  }, bounds);
}

function recordCanvasPicture(inputs: RecordingInputs, imageCache: ImageCache, detail: RecordingDetail = 'full'): SkPicture {
  const d = sortInputs(inputs);
  return createPicture((canvas: SkCanvas) => {
    for (const name of DETAIL_LAYERS[detail]) LAYERS[name](canvas, d, inputs, imageCache);
  }, d.bounds);
}

/** The canvas's cards and edges as one Picture, for the minimap: drawn every frame as a single replay rather than thousands of live shapes. */
export function recordShapesPicture(allNodes: CanvasNode[], edges: CanvasEdge[], colorScheme: ColorScheme): SkPicture {
  const nodeMap = new Map(allNodes.map(n => [n.id, n] as const));
  return recordCanvasPicture({allNodes, edges, nodeMap, colorScheme}, new Map(), 'shapes');
}

/**
 * A few nodes and the edges between them, recorded on their own: a node's
 * preview (`CanvasNodePreview`). The same drawing as the canvas's, so a
 * card looks the same lifted out as it does in place.
 */
export function recordNodesPicture(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  colorScheme: ColorScheme,
  basePath: string | PicturePath | undefined,
  imageNames: ImageNames,
  remoteImages: RemoteImages | undefined,
  images: ImageCache,
): SkPicture {
  const groups = nodes.filter(n => n.type === 'group');
  const others = nodes.filter(n => n.type !== 'group');
  const allNodes = [...groups, ...others];
  const nodeMap = new Map(allNodes.map(n => [n.id, n] as const));
  return recordCanvasPicture({allNodes, edges, nodeMap, colorScheme, basePath, imageNames, remoteImages}, images, 'full');
}

/** Loads the raster images some nodes draw (file nodes, group backgrounds), for `recordNodesPicture`. */
export function loadNodeImages(nodes: CanvasNode[], basePath?: string | PicturePath, remoteImages?: RemoteImages): Promise<ImageCache> {
  return loadImageCache(collectImageUris(nodes, basePath, remoteImages));
}

/** The canvas's two recordings: everything, and the same without text for far zoomed out. */
export interface CanvasPictures {
  full: SkPicture;
  overview: SkPicture;
  /** The version of the document they were recorded from. */
  revision: number;
}

/**
 * The canvas less the cards lifted out of it (being dragged or resized), in
 * two: what's under the lines, and what's over them, so a lifted card's own
 * lines are drawn between as they are in place.
 */
export interface RestPictures {
  /** The lifted cards' ids, joined: which lift this was recorded for. */
  of: string;
  under: SkPicture;
  over: SkPicture;
  /** `over` without text, for far zoomed out. */
  overOverview: SkPicture;
}

/** The layers under the lines. */
const UNDER_LAYERS: LayerName[] = ['groups', 'groupImages'];

/** `next`, or the array it was before when they hold the same items. */
function useSameItems<T>(next: T[]): T[] {
  const kept = useRef(next);
  if (kept.current !== next && (kept.current.length !== next.length || next.some((item, i) => item !== kept.current[i]))) kept.current = next;
  return kept.current;
}

const NONE: never[] = [];

// ---------- Hook ----------

/**
 * Records the canvas content as a Skia Picture for replay during pinch-zoom.
 *
 * Raster images are loaded imperatively via Skia.Data.fromURI() +
 * Skia.Image.MakeImageFromEncoded(), then drawn into the Picture alongside
 * all other non-SVG content (cards, text, edges, labels). SVGs are excluded
 * from recording and render live for vector fidelity at any zoom level.
 *
 * The Picture is recorded lazily after inputs change (double-RAF to avoid
 * recording during active layout). Returns null if no Picture is available yet.
 */
export function useCanvasPicture(inputs: RecordingInputs, lifted: ReadonlySet<string> | null = null): {
  pictures: CanvasPictures | null;
  /** The canvas without `lifted`, once it's recorded. */
  rest: RestPictures | null;
  /** Records a few cards on their own, with the images loaded so far. */
  recordNodes: (nodes: CanvasNode[], edges: CanvasEdge[]) => SkPicture;
} {
  const [rest, setRest] = useState<RestPictures | null>(null);
  const [picture, setPicture] = useState<CanvasPictures | null>(null);
  const imageCacheRef = useRef<ImageCache>(new Map());
  const inFlightRef = useRef<Set<string>>(new Set());
  const [cacheVersion, setCacheVersion] = useState(0);

  // Effect 1 — image loading. Depends only on allNodes (every node: the
  // Picture holds the whole canvas). Loads are fire-and-forget: results always merge
  // into the persistent cache regardless of effect cancellation, and bump
  // cacheVersion to trigger a re-record in Effect 2.
  useEffect(() => {
    const uris = collectImageUris(inputs.allNodes, inputs.basePath, inputs.remoteImages);
    const missing = uris.filter(
      uri => !imageCacheRef.current.has(uri) && !inFlightRef.current.has(uri),
    );
    if (missing.length === 0) return;

    missing.forEach(uri => inFlightRef.current.add(uri));

    loadImageCache(missing)
      .then((newEntries) => {
        let added = 0;
        for (const [uri, entry] of newEntries) {
          imageCacheRef.current.set(uri, entry);
          added++;
        }
        if (added > 0) {
          setCacheVersion(v => v + 1);
        }
      })
      .finally(() => {
        missing.forEach(uri => inFlightRef.current.delete(uri));
      });
  }, [inputs.allNodes, inputs.basePath, inputs.remoteImages]);

  // Keep a ref to the latest inputs so the recording effect reads them
  // without depending on the arrays' identity.
  const inputsRef = useRef(inputs);
  inputsRef.current = inputs;

  // Effect 2 — Picture recording, layer by layer (LAYERS). New content, a
  // new colour scheme or a change to how image names show or where images
  // are records every layer; images finishing loading records only the layers that draw them.
  const layersRef = useRef<{key: unknown[]; sorted: Sorted; layers: Partial<Record<LayerName, SkPicture>>} | null>(null);
  useEffect(() => {
    let cancelled = false;

    requestAnimationFrame(() => {
      if (cancelled) return;
      requestAnimationFrame(() => {
        if (cancelled) return;
        const current = inputsRef.current;
        const key = [current.nodeMap, current.colorScheme, current.imageNames, current.remoteImages, current.basePath, current.allNodes, current.edges];
        const kept = layersRef.current;
        const same = kept != null && kept.key.every((k, i) => k === key[i]);
        const sorted = same ? kept.sorted : sortInputs(current);
        const layers: Partial<Record<LayerName, SkPicture>> = same ? {...kept.layers} : {};
        for (const name of LAYER_ORDER) {
          if (!layers[name] || IMAGE_LAYERS.includes(name)) layers[name] = recordLayer(name, sorted, current, imageCacheRef.current);
        }
        layersRef.current = {key, sorted, layers};
        setPicture({
          full: composeLayers(layers, DETAIL_LAYERS.full, sorted.bounds),
          overview: composeLayers(layers, DETAIL_LAYERS.overview, sorted.bounds),
          revision: current.revision ?? 0,
        });
      });
    });

    return () => { cancelled = true; };
  }, [inputs.nodeMap, inputs.colorScheme, inputs.imageNames, inputs.remoteImages, inputs.basePath, cacheVersion]);

  // Effect 3 — the rest of the canvas, while a card is selected: recorded
  // ahead of the drag, and kept through it and after (the drop changes only
  // what isn't in it).
  const restNodes = useSameItems(lifted ? inputs.allNodes.filter(n => !lifted.has(n.id)) : NONE);
  const restEdges = useSameItems(lifted ? inputs.edges.filter(e => !lifted.has(e.fromNode) && !lifted.has(e.toNode)) : NONE);
  const of = lifted ? Array.from(lifted).join(' ') : null;
  useEffect(() => {
    if (of === null) {
      setRest(null);
      return;
    }
    const frame = requestAnimationFrame(() => {
      const current: RecordingInputs = {...inputsRef.current, allNodes: restNodes, edges: restEdges};
      const sorted = sortInputs(current);
      const layers: Partial<Record<LayerName, SkPicture>> = {};
      for (const name of LAYER_ORDER) layers[name] = recordLayer(name, sorted, current, imageCacheRef.current);
      const over = (names: LayerName[]) => composeLayers(layers, names.filter(n => !UNDER_LAYERS.includes(n)), sorted.bounds);
      setRest({of, under: composeLayers(layers, UNDER_LAYERS, sorted.bounds), over: over(DETAIL_LAYERS.full), overOverview: over(DETAIL_LAYERS.overview)});
    });
    return () => cancelAnimationFrame(frame);
  }, [of, restNodes, restEdges, inputs.colorScheme, inputs.imageNames, inputs.remoteImages, inputs.basePath, cacheVersion]);

  const recordNodes = useCallback((nodes: CanvasNode[], edges: CanvasEdge[]): SkPicture => {
    const {colorScheme, basePath, imageNames, remoteImages} = inputsRef.current;
    return recordNodesPicture(nodes, edges, colorScheme, basePath, imageNames ?? 'onReveal', remoteImages, imageCacheRef.current);
    // A new function when what it would draw has changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inputs.colorScheme, inputs.imageNames, inputs.remoteImages, inputs.basePath, cacheVersion]);

  return {pictures: picture, rest, recordNodes};
}
