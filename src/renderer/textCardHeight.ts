import {NODE} from './metrics';
import {parseToSegments} from '../core/markdown';
import {buildParagraph, getParagraphColours} from './paragraphBuilder';

/** How high a card of this width has to be to show all of `text`, as the canvas draws it. */
export function textCardHeight(text: string, width: number): number {
  const paragraph = buildParagraph(parseToSegments(text), Math.max(1, width - NODE.padding * 2), getParagraphColours('light'));
  return Math.ceil(paragraph?.getHeight() ?? 0) + NODE.padding * 2;
}
