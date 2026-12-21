/**
 * 战力评估：纯函数。把"我"和"眼前的怪"折算成两条时间线，给出 打 / 跑 / 不管。
 *
 *   ttk  我杀光它们要几秒 = Σ敌血 / 我的 DPS
 *   ttd  它们杀我要几秒 = 我的有效血 / 它们的 DPS
 *
 * 判决是 `ttd > margin × ttk`。它等价于比较"战力值"，但拆开之后每一项都有
 * 物理意义，回执里能逐项写清楚。
 *
 * 边界：苦力怕（爆炸是二值事件）、不认识的怪、血太少 —— 一律跑，不赌。
 */

import { createRequire } from 'node:module';
import { normalizeItemName } from './items.ts';

export interface MobProfile {
  hp: number;
  /** 单次伤害。 */
  damage: number;
  /** 两次攻击间隔（秒）。 */
  intervalSec: number;
  /** 爆炸是二值事件，不适用时间线模型。 */
  explosive?: boolean;
  /** 杀了能拿食物（牛羊猪鸡兔等）。 */
  food?: boolean;
}

/** 兜底表（普通难度）。只用于"眼前是什么、大概多强"的估算，不追求逐版本精确。 */
export const MOB_PROFILES: Readonly<Record<string, MobProfile>> = Object.freeze({
  // ── 主世界怪物 ──
  zombie: { hp: 20, damage: 3, intervalSec: 1.0 },
  husk: { hp: 20, damage: 3, intervalSec: 1.0 },
  drowned: { hp: 20, damage: 3, intervalSec: 1.0 },
  zombie_villager: { hp: 20, damage: 3, intervalSec: 1.0 },
  skeleton: { hp: 20, damage: 3, intervalSec: 2.0 },
  stray: { hp: 20, damage: 3, intervalSec: 2.0 },
  bogged: { hp: 16, damage: 2, intervalSec: 2.0 },
  wither_skeleton: { hp: 20, damage: 4, intervalSec: 1.0 },
  spider: { hp: 16, damage: 2, intervalSec: 1.0 },
  cave_spider: { hp: 12, damage: 2, intervalSec: 1.0 },
  silverfish: { hp: 8, damage: 1, intervalSec: 1.0 },
  endermite: { hp: 8, damage: 2, intervalSec: 1.0 },
  slime: { hp: 16, damage: 2, intervalSec: 1.0 },
  magma_cube: { hp: 16, damage: 4, intervalSec: 1.0 },
  creeper: { hp: 20, damage: 0, intervalSec: 0, explosive: true },
  witch: { hp: 26, damage: 0, intervalSec: 0 },
  phantom: { hp: 20, damage: 3, intervalSec: 2.0 },
  guardian: { hp: 30, damage: 4, intervalSec: 2.0 },
  elder_guardian: { hp: 80, damage: 6, intervalSec: 2.0 },
  shulker: { hp: 30, damage: 4, intervalSec: 2.0 },
  pillager: { hp: 24, damage: 3, intervalSec: 2.0 },
  vindicator: { hp: 24, damage: 5, intervalSec: 1.0 },
  evoker: { hp: 24, damage: 5, intervalSec: 2.0 },
  illusioner: { hp: 32, damage: 3, intervalSec: 2.0 },
  vex: { hp: 14, damage: 4, intervalSec: 1.0 },
  ravager: { hp: 100, damage: 12, intervalSec: 2.0 },
  warden: { hp: 500, damage: 30, intervalSec: 2.0 },
  // ── 下界 ──
  blaze: { hp: 20, damage: 6, intervalSec: 1.0 },
  ghast: { hp: 10, damage: 17, intervalSec: 3.0 },
  hoglin: { hp: 40, damage: 6, intervalSec: 1.0 },
  zoglin: { hp: 40, damage: 6, intervalSec: 1.0 },
  piglin_brute: { hp: 50, damage: 8, intervalSec: 1.0 },
  // ── Boss ──
  wither: { hp: 300, damage: 8, intervalSec: 2.0 },
  ender_dragon: { hp: 200, damage: 12, intervalSec: 2.0 },
  // ── 食物动物：不还手，杀了掉肉 ──
  cow: { hp: 10, damage: 0, intervalSec: 0, food: true },
  mooshroom: { hp: 10, damage: 0, intervalSec: 0, food: true },
  pig: { hp: 10, damage: 0, intervalSec: 0, food: true },
  sheep: { hp: 8, damage: 0, intervalSec: 0, food: true },
  chicken: { hp: 4, damage: 0, intervalSec: 0, food: true },
  rabbit: { hp: 3, damage: 0, intervalSec: 0, food: true },
  cod: { hp: 3, damage: 0, intervalSec: 0, food: true },
  salmon: { hp: 3, damage: 0, intervalSec: 0, food: true },
});

