export type ImageResourceStatus = 'loading' | 'ready' | 'error' | 'released';

export interface ImageResourceSnapshot {
  readonly url: string;
  readonly status: ImageResourceStatus;
  readonly image?: HTMLImageElement;
  readonly error?: string;
  readonly attempt: number;
}

export interface ImageResourceHandle {
  getSnapshot(): ImageResourceSnapshot;
  subscribe(listener: () => void): () => void;
  retry(): void;
  release(): void;
}

export interface ImagePreloadRequest {
  readonly url: string;
  /** Defaults to true. A failed optional image does not prevent readiness. */
  readonly required?: boolean;
}

export interface ImagePreloadResourceSnapshot extends ImageResourceSnapshot {
  readonly required: boolean;
}

export interface ImagePreloadSnapshot {
  readonly status: ImageResourceStatus;
  readonly total: number;
  readonly settled: number;
  readonly loaded: number;
  readonly failed: number;
  readonly requiredFailed: number;
  readonly optionalFailed: number;
  /** Settled resources / total, in the range 0–1. An empty group is ready at 1. */
  readonly progress: number;
  readonly resources: readonly ImagePreloadResourceSnapshot[];
}

export interface ImagePreloadHandle {
  getSnapshot(): ImagePreloadSnapshot;
  subscribe(listener: () => void): () => void;
  /** Starts a fresh shared attempt for failed images only. */
  retry(): void;
  release(): void;
}

export interface ImageResourceManagerOptions {
  /** Optional browser image factory, useful for deterministic loaders and tests. */
  createImage?: () => HTMLImageElement;
}

export interface ImageResourceCounts {
  readonly ready: number;
  readonly pending: number;
  readonly failed: number;
  readonly total: number;
  readonly owners: number;
}

interface Entry {
  readonly url: string;
  snapshot: ImageResourceSnapshot;
  image?: HTMLImageElement;
  generation: number;
  readonly owners: Set<ManagedImageHandle>;
}

function validateURL(url: unknown): asserts url is string {
  if (typeof url !== 'string' || !url.length || url.trim() !== url) {
    throw new Error('Image URL must be a nonempty string without surrounding whitespace');
  }
}

function validateObject(value: unknown, keys: readonly string[], label: string): void {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
    Object.getOwnPropertySymbols(value).length || Object.getOwnPropertyNames(value).some(key => !keys.includes(key)) ||
    Object.getOwnPropertyNames(value).some(key => !('value' in Object.getOwnPropertyDescriptor(value, key)!))) {
    throw new Error(`${label} must be a plain object with data properties: ${keys.join(', ')}`);
  }
}

function notify(listeners: Set<() => void>): void {
  for (const listener of [...listeners]) {
    if (!listeners.has(listener)) continue;
    // A consumer observer must not interrupt delivery or resource cleanup.
    try { listener(); } catch { /* Isolate observer failures. */ }
  }
}

function subscribe(listeners: Set<() => void>, listener: () => void, released: boolean): () => void {
  if (typeof listener !== 'function') throw new Error('Image resource listener must be a function');
  if (released) return () => {};
  // Separate registrations remain independent even for the same callback.
  const registration = () => listener();
  listeners.add(registration);
  return () => { listeners.delete(registration); };
}

function detach(image: HTMLImageElement, cancel: boolean): void {
  try { image.onload = null; } catch { /* Best-effort injected loader cleanup. */ }
  try { image.onerror = null; } catch { /* Best-effort injected loader cleanup. */ }
  if (cancel) {
    // Invalidate callbacks first; clearing src also asks the browser to stop its request.
    try { image.src = ''; } catch { /* Cancellation does not prevent ownership release. */ }
  }
}

class ManagedImageHandle implements ImageResourceHandle {
  private releasedSnapshot?: ImageResourceSnapshot;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly manager: ImageResourceManager, readonly entry: Entry) {}

  getSnapshot = (): ImageResourceSnapshot => this.releasedSnapshot ?? this.entry.snapshot;
  subscribe = (listener: () => void): (() => void) => subscribe(this.listeners, listener, !!this.releasedSnapshot);
  retry = (): void => { if (!this.releasedSnapshot) this.manager.retryEntry(this.entry); };
  release = (): void => {
    if (this.releasedSnapshot) return;
    this.finish(false);
    this.manager.releaseOwner(this);
  };

  publish(): void { notify(this.listeners); }

  finish(publish: boolean): void {
    if (this.releasedSnapshot) return;
    this.releasedSnapshot = Object.freeze({ url: this.entry.url, status: 'released', attempt: this.entry.snapshot.attempt });
    if (publish) notify(this.listeners);
    this.listeners.clear();
  }
}

