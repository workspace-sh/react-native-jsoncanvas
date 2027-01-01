import React, {forwardRef, useImperativeHandle} from 'react';
import {View} from 'react-native';
import type {CanvasKeysHandle, CanvasKeysProps} from './CanvasKeys.types';

export type {CanvasKeysHandle} from './CanvasKeys.types';

/** What the canvas is in. On the Mac it takes the keys that edit it (`CanvasKeys.macos.tsx`). */
export const CanvasKeys = forwardRef<CanvasKeysHandle, CanvasKeysProps>(function CanvasKeys({style, children}, ref) {
  useImperativeHandle(ref, () => ({focus: () => {}}));
  return <View style={style}>{children}</View>;
});
