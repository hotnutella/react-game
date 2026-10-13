const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('application uses the packed public library, with one React installation', () => {
  const entry = require.resolve('react-game');
  const library = path.dirname(path.dirname(entry));
  assert.equal(path.basename(path.dirname(entry)), 'dist');
  assert.equal(fs.lstatSync(library).isSymbolicLink(), false);
  assert.equal(fs.existsSync(path.join(library, 'src')), false);
  assert.equal(fs.existsSync(path.join(library, '.local-plans')), false);
  assert.equal(require.resolve('react', { paths: [library] }), require.resolve('react'));
  assert.equal(typeof require('react-game').render, 'function');
});

test('production artifact contains local scripts and harbor artwork for static hosting', () => {
  const dist = path.resolve(__dirname, '../dist');
  const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((match) => match[1]);
  assert.ok(scripts.length > 0);
  for (const script of scripts) {
    assert.ok(!script.startsWith('/') && !script.includes('://'), `Relative script URL: ${script}`);
    assert.ok(fs.statSync(path.join(dist, script)).size > 0);
  }
  const textures = fs.readdirSync(path.join(dist, 'assets'));
  assert.ok(textures.some((name) => /^harbor-world\..+\.png$/.test(name)));
  assert.ok(textures.some((name) => /^packing-bench\..+\.png$/.test(name)));
  for (const asset of ['material-crate', 'cargo-crate', 'smoke', 'work-light', 'ripple', 'delivery-boat',
    'bench-site', 'courier-post', 'crew-arm', 'crew-body', 'crew-leg', 'gull', 'hammer', 'spark', 'tool-rack']) {
    assert.ok(textures.some((name) => name.startsWith(asset + '.') && name.endsWith('.svg')), asset);
  }
});
