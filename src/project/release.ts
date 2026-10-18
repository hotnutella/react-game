import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import * as https from 'node:https';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readExportArtifact, ExportManifest, verifyExportFiles } from './export';

export const FLY_RELEASE_PLAN = 'release-plan.json';
const releasePath = '__react_game__/release.json';
const digest = (bytes: Buffer) => `sha256-${createHash('sha256').update(bytes).digest('hex')}`;
const json = (value: unknown) => Buffer.from(JSON.stringify(value, null, 2) + '\n');

export interface FlyReleasePlan {
  schemaVersion: 1;
  provider: 'fly';
  releaseId: string;
  app: string;
  region: string;
  url: string;
  artifact: ExportManifest;
}

export interface PrepareFlyReleaseOptions {
  artifactDirectory: string;
  /** A new directory containing only the static artifact and generated hosting files. */
  destination: string;
  /** An existing, explicitly selected Fly application. Preparation does not contact Fly. */
  app: string;
  region: string;
}

export interface FlyReleaseRecord {
  schemaVersion: 1;
  /** Monotonic within the locked history, independent of wall-clock changes. */
  sequence: number;
  operationId: string;
  operation: 'publish' | 'update' | 'rollback';
  status: 'pending' | 'succeeded' | 'failed';
  plan: FlyReleasePlan;
  startedAt: string;
  completedAt?: string;
  image?: string;
  flyVersion?: number;
  error?: string;
}

/** Injectable I/O for deterministic adapter tests; normal callers use the built-in flyctl/HTTPS transport. */
export interface FlyReleaseTransport {
  run(args: string[], directory: string): Promise<string>;
  get(url: string, maxBytes: number): Promise<Buffer>;
}

export interface FlyReleaseOptions {
  historyDirectory: string;
  onOutput?: (text: string) => void;
  /** Overall flyctl process timeout; defaults to 10 minutes. */
  commandTimeoutMs?: number;
  /** HTTPS verification retry window; defaults to 60 seconds. */
  verificationTimeoutMs?: number;
  transport?: FlyReleaseTransport;
}

function validatePlan(plan: FlyReleasePlan): void {
  if (plan?.schemaVersion !== 1 || plan.provider !== 'fly' ||
      !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(plan.app) ||
      !/^[a-z]{3}$/.test(plan.region) || !/^[a-f0-9-]{36}$/.test(plan.releaseId) ||
      plan.url !== `https://${plan.app}.fly.dev/` ||
      !/^sha256-[a-f0-9]{64}$/.test(plan.artifact?.artifactId) ||
      !/^sha256-[a-f0-9]{64}$/.test(plan.artifact?.build?.buildId)) throw new Error('Invalid Fly release plan');
}

function flyConfig(plan: FlyReleasePlan): Buffer {
  return Buffer.from(`app = "${plan.app}"
primary_region = "${plan.region}"

[build]
  dockerfile = "Dockerfile"

[http_service]
  internal_port = 8080
  force_https = true
  auto_stop_machines = "stop"
  auto_start_machines = true
  min_machines_running = 0

  [[http_service.checks]]
    interval = "15s"
    timeout = "5s"
    grace_period = "5s"
    method = "GET"
    path = "/build-info.json"

[[vm]]
  size = "shared-cpu-1x"
  memory = "256mb"
`);
}

function hostingFiles(plan: FlyReleasePlan): Map<string, Buffer> {
  return new Map([
    ['Dockerfile', Buffer.from('FROM nginx:alpine\nCOPY nginx.conf /etc/nginx/conf.d/default.conf\nCOPY web/ /usr/share/nginx/html/\nEXPOSE 8080\n')],
    ['nginx.conf', Buffer.from('server {\n  listen 8080;\n  listen [::]:8080;\n  server_name _;\n  root /usr/share/nginx/html;\n  index index.html;\n  add_header Cache-Control "no-store" always;\n  add_header X-Content-Type-Options "nosniff" always;\n  location / { try_files $uri $uri/ =404; }\n}\n')],
    ['.dockerignore', Buffer.from('*\n!Dockerfile\n!nginx.conf\n!web/\n!web/**\n')],
    ['fly.toml', flyConfig(plan)],
    [`web/${releasePath}`, json({ schemaVersion: 1, releaseId: plan.releaseId, artifactId: plan.artifact.artifactId, buildId: plan.artifact.build.buildId, projectId: plan.artifact.build.projectId })],
    [FLY_RELEASE_PLAN, json(plan)],
  ]);
}

