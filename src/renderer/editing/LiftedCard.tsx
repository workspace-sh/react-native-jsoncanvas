import React from 'react';
import {Circle, Group, Path, Picture, RoundedRect, Shadow, type SkPicture} from 'react-native-skia';
import {useDerivedValue, type SharedValue} from 'react-native-reanimated';
import type {CanvasEdge, CanvasNode, Rect} from '../../core';
import {edgePaths} from '../../core/line-geometry';
import {resolveEdgeColor} from '../theme';
import {DOT_AWAY} from '../../core/hits';
import {frameOf, type Drawing, type FrameValues} from './types';

/** The lifted card's drawing, and where it was drawn: it's moved by the difference to where the card is now. */
export interface LiftedDrawing {
  picture: SkPicture;
  x: number;
  y: number;
}

interface LineProps {
  edge: CanvasEdge;
  /** The other card, which stays where it is. */
  other: Rect;
  /** Whether the line starts at the lifted card. */
  fromLifted: boolean;
  /** The end in the lifted card, from the leading card's corner (what's in a group moves with it); null is the leading card itself, which can change size. */
  within: Rect | null;
  frame: FrameValues;
  shown: SharedValue<number>;
}

/** A line between a lifted card and one that isn't: it follows the drag on the UI thread. Its label waits for the drop. */
export function LiftedLine({edge, other, fromLifted, within, frame, shown}: LineProps) {
  const paths = useDerivedValue(() => {
    'worklet';
    const f = frameOf(frame);
    const mine = within ? {x: f.x + within.x, y: f.y + within.y, width: within.width, height: within.height} : f;
    return edgePaths(fromLifted ? mine : other, fromLifted ? other : mine, {
      fromSide: edge.fromSide,
      toSide: edge.toSide,
      fromEnd: edge.fromEnd,
      toEnd: edge.toEnd,
    });
  }, [edge, other, fromLifted, within]);
  const curve = useDerivedValue(() => paths.value.curve);
  const arrows = useDerivedValue(() => paths.value.arrows || 'M 0 0');
  const color = resolveEdgeColor(edge.color);
  return (
    <Group opacity={shown}>
      <Path path={curve} color={color} strokeWidth={2} style="stroke" />
      <Path path={arrows} color={color} style="fill" />
    </Group>
  );
}

/** The lifted card itself, over everything, with a shadow while it's held. */
export function LiftedCard({node, frame, held, shown, drawing}: {
  node: CanvasNode;
  frame: FrameValues;
  held: SharedValue<number>;
  shown: SharedValue<number>;
  drawing: SharedValue<LiftedDrawing | null>;
}) {
  const transform = useDerivedValue(() => {
    'worklet';
    const d = drawing.value;
    return [{translateX: d ? frame.x.value - d.x : 0}, {translateY: d ? frame.y.value - d.y : 0}];
  });
  const picture = useDerivedValue(() => drawing.value?.picture as SkPicture);
  const opacity = useDerivedValue(() => (drawing.value ? shown.value : 0));
  const shadow = useDerivedValue(() => held.value * shown.value);
  return (
    <>
      {/* A group is see-through: a shadow would show inside it. */}
      {node.type !== 'group' && (
        <Group opacity={shadow}>
          <RoundedRect x={frame.x} y={frame.y} width={frame.width} height={frame.height} r={8} color="black">
            <Shadow dx={0} dy={6} blur={14} color="rgba(0,0,0,0.35)" shadowOnly />
          </RoundedRect>
        </Group>
      )}
      <Group transform={transform} opacity={opacity}>
        <Picture picture={picture} />
      </Group>
    </>
  );
}

const HANDLE_RADIUS = 6;
const DOT_RADIUS = 5;

/** The selected card's outline, its four handles, and the dot at each side that a line is drawn from: over the canvas, the same size on screen at every zoom. */
export function SelectionOutline({frame, drawing, camera, tint, visible}: {
  frame: FrameValues;
  drawing: Drawing;
  camera: {translateX: SharedValue<number>; translateY: SharedValue<number>; scale: SharedValue<number>};
  tint: string;
  visible: boolean;
}) {
  // Just outside the card, so its own border shows.
  const x = useDerivedValue(() => frame.x.value * camera.scale.value + camera.translateX.value - 2);
  const y = useDerivedValue(() => frame.y.value * camera.scale.value + camera.translateY.value - 2);
  const width = useDerivedValue(() => frame.width.value * camera.scale.value + 4);
  const height = useDerivedValue(() => frame.height.value * camera.scale.value + 4);
  const right = useDerivedValue(() => x.value + width.value);
  const bottom = useDerivedValue(() => y.value + height.value);
  const r = useDerivedValue(() => 8 * camera.scale.value + 2);
  const cx = useDerivedValue(() => x.value + width.value / 2);
  const cy = useDerivedValue(() => y.value + height.value / 2);
  const above = useDerivedValue(() => y.value + 2 - DOT_AWAY);
  const below = useDerivedValue(() => bottom.value - 2 + DOT_AWAY);
  const before = useDerivedValue(() => x.value + 2 - DOT_AWAY);
  const after = useDerivedValue(() => right.value - 2 + DOT_AWAY);
  const dots = useDerivedValue(() => (drawing.side.value === null ? 1 : 0));
  return (
    <Group opacity={visible ? 1 : 0}>
      <RoundedRect x={x} y={y} width={width} height={height} r={r} style="stroke" strokeWidth={2} color={tint} />
      <Handle x={x} y={y} tint={tint} />
      <Handle x={right} y={y} tint={tint} />
      <Handle x={x} y={bottom} tint={tint} />
      <Handle x={right} y={bottom} tint={tint} />
      <Group opacity={dots}>
        <Circle cx={cx} cy={above} r={DOT_RADIUS} color={tint} />
        <Circle cx={after} cy={cy} r={DOT_RADIUS} color={tint} />
        <Circle cx={cx} cy={below} r={DOT_RADIUS} color={tint} />
        <Circle cx={before} cy={cy} r={DOT_RADIUS} color={tint} />
      </Group>
    </Group>
  );
}

function Handle({x, y, tint}: {x: SharedValue<number>; y: SharedValue<number>; tint: string}) {
  return (
    <>
      <Circle cx={x} cy={y} r={HANDLE_RADIUS} color="white" />
      <Circle cx={x} cy={y} r={HANDLE_RADIUS} color={tint} style="stroke" strokeWidth={2} />
    </>
  );
}
