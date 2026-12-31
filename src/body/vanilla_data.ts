/*
 * 原版 1.21.4 生物与物品默认属性数据（从本机 server-1.21.4.jar + 官方映射提取，仅用于核对默认值）。
 *
 * 生物属性来源：实体属性包默认值链 LivingEntity.ed() -> Mob.F()(follow_range=16) ->
 * Monster.gx()(attack_damage) -> 各生物 AttributeSupplier 覆盖；个别生物 finalizeSpawn 会
 * 覆盖基础值（如凋灵骷髅 attack_damage 4），表中记录实际默认生成值；缺失字段写 null，不编造。
 * 物品数值来源：SwordItem/ToolItem -> ToolMaterial(攻击伤害修饰 = 基值 + 材料加成)、
 * MaceItem/TridentItem -> createAttributes() 修饰、ArmorItem -> ArmorMaterial(护甲/护甲韧性)；
 * 有效值 = 玩家基础(攻击伤害1.0、攻击速度4.0) + 修饰。
 *
 * 分类是行为判定（原版语义），不是注册表 category：注册表把末影人/猪灵/僵尸猪灵标为
 * "Hostile mobs"，但它们是中立的（被激怒/注视才攻击），这里归 neutral；山羊不归食物
 * （原版山羊死亡只掉经验）。注册表真实分类串是 "Hostile mobs"（不是 "Hostile"）。
 *
 * eyeHeight 来自实体尺寸 EntityDimensions：显式 .eyeHeight(x) 覆盖，否则默认
 * defaultEyeHeight(height)=height*0.85（实测 bup.<init> -> c(float)）；默认值按 float64 计算后
 * 四舍五入到 4 位小数（与原版 float32 乘积误差 <2e-7）。读不到的字段写 null，不编造、不兜底。
 *
 * 伤害来源的唯一真源是攻击档案的 `damageType` + `DAMAGE_TYPE_TRAITS`（1.21.4 DamageTypes 工厂
 * → datagen damage_type 标签核对）：近战 mob_attack（generic）；箭/弩箭/头颅/弹射物/风弹/三叉戟/
 * 羊驼唾液 ∈ #is_projectile（projectile）；苦力怕与 ghast 火球爆炸 ∈ #is_explosion（explosion）；
 * blaze 火球 ∈ #is_fire（fire）且同时 ∈ #is_projectile（fireball 双标签）；魔法类（唤魔者尖牙、
 * 女巫药水、守卫光束、龙息云）经 indirect_magic 无专属减伤族但 ∈ #bypasses_armor；sonic_boom
 * 同时 ∈ #bypasses_armor 与 #bypasses_enchantments。fall 仅用于摔落保护判定（生物攻击不产生
 * fall 来源）。VANILLA_MOB_DATA 不保存任何伤害来源镜像字段；保护附魔与绕过判定在 combat_math
 * 中从攻击档案/伤害类型标签推导。
 *
 * 完整生物攻击档案在 VANILLA_MOB_ATTACKS：每个敌对/中立/可攻击 horse 类生物给出主攻击与全部
 * 攻击方式、普通难度伤害、攻击周期、原版 damage type（`damageType`）、是否远程/爆炸/特殊。
 * 没有档案的已知生物：有 attack_damage 属性的按 mob_attack 近战兜底（被动攻击生物），没有攻击
 * 属性的无攻击（0 伤害，含 horse/donkey/mule/skeleton_horse/zombie_horse 等）。
 *
 * 数值口径（区分事实数据与近似估计）：
 * - 表内普通数值均取自 1.21.4 jar 字节码/datagen 核对（事实数据）；
 * - 明确标注的近似（不是 jar 原始数值）：Vex 无固定冷却，1s 为近似周期，攻击方式标
 *   known=false；史莱姆/岩浆怪档案值是典型体型参考，实体 metadata[16] 可读时按真实体型公式
 *   覆盖，读不到时 combat_math 标为 known=false（未知），不按典型值当已知安全；无档案已知
 *   生物或读不到实时 attack_speed 时的 1s 周期在 combat_math 中同样标 known=false。
 * - 未知物种（表中没有）没有原版档案：combat_math 只保留非原版非零占位估算并标 known=false，
 *   禁止用来判定“打得过”，也绝不按零威胁/安全处理。
 */
import { normalizeItemName } from './items.ts';

/** 生物行为分类：敌对 / 中立 / 食物 / 被动 / 其他。 */
export type VanillaMobCategory = 'hostile' | 'neutral' | 'food' | 'passive' | 'other';

/**
 * 伤害来源族（1.21.4 damage type 标签）：决定保护附魔减伤——
 * generic 通用近战/魔法（仅通用保护）；fire #is_fire；explosion #is_explosion；
 * projectile #is_projectile；fall #is_fall（仅摔落，无生物攻击属于此族）。
 */
export type DamageKind = 'generic' | 'fire' | 'explosion' | 'projectile' | 'fall';

/** 原版 damage type 的减伤标签特征（1.21.4 datagen damage_type tags 核对）。 */
export interface DamageSourceTraits {
  /** 所属标签族（可多族）：fireball = ['fire', 'projectile']。 */
  kinds: readonly DamageKind[];
  /** ∈ #minecraft:bypasses_armor：魔法/间接魔法/音波/龙息/凋零等跳过护甲。 */
  bypassesArmor: boolean;
  /** ∈ #minecraft:bypasses_enchantments：sonic_boom 跳过全部保护附魔。 */
  bypassesEnchantments: boolean;
}

function damageTraits(
  kinds: readonly DamageKind[],
  bypassesArmor = false,
  bypassesEnchantments = false,
): DamageSourceTraits {
  return Object.freeze({
    kinds: Object.freeze([...kinds]),
    bypassesArmor,
    bypassesEnchantments,
  });
}

/**
 * 攻击用到的原版 damage type → 标签族/绕过标签（1.21.4 DamageTypes 工厂 + datagen 标签）：
 * - mob_attack：generic，不绕过；
 * - arrow/trident/mob_projectile/wind_charge/wither_skull/thrown ∈ #is_projectile；
 * - fireball ∈ #is_fire 且 ∈ #is_projectile（双标签）；
 * - explosion ∈ #is_explosion；fall ∈ #is_fall 且 ∈ #bypasses_armor；
 * - indirect_magic ∈ #bypasses_armor（不绕过保护附魔）；
 * - sonic_boom ∈ #bypasses_armor 且 ∈ #bypasses_enchantments；不在 #bypasses_resistance；
 * - thorns（守卫者受击反伤）为 generic，不绕过护甲/保护附魔。
 * 只保留攻击档案实际使用的来源，以及供摔落保护判定的 fall；生物攻击不产生 #is_fall 来源。
 * 这是伤害来源标签的唯一真源：攻击档案只记录 `damageType`，其余派生自本表。
 */
