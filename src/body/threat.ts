/**
 * 原版索敌与威胁扫描：威胁 = 能按原版目标选择逻辑锁定玩家的生物。
 *
 * 判定来源全部是原版 1.21.4 语义与本机实体状态：
 *   - 跟随距离优先读实体属性包（follow_range），缺失回退 vanillaMobData 默认值，无数据为 null；
 *   - 有效索敌距离 = max(跟随距离 × 目标可见度, 2.0)（TargetingConditions），
 *     可见度 = 潜行 ×0.8、隐身 ×0.7×护甲可见比例（下限 0.1）、
 *     玩家戴对应生物头颅时该生物可见度 ×0.5（LivingEntity.getVisibilityPercent）；
 *   - 视线是眼到眼方块碰撞射线（ClipContext：COLLIDER + Fluid.NONE），同维度、超过 128 格不可见；
 *     引擎 target/targetId 字段不绕过视线，也不绕过有效范围（原版宽限由 ThreatTracker 处理）；
 *   - 方块适配统一处理空气、部分碰撞形状、含水方块与不可读状态；读不到返回未知（null），
 *     不猜安全或实体；空气无碰撞且不是水；
 *   - 分类以 vanillaMobData 行为分类为准（末影人/猪灵/僵尸猪灵等中立生物不进入通用敌对），
 *     未知物种按注册表 category 含 Hostile mobs 兜底并采用保守档案；非生物分类只有一个实现；
 *   - 水中状态按真实方块/液体/含水方块判定，读不到返回 null，不按物种名或干燥猜测。
 */
import { createRequire } from 'node:module';
import { dist3, finitePosition } from '../shared/live_state.ts';
import { mobCombatStats } from './combat_math.ts';
import { liquidKind } from './hazards.ts';
import { normalizeItemName } from './items.ts';
import { readEntityAttribute, vanillaMobData, type VanillaMobAttackMode } from './vanilla_data.ts';

const require = createRequire(import.meta.url);
const { Vec3 } = require('vec3') as { Vec3: new (x: number, y: number, z: number) => unknown };

export interface MobSighting {
  id: number;
  name: string;
  distance: number;
  position: { x: number; y: number; z: number };
  hp: number;
  damage: number;
  intervalSec: number;
  explosive: boolean;
  /** 主攻击是否远程（attacks[0] 视图；手写可省略）。 */
  ranged?: boolean;
  /** 主攻击是否原版特殊攻击（attacks[0] 视图；手写可省略）。 */
  special?: boolean;
  /** 实体属性/原版默认数据解析的护甲与护甲韧性；手写 sighting 可省略，mobPower 回退原版默认。 */
  armor?: number;
  armorToughness?: number;
  /** 装备护甲提供的附魔（保护等进入有效防御）；手写可省略。 */
  armorEnchantments?: Readonly<Record<string, number>>;
  /** 完整攻击方式档案（含主攻击与装备/属性修正）。 */
  attacks: readonly VanillaMobAttackMode[];
  kind: 'hostile' | 'food';
  inWater: boolean | null;
  aggro: boolean;
  threat: boolean;
  followRange: number | null;
}

export interface ThreatBlockLike {
  name?: unknown;
  shapes?: unknown;
  boundingBox?: unknown;
  liquid?: unknown;
  waterlogged?: unknown;
  isWaterlogged?: unknown;
  properties?: unknown;
  getProperties?: () => unknown;
  [key: string]: unknown;
}

export interface ThreatEntityLike {
  id: number;
  name?: string;
  username?: string;
  type?: unknown;
  kind?: unknown;
  position?: { x: number; y: number; z: number };
  height?: number;
  eyeHeight?: number;
  attributes?: unknown;
  effects?: unknown;
  equipment?: unknown;
  isInWater?: boolean;
  health?: number;
  target?: unknown;
  targetId?: unknown;
  dimension?: unknown;
  level?: unknown;
  team?: unknown;
  teamName?: unknown;
  dead?: boolean;
  isAlive?: boolean;
  [key: string]: unknown;
}

/** 一次威胁扫描的结果：候选、当前可锁定威胁与判定是否完整可读。 */
export interface ThreatScan {
  /** 半径内候选目标（含未成为威胁的同物种生物）。 */
  candidates: MobSighting[];
  /** 当前可锁定的威胁集合（不受候选半径限制，仍受原版 128 格射线上限）。 */
  threats: MobSighting[];
  /** false 表示有目标因方块不可读等无法判定威胁状态（未知，不当零威胁）。 */
  known: boolean;
}

export interface ThreatBotLike {
  entity?: Partial<ThreatEntityLike>;
  entities?: Record<string, ThreatEntityLike | null | undefined>;
  registry?: {
    entitiesByName?: Record<string, { category?: unknown } | undefined>;
    effects?: unknown;
  };
  game?: { dimension?: unknown; gameMode?: unknown };
  blockAt?: (pos: unknown, extra?: boolean) => ThreatBlockLike | string | null | undefined;
  inventory?: { slots?: unknown[] };
  getControlState?: (control: string) => boolean;
  health?: unknown;
  [key: string]: unknown;
}

/** 安全距离 = 跟随距离 × 这个略大于 1 的系数。 */
export const FLEE_SAFE_FACTOR = 1.25;

/** 原版 TargetGoal 默认视线丢失宽限 60 tick = 3000ms。 */
const DEFAULT_UNSEEN_MS = 3000;

/** 原版眼到眼视线射线长度上限（LivingEntity.hasLineOfSight）。 */
const LOS_MAX_DISTANCE = 128;

/** 原版 TargetingConditions 的有效索敌距离下限（格）。 */
const MIN_EFFECTIVE_RANGE = 2;