/** 不认识的怪：按注册表 category 兜底。只兜 Hostile——不认识的 Passive 不乱打。 */
const UNKNOWN_HOSTILE: MobProfile = { hp: 20, damage: 3, intervalSec: 1.0 };

/**
 * 主手物品的单次攻击伤害（含玩家自带的 1 点；未附魔、满冷却）。
 * 空手 / 不认识的物品 = 1（空手的 4 是 DPS，不是单次伤害）。
 */
const WEAPON_DAMAGE: Readonly<Record<string, number>> = {
  wooden_sword: 4,
  stone_sword: 5,
  iron_sword: 6,
  golden_sword: 4,
  diamond_sword: 7,
  netherite_sword: 8,
  wooden_pickaxe: 2,
  stone_pickaxe: 3,
  iron_pickaxe: 4,
  golden_pickaxe: 2,
  diamond_pickaxe: 5,
  netherite_pickaxe: 6,
  wooden_axe: 7,
  stone_axe: 9,
  iron_axe: 9,
  golden_axe: 7,
  diamond_axe: 9,
  netherite_axe: 10,
  wooden_shovel: 2.5,
  stone_shovel: 3.5,
  iron_shovel: 4.5,
  golden_shovel: 2.5,
  diamond_shovel: 5.5,
  netherite_shovel: 6.5,
};

/** 各物品的攻击速度（次/秒）；空手 4。 */
const ATTACK_SPEED: Readonly<Record<string, number>> = {
  wooden_sword: 1.6,
  stone_sword: 1.6,
  iron_sword: 1.6,
  golden_sword: 1.6,
  diamond_sword: 1.6,
  netherite_sword: 1.6,
  wooden_pickaxe: 1.2,
  stone_pickaxe: 1.2,
  iron_pickaxe: 1.2,
  golden_pickaxe: 1.2,
  diamond_pickaxe: 1.2,
  netherite_pickaxe: 1.2,
  wooden_axe: 0.8,
  stone_axe: 0.8,
  iron_axe: 0.9,
  golden_axe: 1,
  diamond_axe: 1,
  netherite_axe: 1,
  wooden_shovel: 1,
  stone_shovel: 1,
  iron_shovel: 1,
  golden_shovel: 1,
  diamond_shovel: 1,
  netherite_shovel: 1,
};

/** 各部位护甲点数（与原版一致）。身上没有就按 0。 */
const ARMOR_POINTS: Readonly<Record<string, number>> = {
  leather_helmet: 1,
  leather_chestplate: 3,
  leather_leggings: 2,
  leather_boots: 1,
  chainmail_helmet: 2,
  chainmail_chestplate: 5,
  chainmail_leggings: 4,
  chainmail_boots: 1,
  iron_helmet: 2,
  iron_chestplate: 6,
  iron_leggings: 5,
  iron_boots: 2,
  golden_helmet: 2,
  golden_chestplate: 5,
  golden_leggings: 3,
  golden_boots: 1,
  diamond_helmet: 3,
  diamond_chestplate: 8,
  diamond_leggings: 6,
  diamond_boots: 3,
  netherite_helmet: 3,
  netherite_chestplate: 8,
  netherite_leggings: 6,
  netherite_boots: 3,
  turtle_helmet: 2,
};

/** 四个护甲槽（头/胸/腿/脚）→ 护甲点数。 */
export function armorPoints(slots: readonly (string | null | undefined)[]): number {
  let total = 0;
  for (const name of slots) {
    if (name == null) continue;
    total += ARMOR_POINTS[normalizeItemName(name)] ?? 0;
  }
  return total;
}

