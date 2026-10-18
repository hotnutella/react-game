import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { BuildInfo, createBuildIdentity } from './build';
import { validateCurrentBuild } from './operations';

export interface ExportFileRecord { path: string; size: number; sha256: string }
export interface ExportManifest {
  schemaVersion: 1;
  format: 'react-game-web';
  /** Content identity of the build metadata and complete web file inventory. */
  artifactId: string;
  build: BuildInfo;
  files: ExportFileRecord[];
  zip: { path: 'game.zip'; size: number; sha256: string };
}
export interface ExportProjectOptions {
  directory: string;
  /** A new directory outside the source project; its parent must already exist. */
  destination: string;
}
export interface ExportProjectResult {
  directory: string;
  webDirectory: string;
  zipPath: string;
  manifestPath: string;
  manifest: ExportManifest;
}
export interface VerifiedExportArtifact extends ExportProjectResult {
  /** Detached verified web bytes. Release adapters must upload these bytes. */
  files: Map<string, Buffer>;
}

const maxFileBytes = 128 * 1024 * 1024;
const maxArtifactBytes = 256 * 1024 * 1024;
const maxFiles = 10000;
const sha256 = (bytes: Buffer | string) => `sha256-${createHash('sha256').update(bytes).digest('hex')}`;
const hashPattern = /^sha256-[a-f0-9]{64}$/;
const json = (value: unknown) => Buffer.from(JSON.stringify(value, null, 2) + '\n');
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

function portablePath(name: string): void {
  if (!name || name.length > 1024 || /[\\:\x00-\x1f\x7f<>"|?*%]/.test(name) || name !== name.normalize('NFC') ||
    name.split('/').some(part => !part || part.startsWith('.') || /[. ]$/.test(part) ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part) ||
      ['node_modules', 'vendor', 'coverage', 'private'].includes(part.toLowerCase()))) {
    throw new Error(`Export contains an unsafe or private path: ${name}`);
  }
  if (/(?:^|\/)(?:package(?:-lock)?\.json|react-game\.config\.json|tsconfig(?:\.[^/]*)?\.json|webpack\.config\.[^/]+|AGENTS\.md)$/i.test(name) ||
    /\.(?:map|[cm]?tsx?|tgz|pem|key|p12|pfx)$/i.test(name)) {
    throw new Error(`Export contains source, configuration or private material: ${name}`);
  }
}

function sameEntry(a: fs.Stats, b: fs.Stats): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.mode === b.mode && a.size === b.size &&
    a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}

function readRegular(filename: string, limit = maxFileBytes): Buffer {
  const initial = fs.lstatSync(filename);
  if (!initial.isFile() || initial.isSymbolicLink()) throw new Error(`Export entry must be a regular file: ${filename}`);
  if (initial.size > limit) throw new Error(`Export file exceeds the ${limit} byte limit: ${filename}`);
  const fd = fs.openSync(filename, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    if (!sameEntry(initial, fs.fstatSync(fd))) throw new Error('Export entry changed while opening it');
    const bytes = fs.readFileSync(fd);
    if (bytes.length !== initial.size || !sameEntry(initial, fs.fstatSync(fd)) || !sameEntry(initial, fs.lstatSync(filename))) {
      throw new Error('Export entry changed while reading it');
    }
    return bytes;
  } finally { fs.closeSync(fd); }
}

function captureWeb(directory: string): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  const names = new Set<string>();
  let total = 0;
  const visit = (relative: string) => {
    const location = path.join(directory, relative);
    const before = fs.lstatSync(location);
    const initialCount = files.size;
    if (!before.isDirectory() || before.isSymbolicLink()) throw new Error(`Export tree must contain real directories: ${relative}`);
    for (const entry of fs.readdirSync(location).sort(compare)) {
      const name = relative ? `${relative}/${entry}` : entry;
      portablePath(name);
      const folded = name.toLowerCase();
      if (names.has(folded)) throw new Error(`Export contains case-alias paths: ${name}`);
      names.add(folded);
      const filename = path.join(directory, name);
      const stat = fs.lstatSync(filename);
      if (stat.isSymbolicLink()) throw new Error(`Export contains a symbolic link: ${name}`);
      if (stat.isDirectory()) visit(name);
      else {
        const bytes = readRegular(filename);
        total += bytes.length;
        if (files.size >= maxFiles || total > maxArtifactBytes) throw new Error('Export exceeds its 10000 file or 256 MiB limit');
        files.set(name, bytes);
      }
    }
    if (relative && files.size === initialCount) throw new Error(`Export contains an empty directory: ${relative}`);
    if (!sameEntry(before, fs.lstatSync(location))) throw new Error('Export directory changed while reading it');
  };
  visit('');
  if (!files.has('index.html') || !files.has('build-info.json')) throw new Error('Export requires index.html and build-info.json at the web root');
  return files;
}

