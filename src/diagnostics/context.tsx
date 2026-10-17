import React, { createContext, useContext, useEffect, useRef, type DependencyList } from 'react';
import type { DiagnosticHost } from './host';
import type { JsonValue } from './serialization';
import type { DiagnosticObjectInput, DiagnosticObjectRegistration } from './objects';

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

/** Register one semantic object and refresh its explicit metadata after each committed render. */
export function useDiagnosticObject(descriptor: DiagnosticObjectInput): void {
  const host = useContext(DiagnosticContext);
  const ownership = useRef<{ host: DiagnosticHost | null; registration: DiagnosticObjectRegistration | null } | null>(null);
  let requestedId: unknown;
  // Disabled diagnostics do not inspect the supplied object at all. Invalid
  // descriptors are reported by the registry after commit, not during rendering.
  if (host) { try { requestedId = Object.getOwnPropertyDescriptor(descriptor, 'id')?.value; } catch { requestedId = undefined; } }
  const validId = typeof requestedId === 'string' && requestedId.length <= 128 && /^[A-Za-z][A-Za-z0-9._:/-]*$/.test(requestedId);
  // A malformed replacement ID must not release the last committed valid entry.
  const id = validId ? requestedId : ownership.current?.host === host ? ownership.current?.registration?.id : undefined;
  useEffect(() => {
    const slot = { host, registration: null as DiagnosticObjectRegistration | null };
    ownership.current = slot;
    return () => {
      slot.registration?.dispose();
      if (ownership.current === slot) ownership.current = null;
    };
  }, [host, id]);
  useEffect(() => {
    const slot = ownership.current;
    if (!slot?.host) return;
    try {
      if (!slot.registration) {
        const result = slot.host.registerObject(descriptor);
        if (result.ok) slot.registration = result.registration;
      } else if (!validId) {
        slot.host.recordError('objects', 'Object id must be a valid literal semantic ID; getters are unsupported');
      } else {
        // Preserve descriptors so validation rejects getters instead of invoking
        // them and accidentally converting executable metadata into plain data.
        const { id: _id, ...fields } = Object.getOwnPropertyDescriptors(descriptor);
        const details = Object.create(Object.getPrototypeOf(descriptor), fields);
        slot.registration.update(details);
      }
    } catch (error) { slot.host.recordError('objects', error); }
  });
}
