import React from 'react';
import { GameReconciler, setCurrentAdapter } from './reconciler';
import { CanvasAdapter } from './adapters/CanvasAdapter';
import { ResourceProvider } from './resources/context';
import type { ImageResourceManager } from './resources/ImageResourceManager';
import type { UpdateCallback } from './components/Core/Game';
import { Game, GameLoopContext } from './components';
import { Layer, DEFAULT_LAYERS, type LayerType, type LayerProps } from './components/Core/Layer';
import { CameraController, CameraProvider, type CameraOptions } from './camera';
import { createDiagnosticHost, DiagnosticProvider, type DiagnosticOptions, type DiagnosticApi, type DiagnosticHost } from './diagnostics';

export { Game, Layer, Scene, Sprite, Animation, Interactive, GameLoopContext, Easing, DEFAULT_LAYERS } from './components';
export type { GameProps, GameComponentProps, LayerProps, LayerType, SceneProps, SpriteProps, AnimationProps, AnimatableProps, EasingFunction, AnimationControls, UpdateCallback, InteractiveProps, InteractiveEventHandlers } from './components';
export { useGameLoop, useDeltaTime, useUpdate, useKeyboard, useMouse, MouseButtons, useCamera, useCameraSync } from './hooks';
export type { KeyboardState, MouseState, MousePosition, MouseMovement, DragEvent, CameraState, CameraActions, CameraContextValue, CameraBounds, CameraOptions } from './hooks';
export { useManifest, withManifestProvider } from './manifest';
export { Text, Panel, Button, Stack } from './components';
export type { UIPositionProps, TextProps, PanelProps, ButtonProps, StackProps } from './components';
export type { Manifest, ManifestState } from './manifest';
export { useDiagnosticSnapshot, useDiagnosticObject, createDiagnosticHost, DIAGNOSTIC_PROTOCOL_VERSION } from './diagnostics';
export type { DiagnosticOptions, DiagnosticSnapshot, DiagnosticApi, DiagnosticHost,
  DiagnosticBuildState, DiagnosticError, DiagnosticRuntimeStatus, DiagnosticsTarget, JsonValue } from './diagnostics';
export type { DiagnosticObjectInput, DiagnosticObjectDetails, DiagnosticObjectSnapshot,
  DiagnosticObjectRegistration, DiagnosticObjectResult, DiagnosticObjectReference,
  DiagnosticObjectSelection, DiagnosticObjectRegistrationResult, DiagnosticObjectFailureReason,
  DiagnosticObjectSource } from './diagnostics';
export type { DiagnosticPerformanceOptions, DiagnosticFrameSample, DiagnosticTimingStats,
  DiagnosticResourceCounts, DiagnosticPerformanceSnapshot } from './diagnostics';

export { ImageResourceManager } from './resources/ImageResourceManager';
export type { ImageResourceHandle, ImageResourceSnapshot, ImageResourceStatus, ImageResourceManagerOptions,
  ImageResourceCounts, ImagePreloadRequest, ImagePreloadHandle, ImagePreloadSnapshot, ImagePreloadResourceSnapshot } from './resources/ImageResourceManager';
export { useImageResources, useImagePreload } from './resources/context';
export type { ImagePreloadState } from './resources/context';

// Adapters
export { CanvasAdapter } from './adapters/CanvasAdapter';
export type { CanvasDiagnosticCounts } from './adapters/CanvasAdapter';
export type { RenderAdapter } from './adapters';

// Reconciler (for advanced usage)
export { GameReconciler, setCurrentAdapter, getCurrentCanvas, getComponentAtPosition } from './reconciler';
export type { GameObject } from './reconciler';

// Shared types
export type { Vector2, GameLoopCallback } from './shared/types';


export interface RenderOptions {
  debug?: boolean;
  /** Initial root-owned camera. Dragging is opt-in and bounds are explicit world coordinates. */
  camera?: CameraOptions;
  /** Set false when the root component returns its own sibling world and UI Layers. */
  autoLayers?: boolean;
  /** Explicit, read-only diagnostics. Omitted by default; disposed with this root. */
  diagnostics?: DiagnosticOptions;
}

