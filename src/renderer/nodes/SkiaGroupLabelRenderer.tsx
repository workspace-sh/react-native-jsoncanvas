import React, {memo} from 'react';
import {Text, RoundedRect, matchFont} from 'react-native-skia';
import {canvasFont} from '../fonts';
import type {GroupNode} from '../../core';
import {getNodeColors, type ColorScheme} from '../theme';
import {GROUP_LABEL} from '../metrics';
import {FONT_SIZE, SYSTEM_FONT} from '../typography';

interface Props {
  node: GroupNode;
  colorScheme: ColorScheme;
  offsetX: number;
  offsetY: number;
}


let _font: ReturnType<typeof matchFont> | null = null;
function getFont() {
  if (!_font) _font = canvasFont({fontFamily: SYSTEM_FONT, fontSize: FONT_SIZE.groupLabel, fontWeight: 'bold'});
  return _font;
}

/**
 * Renders group node label pills via Skia, bypassing the
 * react-native-macos Text rendering limitation.
 */
function SkiaGroupLabelRendererView({node, colorScheme, offsetX, offsetY}: Props) {
  const font = getFont();
  if (!font || !node.label) return null;

  const colors = getNodeColors(node.color, colorScheme);
  const textWidth = font.measureText(node.label).width;
  const pillWidth = textWidth + GROUP_LABEL.paddingX * 2;
  const pillHeight = FONT_SIZE.groupLabel + GROUP_LABEL.paddingY * 2;

  const x = node.x + offsetX;
  const y = node.y + offsetY - pillHeight - 8;

  return (
    <>
      <RoundedRect
        x={x}
        y={y}
        width={pillWidth}
        height={pillHeight}
        r={6}
        color={colors.active}
      />
      <Text
        x={x + GROUP_LABEL.paddingX}
        y={y + GROUP_LABEL.paddingY + FONT_SIZE.groupLabel}
        text={node.label}
        font={font}
        color={colors.onActive}
      />
    </>
  );
}

/** Memoised: a culling update re-renders only the nodes entering or leaving, not every visible one. */
export const SkiaGroupLabelRenderer = memo(SkiaGroupLabelRendererView);
