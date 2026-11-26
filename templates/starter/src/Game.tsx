import { useReducer } from 'react';
import { Button, Panel, Scene, Sprite, Text, useDiagnosticObject, useDiagnosticSnapshot } from 'react-game';

import { gardenRecipeConfig } from './garden.config';
import { createProgressionRecipe } from './recipes/progression';

const recipe = createProgressionRecipe(gardenRecipeConfig);
const SIGNAL_COUNT = recipe.config.goal;
const chargeCapacity = recipe.config.chargeCapacity;
const hasCharges = chargeCapacity !== null;

function CompletedGardenDiagnostic() {
  useDiagnosticObject({
    id: 'garden:completion', kind: 'goal', label: 'Completed garden',
    properties: { litFlowers: SIGNAL_COUNT }, source: { file: 'src/Game.tsx' },
  });
  return null;
}

function GatherDiagnostic({ charges, disabled }: { charges: number | null; disabled: boolean }) {
  useDiagnosticObject({
    id: 'garden:gather-control', kind: 'control', label: 'Gather light',
    properties: { charges, chargeCapacity, disabled }, source: { file: 'src/Game.tsx' },
  });
  return null;
}

export function SignalGarden({ width, height }: { width: number; height: number }) {
  const [state, dispatch] = useReducer(recipe.reduce, undefined, recipe.initialState);
  const { progress: signals, charges } = state;
  useDiagnosticSnapshot(() => ({
    litFlowers: signals, totalFlowers: SIGNAL_COUNT,
    ...(hasCharges ? { charges, chargeCapacity } : {}),
  }), [signals, charges]);
  useDiagnosticObject({
    id: 'garden:signal-control', kind: 'control', label: 'Send a pulse',
    properties: { litFlowers: signals, remaining: SIGNAL_COUNT - signals, disabled: !recipe.canPulse(state), ...(hasCharges ? { charges } : {}) },
    source: { file: 'src/Game.tsx' },
  });
  const compact = width < 600;
  const contentWidth = Math.min(680, width - 40);
  const left = (width - contentWidth) / 2;
  const top = compact ? 28 : Math.max(36, (height - 636) / 2);
  const gardenTop = top + (compact ? 138 : 130);
  const gardenHeight = compact ? 236 : 290;
  const controlsTop = gardenTop + gardenHeight + 24;
  const flowerSize = Math.min(88, contentWidth / 3.5);
  const complete = recipe.isComplete(state);
  const resourceOffset = hasCharges ? 26 : 0;
  const actionWidth = hasCharges ? (contentWidth - 12) / 2 : contentWidth;
  const status = complete
    ? 'Every beacon is awake. You made this place glow.'
    : hasCharges
      ? charges === 0
        ? 'Your light is spent. Gather light to send another pulse.'
        : 'Each pulse uses one charge. Gather light to refill.'
      : signals === 0
        ? 'Send the first signal to wake a sleeping flower.'
        : `${signals} ${signals === 1 ? 'beacon is' : 'beacons are'} glowing. Send another signal.`;

  return (
    <Scene width={width} height={height} backgroundColor="#091e23">
      {complete && <CompletedGardenDiagnostic />}
      {hasCharges && <GatherDiagnostic charges={charges} disabled={!recipe.canGather(state)} />}
      <Text x={left} y={top} width={contentWidth} text="A SMALL EXPERIMENT IN LIGHT" fontSize={11} fontWeight={600} color="#91b6af" />
      <Text x={left} y={top + 24} width={contentWidth} text="Signal Garden" fontSize={compact ? 32 : 44} fontWeight={700} color="#eef5dc" />
      <Text x={left} y={top + (compact ? 73 : 84)} width={contentWidth} height={44} text={hasCharges ? `Spend a charge. Gather more light. Wake ${SIGNAL_COUNT} ${SIGNAL_COUNT === 1 ? 'flower' : 'flowers'}.` : SIGNAL_COUNT === 6 ? 'Six sleeping flowers. A little light from you.' : `${SIGNAL_COUNT} sleeping ${SIGNAL_COUNT === 1 ? 'flower' : 'flowers'}. A little light from you.`} fontSize={compact ? 14 : 16} lineHeight={21} color="#b6ccc1" />

      <Panel x={left} y={gardenTop} width={contentWidth} height={gardenHeight} fill="#123138" borderColor="#2d5155" borderWidth={1} radius={20}>
        <Sprite width={contentWidth} height={gardenHeight} texture="./assets/garden.svg" />
        <Text x={18} y={16} width={contentWidth - 36} text={complete ? 'GARDEN AWAKE' : 'THE QUIET PATCH'} fontSize={10} fontWeight={600} color="#a6c4b6" />
        <Text x={18} y={16} width={contentWidth - 36} text={`${signals} / ${SIGNAL_COUNT} LIT`} align="right" fontSize={10} fontWeight={700} color="#e4edae" />
        {Array.from({ length: SIGNAL_COUNT }, (_, index) => {
          const columns = Math.min(3, SIGNAL_COUNT);
          const column = index % columns;
          const row = Math.floor(index / columns);
          const rowCount = Math.min(columns, SIGNAL_COUNT - row * columns);
          const centerX = contentWidth * (column + 0.5) / rowCount;
          const centerY = gardenHeight * (SIGNAL_COUNT <= 3 ? 0.57 : row === 0 ? 0.39 : 0.76);
          const lit = index < signals;
          return (
            <Panel key={index} x={centerX - flowerSize / 2} y={centerY - flowerSize / 2} width={flowerSize} height={flowerSize} fill={lit ? '#244d47' : '#163b40'} radius={flowerSize / 2}>
              <Sprite x={0} y={-flowerSize * 0.12} width={flowerSize} height={flowerSize} texture="./assets/flower.svg" alpha={lit ? 1 : 0.22} />
              <Text x={0} y={flowerSize * 0.76} width={flowerSize} text={String(index + 1).padStart(2, '0')} align="center" fontSize={10} color={lit ? '#e4edae' : '#6c9290'} />
            </Panel>
          );
        })}
      </Panel>

      {hasCharges && <Text x={left} y={controlsTop} width={contentWidth} text={`LIGHT ${charges} / ${chargeCapacity}`} fontSize={12} fontWeight={700} align="center" color={charges === 0 ? '#e8c68e' : '#e4edae'} />}
      <Text x={left} y={controlsTop + resourceOffset} width={contentWidth} height={44} text={status} fontSize={compact ? 14 : 16} lineHeight={21} align="center" color="#d4e2ce" />
      <Button x={left} y={controlsTop + 52 + resourceOffset} width={actionWidth} height={52} label={complete ? hasCharges ? 'Garden awake' : 'The garden is glowing' : 'Send a pulse'} onPress={() => dispatch('pulse')} disabled={!recipe.canPulse(state)} fill="#d9ee9d" hoverFill="#e9f7bf" pressedFill="#bad975" color="#17352e" disabledFill="#35554a" disabledColor="#c7dab5" radius={12} fontSize={16} />
      {hasCharges && <Button x={left + actionWidth + 12} y={controlsTop + 78} width={actionWidth} height={52} label="Gather light" onPress={() => dispatch('gather')} disabled={!recipe.canGather(state)} fill="#a8d8cd" hoverFill="#c6e9df" pressedFill="#84c0b2" color="#17352e" disabledFill="#35554a" disabledColor="#c7dab5" radius={12} fontSize={16} />}
      <Button x={left} y={controlsTop + 116 + resourceOffset} width={contentWidth} height={44} label="Start over" onPress={() => dispatch('reset')} disabled={signals === 0 && (!hasCharges || charges === chargeCapacity)} fill="#102c31" hoverFill="#1a3e42" pressedFill="#244c4c" color="#c6ded0" disabledFill="#0d252a" disabledColor="#62867f" borderColor="#2d5155" borderWidth={1} radius={12} fontSize={14} />
      <Text x={left} y={controlsTop + 184 + resourceOffset} width={contentWidth} text={SIGNAL_COUNT === 6 ? 'Six small lights. One brighter place.' : `${SIGNAL_COUNT} small ${SIGNAL_COUNT === 1 ? 'light' : 'lights'}. One brighter place.`} fontSize={11} align="center" color="#7c9f94" />
    </Scene>
  );
}