export interface RenderRoot {
  /** Root-owned images shared by Sprite and preload consumers; disposed on unmount. */
  readonly resources: ImageResourceManager;
  readonly diagnostics?: DiagnosticApi;
  /** Update the mounted React tree without restarting the game loop. */
  update(element: React.ReactElement): void;
  /** Stop rendering and release the React tree, effects, input and adapter. */
  unmount(): void;
}

// Input hooks currently use one active adapter. Reject a second root explicitly
// instead of silently redirecting the first game's input and frame loop.
let activeRoot: RenderRoot | null = null;

// Function to auto-create layers if not present
function createLayersWithChildren(children: React.ReactNode, debug: boolean = false): React.ReactNode {
  if (React.isValidElement(children) && children.type === Game) return children;
  // Check if children already contain Layer components
  const childrenArray = React.Children.toArray(children);
  const layerChildren = childrenArray.filter(
    (child) => React.isValidElement(child) && child.type === Layer
  );
  const nonLayerChildren = childrenArray.filter(
    (child) => !(React.isValidElement(child) && child.type === Layer)
  );

  // If all children are already in layers, return as-is
  if (layerChildren.length === childrenArray.length) {
    return children;
  }

  // If we have non-layer children, we need to create auto-layers
  if (nonLayerChildren.length > 0) {

    // Auto-create layers and put non-layer children in gameplay layer
    const layers: LayerType[] = [
      "background",
      "gameplay", 
      "foreground",
      "ui",
    ];
    if (debug) {
      layers.push("debug");
    }

    const autoLayers = layers.map((layerType) => {
      const defaultConfig = DEFAULT_LAYERS[layerType];
      
      const layerProps: LayerProps = {
        name: layerType,
        zIndex: defaultConfig.zIndex,
        visible: layerType === "debug" ? debug : defaultConfig.visible,
        alpha: 1.0,
      };

      // Put non-layer children in gameplay layer
      const layerChildren = layerType === "gameplay" ? nonLayerChildren : null;

      return React.createElement(
        Layer,
        { key: layerType, ...layerProps },
        layerChildren
      );
    });

    // Combine auto-layers with existing layer children
    return [...layerChildren, ...autoLayers];
  }

  // If no non-layer children, return existing layer children
  return layerChildren;
}

