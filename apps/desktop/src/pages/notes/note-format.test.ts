import { describe, expect, it } from 'vitest';
import {
  blockText,
  legacyBlockId,
  noteBlocks,
  noteFromEditor,
  noteToEditor,
  readNote,
} from './note-format';
import { extractAttachmentIds } from './attachments';

describe('private note format', () => {
  it('round trips nested blocks, marks, colors, bookmarks and attachments', () => {
    const source = {
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: {
            level: 3,
            blockId: 'heading',
            revision: 5,
            bookmarked: true,
            textColor: '#086ad8',
          },
          content: [{ type: 'text', text: '标题', marks: [{ type: 'bold' }] }],
        },
        {
          type: 'bulletList',
          attrs: { blockId: 'list' },
          content: [
            {
              type: 'listItem',
              attrs: { blockId: 'item' },
              content: [
                {
                  type: 'paragraph',
                  attrs: { blockId: 'p' },
                  content: [
                    { type: 'text', text: '列表' },
                    { type: 'hardBreak' },
                    { type: 'text', text: '换行' },
                  ],
                },
              ],
            },
          ],
        },
        { type: 'image', attrs: { blockId: 'image', attachmentId: 'image-123' } },
      ],
    };
    const note = noteFromEditor(source, 'note');
    expect(note.format).toBe('islune.note');
    expect(note.blocks[0].revision).toBe(5);
    expect(note.blocks[0].attrs.bookmarked).toBe(true);
    expect(noteFromEditor(noteToEditor(note, 'note'), 'note')).toEqual(note);
    expect(noteBlocks(note)).toHaveLength(5);
    expect(blockText(note.blocks[1])).toBe('列表\n换行');
    expect(extractAttachmentIds(note)).toEqual(['image-123']);
  });
  it('uses deterministic legacy identities and repairs duplicated pasted identities', () => {
    const json = {
      type: 'doc',
      content: [
        { type: 'paragraph' },
        { type: 'paragraph', attrs: { blockId: 'p', bookmarked: true } },
        { type: 'paragraph', attrs: { blockId: 'p', bookmarked: true } },
      ],
    };
    const note = readNote(json, 'legacy');
    expect(note.blocks[0].id).toBe(legacyBlockId('legacy', '0'));
    expect(note.blocks[1].id).toBe('p');
    expect(note.blocks[2].id).not.toBe('p');
    expect(note.blocks[2].attrs.bookmarked).toBe(false);
    expect(() => readNote({ format: 'future.note' }, 'legacy')).toThrow('不支持');
  });
});
