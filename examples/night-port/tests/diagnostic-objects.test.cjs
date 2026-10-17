const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const { execFileSync } = require('node:child_process');

const appRoot = path.resolve(__dirname, '..');
const appRequire = createRequire(path.join(appRoot, 'package.json'));
const React = appRequire('react');
const { render, GameReconciler } = appRequire('react-game');
const ts = appRequire('typescript');
const adapterSource = fs.readFileSync(path.join(appRoot, 'src/WorkbenchDiagnostics.tsx'), 'utf8');
const compiledAdapter = ts.transpileModule(adapterSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
});
const adapter = {};
// Resolve the consumer's actual public package and React, never engine source.
new Function('require', 'exports', compiledAdapter.outputText)(appRequire, adapter);
const { WorkbenchDiagnostics } = adapter;

const compiled = fs.mkdtempSync(path.join(os.tmpdir(), 'night-port-object-session-'));
let GameSession, SAVE_VERSION, createInitialState;
try {
  execFileSync(process.execPath, [appRequire.resolve('typescript/bin/tsc'),
    path.join(appRoot, 'src/game/persistence.ts'), '--outDir', compiled,
    '--module', 'commonjs', '--target', 'ES2020', '--strict', '--skipLibCheck', '--types', 'node'],
  { cwd: appRoot, stdio: 'pipe' });
  ({ GameSession, SAVE_VERSION } = require(path.join(compiled, 'persistence.js')));
  ({ createInitialState } = require(path.join(compiled, 'rules.js')));
} finally { fs.rmSync(compiled, { recursive: true, force: true }); }

class EventTarget {
  listeners = new Map();
  addEventListener(name, listener) {
    if (!this.listeners.has(name)) this.listeners.set(name, new Set());
    this.listeners.get(name).add(listener);
  }
  removeEventListener(name, listener) { this.listeners.get(name)?.delete(listener); }
  count() { return [...this.listeners.values()].reduce((total, listeners) => total + listeners.size, 0); }
}

function runtime(t) {
  const previous = { window: global.window, requestAnimationFrame: global.requestAnimationFrame, cancelAnimationFrame: global.cancelAnimationFrame };
  const frames = new Map();
  let frameId = 0;
  global.window = new EventTarget();
  global.requestAnimationFrame = callback => { frames.set(++frameId, callback); return frameId; };
  global.cancelAnimationFrame = id => frames.delete(id);
  const canvas = new EventTarget();
  canvas.width = 800;
  canvas.height = 600;
  canvas.style = {};
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 });
  canvas.getContext = () => ({ canvas, clearRect() {}, save() {}, restore() {}, translate() {} });
  const roots = [];
  t.after(() => {
    for (const root of roots) root.unmount();
    GameReconciler.flushPassiveEffects();
    Object.assign(global, previous);
  });
  return {
    frames, canvas,
    mount(props) {
      const root = render(React.createElement(WorkbenchDiagnostics, props), canvas, {
        autoLayers: false, diagnostics: { projectId: 'night-port', buildId: 'consumer-build', target: global.window },
      });
      roots.push(root);
      GameReconciler.flushPassiveEffects();
      return root;
    },
    update(root, props) {
      root.update(React.createElement(WorkbenchDiagnostics, props));
      GameReconciler.flushPassiveEffects();
    },
  };
}

