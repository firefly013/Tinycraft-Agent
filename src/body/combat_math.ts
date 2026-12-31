/**
 * 原版 1.21.4 战斗数学：真实物品属性修饰、附魔、护甲/韧性、状态效果与生物攻击档案。
 *
 * 数值来源（均取自本机 server-1.21.4.jar 字节码与数据）：
 * - 玩家基础属性：攻击伤害 1.0、攻击速度 4.0；物品 attribute_modifiers 提供修饰值，
 *   按原版属性修饰顺序 (base + Σadd) × (1 + Σmultiply_base) × Π(1 + multiply_total) 合成。
 * - 物品组件：attribute_modifiers 组件显式存在（含空组件）或被 `item.removedComponents` 移除时，
 *   完全替代物品默认组件——缺失的属性按玩家基础值计算，不回退 VANILLA_ITEM_DATA；只有组件
 *   既未提供也未移除时才回退原版物品默认数据。
 * - 重锤（MaceItem）：下落 > 1.5 格触发猛击，前 3 格每格 +4、3–8 格每格 +2、8 格后每格 +1；
 *   密度附魔每级每下落格再 +0.5（smash_damage_per_fallen_block）；破甲附魔（breach）每级把
 *   目标护甲有效率直接减去 0.15（CombatRules.getDamageAfterAbsorb → modifyArmorEffectiveness，
 *   下限 0）。
 * - 三叉戟（TridentItem/ThrownTrident）：近战基础 9 / 1.1；投掷基础伤害 8.0，最短 10 tick
 *   蓄力（0.5s，即最高 2 次/秒）；投掷仍吃武器附魔（impaling 等）。身体战斗只走近战
 *   （attack/mineflayer-pvp，没有投掷三叉戟动作），所以运行时自身上下文只传重锤下落高度，
 *   `WeaponAttackContext.thrown` 仅由显式投掷伤害计算传入。
 * - 弓/弩与远程附魔：装备可读时按主手武器类别筛选远程模式（弓→箭、弩→弩箭、三叉戟→投掷），
 *   持可发射弹射武器（弓/弩）时不采用原版被禁用的近战模式；未知主手物品保守保留档案模式。
 *   Power 对箭伤害线性 +1 + 0.5×(等级−1)（1.21.4 power 附魔数据，V 级 +3）；Quick Charge 把弩
 *   蓄力从 25t 降为 floor((1.25−0.25×等级)×20)t，周期相应减少（CrossbowItem.getChargeDuration）。
 * - 附魔：
 *   · sharpness：线性 1.0 + 0.5×(等级-1)（V 级 = +3）；
 *   · smite：亡灵（#skeletons + #zombies + wither + phantom）每级 +2.5；
 *   · bane_of_arthropods：节肢动物（bee/endermite/silverfish/spider/cave_spider）每级 +2.5；
 *   · impaling：水生（#aquatic）每级 +2.5；
 *   · protection 类减伤（1.21.4 数据驱动条件效果，Enchantments bootstrap + damage type 标签核对）：
 *     protection 每级 1 EPF，对除 #bypasses_invulnerability（out_of_world/generic_kill）外的全部
 *     来源生效（怪物伤害恒生效）；fire/blast/projectile_protection 每级 2 EPF，只分别对
 *     #is_fire/#is_explosion/#is_projectile 的伤害类型生效；feather_falling 每级 3 EPF，只对
 *     #is_fall 生效。多标签来源（如火球 fireball ∈ #is_fire 且 ∈ #is_projectile）同时匹配
 *     多个保护附魔，EPF 相加后上限 20，减伤 ×(1−EPF/25)（CombatRules.getDamageAfterMagicAbsorb），
 *     顺序在护甲与抗性提升之后；#bypasses_enchantments（sonic_boom）跳过全部保护减伤，
 *     #bypasses_armor（indirect_magic/sonic_boom）跳过护甲。
 * - 护甲减伤：CombatRules.getDamageAfterAbsorb（2 + toughness/4；clamp(armor - damage/f, armor×0.2, 20)/25）；
 *   之后是抗性提升（每级 5%，等级 5 起归零）与保护类附魔；破甲附魔在护甲后按有效比例扣减。
 * - 状态效果（等级 = amplifier + 1）：力量每级 +3 攻击伤害，虚弱每级 -4 攻击伤害（最低 0），
 *   抗性提升每级 -5% 伤害，吸收每级 4 点额外生命（AbsorptionMobEffect 4×(1+amplifier)）。
 * - 生物攻击档案：VANILLA_MOB_ATTACKS 覆盖全部已知敌对/中立生物（普通难度数值、AI 周期、
 *   来源标签与绕过标签）；mobCombatStats 在档案之上叠加实体属性/装备：
 *   · 主手武器属性修饰与附魔（锋利等攻击方附魔）进入近战伤害；弓/弩附魔进入远程模式；
 *     护甲装备的属性修饰与附魔（保护等）进入有效防御；实时属性包优先（服务器同步属性视为
 *     已含装备修饰，避免重复叠加）；
 *   · 守卫者/远古守卫者受击反伤（thorns，2.0，generic）作为独立攻击方式入档，metadata[16]
 *     moving=true 时按原版收起尖刺移除；metadata 读不到时按最坏情况保留反伤（不因未知降低威胁）；
 *     史莱姆/岩浆怪 metadata[16] 体型可读时按原版覆盖典型值（生命 size²；史莱姆体型 ≤1 不造成
 *     伤害、否则伤害 = size；岩浆怪伤害 = size+2、护甲 3×size）；体型读不到时战斗数值标为
 *     `known=false`（未知，保留非零占位值但不用于判定可打/安全）；
 *   · 未知物种没有原版档案，保留非原版非零占位估算并标 `known=false`，绝不按零威胁/安全处理；
 *   · 无档案的已知生物用 attack_damage 属性近战兜底：1s 周期是近似估计（AI 周期未入档），
 *     攻击方式标 `known=false` 并在 note 中明示；实时 attack_speed 可读时周期改用实时值；
 *   · 实时 attack_damage 但读不到 attack_speed 时同样用 1s 近似周期，标 `known=false`；
 *   · Vex 原版无固定攻击冷却，档案里的 1s 是近似估计，同样标 `known=false`；
 *
 * 物品输入只接受 1.21.4 真实协议形态：名称 + 组件表（components / componentMap）；
 * 属性修饰、附魔与显式移除语义都经物品层（items.ts）读取；没有旧的顶层字段回退分支。
 * 读不到的字段不编造：未知物品返回 null / 空护甲；未知附魔 id 保留在 profile 中但不参与数值计算。
 */
import {
  GUARDIAN_MOVING_METADATA_INDEX,
  MACE_SMASH_MIN_FALL_DISTANCE,
  SLIME_SIZE_METADATA_INDEX,
  TRIDENT_THROW_MIN_CHARGE_TICKS,
  TRIDENT_THROWN_DAMAGE,
  VANILLA_MOB_ATTACKS,
  damageTypeTraits,
  readEntityAttribute,
  vanillaItemData,
  vanillaMobData,
  type DamageKind,
  type DamageSourceTraits,
  type DamageTypeId,
  type VanillaMobAttackMode,
  type VanillaMobAttackProfile,
  type VanillaMobData,
} from './vanilla_data.ts';
import { isItemComponentRemoved, normalizeItemName, readItemComponent, readItemIdentity } from './items.ts';
import type { MobSighting } from './threat.ts';

