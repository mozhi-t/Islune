import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from 'react';
import {
  autoUpdate,
  flip,
  FloatingFocusManager,
  FloatingPortal,
  offset,
  shift,
  size,
  useDismiss,
  useFloating,
  useInteractions,
  useRole,
  type Placement,
  type MiddlewareState,
  type VirtualElement,
} from '@floating-ui/react';
import { animate } from 'motion';

export type FloatingMenuAnchor =
  HTMLElement | VirtualElement | { x: number; y: number; width?: number; height?: number };
export interface FloatingMenuProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  anchor: FloatingMenuAnchor | null;
  origin?: { x: number; y: number };
  placement?: Placement;
  layout?: 'list' | 'toolbar';
  preserveFocus?: boolean;
  /** Keep the opening position relative to the anchor, including when it scrolls. */
  lockPosition?: boolean;
  label: string;
  className?: string;
  children: ReactNode;
}
const MenuContext = createContext({ close: () => {}, toolbar: false });

/** Shared material, positioning and keyboard behavior; business actions stay with the caller. */
export function FloatingMenu({
  open,
  onOpenChange,
  anchor,
  origin,
  placement = 'bottom-start',
  layout = 'list',
  preserveFocus = false,
  lockPosition = false,
  label,
  className = '',
  children,
}: FloatingMenuProps) {
  const [present, setPresent] = useState(open);
  const [lockedPosition, setLockedPosition] = useState<{
    generation: symbol;
    placement: Placement;
    left: number;
    top: number;
    referenceLeft: number;
    referenceTop: number;
  } | null>(null);
  const lens = useRef<HTMLDivElement>(null);
  const interior = useRef<HTMLDivElement>(null);
  const initialized = useRef(false);
  const previousChildren = useRef(children);
  if (open) previousChildren.current = children;
  const shownChildren = open ? children : previousChildren.current;
  const animationEpoch = useRef(0);
  const lastAnchor = useRef(anchor);
  if (anchor) lastAnchor.current = anchor;
  const retainedAnchor = anchor ?? lastAnchor.current;
  const positionReference = useMemo(() => {
    if (!retainedAnchor || 'getBoundingClientRect' in retainedAnchor) return retainedAnchor;
    return {
      getBoundingClientRect: () =>
        DOMRect.fromRect({
          x: retainedAnchor.x,
          y: retainedAnchor.y,
          width: retainedAnchor.width ?? 0,
          height: retainedAnchor.height ?? 0,
        }),
    };
  }, [retainedAnchor]);
  const positionCycle = useMemo(() => Symbol('menu-position'), [positionReference, open]);
  const pinnedPosition =
    lockPosition && lockedPosition?.generation === positionCycle ? lockedPosition : null;
  const lastOrigin = useRef<{ x: number; y: number } | null>(null);
  const [reducedMotion, setReducedMotion] = useState(false);
  useEffect(() => {
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const update = () =>
      setReducedMotion(
        media.matches || document.documentElement.classList.contains('reduce-motion'),
      );
    update();
    media.addEventListener('change', update);
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => {
      media.removeEventListener('change', update);
      observer.disconnect();
    };
  }, []);
  const {
    x: floatingX,
    y: floatingY,
    refs,
    floatingStyles,
    middlewareData,
    context,
    update,
    placement: actualPlacement,
    isPositioned,
  } = useFloating({
    open,
    onOpenChange,
    placement,
    strategy: 'fixed',
    whileElementsMounted: autoUpdate,
    middleware: [
      offset(8),
      flip({
        padding: 10,
        ...(placement === 'bottom-start'
          ? { fallbackPlacements: ['bottom-end', 'top-start', 'top-end'] as Placement[] }
          : {}),
      }),
      shift({ padding: 10 }),
      size(
        {
          padding: 10,
          apply({ availableWidth, availableHeight, elements }) {
            const pinned = pinnedPosition;
            const reference = elements.reference.getBoundingClientRect();
            const left = pinned ? pinned.left + reference.left - pinned.referenceLeft : 0;
            const top = pinned ? pinned.top + reference.top - pinned.referenceTop : 0;
            elements.floating.style.maxWidth = `${Math.max(
              0,
              Math.min(availableWidth, pinned ? window.innerWidth - left - 10 : availableWidth),
            )}px`;
            elements.floating.style.maxHeight = `${Math.max(
              0,
              Math.min(availableHeight, pinned ? window.innerHeight - top - 10 : availableHeight),
            )}px`;
          },
        },
        [pinnedPosition],
      ),
      ...(lockPosition
        ? [
            {
              name: 'positionCycle',
              options: positionCycle,
              fn({ elements }: MiddlewareState) {
                const current =
                  elements.reference === positionReference ||
                  ('contextElement' in elements.reference &&
                    elements.reference.contextElement === positionReference);
                const reference = elements.reference.getBoundingClientRect();
                return {
                  data: {
                    generation: current ? positionCycle : null,
                    referenceLeft: reference.left,
                    referenceTop: reference.top,
                  },
                };
              },
            },
          ]
        : []),
    ],
  });
  const referencePosition = middlewareData.positionCycle;
  const scrollOffset = {
    x:
      pinnedPosition && referencePosition?.generation === positionCycle
        ? referencePosition.referenceLeft - pinnedPosition.referenceLeft
        : 0,
    y:
      pinnedPosition && referencePosition?.generation === positionCycle
        ? referencePosition.referenceTop - pinnedPosition.referenceTop
        : 0,
  };
  const menuPlacement = pinnedPosition?.placement ?? actualPlacement;
  const positionReady = isPositioned && (!lockPosition || !!pinnedPosition);
  useLayoutEffect(() => {
    if (!lockPosition || !open) {
      setLockedPosition(null);
      return;
    }
    // isPositioned can still describe the previous reference on a quick reopen.
    // Only lock coordinates computed for this open cycle and this exact anchor.
    if (
      !isPositioned ||
      middlewareData.positionCycle?.generation !== positionCycle ||
      floatingX === null ||
      floatingY === null ||
      !refs.floating.current
    )
      return;
    setLockedPosition((previous) =>
      previous?.generation === positionCycle
        ? previous
        : {
            generation: positionCycle,
            placement: actualPlacement,
            left: floatingX,
            top: floatingY,
            referenceLeft: middlewareData.positionCycle.referenceLeft,
            referenceTop: middlewareData.positionCycle.referenceTop,
          },
    );
  }, [
    lockPosition,
    open,
    isPositioned,
    middlewareData.positionCycle,
    positionCycle,
    floatingX,
    floatingY,
    floatingStyles,
    actualPlacement,
    refs.floating,
  ]);
  const dismiss = useDismiss(context, {
    outsidePress: (event) =>
      !(retainedAnchor instanceof HTMLElement && retainedAnchor.contains(event.target as Node)),
  });
  const role = useRole(context, { role: layout === 'list' ? 'menu' : 'dialog' });
  const { getFloatingProps } = useInteractions([dismiss, role]);
  useLayoutEffect(() => {
    refs.setPositionReference(positionReference);
  }, [positionReference, refs]);
  useLayoutEffect(() => {
    // A quick reopen reuses the still-mounted exit surface. Floating UI resets
    // isPositioned on close, so that surface must explicitly be positioned again.
    if (open && present && retainedAnchor) void update();
  }, [open, present, retainedAnchor, update]);
  useEffect(() => {
    if (open) {
      setPresent(true);
      return;
    }
    const timer = setTimeout(() => {
      setPresent(false);
      initialized.current = false;
    }, 150);
    return () => clearTimeout(timer);
  }, [open]);
  useLayoutEffect(() => {
    if (!present || (open && !positionReady) || !lens.current || !interior.current) return;
    const surface = lens.current;
    const content = interior.current;
    const epoch = ++animationEpoch.current;
    content.style.removeProperty('clip-path');
    const rect = refs.floating.current!.getBoundingClientRect();
    const reference =
      context.elements.domReference?.getBoundingClientRect() ??
      (retainedAnchor && 'getBoundingClientRect' in retainedAnchor
        ? retainedAnchor.getBoundingClientRect()
        : retainedAnchor
          ? DOMRect.fromRect(retainedAnchor)
          : rect);
    const candidate = origin ?? {
      x: reference.left + reference.width / 2,
      y: menuPlacement.startsWith('top') ? reference.top : reference.bottom,
    };
    const point = !open && lastOrigin.current ? lastOrigin.current : candidate;
    if (open) lastOrigin.current = point;
    const x = point.x - rect.left;
    const y = point.y - rect.top;
    surface.style.transformOrigin = `${x}px ${y}px`;
    const reduced =
      reducedMotion ||
      matchMedia('(prefers-reduced-motion: reduce)').matches ||
      document.documentElement.classList.contains('reduce-motion');
    if (reduced) {
      surface.style.transform = 'none';
      surface.style.opacity = open ? '1' : '0';
      content.style.opacity = open ? '1' : '0';
      content.style.filter = 'none';
      content.style.clipPath = 'none';
      return;
    }
    const compact = `scale(${Math.min(1, 24 / Math.max(1, rect.width))}, ${Math.min(1, 24 / Math.max(1, rect.height))})`;
    if (!initialized.current) {
      surface.style.transform = compact;
      surface.style.opacity = '0';
      content.style.opacity = '0';
      content.style.filter = 'blur(6px)';
      initialized.current = true;
    }
    const material = animate(
      surface,
      { transform: open ? 'scale(1, 1)' : compact, opacity: open ? 1 : 0 },
      open
        ? {
            type: 'spring',
            duration: 0.25,
            bounce: 0.2,
            onComplete: () => {
              if (animationEpoch.current === epoch) {
                surface.style.transform = 'none';
                surface.style.opacity = '1';
              }
            },
          }
        : { duration: 0.15, ease: [0.23, 1, 0.32, 1] },
    );
    // The final readable state is the underlying style. Cancelling or changing
    // placement cannot leave a sampled blur/clip permanently on the text layer.
    const start = getComputedStyle(content);
    const from = { opacity: start.opacity, filter: start.filter };
    content.style.opacity = open ? '1' : '0';
    content.style.filter = open ? 'none' : 'blur(6px)';
    const foreground = content.animate(
      [from, { opacity: open ? '1' : '0', filter: open ? 'blur(0px)' : 'blur(6px)' }],
      { duration: open ? 200 : 150, easing: 'cubic-bezier(0.23,1,0.32,1)', fill: 'none' },
    );
    return () => {
      material.stop();
      foreground.cancel();
      if (open) {
        surface.style.transform = 'none';
        surface.style.opacity = '1';
      }
    };
  }, [
    open,
    present,
    positionReady,
    menuPlacement,
    retainedAnchor,
    origin,
    context.elements.domReference,
    refs.floating,
    reducedMotion,
  ]);
  if (!present) return null;
  return (
    <FloatingPortal>
      <FloatingFocusManager
        context={context}
        modal={false}
        initialFocus={preserveFocus ? -1 : 0}
        disabled={!open}
        returnFocus={!preserveFocus}
      >
        <div
          ref={refs.setFloating}
          {...getFloatingProps({
            className: `floating-menu floating-menu--${layout} ${className}`,
            style: {
              ...(pinnedPosition
                ? {
                    position: 'fixed',
                    left: pinnedPosition.left + scrollOffset.x,
                    top: pinnedPosition.top + scrollOffset.y,
                    transform: 'none',
                  }
                : floatingStyles),
              ...(lockPosition && open && !positionReady ? { visibility: 'hidden' } : {}),
            },
            'aria-label': label,
            'aria-hidden': !open || undefined,
            inert: !open,
            onKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
              if (
                !['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(
                  event.key,
                ) ||
                (event.target as HTMLElement).matches('input, textarea, select')
              )
                return;
              const buttons = [
                ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
                  '[data-menu-item]:not(:disabled)',
                ),
              ];
              if (!buttons.length) return;
              event.preventDefault();
              const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
              const next =
                event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? buttons.length - 1
                    : (index +
                        (event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 1) +
                        buttons.length) %
                      buttons.length;
              buttons[next].focus();
            },
          })}
          data-placement={menuPlacement}
          data-state={open ? 'open' : 'closed'}
        >
          <div ref={lens} className="dialog-lens floating-menu-lens" aria-hidden="true" />
          <div
            ref={interior}
            className="floating-menu-interior"
            role={layout === 'toolbar' ? 'toolbar' : undefined}
            aria-label={layout === 'toolbar' ? label : undefined}
          >
            <MenuContext.Provider
              value={{ close: () => onOpenChange(false), toolbar: layout === 'toolbar' }}
            >
              {shownChildren}
            </MenuContext.Provider>
          </div>
        </div>
      </FloatingFocusManager>
    </FloatingPortal>
  );
}
export interface FloatingMenuItemProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  'onSelect'
> {
  onSelect?: () => void;
  checked?: boolean;
  closeOnSelect?: boolean;
}
export function FloatingMenuItem({
  onSelect,
  checked,
  closeOnSelect = true,
  children,
  className = '',
  onPointerDown,
  ...props
}: FloatingMenuItemProps) {
  const menu = useContext(MenuContext);
  return (
    <button
      {...props}
      type="button"
      data-menu-item=""
      role={menu.toolbar ? undefined : checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
      aria-checked={menu.toolbar ? undefined : checked}
      aria-pressed={menu.toolbar ? checked : undefined}
      className={`floating-menu-item ${className}`}
      data-checked={checked || undefined}
      onPointerDown={(event) => {
        if (!(event.target as HTMLElement).closest('input')) event.preventDefault();
        onPointerDown?.(event);
      }}
      onClick={(event) => {
        props.onClick?.(event);
        if (!event.defaultPrevented) {
          onSelect?.();
          if (closeOnSelect) menu.close();
        }
      }}
    >
      {children}
    </button>
  );
}
export function FloatingMenuSeparator() {
  return <div className="floating-menu-separator" role="separator" />;
}
