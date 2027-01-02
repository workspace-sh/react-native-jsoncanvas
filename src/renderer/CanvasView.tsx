import React, {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {View, Text, Platform, StyleSheet, useColorScheme, useWindowDimensions, type LayoutChangeEvent} from 'react-native';
import {GestureDetector, Gesture} from 'react-native-gesture-handler';
import {useSharedValue, withDecay, cancelAnimation, type SharedValue} from 'react-native-reanimated';
import {scheduleOnRN} from 'react-native-worklets';
import {cardAt, lineAt, webPictures, type CanvasNode, type CanvasEdge, type PicturePath} from '../core';
import {nodeContents} from './nodeContents';
import {cameraActionForResize} from './keepCameraOnResize';
import {fitCamera} from './fitCamera';
import {SkiaCanvasLayer} from './SkiaCanvasLayer';
import {CanvasMinimap, type Insets, type MinimapPosition} from './CanvasMinimap';
import {nodesMatching} from './findNodes';
import {
  jsonCanvasGestureEvents,
  scrollWheelEvents,
  setHoverTracking,
  setContextClickTracking,
  type ContextClickEvent,
  type MouseMovedEvent,
  type ScrollWheelEvent,
  type SmartMagnifyEvent,
} from './NativeScrollWheelView';
import {resolveScheme, getMutedTextColor} from './theme';
import {CanvasProvider} from './CanvasContext';
import {useViewportCulling} from './useViewportCulling';
import type {ImageNames} from './utils/fileNodeLabel';
import {waitingFor, type RemoteImages} from './utils/remoteImages';
import {CanvasKeys, type CanvasKeysHandle} from './editing/CanvasKeys';
import {heldAt, LINE_REACH, type cursorFor} from '../core/hits';
import {useCanvasDocument} from '../core/useCanvasDocument';
import {useCanvasEditing} from './editing/useCanvasEditing';
import {TextEditorLayer} from './editing/TextEditorLayer';
import type {CanvasEditingState, CanvasEditor, CanvasFeedback, CanvasTextEditorProps} from './editing/types';

interface ViewState {
  translateX: number;
  translateY: number;
  scale: number;
}

/** The camera's shared values (CanvasView's onReady): where the canvas is panned to, its zoom, and whether a pinch is under way. */
export interface CanvasCamera {
  translateX: SharedValue<number>;
  translateY: SharedValue<number>;
  scale: SharedValue<number>;
  isPinching: SharedValue<boolean>;
}

interface Props {
  /** Raw JSON string of a .canvas file. */
  content: string;
  /** Directory containing the canvas file, used to resolve relative paths. */
  basePath?: string;
  /**
   * Where each picture kept in files is, for a host that finds them its own
   * way: asked in place of `basePath`, with the `file` of an image's card or a
   * group's `background`. Give a new function when an answer changes, and the
   * canvas is drawn again.
   */
  picturePath?: PicturePath;
  /** Saved view state to restore (pan/zoom position). */
  initialViewState?: ViewState;
  /** Called when the view state changes (for persistence). */
  onViewStateChange?: (state: ViewState) => void;
  /**
   * Called once with control functions the consuming app can use to build
   * its own UI.
   *
   * `leftOverlayWidth` (optional, defaults to 0) compensates for an opaque overlay
   * along the left of the viewport — currently the macOS NSSplitView sidebar.
   * The desktop app reads the live sidebar width on the native side at click
   * time and passes it here per call. CanvasView itself holds NO sidebar
   * state — keeps the gesture pipeline (especially double-tap) immune from
   * sidebar bookkeeping. Mobile / web pass nothing.
   */
  onReady?: (controls: {
    fitToViewport: (leftOverlayWidth?: number, options?: {animated?: boolean}) => void;
    recenter: (leftOverlayWidth?: number) => void;
    /**
     * Returns the user's most recent explicit camera intent. Used by the
     * sidebar-toggle handler to decide whether to re-apply a fit/recenter
     * against the new visible pane, or leave the camera alone (when the
     * user has since panned, pinched, or double-tap-zoomed).
     */
    getLastAction: () => 'fit' | 'recenter' | 'manual';
    /**
     * The camera's own values, for a host that drives it (a benchmark, a
     * guided tour): writing them moves the canvas exactly as a pinch or a
     * pan does. `isPinching` true draws from the recorded picture, as a
     * pinch in progress does.
     */
    camera: CanvasCamera;
    /**
     * Find the nodes whose text holds `query` (a card's text, a file's or
     * link's name, a group's label), in reading order, and show the first.
     * Returns how many there are and which is shown; an empty query clears it.
     */
    find: (query: string) => FindResult;
    /** Show the next (1) or previous (-1) of what `find` found, wrapping round. */
    findStep: (step: 1 | -1) => FindResult;
    /** Adds, writes, deletes and undoes, for the host's own controls. */
    editor: CanvasEditor;
  }) => void;
  /**
   * Maximum gap between taps in the double-tap-to-zoom gesture (ms).
   * On macOS the desktop app reads `NSEvent.doubleClickInterval` (user's
   * Mouse / Trackpad slider) and passes it here so the gesture honours the
   * accessibility setting. On iOS, leave undefined — Touch Accommodations
   * are applied by the OS at the input layer; the library default (500ms)
   * is the right value for the JS-side recogniser.
   */
  doubleTapMaxDelayMs?: number;
  /**
   * Minimap overlay. Either a corner to place it in, or `'hidden'` to omit.
   * Defaults to `'bottom-right'`. The minimap is read-only — touches pass
   * through to the canvas underneath. Sizing is platform-aware (~200×150
   * desktop, ~120×90 touch).
   */
  minimap?: MinimapPosition | 'hidden';
  /**
   * Extra inset (in pt) applied to the minimap when it sits at a
   * `bottom-*` corner. Used by the consumer to clear overlays it has
   * positioned in the same corner (e.g. floating fit/recenter buttons in
   * the mobile app, safe-area insets, etc.). Added *on top* of any
   * platform-default inset (macOS adds 56pt by default for the floating
   * canvas-controls panel).
   */
  minimapBottomInset?: number;
  /**
   * The screen's safe area (notch, home indicator, rounded corners), from
   * the host (e.g. react-native-safe-area-context's `useSafeAreaInsets`).
   * The canvas still draws edge to edge; its controls, the minimap, keep
   * inside it. `minimapBottomInset` is added above the safe area's bottom.
   */
  safeAreaInsets?: Insets;
  /**
   * Live width of a left-edge opaque overlay (e.g. macOS NSSplitView
   * sidebar) as a Reanimated SharedValue. Read by the minimap's derived
   * viewport rectangle so it represents the *visible* canvas pane rather
   * than the full canvas surface (which extends behind the sidebar on
   * macOS). SharedValue rather than a numeric prop so consumers can mutate
   * it without triggering React re-renders. Optional — minimap falls back
   * to 0 (full viewport) when not provided.
   */
  leftOverlayWidth?: SharedValue<number>;
  /**
   * What the minimap sits on, in place of its own drawn background and
   * border: the host's material (a Liquid Glass view on iOS, say), given the
   * minimap's size and drawn behind its content, clipped to its corners.
   */
  minimapBackground?: (size: {width: number; height: number}) => React.ReactNode;
  /** The minimap's corner radius, in points (6 by default): its background's, drawn or the host's. */
  minimapCornerRadius?: number;
  /**
   * The minimap's size, in points, for a canvas wider than it's tall (160×120
   * by default); turned upright for a taller one.
   */
  minimapSize?: {width: number; height: number};
  /**
   * Whether an image file node shows its file name in its card (`'always'`)
   * or only when revealed (`'onReveal'`, the default): hovering on the Mac,
   * a long-press on a touch screen. The image already says what it is.
   */
  imageNames?: ImageNames;
  /**
   * Pictures the canvas names by a web address: whether each may be loaded,
   * and how to ask. Until one may, its card says so, and a tap on it asks.
   * Without this, none is loaded.
   */
  remoteImages?: RemoteImages;
  /**
   * A node was long-pressed (touch screens): where a host shows its own menu
   * for the node (the system's context menu on iOS, with
   * `CanvasNodePreview` lifted from `frame`), and its own feedback (a
   * haptic). With a host's menu, the canvas doesn't reveal an image's name
   * itself: the menu says it. Without one, a long-press reveals the name.
   */
  onNodeLongPress?: (node: CanvasNode, press: NodeLongPress) => void;
  /**
   * A node was right-clicked or Control-clicked (the Mac): where a host
   * shows its own context menu for the node, told as `onNodeLongPress` is.
   * A click on empty canvas, or over the left overlay, reports nothing. A
   * host with its own `ScrollWheelBridge` sends the clicks itself, as
   * `onContextClick` in the canvas's coordinates; otherwise the library's
   * bridge watches the window for them.
   */
  onNodeContextMenu?: (node: CanvasNode, press: NodeLongPress) => void;
  /** As `onNodeContextMenu`, for a line, in a canvas that can be edited: it's selected. */
  onLineContextMenu?: (line: CanvasEdge, at: {x: number; y: number}) => void;
  /** As `onNodeContextMenu`, for empty canvas, in one that can be edited: where a new card can go (`editor.add` takes the point). */
  onCanvasContextMenu?: (at: {x: number; y: number}) => void;
  /** A card that isn't text was double-clicked, in a canvas that can be edited (the Mac): a host opens its file, or names the group. */
  onNodeOpen?: (node: CanvasNode) => void;
  /**
   * A card was tapped, or clicked on the Mac, in a canvas that's only read:
   * a host opens what it points to. It's told at once, so return true when
   * something was done: a second tap soon after is then neither another
   * press nor a double-tap to zoom.
   */
  onNodePress?: (node: CanvasNode) => boolean;
  /**
   * A strip along the view's left edge, in points, where a drag doesn't pan
   * the canvas but is left to the system: iOS's swipe back, when the canvas
   * is a screen in a navigation stack. Taps and pinches there still reach
   * the canvas. Defaults to 0 (the canvas pans from anywhere).
   */
  systemEdge?: number;
  /**
   * Kept clear above and below the content when it's fitted (on opening, and
   * by Fit), in points: the content stays centred down the whole view, and no
   * nearer its top or bottom than this. A host whose bar sits over the
   * canvas's top passes the bar's height. Defaults to 0.
   */
  fitMargin?: number;
  /**
   * Which canvas this is, for a host whose `content` can change while it's
   * open: edited here, or on another device. The camera is fitted once to
   * each canvas, and stays while this does. Without it, every new `content`
   * is another canvas.
   */
  documentId?: string;
  /**
   * The canvas can be edited: a tap selects a card, a drag on it moves it
   * (on its corners, resizes it), a tap on it again writes in it, and a long
   * press on empty canvas adds a card. On the Mac a press selects a card and
   * a drag from it moves it, a double-click writes in it, or adds a card on
   * empty canvas, and the keyboard does what it does elsewhere: Delete,
   * Return, Escape, the arrows, ⌘D. Everything else is as without it.
   * Off by default, and off for a file that can't be written to: then
   * nothing can be selected.
   */
  editable?: boolean;
  /** The canvas was edited: the whole `.canvas` file, to save. Give it back as `content` once it is. */
  onChange?: (content: string) => void;
  /** What's selected, whether it's written in, and what can be undone: for the host's controls. */
  onEditingChange?: (state: CanvasEditingState) => void;
  /** Something happened under the finger: for the host's haptics. */
  onFeedback?: (what: CanvasFeedback) => void;
  /** The host's own editor for a card's text; without one, a plain field. */
  renderTextEditor?: (editor: CanvasTextEditorProps) => React.ReactNode;
  /** What the host's bars cover at the top and bottom, in points (above the keyboard, while there is one): cards aren't added or written in under them. */
  editingInsets?: {top: number; bottom: number};
  /** The selected card's outline. The system's blue by default. */
  selectionColor?: string;
}

const NO_INSETS = {top: 0, bottom: 0};

/** A long-press on a node, as `onNodeLongPress` tells a host. */
export interface NodeLongPress {
  /** Where the press was, in the view's coordinates. */
  at: {x: number; y: number};
  /** The node's card as it's drawn now, in the view's coordinates: where a menu's preview lifts from. */
  frame: {x: number; y: number; width: number; height: number};
  /** What a preview of the node draws: the node and, for a group, everything inside it, with the edges between them. */
  contents: {nodes: CanvasNode[]; edges: CanvasEdge[]};
  /** The view's size: what of `frame` is on screen, for a menu anchored to the card. */
  viewport: {width: number; height: number};
}

/** What a search of the canvas found: how many, and which of them is shown (-1 when none). */
export interface FindResult {
  count: number;
  index: number;
}

const MIN_SCALE = 0.1; // 0.1 default
const MAX_SCALE = 6.0; // 3.0 default
const PINCH_DRIFT_DEADZONE = 10; // screen pixels
const PINCH_NOOP_THRESHOLD = 0.02; // 2% scale change
/** How long a press is held before it reveals a node's name (iOS's own context-menu delay is about this). */
const LONG_PRESS_MS = 450;
/** A pan starting this soon after a pinch ends is its leftover finger: no momentum on release. */
const PAN_AFTER_PINCH_MS = 400;
const PINCH_FOCAL_DELTA_CAP = 30; // max per-frame focal point shift (screen pixels)

// Double-tap zoom-to-node tuning.
// Soft cap on scale so tiny stencils (100×100) don't shoot to MAX_SCALE = 6×
// and feel disorienting. 3× is enough to dominate the viewport without warp.
const NODE_FIT_SOFT_MAX_SCALE = 3.0;
const NODE_FIT_PADDING = 32; // screen-space px around the fitted node
const DOUBLE_TAP_MAX_DISTANCE = 10; // px movement before tap is rejected
// Camera-button animation duration (fit / recenter / zoom-to-node). Driven by
// a manual useFrameCallback interpolator (#141, #146) — withTiming and
// withSpring both corrupt shared values to ~10^16 on Fabric +
// react-native-macos, so we sidestep the reanimated animation queue entirely
// by writing tx/ty/scale per frame on the UI thread. Same pattern that pinch
// uses (direct shared-value writes from a worklet) — proven safe.
const CAMERA_ANIM_DURATION_MS = 300;
/** How many frames an animation waits for the last gesture's "stop" to be taken back, before it takes it for a new one. */
const CAMERA_ANIM_WAIT_FRAMES = 10;
// Per-tap hold and inter-tap gap are NOT tightened from RNGH defaults
// (500ms / 500ms). On macOS the inter-tap gap is overridden via the
// `doubleTapMaxDelayMs` prop, which the desktop app sources from
// `NSEvent.doubleClickInterval` so it tracks the user's accessibility
// setting. On iOS the library default is correct — the OS pre-filters input
// for Touch Accommodations before events reach the recogniser.

/**
 * Main infinite canvas component.
 *
 * A single Skia Canvas renders all content (cards, edges, text, images) inside
 * a Group with a camera matrix driven by Reanimated shared values. Gestures
 * update the shared values on the UI thread — zero React re-renders during
 * pan/zoom. Content re-renders as vectors at every zoom level.
 *
 * The Canvas must NOT be remounted on file switch (react-native-macos has a
 * Metal surface lifecycle bug where repeated unmount/mount cycles eventually
 * break rendering). Content changes flow through React reconciliation via
 * useMemo/useLayoutEffect on the content prop.
 */
export function CanvasView({content, basePath, picturePath, initialViewState, onViewStateChange, onReady, doubleTapMaxDelayMs, minimap = 'bottom-right', minimapBottomInset = 0, safeAreaInsets, leftOverlayWidth, minimapBackground, minimapCornerRadius, minimapSize, imageNames = 'onReveal', remoteImages, onNodeLongPress, onNodeContextMenu, onLineContextMenu, onCanvasContextMenu, onNodeOpen, onNodePress, systemEdge = 0, fitMargin = 0, documentId, editable = false, onChange, onEditingChange, onFeedback, renderTextEditor, editingInsets = NO_INSETS, selectionColor = '#0A84FF'}: Props) {
  // `useWindowDimensions` returns the whole application window — on desktop
  // that includes the sidebar pane that sits to the left of the canvas
  // viewport. Computing "centre" against full-window dimensions lands the
  // camera off by half the sidebar width, which is the user-visible "the
  // canvas got lost when I clicked recenter" symptom (#135).
  //
  // Capture the canvas viewport's actual rendered size via onLayout
  // instead. Fall back to window dimensions until the first layout pass
  // settles so initial render isn't NaN-shaped.
  const {width: windowWidth, height: windowHeight} = useWindowDimensions();
  const [layoutSize, setLayoutSize] = useState<{width: number; height: number} | null>(null);
  const viewportWidth = layoutSize?.width ?? windowWidth;
  const viewportHeight = layoutSize?.height ?? windowHeight;
  // Window-relative origin of the canvas pane. Captured on every layout via
  // `View.measureInWindow`. Used by the macOS `onSmartMagnify` listener
  // below — `NSEvent.smartMagnify` deliveries are window-global, but the
  // hit-test math operates in canvas-local space, so we subtract this
  // origin before world-coord conversion. For a full-window canvas the
  // origin is (0, 0); for a host with a sidebar or other left/top chrome
  // the canvas pane sits past it, and without this subtraction taps land
  // off-by-chrome-width and miss every node.
  const canvasViewRef = useRef<React.ComponentRef<typeof View>>(null);
  const canvasOriginRef = useRef({x: 0, y: 0, width: 0, height: 0});
  const onLayout = useCallback((event: LayoutChangeEvent) => {
    const {width, height} = event.nativeEvent.layout;
    setLayoutSize(prev =>
      prev && prev.width === width && prev.height === height ? prev : {width, height},
    );
    // `measureInWindow` resolves async on the next layout pass. Storing
    // into a ref (not state) so it doesn't trigger a re-render — only the
    // smartMagnify and mouseMoved listeners read it, at event-fire time.
    canvasViewRef.current?.measureInWindow((x, y, w, h) => {
      canvasOriginRef.current = {x, y, width: w, height: h};
    });
  }, []);

  // Image file node under the pointer, or null (macOS hover — #49). The ref
  // shadows the state so the high-frequency `onMouseMoved` listener can
  // compare against the current value without re-subscribing on every change.
  const [hoveredFileNodeId, setHoveredFileNodeId] = useState<string | null>(null);
  const hoveredFileNodeIdRef = useRef<string | null>(null);

  const colorScheme = resolveScheme(useColorScheme());
  const translateX = useSharedValue(0);
  const translateY = useSharedValue(0);
  const scale = useSharedValue(1);

  const prevTranslateX = useSharedValue(0);
  const prevTranslateY = useSharedValue(0);
  const pinchStartScale = useSharedValue(1);
  const pinchStartTx = useSharedValue(0);
  const pinchStartTy = useSharedValue(0);
  const pinchStartFocalX = useSharedValue(0);
  const pinchStartFocalY = useSharedValue(0);
  const prevFocalX = useSharedValue(0);
  const prevFocalY = useSharedValue(0);
  // The pinch's own scale when the current two-finger stretch began, and how
  // many fingers the last update had: a pinch is started afresh from where
  // the camera is whenever two fingers are down again.
  const pinchScaleBase = useSharedValue(1);
  const pinchPointers = useSharedValue(0);
  // When the last pinch ended (ms), and whether the current pan began during
  // or just after one: the finger left on the screen when a pinch ends is a
  // pan, and its release mustn't fling the canvas.
  const pinchEndedAt = useSharedValue(-Infinity);
  const panFromPinch = useSharedValue(false);
  // Whether the pan is paused for a pinch: a pan that began with the first
  // finger keeps tracking it when a second lands (iOS ignores the extra
  // finger rather than ending the pan), so without the pause the pan and the
  // pinch both moved the camera every frame, each undoing the other.
  const panPaused = useSharedValue(false);
  const isPinching = useSharedValue(false);

  // Camera-animation interrupt flag (#141, #146). Pinch / pan worklets set
  // this to true on onStart so the JS-thread animation tick bails — gestures
  // take over from wherever the camera currently is, no fighting writes.
  // The animation tick clears it back to false on next start.
  const animCancelled = useSharedValue(false);

  // True for the duration of a fit / recenter / zoom-to-node tween. Read by
  // SkiaCanvasLayer to reveal the Picture overlay during the animation
  // (#35) — the live Skia tree under it stops being the rendering source
  // of truth for those ~300ms, so per-frame node re-paint at the
  // interpolated scale stops dominating the GPU. Mirror of `isPinching`'s
  // role for the pinch gesture; OR'd together in SkiaCanvasLayer.
  const isCameraAnimating = useSharedValue(false);

  // Tracks the user's last explicit camera intent so the desktop sidebar
  // toggle can preserve it (e.g. "I just clicked fit; toggling the sidebar
  // should keep me fit"). 'manual' covers pan, pinch, scroll-wheel, and
  // double-tap — toggle leaves the camera alone in those cases.
  const lastActionRef = useRef<'fit' | 'recenter' | 'manual'>('manual');
  // Stable setter exposed to worklets via scheduleOnRN.
  const setLastAction = useCallback((action: 'fit' | 'recenter' | 'manual') => {
    lastActionRef.current = action;
  }, []);

  const doc = useCanvasDocument(content, documentId, onChange);
  const {state: canvasState, document: canvasDocument, opened, revision} = doc;

  // Z-ordered: groups first (behind), then non-groups, preserving document order
  const allNodes = useMemo<CanvasNode[]>(() => {
    const nodes = canvasDocument?.nodes ?? [];
    const groups = nodes.filter(n => n.type === 'group');
    const others = nodes.filter(n => n.type !== 'group');
    return [...groups, ...others];
  }, [canvasDocument]);

  const allEdges = useMemo<CanvasEdge[]>(
    () => canvasDocument?.edges ?? [],
    [canvasDocument],
  );

  const nodeMap = useMemo(() => {
    const map = new Map<string, CanvasNode>();
    for (const node of allNodes) {
      map.set(node.id, node);
    }
    return map;
  }, [allNodes]);

  // Calculate world-space bounds for initial fit-to-viewport positioning.
  const bounds = useMemo(() => {
    if (allNodes.length === 0) return {x: 0, y: 0, width: 0, height: 0};
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const node of allNodes) {
      minX = Math.min(minX, node.x);
      minY = Math.min(minY, node.y);
      maxX = Math.max(maxX, node.x + node.width);
      maxY = Math.max(maxY, node.y + node.height);
    }
    const padding = 50;
    return {
      x: minX - padding,
      y: minY - padding,
      width: maxX - minX + padding * 2,
      height: maxY - minY + padding * 2,
    };
  }, [allNodes]);

  // Capture screen dimensions at file-open time so sidebar toggle doesn't reset camera.
  const initialScreenRef = useRef({w: viewportWidth, h: viewportHeight});
  // Track which canvas we've already fitted so re-renders triggered by
  // layoutSize updates (e.g. sidebar toggle) or by edits don't reset the camera.
  const fittedRef = useRef<number | null>(null);

  useLayoutEffect(() => {
    // An empty canvas has nothing to show, unless it's to be drawn on: then it
    // opens on its middle, and the first card doesn't move the camera.
    if (allNodes.length === 0 && !editable) return;
    // Defer until the canvas viewport has been measured. On first file open
    // layoutSize is null until onLayout fires, and falling back to window
    // dimensions here would centre against the wrong rectangle.
    if (!layoutSize) return;
    // Already fitted for this canvas — a layoutSize change (sidebar toggle,
    // window resize) shouldn't re-snap the camera.
    if (fittedRef.current === opened) return;

    // Snapshot current viewport dimensions for this file open
    initialScreenRef.current = {w: layoutSize.width, h: layoutSize.height};

    let tx: number;
    let ty: number;
    let s: number;

    if (initialViewState) {
      // Restore saved view state
      tx = initialViewState.translateX;
      ty = initialViewState.translateY;
      s = initialViewState.scale;
    } else {
      // Opened as Fit leaves it: the same fit, and a fit a resize keeps.
      ({tx, ty, s} = fitCamera(
        {width: initialScreenRef.current.w, height: initialScreenRef.current.h, left: leftOverlayWidth?.value ?? 0, margin: fitMargin},
        bounds,
        {min: MIN_SCALE, max: MAX_SCALE},
      ));
      lastActionRef.current = 'fit';
    }

    scale.value = s;
    translateX.value = tx;
    translateY.value = ty;
    prevTranslateX.value = tx;
    prevTranslateY.value = ty;
    pinchStartScale.value = s;
    pinchStartTx.value = tx;
    pinchStartTy.value = ty;

    // Sync culling bounds so first render has correct visible set
    updateBounds(tx, ty, s);
    fittedRef.current = opened;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened, layoutSize, allNodes.length === 0 && !editable]);

  // Debounced persistence of view state
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Where the camera goes back to once the text being written is done: the reader's place, not the writing's. */
  const writingBack = useRef<{tx: number; ty: number; s: number} | null>(null);
  /**
   * Keeps where the camera is, or `at`, where it was just put from here. Read
   * back while the UI thread is busy (a keyboard coming or going), a shared
   * value is still what it was before.
   */
  const saveViewState = useCallback((at?: {tx: number; ty: number; s: number}) => {
    if (!onViewStateChange) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      const {tx, ty, s} = writingBack.current ?? at ?? {tx: translateX.value, ty: translateY.value, s: scale.value};
      onViewStateChange({translateX: tx, translateY: ty, scale: s});
    }, 300);
  }, [onViewStateChange, translateX, translateY, scale]);

  // Camera animation interpolator (#141, #146).
  //
  // Drives interpolation from the JS thread via requestAnimationFrame and
  // writes shared values from JS — exactly the same write pattern that
  // fit/recenter used pre-animation (proven stable across the entire prior
  // session). Avoids reanimated's animation queue entirely; that queue
  // corrupts shared values to ~10^16 on Fabric + react-native-macos for both
  // withTiming and withSpring (#140, #142). useFrameCallback was the obvious
  // alternative but exhibits the same fingerprint on this stack — first call
  // doesn't render, subsequent calls land at target instantly. JS-RAF is the
  // dumb-and-reliable path: ~18 bridge crossings over a 300ms animation,
  // perf-irrelevant for one-shot button-press animations.
  const animFrameRef = useRef<number | null>(null);
  /** What waits for the move in hand to be over. */
  const animEndRef = useRef<(() => void) | null>(null);

  const cancelCameraAnim = useCallback(() => {
    if (animFrameRef.current != null) {
      cancelAnimationFrame(animFrameRef.current);
      animFrameRef.current = null;
    }
    // Clear here too so any external teardown (unmount, or a hypothetical
    // future caller) leaves no dangling animation state. animateCamera
    // re-sets to true immediately after calling this, so the in-flight
    // re-click flow is unaffected.
    isCameraAnimating.value = false;
    const ended = animEndRef.current;
    animEndRef.current = null;
    ended?.();
  }, [isCameraAnimating]);

  // `onEnd` is called once, when the camera is there or has been stopped on
  // its way: what waits for it must never wait for good.
  const animateCamera = useCallback((toTx: number, toTy: number, toScale: number, durationMs: number = CAMERA_ANIM_DURATION_MS, onEnd?: () => void) => {
    cancelCameraAnim();
    animEndRef.current = onEnd ?? null;
    animCancelled.value = false;
    // Reveal the Picture overlay for the duration of this tween (#35).
    // Cleared in every exit path below: cancel (gesture takeover) AND
    // natural completion (t >= 1). Mid-animation re-click also clears
    // briefly through cancelCameraAnim → re-set here, but since both
    // transitions happen in the same frame Skia sees a continuous true.
    isCameraAnimating.value = true;
    // Capture current rendered values as start so a re-click mid-animation
    // eases from wherever the camera actually is, not from the previous start.
    const startTx = translateX.value;
    const startTy = translateY.value;
    const startScale = scale.value;
    let startTime = Date.now();
    // The flag above is lowered on the UI thread, a moment after it's asked
    // here. Until it's seen down, it's the last gesture's and not a new one's:
    // taken for a new one, Fit straight after a drag did nothing.
    let waited = 0;
    let started = false;

    const tick = () => {
      if (!started && animCancelled.value && waited < CAMERA_ANIM_WAIT_FRAMES) {
        waited++;
        startTime = Date.now();
        animFrameRef.current = requestAnimationFrame(tick);
        return;
      }
      started = true;
      // Worklet-set cancel flag from pinch / pan onStart. Interrupts the
      // animation so the gesture takes over from the visible position.
      if (animCancelled.value) {
        cancelCameraAnim();
        return;
      }
      const elapsed = Date.now() - startTime;
      const t = Math.min(1, elapsed / durationMs);
      // easeOutCubic: starts fast, decelerates to a soft landing.
      const eased = 1 - Math.pow(1 - t, 3);
      // The last frame writes the target itself: `start + (to - start)` can
      // round past it (0.5 + (0.1 - 0.5) is 0.0999…), which at the smallest
      // zoom lands under the overview scale and hides every card's text.
      translateX.value = t < 1 ? startTx + (toTx - startTx) * eased : toTx;
      translateY.value = t < 1 ? startTy + (toTy - startTy) * eased : toTy;
      scale.value = t < 1 ? startScale + (toScale - startScale) * eased : toScale;
      if (t < 1) {
        animFrameRef.current = requestAnimationFrame(tick);
      } else {
        animFrameRef.current = null;
        isCameraAnimating.value = false;
        // Refresh the culled visible set against the final camera state.
        // `useViewportCulling`'s dead-zone reaction is suppressed for the
        // duration of the tween (`isCameraAnimating` short-circuits it),
        // so without this call the visible set would still reflect the
        // pre-animation viewport until the next gesture nudge crosses
        // the dead-zone threshold.
        updateBounds(toTx, toTy, toScale);
        saveViewState({tx: toTx, ty: toTy, s: toScale});
        cancelCameraAnim();
      }
    };
    animFrameRef.current = requestAnimationFrame(tick);
    // `updateBounds` declared in render order below; captured lazily by
    // the rAF closure, same trick as the initial-fit useLayoutEffect (#300).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [translateX, translateY, scale, animCancelled, isCameraAnimating, cancelCameraAnim, saveViewState]);

  useEffect(() => () => cancelCameraAnim(), [cancelCameraAnim]);

  // Fit all content to the visible canvas pane.
  //
  // `leftOverlayWidth` (defaults to 0) carves out an opaque-overlay area along the
  // left edge — desktop passes the live macOS sidebar width here. Centring
  // targets the visible-pane centre `(leftOverlayWidth + visibleW / 2)`, not the
  // full-pane centre. Take the smaller of the two axis ratios so neither
  // dimension overflows. Clamp only to [MIN_SCALE, MAX_SCALE]; no artificial
  // floor or 1.0 ceiling — fit means fit.
  //
  // `leftOverlayWidth` is a *parameter*, not a closure value: deps stay identical
  // to the original (`[viewportWidth, viewportHeight, bounds, animateCamera]`)
  // so callback identity is stable. Anything that depends on this callback
  // (handleDoubleTap, tapGesture) does NOT recompose when the sidebar
  // changes. That's load-bearing for #154 — earlier attempts that put
  // sidebar state in deps regressed double-tap.
  const fitToViewport = useCallback((leftOverlayWidth: number = 0, options?: {animated?: boolean}) => {
    lastActionRef.current = 'fit';
    const {tx, ty, s} = fitCamera(
      {width: viewportWidth, height: viewportHeight, left: leftOverlayWidth, margin: fitMargin},
      bounds,
      {min: MIN_SCALE, max: MAX_SCALE},
    );
    if (options?.animated === false) {
      // Straight there, as opening does.
      cancelCameraAnim();
      translateX.value = tx;
      translateY.value = ty;
      scale.value = s;
      prevTranslateX.value = tx;
      prevTranslateY.value = ty;
      updateBounds(tx, ty, s);
      saveViewState({tx, ty, s});
      return;
    }
    animateCamera(tx, ty, s);
    // `updateBounds` is declared below; read when called, as animateCamera does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewportWidth, viewportHeight, bounds, animateCamera, fitMargin, cancelCameraAnim, saveViewState]);

  // Zoom to fit a single node in the viewport with a small screen-space
  // padding. Soft-capped at NODE_FIT_SOFT_MAX_SCALE so tiny stencils don't
  // overshoot to MAX_SCALE.
  //
  // `leftOverlayWidth` mirrors `fitToViewport`: on macOS the desktop sidebar overlays
  // the canvas, so centring the node against the full viewport leaves it
  // under the sidebar. Caller (handleDoubleTap) reads the live sidebar width
  // from `leftOverlayWidth` and passes it here per call. Kept as a parameter, not
  // a closure dep, to preserve callback identity — see the matching
  // discussion above `fitToViewport`.
  const zoomToNode = useCallback((node: CanvasNode, leftOverlayWidth: number = 0) => {
    const sw = viewportWidth;
    const sh = viewportHeight;
    const visibleW = Math.max(1, sw - leftOverlayWidth);
    const centreX = leftOverlayWidth + visibleW / 2;
    const fitW = Math.max(1, visibleW - NODE_FIT_PADDING * 2);
    const fitH = Math.max(1, sh - NODE_FIT_PADDING * 2);
    const s = Math.max(
      MIN_SCALE,
      Math.min(NODE_FIT_SOFT_MAX_SCALE, Math.min(fitW / node.width, fitH / node.height)),
    );
    const tx = centreX - (node.x + node.width / 2) * s;
    const ty = sh / 2 - (node.y + node.height / 2) * s;
    animateCamera(tx, ty, s);
  }, [viewportWidth, viewportHeight, animateCamera]);

  const cameraMoved = useCallback(() => {
    lastActionRef.current = 'manual';
  }, []);
  const moveCamera = useCallback(
    (tx: number, ty: number, s: number, onEnd?: () => void) => animateCamera(tx, ty, s, CAMERA_ANIM_DURATION_MS, onEnd),
    [animateCamera],
  );
  const camera = useMemo(
    () => ({translateX, translateY, scale}),
    [translateX, translateY, scale],
  );
  const viewport = useMemo(() => ({width: viewportWidth, height: viewportHeight}), [viewportWidth, viewportHeight]);
  const leftInset = useCallback(() => leftOverlayWidth?.value ?? 0, [leftOverlayWidth]);
  const placeKept = useCallback(() => saveViewState(), [saveViewState]);
  const keys = useRef<CanvasKeysHandle>(null);
  const onPressed = useCallback(() => keys.current?.focus(), []);
  // A picture that waits to be loaded takes the tap itself: it asks for it.
  const pressNode = useCallback(
    (node: CanvasNode) => !(remoteImages?.ask && node.type === 'file' && waitingFor(node, remoteImages) !== null) && (onNodePress?.(node) ?? false),
    [remoteImages, onNodePress],
  );
  const editing = useCanvasEditing({
    editable: editable && canvasState !== null, doc, camera, viewport, minScale: MIN_SCALE, insets: editingInsets,
    animateCamera: moveCamera, cameraMoved, onEditingChange, onFeedback,
    mouse: Platform.OS === 'macos', doubleClickMs: doubleTapMaxDelayMs ?? 500, leftInset, placeKept, onNodeOpen, onNodePress: pressNode, onPressed,
  });
  const editorRef = useRef(editing.editor);
  editorRef.current = editing.editor;
  writingBack.current = editing.writing?.back ?? null;

  // Toggle state: which node we last zoomed into. Re-tapping the same node
  // returns to fit-all; tapping a different node zooms there.
  const lastZoomedNodeId = useRef<string | null>(null);
  /** Where the camera was before a double-tap zoomed to a node: a second double-tap goes back there. */
  const beforeZoom = useRef<{tx: number; ty: number; s: number} | null>(null);

  const handleDoubleTap = useCallback((wx: number, wy: number) => {
    // Don't fight an in-flight pinch
    if (isPinching.value) return;

    const hits = canvasState?.hitTest(wx, wy) ?? [];
    // Smallest-area-wins: prefer the inner node when stacked inside a group.
    // Known weakness documented in #128 (zoomed-out group fills viewport ⇒
    // double-tap picks tiny child). Accepted; revisit if it bites in practice.
    const hit = hits.length > 0
      ? hits.reduce((a, b) => (a.width * a.height < b.width * b.height ? a : b))
      : null;

    // Read the live sidebar width once per tap so both the zoom-in and the
    // toggle-back-to-fit branches centre against the visible pane (#165).
    // `leftOverlayWidth` is a stable SharedValue ref — adding it to deps doesn't
    // recompose this callback.
    const inset = leftOverlayWidth?.value ?? 0;

    if (!hit || lastZoomedNodeId.current === hit.id) {
      // Back to where the reader was before zooming in, as a second
      // double-tap does in Photos or Maps. It used to fit the whole canvas,
      // which on a small canvas looked the same (opened fitted) but on a
      // large one landed somewhere else. With nothing to go back to, fit.
      const back = beforeZoom.current;
      beforeZoom.current = null;
      lastZoomedNodeId.current = null;
      if (back) {
        animateCamera(back.tx, back.ty, back.s);
        lastActionRef.current = 'manual';
        return;
      }
      fitToViewport(inset);
      // Double-tap is a manual / focal interaction — sidebar toggle should
      // leave the camera alone afterwards. fitToViewport set lastAction to
      // 'fit' inside its body; override here.
      lastActionRef.current = 'manual';
      return;
    }

    // Kept from the first zoom only: tapping from one node to the next still
    // goes back to where the reader began.
    if (lastZoomedNodeId.current === null) {
      beforeZoom.current = {tx: translateX.value, ty: translateY.value, s: scale.value};
    }
    zoomToNode(hit, inset);
    lastZoomedNodeId.current = hit.id;
    lastActionRef.current = 'manual';
  }, [canvasState, fitToViewport, zoomToNode, animateCamera, isPinching, leftOverlayWidth, translateX, translateY, scale]);

  // Recenter content at current zoom level, against the visible canvas pane.
  // See `fitToViewport` for the leftOverlayWidth rationale.
  const recenter = useCallback((leftOverlayWidth: number = 0) => {
    lastActionRef.current = 'recenter';
    const sw = viewportWidth;
    const sh = viewportHeight;
    const s = scale.value;
    const visibleW = Math.max(1, sw - leftOverlayWidth);
    const centreX = leftOverlayWidth + visibleW / 2;

    if (bounds.width <= 0 || bounds.height <= 0) {
      animateCamera(centreX, sh / 2, s);
      return;
    }

    const tx = centreX - (bounds.x + bounds.width / 2) * s;
    const ty = sh / 2 - (bounds.y + bounds.height / 2) * s;
    animateCamera(tx, ty, s);
  }, [viewportWidth, viewportHeight, bounds, scale, animateCamera]);

  // Expose controls to consuming app via stable refs
  const fitRef = useRef(fitToViewport);
  const recenterRef = useRef(recenter);
  fitRef.current = fitToViewport;
  recenterRef.current = recenter;

  // A search of the canvas: what it found, and which is shown. Showing one is
  // the camera's own zoom-to-node, so the reader can pan away and step back.
  const found = useRef<{nodes: CanvasNode[]; index: number}>({nodes: [], index: -1});
  const showFound = useRef((_node: CanvasNode) => {});
  showFound.current = (node: CanvasNode) => {
    lastActionRef.current = 'manual';
    zoomToNode(node, leftOverlayWidth?.value ?? 0);
  };
  const nodesNow = useRef<CanvasNode[]>([]);
  nodesNow.current = canvasState?.document.nodes ?? [];
  const find = useCallback((query: string): FindResult => {
    const nodes = nodesMatching(nodesNow.current, query);
    found.current = {nodes, index: nodes.length > 0 ? 0 : -1};
    if (nodes[0]) showFound.current(nodes[0]);
    return {count: nodes.length, index: found.current.index};
  }, []);
  const findStep = useCallback((step: 1 | -1): FindResult => {
    const {nodes, index} = found.current;
    if (nodes.length === 0) return {count: 0, index: -1};
    const next = (index + step + nodes.length) % nodes.length;
    found.current = {nodes, index: next};
    showFound.current(nodes[next]!);
    return {count: nodes.length, index: next};
  }, []);

  // A fit or a recentre survives a resize.
  //
  // The camera is computed against the viewport, so a canvas that was fitted
  // stops being fitted the moment the viewport changes: full screen, a window
  // resize, a rotation. Whatever was last asked for is re-applied; after a pan,
  // pinch or scroll the camera is the reader's and is left alone.
  const lastSizeRef = useRef<{width: number; height: number} | null>(null);
  useEffect(() => {
    if (layoutSize === null) return;
    const previous = lastSizeRef.current;
    lastSizeRef.current = layoutSize;
    const action = cameraActionForResize(previous, layoutSize, lastActionRef.current);
    // A shared value, so it is read at the moment of re-applying rather than
    // captured: the host mutates it as its sidebar moves, without re-rendering.
    const inset = leftOverlayWidth?.value ?? 0;
    if (action === 'fit') fitRef.current(inset);
    if (action === 'recenter') recenterRef.current(inset);
  }, [layoutSize, leftOverlayWidth]);

  useEffect(() => {
    onReady?.({
      fitToViewport: (leftOverlayWidth?: number, options?: {animated?: boolean}) => fitRef.current(leftOverlayWidth, options),
      recenter: (leftOverlayWidth?: number) => recenterRef.current(leftOverlayWidth),
      getLastAction: () => lastActionRef.current,
      camera: {translateX, translateY, scale, isPinching},
      find,
      findStep,
      editor: {
        addTextCard: at => editorRef.current.addTextCard(at),
        add: (card, size, at) => editorRef.current.add(card, size, at),
        change: (id, to) => editorRef.current.change(id, to),
        name: (id, name) => editorRef.current.name(id, name),
        write: id => editorRef.current.write(id),
        finishWriting: () => editorRef.current.finishWriting(),
        changeLine: (to, id) => editorRef.current.changeLine(to, id),
        color: (color, id) => editorRef.current.color(color, id),
        bringToFront: id => editorRef.current.bringToFront(id),
        sendToBack: id => editorRef.current.sendToBack(id),
        duplicate: id => editorRef.current.duplicate(id),
        remove: id => editorRef.current.remove(id),
        select: id => editorRef.current.select(id),
        selectLine: id => editorRef.current.selectLine(id),
        nudge: (dx, dy) => editorRef.current.nudge(dx, dy),
        undo: () => editorRef.current.undo(),
        redo: () => editorRef.current.redo(),
      },
    });
    // Only call onReady once per mount — callbacks update via refs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Two-finger trackpad scroll to pan (macOS).
  //
  // Prefer a consumer-supplied `ScrollWheelBridge` (Workspace ships one
  // scoped to its canvas NSView) when present; otherwise fall back to the
  // library's own gesture bridge which monitors `NSEvent.scrollWheel`
  // window-globally. See `NativeScrollWheelView.tsx`.
  useEffect(() => {
    const source = scrollWheelEvents ?? jsonCanvasGestureEvents;
    if (!source) return;
    const sub = source.addListener(
      'onScrollWheel',
      (raw: unknown) => {
        const event = raw as ScrollWheelEvent;
        translateX.value += event.deltaX;
        translateY.value += event.deltaY;
        // Trackpad scroll is a manual gesture — sidebar toggle should not
        // snap the camera back after the user has navigated.
        lastActionRef.current = 'manual';
        saveViewState();
      },
    );
    return () => sub.remove();
  }, [translateX, translateY, saveViewState]);

  // macOS trackpad two-finger double-tap — Safari's "Smart Zoom".
  //
  // RNGH's Gesture.Tap can't see trackpad multi-finger taps on
  // RNGH-macos — diagnostics in workspace-sh/workspace#183 confirmed
  // every trackpad tap arrives as a single-pointer event, so
  // `minPointers(2)` would silently never fire. We bypass RNGH via a
  // native AppKit event stream.
  //
  // Source preference (mirrors the scroll-wheel path):
  //
  //   1. Consumer-shipped `ScrollWheelBridge` if present (Workspace's
  //      `apps/desktop` has one — NSView-scoped, so its coords are
  //      view-local with sidebar-overlay avoidance baked in at the
  //      AppKit layer; the canvas never sees taps that hit the sidebar).
  //   2. Library's `WorkspaceJsonCanvasGesture` otherwise (autolinked
  //      via the podspec; window-global `NSEvent.smartMagnify` monitor).
  //
  // Picking ONE source via `??` is load-bearing for drop-in compatibility
  // with Workspace: subscribing to both would double-fire `handleDoubleTap`
  // (each on its own emitter) → two zooms per double-tap.
  //
  // Coord normalisation differs by source. Library bridge ships
  // window-global coords; we subtract `canvasOriginRef` (captured via
  // `View.measureInWindow` on every layout) to get canvas-local. Consumer
  // bridge ships view-local already — no subtraction. Either way we then
  // reject taps that land in the left-overlay zone (`leftOverlayWidth.value`,
  // for hosts where the canvas spans the full window and the sidebar
  // overlays it — Workspace's NSSplitView setup; flow-layout hosts pass 0
  // or leave it undefined).
  //
  // iOS keeps the RNGH single-finger double-tap below.
  useEffect(() => {
    const source = scrollWheelEvents ?? jsonCanvasGestureEvents;
    if (!source) return;
    // Whether to apply window→canvas-local subtraction. True for the
    // library's own bridge (window-global delivery); false for
    // consumer bridges, which ship view-local coords.
    const isLibraryBridge = source === jsonCanvasGestureEvents;
    const sub = source.addListener(
      'onSmartMagnify',
      (raw: unknown) => {
        const event = raw as SmartMagnifyEvent;
        let localX = event.x;
        let localY = event.y;
        if (isLibraryBridge) {
          const origin = canvasOriginRef.current;
          localX = event.x - origin.x;
          localY = event.y - origin.y;
          if (
            localX < 0 || localY < 0 ||
            localX > origin.width || localY > origin.height
          ) {
            // Tap landed outside the canvas pane entirely (chrome / sidebar
            // in a flow-layout host).
            return;
          }
        }
        // Overlay-style chrome check — applies to both bridges. For
        // Workspace's NSSplitView setup, `leftOverlayWidth` is the live sidebar
        // width; without this, double-tapping inside the sidebar overlay
        // would fire canvas zoom against whatever node sits underneath.
        const overlayLeft = leftOverlayWidth?.value ?? 0;
        if (localX < overlayLeft) return;
        const wx = (localX - translateX.value) / scale.value;
        const wy = (localY - translateY.value) / scale.value;
        // A card being written in stays the size its editor is.
        if (writingBack.current === null) handleDoubleTap(wx, wy);
      },
    );
    return () => sub.remove();
  }, [translateX, translateY, scale, handleDoubleTap, leftOverlayWidth]);

  // macOS hover — reveals an image file node's filename (#49).
  //
  // Coordinates arrive on the same contract as `onSmartMagnify`, from the
  // same source: a host's `ScrollWheelBridge` (the canvas's own coordinates)
  // when it has one, else the library bridge (window-global, top-left
  // origin, less the canvas origin). Then the left-overlay zone is left out
  // and the point converted to world coords.
  //
  // The native side throttles to ~30Hz with a 2pt movement threshold; this
  // side narrows further to state changes only, so a pointer wandering
  // within one node (or across empty canvas) causes no re-render at all.
  //
  // Split in two deliberately. Enabling the native stream is a *mount*
  // concern — it flips `acceptsMouseMovedEvents` on the host's windows — so
  // it must not ride along with the listener's dependencies, or every change
  // of canvas document would switch the pointer stream off and back on again.
  useEffect(() => {
    if (!jsonCanvasGestureEvents) return;
    setHoverTracking(true);
    return () => {
      setHoverTracking(false);
      hoveredFileNodeIdRef.current = null;
      setHoveredFileNodeId(null);
    };
  }, []);

  const [cursor, setCursor] = useState<ReturnType<typeof cursorFor>>('auto');
  const {cursorAt, click} = editing;
  useEffect(() => {
    // A window point less `measureInWindow`'s origin landed on the wrong
    // card in Workspace on macOS 27, where that origin comes back negated.
    const source = scrollWheelEvents ?? jsonCanvasGestureEvents;
    if (!source) return;
    const isLibraryBridge = source === jsonCanvasGestureEvents;
    const sub = source.addListener(
      'onMouseMoved',
      (raw: unknown) => {
        const event = raw as MouseMovedEvent;
        // Mid-pinch the camera is mutating on the UI thread while the Picture
        // overlay stands in for the live tree — a hover chip would be both
        // stale and invisible. Drop out and let the pointer's next resting
        // position re-resolve it.
        if (isPinching.value) {
          if (hoveredFileNodeIdRef.current !== null) {
            hoveredFileNodeIdRef.current = null;
            setHoveredFileNodeId(null);
          }
          return;
        }

        const origin = canvasOriginRef.current;
        const localX = isLibraryBridge ? event.x - origin.x : event.x;
        const localY = isLibraryBridge ? event.y - origin.y : event.y;

        let hitId: string | null = null;
        const overlayLeft = leftOverlayWidth?.value ?? 0;
        const insideCanvas =
          localX >= overlayLeft && localY >= 0 &&
          localX <= origin.width && localY <= origin.height;

        if (insideCanvas) {
          const wx = (localX - translateX.value) / scale.value;
          const wy = (localY - translateY.value) / scale.value;
          // Smallest-area-wins, matching `handleDoubleTap` — the pointer over
          // a file node nested in a group means the file node.
          const hits = (canvasState?.hitTest(wx, wy) ?? []).filter(n => n.type === 'file');
          if (hits.length > 0) {
            hitId = hits.reduce((a, b) =>
              (a.width * a.height < b.width * b.height ? a : b)).id;
          }
        }

        if (hitId !== hoveredFileNodeIdRef.current) {
          hoveredFileNodeIdRef.current = hitId;
          setHoveredFileNodeId(hitId);
        }
        setCursor(insideCanvas ? cursorAt(localX, localY) : 'auto');
      },
    );
    return () => sub.remove();
  }, [canvasState, translateX, translateY, scale, isPinching, leftOverlayWidth, cursorAt]);

  // Long-press, on a touch screen: tells the host (its own menu), or, with
  // none, reveals an image's name, as hovering does on the Mac. The name
  // stays until the canvas is next moved.
  const nameRevealed = useSharedValue(false);
  const onNodeLongPressRef = useRef(onNodeLongPress);
  onNodeLongPressRef.current = onNodeLongPress;
  /** The card a hold or a right-click at a point in the view is on. */
  const nodeAt = useCallback((x: number, y: number): CanvasNode | null => {
    const wx = (x - translateX.value) / scale.value;
    const wy = (y - translateY.value) / scale.value;
    return canvasState ? heldAt(canvasState, wx, wy, scale.value, editable) : null;
  }, [canvasState, translateX, translateY, scale, editable]);
  /** The line at a point in the view. */
  const lineUnder = useCallback(
    (x: number, y: number): CanvasEdge | null => (canvasState ? lineAt(canvasState, (x - translateX.value) / scale.value, (y - translateY.value) / scale.value, LINE_REACH / scale.value) : null),
    [canvasState, translateX, translateY, scale],
  );
  /** A press on `node` at a point in the view, as a host is told it. */
  const pressOn = useCallback((node: CanvasNode, x: number, y: number): NodeLongPress | null => {
    if (!canvasState) return null;
    const s = scale.value;
    const frame = {x: node.x * s + translateX.value, y: node.y * s + translateY.value, width: node.width * s, height: node.height * s};
    return {at: {x, y}, frame, contents: nodeContents(node, canvasState), viewport: {width: viewportWidth, height: viewportHeight}};
  }, [canvasState, translateX, translateY, scale, viewportWidth, viewportHeight]);
  // A tap on a picture that waits to be loaded asks for it: beside the tap
  // that selects, in a canvas that can be edited, and by itself in one that can't.
  const askFor = useCallback((x: number, y: number) => {
    if (!canvasState) return;
    const hit = cardAt(canvasState, (x - translateX.value) / scale.value, (y - translateY.value) / scale.value);
    const url = hit?.type === 'file' ? waitingFor(hit, remoteImages) : null;
    const press = hit && url ? pressOn(hit, x, y) : null;
    if (url && press) void remoteImages?.ask?.(url, press.frame, webPictures(canvasState.document));
  }, [canvasState, translateX, translateY, scale, pressOn, remoteImages]);
  const asks = useMemo(() => !!remoteImages?.ask && allNodes.some(n => n.type === 'file' && waitingFor(n, remoteImages) !== null), [allNodes, remoteImages]);
  const askGesture = useMemo(
    () =>
      Gesture.Tap()
        .enabled(asks)
        .maxDistance(DOUBLE_TAP_MAX_DISTANCE)
        .maxDuration(LONG_PRESS_MS)
        .onEnd((event, success) => {
          'worklet';
          if (success) scheduleOnRN(askFor, event.x, event.y);
        }),
    [asks, askFor],
  );
  const {onLongPress} = editing;
  const revealAt = useCallback((x: number, y: number) => {
    if (onLongPress(x, y)) return;
    const hit = nodeAt(x, y);
    const host = onNodeLongPressRef.current;
    if (host) {
      const press = hit ? pressOn(hit, x, y) : null;
      if (hit && press) host(hit, press);
      return;
    }
    const fileId = hit?.type === 'file' ? hit.id : null;
    hoveredFileNodeIdRef.current = fileId;
    setHoveredFileNodeId(fileId);
    nameRevealed.value = fileId !== null;
  }, [nodeAt, pressOn, nameRevealed, onLongPress]);

  // Right-click or Control-click, on the Mac: tells the host (its own
  // context menu), as a long-press does on a touch screen. From the same
  // source as the trackpad double-tap: a host's `ScrollWheelBridge` if it
  // has one, in the canvas's own coordinates and only for clicks on it;
  // else the library's bridge, window-wide (asked for only while a host
  // listens), less the canvas's place in the window.
  const onNodeContextMenuRef = useRef(onNodeContextMenu);
  onNodeContextMenuRef.current = onNodeContextMenu;
  const onLineContextMenuRef = useRef(onLineContextMenu);
  onLineContextMenuRef.current = onLineContextMenu;
  const onCanvasContextMenuRef = useRef(onCanvasContextMenu);
  onCanvasContextMenuRef.current = onCanvasContextMenu;
  const wantsContextClicks = onNodeContextMenu !== undefined;
  const isWriting = editing.writing !== null;
  // What's selected has the keyboard, however it came to be: pressed, added from the host's menu, or written in until now.
  const chosenId = editing.selection?.ids?.[0] ?? editing.line?.id ?? null;
  useEffect(() => {
    if (chosenId !== null && !isWriting) keys.current?.focus();
  }, [chosenId, isWriting]);
  useEffect(() => {
    const source = scrollWheelEvents ?? jsonCanvasGestureEvents;
    if (!source || !wantsContextClicks) return;
    const isLibraryBridge = source === jsonCanvasGestureEvents;
    if (isLibraryBridge) setContextClickTracking(true);
    const sub = source.addListener('onContextClick', (raw: unknown) => {
      const event = raw as ContextClickEvent;
      let x = event.x;
      let y = event.y;
      if (isLibraryBridge) {
        const origin = canvasOriginRef.current;
        x -= origin.x;
        y -= origin.y;
        if (x < (leftOverlayWidth?.value ?? 0) || y < 0 || x > origin.width || y > origin.height) return;
      }
      // A card being written in has its text's own menu.
      if (isWriting) return;
      const hit = nodeAt(x, y);
      if (editable) {
        // What the menu is for is seen: the card, or the line, is selected under it.
        keys.current?.focus();
        const line = hit ? null : lineUnder(x, y);
        if (line) editorRef.current.selectLine(line.id);
        else editorRef.current.select(hit?.id ?? null);
        if (line) onLineContextMenuRef.current?.(line, {x, y});
        else if (!hit) onCanvasContextMenuRef.current?.({x, y});
      }
      const press = hit ? pressOn(hit, x, y) : null;
      if (hit && press) onNodeContextMenuRef.current?.(hit, press);
    });
    return () => {
      sub.remove();
      if (isLibraryBridge) setContextClickTracking(false);
    };
  }, [wantsContextClicks, nodeAt, lineUnder, pressOn, leftOverlayWidth, editable, isWriting]);
  const hideRevealed = useCallback(() => {
    if (Platform.OS === 'macos') return; // the Mac's chip follows the pointer
    hoveredFileNodeIdRef.current = null;
    setHoveredFileNodeId(null);
  }, []);

  const longPressGesture = useMemo(
    () =>
      Gesture.LongPress()
        .minDuration(LONG_PRESS_MS)
        .maxDistance(8)
        .enabled(Platform.OS !== 'macos')
        .onStart(event => {
          'worklet';
          scheduleOnRN(revealAt, event.x, event.y);
        }),
    [revealAt],
  );

  // Click-and-drag to pan
  const panGesture = useMemo(
    () =>
      Gesture.Pan()
        .minDistance(3)
        .maxPointers(1)
        // A drag from the edge strip is the system's (a negative slop shrinks where a pan can start).
        .hitSlop({left: -systemEdge})
        .onStart(() => {
          'worklet';
          // Halt any in-flight camera animation so the user's pan takes over
          // from the currently rendered position.
          animCancelled.value = true;
          click.value = {...click.value, still: false};
          // Manual gesture — invalidate any sticky fit/recenter intent so
          // sidebar toggle won't snap the camera back.
          scheduleOnRN(setLastAction, 'manual');
          prevTranslateX.value = translateX.value;
          prevTranslateY.value = translateY.value;
          if (nameRevealed.value) {
            nameRevealed.value = false;
            scheduleOnRN(hideRevealed);
          }
          panFromPinch.value = isPinching.value || Date.now() - pinchEndedAt.value < PAN_AFTER_PINCH_MS;
          panPaused.value = false;
        })
        .onUpdate(event => {
          'worklet';
          // The pinch moves the camera while it's on; the pan waits, then
          // carries on from wherever the pinch left it.
          if (isPinching.value) {
            panPaused.value = true;
            panFromPinch.value = true;
            return;
          }
          if (panPaused.value) {
            panPaused.value = false;
            prevTranslateX.value = translateX.value - event.translationX;
            prevTranslateY.value = translateY.value - event.translationY;
          }
          translateX.value = prevTranslateX.value + event.translationX;
          translateY.value = prevTranslateY.value + event.translationY;
        })
        .onEnd(event => {
          'worklet';
          if (Platform.OS !== 'macos' && !panFromPinch.value && !isPinching.value) {
            // Inertial panning: carry forward flick velocity with natural deceleration.
            // Not for the finger left over from a pinch: it moves as fast as
            // a pinch does, and its release threw the canvas far off, past
            // its edge on a large one.
            const deceleration = 0.997;
            // A flick stops with at least a quarter of the screen still on
            // the canvas: its speed is in screen points, so on a large canvas
            // shrunk to fit it otherwise sailed far past the edge.
            const s = scale.value;
            const marginX = viewportWidth / 4;
            const marginY = viewportHeight / 4;
            const minX = Math.min(translateX.value, marginX - (bounds.x + bounds.width) * s);
            const maxX = Math.max(translateX.value, viewportWidth - marginX - bounds.x * s);
            const minY = Math.min(translateY.value, marginY - (bounds.y + bounds.height) * s);
            const maxY = Math.max(translateY.value, viewportHeight - marginY - bounds.y * s);
            translateX.value = withDecay({
              velocity: event.velocityX,
              deceleration,
              clamp: [minX, maxX],
            });
            translateY.value = withDecay(
              { velocity: event.velocityY, deceleration, clamp: [minY, maxY] },
              (finished) => {
                'worklet';
                if (finished) {
                  scheduleOnRN(saveViewState);
                }
              },
            );
          } else {
            scheduleOnRN(saveViewState);
          }
        }),
    [translateX, translateY, scale, prevTranslateX, prevTranslateY, animCancelled, setLastAction, saveViewState, systemEdge, isPinching, pinchEndedAt, panFromPinch, panPaused, bounds, viewportWidth, viewportHeight, nameRevealed, hideRevealed, click],
  );

  // Trackpad pinch to zoom
  const pinchGesture = useMemo(
    () =>
      Gesture.Pinch()
        .onStart(event => {
          'worklet';
          // Freeze any in-flight animations (pan decay, camera interpolator)
          // so the captured baseline matches the currently rendered position.
          cancelAnimation(translateX);
          cancelAnimation(translateY);
          cancelAnimation(scale);
          animCancelled.value = true; // halt camera interpolator
          // Manual gesture — invalidate any sticky fit/recenter intent so
          // sidebar toggle won't snap the camera back.
          scheduleOnRN(setLastAction, 'manual');
          isPinching.value = true;
          if (nameRevealed.value) {
            nameRevealed.value = false;
            scheduleOnRN(hideRevealed);
          }
          pinchStartScale.value = scale.value;
          pinchStartTx.value = translateX.value;
          pinchStartTy.value = translateY.value;
          pinchStartFocalX.value = event.focalX;
          pinchStartFocalY.value = event.focalY;
          prevFocalX.value = event.focalX;
          prevFocalY.value = event.focalY;
          pinchScaleBase.value = event.scale;
          pinchPointers.value = event.numberOfPointers;
        })
        .onUpdate(event => {
          'worklet';
          // Guard 1: pointer count. With one finger down the camera holds
          // still. It used to keep zooming from the one-finger scale with the
          // position frozen, which zooms about the canvas's origin rather
          // than the fingers: far from the origin (most of a large canvas)
          // that threw the view to another part of it.
          if (event.numberOfPointers < 2) {
            pinchPointers.value = event.numberOfPointers;
            return;
          }
          // Two fingers down again: start afresh from where the camera is,
          // so neither the new finger spacing nor the new midpoint jumps it.
          if (pinchPointers.value < 2) {
            pinchPointers.value = event.numberOfPointers;
            pinchStartScale.value = scale.value;
            pinchStartTx.value = translateX.value;
            pinchStartTy.value = translateY.value;
            pinchStartFocalX.value = event.focalX;
            pinchStartFocalY.value = event.focalY;
            prevFocalX.value = event.focalX;
            prevFocalY.value = event.focalY;
            pinchScaleBase.value = event.scale;
            return;
          }

          // Guard 2: per-frame delta cap — reject single-frame focal point
          // jumps that exceed the threshold (defensive backstop).
          let focalX = event.focalX;
          let focalY = event.focalY;
          const frameDx = focalX - prevFocalX.value;
          const frameDy = focalY - prevFocalY.value;
          if (Math.abs(frameDx) > PINCH_FOCAL_DELTA_CAP || Math.abs(frameDy) > PINCH_FOCAL_DELTA_CAP) {
            focalX = prevFocalX.value;
            focalY = prevFocalY.value;
          }
          prevFocalX.value = focalX;
          prevFocalY.value = focalY;

          const stretch = pinchScaleBase.value > 0 ? event.scale / pinchScaleBase.value : event.scale;
          const newScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, pinchStartScale.value * stretch));
          const ratio = newScale / pinchStartScale.value;

          // Deadzone on focal point drift from gesture start.
          const rawDx = focalX - pinchStartFocalX.value;
          const rawDy = focalY - pinchStartFocalY.value;
          const dx = Math.abs(rawDx) < PINCH_DRIFT_DEADZONE
            ? 0
            : rawDx - Math.sign(rawDx) * PINCH_DRIFT_DEADZONE;
          const dy = Math.abs(rawDy) < PINCH_DRIFT_DEADZONE
            ? 0
            : rawDy - Math.sign(rawDy) * PINCH_DRIFT_DEADZONE;

          const effectiveFocalX = pinchStartFocalX.value + dx;
          const effectiveFocalY = pinchStartFocalY.value + dy;

          translateX.value = effectiveFocalX - (pinchStartFocalX.value - pinchStartTx.value) * ratio;
          translateY.value = effectiveFocalY - (pinchStartFocalY.value - pinchStartTy.value) * ratio;
          scale.value = newScale;
        })
        .onEnd(() => {
          'worklet';

          // No-op guard: if scale barely changed, restore pre-pinch state.
          // Prevents tiny accidental pinches from committing drift as a pan.
          const scaleDelta = Math.abs(scale.value - pinchStartScale.value) / pinchStartScale.value;
          if (scaleDelta < PINCH_NOOP_THRESHOLD) {
            translateX.value = pinchStartTx.value;
            translateY.value = pinchStartTy.value;
            scale.value = pinchStartScale.value;
          }

          isPinching.value = false;
          pinchEndedAt.value = Date.now();
          scheduleOnRN(saveViewState);
        }),
    [scale, translateX, translateY, pinchStartScale, pinchStartTx, pinchStartTy, pinchStartFocalX, pinchStartFocalY, prevFocalX, prevFocalY, pinchScaleBase, pinchPointers, pinchEndedAt, isPinching, animCancelled, setLastAction, saveViewState, nameRevealed, hideRevealed],
  );

  // Double-tap to zoom-to-node (#145). Composed via Gesture.Race(tap, pan) so
  // any movement past DOUBLE_TAP_MAX_DISTANCE wins the race and treats the
  // input as a pan, preserving pan responsiveness. Pinch runs simultaneous to
  // both — pinching never blocks tap detection at gesture-handler level
  // (handleDoubleTap also gates on isPinching for in-flight pinch frames).
  const {tookTap} = editing;
  const onTwice = useCallback((wx: number, wy: number) => {
    if (!tookTap()) handleDoubleTap(wx, wy);
  }, [tookTap, handleDoubleTap]);
  const tapGesture = useMemo(() => {
    let g = Gesture.Tap()
      .numberOfTaps(2)
      .maxDistance(DOUBLE_TAP_MAX_DISTANCE);
    if (doubleTapMaxDelayMs != null) {
      g = g.maxDelay(doubleTapMaxDelayMs);
    }
    return g.onEnd((event, success) => {
      'worklet';
      if (!success) return;
      // macOS uses Safari's native two-finger Smart Zoom gesture, handled
      // by the `onSmartMagnify` listener above. The RNGH tap still races
      // with pan here so single-finger double-clicks don't accidentally
      // trigger pan logic, but the click itself is a no-op. iOS keeps
      // single-finger double-tap zoom (touchscreen convention).
      if (Platform.OS === 'macos') return;
      const wx = (event.x - translateX.value) / scale.value;
      const wy = (event.y - translateY.value) / scale.value;
      scheduleOnRN(onTwice, wx, wy);
    });
  }, [translateX, translateY, scale, onTwice, doubleTapMaxDelayMs]);

  // In a canvas that can be edited, a drag that starts on the selected card is
  // the card's, before the canvas's own (it gives way at once when it starts
  // anywhere else), and a single tap selects, beside the double-tap: neither
  // waits for the other. In one that's only read, that tap is the host's.
  const {tapGesture: selectGesture, dragGesture, selection: selected} = editing;
  const gesture = useMemo(
    () => editable
      ? Gesture.Simultaneous(pinchGesture, selectGesture, askGesture, Gesture.Race(tapGesture, Gesture.Exclusive(dragGesture, panGesture), longPressGesture))
      : Gesture.Simultaneous(pinchGesture, selectGesture, askGesture, Gesture.Race(tapGesture, panGesture, longPressGesture)),
    [editable, panGesture, pinchGesture, tapGesture, longPressGesture, selectGesture, askGesture, dragGesture],
  );

  // Viewport culling: filter nodes/edges to those near the visible area.
  // `isCameraAnimating` is forwarded so the hook can suppress its dead-zone-
  // gated React-thread recompute during fit/recenter/zoom-to-node tweens
  // (otherwise the recompute fires mid-animation and reseeds the live tree
  // at an interpolated scale, which reads as chop). The explicit recompute
  // for the post-animation visible set runs from `animateCamera`'s
  // completion branch below.
  const {visibleNodes, visibleEdges, updateBounds} = useViewportCulling(
    camera, viewportWidth, viewportHeight, allNodes, allEdges,
    {isCameraAnimating, isPinching},
  );

  // The card being written in is under its editor. While that's on its way to another card, that one isn't drawn yet:
  // the same words would be there twice.
  const coming = editing.writing?.onTheWay ? editing.writing.nodeId : null;
  const drawnNodes = useMemo(() => (coming === null ? visibleNodes : visibleNodes.filter(n => n.id !== coming)), [visibleNodes, coming]);
  const pictureNodes = useMemo(() => (coming === null ? allNodes : allNodes.filter(n => n.id !== coming)), [allNodes, coming]);

  const contextValue = useMemo(
    () => ({colorScheme}),
    [colorScheme],
  );

  const selection = useMemo(
    () => (selected ? {ids: selected.ids, lifting: selected.lifting, drawing: selected.drawing, tint: selectionColor, outlined: !selected.writing} : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selected?.ids, selected?.lifting, selected?.drawing, selected?.writing, selectionColor],
  );
  const {line} = editing;
  /** The selected line, with the cards it's between. */
  const selectedLine = useMemo(() => {
    const from = line ? nodeMap.get(line.fromNode) : undefined;
    const to = line ? nodeMap.get(line.toNode) : undefined;
    return line && from && to ? {edge: line, from, to, tint: selectionColor} : null;
  }, [line, nodeMap, selectionColor]);

  if (!canvasState) {
    return (
      <View style={styles.placeholder}>
        <Text style={[styles.placeholderText, {color: getMutedTextColor(colorScheme)}]}>
          Unable to load canvas
        </Text>
      </View>
    );
  }

  return (
    <CanvasProvider value={contextValue}>
      <CanvasKeys ref={keys} editor={editing.editor} enabled={editable} style={styles.root}>
      <GestureDetector gesture={gesture}>
        <View ref={canvasViewRef} style={cursor === 'auto' ? styles.root : [styles.root, {cursor} as object]} onLayout={onLayout} collapsable={false}>
          <SkiaCanvasLayer
            allNodes={drawnNodes}
            edges={visibleEdges}
            pictureNodes={pictureNodes}
            pictureEdges={allEdges}
            nodes={nodeMap}
            colorScheme={colorScheme}
            camera={camera}
            viewportWidth={viewportWidth}
            viewportHeight={viewportHeight}
            basePath={picturePath ?? basePath}
            hoveredFileNodeId={hoveredFileNodeId}
            imageNames={imageNames}
            remoteImages={remoteImages}
            revision={revision}
            selection={selection}
            selectedLine={selectedLine}
            onDrawn={editing.onDrawn}
          />
          {/* Not over what's selected: it would cover a corner to drag, and the tap that reaches it. */}
          {minimap !== 'hidden' && allNodes.length > 0 && !editing.writing && !selected && !line && (
            <CanvasMinimap
              position={minimap}
              nodes={allNodes}
              edges={allEdges}
              colorScheme={colorScheme}
              translateX={translateX}
              translateY={translateY}
              scale={scale}
              viewportWidth={viewportWidth}
              viewportHeight={viewportHeight}
              leftOverlayWidth={leftOverlayWidth}
              bottomInset={minimapBottomInset}
              safeArea={safeAreaInsets}
              background={minimapBackground}
              cornerRadius={minimapCornerRadius}
              size={minimapSize}
            />
          )}
        </View>
      </GestureDetector>
      {editing.writing && (
        <TextEditorLayer
          key={editing.writing.n}
          writing={editing.writing}
          camera={camera}
          viewport={viewport}
          insets={editingInsets}
          colorScheme={colorScheme}
          renderEditor={renderTextEditor}
          onChangeText={editing.onChangeText}
          reader={editing.reader}
          onFinish={editing.finishAt}
        />
      )}
      </CanvasKeys>
    </CanvasProvider>
  );
}

const styles = StyleSheet.create({
  /** Canvas viewport. `overflow: hidden` keeps content from painting over
   *  host chrome when the camera pans past the pane's edge. */
  root: {flex: 1, overflow: 'hidden'},
  /** Shown in place of the canvas when the document fails to parse. */
  placeholder: {flex: 1, justifyContent: 'center', alignItems: 'center'},
  placeholderText: {fontSize: 14},
});
