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
} as const;
