import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { readProjectConfig } from './index';
import { BuildInfo, createBuildIdentity } from './build';

/** JSON inventory with a non-.json extension so a root entry's identity stays unchanged. */
export const PROJECT_HANDOFF_FILE = 'react-game-handoff.inventory';

export interface ProjectHandoffOptions {
  directory: string;
  /** A new directory outside the source project; its parent must already exist. */
  destination: string;
  /** Additional explicitly selected project-relative files/directories. */
  files?: string[];
}

export interface ProjectHandoffManifest {
  schemaVersion: 1;
  kind: 'react-game-source';
  build: BuildInfo;
  output: string;
  sourceDigest: string;
  directories: string[];
  files: Array<{ path: string; bytes: number; sha256: string; executable: boolean }>;
}

export interface ProjectHandoffResult {
  directory: string;
  manifestPath: string;
  manifest: ProjectHandoffManifest;
  files: string[];
}

const excluded = new Set(['node_modules', '.git', '.react-game', '.local-plans', '.codex', '.agents', 'private', 'secrets']);
const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const within = (parent: string, child: string) => child === parent || child.startsWith(parent + path.sep);

function portablePath(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !value || value.length > 1024 || value !== value.normalize('NFC') || /[\\:\x00-\x1f\x7f<>"|?*%]/.test(value) || value.startsWith('/') ||
    value.split('/').some(part => !part || part === '.' || part === '..' || /[. ]$/.test(part) ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
    throw new Error(`Handoff paths must be portable normalized project-relative paths: ${String(value)}`);
  }
}

function publicPath(relative: string, output: string): void {
  portablePath(relative);
  const lower = relative.toLowerCase();
  if (lower === PROJECT_HANDOFF_FILE || lower === output.toLowerCase() || lower.startsWith(output.toLowerCase() + '/') ||
    relative.split('/').some(part => excluded.has(part.toLowerCase()) ||
      (part.startsWith('.') && part !== '.gitignore') || /^(?:private|secrets?|credentials?|id_rsa|id_ed25519)(?:[._-]|$)/i.test(part) || /^AGENTS\.md$/i.test(part) ||
      /\.(?:pem|key|p12|pfx)$/i.test(part))) {
    throw new Error(`Private, generated or reserved path cannot enter a handoff: ${relative}. Move private inputs out of build source before exporting.`);
  }
}

function safeStat(root: string, relative: string): fs.Stats {
  portablePath(relative);
  let current = root;
  for (const part of relative.split('/')) {
    current = path.join(current, part);
    const stat = fs.lstatSync(current);
    if (stat.isSymbolicLink()) throw new Error(`Handoff inputs must not contain symlinks: ${relative}`);
    if (current !== path.join(root, relative) && !stat.isDirectory()) throw new Error(`Non-directory handoff parent: ${relative}`);
  }
  return fs.lstatSync(current);
}

function digestManifest(manifest: Omit<ProjectHandoffManifest, 'sourceDigest'>): string {
  const { schemaVersion, kind, build, output, directories, files } = manifest;
  return `sha256-${sha256(JSON.stringify({ schemaVersion, kind, build, output, directories, files }))}`;
}

/** Inspect ordinary npm archives without extracting or running their contents. */
function archiveFiles(bytes: Buffer): Map<string, Buffer> {
  if (bytes.length > 64 * 1024 * 1024) throw new Error('Engine archive exceeds 64 MiB');
  const tar = gunzipSync(bytes, { maxOutputLength: 128 * 1024 * 1024 });
  const names = new Set<string>();
  const files = new Map<string, Buffer>();
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every(byte => byte === 0)) {
      if (!tar.subarray(offset).every(byte => byte === 0)) throw new Error('Engine archive contains trailing data');
      offset = tar.length;
      break;
    }
    const field = (start: number, end: number) => header.subarray(start, end).toString().replace(/\0.*$/, '');
    const name = (field(345, 500) ? field(345, 500) + '/' : '') + field(0, 100);
    const normalized = name.replace(/\/$/, '');
    portablePath(normalized);
    if (normalized !== 'package' && !normalized.startsWith('package/')) throw new Error('Engine archive entries must be inside package/');
    if (names.has(normalized.toLowerCase())) throw new Error('Engine archive has duplicate or case-alias paths');
    names.add(normalized.toLowerCase());
    if (![0, 48, 53].includes(header[156])) throw new Error('Engine archive must contain regular files/directories, without links or extension headers');
    const checksum = field(148, 156).trim();
    const sum = header.reduce((total, byte, index) => total + (index >= 148 && index < 156 ? 32 : byte), 0);
    if (!/^[0-7]+$/.test(checksum) || parseInt(checksum, 8) !== sum) throw new Error('Engine archive has an invalid checksum');
    const sizeText = field(124, 136).trim();
    if (!/^[0-7]+$/.test(sizeText)) throw new Error('Engine archive has an invalid size');
    const size = parseInt(sizeText, 8);
    if (offset + 512 + size > tar.length) throw new Error('Engine archive is truncated');
    if (header[156] !== 53) files.set(normalized.slice('package/'.length), tar.subarray(offset + 512, offset + 512 + size));
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  if (offset !== tar.length) throw new Error('Engine archive is truncated');
  return files;
}

