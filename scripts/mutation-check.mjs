// Mutation smoke test (§69.5): deliberately break core behaviour and confirm
// the test suite notices. Each mutation is applied, tests run, then the file
// is restored from git. Exit code 1 if any mutation survives.
import { readFileSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';

const MUTATIONS = [
  { name: 'Undo restores the wrong snapshot', file: 'src/app/session.ts', from: 'this.doc = e.before;', to: 'this.doc = e.after;', tests: 'tests/unit/session.test.ts' },
  { name: 'Matrix multiply order swapped (transform)', file: 'src/core/geometry/matrix.ts', from: 'return ms.reduce((acc, m) => multiply(acc, m), IDENTITY);', to: 'return ms.reduce((acc, m) => multiply(m, acc), IDENTITY);', tests: 'tests/unit/geometry.matrix.test.ts' },
  { name: 'Export size ignores the region height', file: 'src/engine/render/svgExport.ts', from: 'height="${num(r.height)}" viewBox', to: 'height="${num(r.width)}" viewBox', tests: 'tests/unit/svg.test.ts' },
  { name: 'Hidden layers are exported anyway', file: 'src/engine/render/svgExport.ts', from: "    if (!n.visible) return '';\n", to: '\n', tests: 'tests/unit/svg.test.ts' },
  { name: 'Raster codec drops a tile', file: 'src/core/serialization/rasterCodec.ts', from: 'if (t) indices.push(i);', to: 'if (t && i > 0) indices.push(i);', tests: 'tests/unit/surface.test.ts tests/unit/serialization.test.ts' },
  { name: 'Brush opacity cap removed', file: 'src/engine/raster/brush.ts', from: 'const A = c * b.opacity;', to: 'const A = c;', tests: 'tests/unit/raster.brush.test.ts' },
];

let survived = 0;
for (const m of MUTATIONS) {
  const src = readFileSync(m.file, 'utf8');
  if (!src.includes(m.from)) {
    console.error(`✗ cannot apply "${m.name}": pattern not found (update the mutation list)`);
    survived++;
    continue;
  }
  writeFileSync(m.file, src.replace(m.from, m.to));
  let killed = false;
  try {
    execSync(`npx vitest run ${m.tests}`, { stdio: 'pipe' });
  } catch {
    killed = true;
  } finally {
    writeFileSync(m.file, src);
  }
  console.log(`${killed ? '✓ killed  ' : '✗ SURVIVED'}  ${m.name}`);
  if (!killed) survived++;
}
process.exit(survived ? 1 : 0);
