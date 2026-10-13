const assert = require('node:assert/strict');
const { test } = require('node:test');
const packagePath = require.resolve(process.env.REACT_GAME_PACKAGE || '../dist');
const React = require('node:module').createRequire(packagePath)('react');
const { render, Layer, Scene, Sprite, Text, Panel, Button, Stack,
  CanvasAdapter, GameReconciler, getComponentAtPosition } = require(packagePath);
const h = React.createElement;

class Target {
  listeners = new Map();
  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(listener);
  }
  removeEventListener(type, listener) { this.listeners.get(type)?.delete(listener); }
  dispatch(type, data = {}) {
    const event = { button: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true, ...data };
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
  }
  count() { return [...this.listeners.values()].reduce((n, listeners) => n + listeners.size, 0); }
}

function setup(t) {
  const old = { window: global.window, requestAnimationFrame: global.requestAnimationFrame, cancelAnimationFrame: global.cancelAnimationFrame };
  const frames = new Map();
  let next = 0;
  global.window = new Target();
  global.requestAnimationFrame = callback => { frames.set(++next, callback); return next; };
  global.cancelAnimationFrame = id => frames.delete(id);
  const canvas = new Target();
  canvas.width = 600;
  canvas.height = 400;
  canvas.style = { cursor: 'crosshair' };
  canvas.captures = new Set();
  canvas.setPointerCapture = id => canvas.captures.add(id);
  canvas.releasePointerCapture = id => canvas.captures.delete(id);
  canvas.getBoundingClientRect = () => ({ left: 20, top: 30, width: 300, height: 200 });
  const operations = [];
  const stack = [];
  const ctx = {
    canvas, globalAlpha: 1,
    save() { stack.push({ fillStyle: this.fillStyle, globalAlpha: this.globalAlpha, font: this.font }); },
    restore() { Object.assign(this, stack.pop()); },
    clearRect() {}, beginPath() {}, closePath() {}, arcTo() {}, moveTo() {}, rect() {}, clip() {},
    rotate() {}, drawImage() {},
    translate: (...args) => operations.push(['translate', ...args]),
    fillRect: (...args) => operations.push(['rect', ctx.fillStyle, ...args]),
    fill: () => operations.push(['fill', ctx.fillStyle, ctx.globalAlpha]),
    stroke: () => operations.push(['stroke', ctx.strokeStyle]),
    fillText: (...args) => operations.push(['text', ...args, ctx.fillStyle, ctx.font]),
    measureText: text => ({ width: text.length * 8 }),
  };
  canvas.getContext = () => ctx;
  const roots = [];
  t.after(() => {
    roots.forEach(root => root.unmount());
    GameReconciler.flushPassiveEffects();
    Object.assign(global, old);
  });
  const rootElement = child => h(Layer, { name: 'ui' }, h(Scene, null, child));
  return {
    canvas, operations, ctx,
    mount(child) {
      const root = render(rootElement(child), canvas);
      roots.push(root);
      GameReconciler.flushPassiveEffects();
      return { update: child => root.update(rootElement(child)), unmount: () => root.unmount() };
    },
    step(time = 40) {
      operations.length = 0;
      const pending = [...frames.values()]; frames.clear();
      pending.forEach(callback => callback(time));
      GameReconciler.flushPassiveEffects();
    },
    pointer(type, x, y, extra = {}) {
      canvas.dispatch(type, { clientX: 20 + x / 2, clientY: 30 + y / 2, ...extra });
    },
    tap(x, y, extra = {}) { this.pointer('pointerdown', x, y, extra); this.pointer('pointerup', x, y, extra); },
  };
}

const button = props => h(Button, { x: 40, y: 50, width: 160, height: 50, label: 'Action', onPress() {}, ...props });

