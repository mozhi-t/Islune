import type { JSONContent } from '@tiptap/react';

export interface InlineRun {
  type?: 'hardBreak';
  text?: string;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
}
export interface NoteBlock {
  id: string;
  revision: number;
  type: string;
  attrs: Record<string, unknown>;
  inlines: InlineRun[];
  children: NoteBlock[];
}
export interface NoteDocument {
  format: 'islune.note';
  blocks: NoteBlock[];
}
export function legacyBlockId(document: string, path: string) {
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(`${document}:${path}`)) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  }
  return `legacy-${hash.toString(16).padStart(16, '0')}`;
}
export function noteFromEditor(json: JSONContent, document: string): NoteDocument {
  const seen = new Set<string>();
  function block(node: JSONContent, path: string): NoteBlock {
    const { blockId, revision, ...attrs } = node.attrs ?? {};
    let id = typeof blockId === 'string' && blockId ? blockId : legacyBlockId(document, path);
    if (seen.has(id)) {
      id = crypto.randomUUID();
      attrs.bookmarked = false;
    }
    seen.add(id);
    return {
      id,
      revision: Number.isSafeInteger(revision) && revision > 0 ? revision : 1,
      type: node.type ?? 'paragraph',
      attrs,
      inlines: (node.content ?? [])
        .filter((node) => node.type === 'text' || node.type === 'hardBreak')
        .map((node) =>
          node.type === 'hardBreak'
            ? { type: 'hardBreak' }
            : { text: node.text ?? '', marks: node.marks ?? [] },
        ),
      children: (node.content ?? []).flatMap((node, index) =>
        node.type === 'text' || node.type === 'hardBreak' ? [] : [block(node, `${path}.${index}`)],
      ),
    };
  }
  return {
    format: 'islune.note',
    blocks: (json.content ?? []).map((node, index) => block(node, String(index))),
  };
}
export function readNote(value: unknown, document: string): NoteDocument {
  const input = value as Partial<NoteDocument & JSONContent> | null;
  if (input?.format === 'islune.note' && Array.isArray(input.blocks)) {
    const supported = new Set([
      'paragraph',
      'heading',
      'bulletList',
      'orderedList',
      'listItem',
      'taskList',
      'taskItem',
      'blockquote',
      'codeBlock',
      'horizontalRule',
      'image',
      'table',
      'tableRow',
      'tableCell',
      'tableHeader',
    ]);
    const ids = new Set<string>();
    let remaining = 50000;
    function validate(blocks: NoteBlock[], depth: number) {
      if (depth > 48) throw new Error('笔记层级过深，原始数据已保留');
      for (const block of blocks) {
        if (
          --remaining < 0 ||
          !block ||
          typeof block.id !== 'string' ||
          !block.id ||
          ids.has(block.id) ||
          !supported.has(block.type) ||
          !block.attrs ||
          !Array.isArray(block.inlines) ||
          !Array.isArray(block.children)
        )
          throw new Error('笔记格式无效或包含不支持的段落，原始数据已保留');
        ids.add(block.id);
        validate(block.children, depth + 1);
      }
    }
    validate(input.blocks, 0);
    return input as NoteDocument;
  }
  if (!input || input.type === 'doc' || Object.keys(input).length === 0) {
    return noteFromEditor(input ?? { type: 'doc', content: [] }, document);
  }
  throw new Error('不支持的笔记格式，原始数据已保留');
}
export function noteToEditor(value: unknown, document: string): JSONContent {
  return noteDocumentToEditor(readNote(value, document));
}
export function noteDocumentToEditor(note: NoteDocument): JSONContent {
  function node(block: NoteBlock): JSONContent {
    return {
      type: block.type,
      attrs: { ...block.attrs, blockId: block.id, revision: block.revision },
      ...(block.inlines.length || block.children.length
        ? {
            content: [
              ...block.inlines.map((run): JSONContent =>
                run.type === 'hardBreak'
                  ? { type: 'hardBreak' }
                  : { type: 'text', text: run.text ?? '', marks: run.marks },
              ),
              ...block.children.map(node),
            ],
          }
        : {}),
    };
  }
  return {
    type: 'doc',
    content: note.blocks.length ? note.blocks.map(node) : [{ type: 'paragraph' }],
  };
}
export function noteBlocks(note: NoteDocument): NoteBlock[] {
  const result: NoteBlock[] = [];
  function visit(blocks: NoteBlock[]) {
    for (const block of blocks) {
      result.push(block);
      visit(block.children);
    }
  }
  visit(note.blocks);
  return result;
}

export const noteBodyBatchThreshold = 256;

/** Bound the estimate so navigation never needs to scan an entire large document. */
export function isLargeNote(value: unknown, plainText: string): boolean {
  if (plainText.length >= 32768) return true;
  let remaining = noteBodyBatchThreshold;
  function exceedsBudget(nodes: unknown): boolean {
    if (!Array.isArray(nodes)) return false;
    for (const node of nodes) {
      if (--remaining <= 0) return true;
      if (node && typeof node === 'object') {
        if (Array.isArray(node.inlines)) remaining -= node.inlines.length;
        if (remaining <= 0 || exceedsBudget(node.children ?? node.content)) return true;
      }
    }
    return false;
  }
  const input = value as Partial<NoteDocument & JSONContent> | null;
  return exceedsBudget(input?.blocks ?? input?.content);
}
export function blockText(block: NoteBlock): string {
  return (
    block.inlines.map((run) => (run.type === 'hardBreak' ? '\n' : (run.text ?? ''))).join('') ||
    block.children.map(blockText).join(' ')
  );
}
export const blockLabels: Record<string, string> = {
  paragraph: '正文',
  heading: '标题',
  bulletList: '无序列表',
  orderedList: '有序列表',
  listItem: '列表项',
  taskList: '任务列表',
  taskItem: '任务项',
  blockquote: '引用',
  codeBlock: '代码块',
  horizontalRule: '分隔线',
  image: '图片',
  table: '表格',
};
