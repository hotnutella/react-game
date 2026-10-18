const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const packagePath = require.resolve(process.env.REACT_GAME_PACKAGE || '../dist');
const packageRoot = path.resolve(path.dirname(packagePath), '..');
const projectModule = path.join(packageRoot, 'project');
const { runProjectOperation, startProjectOperation, readProjectBuildState, validateCurrentBuild, createBuildIdentity, createProjectDiagnosticsHandler } = require(projectModule);
const engineVersion = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8')).version;
const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

function fixture(t) {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'react-game-operations-')));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  for (const folder of ['src', 'public', 'scripts', 'node_modules/react-game']) fs.mkdirSync(path.join(directory, folder), { recursive: true });
  fs.writeFileSync(path.join(directory, 'src/main.ts'), 'export const value = 1;\n');
  fs.writeFileSync(path.join(directory, 'public/asset.txt'), 'asset');
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ name: 'operations-game', version: '1.0.0' }));
  fs.writeFileSync(path.join(directory, 'node_modules/react-game/package.json'), JSON.stringify({ name: 'react-game', version: engineVersion }));
  const config = {
    schemaVersion: 1, id: 'operations-game', engine: { package: 'react-game', version: engineVersion },
    paths: { entry: 'src/main.ts', assets: 'public', output: 'dist' },
    operations: Object.fromEntries(['check', 'build', 'dev', 'preview'].map(name => [name, { command: 'node', args: [`scripts/${name}.cjs`] }])),
  };
  const writeConfig = () => fs.writeFileSync(path.join(directory, 'react-game.config.json'), JSON.stringify(config));
  const script = (name, source) => fs.writeFileSync(path.join(directory, `scripts/${name}.cjs`), source);
  script('check', `require('node:fs').appendFileSync('.react-game/order', 'check\\n');`);
  script('build', `
    const fs = require('node:fs');
    const { createBuildIdentity } = require(${JSON.stringify(projectModule)});
    fs.appendFileSync('.react-game/order', 'build\\n');
    fs.mkdirSync('dist', { recursive: true });
    fs.writeFileSync('dist/index.html', '<p>Current build</p>');
    fs.writeFileSync('dist/build-info.json', JSON.stringify(createBuildIdentity(process.cwd()).info));
  `);
  script('preview', `process.send({type:'react-game:ready',url:'http://127.0.0.1:4173'}); setInterval(() => {}, 1000);`);
  script('dev', `
    const { createBuildIdentity } = require(${JSON.stringify(projectModule)});
    process.send({type:'react-game:ready',url:'http://127.0.0.1:4173'});
    process.send({type:'react-game:build',status:'succeeded',buildId:createBuildIdentity(process.cwd(),'development').info.buildId});
    setInterval(() => {}, 1000);
  `);
  writeConfig();
  return { directory, config, writeConfig, script };
}

async function until(predicate, description) {
  for (let attempt = 0; attempt < 150; attempt++) {
    if (predicate()) return;
    await wait(20);
  }
  assert.fail(`Timed out waiting for ${description}`);
}

test('check resolves local package binaries, preserves literal arguments and bounds captured output', async t => {
  const f = fixture(t);
  const binary = path.join(f.directory, 'node_modules/.bin/project-check');
  fs.mkdirSync(path.dirname(binary));
  fs.writeFileSync(binary, `#!/usr/bin/env node\nprocess.stdout.write('x'.repeat(10000)); process.stderr.write(JSON.stringify(process.argv.slice(2)));`);
  f.config.operations.check = { command: 'project-check', args: ['literal;argument', '$(literal)', 'with spaces'] };
  f.writeConfig();
  const chunks = [];
  const result = await runProjectOperation(f.directory, 'check', { maxOutputBytes: 100, onOutput: (chunk, stream) => chunks.push([stream, chunk]) });
  assert.equal(result.status, 'succeeded', result.error);
  assert.equal(result.exitCode, 0);
  assert.equal(result.buildId, null);
  assert.equal(result.stdout.length, 100);
  assert.deepEqual(JSON.parse(result.stderr), f.config.operations.check.args);
  assert.equal(chunks.filter(([stream]) => stream === 'stdout').map(([, value]) => value).join('').length, 10000);
});

