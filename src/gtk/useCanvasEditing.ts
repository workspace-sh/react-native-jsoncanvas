// Selecting, moving, resizing and writing cards with a pointer, a finger or
// the keyboard. What each of them does to the canvas is `src/core`'s, as on
// the other platforms; this is how GTK's gestures come to it, and how a card
// being written in is kept.

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  addCard,
  addTextCard,
  changeCard,
  duplicate,
  endWritten,
  freePlace,
  keepWritten,
  moveBy,
  movesWith,
  nameGroup,
  NEW_CARD_SIZE,
  NEW_TEXT_CARD,
  resizedBy,
  setFrame,
  writingStep,
  type CanvasNode,
  type CanvasState,
  type NewCard,
  type Rect,
  type ResizeHandle,
  type Written,
} from '../core/index.js';
import {
  deskWritingCamera,
  edgeScroll,
  grabAt,
  heldAt,
  isSide,
  revealCamera,
  selectableAt,
  type Grab,
} from '../renderer/editing/hits.js';
import type { useCanvasDocument } from '../renderer/editing/useCanvasDocument.js';
import { MIN_SCALE, type Camera } from './render.js';
import { textCardHeight } from './text.js';

/** What a canvas's editing is doing, for the app's own controls. */
export interface CanvasEditingState {
  /** The selected card, as it is now. */
  selected: CanvasNode | null;
  /** A card's text is being written. */
  writing: boolean;
  canUndo: boolean;
  canRedo: boolean;
}

/** What an app's controls can do to a canvas: on the selected card, or the one named. All do nothing in one that isn't `editable`. */
export interface CanvasEditor {
  /** A new text card where there's room in the middle of what's on screen, or at a point in the view, ready to type in. */
  addTextCard: (at?: { x: number; y: number }) => void;
  /** A new card of any kind where there's room, or from a point in the view, selected; `size` when it's known (a picture's shape). */
  add: (
    card: NewCard,
    size?: { width: number; height: number },
    at?: { x: number; y: number },
  ) => void;
  /** Make a card another kind, in its place and with its lines. A group stays one. */
  change: (nodeId: string, to: Exclude<NewCard, { type: 'group' }>) => void;
  /** Name a group; an empty name takes its label away. */
  name: (nodeId: string, name: string) => void;
  /** Write in a text card. */
  write: (nodeId?: string) => void;
  /** Done writing: the text is kept, and a new card left empty goes. */
  finishWriting: () => void;
  duplicate: (nodeId?: string) => void;
  remove: (nodeId?: string) => void;
  select: (nodeId: string | null) => void;
  /** Move the selected card by so much, in the canvas's units. */
  nudge: (dx: number, dy: number) => void;
  undo: () => void;
  redo: () => void;
}

/** What the app's own text editor is given, to write a card in place. */
export interface CanvasTextEditorProps {
  nodeId: string;
  /** The card's text when the writing began: the editor keeps its own from there. */
  text: string;
  onChangeText: (text: string) => void;
  /** The size of the card's body text on screen, in pixels. */
  fontSize: number;
  /** The space inside the card's edges, in pixels. */
  padding: number;
  /** How high its text is, padding included: the card is that high at least while it's written in. */
  onHeight: (height: number) => void;
}

export type RenderTextEditor = (props: CanvasTextEditorProps) => ReactNode;

/** Typing is handed to the app this long after the last letter, and as it ends. */
const HAND_OUT_MS = 300;

interface Session extends Written {
  /** Where the camera was before, and where it went for this, when it had to go anywhere. */
  back: Camera;
  at: Camera;
  /** How high the editor says its text is, in the canvas's units. */
  shownHeight: number;
  timer: ReturnType<typeof setTimeout> | null;
}

