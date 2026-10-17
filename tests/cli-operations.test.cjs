const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const packagePath = require.resolve(process.env.REACT_GAME_PACKAGE || '../dist');
const packageRoot = path.resolve(path.dirname(packagePath), '..');
const executable = path.join(packageRoot, 'bin/react-game');
const engineVersion = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8')).version;

function fixture(t) {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'react-game-cli-operations-')));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.mkdirSync(path.join(directory, 'src'));
  fs.mkdirSync(path.join(directory, 'public'));
  fs.writeFileSync(path.join(directory, 'src/main.js'), 'console.log("sample");');
  fs.writeFileSync(path.join(directory, 'public/flower.svg'), '<svg/>');
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ name: 'operation-game', version: '1.0.0' }));
  const engine = path.join(directory, 'node_modules/react-game');
  fs.mkdirSync(engine, { recursive: true });
  for (const filename of ['package.json', 'project.js', 'project.d.ts']) {
    fs.copyFileSync(path.join(packageRoot, filename), path.join(engine, filename));
  }
  fs.cpSync(path.join(packageRoot, 'dist'), path.join(engine, 'dist'), { recursive: true });
  const config = {
    schemaVersion: 1, id: 'operation-game',
    engine: { package: 'react-game', version: engineVersion },
    paths: { entry: 'src/main.js', assets: 'public', output: 'dist' },
    operations: Object.fromEntries(['dev', 'check', 'build', 'preview'].map(name => [name, {
      command: 'node', args: ['-e', 'process.exit(0)'],
    }])),
  };
  const save = () => fs.writeFileSync(path.join(directory, 'react-game.config.json'), JSON.stringify(config));
  save();
  return { directory, config, save };
}

function run(args, options = {}) {
  return spawnSync(process.execPath, [executable, ...args], { encoding: 'utf8', timeout: 15000, ...options });
}

function events(result) {
  assert.ifError(result.error);
  const lines = result.stdout.trim().split('\n').filter(Boolean);
  assert.ok(lines.length > 0, `Missing JSON events: ${result.stderr}`);
  return lines.map(line => {
    try { return JSON.parse(line); }
    catch { assert.fail(`Non-JSON stdout: ${line}\n${result.stderr}`); }
  });
}

test('operation CLI reports a structured check result and keeps literal child output off JSON stdout', t => {
  const project = fixture(t);
  const literal = ['two words', '; touch unexpected-file', '$(touch unexpected-file)', '"quoted"', '', '--flag=value'];
  project.config.operations.check.args = ['-e', 'process.stdout.write(JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(1) }));', '--', ...literal];
  project.save();
  const result = run(['check', project.directory, '--json']);
  assert.equal(result.status, 0, result.stderr);
  const final = events(result).at(-1);
  assert.equal(final.operation, 'check');
  assert.equal(final.projectId, 'operation-game');
  assert.equal(final.directory, fs.realpathSync(project.directory));
  assert.equal(final.exitCode, 0);
  assert.equal(final.outputPath, path.join(project.directory, 'dist'));
  assert.ok(result.stderr.includes(JSON.stringify({ cwd: fs.realpathSync(project.directory), args: literal })), result.stderr);
  assert.equal(fs.existsSync(path.join(project.directory, 'unexpected-file')), false);
});

test('operation CLI uses the current directory when none is supplied', t => {
  const project = fixture(t);
  const result = run(['check', '--json'], { cwd: project.directory });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(events(result).at(-1).directory, fs.realpathSync(project.directory));
});

test('operation CLI returns child failures and spawn errors as structured non-success', t => {
  const project = fixture(t);
  project.config.operations.check.args = ['-e', 'process.stderr.write("intentional-check-failure"); process.exit(7);'];
  project.save();
  const failed = run(['check', project.directory, '--json']);
  assert.equal(failed.status, 7, failed.stderr);
  const failure = events(failed).at(-1);
  assert.equal(failure.status, 'failed');
  assert.equal(failure.exitCode, 7);
  assert.equal(failure.buildId, null);
  assert.match(failed.stderr, /intentional-check-failure/);

  project.config.operations.check = { command: 'react-game-deliberately-missing-executable', args: [] };
  project.save();
  const missing = run(['check', project.directory, '--json']);
  assert.equal(missing.status, 1, missing.stderr);
  const spawnError = events(missing).at(-1);
  assert.equal(spawnError.status, 'failed');
  assert.equal(spawnError.exitCode, null, 'A spawn errno is not a child exit status');
  assert.equal(spawnError.buildId, null);
  assert.match(JSON.stringify(spawnError), /ENOENT|not found|spawn/i);
});

test('operation CLI rejects malformed options before executing the configured command', t => {
  const project = fixture(t);
  project.config.operations.check.args = ['-e', 'require("node:fs").writeFileSync("executed", "bad");'];
  project.save();
  for (const args of [
    ['check', project.directory, '--unknown'],
    ['check', project.directory, 'extra-directory'],
    ['check', project.directory, '--json', '--json'],
    ['check', project.directory, '--port', '4173'],
    ['build', project.directory, '--port', '4173'],
    ['dev', project.directory, '--port'],
    ['dev', project.directory, '--port', '-1'],
    ['dev', project.directory, '--port', '65536'],
    ['dev', project.directory, '--port', '1.5'],
    ['dev', project.directory, '--port', 'not-a-port'],
    ['preview', project.directory, '--port', '0', '--port', '4173'],
  ]) {
    const result = run(args);
    assert.equal(result.status, 1, `${args.join(' ')}\n${result.stderr}`);
    assert.match(result.stderr, /error|unknown|duplicate|port|argument|directory/i);
    assert.equal(fs.existsSync(path.join(project.directory, 'executed')), false);
  }
});

