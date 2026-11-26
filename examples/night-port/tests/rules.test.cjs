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

const {
  applyAction, createInitialState, getActionAvailability, getProductionDuration,
  getWorkbenchCount, isValidState, NIGHT_PORT_CONFIG: config, WORKSHOP_CONFIG: workshop,
} = game;
const initialTime = 1_000_000;

function freezeState(state) {
  if (state && typeof state === 'object') {
    for (const value of Object.values(state)) freezeState(value);
    Object.freeze(state);
  }
  return state;
}

function apply(state, action, now = initialTime) {
  const snapshot = JSON.stringify(state);
  assert.equal(getActionAvailability(state, action, now).allowed, true);
  const result = applyAction(freezeState(state), action, now);
  assert.equal(JSON.stringify(state), snapshot, 'The previous state remains unchanged.');
  assert.equal(result.ok, true, result.message);
  assert.notEqual(result.state, state);
  assert.equal(isValidState(result.state), true, 'Every successful action produces valid saveable progress.');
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
    money: 100, reputation: 0, materials: 0, goods: 0, specialGoods: 0, jobs: [], nextJobId: 1,
    upgrades: { tools: false, secondWorkbench: false }, nextErrandAt: 0,
  });
  assert.equal(getWorkbenchCount(initial), 1);
  assert.equal(getProductionDuration(initial), 20_000);
  let state = apply(initial, { type: 'buyMaterials', quantity: 2 });
  assert.equal(state.money, 80);
  assert.equal(state.materials, 2);
  state = apply(state, { type: 'startProduction' });
  assert.equal(state.materials, 0);
  assert.equal(state.jobs[0].startedAt, initialTime);
  assert.equal(state.jobs[0].completesAt, initialTime + 20_000);
  const job = state.jobs[0];
  reject(state, { type: 'collectProduction', jobId: job.id }, job.completesAt - 1);
  state = apply(state, { type: 'collectProduction', jobId: job.id }, job.completesAt);
  assert.deepEqual(state.jobs, []);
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
    now = state.jobs[0].completesAt;
    state = apply(state, { type: 'collectProduction', jobId: state.jobs[0].id }, now);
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

test('production requires its materials and holds a workbench until collection', () => {
  reject(createInitialState(), { type: 'startProduction' });
  const state = startJob();
  reject(state, { type: 'startProduction' });
  reject(state, { type: 'startProduction' }, state.jobs[0].completesAt + 1);
  reject(state, { type: 'collectProduction', jobId: 'missing-job' }, state.jobs[0].completesAt);
  reject(createInitialState(), { type: 'fulfillSmallContract' });
});

test('late completion uses the timestamp and grants cargo exactly once', () => {
  let state = startJob();
  const job = state.jobs[0];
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
  const firstId = state.jobs[0].id;
  state = apply(state, { type: 'collectProduction', jobId: firstId }, state.jobs[0].completesAt);
  state = startJob(state, initialTime);
  assert.notEqual(state.jobs[0].id, firstId);
  const readyAt = state.jobs[0].completesAt;
  reject(state, { type: 'collectProduction', jobId: firstId }, readyAt);
  state = apply(state, { type: 'collectProduction', jobId: state.jobs[0].id }, readyAt);
  assert.equal(state.goods, 2);
});

test('the large contract unlocks at exactly two reputation and spends three cargo once', () => {
  const action = { type: 'fulfillLargeContract' };
  reject({ ...createInitialState(), reputation: 1, goods: 3 }, action);
  reject({ ...createInitialState(), reputation: 2, goods: 2 }, action);
  const state = apply({ ...createInitialState(), reputation: 2, goods: 3 }, action);
  assert.equal(state.money, 220);
  assert.equal(state.reputation, 6);
  assert.equal(state.goods, 0);
  reject(state, action);
});

