const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const packagePath = require.resolve(process.env.REACT_GAME_PACKAGE || '../dist');
const packageRoot = path.resolve(path.dirname(packagePath), '..');
const { createDiagnosticHost } = require(path.join(packageRoot, 'dist/diagnostics'));

function target() {
  const children = [];
  return { children, document: {
    body: { appendChild(node) { children.push(node); } },
    createElement(tag) {
      assert.equal(tag, 'script');
      return { textContent: '', remove() {
        const index = children.indexOf(this);
        if (index !== -1) children.splice(index, 1);
      } };
    },
  } };
}
function create(target, options = {}) {
  return createDiagnosticHost({ projectId: 'example-game', buildId: 'build-a', target, ...options });
}
const turn = () => new Promise(resolve => setImmediate(resolve));
function fakePolling(t) {
  const intervals = new Map();
  const old = { setInterval: global.setInterval, clearInterval: global.clearInterval };
  global.setInterval = (callback, delay) => { const token = {}; intervals.set(token, { callback, delay }); return token; };
  global.clearInterval = token => intervals.delete(token);
  t.after(() => Object.assign(global, old));
  return intervals;
}
function state(changes = {}) {
  return { protocolVersion: 1, projectId: 'example-game', status: 'succeeded', attemptId: 'attempt-a',
    requestedBuildId: 'build-a', lastSuccessfulBuildId: 'build-a', error: null, ...changes };
}
function response(value, status = 200) { return { ok: status >= 200 && status < 300, status, json: async () => value }; }

test('diagnostic host exposes only detached snapshots and inert DOM data, with owned cleanup', t => {
  const destination = target();
  const host = create(destination);
  t.after(() => host.dispose());
  const api = destination.__REACT_GAME_DIAGNOSTICS__;
  assert.deepEqual(Object.keys(api), ['snapshot', 'selectObject']);
  assert.ok(Object.isFrozen(api));
  assert.equal(Object.getOwnPropertyDescriptor(destination, '__REACT_GAME_DIAGNOSTICS__').writable, false);
  let value = { count: 1, nested: { active: true } };
  host.setSnapshotProvider(() => value);
  host.setRuntimeStatus('running');
  const first = api.snapshot();
  assert.equal(first.protocolVersion, 1);
  assert.equal(first.projectId, 'example-game');
  assert.equal(first.runtime.status, 'running');
  assert.equal(first.build.connection, 'disabled');
  assert.equal(first.build.status, 'unknown');
  assert.equal(first.build.requestedBuildId, null);
  assert.equal(first.build.lastSuccessfulBuildId, null);
  assert.equal(first.build.displayedBuildId, 'build-a');
  first.game.nested.active = false;
  first.runtime.errors.push({ source: 'fake' });
  first.build.displayedBuildId = 'fake';
  assert.equal(value.nested.active, true);
  assert.equal(api.snapshot().runtime.errors.length, 0);
  assert.equal(api.snapshot().build.displayedBuildId, 'build-a');
  value.count = 2;
  assert.equal(api.snapshot().game.count, 2, 'Live snapshots use the explicit current provider.');
  host.publish();
  assert.equal(destination.children.length, 1);
  const node = destination.children[0];
  assert.equal(node.id, 'react-game-diagnostics');
  assert.equal(node.type, 'application/json');
  assert.equal(node.hidden, true);
  assert.equal(JSON.parse(node.textContent).game.count, 2);
  const newer = create(destination);
  t.after(() => newer.dispose());
  assert.notEqual(newer.api.snapshot().sessionId, first.sessionId);
  assert.equal(api.snapshot().runtime.status, 'stopped');
  host.dispose();
  assert.equal(destination.__REACT_GAME_DIAGNOSTICS__, newer.api);
  assert.equal(destination.children.length, 1);
  newer.dispose();
  newer.dispose();
  assert.equal('__REACT_GAME_DIAGNOSTICS__' in destination, false);
  assert.equal(destination.children.length, 0);
  newer.publish();
  assert.equal(destination.children.length, 0);
});

