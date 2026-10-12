export function getScreenLayout(width: number) {
  const compact = width < 900;
  const padding = compact ? 16 : 24;
  const contentWidth = width - padding * 2;
  const heroHeight = compact ? 190 : 194;
  const statsColumns = compact ? 2 : 4;
  const statWidth = (contentWidth - (statsColumns - 1) * 10) / statsColumns;
  const statsY = padding + heroHeight + 16;
  const statsHeight = compact ? 154 : 72;
  const guideY = statsY + statsHeight + 16;
  const guideHeight = compact ? 90 : 64;
  const cardsY = guideY + guideHeight + 16;
  const cardHeight = 326;
  const cardWidth = compact ? contentWidth : (contentWidth - 32) / 3;
  const cardsHeight = compact ? cardHeight * 3 + 32 : cardHeight;
  const feedbackY = cardsY + cardsHeight + 16;
  const feedbackHeight = compact ? 86 : 66;
  const footerY = feedbackY + feedbackHeight + 16;
  const height = footerY + (compact ? 60 : 40) + padding;
  return { compact, padding, contentWidth, heroHeight, statsColumns, statWidth,
    statsY, statsHeight, guideY, guideHeight, cardsY, cardHeight, cardWidth,
    feedbackY, feedbackHeight, footerY, height };
}

export function getViewportWidth() {
  return Math.max(320, Math.min(1200, window.innerWidth));
}
