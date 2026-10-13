export type HarborLocation = 'supplier' | 'workshop' | 'delivery';
export type WorldTarget = 'supplies' | 'bench1' | 'bench2' | 'tools' | 'errand' | 'smallContract' | 'largeContract';
export interface WorldEvent {
  kind: 'purchase' | 'start' | 'collect' | 'delivery' | 'errand' | 'tools' | 'bench';
  startedAt: number;
  amount: number;
  cargo?: number;
  jobId?: string;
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
};

export const LOCATIONS: Record<HarborLocation, { name: string; number: string; x: number; y: number }> = {
  supplier: { name: 'Supply skiff', number: '01', x: 0.26, y: 0.53 },
  workshop: { name: 'Packing yard', number: '02', x: 0.53, y: 0.52 },
  delivery: { name: 'East pier', number: '03', x: 0.82, y: 0.59 },
};

/** Fill the viewport with the harbor; portrait screens pan between its locations. */
export function getScreenLayout(width: number, height = 800) {
  const compact = width < 900;
  const padding = compact ? 14 : 24;
  const artWidth = Math.max(width, height * 1.5, compact ? 900 : 0);
  const worldHeight = artWidth * 2 / 3;
  const worldY = (height - worldHeight) / 2;
  return { compact, padding, artWidth, worldY, worldHeight, width, height,
    tabsY: height - 66 };
}

export type ScreenLayout = ReturnType<typeof getScreenLayout>;

export function getViewportSize() {
  return {
    width: Math.max(320, document.documentElement.clientWidth),
    height: Math.max(320, window.innerHeight),
  };
}

export function getWorldOffset(layout: ScreenLayout, location: HarborLocation) {
  if (layout.artWidth <= layout.width) return 0;
  return Math.max(layout.width - layout.artWidth,
    Math.min(0, layout.width / 2 - LOCATIONS[location].x * layout.artWidth));
}
