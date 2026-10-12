import { useRef, useState } from 'react';
import { Button, Panel, Scene, Sprite, Stack, Text, useGameLoop } from 'react-game';
import harbor from './assets/harbor.svg';
import boat from './assets/boat.svg';
import { applyAction, createInitialState, getActionAvailability, NIGHT_PORT_CONFIG as content,
  type GameAction } from './game';
import { getScreenLayout } from './layout';

const colors = {
  background: '#09161e', panel: '#12242d', raised: '#192f38', border: '#2a424b',
  text: '#edf0e7', muted: '#9eb3b5', dim: '#718d93', mint: '#a9d5bd',
  amber: '#e2ba7d', button: '#b8dcc7', buttonText: '#112b25',
};

function Stat({ x = 0, y = 0, width, height, label, value, color = colors.text }:
  { x?: number; y?: number; width: number; height: number; label: string; value: number; color?: string }) {
  return <Panel x={x} y={y} width={width} height={height} fill={colors.panel} borderColor={colors.border} radius={10}>
    <Text x={16} y={12} width={width - 32} text={label} fontSize={11} color={colors.muted} fontWeight={600} />
    <Text x={16} y={31} width={width - 32} text={String(value)} fontSize={27} color={color} fontWeight={700} />
  </Panel>;
}

function ActionButton({ x = 20, y, width, label, reason, onPress }:
  { x?: number; y: number; width: number; label: string; reason?: string; onPress: () => void }) {
  return <Button x={x} y={y} width={width} height={48} label={label} onPress={onPress}
    disabled={!!reason} fill={colors.button} hoverFill="#c8ebd6" pressedFill="#90bea4"
    disabledFill="#273b43" color={colors.buttonText} disabledColor="#879da0"
    fontSize={15} fontWeight={700} radius={8} />;
}

