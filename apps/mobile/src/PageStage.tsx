import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { animateTo, motionCurve, type Direction } from './motion';

type Screen = { id: string; order: number; section: string };
type Transition<T> = { current: T; outgoing?: T; direction: Direction; vertical: boolean };

export function PageStage<T extends Screen>({
  screen,
  keep,
  reduced,
  children,
}: {
  screen: T;
  keep?: T[];
  reduced: boolean;
  children: (
    screen: T,
    state: {
      active: boolean;
      moving: boolean;
      direction: Direction;
      vertical: boolean;
      outgoing?: T;
    },
  ) => ReactNode;
}) {
  const [transition, setTransition] = useState<Transition<T>>({
    current: screen,
    direction: 1,
    vertical: false,
  });
  const current = useRef(screen);
  const stage = useRef<HTMLDivElement>(null);
  const animations = useRef(new Map<HTMLElement, Animation>());

  if (transition.current.id !== screen.id) {
    setTransition({
      current: screen,
      outgoing: current.current,
      direction: screen.order < current.current.order ? -1 : 1,
      vertical: screen.section === 'apps' && current.current.section === 'apps',
    });
  }
  useLayoutEffect(() => {
    current.current = screen;
  }, [screen]);

  const { outgoing, direction, vertical } = transition;
  useLayoutEffect(() => {
    const effects = animations.current;
    if (!outgoing) {
      // Keep the last animation frame until the outgoing route has left the layout.
      effects.forEach((animation) => animation.cancel());
      effects.clear();
      return;
    }
    const parent = stage.current;
    if (!parent) return;
    const elements = Array.from(parent.children) as HTMLElement[];
    const live = new Set(elements.filter((item) => !item.hidden));
    for (const [element, animation] of effects) {
      if (!live.has(element)) {
        animation.cancel();
        effects.delete(element);
      }
    }
    const rest = reduced
      ? { opacity: 1 }
      : { opacity: 1, translate: '0 0', scale: 1, filter: 'none' };
    const edge = (enters: boolean) => {
      if (reduced) return { opacity: 0 };
      const compact = enters && vertical;
      const slide = vertical
        ? `0 ${(enters ? 78 : -8) * direction}%`
        : `${(enters ? 9 : -7) * direction}% 0`;
      return {
        opacity: compact ? 1 : 0,
        translate: slide,
        scale: compact ? 0.5 : 1,
        // Avoid blurring two full screens while the dock is moving between tabs.
        filter: compact ? 'blur(2px)' : 'none',
      };
    };
    const easing = motionCurve(parent);
    const running = [...live].map((element) => {
      const enters = element.dataset.active === 'true';
      const offscreen = edge(enters);
      const compactEntry = !reduced && vertical && enters;
      return animateTo(
        element,
        effects,
        enters ? offscreen : rest,
        enters ? rest : offscreen,
        { duration: reduced ? 100 : compactEntry ? 270 : enters ? 245 : 210, easing },
        // Let the half-size page peek through the edge before its scale starts changing.
        compactEntry ? [{ scale: 0.5, offset: 0.17 }] : undefined,
      );
    });
    let active = true;
    void Promise.allSettled(running.map((animation) => animation.finished)).then(() => {
      if (!active) return;
      setTransition((value) => (value === transition ? { ...value, outgoing: undefined } : value));
    });
    return () => {
      active = false;
    };
  }, [outgoing, direction, vertical, transition, reduced]);

  const screens = new Map<string, T>();
  for (const item of keep ?? []) screens.set(item.id, item);
  if (outgoing) screens.set(outgoing.id, outgoing);
  screens.set(screen.id, screen);

  return (
    <div className="mobile-content" ref={stage}>
      {[...screens.values()].map((item) => {
        const active = item.id === screen.id;
        const hidden = !active && item.id !== outgoing?.id;
        return (
          <section
            key={item.id}
            className="mobile-route"
            data-active={active}
            hidden={hidden}
            inert={!active}
          >
            {children(item, { active, moving: !!outgoing, direction, vertical, outgoing })}
          </section>
        );
      })}
    </div>
  );
}
