import { Button, Panel, Sprite, Text } from 'react-game';
import harbor from './assets/harbor-world.png';
import materialCrate from './assets/world/material-crate.svg';
import cargoCrate from './assets/world/cargo-crate.svg';
import worker from './assets/world/worker.svg';
import smoke from './assets/world/smoke.svg';
import workLight from './assets/world/work-light.svg';
import ripple from './assets/world/ripple.svg';
import deliveryBoat from './assets/world/delivery-boat.svg';
import { NIGHT_PORT_CONFIG as content, type GameState } from './game';
import { LOCATIONS, type HarborLocation, type ScreenLayout, type WorldEvents } from './layout';

export interface HarborWorldProps {
  layout: ScreenLayout;
  state: GameState;
  now: number;
  selected: HarborLocation;
  onSelect: (id: HarborLocation) => void;
  onCollect: () => void;
  events: WorldEvents;
  worldX: number;
}

const clamp = (value: number) => Math.max(0, Math.min(1, value));
const ease = (value: number) => value * value * (3 - 2 * value);
const transparent = { label: '', fill: 'transparent', hoverFill: 'transparent',
  pressedFill: 'transparent', borderWidth: 0, alpha: 1 };

const hitRegions: Record<HarborLocation, { x: number; y: number; width: number; height: number }> = {
  supplier: { x: 70, y: 265, width: 420, height: 310 },
  workshop: { x: 520, y: 75, width: 490, height: 475 },
  delivery: { x: 1060, y: 365, width: 460, height: 325 },
};