export interface WeaponCombatProfile {
  attackDamage: number;
  attackSpeed: number;
  enchantments: Readonly<Record<string, number>>;
}

/** 武器攻击上下文：重锤下落高度、三叉戟投掷模式。 */
export interface WeaponAttackContext {
  /** 攻击者下落高度（格）；重锤仅 > 1.5 格触发猛击加成（MaceItem.canSmashAttack）；运行时由身体按 tick 跟踪。 */
  fallDistance?: number;
  /** 三叉戟按投掷模式读取（ThrownTrident 基础伤害 8.0；最短 10t 蓄力）；身体不投掷，仅显式投掷计算传入。 */
  thrown?: boolean;
}

export interface ArmorCombatProfile {
  armor: number;
  armorToughness: number;
  enchantments: Readonly<Record<string, number>>;
}

export interface CombatEffects {
  strength?: number;
  weakness?: number;
  resistance?: number;
  absorption?: number;
}

export interface CombatSelf {
  health: number;
  absorption?: number;
  weapon: WeaponCombatProfile | null;
  armor: ArmorCombatProfile;
  effects?: CombatEffects;
}

/** 主手物品类别（1.21.4 武器类别；用于按原版战斗目标/可发射弹射武器筛选攻击模式）。 */
export type HeldWeaponKind = 'empty' | 'melee' | 'bow' | 'crossbow' | 'trident' | 'unknown';

/** 生物装备解析结果：主手武器、类别与附魔、四槽护甲与主手属性修饰的伤害增量。 */
export interface MobEquipmentEffects {
  /** 主手近战武器档案（含附魔与 WeaponAttackContext 修正）；空手、无近战属性的弓/弩、未知物品为 null。 */
  weapon: WeaponCombatProfile | null;
  /** 主手物品类别：空手/近战/弓/弩/三叉戟/未知；装备未知不产生该对象。 */
  heldKind: HeldWeaponKind;
  /** 主手物品附魔（含弓/弩等无近战属性物品；Power/Quick Charge 由远程模式消费）。 */
  heldEnchantments: Readonly<Record<string, number>>;
  /** 护甲槽合计的护甲、韧性与附魔。 */
  armor: ArmorCombatProfile;
  /** 主手武器属性修饰的攻击伤害增量（readWeaponProfile().attackDamage − 玩家基础 1）；空手/已知无修饰物品 0、未知物品 null。 */
  weaponAttackDamageModifier: number | null;
}

export interface MobCombatStats {
  /** 战斗数值是否全部来自原版 1.21.4 数据/实体实时读数；false 表示含未知占位或近似周期估算（不得据此判可打/安全）。 */
  known: boolean;
  hp: number;
  /** 主攻击单次伤害（attacks[0] 的视图；战斗评估使用全部 attacks）。 */
  damage: number;
  /** 主攻击周期（attacks[0] 的视图）。 */
  intervalSec: number;
  /** 苦力怕式二值爆炸威胁（引信必炸，不可对拼）。 */
  explosive: boolean;
  /** 主攻击是否远程（attacks[0] 的视图）。 */
  ranged: boolean;
  /** 主攻击是否原版特殊攻击（attacks[0] 的视图）。 */
  special: boolean;
  armor: number;
  armorToughness: number;
  /** 护甲附魔（装备护甲槽合计；保护等进入有效防御）。 */
  armorEnchantments: Readonly<Record<string, number>>;
  /** 全部适用攻击方式（主攻击在最前，含装备/属性修正后的伤害与周期；来源由 damageType 派生）。 */
  attacks: readonly VanillaMobAttackMode[];
}

export interface CombatSelfInput {
  health: number;
  absorption?: number;
  heldItem?: unknown;
  armorItems?: readonly unknown[];
  /** 重锤下落高度/三叉戟投掷模式等武器上下文。 */
  weaponContext?: WeaponAttackContext;
  effectsEntity?: unknown;
  registry?: unknown;
}

/** Java 版生物受击后有 10 tick（0.5s）无敌时间：同一目标每秒最多吃 2 次伤害。 */
export const MOB_HURT_COOLDOWN_SEC = 0.5;

const PLAYER_BASE_ATTACK_DAMAGE = 1;
const PLAYER_BASE_ATTACK_SPEED = 4;
const EMPTY_ENCHANTMENTS: Readonly<Record<string, number>> = Object.freeze({});
const EMPTY_ARMOR: ArmorCombatProfile = Object.freeze({
  armor: 0,
  armorToughness: 0,
  enchantments: EMPTY_ENCHANTMENTS,
});

/** 原版 1.21.4 #minecraft:undead（#skeletons + #zombies + wither + phantom）。 */
const UNDEAD_MOBS: ReadonlySet<string> = new Set([
  'skeleton',
  'stray',
  'wither_skeleton',
  'skeleton_horse',
  'bogged',
  'zombie_horse',
  'zombie',
  'zombie_villager',
  'zombified_piglin',
  'zoglin',
  'drowned',
  'husk',
  'wither',
  'phantom',
]);

/** 原版 1.21.4 #minecraft:arthropod / sensitive_to_bane_of_arthropods。 */
const ARTHROPOD_MOBS: ReadonlySet<string> = new Set(['bee', 'endermite', 'silverfish', 'spider', 'cave_spider']);

/** 原版 1.21.4 #minecraft:aquatic / sensitive_to_impaling。 */
const AQUATIC_MOBS: ReadonlySet<string> = new Set([
  'turtle',
  'axolotl',
  'guardian',
  'elder_guardian',
  'cod',
  'pufferfish',
  'salmon',
  'tropical_fish',
  'dolphin',
  'squid',
  'glow_squid',
  'tadpole',
]);

/**
 * 未知物种（无原版档案）的非原版占位攻击档：仅用于保持非零威胁（快照/排序），
 * `known=false` 明确告知调用方这些数值不可信；战斗评估据此直接撤，不判可打。
 */
const UNKNOWN_HOSTILE_ATTACK: VanillaMobAttackMode = Object.freeze({
  attack: 'melee',
  damage: 3,
  intervalSec: 1,
  damageType: 'mob_attack',
  ranged: false,
  special: false,
  known: false,
  note: '未知物种无原版攻击档案：非原版非零占位估算（known=false，不可据此判可打）',
});

const GENERIC_DAMAGE_TRAITS: DamageSourceTraits = Object.freeze({
  kinds: Object.freeze(['generic']) as readonly DamageKind[],
  bypassesArmor: false,
  bypassesEnchantments: false,
});

/** 未知物种的占位生命（非原版数值，仅保证非零显示；配套 known=false）。 */
const UNKNOWN_HOSTILE_HP = 20;

/** 1.21.4 属性注册表 id（registry 缺省时的原版兜底）：armor/toughness/attack_damage/attack_speed。 */
const VANILLA_ATTRIBUTE_IDS: Readonly<Record<number, AttributeKey>> = Object.freeze({
  0: 'armor',
  1: 'armor_toughness',
  2: 'attack_damage',
  4: 'attack_speed',
});

/** 1.21.4 状态效果注册表 id（registry 缺省时的原版兜底）。 */
const VANILLA_EFFECT_IDS: Readonly<Record<number, keyof CombatEffects>> = Object.freeze({
  4: 'strength',
  10: 'resistance',
  17: 'weakness',
  21: 'absorption',
});

type AttributeKey = 'attack_damage' | 'attack_speed' | 'armor' | 'armor_toughness';
type ModifierOperation = 'add' | 'multiply_base' | 'multiply_total';

