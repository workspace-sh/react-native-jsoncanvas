import React, {useEffect, useMemo, useState} from 'react';
import {StyleSheet, type ViewStyle} from 'react-native';
import {Canvas, createPicture, Group, Picture, processTransform3d, type SkPicture} from 'react-native-skia';
import {useDerivedValue, useSharedValue, type SharedValue} from 'react-native-reanimated';
import type {CanvasEdge, CanvasNode, TextNode, LinkNode, FileNode, GroupNode, PicturePath, Rect} from '../core';
import {hasCssClasses, enrichNodes, type EnrichedNode} from './extensions/cssclasses';
import {EdgeRenderer} from './edges/EdgeRenderer';
import {SkiaCardRenderer} from './nodes/SkiaCardRenderer';
import {SkiaGroupBackgroundRenderer} from './nodes/SkiaGroupBackgroundRenderer';
import {SkiaTextRenderer} from './nodes/SkiaTextRenderer';
import {SkiaCardLabelRenderer} from './nodes/SkiaCardLabelRenderer';
import {SkiaLinkRenderer} from './nodes/SkiaLinkRenderer';
import {SkiaFileRenderer} from './nodes/SkiaFileRenderer';
import {Uncovered} from './nodes/Uncovered';
import {coveredBy} from './utils/covering';
import {SkiaImageRenderer} from './nodes/SkiaImageRenderer';
import {SkiaGroupLabelRenderer} from './nodes/SkiaGroupLabelRenderer';
import type {ColorScheme} from './theme';
import {useCanvasPicture} from './useCanvasPicture';
import type {ImageNames} from './utils/fileNodeLabel';
import type {RemoteImages} from './utils/remoteImages';
import {devFlags} from './devFlags';
import {LiftedCard, LiftedLine, SelectionOutline, type LiftedDrawing} from './editing/LiftedCard';
import {LineDrawing, LineOutline} from './editing/LineDrawing';
import {setFrameValues, type Drawing, type Lifting} from './editing/types';

// Module-level: matches any file ending in `.svg` (case-insensitive). Stable
// across renders, so it doesn't need to be in any useMemo dep array.
const SVG_RE = /\.svg$/i;

const NONE: never[] = [];

/**
 * Below this zoom the canvas is drawn from the overview recording, without
 * text: body text (about 14pt) would be under 1.5px high, unreadable, and
 * drawing thousands of such glyph runs was most of a zoomed-out frame.
 */
const OVERVIEW_SCALE = 0.1;

let nothing: SkPicture | null = null;
/** A picture of nothing, for a `<Picture>` that has nothing to show yet. */
function emptyPicture(): SkPicture {
  nothing ??= createPicture(() => {}, {x: 0, y: 0, width: 1, height: 1});
  return nothing;
}

interface CameraValues {
  translateX: SharedValue<number>;
  translateY: SharedValue<number>;
  scale: SharedValue<number>;
}

interface SkiaCanvasLayerProps {
  /** The nodes drawn live: those near the viewport (useViewportCulling). */
  allNodes: CanvasNode[];
  edges: CanvasEdge[];
  /**
   * Every node and edge, for the recorded Picture: a pinch or camera tween
   * draws from it while the live set is held still, so it must hold the
   * whole canvas, not whatever was near the viewport when it was recorded.
   */
  pictureNodes: CanvasNode[];
  pictureEdges: CanvasEdge[];
  nodes: Map<string, CanvasNode>;
  colorScheme: ColorScheme;
  camera: CameraValues;
  viewportWidth: number;
  viewportHeight: number;
  /** The canvas's folder, or what says where its pictures are (CanvasView's `picturePath`). */
  basePath?: string | PicturePath;
  /**
   * Image file node the pointer is currently over (macOS hover), or null.
   * Reveals that node's filename chip — see `SkiaFileRenderer`. Plain React
   * state rather than a SharedValue: it changes at node-crossing rate, not
   * frame rate, and the chip is Skia-declarative content that has to
   * reconcile anyway.
   */
  hoveredFileNodeId?: string | null;
  /** Whether image names show in their cards or only when revealed (CanvasView's `imageNames`). */
  imageNames?: ImageNames;
  /** Pictures on the web: which may be loaded (CanvasView's `remoteImages`). */
  remoteImages?: RemoteImages;
  /** Which version of the document `pictureNodes` is, in a canvas that can be edited. */
  revision?: number;
  /** The selected card, if there is one: outlined, and lifted out of the recorded canvas while it's dragged. */
  selection?: {
    /** The card, then what moves with it (what's in a group). */
    ids: readonly string[];
    lifting: Lifting;
    drawing: Drawing;
    tint: string;
    /** Not while it's written in: the editor covers it. */
    outlined: boolean;
  } | null;
  /** The selected line, and the cards it's between. */
  selectedLine?: {edge: CanvasEdge; from: CanvasNode; to: CanvasNode; tint: string} | null;
  /** The recording now drawn is of this version of the document. */
  onDrawn?: (revision: number) => void;
}

