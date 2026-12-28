import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const root = new URL('../', import.meta.url);
test('manifest icons exist at declared sizes', () => {
  const manifest = JSON.parse(readFileSync(new URL('manifest.json', root), 'utf8'));
  for (const [size, path] of Object.entries(manifest.icons)) {
    const png = readFileSync(new URL(path, root));
    assert.equal(png.subarray(1, 4).toString(), 'PNG');
    assert.equal(png.readUInt32BE(16), Number(size));
    assert.equal(png.readUInt32BE(20), Number(size));
    assert.equal(manifest.action.default_icon[size], path);
  }
});
test('MIT licence present, company copyright only', () => {
  const licence = readFileSync(new URL('LICENSE', root), 'utf8');
  assert.match(licence, /^MIT License/);
  assert.match(licence, /Copyright \(c\) 2026 Scale IT UK Ltd/);
});
