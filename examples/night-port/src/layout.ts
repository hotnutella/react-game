export type HarborLocation = 'supplier' | 'workshop' | 'delivery';
export interface WorldEvent {
  kind: 'purchase' | 'start' | 'collect' | 'delivery';
  startedAt: number;
  amount: number;
}
export type WorldEvents = Partial<Record<WorldEvent['kind'], WorldEvent>>;

export const LOCATIONS: Record<HarborLocation, { name: string; number: string; x: number; y: number }> = {
  supplier: { name: 'Supplier', number: '01', x: 0.18, y: 0.53 },
  workshop: { name: 'Workshop', number: '02', x: 0.52, y: 0.42 },
  delivery: { name: 'Delivery pier', number: '03', x: 0.82, y: 0.59 },
};

export function getScreenLayout(width: number, location: HarborLocation = 'supplier') {
  const compact = width < 900;
  const padding = compact ? 14 : 24;
  const worldY = compact ? 112 : 82;
  const artWidth = compact ? Math.max(660, width * 1.5) : width;
  const worldHeight = artWidth * 2 / 3;
  const tabsY = worldY + worldHeight - 56;
  const panelY = compact ? worldY + worldHeight + 8 : worldY + worldHeight - 166;
  const panelHeight = location === 'workshop' ? (compact ? 830 : 470)
    : location === 'delivery' ? (compact ? 446 : 266) : (compact ? 446 : 266);
  const footerY = panelY + panelHeight + 12;
  return { compact, padding, artWidth, worldY, worldHeight, tabsY, panelY, panelHeight,
    footerY, width, height: footerY + 108 };
}

export type ScreenLayout = ReturnType<typeof getScreenLayout>;

export function getViewportWidth() {
  return Math.max(320, Math.min(1440, window.innerWidth));
}

export function getWorldOffset(layout: ScreenLayout, location: HarborLocation) {
  return Math.max(layout.width - layout.artWidth,
    Math.min(0, layout.width / 2 - LOCATIONS[location].x * layout.artWidth));
}
