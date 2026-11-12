import React, { lazy, Suspense } from 'react';
import ReactDOM from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router';
import { App } from './app/App';
import { DialogHost, ToastProvider } from '@islune/ui';
import '@islune/ui/styles.css';
import '@islune/ui/fonts.css';
import './styles/app.css';
import './styles/window-material.css';

const VaultLocked = lazy(() =>
  import('./app/VaultLocked').then((module) => ({ default: module.VaultLocked })),
);

export const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, staleTime: 5_000 } },
});
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {'__ISLUNE_VAULT_LOCKED__' in window ? (
      <Suspense>
        <VaultLocked />
      </Suspense>
    ) : (
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <App />
          <DialogHost />
          <ToastProvider />
        </BrowserRouter>
      </QueryClientProvider>
    )}
  </React.StrictMode>,
);
