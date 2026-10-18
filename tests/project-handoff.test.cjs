const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { gzipSync } = require('node:zlib');
const packagePath = require.resolve(process.env.REACT_GAME_PACKAGE || '../dist');
const packageRoot = path.resolve(path.dirname(packagePath), '..');
const { createBuildIdentity } = require(path.join(packageRoot, 'project'));
const { PROJECT_HANDOFF_FILE, createProjectHandoff, verifyProjectHandoff } = require(path.join(packageRoot, 'dist/project/handoff'));
const version = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8')).version;

function archive(files) {
  const records = [];
  for (const [name, text] of Object.entries(files)) {
    const content = Buffer.from(text);
    const header = Buffer.alloc(512);
    header.write(`package/${name}`, 0, 100);
    header.write('0000644\0', 100, 8);
    header.write('0000000\0', 108, 8);
    header.write('0000000\0', 116, 8);
    header.write(content.length.toString(8).padStart(11, '0') + '\0', 124, 12);
    header.write('00000000000\0', 136, 12);
    header.fill(32, 148, 156);
    header.write('0', 156, 1);
    header.write('ustar\0', 257, 6);
    header.write('00', 263, 2);
    header.write(header.reduce((total, byte) => total + byte, 0).toString(8).padStart(6, '0') + '\0 ', 148, 8);
    records.push(header, content, Buffer.alloc((512 - content.length % 512) % 512));
  }
  return gzipSync(Buffer.concat([...records, Buffer.alloc(1024)]));
}

function fixture(t) {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'react-game-handoff-')));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const directory = path.join(parent, 'project');
  const destination = path.join(parent, 'handoff');
  const write = (name, value) => {
    fs.mkdirSync(path.dirname(path.join(directory, name)), { recursive: true });
    fs.writeFileSync(path.join(directory, name), typeof value === 'object' && !Buffer.isBuffer(value) ? JSON.stringify(value, null, 2) + '\n' : value);
  };
  const manifest = { name: 'handoff-game', version: '1.2.3', private: true, dependencies: { 'react-game': 'file:vendor/engine.tgz' }, scripts: { build: 'react-game build' } };
  const engine = { 'package.json': JSON.stringify({ name: 'react-game', version, main: 'dist/index.js' }), 'dist/index.js': '// exact installed engine\n' };
  const packed = archive(engine);
  for (const [name, contents] of Object.entries(engine)) write(`node_modules/react-game/${name}`, contents);
  write('vendor/engine.tgz', packed);
  write('package.json', manifest);
  const lock = { name: manifest.name, version: manifest.version, lockfileVersion: 3, packages: {
    '': { name: manifest.name, version: manifest.version, dependencies: manifest.dependencies },
    'node_modules/react-game': { version, resolved: manifest.dependencies['react-game'], integrity: 'sha512-' + createHash('sha512').update(packed).digest('base64') },
  } };
  write('package-lock.json', lock);
  write('react-game.config.json', {
    schemaVersion: 1, id: 'handoff-game', engine: { package: 'react-game', version },
    paths: { entry: 'src/main.js', assets: 'public', output: 'dist' },
    operations: Object.fromEntries(['dev', 'check', 'build', 'preview'].map(name => [name, { command: 'node', args: [] }])),
  });
  write('src/main.js', 'console.log("source");\n');
  write('src/content.json', '{"hello":"world"}\n');
  write('public/assets/icon.svg', '<svg/>\n');
  write('scripts/preview.cjs', '// preview\n');
  write('webpack.config.cjs', '// webpack\n');
  write('tsconfig.json', '{}\n');
  write('index.html', '<html></html>\n');
  write('tests/game.test.cjs', '// public tests\n');
  write('.gitignore', 'node_modules/\ndist/\n');
  write('.local-plans/STATUS.md', 'private planning');
  write('.env', 'TOKEN=private');
  write('notes.txt', 'unrelated work');
  write('README.md', 'local working draft');
  write('dist/old.js', 'old build');
  return { parent, directory, destination, write, manifest, lock, engine, packed };
}

