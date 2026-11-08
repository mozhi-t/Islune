import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import Image from '@tiptap/extension-image';
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react';
import { ImagePreview } from '@islune/ui';
import { call } from '../../services/core';
import { imageDimension, NoteImageResize } from './NoteImageResize';

import { validAttachmentId, idFromSource, attachmentSource } from './attachments';
export { attachmentImageNode, extractAttachmentIds, attachmentSource } from './attachments';

function AttachmentImageView({ node, editor, getPos, updateAttributes }: NodeViewProps) {
  const attachmentId = validAttachmentId(node.attrs.attachmentId)
    ? node.attrs.attachmentId
    : idFromSource(node.attrs.src);
  const normalSource =
    typeof node.attrs.src === 'string' && !node.attrs.src.startsWith('islune://')
      ? node.attrs.src
      : '';
  const [failed, setFailed] = useState(false);
  const [loadedSource, setLoadedSource] = useState('');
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
  const width = imageDimension(node.attrs.width);
  const height = imageDimension(node.attrs.height);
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
        backgroundColor: node.attrs.backgroundColor || undefined,
      }}
    >
      <NoteImageResize
        ready={!!src && !loading && !error && loadedSource === src}
        width={width}
        onSelect={() => {
          const position = getPos();
          if (editor.isEditable && typeof position === 'number')
            editor.commands.setNodeSelection(position);
        }}
        onCommit={(size) => {
          if (editor.isEditable && (width !== size.width || height !== size.height))
            updateAttributes(size);
        }}
      >
        <ImagePreview
          loading={loading}
          error={error}
          src={src}
          alt={String(node.attrs.alt || '')}
          title={node.attrs.title ? String(node.attrs.title) : undefined}
          width={width ?? undefined}
          height={height ?? undefined}
          style={{
            width: `var(--note-image-preview-width, ${width ? '100%' : 'auto'})`,
            height: 'var(--note-image-preview-height, auto)',
            aspectRatio: width && height ? `${width} / ${height}` : undefined,
          }}
          onLoad={() => setLoadedSource(src)}
          onError={() => setFailed(true)}
          onRetry={attachmentId ? () => attachment.refetch() : undefined}
        />
      </NoteImageResize>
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
