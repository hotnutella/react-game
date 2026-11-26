import { render, type RenderRoot } from 'react-game';
import { SignalGarden } from './Game';
import { gardenRecipeConfig } from './garden.config';

declare const __REACT_GAME_BUILD_ID__: string;
declare const __REACT_GAME_PROJECT_ID__: string;

function viewportSize() {
  const width = Math.max(1, document.documentElement.clientWidth);
  return { width, height: Math.max(width < 600 ? 650 : 710, window.innerHeight) };
}

const canvas = document.createElement('canvas');
canvas.setAttribute('aria-label', gardenRecipeConfig.chargeCapacity === null
  ? gardenRecipeConfig.goal === 6
    ? 'Signal Garden. Send a pulse to light six flowers, or start over.'
    : `Signal Garden. Send a pulse to light ${gardenRecipeConfig.goal} ${gardenRecipeConfig.goal === 1 ? 'flower' : 'flowers'}, or start over.`
  : `Signal Garden. Spend light charges to wake ${gardenRecipeConfig.goal} ${gardenRecipeConfig.goal === 1 ? 'flower' : 'flowers'}. Gather light to refill, or start over.`);
document.body.appendChild(canvas);

let viewport = viewportSize();
let root: RenderRoot | undefined;

function screen() {
  return <SignalGarden width={viewport.width} height={viewport.height} />;
}

function resize() {
  const next = viewportSize();
  if (next.width === viewport.width && next.height === viewport.height) return;
  viewport = next;
  root?.update(screen());
}

function mount() {
  if (root) return;
  viewport = viewportSize();
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  root = render(screen(), canvas, { diagnostics: {
    projectId: __REACT_GAME_PROJECT_ID__,
    buildId: __REACT_GAME_BUILD_ID__,
    buildStatusUrl: './__react_game__/build-state.json',
    performance: true,
  } });
  window.addEventListener('resize', resize);
}

function unmount() {
  window.removeEventListener('resize', resize);
  root?.unmount();
  root = undefined;
}

mount();
window.addEventListener('pagehide', unmount);
// A back/forward-cache return starts a fresh, fully mounted round.
window.addEventListener('pageshow', mount);
