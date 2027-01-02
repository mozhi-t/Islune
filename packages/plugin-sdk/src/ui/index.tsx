// Keep the plugin surface identical to the host's shared component library.
export * from '@islune/ui';

import { useEffect, type ReactNode } from 'react';
import { getPluginDevice } from '../device';
import { invokePlugin } from '../web';
import { DialogHost, ToastProvider, toast } from '@islune/ui';

export { getPluginDevice, type PluginDevice } from '../device';

/** Return true to consume Back inside the current page. The host handles overlays first. */
export function usePluginBack(
  handle: () => boolean,
  { capture = false }: { capture?: boolean } = {},
) {
  useEffect(() => {
    if (getPluginDevice() !== 'mobile') return;
    function back(event: Event) {
      if (!event.defaultPrevented && handle()) event.preventDefault();
    }
    window.addEventListener('islune-back', back, capture);
    return () => window.removeEventListener('islune-back', back, capture);
  }, [handle, capture]);
}

/**
 * Receive a launch from the host after an embedded page reports it is ready.
 * Only the parent may deliver the selected command or search payload.
 */
export function usePluginLaunch(handle: (launch: { command?: string; payload?: unknown }) => void) {
  useEffect(() => {
    if (window.parent === window) return;
    function accept(event: MessageEvent) {
      if (event.source !== window.parent || event.data?.type !== 'islune-plugin-launch') return;
      const { command, payload } = event.data;
      if (command !== undefined && typeof command !== 'string') return;
      handle({ command, payload });
    }
    window.addEventListener('message', accept);
    return () => window.removeEventListener('message', accept);
  }, [handle]);
}

/** Only mount the selected branch, so hidden forms do not fetch or save twice. */
export function DeviceView({ desktop, mobile }: { desktop: ReactNode; mobile: ReactNode }) {
  return getPluginDevice() === 'mobile' ? mobile : desktop;
}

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
