// element boxes by category (live, 1440x878) -> cats.json
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const p = await (await b.newContext({ viewport: { width: 1440, height: 878 }, deviceScaleFactor: 1, locale: 'zh-TW' })).newPage();
  await p.goto(process.argv[2] || 'http://localhost:5173/', { waitUntil: 'networkidle' });
  await p.waitForFunction(() => !!window.__formative); await p.waitForTimeout(900);
  const out = await p.evaluate(() => {
    const vis = (e) => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 1 && r.height > 1 && cs.visibility !== 'hidden' && cs.display !== 'none' && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight; };
    const name = (e) => e.dataset.testid || e.getAttribute('aria-label') || e.title || (e.textContent || '').trim().slice(0, 16) || e.className;
    const region = (r) => { const x = r.left + r.width / 2, y = r.top + r.height / 2; return y < 30 ? 'menubar' : y < 66 ? 'control' : x < 82 ? 'toolbar' : x >= 1175 ? 'dock' : x >= 1128 ? 'strip' : y >= 830 ? 'status' : y < 98 ? 'tab' : 'canvas'; };
    const pick = (sel, f) => [...document.querySelectorAll(sel)].filter(vis).filter(f || (() => true)).map((e) => { const r = e.getBoundingClientRect(); return { n: String(name(e)).slice(0, 40), reg: region(r), b: [Math.floor(r.left), Math.floor(r.top), Math.ceil(r.right), Math.ceil(r.bottom)] }; });
    const leafText = (e) => [...e.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim()) && !e.closest('select');
    return {
      icons: pick('svg.icon, svg', (e) => !e.closest('[data-testid=viewport]') && !e.parentElement.closest('svg')),
      buttons: pick('button', (e) => !e.closest('[data-testid=viewport]') && !e.closest('.menus')),
      inputs: pick('input:not([type=checkbox]):not([type=file]), select, [role=combobox]'),
      checkboxes: pick('input[type=checkbox]'),
      text: pick('body *', (e) => leafText(e) && !['SCRIPT', 'STYLE', 'OPTION', 'TITLE'].includes(e.tagName)),
      separators: pick('.menubar-sep, .ctl-sep, .tool-sep, hr, .sep, .strip-sep'),
    };
  });
  require('fs').writeFileSync(require('path').join(process.env.OUT || process.cwd(), 'cats.json'), JSON.stringify(out));
  for (const [k, v] of Object.entries(out)) console.log(k, v.length);
  await b.close();
})();
