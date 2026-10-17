import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { ChildProcess, spawn } from 'node:child_process';
import { ProjectConfig, readProjectConfig } from './index';
import { createBuildIdentity } from './build';

export type ProjectOperationName = 'dev' | 'check' | 'build' | 'preview';
export type ProjectOperationStatus = 'starting' | 'checking' | 'running' | 'ready' | 'succeeded' | 'failed' | 'stopped';

export interface ProjectOperationResult {
  operation: ProjectOperationName;
  directory: string;
  projectId: string | null;
  status: ProjectOperationStatus;
  exitCode: number | null;
  outputPath: string | null;
  /** Only the currently successful build is reported; failures never retain an old ID. */
  buildId: string | null;
  stdout: string;
  stderr: string;
  error?: string;
  url?: string;
}

export interface ProjectOperationOptions {
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  /** Bounded captured tail per stream; callbacks still receive every chunk. Default 64 KiB. */
  maxOutputBytes?: number;
  /** Grace period before terminating the owned process group forcibly. Default 2 seconds. */
  stopTimeoutMs?: number;
  /** Time allowed for dev/preview to report readiness through IPC. Default 60 seconds. */
  readyTimeoutMs?: number;
  onOutput?: (chunk: string, stream: 'stdout' | 'stderr') => void;
  onStatus?: (result: ProjectOperationResult) => void;
}

export interface ProjectOperationHandle {
  /** Resolves at first readiness, first compilation failure, or terminal startup failure. */
  ready: Promise<ProjectOperationResult>;
  /** Resolves after the child and its inherited process group have been stopped. */
  result: Promise<ProjectOperationResult>;
  stop(): Promise<ProjectOperationResult>;
  getStatus(): ProjectOperationResult;
}

export interface ProjectBuildState {
  status: 'building' | 'succeeded' | 'failed';
  mode: 'production' | 'development';
  buildId: string | null;
  /** Fingerprint requested for this attempt; unknown while a watcher is invalidating. */
  requestedBuildId: string | null;
  /** Historical success, retained for diagnostics only; never authorizes preview. */
  lastSuccessfulBuildId: string | null;
  attemptId: string | null;
  outputPath: string;
  artifactDigest: string | null;
  error?: string;
}

const stateDirectory = '.react-game';
const stateFilename = 'build-state.json';
const inheritedOperations = 'REACT_GAME_ACTIVE_PROJECTS';

