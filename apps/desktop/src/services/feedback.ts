import { useAppStore, type ToastOptions } from '../stores/app';

function feedback(kind: string) {
  return (message: string, options?: ToastOptions) =>
    useAppStore.getState().notify(message, kind, options);
}

export const toast = {
  danger: feedback('error'),
  success: feedback('success'),
  warning: feedback('warning'),
  info: feedback('info'),
  close: (id: string) => useAppStore.getState().dismissToast(id),
};
