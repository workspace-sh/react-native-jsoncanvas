// Selecting, moving, resizing and writing cards with a pointer, a finger or
// the keyboard. What each of them does to the canvas is `src/core`'s, as on
// the other platforms; this is how GTK's gestures come to it, and how a card
// being written in is kept.

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  addCard,
  addTextCard,
  asksForCard,
  bringToFront,
  changeCard,
  changeLine,
  colorCard,
  connect,
  connectToNew,
  duplicate,
  endWritten,
  followWords,
  freePlace,
  keepWritten,
  inLine,
  lineAt,
  moveBy,
  movesWith,
  nameGroup,
  NEW_CARD_SIZE,
  NEW_TEXT_CARD,
  ON_THE_WAY_MS,
  onTheWay,
  newCardAt,
  newCardBeside,
  resizedBy,
  sendToBack,
  setFrame,
  writingStep,
  type Arrows,
  type CanvasColor,
  type CanvasEdge,
  type CanvasNode,
  type CanvasState,
  type EdgeSide,
  type Guide,
  type NewCard,
  type Rect,
  type ResizeHandle,
  type Written,
} from '../core/index.js';
import {
  deskWritingCamera,
  edgeScroll,
  followingCamera,
  grabAt,
  heldAt,
  isSide,
  LINE_REACH,
  revealCamera,
  selectableAt,
  type Grab,
} from '../core/hits.js';
import type { useCanvasDocument } from '../core/useCanvasDocument.js';
import { MIN_SCALE, type Camera } from './render.js';
import { textCardHeight } from './text.js';

