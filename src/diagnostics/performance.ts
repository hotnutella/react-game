export interface DiagnosticPerformanceOptions {
  /** Retained executed frames, 1–600; defaults to 120. */
  sampleCapacity?: number;
}
export interface DiagnosticFrameSample {
  /** Time between executed ticks, including scheduler delay; null for the first tick. */
  frameIntervalMs: number | null;
  /** Synchronous update callbacks, including React work performed inside them. */
  updateMs: number;
  /** Adapter CPU submission time, not GPU completion or browser presentation. */
  renderMs: number;
}
export interface DiagnosticTimingStats {
  count: number;
  min: number | null;
  mean: number | null;
  /** Nearest-rank percentiles over the retained sample window. */
  p50: number | null;
  p95: number | null;
  max: number | null;
}
export interface DiagnosticResourceCounts {
  nativeObjects: number;
  layers: number;
  scenes: number;
  sprites: number;
  uiObjects: number;
  cachedTextures: number;
  pendingTextures: number;
  updateCallbacks: number;
  cameraListeners: number;
  animationFramePending: number;
}
export interface DiagnosticPerformanceSnapshot {
  state: 'collecting' | 'stopped';
  sampleCapacity: number;
  totalFrames: number;
  samples: DiagnosticFrameSample[];
  stats: { frameIntervalMs: DiagnosticTimingStats; updateMs: DiagnosticTimingStats; renderMs: DiagnosticTimingStats };
  counts: DiagnosticResourceCounts & { registeredDiagnosticObjects: number };
}

const zeroCounts = (): DiagnosticResourceCounts => ({
  nativeObjects: 0, layers: 0, scenes: 0, sprites: 0, uiObjects: 0, cachedTextures: 0, pendingTextures: 0, updateCallbacks: 0, cameraListeners: 0, animationFramePending: 0,
});
function stats(values: number[]): DiagnosticTimingStats {
  if (!values.length) return { count: 0, min: null, mean: null, p50: null, p95: null, max: null };
  const sorted = values.slice().sort((a, b) => a - b);
  let mean = 0;
  values.forEach((value, index) => { mean += (value - mean) / (index + 1); });
  return { count: values.length, min: sorted[0], mean,
    p50: sorted[Math.ceil(values.length * 0.5) - 1], p95: sorted[Math.ceil(values.length * 0.95) - 1], max: sorted[sorted.length - 1] };
}
function duration(value: unknown): value is number { return typeof value === 'number' && Number.isFinite(value) && value >= 0; }

/** Bounded observations only. Recording does not inspect resources or schedule work. */
export class DiagnosticPerformanceCollector {
  readonly sampleCapacity: number;
  private readonly frames: DiagnosticFrameSample[] = [];
  private next = 0;
  private totalFrames = 0;
  private elapsedSincePublish = 0;
  private stopped = false;
  private resourceProvider: (() => DiagnosticResourceCounts) | undefined;
  private providerToken = 0;

  constructor(options: DiagnosticPerformanceOptions = {}, private readonly publish: () => void = () => {}) {
    if (!options || typeof options !== 'object' || Array.isArray(options) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(options)) ||
      Object.keys(options).some(key => key !== 'sampleCapacity') || Object.getOwnPropertySymbols(options).length) {
      throw new Error('performance must be a boolean or an object containing sampleCapacity');
    }
    const descriptor = Object.getOwnPropertyDescriptor(options, 'sampleCapacity');
    if (descriptor && !('value' in descriptor)) throw new Error('performance.sampleCapacity must not be a getter');
    const capacity = descriptor?.value === undefined ? 120 : descriptor.value;
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 600) throw new Error('performance.sampleCapacity must be an integer between 1 and 600');
    this.sampleCapacity = capacity;
  }

  recordFrame(sample: DiagnosticFrameSample): void {
    if (this.stopped) return;
    if (!sample || (sample.frameIntervalMs !== null && !duration(sample.frameIntervalMs)) ||
      !duration(sample.updateMs) || !duration(sample.renderMs)) throw new Error('Performance frame durations must be finite nonnegative numbers');
    const frame = { frameIntervalMs: sample.frameIntervalMs, updateMs: sample.updateMs, renderMs: sample.renderMs };
    this.frames[this.next] = frame;
    this.next = (this.next + 1) % this.sampleCapacity;
    this.totalFrames++;
    this.elapsedSincePublish += frame.frameIntervalMs ?? 0;
    if (this.elapsedSincePublish >= 1000) {
      this.elapsedSincePublish = 0;
      this.publish();
    }
  }

  setResourceProvider(provider: () => DiagnosticResourceCounts): () => void {
    if (this.stopped) return () => {};
    if (typeof provider !== 'function') throw new Error('Resource count provider must be a function');
    this.resourceProvider = provider;
    const token = ++this.providerToken;
    return () => { if (this.providerToken === token) this.resourceProvider = undefined; };
  }

  snapshot(): DiagnosticPerformanceSnapshot {
    const samples = (this.frames.length === this.sampleCapacity
      ? [...this.frames.slice(this.next), ...this.frames.slice(0, this.next)] : this.frames).map(frame => ({ ...frame }));
    const counts = zeroCounts();
    if (!this.stopped && this.resourceProvider) {
      const observed = this.resourceProvider();
      for (const key of Object.keys(counts) as Array<keyof DiagnosticResourceCounts>) {
        const value = observed?.[key];
        if (!Number.isSafeInteger(value) || value < 0 || (key === 'animationFramePending' && value > 1)) {
          throw new Error(`Invalid performance resource count: ${key}`);
        }
        counts[key] = value;
      }
    }
    return {
      state: this.stopped ? 'stopped' : 'collecting', sampleCapacity: this.sampleCapacity, totalFrames: this.totalFrames, samples,
      stats: { frameIntervalMs: stats(samples.flatMap(frame => frame.frameIntervalMs === null ? [] : [frame.frameIntervalMs])),
        updateMs: stats(samples.map(frame => frame.updateMs)), renderMs: stats(samples.map(frame => frame.renderMs)) },
      counts: { ...counts, registeredDiagnosticObjects: 0 },
    };
  }

  stop(): void {
    this.stopped = true;
    this.resourceProvider = undefined;
    this.elapsedSincePublish = 0;
  }
}
