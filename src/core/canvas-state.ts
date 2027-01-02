import type {
  CanvasColor,
  CanvasDocument,
  CanvasEdge,
  CanvasNode,
  FileNode,
  GroupBackgroundStyle,
  GroupNode,
  LinkNode,
  Rect,
  TextNode,
} from './types';
import {createSpatialIndex, type SpatialIndex} from './spatial-index';
import {
  createCommandHistory,
  invertOperation,
  joinOperations,
  type CanvasCommandHistory,
  type Operation,
  type PlacedEdge,
} from './operations';
import {withDistinctIds} from './ids';

export interface CanvasState {
  readonly document: CanvasDocument;
  readonly history: CanvasCommandHistory;

  getNode(id: string): CanvasNode | undefined;
  getEdge(id: string): CanvasEdge | undefined;
  getEdgesForNode(nodeId: string): CanvasEdge[];
  getNodesInViewport(viewport: Rect): CanvasNode[];
  hitTest(x: number, y: number): CanvasNode[];

  addNode(node: CanvasNode): void;
  removeNode(nodeId: string): void;
  /** Another card with the same id in a card's place: its lines and its place in the stack stay. */
  replaceNode(node: CanvasNode): void;
  /** Put a card at `index` in the stack, the last being on top: its lines stay. */
  placeNode(nodeId: string, index: number): void;
  moveNode(nodeId: string, x: number, y: number): void;
  resizeNode(nodeId: string, width: number, height: number): void;
  addEdge(edge: CanvasEdge): void;
  removeEdge(edgeId: string): void;
  /** Another line with the same id in a line's place. */
  replaceEdge(edge: CanvasEdge): void;

  // Per-field update methods. Each is a type-safe alternative to the prior
  // updateNodeContent(nodeId, Partial<CanvasNode>) signature, which was
  // FFI-hostile (Partial<T> has no clean Rust equivalent). Each method is a
  // no-op when the node is missing or of the wrong type. Pass `undefined` to
  // clear an optional field.
  updateNodeColor(nodeId: string, color: CanvasColor | undefined): void;
  updateTextNodeText(nodeId: string, text: string): void;
  updateLinkNodeUrl(nodeId: string, url: string): void;
  updateFileNode(nodeId: string, file: string, subpath: string | undefined): void;
  updateGroupNodeLabel(nodeId: string, label: string | undefined): void;
  updateGroupNodeBackground(
    nodeId: string,
    background: string | undefined,
    backgroundStyle: GroupBackgroundStyle | undefined,
  ): void;

  /**
   * Everything `change` does, as one step to undo. A change that does
   * nothing leaves no step. Changes that carry the same `name`, one after
   * another, are one step together: a text as it's typed.
   */
  transact(change: () => void, name?: string): void;

  /** Take back the step `name`, if it's the last one, leaving nothing to do again. False when it isn't. */
  forget(name: string): boolean;

  /** Take back the last step, or do it again. False when there was none. */
  undo(): boolean;
  redo(): boolean;
}

/** `map` with `value` put in at `index` (at the end without one). The Map's order is the document's. */
function insertAt<T>(map: Map<string, T>, id: string, value: T, index: number | undefined): void {
  if (index === undefined || index >= map.size) {
    map.set(id, value);
    return;
  }
  const after = Array.from(map.entries()).slice(Math.max(0, index));
  for (const [key] of after) map.delete(key);
  map.set(id, value);
  for (const [key, was] of after) map.set(key, was);
}

function indexIn(map: Map<string, unknown>, id: string): number {
  let i = 0;
  for (const key of map.keys()) {
    if (key === id) return i;
    i++;
  }
  return -1;
}

/**
 * The card two people wrote in, for one that a merge of their versions has put
 * under it: that one's id is the first's, and eight hexadecimal digits after a
 * dash. Any other card's own id.
 */
export const writtenIn = (nodeId: string): string => nodeId.replace(/(-[0-9a-f]{8}(-\d+)?)+$/, '');

/**
 * A document that can be read and changed. `kept` is the history to go on
 * with, when this is the same canvas read again (another device changed it):
 * what was done before can still be undone. A step whose card has since gone
 * does nothing, and nor does one over words another device has put there since:
 * only what was done here is taken back.
 */
