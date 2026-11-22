import React, { lazy, Suspense } from 'react';
import ReactDOM from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router';
import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { App } from './app/App';
import { StorageExitWarning } from './app/StorageExitWarning';
import { DialogHost, ToastProvider } from '@islune/ui';
import '@islune/ui/styles.css';
import '@islune/ui/fonts.css';
import './styles/app.css';
import './styles/window-material.css';
import './styles/storage-maintenance.css';

const VaultLocked = lazy(() =>
  import('./app/VaultLocked').then((module) => ({ default: module.VaultLocked })),
);
const PluginMarketplace = lazy(() => import('./pages/plugins/PluginMarketplace'));
const StorageMaintenance = lazy(() => import('./app/StorageMaintenance'));
const isStorageMaintenance = isTauri() && getCurrentWindow().label === 'storage-maintenance';
const isMarketplace = isTauri()
  ? getCurrentWindow().label === 'marketplace'
  : new URLSearchParams(location.search).get('window') === 'marketplace';

export const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, staleTime: 5_000 } },
});
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {isStorageMaintenance ? (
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
          {isMarketplace ? (
            <Suspense>
              <PluginMarketplace />
            </Suspense>
          ) : (
            <>
              <App />
              <StorageExitWarning />
            </>
          )}
          <DialogHost />
          <ToastProvider />
        </BrowserRouter>
      </QueryClientProvider>
    )}
  </React.StrictMode>,
);
