import React, { createContext, useContext, useEffect, useRef, type DependencyList } from 'react';
import type { DiagnosticHost } from './host';
import type { JsonValue } from './serialization';

export const DiagnosticContext = createContext<DiagnosticHost | null>(null);

export function DiagnosticProvider({ host, children }: { host: DiagnosticHost | null; children?: React.ReactNode }) {
  return <DiagnosticContext.Provider value={host}>{children}</DiagnosticContext.Provider>;
}

/** Supply explicit game state; only the dependency list controls DOM publication. */
export function useDiagnosticSnapshot(provider: () => JsonValue, dependencies?: DependencyList): void {
  const host = useContext(DiagnosticContext);
  const current = useRef(provider);
  current.current = provider;
  useEffect(() => host?.setSnapshotProvider(() => current.current()), [host]);
  useEffect(() => host?.publish(), dependencies === undefined ? undefined : [host, ...dependencies]);
}
