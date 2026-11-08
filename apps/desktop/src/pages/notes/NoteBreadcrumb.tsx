import { useLayoutEffect, useRef, useState } from 'react';
import { Breadcrumbs, ScrollShadow } from '@islune/ui';

export type NoteBreadcrumbFolder = { id: string; name: string };

export function NoteBreadcrumb({
  folders,
  title,
}: {
  folders: NoteBreadcrumbFolder[];
  title: string;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; x: number; scrollLeft: number } | null>(null);
  const [overflow, setOverflow] = useState(false);

  useLayoutEffect(() => {
    const element = viewport.current!;
    let atEnd = true;
    function syncEdges() {
      atEnd = element.scrollWidth - element.clientWidth - element.scrollLeft <= 1;
    }
    function resize() {
      if (atEnd) element.scrollLeft = element.scrollWidth;
      syncEdges();
    }
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    observer.observe(element.firstElementChild!);
    element.addEventListener('scroll', syncEdges, { passive: true });
    return () => {
      observer.disconnect();
      element.removeEventListener('scroll', syncEdges);
    };
  }, []);

  return (
    <nav className="notes-breadcrumb" aria-label="笔记目录路径">
      <ScrollShadow
        className="notes-breadcrumb-scroll"
        ref={viewport}
        orientation="horizontal"
        size={34}
        hideScrollBar
        onVisibilityChange={(visibility) => setOverflow(visibility !== 'none')}
        role="group"
        aria-label="目录层级"
        tabIndex={overflow ? 0 : undefined}
        onPointerDown={(event) => {
          if (!overflow || event.pointerType === 'touch' || !event.isPrimary || event.button !== 0)
            return;
          const element = event.currentTarget;
          drag.current = {
            pointer: event.pointerId,
            x: event.clientX,
            scrollLeft: element.scrollLeft,
          };
          element.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const start = drag.current;
          if (start?.pointer === event.pointerId) {
            event.currentTarget.scrollLeft = start.scrollLeft + start.x - event.clientX;
          }
        }}
        onLostPointerCapture={(event) => {
          if (drag.current?.pointer === event.pointerId) drag.current = null;
        }}
        onKeyDown={(event) => {
          if (!overflow) return;
          const element = event.currentTarget;
          switch (event.key) {
            case 'ArrowLeft':
              element.scrollLeft -= 48;
              break;
            case 'ArrowRight':
              element.scrollLeft += 48;
              break;
            case 'Home':
              element.scrollLeft = 0;
              break;
            case 'End':
              element.scrollLeft = element.scrollWidth;
              break;
            default:
              return;
          }
          event.preventDefault();
        }}
      >
        <Breadcrumbs aria-label="目录路径" isDisabled>
          {folders.map(({ id, name }) => (
            <Breadcrumbs.Item key={id}>{name}</Breadcrumbs.Item>
          ))}
          <Breadcrumbs.Item key="current-note">{title}</Breadcrumbs.Item>
        </Breadcrumbs>
      </ScrollShadow>
    </nav>
  );
}
