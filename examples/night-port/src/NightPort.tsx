import { useRef, useState } from 'react';
import { Button, Panel, Scene, Sprite, Text, useGameLoop } from 'react-game';
import { HarborWorld } from './HarborWorld';
import materialIcon from './assets/world/material-crate.svg';
import cargoIcon from './assets/world/cargo-crate.svg';
import { applyAction, createInitialState, getActionAvailability, NIGHT_PORT_CONFIG as content,
  type GameAction } from './game';
import { getScreenLayout, getWorldOffset, LOCATIONS, type HarborLocation, type WorldEvent, type WorldEvents } from './layout';

const palette = {
  ink: '#071523', panel: '#101f2b', edge: '#46565b', cream: '#f2e9ce', muted: '#acb9b5',
  gold: '#e7bd74', mint: '#b9dbc3', dim: '#738c91',
};
const titleFont = 'Georgia, serif';

function CommandButton({ x, y, width, label, disabled, onPress }:
  { x: number; y: number; width: number; label: string; disabled: boolean; onPress: () => void }) {
  return <Button x={x} y={y} width={width} height={46} label={label} disabled={disabled} onPress={onPress}
    fill={palette.gold} hoverFill="#f4d39a" pressedFill="#c29a58" color="#222b29"
    disabledFill="#263842" disabledColor="#91a4a8" fontSize={14} fontWeight={700} radius={6} />;
}

