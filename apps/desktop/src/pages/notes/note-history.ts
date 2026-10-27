import type { JSONContent } from '@tiptap/react';
import {
  blockText,
  noteBlocks,
  noteToEditor,
  readNote,
  type InlineRun,
  type NoteBlock,
  type NoteDocument,
} from './note-format';
import type { Row } from '../../services/core';

export interface HistorySummary {
  added: number;
  deleted: number;
  modified: number;
  moved: number;
}
export interface HistoryEvent extends Row {
  created_at: string;
  operation: string;
  document_version: number;
  summary: Partial<HistorySummary>;
}
export interface HistoryPage {
  items: HistoryEvent[];
  cursor: { time: string; id: string; version: number } | null;
}
export interface HistoryGroup {
  id: string;
  events: HistoryEvent[];
  day: string;
}
export interface HistoryChange {
  id: string;
  kind: string;
  label: string;
}
export interface HistoryComparison {
  before: NoteDocument;
  after: NoteDocument;
  legacy: boolean;
}
export function historyComparison(first: Row, last: Row, document: string): HistoryComparison {
  return {
    before: readNote(first.content, document),
    after: readNote(last.result_content ?? last.content, document),
    legacy: first.result_content == null || last.result_content == null,
  };
}
export function groupHistory(events: HistoryEvent[]): HistoryGroup[] {
  const groups: HistoryGroup[] = [];
  for (const event of events) {
    const date = new Date(event.created_at);
    const day = `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
    const last = groups.at(-1);
    const previous = last?.events.at(-1);
    if (
      last &&
      previous &&
      last.day === day &&
      new Date(previous.created_at).getTime() - date.getTime() <= 30 * 60 * 1000
    ) {
      last.events.push(event);
    } else groups.push({ id: event.id, events: [event], day });
  }
  return groups;
}
export function summaryText(summary: Partial<HistorySummary>): string {
  return (
    (['added', 'deleted', 'modified', 'moved'] as const)
      .flatMap((key) =>
        summary[key]
          ? [
              `${{ added: '新增', deleted: '删除', modified: '修改', moved: '移动' }[key]} ${summary[key]}`,
            ]
          : [],
      )
      .join(' · ') || '内容快照'
  );
}
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`)
      .join(',')}}`;
  return JSON.stringify(value);
}
function own(block: NoteBlock) {
  const attrs = Object.fromEntries(
    Object.entries(block.attrs).filter(
      ([k, v]) => k !== 'bookmarked' && v != null && !(k === 'textAlign' && v === 'left'),
    ),
  );
  return stable({ type: block.type, attrs, inlines: block.inlines });
}
interface Atom {
  text: string;
  run: InlineRun;
}
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
function atoms(runs: InlineRun[]): Atom[] {
  return runs.flatMap((run) =>
    run.type === 'hardBreak'
      ? [{ text: '\n', run }]
      : Array.from(segmenter.segment(run.text ?? ''), ({ segment }) => ({ text: segment, run })),
  );
}
/** Bounded LCS, with a linear prefix/suffix fallback for unusually long blocks. */
export function inlineDifference(before: InlineRun[], after: InlineRun[]): InlineRun[] {
  const a = atoms(before),
    b = atoms(after);
  const result: InlineRun[] = [];
  function append(atom: Atom, change?: string) {
    if (atom.run.type === 'hardBreak') {
      result.push({ type: 'hardBreak' });
      return;
    }
    const marks = [
      ...(atom.run.marks ?? []),
      ...(change ? [{ type: 'historyInline', attrs: { change } }] : []),
    ];
    const previous = result.at(-1);
    if (previous && previous.type !== 'hardBreak' && stable(previous.marks) === stable(marks))
      previous.text = (previous.text ?? '') + atom.text;
    else result.push({ text: atom.text, marks });
  }
  const same = (x: Atom, y: Atom) => x.text === y.text;
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && same(a[prefix], b[prefix])) {
    append(
      b[prefix],
      stable(a[prefix].run.marks ?? []) !== stable(b[prefix].run.marks ?? [])
        ? 'format'
        : undefined,
    );
    prefix++;
  }
  let ae = a.length,
    be = b.length;
  while (ae > prefix && be > prefix && same(a[ae - 1], b[be - 1])) {
    ae--;
    be--;
  }
  const n = ae - prefix,
    m = be - prefix;
  if (n * m > 1_000_000 || n + m > 4000) {
    for (let i = prefix; i < ae; i++) append(a[i], 'delete');
    for (let j = prefix; j < be; j++) append(b[j], 'add');
  } else {
    const table = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        table[i][j] = same(a[prefix + i], b[prefix + j])
          ? table[i + 1][j + 1] + 1
          : Math.max(table[i + 1][j], table[i][j + 1]);
    let i = 0,
      j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && same(a[prefix + i], b[prefix + j])) {
        append(
          b[prefix + j],
          stable(a[prefix + i].run.marks ?? []) !== stable(b[prefix + j].run.marks ?? [])
            ? 'format'
            : undefined,
        );
        i++;
        j++;
      } else if (i < n && (j === m || table[i + 1][j] >= table[i][j + 1]))
        append(a[prefix + i++], 'delete');
      else append(b[prefix + j++], 'add');
    }
  }
  for (let i = ae, j = be; j < b.length; i++, j++)
    append(
      b[j],
      stable(a[i].run.marks ?? []) !== stable(b[j].run.marks ?? []) ? 'format' : undefined,
    );
  return result;
}
export function historyDifference(
  before: NoteDocument,
  after: NoteDocument,
): { json: JSONContent; changes: HistoryChange[]; summary: HistorySummary } {
  const old = new Map(noteBlocks(before).map((b) => [b.id, b]));
  const next = new Map(noteBlocks(after).map((b) => [b.id, b]));
  const changes: HistoryChange[] = [];
  const summary = { added: 0, deleted: 0, modified: 0, moved: 0 };
  function flag(block: NoteBlock, kind: 'add' | 'delete' | 'modify' | 'move'): NoteBlock {
    changes.push({
      id: block.id,
      kind,
      label: blockText(block).slice(0, 80) || '空白内容或非文字块',
    });
    summary[
      ({ add: 'added', delete: 'deleted', modify: 'modified', move: 'moved' } as const)[kind]
    ]++;
    return { ...block, attrs: { ...block.attrs, historyChange: kind } };
  }
  function deleted(block: NoteBlock): NoteBlock {
    return {
      ...flag(block, 'delete'),
      children: block.children.filter((b) => !next.has(b.id)).map(deleted),
    };
  }
  function merge(previous: NoteBlock[], current: NoteBlock[]): NoteBlock[] {
    const pending = new Map<string, NoteBlock[]>();
    let anchor = '';
    const ids = new Set(current.map((b) => b.id));
    // Compare relative order of surviving siblings; inserting a paragraph must
    // not label every following paragraph as moved.
    const previousRank = new Map(previous.filter((b) => ids.has(b.id)).map((b, i) => [b.id, i]));
    const currentRank = new Map(
      current.filter((b) => previousRank.has(b.id)).map((b, i) => [b.id, i]),
    );
    for (let i = previous.length - 1; i >= 0; i--) {
      const block = previous[i];
      if (ids.has(block.id)) anchor = block.id;
      else if (!next.has(block.id))
        pending.set(anchor, [deleted(block), ...(pending.get(anchor) ?? [])]);
    }
    const output: NoteBlock[] = [];
    for (const block of current) {
      output.push(...(pending.get(block.id) ?? []));
      const original = old.get(block.id);
      const compatible =
        !!original &&
        (original.type === block.type ||
          (['paragraph', 'heading'].includes(original.type) &&
            ['paragraph', 'heading'].includes(block.type)) ||
          (['bulletList', 'orderedList'].includes(original.type) &&
            ['bulletList', 'orderedList'].includes(block.type)));
      let result = {
        ...block,
        children: merge(compatible ? original!.children : [], block.children),
      };
      if (!original) result = flag(result, 'add');
      else if (own(original) !== own(block)) {
        // Code blocks cannot admit inline marks. Images and incompatible node
        // schemas also retain the complete before rendering alongside the after.
        if (!compatible || block.type === 'codeBlock' || block.type === 'image') {
          output.push({
            ...structuredClone(original),
            attrs: { ...original.attrs, historyChange: 'delete' },
          });
        } else result = { ...result, inlines: inlineDifference(original.inlines, block.inlines) };
        result = flag(result, 'modify');
      } else if (
        !previousRank.has(block.id) ||
        previousRank.get(block.id) !== currentRank.get(block.id)
      )
        result = flag(result, 'move');
      output.push(result);
    }
    return [...output, ...(pending.get('') ?? [])];
  }
  const merged = { format: 'islune.note' as const, blocks: merge(before.blocks, after.blocks) };
  // Deleted/type-converted ghosts can share an identity with their replacement;
  // bypass persisted-format validation, then assign preview-only ghost IDs.
  const usedIds = new Set(next.keys());
  function unique(blocks: NoteBlock[], ghost = false) {
    for (const block of blocks) {
      const deleted = ghost || block.attrs.historyChange === 'delete';
      if (deleted) {
        block.id = `history-deleted:${block.id}`;
        while (usedIds.has(block.id)) block.id = `history-deleted:${block.id}`;
        usedIds.add(block.id);
      }
      unique(block.children, deleted);
    }
  }
  unique(merged.blocks);
  const order = new Map(noteBlocks(merged).map((block, index) => [block.id, index]));
  changes.sort(
    (a, b) =>
      (order.get(a.kind === 'delete' ? `history-deleted:${a.id}` : a.id) ?? 0) -
      (order.get(b.kind === 'delete' ? `history-deleted:${b.id}` : b.id) ?? 0),
  );
  return { json: noteToEditor(merged, 'history-preview'), changes, summary };
}
