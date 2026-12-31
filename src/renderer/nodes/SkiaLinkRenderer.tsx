import React, {memo} from 'react';
import {Text, matchFont} from 'react-native-skia';
import {canvasFont} from '../fonts';
import type {LinkNode} from '../../core';
import {getLinkColor, getMutedTextColor, type ColorScheme} from '../theme';
import {LINK, NODE} from '../metrics';
import {linkText} from './linkText';
import {FONT_SIZE, SYSTEM_FONT} from '../typography';

interface Props {
  node: LinkNode;
  colorScheme: ColorScheme;
  offsetX: number;
  offsetY: number;
}


let _hostnameFont: ReturnType<typeof matchFont> | null = null;
let _urlFont: ReturnType<typeof matchFont> | null = null;

function getHostnameFont() {
  if (!_hostnameFont) _hostnameFont = canvasFont({fontFamily: SYSTEM_FONT, fontSize: FONT_SIZE.linkHostname, fontWeight: 'bold'});
  return _hostnameFont;
}

function getUrlFont() {
  if (!_urlFont) _urlFont = canvasFont({fontFamily: SYSTEM_FONT, fontSize: FONT_SIZE.linkUrl});
  return _urlFont;
}

function SkiaLinkRendererView({node, colorScheme, offsetX, offsetY}: Props) {
  const hostnameFont = getHostnameFont();
  const urlFont = getUrlFont();
  if (!hostnameFont || !urlFont) return null;

  const linkColor = getLinkColor(colorScheme);
  const mutedColor = getMutedTextColor(colorScheme);
  const {site, address} = linkText(node.url, node.width - NODE.padding * 2, {
    site: text => hostnameFont.measureText(text).width,
    address: text => urlFont.measureText(text).width,
  });
  const x = node.x + offsetX + NODE.padding;
  const top = node.y + offsetY + NODE.padding;

  return (
    <>
      <Text x={x} y={top + LINK.siteOffset} text={site} font={hostnameFont} color={linkColor} />
      <Text x={x} y={top + LINK.addressOffset} text={address} font={urlFont} color={mutedColor} />
    </>
  );
}

/** Memoised: a culling update re-renders only the nodes entering or leaving, not every visible one. */
export const SkiaLinkRenderer = memo(SkiaLinkRendererView);