test('public bench registrations follow jobs, diagnostic selection, reset, and a fresh root without mutating progress', t => {
  const engineRoot = path.dirname(path.dirname(appRequire.resolve('react-game')));
  assert.equal(fs.existsSync(path.join(engineRoot, 'src')), false);
  assert.equal(fs.lstatSync(engineRoot).isSymbolicLink(), false);
  const h = runtime(t);
  const now = 1_000_000;
  const store = {
    raw: JSON.stringify({ version: SAVE_VERSION, state: {
      ...createInitialState(), money: 500, reputation: 10, materials: 8,
      upgrades: { tools: true, secondWorkbench: true },
    } }),
    reads: 0, writes: 0,
    getItem() { this.reads++; return this.raw; },
    setItem(_key, value) { this.writes++; this.raw = value; },
  };
  const session = new GameSession(() => store);
  assert.equal(session.load().ok, true);
  assert.equal(session.dispatch({ type: 'startProduction', recipeId: 'cargo' }, now).ok, true);
  assert.equal(session.dispatch({ type: 'startProduction', recipeId: 'specialty' }, now).ok, true);
  const [firstJob, secondJob] = session.state.jobs;
  let props = { jobs: [firstJob, secondJob], secondWorkbench: true, now };
  const root = h.mount(props);
  const first = root.diagnostics.snapshot();
  assert.deepEqual(first.objects.map(object => object.id), ['workbench:primary', 'workbench:secondary']);
  const [primary, secondary] = first.objects;
  assert.equal(primary.kind, 'workbench');
  assert.equal(primary.label, 'Workbench 1');
  assert.equal(primary.source.file, 'src/WorkbenchDiagnostics.tsx');
  assert.equal(fs.existsSync(path.join(appRoot, primary.source.file)), true);
  assert.equal(primary.properties.slot, 1);
  assert.equal(primary.properties.unlocked, true);
  assert.equal(primary.properties.jobId, firstJob.id);
  assert.equal(primary.properties.ready, false);
  assert.equal(secondary.properties.jobId, secondJob.id);
  const before = JSON.stringify(session.state);
  const counts = [store.reads, store.writes];
  assert.equal(root.diagnostics.selectObject({ id: primary.id, registrationId: primary.registrationId }).ok, true);
  assert.equal(root.diagnostics.snapshot().selection.properties.jobId, firstJob.id);
  assert.equal(JSON.stringify(session.state), before);
  assert.deepEqual([store.reads, store.writes], counts, 'Diagnostic selection must not access persistence or dispatch actions.');
  primary.properties.jobId = 'changed-copy';
  assert.equal(root.diagnostics.snapshot().objects[0].properties.jobId, firstJob.id);

  props = { ...props, now: firstJob.completesAt };
  h.update(root, props);
  const ready = root.diagnostics.snapshot();
  assert.equal(ready.objects[0].registrationId, primary.registrationId);
  assert.equal(ready.selection.properties.ready, true);
  assert.equal(ready.selection.properties.completesAt, firstJob.completesAt);
  assert.equal(session.state.jobs.length, 2, 'Observation never completes or collects a job.');

  assert.equal(session.dispatch({ type: 'collectProduction', jobId: firstJob.id }, props.now).ok, true);
  props = { ...props, jobs: [undefined, session.state.jobs[0]] };
  h.update(root, props);
  const collected = root.diagnostics.snapshot();
  assert.equal(collected.selection.properties.jobId, null);
  assert.equal(collected.selection.registrationId, primary.registrationId);
  assert.equal(collected.objects[1].registrationId, secondary.registrationId);
  assert.equal(collected.objects[1].properties.jobId, secondJob.id, 'The remaining job stays on its original bench.');

  assert.equal(root.diagnostics.selectObject({ id: secondary.id, registrationId: secondary.registrationId }).ok, true);
  assert.equal(session.reset().ok, true);
  props = { jobs: [undefined, undefined], secondWorkbench: session.state.upgrades.secondWorkbench, now: props.now };
  h.update(root, props);
  const reset = root.diagnostics.snapshot();
  assert.deepEqual(reset.objects.map(object => object.id), ['workbench:primary']);
  assert.equal(reset.selection, null);
  assert.equal(root.diagnostics.selectObject({ id: secondary.id, registrationId: secondary.registrationId }).ok, false);
  const oldApi = root.diagnostics;
  root.unmount();
  assert.equal(global.window.__REACT_GAME_DIAGNOSTICS__, undefined);
  assert.equal(h.frames.size, 0);
  assert.equal(h.canvas.count(), 0);
  const restarted = h.mount(props);
  const current = restarted.diagnostics.snapshot();
  assert.notEqual(current.sessionId, first.sessionId);
  assert.notEqual(current.objects[0].registrationId, primary.registrationId);
  assert.equal(current.selection, null);
  assert.equal(restarted.diagnostics.selectObject({ id: primary.id, registrationId: primary.registrationId }).ok, false);
  assert.equal(oldApi.selectObject({ id: primary.id, registrationId: primary.registrationId }).ok, false);
  assert.deepEqual(Object.keys(restarted.diagnostics).sort(), ['selectObject', 'snapshot']);
});
