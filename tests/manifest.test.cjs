const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const packagePath = require.resolve(process.env.REACT_GAME_PACKAGE || '../dist');
const React = require('node:module').createRequire(packagePath)('react');
const { render, Scene, Sprite, useManifest, useImagePreload, withManifestProvider, GameReconciler } = require(packagePath);
const { ManifestManager } = require(path.join(path.dirname(packagePath), 'manifest'));

const settle = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};

function harness(t, baseURI = 'https://game.example/nested/index.html') {
  const previous = Object.fromEntries(['window', 'document', 'Image', 'fetch',
    'requestAnimationFrame', 'cancelAnimationFrame'].map(key => [key,
    Object.getOwnPropertyDescriptor(global, key)]));
  const images = [];
  const requests = [];
  const roots = [];
  const managers = [];
  const routes = new Map();
  const pendingFrames = new Map();
  let frameID = 0;
  const target = () => ({ addEventListener() {}, removeEventListener() {} });
  global.window = target();
  if (baseURI === null) delete global.document;
  else global.document = { baseURI };
  global.Image = class {
    constructor() { images.push(this); }
    onload = null;
    onerror = null;
    src = '';
  };
  global.fetch = async url => {
    requests.push(String(url));
    if (!routes.has(String(url))) throw new Error(`Unexpected manifest request: ${url}`);
    return routes.get(String(url));
  };
  global.requestAnimationFrame = callback => {
    pendingFrames.set(++frameID, callback);
    return frameID;
  };
  global.cancelAnimationFrame = id => pendingFrames.delete(id);
  const context = {
    save() {}, restore() {}, translate() {}, rotate() {}, clearRect() {}, fillRect() {}, drawImage() {},
  };
  const canvas = {
    ...target(), width: 320, height: 200,
    getContext: () => context,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 320, height: 200 }),
  };
  t.after(async () => {
    for (const root of roots) root.unmount();
    for (const manager of managers) manager.cleanup();
    GameReconciler.flushPassiveEffects();
    await settle();
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(global, key, descriptor);
      else delete global[key];
    }
  });
  return {
    images, requests,
    route(url, manifest, responseURL = url) {
      routes.set(url, { ok: true, url: responseURL, json: async () => manifest });
    },
    response(url, response) { routes.set(url, response); },
    manager() {
      const manager = new ManifestManager();
      managers.push(manager);
      return manager;
    },
    mount(element) {
      const root = render(element, canvas);
      roots.push(root);
      GameReconciler.flushPassiveEffects();
      return root;
    },
    update(root, element) {
      root.update(element);
      GameReconciler.flushPassiveEffects();
    },
    async finishImages() {
      for (const image of [...images]) image.onload?.();
      await settle();
      GameReconciler.flushPassiveEffects();
    },
  };
}

function Probe({ manifestPath, observe }) {
  const state = useManifest(manifestPath);
  observe(state);
  return null;
}
const probeScene = (manifestPath, observe, key) => React.createElement(Scene, null,
  React.createElement(Probe, { manifestPath, observe, key }));

for (const [label, baseURI, manifestURL, textureURL] of [
  ['root', 'https://game.example/index.html', 'https://game.example/manifests/game.json',
    'https://game.example/assets/cargo.svg'],
  ['nested', 'https://game.example/preview/night-port/', 'https://game.example/preview/night-port/manifests/game.json',
    'https://game.example/preview/night-port/assets/cargo.svg'],
]) {
  test(`useManifest resolves ${label} hosting against the document and manifest directories`, async t => {
    const h = harness(t, baseURI);
    h.route(manifestURL, { textures: { cargo: '../assets/cargo.svg' } });
    let state;
    h.mount(probeScene('manifests/game.json', next => { state = next; }));
    await settle();
    assert.deepEqual(h.requests, [manifestURL]);
    assert.deepEqual(h.images.map(image => image.src), [textureURL]);
    await h.finishImages();
    assert.equal(state.error, null);
    assert.equal(state.loading, false);
    assert.deepEqual(state.assets, { cargo: textureURL });
    assert.deepEqual(state.progress, { loaded: 1, total: 1, percentage: 100 });
  });
}

