import type { ManifestState, Manifest } from './useManifest';

type StateUpdater = (state: ManifestState) => void;

export class ManifestManager {
  private manifests = new Map<string, ManifestState>();
  private subscribers = new Map<string, Set<StateUpdater>>();
  private loadingPromises = new Map<string, Promise<void>>();
  private generation = 0;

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

      const assets: Record<string, string> = Object.create(null);
      let loaded = 0;

      // Update progress with initial state
      const progressState: ManifestState = {
        assets: {},
        loading: true,
        error: null,
        progress: { loaded: 0, total, percentage: 0 }
      };
      publish(progressState);

      // Load all textures in parallel
      const loadPromises = textureEntries.map(async ([key, texturePath]) => {
        try {
          // Preload the image to ensure it's cached
          await this.preloadImage(texturePath);
          if (generation !== this.generation) return;
          assets[key] = texturePath;
          
          loaded++;
          const percentage = Math.round((loaded / total) * 100);
          
          // Update progress
          const updatedState: ManifestState = {
            assets: { ...assets },
            loading: loaded < total,
            error: null,
            progress: { loaded, total, percentage }
          };
          
          publish(updatedState);
          
        } catch (error) {
          if (generation !== this.generation) return;
          console.warn(`Failed to load texture "${key}" from "${texturePath}":`, error);
          // Continue loading other assets even if one fails
          loaded++;
          const percentage = Math.round((loaded / total) * 100);
          
          const updatedState: ManifestState = {
            assets: { ...assets },
            loading: loaded < total,
            error: null, // Don't fail entire manifest for one asset
            progress: { loaded, total, percentage }
          };
          
          publish(updatedState);
        }
      });

      await Promise.all(loadPromises);

      // Final state - loading complete
      const finalState: ManifestState = {
        assets: { ...assets },
        loading: false,
        error: null,
        progress: { loaded, total, percentage: 100 }
      };
      
      publish(finalState);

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

  private async preloadImage(src: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(`Failed to load image: ${src}`));
      img.src = src;
    });
  }

  // Cleanup method for when manager is no longer needed
  cleanup(): void {
    this.generation++;
    this.manifests.clear();
    this.subscribers.clear();
    this.loadingPromises.clear();
  }
}
