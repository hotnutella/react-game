const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const packagePath = require.resolve(process.env.REACT_GAME_PACKAGE || '../dist');
const executable = path.join(path.dirname(packagePath), '../bin/react-game');
const run = (...args) => spawnSync(process.execPath, [executable, ...args], { encoding: 'utf8' });
const validManifest = { textures: { parcel: '../assets/parcel.svg' } };

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'react-game-cli-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function writeManifest(directory, filename = 'sample.json', manifest = validManifest) {
  fs.writeFileSync(path.join(directory, filename), JSON.stringify(manifest));
}

function generatedTypes(directory) {
  return fs.readFileSync(path.join(directory, 'manifestTypes.ts'), 'utf8');
}

async function waitFor(predicate, explanation) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.fail(typeof explanation === 'function' ? explanation() : explanation);
}

test('public CLI executable shows its available commands and URL base option', () => {
  const result = run('--help');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /generate-types/);
  assert.match(result.stdout, /watch-manifests/);
  assert.match(result.stdout, /init-manifests/);
  assert.match(result.stdout, /--base-path/);
});

test('public CLI executable reports invalid commands and missing arguments', () => {
  const unknown = run('not-a-command');
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /Unknown command: not-a-command/);
  const missing = run('generate-types');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /manifests directory required/);
});

test('generated hooks use the public package and accept an optional manifest URL', t => {
  const directory = fixture(t);
  writeManifest(directory);
  const result = run('generate-types', directory);
  assert.equal(result.status, 0, result.stderr);
  const generated = generatedTypes(directory);
  assert.match(generated, /import \{ useManifest as useManifestImpl \} from 'react-game';/);
  assert.match(generated, /export interface SampleAssets/);
  assert.match(generated, /"parcel": string/);
  assert.match(generated, /export function useSample\(manifestPath: string = "\.\/manifests\/sample.json"\)/);
  assert.match(generated, /return useManifestImpl<SampleAssets>\(manifestPath\)/);
  assert.doesNotMatch(generated, /src\/manifest/);
});

test('manifest filenames and arbitrary texture keys are escaped safely', t => {
  const directory = fixture(t);
  const filename = 'actor\'s map #1.json';
  const keys = ['dash-key', 'two words', 'quote"key', 'line\nbreak', '__proto__', 'default'];
  writeManifest(directory, filename, { textures: Object.fromEntries(keys.map(key => [key, './image.svg'])) });
  const result = run('generate-types', directory);
  assert.equal(result.status, 0, result.stderr);
  const generated = generatedTypes(directory);
  assert.match(generated, /export interface ActorSMap1Assets/);
  for (const key of keys) assert.ok(generated.includes(`${JSON.stringify(key)}: string;`), key);
  assert.ok(generated.includes(`${JSON.stringify(path.basename(filename, '.json'))}: ActorSMap1Assets;`));
  assert.ok(generated.includes(JSON.stringify('./manifests/' + encodeURIComponent(filename))));
});

test('generated import aliases do not collide with common manifest hook names', t => {
  const directory = fixture(t);
  writeManifest(directory, 'manifest.json');
  writeManifest(directory, 'manifest_impl.json');
  const result = run('generate-types', directory);
  assert.equal(result.status, 0, result.stderr);
  const generated = generatedTypes(directory);
  assert.match(generated, /import \{ useManifest as useManifestImpl_ \} from 'react-game'/);
  assert.match(generated, /export function useManifest\(/);
  assert.match(generated, /export function useManifestImpl\(/);
  assert.match(generated, /return useManifestImpl_<ManifestAssets>\(manifestPath\)/);
});

test('generated content is deterministic and deleting the last manifest removes stale helpers', t => {
  const directory = fixture(t);
  writeManifest(directory, 'zebra.json', { textures: { zebra: './z.svg', alpha: './a.svg' } });
  writeManifest(directory, 'alpha.json');
  assert.equal(run('generate-types', directory).status, 0);
  const generated = generatedTypes(directory);
  assert.ok(generated.indexOf('AlphaAssets') < generated.indexOf('ZebraAssets'));
  assert.ok(generated.indexOf('"alpha": string') < generated.indexOf('"zebra": string'));
  assert.equal(run('generate-types', directory).status, 0);
  assert.equal(generatedTypes(directory), generated);
  fs.unlinkSync(path.join(directory, 'alpha.json'));
  fs.unlinkSync(path.join(directory, 'zebra.json'));
  assert.equal(run('generate-types', directory).status, 0);
  assert.equal(generatedTypes(directory), '// Auto-generated from JSON manifests. Do not edit manually.\n\nexport type ManifestTypes = {\n\n};\n');
});

test('URL base prefixes preserve relative, rooted, and remote deployment paths', t => {
  const directory = fixture(t);
  writeManifest(directory);
  for (const basePath of ['./nested/manifests', '../manifests/', '/play/manifests', 'https://cdn.example/game/manifests', '//cdn.example/manifests/']) {
    const result = run('generate-types', '--base-path', basePath, directory);
    assert.equal(result.status, 0, result.stderr);
    const expected = basePath.replace(/\/?$/, '/') + 'sample.json';
    assert.ok(generatedTypes(directory).includes(JSON.stringify(expected)), basePath);
  }
});

test('invalid JSON and manifest shapes fail without replacing the last valid helper', t => {
  const directory = fixture(t);
  writeManifest(directory);
  assert.equal(run('generate-types', directory).status, 0);
  const generated = generatedTypes(directory);
  const invalidContents = [
    '{', 'null', '[]', '{}', '{"textures":null}', '{"textures":[]}',
    '{"textures":"./image.svg"}', '{"textures":{"hero":17}}',
    '{"textures":{"hero":""}}', '{"textures":{"hero":"   "}}',
  ];
  for (const content of invalidContents) {
    fs.writeFileSync(path.join(directory, 'sample.json'), content);
    const result = run('generate-types', directory);
    assert.equal(result.status, 1, content);
    assert.match(result.stderr, /sample.json/);
    assert.equal(generatedTypes(directory), generated, content);
  }
  assert.deepEqual(fs.readdirSync(directory).sort(), ['manifestTypes.ts', 'sample.json']);
});

test('unusable and colliding filenames fail with a useful error and preserve existing output', t => {
  const directory = fixture(t);
  writeManifest(directory);
  assert.equal(run('generate-types', directory).status, 0);
  const generated = generatedTypes(directory);
  for (const filename of ['123.json', '---.json']) {
    writeManifest(directory, filename);
    const result = run('generate-types', directory);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Cannot generate a TypeScript identifier/);
    assert.equal(generatedTypes(directory), generated);
    fs.unlinkSync(path.join(directory, filename));
  }
  writeManifest(directory, 'foo-bar.json');
  writeManifest(directory, 'foo_bar.json');
  const result = run('generate-types', directory);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /name collision.*foo_bar.json.*foo-bar.json.*FooBarAssets/);
  assert.equal(generatedTypes(directory), generated);
});

