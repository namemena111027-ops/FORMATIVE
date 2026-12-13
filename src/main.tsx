import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './components/App';
import './styles/app.css';
import './styles/design-spec.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// PWA (§64): offline shell. Updates are never forced: a waiting worker only
// activates when the user reloads.
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register(`${import.meta.env.BASE_URL}sw.js`)
      .then((reg) => {
        reg.addEventListener('updatefound', () => {
          const w = reg.installing;
          w?.addEventListener('statechange', () => {
            if (w.state === 'installed' && navigator.serviceWorker.controller) {
              const el = document.createElement('div');
              el.className = 'banner info update';
              el.textContent = document.documentElement.lang === 'en' ? 'A new version is available — save your work and reload to update.' : '有新版本可用 — 保存作品後重新整理即可更新。';
              document.body.appendChild(el);
            }
          });
        });
      })
      .catch(() => {});
  });
}