/** 玩家默认眼高（mineflayer 的 PLAYER_EYEHEIGHT）。 */
const PLAYER_EYE_HEIGHT = 1.62;

/** 原版 1.21.4 协议里隐身效果的已知网络 id（mineflayer entity.effects 的键；14 是失明）。 */
const VANILLA_INVISIBILITY_EFFECT_ID = 13;

/** 空气方块名（无碰撞、不是水）；兼容带 minecraft: 命名空间。 */
const AIR_BLOCK_NAMES: ReadonlySet<string> = new Set(['air', 'cave_air', 'void_air']);

/**
 * 原版 LivingEntity.getVisibilityPercent 的头颅减半表（1.21.4 jar 核对）：
 * 玩家戴对应头颅时，该生物看玩家的可见度 ×0.5。
 * SKELETON+skeleton_skull、ZOMBIE+zombie_head、PIGLIN/PIGLIN_BRUTE+piglin_head、CREEPER+creeper_head。
 */
const MOB_HEAD_FOR_ATTACKER: Readonly<Record<string, string>> = Object.freeze({
  skeleton: 'skeleton_skull',
  zombie: 'zombie_head',
  piglin: 'piglin_head',
  piglin_brute: 'piglin_head',
  creeper: 'creeper_head',
});

interface SpeciesInfo {
  kind: 'hostile' | 'food';
  /** 是否属于通用敌对索敌（中立/被动只有被明确锁定时才作为威胁）。 */
  genericHostile: boolean;
}

interface SegmentPoint {
  x: number;
  y: number;
  z: number;
  dimension?: unknown;
  level?: unknown;
}

function normalizeDimension(value: unknown): string | null {
  if (typeof value === 'string') {
    const name = normalizeItemName(value);
    return name === '' ? null : name.toLowerCase();
  }
  if (value != null && typeof value === 'object') {
    const obj = value as { dimension?: unknown; name?: unknown; location?: unknown; identifier?: unknown };
    for (const candidate of [obj.dimension, obj.name, obj.location, obj.identifier]) {
      if (typeof candidate === 'string') {
        const name = normalizeItemName(candidate);
        if (name !== '') return name.toLowerCase();
      }
    }
  }
  return null;
}

function botDimension(bot: ThreatBotLike): string | null {
  const fromGame = normalizeDimension(bot.game?.dimension);
  if (fromGame != null) return fromGame;
  return normalizeDimension((bot.entity as { dimension?: unknown } | undefined)?.dimension);
}

function pointDimension(point: unknown): string | null {
  if (point == null || typeof point !== 'object') return null;
  const p = point as { dimension?: unknown; level?: unknown };
  return normalizeDimension(p.dimension) ?? normalizeDimension(p.level);
}

function sameDimension(bot: ThreatBotLike, raw: ThreatEntityLike): boolean {
  const mobDim =
    normalizeDimension(raw.dimension) ??
    normalizeDimension(raw.level) ??
    normalizeDimension((raw as { game?: { dimension?: unknown } }).game?.dimension);
  const selfDim = botDimension(bot);
  if (mobDim != null && selfDim != null) return mobDim === selfDim;
  return true;
}

function pointDimensionCompatible(bot: ThreatBotLike, from: SegmentPoint, to: SegmentPoint): boolean {
  const selfDim = botDimension(bot);
  const fromDim = pointDimension(from);
  const toDim = pointDimension(to);
  if (fromDim != null && toDim != null && fromDim !== toDim) return false;
  if (selfDim != null && fromDim != null && selfDim !== fromDim) return false;
  if (selfDim != null && toDim != null && selfDim !== toDim) return false;
  return true;
}

function teamName(value: unknown): string | null {
  if (typeof value === 'string') return value === '' ? null : value;
  if (value != null && typeof value === 'object') {
    const name = (value as { name?: unknown }).name;
    if (typeof name === 'string' && name !== '') return name;
  }
  return null;
}

function sameTeam(bot: ThreatBotLike, raw: ThreatEntityLike): boolean {
  const mobTeam = teamName(raw.team ?? raw.teamName ?? (raw as { scoreboardTeam?: unknown }).scoreboardTeam);
  if (mobTeam == null) return false;
  const self = bot.entity as { team?: unknown; teamName?: unknown; scoreboardTeam?: unknown } | undefined;
  const selfTeam = teamName(self?.team ?? self?.teamName ?? self?.scoreboardTeam ?? (bot as { team?: unknown }).team);
  if (selfTeam == null) return false;
  return mobTeam === selfTeam;
}

/** 玩家、掉落物与非生物实体不参与怪物索敌/战力；威胁与快照共用这一个分类实现。 */
export function isNonMobEntity(raw: ThreatEntityLike): boolean {
  if (raw == null || typeof raw !== 'object') return true;
  if (typeof raw.username === 'string' && raw.username !== '') return true;
  const name = typeof raw.name === 'string' ? normalizeItemName(raw.name).toLowerCase() : '';
  if (name === 'player' || name === 'item' || name === 'experience_orb' || name === 'armor_stand') return true;
  const type = typeof raw.type === 'string' ? normalizeItemName(raw.type).toLowerCase() : '';
  if (
    type === 'player' ||
    type === 'item' ||
    type === 'object' ||
    type === 'projectile' ||
    type === 'orb' ||
    type === 'other' ||
    type === 'experience_orb' ||
    type === 'armor_stand'
  ) {
    return true;
  }
  const kind = typeof raw.kind === 'string' ? normalizeItemName(raw.kind).toLowerCase() : '';
  if (
    kind === 'player' ||
    kind === 'item' ||
    kind === 'object' ||
    kind === 'orb' ||
    kind === 'projectile' ||
    kind === 'other' ||
    kind === 'experience_orb' ||
    kind === 'armor_stand'
  ) {
    return true;
  }
  return false;
}

