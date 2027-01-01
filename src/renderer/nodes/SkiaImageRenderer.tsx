import React, {memo} from 'react';
import {Image, ImageSVG, useImage, Group, rect, fitbox, type SkSVG, type SkImage} from 'react-native-skia';
import type {FileNode, PicturePath} from '../../core';
import {devFlags} from '../devFlags';
import {pictureUri, waitingFor, type RemoteImages} from '../utils/remoteImages';
import {useValidatedSvg, getBrokenImageSvg, type ValidatedSvg} from '../utils/useValidatedSvg';
import {hasInlineLabel, type ImageNames} from '../utils/fileNodeLabel';
import {FILE_IMAGE} from '../metrics';

interface Props {
  node: FileNode;
  offsetX: number;
  offsetY: number;
  /** Directory containing the .canvas file, to resolve relative `file` paths against, or what says where each is. */
  basePath?: string | PicturePath;
  /** Whether image names show in the card, so whether room is left for one. */
  imageNames?: ImageNames;
  remoteImages?: RemoteImages;
}

const IMAGE_RE = /\.(png|jpg|jpeg|gif|webp|bmp|ico)$/i;
const SVG_RE = /\.svg$/i;

/** Compute the destination box (inside the file node's bounds, padded for the
 *  filename label where one is drawn) into which the image content is fit.
 *
 *  The label reservation is conditional: where image names are shown only
 *  on demand (`imageNames`), subtracting it would push the image up the card
 *  to clear space nothing occupies. `drawFileImage` in `useCanvasPicture`
 *  computes the same box — they must agree or the Picture overlay places the
 *  image somewhere the live tree doesn't. */
function destBox(node: FileNode, offsetX: number, offsetY: number, imageNames: ImageNames | undefined) {
  const labelSpace = hasInlineLabel(node, imageNames) ? FILE_IMAGE.labelSpace : 0;
  const x = node.x + offsetX + FILE_IMAGE.margin;
  const y = node.y + offsetY + FILE_IMAGE.margin;
  const w = Math.max(0, node.width - FILE_IMAGE.margin * 2);
  const h = Math.max(0, node.height - FILE_IMAGE.margin * 2 - labelSpace);
  return {x, y, w, h};
}

/** Render an SVG (whether the requested asset or the broken-image placeholder)
 *  into the destination box, fit by `contain`. Centralises the fitbox + clip
 *  logic so the success and failure paths render identically.
 *
 *  We pass explicit `width`/`height` (the viewBox-derived intrinsic size)
 *  to `<ImageSVG>` because Skia renders nothing when neither the document
 *  nor the consumer provides a size — and `useValidatedSvg` strips any
 *  `width`/`height` from the root `<svg>` so the document can't override
 *  these (e.g. `width="100%"` resolving against an undefined parent box).
 *  The fitbox transform handles fitting into `dst`. */
function renderSvg(svg: SkSVG, intrinsicW: number, intrinsicH: number, x: number, y: number, w: number, h: number) {
  const src = rect(0, 0, intrinsicW, intrinsicH);
  const dst = rect(x, y, w, h);
  if (devFlags.skipImageGroupClip) {
    return (
      <Group transform={fitbox('contain', src, dst)}>
        <ImageSVG svg={svg} x={0} y={0} width={intrinsicW} height={intrinsicH} />
      </Group>
    );
  }
  return (
    <Group clip={rect(x, y, w, h)}>
      <Group transform={fitbox('contain', src, dst)}>
        <ImageSVG svg={svg} x={0} y={0} width={intrinsicW} height={intrinsicH} />
      </Group>
    </Group>
  );
}

/** Inline broken-image placeholder rendered when an asset can't be loaded.
 *  Returns null only if the placeholder itself failed to construct (which
 *  shouldn't happen — its XML is bundled with the package). */
function BrokenImage({x, y, w, h}: {x: number; y: number; w: number; h: number}) {
  const broken = getBrokenImageSvg();
  if (!broken) return null;
  return renderSvg(broken.svg, broken.intrinsicWidth, broken.intrinsicHeight, x, y, w, h);
}

/** Nothing is drawn here for a picture the host is still looking for, or says isn't there: that card says its file's name (`cardLabel`). */
const isLeftOut = (uri: string | null | undefined, basePath: Props['basePath']): boolean => uri === undefined || (uri === null && typeof basePath === 'function');

function SkiaRasterImage({node, offsetX, offsetY, basePath, imageNames, remoteImages}: Props) {
  const uri = pictureUri(node, basePath, remoteImages);
  const image: SkImage | null = useImage(uri ?? null);
  const {x, y, w, h} = destBox(node, offsetX, offsetY, imageNames);
  if (w === 0 || h === 0) return null;
  if (isLeftOut(uri, basePath)) return null;

  // No URI (relative path with no basePath) is a known-failed load — show the
  // placeholder rather than rendering nothing, so users can see which nodes
  // failed to resolve.
  if (uri == null) return <BrokenImage x={x} y={y} w={w} h={h} />;

  // useImage returns null while loading too, so we can't distinguish loading
  // from missing here. The placeholder appears only after the next render
  // settles — acceptable since useImage typically resolves synchronously for
  // file:// URIs.
  if (!image) return null;

  if (devFlags.skipImageGroupClip) {
    return <Image image={image} x={x} y={y} width={w} height={h} fit="contain" />;
  }
  return (
    <Group clip={rect(x, y, w, h)}>
      <Image image={image} x={x} y={y} width={w} height={h} fit="contain" />
    </Group>
  );
}

function SkiaSvgImage({node, offsetX, offsetY, basePath, imageNames, remoteImages}: Props) {
  const uri = pictureUri(node, basePath, remoteImages);
  const result: ValidatedSvg | null = useValidatedSvg(uri ?? null);
  const {x, y, w, h} = destBox(node, offsetX, offsetY, imageNames);
  if (w === 0 || h === 0) return null;
  if (isLeftOut(uri, basePath)) return null;

  if (result === null) return null; // still loading
  if (!result.valid) return <BrokenImage x={x} y={y} w={w} h={h} />;
  return renderSvg(result.svg, result.intrinsicWidth, result.intrinsicHeight, x, y, w, h);
}

/**
 * Renders file node images via Skia. Uses the validated-SVG path for SVGs
 * (avoiding the JSI `svg.width()` crash described in #122) and `useImage`
 * for raster formats. When loading fails for any reason the bundled
 * Netscape-style "broken image" placeholder is rendered in place.
 */
function SkiaImageRendererView(props: Props) {
  const {node} = props;
  const isSvg = SVG_RE.test(node.file);
  const isImage = IMAGE_RE.test(node.file) || isSvg;
  // One that waits to be loaded says so in its card's label.
  if (!isImage || waitingFor(node, props.remoteImages) !== null) return null;
  return isSvg ? <SkiaSvgImage {...props} /> : <SkiaRasterImage {...props} />;
}

/** Memoised: a culling update re-renders only the nodes entering or leaving, not every visible one. */
export const SkiaImageRenderer = memo(SkiaImageRendererView);
