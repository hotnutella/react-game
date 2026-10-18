const assert = require('node:assert/strict');
const { test } = require('node:test');
const packagePath = require.resolve(process.env.REACT_GAME_PACKAGE || '../dist');
const React = require('node:module').createRequire(packagePath)('react');
const { render, Scene, Sprite, useImagePreload, GameReconciler } = require(packagePath);

const settle = () => new Promise(resolve => setImmediate(resolve));
const emptyCounts = { ready: 0, pending: 0, failed: 0, total: 0, owners: 0 };

function harness(t) {
  const keys = ['window', 'Image', 'requestAnimationFrame', 'cancelAnimationFrame'];
  const previous = Object.fromEntries(keys.map(key => [key, Object.getOwnPropertyDescriptor(global, key)]));
  const images = [], roots = [], operations = [], frames = new Map();
  const originalWarn = console.warn;
  let frameId = 0;
  global.window = { addEventListener() {}, removeEventListener() {} };
  global.Image = class {
    constructor() { images.push(this); }
    onload = null;
    onerror = null;
    src = '';
  };
  console.warn = () => {};
  global.requestAnimationFrame = callback => { frames.set(++frameId, callback); return frameId; };
  global.cancelAnimationFrame = id => frames.delete(id);
  const context = {
    save() {}, restore() {}, translate() {}, rotate() {}, clearRect() {},
    fillRect: (...args) => operations.push({ type: 'fill', color: context.fillStyle, args }),
    drawImage: (image, ...args) => operations.push({ type: 'image', image, args }),
  };
  const canvas = { width: 320, height: 200, addEventListener() {}, removeEventListener() {},
    getContext: () => context,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 320, height: 200 }) };
  t.after(async () => {
    for (const root of roots) root.unmount();
    GameReconciler.flushPassiveEffects();
    await settle();
    console.warn = originalWarn;
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(global, key, descriptor);
      else delete global[key];
    }
  });
  return {
    images, frames,
    mount(element) {
      const root = render(element, canvas);
      roots.push(root);
      GameReconciler.flushPassiveEffects();
      return root;
    },
    update(root, element) { root.update(element); GameReconciler.flushPassiveEffects(); },
    async complete(image, succeeds = true) {
      const callback = succeeds ? image.onload : image.onerror;
      assert.equal(typeof callback, 'function');
      callback();
      await settle();
      GameReconciler.flushPassiveEffects();
    },
    draw(time = 100) {
      operations.length = 0;
      const pending = [...frames.values()];
      frames.clear();
      for (const callback of pending) callback(time);
      GameReconciler.flushPassiveEffects();
      return [...operations];
    },
  };
}

function Probe({ requests, observe }) {
  const state = useImagePreload(requests);
  observe(state);
  return null;
}
const sprite = (texture, key, extra = {}) => React.createElement(Sprite,
  { key, texture, x: 10, y: 10, width: 20, height: 20, ...extra });
const scene = (...children) => React.createElement(Scene, null, ...children);
const probe = (requests, observe, key = 'preload') => React.createElement(Probe, { key, requests, observe });

test('public preload and sprites share one pending image and retain it until the last owner leaves', async t => {
  const h = harness(t);
  let state;
  const observe = next => { state = next; };
  const root = h.mount(scene(probe([{ url: '/shared.svg' }], observe),
    sprite('/shared.svg', 'first'), sprite('/shared.svg', 'second')));
  assert.equal(h.images.length, 1, 'preload and both sprites must share the in-flight request');
  assert.deepEqual(root.resources.getCounts(), { ...emptyCounts, total: 1, pending: 1, owners: 3 });
  assert.equal(state.status, 'loading');
  assert.equal(state.progress, 0);
  assert.equal(h.draw().some(operation => operation.color === '#FF69B4'), false);
  await h.complete(h.images[0]);
  assert.equal(state.status, 'ready');
  assert.equal(state.loaded, 1);
  assert.equal(state.progress, 1);
  assert.equal(h.draw(200).filter(operation => operation.image === h.images[0]).length, 2);
  h.update(root, scene(sprite('/shared.svg', 'first'), sprite('/shared.svg', 'second')));
  assert.equal(root.resources.getCounts().owners, 2);
  h.update(root, scene());
  assert.deepEqual(root.resources.getCounts(), emptyCounts);
  h.update(root, scene(sprite('/shared.svg', 'replacement')));
  assert.equal(h.images.length, 2, 'released resources must not remain in an unbounded permanent cache');
});

