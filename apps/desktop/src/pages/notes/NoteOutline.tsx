import { Button } from '@islune/ui';
import { virtualRange } from '@islune/ui/virtual-range';
import { ChevronDown, ChevronRight } from 'lucide-react';
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import {
  noteOutline,
  outlineReadingIndex,
  outlineRowHeight,
  visibleOutlineEntries,
  type NoteOutlineEntry,
} from './note-outline';
import type { NoteDocument } from './note-format';

const OutlineRow = memo(function OutlineRow({
  entry,
  index,
  parent,
  open,
  active,
  onActivate,
  onToggle,
}: {
  entry: NoteOutlineEntry;
  index: number;
  parent: boolean;
  open: boolean;
  active: boolean;
  onActivate: (id: string) => void;
  onToggle: (id: string) => void;
}) {
  return (
    <div
      className="notes-outline-entry"
      data-outline-entry={entry.id}
      style={
        {
          '--outline-depth': entry.ancestors.length,
          top: index * outlineRowHeight + 1,
        } as CSSProperties
      }
    >
      <Button
        variant="ghost"
        type="button"
        className="notes-outline-row"
        data-outline-id={entry.id}
        aria-current={active ? 'location' : undefined}
        aria-expanded={parent ? open : undefined}
        title={entry.title}
        onClick={() => onActivate(entry.id)}
      >
        <span className="notes-outline-text">{entry.title}</span>
      </Button>
      {entry.ancestors.map((ancestor, level) => (
        <span
          key={ancestor}
          className="notes-outline-guide"
          aria-hidden="true"
          style={{ left: 8 + level * 18 }}
        />
      ))}
      {parent && (
        <Button
          variant="ghost"
          type="button"
          className="notes-outline-toggle"
          data-outline-toggle={entry.id}
          aria-label={`${open ? '收起' : '展开'}：${entry.title}`}
          aria-expanded={open}
          tabIndex={-1}
          preventFocusOnPress
          onClick={() => onToggle(entry.id)}
        >
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </Button>
      )}
    </div>
  );
});

