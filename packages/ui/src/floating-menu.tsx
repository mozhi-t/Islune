import { Popover, Separator } from '@heroui/react';
import {
  createContext,
  useContext,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ComponentProps,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import {
  autoUpdate,
  flip,
  offset,
  shift,
  useFloating,
  type Placement,
  type VirtualElement,
} from '@floating-ui/react';
import { Button } from './button';
import { FieldVariantContext } from './field-context';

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
  lockPosition?: boolean;
  label: string;
  className?: string;
  backdrop?: ReactNode;
  children: ReactNode;
}
const MenuContext = createContext({ close: () => {}, toolbar: false, preserveFocus: false });
function anchorBounds(anchor: FloatingMenuAnchor | null) {
  if (anchor && 'getBoundingClientRect' in anchor) return anchor.getBoundingClientRect();
  return {
    left: anchor?.x ?? 0,
    top: anchor?.y ?? 0,
    width: anchor?.width ?? 0,
    height: anchor?.height ?? 0,
  };
}

/** HeroUI owns the overlay; Floating UI positions editor ranges and canvas points. */
export function FloatingMenu({
  open,
  onOpenChange,
  anchor,
  placement = 'bottom-start',
  layout = 'list',
  preserveFocus = false,
  lockPosition = false,
  label,
  className = '',
  backdrop,
  children,
}: FloatingMenuProps) {
  const trigger = useRef<HTMLSpanElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const focusOwner = useRef<Element | null>(null);
  useLayoutEffect(() => {
    if (open) {
      const active = document.activeElement;
      focusOwner.current =
        active === document.body || active === document.documentElement ? null : active;
    }
  }, [open]);
  const retainedAnchor = useRef(anchor);
  if (anchor) retainedAnchor.current = anchor;
  const currentAnchor = anchor ?? retainedAnchor.current;
  const positionReference = useMemo(() => {
    if (!currentAnchor || 'getBoundingClientRect' in currentAnchor) return currentAnchor;
    return {
      getBoundingClientRect: () =>
        DOMRect.fromRect({
          x: currentAnchor.x,
          y: currentAnchor.y,
          width: currentAnchor.width ?? 0,
          height: currentAnchor.height ?? 0,
        }),
    };
  }, [currentAnchor]);
  const cycle = useMemo(() => Symbol('anchor'), [anchor, open]);
  const { refs, x, y, isPositioned, middlewareData } = useFloating({
    open,
    placement,
    strategy: 'fixed',
    whileElementsMounted: autoUpdate,
    middleware: [
      offset(8),
      flip({ padding: 10 }),
      shift({ padding: 10, crossAxis: true }),
      {
        name: 'anchorCycle',
        options: cycle,
        fn: ({ elements }) => ({
          data: {
            cycle:
              elements.reference === positionReference ||
              ('contextElement' in elements.reference &&
                elements.reference.contextElement === positionReference)
                ? cycle
                : null,
          },
        }),
      },
    ],
  });
  useLayoutEffect(() => {
    refs.setPositionReference(positionReference);
  }, [positionReference, refs.setPositionReference]);
  const setPopover = useCallback(
    (node: HTMLDivElement | null) => {
      popover.current = node;
      refs.setFloating(node);
    },
    [refs.setFloating],
  );
  const [pinned, setPinned] = useState<{
    cycle: symbol;
    x: number;
    y: number;
    left: number;
    top: number;
  } | null>(null);
  const positioned = isPositioned && middlewareData.anchorCycle?.cycle === cycle;
  const rect = anchorBounds(currentAnchor);
  const locked = lockPosition && pinned?.cycle === cycle ? pinned : null;
  useLayoutEffect(() => {
    if (lockPosition && open && positioned && !locked)
      setPinned({ cycle, x, y, left: rect.left, top: rect.top });
  }, [lockPosition, open, positioned, locked, cycle, x, y, rect.left, rect.top]);
  const heroTrigger = useMemo(
    () => ({
      get current() {
        return retainedAnchor.current instanceof HTMLElement
          ? retainedAnchor.current
          : trigger.current;
      },
    }),
    [],
  );
  const Content = preserveFocus ? 'div' : Popover.Dialog;
  useLayoutEffect(() => {
    if (!open) return;
    const isTopLayer = () => {
      const layers = document.querySelectorAll(
        '.islune-menu-popover[data-state="open"], .islune-dialog-backdrop:not([data-exiting="true"])',
      );
      return layers.item(layers.length - 1) === popover.current;
    };
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !isTopLayer()) return;
      event.preventDefault();
      event.stopPropagation();
      onOpenChange(false);
    };
    // React Aria's non-modal popovers deliberately omit pointer dismissal.
    // Editor toolbars need it without moving focus away from the document.
    const dismissOutside = (event: PointerEvent) => {
      if (!isTopLayer() || !(event.target instanceof Node)) return;
      if (event.composedPath().includes(popover.current!)) return;
      if (currentAnchor instanceof HTMLElement && currentAnchor.contains(event.target)) return;
      onOpenChange(false);
    };
    const dismissOnFocusOutside = (event: FocusEvent) => {
      if (!preserveFocus || !isTopLayer() || !(event.target instanceof Node)) return;
      if (popover.current?.contains(event.target) || focusOwner.current?.contains(event.target))
        return;
      if (currentAnchor instanceof HTMLElement && currentAnchor.contains(event.target)) return;
      onOpenChange(false);
    };
    document.addEventListener('keydown', dismiss, true);
    document.addEventListener('pointerdown', dismissOutside, true);
    document.addEventListener('focusin', dismissOnFocusOutside, true);
    return () => {
      document.removeEventListener('keydown', dismiss, true);
      document.removeEventListener('pointerdown', dismissOutside, true);
      document.removeEventListener('focusin', dismissOnFocusOutside, true);
    };
  }, [open, currentAnchor, preserveFocus, onOpenChange]);
  const lastPosition = useRef({ x, y });
  const currentX = locked ? locked.x + rect.left - locked.left : x;
  const currentY = locked ? locked.y + rect.top - locked.top : y;
  if (open && positioned) lastPosition.current = { x: currentX, y: currentY };
  const positionStyle = {
    '--floating-menu-x': `${open ? currentX : lastPosition.current.x}px`,
    '--floating-menu-y': `${open ? currentY : lastPosition.current.y}px`,
    position: 'fixed' as const,
    left: open ? currentX : lastPosition.current.x,
    top: open ? currentY : lastPosition.current.y,
    right: 'auto',
    bottom: 'auto',
    maxWidth: 'calc(100vw - 20px)',
    maxHeight: 'calc(100dvh - 20px)',
    visibility: open && !positioned ? ('hidden' as const) : undefined,
  };
  if (typeof document === 'undefined') return null;
  return (
    <>
      {createPortal(
        <span
          ref={trigger}
          aria-hidden="true"
          style={{
            position: 'fixed',
            pointerEvents: 'none',
            visibility: 'hidden',
            left: rect.left,
            top: rect.top,
            width: Math.max(1, rect.width),
            height: Math.max(1, rect.height),
          }}
        />,
        document.body,
      )}
      <Popover.Content
        ref={setPopover}
        triggerRef={heroTrigger}
        isOpen={open}
        // React Aria closes non-modal popovers on ancestor scrolling. Editor
        // ranges track that scrolling, so their dismissal is owned above.
        onOpenChange={preserveFocus ? undefined : onOpenChange}
        isNonModal
        shouldCloseOnInteractOutside={(element) =>
          !(currentAnchor instanceof HTMLElement && currentAnchor.contains(element))
        }
        placement={
          placement.replace('-', ' ') as ComponentProps<typeof Popover.Content>['placement']
        }
        offset={8}
        containerPadding={10}
        className={`islune-menu-popover floating-menu floating-menu--${layout} ${className}`}
        data-state={open ? 'open' : 'closed'}
        render={(domProps) => (
          <div {...domProps} style={{ ...domProps.style, ...positionStyle }} aria-label={label} />
        )}
      >
        {backdrop}
        <Content aria-label={label} className="floating-menu-content">
          <div
            className="floating-menu-interior"
            role={layout === 'toolbar' ? 'toolbar' : 'menu'}
            aria-label={label}
            onKeyDown={(event) => {
              if (
                !['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(
                  event.key,
                ) ||
                (event.target as HTMLElement).matches('input, textarea, select')
              )
                return;
              const buttons = Array.from(
                event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
              ).filter((button) => button.getClientRects().length && !button.closest('[inert]'));
              const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
              const next =
                event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? buttons.length - 1
                    : (current +
                        (['ArrowUp', 'ArrowLeft'].includes(event.key) ? -1 : 1) +
                        buttons.length) %
                      buttons.length;
              event.preventDefault();
              buttons[next]?.focus();
            }}
          >
            <MenuContext.Provider
              value={{
                close: () => onOpenChange(false),
                toolbar: layout === 'toolbar',
                preserveFocus,
              }}
            >
              <FieldVariantContext.Provider value="secondary">
                {children}
              </FieldVariantContext.Provider>
            </MenuContext.Provider>
          </div>
        </Content>
      </Popover.Content>
    </>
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
    <Button
      {...props}
      variant="ghost"
      preventFocusOnPress={menu.preserveFocus}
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
    </Button>
  );
}
export function FloatingMenuSeparator() {
  return <Separator className="floating-menu-separator" />;
}
