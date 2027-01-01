import {siteOf, webPictureOf, type CanvasNode, type PicturePath} from '../../core';
import {resolveFileUri} from './resolveFileUri';

/**
 * Pictures on the web: whether the reader has agreed to load from a site, and
 * how to ask them. Fetching tells that site who looked, and when, so nothing
 * is fetched without it.
 */
export interface RemoteImages {
  /** A new function when an answer changes: the canvas is drawn again then. */
  mayLoad: (url: string) => boolean;
  /**
   * Asked from a tap on the picture's card: `at` is where that is in the view,
   * `all` every picture on the web in the canvas. `null` is "not now".
   */
  ask?: (url: string, at: {x: number; y: number; width: number; height: number}, all: string[]) => Promise<boolean | null>;
}

/** The address a node's picture waits to be loaded from: on the web, and not agreed to. */
export function waitingFor(node: CanvasNode, remoteImages: RemoteImages | undefined): string | null {
  const url = webPictureOf(node);
  return url !== null && !remoteImages?.mayLoad(url) ? url : null;
}

/**
 * Where a node's picture is loaded from, or null when it has none, it can't be
 * found, or it waits; undefined while it's being looked for. `basePath` is the
 * canvas's folder, or what says where each picture is. Every picture drawn,
 * live or recorded, comes through here.
 */
export function pictureUri(node: CanvasNode, basePath: string | PicturePath | undefined, remoteImages: RemoteImages | undefined): string | null | undefined {
  const file = node.type === 'group' ? node.background : node.type === 'file' ? node.file : undefined;
  if (!file || waitingFor(node, remoteImages) !== null) return null;
  if (typeof basePath !== 'function') return resolveFileUri(file, basePath);
  const path = webPictureOf(node) ?? basePath(file);
  return path == null ? path : resolveFileUri(path);
}

/** What a card whose picture waits says in its place. */
export function waitingText(url: string, remoteImages: RemoteImages | undefined): {name: string; detail: string} {
  return {name: remoteImages?.ask ? 'Load Image' : 'Image Not Loaded', detail: siteOf(url)};
}
