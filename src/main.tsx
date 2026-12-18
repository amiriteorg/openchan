import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/instrument-serif/400.css';
import '@fontsource/instrument-serif/400-italic.css';
import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import '@fontsource-variable/caveat';
import './index.css';
import App from './App';
import { WorkspaceProvider } from './lib/store';
import { UIProvider } from './lib/ui';
import { loadUploads } from './lib/uploads';

const nativeApp = !!(window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.();
if ('serviceWorker' in navigator && import.meta.env.PROD && !nativeApp) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {
      // Service worker is a progressive enhancement; ignore failures.
    });
  });
}

loadUploads().finally(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <WorkspaceProvider>
        <UIProvider>
          <App />
        </UIProvider>
      </WorkspaceProvider>
    </StrictMode>,
  );
});
