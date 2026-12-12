/**
 * 有害方块/液体：唯一的数据表。
 *
 * 寻路回避、挖掘拒绝、液体流动模拟都从这里取数据，避免三份硬编码名单各自漂移。
 * 这张表只回答“这个方块是否有害、是不是液体”，不回答“该不该挖/该不该走”。
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

export type LiquidKind = 'water' | 'lava';

export interface HazardSpec {
  /** 进入 pathfinder.blocksToAvoid。 */
  readonly avoidPath: boolean;
  /** 会流动、参与 digLiquidRisk 的液体。 */
  readonly liquid?: LiquidKind;
  /** 给人看的中文名。 */
  readonly label: string;
}

export const HAZARDS: Readonly<Record<string, HazardSpec>> = Object.freeze({
  water: { avoidPath: true, liquid: 'water', label: '水' },
  flowing_water: { avoidPath: true, liquid: 'water', label: '流动的水' },
  lava: { avoidPath: true, liquid: 'lava', label: '岩浆' },
  flowing_lava: { avoidPath: true, liquid: 'lava', label: '流动的岩浆' },
  fire: { avoidPath: true, label: '火' },
  soul_fire: { avoidPath: true, label: '灵魂火' },
  magma_block: { avoidPath: true, label: '岩浆块' },
  cactus: { avoidPath: true, label: '仙人掌' },
  sweet_berry_bush: { avoidPath: true, label: '甜浆果丛' },
  wither_rose: { avoidPath: true, label: '凋灵玫瑰' },
  powder_snow: { avoidPath: true, label: '细雪' },
  campfire: { avoidPath: true, label: '营火' },
  soul_campfire: { avoidPath: true, label: '灵魂营火' },
  pointed_dripstone: { avoidPath: true, label: '滴水石锥' },
});

/** 去掉命名空间；未知名字返回空串。 */
export function hazardName(value: unknown): string {
  if (typeof value === 'string') return value.replace(/^minecraft:/, '');
  const name = (value as { name?: unknown } | null)?.name;
  return typeof name === 'string' ? name.replace(/^minecraft:/, '') : '';
}

export function hazardOf(value: unknown): HazardSpec | null {
  return HAZARDS[hazardName(value)] ?? null;
}

/** 只有会流动的水/岩浆算液体；其他有害方块不算。 */
export function liquidKind(value: unknown): LiquidKind | null {
  const spec = hazardOf(value);
  if (spec?.liquid != null) return spec.liquid;
  // 注册表里没列出的模组液体：保留旧的 block.liquid 兜底，但认不出种类。
  const block = value as { liquid?: unknown; name?: unknown } | null;
  if (block?.liquid === true && typeof block.name === 'string') {
    const name = block.name.replace(/^minecraft:/, '');
    if (name.includes('water')) return 'water';
    if (name.includes('lava')) return 'lava';
  }
  return null;
}

export function isLiquidBlock(value: unknown): boolean {
  return liquidKind(value) != null;
}

/** pathfinder 要回避的方块名。 */
export function pathfinderAvoidNames(): readonly string[] {
  return Object.entries(HAZARDS)
    .filter(([, spec]) => spec.avoidPath)
    .map(([name]) => name);
}

/**
 * 水会在下界蒸发。维度字符串可能是 `the_nether` 或 `minecraft:the_nether`；
 * 细雪、船等非水垫具不受影响，调用方只在水桶选择时用这个判断。
 */
export function waterEvaporatesIn(dimension: unknown): boolean {
  const text = typeof dimension === 'string' ? dimension.replace(/^minecraft:/, '') : '';
  return text === 'the_nether' || text === 'nether';
}
