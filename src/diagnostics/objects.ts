import { copyDiagnosticValue, type JsonValue } from './serialization';

export interface DiagnosticObjectSource {
  /** Author-supplied project-relative filename; this is a hint, not a JSX lookup. */
  file: string;
  line?: number;
}
export interface DiagnosticObjectDetails {
  kind: string;
  label: string;
  /** Detached JSON data, limited to 8 KiB when encoded as UTF-8. */
  properties: JsonValue;
  source?: DiagnosticObjectSource;
}
export interface DiagnosticObjectInput extends DiagnosticObjectDetails {
  /** Stable semantic ID chosen by the author, never derived by the registry. */
  id: string;
}
export interface DiagnosticObjectSnapshot extends DiagnosticObjectInput { registrationId: string }
export interface DiagnosticObjectReference { id: string; registrationId: string }
export type DiagnosticObjectSelection = DiagnosticObjectReference;
export type DiagnosticObjectFailureReason = 'duplicate-id' | 'invalid-object' | 'capacity' | 'not-found'
  | 'stale-registration' | 'disposed' | 'invalid-selection';
export type DiagnosticObjectResult = { ok: true } | { ok: false; reason: DiagnosticObjectFailureReason; message: string };
export interface DiagnosticObjectRegistration {
  readonly id: string;
  readonly registrationId: string;
  /** Replace explicit metadata without changing semantic ID or registration identity. */
  update(details: DiagnosticObjectDetails): DiagnosticObjectResult;
  dispose(): void;
}
export type DiagnosticObjectRegistrationResult = { ok: true; registration: DiagnosticObjectRegistration }
  | Extract<DiagnosticObjectResult, { ok: false }>;