export const DAMAGE_TYPE_TRAITS = Object.freeze({
  mob_attack: damageTraits(['generic']),
  arrow: damageTraits(['projectile']),
  trident: damageTraits(['projectile']),
  mob_projectile: damageTraits(['projectile']),
  wind_charge: damageTraits(['projectile']),
  wither_skull: damageTraits(['projectile']),
  thrown: damageTraits(['projectile']),
  fireball: damageTraits(['fire', 'projectile']),
  explosion: damageTraits(['explosion']),
  indirect_magic: damageTraits(['generic'], true, false),
  sonic_boom: damageTraits(['generic'], true, true),
  thorns: damageTraits(['generic']),
  fall: damageTraits(['fall'], true, false),
} satisfies Record<string, DamageSourceTraits>);

export type DamageTypeId = keyof typeof DAMAGE_TYPE_TRAITS;

/** 原始 damage type id → 标签/绕过特征；未知 id 返回 null，不猜。 */
export function damageTypeTraits(type: string): DamageSourceTraits | null {
  return Object.hasOwn(DAMAGE_TYPE_TRAITS, type) ? DAMAGE_TYPE_TRAITS[type as DamageTypeId] : null;
}

/** 重锤猛击触发下落阈值（MaceItem：SMASH_ATTACK_FALL_THRESHOLD）。 */
export const MACE_SMASH_MIN_FALL_DISTANCE = 1.5;
/** 1.21.4 协议元数据下标：史莱姆/岩浆怪体型（Slime.DATA_SIZE，值 1..127）。 */
export const SLIME_SIZE_METADATA_INDEX = 16;
/** 1.21.4 协议元数据下标：守卫者是否在移动（Guardian.DATA_ID_MOVING；移动时尖刺收起不反伤）。 */
export const GUARDIAN_MOVING_METADATA_INDEX = 16;
/** 三叉戟投掷相关原版常量（TridentItem：THROW_DURATION 10t、ThrownTrident 基础伤害 8.0）。 */
export const TRIDENT_THROW_MIN_CHARGE_TICKS = 10;
export const TRIDENT_THROWN_DAMAGE = 8.0;

/** 远程攻击方式所需的持握武器（1.21.4 原版物品类别）。 */
export type VanillaAttackWeapon = 'bow' | 'crossbow' | 'trident';

/** 单个原版生物攻击方式（普通难度数值；世界难度倍率不在此处折算）。 */
export interface VanillaMobAttackMode {
  /** 原版攻击动作：melee/arrow/crossbow/fireball/wither_skull/sonic_boom/thorns/... */
  attack: string;
  /** 普通难度下该攻击单次命中伤害（按 jar 机制核对/折算的期望值）。 */
  damage: number;
  /** 该攻击方式的原版攻击周期（秒）。 */
  intervalSec: number;
  /** 原版 damage type id（DamageTypes / datagen damage_type）；标签/绕过由 DAMAGE_TYPE_TRAITS 推导。 */
  damageType: DamageTypeId;
  /** 远程攻击（箭/弩/投掷物/魔法远程/火球/音波等）。 */
  ranged: boolean;
  /** 原版特殊攻击（非普通近战/弓弩箭类：火球、药水、尖牙、光束、音波、爆炸、龙息等）。 */
  special: boolean;
  /** 苦力怕式二值爆炸威胁（引信必炸、不可对拼；与 explosion 伤害来源区分）。 */
  binaryExplosive?: boolean;
  /**
   * 该远程攻击方式所需的持握武器；缺省表示不依赖主手武器（近战/特殊攻击/受击反伤）。
   * 装备可读时只有匹配武器类别的远程模式保留；未知主手物品保守保留全部档案模式。
   */
  weapon?: VanillaAttackWeapon;
  /**
   * false 表示该攻击方式含非原版确定的估算来源（未知物种占位、未知体型、1s 近似周期等），
   * 缺省视为已知；调用方不得据此判定可打/安全。
   */
  known?: boolean;
  /** 机制来源与附带效果（点燃、凋零、药水效果等；不进入单次伤害公式）。 */
  note?: string;
}

/** 完整生物攻击档案：主攻击字段平铺 + 全部攻击方式。 */
export interface VanillaMobAttackProfile extends VanillaMobAttackMode {
  armor: number;
  armorToughness: number;
  /** 全部攻击方式（主攻击在最前）。 */
  attacks: readonly VanillaMobAttackMode[];
}

/** 原版生物默认属性；读不到的字段为 null。 */
export interface VanillaMobData {
  category: VanillaMobCategory;
  followRange: number | null;
  maxHealth: number | null;
  attackDamage: number | null;
  attackSpeed: number | null;
  armor: number | null;
  armorToughness: number | null;
  eyeHeight: number | null;
}

/** 原版物品战斗/护甲属性；读不到的字段为 null。 */
export interface VanillaItemData {
  attackDamage: number | null;
  attackSpeed: number | null;
  armor: number | null;
  armorToughness: number | null;
}

