const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const packagePath = require.resolve(process.env.REACT_GAME_PACKAGE || '../dist');
const packageRoot = path.resolve(path.dirname(packagePath), '..');
const { createBuildIdentity, BuildIdentityPlugin } = require(path.join(packageRoot, 'project'));
const { createDiagnosticHost } = require(path.join(packageRoot, 'dist/diagnostics'));
const version = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8')).version;

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'react-game-identity-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const dir of ['src', 'public/assets', 'scripts', 'node_modules/react-game/dist']) fs.mkdirSync(path.join(root, dir), { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), '{"version":"1.0.0"}');
  fs.writeFileSync(path.join(root, 'package-lock.json'), '{}');
  fs.writeFileSync(path.join(root, 'src/main.js'), 'console.log(__REACT_GAME_BUILD_ID__);');
  fs.writeFileSync(path.join(root, 'src/content.json'), '{"color":"blue"}');
  fs.writeFileSync(path.join(root, 'public/assets/garden.svg'), '<svg/>');
  fs.writeFileSync(path.join(root, 'scripts/preview.cjs'), '// preview');
  fs.writeFileSync(path.join(root, 'webpack.config.cjs'), '// webpack');
  fs.writeFileSync(path.join(root, 'tsconfig.json'), '{}');
  fs.writeFileSync(path.join(root, 'index.html'), '<html></html>');
  fs.writeFileSync(path.join(root, 'node_modules/react-game/package.json'), JSON.stringify({ name: 'react-game', version }));
  fs.writeFileSync(path.join(root, 'node_modules/react-game/dist/index.js'), '// engine');
  fs.writeFileSync(path.join(root, 'react-game.config.json'), JSON.stringify({
    schemaVersion: 1, id: 'identity-game', engine: { package: 'react-game', version },
    paths: { entry: 'src/main.js', assets: 'public', output: 'dist' },
    operations: Object.fromEntries(['dev', 'check', 'build', 'preview'].map(name => [name, { command: 'node', args: [] }])),
  }));
  return root;
}

test('public identity follows content inputs and installed engine, independent of checkout paths and metadata', t => {
  const root = fixture(t);
  const baseline = createBuildIdentity(root).info;
  assert.equal(baseline.projectId, 'identity-game');
  assert.equal(baseline.mode, 'production');
  assert.match(baseline.buildId, /^sha256-[a-f0-9]{64}$/);
  for (const filename of ['src/main.js', 'src/content.json', 'public/assets/garden.svg', 'scripts/preview.cjs',
    'webpack.config.cjs', 'tsconfig.json', 'package.json', 'package-lock.json', 'index.html', 'react-game.config.json',
    'node_modules/react-game/dist/index.js']) {
    const absolute = path.join(root, filename);
    const before = fs.readFileSync(absolute);
    fs.appendFileSync(absolute, '\n ');
    assert.notEqual(createBuildIdentity(root).info.buildId, baseline.buildId, filename);
    fs.writeFileSync(absolute, before);
    fs.utimesSync(absolute, new Date(), new Date());
    assert.deepEqual(createBuildIdentity(root).info, baseline);
  }
  for (const dir of ['dist', '.react-game', '.local-plans', 'tests']) {
    fs.mkdirSync(path.join(root, dir));
    fs.writeFileSync(path.join(root, dir, 'result.json'), '{"unrelated":true}');
  }
  fs.writeFileSync(path.join(root, 'README.md'), 'Working notes');
  assert.deepEqual(createBuildIdentity(root).info, baseline);
  const copy = root + '-copy';
  t.after(() => fs.rmSync(copy, { recursive: true, force: true }));
  fs.cpSync(root, copy, { recursive: true });
  assert.deepEqual(createBuildIdentity(copy).info, baseline);
  assert.notEqual(createBuildIdentity(root, 'development').info.buildId, baseline.buildId);
  fs.writeFileSync(path.join(root, 'src/new.js'), 'new source');
  assert.notEqual(createBuildIdentity(root).info.buildId, baseline.buildId);
  fs.unlinkSync(path.join(root, 'src/new.js'));
  fs.symlinkSync(path.join(root, 'index.html'), path.join(root, 'src/linked.html'));
  assert.throws(() => createBuildIdentity(root), /symbolic links/);
});

