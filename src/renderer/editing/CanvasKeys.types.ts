import type {ReactNode} from 'react';
import type {StyleProp, ViewStyle} from 'react-native';
import type {CanvasEditor} from './types';

export interface CanvasKeysHandle {
  /** The keyboard is the canvas's from here. */
  focus: () => void;
}

export interface CanvasKeysProps {
  editor: CanvasEditor;
  /** The canvas can be edited: without it, no key is taken. */
  enabled: boolean;
  style: StyleProp<ViewStyle>;
  children: ReactNode;
}