function registryCategory(bot: ThreatBotLike, raw: ThreatEntityLike): string | null {
  const name = typeof raw.name === 'string' ? raw.name : '';
  const fromRegistry = name === '' ? undefined : bot.registry?.entitiesByName?.[name]?.category;
  if (typeof fromRegistry === 'string') return fromRegistry;
  if (typeof raw.kind === 'string') return raw.kind;
  return null;
}

function rawTargetsPlayer(bot: ThreatBotLike, raw: ThreatEntityLike): boolean {
  const selfId = bot.entity?.id;
  if (selfId == null) return false;
  const target = raw.target;
  const targetId =
    target != null && typeof target === 'object'
      ? ((target as { id?: unknown }).id ?? raw.targetId)
      : (target ?? raw.targetId);
  if (targetId == null) return false;
  return Number(targetId) === Number(selfId);
}

function rawAlive(raw: ThreatEntityLike): boolean {
  if (raw.dead === true || raw.isAlive === false) return false;
  if (typeof raw.health === 'number' && Number.isFinite(raw.health) && raw.health <= 0) return false;
  return true;
}

function playerAlive(bot: ThreatBotLike): boolean {
  if (typeof bot.health === 'number' && Number.isFinite(bot.health) && bot.health <= 0) return false;
  const ent = bot.entity;
  if (ent?.dead === true || ent?.isAlive === false) return false;
  if (typeof ent?.health === 'number' && Number.isFinite(ent.health) && ent.health <= 0) return false;
  return true;
}

function playerAttackable(bot: ThreatBotLike): boolean {
  const gameMode = bot.game?.gameMode;
  if (typeof gameMode === 'string') {
    const mode = gameMode.toLowerCase();
    if (mode === 'creative' || mode === 'spectator') return false;
  }
  return true;
}

function speciesFor(bot: ThreatBotLike, raw: ThreatEntityLike, locked: boolean): SpeciesInfo | null {
  const name = typeof raw.name === 'string' ? raw.name : '';
  if (name === '') return null;
  const data = vanillaMobData(name);
  if (data != null) {
    if (data.category === 'hostile') return { kind: 'hostile', genericHostile: true };
    if (data.category === 'food') return { kind: 'food', genericHostile: false };
    // 中立/被动/其他：不进入通用敌对；被明确锁定玩家时按实际仇恨处理。
    if (locked) return { kind: 'hostile', genericHostile: false };
    return null;
  }
  const category = registryCategory(bot, raw);
  if (category != null && category.toLowerCase().includes('hostile')) {
    return { kind: 'hostile', genericHostile: true };
  }
  if (locked) return { kind: 'hostile', genericHostile: false };
  return null;
}

/** 生物眼高（实体读数优先，回退原版数据/身高，最后玩家默认眼高）；威胁视线与近身狩猎共用。 */
export function mobEyeHeight(raw: Pick<ThreatEntityLike, 'name' | 'eyeHeight' | 'height'>): number {
  if (typeof raw.eyeHeight === 'number' && Number.isFinite(raw.eyeHeight)) return raw.eyeHeight;
  const data = vanillaMobData(raw.name ?? '');
  if (data?.eyeHeight != null) return data.eyeHeight;
  if (typeof raw.height === 'number' && Number.isFinite(raw.height)) return raw.height * 0.85;
  return PLAYER_EYE_HEIGHT;
}

/** 玩家/机器人眼高（实体读数优先，回退身高比例/玩家默认）；威胁视线与近身狩猎共用。 */
export function playerEyeHeight(entity: Partial<ThreatEntityLike> | undefined): number {
  if (entity != null && typeof entity.eyeHeight === 'number' && Number.isFinite(entity.eyeHeight)) {
    return entity.eyeHeight;
  }
  if (entity != null && typeof entity.height === 'number' && Number.isFinite(entity.height)) {
    return entity.height * 0.85;
  }
  return PLAYER_EYE_HEIGHT;
}

function isSneaking(bot: ThreatBotLike): boolean {
  const ent = bot.entity as
    { isCrouching?: unknown; isSneaking?: unknown; sneaking?: unknown; shiftKeyDown?: unknown } | undefined;
  if (ent?.isCrouching === true || ent?.isSneaking === true || ent?.sneaking === true || ent?.shiftKeyDown === true) {
    return true;
  }
  if (typeof bot.getControlState === 'function') {
    try {
      return bot.getControlState.call(bot, 'sneak') === true;
    } catch {
      // 控制状态读不到按未潜行处理（下方仍有真实方块/视线判定）。
    }
  }
  return false;
}

function effectNameIsInvisibility(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  return normalizeItemName(value).toLowerCase().includes('invisib');
}

function effectEntryName(entry: unknown): string | null {
  if (typeof entry === 'string') return entry === '' ? null : entry;
  if (entry != null && typeof entry === 'object') {
    const e = entry as { name?: unknown; displayName?: unknown };
    if (typeof e.name === 'string' && e.name !== '') return e.name;
    if (typeof e.displayName === 'string' && e.displayName !== '') return e.displayName;
  }
  return null;
}

/**
 * 数字效果 id → 是否隐身：优先查 bot.registry 的效果表（键或条目自身 id），
 * 查不到名字时回退原版已知隐身网络 id；不靠猜测未知数字。
 */
function resolvedEffectIsInvisibility(bot: ThreatBotLike, id: number): boolean {
  if (!Number.isFinite(id)) return false;
  const registryEffects = bot.registry?.effects;
  if (registryEffects != null && typeof registryEffects === 'object') {
    const entries = Array.isArray(registryEffects)
      ? registryEffects
      : Object.values(registryEffects as Record<string, unknown>);
    const direct = Array.isArray(registryEffects)
      ? registryEffects[id]
      : (registryEffects as Record<string, unknown>)[String(id)];
    const directName = effectEntryName(direct);
    if (directName != null) return effectNameIsInvisibility(directName);
    for (const entry of entries) {
      if (entry == null || typeof entry !== 'object') continue;
      if (Number((entry as { id?: unknown }).id) !== id) continue;
      const name = effectEntryName(entry);
      if (name != null) return effectNameIsInvisibility(name);
    }
  }
  return id === VANILLA_INVISIBILITY_EFFECT_ID;
}

