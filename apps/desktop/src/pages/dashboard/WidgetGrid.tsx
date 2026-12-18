import {
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type PointerEvent,
  type CSSProperties,
} from 'react';
import { Trash2 } from 'lucide-react';
import { adjust, measure, place, definition, type Definition, type Widget } from './layout';

interface Props {
  metrics: ReturnType<typeof measure>;
  observe: (node: HTMLDivElement | null) => void;
  items: Widget[];
  definitions: Definition[];
  editing: boolean;
  selected?: string;
  onRemove: (item: Widget) => void;
  onChange: (items: Widget[]) => void;
  onMenu: (item: Widget, x: number, y: number) => void;
  children: (item: Widget) => ReactNode;
}
interface Gesture {
  id: number;
  node: HTMLElement;
  x: number;
  y: number;
  item: Widget;
  corner: string;
  startX: number;
  startY: number;
  stepX: number;
  stepY: number;
  rect: DOMRect;
  last: string;
}
interface Preview {
  item: Widget;
  items: Widget[];
  blocked: boolean;
  removing: boolean;
  corner: string;
}
const arrows: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};
export function WidgetGrid({
  metrics,
  observe,
  items,
  definitions,
  editing,
  selected,
  onRemove,
  onChange,
  onMenu,
  children,
}: Props) {
  const trash = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);

  const [preview, setPreview] = useState<Preview>();
  const latest = useRef<Preview | undefined>(undefined);
  const { gap, stepX, stepY } = metrics;
  function position(w: Widget): CSSProperties {
    return {
      width: w.w * stepX - gap,
      height: w.h * stepY - gap,
      transform: 'translate3d(' + w.x * stepX + 'px,' + w.y * stepY + 'px,0)',
    };
  }
  function finish(commit: boolean) {
    const drag = gesture.current;
    if (!drag) return;
    const pending = latest.current;
    gesture.current = null;
    latest.current = undefined;
    if (drag.node.hasPointerCapture(drag.id)) drag.node.releasePointerCapture(drag.id);
    // Position and size follow the pointer between cells. Return all three to grid values
    // even if React sees an unchanged virtual style after a cancelled or sub-cell move.
    if (!pending?.removing || !commit) {
      const landing = commit && pending && !pending.blocked ? pending.item : drag.item;
      drag.node.dataset.active = 'false';
      drag.node.dataset.moving = 'false';
      if (drag.corner) {
        drag.node.style.width = landing.w * stepX - gap + 'px';
        drag.node.style.height = landing.h * stepY - gap + 'px';
      }
      drag.node.style.transform = position(landing).transform!;
    }
    setPreview(undefined);
    if (!commit || !pending) return;
    if (pending.removing) onRemove(drag.item);
    else if (!pending.blocked) onChange(pending.items);
  }

  useLayoutEffect(() => {
    finish(false);
    function cancel() {
      finish(false);
    }
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape' && gesture.current) {
        e.preventDefault();
        cancel();
      }
    }
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', escape, true);
    return () => {
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', escape, true);
    };
  }, [editing, metrics, items]);
  function start(e: PointerEvent<HTMLElement>, w: Widget) {
    if (!editing || selected || gesture.current || e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    const node = e.currentTarget;
    const corner = (e.target as HTMLElement).dataset.corner ?? '';
    node.focus({ preventScroll: true });
    node.setPointerCapture(e.pointerId);
    gesture.current = {
      id: e.pointerId,
      node,
      x: e.clientX,
      y: e.clientY,
      corner,
      item: w,
      startX: w.x * stepX,
      startY: w.y * stepY,
      stepX,
      stepY,
      rect: trash.current!.getBoundingClientRect(),
      last: '',
    };
    move(e);
  }
  function move(e: PointerEvent<HTMLElement>) {
    const drag = gesture.current;
    if (!drag || drag.id !== e.pointerId) return;
    const { item, corner, rect } = drag;
    const dx = e.clientX - drag.x,
      dy = e.clientY - drag.y;
    const removing =
      !corner &&
      Math.hypot(dx, dy) > 5 &&
      e.clientX >= rect.left &&
      e.clientX <= rect.right &&
      e.clientY >= rect.top &&
      e.clientY <= rect.bottom;
    const def = definition(definitions, item);
    if (!corner) {
      drag.node.style.transform =
        'translate3d(' + (drag.startX + dx) + 'px,' + (drag.startY + dy) + 'px,0)';
    } else {
      const live = adjust(item, dx / drag.stepX, dy / drag.stepY, corner, def, metrics, false);
      drag.node.style.width = live.w * stepX - gap + 'px';
      drag.node.style.height = live.h * stepY - gap + 'px';
      drag.node.style.transform = position(live).transform!;
    }
    const target = adjust(
      item,
      Math.round(dx / drag.stepX),
      Math.round(dy / drag.stepY),
      corner,
      def,
      metrics,
    );
    const key = [target.x, target.y, target.w, target.h, removing].join(',');
    if (key === drag.last) return;
    drag.last = key;
    const next = removing ? items : place(items, target, metrics);
    latest.current = { item: target, items: next ?? items, blocked: !next, removing, corner };
    setPreview(latest.current);
  }
  return (
    <div
      ref={observe}
      className={'dashboard-grid' + (editing ? ' editing' : '')}
      data-selected={!!selected}
      data-drag={!!preview}
    >
      {preview && !preview.removing && (
        <div className="landing" data-blocked={preview.blocked} style={position(preview.item)} />
      )}
      {metrics.width > 0 &&
        items.map((item, index) => {
          const active = item.instanceId === preview?.item.instanceId;
          const view = active ? item : (preview?.items[index] ?? item);
          const label = definition(definitions, item)?.title ?? item.widgetId;
          return (
            <section
              key={item.instanceId}
              className="widget"
              data-id={item.widgetId}
              data-instance={item.instanceId}
              data-plugin={item.pluginId}
              data-moving={active && !preview.corner}
              data-active={active}
              data-selected={selected === item.instanceId}
              aria-label={label}
              tabIndex={0}
              style={{ ...position(view), animationDelay: Math.min(6, index) * 35 + 'ms' }}
              onPointerDown={(e) => start(e, item)}
              onPointerMove={move}
              onPointerUp={(e) => {
                if (gesture.current?.id === e.pointerId) {
                  move(e);
                  finish(true);
                }
              }}
              onPointerCancel={() => finish(false)}
              onLostPointerCapture={() => finish(false)}
              onContextMenu={(e) => {
                e.preventDefault();
                finish(false);
                onMenu(item, e.clientX, e.clientY);
              }}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return;
                if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
                  e.preventDefault();
                  const box = e.currentTarget.getBoundingClientRect();
                  onMenu(item, box.left + box.width / 2, box.top + box.height / 2);
                  return;
                }
                if (!editing || gesture.current) return;
                if (e.key === 'Delete') {
                  onRemove(item);
                  return;
                }
                const vector = arrows[e.key];
                if (!vector) return;
                e.preventDefault();
                const next = place(
                  items,
                  adjust(
                    item,
                    ...vector,
                    e.shiftKey ? 'se' : '',
                    definition(definitions, item),
                    metrics,
                  ),
                  metrics,
                );
                if (next) onChange(next);
              }}
            >
              <div className="tile-content" inert={editing}>
                {children(item)}
              </div>
              {active && preview.corner && (
                <span className="widget-dimensions" data-blocked={preview.blocked}>
                  {preview.item.w} × {preview.item.h}
                </span>
              )}
              {editing &&
                ['nw', 'ne', 'se', 'sw'].map((corner) => (
                  <span key={corner} className="size-grip" data-corner={corner} aria-hidden />
                ))}
            </section>
          );
        })}
      <div
        className="trash-haze"
        data-visible={!!preview && !preview.corner}
        data-hot={preview?.removing}
        aria-hidden
      >
        <div ref={trash} className="trash-target">
          <Trash2 size={32} strokeWidth={1.8} />
        </div>
      </div>
    </div>
  );
}
