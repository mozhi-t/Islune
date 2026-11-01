/// <reference path="./styles.d.ts" />
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X, Sparkles } from 'lucide-react';
import type { InputHTMLAttributes, ReactNode } from 'react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import { installGlassRenderer } from './glass-renderer';
import { dialogRequests } from './dialog-requests';
import { installDialogMotion } from './dialog-motion';
import { Button, FooterForm } from './button';
export { Button, type ButtonProps } from './button';
export { GlassIconButton, type GlassIconButtonProps } from './glass-icon-button';
export { NavigationItem, type NavigationItemProps } from './navigation-item';
export {
  GlassSegmentedControl,
  type GlassSegmentedControlProps,
  type GlassSegmentOption,
} from './glass-segmented-control';
export {
  FloatingMenu,
  FloatingMenuItem,
  FloatingMenuSeparator,
  type FloatingMenuProps,
  type FloatingMenuAnchor,
  type FloatingMenuItemProps,
} from './floating-menu';
export { confirmDialog, type ConfirmDialogOptions } from './dialog-requests';
export { GlassSwitch, GlassSlider, type GlassSliderProps } from './controls';
export { Textarea, Select, Checkbox, type CheckboxProps } from './forms';
export { SettingGroup, SettingRow, Toggle, type SettingGroupProps } from './settings';
export { SettingChildren, type SettingChildrenProps } from './setting-children';
export { WindowTitleBar, type WindowTitleBarProps } from './window-title-bar';
export { Loading, QueryError } from './query-state';
export { PageHeader, type PageHeaderProps } from './page-header';
export { VirtualList, type VirtualListProps } from './virtual-list';
export * from './recipes';
export { ImagePreview, type ImagePreviewProps } from './image-preview';
export { Chart, Progress, type ChartProps, type ProgressProps } from './data-display';
export { uiClassNames, type UiClassName } from './style-catalog';
export { Text, Icon, Card, List, Layout, type LayoutProps } from './declarative-primitives';

export function GlassEffects() {
  useEffect(() => installGlassRenderer(document), []);
  return null;
}

