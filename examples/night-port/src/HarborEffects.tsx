import { Sprite } from 'react-game';
import body from './assets/world/crew-body.svg';
import leg from './assets/world/crew-leg.svg';
import arm from './assets/world/crew-arm.svg';
import hammer from './assets/world/hammer.svg';
import materialCrate from './assets/world/material-crate.svg';
import cargoCrate from './assets/world/cargo-crate.svg';
import ripple from './assets/world/ripple.svg';

export const clamp = (value: number) => Math.max(0, Math.min(1, value));
export const ease = (value: number) => value * value * (3 - 2 * value);

export interface WorldPoint { x: number; y: number }

/** A visual route only; arriving at a waypoint never changes game state. */
export function pathPosition(points: readonly WorldPoint[], progress: number): WorldPoint {
  const lengths = points.slice(1).map((point, index) => Math.hypot(point.x - points[index].x, point.y - points[index].y));
  let distance = clamp(progress) * lengths.reduce((sum, length) => sum + length, 0);
  for (let index = 0; index < lengths.length; index++) {
    const length = lengths[index];
    if (distance <= length) {
      const t = length === 0 ? 0 : distance / length;
      return {
        x: points[index].x + (points[index + 1].x - points[index].x) * t,
        y: points[index].y + (points[index + 1].y - points[index].y) * t,
      };
    }
    distance -= length;
  }
  return points[points.length - 1];
}

interface CrewMemberProps {
  x: number;
  y: number;
  scale: number;
  now: number;
  phase?: number;
  pose?: 'walk' | 'work' | 'idle';
  carrying?: 'materials' | 'cargo';
  upgraded?: boolean;
  alpha?: number;
}

/** Feet are the anchor. Separate limbs make walking and packing visible at game scale. */
export function CrewMember({ x, y, scale, now, phase = 0, pose = 'idle', carrying,
  upgraded = false, alpha = 1 }: CrewMemberProps) {
  const p = scale * 1.18;
  const walking = pose === 'walk';
  const working = pose === 'work';
  const gait = Math.sin(now / 125 + phase);
  const swing = Math.sin(now / (upgraded ? 100 : 155) + phase);
  const bounce = walking ? Math.abs(gait) * 1.5 * p : working ? Math.abs(swing) * 0.8 * p : Math.sin(now / 1000 + phase) * 0.3 * p;
  const lean = working ? (2 + swing) * p : 0;
  const rightArm = working ? -50 - swing * 27 : carrying ? -30 : walking ? -gait * 22 : -7;

  return <>
    <Sprite texture={ripple} x={x - 24 * p} y={y - 4 * p} width={48 * p} height={12 * p} alpha={alpha * 0.12} />
    <Sprite texture={leg} x={x - 13 * p} y={y - 28 * p}
      width={16 * p} height={29 * p} rotation={walking ? gait * 24 : -4} alpha={alpha} />
    <Sprite texture={leg} x={x + 1 * p} y={y - 28 * p}
      width={16 * p} height={29 * p} rotation={walking ? -gait * 24 : 3} alpha={alpha} />
    <Sprite texture={arm} x={x - 25 * p + lean} y={y - 43 * p - bounce}
      width={15 * p} height={31 * p} rotation={carrying ? 35 : walking ? gait * 22 : working ? 17 : 8} alpha={alpha} />
    <Sprite texture={body} x={x - 22 * p + lean} y={y - 67 * p - bounce}
      width={44 * p} height={48 * p} rotation={working ? swing * 2 : 0} alpha={alpha} />
    <Sprite texture={arm} x={x + 13 * p + lean} y={y - 44 * p - bounce}
      width={15 * p} height={31 * p} rotation={rightArm} alpha={alpha} />
    {working && <Sprite texture={hammer} x={x + 4 * p + lean} y={y - 73 * p - bounce}
      width={64 * p} height={64 * p} rotation={-25 + swing * 45} alpha={alpha} />}
    {carrying && <Sprite texture={carrying === 'materials' ? materialCrate : cargoCrate}
      x={x - 19 * p + lean} y={y - 49 * p - bounce}
      width={43 * p} height={43 * p} alpha={alpha} />}
  </>;
}
