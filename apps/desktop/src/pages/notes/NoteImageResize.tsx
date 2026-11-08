import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { flushSync } from 'react-dom';
import { Button, Checkbox, Label, NumberField, Popover } from '@islune/ui';
import { RotateCcw } from 'lucide-react';

export const NoteImageEditing = createContext({ editable: false, reduced: true });

const handles = [
  { name: 'nw', label: '左上', x: -1, y: -1, angle: 45 },
  { name: 'n', label: '上边', x: 0, y: -1, angle: 90 },
  { name: 'ne', label: '右上', x: 1, y: -1, angle: -45 },
  { name: 'w', label: '左边', x: -1, y: 0, angle: 0 },
  { name: 'e', label: '右边', x: 1, y: 0, angle: 0 },
  { name: 'sw', label: '左下', x: -1, y: 1, angle: -45 },
  { name: 's', label: '下边', x: 0, y: 1, angle: 90 },
  { name: 'se', label: '右下', x: 1, y: 1, angle: 45 },
] as const;

type Handle = (typeof handles)[number];
type Size = { width: number; height: number };
type StoredSize = { width: number | null; height: number | null };
type Drag = {
  button: HTMLButtonElement;
  pointerId: number;
  tracking: AbortController;
  handle: Handle;
  x: number;
  y: number;
  left: number;
  top: number;
  limit: number;
  ratio: number | undefined;
  original: Size;
  current: Size;
};
const maxHeight = 4096;
const resizeCursors = { 0: 'ew-resize', 90: 'ns-resize', 45: 'nwse-resize', '-45': 'nesw-resize' };
const square = 'M -4 0 L -4 -4 L -2 -4 L 2 -4 L 4 -4 L 4 0 L 4 4 L 2 4 L -2 4 L -4 4 Z';
const arrowPoints = [
  [-11, 0],
  [-4, -7],
  [-4, -3],
  [4, -3],
  [4, -7],
  [11, 0],
  [4, 7],
  [4, 3],
  [-4, 3],
  [-4, 7],
];
const arrowPaths = new Map(
  handles.map(({ angle }) => {
    const radians = (angle * Math.PI) / 180;
    const cos = Math.cos(radians);
    const sin = Math.sin(radians);
    const points = arrowPoints.map(
      ([x, y]) => `${(x * cos - y * sin).toFixed(2)} ${(x * sin + y * cos).toFixed(2)}`,
    );
    return [angle, `path('M ${points.join(' L ')} Z')`];
  }),
);
const clamp = (value: number, min: number, max: number) =>
  Math.round(Math.min(max, Math.max(min, value)));
const outlinePosition = (direction: number) =>
  direction < 0
    ? 'calc(-1 * var(--note-image-outline-gap))'
    : direction > 0
      ? 'calc(100% + var(--note-image-outline-gap))'
      : '50%';

function proportionalSize(width: number, ratio: number, limit: number, heightLimit: number): Size {
  const maxWidth = Math.min(limit, heightLimit * ratio);
  const minWidth = Math.min(maxWidth, Math.max(64, 48 * ratio));
  const fitted = Math.min(maxWidth, Math.max(minWidth, width));
  return {
    width: Math.max(1, Math.round(fitted)),
    height: Math.max(1, Math.round(fitted / ratio)),
  };
}

