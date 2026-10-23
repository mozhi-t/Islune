import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X, LoaderCircle } from 'lucide-react';
import { motion } from 'motion/react';
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react';
import { useId, useLayoutEffect, useRef, useState } from 'react';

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
      disabled={props.disabled || busy}
      className={`button button-${variant} ${className}`}
    >
      {busy && <LoaderCircle size={15} className="spin" />}
      {children}
    </button>
  );
}
export function Input({ className = '', ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={`input ${className}`} />;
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
      <div className="empty-orbit">✦</div>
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
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="dialog-overlay" />
        <DialogPrimitive.Content className="dialog-content">
          <div className="dialog-heading">
            <DialogPrimitive.Title>{title}</DialogPrimitive.Title>
            <DialogPrimitive.Close asChild>
              <Button variant="ghost" aria-label="关闭">
                <X size={18} />
              </Button>
            </DialogPrimitive.Close>
          </div>
          <DialogPrimitive.Description className={description ? 'muted' : 'sr-only'}>
            {description || title}
          </DialogPrimitive.Description>
          {children}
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
  const ref = useRef<HTMLDivElement>(null);
  const id = `liquid-${useId().replaceAll(':', '')}`;
  const [shapes, setShapes] = useState<{ x: number; y: number; w: number; h: number }[]>([]);
  useLayoutEffect(() => {
    const group = ref.current;
    if (!group) return;
    let frame = 0;
    const measure = () => {
      const parent = group.getBoundingClientRect();
      const next = [...group.querySelectorAll<HTMLButtonElement>('.liquid-button')].map((el) => {
        const box = el.getBoundingClientRect();
        return { x: box.x - parent.x, y: box.y - parent.y, w: box.width, h: box.height };
      });
      setShapes((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
    };
    const animate = () => {
      cancelAnimationFrame(frame);
      const until = performance.now() + 400;
      const tick = () => {
        measure();
        if (performance.now() < until) frame = requestAnimationFrame(tick);
      };
      tick();
    };
    const observer = new ResizeObserver(measure);
    observer.observe(group);
    measure();
    group.addEventListener('pointerenter', animate);
    group.addEventListener('pointerleave', animate);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      group.removeEventListener('pointerenter', animate);
      group.removeEventListener('pointerleave', animate);
    };
  }, [children]);
  return (
    <div className="liquid-group" ref={ref}>
      <svg width="0" height="0" aria-hidden>
        <defs>
          <filter id={id} x="-25%" y="-40%" width="150%" height="180%">
            <feGaussianBlur in="SourceGraphic" stdDeviation="5" result="blur" />
            <feColorMatrix
              in="blur"
              mode="matrix"
              values="1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 24 -10"
            />
          </filter>
        </defs>
      </svg>
      <div className="liquid-material" aria-hidden style={{ filter: `url(#${id})` }}>
        {shapes.map((shape, i) => (
          <span key={i} style={{ left: shape.x, top: shape.y, width: shape.w, height: shape.h }} />
        ))}
      </div>
      {children}
    </div>
  );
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
    <motion.button
      type="button"
      aria-label={label}
      className="liquid-button"
      whileHover={{ scale: 1.02 }}
      whileTap={{ scale: 0.97 }}
      transition={{ type: 'spring', stiffness: 320, damping: 28 }}
      onClick={onClick}
    >
      <span className="liquid-background" />
      <span className="liquid-content">{children}</span>
    </motion.button>
  );
}
export function Badge({ children, color = 'blue' }: { children: ReactNode; color?: string }) {
  return <span className={`badge badge-${color}`}>{children}</span>;
}