/** 打到多稳才上：ttd 至少是 ttk 的 1.5 倍。 */
const SAFETY_MARGIN = 1.5;

/**
 * 怪的跟随/仇恨距离（follow_range）；没列出的按 16。
 * 战斗/逃跑用它算“安全距离”：跟丢之后再留一点余量，防止随机游荡又撞进仇恨范围。
 */
export const FOLLOW_RANGE: Readonly<Record<string, number>> = {
  zombie: 35,
  husk: 35,
  drowned: 35,
  zombie_villager: 35,
  skeleton: 16,
  stray: 16,
  bogged: 16,
  spider: 16,
  cave_spider: 16,
  creeper: 16,
  enderman: 64,
  endermite: 16,
  silverfish: 16,
  slime: 16,
  magma_cube: 16,
  phantom: 64,
  ghast: 64,
  blaze: 16,
  wither: 40,
  ender_dragon: 64,
};

/** 安全距离 = 仇恨距离 × 这个略大于 1 的系数。 */
export const FLEE_SAFE_FACTOR = 1.25;

/** 这只怪的安全距离：跟丢它之后还要再拉开的距离。 */
export function safeDistanceFor(name: string): number {
  const range = FOLLOW_RANGE[normalizeItemName(name)] ?? 16;
  return range * FLEE_SAFE_FACTOR;
}

/** 是否已经安全：每只怪都超出它自己的安全距离（没有怪也算安全）。 */
export function isSafeFrom(hostiles: readonly MobSighting[]): boolean {
  return hostiles.every((mob) => mob.distance > safeDistanceFor(mob.name));
}

/** 我方现状：时间线模型只需要血量、护甲与武器。 */
export interface CombatSelf {
  health: number;
  /** 护甲点数（0–20）。每点减 4% 伤害，最多 80%。 */
  armor?: number;
  /** 手上武器名字（用来查伤害）。 */
  weapon?: string | null;
}

/** 一只被看到的目标，字段是 `MOB_PROFILES` 查表后的结果。 */
export interface MobSighting {
  id: number;
  name: string;
  distance: number;
  position: { x: number; y: number; z: number };
  hp: number;
  damage: number;
  intervalSec: number;
  explosive: boolean;
  /** hostile = 会还手；food = 食物动物（不还手）。缺省按 hostile 处理。 */
  kind?: 'hostile' | 'food';
  /** 目标是否在水里（水里/陆上不在同一层就打不着）。 */
  inWater?: boolean;
  /** 这只怪当前是否能/已经能被它的仇恨机制锁定到机器人（不是固定半径的直线距离）。 */
  aggro?: boolean;
}

const require = createRequire(import.meta.url);
const { Vec3 } = require('vec3') as { Vec3: new (x: number, y: number, z: number) => unknown };

/** 水里的生物：鱼、鱿鱼、海豚、守卫者、溺尸等——它们只在同一水层里才打得着。 */
const AQUATIC_MOBS = new Set([
  'cod',
  'salmon',
  'tropical_fish',
  'pufferfish',
  'squid',
  'glow_squid',
  'dolphin',
  'guardian',
  'elder_guardian',
  'drowned',
  'turtle',
  'axolotl',
  'tadpole',
]);

/** 生物是不是在水里（名字本身就 aquatic，或者脚下/身体所在格是水）。 */
export function isInWaterLike(
  bot: ScanBotLike,
  position: { x: number; y: number; z: number },
  name?: string | null,
): boolean {
  if (name != null && AQUATIC_MOBS.has(String(name))) return true;
  const blockAt = (bot as { blockAt?: (pos: unknown) => { name?: string } | null }).blockAt;
  if (typeof blockAt !== 'function') return false;
  for (const y of [position.y + 0.1, position.y + 0.9]) {
    try {
      const block = blockAt.call(bot, new Vec3(position.x, y, position.z));
      const name2 = String(block?.name ?? '');
      if (name2 === 'water' || name2 === 'flowing_water') return true;
    } catch {
      // 读不到就当作不在水里。
    }
  }
  return false;
}

