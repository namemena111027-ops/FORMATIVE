// usage: node shot.cjs [url] [out]
const { chromium } = require('playwright');
const url = process.argv[2] || 'http://localhost:5173/';
const out = process.argv[3] || require('path').join(process.env.OUT || process.cwd(), 'live.png');
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1440, height: 878 }, deviceScaleFactor: 1, locale: 'zh-TW' });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(String(e)));
  await p.goto(url, { waitUntil: 'networkidle' });
  await p.waitForTimeout(1500);
  if (process.env.HOVER) { const [x, y] = process.env.HOVER.split(',').map(Number); await p.mouse.move(x, y); } else await p.mouse.move(700, 450);
  await p.waitForTimeout(300);
  await p.screenshot({ path: out });
  if (process.env.BOXES) {
    const r = await p.evaluate((sels) => sels.split(';').map((s) => [...document.querySelectorAll(s)].slice(0, 40).map((e) => { const r = e.getBoundingClientRect(); return [s, Math.round(r.x*10)/10, Math.round(r.y*10)/10, Math.round(r.width*10)/10, Math.round(r.height*10)/10, (e.getAttribute('aria-label')||e.textContent||'').trim().slice(0,16)]; })), process.env.BOXES);
    for (const g of r) for (const x of g) console.log(JSON.stringify(x));
  }
  if (errs.length) console.log('PAGE ERRORS', errs);
  await b.close();
})();
