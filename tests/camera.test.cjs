const assert = require('node:assert/strict');
const { test } = require('node:test');
const packagePath = require.resolve(process.env.REACT_GAME_PACKAGE || '../dist');
const React = require('node:module').createRequire(packagePath)('react');
const { render, Game, Layer, Scene, Sprite, Button, GameReconciler, getCurrentCanvas,
  getComponentAtPosition, useCamera, useGameLoop } = require(packagePath);
const h = React.createElement;

class Target {
  listeners = new Map();
  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(listener);
  }
  removeEventListener(type, listener) { this.listeners.get(type)?.delete(listener); }
  dispatch(type, data = {}) {
    const event = { button: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true,
      preventDefault() {}, ...data };
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
  }
  count() { return [...this.listeners.values()].reduce((sum, set) => sum + set.size, 0); }
}

function harness(t) {
  const previous = { window: global.window, requestAnimationFrame: global.requestAnimationFrame,
    cancelAnimationFrame: global.cancelAnimationFrame };
  const frames = new Map();
  let frameId = 0;
  let time = 0;
  global.window = new Target();
  global.requestAnimationFrame = callback => { frames.set(frameId, callback); return frameId++; };
  global.cancelAnimationFrame = id => frames.delete(id);
  const canvas = new Target();
  canvas.width = 320;
  canvas.height = 200;
  canvas.style = { cursor: 'crosshair', touchAction: 'pan-y' };
  canvas.captures = new Set();
  canvas.setPointerCapture = id => canvas.captures.add(id);
  canvas.releasePointerCapture = id => canvas.captures.delete(id);
  canvas.hasPointerCapture = id => canvas.captures.has(id);
  let rect = { left: 40, top: 25, width: 160, height: 100 };
  canvas.getBoundingClientRect = () => rect;
  const draws = [];
  const stack = [];
  let offset = { x: 0, y: 0 };
  const ctx = {
    canvas, globalAlpha: 1,
    save() { stack.push({ offset: { ...offset }, fillStyle: this.fillStyle, globalAlpha: this.globalAlpha }); },
    restore() {
      const saved = stack.pop();
      assert.ok(saved, 'native canvas save/restore stays balanced');
      offset = saved.offset;
      this.fillStyle = saved.fillStyle;
      this.globalAlpha = saved.globalAlpha;
    },
    translate(x, y) { assert.ok(Number.isFinite(x) && Number.isFinite(y)); offset.x += x; offset.y += y; },
    clearRect() {}, beginPath() {}, closePath() {}, arcTo() {}, moveTo() {}, rect() {}, clip() {},
    rotate() {}, drawImage() {}, fill() {}, stroke() {},
    fillRect(x, y, width, height) { draws.push({ kind: 'rect', x: x + offset.x, y: y + offset.y, width, height }); },
    fillText(text, x, y) { draws.push({ kind: 'text', text, x: x + offset.x, y: y + offset.y }); },
    measureText: text => ({ width: text.length * 8 }),
  };
  canvas.getContext = () => ctx;
  const roots = [];
  let camera;
  function Probe({ children }) { camera = useCamera(); return children; }
  t.after(() => {
    roots.forEach(root => root.unmount());
    GameReconciler.flushPassiveEffects();
    Object.assign(global, previous);
  });
  const api = {
    canvas, frames, draws,
    get camera() { return camera; },
    position() { return { x: camera.x, y: camera.y }; },
    flush() { GameReconciler.flushPassiveEffects(); },
    mount(children, options = {}) {
      const element = child => h(Probe, null, child);
      const root = render(element(children), canvas, { autoLayers: false, ...options });
      roots.push(root);
      this.flush();
      return { update: child => { root.update(element(child)); this.flush(); }, unmount: () => root.unmount() };
    },
    mountDirect(element, options) {
      const root = render(element, canvas, options);
      roots.push(root);
      this.flush();
      return root;
    },
    step() {
      draws.length = 0;
      time += 40;
      const pending = [...frames.values()];
      frames.clear();
      pending.forEach(callback => callback(time));
      this.flush();
      assert.equal(stack.length, 0);
      for (const draw of draws) assert.ok(Number.isFinite(draw.x) && Number.isFinite(draw.y));
    },
    pointer(type, x, y, extra = {}) {
      canvas.dispatch(type, { clientX: rect.left + x * rect.width / canvas.width,
        clientY: rect.top + y * rect.height / canvas.height, ...extra });
      this.flush();
    },
    tap(x, y, extra = {}) { this.pointer('pointerdown', x, y, extra); this.pointer('pointerup', x, y, extra); },
    drag(from, to, extra = {}) {
      this.pointer('pointerdown', ...from, extra);
      this.pointer('pointermove', ...to, extra);
      this.pointer('pointerup', ...to, extra);
    },
    setRect(value) { rect = { ...rect, ...value }; },
  };
  return api;
}

