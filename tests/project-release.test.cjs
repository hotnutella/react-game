const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const packagePath = require.resolve(process.env.REACT_GAME_PACKAGE || '../dist');
const packageRoot = path.resolve(path.dirname(packagePath), '..');
const projectModule = path.join(packageRoot, 'project');
const { runProjectOperation, exportProject, prepareFlyRelease, readFlyRelease,
  publishFlyRelease, rollbackFlyRelease, getFlyReleaseStatus } = require(projectModule);
const version = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8')).version;

function fixture(t) {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'react-game-release-test-')));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const source = path.join(directory, 'source');
  for (const folder of ['src', 'public', 'scripts', 'node_modules/react-game']) fs.mkdirSync(path.join(source, folder), { recursive: true });
  fs.writeFileSync(path.join(source, 'src/main.js'), 'first version');
  fs.writeFileSync(path.join(source, 'package.json'), JSON.stringify({ name: 'release-game', version: '1.0.0' }));
  fs.writeFileSync(path.join(source, 'node_modules/react-game/package.json'), JSON.stringify({ name: 'react-game', version }));
  fs.writeFileSync(path.join(source, 'react-game.config.json'), JSON.stringify({
    schemaVersion: 1, id: 'release-game', engine: { package: 'react-game', version },
    paths: { entry: 'src/main.js', assets: 'public', output: 'dist' },
    operations: Object.fromEntries(['check', 'build', 'dev', 'preview'].map(name => [name, { command: 'node', args: [`scripts/${name}.cjs`] }])),
  }));
  fs.writeFileSync(path.join(source, 'scripts/check.cjs'), '');
  fs.writeFileSync(path.join(source, 'scripts/build.cjs'), `
    const fs = require('node:fs');
    const { createBuildIdentity } = require(${JSON.stringify(projectModule)});
    fs.mkdirSync('dist', { recursive: true });
    fs.writeFileSync('dist/index.html', '<script src="game.js"></script>');
    fs.writeFileSync('dist/game.js', JSON.stringify(fs.readFileSync('src/main.js', 'utf8')));
    fs.writeFileSync('dist/build-info.json', JSON.stringify(createBuildIdentity(process.cwd()).info));
  `);
  const artifact = async name => {
    const built = await runProjectOperation(source, 'build');
    assert.equal(built.status, 'succeeded', built.error);
    return exportProject({ directory: source, destination: path.join(directory, name) });
  };
  const prepare = async name => prepareFlyRelease({ artifactDirectory: (await artifact(name + '-artifact')).directory,
    destination: path.join(directory, name), app: 'example-game', region: 'ams' });
  return { directory, source, artifact, prepare, historyDirectory: path.join(directory, 'history') };
}

function simulatedFly() {
  const calls = [];
  const snapshots = new Map();
  let current;
  let version = 0;
  const state = {
    calls, snapshots, mode: 'normal', gate: null,
    get current() { return current; },
    transport: {
      async run(args, directory) {
        calls.push({ args: [...args], directory });
        if (args[0] === 'deploy') {
          if (state.gate) await state.gate;
          const imageIndex = args.indexOf('--image');
          if (imageIndex >= 0) {
            current = snapshots.get(args[imageIndex + 1]);
            assert.ok(current, 'Rollback must use a previously deployed immutable image.');
          } else {
            const { plan, files } = readFlyRelease(directory);
            const image = `registry.fly.io/${plan.app}@sha256:${createHash('sha256').update(plan.releaseId).digest('hex')}`;
            current = { plan, image, tag: args[args.indexOf('--image-label') + 1], files: new Map(
              [...files].filter(([name]) => name.startsWith('web/')).map(([name, bytes]) => [name.slice(4), bytes])) };
            snapshots.set(image, current);
          }
          version++;
          if (state.mode === 'deploy-error') throw new Error('Simulated deployment interruption');
          return '';
        }
        if (args[0] === 'image') return JSON.stringify([{ Registry: 'registry.fly.io', Repository: current.plan.app,
          Digest: current.image.split('@')[1], Tag: state.mode === 'wrong-image' ? 'unrelated-image' : current.tag }]);
        if (args[0] === 'releases') return JSON.stringify([{ Version: version, Status: 'complete',
          ImageRef: state.mode === 'wrong-release' ? 'registry.fly.io/example-game:unrelated' : current.image }]);
        throw new Error('Unexpected command: ' + args.join(' '));
      },
      async get(url, maxBytes) {
        assert.ok(current, 'A remote release must exist before verification.');
        assert.ok(url.startsWith(current.plan.url));
        const filename = decodeURIComponent(url.slice(current.plan.url.length));
        const bytes = state.mode === 'live-mismatch' && filename === 'game.js' ? Buffer.from('wrong content') : current.files.get(filename);
        assert.ok(bytes, 'Unexpected request: ' + filename);
        assert.ok(bytes.length <= maxBytes);
        return Buffer.from(bytes);
      },
    },
  };
  return state;
}

