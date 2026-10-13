const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const compiled = fs.mkdtempSync(path.join(os.tmpdir(), 'night-port-persistence-'));
let persistence;
let rules;
try {
  execFileSync(process.execPath, [
    require.resolve('typescript/bin/tsc'),
    path.resolve(__dirname, '../src/game/persistence.ts'),
    '--outDir', compiled,
    '--module', 'commonjs',
    '--target', 'ES2020',
    '--strict',
    '--skipLibCheck',
    '--types', 'node',
  ], { cwd: path.resolve(__dirname, '..'), stdio: 'pipe' });
  persistence = require(path.join(compiled, 'persistence.js'));
  rules = require(path.join(compiled, 'rules.js'));
} finally {
  fs.rmSync(compiled, { recursive: true, force: true });
}

const { GameSession, SAVE_KEY, SAVE_VERSION } = persistence;
const { createInitialState } = rules;
const now = 1_000_000;
const envelope = state => JSON.stringify({ version: SAVE_VERSION, state });

class MemoryStorage {
  constructor(raw = null) {
    this.raw = raw;
    this.reads = 0;
    this.writes = 0;
    this.rejectRead = false;
    this.rejectWrite = false;
  }
  getItem(key) {
    assert.equal(key, SAVE_KEY);
    this.reads++;
    if (this.rejectRead) throw new Error('Storage access denied');
    return this.raw;
  }
  setItem(key, value) {
    assert.equal(key, SAVE_KEY);
    this.writes++;
    if (this.rejectWrite) throw new Error('Quota exceeded');
    this.raw = value;
  }
}

function load(storage) {
  const session = new GameSession(() => storage);
  const result = session.load();
  assert.equal(result.ok, true, result.message);
  return session;
}

function dispatch(session, action, time = now) {
  const result = session.dispatch(action, time);
  assert.equal(result.ok, true, result.message);
  assert.equal(result.state, session.state);
  return result.state;
}

function production(storage = new MemoryStorage()) {
  const session = load(storage);
  dispatch(session, { type: 'buyMaterials', quantity: 2 });
  dispatch(session, { type: 'startProduction' });
  return { storage, session, job: session.state.jobs[0] };
}

test('first load is read-only and the first successful action creates a versioned save', () => {
  const storage = new MemoryStorage();
  const session = new GameSession(() => storage);
  const result = session.load();
  assert.equal(result.ok, true);
  assert.equal(result.source, 'new');
  assert.deepEqual(result.state, createInitialState());
  assert.equal(storage.raw, null);
  assert.equal(storage.writes, 0);
  dispatch(session, { type: 'buyMaterials', quantity: 2 });
  assert.deepEqual(JSON.parse(storage.raw), { version: 1, state: session.state });
  assert.equal(storage.writes, 1);
});

test('reload during production preserves paid resources, identity, and original timestamps', () => {
  const { storage, session, job } = production();
  const restored = load(storage);
  assert.deepEqual(restored.state, session.state);
  assert.equal(restored.state.money, 80);
  assert.equal(restored.state.materials, 0);
  assert.equal(restored.state.jobs[0].id, job.id);
  assert.equal(restored.state.jobs[0].startedAt, now);
  assert.equal(restored.state.jobs[0].completesAt, now + 20_000);
  assert.equal(restored.dispatch({ type: 'collectProduction', jobId: job.id }, job.completesAt - 1).ok, false);
  assert.equal(storage.writes, 2);
  dispatch(restored, { type: 'collectProduction', jobId: job.id }, job.completesAt + 86_400_000);
  assert.equal(restored.state.goods, 1);
});

test('reload after collection cannot collect a job twice or restore consumed materials', () => {
  const { storage, session, job } = production();
  dispatch(session, { type: 'collectProduction', jobId: job.id }, job.completesAt);
  const restored = load(storage);
  assert.equal(restored.state.jobs.length, 0);
  assert.equal(restored.state.goods, 1);
  assert.equal(restored.state.materials, 0);
  assert.equal(restored.state.money, 80);
  const writes = storage.writes;
  assert.equal(restored.dispatch({ type: 'collectProduction', jobId: job.id }, job.completesAt).ok, false);
  assert.equal(storage.writes, writes);
  assert.equal(load(storage).state.goods, 1);
});

test('reload after a contract preserves its reward and cannot pay it twice', () => {
  const { storage, session, job } = production();
  dispatch(session, { type: 'collectProduction', jobId: job.id }, job.completesAt);
  dispatch(session, { type: 'fulfillSmallContract' }, job.completesAt);
  const restored = load(storage);
  assert.equal(restored.state.money, 115);
  assert.equal(restored.state.reputation, 1);
  assert.equal(restored.state.goods, 0);
  assert.equal(restored.state.materials, 0);
  const raw = storage.raw;
  assert.equal(restored.dispatch({ type: 'fulfillSmallContract' }, job.completesAt).ok, false);
  assert.equal(storage.raw, raw);
  assert.equal(load(storage).state.money, 115);
});

