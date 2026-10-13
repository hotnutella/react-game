import type { CameraController } from '../camera/CameraController';
import type { TextProps, PanelProps, ButtonProps } from '../components/Core/UI';

export type UIType = 'text' | 'panel' | 'button';
export interface CanvasUIObject {
  kind: 'ui';
  type: UIType;
  props: TextProps | PanelProps | ButtonProps;
  componentInfo?: { type: string; id: string; props: any };
  hovered: boolean;
  pressed: boolean;
}

function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number): void {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

function textLines(ctx: CanvasRenderingContext2D, text: string, width?: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    if (width === undefined) { lines.push(paragraph); continue; }
    let line = '';
    for (const word of paragraph.split(/\s+/)) {
      const candidate = line ? `${line} ${word}` : word;
      if (ctx.measureText(candidate).width <= width) { line = candidate; continue; }
      if (line) { lines.push(line); line = ''; }
      for (const character of word) {
        if (line && ctx.measureText(line + character).width > width) {
          lines.push(line);
          line = '';
        }
        line += character;
      }
    }
    lines.push(line);
  }
  return lines;
}

export function renderUI(ctx: CanvasRenderingContext2D, object: CanvasUIObject): void {
  const props = object.props;
  if (props.visible === false || (props.alpha ?? 1) <= 0) return;
  const x = props.x ?? 0;
  const y = props.y ?? 0;
  const width = props.width ?? 0;
  const height = props.height ?? 0;
  ctx.save();
  ctx.globalAlpha *= props.alpha ?? 1;

  if (object.type === 'text') {
    const text = props as TextProps;
    const fontSize = text.fontSize ?? 16;
    const lineHeight = text.lineHeight ?? fontSize * 1.4;
    ctx.font = `${text.fontWeight ?? 400} ${fontSize}px ${text.fontFamily ?? 'system-ui, sans-serif'}`;
    ctx.fillStyle = text.color ?? '#ffffff';
    ctx.textBaseline = 'top';
    ctx.textAlign = text.align ?? 'left';
    const left = x + (text.align === 'center' ? width / 2 : text.align === 'right' ? width : 0);
    // A declared height clips overflow; width controls wrapping, including long words.
    if (text.height !== undefined) {
      ctx.beginPath();
      ctx.rect(x, y, text.width ?? ctx.canvas.width, Math.max(0, text.height));
      ctx.clip();
    }
    if (text.width === undefined || text.width > 0) {
      const lines = textLines(ctx, text.text, text.width);
      lines.forEach((line, index) => {
        if (text.height === undefined || index * lineHeight < text.height) {
          ctx.fillText(line, left, y + index * lineHeight);
        }
      });
    }
  } else {
    const panel = props as PanelProps;
    const button = props as ButtonProps;
    let fill = panel.fill ?? '#182333';
    if (object.type === 'button') {
      fill = button.disabled ? button.disabledFill ?? '#303b49' :
        object.pressed ? button.pressedFill ?? '#2563a6' :
        object.hovered ? button.hoverFill ?? '#438cdf' : panel.fill ?? '#3278c8';
    }
    roundedRect(ctx, x, y, width, height, panel.radius ?? 8);
    ctx.fillStyle = fill;
    ctx.fill();
    if (panel.borderColor && (panel.borderWidth ?? 1) > 0) {
      ctx.strokeStyle = panel.borderColor;
      ctx.lineWidth = panel.borderWidth ?? 1;
      ctx.stroke();
    }
    if (object.type === 'button' && width > 0 && height > 0) {
      ctx.font = `${button.fontWeight ?? 600} ${button.fontSize ?? 16}px ${button.fontFamily ?? 'system-ui, sans-serif'}`;
      ctx.fillStyle = button.disabled ? button.disabledColor ?? '#a2acb9' : button.color ?? '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(button.label, x + width / 2, y + height / 2, Math.max(1, width - 24));
    }
  }
  ctx.restore();
}

export interface CanvasPointerHit {
  object: CanvasUIObject;
  cameraAffected: boolean;
}

interface PointerGesture {
  object?: CanvasUIObject;
  id: number;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  panAllowed: boolean;
  dragging: boolean;
  cancelled: boolean;
  camera?: CameraController;
}

/** One pointer owner arbitrates button taps and bounded camera drags. */
export class CanvasPointer {
  private hovered?: CanvasUIObject;
  private active?: PointerGesture;
  private cleanups: (() => void)[] = [];
  private originalCursor: string;
  private originalTouchAction: string;
  private panEnabled = false;

  constructor(private canvas: HTMLCanvasElement,
    private hit: (x: number, y: number) => CanvasPointerHit | null,
    private getCamera: () => CameraController | undefined = () => undefined) {
    this.originalCursor = canvas.style?.cursor ?? '';
    this.originalTouchAction = canvas.style?.touchAction ?? '';
    const listen = (target: EventTarget, name: string, handler: EventListener) => {
      target.addEventListener(name, handler);
      this.cleanups.push(() => target.removeEventListener(name, handler));
    };
    listen(canvas, 'pointerdown', this.down as EventListener);
    listen(canvas, 'pointermove', this.move as EventListener);
    listen(canvas, 'pointerup', this.up as EventListener);
    listen(canvas, 'pointercancel', this.cancelEvent as EventListener);
    listen(canvas, 'lostpointercapture', this.cancelEvent as EventListener);
    listen(canvas, 'pointerleave', this.leave as EventListener);
    if (typeof window !== 'undefined') listen(window, 'blur', this.reset);
  }

  configurePan(enabled: boolean): void {
    this.panEnabled = enabled;
    if (this.canvas.style) this.canvas.style.touchAction = enabled ? 'none' : this.originalTouchAction;
    if (!enabled && this.active?.panAllowed) this.cancel();
    this.cursor();
  }

