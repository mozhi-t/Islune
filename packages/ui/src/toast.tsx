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
    let active = true;
    key.current = toast(children ?? '', {
      timeout: duration,
      onClose: () => {
        if (active) close.current?.();
      },
    });
    return () => {
      active = false;
      if (key.current) toast.close(key.current);
      key.current = null;
    };
  }, []);
  useEffect(() => {
    if (!key.current) return;
    toast.update(key.current, children ?? '', {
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
    });
  }, [children, kind, duration, description, action]);
  return null;
}