test('source handoff preserves reproducible inputs, exact package bytes and locked engine without private work', t => {
  const f = fixture(t);
  const before = createBuildIdentity(f.directory).info;
  const result = createProjectHandoff({ directory: f.directory, destination: f.destination });
  assert.equal(result.directory, f.destination);
  assert.equal(result.manifestPath, path.join(f.destination, PROJECT_HANDOFF_FILE));
  assert.deepEqual(result.manifest.build, before);
  assert.equal(result.manifest.kind, 'react-game-source');
  assert.deepEqual(verifyProjectHandoff(f.destination), result.manifest);
  for (const name of ['package.json', 'package-lock.json', 'src/main.js', 'public/assets/icon.svg', 'vendor/engine.tgz', 'scripts/preview.cjs', 'tests/game.test.cjs', '.gitignore']) {
    assert.ok(fs.readFileSync(path.join(f.directory, name)).equals(fs.readFileSync(path.join(f.destination, name))), name);
  }
  for (const name of ['node_modules', '.local-plans', '.env', 'notes.txt', 'README.md', 'dist']) assert.equal(fs.existsSync(path.join(f.destination, name)), false, name);
  fs.cpSync(path.join(f.directory, 'node_modules'), path.join(f.destination, 'node_modules'), { recursive: true });
  assert.deepEqual(createBuildIdentity(f.destination).info, before, 'restoring the exact locked engine reproduces the same build identity');
  fs.mkdirSync(path.join(f.destination, 'dist'));
  fs.writeFileSync(path.join(f.destination, 'dist/new.js'), 'new build');
  fs.mkdirSync(path.join(f.destination, '.react-game'));
  fs.writeFileSync(path.join(f.destination, '.react-game/build-state.json'), '{}');
  assert.deepEqual(verifyProjectHandoff(f.destination), result.manifest, 'generated install/build state does not change source evidence');
});

test('handoff inventory is deterministic and explicit extras do not change the source build identity', t => {
  const f = fixture(t);
  f.write('support/settings.data', 'explicit public extra');
  fs.chmodSync(path.join(f.directory, 'scripts/preview.cjs'), 0o755);
  const one = createProjectHandoff({ directory: f.directory, destination: f.destination, files: ['support'] });
  const two = createProjectHandoff({ directory: f.directory, destination: path.join(f.parent, 'second'), files: ['support/settings.data'] });
  assert.deepEqual(one.manifest, two.manifest);
  assert.ok(fs.readFileSync(one.manifestPath).equals(fs.readFileSync(two.manifestPath)));
  assert.equal(one.manifest.files.find(file => file.path === 'scripts/preview.cjs').executable, true);
  assert.equal(fs.statSync(path.join(f.destination, 'scripts/preview.cjs')).mode & 0o111, 0o111);
});

test('handoff preserves empty asset directories and does not alter a root entry build identity', t => {
  const f = fixture(t);
  const config = JSON.parse(fs.readFileSync(path.join(f.directory, 'react-game.config.json'), 'utf8'));
  config.paths.entry = 'main.js';
  f.write('react-game.config.json', config);
  fs.renameSync(path.join(f.directory, 'src/main.js'), path.join(f.directory, 'main.js'));
  fs.rmSync(path.join(f.directory, 'src'), { recursive: true });
  fs.rmSync(path.join(f.directory, 'public/assets'), { recursive: true });
  const before = createBuildIdentity(f.directory).info;
  const handoff = createProjectHandoff({ directory: f.directory, destination: f.destination });
  assert.ok(handoff.manifest.directories.includes('public'));
  assert.equal(fs.statSync(path.join(f.destination, 'public')).isDirectory(), true);
  fs.cpSync(path.join(f.directory, 'node_modules'), path.join(f.destination, 'node_modules'), { recursive: true });
  assert.deepEqual(createBuildIdentity(f.destination).info, before);
});

test('handoff refuses private inputs, symlinks and traversal before creating any destination', t => {
  const f = fixture(t);
  for (const files of [['.env'], ['.local-plans'], ['node_modules'], ['dist'], ['../project/package.json'], ['/absolute'], ['src\\main.js'], ['vendor/engine.tgz.'], new Array(1)]) {
    assert.throws(() => createProjectHandoff({ directory: f.directory, destination: f.destination, files }), /private|generated|reserved|relative|array/i);
    assert.equal(fs.existsSync(f.destination), false);
  }
  f.write('src/.env', 'private');
  assert.throws(() => createProjectHandoff({ directory: f.directory, destination: f.destination }), /private/i);
  fs.unlinkSync(path.join(f.directory, 'src/.env'));
  fs.symlinkSync(path.join(f.directory, 'notes.txt'), path.join(f.directory, 'src/linked.js'));
  assert.throws(() => createProjectHandoff({ directory: f.directory, destination: f.destination }), /symlink|symbolic/i);
  fs.unlinkSync(path.join(f.directory, 'src/linked.js'));
  fs.symlinkSync(path.join(f.directory, 'tests'), path.join(f.directory, 'extra'));
  assert.throws(() => createProjectHandoff({ directory: f.directory, destination: f.destination, files: ['extra/game.test.cjs'] }), /symlink|symbolic/i);
  assert.equal(fs.existsSync(f.destination), false);
});