export const NoteOutline = memo(function NoteOutline({
  document,
  documentId,
  enabled = true,
  onJump,
}: {
  document: NoteDocument | null;
  documentId?: string;
  enabled?: boolean;
  onJump?: () => void;
}) {
  const entries = useMemo(() => noteOutline(document), [document]);
  const indices = useMemo(
    () => new Map(entries.map((entry, index) => [entry.id, index])),
    [entries],
  );
  const parents = useMemo(
    () =>
      new Set(
        entries
          .filter((entry, index) => entries[index + 1]?.ancestors.includes(entry.id))
          .map((entry) => entry.id),
      ),
    [entries],
  );
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const tree = useMemo(() => visibleOutlineEntries(entries, collapsed), [entries, collapsed]);
  const treeIndices = useMemo(() => new Map(tree.map((entry, index) => [entry.id, index])), [tree]);
  const host = useRef<HTMLElement>(null);
  const headings = useRef(new Map<string, HTMLElement>());
  const requested = useRef<string | null>(null);
  const pendingFocus = useRef<string | null>(null);
  const readingEnabled = useRef(enabled);
  const refreshReading = useRef<(() => void) | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const [range, setRange] = useState({ start: 0, end: 30 });
  const virtual = tree.length > 100;
  useLayoutEffect(() => {
    readingEnabled.current = enabled;
    if (enabled) refreshReading.current?.();
  }, [enabled]);
  const toggle = useCallback((id: string) => {
    pendingFocus.current = id;
    setFocused(id);
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const activate = useCallback(
    (id: string) => {
      const target = headings.current.get(id);
      const scroller = target?.closest<HTMLElement>('.notes-main');
      if (!target || !scroller) return;
      requested.current = id;
      scroller.scrollTo({
        top:
          scroller.scrollTop +
          target.getBoundingClientRect().top -
          scroller.getBoundingClientRect().top -
          72,
        behavior: 'instant',
      });
      setActive(id);
      onJump?.();
    },
    [onJump],
  );

  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    element.scrollTop = 0;
    requested.current = null;
    setFocused(null);
    setCollapsed(new Set());
    pendingFocus.current = null;
  }, [documentId]);

  useLayoutEffect(() => {
    const element = host.current;
    if (!element || !virtual) return;
    let height = element.clientHeight;
    const update = () => {
      if (!height) return;
      const next = virtualRange(
        tree.length,
        Math.max(0, element.scrollTop - 4),
        height,
        outlineRowHeight,
        6,
      );
      setRange((current) =>
        current.start === next.start && current.end === next.end ? current : next,
      );
    };
    const resize = new ResizeObserver(() => {
      height = element.clientHeight;
      update();
    });
    resize.observe(element);
    element.addEventListener('scroll', update, { passive: true });
    update();
    return () => {
      resize.disconnect();
      element.removeEventListener('scroll', update);
    };
  }, [tree.length, virtual, documentId]);

  useLayoutEffect(() => {
    if (!pendingFocus.current) return;
    const target = host.current?.querySelector<HTMLElement>(
      `[data-outline-id="${CSS.escape(pendingFocus.current)}"]`,
    );
    if (target) {
      pendingFocus.current = null;
      target.focus({ preventScroll: true });
    }
  });

  useEffect(() => {
    const workspace = host.current?.closest('.notes-workspace');
    const scroller = workspace?.querySelector<HTMLElement>('.notes-main');
    const editor = workspace?.querySelector<HTMLElement>('.notes-editor .tiptap');
    if (!scroller || !editor) return;
    // Cache DOM nodes once per document update. Scroll frames only measure O(log n) nodes.
    const blocks = new Map(
      Array.from(editor.querySelectorAll<HTMLElement>('[data-block-id]'), (element) => [
        element.dataset.blockId!,
        element,
      ]),
    );
    const ordered = entries.flatMap((entry) => {
      const element = blocks.get(entry.id);
      return element ? [{ id: entry.id, element }] : [];
    });
    headings.current = new Map(ordered.map(({ id, element }) => [id, element]));
    if (requested.current && !indices.has(requested.current)) requested.current = null;
    let frame = 0;
    const read = () => {
      frame = 0;
      if (!readingEnabled.current) return;
      const edge = scroller.getBoundingClientRect().top + 80;
      const index = outlineReadingIndex(
        ordered.length,
        (index) => ordered[index].element.getBoundingClientRect().top,
        edge,
      );
      let current = ordered[index]?.id ?? entries[0]?.id ?? null;
      if (
        scroller.scrollTop > 0 &&
        scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2
      )
        current = requested.current ?? ordered.at(-1)?.id ?? current;
      setActive(current);
    };
    const update = () => {
      if (readingEnabled.current && !frame) frame = requestAnimationFrame(read);
    };
    refreshReading.current = update;
    const resize = new ResizeObserver(update);
    const clearRequest = () => {
      requested.current = null;
    };
    const scrollKeys = (event: KeyboardEvent) => {
      if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(event.key))
        clearRequest();
    };
    resize.observe(scroller);
    resize.observe(editor);
    read();
    scroller.addEventListener('scroll', update, { passive: true });
    scroller.addEventListener('scrollend', update);
    scroller.addEventListener('wheel', clearRequest, { passive: true });
    scroller.addEventListener('pointerdown', clearRequest, { passive: true });
    scroller.addEventListener('keydown', scrollKeys);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      headings.current.clear();
      refreshReading.current = null;
      scroller.removeEventListener('scroll', update);
      scroller.removeEventListener('scrollend', update);
      scroller.removeEventListener('wheel', clearRequest);
      scroller.removeEventListener('pointerdown', clearRequest);
      scroller.removeEventListener('keydown', scrollKeys);
    };
  }, [documentId, entries, indices]);

  const visible = virtual
    ? Array.from(
        { length: Math.max(0, Math.min(tree.length, range.end) - range.start) },
        (_, i) => range.start + i,
      )
    : tree.map((_, index) => index);
  const focusedIndex = focused ? treeIndices.get(focused) : undefined;
  // Keep the focused button mounted when the user scrolls its row out of view.
  if (focusedIndex !== undefined && !visible.includes(focusedIndex)) {
    visible.push(focusedIndex);
    visible.sort((a, b) => a - b);
  }

  function rowFrom(target: EventTarget | null) {
    return target instanceof Element ? target.closest<HTMLElement>('[data-outline-id]') : null;
  }

  return (
    <nav
      ref={host}
      className="notes-outline"
      aria-label="笔记大纲"
      onFocus={(event) => {
        const row = rowFrom(event.target);
        if (row) setFocused(row.dataset.outlineId!);
      }}
      onBlur={() => setFocused(null)}
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        const id = rowFrom(event.target)?.dataset.outlineId;
        const index = id ? treeIndices.get(id) : undefined;
        if (index === undefined) return;
        let next: number;
        if (event.key === 'ArrowRight' && parents.has(id!)) {
          event.preventDefault();
          if (collapsed.has(id!)) {
            toggle(id!);
            return;
          }
          next = index + 1;
        } else if (event.key === 'ArrowLeft') {
          event.preventDefault();
          if (parents.has(id!) && !collapsed.has(id!)) {
            toggle(id!);
            return;
          }
          const parent = tree[index].ancestors.at(-1);
          if (!parent) return;
          next = treeIndices.get(parent)!;
        } else if (event.key === 'ArrowDown') next = Math.min(tree.length - 1, index + 1);
        else if (event.key === 'ArrowUp') next = Math.max(0, index - 1);
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = tree.length - 1;
        else if (event.key === 'Tab' && virtual) {
          next = index + (event.shiftKey ? -1 : 1);
          if (next < 0 || next >= tree.length) return;
        } else return;
        event.preventDefault();
        const element = host.current!;
        const top = next * outlineRowHeight + 5;
        if (top < element.scrollTop) element.scrollTop = top;
        else if (top + 32 > element.scrollTop + element.clientHeight)
          element.scrollTop = top + 32 - element.clientHeight;
        pendingFocus.current = tree[next].id;
        setFocused(tree[next].id);
      }}
    >
      {entries.length ? (
        <div className="notes-outline-items" style={{ height: tree.length * outlineRowHeight + 1 }}>
          {visible.map((index) => (
            <OutlineRow
              key={tree[index].id}
              entry={tree[index]}
              index={index}
              parent={parents.has(tree[index].id)}
              open={!collapsed.has(tree[index].id)}
              active={tree[index].id === active}
              onActivate={activate}
              onToggle={toggle}
            />
          ))}
        </div>
      ) : (
        <p className="notes-sidebar-empty">
          {documentId ? '为段落设置标题后，将在这里显示大纲' : '打开笔记后查看大纲'}
        </p>
      )}
    </nav>
  );
});