test('both upgrades enforce reputation and exact cost, and may only be bought once', () => {
  for (const [upgrade, reputation, cost] of [['tools', 3, 100], ['secondWorkbench', 6, 150]]) {
    const action = { type: 'buyUpgrade', upgrade };
    reject({ ...createInitialState(), reputation: reputation - 1, money: cost }, action);
    reject({ ...createInitialState(), reputation, money: cost - 1 }, action);
    const initial = { ...createInitialState(), reputation, money: cost };
    const state = apply(initial, action);
    assert.equal(state.money, 0);
    assert.equal(state.reputation, reputation);
    assert.equal(state.upgrades[upgrade], true);
    assert.equal(initial.upgrades[upgrade], false);
    reject({ ...state, money: cost }, action);
  }
  for (const upgrade of ['unknown', 'toString', '__proto__', null, undefined]) {
    reject({ ...createInitialState(), reputation: 6, money: 500 }, { type: 'buyUpgrade', upgrade });
  }
});

test('tools change new jobs to twelve seconds while a running job keeps its deadline', () => {
  let state = startJob({ ...createInitialState(), reputation: 3, money: 140 });
  const oldJob = state.jobs[0];
  state = apply(state, { type: 'buyUpgrade', upgrade: 'tools' }, initialTime + 5_000);
  assert.equal(state.jobs[0], oldJob);
  assert.equal(oldJob.completesAt, initialTime + 20_000);
  assert.equal(getProductionDuration(state), 12_000);
  reject(state, { type: 'collectProduction', jobId: oldJob.id }, initialTime + 12_000);
  state = apply(state, { type: 'collectProduction', jobId: oldJob.id }, oldJob.completesAt);
  state = startJob(state, oldJob.completesAt);
  const newJob = state.jobs[0];
  assert.equal(newJob.completesAt - newJob.startedAt, 12_000);
  reject(state, { type: 'collectProduction', jobId: newJob.id }, newJob.completesAt - 1);
  state = apply(state, { type: 'collectProduction', jobId: newJob.id }, newJob.completesAt);
  assert.equal(state.goods, 2);
});

test('the second workbench allows independent jobs and collection in either order', () => {
  let state = startJob({ ...createInitialState(), reputation: 6, money: 250 });
  const first = state.jobs[0];
  state = apply(state, { type: 'buyUpgrade', upgrade: 'secondWorkbench' });
  assert.equal(getWorkbenchCount(state), 2);
  state = startJob(state, initialTime + 1_000);
  const second = state.jobs[1];
  assert.notEqual(second.id, first.id);
  assert.equal(state.jobs[0], first);
  state = apply(state, { type: 'buyMaterials', quantity: 2 });
  reject(state, { type: 'startProduction' }, second.completesAt);
  state = apply(state, { type: 'collectProduction', jobId: second.id }, second.completesAt);
  assert.deepEqual(state.jobs, [first]);
  assert.equal(state.goods, 1);
  reject(state, { type: 'collectProduction', jobId: second.id }, second.completesAt);
  state = apply(state, { type: 'startProduction' }, second.completesAt);
  const replacement = state.jobs[1];
  assert.notEqual(replacement.id, second.id);
  state = apply(state, { type: 'collectProduction', jobId: first.id }, second.completesAt);
  assert.deepEqual(state.jobs, [replacement]);
  assert.equal(state.goods, 2);
  reject(state, { type: 'collectProduction', jobId: first.id }, replacement.completesAt);
  state = apply(state, { type: 'collectProduction', jobId: replacement.id }, replacement.completesAt);
  assert.equal(state.goods, 3);
  assert.deepEqual(state.jobs, []);
});

test('errands restore working capital with an exact twenty-second cooldown and no material cost', () => {
  let state = { ...createInitialState(), money: 0 };
  reject(state, { type: 'buyMaterials', quantity: 2 });
  state = apply(state, { type: 'runErrand' }, 0);
  assert.equal(state.money, 10);
  assert.equal(state.nextErrandAt, 20_000);
  assert.equal(state.materials, 0);
  assert.equal(state.goods, 0);
  assert.equal(state.reputation, 0);
  reject(state, { type: 'runErrand' }, 0);
  reject(state, { type: 'runErrand' }, 19_999);
  state = apply(state, { type: 'runErrand' }, 20_000);
  assert.equal(state.money, 20);
  assert.equal(state.nextErrandAt, 40_000);
  state = startJob(state, 20_000);
  assert.equal(state.money, 0);
  assert.equal(state.jobs.length, 1);
  state = apply(state, { type: 'runErrand' }, 200_000);
  assert.equal(state.money, 10, 'Offline time never grants unclaimed errand rewards.');
  assert.equal(state.nextErrandAt, 220_000);
});

