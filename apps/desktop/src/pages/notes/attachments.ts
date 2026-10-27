export interface AttachmentImageOptions {
  attachmentId: string;
  alt?: string;
  title?: string;
}

export function validAttachmentId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/.test(value);
}
export function attachmentSource(id: string) {
  if (!validAttachmentId(id)) throw new Error('附件 ID 无效');
  return `islune://attachment/${encodeURIComponent(id)}`;
}
export function attachmentImageNode(options: AttachmentImageOptions) {
  return {
    type: 'image',
    attrs: {
      attachmentId: options.attachmentId,
      src: attachmentSource(options.attachmentId),
      alt: options.alt || '',
      title: options.title || null,
    },
  };
}
export function idFromSource(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = /^islune:\/\/attachment\/([^/?#]+)$/.exec(value);
  if (!match) return null;
  try {
    const id = decodeURIComponent(match[1]);
    return validAttachmentId(id) ? id : null;
  } catch {
    return null;
  }
}

/** Extract Core attachment references without inspecting or copying image bytes. */
export function extractAttachmentIds(json: unknown): string[] {
  const result = new Set<string>();
  const queue: unknown[] = [json];
  const seen = new WeakSet<object>();
  let visited = 0;
  while (queue.length && visited < 100000) {
    const item = queue.pop();
    visited++;
    if (!item || typeof item !== 'object' || seen.has(item)) continue;
    seen.add(item);
    if (Array.isArray(item)) {
      for (let index = item.length - 1; index >= 0; index--) queue.push(item[index]);
      continue;
    }
    const node = item as {
      type?: unknown;
      attrs?: { attachmentId?: unknown; src?: unknown };
      content?: unknown;
      blocks?: unknown;
      children?: unknown;
    };
    if (node.type === 'image' && node.attrs) {
      const id = validAttachmentId(node.attrs.attachmentId)
        ? node.attrs.attachmentId
        : idFromSource(node.attrs.src);
      if (id) result.add(id);
    }
    if (Array.isArray(node.content)) queue.push(node.content);
    if (Array.isArray(node.blocks)) queue.push(node.blocks);
    if (Array.isArray(node.children)) queue.push(node.children);
  }
  return [...result];
}
