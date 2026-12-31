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
import { Button, IconButton } from '@islune/ui';
import { FloatingSpring } from './floating-physics';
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

/** Circular HeroUI actions retain a small, interruptible expansion transition. */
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
    function paint() {
      const p = spring.current.value;
      slots.forEach((slot, index) => {
        const distance = (count - index - (expandable ? 0 : 1)) * 70;
        slot.style.transform = `translate3d(0,${-distance * p}px,0)`;
        slot.style.opacity = String(Math.max(0, Math.min(1, p * 3)));
        slot.style.visibility = p <= 0 ? 'hidden' : 'visible';
      });
    }
    function finish() {
      spring.current.value = spring.current.target;
      spring.current.velocity = 0;
      paint();
      setPhase(open ? 'open' : 'closed');
    }
    function tick(time: number) {
      // This is an exact spring. Dropping elapsed time on a slow frame leaves
      // the toolbar and its tour highlight in motion for several extra seconds.
      const done = spring.current.step((time - previous) / 1000);
      previous = Math.max(previous, time);
      paint();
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
      paint();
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
            action.type === Button || action.type === IconButton ? (
              <IconButton {...props} {...circleProps} />
            ) : (
              cloneElement(action, {
                ...circleProps,
                className: `${circleProps.className} icon-button`,
              })
            );
          return (
            <div className="floating-action-slot" data-action-slot="" key={action.key ?? index}>
              {circle}
            </div>
          );
        })}
      </div>
      {menu && (
        <div className="floating-action-anchor" ref={trigger}>
          <IconButton
            className={`floating-action-circle floating-action-toggle ${open ? 'is-open' : ''}`}
            aria-label={open ? `收起${menu.label}操作` : `编辑${menu.label}`}
            title={open ? '收起操作' : `编辑${menu.label}`}
            aria-expanded={open}
            aria-controls={id}
            onClick={() => menu.onOpenChange(!open)}
          >
            {open ? <X size={23} strokeWidth={1.8} /> : <PencilLine size={23} strokeWidth={1.7} />}
          </IconButton>
        </div>
      )}
    </div>,
    document.body,
  );
}
