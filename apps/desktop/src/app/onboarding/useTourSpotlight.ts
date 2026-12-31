import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { tourLayout, tourTravel, type Rect, type TourStep } from './tour';

const blockingDialog = '.islune-dialog-backdrop, .islune-sheet-backdrop';
const interactive = 'button:not(:disabled), a[href], input:not(:disabled), [tabindex="0"]';

function bounds(nodes: HTMLElement[]) {
  const boxes = nodes.map((node) => node.getBoundingClientRect());
  const left = Math.min(...boxes.map((box) => box.left));
  const top = Math.min(...boxes.map((box) => box.top));
  return {
    left,
    top,
    width: Math.max(...boxes.map((box) => box.right)) - left,
    height: Math.max(...boxes.map((box) => box.bottom)) - top,
  };
}

function measureTarget(
  nodes: HTMLElement[],
  viewport: HTMLElement | null | undefined,
  changed: boolean,
) {
  const first = nodes[0];
  // The settings pane slides in over its previous contents. Measure the final
  // coordinates without waiting for the slide or changing its playhead.
  const slide = viewport?.matches('.settings-menu-content')
    ? viewport.getAnimations().find((animation) => animation.constructor === Animation)?.effect
    : null;
  const effect = slide instanceof KeyframeEffect && slide.target === viewport ? slide : null;
  if (effect) effect.target = null;
  try {
    let rect = bounds(nodes);
    const area = first.closest('.plugin-marketplace')
      ? { top: 0, bottom: innerHeight }
      : viewport?.getBoundingClientRect();
    if (
      area &&
      (changed || rect.top < area.top - 0.5 || rect.top + rect.height > area.bottom + 0.5)
    ) {
      first.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
      rect = bounds(nodes);
    }
    return rect;
  } finally {
    if (effect) effect.target = viewport!;
  }
}

