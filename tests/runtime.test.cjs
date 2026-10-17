const assert = require('node:assert/strict');
const { test } = require('node:test');
const packagePath = require.resolve(process.env.REACT_GAME_PACKAGE || '../dist');
const React = require('node:module').createRequire(packagePath)('react');
const {
  render, Scene, Sprite, Layer, CanvasAdapter, GameReconciler, getCurrentCanvas,
  getComponentAtPosition, useGameLoop, useKeyboard, useMouse, useDiagnosticSnapshot, useDiagnosticObject,
} = require(packagePath);

class FakeTarget {
  listeners = new Map();
  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(listener);
  }
  removeEventListener(type, listener) { this.listeners.get(type)?.delete(listener); }
  listenerCount() { return [...this.listeners.values()].reduce((n, set) => n + set.size, 0); }
}

function harness(t) {
  const old = { window: global.window, requestAnimationFrame: global.requestAnimationFrame, cancelAnimationFrame: global.cancelAnimationFrame };
  const pending = new Map();
  let id = 0;
  global.window = new FakeTarget();
  global.requestAnimationFrame = callback => { const next = id++; pending.set(next, callback); return next; };
  global.cancelAnimationFrame = frame => pending.delete(frame);
  const roots = [];
  const createCanvas = () => {
    const canvas = new FakeTarget();
    canvas.width = 320;
    canvas.height = 200;
    canvas.operations = [];
    const context = {
      clearRect: (...args) => canvas.operations.push(['clear', ...args]),
      fillRect: (...args) => canvas.operations.push(['fill', context.fillStyle, ...args]),
      save() {}, restore() {}, rotate() {}, drawImage() {},
      translate: (...args) => canvas.operations.push(['translate', ...args]),
    };
    canvas.getContext = () => context;
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 320, height: 200 });
    return canvas;
  };
  t.after(() => {
    for (const root of roots) {
      if (root.unmount) root.unmount();
      else GameReconciler.updateContainer(null, root, null, () => {});
    }
    GameReconciler.flushPassiveEffects();
    global.window.__reactGameCleanup?.();
    Object.assign(global, old);
  });
  return {
    createCanvas, pending,
    mount(element, canvas = createCanvas(), options) {
      const root = render(element, canvas, options);
      roots.push(root);
      GameReconciler.flushPassiveEffects();
      return { root, canvas };
    },
    step(time) {
      const batch = [...pending];
      pending.clear();
      for (const [, callback] of batch) callback(time);
      GameReconciler.flushPassiveEffects();
    },
  };
}

const scene = x => React.createElement(Scene, { backgroundColor: '#112233' },
  React.createElement(Sprite, { x, y: 10, width: 20, height: 20 }));
const objectReference = object => ({ id: object.id, registrationId: object.registrationId });

test('opt-in root diagnostics serialize committed game state, report loop failures and disappear on unmount', t => {
  const h = harness(t);
  const ordinary = h.mount(scene(0)).root;
  assert.equal(ordinary.diagnostics, undefined);
  assert.equal(global.window.__REACT_GAME_DIAGNOSTICS__, undefined);
  ordinary.unmount();
  function Probe({ score, fail = false }) {
    // Direct reads must use the latest provider even without a DOM publication.
    useDiagnosticSnapshot(() => ({ score }), []);
    useGameLoop(() => { if (fail) throw new Error('Intentional update failure'); });
    return scene(score);
  }
  const options = { diagnostics: { projectId: 'runtime-test', buildId: 'build-a', target: global.window } };
  const { root } = h.mount(React.createElement(Probe, { score: 1 }), undefined, options);
  assert.equal(root.diagnostics, global.window.__REACT_GAME_DIAGNOSTICS__);
  assert.deepEqual(Object.keys(root.diagnostics).sort(), ['selectObject', 'snapshot']);
  const first = root.diagnostics.snapshot();
  assert.equal(first.projectId, 'runtime-test');
  assert.equal(first.runtime.status, 'running');
  assert.equal(first.build.displayedBuildId, 'build-a');
  assert.deepEqual(first.game, { score: 1 });
  first.game.score = 999;
  assert.equal(root.diagnostics.snapshot().game.score, 1);
  root.update(React.createElement(Probe, { score: 2, fail: true }));
  GameReconciler.flushPassiveEffects();
  assert.equal(root.diagnostics.snapshot().game.score, 2);
  const oldError = console.error;
  try { console.error = () => {}; h.step(40); } finally { console.error = oldError; }
  assert.ok(root.diagnostics.snapshot().runtime.errors.some(error => error.source === 'update' && error.message.includes('Intentional update failure')));
  root.unmount();
  assert.equal(global.window.__REACT_GAME_DIAGNOSTICS__, undefined);
  assert.equal(h.pending.size, 0);
  const restarted = h.mount(React.createElement(Probe, { score: 0 }), undefined, options).root;
  assert.notEqual(restarted.diagnostics.snapshot().sessionId, first.sessionId);
  assert.deepEqual(restarted.diagnostics.snapshot().game, { score: 0 });
});

