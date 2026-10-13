import { useCamera } from '../camera';

/** @deprecated Camera synchronization is automatic in render(). Kept for existing components. */
export function useCameraSync(): void {
  useCamera();
}