export function createCanvasState(source: CanvasDocument, kept?: CanvasCommandHistory): CanvasState {
  // Fields beside the nodes and edges that the spec doesn't name are kept.
  const doc = withDistinctIds(source);
  const nodes = new Map<string, CanvasNode>();
  const edges = new Map<string, CanvasEdge>();
  const spatialIndex: SpatialIndex = createSpatialIndex();
  const history: CanvasCommandHistory = kept ?? createCommandHistory();
  let steps: Operation[] | null = null;
  /** The last step's name, while nothing else has been done, undone or done again since. */
  let open: string | null = null;

  // Nodes array is ordered by z-index — preserve insertion order via the Map
  for (const node of doc.nodes ?? []) {
    nodes.set(node.id, node);
    spatialIndex.insert(node);
  }
  for (const edge of doc.edges ?? []) {
    edges.set(edge.id, edge);
  }

  function record(op: Operation): void {
    applyOperation(op);
    if (steps) steps.push(op);
    else {
      history.record(op);
      open = null;
    }
  }

  /** The card that holds `text` as a step left it: the step's own, or the one a merge has put its words in. */
  function holding(nodeId: string, text: string): string | undefined {
    const there = nodes.get(nodeId);
    if (there?.type === 'text' && there.text === text) return nodeId;
    const first = writtenIn(nodeId);
    for (const node of nodes.values()) if (node.type === 'text' && node.text === text && writtenIn(node.id) === first) return node.id;
    return undefined;
  }

  /** Apply a step taken back, or done again: not over what another device has written there since. */
  function applyAgain(op: Operation): void {
    if (op.type === 'batch') return op.ops.forEach(applyAgain);
    if (op.type === 'updateTextNodeText') {
      const nodeId = holding(op.nodeId, op.prevText);
      if (nodeId !== undefined) applyOperation({...op, nodeId});
      return;
    }
    const there = 'nodeId' in op ? nodes.get(op.nodeId) : undefined;
    // A card grows with what's written in it: the size is the other device's too.
    if (op.type === 'resizeNode' && (there?.width !== op.prevWidth || there.height !== op.prevHeight)) return;
    if (op.type === 'removeNode') {
      if (there?.type === 'text' && op.node.type === 'text' && there.text !== op.node.text) return;
    }
    applyOperation(op);
  }

  function applyOperation(op: Operation): void {
    switch (op.type) {
      case 'batch': {
        for (const step of op.ops) applyOperation(step);
        break;
      }
      case 'addNode': {
        // There already: an undo of a delete, after another device brought it back.
        if (nodes.has(op.node.id)) return;
        insertAt(nodes, op.node.id, op.node, op.index);
        spatialIndex.insert(op.node);
        for (const {edge, index} of op.edges ?? []) {
          if (!edges.has(edge.id) && nodes.has(edge.fromNode) && nodes.has(edge.toNode)) insertAt(edges, edge.id, edge, index);
        }
        break;
      }
      case 'removeNode': {
        nodes.delete(op.nodeId);
        spatialIndex.remove(op.nodeId);
        // Also remove connected edges
        for (const [edgeId, edge] of edges) {
          if (edge.fromNode === op.nodeId || edge.toNode === op.nodeId) {
            edges.delete(edgeId);
          }
        }
        break;
      }
      case 'moveNode': {
        const node = nodes.get(op.nodeId);
        if (!node) return;
        const moved = {...node, x: op.x, y: op.y};
        nodes.set(op.nodeId, moved);
        spatialIndex.update(moved);
        break;
      }
      case 'resizeNode': {
        const node = nodes.get(op.nodeId);
        if (!node) return;
        const resized = {...node, width: op.width, height: op.height};
        nodes.set(op.nodeId, resized);
        spatialIndex.update(resized);
        break;
      }
      case 'addEdge': {
        if (edges.has(op.edge.id)) return;
        insertAt(edges, op.edge.id, op.edge, op.index);
        break;
      }
      case 'removeEdge': {
        edges.delete(op.edgeId);
        break;
      }
      case 'updateNodeColor': {
        const node = nodes.get(op.nodeId);
        if (!node) return;
        const updated: CanvasNode = {...node, color: op.color};
        nodes.set(op.nodeId, updated);
        spatialIndex.update(updated);
        break;
      }
      case 'updateTextNodeText': {
        const node = nodes.get(op.nodeId);
        if (!node || node.type !== 'text') return;
        const updated: TextNode = {...node, text: op.text};
        nodes.set(op.nodeId, updated);
        spatialIndex.update(updated);
        break;
      }
      case 'updateLinkNodeUrl': {
        const node = nodes.get(op.nodeId);
        if (!node || node.type !== 'link') return;
        const updated: LinkNode = {...node, url: op.url};
        nodes.set(op.nodeId, updated);
        spatialIndex.update(updated);
        break;
      }
      case 'updateFileNode': {
        const node = nodes.get(op.nodeId);
        if (!node || node.type !== 'file') return;
        const updated: FileNode = {...node, file: op.file, subpath: op.subpath};
        nodes.set(op.nodeId, updated);
        spatialIndex.update(updated);
        break;
      }
      case 'updateGroupNodeLabel': {
        const node = nodes.get(op.nodeId);
        if (!node || node.type !== 'group') return;
        const updated: GroupNode = {...node, label: op.label};
        nodes.set(op.nodeId, updated);
        spatialIndex.update(updated);
        break;
      }
      case 'updateGroupNodeBackground': {
        const node = nodes.get(op.nodeId);
        if (!node || node.type !== 'group') return;
        const updated: GroupNode = {
          ...node,
          background: op.background,
          backgroundStyle: op.backgroundStyle,
        };
        nodes.set(op.nodeId, updated);
        spatialIndex.update(updated);
        break;
      }
    }
  }

  /** A card's lines, each with its place in the list. */
  function linesOf(nodeId: string): PlacedEdge[] {
    return Array.from(edges.values(), (edge, index) => ({edge, index})).filter(({edge}) => edge.fromNode === nodeId || edge.toNode === nodeId);
  }

  /** A card taken out and put in at `index`, as `node`, with the lines it had. */
  function putBack(node: CanvasNode, index: number): void {
    const was = nodes.get(node.id);
    if (!was) return;
    const lines = linesOf(node.id);
    record({type: 'removeNode', nodeId: node.id, node: was, index: indexIn(nodes, node.id), edges: lines});
    record({type: 'addNode', node, index, edges: lines});
  }

  function getDocument(): CanvasDocument {
    return {
      ...doc,
      nodes: Array.from(nodes.values()),
      edges: Array.from(edges.values()),
    };
  }

  return {
    get document(): CanvasDocument {
      return getDocument();
    },

    history,

    getNode(id: string): CanvasNode | undefined {
      return nodes.get(id);
    },

    getEdge(id: string): CanvasEdge | undefined {
      return edges.get(id);
    },

    getEdgesForNode(nodeId: string): CanvasEdge[] {
      const result: CanvasEdge[] = [];
      for (const edge of edges.values()) {
        if (edge.fromNode === nodeId || edge.toNode === nodeId) {
          result.push(edge);
        }
      }
      return result;
    },

    getNodesInViewport(viewport: Rect): CanvasNode[] {
      return spatialIndex.query(viewport);
    },

    hitTest(x: number, y: number): CanvasNode[] {
      return spatialIndex.queryPoint(x, y);
    },

    addNode(node: CanvasNode): void {
      const op: Operation = {type: 'addNode', node};
      record(op);
    },

    removeNode(nodeId: string): void {
      const node = nodes.get(nodeId);
      if (!node) return;
      const op: Operation = {type: 'removeNode', nodeId, node, index: indexIn(nodes, nodeId), edges: linesOf(nodeId)};
      record(op);
    },

    replaceNode(node: CanvasNode): void {
      if (nodes.has(node.id)) this.transact(() => putBack(node, indexIn(nodes, node.id)));
    },

    placeNode(nodeId: string, index: number): void {
      const node = nodes.get(nodeId);
      if (node && indexIn(nodes, nodeId) !== index) this.transact(() => putBack(node, index));
    },

    moveNode(nodeId: string, x: number, y: number): void {
      const node = nodes.get(nodeId);
      if (!node) return;
      const op: Operation = {
        type: 'moveNode',
        nodeId,
        x,
        y,
        prevX: node.x,
        prevY: node.y,
      };
      record(op);
    },

    resizeNode(nodeId: string, width: number, height: number): void {
      const node = nodes.get(nodeId);
      if (!node) return;
      const op: Operation = {
        type: 'resizeNode',
        nodeId,
        width,
        height,
        prevWidth: node.width,
        prevHeight: node.height,
      };
      record(op);
    },

    addEdge(edge: CanvasEdge): void {
      const op: Operation = {type: 'addEdge', edge};
      record(op);
    },

    removeEdge(edgeId: string): void {
      const edge = edges.get(edgeId);
      if (!edge) return;
      const op: Operation = {type: 'removeEdge', edgeId, edge, index: indexIn(edges, edgeId)};
      record(op);
    },

    replaceEdge(edge: CanvasEdge): void {
      const was = edges.get(edge.id);
      if (!was) return;
      this.transact(() => {
        const index = indexIn(edges, edge.id);
        record({type: 'removeEdge', edgeId: edge.id, edge: was, index});
        record({type: 'addEdge', edge, index});
      });
    },

    updateNodeColor(nodeId: string, color: CanvasColor | undefined): void {
      const node = nodes.get(nodeId);
      if (!node) return;
      const op: Operation = {
        type: 'updateNodeColor',
        nodeId,
        color,
        prevColor: node.color,
      };
      record(op);
    },

    updateTextNodeText(nodeId: string, text: string): void {
      const node = nodes.get(nodeId);
      if (!node || node.type !== 'text') return;
      const op: Operation = {
        type: 'updateTextNodeText',
        nodeId,
        text,
        prevText: node.text,
      };
      record(op);
    },

    updateLinkNodeUrl(nodeId: string, url: string): void {
      const node = nodes.get(nodeId);
      if (!node || node.type !== 'link') return;
      const op: Operation = {
        type: 'updateLinkNodeUrl',
        nodeId,
        url,
        prevUrl: node.url,
      };
      record(op);
    },

    updateFileNode(nodeId: string, file: string, subpath: string | undefined): void {
      const node = nodes.get(nodeId);
      if (!node || node.type !== 'file') return;
      const op: Operation = {
        type: 'updateFileNode',
        nodeId,
        file,
        subpath,
        prevFile: node.file,
        prevSubpath: node.subpath,
      };
      record(op);
    },

    updateGroupNodeLabel(nodeId: string, label: string | undefined): void {
      const node = nodes.get(nodeId);
      if (!node || node.type !== 'group') return;
      const op: Operation = {
        type: 'updateGroupNodeLabel',
        nodeId,
        label,
        prevLabel: node.label,
      };
      record(op);
    },

    updateGroupNodeBackground(
      nodeId: string,
      background: string | undefined,
      backgroundStyle: GroupBackgroundStyle | undefined,
    ): void {
      const node = nodes.get(nodeId);
      if (!node || node.type !== 'group') return;
      const op: Operation = {
        type: 'updateGroupNodeBackground',
        nodeId,
        background,
        backgroundStyle,
        prevBackground: node.background,
        prevBackgroundStyle: node.backgroundStyle,
      };
      record(op);
    },

    transact(change: () => void, name?: string): void {
      // Inside another: part of that one's step.
      if (steps) {
        change();
        return;
      }
      const ops: Operation[] = [];
      steps = ops;
      try {
        change();
      } finally {
        steps = null;
        if (ops.length > 0) {
          const before = name !== undefined && open === name ? history.drop() : undefined;
          const all = joinOperations([...(before ? (before.type === 'batch' ? before.ops : [before]) : []), ...ops]);
          history.record(all.length === 1 ? all[0] : {type: 'batch', ops: all});
          open = name ?? null;
        }
      }
    },

    forget(name: string): boolean {
      if (open !== name) return false;
      open = null;
      const op = history.drop();
      if (!op) return false;
      applyOperation(invertOperation(op));
      return true;
    },

    undo(): boolean {
      open = null;
      const op = history.undo();
      if (!op) return false;
      applyAgain(invertOperation(op));
      return true;
    },

    redo(): boolean {
      open = null;
      const op = history.redo();
      if (!op) return false;
      applyAgain(op);
      return true;
    },
  };
}