interface AttributeBucket {
  add: number;
  multiplyBase: number;
  multiplyTotal: number;
  hasModifier: boolean;
}

const ATTRIBUTE_ALIASES: Readonly<Record<string, AttributeKey>> = Object.freeze({
  armor: 'armor',
  armortoughness: 'armor_toughness',
  attackdamage: 'attack_damage',
  attackspeed: 'attack_speed',
});

const TOKEN_SEPARATORS = /[^a-z0-9#]+/g;

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function positiveLevel(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function roundTo(value: number, digits: number): number {
  if (!Number.isFinite(value)) return value;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function readSafe<T>(read: () => T): T | null {
  try {
    const value = read();
    return value === undefined ? null : value;
  } catch {
    return null;
  }
}

function normalizeToken(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^minecraft:/, '')
    .replace(TOKEN_SEPARATORS, '');
}

function normalizeEnchantmentName(value: string): string {
  const stripped = normalizeItemName(value).trim().toLowerCase();
  return stripped.replace(/[\s-]+/g, '_');
}

function normalizeEffectName(value: string): string {
  return normalizeToken(value);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * attribute_modifiers 组件状态：组件显式存在（含空组件）或 `item.removedComponents` 声明移除时
 * present=true，此时物品属性完全由组件决定，不再回退原版 defaults；只有组件完全缺失 present=false。
 */
function attributeModifiersState(item: Record<string, unknown>): { present: boolean; data: unknown } {
  if (isItemComponentRemoved(item, 'attribute_modifiers')) return { present: true, data: null };
  const data = readSafe(() => readItemComponent(item, 'attribute_modifiers'));
  return data == null ? { present: false, data: null } : { present: true, data };
}

function modifierEntries(data: unknown): unknown[] {
  const record = asRecord(data);
  if (record == null) return [];
  const attributes = readSafe(() => record.attributes);
  return Array.isArray(attributes) ? attributes : [];
}

function attributeNameFromRegistry(id: number, registry: unknown): string | null {
  const reg = asRecord(registry);
  if (reg == null) return null;
  const entry = asRecord(readSafe(() => (reg.attributesArray as unknown[] | undefined)?.[id]));
  if (entry == null) return null;
  const name = readSafe(() => entry.resource) ?? readSafe(() => entry.name);
  return typeof name === 'string' ? name : null;
}

function resolveAttributeKey(entry: Record<string, unknown>, registry: unknown): AttributeKey | null {
  // 1.21.4 协议形态：typeId 是属性注册表 id，name 是 modifier id（如 base_attack_damage）。
  const typeId = readSafe(() => entry.typeId);
  if (typeof typeId !== 'number' || !Number.isFinite(typeId)) return null;
  const fromRegistry = attributeNameFromRegistry(typeId, registry);
  if (fromRegistry != null) {
    const key = ATTRIBUTE_ALIASES[normalizeToken(fromRegistry)];
    if (key != null) return key;
  }
  return VANILLA_ATTRIBUTE_IDS[typeId] ?? null;
}

function parseOperation(value: unknown): ModifierOperation | null {
  return value === 'add' || value === 'multiply_base' || value === 'multiply_total' ? value : null;
}

function slotAllows(slot: unknown, kind: 'weapon' | 'armor'): boolean {
  if (slot == null || slot === '') return true;
  if (typeof slot !== 'string') return false;
  const token = normalizeToken(slot);
  if (token === 'any') return true;
  // 1.21.4 协议槽位：any, main_hand, off_hand, hand, feet, legs, chest, head, armor, body。
  if (kind === 'weapon') return token === 'mainhand' || token === 'hand';
  return (
    token === 'armor' ||
    token === 'head' ||
    token === 'chest' ||
    token === 'legs' ||
    token === 'feet' ||
    token === 'body'
  );
}

function emptyBucket(): AttributeBucket {
  return { add: 0, multiplyBase: 0, multiplyTotal: 1, hasModifier: false };
}

function parseAttributeModifiers(
  item: unknown,
  kind: 'weapon' | 'armor',
  registry: unknown,
): { buckets: Record<AttributeKey, AttributeBucket>; present: boolean } {
  const buckets: Record<AttributeKey, AttributeBucket> = {
    attack_damage: emptyBucket(),
    attack_speed: emptyBucket(),
    armor: emptyBucket(),
    armor_toughness: emptyBucket(),
  };
  const itemObj = asRecord(item);
  if (itemObj == null) return { buckets, present: false };
  const state = attributeModifiersState(itemObj);
  for (const rawEntry of modifierEntries(state.data)) {
    const entry = asRecord(rawEntry);
    if (entry == null) continue;
    if (
      !slotAllows(
        readSafe(() => entry.slot),
        kind,
      )
    )
      continue;
    const attribute = resolveAttributeKey(entry, registry);
    if (attribute == null) continue;
    if (kind === 'weapon' && attribute !== 'attack_damage' && attribute !== 'attack_speed') continue;
    if (kind === 'armor' && attribute !== 'armor' && attribute !== 'armor_toughness') continue;
    const amountRaw = readSafe(() => entry.value);
    if (typeof amountRaw !== 'number' || !Number.isFinite(amountRaw)) continue;
    const operation = parseOperation(readSafe(() => entry.operation));
    if (operation == null) continue;
    const bucket = buckets[attribute];
    bucket.hasModifier = true;
    if (operation === 'add') bucket.add += amountRaw;
    else if (operation === 'multiply_base') bucket.multiplyBase += amountRaw;
    else bucket.multiplyTotal *= 1 + amountRaw;
  }
  return { buckets, present: state.present };
}

function applyAttributeBucket(bucket: AttributeBucket, base: number): { value: number; found: boolean } {
  if (bucket.hasModifier) {
    return { value: (base + bucket.add) * (1 + bucket.multiplyBase) * bucket.multiplyTotal, found: true };
  }
  return { value: base, found: false };
}

const ROMAN_VALUES: Readonly<Record<string, number>> = Object.freeze({
  I: 1,
  II: 2,
  III: 3,
  IV: 4,
  V: 5,
  VI: 6,
  VII: 7,
  VIII: 8,
  IX: 9,
  X: 10,
});

function parseEnchantmentLevel(token: string): number | null {
  const trimmed = token.trim();
  if (/^\d+$/.test(trimmed)) {
    const value = Number(trimmed);
    return Number.isFinite(value) && value > 0 ? value : null;
  }
  const roman = ROMAN_VALUES[trimmed.toUpperCase()];
  return roman ?? null;
}

function parseEnchantmentLabel(label: string): { name: string; level: number } | null {
  const match = /^(.*\S)\s+(\S+)$/.exec(label.trim());
  if (match == null) return null;
  const name = normalizeEnchantmentName(match[1]!);
  const level = parseEnchantmentLevel(match[2]!);
  if (name === '' || level == null) return null;
  return { name, level };
}

function readEnchantmentLevels(item: Record<string, unknown>, registry: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  const identity = readSafe(() => readItemIdentity(item, registry));
  for (const label of identity?.enchantments ?? []) {
    const parsed = parseEnchantmentLabel(label);
    if (parsed == null) continue;
    out[parsed.name] = Math.max(out[parsed.name] ?? 0, parsed.level);
  }
  return out;
}

/** 重锤猛击加成（MaceItem.getAttackDamageBonus）：基础分段 + 密度附魔 0.5×等级×下落高度。 */
function maceSmashBonus(fallDistance: number, densityLevel: number): number {
  if (!Number.isFinite(fallDistance) || fallDistance <= MACE_SMASH_MIN_FALL_DISTANCE) return 0;
  const base =
    fallDistance <= 3 ? 4 * fallDistance : fallDistance <= 8 ? 12 + 2 * (fallDistance - 3) : 22 + (fallDistance - 8);
  return base + 0.5 * positiveLevel(densityLevel) * fallDistance;
}

function buildWeaponProfile(
  raw: Record<string, unknown>,
  name: string,
  registry: unknown,
  context: WeaponAttackContext,
  enchantments: Record<string, number>,
): WeaponCombatProfile | null {
  const { buckets, present } = parseAttributeModifiers(raw, 'weapon', registry);
  const fallback = vanillaItemData(name);
  const damageBucket = applyAttributeBucket(buckets.attack_damage, PLAYER_BASE_ATTACK_DAMAGE);
  const speedBucket = applyAttributeBucket(buckets.attack_speed, PLAYER_BASE_ATTACK_SPEED);
  let damage: number | null;
  let speed: number | null;
  if (present) {
    // 组件显式存在/被移除：缺失的属性按玩家基础值计算，不回退物品默认属性。
    damage = damageBucket.found ? damageBucket.value : PLAYER_BASE_ATTACK_DAMAGE;
    speed = speedBucket.found ? speedBucket.value : PLAYER_BASE_ATTACK_SPEED;
  } else {
    damage = damageBucket.found ? damageBucket.value : (fallback?.attackDamage ?? null);
    speed = speedBucket.found ? speedBucket.value : (fallback?.attackSpeed ?? null);
  }
  if (damage == null || speed == null) return null;
  if (!Number.isFinite(damage) || !Number.isFinite(speed)) return null;
  if (name === 'mace') {
    damage += maceSmashBonus(finiteOr(context.fallDistance, 0), enchantmentLevel(enchantments, 'density'));
  }
  if (name === 'trident' && context.thrown === true) {
    damage = TRIDENT_THROWN_DAMAGE;
    speed = 20 / TRIDENT_THROW_MIN_CHARGE_TICKS;
  }
  return {
    attackDamage: roundTo(Math.max(0, damage), 4),
    attackSpeed: roundTo(Math.max(0, speed), 4),
    enchantments,
  };
}

/**
 * 读取主手物品的真实武器档案；组件缺失时回退原版物品基础属性；未知物品（及无近战属性的
 * 弓/弩）返回 null。`context.fallDistance` 触发重锤猛击加成（含密度），`context.thrown`
 * 读取三叉戟投掷档案。
 */
export function readWeaponProfile(
  item: unknown,
  registry?: unknown,
  context: WeaponAttackContext = {},
): WeaponCombatProfile | null {
  const raw = asRecord(item);
  if (raw == null) return null;
  const name = readSafe(() => normalizeItemName(raw)) ?? '';
  if (name === '') return null;
  return buildWeaponProfile(raw, name, registry, context, readEnchantmentLevels(raw, registry));
}

function rangedWeaponKind(name: string): 'bow' | 'crossbow' | 'trident' | null {
  if (name === 'bow') return 'bow';
  if (name === 'crossbow') return 'crossbow';
  if (name === 'trident') return 'trident';
  return null;
}

function isKnownItemName(name: string, registry: unknown): boolean {
  if (vanillaItemData(name) != null) return true;
  const reg = asRecord(registry);
  const items = reg == null ? null : readSafe(() => reg.itemsByName);
  if (items == null || typeof items !== 'object') return false;
  return Object.hasOwn(items as Record<string, unknown>, name);
}

interface HeldWeaponInfo {
  readonly kind: HeldWeaponKind;
  readonly weapon: WeaponCombatProfile | null;
  readonly enchantments: Readonly<Record<string, number>>;
  readonly attackDamageModifier: number | null;
}

/**
 * 主手物品唯一解析入口：远程武器附魔独立于近战属性档案读取；空手=empty、未知物品=unknown，
 * 已知但无近战属性的物品仍归 melee（无攻击修饰、禁用的只是弹射武器能力）。
 */
function readHeldWeaponInfo(item: unknown, registry: unknown, context: WeaponAttackContext): HeldWeaponInfo {
  if (item == null) {
    return { kind: 'empty', weapon: null, enchantments: EMPTY_ENCHANTMENTS, attackDamageModifier: 0 };
  }
  const raw = asRecord(item);
  if (raw == null) {
    return { kind: 'unknown', weapon: null, enchantments: EMPTY_ENCHANTMENTS, attackDamageModifier: null };
  }
  const name = readSafe(() => normalizeItemName(raw)) ?? '';
  if (name === '') {
    return { kind: 'unknown', weapon: null, enchantments: EMPTY_ENCHANTMENTS, attackDamageModifier: null };
  }
  const enchantments = readEnchantmentLevels(raw, registry);
  const weapon = buildWeaponProfile(raw, name, registry, context, enchantments);
  const ranged = rangedWeaponKind(name);
  const kind: HeldWeaponKind = ranged ?? (weapon != null || isKnownItemName(name, registry) ? 'melee' : 'unknown');
  const attackDamageModifier =
    kind === 'unknown' ? null : weapon != null ? roundTo(weapon.attackDamage - PLAYER_BASE_ATTACK_DAMAGE, 4) : 0;
  return { kind, weapon, enchantments, attackDamageModifier };
}

function makeArmorProfile(
  armor: number,
  armorToughness: number,
  enchantments: Record<string, number>,
): ArmorCombatProfile {
  return {
    armor: roundTo(Math.max(0, finiteOr(armor, 0)), 4),
    armorToughness: roundTo(Math.max(0, finiteOr(armorToughness, 0)), 4),
    enchantments,
  };
}

/** 读取护甲槽全部物品的护甲、韧性与附魔总和；未知物品不贡献数值。 */
export function readArmorProfile(items: readonly unknown[], registry?: unknown): ArmorCombatProfile {
  let armorTotal = 0;
  let toughnessTotal = 0;
  const enchantments: Record<string, number> = {};
  for (const item of items) {
    const raw = asRecord(item);
    if (raw == null) continue;
    const name = readSafe(() => normalizeItemName(raw)) ?? '';
    if (name === '') continue;
    const { buckets, present } = parseAttributeModifiers(raw, 'armor', registry);
    const fallback = vanillaItemData(name);
    const armorRes = applyAttributeBucket(buckets.armor, 0);
    const toughnessRes = applyAttributeBucket(buckets.armor_toughness, 0);
    const armor = present
      ? armorRes.found
        ? armorRes.value
        : 0
      : armorRes.found
        ? armorRes.value
        : (fallback?.armor ?? 0);
    const toughness = present
      ? toughnessRes.found
        ? toughnessRes.value
        : 0
      : toughnessRes.found
        ? toughnessRes.value
        : (fallback?.armorToughness ?? 0);
    if (Number.isFinite(armor)) armorTotal += Math.max(0, armor);
    if (Number.isFinite(toughness)) toughnessTotal += Math.max(0, toughness);
    const levels = readEnchantmentLevels(raw, registry);
    for (const [enchant, level] of Object.entries(levels)) {
      enchantments[enchant] = (enchantments[enchant] ?? 0) + level;
    }
  }
  return makeArmorProfile(armorTotal, toughnessTotal, enchantments);
}

const COMBAT_EFFECT_KEYS: Readonly<Record<string, keyof CombatEffects>> = Object.freeze({
  strength: 'strength',
  weakness: 'weakness',
  resistance: 'resistance',
  damageresistance: 'resistance',
  absorption: 'absorption',
});

function combatEffectKeyFromName(value: string): keyof CombatEffects | null {
  return COMBAT_EFFECT_KEYS[normalizeEffectName(value)] ?? null;
}

function effectNameFromEntry(entry: unknown): string | null {
  const record = asRecord(entry);
  if (record == null) return null;
  const name = readSafe(() => record.name) ?? readSafe(() => record.displayName);
  return typeof name === 'string' && name !== '' ? name : null;
}

function lookupEffectEntry(id: number, registry: unknown): unknown {
  const reg = asRecord(registry);
  if (reg == null) return null;
  const effects = reg.effects;
  if (Array.isArray(effects)) return effects[id] ?? null;
  if (effects != null && typeof effects === 'object') {
    const direct = (effects as Record<string, unknown>)[String(id)];
    if (direct != null) return direct;
  }
  const array = reg.effectsArray;
  return Array.isArray(array) ? (array[id] ?? null) : null;
}

function resolveEffectKey(entry: unknown, key: string, registry: unknown): keyof CombatEffects | null {
  const record = asRecord(entry);
  const rawId = readSafe(() => record?.id);
  const numericId =
    typeof rawId === 'number' && Number.isFinite(rawId) ? rawId : /^\d+$/.test(key) ? Number(key) : null;
  if (numericId == null) return null;
  const registryEntry = lookupEffectEntry(numericId, registry);
  if (registryEntry != null) {
    const name = effectNameFromEntry(registryEntry);
    return name == null ? null : combatEffectKeyFromName(name);
  }
  return VANILLA_EFFECT_IDS[numericId] ?? null;
}

function readEffectLevel(entry: unknown): number | null {
  const record = asRecord(entry);
  if (record == null) return null;
  const amplifier = readSafe(() => record.amplifier);
  return typeof amplifier === 'number' && Number.isFinite(amplifier) && amplifier >= 0 ? amplifier + 1 : null;
}

/** 从实体效果表（mineflayer entity.effects：数字 id -> { id, amplifier }）读取战斗相关状态效果等级。 */
export function readCombatEffects(entity: unknown, registry?: unknown): CombatEffects {
  const effects: CombatEffects = {};
  const entityRecord = asRecord(entity);
  const rawEffects = entityRecord == null ? null : readSafe(() => entityRecord.effects);
  if (rawEffects == null || typeof rawEffects !== 'object' || Array.isArray(rawEffects)) return effects;
  for (const [key, entry] of Object.entries(rawEffects as Record<string, unknown>)) {
    const target = resolveEffectKey(entry, key, registry);
    if (target == null) continue;
    const level = readEffectLevel(entry);
    if (level == null) continue;
    const current = effects[target] ?? 0;
    if (level > current) effects[target] = level;
  }
  return effects;
}

function enchantmentLevel(enchantments: Readonly<Record<string, number>> | undefined, name: string): number {
  if (enchantments == null) return 0;
  return positiveLevel(enchantments[name]);
}

/** 有效单次攻击伤害：玩家攻击伤害属性（武器 + 力量/虚弱，最低 0）+ 目标类型相关附魔加成。 */
export function effectiveAttackDamage(
  weapon: WeaponCombatProfile | null,
  targetName?: string,
  effects?: CombatEffects,
): number {
  const base = weapon?.attackDamage ?? PLAYER_BASE_ATTACK_DAMAGE;
  const strength = positiveLevel(effects?.strength);
  const weakness = positiveLevel(effects?.weakness);
  const attributeDamage = Math.max(0, base + 3 * strength - 4 * weakness);
  const enchantments = weapon?.enchantments;
  let bonus = 0;
  const sharpness = enchantmentLevel(enchantments, 'sharpness');
  if (sharpness > 0) bonus += 0.5 * sharpness + 0.5;
  const target = targetName == null ? '' : normalizeItemName(targetName).toLowerCase();
  if (target !== '') {
    if (UNDEAD_MOBS.has(target)) bonus += 2.5 * enchantmentLevel(enchantments, 'smite');
    if (ARTHROPOD_MOBS.has(target)) bonus += 2.5 * enchantmentLevel(enchantments, 'bane_of_arthropods');
    if (AQUATIC_MOBS.has(target)) bonus += 2.5 * enchantmentLevel(enchantments, 'impaling');
  }
  return roundTo(attributeDamage + bonus, 4);
}

/** 对生物的有效 DPS：计入受击 0.5s 无敌帧上限，可轮流攻击 targetCount 个目标。 */
export function effectiveDps(
  weapon: WeaponCombatProfile | null,
  targetName?: string,
  effects?: CombatEffects,
  targetCount = 1,
): number {
  const count =
    typeof targetCount === 'number' && Number.isFinite(targetCount) ? Math.max(1, Math.floor(targetCount)) : 1;
  const damage = effectiveAttackDamage(weapon, targetName, effects);
  const speed = Math.max(0, finiteOr(weapon?.attackSpeed, PLAYER_BASE_ATTACK_SPEED));
  const raw = damage * speed;
  const perTargetCap = damage / MOB_HURT_COOLDOWN_SEC;
  return roundTo(Math.min(raw, perTargetCap * count), 2);
}

/**
 * 伤害来源归一化：原始 damageType id 优先查唯一真源 DAMAGE_TYPE_TRAITS；其余按 DamageKind
 * 族名解释（fire/projectile/generic；fall 与 explosion 同名但已由 DAMAGE_TYPE_TRAITS 命中）；
 * 也接受已解析的 DamageSourceTraits。
 */
function normalizeDamageTraits(source?: DamageKind | DamageTypeId | DamageSourceTraits): DamageSourceTraits {
  if (typeof source === 'string') {
    const byType = damageTypeTraits(source);
    if (byType != null) return byType;
    if (source === 'fire' || source === 'explosion' || source === 'projectile') {
      return {
        kinds: Object.freeze([source]) as readonly DamageKind[],
        bypassesArmor: false,
        bypassesEnchantments: false,
      };
    }
    return GENERIC_DAMAGE_TRAITS;
  }
  if (source != null && typeof source === 'object') {
    const kinds = Array.isArray(source.kinds) && source.kinds.length > 0 ? source.kinds : GENERIC_DAMAGE_TRAITS.kinds;
    return {
      kinds,
      bypassesArmor: source.bypassesArmor === true,
      bypassesEnchantments: source.bypassesEnchantments === true,
    };
  }
  return GENERIC_DAMAGE_TRAITS;
}

function protectionEnchantmentPoints(
  enchantments: Readonly<Record<string, number>> | undefined,
  kinds: readonly DamageKind[],
): number {
  const protection = enchantmentLevel(enchantments, 'protection');
  const fire = kinds.includes('fire') ? 2 * enchantmentLevel(enchantments, 'fire_protection') : 0;
  const blast = kinds.includes('explosion') ? 2 * enchantmentLevel(enchantments, 'blast_protection') : 0;
  const projectile = kinds.includes('projectile') ? 2 * enchantmentLevel(enchantments, 'projectile_protection') : 0;
  const fall = kinds.includes('fall') ? 3 * enchantmentLevel(enchantments, 'feather_falling') : 0;
  return protection + fire + blast + projectile + fall;
}

/**
 * 原版减伤顺序：护甲/韧性（含破甲附魔修正 armor_effectiveness）→ 抗性提升 → 保护类附魔。
 * 护甲使用 CombatRules.getDamageAfterAbsorb，抗性与保护使用 LivingEntity.getDamageAfterMagicAbsorb
 * 与 CombatRules.getDamageAfterMagicAbsorb（EPF 上限 20，减伤 EPF/25）。
 * source 可以是单 DamageKind、damageType id（DamageTypeId，如 fireball/sonic_boom）或完整
 * DamageSourceTraits（多标签 + 绕过标签）：#bypasses_armor 跳过护甲，但仍吃抗性与保护附魔；
 * #bypasses_enchantments 跳过全部保护附魔。
 * attackerWeapon 提供攻击方附魔（breach 按原版直接从护甲有效率减去 0.15×等级，clamp 0..1）。
 */
export function damageAfterArmor(
  damage: number,
  armor: ArmorCombatProfile,
  effects?: CombatEffects,
  source: DamageKind | DamageTypeId | DamageSourceTraits = 'generic',
  attackerWeapon?: Pick<WeaponCombatProfile, 'enchantments'> | null,
): number {
  if (!Number.isFinite(damage) || damage <= 0) return 0;
  const traits = normalizeDamageTraits(source);
  let remaining = damage;
  if (!traits.bypassesArmor) {
    const armorPoints = Math.max(0, finiteOr(armor?.armor, 0));
    const toughness = Math.max(0, finiteOr(armor?.armorToughness, 0));
    const factor = 2 + toughness / 4;
    const clampedArmor = Math.min(20, Math.max(armorPoints - damage / factor, armorPoints * 0.2));
    let armorRatio = Math.min(1, Math.max(0, clampedArmor / 25));
    const breach = positiveLevel(attackerWeapon?.enchantments?.breach);
    if (breach > 0) armorRatio = Math.min(1, Math.max(0, armorRatio - 0.15 * breach));
    remaining = damage * (1 - armorRatio);
  }

  const resistance = positiveLevel(effects?.resistance);
  if (resistance > 0) {
    remaining = Math.max((remaining * (25 - resistance * 5)) / 25, 0);
  }
  if (remaining <= 0) return 0;

  if (!traits.bypassesEnchantments) {
    const epf = Math.min(20, Math.max(0, protectionEnchantmentPoints(armor?.enchantments, traits.kinds)));
    if (epf > 0) remaining *= 1 - epf / 25;
  }
  return roundTo(remaining, 4);
}

function absorptionPoints(self: Pick<CombatSelf, 'absorption' | 'effects'>): number {
  const flat = Math.max(0, finiteOr(self.absorption, 0));
  const fromEffect = 4 * positiveLevel(self.effects?.absorption);
  return flat + fromEffect;
}

/** 有效生命 = 当前生命 + 吸收；用于比较战力与承受伤害。 */
export function totalCombatHealth(self: Pick<CombatSelf, 'health' | 'absorption' | 'effects'>): number {
  return Math.max(0, finiteOr(self.health, 0)) + absorptionPoints(self);
}

function effectiveHealth(self: CombatSelf): number {
  const hp = totalCombatHealth(self);
  if (hp <= 0) return 0;
  // 护甲减伤依赖单次伤害；战力是用于排序/展示的标量评分，统一以 1 点参考伤害评估，
  // 是明确近似而非未知状态兜底（真实 ttk/ttd 始终用每次实际攻击伤害计算）。
  const unit = damageAfterArmor(1, self.armor ?? EMPTY_ARMOR, self.effects);
  return unit > 0 ? hp / unit : Number.POSITIVE_INFINITY;
}

/** 自身战力：对单目标有效 DPS × 护甲/效果折算后的有效生命 / 10。 */
export function combatPower(self: CombatSelf): number {
  const dps = effectiveDps(self.weapon, undefined, self.effects, 1);
  return Math.round((dps * effectiveHealth(self)) / 10);
}

/**
 * 单只目标战力；苦力怕爆炸是二值事件，用固定排序哨兵 100 排最前（展示/排序约定，
 * 不是原版伤害公式）。返回值恒为 number：`stats.known=false` 时仍是占位估算值（保持非零
 * 威胁用于排序/展示），不是可信战力；调用方（快照/战斗评估）必须按 `stats.known` 区分。
 */
export function mobPowerFromStats(stats: MobCombatStats): number {
  if (stats.explosive) return 100;
  // 威胁战力取全部适用攻击方式里的最大 DPS（不忽略更强的近战/爆炸等模式）。
  let dps = 0;
  for (const attack of stats.attacks) {
    if (!(attack.intervalSec > 0)) continue;
    dps = Math.max(dps, Math.max(0, finiteOr(attack.damage, 0)) / attack.intervalSec);
  }
  const hp = Math.max(0, finiteOr(stats.hp, 0));
  const armor = makeArmorProfile(
    Math.max(0, finiteOr(stats.armor, 0)),
    Math.max(0, finiteOr(stats.armorToughness, 0)),
    { ...(stats.armorEnchantments ?? EMPTY_ENCHANTMENTS) },
  );
  const unit = damageAfterArmor(1, armor);
  const effectiveHp = unit > 0 ? hp / unit : Number.POSITIVE_INFINITY;
  const power = (dps * effectiveHp) / 10;
  return Number.isFinite(power) ? Math.round(power * 10) / 10 : power;
}

export function mobArmorProfile(target: MobSighting): ArmorCombatProfile {
  const data = vanillaMobData(target.name);
  return makeArmorProfile(
    Math.max(0, finiteOr(target.armor, data?.armor ?? 0)),
    Math.max(0, finiteOr(target.armorToughness, data?.armorToughness ?? 0)),
    { ...(target.armorEnchantments ?? EMPTY_ENCHANTMENTS) },
  );
}

/**
 * 单只目标的威胁值（保持 number：供 `index.ts` 等排序/展示）。
 * 返回值恒为 number：`target.known=false` 时是占位估算值，不是可信战力；需要区分时读取
 * `target.known`（快照层按 known 置空，战斗评估按 known 直接撤）。
 */
export function mobPower(target: MobSighting): number {
  const armor = mobArmorProfile(target);
  return mobPowerFromStats({
    known: target.known,
    hp: target.hp,
    damage: target.damage,
    intervalSec: target.intervalSec,
    explosive: target.explosive,
    ranged: target.ranged === true,
    special: target.special === true,
    armor: armor.armor,
    armorToughness: armor.armorToughness,
    armorEnchantments: armor.enchantments,
    attacks: target.attacks,
  });
}

/**
 * 读取实体装备观测：只认 mineflayer 1.21.4 的 entity.equipment 数组
 * （0 主手、1 副手、2 靴、3 腿、4 胸、5 头、6 身）。
 * 没有 equipment 数组或数组全空（未收到装备同步）返回 null（装备未知）。
 */
function readEquipmentSlots(entity: unknown): { heldItem: unknown; armorItems: unknown[] } | null {
  const record = asRecord(entity);
  const equipment = record?.equipment;
  if (!Array.isArray(equipment) || !equipment.some((entry) => entry != null)) return null;
  return { heldItem: equipment[0] ?? null, armorItems: equipment.slice(2, 7) };
}

/**
 * 读取生物装备效果：主手武器档案/类别/附魔（实体有 fallDistance 时重锤猛击按此计算）
 * 与全部护甲槽的护甲/韧性/附魔。没有装备观测信息时返回 null（调用方按默认档案/原版属性处理）。
 */
export function readMobEquipmentEffects(entity: unknown, registry?: unknown): MobEquipmentEffects | null {
  const slots = readEquipmentSlots(entity);
  if (slots == null) return null;
  const context: WeaponAttackContext = {};
  const rawRecord = asRecord(entity);
  const fallDistance = rawRecord?.fallDistance;
  if (typeof fallDistance === 'number' && Number.isFinite(fallDistance)) context.fallDistance = fallDistance;
  const held = readHeldWeaponInfo(slots.heldItem, registry, context);
  const armor = readArmorProfile(slots.armorItems, registry);
  return {
    weapon: held.weapon,
    heldKind: held.kind,
    heldEnchantments: held.enchantments,
    armor,
    weaponAttackDamageModifier: held.attackDamageModifier,
  };
}

/** 组装自身战斗档案：武器、四槽护甲与状态效果都走同一套读者。 */
export function readCombatSelf(input: CombatSelfInput): CombatSelf {
  const self: CombatSelf = {
    health: input.health,
    weapon: readWeaponProfile(input.heldItem, input.registry, input.weaponContext),
    armor: readArmorProfile(input.armorItems ?? [], input.registry),
  };
  if (typeof input.absorption === 'number' && Number.isFinite(input.absorption)) {
    self.absorption = Math.max(0, input.absorption);
  }
  const effects = readCombatEffects(input.effectsEntity, input.registry);
  if (Object.keys(effects).length > 0) self.effects = effects;
  return self;
}

/**
 * 已知生物无攻击档案时的兜底：有 attack_damage 属性（被动攻击生物）按原版 mob_attack 近战；
 * 没有攻击属性（含 horse/donkey/mule/skeleton_horse/zombie_horse 等）无攻击（null）。
 * 伤害来自原版属性；实时 attack_speed 可读时周期 = 1/attack_speed，否则 1s 是近似估计
 * （AI 周期未入档）→ 攻击方式标 `known=false` 并在 note 中明示。
 */
function fallbackAttackMode(data: VanillaMobData, liveSpeed: number | null): VanillaMobAttackMode | null {
  if (data.attackDamage == null) return null;
  if (liveSpeed != null && liveSpeed > 0) {
    return {
      attack: 'melee',
      damage: data.attackDamage,
      intervalSec: roundTo(1 / liveSpeed, 4),
      damageType: 'mob_attack',
      ranged: false,
      special: false,
      known: true,
      note: '无原版攻击档案：伤害取 attack_damage 原版属性，周期取实时 attack_speed',
    };
  }
  return {
    attack: 'melee',
    damage: data.attackDamage,
    intervalSec: 1,
    damageType: 'mob_attack',
    ranged: false,
    special: false,
    known: false,
    note: '无原版攻击档案：伤害取 attack_damage 原版属性，1s 周期是近似估计（AI 周期未入档）',
  };
}

function meleeDamageFor(
  mode: VanillaMobAttackMode,
  baseAttack: number | null,
  liveDamage: number | null,
  equipment: MobEquipmentEffects | null,
  sizeAttack: number | null,
): number {
  const baseAttr = baseAttack ?? mode.damage;
  let damage: number;
  if (liveDamage != null) {
    damage = liveDamage;
    // 实体属性包在真实服务器上含装备属性修饰；合成实体只给基础值时补上装备修饰。
    if (equipment != null && equipment.weaponAttackDamageModifier != null && liveDamage === baseAttr) {
      damage += equipment.weaponAttackDamageModifier;
    }
  } else if (equipment != null) {
    if (equipment.weaponAttackDamageModifier == null) return mode.damage;
    damage = baseAttr + equipment.weaponAttackDamageModifier;
  } else if (sizeAttack != null) {
    damage = sizeAttack;
  } else {
    return mode.damage;
  }
  const enchantments = equipment?.weapon?.enchantments ?? equipment?.heldEnchantments ?? EMPTY_ENCHANTMENTS;
  return roundTo(
    effectiveAttackDamage(
      { attackDamage: Math.max(0, damage), attackSpeed: PLAYER_BASE_ATTACK_SPEED, enchantments },
      undefined,
    ),
    4,
  );
}

/** 读取实体元数据下标值（mineflayer entity.metadata 为按协议下标索引的数组/对象）；读不到返回 null。 */
function metadataEntry(entity: unknown, index: number): unknown {
  const record =
    entity != null && typeof entity === 'object' && !Array.isArray(entity) ? (entity as Record<string, unknown>) : null;
  const metadata = record?.metadata;
  if (metadata == null || typeof metadata !== 'object') return null;
  const value = (metadata as Record<number, unknown>)[index];
  return value === undefined ? null : value;
}

/** 史莱姆/岩浆怪体型（metadata[16]）；读不到/非法返回 null（由调用方标为未知，不按典型值当安全）。 */
function readSlimeSize(entity: unknown): number | null {
  const value = metadataEntry(entity, SLIME_SIZE_METADATA_INDEX);
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value) || value < 1) return null;
  return value;
}

/** 守卫者是否在移动（metadata[16]）；读不到返回 null（未知，保守保留反伤模式）。 */
function readGuardianMoving(entity: unknown): boolean | null {
  const value = metadataEntry(entity, GUARDIAN_MOVING_METADATA_INDEX);
  if (typeof value === 'boolean') return value;
  if (value === 1) return true;
  if (value === 0) return false;
  return null;
}

interface SlimeSizeStats {
  readonly hp: number;
  readonly damage: number;
  readonly armor: number;
}

/**
 * Slime/MagmaCube.setSize/getAttackDamage/isDealsDamage：max_health=size²；
 * 史莱姆 isTiny（size≤1）不造成伤害、否则伤害=size；岩浆怪伤害=size+2，另 armor=3×size。
 */
function slimeSizeStats(key: string, entity: unknown): SlimeSizeStats | null {
  if (key !== 'slime' && key !== 'magma_cube') return null;
  const size = readSlimeSize(entity);
  if (size == null) return null;
  if (key === 'magma_cube') return { hp: size * size, damage: size + 2, armor: size * 3 };
  return { hp: size * size, damage: size <= 1 ? 0 : size, armor: 0 };
}

/**
 * 原版 MeleeAttack 检查：主手是 ProjectileWeaponItem（弓/弩）且该生物能发射它时禁用近战。
 * 只有弓/弩属于此类；三叉戟不参与禁用。生物能发射的武器类别由其攻击档案中的远程模式声明。
 */
function mobCanFireHeldWeapon(archive: VanillaMobAttackProfile | undefined, kind: HeldWeaponKind): boolean {
  if (kind !== 'bow' && kind !== 'crossbow') return false;
  return archive?.attacks.some((mode) => mode.weapon === kind) === true;
}

/** 装备可读时按主手类别筛选档案模式；未知主手物品无法判定，保守保留全部模式（不缩成空手/安全）。 */
function modeAllowedWithEquipment(
  mode: VanillaMobAttackMode,
  archive: VanillaMobAttackProfile | undefined,
  equipment: MobEquipmentEffects | null,
): boolean {
  if (equipment == null) return true;
  if (equipment.heldKind === 'unknown') return true;
  if (mode.weapon != null) return equipment.heldKind === mode.weapon;
  if (mode.attack === 'melee') return !mobCanFireHeldWeapon(archive, equipment.heldKind);
  return true;
}

/**
 * 远程附魔生效：Power 只加在箭伤害上（1 + 0.5×(level−1)）；Quick Charge 只缩短弩蓄力
 * （chargeTicks = floor((1.25−0.25×level)×20)，周期减去蓄力节省的秒数）。
 */
function applyRangedEnchantments(
  mode: VanillaMobAttackMode,
  enchantments: Readonly<Record<string, number>>,
): VanillaMobAttackMode {
  let damage = mode.damage;
  let intervalSec = mode.intervalSec;
  if (mode.damageType === 'arrow') {
    const power = positiveLevel(enchantments.power);
    if (power > 0) damage = roundTo(damage + 1 + 0.5 * (power - 1), 4);
  }
  if (mode.weapon === 'crossbow') {
    const quickCharge = positiveLevel(enchantments.quick_charge);
    if (quickCharge > 0) {
      const chargeTicks = Math.max(0, Math.floor((1.25 - 0.25 * quickCharge) * 20));
      const savedSec = (25 - chargeTicks) / 20;
      intervalSec = roundTo(Math.max(0, intervalSec - savedSec), 4);
    }
  }
  return { ...mode, damage, intervalSec };
}

/**
 * 生物战斗数值：原版攻击档案（VANILLA_MOB_ATTACKS）为主，叠加实体属性与装备效果；
 * 已知非敌对无攻击 = 0 伤害；未知物种无原版档案、读不到体型的史莱姆/岩浆怪、以及使用
 * 1s 近似周期的来源（无档案 attack_damage 兜底且无实时 attack_speed、实时 attack_damage
 * 但无 attack_speed、Vex）标 `known=false`（保留非零值满足显示/排序，但不允许用来判定
 * 打得过/安全）。
 * 属性优先级：实时属性包 > 装备 + 原版默认；主手武器类别筛选远程/近战模式与主手附魔
 * （Power/Quick Charge、近战攻击方附魔）进入伤害与周期；护甲附魔进入有效防御；生物 AI
 * 攻击周期由原版目标/行为决定，不采用主手武器 attack_speed 修饰（实体实时 attack_speed
 * 属性仍按 1/attack_speed 覆盖主模式周期）。
 */
export function mobCombatStats(name: string, entity?: unknown, registry?: unknown): MobCombatStats {
  const key = normalizeItemName(name);
  const data = vanillaMobData(name);
  const archive: VanillaMobAttackProfile | undefined = key === '' ? undefined : VANILLA_MOB_ATTACKS[key];
  const liveHp = readEntityAttribute(entity, 'max_health');
  const liveDamage = readEntityAttribute(entity, 'attack_damage');
  const liveSpeed = readEntityAttribute(entity, 'attack_speed');
  const liveArmor = readEntityAttribute(entity, 'armor');
  const liveToughness = readEntityAttribute(entity, 'armor_toughness');
  const equipment = readMobEquipmentEffects(entity, registry);
  const sizeStats = slimeSizeStats(key, entity);
  const sizeUnknown = (key === 'slime' || key === 'magma_cube') && sizeStats == null;
  const baseUnknown = (archive == null && data == null) || sizeUnknown;
  const guardianMoving = readGuardianMoving(entity);
  const baseAttack = sizeStats?.damage ?? data?.attackDamage ?? null;

  let baseModes: readonly VanillaMobAttackMode[];
  if (archive != null) baseModes = archive.attacks;
  else if (data != null) {
    const fallback = fallbackAttackMode(data, liveSpeed);
    baseModes = fallback == null ? [] : [Object.freeze(fallback)];
  } else {
    baseModes = [UNKNOWN_HOSTILE_ATTACK];
  }

  if (baseModes.length === 0 && liveDamage != null && liveDamage > 0) {
    const hasSpeed = liveSpeed != null && liveSpeed > 0;
    const intervalSec = hasSpeed ? 1 / liveSpeed : 1;
    baseModes = [
      {
        attack: 'melee',
        damage: liveDamage,
        intervalSec,
        damageType: 'mob_attack',
        ranged: false,
        special: false,
        known: hasSpeed,
        ...(hasSpeed
          ? {}
          : { note: '无原版攻击档案：伤害取实时 attack_damage，1s 周期是近似估计（无 attack_speed 读数）' }),
      },
    ];
  }

  const modes: VanillaMobAttackMode[] = [];
  for (const mode of baseModes) {
    // 守卫者移动中尖刺收起：原版受击反伤不触发；metadata 读不到时保守保留反伤（最坏情况）。
    if (mode.attack === 'thorns' && guardianMoving === true) continue;
    if (!modeAllowedWithEquipment(mode, archive, equipment)) continue;
    let next: VanillaMobAttackMode = { ...mode };
    if (baseUnknown) next = { ...next, known: false };
    if (mode.weapon != null && equipment != null) {
      next = applyRangedEnchantments(next, equipment.heldEnchantments);
    }
    if (mode.attack === 'melee') {
      next.damage = meleeDamageFor(mode, baseAttack, liveDamage, equipment, sizeStats?.damage ?? null);
    }
    modes.push(next);
  }

  // known 由最终保留的攻击方式决定：任一方式为近似/占位估算（known=false）即整体未知；
  // 未知物种与未知体型无攻击方式时同样为未知。空攻击列表的已知生物（horse 等）= 已知无攻击。
  const statsKnown = !baseUnknown && modes.every((mode) => mode.known !== false);

  // 有独立机制的非近战主攻击（火球/箭/弩/音波/药水等）不被 attack_damage 属性覆盖；
  // 只有没有 attack_damage 属性基线的特殊生物（如 ghast/shulker/ender_dragon）保留属性覆盖，
  // 近战主攻击已在 meleeDamageFor 中合并实时属性、装备修饰与攻击方附魔。
  if (liveDamage != null && modes.length > 0) {
    const primary = modes[0]!;
    if (primary.attack !== 'melee' && (data?.attackDamage == null || archive == null)) {
      modes[0] = { ...primary, damage: roundTo(Math.max(0, liveDamage), 4) };
    }
  }
  if (liveSpeed != null && liveSpeed > 0 && modes.length > 0) {
    modes[0] = { ...modes[0]!, intervalSec: roundTo(1 / liveSpeed, 4) };
  }

  const hp = liveHp ?? sizeStats?.hp ?? data?.maxHealth ?? UNKNOWN_HOSTILE_HP;
  const baseArmor = sizeStats?.armor ?? data?.armor ?? 0;
  const baseToughness = data?.armorToughness ?? 0;
  const equipArmor = equipment?.armor.armor ?? 0;
  const equipToughness = equipment?.armor.armorToughness ?? 0;
  const armor =
    liveArmor == null
      ? baseArmor + equipArmor
      : liveArmor + (equipment != null && equipArmor > 0 && liveArmor === baseArmor ? equipArmor : 0);
  const armorToughness =
    liveToughness == null
      ? baseToughness + equipToughness
      : liveToughness +
        (equipment != null && equipToughness > 0 && liveToughness === baseToughness ? equipToughness : 0);
  const armorEnchantments = equipment?.armor.enchantments ?? EMPTY_ENCHANTMENTS;

  const primary = modes[0];
  if (primary == null) {
    return {
      known: statsKnown,
      hp,
      damage: 0,
      intervalSec: 0,
      explosive: false,
      ranged: false,
      special: false,
      armor: roundTo(Math.max(0, armor), 4),
      armorToughness: roundTo(Math.max(0, armorToughness), 4),
      armorEnchantments,
      attacks: [],
    };
  }
  return {
    known: statsKnown,
    hp,
    damage: primary.damage,
    intervalSec: primary.intervalSec,
    explosive: primary.binaryExplosive === true,
    ranged: primary.ranged,
    special: primary.special,
    armor: roundTo(Math.max(0, armor), 4),
    armorToughness: roundTo(Math.max(0, armorToughness), 4),
    armorEnchantments,
    attacks: modes,
  };
}
