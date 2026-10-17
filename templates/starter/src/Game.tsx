import { useState } from 'react';
import { Button, Panel, Scene, Sprite, Text, useDiagnosticObject, useDiagnosticSnapshot } from 'react-game';

const SIGNAL_COUNT = 6;

function CompletedGardenDiagnostic() {
  useDiagnosticObject({
    id: 'garden:completion', kind: 'goal', label: 'Completed garden',
    properties: { litFlowers: SIGNAL_COUNT }, source: { file: 'src/Game.tsx' },
  });
  return null;
}

export function SignalGarden({ width, height }: { width: number; height: number }) {
  const [signals, setSignals] = useState(0);
  useDiagnosticSnapshot(() => ({ litFlowers: signals, totalFlowers: SIGNAL_COUNT }), [signals]);
  useDiagnosticObject({
    id: 'garden:signal-control', kind: 'control', label: 'Send a pulse',
    properties: { litFlowers: signals, remaining: SIGNAL_COUNT - signals, disabled: signals === SIGNAL_COUNT },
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
  const complete = signals === SIGNAL_COUNT;
  const status = complete
    ? 'Every beacon is awake. You made this place glow.'
    : signals === 0
      ? 'Send the first signal to wake a sleeping flower.'
      : `${signals} ${signals === 1 ? 'beacon is' : 'beacons are'} glowing. Send another signal.`;

  return (
    <Scene width={width} height={height} backgroundColor="#091e23">
      {complete && <CompletedGardenDiagnostic />}
      <Text x={left} y={top} width={contentWidth} text="A SMALL EXPERIMENT IN LIGHT" fontSize={11} fontWeight={600} color="#91b6af" />
      <Text x={left} y={top + 24} width={contentWidth} text="Signal Garden" fontSize={compact ? 32 : 44} fontWeight={700} color="#eef5dc" />
      <Text x={left} y={top + (compact ? 73 : 84)} width={contentWidth} height={44} text="Six sleeping flowers. A little light from you." fontSize={compact ? 14 : 16} lineHeight={21} color="#b6ccc1" />

      <Panel x={left} y={gardenTop} width={contentWidth} height={gardenHeight} fill="#123138" borderColor="#2d5155" borderWidth={1} radius={20}>
        <Sprite width={contentWidth} height={gardenHeight} texture="./assets/garden.svg" />
        <Text x={18} y={16} width={contentWidth - 36} text={complete ? 'GARDEN AWAKE' : 'THE QUIET PATCH'} fontSize={10} fontWeight={600} color="#a6c4b6" />
        <Text x={18} y={16} width={contentWidth - 36} text={`${signals} / ${SIGNAL_COUNT} LIT`} align="right" fontSize={10} fontWeight={700} color="#e4edae" />
        {Array.from({ length: SIGNAL_COUNT }, (_, index) => {
          const column = index % 3;
          const row = Math.floor(index / 3);
          const centerX = contentWidth * (column + 0.5) / 3;
          const centerY = gardenHeight * (row === 0 ? 0.39 : 0.76);
          const lit = index < signals;
          return (
            <Panel key={index} x={centerX - flowerSize / 2} y={centerY - flowerSize / 2} width={flowerSize} height={flowerSize} fill={lit ? '#244d47' : '#163b40'} radius={flowerSize / 2}>
              <Sprite x={0} y={-flowerSize * 0.12} width={flowerSize} height={flowerSize} texture="./assets/flower.svg" alpha={lit ? 1 : 0.22} />
              <Text x={0} y={flowerSize * 0.76} width={flowerSize} text={String(index + 1).padStart(2, '0')} align="center" fontSize={10} color={lit ? '#e4edae' : '#6c9290'} />
            </Panel>
          );
        })}
      </Panel>

      <Text x={left} y={controlsTop} width={contentWidth} height={44} text={status} fontSize={compact ? 14 : 16} lineHeight={21} align="center" color="#d4e2ce" />
      <Button x={left} y={controlsTop + 52} width={contentWidth} height={52} label={complete ? 'The garden is glowing' : 'Send a pulse'} onPress={() => setSignals(current => Math.min(SIGNAL_COUNT, current + 1))} disabled={complete} fill="#d9ee9d" hoverFill="#e9f7bf" pressedFill="#bad975" color="#17352e" disabledFill="#35554a" disabledColor="#c7dab5" radius={12} fontSize={16} />
      <Button x={left} y={controlsTop + 116} width={contentWidth} height={44} label="Start over" onPress={() => setSignals(0)} disabled={signals === 0} fill="#102c31" hoverFill="#1a3e42" pressedFill="#244c4c" color="#c6ded0" disabledFill="#0d252a" disabledColor="#62867f" borderColor="#2d5155" borderWidth={1} radius={12} fontSize={14} />
      <Text x={left} y={controlsTop + 184} width={contentWidth} text="Six small lights. One brighter place." fontSize={11} align="center" color="#7c9f94" />
    </Scene>
  );
}