// A modal would make the very control we want to teach inert. Keep the real
// target and the coach's controls in one keyboard cycle, including portalled menus.
export function useTourSpotlight(
  { target, action, page }: TourStep,
  covered: boolean,
  menu: boolean,
  escape: () => void,
) {
  const frame = useRef<SVGRectElement>(null);
  const destination = useRef<Rect | 'center' | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [missing, setMissing] = useState(false);
  const onEscape = useEffectEvent(escape);

  useLayoutEffect(() => {
    if (covered) return;
    const outline = frame.current;
    const card = panel.current!;
    const layer = card.parentElement!;
    const mainButton = () => card.querySelector<HTMLElement>('button[data-tour-next]') ?? card;
    let anchor: HTMLElement | undefined;
    let focusTarget: HTMLElement | null = null;
    let animation = 0;
    let timer = 0;
    const observer = new ResizeObserver(update);
    const movement = new MutationObserver(update);
    function update() {
      // A heavy route change or modal teardown can consume an entire transition
      // on WebKit's previous frame clock. Start each new move on a fresh frame.
      if (
        target &&
        !anchor &&
        destination.current &&
        !document.documentElement.classList.contains('reduce-motion') &&
        !matchMedia('(prefers-reduced-motion: reduce)').matches
      ) {
        if (!animation) animation = requestAnimationFrame(place);
      } else place();
    }
    function place() {
      cancelAnimationFrame(animation);
      animation = 0;
      // A system prompt (for example, "Close Islune") always takes precedence.
      if (document.querySelector(blockingDialog)) {
        layer.dataset.covered = '';
        if (anchor) observer.unobserve(anchor);
        anchor = undefined;
        window.clearTimeout(timer);
        timer = 0;
        return;
      }
      // Completion has no anchor. Keep the same card so it travels home, and
      // let percentage translations follow viewport and font-size changes.
      if (target === null || !outline) {
        if (anchor === card) return;
        anchor = card;
        setMissing(false);
        delete layer.dataset.waiting;
        delete layer.dataset.covered;
        layer.dataset.travel = 'direct';
        destination.current = 'center';
        card.style.maxWidth = '';
        card.style.translate = 'calc(50vw - 50%)';
        card.style.transform = 'translate3d(0, calc(50dvh - 50%), 0)';
        mainButton().focus({ preventScroll: true });
        return;
      }
      const nodes = Array.from(document.querySelectorAll<HTMLElement>(target)).filter(
        (node) => node.offsetWidth && node.offsetHeight && !node.closest('[inert]'),
      );
      const first = nodes[0];
      const viewport = first?.closest<HTMLElement>(
        '.settings-menu-content, .dashboard-grid.expandable, .settings-nav',
      );
      // The pencil stays anchored while the other buttons spring open or shut.
      const toolbar = first
        ?.closest('[data-action-slot]')
        ?.closest('[data-action-phase="opening"], [data-action-phase="closing"]');
      if (toolbar) animation = requestAnimationFrame(place);
      const suggestions = nodes.find((node) => node.matches('.settings-search-popover'));
      const moving = [first?.closest('.islune-menu-popover, .dashboard-board'), suggestions].some(
        (node) => node?.getAnimations().some((a) => a.playState === 'running'),
      );
      if (moving) {
        animation = requestAnimationFrame(place);
        return;
      }
      if (!first || getComputedStyle(first).visibility === 'hidden') {
        if (!timer) {
          if (!destination.current) layer.dataset.waiting = '';
          timer = window.setTimeout(() => {
            setMissing(true);
            delete layer.dataset.waiting;
            delete layer.dataset.covered;
            delete layer.dataset.travel;
            destination.current = null;
            mainButton().focus({ preventScroll: true });
          }, 2000);
        }
        return;
      }
      window.clearTimeout(timer);
      timer = 0;
      setMissing(false);
      delete layer.dataset.waiting;
      delete layer.dataset.covered;
      const changed = first !== anchor;
      if (changed) {
        if (anchor) observer.unobserve(anchor);
        anchor = first;
        observer.observe(first);
        movement.disconnect();
        if (first.dataset.tour === 'practice-widget') {
          movement.observe(first, { attributeFilter: ['style'] });
          observer.observe(first.parentElement!);
        }
      }
      if (first.dataset.active === 'true') {
        delete layer.dataset.travel;
        return;
      }
      if (
        !toolbar &&
        first
          .getAnimations()
          .some((a) => a instanceof CSSTransition && a.transitionProperty === 'transform')
      )
        animation = requestAnimationFrame(place);
      const rect = measureTarget(suggestions ? [first] : nodes, viewport, changed);
      const screen = { width: innerWidth, height: innerHeight };
      const menuBox = suggestions
        ? bounds(nodes)
        : first.closest('.islune-menu-popover')?.getBoundingClientRect();
      const placeCard = () =>
        tourLayout(
          menuBox ?? rect,
          { width: card.offsetWidth, height: card.offsetHeight },
          screen,
          menu || first.dataset.tour === 'practice-widget',
        );
      let position = placeCard();
      if (card.style.maxWidth !== position.maxWidth + 'px') {
        // A narrow column can reflow the copy and stack the buttons.
        card.style.maxWidth = position.maxWidth + 'px';
        position = placeCard();
      }
      const { panel } = position;
      const frame = menuBox
        ? tourLayout(rect, { width: card.offsetWidth, height: card.offsetHeight }, screen).frame
        : position.frame;
      // Keep the last position while a route, menu or dialog is settling.
      // The toolbar already supplies a spring position on every animation frame.
      const previous = destination.current;
      const moved =
        !previous ||
        previous === 'center' ||
        previous.left !== frame.left ||
        previous.top !== frame.top ||
        previous.width !== frame.width ||
        previous.height !== frame.height;
      if (previous === 'center') {
        layer.dataset.travel = 'from-center';
      } else if (changed && previous && !toolbar) {
        layer.dataset.travel = tourTravel(
          outline.getBoundingClientRect(),
          card.getBoundingClientRect(),
          frame,
          panel,
        );
      } else if (moved || toolbar) delete layer.dataset.travel;
      if (moved) {
        destination.current = frame;
        const svg = outline.ownerSVGElement!;
        // A single box drives the transparent opening, light rim and accent stroke.
        // SVG centers its 2px stroke on the rectangle's boundary.
        svg.style.setProperty('--tour-x', frame.left + 1 + 'px');
        svg.style.setProperty('--tour-y', frame.top + 1 + 'px');
        svg.style.setProperty('--tour-width', frame.width - 2 + 'px');
        svg.style.setProperty('--tour-height', frame.height - 2 + 'px');
      }
      card.style.translate = panel.left + 'px';
      card.style.transform = `translate3d(0, ${panel.top}px, 0)`;
      if (changed) {
        focusTarget = !action
          ? null
          : first.matches(interactive)
            ? first
            : first.querySelector(interactive);
        const focus = action && action !== 'explore' ? focusTarget : mainButton();
        if (action !== 'explore' || !first.contains(document.activeElement))
          focus?.focus({ preventScroll: true });
      }
    }
    function allowed(node: EventTarget | null) {
      return (
        node instanceof Element &&
        (card.contains(node) ||
          node.closest('.window-titlebar') ||
          // Accept a real hit as soon as the control mounts, even while its
          // entrance animation is settling and the frame is still being placed.
          (action && target && node.closest(target)))
      );
    }
    function guard(event: Event) {
      if (document.querySelector(blockingDialog) || allowed(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      if (menu && event.type === 'pointerdown') onEscape();
    }
    function keyboard(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || document.querySelector(blockingDialog))
        return;
      if (event.key === 'Escape') {
        if (document.querySelector('.settings-search-popover, .dashboard-grid[data-drag="true"]'))
          return;
        event.preventDefault();
        event.stopPropagation();
        onEscape();
      } else if (event.key === 'Tab') {
        const controls = Array.from(card.querySelectorAll<HTMLElement>('button:not(:disabled)'));
        if (action === 'explore' && anchor)
          controls.unshift(...anchor.querySelectorAll<HTMLElement>(interactive));
        else if (focusTarget?.isConnected) controls.unshift(focusTarget);
        const current = controls.findIndex((node) => node === document.activeElement);
        const to = current + (event.shiftKey ? -1 : 1);
        event.preventDefault();
        controls[(to + controls.length) % controls.length]?.focus({
          preventScroll: action !== 'explore',
        });
      } else if (!allowed(event.target)) {
        event.preventDefault();
        event.stopPropagation();
      }
    }
    if (!destination.current) layer.dataset.waiting = '';
    update();
    observer.observe(card);
    const changes = new MutationObserver(update);
    changes.observe(document.body, {
      subtree: true,
      childList: true,
      attributeFilter: ['data-action-phase', 'data-drag', 'data-state', 'inert'],
    });
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    window.addEventListener('keydown', keyboard, true);
    const events = ['pointerdown', 'mousedown', 'click', 'auxclick', 'dblclick', 'contextmenu'];
    for (const event of events) window.addEventListener(event, guard, true);
    return () => {
      window.clearTimeout(timer);
      cancelAnimationFrame(animation);
      changes.disconnect();
      movement.disconnect();
      observer.disconnect();
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('keydown', keyboard, true);
      for (const event of events) window.removeEventListener(event, guard, true);
    };
  }, [target, action, page, menu, covered]);
  return { frame, panel, missing };
}