test('handoff fails visibly on npm configuration instead of leaking credentials or changing build identity', t => {
  const f = fixture(t);
  f.write('.npmrc', '//registry.npmjs.org/:_authToken=private');
  assert.throws(() => createProjectHandoff({ directory: f.directory, destination: f.destination }), /Private.*\.npmrc/);
  assert.equal(fs.existsSync(f.destination), false);
});

test('handoff requires a matching pinned npm lock and validates local archive integrity', t => {
  const f = fixture(t);
  for (const mutate of [
    lock => { lock.lockfileVersion = 1; },
    lock => { lock.packages[''].version = '0.0.0'; },
    lock => { lock.packages[''].dependencies = {}; },
    lock => { lock.packages['node_modules/react-game'].integrity = 'sha512-AAAA'; },
    lock => { lock.packages['node_modules/react-game'].link = true; },
    lock => { lock.packages['node_modules/react-game'].resolved = 'file:../engine.tgz'; },
    lock => { lock.packages['node_modules/react-game'].resolved = 'https://user:token@example.com/engine.tgz'; },
  ]) {
    const lock = structuredClone(f.lock);
    mutate(lock);
    f.write('package-lock.json', lock);
    assert.throws(() => createProjectHandoff({ directory: f.directory, destination: f.destination }), /lock|relative|integrity|credential|pinned/i);
    assert.equal(fs.existsSync(f.destination), false);
  }
  f.write('package-lock.json', f.lock);
  fs.unlinkSync(path.join(f.directory, 'package-lock.json'));
  assert.throws(() => createProjectHandoff({ directory: f.directory, destination: f.destination }), /package-lock/);
});

test('ordinary semver ranges are accepted when the lock pins exact registry dependencies', t => {
  const f = fixture(t);
  f.manifest.dependencies.react = '^18.3.0';
  f.lock.packages[''].dependencies = f.manifest.dependencies;
  f.lock.packages['node_modules/react'] = { version: '18.3.1', resolved: 'https://registry.npmjs.org/react/-/react-18.3.1.tgz', integrity: 'sha512-AAAA' };
  f.write('package.json', f.manifest);
  f.write('package-lock.json', f.lock);
  assert.equal(createProjectHandoff({ directory: f.directory, destination: f.destination }).manifest.build.projectId, 'handoff-game');
});

test('handoff rejects stale installed engines even when their package version still matches', t => {
  const f = fixture(t);
  f.write('node_modules/react-game/dist/index.js', '// unrecorded engine edit');
  assert.throws(() => createProjectHandoff({ directory: f.directory, destination: f.destination }), /Installed engine differs/);
  assert.equal(fs.existsSync(f.destination), false);
  f.write('node_modules/react-game/dist/index.js', f.engine['dist/index.js']);
  f.write('node_modules/react-game/extra.js', '// stale installed file');
  assert.throws(() => createProjectHandoff({ directory: f.directory, destination: f.destination }), /Installed engine differs/);
});

test('handoff destinations cannot overwrite or recursively include the source project', t => {
  const f = fixture(t);
  for (const destination of [f.directory, f.parent, path.join(f.directory, 'handoff')]) {
    assert.throws(() => createProjectHandoff({ directory: f.directory, destination }), /outside/i);
  }
  fs.mkdirSync(f.destination);
  assert.throws(() => createProjectHandoff({ directory: f.directory, destination: f.destination }), /already exists/i);
  fs.writeFileSync(path.join(f.destination, '.keep'), 'preserve me');
  assert.throws(() => createProjectHandoff({ directory: f.directory, destination: f.destination }), /already exists/i);
  assert.equal(fs.readFileSync(path.join(f.destination, '.keep'), 'utf8'), 'preserve me');
  const link = path.join(f.parent, 'destination-link');
  fs.symlinkSync(f.destination, link);
  assert.throws(() => createProjectHandoff({ directory: f.directory, destination: link }), /already exists/i);
});