test('diagnostics and root ownership are released even if adapter teardown throws', t => {
  const h = harness(t);
  const { root } = h.mount(scene(0), undefined, { diagnostics: { projectId: 'cleanup', buildId: 'build-a', target: global.window } });
  const original = CanvasAdapter.prototype.destroy;
  try {
    CanvasAdapter.prototype.destroy = function () { original.call(this); throw new Error('Teardown failed'); };
    assert.throws(() => root.unmount(), /Teardown failed/);
  } finally { CanvasAdapter.prototype.destroy = original; }
  assert.equal(global.window.__REACT_GAME_DIAGNOSTICS__, undefined);
  assert.equal(h.pending.size, 0);
  h.mount(scene(1)).root.unmount();
});

test('registered diagnostic objects retain selected context through rerenders and reject stale tokens after removal or restart', t => {
  const h = harness(t);
  function ObjectProbe({ count }) {
    useDiagnosticObject({ id: 'workshop:bench', kind: 'workbench', label: 'Workshop bench', properties: { count }, source: { file: 'src/Workshop.tsx', line: 12 } });
    return scene(count);
  }
  const options = { diagnostics: { projectId: 'registry-test', buildId: 'build-a', target: global.window } };
  const root = h.mount(React.createElement(ObjectProbe, { count: 1 }), undefined, options).root;
  const first = root.diagnostics.snapshot().objects[0];
  assert.equal(first.id, 'workshop:bench');
  assert.equal(first.kind, 'workbench');
  assert.deepEqual(first.source, { file: 'src/Workshop.tsx', line: 12 });
  assert.equal(root.diagnostics.selectObject(objectReference(first)).ok, true);
  const selected = root.diagnostics.snapshot().selection;
  assert.equal(selected.properties.count, 1);
  selected.properties.count = 999;
  root.update(React.createElement(ObjectProbe, { count: 2 }));
  GameReconciler.flushPassiveEffects();
  const updated = root.diagnostics.snapshot();
  assert.equal(updated.objects.length, 1);
  assert.equal(updated.objects[0].registrationId, first.registrationId);
  assert.equal(updated.selection.registrationId, first.registrationId);
  assert.equal(updated.selection.properties.count, 2);
  root.update(scene(0));
  GameReconciler.flushPassiveEffects();
  assert.deepEqual(root.diagnostics.snapshot().objects, []);
  assert.equal(root.diagnostics.snapshot().selection, null);
  assert.equal(root.diagnostics.selectObject(objectReference(first)).ok, false);
  root.update(React.createElement(ObjectProbe, { count: 3 }));
  GameReconciler.flushPassiveEffects();
  const replacement = root.diagnostics.snapshot().objects[0];
  assert.notEqual(replacement.registrationId, first.registrationId);
  assert.equal(root.diagnostics.selectObject(objectReference(first)).reason, 'stale-registration');
  assert.equal(root.diagnostics.selectObject(objectReference(replacement)).ok, true);
  assert.equal(root.diagnostics.selectObject(null).ok, true);
  assert.equal(root.diagnostics.snapshot().selection, null);
  const oldApi = root.diagnostics;
  root.unmount();
  assert.deepEqual(oldApi.snapshot().objects, []);
  assert.equal(oldApi.snapshot().selection, null);
  assert.equal(oldApi.selectObject(objectReference(replacement)).ok, false);
  const restarted = h.mount(React.createElement(ObjectProbe, { count: 4 }), undefined, options).root;
  assert.notEqual(restarted.diagnostics.snapshot().objects[0].registrationId, replacement.registrationId);
  assert.equal(restarted.diagnostics.selectObject(objectReference(replacement)).reason, 'stale-registration');
});

