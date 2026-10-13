import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button, Layer, Panel, Scene, Sprite, Text, useCamera, useGameLoop } from 'react-game';
import { HarborWorld } from './HarborWorld';
import materialIcon from './assets/world/material-crate.svg';
import cargoIcon from './assets/world/cargo-crate.svg';
import lanternIcon from './assets/world/signal-lantern.svg';
import { getActionAvailability, getProductionDuration, NIGHT_PORT_CONFIG,
  type GameContent, type GameAction, type ProductionJob } from './game';
import { GameSession, type SessionResult } from './game/persistence';
import { installDiagnostics, publishDiagnostics } from './game/diagnostics';
import { getScreenLayout, getCameraBounds, getCameraTarget, LOCATIONS, WORLD_TARGETS,
  type HarborLocation, type WorldTarget, type WorldEvent, type WorldEvents } from './layout';

const palette = {
  ink: '#071523', panel: '#101f2b', edge: '#665f4d', cream: '#f2e9ce', muted: '#acb9b5',
  gold: '#e7bd74', mint: '#b9dbc3', dim: '#738c91',
};
const titleFont = 'Georgia, serif';

function resourceCount(value: number): string {
  const unit = [{ at: 1e15, suffix: 'Q' }, { at: 1e12, suffix: 'T' }, { at: 1e9, suffix: 'B' },
    { at: 1e6, suffix: 'M' }, { at: 1e3, suffix: 'K' }].find(candidate => value >= candidate.at);
  if (!unit) return String(value);
  const count = value / unit.at;
  return `${Number(count.toFixed(count >= 100 ? 0 : 1))}${unit.suffix}`;
}

function CommandButton({ x, y, width, label, disabled = false, onPress }:
  { x: number; y: number; width: number; label: string; disabled?: boolean; onPress: () => void }) {
  return <Button x={x} y={y} width={width} height={44} label={label} disabled={disabled} onPress={onPress}
    fill={palette.gold} hoverFill="#f4d39a" pressedFill="#c29a58" color="#222b29"
    disabledFill="#263842" disabledColor="#91a4a8" fontSize={13} fontWeight={700} radius={5} />;
}

