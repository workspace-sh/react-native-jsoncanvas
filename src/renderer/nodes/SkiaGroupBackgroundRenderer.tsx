import React, {memo} from 'react';
import {Image, useImage, rrect, rect} from 'react-native-skia';
import type {GroupNode, PicturePath} from '../../core';
import {pictureUri, type RemoteImages} from '../utils/remoteImages';

interface Props {
  node: GroupNode;
  basePath?: string | PicturePath;
  remoteImages?: RemoteImages;
}

function SkiaGroupBackgroundRendererView({node, basePath, remoteImages}: Props) {
  const image = useImage(pictureUri(node, basePath, remoteImages) ?? null);

  if (!image) return null;

  const nodeRect = rect(node.x, node.y, node.width, node.height);
  const clip = rrect(nodeRect, 12, 12);

  // Default to cover fit
  const style = node.backgroundStyle ?? 'cover';

  return (
    <Image
      image={image}
      rect={nodeRect}
      fit={style === 'ratio' ? 'contain' : 'cover'}
      clip={clip}
    />
  );
}

/** Memoised: a culling update re-renders only the nodes entering or leaving, not every visible one. */
export const SkiaGroupBackgroundRenderer = memo(SkiaGroupBackgroundRendererView);