function useCameraMatrix(camera: CameraValues) {
  return useDerivedValue(() => {
    'worklet';
    return processTransform3d([
      {translateX: camera.translateX.value},
      {translateY: camera.translateY.value},
      {scale: camera.scale.value},
    ]);
  });
}

/**
 * Single Skia surface rendering the entire canvas: cards, edges, text,
 * images, and labels. Viewport-sized with camera transform applied as
 * a Group — content is re-rendered as vectors at every zoom level.
 */
export function SkiaCanvasLayer({
  allNodes,
  edges,
  pictureNodes,
  pictureEdges,
  nodes,
  colorScheme,
  camera,
  viewportWidth,
  viewportHeight,
  basePath,
  hoveredFileNodeId = null,
  imageNames = 'onReveal',
  remoteImages,
  revision = 0,
  selection = null,
  selectedLine = null,
  onDrawn,
}: SkiaCanvasLayerProps) {
  const matrix = useCameraMatrix(camera);

  // Enrich nodes with cssclasses render props (lazy — no-op if no frontmatter detected).
  // Must run before useCanvasPicture so the Picture recording gets displayText.
  const enrichedNodes = useMemo(
    () => hasCssClasses(allNodes) ? enrichNodes(allNodes) : allNodes as EnrichedNode[],
    [allNodes],
  );

  const enrichedPictureNodes = useMemo(
    () => hasCssClasses(pictureNodes) ? enrichNodes(pictureNodes) : pictureNodes as EnrichedNode[],
    [pictureNodes],
  );
  const selectedIds = selection?.ids;
  const lifted = useMemo(() => (selectedIds && selectedIds.length > 0 ? new Set(selectedIds) : null), [selectedIds]);
  const {pictures: picture, rest, recordNodes} = useCanvasPicture(
    {allNodes: enrichedPictureNodes as CanvasNode[], edges: pictureEdges, nodeMap: nodes, colorScheme, basePath, imageNames, remoteImages, revision},
    lifted,
  );
  const drawnRevision = picture?.revision;
  useEffect(() => {
    if (drawnRevision !== undefined) onDrawn?.(drawnRevision);
  }, [drawnRevision, onDrawn]);

  // Once recorded, the canvas is drawn from the Picture (replayed on the UI
  // thread) at every zoom, and the live tree holds only what the Picture
  // leaves out: SVGs and the hover chip. Every change to a live Skia tree
  // (a culling update as the camera moves) has Skia re-record all of it on
  // the JavaScript thread: about 100 ms at 2,000 nodes, and still 6 to 13 ms
  // (over 25 ms on an iPhone) for the few dozen nodes in view close up. The
  // Picture draws the same thing, pixel for pixel. Until it's recorded, and
  // with `devFlags.enablePictureRecording` off, the live tree draws it all.
  const showPicture = devFlags.enablePictureRecording && picture != null;
  // A lifted card is drawn on its own over the rest of the canvas from the
  // moment it's grabbed until a recording that has where it was put
  // (`Lifting.until`). Until the rest is recorded, over the whole canvas.
  const until = selection?.lifting.until;
  const restNow = rest && selectedIds && rest.of === selectedIds.join(' ') ? rest : null;
  const isLifted = useDerivedValue<number>(() => {
    'worklet';
    return picture != null && until !== undefined && picture.revision < until.value ? 1 : 0;
  }, [picture, until]);
  const shownPicture = useDerivedValue(() => {
    'worklet';
    if (!picture) return null;
    if (isLifted.value === 1 && restNow) return restNow.under;
    return camera.scale.value < OVERVIEW_SCALE ? picture.overview : picture.full;
  }, [picture, restNow]);
  const none = emptyPicture();
  const overPicture = useDerivedValue(() => {
    'worklet';
    if (isLifted.value === 0 || !restNow) return none;
    return camera.scale.value < OVERVIEW_SCALE ? restNow.overOverview : restNow.over;
  }, [restNow, none]);

  const lift = useLift(selection?.ids, selection?.lifting, enrichedPictureNodes as CanvasNode[], pictureEdges, recordNodes);

  const resolvedEdges = useMemo(() => {
    if (showPicture) return NONE;
    return edges
      .map(edge => {
        const fromNode = nodes.get(edge.fromNode);
        const toNode = nodes.get(edge.toNode);
        if (!fromNode || !toNode) return null;
        return {edge, fromNode, toNode};
      })
      .filter(Boolean) as Array<{
      edge: CanvasEdge;
      fromNode: CanvasNode;
      toNode: CanvasNode;
    }>;
  }, [edges, nodes, showPicture]);

  // Z-ordered node lists
  const liveNodes = showPicture ? NONE : enrichedNodes;
  const groupNodes = useMemo(
    () => liveNodes.filter((n): n is GroupNode => n.type === 'group'),
    [liveNodes],
  );
  const nonGroupNodes = useMemo(
    () => liveNodes.filter(n => n.type !== 'group'),
    [liveNodes],
  );
  const textNodes = useMemo(
    () => liveNodes.filter((n): n is TextNode => n.type === 'text'),
    [liveNodes],
  );
  const linkNodes = useMemo(
    () => liveNodes.filter((n): n is LinkNode => n.type === 'link'),
    [liveNodes],
  );
  const fileNodes = useMemo(
    () => enrichedNodes.filter((n): n is FileNode => n.type === 'file'),
    [enrichedNodes],
  );
  const labelledGroups = useMemo(
    () => groupNodes.filter(n => !!n.label),
    [groupNodes],
  );

  // Split file nodes: rasters go in the live tree below the Picture,
  // SVGs render above the Picture for vector fidelity at any zoom.
  const svgFileNodes = useMemo(
    () => fileNodes.filter(n => SVG_RE.test(n.file) && !lifted?.has(n.id)),
    [fileNodes, lifted],
  );
  const nonSvgFileNodes = useMemo(
    () => (showPicture ? NONE : fileNodes.filter(n => !SVG_RE.test(n.file))),
    [fileNodes, showPicture],
  );
  const liveFileNodes = showPicture ? NONE : fileNodes;
  // As the Picture leaves them out: what's in a card, where one over it covers it.
  const coveringNodes = showPicture && svgFileNodes.length === 0 ? NONE : enrichedNodes;
  const covered = useMemo(
    () => coveredBy(lifted ? coveringNodes.filter(n => !lifted.has(n.id)) : coveringNodes),
    [coveringNodes, lifted],
  );

  const hoveredFileNode = useMemo(
    () => (hoveredFileNodeId ? fileNodes.find(n => n.id === hoveredFileNodeId) ?? null : null),
    [fileNodes, hoveredFileNodeId],
  );

  // Only the size is dynamic; the positioning half is static and lives in
  // `styles`. Typed as ViewStyle so a bad key is a compile error rather than
  // a silently ignored property at runtime.
  const canvasStyle = useMemo<ViewStyle>(
    () => ({width: viewportWidth, height: viewportHeight}),
    [viewportWidth, viewportHeight],
  );

  return (
    <Canvas
      style={[styles.canvas, canvasStyle]}
      pointerEvents="none"
    >
      <Group matrix={matrix}>
        {/* --- Live non-SVG content (only until the Picture is recorded) --- */}
        {/* Layer 1: group cards (behind everything) */}
        {groupNodes.map(node => (
          <SkiaCardRenderer key={`card-${node.id}`} node={node} colorScheme={colorScheme} />
        ))}
        {/* Layer 2: group background images */}
        {groupNodes.map(node => (
          <SkiaGroupBackgroundRenderer key={`bg-${node.id}`} node={node} basePath={basePath} remoteImages={remoteImages} />
        ))}
        {/* Layer 3: edges */}
        {resolvedEdges.map(({edge, fromNode, toNode}) => (
          <EdgeRenderer
            key={edge.id}
            edge={edge}
            fromNode={fromNode}
            toNode={toNode}
            offsetX={0}
            offsetY={0}
          />
        ))}
        {/* Layer 4: non-group cards */}
        {nonGroupNodes.map(node => (
          <SkiaCardRenderer key={`card-${node.id}`} node={node} colorScheme={colorScheme} />
        ))}
        {/* Layer 5: text, links, files, raster images, group labels */}
        {textNodes.map(node => (
          <Uncovered key={node.id} by={covered.get(node.id)}>
            <SkiaTextRenderer
              node={node}
              colorScheme={colorScheme}
              offsetX={0}
              offsetY={0}
            />
          </Uncovered>
        ))}
        {/* Card side-labels rendered separately so their rotation Group sits
            at a component top-level (Group transform is a no-op inside an
            element array — #64). Renderer no-ops for label-less nodes. */}
        {textNodes.map(node => (
          <Uncovered key={`label-${node.id}`} by={covered.get(node.id)}>
            <SkiaCardLabelRenderer
              node={node}
              colorScheme={colorScheme}
              offsetX={0}
              offsetY={0}
            />
          </Uncovered>
        ))}
        {linkNodes.map(node => (
          <Uncovered key={node.id} by={covered.get(node.id)}>
            <SkiaLinkRenderer
              node={node}
              colorScheme={colorScheme}
              offsetX={0}
              offsetY={0}
            />
          </Uncovered>
        ))}
        {/* File names in their cards: always for non-image file nodes, and
            for image ones when imageNames is 'always'. Otherwise an image's
            name is the reveal chip below (hover, or a long-press), drawn
            above every other layer so a neighbouring node can't occlude it. */}
        {liveFileNodes.map(node => (
          <Uncovered key={node.id} by={covered.get(node.id)}>
            <SkiaFileRenderer
              node={node}
              colorScheme={colorScheme}
              offsetX={0}
              offsetY={0}
              imageNames={imageNames}
              remoteImages={remoteImages}
              basePath={basePath}
            />
          </Uncovered>
        ))}
        {nonSvgFileNodes.map(node => (
          <Uncovered key={`img-${node.id}`} by={covered.get(node.id)}>
            <SkiaImageRenderer
              node={node}
              offsetX={0}
              offsetY={0}
              basePath={basePath}
              imageNames={imageNames}
              remoteImages={remoteImages}
            />
          </Uncovered>
        ))}
        {labelledGroups.map(node => (
          <SkiaGroupLabelRenderer
            key={`label-${node.id}`}
            node={node}
            colorScheme={colorScheme}
            offsetX={0}
            offsetY={0}
          />
        ))}
        {/* --- The recorded Picture: everything but SVGs and the hover chip --- */}
        {showPicture && <Picture picture={shownPicture as SharedValue<SkPicture>} />}
        {/* --- A lifted card's lines, then the canvas over them (nothing, with no card lifted) --- */}
        {showPicture && selection && lift.lines.map(line => (
          <LiftedLine key={line.edge.id} {...line} frame={selection.lifting.frame} shown={isLifted} />
        ))}
        {showPicture && selection && <Picture picture={overPicture} />}
        {/* --- Live SVG content (above Picture for vector fidelity at any zoom) --- */}
        {svgFileNodes.map(node => (
          <Uncovered key={`img-${node.id}`} by={covered.get(node.id)}>
            <SkiaImageRenderer
              node={node}
              offsetX={0}
              offsetY={0}
              basePath={basePath}
              imageNames={imageNames}
              remoteImages={remoteImages}
            />
          </Uncovered>
        ))}
        {/* --- The lifted card, over everything --- */}
        {showPicture && selection && lift.lead && (
          <LiftedCard node={lift.lead} frame={selection.lifting.frame} held={selection.lifting.held} shown={isLifted} drawing={lift.drawing} />
        )}
        {selection && lift.svgs.length > 0 && lift.lead && (
          <Moved from={lift.lead} lifting={selection.lifting}>
            {lift.svgs.map(node => (
              <SkiaImageRenderer key={`img-${node.id}`} node={node} offsetX={0} offsetY={0} basePath={basePath} imageNames={imageNames} remoteImages={remoteImages} />
            ))}
          </Moved>
        )}
        {/* --- Reveal chip (hover or long-press; topmost, live tree only, never recorded) --- */}
        {hoveredFileNode && (
          <SkiaFileRenderer
            key={`hover-${hoveredFileNode.id}`}
            node={hoveredFileNode}
            colorScheme={colorScheme}
            offsetX={0}
            offsetY={0}
            revealed
          />
        )}
      </Group>
      {selectedLine && <LineOutline {...selectedLine} camera={camera} />}
      {selection && <LineDrawing drawing={selection.drawing} drawn={drawnRevision ?? -1} camera={camera} tint={selection.tint} />}
      {selection && <SelectionOutline frame={selection.lifting.frame} drawing={selection.drawing} camera={camera} tint={selection.tint} visible={selection.outlined} />}
    </Canvas>
  );
}

