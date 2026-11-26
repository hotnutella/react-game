const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('typescript');

/**
 * AI discovery: `react-game create` points to src/garden.config.ts. In that
 * generated project, import createProgressionRecipe from './recipes/progression'.
 * Its repository source is templates/starter/src/recipes/progression.ts below.
 * Fit requires finite integer progression (goal 1..6), immediate unit steps,
 * optional unit-cost charges/refills (capacity 1..9), and a fresh-round reset.
 * Night Port instead owns its rules in examples/night-port/src/game/rules.ts
 * and saved-session reset in persistence.ts. These tests import those exact
 * modules; they do not copy reducers or connect either game's runtime to the
 * other. The counterexamples describe why the unchanged recipe is not a direct
 * replacement. They do not claim that a separately designed adapter is impossible.
 */
const root = path.resolve(__dirname, '..');
const compiled = fs.mkdtempSync(path.join(os.tmpdir(), 'react-game-reuse-boundary-'));
after(() => fs.rmSync(compiled, { recursive: true, force: true }));

// Follow the existing source-test transpilation pattern without requiring dist.
for (const relative of [
  'templates/starter/src/recipes/progression.ts',
  'templates/starter/src/garden.config.ts',
  'examples/night-port/src/game/config.ts',
  'examples/night-port/src/game/rules.ts',
  'examples/night-port/src/game/persistence.ts',
]) {
  const output = ts.transpileModule(fs.readFileSync(path.join(root, relative), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const target = path.join(compiled, relative.replace(/\.ts$/, '.js'));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, output);
}

const { createProgressionRecipe } = require(path.join(compiled, 'templates/starter/src/recipes/progression.js'));
const { gardenRecipeConfig } = require(path.join(compiled, 'templates/starter/src/garden.config.js'));
const { NIGHT_PORT_CONFIG: portConfig } = require(path.join(compiled, 'examples/night-port/src/game/config.js'));
const { applyAction, createInitialState, isValidState } = require(path.join(compiled, 'examples/night-port/src/game/rules.js'));
const { GameSession, SAVE_VERSION } = require(path.join(compiled, 'examples/night-port/src/game/persistence.js'));

function portAction(state, action, now) {
  const result = applyAction(state, action, now);
  assert.equal(result.ok, true, result.message);
  assert.equal(isValidState(result.state), true);
  return result.state;
}

test('garden refill is capped and free; existing material purchases spend credits and can exceed nine', () => {
  assert.deepEqual(gardenRecipeConfig, { goal: 6, chargeCapacity: null });
  const defaultGarden = createProgressionRecipe(gardenRecipeConfig);
  assert.deepEqual(defaultGarden.initialState(), { progress: 0, charges: null });
  assert.deepEqual(defaultGarden.reduce(defaultGarden.initialState(), 'pulse'), { progress: 1, charges: null });
  assert.equal(defaultGarden.canGather(defaultGarden.initialState()), false);

  const chargedGarden = createProgressionRecipe({ goal: 6, chargeCapacity: 3 });
  const full = chargedGarden.initialState();
  assert.deepEqual(full, { progress: 0, charges: 3 });
  assert.equal(chargedGarden.reduce(full, 'gather'), full);
  const spent = chargedGarden.reduce(full, 'pulse');
  assert.deepEqual(spent, { progress: 1, charges: 2 });
  assert.deepEqual(chargedGarden.reduce(spent, 'gather'), { progress: 1, charges: 3 });

  const initialPort = createInitialState();
  assert.equal(initialPort.materials, 0);
  let port = portAction(initialPort, { type: 'buyMaterials', quantity: 4 }, 0);
  assert.equal(port.materials, 4);
  assert.equal(port.money, initialPort.money - 4 * portConfig.material.unitPrice);
  port = portAction(port, { type: 'buyMaterials', quantity: 6 }, 0);
  assert.equal(port.materials, 10, 'Existing purchases are not capped at the recipe maximum of nine.');
  assert.equal(port.money, 0);
  const unaffordable = applyAction(port, { type: 'buyMaterials', quantity: 1 }, 0);
  assert.equal(unaffordable.ok, false);
  assert.equal(unaffordable.state, port, 'An unpaid purchase cannot refill materials.');
  assert.throws(() => createProgressionRecipe({ goal: 6, chargeCapacity: 10 }), /capacity/i);
});

test('garden pulses advance immediately; existing production separates cost, deadline and collection', () => {
  const garden = createProgressionRecipe({ goal: 6, chargeCapacity: 3 });
  assert.deepEqual(garden.reduce(garden.initialState(), 'pulse'), { progress: 1, charges: 2 });

  const startedAt = 10_000;
  let port = portAction(createInitialState(), { type: 'buyMaterials', quantity: 2 }, startedAt);
  port = portAction(port, { type: 'startProduction' }, startedAt);
  assert.equal(port.materials, 0, 'Starting the existing cargo recipe spends two materials.');
  assert.equal(port.goods, 0, 'Paying for production does not immediately award progress as cargo.');
  assert.equal(port.jobs.length, 1);
  const job = port.jobs[0];
  assert.equal(job.completesAt, startedAt + portConfig.recipe.durationMs);
  const early = applyAction(port, { type: 'collectProduction', jobId: job.id }, job.completesAt - 1);
  assert.equal(early.ok, false);
  assert.equal(early.state, port);
  port = portAction(port, { type: 'collectProduction', jobId: job.id }, job.completesAt);
  assert.equal(port.goods, 1);
  assert.deepEqual(port.jobs, []);
  assert.equal(applyAction(port, { type: 'collectProduction', jobId: job.id }, job.completesAt).ok, false);
});

test('garden completion stops progression; existing contracts remain repeatable beyond six deliveries', () => {
  const garden = createProgressionRecipe(gardenRecipeConfig);
  let gardenState = garden.initialState();
  let port = createInitialState();
  let now = 0;
  for (let deliveries = 1; deliveries <= 7; deliveries++) {
    port = portAction(port, { type: 'buyMaterials', quantity: portConfig.recipe.materialCost }, now);
    port = portAction(port, { type: 'startProduction' }, now);
    const job = port.jobs[0];
    now = job.completesAt;
    port = portAction(port, { type: 'collectProduction', jobId: job.id }, now);
    port = portAction(port, { type: 'fulfillSmallContract' }, now);
    assert.equal(port.goods, 0, 'Each delivery consumes its inventory rather than filling a permanent goal.');
    assert.equal(port.reputation, deliveries * portConfig.smallContract.reputationReward);
    gardenState = garden.reduce(gardenState, 'pulse');
  }
  assert.deepEqual(gardenState, { progress: 6, charges: null });
  assert.equal(garden.isComplete(gardenState), true);
  assert.equal(garden.reduce(gardenState, 'pulse'), gardenState);
  assert.equal(port.reputation, 7);
  assert.equal(port.money, portConfig.initialResources.money + 7 * (
    portConfig.smallContract.moneyReward - portConfig.recipe.materialCost * portConfig.material.unitPrice
  ));
});

test('garden reset creates a fresh round; harbor reset requires successful persistence before exposing new state', () => {
  const garden = createProgressionRecipe({ goal: 6, chargeCapacity: 3 });
  const spent = garden.reduce(garden.initialState(), 'pulse');
  assert.deepEqual(garden.reduce(spent, 'reset'), { progress: 0, charges: 3 });

  // A private in-memory store exercises the real session; no browser save is used.
  const saved = new Map();
  let rejectWrites = false;
  const storage = {
    getItem: key => saved.get(key) ?? null,
    setItem(key, value) {
      if (rejectWrites) throw new Error('Synthetic storage write failure');
      saved.set(key, value);
    },
  };
  const session = new GameSession(() => storage);
  assert.equal(session.load().ok, true);
  assert.equal(session.dispatch({ type: 'buyMaterials', quantity: 2 }, 0).ok, true);
  assert.equal(session.dispatch({ type: 'startProduction' }, 0).ok, true);
  const previous = session.state;
  const previousSave = saved.get(portConfig.saveKey);
  assert.equal(previous.jobs.length, 1);
  rejectWrites = true;
  const refusedReset = session.reset();
  assert.equal(refusedReset.ok, false);
  assert.equal(refusedReset.error.code, 'unavailable');
  assert.equal(session.state, previous);
  assert.equal(saved.get(portConfig.saveKey), previousSave);
  rejectWrites = false;
  const reset = session.reset();
  assert.equal(reset.ok, true);
  assert.deepEqual(reset.state, createInitialState());
  assert.deepEqual(JSON.parse(saved.get(portConfig.saveKey)), { version: SAVE_VERSION, state: reset.state });
  assert.equal(reset.state.materials, 0, 'A harbor reset restores its initial empty material inventory.');
  assert.equal(reset.state.money, 100);
  assert.deepEqual(reset.state.jobs, []);
});
