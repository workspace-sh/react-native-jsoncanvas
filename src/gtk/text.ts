// A card's text, laid out by Pango: the same Markdown, sizes and line heights
// as the Skia renderer's paragraphs, and the height a card needs for it.

import * as cairo from '@gtkx/cairo';
import * as Gtk from '@gtkx/gi/gtk';
import * as Pango from '@gtkx/gi/pango';
import * as PangoCairo from '@gtkx/gi/pangocairo';
import {
  paragraphRuns,
  parseToSegments,
  type SegmentStyle,
} from '../renderer/markdown/index.js';

/** The space inside a card's edges, as in the Skia renderer (`metrics.ts`). */
export const PADDING = 12;
/** The size of a card's body text, in the canvas's units. */
export const BODY_SIZE = 13;

/** The size of a line's label. */
const LABEL_SIZE = 12;

export interface TextColors {
  text: string;
  muted: string;
  link: string;
}

/** As the Skia renderer's `theme.ts` has them. */
export const TEXT_COLORS: Record<'light' | 'dark', TextColors> = {
  light: { text: '#1F2937', muted: '#6B7280', link: '#2563EB' },
  dark: { text: '#E5E7EB', muted: '#9CA3AF', link: '#60A5FA' },
};

const escaped = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** One point is one of the canvas's units (see `context`), and Pango counts in 1024ths. */
const units = (size: number): number => Math.round(size * Pango.SCALE);

function span(text: string, style: SegmentStyle, colors: TextColors): string {
  const color =
    style.color === 'muted'
      ? colors.muted
      : style.color === 'link'
      ? colors.link
      : colors.text;
  const attributes = [
    `size="${units(style.fontSize)}"`,
    `line_height="${units(style.lineHeight)}"`,
    `foreground="${color}"`,
    ...(style.fontFamily !== undefined ? ['face="monospace"'] : []),
    ...(style.fontWeight === 'bold' ? ['weight="bold"'] : []),
    ...(style.italic ? ['style="italic"'] : []),
    ...(style.isStrikethrough ? ['strikethrough="true"'] : []),
  ];
  return `<span ${attributes.join(' ')}>${escaped(text)}</span>`;
}

const BODY: SegmentStyle = { fontSize: BODY_SIZE, lineHeight: 18 };

function markupOf(text: string, markdown: boolean, colors: TextColors): string {
  if (!markdown) return text === '' ? '' : span(text, BODY, colors);
  return paragraphRuns(parseToSegments(text))
    .map(run => ('lineBreak' in run ? '\n' : span(run.text, run.style, colors)))
    .join('');
}

let context: Pango.Context | null = null;

/** Measured without hinting, so a line breaks in the same place however far in the canvas is. */
function textContext(): Pango.Context {
  if (context === null) {
    context = PangoCairo.FontMap.getDefault().createContext();
    PangoCairo.contextSetResolution(context, 72);
    const options = new cairo.FontOptions();
    options.setHintMetrics(cairo.HintMetrics.OFF);
    options.setHintStyle(cairo.HintStyle.NONE);
    PangoCairo.contextSetFontOptions(context, options);
    context.setRoundGlyphPositions(false);
    // The system's own font, as the rest of the window has.
    const name = Gtk.Settings.getDefault()?.gtkFontName;
    const family = name
      ? Pango.FontDescription.fromString(name).getFamily()
      : null;
    const font = Pango.FontDescription.new();
    font.setFamily(family ?? 'sans-serif');
    // A line with nothing on it is as high as one of body text.
    font.setSize(units(BODY_SIZE));
    context.setFontDescription(font);
  }
  return context;
}

function layOut(
  text: string,
  width: number,
  markdown: boolean,
  colors: TextColors,
): Pango.Layout {
  const layout = Pango.Layout.new(textContext());
  layout.setWidth(units(Math.max(1, width - PADDING * 2)));
  layout.setWrap(Pango.WrapMode.WORD_CHAR);
  layout.setMarkup(markupOf(text, markdown, colors), -1);
  return layout;
}

