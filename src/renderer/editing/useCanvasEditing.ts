import {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {Keyboard} from 'react-native';
import {Gesture} from 'react-native-gesture-handler';
import {useFrameCallback, useSharedValue, withTiming, type SharedValue} from 'react-native-reanimated';
import {scheduleOnRN, scheduleOnUI} from 'react-native-worklets';
import {
  addCard,
  addTextCard,
  bringToFront,
  cardAt,
  changeCard,
  changeLine,
  colorCard,
  connect,
  asksForCard,
  connectToNew,
  duplicate,
  endWritten,
  followWords,
  freePlace,
  inLine,
  keepWritten,
  lineAt,
  moveBy,
  nameGroup,
  movesWith,
  NEW_CARD_SIZE,
  NEW_TEXT_CARD,
  ON_THE_WAY_MS,
  newCardAt,
  newCardBeside,
  resizedBy,
  sendToBack,
  setFrame,
  takeShown,
  writingStep,
  type CanvasEdge,
  type CanvasNode,
  type CanvasState,
  type EdgeSide,
  type Guide,
  type Point,
  type Rect,
  type ResizeHandle,
  type TextNode,
  type Written,
} from '../../core';
import {textCardHeight} from '../textCardHeight';
import {cursorFor, deskWritingCamera, dotAt, edgeScroll, followingCamera, grabAt, isSide, LINE_REACH, pressedAt, pressMap, revealCamera, selectableAt, writingCamera, type Grab, type PressMap} from '../../core/hits';
import {frameOf, setFrameValues, type CanvasEditingState, type CanvasEditor, type CanvasFeedback, type Drawing, type Lifting} from './types';
import type {useCanvasDocument} from '../../core/useCanvasDocument';

/** A second tap this soon after the one that selected a card is a double-tap: it zooms (RNGH's own wait between taps). */
const DOUBLE_TAP_MS = 500;
/** A line let go nearer than this to where it starts, in points, was no more than a slip. */
const LEAST_LINE = 36;
/** How near being in line with another card a moved one goes the rest of the way, in points. */
const ALIGN_REACH = 6;
/** The most cards one is lined up with. */
const ALIGN_WITH = 80;
/** A press that goes further than this, in points, before it's let go is a drag: as the canvas's own pan has it. */
const CLICK_REACH = 3;
/** A second click this near the first, in points, is a double-click. */
const DOUBLE_CLICK_REACH = 5;
/** Typing is handed to the host this long after the last letter, and as it ends. */
const HAND_OUT_MS = 300;

/** What a text being written is known by: the card, and where the canvas was before. */
export interface Writing {
  /** Which writing it is: the editor is one and the same for as long as it lasts. */
  n: number;
  /** The card it's in: another one, once the words are in another (`followWords`). */
  nodeId: string;
  /** The editor is on its way to that card, which isn't drawn until it's there. */
  onTheWay: boolean;
  /** Where the camera goes for it, and stays while it's written in. */
  at: {tx: number; ty: number; s: number};
  /** Where it was before, and goes back to. */
  back: {tx: number; ty: number; s: number};
  /** The text the writing began with. */
  text: string;
  /** The card as it is written in: it grows with its text. */
  card: TextNode;
  /** The camera has arrived and the editor can be seen. */
  shown: boolean;
}

interface Session extends Written {
  back: {tx: number; ty: number; s: number};
  /** Where the camera went for it. */
  at: {tx: number; ty: number; s: number};
  timer: ReturnType<typeof setTimeout> | null;
  /** Ended: the version of the document that has it, waited for before the editor goes. */
  endedAt: number | null;
  /** The last version drawn since it ended. */
  drawn: number;
  /** Ended, and the editor hasn't said yet what it shows: it's waited for too. */
  asked: boolean;
  /** The camera is where it went for this. */
  there: boolean;
  /** Until the editor is at the card its words went to. */
  way: ReturnType<typeof setTimeout> | null;
}

interface Options {
  editable: boolean;
  doc: ReturnType<typeof useCanvasDocument>;
  camera: {translateX: SharedValue<number>; translateY: SharedValue<number>; scale: SharedValue<number>};
  viewport: {width: number; height: number};
  /** As far out as the canvas goes. */
  minScale: number;
  /** What the host's bars cover at the top and bottom, in points. */
  insets: {top: number; bottom: number};
  animateCamera: (tx: number, ty: number, s: number, onEnd?: () => void) => void;
  /** The camera is the reader's from here (no fit re-applied on a resize). */
  cameraMoved: () => void;
  onEditingChange?: (state: CanvasEditingState) => void;
  onFeedback?: (what: CanvasFeedback) => void;
  /**
   * There's a mouse, or a trackpad, and a keyboard of its own (the Mac): a
   * press selects and a drag from it moves at once, and it's a double-click
   * that writes.
   */
  mouse: boolean;
  /** How long after a click a second makes it a double-click, in milliseconds. */
  doubleClickMs: number;
  /** How much of the view's left is covered (a sidebar), in points, now. */
  leftInset: () => number;
  /** A card that isn't text was double-clicked. */
  onNodeOpen?: (node: CanvasNode) => void;
  /** A card was tapped or clicked while the canvas is only read. True when the host did something with it. */
  onNodePress?: (node: CanvasNode) => boolean;
  /** The camera stays where the writing left it: keep that as the reader's place. */
  placeKept: () => void;
  /** The canvas was pressed: the keyboard is its from here. */
  onPressed?: () => void;
}

/** Selecting, moving, resizing and writing cards, and the gestures for it. Everything it changes goes through `doc`. */
export function useCanvasEditing({editable, doc, camera, viewport, minScale, insets, animateCamera, cameraMoved, onEditingChange, onFeedback, mouse, doubleClickMs, leftInset, placeKept, onNodeOpen, onNodePress, onPressed}: Options) {
  const {document, current, handOut, draw} = doc;
  const [selectedId, setSelected] = useState<string | null>(null);
  const [lineId, setLineId] = useState<string | null>(null);
  /** A card selected is no line selected. */
  const setSelectedId = useCallback((next: string | null | ((now: string | null) => string | null)) => {
    setSelected(next);
    setLineId(null);
  }, []);
  const [writing, setWriting] = useState<Writing | null>(null);
  const session = useRef<Session | null>(null);
  const writings = useRef(0);

  // ---------- What the drawing and the gestures share ----------

  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const width = useSharedValue(0);
  const height = useSharedValue(0);
  const until = useSharedValue(-1);
  const held = useSharedValue(0);
  const resizeTo = useRef<((frame: Rect) => void) | null>(null);
  const lifting = useMemo<Lifting>(() => ({frame: {x, y, width, height}, until, held, resizeTo}), [x, y, width, height, until, held]);
  const side = useSharedValue<EdgeSide | null>(null);
  const lineFrom = useSharedValue<Rect>({x: 0, y: 0, width: 0, height: 0});
  const tip = useSharedValue<Point>({x: 0, y: 0});
  const target = useSharedValue<Rect | null>(null);
  const lineUntil = useSharedValue(-1);
  const guides = useSharedValue<Guide[]>([]);
  const drawing = useMemo<Drawing>(() => ({side, from: lineFrom, tip, target, until: lineUntil, guides}), [side, lineFrom, tip, target, lineUntil, guides]);
  /** A card is selected and can be grabbed. */
  const grabbable = useSharedValue(false);

  const selected = useMemo<CanvasNode | null>(
    () => (selectedId !== null ? document?.nodes?.find(n => n.id === selectedId) ?? null : null),
    [document, selectedId],
  );
  const line = useMemo<CanvasEdge | null>(
    () => (lineId !== null ? document?.edges?.find(e => e.id === lineId) ?? null : null),
    [document, lineId],
  );
  /** The selected card, then what moves with it. */
  const selectedIds = useMemo<string[]>(() => {
    const state = current();
    // `selected` is a new object whenever the card is; what's in a group changes with the document.
    return document && state && selected ? movesWith(state, selected.id).map(n => n.id) : [];
  }, [current, document, selected]);
  const ids = useStable(selectedIds);

  const canGrab = editable && selected !== null && writing === null;
  useEffect(() => {
    grabbable.value = canGrab;
  }, [canGrab, grabbable]);
  /** A finger has the card. */
  const holding = useRef(false);
  /**
   * How many times a card was lifted and a line drawn, and the last lift whose
   * end was heard of here. A finger can have the card again before that: what
   * comes of the time before is then no longer about what's on screen.
   */
  const lifts = useSharedValue(0);
  const lines = useSharedValue(0);
  const settled = useRef(0);
  /** The document's place for the card, unless it has been lifted since lift `lift`. */
  const place = useCallback((to: Rect, lift: number) => {
    'worklet';
    if (lifts.value === lift) setFrameValues({x, y, width, height}, to);
  }, [lifts, x, y, width, height]);
  useEffect(() => {
    if (selected) scheduleOnUI(place, {x: selected.x, y: selected.y, width: selected.width, height: selected.height}, settled.current);
  }, [selected, place]);
  // The canvas can stop being editable, or be another one, with a card selected.
  const {opened} = doc;
  useEffect(() => {
    setSelectedId(null);
    if (session.current === null) setWriting(null);
  }, [opened, editable, setSelectedId]);

  // ---------- Changes ----------

  const feedback = useRef(onFeedback);
  feedback.current = onFeedback;

  /** Change the canvas: drawn, and handed to the host. The version it will be drawn as, or null when nothing changed. */
  const change = useCallback((what: (state: CanvasState) => void): number | null => {
    const state = current();
    if (!state || !editable) return null;
    const before = state.document;
    what(state);
    const after = state.document;
    const same = <T,>(a: T[] | undefined, b: T[] | undefined) => a?.length === b?.length && (a ?? []).every((item, i) => item === b![i]);
    if (same(before.nodes, after.nodes) && same(before.edges, after.edges)) return null;
    cameraMoved();
    const revision = draw();
    handOut();
    return revision;
  }, [current, editable, draw, handOut, cameraMoved]);

  const select = useCallback((nodeId: string | null) => {
    if (!editable) return;
    until.value = -1;
    setSelectedId(nodeId);
    if (nodeId !== null) feedback.current?.('select');
  }, [editable, until, setSelectedId]);

  // ---------- Writing ----------

  const viewRef = useRef({viewport, insets});
  viewRef.current = {viewport, insets};

  /** Where the camera shows all of a card from, if it doesn't from `from`. */
  const revealed = useCallback((card: Rect, from: {tx: number; ty: number; s: number}) => {
    const {viewport: v, insets: i} = viewRef.current;
    return revealCamera(card, from, {width: v.width, top: i.top, bottom: v.height - i.bottom, left: leftInset()}, minScale);
  }, [minScale, leftInset]);
  /** A card just made is seen, wherever there was room for it. */
  const reveal = useCallback((nodeId: string) => {
    const card = current()?.getNode(nodeId);
    const to = card && revealed(card, {tx: camera.translateX.value, ty: camera.translateY.value, s: camera.scale.value});
    if (to) animateCamera(to.tx, to.ty, to.s);
  }, [current, revealed, camera, animateCamera]);

  /** The words are in another card than they were: the editor goes there, and the camera only as far as it has to. */
  const goWithWords = useCallback(() => {
    const s = session.current;
    if (!s || s.endedAt !== null) return;
    const card = {...s.card, height: Math.max(s.card.height, textCardHeight(s.text, s.card.width))};
    const {viewport: v, insets: i} = viewRef.current;
    const now = mouse && s.there ? {tx: camera.translateX.value, ty: camera.translateY.value, s: camera.scale.value} : s.at;
    const keyboard = mouse ? 0 : Keyboard.metrics()?.height ?? 0;
    const to = followingCamera(card, now, {width: v.width, top: i.top, bottom: v.height - keyboard - i.bottom, left: leftInset()});
    setSelectedId(s.nodeId);
    setWriting(w => w && {...w, nodeId: s.nodeId, card, at: to, onTheWay: true});
    if (s.way) clearTimeout(s.way);
    s.way = setTimeout(() => setWriting(w => w && {...w, onTheWay: false}), ON_THE_WAY_MS);
    // The card they left has the other's words now.
    draw();
    if (to === now) return;
    s.at = to;
    animateCamera(to.tx, to.ty, to.s);
  }, [camera, mouse, leftInset, draw, animateCamera, setSelectedId]);

  // What came in from another device has the words somewhere else.
  useLayoutEffect(() => {
    const s = session.current;
    const state = current();
    if (s && s.endedAt === null && state && followWords(state, s)) goWithWords();
  }, [document, current, goWithWords]);

  /** The text as it's written so far, into the document. */
  const keepText = useCallback(() => {
    const s = session.current;
    const state = current();
    if (!s || !state) return;
    if (s.timer) clearTimeout(s.timer);
    s.timer = null;
    const was = s.nodeId;
    keepWritten(state, s, textCardHeight);
    if (s.nodeId !== was) goWithWords();
  }, [current, goWithWords]);

  // Another canvas is about to take this one's place: what's being written belongs to this one.
  const {leaving} = doc;
  leaving.current = () => {
    const s = session.current;
    if (!s) return false;
    const state = current();
    if (s.way) clearTimeout(s.way);
    if (s.endedAt === null && state) {
      if (s.timer) clearTimeout(s.timer);
      endWritten(state, s, textCardHeight);
    }
    session.current = null;
    return true;
  };

  const beginWriting = useCallback((nodeId: string, isNew: boolean) => {
    const node = current()?.getNode(nodeId);
    if (!editable || node?.type !== 'text' || session.current) return;
    const back = {tx: camera.translateX.value, ty: camera.translateY.value, s: camera.scale.value};
    setSelectedId(nodeId);
    const {viewport: v, insets: i} = viewRef.current;
    const to = mouse
      ? deskWritingCamera(node, back, {width: v.width, top: i.top, bottom: v.height - i.bottom, left: leftInset()}, minScale)
      // The keyboard is about half of a phone upright; the editor keeps to what it leaves.
      : writingCamera(node, {width: v.width, top: i.top, bottom: v.height * 0.55});
    session.current = {nodeId, card: node, text: node.text, base: node.text, isNew, back, at: to, timer: null, endedAt: null, drawn: -1, asked: false, there: false, way: null};
    const begun = session.current;
    const there = to.tx === back.tx && to.ty === back.ty && to.s === back.s;
    begun.there = there;
    writings.current += 1;
    const n = writings.current;
    setWriting({n, nodeId, onTheWay: false, text: node.text, card: node, at: to, back, shown: there});
    cameraMoved();
    // There, or stopped on the way: never seen, the editor couldn't take the keyboard either.
    if (!there) {
      animateCamera(to.tx, to.ty, to.s, () => {
        begun.there = true;
        setWriting(w => (w?.n === n ? {...w, shown: true} : w));
      });
    }
  }, [current, editable, camera, animateCamera, cameraMoved, setSelectedId, mouse, leftInset, minScale]);

  const onChangeText = useCallback((text: string) => {
    const s = session.current;
    if (!s || s.endedAt !== null) return;
    s.text = text;
    const needed = textCardHeight(text, s.card.width);
    setWriting(w => (w && needed > w.card.height ? {...w, card: {...w.card, height: needed}} : w));
    if (s.timer) clearTimeout(s.timer);
    s.timer = setTimeout(() => {
      keepText();
      // A new card is nothing to save until something's in it.
      if (!(s.isNew && s.text.trim() === '')) handOut();
    }, HAND_OUT_MS);
  }, [keepText, handOut]);

  const canvas = useRef(opened);
  canvas.current = opened;
  /** What the editor shows, when the host's can say: see `CanvasTextEditorProps.reader`. */
  const reader = useRef<(() => Promise<string | null>) | null>(null);

  /** An editor that has ended goes, once what it wrote is drawn under it and it has said what it shows. */
  const letGo = useCallback(() => {
    const s = session.current;
    if (!s || s.endedAt === null || s.asked || s.drawn < s.endedAt) return;
    session.current = null;
    setWriting(null);
    // With a mouse the canvas can be moved while a card is written in, and most often didn't have to move for it.
    if (mouse && (s.back.s === camera.scale.value || s.at.tx !== camera.translateX.value || s.at.ty !== camera.translateY.value)) {
      placeKept();
      return;
    }
    // Back to where it was, and on to the card if that was somewhere else: a new one, or one that grew.
    const card = current()?.getNode(s.nodeId);
    const {tx, ty, s: scale} = (card && revealed(card, s.back)) ?? s.back;
    animateCamera(tx, ty, scale);
  }, [current, revealed, animateCamera, mouse, camera, placeKept]);

  /** The recording drawn is of this version. */
  const onDrawn = useCallback((revision: number) => {
    const s = session.current;
    if (!s || s.endedAt === null) return;
    s.drawn = revision;
    letGo();
  }, [letGo]);

  const finishWriting = useCallback(() => {
    const s = session.current;
    if (!s) return;
    if (s.endedAt !== null) {
      // Asked to finish again: the editor isn't waited for any longer. What it says is still taken when it comes.
      s.asked = false;
      letGo();
      return;
    }
    if (s.timer) clearTimeout(s.timer);
    s.timer = null;
    const state = current();
    setSelectedId(state && !endWritten(state, s, textCardHeight) ? null : s.nodeId);
    // Drawn again before the editor over it goes.
    if (s.way) clearTimeout(s.way);
    setWriting(w => (w?.onTheWay ? {...w, onTheWay: false} : w));
    const shown = reader.current?.();
    const ended = canvas.current;
    s.asked = shown !== undefined;
    s.endedAt = draw();
    handOut();
    const answered = (text: string | null) => {
      // Another canvas can be here by now. This one changed on another device meanwhile is still this one.
      const now = canvas.current === ended ? current() : null;
      if (now && takeShown(now, s, text, textCardHeight)) {
        const revision = draw();
        // What's selected stays: with a mouse the press that ended this can have selected something else.
        if (session.current === s) s.endedAt = revision;
        handOut();
      }
      if (session.current !== s) return;
      s.asked = false;
      letGo();
    };
    shown?.then(answered, () => answered(null));
  }, [current, draw, handOut, setSelectedId, letGo]);

  // What's typed isn't lost with the canvas: the host is given it as this goes.
  const finishing = useRef(finishWriting);
  finishing.current = finishWriting;
  useEffect(() => () => finishing.current(), []);

  // ---------- Adding, and the host's controls ----------

  /** The middle of what's on screen, between the bars, on the canvas. */
  const middle = useCallback(() => {
    const {viewport: v, insets: i} = viewRef.current;
    return {
      x: ((v.width + leftInset()) / 2 - camera.translateX.value) / camera.scale.value,
      y: (i.top + (v.height - i.top - i.bottom) / 2 - camera.translateY.value) / camera.scale.value,
    };
  }, [camera, leftInset]);

  /** A new card at a point on screen (its text starts there), or where there's room in the middle. */
  const addAt = useCallback((at: {x: number; y: number} | null) => {
    const state = current();
    if (!state || !editable || session.current) return;
    const s = camera.scale.value;
    const world = (px: number, py: number) => ({x: (px - camera.translateX.value) / s, y: (py - camera.translateY.value) / s});
    const frame = at
      ? {...world(at.x, at.y), ...NEW_TEXT_CARD}
      : freePlace(state, middle(), NEW_TEXT_CARD);
    if (at) {
      frame.x -= 24;
      frame.y -= NEW_TEXT_CARD.height / 2;
    }
    const id = addTextCard(state, frame, '', writingStep);
    draw();
    feedback.current?.('add');
    beginWriting(id, true);
  }, [current, editable, camera, middle, draw, beginWriting]);

  /** A new card joined to one, being written in: nothing's left of either if it's left empty. */
  const addJoined = useCallback((fromId: string, fromSide: EdgeSide, placeOf: (state: CanvasState, from: Rect) => Rect): number | null => {
    const state = current();
    const from = state?.getNode(fromId);
    if (!state || !from || !editable || session.current) return null;
    const id = connectToNew(state, fromId, fromSide, placeOf(state, from), writingStep);
    if (id === null) return null;
    const revision = draw();
    feedback.current?.('add');
    beginWriting(id, true);
    return revision;
  }, [current, editable, draw, beginWriting]);

  const editor = useMemo<CanvasEditor>(() => {
    const the = (nodeId: string | undefined) => nodeId ?? selectedRef.current;
    return {
      addTextCard: at => addAt(at ?? null),
      add: (card, size = NEW_CARD_SIZE[card.type], at) => {
        let made: string | null = null;
        const s = camera.scale.value;
        change(state => {
          made = addCard(state, at
            ? {x: (at.x - camera.translateX.value) / s, y: (at.y - camera.translateY.value) / s, ...size}
            : freePlace(state, middle(), size), card);
        });
        if (made === null) return;
        feedback.current?.('add');
        setSelectedId(made);
        reveal(made);
      },
      change: (nodeId, to) => {
        change(state => changeCard(state, nodeId, to));
        setSelectedId(nodeId);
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
        const id = the(nodeId);
        if (id === null) return;
        let copy: string | null = null;
        change(state => {
          copy = duplicate(state, id);
        });
        if (copy === null) return;
        setSelectedId(copy);
        reveal(copy);
      },
      changeLine: (to, edgeId) => {
        const id = edgeId ?? lineRef.current;
        if (id !== null) change(state => changeLine(state, id, to));
      },
      color: (color, named) => {
        const id = named ?? selectedRef.current ?? lineRef.current;
        if (id === null) return;
        change(state => (state.getNode(id) ? colorCard(state, id, color) : changeLine(state, id, {color})));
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
        const id = named ?? selectedRef.current ?? lineRef.current;
        if (id === null) return;
        change(state => (state.getNode(id) ? state.removeNode(id) : state.removeEdge(id)));
        if (id === selectedRef.current || id === lineRef.current) setSelectedId(null);
      },
      select,
      selectLine: edgeId => {
        if (!editable) return;
        select(null);
        setLineId(edgeId);
      },
      nudge: (dx, dy) => {
        const id = selectedRef.current;
        if (id === null || session.current) return;
        // The arrow keys, one after another, are one move to undo.
        change(state => moveBy(state, id, dx, dy, `nudge ${id}`));
      },
      // While a card is written in, undo is its editor's own.
      undo: () => {
        if (!session.current) change(state => state.undo());
      },
      redo: () => {
        if (!session.current) change(state => state.redo());
      },
    };
  }, [addAt, middle, beginWriting, finishWriting, change, select, reveal, setSelectedId, camera, editable]);
  const selectedRef = useRef<string | null>(null);
  selectedRef.current = selected?.id ?? null;
  const lineRef = useRef<string | null>(null);
  lineRef.current = line?.id ?? null;

  const history = current()?.history;
  const canUndo = history?.canUndo ?? false;
  const canRedo = history?.canRedo ?? false;
  const isWriting = writing !== null;
  const tell = useRef(onEditingChange);
  tell.current = onEditingChange;
  useEffect(() => {
    if (editable) tell.current?.({selected, line, writing: isWriting, canUndo, canRedo});
  }, [editable, selected, line, isWriting, canUndo, canRedo]);

  // ---------- Taps ----------

  const lastTap = useRef({at: -Infinity, selected: null as string | null});
  const lastClick = useRef({at: -Infinity, x: 0, y: 0});
  const opening = useRef(onNodeOpen);
  opening.current = onNodeOpen;
  const pressing = useRef(onNodePress);
  pressing.current = onNodePress;
  /** When a tap, in a canvas being read, was last taken by the host. */
  const taken = useRef(-Infinity);
  /** The tap now is the second of two, and the host took the first: it's neither another press nor a double-tap to zoom. */
  const tookTap = useCallback(() => Date.now() - taken.current < DOUBLE_TAP_MS, []);
  /** A second click in the same place, in the system's time for one: it writes in the card there, or makes one. True when it was taken. */
  const onSecondClick = useCallback((px: number, py: number, hit: CanvasNode | null, onLine: boolean): boolean => {
    const now = Date.now();
    const last = lastClick.current;
    const second = now - last.at < doubleClickMs && Math.hypot(px - last.x, py - last.y) < DOUBLE_CLICK_REACH;
    lastClick.current = {at: second ? -Infinity : now, x: px, y: py};
    if (!second || !editable) return false;
    if (hit?.type === 'text') beginWriting(hit.id, false);
    else if (hit) opening.current?.(hit);
    else if (!onLine) addAt({x: px, y: py});
    return true;
  }, [doubleClickMs, editable, beginWriting, addAt]);
  /** Pressed beside the card that's written in: that ends it, and with a mouse the press is on what it's on, as any click is. */
  const finishAt = useCallback((px: number, py: number) => {
    finishWriting();
    const state = current();
    if (!mouse || !state) return;
    const s = camera.scale.value;
    lastClick.current = {at: Date.now(), x: px, y: py};
    const at = {x: (px - camera.translateX.value) / s, y: (py - camera.translateY.value) / s};
    const hit = selectableAt(state, at.x, at.y, s);
    select(hit?.id ?? null);
    const under = hit ? null : lineAt(state, at.x, at.y, LINE_REACH / s);
    if (under) setLineId(under.id);
  }, [finishWriting, current, mouse, camera, select]);
  const onTap = useCallback((px: number, py: number) => {
    const state = current();
    if (!state || session.current) return;
    if (!editable) {
      const s = camera.scale.value;
      const card = tookTap() ? null : cardAt(state, (px - camera.translateX.value) / s, (py - camera.translateY.value) / s);
      if (card && pressing.current?.(card)) taken.current = Date.now();
      return;
    }
    const now = Date.now();
    const second = now - lastTap.current.at < DOUBLE_TAP_MS;
    const before = lastTap.current.selected;
    lastTap.current = {at: second ? -Infinity : now, selected: null};
    const s = camera.scale.value;
    const at = {x: (px - camera.translateX.value) / s, y: (py - camera.translateY.value) / s};
    const from = selectedRef.current !== null ? state.getNode(selectedRef.current) : undefined;
    if (from) {
      // A dot tapped: a card joined there.
      const dot = dotAt({x: from.x * s + camera.translateX.value, y: from.y * s + camera.translateY.value, width: from.width * s, height: from.height * s}, px, py);
      if (dot !== null) {
        addJoined(from.id, dot, (st, card) => newCardBeside(st, card, dot));
        return;
      }
    }
    const hit = selectableAt(state, at.x, at.y, s);
    if (mouse && onSecondClick(px, py, hit, lineAt(state, at.x, at.y, LINE_REACH / s) !== null)) return;
    // The press has selected it already.
    if (mouse && hit && hit.id === selectedRef.current) return;
    if (hit && hit.id === selectedRef.current) {
      // The second tap of a double-tap that selected it: that's the zoom's.
      if (second && before === hit.id) return;
      if (hit.type === 'text') beginWriting(hit.id, false);
      return;
    }
    lastTap.current.selected = hit?.id ?? null;
    const tapped = hit ? null : lineAt(state, at.x, at.y, LINE_REACH / s);
    if (tapped && editable) {
      if (tapped.id === lineRef.current) return;
      select(null);
      setLineId(tapped.id);
      feedback.current?.('select');
      return;
    }
    if (hit || selectedRef.current !== null || lineRef.current !== null) select(hit?.id ?? null);
  }, [current, camera, editable, addJoined, beginWriting, select, mouse, onSecondClick, tookTap]);

  /** Where a mouse button went down, and that no drag was made of it: react-native-macos's taps end at 0, 0, and however far they went. */
  const click = useSharedValue({x: 0, y: 0, still: false});
  const tapGesture = useMemo(
    () => {
      const tap = Gesture.Tap()
        .maxDistance(mouse ? CLICK_REACH : 10)
        // A mouse button held still for a while is still a click: there's no long press.
        .maxDuration(mouse ? 10_000 : 350)
        .onEnd((event, success) => {
          'worklet';
          if (!success) return;
          if (!mouse) scheduleOnRN(onTap, event.x, event.y);
          else if (click.value.still) scheduleOnRN(onTap, click.value.x, click.value.y);
        });
      if (!mouse) return tap;
      return tap
        .onTouchesDown(event => {
          'worklet';
          const touch = event.allTouches[0];
          if (touch) click.value = {x: touch.x, y: touch.y, still: true};
        });
    },
    [onTap, mouse, click],
  );

  /** A long press on nothing that has a menu: a new card there. True when it was taken. */
  const onLongPress = useCallback((px: number, py: number): boolean => {
    const state = current();
    if (!editable || !state) return false;
    const s = camera.scale.value;
    const at = {x: (px - camera.translateX.value) / s, y: (py - camera.translateY.value) / s};
    if (selectableAt(state, at.x, at.y, s)) return false;
    const held = lineAt(state, at.x, at.y, LINE_REACH / s);
    if (held) {
      select(null);
      setLineId(held.id);
      feedback.current?.('select');
      return true;
    }
    addAt({x: px, y: py});
    return true;
  }, [current, editable, camera, addAt, select]);

  // ---------- Dragging the card and its corners ----------

  const grabbed = useSharedValue<Grab | null>(null);
  /** What the finger came down on: by the time the drag is known to be one, it's been moved off a corner. */
  const under = useSharedValue<Grab | null>(null);
  /** Where it came down. What's dragged is moved by how far the finger is from here, not from where a drag was made of it: a flick is most of the way there by then. */
  const down = useSharedValue({x: 0, y: 0});
  const start = useSharedValue({x: 0, y: 0, width: 0, height: 0, tx: 0, ty: 0});
  const finger = useSharedValue({x: 0, y: 0, dx: 0, dy: 0});
  /** When the canvas last moved along at an edge. */
  const scrolledAt = useSharedValue(0);
  const resizing = useRef<Rect | null>(null);

  // With a mouse, a card is moved by the press that selects it: what it's on is known here, before anything is heard of it in React.
  const pressable = useSharedValue<{version: number; map: PressMap}>({version: 0, map: []});
  const chosen = useSharedValue(-1);
  const pressIds = useRef<{version: number; ids: string[]}>({version: 0, ids: []});
  useEffect(() => {
    if (!mouse) return;
    const nodes = editable ? document?.nodes ?? [] : [];
    pressIds.current = {version: pressIds.current.version + 1, ids: nodes.map(n => n.id)};
    pressable.value = {version: pressIds.current.version, map: pressMap(nodes)};
  }, [mouse, editable, document, pressable]);
  useEffect(() => {
    if (mouse) chosen.value = pressIds.current.ids.indexOf(selectedId ?? '');
  }, [mouse, selectedId, document, chosen]);
  const pressed = useRef(onPressed);
  pressed.current = onPressed;
  const onPress = useCallback((index: number, version: number) => {
    pressed.current?.();
    const id = pressIds.current.version === version ? pressIds.current.ids[index] : undefined;
    if (id === undefined || session.current) return;
    // Known at once: what the drag does next is to this card, whether or not it's been drawn selected.
    selectedRef.current = id;
    lineRef.current = null;
    setSelectedId(id);
    feedback.current?.('select');
  }, [setSelectedId]);

  /** The canvas moving along at an edge: looked at on each frame, so only while something is dragged. */
  const edges = useRef<{setActive: (on: boolean) => void} | null>(null);

  /** The cards in sight that don't move with this one: what it can be in line with. */
  const near = useSharedValue<Rect[]>([]);
  /** The card a line would join, by its id. */
  const joining = useRef<string | null>(null);

  const onGrab = useCallback((what: Grab) => {
    holding.current = true;
    edges.current?.setActive(true);
    resizing.current = null;
    joining.current = null;
    feedback.current?.('lift');
    const state = current();
    if (what !== 'move' || !state || selectedRef.current === null) return;
    const moving = new Set(movesWith(state, selectedRef.current).map(n => n.id));
    const s = camera.scale.value;
    const seen = {x: -camera.translateX.value / s, y: -camera.translateY.value / s, width: viewRef.current.viewport.width / s, height: viewRef.current.viewport.height / s};
    near.value = state.getNodesInViewport(seen).filter(n => !moving.has(n.id)).slice(0, ALIGN_WITH)
      .map(n => ({x: n.x, y: n.y, width: n.width, height: n.height}));
  }, [current, camera, near]);
  const onAligned = useCallback(() => feedback.current?.('align'), []);
  /** The line's end over the canvas: the card under it, if it can be joined. */
  const onLineOver = useCallback((wx: number, wy: number) => {
    const state = current();
    if (!state || !holding.current) return;
    const hit = selectableAt(state, wx, wy, camera.scale.value);
    const id = hit && hit.id !== selectedRef.current ? hit.id : null;
    if (id === joining.current) return;
    joining.current = id;
    target.value = id !== null && hit ? {x: hit.x, y: hit.y, width: hit.width, height: hit.height} : null;
    if (id !== null) feedback.current?.('align');
  }, [current, camera, target]);
  /** What came of a line: drawn here until the recording has it; no line made, gone at once. */
  const endLine = useCallback((which: number, revision: number | null) => {
    'worklet';
    if (lines.value !== which) return;
    lineUntil.value = revision ?? -1;
    if (revision !== null) return;
    side.value = null;
    target.value = null;
  }, [lines, lineUntil, side, target]);
  const onLineDrop = useCallback((from: EdgeSide, at: Point, which: number) => {
    onLineOver(at.x, at.y);
    holding.current = false;
    edges.current?.setActive(false);
    const id = selectedRef.current;
    const to = joining.current;
    joining.current = null;
    const state = current();
    const card = id !== null ? state?.getNode(id) : undefined;
    let revision: number | null = null;
    if (state && card && to !== null) {
      revision = change(st => void connect(st, card.id, from, to));
      if (revision !== null) feedback.current?.('add');
    } else if (card && asksForCard(card, from, at, LEAST_LINE / camera.scale.value)) {
      revision = addJoined(card.id, from, (_, c) => newCardAt(c, from, at));
    }
    scheduleOnUI(endLine, which, revision);
  }, [current, camera, change, addJoined, onLineOver, endLine]);
  const onResize = useCallback((handle: ResizeHandle, dx: number, dy: number) => {
    const node = selectedRef.current !== null ? current()?.getNode(selectedRef.current) : undefined;
    if (!node || !holding.current) return;
    const to = resizedBy(node, handle, dx, dy);
    resizing.current = to;
    resizeTo.current?.(to);
  }, [current]);
  /** What came of a lift: lifted until the recording has it; nothing changed, back in its place at once. */
  const endLift = useCallback((lift: number, revision: number | null) => {
    'worklet';
    if (lifts.value === lift) until.value = revision ?? -1;
  }, [lifts, until]);
  const onDrop = useCallback((moved: Rect | null, lift: number) => {
    settled.current = lift;
    holding.current = false;
    edges.current?.setActive(false);
    const id = selectedRef.current;
    const node = id !== null ? current()?.getNode(id) : undefined;
    const to = moved ?? resizing.current;
    const revision = node && to
      ? change(state => (moved ? moveBy(state, node.id, moved.x - node.x, moved.y - node.y) : setFrame(state, node.id, to)))
      : null;
    scheduleOnUI(endLift, lift, revision);
    if (revision === null && node) {
      resizeTo.current?.(node);
      scheduleOnUI(place, {x: node.x, y: node.y, width: node.width, height: node.height}, lift);
    }
  }, [current, change, endLift, place]);

  const follow = useCallback(() => {
    'worklet';
    const what = grabbed.value;
    if (what === null) return;
    const s = camera.scale.value;
    const from = start.value;
    if (isSide(what)) {
      tip.value = {x: (finger.value.x - camera.translateX.value) / s, y: (finger.value.y - camera.translateY.value) / s};
      scheduleOnRN(onLineOver, tip.value.x, tip.value.y);
      return;
    }
    // How far the finger is over the canvas: what it moved, less what the canvas moved under it.
    const dx = (finger.value.dx - (camera.translateX.value - from.tx)) / s;
    const dy = (finger.value.dy - (camera.translateY.value - from.ty)) / s;
    if (what === 'move') {
      const to = inLine({x: from.x + dx, y: from.y + dy, width: from.width, height: from.height}, near.value, ALIGN_REACH / s);
      x.value = from.x + dx + to.dx;
      y.value = from.y + dy + to.dy;
      const where = (g: Guide[]) => g.map(one => ('x' in one ? `x${one.x}` : `y${one.y}`)).join(' ');
      if (to.guides.length > 0 && where(to.guides) !== where(guides.value)) scheduleOnRN(onAligned);
      if (to.guides.length > 0 || guides.value.length > 0) guides.value = to.guides;
    } else {
      scheduleOnRN(onResize, what, dx, dy);
    }
  }, [grabbed, camera, start, finger, x, y, tip, near, guides, onResize, onLineOver, onAligned]);

  const {top, bottom} = insets;
  const dragGesture = useMemo(
    () =>
      Gesture.Pan()
        .minDistance(3)
        .maxPointers(1)
        .onTouchesDown((event, manager) => {
          'worklet';
          const touch = event.allTouches[0];
          if (mouse && touch) {
            const p = pressable.value;
            const k = camera.scale.value;
            const on = pressedAt(p.map, (touch.x - camera.translateX.value) / k, (touch.y - camera.translateY.value) / k, k);
            const card = {x: x.value * k + camera.translateX.value, y: y.value * k + camera.translateY.value, width: width.value * k, height: height.value * k};
            const grab = grabbable.value ? grabAt(card, touch.x, touch.y) : null;
            down.value = {x: touch.x, y: touch.y};
            // The selected card's own corners and dots first, then the card in front there, then the selected one by its middle (a group by its inside).
            if (grab !== null && (grab !== 'move' || on < 0 || on === chosen.value)) {
              under.value = grab;
              scheduleOnRN(onPress, -1, p.version);
              return;
            }
            if (on < 0) {
              under.value = null;
              scheduleOnRN(onPress, -1, p.version);
              manager.fail();
              return;
            }
            under.value = 'move';
            until.value = -1;
            setFrameValues({x, y, width, height}, {x: p.map[on * 5]!, y: p.map[on * 5 + 1]!, width: p.map[on * 5 + 2]!, height: p.map[on * 5 + 3]!});
            scheduleOnRN(onPress, on, p.version);
            return;
          }
          if (!grabbable.value || !touch || event.numberOfTouches > 1) {
            // Not on the selected card: the canvas's own gestures go on at once.
            if (grabbed.value === null) manager.fail();
            return;
          }
          const s = camera.scale.value;
          const card = {x: x.value * s + camera.translateX.value, y: y.value * s + camera.translateY.value, width: width.value * s, height: height.value * s};
          under.value = grabAt(card, touch.x, touch.y);
          down.value = {x: touch.x, y: touch.y};
          if (under.value === null) manager.fail();
        })
        .onStart(() => {
          'worklet';
          click.value = {...click.value, still: false};
          const what = under.value ?? 'move';
          // Not where the last drag ended: the first frame can come before the first move.
          finger.value = {x: down.value.x, y: down.value.y, dx: 0, dy: 0};
          scrolledAt.value = Date.now();
          grabbed.value = what;
          start.value = {...frameOf(lifting.frame), tx: camera.translateX.value, ty: camera.translateY.value};
          near.value = [];
          if (isSide(what)) {
            target.value = null;
            tip.value = {x: (down.value.x - camera.translateX.value) / camera.scale.value, y: (down.value.y - camera.translateY.value) / camera.scale.value};
            lines.value += 1;
            lineFrom.value = frameOf(lifting.frame);
            side.value = what;
            lineUntil.value = Infinity;
          } else {
            lifts.value += 1;
            until.value = Infinity;
            // (withTiming corrupts shared values on react-native-macos.)
            held.value = mouse ? 1 : withTiming(1, {duration: 150});
          }
          scheduleOnRN(onGrab, what);
        })
        .onUpdate(event => {
          'worklet';
          finger.value = {x: event.x, y: event.y, dx: event.x - down.value.x, dy: event.y - down.value.y};
          follow();
        })
        .onEnd(event => {
          'worklet';
          // Where the finger was let go: a quick drag can end past the last move heard of.
          finger.value = {x: event.x, y: event.y, dx: event.x - down.value.x, dy: event.y - down.value.y};
          follow();
        })
        .onFinalize(() => {
          'worklet';
          const what = grabbed.value;
          if (what === null) return;
          grabbed.value = null;
          guides.value = [];
          if (isSide(what)) {
            scheduleOnRN(onLineDrop, what, tip.value, lines.value);
            return;
          }
          held.value = mouse ? 0 : withTiming(0, {duration: 150});
          // Taken over by the system too (a call, a swipe): what the finger did still counts.
          scheduleOnRN(onDrop, what === 'move' ? frameOf(lifting.frame) : null, lifts.value);
        }),
    [grabbable, grabbed, under, down, camera, x, y, width, height, start, finger, scrolledAt, until, held, lifting, lifts, lines, near, guides, side, lineFrom, tip, target, lineUntil, follow, onGrab, onDrop, onLineDrop, mouse, pressable, chosen, onPress, click],
  );

  // A card held at the edge of the screen: the canvas moves along under it. By the clock and not the frame's own time,
  // which on react-native-macos is counted from two different starts.
  const scroll = useFrameCallback(() => {
    'worklet';
    if (grabbed.value === null) return;
    const now = Date.now();
    const ms = Math.max(0, Math.min(50, now - scrolledAt.value));
    scrolledAt.value = now;
    const dx = edgeScroll(finger.value.x, 0, viewport.width, ms);
    const dy = edgeScroll(finger.value.y, top, viewport.height - bottom, ms);
    if (dx === 0 && dy === 0) return;
    camera.translateX.value += dx;
    camera.translateY.value += dy;
    follow();
  }, false);
  edges.current = scroll;

  /** The pointer's shape at a point on screen, by what a drag from there would do. */
  const cursorAt = useCallback((px: number, py: number): ReturnType<typeof cursorFor> => {
    if (!grabbable.value) return 'auto';
    const s = camera.scale.value;
    return cursorFor(grabAt({x: x.value * s + camera.translateX.value, y: y.value * s + camera.translateY.value, width: width.value * s, height: height.value * s}, px, py));
  }, [grabbable, camera, x, y, width, height]);

  return {
    cursorAt,
    /** Marked not `still` as the canvas is dragged. */
    click,
    selection: selected && editable ? {ids, lifting, drawing, writing: isWriting} : null,
    line: editable ? line : null,
    writing,
    onChangeText,
    reader,
    onDrawn,
    onLongPress,
    finishAt,
    editor,
    tapGesture,
    tookTap,
    dragGesture,
  };
}

/** `next`, or the list before when it holds the same strings. */
function useStable(next: string[]): string[] {
  const kept = useRef(next);
  if (kept.current.length !== next.length || next.some((id, i) => id !== kept.current[i])) kept.current = next;
  return kept.current;
}