function readTree(directory: string, relative = '', result = new Map<string, Buffer>()): Map<string, Buffer> {
  const stat = fs.lstatSync(path.join(directory, relative));
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Release directories must not be symlinks');
  for (const name of fs.readdirSync(path.join(directory, relative)).sort()) {
    const entry = relative ? `${relative}/${name}` : name;
    const info = fs.lstatSync(path.join(directory, entry));
    if (info.isSymbolicLink()) throw new Error(`Release files must not be symlinks: ${entry}`);
    if (info.isDirectory()) readTree(directory, entry, result);
    else if (info.isFile()) result.set(entry, fs.readFileSync(path.join(directory, entry)));
    else throw new Error(`Unsupported release entry: ${entry}`);
  }
  return result;
}

function writeTree(directory: string, files: Map<string, Buffer>): void {
  fs.mkdirSync(directory);
  const directories: Array<{ filename: string; stat: fs.Stats }> = [{ filename: directory, stat: fs.lstatSync(directory) }];
  const created: Array<{ filename: string; stat: fs.Stats }> = [];
  const assertDirectories = () => {
    for (const entry of directories) {
      const stat = fs.lstatSync(entry.filename);
      if (!stat.isDirectory() || stat.isSymbolicLink() || stat.dev !== entry.stat.dev || stat.ino !== entry.stat.ino) throw new Error('Release destination changed during creation');
    }
  };
  const ensureDirectory = (filename: string) => {
    if (directories.some(entry => entry.filename === filename)) return;
    ensureDirectory(path.dirname(filename));
    assertDirectories();
    fs.mkdirSync(filename);
    directories.push({ filename, stat: fs.lstatSync(filename) });
  };
  try {
    for (const [name, bytes] of files) {
      const filename = path.join(directory, name);
      ensureDirectory(path.dirname(filename));
      assertDirectories();
      const fd = fs.openSync(filename, 'wx');
      created.push({ filename, stat: fs.fstatSync(fd) });
      try { fs.writeFileSync(fd, bytes); } finally { fs.closeSync(fd); }
    }
  } catch (error) {
    const owned = (filename: string, expected: fs.Stats) => {
      for (const entry of directories) {
        if (entry.filename !== filename && filename.startsWith(entry.filename + path.sep)) {
          const parent = fs.lstatSync(entry.filename);
          if (!parent.isDirectory() || parent.isSymbolicLink() || parent.dev !== entry.stat.dev || parent.ino !== entry.stat.ino) return false;
        }
      }
      const stat = fs.lstatSync(filename);
      return stat.dev === expected.dev && stat.ino === expected.ino;
    };
    for (const entry of created.reverse()) {
      try { if (owned(entry.filename, entry.stat)) fs.unlinkSync(entry.filename); } catch { /* Preserve replacements and continue owned cleanup. */ }
    }
    for (const entry of directories.reverse()) {
      try { if (owned(entry.filename, entry.stat)) fs.rmdirSync(entry.filename); } catch { /* Preserve concurrent additions. */ }
    }
    throw error;
  }
}

export function prepareFlyRelease(options: PrepareFlyReleaseOptions): { directory: string; plan: FlyReleasePlan } {
  const artifact = readExportArtifact(options.artifactDirectory);
  const plan: FlyReleasePlan = { schemaVersion: 1, provider: 'fly', releaseId: randomUUID(),
    app: options.app, region: options.region, url: `https://${options.app}.fly.dev/`, artifact: artifact.manifest };
  validatePlan(plan);
  if (artifact.files.has(releasePath)) throw new Error(`${releasePath} is reserved for release identity`);
  const files = hostingFiles(plan);
  for (const [name, bytes] of artifact.files) files.set(`web/${name}`, bytes);
  const requested = path.resolve(options.destination);
  const directory = path.join(fs.realpathSync(path.dirname(requested)), path.basename(requested));
  if (directory === artifact.directory || directory.startsWith(artifact.directory + path.sep)) {
    throw new Error('Release preparation must not modify the immutable export');
  }
  writeTree(directory, files);
  return { directory, plan };
}

