const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const compiled = fs.mkdtempSync(path.join(os.tmpdir(), 'night-port-persistence-'));
let persistence;
let rules;
let content;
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
  content = require(path.join(compiled, 'config.js'));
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
  assert.deepEqual(JSON.parse(storage.raw), { version: SAVE_VERSION, state: session.state });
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
      id: `production-${id}`, recipeId: 'cargo', startedAt: now, completesAt: now + 12_000, goodsProduced: 1,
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
  for (const version of [0, 3, '1', null]) {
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

test('version-1 migration is read-only and preserves both original job deadlines and rewards', () => {
  const legacy = {
    money: 47, reputation: 8, materials: 7, goods: 4, nextJobId: 8,
    upgrades: { tools: true, secondWorkbench: true }, nextErrandAt: now + 9_000,
    jobs: [
      { id: 'production-6', startedAt: now, completesAt: now + 20_000, goodsProduced: 1 },
      { id: 'production-7', startedAt: now, completesAt: now + 12_000, goodsProduced: 1 },
    ],
  };
  const raw = JSON.stringify({ version: 1, state: legacy });
  const storage = new MemoryStorage(raw);
  const session = load(storage);
  assert.equal(storage.raw, raw);
  assert.equal(storage.writes, 0);
  assert.deepEqual(session.state, {
    ...legacy, specialGoods: 0, jobs: legacy.jobs.map(job => ({ ...job, recipeId: 'cargo' })),
  });
  assert.deepEqual(load(storage).state, session.state);
  assert.equal(storage.writes, 0, 'Repeated migration never writes until an action succeeds.');
  assert.equal(session.dispatch({ type: 'collectProduction', jobId: 'production-6' }, now + 12_000).ok, false);
  dispatch(session, { type: 'collectProduction', jobId: 'production-7' }, now + 12_000);
  assert.equal(JSON.parse(storage.raw).version, 2);
  assert.equal(session.state.goods, 5);
  assert.equal(session.state.specialGoods, 0);
  assert.deepEqual(session.state.jobs[0], { ...legacy.jobs[0], recipeId: 'cargo' });
  const restored = load(storage);
  assert.equal(restored.dispatch({ type: 'collectProduction', jobId: 'production-7' }, now + 20_000).ok, false);
  dispatch(restored, { type: 'collectProduction', jobId: 'production-6' }, now + 20_000);
  assert.equal(restored.state.goods, 6);
  assert.equal(restored.state.money, 47);
  assert.equal(restored.state.nextJobId, 8);
  assert.equal(restored.state.nextErrandAt, legacy.nextErrandAt);
  assert.equal(restored.state.materials, 7);
});

test('migration does not repair invalid legacy data or fill missing fields in version 2', () => {
  const legacy = {
    money: 80, reputation: 0, materials: 0, goods: 0, nextJobId: 2,
    upgrades: { tools: false, secondWorkbench: false }, nextErrandAt: 0,
    jobs: [{ id: 'production-1', startedAt: now, completesAt: now + 20_000, goodsProduced: 1 }],
  };
  const initialLegacy = { ...legacy, jobs: [], nextJobId: 1, money: 100 };
  for (const state of [legacy, initialLegacy]) {
    const raw = JSON.stringify({ version: 1, state });
    const storage = new MemoryStorage(raw);
    const session = load(storage);
    assert.equal(session.state.specialGoods, 0);
    assert.equal(storage.raw, raw);
    assert.equal(storage.writes, 0);
  }
  const saves = [
    { version: 1, state: { ...legacy, money: -1 } },
    { version: 1, state: { ...legacy, specialGoods: -1 } },
    { version: 1, state: { ...legacy, jobs: [{ ...legacy.jobs[0], goodsProduced: 2 }] } },
    { version: 1, state: { ...legacy, jobs: [{ ...legacy.jobs[0], completesAt: now + 12_000 }] } },
    { version: 1, state: { ...legacy, jobs: [{ ...legacy.jobs[0], recipeId: 'specialty' }] } },
    { version: 2, state: legacy },
    { version: 2, state: { ...legacy, specialGoods: 0 } },
  ];
  for (const saved of saves) {
    const raw = JSON.stringify(saved);
    const storage = new MemoryStorage(raw);
    const session = new GameSession(() => storage);
    assert.equal(session.load().error.code, 'invalid-save');
    assert.equal(session.dispatch({ type: 'runErrand' }, now).ok, false);
    assert.equal(storage.raw, raw);
    assert.equal(storage.writes, 0);
  }
});

test('version-2 reload keeps specialty collection and contract payments separate and idempotent', () => {
  const storage = new MemoryStorage(envelope({
    ...createInitialState(), reputation: 1, materials: 5,
    upgrades: { tools: false, secondWorkbench: true },
  }));
  const session = load(storage);
  dispatch(session, { type: 'startProduction' });
  dispatch(session, { type: 'startProduction', recipeId: 'specialty' });
  const [cargo, lantern] = session.state.jobs;
  const restored = load(storage);
  assert.deepEqual(restored.state.jobs, [cargo, lantern]);
  assert.equal(restored.dispatch({ type: 'collectProduction', jobId: lantern.id }, now + 9_999).ok, false);
  dispatch(restored, { type: 'collectProduction', jobId: lantern.id }, now + 10_000);
  assert.equal(restored.state.goods, 0);
  assert.equal(restored.state.specialGoods, 1);
  assert.deepEqual(restored.state.jobs, [cargo]);
  const collected = load(storage);
  assert.equal(collected.dispatch({ type: 'collectProduction', jobId: lantern.id }, now + 10_000).ok, false);
  dispatch(collected, { type: 'fulfillSpecialContract' }, now + 10_000);
  const paid = load(storage);
  assert.equal(paid.state.money, 160);
  assert.equal(paid.state.reputation, 3);
  assert.equal(paid.state.specialGoods, 0);
  const writes = storage.writes;
  assert.equal(paid.dispatch({ type: 'fulfillSpecialContract' }, now + 10_000).ok, false);
  assert.equal(storage.writes, writes);
  dispatch(paid, { type: 'collectProduction', jobId: cargo.id }, now + 20_000);
  assert.equal(paid.state.goods, 1);
  assert.equal(paid.state.specialGoods, 0);
});

test('alternate content has isolated storage, state validation, and reset through the same session', () => {
  const values = new Map();
  const storage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
  const harbor = new GameSession(() => storage);
  const workshop = new GameSession(() => storage, content.WORKSHOP_CONFIG);
  assert.equal(harbor.load().ok, true);
  assert.equal(workshop.load().ok, true);
  assert.notEqual(harbor.saveKey, workshop.saveKey);
  assert.equal(workshop.content, content.WORKSHOP_CONFIG);
  assert.equal(workshop.state.money, 90);
  dispatch(harbor, { type: 'buyMaterials', quantity: 2 });
  dispatch(harbor, { type: 'startProduction' });
  dispatch(workshop, { type: 'buyMaterials', quantity: 3 });
  dispatch(workshop, { type: 'startProduction' });
  assert.equal(workshop.state.money, 72);
  assert.equal(workshop.state.jobs[0].goodsProduced, 2);
  assert.equal(workshop.state.jobs[0].completesAt, now + 16_000);
  const harborRaw = values.get(harbor.saveKey);
  const restoredWorkshop = new GameSession(() => storage, content.WORKSHOP_CONFIG);
  assert.equal(restoredWorkshop.load().ok, true);
  dispatch(restoredWorkshop, { type: 'collectProduction', jobId: 'production-1' }, now + 16_000);
  dispatch(restoredWorkshop, { type: 'fulfillSmallContract' }, now + 16_000);
  assert.equal(restoredWorkshop.state.money, 102);
  assert.equal(restoredWorkshop.reset().ok, true);
  assert.deepEqual(restoredWorkshop.state, createInitialState(content.WORKSHOP_CONFIG));
  assert.equal(values.get(harbor.saveKey), harborRaw);
  assert.equal(new GameSession(() => storage).load().ok, true);
  const workshopKey = restoredWorkshop.saveKey;
  values.set(workshopKey, harborRaw);
  const misplaced = new GameSession(() => storage, content.WORKSHOP_CONFIG);
  assert.equal(misplaced.load().error.code, 'invalid-save', 'A cargo job must match the selected content.');
  assert.equal(values.get(workshopKey), harborRaw);
});

test('a cost-only workshop edit preserves paid jobs on load and applies new costs only to later actions', () => {
  const original = content.WORKSHOP_CONFIG;
  const tuned = {
    ...original,
    material: { ...original.material, unitPrice: 5 },
    recipe: { ...original.recipe, materialCost: 2 },
  };
  let raw = null;
  let writes = 0;
  const storage = {
    getItem: key => { assert.equal(key, original.saveKey); return raw; },
    setItem: (key, value) => { assert.equal(key, original.saveKey); raw = value; writes++; },
  };
  const before = new GameSession(() => storage, original);
  assert.equal(before.load().ok, true);
  dispatch(before, { type: 'buyMaterials', quantity: 3 });
  dispatch(before, { type: 'startProduction' });
  const paid = before.state;
  const paidRaw = raw;
  const paidWrites = writes;
  assert.equal(paid.money, 72);
  assert.equal(paid.materials, 0);
  const after = new GameSession(() => storage, tuned);
  assert.equal(after.load().source, 'saved');
  assert.deepEqual(after.state, paid, 'Loading does not refund or reinterpret paid work.');
  assert.equal(raw, paidRaw);
  assert.equal(writes, paidWrites, 'Loading remains read-only.');
  const job = after.state.jobs[0];
  assert.deepEqual(job, {
    id: 'production-1', recipeId: 'cargo', startedAt: now,
    completesAt: now + 16_000, goodsProduced: 2,
  });
  assert.equal(after.dispatch({ type: 'collectProduction', jobId: job.id }, job.completesAt - 1).ok, false);
  assert.equal(raw, paidRaw);
  dispatch(after, { type: 'collectProduction', jobId: job.id }, job.completesAt);
  const collectedRaw = raw;
  assert.equal(after.dispatch({ type: 'collectProduction', jobId: job.id }, job.completesAt).ok, false);
  assert.equal(raw, collectedRaw);
  dispatch(after, { type: 'fulfillSmallContract' }, job.completesAt);
  assert.equal(after.state.money, 102);
  dispatch(after, { type: 'buyMaterials', quantity: 2 }, job.completesAt);
  assert.equal(after.state.money, 92);
  dispatch(after, { type: 'startProduction' }, job.completesAt);
  assert.equal(after.state.materials, 0);
  assert.deepEqual(after.state.jobs[0], {
    id: 'production-2', recipeId: 'cargo', startedAt: job.completesAt,
    completesAt: job.completesAt + 16_000, goodsProduced: 2,
  });
  assert.equal(JSON.parse(raw).version, SAVE_VERSION);
});

test('changing workshop duration or output rejects a pending save without overwriting it', () => {
  const original = content.WORKSHOP_CONFIG;
  let state = rules.createInitialState(original);
  state = rules.applyAction(state, { type: 'buyMaterials', quantity: 3 }, now, original).state;
  state = rules.applyAction(state, { type: 'startProduction' }, now, original).state;
  const raw = envelope(state);
  for (const recipe of [
    { ...original.recipe, durationMs: 12_000 },
    { ...original.recipe, goodsProduced: 3 },
  ]) {
    let writes = 0;
    const storage = { getItem: () => raw, setItem: () => { writes++; } };
    const session = new GameSession(() => storage, { ...original, recipe });
    const result = session.load();
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'invalid-save');
    assert.equal(result.error.raw, raw);
    assert.equal(writes, 0);
  }
});

test('read-only session diagnostics report storage failures and clear after successful recovery', () => {
  const storage = new MemoryStorage();
  const session = new GameSession(() => storage);
  assert.deepEqual(session.status, { loaded: false });
  session.load();
  assert.deepEqual(session.status, { loaded: true });
  storage.rejectWrite = true;
  session.dispatch({ type: 'buyMaterials', quantity: 2 }, now);
  assert.equal(session.status.loaded, true, 'A write failure permits a safe retry.');
  assert.equal(session.status.error.code, 'unavailable');
  const status = session.status;
  status.loaded = false;
  status.error.code = 'changed';
  assert.equal(session.status.loaded, true);
  assert.equal(session.status.error.code, 'unavailable');
  storage.rejectWrite = false;
  dispatch(session, { type: 'buyMaterials', quantity: 2 });
  assert.deepEqual(session.status, { loaded: true });
  storage.rejectRead = true;
  session.dispatch({ type: 'buyMaterials', quantity: 1 }, now);
  assert.equal(session.status.error.code, 'unavailable');
  session.load();
  assert.equal(session.status.loaded, false);
  storage.rejectRead = false;
  assert.equal(session.load().ok, true);
  assert.deepEqual(session.status, { loaded: true });
});
