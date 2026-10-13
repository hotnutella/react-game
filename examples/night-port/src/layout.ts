import type { CameraBounds } from 'react-game';

export type HarborLocation = 'supplier' | 'workshop' | 'delivery';
export type WorldTarget = 'supplies' | 'bench1' | 'bench2' | 'tools' | 'errand' | 'smallContract' | 'largeContract' | 'specialContract';
export interface WorldEvent {
  kind: 'purchase' | 'start' | 'collect' | 'delivery' | 'errand' | 'tools' | 'bench';
  startedAt: number;
  amount: number;
  cargo?: number;
  jobId?: string;
  recipeId?: 'cargo' | 'specialty';
  target?: 'bench1' | 'bench2';
}
export type WorldEvents = Partial<Record<WorldEvent['kind'], WorldEvent>>;

export const WORLD_TARGETS: Record<WorldTarget, { x: number; y: number; location: HarborLocation }> = {
  supplies: { x: 330, y: 500, location: 'supplier' },
  bench1: { x: 725, y: 530, location: 'workshop' },
  bench2: { x: 915, y: 585, location: 'workshop' },
  tools: { x: 815, y: 420, location: 'workshop' },
  errand: { x: 480, y: 610, location: 'supplier' },
  smallContract: { x: 1210, y: 650, location: 'delivery' },
  largeContract: { x: 1350, y: 535, location: 'delivery' },
  specialContract: { x: 1428, y: 404, location: 'delivery' },
};

export const LOCATIONS: Record<HarborLocation, { name: string; number: string; x: number; y: number }> = {
  supplier: { name: 'Supply skiff', number: '01', x: 0.26, y: 0.53 },
  workshop: { name: 'Packing yard', number: '02', x: 0.53, y: 0.52 },
  delivery: { name: 'East pier', number: '03', x: 0.82, y: 0.59 },
};

/** Keep the harbor larger than the viewport so the player can explore both axes. */
export function getScreenLayout(width: number, height = 800) {
  const compact = width < 900;
  const padding = compact ? 14 : 24;
  const artWidth = Math.max(width * 1.2, height * 1.8, compact ? 1000 : 1536);
  const worldHeight = artWidth * 2 / 3;
  return { compact, padding, artWidth, worldHeight, width, height,
    tabsY: height - 66 };
}

export type ScreenLayout = ReturnType<typeof getScreenLayout>;

export function getViewportSize() {
  return {
    width: Math.max(320, document.documentElement.clientWidth),
    height: Math.max(320, window.innerHeight),
  };
}

export function getCameraBounds(layout: ScreenLayout): CameraBounds {
  return { minX: 0, minY: 0, maxX: Math.max(0, layout.artWidth - layout.width),
    maxY: Math.max(0, layout.worldHeight - layout.height) };
}

export function getCameraTarget(layout: ScreenLayout, location: HarborLocation) {
  const bounds = getCameraBounds(layout);
  const hudHeight = layout.width < 800 ? (layout.height < 500 ? 82 : 112) : 82;
  const centerY = (hudHeight + layout.tabsY) / 2;
  return {
    x: Math.max(bounds.minX, Math.min(bounds.maxX, LOCATIONS[location].x * layout.artWidth - layout.width / 2)),
    y: Math.max(bounds.minY, Math.min(bounds.maxY, LOCATIONS[location].y * layout.worldHeight - centerY)),
  };
}
