import React, {forwardRef, useCallback, useImperativeHandle, useRef, type ComponentType, type ReactNode} from 'react';
import {View, type StyleProp, type ViewStyle} from 'react-native';
import type {CanvasKeysHandle, CanvasKeysProps} from './CanvasKeys.types';
import {keyAction, KEYS, type KeyPress} from './keys';

export type {CanvasKeysHandle} from './CanvasKeys.types';

interface MacKeyEvent {
  nativeEvent: KeyPress;
  target: unknown;
  currentTarget: unknown;
}

// react-native-macos's View takes these; React Native's own types don't have them.
const KeyView = View as unknown as ComponentType<{
  ref?: unknown;
  focusable?: boolean;
  enableFocusRing?: boolean;
  keyDownEvents?: KeyPress[];
  onKeyDown?: (event: MacKeyEvent) => void;
  style?: StyleProp<ViewStyle>;
  children?: ReactNode;
}>;

/** What the canvas is in: once it's been pressed it has the keyboard, and the keys that edit it go no further. */
export const CanvasKeys = forwardRef<CanvasKeysHandle, CanvasKeysProps>(function CanvasKeys({editor, enabled, style, children}, ref) {
  const view = useRef<{focus?: () => void} | null>(null);
  useImperativeHandle(ref, () => ({focus: () => view.current?.focus?.()}));
  const onKeyDown = useCallback((event: MacKeyEvent) => {
    // A key pressed in a card's editor comes up through here too: it's the editor's, but for Escape.
    const inEditor = event.target !== event.currentTarget;
    if (inEditor && event.nativeEvent.key !== 'Escape') return;
    keyAction(event.nativeEvent, editor, inEditor);
  }, [editor]);
  return (
    <KeyView ref={view} focusable={enabled} enableFocusRing={false} keyDownEvents={enabled ? KEYS : []} onKeyDown={onKeyDown} style={style}>
      {children}
    </KeyView>
  );
});
