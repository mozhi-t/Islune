import { spring } from 'motion';

type Axis = {
  value: number;
  velocity: number;
  at: number;
  start: number;
  generator: ReturnType<typeof spring>;
  done: boolean;
};
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const smooth = (value: number) => {
  const x = clamp(value);
  return x * x * (3 - 2 * x);
};

function axis(
  value: number,
  target: number,
  now: number,
  duration: number,
  velocity = 0,
  bounce = 0.2,
): Axis {
  return {
    value,
    velocity,
    at: now,
    start: now,
    done: false,
    generator: spring({ keyframes: [value, target], duration, bounce, velocity }),
  };
}
function sample(track: Axis, now: number) {
  const state = track.generator.next(Math.max(0, now - track.start));
  const seconds = (now - track.at) / 1000;
  track.velocity = state.done
    ? 0
    : seconds > 0
      ? (state.value - track.value) / seconds
      : track.velocity;
  track.value = state.value;
  track.at = now;
  track.done = state.done;
}

/** One material changes shape; content never scales with it or reflows per frame. */
export function installDialogMotion(
  shell: HTMLElement,
  elements?: { lens: HTMLElement; interior: HTMLElement },
) {
  const lens = elements?.lens ?? shell.querySelector<HTMLElement>(':scope > .dialog-lens')!;
  const interior =
    elements?.interior ?? shell.querySelector<HTMLElement>(':scope > .dialog-interior')!;
  const original = { opacity: interior.style.opacity, clip: interior.style.clipPath };
  const owner = shell.ownerDocument;
  const view = owner.defaultView!;
  const media = view.matchMedia('(prefers-reduced-motion: reduce)');
  const circle = 64;
  let width = shell.offsetWidth;
  let height = shell.offsetHeight;
  let origin = view.innerHeight / 2 + circle;
  let opened: boolean | undefined;
  let startedMorph = false;
  let frame = 0;
  let disposed = false;
  let y = axis(origin, 0, 0, 400);
  let expansion = axis(0, 1, 0, 400);
  const reduced = () => media.matches || owner.documentElement.classList.contains('reduce-motion');

  function stop() {
    if (frame) view.cancelAnimationFrame(frame);
    frame = 0;
  }
  function paint() {
    const progress = clamp(expansion.value, 0, 1.05);
    // Velocity supplies a small volume-preserving stretch during the throw.
    const strain = clamp(-y.velocity / 24000, -0.1, 0.1) * (1 - clamp(progress));
    const w = (circle + (width - circle) * progress) / Math.sqrt(1 + strain);
    const h = (circle + (height - circle) * progress) * Math.sqrt(1 + strain);
    const radius = (Math.min(w, h) / 2) * (1 - clamp(progress)) + 40 * clamp(progress);
    lens.style.width = `${w.toFixed(2)}px`;
    lens.style.height = `${h.toFixed(2)}px`;
    lens.style.borderRadius = `${Math.min(radius, w / 2, h / 2).toFixed(2)}px`;
    lens.style.transform = `translate(-50%, -50%) translateY(${y.value.toFixed(2)}px)`;
    lens.style.opacity = opened
      ? '1'
      : String(clamp((origin - y.value) / Math.max(1, origin * 0.3)));
    interior.style.opacity = String(smooth((progress - 0.72) / 0.25));
    const horizontal = Math.max(0, (width - w) / 2);
    const top = Math.max(0, (height - h) / 2 + y.value);
    const bottom = Math.max(0, (height - h) / 2 - y.value);
    interior.style.clipPath = `inset(${top.toFixed(2)}px ${horizontal.toFixed(2)}px ${bottom.toFixed(2)}px round ${radius.toFixed(2)}px)`;
  }
  function finish() {
    stop();
    const now = view.performance.now();
    y = axis(opened ? 0 : origin, opened ? 0 : origin, now, 400);
    expansion = axis(opened ? 1 : 0, opened ? 1 : 0, now, 400);
    y.done = expansion.done = true;
    startedMorph = true;
    paint();
    if (opened) {
      interior.style.removeProperty('clip-path');
      interior.style.removeProperty('opacity');
    }
    shell.dataset.dialogPhase = opened ? 'open' : 'closed';
  }
  function tick(now: number) {
    frame = 0;
    if (disposed || !shell.isConnected) return;
    if (reduced() || owner.hidden) return finish();
    sample(y, now);
    if (opened && !startedMorph && Math.abs(y.value) < circle / 3) {
      startedMorph = true;
      expansion = axis(expansion.value, 1, now, 400, expansion.velocity);
      shell.dataset.dialogPhase = 'morphing';
    }
    if (startedMorph || !opened) sample(expansion, now);
    paint();
    if (y.done && expansion.done) return finish();
    frame = view.requestAnimationFrame(tick);
  }
  function setOpen(next: boolean) {
    if (disposed || next === opened) return;
    const first = opened === undefined;
    opened = next;
    stop();
    const now = view.performance.now();
    if (first) {
      y.value = next ? origin : 0;
      expansion.value = next ? 0 : 1;
    }
    y = axis(y.value, next ? 0 : origin, now, next ? 400 : 250, y.velocity, next ? 0.2 : 0);
    expansion = axis(
      expansion.value,
      next ? 1 : 0,
      now,
      next ? 400 : 180,
      expansion.velocity,
      next ? 0.2 : 0,
    );
    startedMorph = !next || expansion.value > 0.01;
    shell.dataset.dialogPhase = next ? (startedMorph ? 'morphing' : 'rising') : 'closing';
    if (reduced() || owner.hidden) return finish();
    paint();
    frame = view.requestAnimationFrame(tick);
  }
  const preferences = () => {
    if (reduced() || owner.hidden) finish();
  };
  const observePreferences = new MutationObserver(preferences);
  observePreferences.observe(owner.documentElement, {
    attributes: true,
    attributeFilter: ['class'],
  });
  media.addEventListener('change', preferences);
  owner.addEventListener('visibilitychange', preferences);
  const resize = new ResizeObserver(() => {
    width = shell.offsetWidth;
    height = shell.offsetHeight;
    origin = view.innerHeight / 2 + circle;
    if (opened !== undefined) paint();
  });
  resize.observe(shell);
  const resizeViewport = () => {
    origin = view.innerHeight / 2 + circle;
  };
  view.addEventListener('resize', resizeViewport);
  return {
    setOpen,
    finish,
    dispose() {
      disposed = true;
      stop();
      resize.disconnect();
      observePreferences.disconnect();
      media.removeEventListener('change', preferences);
      owner.removeEventListener('visibilitychange', preferences);
      view.removeEventListener('resize', resizeViewport);
      interior.style.opacity = original.opacity;
      interior.style.clipPath = original.clip;
    },
  };
}