/** The layouts drawn lately, by what they're of: a canvas is drawn on every frame it moves. */
const laidOut = new Map<string, Pango.Layout>();
const KEPT = 1000;

/** Draws a card's text, from its top left corner in from its padding, and no further than its edges. */
export function drawCardText(
  ctx: cairo.Context,
  text: string,
  card: { x: number; y: number; width: number; height: number },
  markdown: boolean,
  scheme: 'light' | 'dark',
): void {
  const key = `${scheme}|${markdown}|${card.width}|${text}`;
  let layout = laidOut.get(key);
  if (layout === undefined) {
    layout = layOut(text, card.width, markdown, TEXT_COLORS[scheme]);
    if (laidOut.size >= KEPT) laidOut.delete(laidOut.keys().next().value!);
    laidOut.set(key, layout);
  }
  ctx.save();
  ctx.rectangle(card.x, card.y, card.width, card.height);
  ctx.clip();
  ctx.moveTo(card.x + PADDING, card.y + PADDING);
  PangoCairo.showLayout(ctx, layout);
  ctx.restore();
}

/** A line's label on one line, and its size. */
export function labelLayout(text: string): {
  layout: Pango.Layout;
  width: number;
  height: number;
} {
  const key = `label|${text}`;
  let layout = laidOut.get(key);
  if (layout === undefined) {
    layout = Pango.Layout.new(textContext());
    layout.setSingleParagraphMode(true);
    layout.setMarkup(
      `<span size="${units(LABEL_SIZE)}">${escaped(text)}</span>`,
      -1,
    );
    if (laidOut.size >= KEPT) laidOut.delete(laidOut.keys().next().value!);
    laidOut.set(key, layout);
  }
  const [width, height] = layout.getSize();
  return { layout, width: width / Pango.SCALE, height: height / Pango.SCALE };
}

/** How high a card of this width has to be to show all of `text`, as it's drawn. */
export function textCardHeight(text: string, width: number): number {
  if (text.trim() === '') return PADDING * 2;
  const [, height] = layOut(text, width, true, TEXT_COLORS.light).getSize();
  return Math.ceil(height / Pango.SCALE) + PADDING * 2;
}

/** A size in the canvas's units, and its line's height as a part of the font's own, which is how GTK's text takes it. */
export interface TextMeasure {
  size: number;
  lineHeight: number;
}

/** What a card's text is drawn with, for an editor to write it in the same. */
export interface CardTextMeasures {
  body: TextMeasure;
  /** From the largest heading to the smallest. */
  headings: readonly TextMeasure[];
  code: TextMeasure;
  /** Between a heading and the text before and after it. */
  blankLine: number;
  /** From a list item's marker to its text. */
  listIndent: number;
}

/** Asked of the same styles the cards are drawn with. */
export function cardTextMeasures(): CardTextMeasures {
  const layout = Pango.Layout.new(textContext());
  const measured = (markdown: string): TextMeasure => {
    const { style } = parseToSegments(markdown)[0];
    const face = style.fontFamily !== undefined ? ' face="monospace"' : '';
    layout.setMarkup(
      `<span size="${units(style.fontSize)}"${face}>x</span>`,
      -1,
    );
    const [, own] = layout.getSize();
    return { size: style.fontSize, lineHeight: units(style.lineHeight) / own };
  };
  const body = measured('a');
  const headings = [1, 2, 3, 4, 5, 6].map(d => measured(`${'#'.repeat(d)} a`));
  const code = measured('```\na\n```');
  layout.setMarkup(`<span size="${units(BODY.fontSize)}">\u2022 </span>`, -1);
  const [, marker] = layout.getExtents();
  return {
    body,
    headings,
    code,
    blankLine: BODY.lineHeight,
    listIndent: marker.width / Pango.SCALE,
  };
}