/** What a drag has hold of. */
interface Held {
  grab: Grab;
  card: CanvasNode;
  /** Everything that moves with it. */
  ids: ReadonlySet<string>;
  /** The camera as it was when the drag began. */
  from: Camera;
  /** Where the pointer went down, and how far it has gone, in pixels. */
  down: { x: number; y: number };
  moved: { x: number; y: number };
  /** Where the card is now; null until it's moved at all. */
  to: Rect | null;
}

interface Options {
  editable: boolean;
  doc: ReturnType<typeof useCanvasDocument>;
  camera: { readonly current: Camera | null };
  viewport: () => { width: number; height: number } | null;
  moveCamera: (to: Camera) => void;
  /** The camera is the reader's from here: no fit is made again when the view changes size. */
  cameraMoved: () => void;
  redraw: () => void;
  /** The keyboard goes back to the canvas. */
  focus: () => void;
  onEditingChange?: (state: CanvasEditingState) => void;
  onActivate?: (card: CanvasNode) => void;
}

const onScreen = (card: Rect, c: Camera): Rect => ({
  x: card.x * c.scale + c.tx,
  y: card.y * c.scale + c.ty,
  width: card.width * c.scale,
  height: card.height * c.scale,
});
const toWorld = (x: number, y: number, c: Camera) => ({
  x: (x - c.tx) / c.scale,
  y: (y - c.ty) / c.scale,
});
const fromHits = (c: { tx: number; ty: number; s: number }): Camera => ({
  scale: c.s,
  tx: c.tx,
  ty: c.ty,
});
const same = <T>(a: readonly T[] = [], b: readonly T[] = []): boolean =>
  a.length === b.length && a.every((item, i) => item === b[i]);