function buildInfo(bytes: Buffer): BuildInfo {
  const info = JSON.parse(bytes.toString()) as BuildInfo;
  if (!info || typeof info !== 'object' || Array.isArray(info) ||
    Object.keys(info).sort().join(',') !== 'appVersion,buildId,engineVersion,mode,projectId' ||
    !hashPattern.test(info.buildId) || info.mode !== 'production' ||
    typeof info.projectId !== 'string' || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(info.projectId) || info.projectId.length > 64 ||
    [info.appVersion, info.engineVersion].some(value => typeof value !== 'string' || !value || value.length > 128 || /[\x00-\x1f\x7f]/.test(value))) {
    throw new Error('Export build-info.json must contain valid production build metadata only');
  }
  return { buildId: info.buildId, mode: info.mode, projectId: info.projectId, appVersion: info.appVersion, engineVersion: info.engineVersion };
}

function inventory(files: Map<string, Buffer>): ExportFileRecord[] {
  return [...files].sort(([a], [b]) => compare(a, b)).map(([name, bytes]) => ({ path: name, size: bytes.length, sha256: sha256(bytes) }));
}

function artifactId(build: BuildInfo, files: ExportFileRecord[]): string {
  return sha256(JSON.stringify({ schemaVersion: 1, format: 'react-game-web', build, files }));
}

// Match the shared build digest, including its per-directory locale ordering.
function sharedDigest(files: Map<string, Buffer>): string {
  const hash = createHash('sha256');
  const visit = (prefix: string) => {
    const children = new Set([...files.keys()].filter(name => name.startsWith(prefix)).map(name => name.slice(prefix.length).split('/')[0]));
    for (const child of [...children].sort((a, b) => a.localeCompare(b))) {
      const name = prefix + child;
      const bytes = files.get(name);
      if (bytes) {
        if (name !== 'build-info.json') { hash.update(JSON.stringify([name, bytes.length]) + '\n'); hash.update(bytes); }
      } else visit(name + '/');
    }
  };
  visit('');
  return `sha256-${hash.digest('hex')}`;
}