/** What the selected card's lift draws: the card and what moves with it recorded on their own, the lines to other cards, and its SVGs. */
function useLift(
  ids: readonly string[] | undefined,
  lifting: Lifting | undefined,
  allNodes: CanvasNode[],
  allEdges: CanvasEdge[],
  recordNodes: (nodes: CanvasNode[], edges: CanvasEdge[]) => SkPicture,
) {
  const drawing = useSharedValue<LiftedDrawing | null>(null);
  const what = useMemo(() => {
    const byId = new Map(allNodes.map(n => [n.id, n] as const));
    const nodes = (ids ?? []).flatMap(id => byId.get(id) ?? []);
    const lead = nodes[0] ?? null;
    const moving = new Set(nodes.map(n => n.id));
    const inside: CanvasEdge[] = [];
    const lines: Array<{edge: CanvasEdge; other: Rect; fromLifted: boolean; within: Rect | null}> = [];
    for (const edge of allEdges) {
      const from = moving.has(edge.fromNode);
      const to = moving.has(edge.toNode);
      if (from && to) inside.push(edge);
      else if ((from || to) && lead) {
        const mine = byId.get(from ? edge.fromNode : edge.toNode)!;
        const other = byId.get(from ? edge.toNode : edge.fromNode);
        if (!other) continue;
        lines.push({
          edge,
          other: {x: other.x, y: other.y, width: other.width, height: other.height},
          fromLifted: from,
          within: mine === lead ? null : {x: mine.x - lead.x, y: mine.y - lead.y, width: mine.width, height: mine.height},
        });
      }
    }
    return {nodes, lead, inside, lines};
  }, [ids, allNodes, allEdges]);

  // An SVG is drawn live, so a card with one is laid out here as it's resized.
  const [resized, setResized] = useState<{id: string; frame: Rect} | null>(null);
  const {nodes, lead, inside} = what;
  useEffect(() => {
    setResized(null);
    drawing.value = lead ? {picture: recordNodes(nodes, inside), x: lead.x, y: lead.y} : null;
    if (!lifting) return;
    lifting.resizeTo.current = frame => {
      if (!lead) return;
      const at = {...lead, ...frame};
      // The card and its outline together, in one frame.
      drawing.value = {picture: recordNodes([at, ...nodes.slice(1)], inside), x: at.x, y: at.y};
      setFrameValues(lifting.frame, frame);
      if (lead.type === 'file' && SVG_RE.test(lead.file)) setResized({id: lead.id, frame});
    };
  }, [nodes, lead, inside, lifting, recordNodes, drawing]);

  const svgs = useMemo(
    () => nodes
      .filter((n): n is FileNode => n.type === 'file' && SVG_RE.test(n.file))
      .map(n => (resized?.id === n.id ? {...n, ...resized.frame} : n)),
    [nodes, resized],
  );
  return {lead: resized && lead ? {...lead, ...resized.frame} : lead, lines: what.lines, svgs, drawing};
}

/** Its children, moved as far as the lifted card is from where the document has it. */
function Moved({from, lifting, children}: {from: Rect; lifting: Lifting; children: React.ReactNode}) {
  const transform = useDerivedValue(() => {
    'worklet';
    return [{translateX: lifting.frame.x.value - from.x}, {translateY: lifting.frame.y.value - from.y}];
  }, [from.x, from.y]);
  return <Group transform={transform}>{children}</Group>;
}

const styles = StyleSheet.create({
  /** Pinned to the viewport's top-left; the size half is applied inline
   *  because it tracks layout. */
  canvas: {position: 'absolute', left: 0, top: 0},
});
