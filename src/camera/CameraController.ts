/** Allowed top-left camera coordinates in world units, including negative positions. */
export interface CameraBounds {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export interface CameraOptions {
  readonly x?: number;
  readonly y?: number;
  readonly bounds?: CameraBounds | null;
  readonly dragEnabled?: boolean;
}

export interface CameraState {
  readonly x: number;
  readonly y: number;
  readonly bounds: CameraBounds | null;
  readonly isDragging: boolean;
  readonly dragEnabled: boolean;
}

export interface CameraActions {
  setCamera(x: number, y: number): void;
  moveCamera(dx: number, dy: number): void;
  setBounds(bounds: CameraBounds | null): void;
  setDragEnabled(enabled: boolean): void;
}

export interface CameraContextValue extends CameraState, CameraActions {}

function finite(value: number): void {
  if (!Number.isFinite(value)) throw new RangeError('Camera coordinates must be finite numbers.');
}

function copyBounds(bounds: CameraBounds | null): CameraBounds | null {
  if (bounds === null) return null;
  if (!bounds || !Number.isFinite(bounds.minX) || !Number.isFinite(bounds.minY) ||
      !Number.isFinite(bounds.maxX) || !Number.isFinite(bounds.maxY) ||
      bounds.minX > bounds.maxX || bounds.minY > bounds.maxY) {
    throw new RangeError('Camera bounds must have finite, ordered minimum and maximum coordinates.');
  }
  return Object.freeze({ minX: bounds.minX, minY: bounds.minY, maxX: bounds.maxX, maxY: bounds.maxY });
}

/** Root-owned external state keeps input, hit testing, and React in sync without globals. */
export class CameraController implements CameraActions {
  private state: CameraState;
  private listeners = new Set<() => void>();

  constructor(options: CameraOptions = {}) {
    const x = options.x ?? 0;
    const y = options.y ?? 0;
    finite(x);
    finite(y);
    const bounds = copyBounds(options.bounds ?? null);
    this.state = Object.freeze({
      x: bounds ? Math.max(bounds.minX, Math.min(bounds.maxX, x)) : x,
      y: bounds ? Math.max(bounds.minY, Math.min(bounds.maxY, y)) : y,
      bounds, isDragging: false, dragEnabled: options.dragEnabled ?? false,
    });
  }

  getSnapshot = (): CameraState => this.state;

  getSubscriberCount(): number {
    return this.listeners.size;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  setCamera = (x: number, y: number): void => {
    finite(x);
    finite(y);
    const bounds = this.state.bounds;
    this.update({
      x: bounds ? Math.max(bounds.minX, Math.min(bounds.maxX, x)) : x,
      y: bounds ? Math.max(bounds.minY, Math.min(bounds.maxY, y)) : y,
    });
  };

  moveCamera = (dx: number, dy: number): void => {
    finite(dx);
    finite(dy);
    this.setCamera(this.state.x + dx, this.state.y + dy);
  };

  setBounds = (value: CameraBounds | null): void => {
    const bounds = copyBounds(value);
    const current = this.state.bounds;
    if (bounds === current || (bounds && current && bounds.minX === current.minX &&
      bounds.minY === current.minY && bounds.maxX === current.maxX && bounds.maxY === current.maxY)) return;
    this.update({ bounds,
      x: bounds ? Math.max(bounds.minX, Math.min(bounds.maxX, this.state.x)) : this.state.x,
      y: bounds ? Math.max(bounds.minY, Math.min(bounds.maxY, this.state.y)) : this.state.y,
    });
  };

  setDragEnabled = (enabled: boolean): void => {
    this.update({ dragEnabled: enabled, ...(enabled ? {} : { isDragging: false }) });
  };

  /** Used by the canvas pointer owner; applications control whether dragging is enabled. */
  setDragging = (isDragging: boolean): void => {
    this.update({ isDragging: isDragging && this.state.dragEnabled });
  };

  private update(patch: Partial<CameraState>): void {
    if (Object.entries(patch).every(([key, value]) => this.state[key as keyof CameraState] === value)) return;
    this.state = Object.freeze({ ...this.state, ...patch });
    for (const listener of [...this.listeners]) listener();
  }
}
