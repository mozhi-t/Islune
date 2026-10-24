/*
 * Press-state and gesture parameters adapted from AndroidLiquidGlass.
 * Copyright 2025 Kyant. Licensed under the Apache License, Version 2.0.
 * See ../third-party/AndroidLiquidGlass-LICENSE.txt and NOTICE.txt.
 * Native input semantics and the DOM implementation are Islune's work.
 */
import {
  forwardRef,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  type InputHTMLAttributes,
} from 'react';
import { animate, motionValue } from 'motion';
import './controls.css';

type NativeInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>;
const clamp = (value: number) => Math.max(0, Math.min(1, value));
const limit = (value: number, max: number) => Math.max(-max, Math.min(max, value));
// Pressure and shape use separate springs, as in the reference implementation.
const pressureSpring = { type: 'spring' as const, stiffness: 1000, damping: 63.2456, mass: 1 };
const scaleXSpring = { type: 'spring' as const, stiffness: 250, damping: 18.9737, mass: 1 };
const scaleYSpring = { type: 'spring' as const, stiffness: 250, damping: 22.1359, mass: 1 };
const velocitySpring = { type: 'spring' as const, stiffness: 300, damping: 17.3205, mass: 1 };

function reducedMotion(element: HTMLElement) {
  return (
    element.ownerDocument.documentElement.classList.contains('reduce-motion') ||
    element.ownerDocument.defaultView?.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function watchControlLifecycle(element: HTMLElement, reduce: () => void, deactivate: () => void) {
  const document = element.ownerDocument;
  const window = document.defaultView;
  const media = window?.matchMedia('(prefers-reduced-motion: reduce)');
  const preferences = () => {
    if (reducedMotion(element)) reduce();
  };
  const visibility = () => {
    if (document.hidden) deactivate();
  };
  const observer = new MutationObserver(preferences);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  media?.addEventListener('change', preferences);
  window?.addEventListener('blur', deactivate);
  document.addEventListener('visibilitychange', visibility);
  preferences();
  return () => {
    observer.disconnect();
    media?.removeEventListener('change', preferences);
    window?.removeEventListener('blur', deactivate);
    document.removeEventListener('visibilitychange', visibility);
  };
}

/** Sends pressure to the optical renderer, which changes the lens itself. */
function controlMotion(
  host: HTMLElement,
  thumb: HTMLElement,
  velocityDivisor: number,
  pressureChanged: (progress: number) => void,
  shapeChanged: (x: number, y: number) => void,
) {
  const pressure = motionValue(0);
  const scaleX = motionValue(1);
  const scaleY = motionValue(1);
  const velocity = motionValue(0);
  let pressureAnimation: ReturnType<typeof animate> | undefined;
  let xAnimation: ReturnType<typeof animate> | undefined;
  let yAnimation: ReturnType<typeof animate> | undefined;
  let velocityAnimation: ReturnType<typeof animate> | undefined;
  let presentationFrame = 0;
  let presentationGeneration = 0;
  let presentationSubscription: (() => void) | undefined;
  function writeShape() {
    const speed = velocity.get() / velocityDivisor;
    const x = scaleX.get() / (1 - limit(speed * 0.75, 0.2));
    const y = scaleY.get() * (1 - limit(speed * 0.25, 0.2));
    thumb.style.transform = `scale(${x}, ${y})`;
    shapeChanged(x, y);
  }
  function writePressure(value: number) {
    const progress = clamp(value);
    host.style.setProperty('--control-press', String(progress));
    thumb.style.setProperty('--control-press', String(progress));
    thumb.dataset.controlActive = String(progress > 0.001);
    pressureChanged(progress);
    thumb.dispatchEvent(new CustomEvent('liquid-control-pressure', { detail: { progress } }));
  }
  const unsubscribe = [
    pressure.on('change', writePressure),
    scaleX.on('change', writeShape),
    scaleY.on('change', writeShape),
    velocity.on('change', writeShape),
  ];
  writePressure(0);
  writeShape();
  function stop() {
    pressureAnimation?.stop();
    xAnimation?.stop();
    yAnimation?.stop();
    velocityAnimation?.stop();
  }
  function cancelPresentation() {
    presentationGeneration++;
    cancelAnimationFrame(presentationFrame);
    presentationFrame = 0;
    presentationSubscription?.();
    presentationSubscription = undefined;
  }
  function reset() {
    cancelPresentation();
    stop();
    host.dataset.pressed = 'false';
    pressure.jump(0);
    scaleX.jump(1);
    scaleY.jump(1);
    velocity.jump(0);
    writePressure(0);
    writeShape();
  }
  function press(pressed: boolean) {
    cancelPresentation();
    stop();
    host.dataset.pressed = String(pressed);
    if (host.ownerDocument.hidden) {
      reset();
      return;
    }
    if (reducedMotion(host)) {
      // Reduce travel and elasticity, not the immediate acknowledgement of a hold.
      pressure.jump(pressed ? 1 : 0);
      scaleX.jump(1);
      scaleY.jump(1);
      velocity.jump(0);
      writePressure(pressed ? 1 : 0);
      writeShape();
      return;
    }
    pressureAnimation = animate(pressure, pressed ? 1 : 0, pressureSpring);
    xAnimation = animate(scaleX, pressed ? 1.5 : 1, scaleXSpring);
    yAnimation = animate(scaleY, pressed ? 1.5 : 1, scaleYSpring);
    if (!pressed) velocityAnimation = animate(velocity, 0, velocitySpring);
  }
  host.dataset.pressed = 'false';
  return {
    press,
    releaseAfterPresentation(
      ready: () => boolean = () => true,
      subscribeReady?: (changed: () => void) => () => void,
    ) {
      cancelPresentation();
      if (reducedMotion(host) || host.ownerDocument.hidden) {
        press(false);
        return;
      }
      const generation = presentationGeneration;
      // A very fast native click can finish before the first paint. Let its
      // already-running pressure spring become perceptible before reversing;
      // input events and value commits still finish synchronously on release.
      presentationFrame = requestAnimationFrame(() => {
        presentationFrame = 0;
        if (generation !== presentationGeneration) return;
        const finish = () => {
          if (generation !== presentationGeneration || pressure.get() < 0.2 || !ready()) return;
          press(false);
        };
        const stopPressure = pressure.on('change', finish);
        const stopReady = subscribeReady?.(finish);
        presentationSubscription = () => {
          stopPressure();
          stopReady?.();
        };
        finish();
      });
    },
    velocity(value: number) {
      if (reducedMotion(host)) return;
      velocityAnimation?.stop();
      velocityAnimation = animate(velocity, limit(value, 50), velocitySpring);
    },
    light(event: PointerEvent) {
      const bounds = thumb.getBoundingClientRect();
      thumb.style.setProperty(
        '--control-light-x',
        `${clamp((event.clientX - bounds.left) / bounds.width) * 100}%`,
      );
      thumb.style.setProperty(
        '--control-light-y',
        `${clamp((event.clientY - bounds.top) / bounds.height) * 100}%`,
      );
    },
    reset,
    destroy() {
      cancelPresentation();
      stop();
      unsubscribe.forEach((unsubscribe) => unsubscribe());
    },
  };
}

/** Native checkbox activation remains responsible for form and keyboard events. */
export const GlassSwitch = forwardRef<HTMLInputElement, NativeInputProps>(function GlassSwitch(
  { className = '', ...props },
  forwardedRef,
) {
  const root = useRef<HTMLSpanElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const synchronize = useRef<() => void>(() => {});
  useImperativeHandle(forwardedRef, () => input.current!, []);

  useLayoutEffect(() => {
    const host = root.current!;
    const field = input.current!;
    const thumb = host.querySelector<HTMLElement>('.glass-switch__thumb')!;
    const placement = host.querySelector<HTMLElement>('.glass-switch__thumb-position')!;
    const fill = host.querySelector<HTMLElement>('.glass-switch__fill')!;
    const sceneTrack = thumb.querySelector<HTMLElement>('.control-lens-track')!;
    const sceneFill = thumb.querySelector<HTMLElement>('.control-lens-fill')!;
    const position = motionValue(field.checked ? 1 : 0);
    let direction = getComputedStyle(host).direction === 'rtl' ? -1 : 1;
    let pressure = 0;
    let shapeX = 1;
    let shapeY = 1;
    function writeScene() {
      // The reference combines the backdrop with a scaled copy of the track.
      // Scaling about the moving thumb's center leaves a refractable boundary
      // inside the clear lens, rather than a flat green block underneath it.
      const scaleX = (2 / 3 + pressure / 12) / shapeX;
      const scaleY = (pressure * 0.75) / shapeY;
      const thumbLeft = direction === 1 ? 2 + position.get() * 20 : 22 - position.get() * 20;
      sceneTrack.style.transform = `translate(${20 - scaleX * (thumbLeft + 20)}px, ${12 - scaleY * 14}px) scale(${scaleX}, ${scaleY})`;
      sceneFill.style.opacity = String(clamp(position.get()));
    }
    const motion = controlMotion(
      host,
      thumb,
      50,
      (value) => {
        pressure = value;
        writeScene();
      },
      (x, y) => {
        shapeX = x;
        shapeY = y;
        writeScene();
      },
    );
    let positionAnimation: ReturnType<typeof animate> | undefined;
    let positionTarget = position.get();
    let releaseFrame = 0;
    let releaseGeneration = 0;
    let releaseSubscription: (() => void) | undefined;
    let pointer: {
      id: number;
      x: number;
      value: number;
      moved: boolean;
      lastX: number;
      lastTime: number;
    } | null = null;
    let suppressPointerClick = false;
    let activating = false;
    const dispose = new AbortController();
    const listen = { signal: dispose.signal };
    function writePosition(value: number) {
      placement.style.transform = `translateX(${value * 20 * direction}px)`;
      fill.style.opacity = String(clamp(value));
      host.style.setProperty('--switch-progress', String(clamp(value)));
      writeScene();
    }
    const write = position.on('change', writePosition);
    writePosition(position.get());
    function stopRelease() {
      releaseGeneration++;
      cancelAnimationFrame(releaseFrame);
      releaseFrame = 0;
      releaseSubscription?.();
      releaseSubscription = undefined;
    }
    function releaseAfterTravel() {
      stopRelease();
      if (reducedMotion(host)) {
        settle();
        motion.press(false);
        return;
      }
      const generation = releaseGeneration;
      // Let the native click choose its destination first. A short tap still
      // exposes the lens while the thumb travels; a fresh press can interrupt it.
      releaseFrame = requestAnimationFrame(() => {
        releaseFrame = 0;
        if (pointer || generation !== releaseGeneration) return;
        settle();
        const finish = () => {
          if (generation !== releaseGeneration || pointer) return;
          if (Math.abs(position.get() - positionTarget) >= 0.025) return;
          stopRelease();
          // A controlled Settings input can briefly restore the old checked
          // value before its optimistic cache update reaches React. Position
          // alone is therefore not proof that a tap has ever been presented.
          // Require visible pressure as well, and keep watching the destination
          // if a later render retargets the thumb during this handoff.
          motion.releaseAfterPresentation(
            () => !pointer && Math.abs(position.get() - positionTarget) < 0.025,
            (changed) => position.on('change', changed),
          );
        };
        releaseSubscription = position.on('change', finish);
        finish();
      });
    }
    function settle() {
      if (pointer) return;
      direction = getComputedStyle(host).direction === 'rtl' ? -1 : 1;
      positionAnimation?.stop();
      const target = field.checked ? 1 : 0;
      positionTarget = target;
      if (reducedMotion(host) || host.ownerDocument.hidden || position.get() === target) {
        position.jump(target);
        writePosition(target);
      } else positionAnimation = animate(position, target, pressureSpring);
    }
    function release(cancelled: boolean) {
      if (!pointer) return;
      const { id, moved } = pointer;
      pointer = null;
      delete host.dataset.dragging;
      if (moved) {
        const next = position.get() >= 0.5;
        if (!cancelled && next !== field.checked) {
          activating = true;
          field.click();
          activating = false;
        }
        suppressPointerClick = true;
      }
      if (field.hasPointerCapture(id)) field.releasePointerCapture(id);
      settle();
      if (cancelled) motion.press(false);
      else releaseAfterTravel();
    }
    function reset() {
      const id = pointer?.id;
      if (pointer) suppressPointerClick = true;
      pointer = null;
      delete host.dataset.dragging;
      stopRelease();
      positionAnimation?.stop();
      motion.reset();
      position.jump(field.checked ? 1 : 0);
      writePosition(position.get());
      if (id !== undefined && field.hasPointerCapture(id)) field.releasePointerCapture(id);
    }
    const stopLifecycle = watchControlLifecycle(
      host,
      () => {
        stopRelease();
        positionAnimation?.stop();
        motion.press(pointer !== null);
        // Preserve a held pointer and its grab offset when the preference changes.
        if (!pointer) settle();
      },
      reset,
    );
    synchronize.current = () => {
      if (field.disabled) reset();
      settle();
    };
    field.addEventListener('change', settle, listen);
    field.addEventListener(
      'pointerdown',
      (event) => {
        if (field.disabled || event.button !== 0 || !event.isPrimary) return;
        suppressPointerClick = false;
        stopRelease();
        positionAnimation?.stop();
        direction = getComputedStyle(host).direction === 'rtl' ? -1 : 1;
        pointer = {
          id: event.pointerId,
          x: event.clientX,
          value: position.get(),
          moved: false,
          lastX: event.clientX,
          lastTime: event.timeStamp,
        };
        field.setPointerCapture(event.pointerId);
        motion.light(event);
        motion.press(true);
      },
      listen,
    );
    field.addEventListener(
      'pointermove',
      (event) => {
        if (!pointer || pointer.id !== event.pointerId) return;
        motion.light(event);
        const delta = (event.clientX - pointer.x) * direction;
        if (Math.abs(delta) > 4) pointer.moved = true;
        if (!pointer.moved) return;
        host.dataset.dragging = 'true';
        const elapsed = Math.max(8, event.timeStamp - pointer.lastTime);
        motion.velocity(((event.clientX - pointer.lastX) * direction * 1000) / elapsed / 20);
        pointer.lastX = event.clientX;
        pointer.lastTime = event.timeStamp;
        position.jump(clamp(pointer.value + delta / 20));
      },
      listen,
    );
    field.addEventListener('pointerup', () => release(false), listen);
    field.addEventListener('pointercancel', () => release(true), listen);
    field.addEventListener('lostpointercapture', () => release(true), listen);
    field.addEventListener('blur', () => release(true), listen);
    field.addEventListener('keydown', () => (suppressPointerClick = false), listen);
    field.addEventListener(
      'click',
      (event) => {
        if (suppressPointerClick && !activating && event.detail > 0) {
          event.preventDefault();
          event.stopPropagation();
          suppressPointerClick = false;
        }
      },
      { ...listen, capture: true },
    );
    field.form?.addEventListener('reset', () => queueMicrotask(settle), listen);
    return () => {
      dispose.abort();
      stopLifecycle();
      stopRelease();
      positionAnimation?.stop();
      motion.destroy();
      write();
      synchronize.current = () => {};
    };
  }, []);
  useLayoutEffect(() => synchronize.current());

  return (
    <span ref={root} className="glass-switch">
      <input
        {...props}
        ref={input}
        type="checkbox"
        role="switch"
        className={`glass-switch__input ${className}`}
      />
      <span className="glass-switch__track" aria-hidden="true">
        <span className="glass-switch__fill" />
      </span>
      <span className="glass-switch__thumb-position" aria-hidden="true">
        <span className="glass-switch__thumb" data-control-active="false">
          <span className="control-lens-scene">
            <span className="control-lens-track">
              <span className="control-lens-fill" />
            </span>
          </span>
        </span>
      </span>
    </span>
  );
});

export interface GlassSliderProps extends NativeInputProps {
  /** Pointer release, adjusted-key release and focus exit commit the latest value once. */
  onValueCommit?: (value: number) => void;
}

/** Range input keeps native min/max/step, keyboard, form and pointer semantics. */
export const GlassSlider = forwardRef<HTMLInputElement, GlassSliderProps>(function GlassSlider(
  { className = '', onValueCommit, ...props },
  forwardedRef,
) {
  const root = useRef<HTMLSpanElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const commitCallback = useRef(onValueCommit);
  commitCallback.current = onValueCommit;
  const synchronize = useRef<() => void>(() => {});
  useImperativeHandle(forwardedRef, () => input.current!, []);

  useLayoutEffect(() => {
    const host = root.current!;
    const field = input.current!;
    const thumb = host.querySelector<HTMLElement>('.glass-slider__thumb')!;
    const placement = host.querySelector<HTMLElement>('.glass-slider__thumb-position')!;
    const fill = host.querySelector<HTMLElement>('.glass-slider__fill')!;
    const sceneTrack = thumb.querySelector<HTMLElement>('.control-lens-track')!;
    const sceneFill = thumb.querySelector<HTMLElement>('.control-lens-fill')!;
    let pressure = 0;
    let shapeX = 1;
    let shapeY = 1;
    let travel = Math.max(0, host.clientWidth - 40);
    let direction = getComputedStyle(host).direction === 'rtl' ? -1 : 1;
    function fraction() {
      const min = Number(field.min || 0);
      const max = Number(field.max || 100);
      return max > min ? clamp((field.valueAsNumber - min) / (max - min)) : 0;
    }
    function writeScene() {
      const progress = fraction();
      const thumbLeft = travel * (direction === 1 ? progress : 1 - progress);
      const scaleX = (2 / 3 + pressure / 3) / shapeX;
      const scaleY = pressure / shapeY;
      sceneTrack.style.width = `${travel}px`;
      sceneTrack.style.transform = `translate(${20 - scaleX * thumbLeft}px, ${12 - scaleY * 3}px) scale(${scaleX}, ${scaleY})`;
      sceneFill.style.transform = `scaleX(${progress})`;
    }
    const motion = controlMotion(
      host,
      thumb,
      10,
      (value) => {
        pressure = value;
        writeScene();
      },
      (x, y) => {
        shapeX = x;
        shapeY = y;
        writeScene();
      },
    );
    let lastCommitted = field.valueAsNumber;
    let interacting = false;
    let pointer: { id: number; lastValue: number; lastTime: number; grabbed: boolean } | null =
      null;
    const dispose = new AbortController();
    const listen = { signal: dispose.signal };
    function sync() {
      const progress = fraction();
      direction = getComputedStyle(host).direction === 'rtl' ? -1 : 1;
      travel = Math.max(0, host.clientWidth - 40);
      placement.style.transform = `translateX(${progress * travel * direction}px)`;
      fill.style.transform = `scaleX(${progress})`;
      host.style.setProperty('--slider-progress', String(progress));
      writeScene();
      if (!interacting) lastCommitted = field.valueAsNumber;
      if (field.disabled) {
        pointer = null;
        delete host.dataset.dragging;
        motion.reset();
      }
    }
    function commit(immediate = false) {
      const grabbed = pointer?.grabbed === true;
      pointer = null;
      delete host.dataset.dragging;
      if (immediate) motion.reset();
      else if (grabbed) motion.releaseAfterPresentation();
      else motion.press(false);
      interacting = false;
      if (field.disabled || !Number.isFinite(field.valueAsNumber)) return;
      const value = field.valueAsNumber;
      if (value === lastCommitted) return;
      lastCommitted = value;
      commitCallback.current?.(value);
    }
    synchronize.current = sync;
    sync();
    const resize = new ResizeObserver(sync);
    resize.observe(host);
    const stopLifecycle = watchControlLifecycle(
      host,
      () => motion.press(pointer?.grabbed === true),
      () => commit(true),
    );
    field.addEventListener(
      'input',
      (event) => {
        interacting = true;
        if (pointer?.grabbed) {
          const value = fraction();
          const elapsed = Math.max(8, event.timeStamp - pointer.lastTime);
          motion.velocity(((value - pointer.lastValue) * 1000) / elapsed);
          pointer.lastValue = value;
          pointer.lastTime = event.timeStamp;
          host.dataset.dragging = 'true';
        }
        sync();
      },
      listen,
    );
    field.addEventListener('change', sync, listen);
    field.addEventListener(
      'pointerdown',
      (event) => {
        if (field.disabled || event.button !== 0 || !event.isPrimary) return;
        interacting = true;
        const bounds = thumb.getBoundingClientRect();
        // Track clicks retain the native jump without engaging a pressed lens.
        const grabbed =
          event.clientX >= bounds.left &&
          event.clientX <= bounds.right &&
          event.clientY >= bounds.top - 12 &&
          event.clientY <= bounds.bottom + 12;
        pointer = {
          id: event.pointerId,
          lastValue: fraction(),
          lastTime: event.timeStamp,
          grabbed,
        };
        if (grabbed) {
          motion.light(event);
          motion.press(true);
        } else motion.reset();
      },
      listen,
    );
    field.addEventListener(
      'pointermove',
      (event) => {
        if (pointer?.grabbed && pointer.id === event.pointerId) motion.light(event);
      },
      listen,
    );
    field.addEventListener('pointerup', () => commit(), listen);
    field.addEventListener('pointercancel', () => commit(true), listen);
    field.addEventListener(
      'lostpointercapture',
      () => {
        if (pointer) commit(true);
      },
      listen,
    );
    field.addEventListener('blur', () => commit(true), listen);
    field.addEventListener(
      'keydown',
      (event) => {
        if (/^(Arrow|Home|End|Page)/.test(event.key)) interacting = true;
      },
      listen,
    );
    field.addEventListener(
      'keyup',
      (event) => {
        if (/^(Arrow|Home|End|Page)/.test(event.key)) commit();
      },
      listen,
    );
    field.form?.addEventListener(
      'reset',
      () =>
        queueMicrotask(() => {
          sync();
          lastCommitted = field.valueAsNumber;
        }),
      listen,
    );
    return () => {
      dispose.abort();
      resize.disconnect();
      stopLifecycle();
      motion.destroy();
      synchronize.current = () => {};
    };
  }, []);
  useLayoutEffect(() => synchronize.current());

  return (
    <span ref={root} className="glass-slider">
      <input {...props} ref={input} type="range" className={`glass-slider__input ${className}`} />
      <span className="glass-slider__track" aria-hidden="true">
        <span className="glass-slider__fill" />
      </span>
      <span className="glass-slider__thumb-position" aria-hidden="true">
        <span className="glass-slider__thumb" data-control-active="false">
          <span className="control-lens-scene">
            <span className="control-lens-track">
              <span className="control-lens-fill" />
            </span>
          </span>
        </span>
      </span>
    </span>
  );
});
