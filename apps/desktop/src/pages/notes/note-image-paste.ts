import { Extension, type EditorEvents } from '@tiptap/react';
import { Plugin } from '@tiptap/pm/state';
import { call } from '../../services/core';
import { useAppStore } from '../../stores/app';
import { attachmentImageNode } from './attachments';

const maxImageBytes = 20 * 1024 * 1024;

function readImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('无法读取剪贴板中的图片'));
    reader.readAsDataURL(file);
  });
}

export const NoteImagePaste = Extension.create<{ noteId: string }>({
  name: 'noteImagePaste',

  addOptions: () => ({ noteId: '' }),

  addProseMirrorPlugins() {
    const editor = this.editor;
    const { noteId } = this.options;
    let pending = Promise.resolve();

    return [
      new Plugin({
        props: {
          handleDOMEvents: {
            paste(view, event) {
              const clipboard = event.clipboardData;
              if (!clipboard || event.defaultPrevented || !view.editable || view.composing)
                return false;
              const files = Array.from(clipboard.files).filter((file) =>
                file.type.startsWith('image/'),
              );
              const html = clipboard.getData('text/html');
              if (!files.length && !html.includes('file:')) return false;
              let sources: (File | string)[] = files;
              if (html) {
                // Leave rich text pastes to ProseMirror when they carry accompanying text.
                const template = document.createElement('template');
                template.innerHTML = html;
                if (template.content.textContent?.trim()) return false;
                if (!files.length) {
                  const urls = Array.from(template.content.querySelectorAll('img')).map(
                    (image) => image.getAttribute('src') || '',
                  );
                  if (!urls.every((source) => source.startsWith('file:'))) return false;
                  sources = urls;
                }
              }
              if (!sources.length) return false;
              event.preventDefault();

              let destination = view.state.selection.getBookmark();
              const followEdits = ({
                transaction,
                appendedTransactions,
              }: EditorEvents['transaction']) => {
                for (const change of [transaction, ...appendedTransactions]) {
                  destination = destination.map(change.mapping);
                }
              };
              editor.on('transaction', followEdits);

              // Persist pastes in order, keeping their positions mapped while the user edits.
              const canInsert = () => !editor.isDestroyed && view.dom.isConnected && view.editable;
              pending = pending.then(async () => {
                try {
                  if (!canInsert()) return;
                  if (files.some((file) => file.size > maxImageBytes)) {
                    throw new Error('单张图片最多 20 MiB');
                  }
                  const images = [];
                  for (const source of sources) {
                    if (!canInsert()) return;
                    const attachment =
                      typeof source === 'string'
                        ? await call<{ id: string }>('note_import_clipboard_image', {
                            source,
                            noteId,
                          })
                        : await call<{ id: string }>('service_request', {
                            pluginId: 'official.notes',
                            operation: 'attachments.create',
                            payload: {
                              name: source.name,
                              dataUrl: await readImage(source),
                              noteId,
                            },
                          });
                    images.push(attachmentImageNode({ attachmentId: attachment.id }));
                  }
                  if (!canInsert()) return;
                  const selection = destination.resolve(view.state.doc);
                  editor.commands.insertContentAt(
                    { from: selection.from, to: selection.to },
                    images,
                    {
                      updateSelection: selection.eq(view.state.selection),
                    },
                  );
                } catch (error) {
                  if (canInsert())
                    useAppStore
                      .getState()
                      .notify(`粘贴图片失败：${(error as Error).message}`, 'error');
                } finally {
                  editor.off('transaction', followEdits);
                }
              });
              return true;
            },
          },
        },
      }),
    ];
  },
});
