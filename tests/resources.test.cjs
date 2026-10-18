const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const packagePath = require.resolve(process.env.REACT_GAME_PACKAGE || '../dist');
const { ImageResourceManager } = require(path.join(path.dirname(packagePath), 'resources/ImageResourceManager'));

function fixture(t, factory) {
  const images = [];
  const manager = new ImageResourceManager({ createImage: () => {
    const image = factory ? factory(images.length) : { onload: null, onerror: null, src: '' };
    images.push(image);
    return image;
  } });
  t.after(() => manager.dispose());
  return { manager, images };
}

const counts = (ready, pending, failed, owners) => ({ ready, pending, failed, total: ready + pending + failed, owners });

test('managed images share in-flight and ready identity while owners release independently', t => {
  const { manager, images } = fixture(t);
  const first = manager.acquireImage('art/harbor.png');
  const second = manager.acquireImage('art/harbor.png');
  assert.notEqual(first, second);
  assert.equal(images.length, 1);
  assert.equal(first.getSnapshot(), second.getSnapshot());
  assert.deepEqual(manager.getCounts(), counts(0, 1, 0, 2));
  const pending = first.getSnapshot();
  assert.equal(pending.attempt, 1);
  assert.ok(Object.isFrozen(pending));
  let notifications = 0;
  first.subscribe(() => notifications++);
  images[0].onload();
  const ready = first.getSnapshot();
  assert.equal(ready.status, 'ready');
  assert.equal(ready.image, images[0]);
  assert.equal(pending.status, 'loading');
  assert.notEqual(ready, pending);
  assert.equal(ready, first.getSnapshot());
  assert.equal(notifications, 1);
  first.release();
  first.release();
  assert.equal(first.getSnapshot().status, 'released');
  assert.equal(second.getSnapshot(), ready);
  assert.equal(notifications, 1);
  const third = manager.acquireImage('art/harbor.png');
  assert.equal(third.getSnapshot(), ready);
  assert.equal(images.length, 1);
  second.release();
  third.release();
  assert.deepEqual(manager.getCounts(), counts(0, 0, 0, 0));
  assert.equal(manager.acquireImage('art/harbor.png').getSnapshot().status, 'loading');
  assert.equal(images.length, 2);
});

test('a shared error stays explicit and retries fail or succeed without duplicate attempts', t => {
  const { manager, images } = fixture(t);
  const first = manager.acquireImage('missing.svg');
  const second = manager.acquireImage('missing.svg');
  images[0].onerror(new Error('Private browser details'));
  assert.deepEqual(first.getSnapshot(), { url: 'missing.svg', status: 'error', attempt: 1, error: 'Failed to load image: missing.svg' });
  assert.equal(second.getSnapshot(), first.getSnapshot());
  assert.deepEqual(manager.getCounts(), counts(0, 0, 1, 2));
  first.retry();
  second.retry();
  assert.equal(images.length, 2);
  assert.equal(first.getSnapshot().status, 'loading');
  assert.equal(first.getSnapshot().attempt, 2);
  images[1].onerror();
  assert.equal(second.getSnapshot().status, 'error');
  second.retry();
  assert.equal(images.length, 3);
  images[2].onload();
  first.retry();
  second.retry();
  assert.equal(images.length, 3);
  assert.equal(first.getSnapshot().attempt, 3);
  assert.equal(first.getSnapshot().status, 'ready');
  assert.deepEqual(manager.getCounts(), counts(1, 0, 0, 2));
});

