/**
 * Parses markdown text into flat styled segments for Skia rendering.
 *
 * Uses the unified/remark/syntax-tree ecosystem:
 * - unified@9 + remark-parse@9 — CommonMark parser
 * - remark-gfm@1 — strikethrough, tables, task lists
 * - remark-frontmatter@3 — YAML frontmatter (parsed as AST node, not rendered)
 * - mdast-util-to-string@2 — plain text extraction from AST nodes
 *
 * Phase 2: rich inline rendering — bold, italic, code, and links render
 * with distinct styles. Each inline run produces its own TextSegment.
 */

import unified from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkFrontmatter from 'remark-frontmatter';
import {fromHtml} from 'hast-util-from-html';
import type {Root, Content, List, ListItem, PhrasingContent} from 'mdast';
import type {TextSegment, SegmentStyle} from './types';

// ---------- Style presets ----------

const BODY: SegmentStyle = {fontSize: 13, lineHeight: 18};
const H1: SegmentStyle = {fontSize: 20, lineHeight: 26, fontWeight: 'bold'};
const H2: SegmentStyle = {fontSize: 17, lineHeight: 23, fontWeight: 'bold'};
const H3: SegmentStyle = {fontSize: 15, lineHeight: 21, fontWeight: 'bold'};
const H4: SegmentStyle = {fontSize: 13, lineHeight: 18, fontWeight: 'bold'};
const CODE: SegmentStyle = {fontSize: 12, lineHeight: 17, fontFamily: 'Menlo'};

const HEADING_STYLES: SegmentStyle[] = [H1, H1, H2, H3, H4, H4, H4];

// ---------- Pictures ----------

