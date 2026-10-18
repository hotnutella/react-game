const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

const appRoot = path.resolve(__dirname, '..');
const appRequire = createRequire(path.join(appRoot, 'package.json'));
const React = appRequire('react');
const { render, GameReconciler, Layer, Scene, Sprite, Text, useDiagnosticSnapshot } = appRequire('react-game');
const ts = appRequire('typescript');

// Execute the real consumer components against its installed public package.
// Asset imports stand in for webpack's URL strings; image completion stays controlled.
const modules = new Map();
function loadSource(filename) {
  if (modules.has(filename)) return modules.get(filename);
  const exports = {};
  modules.set(filename, exports);
  const compiled = ts.transpileModule(fs.readFileSync(path.join(appRoot, 'src', filename), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  });
  const resolve = request => {
    if (/\.(svg|png)$/.test(request)) return '/assets/' + path.basename(request);
    if (request === './harbor-assets') return loadSource('harbor-assets.ts');
    return appRequire(request);
  };
  new Function('require', 'exports', compiled.outputText)(resolve, exports);
  return exports;
}
const { HarborAssetGate } = loadSource('HarborAssetGate.tsx');
const { HARBOR_IMAGE_REQUESTS, harbor, gull } = loadSource('harbor-assets.ts');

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

function harness(t) {
  const previous = { window: global.window, Image: global.Image,
    requestAnimationFrame: global.requestAnimationFrame, cancelAnimationFrame: global.cancelAnimationFrame };
  const images = [];
  const frames = new Map();
  let frameId = 0;
  let time = 0;
  global.window = new EventTarget();
  global.Image = class {
    constructor() { images.push(this); }
    src = '';
    onload = null;
    onerror = null;
  };
  global.requestAnimationFrame = callback => { frames.set(++frameId, callback); return frameId; };
  global.cancelAnimationFrame = id => frames.delete(id);
  const canvas = new EventTarget();
  canvas.width = 800;
  canvas.height = 600;
  canvas.style = {};
  canvas.setPointerCapture = () => {};
  canvas.releasePointerCapture = () => {};
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: canvas.width, height: canvas.height });
  const texts = [];
  const drawnImages = [];
  const filledRects = [];
  const stack = [];
  const context = {
    canvas, globalAlpha: 1,
    save() { stack.push({ fillStyle: this.fillStyle, font: this.font, globalAlpha: this.globalAlpha }); },
    restore() { Object.assign(this, stack.pop()); },
    clearRect() {}, beginPath() {}, closePath() {}, arcTo() {}, moveTo() {}, rect() {}, clip() {},
    rotate() {}, translate() {}, fill() {}, stroke() {},
    fillRect() { filledRects.push(this.fillStyle); },
    drawImage: image => drawnImages.push(image),
    fillText: (text, x, y) => texts.push({ text, x, y }),
    measureText(text) {
      const fontSize = Number(/([0-9.]+)px/.exec(this.font)?.[1] ?? 16);
      return { width: text.length * fontSize * 0.55 };
    },
  };
  canvas.getContext = () => context;
  const lifecycle = { mounts: 0, unmounts: 0 };
  function Harbor() {
    React.useEffect(() => { lifecycle.mounts++; return () => { lifecycle.unmounts++; }; }, []);
    useDiagnosticSnapshot(() => ({ phase: 'harbor-ready' }), []);
    return React.createElement(Layer, { name: 'gameplay' }, React.createElement(Scene, { width: 800, height: 600 },
      React.createElement(Text, { text: 'Harbor is open', x: 20, y: 20 }),
      React.createElement(Sprite, { texture: harbor, x: 0, y: 0, width: 100, height: 100 }),
      React.createElement(Sprite, { texture: gull, textureFailure: 'hidden', x: 100, y: 0, width: 30, height: 30 })));
  }
  let root;
  const screen = (width = 800, height = 600) => React.createElement(HarborAssetGate,
    { width, height, title: 'Night Port' }, React.createElement(Harbor));
  const step = () => {
    GameReconciler.flushPassiveEffects();
    texts.length = 0;
    drawnImages.length = 0;
    filledRects.length = 0;
    const pending = [...frames.values()];
    frames.clear();
    time += 40;
    pending.forEach(callback => callback(time));
  };
  const flush = async () => {
    GameReconciler.flushPassiveEffects();
    await new Promise(resolve => setImmediate(resolve));
    GameReconciler.flushPassiveEffects();
    await new Promise(resolve => setImmediate(resolve));
    step();
  };
  const api = {
    images, canvas, frames, texts, drawnImages, filledRects, lifecycle, flush,
    snapshot: () => root.diagnostics.snapshot().game,
    text: () => texts.map(item => item.text).join(' '),
    async mount() {
      root = render(screen(), canvas, { autoLayers: false,
        diagnostics: { projectId: 'night-port', buildId: 'asset-test', target: global.window } });
      await flush();
      return root;
    },
    async resize(width, height) { root.update(screen(width, height)); await flush(); },
    async settle(image, succeeds = true) {
      const callback = succeeds ? image.onload : image.onerror;
      assert.equal(typeof callback, 'function');
      callback();
      await flush();
    },
    async settleInitial(failedUrls = []) {
      for (const image of images.slice(0, HARBOR_IMAGE_REQUESTS.length)) {
        await api.settle(image, !failedUrls.includes(image.src));
      }
    },
    async tap(label) {
      const button = texts.find(item => item.text === label);
      assert.ok(button, `Missing rendered button: ${label}`);
      const event = { button: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true,
        clientX: button.x, clientY: button.y };
      canvas.dispatch('pointerdown', event);
      canvas.dispatch('pointerup', event);
      await flush();
    },
    async unmount() { root?.unmount(); root = undefined; await flush(); },
  };
  t.after(async () => { await api.unmount(); Object.assign(global, previous); });
  return api;
}