function validateDependencies(root: string, add: (relative: string) => void, engineVersion: string): void {
  const read = (name: string) => {
    if (!safeStat(root, name).isFile()) throw new Error(`${name} must be a regular file`);
    return JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));
  };
  const manifest = read('package.json');
  const lock = read('package-lock.json');
  if (![2, 3].includes(lock.lockfileVersion) || !lock.packages?.['']) throw new Error('Handoff requires an npm package-lock.json version 2 or 3; run npm install first');
  if (manifest.workspaces || manifest.bundleDependencies || manifest.bundledDependencies) throw new Error('Handoff requires a standalone project without workspaces or bundled dependencies');
  if (manifest.name !== lock.packages[''].name || manifest.version !== lock.packages[''].version) throw new Error('package-lock.json does not match package.json; run npm install first');
  const stable = (record: Record<string, unknown> = {}) => JSON.stringify(Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b))));
  for (const group of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    if (stable(manifest[group]) !== stable(lock.packages[''][group])) throw new Error(`package-lock.json does not match ${group}; run npm install first`);
  }
  const localArchives = new Map<string, Buffer>();
  const addArchive = (reference: string, integrity: unknown) => {
    const relative = reference.slice('file:'.length);
    portablePath(relative);
    if (!relative.endsWith('.tgz')) throw new Error(`Local dependencies must use a project-contained .tgz archive: ${reference}`);
    add(relative);
    const bytes = fs.readFileSync(path.join(root, relative));
    if (typeof integrity !== 'string' || !integrity.split(/\s+/).some(value => {
      const match = /^(sha512|sha384|sha256|sha1)-([A-Za-z0-9+/]+={0,2})$/.exec(value);
      return match && createHash(match[1]).update(bytes).digest('base64') === match[2];
    })) throw new Error(`Local archive does not match package-lock integrity: ${relative}; run npm install with the intended archive`);
    localArchives.set(relative, bytes);
  };
  for (const [location, raw] of Object.entries(lock.packages)) {
    if (!location) continue;
    portablePath(location);
    const record = raw as { version?: unknown; resolved?: unknown; integrity?: unknown; link?: unknown };
    if (!location.startsWith('node_modules/') || record.link || typeof record.version !== 'string' || typeof record.resolved !== 'string' || typeof record.integrity !== 'string') {
      throw new Error(`Lockfile dependency is not a pinned package archive: ${location}`);
    }
    if (record.resolved.startsWith('file:')) addArchive(record.resolved, record.integrity);
    else {
      const url = new URL(record.resolved);
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error(`Lockfile dependency must use a credential-free registry archive URL: ${location}`);
    }
  }
  const engine = lock.packages['node_modules/react-game'];
  if (!engine || engine.version !== engineVersion) throw new Error('Lockfile must pin the configured react-game release');
  const declaredEngine = manifest.dependencies?.['react-game'] ?? manifest.devDependencies?.['react-game'];
  if (typeof declaredEngine !== 'string') throw new Error('package.json must declare react-game');
  for (const group of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    for (const [name, spec] of Object.entries(manifest[group] ?? {})) {
      if (typeof spec !== 'string') throw new Error(`Invalid dependency specification: ${name}`);
      if (spec.startsWith('file:') && lock.packages[`node_modules/${name}`]?.resolved !== spec) throw new Error(`Local dependency does not match lockfile: ${name}`);
    }
  }
  const installed = path.dirname(require.resolve('react-game/package.json', { paths: [root] }));
  if (JSON.parse(fs.readFileSync(path.join(installed, 'package.json'), 'utf8')).version !== engineVersion) throw new Error('Installed engine does not match configured release');
  if (engine.resolved.startsWith('file:')) {
    const files = archiveFiles(localArchives.get(engine.resolved.slice(5))!);
    const packed = JSON.parse(files.get('package.json')?.toString() ?? '{}');
    if (packed.name !== 'react-game' || packed.version !== engineVersion) throw new Error('Engine archive identity does not match configured release');
    const found = new Set<string>();
    const visit = (relative: string) => {
      for (const entry of fs.readdirSync(path.join(installed, relative), { withFileTypes: true })) {
        if (['node_modules', '.git', '.react-game', '.local-plans'].includes(entry.name)) continue;
        const name = relative ? `${relative}/${entry.name}` : entry.name;
        if (entry.isDirectory()) visit(name);
        else if (!entry.isFile() || !files.get(name)?.equals(fs.readFileSync(path.join(installed, name)))) throw new Error(`Installed engine differs from its locked archive: ${name}; run npm ci before handoff`);
        else found.add(name);
      }
    };
    visit('');
    if (found.size !== files.size) throw new Error('Installed engine is missing files from its locked archive; run npm ci before handoff');
  }
}