/** 从 bot 的实体表里扫生物所需的最小接口（假 bot 也能用）。 */
export interface ScanBotLike {
  entity?: { id?: number; position?: { x: number; y: number; z: number }; eyeHeight?: number; height?: number };
  entities?: Record<
    string,
    {
      id: number;
      name?: string;
      position?: { x: number; y: number; z: number };
      height?: number;
      /** 引擎若暴露当前仇恨目标（实体或 id），以它为准判断“已锁定”。 */
      target?: unknown;
      targetId?: unknown;
    }
  >;
  /** mineflayer 的注册表：不认识的生物按 category 兜底（只兜 Hostile）。 */
  registry?: { entitiesByName?: Record<string, { category?: unknown } | undefined> };
  /** 世界读取：用于判断怪的视线有没有被实心方块挡住。缺省（假 bot）按无遮挡处理。 */
  blockAt?: (pos: unknown, extra?: boolean) => { name?: string; boundingBox?: unknown; transparent?: unknown } | null;
}

/** 实心方块挡视线：空气、液体、可穿透方块不挡；读不到世界时按能看见处理（不猜看不见）。 */
function visionBlocking(
  block: { name?: string; boundingBox?: unknown; transparent?: unknown } | null | undefined,
): boolean {
  if (block == null) return false;
  if (block.boundingBox !== 'block') return false;
  if (block.transparent === true) return false;
  return true;
}

function lineOfSightBlocked(
  bot: ScanBotLike,
  from: { x: number; y: number; z: number },
  to: { x: number; y: number; z: number },
): boolean {
  if (typeof bot.blockAt !== 'function') return false;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  const dist = Math.hypot(dx, dy, dz);
  const steps = Math.max(1, Math.ceil(dist / 0.3));
  for (let i = 1; i < steps; i += 1) {
    const t = i / steps;
    const x = Math.floor(from.x + dx * t);
    const y = Math.floor(from.y + dy * t);
    const z = Math.floor(from.z + dz * t);
    let block: ReturnType<NonNullable<ScanBotLike['blockAt']>>;
    try {
      block = bot.blockAt(new Vec3(x, y, z), false) ?? null;
    } catch {
      return false; // 读不到世界不能证明被挡
    }
    if (visionBlocking(block)) return true;
  }
  return false;
}

function hasLineOfSight(
  bot: ScanBotLike,
  raw: { position?: { x: number; y: number; z: number }; height?: number },
  selfPos: { x: number; y: number; z: number },
): boolean {
  if (raw.position == null) return false;
  if (typeof bot.blockAt !== 'function') return true;
  const mobHeight = Number(raw.height);
  const from = {
    x: raw.position.x,
    y: raw.position.y + (Number.isFinite(mobHeight) && mobHeight > 0 ? mobHeight * 0.9 : 1.62),
    z: raw.position.z,
  };
  const eye = Number(bot.entity?.eyeHeight);
  const targets = [
    { x: selfPos.x, y: selfPos.y + (Number.isFinite(eye) && eye > 0 ? eye : 1.62), z: selfPos.z },
    { x: selfPos.x, y: selfPos.y + 0.9, z: selfPos.z },
  ];
  return targets.some((target) => !lineOfSightBlocked(bot, from, target));
}

/**
 * 这只怪能不能把仇恨锁定到机器人身上（或已经锁定）。
 *
 * 判定依据是游戏里的仇恨机制，而不是统一的固定半径/直线距离：
 *   1. 已经锁定机器人（实体暴露 target）→ 是威胁，哪怕暂时隔墙；
 *   2. 距离超过这只怪自己的跟随/仇恨距离（FOLLOW_RANGE，缺省 16）→ 锁不到；
 *   3. 中间有实心方块挡住视线 → 锁不到。
 */
export function canMobLockAggro(
  bot: ScanBotLike,
  raw: {
    id: number;
    name?: string;
    position?: { x: number; y: number; z: number };
    height?: number;
    target?: unknown;
    targetId?: unknown;
  },
): boolean {
  const self = bot.entity;
  const selfPos = self?.position;
  if (self == null || selfPos == null || raw.position == null) return false;
  const rawTarget = raw.target;
  const targetId =
    rawTarget != null && typeof rawTarget === 'object'
      ? (rawTarget as { id?: unknown }).id
      : (rawTarget ?? raw.targetId);
  if (targetId != null && self.id != null && Number(targetId) === Number(self.id)) return true;
  const name = raw.name ?? '';
  const range = FOLLOW_RANGE[normalizeItemName(name)] ?? 16;
  const distance = Math.hypot(raw.position.x - selfPos.x, raw.position.y - selfPos.y, raw.position.z - selfPos.z);
  if (distance > range) return false;
  return hasLineOfSight(bot, raw, selfPos);
}