test('build checks first and returns verifiable current content identity and artifact state', async t => {
  const f = fixture(t);
  const states = [];
  const built = await runProjectOperation(f.directory, 'build', { onStatus: value => states.push(value) });
  assert.equal(built.status, 'succeeded', built.error);
  assert.match(built.buildId, /^sha256-/);
  assert.equal(built.outputPath, path.join(f.directory, 'dist'));
  assert.equal(fs.readFileSync(path.join(f.directory, '.react-game/order'), 'utf8'), 'check\nbuild\n');
  assert.deepEqual(states.map(value => value.status), ['checking', 'running', 'succeeded']);
  assert.ok(states.slice(0, -1).every(value => value.buildId === null));
  assert.equal(validateCurrentBuild(f.directory).buildId, built.buildId);
  assert.match(readProjectBuildState(f.directory).artifactDigest, /^sha256-/);
});

test('a failed pre-build check invalidates earlier success without running the build', async t => {
  const f = fixture(t);
  assert.equal((await runProjectOperation(f.directory, 'build')).status, 'succeeded');
  fs.writeFileSync(path.join(f.directory, '.react-game/order'), '');
  f.script('check', `process.stderr.write('type error'); process.exitCode = 7;`);
  const failed = await runProjectOperation(f.directory, 'build');
  assert.equal(failed.status, 'failed');
  assert.equal(failed.exitCode, 7);
  assert.equal(failed.buildId, null);
  assert.match(failed.stderr, /type error/);
  assert.equal(fs.readFileSync(path.join(f.directory, '.react-game/order'), 'utf8'), '');
  assert.equal(fs.existsSync(path.join(f.directory, 'dist/build-info.json')), false);
  assert.equal(fs.existsSync(path.join(f.directory, 'dist/index.html')), true, 'old artifacts are preserved but unusable');
  assert.equal(readProjectBuildState(f.directory).status, 'failed');
  const preview = startProjectOperation(f.directory, 'preview');
  assert.equal((await preview.result).status, 'failed');
  assert.equal((await preview.ready).buildId, null);
});

test('failed build attempts retain requested and historical identities separately from current success', async t => {
  const f = fixture(t);
  const successful = await runProjectOperation(f.directory, 'build');
  assert.equal(successful.status, 'succeeded');
  const first = readProjectBuildState(f.directory);
  assert.equal(first.requestedBuildId, successful.buildId);
  assert.equal(first.lastSuccessfulBuildId, successful.buildId);
  assert.match(first.attemptId, /^[a-f0-9-]+$/);
  f.script('check', `process.stderr.write('private source detail');process.exitCode=9;`);
  fs.writeFileSync(path.join(f.directory, 'src/main.ts'), 'invalid requested source');
  const requested = createBuildIdentity(f.directory).info.buildId;
  let checkingState;
  const failed = await runProjectOperation(f.directory, 'build', {
    onStatus(result) { if (result.status === 'checking') checkingState = readProjectBuildState(f.directory); },
  });
  assert.equal(failed.status, 'failed');
  assert.equal(checkingState.status, 'building');
  assert.equal(checkingState.requestedBuildId, requested, 'the requested fingerprint exists before the check executes');
  const last = readProjectBuildState(f.directory);
  assert.equal(last.buildId, null);
  assert.equal(last.requestedBuildId, requested);
  assert.equal(last.lastSuccessfulBuildId, successful.buildId);
  assert.notEqual(last.attemptId, first.attemptId);
  assert.equal(last.attemptId, checkingState.attemptId);
});

