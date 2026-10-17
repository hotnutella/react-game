const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const packagePath = require.resolve(process.env.REACT_GAME_PACKAGE || '../dist');
const packageRoot = path.resolve(path.dirname(packagePath), '..');
const { DiagnosticPerformanceCollector } = require(path.join(packageRoot, 'dist/diagnostics/performance'));
const { createDiagnosticHost } = require(path.join(packageRoot, 'dist/diagnostics'));

function counts(changes = {}) {
  return { nativeObjects: 10, layers: 2, scenes: 1, sprites: 3, uiObjects: 4, cachedTextures: 2,
    pendingTextures: 1, updateCallbacks: 3, cameraListeners: 2, animationFramePending: 1, ...changes };
}
function sample(frameIntervalMs, updateMs = 1, renderMs = 2) { return { frameIntervalMs, updateMs, renderMs }; }
function target() {
  const children = [];
  let writes = 0;
  const destination = { document: {
    body: { appendChild(node) { children.push(node); } },
    createElement() {
      let text = '';
      return { get textContent() { return text; }, set textContent(value) { writes++; text = value; },
        remove() { const index = children.indexOf(this); if (index >= 0) children.splice(index, 1); } };
    },
  } };
  return { destination, children, writes: () => writes };
}

test('collector keeps chronological bounded samples and well-defined retained-window timing statistics', () => {
  const collector = new DiagnosticPerformanceCollector({ sampleCapacity: 3 });
  let snapshot = collector.snapshot();
  assert.equal(snapshot.state, 'collecting');
  assert.equal(snapshot.totalFrames, 0);
  assert.deepEqual(snapshot.stats.frameIntervalMs, { count: 0, min: null, mean: null, p50: null, p95: null, max: null });
  collector.recordFrame(sample(null, 1, 4));
  assert.equal(collector.snapshot().stats.frameIntervalMs.count, 0);
  assert.equal(collector.snapshot().stats.updateMs.count, 1);
  collector.recordFrame(sample(10, 2, 3));
  collector.recordFrame(sample(20, 3, 2));
  collector.recordFrame(sample(30, 4, 1));
  snapshot = collector.snapshot();
  assert.equal(snapshot.totalFrames, 4);
  assert.deepEqual(snapshot.samples, [sample(10, 2, 3), sample(20, 3, 2), sample(30, 4, 1)]);
  assert.deepEqual(snapshot.stats.frameIntervalMs, { count: 3, min: 10, mean: 20, p50: 20, p95: 30, max: 30 });
  assert.deepEqual(snapshot.stats.updateMs, { count: 3, min: 2, mean: 3, p50: 3, p95: 4, max: 4 });
  assert.deepEqual(snapshot.stats.renderMs, { count: 3, min: 1, mean: 2, p50: 2, p95: 3, max: 3 });
  snapshot.samples[0].updateMs = -1;
  snapshot.stats.updateMs.mean = -1;
  assert.equal(collector.snapshot().samples[0].updateMs, 2);
  assert.equal(collector.snapshot().stats.updateMs.mean, 3);
  const one = new DiagnosticPerformanceCollector({ sampleCapacity: 1 });
  const frame = sample(null, 0, 0);
  one.recordFrame(frame);
  frame.updateMs = 100;
  assert.equal(one.snapshot().samples[0].updateMs, 0);
  one.recordFrame(sample(100, 5, 6));
  assert.deepEqual(one.snapshot().samples, [sample(100, 5, 6)]);
  assert.equal(one.snapshot().totalFrames, 2);
});

test('capacity, invalid timings and resource counts are bounded and rejected without changing recorded frames', () => {
  assert.equal(new DiagnosticPerformanceCollector().sampleCapacity, 120);
  assert.equal(new DiagnosticPerformanceCollector({ sampleCapacity: 600 }).sampleCapacity, 600);
  for (const capacity of [0, -1, 1.1, 601, Infinity, NaN, '5', null]) {
    assert.throws(() => new DiagnosticPerformanceCollector({ sampleCapacity: capacity }), /sampleCapacity/);
  }
  let getterCalls = 0;
  assert.throws(() => new DiagnosticPerformanceCollector({ get sampleCapacity() { getterCalls++; return 10; } }), /getter/);
  assert.equal(getterCalls, 0);
  assert.throws(() => new DiagnosticPerformanceCollector({ sampleCapacity: 3, unrelated: true }));
  const collector = new DiagnosticPerformanceCollector();
  collector.recordFrame(sample(null));
  for (const invalid of [sample(-1), sample(Infinity), sample(NaN), sample(2, -1), sample(2, 1, NaN), null]) {
    assert.throws(() => collector.recordFrame(invalid), /durations/);
    assert.equal(collector.snapshot().totalFrames, 1);
  }
  collector.setResourceProvider(() => counts({ pendingTextures: -1 }));
  assert.throws(() => collector.snapshot(), /pendingTextures/);
  collector.setResourceProvider(() => counts({ animationFramePending: 2 }));
  assert.throws(() => collector.snapshot(), /animationFramePending/);
});

