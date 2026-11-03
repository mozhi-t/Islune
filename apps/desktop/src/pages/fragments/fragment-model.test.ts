import { describe, expect, it } from 'vitest';
import {
  fragmentTags,
  fragmentText,
  normalizeFragment,
  fragmentTrashCountdown,
} from './fragment-model';

describe('fragment trash countdown', () => {
  const deleted = '2026-11-04T00:00:00.000Z';
  const start = Date.parse(deleted);
  it('starts at 30 days and uses hours and minutes on the last day', () => {
    expect(fragmentTrashCountdown(deleted, start).label).toBe('剩余 30 天');
    expect(fragmentTrashCountdown(deleted, start + 29 * 86_400_000 + 3_600_000).label).toBe(
      '剩余 23 小时',
    );
    expect(fragmentTrashCountdown(deleted, start + 30 * 86_400_000 - 30 * 60_000).label).toBe(
      '剩余 30 分钟',
    );
    expect(fragmentTrashCountdown(deleted, start + 30 * 86_400_000 - 1).label).toBe('剩余 1 分钟');
  });
  it('does not show negative time or invent a deadline for invalid data', () => {
    expect(fragmentTrashCountdown(deleted, start + 30 * 86_400_000).label).toBe('已到期，等待清理');
    expect(fragmentTrashCountdown('invalid', start)).toEqual({
      label: '删除时间未知',
      expiresAt: null,
      urgent: false,
    });
  });
});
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
