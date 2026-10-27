import { describe, expect, it } from 'vitest';
import {
  groupHistory,
  historyComparison,
  historyDifference,
  inlineDifference,
  type HistoryEvent,
} from './note-history';
import type { NoteBlock, NoteDocument } from './note-format';
const block = (id: string, text: string, extra: Partial<NoteBlock> = {}): NoteBlock => ({
  id,
  revision: 1,
  type: 'paragraph',
  attrs: {},
  inlines: [{ text, marks: [] }],
  children: [],
  ...extra,
});
const doc = (...blocks: NoteBlock[]): NoteDocument => ({ format: 'islune.note', blocks });
describe('history comparisons', () => {
  it('preserves Unicode and identifies local insertions, deletions and mark changes', () => {
    const diff = inlineDifference(
      [{ text: '旧内容👩‍💻保留' }],
      [{ text: '新内容👩‍💻保留', marks: [{ type: 'bold' }] }],
    );
    expect(
      diff
        .filter((r) => r.marks?.some((m) => m.attrs?.change === 'delete'))
        .map((r) => r.text)
        .join(''),
    ).toBe('旧');
    expect(
      diff
        .filter((r) => r.marks?.some((m) => m.attrs?.change === 'add'))
        .map((r) => r.text)
        .join(''),
    ).toBe('新');
    expect(
      diff
        .filter((r) => r.marks?.some((m) => m.attrs?.change === 'format'))
        .map((r) => r.text)
        .join(''),
    ).toBe('内容👩‍💻保留');
  });
  it('renders removed blocks in place, keeps nested schemas and never mutates snapshots', () => {
    const before = doc(
      block('a', '旧'),
      block('b', '被删除'),
      block('c', '代码', { type: 'codeBlock' }),
    );
    const after = doc(
      block('a', '新'),
      block('c', '更新代码', { type: 'codeBlock' }),
      block('d', '新增'),
    );
    const saved = structuredClone(before);
    const result = historyDifference(before, after);
    expect(result.json.content?.map((n) => n.attrs?.blockId)).toEqual([
      'a',
      'history-deleted:b',
      'history-deleted:c',
      'c',
      'd',
    ]);
    expect(result.summary).toEqual({ added: 1, deleted: 1, modified: 2, moved: 0 });
    expect(before).toEqual(saved);
    const nested = historyDifference(
      doc(
        block('list', '', {
          type: 'bulletList',
          children: [block('li', '', { type: 'listItem', children: [block('p', '旧')] })],
        }),
      ),
      doc(
        block('list', '', {
          type: 'bulletList',
          children: [block('li', '', { type: 'listItem', children: [block('p', '新')] })],
        }),
      ),
    );
    expect(nested.summary.modified).toBe(1);
  });
  it('ignores paragraph revision/bookmark metadata and exposes moves separately', () => {
    const before = doc(block('a', 'A'), block('b', 'B'));
    const after = doc(
      block('b', 'B'),
      block('a', 'A', { revision: 9, attrs: { bookmarked: true } }),
    );
    expect(historyDifference(before, after).summary).toEqual({
      added: 0,
      deleted: 0,
      modified: 0,
      moved: 2,
    });
    expect(
      historyDifference(before, doc(block('inserted', '新增'), ...before.blocks)).summary.moved,
    ).toBe(0);
  });
  it('bounds work for long paragraphs and keeps the after text reconstructible', () => {
    const text = '甲'.repeat(4000);
    const result = inlineDifference([{ text }], [{ text: '乙'.repeat(4000) }]);
    expect(
      result
        .filter((r) => !r.marks?.some((m) => m.attrs?.change === 'delete'))
        .map((r) => r.text)
        .join(''),
    ).toBe('乙'.repeat(4000));
  });
  it('converts nested list types with unique preview identities and preserves snapshots', () => {
    const list = block('list', '', {
      type: 'bulletList',
      children: [block('item', '', { type: 'listItem', children: [block('text', '原正文')] })],
    });
    const saved = structuredClone(list);
    const result = historyDifference(
      doc(list),
      doc({ ...structuredClone(list), type: 'orderedList' }),
    );
    const ids: string[] = [];
    const visit = (nodes: any[]) =>
      nodes.forEach((n) => {
        if (n.attrs?.blockId) ids.push(n.attrs.blockId);
        visit(n.content ?? []);
      });
    visit(result.json.content ?? []);
    expect(new Set(ids).size).toBe(ids.length);
    expect(result.summary.moved).toBe(0);
    expect(result.json.content).toHaveLength(1);
    expect(list).toEqual(saved);
  });
  it('uses the earliest before and latest after for an interval, retains legacy snapshots', () => {
    const before = doc(block('a', '前')),
      after = doc(block('a', '后'));
    expect(
      historyComparison(
        { id: 'a', content: before, result_content: before },
        { id: 'b', content: before, result_content: after },
        'n',
      ),
    ).toEqual({ before, after, legacy: false });
    expect(
      historyComparison({ id: 'old', content: before }, { id: 'old', content: before }, 'n'),
    ).toEqual({ before, after: before, legacy: true });
  });
  it('groups continuous events without crossing the local day or a 30-minute idle gap', () => {
    const events = [
      '2026-10-28T09:35:00',
      '2026-10-28T09:10:00',
      '2026-10-28T08:00:00',
      '2026-10-27T23:59:00',
    ].map(
      (created_at, i) =>
        ({
          id: String(i),
          created_at,
          operation: 'edit',
          document_version: i,
          summary: {},
        }) as HistoryEvent,
    );
    expect(groupHistory(events).map((g) => g.events.length)).toEqual([2, 1, 1]);
  });
});
