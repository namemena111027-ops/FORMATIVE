// Extract i18n keys referenced from source (static string literals that look like keys).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const PREFIXES = ['action', 'adj', 'adjkind', 'align', 'app', 'appearance', 'about', 'bg', 'blend', 'brush', 'canvasSize', 'cmd', 'color', 'confirm', 'effect', 'effects', 'error', 'export', 'fillRule', 'filter', 'format', 'fparam', 'fx', 'history', 'home', 'imageSize', 'job', 'label', 'layers', 'mask', 'menu', 'new', 'offset', 'opt', 'paint', 'palette', 'panel', 'props', 'reason', 'report', 'resample', 'save', 'shape', 'shortcut', 'status', 'storage', 'stroke', 'swatch', 'template', 'text', 'toast', 'tool', 'tooldesc', 'tooltip', 'type', 'typo', 'typography', 'viewport', 'workspace', 'action'];
const re = new RegExp(`['\`](?:${PREFIXES.join('|')})\\.[A-Za-z0-9_.]+['\`]`, 'g');
function walk(dir, out = []) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(f) && !p.includes('locales')) out.push(p);
  }
  return out;
}
const keys = new Set();
for (const f of walk('src')) for (const m of readFileSync(f, 'utf8').matchAll(re)) {
  const k = m[0].slice(1, -1);
  if (!k.endsWith('.') && !k.includes('${')) keys.add(k);
}
console.log(JSON.stringify([...keys].sort(), null, 0));
