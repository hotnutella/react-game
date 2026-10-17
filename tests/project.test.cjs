const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawnSync } = require('node:child_process');
const { gzipSync } = require('node:zlib');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const packagePath = require.resolve(process.env.REACT_GAME_PACKAGE || '../dist');
const packageRoot = path.resolve(path.dirname(packagePath), '..');
const { PROJECT_CONFIG_FILE, validateProjectConfig, readProjectConfig, createProject } = require(path.join(packageRoot, 'project'));
const enginePackage = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
const executable = path.join(packageRoot, 'bin/react-game');

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'react-game-project-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function config() {
  return {
    schemaVersion: 1,
    id: 'my-game',
    engine: { package: 'react-game', version: enginePackage.version },
    paths: { entry: 'src/main.tsx', assets: 'public', output: 'dist' },
    operations: {
      dev: { command: 'npm', args: ['run', 'dev'] },
      check: { command: 'npm', args: ['run', 'check'] },
      build: { command: 'npm', args: ['run', 'build'] },
      preview: { command: 'npm', args: ['run', 'preview'] },
    },
  };
}

function run(...args) {
  return spawnSync(process.execPath, [executable, ...args], { encoding: 'utf8' });
}

test('public project config validates operation metadata without executing or mutating it', () => {
  assert.equal(PROJECT_CONFIG_FILE, 'react-game.config.json');
  const value = config();
  value.operations.check.args.push('literal;argument', '$(not-a-command)');
  const original = JSON.parse(JSON.stringify(value));
  const validated = validateProjectConfig(value);
  assert.deepEqual(validated, original);
  validated.operations.check.args.push('detached');
  validated.paths.output = 'other-output';
  assert.deepEqual(value, original);
});

test('config validation reports version, engine compatibility, ID and unknown-field mistakes', () => {
  const cases = [
    [value => { value.schemaVersion = 2; }, /schemaVersion/i],
    [value => { value.id = 'My Game'; }, /id/i],
    [value => { value.id = 'a'.repeat(65); }, /id/i],
    [value => { value.id = '-game'; }, /id/i],
    [value => { value.id = 'game--demo'; }, /id/i],
    [value => { value.engine.package = 'another-engine'; }, /engine/i],
    [value => { value.engine.version = '^' + enginePackage.version; }, /version/i],
    [value => { value.engine.version = '999.0.0'; }, /version/i],
    [value => { value.scehmaVersion = 1; }, /scehmaVersion/i],
    [value => { value.engine.versions = enginePackage.version; }, /versions/i],
    [value => { value.paths.assetsPath = 'public'; }, /assetsPath/i],
    [value => { value.operations.deploy = { command: 'npm', args: [] }; }, /deploy/i],
    [value => { value.operations.check.shell = true; }, /shell/i],
  ];
  for (const [change, message] of cases) {
    const value = config();
    change(value);
    const original = JSON.parse(JSON.stringify(value));
    assert.throws(() => validateProjectConfig(value), message);
    assert.deepEqual(value, original, 'invalid configuration must remain unchanged');
  }
  for (const value of [null, [], 'config', 1]) assert.throws(() => validateProjectConfig(value), /config|object/i);
});

test('project paths cannot escape the project or let output replace source or assets', () => {
  for (const field of ['entry', 'assets', 'output']) {
    for (const unsafe of ['', '.', '..', '../escape', '/absolute', 'C:\\escape', 'src/../escape', 'src\\escape', 'NODE_MODULES/cache', '.GIT/objects', '.react-game/output']) {
      const value = config();
      value.paths[field] = unsafe;
      assert.throws(() => validateProjectConfig(value), /paths|entry|assets|output/i, `${field}: ${unsafe}`);
    }
  }
  for (const output of ['src', 'src/main.tsx', 'public', 'public/build']) {
    const value = config();
    value.paths.output = output;
    assert.throws(() => validateProjectConfig(value), /output|overlap/i, output);
  }
  const outputContainsAssets = config();
  outputContainsAssets.paths.assets = 'dist/assets';
  assert.throws(() => validateProjectConfig(outputContainsAssets), /output|overlap/i);
});