test('serializers are bounded and rejected values preserve previous payload without invoking accessors', t => {
  const host = create(target());
  t.after(() => host.dispose());
  let value = { valid: true };
  let calls = 0;
  const serializer = () => { calls++; return value; };
  const removeOld = host.setSnapshotProvider(serializer);
  const removeCurrent = host.setSnapshotProvider(serializer);
  removeOld();
  value = { valid: 'new' };
  assert.deepEqual(host.api.snapshot().game, value, 'Stale cleanup cannot remove a newer registration using the same function.');
  const good = { ...value };
  let getterCalls = 0;
  const accessor = {};
  Object.defineProperty(accessor, 'secret', { enumerable: true, get() { getterCalls++; return 'private'; } });
  const cycle = {}; cycle.self = cycle;
  const namedArray = []; namedArray.name = 'bad';
  const symbolObject = { [Symbol('secret')]: 'value' };
  for (const invalid of [undefined, NaN, Infinity, 1n, () => {}, new Date(), cycle, accessor,
    new Array(1_000_000), new Array(3), namedArray, symbolObject, 'x'.repeat(65537)]) {
    value = invalid;
    const snapshot = host.api.snapshot();
    assert.deepEqual(snapshot.game, good);
    assert.equal(snapshot.runtime.errors.at(-1).source, 'snapshot');
    assert.doesNotThrow(() => JSON.stringify(snapshot));
  }
  assert.equal(getterCalls, 0);
  value = JSON.parse('{"__proto__":{"safe":true}}');
  const copied = host.api.snapshot().game;
  assert.equal(Object.getPrototypeOf(copied), Object.prototype);
  assert.ok(Object.hasOwn(copied, '__proto__'));
  assert.deepEqual(copied.__proto__, { safe: true });
  host.setSnapshotProvider(() => { throw new Error('Serializer unavailable'); });
  assert.equal(host.api.snapshot().runtime.errors.at(-1).message, 'Serializer unavailable');
  removeCurrent();
  const before = calls;
  host.dispose();
  host.api.snapshot();
  assert.equal(calls, before, 'Disposed hosts never call application serializers.');
});

test('runtime errors are detached, bounded and safe to report', t => {
  const host = create(target());
  t.after(() => host.dispose());
  for (let index = 0; index < 30; index++) host.recordError('update', new Error(`Failure ${index}`));
  let snapshot = host.api.snapshot();
  assert.equal(snapshot.runtime.errors.length, 20);
  assert.equal(snapshot.runtime.errors[0].message, 'Failure 10');
  host.recordError('update', new Error('Failure 29'));
  assert.equal(host.api.snapshot().runtime.errors.length, 20);
  host.recordError('render', 'x'.repeat(10000));
  host.setRuntimeStatus('failed');
  snapshot = host.api.snapshot();
  assert.equal(snapshot.runtime.status, 'failed');
  assert.equal(snapshot.runtime.errors.at(-1).message.length, 2000);
  snapshot.runtime.errors[0].message = 'changed';
  assert.notEqual(host.api.snapshot().runtime.errors[0].message, 'changed');
  host.recordError('update', { toString() { throw new Error('broken'); } });
  assert.equal(host.api.snapshot().runtime.errors.at(-1).message, 'Unknown diagnostic error');
  host.dispose();
  host.recordError('render', 'after stop');
  assert.equal(host.api.snapshot().runtime.errors.at(-1).message, 'Unknown diagnostic error');
});

test('build polling separates requested, successful and displayed builds through failures and recovery', async t => {
  const intervals = fakePolling(t);
  const destination = target();
  let next = state();
  const requests = [];
  destination.fetch = async (url, options) => { requests.push({ url, options }); return response(next); };
  const host = create(destination, { buildStatusUrl: '/__react_game__/build-state' });
  t.after(() => host.dispose());
  await turn();
  assert.equal(intervals.size, 1);
  const poll = [...intervals.values()][0];
  assert.equal(poll.delay, 1000);
  assert.equal(requests[0].options.cache, 'no-store');
  assert.equal(requests[0].options.credentials, 'same-origin');
  assert.equal(host.api.snapshot().build.connection, 'connected');
  next = state({ status: 'building', attemptId: 'attempt-b', requestedBuildId: 'build-b' });
  poll.callback(); await turn();
  assert.equal(host.api.snapshot().build.status, 'building');
  next = state({ status: 'failed', attemptId: 'attempt-b', requestedBuildId: 'build-b', error: 'TypeScript failed' });
  poll.callback(); await turn();
  let build = host.api.snapshot().build;
  assert.equal(build.status, 'failed');
  assert.equal(build.requestedBuildId, 'build-b');
  assert.equal(build.lastSuccessfulBuildId, 'build-a');
  assert.equal(build.displayedBuildId, 'build-a');
  assert.equal(build.error, 'TypeScript failed');
  next = state({ attemptId: 'attempt-c', requestedBuildId: 'build-c', lastSuccessfulBuildId: 'build-c' });
  poll.callback(); await turn();
  build = host.api.snapshot().build;
  assert.equal(build.requestedBuildId, 'build-c');
  assert.equal(build.lastSuccessfulBuildId, 'build-c');
  assert.equal(build.displayedBuildId, 'build-a', 'Server success cannot change the identity of an already mounted bundle.');
  assert.equal(build.error, null);
  assert.equal(JSON.parse(destination.children[0].textContent).build.lastSuccessfulBuildId, 'build-c');
  next = state({ projectId: 'other-game' });
  poll.callback(); await turn();
  build = host.api.snapshot().build;
  assert.equal(build.connection, 'unavailable');
  assert.equal(build.lastSuccessfulBuildId, 'build-c');
  assert.match(build.error, /project or protocol/);
  destination.fetch = async () => response(null, 404);
  poll.callback(); await turn();
  assert.match(host.api.snapshot().build.error, /404/);
  assert.equal(host.api.snapshot().runtime.errors.length, 0, 'Build transport errors are distinct from runtime errors.');
  host.dispose();
  assert.equal(intervals.size, 0);
});

