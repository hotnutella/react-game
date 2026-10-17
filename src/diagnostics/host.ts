import { DiagnosticPerformanceCollector, type DiagnosticPerformanceOptions, type DiagnosticPerformanceSnapshot } from './performance';
import { copyDiagnosticValue, type JsonValue } from './serialization';
import { DiagnosticObjectRegistry, type DiagnosticObjectInput, type DiagnosticObjectRegistrationResult,
  type DiagnosticObjectResult, type DiagnosticObjectSelection, type DiagnosticObjectSnapshot } from './objects';

export const DIAGNOSTIC_PROTOCOL_VERSION = 1;
export type DiagnosticRuntimeStatus = 'starting' | 'running' | 'failed' | 'stopped';
export interface DiagnosticError { source: string; message: string; observedAt: number }
export interface DiagnosticBuildState {
  connection: 'disabled' | 'connecting' | 'connected' | 'unavailable';
  status: 'unknown' | 'building' | 'succeeded' | 'failed';
  attemptId: string | null;
  requestedBuildId: string | null;
  lastSuccessfulBuildId: string | null;
  /** Immutable identity embedded in the bundle that owns this mounted host. */
  displayedBuildId: string;
  error: string | null;
}
export interface DiagnosticSnapshot {
  protocolVersion: 1;
  projectId: string;
  sessionId: string;
  observedAt: number;
  runtime: { status: DiagnosticRuntimeStatus; errors: DiagnosticError[] };
  build: DiagnosticBuildState;
  game: JsonValue;
  objects: DiagnosticObjectSnapshot[];
  selection: DiagnosticObjectSnapshot | null;
  performance: DiagnosticPerformanceSnapshot | null;
}
export interface DiagnosticApi {
  readonly snapshot: () => DiagnosticSnapshot;
  /** Select diagnostic context only; this cannot invoke gameplay actions. */
  readonly selectObject: (selection: DiagnosticObjectSelection | null) => DiagnosticObjectResult;
}
export interface DiagnosticsTarget {
  readonly __REACT_GAME_DIAGNOSTICS__?: DiagnosticApi;
  readonly document?: Document;
  readonly fetch?: typeof fetch;
  readonly location?: Pick<Location, 'href'>;
}
export interface DiagnosticOptions {
  projectId: string;
  buildId: string;
  target?: DiagnosticsTarget;
  /** Optional same-origin tooling endpoint. Static deployments may omit it. */
  buildStatusUrl?: string;
  /** Build status polling interval, 100–60,000 ms; defaults to 1,000. */
  pollIntervalMs?: number;
  /** Opt-in bounded CPU timings and live resource counts; disabled by default. */
  performance?: boolean | DiagnosticPerformanceOptions;
}
export interface DiagnosticHost {
  readonly api: DiagnosticApi;
  readonly performance?: DiagnosticPerformanceCollector;
  publish(): void;
  setRuntimeStatus(status: 'running' | 'failed' | 'stopped'): void;
  recordError(source: string, error: unknown): void;
  setSnapshotProvider(provider: () => JsonValue): () => void;
  registerObject(object: DiagnosticObjectInput): DiagnosticObjectRegistrationResult;
  dispose(): void;
}

const owners = new WeakMap<DiagnosticsTarget, DiagnosticHost>();
let nextSession = 0;
const message = (error: unknown) => {
  try { return (error instanceof Error ? error.message : String(error)).slice(0, 2000); }
  catch { return 'Unknown diagnostic error'; }
};
function identity(value: unknown, field: string): asserts value is string {
  if (typeof value !== 'string' || !value.trim() || value.length > 256) throw new Error(`${field} must be a nonempty string of at most 256 characters`);
}
function nullableIdentity(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && value.length > 0 && value.length <= 256);
}

