interface Recipe {
  readonly name: string;
  readonly materialCost: number;
  readonly durationMs: number;
  readonly goodsProduced: number;
}

interface Contract {
  readonly name: string;
  readonly goodsCost: number;
  readonly moneyReward: number;
  readonly reputationReward: number;
}

/** Both themes use the same action, persistence, and production mechanisms. */
export interface GameContent {
  readonly projectId: string;
  readonly title: string;
  readonly saveKey: string;
  readonly goodsName: string;
  readonly specialGoodsName: string;
  readonly accent: string;
  readonly initialResources: {
    readonly money: number;
    readonly reputation: number;
    readonly materials: number;
    readonly goods: number;
    readonly specialGoods: number;
  };
  readonly material: { readonly name: string; readonly unitPrice: number };
  readonly recipe: Recipe;
  readonly specialRecipe: Recipe & { readonly repRequired: number; readonly toolsDurationMs: number };
  readonly smallContract: Contract;
  readonly largeContract: Contract & { readonly repRequired: number };
  readonly specialContract: Contract & { readonly repRequired: number };
  readonly upgrades: {
    readonly tools: { readonly name: string; readonly repRequired: number; readonly cost: number; readonly durationMs: number };
    readonly secondWorkbench: { readonly name: string; readonly repRequired: number; readonly cost: number };
  };
  readonly errand: { readonly moneyReward: number; readonly cooldownMs: number };
}

/** Content and balance belong to the game, independent of its renderer. */
export const NIGHT_PORT_CONFIG: GameContent = {
  projectId: 'night-port',
  title: 'NIGHT PORT',
  saveKey: 'night-port.save',
  goodsName: 'Cargo',
  specialGoodsName: 'Lanterns',
  accent: '#eabf75',
  initialResources: { money: 100, reputation: 0, materials: 0, goods: 0, specialGoods: 0 },
  material: { name: 'Materials', unitPrice: 10 },
  recipe: { name: 'Sealed cargo', materialCost: 2, durationMs: 20_000, goodsProduced: 1 },
  specialRecipe: {
    name: 'Signal lantern', materialCost: 3, durationMs: 10_000,
    goodsProduced: 1, repRequired: 1, toolsDurationMs: 6_000,
  },
  smallContract: { name: 'Dockside delivery', goodsCost: 1, moneyReward: 35, reputationReward: 1 },
  largeContract: { name: 'Freighter delivery', repRequired: 2, goodsCost: 3, moneyReward: 120, reputationReward: 4 },
  specialContract: { name: 'Beacon delivery', repRequired: 1, goodsCost: 1, moneyReward: 60, reputationReward: 2 },
  upgrades: {
    tools: { name: 'Better tools', repRequired: 3, cost: 100, durationMs: 12_000 },
    secondWorkbench: { name: 'Second workbench', repRequired: 6, cost: 150 },
  },
  errand: { moneyReward: 10, cooldownMs: 20_000 },
};

/** A second content set intentionally changes costs, timings, outputs, and rewards. */
export const WORKSHOP_CONFIG: GameContent = {
  projectId: 'wharf-workshop',
  title: 'WHARF WORKSHOP',
  saveKey: 'wharf-workshop.save',
  goodsName: 'Carvings',
  specialGoodsName: 'Lanterns',
  accent: '#88cbb4',
  initialResources: { money: 90, reputation: 0, materials: 0, goods: 0, specialGoods: 0 },
  material: { name: 'Timber', unitPrice: 6 },
  recipe: { name: 'Wood carving', materialCost: 3, durationMs: 16_000, goodsProduced: 2 },
  specialRecipe: {
    name: 'Festival lantern', materialCost: 4, durationMs: 8_000,
    goodsProduced: 1, repRequired: 1, toolsDurationMs: 5_000,
  },
  smallContract: { name: 'Market stall order', goodsCost: 2, moneyReward: 30, reputationReward: 1 },
  largeContract: { name: 'Merchant commission', repRequired: 2, goodsCost: 6, moneyReward: 105, reputationReward: 4 },
  specialContract: { name: 'Festival order', repRequired: 1, goodsCost: 1, moneyReward: 54, reputationReward: 2 },
  upgrades: {
    tools: { name: 'Fine chisels', repRequired: 3, cost: 80, durationMs: 10_000 },
    secondWorkbench: { name: 'Second workbench', repRequired: 6, cost: 120 },
  },
  errand: { moneyReward: 12, cooldownMs: 18_000 },
};