test('release preparation preserves artifact bytes and rejects changed inputs or hosting files', async t => {
  const f = fixture(t);
  const exported = await f.artifact('artifact');
  const prepared = prepareFlyRelease({ artifactDirectory: exported.directory, destination: path.join(f.directory, 'prepared'), app: 'example-game', region: 'ams' });
  const read = readFlyRelease(prepared.directory);
  assert.equal(read.plan.artifact.artifactId, exported.manifest.artifactId);
  assert.equal(read.plan.url, 'https://example-game.fly.dev/');
  for (const file of exported.manifest.files) assert.deepEqual(read.files.get('web/' + file.path), fs.readFileSync(path.join(exported.webDirectory, file.path)));
  assert.equal(read.files.has('web/__react_game__/release.json'), true);
  assert.throws(() => prepareFlyRelease({ artifactDirectory: exported.directory, destination: path.join(exported.webDirectory, 'release'), app: 'example-game', region: 'ams' }), /immutable export/);
  assert.throws(() => prepareFlyRelease({ artifactDirectory: exported.directory, destination: prepared.directory, app: 'example-game', region: 'ams' }), /EEXIST/);
  assert.throws(() => prepareFlyRelease({ artifactDirectory: exported.directory, destination: path.join(f.directory, 'bad'), app: '../other', region: 'ams' }), /Invalid Fly/);
  const nginx = path.join(prepared.directory, 'nginx.conf');
  const saved = fs.readFileSync(nginx);
  fs.appendFileSync(nginx, '\nchanged');
  assert.throws(() => readFlyRelease(prepared.directory), /Prepared release changed/);
  fs.writeFileSync(nginx, saved);
  fs.appendFileSync(path.join(prepared.directory, 'web/game.js'), 'changed');
  assert.throws(() => readFlyRelease(prepared.directory), /artifact|manifest|inventory/i);
});

test('publish, same-address update and rollback bind live bytes to immutable images without changing source', async t => {
  const f = fixture(t);
  const io = simulatedFly();
  const options = { historyDirectory: f.historyDirectory, transport: io.transport, verificationTimeoutMs: 0 };
  assert.equal((await getFlyReleaseStatus(options)).status, 'empty');
  const first = await f.prepare('first');
  const a = await publishFlyRelease({ ...options, directory: first.directory });
  assert.equal(a.status, 'succeeded');
  assert.equal(a.operation, 'publish');
  assert.equal((await getFlyReleaseStatus(options)).release.operationId, a.operationId);
  await assert.rejects(publishFlyRelease({ ...options, directory: first.directory }), /use update/);
  fs.writeFileSync(path.join(f.source, 'src/main.js'), 'second version');
  const second = await f.prepare('second');
  const b = await publishFlyRelease({ ...options, directory: second.directory, operation: 'update' });
  assert.equal(b.plan.url, a.plan.url);
  assert.notEqual(b.plan.artifact.build.buildId, a.plan.artifact.build.buildId);
  assert.notEqual(b.image, a.image);
  const c = await rollbackFlyRelease({ ...options, releaseId: a.plan.releaseId });
  assert.equal(c.operation, 'rollback');
  assert.equal(c.image, a.image);
  assert.equal(c.plan.releaseId, a.plan.releaseId);
  assert.equal(fs.readFileSync(path.join(f.source, 'src/main.js'), 'utf8'), 'second version');
  const deployment = io.calls.filter(call => call.args[0] === 'deploy').at(-1);
  assert.ok(deployment.args.includes('--image'));
  assert.equal(deployment.args.includes('--remote-only'), false);
  assert.equal(fs.existsSync(deployment.directory), false, 'Temporary release source must be cleaned.');
  const status = await getFlyReleaseStatus(options);
  assert.equal(status.status, 'verified');
  assert.equal(status.release.operationId, c.operationId);
  assert.equal(fs.existsSync(path.join(f.historyDirectory, 'release.lock')), false);
});

