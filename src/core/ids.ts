import type {CanvasDocument} from './types';

/** A new id for a card or a line: 16 hexadecimal characters, as other JSON Canvas apps write them. */
export function newId(taken: (id: string) => boolean = () => false, random: () => number = Math.random): string {
  for (;;) {
    let id = '';
    for (let i = 0; i < 16; i++) id += Math.floor(random() * 16).toString(16);
    if (!taken(id)) return id;
  }
}

function distinct<T extends {id: string}>(items: T[] | undefined): T[] | undefined {
  if (!items) return items;
  const seen = new Set<string>();
  let repeated = false;
  for (const item of items) {
    if (seen.has(item.id)) repeated = true;
    seen.add(item.id);
  }
  if (!repeated) return items;
  const used = new Set<string>();
  return items.map(item => {
    let id = item.id;
    // Never an id another item has, before this one or after it.
    for (let n = 2; used.has(id) || (id !== item.id && seen.has(id)); n++) id = `${item.id}-${n}`;
    used.add(id);
    return id === item.id ? item : {...item, id};
  });
}

/**
 * The document with every id used once. A file can repeat one (written by
 * hand, or merged by another program); kept by id, only the last would
 * survive. The first keeps its id and its lines, the others get a number.
 */
export function withDistinctIds(doc: CanvasDocument): CanvasDocument {
  const nodes = distinct(doc.nodes);
  const edges = distinct(doc.edges);
  return nodes === doc.nodes && edges === doc.edges ? doc : {...doc, nodes, edges};
}
