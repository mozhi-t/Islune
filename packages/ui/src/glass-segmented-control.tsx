import { useId, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { motionValue, springValue } from 'motion';
import { controlMotion, pressureSpring, watchControlLifecycle } from './controls';
import './glass-segmented-control.css';

// Match the existing glass-button response (0.3s), with critical damping.
// Travel can trail the pointer without slowing optical stretch recovery.
const travelOmega = (2 * Math.PI) / 0.3;
const travelSpring = {
  type: 'spring' as const,
  stiffness: travelOmega * travelOmega,
  damping: 2 * travelOmega,
  mass: 1,
};

export interface GlassSegmentOption {
  value: string;
  label: string;
  icon?: ReactNode;
  panelId?: string;
}
export interface GlassSegmentedControlProps {
  label: string;
  value: string;
  options: readonly GlassSegmentOption[];
  onValueChange: (value: string) => void;
  className?: string;
}

/** A captured drag previews the destination; only release commits navigation. */
export function GlassSegmentedControl({
  label,
  value,
  options,
  onValueChange,
  className = '',
}: GlassSegmentedControlProps) {
  const id = useId();
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef({ value, options, onValueChange });
  latest.current = { value, options, onValueChange };
  const control = useRef<{ sync: () => void; cancel: () => void } | null>(null);
  useLayoutEffect(() => {
    const element = host.current!;
    const indicator = element.querySelector<HTMLElement>('.glass-segmented__indicator')!;
    const surface = element.querySelector<HTMLElement>('.glass-segmented__surface')!;
    const thumb = element.querySelector<HTMLElement>('.glass-segmented__thumb')!;
    const labels = element.querySelector<HTMLElement>('.glass-segmented__labels')!;
    const destination = motionValue(0);
    const x = springValue(destination, travelSpring);
    const deformationPosition = springValue(destination, pressureSpring);
    let pendingSelection: number | null = null;
    let dragShape = false;
    let pressure = 0,
      shapeX = 1;
    let travel = 0,
      width = 0;
    let gesture: {
      pointer: number;
      offset: number;
      startX: number;
      moved: boolean;
    } | null = null;
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const reduced = () =>
      media.matches || document.documentElement.classList.contains('reduce-motion');
    const index = () =>
      Math.max(
        0,
        latest.current.options.findIndex((item) => item.value === latest.current.value),
      );
    const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
    const paint = () => {
      const p = clamp(pressure, 0, 1);
      const position = clamp(x.get(), 0, travel);
      indicator.style.transform = `translateX(${position}px)`;
      // Only one selected surface exists while a lens is presented, including
      // the release tail. A cloned old selection reads as a second shadow.
      indicator.style.opacity = gesture || p > 0.001 ? '0' : '1';
      surface.style.transform = `translateX(${position}px)`;
      // Opacity belongs to the actual optical surface. Putting it on the
      // positioning parent cuts off the background available to backdrop-filter.
      thumb.style.opacity = String(p);
      for (const [i, label] of [...labels.children].entries()) {
        const inside = Math.abs((i + 0.5) * width - position - width / 2) < (width * shapeX) / 2;
        (label as HTMLElement).style.color = (
          p > 0.001 ? inside : latest.current.options[i]?.value === latest.current.value
        )
          ? 'var(--accent, #086ad8)'
          : 'var(--text, #202124)';
      }
    };
    const optics = controlMotion(
      element,
      thumb,
      50,
      (value) => {
        pressure = value;
        paint();
      },
      (sx) => {
        shapeX = sx;
        paint();
      },
      { maxDeformation: 0.08, settleWithoutBounce: true },
    );
    const sync = () => {
      if (gesture) return;
      const target = index() * width;
      if (pendingSelection !== null || destination.get() !== target) {
        pendingSelection = null;
        dragShape = false;
        optics.reset();
        destination.jump(target);
        x.jump(target);
        deformationPosition.jump(target);
      }
      paint();
    };
    const release = (commit: boolean, immediate = false) => {
      const previous = gesture;
      if (!previous) return;
      gesture = null;
      element.dataset.pressed = 'false';
      const next = commit
        ? clamp(Math.round(destination.get() / Math.max(1, width)), 0, options.length - 1)
        : index();
      pendingSelection = commit ? next : null;
      dragShape = false;
      optics.velocity(0);
      const presented = () => {
        if (pendingSelection !== next) return;
        pendingSelection = null;
        if (latest.current.options[next]?.value !== latest.current.value)
          latest.current.onValueChange(latest.current.options[next]!.value);
      };
      if (immediate || reduced()) {
        destination.jump(next * width);
        x.jump(next * width);
        deformationPosition.jump(next * width);
        optics.reset();
        presented();
      } else {
        destination.set(next * width);
        optics.releaseAfterPresentation(
          () =>
            !gesture && Math.abs(x.get() - next * width) < 0.5 && Math.abs(x.getVelocity()) < 10,
          (changed) => x.on('change', changed),
          presented,
        );
      }
      if (element.hasPointerCapture(previous.pointer))
        element.releasePointerCapture(previous.pointer);
      if (commit)
        element
          .querySelectorAll<HTMLButtonElement>('[role="tab"]')
          [next]?.focus({ preventScroll: true });
      paint();
    };
    const cancel = () => {
      release(false, true);
      pendingSelection = null;
      dragShape = false;
      destination.jump(index() * width);
      x.jump(index() * width);
      deformationPosition.jump(index() * width);
      optics.reset();
      paint();
    };
    const down = (event: PointerEvent) => {
      if (event.button !== 0 || gesture) return;
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[role="tab"]');
      if (!button) return;
      const rect = element.getBoundingClientRect();
      const clicked = Number(button.dataset.index);
      pendingSelection = null;
      dragShape = false;
      x.stop();
      deformationPosition.stop();
      const local = event.clientX - rect.left - 4;
      const current = x.get();
      // Grabbing an in-flight lens preserves its actual presentation position.
      const alreadyInside = local >= current && local <= current + width;
      const target = alreadyInside ? current : clicked * width;
      destination.jump(current);
      x.jump(current);
      deformationPosition.jump(current);
      gesture = {
        pointer: event.pointerId,
        offset: local - target,
        startX: event.clientX,
        moved: false,
      };
      element.setPointerCapture(event.pointerId);
      element.dataset.pressed = 'true';
      optics.light(event);
      optics.press(true);
      optics.velocity(0, { immediate: true });
      destination.set(target);
      if (reduced()) {
        x.jump(target);
        deformationPosition.jump(target);
      }
      paint();
    };
    const move = (event: PointerEvent) => {
      if (gesture?.pointer !== event.pointerId) return;
      optics.light(event);
      // Match the switch's grab threshold. Ordinary hand jitter must not
      // restart the position and shape springs or resample the spectral rim.
      if (Math.abs(event.clientX - gesture.startX) > 4) gesture.moved = true;
      if (!gesture.moved) return;
      dragShape = true;
      const rect = element.getBoundingClientRect();
      const raw = event.clientX - rect.left - 4 - gesture.offset;
      const position = clamp(raw, 0, travel);
      // Preserve the same stable grab after a drag has stopped. Accumulate
      // subpixel input instead of rerasterizing a thin rim for every noise event.
      if (Math.abs(position - destination.get()) < 0.5) return;
      // Navigation is a horizontal rail, not a freely dragged glass button.
      destination.set(position);
      if (reduced()) {
        x.jump(position);
        deformationPosition.jump(position);
      }
      paint();
    };
    const up = (event: PointerEvent) => {
      if (gesture?.pointer !== event.pointerId) return;
      move(event);
      const rect = element.getBoundingClientRect();
      release(
        event.clientY >= rect.top - 24 &&
          event.clientY <= rect.bottom + 24 &&
          event.clientX >= rect.left - 24 &&
          event.clientX <= rect.right + 24,
      );
    };
    const cancelled = (event: PointerEvent) => {
      if (gesture?.pointer === event.pointerId) cancel();
    };
    const observer = new ResizeObserver(() => {
      cancel();
      width = Math.max(1, (element.clientWidth - 8) / options.length);
      travel = width * (options.length - 1);
      sync();
    });
    const stopLifecycle = watchControlLifecycle(
      element,
      () => {
        x.jump(destination.get());
        deformationPosition.jump(destination.get());
        optics.press(gesture !== null);
        if (!gesture) {
          const next = pendingSelection;
          pendingSelection = null;
          if (next !== null && latest.current.options[next]?.value !== latest.current.value)
            latest.current.onValueChange(latest.current.options[next]!.value);
          else sync();
        }
      },
      cancel,
    );
    const stop = x.on('change', paint);
    const stopDeformation = deformationPosition.on('change', () => {
      // Parallel followers share the pointer target. The faster follower keeps
      // stretch recovery prompt while travel has a perceptible, heavier lag.
      // A tap only expands and translates the lens; it adds no drag impulse.
      if (dragShape)
        optics.velocity(Math.abs(deformationPosition.getVelocity()) / Math.max(1, width), {
          immediate: true,
        });
    });
    // A spring's final snapped value can still report a tiny residual speed.
    const stopSettled = deformationPosition.on('animationComplete', () => {
      if (dragShape) optics.velocity(0, { immediate: true });
    });
    element.addEventListener('pointerdown', down);
    element.addEventListener('pointermove', move);
    element.addEventListener('pointerup', up);
    element.addEventListener('pointercancel', cancelled);
    element.addEventListener('lostpointercapture', cancelled);
    window.addEventListener('resize', cancel);
    observer.observe(element);
    control.current = { sync, cancel };
    return () => {
      cancel();
      stop();
      stopDeformation();
      stopSettled();
      x.destroy();
      deformationPosition.destroy();
      destination.destroy();
      optics.destroy();
      stopLifecycle();
      observer.disconnect();
      element.removeEventListener('pointerdown', down);
      element.removeEventListener('pointermove', move);
      element.removeEventListener('pointerup', up);
      element.removeEventListener('pointercancel', cancelled);
      element.removeEventListener('lostpointercapture', cancelled);
      window.removeEventListener('resize', cancel);
      control.current = null;
    };
  }, [options.length]);
  useLayoutEffect(() => control.current?.sync(), [value]);
  return (
    <div
      ref={host}
      className={`glass-segmented ${className}`}
      role="tablist"
      draggable={false}
      onDragStart={(event) => event.preventDefault()}
      aria-label={label}
      style={{ '--segment-count': options.length } as CSSProperties}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          control.current?.cancel();
          return;
        }
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        control.current?.cancel();
        const focused = (event.target as HTMLElement).closest<HTMLButtonElement>('[role="tab"]');
        const index = focused
          ? Number(focused.dataset.index)
          : options.findIndex((item) => item.value === value);
        const next =
          event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? options.length - 1
              : (index + (event.key === 'ArrowRight' ? 1 : -1) + options.length) % options.length;
        onValueChange(options[next]!.value);
        host.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
      }}
    >
      <span className="glass-segmented__rail glass-segmented__lens" aria-hidden="true" />
      <span className="glass-segmented__indicator" aria-hidden="true" />
      {options.map((option, index) => (
        <button
          key={option.value}
          id={`${id}-${option.value}`}
          type="button"
          draggable={false}
          role="tab"
          aria-label={option.label}
          data-index={index}
          aria-selected={option.value === value}
          aria-controls={option.panelId}
          tabIndex={option.value === value ? 0 : -1}
          onClick={(event) => {
            if (event.detail === 0) onValueChange(option.value);
          }}
        ></button>
      ))}
      <span className="glass-segmented__labels" aria-hidden="true">
        {options.map((option) => (
          <span key={option.value} data-selected={option.value === value}>
            {option.icon}
            {option.label}
          </span>
        ))}
      </span>
      <span className="glass-segmented__surface" aria-hidden="true">
        <span className="glass-segmented__thumb" data-control-active="false" />
      </span>
    </div>
  );
}