/** 从 bot 的实体表里扫出所有认识的生物（怪物 + 食物动物；中立怪跳过）。 */
export function scanTargets(bot: ScanBotLike, radius = 16): MobSighting[] {
  const self = bot.entity?.position;
  const selfId = bot.entity?.id;
  if (self == null) return [];
  const out: MobSighting[] = [];
  for (const raw of Object.values(bot.entities ?? {})) {
    if (raw == null || raw.id === selfId || raw.name == null || raw.position == null) continue;
    const category = bot.registry?.entitiesByName?.[raw.name]?.category;
    const isUnknownHostile = typeof category === 'string' && category.toLowerCase() === 'hostile';
    const profile = MOB_PROFILES[raw.name] ?? (isUnknownHostile ? UNKNOWN_HOSTILE : null);
    if (profile == null) continue;
    const distance = Math.hypot(raw.position.x - self.x, raw.position.y - self.y, raw.position.z - self.z);
    if (distance > radius) continue;
    out.push({
      id: raw.id,
      name: raw.name,
      distance,
      position: raw.position,
      hp: profile.hp,
      damage: profile.damage,
      intervalSec: profile.intervalSec,
      explosive: profile.explosive === true,
      kind: profile.food === true ? 'food' : 'hostile',
      inWater: isInWaterLike(bot, raw.position, raw.name),
      aggro: profile.food === true ? false : canMobLockAggro(bot, raw),
    });
  }
  return out.sort((a, b) => a.distance - b.distance);
}

/**
 * 威胁集合（战斗力计算/危险判定/撤退触发的唯一口径）：只包含能锁定或已锁定仇恨的敌对目标。
 * 食物动物不算威胁；墙后看不到、超出各自仇恨范围的怪不算。
 */
export function scanThreats(bot: ScanBotLike, radius = 96): MobSighting[] {
  return scanTargets(bot, radius).filter((target) => target.kind !== 'food' && target.aggro === true);
}

export interface CombatPlan {
  action: 'engage' | 'flee' | 'ignore';
  /** 我杀光它们要几秒。 */
  ttk: number;
  /** 它们杀我要几秒。 */
  ttd: number;
  reason: string;
}

/** 武器单次伤害；空手/不认识的物品按 1 算。 */
export function weaponDamage(weapon: string | null | undefined): number {
  if (weapon == null) return 1;
  const key = normalizeItemName(weapon);
  return WEAPON_DAMAGE[key] ?? 1;
}

/** 实际 DPS = 单次伤害 × 攻击速度；ttk/战力比较必须用这个，不能用单次伤害。 */
export function weaponDps(weapon: string | null | undefined): number {
  if (weapon == null) return 4; // 空手 1 伤害 × 4 次/秒
  const key = normalizeItemName(weapon);
  return Math.round((WEAPON_DAMAGE[key] ?? 1) * (ATTACK_SPEED[key] ?? 4) * 100) / 100;
}

/** Java 版生物受击后有 10 tick（0.5s）无敌时间：同一目标每秒最多吃 2 次伤害。 */
const MOB_HURT_COOLDOWN_SEC = 0.5;

/**
 * 对生物的有效 DPS：不能只看挥击速度，还要算目标的受击无敌帧。
 *
 * 单目标上限 = 单次伤害 / 0.5s；多目标可以轮流打，总上限 = 各目标上限之和。
 * 所以空手挥 4 次/秒也只有 2 DPS（隔一次被无敌帧吃掉）；石剑 5 伤害 × 1.6
 * 次/秒 = 8 DPS，低于上限 5/0.5 = 10，不受无敌帧影响。
 */
export function effectiveDps(weapon: string | null | undefined, targetCount = 1): number {
  const count = Math.max(1, Math.floor(targetCount));
  const perTargetCap = weaponDamage(weapon) / MOB_HURT_COOLDOWN_SEC;
  return Math.round(Math.min(weaponDps(weapon), perTargetCap * count) * 100) / 100;
}

