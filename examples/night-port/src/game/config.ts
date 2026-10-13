/** Content and balance belong to the game, independent of its renderer. */
export const NIGHT_PORT_CONFIG = {
  initialResources: {
    money: 100,
    reputation: 0,
    materials: 0,
    goods: 0,
  },
  material: {
    name: 'Materials',
    unitPrice: 10,
  },
  recipe: {
    name: 'Sealed cargo',
    materialCost: 2,
    durationMs: 20_000,
    goodsProduced: 1,
  },
  smallContract: {
    name: 'Dockside delivery',
    goodsCost: 1,
    moneyReward: 35,
    reputationReward: 1,
  },
  largeContract: {
    name: 'Freighter delivery',
    repRequired: 2,
    goodsCost: 3,
    moneyReward: 120,
    reputationReward: 4,
  },
  upgrades: {
    tools: {
      name: 'Better tools',
      repRequired: 3,
      cost: 100,
      durationMs: 12_000,
    },
    secondWorkbench: {
      name: 'Second workbench',
      repRequired: 6,
      cost: 150,
    },
  },
  errand: {
    moneyReward: 10,
    cooldownMs: 20_000,
  },
} as const;
