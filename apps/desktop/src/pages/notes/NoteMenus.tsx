import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Bold,
  Italic,
  Underline,
  Strikethrough,
  Superscript,
  Subscript,
  Code,
  Link2,
  Palette,
  Highlighter,
  Eraser,
  Bookmark,
  BookmarkMinus,
  AlignLeft,
  AlignCenter,
  AlignRight,
  AlignJustify,
  AlignHorizontalDistributeCenter,
  Pilcrow,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  List,
  ListOrdered,
  ListChecks,
  Quote,
  CodeXml,
  Minus,
  ImagePlus,
  Table,
} from 'lucide-react';
import { FloatingMenu, FloatingMenuItem, FloatingMenuSeparator } from '@islune/ui';
import { setNoteMarkerMenu } from './NoteBlocks';

const colors = [
  '#202124',
  '#686b70',
  '#c84650',
  '#b36316',
  '#19845a',
  '#086ad8',
  '#8453b8',
  '#ffffff',
];
const backgrounds = [
  '#fff3c4',
  '#ffe2df',
  '#f3e4fb',
  '#dceeff',
  '#def2e6',
  '#f1f2f3',
  '#202124',
  '#ffffff',
];
function textSelectionRect(editor: Editor): DOMRect {
  const { from, to, head } = editor.state.selection;
  const start = editor.view.coordsAtPos(from, 1);
  const end = editor.view.coordsAtPos(to, -1);
  if (Math.abs(start.top - end.top) < 1 && Math.abs(start.bottom - end.bottom) < 1) {
    return DOMRect.fromRect({
      x: Math.min(start.left, end.left),
      y: start.top,
      width: Math.max(1, Math.abs(end.left - start.left)),
      height: start.bottom - start.top,
    });
  }
  // For a wrapped or multi-block selection, use the selected fragment on the
  // active end's line. Ignore tall block/widget boxes included by DOM ranges.
  const focus = head === from ? start : end;
  const range = editor.view.dom.ownerDocument.createRange();
  const fromDOM = editor.view.domAtPos(from, 1);
  const toDOM = editor.view.domAtPos(to, -1);
  range.setStart(fromDOM.node, fromDOM.offset);
  range.setEnd(toDOM.node, toDOM.offset);
  const fragments = Array.from(range.getClientRects()).filter(
    (rect) =>
      rect.width > 0 &&
      rect.bottom > focus.top &&
      rect.top < focus.bottom &&
      rect.height <= focus.bottom - focus.top + 2,
  );
  const left = fragments.length ? Math.min(...fragments.map((rect) => rect.left)) : focus.left;
  const right = fragments.length ? Math.max(...fragments.map((rect) => rect.right)) : focus.right;
  return DOMRect.fromRect({
    x: left,
    y: focus.top,
    width: Math.max(1, right - left),
    height: focus.bottom - focus.top,
  });
}
function ColorPalette({
  background,
  value,
  onChange,
}: {
  background: boolean;
  value?: string | null;
  onChange: (color: string | null) => void;
}) {
  return (
    <div className="note-colors" aria-label={background ? '背景颜色' : '文字颜色'}>
      {(background ? backgrounds : colors).map((color) => (
        <button
          type="button"
          key={color}
          title={color}
          aria-label={`设置颜色 ${color}`}
          aria-pressed={value?.toLowerCase() === color}
          className={value?.toLowerCase() === color ? 'is-selected' : undefined}
          style={{ backgroundColor: color }}
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => onChange(color)}
        />
      ))}
      <label
        className={`note-custom-color ${value && !(background ? backgrounds : colors).includes(value.toLowerCase()) ? 'is-selected' : ''}`}
        title="自定义颜色"
      >
        <Palette size={16} />
        <input
          aria-label="自定义颜色"
          type="color"
          value={value && /^#[0-9a-f]{6}$/i.test(value) ? value : '#202124'}
          onChange={(event) => onChange(event.target.value)}
        />
      </label>
      <button
        type="button"
        className="note-color-reset"
        onPointerDown={(e) => e.preventDefault()}
        onClick={() => onChange(null)}
      >
        默认
      </button>
    </div>
  );
}
export function NoteMenus({
  editor,
  disabled,
  onLink,
  onImage,
}: {
  editor: Editor | null;
  disabled: boolean;
  onLink: () => void;
  onImage: () => void;
}) {
  const [selection, setSelection] = useState<{
    from: number;
    to: number;
    x: number;
    y: number;
    width: number;
    height: number;
  } | null>(null);
  const [block, setBlock] = useState<{ id: string; anchor: HTMLElement } | null>(null);
  const [palette, setPalette] = useState<'text' | 'background' | null>(null);
  const savedSelection = useRef<{ from: number; to: number } | null>(null);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [, refresh] = useState(0);
  useLayoutEffect(() => {
    if (!editor) return;
    setNoteMarkerMenu(editor, !disabled && block ? block.id : null);
    return () => setNoteMarkerMenu(editor, null);
  }, [editor, block?.id, disabled]);
  useEffect(() => {
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const update = () =>
      setReducedMotion(
        media.matches || document.documentElement.classList.contains('reduce-motion'),
      );
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    media.addEventListener('change', update);
    return () => {
      observer.disconnect();
      media.removeEventListener('change', update);
    };
  }, []);
  const virtualSelection = useMemo(() => {
    if (!editor || !selection) return null;
    const origin = editor.view.dom.getBoundingClientRect();
    return {
      contextElement: editor.view.dom,
      getBoundingClientRect() {
        if (editor.isDestroyed) return DOMRect.fromRect(selection);
        const current = editor.view.dom.getBoundingClientRect();
        return DOMRect.fromRect({
          ...selection,
          x: selection.x + current.left - origin.left,
          y: selection.y + current.top - origin.top,
        });
      },
    };
  }, [editor, selection]);
  useEffect(() => {
    if (!editor) return;
    let frame = 0;
    let pointerSelecting = false;
    let keyboardSelecting = false;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (disabled || !editor.isEditable || editor.view.composing) {
          setSelection(null);
          setBlock(null);
          return;
        }
        if (pointerSelecting || keyboardSelecting) return;
        const { from, to, empty } = editor.state.selection;
        if (empty || !editor.isFocused) {
          if (!document.activeElement?.closest('.floating-menu')) setSelection(null);
          return;
        }
        savedSelection.current = { from, to };
        const rect = textSelectionRect(editor);
        // Formatting changes text metrics, but only a new range gets a new anchor.
        setSelection((previous) =>
          previous?.from === from && previous.to === to
            ? previous
            : { from, to, x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        );
        setBlock(null);
        refresh((n) => n + 1);
      });
    };
    const click = (event: MouseEvent) => {
      const marker = (event.target as HTMLElement).closest<HTMLElement>('[data-note-block]');
      if (!marker || disabled || !editor.isEditable) return;
      setSelection(null);
      setPalette(null);
      setBlock({ id: marker.dataset.noteBlock!, anchor: marker });
    };
    const beginPointer = (event: PointerEvent) => {
      if (event.button !== 0 || (event.target as HTMLElement).closest('[data-note-block]')) return;
      pointerSelecting = true;
      setSelection(null);
      setPalette(null);
    };
    const endPointer = () => {
      if (!pointerSelecting) return;
      pointerSelecting = false;
      update();
    };
    const beginKeyboard = (event: KeyboardEvent) => {
      if (
        (event.shiftKey &&
          /^(ArrowLeft|ArrowRight|ArrowUp|ArrowDown|Home|End|PageUp|PageDown)$/.test(event.key)) ||
        ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a')
      ) {
        keyboardSelecting = true;
        setSelection(null);
        setPalette(null);
      }
    };
    const endKeyboard = (event: KeyboardEvent) => {
      if (!keyboardSelecting || (event.shiftKey && event.key.toLowerCase() !== 'a')) return;
      keyboardSelecting = false;
      update();
    };
    const cancelGesture = () => {
      pointerSelecting = false;
      keyboardSelecting = false;
      setSelection(null);
      setPalette(null);
    };
    editor.on('selectionUpdate', update);
    editor.on('transaction', update);
    editor.on('focus', update);
    window.document.addEventListener('selectionchange', update);
    editor.view.dom.addEventListener('click', click);
    editor.view.dom.addEventListener('pointerdown', beginPointer, true);
    editor.view.dom.addEventListener('keydown', beginKeyboard, true);
    document.addEventListener('pointerup', endPointer, true);
    document.addEventListener('pointercancel', endPointer, true);
    document.addEventListener('keyup', endKeyboard, true);
    window.addEventListener('blur', cancelGesture);
    editor.view.dom.addEventListener('compositionend', update);
    if (disabled) {
      setSelection(null);
      setBlock(null);
    }
    return () => {
      cancelAnimationFrame(frame);
      editor.off('selectionUpdate', update);
      editor.off('transaction', update);
      editor.off('focus', update);
      window.document.removeEventListener('selectionchange', update);
      editor.view.dom.removeEventListener('click', click);
      editor.view.dom.removeEventListener('pointerdown', beginPointer, true);
      editor.view.dom.removeEventListener('keydown', beginKeyboard, true);
      document.removeEventListener('pointerup', endPointer, true);
      document.removeEventListener('pointercancel', endPointer, true);
      document.removeEventListener('keyup', endKeyboard, true);
      window.removeEventListener('blur', cancelGesture);
      editor.view.dom.removeEventListener('compositionend', update);
    };
  }, [editor, disabled]);
  if (!editor) return null;
  const restore = () => {
    if (disabled || !editor.isEditable) return false;
    if (savedSelection.current) editor.commands.setTextSelection(savedSelection.current);
    return true;
  };
  const inline = (action: () => void) => {
    if (restore()) action();
  };
  const locateBlock = () => {
    let result: { pos: number; type: string; attrs: Record<string, unknown> } | null = null;
    editor.state.doc.descendants((node, pos) => {
      if (node.attrs.blockId === block?.id)
        result = { pos, type: node.type.name, attrs: node.attrs };
    });
    return result as { pos: number; type: string; attrs: Record<string, unknown> } | null;
  };
  const blockAction = (action: () => void) => {
    if (disabled || !editor.isEditable) return;
    const target = locateBlock();
    if (!target) {
      setBlock(null);
      return;
    }
    editor.commands.setTextSelection(target.pos + 1);
    action();
  };
  const setBlockAttrs = (attrs: Record<string, unknown>) => {
    const target = locateBlock();
    if (!target || disabled || !editor.isEditable) return;
    editor.view.dispatch(
      editor.state.tr.setNodeMarkup(target.pos, undefined, { ...target.attrs, ...attrs }),
    );
  };
  const active = locateBlock();
  return (
    <>
      <FloatingMenu
        open={!!selection && !disabled}
        onOpenChange={(open) => {
          if (!open) {
            setSelection(null);
            setPalette(null);
          }
        }}
        anchor={virtualSelection}
        placement="top"
        preserveFocus
        lockPosition
        layout="toolbar"
        className="note-inline-menu"
        label="文字格式"
      >
        <div className="note-inline-tools">
          {(
            [
              ['加粗', Bold, 'bold', () => editor.chain().focus().toggleBold().run()],
              ['斜体', Italic, 'italic', () => editor.chain().focus().toggleItalic().run()],
              [
                '下划线',
                Underline,
                'underline',
                () => editor.chain().focus().toggleUnderline().run(),
              ],
              [
                '删除线',
                Strikethrough,
                'strike',
                () => editor.chain().focus().toggleStrike().run(),
              ],
              ['行内代码', Code, 'code', () => editor.chain().focus().toggleCode().run()],
              [
                '上标',
                Superscript,
                'superscript',
                () => editor.chain().focus().toggleSuperscript().run(),
              ],
              [
                '下标',
                Subscript,
                'subscript',
                () => editor.chain().focus().toggleSubscript().run(),
              ],
            ] as const
          ).map(([label, Icon, mark, action]) => (
            <FloatingMenuItem
              key={mark}
              aria-label={label}
              title={label}
              checked={editor.isActive(mark)}
              closeOnSelect={false}
              onSelect={() => inline(action)}
            >
              <Icon size={16} />
            </FloatingMenuItem>
          ))}
          <FloatingMenuSeparator />
          <FloatingMenuItem
            aria-label="链接"
            title="链接"
            closeOnSelect={false}
            onSelect={() => inline(onLink)}
          >
            <Link2 size={16} />
          </FloatingMenuItem>
          <FloatingMenuItem
            aria-label="文字颜色"
            title="文字颜色"
            closeOnSelect={false}
            onSelect={() => setPalette(palette === 'text' ? null : 'text')}
          >
            <Palette size={16} />
          </FloatingMenuItem>
          <FloatingMenuItem
            aria-label="文字背景色"
            title="文字背景色"
            closeOnSelect={false}
            onSelect={() => setPalette(palette === 'background' ? null : 'background')}
          >
            <Highlighter size={16} />
          </FloatingMenuItem>
          <FloatingMenuItem
            aria-label="清除格式"
            title="清除格式"
            closeOnSelect={false}
            onSelect={() => inline(() => editor.chain().focus().unsetAllMarks().run())}
          >
            <Eraser size={16} />
          </FloatingMenuItem>
        </div>
        <AnimatePresence initial={false}>
          {palette && (
            <motion.div
              key="inline-palette"
              className="note-inline-palette"
              initial={{ height: 0, opacity: 0, filter: 'blur(6px)' }}
              animate={{ height: 'auto', opacity: 1, filter: 'blur(0px)' }}
              exit={{ height: 0, opacity: 0, filter: 'blur(6px)' }}
              transition={
                reducedMotion ? { duration: 0 } : { type: 'spring', duration: 0.25, bounce: 0.2 }
              }
            >
              <ColorPalette
                background={palette === 'background'}
                value={
                  palette === 'background'
                    ? editor.getAttributes('highlight').color
                    : (editor.getAttributes('textStyle').color ??
                      editor.getAttributes('paragraph').textColor ??
                      editor.getAttributes('heading').textColor ??
                      '#202124')
                }
                onChange={(color) =>
                  inline(() => {
                    if (palette === 'background') {
                      if (color) editor.chain().focus().setHighlight({ color }).run();
                      else editor.chain().focus().unsetHighlight().run();
                    } else {
                      if (color) editor.chain().focus().setColor(color).run();
                      else editor.chain().focus().unsetColor().run();
                    }
                  })
                }
              />
            </motion.div>
          )}
        </AnimatePresence>
      </FloatingMenu>
      <FloatingMenu
        open={!!block && !disabled}
        onOpenChange={(open) => {
          if (!open) {
            setBlock(null);
            setPalette(null);
          }
        }}
        anchor={block?.anchor ?? null}
        placement="bottom-start"
        preserveFocus
        label="段落格式"
      >
        <div className="note-align">
          {(
            [
              ['左对齐', AlignLeft, 'left'],
              ['居中对齐', AlignCenter, 'center'],
              ['右对齐', AlignRight, 'right'],
              ['两端对齐', AlignJustify, 'justify'],
              ['分散对齐', AlignHorizontalDistributeCenter, 'distribute'],
            ] as const
          ).map(([label, Icon, alignment]) => (
            <FloatingMenuItem
              key={alignment}
              aria-label={label}
              title={label}
              checked={(active?.attrs.textAlign ?? 'left') === alignment}
              onSelect={() =>
                blockAction(() => {
                  editor.chain().focus().setTextAlign(alignment).run();
                })
              }
            >
              <Icon size={16} />
            </FloatingMenuItem>
          ))}
        </div>
        <FloatingMenuSeparator />
        <div className="note-heading-options" role="group" aria-label="段落类型">
          <FloatingMenuItem
            aria-label="正文"
            title="正文"
            checked={active?.type === 'paragraph'}
            onSelect={() =>
              blockAction(() => {
                editor.chain().focus().clearNodes().setParagraph().run();
              })
            }
          >
            <Pilcrow size={16} />
          </FloatingMenuItem>
          {([Heading1, Heading2, Heading3, Heading4] as const).map((Icon, index) => {
            const level = (index + 1) as 1 | 2 | 3 | 4;
            const label = `H${level} ${['一', '二', '三', '四'][index]}级标题`;
            return (
              <FloatingMenuItem
                key={level}
                aria-label={label}
                title={label}
                checked={active?.type === 'heading' && active.attrs.level === level}
                onSelect={() =>
                  blockAction(() => {
                    editor.chain().focus().setHeading({ level }).run();
                  })
                }
              >
                <Icon size={16} />
              </FloatingMenuItem>
            );
          })}
        </div>
        <FloatingMenuSeparator />
        {(
          [
            ['无序列表', List, () => editor.chain().focus().toggleBulletList().run()],
            ['有序列表', ListOrdered, () => editor.chain().focus().toggleOrderedList().run()],
            ['任务列表', ListChecks, () => editor.chain().focus().toggleTaskList().run()],
            ['引用', Quote, () => editor.chain().focus().toggleBlockquote().run()],
            ['代码块', CodeXml, () => editor.chain().focus().toggleCodeBlock().run()],
            ['分隔线', Minus, () => editor.chain().focus().setHorizontalRule().run()],
            ['插入图片', ImagePlus, onImage],
            [
              '插入表格',
              Table,
              () =>
                editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
            ],
          ] as const
        ).map(([label, Icon, action]) => (
          <FloatingMenuItem key={label} onSelect={() => blockAction(action)}>
            <Icon size={16} />
            {label}
          </FloatingMenuItem>
        ))}
        <FloatingMenuSeparator />
        <FloatingMenuItem onSelect={() => setBlockAttrs({ bookmarked: !active?.attrs.bookmarked })}>
          {active?.attrs.bookmarked ? <BookmarkMinus size={16} /> : <Bookmark size={16} />}
          {active?.attrs.bookmarked ? '取消书签' : '添加书签'}
        </FloatingMenuItem>
        <FloatingMenuItem
          closeOnSelect={false}
          onSelect={() => setPalette(palette === 'text' ? null : 'text')}
        >
          <Palette size={16} />
          段落文字颜色
        </FloatingMenuItem>
        <FloatingMenuItem
          closeOnSelect={false}
          onSelect={() => setPalette(palette === 'background' ? null : 'background')}
        >
          <Highlighter size={16} />
          段落背景颜色
        </FloatingMenuItem>
        {palette && (
          <ColorPalette
            background={palette === 'background'}
            value={String(
              active?.attrs[palette === 'background' ? 'backgroundColor' : 'textColor'] ??
                (palette === 'text' ? '#202124' : ''),
            )}
            onChange={(color) =>
              setBlockAttrs({ [palette === 'text' ? 'textColor' : 'backgroundColor']: color })
            }
          />
        )}
      </FloatingMenu>
    </>
  );
}