test('textures use the redirected response URL while root and absolute URLs retain their meaning', async t => {
  const h = harness(t);
  const manifestURL = 'https://game.example/nested/manifests/game.json';
  h.route(manifestURL, { textures: {
    relative: '../images/cargo.svg?version=2',
    root: '/shared/crew.svg',
    absolute: 'https://assets.example/art/harbor.png',
  } }, 'https://cdn.example/releases/v2/manifests/game.json');
  let state;
  h.mount(probeScene(manifestURL, next => { state = next; }));
  await settle();
  const expected = {
    relative: 'https://cdn.example/releases/v2/images/cargo.svg?version=2',
    root: 'https://cdn.example/shared/crew.svg',
    absolute: 'https://assets.example/art/harbor.png',
  };
  assert.deepEqual(h.images.map(image => image.src), Object.values(expected));
  await h.finishImages();
  assert.deepEqual(state.assets, expected);
});

test('a response without a URL falls back to the resolved request URL', async t => {
  const h = harness(t);
  const manifestURL = 'https://game.example/nested/manifests/game.json';
  h.route(manifestURL, { textures: { cargo: '../assets/cargo.svg' } }, '');
  let state;
  h.mount(probeScene(manifestURL, next => { state = next; }));
  await settle();
  assert.equal(h.images[0]?.src, 'https://game.example/nested/assets/cargo.svg');
  await h.finishImages();
  assert.equal(state.assets.cargo, 'https://game.example/nested/assets/cargo.svg');
});

test('absolute manifest URLs load through withManifestProvider without a document', async t => {
  const h = harness(t, null);
  const manifestURL = 'https://assets.example/game/manifests/scene.json';
  h.route(manifestURL, { textures: { cargo: '../cargo.svg' } });
  let state;
  const WrappedProbe = withManifestProvider(Probe);
  h.mount(React.createElement(WrappedProbe, { manifestPath: manifestURL, observe: next => { state = next; } }));
  await settle();
  assert.deepEqual(h.requests, [manifestURL]);
  assert.equal(h.images[0]?.src, 'https://assets.example/game/cargo.svg');
  await h.finishImages();
  assert.equal(state.loading, false);
  assert.equal(state.error, null);
});

test('an empty texture object completes without starting images', async t => {
  const h = harness(t);
  const manifestURL = 'https://game.example/empty.json';
  h.route(manifestURL, { textures: {} });
  let state;
  h.mount(probeScene(manifestURL, next => { state = next; }));
  await settle();
  assert.deepEqual(state, {
    assets: {}, loading: false, error: null,
    progress: { loaded: 0, total: 0, percentage: 100 },
  });
  assert.equal(h.images.length, 0);
});

test('manifest texture keys that match object prototype names remain own asset entries', async t => {
  const h = harness(t);
  const manifestURL = 'https://game.example/manifests/keys.json';
  const textures = JSON.parse('{"__proto__":"../proto.svg","constructor":"../constructor.svg","toString":"../to-string.svg"}');
  h.route(manifestURL, { textures });
  let state;
  h.mount(probeScene(manifestURL, next => { state = next; }));
  await settle();
  await h.finishImages();
  assert.equal(state.loading, false);
  assert.equal(state.error, null);
  assert.deepEqual(Object.keys(state.assets), ['__proto__', 'constructor', 'toString']);
  for (const [key, assetPath] of Object.entries(textures)) {
    assert.equal(Object.prototype.hasOwnProperty.call(state.assets, key), true);
    assert.equal(state.assets[key], new URL(assetPath, manifestURL).href);
  }
});

for (const [label, manifest] of [
  ['missing textures', {}],
  ['null textures', { textures: null }],
  ['array textures', { textures: ['cargo.svg'] }],
  ['string textures', { textures: 'cargo.svg' }],
  ['numeric texture value', { textures: { valid: 'cargo.svg', invalid: 42 } }],
  ['empty texture value', { textures: { valid: 'cargo.svg', invalid: '' } }],
  ['whitespace texture value', { textures: { valid: 'cargo.svg', invalid: '   ' } }],
]) {
  test(`invalid manifest (${label}) reports an error before starting any image`, async t => {
    const h = harness(t);
    const manifestURL = 'https://game.example/invalid.json';
    h.route(manifestURL, manifest);
    let state;
    h.mount(probeScene(manifestURL, next => { state = next; }));
    await settle();
    assert.equal(h.images.length, 0, 'validation must finish before any asset starts');
    assert.equal(state.loading, false);
    assert.ok(state.error instanceof Error);
    assert.match(state.error.message, /texture/i);
    assert.deepEqual(state.assets, {});
  });
}

