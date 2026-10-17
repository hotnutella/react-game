const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const packagePath = require.resolve(process.env.REACT_GAME_PACKAGE || '../dist');
const packageRoot = path.resolve(path.dirname(packagePath), '..');
const { DiagnosticObjectRegistry } = require(path.join(packageRoot, 'dist/diagnostics/objects'));
const { createDiagnosticHost } = require(path.join(packageRoot, 'dist/diagnostics'));

function input(id = 'bench:primary', properties = { ready: false }) {
  return { id, kind: 'workbench', label: 'Primary workbench', properties, source: { file: 'src/Harbor.tsx', line: 42 } };
}
function details(value) { const { id, ...rest } = value; return rest; }
function reference(value) { return { id: value.id, registrationId: value.registrationId }; }
function register(registry, value = input()) {
  const result = registry.register(value);
  assert.equal(result.ok, true, result.message);
  return result.registration;
}

test('semantic registry returns sorted detached metadata and selected context tracks updates', () => {
  let changes = 0;
  const registry = new DiagnosticObjectRegistry('session-a', () => { changes++; });
  const supplied = input('bench:second', { job: { id: 'job-1', ready: false } });
  const second = register(registry, supplied);
  register(registry, input('bench:first'));
  supplied.properties.job.id = 'caller-change';
  supplied.source.line = 1;
  let snapshot = registry.snapshot();
  assert.deepEqual(snapshot.objects.map(object => object.id), ['bench:first', 'bench:second']);
  assert.equal(snapshot.objects[1].properties.job.id, 'job-1');
  assert.equal(snapshot.objects[1].source.line, 42);
  assert.equal(snapshot.selection, null);
  assert.deepEqual(registry.select(reference(second)), { ok: true });
  snapshot = registry.snapshot();
  assert.equal(snapshot.selection.id, 'bench:second');
  snapshot.objects[1].properties.job.id = 'changed-copy';
  snapshot.selection.source.line = 99;
  assert.equal(registry.snapshot().selection.properties.job.id, 'job-1');
  assert.equal(registry.snapshot().selection.source.line, 42);
  assert.deepEqual(second.update(details(input('ignored', { job: { id: 'job-1', ready: true } }))), { ok: true });
  snapshot = registry.snapshot();
  assert.equal(snapshot.selection.registrationId, second.registrationId);
  assert.equal(snapshot.selection.properties.job.ready, true);
  assert.equal(snapshot.selection.id, 'bench:second');
  assert.deepEqual(registry.select(null), { ok: true });
  assert.equal(registry.snapshot().selection, null);
  assert.ok(changes >= 5);
});

test('duplicates and invalid updates preserve original metadata and owner cleanup cannot remove replacements', () => {
  const errors = [];
  const registry = new DiagnosticObjectRegistry('session-a', () => {}, message => errors.push(message));
  const original = register(registry);
  assert.equal(registry.register(input('bench:primary', { replacement: true })).reason, 'duplicate-id');
  assert.deepEqual(registry.snapshot().objects[0].properties, { ready: false });
  registry.select(reference(original));
  assert.equal(original.update({ ...details(input()), properties: { invalid: Infinity } }).reason, 'invalid-object');
  assert.deepEqual(registry.snapshot().selection.properties, { ready: false });
  assert.equal(original.update({ ...details(input()), id: 'new-id' }).reason, 'invalid-object');
  original.dispose();
  assert.equal(registry.snapshot().selection, null);
  assert.equal(registry.select(reference(original)).reason, 'not-found');
  const replacement = register(registry);
  assert.notEqual(replacement.registrationId, original.registrationId);
  original.dispose();
  assert.equal(registry.snapshot().objects.length, 1);
  assert.equal(original.update(details(input())).reason, 'stale-registration');
  assert.equal(registry.select(reference(original)).reason, 'stale-registration');
  assert.deepEqual(registry.select(reference(replacement)), { ok: true });
  assert.ok(errors.some(error => /already registered/.test(error)));
  assert.ok(errors.some(error => /no longer current/.test(error)));
  registry.dispose();
  registry.dispose();
  replacement.dispose();
  assert.deepEqual(registry.snapshot(), { objects: [], selection: null });
  assert.equal(registry.select(reference(replacement)).reason, 'disposed');
  assert.equal(replacement.update(details(input())).reason, 'disposed');
  assert.equal(registry.register(input()).reason, 'disposed');
});