/** World decoration follows the same clock as production; it never changes resources. */
export function HarborWorld({ layout, state, now, selected, onSelect, onCollect, events, worldX }: HarborWorldProps) {
  const scale = layout.artWidth / 1536;
  const propScale = Math.max(0.58, scale);
  const workerScale = Math.max(0.65, scale);
  const px = (x: number) => worldX + x * scale;
  const py = (y: number) => layout.worldY + y * scale;
  const eventAge = (kind: keyof WorldEvents) => events[kind]
    ? Math.max(0, now - events[kind]!.startedAt) : Infinity;
  const purchaseAge = eventAge('purchase');
  const collectAge = eventAge('collect');
  const deliveryAge = eventAge('delivery');
  const purchasing = purchaseAge < 1800;
  const collecting = collectAge < 1300;
  const delivering = deliveryAge < 5000;
  const starting = eventAge('start') < 1600;
  const ready = state.jobs.some(job => now >= job.completesAt);
  const working = state.jobs.some(job => now < job.completesAt);
  const recommended: HarborLocation = state.goods > 0 ? 'delivery'
    : state.jobs.length > 0 || state.materials >= content.recipe.materialCost ? 'workshop' : 'supplier';
  const pulse = (Math.sin(now / 450) + 1) / 2;
  const cargoSize = 64 * propScale;
  const purchaseProgress = ease(clamp(purchaseAge / 1800));
  const purchaseX = 330 + (715 - 330) * purchaseProgress;
  const purchaseY = 465 + 55 * purchaseProgress;
  const deliveryProgress = clamp((deliveryAge - 300) / 3650);
  const boatTravel = delivering && deliveryAge < 4100 ? deliveryProgress * deliveryProgress * (layout.artWidth * 0.48 + 220) : 0;
  const boatAlpha = delivering && deliveryAge >= 4100 ? clamp((deliveryAge - 4400) / 600) : 1;
  const boatWidth = 220 * Math.max(0.7, scale);
  const boatHeight = boatWidth / 2;
  const boatX = px(1250) - boatWidth / 2 + boatTravel;
  const boatY = py(680) - boatHeight / 2 + Math.sin(now / 1100) * 2;
  const nextJob = state.jobs.filter(job => job.completesAt > now).sort((a, b) => a.completesAt - b.completesAt)[0];
  const secondsLeft = nextJob ? Math.ceil((nextJob.completesAt - now) / 1000) : 0;
  const locationIds = Object.keys(LOCATIONS) as HarborLocation[];

  return <>
    <Sprite texture={harbor} x={worldX} y={layout.worldY} width={layout.artWidth} height={layout.worldHeight} />

    <Sprite texture={ripple} x={boatX - 8} y={boatY + boatHeight * 0.65}
      width={boatWidth * 1.1} height={boatHeight * 0.42} alpha={0.5 * boatAlpha} />
    <Sprite texture={deliveryBoat} x={boatX} y={boatY} width={boatWidth} height={boatHeight}
      rotation={Math.sin(now / 1900) * 0.6} alpha={boatAlpha} />

    {Array.from({ length: Math.min(6, state.materials) }, (_, index) => {
      const row = Math.floor(index / 3);
      return <Sprite key={`material-${index}`} texture={materialCrate}
        x={px(652 + (index % 3) * 39 + row * 17) - cargoSize / 2}
        y={py(482 + row * 31) - cargoSize} width={cargoSize} height={cargoSize} />;
    })}
    {Array.from({ length: Math.min(3, state.goods) }, (_, index) =>
      <Sprite key={`cargo-${index}`} texture={cargoCrate} x={px(1100 + index * 37) - cargoSize / 2}
        y={py(471 + index * 11) - cargoSize} width={cargoSize} height={cargoSize} />)}

    {working && <>
      <Sprite texture={workLight} x={px(805) - 92 * scale} y={py(340) - 82 * scale}
        width={184 * scale} height={164 * scale} alpha={0.55 + Math.sin(now / 140) * 0.09} />
      <Sprite texture={smoke} x={px(635) - 29 * scale + Math.sin(now / 2000) * 5 * scale}
        y={layout.worldY + (3 + Math.sin(now / 1500) * 3) * scale}
        width={58 * scale} height={92 * scale} alpha={0.55 + Math.sin(now / 1050) * 0.1} />
    </>}
    {!purchasing && <Sprite texture={worker}
      x={px(790) - 20 * workerScale + (working ? Math.sin(now / 170) * 1.8 : Math.sin(now / 2000) * 0.3)}
      y={py(380) - 64 * workerScale + (working ? Math.abs(Math.sin(now / 170)) * 1.8 : 0)}
      width={40 * workerScale} height={64 * workerScale}
      rotation={working ? Math.sin(now / 170) * (starting ? 5 : 2.5) : 0} />}

    {purchasing && <>
      <Sprite texture={worker} x={px(purchaseX) - 23 * workerScale}
        y={py(purchaseY) - 64 * workerScale + Math.sin(now / 90) * 1.2}
        width={40 * workerScale} height={64 * workerScale} rotation={Math.sin(now / 140) * 3} />
      <Sprite texture={materialCrate} x={px(purchaseX) - cargoSize / 2 + 12 * propScale}
        y={py(purchaseY) - cargoSize - 12 * propScale + Math.sin(now / 90) * 1.2}
        width={cargoSize} height={cargoSize} />
    </>}

    {ready && <>
      <Sprite texture={workLight} x={px(850) - 80 * propScale} y={py(510) - 90 * propScale}
        width={160 * propScale} height={160 * propScale} alpha={0.7 + pulse * 0.3} />
      <Sprite texture={ripple} x={px(850) - 60 * propScale} y={py(520) - 18 * propScale}
        width={120 * propScale} height={37 * propScale} alpha={0.6 + pulse * 0.4} />
      <Sprite texture={cargoCrate} x={px(850) - cargoSize / 2}
        y={py(520) - cargoSize - Math.sin(now / 550) * 2} width={cargoSize} height={cargoSize} />
    </>}
    {collecting && <Sprite texture={cargoCrate} x={px(850) - cargoSize / 2}
      y={py(520) - cargoSize - ease(clamp(collectAge / 1300)) * 70 * propScale}
      width={cargoSize} height={cargoSize} alpha={1 - clamp(collectAge / 1300)} />}

    {locationIds.map(id => {
      const region = hitRegions[id];
      return <Button key={`location-hit-${id}`} {...transparent}
        x={px(region.x)} y={py(region.y)} width={region.width * scale} height={region.height * scale}
        onPress={() => onSelect(id)} />;
    })}

    {locationIds.map(id => {
      const location = LOCATIONS[id];
      const x = worldX + location.x * layout.artWidth;
      const y = layout.worldY + location.y * layout.worldHeight;
      if (x < 20 || x > layout.width - 20) return null;
      const active = selected === id;
      const next = recommended === id;
      const labelWidth = id === 'delivery' ? 118 : 94;
      const labelX = Math.max(6, Math.min(layout.width - labelWidth - 6, x - labelWidth / 2));
      const pinColor = active ? '#c7eed6' : '#e7cd99';
      return <Panel key={`pin-${id}`} x={labelX} y={y} width={labelWidth} height={51} fill="transparent">
        {(active || next) && <Panel x={x - labelX - 17 - pulse * 2} y={-5 - pulse * 2}
          width={34 + pulse * 4} height={34 + pulse * 4} radius={22}
          fill="transparent" borderColor={active ? '#b6e5c7' : '#e7cd99'}
          borderWidth={1} alpha={active ? 0.7 : 0.25 + pulse * 0.35} />}
        <Panel x={x - labelX - 12} y={0} width={24} height={24} radius={12}
          fill={active ? '#bce5cc' : '#183139'} borderColor={pinColor} alpha={0.94} />
        <Text x={x - labelX - 12} y={5} width={24} height={15} text={location.number}
          align="center" fontSize={11} fontWeight={700} color={active ? '#16332e' : pinColor} />
        <Panel x={0} y={-31} width={labelWidth} height={23} radius={11} fill="#091e28" alpha={0.84} />
        <Text x={0} y={-27} width={labelWidth} height={18} text={id === 'workshop' && working ? `${secondsLeft}s · working` : location.name}
          align="center" fontSize={12} fontWeight={600} color={active ? '#d5f2de' : '#e4e9db'} />
        <Button {...transparent} x={0} y={-34} width={labelWidth} height={62} onPress={() => onSelect(id)} />
      </Panel>;
    })}

    {ready && px(850) >= 24 && px(850) <= layout.width - 24 && <>
      <Panel x={Math.max(6, Math.min(layout.width - 118, px(850) - 56))} y={py(520) + 6}
        width={112} height={25} radius={12} fill="#14382f" borderColor="#a9d6b6" alpha={0.95} />
      <Text x={Math.max(6, Math.min(layout.width - 118, px(850) - 56))} y={py(520) + 11}
        width={112} height={17} text="Collect cargo" align="center" fontSize={12} fontWeight={700} color="#d8f3d7" />
      <Button {...transparent} x={px(850) - Math.max(48, cargoSize) / 2 - 12}
        y={py(520) - Math.max(48, cargoSize)} width={Math.max(48, cargoSize) + 24}
        height={Math.max(48, cargoSize) + 34} onPress={onCollect} />
      <Button {...transparent} x={Math.max(6, Math.min(layout.width - 118, px(850) - 56))}
        y={py(520) + 2} width={112} height={44} onPress={onCollect} />
    </>}

    {delivering && deliveryAge < 2200 && px(1250) > 24 && px(1250) < layout.width - 24 &&
      <Text x={Math.max(8, Math.min(layout.width - 148, px(1250) - 70))}
        y={py(660) - clamp(deliveryAge / 2200) * 35} width={140} height={26}
        text={`+${events.delivery?.amount ?? content.smallContract.moneyReward} credits`} align="center" fontSize={20} fontWeight={700}
        color="#f4d58e" alpha={1 - clamp((deliveryAge - 1100) / 1100)} />}
  </>;
}
