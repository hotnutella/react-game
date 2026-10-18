import type { RenderAdapter, CameraInfo } from './RenderAdapter';
import type { SpriteProps } from '../components/Core/Sprite';
import type { SceneProps } from '../components/Core/Scene';
import type { LayerProps } from '../components/Core/Layer';
import { CanvasPointer, renderUI, type CanvasUIObject, type UIType } from './CanvasUI';
import type { CameraController } from '../camera/CameraController';
import { ImageResourceManager, type ImageResourceHandle } from '../resources/ImageResourceManager';

interface ComponentInfo {
  type: string;
  id: string;
  props: any;
}

interface CanvasSprite {
  x: number;
  y: number;
  width: number;
  height: number;
  texture?: string;
  rotation: number;
  alpha: number;
  visible: boolean;
  image?: HTMLImageElement;
  textureLoading: boolean;
  textureVersion: number;
  textureFailure: 'placeholder' | 'hidden';
  textureFailed: boolean;
  textureActive: boolean;
  textureHandle?: ImageResourceHandle;
  stopTexture?: () => void;
  // For hit testing - information about the React component
  componentInfo?: ComponentInfo;
}

interface CanvasLayer {
  name: string;
  zIndex: number;
  visible: boolean;
  alpha: number;
  cameraAffected: boolean;
  children: (CanvasScene | CanvasSprite | CanvasUIObject)[];
}

interface CanvasScene {
  width: number;
  height: number;
  backgroundColor: string;
  children: (CanvasSprite | CanvasUIObject)[];
}

export interface CanvasDiagnosticCounts {
  readonly nativeObjects: number;
  readonly layers: number;
  readonly scenes: number;
  readonly sprites: number;
  readonly uiObjects: number;
  readonly cachedTextures: number;
  readonly pendingTextures: number;
}

export class CanvasAdapter implements RenderAdapter {
  private canvas!: HTMLCanvasElement;
  private ctx!: CanvasRenderingContext2D;
  private layers: CanvasLayer[] = [];
  private scene?: CanvasScene; // Keep for backward compatibility
  private resourceManager = new ImageResourceManager();
  /** Sprite and preload consumers share this adapter-owned manager. */
  get resources(): ImageResourceManager { return this.resourceManager; }
  private legacyTextures = new Map<string, ImageResourceHandle>();
  private destroyed = false;
  private pointer?: CanvasPointer;
  private lastRenderTime = 0;
  private isDirty = true;
  private lastSceneState?: string;
  private camera: CameraInfo = { x: 0, y: 0 };
  private cameraController?: CameraController;
  private cameraCleanup?: () => void;

  initialize(canvas: HTMLCanvasElement, width: number, height: number): void {
    if (this.destroyed) this.resourceManager = new ImageResourceManager();
    this.destroyed = false;
    this.canvas = canvas;
    this.canvas.width = width;
    this.canvas.height = height;
    
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Failed to get 2D canvas context');
    }
    this.ctx = ctx;
    
