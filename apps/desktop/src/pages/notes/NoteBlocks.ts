import { Extension, type Editor } from '@tiptap/react';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import { Fragment, Slice, type Node } from '@tiptap/pm/model';
import {
  createElement as createIcon,
  Pilcrow,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Heading5,
  Heading6,
  List,
  ListOrdered,
  ListTodo,
  Quote,
  CodeXml,
  Image,
  Table,
  Minus,
  type IconNode,
} from 'lucide';

const markerIcons: Record<string, [string, IconNode]> = {
  '¶': ['pilcrow', Pilcrow],
  H1: ['heading-1', Heading1],
  H2: ['heading-2', Heading2],
  H3: ['heading-3', Heading3],
  H4: ['heading-4', Heading4],
  H5: ['heading-5', Heading5],
  H6: ['heading-6', Heading6],
  '•': ['list', List],
  任务: ['list-todo', ListTodo],
  引用: ['quote', Quote],
  '</>': ['code-xml', CodeXml],
  图片: ['image', Image],
  表格: ['table', Table],
  '—': ['minus', Minus],
};
const markerMenus = new WeakMap<Editor, (id: string | null) => void>();

/** Menu visibility is editor chrome, so it never creates document transactions. */
export function setNoteMarkerMenu(editor: Editor, id: string | null) {
  markerMenus.get(editor)?.(id);
}

export const noteNodeTypes = [
  'paragraph',
  'heading',
  'bulletList',
  'orderedList',
  'listItem',
  'taskList',
  'taskItem',
  'blockquote',
  'codeBlock',
  'horizontalRule',
  'image',
  'table',
  'tableRow',
  'tableCell',
  'tableHeader',
];
function marker(node: Node, parent: Node | null) {
  if (node.type.name === 'paragraph') {
    if (parent?.type.name === 'listItem') return '•';
    if (parent?.type.name === 'taskItem') return '任务';
    if (parent?.type.name === 'blockquote') return '引用';
    return '¶';
  }
  return (
    {
      heading: `H${node.attrs.level}`,
      codeBlock: '</>',
      image: '图片',
      table: '表格',
      horizontalRule: '—',
    } as Record<string, string>
  )[node.type.name];
}
const markerBlockSelector =
  ':is(p, h1, h2, h3, h4, h5, h6, pre, hr, figure)[data-block-id], .tableWrapper';

function markerDetails(view: EditorView, block: HTMLElement) {
  const doc = view.state.doc;
  const position = doc.resolve(view.posAtDOM(block, 0, -1));
  const matches = (node: Node | null) =>
    node &&
    (block.dataset.blockId
      ? node.attrs.blockId === block.dataset.blockId
      : node.type.name === 'table');

  let before = position.pos;
  if (!matches(position.nodeAfter)) {
    let depth = position.depth;
    while (depth && !matches(position.node(depth))) depth--;
    if (!depth) return null;
    before = position.before(depth);
  }

  const node = doc.nodeAt(before);
  if (!node?.attrs.blockId) return null;
  const resolved = doc.resolve(before);
  let label = marker(node, resolved.parent);
  if (node.type.name === 'paragraph' && resolved.parent.type.name === 'listItem') {
    const listDepth = Math.max(0, resolved.depth - 1);
    const list = resolved.node(listDepth);
    if (list.type.name === 'orderedList')
      label = `${resolved.index(listDepth) + Number(list.attrs.start || 1)}.`;
  }
  return label ? { id: String(node.attrs.blockId), label } : null;
}

