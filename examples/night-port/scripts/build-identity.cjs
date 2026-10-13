const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

function filesUnder(root) {
  return fs.readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((entry) => {
      if (entry.name === 'node_modules' || entry.name === '.git') return [];
      const filename = path.join(root, entry.name);
      return entry.isDirectory() ? filesUnder(filename) : [filename];
    });
}

/** Content identity stays stable across checkouts and changes with uncommitted sources. */
function createBuildIdentity(appRoot, mode = 'production', engineRoot) {
  engineRoot ??= path.dirname(require.resolve('react-game/package.json', { paths: [appRoot] }));
  const applicationFiles = [
    ...filesUnder(path.join(appRoot, 'src')),
    ...['package.json', 'package-lock.json', 'tsconfig.json', 'webpack.config.cjs', 'index.html',
      'scripts/build-identity.cjs'].map((filename) => path.join(appRoot, filename)),
  ];
  const engineFiles = filesUnder(engineRoot);
  const hash = createHash('sha256').update(`react-game-build-v1\0${mode}\0`);
  for (const [prefix, root, files] of [['app', appRoot, applicationFiles], ['engine', engineRoot, engineFiles]]) {
    for (const filename of files.sort()) {
      const contents = fs.readFileSync(filename);
      hash.update(`${prefix}/${path.relative(root, filename).split(path.sep).join('/')}\0${contents.length}\0`);
      hash.update(contents);
    }
  }
  return {
    info: {
      buildId: `sha256-${hash.digest('hex')}`,
      mode,
      appVersion: JSON.parse(fs.readFileSync(path.join(appRoot, 'package.json'), 'utf8')).version,
      engineVersion: JSON.parse(fs.readFileSync(path.join(engineRoot, 'package.json'), 'utf8')).version,
    },
    files: [...applicationFiles, ...engineFiles],
    directories: [path.join(appRoot, 'src'), engineRoot],
  };
}

class BuildIdentityPlugin {
  apply(compiler) {
    const { DefinePlugin, Compilation, sources } = compiler.webpack;
    let identity;
    compiler.hooks.beforeCompile.tap('BuildIdentityPlugin', () => {
      identity = createBuildIdentity(compiler.context, compiler.options.mode);
    });
    new DefinePlugin({
      __REACT_GAME_BUILD_ID__: DefinePlugin.runtimeValue(() => JSON.stringify(identity.info.buildId), true),
    }).apply(compiler);
    compiler.hooks.thisCompilation.tap('BuildIdentityPlugin', (compilation) => {
      const current = identity;
      for (const filename of current.files) compilation.fileDependencies.add(filename);
      for (const directory of current.directories) compilation.contextDependencies.add(directory);
      compilation.hooks.processAssets.tap({
        name: 'BuildIdentityPlugin', stage: Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL,
      }, () => {
        compilation.emitAsset('build-info.json', new sources.RawSource(JSON.stringify(current.info, null, 2) + '\n'));
      });
    });
  }
}

module.exports = { createBuildIdentity, BuildIdentityPlugin };