    // Enable image smoothing for better quality
    this.ctx.imageSmoothingEnabled = true;
    this.pointer = new CanvasPointer(canvas, (x, y) => {
      const hit = this.findObjectAtPosition(x, y, true);
      return hit && 'kind' in hit.object ? { object: hit.object, cameraAffected: hit.cameraAffected } : null;
    }, () => this.cameraController);
  }

  destroy(): void {
    this.destroyed = true;
    this.pointer?.destroy();
    this.pointer = undefined;
    this.cameraCleanup?.();
    this.cameraCleanup = undefined;
    this.cameraController = undefined;
    this.resources.dispose();
    for (const handle of this.legacyTextures.values()) handle.release();
    this.legacyTextures.clear();
    this.layers.length = 0;
    this.scene = undefined;
    this.clear();
  }

  getCanvas(): HTMLCanvasElement {
    return this.canvas;
  }

  /** Attached native objects include hidden objects; these are not draw-call counts. */
  getDiagnosticCounts(): CanvasDiagnosticCounts {
    const counts = { nativeObjects: 0, layers: 0, scenes: 0, sprites: 0, uiObjects: 0,
      cachedTextures: 0, pendingTextures: 0 };
    if (this.destroyed) return counts;
    const resources = this.resources.getCounts();
    counts.cachedTextures = resources.ready;
    counts.pendingTextures = resources.pending;
    // Match the active roots used by render(), including its legacy scene fallback.
    const pending: (CanvasLayer | CanvasScene | CanvasSprite | CanvasUIObject)[] =
      this.layers.length ? [...this.layers] : this.scene ? [this.scene] : [];
    const seen = new Set<object>();
    while (pending.length) {
      const object = pending.pop()!;
      if (seen.has(object)) continue;
      seen.add(object);
      if ('children' in object) {
        if ('name' in object) counts.layers++;
        else counts.scenes++;
        for (const child of object.children) pending.push(child);
      } else if ('kind' in object) counts.uiObjects++;
      else counts.sprites++;
    }
    counts.nativeObjects = seen.size;
    return counts;
  }

  beginFrame(): void {
    // Clear the canvas
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  endFrame(): void {
    // Nothing needed for canvas 2D
  }

  clear(color?: string): void {
    if (color) {
      this.ctx.fillStyle = color;
      this.ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    } else {
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
  }

  setCamera(camera: CameraInfo): void {
    if (!Number.isFinite(camera.x) || !Number.isFinite(camera.y)) {
      throw new RangeError('Camera coordinates must be finite numbers.');
    }
    if (this.cameraController) {
      this.cameraController.setCamera(camera.x, camera.y);
      return;
    }
    this.camera = { ...camera };
    this.markDirty();
  }

  setCameraController(camera: CameraController | null): void {
    this.pointer?.configurePan(false);
    this.cameraCleanup?.();
    this.cameraController = camera ?? undefined;
    this.cameraCleanup = undefined;
    if (!camera) return;
    const synchronize = () => {
      const state = camera.getSnapshot();
      this.camera = { x: state.x, y: state.y };
      this.pointer?.configurePan(state.dragEnabled);
      this.markDirty();
    };
    this.cameraCleanup = camera.subscribe(synchronize);
    synchronize();
  }

  createSprite(props: SpriteProps, componentInfo?: ComponentInfo, deferTexture = false): CanvasSprite {
    const sprite: CanvasSprite = {
      x: props.x || 0,
      y: props.y || 0,
      width: props.width || 32,
      height: props.height || 32,
      texture: props.texture,
      rotation: props.rotation || 0,
      alpha: props.alpha !== undefined ? props.alpha : 1,
      visible: props.visible !== undefined ? props.visible : true,
      textureLoading: false,
      textureVersion: 0,
      textureFailure: props.textureFailure ?? 'placeholder',
      textureFailed: false,
      textureActive: !deferTexture,
      componentInfo: componentInfo,
    };

    this.setSpriteTexture(sprite, props.texture);

    return sprite;
  }

  activateSprite(sprite: CanvasSprite): void {
    if (sprite.textureActive) return;
    sprite.textureActive = true;
    this.setSpriteTexture(sprite, sprite.texture);
  }

  private setSpriteTexture(sprite: CanvasSprite, texture?: string): void {
    const version = ++sprite.textureVersion;
    sprite.stopTexture?.();
    sprite.textureHandle?.release();
    sprite.stopTexture = undefined;
    sprite.textureHandle = undefined;
    sprite.texture = texture;
    sprite.image = undefined;
    sprite.textureLoading = false;
    sprite.textureFailed = false;
    if (!texture) return;
    if (!sprite.textureActive) {
      sprite.textureLoading = true;
      return;
    }

    const handle = this.resources.acquireImage(texture);
    sprite.textureHandle = handle;
    let reportedAttempt = 0;
    const synchronize = () => {
      if (this.destroyed || sprite.textureVersion !== version) return;
      const snapshot = handle.getSnapshot();
      // Ready entries attach synchronously, including a sprite's first frame.
      sprite.image = snapshot.image;
      sprite.textureLoading = snapshot.status === 'loading';
      sprite.textureFailed = snapshot.status === 'error';
      if (sprite.textureFailed && reportedAttempt !== snapshot.attempt) {
        reportedAttempt = snapshot.attempt;
        if (sprite.textureFailure !== 'hidden') console.warn(snapshot.error);
      }
      this.markDirty();
    };
    sprite.stopTexture = handle.subscribe(synchronize);
    synchronize();
  }

  updateSprite(sprite: CanvasSprite, props: SpriteProps): void {
    let hasChanges = false;
    
    if (props.x !== undefined && sprite.x !== props.x) { sprite.x = props.x; hasChanges = true; }
    if (props.y !== undefined && sprite.y !== props.y) { sprite.y = props.y; hasChanges = true; }
    if (props.width !== undefined && sprite.width !== props.width) { sprite.width = props.width; hasChanges = true; }
    if (props.height !== undefined && sprite.height !== props.height) { sprite.height = props.height; hasChanges = true; }
    if (props.rotation !== undefined && sprite.rotation !== props.rotation) { sprite.rotation = props.rotation; hasChanges = true; }
    if (props.alpha !== undefined && sprite.alpha !== props.alpha) { sprite.alpha = props.alpha; hasChanges = true; }
    if (props.visible !== undefined && sprite.visible !== props.visible) { sprite.visible = props.visible; hasChanges = true; }
    
    if (sprite.textureFailure !== (props.textureFailure ?? 'placeholder')) {
      sprite.textureFailure = props.textureFailure ?? 'placeholder';
      hasChanges = true;
    }
    // Handle texture changes
    if (props.texture !== sprite.texture) {
      this.setSpriteTexture(sprite, props.texture);
      hasChanges = true;
    }
    
    if (hasChanges) {
      this.markDirty();
    }
  }

  destroySprite(sprite: CanvasSprite): void {
    // Ignore callbacks belonging to a sprite that has left the scene.
    sprite.textureVersion++;
    sprite.stopTexture?.();
    sprite.textureHandle?.release();
    sprite.stopTexture = undefined;
    sprite.textureHandle = undefined;
    sprite.image = undefined;
    // Remove references
    if (this.scene) {
      const index = this.scene.children.indexOf(sprite);
      if (index !== -1) {
        this.scene.children.splice(index, 1);
      }
    }
  }

  createUI(type: UIType, props: CanvasUIObject['props'], componentInfo?: ComponentInfo): CanvasUIObject {
    return { kind: 'ui', type, props: { ...props }, componentInfo, hovered: false, pressed: false };
  }

  updateUI(object: CanvasUIObject, props: CanvasUIObject['props']): void {
    object.props = { ...props };
    this.pointer?.invalidate(object);
    this.markDirty();
  }

  destroyUI(object: CanvasUIObject): void {
    this.pointer?.invalidate(object, true);
  }

  createScene(props: SceneProps): CanvasScene {
    const scene: CanvasScene = {
      width: props.width || this.canvas.width,
      height: props.height || this.canvas.height,
      backgroundColor: props.backgroundColor || 'transparent',
      children: [],
    };
    
    // Resize canvas if scene dimensions are specified
    if (props.width !== undefined || props.height !== undefined) {
      this.canvas.width = scene.width;
      this.canvas.height = scene.height;
    }
    
    this.scene = scene;
    return scene;
  }

  updateScene(scene: CanvasScene, props: SceneProps): void {
    let needsCanvasResize = false;
    
    if (props.width !== undefined && props.width !== scene.width) {
      scene.width = props.width;
      needsCanvasResize = true;
    }
    if (props.height !== undefined && props.height !== scene.height) {
      scene.height = props.height;
      needsCanvasResize = true;
    }
    if (props.backgroundColor !== undefined) {
      scene.backgroundColor = props.backgroundColor;
    }
    
    // Resize canvas if scene dimensions changed
    if (needsCanvasResize) {
      this.canvas.width = scene.width;
      this.canvas.height = scene.height;
      this.markDirty();
    }
  }

  destroyScene(scene: CanvasScene): void {
    if (this.scene === scene) {
      this.scene = undefined;
    }
  }

  createLayer(props: LayerProps): CanvasLayer {
    const layer: CanvasLayer = {
      name: props.name,
      zIndex: props.zIndex ?? 0,
      visible: props.visible ?? true,
      alpha: props.alpha ?? 1.0,
      cameraAffected: props.cameraAffected ?? true,
      children: [],
    };
    
    // Insert layer in correct z-index order
    const insertIndex = this.layers.findIndex(l => l.zIndex > layer.zIndex);
    if (insertIndex === -1) {
      this.layers.push(layer);
    } else {
      this.layers.splice(insertIndex, 0, layer);
    }
    
    this.markDirty();
    return layer;
  }

  updateLayer(layer: CanvasLayer, props: LayerProps): void {
    let hasChanges = false;
    
    if (props.visible !== undefined && layer.visible !== props.visible) {
      layer.visible = props.visible;
      hasChanges = true;
    }
    if (props.alpha !== undefined && layer.alpha !== props.alpha) {
      layer.alpha = props.alpha;
      hasChanges = true;
    }
    if (props.cameraAffected !== undefined && layer.cameraAffected !== props.cameraAffected) {
      layer.cameraAffected = props.cameraAffected;
      hasChanges = true;
    }
    
    // Handle z-index changes - need to reorder layers
    if (props.zIndex !== undefined && layer.zIndex !== props.zIndex) {
      layer.zIndex = props.zIndex;
      
      // Remove and reinsert in correct position
      const currentIndex = this.layers.indexOf(layer);
      if (currentIndex !== -1) {
        this.layers.splice(currentIndex, 1);
        const insertIndex = this.layers.findIndex(l => l.zIndex > layer.zIndex);
        if (insertIndex === -1) {
          this.layers.push(layer);
        } else {
          this.layers.splice(insertIndex, 0, layer);
        }
      }
      hasChanges = true;
    }
    
    if (hasChanges) {
      this.markDirty();
    }
  }

  destroyLayer(layer: CanvasLayer): void {
    const index = this.layers.indexOf(layer);
    if (index !== -1) {
      this.layers.splice(index, 1);
      this.markDirty();
    }
  }

  addChild(parent: CanvasScene | CanvasLayer, child: CanvasSprite | CanvasUIObject | CanvasScene): void {
    const children = parent.children as (CanvasSprite | CanvasUIObject | CanvasScene)[];
    if (!children.includes(child)) children.push(child);
    this.markDirty();
  }

  insertChildBefore(parent: CanvasScene | CanvasLayer, child: CanvasSprite | CanvasUIObject | CanvasScene,
                    beforeChild: CanvasSprite | CanvasUIObject | CanvasScene): void {
    const children = parent.children as (CanvasSprite | CanvasUIObject | CanvasScene)[];
    const oldIndex = children.indexOf(child);
    if (oldIndex !== -1) children.splice(oldIndex, 1);
    const index = children.indexOf(beforeChild);
    if (index === -1) throw new Error('Cannot insert before an unattached native child.');
    children.splice(index, 0, child);
    this.markDirty();
  }

  removeChild(parent: CanvasScene | CanvasLayer, child: CanvasSprite | CanvasUIObject | CanvasScene): void {
    const children = parent.children as (CanvasSprite | CanvasUIObject | CanvasScene)[];
    const index = children.indexOf(child);
    if (index !== -1) children.splice(index, 1);
    this.markDirty();
  }

  private markDirty(): void {
    this.isDirty = true;
  }

  /** Compatibility preload: retains one owner per URL until adapter destruction.
   * Prefer resources.acquireImage/preloadImages for explicit lifetime control. */
  async loadTexture(url: string): Promise<HTMLImageElement> {
    if (this.destroyed) throw new Error('Cannot load a texture on a destroyed CanvasAdapter.');
    let handle = this.legacyTextures.get(url);
    if (!handle) {
      handle = this.resources.acquireImage(url);
      this.legacyTextures.set(url, handle);
    } else if (handle.getSnapshot().status === 'error') handle.retry();
    const owner = handle;
    return new Promise((resolve, reject) => {
      let unsubscribe = () => {};
      const synchronize = () => {
        const snapshot = owner.getSnapshot();
        if (snapshot.status === 'loading') return;
        unsubscribe();
        if (snapshot.status === 'ready' && snapshot.image) resolve(snapshot.image);
        else reject(new Error(snapshot.status === 'released'
          ? 'CanvasAdapter was destroyed before its texture loaded.'
          : snapshot.error ?? `Failed to load texture: ${url}`));
      };
      unsubscribe = owner.subscribe(synchronize);
      synchronize();
    });
  }

  // Hit tests use the same layer ordering and camera translation as rendering.
  hitTest(x: number, y: number): ComponentInfo | null {
    return this.findObjectAtPosition(x, y)?.object.componentInfo ?? null;
  }

  private findObjectAtPosition(x: number, y: number, buttonsOnly = false):
    { object: CanvasSprite | CanvasUIObject; cameraAffected: boolean } | null {
    const visit = (children: (CanvasScene | CanvasSprite | CanvasUIObject)[], px: number, py: number): CanvasSprite | CanvasUIObject | null => {
      for (let i = children.length - 1; i >= 0; i--) {
        const child = children[i];
        if ('children' in child) {
          const result = visit(child.children, px, py);
          if (result) return result;
          continue;
        }
        const ui = 'kind' in child;
        if (ui && child.type !== 'button') continue;
        if (buttonsOnly && !ui) continue;
        const props = ui ? child.props : child;
        if (props.visible === false || (props.alpha ?? 1) <= 0) continue;
        const left = props.x ?? 0;
        const top = props.y ?? 0;
        if (px >= left && py >= top && px < left + (props.width ?? 0) && py < top + (props.height ?? 0)) return child;
      }
      return null;
    };
    if (this.layers.length) {
      for (let i = this.layers.length - 1; i >= 0; i--) {
        const layer = this.layers[i];
        if (!layer.visible || layer.alpha <= 0) continue;
        const result = visit(layer.children, x + (layer.cameraAffected ? this.camera.x : 0),
          y + (layer.cameraAffected ? this.camera.y : 0));
        if (result) return { object: result, cameraAffected: layer.cameraAffected };
      }
      return null;
    }
    const result = this.scene ? visit(this.scene.children, x, y) : null;
    return result ? { object: result, cameraAffected: false } : null;
  }

  // Render the current scene
  render(): void {
    // Adapter render called
    
    this.beginFrame();
    
    if (this.layers.length > 0) {
      // Render all layers in z-index order (they're already sorted)
      for (const layer of this.layers) {
        if (layer.visible && layer.alpha > 0) {
          this.renderLayer(layer);
        }
      }
    } else if (this.scene) {
      // Backward compatibility: render scene directly if no layers
      // Clear with background color
      this.clear(this.scene.backgroundColor);
      
      // Render all sprites
      for (const sprite of this.scene.children) {
        this.renderDisplayObject(sprite);
      }
    }
    
    this.endFrame();
  }

  private renderLayer(layer: CanvasLayer): void {
    if (!layer.visible || layer.alpha <= 0) return;

    this.ctx.save();
    
    // Apply layer-level alpha
    this.ctx.globalAlpha = layer.alpha;
    
    // Apply camera transformation for camera-affected layers
    if (layer.cameraAffected) {
      this.ctx.translate(-this.camera.x, -this.camera.y);
    }

    // Render all children in the layer
    for (const child of layer.children) {
      if (child.hasOwnProperty('children')) {
        // It's a scene
        this.renderScene(child as CanvasScene, layer.cameraAffected);
      } else {
        // It's a sprite
        this.renderDisplayObject(child as CanvasSprite | CanvasUIObject);
      }
    }
    
    this.ctx.restore();
  }

  private renderScene(scene: CanvasScene, cameraAffected = false): void {
    // Render scene background color if specified
    if (scene.backgroundColor && scene.backgroundColor !== 'transparent') {
      this.ctx.save();
      // Scene dimensions describe the viewport; only its children move through the world.
      if (cameraAffected) this.ctx.translate(this.camera.x, this.camera.y);
      this.ctx.fillStyle = scene.backgroundColor;
      this.ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
      this.ctx.restore();
    }
    
    // Render all sprites in the scene
    for (const sprite of scene.children) {
      this.renderDisplayObject(sprite);
    }
  }

  private renderDisplayObject(object: CanvasSprite | CanvasUIObject): void {
    if ('kind' in object) renderUI(this.ctx, object);
    else this.renderSprite(object);
  }

  private renderSprite(sprite: CanvasSprite): void {
    if (!sprite.visible || sprite.alpha <= 0 || sprite.textureLoading ||
      (sprite.textureFailed && sprite.textureFailure === 'hidden')) return;

    this.ctx.save();
    
    // Apply transformations
    this.ctx.globalAlpha *= sprite.alpha;
    this.ctx.translate(sprite.x + sprite.width / 2, sprite.y + sprite.height / 2);
    
    if (sprite.rotation !== 0) {
      // Convert degrees to radians for canvas rotation
      this.ctx.rotate((sprite.rotation * Math.PI) / 180);
    }
    
    // Draw sprite
    if (sprite.image) {
      this.ctx.drawImage(
        sprite.image,
        -sprite.width / 2,
        -sprite.height / 2,
        sprite.width,
        sprite.height
      );
    } else {
      // Keep the diagnostic placeholder for missing or failed textures only.
      this.ctx.fillStyle = '#FF69B4'; // Hot pink placeholder
      this.ctx.fillRect(-sprite.width / 2, -sprite.height / 2, sprite.width, sprite.height);
    }
    
    this.ctx.restore();
  }
}
