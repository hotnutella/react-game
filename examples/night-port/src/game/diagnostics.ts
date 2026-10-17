import { SAVE_VERSION } from './persistence';
import type { GameSession } from './persistence';
import { getActionAvailability } from './rules';
import type { GameAction } from './rules';

export const DIAGNOSTIC_SCHEMA_VERSION = 1;

export interface DiagnosticView {
  readonly selectedLocation?: string;
  readonly selectedRecipe?: string;
  readonly inspectedObject?: string | null;
  readonly camera?: { readonly x: number; readonly y: number; readonly dragging: boolean };
}

/** An explicit read-only boundary, independent of React hooks and rendering internals. */
export function createDiagnosticSnapshot(
  session: GameSession,
  now: number,
  view?: DiagnosticView,
) {
  const { state, content, status } = session;
  const quantities = [...new Set([1, content.recipe.materialCost, content.specialRecipe.materialCost])];
  const actions: GameAction[] = [
    ...quantities.map((quantity): GameAction => ({ type: 'buyMaterials', quantity })),
    { type: 'startProduction', recipeId: 'cargo' },
    { type: 'startProduction', recipeId: 'specialty' },
    ...state.jobs.map((job): GameAction => ({ type: 'collectProduction', jobId: job.id })),
    { type: 'fulfillSmallContract' },
    { type: 'fulfillLargeContract' },
    { type: 'fulfillSpecialContract' },
    { type: 'buyUpgrade', upgrade: 'tools' },
    { type: 'buyUpgrade', upgrade: 'secondWorkbench' },
    { type: 'runErrand' },
  ];

  return {
    contentId: content.projectId,
    schemaVersion: DIAGNOSTIC_SCHEMA_VERSION,
    observedAt: now,
    resources: { money: state.money, reputation: state.reputation },
    inventory: { materials: state.materials, goods: state.goods, specialGoods: state.specialGoods },
    jobs: state.jobs.map((job) => ({
      id: job.id,
      recipeId: job.recipeId,
      startedAt: job.startedAt,
      completesAt: job.completesAt,
      goodsProduced: job.goodsProduced,
      ready: now >= job.completesAt,
      remainingMs: Math.max(0, job.completesAt - now),
    })),
    upgrades: { tools: state.upgrades.tools, secondWorkbench: state.upgrades.secondWorkbench },
    nextErrandAt: state.nextErrandAt,
    actions: actions.map((action) => {
      const availability = status.loaded && !status.error
        ? getActionAvailability(state, action, now, content)
        : { allowed: false, reason: status.error?.message ?? 'Load saved progress before playing.' };
      return { action, allowed: availability.allowed, reason: availability.reason ?? null };
    }),
    persistence: {
      loaded: status.loaded,
      saveKey: session.saveKey,
      saveVersion: SAVE_VERSION,
      error: status.error ? { code: status.error.code, message: status.error.message } : null,
    },
    ...(view ? { view: {
      ...(view.selectedLocation === undefined ? {} : { selectedLocation: view.selectedLocation }),
      ...(view.selectedRecipe === undefined ? {} : { selectedRecipe: view.selectedRecipe }),
      ...(view.inspectedObject === undefined ? {} : { inspectedObject: view.inspectedObject }),
      ...(view.camera ? { camera: {
        x: view.camera.x, y: view.camera.y, dragging: view.camera.dragging,
      } } : {}),
    } } : {}),
  };
}