test('watch rebuilds refresh runtime identity and remove successful metadata after errors', { timeout: 20000 }, async t => {
  const root = fixture(t);
  const webpack = require('webpack');
  const compiler = webpack({
    context: root, mode: 'development', devtool: false, entry: './src/main.js',
    output: { path: path.join(root, 'dist'), filename: 'game.js' }, plugins: [new BuildIdentityPlugin()],
  });
  let watcher;
  let timeout;
  let step = 0;
  const entryFilename = path.join(root, 'src/main.js');
  const realEntryFilename = fs.realpathSync(entryFilename);
  let requestedSource = fs.readFileSync(entryFilename, 'utf8');
  const ids = new Set();
  try {
    await new Promise((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error(`Timed out at watch step ${step}`)), 15000);
      watcher = compiler.watch({ aggregateTimeout: 10, poll: 50 }, (error, stats) => {
        try {
          assert.ifError(error);
          const entry = [...stats.compilation.modules].find(module =>
            module.resource === entryFilename || module.resource === realEntryFilename);
          assert.ok(entry?.originalSource(), 'Each completion must identify the entry source it actually compiled');
          // Polling can complete a cached preceding compilation after the test
          // has requested new source. Wait for that source, not a callback count.
          // A failed completion must still invalidate metadata, even if obsolete.
          if (stats.hasErrors()) {
            assert.equal(fs.existsSync(path.join(root, 'dist/build-info.json')), false, 'Failed builds cannot retain success metadata.');
            assert.equal(fs.existsSync(path.join(root, 'dist/__react_game__/build-state.json')), false, 'Failed builds cannot retain static success status.');
          }
          if (entry.originalSource().source().toString() !== requestedSource) return;
          if (step === 3) {
            assert.ok(stats.hasErrors());
            step++;
            requestedSource = 'console.log("repaired", __REACT_GAME_BUILD_ID__);';
            fs.writeFileSync(entryFilename, requestedSource);
            return;
          }
          assert.equal(stats.hasErrors(), false, stats.toString({ all: false, errors: true }));
          const info = JSON.parse(fs.readFileSync(path.join(root, 'dist/build-info.json'), 'utf8'));
          assert.deepEqual(info, createBuildIdentity(root, 'development').info);
          const state = JSON.parse(fs.readFileSync(path.join(root, 'dist/__react_game__/build-state.json'), 'utf8'));
          assert.equal(state.status, 'succeeded');
          assert.equal(state.requestedBuildId, info.buildId);
          assert.equal(state.lastSuccessfulBuildId, info.buildId);
          assert.ok(fs.readFileSync(path.join(root, 'dist/game.js'), 'utf8').includes(info.buildId));
          assert.equal(ids.has(info.buildId), false);
          ids.add(info.buildId);
          step++;
          if (step === 1) fs.writeFileSync(path.join(root, 'src/content.json'), '{"color":"red"}');
          else if (step === 2) fs.writeFileSync(path.join(root, 'node_modules/react-game/dist/index.js'), '// engine updated');
          else if (step === 3) {
            requestedSource = 'syntax error !!!';
            fs.writeFileSync(entryFilename, requestedSource);
          }
          else resolve();
        } catch (failure) { reject(failure); }
      });
    });
  } finally {
    clearTimeout(timeout);
    if (watcher) await new Promise(resolve => watcher.close(resolve));
    await new Promise(resolve => compiler.close(resolve));
  }
});