/** 原版 1.21.4 生物默认属性表（键为规范化生物名）。 */
export const VANILLA_MOB_DATA: Readonly<Record<string, VanillaMobData>> = Object.freeze({
  allay: {
    category: 'passive',
    followRange: 16,
    maxHealth: 20,
    attackDamage: 2,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 0.36,
  },
  armadillo: {
    category: 'passive',
    followRange: 16,
    maxHealth: 12,
    attackDamage: null,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 0.26,
  },
  axolotl: {
    category: 'passive',
    followRange: 16,
    maxHealth: 14,
    attackDamage: 2,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 0.2751,
  },
  bat: {
    category: 'passive',
    followRange: 16,
    maxHealth: 6,
    attackDamage: null,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 0.45,
  },
  bee: {
    category: 'passive',
    followRange: 16,
    maxHealth: 10,
    attackDamage: 2,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 0.3,
  },
  blaze: {
    category: 'hostile',
    followRange: 48,
    maxHealth: 20,
    attackDamage: 6,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 1.53,
  },
  bogged: {
    category: 'hostile',
    followRange: 16,
    maxHealth: 16,
    attackDamage: 2,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 1.74,
  },
  breeze: {
    category: 'hostile',
    followRange: 24,
    maxHealth: 30,
    attackDamage: 3,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 1.3452,
  },
  camel: {
    category: 'passive',
    followRange: 16,
    maxHealth: 32,
    attackDamage: null,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 2.275,
  },
  cat: {
    category: 'passive',
    followRange: 16,
    maxHealth: 10,
    attackDamage: 3,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 0.35,
  },
  cave_spider: {
    category: 'hostile',
    followRange: 16,
    maxHealth: 12,
    attackDamage: 2,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 0.45,
  },
  chicken: {
    category: 'food',
    followRange: 16,
    maxHealth: 4,
    attackDamage: null,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 0.644,
  },
  cod: {
    category: 'food',
    followRange: 16,
    maxHealth: 3,
    attackDamage: null,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 0.195,
  },
  cow: {
    category: 'food',
    followRange: 16,
    maxHealth: 10,
    attackDamage: null,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 1.3,
  },
  creaking: {
    category: 'hostile',
    followRange: 32,
    maxHealth: 1,
    attackDamage: 3,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 2.3,
  },
  creeper: {
    category: 'hostile',
    followRange: 16,
    maxHealth: 20,
    attackDamage: 2,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 1.445,
  },
  dolphin: {
    category: 'passive',
    followRange: 16,
    maxHealth: 10,
    attackDamage: 3,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 0.3,
  },
  donkey: {
    category: 'passive',
    followRange: 16,
    maxHealth: 53,
    attackDamage: null,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 1.425,
  },
  drowned: {
    category: 'hostile',
    followRange: 35,
    maxHealth: 20,
    attackDamage: 3,
    attackSpeed: null,
    armor: 2,
    armorToughness: 0,
    eyeHeight: 1.74,
  },
  elder_guardian: {
    category: 'hostile',
    followRange: 16,
    maxHealth: 80,
    attackDamage: 8,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 0.99875,
  },
  ender_dragon: {
    category: 'hostile',
    followRange: 16,
    maxHealth: 200,
    attackDamage: null,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 6.8,
  },
  enderman: {
    category: 'neutral',
    followRange: 64,
    maxHealth: 40,
    attackDamage: 7,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 2.55,
  },
  endermite: {
    category: 'hostile',
    followRange: 16,
    maxHealth: 8,
    attackDamage: 2,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 0.13,
  },
  evoker: {
    category: 'hostile',
    followRange: 12,
    maxHealth: 24,
    attackDamage: 2,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 1.6575,
  },
  fox: {
    category: 'passive',
    followRange: 32,
    maxHealth: 10,
    attackDamage: 2,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 0.4,
  },
  frog: {
    category: 'passive',
    followRange: 16,
    maxHealth: 10,
    attackDamage: 10,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 0.425,
  },
  ghast: {
    category: 'hostile',
    followRange: 100,
    maxHealth: 10,
    attackDamage: null,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 2.6,
  },
  giant: {
    category: 'hostile',
    followRange: 16,
    maxHealth: 100,
    attackDamage: 50,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 10.44,
  },
  glow_squid: {
    category: 'passive',
    followRange: 16,
    maxHealth: 10,
    attackDamage: null,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 0.4,
  },
  goat: {
    category: 'passive',
    followRange: 16,
    maxHealth: 10,
    attackDamage: 2,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 1.105,
  },
  guardian: {
    category: 'hostile',
    followRange: 16,
    maxHealth: 30,
    attackDamage: 6,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 0.425,
  },
  hoglin: {
    category: 'hostile',
    followRange: 16,
    maxHealth: 40,
    attackDamage: 6,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 1.19,
  },
  horse: {
    category: 'passive',
    followRange: 16,
    maxHealth: 53,
    attackDamage: null,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 1.52,
  },
  husk: {
    category: 'hostile',
    followRange: 35,
    maxHealth: 20,
    attackDamage: 3,
    attackSpeed: null,
    armor: 2,
    armorToughness: 0,
    eyeHeight: 1.74,
  },
  illusioner: {
    category: 'hostile',
    followRange: 18,
    maxHealth: 32,
    attackDamage: 2,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 1.6575,
  },
  iron_golem: {
    category: 'passive',
    followRange: 16,
    maxHealth: 100,
    attackDamage: 15,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 2.295,
  },
  llama: {
    category: 'passive',
    followRange: 16,
    maxHealth: 53,
    attackDamage: null,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 1.7765,
  },
  magma_cube: {
    category: 'hostile',
    followRange: 16,
    maxHealth: 20,
    attackDamage: 2,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 0.325,
  },
  mooshroom: {
    category: 'food',
    followRange: 16,
    maxHealth: 10,
    attackDamage: null,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 1.3,
  },
  mule: {
    category: 'passive',
    followRange: 16,
    maxHealth: 53,
    attackDamage: null,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 1.52,
  },
  ocelot: {
    category: 'passive',
    followRange: 16,
    maxHealth: 10,
    attackDamage: 3,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 0.595,
  },
  panda: {
    category: 'passive',
    followRange: 16,
    maxHealth: 20,
    attackDamage: 6,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 1.0625,
  },
  parrot: {
    category: 'passive',
    followRange: 16,
    maxHealth: 6,
    attackDamage: 3,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 0.54,
  },
  phantom: {
    category: 'hostile',
    followRange: 16,
    maxHealth: 20,
    attackDamage: 2,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 0.175,
  },
  pig: {
    category: 'food',
    followRange: 16,
    maxHealth: 10,
    attackDamage: null,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 0.765,
  },
  piglin: {
    category: 'neutral',
    followRange: 16,
    maxHealth: 16,
    attackDamage: 5,
    // 主攻击取猪灵默认 50% 生成的弩（projectile）；金剑近战在 VANILLA_MOB_ATTACKS.attacks。
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 1.79,
  },
  piglin_brute: {
    category: 'hostile',
    followRange: 12,
    maxHealth: 50,
    attackDamage: 7,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 1.79,
  },
  pillager: {
    category: 'hostile',
    followRange: 32,
    maxHealth: 24,
    attackDamage: 5,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 1.6575,
  },
  polar_bear: {
    category: 'passive',
    followRange: 20,
    maxHealth: 30,
    attackDamage: 6,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 1.19,
  },
  pufferfish: {
    category: 'passive',
    followRange: 16,
    maxHealth: 3,
    attackDamage: null,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 0.455,
  },
  rabbit: {
    category: 'food',
    followRange: 16,
    maxHealth: 3,
    attackDamage: 3,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 0.425,
  },
  ravager: {
    category: 'hostile',
    followRange: 32,
    maxHealth: 100,
    attackDamage: 12,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 1.87,
  },
  salmon: {
    category: 'food',
    followRange: 16,
    maxHealth: 3,
    attackDamage: null,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 0.26,
  },
  sheep: {
    category: 'food',
    followRange: 16,
    maxHealth: 8,
    attackDamage: null,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 1.235,
  },
  shulker: {
    category: 'hostile',
    followRange: 16,
    maxHealth: 30,
    attackDamage: null,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 0.5,
  },
  silverfish: {
    category: 'hostile',
    followRange: 16,
    maxHealth: 8,
    attackDamage: 1,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 0.13,
  },
  skeleton: {
    category: 'hostile',
    followRange: 16,
    maxHealth: 20,
    attackDamage: 2,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 1.74,
  },
  skeleton_horse: {
    category: 'passive',
    followRange: 16,
    maxHealth: 15,
    attackDamage: null,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 1.52,
  },
  slime: {
    category: 'hostile',
    followRange: 16,
    maxHealth: 20,
    attackDamage: 2,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 0.325,
  },
  sniffer: {
    category: 'passive',
    followRange: 16,
    maxHealth: 14,
    attackDamage: null,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 1.05,
  },
  snow_golem: {
    category: 'passive',
    followRange: 16,
    maxHealth: 4,
    attackDamage: null,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 1.7,
  },
  spider: {
    category: 'hostile',
    followRange: 16,
    maxHealth: 16,
    attackDamage: 2,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 0.65,
  },
  squid: {
    category: 'passive',
    followRange: 16,
    maxHealth: 10,
    attackDamage: null,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 0.4,
  },
  stray: {
    category: 'hostile',
    followRange: 16,
    maxHealth: 20,
    attackDamage: 2,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 1.74,
  },
  strider: {
    category: 'passive',
    followRange: 16,
    maxHealth: 20,
    attackDamage: null,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 1.445,
  },
  tadpole: {
    category: 'passive',
    followRange: 16,
    maxHealth: 6,
    attackDamage: null,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 0.19500001,
  },
  trader_llama: {
    category: 'passive',
    followRange: 16,
    maxHealth: 53,
    attackDamage: null,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 1.7765,
  },
  tropical_fish: {
    category: 'passive',
    followRange: 16,
    maxHealth: 3,
    attackDamage: null,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 0.26,
  },
  turtle: {
    category: 'passive',
    followRange: 16,
    maxHealth: 30,
    attackDamage: null,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 0.34,
  },
  vex: {
    category: 'hostile',
    followRange: 16,
    maxHealth: 14,
    attackDamage: 4,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 0.51875,
  },
  villager: {
    category: 'passive',
    followRange: 16,
    maxHealth: 20,
    attackDamage: null,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 1.62,
  },
  vindicator: {
    category: 'hostile',
    followRange: 12,
    maxHealth: 24,
    attackDamage: 5,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 1.6575,
  },
  wandering_trader: {
    category: 'passive',
    followRange: 16,
    maxHealth: 20,
    attackDamage: null,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 1.62,
  },
  warden: {
    category: 'hostile',
    followRange: 24,
    maxHealth: 500,
    attackDamage: 30,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 2.465,
  },
  witch: {
    category: 'hostile',
    followRange: 16,
    maxHealth: 26,
    attackDamage: 2,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 1.62,
  },
  wither: {
    category: 'hostile',
    followRange: 40,
    maxHealth: 300,
    attackDamage: 2,
    attackSpeed: null,
    armor: 4,
    armorToughness: 0,
    eyeHeight: 2.975,
  },
  wither_skeleton: {
    category: 'hostile',
    followRange: 16,
    maxHealth: 20,
    // finalizeSpawn 将基础 attack_damage 设为 4（AbstractSkeleton 属性包默认 2，默认持石剑 +4 → 8）。
    attackDamage: 4,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 2.1,
  },
  wolf: {
    category: 'passive',
    followRange: 16,
    maxHealth: 8,
    attackDamage: 4,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 0.68,
  },
  zoglin: {
    category: 'hostile',
    followRange: 16,
    maxHealth: 40,
    attackDamage: 6,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 1.19,
  },
  zombie: {
    category: 'hostile',
    followRange: 35,
    maxHealth: 20,
    attackDamage: 3,
    attackSpeed: null,
    armor: 2,
    armorToughness: 0,
    eyeHeight: 1.74,
  },
  zombie_horse: {
    category: 'passive',
    followRange: 16,
    maxHealth: 15,
    attackDamage: null,
    attackSpeed: null,
    armor: 0,
    armorToughness: 0,
    eyeHeight: 1.52,
  },
  zombie_villager: {
    category: 'hostile',
    followRange: 35,
    maxHealth: 20,
    attackDamage: 3,
    attackSpeed: null,
    armor: 2,
    armorToughness: 0,
    eyeHeight: 1.74,
  },
  zombified_piglin: {
    category: 'neutral',
    followRange: 35,
    maxHealth: 20,
    attackDamage: 5,
    attackSpeed: null,
    armor: 2,
    armorToughness: 0,
    eyeHeight: 1.79,
  },
});

