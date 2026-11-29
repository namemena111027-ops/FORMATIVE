// @vitest-environment happy-dom
/**
 * §86: parsers of untrusted input, fuzzed with a deterministic PRNG.
 * Every mutated input must either load as a *usable* document (it validates,
 * exports to SVG and saves again) or be rejected with the parser's own error
 * type — never an unexpected exception, never a hang.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { unzipSync, zipSync, strToU8, strFromU8 } from 'fflate';
import { writePsdUint8Array } from 'ag-psd';
import { readPackage, writePackage, PackageError } from '../../src/core/serialization/format';
import { sha256Hex } from '../../src/core/serialization/hash';
import { importSvg, SvgImportError } from '../../src/core/serialization/svgImport';
import { parsePsdToDocument, PsdError } from '../../src/features/psdImport';
import { exportSvg } from '../../src/engine/render/svgExport';
import { monoMeasurer } from '../../src/engine/text/layout';
import { RasterStore } from '../../src/engine/raster/surface';
import { validateDocument } from '../../src/core/document/tree';
import { checkDocumentSchema } from '../../src/core/serialization/schema';
import type { FormativeDocument } from '../../src/core/document/types';

/** mulberry32 — small deterministic PRNG so failures are reproducible by seed */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function mutateBytes(src: Uint8Array, r: () => number): Uint8Array {
  let b = src.slice();
  const n = 1 + Math.floor(r() * 8);
  for (let k = 0; k < n; k++) {
    const op = Math.floor(r() * 5);
    const i = Math.floor(r() * b.length);
    if (op === 0) b[i] ^= 1 << Math.floor(r() * 8);
    else if (op === 1) b[i] = Math.floor(r() * 256);
    else if (op === 2) b[i] = [0, 0xff, 0x7f, 0x80][Math.floor(r() * 4)];
    else if (op === 3) b = b.slice(0, Math.max(1, i)); // truncate
    else {
      const ins = new Uint8Array(1 + Math.floor(r() * 16)).map(() => Math.floor(r() * 256));
      const out = new Uint8Array(b.length + ins.length);
      out.set(b.subarray(0, i));
      out.set(ins, i);
      out.set(b.subarray(i), i + ins.length);
      b = out;
    }
  }
  return b;
}

const NASTY: unknown[] = [null, -1, 0, Infinity, -Infinity, Number.MAX_SAFE_INTEGER, 1.5, '', 'x', '__proto__', [], {}, [null], { length: 1e9 }, true, NaN];

/** Replace / delete / retype a random value somewhere inside a JSON value. */
function mutateJson(v: unknown, r: () => number): unknown {
  const paths: Array<{ parent: Record<string, unknown> | unknown[]; key: string | number }> = [];
  const walk = (x: unknown) => {
    if (x && typeof x === 'object') {
      for (const k of Object.keys(x)) {
        paths.push({ parent: x as Record<string, unknown>, key: Array.isArray(x) ? Number(k) : k });
        walk((x as Record<string, unknown>)[k]);
      }
    }
  };
  walk(v);
  const n = 1 + Math.floor(r() * 3);
  for (let k = 0; k < n && paths.length; k++) {
    const { parent, key } = paths[Math.floor(r() * paths.length)];
    const op = r();
    if (op < 0.25 && !Array.isArray(parent)) delete (parent as Record<string, unknown>)[key as string];
    else (parent as Record<string, unknown>)[key as string] = NASTY[Math.floor(r() * NASTY.length)];
  }
  return v;
}

/** A loaded document must be usable, not just parseable. */
async function exercise(doc: FormativeDocument, rasters: RasterStore) {
  expect(validateDocument(doc)).toEqual([]);
  const ab = doc.artboards[0] ?? { x: 0, y: 0, width: 100, height: 100 };
  await exportSvg(doc, { measurer: monoMeasurer, rasters, assetBytes: () => undefined }, { region: { x: ab.x, y: ab.y, width: ab.width, height: ab.height }, backgrounds: true, adjustments: 'omit' });
}

const FIXTURES = ['vector-basic', 'vector-complex', 'raster-masks', 'typography-cjk', 'hybrid-document'].map((f) => new Uint8Array(readFileSync(join(__dirname, '../fixtures', `${f}.formative`))));

