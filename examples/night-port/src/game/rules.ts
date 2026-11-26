import { NIGHT_PORT_CONFIG } from './config';
import type { GameContent } from './config';

export type RecipeId = 'cargo' | 'specialty';

export interface ProductionJob {
  readonly id: string;
  readonly recipeId: RecipeId;
  readonly startedAt: number;
  readonly completesAt: number;
  readonly goodsProduced: number;
}

export type UpgradeId = keyof GameContent['upgrades'];

export interface GameState {
  readonly money: number;
  readonly reputation: number;
  readonly materials: number;
  readonly goods: number;
  readonly specialGoods: number;
  readonly jobs: readonly ProductionJob[];
  readonly nextJobId: number;
  readonly upgrades: Readonly<Record<UpgradeId, boolean>>;
  readonly nextErrandAt: number;
}

export type GameAction =
  | { readonly type: 'buyMaterials'; readonly quantity: number }
  | { readonly type: 'startProduction'; readonly recipeId?: RecipeId }
  | { readonly type: 'collectProduction'; readonly jobId: string }
  | { readonly type: 'fulfillSmallContract' }
  | { readonly type: 'fulfillLargeContract' }
  | { readonly type: 'fulfillSpecialContract' }
  | { readonly type: 'buyUpgrade'; readonly upgrade: UpgradeId }
  | { readonly type: 'runErrand' };

export interface ActionAvailability {
  readonly allowed: boolean;
  readonly reason?: string;
}

export interface ActionResult {
  readonly state: GameState;
  readonly ok: boolean;
  readonly message: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
);
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
const isPositiveCount = (value: unknown): value is number => isCount(value) && value > 0;
const unavailable = (reason: string): ActionAvailability => ({ allowed: false, reason });

export function createInitialState(content: GameContent = NIGHT_PORT_CONFIG): GameState {
  return {
    ...content.initialResources,
    jobs: [],
    nextJobId: 1,
    upgrades: { tools: false, secondWorkbench: false },
    nextErrandAt: 0,
  };
}

export function getProductionDuration(
  state: GameState, recipeId: RecipeId = 'cargo', content: GameContent = NIGHT_PORT_CONFIG,
): number {
  if (recipeId === 'specialty') {
    return state.upgrades.tools ? content.specialRecipe.toolsDurationMs : content.specialRecipe.durationMs;
  }
  return state.upgrades.tools ? content.upgrades.tools.durationMs : content.recipe.durationMs;
}

export function getWorkbenchCount(state: GameState, _content: GameContent = NIGHT_PORT_CONFIG): number {
  return state.upgrades.secondWorkbench ? 2 : 1;
}

/** Shared by storage and actions: untrusted progress must obey the same invariants. */
export function isValidState(state: unknown, content: GameContent = NIGHT_PORT_CONFIG): state is GameState {
  if (!isRecord(state) || !isCount(state.money) || !isCount(state.reputation)
    || !isCount(state.materials) || !isCount(state.goods) || !isCount(state.specialGoods)
    || !isPositiveCount(state.nextJobId)
    || !isCount(state.nextErrandAt) || !isRecord(state.upgrades)
    || typeof state.upgrades.tools !== 'boolean' || typeof state.upgrades.secondWorkbench !== 'boolean'
    || !Array.isArray(state.jobs) || state.jobs.length > (state.upgrades.secondWorkbench ? 2 : 1)) {
    return false;
  }

  const jobIds = new Set<string>();
  for (const job of state.jobs) {
    if (!isRecord(job) || typeof job.id !== 'string' || !/^production-[1-9]\d*$/.test(job.id)
      || !isCount(job.startedAt) || !isCount(job.completesAt)
      || (job.recipeId !== 'cargo' && job.recipeId !== 'specialty') || jobIds.has(job.id)) {
      return false;
    }
    const recipe = job.recipeId === 'specialty' ? content.specialRecipe : content.recipe;
    const toolsDuration = job.recipeId === 'specialty'
      ? content.specialRecipe.toolsDurationMs : content.upgrades.tools.durationMs;
    const jobNumber = Number(job.id.slice('production-'.length));
    const duration = job.completesAt - job.startedAt;
    if (!isPositiveCount(jobNumber) || job.id !== `production-${jobNumber}` || jobNumber >= state.nextJobId
      || job.goodsProduced !== recipe.goodsProduced
      || (job.recipeId === 'specialty' && state.reputation < content.specialRecipe.repRequired)
      || (duration !== recipe.durationMs && !(state.upgrades.tools && duration === toolsDuration))) {
      return false;
    }
    jobIds.add(job.id);
  }
  return true;
}

