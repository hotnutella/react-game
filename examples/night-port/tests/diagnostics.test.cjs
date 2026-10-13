const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const compiled = fs.mkdtempSync(path.join(os.tmpdir(), 'night-port-diagnostics-'));
let diagnostics;
let persistence;
let config;
try {
  execFileSync(process.execPath, [
    require.resolve('typescript/bin/tsc'), path.resolve(__dirname, '../src/game/diagnostics.ts'),
    '--outDir', compiled, '--module', 'commonjs', '--target', 'ES2020',
    '--strict', '--skipLibCheck', '--types', 'node',
  ], { cwd: path.resolve(__dirname, '..'), stdio: 'pipe' });
  diagnostics = require(path.join(compiled, 'game/diagnostics.js'));
  persistence = require(path.join(compiled, 'game/persistence.js'));
  config = require(path.join(compiled, 'game/config.js'));
} finally {
  fs.rmSync(compiled, { recursive: true, force: true });
}

const { createDiagnosticSnapshot, installDiagnostics, publishDiagnostics } = diagnostics;
const { GameSession, SAVE_VERSION } = persistence;
const now = 1_000_000;

function storage(raw = null) {
  return {
    raw, reads: 0, writes: 0, failWrite: false,
    getItem() { this.reads += 1; return this.raw; },
    setItem(_key, value) {
      if (this.failWrite) throw new Error('Quota exceeded');
      this.writes += 1;
      this.raw = value;
    },
  };
}

function sessionWith(store = storage(), content) {
  const session = new GameSession(() => store, content);
  session.load();
  return session;
}

test('snapshot copies live state and offers explicit action payloads without storage side effects', () => {
  const store = storage();
  const session = sessionWith(store);
  session.dispatch({ type: 'buyMaterials', quantity: 2 }, now);
  session.dispatch({ type: 'startProduction' }, now);
  const before = JSON.stringify(session.state);
  const counts = [store.reads, store.writes];
  const view = { selectedLocation: 'workshop', camera: { x: 10, y: 20, dragging: false } };
  const snapshot = createDiagnosticSnapshot(session, now, 'build-old', view);
  assert.equal(snapshot.projectId, config.NIGHT_PORT_CONFIG.projectId);
  assert.equal(snapshot.buildId, 'build-old');
  assert.equal(snapshot.persistence.saveVersion, SAVE_VERSION);
  assert.equal(snapshot.jobs[0].ready, false);
  const collect = snapshot.actions.find(({ action }) => action.type === 'collectProduction');
  assert.deepEqual(collect.action, { type: 'collectProduction', jobId: session.state.jobs[0].id });
  assert.equal(collect.allowed, false);
  assert.ok(collect.reason);
  assert.deepEqual(JSON.parse(JSON.stringify(snapshot)), snapshot, 'The explicit schema is JSON-safe.');
  snapshot.jobs[0].id = 'not-a-job';
  snapshot.resources.money = -1;
  snapshot.inventory.materials = -1;
  snapshot.upgrades.tools = true;
  snapshot.view.camera.x = -999;
  collect.action.jobId = 'not-a-job';
  assert.equal(JSON.stringify(session.state), before);
  assert.equal(view.camera.x, 10);
  assert.deepEqual([store.reads, store.writes], counts);
});

test('snapshot evaluates completion against observed time without completing or collecting jobs', () => {
  const session = sessionWith();
  session.dispatch({ type: 'buyMaterials', quantity: 2 }, now);
  session.dispatch({ type: 'startProduction' }, now);
  const ends = session.state.jobs[0].completesAt;
  const before = createDiagnosticSnapshot(session, ends - 1);
  const after = createDiagnosticSnapshot(session, ends);
  assert.equal(before.jobs[0].remainingMs, 1);
  assert.equal(after.jobs[0].ready, true);
  assert.equal(after.jobs[0].remainingMs, 0);
  assert.equal(after.actions.find(({ action }) => action.type === 'collectProduction').allowed, true);
  assert.equal(session.state.goods, 0);
  assert.equal(session.state.jobs.length, 1);
});

test('invalid saves report persistence failure and block actions without exposing or replacing raw save', () => {
  const store = storage('private-invalid-save');
  const session = sessionWith(store);
  const snapshot = createDiagnosticSnapshot(session, now);
  assert.equal(snapshot.persistence.loaded, false);
  assert.equal(snapshot.persistence.error.code, 'invalid-save');
  assert.ok(snapshot.actions.every((action) => !action.allowed && action.reason));
  assert.equal(JSON.stringify(snapshot).includes('private-invalid-save'), false);
  assert.equal(store.raw, 'private-invalid-save');
  assert.equal(store.writes, 0);
});

