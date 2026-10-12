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

/** One pointer owner per canvas; no synthetic mouse events or per-button listeners. */
export class CanvasPointer {
  private hovered?: CanvasUIObject;
  private active?: { object: CanvasUIObject; id: number; clientX: number; clientY: number };
  private cleanups: (() => void)[] = [];
  private originalCursor: string;

  constructor(private canvas: HTMLCanvasElement, private hit: (x: number, y: number) => CanvasUIObject | null) {
    this.originalCursor = canvas.style?.cursor ?? '';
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

  private enabled(object?: CanvasUIObject): object is CanvasUIObject {
    return !!object && !(object.props as ButtonProps).disabled && object.props.visible !== false &&
      (object.props.alpha ?? 1) > 0;
  }

  private target(event: PointerEvent): CanvasUIObject | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    if (event.clientX < rect.left || event.clientY < rect.top ||
        event.clientX >= rect.left + rect.width || event.clientY >= rect.top + rect.height) return null;
    return this.hit((event.clientX - rect.left) * this.canvas.width / rect.width,
      (event.clientY - rect.top) * this.canvas.height / rect.height);
  }

  private hover(object: CanvasUIObject | null): void {
    if (this.hovered) this.hovered.hovered = false;
    this.hovered = this.enabled(object ?? undefined) ? object! : undefined;
    if (this.hovered) this.hovered.hovered = true;
    if (this.canvas.style) this.canvas.style.cursor = this.hovered ? 'pointer' : this.originalCursor;
  }

  private down = (event: PointerEvent): void => {
    if (event.button !== 0 || event.isPrimary === false || this.active) return;
    const object = this.target(event);
    if (!this.enabled(object ?? undefined)) return;
    this.active = { object: object!, id: event.pointerId, clientX: event.clientX, clientY: event.clientY };
    object!.pressed = true;
    if (event.pointerType !== 'touch') this.hover(object);
    try { this.canvas.setPointerCapture?.(event.pointerId); } catch { /* The pointer may already be gone. */ }
  };

  private movedTooFar(event: PointerEvent): boolean {
    return !!this.active && Math.hypot(event.clientX - this.active.clientX, event.clientY - this.active.clientY) > 10;
  }

  private move = (event: PointerEvent): void => {
    if (event.isPrimary === false) return;
    const object = this.target(event);
    if (this.active?.id === event.pointerId &&
        (this.movedTooFar(event) || object !== this.active.object)) this.cancel();
    if (event.pointerType !== 'touch') this.hover(object);
  };

  private up = (event: PointerEvent): void => {
    if (this.active?.id !== event.pointerId || event.button !== 0) return;
    const object = this.active.object;
    const activate = !this.movedTooFar(event) && this.target(event) === object && this.enabled(object);
    this.cancel();
    if (event.pointerType === 'touch') this.hover(null);
    if (activate) (object.props as ButtonProps).onPress();
  };

  private cancelEvent = (event: PointerEvent): void => {
    if (this.active?.id === event.pointerId) this.reset();
  };

  private leave = (event: PointerEvent): void => {
    if (this.active?.id === event.pointerId) this.cancel();
    this.hover(null);
  };

  private cancel(): void {
    const active = this.active;
    this.active = undefined;
    if (!active) return;
    active.object.pressed = false;
    try { this.canvas.releasePointerCapture?.(active.id); } catch { /* Already released or cancelled. */ }
  }

  private reset = (): void => { this.cancel(); this.hover(null); };

  invalidate(object: CanvasUIObject, removed = false): void {
    if (!removed && this.enabled(object)) return;
    if (this.active?.object === object) this.cancel();
    if (this.hovered === object) this.hover(null);
  }

  destroy(): void {
    this.reset();
    for (const cleanup of this.cleanups) cleanup();
    this.cleanups.length = 0;
  }
}
