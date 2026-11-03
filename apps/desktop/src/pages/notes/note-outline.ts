import { blockText, noteBlocks, type NoteDocument } from './note-format';

export interface NoteOutlineEntry {
  id: string;
  title: string;
  level: number;
  ancestors: string[];
}

/** Find the last heading at or above the reading edge without scanning the article. */
export function outlineReadingIndex(count: number, top: (index: number) => number, edge: number) {
  let start = 0;
  let end = count;
  while (start < end) {
    const middle = Math.floor((start + end) / 2);
    if (top(middle) <= edge) start = middle + 1;
    else end = middle;
  }
  return Math.max(0, start - 1);
}

export const outlineRowHeight = 33;

export function visibleOutlineEntries(entries: NoteOutlineEntry[], collapsed: ReadonlySet<string>) {
  let hiddenDepth = Infinity;
  return entries.filter((entry) => {
    const depth = entry.ancestors.length;
    if (depth > hiddenDepth) return false;
    hiddenDepth = collapsed.has(entry.id) ? depth : Infinity;
    return true;
  });
}

export function noteOutline(document: NoteDocument | null): NoteOutlineEntry[] {
  const result: NoteOutlineEntry[] = [],
    stack: NoteOutlineEntry[] = [];
  if (!document) return result;
  for (const block of noteBlocks(document)) {
    if (block.type !== 'heading') continue;
    const level = Number(block.attrs.level) || 1;
    while (stack.length && stack.at(-1)!.level >= level) stack.pop();
    const entry = {
      id: block.id,
      title: blockText(block) || '未命名标题',
      level,
      ancestors: stack.map((item) => item.id),
    };
    result.push(entry);
    stack.push(entry);
  }
  return result;
}
