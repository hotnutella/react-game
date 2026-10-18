const assert = require('node:assert/strict');
const { test } = require('node:test');
const packagePath = require.resolve(process.env.REACT_GAME_PACKAGE || '../dist');
const { CanvasAdapter } = require(packagePath);

const settle = () => new Promise(resolve => setImmediate(resolve));

function harness(t) {
  const previousImage = global.Image;
  const previousWarn = console.warn;
  const images = [];
  const warnings = [];
  global.Image = class {
    constructor() { images.push(this); }
    onload = null;
    onerror = null;
    src = '';
  };
  console.warn = (...args) => warnings.push(args);
  const operations = [];
  const context = {
    globalAlpha: 1,
    save() {}, restore() {}, translate() {}, rotate() {}, clearRect() {},
    fillRect: (...args) => operations.push({ type: 'placeholder', color: context.fillStyle, args }),
    drawImage: (image, ...args) => operations.push({ type: 'image', image, args }),
  };
  const canvas = {
    width: 320, height: 200,
    addEventListener() {}, removeEventListener() {},
    getContext: () => context,
  };
  const adapter = new CanvasAdapter();
  adapter.initialize(canvas, canvas.width, canvas.height);
  const layer = adapter.createLayer({ name: 'ui' });
  t.after(async () => {
    adapter.destroy();
    await settle();
    global.Image = previousImage;
    console.warn = previousWarn;
  });
  return {
    adapter, images, warnings,
    add(texture) {
      const sprite = adapter.createSprite({ x: 10, y: 20, width: 40, height: 50, texture });
      adapter.addChild(layer, sprite);
      return sprite;
    },
    draw() {
      operations.length = 0;
      adapter.render();
      return [...operations];
    },
    async resolve(image) { assert.equal(typeof image.onload, 'function'); image.onload(); await settle(); },
    async reject(image) { assert.equal(typeof image.onerror, 'function'); image.onerror(); await settle(); },
  };
}

test('a requested sprite texture stays transparent until it loads, then renders at its requested size', async t => {
  const h = harness(t);
  h.add('/cargo.svg');
  assert.equal(h.images.length, 1);
  assert.equal(h.images[0].src, '/cargo.svg');
  assert.deepEqual(h.draw(), [], 'pending sprites must not flash a placeholder');
  await h.resolve(h.images[0]);
  assert.deepEqual(h.draw(), [{ type: 'image', image: h.images[0], args: [-20, -25, 40, 50] }]);
  assert.equal(h.warnings.length, 0);
});

test('a cached texture is available on a new sprite in its first synchronous render', async t => {
  const h = harness(t);
  const preload = h.adapter.loadTexture('/cargo.svg');
  await h.resolve(h.images[0]);
  const image = await preload;
  h.add('/cargo.svg');
  assert.equal(h.images.length, 1, 'cached textures must not create another image request');
  assert.deepEqual(h.draw(), [{ type: 'image', image, args: [-20, -25, 40, 50] }],
    'a loaded texture must not wait for another Promise callback before drawing');
});

test('untextured and failed sprites retain a visible diagnostic, with the failed URL reported', async t => {
  const h = harness(t);
  const sprite = h.add(undefined);
  assert.equal(h.draw()[0]?.color, '#FF69B4');
  assert.equal(h.images.length, 0);
  h.adapter.updateSprite(sprite, { texture: '/missing.svg' });
  assert.deepEqual(h.draw(), [], 'the diagnostic should disappear while a requested texture is loading');
  await h.reject(h.images[0]);
  assert.equal(h.draw()[0]?.color, '#FF69B4', 'failed assets should still be diagnosable');
  assert.ok(h.warnings.some(args => args.some(value => String(value).includes('/missing.svg'))));
});

test('switching from a loaded texture hides the previous image until the replacement loads', async t => {
  const h = harness(t);
  const sprite = h.add('/materials.svg');
  await h.resolve(h.images[0]);
  h.adapter.updateSprite(sprite, { texture: '/cargo.svg' });
  assert.deepEqual(h.draw(), [], 'a replacement must not display stale art or a loading placeholder');
  await h.resolve(h.images[1]);
  assert.equal(h.draw()[0]?.image, h.images[1]);
});

test('a superseded texture success cannot overwrite the current loaded image', async t => {
  const h = harness(t);
  const sprite = h.add('/old.svg');
  const lateSuccess = h.images[0].onload;
  const lateFailure = h.images[0].onerror;
  h.adapter.updateSprite(sprite, { texture: '/current.svg' });
  await h.resolve(h.images[1]);
  assert.equal(h.draw()[0]?.image, h.images[1]);
  assert.equal(h.images[0].onload, null, 'unowned requests detach their handlers');
  lateSuccess();
  await settle();
  assert.equal(h.draw()[0]?.image, h.images[1], 'late success belongs to the old request');
});

test('a superseded texture error cannot expose a placeholder during the current load', async t => {
  const h = harness(t);
  const sprite = h.add('/old.svg');
  const lateSuccess = h.images[0].onload;
  const lateFailure = h.images[0].onerror;
  h.adapter.updateSprite(sprite, { texture: '/current.svg' });
  assert.equal(h.images[0].onerror, null, 'unowned requests detach their handlers');
  lateFailure();
  await settle();
  assert.deepEqual(h.draw(), [], 'a stale failure must not end the replacement loading state');
  await h.resolve(h.images[1]);
  assert.equal(h.draw()[0]?.image, h.images[1]);
});

test('removing the texture while a request is pending prevents a late image from reappearing', async t => {
  const h = harness(t);
  const sprite = h.add('/cargo.svg');
  const lateSuccess = h.images[0].onload;
  h.adapter.updateSprite(sprite, { texture: undefined });
  assert.equal(h.draw()[0]?.color, '#FF69B4', 'an explicitly untextured sprite keeps its diagnostic');
  assert.equal(h.images[0].onload, null);
  lateSuccess();
  await settle();
  assert.equal(h.draw()[0]?.color, '#FF69B4');
  assert.equal(h.draw().some(operation => operation.type === 'image'), false);
});


test('sprites share one image request, release independently and evict after the last owner', async t => {
  const h = harness(t);
  const first = h.add('/shared.svg');
  const second = h.add('/shared.svg');
  assert.equal(h.images.length, 1);
  assert.equal(h.adapter.resources.getCounts().owners, 2);
  h.adapter.destroySprite(first);
  assert.equal(typeof h.images[0].onload, 'function', 'another sprite still owns the load');
  await h.resolve(h.images[0]);
  assert.equal(second.image, h.images[0]);
  h.adapter.destroySprite(second);
  assert.equal(h.adapter.resources.getCounts().total, 0);
  h.add('/shared.svg');
  assert.equal(h.images.length, 2, 'a new owner after eviction begins a new request');
});

test('a shared retry updates existing sprites and hidden optional failures stay transparent', async t => {
  const h = harness(t);
  const sprite = h.add('/optional.svg');
  h.adapter.updateSprite(sprite, { texture: '/optional.svg', textureFailure: 'hidden' });
  const owner = h.adapter.resources.acquireImage('/optional.svg');
  await h.reject(h.images[0]);
  assert.deepEqual(h.draw(), []);
  owner.retry();
  assert.equal(h.images.length, 2);
  assert.deepEqual(h.draw(), []);
  await h.resolve(h.images[1]);
  assert.equal(h.draw()[0]?.image, h.images[1]);
  owner.release();
});