class ManagedImagePreload implements ImagePreloadHandle {
  private snapshot!: ImagePreloadSnapshot;
  private readonly listeners = new Set<() => void>();
  private readonly unsubscribe: Array<() => void> = [];
  private released = false;
  private batchDepth = 0;

  constructor(private readonly resources: Array<{ handle: ImageResourceHandle; required: boolean }>, private readonly onRelease: () => void) {
    for (const resource of resources) this.unsubscribe.push(resource.handle.subscribe(this.refresh));
    this.refresh();
  }

  getSnapshot = (): ImagePreloadSnapshot => this.snapshot;
  subscribe = (listener: () => void): (() => void) => subscribe(this.listeners, listener, this.released);
  release = (): void => this.finish(false);
  dispose = (): void => this.finish(true);
  retry = (): void => {
    if (this.released) return;
    const failed = this.resources.filter(resource => resource.handle.getSnapshot().status === 'error');
    this.batchDepth++;
    try { for (const { handle } of failed) handle.retry(); }
    finally { this.batchDepth--; this.refresh(); }
  };

  private finish(publish: boolean): void {
    if (this.released) return;
    this.released = true;
    for (const unsubscribe of this.unsubscribe) unsubscribe();
    this.unsubscribe.length = 0;
    for (const { handle } of this.resources) handle.release();
    this.snapshot = this.buildSnapshot(true);
    this.onRelease();
    if (publish) notify(this.listeners);
    this.listeners.clear();
  }

  private refresh = (): void => {
    if (this.released || this.batchDepth) return;
    if (this.resources.some(resource => resource.handle.getSnapshot().status === 'released')) {
      this.finish(true);
      return;
    }
    const next = this.buildSnapshot(false);
    if (this.snapshot && next.resources.every((resource, index) => {
      const previous = this.snapshot.resources[index];
      return previous.status === resource.status && previous.attempt === resource.attempt &&
        previous.image === resource.image && previous.error === resource.error;
    })) return;
    this.snapshot = next;
    notify(this.listeners);
  };

  private buildSnapshot(released: boolean): ImagePreloadSnapshot {
    const resources = Object.freeze(this.resources.map(({ handle, required }) => Object.freeze({ ...handle.getSnapshot(), required })));
    const loaded = resources.filter(resource => resource.status === 'ready').length;
    const requiredFailed = resources.filter(resource => resource.required && resource.status === 'error').length;
    const optionalFailed = resources.filter(resource => !resource.required && resource.status === 'error').length;
    const failed = requiredFailed + optionalFailed;
    const settled = loaded + failed;
    const total = resources.length;
    return Object.freeze({ status: released ? 'released' : settled < total ? 'loading' : requiredFailed ? 'error' : 'ready',
      total, settled, loaded, failed, requiredFailed, optionalFailed, progress: total ? settled / total : 1, resources });
  }
}

/**
 * Owns shared image attempts. Identity is the exact supplied URL; callers resolve
 * relative URLs themselves if they need identity across different URL spellings.
 * The last owner evicts the image/error and cancels any pending attempt. There is
 * no permanent cache: retain a preload handle while its scene needs its images.
 */
export class ImageResourceManager {
  private readonly entries = new Map<string, Entry>();
  private readonly preloads = new Set<ManagedImagePreload>();
  private readonly createImage: () => HTMLImageElement;
  private disposed = false;

  constructor(options: ImageResourceManagerOptions = {}) {
    validateObject(options, ['createImage'], 'Image resource options');
    if (options.createImage !== undefined && typeof options.createImage !== 'function') throw new Error('createImage must be a function');
    this.createImage = options.createImage ?? (() => new Image());
  }

