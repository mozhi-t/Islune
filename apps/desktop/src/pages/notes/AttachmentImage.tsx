import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import Image from '@tiptap/extension-image';
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react';
import { ImageOff, LoaderCircle } from 'lucide-react';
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
      style={{
        margin: '18px 0',
        position: 'relative',
        padding: 4,
        borderRadius: 9,
        outline: selected ? '2px solid var(--accent)' : 'none',
      }}
    >
      {loading ? (
        <div
          role="status"
          style={{
            minHeight: 90,
            display: 'flex',
            gap: 8,
            alignItems: 'center',
            justifyContent: 'center',
            color: 'var(--muted)',
            fontSize: 12,
          }}
        >
          <LoaderCircle size={17} className="spin" /> 正在读取本地图片…
        </div>
      ) : error ? (
        <div
          role="alert"
          style={{
            minHeight: 90,
            display: 'flex',
            gap: 8,
            alignItems: 'center',
            justifyContent: 'center',
            padding: 12,
            background: 'var(--background)',
            color: 'var(--muted)',
            fontSize: 12,
          }}
        >
          <ImageOff size={18} />
          <span>{error}</span>
          {attachmentId && (
            <button
              type="button"
              className="button button-ghost"
              onClick={() => void attachment.refetch()}
            >
              重试
            </button>
          )}
        </div>
      ) : (
        <img
          src={src}
          alt={String(node.attrs.alt || '')}
          title={node.attrs.title ? String(node.attrs.title) : undefined}
          width={node.attrs.width || undefined}
          height={node.attrs.height || undefined}
          draggable={false}
          onError={() => setFailed(true)}
          style={{ display: 'block', maxWidth: '100%', height: 'auto', borderRadius: 6 }}
        />
      )}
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