function world({ width = 320, height = 200, onWorld = () => {}, onUI = () => {}, shield = false, showWorldButton = true } = {}) {
  return h(React.Fragment, null,
    h(Layer, { name: 'gameplay' }, h(Scene, { width, height, backgroundColor: 'transparent' },
      showWorldButton && h(Button, { x: 320, y: 160, width: 80, height: 40, label: 'World', onPress: onWorld }),
      h(Sprite, { x: 440, y: 160, width: 20, height: 20 }))),
    h(Layer, { name: 'ui' }, h(Scene, { width, height, backgroundColor: 'transparent' },
      h(Button, { x: 15, y: 15, width: 75, height: 30, label: 'UI', onPress: onUI }),
      shield && h(Button, { x: 100, y: 0, width: 120, height: 40, label: '', disabled: true, onPress: onUI }))));
}

test('public render provides camera state; explicit sibling layers transform native draw and hits exactly once', t => {
  const app = harness(t);
  const calls = [];
  const root = app.mount(world({ onWorld: () => calls.push('world'), onUI: () => calls.push('ui') }),
    { camera: { x: 200, y: 100 } });
  assert.deepEqual(app.position(), { x: 200, y: 100 });
  assert.equal(app.camera.dragEnabled, false);
  app.step();
  assert.deepEqual(app.draws.filter(draw => draw.kind === 'text'), [
    { kind: 'text', text: 'World', x: 160, y: 80 },
    { kind: 'text', text: 'UI', x: 52.5, y: 30 },
  ]);
  assert.deepEqual(app.draws.filter(draw => draw.kind === 'rect'), [
    { kind: 'rect', x: 240, y: 60, width: 20, height: 20 },
  ]);
  assert.equal(getComponentAtPosition(130, 70)?.props.label, 'World');
  assert.equal(getComponentAtPosition(245, 65)?.type, 'sprite');
  app.tap(130, 70);
  app.tap(30, 25);
  assert.deepEqual(calls, ['world', 'ui']);
  app.camera.moveCamera(40, 20);
  assert.equal(getComponentAtPosition(95, 55)?.props.label, 'World', 'native hit coordinates update before a passive effect or frame');
  app.flush();
  app.step();
  assert.deepEqual(app.position(), { x: 240, y: 120 });
  assert.deepEqual(app.draws.filter(draw => draw.kind === 'text').map(({ text, x, y }) => [text, x, y]),
    [['World', 120, 60], ['UI', 52.5, 30]]);
  assert.equal(getComponentAtPosition(95, 55)?.props.label, 'World');
  assert.equal(getComponentAtPosition(245, 65), null, 'old sprite screen position is no longer hittable');
  root.update(h(Layer, { name: 'ui' }, h(Scene, { width: 320, height: 200 },
    h(Button, { x: 15, y: 15, width: 75, height: 30, label: 'Recovery', onPress() {} }))));
  app.step();
  assert.deepEqual(app.draws.filter(draw => draw.kind === 'text').map(draw => draw.text), ['Recovery']);
  assert.deepEqual(app.position(), { x: 240, y: 120 }, 'switching world/recovery content preserves camera');
  assert.equal(getComponentAtPosition(95, 55), null, 'removed world leaves no hit targets');
});

test('default auto layers still synchronize camera for custom root components', t => {
  const app = harness(t);
  app.mount(h(Scene, null, h(Sprite, { x: 70, y: 50, width: 20, height: 20 })),
    { autoLayers: true, camera: { x: 30, y: 20 } });
  app.step();
  assert.deepEqual(app.draws.filter(draw => draw.kind === 'rect'), [
    { kind: 'rect', x: 40, y: 30, width: 20, height: 20 },
  ]);
  assert.equal(getComponentAtPosition(45, 35)?.type, 'sprite');
});