function object(value: unknown, keys: string[], required: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new Error('Object metadata must be a plain object');
  if (Object.getOwnPropertySymbols(value).length) throw new Error('Object metadata cannot contain symbol keys');
  const fields = Object.getOwnPropertyDescriptors(value);
  for (const [key, descriptor] of Object.entries(fields)) {
    if (!keys.includes(key)) throw new Error(`Unknown object metadata field: ${key}`);
    if (!('value' in descriptor) || !descriptor.enumerable) throw new Error('Object metadata cannot contain getters or hidden fields');
  }
  for (const key of required) if (!Object.hasOwnProperty.call(fields, key)) throw new Error(`Object metadata requires ${key}`);
  return Object.fromEntries(Object.entries(fields).map(([key, descriptor]) => [key, descriptor.value]));
}
function validationError(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 2000) : 'Invalid object metadata';
}
function identifier(value: unknown, field: string, maximum: number): asserts value is string {
  if (typeof value !== 'string' || value.length > maximum || !/^[A-Za-z][A-Za-z0-9._:/-]*$/.test(value)) {
    throw new Error(`${field} must start with a letter and contain at most ${maximum} letters, digits, '.', '_', ':', '/' or '-'`);
  }
}
function details(value: unknown, includeId: boolean): DiagnosticObjectDetails | DiagnosticObjectInput {
  const fields = object(value, ['kind', 'label', 'properties', 'source', ...(includeId ? ['id'] : [])],
    ['kind', 'label', 'properties', ...(includeId ? ['id'] : [])]);
  if (includeId) identifier(fields.id, 'Object id', 128);
  identifier(fields.kind, 'Object kind', 64);
  if (typeof fields.label !== 'string' || !fields.label.trim() || fields.label.length > 160 || /[\x00-\x1f\x7f]/.test(fields.label)) {
    throw new Error('Object label must contain 1–160 visible characters');
  }
  const properties = copyDiagnosticValue(fields.properties);
  if (new TextEncoder().encode(JSON.stringify(properties)).length > 8192) throw new Error('Object properties exceed the 8 KiB limit');
  let source: DiagnosticObjectSource | undefined;
  if (fields.source !== undefined) {
    const input = object(fields.source, ['file', 'line'], ['file']);
    if (typeof input.file !== 'string' || !input.file || input.file.length > 256 || /[\\:\x00-\x1f\x7f?#<>|*]/.test(input.file) ||
      input.file.startsWith('/') || input.file.split('/').some(part => !part || part === '.' || part === '..' || /[. ]$/.test(part))) {
      throw new Error('Object source.file must be a normalized project-relative filename of at most 256 characters');
    }
    if (input.line !== undefined && (typeof input.line !== 'number' || !Number.isSafeInteger(input.line) || input.line < 1 || input.line > 10_000_000)) {
      throw new Error('Object source.line must be a positive line number');
    }
    source = { file: input.file, ...(input.line === undefined ? {} : { line: input.line as number }) };
  }
  return { ...(includeId ? { id: fields.id as string } : {}), kind: fields.kind, label: fields.label,
    properties, ...(source ? { source } : {}) };
}
function sameDetails(a: DiagnosticObjectDetails, b: DiagnosticObjectDetails): boolean {
  return a.kind === b.kind && a.label === b.label && a.source?.file === b.source?.file && a.source?.line === b.source?.line &&
    JSON.stringify(a.properties) === JSON.stringify(b.properties);
}
function copy(value: DiagnosticObjectSnapshot): DiagnosticObjectSnapshot {
  return { ...value, properties: copyDiagnosticValue(value.properties), ...(value.source ? { source: { ...value.source } } : {}) };
}

/** Root-scoped semantic metadata. It does not access game objects or invoke gameplay commands. */
export class DiagnosticObjectRegistry {
  private readonly entries = new Map<string, DiagnosticObjectSnapshot>();
  private selected: DiagnosticObjectSelection | null = null;
  private sequence = 0;
  private disposed = false;

  constructor(private readonly sessionId: string, private readonly changed: () => void = () => {},
    private readonly failed: (message: string) => void = () => {}) {}

  private reject(reason: DiagnosticObjectFailureReason, message: string): Extract<DiagnosticObjectResult, { ok: false }> {
    if (!this.disposed) this.failed(message);
    return { ok: false, reason, message };
  }

  register(input: DiagnosticObjectInput): DiagnosticObjectRegistrationResult {
    if (this.disposed) return this.reject('disposed', 'Object registry is disposed');
    let value: DiagnosticObjectInput;
    try { value = details(input, true) as DiagnosticObjectInput; }
    catch (error) { return this.reject('invalid-object', validationError(error)); }
    if (this.entries.has(value.id)) return this.reject('duplicate-id', `Object ID is already registered: ${value.id}`);
    if (this.entries.size >= 128) return this.reject('capacity', 'Object registry already contains 128 entries');
    const registrationId = `${this.sessionId}:object:${++this.sequence}`;
    const entry = { ...value, registrationId };
    this.entries.set(value.id, entry);
    this.changed();
    const registration: DiagnosticObjectRegistration = Object.freeze({
      id: value.id, registrationId,
      update: (next: DiagnosticObjectDetails): DiagnosticObjectResult => {
        if (this.disposed) return this.reject('disposed', 'Object registry is disposed');
        const current = this.entries.get(value.id);
        if (!current || current.registrationId !== registrationId) return this.reject('stale-registration', `Object registration is no longer current: ${value.id}`);
        let updated: DiagnosticObjectDetails;
        try { updated = details(next, false); }
        catch (error) { return this.reject('invalid-object', validationError(error)); }
        if (sameDetails(current, updated)) return { ok: true };
        this.entries.set(value.id, { ...updated, id: value.id, registrationId });
        this.changed();
        return { ok: true };
      },
      dispose: () => {
        if (this.entries.get(value.id)?.registrationId !== registrationId) return;
        this.entries.delete(value.id);
        if (this.selected?.registrationId === registrationId) this.selected = null;
        this.changed();
      },
    });
    return { ok: true, registration };
  }

  select(selection: DiagnosticObjectSelection | null): DiagnosticObjectResult {
    if (this.disposed) return this.reject('disposed', 'Object registry is disposed');
    if (selection === null) {
      if (this.selected) { this.selected = null; this.changed(); }
      return { ok: true };
    }
    let value: Record<string, unknown>;
    try {
      value = object(selection, ['id', 'registrationId'], ['id', 'registrationId']);
      identifier(value.id, 'Object id', 128);
      if (typeof value.registrationId !== 'string' || !value.registrationId || value.registrationId.length > 512) throw new Error('Object selection requires a bounded registrationId');
    } catch (error) { return this.reject('invalid-selection', validationError(error)); }
    const entry = this.entries.get(value.id);
    if (!entry) return this.reject('not-found', `Object ID is not registered: ${value.id}`);
    if (entry.registrationId !== value.registrationId) return this.reject('stale-registration', `Object registration is no longer current: ${value.id}`);
    if (this.selected?.registrationId !== entry.registrationId) {
      this.selected = { id: entry.id, registrationId: entry.registrationId };
      this.changed();
    }
    return { ok: true };
  }

  get size(): number { return this.entries.size; }

  snapshot(): { objects: DiagnosticObjectSnapshot[]; selection: DiagnosticObjectSnapshot | null } {
    const objects = [...this.entries.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0).map(copy);
    const selected = this.selected && this.entries.get(this.selected.id);
    return { objects, selection: selected && selected.registrationId === this.selected?.registrationId ? copy(selected) : null };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.entries.clear();
    this.selected = null;
    this.changed();
  }
}