interface MobAttackInput {
  attack: string;
  damage: number;
  intervalSec: number;
  damageType: DamageTypeId;
  ranged?: boolean;
  special?: boolean;
  binaryExplosive?: boolean;
  weapon?: VanillaAttackWeapon;
  known?: boolean;
  note?: string;
}

interface MobAttackInputs {
  primary: MobAttackInput;
  additional?: readonly MobAttackInput[];
}

function makeAttackMode(input: MobAttackInput): VanillaMobAttackMode {
  if (damageTypeTraits(input.damageType) == null) {
    throw new Error(`unknown damageType in VANILLA_MOB_ATTACKS: ${input.damageType}`);
  }
  const mode: VanillaMobAttackMode = {
    attack: input.attack,
    damage: input.damage,
    intervalSec: input.intervalSec,
    damageType: input.damageType,
    ranged: input.ranged === true,
    special: input.special === true,
    known: input.known !== false,
  };
  if (input.binaryExplosive === true) mode.binaryExplosive = true;
  if (input.weapon != null) mode.weapon = input.weapon;
  if (input.note != null) mode.note = input.note;
  return Object.freeze(mode);
}

/**
 * 全部已知敌对与中立生物的原版攻击档案输入（普通难度）。
 * 数值/周期/来源均从 1.21.4 jar 字节码与 datagen 核对：
 * - 近战：Monster/Mob doHurtTarget + MeleeAttackGoal（20t=1s）或 brain MeleeAttack 冷却；
 * - 弓：AbstractSkeleton + RangedBowAttackGoal（间隔 c + 20t 拉弓）；箭伤害
 *   ceil(箭速1.6 × setBaseDamageFromMob(1.0) 均值 2.22) ≈ 4；
 * - 弩：RangedCrossbowAttackGoal / CrossbowAttack（25t 蓄力 + 20+rand20t 冷却，均 56.5t）；
 * - 特殊：Ghast/Wither/Shulker/Breeze/Guardian/Evoker/Witch/Warden/EnderDragon 等各自 AI/实体机制。
 */