/** This preflight is also called at the action boundary; UI state is never authorization. */
export function getActionAvailability(
  state: GameState, action: GameAction, now: number, content: GameContent = NIGHT_PORT_CONFIG,
): ActionAvailability {
  if (!isValidState(state, content)) return unavailable('Game resources are invalid.');
  if (!isCount(now)) return unavailable('The current time is invalid.');
  if (!action) return unavailable('Unknown action.');

  switch (action.type) {
    case 'buyMaterials': {
      if (!isPositiveCount(action.quantity)) return unavailable('Choose a positive whole number of materials.');
      const cost = action.quantity * content.material.unitPrice;
      if (!isCount(cost) || !isCount(state.materials + action.quantity)) {
        return unavailable('That purchase exceeds the resource limit.');
      }
      if (state.money < cost) return unavailable(`Need ${cost} credits; you have ${state.money}.`);
      return { allowed: true };
    }
    case 'startProduction': {
      const recipeId = action.recipeId === undefined ? 'cargo' : action.recipeId;
      if (recipeId !== 'cargo' && recipeId !== 'specialty') return unavailable('Unknown recipe.');
      if (state.jobs.length >= getWorkbenchCount(state, content)) {
        return unavailable('All workbenches are occupied. Collect finished goods to free one.');
      }
      const recipe = recipeId === 'specialty' ? content.specialRecipe : content.recipe;
      if (recipeId === 'specialty' && state.reputation < content.specialRecipe.repRequired) {
        return unavailable(`Need ${content.specialRecipe.repRequired} reputation to unlock this recipe.`);
      }
      if (state.materials < recipe.materialCost) {
        return unavailable(`Need ${recipe.materialCost} ${content.material.name.toLowerCase()} to start production.`);
      }
      if (!isCount(now + getProductionDuration(state, recipeId, content)) || !isPositiveCount(state.nextJobId + 1)) {
        return unavailable('A new job would exceed the production limit.');
      }
      return { allowed: true };
    }
    case 'collectProduction': {
      const job = state.jobs.find((candidate) => candidate.id === action.jobId);
      if (!job) return unavailable('That production job is no longer available.');
      if (now < job.completesAt) {
        return unavailable(`Production is ready in ${Math.ceil((job.completesAt - now) / 1000)}s.`);
      }
      const inventory = job.recipeId === 'specialty' ? state.specialGoods : state.goods;
      if (!isCount(inventory + job.goodsProduced)) return unavailable('The goods storage limit has been reached.');
      return { allowed: true };
    }
    case 'fulfillSmallContract':
    case 'fulfillLargeContract':
    case 'fulfillSpecialContract': {
      const contract = action.type === 'fulfillSmallContract'
        ? content.smallContract : action.type === 'fulfillLargeContract' ? content.largeContract : content.specialContract;
      const repRequired = action.type === 'fulfillSmallContract' ? 0
        : action.type === 'fulfillLargeContract' ? content.largeContract.repRequired : content.specialContract.repRequired;
      if (state.reputation < repRequired) {
        return unavailable(`Need ${repRequired} reputation to unlock this contract.`);
      }
      const special = action.type === 'fulfillSpecialContract';
      const inventory = special ? state.specialGoods : state.goods;
      const goodsName = special ? content.specialGoodsName : content.goodsName;
      if (inventory < contract.goodsCost) {
        return unavailable(`Need ${contract.goodsCost} ${goodsName.toLowerCase()} to fulfill this contract.`);
      }
      if (!isCount(state.money + contract.moneyReward)
        || !isCount(state.reputation + contract.reputationReward)) {
        return unavailable('This reward would exceed the resource limit.');
      }
      return { allowed: true };
    }
    case 'buyUpgrade': {
      if (action.upgrade !== 'tools' && action.upgrade !== 'secondWorkbench') return unavailable('Unknown upgrade.');
      const upgrade = content.upgrades[action.upgrade];
      if (state.upgrades[action.upgrade]) return unavailable(`${upgrade.name} already purchased.`);
      if (state.reputation < upgrade.repRequired) {
        return unavailable(`Need ${upgrade.repRequired} reputation to unlock ${upgrade.name.toLowerCase()}.`);
      }
      if (state.money < upgrade.cost) return unavailable(`Need ${upgrade.cost} credits; you have ${state.money}.`);
      return { allowed: true };
    }
    case 'runErrand': {
      if (now < state.nextErrandAt) {
        return unavailable(`Another errand is available in ${Math.ceil((state.nextErrandAt - now) / 1000)}s.`);
      }
      if (!isCount(state.money + content.errand.moneyReward)
        || !isCount(now + content.errand.cooldownMs)) {
        return unavailable('This errand would exceed the resource or time limit.');
      }
      return { allowed: true };
    }
    default:
      return unavailable('Unknown action.');
  }
}