test('diagnostic HTTP handler exposes only sanitized build identity and accepts no mutations', async t => {
  const f = fixture(t);
  const handler = createProjectDiagnosticsHandler(f.directory);
  function request(url = '/__react_game__/build-state', method = 'GET') {
    const response = { headers: {}, status: null, body: '',
      setHeader(name, value) { this.headers[name] = value; },
      writeHead(status, headers) { this.status = status; Object.assign(this.headers, headers); return this; },
      end(body) { this.body = body || ''; return this; },
    };
    response.handled = handler({ url, method }, response);
    return response;
  }
  assert.equal(request('/other-route').handled, false);
  const unavailable = request();
  assert.equal(unavailable.status, 503);
  assert.equal(JSON.parse(unavailable.body).requestedBuildId, null);
  const built = await runProjectOperation(f.directory, 'build');
  const response = request('/__react_game__/build-state?poll=1');
  assert.equal(response.status, 200);
  assert.equal(response.headers['Cache-Control'], 'no-store');
  const diagnostic = JSON.parse(response.body);
  assert.deepEqual(Object.keys(diagnostic).sort(), ['protocolVersion', 'projectId', 'status', 'requestedBuildId', 'lastSuccessfulBuildId', 'attemptId', 'error'].sort());
  assert.equal(diagnostic.protocolVersion, 1);
  assert.equal(diagnostic.projectId, 'operations-game');
  assert.equal(diagnostic.requestedBuildId, built.buildId);
  assert.equal(diagnostic.lastSuccessfulBuildId, built.buildId);
  assert.equal(diagnostic.error, null);
  assert.deepEqual(JSON.parse(request('/__react_game__/build-state.json?poll=1').body), diagnostic,
    'The relative static asset route must retain live tooling status when served locally.');
  assert.equal(request(undefined, 'HEAD').body, '');
  const stateFile = path.join(f.directory, '.react-game/build-state.json');
  const saved = fs.readFileSync(stateFile, 'utf8');
  for (const method of ['POST', 'PUT', 'DELETE']) assert.equal(request(undefined, method).status, 405);
  assert.equal(fs.readFileSync(stateFile, 'utf8'), saved);
  fs.writeFileSync(stateFile, JSON.stringify({ ...JSON.parse(saved), status: 'failed', buildId: null, error: `${f.directory}/src/main.ts: secret source line`, requestedBuildId: 'unsafe/location', attemptId: '/private/path' }));
  const failed = request();
  assert.equal(failed.status, 200, 'failed compilation is observable as a successful protocol response');
  const exposed = JSON.parse(failed.body);
  assert.equal(exposed.status, 'failed');
  assert.equal(exposed.requestedBuildId, null);
  assert.equal(exposed.attemptId, null);
  assert.equal(exposed.lastSuccessfulBuildId, built.buildId);
  assert.equal(exposed.error, 'The latest project build failed.');
  assert.deepEqual(JSON.parse(request('/__react_game__/build-state.json').body), exposed,
    'An old static success asset must never hide a failed build in tooling preview.');
  assert.equal(failed.body.includes(f.directory), false);
  assert.equal(failed.body.includes('secret'), false);
  fs.writeFileSync(stateFile, '{');
  assert.equal(request().status, 503);
});

test('a zero-exit no-op cannot claim the previous output as a new build', async t => {
  const f = fixture(t);
  assert.equal((await runProjectOperation(f.directory, 'build')).status, 'succeeded');
  f.script('build', 'process.exitCode = 0;');
  const result = await runProjectOperation(f.directory, 'build');
  assert.equal(result.status, 'failed');
  assert.equal(result.buildId, null);
  assert.match(result.error, /build-info/);
  assert.equal(readProjectBuildState(f.directory).status, 'failed');
});

test('metadata alone and stale metadata do not establish a successful build', async t => {
  const f = fixture(t);
  f.script('build', `const fs=require('node:fs'); fs.mkdirSync('dist',{recursive:true}); fs.writeFileSync('dist/build-info.json',JSON.stringify(require(${JSON.stringify(projectModule)}).createBuildIdentity(process.cwd()).info));`);
  const empty = await runProjectOperation(f.directory, 'build');
  assert.equal(empty.status, 'failed');
  assert.match(empty.error, /no artifacts/i);
  f.script('build', `const fs=require('node:fs'); fs.writeFileSync('dist/index.html','stale'); fs.writeFileSync('dist/build-info.json',JSON.stringify({buildId:'sha256-old'}));`);
  const stale = await runProjectOperation(f.directory, 'build');
  assert.equal(stale.status, 'failed');
  assert.match(stale.error, /stale|match/);
});