test('wrong images, mismatched release metadata and changed live bytes cannot claim verified publication', async t => {
  for (const mode of ['wrong-image', 'wrong-release', 'live-mismatch', 'deploy-error']) {
    const f = fixture(t);
    const prepared = await f.prepare(mode);
    const io = simulatedFly(); io.mode = mode;
    const options = { historyDirectory: f.historyDirectory, transport: io.transport, verificationTimeoutMs: 0 };
    await assert.rejects(publishFlyRelease({ ...options, directory: prepared.directory }));
    const status = await getFlyReleaseStatus(options);
    assert.equal(status.status, 'empty');
    assert.equal(status.release, null);
    assert.equal(status.lastAttempt.status, 'failed');
    assert.equal(fs.existsSync(path.join(f.historyDirectory, 'release.lock')), false);
    assert.equal(fs.readFileSync(path.join(f.source, 'src/main.js'), 'utf8'), 'first version');
    await assert.rejects(async () => rollbackFlyRelease({ ...options, releaseId: prepared.plan.releaseId }), /successful recorded release/);
  }
});

test('explicit rollback recovers a failed update even when the current live artifact no longer matches history', async t => {
  const f = fixture(t); const io = simulatedFly();
  const options = { historyDirectory: f.historyDirectory, transport: io.transport, verificationTimeoutMs: 0 };
  const first = await f.prepare('first');
  const original = await publishFlyRelease({ ...options, directory: first.directory });
  fs.writeFileSync(path.join(f.source, 'src/main.js'), 'second version');
  const next = await f.prepare('second');
  io.mode = 'deploy-error';
  await assert.rejects(publishFlyRelease({ ...options, directory: next.directory, operation: 'update' }), /deployment interruption/);
  io.mode = 'normal';
  const failed = await getFlyReleaseStatus(options);
  assert.equal(failed.status, 'mismatch');
  assert.equal(failed.release.operationId, original.operationId);
  assert.equal(failed.lastAttempt.status, 'failed');
  const before = io.calls.length;
  await assert.rejects(publishFlyRelease({ ...options, directory: next.directory, operation: 'update' }), /live release identity/);
  assert.equal(io.calls.length, before, 'A drifted update must stop before invoking Fly.');
  const rollback = await rollbackFlyRelease({ ...options, releaseId: original.plan.releaseId });
  assert.equal(rollback.status, 'succeeded');
  assert.equal((await getFlyReleaseStatus(options)).status, 'verified');
  assert.equal(fs.readFileSync(path.join(f.source, 'src/main.js'), 'utf8'), 'second version');
});

test('release locking prevents competing mutations and failures release the lock', async t => {
  const f = fixture(t); const io = simulatedFly();
  const prepared = await f.prepare('first');
  const options = { historyDirectory: f.historyDirectory, transport: io.transport, verificationTimeoutMs: 0, directory: prepared.directory };
  let unblock;
  io.gate = new Promise(resolve => { unblock = resolve; });
  const pending = publishFlyRelease(options);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await getFlyReleaseStatus(options)).lastAttempt.status, 'pending');
  await assert.rejects(publishFlyRelease(options), /EEXIST/);
  unblock();
  await pending;
  await assert.rejects(publishFlyRelease({ ...options, operation: 'invalid' }), /Invalid release operation/);
  await assert.rejects(publishFlyRelease({ ...options, operation: 'update', verificationTimeoutMs: NaN }), /finite/);
  assert.equal(fs.existsSync(path.join(f.historyDirectory, 'release.lock')), false);
});

