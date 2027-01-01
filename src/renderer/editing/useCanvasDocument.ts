import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {createCanvasState, keepUnchanged, parseCanvas, sameDocument, serializeCanvas, type CanvasDocument, type CanvasState} from '../../core';

/** How many of its own versions a canvas remembers having handed out: more than a host saves behind. */
const REMEMBERED = 50;

interface Held {
  /** What `content` was when it was last read. */
  content: string;
  documentId: string | undefined;
  state: CanvasState | null;
  /** Counts every version, read or edited. */
  revision: number;
  /** One for each canvas opened: the camera is fitted once to each. */
  opened: number;
  /** What was handed to the host and hasn't come back as `content` yet. */
  handedOut: string[];
  /** The canvas as the host last had it, read or handed out. */
  given: CanvasDocument | null;
}

/** The canvas's text, when the host hasn't got it as it is now: one that holds the same is no change, however its file is laid out. */
function unsaved({state, given, content, handedOut}: Held): string | null {
  if (!state || (given && sameDocument(state.document, given))) return null;
  const text = serializeCanvas(state.document, content);
  return text === (handedOut.at(-1) ?? content) ? null : text;
}

/**
 * The canvas that's shown: read from `content`, and changed by `change`.
 *
 * What a change makes is handed to the host (`onChange`), which gives it back
 * as `content` once it's saved. Its own text coming back is not a new
 * document, however late: only a `content` it didn't write itself is read.
 * With the same `documentId` that is the same canvas changed elsewhere: the
 * camera stays, and so does what can be undone.
 *
 * Another `documentId` is another canvas in the same view. Before this one
 * is let go, `leaving` puts what's still being written into it, and it's
 * handed to the `onChange` it was shown with, not to the next canvas's.
 */
export function useCanvasDocument(content: string, documentId: string | undefined, onChange: ((content: string) => void) | undefined) {
  const held = useRef<Held | null>(null);
  const [, setDrawn] = useState(0);
  /** Ends what's being written, into the canvas as it is. False when nothing was: every other change is handed out as it's made. */
  const leaving = useRef<(() => boolean) | null>(null);
  const onChangeRef = useRef(onChange);
  const left = useRef<(() => void)[]>([]);

  const before = held.current;
  if (before?.state && before.documentId !== documentId && leaving.current?.()) {
    const text = unsaved(before);
    const to = onChangeRef.current;
    if (text !== null) left.current.push(() => to?.(text));
  }
  const sameCanvas = before !== null && documentId !== undefined && before.documentId === documentId;
  if (before === null || before.documentId !== documentId || before.content !== content) {
    const mine = before !== null && before.documentId === documentId ? before.handedOut.lastIndexOf(content) : -1;
    if (before !== null && mine !== -1) {
      held.current = {...before, content, handedOut: before.handedOut.slice(mine + 1)};
    } else {
      let state: CanvasState | null = null;
      try {
        const doc = parseCanvas(content);
        state = sameCanvas && before.state ? createCanvasState(keepUnchanged(doc, before.state.document), before.state.history) : createCanvasState(doc);
      } catch {
        // Not a canvas: said so where it would be drawn.
      }
      held.current = {
        content,
        documentId,
        state,
        revision: (before?.revision ?? 0) + 1,
        opened: (before?.opened ?? 0) + (sameCanvas ? 0 : 1),
        handedOut: [],
        given: state?.document ?? null,
      };
    }
  }
  const {state, revision, opened} = held.current!;

  onChangeRef.current = onChange;
  useEffect(() => {
    for (const handOver of left.current.splice(0)) handOver();
  });

  /** Hand the canvas as it is now to the host. */
  const handOut = useCallback(() => {
    const now = held.current;
    if (!now?.state) return;
    const text = unsaved(now);
    if (text === null) return;
    now.given = now.state.document;
    now.handedOut = [...now.handedOut, text].slice(-REMEMBERED);
    onChangeRef.current?.(text);
  }, []);

  /** Draw the canvas as it is now. The version it will be drawn as. */
  const draw = useCallback((): number => {
    const now = held.current!;
    now.revision += 1;
    setDrawn(now.revision);
    return now.revision;
  }, []);

  // A new object for each version: what's worked out from it is worked out again.
  const document = useMemo(() => (revision >= 0 ? (state?.document ?? null) : null), [state, revision]);

  const current = useCallback((): CanvasState | null => held.current?.state ?? null, []);
  return {state, document, revision, opened, current, handOut, draw, leaving};
}
