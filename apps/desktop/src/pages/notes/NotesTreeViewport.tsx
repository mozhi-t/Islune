import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { virtualRange } from '@islune/ui/virtual-range';
import { NoteRowMotion } from './NoteRowMotion';
import { noteTreeRowHeight as rowHeight, type TreeEntry } from './note-tree';
const focusable = 'button:not(:disabled), input:not(:disabled), [tabindex="0"]';

export function NotesTreeViewport({
  items,
  activeKey,
  revealKey,
  foldVersion,
  animate,
  render,
}: {
  items: TreeEntry[];
  activeKey?: string;
  revealKey?: string;
  foldVersion: number;
  animate: boolean;
  render: (entry: TreeEntry) => ReactNode;
}) {
  const host = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<{ key: string; last: boolean } | null>(null);
  const [focused, setFocused] = useState<string>();
  const [range, setRange] = useState({ start: 0, end: 30 });
  const indices = useMemo(() => new Map(items.map((entry, index) => [entry.key, index])), [items]);
  const virtual = items.length > 100;

  useLayoutEffect(() => {
    const element = host.current;
    if (!element || !virtual) return;
    let height = element.clientHeight;
    const update = () => {
      if (!height) return;
      const next = virtualRange(items.length, element.scrollTop, height, rowHeight, 6);
      setRange((current) =>
        current.start === next.start && current.end === next.end ? current : next,
      );
    };
    const observer = new ResizeObserver(() => {
      height = element.clientHeight;
      update();
    });
    observer.observe(element);
    element.addEventListener('scroll', update, { passive: true });
    update();
    return () => {
      observer.disconnect();
      element.removeEventListener('scroll', update);
    };
  }, [items.length, virtual]);

  useLayoutEffect(() => {
    const element = host.current;
    const index = revealKey ? indices.get(revealKey) : undefined;
    if (!element || index === undefined || !element.clientHeight) return;
    const top = index * rowHeight;
    if (top < element.scrollTop) element.scrollTop = top;
    else if (top + rowHeight > element.scrollTop + element.clientHeight)
      element.scrollTop = top + rowHeight - element.clientHeight;
    if (virtual)
      setRange(virtualRange(items.length, element.scrollTop, element.clientHeight, rowHeight, 6));
  }, [revealKey, indices, items.length, virtual]);

  useLayoutEffect(() => {
    const pending = pendingFocus.current;
    if (!pending) return;
    const row = host.current?.querySelector<HTMLElement>(
      `[data-tree-key="${CSS.escape(pending.key)}"]`,
    );
    const controls = row
      ? [...row.querySelectorAll<HTMLElement>(focusable)].filter((element) => element.tabIndex >= 0)
      : [];
    const target = pending.last ? controls.at(-1) : controls[0];
    if (target) {
      pendingFocus.current = null;
      target.focus({ preventScroll: true });
    }
  });

  const visible = virtual
    ? Array.from(
        { length: Math.max(0, Math.min(items.length, range.end) - range.start) },
        (_, index) => range.start + index,
      )
    : items.map((_, index) => index);
  for (const key of [focused, activeKey, revealKey]) {
    const index = key ? indices.get(key) : undefined;
    if (index !== undefined && !visible.includes(index)) visible.push(index);
  }
  visible.sort((a, b) => a - b);

  return (
    <div
      ref={host}
      className="notes-tree"
      style={{ '--notes-tree-row-height': `${rowHeight}px` } as CSSProperties}
      role="navigation"
      aria-label="笔记目录"
      onFocusCapture={(event) => {
        const row = (event.target as HTMLElement).closest<HTMLElement>('[data-tree-key]');
        if (row) setFocused(row.dataset.treeKey);
      }}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          setFocused(undefined);
      }}
      onKeyDown={(event) => {
        if (
          !virtual ||
          activeKey ||
          event.defaultPrevented ||
          event.key !== 'Tab' ||
          event.ctrlKey ||
          event.altKey ||
          event.metaKey
        )
          return;
        const row = (event.target as HTMLElement).closest<HTMLElement>('[data-tree-key]');
        const index = row?.dataset.treeKey ? indices.get(row.dataset.treeKey) : undefined;
        if (!row || index === undefined) return;
        const controls = [...row.querySelectorAll<HTMLElement>(focusable)].filter(
          (element) => element.tabIndex >= 0,
        );
        if (event.target !== (event.shiftKey ? controls[0] : controls.at(-1))) return;
        const next = index + (event.shiftKey ? -1 : 1);
        if (next < 0 || next >= items.length) return;
        event.preventDefault();
        const element = host.current!;
        const top = next * rowHeight;
        if (top < element.scrollTop) element.scrollTop = top;
        else if (top + rowHeight > element.scrollTop + element.clientHeight)
          element.scrollTop = top + rowHeight - element.clientHeight;
        pendingFocus.current = { key: items[next].key, last: event.shiftKey };
        setFocused(items[next].key);
      }}
    >
      <NoteRowMotion
        className="notes-tree-content"
        enabled={animate && !activeKey}
        change={foldVersion}
        disclosure
        style={virtual ? { position: 'relative', height: items.length * rowHeight } : undefined}
      >
        {visible.map((index) => (
          <div
            key={items[index].key}
            data-motion-row={items[index].key}
            className={`notes-tree-entry${virtual ? ' is-virtual' : ''}`}
            style={
              virtual
                ? { position: 'absolute', top: index * rowHeight, width: '100%', height: rowHeight }
                : undefined
            }
          >
            {render(items[index])}
          </div>
        ))}
      </NoteRowMotion>
    </div>
  );
}
