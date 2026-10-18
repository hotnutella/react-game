import React, { useEffect, useLayoutEffect, useRef, useCallback, useContext, useMemo, createContext } from 'react';
import { GameReconciler, setCurrentAdapter } from '../../reconciler';
import { CanvasAdapter } from '../../adapters/CanvasAdapter';
import type { RenderAdapter } from '../../adapters';
import { ResourceProvider } from '../../resources/context';
import type { ImageResourceManager } from '../../resources/ImageResourceManager';
import { Layer, DEFAULT_LAYERS, type LayerType, type LayerProps } from './Layer';
import { CameraProvider, useCamera, useCameraController } from '../../camera';

export interface GameProps {
  width: number;
  height: number;
  canvas?: HTMLCanvasElement;
}

export type UpdateCallback = (deltaTime: number) => void;

interface GameLoopContext {
  addUpdateCallback: (callback: UpdateCallback) => () => void;
  deltaTime: number;
}

export const GameLoopContext = createContext<GameLoopContext | null>(null);

export interface GameComponentProps extends Omit<GameProps, 'canvas'> {
  children: React.ReactNode;
  adapter?: RenderAdapter;
  onMount?: (canvas: HTMLCanvasElement) => void;
  debug?: boolean;
  layers?: Partial<Record<LayerType, Partial<LayerProps>>>;
  worldWidth?: number;
  worldHeight?: number;
  cameraX?: number;
  cameraY?: number;
}

function createLayers(children: React.ReactNode, debug = false,
  custom?: GameComponentProps['layers']): React.ReactNode {
  const all = React.Children.toArray(children);
  const existing = all.filter(child => React.isValidElement(child) && child.type === Layer);
  const content = all.filter(child => !(React.isValidElement(child) && child.type === Layer));
  if (!content.length) return children;
  const names: LayerType[] = ['background', 'gameplay', 'foreground', 'ui'];
  if (debug) names.push('debug');
  return [...existing, ...names.map(name => {
    const defaults = DEFAULT_LAYERS[name];
    const options = custom?.[name];
    return <Layer key={name} name={name} zIndex={options?.zIndex ?? defaults.zIndex}
      visible={name === 'debug' ? debug && (options?.visible ?? true) : options?.visible ?? defaults.visible}
      alpha={options?.alpha ?? 1} cameraAffected={options?.cameraAffected ?? defaults.cameraAffected}>
      {name === 'gameplay' ? content : null}
    </Layer>;
  })];
}

function CameraConfiguration({ width, height, worldWidth, worldHeight, cameraX, cameraY }: GameComponentProps) {
  const camera = useCamera();
  const initialized = useRef(false);
  useLayoutEffect(() => {
    if (worldWidth !== undefined || worldHeight !== undefined) {
      camera.setBounds({ minX: 0, minY: 0,
        maxX: Math.max(0, (worldWidth ?? width) - width),
        maxY: Math.max(0, (worldHeight ?? height) - height) });
    }
    if (!initialized.current) {
      initialized.current = true;
      if (cameraX !== undefined || cameraY !== undefined) camera.setCamera(cameraX ?? camera.x, cameraY ?? camera.y);
    }
  }, [width, height, worldWidth, worldHeight, cameraX, cameraY, camera.setBounds, camera.setCamera]);
  return null;
}

/** In render(), this component shares the root camera and loop; no second runtime is started. */
export function Game(props: GameComponentProps) {
  const runtime = useContext(GameLoopContext);
  if (runtime) return <>
    <CameraConfiguration {...props} />
    {createLayers(props.children, props.debug, props.layers)}
  </>;
  return <CameraProvider initialX={props.cameraX} initialY={props.cameraY}>
    <CanvasGame {...props} />
  </CameraProvider>;
}

/** Compatibility path for a Game hosted by React DOM. The canvas tree receives explicit contexts. */
function CanvasGame({ width, height, children, adapter, onMount, debug, layers,
  worldWidth, worldHeight, cameraX, cameraY }: GameComponentProps) {
  const camera = useCameraController();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<any>(null);
  const resourceRef = useRef<ImageResourceManager | null>(null);
  const callbacks = useRef(new Set<UpdateCallback>());
  const deltaTime = useRef(0);
  const mountCallback = useRef(onMount);
  mountCallback.current = onMount;
  const addUpdateCallback = useCallback((callback: UpdateCallback) => {
    callbacks.current.add(callback);
    return () => { callbacks.current.delete(callback); };
  }, []);
  const context = useMemo(() => ({ addUpdateCallback, get deltaTime() { return deltaTime.current; } }), [addUpdateCallback]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const renderer = adapter ?? new CanvasAdapter();
    renderer.initialize(canvas, width, height);
    setCurrentAdapter(renderer);
    resourceRef.current = renderer.resources ?? null;
    const syncCamera = () => renderer.setCamera?.(camera.getSnapshot());
    renderer.setCameraController?.(camera);
    const stopCamera = renderer.setCameraController ? () => {} : camera.subscribe(syncCamera);
    if (!renderer.setCameraController) syncCamera();
    const container = GameReconciler.createContainer({
      type: 'game' as const, props: { width, height }, children: [], adapter: renderer,
    }, 0, null, false, null, '', console.error, null);
    containerRef.current = container;
    let frame: number | null = null;
    let previous: number | null = null;
    let mounted = true;
    const tick = (time: number) => {
      frame = null;
      if (!mounted) return;
      deltaTime.current = previous === null ? 0 : (time - previous) / 1000;
      previous = time;
      callbacks.current.forEach(callback => callback(deltaTime.current));
      if (!mounted) return;
      (renderer as RenderAdapter & { render?: () => void }).render?.();
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    mountCallback.current?.(canvas);
    return () => {
      mounted = false;
      if (frame !== null) cancelAnimationFrame(frame);
      GameReconciler.updateContainer(null, container, null, null);
      GameReconciler.flushPassiveEffects();
      containerRef.current = null;
      resourceRef.current = null;
      callbacks.current.clear();
      stopCamera();
      renderer.destroy();
      setCurrentAdapter(null);
    };
  }, [adapter, camera]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    if (canvasRef.current) {
      if (canvasRef.current.width !== width) canvasRef.current.width = width;
      if (canvasRef.current.height !== height) canvasRef.current.height = height;
    }
    GameReconciler.updateContainer(
      <CameraProvider controller={camera}>
        <ResourceProvider manager={resourceRef.current}>
          <GameLoopContext.Provider value={context}>
            <CameraConfiguration width={width} height={height} worldWidth={worldWidth} worldHeight={worldHeight}
              cameraX={cameraX} cameraY={cameraY}>{null}</CameraConfiguration>
            {React.createElement('game', { width, height }, createLayers(children, debug, layers))}
          </GameLoopContext.Provider>
        </ResourceProvider>
      </CameraProvider>, container, null, null);
  }, [adapter, camera, children, width, height, worldWidth, worldHeight, cameraX, cameraY, debug, layers, context]);

  return <canvas ref={canvasRef} width={width} height={height} style={{ display: 'block' }} />;
}
