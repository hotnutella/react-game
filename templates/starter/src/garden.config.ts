import type { ProgressionRecipeConfig } from './recipes/progression';

/**
 * AI edit surface: change these two values, not the recipe or Game.tsx.
 * Default: six flowers, unlimited pulses, no charge controls; reset starts over.
 * Charged examples: { goal: 6, chargeCapacity: 3 } or { goal: 4, chargeCapacity: 2 }.
 * goal is an integer 1..6; chargeCapacity is null or an integer 1..9.
 * Every pulse advances one and, when enabled, spends one charge. Gather restores
 * one; the goal disables both actions. Reset restores zero progress/full charges.
 *
 * Example request: "Keep the recipe and UI unchanged. Set the goal to four
 * flowers and the light capacity to two. Change only src/garden.config.ts."
 * Stop preview, run npm run check and npm run build, then restart npm run preview.
 * A rebuilt/reopened game starts a new round; this recipe has no persistence,
 * timers, automatic refill or runtime configuration switching.
 */
export const gardenRecipeConfig: ProgressionRecipeConfig = {
  goal: 6,
  chargeCapacity: null,
};
