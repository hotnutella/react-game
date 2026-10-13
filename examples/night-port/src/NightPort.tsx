import { useEffect, useRef, useState } from 'react';
import { Button, Panel, Scene, Sprite, Text, useGameLoop } from 'react-game';
import { HarborWorld } from './HarborWorld';
import materialIcon from './assets/world/material-crate.svg';
import cargoIcon from './assets/world/cargo-crate.svg';
import { getActionAvailability, getProductionDuration, getWorkbenchCount, NIGHT_PORT_CONFIG as content,
  type GameAction, type GameState } from './game';
import { GameSession, SAVE_KEY, type SessionResult } from './game/persistence';
import { getScreenLayout, getWorldOffset, LOCATIONS, type HarborLocation, type WorldEvent, type WorldEvents } from './layout';

const palette = {
  ink: '#071523', panel: '#101f2b', edge: '#46565b', cream: '#f2e9ce', muted: '#acb9b5',
  gold: '#e7bd74', mint: '#b9dbc3', dim: '#738c91',
};
const titleFont = 'Georgia, serif';

function CommandButton({ x, y, width, label, disabled = false, onPress }:
  { x: number; y: number; width: number; label: string; disabled?: boolean; onPress: () => void }) {
  return <Button x={x} y={y} width={width} height={46} label={label} disabled={disabled} onPress={onPress}
    fill={palette.gold} hoverFill="#f4d39a" pressedFill="#c29a58" color="#222b29"
    disabledFill="#263842" disabledColor="#91a4a8" fontSize={13} fontWeight={700} radius={6} />;
}

function ActionCard({ x, y, width, title, detail, label, action, state, now, act, hint }:
  { x: number; y: number; width: number; title: string; detail: string; label: string;
    action?: GameAction; state: GameState; now: number; act: (action: GameAction) => void; hint?: string }) {
  const availability = action ? getActionAvailability(state, action, now) : { allowed: false };
  return <Panel x={x} y={y} width={width} height={166} fill="#152832" borderColor="#354b50" radius={6}>
    <Text x={12} y={12} width={width - 24} text={title} fontFamily={titleFont} fontSize={18} color={palette.cream} />
    <Text x={12} y={39} width={width - 24} height={38} text={detail} fontSize={12} lineHeight={17} color={palette.muted} />
    <Text x={12} y={80} width={width - 24} height={28} text={availability.reason ?? hint ?? ''}
      fontSize={10} lineHeight={13} color={availability.allowed ? palette.mint : palette.gold} />
    <CommandButton x={12} y={108} width={width - 24} label={label}
      disabled={!availability.allowed} onPress={() => action && act(action)} />
  </Panel>;
}

