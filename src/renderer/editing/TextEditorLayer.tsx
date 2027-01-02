import React, {useCallback, useEffect, useState} from 'react';
import {Keyboard, Platform, Pressable, StyleSheet, TextInput} from 'react-native';
import Animated, {Easing, useAnimatedStyle, useSharedValue, withTiming, type SharedValue} from 'react-native-reanimated';
import {ON_THE_WAY_MS} from '../../core';
import {NODE} from '../metrics';
import {getNodeColors, getTextColor, type ColorScheme} from '../theme';
import type {CanvasTextEditorProps} from './types';
import type {Writing} from './useCanvasEditing';

/** The size of a card's body text, in the canvas's units. */
const BODY = 13;
/** The least size text is written at, on screen: a card too wide for the screen is written in narrower than it is. */
const READABLE = Platform.OS === 'macos' ? 11 : 15;

/**
 * The card being written in: an editor over its place on the canvas, as wide
 * and as coloured as it is, growing with the text down to the keyboard. A tap
 * beside it is done writing.
 */
export function TextEditorLayer({writing, camera, viewport, insets, colorScheme, renderEditor, onChangeText, reader, onFinish}: {
  writing: Writing;
  camera: {translateX: SharedValue<number>; translateY: SharedValue<number>; scale: SharedValue<number>};
  viewport: {width: number; height: number};
  insets: {top: number; bottom: number};
  colorScheme: ColorScheme;
  renderEditor?: (editor: CanvasTextEditorProps) => React.ReactNode;
  onChangeText: (text: string) => void;
  reader: CanvasTextEditorProps['reader'];
  onFinish: (x: number, y: number) => void;
}) {
  const {card, shown, at} = writing;
  const keyboardTop = useKeyboardTop(viewport.height);
  const [written, setWritten] = useState(0);
  const colors = getNodeColors(card.color, colorScheme);

  // As large as it will be once the camera is there, from the first: it's seen once it is.
  const {s} = at;
  const top = card.y * s + at.ty;
  const fontSize = Math.max(READABLE, BODY * s);
  const padding = NODE.padding * Math.min(s, 1.3);
  const maxHeight = Math.max(80, keyboardTop - insets.bottom - 8 - top);
  const height = Math.min(maxHeight, Math.max(card.height * s, written));
  const width = Math.min(card.width * s, viewport.width - 24);
  // Its words can go to another card while it's written in: it goes there too, once and softly.
  const x = useSharedValue(card.x);
  const y = useSharedValue(card.y);
  useEffect(() => {
    const softly = {duration: ON_THE_WAY_MS, easing: Easing.out(Easing.cubic)};
    x.value = withTiming(card.x, softly);
    y.value = withTiming(card.y, softly);
  }, [card.x, card.y, x, y]);
  const place = useAnimatedStyle(() => ({
    left: x.value * camera.scale.value + camera.translateX.value,
    top: y.value * camera.scale.value + camera.translateY.value,
  }));

  const onHeight = useCallback((h: number) => setWritten(Math.ceil(h)), []);
  const editor: CanvasTextEditorProps = {nodeId: writing.nodeId, text: writing.text, onChangeText, reader, fontSize, padding, maxHeight, onHeight, shown};

  return (
    <>
      {/* With an editor of its own, a host has its own Done: one is enough to be read out. */}
      <Pressable style={StyleSheet.absoluteFill} onPress={event => onFinish(event.nativeEvent.locationX, event.nativeEvent.locationY)} accessible={!renderEditor} accessibilityRole="button" accessibilityLabel="Done" />
      <Animated.View
        style={[
          styles.card,
          {width, height, borderRadius: 8 * s, backgroundColor: colors.card, borderColor: colors.border},
          shown ? null : styles.unsettled,
          place,
        ]}
      >
        {renderEditor ? renderEditor(editor) : <PlainEditor {...editor} color={getTextColor(colorScheme)} />}
      </Animated.View>
    </>
  );
}

/** The editor of a host that brings none: the card's Markdown as it's written. */
function PlainEditor({text, onChangeText, fontSize, padding, onHeight, color}: CanvasTextEditorProps & {color: string}) {
  return (
    <TextInput
      autoFocus
      multiline
      defaultValue={text}
      onChangeText={onChangeText}
      onContentSizeChange={event => onHeight(event.nativeEvent.contentSize.height + padding * 2)}
      style={[styles.plain, {fontSize, lineHeight: fontSize * (18 / 13), padding, color}]}
    />
  );
}

/** The top of the keyboard in a view that reaches the bottom of the screen, or the view's bottom without one. */
function useKeyboardTop(height: number): number {
  const [keyboard, setKeyboard] = useState(() => Keyboard.metrics()?.height ?? 0);
  useEffect(() => {
    const change = Keyboard.addListener('keyboardWillChangeFrame', event => setKeyboard(event.endCoordinates.height));
    const shown = Keyboard.addListener('keyboardDidShow', event => setKeyboard(event.endCoordinates.height));
    const hidden = Keyboard.addListener('keyboardDidHide', () => setKeyboard(0));
    return () => {
      change.remove();
      shown.remove();
      hidden.remove();
    };
  }, []);
  return height - keyboard;
}

const styles = StyleSheet.create({
  unsettled: {opacity: 0},
  card: {position: 'absolute', overflow: 'hidden', borderWidth: 1},
  plain: {flex: 1, textAlignVertical: 'top'},
});
