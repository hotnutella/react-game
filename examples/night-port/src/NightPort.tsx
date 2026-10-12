import { useState } from 'react';
import { Scene, Sprite, useGameLoop } from 'react-game';
import harbor from './assets/harbor.svg';
import boat from './assets/boat.svg';

export const VIEWPORT = { width: 960, height: 640 };

// A small boot scene exercises assets, React state and the public game loop.
// The economy and reusable UI components belong to the next development stage.
export function NightPort() {
  const [elapsed, setElapsed] = useState(0);
  useGameLoop((deltaTime) => setElapsed((time) => time + deltaTime));

  return (
    <Scene {...VIEWPORT} backgroundColor="#07151d">
      <Sprite texture={harbor} {...VIEWPORT} />
      <Sprite
        texture={boat}
        x={385 + Math.sin(elapsed * 0.35) * 110}
        y={432 + Math.sin(elapsed * 1.1) * 3}
        width={176}
        height={72}
      />
    </Scene>
  );
}
