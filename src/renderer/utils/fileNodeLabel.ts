import {isImageFile, type FileNode, type PicturePath} from '../../core';
import {pictureUri, waitingFor, waitingText, type RemoteImages} from './remoteImages';

export {isImageFile};

/**
 * Whether an image file node shows its file name in the card (`'always'`) or
 * only when revealed (`'onReveal'`: hovering on the Mac, a long-press on a
 * touch screen). A host's choice, through `CanvasView`'s `imageNames`; the
 * image itself already says what the name would.
 */
export type ImageNames = 'onReveal' | 'always';

/**
 * Whether this file node draws its filename **inline** — inside its own
 * bounds, as part of the card.
 *
 * Two consequences, and both callers must agree or the layout desynchronises:
 *
 *   1. Whether the label is drawn at all (`SkiaFileRenderer`, `drawFileLabel`).
 *   2. Whether the image's destination box reserves vertical space for it
 *      (`SkiaImageRenderer`'s `destBox`, `drawFileImage`). Reserving room for
 *      a label that never draws leaves a hole under the image; not reserving
 *      room for one that does makes them collide.
 *
 * Non-image file nodes always answer true: the filename is their only content.
 */
export function hasInlineLabel(node: FileNode, imageNames: ImageNames = 'onReveal'): boolean {
  if (!isImageFile(node.file)) return true;
  return imageNames === 'always';
}

/**
 * What's written in a file node's card, for both renderers: its name, under
 * its image or in the middle of a card with nothing else in it; or, for an
 * image on the web that waits to be loaded, what a tap does and the site it's
 * from. An image that `basePath` says isn't there is a card with nothing else
 * in it. Null when nothing is.
 */
export function cardLabel(node: FileNode, imageNames: ImageNames, remoteImages: RemoteImages | undefined, basePath?: string | PicturePath): {name: string; detail?: string; centred: boolean} | null {
  const url = waitingFor(node, remoteImages);
  if (url !== null) return {...waitingText(url, remoteImages), centred: true};
  const pictured = isImageFile(node.file) && !(typeof basePath === 'function' && pictureUri(node, basePath, remoteImages) === null);
  if (pictured && !hasInlineLabel(node, imageNames)) return null;
  return {name: node.file.split('/').pop() ?? node.file, detail: node.subpath, centred: !pictured};
}