test('preview reports readiness and stops, and rejects source or artifact changes', async t => {
  const f = fixture(t);
  const built = await runProjectOperation(f.directory, 'build');
  const preview = startProjectOperation(f.directory, 'preview', { stopTimeoutMs: 100 });
  t.after(() => preview.stop());
  const ready = await preview.ready;
  assert.equal(ready.status, 'ready', ready.error);
  assert.equal(ready.buildId, built.buildId);
  assert.equal(ready.url, 'http://127.0.0.1:4173');
  assert.equal((await preview.stop()).status, 'stopped');
  assert.equal((await preview.stop()).buildId, null);
  fs.writeFileSync(path.join(f.directory, 'dist/index.html'), 'tampered');
  assert.equal((await startProjectOperation(f.directory, 'preview').result).status, 'failed');
  assert.equal((await runProjectOperation(f.directory, 'build')).status, 'succeeded');
  fs.appendFileSync(path.join(f.directory, 'src/main.ts'), 'export const later = 2;');
  assert.equal((await startProjectOperation(f.directory, 'preview').result).status, 'failed');
});

test('preview revalidates a build that changes between process startup and readiness', async t => {
  const f = fixture(t);
  f.script('preview', `require('node:fs').writeFileSync('.react-game/preview-started','yes'); setTimeout(()=>process.send({type:'react-game:ready',url:'http://127.0.0.1:4173'}),200); setInterval(()=>{},1000);`);
  assert.equal((await runProjectOperation(f.directory, 'build')).status, 'succeeded');
  const preview = startProjectOperation(f.directory, 'preview', { stopTimeoutMs: 50 });
  t.after(() => preview.stop());
  await until(() => fs.existsSync(path.join(f.directory, '.react-game/preview-started')), 'preview process startup');
  fs.appendFileSync(path.join(f.directory, 'src/main.ts'), 'export const changed = 2;');
  const result = await preview.ready;
  assert.equal(result.status, 'failed');
  assert.equal(result.buildId, null);
  assert.match(result.error, /current successful production build/);
});

test('an active preview clears its success and exits when a shared rebuild fails', async t => {
  const f = fixture(t);
  assert.equal((await runProjectOperation(f.directory, 'build')).status, 'succeeded');
  const statuses = [];
  const preview = startProjectOperation(f.directory, 'preview', { stopTimeoutMs: 50, onStatus: value => statuses.push(value) });
  t.after(() => preview.stop());
  assert.equal((await preview.ready).status, 'ready');
  f.script('check', 'process.exitCode=8;');
  assert.equal((await runProjectOperation(f.directory, 'build')).status, 'failed');
  const result = await preview.result;
  assert.equal(result.status, 'failed');
  assert.equal(result.buildId, null);
  assert.equal(preview.getStatus().buildId, null);
  assert.match(result.error, /invalidated|replaced/);
  assert.ok(statuses.some(value => value.status === 'failed' && value.buildId === null));
});

test('development requires both compilation and listening, clears identity on failure and recovers', async t => {
  const f = fixture(t);
  f.script('dev', `
    const fs=require('node:fs');
    const buildId=require(${JSON.stringify(projectModule)}).createBuildIdentity(process.cwd(),'development').info.buildId;
    process.send({type:'react-game:build',status:'succeeded',buildId});
    setTimeout(()=>process.send({type:'react-game:ready',url:'http://127.0.0.1:4173'}),150);
    let previous='';
    setInterval(()=> { const next=fs.existsSync('.react-game/command')?fs.readFileSync('.react-game/command','utf8'):'';
      if(next===previous)return; previous=next;
      process.send(next==='fail'?{type:'react-game:build',status:'failed',error:'syntax failure'}:{type:'react-game:build',status:'succeeded',buildId});
    },20);
  `);
  const statuses = [];
  const dev = startProjectOperation(f.directory, 'dev', { onStatus: status => statuses.push(status), stopTimeoutMs: 100 });
  t.after(() => dev.stop());
  await until(() => statuses.some(value => value.status === 'running'), 'process startup');
  assert.equal(dev.getStatus().buildId, null);
  const ready = await dev.ready;
  assert.equal(ready.status, 'ready', ready.error);
  assert.match(ready.buildId, /^sha256-/);
  fs.writeFileSync(path.join(f.directory, '.react-game/command'), 'fail');
  await until(() => dev.getStatus().status === 'failed', 'failed compilation');
  assert.equal(dev.getStatus().buildId, null);
  assert.equal(readProjectBuildState(f.directory).buildId, null);
  fs.writeFileSync(path.join(f.directory, '.react-game/command'), 'repair');
  await until(() => dev.getStatus().status === 'ready', 'repaired compilation');
  assert.equal(dev.getStatus().buildId, ready.buildId);
  assert.equal((await dev.stop()).status, 'stopped');
});