test('diagnostic hooks preserve the real owner after duplicate cleanup and report rejected updates without stopping gameplay', t => {
  const h = harness(t);
  function ObjectProbe({ owner, invalid = false }) {
    useDiagnosticObject({ id: 'shared:object', kind: 'probe', label: 'Shared object', properties: invalid ? { invalid: () => {} } : { owner } });
    return null;
  }
  const element = (duplicate, invalid = false) => React.createElement(Scene, null,
    React.createElement(ObjectProbe, { key: 'owner', owner: 'first', invalid }),
    duplicate ? React.createElement(ObjectProbe, { key: 'duplicate', owner: 'second' }) : null);
  const root = h.mount(element(true), undefined, { diagnostics: { projectId: 'duplicates', buildId: 'build-a', target: global.window } }).root;
  const first = root.diagnostics.snapshot().objects[0];
  assert.equal(root.diagnostics.snapshot().objects.length, 1);
  assert.equal(first.properties.owner, 'first');
  assert.ok(root.diagnostics.snapshot().runtime.errors.some(error => error.source === 'objects'));
  root.diagnostics.selectObject(objectReference(first));
  root.update(element(false));
  GameReconciler.flushPassiveEffects();
  assert.equal(root.diagnostics.snapshot().objects[0].registrationId, first.registrationId, 'failed duplicate cleanup must not remove the owner');
  root.update(element(false, true));
  GameReconciler.flushPassiveEffects();
  const invalid = root.diagnostics.snapshot();
  assert.equal(invalid.runtime.status, 'running');
  assert.equal(invalid.selection.registrationId, first.registrationId);
  assert.deepEqual(invalid.selection.properties, { owner: 'first' }, 'rejected metadata must preserve the last valid context');
  assert.ok(invalid.runtime.errors.some(error => error.source === 'objects' && /invalid|JSON|serializ|function/i.test(error.message)));
  root.update(element(false));
  GameReconciler.flushPassiveEffects();
  assert.equal(root.diagnostics.snapshot().objects[0].registrationId, first.registrationId);
});

test('object diagnostics are inert by default and invalid descriptors do not throw during a render', t => {
  const h = harness(t);
  let inspected = 0;
  const descriptor = new Proxy({}, { get() { inspected++; throw new Error('Malformed object descriptor'); } });
  function Probe() { useDiagnosticObject(descriptor); return scene(1); }
  const ordinary = h.mount(React.createElement(Probe)).root;
  assert.equal(inspected, 0, 'disabled diagnostics must not inspect object metadata');
  assert.equal(ordinary.diagnostics, undefined);
  ordinary.unmount();
  const diagnosed = h.mount(React.createElement(Probe), undefined, { diagnostics: { projectId: 'invalid-object', buildId: 'build-a', target: global.window } }).root;
  assert.equal(diagnosed.diagnostics.snapshot().runtime.status, 'running');
  assert.deepEqual(diagnosed.diagnostics.snapshot().objects, []);
  assert.ok(diagnosed.diagnostics.snapshot().runtime.errors.some(error => error.source === 'objects'));
});

test('object diagnostic metadata getters are rejected without evaluation during render or update', t => {
  const h = harness(t);
  let invoked = 0;
  function Probe({ descriptor }) { useDiagnosticObject(descriptor); return scene(0); }
  const descriptor = { id: 'safe:object', kind: 'probe', label: 'Safe object', properties: { count: 1 } };
  const root = h.mount(React.createElement(Probe, { descriptor }), undefined,
    { diagnostics: { projectId: 'getter-test', buildId: 'build-a', target: global.window } }).root;
  const original = root.diagnostics.snapshot().objects[0];
  const badProperties = Object.defineProperty({ ...descriptor }, 'properties', { enumerable: true, get() { invoked++; return { count: 999 }; } });
  root.update(React.createElement(Probe, { descriptor: badProperties }));
  GameReconciler.flushPassiveEffects();
  assert.equal(invoked, 0);
  const current = root.diagnostics.snapshot().objects[0];
  assert.equal(current.registrationId, original.registrationId);
  assert.deepEqual(current.properties, { count: 1 });
  const badId = Object.defineProperty({ ...descriptor }, 'id', { enumerable: true, get() { invoked++; return 'safe:object'; } });
  root.update(React.createElement(Probe, { descriptor: badId }));
  GameReconciler.flushPassiveEffects();
  assert.equal(invoked, 0);
  assert.equal(root.diagnostics.snapshot().objects[0].registrationId, original.registrationId);
  assert.deepEqual(root.diagnostics.snapshot().objects[0].properties, { count: 1 });
  for (const id of [null, 12, '', 'bad id']) {
    root.update(React.createElement(Probe, { descriptor: { ...descriptor, id, properties: { count: 999 } } }));
    GameReconciler.flushPassiveEffects();
    assert.equal(root.diagnostics.snapshot().objects[0].registrationId, original.registrationId);
    assert.deepEqual(root.diagnostics.snapshot().objects[0].properties, { count: 1 });
  }
  assert.equal(root.diagnostics.snapshot().runtime.status, 'running');
  assert.ok(root.diagnostics.snapshot().runtime.errors.some(error => error.source === 'objects' && /getter/i.test(error.message)));
});

