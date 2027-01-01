import type {CanvasDocument, CanvasNode} from './types';

/** Files whose content is a picture a canvas draws. */
const IMAGE = /\.(png|jpg|jpeg|gif|svg|webp|bmp|ico)$/i;
const WEB = /^https?:\/\//i;

/** Whether a name or an address is a picture's. */
export function isImageFile(file: string): boolean {
  return IMAGE.test(file);
}

/** The address of the picture a node shows from a website (an image's card, a group's background); null when it shows none, or a file's. */
export function webPictureOf(node: CanvasNode): string | null {
  if (node.type === 'group') return node.background !== undefined && WEB.test(node.background) ? node.background : null;
  return node.type === 'file' && WEB.test(node.file) && isImageFile(node.file) ? node.file : null;
}

/** Every address on the web a canvas shows a picture from, each once, in the document's order. */
export function webPictures(document: CanvasDocument): string[] {
  return [...new Set((document.nodes ?? []).map(webPictureOf).filter((url): url is string => url !== null))];
}

/** The site an address is on, as people know it. */
export function siteOf(url: string): string {
  return url.match(/^https?:\/\/(?:[^/?#@]*@)?([^/?#:]+)/i)?.[1]?.toLowerCase() ?? url;
}