test('development invalidation separates unknown requested identity from the last success and rejects old attempts', async t => {
  const f = fixture(t);
  f.script('dev', `
    const fs=require('node:fs');
    const identity=()=>require(${JSON.stringify(projectModule)}).createBuildIdentity(process.cwd(),'development').info.buildId;
    const initial=identity();
    process.send({type:'react-game:ready',url:'http://127.0.0.1:4173'});
    process.send({type:'react-game:build',status:'building',attemptId:'initial-attempt',requestedBuildId:initial});
    process.send({type:'react-game:build',status:'succeeded',attemptId:'initial-attempt',buildId:initial});
    let previous='';
    setInterval(()=> {
      const command=fs.existsSync('.react-game/command')?fs.readFileSync('.react-game/command','utf8'):'';
      if(command===previous)return; previous=command;
      if(command==='invalidate')process.send({type:'react-game:build',status:'building',attemptId:'next-attempt',requestedBuildId:null});
      if(command==='fail') {
        process.send({type:'react-game:build',status:'building',attemptId:'next-attempt',requestedBuildId:identity()});
        process.send({type:'react-game:build',status:'failed',attemptId:'next-attempt',error:'bad source'});
        process.send({type:'react-game:build',status:'succeeded',attemptId:'initial-attempt',buildId:initial});
      }
      if(command==='repair') {
        process.send({type:'react-game:build',status:'building',attemptId:'repaired-attempt',requestedBuildId:identity()});
        process.send({type:'react-game:build',status:'succeeded',attemptId:'repaired-attempt',buildId:identity()});
      }
    },20);
  `);
  const dev = startProjectOperation(f.directory, 'dev', { stopTimeoutMs: 50 });
  t.after(() => dev.stop());
  const first = await dev.ready;
  assert.equal(first.status, 'ready');
  const command = value => fs.writeFileSync(path.join(f.directory, '.react-game/command'), value);
  command('invalidate');
  await until(() => readProjectBuildState(f.directory).attemptId === 'next-attempt', 'watch invalidation');
  const invalid = readProjectBuildState(f.directory);
  assert.equal(invalid.status, 'building');
  assert.equal(invalid.requestedBuildId, null);
  assert.equal(invalid.lastSuccessfulBuildId, first.buildId);
  assert.equal(invalid.buildId, null);
  fs.writeFileSync(path.join(f.directory, 'src/main.ts'), 'requested invalid source');
  const failedId = createBuildIdentity(f.directory, 'development').info.buildId;
  command('fail');
  await until(() => readProjectBuildState(f.directory).status === 'failed', 'watch failure');
  await wait(30);
  const failed = readProjectBuildState(f.directory);
  assert.equal(failed.requestedBuildId, failedId);
  assert.equal(failed.lastSuccessfulBuildId, first.buildId);
  assert.equal(dev.getStatus().status, 'failed', 'late success from the prior attempt cannot revive an old build');
  fs.writeFileSync(path.join(f.directory, 'src/main.ts'), 'export const repaired = true;');
  command('repair');
  await until(() => dev.getStatus().status === 'ready', 'watch repair');
  const repaired = readProjectBuildState(f.directory);
  assert.notEqual(repaired.buildId, first.buildId);
  assert.equal(repaired.requestedBuildId, repaired.buildId);
  assert.equal(repaired.lastSuccessfulBuildId, repaired.buildId);
  assert.equal(repaired.attemptId, 'repaired-attempt');
});

