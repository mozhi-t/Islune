import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { animateTo, motionCurve, type Direction } from './motion';

type Screen = { id: string; order: number };
type Transition<T> = { current: T; outgoing?: T; direction: Direction };

export function PageStage<T extends Screen>({
  screen,
  keep,
  reduced,
  children,
}: {
  screen: T;
  keep: T;
  reduced: boolean;
  children: (
    screen: T,
    state: { active: boolean; moving: boolean; direction: Direction; outgoing?: T },
  ) => ReactNode;
}) {
  const [transition, setTransition] = useState<Transition<T>>({ current: screen, direction: 1 });
  const current = useRef(screen);
  const stage = useRef<HTMLDivElement>(null);
  const animations = useRef(new Map<HTMLElement, Animation>());

  if (transition.current.id !== screen.id) {
    setTransition({
      current: screen,
      outgoing: current.current,
      direction: screen.order < current.current.order ? -1 : 1,
    });
  }
  useLayoutEffect(() => {
    current.current = screen;
  }, [screen]);

  const { outgoing, direction } = transition;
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
    const rest = { opacity: 1, transform: 'none', filter: 'none' };
    const edge = (distance: number) => ({
      opacity: 0,
      transform: reduced ? 'none' : `translateX(${distance * direction}%)`,
      filter: reduced ? 'none' : 'blur(3px)',
    });
    const running = [...live].map((element) => {
      const enters = element.dataset.active === 'true';
      return animateTo(element, effects, enters ? edge(9) : rest, enters ? rest : edge(-7), {
        duration: reduced ? 100 : enters ? 245 : 210,
        easing: motionCurve(parent),
      });
    });
    let active = true;
    void Promise.allSettled(running.map((animation) => animation.finished)).then(() => {
      if (!active) return;
      setTransition((value) => (value === transition ? { ...value, outgoing: undefined } : value));
    });
    return () => {
      active = false;
    };
  }, [outgoing, direction, transition, reduced]);

  const screens = new Map([[keep.id, keep]]);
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
            {children(item, { active, moving: !!outgoing, direction, outgoing })}
          </section>
        );
      })}
    </div>
  );
}
