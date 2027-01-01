// The pictures file cards show, loaded as the canvas comes to draw them and
// kept as Cairo takes them, so a frame only copies pixels.

import * as cairo from '@gtkx/cairo';
import * as Gdk from '@gtkx/gi/gdk';
import * as GdkPixbuf from '@gtkx/gi/gdkpixbuf';
import * as Gio from '@gtkx/gi/gio';
import { useEffect, useRef } from 'react';
import { isImageFile } from '../core/index.js';
import type { CanvasNode } from '../core/index.js';

export interface Picture {
  surface: cairo.ImageSurface;
  width: number;
  height: number;
}

/** Which picture a card shows, when it's here to be drawn. */
export type PictureOf = (node: CanvasNode) => Picture | null;

/** The longest side a picture is kept at, in pixels: a phone's photo is four times that. */
const LONGEST = 1200;
/** How many are kept: the ones drawn last. */
const KEPT = 40;

async function load(path: string): Promise<Picture> {
  const [, width, height] = await GdkPixbuf.Pixbuf.getFileInfoAsync(path);
  const size = Math.min(LONGEST, Math.max(width, height) || LONGEST);
  const stream = await Gio.File.newForPath(path).readAsync(0);
  const read = await GdkPixbuf.Pixbuf.newFromStreamAtScaleAsync(
    stream,
    size,
    size,
    true,
  );
  // As the camera was held.
  const pixbuf = read?.applyEmbeddedOrientation() ?? read;
  if (!pixbuf) throw new Error(`no picture in ${path}`);
  const surface = new cairo.ImageSurface(
    cairo.Format.ARGB32,
    pixbuf.getWidth(),
    pixbuf.getHeight(),
  );
  const ctx = new cairo.Context(surface);
  Gdk.cairoSetSourcePixbuf(ctx, pixbuf, 0, 0);
  ctx.paint();
  surface.flush();
  return { surface, width: pixbuf.getWidth(), height: pixbuf.getHeight() };
}

/**
 * `pathOf` says where a card's file is on this device; null for one that isn't
 * to be shown, undefined while that isn't known yet. Another function says
 * that an answer changed: the canvas is drawn again.
 */
export function usePictures(
  pathOf: ((file: string) => string | null | undefined) | undefined,
  redraw: () => void,
): PictureOf {
  const where = useRef(pathOf);
  where.current = pathOf;
  useEffect(redraw, [pathOf, redraw]);
  const gone = useRef(false);
  /** Files that weren't there, or weren't whole, by path: looked at again as they change. */
  const awaited = useRef(new Map<string, Gio.FileMonitor>());
  useEffect(() => {
    gone.current = false;
    const monitors = awaited.current;
    return () => {
      gone.current = true;
      for (const monitor of monitors.values()) monitor.cancel();
      monitors.clear();
    };
  }, []);
  const pictures = useRef(new Map<string, Picture | null>());
  const pictureOf = useRef<PictureOf>(node => {
    if (node.type !== 'file' || !isImageFile(node.file)) return null;
    const path = where.current?.(node.file) ?? null;
    if (path === null) return null;
    const all = pictures.current;
    const had = all.get(path);
    if (had !== undefined) {
      // Drawn last is kept longest.
      all.delete(path);
      all.set(path, had);
      return had;
    }
    all.set(path, null);
    void load(path)
      .then(picture => {
        if (gone.current) return;
        all.set(path, picture);
        for (const old of all.keys()) {
          if (all.size <= KEPT) break;
          all.delete(old);
        }
        redraw();
      })
      // Until it can be read the card says its file's name: a picture can come after the canvas that shows it.
      .catch(() => {
        if (gone.current || awaited.current.has(path)) return;
        const monitor = Gio.File.newForPath(path).monitorFile(
          Gio.FileMonitorFlags.NONE,
          null,
        );
        awaited.current.set(path, monitor);
        monitor.on('changed', (_file, _other, event) => {
          if (
            event !== Gio.FileMonitorEvent.CHANGES_DONE_HINT &&
            event !== Gio.FileMonitorEvent.CREATED
          )
            return;
          all.delete(path);
          redraw();
        });
      });
    return null;
  });
  return pictureOf.current;
}
