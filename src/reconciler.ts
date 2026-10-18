import Reconciler from 'react-reconciler';
import type { RenderAdapter } from './adapters';
import type { SpriteProps } from './components/Core/Sprite';
import type { SceneProps } from './components/Core/Scene';
import type { GameProps } from './components/Core/Game';
import type { LayerProps } from './components/Core/Layer';

// Game objects that will be managed by the reconciler
export interface GameObject {
  type: string;
  props: Record<string, any>;
  children: GameObject[];
  parent?: GameObject;
}

// Instance types for different game objects
interface GameInstance {
  type: 'game';
  props: GameProps;
  children: (LayerInstance)[];
  canvas?: HTMLCanvasElement;
  adapter: RenderAdapter;
}

interface LayerInstance {
  type: 'layer';
  props: LayerProps;
  children: (SceneInstance | SpriteInstance)[];
  parent?: GameInstance;
  nativeObject?: any; // Engine-specific layer object
}

interface SceneInstance {
  type: 'scene';
  props: SceneProps;
  children: (SpriteInstance)[];
  parent?: LayerInstance;
  nativeObject?: any; // Engine-specific scene object
}

interface SpriteInstance {
  type: 'sprite' | 'text' | 'panel' | 'button';
  props: SpriteProps | Record<string, any>;
  children: never[];
  parent?: LayerInstance | SceneInstance;
  nativeObject?: any; // Engine-specific sprite object
}

type Instance = GameInstance | LayerInstance | SceneInstance | SpriteInstance;
type TextInstance = never; // We don't support text nodes
type SuspenseInstance = Instance;
type HydratableInstance = Instance;
type PublicInstance = Instance;
type HostContext = {};
type UpdatePayload = boolean;
type ChildSet = never;
type TimeoutHandle = number;
type NoTimeout = -1;

// Global adapter reference - will be set by the Game component
let currentAdapter: RenderAdapter | null = null;

// Component ID counter for unique identification
let componentIdCounter = 0;

export function setCurrentAdapter(adapter: RenderAdapter | null) {
  currentAdapter = adapter;
}

export function getCurrentCanvas(): HTMLCanvasElement | null {
  if (currentAdapter && 'getCanvas' in currentAdapter) {
    return (currentAdapter as any).getCanvas();
  }
  return null;
}

export function getComponentAtPosition(x: number, y: number): any | null {
  if (currentAdapter && 'hitTest' in currentAdapter) {
    return (currentAdapter as any).hitTest(x, y);
  }
  return null;
}

function isDisplayInstance(instance: Instance): instance is SpriteInstance {
  return instance.type === 'sprite' || instance.type === 'text' ||
    instance.type === 'panel' || instance.type === 'button';
}

function destroyInstance(instance: Instance): void {
  for (const child of instance.children) destroyInstance(child);
  instance.children.length = 0;
  if (instance.type === 'game' || !instance.nativeObject || !currentAdapter) return;
  if (instance.type === 'layer') currentAdapter.destroyLayer(instance.nativeObject);
  else if (instance.type === 'scene') currentAdapter.destroyScene(instance.nativeObject);
  else if (instance.type === 'sprite') currentAdapter.destroySprite(instance.nativeObject);
  else currentAdapter.destroyUI?.(instance.nativeObject);
  instance.nativeObject = undefined;
}

// Create reconciler configuration
const hostConfig: Reconciler.HostConfig<
  string, // Type
  Record<string, any>, // Props
  Instance, // Container
  Instance, // Instance
  TextInstance, // TextInstance
  SuspenseInstance, // SuspenseInstance
  HydratableInstance, // HydratableInstance
  PublicInstance, // PublicInstance
  HostContext, // HostContext
  UpdatePayload, // UpdatePayload
  ChildSet, // ChildSet
  TimeoutHandle, // TimeoutHandle
  NoTimeout // NoTimeout