test('a complete opening playthrough reaches tools, a large contract, and parallel upgraded production', () => {
  let state = createInitialState();
  let now = initialTime;
  const produceCargo = () => {
    state = startJob(state, now);
    now = state.jobs[0].completesAt;
    state = apply(state, { type: 'collectProduction', jobId: state.jobs[0].id }, now);
  };
  const earnWorkingCapital = (required) => {
    while (state.money < required) {
      now = Math.max(now, state.nextErrandAt);
      state = apply(state, { type: 'runErrand' }, now);
    }
  };
  for (let i = 0; i < 3; i++) {
    produceCargo();
    state = apply(state, { type: 'fulfillSmallContract' }, now);
  }
  state = apply(state, { type: 'buyUpgrade', upgrade: 'tools' }, now);
  assert.equal(state.money, 45);
  for (let i = 0; i < 3; i++) {
    earnWorkingCapital(20);
    const startedAt = now;
    produceCargo();
    assert.equal(now - startedAt, 12_000);
  }
  state = apply(state, { type: 'fulfillLargeContract' }, now);
  assert.equal(state.money, 125);
  assert.equal(state.reputation, 7);
  earnWorkingCapital(150);
  state = apply(state, { type: 'buyUpgrade', upgrade: 'secondWorkbench' }, now);
  assert.equal(state.money, 5);
  earnWorkingCapital(40);
  state = apply(state, { type: 'buyMaterials', quantity: 4 }, now);
  state = apply(state, { type: 'startProduction' }, now);
  state = apply(state, { type: 'startProduction' }, now);
  assert.equal(state.jobs.length, 2);
  now += 12_000;
  for (const job of state.jobs) {
    assert.equal(job.completesAt, now);
    state = apply(state, { type: 'collectProduction', jobId: job.id }, now);
  }
  assert.deepEqual(state.upgrades, { tools: true, secondWorkbench: true });
  assert.equal(state.goods, 2);
  assert.equal(state.money, 5);
  assert.deepEqual(state.jobs, []);
});

test('all resource and timestamp overflows are rejected before any cost is paid', () => {
  const max = Number.MAX_SAFE_INTEGER;
  reject({ ...createInitialState(), materials: max }, { type: 'buyMaterials', quantity: 1 });
  for (const type of ['fulfillSmallContract', 'fulfillLargeContract']) {
    reject({ ...createInitialState(), reputation: 2, goods: 3, money: max }, { type });
    reject({ ...createInitialState(), goods: 3, reputation: max }, { type });
  }
  reject({ ...createInitialState(), materials: 2 }, { type: 'startProduction' }, max);
  reject({ ...createInitialState(), materials: 2, nextJobId: max }, { type: 'startProduction' });
  reject({ ...createInitialState(), money: max }, { type: 'runErrand' });
  reject(createInitialState(), { type: 'runErrand' }, max);
  const state = startJob();
  reject({ ...state, goods: max }, { type: 'collectProduction', jobId: state.jobs[0].id }, state.jobs[0].completesAt);
});

test('invalid state, time, and unknown actions are rejected without mutation', () => {
  const buy = { type: 'buyMaterials', quantity: 1 };
  for (const now of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    reject(createInitialState(), buy, now);
  }
  for (const field of ['money', 'reputation', 'materials', 'goods', 'specialGoods', 'nextJobId', 'nextErrandAt']) {
    for (const value of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '1', null, undefined]) {
      const state = { ...createInitialState(), [field]: value };
      assert.equal(isValidState(state), false);
      reject(state, buy);
    }
  }
  reject({ ...createInitialState(), nextJobId: 0 }, buy);
  for (const state of [null, undefined, [], 1, 'state', {}]) {
    assert.equal(isValidState(state), false);
    reject(state, buy);
  }
  for (const action of [{ type: 'unknown' }, {}, [], null, undefined, 0, 'buyMaterials']) {
    reject(createInitialState(), action);
  }
  assert.equal(config.material.unitPrice, 10);
  assert.equal(config.recipe.durationMs, 20_000);
});

