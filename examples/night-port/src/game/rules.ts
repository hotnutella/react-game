import { NIGHT_PORT_CONFIG } from './config';

export interface ProductionJob {
  readonly id: string;
  readonly startedAt: number;
  readonly completesAt: number;
  readonly goodsProduced: number;
}

export type UpgradeId = keyof typeof NIGHT_PORT_CONFIG.upgrades;

export interface GameState {
  readonly money: number;
  readonly reputation: number;
  readonly materials: number;
  readonly goods: number;
  readonly jobs: readonly ProductionJob[];
  readonly nextJobId: number;
  readonly upgrades: Readonly<Record<UpgradeId, boolean>>;
  readonly nextErrandAt: number;
}

export type GameAction =
  | { readonly type: 'buyMaterials'; readonly quantity: number }
  | { readonly type: 'startProduction' }
  | { readonly type: 'collectProduction'; readonly jobId: string }
  | { readonly type: 'fulfillSmallContract' }
  | { readonly type: 'fulfillLargeContract' }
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

export function createInitialState(): GameState {
  return {
    ...NIGHT_PORT_CONFIG.initialResources,
    jobs: [],
    nextJobId: 1,
    upgrades: { tools: false, secondWorkbench: false },
    nextErrandAt: 0,
  };
}

export function getProductionDuration(state: GameState): number {
  return state.upgrades.tools ? NIGHT_PORT_CONFIG.upgrades.tools.durationMs : NIGHT_PORT_CONFIG.recipe.durationMs;
}

export function getWorkbenchCount(state: GameState): number {
  return state.upgrades.secondWorkbench ? 2 : 1;
}

/** Shared by storage and actions: untrusted progress must obey the same invariants. */
export function isValidState(state: unknown): state is GameState {
  if (!isRecord(state) || !isCount(state.money) || !isCount(state.reputation)
    || !isCount(state.materials) || !isCount(state.goods) || !isPositiveCount(state.nextJobId)
    || !isCount(state.nextErrandAt) || !isRecord(state.upgrades)
    || typeof state.upgrades.tools !== 'boolean' || typeof state.upgrades.secondWorkbench !== 'boolean'
    || !Array.isArray(state.jobs) || state.jobs.length > (state.upgrades.secondWorkbench ? 2 : 1)) {
    return false;
  }

  const jobIds = new Set<string>();
  for (const job of state.jobs) {
    if (!isRecord(job) || typeof job.id !== 'string' || !/^production-[1-9]\d*$/.test(job.id)
      || !isCount(job.startedAt) || !isCount(job.completesAt)
      || job.goodsProduced !== NIGHT_PORT_CONFIG.recipe.goodsProduced || jobIds.has(job.id)) {
      return false;
    }
    const jobNumber = Number(job.id.slice('production-'.length));
    const duration = job.completesAt - job.startedAt;
    if (!isPositiveCount(jobNumber) || job.id !== `production-${jobNumber}` || jobNumber >= state.nextJobId
      || (duration !== NIGHT_PORT_CONFIG.recipe.durationMs
        && !(state.upgrades.tools && duration === NIGHT_PORT_CONFIG.upgrades.tools.durationMs))) {
      return false;
    }
    jobIds.add(job.id);
  }
  return true;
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
      if (state.jobs.length >= getWorkbenchCount(state)) {
        return unavailable('All workbenches are occupied. Collect cargo to free one.');
      }
      const recipe = NIGHT_PORT_CONFIG.recipe;
      if (state.materials < recipe.materialCost) {
        return unavailable(`Need ${recipe.materialCost} materials to start production.`);
      }
      if (!isCount(now + getProductionDuration(state)) || !isPositiveCount(state.nextJobId + 1)) {
        return unavailable('A new job would exceed the production limit.');
      }
      return { allowed: true };
    }
    case 'collectProduction': {
      const job = state.jobs.find((candidate) => candidate.id === action.jobId);
      if (!job) return unavailable('That production job is no longer available.');
      if (now < job.completesAt) {
        return unavailable(`Cargo is ready in ${Math.ceil((job.completesAt - now) / 1000)}s.`);
      }
      if (!isCount(state.goods + job.goodsProduced)) return unavailable('The cargo storage limit has been reached.');
      return { allowed: true };
    }
    case 'fulfillSmallContract':
    case 'fulfillLargeContract': {
      const contract = action.type === 'fulfillSmallContract'
        ? NIGHT_PORT_CONFIG.smallContract : NIGHT_PORT_CONFIG.largeContract;
      if ('repRequired' in contract && state.reputation < contract.repRequired) {
        return unavailable(`Need ${contract.repRequired} reputation to unlock this contract.`);
      }
      if (state.goods < contract.goodsCost) return unavailable(`Need ${contract.goodsCost} cargo to fulfill this contract.`);
      if (!isCount(state.money + contract.moneyReward)
        || !isCount(state.reputation + contract.reputationReward)) {
        return unavailable('This reward would exceed the resource limit.');
      }
      return { allowed: true };
    }
    case 'buyUpgrade': {
      if (action.upgrade !== 'tools' && action.upgrade !== 'secondWorkbench') return unavailable('Unknown upgrade.');
      const upgrade = NIGHT_PORT_CONFIG.upgrades[action.upgrade];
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
      if (!isCount(state.money + NIGHT_PORT_CONFIG.errand.moneyReward)
        || !isCount(now + NIGHT_PORT_CONFIG.errand.cooldownMs)) {
        return unavailable('This errand would exceed the resource or time limit.');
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
          jobs: [...state.jobs, {
            id: `production-${state.nextJobId}`,
            startedAt: now,
            completesAt: now + getProductionDuration(state),
            goodsProduced: recipe.goodsProduced,
          }],
        },
        ok: true,
        message: `${recipe.name} started. Used ${recipe.materialCost} materials.`,
      };
    }
    case 'collectProduction': {
      const job = state.jobs.find((candidate) => candidate.id === action.jobId)!;
      return {
        state: {
          ...state, goods: state.goods + job.goodsProduced,
          jobs: state.jobs.filter((candidate) => candidate.id !== action.jobId),
        },
        ok: true,
        message: `Collected ${job.goodsProduced} cargo. A workbench is free.`,
      };
    }
    case 'fulfillSmallContract':
    case 'fulfillLargeContract': {
      const contract = action.type === 'fulfillSmallContract'
        ? NIGHT_PORT_CONFIG.smallContract : NIGHT_PORT_CONFIG.largeContract;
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
    case 'buyUpgrade': {
      const upgrade = NIGHT_PORT_CONFIG.upgrades[action.upgrade];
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
      const errand = NIGHT_PORT_CONFIG.errand;
      return {
        state: { ...state, money: state.money + errand.moneyReward, nextErrandAt: now + errand.cooldownMs },
        ok: true,
        message: `Errand complete. +${errand.moneyReward} credits.`,
      };
    }
  }
}
