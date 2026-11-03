import { describe, expect, it } from 'vitest';
import { noteOutline, outlineReadingIndex, visibleOutlineEntries } from './note-outline';
import { noteFromEditor } from './note-format';

describe('note outline', () => {
  it('keeps document order, skips body text and nests skipped heading levels under the nearest parent', () => {
    const document = noteFromEditor(
      {
        type: 'doc',
        content: [
          {
            type: 'heading',
            attrs: { level: 2, blockId: 'first' },
            content: [{ type: 'text', text: '安装' }],
          },
          { type: 'paragraph', content: [{ type: 'text', text: '不进入大纲' }] },
          {
            type: 'heading',
            attrs: { level: 4, blockId: 'child' },
            content: [{ type: 'text', text: '启动' }],
          },
          {
            type: 'heading',
            attrs: { level: 3, blockId: 'sibling' },
            content: [{ type: 'text', text: '配置' }],
          },
          { type: 'heading', attrs: { level: 1, blockId: 'last' } },
        ],
      },
      'note',
    );
    expect(noteOutline(document)).toEqual([
      { id: 'first', title: '安装', level: 2, ancestors: [] },
      { id: 'child', title: '启动', level: 4, ancestors: ['first'] },
      { id: 'sibling', title: '配置', level: 3, ancestors: ['first'] },
      { id: 'last', title: '未命名标题', level: 1, ancestors: [] },
    ]);
  });
  it('handles missing documents and an empty document', () => {
    expect(noteOutline(null)).toEqual([]);
    expect(noteOutline({ format: 'islune.note', blocks: [] })).toEqual([]);
  });

  it('folds complete subtrees while preserving nested fold choices and later root headings', () => {
    const entries = noteOutline(
      noteFromEditor(
        {
          type: 'doc',
          content: [1, 3, 4, 2, 5, 1].map((level, index) => ({
            type: 'heading',
            attrs: { level, blockId: String(index) },
          })),
        },
        'folded',
      ),
    );
    expect(visibleOutlineEntries(entries, new Set(['0', '1'])).map((entry) => entry.id)).toEqual([
      '0',
      '5',
    ]);
    expect(visibleOutlineEntries(entries, new Set(['1'])).map((entry) => entry.id)).toEqual([
      '0',
      '1',
      '3',
      '4',
      '5',
    ]);
    expect(visibleOutlineEntries(entries, new Set()).map((entry) => entry.id)).toEqual([
      '0',
      '1',
      '2',
      '3',
      '4',
      '5',
    ]);
  });

  it('locates the reading heading at boundaries with logarithmic layout reads', () => {
    let reads = 0;
    const top = (index: number) => {
      reads++;
      return index * 100;
    };
    expect(outlineReadingIndex(100000, top, 8734210)).toBe(87342);
    expect(reads).toBeLessThanOrEqual(17);
    expect(outlineReadingIndex(5, top, -1)).toBe(0);
    expect(outlineReadingIndex(5, top, 200)).toBe(2);
    expect(outlineReadingIndex(5, top, 1000)).toBe(4);
    expect(
      outlineReadingIndex(
        0,
        () => {
          throw new Error('no headings to measure');
        },
        0,
      ),
    ).toBe(0);
  });
});
