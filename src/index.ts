// Core — pure-TS JSON Canvas parser, types, spatial index, state.
export type {
  CanvasPresetColor,
  CanvasColor,
  NodeType,
  BaseNode,
  TextNode,
  FileNode,
  LinkNode,
  GroupNode,
  GroupBackgroundStyle,
  CanvasNode,
  EdgeSide,
  EdgeEnd,
  CanvasEdge,
  CanvasDocument,
  Rect,
} from './core/types';

export {parseCanvas, serializeCanvas} from './core/serialization';
export {createSpatialIndex, type SpatialIndex} from './core/spatial-index';
export {
  createCommandHistory,
  invertOperation,
  type CanvasCommandHistory,
  type Operation,
} from './core/operations';
export {createCanvasState, type CanvasState} from './core/canvas-state';

// Renderer — Skia + Reanimated React Native components.
export {CanvasView, type CanvasCamera, type FindResult, type NodeLongPress} from './renderer/CanvasView';
export type {CanvasEditingState, CanvasEditor, CanvasFeedback, CanvasTextEditorProps} from './renderer/editing/types';
export {arrowsOf, type Arrows, type NewCard} from './core';
export {CanvasNodePreview, canvasNodePreviewSize, type CanvasNodePreviewProps} from './renderer/CanvasNodePreview';
export {nodesMatching} from './renderer/findNodes';
export {resolveFileUri} from './renderer/utils/resolveFileUri';
export {isImageFile, webPictureOf, webPictures, type PicturePath} from './core/pictures';
export type {RemoteImages} from './renderer/utils/remoteImages';
export {CanvasMinimap, type Insets, type MinimapPosition} from './renderer/CanvasMinimap';
export {EDGE_PRESET_COLORS, getNodeColors, resolveScheme, type ColorScheme} from './renderer/theme';
export {useCanvasContext, CanvasProvider} from './renderer/CanvasContext';
export {activateScrollWheel, deactivateScrollWheel} from './renderer/NativeScrollWheelView';
export {CanvasNodeView} from './renderer/CanvasNodeView';
export {SkiaCanvasLayer} from './renderer/SkiaCanvasLayer';
export {EdgeRenderer} from './renderer/edges/EdgeRenderer';
export {TextNodeContent} from './renderer/nodes/TextNodeContent';
export {LinkNodeContent} from './renderer/nodes/LinkNodeContent';
export {FileNodeContent} from './renderer/nodes/FileNodeContent';
export {GroupNodeContent} from './renderer/nodes/GroupNodeContent';
