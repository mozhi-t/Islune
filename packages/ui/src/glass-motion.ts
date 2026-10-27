type Spring = { value: number; velocity: number; target: number };
type MotionControl = {
  tick: (seconds: number) => boolean;
  reset: () => void;
  release: (pointerId: number, cancel: boolean) => void;
  move: (event: PointerEvent) => void;
  preferences: () => void;
};

/** Exact critically damped spring: re-targeting retains presentation and velocity. */
function step(spring: Spring, seconds: number, response: number, precision: number) {
  const omega = (2 * Math.PI) / response;
  const distance = spring.value - spring.target;
  const blend = spring.velocity + omega * distance;
  const decay = Math.exp(-omega * seconds);
  spring.value = spring.target + (distance + blend * seconds) * decay;
  spring.velocity = (spring.velocity - omega * blend * seconds) * decay;
  if (
    Math.abs(spring.value - spring.target) < precision &&
    Math.abs(spring.velocity) < precision * omega
  ) {
    spring.value = spring.target;
    spring.velocity = 0;
    return false;
  }
  return true;
}

/** One scheduler per document, including when a pointer crosses several controls. */
class MotionScheduler {
  readonly controls = new Set<MotionControl>();
  private readonly active = new Set<MotionControl>();
  private frame = 0;
  private lastTime = 0;
  private readonly media: MediaQueryList[];
  private readonly observer: MutationObserver;
  reduceMotion = false;
  reduceOptics = false;

  constructor(
    readonly document: Document,
    readonly window: Window,
  ) {
    this.media = [
      window.matchMedia('(prefers-reduced-motion: reduce)'),
      window.matchMedia('(prefers-reduced-transparency: reduce)'),
      window.matchMedia('(prefers-contrast: more)'),
      window.matchMedia('(forced-colors: active)'),
    ];
    this.media.forEach((query) => query.addEventListener('change', this.readPreferences));
    this.observer = new MutationObserver(this.readPreferences);
    this.observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    });
    window.addEventListener('blur', this.reset);
    window.addEventListener('pointerup', this.release, { capture: true, passive: true });
    window.addEventListener('pointercancel', this.cancel, { capture: true, passive: true });
    window.addEventListener('pointermove', this.move, { capture: true, passive: true });
    document.addEventListener('visibilitychange', this.visibility);
    this.readPreferences();
  }

  private readPreferences = () => {
    const classes = this.document.documentElement.classList;
    this.reduceMotion = this.media[0]!.matches || classes.contains('reduce-motion');
    this.reduceOptics =
      this.media[1]!.matches ||
      this.media[2]!.matches ||
      this.media[3]!.matches ||
      classes.contains('reduce-transparency') ||
      classes.contains('high-contrast');
    this.controls.forEach((control) => control.preferences());
  };

  private reset = () => {
    this.controls.forEach((control) => control.reset());
  };

  private visibility = () => {
    if (this.document.hidden) this.reset();
  };

  private release = (event: PointerEvent) => {
    this.controls.forEach((control) => control.release(event.pointerId, false));
  };

  private cancel = (event: PointerEvent) => {
    this.controls.forEach((control) => control.release(event.pointerId, true));
  };

  private move = (event: PointerEvent) => {
    this.controls.forEach((control) => control.move(event));
  };

  wake(control: MotionControl) {
    this.active.add(control);
    if (!this.frame) {
      this.lastTime = this.window.performance.now();
      this.frame = this.window.requestAnimationFrame(this.tick);
    }
  }

  stop(control: MotionControl) {
    this.active.delete(control);
    if (!this.active.size && this.frame) {
      this.window.cancelAnimationFrame(this.frame);
      this.frame = 0;
    }
  }

  private tick = (time: number) => {
    this.frame = 0;
    const seconds = Math.max(0, (time - this.lastTime) / 1000);
    this.lastTime = time;
    this.active.forEach((control) => {
      if (!control.tick(seconds)) this.active.delete(control);
    });
    if (this.active.size) this.frame = this.window.requestAnimationFrame(this.tick);
  };

  dispose() {
    this.media.forEach((query) => query.removeEventListener('change', this.readPreferences));
    this.observer.disconnect();
    this.window.removeEventListener('blur', this.reset);
    this.window.removeEventListener('pointerup', this.release, true);
    this.window.removeEventListener('pointercancel', this.cancel, true);
    this.window.removeEventListener('pointermove', this.move, true);
    this.document.removeEventListener('visibilitychange', this.visibility);
    if (this.frame) this.window.cancelAnimationFrame(this.frame);
  }
}

const schedulers = new WeakMap<Document, MotionScheduler>();

/**
 * Native activation and keyboard behavior stay immediate. data-glass-drag opts
 * navigation into pointer capture and suppresses clicks after a resisted pull.
 * The host owns a direct child [data-glass-sheen] optical layer.
 */
