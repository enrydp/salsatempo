import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';

// Auto-refresh immediately whenever a new PWA Service Worker takes control
if ('serviceWorker' in navigator) {
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading) return;
    reloading = true;
    window.location.reload();
  });

  // Check for updated GitHub Pages deployment whenever the app returns to foreground
  const checkUpdate = () => {
    navigator.serviceWorker.getRegistration().then((reg) => {
      if (reg) void reg.update();
    });
  };
  window.addEventListener('load', checkUpdate);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkUpdate();
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
