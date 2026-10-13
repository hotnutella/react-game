import React, { createContext, useContext, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { CameraController, type CameraBounds, type CameraContextValue } from './CameraController';

const CameraContext = createContext<CameraController | null>(null);

export interface CameraProviderProps {
  children?: ReactNode;
  initialX?: number;
  initialY?: number;
  bounds?: CameraBounds | null;
  dragEnabled?: boolean;
  /** Renderers pass their own controller so input and the React tree share one camera. */
  controller?: CameraController;
}

export function CameraProvider({ children, initialX = 0, initialY = 0, bounds = null,
  dragEnabled = false, controller }: CameraProviderProps) {
  const [owned] = useState(() => controller ?? new CameraController({ x: initialX, y: initialY, bounds, dragEnabled }));
  return <CameraContext.Provider value={controller ?? owned}>{children}</CameraContext.Provider>;
}

export function useCameraController(): CameraController {
  const controller = useContext(CameraContext);
  if (!controller) throw new Error('useCamera must be used within a ReactGame render root or CameraProvider.');
  return controller;
}

/** Position is the world coordinate at the viewport's top-left; setters clamp to explicit bounds. */
export function useCamera(): CameraContextValue {
  const controller = useCameraController();
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  return useMemo(() => ({ ...state,
    setCamera: controller.setCamera, moveCamera: controller.moveCamera,
    setBounds: controller.setBounds, setDragEnabled: controller.setDragEnabled,
  }), [controller, state]);
}

export type { CameraState, CameraActions, CameraContextValue, CameraBounds, CameraOptions } from './CameraController';