export function attachGlassMotion(element: HTMLElement): () => void {
  const document = element.ownerDocument;
  const window = document.defaultView;
  if (!window) return () => {};
  let scheduler = schedulers.get(document);
  if (!scheduler) {
    scheduler = new MotionScheduler(document, window);
    schedulers.set(document, scheduler);
  }
  const driver = scheduler;
  const sheen = element.querySelector<HTMLElement>(':scope > [data-glass-sheen]');
  const original = {
    transform: element.style.transform,
    sheenTransform: sheen?.style.transform ?? '',
    sheenOpacity: sheen?.style.opacity ?? '',
    lightX: sheen?.style.getPropertyValue('--glass-light-x') ?? '',
    lightY: sheen?.style.getPropertyValue('--glass-light-y') ?? '',
    lightRadius: sheen?.style.getPropertyValue('--glass-light-radius') ?? '',
    attribute: element.getAttribute('data-glass-motion'),
  };
  const scale: Spring = { value: 1, velocity: 0, target: 1 };
  const x: Spring = { value: 0, velocity: 0, target: 0 };
  const y: Spring = { value: 0, velocity: 0, target: 0 };
  const light: Spring = { value: 0, velocity: 0, target: 0 };
  const dragX: Spring = { value: 0, velocity: 0, target: 0 };
  const dragY: Spring = { value: 0, velocity: 0, target: 0 };
  let pointerId: number | null = null;
  let originX = 0;
  let originY = 0;
  let lightSize = 48;
  let disposed = false;
  let dragging = false;
  let suppressPointerClick = false;
  const captureDrag = element.hasAttribute('data-glass-drag');
  const disabled = () =>
    element.matches(':disabled') || element.getAttribute('aria-disabled') === 'true';
  const permitted = () => !disposed && !document.hidden && !disabled();
  const optical = () => !!sheen && !driver.reduceOptics;

  function restore() {
    element.style.transform = original.transform;
    if (sheen) {
      sheen.style.transform = original.sheenTransform;
      sheen.style.opacity = original.sheenOpacity;
      for (const [property, value] of [
        ['--glass-light-x', original.lightX],
        ['--glass-light-y', original.lightY],
        ['--glass-light-radius', original.lightRadius],
      ] as const) {
        if (value) sheen.style.setProperty(property, value);
        else sheen.style.removeProperty(property);
      }
    }
  }

  function reset() {
    const id = pointerId;
    if (dragging) suppressPointerClick = true;
    pointerId = null;
    dragging = false;
    delete element.dataset.dragging;
    if (captureDrag && id !== null && element.hasPointerCapture(id))
      element.releasePointerCapture(id);
    delete element.dataset.glassPressed;
    [scale, x, y, light, dragX, dragY].forEach((spring, index) => {
      spring.value = spring.target = index === 0 ? 1 : 0;
      spring.velocity = 0;
    });
    restore();
    driver.stop(control);
  }

  function paint() {
    const distance = Math.hypot(dragX.value, dragY.value);
    const stretch = Math.min(0.025, distance / 100);
    const horizontal = distance ? Math.abs(dragX.value) / distance : 0;
    const sx = scale.value * (1 + stretch * horizontal);
    const sy = scale.value * (1 + stretch * (1 - horizontal));
    element.style.transform =
      scale.value === 1 && distance === 0
        ? original.transform
        : `${original.transform === 'none' ? '' : original.transform} translate3d(${dragX.value.toFixed(3)}px, ${dragY.value.toFixed(3)}px, 0) scale(${sx.toFixed(5)}, ${sy.toFixed(5)})`.trim();
    if (sheen) {
      // Move the focal point inside a fixed lens instead of shifting its whole
      // highlight layer, which clips the light and makes the edge appear to move.
      sheen.style.setProperty('--glass-light-x', `${x.value.toFixed(2)}px`);
      sheen.style.setProperty('--glass-light-y', `${y.value.toFixed(2)}px`);
      sheen.style.setProperty(
        '--glass-light-radius',
        `${(lightSize * (0.45 + 0.9 * light.value)).toFixed(2)}px`,
      );
      sheen.style.opacity = optical() ? light.value.toFixed(3) : '0';
    }
  }

  function track(event: PointerEvent) {
    if (!optical()) return;
    // Geometry is read on input, never inside the animation frame loop.
    const bounds = element.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const relativeX = Math.max(
      -1,
      Math.min(1, ((event.clientX - bounds.left) / bounds.width - 0.5) * 2),
    );
    const relativeY = Math.max(
      -1,
      Math.min(1, ((event.clientY - bounds.top) / bounds.height - 0.5) * 2),
    );
    x.target = (relativeX * element.offsetWidth) / 2;
    y.target = (relativeY * element.offsetHeight) / 2;
  }

  const control: MotionControl = {
    reset,
    release(id, cancel) {
      if (pointerId !== id) return;
      if (cancel || !permitted()) return reset();
      if (dragging) suppressPointerClick = true;
      pointerId = null;
      dragging = false;
      delete element.dataset.dragging;
      if (captureDrag && element.hasPointerCapture(id)) element.releasePointerCapture(id);
      delete element.dataset.glassPressed;
      scale.target = 1;
      light.target = x.target = y.target = dragX.target = dragY.target = 0;
      if (driver.reduceMotion) return reset();
      driver.wake(control);
    },
    move(event) {
      if (pointerId !== event.pointerId || !permitted()) return;
      if (captureDrag && Math.hypot(event.clientX - originX, event.clientY - originY) > 6) {
        dragging = true;
        element.dataset.dragging = 'true';
      }
      track(event);
      // Floating actions own their directional deformation on an outer wrapper.
      // Ordinary buttons get a small resisted pull without changing native clicks.
      if (!driver.reduceMotion && !element.classList.contains('floating-action-circle')) {
        const limit = captureDrag ? 1 : 3;
        dragX.target = limit * Math.tanh((event.clientX - originX) / 48);
        dragY.target = limit * Math.tanh((event.clientY - originY) / 48);
      }
      if (driver.reduceMotion) {
        x.value = x.target;
        y.value = y.target;
        paint();
      } else driver.wake(control);
    },
    preferences() {
      if (!permitted()) return reset();
      if (driver.reduceMotion) {
        driver.stop(control);
        [scale, x, y, dragX, dragY].forEach((spring, index) => {
          spring.value = spring.target = index === 0 ? 1 : 0;
          spring.velocity = 0;
        });
        light.value = light.target = pointerId !== null && optical() ? 1 : 0;
        light.velocity = 0;
        paint();
      } else if (pointerId !== null) {
        scale.target = 1 + 4 / Math.max(38, element.offsetHeight);
        light.target = optical() ? 1 : 0;
        driver.wake(control);
      }
    },
    tick(seconds) {
      if (!element.isConnected || !permitted()) {
        reset();
        return false;
      }
      const scaleMoving = step(scale, seconds, 0.3, 0.00015);
      const xMoving = step(x, seconds, 0.3, 0.025);
      const yMoving = step(y, seconds, 0.3, 0.025);
      const lightMoving = step(light, seconds, 0.3, 0.003);
      const dragXMoving = step(dragX, seconds, 0.3, 0.025);
      const dragYMoving = step(dragY, seconds, 0.3, 0.025);
      paint();
      if (!scaleMoving && !xMoving && !yMoving && !lightMoving && !dragXMoving && !dragYMoving) {
        if (pointerId === null) restore();
        return false;
      }
      return true;
    },
  };

  const down = (event: PointerEvent) => {
    if (!permitted() || event.button !== 0 || !event.isPrimary || pointerId !== null) return;
    pointerId = event.pointerId;
    dragging = false;
    suppressPointerClick = false;
    originX = event.clientX;
    originY = event.clientY;
    lightSize = element.offsetHeight;
    element.dataset.glassPressed = 'true';
    if (captureDrag) element.setPointerCapture(event.pointerId);
    scale.target = driver.reduceMotion ? 1 : 1 + 4 / Math.max(38, element.offsetHeight);
    if (optical()) {
      track(event);
      light.target = 1;
    }
    if (driver.reduceMotion) control.preferences();
    else driver.wake(control);
  };
  const click = (event: MouseEvent) => {
    if (event.detail > 0 && suppressPointerClick) {
      suppressPointerClick = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  };
  const lostCapture = () => {
    if (pointerId !== null) reset();
  };
  const disabledObserver = new MutationObserver(() => {
    if (disabled()) reset();
  });
  disabledObserver.observe(element, {
    attributes: true,
    attributeFilter: ['disabled', 'aria-disabled'],
  });
  driver.controls.add(control);
  element.setAttribute('data-glass-motion', '');
  element.addEventListener('pointerdown', down, { passive: true });
  element.addEventListener('blur', reset);
  if (captureDrag) {
    element.addEventListener('click', click, true);
    element.addEventListener('lostpointercapture', lostCapture);
  }

  return () => {
    if (disposed) return;
    disposed = true;
    reset();
    disabledObserver.disconnect();
    element.removeEventListener('pointerdown', down);
    element.removeEventListener('blur', reset);
    element.removeEventListener('click', click, true);
    element.removeEventListener('lostpointercapture', lostCapture);
    if (original.attribute === null) element.removeAttribute('data-glass-motion');
    else element.setAttribute('data-glass-motion', original.attribute);
    driver.controls.delete(control);
    if (!driver.controls.size) {
      driver.dispose();
      schedulers.delete(document);
    }
  };
}