/**
 * Copy only the public build inputs, tests, optional .gitignore and explicitly
 * selected extras. Package/lock bytes and archive dependencies remain unchanged.
 * No installation, build, publication or source operation is executed.
 */
export function createProjectHandoff(options: ProjectHandoffOptions): ProjectHandoffResult {
  if (!options || typeof options.directory !== 'string' || !options.directory || typeof options.destination !== 'string' || !options.destination) throw new Error('directory and destination are required');
  for (const key of Object.keys(options)) if (!['directory', 'destination', 'files'].includes(key)) throw new Error(`Unknown handoff option: ${key}`);
  if (options.files !== undefined && (!Array.isArray(options.files) || Array.from(options.files).some(value => typeof value !== 'string'))) throw new Error('files must be an array of relative paths');
  const root = fs.realpathSync(path.resolve(options.directory));
  const requested = path.resolve(options.destination);
  const destination = path.join(fs.realpathSync(path.dirname(requested)), path.basename(requested));
  if (within(root.toLowerCase(), destination.toLowerCase()) || within(destination.toLowerCase(), root.toLowerCase())) throw new Error('Handoff destination must be outside the source project');
  try { fs.lstatSync(destination); throw new Error('Handoff destination already exists; choose a new directory'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const config = readProjectConfig(root);
  const identity = createBuildIdentity(root);
  const contents = new Map<string, { bytes: Buffer; executable: boolean }>();
  const aliases = new Map<string, string>();
  const folders = new Set<string>();
  const addFolder = (relative: string) => {
    if (relative === '.') return;
    publicPath(relative, config.paths.output);
    const alias = aliases.get(relative.toLowerCase());
    if (alias && alias !== relative) throw new Error(`Handoff contains case-alias paths: ${alias}, ${relative}`);
    aliases.set(relative.toLowerCase(), relative);
    if (!safeStat(root, relative).isDirectory()) throw new Error(`Handoff parent is not a directory: ${relative}`);
    folders.add(relative);
    addFolder(path.posix.dirname(relative));
  };
  const add = (relative: string) => {
    publicPath(relative, config.paths.output);
    const alias = aliases.get(relative.toLowerCase());
    if (alias && alias !== relative) throw new Error(`Handoff contains case-alias paths: ${alias}, ${relative}`);
    aliases.set(relative.toLowerCase(), relative);
    const stat = safeStat(root, relative);
    if (stat.isDirectory()) {
      addFolder(relative);
      for (const name of fs.readdirSync(path.join(root, relative)).sort()) add(`${relative}/${name}`);
    } else if (stat.isFile()) {
      addFolder(path.posix.dirname(relative));
      contents.set(relative, { bytes: fs.readFileSync(path.join(root, relative)), executable: Boolean(stat.mode & 0o111) });
    } else throw new Error(`Unsupported handoff input: ${relative}`);
  };
  for (const filename of identity.files) if (within(root, filename) && !within(path.join(root, 'node_modules'), filename)) add(path.relative(root, filename).split(path.sep).join('/'));
  for (const directory of identity.directories) if (directory !== root && within(root, directory) && !within(path.join(root, 'node_modules'), directory)) addFolder(path.relative(root, directory).split(path.sep).join('/'));
  for (const optional of ['tests', '.gitignore']) {
    try { fs.lstatSync(path.join(root, optional)); add(optional); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  for (const relative of options.files ?? []) add(relative);
  validateDependencies(root, add, config.engine.version);
  if (createBuildIdentity(root).info.buildId !== identity.info.buildId) throw new Error('Build inputs changed during handoff; retry after editing/building finishes');
  const inventory = [...contents].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([relative, value]) => ({ path: relative, bytes: value.bytes.length, sha256: sha256(value.bytes), executable: value.executable }));
  for (const [relative, value] of contents) {
    if (!safeStat(root, relative).isFile() || !fs.readFileSync(path.join(root, relative)).equals(value.bytes)) throw new Error(`Handoff input changed while reading: ${relative}`);
  }
  const sourceDirectories = [...folders].sort();
  const unsigned = { schemaVersion: 1 as const, kind: 'react-game-source' as const, build: identity.info, output: config.paths.output, directories: sourceDirectories, files: inventory };
  const manifest: ProjectHandoffManifest = { ...unsigned, sourceDigest: digestManifest(unsigned) };
  const created: Array<{ file: string; ino: number; dev: number }> = [];
  const directories: string[] = [];
  fs.mkdirSync(destination);
  const rootStat = fs.lstatSync(destination);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error('Handoff destination changed while creating it');
  const directoryIdentities = new Map<string, { dev: number; ino: number }>([[destination, rootStat]]);
  const assertLineage = (directory: string) => {
    let current = directory;
    while (true) {
      const expected = directoryIdentities.get(current);
      const actual = fs.lstatSync(current);
      if (!expected || !actual.isDirectory() || actual.isSymbolicLink() || actual.dev !== expected.dev || actual.ino !== expected.ino) throw new Error('Handoff destination directory changed during copying');
      if (current === destination) return;
      current = path.dirname(current);
    }
  };
  const ensureParent = (directory: string) => {
    if (directoryIdentities.has(directory)) { assertLineage(directory); return; }
    ensureParent(path.dirname(directory));
    assertLineage(path.dirname(directory));
    fs.mkdirSync(directory);
    const stat = fs.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Handoff destination directory changed while creating it');
    directories.push(directory);
    directoryIdentities.set(directory, stat);
    assertLineage(directory);
  };
  try {
    for (const directory of sourceDirectories) ensureParent(path.join(destination, directory));
    const output = new Map([...contents].map(([name, value]) => [name, value]));
    output.set(PROJECT_HANDOFF_FILE, { bytes: Buffer.from(JSON.stringify(manifest, null, 2) + '\n'), executable: false });
    for (const [name, value] of output) {
      const file = path.join(destination, name);
      ensureParent(path.dirname(file));
      assertLineage(path.dirname(file));
      const fd = fs.openSync(file, 'wx', value.executable ? 0o755 : 0o644);
      const { ino, dev } = fs.fstatSync(fd);
      created.push({ file, ino, dev });
      try {
        assertLineage(path.dirname(file));
        fs.writeFileSync(fd, value.bytes);
        assertLineage(path.dirname(file));
      } finally { fs.closeSync(fd); }
    }
    verifyProjectHandoff(destination);
  } catch (error) {
    for (const { file, ino, dev } of created.reverse()) {
      try {
        assertLineage(path.dirname(file));
        const stat = fs.lstatSync(file);
        if (stat.ino === ino && stat.dev === dev) fs.unlinkSync(file);
      } catch { /* Preserve concurrent files and replaced directory trees. */ }
    }
    for (const directory of directories.reverse()) { try { assertLineage(directory); fs.rmdirSync(directory); } catch { /* Preserve concurrent files. */ } }
    try { assertLineage(destination); fs.rmdirSync(destination); } catch { /* Preserve concurrent files. */ }
    throw error;
  }
  return { directory: destination, manifestPath: path.join(destination, PROJECT_HANDOFF_FILE), manifest, files: [...inventory.map(file => file.path), PROJECT_HANDOFF_FILE].sort() };
}

/** Verify source bytes and inventory; this detects corruption, not authorship. */
export function verifyProjectHandoff(directory: string): ProjectHandoffManifest {
  const root = fs.realpathSync(path.resolve(directory));
  if (!safeStat(root, PROJECT_HANDOFF_FILE).isFile()) throw new Error('Handoff inventory must be a regular file');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, PROJECT_HANDOFF_FILE), 'utf8')) as ProjectHandoffManifest;
  if (!manifest || Object.keys(manifest).sort().join(',') !== 'build,directories,files,kind,output,schemaVersion,sourceDigest' ||
    manifest.schemaVersion !== 1 || manifest.kind !== 'react-game-source' || !Array.isArray(manifest.files) || !manifest.files.length || !Array.isArray(manifest.directories) ||
    !manifest.build || !/^sha256-[a-f0-9]{64}$/.test(manifest.build.buildId) || manifest.build.mode !== 'production') throw new Error('Invalid handoff inventory');
  if (manifest.sourceDigest !== digestManifest(manifest)) throw new Error('Handoff inventory digest does not match');
  const config = readProjectConfig(root);
  if (manifest.output !== config.paths.output || manifest.build.projectId !== config.id || manifest.build.engineVersion !== config.engine.version) throw new Error('Handoff inventory does not match project configuration');
  const paths = new Set<string>();
  let previous = '';
  for (const directory of manifest.directories) {
    publicPath(directory, manifest.output);
    if (directory <= previous || paths.has(directory.toLowerCase()) || !safeStat(root, directory).isDirectory()) throw new Error('Invalid or missing handoff directory');
    paths.add(directory.toLowerCase());
    previous = directory;
  }
  previous = '';
  for (const record of manifest.files) {
    publicPath(record.path, manifest.output);
    if (record.path <= previous || paths.has(record.path.toLowerCase()) || !Number.isSafeInteger(record.bytes) || record.bytes < 0 ||
      !/^[a-f0-9]{64}$/.test(record.sha256) || typeof record.executable !== 'boolean') throw new Error('Invalid or duplicate handoff inventory entry');
    previous = record.path;
    paths.add(record.path.toLowerCase());
    const stat = safeStat(root, record.path);
    if (!stat.isFile() || stat.size !== record.bytes || Boolean(stat.mode & 0o111) !== record.executable || sha256(fs.readFileSync(path.join(root, record.path))) !== record.sha256) throw new Error(`Handoff file does not match inventory: ${record.path}`);
  }
  const visit = (relative: string) => {
    for (const entry of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      // npm ci and the shared build may be run after delivery without changing sources.
      if (['node_modules', '.react-game', config.paths.output].includes(name)) {
        if (!entry.isDirectory()) throw new Error(`Generated handoff paths must be real directories: ${name}`);
        continue;
      }
      if (entry.isDirectory()) {
        if (!paths.has(name.toLowerCase()) && !config.paths.output.startsWith(name + '/')) throw new Error(`Unexpected directory in handoff: ${name}`);
        visit(name);
      }
      else if (name !== PROJECT_HANDOFF_FILE && (!entry.isFile() || !paths.has(name.toLowerCase()))) throw new Error(`Unexpected file in handoff: ${name}`);
    }
  };
  visit('');
  return manifest;
}