const MOB_ATTACK_INPUTS: Readonly<Record<string, MobAttackInputs>> = {
  blaze: {
    primary: {
      attack: 'fireball',
      damage: 5,
      intervalSec: 178 / 60,
      damageType: 'fireball',
      ranged: true,
      special: true,
      note: 'SmallFireball 直击 5.0 + 点燃 5s；BlazeAttackGoal 60t 蓄力 + 3 发×6t + 100t 冷却 = 178t/3 发',
    },
    additional: [
      {
        attack: 'melee',
        damage: 6,
        intervalSec: 1,
        damageType: 'mob_attack',
        note: '4 格内近战 attack_damage 6，冷却 20t',
      },
    ],
  },
  bogged: {
    primary: {
      attack: 'arrow',
      damage: 4,
      intervalSec: 4.5,
      damageType: 'arrow',
      ranged: true,
      weapon: 'bow',
      note: 'AbstractSkeleton 毒箭：普通难度弓间隔 70t + 20t 拉弓 = 90t；Power 每级附加入箭伤害；附带中毒 100t',
    },
    additional: [{ attack: 'melee', damage: 2, intervalSec: 1, damageType: 'mob_attack', note: '无弓时近战 2' }],
  },
  breeze: {
    primary: {
      attack: 'wind_charge',
      damage: 1,
      intervalSec: 2.5,
      damageType: 'wind_charge',
      ranged: true,
      special: true,
      note: 'BreezeWindCharge 直击 1.0（爆炸只击退不伤害）；Shoot 20t 蓄力 + 10t 冷却，LongJump 落地补充射击记忆（周期约 50t）',
    },
  },
  cave_spider: {
    primary: {
      attack: 'melee',
      damage: 2,
      intervalSec: 1,
      damageType: 'mob_attack',
      note: 'MeleeAttackGoal 20t；附带中毒',
    },
  },
  creaking: {
    primary: {
      attack: 'melee',
      damage: 3,
      intervalSec: 2,
      damageType: 'mob_attack',
      note: 'CreakingAi MeleeAttack 冷却 40t',
    },
  },
  creeper: {
    primary: {
      attack: 'explosion',
      damage: 43,
      intervalSec: 1.5,
      damageType: 'explosion',
      special: true,
      binaryExplosive: true,
      note: '引信 30t；普通爆炸威力 3 中心上限 7×(2×3)+1=43',
    },
  },
  drowned: {
    primary: {
      attack: 'melee',
      damage: 3,
      intervalSec: 1,
      damageType: 'mob_attack',
      note: '默认空手近战 3；MeleeAttackGoal 20t',
    },
    additional: [
      {
        attack: 'trident_throw',
        damage: 8,
        intervalSec: 2,
        damageType: 'trident',
        ranged: true,
        special: true,
        weapon: 'trident',
        note: '持三叉戟时 RangedAttackGoal 40t 投掷 ThrownTrident 基础 8.0；默认生成约 6% 持三叉戟',
      },
    ],
  },
  elder_guardian: {
    primary: {
      attack: 'beam',
      damage: 3,
      intervalSec: 3.5,
      damageType: 'indirect_magic',
      ranged: true,
      special: true,
      note: '光束基础 1.0 + 远古守卫者 +2.0（普通 3.0）；GuardianAttackGoal 10t 预热 + p()=60t = 70t；绕护甲',
    },
    additional: [
      {
        attack: 'thorns',
        damage: 2,
        intervalSec: 0.5,
        damageType: 'thorns',
        special: true,
        note: '受击反伤 2.0 thorns（generic，受护甲/保护附魔影响）：守卫者未移动且攻击来源非 magic/爆炸/反伤时对近战攻击者触发；按受击冷却 0.5s 折算上限；metadata[16] moving=true 时收起尖刺不生效',
      },
    ],
  },
  ender_dragon: {
    primary: {
      attack: 'contact',
      damage: 10,
      intervalSec: 0.5,
      damageType: 'mob_attack',
      special: true,
      note: '头/颈碰撞 10.0、翅碰撞 5.0；目标 10t (0.5s) 受击冷却',
    },
    additional: [
      {
        attack: 'dragon_breath',
        damage: 6,
        intervalSec: 1,
        damageType: 'indirect_magic',
        ranged: true,
        special: true,
        note: '龙息云 HARM 效果经 indirect_magic 结算（绕护甲）；火球云 6、坐姿吐息云 3，每 20t 可重命中',
      },
    ],
  },
  enderman: {
    primary: {
      attack: 'melee',
      damage: 7,
      intervalSec: 1,
      damageType: 'mob_attack',
      note: 'attack_damage 7；MeleeAttackGoal 20t',
    },
  },
  endermite: {
    primary: { attack: 'melee', damage: 2, intervalSec: 1, damageType: 'mob_attack' },
  },
  evoker: {
    primary: {
      attack: 'fangs',
      damage: 6,
      intervalSec: 5,
      damageType: 'indirect_magic',
      ranged: true,
      special: true,
      note: 'EvokerFangs 6.0 间接魔法（绕护甲）；EvokerAttackSpellGoal 冷却 100t=5s，1s 后出尖牙',
    },
  },
  ghast: {
    primary: {
      attack: 'fireball_explosion',
      damage: 15,
      intervalSec: 3,
      damageType: 'explosion',
      ranged: true,
      special: true,
      note: 'LargeFireball 撞方块爆炸威力 1 中心上限 15；GhastShootFireballGoal 20→-40 = 60t',
    },
    additional: [
      {
        attack: 'fireball_direct',
        damage: 6,
        intervalSec: 3,
        damageType: 'fireball',
        ranged: true,
        special: true,
        note: 'LargeFireball 直击 6.0（fireball ∈ fire+projectile；实体命中不爆炸）',
      },
    ],
  },
  giant: {
    primary: {
      attack: 'melee',
      damage: 50,
      intervalSec: 1,
      damageType: 'mob_attack',
      note: '原版无 AI 目标、不主动攻击；记录属性攻击伤害 50',
    },
  },
  guardian: {
    primary: {
      attack: 'beam',
      damage: 1,
      intervalSec: 4.5,
      damageType: 'indirect_magic',
      ranged: true,
      special: true,
      note: '光束 1.0（普通难度）；GuardianAttackGoal 10t 预热 + 80t = 90t；绕护甲',
    },
    additional: [
      {
        attack: 'thorns',
        damage: 2,
        intervalSec: 0.5,
        damageType: 'thorns',
        special: true,
        note: '受击反伤 2.0 thorns（generic，受护甲/保护附魔影响）：守卫者未移动且攻击来源非 magic/爆炸/反伤时对近战攻击者触发；按受击冷却 0.5s 折算上限；metadata[16] moving=true 时收起尖刺不生效',
      },
    ],
  },
  hoglin: {
    primary: {
      attack: 'melee',
      damage: 5.5,
      intervalSec: 2,
      damageType: 'mob_attack',
      note: 'HoglinBase.attack 成年伤害 6/2 + rand(6) = 3..8 均值 5.5；MeleeAttack 冷却 40t；击退',
    },
  },
  husk: {
    primary: {
      attack: 'melee',
      damage: 3,
      intervalSec: 1,
      damageType: 'mob_attack',
      note: '默认空手近战 3；MeleeAttackGoal 20t',
    },
  },
  illusioner: {
    primary: {
      attack: 'arrow',
      damage: 4,
      intervalSec: 2,
      damageType: 'arrow',
      ranged: true,
      weapon: 'bow',
      note: 'RangedBowAttackGoal(20,15) 20t + 20t 拉弓 = 40t；箭伤害约 4；Power 每级附加入箭伤害',
    },
  },
  llama: {
    primary: {
      attack: 'spit',
      damage: 1,
      intervalSec: 2,
      damageType: 'thrown',
      ranged: true,
      special: true,
      note: 'LlamaSpit 1.0（thrown ∈ #is_projectile）；RangedAttackGoal(1.25, 40, 20) 40t=2s',
    },
  },
  magma_cube: {
    primary: {
      attack: 'melee',
      damage: 2,
      intervalSec: 1,
      damageType: 'mob_attack',
      note: 'MagmaCube：攻击伤害 = 体型 + 2（getAttackDamage = super + 2，自然 3/4/6）、护甲 3×size；实体 metadata[16] 可读时按真实体型：生命 size²、伤害 size+2、护甲 3×size，读不到时战斗数值标为未知（known=false，不按典型值当安全）；档案数值是典型体型参考；落地攻击间隔 rand(20)+10t',
    },
  },
  phantom: {
    primary: {
      attack: 'melee',
      damage: 2,
      intervalSec: 9.5,
      damageType: 'mob_attack',
      special: true,
      note: '俯冲撞击 2.0；PhantomAttackStrategyGoal 俯冲后间隔 (8+rand4)×20t 平均 190t≈9.5s',
    },
  },
  piglin: {
    primary: {
      attack: 'crossbow',
      damage: 4,
      intervalSec: 2.825,
      damageType: 'arrow',
      ranged: true,
      weapon: 'crossbow',
      note: '默认 50% 弩/50% 金剑；CrossbowAttack 25t 蓄力 + 20+rand20 t 冷却（均 56.5t）；弩箭 4；Quick Charge 每级缩短 5t 蓄力，Power 每级附加入箭伤害；持弩时近战目标禁用（原版 MeleeAttack 检查可发射弹射武器），只保留弩模式',
    },
    additional: [
      {
        attack: 'melee',
        damage: 8,
        intervalSec: 1,
        damageType: 'mob_attack',
        note: '金剑：基础 5 + 金剑 +3 = 8；MeleeAttack 冷却 20t',
      },
    ],
  },
  piglin_brute: {
    primary: {
      attack: 'melee',
      damage: 13,
      intervalSec: 1,
      damageType: 'mob_attack',
      note: '基础 7 + 金斧 +6 = 13；MeleeAttack 冷却 20t',
    },
  },
  pillager: {
    primary: {
      attack: 'crossbow',
      damage: 4,
      intervalSec: 2.825,
      damageType: 'arrow',
      ranged: true,
      weapon: 'crossbow',
      note: 'RangedCrossbowAttackGoal 25t 蓄力 + 20+rand20 t 冷却（均 56.5t）；弩箭 baseDamage 2.0×速度 1.6 ceil=4；Quick Charge 每级缩短 5t 蓄力，Power 每级附加入箭伤害',
    },
  },
  ravager: {
    primary: {
      attack: 'melee',
      damage: 12,
      intervalSec: 1,
      damageType: 'mob_attack',
      note: 'attack_damage 12；MeleeAttackGoal 20t；护盾格挡后眩晕 40t 接 6.0 咆哮 AoE',
    },
  },
  shulker: {
    primary: {
      attack: 'bullet',
      damage: 4,
      intervalSec: 3.25,
      damageType: 'mob_projectile',
      ranged: true,
      special: true,
      note: 'ShulkerBullet 4.0 + 漂浮 200t；冷却 20+rand(10)×10 tick 平均 65t=3.25s',
    },
  },
  silverfish: {
    primary: { attack: 'melee', damage: 1, intervalSec: 1, damageType: 'mob_attack' },
  },
  skeleton: {
    primary: {
      attack: 'arrow',
      damage: 4,
      intervalSec: 3,
      damageType: 'arrow',
      ranged: true,
      weapon: 'bow',
      note: '普通难度弓间隔 40t + 20t 拉弓 = 60t；setBaseDamageFromMob(1.0) 均 2.22×箭速 1.6 → ceil≈4；Power 每级附加入箭伤害；持弓时 AbstractSkeleton 切弓模式（不近战），无弓才近战',
    },
    additional: [{ attack: 'melee', damage: 2, intervalSec: 1, damageType: 'mob_attack', note: '无弓时近战 2' }],
  },
  slime: {
    primary: {
      attack: 'melee',
      damage: 2,
      intervalSec: 1,
      damageType: 'mob_attack',
      note: 'Slime：攻击伤害 = 体型（isDealsDamage 要求非 tiny，体型 ≤1 不造成伤害，自然 2/4）；实体 metadata[16] 可读时按真实体型：生命 size²、伤害 size（size≤1 为 0），读不到时战斗数值标为未知（known=false，不按典型值当安全）；档案数值是典型体型参考；落地攻击间隔 rand(20)+10t',
    },
  },
  spider: {
    primary: { attack: 'melee', damage: 2, intervalSec: 1, damageType: 'mob_attack' },
  },
  stray: {
    primary: {
      attack: 'arrow',
      damage: 4,
      intervalSec: 3,
      damageType: 'arrow',
      ranged: true,
      weapon: 'bow',
      note: '普通难度弓间隔 40t + 20t 拉弓 = 60t；箭伤害约 4；Power 每级附加入箭伤害；附带缓慢 600t；持弓时不近战',
    },
    additional: [{ attack: 'melee', damage: 2, intervalSec: 1, damageType: 'mob_attack', note: '无弓时近战 2' }],
  },
  trader_llama: {
    primary: {
      attack: 'spit',
      damage: 1,
      intervalSec: 2,
      damageType: 'thrown',
      ranged: true,
      special: true,
      note: '同 Llama：LlamaSpit 1.0（thrown ∈ #is_projectile）；40t=2s；仅对僵尸/灾厄村民等目标主动 spit',
    },
  },
  vex: {
    primary: {
      attack: 'melee',
      damage: 4,
      intervalSec: 1,
      damageType: 'mob_attack',
      known: false,
      note: 'VexChargeAttackGoal 接触 doHurtTarget 4；无固定冷却，1s 是近似估计周期（非原版数值，known=false，不可据此判可打）',
    },
  },
  vindicator: {
    primary: {
      attack: 'melee',
      damage: 13,
      intervalSec: 1,
      damageType: 'mob_attack',
      note: '基础 5 + 铁斧 +8 = 13；MeleeAttackGoal 20t',
    },
  },
  warden: {
    primary: {
      attack: 'sonic_boom',
      damage: 10,
      intervalSec: 5,
      damageType: 'sonic_boom',
      ranged: true,
      special: true,
      note: 'SonicBoom 10.0，绕过护甲与保护附魔；行为 60t + 冷却 40t = 100t=5s；射程 15 格',
    },
    additional: [
      {
        attack: 'melee',
        damage: 30,
        intervalSec: 0.9,
        damageType: 'mob_attack',
        note: 'attack_damage 30；MeleeAttack 冷却 18t',
      },
    ],
  },
  witch: {
    primary: {
      attack: 'potion',
      damage: 6,
      intervalSec: 3,
      damageType: 'indirect_magic',
      ranged: true,
      special: true,
      note: 'RangedAttackGoal 60t；伤害药水 I = 6 间接魔法（绕护甲）；另投减速/中毒/虚弱药水',
    },
  },
  wither: {
    primary: {
      attack: 'wither_skull',
      damage: 8,
      intervalSec: 2,
      damageType: 'wither_skull',
      ranged: true,
      special: true,
      note: 'WitherSkull 直击 8.0 + 凋零效果（普通 10s）；RangedAttackGoal 40t',
    },
    additional: [
      {
        attack: 'wither_skull_explosion',
        damage: 15,
        intervalSec: 2,
        damageType: 'explosion',
        ranged: true,
        special: true,
        note: 'WitherSkull 撞方块 explode power 1，中心上限 7×(2×1)+1=15（#is_explosion，受防爆保护）；同一次 40t 射击的两种命中方式',
      },
    ],
  },
  wither_skeleton: {
    primary: {
      attack: 'melee',
      damage: 8,
      intervalSec: 1,
      damageType: 'mob_attack',
      note: '默认持石剑：finalizeSpawn 基础 4 + 石剑 +4 = 8；近战附带凋零 200t',
    },
    additional: [
      {
        attack: 'arrow',
        damage: 4,
        intervalSec: 3,
        damageType: 'arrow',
        ranged: true,
        weapon: 'bow',
        note: '持弓时 AbstractSkeleton 切弓模式射火焰箭（点燃 100t）；间隔同骷髅 60t；Power 每级附加入箭伤害',
      },
    ],
  },
  zombie: {
    primary: {
      attack: 'melee',
      damage: 3,
      intervalSec: 1,
      damageType: 'mob_attack',
      note: '默认空手 3；MeleeAttackGoal 20t；稀有生成铁剑/铁锹按装备属性修饰计入',
    },
  },
  zombie_villager: {
    primary: {
      attack: 'melee',
      damage: 3,
      intervalSec: 1,
      damageType: 'mob_attack',
      note: '默认空手 3；MeleeAttackGoal 20t',
    },
  },
  zoglin: {
    primary: {
      attack: 'melee',
      damage: 5.5,
      intervalSec: 2,
      damageType: 'mob_attack',
      note: 'HoglinBase.attack 伤害 6/2 + rand(6) = 3..8 均值 5.5；MeleeAttack 冷却 40t',
    },
  },
  zombified_piglin: {
    primary: {
      attack: 'melee',
      damage: 8,
      intervalSec: 1,
      damageType: 'mob_attack',
      note: '默认金剑：基础 5 + 金剑 +3 = 8；MeleeAttackGoal 20t',
    },
  },
};