test('resource providers run on observation only, snapshots detach, and cleanup cannot erase a newer provider', () => {
  const collector = new DiagnosticPerformanceCollector();
  let reads = 0;
  const resources = counts();
  const provider = () => { reads++; return resources; };
  const removeOld = collector.setResourceProvider(provider);
  const removeCurrent = collector.setResourceProvider(provider);
  removeOld();
  for (let index = 0; index < 100; index++) collector.recordFrame(sample(index === 0 ? null : 40));
  assert.equal(reads, 0);
  const snapshot = collector.snapshot();
  assert.equal(reads, 1);
  assert.deepEqual(snapshot.counts, { ...resources, registeredDiagnosticObjects: 0 });
  snapshot.counts.cachedTextures = -1;
  assert.equal(collector.snapshot().counts.cachedTextures, 2);
  resources.pendingTextures = 0;
  assert.equal(collector.snapshot().counts.pendingTextures, 0);
  removeCurrent();
  assert.ok(Object.values(collector.snapshot().counts).every(value => value === 0));
  collector.setResourceProvider(provider);
  collector.stop();
  const before = reads;
  collector.recordFrame(sample(100));
  collector.setResourceProvider(provider);
  const stopped = collector.snapshot();
  assert.equal(stopped.state, 'stopped');
  assert.equal(stopped.totalFrames, 100);
  assert.equal(reads, before);
  assert.ok(Object.values(stopped.counts).every(value => value === 0));
  assert.equal(stopped.samples.length, 100);
});

test('host performance is opt-in and publishes resource/timing observations at bounded frame cadence', t => {
  const disabledTarget = target();
  const disabled = createDiagnosticHost({ projectId: 'game', buildId: 'build', target: disabledTarget.destination });
  t.after(() => disabled.dispose());
  assert.equal(disabled.performance, undefined);
  assert.equal(disabled.api.snapshot().performance, null);
  assert.equal(JSON.parse(disabledTarget.children[0].textContent).performance, null);
  const enabledTarget = target();
  const host = createDiagnosticHost({ projectId: 'game', buildId: 'build', target: enabledTarget.destination, performance: true });
  t.after(() => host.dispose());
  assert.ok(host.performance);
  assert.deepEqual(Object.keys(host.api), ['snapshot', 'selectObject']);
  assert.equal(host.api.snapshot().performance.sampleCapacity, 120);
  let reads = 0;
  host.performance.setResourceProvider(() => { reads++; return counts(); });
  host.setSnapshotProvider(() => ({ progress: 7 }));
  host.registerObject({ id: 'object:one', kind: 'control', label: 'One', properties: {} });
  const beforeWrites = enabledTarget.writes();
  const beforeReads = reads;
  host.performance.recordFrame(sample(null));
  for (let index = 0; index < 24; index++) host.performance.recordFrame(sample(40));
  assert.equal(enabledTarget.writes(), beforeWrites);
  assert.equal(reads, beforeReads, 'Recording does not traverse resources each frame.');
  host.performance.recordFrame(sample(40));
  assert.equal(enabledTarget.writes(), beforeWrites + 1, 'Static hosts publish after one second of executed tick intervals.');
  let observed = JSON.parse(enabledTarget.children[0].textContent).performance;
  assert.equal(observed.totalFrames, 26);
  assert.equal(observed.counts.nativeObjects, 10);
  assert.equal(observed.counts.registeredDiagnosticObjects, 1);
  for (let index = 0; index < 25; index++) host.performance.recordFrame(sample(40));
  assert.equal(enabledTarget.writes(), beforeWrites + 2);
  host.performance.setResourceProvider(() => { throw new Error('Counts unavailable'); });
  assert.doesNotThrow(() => { for (let index = 0; index < 25; index++) host.performance.recordFrame(sample(40)); });
  assert.equal(host.api.snapshot().performance, null);
  assert.equal(host.api.snapshot().runtime.errors.at(-1).source, 'performance');
  assert.deepEqual(host.api.snapshot().game, { progress: 7 });
  assert.equal(host.api.snapshot().objects[0].id, 'object:one');
  host.dispose();
  observed = host.api.snapshot().performance;
  assert.equal(observed.state, 'stopped');
  assert.ok(Object.values(observed.counts).every(value => value === 0));
  assert.equal(enabledTarget.children.length, 0);
});

test('invalid performance settings do not replace an existing host', t => {
  const { destination } = target();
  const host = createDiagnosticHost({ projectId: 'game', buildId: 'build', target: destination });
  t.after(() => host.dispose());
  for (const performance of [null, 1, 'yes', [], { sampleCapacity: 0 }, { sampleCapacity: null }]) {
    assert.throws(() => createDiagnosticHost({ projectId: 'game', buildId: 'build', target: destination, performance }));
    assert.equal(destination.__REACT_GAME_DIAGNOSTICS__, host.api);
  }
});
