const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const packagePath = require.resolve(process.env.REACT_GAME_PACKAGE || '../dist');
const { CanvasAdapter } = require(packagePath);
const { CameraController } = require(path.join(path.dirname(packagePath), 'camera'));

const zero = { nativeObjects: 0, layers: 0, scenes: 0, sprites: 0, uiObjects: 0,
  cachedTextures: 0, pendingTextures: 0 };

function harness(t) {
  const context = { clearRect() {} };
  const canvas = { width: 320, height: 200,
    addEventListener() {}, removeEventListener() {}, getContext: () => context };
  const adapter = new CanvasAdapter();
  adapter.initialize(canvas, canvas.width, canvas.height);
  t.after(() => adapter.destroy());
  return adapter;
}

test('native counts follow unique attached objects, including hidden layers and children', t => {
  const adapter = harness(t);
  assert.deepEqual(adapter.getDiagnosticCounts(), zero);
  const hidden = adapter.createLayer({ name: 'hidden', visible: false, alpha: 0 });
  const visible = adapter.createLayer({ name: 'visible' });
  const scene = adapter.createScene({});
  const sprite = adapter.createSprite({ visible: false });
  const label = adapter.createUI('text', { text: 'Attached' });
  adapter.createSprite({});
  adapter.createUI('text', { text: 'Unattached' });
  adapter.addChild(hidden, scene);
  adapter.addChild(visible, scene);
  adapter.addChild(scene, sprite);
  adapter.addChild(scene, label);
  assert.deepEqual(adapter.getDiagnosticCounts(), { ...zero,
    nativeObjects: 5, layers: 2, scenes: 1, sprites: 1, uiObjects: 1 });
  const detached = adapter.getDiagnosticCounts();
  detached.sprites = 1000;
  assert.equal(adapter.getDiagnosticCounts().sprites, 1, 'snapshots do not mutate the adapter');

  adapter.removeChild(scene, sprite);
  adapter.destroySprite(sprite);
  assert.equal(adapter.getDiagnosticCounts().nativeObjects, 4);
  adapter.removeChild(hidden, scene);
  assert.equal(adapter.getDiagnosticCounts().scenes, 1, 'a remaining attachment still owns the scene');
  adapter.removeChild(visible, scene);
  assert.deepEqual(adapter.getDiagnosticCounts(), { ...zero, nativeObjects: 2, layers: 2 },
    'the legacy scene reference is inactive while layers exist');
  adapter.destroyScene(scene);
  adapter.destroyLayer(hidden);
  adapter.destroyLayer(visible);
  assert.deepEqual(adapter.getDiagnosticCounts(), zero);
});

test('legacy scenes are counted only while active and destroying an adapter clears every native count', t => {
  const adapter = harness(t);
  const scene = adapter.createScene({});
  const sprite = adapter.createSprite({});
  adapter.addChild(scene, sprite);
  assert.deepEqual(adapter.getDiagnosticCounts(), { ...zero, nativeObjects: 2, scenes: 1, sprites: 1 });
  adapter.destroySprite(sprite);
  assert.equal(adapter.getDiagnosticCounts().sprites, 0);
  adapter.destroy();
  assert.deepEqual(adapter.getDiagnosticCounts(), zero);
  adapter.addChild(scene, sprite);
  assert.deepEqual(adapter.getDiagnosticCounts(), zero, 'retained native references cannot revive a destroyed adapter');
});

test('texture counts distinguish live requests, successful cache entries, failure and destruction', async t => {
  const adapter = harness(t);
  assert.deepEqual(adapter.getDiagnosticCounts(), zero);
  const previousImage = global.Image;
  const previousWarn = console.warn;
  const images = [];
  global.Image = class {
    constructor() { images.push(this); }
    onload = null;
    onerror = null;
    src = '';
  };
  console.warn = () => {};
  t.after(() => { global.Image = previousImage; console.warn = previousWarn; });

  const loaded = adapter.loadTexture('/loaded.svg');
  const failed = adapter.loadTexture('/missing.svg');
  const rejected = assert.rejects(failed, /missing.svg/);
  assert.deepEqual(adapter.getDiagnosticCounts(), { ...zero, pendingTextures: 2 });
  images[0].onload();
  assert.equal(await loaded, images[0]);
  assert.deepEqual(adapter.getDiagnosticCounts(), { ...zero, cachedTextures: 1, pendingTextures: 1 });
  images[1].onerror();
  await rejected;
  assert.deepEqual(adapter.getDiagnosticCounts(), { ...zero, cachedTextures: 1 });
  assert.equal(await adapter.loadTexture('/loaded.svg'), images[0]);
  assert.equal(images.length, 2, 'cache hits do not count as pending work');

  const cancelled = assert.rejects(adapter.loadTexture('/pending.svg'), /destroyed/);
  assert.equal(adapter.getDiagnosticCounts().pendingTextures, 1);
  adapter.destroy();
  await cancelled;
  assert.deepEqual(adapter.getDiagnosticCounts(), zero);
  assert.equal(images[2].onload, null);
  assert.equal(images[2].onerror, null);
  assert.equal(images[2].src, '');
  await assert.rejects(adapter.loadTexture('/late.svg'), /destroyed/);
  assert.deepEqual(adapter.getDiagnosticCounts(), zero);
});

test('camera counts reflect actual listeners through rebinding, unsubscription and adapter destruction', t => {
  const adapter = harness(t);
  const first = new CameraController();
  const second = new CameraController();
  let notifications = 0;
  const listener = () => notifications++;
  assert.equal(first.getSubscriberCount(), 0);
  const unsubscribe = first.subscribe(listener);
  const duplicate = first.subscribe(listener);
  assert.equal(first.getSubscriberCount(), 1, 'the count reflects the actual listener Set');
  adapter.setCameraController(first);
  assert.equal(first.getSubscriberCount(), 2);
  adapter.setCameraController(first);
  assert.equal(first.getSubscriberCount(), 2, 'reusing a controller replaces its adapter subscription');
  first.moveCamera(1, 1);
  assert.equal(notifications, 1);
  adapter.setCameraController(second);
  assert.equal(first.getSubscriberCount(), 1);
  assert.equal(second.getSubscriberCount(), 1);
  unsubscribe();
  duplicate();
  assert.equal(first.getSubscriberCount(), 0);
  adapter.setCameraController(null);
  assert.equal(second.getSubscriberCount(), 0);
  adapter.setCameraController(second);
  adapter.destroy();
  assert.equal(second.getSubscriberCount(), 0);
});