/** 原版 1.21.4 已知敌对/中立生物攻击档案（键为规范化生物名；armor 来自 VANILLA_MOB_DATA）。 */
export const VANILLA_MOB_ATTACKS: Readonly<Record<string, VanillaMobAttackProfile>> = Object.freeze(
  Object.fromEntries(
    Object.entries(MOB_ATTACK_INPUTS).map(([name, inputs]) => {
      const attacks = Object.freeze([makeAttackMode(inputs.primary), ...(inputs.additional ?? []).map(makeAttackMode)]);
      const primary = attacks[0]!;
      const data = VANILLA_MOB_DATA[name];
      return [
        name,
        Object.freeze({
          ...primary,
          armor: data?.armor ?? 0,
          armorToughness: data?.armorToughness ?? 0,
          attacks,
        }),
      ];
    }),
  ),
);

/**
 * 原版 1.21.4 物品战斗/护甲属性表（键为规范化物品名）。
 * 仅在物品没有提供 attribute_modifiers 组件且未被 `item.removedComponents` 移除时作为默认回退。
 */
export const VANILLA_ITEM_DATA: Readonly<Record<string, VanillaItemData>> = Object.freeze({
  chainmail_boots: { attackDamage: null, attackSpeed: null, armor: 1, armorToughness: 0 },
  chainmail_chestplate: { attackDamage: null, attackSpeed: null, armor: 5, armorToughness: 0 },
  chainmail_helmet: { attackDamage: null, attackSpeed: null, armor: 2, armorToughness: 0 },
  chainmail_leggings: { attackDamage: null, attackSpeed: null, armor: 4, armorToughness: 0 },
  diamond_axe: { attackDamage: 9, attackSpeed: 1, armor: null, armorToughness: null },
  diamond_boots: { attackDamage: null, attackSpeed: null, armor: 3, armorToughness: 2 },
  diamond_chestplate: { attackDamage: null, attackSpeed: null, armor: 8, armorToughness: 2 },
  diamond_helmet: { attackDamage: null, attackSpeed: null, armor: 3, armorToughness: 2 },
  diamond_hoe: { attackDamage: 1, attackSpeed: 4, armor: null, armorToughness: null },
  diamond_leggings: { attackDamage: null, attackSpeed: null, armor: 6, armorToughness: 2 },
  diamond_pickaxe: { attackDamage: 5, attackSpeed: 1.2, armor: null, armorToughness: null },
  diamond_shovel: { attackDamage: 5.5, attackSpeed: 1, armor: null, armorToughness: null },
  diamond_sword: { attackDamage: 7, attackSpeed: 1.6, armor: null, armorToughness: null },
  golden_axe: { attackDamage: 7, attackSpeed: 1, armor: null, armorToughness: null },
  golden_boots: { attackDamage: null, attackSpeed: null, armor: 1, armorToughness: 0 },
  golden_chestplate: { attackDamage: null, attackSpeed: null, armor: 5, armorToughness: 0 },
  golden_helmet: { attackDamage: null, attackSpeed: null, armor: 2, armorToughness: 0 },
  golden_hoe: { attackDamage: 1, attackSpeed: 1, armor: null, armorToughness: null },
  golden_leggings: { attackDamage: null, attackSpeed: null, armor: 3, armorToughness: 0 },
  golden_pickaxe: { attackDamage: 2, attackSpeed: 1.2, armor: null, armorToughness: null },
  golden_shovel: { attackDamage: 2.5, attackSpeed: 1, armor: null, armorToughness: null },
  golden_sword: { attackDamage: 4, attackSpeed: 1.6, armor: null, armorToughness: null },
  iron_axe: { attackDamage: 9, attackSpeed: 0.9, armor: null, armorToughness: null },
  iron_boots: { attackDamage: null, attackSpeed: null, armor: 2, armorToughness: 0 },
  iron_chestplate: { attackDamage: null, attackSpeed: null, armor: 6, armorToughness: 0 },
  iron_helmet: { attackDamage: null, attackSpeed: null, armor: 2, armorToughness: 0 },
  iron_hoe: { attackDamage: 1, attackSpeed: 3, armor: null, armorToughness: null },
  iron_leggings: { attackDamage: null, attackSpeed: null, armor: 5, armorToughness: 0 },
  iron_pickaxe: { attackDamage: 4, attackSpeed: 1.2, armor: null, armorToughness: null },
  iron_shovel: { attackDamage: 4.5, attackSpeed: 1, armor: null, armorToughness: null },
  iron_sword: { attackDamage: 6, attackSpeed: 1.6, armor: null, armorToughness: null },
  leather_boots: { attackDamage: null, attackSpeed: null, armor: 1, armorToughness: 0 },
  leather_chestplate: { attackDamage: null, attackSpeed: null, armor: 3, armorToughness: 0 },
  leather_helmet: { attackDamage: null, attackSpeed: null, armor: 1, armorToughness: 0 },
  leather_leggings: { attackDamage: null, attackSpeed: null, armor: 2, armorToughness: 0 },
  mace: { attackDamage: 6, attackSpeed: 0.6, armor: null, armorToughness: null },
  netherite_axe: { attackDamage: 10, attackSpeed: 1, armor: null, armorToughness: null },
  netherite_boots: { attackDamage: null, attackSpeed: null, armor: 3, armorToughness: 3 },
  netherite_chestplate: { attackDamage: null, attackSpeed: null, armor: 8, armorToughness: 3 },
  netherite_helmet: { attackDamage: null, attackSpeed: null, armor: 3, armorToughness: 3 },
  netherite_hoe: { attackDamage: 1, attackSpeed: 4, armor: null, armorToughness: null },
  netherite_leggings: { attackDamage: null, attackSpeed: null, armor: 6, armorToughness: 3 },
  netherite_pickaxe: { attackDamage: 6, attackSpeed: 1.2, armor: null, armorToughness: null },
  netherite_shovel: { attackDamage: 6.5, attackSpeed: 1, armor: null, armorToughness: null },
  netherite_sword: { attackDamage: 8, attackSpeed: 1.6, armor: null, armorToughness: null },
  stone_axe: { attackDamage: 9, attackSpeed: 0.8, armor: null, armorToughness: null },
  stone_hoe: { attackDamage: 1, attackSpeed: 2, armor: null, armorToughness: null },
  stone_pickaxe: { attackDamage: 3, attackSpeed: 1.2, armor: null, armorToughness: null },
  stone_shovel: { attackDamage: 3.5, attackSpeed: 1, armor: null, armorToughness: null },
  stone_sword: { attackDamage: 5, attackSpeed: 1.6, armor: null, armorToughness: null },
  trident: { attackDamage: 9, attackSpeed: 1.1, armor: null, armorToughness: null },
  turtle_helmet: { attackDamage: null, attackSpeed: null, armor: 2, armorToughness: 0 },
  wooden_axe: { attackDamage: 7, attackSpeed: 0.8, armor: null, armorToughness: null },
  wooden_hoe: { attackDamage: 1, attackSpeed: 1, armor: null, armorToughness: null },
  wooden_pickaxe: { attackDamage: 2, attackSpeed: 1.2, armor: null, armorToughness: null },
  wooden_shovel: { attackDamage: 2.5, attackSpeed: 1, armor: null, armorToughness: null },
  wooden_sword: { attackDamage: 4, attackSpeed: 1.6, armor: null, armorToughness: null },
});