test('harbor preloads all gameplay artwork; only decorative gulls are optional', () => {
  assert.equal(HARBOR_IMAGE_REQUESTS.length, 18);
  assert.equal(new Set(HARBOR_IMAGE_REQUESTS.map(request => request.url)).size, 18);
  assert.deepEqual(HARBOR_IMAGE_REQUESTS.filter(request => !request.required), [{ url: gull, required: false }]);
  for (const request of HARBOR_IMAGE_REQUESTS) {
    assert.ok(fs.existsSync(path.join(appRoot, 'src/assets', request.url.endsWith('.png') && request.url === harbor
      ? path.basename(request.url) : 'world/' + path.basename(request.url))), request.url);
  }
});

test('loading progress blocks game mount, survives resize, and shares preloaded images with mounted sprites', async t => {
  const h = harness(t);
  await h.mount();
  assert.equal(h.images.length, 18);
  assert.equal(h.lifecycle.mounts, 0);
  assert.match(h.text(), /Opening the harbor/);
  assert.equal(h.snapshot().images.settled, 0);
  await h.settle(h.images[0]);
  assert.equal(h.snapshot().images.loaded, 1);
  assert.equal(h.snapshot().images.progress, 1 / 18);
  assert.match(h.text(), /1 \/ 18 checked/);
  await h.resize(320, 320);
  assert.equal(h.images.length, 18, 'A viewport update must not restart image requests.');
  assert.equal(h.lifecycle.mounts, 0);
  for (const image of h.images.slice(1)) await h.settle(image);
  assert.equal(h.lifecycle.mounts, 1);
  assert.equal(h.snapshot().phase, 'harbor-ready', 'Loading diagnostics release before the gameplay provider mounts.');
  assert.match(h.text(), /Harbor is open/);
  assert.equal(h.images.length, 18, 'The mounted Sprite consumes the retained preload image.');
  assert.ok(h.drawnImages.includes(h.images[0]));
  await h.resize(390, 844);
  assert.equal(h.lifecycle.mounts, 1, 'Resizing the ready harbor retains the game session.');
  await h.unmount();
  assert.equal(h.lifecycle.unmounts, 1);
  assert.equal(h.frames.size, 0);
  assert.equal(h.canvas.count(), 0);
});

