import { expect, test, type Page } from '@playwright/test';

/** Minimal typed view of the in-page engine used to verify real document data (not just UI). */
export interface DocSnapshot {
  name: string;
  rev: number;
  nodes: Record<string, { id: string; type: string; name: string; parent: string | null; transform: number[]; visible: boolean; locked: boolean; opacity: number; blendMode: string; mask: unknown; children?: string[]; geometry?: { subpaths: Array<{ closed: boolean; points: Array<{ x: number; y: number; inX: number; inY: number; outX: number; outY: number }> }> }; runs?: Array<{ text: string }>; strokes?: unknown[] }>;
  rootId: string;
  artboards: Array<{ id: string; name: string; x: number; y: number; width: number; height: number }>;
  bleed: { top: number; right: number; bottom: number; left: number };
}

/**
 * A fresh app: no projects, no saved preferences. Feature tests reach many
 * panels at once, so they run in the Hybrid workspace (every panel docked)
 * with the contextual task bar hidden (it floats over the canvas);
 * `{ defaults: true }` keeps the first-run defaults (Essentials, the desktop
 * illustration editor's arrangement) for the tests of the layout itself.
 */
export async function freshApp(page: Page, opts: { defaults?: boolean } = {}): Promise<void> {
  // isolate tests: wipe local projects. This is done from a static file of the same origin, not
  // from the app: an app load that is navigated away from right after starting cancels its
  // in-flight requests (the bundled fonts, the service worker registration), and WebKit reports
  // each cancelled request as a page error.
  await page.goto('./favicon.svg');
  await page.evaluate(async () => {
    localStorage.clear();
    await new Promise<void>((res) => {
      const r = indexedDB.deleteDatabase('formative');
      r.onsuccess = r.onerror = r.onblocked = () => res();
    });
  });
  await page.goto('./?start=home');
  await waitForApp(page);
  if (!opts.defaults)
    await page.evaluate(() => {
      const e = (window as unknown as { __formative: { engine: { setWorkspace(w: string): void; store: { set(p: object): void } } } }).__formative.engine;
      e.setWorkspace('hybrid');
      e.store.set({ taskBar: false });
    });
}

/** After a load or reload: the start screen is up and the engine's test hook is set (it is set just after the first render). */
export async function waitForApp(page: Page): Promise<void> {
  await expect(page.getByTestId('home')).toBeVisible();
  await page.waitForFunction(() => !!(window as unknown as { __formative?: unknown }).__formative);
}

export async function newDocument(page: Page, w = 800, h = 600, name = 'Test'): Promise<void> {
  if (await page.getByTestId('home').isVisible()) await page.getByTestId('home-new').click();
  else await page.evaluate(() => (window as unknown as { __formative: { run(id: string): void } }).__formative.run('file.new'));
  await page.getByTestId('new-name').fill(name);
  await page.getByTestId('new-width').fill(String(w));
  await page.getByTestId('new-width').press('Tab');
  await page.getByTestId('new-height').fill(String(h));
  await page.getByTestId('new-height').press('Tab');
  await page.getByTestId('create-document').click();
  await expect(page.getByTestId('viewport')).toBeVisible();
  await page.waitForTimeout(150);
}

/**
 * Show the first artboard centred at an exact zoom with a whole-pixel pan, so
 * whole document units land on whole screen pixels. (Fit to window gives a
 * zoom that depends on the window layout; tests that check exact positions
 * set the view they were written for.)
 */
export async function exactView(page: Page, zoom: number): Promise<void> {
  await engineEval(
    page,
    `(e) => { const s = e.active(); const ab = s.doc.artboards[0]; const v = e.ui.viewportSize; s.viewport = { ...s.viewport, zoom: ${zoom}, rotation: 0, panX: Math.round(v.width / 2 - (ab.x + ab.width / 2) * ${zoom}), panY: Math.round(v.height / 2 - (ab.y + ab.height / 2) * ${zoom}) }; s.touch(); }`,
  );
}

export function doc(page: Page): Promise<DocSnapshot> {
  return page.evaluate(() => {
    const f = (window as unknown as { __formative: { engine: { active(): { doc: unknown } | null } } }).__formative;
    return JSON.parse(JSON.stringify(f.engine.active()!.doc));
  });
}