export function imageDimension(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function NoteImageResize({
  children,
  ready,
  width,
  onSelect,
  onCommit,
}: {
  children: ReactNode;
  ready: boolean;
  width: number | null;
  onSelect: () => void;
  onCommit: (size: StoredSize) => void;
}) {
  const { editable, reduced } = useContext(NoteImageEditing);
  const enabled = editable && ready;
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const widthLabel = useRef<HTMLOutputElement>(null);
  const heightLabel = useRef<HTMLOutputElement>(null);
  const drag = useRef<Drag | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [size, setSize] = useState({ width: 0, height: 0, limit: 0 });
  const [active, setActive] = useState<Handle | null>(null);
  const [dragging, setDragging] = useState(false);
  const [keepRatio, setKeepRatio] = useState(true);
  const shown = enabled && open;

  function measure() {
    const element = box.current!;
    return {
      width: Math.round(element.clientWidth),
      height: Math.round(element.clientHeight),
      limit: Math.max(1, Math.floor(element.parentElement!.clientWidth - 8)),
    };
  }

  function originalRatio() {
    const image = box.current?.querySelector('img');
    if (keepRatio && image?.naturalWidth && image.naturalHeight)
      return image.naturalWidth / image.naturalHeight;
  }

  function endDrag(commit: boolean) {
    const session = drag.current;
    if (!session) return;
    drag.current = null;
    session.tracking.abort();
    if (session.button.hasPointerCapture(session.pointerId))
      session.button.releasePointerCapture(session.pointerId);
    const element = box.current;
    if (!element) return;
    const translation = element.style.transform;
    const pane = element.closest<HTMLElement>('.notes-main');
    const scrollTop = pane?.scrollTop;
    const changed =
      commit &&
      (session.current.width !== session.original.width ||
        session.current.height !== session.original.height);
    // Keep the live size in place until the saved dimensions reach the node view.
    if (changed) flushSync(() => onCommit(session.current));
    element.style.removeProperty('--note-image-preview-width');
    element.style.removeProperty('--note-image-preview-height');
    element.style.removeProperty('transform');
    if (pane && scrollTop !== undefined && pane.scrollTop !== scrollTop) pane.scrollTop = scrollTop;
    setDragging(false);
    if (commit) {
      if (changed) {
        setSize({ ...session.current, limit: measure().limit });
        if (!reduced && translation && translation !== 'translate(0px, 0px)')
          element.animate([{ transform: translation }, { transform: 'none' }], {
            duration: 150,
            easing: getComputedStyle(element).getPropertyValue('--ease-out').trim() || 'ease-out',
          });
      }
      timer.current = window.setTimeout(() => setActive(null), 1300);
    } else {
      setActive(null);
    }
  }

  useEffect(() => {
    if (!shown) return;
    const element = box.current!;
    const observer = new ResizeObserver(() => {
      if (!drag.current) setSize(measure());
    });
    observer.observe(element);
    observer.observe(element.parentElement!);
    const cancel = () => endDrag(false);
    const outside = (event: globalThis.PointerEvent) => {
      if (
        !drag.current &&
        event.target instanceof Element &&
        !element.contains(event.target) &&
        !popover.current?.contains(event.target)
      )
        setOpen(false);
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (drag.current) {
        event.preventDefault();
        event.stopPropagation();
        cancel();
      } else if (
        element.contains(document.activeElement) ||
        popover.current?.contains(document.activeElement)
      ) {
        event.preventDefault();
        event.stopPropagation();
        trigger.current?.focus({ preventScroll: true });
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape, true);
    return () => {
      observer.disconnect();
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', escape, true);
      window.clearTimeout(timer.current);
      cancel();
    };
  }, [shown]);

  useEffect(() => {
    if (!enabled) setOpen(false);
  }, [enabled]);

  function start(event: PointerEvent<HTMLButtonElement>, handle: Handle) {
    if (event.button !== 0 || !event.isPrimary || drag.current) return;
    event.preventDefault();
    event.stopPropagation();
    window.clearTimeout(timer.current);
    const element = box.current!;
    for (const animation of element.getAnimations()) animation.cancel();
    const rect = element.getBoundingClientRect();
    const pane = element.closest('.notes-main')?.getBoundingClientRect();
    const original = { width: Math.round(rect.width), height: Math.round(rect.height) };
    const { limit } = measure();
    const tracking = new AbortController();
    drag.current = {
      button: event.currentTarget,
      pointerId: event.pointerId,
      tracking,
      handle,
      x: event.clientX,
      y: event.clientY,
      left: Math.max(0, rect.left - (pane?.left ?? 0) - 10),
      top: Math.max(0, rect.top - (pane?.top ?? 0) - 10),
      limit,
      ratio: originalRatio(),
      original,
      current: original,
    };
    const listenerOptions = { capture: true, signal: tracking.signal };
    window.addEventListener('pointermove', move, listenerOptions);
    window.addEventListener(
      'pointerup',
      (pointer) => {
        if (drag.current?.pointerId === pointer.pointerId) endDrag(true);
      },
      listenerOptions,
    );
    window.addEventListener(
      'pointercancel',
      (pointer) => {
        if (drag.current?.pointerId === pointer.pointerId) endDrag(false);
      },
      listenerOptions,
    );
    if (event.nativeEvent.isTrusted) event.currentTarget.setPointerCapture(event.pointerId);
    setSize({ ...original, limit });
    setActive(handle);
    setDragging(true);
  }

  function move(event: globalThis.PointerEvent) {
    const session = drag.current;
    if (!session || session.pointerId !== event.pointerId) return;
    // A mouse release outside the window may not arrive after capture is lost.
    if (event.pointerType === 'mouse' && !(event.buttons & 1)) {
      endDrag(true);
      return;
    }
    const { handle, original, limit, ratio } = session;
    const requestedWidth = original.width + (event.clientX - session.x) * handle.x;
    const requestedHeight = original.height + (event.clientY - session.y) * handle.y;
    const heightLimit = Math.max(maxHeight, original.height);
    const { width, height } = ratio
      ? proportionalSize(
          handle.x && handle.y
            ? (requestedWidth + requestedHeight / ratio) / (1 + 1 / (ratio * ratio))
            : handle.x
              ? requestedWidth
              : requestedHeight * ratio,
          ratio,
          limit,
          heightLimit,
        )
      : {
          width: handle.x ? clamp(requestedWidth, Math.min(64, limit), limit) : original.width,
          height: handle.y ? clamp(requestedHeight, 48, heightLimit) : original.height,
        };
    session.current = { width, height };
    const element = box.current!;
    element.style.setProperty('--note-image-preview-width', `${width}px`);
    element.style.setProperty('--note-image-preview-height', `${height}px`);
    const x = handle.x < 0 ? Math.max(-session.left, original.width - width) : 0;
    const y = handle.y < 0 ? Math.max(-session.top, original.height - height) : 0;
    element.style.transform = `translate(${x}px, ${y}px)`;
    if (widthLabel.current) widthLabel.current.textContent = String(width);
    if (heightLabel.current) heightLabel.current.textContent = String(height);
  }

  function update(axis: keyof Size, value: number) {
    if (drag.current || !Number.isFinite(value)) return;
    const current = measure();
    const ratio = originalRatio();
    const heightLimit = Math.max(maxHeight, current.height);
    const { width, height } = ratio
      ? proportionalSize(
          axis === 'width' ? value : value * ratio,
          ratio,
          current.limit,
          heightLimit,
        )
      : {
          width:
            axis === 'width'
              ? clamp(value, Math.min(64, current.limit), current.limit)
              : current.width,
          height: axis === 'height' ? clamp(value, 48, heightLimit) : current.height,
        };
    if (width !== current.width || height !== current.height) onCommit({ width, height });
  }

  function nudge(event: KeyboardEvent<HTMLButtonElement>, handle: Handle) {
    const step = event.shiftKey ? 10 : 1;
    const current = measure();
    if (handle.x && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      update('width', current.width + (event.key === 'ArrowRight' ? step : -step) * handle.x);
    } else if (handle.y && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      update('height', current.height + (event.key === 'ArrowDown' ? step : -step) * handle.y);
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }

  function openSettings() {
    onSelect();
    setSize(measure());
    setOpen(true);
  }

  return (
    <div
      className="note-image-box"
      ref={box}
      data-editable={enabled || undefined}
      data-selected={shown || undefined}
      data-resizing={dragging || undefined}
      style={{ '--note-image-width': width ? `${width}px` : undefined } as CSSProperties}
      onClick={(event) => {
        if (enabled && event.target instanceof HTMLImageElement) openSettings();
      }}
    >
      {children}
      {enabled && (
        <button
          ref={trigger}
          type="button"
          className="note-image-select"
          aria-label="调整图片大小"
          aria-haspopup="dialog"
          aria-expanded={shown}
          onClick={openSettings}
        />
      )}
      {shown &&
        handles.map((handle) => (
          <button
            key={handle.name}
            type="button"
            className="note-image-handle"
            aria-label={`从${handle.label}调整图片`}
            data-active={(dragging && active === handle) || undefined}
            style={{
              left: outlinePosition(handle.x),
              top: outlinePosition(handle.y),
              cursor: resizeCursors[handle.angle],
            }}
            onPointerDown={(event) => start(event, handle)}
            onKeyDown={(event) => nudge(event, handle)}
          >
            <svg
              viewBox="-15 -15 30 30"
              aria-hidden="true"
              style={{ '--note-image-arrow': arrowPaths.get(handle.angle) } as CSSProperties}
            >
              <path d={square} />
            </svg>
          </button>
        ))}
      {shown && active && (
        <>
          {active.x === 0 || active.y === 0 ? (
            <span
              className="note-image-guide"
              data-axis={active.x ? 'width' : 'height'}
              aria-hidden="true"
            />
          ) : null}
          {(!!active.x || keepRatio) && (
            <output
              ref={widthLabel}
              className="note-image-measure"
              aria-hidden="true"
              style={{
                left: active.x < 0 ? 'min(32px, 50%)' : 'max(calc(100% - 32px), 50%)',
                top: `${50 + 50 * active.y}%`,
              }}
            >
              {size.width}
            </output>
          )}
          {(!!active.y || keepRatio) && (
            <output
              ref={heightLabel}
              className="note-image-measure"
              aria-hidden="true"
              style={{
                left: `${50 + 50 * active.x}%`,
                top: active.y < 0 ? 'min(25px, 50%)' : 'max(calc(100% - 25px), 50%)',
              }}
            >
              {size.height}
            </output>
          )}
        </>
      )}
      {shown && (
        <Popover.Content
          ref={popover}
          triggerRef={trigger}
          isOpen={shown}
          isNonModal
          placement="top"
          offset={10}
          className="note-image-size-menu"
        >
          <Popover.Dialog aria-label="图片尺寸">
            <div className="note-image-size-fields">
              {(['width', 'height'] as const).map((axis) => (
                <NumberField
                  key={axis}
                  value={size[axis]}
                  variant="secondary"
                  isReadOnly={dragging}
                  minValue={axis === 'width' ? Math.min(64, size.limit) : 48}
                  maxValue={axis === 'width' ? size.limit : Math.max(maxHeight, size.height)}
                  formatOptions={{ maximumFractionDigits: 0, useGrouping: false }}
                  onChange={(value) => update(axis, value)}
                >
                  <Label>{axis === 'width' ? '宽度' : '高度'}</Label>
                  <NumberField.Group>
                    <NumberField.Input />
                  </NumberField.Group>
                </NumberField>
              ))}
            </div>
            <Checkbox
              checked={keepRatio}
              readOnly={dragging}
              onChange={(event) => setKeepRatio(event.target.checked)}
            >
              保持长宽比
            </Checkbox>
            <Button
              variant="ghost"
              aria-label="恢复原始尺寸"
              title="恢复原始尺寸"
              aria-disabled={dragging || undefined}
              onClick={() => {
                if (!drag.current) onCommit({ width: null, height: null });
              }}
            >
              <RotateCcw size={16} aria-hidden="true" />
            </Button>
          </Popover.Dialog>
        </Popover.Content>
      )}
    </div>
  );
}