export function NightPort({ width }: { width: number }) {
  const [session] = useState(() => {
    const controller = new GameSession(() => window.localStorage);
    return { controller, initial: controller.load() };
  });
  const [state, setState] = useState(session.initial.state);
  const [saveError, setSaveError] = useState(session.initial.error);
  const [confirmReset, setConfirmReset] = useState(false);
  const [selected, setSelected] = useState<HarborLocation>('supplier');
  const layout = getScreenLayout(width, selected);
  const [quantity, setQuantity] = useState<number>(content.recipe.materialCost);
  const [now, setNow] = useState(Date.now);
  const [worldEvents, setWorldEvents] = useState<WorldEvents>({});
  const [feedback, setFeedback] = useState(session.initial.source === 'saved' ? 'Progress restored from this browser.' : 'Your first goal: buy better tools at 3 reputation.');
  const camera = useRef(getWorldOffset(layout, selected));
  const previousWidth = useRef(width);
  if (previousWidth.current !== width) {
    camera.current = getWorldOffset(layout, selected);
    previousWidth.current = width;
  }

  function receive(result: SessionResult) {
    setState(result.state);
    setSaveError(result.error);
    setFeedback(result.message);
    setNow(Date.now());
  }
  useEffect(() => {
    const refresh = () => {
      receive(session.controller.load());
      setConfirmReset(false);
      setWorldEvents({});
    };
    const storageChanged = (event: StorageEvent) => {
      if (event.key === SAVE_KEY || event.key === null) refresh();
    };
    window.addEventListener('storage', storageChanged);
    window.addEventListener('focus', refresh);
    return () => {
      window.removeEventListener('storage', storageChanged);
      window.removeEventListener('focus', refresh);
    };
  }, [session]);

  useGameLoop(delta => {
    const target = getWorldOffset(layout, selected);
    camera.current += (target - camera.current) * (1 - Math.exp(-Math.min(delta, 0.1) * 12));
    if (Math.abs(target - camera.current) < 0.1) camera.current = target;
    setNow(Date.now());
  });

  function act(action: GameAction) {
    if (saveError || confirmReset) return;
    const time = Date.now();
    const result = session.controller.dispatch(action, time);
    receive(result);
    if (result.ok) {
      const kind = action.type === 'buyMaterials' ? 'purchase' : action.type === 'startProduction' ? 'start'
        : action.type === 'collectProduction' ? 'collect'
        : action.type === 'fulfillSmallContract' || action.type === 'fulfillLargeContract' ? 'delivery' : null;
      if (kind) {
        const amount = action.type === 'buyMaterials' ? action.quantity
          : action.type === 'fulfillLargeContract' ? content.largeContract.moneyReward
          : action.type === 'fulfillSmallContract' ? content.smallContract.moneyReward : 1;
        const event: WorldEvent = { kind, startedAt: time, amount };
        setWorldEvents(current => ({ ...current, [kind]: event }));
      }
    }
  }
  function collect() {
    const job = session.controller.state.jobs.find(candidate => Date.now() >= candidate.completesAt);
    if (job) act({ type: 'collectProduction', jobId: job.id });
  }

  if (saveError || confirmReset) {
    const cardWidth = Math.min(width - 28, 540);
    const x = (width - cardWidth) / 2;
    const canReset = saveError?.code === 'invalid-save' || saveError?.code === 'unsupported-version';
    return <Scene width={width} height={600} backgroundColor={palette.ink}>
      <Text x={x} y={38} width={cardWidth} text="NIGHT PORT" fontFamily={titleFont} fontSize={28} color={palette.cream} />
      <Panel x={x} y={100} width={cardWidth} height={370} fill={palette.panel} borderColor={palette.edge} radius={9}>
        <Text x={18} y={22} width={cardWidth - 36} height={68} fontSize={25} fontFamily={titleFont}
          text={confirmReset ? 'Start a new harbor?' : 'Your save needs attention'} color={palette.gold} />
        <Text x={18} y={98} width={cardWidth - 36} height={120} fontSize={14} lineHeight={22} color={palette.cream}
          text={confirmReset ? 'This replaces your saved credits, inventory, jobs, and upgrades with a new game. This cannot be undone.'
            : saveError!.message} />
        <CommandButton x={18} y={238} width={cardWidth - 36}
          label={confirmReset ? 'Erase progress and start new' : 'Retry / load saved progress'} onPress={() => {
            receive(confirmReset ? session.controller.reset() : session.controller.load());
            setConfirmReset(false);
            setWorldEvents({});
          }} />
        {(confirmReset || canReset) && <Button x={18} y={296} width={cardWidth - 36} height={46}
          label={confirmReset ? 'Cancel' : 'Reset saved progress…'} onPress={() => setConfirmReset(value => !value)}
          fill="#243941" hoverFill="#3a5054" pressedFill="#49605a" color={palette.cream} fontSize={13} radius={6} />}
      </Panel>
    </Scene>;
  }

  const readyJobs = state.jobs.filter(job => now >= job.completesAt);
  const nextJob = [...state.jobs].sort((a, b) => a.completesAt - b.completesAt)[0];
  const remaining = nextJob ? Math.max(0, Math.ceil((nextJob.completesAt - now) / 1000)) : 0;
  const goal = !state.upgrades.tools ? 'FIRST GOAL / BETTER TOOLS' : !state.upgrades.secondWorkbench ? 'NEXT GOAL / SECOND WORKBENCH' : 'THE OLD WHARF / GROWING CREW';
  const next = state.goods > 0 ? { title: 'Meet your buyer', detail: state.reputation >= 2 ? 'Save 3 cargo for a larger contract.' : 'Deliver cargo at the east pier.' }
    : readyJobs.length ? { title: 'Your cargo is ready', detail: 'Tap the glowing crate to collect.' }
    : nextJob ? { title: 'The night shift is working', detail: `${remaining}s until your next cargo is ready.` }
    : state.materials >= content.recipe.materialCost ? { title: 'Open the workshop', detail: 'Put your crew to work on another shipment.' }
    : state.money < 20 ? { title: 'A little work on the side', detail: 'Run a supplier errand to earn 10 credits.' }
    : { title: 'Another run before dawn.', detail: 'Buy 2 materials from the supplier.' };
  const panelWidth = width - layout.padding * 2;
  const innerWidth = panelWidth - 32;
  const cardWidth = layout.compact ? innerWidth : (innerWidth - 14) / 2;
  const statX = layout.compact ? layout.padding : width - 564;
  const statY = layout.compact ? 59 : 21;
  const statWidth = layout.compact ? panelWidth / 4 : 132;
  const resources = [
    { label: 'CREDITS', value: state.money, color: palette.gold },
    { label: 'REPUTATION', value: state.reputation, color: palette.mint },
    { label: 'MATERIALS', value: state.materials, color: palette.cream },
    { label: 'CARGO', value: state.goods, color: palette.cream },
  ];
  const buy: GameAction = { type: 'buyMaterials', quantity };
  const buyAvailability = getActionAvailability(state, buy, now);
  const card = { width: cardWidth, state, now, act };
  const rowX = (index: number) => 16 + (layout.compact ? 0 : index * (cardWidth + 14));
  const rowY = (index: number) => 84 + (layout.compact ? index * 180 : 0);
  const upgradeY = layout.compact ? 468 : 288;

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
    <Panel x={layout.padding} y={layout.worldY + 12} width={layout.compact ? 280 : 330} height={84}
      fill="#0b1a26" alpha={0.94} borderColor="#38505a" radius={6}>
      <Text x={13} y={10} width={layout.compact ? 254 : 304} text={goal} fontSize={9} fontWeight={700} color={palette.gold} />
      <Text x={13} y={28} width={layout.compact ? 254 : 304} text={next.title} fontFamily={titleFont} fontSize={17} color={palette.cream} />
      <Text x={13} y={51} width={layout.compact ? 254 : 304} height={27} text={next.detail} fontSize={10} color={palette.muted} />
    </Panel>
    {layout.compact && <Panel x={layout.padding} y={layout.tabsY} width={panelWidth} height={50} fill="#0b1a26" borderColor="#38505a" radius={6}>
      {(Object.keys(LOCATIONS) as HarborLocation[]).map((id, index) =>
        <Button key={id} x={index * panelWidth / 3 + 3} y={3} width={panelWidth / 3 - 6} height={44}
          label={id === 'delivery' ? 'East pier' : LOCATIONS[id].name} onPress={() => setSelected(id)}
          fill={selected === id ? '#405346' : 'transparent'} hoverFill="#30434a" pressedFill="#405346"
          color={selected === id ? palette.cream : palette.muted} fontSize={12} radius={4} />)}
    </Panel>}
    <Panel x={layout.padding} y={layout.panelY} width={panelWidth} height={layout.panelHeight}
      fill={palette.panel} borderColor={palette.edge} radius={9}>
      <Text x={17} y={14} width={innerWidth} text={selected === 'supplier' ? '01 / SUPPLY SKIFF' : selected === 'workshop' ? '02 / DOCKSIDE WORKSHOP' : '03 / EAST PIER'} fontSize={9} fontWeight={700} color={palette.gold} />
      <Text x={16} y={34} width={innerWidth} text={selected === 'supplier' ? 'Mara’s supplies' : selected === 'workshop' ? 'Build your night shift' : 'A quiet exchange'} fontFamily={titleFont} fontSize={25} color={palette.cream} />
      {selected === 'supplier' ? <>
        <Panel x={16} y={84} width={cardWidth} height={166} fill="#152832" borderColor="#354b50" radius={6}>
          <Text x={12} y={12} width={cardWidth - 24} text="Materials · 10 credits each" fontSize={14} color={palette.cream} />
          <Button x={12} y={39} width={44} height={44} label="−" disabled={quantity <= 1}
            onPress={() => setQuantity(value => Math.max(1, value - 1))} fill="#243941" color={palette.cream} fontSize={22} />
          <Text x={62} y={51} width={44} text={String(quantity)} align="center" fontSize={17} color={palette.cream} />
          <Button x={112} y={39} width={44} height={44} label="+" disabled={quantity >= 99}
            onPress={() => setQuantity(value => Math.min(99, value + 1))} fill="#243941" color={palette.cream} fontSize={21} />
          <Text x={12} y={88} width={cardWidth - 24} height={16} text={buyAvailability.reason ?? '2 materials make 1 cargo.'} fontSize={10} color={palette.muted} />
          <CommandButton x={12} y={108} width={cardWidth - 24} label={`Buy ${quantity} materials · ${quantity * content.material.unitPrice} cr`}
            disabled={!buyAvailability.allowed} onPress={() => act(buy)} />
        </Panel>
        <ActionCard {...card} x={rowX(1)} y={rowY(1)} title="Street errand" detail={`Help unload a skiff. Earn ${content.errand.moneyReward} credits.\nAvailable again after ${content.errand.cooldownMs / 1000} seconds.`}
          label={now < state.nextErrandAt ? `Available in ${Math.ceil((state.nextErrandAt - now) / 1000)}s` : 'Run errand · +10 credits'}
          action={{ type: 'runErrand' }} hint="No materials needed. Get back on your feet." />
      </> : selected === 'workshop' ? <>
        {[0, 1].map(index => {
          const job = state.jobs[index];
          const locked = index >= getWorkbenchCount(state);
          const ready = job && now >= job.completesAt;
          return <ActionCard key={index} {...card} x={rowX(index)} y={rowY(index)} title={`Workbench ${index + 1}${locked ? ' · locked' : ''}`}
            detail={locked ? 'Expand the crew for two parallel jobs.' : job ? `Sealed cargo · ${(job.completesAt - job.startedAt) / 1000}s job\n${ready ? 'Ready to collect.' : `${Math.ceil((job.completesAt - now) / 1000)}s remaining.`}` : `2 materials → 1 cargo\n${getProductionDuration(state) / 1000} seconds per new job.`}
            label={locked ? 'Buy the upgrade below' : job ? ready ? 'Collect 1 cargo' : 'Crew at work…' : 'Start job · 2 materials'}
            action={locked ? undefined : job ? { type: 'collectProduction', jobId: job.id } : { type: 'startProduction' }}
            hint={locked ? "Requires 6 reputation and 150 credits." : "Materials are used when the job starts."} />;
        })}
        <Text x={16} y={upgradeY - 24} width={innerWidth} text="GROW YOUR OPERATION · ONE-TIME UPGRADES" fontSize={9} color={palette.gold} />
        <ActionCard {...card} x={16} y={upgradeY} title="Better tools" detail={`New jobs take ${content.upgrades.tools.durationMs / 1000} seconds.\nRequires ${content.upgrades.tools.repRequired} reputation · ${content.upgrades.tools.cost} credits.`}
          label={state.upgrades.tools ? 'Tools installed' : 'Buy tools · 100 credits'} action={{ type: 'buyUpgrade', upgrade: 'tools' }} hint="Jobs already running keep their finish time." />
        <ActionCard {...card} x={rowX(1)} y={upgradeY + (layout.compact ? 180 : 0)} title="Second workbench" detail={`Run two jobs at the same time.\nRequires ${content.upgrades.secondWorkbench.repRequired} reputation · ${content.upgrades.secondWorkbench.cost} credits.`}
          label={state.upgrades.secondWorkbench ? 'Workbench installed' : 'Buy workbench · 150 credits'} action={{ type: 'buyUpgrade', upgrade: 'secondWorkbench' }} hint="Each job uses its own materials." />
      </> : <>
        <ActionCard {...card} x={16} y={84} title="Dockside delivery" detail="1 cargo → 35 credits + 1 reputation" label="Deliver 1 cargo" action={{ type: 'fulfillSmallContract' }} hint="A reliable buyer for every shipment." />
        <ActionCard {...card} x={rowX(1)} y={rowY(1)} title="Large contract" detail="3 cargo → 120 credits + 4 reputation" label="Deliver 3 cargo" action={{ type: 'fulfillLargeContract' }} hint="Unlocked at 2 reputation." />
      </>}
    </Panel>
    <Text x={layout.padding} y={layout.footerY} width={panelWidth} height={34} text={feedback} fontSize={12} lineHeight={16} color={palette.mint} />
    <Text x={layout.padding} y={layout.footerY + 43} width={panelWidth - 142} height={40}
      text="Progress saves in this browser after every action." fontSize={10} lineHeight={15} color={palette.dim} />
    <Button x={width - layout.padding - 136} y={layout.footerY + 38} width={136} height={44} label="Reset progress…"
      onPress={() => setConfirmReset(true)} fill="#152832" hoverFill="#243941" pressedFill="#354b50" color={palette.muted} fontSize={11} radius={5} />
  </Scene>;
}
