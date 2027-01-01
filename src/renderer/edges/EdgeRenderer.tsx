import React, {useMemo, memo} from 'react';
import {
  Path,
  Skia,
  Text,
  RoundedRect,
  Group,
  matchFont,
} from 'react-native-skia';
import {canvasFont} from '../fonts';
import type {CanvasEdge, CanvasNode, Rect} from '../../core';
import {connectionPoint, controlPoints, endAngle} from '../../core/line-geometry';
import {devFlags} from '../devFlags';
import {EDGE_LABEL_TEXT_COLOR, resolveEdgeColor} from '../theme';
import {EDGE_LABEL} from '../metrics';
import {FONT_SIZE, SYSTEM_FONT} from '../typography';

interface Props {
  edge: CanvasEdge;
  fromNode: CanvasNode;
  toNode: CanvasNode;
  offsetX?: number;
  offsetY?: number;
}

let _labelFont: ReturnType<typeof matchFont> | null = null;
function getLabelFont() {
  if (!_labelFont) _labelFont = canvasFont({fontFamily: SYSTEM_FONT, fontSize: FONT_SIZE.edgeLabel});
  return _labelFont;
}

function moved({x, y, width, height}: CanvasNode, offsetX: number, offsetY: number): Rect {
  return {x: x + offsetX, y: y + offsetY, width, height};
}

function makeArrowPath(
  x: number,
  y: number,
  angle: number,
  size: number,
) {
  const a1 = angle + Math.PI * 0.8;
  const a2 = angle - Math.PI * 0.8;
  return Skia.PathBuilder.Make()
    .moveTo(x, y)
    .lineTo(x + size * Math.cos(a1), y + size * Math.sin(a1))
    .lineTo(x + size * Math.cos(a2), y + size * Math.sin(a2))
    .close()
    .detach();
}

function EdgeRendererMemoized({edge, fromNode, toNode, offsetX = 0, offsetY = 0}: Props) {
  const color = resolveEdgeColor(edge.color);
  const showFromArrow = edge.fromEnd === 'arrow';
  const showToArrow = edge.toEnd !== 'none';

  // Fine-grained deps on fromNode/toNode geometry fields (rather than the
  // whole node objects). Intentional — re-memoise only when geometry
  // actually changes, not on every object-identity churn. The exhaustive-deps
  // rule can't statically prove this is complete because the closure also
  // passes the whole node into connectionPoint, so suppress it on the
  // deps array below.
  const geometry = useMemo(() => {
    const from = connectionPoint(moved(fromNode, offsetX, offsetY), edge.fromSide);
    const to = connectionPoint(moved(toNode, offsetX, offsetY), edge.toSide);
    const {cp1, cp2} = controlPoints(from, to, edge.fromSide, edge.toSide);
    return {from, to, cp1, cp2};
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    fromNode.x, fromNode.y, fromNode.width, fromNode.height,
    toNode.x, toNode.y, toNode.width, toNode.height,
    edge.fromSide, edge.toSide, offsetX, offsetY,
  ]);

  const curvePath = useMemo(
    () =>
      Skia.PathBuilder.Make()
        .moveTo(geometry.from.x, geometry.from.y)
        .cubicTo(
          geometry.cp1.x,
          geometry.cp1.y,
          geometry.cp2.x,
          geometry.cp2.y,
          geometry.to.x,
          geometry.to.y,
        )
        .detach(),
    [geometry],
  );

  const {fromArrowPath, toArrowPath} = useMemo(() => {
    const fAngle = endAngle(geometry.from, geometry.cp1);
    const tAngle = endAngle(geometry.to, geometry.cp2);
    return {
      fromArrowPath: showFromArrow ? makeArrowPath(geometry.from.x, geometry.from.y, fAngle, 8) : null,
      toArrowPath: showToArrow ? makeArrowPath(geometry.to.x, geometry.to.y, tAngle, 8) : null,
    };
  }, [geometry, showFromArrow, showToArrow]);

  const label = edge.label;
  const midX = 0.125 * geometry.from.x + 0.375 * geometry.cp1.x + 0.375 * geometry.cp2.x + 0.125 * geometry.to.x;
  const midY = 0.125 * geometry.from.y + 0.375 * geometry.cp1.y + 0.375 * geometry.cp2.y + 0.125 * geometry.to.y;
  const labelWidth = label ? getLabelFont().measureText(label).width + EDGE_LABEL.paddingX * 2 : 0;
  const labelHeight = label ? FONT_SIZE.edgeLabel + EDGE_LABEL.paddingY * 2 : 0;

  return (
    <>
      <Path path={curvePath} color={color} strokeWidth={2} style="stroke" />
      {fromArrowPath && <Path path={fromArrowPath} color={color} style="fill" />}
      {toArrowPath && <Path path={toArrowPath} color={color} style="fill" />}
      {label && (
        <Group>
          <RoundedRect
            x={midX - labelWidth / 2}
            y={midY - labelHeight / 2}
            width={labelWidth}
            height={labelHeight}
            r={EDGE_LABEL.radius}
            color={color}
          />
          <Text
            x={midX - labelWidth / 2 + EDGE_LABEL.paddingX}
            y={midY + 4}
            text={label}
            font={getLabelFont()}
            color={EDGE_LABEL_TEXT_COLOR}
          />
        </Group>
      )}
    </>
  );
}

