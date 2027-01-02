import * as Adw from '@gtkx/gi/adw';
import * as Gdk from '@gtkx/gi/gdk';
import * as Gtk from '@gtkx/gi/gtk';
import {
  GtkBox,
  GtkButton,
  GtkDrawingArea,
  GtkEventControllerKey,
  GtkEventControllerMotion,
  GtkEventControllerScroll,
  GtkGestureClick,
  GtkGestureDrag,
  GtkGestureLongPress,
  GtkGestureZoom,
  GtkOverlay,
} from '@gtkx/jsx/gtk';
import { useProperty } from '@gtkx/react';
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type Ref,
} from 'react';
import type { CanvasEdge, CanvasNode } from '../core/index.js';
import { cursorFor } from '../core/hits.js';
import { useCanvasDocument } from '../core/useCanvasDocument.js';
import {
  canvasModel,
  drawCanvas,
  drawGuides,
  drawLining,
  drawMinimap,
  drawSelection,
  fitCamera,
  panBy,
  parseCanvasDocument,
  recenterCamera,
  zoomAt,
  type Camera,
} from './render.js';
import { usePictures } from './pictures.js';
import { BODY_SIZE, PADDING } from './text.js';
import {
  CLICK_REACH,
  useCanvasEditing,
  type CanvasEditingState,
  type CanvasEditor,
  type RenderTextEditor,
} from './useCanvasEditing.js';

/** How far an arrow key moves a card, in the canvas's units, and with Shift. */
const STEP = 1;
const LONG_STEP = 10;
const ARROWS: ReadonlyMap<number, readonly [number, number]> = new Map([
  [Gdk.KEY_Left, [-1, 0]],
  [Gdk.KEY_Right, [1, 0]],
  [Gdk.KEY_Up, [0, -1]],
  [Gdk.KEY_Down, [0, 1]],
]);

/** Whether a press was a finger's. (Reading it with no event trips a GDK assertion, which a synthesised press can.) */
const isFinger = (gesture: Gtk.Gesture): boolean =>
  gesture.getCurrentEvent() !== null &&
  gesture.getCurrentEventDevice()?.getSource() === Gdk.InputSource.TOUCHSCREEN;

/** Where a menu was asked for: on a card, on a line, or on the canvas when both are null. */
export interface CanvasMenuRequest {
  card: CanvasNode | null;
  line: CanvasEdge | null;
  /** The view, and the point in it, for the menu to be shown at. */
  widget: Gtk.Widget;
  x: number;
  y: number;
}

/** The same two schemes as the React Native renderer's `ColorScheme`. */
export type ColorScheme = 'light' | 'dark';

/**
 * The scheme a canvas draws in: the one given, or else libadwaita's own
 * (`Adw.StyleManager`), followed live as the system switches. Anything the app
 * paints itself must be told the scheme; this is the telling, defaulted.
 */
export function useCanvasColorScheme(colorScheme?: ColorScheme): ColorScheme {
  // Read whether or not a scheme is given: a hook can't be conditional.
  const dark = useProperty(Adw.StyleManager.getDefault(), 'dark') === true;
  return colorScheme ?? (dark ? 'dark' : 'light');
}

/**
 * How long the camera must sit still before it is written down.
 *
 * The same 300ms the React Native canvas uses, and for the same reason: a pan
 * is a stream of events and the camera is a persisted value, so writing on
 * every frame would mean a file write per frame for a number nobody reads
 * until the next launch.
 */
const CAMERA_SAVE_DEBOUNCE_MS = 300;

/**
 * How long to wait after the sidebar is toggled before re-applying the camera.
 *
 * The same 350ms the macOS pane waits, and for the same reason: the split view
 * animates, so the pane is still growing when React hears about the toggle.
 * Acting on the state change directly would centre the document against the
 * width it is leaving rather than the one it is arriving at, which lands it
 * off-centre by however much the sidebar was worth.
 *
 * macOS has to debounce a STREAM of intermediate widths, because there the
 * sidebar overlays the canvas and the centring maths needs the number. Here
 * the split view genuinely resizes the drawing area, so nothing has to be
 * plumbed through — the width is read back off the widget when the timer
 * fires, and all the delay has to do is outlast the animation.
 */
