const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');

const packagePath = require.resolve(process.env.REACT_GAME_PACKAGE || '../dist');
const packageRoot = path.resolve(path.dirname(packagePath), '..');
const projectModule = path.join(packageRoot, 'project');
const { runProjectOperation } = require(projectModule);
const { exportProject, readExportArtifact, verifyExportFiles } = require(path.join(packageRoot, 'dist/project/export'));
const version = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8')).version;
const hash = bytes => 'sha256-' + createHash('sha256').update(bytes).digest('hex');

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'react-game-export-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const directory = path.join(root, 'source');
  for (const name of ['src', 'public', 'scripts', 'node_modules/react-game', '.local-plans']) fs.mkdirSync(path.join(directory, name), { recursive: true });
  fs.writeFileSync(path.join(directory, 'src/main.ts'), 'export const version = 1;');
  fs.writeFileSync(path.join(directory, 'public/image.svg'), '<svg/>');
  fs.writeFileSync(path.join(directory, '.local-plans/STATUS.md'), 'private planning');
  fs.writeFileSync(path.join(directory, '.env'), 'SECRET=private');
  fs.writeFileSync(path.join(directory, 'package.json'), '{"version":"1.0.0"}');
  fs.writeFileSync(path.join(directory, 'node_modules/react-game/package.json'), JSON.stringify({ name: 'react-game', version }));
  fs.writeFileSync(path.join(directory, 'react-game.config.json'), JSON.stringify({
    schemaVersion: 1, id: 'export-game', engine: { package: 'react-game', version },
    paths: { entry: 'src/main.ts', assets: 'public', output: 'dist' },
    operations: { check: { command: 'node', args: ['-e', ''] }, build: { command: 'node', args: ['scripts/build.cjs'] },
      dev: { command: 'node', args: [] }, preview: { command: 'node', args: [] } },
  }));
  const files = {
    'index.html': '<html><head><link rel="stylesheet" href="./style.css"></head><body><script src="./game.js"></script><img src="./assets/flower%20one.svg"></body></html>',
    'game.js': 'globalThis.game = {version: 1};',
    'style.css': 'body {background-image:url("./assets/flower%20one.svg")}',
    'assets/flower one.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
    '__react_game__/build-state.json': '{"status":"succeeded"}',
  };
  async function build(overrides = {}) {
    fs.writeFileSync(path.join(directory, 'scripts/build.cjs'), `
      const fs=require('node:fs'), path=require('node:path');
      const {createBuildIdentity}=require(${JSON.stringify(projectModule)});
      fs.rmSync('dist',{recursive:true,force:true}); fs.mkdirSync('dist');
      for(const [name,bytes] of Object.entries(${JSON.stringify({ ...files, ...overrides })})) {
        fs.mkdirSync(path.dirname('dist/'+name),{recursive:true}); fs.writeFileSync('dist/'+name,bytes);
      }
      fs.writeFileSync('dist/build-info.json',JSON.stringify(createBuildIdentity(process.cwd()).info));
    `);
    const result = await runProjectOperation(directory, 'build');
    assert.equal(result.status, 'succeeded', result.error);
    return result;
  }
  const destination = path.join(root, 'export');
  return { root, directory, destination, files, build, export: () => exportProject({ directory, destination }) };
}

function unzipStored(bytes) {
  const files = new Map();
  let cursor = 0;
  while (bytes.readUInt32LE(cursor) === 0x04034b50) {
    assert.equal(bytes.readUInt16LE(cursor + 8), 0, 'stored ZIP entry');
    assert.equal(bytes.readUInt16LE(cursor + 6), 0x800, 'UTF-8 paths');
    const size = bytes.readUInt32LE(cursor + 18), nameLength = bytes.readUInt16LE(cursor + 26), extraLength = bytes.readUInt16LE(cursor + 28);
    const name = bytes.subarray(cursor + 30, cursor + 30 + nameLength).toString();
    const start = cursor + 30 + nameLength + extraLength;
    files.set(name, bytes.subarray(start, start + size));
    cursor = start + size;
  }
  assert.equal(bytes.readUInt32LE(cursor), 0x02014b50, 'central directory present');
  assert.equal(bytes.readUInt32LE(bytes.length - 22), 0x06054b50, 'ZIP end record present');
  assert.equal(bytes.readUInt16LE(bytes.length - 12), files.size);
  return files;
}