test('a hook mounted after the same manifest completed receives cached assets without another fetch', async t => {
  const h = harness(t);
  const manifestURL = 'https://game.example/manifests/scene.json';
  h.route(manifestURL, { textures: { cargo: 'https://assets.example/cargo.svg' } });
  let state;
  const observe = next => { state = next; };
  const root = h.mount(probeScene(manifestURL, observe, 'first'));
  await settle();
  await h.finishImages();
  assert.equal(state.loading, false);
  h.update(root, probeScene(manifestURL, observe, 'second'));
  assert.equal(state.loading, false);
  assert.deepEqual(state.assets, { cargo: 'https://assets.example/cargo.svg' });
  assert.equal(h.requests.length, 1);
  assert.equal(h.images.length, 1);
});

test('changing manifest paths clears old assets and switching back uses the correct cached state', async t => {
  const h = harness(t);
  const firstURL = 'https://game.example/first.json';
  const secondURL = 'https://game.example/second.json';
  const firstAssets = { cargo: 'https://assets.example/cargo.svg' };
  const secondAssets = { crew: 'https://assets.example/crew.svg' };
  h.route(firstURL, { textures: firstAssets });
  h.route(secondURL, { textures: secondAssets });
  let state;
  const observed = [];
  const observe = next => { state = next; observed.push(next); };
  const root = h.mount(probeScene(firstURL, observe));
  await settle();
  await h.finishImages();
  assert.deepEqual(state.assets, firstAssets);
  observed.length = 0;
  h.update(root, probeScene(secondURL, observe));
  assert.equal(state.loading, true);
  assert.deepEqual(state.assets, {});
  assert.ok(observed.every(snapshot => Object.keys(snapshot.assets).length === 0),
    'no render of a new pending path may expose assets from the previous path');
  await settle();
  await h.finishImages();
  assert.deepEqual(state.assets, secondAssets);
  observed.length = 0;
  h.update(root, probeScene(firstURL, observe));
  assert.equal(state.loading, false);
  assert.deepEqual(state.assets, firstAssets, 'the cached first path must replace the second path state');
  assert.ok(observed.every(snapshot => snapshot.assets.cargo === firstAssets.cargo && !snapshot.assets.crew),
    'a cached path must be correct in its first render before passive effects');
  assert.deepEqual(h.requests, [firstURL, secondURL]);
});

test('completion from a previous manifest path cannot replace the current hook state', async t => {
  const h = harness(t);
  const firstURL = 'https://game.example/slow.json';
  const secondURL = 'https://game.example/current.json';
  h.route(firstURL, { textures: { old: 'https://assets.example/old.svg' } });
  h.route(secondURL, { textures: { current: 'https://assets.example/current.svg' } });
  let state;
  const observe = next => { state = next; };
  const root = h.mount(probeScene(firstURL, observe));
  await settle();
  const oldImage = h.images[0];
  h.update(root, probeScene(secondURL, observe));
  await settle();
  h.images[1].onload();
  await settle();
  assert.deepEqual(state.assets, { current: 'https://assets.example/current.svg' });
  oldImage.onload();
  await settle();
  assert.deepEqual(state.assets, { current: 'https://assets.example/current.svg' });
  assert.equal(state.loading, false);
});

test('concurrent manifest loads both wait for the shared in-flight image load', async t => {
  const h = harness(t);
  const manifestURL = 'https://game.example/game.json';
  h.route(manifestURL, { textures: { cargo: 'https://assets.example/cargo.svg' } });
  const manager = h.manager();
  const first = manager.loadManifest(manifestURL);
  let secondCompleted = false;
  const second = manager.loadManifest(manifestURL).then(() => { secondCompleted = true; });
  await settle();
  assert.equal(secondCompleted, false, 'a concurrent caller must await the pending assets');
  assert.equal(h.requests.length, 1);
  assert.equal(h.images.length, 1);
  await h.finishImages();
  await Promise.all([first, second]);
  assert.equal(secondCompleted, true);
  assert.equal(manager.getState(manifestURL).loading, false);
});

test('cleanup during fetch prevents a late manifest response from starting images or repopulating state', async t => {
  const h = harness(t);
  const manifestURL = 'https://game.example/slow.json';
  const pendingResponse = deferred();
  h.response(manifestURL, pendingResponse.promise);
  const manager = h.manager();
  const loading = manager.loadManifest(manifestURL);
  manager.cleanup();
  const updates = [];
  manager.subscribe(manifestURL, state => updates.push(state));
  pendingResponse.resolve({ ok: true, url: manifestURL,
    json: async () => ({ textures: { cargo: 'https://assets.example/cargo.svg' } }) });
  await settle();
  assert.equal(h.images.length, 0);
  await loading;
  assert.equal(manager.getState(manifestURL), null);
  assert.deepEqual(updates, []);
});