const SIDEBAR_SETTLE_MS = 350;

/**
 * How long the drawing area must stop changing size before the camera is
 * re-applied to it.
 *
 * A resize is a STREAM — a compositor placing the window at launch, a tiling
 * rule, someone dragging an edge, the split view animating — and re-fitting on
 * each event would fit to every intermediate width on the way to the one that
 * matters. Debouncing means the last size wins, which is the only one anybody
 * sees.
 *
 * Shorter than `SIDEBAR_SETTLE_MS` because it is a different kind of wait. That
 * one has to OUTLAST an animation it cannot observe, so it is a guess with
 * margin in it; this one only has to outlast the gap between two resize events,
 * which is a frame. 150ms is far more than a frame and still quick enough that
 * the corrected fit lands while the window is still settling rather than
 * visibly jumping afterwards.
 */
const RESIZE_SETTLE_MS = 150;

/**
 * The last thing the user did to the camera, and what a resize should repeat.
 *
 * `manual` — a pan, a zoom or a restored camera — means leave it alone. That
 * is the important one: someone who has put the view where they want it is not
 * asking for it to be re-centred every time the sidebar comes and goes.
 */
type CameraAction = 'fit' | 'recenter' | 'manual';

/**
 * A JSON Canvas document on a `GtkDrawingArea`, with pan and zoom.
 *
 * The camera lives in a ref and the widget is told to redraw, rather than
 * living in state. A pan is a stream of motion events, and routing each one
 * through React would reconcile the tree per frame to change two numbers that
 * only Cairo reads. This is the same reasoning the macOS canvas applies when
 * it keeps `isPinching` in a shared value and refuses to `runOnJS` — the
 * mechanism differs, the reason does not.
 *
 * Gestures, following the platform rather than the RN app:
 * - scroll pans, and ctrl+scroll zooms about the pointer, which is what every
 *   GTK canvas application does;
 * - drag pans, for a mouse without a scroll wheel and for touch;
 * - pinch zooms about the gesture's own centre.
 *
 * In an `editable` one a press on a card selects it and a drag from there
 * moves it, its corners resize it, and a double-click writes in it, or makes
 * a new one on empty canvas. A finger selects with a tap and moves what's
 * selected, so a drag still goes round the canvas.
 */