test('required failure remains blocked after a failed retry and enters once after successful pointer retry', async t => {
  const h = harness(t);
  await h.mount();
  await h.settleInitial([harbor]);
  assert.equal(h.lifecycle.mounts, 0);
  assert.equal(h.snapshot().images.status, 'error');
  assert.equal(h.snapshot().images.progress, 1, 'Settlement progress does not imply readiness.');
  assert.equal(h.snapshot().images.requiredFailed, 1);
  assert.equal(h.snapshot().images.failures[0].url, harbor);
  assert.match(h.text(), /Harbor artwork unavailable/);
  assert.match(h.text(), /17 loaded · 1 failed/);
  assert.ok(!h.text().includes('Continue'));
  await h.resize(320, 320);
  await h.tap('Retry images');
  assert.equal(h.images.length, 19, 'Only the failed URL retries.');
  assert.equal(h.images[18].src, harbor);
  assert.equal(h.lifecycle.mounts, 0);
  await h.settle(h.images[18], false);
  assert.equal(h.lifecycle.mounts, 0);
  assert.equal(h.snapshot().images.failures[0].attempt, 2);
  assert.match(h.text(), /Harbor artwork unavailable/);
  await h.tap('Retry images');
  await h.settle(h.images[19]);
  assert.equal(h.lifecycle.mounts, 1);
  assert.match(h.text(), /Harbor is open/);
  assert.equal(h.images.length, 20);
});

test('optional failure is explicit and pointer continue enters without another request or missing-image sprite', async t => {
  const h = harness(t);
  await h.mount();
  await h.settleInitial([gull]);
  assert.equal(h.lifecycle.mounts, 0);
  assert.equal(h.snapshot().images.status, 'ready');
  assert.equal(h.snapshot().images.requiredFailed, 0);
  assert.equal(h.snapshot().images.optionalFailed, 1);
  await h.resize(320, 320);
  assert.match(h.text(), /All required artwork is ready/);
  assert.match(h.text(), /Continue without birds/);
  assert.match(h.text(), /17 loaded · 1 failed/);
  await h.tap('Continue');
  assert.equal(h.lifecycle.mounts, 1);
  assert.equal(h.images.length, 18);
  assert.equal(h.drawnImages.length, 1, 'The failed optional gull is omitted while the loaded harbor draws.');
  assert.ok(!h.filledRects.includes('#FF69B4'), 'Optional missing artwork must not show a diagnostic placeholder.');
});

test('optional image retry can restore full artwork before the game is mounted', async t => {
  const h = harness(t);
  await h.mount();
  await h.settleInitial([gull]);
  await h.tap('Retry images');
  assert.equal(h.lifecycle.mounts, 0);
  assert.equal(h.images.length, 19);
  assert.equal(h.images[18].src, gull);
  await h.settle(h.images[18]);
  assert.equal(h.lifecycle.mounts, 1);
  assert.equal(h.drawnImages.length, 2);
});

test('unmount during loading detaches pending images; late completion cannot mount an abandoned harbor', async t => {
  const h = harness(t);
  await h.mount();
  const oldImages = [...h.images];
  const oldCallbacks = oldImages.map(image => image.onload);
  await h.unmount();
  assert.equal(h.frames.size, 0);
  assert.equal(h.canvas.count(), 0);
  for (const image of oldImages) {
    assert.equal(image.onload, null);
    assert.equal(image.onerror, null);
  }
  for (const callback of oldCallbacks) callback();
  await h.flush();
  assert.equal(h.lifecycle.mounts, 0);
  await h.mount();
  assert.equal(h.images.length, 36);
  assert.equal(h.snapshot().images.loaded, 0, 'A new root cannot inherit abandoned completion.');
  for (const image of h.images.slice(18)) await h.settle(image);
  assert.equal(h.lifecycle.mounts, 1);
});