test('all supported operations require an executable and a separate string argument list', () => {
  for (const operation of ['dev', 'check', 'build', 'preview']) {
    for (const invalid of [undefined, null, [], { command: '', args: [] }, { command: '   ', args: [] },
      { command: 'npm run build', args: [] }, { command: 'npm;echo', args: [] },
      { command: 'npm', args: 'run build' }, { command: 'npm', args: [1] },
      { command: 'npm', args: new Array(2) },
      { command: 'npm', args: ['line\nbreak'] }, { command: 'npm', args: ['null\0byte'] }]) {
      const value = config();
      if (invalid === undefined) delete value.operations[operation];
      else value.operations[operation] = invalid;
      assert.throws(() => validateProjectConfig(value), /operations|command|args/i, operation);
    }
  }
});

test('reading config validates JSON and reports the project file for missing or malformed input', t => {
  const directory = fixture(t);
  const filename = path.join(directory, PROJECT_CONFIG_FILE);
  assert.throws(() => readProjectConfig(directory), /react-game\.config\.json/);
  fs.writeFileSync(filename, '{');
  assert.throws(() => readProjectConfig(directory), /react-game\.config\.json/);
  fs.writeFileSync(filename, JSON.stringify(config()));
  assert.deepEqual(readProjectConfig(directory), config());
  fs.writeFileSync(filename, JSON.stringify({ ...config(), schemaVersion: 999 }));
  assert.throws(() => readProjectConfig(directory), /schemaVersion/i);
});

test('reading config rejects symlinks in existing project paths before a build can clean source', t => {
  const directory = fixture(t);
  fs.writeFileSync(path.join(directory, PROJECT_CONFIG_FILE), JSON.stringify(config()));
  fs.mkdirSync(path.join(directory, 'src'));
  fs.writeFileSync(path.join(directory, 'src/main.tsx'), 'keep source');
  const output = path.join(directory, 'dist');
  fs.symlinkSync(path.join(directory, 'src'), output, 'dir');
  assert.throws(() => readProjectConfig(directory), /symlink|symbolic|link/i);
  assert.equal(fs.readFileSync(path.join(directory, 'src/main.tsx'), 'utf8'), 'keep source');
  fs.unlinkSync(output);
  fs.symlinkSync(os.tmpdir(), output, 'dir');
  assert.throws(() => readProjectConfig(directory), /symlink|symbolic|link/i);
  fs.unlinkSync(output);
  fs.symlinkSync(path.join(directory, 'missing-output'), output, 'dir');
  assert.throws(() => readProjectConfig(directory), /symlink|symbolic|link/i);
  fs.unlinkSync(output);
  const value = config();
  value.paths.assets = 'linked/assets';
  fs.writeFileSync(path.join(directory, PROJECT_CONFIG_FILE), JSON.stringify(value));
  fs.symlinkSync(os.tmpdir(), path.join(directory, 'linked'), 'dir');
  assert.throws(() => readProjectConfig(directory), /symlink|symbolic|link/i);
});

