const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const packagePath = require.resolve(process.env.REACT_GAME_PACKAGE || '../dist');
const packageRoot = path.resolve(path.dirname(packagePath), '..');

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 20000, ...options });
  assert.ifError(result.error);
  assert.equal(result.status, 0, `${command} ${args.join(' ')}\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

test('installed public operations build, reject stale previews, and distinguish failed dev compilation from a live process', { timeout: 30000 }, t => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'react-game-operations-package-')));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const packed = JSON.parse(run('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', directory], {
    cwd: packageRoot,
    env: { ...process.env, npm_config_cache: path.join(directory, 'npm-cache'), npm_config_offline: 'true' },
  }));
  const archive = path.join(directory, packed[0].filename);
  run('tar', ['-xzf', archive, '-C', directory]);
  const creator = path.join(directory, 'package');
  const consumer = path.join(directory, 'installed-operations-game');
  run(process.execPath, [path.join(creator, 'bin/react-game'), 'create', consumer]);
  const installed = path.join(consumer, 'node_modules/react-game');
  fs.mkdirSync(path.dirname(installed), { recursive: true });
  fs.cpSync(creator, installed, { recursive: true });
  assert.equal(fs.lstatSync(installed).isSymbolicLink(), false);
  assert.equal(fs.existsSync(path.join(installed, 'src')), false);
  assert.equal(fs.existsSync(path.join(installed, '.local-plans')), false);

  const script = `
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    const path = require('node:path');
    const api = require('react-game/project');
    assert.ok(require.resolve('react-game/project').startsWith(path.join(process.cwd(), 'node_modules')));
    const { runProjectOperation, startProjectOperation, createBuildIdentity } = api;
    for (const operation of [runProjectOperation, startProjectOperation, createBuildIdentity]) assert.equal(typeof operation, 'function');
    const config = api.readProjectConfig(process.cwd());
    const save = () => fs.writeFileSync(api.PROJECT_CONFIG_FILE, JSON.stringify(config));
    config.operations.check = { command: 'node', args: ['-e', 'process.stdout.write("installed check");'] };
    config.operations.build = { command: 'node', args: ['-e', [
      'const fs = require("node:fs");',
      'const info = require("react-game/project").createBuildIdentity(process.cwd()).info;',
      'fs.mkdirSync("dist", { recursive: true });',
      'fs.writeFileSync("dist/index.html", "<!doctype html><title>Installed operations</title>");',
      'fs.writeFileSync("dist/build-info.json", JSON.stringify(info));',
    ].join(' ')] };
    config.operations.preview = { command: 'node', args: ['-e', 'process.exit(88);'] };
    config.operations.dev = { command: 'node', args: ['-e', [
      'const id = require("react-game/project").createBuildIdentity(process.cwd(), "development").info.buildId;',
      'process.send({ type: "react-game:build", status: "succeeded", buildId: id });',
      'process.send({ type: "react-game:ready", url: "http://127.0.0.1:4173" });',
      'setTimeout(() => process.send({ type: "react-game:build", status: "failed", error: "intentional compilation failure" }), 100);',
      'setInterval(() => {}, 1000);',
    ].join(' ')] };
    save();
    (async () => {
      const check = await runProjectOperation(process.cwd(), 'check');
      assert.equal(check.status, 'succeeded');
      assert.equal(check.exitCode, 0);
      assert.match(check.stdout, /installed check/);
      const built = await runProjectOperation(process.cwd(), 'build');
      assert.equal(built.status, 'succeeded', JSON.stringify(built));
      assert.equal(built.buildId, createBuildIdentity(process.cwd()).info.buildId);
      assert.equal(built.outputPath, path.join(process.cwd(), 'dist'));
      const same = await runProjectOperation(process.cwd(), 'build');
      assert.equal(same.buildId, built.buildId, 'Same content must reproduce the same identity');
      fs.appendFileSync(config.paths.entry, '\\n// Consumer edit');
      const stale = startProjectOperation(process.cwd(), 'preview');
      const rejected = await stale.result;
      assert.equal(rejected.status, 'failed');
      assert.equal(rejected.buildId, null);
      assert.notEqual(rejected.exitCode, 88, 'Stale output must fail before invoking preview');
      const updated = await runProjectOperation(process.cwd(), 'build');
      assert.equal(updated.status, 'succeeded', JSON.stringify(updated));
      assert.notEqual(updated.buildId, built.buildId);

      const dev = startProjectOperation(process.cwd(), 'dev', { readyTimeoutMs: 3000, stopTimeoutMs: 1000 });
      try {
        const ready = await dev.ready;
        assert.equal(ready.status, 'ready', JSON.stringify(ready));
        assert.match(ready.buildId, /^sha256-[a-f0-9]{64}$/);
        const deadline = Date.now() + 3000;
        while (dev.getStatus().status !== 'failed') {
          assert.ok(Date.now() < deadline, JSON.stringify(dev.getStatus()));
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        assert.equal(dev.getStatus().buildId, null);
        assert.match(dev.getStatus().error, /intentional compilation failure/);
      } finally { await dev.stop(); }
      assert.equal((await dev.result).status, 'stopped');
      process.stdout.write(JSON.stringify({ buildId: updated.buildId, publicPackage: require.resolve('react-game/project') }));
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `;
  const verified = JSON.parse(run(process.execPath, ['-e', script], { cwd: consumer }));
  assert.match(verified.buildId, /^sha256-[a-f0-9]{64}$/);
  assert.ok(verified.publicPackage.startsWith(installed + path.sep));
  const cliOutput = run(process.execPath, [path.join(installed, 'bin/react-game'), 'check', '--json'], { cwd: consumer });
  const result = cliOutput.trim().split('\n').map(line => JSON.parse(line)).at(-1);
  assert.equal(result.status, 'succeeded');
  assert.equal(result.projectId, 'installed-operations-game');
  assert.equal(result.exitCode, 0);
});
