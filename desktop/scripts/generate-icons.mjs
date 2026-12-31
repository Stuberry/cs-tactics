// All application icons derive from public/tactics.svg. Run with Node from the repo root.
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';

const windowsOnly = process.argv.includes('--windows');
const svg = readFileSync('public/tactics.svg', 'utf8');
const paper = '#fff9ef';
const mark = svg.replace(/<rect id="tile"[^>]*\/>/, '');
const temp = mkdtempSync(join(tmpdir(), 'tactics-icons-'));
const out = join(temp, 'output');
const cli = resolve('node_modules/@tauri-apps/cli/tauri.js');

function generate(input, ...options) {
  execFileSync(process.execPath, [cli, 'icon', join(temp, input), '-o', out, ...options], { stdio: 'inherit' });
}

try {
  // Place the complete book inside Android's 66 dp safe circle on a 108 dp layer.
  // The CLI rasterizes SVG layers at full size, so keep the padding in the SVG.
  const foreground = mark.replace('viewBox="0 0 1280 1280"', 'viewBox="-512 -512 2304 2304"');
  // Android tints the alpha of the strokes without the desktop tile.
  const monochrome = foreground.replaceAll('#202124', '#ffffff').replaceAll('#ff7608', '#ffffff');

  for (const [name, content] of Object.entries({ app: svg, foreground, monochrome })) {
    writeFileSync(join(temp, name + '.svg'), content);
  }
  const manifest = {
    default: 'app.svg',
    bg_color: paper,
    android_fg: 'foreground.svg',
    android_fg_scale: 100,
    android_monochrome: 'monochrome.svg',
  };
  writeFileSync(join(temp, 'icons.json'), JSON.stringify(manifest));
  generate('icons.json');
  if (windowsOnly) {
    // Keep the resource timestamp stable when the source artwork is unchanged.
    const ico = join('src-tauri/icons', 'icon.ico');
    const next = readFileSync(join(out, 'icon.ico'));
    if (!existsSync(ico) || !readFileSync(ico).equals(next)) writeFileSync(ico, next);
  } else {
    for (const file of readdirSync('src-tauri/icons')) {
      if (/\.(ico|icns|png)$/.test(file)) copyFileSync(join(out, file), join('src-tauri/icons', file));
    }
  }

  const res = 'src-tauri/gen/android/app/src/main/res';
  if (!windowsOnly && existsSync(res)) {
    const android = join(out, 'android');
    const adaptive = join(android, 'mipmap-anydpi-v26');
    copyFileSync(join(adaptive, 'ic_launcher.xml'), join(adaptive, 'ic_launcher_round.xml'));

    // Legacy round launchers otherwise crop the binding and the 2.
    const round = mark
      .replace('</title>', `</title><circle cx="640" cy="640" r="636" fill="${paper}"/><g transform="translate(128 128) scale(.8)">`)
      .replace('</svg>', '</g></svg>');
    const sizes = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 };
    writeFileSync(join(temp, 'round.svg'), round);
    generate('round.svg', ...Object.values(sizes).flatMap(size => ['--png', String(size)]));
    for (const [density, size] of Object.entries(sizes)) {
      copyFileSync(join(out, `${size}x${size}.png`), join(android, 'mipmap-' + density, 'ic_launcher_round.png'));
    }
    for (const dir of readdirSync(android)) {
      if (dir.startsWith('mipmap-') || dir === 'values') cpSync(join(android, dir), join(res, dir), { recursive: true });
    }
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