test('render updates its tree and unmount releases effects, input listeners and RAF; restart is isolated', t => {
  const h = harness(t);
  const frames = [];
  let mounts = 0;
  let cleanups = 0;
  function Probe({ x }) {
    useKeyboard();
    useMouse();
    useGameLoop(delta => frames.push({ x, delta }));
    React.useEffect(() => { mounts++; return () => { cleanups++; }; }, []);
    return scene(x);
  }
  const { root, canvas } = h.mount(React.createElement(Probe, { x: 10 }));
  assert.equal(typeof root.update, 'function', 'render returns a root with update()');
  assert.equal(typeof root.unmount, 'function', 'render returns a root with unmount()');
  assert.equal(mounts, 1);
  assert.ok(canvas.listenerCount() > 0);
  assert.ok(global.window.listenerCount() > 0);
  h.step(40);
  assert.equal(frames.length, 1);
  assert.equal(frames[0].delta, 0);
  assert.equal(getComponentAtPosition(12, 12)?.props.x, 10);

  root.update(React.createElement(Probe, { x: 80 }));
  GameReconciler.flushPassiveEffects();
  h.step(80);
  assert.equal(mounts, 1, 'update preserves the mounted component');
  assert.deepEqual(frames[1], { x: 80, delta: 0.04 });
  assert.equal(getComponentAtPosition(12, 12), null);
  assert.equal(getComponentAtPosition(82, 12)?.props.x, 80);

  root.unmount();
  root.unmount();
  assert.equal(cleanups, 1);
  assert.equal(h.pending.size, 0);
  assert.equal(canvas.listenerCount(), 0);
  assert.equal(global.window.listenerCount(), 0);
  assert.equal(getCurrentCanvas(), null);
  assert.equal(getComponentAtPosition(82, 12), null);
  assert.throws(() => root.update(scene(0)), /unmounted/i);
  h.step(120);
  assert.equal(frames.length, 2);

  const restarted = h.mount(React.createElement(Probe, { x: 140 }), canvas);
  h.step(160);
  assert.equal(frames.length, 3, 'the old callback does not survive restart');
  assert.deepEqual(frames[2], { x: 140, delta: 0 });
  restarted.root.unmount();
  assert.equal(cleanups, 2);
});

test('a second active render is rejected without changing input canvas or frame ownership', t => {
  const h = harness(t);
  const { root, canvas } = h.mount(scene(10));
  const otherCanvas = h.createCanvas();
  assert.throws(() => h.mount(scene(80), otherCanvas), /active|unmount/i);
  assert.equal(getCurrentCanvas(), canvas);
  assert.equal(h.pending.size, 1);
  root.unmount();
  assert.equal(h.pending.size, 0, 'cancelAnimationFrame handles ID zero');
  const next = h.mount(scene(80), otherCanvas);
  assert.equal(getCurrentCanvas(), otherCanvas);
  next.root.unmount();
});

test('removing a layer destroys its native scene and sprites', t => {
  const h = harness(t);
  const { root, canvas } = h.mount(React.createElement(Layer, { name: 'gameplay' }, scene(10)));
  h.step(40);
  assert.ok(canvas.operations.some(op => op[0] === 'fill'));
  root.update(React.createElement(React.Fragment));
  GameReconciler.flushPassiveEffects();
  canvas.operations.length = 0;
  h.step(80);
  assert.equal(canvas.operations.filter(op => op[0] === 'fill').length, 0,
    'deleted native objects must not leave a ghost frame');
  assert.equal(getComponentAtPosition(12, 12), null);
});

