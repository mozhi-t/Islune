import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import Image from '@tiptap/extension-image';
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react';
import { ImagePreview } from '@islune/ui';
import { call } from '../../services/core';

import { validAttachmentId, idFromSource, attachmentSource } from './attachments';
export { attachmentImageNode, extractAttachmentIds, attachmentSource } from './attachments';

function AttachmentImageView({ node, selected }: NodeViewProps) {
  const attachmentId = validAttachmentId(node.attrs.attachmentId)
    ? node.attrs.attachmentId
    : idFromSource(node.attrs.src);
  const normalSource =
    typeof node.attrs.src === 'string' && !node.attrs.src.startsWith('islune://')
      ? node.attrs.src
      : '';
  const [failed, setFailed] = useState(false);
  const attachment = useQuery({
    queryKey: ['attachments', 'official.notes', attachmentId],
    enabled: !!attachmentId,
    queryFn: () =>
      call<{ dataUrl?: string; data_url?: string }>('attachment_read', {
        pluginId: 'official.notes',
        id: attachmentId,
      }),
    retry: 1,
    staleTime: Infinity,
  });
  useEffect(() => setFailed(false), [attachmentId, normalSource, attachment.data]);
  const src = attachmentId
    ? attachment.data?.dataUrl || attachment.data?.data_url || ''
    : normalSource;
  const loading = !!attachmentId && attachment.isPending;
  const error =
    attachment.error?.message ||
    (failed ? '图片暂时无法显示' : !loading && !src ? '图片引用无效' : '');
  return (
    <NodeViewWrapper
      as="figure"
      contentEditable={false}
      data-drag-handle
      data-attachment-id={attachmentId || undefined}
      data-block-id={node.attrs.blockId || undefined}
      style={{
        margin: '18px 0',
        position: 'relative',
        padding: 4,
        borderRadius: 'calc(var(--radius) + 4px)',
        outline: selected ? '2px solid var(--accent)' : 'none',
        backgroundColor: node.attrs.backgroundColor || undefined,
      }}
    >
      <ImagePreview
        loading={loading}
        error={error}
        src={src}
        alt={String(node.attrs.alt || '')}
        title={node.attrs.title ? String(node.attrs.title) : undefined}
        width={node.attrs.width || undefined}
        height={node.attrs.height || undefined}
        onError={() => setFailed(true)}
        onRetry={attachmentId ? () => attachment.refetch() : undefined}
      />
    </NodeViewWrapper>
  );
}

export const AttachmentImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      attachmentId: {
        default: null,
        parseHTML: (element) => {
          const id = element.getAttribute('data-attachment-id');
          return validAttachmentId(id) ? id : idFromSource(element.getAttribute('src'));
        },
        renderHTML: (attributes) =>
          validAttachmentId(attributes.attachmentId)
            ? {
                'data-attachment-id': attributes.attachmentId,
                src: attachmentSource(attributes.attachmentId),
              }
            : {},
      },
    };
  },
  addNodeView() {
    return ReactNodeViewRenderer(AttachmentImageView);
  },
}).configure({ allowBase64: false });

export default AttachmentImage;
