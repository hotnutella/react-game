const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

// Compile the same source that webpack includes, using the app's own TypeScript dependency.
const compiled = fs.mkdtempSync(path.join(os.tmpdir(), 'night-port-rules-'));
let game;
try {
  execFileSync(process.execPath, [
    require.resolve('typescript/bin/tsc'),
    path.resolve(__dirname, '../src/game/index.ts'),
    '--outDir', compiled,
    '--module', 'commonjs',
    '--target', 'ES2020',
    '--strict',
    '--skipLibCheck',
    '--types', 'node',
  ], { cwd: path.resolve(__dirname, '..'), stdio: 'pipe' });
  game = require(path.join(compiled, 'index.js'));
} finally {
  fs.rmSync(compiled, { recursive: true, force: true });
}

const { applyAction, createInitialState, getActionAvailability, NIGHT_PORT_CONFIG: config } = game;
const initialTime = 1_000_000;

function freezeState(state) {
  if (state.production) Object.freeze(state.production);
  return Object.freeze(state);
}

function apply(state, action, now = initialTime) {
  const snapshot = JSON.stringify(state);
  const result = applyAction(freezeState(state), action, now);
  assert.equal(JSON.stringify(state), snapshot, 'The previous state remains unchanged.');
  assert.equal(result.ok, true, result.message);
  assert.notEqual(result.state, state);
  return result.state;
}

function reject(state, action, now = initialTime) {
  const snapshot = JSON.stringify(state);
  const availability = getActionAvailability(state, action, now);
  const result = applyAction(freezeState(state), action, now);
  assert.equal(availability.allowed, false);
  assert.ok(availability.reason);
  assert.equal(result.ok, false);
  assert.equal(result.message, availability.reason);
  assert.equal(result.state, state, 'A rejected action returns exactly the original state.');
  assert.equal(JSON.stringify(state), snapshot);
}

function startJob(state = createInitialState(), now = initialTime) {
  state = apply(state, { type: 'buyMaterials', quantity: 2 }, now);
  return apply(state, { type: 'startProduction' }, now);
}

test('the small-contract loop earns 15 credits and one reputation', () => {
  const initial = createInitialState();
  assert.deepEqual(initial, {
    money: 100, reputation: 0, materials: 0, goods: 0, production: null, nextJobId: 1,
  });
  let state = apply(initial, { type: 'buyMaterials', quantity: 2 });
  assert.equal(state.money, 80);
  assert.equal(state.materials, 2);
  state = apply(state, { type: 'startProduction' });
  assert.equal(state.materials, 0);
  assert.equal(state.production.startedAt, initialTime);
  assert.equal(state.production.completesAt, initialTime + 20_000);
  const job = state.production;
  reject(state, { type: 'collectProduction', jobId: job.id }, job.completesAt - 1);
  state = apply(state, { type: 'collectProduction', jobId: job.id }, job.completesAt);
  assert.equal(state.production, null);
  assert.equal(state.goods, 1);
  state = apply(state, { type: 'fulfillSmallContract' }, job.completesAt);
  assert.equal(state.money, 115);
  assert.equal(state.reputation, 1);
  assert.equal(state.goods, 0);
});

test('three complete contracts produce the agreed opening balance', () => {
  let state = createInitialState();
  let now = initialTime;
  for (let i = 0; i < 3; i++) {
    state = startJob(state, now);
    now = state.production.completesAt;
    state = apply(state, { type: 'collectProduction', jobId: state.production.id }, now);
    state = apply(state, { type: 'fulfillSmallContract' }, now);
  }
  assert.equal(now - initialTime, 60_000);
  assert.equal(state.money, 145);
  assert.equal(state.reputation, 3);
  assert.equal(state.materials, 0);
  assert.equal(state.goods, 0);
});

test('purchases require positive safe integers and sufficient credits', () => {
  const state = createInitialState();
  for (const quantity of [0, -1, 1.5, NaN, Infinity, '2', undefined, Number.MAX_SAFE_INTEGER]) {
    reject(state, { type: 'buyMaterials', quantity });
  }
  reject(state, { type: 'buyMaterials', quantity: 11 });
  const spent = apply(state, { type: 'buyMaterials', quantity: 10 });
  assert.equal(spent.money, 0);
  assert.equal(spent.materials, 10);
  reject(spent, { type: 'buyMaterials', quantity: 1 });
});

test('production requires its materials and holds one slot until collection', () => {
  reject(createInitialState(), { type: 'startProduction' });
  const state = startJob();
  reject(state, { type: 'startProduction' });
  reject(state, { type: 'startProduction' }, state.production.completesAt + 1);
  reject(state, { type: 'collectProduction', jobId: 'missing-job' }, state.production.completesAt);
  reject(createInitialState(), { type: 'fulfillSmallContract' });
});

test('late completion uses the timestamp and grants cargo exactly once', () => {
  let state = startJob();
  const job = state.production;
  const later = job.completesAt + 86_400_000;
  state = apply(state, { type: 'collectProduction', jobId: job.id }, later);
  reject(state, { type: 'collectProduction', jobId: job.id }, later);
  assert.equal(state.goods, 1, 'Waiting longer never produces additional cargo.');
  state = apply(state, { type: 'fulfillSmallContract' }, later);
  reject(state, { type: 'fulfillSmallContract' }, later);
  assert.equal(state.money, 115);
});

test('stale collection actions cannot collect a later job, even at the same start timestamp', () => {
  let state = startJob();
  const firstId = state.production.id;
  state = apply(state, { type: 'collectProduction', jobId: firstId }, state.production.completesAt);
  state = startJob(state, initialTime);
  assert.notEqual(state.production.id, firstId);
  const readyAt = state.production.completesAt;
  reject(state, { type: 'collectProduction', jobId: firstId }, readyAt);
  state = apply(state, { type: 'collectProduction', jobId: state.production.id }, readyAt);
  assert.equal(state.goods, 2);
});

test('all resource and timestamp overflows are rejected before any cost is paid', () => {
  const max = Number.MAX_SAFE_INTEGER;
  reject({ ...createInitialState(), materials: max }, { type: 'buyMaterials', quantity: 1 });
  reject({ ...createInitialState(), goods: 1, money: max }, { type: 'fulfillSmallContract' });
  reject({ ...createInitialState(), goods: 1, reputation: max }, { type: 'fulfillSmallContract' });
  reject({ ...createInitialState(), materials: 2 }, { type: 'startProduction' }, max);
  reject({ ...createInitialState(), materials: 2, nextJobId: max }, { type: 'startProduction' });
  const state = startJob();
  reject({ ...state, goods: max }, { type: 'collectProduction', jobId: state.production.id }, state.production.completesAt);
});

test('invalid state, time, and unknown actions are rejected without mutation', () => {
  const buy = { type: 'buyMaterials', quantity: 1 };
  for (const now of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    reject(createInitialState(), buy, now);
  }
  for (const field of ['money', 'reputation', 'materials', 'goods', 'nextJobId']) {
    reject({ ...createInitialState(), [field]: -1 }, buy);
  }
  reject(createInitialState(), { type: 'unknown' });
  reject(createInitialState(), null);
  assert.equal(config.material.unitPrice, 10);
  assert.equal(config.recipe.durationMs, 20_000);
});