test('nested panels and stacks render local text/sprites and hit buttons at their layout positions', t => {
  const ui = setup(t);
  let presses = 0;
  ui.mount(h(Panel, { x: 20, y: 30, width: 300, height: 260, fill: '#123', alpha: 0.5 },
    h(Stack, { x: 10, y: 12, gap: 8 },
      h(Text, { width: 100, height: 50, text: 'One two three\nFour', fontSize: 12, lineHeight: 20 }),
      h(Panel, { width: 240, height: 70, fill: '#234' },
        button({ x: 10, y: 10, onPress: () => presses++ }),
        h(Sprite, { x: 200, y: 10, width: 20, height: 20 })),
      h(Text, { width: 100, height: 20, text: 'Tail' }))));
  ui.step();
  const texts = ui.operations.filter(op => op[0] === 'text');
  assert.deepEqual(texts.slice(0, 3).map(op => op.slice(1, 4)), [
    ['One two', 30, 42], ['three', 30, 62], ['Four', 30, 82],
  ]);
  assert.ok(texts.some(op => op[1] === 'Tail' && op[3] === 178));
  assert.ok(ui.operations.some(op => op[0] === 'translate' && op[1] === 240 && op[2] === 120), 'sprite inherits panel origin');
  assert.equal(getComponentAtPosition(45, 115)?.type, 'button');
  assert.equal(getComponentAtPosition(45, 115)?.props.x, 40);
  ui.tap(45, 115);
  assert.equal(presses, 1);
  assert.ok(ui.operations.some(op => op[0] === 'fill' && op[2] === 0.5), 'panel alpha reaches native objects');
});

test('mouse and touch activate once with scaled canvas coordinates and current callbacks', t => {
  const ui = setup(t);
  const calls = [];
  const root = ui.mount(button({ onPress: () => calls.push('old') }));
  ui.pointer('pointermove', 60, 70);
  assert.equal(ui.canvas.style.cursor, 'pointer');
  ui.pointer('pointerdown', 60, 70);
  root.update(button({ onPress: () => calls.push('current') }));
  ui.pointer('pointerup', 60, 70);
  ui.pointer('pointerup', 60, 70);
  ui.tap(60, 70, { pointerType: 'touch', pointerId: 7 });
  assert.deepEqual(calls, ['current', 'current']);
  assert.equal(ui.canvas.captures.size, 0);
  assert.equal(ui.canvas.style.cursor, 'crosshair', 'touch does not leave sticky hover');
  ui.pointer('pointerdown', 60, 70);
  root.update(button({ disabled: true, onPress: () => calls.push('disabled') }));
  ui.pointer('pointerup', 60, 70);
  ui.tap(60, 70);
  assert.deepEqual(calls, ['current', 'current']);
});

test('drag, cancel, release outside, non-primary input, blur and removal cannot activate buttons', t => {
  const ui = setup(t);
  let presses = 0;
  const current = () => button({ onPress: () => presses++ });
  const root = ui.mount(current());
  ui.pointer('pointerdown', 60, 70);
  ui.pointer('pointermove', 120, 70);
  ui.pointer('pointermove', 60, 70);
  ui.pointer('pointerup', 60, 70);
  ui.pointer('pointerdown', 60, 70, { pointerType: 'touch' });
  ui.pointer('pointercancel', 60, 70, { pointerType: 'touch' });
  ui.pointer('pointerup', 60, 70, { pointerType: 'touch' });
  ui.pointer('pointerdown', 60, 70);
  ui.pointer('pointerup', 300, 70);
  ui.tap(60, 70, { button: 2 });
  ui.tap(60, 70, { isPrimary: false });
  ui.pointer('pointerdown', 60, 70);
  global.window.dispatch('blur');
  ui.pointer('pointerup', 60, 70);
  ui.pointer('pointerdown', 60, 70);
  root.update(null);
  ui.pointer('pointerup', 60, 70);
  assert.equal(presses, 0);
  assert.equal(ui.canvas.captures.size, 0);
  root.update(current());
  ui.tap(60, 70);
  assert.equal(presses, 1, 'cancelled input never leaves future presses stuck');
  root.unmount();
  assert.equal(ui.canvas.count(), 0);
  assert.equal(global.window.count(), 0);
  assert.equal(ui.canvas.style.cursor, 'crosshair');
});