async function repack(files: Record<string, Uint8Array>): Promise<Uint8Array> {
  const manifest = JSON.parse(strFromU8(files['manifest.json']));
  for (const name of Object.keys(manifest.entries)) {
    const data = files[name];
    if (!data) continue;
    manifest.entries[name] = { sha256: await sha256Hex(data), size: data.byteLength };
  }
  files['manifest.json'] = strToU8(JSON.stringify(manifest));
  return zipSync({ mimetype: [files.mimetype, { level: 0 }], ...Object.fromEntries(Object.entries(files).filter(([k]) => k !== 'mimetype')) });
}

async function loadOrReject(bytes: Uint8Array, seed: number) {
  try {
    const pkg = await readPackage(bytes);
    const store = new RasterStore();
    for (const [id, s] of pkg.rasters) store.set(id, s);
    await exercise(pkg.doc, store);
    // and it can be saved again
    await writePackage({ doc: pkg.doc, rasters: (id) => pkg.rasters.get(id), assets: (id) => pkg.assets.get(id), appVersion: 'fuzz' });
    return 'loaded';
  } catch (e) {
    if (e instanceof PackageError) return 'rejected';
    return unexpected(e, seed);
  }
}

/** FUZZ_COLLECT=<file> writes every distinct unexpected failure (by source location) instead of stopping at the first. */
const collected = new Map<string, string>();
function unexpected(e: unknown, seed: number): never | 'rejected' {
  const err = e as Error;
  const where = (err.stack ?? '').split('\n').find((l) => l.includes('/src/')) ?? '';
  if (process.env.FUZZ_COLLECT) {
    const key = `${err.name}: ${err.message.slice(0, 80)} @ ${where.trim()}`;
    if (!collected.has(key)) collected.set(key, `seed ${seed}`);
    return 'rejected';
  }
  throw new Error(`seed ${seed}: unexpected ${err.name}: ${err.message}\n${where}`);
}
if (process.env.FUZZ_COLLECT) afterAll(() => writeFileSync(process.env.FUZZ_COLLECT!, [...collected].map(([k, v]) => `${v}  ${k}`).join('\n') + '\n'));

describe('fuzz: .formative packages', () => {
  it('random byte mutations of the container are loaded or rejected cleanly (1000 cases)', async () => {
    const counts = { loaded: 0, rejected: 0 };
    for (let seed = 1; seed <= 1000; seed++) {
      const r = rng(seed);
      const src = FIXTURES[seed % FIXTURES.length];
      counts[await loadOrReject(mutateBytes(src, r), seed)]++;
    }
    expect(counts.loaded + counts.rejected).toBe(1000);
  }, 120_000);

  it('structural mutations of document.json with valid hashes are loaded or rejected cleanly (1500 cases)', async () => {
    const counts = { loaded: 0, rejected: 0 };
    for (let seed = 1; seed <= 1500; seed++) {
      const r = rng(seed * 7919);
      const files = unzipSync(FIXTURES[seed % FIXTURES.length]);
      const doc = mutateJson(JSON.parse(strFromU8(files['document.json'])), r);
      files['document.json'] = strToU8(JSON.stringify(doc) ?? 'null');
      counts[await loadOrReject(await repack(files), seed)]++;
    }
    // both outcomes must occur, otherwise the fuzzer is not reaching the validator
    expect(counts.rejected).toBeGreaterThan(0);
    expect(counts.loaded).toBeGreaterThan(0);
  }, 120_000);
});