/** An opt-in read-only transport. The owner supplies its own explicit game serializer. */
export function createDiagnosticHost(options: DiagnosticOptions): DiagnosticHost {
  identity(options.projectId, 'projectId');
  identity(options.buildId, 'buildId');
  const interval = options.pollIntervalMs ?? 1000;
  if (!Number.isInteger(interval) || interval < 100 || interval > 60000) throw new Error('pollIntervalMs must be an integer between 100 and 60000');
  if (options.buildStatusUrl !== undefined && (typeof options.buildStatusUrl !== 'string' || !options.buildStatusUrl.trim())) {
    throw new Error('buildStatusUrl must be a nonempty string');
  }
  const target = options.target ?? (typeof window === 'undefined' ? {} : window as DiagnosticsTarget);
  let buildStatusUrl = options.buildStatusUrl;
  if (buildStatusUrl) {
    const location = target.location?.href ?? globalThis.location?.href;
    if (location) {
      const resolved = new URL(buildStatusUrl, target.document?.baseURI || location);
      if (resolved.origin !== new URL(location).origin || !['http:', 'https:'].includes(resolved.protocol)) {
        throw new Error('buildStatusUrl must use the current page origin');
      }
      buildStatusUrl = resolved.href;
    } else if (/^[a-z][a-z\d+.-]*:|^[/\\]{2}/i.test(buildStatusUrl)) {
      throw new Error('buildStatusUrl requires a page origin for absolute URLs');
    }
  }
  if (options.performance !== undefined && typeof options.performance !== 'boolean' &&
    (!options.performance || typeof options.performance !== 'object')) throw new Error('performance must be a boolean or options object');
  const performance = options.performance === undefined || options.performance === false ? undefined
    : new DiagnosticPerformanceCollector(options.performance === true ? {} : options.performance, () => host.publish());
  const existing = owners.get(target);
  if (!existing && Object.getOwnPropertyDescriptor(target, '__REACT_GAME_DIAGNOSTICS__')) {
    throw new Error('Diagnostic target already has a host that this engine does not own');
  }
  const projectId = options.projectId;
  const sessionId = typeof globalThis.crypto?.randomUUID === 'function' ? globalThis.crypto.randomUUID()
    : `session-${Date.now().toString(36)}-${(++nextSession).toString(36)}-${Math.random().toString(36).slice(2)}`;
  let active = true;
  let runtimeStatus: DiagnosticRuntimeStatus = 'starting';
  const errors: DiagnosticError[] = [];
  let provider: (() => JsonValue) | undefined;
  let providerToken = 0;
  let game: JsonValue = null;
  let node: HTMLScriptElement | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let pending: AbortController | undefined;
  let pendingTimeout: ReturnType<typeof setTimeout> | undefined;
  let build: DiagnosticBuildState = {
    connection: buildStatusUrl ? 'connecting' : 'disabled', status: 'unknown', attemptId: null,
    requestedBuildId: null, lastSuccessfulBuildId: null, displayedBuildId: options.buildId, error: null,
  };
  const addError = (source: string, error: unknown) => {
    const detail = { source: message(source).slice(0, 64), message: message(error), observedAt: Date.now() };
    const last = errors[errors.length - 1];
    if (last?.source === detail.source && last.message === detail.message) return;
    errors.push(detail);
    if (errors.length > 20) errors.shift();
  };
  const objects = new DiagnosticObjectRegistry(sessionId, () => host.publish(), error => {
    addError('objects', error);
    host.publish();
  });
  const sample = (): DiagnosticSnapshot => {
    if (active && provider) {
      try { game = copyDiagnosticValue(provider()); }
      catch (error) { addError('snapshot', error); }
    }
    let observation: DiagnosticPerformanceSnapshot | null = null;
    if (performance) {
      try { observation = performance.snapshot(); observation.counts.registeredDiagnosticObjects = objects.size; }
      catch (error) { addError('performance', error); }
    }
    return {
      protocolVersion: DIAGNOSTIC_PROTOCOL_VERSION, projectId, sessionId, observedAt: Date.now(),
      runtime: { status: runtimeStatus, errors: errors.map(error => ({ ...error })) },
      build: { ...build }, game: copyDiagnosticValue(game), ...objects.snapshot(), performance: observation,
    };
  };
  const api: DiagnosticApi = Object.freeze({ snapshot: sample, selectObject: (selection: DiagnosticObjectSelection | null) => objects.select(selection) });
  const host: DiagnosticHost = {
    api, performance,
    publish() {
      if (!active || target.__REACT_GAME_DIAGNOSTICS__ !== api) return;
      const snapshot = sample();
      if (node) node.textContent = JSON.stringify(snapshot);
    },
    setRuntimeStatus(status) {
      if (!active) return;
      runtimeStatus = status;
      host.publish();
    },
    recordError(source, error) {
      if (!active) return;
      addError(source, error);
      host.publish();
    },
    registerObject(object) { return objects.register(object); },
    setSnapshotProvider(next) {
      if (!active) return () => {};
      if (typeof next !== 'function') throw new Error('Diagnostic snapshot provider must be a function');
      provider = next;
      const token = ++providerToken;
      host.publish();
      return () => { if (providerToken === token) provider = undefined; };
    },
    dispose() {
      if (!active) return;
      active = false;
      objects.dispose();
      performance?.stop();
      runtimeStatus = 'stopped';
      provider = undefined;
      clearInterval(timer);
      pending?.abort();
      pending = undefined;
      clearTimeout(pendingTimeout);
      pendingTimeout = undefined;
      node?.remove();
      node = undefined;
      if (owners.get(target) === host) owners.delete(target);
      if (target.__REACT_GAME_DIAGNOSTICS__ === api) Reflect.deleteProperty(target, '__REACT_GAME_DIAGNOSTICS__');
    },
  };
  const poll = async () => {
    if (!active || pending || !buildStatusUrl) return;
    const controller = new AbortController();
    pending = controller;
    const timeout = setTimeout(() => {
      if (!active || pending !== controller) return;
      controller.abort();
      pending = undefined;
      pendingTimeout = undefined;
      build = { ...build, connection: 'unavailable', error: 'Build status request timed out' };
      host.publish();
    }, 5000);
    pendingTimeout = timeout;
    try {
      const fetcher = target.fetch?.bind(target) ?? globalThis.fetch?.bind(globalThis);
      if (!fetcher) throw new Error('Build status fetch is unavailable');
      const response = await fetcher(buildStatusUrl, { signal: controller.signal, cache: 'no-store', credentials: 'same-origin' });
      if (!response.ok) throw new Error(`Build status request failed (${response.status})`);
      const value = await response.json();
      if (!active || pending !== controller) return;
      if (!value || value.protocolVersion !== DIAGNOSTIC_PROTOCOL_VERSION || value.projectId !== projectId ||
        !['building', 'succeeded', 'failed'].includes(value.status) || !nullableIdentity(value.requestedBuildId) ||
        !nullableIdentity(value.lastSuccessfulBuildId) || !nullableIdentity(value.attemptId) ||
        !(value.error === null || typeof value.error === 'string')) {
        throw new Error('Build status does not match this project or protocol');
      }
      build = { ...build, connection: 'connected', status: value.status, attemptId: value.attemptId,
        requestedBuildId: value.requestedBuildId, lastSuccessfulBuildId: value.lastSuccessfulBuildId,
        error: value.error === null ? null : value.error.slice(0, 2000) };
      host.publish();
    } catch (error) {
      if (!active || pending !== controller) return;
      build = { ...build, connection: 'unavailable', error: message(error) };
      host.publish();
    } finally {
      clearTimeout(timeout);
      if (pending === controller) { pending = undefined; pendingTimeout = undefined; }
    }
  };
  existing?.dispose();
  try {
    Object.defineProperty(target, '__REACT_GAME_DIAGNOSTICS__', { value: api, configurable: true, enumerable: false, writable: false });
    owners.set(target, host);
    if (target.document) {
      node = target.document.createElement('script');
      node.id = 'react-game-diagnostics';
      node.type = 'application/json';
      node.hidden = true;
      target.document.body.appendChild(node);
    }
    host.publish();
    if (buildStatusUrl) {
      void poll();
      timer = setInterval(() => { void poll(); }, interval);
    }
  } catch (error) { host.dispose(); throw error; }
  return host;
}