test('CLI builds invalidate successful output after failing checks, failed builds, and a no-op build', t => {
  const project = fixture(t);
  project.config.operations.build.args = ['-e', `
    const fs = require('node:fs');
    const { createBuildIdentity } = require('react-game/project');
    fs.mkdirSync('dist', { recursive: true });
    fs.writeFileSync('dist/index.html', '<!doctype html><title>Operation game</title>');
    fs.writeFileSync('dist/build-info.json', JSON.stringify(createBuildIdentity(process.cwd()).info));
  `.replace(/\n/g, ' ')];
  const validBuild = [...project.config.operations.build.args];
  project.save();
  const successful = run(['build', project.directory, '--json']);
  assert.equal(successful.status, 0, successful.stderr);
  const built = events(successful).at(-1);
  assert.equal(built.status, 'succeeded');
  assert.match(built.buildId, /^sha256-[a-f0-9]{64}$/);
  assert.equal(fs.existsSync(path.join(project.directory, 'dist/build-info.json')), true);

  for (const failureKind of ['check', 'build', 'no-op']) {
    project.config.operations.check.args = ['-e', 'process.exit(0)'];
    project.config.operations.build.args = [...validBuild];
    project.save();
    const rebuilt = run(['build', project.directory, '--json']);
    assert.equal(rebuilt.status, 0, rebuilt.stderr);
    if (failureKind === 'check') project.config.operations.check.args = ['-e', 'process.exit(9)'];
    if (failureKind === 'build') project.config.operations.build.args = ['-e', 'process.exit(8)'];
    if (failureKind === 'no-op') project.config.operations.build.args = ['-e', 'process.exit(0)'];
    project.save();
    const failed = run(['build', project.directory, '--json']);
    assert.equal(failed.status, failureKind === 'check' ? 9 : failureKind === 'build' ? 8 : 1, failed.stderr);
    const final = events(failed).at(-1);
    assert.equal(final.status, 'failed');
    assert.equal(final.buildId, null, `${failureKind} must not report the previous successful build`);
    assert.equal(fs.existsSync(path.join(project.directory, 'dist/build-info.json')), false);
    const preview = run(['preview', project.directory, '--json']);
    assert.equal(preview.status, 1, preview.stderr);
    assert.equal(events(preview).at(-1).status, 'failed');
  }
});

test('CLI dev reports compilation readiness, forwards PORT, and stops its owned child on SIGTERM', { timeout: 15000 }, async t => {
  const project = fixture(t);
  project.config.operations.dev.args = ['-e', `
    const fs = require('node:fs');
    const { createBuildIdentity } = require('react-game/project');
    process.stderr.write('DEV_PORT=' + process.env.PORT + ' DEV_CHILD=' + process.pid);
    process.on('SIGTERM', () => { fs.writeFileSync('.react-game/dev-stopped', 'stopped'); process.exit(0); });
    process.send({ type: 'react-game:build', status: 'succeeded', buildId: createBuildIdentity(process.cwd(), 'development').info.buildId });
    process.send({ type: 'react-game:ready', url: 'http://127.0.0.1:4173' });
    setInterval(() => {}, 1000);
  `.replace(/\n/g, ' ')];
  project.save();
  const child = spawn(process.execPath, [executable, 'dev', project.directory, '--json', '--port', '0'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const closed = once(child, 'close');
  const forceCleanup = () => {
    const ownedPid = Number(/DEV_CHILD=(\d+)/.exec(stderr)?.[1]);
    if (ownedPid) {
      try { process.kill(process.platform === 'win32' ? ownedPid : -ownedPid, 'SIGKILL'); } catch {}
    }
    if (child.exitCode === null) child.kill('SIGKILL');
  };
  const killTimer = setTimeout(forceCleanup, 12000);
  t.after(() => { clearTimeout(killTimer); forceCleanup(); });
  const deadline = Date.now() + 10000;
  while (!stdout.split('\n').some(line => {
    try { return JSON.parse(line).status === 'ready'; } catch { return false; }
  })) {
    assert.equal(child.exitCode, null, `${stdout}\n${stderr}`);
    assert.ok(Date.now() < deadline, `Dev did not become ready: ${stdout}\n${stderr}`);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.match(stderr, /DEV_PORT=0/);
  child.kill('SIGTERM');
  const [code, signal] = await closed;
  assert.equal(signal, null, `${stdout}\n${stderr}`);
  assert.equal(code, 143, `${stdout}\n${stderr}`);
  assert.equal(fs.readFileSync(path.join(project.directory, '.react-game/dev-stopped'), 'utf8'), 'stopped');
  assert.equal(events({ stdout, stderr }).at(-1).status, 'stopped');
});