function effectIsInvisibility(bot: ThreatBotLike, effect: unknown): boolean {
  if (typeof effect === 'string') {
    if (effectNameIsInvisibility(effect)) return true;
    const numeric = Number(effect);
    return effect.trim() !== '' && Number.isFinite(numeric) && resolvedEffectIsInvisibility(bot, numeric);
  }
  if (effect != null && typeof effect === 'object') {
    const e = effect as { name?: unknown; displayName?: unknown; id?: unknown };
    if (effectNameIsInvisibility(e.name) || effectNameIsInvisibility(e.displayName)) return true;
    if (typeof e.id === 'number' && Number.isFinite(e.id)) return resolvedEffectIsInvisibility(bot, e.id);
    if (typeof e.id === 'string') {
      if (effectNameIsInvisibility(e.id)) return true;
      const numeric = Number(e.id);
      if (e.id.trim() !== '' && Number.isFinite(numeric)) return resolvedEffectIsInvisibility(bot, numeric);
    }
  }
  return false;
}

function hasInvisibilityEffect(bot: ThreatBotLike, effects: unknown): boolean {
  if (effects == null) return false;
  if (Array.isArray(effects)) return effects.some((effect) => effectIsInvisibility(bot, effect));
  if (typeof effects === 'object') {
    for (const [key, value] of Object.entries(effects as Record<string, unknown>)) {
      if (effectNameIsInvisibility(key)) return true;
      if (effectIsInvisibility(bot, value)) return true;
      const hasOwnId =
        value != null &&
        typeof value === 'object' &&
        (value as { id?: unknown }).id != null &&
        (value as { id?: unknown }).id !== '';
      const numericKey = Number(key);
      if (!hasOwnId && Number.isFinite(numericKey) && resolvedEffectIsInvisibility(bot, numericKey)) {
        return true;
      }
    }
  }
  return false;
}

function isInvisible(bot: ThreatBotLike): boolean {
  const ent = bot.entity as
    { isInvisible?: unknown; invisible?: unknown; metadata?: unknown; effects?: unknown } | undefined;
  if (ent?.isInvisible === true || ent?.invisible === true) return true;
  const metadata = ent?.metadata;
  if (Array.isArray(metadata) && metadata.length > 0) {
    const flags = Number(metadata[0]);
    if (Number.isFinite(flags) && (flags & 0x20) !== 0) return true;
  }
  return hasInvisibilityEffect(bot, ent?.effects);
}

function armorVisibilityScale(bot: ThreatBotLike): number {
  const slots = bot.inventory?.slots;
  if (Array.isArray(slots) && slots.length > 8) {
    const armor = [slots[5], slots[6], slots[7], slots[8]];
    return armor.filter((item) => item != null).length / armor.length;
  }
  const equipment = (bot.entity as { equipment?: unknown } | undefined)?.equipment;
  // mineflayer 1.21.4 的 bot.entity.equipment：0 主手、1 副手、2 靴、3 腿、4 胸、5 头（6 身）。
  // prismarine-entity 初始化为稀疏长度 5 的数组：只有靴/腿/胸时 index 2–4 有值、index 5 缺省。
  // 只要有任一槽位非空就算装备已观测，按实际槽位 2–5 计件；全空/无数组才退回未知兜底。
  if (Array.isArray(equipment) && equipment.some((entry) => entry != null)) {
    const armor = [equipment[2], equipment[3], equipment[4], equipment[5]];
    return armor.filter((item) => item != null).length / armor.length;
  }
  return 0;
}

function itemNameOf(value: unknown): string | null {
  if (value == null) return null;
  const name = normalizeItemName(value);
  if (name === '') return null;
  return name.toLowerCase();
}

/** 读取玩家头上戴的物品名：背包护甲槽优先，其次 mineflayer 1.21.4 六槽 entity.equipment 的 head 槽。 */
function headItemName(bot: ThreatBotLike): string | null {
  const slots = bot.inventory?.slots;
  if (Array.isArray(slots) && slots.length > 5) {
    const fromSlots = itemNameOf(slots[5]);
    if (fromSlots != null) return fromSlots;
  }
  const equipment = (bot.entity as { equipment?: unknown } | undefined)?.equipment;
  if (Array.isArray(equipment)) return itemNameOf(equipment[5]);
  return null;
}

/** 原版 LivingEntity.getVisibilityPercent：潜行 ×0.8，隐身 ×0.7×护甲可见比例（下限 0.1），头颅 ×0.5。 */
function playerVisibilityPercent(bot: ThreatBotLike, attackerName = ''): number {
  let percent = 1;
  if (isSneaking(bot)) percent *= 0.8;
  if (isInvisible(bot)) percent *= 0.7 * Math.max(0.1, armorVisibilityScale(bot));
  const head = headItemName(bot);
  if (head != null) {
    const attacker = normalizeItemName(attackerName).toLowerCase();
    if (MOB_HEAD_FOR_ATTACKER[attacker] === head) percent *= 0.5;
  }
  return percent;
}

/**
 * 统一的有效索敌距离：max(follow_range × 目标可见度, 2.0)（TargetingConditions）；
 * 跟随距离未知返回 null（未知，不以 0 截断，由 128 格射线上限约束）。
 */