export function NightPort({ width }: { width: number }) {
  const layout = getScreenLayout(width);
  const [state, setState] = useState(createInitialState);
  const stateRef = useRef(state);
  const [selected, setSelected] = useState<HarborLocation>('supplier');
  const [quantity, setQuantity] = useState<number>(content.recipe.materialCost);
  const [now, setNow] = useState(Date.now);
  const [event, setEvent] = useState<WorldEvent | null>(null);
  const [worldEvents, setWorldEvents] = useState<WorldEvents>({});
  const [feedback, setFeedback] = useState('');
  const camera = useRef(getWorldOffset(layout, selected));
  const previousWidth = useRef(width);
  if (previousWidth.current !== width) {
    camera.current = getWorldOffset(layout, selected);
    previousWidth.current = width;
  }
  useGameLoop(delta => {
    const target = getWorldOffset(layout, selected);
    camera.current += (target - camera.current) * (1 - Math.exp(-Math.min(delta, 0.1) * 12));
    if (Math.abs(target - camera.current) < 0.1) camera.current = target;
    setNow(Date.now());
  });

  function act(action: GameAction) {
    const time = Date.now();
    const result = applyAction(stateRef.current, action, time);
    stateRef.current = result.state;
    setState(result.state);
    setFeedback(result.message);
    setNow(time);
    if (result.ok) {
      const kind = action.type === 'buyMaterials' ? 'purchase' : action.type === 'startProduction' ? 'start'
        : action.type === 'collectProduction' ? 'collect' : 'delivery';
      const nextEvent: WorldEvent = { kind, startedAt: time, amount: action.type === 'buyMaterials' ? action.quantity : 1 };
      setEvent(nextEvent);
      setWorldEvents(current => ({ ...current, [kind]: nextEvent }));
    }
  }
  function collect() {
    act({ type: 'collectProduction', jobId: stateRef.current.production?.id ?? '' });
  }

  const job = state.production;
  const ready = !!job && now >= job.completesAt;
  const remaining = job ? Math.max(0, Math.ceil((job.completesAt - now) / 1000)) : 0;
  const progress = job ? Math.max(0, Math.min(1, (now - job.startedAt) / (job.completesAt - job.startedAt))) : 0;
  const buy: GameAction = { type: 'buyMaterials', quantity };
  const work: GameAction = job ? { type: 'collectProduction', jobId: job.id } : { type: 'startProduction' };
  const deliver: GameAction = { type: 'fulfillSmallContract' };
  const action = selected === 'supplier' ? buy : selected === 'workshop' ? work : deliver;
  const availability = getActionAvailability(state, action, now);
  const next = state.goods > 0 ? { step: '04', title: 'Meet your buyer', detail: 'Select the east pier to deliver your cargo.' }
    : ready ? { step: '03', title: 'Your cargo is ready', detail: 'Tap the glowing crate outside the workshop.' }
    : job ? { step: '02', title: 'The night shift is working', detail: `${remaining}s until your cargo is ready to collect.` }
    : state.materials >= content.recipe.materialCost ? { step: '02', title: 'Open the workshop', detail: 'Select the workshop to put your crew to work.' }
    : { step: '01', title: state.reputation ? 'Another run before dawn.' : 'A small crew. A first deal.', detail: `Buy ${content.recipe.materialCost} materials from the supplier to begin.` };

  const info = selected === 'supplier'
    ? { eyebrow: '01 / SUPPLY SKIFF', title: "Mara’s supplies", description: `Timber, wrapping, and no questions.\n${content.material.unitPrice} credits per material.`, hint: 'Supplies arrive in your yard.', label: `Buy ${quantity} materials · ${quantity * content.material.unitPrice} cr` }
    : selected === 'workshop'
    ? { eyebrow: '02 / DOCKSIDE WORKSHOP', title: ready ? 'Ready at the workshop' : job ? 'The night shift' : 'Put the crew to work', description: ready ? 'Sealed and waiting outside.\nCollect the crate to free the workbench.' : job ? 'Your crew is preparing a shipment.\nCome back in a moment.' : `${content.recipe.materialCost} materials become ${content.recipe.goodsProduced} sealed cargo.\nOne workbench · ${content.recipe.durationMs / 1000} seconds per job.`, hint: ready ? 'Tap the glowing cargo or collect below.' : 'Materials are used when production starts.', label: job ? ready ? `Collect ${job.goodsProduced} cargo` : `Working · ${remaining}s remaining` : `Start job · ${content.recipe.materialCost} materials` }
    : { eyebrow: '03 / EAST PIER', title: 'A quiet exchange', description: `A local buyer is waiting at the pier.\nDeliver ${content.smallContract.goodsCost} cargo to close the deal.`, hint: 'The buyer leaves with your cargo.', label: `Deliver ${content.smallContract.goodsCost} cargo` };

  const panelWidth = width - layout.padding * 2;
  const controlsX = layout.compact ? 16 : panelWidth - 324;
  const controlsWidth = layout.compact ? panelWidth - 32 : 304;
  const controlsY = layout.compact ? 114 : 14;
  const buttonY = layout.compact ? 164 : 67;
  const bodyWidth = layout.compact ? panelWidth - 32 : panelWidth - 382;
  const statX = layout.compact ? layout.padding : width - 564;
  const statY = layout.compact ? 59 : 21;
  const statWidth = layout.compact ? panelWidth / 4 : 132;
  const resources = [
    { label: 'CREDITS', value: state.money, color: palette.gold },
    { label: 'REPUTATION', value: state.reputation, color: palette.mint },
    { label: 'MATERIALS', value: state.materials, color: palette.cream },
    { label: 'CARGO', value: state.goods, color: palette.cream },
  ];

  return <Scene width={width} height={layout.height} backgroundColor={palette.ink}>
    <HarborWorld layout={layout} state={state} now={now} selected={selected}
      onSelect={setSelected} onCollect={collect} events={worldEvents} worldX={camera.current} />

    <Panel width={width} height={layout.worldY} fill={palette.ink} />
    <Text x={layout.padding} y={layout.compact ? 15 : 20} width={210} text="NIGHT PORT" fontFamily={titleFont}
      fontSize={layout.compact ? 24 : 27} fontWeight={700} color={palette.cream} />
    <Text x={layout.compact ? width - 132 : layout.padding + 1} y={layout.compact ? 22 : 54}
      width={layout.compact ? 118 : 240} text="THE OLD WHARF / 01" fontSize={9} align={layout.compact ? 'right' : 'left'} color={palette.dim} />
    {resources.map((resource, index) => <Panel key={resource.label} x={statX + index * statWidth} y={statY}
      width={statWidth} height={43} fill="transparent">
      {index === 0 ? <Panel x={0} y={4} width={13} height={13} fill={palette.gold} borderColor="#ffe1a1" radius={7} />
        : index === 1 ? <Text x={0} y={0} width={18} text="✦" fontSize={21} color={palette.mint} />
        : <Sprite x={-4} y={-3} width={24} height={24} texture={index === 2 ? materialIcon : cargoIcon} />}
      <Text x={23} y={0} width={statWidth - 26} text={String(resource.value)} fontSize={22} fontWeight={700} color={resource.color} />
      <Text x={0} y={29} width={statWidth} text={resource.label} fontSize={8} fontWeight={600} color={palette.muted} />
    </Panel>)}
    <Panel x={layout.padding} y={layout.worldY - 1} width={panelWidth} height={1} fill="#263b48" radius={0} />

    <Panel x={layout.padding} y={layout.worldY + 12} width={layout.compact ? 266 : 310} height={72}
      fill="#0b1a26" alpha={0.94} borderColor="#38505a" radius={6}>
      <Text x={13} y={10} width={280} text={`${state.reputation ? 'NEXT' : 'FIRST'} DELIVERY / ${next.step}`} fontSize={9} fontWeight={700} color={palette.gold} />
      <Text x={13} y={28} width={layout.compact ? 240 : 284} text={next.title} fontFamily={titleFont} fontSize={17} color={palette.cream} />
      <Text x={13} y={51} width={layout.compact ? 240 : 284} height={18} text={next.detail} fontSize={10} color={palette.muted} />
    </Panel>

    {layout.compact && <Panel x={layout.padding} y={layout.tabsY} width={panelWidth} height={50} fill="#0b1a26" borderColor="#38505a" radius={6}>
      {(Object.keys(LOCATIONS) as HarborLocation[]).map((id, index) =>
        <Button key={id} x={index * panelWidth / 3 + 3} y={3} width={panelWidth / 3 - 6} height={44}
          label={id === 'delivery' ? 'East pier' : LOCATIONS[id].name} onPress={() => setSelected(id)}
          fill={selected === id ? '#405346' : 'transparent'} hoverFill="#30434a" pressedFill="#405346"
          color={selected === id ? palette.cream : palette.muted} fontSize={12} radius={4} />)}
    </Panel>}

    {event && now - event.startedAt < 4500 && <Panel x={layout.padding}
      y={layout.compact ? layout.tabsY - 43 : layout.panelY - 45} width={Math.min(panelWidth, 480)} height={34}
      fill="#102724" borderColor="#617c65" radius={5}>
      <Text x={12} y={10} width={Math.min(panelWidth, 480) - 24} text={feedback} fontSize={11} color={palette.mint} />
    </Panel>}

    {/* This disabled surface blocks scene hotspots beneath contextual copy. */}
    <Button x={layout.padding} y={layout.panelY} width={panelWidth} height={layout.panelHeight}
      label="" disabled onPress={() => {}} disabledFill="transparent" />
    <Panel x={layout.padding} y={layout.panelY} width={panelWidth} height={layout.panelHeight}
      fill={palette.panel} borderColor={palette.edge} radius={9}>
      <Panel x={0} y={16} width={3} height={layout.panelHeight - 32} fill={palette.gold} radius={0} />
      <Text x={17} y={13} width={bodyWidth} text={info.eyebrow} fontSize={9} fontWeight={700} color={palette.gold} />
      <Text x={16} y={layout.compact ? 30 : 32} width={bodyWidth} text={info.title} fontFamily={titleFont}
        fontSize={layout.compact ? 24 : 28} color={palette.cream} />
      <Text x={17} y={layout.compact ? 62 : 70} width={bodyWidth} height={38} text={info.description}
        fontSize={layout.compact ? 12 : 13} lineHeight={17} color={palette.muted} />
      <Text x={17} y={layout.compact ? 99 : 112} width={bodyWidth} height={18}
        text={availability.reason ?? info.hint} fontSize={10} color={!availability.allowed && !job ? palette.gold : palette.muted} />

      {selected === 'supplier' ? <>
        <Button x={controlsX} y={controlsY} width={44} height={44} label="−" disabled={quantity <= 1}
          onPress={() => setQuantity(value => Math.max(1, value - 1))} fill="#243941" hoverFill="#3a5054" pressedFill="#49605a"
          disabledFill="#1a2b35" color={palette.cream} disabledColor={palette.dim} fontSize={22} radius={5} />
        <Text x={controlsX + 50} y={controlsY + 13} width={42} text={String(quantity)} align="center" fontSize={17} color={palette.cream} />
        <Button x={controlsX + 99} y={controlsY} width={44} height={44} label="+" disabled={quantity >= 99}
          onPress={() => setQuantity(value => Math.min(99, value + 1))} fill="#243941" hoverFill="#3a5054" pressedFill="#49605a"
          disabledFill="#1a2b35" color={palette.cream} disabledColor={palette.dim} fontSize={21} radius={5} />
        <Text x={controlsX + 155} y={controlsY + 14} width={controlsWidth - 155} text={`${quantity * content.material.unitPrice} credits`}
          align="right" fontSize={14} fontWeight={600} color={palette.gold} />
      </> : selected === 'workshop' ? <>
        <Text x={controlsX} y={controlsY + 4} width={controlsWidth} text={ready ? 'CARGO READY' : job ? `${remaining}s / ${content.recipe.durationMs / 1000}s` : 'WORKBENCH AVAILABLE'}
          fontSize={12} fontWeight={600} color={ready ? palette.mint : palette.muted} />
        <Panel x={controlsX} y={controlsY + 30} width={controlsWidth} height={5} fill="#2b4149" radius={2} />
        {job && <Panel x={controlsX} y={controlsY + 30} width={Math.max(1, controlsWidth * progress)} height={5} fill={palette.gold} radius={2} />}
      </> : <Text x={controlsX} y={controlsY + 5} width={controlsWidth}
        text={`+${content.smallContract.moneyReward} credits   +${content.smallContract.reputationReward} rep`}
        fontFamily={titleFont} fontSize={25} color={palette.gold} />}
      <CommandButton x={controlsX} y={buttonY} width={controlsWidth} label={info.label}
        disabled={!availability.allowed} onPress={() => act(action)} />
    </Panel>

    <Text x={layout.padding} y={layout.footerY} width={panelWidth}
      text="Session prototype · progress resets on reload" fontSize={10} color={palette.dim} align="center" />
  </Scene>;
}
