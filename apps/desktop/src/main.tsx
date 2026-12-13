import React, { lazy, Suspense } from 'react';
import ReactDOM from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router';
import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { App } from './app/App';
import { PrivacyGate, ReportPrivacyActivity } from './app/PrivacyGate';
import { StorageExitWarning } from './app/StorageExitWarning';
import { BundledPluginStartupWarning, shouldShowStartup, StartupGate } from './app/StartupGate';
import { useDesktopAppearance } from './shell/appearance';
import { SoftwareUpdateProvider } from './shell/SoftwareUpdate';
import { WindowCloseFlow } from './shell/WindowCloseFlow';
import { DialogHost, PageLoading, ToastProvider } from '@islune/ui';
import '@islune/ui/styles.css';
import './styles/app.css';
import './styles/window-material.css';
import './styles/storage-maintenance.css';

const VaultLocked = lazy(() =>
  import('./app/VaultLocked').then((module) => ({ default: module.VaultLocked })),
);
const PluginMarketplace = lazy(() => import('./pages/plugins/PluginMarketplace'));
const StorageMaintenance = lazy(() => import('./app/StorageMaintenance'));
const NotificationPopup = lazy(() => import('./components/NotificationPopup'));
const windowLabel = isTauri() ? getCurrentWindow().label : undefined;
const isNotificationPopup = windowLabel === 'notification-popup';
if (isNotificationPopup) document.documentElement.dataset.notificationPopup = '';
const isStorageMaintenance = windowLabel === 'storage-maintenance';
if ('__ISLUNE_STORAGE_ADOPTION__' in window) {
  history.replaceState(history.state, '', '/settings?section=sync');
}
const isMarketplace = isTauri()
  ? windowLabel === 'marketplace'
  : new URLSearchParams(location.search).get('window') === 'marketplace';

export const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, staleTime: 5_000 } },
});

function Workspace({ onStartupReady }: { onStartupReady?: () => void }) {
  useDesktopAppearance();
  const capture = '__ISLUNE_CAPTURE__' in window;
  const content = (
    <>
      {isTauri() && <ReportPrivacyActivity />}
      {isMarketplace ? (
        <Suspense
          fallback={<PageLoading className="plugin-market-state" label="正在加载插件商店" />}
        >
          <PluginMarketplace />
        </Suspense>
      ) : (
        <>
          <App onStartupReady={onStartupReady} />
          {windowLabel === 'main' && !onStartupReady && <BundledPluginStartupWarning />}
          <StorageExitWarning />
        </>
      )}
      <DialogHost />
      <ToastProvider />
    </>
  );
  if (isMarketplace || capture) return content;
  return (
    <SoftwareUpdateProvider started={!onStartupReady}>
      {isTauri() ? (
        <>
          <WindowCloseFlow />
          <PrivacyGate onStartupReady={onStartupReady}>{content}</PrivacyGate>
        </>
      ) : (
        content
      )}
    </SoftwareUpdateProvider>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {isNotificationPopup ? (
      <Suspense>
        <NotificationPopup />
      </Suspense>
    ) : isStorageMaintenance ? (
      <Suspense>
        <StorageMaintenance />
      </Suspense>
    ) : '__ISLUNE_VAULT_LOCKED__' in window ? (
      <Suspense>
        <VaultLocked />
      </Suspense>
    ) : (
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          {windowLabel === 'main' && shouldShowStartup() ? (
            <StartupGate>
              {(onStartupReady) => <Workspace onStartupReady={onStartupReady} />}
            </StartupGate>
          ) : (
            <Workspace />
          )}
        </BrowserRouter>
      </QueryClientProvider>
    )}
  </React.StrictMode>,
);
