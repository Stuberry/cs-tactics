// P0-T6/P0-T12: release bundle must not contain the fake kernel or its fixtures; no oversized assets.
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
if (!existsSync(dist)) { console.error('dist/ not found; run `pnpm build` first'); process.exit(1); }
const NEEDLES = ['createFakeKernel', '__fakeKernel', 'mirage-media', 'kernel/fake'];
const FONT = /\.(woff2?|ttf|otf|eot)$/i;
const MAX = 1024 * 1024;
const problems = [];
const walk = dir => { for (const e of readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) walk(p); else check(p); } };
function check(file) {
  const rel = path.relative(root, file).split(path.sep).join('/');
  const size = statSync(file).size;
  if (size > MAX && !FONT.test(file)) problems.push(`${rel}: ${(size / 1024 / 1024).toFixed(2)} MB exceeds 1 MB`);
  if (/mirage-media|fixtures?\//.test(rel)) problems.push(`${rel}: fake-kernel fixture file in dist`);
  const text = readFileSync(file).toString('latin1');
  for (const n of NEEDLES) if (text.includes(n)) problems.push(`${rel}: contains "${n}"`);
}
walk(dist);
if (problems.length) { for (const p of problems) console.error(`FAIL ${p}`); process.exit(1); }
console.log('dist check passed: no fake kernel, no asset over 1 MB.');