test('required image failure remains an error at full progress and failed retries remain recoverable', async t => {
  const h = harness(t);
  let state;
  h.mount(scene(probe([{ url: '/required.svg' }, { url: '/optional.svg', required: false }], next => { state = next; })));
  await h.complete(h.images[0], false);
  assert.equal(state.status, 'loading');
  assert.equal(state.requiredFailed, 1);
  assert.equal(state.progress, 0.5);
  await h.complete(h.images[1], false);
  assert.equal(state.status, 'error');
  assert.equal(state.progress, 1);
  assert.equal(state.loaded, 0);
  assert.equal(state.failed, 2);
  state.retry();
  assert.equal(h.images.length, 4);
  assert.equal(state.status, 'loading');
  assert.equal(state.progress, 0);
  await h.complete(h.images[2], false);
  await h.complete(h.images[3], false);
  assert.equal(state.status, 'error', 'a failed retry must not be mistaken for readiness');
  state.retry();
  await h.complete(h.images[4]);
  await h.complete(h.images[5], false);
  assert.equal(state.status, 'ready', 'an optional failure must not block the loaded required image');
  assert.equal(state.loaded, 1);
  assert.equal(state.requiredFailed, 0);
  assert.equal(state.optionalFailed, 1);
  state.retry();
  assert.equal(h.images.length, 7, 'retry starts only failed resources');
  assert.equal(h.images[6].src, '/optional.svg');
  await h.complete(h.images[6]);
  assert.equal(state.status, 'ready');
  assert.equal(state.failed, 0);
  assert.equal(state.loaded, 2);
});

test('rapid preload changes release abandoned work and never expose a prior request snapshot', async t => {
  const h = harness(t);
  let state;
  const seen = [];
  const observe = next => { state = next; seen.push(next); };
  const root = h.mount(scene(probe([{ url: '/old.svg' }], observe)));
  const lateSuccess = h.images[0].onload;
  const lateFailure = h.images[0].onerror;
  h.update(root, scene(probe([{ url: '/old.svg' }], observe)));
  assert.equal(h.images.length, 1, 'equivalent inline arrays must preserve the request');
  seen.length = 0;
  h.update(root, scene(probe([{ url: '/current.svg' }], observe)));
  assert.equal(h.images[0].src, '');
  assert.equal(h.images[0].onload, null);
  assert.ok(seen.every(snapshot => snapshot.resources.every(resource => resource.url === '/current.svg')));
  assert.equal(state.status, 'loading');
  lateSuccess();
  lateFailure();
  await settle();
  assert.equal(state.status, 'loading');
  await h.complete(h.images[1]);
  assert.equal(state.status, 'ready');
  assert.equal(state.resources[0].image, h.images[1]);
  assert.deepEqual(root.resources.getCounts(), { ...emptyCounts, total: 1, ready: 1, owners: 1 });
});

test('unmount disposes externally retained resource handles and restart ignores old callbacks and retry closures', async t => {
  const h = harness(t);
  let state;
  let updates = 0;
  const element = () => scene(probe([{ url: '/same.svg' }], next => { state = next; updates++; }));
  const root = h.mount(element());
  const oldManager = root.resources;
  const externalOwner = oldManager.acquireImage('/same.svg');
  const retryOld = state.retry;
  const lateLoad = h.images[0].onload;
  const lateError = h.images[0].onerror;
  root.unmount();
  GameReconciler.flushPassiveEffects();
  assert.equal(h.frames.size, 0);
  assert.equal(externalOwner.getSnapshot().status, 'released');
  assert.deepEqual(oldManager.getCounts(), emptyCounts);
  assert.equal(h.images[0].src, '');
  const stoppedUpdates = updates;
  retryOld();
  lateLoad();
  lateError();
  await settle();
  assert.equal(updates, stoppedUpdates);
  assert.throws(() => oldManager.acquireImage('/same.svg'), /disposed/);
  const replacement = h.mount(element());
  assert.notEqual(replacement.resources, oldManager);
  assert.equal(h.images.length, 2);
  retryOld();
  lateLoad();
  assert.equal(state.status, 'loading');
  await h.complete(h.images[1]);
  assert.equal(state.status, 'ready');
});