  private enabled(object?: CanvasUIObject): object is CanvasUIObject {
    return !!object && !(object.props as ButtonProps).disabled && object.props.visible !== false &&
      (object.props.alpha ?? 1) > 0;
  }

  private target(event: PointerEvent): CanvasPointerHit | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0 || !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return null;
    if (event.clientX < rect.left || event.clientY < rect.top ||
        event.clientX >= rect.left + rect.width || event.clientY >= rect.top + rect.height) return null;
    return this.hit((event.clientX - rect.left) * this.canvas.width / rect.width,
      (event.clientY - rect.top) * this.canvas.height / rect.height);
  }

  private cursor(): void {
    if (this.canvas.style) this.canvas.style.cursor = this.active?.dragging ? 'grabbing'
      : this.hovered ? 'pointer' : this.panEnabled ? 'grab' : this.originalCursor;
  }

  private hover(object: CanvasUIObject | null): void {
    if (this.hovered) this.hovered.hovered = false;
    this.hovered = this.enabled(object ?? undefined) ? object! : undefined;
    if (this.hovered) this.hovered.hovered = true;
    this.cursor();
  }

  private down = (event: PointerEvent): void => {
    if (event.button !== 0 || event.isPrimary === false || this.active) return;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0 || !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY) ||
      event.clientX < rect.left || event.clientY < rect.top || event.clientX >= rect.left + rect.width ||
      event.clientY >= rect.top + rect.height) return;
    const hit = this.target(event);
    const object = hit?.object;
    const camera = this.getCamera();
    const panAllowed = Boolean(camera?.getSnapshot().dragEnabled && (!hit || hit.cameraAffected));
    if (!this.enabled(object) && !panAllowed) return;
    this.active = { object: this.enabled(object) ? object : undefined, id: event.pointerId,
      startX: event.clientX, startY: event.clientY, lastX: event.clientX, lastY: event.clientY,
      panAllowed, dragging: false, cancelled: false, camera };
    if (this.active.object) this.active.object.pressed = true;
    if (event.pointerType !== 'touch') this.hover(object ?? null);
    if (panAllowed) event.preventDefault?.();
    try { this.canvas.setPointerCapture?.(event.pointerId); } catch { /* The pointer may already be gone. */ }
  };

  private movedTooFar(event: PointerEvent): boolean {
    return !!this.active && Math.hypot(event.clientX - this.active.startX, event.clientY - this.active.startY) > 10;
  }

  private move = (event: PointerEvent): void => {
    if (event.isPrimary === false || (this.active && this.active.id !== event.pointerId)) return;
    const hit = this.target(event);
    const active = this.active;
    if (active?.panAllowed) {
      if (!active.camera?.getSnapshot().dragEnabled) { this.reset(); return; }
      if (!active.dragging && this.movedTooFar(event)) {
        active.dragging = true;
        active.cancelled = true;
        if (active.object) active.object.pressed = false;
        active.camera.setDragging(true);
      }
      if (this.active !== active) return;
      if (active.dragging) {
        const rect = this.canvas.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0 || !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) {
          this.reset();
          return;
        }
        const dx = (event.clientX - active.lastX) * this.canvas.width / rect.width;
        const dy = (event.clientY - active.lastY) * this.canvas.height / rect.height;
        active.lastX = event.clientX;
        active.lastY = event.clientY;
        active.camera.moveCamera(-dx, -dy);
        this.hover(null);
        event.preventDefault?.();
        return;
      }
      if (hit?.object !== active.object) {
        active.cancelled = true;
        if (active.object) active.object.pressed = false;
      }
    } else if (active && (this.movedTooFar(event) || hit?.object !== active.object)) {
      this.cancel();
    }
    if (event.pointerType !== 'touch') this.hover(hit?.object ?? null);
  };

  private up = (event: PointerEvent): void => {
    if (this.active?.id !== event.pointerId || event.button !== 0) return;
    const active = this.active;
    const object = active.object;
    const activate = !active.cancelled && !active.dragging && !this.movedTooFar(event) &&
      this.target(event)?.object === object && this.enabled(object);
    this.cancel();
    this.hover(event.pointerType === 'touch' ? null : this.target(event)?.object ?? null);
    if (activate && object) (object.props as ButtonProps).onPress();
  };

  private cancelEvent = (event: PointerEvent): void => {
    if (this.active?.id === event.pointerId) this.reset();
  };

  private leave = (event: PointerEvent): void => {
    if (this.active?.id === event.pointerId) {
      if (this.active.panAllowed) {
        this.active.cancelled = true;
        if (this.active.object) this.active.object.pressed = false;
      } else this.cancel();
    }
    this.hover(null);
  };

  private cancel(): void {
    const active = this.active;
    this.active = undefined;
    if (!active) return;
    if (active.object) active.object.pressed = false;
    active.camera?.setDragging(false);
    try { this.canvas.releasePointerCapture?.(active.id); } catch { /* Already released or cancelled. */ }
    this.cursor();
  }

  private reset = (): void => { this.cancel(); this.hover(null); };

  invalidate(object: CanvasUIObject, removed = false): void {
    if (!removed && this.enabled(object)) return;
    if (this.active?.object === object) {
      if (this.active.panAllowed) {
        this.active.cancelled = true;
        this.active.object.pressed = false;
        this.active.object = undefined;
      } else this.cancel();
    }
    if (this.hovered === object) this.hover(null);
  }

  destroy(): void {
    this.reset();
    for (const cleanup of this.cleanups) cleanup();
    this.cleanups.length = 0;
    if (this.canvas.style) {
      this.canvas.style.cursor = this.originalCursor;
      this.canvas.style.touchAction = this.originalTouchAction;
    }
  }
}