test('web export captures exact build bytes, deterministic HTML5 ZIP and an independently verified manifest', async t => {
  const f = fixture(t), built = await f.build();
  const exported = f.export();
  assert.equal(exported.manifest.build.buildId, built.buildId);
  assert.match(exported.manifest.artifactId, /^sha256-[a-f\d]{64}$/);
  assert.equal(exported.webDirectory, path.join(f.destination, 'web'));
  assert.deepEqual(fs.readdirSync(f.destination).sort(), ['artifact.json', 'game.zip', 'web']);
  const verified = readExportArtifact(f.destination);
  const zip = fs.readFileSync(exported.zipPath), zipped = unzipStored(zip);
  assert.ok(zipped.has('index.html'), 'HTML5 ZIP has index.html directly at the root');
  assert.equal(zipped.has('web/index.html'), false);
  for (const record of exported.manifest.files) {
    const output = fs.readFileSync(path.join(f.directory, 'dist', record.path));
    assert.deepEqual(verified.files.get(record.path), output);
    assert.deepEqual(zipped.get(record.path), output);
    assert.equal(record.size, output.length);
    assert.equal(record.sha256, hash(output));
  }
  assert.equal(zipped.size, exported.manifest.files.length);
  assert.equal(zip.length, exported.manifest.zip.size);
  assert.equal(hash(zip), exported.manifest.zip.sha256);
  assert.equal(zip.includes(Buffer.from('private planning')), false);
  assert.equal(zip.includes(Buffer.from('SECRET=private')), false);
  assert.equal(fs.readFileSync(exported.manifestPath, 'utf8').includes(f.root), false);
  const again = exportProject({ directory: f.directory, destination: path.join(f.root, 'again') });
  assert.deepEqual(fs.readFileSync(again.zipPath), zip);
  assert.deepEqual(fs.readFileSync(again.manifestPath), fs.readFileSync(exported.manifestPath));
  const cliDestination = path.join(f.root, 'cli-export');
  const cli = (...args) => spawnSync(process.execPath, [path.join(packageRoot, 'bin/react-game'), ...args], { encoding: 'utf8' });
  const cliExport = cli('export', f.directory, cliDestination);
  assert.equal(cliExport.status, 0, cliExport.stderr);
  assert.equal(readExportArtifact(cliDestination).manifest.artifactId, exported.manifest.artifactId);
  const cliVerify = cli('verify-export', cliDestination);
  assert.equal(cliVerify.status, 0, cliVerify.stderr);
  assert.match(cliVerify.stdout, new RegExp(exported.manifest.artifactId));
  fs.appendFileSync(path.join(cliDestination, 'web/game.js'), '// corrupted');
  const corruptVerify = cli('verify-export', cliDestination);
  assert.notEqual(corruptVerify.status, 0);
  assert.match(corruptVerify.stderr, /manifest|inventory|identity/);
  // Independent system implementation checks CRC and central directory, when available.
  try { execFileSync('unzip', ['-t', exported.zipPath], { stdio: 'pipe' }); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  fs.rmSync(f.directory, { recursive: true });
  assert.equal(readExportArtifact(f.destination).manifest.artifactId, exported.manifest.artifactId, 'source and engine are unnecessary after export');
});

test('exports reject missing, stale, failed, development and modified build outputs', async t => {
  const f = fixture(t);
  assert.throws(f.export, /successful production build|ENOENT/);
  await f.build();
  const source = path.join(f.directory, 'src/main.ts'), original = fs.readFileSync(source);
  fs.appendFileSync(source, '\n// stale');
  assert.throws(f.export, /successful production build/);
  fs.writeFileSync(source, original);
  const output = path.join(f.directory, 'dist/game.js'), bytes = fs.readFileSync(output);
  fs.appendFileSync(output, '\n// changed');
  assert.throws(f.export, /successful production build/);
  fs.writeFileSync(output, bytes);
  const statePath = path.join(f.directory, '.react-game/build-state.json'), state = JSON.parse(fs.readFileSync(statePath));
  for (const changed of [{ status: 'failed', buildId: null }, { mode: 'development' }, { status: 'building' }]) {
    fs.writeFileSync(statePath, JSON.stringify({ ...state, ...changed }));
    assert.throws(f.export, /successful production build/);
  }
  assert.equal(fs.existsSync(f.destination), false);
});

test('detached readers reject altered files, inventory, identity, ZIP, extra files and symlinks', async t => {
  const f = fixture(t); await f.build(); f.export();
  const originalManifest = fs.readFileSync(path.join(f.destination, 'artifact.json'));
  for (const filename of ['web/game.js', 'game.zip', 'web/build-info.json']) {
    const location = path.join(f.destination, filename), original = fs.readFileSync(location);
    fs.appendFileSync(location, '\n ');
    assert.throws(() => readExportArtifact(f.destination), /manifest|ZIP/);
    fs.writeFileSync(location, original);
  }
  for (const mutate of [value => value.files.pop(), value => value.artifactId = 'sha256-' + '0'.repeat(64), value => value.build.projectId = 'other-game', value => value.private = 'secret']) {
    const manifest = JSON.parse(originalManifest); mutate(manifest);
    fs.writeFileSync(path.join(f.destination, 'artifact.json'), JSON.stringify(manifest, null, 2) + '\n');
    assert.throws(() => readExportArtifact(f.destination), /manifest/);
  }
  fs.writeFileSync(path.join(f.destination, 'artifact.json'), originalManifest);
  for (const filename of ['extra.txt', 'web/extra.txt']) {
    fs.writeFileSync(path.join(f.destination, filename), 'extra');
    assert.throws(() => readExportArtifact(f.destination), /only|manifest/);
    fs.unlinkSync(path.join(f.destination, filename));
  }
  fs.mkdirSync(path.join(f.destination, 'web/empty'));
  assert.throws(() => readExportArtifact(f.destination), /empty directory/);
  fs.rmdirSync(path.join(f.destination, 'web/empty'));
  fs.symlinkSync(path.join(f.directory, 'src/main.ts'), path.join(f.destination, 'web/linked.js'));
  assert.throws(() => readExportArtifact(f.destination), /symbolic link/);
  fs.unlinkSync(path.join(f.destination, 'web/linked.js'));
  fs.symlinkSync(f.destination, path.join(f.root, 'linked-artifact'));
  assert.throws(() => readExportArtifact(path.join(f.root, 'linked-artifact')), /real directory/);
  assert.equal(readExportArtifact(f.destination).manifest.artifactId, JSON.parse(originalManifest).artifactId);
});

test('export rejects source/configuration material and nonportable resource paths before writing', async t => {
  const f = fixture(t);
  for (const filename of ['.env', '.local-plans/plan.md', 'node_modules/module.js', 'game.js.map', 'source.ts', 'package.json', 'assets/unsafe%.svg', 'assets/NUL.txt']) {
    await f.build({ [filename]: 'private' });
    assert.throws(f.export, /unsafe|private|source|configuration/);
    assert.equal(fs.existsSync(f.destination), false);
  }
  for (const html of [
    '<script src="/game.js"></script>', '<script src="https://cdn.invalid/game.js"></script>',
    '<img src="../outside.svg">', '<img src="missing.svg">', '<base href="/">', '<img src="&#47;game.js">',
  ]) {
    await f.build({ 'index.html': html });
    assert.throws(f.export, /relative|resolve|base URL/);
    assert.equal(fs.existsSync(f.destination), false);
  }
  await f.build({ 'style.css': '@import "/outside.css";' });
  assert.throws(f.export, /relative/);
});

test('destination is exclusive, outside source and cannot replace directories, files or links', async t => {
  const f = fixture(t); await f.build();
  for (const setup of [() => fs.mkdirSync(f.destination), () => fs.writeFileSync(f.destination, 'existing'), () => fs.symlinkSync(f.directory, f.destination)]) {
    setup(); assert.throws(f.export, /EEXIST/);
    assert.ok(fs.lstatSync(f.destination));
    if (fs.lstatSync(f.destination).isDirectory()) fs.rmdirSync(f.destination); else fs.unlinkSync(f.destination);
  }
  assert.throws(() => exportProject({ directory: f.directory, destination: path.join(f.directory, 'export') }), /outside the source/);
  assert.throws(() => exportProject({ directory: f.directory, destination: f.root }), /outside the source/);
  assert.throws(() => exportProject({ directory: f.directory, destination: f.destination, unknown: true }), /Unknown export option/);
});

test('partial export failures remove only owned entries and preserve concurrent replacements', async t => {
  const f = fixture(t); await f.build();
  const originalWrite = fs.writeFileSync, originalOpen = fs.openSync;
  let opened;
  fs.openSync = function(filename, ...rest) { const fd = originalOpen.call(this, filename, ...rest); if (String(filename).endsWith('/artifact.json')) opened = fd; return fd; };
  fs.writeFileSync = function(filename, ...rest) { if (filename === opened) throw new Error('injected disk failure'); return originalWrite.call(this, filename, ...rest); };
  try { assert.throws(f.export, /injected disk failure/); } finally { fs.writeFileSync = originalWrite; fs.openSync = originalOpen; }
  assert.equal(fs.existsSync(f.destination), false, 'owned partial package removed');
  opened = undefined;
  fs.openSync = function(filename, ...rest) { const fd = originalOpen.call(this, filename, ...rest); if (String(filename).endsWith('/artifact.json')) opened = fd; return fd; };
  fs.writeFileSync = function(filename, ...rest) {
    if (filename === opened) {
      const game = path.join(f.destination, 'web/game.js');
      fs.renameSync(game, path.join(f.root, 'saved-owned.js'));
      originalWrite(game, 'concurrent replacement');
      throw new Error('injected disk failure');
    }
    return originalWrite.call(this, filename, ...rest);
  };
  try { assert.throws(f.export, /injected disk failure/); } finally { fs.writeFileSync = originalWrite; fs.openSync = originalOpen; }
  assert.equal(fs.readFileSync(path.join(f.destination, 'web/game.js'), 'utf8'), 'concurrent replacement');
  assert.deepEqual(fs.readdirSync(f.destination), ['web']);
});

test('capture rejects output changes between initial validation and snapshot creation', async t => {
  const f = fixture(t); await f.build();
  const originalRead = fs.readFileSync;
  let changed = false;
  fs.readFileSync = function(filename, ...rest) {
    const result = originalRead.call(this, filename, ...rest);
    if (!changed && String(filename) === path.join(f.directory, 'dist/style.css')) {
      changed = true;
      fs.writeFileSync(path.join(f.directory, 'dist/game.js'), 'changed during capture');
    }
    return result;
  };
  try { assert.throws(f.export, /changed while capturing|successful production build/); }
  finally { fs.readFileSync = originalRead; }
  assert.equal(changed, true);
  assert.equal(fs.existsSync(f.destination), false);
});

test('release byte verification rejects altered bytes, aliases, overlapping files and source maps', async t => {
  const f = fixture(t); await f.build(); f.export();
  const artifact = readExportArtifact(f.destination);
  assert.doesNotThrow(() => verifyExportFiles(artifact.manifest, artifact.files));
  const changed = new Map(artifact.files); changed.set('game.js', Buffer.from('changed'));
  assert.throws(() => verifyExportFiles(artifact.manifest, changed), /manifest/);
  const aliases = new Map(artifact.files); aliases.set('ASSETS/another.svg', Buffer.from('alias'));
  assert.throws(() => verifyExportFiles(artifact.manifest, aliases), /case-alias/);
  const overlap = new Map(artifact.files); overlap.set('assets', Buffer.from('file'));
  assert.throws(() => verifyExportFiles(artifact.manifest, overlap), /overlaps/);
  await f.build({ 'game.js': 'console.log(1);\n//# sourceMappingURL=data:application/json;base64,e30=' });
  assert.throws(() => exportProject({ directory: f.directory, destination: path.join(f.root, 'maps') }), /source maps/);
});

test('successful build identity alone cannot authorize mismatched or extra exported metadata', async t => {
  const f = fixture(t); await f.build();
  const location = path.join(f.directory, 'dist/build-info.json'), original = JSON.parse(fs.readFileSync(location));
  for (const changes of [{ appVersion: 'other-version' }, { privatePath: f.root }, { mode: 'development' }]) {
    fs.writeFileSync(location, JSON.stringify({ ...original, ...changes }));
    assert.throws(f.export, /metadata|changed while capturing/);
    assert.equal(fs.existsSync(f.destination), false);
  }
});

test('directory replacement during export never redirects writes or rollback into a concurrent tree', async t => {
  const f = fixture(t); await f.build();
  const outside = path.join(f.root, 'concurrent'); fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'keep.txt'), 'preserved');
  const originalMkdir = fs.mkdirSync;
  fs.mkdirSync = function(filename, ...rest) {
    const result = originalMkdir.call(this, filename, ...rest);
    if (filename === path.join(f.destination, 'web')) {
      fs.renameSync(filename, path.join(f.root, 'original-web'));
      fs.symlinkSync(outside, filename);
    }
    return result;
  };
  try { assert.throws(f.export, /destination changed/); }
  finally { fs.mkdirSync = originalMkdir; }
  assert.deepEqual(fs.readdirSync(outside), ['keep.txt']);
  assert.equal(fs.readFileSync(path.join(outside, 'keep.txt'), 'utf8'), 'preserved');
  assert.equal(fs.lstatSync(path.join(f.destination, 'web')).isSymbolicLink(), true, 'concurrent replacement is retained');
});
