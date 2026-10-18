import type { ManifestState, Manifest } from './useManifest';
import { ImageResourceManager, type ImagePreloadHandle } from '../resources/ImageResourceManager';

type StateUpdater = (state: ManifestState) => void;

export class ManifestManager {
  private manifests = new Map<string, ManifestState>();
  private subscribers = new Map<string, Set<StateUpdater>>();
  private loadingPromises = new Map<string, Promise<void>>();
  private groups = new Map<string, ImagePreloadHandle>();
  private pendingCompletions = new Set<() => void>();
  private generation = 0;

  constructor(private readonly resources = new ImageResourceManager()) {}

  getState(manifestPath: string): ManifestState | null {
    return this.manifests.get(manifestPath) || null;
  }

  // Resolve a texture key to its asset path from any loaded manifest
  resolveTextureKey(key: string): string | null {
    for (const state of this.manifests.values()) {
      if (!state.loading && !state.error && Object.prototype.hasOwnProperty.call(state.assets, key)) {
        return state.assets[key];
      }
    }
    return null;
  }

  subscribe(manifestPath: string, updater: StateUpdater): () => void {
    if (!this.subscribers.has(manifestPath)) {
      this.subscribers.set(manifestPath, new Set());
    }
    
    this.subscribers.get(manifestPath)!.add(updater);
    
    // Return unsubscribe function
    return () => {
      const subscribers = this.subscribers.get(manifestPath);
      if (subscribers) {
        subscribers.delete(updater);
        if (subscribers.size === 0) {
          this.subscribers.delete(manifestPath);
        }
      }
    };
  }

  private notifySubscribers(manifestPath: string, state: ManifestState): void {
    const subscribers = this.subscribers.get(manifestPath);
    if (subscribers) {
      subscribers.forEach(updater => updater(state));
    }
  }

  async loadManifest(manifestPath: string): Promise<void> {
    // If already loaded or loading, return existing promise
    if (this.loadingPromises.has(manifestPath)) {
      return this.loadingPromises.get(manifestPath);
    }
    if (this.manifests.has(manifestPath)) {
      return;
    }

    const loadingPromise = this.performLoad(manifestPath, this.generation);
    this.loadingPromises.set(manifestPath, loadingPromise);
    
    try {
      await loadingPromise;
    } finally {
      if (this.loadingPromises.get(manifestPath) === loadingPromise) {
        this.loadingPromises.delete(manifestPath);
      }
    }
  }

  private async performLoad(manifestPath: string, generation: number): Promise<void> {
    const publish = (state: ManifestState) => {
      if (generation !== this.generation) return;
      this.manifests.set(manifestPath, state);
      this.notifySubscribers(manifestPath, state);
    };
    // Initialize loading state
    const initialState: ManifestState = {
      assets: {},
      loading: true,
      error: null,
      progress: { loaded: 0, total: 0, percentage: 0 }
    };
    
    publish(initialState);

    try {
      // Load manifest JSON
      // Relative manifest URLs follow the document (including its <base> URL).
      // Relative textures follow the fetched manifest, including redirects.
      if (typeof manifestPath !== 'string' || !manifestPath.trim()) {
        throw new Error('Manifest path must be a nonempty URL string');
      }
      const manifestUrl = new URL(manifestPath,
        typeof document === 'undefined' ? undefined : document.baseURI).href;
      const response = await fetch(manifestUrl);
      if (!response.ok) {
        throw new Error(`Failed to load manifest: ${response.status} ${response.statusText}`);
      }
      
      const manifest: Manifest = await response.json();
      if (generation !== this.generation) return;
      if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)
        || !manifest.textures || typeof manifest.textures !== 'object' || Array.isArray(manifest.textures)) {
        throw new Error('Manifest textures must be an object of nonempty URL strings');
      }
      const assetBaseUrl = response.url || manifestUrl;
      
      // Get list of all textures to load
      const textureEntries = Object.entries(manifest.textures).map(([key, value]) => {
        if (typeof value !== 'string' || !value.trim()) {
          throw new Error(`Manifest texture ${JSON.stringify(key)} must be a nonempty URL string`);
        }
        return [key, new URL(value, assetBaseUrl).href] as const;
      });
      const total = textureEntries.length;
      
      if (total === 0) {
        // No textures to load
        const finalState: ManifestState = {
          assets: {},
          loading: false,
          error: null,
          progress: { loaded: 0, total: 0, percentage: 100 }
        };
        
        publish(finalState);
        return;
      }

      // Manifest strings are required assets. Their retained group shares the root's
      // image attempts with Sprites and releases them when this provider is removed.
      const group = this.resources.preloadImages(textureEntries.map(([, url]) => ({ url })));
      this.groups.set(manifestPath, group);
      await new Promise<void>(resolve => {
        let completed = false;
        const complete = () => {
          if (completed) return;
          completed = true;
          this.pendingCompletions.delete(complete);
          resolve();
        };
        this.pendingCompletions.add(complete);
        const synchronize = () => {
          if (generation !== this.generation) { complete(); return; }
          const snapshot = group.getSnapshot();
          if (snapshot.status === 'released') { complete(); return; }
          const resources = new Map(snapshot.resources.map(resource => [resource.url, resource]));
          const assets: Record<string, string> = Object.create(null);
          let loaded = 0;
          let settled = 0;
          for (const [key, url] of textureEntries) {
            const resource = resources.get(url)!;
            if (resource.status === 'ready') { assets[key] = url; loaded++; }
            if (resource.status === 'ready' || resource.status === 'error') settled++;
          }
          const errors = snapshot.resources.filter(resource => resource.status === 'error');
          publish({ assets: { ...assets }, loading: snapshot.status === 'loading',
            error: errors.length ? new Error(`Failed to load required manifest images: ${errors.map(resource => resource.url).join(', ')}`) : null,
            progress: { loaded, total, percentage: Math.round((settled / total) * 100) } });
          if (snapshot.status !== 'loading') complete();
        };
        // Keep observing after initial settlement: a shared public resource retry
        // also updates this legacy manifest consumer and its readiness policy.
        group.subscribe(synchronize);
        synchronize();
      });

    } catch (error) {
      const errorState: ManifestState = {
        assets: {},
        loading: false,
        error: error instanceof Error ? error : new Error(String(error)),
        progress: { loaded: 0, total: 0, percentage: 0 }
      };
      
      publish(errorState);
    }
  }

  // Cleanup method for when manager is no longer needed
  cleanup(): void {
    this.generation++;
    for (const complete of [...this.pendingCompletions]) complete();
    for (const group of this.groups.values()) group.release();
    this.groups.clear();
    this.manifests.clear();
    this.subscribers.clear();
    this.loadingPromises.clear();
  }
}
