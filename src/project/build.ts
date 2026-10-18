import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { readProjectConfig, PROJECT_CONFIG_FILE } from './index';
import type { ProjectBuildDiagnostic } from './diagnostics';

/** Relative public JSON asset shared by static exports and the local status endpoint. */
export const PROJECT_BUILD_STATE_ASSET = '__react_game__/build-state.json';

export interface BuildInfo {
  buildId: string;
  mode: string;
  projectId: string;
  appVersion: string;
  engineVersion: string;
}

export interface BuildIdentity {
  info: BuildInfo;
  files: string[];
  directories: string[];
}

const ignoredDirectories = new Set(['node_modules', '.git', '.react-game', '.local-plans']);

/**
 * Hash the entry's source directory, assets, scripts, root build configuration,
 * package/lock files and the installed engine. Paths, timestamps and Git state are
 * not part of identity. Keep application source beside the configured entry.
 */
export function createBuildIdentity(directory: string, mode = 'production', engineRoot?: string): BuildIdentity {
  const root = fs.realpathSync(path.resolve(directory));
  const config = readProjectConfig(root);
  const installedEngine = fs.realpathSync(engineRoot ?? path.dirname(require.resolve('react-game/package.json', { paths: [root] })));
  const files = new Set<string>();
  const directories = new Set<string>();
  const output = path.resolve(root, config.paths.output);
  const includeTree = (location: string, target: Set<string>, optional = false) => {
    let stat: fs.Stats;
    try { stat = fs.lstatSync(location); }
    catch (error) {
      if (optional && (error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    if (stat.isSymbolicLink()) throw new Error(`Build inputs must not contain symbolic links: ${location}`);
    if (stat.isDirectory()) {
      directories.add(location);
      for (const name of fs.readdirSync(location).sort()) {
        const filename = path.join(location, name);
        if (ignoredDirectories.has(name) || filename === output) continue;
        includeTree(filename, target);
      }
    } else if (stat.isFile()) target.add(location);
    else throw new Error(`Unsupported build input: ${location}`);
  };
  const sourceDirectory = path.dirname(path.resolve(root, config.paths.entry));
  if (sourceDirectory === root) {
    // A root entry should not pull test reports, archives or unrelated files into
    // its identity. Conventional root source modules are included explicitly.
    for (const name of fs.readdirSync(root).sort()) {
      if (/\.(?:[cm]?[jt]sx?|json)$/.test(name) && fs.lstatSync(path.join(root, name)).isFile()) files.add(path.join(root, name));
    }
  } else includeTree(sourceDirectory, files);
  includeTree(path.resolve(root, config.paths.assets), files);
  includeTree(path.join(root, 'scripts'), files, true);
  for (const name of fs.readdirSync(root).sort()) {
    if ([PROJECT_CONFIG_FILE, 'package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'index.html', '.npmrc'].includes(name) ||
      /^(?:tsconfig(?:\.[\w-]+)?\.json|webpack\.config\.[cm]?[jt]s|babel\.config\.[cm]?[jt]s)$/.test(name)) {
      includeTree(path.join(root, name), files);
    }
  }
  const engineFiles = new Set<string>();
  includeTree(installedEngine, engineFiles);
  const hash = createHash('sha256').update(`react-game-build-v2\0${mode}\0`);
  for (const [prefix, base, collection] of [['app', root, files], ['engine', installedEngine, engineFiles]] as const) {
    for (const filename of [...collection].sort()) {
      const contents = fs.readFileSync(filename);
      hash.update(`${prefix}/${path.relative(base, filename).split(path.sep).join('/')}\0${contents.length}\0`);
      hash.update(contents);
    }
  }
  return {
    info: {
      buildId: `sha256-${hash.digest('hex')}`, mode, projectId: config.id,
      appVersion: JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version,
      engineVersion: JSON.parse(fs.readFileSync(path.join(installedEngine, 'package.json'), 'utf8')).version,
    },
    files: [...files, ...engineFiles].sort(),
    directories: [...directories].sort(),
  };
}

function notify(status: 'building' | 'succeeded' | 'failed', details: { buildId?: string; requestedBuildId?: string | null; attemptId?: string; error?: string } = {}): void {
  if (process.connected && process.send) process.send({ type: 'react-game:build', status, ...details }, () => {});
}

/** Webpack adapter; webpack is supplied by the consumer rather than imported. */
export class BuildIdentityPlugin {
  apply(compiler: any): void {
    const { DefinePlugin, Compilation, sources } = compiler.webpack;
    let identity: BuildIdentity | undefined;
    let attemptId: string | undefined;
    let compilingAttemptId: string | undefined;
    let requestedBuildId: string | null = null;
    let pending = false;
    const compilations = new WeakMap<object, { identity: BuildIdentity; attemptId: string | undefined }>();
    const clearMetadata = () => {
      // In-memory dev output has its own filesystem; disk output must also lose
      // success metadata immediately, even when webpack does not emit on errors.
      const filesystem = compiler.outputFileSystem;
      if (typeof filesystem?.unlinkSync === 'function') {
        for (const name of ['build-info.json', PROJECT_BUILD_STATE_ASSET]) {
          try { filesystem.unlinkSync(path.join(compiler.options.output.path, name)); } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          }
        }
      }
    };
    compiler.hooks.invalid.tap('BuildIdentityPlugin', () => {
      clearMetadata();
      attemptId = randomUUID();
      pending = true;
      requestedBuildId = null;
      notify('building', { attemptId, requestedBuildId });
    });
    compiler.hooks.beforeCompile.tap('BuildIdentityPlugin', () => {
      clearMetadata();
      if (!pending) attemptId = randomUUID();
      compilingAttemptId = attemptId;
      pending = true;
      requestedBuildId = null;
      notify('building', { attemptId, requestedBuildId });
      identity = undefined;
      identity = createBuildIdentity(compiler.context, compiler.options.mode);
      requestedBuildId = identity.info.buildId;
      notify('building', { attemptId, requestedBuildId });
    });
    new DefinePlugin({
      __REACT_GAME_BUILD_ID__: DefinePlugin.runtimeValue(() => JSON.stringify(identity?.info.buildId), true),
      __REACT_GAME_PROJECT_ID__: DefinePlugin.runtimeValue(() => JSON.stringify(identity?.info.projectId), true),
    }).apply(compiler);
    compiler.hooks.thisCompilation.tap('BuildIdentityPlugin', (compilation: any) => {
      const current = identity!;
      compilations.set(compilation, { identity: current, attemptId: compilingAttemptId });
      for (const filename of current.files) compilation.fileDependencies.add(filename);
      for (const directory of current.directories) compilation.contextDependencies.add(directory);
      compilation.hooks.processAssets.tap({
        name: 'BuildIdentityPlugin', stage: Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL,
      }, () => {
        compilation.emitAsset('build-info.json', new sources.RawSource(JSON.stringify(current.info, null, 2) + '\n'));
        const diagnostic: ProjectBuildDiagnostic = {
          protocolVersion: 1, projectId: current.info.projectId, status: 'succeeded',
          requestedBuildId: current.info.buildId, lastSuccessfulBuildId: current.info.buildId,
          attemptId: null, error: null,
        };
        // A plain static host can serve the same protocol without a tooling server.
        // No compilation timestamp or random attempt ID changes immutable bytes.
        compilation.emitAsset(PROJECT_BUILD_STATE_ASSET, new sources.RawSource(JSON.stringify(diagnostic, null, 2) + '\n'));
      });
    });
    compiler.hooks.done.tap('BuildIdentityPlugin', (stats: any) => {
      const completed = compilations.get(stats.compilation);
      // A watcher may invalidate while the preceding compilation is finishing.
      // That obsolete result must not overwrite the new attempt's state.
      if (!completed || completed.attemptId !== attemptId) return;
      pending = false;
      if (stats.hasErrors()) {
        clearMetadata();
        notify('failed', { attemptId, requestedBuildId, error: stats.toString({ all: false, errors: true }) });
      } else notify('succeeded', { attemptId, requestedBuildId, buildId: completed.identity.info.buildId });
    });
    compiler.hooks.failed.tap('BuildIdentityPlugin', (error: Error) => {
      if (compilingAttemptId !== attemptId) return;
      clearMetadata();
      pending = false;
      notify('failed', { attemptId, requestedBuildId, error: error.message });
    });
  }
}