export function effectiveFollowRange(bot: ThreatBotLike, entity: unknown): number | null {
  if (entity == null || typeof entity !== 'object') return null;
  const raw = entity as ThreatEntityLike;
  const name = typeof raw.name === 'string' ? normalizeItemName(raw.name) : '';
  const range = followRangeFor(name, raw);
  if (range == null) return null;
  return Math.max(range * playerVisibilityPercent(bot, name), MIN_EFFECTIVE_RANGE);
}

/**
 * 方块适配：水状态。空气明确不是水；水/含水方块为 true；读不到方块名或属性抛错
 * 返回 null（未知），不猜干燥。
 */
function blockWaterState(block: unknown): boolean | null {
  if (typeof block === 'string') {
    const name = normalizeItemName(block).toLowerCase();
    if (name === '') return null;
    if (AIR_BLOCK_NAMES.has(name)) return false;
    return liquidKind(name) === 'water';
  }
  if (block == null || typeof block !== 'object') return null;
  const b = block as ThreatBlockLike;
  const name = typeof b.name === 'string' ? normalizeItemName(b.name).toLowerCase() : '';
  if (name === '') return null;
  if (AIR_BLOCK_NAMES.has(name)) return false;
  const liquid = liquidKind(b);
  if (liquid === 'water') return true;
  if (liquid != null) return false; // 已知液体（岩浆）不是水
  if (b.liquid === true) return null; // 未知液体种类：不能猜是水还是岩浆
  let properties: unknown;
  let propertiesUnreadable = false;
  try {
    if (typeof b.getProperties === 'function') properties = b.getProperties();
    else if (b.properties != null) {
      if (typeof b.properties === 'object') properties = b.properties;
      else propertiesUnreadable = true;
    }
  } catch {
    propertiesUnreadable = true;
  }
  if (properties != null && typeof properties === 'object') {
    const props = properties as { waterlogged?: unknown };
    if (props.waterlogged === true || props.waterlogged === 'true') return true;
  }
  if (b.waterlogged === true || b.isWaterlogged === true) return true;
  if (b.waterlogged === 'true' || b.isWaterlogged === 'true') return true;
  if (propertiesUnreadable) return null;
  return false;
}

/**
 * 某个位置是否在水里：读脚格与头格真实方块；任一为水 → true；读不到/抛错 → null；
 * 都明确不是水 → false。不按物种名（溺尸/鱼）猜测。
 */
export function isInWaterAt(bot: ThreatBotLike, position: { x: number; y: number; z: number }): boolean | null {
  if (finitePosition(position) == null) return null;
  if (typeof bot?.blockAt !== 'function') return null;
  const x = Math.floor(position.x);
  const z = Math.floor(position.z);
  const footY = Math.floor(position.y);
  let unknown = false;
  for (const y of [footY, footY + 1]) {
    let block: unknown;
    try {
      block = bot.blockAt.call(bot, new Vec3(x, y, z));
    } catch {
      unknown = true;
      continue;
    }
    if (block == null) {
      unknown = true;
      continue;
    }
    const state = blockWaterState(block);
    if (state === true) return true;
    if (state === null) unknown = true;
  }
  return unknown ? null : false;
}

/** 实体入水状态：实体自带读数优先，缺失回退读真实方块；读不到返回 null。 */
export function inWaterState(
  bot: ThreatBotLike,
  entity: unknown,
  position: { x: number; y: number; z: number },
): boolean | null {
  const raw = entity as { isInWater?: unknown } | null | undefined;
  return typeof raw?.isInWater === 'boolean' ? raw.isInWater : isInWaterAt(bot, position);
}

/**
 * 方块适配：碰撞形状。空气/液体无碰撞；部分形状按方块真实 shapes；shapes 为空时
 * 才回退 boundingBox；形状无法读取（空对象/坏 shapes/未知 boundingBox/方块为 null）返回
 * null（未知），不猜成无碰撞。返回 null 表示这一格的碰撞状态未知。
 */
function blockCollisionBoxes(block: unknown): number[][] | null {
  if (typeof block === 'string') {
    const name = normalizeItemName(block).toLowerCase();
    if (name === '') return null;
    if (AIR_BLOCK_NAMES.has(name) || liquidKind(name) != null) return [];
    return [[0, 0, 0, 1, 1, 1]];
  }
  if (block == null || typeof block !== 'object') return null;
  const b = block as ThreatBlockLike;
  const name = typeof b.name === 'string' ? normalizeItemName(b.name).toLowerCase() : '';
  if (b.liquid === true || liquidKind(b) != null || AIR_BLOCK_NAMES.has(name)) return [];
  if (b.shapes !== undefined) {
    if (!Array.isArray(b.shapes)) return null;
    const boxes: number[][] = [];
    for (const shape of b.shapes) {
      if (
        !Array.isArray(shape) ||
        shape.length < 6 ||
        !shape.slice(0, 6).every((value) => typeof value === 'number' && Number.isFinite(value))
      ) {
        return null;
      }
      boxes.push(shape.slice(0, 6));
    }
    if (boxes.length > 0) return boxes;
  }
  if (b.boundingBox === 'block' || b.boundingBox === true) return [[0, 0, 0, 1, 1, 1]];
  if (b.boundingBox === 'empty' || b.boundingBox === false) return [];
  return null;
}

function segmentHitsBox(
  from: { x: number; y: number; z: number },
  to: { x: number; y: number; z: number },
  box: readonly [number, number, number, number, number, number],
): boolean {
  const origin = [from.x, from.y, from.z];
  const delta = [to.x - from.x, to.y - from.y, to.z - from.z];
  let tMin = 0;
  let tMax = 1;
  for (let axis = 0; axis < 3; axis += 1) {
    const o = origin[axis]!;
    const d = delta[axis]!;
    const min = box[axis]!;
    const max = box[axis + 3]!;
    if (Math.abs(d) < 1e-12) {
      if (o < min || o > max) return false;
      continue;
    }
    let t1 = (min - o) / d;
    let t2 = (max - o) / d;
    if (t1 > t2) {
      const swap = t1;
      t1 = t2;
      t2 = swap;
    }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return false;
  }
  return true;
}

