const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawnSync } = require('node:child_process');
const { createRequire } = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const packagePath = require.resolve(process.env.REACT_GAME_PACKAGE || '../dist');
const packageRoot = path.resolve(path.dirname(packagePath), '..');
const packageRequire = createRequire(packagePath);
const run = (command, args, options = {}) => {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options });
  assert.equal(result.status, 0, `${command} ${args.join(' ')}\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
};

test('a packed public package generates a typed, bundled external manifest consumer', { timeout: 60000 }, t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'react-game-manifest-package-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const consumer = path.join(directory, 'consumer');
  fs.cpSync(path.join(__dirname, 'fixtures/manifest-consumer'), consumer, { recursive: true });
  const packed = JSON.parse(run('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', directory], {
    cwd: packageRoot,
    env: { ...process.env, npm_config_cache: path.join(directory, 'npm-cache'), npm_config_offline: 'true' },
  }));
  const modules = path.join(consumer, 'node_modules');
  fs.mkdirSync(modules);
  run('tar', ['-xzf', path.join(directory, packed[0].filename), '-C', directory]);
  fs.renameSync(path.join(directory, 'package'), path.join(modules, 'react-game'));

  // Copy only installed runtime/type packages; no symlink can expose engine source.
  for (const dependency of ['react', 'react-reconciler', 'scheduler', 'loose-envify', 'js-tokens']) {
    fs.cpSync(path.dirname(packageRequire.resolve(dependency + '/package.json')),
      path.join(modules, dependency), { recursive: true, dereference: true });
  }
  for (const dependency of ['@types/react', '@types/prop-types', 'csstype']) {
    fs.cpSync(path.dirname(require.resolve(dependency + '/package.json')),
      path.join(modules, dependency), { recursive: true, dereference: true });
  }
  assert.equal(fs.existsSync(path.join(modules, 'react-game/src')), false);
  assert.equal(fs.lstatSync(path.join(modules, 'react-game')).isSymbolicLink(), false);

  run(process.execPath, [path.join(modules, 'react-game/bin/react-game'),
    'generate-types', 'public/manifests'], { cwd: consumer });
  run(process.execPath, [require.resolve('typescript/bin/tsc'), '--noEmit', '-p', consumer], { cwd: consumer });

  // The bundler is a build tool; its module resolution is restricted to the consumer.
  run(process.execPath, [require.resolve('webpack-cli/bin/cli.js'), '--config',
    path.join(consumer, 'webpack.config.cjs')], {
    cwd: consumer,
    env: { ...process.env, NODE_PATH: path.dirname(path.dirname(require.resolve('webpack/package.json'))) },
  });
  assert.ok(fs.statSync(path.join(consumer, 'dist/bundle.js')).size > 0);
  assert.deepEqual(fs.readFileSync(path.join(consumer, 'dist/manifests/game_manifest.json')),
    fs.readFileSync(path.join(consumer, 'public/manifests/game_manifest.json')));
  assert.deepEqual(fs.readFileSync(path.join(consumer, 'dist/assets/parcel.svg')),
    fs.readFileSync(path.join(consumer, 'public/assets/parcel.svg')));
});
