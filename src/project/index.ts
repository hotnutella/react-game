import * as fs from 'node:fs';
import * as path from 'node:path';
import { gunzipSync } from 'node:zlib';

export const PROJECT_CONFIG_FILE = 'react-game.config.json';
const packageRoot = path.resolve(__dirname, '../..');
const engineVersion: string = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8')).version;
const operationNames = ['dev', 'check', 'build', 'preview'] as const;

export interface ProjectOperation {
  /** Executable and literal arguments, resolved from the project. No shell syntax. */
  command: string;
  args: string[];
}

export interface ProjectConfig {
  schemaVersion: 1;
  id: string;
  /** Version 1 supports this exact engine release. */
  engine: { package: 'react-game'; version: string };
  /** Normalized project-relative paths. Assets are copied to the output root. */
  paths: { entry: string; assets: string; output: string };
  operations: Record<typeof operationNames[number], ProjectOperation>;
}

export interface CreateProjectOptions {
  directory: string;
  id?: string;
  /** Optional local npm .tgz for the same engine release; copied into vendor/. */
  enginePackage?: string;
}

export interface CreateProjectResult {
  directory: string;
  configPath: string;
  files: string[];
  config: ProjectConfig;
}

function object(value: unknown, field: string, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${field} must be an object`);
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!keys.includes(key)) throw new Error(`Unknown ${field}.${key}`);
  }
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) throw new Error(`${field}.${key} is required`);
  }
  return record;
}

function projectId(value: unknown): asserts value is string {
  if (typeof value !== 'string' || value.length > 64 || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(value)) {
    throw new Error('id must be 1–64 lowercase letters, digits or single hyphens, starting with a letter; pass --id for other directory names');
  }
}

function relativePath(value: unknown, field: string): asserts value is string {
  if (typeof value !== 'string' || !value || /[\\:\x00-\x1f\x7f]/.test(value) || value.startsWith('/') ||
    value.split('/').some(part => !part || part === '.' || part === '..') ||
    value.split('/').some(part => ['node_modules', '.git', '.react-game'].includes(part.toLowerCase()) || /[. ]$/.test(part))) {
    throw new Error(`${field} must be a normalized relative path inside the project (no '.', '..', backslashes, node_modules, .git or .react-game)`);
  }
}

function overlaps(a: string, b: string): boolean {
  // Also reject case-only collisions for projects copied to case-insensitive filesystems.
  a = a.toLowerCase(); b = b.toLowerCase();
  return a === b || a.startsWith(b + '/') || b.startsWith(a + '/');
}

/** Validate and detach a version-1 project configuration. Does not execute operations. */
export function validateProjectConfig(value: unknown): ProjectConfig {
  const config = object(value, 'config', ['schemaVersion', 'id', 'engine', 'paths', 'operations']);
  if (config.schemaVersion !== 1) throw new Error('schemaVersion must be 1');
  projectId(config.id);
  const engine = object(config.engine, 'engine', ['package', 'version']);
  if (engine.package !== 'react-game') throw new Error('engine.package must be react-game');
  if (engine.version !== engineVersion) throw new Error(`engine.version must be ${engineVersion}; this tool supports that exact release`);
  const paths = object(config.paths, 'paths', ['entry', 'assets', 'output']);
  for (const key of ['entry', 'assets', 'output']) relativePath(paths[key], `paths.${key}`);
  const locations = paths as ProjectConfig['paths'];
  if (overlaps(locations.entry, locations.assets) || overlaps(locations.output, locations.entry) || overlaps(locations.output, locations.assets)) {
    throw new Error('paths.entry, paths.assets and paths.output must not overlap');
  }
  for (const value of Object.values(locations)) {
    if ([PROJECT_CONFIG_FILE, 'package.json', 'package-lock.json'].some(reserved => overlaps(value, reserved))) {
      throw new Error('paths must not overlap project configuration or package files');
    }
  }
  const operations = object(config.operations, 'operations', operationNames);
  for (const name of operationNames) {
    const operation = object(operations[name], `operations.${name}`, ['command', 'args']);
    if (typeof operation.command !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(operation.command)) {
      throw new Error(`operations.${name}.command must be a bare executable name, without shell syntax`);
    }
    if (!Array.isArray(operation.args) || Array.from(operation.args).some(arg => typeof arg !== 'string' || /[\x00\r\n]/.test(arg))) {
      throw new Error(`operations.${name}.args must be an array of literal single-line strings`);
    }
  }
  return JSON.parse(JSON.stringify(config)) as ProjectConfig;
}

export function readProjectConfig(directory: string): ProjectConfig {
  const filename = path.resolve(directory, PROJECT_CONFIG_FILE);
  try {
    const config = validateProjectConfig(JSON.parse(fs.readFileSync(filename, 'utf8')));
    const root = fs.realpathSync(directory);
    for (const [key, relative] of Object.entries(config.paths)) {
      let current = root;
      const parts = relative.split('/');
      for (let index = 0; index < parts.length; index++) {
        current = path.join(current, parts[index]);
        let stat: fs.Stats;
        try { stat = fs.lstatSync(current); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') break;
          throw error;
        }
        if (stat.isSymbolicLink()) throw new Error(`paths.${key} must not contain a symlink: ${current}`);
        if (index < parts.length - 1 && !stat.isDirectory()) throw new Error(`paths.${key} has a non-directory parent: ${current}`);
        if (index === parts.length - 1 && (key === 'entry' ? !stat.isFile() : !stat.isDirectory())) {
          throw new Error(`paths.${key} must point to ${key === 'entry' ? 'a file' : 'a directory'}`);
        }
      }
    }
    return config;
  } catch (error) {
    throw new Error(`Cannot read ${filename}: ${(error as Error).message}`);
  }
}

function starterConfig(id: string): ProjectConfig {
  return validateProjectConfig({
    schemaVersion: 1, id, engine: { package: 'react-game', version: engineVersion },
    paths: { entry: 'src/main.tsx', assets: 'public', output: 'dist' },
    operations: {
      dev: { command: 'webpack', args: ['serve', '--config', 'webpack.config.cjs', '--mode', 'development'] },
      check: { command: 'tsc', args: ['--noEmit'] },
      build: { command: 'webpack', args: ['--config', 'webpack.config.cjs', '--mode', 'production'] },
      preview: { command: 'node', args: ['scripts/preview.cjs'] },
    },
  });
}

function engineArchive(filename: string): Buffer {
  const resolved = path.resolve(filename);
  if (!resolved.endsWith('.tgz') || !fs.statSync(resolved).isFile()) throw new Error('enginePackage must be a local .tgz file');
  if (fs.statSync(resolved).size > 64 * 1024 * 1024) throw new Error('enginePackage exceeds the 64 MiB archive limit');
  const archive = fs.readFileSync(resolved);
  // Inspect only the standard npm package manifest; never extract archive paths.
  const tar = gunzipSync(archive, { maxOutputLength: 128 * 1024 * 1024 });
  let manifest: { name?: string; version?: string } | undefined;
  const entryNames = new Set<string>();
  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every(byte => byte === 0)) {
      if (!tar.subarray(offset).every(byte => byte === 0)) throw new Error('enginePackage has data after the tar end marker');
      break;
    }
    const field = (start: number, end: number) => header.subarray(start, end).toString().replace(/\0.*$/, '');
    const prefix = field(345, 500);
    const name = (prefix ? prefix + '/' : '') + field(0, 100);
    // npm can normalize aliases or honor extension headers during extraction.
    // Accept only regular entries with unambiguous paths, so inspected identity
    // and installed identity cannot disagree. The creator never extracts files.
    if (![0, 48, 53].includes(header[156])) throw new Error('enginePackage must use regular tar files/directories without extension headers or links');
    const entryPath = name.replace(/\/$/, '');
    if (entryPath !== 'package' && !entryPath.startsWith('package/')) throw new Error('enginePackage tar entries must be inside package/');
    if (entryPath.includes('\\') || entryPath.split('/').some(part => !part || part === '.' || part === '..' || /[. ]$/.test(part))) {
      throw new Error('enginePackage contains a non-normalized tar path');
    }
    const portableName = entryPath.toLowerCase();
    if (entryNames.has(portableName)) throw new Error('enginePackage contains duplicate or case-alias tar paths');
    entryNames.add(portableName);
    const checksum = field(148, 156).trim();
    const sum = header.reduce((total, byte, index) => total + (index >= 148 && index < 156 ? 32 : byte), 0);
    if (!/^[0-7]+$/.test(checksum) || parseInt(checksum, 8) !== sum) throw new Error('enginePackage contains an invalid tar checksum');
    const sizeText = header.subarray(124, 136).toString().replace(/\0.*$/, '').trim();
    if (!/^[0-7]+$/.test(sizeText)) throw new Error('enginePackage contains an invalid tar entry');
    const size = parseInt(sizeText, 8);
    if (offset + 512 + size > tar.length) throw new Error('enginePackage contains a truncated tar entry');
    if (name === 'package/package.json') {
      if (manifest || (header[156] !== 0 && header[156] !== 48)) throw new Error('enginePackage must contain one regular package/package.json');
      manifest = JSON.parse(tar.subarray(offset + 512, offset + 512 + size).toString());
    }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  if (manifest?.name !== 'react-game' || manifest?.version !== engineVersion) {
    throw new Error(`enginePackage must contain react-game version ${engineVersion}`);
  }
  return archive;
}

function templateFiles(): Map<string, Buffer> {
  const root = path.join(packageRoot, 'templates/starter');
  const files = new Map<string, Buffer>();
  const visit = (relative: string) => {
    for (const entry of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) visit(name);
      else if (entry.isFile()) files.set(name === 'gitignore' ? '.gitignore' : name, fs.readFileSync(path.join(root, name)));
      else throw new Error(`Unsupported starter template entry: ${name}`);
    }
  };
  visit('');
  if (!files.has('src/main.tsx') || !files.has('webpack.config.cjs')) throw new Error('Starter template is incomplete');
  return files;
}

/** Create files only. Installation and execution remain explicit caller actions. */
export function createProject(options: CreateProjectOptions): CreateProjectResult {
  if (!options || typeof options.directory !== 'string' || !options.directory.trim()) throw new Error('directory is required');
  for (const key of Object.keys(options)) {
    if (!['directory', 'id', 'enginePackage'].includes(key)) throw new Error(`Unknown create option: ${key}`);
  }
  const directory = path.resolve(options.directory);
  const id = options.id ?? path.basename(directory);
  const config = starterConfig(id);
  const files = templateFiles();
  if (options.enginePackage !== undefined) {
    if (typeof options.enginePackage !== 'string' || !options.enginePackage) throw new Error('enginePackage must be a local .tgz file');
    try { files.set('vendor/react-game.tgz', engineArchive(options.enginePackage)); }
    catch (error) { throw new Error(`Invalid enginePackage: ${(error as Error).message}`); }
  }
  const json = (value: unknown) => Buffer.from(JSON.stringify(value, null, 2) + '\n');
  files.set(PROJECT_CONFIG_FILE, json(config));
  files.set('package.json', json({
    name: id, version: '0.1.0', private: true,
    scripts: {
      dev: 'react-game dev',
      check: 'react-game check',
      build: 'react-game build',
      preview: 'react-game preview',
      export: 'react-game export .',
      handoff: 'react-game handoff .',
    },
    dependencies: { react: '18.3.1', 'react-game': options.enginePackage ? 'file:vendor/react-game.tgz' : engineVersion },
    devDependencies: {
      '@types/react': '18.3.24', 'html-webpack-plugin': '5.6.4', 'ts-loader': '9.5.4',
      typescript: '5.9.2', webpack: '5.101.3', 'webpack-cli': '5.1.4', 'webpack-dev-server': '4.15.2',
    },
  }));

  // lstat also detects dangling symlinks. Never merge into an occupied project.
  let exists = false;
  try {
    const stat = fs.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('directory must be a real directory, not a file or symlink');
    exists = true;
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  if (exists && fs.readdirSync(directory).length) throw new Error('directory must be empty; existing files will not be overwritten');
  fs.mkdirSync(path.dirname(directory), { recursive: true });
  if (!exists) fs.mkdirSync(directory);
  const createdFiles: Array<{ filename: string; dev: number; ino: number }> = [];
  const createdDirectories: string[] = [];
  const ensureDirectory = (relative: string) => {
    if (relative === '.') return;
    const absolute = path.join(directory, relative);
    if (createdDirectories.includes(absolute)) return;
    ensureDirectory(path.dirname(relative));
    fs.mkdirSync(absolute);
    createdDirectories.push(absolute);
  };
  try {
    for (const [relative, content] of files) {
      ensureDirectory(path.dirname(relative));
      const filename = path.join(directory, relative);
      // Exclusive creation also protects a file added after the initial empty check.
      const fd = fs.openSync(filename, 'wx');
      const { dev, ino } = fs.fstatSync(fd);
      createdFiles.push({ filename, dev, ino });
      try { fs.writeFileSync(fd, content); } finally { fs.closeSync(fd); }
    }
  } catch (error) {
    for (const { filename, dev, ino } of createdFiles.reverse()) {
      try {
        const current = fs.lstatSync(filename);
        if (current.dev === dev && current.ino === ino) fs.unlinkSync(filename);
      } catch { /* Preserve the original failure and continue cleaning owned files. */ }
    }
    for (const dirname of createdDirectories.reverse()) { try { fs.rmdirSync(dirname); } catch { /* Preserve concurrent additions. */ } }
    if (!exists) { try { fs.rmdirSync(directory); } catch { /* Preserve concurrent additions. */ } }
    throw new Error(`Could not create project: ${(error as Error).message}`);
  }
  return { directory, configPath: path.join(directory, PROJECT_CONFIG_FILE), files: [...files.keys()].sort(), config };
}

export * from './build';
export * from './operations';
export * from './preview';
export * from './diagnostics';

export * from './export';
export * from './handoff';
export * from './release';
