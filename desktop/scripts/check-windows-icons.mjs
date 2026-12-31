// Check the icon that Explorer actually selects, not a copy of an ICO elsewhere in the EXE.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

const ico = readFileSync(new URL('../src-tauri/icons/icon.ico', import.meta.url));
assert.equal(ico.readUInt32LE(0), 0x10000, 'Invalid icon.ico');
const expected = Array.from({ length: ico.readUInt16LE(4) }, (_, i) => {
  const at = 6 + i * 16;
  const size = ico.readUInt32LE(at + 8), start = ico.readUInt32LE(at + 12);
  assert(size && start + size <= ico.length, 'Truncated icon.ico');
  return { width: ico[at] || 256, height: ico[at + 1] || 256, bytes: ico.subarray(start, start + size) };
});
assert(expected.length > 0);

// Read PE32 (NSIS) and PE32+ (desktop) resources without loading or running the executable.
function readIconGroup(pe) {
  const header = pe.readUInt32LE(0x3c);
  assert.equal(pe.readUInt32LE(header), 0x4550, 'Invalid PE signature');
  const optional = header + 24, magic = pe.readUInt16LE(optional);
  assert(magic === 0x10b || magic === 0x20b, 'Unknown PE header');
  const sections = optional + pe.readUInt16LE(header + 20);
  function fileOffset(rva) {
    for (let i = 0; i < pe.readUInt16LE(header + 6); i++) {
      const section = sections + i * 40;
      const delta = rva - pe.readUInt32LE(section + 12);
      if (delta >= 0 && delta < pe.readUInt32LE(section + 16)) {
        return pe.readUInt32LE(section + 20) + delta;
      }
    }
    throw Error('Missing PE resource section');
  }
  const directories = optional + (magic === 0x20b ? 112 : 96);
  const root = fileOffset(pe.readUInt32LE(directories + 2 * 8));
  // Directory levels are resource type, numeric ID, language.
  function entry(dir, id) {
    const count = pe.readUInt16LE(dir + 12) + pe.readUInt16LE(dir + 14);
    for (let i = 0; i < count; i++) {
      const offset = dir + 16 + 8 * i;
      if (id === undefined || pe.readUInt32LE(offset) === id) {
        return root + (pe.readUInt32LE(offset + 4) & 0x7fffffff);
      }
    }
    throw Error('Missing icon resource ' + (id ?? 'entry'));
  }
  function resource(type, id) {
    const data = entry(entry(entry(root, type), id));
    const start = fileOffset(pe.readUInt32LE(data));
    return pe.subarray(start, start + pe.readUInt32LE(data + 4));
  }
  const group = resource(14); // first RT_GROUP_ICON, used by shortcuts with icon index 0
  return Array.from({ length: group.readUInt16LE(4) }, (_, i) => {
    const at = 6 + i * 14;
    const bytes = resource(3, group.readUInt16LE(at + 12)); // RT_ICON
    return { width: group[at] || 256, height: group[at + 1] || 256, bytes };
  });
}

const files = process.argv.slice(2);
assert(files.length, 'Pass the Windows executable or installer to check');
for (const file of files) {
  const actual = readIconGroup(readFileSync(file));
  const missing = expected.filter(want => !actual.some(got =>
    got.width === want.width && got.height === want.height && got.bytes.equals(want.bytes)));
  assert(!missing.length, basename(file) + ' has a stale or missing icon at ' + missing.map(x => x.width).join(', ') + ' px');
  assert.equal(actual.length, expected.length, basename(file) + ' has unexpected icon sizes');
  console.log(basename(file) + ' matches icon.ico at ' + expected.map(x => x.width).join(', ') + ' px');
}