/** 读某格方块（Vec3 适配）；没有 blockAt、坐标不可读或读取/抛错返回 null（未知）。 */
export function readBlockAt(bot: ThreatBotLike, x: number, y: number, z: number): unknown {
  if (typeof bot.blockAt !== 'function') return null;
  try {
    return bot.blockAt.call(bot, new Vec3(x, y, z), false) ?? null;
  } catch {
    return null;
  }
}

/** 方块是否有碰撞形状：true 非空、false 空（空气/液体/无碰撞方块）、null 读不到（未知）。 */
export function blockHasCollision(block: unknown): boolean | null {
  const boxes = blockCollisionBoxes(block);
  if (boxes == null) return null;
  return boxes.length > 0;
}

/**
 * 原版眼到眼方块碰撞射线（LivingEntity.hasLineOfSight + ClipContext）：
 * 只看碰撞形状（COLLIDER），忽略流体（Fluid.NONE），同维度，射线长度 >128 格不可见。
 * from / to 已经是眼睛坐标。方块读不到或碰撞形状未知时返回 null（未知），不猜可见/被挡。
 */
export function hasVanillaLineOfSight(
  bot: ThreatBotLike,
  from: { x: number; y: number; z: number },
  to: { x: number; y: number; z: number },
): boolean | null {
  if (finitePosition(from) == null || finitePosition(to) == null) return false;
  if (!pointDimensionCompatible(bot, from, to)) return false;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  const distance = Math.hypot(dx, dy, dz);
  if (distance > LOS_MAX_DISTANCE) return false;
  if (distance === 0) return true;
  // 没有方块读取接口 = 调用方未提供世界（只读实体判定的简化 bot），没有遮挡可判；
  // 有 blockAt 但读不到/抛错/形状未知才按未知（null）处理。
  if (typeof bot.blockAt !== 'function') return true;

  const absDx = Math.abs(dx);
  const absDy = Math.abs(dy);
  const absDz = Math.abs(dz);
  const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;
  const stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;
  let x = Math.floor(from.x);
  let y = Math.floor(from.y);
  let z = Math.floor(from.z);
  const endX = Math.floor(to.x);
  const endY = Math.floor(to.y);
  const endZ = Math.floor(to.z);
  let tMaxX = stepX === 0 ? Infinity : stepX > 0 ? (x + 1 - from.x) / absDx : (from.x - x) / absDx;
  let tMaxY = stepY === 0 ? Infinity : stepY > 0 ? (y + 1 - from.y) / absDy : (from.y - y) / absDy;
  let tMaxZ = stepZ === 0 ? Infinity : stepZ > 0 ? (z + 1 - from.z) / absDz : (from.z - z) / absDz;
  const tDeltaX = stepX === 0 ? Infinity : 1 / absDx;
  const tDeltaY = stepY === 0 ? Infinity : 1 / absDy;
  const tDeltaZ = stepZ === 0 ? Infinity : 1 / absDz;

  for (;;) {
    const block = readBlockAt(bot, x, y, z);
    const boxes = blockCollisionBoxes(block);
    if (boxes === null) return null;
    for (const shape of boxes) {
      const box: [number, number, number, number, number, number] = [
        x + shape[0]!,
        y + shape[1]!,
        z + shape[2]!,
        x + shape[3]!,
        y + shape[4]!,
        z + shape[5]!,
      ];
      if (segmentHitsBox(from, to, box)) return false;
    }
    if (x === endX && y === endY && z === endZ) return true;
    const next = Math.min(tMaxX, tMaxY, tMaxZ);
    if (next > 1) return true;
    if (tMaxX === next) {
      x += stepX;
      tMaxX += tDeltaX;
    }
    if (tMaxY === next) {
      y += stepY;
      tMaxY += tDeltaY;
    }
    if (tMaxZ === next) {
      z += stepZ;
      tMaxZ += tDeltaZ;
    }
  }
}

/** 跟随距离：优先实体属性包 follow_range，缺失回退原版 1.21.4 默认表，无数据 null。 */
export function followRangeFor(name: string, entity?: unknown): number | null {
  const live = readEntityAttribute(entity, 'follow_range');
  if (live != null) return live;
  if (entity != null && typeof entity === 'object') {
    const direct = (entity as { followRange?: unknown }).followRange;
    if (typeof direct === 'number' && Number.isFinite(direct)) return direct;
  }
  return vanillaMobData(name)?.followRange ?? null;
}

/** 安全距离 = 跟随距离 × 1.25；无属性/无默认数据返回 null（未知，不判安全）。 */
export function safeDistanceFor(name: string, entity?: unknown): number | null {
  const range = followRangeFor(name, entity);
  return range == null ? null : range * FLEE_SAFE_FACTOR;
}

/**
 * 是否已经安全：每只怪都超出它自己的安全距离（没有怪也算安全）。
 * 安全距离未知（安全距离解析为 null）时按未知处理：不判安全。
 */
export function isSafeFrom(hostiles: readonly MobSighting[]): boolean {
  return hostiles.every((mob) => {
    const safe = mob.followRange != null ? mob.followRange * FLEE_SAFE_FACTOR : safeDistanceFor(mob.name);
    return safe != null && mob.distance > safe;
  });
}

interface TargetLegality {
  entity: ThreatEntityLike;
  species: SpeciesInfo;
  locked: boolean;
  distance: number;
  selfPosition: { x: number; y: number; z: number };
  rawPosition: { x: number; y: number; z: number };
}