test('manifest commands reject malformed options before creating or rewriting files', t => {
  const directory = path.join(fixture(t), 'missing');
  const invalidArgs = [
    ['--base-path'], ['--base-path', ''], ['--base-path', '-h'],
    ['--base-path', '/one', '--base-path', '/two'], ['--unexpected'], ['extra'],
    ['--base-path', '/manifests?version=1'], ['--base-path', '/manifests#hash'],
    ['--base-path', 'has space'], ['--base-path', 'C:\\manifests'],
    ['--base-path', 'data:image/png,anything'], ['--base-path', 'https://'],
  ];
  for (const command of ['generate-types', 'watch-manifests', 'init-manifests']) {
    for (const args of invalidArgs) {
      const result = run(command, directory, ...args);
      assert.equal(result.status, 1, `${command} ${args.join(' ')}`);
      assert.match(result.stderr, /Error:/);
      assert.equal(fs.existsSync(directory), false);
    }
  }
});

test('initialization uses portable asset URLs and preserves an existing manifest', t => {
  const directory = path.join(fixture(t), 'manifests');
  const result = run('init-manifests', directory, '--base-path', '/nested/manifests');
  assert.equal(result.status, 0, result.stderr);
  const example = JSON.parse(fs.readFileSync(path.join(directory, 'game_manifest.json'), 'utf8'));
  assert.equal(example.textures.hero, '../assets/hero.png');
  assert.match(generatedTypes(directory), /"\/nested\/manifests\/game_manifest.json"/);
  writeManifest(directory, 'game_manifest.json', { textures: { custom: './custom.svg' } });
  assert.equal(run('init-manifests', directory).status, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directory, 'game_manifest.json'), 'utf8')), { textures: { custom: './custom.svg' } });
  assert.match(generatedTypes(directory), /"custom": string/);
  assert.doesNotMatch(generatedTypes(directory), /"hero": string/);
});

async function verifyWatchRecovery(t, forcePolling = false) {
  const directory = fixture(t);
  writeManifest(directory);
  const fallbackScript = `
    const fs = require('node:fs');
    fs.watch = () => { throw Object.assign(new Error('Native watch capacity exhausted'), { code: 'ENOSPC' }); };
    const { watchManifestsFolder } = require(${JSON.stringify(path.join(path.dirname(packagePath), 'cli/watch-manifests.js'))});
    const watcher = watchManifestsFolder(${JSON.stringify(directory)}, '/nested/manifests');
    process.stdin.resume();
    process.stdin.on('end', () => watcher.close());
  `;
  const args = forcePolling ? ['-e', fallbackScript] : [executable, 'watch-manifests', directory, '--base-path', '/nested/manifests'];
  const child = spawn(process.execPath, args, {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  const closed = once(child, 'close');
  try {
    await waitFor(() => fs.existsSync(path.join(directory, 'manifestTypes.ts')), output || 'watch did not generate initial types');
    const generated = generatedTypes(directory);
    assert.match(generated, /"\/nested\/manifests\/sample.json"/);
    fs.writeFileSync(path.join(directory, 'sample.json'), '{');
    await waitFor(() => output.includes('Cannot read manifest'), () => `watch did not report invalid JSON: ${output}`);
    assert.equal(child.exitCode, null, output);
    assert.equal(generatedTypes(directory), generated);
    writeManifest(directory, 'sample.json', { textures: { recovered: './recovered.svg' } });
    await waitFor(() => generatedTypes(directory).includes('"recovered": string'), 'watch did not recover after valid JSON');
    fs.unlinkSync(path.join(directory, 'sample.json'));
    await waitFor(() => !generatedTypes(directory).includes('SampleAssets'), 'watch retained a deleted manifest');
    assert.equal(child.exitCode, null, output);
    if (forcePolling) assert.match(output, /Native manifest watching unavailable \(ENOSPC\); using polling/);
  } finally {
    if (forcePolling) child.stdin.end();
    else child.kill();
    const shutdownTimeout = setTimeout(() => child.kill(), 1000);
    try {
      const [code] = await closed;
      if (forcePolling) assert.equal(code, 0, 'closing the polling watcher must release its timers');
    } finally {
      clearTimeout(shutdownTimeout);
    }
  }
}

test('watch mode survives invalid edits, recovers, and removes deleted manifest helpers', { timeout: 15000 }, async t => {
  await verifyWatchRecovery(t);
});

test('watch mode falls back to polling when native watchers are unavailable and closes cleanly', { timeout: 15000 }, async t => {
  await verifyWatchRecovery(t, true);
});