test('unmount aborts pending polling and late replies cannot recreate or overwrite a newer host', async t => {
  const intervals = fakePolling(t);
  const destination = target();
  let settle;
  let signal;
  let calls = 0;
  destination.fetch = (_url, options) => {
    calls++; signal = options.signal;
    return new Promise(resolve => { settle = resolve; });
  };
  const host = create(destination, { buildStatusUrl: '/status', pollIntervalMs: 100 });
  const oldNode = destination.children[0];
  [...intervals.values()][0].callback();
  assert.equal(calls, 1, 'Polling never overlaps an in-flight request.');
  const fresh = create(destination);
  t.after(() => fresh.dispose());
  assert.ok(signal.aborted);
  assert.equal(intervals.size, 0);
  settle(response(state()));
  await turn();
  assert.equal(destination.__REACT_GAME_DIAGNOSTICS__, fresh.api);
  assert.equal(destination.children.length, 1);
  assert.notEqual(destination.children[0], oldNode);
  assert.equal(fresh.api.snapshot().build.connection, 'disabled');
  assert.equal(host.api.snapshot().runtime.status, 'stopped');
});

test('invalid setup preserves the current host and foreign global properties', t => {
  const destination = target();
  const host = create(destination);
  t.after(() => host.dispose());
  for (const invalid of [{ projectId: '' }, { buildId: '' }, { pollIntervalMs: 1 }, { buildStatusUrl: '' }, { buildStatusUrl: 'https://other.example/status' }]) {
    assert.throws(() => create(destination, invalid));
    assert.equal(destination.__REACT_GAME_DIAGNOSTICS__, host.api);
  }
  const foreign = { __REACT_GAME_DIAGNOSTICS__: { snapshot: () => 'foreign' } };
  assert.throws(() => create(foreign), /does not own/);
  assert.equal(foreign.__REACT_GAME_DIAGNOSTICS__.snapshot(), 'foreign');
});


test('polling validates same-origin URLs and times out stalled requests without blocking retry', async t => {
  const intervals = fakePolling(t);
  const timeouts = new Map();
  const old = { setTimeout: global.setTimeout, clearTimeout: global.clearTimeout };
  global.setTimeout = (callback, delay) => { const token = {}; timeouts.set(token, { callback, delay }); return token; };
  global.clearTimeout = token => timeouts.delete(token);
  t.after(() => Object.assign(global, old));
  const destination = target();
  destination.location = { href: 'http://localhost:1234/game/' };
  const requests = [];
  destination.fetch = (url, options) => new Promise(resolve => { requests.push({ url, options, resolve }); });
  assert.throws(() => create(destination, { buildStatusUrl: 'https://other.example/status' }), /page origin/);
  assert.throws(() => create(destination, { buildStatusUrl: '//other.example/status' }), /page origin/);
  const host = create(destination, { buildStatusUrl: '/status' });
  t.after(() => host.dispose());
  assert.equal(requests[0].url, 'http://localhost:1234/status');
  assert.equal(timeouts.size, 1);
  const deadline = [...timeouts.values()][0];
  assert.equal(deadline.delay, 5000);
  deadline.callback();
  assert.equal(requests[0].options.signal.aborted, true);
  assert.equal(host.api.snapshot().build.connection, 'unavailable');
  assert.match(host.api.snapshot().build.error, /timed out/);
  [...intervals.values()][0].callback();
  assert.equal(requests.length, 2, 'A stalled fetch that ignores abort cannot block later requests.');
  requests[1].resolve(response(state()));
  await turn();
  assert.equal(host.api.snapshot().build.connection, 'connected');
  requests[0].resolve(response(state({ requestedBuildId: 'obsolete', lastSuccessfulBuildId: 'obsolete' })));
  await turn();
  assert.equal(host.api.snapshot().build.lastSuccessfulBuildId, 'build-a');
  host.dispose();
  assert.equal(timeouts.size, 0);
  assert.equal(intervals.size, 0);
});