test('last release cancels pending requests and fences captured callbacks across reacquisition', t => {
  const { manager, images } = fixture(t);
  const first = manager.acquireImage('scene.svg');
  const lateSuccess = images[0].onload;
  const lateFailure = images[0].onerror;
  let notifications = 0;
  first.subscribe(() => notifications++);
  first.release();
  assert.equal(images[0].src, '');
  assert.equal(images[0].onload, null);
  assert.equal(images[0].onerror, null);
  const second = manager.acquireImage('scene.svg');
  lateSuccess();
  lateFailure();
  first.retry();
  assert.equal(second.getSnapshot().status, 'loading');
  assert.equal(first.getSnapshot().status, 'released');
  assert.equal(notifications, 0);
  assert.equal(images.length, 2);
  images[1].onload();
  assert.equal(second.getSnapshot().image, images[1]);
});

test('late completion from a failed attempt cannot overwrite its retry', t => {
  const { manager, images } = fixture(t);
  const handle = manager.acquireImage('retry.svg');
  const lateSuccess = images[0].onload;
  const lateFailure = images[0].onerror;
  lateFailure();
  handle.retry();
  lateSuccess();
  lateFailure();
  assert.equal(handle.getSnapshot().status, 'loading');
  assert.equal(handle.getSnapshot().attempt, 2);
  images[1].onload();
  lateFailure();
  assert.equal(handle.getSnapshot().image, images[1]);
});

test('synchronous image loading and throwing factories or src setters settle deterministically', t => {
  const { manager, images } = fixture(t, index => {
    if (index === 0) return { onload: null, onerror: null, set src(value) { if (value) this.onload?.(); } };
    if (index === 1) return { onload: null, onerror: null, set src(value) { if (value) throw new Error('setter failed'); } };
    throw new Error('factory failed');
  });
  const ready = manager.acquireImage('sync.svg');
  assert.equal(ready.getSnapshot().status, 'ready');
  assert.equal(ready.getSnapshot().image, images[0]);
  const failed = manager.acquireImage('setter.svg');
  assert.equal(failed.getSnapshot().status, 'error');
  failed.retry();
  assert.equal(failed.getSnapshot().status, 'error');
  assert.equal(failed.getSnapshot().attempt, 2);
  assert.equal(failed.getSnapshot().error, 'Failed to load image: setter.svg');
  assert.deepEqual(manager.getCounts(), counts(1, 0, 1, 2));
});

test('preload deduplicates by exact URL and required ownership wins with honest failure progress', t => {
  const { manager, images } = fixture(t);
  const preload = manager.preloadImages([
    { url: 'harbor.png', required: false }, { url: 'harbor.png' },
    { url: 'gull.svg', required: false }, { url: './harbor.png' },
  ]);
  assert.equal(images.length, 3);
  assert.equal(preload.getSnapshot().total, 3);
  assert.equal(preload.getSnapshot().progress, 0);
  assert.deepEqual(preload.getSnapshot().resources.map(resource => [resource.url, resource.required]),
    [['harbor.png', true], ['gull.svg', false], ['./harbor.png', true]]);
  assert.ok(Object.isFrozen(preload.getSnapshot()));
  assert.ok(Object.isFrozen(preload.getSnapshot().resources));
  assert.ok(preload.getSnapshot().resources.every(Object.isFrozen));
  const initial = preload.getSnapshot();
  images[0].onerror();
  assert.equal(preload.getSnapshot().status, 'loading');
  assert.equal(preload.getSnapshot().progress, 1 / 3);
  images[1].onerror();
  images[2].onload();
  assert.equal(preload.getSnapshot().status, 'error');
  assert.equal(preload.getSnapshot().progress, 1);
  assert.equal(preload.getSnapshot().settled, 3);
  assert.equal(preload.getSnapshot().loaded, 1);
  assert.equal(preload.getSnapshot().requiredFailed, 1);
  assert.equal(preload.getSnapshot().optionalFailed, 1);
  assert.equal(preload.getSnapshot().failed, 2);
  assert.equal(initial.settled, 0);
  const complete = preload.getSnapshot();
  assert.equal(preload.getSnapshot(), complete);
});