test('cleanup during image preload prevents late completion from restoring state or notifying subscribers', async t => {
  const h = harness(t);
  const manifestURL = 'https://game.example/slow.json';
  h.route(manifestURL, { textures: { cargo: 'https://assets.example/cargo.svg' } });
  const manager = h.manager();
  const loading = manager.loadManifest(manifestURL);
  await settle();
  const completeOldImage = h.images[0].onload;
  manager.cleanup();
  const updates = [];
  manager.subscribe(manifestURL, state => updates.push(state));
  completeOldImage();
  await loading;
  assert.equal(manager.getState(manifestURL), null);
  assert.deepEqual(updates, []);
});

test('manifest required image failures are explicit at full progress and do not count as loaded assets', async t => {
  const h = harness(t);
  const manifestURL = 'https://game.example/required.json';
  h.route(manifestURL, { textures: { good: './good.svg', missing: './missing.svg' } });
  let state;
  h.mount(probeScene(manifestURL, next => { state = next; }));
  await settle();
  h.images[0].onload();
  await settle();
  h.images[1].onerror();
  await settle();
  assert.equal(state.loading, false);
  assert.match(state.error.message, /required.*https:\/\/game.example\/missing.svg/);
  assert.deepEqual(state.assets, { good: 'https://game.example/good.svg' });
  assert.deepEqual(state.progress, { loaded: 1, total: 2, percentage: 100 });
});

test('manifest aliases, public preload and sprites share one root resource and recover after a shared retry', async t => {
  const h = harness(t);
  const manifestURL = 'https://game.example/shared.json';
  const imageURL = 'https://game.example/shared.svg';
  h.route(manifestURL, { textures: { first: imageURL, second: imageURL } });
  let manifest, preload;
  function ResourceProbe() {
    preload = useImagePreload([{ url: imageURL }]);
    return null;
  }
  const root = h.mount(React.createElement(Scene, null,
    React.createElement(Probe, { manifestPath: manifestURL, observe: next => { manifest = next; } }),
    React.createElement(ResourceProbe),
    React.createElement(Sprite, { texture: imageURL, width: 20, height: 20 })));
  await settle();
  assert.equal(h.images.length, 1, 'legacy preloading must use the same image request as public resources and Sprite');
  assert.equal(root.resources.getCounts().owners, 3, 'manifest aliases share one manifest owner');
  const warn = console.warn;
  try { console.warn = () => {}; h.images[0].onerror(); await settle(); }
  finally { console.warn = warn; }
  assert.equal(preload.status, 'error');
  assert.equal(manifest.loading, false);
  assert.ok(manifest.error);
  assert.deepEqual(manifest.progress, { loaded: 0, total: 2, percentage: 100 });
  preload.retry();
  await settle();
  assert.equal(h.images.length, 2);
  assert.equal(manifest.loading, true);
  assert.equal(manifest.error, null);
  h.images[1].onload();
  await settle();
  assert.equal(preload.status, 'ready');
  assert.equal(manifest.error, null);
  assert.deepEqual(manifest.assets, { first: imageURL, second: imageURL });
  assert.deepEqual(manifest.progress, { loaded: 2, total: 2, percentage: 100 });
  h.update(root, React.createElement(Scene, { key: 'replacement' }));
  assert.deepEqual(root.resources.getCounts(), { ready: 0, pending: 0, failed: 0, total: 0, owners: 0 });
});

test('removing a manifest provider cancels its pending image and lets load callers settle', async t => {
  const h = harness(t);
  const manifestURL = 'https://game.example/pending.json';
  h.route(manifestURL, { textures: { pending: './pending.svg' } });
  const manager = h.manager();
  const loading = manager.loadManifest(manifestURL);
  await settle();
  const image = h.images[0];
  manager.cleanup();
  await loading;
  assert.equal(image.onload, null);
  assert.equal(image.onerror, null);
  assert.equal(image.src, '');
  assert.equal(manager.getState(manifestURL), null);
});

for (const [label, response, expected] of [
  ['HTTP failure', { ok: false, status: 404, statusText: 'Not Found' }, /404/],
  ['invalid JSON', { ok: true, json: async () => { throw new SyntaxError('Invalid JSON'); } }, /Invalid JSON/],
]) {
  test(`${label} becomes a terminal hook error without image requests`, async t => {
    const h = harness(t);
    const manifestURL = 'https://game.example/error.json';
    h.response(manifestURL, response);
    let state;
    h.mount(probeScene(manifestURL, next => { state = next; }));
    await settle();
    assert.equal(state.loading, false);
    assert.match(state.error.message, expected);
    assert.deepEqual(state.assets, {});
    assert.equal(h.images.length, 0);
  });
}