export function nodesOfType(d: DocSnapshot, type: string) {
  return Object.values(d.nodes).filter((n) => n.type === type);
}

/** World → page coordinates (uses the live viewport transform). */
export async function toScreen(page: Page, x: number, y: number): Promise<{ x: number; y: number }> {
  const box = (await page.getByTestId('viewport').boundingBox())!;
  const p = await page.evaluate(([wx, wy]) => {
    const f = (window as unknown as { __formative: { engine: { active(): { worldToScreen(p: { x: number; y: number }): { x: number; y: number } } } } }).__formative;
    return f.engine.active().worldToScreen({ x: wx, y: wy });
  }, [x, y]);
  // Whole CSS pixels: Firefox and WebKit deliver integer mouse coordinates
  // (fractional ones are truncated), so tests must not rely on sub-pixel input.
  return { x: Math.round(box.x + p.x), y: Math.round(box.y + p.y) };
}

export async function clickWorld(page: Page, x: number, y: number, opts: { modifiers?: Array<'Shift' | 'Alt' | 'Control' | 'Meta'> } = {}) {
  const p = await toScreen(page, x, y);
  for (const m of opts.modifiers ?? []) await page.keyboard.down(m);
  await page.mouse.click(p.x, p.y);
  for (const m of opts.modifiers ?? []) await page.keyboard.up(m);
}

export async function dragWorld(page: Page, x1: number, y1: number, x2: number, y2: number, steps = 8, opts: { modifiers?: Array<'Shift' | 'Alt' | 'Control' | 'Meta'> } = {}) {
  const a = await toScreen(page, x1, y1);
  const b = await toScreen(page, x2, y2);
  for (const m of opts.modifiers ?? []) await page.keyboard.down(m);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps });
  await page.mouse.up();
  for (const m of opts.modifiers ?? []) await page.keyboard.up(m);
}

export async function tool(page: Page, id: string) {
  const btn = page.getByTestId(`tool-${id}`);
  if (await btn.count()) await btn.first().click();
  else await page.evaluate((tid) => (window as unknown as { __formative: { engine: { setTool(t: string): void } } }).__formative.engine.setTool(tid), id);
}

/** Run a registered command by id (same path as menus and shortcuts). */
export async function command(page: Page, id: string) {
  await page.evaluate(async (cid) => {
    const w = window as unknown as { __formative?: { run(id: string): void } };
    // as in engineEval: right after a (re)load the test hook may not be installed yet (seen on WebKit)
    for (let i = 0; i < 400 && !w.__formative; i++) await new Promise((r) => setTimeout(r, 25));
    if (!w.__formative) throw new Error('the app did not start (no test hook after 10 s)');
    w.__formative.run(cid);
  }, id);
}

export const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

export function sample(page: Page, x: number, y: number): Promise<number[]> {
  return page.evaluate(([px, py]) => (window as unknown as { __formative: { sample(x: number, y: number): number[] } }).__formative.sample(px, py), [x, y]);
}

/** Build a PNG in the browser (no binary fixtures needed). */
export async function makePng(page: Page, w: number, h: number, color: [number, number, number]): Promise<Buffer> {
  const b64 = await page.evaluate(([ww, hh, c]) => {
    const cv = document.createElement('canvas');
    cv.width = ww as number;
    cv.height = hh as number;
    const g = cv.getContext('2d')!;
    const col = c as number[];
    g.fillStyle = `rgb(${col[0]},${col[1]},${col[2]})`;
    g.fillRect(0, 0, ww as number, hh as number);
    g.fillStyle = '#fff';
    g.fillRect(0, 0, (ww as number) / 4, (hh as number) / 4);
    return cv.toDataURL('image/png').split(',')[1];
  }, [w, h, color] as const);
  return Buffer.from(b64, 'base64');
}

export async function engineEval<T>(page: Page, fn: string): Promise<T> {
  return page.evaluate(async (src) => {
    const w = window as unknown as { __formative?: { engine: unknown } };
    // the hook is installed by an effect after the first paint: right after a (re)load, WebKit can get here first
    for (let i = 0; i < 400 && !w.__formative; i++) await new Promise((r) => setTimeout(r, 25));
    if (!w.__formative) throw new Error('the app did not start (no test hook after 10 s)');
    return new Function('engine', `return (${src})(engine)`)(w.__formative.engine);
  }, fn) as Promise<T>;
}