test('optional failures allow readiness and retry touches only failed shared URLs', t => {
  const { manager, images } = fixture(t);
  const preload = manager.preloadImages([{ url: 'harbor.png' }, { url: 'gull.svg', required: false }]);
  const sprite = manager.acquireImage('gull.svg');
  images[0].onload();
  images[1].onerror();
  assert.equal(preload.getSnapshot().status, 'ready');
  assert.equal(preload.getSnapshot().optionalFailed, 1);
  preload.retry();
  sprite.retry();
  assert.equal(images.length, 3);
  assert.equal(preload.getSnapshot().status, 'loading');
  assert.equal(preload.getSnapshot().loaded, 1);
  assert.equal(sprite.getSnapshot().attempt, 2);
  images[2].onerror();
  assert.equal(preload.getSnapshot().status, 'ready');
  assert.equal(preload.getSnapshot().optionalFailed, 1);
  preload.retry();
  images[3].onload();
  assert.equal(preload.getSnapshot().status, 'ready');
  assert.equal(preload.getSnapshot().loaded, 2);
  assert.equal(preload.getSnapshot().failed, 0);
  preload.release();
  assert.equal(sprite.getSnapshot().status, 'ready');
  assert.deepEqual(manager.getCounts(), counts(1, 0, 0, 1));
});

test('empty preloads are stably ready and repeated retry or release is harmless', t => {
  const { manager, images } = fixture(t);
  const preload = manager.preloadImages([]);
  const initial = preload.getSnapshot();
  assert.equal(initial.status, 'ready');
  assert.equal(initial.progress, 1);
  assert.equal(initial.total, 0);
  preload.retry();
  assert.equal(preload.getSnapshot(), initial);
  preload.release();
  const released = preload.getSnapshot();
  preload.retry();
  preload.release();
  assert.equal(preload.getSnapshot(), released);
  assert.equal(released.status, 'released');
  assert.equal(images.length, 0);
});

test('preload release unsubscribes pending work while another scene retains shared ownership', t => {
  const { manager, images } = fixture(t);
  const first = manager.preloadImages([{ url: 'shared.svg' }, { url: 'first.svg' }]);
  const second = manager.preloadImages([{ url: 'shared.svg' }, { url: 'second.svg' }]);
  const stale = images[1].onload;
  let notifications = 0;
  first.subscribe(() => notifications++);
  first.release();
  assert.equal(images[0].src, 'shared.svg');
  assert.equal(images[1].src, '');
  stale();
  images[0].onload();
  images[2].onload();
  assert.equal(first.getSnapshot().status, 'released');
  assert.equal(second.getSnapshot().status, 'ready');
  assert.equal(notifications, 0);
  assert.deepEqual(manager.getCounts(), counts(2, 0, 0, 2));
  second.release();
  assert.deepEqual(manager.getCounts(), counts(0, 0, 0, 0));
});

test('manager disposal terminates image and preload observers once and forbids new ownership', t => {
  const { manager, images } = fixture(t);
  const image = manager.acquireImage('shared.svg');
  const preload = manager.preloadImages([{ url: 'shared.svg' }, { url: 'other.svg' }]);
  const late = images.map(image => image.onload);
  const imageStates = [];
  const preloadStates = [];
  image.subscribe(() => imageStates.push(image.getSnapshot().status));
  preload.subscribe(() => preloadStates.push(preload.getSnapshot().status));
  manager.dispose();
  manager.dispose();
  for (const onload of late) onload();
  image.retry();
  preload.retry();
  assert.deepEqual(imageStates, ['released']);
  assert.deepEqual(preloadStates, ['released']);
  assert.equal(image.getSnapshot().image, undefined);
  assert.ok(preload.getSnapshot().resources.every(resource => resource.status === 'released'));
  assert.deepEqual(manager.getCounts(), counts(0, 0, 0, 0));
  assert.throws(() => manager.acquireImage('new.svg'), /disposed/);
  assert.throws(() => manager.preloadImages([]), /disposed/);
});

