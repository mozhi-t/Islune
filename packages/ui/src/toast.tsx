import { Toast as HeroToast, toast } from '@heroui/react';
import { useEffect, type HTMLAttributes } from 'react';

export function ToastProvider() {
  return <HeroToast.Provider placement="top" aria-label="消息通知" />;
}

/** Existing store entries retain their lifecycle; HeroUI owns presentation and accessibility. */
export function Toast({
  children,
  kind = 'success',
}: HTMLAttributes<HTMLDivElement> & { kind?: string }) {
  useEffect(() => {
    const id = toast(children ?? '', {
      variant: kind === 'error' ? 'danger' : kind === 'success' ? 'success' : 'default',
      timeout: 0,
    });
    return () => toast.close(id);
  }, [children, kind]);
  return null;
}