/**
 * 战斗力：一个能横向比较的单值（越大越强）。
 *
 *   power = 每秒伤害 × 有效血 / 10
 *
 * 有效血 = 血量 / (1 - 护甲减伤)；DPS 用“对单只生物的有效 DPS”（含 0.5s 无敌帧）。
 * 空手 20 血 ≈ 4；铁剑 20 血 ≈ 19。它不替代 ttk/ttd（那个才决定打不打），
 * 只用于回执里给模型一个"我现在大概多能打"的直观数。
 */
export function combatPower(self: CombatSelf): number {
  const dps = effectiveDps(self.weapon, 1);
  const reduction = Math.min(0.8, Math.max(0, self.armor ?? 0) * 0.04);
  const effectiveHp = self.health / (1 - reduction);
  return Math.round((dps * effectiveHp) / 10);
}

/**
 * 单只目标的战斗力：每秒伤害 × 血量 / 10，用来排"见啥打啥"的先后顺序。
 * 食物动物伤害为 0 → 排在最后；苦力怕的威胁是二值的，单独排最前。
 */
export function mobProfilePower(profile: MobProfile): number {
  if (profile.explosive === true) return 100;
  const dps = profile.intervalSec <= 0 ? 0 : profile.damage / profile.intervalSec;
  return Math.round(((dps * profile.hp) / 10) * 10) / 10;
}

/** 单只目标的威胁值；用于“先打谁”的排序，与 assessCombat 的 ttk/ttd 无关。 */
export function mobPower(mob: MobSighting): number {
  return mobProfilePower({
    hp: mob.hp,
    damage: mob.damage,
    intervalSec: mob.intervalSec,
    explosive: mob.explosive,
  });
}

/**
 * `mobs` 是 `scanTargets` 的结果（按 kind 区分会还手的怪与食物动物）。
 * 只有食物动物时直接判"打"：它们不还手，打猎不需要战力比较。
 */
export function assessCombat(self: CombatSelf, mobs: readonly MobSighting[]): CombatPlan {
  const hostiles = mobs.filter((mob) => mob.kind !== 'food');
  if (hostiles.length === 0) {
    if (mobs.length === 0) {
      return { action: 'ignore', ttk: 0, ttd: Number.POSITIVE_INFINITY, reason: '眼前没有会主动打我的怪' };
    }
    const ttk = mobs.reduce((sum, mob) => sum + mob.hp, 0) / effectiveDps(self.weapon, mobs.length);
    return { action: 'engage', ttk, ttd: Number.POSITIVE_INFINITY, reason: `${mobs.length} 只食物动物，不还手` };
  }

  if (hostiles.some((mob) => mob.explosive)) {
    return { action: 'flee', ttk: 0, ttd: 0, reason: '苦力怕会炸，不能拼' };
  }
  if (self.health <= 6) {
    // “先撤”不进 reason：撤退是 wrapper（“开撤：…”）表达的动作，理由只带事实。
    return { action: 'flee', ttk: 0, ttd: 0, reason: `自己只有 ${Math.round(self.health)} 血` };
  }

  const myDps = effectiveDps(self.weapon, hostiles.length);
  const ttk = hostiles.reduce((sum, mob) => sum + mob.hp, 0) / myDps;
  const incomingDps = hostiles.reduce((sum, mob) => sum + (mob.intervalSec <= 0 ? 0 : mob.damage / mob.intervalSec), 0);
  // 原版护甲：每点减 4% 伤害，最多减 80%（满甲有效血 = 5 倍）。
  const reduction = Math.min(0.8, Math.max(0, self.armor ?? 0) * 0.04);
  const effectiveHp = self.health / (1 - reduction);
  const ttd = incomingDps <= 0 ? Number.POSITIVE_INFINITY : effectiveHp / incomingDps;

  const round = (value: number): number => (Number.isFinite(value) ? Math.round(value * 10) / 10 : value);
  const describe = `${hostiles.length} 只怪：我杀光要 ${round(ttk)}s，它们杀我要 ${round(ttd)}s`;

  if (ttd > ttk * SAFETY_MARGIN) return { action: 'engage', ttk, ttd, reason: describe };
  return { action: 'flee', ttk, ttd, reason: `${describe}，不划算` };
}
