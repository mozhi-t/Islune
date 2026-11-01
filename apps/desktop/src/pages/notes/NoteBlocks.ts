import { Extension, type Editor } from '@tiptap/react';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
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
          let active: HTMLButtonElement | null = null;
          let pinned: string | null = null;
          let pointer: { x: number; y: number } | null = null;
          const alignMarker = () => {
            const container = active?.offsetParent;
            if (!active || !(container instanceof HTMLElement)) return;
            const containerRect = container.getBoundingClientRect();
            // Keep editor controls in one gutter, independent of list depth,
            // quote padding, task labels or table cells around the paragraph.
            const contentLeft =
              view.dom.getBoundingClientRect().left +
              view.dom.clientLeft +
              parseFloat(getComputedStyle(view.dom).paddingLeft);
            active.style.left = `${
              contentLeft -
              containerRect.left -
              container.clientLeft +
              container.scrollLeft -
              active.offsetWidth -
              9
            }px`;
            active.style.right = 'auto';
            if (target) {
              const bounds = target.getBoundingClientRect();
              let center = bounds.top + active.offsetHeight / 2;
              if (target.tagName === 'HR') center = bounds.top + bounds.height / 2;
              else if (target.matches('p, h1, h2, h3, h4, h5, h6, pre')) {
                const walker = owner.createTreeWalker(target, NodeFilter.SHOW_TEXT, {
                  acceptNode: (node) =>
                    node.textContent?.length && !node.parentElement?.closest('.note-block-marker')
                      ? NodeFilter.FILTER_ACCEPT
                      : NodeFilter.FILTER_REJECT,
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
            }
          };
          const clear = () => {
            active?.classList.remove('is-hovered');
            active?.setAttribute('aria-expanded', 'false');
            active = null;
            target = null;
          };
          const show = (block: HTMLElement) => {
            if (target === block && active?.isConnected) return;
            clear();
            const marker = view.dom.querySelector<HTMLButtonElement>(
              `[data-note-block="${CSS.escape(block.dataset.noteMarkerId!)}"]`,
            );
            if (marker) {
              target = block;
              active = marker;
              alignMarker();
              marker.classList.add('is-hovered');
              marker.setAttribute('aria-expanded', String(!!pinned));
            }
          };
          const hoverAt = (element: Element | null) => {
            if (!editor.isEditable) return clear();
            if (!element || !view.dom.contains(element)) return clear();
            const button = element?.closest<HTMLButtonElement>('.note-block-marker');
            if (button && view.dom.contains(button)) return;
            const block = element?.closest<HTMLElement>('.note-block[data-note-marker-id]');
            if (block && view.dom.contains(block)) {
              show(block);
              return;
            }
            // Keep the transparent gutter between a block and its marker usable,
            // including code/atom markers placed outside their scrolling node.
            if (target && active && pointer) {
              const rect = target.getBoundingClientRect();
              if (
                pointer.x >= active.getBoundingClientRect().left &&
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
          const leaveEditor = () => {
            if (!pinned) clear();
          };
          const leaveDocument = () => {
            pointer = null;
            leaveEditor();
          };
          const setMenu = (id: string | null) => {
            pinned = editor.isEditable ? id : null;
            if (pinned) {
              const block = view.dom.querySelector<HTMLElement>(
                `.note-block[data-note-marker-id="${CSS.escape(pinned)}"]`,
              );
              if (block) {
                show(block);
                active?.setAttribute('aria-expanded', 'true');
              } else clear();
              return;
            }
            active?.setAttribute('aria-expanded', 'false');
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
          view.dom.addEventListener('pointerleave', leaveEditor);
          owner.addEventListener('pointerleave', leaveDocument);
          return {
            update() {
              if (!editor.isEditable) {
                pinned = null;
                clear();
              } else if (active && !active.isConnected) {
                if (pinned) setMenu(pinned);
                else clear();
              } else alignMarker();
            },
            destroy() {
              markerMenus.delete(editor);
              resize.disconnect();
              clear();
              owner.removeEventListener('pointermove', hover, true);
              view.dom.removeEventListener('pointerover', hover);
              view.dom.removeEventListener('pointerleave', leaveEditor);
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
          decorations(state) {
            if (!editor.isEditable) return DecorationSet.empty;
            const decorations: Decoration[] = [];
            state.doc.descendants((node, pos, parent) => {
              let label = marker(node, parent);
              if (node.type.name === 'paragraph' && parent?.type.name === 'listItem') {
                const position = state.doc.resolve(pos);
                const list = position.node(Math.max(0, position.depth - 1));
                if (list.type.name === 'orderedList')
                  label = `${position.index(Math.max(0, position.depth - 1)) + Number(list.attrs.start || 1)}.`;
              }
              if (!label || !node.attrs.blockId) return;
              decorations.push(
                Decoration.node(pos, pos + node.nodeSize, {
                  class: 'note-block',
                  'data-note-marker-id': String(node.attrs.blockId),
                }),
              );
              // A decoration is editor chrome: serializers and the stored document
              // never contain the marker. Mutation observers keep IME untouched.
              decorations.push(
                Decoration.widget(
                  node.isTextblock && node.type.name !== 'codeBlock' ? pos + 1 : pos,
                  () => {
                    const button = document.createElement('button');
                    button.type = 'button';
                    button.className = 'note-block-marker';
                    button.contentEditable = 'false';
                    button.disabled = !editor.isEditable;
                    button.dataset.noteBlock = String(node.attrs.blockId);
                    button.setAttribute('aria-haspopup', 'menu');
                    button.setAttribute('aria-expanded', 'false');
                    const [name, icon] = markerIcons[label] ?? ['list-ordered', ListOrdered];
                    button.append(
                      createIcon(icon, {
                        width: 18,
                        height: 18,
                        class: `lucide lucide-${name}`,
                        'aria-hidden': 'true',
                      }),
                    );
                    button.setAttribute('aria-label', `段落格式：${label}`);
                    button.title = `段落格式：${label}`;
                    button.addEventListener('mousedown', (event) => event.preventDefault());
                    if (node.isTextblock && node.type.name !== 'codeBlock') return button;
                    const wrapper = document.createElement('span');
                    wrapper.className = `note-atom-marker ${node.type.name === 'codeBlock' ? 'note-code-marker' : ''}`;
                    wrapper.contentEditable = 'false';
                    wrapper.append(button);
                    return wrapper;
                  },
                  {
                    side: -1,
                    key: `${node.attrs.blockId}:${label}:${editor.isEditable}`,
                    ignoreSelection: true,
                    stopEvent: () => true,
                  },
                ),
              );
            });
            return DecorationSet.create(state.doc, decorations);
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
