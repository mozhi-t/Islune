// Keep the plugin surface identical to the host's shared component library.
export * from '@islune/ui';

import type { ReactNode } from 'react';
import { invokePlugin } from '../web';
import { DialogHost, ToastProvider, toast } from '@islune/ui';

/** Mount once at the root of an independent plugin page. Import ./styles.css too. */
export function PluginUIProvider({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <DialogHost />
      <ToastProvider />
    </>
  );
}

/** The authenticated host decides whether this page should show a foreground toast. */
export async function notify(
  title: string,
  {
    body = '',
    temporary = true,
    kind = 'info',
    priority = 5,
  }: {
    body?: string;
    temporary?: boolean;
    kind?: 'success' | 'info' | 'error';
    priority?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
  } = {},
) {
  const foreground = await invokePlugin<boolean>('notifications.send', {
    title,
    body,
    temporary,
    kind,
    priority,
  });
  if (foreground)
    toast(title, {
      description: body,
      variant: kind === 'error' ? 'danger' : kind === 'info' ? 'default' : 'success',
    });
}
