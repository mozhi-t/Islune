import { expect, it } from 'vitest';
import { attachmentImageNode, attachmentSource, extractAttachmentIds } from './attachments';

it('stores attachment references without image bytes and deduplicates nested references', () => {
  const a = attachmentImageNode({ attachmentId: 'photo-a', alt: '风景' });
  const document = {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [a, a] },
      { type: 'image', attrs: { src: 'islune://attachment/photo-b' } },
      { type: 'image', attrs: { src: 'data:image/png;base64,secret' } },
    ],
  };
  expect(extractAttachmentIds(document)).toEqual(['photo-a', 'photo-b']);
  expect(JSON.stringify(a)).not.toContain('base64');
  expect(attachmentSource('photo-a')).toBe('islune://attachment/photo-a');
});
it('rejects path traversal and tolerates malformed or cyclic document trees', () => {
  expect(() => attachmentSource('../secret')).toThrow();
  const cyclic: { type: string; content: unknown[] } = { type: 'doc', content: [] };
  cyclic.content.push(cyclic, {
    type: 'image',
    attrs: { src: 'islune://attachment/%2E%2E%2Fsecret' },
  });
  expect(extractAttachmentIds(cyclic)).toEqual([]);
});