test('unmount from a frame callback never schedules another frame', t => {
  const h = harness(t);
  let root;
  function Stopper() {
    useGameLoop(() => root.unmount());
    return scene(10);
  }
  ({ root } = h.mount(React.createElement(Stopper)));
  assert.ok(h.pending.has(0), 'RAF IDs may be zero');
  h.step(40);
  assert.equal(h.pending.size, 0);
  assert.equal(getCurrentCanvas(), null);
});

test('updates add and remove sprites without stale rendering or hit-test results', t => {
  const h = harness(t);
  const sprites = count => React.createElement(Scene, null,
    Array.from({ length: count }, (_, index) => React.createElement(Sprite, {
      key: index, x: index * 40, y: 10, width: 20, height: 20,
    })));
  const { root, canvas } = h.mount(sprites(1));
  root.update(sprites(2));
  h.step(40);
  assert.equal(getComponentAtPosition(42, 12)?.props.x, 40);
  assert.equal(canvas.operations.filter(op => op[0] === 'fill').length, 2);

  root.update(sprites(1));
  canvas.operations.length = 0;
  h.step(80);
  assert.equal(getComponentAtPosition(42, 12), null);
  assert.equal(canvas.operations.filter(op => op[0] === 'fill').length, 1);
});

test('failed canvas initialization does not reserve the runtime', t => {
  const h = harness(t);
  const invalid = h.createCanvas();
  invalid.getContext = () => null;
  assert.throws(() => h.mount(scene(10), invalid), /2D canvas context/);
  assert.equal(getCurrentCanvas(), null);
  assert.equal(h.pending.size, 0);
  const { root, canvas } = h.mount(scene(10));
  assert.equal(getCurrentCanvas(), canvas);
  root.unmount();
});

test('a thrown React mount releases the runtime and permits a fresh render', t => {
  const h = harness(t);
  const oldError = console.error;
  console.error = () => {};
  t.after(() => { console.error = oldError; });
  function Broken() { throw new Error('broken mount'); }
  assert.throws(() => h.mount(React.createElement(Broken)), /broken mount/);
  assert.equal(h.pending.size, 0);
  assert.equal(getCurrentCanvas(), null);
  assert.equal(global.window.__reactGameRender, undefined);
  const { root, canvas } = h.mount(scene(10));
  h.step(40);
  assert.ok(canvas.operations.some(op => op[0] === 'fill'));
  root.unmount();
});

test('destroy detaches and rejects pending texture loads without retaining native content', async t => {
  const h = harness(t);
  const previousImage = global.Image;
  const images = [];
  global.Image = class {
    constructor() { images.push(this); }
  };
  t.after(() => { global.Image = previousImage; });
  const adapter = new CanvasAdapter();
  const canvas = h.createCanvas();
  adapter.initialize(canvas, canvas.width, canvas.height);
  const load = adapter.loadTexture('/slow-texture.png');
  const rejection = assert.rejects(load, /destroyed/);
  assert.equal(images.length, 1);
  adapter.destroy();
  assert.equal(images[0].onload, null);
  assert.equal(images[0].onerror, null);
  assert.equal(images[0].src, '');
  await rejection;
  await assert.rejects(adapter.loadTexture('/slow-texture.png'), /destroyed/);
});

test('a thrown React update releases mounted effects, input and RAF before a restart', t => {
  const h = harness(t);
  const oldError = console.error;
  console.error = () => {};
  t.after(() => { console.error = oldError; });
  let cleanups = 0;
  let frames = 0;
  function Probe({ broken = false }) {
    useKeyboard();
    useMouse();
    useGameLoop(() => { frames++; });
    React.useEffect(() => () => { cleanups++; }, []);
    if (broken) throw new Error('broken update');
    return scene(10);
  }
  const { root, canvas } = h.mount(React.createElement(Probe));
  h.step(40);
  assert.equal(frames, 1);
  assert.throws(() => root.update(React.createElement(Probe, { broken: true })), /broken update/);
  assert.equal(h.pending.size, 0);
  assert.equal(getCurrentCanvas(), null);
  assert.equal(getComponentAtPosition(12, 12), null);
  assert.equal(global.window.__reactGameRender, undefined);
  assert.equal(cleanups, 1);
  assert.equal(canvas.listenerCount(), 0);
  assert.equal(global.window.listenerCount(), 0);
  assert.throws(() => root.update(scene(10)), /unmounted/i);
  const next = h.mount(scene(80), canvas);
  h.step(80);
  assert.equal(frames, 1, 'callbacks from the failed tree are gone');
  assert.equal(getComponentAtPosition(82, 12)?.props.x, 80);
  next.root.unmount();
});
