export interface ConfirmDialogOptions {
  title: string;
  description: string;
  items?: string[];
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: 'primary' | 'danger';
}

interface Request extends ConfirmDialogOptions {
  id: number;
  resolve: (accepted: boolean) => void;
}

let nextId = 0;
let requests: Request[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());

/** Queue confirmations so concurrent operations cannot dismiss each other's prompt. */
export function confirmDialog(options: ConfirmDialogOptions): Promise<boolean> {
  return new Promise((resolve) => {
    requests = [...requests, { ...options, id: ++nextId, resolve }];
    emit();
  });
}

export const dialogRequests = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  current: () => requests[0] ?? null,
  settle(id: number, accepted: boolean) {
    if (requests[0]?.id !== id) return;
    const [request, ...rest] = requests;
    requests = rest;
    request!.resolve(accepted);
    emit();
  },
  cancelAll() {
    const pending = requests;
    requests = [];
    pending.forEach((request) => request.resolve(false));
    emit();
  },
};
