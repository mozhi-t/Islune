import { Button, Input } from '@islune/ui';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { Editor } from '@tiptap/react';
import { motion } from 'motion/react';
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
      {(background ? backgrounds : colors).map((color, index) => (
        <Button
          preventFocusOnPress
          variant="ghost"
          type="button"
          key={index}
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
        <Input
          aria-label="自定义颜色"
          type="color"
          value={value && /^#[0-9a-f]{6}$/i.test(value) ? value : '#202124'}
          onChange={(event) => onChange(event.target.value)}
        />
      </label>
      <Button
        preventFocusOnPress
        variant="ghost"
        type="button"
        className="note-color-reset"
        onPointerDown={(e) => e.preventDefault()}
        onClick={() => onChange(null)}
      >
        默认
      </Button>
    </div>
  );
}

function ColorDisclosure({
  open,
  reducedMotion,
  children,
}: {
  open: boolean;
  reducedMotion: boolean;
  children: ReactNode;
}) {
  const [present, setPresent] = useState(open);
  if (open && !present) setPresent(true);
  return (
    <motion.div
      className="note-inline-palette"
      hidden={!present}
      inert={!open}
      aria-hidden={!open}
      initial={false}
      animate={{ opacity: open ? 1 : 0, transform: open ? 'translateY(0px)' : 'translateY(-4px)' }}
      transition={{ duration: reducedMotion ? 0 : 0.16, ease: [0.23, 1, 0.32, 1] }}
      onAnimationComplete={() => {
        if (!open) setPresent(false);
      }}
    >
      {children}
    </motion.div>
  );
}

/** Fixed rounded caps move independently from the stretching, square middle. */
function NoteMenuBackdrop({
  reducedMotion,
  expanded,
}: {
  reducedMotion: boolean;
  expanded: boolean;
}) {
  const surface = useRef<HTMLDivElement>(null);
  const middle = useRef<HTMLDivElement>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const animations = useRef<Animation[]>([]);
  const targetHeight = useRef(0);
  const isExpanded = useRef(expanded);
  isExpanded.current = expanded;
  const draw = useCallback(
    (height: number) => {
      if (!middle.current || !bottom.current || Math.abs(targetHeight.current - height) < 0.1)
        return;
      const previous = targetHeight.current
        ? new DOMMatrixReadOnly(getComputedStyle(bottom.current).transform).m42 + 14
        : height;
      animations.current.forEach((animation) => animation.cancel());
      animations.current = [];
      const bodyHeight = Math.max(1, height - 26);
      middle.current.style.height = `${bodyHeight}px`;
      middle.current.style.transform = 'scaleY(1)';
      bottom.current.style.transform = `translateY(${height - 14}px)`;
      if (!reducedMotion && targetHeight.current && Math.abs(previous - height) > 0.1) {
        const options: KeyframeAnimationOptions = {
          duration: 180,
          easing: 'cubic-bezier(0.23, 1, 0.32, 1)',
          fill: 'both',
        };
        animations.current = [
          middle.current.animate(
            [
              { transform: `scaleY(${Math.max(1, previous - 26) / bodyHeight})` },
              { transform: 'scaleY(1)' },
            ],
            options,
          ),
          bottom.current.animate(
            [
              { transform: `translateY(${previous - 14}px)` },
              { transform: `translateY(${height - 14}px)` },
            ],
            options,
          ),
        ];
      }
      targetHeight.current = height;
    },
    [reducedMotion],
  );
  useLayoutEffect(() => {
    const element = surface.current;
    const menu = element?.parentElement;
    if (!element || !menu) return;
    const observer = new ResizeObserver(([entry]) => {
      const nextHeight = entry.borderBoxSize[0]?.blockSize ?? menu.offsetHeight;
      const tools = menu.querySelector<HTMLElement>('.note-inline-tools');
      const style = getComputedStyle(menu);
      draw(
        isExpanded.current || !tools
          ? nextHeight
          : tools.offsetHeight +
              parseFloat(style.paddingTop) +
              parseFloat(style.paddingBottom) +
              parseFloat(style.borderTopWidth) +
              parseFloat(style.borderBottomWidth),
      );
    });
    observer.observe(menu);
    return () => {
      observer.disconnect();
      animations.current.forEach((animation) => animation.cancel());
    };
  }, [draw]);
  useLayoutEffect(() => {
    const element = surface.current;
    const menu = element?.parentElement;
    const tools = menu?.querySelector<HTMLElement>('.note-inline-tools');
    if (!element || !menu || !tools) return;
    const height = menu.offsetHeight;
    const style = getComputedStyle(menu);
    const collapsed =
      tools.offsetHeight +
      parseFloat(style.paddingTop) +
      parseFloat(style.paddingBottom) +
      parseFloat(style.borderTopWidth) +
      parseFloat(style.borderBottomWidth);
    draw(expanded ? height : collapsed);
  }, [expanded, draw]);
  return (
    <div ref={surface} className="note-menu-backdrop" aria-hidden="true">
      <div className="note-menu-cap note-menu-cap-top" />
      <div ref={middle} className="note-menu-middle" />
      <div ref={bottom} className="note-menu-cap note-menu-cap-bottom" />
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
  const blockRef = useRef(block);
  blockRef.current = block;
  const [palette, setPalette] = useState<'text' | 'background' | null>(null);
  const paletteKind = useRef<'text' | 'background'>('text');
  if (palette) paletteKind.current = palette;
  const savedSelection = useRef<{ from: number; to: number } | null>(null);
  const dismissedSelection = useRef<{ from: number; to: number } | null>(null);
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
    const content =
      editor.view.dom.closest<HTMLElement>('.notes-editor-content') ?? editor.view.dom;
    let frame = 0;
    let pointerSelecting = false;
    let pointerStart: { x: number; y: number } | null = null;
    let keyboardSelecting = false;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (disabled || !editor.isEditable || editor.view.composing) {
          setSelection(null);
          setBlock(null);
          return;
        }
        const currentBlock = blockRef.current;
        if (currentBlock) {
          const anchor = content.querySelector<HTMLElement>(
            `[data-note-block="${CSS.escape(currentBlock.id)}"]`,
          );
          if (!anchor) setBlock(null);
          else if (anchor !== currentBlock.anchor) setBlock({ id: currentBlock.id, anchor });
          refresh((n) => n + 1);
        }
        if (pointerSelecting || keyboardSelecting) return;
        const { from, to, empty } = editor.state.selection;
        const native = editor.view.dom.ownerDocument.getSelection();
        const hasNativeRange =
          native &&
          !native.isCollapsed &&
          editor.view.dom.contains(native.anchorNode) &&
          editor.view.dom.contains(native.focusNode);
        // ProseMirror can still report the old range while a native click collapses it.
        if (empty || !hasNativeRange || !editor.isFocused) {
          if (!document.activeElement?.closest('.floating-menu')) setSelection(null);
          return;
        }
        if (dismissedSelection.current?.from === from && dismissedSelection.current.to === to)
          return;
        dismissedSelection.current = null;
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
      if (disabled || !editor.isEditable) return;
      if (!marker) {
        // Double/triple click deliberately selects a word/paragraph, even when
        // it exactly matches the range dismissed by the previous single click.
        if (event.detail > 1) {
          dismissedSelection.current = null;
          update();
        }
        return;
      }
      setSelection(null);
      setPalette(null);
      setBlock({ id: marker.dataset.noteBlock!, anchor: marker });
    };
    const beginPointer = (event: PointerEvent) => {
      if (event.button !== 0 || (event.target as HTMLElement).closest('[data-note-block]')) return;
      pointerSelecting = true;
      pointerStart = { x: event.clientX, y: event.clientY };
      dismissedSelection.current = savedSelection.current;
      setSelection(null);
      setPalette(null);
    };
    const endPointer = (event: PointerEvent) => {
      if (!pointerSelecting) return;
      pointerSelecting = false;
      if (
        pointerStart &&
        Math.hypot(event.clientX - pointerStart.x, event.clientY - pointerStart.y) > 3
      )
        dismissedSelection.current = null;
      pointerStart = null;
      update();
    };
    const beginKeyboard = (event: KeyboardEvent) => {
      if (
        (event.shiftKey &&
          /^(ArrowLeft|ArrowRight|ArrowUp|ArrowDown|Home|End|PageUp|PageDown)$/.test(event.key)) ||
        ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a')
      ) {
        keyboardSelecting = true;
        dismissedSelection.current = null;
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
    editor.on('blur', update);
    window.document.addEventListener('selectionchange', update);
    content.addEventListener('click', click);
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
    } else update();
    return () => {
      cancelAnimationFrame(frame);
      editor.off('selectionUpdate', update);
      editor.off('transaction', update);
      editor.off('focus', update);
      editor.off('blur', update);
      window.document.removeEventListener('selectionchange', update);
      content.removeEventListener('click', click);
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
    type Target = {
      pos: number;
      type: string;
      attrs: Record<string, unknown>;
      list: string | null;
      quoted: boolean;
    };
    let result: Target | null = null;
    editor.state.doc.descendants((node, pos) => {
      if (node.attrs.blockId !== block?.id) return;
      const path = editor.state.doc.resolve(pos);
      const ancestors = Array.from(
        { length: path.depth },
        (_, index) => path.node(path.depth - index).type.name,
      );
      result = {
        pos,
        type: node.type.name,
        attrs: node.attrs,
        list:
          ancestors.find((type) => ['bulletList', 'orderedList', 'taskList'].includes(type)) ??
          null,
        quoted: ancestors.includes('blockquote'),
      };
    });
    return result as Target | null;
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
  const formatStates: Record<string, boolean> = {
    无序列表: active?.list === 'bulletList',
    有序列表: active?.list === 'orderedList',
    任务列表: active?.list === 'taskList',
    引用: active?.quoted ?? false,
    代码块: active?.type === 'codeBlock',
    分隔线: active?.type === 'horizontalRule',
    插入图片: active?.type === 'image',
    插入表格: active?.type === 'table',
  };
  return (
    <>
      <FloatingMenu
        open={!!selection && !disabled}
        onOpenChange={(open) => {
          if (!open) {
            if (selection) dismissedSelection.current = { from: selection.from, to: selection.to };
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
        backdrop={<NoteMenuBackdrop reducedMotion={reducedMotion} expanded={!!palette} />}
        label="文字格式"
      >
        <div className="note-inline-tools">
          {(
            [
              [
                '加粗',
                Bold,
                'bold',
                () => editor.chain().focus(undefined, { scrollIntoView: false }).toggleBold().run(),
              ],
              [
                '斜体',
                Italic,
                'italic',
                () =>
                  editor.chain().focus(undefined, { scrollIntoView: false }).toggleItalic().run(),
              ],
              [
                '下划线',
                Underline,
                'underline',
                () =>
                  editor
                    .chain()
                    .focus(undefined, { scrollIntoView: false })
                    .toggleUnderline()
                    .run(),
              ],
              [
                '删除线',
                Strikethrough,
                'strike',
                () =>
                  editor.chain().focus(undefined, { scrollIntoView: false }).toggleStrike().run(),
              ],
              [
                '行内代码',
                Code,
                'code',
                () => editor.chain().focus(undefined, { scrollIntoView: false }).toggleCode().run(),
              ],
              [
                '上标',
                Superscript,
                'superscript',
                () =>
                  editor
                    .chain()
                    .focus(undefined, { scrollIntoView: false })
                    .toggleSuperscript()
                    .run(),
              ],
              [
                '下标',
                Subscript,
                'subscript',
                () =>
                  editor
                    .chain()
                    .focus(undefined, { scrollIntoView: false })
                    .toggleSubscript()
                    .run(),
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
            onSelect={() =>
              inline(() =>
                editor.chain().focus(undefined, { scrollIntoView: false }).unsetAllMarks().run(),
              )
            }
          >
            <Eraser size={16} />
          </FloatingMenuItem>
        </div>
        <ColorDisclosure open={!!palette} reducedMotion={reducedMotion}>
          <ColorPalette
            background={paletteKind.current === 'background'}
            value={
              paletteKind.current === 'background'
                ? editor.getAttributes('highlight').color
                : (editor.getAttributes('textStyle').color ??
                  editor.getAttributes('paragraph').textColor ??
                  editor.getAttributes('heading').textColor ??
                  '#202124')
            }
            onChange={(color) =>
              inline(() => {
                if (palette === 'background') {
                  if (color)
                    editor
                      .chain()
                      .focus(undefined, { scrollIntoView: false })
                      .setHighlight({ color })
                      .run();
                  else
                    editor
                      .chain()
                      .focus(undefined, { scrollIntoView: false })
                      .unsetHighlight()
                      .run();
                } else {
                  if (color)
                    editor
                      .chain()
                      .focus(undefined, { scrollIntoView: false })
                      .setColor(color)
                      .run();
                  else
                    editor.chain().focus(undefined, { scrollIntoView: false }).unsetColor().run();
                }
              })
            }
          />
        </ColorDisclosure>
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
                  editor
                    .chain()
                    .focus(undefined, { scrollIntoView: false })
                    .setTextAlign(alignment)
                    .run();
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
            checked={active?.type === 'paragraph' && !active.list && !active.quoted}
            onSelect={() =>
              blockAction(() => {
                editor
                  .chain()
                  .focus(undefined, { scrollIntoView: false })
                  .clearNodes()
                  .setParagraph()
                  .run();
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
                    editor
                      .chain()
                      .focus(undefined, { scrollIntoView: false })
                      .setHeading({ level })
                      .run();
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
            [
              '无序列表',
              List,
              () =>
                editor.chain().focus(undefined, { scrollIntoView: false }).toggleBulletList().run(),
            ],
            [
              '有序列表',
              ListOrdered,
              () =>
                editor
                  .chain()
                  .focus(undefined, { scrollIntoView: false })
                  .toggleOrderedList()
                  .run(),
            ],
            [
              '任务列表',
              ListChecks,
              () =>
                editor.chain().focus(undefined, { scrollIntoView: false }).toggleTaskList().run(),
            ],
            [
              '引用',
              Quote,
              () =>
                editor.chain().focus(undefined, { scrollIntoView: false }).toggleBlockquote().run(),
            ],
            [
              '代码块',
              CodeXml,
              () =>
                editor.chain().focus(undefined, { scrollIntoView: false }).toggleCodeBlock().run(),
            ],
            [
              '分隔线',
              Minus,
              () =>
                editor
                  .chain()
                  .focus(undefined, { scrollIntoView: false })
                  .setHorizontalRule()
                  .run(),
            ],
            ['插入图片', ImagePlus, onImage],
            [
              '插入表格',
              Table,
              () =>
                editor
                  .chain()
                  .focus(undefined, { scrollIntoView: false })
                  .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
                  .run(),
            ],
          ] as const
        ).map(([label, Icon, action]) => (
          <FloatingMenuItem
            key={label}
            checked={formatStates[label]}
            onSelect={() => blockAction(action)}
          >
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