test('release CLI prepares a verified context and rejects malformed arguments before any hosting command', async t => {
  const f = fixture(t);
  const artifact = await f.artifact('artifact');
  const destination = path.join(f.directory, 'cli-prepared');
  const run = args => spawnSync(process.execPath, [path.join(packageRoot, 'bin/react-game'), ...args], { encoding: 'utf8', timeout: 10000 });
  const prepared = run(['release-prepare', artifact.directory, destination, '--app', 'example-game', '--region', 'ams']);
  assert.equal(prepared.status, 0, prepared.stderr);
  assert.equal(readFlyRelease(destination).plan.artifact.artifactId, artifact.manifest.artifactId);
  const status = run(['release-status', '--history', path.join(f.directory, 'empty-history')]);
  assert.equal(status.status, 0, status.stderr);
  assert.equal(JSON.parse(status.stdout).status, 'empty');
  for (const args of [
    ['release-prepare', artifact.directory, path.join(f.directory, 'bad'), '--app', 'example-game'],
    ['release-prepare', artifact.directory, path.join(f.directory, 'bad'), '--app', 'example-game', '--region', 'ams', '--region', 'mad'],
    ['release-publish', destination],
    ['release-update', destination, '--history'],
    ['release-rollback', '--history', f.historyDirectory],
    ['release-status', 'unexpected', '--history', f.historyDirectory],
    ['release-status', '--unknown', 'unused'],
  ]) {
    const result = run(args);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /error|unknown|duplicate|required|argument/i);
  }
});

test('release preparation cleans owned writes and preserves concurrent additions and parent replacements', async t => {
  const f = fixture(t); const artifact = await f.artifact('artifact');
  const destination = path.join(f.directory, 'partial');
  const options = { artifactDirectory: artifact.directory, destination, app: 'example-game', region: 'ams' };
  const originalWrite = fs.writeFileSync, originalOpen = fs.openSync, originalMkdir = fs.mkdirSync;
  let failFd;
  fs.openSync = function(filename, ...args) { const fd = originalOpen.call(this, filename, ...args); if (String(filename).endsWith('/fly.toml')) failFd = fd; return fd; };
  fs.writeFileSync = function(filename, ...args) {
    if (filename === failFd) { originalWrite(path.join(destination, 'concurrent.txt'), 'keep'); throw new Error('injected write failure'); }
    return originalWrite.call(this, filename, ...args);
  };
  try { assert.throws(() => prepareFlyRelease(options), /injected write failure/); }
  finally { fs.openSync = originalOpen; fs.writeFileSync = originalWrite; }
  assert.deepEqual(fs.readdirSync(destination), ['concurrent.txt']);
  assert.equal(fs.readFileSync(path.join(destination, 'concurrent.txt'), 'utf8'), 'keep');
  const redirected = path.join(f.directory, 'redirected');
  const outside = path.join(f.directory, 'outside'); fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'keep.txt'), 'untouched');
  fs.mkdirSync = function(filename, ...args) {
    const result = originalMkdir.call(this, filename, ...args);
    if (filename === path.join(redirected, 'web')) {
      fs.renameSync(filename, path.join(f.directory, 'old-web'));
      fs.symlinkSync(outside, filename);
    }
    return result;
  };
  try { assert.throws(() => prepareFlyRelease({ ...options, destination: redirected }), /destination changed/); }
  finally { fs.mkdirSync = originalMkdir; }
  assert.deepEqual(fs.readdirSync(outside), ['keep.txt']);
  assert.equal(fs.readFileSync(path.join(outside, 'keep.txt'), 'utf8'), 'untouched');
  assert.equal(fs.lstatSync(path.join(redirected, 'web')).isSymbolicLink(), true);
});