export function NightPort({ width }: { width: number }) {
  const layout = getScreenLayout(width);
  const [state, setState] = useState(createInitialState);
  // Commands always validate against the latest state, including rapid presses
  // that arrive before React commits the next screen.
  const stateRef = useRef(state);
  const [quantity, setQuantity] = useState(2);
  const [now, setNow] = useState(Date.now);
  const lastTick = useRef(now);
  const [feedback, setFeedback] = useState('Your crew is ready. Buy materials to make your first delivery.');
  useGameLoop(() => {
    const time = Date.now();
    if (Math.abs(time - lastTick.current) >= 100) {
      lastTick.current = time;
      setNow(time);
    }
  });

  function act(action: GameAction) {
    const time = Date.now();
    const result = applyAction(stateRef.current, action, time);
    stateRef.current = result.state;
    setState(result.state);
    setNow(time);
    setFeedback(result.message);
  }

  const buy: GameAction = { type: 'buyMaterials', quantity };
  const start: GameAction = { type: 'startProduction' };
  const collect: GameAction = { type: 'collectProduction', jobId: state.production?.id ?? '' };
  const deliver: GameAction = { type: 'fulfillSmallContract' };
  const buyReason = getActionAvailability(state, buy, now).reason;
  const startReason = getActionAvailability(state, start, now).reason;
  const collectReason = getActionAvailability(state, collect, now).reason;
  const deliverReason = getActionAvailability(state, deliver, now).reason;
  const job = state.production;
  const ready = !!job && now >= job.completesAt;
  const secondsLeft = job ? Math.max(0, Math.ceil((job.completesAt - now) / 1000)) : 0;
  const progress = job ? Math.max(0, Math.min(1, (now - job.startedAt) / (job.completesAt - job.startedAt))) : 0;
  const nextStep = state.goods > 0 ? 'Deliver your cargo' : ready ? 'Collect your cargo' : job ? 'Your crew is at work'
    : state.materials >= content.recipe.materialCost ? 'Put your crew to work' : 'Stock up at the supplier';
  const nextDetail = state.goods > 0 ? 'Fulfill a small contract to earn credits and reputation.'
    : ready ? 'Your job is complete. Collect it to free the workbench.'
    : job ? 'Production continues while this tab is in the background.'
    : state.materials >= content.recipe.materialCost ? 'Use the workbench to turn materials into cargo.'
    : `Each cargo needs ${content.recipe.materialCost} materials. Your first delivery earns ${content.smallContract.moneyReward} credits.`;
  const stats = [
    { label: 'CREDITS', value: state.money, color: colors.amber },
    { label: 'REPUTATION', value: state.reputation, color: colors.mint },
    { label: 'MATERIALS', value: state.materials },
    { label: 'READY CARGO', value: state.goods },
  ];
  const w = layout.cardWidth;
  const inside = w - 40;
  const cardTitle = { x: 20, y: 46, width: inside, fontSize: 24, color: colors.text, fontWeight: 700 };
  const description = { x: 20, width: inside, fontSize: 13, lineHeight: 19, color: colors.muted };

  return <Scene width={width} height={layout.height} backgroundColor={colors.background}>
    <Panel x={layout.padding} y={layout.padding} width={layout.contentWidth} height={layout.heroHeight} fill="#112832" radius={12}>
      <Sprite texture={harbor} x={0} y={0} width={layout.contentWidth} height={layout.heroHeight} />
      <Sprite texture={boat} x={layout.contentWidth * 0.67 + Math.sin(now / 4500) * 12}
        y={layout.heroHeight - 67 + Math.sin(now / 1200) * 2} width={110} height={45} />
      <Panel width={layout.compact ? layout.contentWidth * 0.76 : 480} height={layout.heroHeight} fill="#0b1d27" alpha={0.82} />
      <Text x={22} y={23} width={layout.contentWidth - 44} text="HARBOR DISTRICT  /  01" color={colors.amber} fontSize={11} fontWeight={700} />
      <Text x={20} y={54} width={layout.contentWidth - 40} text="NIGHT PORT" fontSize={layout.compact ? 36 : 46} color={colors.text} fontWeight={700} />
      <Text x={22} y={layout.compact ? 108 : 119} width={layout.compact ? 235 : 420} height={48}
        text="A quiet dock. A small crew. Your next deal." color="#bdccc9" fontSize={14} lineHeight={21} />
      <Text x={22} y={layout.heroHeight - 28} width={layout.contentWidth - 44} text="OPERATIONS  /  THE FIRST DELIVERY" color={colors.mint} fontSize={10} fontWeight={600} />
    </Panel>

    {Array.from({ length: layout.compact ? 2 : 1 }, (_, row) =>
      <Stack key={row} x={layout.padding} y={layout.statsY + row * 82} direction="row" gap={10}>
        {stats.slice(row * layout.statsColumns, (row + 1) * layout.statsColumns).map(stat =>
          <Stat key={stat.label} width={layout.statWidth} height={72} {...stat} />)}
      </Stack>)}

    <Panel x={layout.padding} y={layout.guideY} width={layout.contentWidth} height={layout.guideHeight} fill="#172e32" radius={9}>
      <Panel x={0} y={10} width={3} height={layout.guideHeight - 20} fill={colors.mint} />
      <Text x={18} y={12} width={layout.contentWidth - 36} text={nextStep} fontSize={16} color={colors.mint} fontWeight={700} />
      <Text x={18} y={37} width={layout.contentWidth - 36} height={44} text={nextDetail} fontSize={13} lineHeight={18} color={colors.muted} />
    </Panel>

    <Stack x={layout.padding} y={layout.cardsY} direction={layout.compact ? 'column' : 'row'} gap={16}>
      <Panel width={w} height={layout.cardHeight} fill={colors.panel} borderColor={colors.border} radius={12}>
        <Text x={20} y={22} width={inside} text="01  /  SUPPLIER" fontSize={11} fontWeight={700} color={colors.amber} />
        <Text {...cardTitle} text="Bring in supplies" />
        <Text {...description} y={84} text={`Materials cost ${content.material.unitPrice} credits each.\nChoose how much to bring to the dock.`} />
        <Panel x={20} y={138} width={inside} height={52} fill="#0c1d26" radius={8} />
        <Button x={24} y={142} width={44} height={44} label="−" disabled={quantity <= 1}
          onPress={() => setQuantity(value => Math.max(1, value - 1))} fill={colors.raised} color={colors.text}
          disabledFill="#0c1d26" disabledColor={colors.dim} fontSize={24} radius={6} />
        <Text x={74} y={153} width={inside - 108} text={`${quantity} materials`} align="center" color={colors.text} fontSize={16} fontWeight={600} />
        <Button x={w - 68} y={142} width={44} height={44} label="+" disabled={quantity >= 99}
          onPress={() => setQuantity(value => Math.min(99, value + 1))} fill={colors.raised} color={colors.text}
          disabledFill="#0c1d26" disabledColor={colors.dim} fontSize={23} radius={6} />
        <Text x={20} y={203} width={inside} text={`TOTAL  ${quantity * content.material.unitPrice} credits`} color={colors.amber} fontSize={13} fontWeight={600} />
        <ActionButton y={235} width={inside} label={`Buy ${quantity} materials`} reason={buyReason} onPress={() => act(buy)} />
        <Text {...description} y={295} height={26} fontSize={11} lineHeight={14} text={buyReason ?? 'Delivered straight to your warehouse.'} />
      </Panel>

      <Panel width={w} height={layout.cardHeight} fill={colors.panel} borderColor={colors.border} radius={12}>
        <Text x={20} y={22} width={inside} text="02  /  WORKBENCH" fontSize={11} fontWeight={700} color={colors.amber} />
        <Text {...cardTitle} text="Prepare the cargo" />
        <Text {...description} y={84} text={`${content.recipe.materialCost} materials → ${content.recipe.goodsProduced} cargo\nOne workbench. ${content.recipe.durationMs / 1000} seconds per job.`} />
        <Panel x={20} y={138} width={inside} height={84} fill="#0c1d26" radius={8}>
          <Text x={14} y={13} width={inside - 28} text={ready ? 'READY TO COLLECT' : job ? 'CREW AT WORK' : 'WORKBENCH AVAILABLE'} color={ready ? colors.mint : colors.muted} fontSize={10} fontWeight={700} />
          <Text x={14} y={31} width={inside - 28} text={ready ? `${job?.goodsProduced} cargo is waiting` : job ? `${secondsLeft}s remaining` : 'No active job'} color={colors.text} fontSize={17} fontWeight={600} />
          <Panel x={14} y={64} width={inside - 28} height={4} fill={colors.border} radius={2} />
          {job && <Panel x={14} y={64} width={Math.max(1, (inside - 28) * progress)} height={4} fill={colors.mint} radius={2} />}
        </Panel>
        <ActionButton y={235} width={inside} label={job ? ready ? `Collect ${job.goodsProduced} cargo` : `Working · ${secondsLeft}s` : 'Start production'}
          reason={job ? collectReason : startReason} onPress={() => act(job ? collect : start)} />
        <Text {...description} y={295} height={26} fontSize={11} lineHeight={14}
          text={job ? ready ? 'Collect once to free the workbench.' : 'The slot stays occupied until collection.' : startReason ?? 'Materials are used when the job starts.'} />
      </Panel>

      <Panel width={w} height={layout.cardHeight} fill={colors.panel} borderColor={colors.border} radius={12}>
        <Text x={20} y={22} width={inside} text="03  /  CONTRACTS" fontSize={11} fontWeight={700} color={colors.amber} />
        <Text {...cardTitle} text="The dockside deal" />
        <Text {...description} y={84} text={`Small contract · ${content.smallContract.goodsCost} cargo\nA local buyer needs a discreet delivery.`} />
        <Panel x={20} y={138} width={inside} height={84} fill="#0c1d26" radius={8}>
          <Text x={14} y={13} width={inside - 28} text="PAYMENT ON DELIVERY" color={colors.muted} fontSize={10} fontWeight={700} />
          <Text x={14} y={34} width={inside - 28} text={`+${content.smallContract.moneyReward} credits   +${content.smallContract.reputationReward} rep`} color={colors.amber} fontSize={22} fontWeight={700} />
        </Panel>
        <ActionButton y={235} width={inside} label="Fulfill small contract" reason={deliverReason} onPress={() => act(deliver)} />
        <Text {...description} y={295} height={26} fontSize={11} lineHeight={14} text={deliverReason ?? 'Ready for delivery. The buyer is waiting.'} />
      </Panel>
    </Stack>

    <Panel x={layout.padding} y={layout.feedbackY} width={layout.contentWidth} height={layout.feedbackHeight} fill="#10232a" borderColor={colors.border} radius={9}>
      <Text x={18} y={12} width={layout.contentWidth - 36} text="DOCK LOG" fontSize={10} fontWeight={700} color={colors.dim} />
      <Text x={18} y={32} width={layout.contentWidth - 36} height={layout.feedbackHeight - 36} text={feedback} fontSize={13} lineHeight={19} color={colors.mint} />
    </Panel>
    <Text x={layout.padding} y={layout.footerY} width={layout.contentWidth} height={48}
      text={"SESSION PROTOTYPE  ·  Progress resets on reload.\nBuilt with ReactGame. All game UI is rendered on Canvas."}
      color={colors.dim} fontSize={11} lineHeight={18} />
  </Scene>;
}
