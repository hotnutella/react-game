import { render, type RenderRoot } from 'react-game';
import { NightPort, VIEWPORT } from './NightPort';

const canvas = document.createElement('canvas');
canvas.width = VIEWPORT.width;
canvas.height = VIEWPORT.height;
canvas.setAttribute('role', 'img');
canvas.setAttribute('aria-label', 'Night Port: a boat by the docks in the opening scene');
document.body.appendChild(canvas);

let root: RenderRoot | undefined;
function mount() {
  if (!root) root = render(<NightPort />, canvas);
}
mount();

window.addEventListener('pagehide', () => {
  root?.unmount();
  root = undefined;
});
// Restore the renderer when a browser returns this page from its back/forward cache.
window.addEventListener('pageshow', mount);
