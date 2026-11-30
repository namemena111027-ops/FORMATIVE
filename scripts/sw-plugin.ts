import type { Plugin } from 'vite';

/**
 * Emits a versioned service worker (sw.js) that precaches the built app shell.
 * The cache name embeds app version + commit so each deploy gets a fresh cache
 * and old caches are deleted on activate. The SW never forces a reload: the
 * app shows an "update available" prompt and the user decides when to reload.
 */
export function serviceWorkerPlugin(opts: { version: string }): Plugin {
  return {
    name: 'formative-sw',
    apply: 'build',
    generateBundle(_options, bundle) {
      // the ML runtime (ml/, ~15 MB) is cached when first used, not at install
      const files = Object.keys(bundle).filter((f) => !f.endsWith('.map') && !f.startsWith('ml/'));
      const assets = ['./', ...files.map((f) => `./${f}`)];
      const source = `/* FORMATIVE service worker — generated at build time */
const CACHE = 'formative-${opts.version}';
const PRECACHE = ${JSON.stringify(assets)};
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)));
});
self.addEventListener('message', (event) => {
  if (event.data === 'skip-waiting') self.skipWaiting();
});
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('formative-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // ignoreVary: hosts may send "Vary: Origin", and module scripts/styles are
  // requested with an Origin header while the precache requests were not, so a
  // Vary-respecting lookup would miss our own (immutable, hashed) files.
  event.respondWith(
    caches.match(req, { ignoreSearch: true, ignoreVary: true }).then((hit) => {
      if (hit) return hit;
      return fetch(req).then((res) => {
        if (res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      }).catch(() => (req.mode === 'navigate' ? caches.match('./', { ignoreVary: true }) : Response.error()));
    })
  );
});
`;
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}
