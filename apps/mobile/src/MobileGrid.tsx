import { useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import {
  contentRows,
  definition,
  type Definition,
  type Widget,
} from '../../desktop/src/pages/dashboard/layout';
import { limits, positionWidget, type Orientation } from './layout';

type Props = {
  width: number;
  orientation: Orientation;
  items: Widget[];
  definitions: Definition[];
  editing: boolean;
  disabled: boolean;
  enter: () => void;
  commit: (items: Widget[]) => void;
  children: (widget: Widget) => ReactNode;
};

const gap = 10;
// Start just before Android's default long press. Match DashboardWidget.kt.
const holdDelay = 360;
// A wheel on the emulator may arrive as a quick vertical touch swipe.
// In edit mode only a settled finger or a sideways drag should claim it.
const editHoldDelay = 150;

export function MobileGrid({
  width,
  orientation,
  items,
  definitions,
  editing,
  disabled,
  enter,
  commit,
  children,
}: Props) {
  const board = useRef<HTMLDivElement>(null);
  const cancel = useRef<() => void>(() => {});
  const dragging = useRef(false);
  const current = useRef({ enter, commit, editing });
  const [preview, setPreview] = useState<{ id: string; items: Widget[] }>();
  const { columns: cols, rows: maxHeight } = limits(orientation);
  const stepX = (width + gap) / cols;
  const stepY = Math.round(Math.min(104, Math.max(75, stepX)));
  const rect = (w: Widget) => ({
    transform: `translate3d(${w.x * stepX}px, ${w.y * stepY}px, 0)`,
    width: w.w * stepX - gap,
    height: w.h * stepY - gap,
  });
  const rows = contentRows(items);
  useLayoutEffect(() => {
    current.current = { enter, commit, editing };
  });
  useLayoutEffect(() => {
    const abort = () => cancel.current();
    const grid = board.current!;
    // Android decides whether to allow native scrolling at initial contact.
    // Register before pointerdown, but only claim a touch after a real card grab.
    const guard = (event: TouchEvent) => {
      if (dragging.current && event.cancelable) event.preventDefault();
    };
    grid.addEventListener('touchstart', guard, { passive: false });
    grid.addEventListener('touchmove', guard, { passive: false });
    // Embedded widget content is drawn by a separate Android WebView.
    const hold = () => {
      if (!disabled && !current.current.editing) current.current.enter();
    };
    window.addEventListener('islune-widget-hold', hold);
    window.addEventListener('blur', abort);
    window.addEventListener('islune-back', abort);
    return () => {
      abort();
      grid.removeEventListener('touchstart', guard);
      grid.removeEventListener('touchmove', guard);
      window.removeEventListener('islune-widget-hold', hold);
      window.removeEventListener('blur', abort);
      window.removeEventListener('islune-back', abort);
    };
  }, [disabled, width, orientation]);

  function start(event: PointerEvent<HTMLElement>, item: Widget) {
    if (disabled || !event.isPrimary || event.button !== 0) return;
    const target = event.target as Element;
    if (target.closest('header, input, textarea, select, [contenteditable=true]')) return;
    const tile = event.currentTarget;
    // WebView may target the nearest focusable tile for a touch in the gutter.
    // Leave the space between cards available for scrolling while editing.
    if (event.pointerType === 'touch') {
      const { left, right, top, bottom } = tile.getBoundingClientRect();
      const { clientX, clientY } = event;
      if (clientX < left || clientX >= right || clientY < top || clientY >= bottom) return;
    }
    cancel.current();
    const grid = board.current!;
    const scroller = grid.closest<HTMLElement>('.mobile-route')!;
    const resize = !!target.closest('[data-resize]');
    const { pointerId, clientX: initialX, clientY: initialY } = event;
    const initialScroll = scroller.scrollTop;
    let dragScroll = initialScroll;
    const spec = definition(definitions, item);
    let x = initialX,
      y = initialY;
    let moved = false;
    let timer = 0,
      frame = 0;
    let lastX = 0,
      lastY = 0;
    let next = items;

    function paint() {
      frame = 0;
      if (!dragging.current || !moved) return;
      const viewport = scroller.getBoundingClientRect();
      const bottom =
        document.querySelector('.mobile-dock')?.getBoundingClientRect().top || viewport.bottom;
      const edge = y < viewport.top + 80 ? y - viewport.top - 80 : Math.max(0, y - bottom + 40);
      if (edge && !resize) {
        const top = scroller.scrollTop;
        scroller.scrollTop += Math.max(-13, Math.min(13, edge / 4));
        dragScroll = scroller.scrollTop;
        if (dragScroll !== top) schedule();
      }
      const dx = Math.min(
        (cols - item.x - item.w) * stepX,
        Math.max((resize ? 1 - item.w : -item.x) * stepX, x - initialX),
      );
      const dy = Math.min(
        (resize ? maxHeight - item.h : rows - item.y - item.h) * stepY,
        Math.max(
          (resize ? 1 - item.h : -item.y) * stepY,
          y - initialY + dragScroll - initialScroll,
        ),
      );
      if (!resize) tile.style.translate = `${dx}px ${dy}px`;
      const cx = Math.round(dx / stepX),
        cy = Math.round(dy / stepY);
      if (lastX === cx && lastY === cy) return;
      lastX = cx;
      lastY = cy;
      next = positionWidget(items, item, orientation, spec, cx, cy, resize);
      setPreview({ id: item.instanceId, items: next });
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(paint);
    }
    function activate() {
      clearTimeout(timer);
      if (!tile.isConnected) return abort();
      dragging.current = true;
      if (!editing) current.current.enter();
      try {
        tile.setPointerCapture(pointerId);
      } catch {
        return abort();
      }
      tile.dataset.drag = resize ? 'resize' : 'move';
      setPreview({ id: item.instanceId, items });
    }
    function move(e: globalThis.PointerEvent) {
      if (e.pointerId !== pointerId) return;
      if (e.pointerType === 'mouse' && !(e.buttons & 1)) return abort();
      x = e.clientX;
      y = e.clientY;
      const distance = Math.hypot(x - initialX, y - initialY);
      if (!dragging.current) {
        if (distance <= 8) return;
        if (!editing || Math.abs(y - initialY) >= Math.abs(x - initialX)) return abort();
        activate();
        if (!dragging.current) return;
      }
      if (distance >= 3) moved = true;
      if (moved) schedule();
    }
    function finish(e: globalThis.PointerEvent) {
      if (e.pointerId !== pointerId) return;
      if (dragging.current && moved && e.type === 'pointerup') {
        if (frame) cancelAnimationFrame(frame);
        paint();
        if (next !== items && current.current.editing) current.current.commit(next);
      }
      abort();
    }
    function second(e: globalThis.PointerEvent) {
      if (e.pointerId !== pointerId) abort();
    }
    function scroll() {
      // Only the deliberate edge scroll in paint() contributes to a drag.
      if (scroller.scrollTop !== dragScroll) abort();
    }
    function lost(e: globalThis.PointerEvent) {
      if (e.target === tile && e.pointerId === pointerId) abort();
    }
    function abort() {
      cancel.current = () => {};
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerdown', second, true);
      window.removeEventListener('pointerup', finish, true);
      window.removeEventListener('pointercancel', finish, true);
      window.removeEventListener('wheel', abort, true);
      scroller.removeEventListener('scroll', scroll);
      tile.removeEventListener('lostpointercapture', lost);
      if (!dragging.current) return;
      dragging.current = false;
      if (tile.hasPointerCapture(pointerId)) tile.releasePointerCapture(pointerId);
      delete tile.dataset.drag;
      tile.style.removeProperty('translate');
      setPreview(undefined);
    }
    cancel.current = abort;
    window.addEventListener('pointerdown', second, true);
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', finish, true);
    window.addEventListener('pointercancel', finish, true);
    window.addEventListener('wheel', abort, { capture: true, passive: true });
    scroller.addEventListener('scroll', scroll, { passive: true });
    tile.addEventListener('lostpointercapture', lost);
    if (editing && event.pointerType !== 'touch') activate();
    else timer = window.setTimeout(activate, editing ? editHoldDelay : holdDelay);
  }

  const displayed = preview?.items ?? items;
  const landing = preview && displayed.find((item) => item.instanceId === preview.id);
  return (
    <div
      ref={board}
      className="mobile-board"
      style={{ height: Math.max(0, Math.max(rows, contentRows(displayed)) * stepY - gap) }}
    >
      {landing && <div aria-hidden="true" className="landing" style={rect(landing)} />}
      {items.map((widget, i) => {
        const d = definition(definitions, widget);
        const position = displayed[i] ?? widget;
        const active = preview?.id === widget.instanceId;
        const resizing = position.w !== widget.w || position.h !== widget.h;
        return (
          <section
            key={widget.instanceId}
            className="widget mobile-widget"
            data-id={widget.widgetId}
            data-instance-id={widget.instanceId}
            data-plugin={widget.pluginId}
            data-moving={active}
            aria-label={String(widget.settings.title || d?.title || widget.widgetId)}
            tabIndex={editing ? 0 : undefined}
            style={rect(active && !resizing ? widget : position)}
            onPointerDownCapture={(e) => start(e, widget)}
            onContextMenu={(e) => e.preventDefault()}
            onKeyDown={(e) => {
              if (!editing || disabled || e.target !== e.currentTarget) return;
              const dx = Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft');
              const dy = Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp');
              if (!dx && !dy) return;
              e.preventDefault();
              const next = positionWidget(items, widget, orientation, d, dx, dy, e.shiftKey);
              if (next !== items) commit(next);
            }}
          >
            {children(widget)}
            {editing && <span data-resize="" aria-hidden="true" />}
          </section>
        );
      })}
    </div>
  );
}