const SVG_SEED = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="200" height="120" viewBox="0 0 200 120">
<defs><linearGradient id="g" x1="0" x2="1"><stop offset="0" stop-color="#f00"/><stop offset="1" stop-color="blue" stop-opacity=".5"/></linearGradient>
<clipPath id="c"><circle cx="50" cy="50" r="40"/></clipPath><path id="p" d="M0 0L10 10"/></defs>
<g transform="translate(10 5) rotate(15) scale(1.2 0.8) skewX(5)" opacity="0.8">
<rect x="5" y="5" width="80" height="40" rx="6" fill="url(#g)" stroke="#000" stroke-width="2" stroke-dasharray="4 2"/>
<path d="M10 80 C 40 10, 65 10, 95 80 S 150 150, 180 80 A 20 30 45 1 0 190 100 Q 120 60 100 100 T 60 110 Z" fill-rule="evenodd" style="fill:rgb(10,200,30);stroke:hsl(200,50%,50%)"/>
<circle cx="150" cy="40" r="25" clip-path="url(#c)"/><ellipse cx="40" cy="100" rx="20" ry="8"/>
<polyline points="1,1 20,30 40,5"/><polygon points="100,10 120,30 80,30"/><line x1="0" y1="0" x2="200" y2="120"/>
<use href="#p" x="5" y="5"/><text x="10" y="115" font-size="12" font-family="Inter">Hello 你好</text>
<image href="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==" x="0" y="0" width="10" height="10"/>
</g></svg>`;

const TOKENS = ['NaN', '-1e309', '1e309', '-', '', '0', '-0', '1e-320', 'url(#c)', 'url(#nope)', '#', '<', '>', '"', '&amp;', ';', ',', 'M', 'Z', 'A', '999999999999', 'none', 'inherit', ' ', '\u0000', 'translate(', 'matrix(0 0 0 0 0 0)', 'scale(0)', '<use href="#g"/>', '<g>', '</g>', '<!-- -->'];

describe('fuzz: SVG import', () => {
  it('random text mutations are imported as finite geometry or rejected cleanly (1500 cases)', () => {
    let imported = 0, rejected = 0;
    for (let seed = 1; seed <= 1500; seed++) {
      const r = rng(seed * 104729);
      let s = SVG_SEED;
      const n = 1 + Math.floor(r() * 6);
      for (let k = 0; k < n; k++) {
        const i = Math.floor(r() * s.length);
        const op = r();
        if (op < 0.4) s = s.slice(0, i) + TOKENS[Math.floor(r() * TOKENS.length)] + s.slice(i);
        else if (op < 0.7) s = s.slice(0, i) + s.slice(i + 1 + Math.floor(r() * 12));
        else {
          // replace a number with a nasty token
          const m = /-?\d+(\.\d+)?/g;
          const all = [...s.matchAll(m)];
          if (all.length) {
            const hit = all[Math.floor(r() * all.length)];
            s = s.slice(0, hit.index) + TOKENS[Math.floor(r() * TOKENS.length)] + s.slice(hit.index! + hit[0].length);
          }
        }
      }
      try {
        const res = importSvg(s);
        for (const node of res.nodes) {
          expect(node.transform.every(Number.isFinite), `seed ${seed} transform`).toBe(true);
          if (node.type === 'path')
            for (const sp of node.geometry.subpaths)
              for (const p of sp.points) expect([p.x, p.y, p.inX, p.inY, p.outX, p.outY].every(Number.isFinite), `seed ${seed} geometry`).toBe(true);
        }
        imported++;
      } catch (e) {
        if (e instanceof SvgImportError) rejected++;
        else if (unexpected(e, seed)) rejected++;
      }
    }
    expect(imported).toBeGreaterThan(0);
    expect(rejected).toBeGreaterThan(0);
    expect(imported + rejected).toBe(1500);
  }, 120_000);
});

describe('fuzz: PSD import', () => {
  it('random byte mutations of an ag-psd file are imported or rejected cleanly (2000 cases)', () => {
    const W = 24, H = 16;
    const img = (c: number[]) => ({ width: W, height: H, data: new Uint8ClampedArray(W * H * 4).map((_, i) => c[i % 4]) }) as unknown as ImageData;
    const src = writePsdUint8Array({
      width: W, height: H, imageData: img([255, 255, 255, 255]),
      children: [
        { name: 'A', top: 0, left: 0, bottom: H, right: W, imageData: img([255, 0, 0, 255]), blendMode: 'screen', opacity: 0.4 },
        { name: 'G', children: [{ name: 'B', top: 2, left: 2, bottom: H + 2, right: W + 2, imageData: img([0, 0, 255, 128]), mask: { top: 0, left: 0, bottom: H, right: W, imageData: img([128, 128, 128, 255]) } }] },
      ],
    }, { generateThumbnail: false });
    let imported = 0, rejected = 0;
    for (let seed = 1; seed <= 2000; seed++) {
      const bytes = mutateBytes(src, rng(seed * 15485863));
      const t0 = performance.now();
      try {
        const { doc } = parsePsdToDocument(bytes, 'fuzz.psd');
        expect(validateDocument(doc), `seed ${seed}`).toEqual([]);
        expect(checkDocumentSchema(doc), `seed ${seed}`).toEqual([]);
        imported++;
      } catch (e) {
        if (e instanceof PsdError) rejected++;
        else if (unexpected(e, seed)) rejected++;
      }
      const dt = performance.now() - t0;
      if (dt > 2000) unexpected(new Error(`took ${Math.round(dt)} ms`), seed);
    }
    expect(imported).toBeGreaterThan(0);
    expect(rejected).toBeGreaterThan(0);
    expect(imported + rejected).toBe(2000);
  }, 120_000);
});

import { parsePdfToDocument, PdfError } from '../../src/features/pdfImport';

/** A small, valid, uncompressed PDF (so mutations reach the content interpreter, not just inflate). */
function plainPdf(): Uint8Array {
  const content = `q 1 0 0 1 10 10 cm 0.2 0.4 0.8 rg 0 0 100 50 re f Q