test('immutable diagnostic assets work at root and nested static paths without a tooling endpoint', async t => {
  const root = fixture(t);
  const webpack = require('webpack');
  const build = async () => {
    const compiler = webpack({
      context: root, mode: 'production', devtool: false, entry: './src/main.js',
      output: { path: path.join(root, 'dist'), filename: 'game.js' }, plugins: [new BuildIdentityPlugin()],
    });
    try {
      await new Promise((resolve, reject) => compiler.run((error, stats) => {
        if (error || stats.hasErrors()) reject(error || new Error(stats.toString({ all: false, errors: true })));
        else resolve();
      }));
    } finally { await new Promise(resolve => compiler.close(resolve)); }
    return fs.readFileSync(path.join(root, 'dist/__react_game__/build-state.json'));
  };
  const original = await build();
  assert.deepEqual(await build(), original, 'Repeated builds emit byte-identical static status.');
  const info = JSON.parse(fs.readFileSync(path.join(root, 'dist/build-info.json'), 'utf8'));
  assert.deepEqual(JSON.parse(original), {
    protocolVersion: 1, projectId: 'identity-game', status: 'succeeded',
    requestedBuildId: info.buildId, lastSuccessfulBuildId: info.buildId, attemptId: null, error: null,
  });
  for (const mount of ['/', '/games/identity-game/']) {
    const requests = [];
    const location = { href: `https://static.example${mount}index.html?session=1` };
    const target = { location, fetch: async url => {
      requests.push(url);
      const pathname = new URL(url).pathname;
      assert.ok(pathname.startsWith(mount));
      const content = fs.readFileSync(path.join(root, 'dist', pathname.slice(mount.length)), 'utf8');
      return { ok: true, status: 200, json: async () => JSON.parse(content) };
    } };
    const host = createDiagnosticHost({ projectId: 'identity-game', buildId: info.buildId, target,
      buildStatusUrl: './__react_game__/build-state.json' });
    try {
      await new Promise(resolve => setImmediate(resolve));
      const state = host.api.snapshot().build;
      assert.deepEqual(requests, [`https://static.example${mount}__react_game__/build-state.json`]);
      assert.equal(state.connection, 'connected');
      assert.equal(state.status, 'succeeded');
      assert.equal(state.requestedBuildId, info.buildId);
      assert.equal(state.lastSuccessfulBuildId, info.buildId);
      assert.equal(state.displayedBuildId, info.buildId);
      assert.equal(state.error, null);
    } finally { host.dispose(); }
  }
});

test('an invalidated in-flight compilation cannot report its result under the next attempt identity', t => {
  const root = fixture(t);
  const hook = () => ({ callbacks: [], tap(_name, callback) { this.callbacks.push(callback); }, call(...args) { for (const callback of this.callbacks) callback(...args); } });
  const hooks = Object.fromEntries(['invalid', 'beforeCompile', 'thisCompilation', 'done', 'failed'].map(name => [name, hook()]));
  const compiler = {
    context: root, options: { mode: 'development', output: { path: path.join(root, 'dist') } }, hooks,
    webpack: {
      DefinePlugin: class { static runtimeValue(callback) { return callback; } apply() {} },
      Compilation: { PROCESS_ASSETS_STAGE_ADDITIONAL: 0 }, sources: { RawSource: class {} },
    },
  };
  const compilation = () => ({ fileDependencies: new Set(), contextDependencies: new Set(), hooks: { processAssets: hook() } });
  const connected = process.connected;
  const send = process.send;
  const events = [];
  process.connected = true;
  process.send = (event, callback) => { events.push(event); callback?.(); return true; };
  try {
    new BuildIdentityPlugin().apply(compiler);
    hooks.beforeCompile.call();
    const old = compilation();
    hooks.thisCompilation.call(old);
    const oldAttempt = events.at(-1).attemptId;
    hooks.invalid.call();
    const newAttempt = events.at(-1).attemptId;
    assert.notEqual(newAttempt, oldAttempt);
    assert.equal(events.at(-1).requestedBuildId, null);
    const before = events.length;
    hooks.done.call({ compilation: old, hasErrors: () => true, toString: () => 'obsolete compiler error' });
    hooks.failed.call(new Error('obsolete fatal error'));
    assert.equal(events.length, before, 'obsolete failure must leave the new requested attempt building');
    hooks.beforeCompile.call();
    const next = compilation();
    hooks.thisCompilation.call(next);
    assert.equal(events.at(-1).attemptId, newAttempt);
    assert.match(events.at(-1).requestedBuildId, /^sha256-/);
    hooks.done.call({ compilation: next, hasErrors: () => false });
    assert.equal(events.at(-1).status, 'succeeded');
    assert.equal(events.at(-1).attemptId, newAttempt);
    assert.equal(events.at(-1).buildId, createBuildIdentity(root, 'development').info.buildId);
  } finally {
    if (connected === undefined) delete process.connected; else process.connected = connected;
    if (send === undefined) delete process.send; else process.send = send;
  }
});
