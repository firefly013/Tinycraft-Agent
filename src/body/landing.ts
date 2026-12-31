/**
 * 落地垫：落点伤害倍率 + 背包垫具选择。
 *
 * 两张纯数据表，执行体（mlg.ts）只消费结果，不写方块 if/else：
 *   LANDING_SURFACES —— 落在什么方块上，伤害打几折；
 *   CUSHION_ITEMS    —— 背包里有什么可以主动放下去当垫子。
 *
 * 倍率来自 Minecraft Wiki 的摔落规则：水/蛛网/细雪/甜浆果/不潜行的粘液块=0，
 * 脚手架（潜行且≥2层）=0，干草/蜂蜜=0.2，床=0.5。
 * 表里没有的方块倍率是未知（null），不猜 1 当已知：选择器在比较时按最坏全额伤害
 * 保守处理，但绝不当成安全落点。潜行/脚手架层数读不到同样按最坏（不减伤）处理。
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

import { waterEvaporatesIn } from './hazards.ts';
import { stripNamespace } from './items.ts';

export interface LandingSurfaceSpec {
  readonly multiplier: number;
  /** 需要潜行才免伤（脚手架）。 */
  readonly requiresSneak?: boolean;
  /** 潜行反而失去免伤（粘液块）。 */
  readonly sneakNegates?: boolean;
  readonly minHeight?: number;
  readonly label: string;
}

/** 落点方块 → 伤害倍率。名字不含命名空间。 */
export const LANDING_SURFACES: Readonly<Record<string, LandingSurfaceSpec>> = Object.freeze({
  water: { multiplier: 0, label: '水' },
  flowing_water: { multiplier: 0, label: '流动的水' },
  cobweb: { multiplier: 0, label: '蜘蛛网' },
  powder_snow: { multiplier: 0, label: '细雪' },
  sweet_berry_bush: { multiplier: 0, label: '甜浆果丛' },
  slime_block: { multiplier: 0, sneakNegates: true, label: '粘液块' },
  scaffolding: { multiplier: 0, requiresSneak: true, minHeight: 2, label: '脚手架' },
  hay_block: { multiplier: 0.2, label: '干草捆' },
  honey_block: { multiplier: 0.2, label: '蜂蜜块' },
  bed: { multiplier: 0.5, label: '床' },
});

export interface LandingContext {
  /** 潜行状态；false = 确定没潜行，null/缺失 = 未知，按最坏（不减伤）处理。 */
  readonly sneaking?: boolean | null;
  /** 脚手架/台阶等落点的高度（格）；未知按 1 层（脚手架不免伤）。 */
  readonly height?: number | null;
}

/** 落点伤害倍率；null = 这个方块不在已知表里，伤害未知。 */
export function landingMultiplier(name: unknown, context: LandingContext = {}): number | null {
  const key = stripNamespace(name);
  if (key === '') return null;
  if (key.endsWith('_bed') || key === 'bed') return 0.5;
  const spec = LANDING_SURFACES[key];
  if (spec == null) return null;
  if (spec.requiresSneak === true && context.sneaking !== true) return 1;
  if (spec.sneakNegates === true && context.sneaking !== false) return 1;
  if (spec.minHeight != null) {
    const height = typeof context.height === 'number' && Number.isFinite(context.height) ? context.height : null;
    if (height == null || height < spec.minHeight) return 1;
  }
  return spec.multiplier;
}

export type CushionMethod = 'fluid' | 'block' | 'entity';
export type CushionCleanup = 'pickup' | 'break' | 'dismount' | 'jump' | 'none';

export interface CushionSpec {
  readonly id: string;
  /** 精确物品名（不含命名空间）。 */
  readonly items: readonly string[];
  /** 按后缀匹配（船、床各色）。 */
  readonly suffix?: string;
  readonly method: CushionMethod;
  readonly multiplier: number;
  /** 越小越可靠；用于同伤害档内的排序。 */
  readonly priority: number;
  /** 水只能主世界用；abor 默认任何维度。 */
  readonly overworldOnly?: boolean;
  readonly cleanup: CushionCleanup;
  /** 真机验证失败的项设为 false，选择器直接跳过。 */
  readonly verified?: boolean;
}

const BOAT_SUFFIX = '_boat';
const BED_SUFFIX = '_bed';

