const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('typescript');

const packageRoot = path.resolve(path.dirname(require.resolve(process.env.REACT_GAME_PACKAGE || '../dist')), '..');
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'react-game-starter-recipe-'));
after(() => fs.rmSync(directory, { recursive: true, force: true }));
const compiled = ts.transpileModule(fs.readFileSync(path.join(packageRoot, 'templates/starter/src/recipes/progression.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
});
fs.writeFileSync(path.join(directory, 'progression.cjs'), compiled.outputText);
const { createProgressionRecipe } = require(path.join(directory, 'progression.cjs'));

function play(recipe, state, actions) {
  return actions.reduce(recipe.reduce, state);
}

test('the default unlimited recipe preserves six pulses, completion and reset without a resource', () => {
  const recipe = createProgressionRecipe({ goal: 6, chargeCapacity: null });
  let state = Object.freeze(recipe.initialState());
  assert.deepEqual(state, { progress: 0, charges: null });
  assert.equal(recipe.canGather(state), false);
  assert.equal(recipe.reduce(state, 'gather'), state);
  for (let progress = 1; progress <= 6; progress++) {
    assert.equal(recipe.canPulse(state), true);
    state = recipe.reduce(Object.freeze(state), 'pulse');
    assert.deepEqual(state, { progress, charges: null });
    assert.equal(recipe.isComplete(state), progress === 6);
  }
  assert.equal(recipe.canPulse(state), false);
  assert.equal(recipe.reduce(state, 'pulse'), state);
  assert.deepEqual(recipe.reduce(state, 'reset'), { progress: 0, charges: null });
});

for (const config of [{ goal: 6, chargeCapacity: 3 }, { goal: 4, chargeCapacity: 2 }]) {
  test(`one recipe supports goal ${config.goal} with capacity ${config.chargeCapacity}`, () => {
    const recipe = createProgressionRecipe(config);
    const initial = Object.freeze(recipe.initialState());
    assert.equal(recipe.canGather(initial), false);
    const empty = play(recipe, initial, Array(config.chargeCapacity).fill('pulse'));
    assert.deepEqual(empty, { progress: config.chargeCapacity, charges: 0 });
    assert.equal(recipe.canPulse(empty), false);
    assert.equal(recipe.reduce(empty, 'pulse'), empty);
    const one = recipe.reduce(Object.freeze(empty), 'gather');
    assert.deepEqual(one, { progress: config.chargeCapacity, charges: 1 });
    const full = play(recipe, one, Array(config.chargeCapacity).fill('gather'));
    assert.deepEqual(full, { progress: config.chargeCapacity, charges: config.chargeCapacity });
    assert.equal(recipe.reduce(full, 'gather'), full);
    const complete = play(recipe, full, Array(config.goal - full.progress).fill('pulse'));
    assert.deepEqual(complete, { progress: config.goal, charges: 0 });
    assert.equal(recipe.isComplete(complete), true);
    assert.equal(recipe.canPulse(complete), false);
    assert.equal(recipe.canGather(complete), false);
    assert.equal(recipe.reduce(complete, 'pulse'), complete);
    assert.equal(recipe.reduce(complete, 'gather'), complete);
    for (const state of [one, empty, complete]) {
      const reset = recipe.reduce(state, 'reset');
      assert.deepEqual(reset, initial);
      assert.notEqual(reset, initial);
      assert.deepEqual(recipe.reduce(reset, 'pulse'), { progress: 1, charges: config.chargeCapacity - 1 });
    }
    assert.deepEqual(initial, { progress: 0, charges: config.chargeCapacity });
  });
}

test('completion also blocks refill when the final pulse leaves unused charges', () => {
  const recipe = createProgressionRecipe({ goal: 4, chargeCapacity: 2 });
  const complete = play(recipe, recipe.initialState(), ['pulse', 'gather', 'pulse', 'gather', 'pulse', 'gather', 'pulse']);
  assert.deepEqual(complete, { progress: 4, charges: 1 });
  assert.equal(recipe.canGather(complete), false);
  assert.equal(recipe.reduce(complete, 'gather'), complete);
  assert.equal(recipe.reduce(complete, 'pulse'), complete);
});

test('every reachable state respects the goal and resource bounds for all supported configurations', () => {
  for (let goal = 1; goal <= 6; goal++) {
    for (const chargeCapacity of [null, 1, 2, 3, 4, 5, 6, 7, 8, 9]) {
      const recipe = createProgressionRecipe({ goal, chargeCapacity });
      const queue = [recipe.initialState()];
      const seen = new Set();
      let completed = false;
      for (let index = 0; index < queue.length; index++) {
        const state = queue[index];
        const key = JSON.stringify(state);
        if (seen.has(key)) continue;
        seen.add(key);
        Object.freeze(state);
        completed ||= recipe.isComplete(state);
        for (const action of ['pulse', 'gather', 'reset']) {
          const next = recipe.reduce(state, action);
          assert.ok(Number.isInteger(next.progress) && next.progress >= 0 && next.progress <= goal);
          if (chargeCapacity === null) assert.equal(next.charges, null);
          else assert.ok(Number.isInteger(next.charges) && next.charges >= 0 && next.charges <= chargeCapacity);
          if (action !== 'reset') assert.ok(next.progress >= state.progress);
          if (recipe.isComplete(state) && action !== 'reset') assert.equal(next, state);
          queue.push(next);
        }
      }
      assert.equal(completed, true, `goal ${goal}, capacity ${chargeCapacity} is reachable`);
    }
  }
});

test('invalid configuration fails before a playable recipe is created', () => {
  for (const goal of [0, -1, 7, 1.5, NaN, Infinity, '6', null, undefined]) {
    assert.throws(() => createProgressionRecipe({ goal, chargeCapacity: 3 }), /goal/i);
  }
  for (const chargeCapacity of [0, -1, 10, 1.5, NaN, Infinity, '3', undefined]) {
    assert.throws(() => createProgressionRecipe({ goal: 6, chargeCapacity }), /capacity/i);
  }
});

test('the recipe captures configuration and creates independent rounds', () => {
  const input = { goal: 4, chargeCapacity: 2 };
  const recipe = createProgressionRecipe(input);
  input.goal = 1;
  input.chargeCapacity = 9;
  assert.deepEqual(recipe.config, { goal: 4, chargeCapacity: 2 });
  assert.equal(Object.isFrozen(recipe.config), true);
  const first = recipe.initialState();
  const second = recipe.initialState();
  assert.notEqual(first, second);
  const advanced = recipe.reduce(Object.freeze(first), 'pulse');
  assert.deepEqual(second, { progress: 0, charges: 2 });
  assert.deepEqual(advanced, { progress: 1, charges: 1 });
  assert.equal(recipe.isComplete(advanced), false, 'caller mutation cannot lower the goal');
  assert.deepEqual(recipe.reduce(advanced, 'reset'), second);
});
