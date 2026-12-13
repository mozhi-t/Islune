import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import { Label, Popover, TimeField } from '@heroui/react';
import { Time } from '@internationalized/date';
import { Clock } from 'lucide-react';
import { animate, type AnimationPlaybackControlsWithThen } from 'motion';
import { useMotionValue } from 'motion/react';
import { Button } from './button';
import { useReducedUiMotion } from './reduced-motion';

const timeUnits = {
  hour: { label: '小时', heading: '时', size: 24, read: (date: Date) => date.getHours() },
  minute: { label: '分钟', heading: '分', size: 60, read: (date: Date) => date.getMinutes() },
  second: { label: '秒钟', heading: '秒', size: 60, read: (date: Date) => date.getSeconds() },
};

export type TimePickerUnit = keyof typeof timeUnits;
const allUnits = ['hour', 'minute', 'second'] as const;
const rowSize = 30;
const centerRow = 3;
const rowBuffer = centerRow + 1;
const wheelResponse = 36;
const wheelIdle = 80;
const easeOut = [0.23, 1, 0.32, 1] as const;
const wheelScale = [1 / rowSize, 1 / 3, 7];

const wrap = (value: number, size: number) => ((value % size) + size) % size;
const twoDigits = (value: number) => String(value).padStart(2, '0');

export interface TimePickerProps {
  label: string;
  value?: string;
  onChange?: (value: string) => void;
  units?: readonly TimePickerUnit[];
  mode?: 'zero' | 'system';
  disabled?: boolean;
  required?: boolean;
}

/** The value contains only the displayed units, separated by colons. */
export function TimePicker({
  label,
  value,
  onChange,
  units = allUnits,
  mode = 'zero',
  disabled,
  required,
}: TimePickerProps) {
  const fields = units.length ? [...new Set(units)] : allUnits;
  const [open, setOpen] = useState(false);
  const field = useRef<HTMLDivElement>(null);
  const [initialTime] = useState(() => new Date());
  const [internal, setInternal] = useState<string>();
  const stored = value ?? internal;
  const parts = stored?.split(':');
  const selected = fields.map((unit, index) => {
    const part = parts?.[index];
    return part && /^\d{1,2}$/.test(part) && Number(part) < timeUnits[unit].size
      ? Number(part)
      : mode === 'system'
        ? timeUnits[unit].read(initialTime)
        : 0;
  });
  const selection = useRef({ value: stored, parts: selected });
  useLayoutEffect(() => {
    selection.current = { value: stored, parts: selected };
  });
  const hour = selected[fields.indexOf('hour')] ?? 0;
  const minute = selected[fields.indexOf('minute')] ?? 0;
  const second = selected[fields.indexOf('second')] ?? 0;
  const time = useMemo(() => new Time(hour, minute, second), [hour, minute, second]);
  const granularity = fields.includes('second')
    ? 'second'
    : fields.includes('minute')
      ? 'minute'
      : 'hour';

  function select(parts: number[]) {
    const next = parts.map(twoDigits).join(':');
    if (next === selection.current.value) return;
    selection.current = { value: next, parts };
    if (value === undefined) setInternal(next);
    onChange?.(next);
  }

  function selectNow() {
    const now = new Date();
    select(fields.map((unit) => timeUnits[unit].read(now)));
  }

  function changeOpen(next: boolean) {
    if (next && !stored) {
      if (mode === 'system') selectNow();
      else select(selected);
    }
    setOpen(next);
  }

  return (
    <Popover isOpen={open && !disabled} onOpenChange={changeOpen}>
      <TimeField
        className="time-picker"
        value={time}
        onChange={(next) => {
          if (next) select(fields.map((unit) => next[unit]));
        }}
        granularity={granularity}
        hourCycle={24}
        shouldForceLeadingZeros
        isDisabled={disabled}
        isRequired={required}
      >
        <Label>{label}</Label>
        <TimeField.Group
          ref={field}
          fullWidth
          variant="secondary"
          onClick={(event) => {
            const target = event.target;
            if (
              disabled ||
              open ||
              !(target instanceof Element) ||
              target.closest('button, [data-type]')
            )
              return;
            changeOpen(true);
          }}
        >
          <TimeField.Input className="time-picker-input">
            {(segment) => {
              const index = fields.indexOf(segment.type as TimePickerUnit);
              if (index < 0) return <></>;
              return (
                <>
                  {index > 0 && (
                    <span
                      aria-hidden="true"
                      className="time-picker-separator"
                      style={{ order: index * 2 - 1 }}
                    >
                      :
                    </span>
                  )}
                  <TimeField.Segment segment={segment} className={`time-picker-segment-${index}`} />
                </>
              );
            }}
          </TimeField.Input>
          <TimeField.Suffix>
            <Button
              variant="ghost"
              className="time-picker-trigger"
              aria-label={`选择${label}，${selected.map(twoDigits).join(':')}`}
              disabled={disabled}
            >
              <Clock size={16} aria-hidden="true" />
            </Button>
          </TimeField.Suffix>
        </TimeField.Group>
      </TimeField>
      <Popover.Content
        triggerRef={field}
        placement="bottom start"
        offset={6}
        className="time-picker-popover"
      >
        <Popover.Dialog aria-label={`选择${label}`}>
          {mode === 'system' && (
            <div className="time-picker-heading">
              <Popover.Heading className="time-picker-popover-title">{label}</Popover.Heading>
              <Button variant="ghost" className="time-picker-now" onClick={selectNow}>
                现在
              </Button>
            </div>
          )}
          <div className="time-picker-columns">
            {fields.map((field, index) => (
              <TimeWheel
                key={field}
                unit={field}
                value={selected[index]}
                onChange={(next) =>
                  select(selection.current.parts.map((part, i) => (i === index ? next : part)))
                }
              />
            ))}
          </div>
        </Popover.Dialog>
      </Popover.Content>
    </Popover>
  );
}