test('button visual feedback follows hover, press, cancel and disabled states', t => {
  const ui = setup(t);
  const props = { fill: 'normal', hoverFill: 'hover', pressedFill: 'pressed', disabledFill: 'disabled' };
  const root = ui.mount(button(props));
  const fill = time => { ui.step(time); return ui.operations.find(op => op[0] === 'fill')?.[1]; };
  assert.equal(fill(40), 'normal');
  ui.pointer('pointermove', 60, 70);
  assert.equal(fill(80), 'hover');
  ui.pointer('pointerdown', 60, 70);
  assert.equal(fill(120), 'pressed');
  ui.pointer('pointercancel', 60, 70);
  assert.equal(fill(160), 'normal');
  root.update(button({ ...props, disabled: true }));
  assert.equal(fill(200), 'disabled');
});

test('inserting and reordering keyed UI preserves drawing and topmost hit order', t => {
  const ui = setup(t);
  const calls = [];
  const item = key => button({ key, label: key, fill: key, onPress: () => calls.push(key) });
  const root = ui.mount([item('a'), item('c')]);
  root.update([item('a'), item('b'), item('c')]);
  ui.step(40);
  assert.deepEqual(ui.operations.filter(op => op[0] === 'fill').map(op => op[1]), ['a', 'b', 'c']);
  ui.tap(60, 70);
  root.update([item('c'), item('b'), item('a')]);
  ui.step(80);
  assert.deepEqual(ui.operations.filter(op => op[0] === 'text').map(op => op[1]), ['c', 'b', 'a']);
  ui.tap(60, 70);
  assert.deepEqual(calls, ['c', 'a']);
});

test('hit testing follows visible layers and camera offsets while UI stays in screen coordinates', t => {
  const ui = setup(t);
  const adapter = new CanvasAdapter();
  adapter.initialize(ui.canvas, 600, 400);
  t.after(() => adapter.destroy());
  const gameplay = adapter.createLayer({ name: 'gameplay', zIndex: 10, cameraAffected: true });
  const overlay = adapter.createLayer({ name: 'ui', zIndex: 20, cameraAffected: false });
  const sprite = adapter.createSprite({ x: 110, y: 100, width: 40, height: 40 }, { type: 'sprite', id: 'world', props: {} });
  const control = adapter.createUI('button', { x: 10, y: 10, width: 40, height: 40, label: 'Overlay', onPress() {} },
    { type: 'button', id: 'overlay', props: {} });
  adapter.addChild(gameplay, sprite);
  adapter.addChild(overlay, control);
  adapter.setCamera({ x: 100, y: 90 });
  assert.equal(adapter.hitTest(20, 20)?.id, 'overlay');
  adapter.updateLayer(overlay, { name: 'ui', visible: false });
  assert.equal(adapter.hitTest(20, 20)?.id, 'world');
  adapter.updateLayer(gameplay, { name: 'gameplay', alpha: 0 });
  assert.equal(adapter.hitTest(20, 20), null);
});

test('ordinary scene updates preserve the canvas bitmap; actual size changes resize it', t => {
  const ui = setup(t);
  const adapter = new CanvasAdapter();
  adapter.initialize(ui.canvas, 600, 400);
  t.after(() => adapter.destroy());
  const scene = adapter.createScene({ width: 600, height: 400 });
  let width = 600;
  let height = 400;
  let resets = 0;
  Object.defineProperties(ui.canvas, {
    width: { get: () => width, set: value => { width = value; resets++; } },
    height: { get: () => height, set: value => { height = value; resets++; } },
  });
  adapter.updateScene(scene, { width: 600, height: 400, backgroundColor: '#123' });
  assert.equal(resets, 0, 'state and clock updates must not clear the bitmap between animation frames');
  adapter.updateScene(scene, { width: 700, height: 500 });
  assert.equal(ui.canvas.width, 700);
  assert.equal(ui.canvas.height, 500);
  assert.equal(resets, 2);
});
