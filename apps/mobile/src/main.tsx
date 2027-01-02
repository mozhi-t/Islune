import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { createRoot } from 'react-dom/client';
import '@islune/ui/styles.css';
import '@islune/ui/recipes/desktop-shell.css';
import '@islune/ui/recipes/pages-plugins-plugins.css';
import { App } from './App';
import './styles.css';
import './phone.css';

const client = new QueryClient({
  defaultOptions: {
    queries: { retry: false, refetchOnWindowFocus: false, networkMode: 'always' },
    mutations: { networkMode: 'always' },
  },
});
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={client}>
    <MemoryRouter>
      <App />
    </MemoryRouter>
  </QueryClientProvider>,
);
