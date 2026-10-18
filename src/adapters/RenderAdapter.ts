import type { CameraController } from '../camera/CameraController';
import type { ImageResourceManager } from '../resources/ImageResourceManager';

// Camera information interface
export interface CameraInfo {
  x: number;
  y: number;
}

// Adapter interface for pluggable rendering engines
export interface RenderAdapter {
  /** Optional managed images shared with resource hooks in the legacy Game host. */
  readonly resources?: ImageResourceManager;
  // Lifecycle methods
  initialize(canvas: HTMLCanvasElement, width: number, height: number): void;
  destroy(): void;
  
  // Frame rendering
  beginFrame(): void;
  endFrame(): void;
  clear(color?: string): void;
  
  // Camera management
  setCamera?(camera: CameraInfo): void;
  /** Bind a root-owned camera, including pointer dragging when the adapter supports it. */
  setCameraController?(camera: CameraController | null): void;

  // Object management
  createSprite(props: any, componentInfo?: any, deferTexture?: boolean): any; // Returns engine-specific sprite object - props will be SpriteProps
  /** Commit a sprite created with deferTexture, without acquiring resources during speculative React rendering. */
  activateSprite?(sprite: any): void;
  updateSprite(sprite: any, props: any): void;
  destroySprite(sprite: any): void;

  // Optional Canvas UI support. Adapters without it reject these primitives.
  createUI?(type: 'text' | 'panel' | 'button', props: any, componentInfo?: any): any;
  updateUI?(object: any, props: any): void;
  destroyUI?(object: any): void;
  
  createLayer(props: any): any; // props will be LayerProps
  updateLayer(layer: any, props: any): void;
  destroyLayer(layer: any): void;
  
  createScene(props: any): any; // props will be SceneProps
  updateScene(scene: any, props: any): void;
  destroyScene(scene: any): void;
  
  // Hierarchy management
  addChild(parent: any, child: any): void;
  removeChild(parent: any, child: any): void;
  insertChildBefore?(parent: any, child: any, beforeChild: any): void;
  
  // Utility
  loadTexture?(url: string): Promise<any>;
  hitTest?(x: number, y: number): any; // Returns the topmost sprite at the given coordinates
}