test('two preload consumers share retries while preserving independent required policies', async t => {
  const h = harness(t);
  let required, optional;
  const root = h.mount(scene(
    probe([{ url: '/shared.svg' }], next => { required = next; }, 'required'),
    probe([{ url: '/shared.svg', required: false }], next => { optional = next; }, 'optional')));
  assert.equal(h.images.length, 1);
  await h.complete(h.images[0], false);
  assert.equal(required.status, 'error');
  assert.equal(optional.status, 'ready');
  assert.equal(optional.optionalFailed, 1);
  optional.retry();
  required.retry();
  assert.equal(h.images.length, 2, 'concurrent retry requests must share the attempt');
  assert.equal(required.status, 'loading');
  assert.equal(optional.status, 'loading');
  await h.complete(h.images[1]);
  assert.equal(required.status, 'ready');
  assert.equal(optional.status, 'ready');
  assert.equal(root.resources.getCounts().owners, 2);
});

test('sprite failure policy can hide optional decoration and shared retries update every live sprite', async t => {
  const h = harness(t);
  let state;
  const root = h.mount(scene(probe([{ url: '/decoration.svg', required: false }], next => { state = next; }),
    sprite('/decoration.svg', 'hidden', { textureFailure: 'hidden' }),
    sprite('/decoration.svg', 'placeholder')));
  await h.complete(h.images[0], false);
  assert.equal(state.status, 'ready');
  assert.equal(h.draw().filter(operation => operation.color === '#FF69B4').length, 1);
  state.retry();
  assert.equal(h.draw(200).filter(operation => operation.color === '#FF69B4').length, 0);
  await h.complete(h.images[1]);
  assert.equal(h.draw(300).filter(operation => operation.type === 'image').length, 2);
  root.unmount();
  assert.deepEqual(root.resources.getCounts(), emptyCounts);
});

test('empty preload groups are immediately ready and release without image requests', t => {
  const h = harness(t);
  let state;
  const root = h.mount(scene(probe([], next => { state = next; })));
  assert.equal(state.status, 'ready');
  assert.equal(state.progress, 1);
  assert.equal(state.total, 0);
  assert.deepEqual(state.resources, []);
  state.retry();
  assert.equal(h.images.length, 0);
  assert.deepEqual(root.resources.getCounts(), emptyCounts);
});

test('a sprite abandoned by a recovered render error never acquires an image owner', t => {
  const h = harness(t);
  class Boundary extends React.Component {
    state = { failed: false };
    static getDerivedStateFromError() { return { failed: true }; }
    render() { return this.state.failed ? null : this.props.children; }
  }
  function Failure() { throw new Error('Expected sibling render failure'); }
  const originalError = console.error;
  let root;
  try {
    console.error = () => {};
    root = h.mount(scene(React.createElement(Boundary, null,
      sprite('/abandoned.svg', 'abandoned'), React.createElement(Failure))));
  } finally { console.error = originalError; }
  assert.equal(h.images.length, 0, 'speculative host creation must not start an image load');
  assert.deepEqual(root.resources.getCounts(), emptyCounts);
  h.update(root, scene(sprite('/abandoned.svg', 'committed')));
  assert.equal(h.images.length, 1);
  assert.deepEqual(root.resources.getCounts(), { ...emptyCounts, total: 1, pending: 1, owners: 1 });
  h.update(root, scene());
  assert.deepEqual(root.resources.getCounts(), emptyCounts);
  assert.equal(h.images[0].src, '');
});