/**
 * Pure, atomic transitions shared by the player interface and automated scenarios.
 * Tune GameContent in config.ts, not this reducer. Supply the same content used
 * to create/validate the state; omission preserves the Night Port default.
 * Interactive callers use GameSession.dispatch so successful actions are saved.
 */
export function applyAction(
  state: GameState, action: GameAction, now: number, content: GameContent = NIGHT_PORT_CONFIG,
): ActionResult {
  const availability = getActionAvailability(state, action, now, content);
  if (!availability.allowed) return { state, ok: false, message: availability.reason! };

  switch (action.type) {
    case 'buyMaterials': {
      const cost = action.quantity * content.material.unitPrice;
      return {
        state: { ...state, money: state.money - cost, materials: state.materials + action.quantity },
        ok: true,
        message: `Bought ${action.quantity} ${content.material.name.toLowerCase()} for ${cost} credits.`,
      };
    }
    case 'startProduction': {
      const recipeId = action.recipeId ?? 'cargo';
      const recipe = recipeId === 'specialty' ? content.specialRecipe : content.recipe;
      return {
        state: {
          ...state,
          materials: state.materials - recipe.materialCost,
          nextJobId: state.nextJobId + 1,
          jobs: [...state.jobs, {
            id: `production-${state.nextJobId}`,
            recipeId,
            startedAt: now,
            completesAt: now + getProductionDuration(state, recipeId, content),
            goodsProduced: recipe.goodsProduced,
          }],
        },
        ok: true,
        message: `${recipe.name} started. Used ${recipe.materialCost} ${content.material.name.toLowerCase()}.`,
      };
    }
    case 'collectProduction': {
      const job = state.jobs.find((candidate) => candidate.id === action.jobId)!;
      const special = job.recipeId === 'specialty';
      const inventoryKey = special ? 'specialGoods' : 'goods';
      return {
        state: {
          ...state, [inventoryKey]: state[inventoryKey] + job.goodsProduced,
          jobs: state.jobs.filter((candidate) => candidate.id !== action.jobId),
        },
        ok: true,
        message: `Collected ${job.goodsProduced} ${(special ? content.specialGoodsName : content.goodsName).toLowerCase()}. A workbench is free.`,
      };
    }
    case 'fulfillSmallContract':
    case 'fulfillLargeContract':
    case 'fulfillSpecialContract': {
      const contract = action.type === 'fulfillSmallContract'
        ? content.smallContract : action.type === 'fulfillLargeContract' ? content.largeContract : content.specialContract;
      const inventoryKey = action.type === 'fulfillSpecialContract' ? 'specialGoods' : 'goods';
      return {
        state: {
          ...state,
          [inventoryKey]: state[inventoryKey] - contract.goodsCost,
          money: state.money + contract.moneyReward,
          reputation: state.reputation + contract.reputationReward,
        },
        ok: true,
        message: `Contract complete. +${contract.moneyReward} credits, +${contract.reputationReward} reputation.`,
      };
    }
    case 'buyUpgrade': {
      const upgrade = content.upgrades[action.upgrade];
      return {
        state: {
          ...state, money: state.money - upgrade.cost,
          upgrades: { ...state.upgrades, [action.upgrade]: true },
        },
        ok: true,
        message: `${upgrade.name} purchased for ${upgrade.cost} credits.`,
      };
    }
    case 'runErrand': {
      const errand = content.errand;
      return {
        state: { ...state, money: state.money + errand.moneyReward, nextErrandAt: now + errand.cooldownMs },
        ok: true,
        message: `Errand complete. +${errand.moneyReward} credits.`,
      };
    }
  }
}