test('createProject returns a self-contained project with an exact public engine dependency', t => {
  const directory = path.join(fixture(t), 'my-game');
  const result = createProject({ directory });
  assert.equal(result.directory, directory);
  assert.equal(result.configPath, path.join(directory, PROJECT_CONFIG_FILE));
  assert.equal(result.config.id, 'my-game');
  assert.deepEqual(result.config, readProjectConfig(directory));
  assert.ok(result.files.includes(PROJECT_CONFIG_FILE));
  assert.ok(result.files.includes('package.json'));
  assert.equal(new Set(result.files).size, result.files.length);
  for (const file of result.files) {
    assert.equal(path.isAbsolute(file), false);
    assert.equal(file.split(/[\\/]/).includes('..'), false);
    assert.equal(fs.statSync(path.join(directory, file)).isFile(), true, file);
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
  assert.equal(manifest.name, 'my-game');
  assert.equal(manifest.dependencies['react-game'], enginePackage.version);
  assert.equal(fs.existsSync(path.join(directory, 'node_modules')), false, 'creation must not install packages');
  assert.equal(fs.existsSync(path.join(directory, 'package-lock.json')), false);
  assert.equal(fs.existsSync(path.join(directory, result.config.paths.entry)), true);
  assert.equal(fs.statSync(path.join(directory, result.config.paths.assets)).isDirectory(), true);
});

test('creation accepts an empty existing directory and an explicit ID for an unsuitable directory name', t => {
  const directory = path.join(fixture(t), 'My Prototype');
  fs.mkdirSync(directory);
  assert.throws(() => createProject({ directory }), /id/i);
  assert.deepEqual(fs.readdirSync(directory), []);
  const result = createProject({ directory, id: 'my-prototype' });
  assert.equal(result.config.id, 'my-prototype');
  assert.equal(readProjectConfig(directory).id, 'my-prototype');
});

test('creation refuses any occupied directory, including hidden files, without modifying it', t => {
  const parent = fixture(t);
  for (const existing of ['src.txt', '.keep']) {
    const directory = path.join(parent, existing === '.keep' ? 'hidden-game' : 'occupied-game');
    fs.mkdirSync(directory);
    fs.writeFileSync(path.join(directory, existing), 'keep me');
    assert.throws(() => createProject({ directory }), /empty|exist|occupied/i);
    assert.deepEqual(fs.readdirSync(directory), [existing]);
    assert.equal(fs.readFileSync(path.join(directory, existing), 'utf8'), 'keep me');
  }
});

test('creation refuses file and symlink targets without changing the target contents', t => {
  const parent = fixture(t);
  const file = path.join(parent, 'file-game');
  fs.writeFileSync(file, 'existing file');
  assert.throws(() => createProject({ directory: file }), /directory|exist/i);
  assert.equal(fs.readFileSync(file, 'utf8'), 'existing file');
  const target = path.join(parent, 'actual-game');
  fs.mkdirSync(target);
  const link = path.join(parent, 'linked-game');
  fs.symlinkSync(target, link, 'dir');
  assert.throws(() => createProject({ directory: link }), /symbolic|symlink|link|directory/i);
  assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
  assert.deepEqual(fs.readdirSync(target), []);
  const dangling = path.join(parent, 'dangling-game');
  fs.symlinkSync(path.join(parent, 'absent-game'), dangling, 'dir');
  assert.throws(() => createProject({ directory: dangling }), /symbolic|symlink|link|directory/i);
  assert.equal(fs.lstatSync(dangling).isSymbolicLink(), true);
  assert.equal(fs.existsSync(path.join(parent, 'absent-game')), false);
});

test('invalid IDs and missing local engine archives leave no partial project', t => {
  const parent = fixture(t);
  const directory = path.join(parent, 'new-game');
  assert.throws(() => createProject({ directory, id: 'INVALID' }), /id/i);
  assert.equal(fs.existsSync(directory), false);
  assert.throws(() => createProject({ directory, enginePackage: path.join(parent, 'missing.tgz') }), /package|archive|ENOENT|exist/i);
  assert.equal(fs.existsSync(directory), false);
});

test('local archives must identify the exact engine package before any project files are written', t => {
  const parent = fixture(t);
  const archiveContents = path.join(parent, 'archive');
  fs.mkdirSync(path.join(archiveContents, 'package'), { recursive: true });
  const archive = path.join(parent, 'engine.tgz');
  const directory = path.join(parent, 'archive-game');
  for (const manifest of [
    { name: 'unrelated-package', version: enginePackage.version },
    { name: 'react-game', version: '999.0.0' },
    {},
  ]) {
    fs.writeFileSync(path.join(archiveContents, 'package/package.json'), JSON.stringify(manifest));
    const packed = spawnSync('tar', ['-czf', archive, '-C', archiveContents, 'package'], { encoding: 'utf8' });
    assert.equal(packed.status, 0, packed.stderr);
    assert.throws(() => createProject({ directory, enginePackage: archive }), /enginePackage|react-game|version/i);
    assert.equal(fs.existsSync(directory), false);
  }
  fs.writeFileSync(archive, 'not an archive');
  assert.throws(() => createProject({ directory, enginePackage: archive }), /enginePackage|archive/i);
  assert.equal(fs.existsSync(directory), false);
});

test('an archive cannot replace its validated package identity through a tar path alias', t => {
  const parent = fixture(t);
  const directory = path.join(parent, 'alias-game');
  const archive = path.join(parent, 'engine.tgz');
  function tarEntry(name, manifest) {
    const contents = Buffer.from(JSON.stringify(manifest));
    const header = Buffer.alloc(512);
    header.write(name, 0, 100);
    header.write('0000644\0', 100, 8);
    header.write('0000000\0', 108, 8);
    header.write('0000000\0', 116, 8);
    header.write(contents.length.toString(8).padStart(11, '0') + '\0', 124, 12);
    header.write('00000000000\0', 136, 12);
    header.fill(32, 148, 156);
    header.write('0', 156, 1);
    header.write('ustar\0', 257, 6);
    header.write('00', 263, 2);
    const checksum = header.reduce((total, byte) => total + byte, 0);
    header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
    return Buffer.concat([header, contents, Buffer.alloc((512 - contents.length % 512) % 512)]);
  }
  for (const alias of ['package/./package.json', 'package/PACKAGE.JSON', 'package/package.json.', 'package/package.json ']) {
    fs.writeFileSync(archive, gzipSync(Buffer.concat([
      tarEntry('package/package.json', { name: 'react-game', version: enginePackage.version }),
      tarEntry(alias, { name: 'another-package', version: '999.0.0' }),
      Buffer.alloc(1024),
    ])));
    const listing = spawnSync('tar', ['-tzf', archive], { encoding: 'utf8' });
    assert.equal(listing.status, 0, listing.stderr);
    assert.ok(listing.stdout.includes(alias), `Test archive must contain alias: ${alias}`);
    assert.throws(() => createProject({ directory, enginePackage: archive }), /enginePackage|path|normalized/i, alias);
    assert.equal(fs.existsSync(directory), false, alias);
  }
});

test('a failed write removes only files created by this operation and preserves an existing empty root', t => {
  const parent = fixture(t);
  const open = fs.openSync;
  for (const existed of [false, true]) {
    const directory = path.join(parent, existed ? 'existing-game' : 'new-game');
    if (existed) fs.mkdirSync(directory);
    fs.openSync = function (filename, ...args) {
      if (filename === path.join(directory, PROJECT_CONFIG_FILE)) {
        throw Object.assign(new Error('Simulated write failure'), { code: 'EACCES' });
      }
      return open.call(this, filename, ...args);
    };
    try {
      assert.throws(() => createProject({ directory }), /Simulated write failure/);
      assert.equal(fs.existsSync(directory), existed);
      if (existed) assert.deepEqual(fs.readdirSync(directory), []);
    } finally {
      fs.openSync = open;
    }
  }
});

test('rollback finishes cleanup if a file created earlier has already been removed', t => {
  const directory = path.join(fixture(t), 'interrupted-game');
  const open = fs.openSync;
  let removed = false;
  fs.openSync = function (filename, ...args) {
    if (filename === path.join(directory, PROJECT_CONFIG_FILE)) {
      const existing = fs.readdirSync(directory, { withFileTypes: true }).find(entry => entry.isFile());
      assert.ok(existing, 'failure should happen after a template file was written');
      fs.unlinkSync(path.join(directory, existing.name));
      removed = true;
      throw new Error('Simulated interrupted creation');
    }
    return open.call(this, filename, ...args);
  };
  try {
    assert.throws(() => createProject({ directory }), /Simulated interrupted creation/);
    assert.equal(removed, true);
    assert.equal(fs.existsSync(directory), false, 'remaining created files and directories should still be removed');
  } finally {
    fs.openSync = open;
  }
});

test('CLI creation uses the shared configuration and prints install and run instructions', t => {
  const directory = path.join(fixture(t), 'cli-game');
  const result = run('create', directory, '--id', 'chosen-game');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readProjectConfig(directory).id, 'chosen-game');
  assert.match(result.stdout, /npm install/);
  assert.match(result.stdout, /npm run dev/);
  assert.equal(fs.existsSync(path.join(directory, 'node_modules')), false);
  const help = run('--help');
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /create/);
  assert.match(help.stdout, /--engine-package/);
});

test('CLI rejects missing or malformed create arguments before writing files', t => {
  const directory = path.join(fixture(t), 'invalid-game');
  const missing = run('create');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /directory/i);
  for (const args of [
    ['--id'], ['--id', ''], ['--id', 'INVALID'], ['--id', 'valid', '--id', 'another'],
    ['--engine-package'], ['--engine-package', ''], ['--unknown'], ['extra-directory'],
  ]) {
    const result = run('create', directory, ...args);
    assert.equal(result.status, 1, args.join(' '));
    assert.match(result.stderr, /error/i);
    assert.equal(fs.existsSync(directory), false);
  }
});