test('manager disposal also terminates empty preloads without creating image ownership', t => {
  const { manager } = fixture(t);
  const preload = manager.preloadImages([]);
  const states = [];
  preload.subscribe(() => states.push(preload.getSnapshot().status));
  manager.dispose();
  assert.equal(preload.getSnapshot().status, 'released');
  assert.deepEqual(states, ['released']);
  assert.deepEqual(manager.getCounts(), counts(0, 0, 0, 0));
});

test('disposal reentered from an image factory cannot leave a partial preload group alive', t => {
  let manager;
  let created;
  manager = new ImageResourceManager({ createImage: () => {
    manager.dispose();
    return created = { onload: null, onerror: null, src: 'stale' };
  } });
  t.after(() => manager.dispose());
  assert.throws(() => manager.preloadImages([{ url: 'first.svg' }, { url: 'second.svg' }]), /disposed/);
  assert.equal(created.src, '');
  assert.equal(created.onload, null);
  assert.deepEqual(manager.getCounts(), counts(0, 0, 0, 0));
});

test('invalid input is rejected before any preload ownership or image creation', t => {
  const { manager, images } = fixture(t);
  for (const value of ['', ' image.svg', 'image.svg ', null, 42]) assert.throws(() => manager.acquireImage(value), /URL/);
  for (const requests of [null, {}, [{ url: 'valid.svg' }, { url: '' }], [{ url: 'valid.svg', required: 'yes' }],
    [{ url: 'valid.svg', unknown: true }], [{ url: 'valid.svg' }, , { url: 'last.svg' }]]) {
    assert.throws(() => manager.preloadImages(requests));
  }
  let getterRead = false;
  assert.throws(() => manager.preloadImages([{ get url() { getterRead = true; return 'image.svg'; } }]));
  assert.equal(getterRead, false);
  assert.equal(images.length, 0);
  assert.deepEqual(manager.getCounts(), counts(0, 0, 0, 0));
  assert.throws(() => new ImageResourceManager({ createImage: 4 }), /createImage/);
});

test('observer exceptions, independent subscriptions and reentrant unsubscription do not block other owners', t => {
  const { manager, images } = fixture(t);
  const first = manager.acquireImage('one.svg');
  const second = manager.acquireImage('one.svg');
  let notifications = 0;
  const listener = () => notifications++;
  const unsubscribe = first.subscribe(listener);
  first.subscribe(listener);
  unsubscribe();
  first.subscribe(() => { throw new Error('consumer bug'); });
  let removedCalls = 0;
  let removeLater;
  first.subscribe(() => removeLater());
  removeLater = first.subscribe(() => removedCalls++);
  second.subscribe(() => notifications++);
  assert.doesNotThrow(() => images[0].onload());
  assert.equal(notifications, 2);
  assert.equal(removedCalls, 0);
});

test('reentrant release during retry prevents image creation and terminal callbacks', t => {
  const { manager, images } = fixture(t);
  const image = manager.acquireImage('one.svg');
  images[0].onerror();
  image.subscribe(() => { if (image.getSnapshot().status === 'loading') image.release(); });
  image.retry();
  assert.equal(images.length, 1);
  assert.equal(image.getSnapshot().status, 'released');
  assert.deepEqual(manager.getCounts(), counts(0, 0, 0, 0));
});

test('reentrant retry from an error observer shares one new attempt with every owner', t => {
  const { manager, images } = fixture(t);
  const first = manager.acquireImage('one.svg');
  const second = manager.acquireImage('one.svg');
  first.subscribe(() => { if (first.getSnapshot().status === 'error') first.retry(); });
  second.subscribe(() => { if (second.getSnapshot().status === 'error') second.retry(); });
  const stale = images[0].onload;
  images[0].onerror();
  assert.equal(images.length, 2);
  assert.equal(second.getSnapshot().status, 'loading');
  stale();
  images[1].onload();
  assert.equal(second.getSnapshot().image, images[1]);
});