test('the complete state restores both jobs, upgrades, serial number, and recovery cooldown', () => {
  const state = {
    ...createInitialState(),
    money: 42,
    reputation: 8,
    materials: 9,
    goods: 3,
    upgrades: { tools: true, secondWorkbench: true },
    nextJobId: 3,
    nextErrandAt: now + 20_000,
    jobs: [1, 2].map(id => ({
      id: `production-${id}`, startedAt: now, completesAt: now + 12_000, goodsProduced: 1,
    })),
  };
  const storage = new MemoryStorage(envelope(state));
  const session = load(storage);
  assert.deepEqual(session.state, state);
  assert.equal(storage.writes, 0);
});

test('malformed data and invalid schemas are preserved verbatim and block gameplay', () => {
  const invalidStates = [
    null,
    {},
    { ...createInitialState(), money: -1 },
    { ...createInitialState(), materials: 1.5 },
    { ...createInitialState(), reputation: '3' },
    { ...createInitialState(), jobs: null },
    { ...createInitialState(), upgrades: { tools: 'yes', secondWorkbench: false } },
    { ...createInitialState(), nextErrandAt: -1 },
    { ...createInitialState(), nextJobId: 0 },
    { ...createInitialState(), jobs: [{ id: 'bad', startedAt: now, completesAt: now - 1, goodsProduced: 1 }] },
  ];
  const rawSaves = ['{broken', '', 'null', '[]', '{}', '{"version":1}', ...invalidStates.map(envelope)];
  for (const raw of rawSaves) {
    const storage = new MemoryStorage(raw);
    const session = new GameSession(() => storage);
    const result = session.load();
    assert.equal(result.ok, false, raw);
    assert.equal(result.error.code, 'invalid-save', raw);
    assert.equal(result.error.raw, raw);
    assert.equal(session.dispatch({ type: 'buyMaterials', quantity: 1 }, now).ok, false);
    assert.equal(storage.raw, raw);
    assert.equal(storage.writes, 0);
  }
});

test('unknown versions never silently replace existing progress', () => {
  for (const version of [0, 2, '1', null]) {
    const raw = JSON.stringify({ version, state: createInitialState() });
    const storage = new MemoryStorage(raw);
    const session = new GameSession(() => storage);
    const result = session.load();
    assert.equal(result.error.code, 'unsupported-version');
    assert.equal(result.error.raw, raw);
    assert.equal(session.dispatch({ type: 'buyMaterials', quantity: 1 }, now).ok, false);
    assert.equal(storage.raw, raw);
    assert.equal(storage.writes, 0);
  }
});

test('storage getter and read exceptions are recoverable and do not create a save', () => {
  const storage = new MemoryStorage(envelope({ ...createInitialState(), money: 57 }));
  let denied = true;
  const session = new GameSession(() => {
    if (denied) throw new Error('SecurityError');
    return storage;
  });
  assert.equal(session.load().error.code, 'unavailable');
  assert.equal(session.reset().ok, false);
  assert.equal(session.dispatch({ type: 'buyMaterials', quantity: 1 }, now).ok, false);
  assert.equal(storage.writes, 0);
  denied = false;
  storage.rejectRead = true;
  assert.equal(session.load().error.code, 'unavailable');
  assert.equal(session.reset().ok, false);
  storage.rejectRead = false;
  assert.equal(session.load().ok, true);
  assert.equal(session.state.money, 57);
  assert.equal(storage.writes, 0);
});

test('a failed write leaves resources and saved content unchanged, and retry applies once', () => {
  const storage = new MemoryStorage();
  const session = load(storage);
  const before = session.state;
  storage.rejectWrite = true;
  const result = session.dispatch({ type: 'buyMaterials', quantity: 2 }, now);
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'unavailable');
  assert.equal(result.state, before);
  assert.equal(session.state, before);
  assert.equal(storage.raw, null);
  storage.rejectWrite = false;
  dispatch(session, { type: 'buyMaterials', quantity: 2 });
  assert.equal(session.state.money, 80);
  assert.equal(session.state.materials, 2);
  assert.deepEqual(load(storage).state, session.state);
});

test('storage failure during collection or reward payment cannot consume or duplicate a reward', () => {
  const { storage, session, job } = production();
  for (const action of [{ type: 'collectProduction', jobId: job.id }, { type: 'fulfillSmallContract' }]) {
    const before = session.state;
    const raw = storage.raw;
    storage.rejectWrite = true;
    assert.equal(session.dispatch(action, job.completesAt).error.code, 'unavailable');
    assert.equal(session.state, before);
    assert.equal(storage.raw, raw);
    assert.deepEqual(load(storage).state, before);
    storage.rejectWrite = false;
    dispatch(session, action, job.completesAt);
  }
  assert.equal(session.state.money, 115);
  assert.equal(session.state.goods, 0);
  assert.equal(session.state.reputation, 1);
});

