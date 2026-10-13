import { Button, Panel, Sprite, Text } from 'react-game';
import harbor from './assets/harbor-world.png';
import materialCrate from './assets/world/material-crate.svg';
import cargoCrate from './assets/world/cargo-crate.svg';
import lantern from './assets/world/signal-lantern.svg';
import packingBench from './assets/world/packing-bench.png';
import benchSite from './assets/world/bench-site.svg';
import toolRack from './assets/world/tool-rack.svg';
import courierPost from './assets/world/courier-post.svg';
import smoke from './assets/world/smoke.svg';
import workLight from './assets/world/work-light.svg';
import ripple from './assets/world/ripple.svg';
import deliveryBoat from './assets/world/delivery-boat.svg';
import spark from './assets/world/spark.svg';
import gull from './assets/world/gull.svg';
import { type GameContent, type GameAction, type GameState, type ProductionJob } from './game';
import { WORLD_TARGETS, type HarborLocation, type ScreenLayout, type WorldEvents, type WorldTarget } from './layout';
import { clamp, CrewMember, ease, pathPosition } from './HarborEffects';

export interface HarborWorldProps {
  content: GameContent;
  layout: ScreenLayout;
  state: GameState;
  benchJobs: readonly (ProductionJob | undefined)[];
  now: number;
  selected: HarborLocation;
  onSelect: (id: HarborLocation) => void;
  onInspect: (target: WorldTarget) => void;
  onAct: (action: GameAction, target?: WorldTarget) => void;
  events: WorldEvents;
  cameraX: number;
  cameraY: number;
}

const transparent = {
  label: '', fill: 'transparent', hoverFill: 'transparent',
  pressedFill: 'transparent', borderWidth: 0,
};
const targets = Object.keys(WORLD_TARGETS) as WorldTarget[];
const targetNames: Record<WorldTarget, string> = {
  supplies: 'Supply stall', bench1: 'Packing bench', bench2: 'Second bench',
  tools: 'Tool chest', errand: 'Courier post', smallContract: 'Dockside boat', largeContract: 'Freighter cargo', specialContract: 'Beacon landing',
};
const regions: Record<WorldTarget, { width: number; height: number }> = {
  supplies: { width: 170, height: 124 }, bench1: { width: 175, height: 154 },
  bench2: { width: 175, height: 154 }, tools: { width: 114, height: 138 },
  errand: { width: 112, height: 130 }, smallContract: { width: 226, height: 125 },
  largeContract: { width: 145, height: 135 }, specialContract: { width: 95, height: 112 },
};