function metadataDirectory(directory: string, create = false): string {
  const location = path.join(directory, stateDirectory);
  if (create) {
    try { fs.mkdirSync(location); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
  try {
    const stat = fs.lstatSync(location);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`${location} must be a real directory`);
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  return location;
}

/** Read the last shared build attempt. A missing record is not evidence of a successful build. */
export function readProjectBuildState(directory: string): ProjectBuildState | null {
  const filename = path.join(metadataDirectory(path.resolve(directory)), stateFilename);
  try {
    if (!fs.lstatSync(filename).isFile()) throw new Error('Build state must be a regular file');
    const value = JSON.parse(fs.readFileSync(filename, 'utf8')) as ProjectBuildState;
    if (!['building', 'succeeded', 'failed'].includes(value.status) ||
      !['production', 'development'].includes(value.mode) || typeof value.outputPath !== 'string' ||
      !(value.buildId === null || typeof value.buildId === 'string') ||
      !(value.artifactDigest === null || typeof value.artifactDigest === 'string') ||
      ['requestedBuildId', 'lastSuccessfulBuildId', 'attemptId'].some(key => {
        const field = value[key as keyof ProjectBuildState];
        return field !== undefined && field !== null && typeof field !== 'string';
      })) {
      throw new Error('Invalid build state');
    }
    // Earlier shared builds remain readable while new attempts use all fields.
    return { ...value, requestedBuildId: value.requestedBuildId ?? value.buildId,
      lastSuccessfulBuildId: value.lastSuccessfulBuildId ?? (value.status === 'succeeded' ? value.buildId : null),
      attemptId: value.attemptId ?? null };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error(`Cannot read build state: ${(error as Error).message}`);
  }
}

function writeState(directory: string, state: ProjectBuildState): void {
  const parent = metadataDirectory(directory, true);
  const temporary = path.join(parent, `state-${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temporary, JSON.stringify(state, null, 2) + '\n', { flag: 'wx' });
    fs.renameSync(temporary, path.join(parent, stateFilename));
  } finally { try { fs.unlinkSync(temporary); } catch { /* Atomic replacement already removed it. */ } }
}

function acquireLock(directory: string): () => void {
  const filename = path.join(metadataDirectory(directory, true), 'operation.lock');
  const token = randomUUID();
  const write = () => fs.writeFileSync(filename, JSON.stringify({ pid: process.pid, token }), { flag: 'wx' });
  try { write(); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    let stale = false;
    try {
      if (!fs.lstatSync(filename).isFile()) throw new Error('Operation lock must be a regular file');
      const owner = JSON.parse(fs.readFileSync(filename, 'utf8'));
      if (!Number.isInteger(owner.pid) || owner.pid <= 0) throw new Error('Invalid operation lock');
      try { process.kill(owner.pid, 0); }
      catch (error) { stale = (error as NodeJS.ErrnoException).code === 'ESRCH'; }
    } catch { /* An ambiguous lock must never be removed automatically. */ }
    if (!stale) throw new Error('Another project operation is already running (or its lock cannot be verified)');
    fs.unlinkSync(filename);
    try { write(); } catch { throw new Error('Another project operation acquired the project lock'); }
  }
  return () => {
    try {
      if (JSON.parse(fs.readFileSync(filename, 'utf8')).token === token) fs.unlinkSync(filename);
    } catch { /* Never remove another operation's lock. */ }
  };
}

function artifactDigest(outputPath: string): string {
  const hash = createHash('sha256');
  let count = 0;
  const visit = (relative: string) => {
    const directory = path.join(outputPath, relative);
    for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      if (name === 'build-info.json') continue;
      if (entry.isDirectory()) visit(name);
      else if (entry.isFile()) {
        const contents = fs.readFileSync(path.join(outputPath, name));
        hash.update(JSON.stringify([name, contents.length]) + '\n');
        hash.update(contents);
        count++;
      } else throw new Error(`Build output contains an unsupported entry: ${name}`);
    }
  };
  visit('');
  if (!count) throw new Error('Build produced no artifacts besides build-info.json');
  return `sha256-${hash.digest('hex')}`;
}

function readBuildId(outputPath: string): string {
  const filename = path.join(outputPath, 'build-info.json');
  if (!fs.lstatSync(filename).isFile()) throw new Error('build-info.json must be a regular file');
  const info = JSON.parse(fs.readFileSync(filename, 'utf8'));
  if (typeof info.buildId !== 'string' || !info.buildId) throw new Error('build-info.json must contain a buildId');
  return info.buildId;
}

function invalidateInfo(outputPath: string): void {
  try { fs.unlinkSync(path.join(outputPath, 'build-info.json')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

/** Validate both current source identity and the complete production artifact inventory. */
export function validateCurrentBuild(directory: string): ProjectBuildState {
  const root = fs.realpathSync(directory);
  const config = readProjectConfig(root);
  const outputPath = path.resolve(root, config.paths.output);
  const previous = readProjectBuildState(root);
  const expected = createBuildIdentity(root, 'production').info.buildId;
  if (!previous || previous.status !== 'succeeded' || previous.mode !== 'production' ||
    previous.outputPath !== outputPath || previous.buildId !== expected ||
    readBuildId(outputPath) !== expected || previous.artifactDigest !== artifactDigest(outputPath)) {
    throw new Error('No current successful production build; run the shared build operation before preview');
  }
  return previous;
}

function positive(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value <= 0 || value > 10 * 1024 * 1024) throw new Error(`${name} must be a positive bounded integer`);
  return value;
}

function executable(directory: string, command: string): { command: string; prefix: string[] } {
  if (command === 'node') return { command: process.execPath, prefix: [] };
  const local = path.join(directory, 'node_modules/.bin', command);
  if (fs.existsSync(local)) {
    const resolved = fs.realpathSync(local);
    const fd = fs.openSync(resolved, 'r');
    const header = Buffer.alloc(160);
    try { fs.readSync(fd, header, 0, header.length, 0); } finally { fs.closeSync(fd); }
    if (/^#![^\r\n]*\bnode(?:\s|\r|\n|$)/.test(header.toString())) return { command: process.execPath, prefix: [resolved] };
    return { command: resolved, prefix: [] };
  }
  return { command, prefix: [] };
}

interface ChildResult { code: number | null; signal: NodeJS.Signals | null; error?: string }

function operation(directory: string, name: ProjectOperationName, options: ProjectOperationOptions): ProjectOperationHandle {
  let current: ProjectOperationResult = {
    operation: name, directory: path.resolve(directory), projectId: null, status: 'starting',
    exitCode: null, outputPath: null, buildId: null, stdout: '', stderr: '',
  };
  let resolveReady!: (result: ProjectOperationResult) => void;
  let resolveResult!: (result: ProjectOperationResult) => void;
  const ready = new Promise<ProjectOperationResult>(resolve => { resolveReady = resolve; });
  const result = new Promise<ProjectOperationResult>(resolve => { resolveResult = resolve; });
  let readySettled = false;
  let completed = false;
  let stopped = false;
  let fatalError: string | undefined;
  let child: ChildProcess | undefined;
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  let startupTimer: ReturnType<typeof setTimeout> | undefined;
  let previewTimer: ReturnType<typeof setInterval> | undefined;
  let unlock: (() => void) | undefined;
  let config: ProjectConfig | undefined;
  let ownsBuildState = false;
  let requestedBuildId: string | null = null;
  let lastSuccessfulBuildId: string | null = null;
  let attemptId: string | null = null;
  let attemptStatus: ProjectBuildState['status'] | undefined;
  let previewBuildId: string | null = null;
  let developmentBuildId: string | null = null;
  let developmentUrl: string | undefined;
  let outputLimit = 64 * 1024;
  let stopTimeout = 2000;
  let stdout = Buffer.alloc(0);
  let stderr = Buffer.alloc(0);
  const snapshot = () => ({ ...current });
  const settleReady = () => {
    if (!readySettled) { readySettled = true; clearTimeout(startupTimer); resolveReady(snapshot()); }
  };
  const update = (changes: Partial<ProjectOperationResult>) => {
    current = { ...current, ...changes };
    try { options.onStatus?.(snapshot()); } catch { /* Observer failures cannot leak child processes. */ }
    if (current.status === 'ready') settleReady();
  };
  const state = (status: ProjectBuildState['status'], buildId: string | null = null, digest: string | null = null, error?: string) => {
    if (!current.outputPath) return;
    if (status === 'succeeded') requestedBuildId = lastSuccessfulBuildId = buildId;
    attemptStatus = status;
    writeState(current.directory, { status, mode: name === 'dev' ? 'development' : 'production',
      buildId, requestedBuildId, lastSuccessfulBuildId, attemptId,
      outputPath: current.outputPath, artifactDigest: digest, ...(error ? { error } : {}) });
  };
  const signalGroup = (signal: NodeJS.Signals) => {
    if (!child?.pid) return;
    try {
      if (process.platform === 'win32') {
        if (signal === 'SIGKILL') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => {});
        else child.kill(signal);
      } else process.kill(-child.pid, signal);
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') child.kill(signal); }
  };
  const terminate = () => {
    signalGroup('SIGTERM');
    if (!killTimer && child) killTimer = setTimeout(() => signalGroup('SIGKILL'), stopTimeout);
  };
  const requestStop = () => { if (!completed) { stopped = true; terminate(); } };
  const append = (value: Buffer | string, stream: 'stdout' | 'stderr') => {
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
    if (stream === 'stdout') { stdout = Buffer.concat([stdout, chunk]).subarray(-outputLimit); current.stdout = stdout.toString(); }
    else { stderr = Buffer.concat([stderr, chunk]).subarray(-outputLimit); current.stderr = stderr.toString(); }
    try { options.onOutput?.(chunk.toString(), stream); } catch { /* Keep managing the child if an observer throws. */ }
  };
  const failChild = (message: string) => { fatalError = message; terminate(); };
  const message = (value: unknown) => {
    if (!value || typeof value !== 'object' || stopped || completed || fatalError) return;
    const event = value as { type?: string; status?: string; buildId?: string; requestedBuildId?: string | null; attemptId?: string; error?: string; url?: string };
    if ((name === 'preview' || name === 'dev') && event.type === 'react-game:ready') {
      if (typeof event.url !== 'string' || !/^https?:\/\//.test(event.url)) { failChild('Preview reported an invalid readiness URL'); return; }
      if (name === 'preview') {
        try {
          const initial = validateCurrentBuild(current.directory);
          if (initial.buildId !== previewBuildId) throw new Error('Build changed while preview was starting');
          update({ status: 'ready', url: event.url, buildId: previewBuildId });
          clearInterval(previewTimer);
          previewTimer = setInterval(() => {
            try {
              const latest = readProjectBuildState(current.directory);
              if (!latest || latest.status !== 'succeeded' || latest.mode !== 'production' ||
                latest.buildId !== initial.buildId || latest.artifactDigest !== initial.artifactDigest ||
                latest.outputPath !== initial.outputPath || readBuildId(initial.outputPath) !== initial.buildId) {
                throw new Error('Production build was invalidated or replaced; rebuild successfully and restart preview');
              }
            } catch (error) {
              clearInterval(previewTimer);
              const failure = (error as Error).message;
              update({ status: 'failed', buildId: null, url: undefined, error: failure });
              failChild(failure);
            }
          }, 250);
        } catch (error) { failChild((error as Error).message); }
      }
      else {
        developmentUrl = event.url;
        if (developmentBuildId) update({ status: 'ready', url: developmentUrl, buildId: developmentBuildId });
      }
    }
    if ((name !== 'dev' && name !== 'build') || event.type !== 'react-game:build') return;
    try {
      if (name === 'build') {
        if (event.status === 'building') {
          requestedBuildId = typeof event.requestedBuildId === 'string' ? event.requestedBuildId : null;
          state('building');
        }
        return;
      }
      if (event.status === 'building') {
        if (typeof event.attemptId === 'string') attemptId = event.attemptId;
        else if (attemptStatus !== 'building') attemptId = randomUUID();
        requestedBuildId = typeof event.requestedBuildId === 'string' ? event.requestedBuildId : null;
        developmentBuildId = null;
        state('building');
        update({ status: 'running', buildId: null, error: undefined });
      } else if (event.status === 'failed') {
        if (event.attemptId && event.attemptId !== attemptId) return;
        developmentBuildId = null;
        const error = typeof event.error === 'string' ? event.error : 'Development compilation failed';
        state('failed', null, null, error);
        update({ status: 'failed', buildId: null, error });
        settleReady();
      } else if (event.status === 'succeeded') {
        if (event.attemptId && event.attemptId !== attemptId) return;
        const expected = createBuildIdentity(current.directory, 'development').info.buildId;
        if (event.buildId !== expected) throw new Error('Development compiler reported a stale or invalid build ID');
        developmentBuildId = expected;
        state('succeeded', expected);
        update({ status: developmentUrl ? 'ready' : 'running', buildId: developmentUrl ? expected : null,
          url: developmentUrl, error: undefined });
      }
    } catch (error) { failChild((error as Error).message); }
  };
  const runChild = (operationName: ProjectOperationName): Promise<ChildResult> => new Promise(resolve => {
    if (stopped) { resolve({ code: null, signal: null }); return; }
    const descriptor = config!.operations[operationName];
    const resolved = executable(current.directory, descriptor.command);
    const ancestry = JSON.parse(process.env[inheritedOperations] || '[]') as string[];
    const env = { ...process.env, ...options.env,
      PATH: path.join(current.directory, 'node_modules/.bin') + path.delimiter + (options.env?.PATH ?? process.env.PATH ?? ''),
      [inheritedOperations]: JSON.stringify([...ancestry, current.directory]),
    };
    let failure: string | undefined;
    child = spawn(resolved.command, [...resolved.prefix, ...descriptor.args], {
      cwd: current.directory, env, shell: false, detached: process.platform !== 'win32',
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    child.stdout!.on('data', chunk => append(chunk, 'stdout'));
    child.stderr!.on('data', chunk => append(chunk, 'stderr'));
    child.on('message', message);
    child.on('error', error => { failure = `Cannot execute ${descriptor.command}: ${error.message}`; });
    child.on('exit', () => {
      // A command may leave inherited workers behind; stop them before resolving.
      terminate();
    });
    child.on('close', (code, signal) => {
      signalGroup('SIGKILL');
      clearTimeout(killTimer); killTimer = undefined; child = undefined;
      resolve({ code, signal, error: failure });
    });
    if (stopped) terminate();
  });
  const finish = (changes: Partial<ProjectOperationResult>) => {
    completed = true;
    clearTimeout(startupTimer); clearTimeout(killTimer); clearInterval(previewTimer);
    options.signal?.removeEventListener('abort', requestStop);
    unlock?.();
    update(changes);
    settleReady();
    resolveResult(snapshot());
  };
  const execute = async () => {
    try {
      outputLimit = positive(options.maxOutputBytes, 64 * 1024, 'maxOutputBytes');
      stopTimeout = positive(options.stopTimeoutMs, 2000, 'stopTimeoutMs');
      const readyTimeout = positive(options.readyTimeoutMs, 60000, 'readyTimeoutMs');
      current.directory = fs.realpathSync(current.directory);
      const ancestry: unknown = JSON.parse(process.env[inheritedOperations] || '[]');
      if (!Array.isArray(ancestry) || ancestry.includes(current.directory)) throw new Error('Recursive project operation detected; configure the underlying executable instead of this operation');
      config = readProjectConfig(current.directory);
      current.projectId = config.id;
      current.outputPath = path.resolve(current.directory, config.paths.output);
      if (config.paths.output === stateDirectory || config.paths.output.startsWith(stateDirectory + '/')) throw new Error('Project output cannot overlap .react-game operation metadata');
      if (name !== 'preview') unlock = acquireLock(current.directory);
      options.signal?.addEventListener('abort', requestStop, { once: true });
      if (options.signal?.aborted) requestStop();
      if (stopped) { finish({ status: 'stopped', buildId: null }); return; }
      if (name === 'build' || name === 'dev') {
        try { lastSuccessfulBuildId = readProjectBuildState(current.directory)?.lastSuccessfulBuildId ?? null; }
        catch { /* A new checked attempt may replace unreadable historical metadata. */ }
        ownsBuildState = true;
        attemptId = randomUUID();
        state('building');
        invalidateInfo(current.outputPath);
        requestedBuildId = createBuildIdentity(current.directory, name === 'dev' ? 'development' : 'production').info.buildId;
        state('building');
      }
      if (name === 'preview') {
        previewBuildId = validateCurrentBuild(current.directory).buildId;
      }
      if (name === 'build') {
        update({ status: 'checking', buildId: null });
        const checked = await runChild('check');
        if (stopped) throw new Error('Build stopped');
        if (checked.error || checked.code !== 0) throw Object.assign(new Error(checked.error || `Project check failed${checked.signal ? ` (${checked.signal})` : ''}`), { exitCode: checked.error ? null : checked.code });
      }
      update({ status: 'running' });
      if (name === 'dev' || name === 'preview') startupTimer = setTimeout(() => failChild(`${name} did not report readiness within ${readyTimeout}ms`), readyTimeout);
      const execution = await runChild(name);
      if (fatalError) throw Object.assign(new Error(fatalError), { exitCode: execution.code });
      if (stopped) {
        if (ownsBuildState) state('failed', null, null, 'Operation stopped');
        finish({ status: 'stopped', exitCode: execution.code, buildId: null, error: undefined, url: undefined });
        return;
      }
      if (execution.error || execution.code !== 0 || name === 'dev' || name === 'preview') {
        throw Object.assign(new Error(execution.error || `${name} ${execution.code === 0 ? 'exited before it was stopped' : 'failed'}${execution.signal ? ` (${execution.signal})` : ''}`), { exitCode: execution.error ? null : execution.code });
      }
      if (name === 'build') {
        readProjectConfig(current.directory); // Revalidate paths after running the configured tools.
        const expected = createBuildIdentity(current.directory, 'production').info.buildId;
        if (readBuildId(current.outputPath) !== expected) throw new Error('Build metadata is stale or does not match the current project');
        const digest = artifactDigest(current.outputPath);
        state('succeeded', expected, digest);
        finish({ status: 'succeeded', exitCode: 0, buildId: expected });
      } else finish({ status: 'succeeded', exitCode: 0, buildId: null });
    } catch (error) {
      const failure = error as Error & { exitCode?: number | null };
      if (ownsBuildState) {
        try { state('failed', null, null, failure.message); invalidateInfo(current.outputPath!); }
        catch (stateError) { failure.message += `; invalidation failed: ${(stateError as Error).message}`; }
      }
      finish({ status: stopped ? 'stopped' : 'failed', exitCode: failure.exitCode ?? null,
        buildId: null, error: stopped ? undefined : failure.message, url: undefined });
    }
  };
  // Return the handle before even synchronous validation can notify its observer.
  queueMicrotask(() => { void execute(); });
  return { ready, result, stop: () => { requestStop(); return result; }, getStatus: snapshot };
}

/** Run a finite operation. Builds always check first and invalidate any prior success. */
export function runProjectOperation(directory: string, name: 'check' | 'build', options: ProjectOperationOptions = {}): Promise<ProjectOperationResult> {
  if (name !== 'check' && name !== 'build') throw new Error('runProjectOperation supports check and build');
  return operation(directory, name, options).result;
}

/** Start an owned long-running process. Dev compiler and preview readiness use the public IPC protocol. */
export function startProjectOperation(directory: string, name: 'dev' | 'preview', options: ProjectOperationOptions = {}): ProjectOperationHandle {
  if (name !== 'dev' && name !== 'preview') throw new Error('startProjectOperation supports dev and preview');
  return operation(directory, name, options);
}
