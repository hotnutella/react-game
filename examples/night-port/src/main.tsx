import { render, type RenderRoot } from 'react-game';
import { NightPort } from './NightPort';
import { HarborAssetGate } from './HarborAssetGate';
import { NIGHT_PORT_CONFIG, WORKSHOP_CONFIG } from './game';
import { getViewportSize } from './layout';
import { BUILD_ID } from './build-info';

const content = new URLSearchParams(window.location.search).get('variant') === 'workshop'
  ? WORKSHOP_CONFIG : NIGHT_PORT_CONFIG;
document.title = content.title;

const canvas = document.createElement('canvas');
let viewport = getViewportSize();
canvas.width = viewport.width;
canvas.height = viewport.height;
canvas.setAttribute('aria-label', `${content.title}: drag the harbor to explore; tap supplies, benches, the courier, or boats to interact.`);
document.body.appendChild(canvas);

let root: RenderRoot | undefined;
function screen() {
  return <HarborAssetGate title={content.title} width={viewport.width} height={viewport.height}>
    <NightPort content={content} width={viewport.width} height={viewport.height} />
  </HarborAssetGate>;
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
  root = render(screen(), canvas, {
    autoLayers: false,
    diagnostics: {
      projectId: 'night-port', buildId: BUILD_ID, buildStatusUrl: './__react_game__/build-state.json',
      performance: { sampleCapacity: 300 },
    },
  });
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