/** 查生物默认属性；名字读不到或不在表中返回 null（不编造）。 */
export function vanillaMobData(name: string): VanillaMobData | null {
  const key = normalizeItemName(name);
  return key === '' ? null : (VANILLA_MOB_DATA[key] ?? null);
}

/** 查物品战斗/护甲属性；名字读不到或不在表中返回 null（不编造）。 */
export function vanillaItemData(name: string): VanillaItemData | null {
  const key = normalizeItemName(name);
  return key === '' ? null : (VANILLA_ITEM_DATA[key] ?? null);
}

const ATTR_KEY_PREFIXES = ['minecraft:', 'generic.', 'generic:'] as const;
const OP_ADD = 0;
const OP_MULTIPLY_BASE = 1;
const OP_MULTIPLY_TOTAL = 2;

/**
 * 属性名归一化：剥 minecraft:/generic./generic: 前缀，去下划线，转小写，
 * 使旧驼峰拼写（followRange/maxHealth）与下划线拼写（follow_range/max_health）统一比较。
 */
function normalizeAttrName(name: string): string {
  let stripped = name;
  for (const prefix of ATTR_KEY_PREFIXES) {
    if (stripped.startsWith(prefix)) {
      stripped = stripped.slice(prefix.length);
      break;
    }
  }
  return stripped.replace(/_/g, '').toLowerCase();
}

