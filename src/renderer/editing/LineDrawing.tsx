import React, {useEffect} from 'react';
import {Group, Path, RoundedRect} from 'react-native-skia';
import {useDerivedValue, type SharedValue} from 'react-native-reanimated';
import {connectionPoint, edgePaths, sideTowards, type CanvasEdge, type CanvasNode} from '../../core';
import {EdgeRenderer} from '../edges/EdgeRenderer';
import type {Drawing} from './types';

interface Camera {
  translateX: SharedValue<number>;
  translateY: SharedValue<number>;
  scale: SharedValue<number>;
}

function useCanvasTransform(camera: Camera) {
  return useDerivedValue(() => [{translateX: camera.translateX.value}, {translateY: camera.translateY.value}, {scale: camera.scale.value}]);
}

/** Drawn as wide on screen at every zoom. */
function useWidth(camera: Camera, points: number) {
  return useDerivedValue(() => points / camera.scale.value, [points]);
}

/** The line being drawn from the selected card, the card it would join, and the guides a moved card is in line by. */
export function LineDrawing({drawing, drawn, camera, tint}: {
  drawing: Drawing;
  /** The version of the document the recording drawn is of. */
  drawn: number;
  camera: Camera;
  tint: string;
}) {
  const {side, from: start, tip, target, until, guides} = drawing;
  // The recording has the line now: this one goes.
  useEffect(() => {
    if (until.value !== Infinity && drawn >= until.value) {
      side.value = null;
      target.value = null;
    }
  }, [drawn, until, side, target]);
  const transform = useCanvasTransform(camera);
  const thin = useWidth(camera, 1);
  const outline = useWidth(camera, 3);
  const paths = useDerivedValue(() => {
    'worklet';
    if (side.value === null || drawn >= until.value) return {curve: 'M 0 0', arrows: 'M 0 0'};
    const from = start.value;
    const to = target.value ?? {x: tip.value.x, y: tip.value.y, width: 0, height: 0};
    const out = connectionPoint(from, side.value);
    // On nothing it arrives as it would at a card there: along the way it's mostly going.
    const toSide = target.value
      ? sideTowards(to, out)
      : Math.abs(tip.value.x - out.x) > Math.abs(tip.value.y - out.y)
        ? tip.value.x > out.x ? 'left' : 'right'
        : tip.value.y > out.y ? 'top' : 'bottom';
    return edgePaths(from, to, {fromSide: side.value, toSide});
  }, [drawn]);
  const curve = useDerivedValue(() => paths.value.curve);
  const arrows = useDerivedValue(() => paths.value.arrows || 'M 0 0');
  const shown = useDerivedValue(() => (side.value !== null && drawn < until.value ? 1 : 0), [drawn]);
  const over = useDerivedValue(() => (target.value !== null ? shown.value : 0));
  const x = useDerivedValue(() => (target.value?.x ?? 0) - outline.value / 2);
  const y = useDerivedValue(() => (target.value?.y ?? 0) - outline.value / 2);
  const width = useDerivedValue(() => (target.value?.width ?? 0) + outline.value);
  const height = useDerivedValue(() => (target.value?.height ?? 0) + outline.value);
  const across = useDerivedValue(() => {
    'worklet';
    const lines = guides.value.map(g => ('x' in g ? `M ${g.x} ${g.from} L ${g.x} ${g.to}` : `M ${g.from} ${g.y} L ${g.to} ${g.y}`));
    return lines.length > 0 ? lines.join(' ') : 'M 0 0';
  });
  return (
    <Group transform={transform}>
      <Path path={across} color={tint} style="stroke" strokeWidth={thin} />
      <Group opacity={over}>
        <RoundedRect x={x} y={y} width={width} height={height} r={8} color={tint} style="stroke" strokeWidth={outline} />
      </Group>
      <Group opacity={shown}>
        <Path path={curve} color={tint} style="stroke" strokeWidth={2} />
        <Path path={arrows} color={tint} style="fill" />
      </Group>
    </Group>
  );
}

/** The selected line, edged in the selection's colour: over it, as itself, so that its own colour and label show. */
export function LineOutline({edge, from, to, tint, camera}: {edge: CanvasEdge; from: CanvasNode; to: CanvasNode; tint: string; camera: Camera}) {
  const transform = useCanvasTransform(camera);
  const halo = useWidth(camera, 8);
  const {curve, arrows} = edgePaths(from, to, edge);
  // An end with no side named runs on to the card's middle, under the card: so does this.
  const over = [edge.fromSide ? null : from, edge.toSide ? null : to].flatMap(n => (n && n.type !== 'group' ? [`M ${n.x} ${n.y} h ${n.width} v ${n.height} h ${-n.width} Z`] : [])).join(' ');
  return (
    <Group transform={transform} {...(over === '' ? null : {clip: over, invertClip: true})}>
      <Path path={curve} color={tint} style="stroke" strokeWidth={halo} strokeCap="round" />
      {arrows !== '' && <Path path={arrows} color={tint} style="stroke" strokeWidth={halo} strokeJoin="round" />}
      <EdgeRenderer edge={edge} fromNode={from} toNode={to} />
    </Group>
  );
}