interface Drag {
  id: number;
  pointerStart: number;
  positionStart: number;
  lastY: number;
  lastTime: number;
  velocity: number;
  moved: boolean;
}

export function TimeWheel({
  unit,
  value,
  onChange,
}: {
  unit: TimePickerUnit;
  value: number;
  onChange: (value: number) => void;
}) {
  const { heading, label, size } = timeUnits[unit];
  const reduced = useReducedUiMotion();
  const root = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const position = useMotionValue(value);
  const target = useRef(value);
  const animation = useRef<AnimationPlaybackControlsWithThen | null>(null);
  const wheelFrame = useRef<number | null>(null);
  const lastWheelInput = useRef(0);
  const drag = useRef<Drag | null>(null);
  const wheelRemainder = useRef(0);
  const typing = useRef({ digits: '', at: 0 });
  const rows = useMemo(
    () =>
      Array.from({ length: size + rowBuffer * 2 }, (_, index) => (
        <span key={index}>{twoDigits(wrap(index - rowBuffer, size))}</span>
      )),
    [size],
  );

  useLayoutEffect(() => {
    const rail = track.current;
    if (!rail) return;
    let previousCenter: Element | undefined;
    function paint(index: number) {
      if (!rail) return;
      // Both ends repeat the same rows, so wrapping the offset stays invisible.
      const offset = wrap(index + 0.5, size) - 0.5;
      const center = rail.children[Math.round(offset) + rowBuffer];
      if (center !== previousCenter) {
        previousCenter?.removeAttribute('data-center');
        center.setAttribute('data-center', '');
        previousCenter = center;
      }
      rail.style.transform = `translate3d(0, ${(centerRow - rowBuffer - offset) * rowSize}px, 0)`;
    }
    paint(position.get());
    return position.on('change', paint);
  }, [position, size]);

  function stopWheel() {
    if (wheelFrame.current !== null) {
      cancelAnimationFrame(wheelFrame.current);
      wheelFrame.current = null;
    }
  }

  function moveTo(index: number, duration: number) {
    stopWheel();
    animation.current?.stop();
    target.current = index;
    if (reduced || duration === 0 || index === position.get()) {
      position.set(index);
    } else {
      animation.current = animate(position, index, { duration, ease: easeOut });
    }
  }

  function commit(index: number) {
    onChange(wrap(index, size));
  }

  function choose(index: number, duration: number) {
    moveTo(index, duration);
    commit(index);
  }

  const synchronize = useEffectEvent(() => {
    const previous = wrap(target.current, size);
    if (previous !== value) {
      const center = Math.round(position.get());
      const distance = wrap(value - center + size / 2, size) - size / 2;
      wheelRemainder.current = 0;
      moveTo(center + distance, 0.24);
    } else if (reduced && !drag.current) {
      moveTo(target.current, 0);
    }
  });

  useLayoutEffect(() => {
    synchronize();
  }, [position, value, reduced]);

  const scroll = useEffectEvent((event: WheelEvent) => {
    if (event.ctrlKey || drag.current || !event.deltaY) return;
    event.preventDefault();
    const delta = event.deltaY * (wheelScale[event.deltaMode] ?? wheelScale[0]);
    wheelRemainder.current += Math.max(-12, Math.min(12, delta));
    const steps = Math.trunc(wheelRemainder.current);
    wheelRemainder.current -= steps;
    target.current += steps;
    if (reduced) {
      if (steps) moveTo(target.current, 0);
    } else {
      lastWheelInput.current = performance.now();
      if (wheelFrame.current === null) {
        animation.current?.stop();
        let previousTime = lastWheelInput.current;
        const advance = (now: number) => {
          const elapsed = Math.max(0, now - previousTime);
          previousTime = now;
          const tracking = now - lastWheelInput.current < wheelIdle;
          // Follow partial trackpad deltas while scrolling, then settle on a whole row.
          const destination = target.current + (tracking ? wheelRemainder.current : 0);
          const current = position.get();
          const remaining = destination - current;
          const settled = Math.abs(remaining) < 0.02;
          position.set(
            settled ? destination : current + remaining * (1 - Math.exp(-elapsed / wheelResponse)),
          );
          wheelFrame.current = !tracking && settled ? null : requestAnimationFrame(advance);
        };
        wheelFrame.current = requestAnimationFrame(advance);
      }
    }
    if (steps) commit(target.current);
  });

  useEffect(() => {
    const node = root.current;
    if (!node) return;
    const wheel = (event: WheelEvent) => scroll(event);
    node.addEventListener('wheel', wheel, { passive: false });
    return () => {
      node.removeEventListener('wheel', wheel);
      stopWheel();
      animation.current?.stop();
    };
  }, []);

  function startDrag(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || drag.current) return;
    wheelRemainder.current = 0;
    typing.current.digits = '';
    stopWheel();
    animation.current?.stop();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      id: event.pointerId,
      pointerStart: event.clientY,
      positionStart: position.get(),
      lastY: event.clientY,
      lastTime: event.timeStamp,
      velocity: 0,
      moved: false,
    };
  }

  function dragWheel(event: PointerEvent<HTMLDivElement>) {
    const active = drag.current;
    if (!active || active.id !== event.pointerId) return;
    const distance = active.pointerStart - event.clientY;
    active.moved ||= Math.abs(distance) >= 4;
    if (!active.moved) return;
    const elapsed = event.timeStamp - active.lastTime;
    if (elapsed > 0) active.velocity = (active.lastY - event.clientY) / elapsed;
    active.lastTime = event.timeStamp;
    active.lastY = event.clientY;
    position.set(active.positionStart + distance / rowSize);
  }

  function stopDrag(event: PointerEvent<HTMLDivElement>) {
    const active = drag.current;
    if (!active || active.id !== event.pointerId) return;
    drag.current = null;
    if (active.moved) {
      const momentum =
        event.timeStamp - active.lastTime < 90 ? (active.velocity * 80) / rowSize : 0;
      choose(Math.round(position.get() + Math.max(-5, Math.min(5, momentum))), 0.2);
    } else {
      const rect = event.currentTarget.getBoundingClientRect();
      const distance = (event.clientY - rect.top - rect.height / 2) / rowSize;
      choose(Math.round(position.get() + distance), 0.16);
    }
  }

  function cancelDrag(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = null;
    moveTo(target.current, 0.16);
  }

  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (!/^\d$/.test(event.key)) typing.current.digits = '';
    const index = target.current;
    const center = index - wrap(index, size);
    let next: number;
    switch (event.key) {
      case 'ArrowUp':
        next = index + 1;
        break;
      case 'ArrowDown':
        next = index - 1;
        break;
      case 'Home':
        next = center;
        break;
      case 'End':
        next = center + size - 1;
        break;
      case 'PageUp':
        next = index + 5;
        break;
      case 'PageDown':
        next = index - 5;
        break;
      default: {
        if (!/^\d$/.test(event.key) || event.ctrlKey || event.metaKey || event.altKey) return;
        const previous = typing.current;
        const digits =
          event.timeStamp - previous.at < 800 ? previous.digits + event.key : event.key;
        const accepted = Number(digits) < size ? digits : event.key;
        typing.current = { digits: accepted.length === 2 ? '' : accepted, at: event.timeStamp };
        next = center + Number(accepted);
      }
    }
    event.preventDefault();
    choose(next, 0);
  }

  return (
    <div
      className="time-picker-column"
      style={{ '--time-wheel-row-size': `${rowSize}px` } as CSSProperties}
    >
      <span className="time-picker-unit" aria-hidden="true">
        {heading}
      </span>
      <div
        ref={root}
        className="time-picker-wheel"
        role="spinbutton"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={size - 1}
        aria-valuenow={value}
        onPointerDown={startDrag}
        onPointerMove={dragWheel}
        onPointerUp={stopDrag}
        onPointerCancel={cancelDrag}
        onLostPointerCapture={cancelDrag}
        onKeyDown={keyboard}
      >
        <div className="time-picker-wheel-viewport" aria-hidden="true">
          <div className="time-picker-track" ref={track}>
            {rows}
          </div>
        </div>
      </div>
    </div>
  );
}