export const NoteBlocks = Extension.create({
  name: 'noteBlocks',
  addGlobalAttributes() {
    return [
      {
        types: noteNodeTypes,
        attributes: {
          blockId: {
            default: null,
            parseHTML: (element) => element.getAttribute('data-block-id'),
            renderHTML: (attrs) => (attrs.blockId ? { 'data-block-id': attrs.blockId } : {}),
          },
          revision: { default: 1, rendered: false },
          bookmarked: { default: false, rendered: false, keepOnSplit: false },
          textColor: {
            default: null,
            parseHTML: (element) => element.style.color || null,
            renderHTML: (attrs) => (attrs.textColor ? { style: `color: ${attrs.textColor}` } : {}),
          },
          backgroundColor: {
            default: null,
            parseHTML: (element) => element.style.backgroundColor || null,
            renderHTML: (attrs) =>
              attrs.backgroundColor ? { style: `background-color: ${attrs.backgroundColor}` } : {},
          },
        },
      },
    ];
  },
  addProseMirrorPlugins() {
    const editor = this.editor;
    return [
      new Plugin({
        key: new PluginKey('noteBlockMarkers'),
        view(view) {
          const owner = view.dom.ownerDocument;
          let target: HTMLElement | null = null;
          let button: HTMLButtonElement | null = null;
          let pinned: string | null = null;
          let pointer: { x: number; y: number } | null = null;
          // Keep a single marker outside the editable DOM for the active paragraph.
          const getButton = () => {
            if (button) return button;
            button = owner.createElement('button');
            button.type = 'button';
            button.className = 'note-block-marker is-hovered';
            button.setAttribute('aria-haspopup', 'menu');
            button.addEventListener('mousedown', (event) => event.preventDefault());
            return button;
          };
          const alignMarker = () => {
            const active = button;
            const container = active?.offsetParent;
            if (!active || !target || !(container instanceof HTMLElement)) return;
            const containerRect = container.getBoundingClientRect();
            const bounds = target.getBoundingClientRect();
            let center = bounds.top + active.offsetHeight / 2;
            if (target.tagName === 'HR') center = bounds.top + bounds.height / 2;
            else if (target.matches('p, h1, h2, h3, h4, h5, h6, pre')) {
              const walker = owner.createTreeWalker(target, NodeFilter.SHOW_TEXT, {
                acceptNode: (node) =>
                  node.textContent?.length ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT,
              });
              const text = walker.nextNode();
              if (text) {
                const range = owner.createRange();
                range.setStart(text, 0);
                range.setEnd(text, 1);
                const line = range.getBoundingClientRect();
                center = line.top + line.height / 2;
              } else {
                const style = getComputedStyle(target);
                center =
                  bounds.top +
                  parseFloat(style.paddingTop) +
                  parseFloat(style.borderTopWidth) +
                  parseFloat(style.lineHeight) / 2;
              }
            }
            active.style.top = `${
              center -
              containerRect.top -
              container.clientTop +
              container.scrollTop -
              active.offsetHeight / 2
            }px`;
          };
          const clear = () => {
            button?.remove();
            target = null;
          };
          const show = (block: HTMLElement, refresh = false) => {
            if (target === block && button?.isConnected && !refresh) return;
            const container = view.dom.closest('.notes-editor-content');
            const details = markerDetails(view, block);
            if (!container || !details || (pinned && details.id !== pinned)) return clear();
            const active = getButton();
            const name = `段落格式：${details.label}`;
            if (active.title !== name) {
              const [iconName, icon] = markerIcons[details.label] ?? ['list-ordered', ListOrdered];
              active.replaceChildren(
                createIcon(icon, {
                  width: 18,
                  height: 18,
                  class: `lucide lucide-${iconName}`,
                  'aria-hidden': 'true',
                }),
              );
              active.setAttribute('aria-label', name);
              active.title = name;
            }
            active.dataset.noteBlock = details.id;
            active.setAttribute('aria-expanded', String(!!pinned));
            target = block;
            if (!active.isConnected) container.append(active);
            alignMarker();
          };
          const hoverAt = (element: Element | null) => {
            if (!editor.isEditable) return clear();
            if (element && button?.contains(element)) return;
            if (!element || !view.dom.contains(element)) return clear();
            const block = element.closest<HTMLElement>(markerBlockSelector);
            if (block && view.dom.contains(block)) {
              show(block);
              return;
            }
            // Keep the transparent gutter between a block and its marker usable,
            // including code/atom markers placed outside their scrolling node.
            if (target && button && pointer) {
              const rect = target.getBoundingClientRect();
              if (
                pointer.x >= button.getBoundingClientRect().left &&
                pointer.x <= rect.right &&
                pointer.y >= rect.top &&
                pointer.y <= rect.bottom
              )
                return;
            }
            clear();
          };
          const hover = (event: PointerEvent) => {
            pointer = { x: event.clientX, y: event.clientY };
            if (!editor.isEditable) return clear();
            if (!pinned) hoverAt(event.target instanceof Element ? event.target : null);
          };
          const leaveDocument = () => {
            pointer = null;
            if (!pinned) clear();
          };
          const setMenu = (id: string | null) => {
            pinned = editor.isEditable ? id : null;
            if (pinned) {
              if (target && view.dom.contains(target) && button?.dataset.noteBlock === pinned) {
                button.setAttribute('aria-expanded', 'true');
                return;
              }
              let position: number | undefined;
              view.state.doc.descendants((node, pos) => {
                if (position === undefined && node.attrs.blockId === pinned) position = pos;
                return position === undefined;
              });
              const dom = position === undefined ? null : view.nodeDOM(position);
              const block =
                dom instanceof HTMLElement
                  ? dom.matches(markerBlockSelector)
                    ? dom
                    : dom.querySelector<HTMLElement>(markerBlockSelector)
                  : null;
              if (block instanceof HTMLElement) show(block, true);
              else clear();
              return;
            }
            button?.setAttribute('aria-expanded', 'false');
            // The exit surface is still mounted for 150ms. Look through that
            // closed, inert menu to the paragraph currently under the pointer.
            const element = pointer
              ? owner
                  .elementsFromPoint(pointer.x, pointer.y)
                  .find((item) => !item.closest('.floating-menu[data-state="closed"]'))
              : null;
            hoverAt(element ?? null);
          };
          markerMenus.set(editor, setMenu);
          const resize = new ResizeObserver(alignMarker);
          resize.observe(view.dom);
          owner.addEventListener('pointermove', hover, true);
          view.dom.addEventListener('pointerover', hover);
          owner.addEventListener('pointerleave', leaveDocument);
          return {
            update(_, previous) {
              if (!editor.isEditable) {
                pinned = null;
                clear();
              } else if (target && !view.dom.contains(target)) {
                if (pinned) setMenu(pinned);
                else clear();
              } else if (target && previous.doc !== view.state.doc) show(target, true);
            },
            destroy() {
              markerMenus.delete(editor);
              resize.disconnect();
              clear();
              owner.removeEventListener('pointermove', hover, true);
              view.dom.removeEventListener('pointerover', hover);
              owner.removeEventListener('pointerleave', leaveDocument);
            },
          };
        },
        props: {
          transformPasted(slice) {
            function reset(fragment: Fragment): Fragment {
              const nodes: Node[] = [];
              fragment.forEach((node) =>
                nodes.push(
                  node.isText
                    ? node
                    : node.type.create(
                        { ...node.attrs, blockId: null, revision: 1, bookmarked: false },
                        reset(node.content),
                        node.marks,
                      ),
                ),
              );
              return Fragment.fromArray(nodes);
            }
            return new Slice(reset(slice.content), slice.openStart, slice.openEnd);
          },
          handleDOMEvents: {
            copy(_view, event) {
              return event.defaultPrevented;
            },
          },
        },
      }),
    ];
  },
});