test('source verification catches missing, changed, added and substituted files', t => {
  const f = fixture(t);
  createProjectHandoff({ directory: f.directory, destination: f.destination });
  const source = path.join(f.destination, 'src/main.js');
  const original = fs.readFileSync(source);
  fs.writeFileSync(source, 'corrupted');
  assert.throws(() => verifyProjectHandoff(f.destination), /does not match/);
  fs.writeFileSync(source, original);
  fs.writeFileSync(path.join(f.destination, 'unexpected.txt'), 'unexpected');
  assert.throws(() => verifyProjectHandoff(f.destination), /Unexpected/);
  fs.unlinkSync(path.join(f.destination, 'unexpected.txt'));
  fs.unlinkSync(source);
  assert.throws(() => verifyProjectHandoff(f.destination), /ENOENT/);
  fs.symlinkSync(path.join(f.directory, 'src/main.js'), source);
  assert.throws(() => verifyProjectHandoff(f.destination), /symlink/);
});

test('source digest binds expected build identity and application metadata', t => {
  const f = fixture(t);
  const handoff = createProjectHandoff({ directory: f.directory, destination: f.destination });
  const original = fs.readFileSync(handoff.manifestPath);
  for (const mutate of [
    manifest => { manifest.build.buildId = 'sha256-' + '0'.repeat(64); },
    manifest => { manifest.build.appVersion = '9.9.9'; },
    manifest => { manifest.output = 'other-output'; },
    manifest => { manifest.files[0].executable = !manifest.files[0].executable; },
  ]) {
    const manifest = JSON.parse(original.toString());
    mutate(manifest);
    fs.writeFileSync(handoff.manifestPath, JSON.stringify(manifest));
    assert.throws(() => verifyProjectHandoff(f.destination), /digest does not match/);
  }
  fs.writeFileSync(handoff.manifestPath, original);
  assert.deepEqual(verifyProjectHandoff(f.destination), handoff.manifest);
});

test('destination replacement stops copying and rollback cannot follow the substituted symlink', t => {
  const f = fixture(t);
  const external = path.join(f.parent, 'external');
  fs.mkdirSync(external);
  fs.writeFileSync(path.join(external, 'keep.txt'), 'external work');
  const write = fs.writeFileSync;
  let replaced = false;
  fs.writeFileSync = function (filename, ...args) {
    const result = write.call(this, filename, ...args);
    if (!replaced && typeof filename === 'number' && fs.existsSync(path.join(f.destination, 'src/content.json'))) {
      replaced = true;
      fs.renameSync(path.join(f.destination, 'src'), path.join(f.parent, 'displaced-source'));
      fs.symlinkSync(external, path.join(f.destination, 'src'));
    }
    return result;
  };
  try {
    assert.throws(() => createProjectHandoff({ directory: f.directory, destination: f.destination }), /destination directory changed/);
  } finally { fs.writeFileSync = write; }
  assert.equal(replaced, true);
  assert.deepEqual(fs.readdirSync(external), ['keep.txt']);
  assert.equal(fs.readFileSync(path.join(external, 'keep.txt'), 'utf8'), 'external work');
  assert.equal(fs.lstatSync(path.join(f.destination, 'src')).isSymbolicLink(), true);
});

test('a failed handoff cleans owned files and preserves concurrent additions', t => {
  const f = fixture(t);
  const open = fs.openSync;
  fs.openSync = function (filename, ...args) {
    if (filename === path.join(f.destination, PROJECT_HANDOFF_FILE)) {
      fs.writeFileSync(path.join(f.destination, 'concurrent.txt'), 'keep concurrent work');
      throw new Error('Injected handoff write failure');
    }
    return open.call(this, filename, ...args);
  };
  try {
    assert.throws(() => createProjectHandoff({ directory: f.directory, destination: f.destination }), /Injected handoff/);
  } finally { fs.openSync = open; }
  assert.deepEqual(fs.readdirSync(f.destination), ['concurrent.txt']);
  assert.equal(fs.readFileSync(path.join(f.destination, 'concurrent.txt'), 'utf8'), 'keep concurrent work');
});
