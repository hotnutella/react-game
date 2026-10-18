import { useContext, useEffect, useState } from 'react';
import { ManifestContext } from './ManifestContext';

// Generic manifest state where assets can be strongly typed
export interface ManifestState<TAssets = Record<string, string>> {
  assets: TAssets;
  loading: boolean;
  error: Error | null;
  progress: {
    /** Successfully loaded texture keys; failed required images are excluded. */
    loaded: number;
    total: number;
    /** Percentage of settled keys, including failures; inspect error for readiness. */
    percentage: number;
  };
}

export interface Manifest {
  /** Asset URLs relative to the fetched manifest URL; / paths stay origin-relative. */
  textures: Record<string, string>;
  metadata?: {
    version?: string;
    name?: string;
    description?: string;
  };
}

// Relative manifest paths resolve against document.baseURI.
export function useManifest<TAssets = Record<string, string>>(
  manifestPath: string
): ManifestState<TAssets> {
  const manager = useContext(ManifestContext);
  
  if (!manager) {
    throw new Error('useManifest must be used within a Scene or withManifestProvider');
  }

  const readState = (): ManifestState<TAssets> => {
    const managerState = manager.getState(manifestPath);
    return managerState ? {
      ...managerState,
      assets: managerState.assets as TAssets
    } : {
      assets: {} as TAssets,
      loading: true,
      error: null,
      progress: { loaded: 0, total: 0, percentage: 0 }
    };
  };
  const [snapshot, setSnapshot] = useState(() => ({ manager, manifestPath, state: readState() }));

  useEffect(() => {
    const unsubscribe = manager.subscribe(manifestPath, (managerState) => {
      setSnapshot({ manager, manifestPath, state: {
        ...managerState, assets: managerState.assets as TAssets
      } });
    });
    // A cached manifest does not emit another loading event on subscription.
    setSnapshot({ manager, manifestPath, state: readState() });
    
    // Start loading the manifest if not already loaded
    manager.loadManifest(manifestPath);
    
    return unsubscribe;
  }, [manifestPath, manager]);

  // Never expose the previous path's assets during the render before effects run.
  return snapshot.manager === manager && snapshot.manifestPath === manifestPath
    ? snapshot.state : readState();
}