test('prepared release revalidation cannot replace the reserved hosting identity with artifact payload', async t => {
  const f = fixture(t); const prepared = await f.prepare('first');
  const filename = path.join(prepared.directory, 'release-plan.json');
  const plan = JSON.parse(fs.readFileSync(filename));
  plan.artifact.files.push({ path: '__react_game__/release.json', size: 0, sha256: 'sha256-' + '0'.repeat(64) });
  fs.writeFileSync(filename, JSON.stringify(plan, null, 2) + '\n');
  assert.throws(() => readFlyRelease(prepared.directory), /reserved for release identity/);
});

test('history sequence preserves the latest update and rollback across clock changes and rejects duplicate sequence corruption', async t => {
  const f = fixture(t); const io = simulatedFly();
  const options = { historyDirectory: f.historyDirectory, transport: io.transport, verificationTimeoutMs: 0 };
  const first = await f.prepare('first');
  const a = await publishFlyRelease({ ...options, directory: first.directory });
  assert.equal(a.sequence, 1);
  const firstRecord = path.join(f.historyDirectory, a.operationId + '.json');
  fs.writeFileSync(firstRecord, JSON.stringify({ ...a, startedAt: '2099-01-01T00:00:00.000Z' }));
  fs.writeFileSync(path.join(f.source, 'src/main.js'), 'second version');
  const second = await f.prepare('second');
  const b = await publishFlyRelease({ ...options, directory: second.directory, operation: 'update' });
  assert.equal(b.sequence, 2);
  assert.equal((await getFlyReleaseStatus(options)).release.operationId, b.operationId, 'a future timestamp on an earlier release cannot hide a newer update');
  const c = await rollbackFlyRelease({ ...options, releaseId: a.plan.releaseId });
  assert.equal(c.sequence, 3);
  const thirdRecord = path.join(f.historyDirectory, c.operationId + '.json');
  fs.writeFileSync(thirdRecord, JSON.stringify({ ...c, startedAt: b.startedAt }));
  const current = await getFlyReleaseStatus(options);
  assert.equal(current.release.operationId, c.operationId, 'equal timestamps preserve operation order');
  assert.equal(current.lastAttempt.operationId, c.operationId);
  assert.equal(current.status, 'verified');
  fs.writeFileSync(thirdRecord, JSON.stringify({ ...c, sequence: b.sequence }));
  await assert.rejects(getFlyReleaseStatus(options), /duplicate release history sequence/);
});

test('throwing native flyctl output observers cannot crash deployment or leave an owned lock behind', async t => {
  const f = fixture(t); const prepared = await f.prepare('first');
  const bin = path.join(f.directory, 'bin'); fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'flyctl'), '#!' + process.execPath + '\nprocess.stdout.write("progress\\n");process.stderr.write("expected failure\\n");process.exitCode=7;\n', { mode: 0o755 });
  const program = `
    const assert=require('node:assert/strict');
    const fs=require('node:fs');
    const {publishFlyRelease,getFlyReleaseStatus}=require(${JSON.stringify(projectModule)});
    const options={historyDirectory:${JSON.stringify(f.historyDirectory)},directory:${JSON.stringify(prepared.directory)},commandTimeoutMs:3000,verificationTimeoutMs:0,onOutput(){throw new Error('observer failure')}};
    (async()=>{await assert.rejects(publishFlyRelease(options), /flyctl deploy failed/);const status=await getFlyReleaseStatus(options);assert.equal(status.lastAttempt.status,'failed');assert.equal(fs.existsSync(options.historyDirectory+'/release.lock'),false)})().catch(error=>{console.error(error);process.exitCode=1});
  `;
  const result = spawnSync(process.execPath, ['-e', program], { env: { ...process.env, PATH: bin + path.delimiter + process.env.PATH }, encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
