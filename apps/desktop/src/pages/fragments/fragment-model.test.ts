import { describe, expect, it } from 'vitest';
import { fragmentTags, fragmentText, normalizeFragment } from './fragment-model';
describe('fragment document normalization', () => {
  it('recognizes tags across formatting boundaries without interpreting C# or URL fragments', () => {
    const document = normalizeFragment({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: '思考 #学', marks: [{ type: 'bold' }] },
            { type: 'text', text: '习/前端 C', marks: [{ type: 'italic' }] },
            { type: 'text', text: '# https://site/#anchor #invalid//path' },
          ],
        },
      ],
    });
    expect(fragmentTags(document.doc)).toEqual(['学习/前端']);
    expect(fragmentText(document.doc)).toBe(
      '思考 #学习/前端 C# https://site/#anchor #invalid//path',
    );
    expect(document.doc.content![0].content![0].marks).toEqual([{ type: 'bold' }]);
  });
  it('does not turn linked labels or adjacent text into independent tags', () => {
    const document = normalizeFragment({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: '#链接',
              marks: [{ type: 'link', attrs: { href: 'https://example.com' } }],
            },
            { type: 'text', text: '#相邻 #有效/子标签' },
          ],
        },
      ],
    });
    expect(fragmentTags(document.doc)).toEqual(['有效/子标签']);
  });
});