test('render(Game) shares one camera and loop while a Scene background continues to fill the viewport', t => {
  const app = harness(t);
  let camera;
  let ticks = 0;
  function Probe() {
    camera = useCamera();
    useGameLoop(() => ticks++);
    return h(Sprite, { x: 160, y: 110, width: 20, height: 20 });
  }
  const root = app.mountDirect(h(Game, { width: 320, height: 200,
    worldWidth: 960, worldHeight: 640, cameraX: 100, cameraY: 50 },
  h(Scene, { backgroundColor: '#123' }, h(Probe))));
  assert.deepEqual({ x: camera.x, y: camera.y }, { x: 100, y: 50 });
  assert.deepEqual(camera.bounds, { minX: 0, minY: 0, maxX: 640, maxY: 440 });
  assert.equal(app.frames.size, 1, 'Game uses the render root frame loop');
  app.step();
  assert.equal(ticks, 1);
  assert.deepEqual(app.draws, [
    { kind: 'rect', x: 0, y: 0, width: 320, height: 200 },
    { kind: 'rect', x: 60, y: 60, width: 20, height: 20 },
  ]);
  camera.moveCamera(20, 10);
  app.flush();
  app.step();
  assert.equal(ticks, 2);
  assert.deepEqual(app.draws, [
    { kind: 'rect', x: 0, y: 0, width: 320, height: 200 },
    { kind: 'rect', x: 40, y: 50, width: 20, height: 20 },
  ]);
  assert.equal(getComponentAtPosition(45, 55)?.type, 'sprite');
  root.unmount();
  assert.equal(app.frames.size, 0);
  assert.equal(app.canvas.count(), 0);
});

test('mouse and touch pan empty world in logical pixels with independent CSS axis scales', t => {
  const app = harness(t);
  app.mount(world(), { camera: { x: 200, y: 100 } });
  app.drag([280, 180], [220, 140]);
  assert.deepEqual(app.position(), { x: 200, y: 100 }, 'panning is opt-in');
  app.camera.setDragEnabled(true);
  app.flush();
  app.setRect({ width: 160, height: 200 });
  for (const pointerType of ['mouse', 'touch']) {
    app.camera.setCamera(200, 100);
    app.flush();
    app.pointer('pointerdown', 280, 180, { pointerType });
    app.pointer('pointermove', 274, 184, { pointerType });
    assert.deepEqual(app.position(), { x: 200, y: 100 }, 'sub-threshold jitter does not pan');
    assert.equal(app.camera.isDragging, false);
    app.pointer('pointermove', 220, 140, { pointerType });
    assert.deepEqual(app.position(), { x: 260, y: 140 });
    assert.equal(app.camera.isDragging, true);
    assert.equal(app.canvas.captures.size, 1);
    app.pointer('pointerup', 220, 140, { pointerType });
    assert.equal(app.camera.isDragging, false);
    assert.equal(app.canvas.captures.size, 0);
  }
});

test('world buttons tap once, allow dragging, and never activate after a drag returns to its start', t => {
  const app = harness(t);
  let presses = 0;
  app.mount(world({ onWorld: () => presses++ }), { camera: { x: 200, y: 100, dragEnabled: true } });
  app.tap(130, 70);
  assert.equal(presses, 1);
  for (const pointerType of ['mouse', 'touch']) {
    app.camera.setCamera(200, 100);
    app.flush();
    app.pointer('pointerdown', 130, 70, { pointerType });
    app.pointer('pointermove', 190, 100, { pointerType });
    assert.deepEqual(app.position(), { x: 140, y: 70 });
    app.pointer('pointermove', 130, 70, { pointerType });
    app.pointer('pointerup', 130, 70, { pointerType });
    app.pointer('pointerup', 130, 70, { pointerType });
    assert.equal(presses, 1, 'dragging cancels the world action even when release is over it');
    assert.equal(app.camera.isDragging, false);
  }
  app.tap(130, 70);
  assert.equal(presses, 2, 'the next independent tap still works');
});

test('fixed UI and disabled shields block pan starts while a world drag continues across them', t => {
  const app = harness(t);
  let uiPresses = 0;
  app.mount(world({ shield: true, onUI: () => uiPresses++ }),
    { camera: { x: 200, y: 100, dragEnabled: true } });
  app.tap(30, 25);
  assert.equal(uiPresses, 1);
  app.drag([30, 25], [290, 170]);
  app.drag([130, 20], [290, 170]);
  assert.deepEqual(app.position(), { x: 200, y: 100 });
  assert.equal(uiPresses, 1);
  app.pointer('pointerdown', 280, 180);
  app.pointer('pointermove', 130, 20);
  assert.deepEqual(app.position(), { x: 350, y: 260 });
  assert.equal(app.camera.isDragging, true);
  app.pointer('pointerup', 130, 20);
  assert.equal(uiPresses, 1, 'crossing a shield does not deliver its click');
});

