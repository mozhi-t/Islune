// Keep the plugin surface identical to the host's shared component library.
export * from '@islune/ui';

import type { ReactNode } from 'react';
import { DialogHost, ToastProvider } from '@islune/ui';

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