/** Check statically declared HTML/CSS resources. Runtime-generated URLs remain the application's responsibility. */
function portableResources(files: Map<string, Buffer>): void {
  const check = (source: string, raw: string) => {
    const value = raw.trim().replace(/&amp;/gi, '&');
    if (!value || value.startsWith('#') || value.startsWith('data:')) return;
    if (/^(?:[a-z][a-z\d+.-]*:|\/|\\)/i.test(value) || value.includes('\\') || /&#/.test(value)) {
      throw new Error(`Export resources must use portable relative URLs: ${source}: ${raw}`);
    }
    let target: string;
    try { target = decodeURIComponent(value.split(/[?#]/)[0]); }
    catch { throw new Error(`Export contains an invalid resource URL: ${source}: ${raw}`); }
    if (!target) return;
    const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(source), target));
    if (resolved.startsWith('../') || resolved.startsWith('/') || !files.has(resolved)) {
      throw new Error(`Export resource does not resolve inside the artifact: ${source}: ${raw}`);
    }
  };
  for (const [name, bytes] of files) {
    if (!/\.(?:html?|css|[cm]?js)$/i.test(name)) continue;
    const source = bytes.toString();
    if (/(?:\/\/[#@]|\/\*[#@])\s*sourceMappingURL\s*=/i.test(source)) throw new Error(`Export must not expose source maps: ${name}`);
    if (/\.[cm]?js$/i.test(name)) continue;
    if (/\.html?$/i.test(name)) {
      if (/<base\b/i.test(source)) throw new Error('Export HTML must not override the document base URL');
      for (const tag of source.matchAll(/<(?:script|link|img|source|video|audio|iframe|embed|object)\b[^>]*>/gi)) {
        for (const attr of tag[0].matchAll(/\b(?:src|href|poster|data)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) check(name, attr[1] ?? attr[2] ?? attr[3]);
        if (/\bsrcset\s*=/i.test(tag[0])) throw new Error('Export HTML srcset is unsupported; use explicit relative src resources');
      }
    }
    for (const match of source.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi)) check(name, match[1] ?? match[2] ?? match[3]);
    for (const match of source.matchAll(/@import\s+(?:"([^"]*)"|'([^']*)')/gi)) check(name, match[1] ?? match[2]);
  }
}

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
  return value >>> 0;
});
function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff];
  return (crc ^ 0xffffffff) >>> 0;
}

/** Standard ZIP32, stored entries, UTF-8 names and a fixed 1980 timestamp. No platform tools or extraction are used. */
function zipWeb(files: Map<string, Buffer>): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, bytes] of [...files].sort(([a], [b]) => compare(a, b))) {
    const encoded = Buffer.from(name);
    const crc = crc32(bytes);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(33, 12); local.writeUInt32LE(crc, 14); local.writeUInt32LE(bytes.length, 18);
    local.writeUInt32LE(bytes.length, 22); local.writeUInt16LE(encoded.length, 26);
    locals.push(local, encoded, bytes);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x800, 8); entry.writeUInt16LE(33, 14); entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(bytes.length, 20); entry.writeUInt32LE(bytes.length, 24); entry.writeUInt16LE(encoded.length, 28);
    entry.writeUInt32LE(offset, 42); central.push(entry, encoded);
    offset += local.length + encoded.length + bytes.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.size, 8); end.writeUInt16LE(files.size, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

function locations(directory: string): Omit<ExportProjectResult, 'manifest'> {
  return { directory, webDirectory: path.join(directory, 'web'), zipPath: path.join(directory, 'game.zip'), manifestPath: path.join(directory, 'artifact.json') };
}

/** Verify detached release bytes against their complete canonical export identity. */
export function verifyExportFiles(manifest: ExportManifest, files: Map<string, Buffer>): void {
  if (!(files instanceof Map) || files.size > maxFiles || !files.has('index.html') || !files.has('build-info.json')) {
    throw new Error('Artifact requires a bounded web file inventory with index.html and build-info.json');
  }
  let total = 0;
  const aliases = new Map<string, string>();
  for (const [name, bytes] of files) {
    if (typeof name !== 'string' || !Buffer.isBuffer(bytes)) throw new Error('Artifact file inventory must contain paths and Buffer values');
    portablePath(name);
    const parts = name.split('/');
    for (let length = 1; length <= parts.length; length++) {
      const prefix = parts.slice(0, length).join('/'), folded = prefix.toLowerCase();
      if (aliases.has(folded) && aliases.get(folded) !== prefix) throw new Error(`Artifact contains case-alias paths: ${name}`);
      aliases.set(folded, prefix);
      if (length < parts.length && files.has(prefix)) throw new Error(`Artifact file overlaps a directory: ${name}`);
    }
    total += bytes.length;
    if (bytes.length > maxFileBytes || total > maxArtifactBytes) throw new Error('Artifact exceeds its file or total byte limit');
  }
  const build = buildInfo(files.get('build-info.json')!);
  const records = inventory(files), zip = zipWeb(files);
  const expected: ExportManifest = { schemaVersion: 1, format: 'react-game-web', artifactId: artifactId(build, records), build, files: records,
    zip: { path: 'game.zip', size: zip.length, sha256: sha256(zip) } };
  if (JSON.stringify(manifest) !== JSON.stringify(expected)) throw new Error('Artifact manifest, file inventory or content identity does not match its web bytes');
  portableResources(files);
}

/** Verify a copied artifact without access to its project, tools, dependencies or source. */
export function readExportArtifact(directory: string): VerifiedExportArtifact {
  if (typeof directory !== 'string' || !directory.trim()) throw new Error('Artifact directory is required');
  const location = path.resolve(directory);
  const root = fs.lstatSync(location);
  if (!root.isDirectory() || root.isSymbolicLink()) throw new Error('Artifact directory must be a real directory');
  if (fs.readdirSync(location).sort().join(',') !== 'artifact.json,game.zip,web') throw new Error('Artifact package must contain only artifact.json, game.zip and web');
  const files = captureWeb(path.join(location, 'web'));
  const build = buildInfo(files.get('build-info.json')!);
  const records = inventory(files);
  const zip = zipWeb(files);
  const expected: ExportManifest = { schemaVersion: 1, format: 'react-game-web', artifactId: artifactId(build, records), build, files: records,
    zip: { path: 'game.zip', size: zip.length, sha256: sha256(zip) } };
  const manifestBytes = readRegular(path.join(location, 'artifact.json'), 4 * 1024 * 1024);
  const manifest = JSON.parse(manifestBytes.toString());
  // Canonical manifest bytes reject unknown fields, reordered inventories and ambiguous duplicate JSON keys.
  if (!manifestBytes.equals(json(expected)) || JSON.stringify(manifest) !== JSON.stringify(expected)) {
    throw new Error('Artifact manifest, file inventory or content identity does not match its web bytes');
  }
  if (!readRegular(path.join(location, 'game.zip'), maxArtifactBytes + 32 * 1024 * 1024).equals(zip)) throw new Error('Artifact ZIP does not match its verified web bytes');
  portableResources(files);
  if (!sameEntry(root, fs.lstatSync(location))) throw new Error('Artifact directory changed while reading it');
  return { ...locations(fs.realpathSync(location)), manifest: expected, files };
}

/** Capture one successful current production build into a new portable web/ZIP package. Never overwrites a destination. */
export function exportProject(options: ExportProjectOptions): ExportProjectResult {
  if (!options || typeof options.directory !== 'string' || !options.directory.trim() || typeof options.destination !== 'string' || !options.destination.trim()) {
    throw new Error('Export directory and destination are required');
  }
  for (const key of Object.keys(options)) if (!['directory', 'destination'].includes(key)) throw new Error(`Unknown export option: ${key}`);
  const root = fs.realpathSync(path.resolve(options.directory));
  const initial = validateCurrentBuild(root);
  const files = captureWeb(initial.outputPath);
  const build = buildInfo(files.get('build-info.json')!);
  const identity = createBuildIdentity(root, 'production');
  if (JSON.stringify(build) !== JSON.stringify(identity.info) || sharedDigest(files) !== initial.artifactDigest) throw new Error('Build changed while capturing export bytes');
  portableResources(files);
  const final = validateCurrentBuild(root);
  if (JSON.stringify(final) !== JSON.stringify(initial)) throw new Error('Build state changed while capturing export bytes');
  const requested = path.resolve(options.destination);
  const directory = path.join(fs.realpathSync(path.dirname(requested)), path.basename(requested));
  const inside = (parent: string, child: string) => child === parent || child.startsWith(parent + path.sep);
  if (inside(root, directory) || inside(directory, root)) throw new Error('Export destination must be outside the source project');
  const records = inventory(files);
  const zip = zipWeb(files);
  const manifest: ExportManifest = { schemaVersion: 1, format: 'react-game-web', artifactId: artifactId(build, records), build, files: records,
    zip: { path: 'game.zip', size: zip.length, sha256: sha256(zip) } };
  const writes = new Map<string, Buffer>([...files].map(([name, bytes]) => ['web/' + name, bytes]));
  writes.set('game.zip', zip); writes.set('artifact.json', json(manifest));
  fs.mkdirSync(directory); // Existing directories (including empty ones) and links are never adopted.
  const createdDirectories: Array<{ filename: string; stat: fs.Stats }> = [{ filename: directory, stat: fs.lstatSync(directory) }];
  const createdFiles: Array<{ filename: string; stat: fs.Stats }> = [];
  const assertOwnedDirectories = () => {
    for (const entry of createdDirectories) {
      const stat = fs.lstatSync(entry.filename);
      if (!stat.isDirectory() || stat.isSymbolicLink() || stat.dev !== entry.stat.dev || stat.ino !== entry.stat.ino) throw new Error('Export destination changed during creation');
    }
  };
  const ensureDirectory = (filename: string) => {
    if (createdDirectories.some(entry => entry.filename === filename)) return;
    ensureDirectory(path.dirname(filename));
    assertOwnedDirectories();
    fs.mkdirSync(filename);
    createdDirectories.push({ filename, stat: fs.lstatSync(filename) });
  };
  try {
    for (const [relative, bytes] of writes) {
      const filename = path.join(directory, relative);
      ensureDirectory(path.dirname(filename));
      assertOwnedDirectories();
      const fd = fs.openSync(filename, 'wx');
      createdFiles.push({ filename, stat: fs.fstatSync(fd) });
      try { fs.writeFileSync(fd, bytes); } finally { fs.closeSync(fd); }
    }
    readExportArtifact(directory);
  } catch (error) {
    const owned = (filename: string, expected: fs.Stats) => {
      for (const entry of createdDirectories) {
        if (entry.filename !== filename && filename.startsWith(entry.filename + path.sep)) {
          const parent = fs.lstatSync(entry.filename);
          if (!parent.isDirectory() || parent.isSymbolicLink() || parent.dev !== entry.stat.dev || parent.ino !== entry.stat.ino) return false;
        }
      }
      const stat = fs.lstatSync(filename);
      return stat.dev === expected.dev && stat.ino === expected.ino;
    };
    for (const entry of createdFiles.reverse()) {
      try { if (owned(entry.filename, entry.stat)) fs.unlinkSync(entry.filename); } catch { /* Preserve replacements and continue owned cleanup. */ }
    }
    for (const entry of createdDirectories.reverse()) {
      try { if (owned(entry.filename, entry.stat)) fs.rmdirSync(entry.filename); } catch { /* Preserve concurrent additions. */ }
    }
    throw new Error(`Could not create export: ${(error as Error).message}`);
  }
  return { ...locations(directory), manifest };
}