test('removing the clicked world button during a pan does not end the captured camera gesture', t => {
  const app = harness(t);
  let presses = 0;
  const root = app.mount(world({ onWorld: () => presses++ }),
    { camera: { x: 200, y: 100, dragEnabled: true } });
  app.pointer('pointerdown', 130, 70);
  app.pointer('pointermove', 190, 100);
  assert.equal(app.camera.isDragging, true);
  root.update(world({ showWorldButton: false }));
  assert.equal(app.camera.isDragging, true, 'changing the selected region may remove the original label');
  app.pointer('pointermove', 210, 110);
  assert.deepEqual(app.position(), { x: 120, y: 60 });
  app.pointer('pointerup', 210, 110);
  assert.equal(app.camera.isDragging, false);
  assert.equal(app.canvas.captures.size, 0);
  assert.equal(presses, 0);
});

test('bounds clamp setters and drag; resizing updates logical input scale without replacing the camera', t => {
  const app = harness(t);
  const root = app.mount(world(), { camera: { x: 900, y: -100, dragEnabled: true,
    bounds: { minX: -20, minY: 0, maxX: 400, maxY: 200 } } });
  assert.deepEqual(app.position(), { x: 400, y: 0 });
  app.camera.moveCamera(-1000, 1000);
  app.flush();
  assert.deepEqual(app.position(), { x: -20, y: 200 });
  app.camera.setBounds({ minX: 0, minY: 0, maxX: 50, maxY: 40 });
  app.flush();
  assert.deepEqual(app.position(), { x: 0, y: 40 });
  app.drag([280, 180], [200, 120]);
  assert.deepEqual(app.position(), { x: 50, y: 40 });
  app.camera.setBounds(null);
  app.camera.setCamera(200, 100);
  app.flush();
  root.update(world({ width: 640, height: 300 }));
  assert.equal(app.canvas.width, 640);
  assert.equal(app.canvas.height, 300);
  assert.deepEqual(app.position(), { x: 200, y: 100 });
  app.setRect({ width: 320, height: 100 });
  app.drag([500, 240], [420, 180]);
  assert.deepEqual(app.position(), { x: 280, y: 160 });
  app.camera.setBounds({ minX: 0, minY: 0, maxX: 0, maxY: 0 });
  app.flush();
  assert.deepEqual(app.position(), { x: 0, y: 0 }, 'a world no larger than its viewport stays fixed');
});

test('invalid camera commands throw before changing state or native drawing', t => {
  const app = harness(t);
  app.mount(world(), { camera: { x: 200, y: 100 } });
  for (const command of [
    () => app.camera.setCamera(NaN, 10),
    () => app.camera.setCamera(10, Infinity),
    () => app.camera.moveCamera(-Infinity, 1),
    () => app.camera.moveCamera(1, NaN),
    () => app.camera.setBounds({ minX: 10, minY: 0, maxX: 5, maxY: 20 }),
    () => app.camera.setBounds({ minX: 0, minY: 0, maxX: Infinity, maxY: 20 }),
  ]) {
    assert.throws(command, RangeError);
    app.flush();
    assert.deepEqual(app.position(), { x: 200, y: 100 });
    app.step();
    assert.equal(getComponentAtPosition(130, 70)?.props.label, 'World');
  }
});

test('captured pan release outside, cancellation, lost capture and blur never activate or leave a gesture stuck', t => {
  const app = harness(t);
  let presses = 0;
  app.mount(world({ onWorld: () => presses++ }), { camera: { x: 200, y: 100, dragEnabled: true } });
  for (const end of ['outside', 'pointercancel', 'lostpointercapture', 'blur']) {
    app.camera.setCamera(200, 100);
    app.flush();
    app.pointer('pointerdown', 130, 70, { pointerType: 'touch' });
    app.pointer('pointermove', 190, 100, { pointerType: 'touch' });
    assert.equal(app.camera.isDragging, true);
    if (end === 'outside') {
      app.pointer('pointerleave', 330, 100, { pointerType: 'touch' });
      app.pointer('pointermove', 380, 120, { pointerType: 'touch' });
      assert.equal(app.camera.isDragging, true, 'capture keeps panning outside the canvas');
      app.pointer('pointerup', 380, 120, { pointerType: 'touch' });
    } else if (end === 'blur') {
      global.window.dispatch('blur');
      app.flush();
    } else app.pointer(end, 190, 100, { pointerType: 'touch' });
    assert.equal(app.camera.isDragging, false, end);
    assert.equal(app.canvas.captures.size, 0, end);
    const stopped = app.position();
    app.pointer('pointermove', 130, 70, { pointerType: 'touch' });
    app.pointer('pointerup', 130, 70, { pointerType: 'touch' });
    assert.deepEqual(app.position(), stopped, end);
    assert.equal(presses, 0, end);
  }
  app.camera.setCamera(200, 100);
  app.flush();
  app.tap(130, 70);
  assert.equal(presses, 1);
});

