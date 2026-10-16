import { render, type RenderRoot } from 'react-game';
import { SignalGarden } from './Game';

function viewportSize() {
  const width = Math.max(1, document.documentElement.clientWidth);
  return { width, height: Math.max(width < 600 ? 650 : 710, window.innerHeight) };
}

const canvas = document.createElement('canvas');
canvas.setAttribute('aria-label', 'Signal Garden. Send a pulse to light six flowers, or start over.');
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
  root = render(screen(), canvas);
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
