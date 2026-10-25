import React from 'react';
import ReactDOM from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router';
import { App } from './app/App';
import { DialogHost, GlassEffects } from '@islune/ui';
import '@islune/ui/styles.css';
import './styles/app.css';
import './styles/window-material.css';

export const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, staleTime: 5_000 } },
});
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <GlassEffects />
        <App />
        <DialogHost />
      </BrowserRouter>
    </QueryClientProvider>
  </React.StrictMode>,
);
