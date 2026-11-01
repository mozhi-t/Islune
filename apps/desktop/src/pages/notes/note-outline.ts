import { blockText, noteBlocks, type NoteDocument } from './note-format';

export interface NoteOutlineEntry {
  id: string;
  title: string;
  level: number;
  ancestors: string[];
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
