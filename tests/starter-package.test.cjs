const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawnSync } = require('node:child_process');
const { createRequire } = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const packagePath = require.resolve(process.env.REACT_GAME_PACKAGE || '../dist');
const packageRoot = path.resolve(path.dirname(packagePath), '..');
const packageRequire = createRequire(packagePath);

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options });
  assert.equal(result.status, 0, `${command} ${args.join(' ')}\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

function copyDependencies(modules) {
  // Runtime resolution stays entirely inside the generated project. Only the
  // compiler and bundler are borrowed from the test runner's toolchain.
  for (const dependency of ['react', 'react-reconciler', 'scheduler', 'loose-envify', 'js-tokens']) {
    fs.cpSync(path.dirname(packageRequire.resolve(dependency + '/package.json')),
      path.join(modules, dependency), { recursive: true, dereference: true });
  }
  for (const dependency of ['@types/react', '@types/prop-types', 'csstype']) {
    fs.cpSync(path.dirname(require.resolve(dependency + '/package.json')),
      path.join(modules, dependency), { recursive: true, dereference: true });
  }
}

class EventTarget {
  listeners = new Map();
  addEventListener(name, listener) {
    if (!this.listeners.has(name)) this.listeners.set(name, new Set());
    this.listeners.get(name).add(listener);
  }
  removeEventListener(name, listener) { this.listeners.get(name)?.delete(listener); }
  dispatch(name, event) { for (const listener of [...(this.listeners.get(name) || [])]) listener(event); }
  count() { return [...this.listeners.values()].reduce((count, listeners) => count + listeners.size, 0); }
}

function verifySampleInput(consumer, recipeConfig) {
  const consumerRequire = createRequire(path.join(consumer, 'package.json'));
  const React = consumerRequire('react');
  const { render, GameReconciler } = consumerRequire('react-game');
  const ts = require('typescript');
  const verification = fs.mkdtempSync(path.join(consumer, '.verification-'));
  // Compile the actual packed template and its local imports. The two charged
  // runs change only config values; gameplay and UI implementation stay identical.
  for (const relative of ['Game.tsx', 'garden.config.ts', 'recipes/progression.ts']) {
    let source = fs.readFileSync(path.join(consumer, 'src', relative), 'utf8');
    if (relative === 'garden.config.ts' && recipeConfig) {
      source = source.replace(/^  goal: 6,$/m, `  goal: ${recipeConfig.goal},`)
        .replace(/^  chargeCapacity: null,$/m, `  chargeCapacity: ${recipeConfig.chargeCapacity},`);
    }
    const compiled = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
    });
    const filename = path.join(verification, relative.replace(/\.tsx?$/, '.js'));
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.writeFileSync(filename, compiled.outputText);
  }
  const { SignalGarden } = consumerRequire(path.join(verification, 'Game.js'));
  assert.equal(typeof SignalGarden, 'function');
  const previous = {
    window: global.window, Image: global.Image,
    requestAnimationFrame: global.requestAnimationFrame, cancelAnimationFrame: global.cancelAnimationFrame,
  };
  const frames = new Map();
  let frameId = 0;
  let time = 0;
  global.window = new EventTarget();
  global.Image = class { src = ''; onload = null; onerror = null; };
  global.requestAnimationFrame = callback => { frames.set(++frameId, callback); return frameId; };
  global.cancelAnimationFrame = id => frames.delete(id);
  const canvas = new EventTarget();
  canvas.width = 800;
  canvas.height = 800;
  canvas.style = {};
  canvas.setPointerCapture = () => {};
  canvas.releasePointerCapture = () => {};
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: canvas.width, height: canvas.height });
  const texts = [];
  const stack = [];
  const context = {
    canvas, globalAlpha: 1,
    save() { stack.push({ fillStyle: this.fillStyle, font: this.font, globalAlpha: this.globalAlpha }); },
    restore() { Object.assign(this, stack.pop()); },
    clearRect() {}, beginPath() {}, closePath() {}, arcTo() {}, moveTo() {}, rect() {}, clip() {},
    rotate() {}, drawImage() {}, translate() {}, fillRect() {}, fill() {}, stroke() {},
    fillText: (text, x, y) => texts.push({ text, x, y }),
    measureText: text => ({ width: text.length * 7 }),
  };
  canvas.getContext = () => context;
  let root;
  const step = () => {
    GameReconciler.flushPassiveEffects();
    texts.length = 0;
    const pending = [...frames.values()];
    frames.clear();
    time += 40;
    pending.forEach(callback => callback(time));
  };
  const tap = label => {
    const button = texts.find(item => item.text === label);
    assert.ok(button, `Missing rendered button: ${label}`);
    const event = { button: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: button.x, clientY: button.y };
    canvas.dispatch('pointerdown', event);
    canvas.dispatch('pointerup', event);
    step();
  };
  const hasText = text => texts.some(item => item.text === text);
  try {
    root = render(React.createElement(SignalGarden, { width: 800, height: 800 }), canvas, {
      diagnostics: { projectId: 'sample-game', buildId: 'package-build', target: global.window, performance: { sampleCapacity: 5 } },
    });
    step();
    if (recipeConfig) {
      const { goal, chargeCapacity } = recipeConfig;
      const expectState = (litFlowers, charges) => {
        assert.deepEqual(root.diagnostics.snapshot().game, { litFlowers, totalFlowers: goal, charges, chargeCapacity });
        assert.ok(hasText(`${litFlowers} / ${goal} LIT`));
        assert.ok(hasText(`LIGHT ${charges} / ${chargeCapacity}`));
      };
      expectState(0, chargeCapacity);
      tap('Gather light');
      expectState(0, chargeCapacity);
      for (let count = 1; count <= chargeCapacity; count++) {
        tap('Send a pulse');
        expectState(count, chargeCapacity - count);
      }
      tap('Send a pulse');
      expectState(chargeCapacity, 0);
      assert.equal(root.diagnostics.snapshot().objects.find(object => object.id === 'garden:signal-control').properties.disabled, true);
      tap('Gather light');
      expectState(chargeCapacity, 1);
      for (let count = 1; count <= chargeCapacity; count++) tap('Gather light');
      expectState(chargeCapacity, chargeCapacity);
      assert.equal(root.diagnostics.snapshot().objects.find(object => object.id === 'garden:gather-control').properties.disabled, true);
      tap('Start over');
      expectState(0, chargeCapacity);
      for (let count = 1; count <= goal; count++) {
        if (root.diagnostics.snapshot().game.charges === 0) tap('Gather light');
        tap('Send a pulse');
        assert.equal(root.diagnostics.snapshot().game.litFlowers, count);
      }
      expectState(goal, 0);
      const completed = root.diagnostics.snapshot().objects.find(object => object.id === 'garden:completion');
      assert.equal(completed.properties.litFlowers, goal);
      tap('Garden awake');
      tap('Gather light');
      expectState(goal, 0);
      root.update(React.createElement(SignalGarden, { width: 390, height: 710 }));
      step();
      expectState(goal, 0);
      tap('Start over');
      expectState(0, chargeCapacity);
      assert.equal(root.diagnostics.snapshot().objects.some(object => object.id === 'garden:completion'), false);
      tap('Send a pulse');
      expectState(1, chargeCapacity - 1);
      tap('Gather light');
      expectState(1, chargeCapacity);
    } else {
      assert.ok(hasText('0 / 6 LIT'));
      assert.deepEqual(root.diagnostics.snapshot().game, { litFlowers: 0, totalFlowers: 6 });
      assert.equal(hasText('Gather light'), false, 'default UI has no optional resource control');
      const initialPerformance = root.diagnostics.snapshot().performance;
      assert.equal(initialPerformance.totalFrames, 1);
      assert.equal(initialPerformance.sampleCapacity, 5);
      assert.ok(initialPerformance.counts.nativeObjects > 0);
      const control = root.diagnostics.snapshot().objects.find(object => object.id === 'garden:signal-control');
      assert.ok(control, 'the starter exposes its semantic signal control through the public registry');
      const controlReference = { id: control.id, registrationId: control.registrationId };
      assert.equal(root.diagnostics.selectObject(controlReference).ok, true);
      assert.equal(root.diagnostics.snapshot().selection.properties.litFlowers, 0);
      assert.equal(root.diagnostics.snapshot().selection.source.file, 'src/Game.tsx');
      assert.equal(root.diagnostics.snapshot().game.litFlowers, 0, 'diagnostic selection does not dispatch gameplay input');
      tap('Start over');
      assert.ok(hasText('0 / 6 LIT'), 'reset begins disabled');
      for (let count = 1; count <= 6; count++) {
        tap('Send a pulse');
        assert.ok(hasText(`${count} / 6 LIT`), `pointer input should light beacon ${count}`);
        assert.equal(root.diagnostics.snapshot().game.litFlowers, count);
        assert.equal(root.diagnostics.snapshot().selection.registrationId, control.registrationId);
        assert.equal(root.diagnostics.snapshot().selection.properties.litFlowers, count);
      }
      const completed = root.diagnostics.snapshot().objects.find(object => object.id === 'garden:completion');
      assert.ok(completed, 'finishing a round registers its temporary completion object');
      const completionReference = { id: completed.id, registrationId: completed.registrationId };
      assert.equal(root.diagnostics.selectObject(completionReference).ok, true);
      tap('The garden is glowing');
      assert.ok(hasText('6 / 6 LIT'), 'completed gardens cannot accumulate extra signals');
      root.update(React.createElement(SignalGarden, { width: 390, height: 710 }));
      step();
      assert.ok(hasText('6 / 6 LIT'), 'responsive rerenders preserve the round');
      assert.equal(root.diagnostics.snapshot().selection.registrationId, completed.registrationId);
      tap('Start over');
      assert.ok(hasText('0 / 6 LIT'));
      assert.equal(root.diagnostics.snapshot().selection, null, 'removing a selected object clears diagnostic selection');
      assert.equal(root.diagnostics.selectObject(completionReference).ok, false);
      tap('Send a pulse');
      assert.ok(hasText('1 / 6 LIT'), 'a new round accepts input');
      for (let count = 2; count <= 6; count++) tap('Send a pulse');
      const nextCompletion = root.diagnostics.snapshot().objects.find(object => object.id === 'garden:completion');
      assert.notEqual(nextCompletion.registrationId, completed.registrationId);
      assert.equal(root.diagnostics.selectObject(completionReference).reason, 'stale-registration');
      const measured = root.diagnostics.snapshot().performance;
      assert.ok(measured.totalFrames > measured.sampleCapacity);
      assert.equal(measured.samples.length, 5);
      assert.ok(measured.samples.every(sample => sample.updateMs >= 0 && sample.renderMs >= 0));
    }
    root.unmount();
    assert.equal(global.window.__REACT_GAME_DIAGNOSTICS__, undefined);
    assert.equal(canvas.count(), 0);
    assert.equal(global.window.count(), 0);
    assert.equal(frames.size, 0);
    assert.equal(root.diagnostics.snapshot().performance.state, 'stopped');
    assert.ok(Object.values(root.diagnostics.snapshot().performance.counts).every(count => count === 0));
  } finally {
    root?.unmount();
    GameReconciler.flushPassiveEffects();
    Object.assign(global, previous);
  }
}

test('the packed public CLI creates a portable typed starter with working Canvas input and state', { timeout: 60000 }, t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'react-game-starter-package-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const packed = JSON.parse(run('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', directory], {
    cwd: packageRoot,
    env: { ...process.env, npm_config_cache: path.join(directory, 'npm-cache'), npm_config_offline: 'true' },
  }));
  const archive = path.join(directory, packed[0].filename);
  const inventory = packed[0].files.map(file => file.path);
  for (const required of ['project.js', 'project.d.ts', 'dist/project/index.js', 'dist/project/index.d.ts',
    'templates/starter/src/Game.tsx', 'templates/starter/src/main.tsx', 'templates/starter/webpack.config.cjs',
    'templates/starter/src/garden.config.ts', 'templates/starter/src/recipes/progression.ts']) {
    assert.ok(inventory.includes(required), `Missing packed public file: ${required}`);
  }
  assert.ok(inventory.every(file => !file.startsWith('src/') && !file.startsWith('.local-plans/')));
  run('tar', ['-xzf', archive, '-C', directory]);
  const creator = path.join(directory, 'package');
  const consumer = path.join(directory, 'sample-game');
  const output = run(process.execPath, [path.join(creator, 'bin/react-game'), 'create', consumer,
    '--engine-package', archive]);
  assert.match(output, /npm install/);
  const { readProjectConfig } = require(path.join(creator, 'project'));
  const config = readProjectConfig(consumer);
  assert.equal(config.id, 'sample-game');
  const manifest = JSON.parse(fs.readFileSync(path.join(consumer, 'package.json'), 'utf8'));
  assert.equal(manifest.dependencies['react-game'], 'file:vendor/react-game.tgz');
  assert.deepEqual(fs.readFileSync(path.join(consumer, 'vendor/react-game.tgz')), fs.readFileSync(archive));
  assert.equal(fs.existsSync(path.join(consumer, 'node_modules')), false);
  for (const name of ['dev', 'check', 'build', 'preview']) assert.equal(typeof manifest.scripts[name], 'string');

  const modules = path.join(consumer, 'node_modules');
  fs.mkdirSync(modules);
  fs.cpSync(creator, path.join(modules, 'react-game'), { recursive: true });
  copyDependencies(modules);
  assert.equal(fs.existsSync(path.join(modules, 'react-game/src')), false);
  assert.equal(fs.lstatSync(path.join(modules, 'react-game')).isSymbolicLink(), false);
  run(process.execPath, [require.resolve('typescript/bin/tsc'), '--noEmit', '-p', consumer], { cwd: consumer });

  fs.writeFileSync(path.join(consumer, 'project-api.ts'), `
import { createProject, readProjectConfig, validateProjectConfig, PROJECT_CONFIG_FILE,
  runProjectOperation, startProjectOperation, createBuildIdentity, BuildIdentityPlugin,
  exportProject, readExportArtifact, createProjectHandoff, verifyProjectHandoff,
  prepareFlyRelease, readFlyRelease, publishFlyRelease, rollbackFlyRelease, getFlyReleaseStatus } from 'react-game/project';
const result = createProject({ directory: './other-game', id: 'other-game', enginePackage: './engine.tgz' });
const filename: string = PROJECT_CONFIG_FILE;
const entry: string = result.config.paths.entry;
const files: string[] = result.files;
const validated = validateProjectConfig(readProjectConfig('.'));
const argumentsList: string[] = validated.operations.build.args;
const completed = runProjectOperation('.', 'build').then(result => {
  const build: string | null = result.buildId;
  const exit: number | null = result.exitCode;
});
const running = startProjectOperation('.', 'preview');
running.ready.then(result => result.status);
running.stop();
const identity: string = createBuildIdentity('.').info.buildId;
new BuildIdentityPlugin();
const artifact = exportProject({ directory: '.', destination: '../export' });
const artifactId: string = readExportArtifact(artifact.directory).manifest.artifactId;
const handoff = createProjectHandoff({ directory: '.', destination: '../source' });
const sourceId: string = verifyProjectHandoff(handoff.directory).sourceDigest;
const release = prepareFlyRelease({ artifactDirectory: artifact.directory, destination: '../release', app: 'sample-game', region: 'mad' });
const releaseId: string = readFlyRelease(release.directory).plan.releaseId;
publishFlyRelease({ directory: release.directory, historyDirectory: '../history', operation: 'update' });
rollbackFlyRelease({ historyDirectory: '../history', releaseId });
getFlyReleaseStatus({ historyDirectory: '../history' }).then(result => result.status);
// @ts-expect-error Release adapters require an explicit target application.
prepareFlyRelease({ artifactDirectory: '../export', destination: '../release', region: 'mad' });
// @ts-expect-error Source paths and artifact paths are separate contracts.
exportProject({ directory: '.', destination: '../export', publish: true });
// @ts-expect-error Deployment is not a supported build operation.
runProjectOperation('.', 'deploy');
// @ts-expect-error Build is finite and does not create a long-running handle.
startProjectOperation('.', 'build');
// @ts-expect-error Directory must be a path string.
createProject({ directory: 123 });
// @ts-expect-error Unsupported operation names must not silently become any.
validated.operations.deploy.command;
// @ts-expect-error The project entry has a declared string type.
const invalidEntry: number = result.config.paths.entry;
`);
  run(process.execPath, [require.resolve('typescript/bin/tsc'), '--noEmit', '--strict', '--skipLibCheck',
    '--moduleResolution', 'node', '--target', 'ES2020', '--types', 'react', 'project-api.ts'], { cwd: consumer });

  fs.writeFileSync(path.join(consumer, 'diagnostic-api.ts'), `
import { createDiagnosticHost, useDiagnosticObject, type DiagnosticObjectInput,
  type DiagnosticObjectReference, type DiagnosticPerformanceSnapshot,
  type DiagnosticPerformanceOptions, type DiagnosticFrameSample, type DiagnosticTimingStats,
  type DiagnosticResourceCounts } from 'react-game';
const descriptor: DiagnosticObjectInput = { id: 'sample:control', kind: 'control', label: 'Sample control', properties: { count: 1 }, source: { file: 'src/Game.tsx', line: 3 } };
function Probe() { useDiagnosticObject(descriptor); return null; }
const performanceOptions: DiagnosticPerformanceOptions = { sampleCapacity: 60 };
const host = createDiagnosticHost({ projectId: 'sample-game', buildId: 'sample-build', target: {}, performance: performanceOptions });
const performance: DiagnosticPerformanceSnapshot | null = host.api.snapshot().performance;
if (performance) {
  const sample: DiagnosticFrameSample | undefined = performance.samples[0];
  const statistics: DiagnosticTimingStats = performance.stats.renderMs;
  const mean: number | null = statistics.mean;
  const resources: DiagnosticResourceCounts = performance.counts;
  const nativeObjects: number = resources.nativeObjects;
}
const registered = host.registerObject(descriptor);
if (registered.ok) {
  const reference: DiagnosticObjectReference = { id: registered.registration.id, registrationId: registered.registration.registrationId };
  registered.registration.update({ kind: 'control', label: 'Updated control', properties: { count: 2 } });
  host.api.selectObject(reference);
  registered.registration.dispose();
}
host.api.selectObject(null);
const selected = host.api.snapshot().selection;
if (selected) { const token: string = selected.registrationId; }
// @ts-expect-error Selection requires the current registration token, not an ID alone.
host.api.selectObject({ id: 'sample:control' });
// @ts-expect-error Explicit serializable metadata cannot contain gameplay functions.
useDiagnosticObject({ id: 'sample:bad', kind: 'control', label: 'Bad', properties: { activate: () => {} } });
// @ts-expect-error The browser diagnostics API cannot move gameplay objects.
host.api.moveObject('sample:control', { x: 10 });
// @ts-expect-error Performance capacity must be a number.
createDiagnosticHost({ projectId: 'sample-game', buildId: 'sample-build', performance: { sampleCapacity: '60' } });
// @ts-expect-error Browser observations do not expose a way to inject frame samples.
host.api.recordFrame({ frameIntervalMs: 33, updateMs: 1, renderMs: 2 });
`);
  run(process.execPath, [require.resolve('typescript/bin/tsc'), '--noEmit', '--strict', '--skipLibCheck',
    '--moduleResolution', 'node', '--target', 'ES2020', '--types', 'react', 'diagnostic-api.ts'], { cwd: consumer });

  fs.writeFileSync(path.join(consumer, 'verification-webpack.config.cjs'), `
const config = require('./webpack.config.cjs');
config.resolve.modules = [${JSON.stringify(modules)}];
config.resolveLoader = { modules: [${JSON.stringify(path.dirname(path.dirname(require.resolve('ts-loader/package.json'))))}] };
config.stats = 'errors-warnings';
module.exports = config;
`);
  run(process.execPath, [require.resolve('webpack-cli/bin/cli.js'), '--config',
    path.join(consumer, 'verification-webpack.config.cjs'), '--mode', 'production'], {
    cwd: consumer,
    env: { ...process.env, NODE_PATH: path.dirname(path.dirname(require.resolve('webpack/package.json'))) },
  });
  const outputDirectory = path.join(consumer, config.paths.output);
  const html = fs.readFileSync(path.join(outputDirectory, 'index.html'), 'utf8');
  const bundle = fs.readdirSync(outputDirectory).find(file => /^game\..*\.js$/.test(file));
  assert.ok(bundle && fs.statSync(path.join(outputDirectory, bundle)).size > 0);
  assert.ok(html.includes(bundle));
  assert.doesNotMatch(html, /src=["']\//, 'the emitted bundle URL must support subdirectory hosting');
  const buildInfo = JSON.parse(fs.readFileSync(path.join(outputDirectory, 'build-info.json'), 'utf8'));
  const staticState = JSON.parse(fs.readFileSync(path.join(outputDirectory, '__react_game__/build-state.json'), 'utf8'));
  assert.equal(staticState.status, 'succeeded');
  assert.equal(staticState.requestedBuildId, buildInfo.buildId);
  assert.ok(fs.readFileSync(path.join(outputDirectory, bundle), 'utf8').includes('./__react_game__/build-state.json'),
    'Generated consumers must use the portable relative status asset.');
  for (const asset of ['garden.svg', 'flower.svg']) {
    assert.deepEqual(fs.readFileSync(path.join(outputDirectory, 'assets', asset)),
      fs.readFileSync(path.join(consumer, config.paths.assets, 'assets', asset)));
  }
  verifySampleInput(consumer);
  verifySampleInput(consumer, { goal: 6, chargeCapacity: 3 });
  verifySampleInput(consumer, { goal: 4, chargeCapacity: 2 });
});