export const CUSHION_ITEMS: readonly CushionSpec[] = Object.freeze([
  {
    id: 'water',
    items: ['water_bucket'],
    method: 'fluid',
    multiplier: 0,
    priority: 0,
    overworldOnly: true,
    cleanup: 'pickup',
  },
  {
    id: 'cobweb',
    items: ['cobweb'],
    method: 'block',
    multiplier: 0,
    priority: 1,
    cleanup: 'break',
  },
  {
    id: 'powder_snow',
    items: ['powder_snow_bucket'],
    method: 'fluid',
    multiplier: 0,
    priority: 2,
    cleanup: 'none',
  },
  {
    id: 'boat',
    items: [
      'oak_boat',
      'spruce_boat',
      'birch_boat',
      'jungle_boat',
      'acacia_boat',
      'dark_oak_boat',
      'mangrove_boat',
      'cherry_boat',
      'bamboo_raft',
      'pale_oak_boat',
    ],
    suffix: BOAT_SUFFIX,
    method: 'entity',
    multiplier: 0,
    priority: 3,
    cleanup: 'dismount',
  },
  {
    id: 'slime',
    items: ['slime_block'],
    method: 'block',
    multiplier: 0,
    priority: 4,
    cleanup: 'jump',
  },
  {
    id: 'scaffolding',
    items: ['scaffolding'],
    method: 'block',
    multiplier: 0,
    priority: 5,
    cleanup: 'none',
  },
  {
    id: 'hay',
    items: ['hay_block'],
    method: 'block',
    multiplier: 0.2,
    priority: 6,
    cleanup: 'none',
  },
  {
    id: 'honey',
    items: ['honey_block'],
    method: 'block',
    multiplier: 0.2,
    priority: 7,
    cleanup: 'none',
  },
  {
    id: 'bed',
    items: [],
    suffix: BED_SUFFIX,
    method: 'block',
    multiplier: 0.5,
    priority: 8,
    cleanup: 'none',
  },
]);

export interface CushionChoice {
  readonly item: string;
  readonly spec: CushionSpec;
  /** 用这件垫具后预计还吃的伤害。 */
  readonly damage: number;
}

function itemMatches(spec: CushionSpec, name: string): boolean {
  if (spec.items.includes(name)) return true;
  return spec.suffix != null && name.endsWith(spec.suffix);
}

/** 原版摔落伤害：按 ceil(fallDistance - 3) 结算——3 格整不受伤，超过 3 格起至少 1 点。 */
export function fallDamage(fallDistance: number): number {
  return Math.max(0, Math.ceil(fallDistance - 3));
}

/**
 * 从背包里挑一个垫具。
 *
 * 规则：先排除维度不可用/未验证的物品；只考虑能比落点本身减少伤害的垫具；
 * 血量已知时能活的优先，同档内按可靠性（priority）排序，再看伤害。
 * 落点倍率未知时不把落点当安全，按最坏全额伤害保守比较；血量未知时不套用依赖
 * 血量的“能活”捷径，也不把未知当满血。
 */
export function selectCushion(
  inventory: readonly string[],
  options: {
    readonly dimension?: string | null;
    readonly health?: number | null;
    readonly fallDistance: number;
    /** null/缺失 = 落点方块倍率未知，按最坏全额伤害保守处理。 */
    readonly landingMultiplier?: number | null;
  },
): CushionChoice | null {
  const rawHealth = options.health;
  const health = typeof rawHealth === 'number' && Number.isFinite(rawHealth) ? rawHealth : null;
  const fall = options.fallDistance;
  if (typeof fall !== 'number' || !Number.isFinite(fall)) return null;
  const base = fallDamage(fall);
  if (base <= 0) return null;

  const rawLanding = options.landingMultiplier;
  const landingKnown = typeof rawLanding === 'number' && Number.isFinite(rawLanding);
  if (landingKnown && rawLanding === 0) return null;
  const landingDamage = landingKnown ? base * rawLanding : null;
  if (landingDamage != null && landingDamage <= 0) return null;
  // 落点伤害未知：无法证明落点安全，也拿不到精确参照，按最坏全额伤害比较。
  const referenceDamage = landingDamage ?? base;

  const names = inventory.map(stripNamespace);
  const candidates: CushionChoice[] = [];
  for (const spec of CUSHION_ITEMS) {
    if (spec.verified === false) continue;
    if (spec.overworldOnly === true && waterEvaporatesIn(options.dimension)) continue;
    const item = names.find((name) => itemMatches(spec, name));
    if (item == null) continue;
    const damage = base * spec.multiplier;
    // 不比落点本人伤害更低的垫具没有意义（同伤害也不消耗）。
    if (!(damage < referenceDamage)) continue;
    candidates.push({ item, spec, damage });
  }
  if (candidates.length === 0) return null;

  // 血量已知：能活的优先；血量未知：没有致命概念，全部候选参与选择。
  const usable = health == null ? candidates : candidates.filter((candidate) => candidate.damage < health);
  const pool = usable.length > 0 ? usable : candidates;
  pool.sort((a, b) => {
    if (health != null) {
      const aFatal = a.damage >= health;
      const bFatal = b.damage >= health;
      if (aFatal !== bFatal) return aFatal ? 1 : -1;
    }
    // 同档先看可靠性，再看伤害。
    if (a.spec.priority !== b.spec.priority) return a.spec.priority - b.spec.priority;
    return a.damage - b.damage;
  });
  return pool[0]!;
}
