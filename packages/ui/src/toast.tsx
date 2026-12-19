import { Toast as HeroToast, toast } from '@heroui/react';
import { useEffect, useRef, type HTMLAttributes } from 'react';

export function ToastProvider() {
  return (
    <HeroToast.Provider className="islune-toast-region" placement="top" aria-label="消息通知" />
  );
}

/** Existing store entries retain their lifecycle; HeroUI owns presentation and accessibility. */
export function Toast({
  children,
  kind = 'success',
  duration = 5000,
  description,
  action,
  onClose,
}: Omit<HTMLAttributes<HTMLDivElement>, 'onClose'> & {
  kind?: string;
  duration?: number;
  description?: string;
  action?: { label: string; onPress: () => void; disabled?: boolean };
  onClose?: () => void;
}) {
  const key = useRef<string | null>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    return () => {
      const id = key.current;
      key.current = null;
      if (id) toast.close(id);
    };
  }, []);
  useEffect(() => {
    // Strict Mode replays mount effects. Don't enqueue a toast for the discarded mount.
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      const options = {
        description,
        variant:
          kind === 'error'
            ? 'danger'
            : kind === 'success'
              ? 'success'
              : kind === 'warning'
                ? 'warning'
                : 'default',
        timeout: duration,
        actionProps: action
          ? { children: action.label, onPress: action.onPress, isDisabled: action.disabled }
          : undefined,
      } satisfies NonNullable<Parameters<typeof toast.update>[2]>;
      if (key.current) toast.update(key.current, children ?? '', options);
      else
        key.current = toast(children ?? '', {
          ...options,
          onClose: () => {
            if (key.current) close.current?.();
          },
        });
    });
    return () => {
      cancelled = true;
    };
  }, [children, kind, duration, description, action]);
  return null;
}