  acquireImage(url: string): ImageResourceHandle {
    this.assertActive();
    validateURL(url);
    let entry = this.entries.get(url);
    const fresh = !entry;
    if (!entry) {
      entry = { url, snapshot: Object.freeze({ url, status: 'loading', attempt: 0 }), generation: 0, owners: new Set() };
      this.entries.set(url, entry);
    }
    const owner = new ManagedImageHandle(this, entry);
    entry.owners.add(owner);
    if (fresh) this.start(entry);
    return owner;
  }

  preloadImages(requests: readonly ImagePreloadRequest[]): ImagePreloadHandle {
    this.assertActive();
    if (!Array.isArray(requests)) throw new Error('Image preload requests must be an array');
    const requiredByURL = new Map<string, boolean>();
    // Validate the complete request before creating any image or acquiring ownership.
    for (let index = 0; index < requests.length; index++) {
      const request = requests[index];
      validateObject(request, ['url', 'required'], 'Image preload request');
      validateURL(request.url);
      if (request.required !== undefined && typeof request.required !== 'boolean') throw new Error('Image preload required must be a boolean');
      requiredByURL.set(request.url, (requiredByURL.get(request.url) ?? false) || request.required !== false);
    }
    const resources: Array<{ handle: ImageResourceHandle; required: boolean }> = [];
    try {
      for (const [url, required] of requiredByURL) resources.push({ handle: this.acquireImage(url), required });
      this.assertActive();
      const group = new ManagedImagePreload(resources, () => this.preloads.delete(group));
      this.preloads.add(group);
      return group;
    } catch (error) {
      for (const { handle } of resources) handle.release();
      throw error;
    }
  }

  getCounts(): ImageResourceCounts {
    let ready = 0, pending = 0, failed = 0, owners = 0;
    for (const entry of this.entries.values()) {
      if (entry.snapshot.status === 'ready') ready++;
      if (entry.snapshot.status === 'loading') pending++;
      if (entry.snapshot.status === 'error') failed++;
      owners += entry.owners.size;
    }
    return { ready, pending, failed, total: this.entries.size, owners };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const entries = [...this.entries.values()];
    this.entries.clear();
    for (const group of [...this.preloads]) group.dispose();
    this.preloads.clear();
    for (const entry of entries) {
      this.cancel(entry);
      for (const owner of [...entry.owners]) owner.finish(true);
      entry.owners.clear();
    }
  }

  /** @internal */
  releaseOwner(owner: ManagedImageHandle): void {
    const entry = owner.entry;
    entry.owners.delete(owner);
    if (!entry.owners.size && this.entries.get(entry.url) === entry) {
      this.entries.delete(entry.url);
      this.cancel(entry);
    }
  }

  /** @internal */
  retryEntry(entry: Entry): void {
    if (!this.disposed && this.entries.get(entry.url) === entry && entry.snapshot.status === 'error') this.start(entry);
  }

  private assertActive(): void {
    if (this.disposed) throw new Error('Image resource manager has been disposed');
  }

  private cancel(entry: Entry): void {
    entry.generation++;
    if (entry.image) detach(entry.image, entry.snapshot.status === 'loading');
    entry.image = undefined;
    entry.snapshot = Object.freeze({ url: entry.url, status: 'released', attempt: entry.snapshot.attempt });
  }

  private start(entry: Entry): void {
    const generation = ++entry.generation;
    entry.snapshot = Object.freeze({ url: entry.url, status: 'loading', attempt: entry.snapshot.attempt + 1 });
    for (const owner of [...entry.owners]) owner.publish();
    const active = () => !this.disposed && this.entries.get(entry.url) === entry && entry.generation === generation && entry.snapshot.status === 'loading';
    if (!active()) return;
    const settle = (image?: HTMLImageElement): void => {
      if (!active()) return;
      if (entry.image) detach(entry.image, false);
      entry.image = image;
      entry.snapshot = Object.freeze(image
        ? { url: entry.url, status: 'ready', image, attempt: entry.snapshot.attempt }
        : { url: entry.url, status: 'error', error: `Failed to load image: ${entry.url}`, attempt: entry.snapshot.attempt });
      for (const owner of [...entry.owners]) owner.publish();
    };
    try {
      const image = this.createImage();
      if (!active()) { if (image) detach(image, true); return; }
      entry.image = image;
      image.onload = () => settle(image);
      image.onerror = () => settle();
      image.src = entry.url;
    } catch { settle(); }
  }
}