test('initial development compilation failure remains recoverable after the readiness timeout', async t => {
  const f = fixture(t);
  f.script('dev', `process.send({type:'react-game:build',status:'failed',error:'initial syntax error'}); setInterval(()=>{},1000);`);
  const dev = startProjectOperation(f.directory, 'dev', { readyTimeoutMs: 200, stopTimeoutMs: 50 });
  t.after(() => dev.stop());
  assert.equal((await dev.ready).status, 'failed');
  await wait(250);
  assert.equal(await Promise.race([dev.result.then(() => 'closed'), wait(20).then(() => 'open')]), 'open');
  assert.equal((await dev.stop()).status, 'stopped');
});

test('competing writers are rejected and stop releases the project lock', async t => {
  const f = fixture(t);
  const dev = startProjectOperation(f.directory, 'dev', { stopTimeoutMs: 50 });
  t.after(() => dev.stop());
  assert.equal((await dev.ready).status, 'ready');
  const competing = await runProjectOperation(f.directory, 'build');
  assert.equal(competing.status, 'failed');
  assert.match(competing.error, /already running/);
  assert.equal(readProjectBuildState(f.directory).status, 'succeeded', 'rejected competitors do not invalidate the active operation');
  await dev.stop();
  assert.equal((await runProjectOperation(f.directory, 'build')).status, 'succeeded');
});

test('spawn failures, startup timeout, cancellation and recursive dispatch are structured failures', async t => {
  const f = fixture(t);
  f.config.operations.check = { command: 'react-game-nonexistent-executable', args: [] };
  f.writeConfig();
  const missing = await runProjectOperation(f.directory, 'check');
  assert.equal(missing.status, 'failed');
  assert.equal(missing.exitCode, null);
  assert.match(missing.error, /Cannot execute/);
  f.script('dev', 'setInterval(()=>{},1000);');
  const timeout = startProjectOperation(f.directory, 'dev', { readyTimeoutMs: 100, stopTimeoutMs: 50 });
  assert.match((await timeout.result).error, /readiness/);
  const controller = new AbortController(); controller.abort();
  assert.equal((await runProjectOperation(f.directory, 'check', { signal: controller.signal })).status, 'stopped');
  f.config.operations.check = { command: 'node', args: [path.join(packageRoot, 'bin/react-game'), 'check'] }; f.writeConfig();
  const recursive = await runProjectOperation(f.directory, 'check');
  assert.equal(recursive.status, 'failed');
  assert.match(recursive.stderr, /Recursive project operation/);
});

test('stop terminates stubborn inherited subprocesses before resolving', { skip: process.platform === 'win32' }, async t => {
  const f = fixture(t);
  f.script('dev', `
    const {spawn}=require('node:child_process');
    const worker=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setInterval(()=>require('node:fs').appendFileSync('.react-game/heartbeat','x'),20);"],{stdio:'inherit'});
    process.on('SIGTERM',()=>{});
    process.send({type:'react-game:ready',url:'http://127.0.0.1:4173'});
    process.send({type:'react-game:build',status:'succeeded',buildId:require(${JSON.stringify(projectModule)}).createBuildIdentity(process.cwd(),'development').info.buildId});
    setInterval(()=>{},1000);
  `);
  const dev = startProjectOperation(f.directory, 'dev', { stopTimeoutMs: 80 });
  t.after(() => dev.stop());
  assert.equal((await dev.ready).status, 'ready');
  const heartbeat = path.join(f.directory, '.react-game/heartbeat');
  await until(() => fs.existsSync(heartbeat), 'worker heartbeat');
  assert.equal((await dev.stop()).status, 'stopped');
  const length = fs.statSync(heartbeat).size;
  await wait(150);
  assert.equal(fs.statSync(heartbeat).size, length, 'worker must not survive the returned stop result');
});
