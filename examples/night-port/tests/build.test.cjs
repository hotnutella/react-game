const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createBuildIdentity, BuildIdentityPlugin } = require('react-game/project');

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
    'bench-site', 'courier-post', 'crew-arm', 'crew-body', 'crew-leg', 'gull', 'hammer', 'spark', 'tool-rack',
    'signal-lantern']) {
    assert.ok(textures.some((name) => name.startsWith(asset + '.') && name.endsWith('.svg')), asset);
  }
});

test('served build metadata and embedded runtime identity match current sources and installed engine', () => {
  const root = path.resolve(__dirname, '..');
  const info = JSON.parse(fs.readFileSync(path.join(root, 'dist/build-info.json'), 'utf8'));
  assert.deepEqual(info, createBuildIdentity(root).info);
  assert.match(info.buildId, /^sha256-[a-f0-9]{64}$/);
  const bundles = fs.readdirSync(path.join(root, 'dist')).filter((name) => /^game\..+\.js$/.test(name));
  assert.ok(bundles.some((name) => fs.readFileSync(path.join(root, 'dist', name), 'utf8').includes(info.buildId)));
});

test('content identity detects dirty source, assets, lockfile and installed engine changes without Git', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'night-port-build-id-'));
  const engine = path.join(root, 'installed-engine');
  fs.mkdirSync(path.join(root, 'src/assets'), { recursive: true });
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.mkdirSync(path.join(engine, 'dist'), { recursive: true });
  for (const filename of ['package.json', 'package-lock.json', 'tsconfig.json', 'webpack.config.cjs',
    'index.html', 'scripts/preview.cjs', 'src/main.ts', 'src/assets/texture.svg']) {
    fs.writeFileSync(path.join(root, filename), filename === 'package.json' ? '{"version":"1.0.0"}' : filename);
  }
  const config = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../react-game.config.json'), 'utf8'));
  config.paths.entry = 'src/main.' + (root.includes('watch-id-') ? 'js' : 'ts');
  fs.mkdirSync(path.join(root, 'src/assets'), { recursive: true });
  fs.writeFileSync(path.join(root, 'react-game.config.json'), JSON.stringify(config));
  fs.writeFileSync(path.join(engine, 'package.json'), '{"version":"0.1.0"}');
  fs.writeFileSync(path.join(engine, 'dist/index.js'), 'engine-old');
  const identity = () => createBuildIdentity(root, 'production', engine).info.buildId;
  try {
    const oldBuild = identity();
    assert.equal(identity(), oldBuild, 'Identical contents reproduce the same ID.');
    assert.notEqual(createBuildIdentity(root, 'development', engine).info.buildId, oldBuild);
    for (const filename of ['src/main.ts', 'src/assets/texture.svg', 'package-lock.json',
      'installed-engine/dist/index.js']) {
      const fullPath = path.join(root, filename);
      const original = fs.readFileSync(fullPath);
      fs.appendFileSync(fullPath, '\nchanged');
      assert.notEqual(identity(), oldBuild, filename);
      fs.writeFileSync(fullPath, original);
      assert.equal(identity(), oldBuild);
    }
    fs.writeFileSync(path.join(root, 'src/new.ts'), 'new source');
    assert.notEqual(identity(), oldBuild, 'New source files also change identity.');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('watch rebuild refreshes embedded identity when unimported content or installed engine changes', { timeout: 15_000 }, async () => {
  const webpack = require('webpack');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'night-port-watch-id-'));
  const engine = path.join(root, 'node_modules/react-game');
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.mkdirSync(path.join(engine, 'dist'), { recursive: true });
  for (const filename of ['package.json', 'package-lock.json', 'tsconfig.json', 'webpack.config.cjs',
    'index.html', 'scripts/preview.cjs']) {
    fs.writeFileSync(path.join(root, filename), filename === 'package.json' ? '{"version":"1.0.0"}' : filename);
  }
  const config = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../react-game.config.json'), 'utf8'));
  config.paths.entry = 'src/main.' + (root.includes('watch-id-') ? 'js' : 'ts');
  fs.mkdirSync(path.join(root, 'src/assets'), { recursive: true });
  fs.writeFileSync(path.join(root, 'react-game.config.json'), JSON.stringify(config));
  fs.writeFileSync(path.join(engine, 'package.json'), '{"version":"0.1.0"}');
  fs.writeFileSync(path.join(engine, 'dist/index.js'), 'engine-old');
  fs.writeFileSync(path.join(root, 'src/main.js'), 'console.log(__REACT_GAME_BUILD_ID__);');
  fs.writeFileSync(path.join(root, 'src/content.json'), '{"revision":1}');
  const compiler = webpack({
    context: root, mode: 'development', devtool: false, entry: './src/main.js',
    output: { path: path.join(root, 'dist'), filename: 'game.js' },
    plugins: [new BuildIdentityPlugin()],
  });
  let watcher;
  let timeout;
  try {
    await new Promise((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('Timed out waiting for build identity refresh.')), 10_000);
      const observedIds = new Set();
      watcher = compiler.watch({ aggregateTimeout: 10, poll: 50 }, (error, stats) => {
        try {
          assert.ifError(error);
          assert.equal(stats.hasErrors(), false, stats.toString({ all: false, errors: true }));
          const info = JSON.parse(fs.readFileSync(path.join(root, 'dist/build-info.json'), 'utf8'));
          assert.equal(info.buildId, createBuildIdentity(root, 'development').info.buildId);
          assert.equal(observedIds.has(info.buildId), false, 'Each content change receives a new identity.');
          assert.ok(fs.readFileSync(path.join(root, 'dist/game.js'), 'utf8').includes(info.buildId));
          observedIds.add(info.buildId);
          if (observedIds.size === 1) fs.writeFileSync(path.join(root, 'src/content.json'), '{"revision":2}');
          else if (observedIds.size === 2) fs.writeFileSync(path.join(engine, 'dist/index.js'), 'engine-new');
          else resolve();
        } catch (failure) { reject(failure); }
      });
    });
  } finally {
    clearTimeout(timeout);
    if (watcher) await new Promise((resolve) => watcher.close(resolve));
    await new Promise((resolve) => compiler.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
});