/** Everything it changes goes through `doc`. */
export function useCanvasEditing({
  editable,
  doc,
  camera,
  viewport,
  moveCamera,
  cameraMoved,
  redraw,
  focus,
  onEditingChange,
  onActivate,
}: Options) {
  const { document, current, draw, leaving, opened, handOut: give } = doc;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [writing, setWriting] = useState<{
    nodeId: string;
    text: string;
    n: number;
  } | null>(null);
  const session = useRef<Session | null>(null);
  const writings = useRef(0);
  const held = useRef<Held | null>(null);

  const selected = useMemo<CanvasNode | null>(
    () => document?.nodes?.find(n => n.id === selectedId) ?? null,
    [document, selectedId],
  );
  const selectedRef = useRef<string | null>(null);
  selectedRef.current = selected?.id ?? null;

  // ---------- Changes ----------

  /**
   * The cards and lines as the app last has them. A canvas that's as it was
   * is never handed out: written again it could be laid out otherwise, and a
   * card opened and closed would be a change to the file.
   */
  const handed = useRef({
    state: doc.state,
    nodes: document?.nodes,
    edges: document?.edges,
  });
  if (handed.current.state !== doc.state)
    handed.current = {
      state: doc.state,
      nodes: document?.nodes,
      edges: document?.edges,
    };
  const handOut = useCallback((): void => {
    const now = current()?.document;
    if (!now || !editable) return;
    const was = handed.current;
    if (same(was.nodes, now.nodes) && same(was.edges, now.edges)) return;
    handed.current = { ...was, nodes: now.nodes, edges: now.edges };
    give();
  }, [current, editable, give]);

  /** Change the canvas: drawn, and handed to the app. Whether anything changed. */
  const change = useCallback(
    (what: (state: CanvasState) => void): boolean => {
      const state = current();
      if (!state || !editable) return false;
      const before = state.document;
      what(state);
      const after = state.document;
      if (same(before.nodes, after.nodes) && same(before.edges, after.edges))
        return false;
      cameraMoved();
      draw();
      handOut();
      return true;
    },
    [current, editable, draw, handOut, cameraMoved],
  );

  // ---------- Writing ----------

  const stopTimer = (s: Session): void => {
    if (s.timer !== null) clearTimeout(s.timer);
    s.timer = null;
  };

  /** Where the camera shows all of a card from; null when it does already. */
  const revealed = useCallback(
    (card: Rect, from: Camera): Camera | null => {
      const size = viewport();
      if (size === null) return null;
      const to = revealCamera(
        card,
        { tx: from.tx, ty: from.ty, s: from.scale },
        { width: size.width, top: 0, bottom: size.height },
        MIN_SCALE,
      );
      return to && fromHits(to);
    },
    [viewport],
  );

  const beginWriting = useCallback(
    (nodeId: string, isNew: boolean): void => {
      const node = current()?.getNode(nodeId);
      const back = camera.current;
      const size = viewport();
      if (!editable || node?.type !== 'text' || session.current !== null)
        return;
      if (back === null || size === null) return;
      const at = fromHits(
        deskWritingCamera(
          node,
          { tx: back.tx, ty: back.ty, s: back.scale },
          { width: size.width, top: 0, bottom: size.height, left: 0 },
          MIN_SCALE,
        ),
      );
      session.current = {
        nodeId,
        card: node,
        text: node.text,
        base: node.text,
        isNew,
        back,
        at,
        shownHeight: 0,
        timer: null,
      };
      setSelectedId(nodeId);
      writings.current += 1;
      setWriting({ nodeId, text: node.text, n: writings.current });
      if (at.scale !== back.scale || at.tx !== back.tx || at.ty !== back.ty)
        moveCamera(at);
      redraw();
    },
    [current, editable, camera, viewport, moveCamera, redraw],
  );

  const onChangeText = useCallback(
    (text: string): void => {
      const s = session.current;
      if (s === null) return;
      s.text = text;
      stopTimer(s);
      s.timer = setTimeout(() => {
        s.timer = null;
        const state = current();
        if (session.current !== s || !state || !editable) return;
        keepWritten(state, s, textCardHeight);
        // Kept beside what came in from another device, it's another card.
        if (selectedRef.current !== s.nodeId) setSelectedId(s.nodeId);
        cameraMoved();
        draw();
        // A new card is nothing to save until something's in it.
        if (!(s.isNew && s.text.trim() === '')) handOut();
      }, HAND_OUT_MS);
      redraw();
    },
    [current, editable, cameraMoved, draw, handOut, redraw],
  );

  const onHeight = useCallback(
    (height: number): void => {
      const s = session.current;
      const now = camera.current;
      if (s === null || now === null) return;
      // The editor's height is never told as less than it's been given: only more is news.
      s.shownHeight = Math.max(s.shownHeight, height / now.scale);
      redraw();
    },
    [camera, redraw],
  );

  const finishWriting = useCallback((): void => {
    const s = session.current;
    if (s === null) return;
    stopTimer(s);
    session.current = null;
    setWriting(null);
    const state = current();
    if (!state) return;
    const stays = editable ? endWritten(state, s, textCardHeight) : true;
    setSelectedId(stays ? s.nodeId : null);
    draw();
    handOut();
    focus();
    // Zoomed in to be written in, and nowhere else since: back to where it was.
    const now = camera.current;
    if (
      now !== null &&
      s.back.scale !== s.at.scale &&
      now.scale === s.at.scale &&
      now.tx === s.at.tx &&
      now.ty === s.at.ty
    ) {
      const card = state.getNode(s.nodeId);
      moveCamera((card && revealed(card, s.back)) ?? s.back);
    }
  }, [current, editable, draw, handOut, focus, camera, moveCamera, revealed]);

  // Another canvas is about to take this one's place: what's being written belongs to this one.
  leaving.current = () => {
    const s = session.current;
    if (s === null) return false;
    stopTimer(s);
    session.current = null;
    const state = current();
    if (state && editable) endWritten(state, s, textCardHeight);
    return true;
  };
  // What's typed isn't lost with the view: the app is given it as this goes.
  const finishing = useRef(finishWriting);
  finishing.current = finishWriting;
  useEffect(() => () => finishing.current(), []);

  // The canvas can stop being editable, or be another one, with a card selected.
  useEffect(() => {
    held.current = null;
    setSelectedId(null);
    if (session.current === null) setWriting(null);
  }, [opened, editable]);

  // ---------- The app's controls ----------

  const addAt = useCallback(
    (at: { x: number; y: number } | null): void => {
      const state = current();
      const now = camera.current;
      const size = viewport();
      if (!state || !editable || now === null || size === null) return;
      if (session.current !== null) return;
      const frame = at
        ? { ...toWorld(at.x, at.y, now), ...NEW_TEXT_CARD }
        : freePlace(
            state,
            toWorld(size.width / 2, size.height / 2, now),
            NEW_TEXT_CARD,
          );
      if (at) {
        // Its text starts where it was asked for.
        frame.x -= 24;
        frame.y -= NEW_TEXT_CARD.height / 2;
      }
      const id = addTextCard(state, frame, '', writingStep);
      cameraMoved();
      draw();
      beginWriting(id, true);
    },
    [current, editable, camera, viewport, cameraMoved, draw, beginWriting],
  );

  const editor = useMemo<CanvasEditor>(() => {
    const the = (nodeId?: string) => nodeId ?? selectedRef.current;
    return {
      addTextCard: at => {
        finishWriting();
        addAt(at ?? null);
      },
      add: (card, size = NEW_CARD_SIZE[card.type], at) => {
        finishWriting();
        const now = camera.current;
        const view = viewport();
        if (now === null || view === null) return;
        let made: string | null = null;
        change(state => {
          const middle = toWorld(view.width / 2, view.height / 2, now);
          made = addCard(
            state,
            at
              ? { ...toWorld(at.x, at.y, now), ...size }
              : freePlace(state, middle, size),
            card,
          );
        });
        const added = made === null ? undefined : current()?.getNode(made);
        if (!added) return;
        setSelectedId(added.id);
        const to = revealed(added, now);
        if (to) moveCamera(to);
        focus();
      },
      change: (nodeId, to) => {
        finishWriting();
        change(state => changeCard(state, nodeId, to));
      },
      name: (nodeId, name) => {
        change(state => nameGroup(state, nodeId, name));
      },
      write: nodeId => {
        const id = the(nodeId);
        if (id !== null) beginWriting(id, false);
      },
      finishWriting,
      duplicate: nodeId => {
        finishWriting();
        const id = the(nodeId);
        let copy: string | null = null;
        if (id === null) return;
        change(state => {
          copy = duplicate(state, id);
        });
        const card = copy === null ? undefined : current()?.getNode(copy);
        if (!card) return;
        setSelectedId(card.id);
        const to = camera.current && revealed(card, camera.current);
        if (to) moveCamera(to);
      },
      remove: nodeId => {
        const id = the(nodeId);
        if (id === null || session.current !== null) return;
        change(state => state.removeNode(id));
        if (id === selectedRef.current) setSelectedId(null);
      },
      select: nodeId => {
        if (editable) setSelectedId(nodeId);
      },
      nudge: (dx, dy) => {
        const id = selectedRef.current;
        if (id === null || session.current !== null) return;
        // The arrow keys, one after another, are one move to undo.
        change(state => moveBy(state, id, dx, dy, `nudge ${id}`));
      },
      // While a card is written in, undo is its editor's own.
      undo: () => {
        if (session.current === null) change(state => state.undo());
      },
      redo: () => {
        if (session.current === null) change(state => state.redo());
      },
    };
  }, [
    addAt,
    beginWriting,
    finishWriting,
    change,
    current,
    camera,
    editable,
    revealed,
    moveCamera,
    viewport,
    focus,
  ]);

  const history = current()?.history;
  const canUndo = editable && (history?.canUndo ?? false);
  const canRedo = editable && (history?.canRedo ?? false);
  const isWriting = writing !== null;
  const tell = useRef(onEditingChange);
  tell.current = onEditingChange;
  useEffect(() => {
    tell.current?.({ selected, writing: isWriting, canUndo, canRedo });
  }, [selected, isWriting, canUndo, canRedo]);

  // ---------- The pointer ----------

  /** What a press at a point on screen would take hold of: a corner of the selected card, or a card; null on empty canvas. */
  const grabbing = useCallback(
    (x: number, y: number): { grab: Grab; card: CanvasNode } | null => {
      const state = current();
      const now = camera.current;
      if (!state || !editable || now === null) return null;
      const at = toWorld(x, y, now);
      const hit = selectableAt(state, at.x, at.y, now.scale);
      const chosen =
        selectedRef.current !== null
          ? state.getNode(selectedRef.current)
          : undefined;
      if (chosen) {
        // Its corners first, then the card in front there, then its middle (a group by its inside).
        const grab = grabAt(onScreen(chosen, now), x, y);
        if (
          grab !== null &&
          !isSide(grab) &&
          (grab !== 'move' || hit === null || hit.id === chosen.id)
        )
          return { grab, card: chosen };
      }
      return hit && { grab: 'move', card: hit };
    },
    [current, editable, camera],
  );

  /** A press: on a card, it's selected and can be dragged from here. False when the drag is the canvas's own. */
  const onPress = useCallback(
    (x: number, y: number, finger: boolean): boolean => {
      finishWriting();
      if (!editable) return false;
      const what = grabbing(x, y);
      const from = camera.current;
      const state = current();
      // A finger moves what's selected already, and selects as it's lifted: until then it may be scrolling.
      if (finger && what?.card.id !== selectedRef.current) return false;
      selectedRef.current = what?.card.id ?? null;
      setSelectedId(selectedRef.current);
      if (what === null || from === null || !state) return false;
      held.current = {
        ...what,
        ids: new Set(movesWith(state, what.card.id).map(n => n.id)),
        from,
        down: { x, y },
        moved: { x: 0, y: 0 },
        to: null,
      };
      return true;
    },
    [finishWriting, editable, grabbing, camera, current],
  );

  /** The card follows: by how far the pointer went, less what the canvas moved under it. */
  const follow = useCallback((): void => {
    const h = held.current;
    const now = camera.current;
    if (h === null || now === null) return;
    const dx = (h.moved.x - (now.tx - h.from.tx)) / now.scale;
    const dy = (h.moved.y - (now.ty - h.from.ty)) / now.scale;
    h.to =
      h.grab === 'move'
        ? { ...h.card, x: h.card.x + dx, y: h.card.y + dy }
        : resizedBy(h.card, h.grab as ResizeHandle, dx, dy);
    redraw();
  }, [camera, redraw]);

  const onDrag = useCallback(
    (dx: number, dy: number): void => {
      const h = held.current;
      if (h === null) return;
      // A hand that isn't still isn't a drag.
      if (h.to === null && Math.hypot(dx, dy) < 3) return;
      h.moved = { x: dx, y: dy };
      follow();
    },
    [follow],
  );

  const onDrop = useCallback((): void => {
    const h = held.current;
    held.current = null;
    if (h?.to == null) return;
    const to = h.to;
    change(state => {
      if (h.grab === 'move')
        moveBy(state, h.card.id, to.x - h.card.x, to.y - h.card.y);
      else setFrame(state, h.card.id, to);
    });
    redraw();
  }, [change, redraw]);

  /** Held at the edge of the view, the canvas moves along under the card. True while something is dragged. */
  const onFrame = useCallback(
    (ms: number): boolean => {
      const h = held.current;
      const now = camera.current;
      const size = viewport();
      if (h === null || now === null || size === null) return false;
      if (h.to === null) return true;
      const dx = edgeScroll(h.down.x + h.moved.x, 0, size.width, ms);
      const dy = edgeScroll(h.down.y + h.moved.y, 0, size.height, ms);
      if (dx !== 0 || dy !== 0) {
        moveCamera({ scale: now.scale, tx: now.tx + dx, ty: now.ty + dy });
        follow();
      }
      return true;
    },
    [camera, viewport, moveCamera, follow],
  );

  /** A finger lifted where it went down. */
  const onTap = useCallback(
    (x: number, y: number): void => {
      if (editable) setSelectedId(grabbing(x, y)?.card.id ?? null);
    },
    [editable, grabbing],
  );

  /** The card a press at a point is on, whether or not it can be changed. */
  const cardUnder = useCallback(
    (x: number, y: number): CanvasNode | null => {
      const state = current();
      const now = camera.current;
      if (!state || now === null) return null;
      const at = toWorld(x, y, now);
      return heldAt(state, at.x, at.y, now.scale, editable);
    },
    [current, camera, editable],
  );

  /** Opens a card: a text card to be written in, any other as the app does. */
  const open = useCallback(
    (card: CanvasNode): void => {
      if (card.type !== 'text') onActivate?.(card);
      else if (editable) beginWriting(card.id, false);
    },
    [onActivate, editable, beginWriting],
  );

  /** Opens the card there, or makes one. */
  const onDoubleClick = useCallback(
    (x: number, y: number): void => {
      held.current = null;
      const hit = cardUnder(x, y);
      if (hit !== null) open(hit);
      else if (editable) addAt({ x, y });
    },
    [cardUnder, open, editable, addAt],
  );

  /** What a menu asked for at a point is for: the card there, selected, or null for the canvas. */
  const onMenu = useCallback(
    (x: number, y: number): CanvasNode | null => {
      held.current = null;
      finishWriting();
      const hit = cardUnder(x, y);
      if (editable) setSelectedId(hit?.id ?? null);
      redraw();
      return hit;
    },
    [finishWriting, cardUnder, editable, redraw],
  );

  /** The selected card, and where it is in the view, for a menu asked for with the keyboard. */
  const selectedOnScreen = useCallback((): {
    card: CanvasNode;
    at: Rect;
  } | null => {
    const now = camera.current;
    const card =
      selectedRef.current === null
        ? undefined
        : current()?.getNode(selectedRef.current);
    return card && now !== null ? { card, at: onScreen(card, now) } : null;
  }, [camera, current]);

  // ---------- What's drawn ahead of the document ----------

  /** The cards as they're drawn now: one dragged where it's been dragged to, one written in as high as its text. */
  const drawn = useCallback((nodes: readonly CanvasNode[]) => {
    const h = held.current;
    const s = session.current;
    if (h?.to == null && s === null) return nodes;
    return nodes.map(node => {
      if (s !== null && node.id === s.nodeId) {
        const needed = Math.max(
          node.height,
          s.shownHeight,
          s.text === s.base ? 0 : textCardHeight(s.text, node.width),
        );
        return needed === node.height ? node : { ...node, height: needed };
      }
      if (h?.to == null || !h.ids.has(node.id)) return node;
      if (h.grab !== 'move') return { ...node, ...frameOf(h.to) };
      return {
        ...node,
        x: node.x + h.to.x - h.card.x,
        y: node.y + h.to.y - h.card.y,
      };
    });
  }, []);

  return {
    selectedId: editable ? selected?.id ?? null : null,
    /** The card being written in now: it can become another one, kept beside what came in. */
    writtenId: () => session.current?.nodeId ?? null,
    writing,
    onChangeText,
    onHeight,
    editor,
    grabbing,
    drawn,
    onPress,
    onDrag,
    onDrop,
    onFrame,
    onTap,
    onDoubleClick,
    onMenu,
    open,
    selectedOnScreen,
  };
}

const frameOf = ({ x, y, width, height }: Rect): Rect => ({
  x,
  y,
  width,
  height,
});