export function NightPort({ width, height = 800, content = NIGHT_PORT_CONFIG }:
  { width: number; height?: number; content?: GameContent }) {
  const [session] = useState(() => {
    const controller = new GameSession(() => window.localStorage, content);
    return { controller, initial: controller.load() };
  });
  const [state, setState] = useState(session.initial.state);
  const [saveError, setSaveError] = useState(session.initial.error);
  const [confirmReset, setConfirmReset] = useState(false);
  const [settings, setSettings] = useState(false);
  const [selected, setSelected] = useState<HarborLocation>('workshop');
  const [inspected, setInspected] = useState<WorldTarget | null>(null);
  const [recipeId, setRecipeId] = useState<'cargo' | 'specialty'>('cargo');
  const [quantity, setQuantity] = useState<number>(content.recipe.materialCost);
  const [now, setNow] = useState(Date.now);
  const [worldEvents, setWorldEvents] = useState<WorldEvents>({});
  const [toast, setToast] = useState(() => ({ text: 'Drag the harbor to explore. Tap objects to interact.', until: Date.now() + 6000 }));
  const slots = useRef(new Map(session.initial.state.jobs.map((job, index) => [job.id, index])));
  const layout = getScreenLayout(width, height);
  const camera = useCamera();
  const diagnosticView = useRef({ selectedLocation: selected, selectedRecipe: recipeId, inspectedObject: inspected,
    camera: { x: camera.x, y: camera.y, dragging: camera.isDragging } });
  diagnosticView.current = { selectedLocation: selected, selectedRecipe: recipeId, inspectedObject: inspected,
    camera: { x: camera.x, y: camera.y, dragging: camera.isDragging } };
  useEffect(() => installDiagnostics(window, session.controller, () => diagnosticView.current), [session]);
  useEffect(() => publishDiagnostics(window), [state, saveError, selected, recipeId, inspected, Math.floor(now / 1000)]);
  const navigation = useRef<{ x: number; y: number } | null>(null);
  const previousLayout = useRef<typeof layout | null>(null);
  const { setBounds, setCamera, setDragEnabled } = camera;

  useLayoutEffect(() => {
    const previous = previousLayout.current;
    const target = previous ? {
      x: (camera.x + previous.width / 2) / previous.artWidth * layout.artWidth - width / 2,
      y: (camera.y + previous.height / 2) / previous.worldHeight * layout.worldHeight - height / 2,
    } : getCameraTarget(layout, 'workshop');
    setBounds(getCameraBounds(layout));
    setCamera(target.x, target.y);
    previousLayout.current = layout;
    navigation.current = null;
  }, [width, height, layout.artWidth, setBounds, setCamera]);

  useLayoutEffect(() => {
    setDragEnabled(!saveError && !confirmReset && !settings && !inspected);
  }, [saveError, confirmReset, settings, inspected, setDragEnabled]);

  useEffect(() => {
    if (!camera.isDragging) return;
    navigation.current = null;
    const center = (camera.x + width / 2) / layout.artWidth;
    const nearest = (Object.keys(LOCATIONS) as HarborLocation[]).reduce((best, id) =>
      Math.abs(LOCATIONS[id].x - center) < Math.abs(LOCATIONS[best].x - center) ? id : best, 'supplier');
    setSelected(nearest);
  }, [camera.isDragging, camera.x, width, layout.artWidth]);
  const benchJobs: (ProductionJob | undefined)[] = [undefined, undefined];
  for (const job of state.jobs) benchJobs[slots.current.get(job.id) ?? 0] = job;

  function receive(result: SessionResult, announce = true) {
    for (const id of slots.current.keys()) {
      if (!result.state.jobs.some(job => job.id === id)) slots.current.delete(id);
    }
    for (const job of result.state.jobs) {
      if (!slots.current.has(job.id)) {
        const taken = new Set(slots.current.values());
        slots.current.set(job.id, taken.has(0) ? 1 : 0);
      }
    }
    setState(result.state);
    setSaveError(result.error);
    if (announce) setToast({ text: result.message, until: Date.now() + 4200 });
    setNow(Date.now());
  }
  useEffect(() => {
    const refresh = () => {
      receive(session.controller.load(), false);
      setConfirmReset(false);
      setInspected(null);
      setWorldEvents({});
    };
    const storageChanged = (event: StorageEvent) => {
      if (event.key === session.controller.saveKey || event.key === null) refresh();
    };
    window.addEventListener('storage', storageChanged);
    window.addEventListener('focus', refresh);
    return () => {
      window.removeEventListener('storage', storageChanged);
      window.removeEventListener('focus', refresh);
    };
  }, [session]);

  useGameLoop(delta => {
    if (camera.isDragging || inspected || settings || saveError || confirmReset) navigation.current = null;
    const destination = navigation.current;
    if (destination) {
      const step = 1 - Math.exp(-Math.min(delta, 0.1) * 12);
      const x = camera.x + (destination.x - camera.x) * step;
      const y = camera.y + (destination.y - camera.y) * step;
      if (Math.hypot(destination.x - x, destination.y - y) < 0.2) {
        setCamera(destination.x, destination.y);
        navigation.current = null;
      } else setCamera(x, y);
    }
    setNow(Date.now());
  });

  function inspect(target: WorldTarget) {
    navigation.current = null;
    setSelected(WORLD_TARGETS[target].location);
    setInspected(target);
    setRecipeId('cargo');
    setSettings(false);
  }
  function select(location: HarborLocation) {
    setSelected(location);
    setInspected(null);
    setSettings(false);
  }
  function navigate(location: HarborLocation) {
    select(location);
    navigation.current = getCameraTarget(layout, location);
  }
  function act(action: GameAction, origin?: WorldTarget) {
    if (saveError || confirmReset) return;
    const before = session.controller.state;
    const originSlot = origin === 'bench1' ? 0 : origin === 'bench2' ? 1 : undefined;
    // A fast second tap on a bench must not silently occupy the other bench.
    if (action.type === 'startProduction' && originSlot !== undefined
      && before.jobs.some(job => slots.current.get(job.id) === originSlot)) return;
    const collectedSlot = action.type === 'collectProduction' ? slots.current.get(action.jobId) : undefined;
    const time = Date.now();
    const result = session.controller.dispatch(action, time);
    const newJob = action.type === 'startProduction' && result.ok
      ? result.state.jobs.find(job => !before.jobs.some(old => old.id === job.id)) : undefined;
    if (newJob && originSlot !== undefined) slots.current.set(newJob.id, originSlot);
    receive(result);
    if (!result.ok) return;
    setInspected(null);
    const kind: WorldEvent['kind'] = action.type === 'buyMaterials' ? 'purchase'
      : action.type === 'startProduction' ? 'start' : action.type === 'collectProduction' ? 'collect'
      : action.type === 'runErrand' ? 'errand' : action.type === 'buyUpgrade'
        ? action.upgrade === 'tools' ? 'tools' : 'bench' : 'delivery';
    const amount = action.type === 'buyMaterials' ? action.quantity
      : action.type === 'fulfillLargeContract' ? content.largeContract.moneyReward
      : action.type === 'fulfillSpecialContract' ? content.specialContract.moneyReward
      : action.type === 'fulfillSmallContract' ? content.smallContract.moneyReward
      : action.type === 'runErrand' ? content.errand.moneyReward : 1;
    const slot = originSlot ?? collectedSlot;
    const event: WorldEvent = { kind, startedAt: time, amount,
      cargo: action.type === 'fulfillLargeContract' ? content.largeContract.goodsCost
        : action.type === 'fulfillSpecialContract' ? content.specialContract.goodsCost : content.smallContract.goodsCost,
      recipeId: action.type === 'fulfillSpecialContract' ? 'specialty'
        : action.type === 'collectProduction' ? before.jobs.find(job => job.id === action.jobId)?.recipeId : newJob?.recipeId,
      jobId: newJob?.id,
      target: slot === undefined ? undefined : slot === 0 ? 'bench1' : 'bench2' };
    setWorldEvents(current => ({ ...current, [kind]: event }));
  }

  if (saveError || confirmReset) {
    const cardWidth = Math.min(width - 28, 500);
    const cardHeight = Math.min(352, height - 32);
    const canReset = saveError?.code === 'invalid-save' || saveError?.code === 'unsupported-version';
    return <Layer name="ui"><Scene width={width} height={height} backgroundColor={palette.ink}>
      <Panel x={(width - cardWidth) / 2} y={(height - cardHeight) / 2} width={cardWidth} height={cardHeight}
        fill={palette.panel} borderColor={palette.edge} radius={9}>
        <Text x={18} y={18} width={cardWidth - 36} height={53} fontSize={22} fontFamily={titleFont}
          text={confirmReset ? 'Start a new harbor?' : 'Your save needs attention'} color={palette.gold} />
        <Text x={18} y={78} width={cardWidth - 36} height={cardHeight - 196} fontSize={13} lineHeight={18} color={palette.cream}
          text={confirmReset ? 'This erases your saved credits, inventory, jobs, and upgrades. This cannot be undone.' : saveError!.message} />
        <CommandButton x={18} y={cardHeight - 112} width={cardWidth - 36}
          label={confirmReset ? 'Erase progress and start new' : 'Retry / load saved progress'} onPress={() => {
            receive(confirmReset ? session.controller.reset() : session.controller.load());
            setConfirmReset(false);
            setInspected(null);
            setSettings(false);
            setWorldEvents({});
          }} />
        {(confirmReset || canReset) && <Button x={18} y={cardHeight - 58} width={cardWidth - 36} height={44}
          label={confirmReset ? 'Cancel' : 'Reset saved progress…'} onPress={() => setConfirmReset(value => !value)}
          fill="#243941" hoverFill="#3a5054" pressedFill="#49605a" color={palette.cream} fontSize={13} radius={5} />}
      </Panel>
    </Scene></Layer>;
  }

  const ready = state.jobs.some(job => now >= job.completesAt);
  const hint = ready ? 'Goods are ready. Tap a glowing bench.'
    : state.goods > 0 || state.specialGoods > 0 ? 'A buyer is waiting at the east pier.'
    : state.jobs.length ? 'The crew is crafting. Explore the wharf.'
    : state.materials >= content.recipe.materialCost ? 'Tap an empty bench to choose a recipe.'
    : state.money < content.material.unitPrice * content.recipe.materialCost ? 'Find the courier by the supply skiff.'
    : `Start at the supply skiff. Buy ${content.recipe.materialCost} ${content.material.name.toLowerCase()}.`;
  const narrowHud = width < 800;
  const short = height < 500;
  const hudHeight = narrowHud ? (short ? 82 : 112) : 82;
  const statsX = narrowHud ? 14 : Math.max(205, width - 610);
  const statsY = narrowHud ? 45 : 16;
  const statWidth = narrowHud ? (width - 28) / 5 : (width - statsX - 60) / 5;
  const resources = [
    { label: 'CREDITS', value: state.money, color: palette.gold },
    { label: width < 420 ? 'REP' : 'REPUTATION', value: state.reputation, color: palette.mint },
    { label: content.material.name.toUpperCase(), value: state.materials, color: palette.cream },
    { label: content.goodsName.toUpperCase(), value: state.goods, color: palette.cream },
    { label: content.specialGoodsName.toUpperCase(), value: state.specialGoods, color: palette.gold },
  ];
  const navWidth = Math.min(width - 28, 390);
  const popupWidth = Math.min(width - 28, 320);
  const inspectedJob = inspected === 'bench1' || inspected === 'bench2' ? benchJobs[inspected === 'bench1' ? 0 : 1] : undefined;
  const chooseRecipe = (inspected === 'bench1' || (inspected === 'bench2' && state.upgrades.secondWorkbench)) && !inspectedJob;
  const popupHeight = chooseRecipe ? 268 : inspected === 'supplies' ? 228 : 206;
  const targetPoint = inspected ? WORLD_TARGETS[inspected] : null;
  const pointX = targetPoint ? targetPoint.x / 1536 * layout.artWidth - camera.x : width / 2;
  const pointY = targetPoint ? targetPoint.y / 1024 * layout.worldHeight - camera.y : height / 2;
  const popupX = Math.max(14, Math.min(width - popupWidth - 14, pointX - popupWidth / 2));
  const popupY = Math.max(short ? 12 : hudHeight + 8, Math.min(height - 78 - popupHeight, pointY + 30));
  let title = '', detail = '', label = '';
  let action: GameAction | undefined;
  if (inspected === 'supplies') {
    title = 'Mara’s supplies';
    detail = `${content.recipe.materialCost} ${content.material.name.toLowerCase()} make ${content.recipe.name.toLowerCase()}; ${content.specialRecipe.materialCost} make ${content.specialRecipe.name.toLowerCase()}.`;
    label = `Buy ${quantity} · ${quantity * content.material.unitPrice} credits`;
    action = { type: 'buyMaterials', quantity };
  } else if (inspected === 'tools') {
    title = state.upgrades.tools ? 'Tools installed' : content.upgrades.tools.name;
    detail = `Production: ${content.upgrades.tools.durationMs / 1000}s / ${content.specialRecipe.toolsDurationMs / 1000}s. Requires ${content.upgrades.tools.repRequired} reputation.`;
    label = state.upgrades.tools ? 'Already installed' : `Install · ${content.upgrades.tools.cost} credits`;
    action = { type: 'buyUpgrade', upgrade: 'tools' };
  } else if (inspected === 'bench2' && !state.upgrades.secondWorkbench) {
    title = 'Expand the packing yard';
    detail = `A second worker and bench. Requires ${content.upgrades.secondWorkbench.repRequired} reputation.`;
    label = `Build · ${content.upgrades.secondWorkbench.cost} credits`;
    action = { type: 'buyUpgrade', upgrade: 'secondWorkbench' };
  } else if (inspected === 'bench1' || inspected === 'bench2') {
    const job = inspectedJob;
    const selectedRecipe = (job?.recipeId ?? recipeId) === 'specialty' ? content.specialRecipe : content.recipe;
    title = job && now >= job.completesAt ? 'Ready to collect' : selectedRecipe.name;
    detail = job ? now >= job.completesAt ? `${selectedRecipe.name} is ready for your buyer.`
      : `Your worker is crafting. ${Math.ceil((job.completesAt - now) / 1000)}s remaining.`
      : `${selectedRecipe.materialCost} ${content.material.name.toLowerCase()} → ${selectedRecipe.goodsProduced} ${(recipeId === 'specialty' ? content.specialGoodsName : content.goodsName).toLowerCase()} · ${getProductionDuration(state, recipeId, content) / 1000}s`;
    label = job ? now >= job.completesAt ? 'Collect goods' : 'Crew at work…' : 'Start crafting';
    action = job ? { type: 'collectProduction', jobId: job.id } : { type: 'startProduction', recipeId };
  } else if (inspected === 'errand') {
    title = 'A quick dockside errand';
    detail = `Carry a bundle for Mara. Earn ${content.errand.moneyReward} credits; no materials needed.`;
    label = now < state.nextErrandAt ? `Back in ${Math.ceil((state.nextErrandAt - now) / 1000)}s` : `Send the courier · +${content.errand.moneyReward} credits`;
    action = { type: 'runErrand' };
  } else if (inspected) {
    const contract = inspected === 'specialContract' ? content.specialContract : inspected === 'largeContract' ? content.largeContract : content.smallContract;
    const goods = (inspected === 'specialContract' ? content.specialGoodsName : content.goodsName).toLowerCase();
    title = contract.name;
    detail = `${contract.goodsCost} ${goods} → ${contract.moneyReward} credits + ${contract.reputationReward} reputation`;
    label = `Load ${contract.goodsCost} ${goods}`;
    action = { type: inspected === 'specialContract' ? 'fulfillSpecialContract' : inspected === 'largeContract' ? 'fulfillLargeContract' : 'fulfillSmallContract' };
  }
  const availability = action ? getActionAvailability(state, action, now, content) : { allowed: false };

  return <>
    <Layer name="gameplay" cameraAffected>
      <HarborWorld content={content} layout={layout} state={state} now={now} selected={selected} benchJobs={benchJobs}
        onSelect={select} onInspect={inspect} onAct={act} events={worldEvents} cameraX={camera.x} cameraY={camera.y} />
    </Layer>
    <Layer name="ui" cameraAffected={false}>
    <Scene width={width} height={height} backgroundColor="transparent">
    <Button x={0} y={0} width={width} height={hudHeight} label="" disabled onPress={() => {}}
      fill="transparent" disabledFill="transparent" />
    <Panel width={width} height={hudHeight} fill={palette.ink} alpha={0.87} />
    <Text x={16} y={14} width={180} text={content.title} fontFamily={titleFont}
      fontSize={content.title.length > 10 ? 15 : narrowHud ? 21 : 24} fontWeight={700} color={content.accent} />
    {!narrowHud && <Text x={17} y={45} width={180} text="DRAG TO EXPLORE · TAP TO INTERACT" fontSize={8} color={palette.muted} />}
    {resources.map((resource, index) => <Panel key={resource.label} x={statsX + index * statWidth} y={statsY}
      width={statWidth} height={36} fill="transparent">
      {index === 0 ? <Panel x={0} y={5} width={11} height={11} fill={palette.gold} borderColor="#ffe1a1" radius={6} />
        : index === 1 ? <Text x={0} y={0} width={17} text="✦" fontSize={20} color={palette.mint} />
        : <Sprite x={-3} y={-3} width={24} height={24} texture={index === 2 ? materialIcon : index === 4 ? lanternIcon : cargoIcon} />}
      <Text x={22} y={0} width={statWidth - 24} text={resourceCount(resource.value)} fontSize={Math.min(18, (statWidth - 26) / (resourceCount(resource.value).length * 0.65))} fontWeight={700} color={resource.color} />
      <Text x={0} y={24} width={statWidth} text={resource.label} fontSize={8} color={palette.muted} />
    </Panel>)}
    {!(narrowHud && short) && <Text x={narrowHud ? 14 : 205} y={narrowHud ? 91 : 62} width={width - (narrowHud ? 28 : 230)}
      text={hint} fontSize={11} color={palette.gold} />}
    <Button x={width - 54} y={3} width={44} height={40} label="···" onPress={() => { setSettings(value => !value); setInspected(null); }}
      fill="transparent" hoverFill="#243941" pressedFill="#354b50" color={palette.muted} fontSize={23} radius={5} />
    <Button x={(width - navWidth) / 2} y={layout.tabsY} width={navWidth} height={50} label="" disabled onPress={() => {}}
      fill="transparent" disabledFill="transparent" />
    <Panel x={(width - navWidth) / 2} y={layout.tabsY} width={navWidth} height={50} fill="#091b24" alpha={0.96} borderColor="#46564d" radius={8}>
      {(Object.keys(LOCATIONS) as HarborLocation[]).map((id, index) => <Button key={id}
        x={index * navWidth / 3 + 3} y={3} width={navWidth / 3 - 6} height={44}
        label={id === 'supplier' ? 'Supplies' : id === 'workshop' ? 'Packing yard' : 'East pier'} onPress={() => navigate(id)}
        fill={selected === id ? '#475341' : 'transparent'} hoverFill="#30434a" pressedFill="#405346"
        color={selected === id ? palette.cream : palette.muted} fontSize={12} radius={5} />)}
    </Panel>
    {toast.until > now && !inspected && !settings && <Panel x={(width - Math.min(width - 28, 440)) / 2} y={height - 120}
      width={Math.min(width - 28, 440)} height={44} fill="#0b2026" alpha={0.94} radius={6}>
      <Text x={12} y={8} width={Math.min(width - 52, 416)} height={31} text={toast.text} fontSize={11} lineHeight={15} align="center" color={palette.mint} />
    </Panel>}
    {(inspected || settings) && <Button x={0} y={0} width={width} height={height} label="" fill="transparent" hoverFill="transparent" pressedFill="transparent"
      onPress={() => { setInspected(null); setSettings(false); }} />}
    {inspected && <Panel x={popupX} y={popupY} width={popupWidth} height={popupHeight} fill="#14262b" borderColor={content.accent} radius={8}>
      <Text x={14} y={15} width={popupWidth - 63} height={26} text={title} fontSize={18} fontFamily={titleFont} color={palette.cream} />
      <Button x={popupWidth - 48} y={0} width={44} height={44} label="×" onPress={() => setInspected(null)}
        fill="transparent" hoverFill="#30434a" pressedFill="#405346" color={palette.muted} fontSize={22} radius={5} />
      <Text x={14} y={52} width={popupWidth - 28} height={40} text={detail} fontSize={12} lineHeight={18} color={palette.cream} />
      {chooseRecipe && <>
        {(['cargo', 'specialty'] as const).map((id, index) => <Button key={id}
          x={14 + index * (popupWidth - 28) / 2} y={96} width={(popupWidth - 32) / 2} height={44}
          label={id === 'cargo' ? content.goodsName : content.specialGoodsName} onPress={() => setRecipeId(id)}
          fill={recipeId === id ? '#526347' : '#293c3c'} hoverFill="#637351" pressedFill="#758357"
          color={palette.cream} fontSize={12} radius={4} />)}
      </>}
      {inspected === 'supplies' && <>
        <Button x={14} y={91} width={44} height={44} label="−" disabled={quantity <= 1}
          onPress={() => setQuantity(value => Math.max(1, value - 1))} fill="#293c3c" hoverFill="#3d5250" color={palette.cream} fontSize={22} radius={4} />
        <Text x={58} y={102} width={64} text={String(quantity)} align="center" fontSize={19} color={palette.cream} />
        <Button x={122} y={91} width={44} height={44} label="+" disabled={quantity >= 99}
          onPress={() => setQuantity(value => Math.min(99, value + 1))} fill="#293c3c" hoverFill="#3d5250" color={palette.cream} fontSize={21} radius={4} />
        <Sprite x={popupWidth - 76} y={85} width={52} height={52} texture={materialIcon} />
      </>}
      <Text x={14} y={popupHeight - 88} width={popupWidth - 28} height={30} text={availability.reason ?? (inspected === 'largeContract' ? 'The freighter is ready to take your shipment.' : '')}
        fontSize={10} lineHeight={14} color={palette.gold} />
      <CommandButton x={14} y={popupHeight - 56} width={popupWidth - 28} label={label} disabled={!availability.allowed}
        onPress={() => action && act(action, inspected)} />
    </Panel>}
    {settings && <Panel x={width - Math.min(width - 28, 280) - 14} y={50} width={Math.min(width - 28, 280)} height={140}
      fill={palette.panel} borderColor={palette.edge} radius={8}>
      <Text x={14} y={14} width={Math.min(width - 56, 252)} height={43} text="Progress saves in this browser after every action." fontSize={12} lineHeight={18} color={palette.muted} />
      <Button x={14} y={78} width={Math.min(width - 56, 252)} height={44} label="Reset progress…" onPress={() => { setSettings(false); setConfirmReset(true); }}
        fill="#293c3c" hoverFill="#3d5250" pressedFill="#405346" color={palette.cream} fontSize={12} radius={5} />
    </Panel>}
    </Scene>
    </Layer>
  </>;
}