test('untrusted saves must have valid upgrade flags and may not exceed their workbench capacity', () => {
  for (const upgrades of [null, [], {}, { tools: true }, { secondWorkbench: true },
    { tools: 1, secondWorkbench: false }, { tools: false, secondWorkbench: 'true' }]) {
    assert.equal(isValidState({ ...createInitialState(), upgrades }), false);
  }
  for (const jobs of [undefined, null, {}, [null], new Array(1)]) {
    assert.equal(isValidState({ ...createInitialState(), jobs }), false);
  }
  const state = startJob();
  const job = state.jobs[0];
  const jobs = [job, { ...job, id: 'production-2' }];
  assert.equal(isValidState({ ...state, jobs, nextJobId: 3 }), false);
  const parallel = { ...state, jobs, nextJobId: 3, upgrades: { tools: false, secondWorkbench: true } };
  assert.equal(isValidState(parallel), true);
  assert.equal(isValidState({ ...parallel, jobs: [...jobs, { ...job, id: 'production-3' }], nextJobId: 4 }), false);
  assert.equal(isValidState({ ...parallel, jobs: [job, { ...job }] }), false);
});

test('untrusted production jobs require canonical unique IDs, recipe output, and valid fixed durations', () => {
  const state = startJob();
  const job = state.jobs[0];
  for (const id of ['', 'production-0', 'production-01', 'production--1', 'production-1.0',
    'production-1e0', 'production-1\n', 'production-2', 'production-9007199254740992', 'other-1', 1, null]) {
    assert.equal(isValidState({ ...state, jobs: [{ ...job, id }] }), false, `Reject ID ${id}`);
  }
  for (const goodsProduced of [0, 2, 0.5, '1', null, Infinity]) {
    assert.equal(isValidState({ ...state, jobs: [{ ...job, goodsProduced }] }), false);
  }
  for (const startedAt of [-1, 1.5, Infinity, '1000000']) {
    assert.equal(isValidState({ ...state, jobs: [{ ...job, startedAt }] }), false);
  }
  for (const completesAt of [-1, 1.5, Infinity, '1020000', initialTime, initialTime + 19_999, initialTime + 12_000]) {
    assert.equal(isValidState({ ...state, jobs: [{ ...job, completesAt }] }), false);
  }
  const withTools = { ...state, upgrades: { tools: true, secondWorkbench: false } };
  assert.equal(isValidState(withTools), true, 'Tools do not invalidate an older twenty-second job.');
  assert.equal(isValidState({ ...withTools, jobs: [{ ...job, completesAt: initialTime + 12_000 }] }), true);
});

test('fresh initial states do not share mutable collections or upgrade flags', () => {
  const first = createInitialState();
  const second = createInitialState();
  assert.notEqual(first.jobs, second.jobs);
  assert.notEqual(first.upgrades, second.upgrades);
  assert.deepEqual(first, second);
});

test('the second recipe costs more materials, finishes faster, and unlocks after one reputation', () => {
  const action = { type: 'startProduction', recipeId: 'specialty' };
  assert.ok(config.specialRecipe.materialCost > config.recipe.materialCost);
  assert.ok(config.specialRecipe.durationMs < config.recipe.durationMs);
  reject({ ...createInitialState(), materials: 3 }, action);
  reject({ ...createInitialState(), reputation: 1, materials: 2 }, action);
  const state = apply({ ...createInitialState(), reputation: 1, materials: 3 }, action);
  assert.equal(state.materials, 0);
  assert.deepEqual(state.jobs[0], {
    id: 'production-1', recipeId: 'specialty', startedAt: initialTime,
    completesAt: initialTime + 10_000, goodsProduced: 1,
  });
  reject(state, { type: 'collectProduction', jobId: state.jobs[0].id }, initialTime + 9_999);
  for (const recipeId of ['', 'unknown', 'toString', null, 1]) {
    reject({ ...createInitialState(), reputation: 1, materials: 3 }, { type: 'startProduction', recipeId });
  }
});

