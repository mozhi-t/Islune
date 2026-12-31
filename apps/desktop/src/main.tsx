import React, { lazy, Suspense, useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import { QueryClient, QueryClientProvider, queryOptions, useQuery } from '@tanstack/react-query';
import { BrowserRouter, useNavigate } from 'react-router';
import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { App } from './app/App';
import { pendingSetup } from './app/onboarding/setup';
import { PrivacyGate, ReportPrivacyActivity } from './app/PrivacyGate';
import { StorageExitWarning } from './app/StorageExitWarning';
import { PluginStartupWarning, shouldShowStartup, StartupGate } from './app/StartupGate';
import { useDesktopAppearance, useDesktopPreferences } from './shell/appearance';
import { settings } from './services/core';
import { closeMode, useGeneralPreferences } from './services/general-preferences';
import { useAppStore } from './stores/app';
import { WindowChrome } from './shell/WindowChrome';
import { SoftwareUpdateProvider } from './shell/SoftwareUpdate';
import { WindowCloseFlow } from './shell/WindowCloseFlow';
import { DialogHost, PageLoading, QueryError, ToastProvider } from '@islune/ui';
import '@islune/ui/styles.css';
import './styles/app.css';
import './styles/window-material.css';
import './styles/storage-maintenance.css';

const VaultLocked = lazy(() =>
  import('./app/VaultLocked').then((module) => ({ default: module.VaultLocked })),
);
const SetupWizard = lazy(() => import('./app/onboarding/SetupWizard'));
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

const setupQuery = queryOptions({
  queryKey: ['onboarding'],
  queryFn: async () => {
    const completed = await settings.get<boolean>('onboarding.completed');
    return completed === false
      ? pendingSetup(completed, await settings.get<string>('onboarding.step'))
      : null;
  },
  networkMode: 'always',
  staleTime: Infinity,
});

function DesktopSetup({ entry, onEnter }: { entry: string; onEnter: () => void }) {
  const preferences = useDesktopPreferences();
  const general = useGeneralPreferences();
  if (preferences.isPending || general.isPending) return <PageLoading />;
  if (preferences.isError)
    return <QueryError error={preferences.error} retry={preferences.refetch} />;
  if (general.isError) return <QueryError error={general.error} retry={general.refetch} />;
  return (
    <Suspense fallback={<PageLoading />}>
      <SetupWizard
        mode="desktop"
        entry={entry}
        chrome={<WindowChrome />}
        initial={{
          theme: preferences.data?.theme ?? 'system',
          reduceMotion: !!preferences.data?.reduceMotion,
          closeMode: closeMode(general.data),
        }}
        onEnter={onEnter}
      />
    </Suspense>
  );
}

function MainWindow({ onStartupReady }: { onStartupReady?: () => void }) {
  const [entered, setEntered] = useState(false);
  const navigate = useNavigate();
  const setup = useQuery(setupQuery);
  useEffect(() => {
    // A previous launch may have stopped midway through initialization.
    if (setup.data || setup.isError) onStartupReady?.();
  }, [setup.data, setup.isError, onStartupReady]);
  function workspace(ready?: () => void) {
    return (
      <>
        <App onStartupReady={ready} />
        {!ready && <PluginStartupWarning />}
      </>
    );
  }
  if (entered) return <StartupGate>{workspace}</StartupGate>;
  if (setup.isPending) return null;
  if (setup.isError) return <QueryError error={setup.error} retry={setup.refetch} />;
  if (!setup.data) return workspace(onStartupReady);
  return (
    <DesktopSetup
      entry={setup.data.step}
      onEnter={() => {
        queryClient.setQueryData(['onboarding'], null);
        useAppStore.setState({ tour: 'first' });
        navigate('/', { replace: true });
        setEntered(true);
      }}
    />
  );
}

function Workspace({ onStartupReady }: { onStartupReady?: () => void }) {
  useDesktopAppearance();
  const capture = '__ISLUNE_CAPTURE__' in window;
  const touring = useAppStore((state) => !!state.tour);
  const setup = useQuery({ ...setupQuery, enabled: false });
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
          {windowLabel === 'main' && !capture ? (
            <MainWindow onStartupReady={onStartupReady} />
          ) : (
            <App onStartupReady={onStartupReady} />
          )}
          <StorageExitWarning />
        </>
      )}
      <DialogHost />
      <ToastProvider />
    </>
  );
  if (isMarketplace || capture) return content;
  return (
    <SoftwareUpdateProvider
      started={!onStartupReady && !touring && (!isTauri() || setup.data === null)}
    >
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
      <QueryClientProvider client={queryClient}>
        <Suspense>
          <VaultLocked />
        </Suspense>
      </QueryClientProvider>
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
