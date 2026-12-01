// First, so toast styles get the page's style nonce (see lib/cspNonceSetup.ts).
import './lib/cspNonceSetup';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { MotionConfig } from 'framer-motion';
import { AppRoot } from './AppRoot';
import '@fontsource-variable/atkinson-hyperlegible-next';
// Downloaded only where text uses it: the landing page headings.
import '@fontsource-variable/literata/wght.css';
import '@fontsource/atkinson-hyperlegible-mono/400.css';
import '@fontsource/atkinson-hyperlegible-mono/500.css';
import './index.css';
import { initializeTheme } from './theme';
import { LanguageProvider } from './lib/LanguageContext';
import { ThemeProvider } from './lib/ThemeProvider';
// The subpath, not the package root: the root also exports the API schemas (zod), which the
// first page does not need.
import ErrorBoundary from '@ag-extension/shared/ErrorBoundary';
import { AppToaster } from './components/AppToaster';
import { queryClient } from './lib/queryClient';
import { startErrorReporting } from './lib/errorReporting';
// Global console silencing for production logging compliance
if (!import.meta.env.DEV) {
  const noop = () => {};
  console.log = noop;
  console.info = noop;
  console.debug = noop;
}

// Register PWA Service Worker for offline field operations and caching
if ('serviceWorker' in navigator && typeof window !== 'undefined') {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(error => {
      console.warn('Service worker registration failed:', error);
    });
  });
}

// Initialize theme before rendering
initializeTheme();
// Uncaught errors reach /api/errors; the server forwards them to Sentry when configured.
startErrorReporting();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary reportingEndpoint={import.meta.env.PROD ? '/api/errors' : undefined}>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <LanguageProvider>
            <ThemeProvider>
              <AppToaster />
              <MotionConfig
                reducedMotion="user"
                transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
              >
                <AppRoot />
              </MotionConfig>
            </ThemeProvider>
          </LanguageProvider>
        </BrowserRouter>
      </QueryClientProvider>
    </ErrorBoundary>
  </React.StrictMode>
);