/** What a canvas's editing is doing, for the app's own controls. */
export interface CanvasEditingState {
  /** The selected card, as it is now. */
  selected: CanvasNode | null;
  /** The selected line, as it is now: a card or a line is selected, not both. */
  line: CanvasEdge | null;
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
  /** Change the selected line, or the one named: its arrows, its label. */
  changeLine: (
    to: { arrows?: Arrows; label?: string },
    edgeId?: string,
  ) => void;
  /** Colour the selected card or line, or the one named; null for none. */
  color: (color: CanvasColor | null, id?: string) => void;
  /** Put the selected card, or the one named, over or under every other. */
  bringToFront: (nodeId?: string) => void;
  sendToBack: (nodeId?: string) => void;
  duplicate: (nodeId?: string) => void;
  /** Take away the selected card or line, or the one named. */
  remove: (id?: string) => void;
  select: (nodeId: string | null) => void;
  /** Move the selected card by so much, in the canvas's units. */
  nudge: (dx: number, dy: number) => void;
  /**
   * Bring a card into sight, where it isn't, and say where it is in the view, for something of the app's to point
   * at: in a canvas that's only read too. Null when there's no such card, or nothing has been drawn yet.
   */
  showCard: (nodeId: string) => Rect | null;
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

/** A line let go nearer than this to where it starts, in pixels, was no more than a slip. */
const LEAST_LINE = 36;
/** How near being in line with another card a moved one goes the rest of the way, in pixels. */
const ALIGN_REACH = 6;
/** The most cards one is lined up with. */
const ALIGN_WITH = 80;
/** A press that goes no further than this, in pixels, is a click. */
export const CLICK_REACH = 3;

interface Session extends Written {
  /** Where the camera was before, and where it went for this, when it had to go anywhere. */
  back: Camera;
  at: Camera;
  /** How high the editor says its text is, in the canvas's units. */
  shownHeight: number;
  timer: ReturnType<typeof setTimeout> | null;
  /** Its words went to another card: where the editor left for it, and when, until it's there. */
  way: { from: { x: number; y: number }; since: number } | null;
}

/** A line being drawn from a side of the selected card. */
export interface Lining {
  from: CanvasNode;
  side: EdgeSide;
  /** Its end, in the canvas's units. */
  tip: { x: number; y: number };
  /** The card it would join. */
  target: CanvasNode | null;
}

/** What a drag has hold of. */
interface Held {
  grab: Grab;
  card: CanvasNode;
  /** Everything that moves with it. */
  ids: ReadonlySet<string>;
  /** The cards in sight that stay: what it can be in line with. */
  near: readonly Rect[];
  /** What shows that it is in line, now. */
  guides: readonly Guide[];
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
  /** Drawn again at each frame, for as long as `more` says so. */
  eachFrame: (more: () => boolean) => void;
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
  eachFrame,
  focus,
  onEditingChange,
  onActivate,
}: Options) {
  const { document, current, draw, leaving, opened, handOut: give } = doc;
  const [selectedId, setSelectedCard] = useState<string | null>(null);
  const [lineId, setLineId] = useState<string | null>(null);
  /** A card selected, or nothing, is no line selected. */
  const setSelectedId = useCallback((id: string | null): void => {
    setSelectedCard(id);
    setLineId(null);
  }, []);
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
  const line = useMemo<CanvasEdge | null>(
    () => document?.edges?.find(e => e.id === lineId) ?? null,
    [document, lineId],
  );
  const lineRef = useRef<string | null>(null);
  lineRef.current = line?.id ?? null;
  const lining = useRef<Lining | null>(null);

  // ---------- Changes ----------

  /** The app is given the canvas as it is now, if it's not as the app last had it. */
  const handOut = useCallback((): void => {
    if (editable) give();
  }, [editable, give]);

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
        way: null,
      };
      setSelectedId(nodeId);
      writings.current += 1;
      setWriting({ nodeId, text: node.text, n: writings.current });
      if (at.scale !== back.scale || at.tx !== back.tx || at.ty !== back.ty)
        moveCamera(at);
      redraw();
    },
    [current, editable, camera, viewport, moveCamera, redraw, setSelectedId],
  );

  /** The words are in another card than they were: the editor and that card go there together, and the camera only as far as it has to. */
  const goWithWords = useCallback(
    (s: Session, left: { x: number; y: number }): void => {
      const now = camera.current;
      const size = viewport();
      setSelectedId(s.nodeId);
      s.way = { from: left, since: Date.now() };
      eachFrame(() => {
        if (session.current !== s || s.way === null) return false;
        if (Date.now() - s.way.since >= ON_THE_WAY_MS) s.way = null;
        return s.way !== null;
      });
      if (now === null || size === null) return;
      const from = { tx: now.tx, ty: now.ty, s: now.scale };
      const card = {
        ...s.card,
        height: Math.max(s.card.height, textCardHeight(s.text, s.card.width)),
      };
      const to = followingCamera(card, from, {
        width: size.width,
        top: 0,
        bottom: size.height,
      });
      if (to === from) return;
      s.at = fromHits(to);
      moveCamera(s.at);
    },
    [camera, viewport, setSelectedId, eachFrame, moveCamera],
  );

  // What came in from another device has the words somewhere else.
  useLayoutEffect(() => {
    const s = session.current;
    const state = current();
    if (s === null || !state) return;
    const { x, y } = s.card;
    if (followWords(state, s)) goWithWords(s, { x, y });
  }, [document, current, goWithWords]);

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
        const was = { id: s.nodeId, x: s.card.x, y: s.card.y };
        keepWritten(state, s, textCardHeight);
        // Kept beside what came in from another device, it's another card.
        if (was.id !== s.nodeId) goWithWords(s, was);
        cameraMoved();
        draw();
        // A new card is nothing to save until something's in it.
        if (!(s.isNew && s.text.trim() === '')) handOut();
      }, HAND_OUT_MS);
      redraw();
    },
    [current, editable, cameraMoved, draw, handOut, redraw, goWithWords],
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
  }, [
    current,
    editable,
    draw,
    handOut,
    focus,
    camera,
    moveCamera,
    revealed,
    setSelectedId,
  ]);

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
    lining.current = null;
    setSelectedId(null);
    if (session.current === null) setWriting(null);
  }, [opened, editable, setSelectedId]);

  /** A new card joined to one, being written in: nothing's left of either if it's left empty. */
  const addJoined = useCallback(
    (
      fromId: string,
      side: EdgeSide,
      placeOf: (state: CanvasState, from: Rect) => Rect,
    ): void => {
      const state = current();
      const from = state?.getNode(fromId);
      if (!state || !from || !editable || session.current !== null) return;
      const place = placeOf(state, from);
      const id = connectToNew(state, fromId, side, place, writingStep);
      if (id === null) return;
      cameraMoved();
      draw();
      beginWriting(id, true);
    },
    [current, editable, cameraMoved, draw, beginWriting],
  );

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
      showCard: nodeId => {
        const card = current()?.getNode(nodeId);
        const now = camera.current;
        if (!card || now === null || viewport() === null) return null;
        const to = revealed(card, now);
        if (to) moveCamera(to);
        const { tx, ty, scale } = to ?? now;
        return {
          x: card.x * scale + tx,
          y: card.y * scale + ty,
          width: card.width * scale,
          height: card.height * scale,
        };
      },
      changeLine: (to, edgeId) => {
        const id = edgeId ?? lineRef.current;
        if (id !== null) change(state => changeLine(state, id, to));
      },
      color: (color, named) => {
        const id = named ?? lineRef.current ?? selectedRef.current;
        if (id === null) return;
        change(state =>
          state.getNode(id)
            ? colorCard(state, id, color)
            : changeLine(state, id, { color }),
        );
      },
      bringToFront: nodeId => {
        const id = the(nodeId);
        if (id !== null) change(state => bringToFront(state, id));
      },
      sendToBack: nodeId => {
        const id = the(nodeId);
        if (id !== null) change(state => sendToBack(state, id));
      },
      remove: named => {
        const id = named ?? lineRef.current ?? selectedRef.current;
        if (id === null || session.current !== null) return;
        change(state =>
          state.getNode(id) ? state.removeNode(id) : state.removeEdge(id),
        );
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
    setSelectedId,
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
    tell.current?.({ selected, line, writing: isWriting, canUndo, canRedo });
  }, [selected, line, isWriting, canUndo, canRedo]);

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
        // Its corners and the dots a line is drawn from first, then the card in front there, then its middle (a group by its inside).
        const grab = grabAt(onScreen(chosen, now), x, y);
        if (
          grab !== null &&
          (grab !== 'move' || hit === null || hit.id === chosen.id)
        )
          return { grab, card: chosen };
      }
      return hit && { grab: 'move', card: hit };
    },
    [current, editable, camera],
  );

  /** The line a press at a point is on, where there's no card. */
  const lineUnder = useCallback(
    (x: number, y: number): CanvasEdge | null => {
      const state = current();
      const now = camera.current;
      if (!state || now === null) return null;
      const at = toWorld(x, y, now);
      if (selectableAt(state, at.x, at.y, now.scale) !== null) return null;
      return lineAt(state, at.x, at.y, LINE_REACH / now.scale);
    },
    [current, camera],
  );

  /** Selects the line there, or nothing. */
  const selectLineAt = useCallback(
    (x: number, y: number): CanvasEdge | null => {
      const under = lineUnder(x, y);
      setSelectedId(null);
      if (under) setLineId(under.id);
      return under;
    },
    [lineUnder, setSelectedId],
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
      if (what === null) selectLineAt(x, y);
      if (what === null || from === null || !state) return false;
      if (isSide(what.grab))
        lining.current = {
          from: what.card,
          side: what.grab,
          tip: toWorld(x, y, from),
          target: null,
        };
      const ids = new Set(movesWith(state, what.card.id).map(n => n.id));
      const size = viewport();
      const near =
        what.grab === 'move' && size !== null
          ? state
              .getNodesInViewport({
                ...toWorld(0, 0, from),
                width: size.width / from.scale,
                height: size.height / from.scale,
              })
              .filter(n => !ids.has(n.id))
              .slice(0, ALIGN_WITH)
          : [];
      held.current = {
        ...what,
        ids,
        near,
        guides: [],
        from,
        down: { x, y },
        moved: { x: 0, y: 0 },
        to: null,
      };
      return true;
    },
    [
      finishWriting,
      editable,
      grabbing,
      camera,
      current,
      viewport,
      selectLineAt,
      setSelectedId,
    ],
  );

  /** The card follows: by how far the pointer went, less what the canvas moved under it. */
  const follow = useCallback((): void => {
    const h = held.current;
    const now = camera.current;
    if (h === null || now === null) return;
    const drawing = lining.current;
    if (drawing !== null) {
      const tip = toWorld(h.down.x + h.moved.x, h.down.y + h.moved.y, now);
      const state = current();
      const hit = state && selectableAt(state, tip.x, tip.y, now.scale);
      lining.current = {
        ...drawing,
        tip,
        target: hit && hit.id !== drawing.from.id ? hit : null,
      };
      h.to = h.card;
      redraw();
      return;
    }
    const dx = (h.moved.x - (now.tx - h.from.tx)) / now.scale;
    const dy = (h.moved.y - (now.ty - h.from.ty)) / now.scale;
    if (h.grab === 'move') {
      const at = { ...h.card, x: h.card.x + dx, y: h.card.y + dy };
      const line = inLine(at, h.near, ALIGN_REACH / now.scale);
      h.to = { ...at, x: at.x + line.dx, y: at.y + line.dy };
      h.guides = line.guides;
    } else h.to = resizedBy(h.card, h.grab as ResizeHandle, dx, dy);
    redraw();
  }, [camera, current, redraw]);

  const onDrag = useCallback(
    (dx: number, dy: number): void => {
      const h = held.current;
      if (h === null) return;
      // A hand that isn't still isn't a drag.
      if (h.to === null && Math.hypot(dx, dy) < CLICK_REACH) return;
      h.moved = { x: dx, y: dy };
      follow();
    },
    [follow],
  );

  const onDrop = useCallback((): void => {
    const h = held.current;
    held.current = null;
    const finished = lining.current;
    lining.current = null;
    if (finished !== null) {
      const { from, side, tip, target } = finished;
      const scale = camera.current?.scale ?? 1;
      redraw();
      // A dot clicked: a card joined there.
      if (h?.to == null)
        addJoined(from.id, side, (state, card) =>
          newCardBeside(state, card, side),
        );
      else if (target !== null)
        change(state => void connect(state, from.id, side, target.id));
      else if (asksForCard(from, side, tip, LEAST_LINE / scale))
        addJoined(from.id, side, (_, card) => newCardAt(card, side, tip));
      return;
    }
    if (h?.to == null) return;
    const to = h.to;
    change(state => {
      if (h.grab === 'move')
        moveBy(state, h.card.id, to.x - h.card.x, to.y - h.card.y);
      else setFrame(state, h.card.id, to);
    });
    redraw();
  }, [change, redraw, camera, addJoined]);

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

  /** Opens a card: a text card to be written in where that can be done, any other as the app does. */
  const open = useCallback(
    (card: CanvasNode): void => {
      if (editable && card.type === 'text') beginWriting(card.id, false);
      else onActivate?.(card);
    },
    [onActivate, editable, beginWriting],
  );

  /** A click: in a canvas that's only viewed it opens the card there. A finger selects as it's lifted; a mouse has as it pressed. */
  const onClick = useCallback(
    (x: number, y: number, finger: boolean): void => {
      if (!editable) {
        const hit = cardUnder(x, y);
        if (hit !== null) open(hit);
        return;
      }
      if (!finger) return;
      const hit = grabbing(x, y)?.card ?? null;
      if (hit) setSelectedId(hit.id);
      else selectLineAt(x, y);
    },
    [editable, cardUnder, open, grabbing, selectLineAt, setSelectedId],
  );

  /** Opens the card there, or makes one. */
  const onDoubleClick = useCallback(
    (x: number, y: number): void => {
      // Only viewed, its first click has opened it.
      if (!editable) return;
      held.current = null;
      const hit = cardUnder(x, y);
      if (hit !== null) open(hit);
      else if (lineUnder(x, y) === null) addAt({ x, y });
    },
    [cardUnder, open, editable, addAt, lineUnder],
  );

  /** What a menu asked for at a point is for: the card or the line there, selected, or the canvas. */
  const onMenu = useCallback(
    (
      x: number,
      y: number,
    ): { card: CanvasNode | null; line: CanvasEdge | null } => {
      held.current = null;
      lining.current = null;
      finishWriting();
      const card = cardUnder(x, y);
      if (editable) setSelectedId(card?.id ?? null);
      const under = card === null && editable ? selectLineAt(x, y) : null;
      redraw();
      return { card, line: under };
    },
    [finishWriting, cardUnder, editable, redraw, selectLineAt, setSelectedId],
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
        const at =
          s.way === null
            ? node
            : onTheWay(s.way.from, node, Date.now() - s.way.since);
        return needed === node.height && at === node
          ? node
          : { ...node, x: at.x, y: at.y, height: needed };
      }
      if (h?.to == null || lining.current !== null || !h.ids.has(node.id))
        return node;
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
    lineId: editable ? line?.id ?? null : null,
    lining: () => lining.current,
    guides: () => held.current?.guides ?? [],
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
    onClick,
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
