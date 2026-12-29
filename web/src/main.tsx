import '@fontsource-variable/hanken-grotesk';
import { QueryClientProvider } from '@tanstack/react-query';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import './styles/index.css';
import { App } from './app/App';
import { Crash } from './components/Crash';
import { queryClient } from './lib/api';

if ('serviceWorker' in navigator && import.meta.env.PROD)
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  });

createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={queryClient}>
    <BrowserRouter>
      <Crash at="">
        <App />
      </Crash>
    </BrowserRouter>
  </QueryClientProvider>,
);
