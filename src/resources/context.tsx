import React, { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ImageResourceManager, type ImagePreloadHandle, type ImagePreloadRequest, type ImagePreloadSnapshot } from './ImageResourceManager';

const ResourceContext = createContext<ImageResourceManager | null>(null);

export function ResourceProvider({ manager, children }: {
  manager: ImageResourceManager | null; children?: React.ReactNode;
}) {
  return <ResourceContext.Provider value={manager}>{children}</ResourceContext.Provider>;
}

export function useOptionalImageResources(): ImageResourceManager | null {
  return useContext(ResourceContext);
}

/** The active render root's image manager. Acquire resources in effects and release their handles. */
export function useImageResources(): ImageResourceManager {
  const manager = useContext(ResourceContext);
  if (!manager) throw new Error('Image resource hooks require a ReactGame resource provider.');
  return manager;
}

export interface ImagePreloadState extends ImagePreloadSnapshot {
  /** Retry only failed images, sharing the attempt with every current owner. */
  retry(): void;
}

/** Owns a preload group for this component's lifetime. Equivalent request arrays do not reload images. */
export function useImagePreload(requests: readonly ImagePreloadRequest[]): ImagePreloadState {
  const manager = useImageResources();
  // Validate before committing any acquisition and keep equivalent inline arrays stable.
  const unique = new Map<string, boolean>();
  for (const request of requests) {
    if (!request || typeof request.url !== 'string' || !request.url || request.url.trim() !== request.url ||
      (request.required !== undefined && typeof request.required !== 'boolean')) {
      throw new TypeError('Image preload requests require a nonempty URL and an optional boolean required policy.');
    }
    unique.set(request.url, (unique.get(request.url) ?? false) || request.required !== false);
  }
  const key = JSON.stringify([...unique]);
  const normalized = useMemo<readonly ImagePreloadRequest[]>(() =>
    (JSON.parse(key) as [string, boolean][]).map(([url, required]) => ({ url, required })), [key]);
  const initial = useMemo<ImagePreloadSnapshot>(() => ({
    status: normalized.length ? 'loading' : 'ready', total: normalized.length,
    settled: 0, loaded: 0, failed: 0, requiredFailed: 0, optionalFailed: 0,
    progress: normalized.length ? 0 : 1,
    resources: normalized.map(({ url, required }) => ({ url, required: required !== false,
      status: 'loading' as const, attempt: 0 })),
  }), [normalized]);
  const active = useRef<{ key: string; manager: ImageResourceManager; group: ImagePreloadHandle }>();
  const [observed, setObserved] = useState<{
    key: string; manager: ImageResourceManager; snapshot: ImagePreloadSnapshot;
  }>();
  useLayoutEffect(() => {
    const group = manager.preloadImages(normalized);
    const binding = { key, manager, group };
    active.current = binding;
    const synchronize = () => {
      if (active.current === binding) setObserved({ key, manager, snapshot: group.getSnapshot() });
    };
    const unsubscribe = group.subscribe(synchronize);
    synchronize();
    return () => {
      if (active.current === binding) active.current = undefined;
      unsubscribe();
      group.release();
    };
  }, [manager, key, normalized]);
  const retry = useCallback(() => {
    const binding = active.current;
    if (binding?.key === key && binding.manager === manager) binding.group.retry();
  }, [key, manager]);
  const snapshot = observed?.key === key && observed.manager === manager ? observed.snapshot : initial;
  return { ...snapshot, retry };
}
