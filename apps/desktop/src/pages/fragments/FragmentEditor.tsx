import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { EditorContent, Node, mergeAttributes, useEditor, type JSONContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { TextSelection } from '@tiptap/pm/state';
import { open } from '@tauri-apps/plugin-dialog';
import {
  Bold,
  Italic,
  Underline,
  Strikethrough,
  Link as LinkIcon,
  List,
  ListOrdered,
  Quote,
  Hash,
  ImagePlus,
  Type,
  Send,
  X,
} from 'lucide-react';
import { Button, Dialog, DialogFooter, Input, FloatingMenu, FloatingMenuItem } from '@islune/ui';
import { call, settings } from '../../services/core';
import { registerSave } from '../../services/autosave';
import { useAppStore } from '../../stores/app';
import {
  emptyDocument,
  fragmentCharacterCount,
  fragmentPlugin,
  normalizeFragment,
  type FragmentDraft,
  type FragmentTag,
} from './fragment-model';

const TagNode = Node.create({
  name: 'fragmentTag',
  group: 'inline',
  inline: true,
  atom: true,
  addAttributes: () => ({ path: { default: '' } }),
  parseHTML: () => [
    {
      tag: 'span[data-fragment-tag]',
      getAttrs: (el) => ({ path: (el as HTMLElement).dataset.fragmentTag }),
    },
  ],
  renderHTML: ({ node, HTMLAttributes }) => [
    'span',
    mergeAttributes(HTMLAttributes, {
      'data-fragment-tag': node.attrs.path,
      class: 'fragment-tag',
      contenteditable: 'false',
    }),
    `#${node.attrs.path}`,
  ],
  renderText: ({ node }) => `#${node.attrs.path}`,
  addKeyboardShortcuts() {
    return {
      Backspace: () => {
        const { $from, empty } = this.editor.state.selection;
        if (!empty || $from.nodeBefore?.type.name !== 'fragmentTag') return false;
        const previous = $from.nodeBefore;
        return this.editor
          .chain()
          .deleteRange({ from: $from.pos - previous.nodeSize, to: $from.pos })
          .insertContent(`#${previous.attrs.path}`)
          .run();
      },
    };
  },
});

export function FragmentEditor({
  initial,
  draftKey,
  tags,
  editing = false,
  focus = false,
  placeholder = '现在的想法是…',
  submitShortcut = true,
  onSave,
  onCancel,
  onReload,
}: {
  initial?: FragmentDraft;
  draftKey: string;
  tags: FragmentTag[];
  editing?: boolean;
  focus?: boolean;
  placeholder?: string;
  submitShortcut?: boolean;
  onSave: (draft: FragmentDraft, separate: boolean) => Promise<void>;
  onCancel?: () => void;
  onReload?: () => void;
}) {
  const notify = useAppStore((s) => s.notify);
  const shortcut = useRef(submitShortcut);
  shortcut.current = submitShortcut;
  const [ready, setReady] = useState(false);
  const [attachments, setAttachments] = useState(initial?.attachmentIds ?? []);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [formatAnchor, setFormatAnchor] = useState<HTMLElement | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [url, setUrl] = useState('');
  const [suggestion, setSuggestion] = useState<{
    from: number;
    to: number;
    query: string;
    x: number;
    y: number;
  } | null>(null);
  const [suggestionIndex, setSuggestionIndex] = useState(0);
  const [, refresh] = useState(0);
  const snapshot = useRef<FragmentDraft>(
    initial ?? { document: emptyDocument(), attachmentIds: [] },
  );
  const dirty = useRef(false);
  const queue = useRef(Promise.resolve());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(true);
  const focused = useRef(false);
  const submitRef = useRef<(separate?: boolean) => Promise<void>>(async () => {});
  const suggestionRef = useRef(suggestion);
  const choicesRef = useRef<string[]>([]);
  const indexRef = useRef(0);
  const chooseRef = useRef<(path: string) => void>(() => {});
  const persist = () => {
    if (!dirty.current) return queue.current;
    const value = structuredClone(snapshot.current);
    queue.current = queue.current
      .catch(() => {})
      .then(async () => {
        await settings.set(draftKey, value);
      });
    return queue.current;
  };
  const schedule = () => {
    dirty.current = true;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      void persist().catch((e) => notify(`草稿保存失败：${e.message}`, 'error'));
    }, 500);
  };
  const editor = useEditor({
    editable: false,
    extensions: [
      StarterKit.configure({
        heading: false,
        code: false,
        codeBlock: false,
        horizontalRule: false,
        link: { openOnClick: false },
      }),
      TagNode,
    ],
    content: snapshot.current.document.doc,
    editorProps: {
      attributes: {
        class: 'fragment-editor-content',
        role: 'textbox',
        'aria-label': editing ? '编辑碎片笔记' : '碎片笔记内容',
        'aria-multiline': 'true',
        'data-placeholder': '现在的想法是…',
      },
      handleKeyDown: (_view, event) => {
        if (event.isComposing) return false;
        if (shortcut.current && (event.ctrlKey || event.metaKey) && event.key === 'Enter') {
          event.preventDefault();
          void submitRef.current();
          return true;
        }
        if (suggestionRef.current) {
          if (event.key === 'Escape') {
            setSuggestion(null);
            return true;
          }
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            setSuggestionIndex(
              (i) =>
                (i + (event.key === 'ArrowDown' ? 1 : -1) + choicesRef.current.length) %
                choicesRef.current.length,
            );
            return true;
          }
          if (event.key === 'Enter' || event.key === 'Tab') {
            event.preventDefault();
            chooseRef.current(choicesRef.current[indexRef.current]);
            return true;
          }
        }
        return false;
      },
    },
    onUpdate: ({ editor: current }) => {
      if (!current.isEditable) return;
      snapshot.current = { ...snapshot.current, document: normalizeFragment(current.getJSON()) };
      schedule();
      refresh((n) => n + 1);
    },
    onSelectionUpdate: () => refresh((n) => n + 1),
  });
  useEffect(() => {
    alive.current = true;
    let cancelled = false;
    void settings
      .get<FragmentDraft>(draftKey)
      .then((saved) => {
        if (cancelled || dirty.current) return;
        if (saved?.document?.format === 'islune.fragment' && Array.isArray(saved.attachmentIds)) {
          snapshot.current = saved;
          setAttachments(saved.attachmentIds);
          editor?.commands.setContent(saved.document.doc, { emitUpdate: false });
        }
      })
      .catch((e) => notify(`无法读取草稿：${e.message}`, 'error'))
      .finally(() => {
        if (!cancelled) {
          setReady(true);
        }
      });
    const unregister = registerSave(draftKey, persist);
    return () => {
      cancelled = true;
      alive.current = false;
      unregister();
      if (timer.current) clearTimeout(timer.current);
      void persist().catch((e) => notify(`草稿保存失败：${e.message}`, 'error'));
    };
  }, [editor, draftKey]);
  useEffect(() => {
    editor?.setEditable(ready && !busy, false);
    if (editor && ready && focus && !focused.current) {
      focused.current = true;
      editor.view.dispatch(editor.state.tr.setSelection(TextSelection.atEnd(editor.state.doc)));
      editor.view.focus();
    }
  }, [editor, ready, busy, focus]);
  useEffect(() => {
    if (!editor) return;
    const update = () => {
      if (editor.view.composing) return;
      const { $from, empty } = editor.state.selection;
      const before = $from.parent.textBetween(0, $from.parentOffset, '', '\ufffc');
      const match = empty ? before.match(/(?:^|\s)#([\p{L}\p{N}_\/-]*)$/u) : null;
      if (match) {
        const coords = editor.view.coordsAtPos($from.pos);
        setSuggestion({
          from: $from.pos - match[1].length - 1,
          to: $from.pos,
          query: match[1],
          x: coords.left,
          y: coords.bottom,
        });
        setSuggestionIndex(0);
      } else setSuggestion(null);
    };
    editor.on('update', update);
    editor.on('selectionUpdate', update);
    return () => {
      editor.off('update', update);
      editor.off('selectionUpdate', update);
    };
  }, [editor]);
  const choices = tags
    .filter((t) => t.path.toLocaleLowerCase().includes(suggestion?.query.toLocaleLowerCase() ?? ''))
    .slice(0, 7)
    .map((t) => t.path);
  const query = suggestion?.query ?? '';
  if (query && query.split('/').every(Boolean) && !choices.includes(query)) choices.push(query);
  if (!choices.length) choices.push(query || '标签');
  suggestionRef.current = suggestion;
  choicesRef.current = choices;
  indexRef.current = Math.min(suggestionIndex, choices.length - 1);
  chooseRef.current = (path) => {
    if (!suggestion || !path) return;
    editor
      ?.chain()
      .focus()
      .insertContentAt({ from: suggestion.from, to: suggestion.to }, [
        { type: 'fragmentTag', attrs: { path } },
        { type: 'text', text: ' ' },
      ])
      .run();
    setSuggestion(null);
  };
  async function clearDraft() {
    dirty.current = false;
    if (timer.current) clearTimeout(timer.current);
    await queue.current.catch(() => {});
    try {
      await settings.set(draftKey, null);
    } catch (error) {
      dirty.current = true;
      throw error;
    }
  }
  async function discard(callback?: () => void) {
    try {
      await clearDraft();
      callback?.();
    } catch (error) {
      notify(`无法清除草稿：${(error as Error).message}`, 'error');
    }
  }
  submitRef.current = async (separate = false) => {
    if (!editor || busy || !ready) return;
    const document = normalizeFragment(editor.getJSON());
    if (!fragmentCharacterCount(document.doc) && !attachments.length) return;
    setBusy(true);
    setSuggestion(null);
    try {
      snapshot.current = { ...snapshot.current, document, attachmentIds: attachments };
      await persist();
      await onSave(snapshot.current, separate);
      try {
        await clearDraft();
      } catch (error) {
        notify(`笔记已保存，草稿清理失败：${(error as Error).message}`, 'error');
      }
      if (editing) onCancel?.();
      if (alive.current) {
        editor.commands.clearContent(false);
        snapshot.current = { document: emptyDocument(), attachmentIds: [] };
        setAttachments([]);
        setConflict(false);
      }
    } catch (e) {
      if ((e as { code?: string }).code === 'VERSION_CONFLICT') setConflict(true);
      notify((e as Error).message, 'error');
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  async function attach() {
    try {
      const paths = await open({
        multiple: true,
        filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }],
      });
      if (!paths) return;
      setBusy(true);
      const imported: string[] = [];
      for (const path of typeof paths === 'string' ? [paths] : paths) {
        const result = await call<{ id: string }>('attachment_import', {
          pluginId: fragmentPlugin,
          path,
        });
        imported.push(result.id);
      }
      const next = [...snapshot.current.attachmentIds, ...imported];
      snapshot.current = { ...snapshot.current, attachmentIds: next };
      setAttachments(next);
      schedule();
    } catch (e) {
      notify((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }
  const characterCount = fragmentCharacterCount(editor?.getJSON() ?? {});
  const format = (action: () => void) => {
    action();
    refresh((n) => n + 1);
  };
  return (
    <section
      className={`fragment-composer ${editing ? 'is-editing' : ''}`}
      style={{ '--fragment-placeholder': JSON.stringify(placeholder) } as React.CSSProperties}
      aria-label={editing ? '编辑笔记' : '记录笔记'}
    >
      <EditorContent editor={editor} />
      <FragmentImages
        ids={attachments}
        onRemove={
          busy
            ? undefined
            : (id) => {
                const next = attachments.filter((a) => a !== id);
                setAttachments(next);
                snapshot.current.attachmentIds = next;
                schedule();
              }
        }
      />
      {conflict && (
        <div className="fragment-conflict" role="alert">
          这条笔记已在另一处更新，草稿已保留。
          <Button onClick={() => void submitRef.current(true)}>另存一条</Button>
          <Button onClick={() => void discard(onReload)}>重新读取</Button>
        </div>
      )}
      <footer className="fragment-composer-footer">
        <div className="fragment-tools" role="toolbar" aria-label="笔记格式">
          <Button
            variant="ghost"
            aria-label="插入标签"
            title="标签"
            disabled={!ready || busy}
            onClick={() => editor?.chain().focus().insertContent(' #').run()}
          >
            <Hash size={18} />
          </Button>
          <Button
            variant="ghost"
            aria-label="添加图片"
            title="图片"
            disabled={!ready || busy}
            onClick={() => void attach()}
          >
            <ImagePlus size={18} />
          </Button>
          <Button
            variant="ghost"
            aria-label="文字格式"
            title="文字格式"
            disabled={!ready || busy}
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => setFormatAnchor(formatAnchor ? null : e.currentTarget)}
          >
            <Type size={18} />
          </Button>
          <Button
            variant="ghost"
            aria-label="无序列表"
            aria-pressed={editor?.isActive('bulletList')}
            disabled={!ready || busy}
            onClick={() =>
              format(() => {
                editor?.chain().focus().toggleBulletList().run();
              })
            }
          >
            <List size={18} />
          </Button>
          <Button
            variant="ghost"
            aria-label="有序列表"
            aria-pressed={editor?.isActive('orderedList')}
            disabled={!ready || busy}
            onClick={() =>
              format(() => {
                editor?.chain().focus().toggleOrderedList().run();
              })
            }
          >
            <ListOrdered size={18} />
          </Button>
          <Button
            variant="ghost"
            aria-label="引用"
            aria-pressed={editor?.isActive('blockquote')}
            disabled={!ready || busy}
            onClick={() =>
              format(() => {
                editor?.chain().focus().toggleBlockquote().run();
              })
            }
          >
            <Quote size={17} />
          </Button>
        </div>
        <div className="fragment-submit">
          <span className="fragment-word-count" aria-label="字数">
            {characterCount}
          </span>
          {editing && (
            <Button variant="ghost" disabled={busy} onClick={() => void discard(onCancel)}>
              取消
            </Button>
          )}
          <Button
            variant="primary"
            className="fragment-send"
            aria-label={editing ? '保存笔记' : '记录笔记'}
            title={editing ? '保存修改 · Ctrl+Enter' : '记录 · Ctrl+Enter'}
            busy={busy}
            disabled={!ready || (!characterCount && !attachments.length)}
            onClick={() => void submitRef.current()}
          >
            <Send size={17} />
          </Button>
        </div>
      </footer>
      <FloatingMenu
        open={!!formatAnchor}
        onOpenChange={(v) => {
          if (!v) setFormatAnchor(null);
        }}
        anchor={formatAnchor}
        preserveFocus
        label="文字格式菜单"
      >
        {[
          [Bold, '粗体', 'bold'],
          [Italic, '斜体', 'italic'],
          [Underline, '下划线', 'underline'],
          [Strikethrough, '删除线', 'strike'],
        ].map(([Icon, label, mark]) => {
          const Glyph = Icon as typeof Bold;
          return (
            <FloatingMenuItem
              key={String(mark)}
              checked={editor?.isActive(String(mark))}
              onSelect={() =>
                format(() => {
                  editor?.chain().focus().toggleMark(String(mark)).run();
                })
              }
            >
              <Glyph size={16} />
              {String(label)}
            </FloatingMenuItem>
          );
        })}
        <FloatingMenuItem
          onSelect={() => {
            setUrl(editor?.getAttributes('link').href ?? '');
            setLinkOpen(true);
          }}
        >
          <LinkIcon size={16} />
          链接
        </FloatingMenuItem>
        <FloatingMenuItem
          onSelect={() => {
            editor?.chain().focus().unsetAllMarks().clearNodes().run();
          }}
        >
          清除格式
        </FloatingMenuItem>
      </FloatingMenu>
      <FloatingMenu
        open={!!suggestion}
        onOpenChange={(v) => {
          if (!v) setSuggestion(null);
        }}
        anchor={suggestion ? { x: suggestion.x, y: suggestion.y } : null}
        preserveFocus
        label="标签建议"
      >
        {choices.map((path, i) => (
          <FloatingMenuItem
            key={path}
            checked={i === indexRef.current}
            onSelect={() => chooseRef.current(path)}
          >
            <Hash size={14} />
            {path}
            {!tags.some((t) => t.path === path) && <small className="muted">创建</small>}
          </FloatingMenuItem>
        ))}
      </FloatingMenu>
      <Dialog open={linkOpen} onOpenChange={setLinkOpen} title="插入链接" size="compact">
        <Input
          aria-label="链接地址"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://"
        />
        <DialogFooter>
          <Button onClick={() => setLinkOpen(false)}>取消</Button>
          <Button
            variant="primary"
            onClick={() => {
              if (url && !/^(https?:\/\/|mailto:)/i.test(url)) {
                notify('请输入 http、https 或邮件链接', 'error');
                return;
              }
              if (url) editor?.chain().focus().extendMarkRange('link').setLink({ href: url }).run();
              else editor?.chain().focus().unsetLink().run();
              setLinkOpen(false);
            }}
          >
            保存链接
          </Button>
        </DialogFooter>
      </Dialog>
    </section>
  );
}

export function FragmentImages({
  ids,
  onRemove,
}: {
  ids: string[];
  onRemove?: (id: string) => void;
}) {
  if (!ids.length) return null;
  return (
    <div className="fragment-images">
      {ids.map((id) => (
        <FragmentImage key={id} id={id} onRemove={onRemove} />
      ))}
    </div>
  );
}
function FragmentImage({ id, onRemove }: { id: string; onRemove?: (id: string) => void }) {
  const image = useQuery({
    queryKey: ['attachments', fragmentPlugin, id],
    queryFn: () => call<{ dataUrl: string }>('attachment_read', { pluginId: fragmentPlugin, id }),
    staleTime: Infinity,
    retry: 1,
  });
  const [preview, setPreview] = useState(false);
  return (
    <figure>
      {image.data ? (
        <button
          type="button"
          className="fragment-image-open"
          aria-label="查看图片"
          onClick={() => setPreview(true)}
        >
          <img src={image.data.dataUrl} alt="笔记图片" loading="lazy" />
        </button>
      ) : (
        <span className="muted">{image.error ? '图片读取失败' : '正在读取图片…'}</span>
      )}
      {onRemove && (
        <Button
          variant="ghost"
          className="fragment-image-remove"
          aria-label="移除图片"
          onClick={() => onRemove(id)}
        >
          <X size={13} />
        </Button>
      )}
      <Dialog open={preview} onOpenChange={setPreview} title="笔记图片">
        {image.data && (
          <img className="fragment-image-preview" src={image.data.dataUrl} alt="笔记图片" />
        )}
      </Dialog>
    </figure>
  );
}
