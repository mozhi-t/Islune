import { describe, expect, it } from 'vitest';
import { noteOutline } from './note-outline';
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
});