/** Revalidate every prepared byte; edited container configuration must be prepared again. */
export function readFlyRelease(directory: string): { plan: FlyReleasePlan; files: Map<string, Buffer> } {
  const files = readTree(path.resolve(directory));
  const plan: FlyReleasePlan = JSON.parse(files.get(FLY_RELEASE_PLAN)?.toString() ?? 'null');
  validatePlan(plan);
  if (plan.artifact.files.some(file => file.path === releasePath)) throw new Error(`${releasePath} is reserved for release identity`);
  const expected = hostingFiles(plan);
  const payload = new Map<string, Buffer>();
  for (const file of plan.artifact.files) {
    const bytes = files.get(`web/${file.path}`);
    if (!bytes) throw new Error(`Prepared artifact is missing: ${file.path}`);
    payload.set(file.path, bytes);
    expected.set(`web/${file.path}`, bytes);
  }
  verifyExportFiles(plan.artifact, payload);
  for (const [name, bytes] of expected) {
    if (!files.get(name)?.equals(bytes)) throw new Error(`Prepared release changed: ${name}`);
  }
  if (files.size !== expected.size) throw new Error('Prepared release contains unexpected files');
  return { plan, files };
}

function transport(options: FlyReleaseOptions): FlyReleaseTransport {
  if (options.commandTimeoutMs !== undefined && (!Number.isFinite(options.commandTimeoutMs) || options.commandTimeoutMs <= 0) ||
      options.verificationTimeoutMs !== undefined && (!Number.isFinite(options.verificationTimeoutMs) || options.verificationTimeoutMs < 0)) {
    throw new Error('Release timeouts must be finite; command timeout must be positive and verification timeout nonnegative');
  }
  if (options.transport) return options.transport;
  const emitOutput = (chunk: unknown) => { try { options.onOutput?.(String(chunk)); } catch { /* Observers cannot interrupt deployment or lock cleanup. */ } };
  return {
    run(args, directory) {
      return new Promise((resolve, reject) => {
        const child = spawn('flyctl', args, { cwd: directory, env: { ...process.env, NO_COLOR: '1' }, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
        let output = ''; let errorOutput = '';
        const timer = setTimeout(() => { child.kill('SIGKILL'); }, options.commandTimeoutMs ?? 600000);
        child.stdout.on('data', chunk => { output = (output + chunk).slice(-8 * 1024 * 1024); emitOutput(chunk); });
        child.stderr.on('data', chunk => { errorOutput = (errorOutput + chunk).slice(-65536); emitOutput(chunk); });
        child.once('error', error => { clearTimeout(timer); reject(error); });
        child.once('close', code => { clearTimeout(timer); code === 0 ? resolve(output) : reject(new Error(`flyctl ${args[0]} failed (${code}): ${errorOutput}`)); });
      });
    },
    get(url, maxBytes) {
      return new Promise((resolve, reject) => {
        const request = https.get(url, { headers: { 'Cache-Control': 'no-cache' }, timeout: 15000 }, response => {
          if (response.statusCode !== 200) { response.resume(); reject(new Error(`HTTP ${response.statusCode} for ${url}`)); return; }
          const chunks: Buffer[] = []; let size = 0;
          response.on('data', chunk => { size += chunk.length; if (size > maxBytes) response.destroy(new Error('Release response exceeds expected size')); else chunks.push(chunk); });
          response.on('end', () => resolve(Buffer.concat(chunks)));
          response.on('error', reject);
        });
        request.on('timeout', () => request.destroy(new Error('Release verification timed out')));
        request.on('error', reject);
      });
    },
  };
}

function history(directory: string): FlyReleaseRecord[] {
  if (!fs.existsSync(directory)) return [];
  if (!fs.lstatSync(directory).isDirectory() || fs.lstatSync(directory).isSymbolicLink()) throw new Error('Release history must be a real directory');
  const sequences = new Set<number>();
  return fs.readdirSync(directory).filter(name => /^[a-f0-9-]{36}\.json$/.test(name)).map(name => {
    const filename = path.join(directory, name);
    if (!fs.lstatSync(filename).isFile() || fs.lstatSync(filename).isSymbolicLink()) throw new Error('Release records must be regular files');
    const record: FlyReleaseRecord = JSON.parse(fs.readFileSync(filename, 'utf8'));
    validatePlan(record.plan);
    if (record.schemaVersion !== 1 || `${record.operationId}.json` !== name || !['pending', 'succeeded', 'failed'].includes(record.status) ||
        !['publish', 'update', 'rollback'].includes(record.operation) || typeof record.startedAt !== 'string' || !Number.isFinite(Date.parse(record.startedAt))) {
      throw new Error('Invalid release history');
    }
    if (!Number.isSafeInteger(record.sequence) || record.sequence <= 0 || sequences.has(record.sequence)) throw new Error('Invalid or duplicate release history sequence');
    sequences.add(record.sequence);
    return record;
  }).sort((a, b) => a.sequence - b.sequence);
}

async function verifyRemote(plan: FlyReleasePlan, io: FlyReleaseTransport): Promise<void> {
  const marker = JSON.parse((await io.get(plan.url + releasePath, 8192)).toString());
  if (marker.releaseId !== plan.releaseId || marker.artifactId !== plan.artifact.artifactId || marker.buildId !== plan.artifact.build.buildId) throw new Error('The live release identity does not match');
  for (const file of plan.artifact.files) {
    const bytes = await io.get(plan.url + file.path.split('/').map(encodeURIComponent).join('/'), file.size + 1);
    if (bytes.length !== file.size || digest(bytes) !== file.sha256) throw new Error(`Live artifact mismatch: ${file.path}`);
  }
}

async function retryVerification(plan: FlyReleasePlan, io: FlyReleaseTransport, timeout: number): Promise<void> {
  const deadline = Date.now() + timeout;
  while (true) {
    try { await verifyRemote(plan, io); return; }
    catch (error) { if (Date.now() >= deadline) throw error; }
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
}

async function deploy(plan: FlyReleasePlan, options: FlyReleaseOptions, operation: FlyReleaseRecord['operation'], files?: Map<string, Buffer>, rollbackImage?: string): Promise<FlyReleaseRecord> {
  if (!['publish', 'update', 'rollback'].includes(operation)) throw new Error('Invalid release operation');
  const directory = path.resolve(options.historyDirectory);
  fs.mkdirSync(directory, { recursive: true });
  history(directory);
  const lock = path.join(directory, 'release.lock');
  const lockFd = fs.openSync(lock, 'wx');
  let temporary: string | undefined;
  let record: FlyReleaseRecord | undefined;
  const save = () => {
    const filename = path.join(directory, record!.operationId + '.json');
    const temporaryFile = filename + '.tmp';
    fs.writeFileSync(temporaryFile, json(record), { flag: 'wx' });
    fs.renameSync(temporaryFile, filename);
  };
  try {
    const records = history(directory);
    if (records.some(item => item.plan.app !== plan.app || item.plan.artifact.build.projectId !== plan.artifact.build.projectId)) throw new Error('History belongs to another app or project');
    const previous = records.filter(item => item.status === 'succeeded').slice(-1)[0];
    if (operation === 'publish' && previous) throw new Error('This app already has release history; use update');
    if (operation !== 'publish' && !previous) throw new Error('Publish a verified release before update or rollback');
    const io = transport(options);
    // Rollback is also the recovery path after a partially deployed or unhealthy
    // update. Its known image and resulting bytes are verified after deployment.
    if (previous && operation !== 'rollback') await verifyRemote(previous.plan, io);
    const sequence = (records[records.length - 1]?.sequence ?? 0) + 1;
    if (!Number.isSafeInteger(sequence)) throw new Error('Release history sequence is exhausted');
    record = { schemaVersion: 1, operationId: randomUUID(), operation, sequence, status: 'pending', plan, startedAt: new Date().toISOString() };
    save();
    temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'react-game-fly-'));
    const context = path.join(temporary, 'context');
    writeTree(context, files ?? new Map([['fly.toml', flyConfig(plan)]]));
    const args = ['deploy', context, '--app', plan.app, '--config', path.join(context, 'fly.toml'), '--ha=false', '--yes', '--wait-timeout', '120s'];
    const label = `react-game-${plan.releaseId}`;
    if (rollbackImage) args.push('--image', rollbackImage);
    else args.push('--remote-only', '--image-label', label);
    await io.run(args, context);
    const images = JSON.parse(await io.run(['image', 'show', '--app', plan.app, '--json'], context));
    if (!Array.isArray(images) || !images.length || images.some(image => image.Registry !== 'registry.fly.io' || image.Repository !== plan.app || !/^sha256:[a-f0-9]{64}$/.test(image.Digest))) throw new Error('Fly did not report a verifiable image');
    const image = `registry.fly.io/${plan.app}@${images[0].Digest}`;
    if (images.some(entry => entry.Digest !== images[0].Digest || (!rollbackImage && entry.Tag !== label)) || (rollbackImage && image !== rollbackImage)) throw new Error('Fly machines do not agree on the requested image');
    const releases = JSON.parse(await io.run(['releases', '--app', plan.app, '--json', '--image'], context));
    const release = Array.isArray(releases) ? releases.slice().sort((a, b) => b.Version - a.Version)[0] : null;
    if (!release || release.Status !== 'complete' || !Number.isInteger(release.Version) || ![image, `registry.fly.io/${plan.app}:${images[0].Tag}`].includes(release.ImageRef)) throw new Error('Fly release metadata does not match the deployed image');
    record.image = image;
    record.flyVersion = release.Version;
    await retryVerification(plan, io, options.verificationTimeoutMs ?? 60000);
    record.status = 'succeeded'; record.completedAt = new Date().toISOString(); save();
    return record;
  } catch (error) {
    if (record) { record.status = 'failed'; record.error = (error as Error).message; record.completedAt = new Date().toISOString(); save(); }
    throw error;
  } finally {
    try { if (temporary) fs.rmSync(temporary, { recursive: true, force: true }); }
    finally { try { fs.closeSync(lockFd); } finally { fs.unlinkSync(lock); } }
  }
}

export function publishFlyRelease(options: FlyReleaseOptions & { directory: string; operation?: 'publish' | 'update' }): Promise<FlyReleaseRecord> {
  const prepared = readFlyRelease(options.directory);
  return deploy(prepared.plan, options, options.operation ?? 'publish', prepared.files);
}

export function rollbackFlyRelease(options: FlyReleaseOptions & { releaseId: string }): Promise<FlyReleaseRecord> {
  const target = history(path.resolve(options.historyDirectory)).find(record => record.status === 'succeeded' && record.plan.releaseId === options.releaseId);
  if (!target?.image || !new RegExp(`^registry\\.fly\\.io/${target.plan.app}@sha256:[a-f0-9]{64}$`).test(target.image)) throw new Error('Rollback requires a successful recorded release with an immutable image digest');
  return deploy(target.plan, options, 'rollback', undefined, target.image);
}

export async function getFlyReleaseStatus(options: FlyReleaseOptions): Promise<{ status: 'empty' | 'verified' | 'mismatch'; release: FlyReleaseRecord | null; lastAttempt: FlyReleaseRecord | null; error?: string }> {
  const records = history(path.resolve(options.historyDirectory));
  const release = records.filter(record => record.status === 'succeeded').slice(-1)[0] ?? null;
  const lastAttempt = records.slice(-1)[0] ?? null;
  if (!release) return { status: 'empty', release, lastAttempt };
  try { await verifyRemote(release.plan, transport(options)); return { status: 'verified', release, lastAttempt }; }
  catch (error) { return { status: 'mismatch', release, lastAttempt, error: (error as Error).message }; }
}