/**
 * Make sure the service worker controls the page. Waiting for
 * "controllerchange" can hang: if the worker activated (clients.claim()) while
 * this page's navigation was in flight, the page stays uncontrolled and no
 * event comes. So wait for an active worker, then reload once if needed.
 */
export async function swControlled(page: Page): Promise<void> {
  // `ready` occasionally never resolves on a first load in WebKit (seen in CI): wait a bounded time and reload.
  // Each step is logged as it happens and every probe has its own time limit, so the log says where it stopped
  // even when the test then runs out of time (a probe that never settled once ate the rest of the test).
  const log = (line: string) => console.log(`[swControlled ${test.info().project.name}] ${line}`);
  for (let attempt = 0; attempt < 4; attempt++) {
    const ready = await page.evaluate(() => Promise.race([navigator.serviceWorker.ready.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 15_000))]));
    if (ready && (await page.evaluate(() => !!navigator.serviceWorker.controller))) {
      if (attempt > 0) log(`controlled after ${attempt} reload(s)`);
      return;
    }
    log(`attempt ${attempt}: ready=${ready}; ${await swState(page)}`);
    await page.reload();
  }
  try {
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), { timeout: 20_000 }).toBe(true);
  } catch (e) {
    log(`final: ${await swState(page)}`);
    // the server, outside the browser: does it answer for the worker script at all?
    const server = await page.request.get(new URL('sw.js', page.url()).href, { timeout: 4_000 }).then(
      async (r) => `${r.status()} ${(await r.body()).length} bytes`,
      (err: Error) => `no answer: ${err.message.split('\n')[0]}`,
    );
    log(`server sw.js: ${server}`);
    // the page: can it fetch the script, which caches exist, does registering again settle?
    for (const probe of ['fetch', 'caches', 'register'] as const) {
      const out = await page.evaluate(
        async ({ probe }) => {
          const url = new URL('sw.js', document.baseURI).href;
          const run = async () => {
            if (probe === 'fetch') return fetch(url, { cache: 'no-store' }).then((r) => `${r.status} ${r.headers.get('content-type')}`);
            if (probe === 'caches') return (await caches.keys()).join(', ') || '(none)';
            return navigator.serviceWorker.register(url).then((r) => `registered, scope ${r.scope}`);
          };
          return Promise.race([run().catch((err) => `failed: ${err}`), new Promise<string>((r) => setTimeout(() => r('did not settle in 4 s'), 4_000))]);
        },
        { probe },
      );
      log(`page ${probe}: ${out}`);
    }
    throw new Error(`the service worker never controlled the page (see the [swControlled] lines above)\n${(e as Error).message}`);
  }
}

/**
 * The page's service-worker state in one line; bounded, since getRegistration() can hang too.
 * The newest worker is also asked which install / activation step it has reached (sw-plugin.ts
 * answers 'formative-sw-phase'): no answer means the worker script is not running at all.
 */
async function swState(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const st = (w: ServiceWorker | null | undefined) => w?.state ?? '-';
    const reg = await Promise.race([navigator.serviceWorker.getRegistration(), new Promise<'hung'>((r) => setTimeout(() => r('hung'), 3_000))]);
    const regText = reg === 'hung' ? 'getRegistration did not settle in 3 s' : reg ? `installing:${st(reg.installing)} waiting:${st(reg.waiting)} active:${st(reg.active)}` : 'none';
    let phase = '';
    const worker = reg && reg !== 'hung' ? (reg.installing ?? reg.waiting ?? reg.active) : null;
    if (worker) {
      const ch = new MessageChannel();
      const answer = new Promise<string>((r) => (ch.port1.onmessage = (e) => r(String((e.data as { phase?: unknown })?.phase))));
      try {
        worker.postMessage('formative-sw-phase', [ch.port2]);
        phase = ` phase=${await Promise.race([answer, new Promise<string>((r) => setTimeout(() => r('(no answer in 2 s: the worker script is not running)'), 2_000))])}`;
      } catch (err) {
        phase = ` phase=(postMessage failed: ${err})`;
      }
      ch.port1.close();
    }
    return `doc=${document.readyState} controller=${!!navigator.serviceWorker.controller} registration=${regText}${phase}`;
  });
}