test('parallel recipes keep inventory separate and pay the new contract exactly once', () => {
  let state = {
    ...createInitialState(), reputation: 1, materials: 5,
    upgrades: { tools: false, secondWorkbench: true },
  };
  state = apply(state, { type: 'startProduction' });
  const cargo = state.jobs[0];
  assert.equal(cargo.recipeId, 'cargo', 'The legacy command still starts the original recipe.');
  state = apply(state, { type: 'startProduction', recipeId: 'specialty' });
  const lantern = state.jobs[1];
  assert.equal(state.materials, 0);
  assert.equal(cargo.completesAt, initialTime + 20_000);
  state = apply(state, { type: 'collectProduction', jobId: lantern.id }, lantern.completesAt);
  assert.equal(state.specialGoods, 1);
  assert.equal(state.goods, 0);
  assert.deepEqual(state.jobs, [cargo]);
  reject(state, { type: 'collectProduction', jobId: lantern.id }, lantern.completesAt);
  reject(state, { type: 'fulfillSmallContract' }, lantern.completesAt);
  state = apply(state, { type: 'collectProduction', jobId: cargo.id }, cargo.completesAt);
  state = apply(state, { type: 'fulfillSpecialContract' }, cargo.completesAt);
  assert.equal(state.money, 160);
  assert.equal(state.reputation, 3);
  assert.equal(state.specialGoods, 0);
  assert.equal(state.goods, 1);
  reject(state, { type: 'fulfillSpecialContract' }, cargo.completesAt);
  state = apply(state, { type: 'fulfillSmallContract' }, cargo.completesAt);
  assert.equal(state.money, 195);
  assert.equal(state.reputation, 4);
  assert.equal(state.goods, 0);
});

test('specialty upgrades only change new jobs and specialty rewards enforce their own guards', () => {
  let state = apply({ ...createInitialState(), reputation: 3, materials: 6 }, {
    type: 'startProduction', recipeId: 'specialty',
  });
  const oldJob = state.jobs[0];
  state = apply(state, { type: 'buyUpgrade', upgrade: 'tools' }, initialTime + 1_000);
  assert.equal(state.jobs[0], oldJob);
  assert.equal(getProductionDuration(state, 'specialty'), 6_000);
  assert.equal(oldJob.completesAt, initialTime + 10_000);
  reject(state, { type: 'collectProduction', jobId: oldJob.id }, initialTime + 6_000);
  state = apply(state, { type: 'collectProduction', jobId: oldJob.id }, oldJob.completesAt);
  state = apply(state, { type: 'startProduction', recipeId: 'specialty' }, oldJob.completesAt);
  assert.equal(state.jobs[0].completesAt - state.jobs[0].startedAt, 6_000);
  const max = Number.MAX_SAFE_INTEGER;
  const specialContract = { type: 'fulfillSpecialContract' };
  reject({ ...createInitialState(), specialGoods: 1 }, specialContract);
  reject({ ...createInitialState(), reputation: 1, goods: 10 }, specialContract);
  reject({ ...createInitialState(), reputation: 1, specialGoods: 1, money: max }, specialContract);
  reject({ ...createInitialState(), reputation: max, specialGoods: 1 }, specialContract);
  reject({ ...state, specialGoods: max }, {
    type: 'collectProduction', jobId: state.jobs[0].id,
  }, state.jobs[0].completesAt);
  reject({ ...createInitialState(), reputation: 1, materials: 3 }, {
    type: 'startProduction', recipeId: 'specialty',
  }, max);
});