test('secondary pointers cannot take a gesture, and disabling drag releases an active capture without a click', t => {
  const app = harness(t);
  let presses = 0;
  app.mount(world({ onWorld: () => presses++ }), { camera: { x: 200, y: 100, dragEnabled: true } });
  app.drag([280, 180], [200, 120], { button: 2 });
  app.drag([280, 180], [200, 120], { isPrimary: false });
  assert.deepEqual(app.position(), { x: 200, y: 100 });
  app.pointer('pointerdown', 130, 70, { pointerId: 7 });
  app.pointer('pointermove', 190, 100, { pointerId: 8 });
  app.pointer('pointerup', 190, 100, { pointerId: 8 });
  assert.deepEqual(app.position(), { x: 200, y: 100 });
  app.pointer('pointermove', 190, 100, { pointerId: 7 });
  assert.equal(app.camera.isDragging, true);
  app.camera.setDragEnabled(false);
  app.flush();
  assert.equal(app.camera.isDragging, false);
  assert.equal(app.canvas.captures.size, 0);
  const stopped = app.position();
  app.pointer('pointermove', 130, 70, { pointerId: 7 });
  app.pointer('pointerup', 130, 70, { pointerId: 7 });
  assert.deepEqual(app.position(), stopped);
  assert.equal(presses, 0);
});

test('unmount during pan restores canvas input and releases listeners, capture and RAF before restart', t => {
  const app = harness(t);
  let oldPresses = 0;
  const root = app.mount(world({ onWorld: () => oldPresses++ }),
    { camera: { x: 200, y: 100, dragEnabled: true } });
  app.pointer('pointerdown', 130, 70);
  app.pointer('pointermove', 190, 100);
  assert.ok(app.canvas.count() > 0);
  assert.ok(global.window.count() > 0);
  assert.equal(app.frames.size, 1);
  root.unmount();
  root.unmount();
  assert.equal(app.canvas.count(), 0);
  assert.equal(global.window.count(), 0);
  assert.equal(app.frames.size, 0);
  assert.equal(app.canvas.captures.size, 0);
  assert.equal(app.canvas.style.cursor, 'crosshair');
  assert.equal(app.canvas.style.touchAction, 'pan-y');
  assert.equal(getCurrentCanvas(), null);
  let newPresses = 0;
  const restarted = app.mount(world({ onWorld: () => newPresses++ }));
  assert.deepEqual(app.position(), { x: 0, y: 0 });
  assert.equal(app.camera.dragEnabled, false);
  app.pointer('pointerup', 130, 70);
  app.camera.setCamera(200, 100);
  app.flush();
  app.tap(130, 70);
  assert.equal(oldPresses, 0);
  assert.equal(newPresses, 1);
  restarted.unmount();
  assert.equal(app.canvas.count(), 0);
  assert.equal(global.window.count(), 0);
  assert.equal(app.frames.size, 0);
});

test('invalid initial camera options release startup ownership and permit a valid render', t => {
  const app = harness(t);
  for (const camera of [
    { x: NaN },
    { bounds: { minX: 20, minY: 0, maxX: 10, maxY: 0 } },
  ]) {
    assert.throws(() => app.mount(world(), { camera }), RangeError);
    assert.equal(getCurrentCanvas(), null);
    assert.equal(app.canvas.count(), 0);
    assert.equal(global.window.count(), 0);
    assert.equal(app.frames.size, 0);
  }
  const valid = app.mount(world(), { camera: { x: 200, y: 100 } });
  app.step();
  assert.equal(getComponentAtPosition(130, 70)?.props.label, 'World');
  valid.unmount();
});
