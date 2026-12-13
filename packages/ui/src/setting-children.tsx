import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { animate } from 'motion';

export interface SettingChildrenProps {
  open: boolean;
  /** Animate state changes only; initial presentation is always immediate. */
  animated?: boolean;
  id?: string;
  label?: string;
  children: ReactNode;
}

/** A generic dependent setting: native platform behavior belongs to its caller. */
export function SettingChildren({
  open,
  animated = true,
  id,
  label,
  children,
}: SettingChildrenProps) {
  const root = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const generation = useRef(0);
  const previousOpen = useRef(open);

  useLayoutEffect(() => {
    const shell = root.current!;
    const content = body.current!;
    const owner = shell.ownerDocument;
    const view = owner.defaultView!;
    const media = view.matchMedia('(prefers-reduced-motion: reduce)');
    const reduce = () => media.matches || owner.documentElement.classList.contains('reduce-motion');
    const current = ++generation.current;
    const changed = previousOpen.current !== open;
    previousOpen.current = open;
    const animations: ReturnType<typeof animate>[] = [];
    const stop = () => {
      // Read before cancelling WAAPI effects, then keep that exact presentation
      // as the next spring's start. Matrix and function strings must not mix.
      const style = view.getComputedStyle(content);
      const matrix = new DOMMatrixReadOnly(style.transform);
      const height = shell.getBoundingClientRect().height;
      const opacity = style.opacity;
      const filter = style.filter;
      animations.forEach((animation) => animation.cancel());
      shell.style.height = `${height}px`;
      content.style.transform = `translateY(${matrix.m42}px) scale(${matrix.a})`;
      content.style.opacity = opacity;
      content.style.filter = filter;
    };
    const settle = () => {
      stop();
      shell.style.height = open ? 'auto' : '0px';
      shell.style.visibility = open ? 'visible' : 'hidden';
      content.style.transform = open ? 'translateY(0px) scale(1)' : 'translateY(-12px) scale(0.9)';
      content.style.opacity = open ? '1' : '0';
      content.style.filter = open ? 'blur(0px)' : 'blur(6px)';
      shell.dataset.revealPhase = open ? 'open' : 'closed';
    };
    const preference = () => {
      if (reduce()) settle();
    };
    if (!open && content.contains(owner.activeElement) && id) {
      Array.from(owner.querySelectorAll<HTMLElement>('[aria-controls]'))
        .find((element) => element.getAttribute('aria-controls') === id)
        ?.focus();
    }
    if (!changed || !animated || reduce() || (!open && shell.getBoundingClientRect().height === 0))
      settle();
    else {
      const style = view.getComputedStyle(content);
      const matrix = new DOMMatrixReadOnly(style.transform);
      const fromTransform = `translateY(${matrix.m42}px) scale(${matrix.a})`;
      shell.style.height = `${shell.getBoundingClientRect().height}px`;
      shell.style.visibility = 'visible';
      shell.dataset.revealPhase = open ? 'opening' : 'closing';
      // Layout reserves the space without bouncing the rest of the form. The
      // content itself pops from the parent with an independent elastic spring.
      animations.push(
        animate(
          shell,
          {
            height: [
              shell.getBoundingClientRect().height,
              open ? content.getBoundingClientRect().height / matrix.a : 0,
            ],
          },
          {
            type: 'tween',
            duration: 0.2,
            ease: [0.23, 1, 0.32, 1],
          },
        ),
        animate(
          content,
          {
            transform: [
              fromTransform,
              open ? 'translateY(0px) scale(1)' : 'translateY(-12px) scale(0.9)',
            ],
          },
          {
            type: 'spring',
            duration: open ? 0.35 : 0.2,
            bounce: open ? 0.4 : 0,
          },
        ),
        animate(
          content,
          {
            opacity: [Number(style.opacity), open ? 1 : 0],
            filter: [style.filter, open ? 'blur(0px)' : 'blur(6px)'],
          },
          {
            type: 'tween',
            duration: 0.2,
            ease: [0.23, 1, 0.32, 1],
          },
        ),
      );
      void Promise.all(animations).then(() => {
        if (generation.current === current) settle();
      });
    }
    const observer = new MutationObserver(preference);
    observer.observe(owner.documentElement, { attributes: true, attributeFilter: ['class'] });
    media.addEventListener('change', preference);
    return () => {
      generation.current++;
      stop();
      observer.disconnect();
      media.removeEventListener('change', preference);
    };
  }, [open, animated, id]);

  return (
    <div
      ref={root}
      id={id}
      className="setting-children"
      role="group"
      aria-label={label}
      aria-hidden={!open}
      inert={!open}
      data-open={open}
    >
      <div ref={body} className="setting-children-inner">
        <svg className="setting-children-guide" viewBox="0 0 20 24" fill="none" aria-hidden="true">
          <path d="M10 1v22" stroke="currentColor" strokeWidth="1.25" />
        </svg>
        <div className="setting-children-content">{children}</div>
      </div>
    </div>
  );
}