test('alternate content runs both recipes and upgrade timing through the same rules', () => {
  let state = createInitialState(workshop);
  let time = initialTime;
  const act = (action) => {
    const previous = state;
    const snapshot = JSON.stringify(state);
    assert.equal(getActionAvailability(state, action, time, workshop).allowed, true);
    const result = applyAction(freezeState(state), action, time, workshop);
    assert.equal(result.ok, true, result.message);
    state = result.state;
    assert.equal(JSON.stringify(previous), snapshot);
    assert.equal(isValidState(state, workshop), true);
  };
  assert.equal(state.money, 90);
  act({ type: 'buyMaterials', quantity: 3 });
  assert.equal(state.money, 72);
  act({ type: 'startProduction' });
  assert.equal(state.jobs[0].goodsProduced, 2);
  assert.equal(state.jobs[0].completesAt - time, 16_000);
  assert.equal(isValidState(state), false, 'A workshop job cannot be interpreted as Night Port cargo.');
  time = state.jobs[0].completesAt;
  act({ type: 'collectProduction', jobId: state.jobs[0].id });
  assert.equal(state.goods, 2);
  act({ type: 'fulfillSmallContract' });
  assert.equal(state.money, 102);
  assert.equal(state.reputation, 1);
  act({ type: 'buyMaterials', quantity: 4 });
  act({ type: 'startProduction', recipeId: 'specialty' });
  assert.equal(state.jobs[0].completesAt - time, 8_000);
  time = state.jobs[0].completesAt;
  act({ type: 'collectProduction', jobId: state.jobs[0].id });
  act({ type: 'fulfillSpecialContract' });
  assert.equal(state.money, 132);
  assert.equal(state.reputation, 3);
  assert.equal(state.goods, 0);
  assert.equal(state.specialGoods, 0);
  act({ type: 'buyUpgrade', upgrade: 'tools' });
  assert.equal(state.money, 52);
  assert.equal(getProductionDuration(state, 'cargo', workshop), 10_000);
  assert.equal(getProductionDuration(state, 'specialty', workshop), 5_000);
  act({ type: 'runErrand' });
  assert.equal(state.money, 64);
  assert.equal(state.nextErrandAt, time + 18_000);
});

test('a workshop cost edit changes the existing loop without mutating either default content set', () => {
  const defaults = JSON.stringify([config, workshop]);
  const tuned = {
    ...workshop,
    material: { ...workshop.material, unitPrice: 5 },
    recipe: { ...workshop.recipe, materialCost: 2 },
  };
  let state = createInitialState(tuned);
  const act = (action, time = initialTime) => {
    assert.equal(getActionAvailability(state, action, time, tuned).allowed, true);
    const result = applyAction(freezeState(state), action, time, tuned);
    assert.equal(result.ok, true, result.message);
    assert.equal(isValidState(result.state, tuned), true);
    state = result.state;
  };
  act({ type: 'buyMaterials', quantity: 2 });
  assert.equal(state.money, 80);
  act({ type: 'startProduction' });
  assert.equal(state.materials, 0);
  assert.equal(state.goods, 0);
  assert.deepEqual(state.jobs[0], {
    id: 'production-1', recipeId: 'cargo', startedAt: initialTime,
    completesAt: initialTime + 16_000, goodsProduced: 2,
  });
  act({ type: 'collectProduction', jobId: 'production-1' }, initialTime + 16_000);
  act({ type: 'fulfillSmallContract' }, initialTime + 16_000);
  assert.equal(state.money, 110);
  assert.equal(state.reputation, 1);
  assert.equal(state.goods, 0);
  assert.equal(JSON.stringify([config, workshop]), defaults);
  assert.equal(workshop.material.unitPrice, 6);
  assert.equal(workshop.recipe.materialCost, 3);
  assert.equal(config.material.unitPrice, 10);
  assert.equal(config.recipe.materialCost, 2);
});

test('saved jobs require a recognized recipe and the corresponding output and fixed duration', () => {
  const state = apply({ ...createInitialState(), reputation: 1, materials: 3 }, {
    type: 'startProduction', recipeId: 'specialty',
  });
  const job = state.jobs[0];
  for (const recipeId of [undefined, null, 'other', 'cargo']) {
    assert.equal(isValidState({ ...state, jobs: [{ ...job, recipeId }] }), false);
  }
  for (const goodsProduced of [0, 2, '1']) {
    assert.equal(isValidState({ ...state, jobs: [{ ...job, goodsProduced }] }), false);
  }
  for (const duration of [6_000, 9_999, 12_000, 20_000]) {
    assert.equal(isValidState({ ...state, jobs: [{ ...job, completesAt: initialTime + duration }] }), false);
  }
  assert.equal(isValidState({ ...state, reputation: 0 }), false);
});