// Pure ReactGame render function - replaces ReactDOM.render.
export function render(
  element: React.ReactElement,
  canvas: HTMLCanvasElement,
  options?: RenderOptions
): RenderRoot {
  if (activeRoot) {
    throw new Error('ReactGame already has an active render root. Call root.unmount() before rendering another game.');
  }

  // Validate camera options before attaching canvas listeners or reserving this root.
  const camera = new CameraController(options?.camera);
  const adapter = new CanvasAdapter();
  adapter.initialize(canvas, canvas.width, canvas.height);
  adapter.setCameraController(camera);
  setCurrentAdapter(adapter);
  let diagnostics: DiagnosticHost | null;
  try { diagnostics = options?.diagnostics ? createDiagnosticHost(options.diagnostics) : null; }
  catch (error) {
    try { adapter.destroy(); } finally { setCurrentAdapter(null); }
    throw error;
  }

  const callbacks = new Set<UpdateCallback>();
  const performanceRecorder = diagnostics?.performance;
  let lastMeasuredFrameTime: number | null = null;
  let deltaTime = 0;
  let animationFrame: number | null = null;
  let mounted = true;
  let lastTime: number | null = null;
  let lastFrameTime = 0;
  const frameInterval = 1000 / 30;
  performanceRecorder?.setResourceProvider(() => ({
    ...adapter.getDiagnosticCounts(),
    updateCallbacks: callbacks.size,
    cameraListeners: camera.getSubscriberCount(),
    animationFramePending: animationFrame === null ? 0 : 1,
  }));
  const measureTime = (): number | null => {
    try {
      const value = globalThis.performance.now();
      if (!Number.isFinite(value)) throw new Error('Performance clock returned a nonfinite time');
      return value;
    } catch (error) { diagnostics?.recordError('performance', error); return null; }
  };

  const context = {
    addUpdateCallback(callback: UpdateCallback) {
      if (mounted) callbacks.add(callback);
      return () => { callbacks.delete(callback); };
    },
    get deltaTime() { return deltaTime; },
  };
  const rootGameInstance = {
    type: 'game' as const,
    props: { width: canvas.width, height: canvas.height },
    children: [],
    adapter,
  };
  const container = GameReconciler.createContainer(
    rootGameInstance, 0, null, false, null, '', error => {
      diagnostics?.recordError('react', error);
      console.error(error);
    }, null
  );

  const root: RenderRoot = {
    resources: adapter.resources,
    ...(diagnostics ? { diagnostics: diagnostics.api } : {}),
    update(nextElement) {
      if (!mounted) throw new Error('Cannot update an unmounted ReactGame root.');
      try {
        const children = options?.autoLayers === false ? nextElement
          : createLayersWithChildren(nextElement, options?.debug ?? false);
        const game = React.createElement('game', {
          width: canvas.width, height: canvas.height,
        }, children);
        GameReconciler.updateContainer(
          React.createElement(DiagnosticProvider, { host: diagnostics },
            React.createElement(CameraProvider, { controller: camera },
              React.createElement(ResourceProvider, { manager: adapter.resources },
                React.createElement(GameLoopContext.Provider, { value: context }, game)))),
          container, null, null
        );
      } catch (error) {
        diagnostics?.recordError('react', error);
        diagnostics?.setRuntimeStatus('failed');
        root.unmount();
        throw error;
      }
    },
    unmount() {
      if (!mounted) return;
      mounted = false;
      if (animationFrame !== null) {
        cancelAnimationFrame(animationFrame);
        animationFrame = null;
      }
      try {
        GameReconciler.updateContainer(null, container, null, null);
        // Effects own native input listeners and other application resources.
        // Finish their cleanup before another root can claim the adapter.
        GameReconciler.flushPassiveEffects();
      } finally {
        callbacks.clear();
        try { adapter.destroy(); }
        finally {
          setCurrentAdapter(null);
          activeRoot = null;
          try { diagnostics?.setRuntimeStatus('stopped'); }
          finally { diagnostics?.dispose(); }
        }
      }
    },
  };

  function gameLoop(currentTime: number) {
    animationFrame = null;
    if (!mounted) return;
    if (currentTime - lastFrameTime >= frameInterval) {
      deltaTime = lastTime === null ? 0 : (currentTime - lastTime) / 1000;
      lastTime = currentTime;
      lastFrameTime = currentTime;
      const updateStartedAt = performanceRecorder ? measureTime() : null;
      const measuredInterval = updateStartedAt === null || lastMeasuredFrameTime === null ? null : updateStartedAt - lastMeasuredFrameTime;
      if (performanceRecorder) lastMeasuredFrameTime = updateStartedAt;
      callbacks.forEach(callback => {
        try { callback(deltaTime); }
        catch (error) {
          diagnostics?.recordError('update', error);
          console.error('Error in game loop callback:', error);
        }
      });
      if (!mounted) return;
      const renderStartedAt = performanceRecorder ? measureTime() : null;
      try { adapter.render(); }
      catch (error) {
        diagnostics?.recordError('render', error);
        diagnostics?.setRuntimeStatus('failed');
        console.error('Error in render:', error);
        root.unmount();
        return;
      }
      if (performanceRecorder && updateStartedAt !== null && renderStartedAt !== null) {
        const renderEndedAt = measureTime();
        if (renderEndedAt !== null) {
          try {
            performanceRecorder.recordFrame({ frameIntervalMs: measuredInterval,
              updateMs: renderStartedAt - updateStartedAt, renderMs: renderEndedAt - renderStartedAt });
          } catch (error) { diagnostics?.recordError('performance', error); }
        }
      }
    }
    if (mounted) animationFrame = requestAnimationFrame(gameLoop);
  }

  activeRoot = root;
  try {
    root.update(element);
    diagnostics?.setRuntimeStatus('running');
    animationFrame = requestAnimationFrame(gameLoop);
  } catch (error) {
    root.unmount();
    throw error;
  }
  return root;
}