q 2 w 1 0 0 RG [6 3] 0 d 10 200 m 60 250 110 150 160 200 c S Q
q /G1 gs 0 1 0 rg 50 100 m 150 100 l 100 180 l h f* Q
q 30 30 60 60 re W n 1 1 0 rg 0 0 200 200 re f Q
BT /F1 18 Tf 1 0 0 1 20 300 Tm (Hello) Tj [(Wor) -50 (ld)] TJ 0 -20 Td <48690A> Tj ET
q 50 0 0 40 200 300 cm /Im1 Do Q`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 400] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> /ExtGState << /G1 << /ca 0.5 /BM /Multiply >> >> /XObject << /Im1 6 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /FirstChar 32 /LastChar 126 /Widths [278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584] >>',
    '<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length 12 >>\nstream\n\xff\x00\x00\x00\xff\x00\x00\x00\xff\xff\xff\xff\nendstream',
  ];
  let out = '%PDF-1.4\n';
  const offs: number[] = [];
  objs.forEach((o, i) => {
    offs.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Uint8Array.from(out, (c) => c.charCodeAt(0));
}

/** Problems in a parse result, ignoring the image asset records that pdfToDocument attaches afterwards. */
function pdfIssues(r: ReturnType<typeof parsePdfToDocument>) {
  const imageIds = new Set(r.images.map((i) => i.id));
  const structural = validateDocument(r.doc).filter((i) => !(i.code === 'missing-asset' && [...imageIds].some((id) => i.message.includes(id))));
  return [...structural.map((i) => i.message), ...checkDocumentSchema(r.doc)];
}

describe('fuzz: PDF import', () => {
  it('the hand-built PDF imports as expected', () => {
    const r = parsePdfToDocument(plainPdf(), 'plain.pdf', monoMeasurer);
    expect(pdfIssues(r)).toEqual([]);
    const types = Object.values(r.doc.nodes).map((n) => n.type);
    expect(types.filter((t) => t === 'path').length).toBe(4);
    expect(types.filter((t) => t === 'text').length).toBeGreaterThanOrEqual(2);
    expect(r.images).toHaveLength(1);
  });

  it('random byte mutations are imported or rejected cleanly (2000 cases)', () => {
    const src = plainPdf();
    let imported = 0, rejected = 0;
    for (let seed = 1; seed <= 2000; seed++) {
      const bytes = mutateBytes(src, rng(seed * 2654435761));
      const t0 = performance.now();
      try {
        const r = parsePdfToDocument(bytes, 'fuzz.pdf', monoMeasurer);
        expect(pdfIssues(r), `seed ${seed}`).toEqual([]);
        imported++;
      } catch (e) {
        if (e instanceof PdfError) rejected++;
        else if (unexpected(e, seed)) rejected++;
      }
      const dt = performance.now() - t0;
      if (dt > 2000) unexpected(new Error(`took ${Math.round(dt)} ms`), seed);
    }
    expect(imported).toBeGreaterThan(0);
    expect(imported + rejected).toBe(2000);
  }, 120_000);
});