/**
 * 统一目标合法性（不含视线）：同维度、存活、可攻击、不同队伍、物种允许索敌、
 * 三维距离 ≤ 可见度调整后的有效跟随距离、≤128 格；ThreatTracker 保留与目标选择共用。
 */
function targetLegality(
  bot: ThreatBotLike,
  entity: ThreatEntityLike,
  species: SpeciesInfo,
  locked: boolean,
): TargetLegality | null {
  if (!playerAlive(bot) || !rawAlive(entity) || !playerAttackable(bot)) return null;
  if (!sameDimension(bot, entity)) return null;
  if (sameTeam(bot, entity)) return null;
  if (!species.genericHostile && !locked) return null;
  const self = bot.entity;
  if (self?.id != null && entity.id != null && Number(entity.id) === Number(self.id)) return null;
  const selfPos = finitePosition(self?.position);
  const rawPos = finitePosition(entity.position);
  if (selfPos == null || rawPos == null) return null;
  const distance = dist3(rawPos.x, rawPos.y, rawPos.z, selfPos.x, selfPos.y, selfPos.z);
  if (distance > LOS_MAX_DISTANCE) return null;
  const range = effectiveFollowRange(bot, entity);
  if (range != null && distance > range) return null;
  return {
    entity,
    species,
    locked,
    distance,
    selfPosition: { x: selfPos.x, y: selfPos.y, z: selfPos.z },
    rawPosition: { x: rawPos.x, y: rawPos.y, z: rawPos.z },
  };
}

/** 合法性 + 原版眼到眼视线：true 可锁定、false 不满足、null 视线被未知方块阻挡无法判定。 */
function targetThreatState(
  bot: ThreatBotLike,
  entity: ThreatEntityLike,
  species: SpeciesInfo,
  locked: boolean,
): boolean | null {
  const legal = targetLegality(bot, entity, species, locked);
  if (legal == null) return false;
  const from: SegmentPoint = {
    x: legal.rawPosition.x,
    y: legal.rawPosition.y + mobEyeHeight(entity),
    z: legal.rawPosition.z,
    ...(entity.dimension == null ? {} : { dimension: entity.dimension }),
  };
  const self = bot.entity;
  const selfDimension = botDimension(bot);
  const to: SegmentPoint = {
    x: legal.selfPosition.x,
    y: legal.selfPosition.y + playerEyeHeight(self),
    z: legal.selfPosition.z,
    ...(selfDimension == null ? {} : { dimension: selfDimension }),
  };
  return hasVanillaLineOfSight(bot, from, to);
}

/**
 * 原版目标选择条件（TargetingConditions + TargetGoal）：
 * 同维度、目标存活、攻击合法（游戏模式/可攻击类型/队伍）、三维距离 ≤ 有效跟随距离
 * （有效距离 = max(跟随距离 × 目标可见度, 2.0)）；眼到眼碰撞射线，射线长度上限 128 格。
 * 引擎 target/targetId 字段只作为“被激怒/已锁定”的物种激活信号，不绕过视线与可见度距离；
 * 视线丢失宽限由 ThreatTracker 按原版 60 tick 处理。返回 null 表示视线不可读（未知）。
 */
export function canMobTargetPlayer(bot: ThreatBotLike, raw: unknown): boolean | null {
  if (bot == null || raw == null || typeof raw !== 'object') return false;
  const entity = raw as ThreatEntityLike;
  if (isNonMobEntity(entity)) return false;
  const name = typeof entity.name === 'string' ? entity.name : '';
  if (name === '') return false;
  const self = bot.entity;
  if (finitePosition(self?.position) == null || finitePosition(entity.position) == null) return false;
  if (!playerAlive(bot) || !rawAlive(entity) || !playerAttackable(bot)) return false;
  if (!sameDimension(bot, entity)) return false;
  if (sameTeam(bot, entity)) return false;
  const locked = rawTargetsPlayer(bot, entity);
  const species = speciesFor(bot, entity, locked);
  if (species == null) return false;
  return targetThreatState(bot, entity, species, locked);
}

function buildSighting(
  bot: ThreatBotLike,
  raw: ThreatEntityLike,
  species: SpeciesInfo,
  aggro: boolean,
  threat: boolean,
): MobSighting {
  const selfPos = finitePosition(bot.entity?.position);
  if (selfPos == null) throw new Error('buildSighting 需要有效的自身坐标');
  const pos = raw.position!;
  const name = raw.name!;
  const stats = mobCombatStats(name, raw, bot.registry);
  const distance = dist3(pos.x, pos.y, pos.z, selfPos.x, selfPos.y, selfPos.z);
  const inWater = inWaterState(bot, raw, pos);
  return {
    id: raw.id,
    name,
    distance,
    position: { x: pos.x, y: pos.y, z: pos.z },
    hp: stats.hp,
    damage: stats.damage,
    intervalSec: stats.intervalSec,
    explosive: stats.explosive,
    ranged: stats.ranged,
    special: stats.special,
    armor: stats.armor,
    armorToughness: stats.armorToughness,
    armorEnchantments: stats.armorEnchantments,
    attacks: stats.attacks,
    kind: species.kind,
    inWater,
    aggro,
    threat,
    followRange: followRangeFor(name, raw),
  };
}

/**
 * 单次实体遍历同时得到半径内候选与全部威胁：半径只限制候选列表的几何距离，
 * 威胁判定仍走完整原版索敌（不拿半径当截断）。方块不可读导致任一目标无法判定时
 * known=false（未知），不把未知当零威胁。
 */