/** What's drawn for a picture in a text, which isn't drawn itself: its own words, or its file's name. */
function pictureWords(alt: unknown, url: unknown): string {
  if (typeof alt === 'string' && alt.trim() !== '') return alt;
  if (typeof url !== 'string' || url.startsWith('data:')) return '';
  const name = url.replace(/[?#].*$/, '').split('/').pop() ?? '';
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

// ---------- HTML text extraction ----------

/**
 * Walks an HTML fragment as a hast tree and returns plain text. `<br>` becomes
 * a newline; everything else is unwrapped to its text content. Comments,
 * CDATA, and elements with no text content (e.g. empty `<span></span>`)
 * collapse to an empty string. Lazy-loaded callers should still gate this
 * on the html mdast node having a non-empty value.
 */
function htmlToText(html: string): string {
  const tree = fromHtml(html, {fragment: true});
  const out: string[] = [];

  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    const n = node as {type?: string; tagName?: string; value?: string; properties?: {alt?: unknown; src?: unknown}; children?: unknown[]};
    if (n.type === 'text' && typeof n.value === 'string') {
      out.push(n.value);
      return;
    }
    if (n.type === 'element') {
      if (n.tagName === 'br') {
        out.push('\n');
        return;
      }
      if (n.tagName === 'img') {
        out.push(pictureWords(n.properties?.alt, n.properties?.src));
        return;
      }
      if (Array.isArray(n.children)) for (const c of n.children) walk(c);
      return;
    }
    // root, doctype, comment — recurse into children (or skip if none)
    if (Array.isArray(n.children)) for (const c of n.children) walk(c);
  };

  walk(tree);
  return out.join('');
}

// ---------- Input normalisation ----------

function normaliseEmphasis(text: string): string {
  return text
    .replace(/\n\*\*$/gm, '**')
    .replace(/\n__$/gm, '__');
}

// ---------- Inline content → styled segments ----------

/**
 * Walk mdast phrasing (inline) content and emit styled segments.
 * Each emphasis/strong/code/link run produces its own segment with
 * the appropriate style modifications applied to the base style.
 */
function walkInline(nodes: PhrasingContent[], baseStyle: SegmentStyle, segments: TextSegment[]): void {
  for (const node of nodes) {
    switch (node.type) {
      case 'text': {
        if (node.value) segments.push({text: node.value, style: baseStyle});
        break;
      }
      case 'strong': {
        const boldStyle: SegmentStyle = {...baseStyle, fontWeight: 'bold'};
        walkInline(node.children, boldStyle, segments);
        break;
      }
      case 'emphasis': {
        const italicStyle: SegmentStyle = {...baseStyle, italic: true};
        walkInline(node.children, italicStyle, segments);
        break;
      }
      case 'inlineCode': {
        segments.push({
          text: node.value,
          style: {...baseStyle, fontFamily: 'Menlo', fontSize: 12, lineHeight: 17},
        });
        break;
      }
      case 'link': {
        const linkStyle: SegmentStyle = {...baseStyle, color: 'link'};
        walkInline(node.children, linkStyle, segments);
        break;
      }
      case 'delete': {
        const strikeStyle: SegmentStyle = {...baseStyle, isStrikethrough: true};
        walkInline(node.children, strikeStyle, segments);
        break;
      }
      case 'image': {
        const words = pictureWords(node.alt, node.url);
        if (words) segments.push({text: words, style: baseStyle});
        break;
      }
      case 'imageReference': {
        const words = pictureWords(node.alt, node.label ?? node.identifier);
        if (words) segments.push({text: words, style: baseStyle});
        break;
      }
      case 'break': {
        segments.push({text: '\n', style: baseStyle});
        break;
      }
      case 'html': {
        const text = htmlToText(node.value);
        if (text.trim()) segments.push({text, style: baseStyle});
        break;
      }
      default: {
        // Unknown inline — try to extract text
        if ('children' in node) {
          walkInline((node as any).children, baseStyle, segments);
        } else if ('value' in node) {
          segments.push({text: (node as any).value, style: baseStyle});
        }
        break;
      }
    }
  }
}

/**
 * Collect inline segments for a node, then split on newlines so each
 * resulting segment is a single renderable line fragment.
 */
function inlineSegments(nodes: PhrasingContent[], baseStyle: SegmentStyle): TextSegment[] {
  const raw: TextSegment[] = [];
  walkInline(nodes, baseStyle, raw);

  // A line for each line break, and a blank one only where there are two in a row.
  const lines: TextSegment[][] = [[]];
  for (const seg of raw) {
    seg.text.split('\n').forEach((part, i) => {
      if (i > 0) lines.push([]);
      if (part) lines[lines.length - 1].push({text: part, style: seg.style});
    });
  }
  // A break at the very end has no line after it.
  if (lines.length > 1 && lines[lines.length - 1].length === 0) lines.pop();
  return lines.flatMap(line => joinedRuns(line.length > 0 || lines.length === 1 ? line : [{text: '', style: {...baseStyle, isBlank: true}}], baseStyle));
}

/**
 * One block's runs, joined into its lines: every run carries on to the next
 * on the same line, except the block's last and one before a line break.
 */
function joinedRuns(runs: TextSegment[], block: SegmentStyle): TextSegment[] {
  return runs.map((seg, i) => {
    const next = runs[i + 1];
    return !seg.style.isBlank && next && !next.style.isBlank ? {...seg, inline: true, block} : {...seg, block};
  });
}

// ---------- Lists ----------

/** How far in each list inside a list is. Spaces, as a paragraph's text has no margins of its own. */
const INSIDE = '    ';

/** What goes before a list item: its number or bullet, and for a task whether it's done, as it's written: not every system's fonts have a box. */
function markerOf(list: List, item: ListItem, index: number): string {
  const task = typeof item.checked === 'boolean' ? (item.checked ? '[x] ' : '[ ] ') : '';
  if (list.ordered) return `${(list.start ?? 1) + index}. ${task}`;
  return task || '• ';
}

/** A list's items, each on a line of its own with all that's in it: more paragraphs, quotes, code, other lists. */
function walkList(list: List, depth: number, segments: TextSegment[]): void {
  const before = INSIDE.repeat(depth);
  list.children.forEach((item, index) => {
    const marker = before + markerOf(list, item, index);
    const [first] = item.children;
    // Nothing of its own to go before: the marker has the line.
    if (!first || first.type === 'list') segments.push({text: marker, style: BODY, block: BODY});
    for (const child of item.children) {
      if (child.type === 'list') {
        walkList(child, depth + 1, segments);
        continue;
      }
      const inside: TextSegment[] = [];
      if (child.type === 'paragraph') {
        const runs: TextSegment[] = [];
        walkInline(child.children, BODY, runs);
        if (runs.length === 0) runs.push({text: '', style: BODY});
        inside.push(...joinedRuns(runs.map(run => ({...run, text: run.text.replace(/\n/g, `\n${before}`)})), BODY));
      } else walkTree([child], inside);
      let starts = true;
      inside.forEach((seg, i) => {
        const lead = !starts ? '' : child === first && i === 0 ? marker : before + INSIDE;
        starts = !seg.inline;
        // All one block: no blank lines inside an item.
        segments.push({...seg, text: lead + seg.text, block: BODY});
      });
    }
  });
}

// ---------- Block-level walking ----------

function walkTree(nodes: Content[], segments: TextSegment[]): void {
  for (const node of nodes) {
    switch (node.type) {
      case 'heading': {
        const style = HEADING_STYLES[node.depth] ?? H4;
        const segs = inlineSegments(node.children, style);
        segments.push(...segs);
        break;
      }

      case 'paragraph': {
        const segs = inlineSegments(node.children, BODY);
        segments.push(...segs);
        break;
      }

      case 'list': {
        walkList(node, 0, segments);
        break;
      }

      case 'table': {
        node.children.forEach((row, r) => {
          const style: SegmentStyle = r === 0 ? {...BODY, fontWeight: 'bold'} : BODY;
          const runs: TextSegment[] = [];
          row.children.forEach((cell, c) => {
            if (c > 0) runs.push({text: ' | ', style: BODY});
            walkInline(cell.children, style, runs);
          });
          segments.push(...joinedRuns(runs, BODY));
        });
        break;
      }

      case 'blockquote': {
        const bqSegments: TextSegment[] = [];
        walkTree(node.children, bqSegments);
        const quoted = (style: SegmentStyle): SegmentStyle => ({...style, indent: 8, color: 'muted'});
        // One style for each block inside, as outside: blank lines go between blocks of different ones.
        const blocks = new Map<SegmentStyle, SegmentStyle>();
        for (const seg of bqSegments) {
          const was = seg.block ?? seg.style;
          const block = blocks.get(was) ?? quoted(was);
          blocks.set(was, block);
          segments.push({...seg, style: quoted(seg.style), block});
        }
        break;
      }

      case 'code': {
        const lines = node.value.split('\n');
        for (const line of lines) {
          segments.push({text: line, style: CODE});
        }
        break;
      }

      case 'thematicBreak': {
        segments.push({text: '', style: {...BODY, isBlank: true}});
        break;
      }

      case 'html': {
        const text = htmlToText(node.value).trim();
        if (text) {
          const lines = text.split('\n');
          for (const line of lines) {
            if (line.trim()) segments.push({text: line.trim(), style: BODY});
          }
        }
        break;
      }

      case 'yaml':
        break;

      default: {
        if ('children' in node) {
          walkTree((node as any).children, segments);
        }
        break;
      }
    }
  }
}

// ---------- Public API ----------

const parser = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkFrontmatter, ['yaml']);

function parseToSegmentsUncached(text: string): TextSegment[] {
  const normalised = normaliseEmphasis(text);
  const tree = parser.parse(normalised) as Root;
  const segments: TextSegment[] = [];
  walkTree(tree.children, segments);

  const result: TextSegment[] = [];
  for (let i = 0; i < segments.length; i++) {
    result.push(segments[i]);
    // A blank line between blocks of different styles, never between the runs of one line.
    const blockOf = (s: TextSegment) => s.block ?? s.style;
    if (i < segments.length - 1 && !segments[i].inline && blockOf(segments[i]) !== blockOf(segments[i + 1])) {
      if (!segments[i].style.isBlank && !segments[i + 1].style.isBlank) {
        result.push({text: '', style: {...BODY, isBlank: true}});
      }
    }
  }

  return result;
}

// Bounded FIFO cache keyed on the raw markdown string.
//
// `parseToSegments` is pure (same text → same segments) but expensive: a full
// unified/remark CommonMark parse + AST walk per call. On canvas mount it is
// invoked many times for the *same* text — once for a text node's body in the
// live React tree, again for the same node in the deferred Picture-recording
// pass, and again per callout zone via `toPlainText` (header/footer/labels/
// centered). Memoising collapses all of those to a single parse, which is the
// dominant slice of the open-time main-thread hang (#55).
//
// Keyed on the exact input string. The cap bounds memory across many distinct
// files/nodes; eviction is simple insertion-order FIFO (oldest out first),
// which is fine here — the hot set is "every text string in the currently open
// canvas", comfortably under the cap for typical documents.
const SEGMENT_CACHE_MAX = 512;
const _segmentCache = new Map<string, TextSegment[]>();

export function parseToSegments(text: string): TextSegment[] {
  if (!text) return [];

  const cached = _segmentCache.get(text);
  if (cached) return cached;

  const result = parseToSegmentsUncached(text);

  if (_segmentCache.size >= SEGMENT_CACHE_MAX) {
    // Evict oldest insertion (first key) to keep the cache bounded.
    const oldest = _segmentCache.keys().next().value;
    if (oldest !== undefined) _segmentCache.delete(oldest);
  }
  _segmentCache.set(text, result);

  return result;
}

/**
 * Extract plain rendered text from a markdown/HTML string. Uses the same
 * pipeline as `parseToSegments`, then concatenates segment text. Used for
 * single-line callout zones (header / footer / labels) where styling is
 * fixed by the zone and only the plain content matters.
 *
 * Empty `<span></span>`-style HTML, frontmatter, and unrenderable nodes
 * collapse to an empty string.
 */
export function toPlainText(text: string): string {
  return parseToSegments(text)
    .filter(s => !s.style.isBlank)
    .map(s => s.text)
    .join(' ')
    .trim();
}
