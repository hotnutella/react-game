import { NIGHT_PORT_CONFIG } from './config';

export interface ProductionJob {
  readonly id: string;
  readonly startedAt: number;
  readonly completesAt: number;
  readonly goodsProduced: number;
}

export interface GameState {
  readonly money: number;
  readonly reputation: number;
  readonly materials: number;
  readonly goods: number;
  readonly production: ProductionJob | null;
  readonly nextJobId: number;
}

export type GameAction =
  | { readonly type: 'buyMaterials'; readonly quantity: number }
  | { readonly type: 'startProduction' }
  | { readonly type: 'collectProduction'; readonly jobId: string }
  | { readonly type: 'fulfillSmallContract' };

export interface ActionAvailability {
  readonly allowed: boolean;
  readonly reason?: string;
}

export interface ActionResult {
  readonly state: GameState;
  readonly ok: boolean;
  readonly message: string;
}

const isCount = (value: number): boolean => Number.isSafeInteger(value) && value >= 0;
const isPositiveCount = (value: number): boolean => isCount(value) && value > 0;
const unavailable = (reason: string): ActionAvailability => ({ allowed: false, reason });

export function createInitialState(): GameState {
  return {
    ...NIGHT_PORT_CONFIG.initialResources,
    production: null,
    nextJobId: 1,
  };
}

function isValidState(state: GameState): boolean {
  if (!state || !isCount(state.money) || !isCount(state.reputation)
    || !isCount(state.materials) || !isCount(state.goods) || !isPositiveCount(state.nextJobId)) {
    return false;
  }
  const job = state.production;
  return job === null || Boolean(job
    && typeof job.id === 'string' && job.id.length > 0
    && isCount(job.startedAt) && isCount(job.completesAt)
    && job.completesAt >= job.startedAt && isPositiveCount(job.goodsProduced));
}

/** This preflight is also called at the action boundary; UI state is never authorization. */
export function getActionAvailability(state: GameState, action: GameAction, now: number): ActionAvailability {
  if (!isValidState(state)) return unavailable('Game resources are invalid.');
  if (!isCount(now)) return unavailable('The current time is invalid.');
  if (!action) return unavailable('Unknown action.');

  switch (action.type) {
    case 'buyMaterials': {
      if (!isPositiveCount(action.quantity)) return unavailable('Choose a positive whole number of materials.');
      const cost = action.quantity * NIGHT_PORT_CONFIG.material.unitPrice;
      if (!isCount(cost) || !isCount(state.materials + action.quantity)) {
        return unavailable('That purchase exceeds the resource limit.');
      }
      if (state.money < cost) return unavailable(`Need ${cost} credits; you have ${state.money}.`);
      return { allowed: true };
    }
    case 'startProduction': {
      if (state.production) return unavailable('The production slot is occupied. Collect its cargo first.');
      const recipe = NIGHT_PORT_CONFIG.recipe;
      if (state.materials < recipe.materialCost) {
        return unavailable(`Need ${recipe.materialCost} materials to start production.`);
      }
      if (!isCount(now + recipe.durationMs) || !isPositiveCount(state.nextJobId + 1)) {
        return unavailable('A new job would exceed the production limit.');
      }
      return { allowed: true };
    }
    case 'collectProduction': {
      const job = state.production;
      if (!job || job.id !== action.jobId) return unavailable('That production job is no longer available.');
      if (now < job.completesAt) {
        return unavailable(`Cargo is ready in ${Math.ceil((job.completesAt - now) / 1000)}s.`);
      }
      if (!isCount(state.goods + job.goodsProduced)) return unavailable('The cargo storage limit has been reached.');
      return { allowed: true };
    }
    case 'fulfillSmallContract': {
      const contract = NIGHT_PORT_CONFIG.smallContract;
      if (state.goods < contract.goodsCost) return unavailable(`Need ${contract.goodsCost} cargo to fulfill this contract.`);
      if (!isCount(state.money + contract.moneyReward)
        || !isCount(state.reputation + contract.reputationReward)) {
        return unavailable('This reward would exceed the resource limit.');
      }
      return { allowed: true };
    }
    default:
      return unavailable('Unknown action.');
  }
}

/** Pure, atomic transitions shared by the player interface and automated scenarios. */
export function applyAction(state: GameState, action: GameAction, now: number): ActionResult {
  const availability = getActionAvailability(state, action, now);
  if (!availability.allowed) return { state, ok: false, message: availability.reason! };

  switch (action.type) {
    case 'buyMaterials': {
      const cost = action.quantity * NIGHT_PORT_CONFIG.material.unitPrice;
      return {
        state: { ...state, money: state.money - cost, materials: state.materials + action.quantity },
        ok: true,
        message: `Bought ${action.quantity} materials for ${cost} credits.`,
      };
    }
    case 'startProduction': {
      const recipe = NIGHT_PORT_CONFIG.recipe;
      return {
        state: {
          ...state,
          materials: state.materials - recipe.materialCost,
          nextJobId: state.nextJobId + 1,
          production: {
            id: `production-${state.nextJobId}`,
            startedAt: now,
            completesAt: now + recipe.durationMs,
            goodsProduced: recipe.goodsProduced,
          },
        },
        ok: true,
        message: `${recipe.name} started. Used ${recipe.materialCost} materials.`,
      };
    }
    case 'collectProduction': {
      const job = state.production!;
      return {
        state: { ...state, goods: state.goods + job.goodsProduced, production: null },
        ok: true,
        message: `Collected ${job.goodsProduced} cargo. The production slot is free.`,
      };
    }
    case 'fulfillSmallContract': {
      const contract = NIGHT_PORT_CONFIG.smallContract;
      return {
        state: {
          ...state,
          goods: state.goods - contract.goodsCost,
          money: state.money + contract.moneyReward,
          reputation: state.reputation + contract.reputationReward,
        },
        ok: true,
        message: `Contract complete. +${contract.moneyReward} credits, +${contract.reputationReward} reputation.`,
      };
    }
  }
}
