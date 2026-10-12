import { Layer, render, type RenderRoot } from 'react-game';
import { NightPort } from './NightPort';
import { getScreenLayout, getViewportWidth } from './layout';

const canvas = document.createElement('canvas');
canvas.width = getViewportWidth();
canvas.height = getScreenLayout(canvas.width).height;
canvas.setAttribute('aria-label', 'Night Port: select the supplier, workshop, or east pier in the harbor to trade and prepare cargo.');
document.body.appendChild(canvas);

let root: RenderRoot | undefined;
let currentWidth = canvas.width;
function screen() {
  return <Layer name="ui"><NightPort width={currentWidth} /></Layer>;
}
function resize() {
  const width = getViewportWidth();
  if (width !== currentWidth) {
    currentWidth = width;
    root?.update(screen());
  }
}
function mount() {
  if (root) return;
  currentWidth = getViewportWidth();
  root = render(screen(), canvas);
  window.addEventListener('resize', resize);
}
mount();

window.addEventListener('pagehide', () => {
  window.removeEventListener('resize', resize);
  root?.unmount();
  root = undefined;
});
// A back/forward-cache return starts a fresh session until saving is introduced.
window.addEventListener('pageshow', mount);
