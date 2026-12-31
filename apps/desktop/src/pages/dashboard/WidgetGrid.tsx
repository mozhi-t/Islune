import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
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
  expandable?: boolean;
  selected?: string;
  practiceId?: string;
  removable?: boolean;
  onRemove: (item: Widget) => void;
  onGrowRows?: (rows: number) => void;
  onChange: (items: Widget[]) => void;
  onMenu: (item: Widget, x: number, y: number) => void;
  children: (item: Widget) => ReactNode;
}
interface Gesture {
  id: number;
  node: HTMLElement;
  x: number;
  y: number;
  px: number;
  py: number;
  scroll: number;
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
const growDelay = 500;
const scrollEdge = 44;
const scrollSpeed = 5;
function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}
export function WidgetGrid({
  metrics,
  observe,
  items,
  definitions,
  editing,
  expandable = false,
  selected,
  practiceId,
  removable = true,
  onRemove,
  onGrowRows,
  onChange,
  onMenu,
  children,
}: Props) {
  const trash = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const attach = useCallback(
    (node: HTMLDivElement | null) => {
      root.current = node;
      return observe(node);
    },
    [observe],
  );

  const [preview, setPreview] = useState<Preview>();
  const latest = useRef<Preview | undefined>(undefined);
  const growTimer = useRef<number | null>(null);
  const scrollFrame = useRef<number | null>(null);
  const metricsRef = useRef(metrics);
  metricsRef.current = metrics;
  const onGrowRef = useRef(onGrowRows);
  onGrowRef.current = onGrowRows;
  const updateRef = useRef<(x: number, y: number) => void>(() => {});
  const { gap, stepX, stepY } = metrics;
  function position(w: Widget): CSSProperties {
    return {
      width: w.w * stepX - gap,
      height: w.h * stepY - gap,
      transform: 'translate3d(' + w.x * stepX + 'px,' + w.y * stepY + 'px,0)',
    };
  }
  function clearGrow() {
    if (growTimer.current === null) return;
    window.clearTimeout(growTimer.current);
    growTimer.current = null;
  }
  function stopAutoScroll() {
    if (scrollFrame.current === null) return;
    window.cancelAnimationFrame(scrollFrame.current);
    scrollFrame.current = null;
  }
  function finish(commit: boolean) {
    const drag = gesture.current;
    if (!drag) return;
    clearGrow();
    stopAutoScroll();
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
    onGrowRef.current?.(0);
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
      clearGrow();
      stopAutoScroll();
    };
  }, [editing, expandable, metrics.width, metrics.height, metrics.columns, stepX, stepY, items]);

  useLayoutEffect(() => {
    const drag = gesture.current;
    if (drag) updateRef.current(drag.px, drag.py);
  }, [metrics.rows, metrics.columns, stepX, stepY, expandable]);

  useEffect(() => {
    const node = root.current;
    if (!node || !expandable) return;
    const onScroll = () => {
      const drag = gesture.current;
      if (drag) updateRef.current(drag.px, drag.py);
    };
    node.addEventListener('scroll', onScroll, { passive: true });
    return () => node.removeEventListener('scroll', onScroll);
  }, [expandable]);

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
      px: e.clientX,
      py: e.clientY,
      scroll: root.current?.scrollTop ?? 0,
      corner,
      item: w,
      startX: w.x * stepX,
      startY: w.y * stepY,
      stepX,
      stepY,
      rect: trash.current!.getBoundingClientRect(),
      last: '',
    };
    update(e.clientX, e.clientY);
  }
  function updateAutoScroll(clientY: number) {
    const node = root.current;
    const drag = gesture.current;
    if (!node || !expandable || !editing || !drag || drag.corner) {
      stopAutoScroll();
      return;
    }
    const rect = node.getBoundingClientRect();
    const down = clientY > rect.bottom - scrollEdge;
    const up = clientY < rect.top + scrollEdge;
    const max = node.scrollHeight - node.clientHeight;
    if ((!down && !up) || (down && node.scrollTop >= max - 0.5) || (up && node.scrollTop <= 0.5)) {
      stopAutoScroll();
      return;
    }
    if (scrollFrame.current !== null) return;
    let last = performance.now();
    const tick = (now: number) => {
      const active = gesture.current;
      const target = root.current;
      if (!active || !target || active.corner) {
        scrollFrame.current = null;
        return;
      }
      const bounds = target.getBoundingClientRect();
      const direction =
        active.py > bounds.bottom - scrollEdge ? 1 : active.py < bounds.top + scrollEdge ? -1 : 0;
      if (!direction) {
        scrollFrame.current = null;
        return;
      }
      const delta = direction * scrollSpeed * clamp((now - last) / 16.667, 0.25, 2);
      last = now;
      const limit = target.scrollHeight - target.clientHeight;
      const next = clamp(target.scrollTop + delta, 0, limit);
      if (Math.abs(next - target.scrollTop) < 0.01) {
        scrollFrame.current = null;
        return;
      }
      target.scrollTop = next;
      scrollFrame.current = requestAnimationFrame(tick);
    };
    scrollFrame.current = requestAnimationFrame(tick);
  }
  function update(clientX: number, clientY: number) {
    const drag = gesture.current;
    if (!drag) return;
    drag.px = clientX;
    drag.py = clientY;
    const { item, corner, rect } = drag;
    const rawDx = clientX - drag.x;
    const rawDy = clientY - drag.y;
    const scrollDelta = root.current ? root.current.scrollTop - drag.scroll : 0;
    const dx = rawDx;
    const dy = rawDy + scrollDelta;
    const removing =
      removable &&
      !corner &&
      Math.hypot(rawDx, rawDy) > 5 &&
      clientX >= rect.left &&
      clientX <= rect.right &&
      clientY >= rect.top &&
      clientY <= rect.bottom;
    const def = definition(definitions, item);
    if (!corner) {
      let liveY = drag.startY + dy;
      if (expandable) {
        const boardHeight = metrics.rows * stepY - gap;
        const tileHeight = item.h * stepY - gap;
        liveY = clamp(liveY, 0, Math.max(0, boardHeight - tileHeight));
      }
      drag.node.style.transform = 'translate3d(' + (drag.startX + dx) + 'px,' + liveY + 'px,0)';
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
    if (expandable && !corner && !removing) {
      const wanted = item.y + Math.round(dy / drag.stepY) + item.h;
      if (wanted > metrics.rows) {
        if (growTimer.current === null) {
          growTimer.current = window.setTimeout(() => {
            growTimer.current = null;
            onGrowRef.current?.(metricsRef.current.rows + 1);
          }, growDelay);
        }
      } else clearGrow();
    } else clearGrow();
    if (removing) stopAutoScroll();
    else updateAutoScroll(clientY);
    const key = [target.x, target.y, target.w, target.h, removing].join(',');
    if (key === drag.last) return;
    drag.last = key;
    const next = removing ? items : place(items, target, metrics);
    latest.current = { item: target, items: next ?? items, blocked: !next, removing, corner };
    setPreview(latest.current);
  }
  updateRef.current = update;
  // A drag preview changes tile positions, never the widgets inside them.
  const contents = useMemo(() => items.map(children), [items, children]);
  const boardStyle =
    expandable && metrics.width > 0 ? { height: metrics.rows * stepY - gap } : undefined;
  return (
    <div
      ref={attach}
      className={'dashboard-grid' + (editing ? ' editing' : '') + (expandable ? ' expandable' : '')}
      data-selected={!!selected}
      data-drag={!!preview}
    >
      <div className="dashboard-board" style={boardStyle}>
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
                data-tour={item.instanceId === practiceId ? 'practice-widget' : undefined}
                data-plugin={item.pluginId}
                data-moving={active && !preview.corner}
                data-active={active}
                data-selected={selected === item.instanceId}
                aria-label={label}
                tabIndex={0}
                style={{ ...position(view), animationDelay: Math.min(6, index) * 35 + 'ms' }}
                onPointerDown={(e) => start(e, item)}
                onPointerMove={(e) => {
                  if (gesture.current?.id === e.pointerId) update(e.clientX, e.clientY);
                }}
                onPointerUp={(e) => {
                  if (gesture.current?.id === e.pointerId) {
                    update(e.clientX, e.clientY);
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
                  if (removable && e.key === 'Delete') {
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
                  {contents[index]}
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
      </div>
      <div
        className="trash-haze"
        data-visible={removable && !!preview && !preview.corner}
        data-hot={preview?.removing}
        aria-hidden
      >
        <div ref={trash} className="trash-target">
          <Trash2 size={32} strokeWidth={1.8} />
          {practiceId && removable && preview && !preview.corner && (
            <span className="tour-drop-label">{preview.removing ? '松手删除' : '拖到这里'}</span>
          )}
        </div>
      </div>
    </div>
  );
}
