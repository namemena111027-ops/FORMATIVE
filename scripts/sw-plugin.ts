import type { Plugin } from 'vite';

/**
 * Emits a versioned service worker (sw.js) that precaches the built app shell.
 * The cache name embeds app version + commit so each deploy gets a fresh cache
 * and old caches are deleted on activate. The SW never forces a reload: the
 * app shows an "update available" prompt and the user decides when to reload.
 *
 * The worker keeps the step its install / activation has reached and answers
 * a 'formative-sw-phase' message on the port sent with it. The E2E helper asks
 * an installing worker that never finishes (seen in WebKit CI) which step it
 * stopped at; nothing in the app depends on it.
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
// the step install / activation has reached (answered to 'formative-sw-phase')
let phase = 'evaluated';
self.addEventListener('install', (event) => {
  phase = 'install: opening the cache';
  event.waitUntil(
    caches.open(CACHE)
      .then((c) => { phase = 'install: cache open, adding ' + PRECACHE.length + ' files'; return c.addAll(PRECACHE); })
      .then(() => { phase = 'install: precached'; }, (err) => { phase = 'install: failed (' + err + ')'; throw err; })
  );
});
self.addEventListener('message', (event) => {
  if (event.data === 'skip-waiting') self.skipWaiting();
  if (event.data === 'formative-sw-phase' && event.ports[0]) event.ports[0].postMessage({ phase, cache: CACHE });
});
self.addEventListener('activate', (event) => {
  phase = 'activate: removing old caches';
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('formative-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => { phase = 'activate: claiming clients'; return self.clients.claim(); })
      .then(() => { phase = 'activated'; })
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