export function CanvasView({
  source,
  label,
  initialCamera,
  onCameraChange,
  sidebarShown = false,
  colorScheme,
  minimap = false,
  documentId,
  editable = false,
  onChange,
  onEditingChange,
  renderTextEditor,
  onMenu,
  onActivate,
  picturePath,
  ref,
}: {
  source: string;
  /**
   * Which canvas this is: with the same one, another `source` is that canvas
   * changed (here, or on another device), and the view and what can be undone
   * stay. Left out, every other `source` is another canvas.
   */
  documentId?: string;
  /** Cards can be selected and changed. Off, nothing here is, and `onChange` is never called. */
  editable?: boolean;
  /** The canvas as text, after each change: to save, and to give back as `source`. Only the changed cards' lines differ. */
  onChange?: (source: string) => void;
  /** What's selected and being done, for the app's own controls. */
  onEditingChange?: (state: CanvasEditingState) => void;
  /** The app's own editor for a card's text, put where the card is. Without one, text can't be written. */
  renderTextEditor?: RenderTextEditor;
  /** A menu was asked for: with the right button, a finger held down, or the keyboard. The card there is selected. */
  onMenu?: (request: CanvasMenuRequest) => void;
  /**
   * A card other than text was double-clicked, or Enter pressed on it: a file
   * or a link to open, a group to name. Where the canvas is only viewed, any
   * card, a text card too, by one click or Enter.
   */
  onActivate?: (card: CanvasNode) => void;
  /**
   * Where the picture of a file card is on this device; null for one that isn't
   * to be shown, undefined while that isn't known yet. Left out, none is. Give
   * a new function when an answer changes, and the canvas is drawn again.
   */
  picturePath?: (file: string) => string | null | undefined;
  ref?: Ref<CanvasEditor>;
  label?: string;
  /** Where this document was last left. Applied once, at the first draw. */
  initialCamera?: Camera;
  onCameraChange?: (camera: Camera) => void;
  /** Whether the shell's sidebar is out. A change re-applies the last action. */
  sidebarShown?: boolean;
  /**
   * Light or dark, as the React Native `CanvasView` takes it. Left out, the
   * canvas follows libadwaita's own scheme (`Adw.StyleManager`), live, so a
   * libadwaita app gets a canvas that matches its window with no wiring.
   */
  colorScheme?: ColorScheme;
  /** The minimap in the bottom-left corner: every card, and a frame round what's on screen. */
  minimap?: boolean;
}) {
  const scheme = useCanvasColorScheme(colorScheme);
  const doc = useCanvasDocument(source, documentId, onChange);
  // Not a canvas: thrown, for the app to say so where it would be drawn.
  const model = useMemo(
    () =>
      doc.document ? canvasModel(doc.document) : parseCanvasDocument(source),
    [doc.document, source],
  );

  const overlayRef = useRef<Gtk.Overlay | null>(null);
  /** What holds the editor of the card being written in. */
  const editorRef = useRef<Gtk.Box | null>(null);
  const areaRef = useRef<Gtk.DrawingArea | null>(null);
  /** `null` until the first draw, which is when the viewport size is known. */
  const camera = useRef<Camera | null>(null);
  /** Camera as it was when the current gesture began. */
  const gestureOrigin = useRef<Camera | null>(null);
  /** Whether the press now held, or the last one, went further than a click's. */
  const dragged = useRef(false);
  const pointer = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  /**
   * The restored camera, consumed by the first draw.
   *
   * Held rather than read from the prop each time, because the prop is still
   * the camera as it was at LAUNCH: an external edit re-parses the document
   * and clears `camera`, and re-applying the saved value there would undo
   * every pan since. The first draw is the only draw that has nothing to
   * undo.
   */
  const restored = useRef<Camera | null>(initialCamera ?? null);
  /** Whether the camera has moved since it was last written down. */
  const moved = useRef(false);
  /**
   * A restored camera counts as `manual`.
   *
   * It is where the user left this document, so it is their choice as much
   * as a pan is — re-centring over it when the sidebar moves would throw
   * away the thing the persistence exists to keep. A document with no saved
   * camera opened by being fitted, so `fit` is what a resize repeats.
   */
  const lastAction = useRef<CameraAction>(
    initialCamera === undefined ? 'fit' : 'manual',
  );
  /**
   * The viewport the current camera was computed against.
   *
   * This is what makes a resize answerable: `fit` and `recenter` are
   * functions of the nodes AND the viewport, so a camera is only still
   * correct while the viewport it was derived from is still the one on
   * screen. Null until the first draw, which is the first moment anything
   * knows how big the widget is.
   */
  const lastSize = useRef<{ width: number; height: number } | null>(null);
  /** Previous `sidebarShown`, so the effect below fires on a change only. */
  const wasSidebarShown = useRef(sidebarShown);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resizeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Read through a ref by the unmount flush, which runs once and would
  // otherwise be holding the first render's callback.
  const onCameraChangeRef = useRef(onCameraChange);
  useEffect(() => {
    onCameraChangeRef.current = onCameraChange;
  });

  const redraw = useCallback((): void => {
    areaRef.current?.queueDraw();
    // The editor goes where its card does.
    if (editorRef.current !== null) overlayRef.current?.queueAllocate();
  }, []);

  /** Write the camera down now, cancelling anything scheduled. */
  const saveNow = useCallback((): void => {
    if (saveTimer.current !== null) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    const current = camera.current;
    if (!moved.current || current === null) return;
    moved.current = false;
    onCameraChangeRef.current?.(current);
  }, []);

  // Taken on the way out, including on unmount.
  //
  // Switching documents is the common case and it happens well inside the
  // debounce: leaving the timer to expire would either lose the last part of
  // a pan or — since this component is keyed per document — write it against
  // whichever document arrived next. Flushing here settles both.
  useEffect(() => saveNow, [saveNow]);

  // A new document gets a fresh fit rather than inheriting the last one's
  // camera, which would open it off-screen.
  const { opened } = doc;
  useEffect(() => {
    camera.current = null;
    redraw();
  }, [opened, redraw]);
  useEffect(redraw, [model, redraw]);

  /** How far in the canvas is while a card is written in: its text is that size. */
  const [writingScale, setWritingScale] = useState(1);

  const pictureOf = usePictures(picturePath, redraw);
  const drawFunc = useCallback(
    (
      _area: Gtk.DrawingArea,
      cr: Parameters<Gtk.DrawingAreaDrawFunc>[1],
      width: number,
      height: number,
    ) => {
      if (camera.current === null) {
        camera.current =
          restored.current ?? fitCamera(model.nodes, width, height);
        restored.current = null;
        // The size this camera belongs to. Recorded here rather than
        // only in `fit`, because the first fit happens HERE — GTK hands
        // the draw its allocation, and until this runs nothing else in
        // the component knows the widget's size at all.
        lastSize.current = { width, height };
      }
      const now = camera.current;
      const { drawn, selectedId, lineId, lining, guides, writtenId } =
        editing.current!;
      const nodes = drawn(model.nodes);
      const shown =
        nodes === model.nodes
          ? model
          : { ...model, nodes, byId: new Map(nodes.map(n => [n.id, n])) };
      const written = writtenId();
      const { red, green, blue } =
        Adw.StyleManager.getDefault().getAccentColorRgba();
      const accent = [red, green, blue] as const;
      drawCanvas(
        cr,
        shown,
        width,
        height,
        now,
        scheme,
        written,
        pictureOf,
        lineId,
        accent,
      );
      const line = lining();
      if (line !== null) drawLining(cr, line, now, accent);
      drawGuides(cr, guides(), now, accent);
      const card = shown.byId.get(written ?? selectedId ?? '');
      if (card)
        drawSelection(cr, card, now, accent, written === null && line === null);
      if (minimap) drawMinimap(cr, shown, width, height, now, scheme);
    },
    [model, scheme, minimap, pictureOf],
  );

  const apply = useCallback(
    (next: Camera, action: CameraAction = 'manual'): void => {
      camera.current = next;
      lastAction.current = action;
      moved.current = true;
      setWritingScale(next.scale);
      if (saveTimer.current !== null) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => {
        saveTimer.current = null;
        saveNow();
      }, CAMERA_SAVE_DEBOUNCE_MS);
      redraw();
    },
    [redraw, saveNow],
  );

  /**
   * The drawing area's allocation, or `null` before it has one.
   *
   * `fitCamera` and `recenterCamera` both need the viewport, and until now
   * the only place that knew it was the draw callback, which is handed it by
   * GTK. A button press is not inside a draw, so it asks the widget — GTK4's
   * `getWidth`/`getHeight` are the allocated size, and are zero until the
   * widget has been through a size allocation.
   */
  const viewport = useCallback((): { width: number; height: number } | null => {
    const area = areaRef.current;
    if (area === null) return null;
    const width = area.getWidth();
    const height = area.getHeight();
    if (width <= 0 || height <= 0) return null;
    return { width, height };
  }, []);

  const cameraMoved = useCallback((): void => {
    lastAction.current = 'manual';
  }, []);
  const focus = useCallback((): void => {
    areaRef.current?.grabFocus();
  }, []);
  const eachFrame = useCallback(
    (more: () => boolean): void => {
      areaRef.current?.addTickCallback(() => {
        const again = more();
        redraw();
        return again;
      });
    },
    [redraw],
  );

  const edits = useCanvasEditing({
    editable,
    doc,
    camera,
    viewport,
    moveCamera: apply,
    cameraMoved,
    redraw,
    eachFrame,
    focus,
    ...(onEditingChange ? { onEditingChange } : {}),
    ...(onActivate ? { onActivate } : {}),
  });
  const editing = useRef<typeof edits>(null);
  editing.current = edits;
  useImperativeHandle(ref, () => edits.editor, [edits.editor]);
  useEffect(redraw, [edits.selectedId, edits.lineId, edits.writing, redraw]);

  /** Looked at on each frame while a card is dragged, and only then. */
  const watchEdges = useCallback((): void => {
    let last = Date.now();
    areaRef.current?.addTickCallback(() => {
      const now = Date.now();
      const ms = Math.min(50, now - last);
      last = now;
      return editing.current!.onFrame(ms);
    });
  }, []);

  const onKeyPressed = (keyval: number, state: number): boolean => {
    const { editor, selectedId, lineId } = edits;
    // eslint-disable-next-line no-bitwise -- a GDK modifier mask is a bit field
    const has = (mask: number) => (state & mask) !== 0;
    if (
      keyval === Gdk.KEY_Menu ||
      (keyval === Gdk.KEY_F10 && has(Gdk.ModifierType.SHIFT_MASK))
    ) {
      const size = viewport();
      const area = areaRef.current;
      if (!onMenu || size === null || area === null) return false;
      const on = edits.selectedOnScreen();
      // In the card's top corner, as far as it's in view; the middle of the canvas with none.
      const x = on
        ? Math.min(size.width, Math.max(0, on.at.x + 12))
        : size.width / 2;
      const y = on
        ? Math.min(size.height, Math.max(0, on.at.y + 12))
        : size.height / 2;
      const line = lineId === null ? undefined : doc.state?.getEdge(lineId);
      onMenu({
        card: on?.card ?? null,
        line: line ?? null,
        widget: area,
        x,
        y,
      });
      return true;
    }
    if (!editable || (selectedId === null && lineId === null)) return false;
    if (has(Gdk.ModifierType.ALT_MASK)) return false;
    if (has(Gdk.ModifierType.CONTROL_MASK)) {
      if (keyval !== Gdk.KEY_d) return false;
      editor.duplicate();
      return true;
    }
    const arrow = ARROWS.get(keyval);
    if (arrow) {
      const by = has(Gdk.ModifierType.SHIFT_MASK) ? LONG_STEP : STEP;
      editor.nudge(arrow[0] * by, arrow[1] * by);
      return true;
    }
    switch (keyval) {
      case Gdk.KEY_Delete:
      case Gdk.KEY_KP_Delete:
      case Gdk.KEY_BackSpace:
        editor.remove();
        return true;
      case Gdk.KEY_Return:
      case Gdk.KEY_KP_Enter: {
        const on = edits.selectedOnScreen();
        if (on) edits.open(on.card);
        return true;
      }
      case Gdk.KEY_Escape:
        editor.select(null);
        return true;
      default:
        return false;
    }
  };

  const askMenu = (x: number, y: number): void => {
    const area = areaRef.current;
    if (!onMenu || area === null) return;
    gestureOrigin.current = null;
    area.grabFocus();
    onMenu({ ...edits.onMenu(x, y), widget: area, x, y });
  };

  /** The editor is where its card is drawn. */
  const placeEditor = useCallback(
    (widget: Gtk.Widget, place: Gdk.Rectangle): boolean => {
      const now = camera.current;
      if (widget !== editorRef.current || now === null) return false;
      const { drawn, writtenId } = editing.current!;
      const id = writtenId();
      const card = drawn(model.nodes).find(n => n.id === id);
      if (!card) return false;
      place.x = Math.round(card.x * now.scale + now.tx);
      place.y = Math.round(card.y * now.scale + now.ty);
      place.width = Math.round(card.width * now.scale);
      place.height = Math.round(card.height * now.scale);
      return true;
    },
    [model],
  );

  const fit = useCallback((): void => {
    const size = viewport();
    if (size === null) return;
    lastSize.current = size;
    apply(fitCamera(model.nodes, size.width, size.height), 'fit');
  }, [apply, model, viewport]);

  const recenter = useCallback((): void => {
    const size = viewport();
    const current = camera.current;
    // Before the first draw there is no scale to keep, and fitting is what
    // is about to happen anyway.
    if (size === null || current === null) return;
    lastSize.current = size;
    apply(
      recenterCamera(model.nodes, size.width, size.height, current.scale),
      'recenter',
    );
  }, [apply, model, viewport]);

  /**
   * Do again whatever the user last asked for, against the viewport as it is
   * now.
   *
   * `manual` is the important case and it does nothing: someone who has
   * panned or zoomed to where they want to be is not asking for that to be
   * undone because the window changed shape. `fit` and `recenter` are the two
   * that were derived from a viewport, so they are the two a new viewport
   * invalidates.
   *
   * Read at the moment of replay rather than captured when the replay was
   * scheduled — the settle time is time in which the user may have panned,
   * and having done so they have said where they want the camera.
   */
  const replay = useCallback((): void => {
    if (lastAction.current === 'fit') fit();
    else if (lastAction.current === 'recenter') recenter();
  }, [fit, recenter]);

  /**
   * The drawing area changed size, so the camera derived from the old one is
   * wrong (#351).
   *
   * This is what fixes the fit everybody saw and nobody could name: the
   * window opens at its remembered size, the first draw fits the document to
   * THAT, and the compositor then resizes the window to whatever it has
   * decided the window should be. Without this the board spends the rest of
   * the session off-centre and a little too small, because the only fit that
   * ever ran was fitted to a window that existed for one frame.
   *
   * Compared against `lastSize` rather than replayed on every resize, and the
   * comparison is what keeps "opening a document" from counting as "moving
   * the camera": `GtkDrawingArea::resize` also fires once when the widget is
   * realized, at the size the first draw is about to use, and re-fitting to
   * the size you already fitted to is a write and a repaint for nothing.
   *
   * Null `lastSize` means nothing has been drawn yet. There is no camera to
   * correct, and the first draw will fit to the size that is current then.
   */
  const onResized = useCallback((): void => {
    if (resizeTimer.current !== null) clearTimeout(resizeTimer.current);
    resizeTimer.current = setTimeout(() => {
      resizeTimer.current = null;
      const size = viewport();
      const previous = lastSize.current;
      if (size === null || previous === null) return;
      if (size.width === previous.width && size.height === previous.height)
        return;
      replay();
    }, RESIZE_SETTLE_MS);
  }, [replay, viewport]);

  // Nothing outlives the view.
  //
  // Hygiene rather than a fix, and worth saying so: React nulls `areaRef` on
  // unmount, so a timer that did survive would find no widget, get `null`
  // from `viewport()` and return — which is why no test can tell this cleanup
  // from its absence. It is here because a component that leaves timers
  // running after it is gone is a component whose next change has a real bug
  // in it, not because it is stopping one today.
  useEffect(
    () => () => {
      if (resizeTimer.current !== null) clearTimeout(resizeTimer.current);
    },
    [],
  );

  // The sidebar coming and going, replayed the same way.
  //
  // Kept alongside the resize trigger rather than folded into it. Side by
  // side — which is how the shell configures `AdwOverlaySplitView` today —
  // the toggle really does resize the drawing area, so the resize path would
  // cover it; set `collapsed`, which is what a narrow window is supposed to
  // do, and the sidebar becomes an OVERLAY above the content, the canvas
  // keeps its allocation and no resize is emitted at all. The prop is the
  // shell saying what it did; the allocation is GTK saying what happened, and
  // they are not the same claim.
  //
  // Guarded on the value rather than run on every render of this effect,
  // because `fit` and `recenter` change identity whenever the document is
  // re-parsed, and an external edit is not a sidebar toggle.
  useEffect(() => {
    if (wasSidebarShown.current === sidebarShown) return;
    wasSidebarShown.current = sidebarShown;
    const timer = setTimeout(replay, SIDEBAR_SETTLE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [sidebarShown, replay]);

  return (
    <GtkOverlay
      ref={overlayRef}
      hexpand
      vexpand
      overflow={Gtk.Overflow.HIDDEN}
      onGetChildPosition={placeEditor}
      // Bottom trailing corner, the same corner the macOS floating panel
      // takes, and in the same order: recentre then fit. Two buttons over
      // a drawing area rather than in the header bar, because they act on
      // the view rather than on the document — and because the header bar
      // belongs to the pane, which shows markdown just as often.
      overlays={
        <>
          {edits.writing !== null && renderTextEditor && (
            <GtkBox
              key={`editor-${edits.writing.n}`}
              ref={editorRef}
              overflow={Gtk.Overflow.HIDDEN}
              controllers={
                <GtkEventControllerKey
                  propagationPhase={Gtk.PropagationPhase.CAPTURE}
                  onKeyPressed={keyval => {
                    if (keyval !== Gdk.KEY_Escape) return false;
                    edits.editor.finishWriting();
                    return true;
                  }}
                />
              }
            >
              {renderTextEditor({
                nodeId: edits.writing.nodeId,
                text: edits.writing.text,
                onChangeText: edits.onChangeText,
                fontSize: BODY_SIZE * writingScale,
                padding: Math.round(PADDING * writingScale),
                onHeight: edits.onHeight,
              })}
            </GtkBox>
          )}
          <GtkBox
            key="camera"
            orientation={Gtk.Orientation.HORIZONTAL}
            spacing={6}
            halign={Gtk.Align.END}
            valign={Gtk.Align.END}
            marginEnd={12}
            marginBottom={12}
          >
            <GtkButton
              iconName="find-location-symbolic"
              cssClasses={['flat', 'circular']}
              tooltipText="Recenter canvas"
              onClicked={recenter}
            />
            <GtkButton
              iconName="zoom-fit-best-symbolic"
              cssClasses={['flat', 'circular']}
              tooltipText="Fit all content to viewport"
              onClicked={fit}
            />
          </GtkBox>
        </>
      }
    >
      <GtkDrawingArea
        ref={areaRef}
        drawFunc={drawFunc}
        onResize={onResized}
        hexpand
        vexpand
        focusable
        // A drawing area is opaque to assistive technology: it is one
        // rectangle of pixels with no children to announce. Naming it, and
        // saying how big the document is, is the least it can offer.
        accessibleLabel={label ?? 'Canvas'}
        accessibleDescription={`${model.nodes.length} nodes, ${
          model.edges.length
        } edges. Scroll to pan, ctrl and scroll to zoom.${
          editable ? ' Double-click to add a card, or to write in one.' : ''
        }`}
        controllers={
          <>
            <GtkEventControllerMotion
              onMotion={(x, y) => {
                pointer.current = { x, y };
                if (!editable) return;
                const grab = edits.grabbing(x, y)?.grab ?? null;
                const cursor = cursorFor(grab);
                areaRef.current?.setCursorFromName(
                  cursor === 'auto' ? 'default' : cursor,
                );
              }}
            />
            <GtkEventControllerKey
              onKeyPressed={(keyval, _keycode, state) =>
                onKeyPressed(keyval, state)
              }
            />
            <GtkGestureClick
              onReleased={(presses, x, y, self) => {
                // The end of a drag round the canvas is no click.
                if (dragged.current) return;
                if (presses === 2) edits.onDoubleClick(x, y);
                else if (presses === 1) edits.onClick(x, y, isFinger(self));
              }}
            />
            <GtkGestureClick
              button={Gdk.BUTTON_SECONDARY}
              onPressed={(_presses, x, y) => askMenu(x, y)}
            />
            <GtkGestureLongPress
              touchOnly
              onPressed={(x, y) => askMenu(x, y)}
            />
            <GtkEventControllerScroll
              flags={Gtk.EventControllerScrollFlags.BOTH_AXES}
              onScroll={(dx, dy, self) => {
                const current = camera.current;
                if (current === null) return false;
                // Guarded: reading modifier state with no current
                // event trips a GDK assertion, which a synthesised
                // scroll (a test, or an assistive tool) can produce.
                const ctrl =
                  self.getCurrentEvent() !== null &&
                  // eslint-disable-next-line no-bitwise -- a GDK modifier mask is a bit field
                  (self.getCurrentEventState() &
                    Gdk.ModifierType.CONTROL_MASK) !==
                    0;
                if (ctrl) {
                  // Zoom about the pointer, so the thing under the
                  // cursor stays under the cursor.
                  apply(
                    zoomAt(
                      current,
                      Math.pow(0.9, dy),
                      pointer.current.x,
                      pointer.current.y,
                    ),
                  );
                } else {
                  // Wheel notches are ±1; a scroll of one notch
                  // should move a useful distance, not one pixel.
                  apply(panBy(current, -dx * 60, -dy * 60));
                }
                return true;
              }}
            />
            <GtkGestureDrag
              onDragBegin={(x, y, self) => {
                dragged.current = false;
                areaRef.current?.grabFocus();
                if (edits.onPress(x, y, isFinger(self))) {
                  watchEdges();
                  return;
                }
                gestureOrigin.current = camera.current;
              }}
              onDragUpdate={(offsetX, offsetY) => {
                if (Math.hypot(offsetX, offsetY) >= CLICK_REACH)
                  dragged.current = true;
                edits.onDrag(offsetX, offsetY);
                const origin = gestureOrigin.current;
                if (origin === null) return;
                // Offsets are from the gesture's start, so they are
                // applied to the camera as it was then — accumulating
                // per-event deltas would drift.
                apply(panBy(origin, offsetX, offsetY));
              }}
              onDragEnd={() => {
                edits.onDrop();
                gestureOrigin.current = null;
              }}
            />
            <GtkGestureZoom
              onScaleChanged={(scale, self) => {
                const origin = gestureOrigin.current ?? camera.current;
                if (origin === null) return;
                gestureOrigin.current ??= origin;

                // A gesture GTK has not recognized has no points
                // to average, and asking for their centre makes
                // it dereference a sequence event that is not
                // there — three `GDK_IS_EVENT` criticals per
                // call, which `@gtkx/runtime` raises as JS errors
                // from a log-writer callback where no `try` can
                // catch them. `getBoundingBoxCenter` handles the
                // empty case correctly and returns false; the
                // noise is on the way in, so the only cure is not
                // to ask.
                //
                // A real pinch is always recognized by the time
                // it scales, so this changes nothing a person
                // does. It is the same shape as the
                // `getCurrentEvent() !== null` guard on the
                // scroll controller above, and for the same
                // reason: a synthesised gesture reaches these
                // handlers without the event GTK assumes.
                if (!self.isRecognized()) return;

                const [ok, cx, cy] = self.getBoundingBoxCenter();
                apply(
                  zoomAt(
                    origin,
                    scale,
                    ok ? cx : pointer.current.x,
                    ok ? cy : pointer.current.y,
                  ),
                );
              }}
            />
          </>
        }
      />
    </GtkOverlay>
  );
}