> = {
  supportsMutation: true,
  supportsPersistence: false,
  supportsHydration: false,

  getRootHostContext(): HostContext {
    return {};
  },

  getChildHostContext(parentHostContext: HostContext, type: string, rootContainer: Instance): HostContext {
    return {};
  },

  prepareForCommit(): Record<string, any> | null {
    return null;
  },

  resetAfterCommit(): void {
    // Disable automatic rendering after commit to prevent potential infinite loops
    // resetAfterCommit called - skipping automatic render
    // if (currentAdapter) {
    //   (currentAdapter as any).render?.();
    // }
  },

  createInstance(
    type: string,
    props: Record<string, any>,
    rootContainer: Instance,
    hostContext: HostContext,
    internalHandle: Reconciler.OpaqueHandle
  ): Instance {
    
    if (!currentAdapter) {
      console.error('No render adapter available');
      throw new Error('No render adapter available');
    }

    switch (type) {
      case 'sprite': {
        
        // Create unique component info
        const componentInfo = {
          type: 'sprite',
          id: `sprite-${++componentIdCounter}`,
          props: { ...props }
        };
        
        const sprite: SpriteInstance = {
          type: 'sprite',
          props: props as SpriteProps,
          children: [],
          nativeObject: currentAdapter.createSprite(props as SpriteProps, componentInfo, !!currentAdapter.activateSprite),
        };
        return sprite;
      }
      case 'text':
      case 'panel':
      case 'button': {
        if (!currentAdapter.createUI) throw new Error('This render adapter does not support Canvas UI.');
        const componentInfo = { type, id: `${type}-${++componentIdCounter}`, props: { ...props } };
        return {
          type, props, children: [],
          nativeObject: currentAdapter.createUI(type, props, componentInfo),
        };
      }
      case 'layer': {
        const layer: LayerInstance = {
          type: 'layer',
          props: props as LayerProps,
          children: [],
          nativeObject: (currentAdapter as any).createLayer ? (currentAdapter as any).createLayer(props as LayerProps) : null,
        };
        return layer;
      }
      case 'scene': {
        const scene: SceneInstance = {
          type: 'scene',
          props: props as SceneProps,
          children: [],
          nativeObject: currentAdapter.createScene(props as SceneProps),
        };
        return scene;
      }
      case 'game': {
        const game: GameInstance = {
          type: 'game',
          props: props as GameProps,
          children: [],
          adapter: currentAdapter,
        };
        return game;
      }
      default:
        console.error(`Unknown component type: ${type}`);
        throw new Error(`Unknown component type: ${type}`);
    }
  },

  createTextInstance(): TextInstance {
    throw new Error('Text nodes are not supported in ReactGame');
  },

  appendInitialChild(parent: Instance, child: Instance): void {
    if (parent.type === 'game' && child.type === 'layer') {
      parent.children.push(child);
      child.parent = parent;
    } else if (parent.type === 'layer' && (child.type === 'scene' || isDisplayInstance(child))) {
      parent.children.push(child);
      child.parent = parent;
      
      // Add to render adapter if both have native objects
      if (currentAdapter && parent.nativeObject && child.nativeObject) {
        currentAdapter.addChild(parent.nativeObject, child.nativeObject);
      }
    } else if (parent.type === 'scene' && isDisplayInstance(child)) {
      parent.children.push(child);
      child.parent = parent;
      
      // Add to render adapter
      if (currentAdapter && parent.nativeObject && child.nativeObject) {
        currentAdapter.addChild(parent.nativeObject, child.nativeObject);
      }
    } else {
      console.warn(`Invalid parent-child relationship: ${parent.type} -> ${child.type}`);
    }
  },

  appendChild(parent: Instance, child: Instance): void {
    const children = parent.children as Instance[];
    const index = children.indexOf(child);
    if (index !== -1) {
      children.splice(index, 1);
      if (parent.type !== 'game' && child.type !== 'game' && parent.nativeObject && child.nativeObject) {
        currentAdapter?.removeChild(parent.nativeObject, child.nativeObject);
      }
    }
    hostConfig.appendInitialChild(parent, child);
  },

  insertBefore(parent: Instance, child: Instance, beforeChild: Instance): void {
    const children = parent.children as Instance[];
    const oldIndex = children.indexOf(child);
    if (oldIndex !== -1) children.splice(oldIndex, 1);
    const index = children.indexOf(beforeChild);
    if (index === -1) throw new Error('Cannot insert before an unattached child.');
    children.splice(index, 0, child);
    (child as any).parent = parent;
    if (parent.type !== 'game' && child.type !== 'game' && beforeChild.type !== 'game' &&
        parent.nativeObject && child.nativeObject && beforeChild.nativeObject) {
      if (currentAdapter?.insertChildBefore) {
        currentAdapter.insertChildBefore(parent.nativeObject, child.nativeObject, beforeChild.nativeObject);
      } else {
        currentAdapter?.addChild(parent.nativeObject, child.nativeObject);
      }
    }
  },

  removeChild(parent: Instance, child: Instance): void {
    if (parent.type === 'game' && child.type === 'layer') {
      const index = parent.children.indexOf(child as LayerInstance);
      if (index !== -1) {
        parent.children.splice(index, 1);
        (child as LayerInstance).parent = undefined;
      }
    } else if (parent.type === 'layer' && (child.type === 'scene' || isDisplayInstance(child))) {
      const index = parent.children.indexOf(child as SceneInstance | SpriteInstance);
      if (index !== -1) {
        parent.children.splice(index, 1);
        child.parent = undefined;
        
        // Remove from render adapter if both have native objects
        if (currentAdapter && parent.nativeObject && child.nativeObject) {
          currentAdapter.removeChild(parent.nativeObject, child.nativeObject);
        }
      }
    } else if (parent.type === 'scene' && isDisplayInstance(child)) {
      const index = parent.children.indexOf(child as SpriteInstance);
      if (index !== -1) {
        parent.children.splice(index, 1);
        (child as SpriteInstance).parent = undefined;
        
        // Remove from render adapter
        if (currentAdapter && parent.nativeObject && child.nativeObject) {
          currentAdapter.removeChild(parent.nativeObject, child.nativeObject);
        }
      }
    }
    destroyInstance(child);
  },

  commitUpdate(
    instance: Instance,
    updatePayload: UpdatePayload,
    type: string,
    prevProps: Record<string, any>,
    nextProps: Record<string, any>,
    internalHandle: Reconciler.OpaqueHandle
  ): void {
    if (!currentAdapter) return;

    instance.props = nextProps;

    if (instance.type === 'sprite' && instance.nativeObject) {
      // Update the componentInfo in the sprite's nativeObject
      if (instance.nativeObject.componentInfo) {
        instance.nativeObject.componentInfo.props = { ...nextProps };
      }
      currentAdapter.updateSprite(instance.nativeObject, nextProps as SpriteProps);
    } else if (isDisplayInstance(instance) && instance.nativeObject) {
      if (instance.nativeObject.componentInfo) instance.nativeObject.componentInfo.props = { ...nextProps };
      currentAdapter.updateUI?.(instance.nativeObject, nextProps);
    } else if (instance.type === 'scene' && instance.nativeObject) {
      currentAdapter.updateScene(instance.nativeObject, nextProps as SceneProps);
    } else if (instance.type === 'layer' && instance.nativeObject && (currentAdapter as any).updateLayer) {
      (currentAdapter as any).updateLayer(instance.nativeObject, nextProps as LayerProps);
    }
  },

  prepareUpdate(
    instance: Instance,
    type: string,
    oldProps: Record<string, any>,
    newProps: Record<string, any>,
    rootContainer: Instance,
    hostContext: HostContext
  ): UpdatePayload | null {
    // Always return true to trigger commitUpdate
    return true;
  },

  finalizeInitialChildren(instance: Instance): boolean {
    return instance.type === 'sprite' && !!currentAdapter?.activateSprite;
  },

  commitMount(instance: Instance): void {
    if (instance.type === 'sprite' && instance.nativeObject) currentAdapter?.activateSprite?.(instance.nativeObject);
  },

  getPublicInstance(instance: Instance): PublicInstance {
    return instance;
  },

  shouldSetTextContent(): boolean {
    return false;
  },

  clearContainer(): void {
    // Nothing to do
  },

  scheduleTimeout: setTimeout,
  cancelTimeout: clearTimeout,
  noTimeout: -1 as NoTimeout,

  isPrimaryRenderer: false,
  warnsIfNotActing: true,
  supportsMicrotasks: false,
  scheduleMicrotask: queueMicrotask,

  // Additional required properties for react-reconciler 0.29
  preparePortalMount(): void {
    // Nothing to do
  },

  getCurrentEventPriority(): number {
    return 16; // Normal priority
  },

  getInstanceFromNode(): any {
    return null;
  },

  beforeActiveInstanceBlur(): void {
    // Nothing to do
  },

  afterActiveInstanceBlur(): void {
    // Nothing to do
  },

  detachDeletedInstance(instance: Instance): void {
    destroyInstance(instance);
  },

  prepareScopeUpdate(): void {
    // Nothing to do
  },

  getInstanceFromScope(): any {
    return null;
  },

  // Container methods for proper React reconciler integration
  appendChildToContainer(container: Instance, child: Instance): void {
    // For our game renderer, the container should be the root game instance
    if (child.type === 'game') {
      // The child IS the game instance, no need to append
      return;
    }
    
    // Find the game instance in the container hierarchy
    let gameInstance: GameInstance | null = null;
    if (container && container.type === 'game') {
      gameInstance = container;
    }
    
    if (gameInstance && child.type === 'layer') {
      gameInstance.children.push(child);
      child.parent = gameInstance;
    }
  },

  insertInContainerBefore(container: Instance, child: Instance, beforeChild: Instance): void {
    // Similar to appendChildToContainer but with insertion at specific position
    let gameInstance: GameInstance | null = null;
    if (container && container.type === 'game') {
      gameInstance = container;
    }
    
    if (gameInstance && child.type === 'layer') {
      const index = gameInstance.children.indexOf(beforeChild as LayerInstance);
      if (index !== -1) {
        gameInstance.children.splice(index, 0, child);
        child.parent = gameInstance;
      }
    }
  },

  removeChildFromContainer(container: Instance, child: Instance): void {
    destroyInstance(child);
    let gameInstance: GameInstance | null = null;
    if (container && container.type === 'game') {
      gameInstance = container;
    }
    
    if (gameInstance && child.type === 'layer') {
      const index = gameInstance.children.indexOf(child as LayerInstance);
      if (index !== -1) {
        gameInstance.children.splice(index, 1);
        (child as LayerInstance).parent = undefined;
      }
    }
  },

};

export const GameReconciler = Reconciler(hostConfig);
