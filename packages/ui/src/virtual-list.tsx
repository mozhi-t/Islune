import { useEffect, useRef, useState, type ReactNode } from 'react';
import { virtualRange } from './virtualRange';

export interface VirtualListProps<T extends { id: string }> {
  items: T[];
  rowHeight?: number;
  render: (item: T) => ReactNode;
  label?: string;
}

export function VirtualList<T extends { id: string }>({
  items,
  rowHeight = 100,
  render,
  label = '笔记列表',
}: VirtualListProps<T>) {
  const scroll = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const [height, setHeight] = useState(400);
  useEffect(() => {
    const element = scroll.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setHeight(element.clientHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (scroll.current) {
      scroll.current.scrollTop = 0;
      setTop(0);
    }
  }, [items.length]);
  const { start, end, totalHeight } = virtualRange(items.length, top, height, rowHeight);
  return (
    <div
      ref={scroll}
      onScroll={(event) => setTop(event.currentTarget.scrollTop)}
      style={{ height: '100%', minHeight: 240, overflowY: 'auto', position: 'relative' }}
      role="list"
      aria-label={label}
    >
      <div style={{ height: totalHeight, position: 'relative' }}>
        {items.slice(start, end).map((item, index) => (
          <div
            key={item.id}
            role="listitem"
            aria-setsize={items.length}
            aria-posinset={start + index + 1}
            style={{
              position: 'absolute',
              top: (start + index) * rowHeight,
              height: rowHeight,
              width: '100%',
              overflow: 'hidden',
            }}
          >
            {render(item)}
          </div>
        ))}
      </div>
    </div>
  );
}
