import { render, RenderRoot } from 'react-game';
import { NeonDrift } from './Game';
import { HEIGHT, WIDTH } from './config';
declare const __REACT_GAME_BUILD_ID__:string;
const canvas=document.createElement('canvas');
canvas.width=WIDTH;canvas.height=HEIGHT;canvas.tabIndex=0;
canvas.setAttribute('aria-label','Neon Drift arcade. Survive two minutes: move with WASD or arrow keys, Space to dash. On touch, use the left joystick and right dash pad. Enter starts; P pauses.');
document.body.appendChild(canvas);
let root:RenderRoot|undefined;
function mount(){if(root)return;root=render(<NeonDrift canvas={canvas}/>,canvas,{diagnostics:{projectId:'neon-drift',buildId:__REACT_GAME_BUILD_ID__,buildStatusUrl:'./__react_game__/build-state.json',performance:{sampleCapacity:300}}});}
mount();
window.addEventListener('pagehide',()=>{root?.unmount();root=undefined;});
window.addEventListener('pageshow',mount);
