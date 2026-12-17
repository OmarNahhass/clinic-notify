import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from './App';
import { SessionProvider } from './auth/session';
import { LanguageProvider } from './i18n';
import './index.css';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: true, // staff switch between this and the EHR all day; show fresh data on return
    },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      {/* Session outside the language: switching language rebuilds the screens, never the login */}
      <SessionProvider>
        <LanguageProvider>
          <App />
        </LanguageProvider>
      </SessionProvider>
    </QueryClientProvider>
  </StrictMode>
);