test('object metadata rejects unsafe hints, unbounded properties, getters and malformed selectors', () => {
  const registry = new DiagnosticObjectRegistry('session-a');
  const before = registry.snapshot();
  for (const invalid of [null, [], {}, { ...input(), id: '123' }, { ...input(), id: 'x'.repeat(129) },
    { ...input(), kind: '' }, { ...input(), label: '' }, { ...input(), label: 'line\nbreak' },
    { ...input(), properties: '🪴'.repeat(2100) }, { ...input(), properties: undefined },
    { ...input(), extra: 'ignored?' }]) {
    assert.equal(registry.register(invalid).reason, 'invalid-object');
    assert.deepEqual(registry.snapshot(), before);
  }
  for (const file of ['/absolute.tsx', '../secret.tsx', 'src/../file.tsx', 'src//file.tsx', 'src/./file.tsx',
    'C:/file.tsx', 'src\\file.tsx', 'https://example.com/file', 'src/file.tsx?line=1', 'src/file.tsx ', 'src/file.tsx.']) {
    assert.equal(registry.register({ ...input(), source: { file } }).reason, 'invalid-object', file);
  }
  for (const line of [0, -1, 1.1, Infinity, '1']) {
    assert.equal(registry.register({ ...input(), source: { file: 'src/file.tsx', line } }).reason, 'invalid-object');
  }
  let reads = 0;
  const getter = { ...input() };
  Object.defineProperty(getter, 'properties', { enumerable: true, get() { reads++; return {}; } });
  assert.equal(registry.register(getter).reason, 'invalid-object');
  assert.equal(reads, 0);
  assert.equal(registry.register(new Proxy({}, { getPrototypeOf() { throw null; } })).reason, 'invalid-object');
  const valid = register(registry, { ...input(), source: { file: 'src/Harbor.tsx' }, properties: 'x'.repeat(8190) });
  assert.equal(registry.snapshot().objects[0].properties.length, 8190, 'JSON quotes count toward the exact 8 KiB bound.');
  assert.equal(valid.update({ ...details(input()), properties: 'x'.repeat(8191) }).reason, 'invalid-object');
  for (const selection of [undefined, [], {}, { id: valid.id }, { id: valid.id, registrationId: '' },
    { ...reference(valid), callback: () => {} }, new Proxy({}, { getPrototypeOf() { throw 'invalid'; } })]) {
    assert.equal(registry.select(selection).reason, 'invalid-selection');
  }
  assert.equal(registry.snapshot().selection, null);
});

test('registry caps live entries while released capacity can be reused without reviving stale tokens', () => {
  const registry = new DiagnosticObjectRegistry('session-a');
  const registrations = Array.from({ length: 128 }, (_, index) => register(registry, input(`object:${index}`)));
  assert.equal(registry.register(input('object:overflow')).reason, 'capacity');
  const previous = registrations[10];
  previous.dispose();
  const replacement = register(registry, input('object:10'));
  assert.notEqual(replacement.registrationId, previous.registrationId);
  assert.equal(registry.snapshot().objects.length, 128);
  assert.equal(registry.select(reference(previous)).reason, 'stale-registration');
});

test('host selection changes only diagnostic context, publishes errors and expires on root restart', t => {
  const children = [];
  const destination = { document: {
    body: { appendChild(node) { children.push(node); } },
    createElement() { return { textContent: '', remove() { const index = children.indexOf(this); if (index >= 0) children.splice(index, 1); } }; },
  } };
  const host = createDiagnosticHost({ projectId: 'game', buildId: 'build-a', target: destination });
  t.after(() => host.dispose());
  const game = { credits: 100, selectedLocation: 'pier' };
  host.setSnapshotProvider(() => game);
  const registered = host.registerObject(input());
  assert.equal(registered.ok, true);
  const registration = registered.registration;
  const staleReference = reference(registration);
  assert.deepEqual(Object.keys(host.api), ['snapshot', 'selectObject']);
  assert.ok(Object.isFrozen(host.api));
  assert.deepEqual(host.api.selectObject(staleReference), { ok: true });
  assert.deepEqual(game, { credits: 100, selectedLocation: 'pier' });
  assert.deepEqual(host.api.snapshot().game, game);
  assert.equal(JSON.parse(children[0].textContent).selection.id, registration.id);
  assert.equal(host.registerObject(input()).reason, 'duplicate-id');
  assert.equal(host.api.snapshot().runtime.errors.at(-1).source, 'objects');
  registration.update(details(input('ignored', { ready: true })));
  assert.equal(JSON.parse(children[0].textContent).selection.properties.ready, true);
  const restarted = createDiagnosticHost({ projectId: 'game', buildId: 'build-a', target: destination });
  t.after(() => restarted.dispose());
  const fresh = restarted.registerObject(input());
  assert.equal(fresh.ok, true);
  assert.notEqual(fresh.registration.registrationId, registration.registrationId);
  assert.equal(restarted.api.selectObject(staleReference).reason, 'stale-registration');
  assert.equal(host.api.selectObject(staleReference).reason, 'disposed');
  assert.deepEqual(host.api.snapshot().objects, []);
  assert.equal(host.api.snapshot().selection, null);
  registration.dispose();
  host.dispose();
  assert.equal(restarted.api.snapshot().objects.length, 1);
  restarted.dispose();
  assert.equal(children.length, 0);
  assert.equal('__REACT_GAME_DIAGNOSTICS__' in destination, false);
});


test('unchanged metadata updates preserve the token without republishing the full diagnostic snapshot', () => {
  let changes = 0;
  const registry = new DiagnosticObjectRegistry('session-a', () => { changes++; });
  const registration = register(registry);
  const before = changes;
  for (let index = 0; index < 100; index++) assert.deepEqual(registration.update(details(input())), { ok: true });
  assert.equal(changes, before);
  assert.equal(registry.snapshot().objects[0].registrationId, registration.registrationId);
  registration.update({ ...details(input()), label: 'Changed label' });
  assert.equal(changes, before + 1);
});