/**
 * 读实体属性值（含修饰符）：键可能是 minecraft:X / generic.X / generic:X / 裸名，
 * 拼写驼峰（followRange）或下划线（follow_range）均可；两侧都归一化后比较。
 * 修饰符按原版顺序应用到基础值：(value + Σ加值) × (1 + Σ乘基值) × Π(1 + 乘总值)。
 * 读不到属性或键缺失返回 null，不返回默认 0/16。
 */
export function readEntityAttribute(entity: unknown, attribute: string): number | null {
  const attributes = (entity as { attributes?: unknown } | null | undefined)?.attributes;
  if (attributes == null || typeof attributes !== 'object') return null;
  const want = normalizeAttrName(attribute);
  let entry: unknown = null;
  for (const [key, value] of Object.entries(attributes as Record<string, unknown>)) {
    if (normalizeAttrName(key) === want) {
      entry = value;
      break;
    }
  }
  if (entry == null || typeof entry !== 'object') return null;
  const base = (entry as { value?: unknown }).value;
  if (typeof base !== 'number' || !Number.isFinite(base)) return null;
  const modifiers = (entry as { modifiers?: unknown }).modifiers;
  let add = 0;
  let multiplyBase = 0;
  let multiplyTotal = 1;
  if (Array.isArray(modifiers)) {
    for (const mod of modifiers) {
      if (mod == null || typeof mod !== 'object') continue;
      const amount = (mod as { amount?: unknown }).amount;
      const operation = (mod as { operation?: unknown }).operation;
      if (typeof amount !== 'number' || !Number.isFinite(amount)) continue;
      if (operation === OP_ADD) add += amount;
      else if (operation === OP_MULTIPLY_BASE) multiplyBase += amount;
      else if (operation === OP_MULTIPLY_TOTAL) multiplyTotal *= 1 + amount;
    }
  }
  return (base + add) * (1 + multiplyBase) * multiplyTotal;
}
