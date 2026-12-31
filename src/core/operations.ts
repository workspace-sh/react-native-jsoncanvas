import type {CanvasNode, CanvasEdge, CanvasColor, GroupBackgroundStyle} from './types';

/** A line and its place in the document's list. */
export interface PlacedEdge {
  edge: CanvasEdge;
  index: number;
}

export type Operation =
  // `index` is the node's place in the list (its stacking order); absent, on
  // top. `edges` are the lines that go and come back with it.
  | {type: 'addNode'; node: CanvasNode; index?: number; edges?: PlacedEdge[]}
  | {type: 'removeNode'; nodeId: string; node: CanvasNode; index?: number; edges?: PlacedEdge[]}
  | {type: 'moveNode'; nodeId: string; x: number; y: number; prevX: number; prevY: number}
  | {
      type: 'resizeNode';
      nodeId: string;
      width: number;
      height: number;
      prevWidth: number;
      prevHeight: number;
    }
  | {type: 'addEdge'; edge: CanvasEdge; index?: number}
  | {type: 'removeEdge'; edgeId: string; edge: CanvasEdge; index?: number}
  // Several changes that are one step to undo: a card resized from its top
  // left corner (moved and resized), a group moved with what's in it.
  | {type: 'batch'; ops: Operation[]}
  // Per-field update variants. Each carries the new value and the prev value
  // for invertOperation. Replaces the old `updateNodeContent` / `Partial<T>`
  // shape that didn't translate cleanly to a Rust enum over JSI/wasm-bindgen.
  // x / y / width / height live in moveNode / resizeNode above and are
  // intentionally not included here.
  | {
      type: 'updateNodeColor';
      nodeId: string;
      color: CanvasColor | undefined;
      prevColor: CanvasColor | undefined;
    }
  | {
      type: 'updateTextNodeText';
      nodeId: string;
      text: string;
      prevText: string;
    }
  | {
      type: 'updateLinkNodeUrl';
      nodeId: string;
      url: string;
      prevUrl: string;
    }
  | {
      type: 'updateFileNode';
      nodeId: string;
      file: string;
      subpath: string | undefined;
      prevFile: string;
      prevSubpath: string | undefined;
    }
  | {
      type: 'updateGroupNodeLabel';
      nodeId: string;
      label: string | undefined;
      prevLabel: string | undefined;
    }
  | {
      type: 'updateGroupNodeBackground';
      nodeId: string;
      background: string | undefined;
      backgroundStyle: GroupBackgroundStyle | undefined;
      prevBackground: string | undefined;
      prevBackgroundStyle: GroupBackgroundStyle | undefined;
    };

export function invertOperation(op: Operation): Operation {
  switch (op.type) {
    case 'addNode':
      return {type: 'removeNode', nodeId: op.node.id, node: op.node, index: op.index, edges: op.edges};
    case 'removeNode':
      return {type: 'addNode', node: op.node, index: op.index, edges: op.edges};
    case 'batch':
      return {type: 'batch', ops: op.ops.map(invertOperation).reverse()};
    case 'moveNode':
      return {
        type: 'moveNode',
        nodeId: op.nodeId,
        x: op.prevX,
        y: op.prevY,
        prevX: op.x,
        prevY: op.y,
      };
    case 'resizeNode':
      return {
        type: 'resizeNode',
        nodeId: op.nodeId,
        width: op.prevWidth,
        height: op.prevHeight,
        prevWidth: op.width,
        prevHeight: op.height,
      };
    case 'addEdge':
      return {type: 'removeEdge', edgeId: op.edge.id, edge: op.edge, index: op.index};
    case 'removeEdge':
      return {type: 'addEdge', edge: op.edge, index: op.index};
    case 'updateNodeColor':
      return {
        type: 'updateNodeColor',
        nodeId: op.nodeId,
        color: op.prevColor,
        prevColor: op.color,
      };
    case 'updateTextNodeText':
      return {
        type: 'updateTextNodeText',
        nodeId: op.nodeId,
        text: op.prevText,
        prevText: op.text,
      };
    case 'updateLinkNodeUrl':
      return {
        type: 'updateLinkNodeUrl',
        nodeId: op.nodeId,
        url: op.prevUrl,
        prevUrl: op.url,
      };
    case 'updateFileNode':
      return {
        type: 'updateFileNode',
        nodeId: op.nodeId,
        file: op.prevFile,
        subpath: op.prevSubpath,
        prevFile: op.file,
        prevSubpath: op.subpath,
      };
    case 'updateGroupNodeLabel':
      return {
        type: 'updateGroupNodeLabel',
        nodeId: op.nodeId,
        label: op.prevLabel,
        prevLabel: op.label,
      };
    case 'updateGroupNodeBackground':
      return {
        type: 'updateGroupNodeBackground',
        nodeId: op.nodeId,
        background: op.prevBackground,
        backgroundStyle: op.prevBackgroundStyle,
        prevBackground: op.background,
        prevBackgroundStyle: op.backgroundStyle,
      };
  }
}

// Value-oriented history: stacks only, no callbacks crossing the boundary.
// Callers apply ops themselves; the history just tracks what can be un/redone.
// Shape chosen to translate cleanly to a future Rust core over JSI/wasm-bindgen.
/**
 * A step's changes with those that only led to a later one left out: a text
 * written letter by letter is the text before and the text after, not one
 * change for each letter.
 */
export function joinOperations(ops: Operation[]): Operation[] {
  const out: Operation[] = [];
  for (const op of ops) {
    const at = out.findIndex(o => o.type === op.type && 'nodeId' in o && 'nodeId' in op && o.nodeId === op.nodeId);
    const before = out[at];
    if (before?.type === 'updateTextNodeText' && op.type === 'updateTextNodeText') out[at] = {...before, text: op.text};
    else if (before?.type === 'resizeNode' && op.type === 'resizeNode') out[at] = {...before, width: op.width, height: op.height};
    else out.push(op);
  }
  return out;
}

export interface CanvasCommandHistory {
  /** Push a freshly-executed op onto the undo stack and clear redo. */
  record(op: Operation): void;
  /** Pop the most recent op from undo and move it to redo; caller inverts and applies it. */
  undo(): Operation | undefined;
  /** Pop the most recent op from redo and move it back to undo; caller applies it. */
  redo(): Operation | undefined;
  /** The most recent op, taken off as if it had never been; caller inverts and applies it, or records what replaces it. */
  drop(): Operation | undefined;
  canUndo: boolean;
  canRedo: boolean;
}

export function createCommandHistory(): CanvasCommandHistory {
  const undoStack: Operation[] = [];
  const redoStack: Operation[] = [];

  return {
    record(op: Operation): void {
      undoStack.push(op);
      redoStack.length = 0;
    },

    undo(): Operation | undefined {
      const op = undoStack.pop();
      if (!op) return undefined;
      redoStack.push(op);
      return op;
    },

    redo(): Operation | undefined {
      const op = redoStack.pop();
      if (!op) return undefined;
      undoStack.push(op);
      return op;
    },

    drop(): Operation | undefined {
      return undoStack.pop();
    },

    get canUndo(): boolean {
      return undoStack.length > 0;
    },

    get canRedo(): boolean {
      return redoStack.length > 0;
    },
  };
}
