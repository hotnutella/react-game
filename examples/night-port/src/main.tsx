import { Layer, render, type RenderRoot } from 'react-game';
import { NightPort } from './NightPort';
import { getViewportSize } from './layout';

const canvas = document.createElement('canvas');
let viewport = getViewportSize();
canvas.width = viewport.width;
canvas.height = viewport.height;
canvas.setAttribute('aria-label', 'Night Port: tap supplies, packing benches, the courier, or boats in the harbor.');
document.body.appendChild(canvas);

let root: RenderRoot | undefined;
function screen() {
  return <Layer name="ui"><NightPort width={viewport.width} height={viewport.height} /></Layer>;
}
function resize() {
  const next = getViewportSize();
  if (next.width !== viewport.width || next.height !== viewport.height) {
    viewport = next;
    root?.update(screen());
  }
}
function mount() {
  if (root) return;
  viewport = getViewportSize();
  root = render(screen(), canvas);
  window.addEventListener('resize', resize);
}
mount();

window.addEventListener('pagehide', () => {
  window.removeEventListener('resize', resize);
  root?.unmount();
  root = undefined;
});
// A back/forward-cache return restores the last committed local save.
window.addEventListener('pageshow', mount);