test('rejected actions never access storage and read failures before writes preserve state', () => {
  const storage = new MemoryStorage();
  const session = load(storage);
  const reads = storage.reads;
  storage.rejectRead = true;
  for (const action of [{ type: 'buyMaterials', quantity: -1 }, { type: 'startProduction' }, { type: 'fulfillSmallContract' }]) {
    const result = session.dispatch(action, now);
    assert.equal(result.ok, false);
    assert.equal(result.error, undefined);
  }
  assert.equal(storage.reads, reads);
  assert.equal(storage.writes, 0);
  const state = session.state;
  assert.equal(session.dispatch({ type: 'buyMaterials', quantity: 1 }, now).error.code, 'unavailable');
  assert.equal(session.state, state);
  assert.equal(storage.writes, 0);
});

test('an already stale tab cannot overwrite a later save or reset it', () => {
  const storage = new MemoryStorage();
  const first = load(storage);
  const stale = load(storage);
  const before = stale.state;
  dispatch(first, { type: 'buyMaterials', quantity: 2 });
  const raw = storage.raw;
  const writes = storage.writes;
  const result = stale.dispatch({ type: 'buyMaterials', quantity: 1 }, now);
  assert.equal(result.error.code, 'conflict');
  assert.equal(result.error.raw, raw);
  assert.equal(result.state, before);
  assert.equal(stale.reset().error.code, 'conflict');
  assert.equal(storage.raw, raw);
  assert.equal(storage.writes, writes);
  assert.equal(stale.load().ok, true);
  dispatch(stale, { type: 'buyMaterials', quantity: 1 });
  assert.equal(stale.state.money, 70);
  assert.equal(stale.state.materials, 3);
});

test('external deletion and replacement with damaged data are detected before any write', () => {
  for (const replacement of [null, '{damaged']) {
    const { storage, session } = production();
    const before = session.state;
    const writes = storage.writes;
    storage.raw = replacement;
    assert.equal(session.dispatch({ type: 'buyMaterials', quantity: 1 }, now).error.code, 'conflict');
    assert.equal(session.state, before);
    assert.equal(storage.raw, replacement);
    assert.equal(storage.writes, writes);
  }
});

test('explicit reset replaces valid or corrupt observed progress and survives reload', () => {
  for (const raw of [null, '{damaged', '{"version":99}', envelope({ ...createInitialState(), money: 0, goods: 5 })]) {
    const storage = new MemoryStorage(raw);
    const session = new GameSession(() => storage);
    session.load();
    const result = session.reset();
    assert.equal(result.ok, true, result.message);
    assert.deepEqual(result.state, createInitialState());
    assert.equal(storage.raw, envelope(createInitialState()));
    assert.deepEqual(load(storage).state, createInitialState());
    dispatch(session, { type: 'buyMaterials', quantity: 1 });
    assert.equal(session.state.money, 90);
  }
});

test('reset requires an observed save and keeps prior progress if writing fails or the save changes', () => {
  const storage = new MemoryStorage(envelope({ ...createInitialState(), money: 27 }));
  const session = new GameSession(() => storage);
  assert.equal(session.reset().error.code, 'not-loaded');
  assert.equal(session.dispatch({ type: 'buyMaterials', quantity: 1 }, now).error.code, 'not-loaded');
  assert.equal(storage.reads, 0);
  session.load();
  const before = session.state;
  const raw = storage.raw;
  storage.rejectWrite = true;
  assert.equal(session.reset().error.code, 'unavailable');
  assert.equal(session.state, before);
  assert.equal(storage.raw, raw);
  storage.rejectWrite = false;
  storage.raw = envelope({ ...createInitialState(), money: 39 });
  const changed = storage.raw;
  assert.equal(session.reset().error.code, 'conflict');
  assert.equal(session.state, before);
  assert.equal(storage.raw, changed);
});

test('a failed reload preserves the currently displayed state and can retry without overwriting data', () => {
  const { storage, session } = production();
  const before = session.state;
  const raw = storage.raw;
  storage.raw = '{damaged';
  assert.equal(session.load().error.code, 'invalid-save');
  assert.equal(session.state, before);
  assert.equal(session.dispatch({ type: 'buyMaterials', quantity: 1 }, now).ok, false);
  assert.equal(storage.raw, '{damaged');
  storage.raw = raw;
  assert.equal(session.load().ok, true);
  assert.deepEqual(session.state, before);
});