/** Animation reads the session clock and independent action events; it never grants resources. */
export function HarborWorld({ content, layout, state, benchJobs, now, selected, onSelect, onInspect,
  onAct, events, cameraX, cameraY }: HarborWorldProps) {
  const scale = layout.artWidth / 1536;
  const px = (x: number) => x * scale;
  const py = (y: number) => y * scale;
  const screenX = (x: number) => px(x) - cameraX;
  const screenY = (y: number) => py(y) - cameraY;
  const age = (kind: keyof WorldEvents) => events[kind] ? Math.max(0, now - events[kind]!.startedAt) : Infinity;
  const purchaseAge = age('purchase');
  const collectAge = age('collect');
  const deliveryAge = age('delivery');
  const toolsAge = age('tools');
  const benchAge = age('bench');
  const buying = purchaseAge < 3000;
  const collecting = collectAge < 1500;
  const delivering = deliveryAge < 6800;
  const working = benchJobs.some(job => job && now < job.completesAt);
  const pulse = (Math.sin(now / 460) + 1) / 2;
  const crateSize = 58 * scale;
  const dock = WORLD_TARGETS.smallContract;
  const departing = ease(clamp((deliveryAge - 1900) / 3400));
  const boatTravel = delivering && deliveryAge < 5400 ? departing * 610 : 0;
  const boatAlpha = !delivering || deliveryAge < 5100 ? 1 : deliveryAge < 5400
    ? clamp((5400 - deliveryAge) / 300) : clamp((deliveryAge - 5600) / 1200);
  const boatX = px(dock.x - 95 + boatTravel);
  const boatY = py(dock.y - 77 + boatTravel * 0.18) + Math.sin(now / 1100) * 2 * scale;
  const deliveredCargo = events.delivery?.cargo ?? 1;
  const deliveryTexture = events.delivery?.recipeId === 'specialty' ? lantern : cargoCrate;
  const collectTexture = events.collect?.recipeId === 'specialty' ? lantern : cargoCrate;
  const purchasePath = pathPosition([
    { x: 340, y: 494 }, { x: 490, y: 556 }, { x: 613, y: 493 }, { x: 667, y: 488 },
  ], ease(clamp(purchaseAge / 3000)));
  const collectOrigin = WORLD_TARGETS[events.collect?.target === 'bench2' ? 'bench2' : 'bench1'];
  const collectProgress = ease(clamp(collectAge / 1500));
  const errandAge = state.nextErrandAt > now
    ? content.errand.cooldownMs - (state.nextErrandAt - now) : Infinity;
  const courierAway = errandAge < 16_000;
  const courier = pathPosition([
    { x: 490, y: 606 }, { x: 480, y: 513 }, { x: 387, y: 472 },
    { x: 506, y: 548 }, { x: 636, y: 566 }, { x: 520, y: 600 }, { x: 490, y: 606 },
  ], clamp(errandAge / 16_000));
  const dockPorter = pathPosition([
    { x: 1108, y: 523 }, { x: 1198, y: 571 }, { x: 1108, y: 523 },
  ], (now % 15_000) / 15_000);
  const yardPorter = pathPosition([
    { x: 540, y: 494 }, { x: 591, y: 550 }, { x: 642, y: 567 }, { x: 591, y: 550 }, { x: 540, y: 494 },
  ], (now % 19_000) / 19_000);

  function inspect(target: WorldTarget) {
    onSelect(WORLD_TARGETS[target].location);
    onInspect(target);
  }

  function useBench(index: number) {
    const target = index === 0 ? 'bench1' : 'bench2';
    const job = benchJobs[index];
    onSelect('workshop');
    if (index === 1 && !state.upgrades.secondWorkbench) return onInspect(target);
    if (job && now >= job.completesAt) return onAct({ type: 'collectProduction', jobId: job.id }, target);
    onInspect(target);
  }

  function label(target: WorldTarget) {
    if (target === 'bench1' || target === 'bench2') {
      const job = benchJobs[target === 'bench1' ? 0 : 1];
      if (target === 'bench2' && !state.upgrades.secondWorkbench) return 'Build a second bench';
      if (job) return now >= job.completesAt ? `Collect ${job.recipeId === 'specialty' ? content.specialGoodsName.toLowerCase() : content.goodsName.toLowerCase()}`
        : `${Math.ceil((job.completesAt - now) / 1000)}s · ${job.recipeId === 'specialty' ? content.specialGoodsName.toLowerCase() : 'packing'}`;
      return 'Choose a recipe';
    }
    if (target === 'tools' && state.upgrades.tools) return 'Better tools installed';
    if (target === 'errand' && state.nextErrandAt > now) return `Courier returns in ${Math.ceil((state.nextErrandAt - now) / 1000)}s`;
    if (target === 'specialContract') return content.specialContract.name;
    return targetNames[target];
  }

  const hudHeight = layout.width < 800 ? (layout.height < 500 ? 82 : 112) : 82;
  const labelTop = hudHeight + 8;
  const labelBottom = layout.tabsY - 44;
  const worldLabels = targets.filter(target => {
    const point = WORLD_TARGETS[target];
    return selected === point.location && screenX(point.x) > 22 && screenX(point.x) < layout.width - 22
      && screenY(point.y) > 0 && screenY(point.y) < layout.height;
  }).map(target => {
    const point = WORLD_TARGETS[target];
    const text = label(target);
    const width = Math.min(layout.width - 16, Math.max(82, text.length * 6.1 + 22));
    const x = Math.max(8, Math.min(layout.width - width - 8, screenX(point.x) - width / 2));
    const desiredY = target === 'tools' ? screenY(point.y) - Math.max(48, regions.tools.height * scale) - 13
      : screenY(point.y) + (target === 'bench1' || target === 'bench2' ? 17 : 8);
    return { target, text, width, x, y: Math.max(labelTop, Math.min(labelBottom, desiredY)) };
  }).sort((left, right) => left.y - right.y);
  const overlap = (left: typeof worldLabels[number], right: typeof worldLabels[number]) =>
    left.x < right.x + right.width && right.x < left.x + left.width;
  // Keep complete 44px tap regions above world bodies and clear of the HUD, navigation, and each other.
  for (let index = 0; index < worldLabels.length; index++) {
    for (let previous = 0; previous < index; previous++) {
      if (overlap(worldLabels[index], worldLabels[previous])) {
        worldLabels[index].y = Math.max(worldLabels[index].y, worldLabels[previous].y + 48);
      }
    }
  }
  for (let index = worldLabels.length - 1; index >= 0; index--) {
    worldLabels[index].y = Math.min(worldLabels[index].y, labelBottom);
    for (let next = index + 1; next < worldLabels.length; next++) {
      if (overlap(worldLabels[index], worldLabels[next])) {
        worldLabels[index].y = Math.min(worldLabels[index].y, worldLabels[next].y - 48);
      }
    }
  }

  return <>
    <Sprite texture={harbor} x={0} y={0} width={layout.artWidth} height={layout.worldHeight} />

    {[{ x: 280, y: 704, width: 230 }, { x: 790, y: 834, width: 250 }, { x: 1244, y: 734, width: 220 },
      { x: 1410, y: 248, width: 125 }, { x: 123, y: 171, width: 170 }].map((water, index) =>
      <Sprite key={`water-${index}`} texture={ripple} x={px(water.x - water.width / 2)}
        y={py(water.y) + Math.sin(now / 1400 + index) * 3 * scale}
        width={(water.width + Math.sin(now / 2000 + index) * 14) * scale}
        height={water.width * 0.29 * scale} alpha={0.24 + Math.sin(now / 1600 + index) * 0.13} />)}

    {[{ x: 889, y: 246, size: 155 }, { x: 232, y: 395, size: 176 },
      { x: 1375, y: 387, size: 134 }, { x: 1008, y: 162, size: 96 }, { x: 350, y: 135, size: 84 }].map((light, index) =>
      <Sprite key={`lamp-${index}`} texture={workLight} x={px(light.x - light.size / 2)} y={py(light.y - light.size / 2)}
        width={light.size * scale} height={light.size * scale} alpha={0.42 + Math.sin(now / (650 + index * 100) + index) * 0.13} />)}

    <Sprite texture={smoke} x={px(598 + Math.sin(now / 1900) * 7)} y={py(-16 + Math.sin(now / 2100) * 4)}
      width={90 * scale} height={140 * scale} alpha={working ? 0.6 : 0.27} />
    <Sprite texture={smoke} x={px(608 + Math.sin(now / 2600) * 11)} y={py(-58 + (now % 4600) / 4600 * -25)}
      width={118 * scale} height={162 * scale} alpha={0.14 + (working ? 0.14 : 0)} />

    {[0, 1, 2].map(index => {
      const flight = ((now + index * 3600) % 32_000) / 32_000;
      const gullX = -180 + flight * 1980;
      const gullY = 148 + Math.sin(flight * Math.PI * 2) * 46 + index * 22;
      return <Sprite key={`gull-${index}`} texture={gull} x={px(gullX)} y={py(gullY)}
        width={32 * scale} height={(10 + Math.abs(Math.sin(now / 230 + index)) * 9) * scale}
        rotation={Math.sin(now / 1500 + index) * 6} alpha={0.38} />;
    })}

    <Sprite texture={ripple} x={boatX - 16 * scale} y={boatY + 79 * scale}
      width={251 * scale} height={65 * scale} alpha={0.45 * boatAlpha} />
    {delivering && deliveryAge > 1900 && deliveryAge < 5500 && [0, 1, 2].map(index =>
      <Sprite key={`wake-${index}`} texture={ripple} x={boatX - (90 + index * 75) * scale}
        y={boatY + (40 - index * 12) * scale} width={(190 + index * 30) * scale}
        height={50 * scale} alpha={(0.35 - index * 0.08) * (1 - clamp((deliveryAge - 4200) / 1300))} />)}
    <Sprite texture={deliveryBoat} x={boatX} y={boatY} width={228 * scale} height={114 * scale}
      rotation={Math.sin(now / 1900) * 0.7} alpha={boatAlpha} />
    {delivering && deliveryAge >= 1250 && Array.from({ length: Math.min(3, deliveredCargo) }, (_, index) =>
      <Sprite key={`loaded-cargo-${index}`} texture={deliveryTexture} x={boatX + (137 + index * 15) * scale}
        y={boatY + (26 - index * 5) * scale} width={35 * scale} height={35 * scale} alpha={boatAlpha} />)}

    <CrewMember x={px(287)} y={py(459)} scale={scale} now={now} phase={2} />
    <CrewMember x={px(yardPorter.x)} y={py(yardPorter.y)} scale={scale * 0.87} now={now} phase={1} pose="walk" />
    <CrewMember x={px(dockPorter.x)} y={py(dockPorter.y)} scale={scale * 0.85} now={now} phase={3} pose="walk"
      carrying={state.goods > 0 ? 'cargo' : undefined} />

    {Array.from({ length: 3 }, (_, index) => <Sprite key={`supplier-stock-${index}`} texture={materialCrate}
      x={px(313 + index * 26)} y={py(476 - index * 9)} width={53 * scale} height={53 * scale} />)}
    {Array.from({ length: Math.min(7, state.materials) }, (_, index) => {
      const row = Math.floor(index / 3);
      return <Sprite key={`material-${index}`} texture={materialCrate}
        x={px(602 + (index % 3) * 26 + row * 11)} y={py(450 + row * 19)}
        width={crateSize} height={crateSize} />;
    })}

    <Sprite texture={toolRack} x={px(WORLD_TARGETS.tools.x - 53)} y={py(WORLD_TARGETS.tools.y - 125)}
      width={108 * scale} height={123 * scale} alpha={state.upgrades.tools ? 1 : 0.5} />
    {state.upgrades.tools && <Sprite texture={workLight} x={px(WORLD_TARGETS.tools.x - 72)}
      y={py(WORLD_TARGETS.tools.y - 140)} width={160 * scale} height={160 * scale} alpha={0.5 + pulse * 0.1} />}

    <Sprite texture={courierPost} x={px(WORLD_TARGETS.errand.x - 41)} y={py(WORLD_TARGETS.errand.y - 106)}
      width={82 * scale} height={104 * scale} />
    <CrewMember x={px(courierAway ? courier.x : 518)} y={py(courierAway ? courier.y : 621)}
      scale={scale * 0.9} now={now} phase={4} pose={courierAway ? 'walk' : 'idle'}
      carrying={courierAway ? 'cargo' : undefined} />

    {[0, 1].map(index => {
      const target = index === 0 ? 'bench1' : 'bench2';
      const point = WORLD_TARGETS[target];
      const job = benchJobs[index];
      const ready = Boolean(job && now >= job.completesAt);
      const active = Boolean(job && !ready);
      const progress = job ? clamp((now - job.startedAt) / (job.completesAt - job.startedAt)) : 0;
      const exists = index === 0 || state.upgrades.secondWorkbench;
      const reveal = index === 1 && benchAge < 900 ? 0.8 + ease(clamp(benchAge / 900)) * 0.2 : 1;
      const benchWidth = 174 * scale * reveal;
      const benchHeight = benchWidth / 1.1981;
      const packedSize = (ready ? 57 : 27 + progress * 26) * scale;
      return <Panel key={target} fill="transparent" width={0} height={0}>
        {!exists && <Sprite texture={benchSite} x={px(point.x - 84)} y={py(point.y - 67)}
          width={168 * scale} height={77 * scale} alpha={0.8} />}
        {exists && <>
          <CrewMember x={px(point.x - 63)} y={py(point.y - 19)} scale={scale} now={now}
            phase={index * 2} pose={active ? 'work' : 'idle'} upgraded={state.upgrades.tools} />
          <Sprite texture={packingBench} x={px(point.x) - benchWidth / 2} y={py(point.y) - benchHeight}
            width={benchWidth} height={benchHeight} />
          {active && <Sprite texture={workLight} x={px(point.x - 65)} y={py(point.y - 126)}
            width={140 * scale} height={130 * scale} alpha={0.33 + Math.sin(now / 155 + index) * 0.13} />}
          {job && <Sprite texture={progress > 0.66 || ready ? (job.recipeId === 'specialty' ? lantern : cargoCrate) : materialCrate}
            x={px(point.x + 2) - packedSize / 2} y={py(point.y - 65) - packedSize + (ready ? Math.sin(now / 420 + index) * 2 * scale : 0)}
            width={packedSize} height={packedSize} />}
          {active && (now + index * 155) % (state.upgrades.tools ? 630 : 970) < 155 &&
            <Sprite texture={spark} x={px(point.x - 16)} y={py(point.y - 114)} width={23 * scale} height={23 * scale} alpha={0.75} />}
          {ready && <>
            <Sprite texture={workLight} x={px(point.x - 73)} y={py(point.y - 153)}
              width={152 * scale} height={152 * scale} alpha={0.57 + pulse * 0.24} />
            <Sprite texture={spark} x={px(point.x + 16)} y={py(point.y - 136)}
              width={(22 + pulse * 7) * scale} height={(22 + pulse * 7) * scale} alpha={0.55 + pulse * 0.4} />
          </>}
          {active && Array.from({ length: 6 }, (_, pip) => <Panel key={`progress-${pip}`}
            x={px(point.x) - 27 + pip * 10} y={py(point.y + 5)} width={6} height={4} radius={2}
            fill={progress >= (pip + 1) / 6 ? '#f2cf8b' : '#273e41'} alpha={0.96} />)}
        </>}
      </Panel>;
    })}

    {Array.from({ length: Math.min(5, state.goods) }, (_, index) => <Sprite key={`cargo-${index}`} texture={cargoCrate}
      x={px(1276 + (index % 3) * 27 + Math.floor(index / 3) * 12)}
      y={py(489 + (index % 3) * 10 - Math.floor(index / 3) * 30)}
      width={crateSize} height={crateSize} />)}
    {state.goods === 0 && <Sprite texture={benchSite} x={px(1288)} y={py(501)} width={111 * scale} height={51 * scale} alpha={0.5} />}

    <Sprite texture={courierPost} x={px(WORLD_TARGETS.specialContract.x - 25)}
      y={py(WORLD_TARGETS.specialContract.y - 108)} width={50 * scale} height={110 * scale} />
    <Sprite texture={workLight} x={px(WORLD_TARGETS.specialContract.x - 58)}
      y={py(WORLD_TARGETS.specialContract.y - 136)} width={116 * scale} height={116 * scale} alpha={0.45 + pulse * 0.15} />
    <Sprite texture={lantern} x={px(WORLD_TARGETS.specialContract.x - 26)}
      y={py(WORLD_TARGETS.specialContract.y - 114)} width={52 * scale} height={67 * scale} />
    <CrewMember x={px(WORLD_TARGETS.specialContract.x - 51)} y={py(WORLD_TARGETS.specialContract.y + 3)}
      scale={scale * 0.9} now={now} phase={5} pose="idle" />
    {Array.from({ length: Math.min(4, state.specialGoods) }, (_, index) => <Sprite key={`lantern-${index}`}
      texture={lantern} x={px(1382 + index * 19)} y={py(442 - index * 9)}
      width={39 * scale} height={51 * scale} />)}

    {buying && <CrewMember x={px(purchasePath.x)} y={py(purchasePath.y)}
      scale={scale} now={now} pose="walk" carrying="materials" />}
    {collecting && <Sprite texture={collectTexture}
      x={px(collectOrigin.x + (1270 - collectOrigin.x) * collectProgress) - crateSize / 2}
      y={py(collectOrigin.y - 90 + (510 - collectOrigin.y) * collectProgress - Math.sin(collectProgress * Math.PI) * 110)}
      width={crateSize * (1 - collectProgress * 0.2)} height={crateSize * (1 - collectProgress * 0.2)}
      alpha={1 - clamp((collectAge - 1100) / 400)} />}

    {delivering && deliveryAge < 1900 && Array.from({ length: Math.min(3, deliveredCargo) }, (_, index) => {
      const progress = ease(clamp((deliveryAge - index * 180) / 1300));
      return <Sprite key={`loading-${index}`} texture={deliveryTexture}
        x={px(1304 + (1258 - 1304) * progress + index * 11)}
        y={py(500 + (610 - 500) * progress - Math.sin(progress * Math.PI) * 35)}
        width={crateSize * (1 - progress * 0.38)} height={crateSize * (1 - progress * 0.38)}
        alpha={1 - clamp((deliveryAge - 1550 - index * 80) / 200)} />;
    })}

    {toolsAge < 1400 && Array.from({ length: 5 }, (_, index) => <Sprite key={`tools-spark-${index}`}
      texture={spark} x={px(WORLD_TARGETS.tools.x - 43 + index * 20)}
      y={py(WORLD_TARGETS.tools.y - 50 - ease(clamp(toolsAge / 1400)) * 85 - Math.sin(index) * 15)}
      width={20 * scale} height={20 * scale} alpha={1 - clamp(toolsAge / 1400)} />)}
    {benchAge < 1400 && <Sprite texture={smoke} x={px(WORLD_TARGETS.bench2.x - 63)}
      y={py(WORLD_TARGETS.bench2.y - 110 - benchAge / 40)} width={126 * scale} height={155 * scale}
      alpha={0.5 * (1 - clamp(benchAge / 1400))} />}

    {targets.map(target => {
      const point = WORLD_TARGETS[target];
      const region = regions[target];
      const width = Math.max(48, region.width * scale);
      const height = Math.max(48, region.height * scale);
      const isBench = target === 'bench1' || target === 'bench2';
      const press = () => isBench ? useBench(target === 'bench1' ? 0 : 1) : inspect(target);
      return <Button key={`target-${target}`} {...transparent} x={px(point.x) - width / 2}
        y={py(point.y) - height + 8} width={width} height={height} onPress={press} />;
    })}

    {worldLabels.map(({ target, text, width, x, y }) => {
      const isBench = target === 'bench1' || target === 'bench2';
      const press = () => isBench ? useBench(target === 'bench1' ? 0 : 1) : inspect(target);
      return <Panel key={`label-${target}`} x={cameraX} y={cameraY} fill="transparent" width={0} height={0}>
        <Panel x={x} y={y} width={width} height={25} radius={12}
          fill="#0c232a" borderColor="#a79162" borderWidth={0.5} alpha={0.87} />
        <Text x={x + 8} y={y + 6} width={width - 16} height={16}
          text={text} align="center" fontSize={11} fontWeight={600} color="#e8dcc0" />
        <Button {...transparent} x={x} y={y - 8} width={width} height={44} onPress={press} />
      </Panel>;
    })}

    {delivering && deliveryAge < 2700 && screenX(dock.x) > 24 && screenX(dock.x) < layout.width - 24 &&
      <Text x={cameraX + Math.max(8, Math.min(layout.width - 150, screenX(dock.x) - 75))}
        y={py(dock.y - 88) - ease(clamp(deliveryAge / 2700)) * 42} width={150} height={28}
        text={`+${events.delivery?.amount ?? content.smallContract.moneyReward}`} align="center" fontSize={25} fontWeight={700}
        color="#f4d58e" alpha={1 - clamp((deliveryAge - 1700) / 1000)} />}
    {age('errand') < 1700 && screenX(WORLD_TARGETS.errand.x) > 24 && screenX(WORLD_TARGETS.errand.x) < layout.width - 24 &&
      <Text x={px(WORLD_TARGETS.errand.x) - 44} y={py(WORLD_TARGETS.errand.y - 115) - clamp(age('errand') / 1700) * 35}
        width={88} height={25} text={`+${content.errand.moneyReward}`} align="center" fontSize={22} fontWeight={700} color="#f4d58e"
        alpha={1 - clamp((age('errand') - 700) / 1000)} />}
  </>;
}
