const assert = require('node:assert/strict');
const { test } = require('node:test');
const packagePath = require.resolve(process.env.REACT_GAME_PACKAGE || '../dist');
const React = require('node:module').createRequire(packagePath)('react');
const {
  render, Scene, Sprite, Layer, CanvasAdapter, GameReconciler, getCurrentCanvas,
  getComponentAtPosition, useGameLoop, useKeyboard, useMouse, useDiagnosticSnapshot,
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
  assert.deepEqual(Object.keys(root.diagnostics), ['snapshot']);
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