function EdgeRendererInline({edge, fromNode, toNode, offsetX = 0, offsetY = 0}: Props) {
  const from = connectionPoint(moved(fromNode, offsetX, offsetY), edge.fromSide);
  const to = connectionPoint(moved(toNode, offsetX, offsetY), edge.toSide);
  const color = resolveEdgeColor(edge.color);
  const {cp1, cp2} = controlPoints(from, to, edge.fromSide, edge.toSide);

  const showFromArrow = edge.fromEnd === 'arrow';
  const showToArrow = edge.toEnd !== 'none';

  const curvePath = useMemo(
    () =>
      Skia.PathBuilder.Make()
        .moveTo(from.x, from.y)
        .cubicTo(cp1.x, cp1.y, cp2.x, cp2.y, to.x, to.y)
        .detach(),
    [from.x, from.y, cp1.x, cp1.y, cp2.x, cp2.y, to.x, to.y],
  );

  // Arrow angles follow the bezier tangent at the endpoints
  const fromAngle = endAngle(from, cp1);
  const toAngle = endAngle(to, cp2);

  const fromArrowPath = useMemo(
    () => (showFromArrow ? makeArrowPath(from.x, from.y, fromAngle, 8) : null),
    [from.x, from.y, fromAngle, showFromArrow],
  );
  const toArrowPath = useMemo(
    () => (showToArrow ? makeArrowPath(to.x, to.y, toAngle, 8) : null),
    [to.x, to.y, toAngle, showToArrow],
  );

  // Label at curve midpoint (t=0.5 of the bezier)
  const label = edge.label;
  const midX = 0.125 * from.x + 0.375 * cp1.x + 0.375 * cp2.x + 0.125 * to.x;
  const midY = 0.125 * from.y + 0.375 * cp1.y + 0.375 * cp2.y + 0.125 * to.y;
  const labelWidth = label ? getLabelFont().measureText(label).width + EDGE_LABEL.paddingX * 2 : 0;
  const labelHeight = label ? FONT_SIZE.edgeLabel + EDGE_LABEL.paddingY * 2 : 0;

  return (
    <>
      <Path
        path={curvePath}
        color={color}
        strokeWidth={2}
        style="stroke"
      />
      {fromArrowPath && <Path path={fromArrowPath} color={color} style="fill" />}
      {toArrowPath && <Path path={toArrowPath} color={color} style="fill" />}
      {label && (
        <Group>
          <RoundedRect
            x={midX - labelWidth / 2}
            y={midY - labelHeight / 2}
            width={labelWidth}
            height={labelHeight}
            r={EDGE_LABEL.radius}
            color={color}
          />
          <Text
            x={midX - labelWidth / 2 + EDGE_LABEL.paddingX}
            y={midY + 4}
            text={label}
            font={getLabelFont()}
            color={EDGE_LABEL_TEXT_COLOR}
          />
        </Group>
      )}
    </>
  );
}

function EdgeRendererView(props: Props) {
  return devFlags.memoizeEdgeGeometry
    ? <EdgeRendererMemoized {...props} />
    : <EdgeRendererInline {...props} />;
}

/** Memoised: a culling update re-renders only the nodes entering or leaving, not every visible one. */
export const EdgeRenderer = memo(EdgeRendererView);
