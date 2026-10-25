import {
  Children,
  Fragment,
  cloneElement,
  isValidElement,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { PencilLine, X } from 'lucide-react';
import { Button, GlassIconButton } from '@islune/ui';
import { FloatingSpring, paintLiquidBridge } from './floating-physics';
import './action-island.css';

export interface ActionMenu {
  label: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}
type ActionProps = ButtonHTMLAttributes<HTMLButtonElement> & { busy?: boolean };
function actionsIn(children: ReactNode): ReactElement<ActionProps>[] {
  return Children.toArray(children).flatMap((child) => {
    if (!isValidElement<ActionProps>(child)) return [];
    return child.type === Fragment ? actionsIn(child.props.children) : [child];
  });
}
function textIn(children: ReactNode): string {
  return Children.toArray(children)
    .map((child) =>
      typeof child === 'string' || typeof child === 'number'
        ? String(child)
        : isValidElement<{ children?: ReactNode }>(child)
          ? textIn(child.props.children)
          : '',
    )
    .join('')
    .trim();
}
function motionReduced() {
  return (
    matchMedia('(prefers-reduced-motion: reduce)').matches ||
    document.documentElement.classList.contains('reduce-motion')
  );
}
function useReducedMotion() {
  const [reduced, setReduced] = useState(motionReduced);
  useEffect(() => {
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const refresh = () => setReduced(motionReduced());
    media.addEventListener('change', refresh);
    const observer = new MutationObserver(refresh);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => {
      media.removeEventListener('change', refresh);
      observer.disconnect();
    };
  }, []);
  return reduced;
}

/** Translation stays outside the lens, independently of its press/light response. */
function DraggableCircle({
  action,
  enabled,
  reduced,
}: {
  action: ReactElement<ActionProps>;
  enabled: boolean;
  reduced: boolean;
}) {
  const wrapper = useRef<HTMLDivElement>(null);
  // Bind before the first visible frame. Animation phase changes must not
  // replace listeners or drop a pointer already held on a visible action.
  useLayoutEffect(() => {
    const node = wrapper.current!;
    const button = node.querySelector('button')!;
    const x = new FloatingSpring();
    const y = new FloatingSpring();
    const strainX = new FloatingSpring();
    const strainY = new FloatingSpring();
    let pointer: { id: number; x: number; y: number; time: number; dragging: boolean } | null =
      null;
    let frame = 0;
    let previous = 0;
    let suppressPointerClick = false;
    function paint() {
      // Stretch in the pull direction and compress across it. This wrapper owns
      // gesture deformation; the inner button keeps its independent light lens.
      const strain = Math.hypot(strainX.value, strainY.value);
      const nx = strain > 0 ? strainX.value / strain : 0;
      const ny = strain > 0 ? strainY.value / strain : 0;
      const a = 1 + strain * (nx * nx - 0.4 * ny * ny);
      const d = 1 + strain * (ny * ny - 0.4 * nx * nx);
      const b = strain * 1.4 * nx * ny;
      node.style.transform = `translate3d(${x.value.toFixed(3)}px,${y.value.toFixed(3)}px,0) matrix(${a.toFixed(5)},${b.toFixed(5)},${b.toFixed(5)},${d.toFixed(5)},0,0)`;
    }
    function tick(time: number) {
      const dt = Math.min((time - previous) / 1000, 0.04);
      previous = time;
      const tracking = pointer?.dragging === true;
      const doneX = x.step(dt, tracking ? 0.24 : 0.36, tracking ? 0.9 : 0.8);
      const doneY = y.step(dt, tracking ? 0.24 : 0.36, tracking ? 0.9 : 0.8);
      const doneStrainX = strainX.step(dt, 0.3, 0.8);
      const doneStrainY = strainY.step(dt, 0.3, 0.8);
      paint();
      frame = doneX && doneY && doneStrainX && doneStrainY ? 0 : requestAnimationFrame(tick);
    }
    function wake() {
      if (frame) return;
      previous = performance.now();
      frame = requestAnimationFrame(tick);
    }
    function reset(animate = true) {
      const id = pointer?.id;
      pointer = null;
      if (id !== undefined && button.hasPointerCapture(id)) button.releasePointerCapture(id);
      delete button.dataset.dragging;
      cancelAnimationFrame(frame);
      frame = 0;
      x.target = y.target = strainX.target = strainY.target = 0;
      if (!animate || reduced || document.hidden) {
        for (const spring of [x, y, strainX, strainY]) spring.value = spring.velocity = 0;
        paint();
      } else wake();
    }
    function down(event: PointerEvent) {
      if (!enabled || button.disabled || event.button !== 0 || !event.isPrimary) return;
      suppressPointerClick = false;
      x.target = x.value;
      y.target = y.value;
      pointer = {
        id: event.pointerId,
        x: event.clientX - x.value,
        y: event.clientY - y.value,
        time: performance.now(),
        dragging: false,
      };
      button.setPointerCapture(event.pointerId);
    }
    function move(event: PointerEvent) {
      if (!pointer || event.pointerId !== pointer.id) return;
      const dx = event.clientX - pointer.x;
      const dy = event.clientY - pointer.y;
      if (Math.hypot(dx, dy) > 6) pointer.dragging = true;
      if (!pointer.dragging) return;
      button.dataset.dragging = 'true';
      event.preventDefault();
      if (!reduced) {
        const time = performance.now();
        const elapsed = Math.max(0.008, (time - pointer.time) / 1000);
        // Keep the lens anchored while the pointer moves across its surface.
        // A radial limit also prevents diagonal pulls exceeding the allowance.
        const distance = Math.hypot(dx, dy);
        const pull = 6 * Math.tanh(distance / 48);
        const nextX = distance ? (dx / distance) * pull : 0;
        const nextY = distance ? (dy / distance) * pull : 0;
        const speed = Math.min(300, Math.hypot(nextX - x.target, nextY - y.target) / elapsed);
        x.target = nextX;
        y.target = nextY;
        const stretch = Math.min(0.045, distance / 1800 + speed / 10000);
        strainX.target = distance ? (dx / distance) * stretch : 0;
        strainY.target = distance ? (dy / distance) * stretch : 0;
        pointer.time = time;
        wake();
      }
    }
    function up(event: PointerEvent) {
      if (!pointer || event.pointerId !== pointer.id) return;
      if (pointer.dragging) suppressPointerClick = true;
      reset();
    }
    function cancel() {
      if (pointer?.dragging) suppressPointerClick = true;
      reset(false);
    }
    function lost() {
      if (pointer) cancel();
    }
    function click(event: MouseEvent) {
      if (event.detail > 0 && suppressPointerClick) {
        suppressPointerClick = false;
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }
    const visibility = () => {
      if (document.hidden) cancel();
    };
    const disabledObserver = new MutationObserver(() => {
      if (button.disabled) cancel();
    });
    disabledObserver.observe(button, { attributes: true, attributeFilter: ['disabled'] });
    button.addEventListener('pointerdown', down);
    button.addEventListener('pointermove', move);
    button.addEventListener('pointerup', up);
    button.addEventListener('pointercancel', cancel);
    button.addEventListener('lostpointercapture', lost);
    button.addEventListener('click', click, true);
    window.addEventListener('blur', cancel);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      reset(false);
      button.removeEventListener('pointerdown', down);
      button.removeEventListener('pointermove', move);
      button.removeEventListener('pointerup', up);
      button.removeEventListener('pointercancel', cancel);
      button.removeEventListener('lostpointercapture', lost);
      button.removeEventListener('click', click, true);
      window.removeEventListener('blur', cancel);
      document.removeEventListener('visibilitychange', visibility);
      disabledObserver.disconnect();
    };
  }, [enabled, reduced]);
  return (
    <div className="floating-action-drag" ref={wrapper}>
      {action}
    </div>
  );
}

/** Each action is a separate lens. The joining neck has no idle render loop. */
export function PageActions({
  children,
  label,
  menu,
}: {
  children: ReactNode;
  label: string;
  menu?: ActionMenu;
}) {
  const actions = actionsIn(children);
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const trigger = useRef<HTMLDivElement>(null);
  const id = useId();
  const open = menu?.open ?? true;
  const reduced = useReducedMotion();
  const spring = useRef(new FloatingSpring(open ? 1 : 0));
  const [phase, setPhase] = useState(menu ? (open ? 'open' : 'closed') : 'open');
  const count = actions.length;
  const expandable = !!menu;
  useLayoutEffect(() => {
    const host = root.current;
    if (!host) return;
    const slots = Array.from(host.querySelectorAll<HTMLElement>('[data-action-slot]'));
    let frame = 0;
    let previous = performance.now();
    spring.current.target = open ? 1 : 0;
    function paint(moving: boolean) {
      const p = spring.current.value;
      slots.forEach((slot, index) => {
        const distance = (count - index - (expandable ? 0 : 1)) * 70;
        slot.style.transform = `translate3d(0,${-distance * p}px,0)`;
        slot.style.opacity = String(Math.max(0, Math.min(1, p * 3)));
        slot.style.visibility = p <= 0 ? 'hidden' : 'visible';
      });
      if (canvas.current) {
        canvas.current.hidden = !moving;
        if (moving) paintLiquidBridge(canvas.current, count, p);
      }
    }
    function finish() {
      spring.current.value = spring.current.target;
      spring.current.velocity = 0;
      paint(false);
      setPhase(open ? 'open' : 'closed');
    }
    function tick(time: number) {
      const done = spring.current.step(Math.min((time - previous) / 1000, 0.04));
      previous = time;
      paint(!done);
      if (done) finish();
      else frame = requestAnimationFrame(tick);
    }
    const visibility = () => {
      if (document.hidden) {
        cancelAnimationFrame(frame);
        finish();
      }
    };
    if (
      !expandable ||
      reduced ||
      (spring.current.value === spring.current.target && spring.current.velocity === 0)
    )
      finish();
    else {
      setPhase(open ? 'opening' : 'closing');
      paint(true);
      frame = requestAnimationFrame(tick);
    }
    document.addEventListener('visibilitychange', visibility);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [open, count, reduced, expandable]);

  function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape' && menu?.open) {
      event.preventDefault();
      menu.onOpenChange(false);
      trigger.current?.querySelector('button')?.focus();
      return;
    }
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key))
      return;
    const controls = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
    ).filter(
      (control) => !control.closest('[inert]') && getComputedStyle(control).visibility !== 'hidden',
    );
    const current = controls.indexOf(event.target as HTMLButtonElement);
    if (current < 0 || !controls.length) return;
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? controls.length - 1
          : (current +
              (['ArrowDown', 'ArrowRight'].includes(event.key) ? 1 : -1) +
              controls.length) %
            controls.length;
    event.preventDefault();
    controls[next]?.focus();
  }
  if (!count && !menu) return null;
  return createPortal(
    <div
      ref={root}
      className="page-action-island"
      data-action-island=""
      data-action-phase={phase}
      data-expanded={open}
      role="toolbar"
      aria-label={label}
      aria-orientation="vertical"
      onKeyDown={moveFocus}
    >
      {menu && <canvas ref={canvas} data-liquid-bridge="" aria-hidden="true" hidden />}
      <div id={id} className="floating-action-tools" inert={!open}>
        {actions.map((action, index) => {
          const props = action.props;
          const name = props['aria-label'] || textIn(props.children) || props.title || '操作';
          const icon = Children.toArray(props.children).filter(isValidElement);
          const circleProps = {
            className: `${props.className || ''} floating-action-circle`,
            'aria-label': name,
            title: props.title || name,
            children: icon,
          };
          const circle =
            action.type === Button || action.type === GlassIconButton ? (
              <GlassIconButton {...props} {...circleProps} />
            ) : (
              cloneElement(action, {
                ...circleProps,
                className: `${circleProps.className} glass-icon-button`,
              })
            );
          return (
            <div className="floating-action-slot" data-action-slot="" key={action.key ?? index}>
              <DraggableCircle action={circle} enabled={open} reduced={reduced} />
            </div>
          );
        })}
      </div>
      {menu && (
        <div className="floating-action-anchor" ref={trigger}>
          <DraggableCircle
            enabled
            reduced={reduced}
            action={
              <GlassIconButton
                className={`floating-action-circle floating-action-toggle ${open ? 'is-open' : ''}`}
                aria-label={open ? `收起${menu.label}操作` : `编辑${menu.label}`}
                title={open ? '收起操作' : `编辑${menu.label}`}
                aria-expanded={open}
                aria-controls={id}
                onClick={() => menu.onOpenChange(!open)}
              >
                {open ? (
                  <X size={23} strokeWidth={1.8} />
                ) : (
                  <PencilLine size={23} strokeWidth={1.7} />
                )}
              </GlassIconButton>
            }
          />
        </div>
      )}
    </div>,
    document.body,
  );
}