export function scanThreatContext(bot: ThreatBotLike, radius = Number.POSITIVE_INFINITY): ThreatScan {
  const selfPos = finitePosition(bot?.entity?.position);
  if (selfPos == null) return { candidates: [], threats: [], known: false };
  const selfId = bot.entity?.id;
  let known = true;
  const candidates: MobSighting[] = [];
  const threats: MobSighting[] = [];
  for (const raw of Object.values(bot.entities ?? {})) {
    if (raw == null || typeof raw !== 'object') continue;
    if (typeof raw.id !== 'number' || raw.id === selfId) continue;
    if (isNonMobEntity(raw)) continue;
    // 看起来是生物实体但名字/坐标读不到：不能静默丢弃并宣称扫描完整可知。
    if (typeof raw.name !== 'string' || raw.name === '') {
      known = false;
      continue;
    }
    const pos = finitePosition(raw.position);
    if (pos == null) {
      known = false;
      continue;
    }
    const distance = dist3(pos.x, pos.y, pos.z, selfPos.x, selfPos.y, selfPos.z);
    if (distance > LOS_MAX_DISTANCE && distance > radius) continue;
    const locked = rawTargetsPlayer(bot, raw);
    const species = speciesFor(bot, raw, locked);
    if (species == null) continue;
    const state = targetThreatState(bot, raw, species, locked);
    if (state === null) known = false;
    const inRadius = distance <= radius;
    if (!inRadius && state !== true) continue;
    const sighting = buildSighting(bot, raw, species, state === true, state === true);
    // 候选/威胁的水中状态读不到同样记为未知（不能当成干燥层）。
    if (sighting.inWater === null) known = false;
    if (inRadius) candidates.push(sighting);
    if (state === true) threats.push(sighting);
  }
  candidates.sort((a, b) => a.distance - b.distance);
  threats.sort((a, b) => a.distance - b.distance);
  return { candidates, threats, known };
}

/**
 * 扫描候选目标（敌对生物 + 食物物种），半径只限制候选列表的几何距离；
 * 每个目标的威胁判定仍走完整原版索敌（不拿半径当截断）。
 */
export function scanTargets(bot: ThreatBotLike, radius = 16): MobSighting[] {
  return scanThreatContext(bot, radius).candidates;
}

/** 扫描 bot.entities 全部威胁（无固定半径）；威胁集合成员 threat === true。 */
export function scanThreats(bot: ThreatBotLike): MobSighting[] {
  return scanThreatContext(bot, 0).threats;
}

export interface ThreatTrackerOptions {
  /** 视线丢失宽限（毫秒）；默认原版 60 tick = 3000ms。 */
  unseenMs?: number;
  now?: () => number;
}

interface TrackedThreat {
  lastSeen: number;
  name: string;
  kind: 'hostile' | 'food';
}

/**
 * 有状态的威胁跟踪：视线丢失在 unseenMs 内保留威胁，重新可见清零宽限；
 * 目标离开可见度调整后的有效跟随距离（含头颅减半）、128 格范围、维度/存活/队伍/物种
 * 合法性立即移除（不走宽限）。合法性复用统一目标判定与有效范围，快照/战斗/狩猎共享。
 */
export class ThreatTracker {
  private readonly bot: ThreatBotLike;
  private readonly unseenMs: number;
  private readonly now: () => number;
  private readonly tracked = new Map<number, TrackedThreat>();

  constructor(bot: ThreatBotLike, options: ThreatTrackerOptions = {}) {
    this.bot = bot;
    const unseen = options.unseenMs;
    this.unseenMs = typeof unseen === 'number' && Number.isFinite(unseen) && unseen >= 0 ? unseen : DEFAULT_UNSEEN_MS;
    this.now = options.now ?? Date.now;
  }

  scan(): MobSighting[] {
    return this.scanContext().threats;
  }

  /**
   * 一次共享扫描 + 追踪宽限：返回候选（半径内）、威胁（含宽限）与判定是否完整。
   * 扫描本身失败时返回 known=false，不伪造空威胁集合代表安全。
   */
  scanContext(radius = Number.POSITIVE_INFINITY): ThreatScan {
    const now = this.now();
    let fresh: ThreatScan;
    try {
      fresh = scanThreatContext(this.bot, radius);
    } catch {
      // 扫描失败 = 威胁状态未知（显式通过 known=false 上报，不静默当无威胁）。
      return { candidates: [], threats: [], known: false };
    }
    let known = fresh.known;
    const currentIds = new Set<number>();
    const out: MobSighting[] = [];
    for (const sighting of fresh.threats) {
      currentIds.add(sighting.id);
      this.tracked.set(sighting.id, {
        lastSeen: now,
        name: sighting.name,
        kind: sighting.kind,
      });
      out.push(sighting);
    }

    const rawById = new Map<number, ThreatEntityLike>();
    for (const raw of Object.values(this.bot.entities ?? {})) {
      if (raw != null && typeof raw === 'object' && typeof raw.id === 'number') {
        rawById.set(raw.id, raw);
      }
    }

    for (const [id, entry] of [...this.tracked.entries()]) {
      if (currentIds.has(id)) continue;
      const raw = rawById.get(id);
      let retained: MobSighting | null = null;
      if (raw != null && raw.name === entry.name && !isNonMobEntity(raw)) {
        const locked = rawTargetsPlayer(this.bot, raw);
        const species = speciesFor(this.bot, raw, locked);
        if (
          species != null &&
          species.kind === entry.kind &&
          targetLegality(this.bot, raw, species, locked) != null &&
          now - entry.lastSeen <= this.unseenMs
        ) {
          retained = buildSighting(this.bot, raw, species, true, true);
          if (retained.inWater === null) known = false;
        }
      }
      if (retained == null) {
        this.tracked.delete(id);
      } else {
        this.tracked.set(id, entry);
        out.push(retained);
      }
    }
    out.sort((a, b) => a.distance - b.distance);
    return { candidates: fresh.candidates, threats: out, known };
  }
}