test('retryable persistence failures remain visible and clear after a successful retry', () => {
  const store = storage();
  const session = sessionWith(store);
  store.failWrite = true;
  assert.equal(session.dispatch({ type: 'buyMaterials', quantity: 1 }, now).ok, false);
  const counts = [store.reads, store.writes];
  const failed = createDiagnosticSnapshot(session, now);
  assert.equal(failed.persistence.loaded, true);
  assert.equal(failed.persistence.error.code, 'unavailable');
  assert.equal(failed.inventory.materials, 0);
  assert.ok(failed.actions.every(({ allowed, reason }) => !allowed && reason === failed.persistence.error.message),
    'Recovery blocks every gameplay action even when the session permits a safe storage retry.');
  assert.deepEqual([store.reads, store.writes], counts, 'Diagnosing a storage failure never reads or writes storage.');
  store.failWrite = false;
  assert.equal(session.dispatch({ type: 'buyMaterials', quantity: 1 }, now).ok, true);
  assert.equal(createDiagnosticSnapshot(session, now).persistence.error, null);
});

test('alternative content reports its own identity, save and action requirements', () => {
  const content = config.WORKSHOP_CONFIG;
  const session = sessionWith(storage(), content);
  const snapshot = createDiagnosticSnapshot(session, now);
  assert.equal(snapshot.projectId, content.projectId);
  assert.equal(snapshot.persistence.saveKey, content.saveKey);
  assert.ok(snapshot.actions.some(({ action }) => action.type === 'buyMaterials'
    && action.quantity === content.specialRecipe.materialCost));
  assert.ok(snapshot.actions.some(({ action }) => action.type === 'startProduction' && action.recipeId === 'specialty'));
  assert.ok(snapshot.actions.some(({ action }) => action.type === 'fulfillSpecialContract'));
});

test('installed hook exposes only live snapshots and cleanup cannot erase a newer mount', () => {
  const target = {};
  const first = sessionWith();
  const removeFirst = installDiagnostics(target, first);
  const firstApi = target.__REACT_GAME_DIAGNOSTICS__;
  assert.deepEqual(Object.keys(firstApi), ['snapshot']);
  assert.equal(Object.isFrozen(firstApi), true);
  const previous = firstApi.snapshot();
  first.dispatch({ type: 'buyMaterials', quantity: 1 }, now);
  assert.equal(firstApi.snapshot().inventory.materials, 1);
  assert.equal(previous.inventory.materials, 0);
  assert.equal(Object.getOwnPropertyDescriptor(target, '__REACT_GAME_DIAGNOSTICS__').writable, false);
  const removeSecond = installDiagnostics(target, sessionWith());
  removeFirst();
  assert.notEqual(target.__REACT_GAME_DIAGNOSTICS__, firstApi);
  removeSecond();
  assert.equal('__REACT_GAME_DIAGNOSTICS__' in target, false);
});

test('DOM bridge publishes inert snapshot data and cleanup preserves a newer bridge', () => {
  const children = [];
  const target = { document: {
    body: { appendChild(node) { children.push(node); } },
    createElement(tag) {
      assert.equal(tag, 'script');
      return { textContent: '', remove() {
        const index = children.indexOf(this);
        if (index !== -1) children.splice(index, 1);
      } };
    },
  } };
  const store = storage();
  const session = sessionWith(store);
  const removeFirst = installDiagnostics(target, session);
  assert.equal(children.length, 1);
  const first = children[0];
  assert.equal(first.id, 'react-game-diagnostics');
  assert.equal(first.type, 'application/json');
  assert.equal(first.hidden, true);
  assert.equal(JSON.parse(first.textContent).inventory.materials, 0);
  session.dispatch({ type: 'buyMaterials', quantity: 1 }, now);
  const counts = [store.reads, store.writes];
  publishDiagnostics(target);
  assert.equal(JSON.parse(first.textContent).inventory.materials, 1);
  assert.deepEqual([store.reads, store.writes], counts);
  const removeSecond = installDiagnostics(target, sessionWith());
  assert.equal(children.length, 1);
  assert.notEqual(children[0], first);
  removeFirst();
  publishDiagnostics(target);
  assert.equal(children.length, 1);
  assert.equal(JSON.parse(children[0].textContent).inventory.materials, 0);
  removeSecond();
  assert.equal(children.length, 0);
  publishDiagnostics(target);
  assert.equal(children.length, 0, 'Publishing after unmount cannot recreate a detached bridge.');
});
