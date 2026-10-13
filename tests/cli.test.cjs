const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const packagePath = require.resolve(process.env.REACT_GAME_PACKAGE || '../dist');
const executable = path.join(path.dirname(packagePath), '../bin/react-game');
const run = (...args) => spawnSync(process.execPath, [executable, ...args], { encoding: 'utf8' });

test('public CLI executable shows its available commands', () => {
  const result = run('--help');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /generate-types/);
  assert.match(result.stdout, /watch-manifests/);
  assert.match(result.stdout, /init-manifests/);
});

test('public CLI executable reports invalid commands and missing arguments', () => {
  const unknown = run('not-a-command');
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /Unknown command: not-a-command/);
  const missing = run('generate-types');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /manifests directory required/);
});

test('public CLI executable runs a manifest-generation command', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'react-game-cli-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.writeFileSync(path.join(directory, 'sample.json'), JSON.stringify({
    textures: { parcel: '/assets/parcel.svg' },
  }));
  const result = run('generate-types', directory);
  assert.equal(result.status, 0, result.stderr);
  const generated = fs.readFileSync(path.join(directory, 'manifestTypes.ts'), 'utf8');
  assert.match(generated, /export interface SampleAssets/);
  assert.match(generated, /parcel: string/);
});
