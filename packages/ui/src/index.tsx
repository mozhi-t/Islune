import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X, LoaderCircle, Sparkles } from 'lucide-react';
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react';
import { useCallback, useEffect, useRef } from 'react';
import { installGlassRenderer } from './glass-renderer';
export { GlassSwitch, GlassSlider, type GlassSliderProps } from './controls';

export function GlassEffects() {
  useEffect(() => installGlassRenderer(document), []);
  return null;
}

const dialogDismissers = new WeakMap<HTMLElement, () => void>();

export function Button({
  children,
  variant = 'default',
  busy,
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'default' | 'primary' | 'ghost' | 'danger';
  busy?: boolean;
}) {
  return (
    <button
      {...props}
      type={props.type ?? 'button'}
      aria-busy={busy || props['aria-busy']}
      disabled={props.disabled || busy}
      className={`button button-${variant} ${className}`}
    >
      {busy && <LoaderCircle size={15} className="spin" aria-hidden="true" />}
      {children}
    </button>
  );
}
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
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
}) {
  const contentRef = useRef<HTMLDivElement>(null);
  const dismissRef = useRef(onOpenChange);
  dismissRef.current = onOpenChange;
  const setContentRef = useCallback((node: HTMLDivElement | null) => {
    if (contentRef.current) dialogDismissers.delete(contentRef.current);
    contentRef.current = node;
    if (node) dialogDismissers.set(node, () => dismissRef.current(false));
  }, []);
  const previousOpen = useRef(false);
  const returnFocus = useRef<HTMLElement | null>(null);
  if (open && !previousOpen.current && typeof document !== 'undefined') {
    returnFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }
  previousOpen.current = open;
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="dialog-overlay" />
        <DialogPrimitive.Content
          className="dialog-content"
          data-islune-dialog=""
          ref={setContentRef}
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
          <div className="dialog-header">
            <div className="dialog-heading">
              <DialogPrimitive.Title>{title}</DialogPrimitive.Title>
              <DialogPrimitive.Close asChild>
                <Button variant="ghost" className="dialog-close" aria-label="关闭">
                  <X size={18} />
                </Button>
              </DialogPrimitive.Close>
            </div>
            <DialogPrimitive.Description className={description ? 'dialog-description' : 'sr-only'}>
              {description || title}
            </DialogPrimitive.Description>
          </div>
          <div className="dialog-body">{children}</div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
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
}: {
  children: ReactNode;
  onClick?: () => void;
  label?: string;
}) {
  return (
    <Button aria-label={label} className="liquid-button" onClick={onClick}>
      <span className="liquid-content">{children}</span>
    </Button>
  );
}
export function Badge({ children, color = 'blue' }: { children: ReactNode; color?: string }) {
  return <span className={`badge badge-${color}`}>{children}</span>;
}