const dialogDismissers = new WeakMap<HTMLElement, () => void>();
const DialogFooterTarget = createContext<HTMLElement | null>(null);
export function Input({ className = '', ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      data-autofocus={props.autoFocus ? '' : undefined}
      className={`input ${className}`}
    />
  );
}
export function Field({
  label,
  children,
  hint,
}: {
  label: string;
  children: ReactNode;
  hint?: string;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}
export function Empty({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty">
      <div className="empty-orbit" aria-hidden="true">
        <Sparkles size={21} strokeWidth={1.6} />
      </div>
      <h3>{title}</h3>
      {description && <p>{description}</p>}
      {action}
    </div>
  );
}
export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  size = 'default',
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  title: string;
  description?: string;
  children?: ReactNode;
  size?: 'default' | 'compact';
}) {
  const [footerTarget, setFooterTarget] = useState<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const motionRef = useRef<ReturnType<typeof installDialogMotion> | null>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const dismissRef = useRef(onOpenChange);
  dismissRef.current = onOpenChange;
  const setContentRef = useCallback((node: HTMLDivElement | null) => {
    motionRef.current?.dispose();
    motionRef.current = null;
    if (contentRef.current) dialogDismissers.delete(contentRef.current);
    contentRef.current = node;
    if (node) {
      dialogDismissers.set(node, () => dismissRef.current(false));
      motionRef.current = installDialogMotion(node);
      motionRef.current.setOpen(openRef.current);
    }
  }, []);
  useLayoutEffect(() => {
    motionRef.current?.setOpen(open);
  }, [open]);
  const previousOpen = useRef(false);
  const descriptionInBody = size === 'compact' && !!description;
  const returnFocus = useRef<HTMLElement | null>(null);
  if (open && !previousOpen.current && typeof document !== 'undefined') {
    const active = document.activeElement;
    if (!contentRef.current?.contains(active))
      returnFocus.current = active instanceof HTMLElement ? active : null;
  }
  previousOpen.current = open;
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="dialog-overlay" />
        <DialogPrimitive.Content
          className={`dialog-content dialog-${size}`}
          data-islune-dialog=""
          ref={setContentRef}
          onKeyDownCapture={(event) => {
            if (event.key !== 'Escape') motionRef.current?.finish();
          }}
          onPointerDownCapture={(event) => {
            if ((event.target as Element).closest('.dialog-interior')) motionRef.current?.finish();
          }}
          onEscapeKeyDown={(event) => {
            // A newly mounted inner layer can briefly share the document listener
            // with its parent. Resolve the currently open top layer at event time.
            const layers = document.querySelectorAll<HTMLElement>(
              '[data-islune-dialog][data-state="open"]',
            );
            const top = layers.item(layers.length - 1);
            if (top) {
              event.preventDefault();
              event.stopImmediatePropagation();
              dialogDismissers.get(top)?.();
            }
          }}
          onOpenAutoFocus={(event) => {
            const content = contentRef.current;
            const preferred = content?.querySelector<HTMLElement>('[data-autofocus], [autofocus]');
            if (preferred) {
              event.preventDefault();
              preferred.focus({ preventScroll: true });
            } else if (content?.contains(document.activeElement)) {
              event.preventDefault();
            }
          }}
          onCloseAutoFocus={(event) => {
            const target = returnFocus.current;
            if (target?.isConnected) {
              event.preventDefault();
              target.focus({ preventScroll: true });
            }
          }}
        >
          <div className="dialog-lens" aria-hidden="true" />
          <div className="dialog-interior">
            <div className="dialog-header">
              <div className="dialog-heading">
                <DialogPrimitive.Title>{title}</DialogPrimitive.Title>
                <DialogPrimitive.Close asChild>
                  <Button variant="ghost" className="dialog-close" aria-label="关闭">
                    <X size={18} />
                  </Button>
                </DialogPrimitive.Close>
              </div>
              {!descriptionInBody && (
                <DialogPrimitive.Description
                  className={description ? 'dialog-description' : 'sr-only'}
                >
                  {description || title}
                </DialogPrimitive.Description>
              )}
            </div>
            <DialogFooterTarget.Provider value={footerTarget}>
              {(children || descriptionInBody) && (
                <div className="dialog-body">
                  {descriptionInBody && (
                    <DialogPrimitive.Description className="dialog-description">
                      {description}
                    </DialogPrimitive.Description>
                  )}
                  {children}
                </div>
              )}
            </DialogFooterTarget.Provider>
            <div className="dialog-footer-slot" ref={setFooterTarget} />
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/** Keep actions visible while the body scrolls, including actions belonging to a form. */
export function DialogFooter({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  const target = useContext(DialogFooterTarget);
  const marker = useRef<HTMLSpanElement>(null);
  const generatedId = useId();
  const [formId, setFormId] = useState<string>();
  useLayoutEffect(() => {
    const form = marker.current?.closest('form');
    if (!form) return;
    if (!form.id) form.id = `dialog-form-${generatedId}`;
    setFormId(form.id);
  }, [generatedId]);
  const footer = (
    <FooterForm.Provider value={formId}>
      <div className={`dialog-footer ${className}`}>{children}</div>
    </FooterForm.Provider>
  );
  return (
    <>
      <span ref={marker} hidden aria-hidden="true" />
      {target ? createPortal(footer, target) : null}
    </>
  );
}

export function DialogHost() {
  const request = useSyncExternalStore(
    dialogRequests.subscribe,
    dialogRequests.current,
    () => null,
  );
  const lastRequest = useRef(request);
  if (request) lastRequest.current = request;
  useEffect(() => () => dialogRequests.cancelAll(), []);
  const shown = request ?? lastRequest.current;
  if (!shown) return null;
  const settle = (accepted: boolean) => dialogRequests.settle(shown.id, accepted);
  return (
    <Dialog
      key={shown.id}
      open={!!request}
      onOpenChange={(open) => {
        if (!open) settle(false);
      }}
      size="compact"
      title={shown.title}
      description={shown.description}
    >
      <DialogFooter>
        <Button data-autofocus="" onClick={() => settle(false)}>
          {shown.cancelLabel ?? '取消'}
        </Button>
        <Button variant={shown.variant ?? 'primary'} onClick={() => settle(true)}>
          {shown.confirmLabel ?? '确认'}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
export function GlassSurface({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={`glass ${className}`}>{children}</div>;
}
export function LiquidGlassGroup({ children }: { children: ReactNode }) {
  return <div className="liquid-group">{children}</div>;
}
export function LiquidButton({
  children,
  onClick,
  label,
  disabled,
}: {
  children: ReactNode;
  onClick?: () => void;
  label?: string;
  disabled?: boolean;
}) {
  return (
    <Button aria-label={label} className="liquid-button" onClick={onClick} disabled={disabled}>
      <span className="liquid-content">{children}</span>
    </Button>
  );
}
export function Badge({ children, color = 'blue' }: { children: ReactNode; color?: string }) {
  return <span className={`badge badge-${color}`}>{children}</span>;
}
