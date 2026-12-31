/**
 * 原语实现：一次只做一件事，做完报事实。
 *
 * 这里只碰 mineflayer 与 Navigator 接口；`any` 是刻意的——mineflayer/baritone 的
 * 类型是运行时挂载的，这层只用到很薄的一个切面。业务判断一律不写在这。
 *
 * 取消与续做都走 `ActionContext`：signal 一 abort 就停；能数得清的活
 * （目前是 collectBlock）在执行中上报检查点，被打断后从断点继续。
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { createRequire } from 'node:module';
import {
  bounded,
  isAbortedError,
  isBoundedTimeout,
  isHealthDrop,
  isNavigationUnavailable,
  isNoPathError,
  withAbort,
  type ActionContext,
  type GuardNote,
} from '../shared/body.ts';
import { finitePosition, formatItemIdentity, str, type ItemIdentity } from '../shared/live_state.ts';
import { effectiveAttackDamage, readWeaponProfile } from './combat_math.ts';
import { closeContainer, findCraftingTable } from './crafting.ts';
import { isFood } from './food.ts';
import { findFortress, stopFindFortress, type FortressCheckpoint } from './fortress.ts';
import { liquidKind } from './hazards.ts';
import { digLiquidRisk, liquidRiskLabels } from './liquid_risk.ts';
import { navTargets, navigatorFor, type Navigator } from './navigator.ts';
import { readVelocityY } from './mlg.ts';
import {
  countInventoryByName,
  findInventoryItemByName,
  inventoryItems,
  normalizeItemName,
  readItemComponent,
  readItemDetails,
  readItemIdentity,
  resolveItem,
  stripNamespace,
} from './items.ts';
import { nearestBlocks, scanLoadedBlocks } from './ores.ts';
import { buildNetherPortal, stopNetherPortal, type PortalCheckpoint } from './portal.ts';
import { stopTradeWithPiglin, tradeWithPiglin, type TradeCheckpoint } from './trade.ts';
import { pickupDrops, watchDiscardedItems, type PickupOptions } from './pickup.ts';
import type { ThreatTracker } from './threat.ts';
import {
  INV_SCOPE_KEY,
  ObservationStore,
  describeSlotItem,
  guardObserved,
  invSlotAllowedInWindow,
  parseSlotAddress,
  planMove,
  sameItemIdentity,
  sameItemKind,
  validateSwap,
  type BlockPos,
  type SlotAddress,
  type SlotObservation,
} from './slots.ts';
import {
  furnaceAddress,
  moveInWindow,
  openWindowContext,
  readRawSlot,
  readSlotIdentity,
  recordPlayerObservations,
  recordWindowObservations,
  sleepUntil,
  swapInWindow,
  type WindowContext,
} from './window_ops.ts';

const require = createRequire(import.meta.url);
const { Vec3 } = require('vec3') as { Vec3: new (x: number, y: number, z: number) => any };

export interface PrimitiveDeps {
  /** 观察记录存储：与快照共享同一份（守卫比对的就是它）；不给就内部新建。 */
  observations?: ObservationStore;
  /** 单个原语的超时（毫秒），默认 120 秒；测试会调小。 */
  timeoutMs?: number;
  /** 守卫观测出口：每次守卫拒绝/避开目标都过一次；观测失败不影响动作。 */
  onGuard?: (note: GuardNote) => void;
  /** 共享威胁跟踪器：与身体/快照共享同一扫描与宽限状态；拾取威胁门卫使用。 */
  threatTracker?: ThreatTracker;
}

/** 一个身体原语：参数已校验，失败就抛错或回一段事实。 */
export interface Primitive {
  (args: Record<string, unknown>, context: ActionContext): Promise<string>;
  /**
   * **有序停机的清理钩子**（可选）：把动作留在外部世界里的状态收回来。
   *
   * 调用方保证：清理期间身体锁还在这条动作身上、且给一个有超时的 signal。
   * 实现必须幂等、不抛；没有检查点/没有留下现场时返回空字符串。
   */
  stop?: (context: ActionContext, checkpoint: unknown) => Promise<string>;
  /**
   * **续做钩子**（可选）：被抢占后从检查点继续。没登记 = 不可续做。
   *
   * 和 stop 对称：编排层在身体锁还在动作身上时调用，`checkpoint` 是抢占时存下的值。
   */
  resume?: (args: Record<string, unknown>, context: ActionContext, checkpoint: unknown) => Promise<string>;
  /**
   * **挂起钩子**（可选）：被反射抢占时暂停当前尝试、保留执行体（Runner 之后会调用 resume）。
   * 只有同时登记 resume 和 suspend 的动作才会原地挂起，而不是取消后重放。
   */
  suspend?: (args: Record<string, unknown>, context: ActionContext) => void | Promise<void>;
}

const DEFAULT_TIMEOUT_MS = 120_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** `withAbort` 的 ActionContext 薄壳：body 侧到处在用 context，省得处处写 `.signal`。 */
function abortable<T>(work: Promise<T>, context: ActionContext, onAbort?: () => void): Promise<T> {
  return withAbort(work, context.signal, onAbort);
}

/** 整数/连续坐标参数：接受有限 number 或数值字符串，其余（含缺失/NaN/Infinity/布尔/对象）一律 null。 */
function finiteCoordinateArg(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** mineflayer 的英文合成异常翻成中文；原始文本保留在括号里便于排查。 */
function craftFailureText(error: string): string {
  if (/missing ingredient/i.test(error)) return `材料不够（${error}）`;
  if (/requires craftingTable/i.test(error)) return `需要工作台（${error}）`;
  return error;
}

type GotoFailure = 'unavailable' | 'unreachable' | 'failed';

/**
 * 寻路失败分类：Navigator 不可用（baritone 未就绪/配置应用失败）不等于目标不可达；
 * 新引擎的证明无路（NoPath）与调用方显式超时（bounded-timeout）记为目标走不过去；
 * 其余真实错误（液体守卫拒绝、引擎异常等）单独保留原因，不混成不可达。
 */
function classifyGotoFailure(nav: Navigator, error: unknown): GotoFailure {
  if (isNavigationUnavailable(error)) return 'unavailable';
  if (!nav.available) return 'unavailable';
  if (isBoundedTimeout(error)) return 'unreachable';
  if (isNoPathError(error)) return 'unreachable';
  return 'failed';
}

/** 寻路不可用回执：优先带上 Navigator 暴露的真实原因（若接口提供），否则按就绪状态如实说明。 */
function navigationUnavailableReceipt(nav: Navigator, bot: any, suffix: string): string {
  const candidate = nav as unknown as { failureReason?: unknown; getFailureReason?: unknown };
  let reason: unknown = null;
  try {
    if (typeof candidate.failureReason === 'function') reason = candidate.failureReason();
    else if (typeof candidate.getFailureReason === 'function') reason = candidate.getFailureReason();
    else reason = candidate.failureReason;
  } catch {
    reason = null;
  }
  if (typeof reason === 'string' && reason.trim() !== '') {
    return `寻路不可用：${reason.replace(/^寻路不可用：/, '')}，${suffix}`;
  }
  const plugin = bot?.baritone;
  const dimension = typeof bot?.game?.dimension === 'string' && bot.game.dimension !== '';
  if (plugin == null || plugin.pathWorker == null || !dimension) {
    return `寻路不可用：baritone 插件或世界尚未就绪，${suffix}`;
  }
  return `寻路不可用：baritone 配置未能应用，${suffix}`;
}

function pathUnavailableNote(message: string | null): string | null {
  if (message == null) return null;
  return message.startsWith('寻路不可用') ? message : `寻路不可用：${message}`;
}

/** 战斗调试：COMBAT_DEBUG=1 时把攻击路径、挥击与命中打到 stdout（smoke 日志可见）。 */
const combatDebug = (...args: unknown[]): void => {
  if (process.env.COMBAT_DEBUG === '1') console.log('[combat]', ...args);
};

/**
 * 从背包里挑持续输出（原始 DPS）最高的近战物品：按真实物品的属性修饰/附魔计算，
 * 不再按名字查表。不如空手（空手 1 伤害 × 4 次/秒 = 4.0 DPS）的工具不选。
 */
export function pickWeapon(items: readonly unknown[], registry?: unknown): string | null {
  let best: string | null = null;
  let bestDps = effectiveAttackDamage(null) * 4;
  for (const item of items) {
    const profile = readWeaponProfile(item, registry);
    if (profile == null) continue;
    const name = typeof item === 'string' ? item : str((item as { name?: unknown } | null | undefined)?.name);
    if (name == null || name === '') continue;
    const dps = effectiveAttackDamage(profile) * profile.attackSpeed;
    if (dps > bestDps) {
      best = name;
      bestDps = dps;
    }
  }
  return best;
}

/** 近战行为对照被替代插件的可观察值：跟随/攻击/视野距离与观察节拍（不是业务限额）。 */
const MELEE_FOLLOW_RANGE = 2;
const MELEE_ATTACK_RANGE = 3.5;
const MELEE_VIEW_DISTANCE = 128;
/**
 * 停步原地近战的距离：原版 1.21.4 服务端实体攻击距离约 3.0 格（含眼高/碰撞箱误差），
 * 跟随到 2.5 格（GoalNear 2 的正常落点附近）再停移动，3.0–3.5 之间不再提前停步导致打不到；
 * 挥击判定仍保留 3.5 格的可观察契约。
 */
const MELEE_STOP_DISTANCE = 2.5;
/** 攻击循环观察节拍（50ms，对齐 mineflayer physicsTick）；不是动作超时或次数上限。 */
const MELEE_POLL_MS = 50;

/** 原版玩家基础攻击速度：主手无武器/读不到攻速数据时的显式回退（与 vanilla 玩家属性一致）。 */
const PLAYER_BASE_ATTACK_SPEED = 4;

/** 目标是否处于苦力怕引爆状态（原版 metadata[16] === 1）。读不到/形状不对都按未引爆。 */
function creeperIgnited(entity: any): boolean {
  if (str(entity?.name)?.toLowerCase() !== 'creeper') return false;
  const metadata = entity?.metadata;
  if (metadata == null || typeof metadata !== 'object') return false;
  return (metadata as Record<number, unknown>)[16] === 1;
}

/** 副手是否拿着盾（mineflayer 的副手装备槽；支持特性和 API 都按真实接口读，读不到不猜有）。 */
function hasOffhandShield(bot: any): boolean {
  try {
    if (typeof bot?.supportFeature === 'function' && bot.supportFeature('doesntHaveOffHandSlot')) return false;
    let slot: unknown = null;
    if (typeof bot?.getEquipmentDestSlot === 'function') {
      slot = bot.getEquipmentDestSlot('off-hand');
    } else {
      const slots: unknown = bot?.inventory?.slots;
      if (Array.isArray(slots) && slots.length > 45) slot = 45; // 原版玩家背包副手槽位号
    }
    if (typeof slot !== 'number' || !Number.isInteger(slot)) return false;
    const held: unknown = bot?.inventory?.slots?.[slot];
    return (
      typeof (held as { name?: unknown } | null | undefined)?.name === 'string' &&
      String((held as { name: string }).name).includes('shield')
    );
  } catch {
    return false; // 读不到副手/盾状态时不把不确定当有盾
  }
}

/** 按当前主手武器的真实攻速算一次完整充能间隔（秒 = 1 / attackSpeed）；缺数据用原版基础 4.0。 */
function meleeCooldownMs(bot: any): number {
  const profile = readWeaponProfile(bot?.heldItem, bot?.registry);
  const speed = profile?.attackSpeed;
  const attackSpeed =
    typeof speed === 'number' && Number.isFinite(speed) && speed > 0 ? speed : PLAYER_BASE_ATTACK_SPEED;
  return Math.max(1, Math.ceil(1000 / attackSpeed));
}

/** 可被 abort 立即唤醒的等待（攻击循环的观察节拍；signal 取消后立刻返回）。 */
function sleepOrAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

/* ── 挖矿/采集的公共内部逻辑（旧项目真机事故换来的，不是装饰） ── */

/** 注册表物品 id → 规范化物品名；读不到返回 null。 */
function itemNameById(registry: any, id: number): string | null {
  try {
    const def = registry?.items?.[id] ?? registry?.items?.[String(id)] ?? registry?.itemsArray?.[id];
    const name = normalizeItemName(def?.name);
    return name === '' ? null : name;
  } catch {
    return null;
  }
}

/**
 * 这个方块被挖掉后掉什么（用于按掉落物计数，而不是按方块名计数）。
 * 优先读注册表的真实掉落表（blockLoot）：方块自带的空 drops 在 1.21.4 里是数据缺口，
 * 不能当作“确认无掉落”；只有真实掉落表明确为空才算确认 0。没有掉落表时才读方块自带
 * 的非空 drops；过滤 id 0 / air。解析不出物品名、引用的物品不在物品注册表里，或没有
 * 可用数据时返回 null（未知）——不靠静态表或同名兜底猜测。
 */
export function blockDropNames(bot: any, blockName: string): string[] | null {
  const registry = bot?.registry;
  const name = normalizeItemName(blockName);
  if (name === '') return null;
  let loot: any;
  try {
    loot = registry?.blockLoot?.[name];
  } catch {
    return null;
  }
  if (loot != null) {
    const drops: unknown = loot.drops;
    if (!Array.isArray(drops)) return null;
    const names = new Set<string>();
    for (const entry of drops as any[]) {
      const itemName = normalizeItemName(entry?.item);
      if (itemName === '') return null;
      if (itemName === 'air') continue;
      if (registry?.itemsByName?.[itemName] == null) return null;
      names.add(itemName);
    }
    return [...names];
  }
  let block: any;
  try {
    block = registry?.blocksByName?.[name];
  } catch {
    return null;
  }
  const drops: unknown = block?.drops;
  if (!Array.isArray(drops)) return null;
  const names = new Set<string>();
  for (const entry of drops as any[]) {
    const drop = entry?.drop ?? entry;
    const id = typeof drop === 'number' ? drop : drop?.id;
    if (typeof id !== 'number' || !Number.isInteger(id) || id < 0) return null;
    if (id === 0) continue;
    const itemName = itemNameById(registry, id);
    if (itemName == null) return null;
    if (itemName === 'air') continue;
    names.add(itemName);
  }
  return names.size === 0 ? null : [...names];
}

/** 解析正整数参数：省略（undefined）用 fallback；显式给出的 NaN/小数/负数/非数字一律拒绝，不静默变默认值。 */
function readPositiveIntArg(
  value: unknown,
  fallback: number,
  label: string,
): { ok: true; value: number } | { ok: false; message: string } {
  if (value === undefined) return { ok: true, value: fallback };
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    return { ok: false, message: `${label} 必须是正整数，收到 ${String(value)}。` };
  }
  return { ok: true, value };
}

/**
 * 堆叠上限的唯一读取入口：先读物品自带的 stackSize，再按注册表物品定义查
 * （itemsByName / items / itemsArray）。都读不到返回 null——不猜 64；
 * 调用方据此如实拒绝或报告未知。
 */
function itemStackSize(item: any, registry: any): number | null {
  const valid = (value: unknown): number | null =>
    typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
  const fromItem = valid(item?.stackSize);
  if (fromItem != null) return fromItem;
  const name = normalizeItemName(item?.name);
  if (name !== '') {
    const fromName = valid(registry?.itemsByName?.[name]?.stackSize);
    if (fromName != null) return fromName;
  }
  const rawType = item?.type;
  if (typeof rawType === 'number' && Number.isInteger(rawType) && rawType > 0) {
    try {
      const def = registry?.items?.[rawType] ?? registry?.items?.[String(rawType)] ?? registry?.itemsArray?.[rawType];
      const fromId = valid(def?.stackSize);
      if (fromId != null) return fromId;
    } catch {
      // 注册表条目读不到按未知处理，继续返回 null。
    }
  }
  return null;
}

/** 按槽位地址读当前槽位物品的堆叠上限；读不到返回 null。 */
function readStackSize(ctx: WindowContext, address: SlotAddress): number | null {
  const item = readRawSlot(ctx, address);
  return item == null ? null : itemStackSize(item, ctx.registry);
}

/** 背包里某物品的总数。 */
export function countInventory(bot: any, name: string): number {
  return countInventoryByName(bot, [name]);
}

/** 这个原料"能拿到多少"：背包里有算有；没有但能用背包里的东西现做也算一点。 */
function ingredientPotential(bot: any, name: string, need: number, table: any, depth: number): number {
  const have = countInventory(bot, name);
  if (have >= need) return need * 2;
  if (have > 0) return Math.min(have, need);
  if (depth <= 0) return 0;
  const def = bot.registry?.itemsByName?.[name];
  if (def == null) return 0;
  for (const recipe of discoverRecipes(bot, def.id, table)) {
    const deltas = Array.isArray(recipe?.delta) ? (recipe.delta as Array<{ id?: unknown; count?: unknown }>) : [];
    const sources = deltas.filter((delta) => Number(delta?.count) < 0);
    if (sources.length === 0) continue;
    const allFromInventory = sources.every((delta) => {
      const sourceName = bot.registry?.items?.[Number(delta?.id)]?.name;
      return typeof sourceName === 'string' && countInventory(bot, sourceName) > 0;
    });
    if (allFromInventory) return 1;
  }
  return 0;
}

/** 这个方块挖不动的原因；null = 可以挖。液体在数据里 diggable 是错的，单独判。 */
function digRefusal(block: any): string | null {
  const liquid = liquidKind(block);
  if (liquid != null) return `${liquid === 'lava' ? '岩浆' : '水'}是液体，挖不了`;
  const name = stripNamespace(block?.name);
  const UNBREAKABLE = new Set([
    'bedrock',
    'barrier',
    'end_portal',
    'end_portal_frame',
    'nether_portal',
    'command_block',
    'chain_command_block',
    'repeating_command_block',
    'jigsaw',
    'structure_block',
    'light',
    'moving_piston',
  ]);
  if (UNBREAKABLE.has(name)) return `${name} 不可破坏`;
  if (block?.diggable === false) return `${name} 挖不动（需要工具或根本不可破坏）`;
  if (block?.diggable !== true) return `${name} 读不到可挖掘性数据（diggable），无法确认能否挖`;
  const hardness = Number(block?.hardness);
  if (!Number.isFinite(hardness)) return `${name} 读不到硬度数据，无法确认能否挖`;
  if (hardness < 0) return `${name} 不可破坏`;
  return null;
}

/** 合成失败时给模型一句能行动的话：缺什么料、是不是需要工作台。 */
function diagnoseCraftFailure(bot: any, itemId: number, count: number, table: any): string {
  const all = discoverRecipes(bot, itemId, true); // 传 true 只做诊断：绕过"需要工作台"的过滤
  if (all.length === 0) return '没有这个物品的合成配方';
  const recipe = pickRecipe(bot, all, count, table) ?? all[0];
  const perCraft = recipeOutputCount(recipe);
  if (perCraft == null) throw new RecipeReadError('读取合成配方失败：配方缺少有效的产出数量（result.count）');
  const times = Math.max(1, Math.ceil(count / perCraft));
  const missing = missingCraftIngredients(bot, recipe, times);
  if (missing.length > 0) return `材料不够，缺 ${missing.join('、')}`;
  if (table == null) {
    if (findInventoryItemByName(bot, ['crafting_table']) != null) {
      return '材料够了，背包里也有工作台，但周围没有可放置的空位：先挖开空间或换到空地再试';
    }
    return '材料够了，但需要工作台：先 craft crafting_table（工具会自动放）或者 placeBlock 放一个';
  }
  return '材料够了但没合成成功。';
}
/** 这个配方需要多少原料已经"够"（按次数 times 算）；用来在多个同族配方里挑可行的那个。 */
function recipeReadiness(bot: any, recipe: any, times: number, table: any): number {
  let score = 0;
  for (const delta of Array.isArray(recipe?.delta) ? recipe.delta : []) {
    const count = Number(delta?.count);
    if (!(count < 0)) continue;
    const name = bot.registry?.items?.[Number(delta?.id)]?.name;
    if (typeof name !== 'string') continue;
    score += ingredientPotential(bot, name, -count * times, table, 1);
  }
  return score;
}

/** 同族配方有多个变体（不同木头/材料）：挑原料最够的那个，别闭眼拿第一个。 */
function pickRecipe(bot: any, recipes: readonly any[], times: number, table: any): any | null {
  if (recipes.length === 0) return null;
  let best = recipes[0];
  let bestScore = recipeReadiness(bot, best, times, table);
  for (const recipe of recipes.slice(1)) {
    const score = recipeReadiness(bot, recipe, times, table);
    if (score > bestScore) {
      best = recipe;
      bestScore = score;
    }
  }
  return best;
}
/** 读取合成配方失败（接口抛错、缺失或返回非列表）；与"确实没有配方"区分。 */
class RecipeReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RecipeReadError';
  }
}

function readRecipeList(label: string, read: () => unknown): any[] {
  let result: unknown;
  try {
    result = read();
  } catch (error: unknown) {
    throw new RecipeReadError(`读取合成配方失败（${label}）：${errorText(error)}`);
  }
  if (!Array.isArray(result)) {
    throw new RecipeReadError(
      `读取合成配方失败（${label}）：返回值不是配方列表（收到 ${result == null ? String(result) : typeof result}）`,
    );
  }
  return result;
}

/**
 * 拿全部配方（含材料不足的变体）用于规划与补料：
 * recipesAll 存在时只认它——它抛错就是读取失败，不退回只返回"材料已够"子集的
 * recipesFor（否则材料不足会被误判成没有配方）；没有 recipesAll 的旧 bot 才用 recipesFor；
 * 两者都没有或返回值不是数组同样抛读取失败，而不是当成"没有配方"。
 */
function discoverRecipes(bot: any, itemId: number, table: any): any[] {
  if (typeof bot.recipesAll === 'function') {
    return readRecipeList(`recipesAll(${itemId})`, () => bot.recipesAll(itemId, null, table));
  }
  if (typeof bot.recipesFor === 'function') {
    return readRecipeList(`recipesFor(${itemId})`, () => bot.recipesFor(itemId, null, 1, table));
  }
  throw new RecipeReadError(`读取合成配方失败：bot 的 recipesAll / recipesFor 都不可用（物品 id ${itemId}）`);
}

/** 当前材料已够的配方（craft 主流程用）；读取失败抛 RecipeReadError，不当成没有配方。 */
function availableRecipes(bot: any, itemId: number, table: any): any[] {
  if (typeof bot.recipesFor !== 'function') {
    throw new RecipeReadError(`读取合成配方失败：bot 的 recipesFor 不可用（物品 id ${itemId}）`);
  }
  return readRecipeList(`recipesFor(${itemId})`, () => bot.recipesFor(itemId, null, 1, table));
}
/** 配方单次产出数量；读不到或非正整数返回 null（不猜 1）。 */
function recipeOutputCount(recipe: any): number | null {
  const raw = recipe?.result?.count;
  const count = Number(raw);
  return typeof raw === 'number' && Number.isInteger(count) && count > 0 ? count : null;
}

const CRAFT_STEP_VERIFY_MS = 2_000;

/** 按配方与合成次数算缺哪些原料（唯一口径：合成前预检与失败诊断共用）。 */
function missingCraftIngredients(bot: any, recipe: any, times: number): string[] {
  const missing: string[] = [];
  for (const delta of Array.isArray(recipe?.delta) ? recipe.delta : []) {
    const deltaCount = Number(delta?.count);
    if (!(deltaCount < 0)) continue;
    const name = bot.registry?.items?.[Number(delta?.id)]?.name;
    if (typeof name !== 'string') continue;
    const need = -deltaCount * times;
    const have = countInventory(bot, name);
    if (have < need) missing.push(`${name}×${need - have}`);
  }
  return missing;
}

interface CraftStepsResult {
  done: number;
  aborted: boolean;
  failedAt: number | null;
  error: string | null;
}

/**
 * 逐次合成并核对每次产出。
 *
 * mineflayer 的批量合成在 2×2 背包窗口里连续点窗口，服务器窗口状态没同步时会
 * “吃掉材料但不出产物”；这里每次只合 1 次，等到本次产物入包再继续，缺一次就停下，
 * 让上层按真实产出报告，不再把剩余材料继续吞掉。
 */
async function craftVerifiedSteps(
  bot: any,
  recipe: any,
  times: number,
  table: any,
  context: ActionContext,
  productName: string,
  perCraft: number,
  timeoutMs: number,
): Promise<CraftStepsResult> {
  let done = 0;
  for (let step = 1; step <= times; step += 1) {
    if (context.signal.aborted) return { done, aborted: true, failedAt: step, error: null };
    const beforeStep = countInventory(bot, productName);
    try {
      await bounded(
        bot.craft(recipe, 1, table),
        context,
        undefined,
        timeoutMs,
        `合成 ${Math.round(timeoutMs / 1000)} 秒还没完成`,
      );
    } catch (error: unknown) {
      if (context.signal.aborted) return { done, aborted: true, failedAt: step, error: null };
      return { done, aborted: false, failedAt: step, error: errorText(error) };
    }
    const verifyDeadline = Date.now() + CRAFT_STEP_VERIFY_MS;
    let produced = false;
    for (;;) {
      if (countInventory(bot, productName) - beforeStep >= perCraft) {
        produced = true;
        break;
      }
      if (Date.now() >= verifyDeadline) break;
      if (context.signal.aborted) return { done, aborted: true, failedAt: step, error: null };
      await sleep(50);
    }
    if (!produced) return { done, aborted: false, failedAt: step, error: '没有产出' };
    done += 1;
  }
  return { done, aborted: false, failedAt: null, error: null };
}

/**
 * **材料缺可合成的中间件就先补**（木板/木棍这类）。
 *
 * 4B 小模型不会自己规划"先把原木做成木板"，会卡在「材料不够」里空转；
 * 这一步把"配方依赖"收进工具层，深度上限 3（木棍→木板→原木），失败不抛。
 */
async function ensureCraftMaterials(
  bot: any,
  itemId: number,
  times: number,
  table: any,
  context: ActionContext,
  depth: number,
  notes: string[],
): Promise<void> {
  if (depth > 3 || context.signal.aborted) return;
  const recipes = discoverRecipes(bot, itemId, table);
  if (recipes.length === 0) return;
  // 两遍：第二遍补"被下游合成消耗掉的上游材料"（例如做木棍用掉木板后，主配方又缺木板）。
  for (let pass = 0; pass < 2; pass += 1) {
    const recipe = pickRecipe(bot, recipes, times, table);
    if (recipe == null) return;
    const delta = Array.isArray(recipe.delta) ? (recipe.delta as Array<{ id?: unknown; count?: unknown }>) : [];
    for (const entry of delta) {
      const count = Number(entry?.count);
      if (!(count < 0)) continue;
      const need = -count * times;
      const id = Number(entry?.id);
      const name = bot.registry?.items?.[id]?.name;
      if (typeof name !== 'string') continue;
      const have = countInventory(bot, name);
      if (have >= need) continue;
      const subRecipes = discoverRecipes(bot, id, table);
      const probe = pickRecipe(bot, subRecipes, 1, table);
      if (probe == null) continue; // 原料（原木/圆石）：做不了，交给主流程报错
      const perCraft = recipeOutputCount(probe);
      if (perCraft == null) throw new RecipeReadError('读取合成配方失败：配方缺少有效的产出数量（result.count）');
      const needTimes = Math.ceil((need - have) / perCraft);
      const subRecipe = pickRecipe(bot, subRecipes, needTimes, table) ?? probe;
      const subCount = recipeOutputCount(subRecipe);
      if (subCount == null) throw new RecipeReadError('读取合成配方失败：配方缺少有效的产出数量（result.count）');
      await ensureCraftMaterials(bot, id, needTimes, table, context, depth + 1, notes);
      if (context.signal.aborted) return;
      const subMissing = missingCraftIngredients(bot, subRecipe, needTimes);
      if (subMissing.length > 0) continue;
      const before = countInventory(bot, name);
      const steps = await craftVerifiedSteps(
        bot,
        subRecipe,
        needTimes,
        table,
        context,
        name,
        subCount,
        DEFAULT_TIMEOUT_MS,
      );
      if (steps.aborted || steps.error != null) continue;
      const after = countInventory(bot, name);
      if (after > before) notes.push(`${name} ${before}→${after}`);
    }
  }
}
type HarvestVerdict = 'yes' | 'no' | 'unknown';

/**
 * 当前主手能否收获这个方块：
 * - 有 canHarvest 时以它的布尔结果为准；抛错不当作可收获，继续查 harvestTools；
 * - 没有 canHarvest（或它抛错）时只用块自带的 harvestTools 数据判定：
 *   需要工具而空手 = 不能；主手类型读不到 = 未知；类型不在表里 = 不能；
 * - 两样数据都读不到 = unknown，由调用方如实拒绝，不默认放行。
 */
function harvestVerdict(bot: any, block: any): HarvestVerdict {
  return harvestVerdictForItem(block, bot?.heldItem ?? null);
}

/** 某个物品（或空手 null）能否收获这个方块；判定规则与 harvestVerdict 同一口径。 */
function harvestVerdictForItem(block: any, item: any): HarvestVerdict {
  if (typeof block?.canHarvest === 'function') {
    try {
      const type = item == null ? 0 : item.type;
      return block.canHarvest(type) === true ? 'yes' : 'no';
    } catch {
      // canHarvest 抛错：不当作可收获，继续用 harvestTools 数据判定。
    }
  }
  const harvestTools = block?.harvestTools;
  if (harvestTools != null && typeof harvestTools === 'object') {
    if (item == null) return 'no';
    if (item.type == null) return 'unknown';
    const id = Number(item.type);
    if (!Number.isFinite(id)) return 'unknown';
    const allowed = harvestTools[id] ?? harvestTools[String(id)];
    return allowed ? 'yes' : 'no';
  }
  return 'unknown';
}

/**
 * 从物品读出供采掘速度计算用的附魔 `{ name, lvl }`：
 * 1.21.4 组件形态 `{ enchantments: [{ id, level }] }` 经注册表解析名称，旧 `{ name, lvl }`
 * 数组形态回退；物品没有附魔数据时返回空数组（读不到不猜）。名称解析不到跳过该条。
 */
function itemDigEnchantments(bot: any, item: any): Array<{ name: string; lvl: number }> {
  if (item == null) return [];
  const registry = bot?.registry;
  const out: Array<{ name: string; lvl: number }> = [];
  const push = (rawName: unknown, rawLevel: unknown): void => {
    const name = normalizeItemName(rawName);
    const level = Number(rawLevel);
    if (name === '' || !Number.isFinite(level) || level <= 0) return;
    out.push({ name, lvl: level });
  };
  const resolveId = (rawId: unknown): string | null => {
    const id = Number(rawId);
    if (!Number.isFinite(id)) return null;
    const byKey = registry?.enchantments?.[String(id)]?.name ?? registry?.enchantments?.[id]?.name;
    const byArray = registry?.enchantmentsArray?.[id]?.name;
    const name = normalizeItemName(byKey ?? byArray);
    return name === '' ? null : name;
  };
  const collect = (data: unknown): boolean => {
    if (Array.isArray(data)) {
      for (const entry of data) {
        push(entry?.name ?? resolveId(entry?.id), entry?.lvl ?? entry?.level);
      }
      return true;
    }
    if (data != null && typeof data === 'object' && Array.isArray((data as { enchantments?: unknown }).enchantments)) {
      for (const entry of (data as { enchantments: any[] }).enchantments) {
        push(resolveId(entry?.id) ?? entry?.name, entry?.level ?? entry?.lvl);
      }
      return true;
    }
    return false;
  };
  const component = readItemComponent(item, 'enchantments');
  if (collect(component)) return out;
  try {
    collect(item?.enchants);
  } catch {
    // 旧 getter 在未知注册表下会抛：按读不到处理，不猜附魔。
  }
  return out;
}

/** 主手附魔 + 头盔附魔（水下速掘 aqua_affinity 影响采掘速度，mineflayer 同口径）。 */
function digEnchantments(bot: any, item: any): Array<{ name: string; lvl: number }> {
  const out = itemDigEnchantments(bot, item);
  try {
    const slot = typeof bot?.getEquipmentDestSlot === 'function' ? bot.getEquipmentDestSlot('head') : undefined;
    if (typeof slot === 'number' && Number.isInteger(slot)) {
      const head = bot?.inventory?.slots?.[slot] ?? null;
      if (head != null && head !== item) out.push(...itemDigEnchantments(bot, head));
    }
  } catch {
    // 读不到头盔不影响主手附魔。
  }
  return out;
}

/**
 * 方块真实的工具材质表名。
 *
 * 1.21.4 的 minecraft-data 对需要工具等级的方块（铁矿、黑曜石等）把 material 记成
 * `incorrect_for_*`——它只表达“这些等级的工具不正确”，表里倍率恒为 1，并不告诉
 * 我们方块属于哪类工具（镐/斧/铲）。真实工具类别可以从方块自带的 harvestTools 与
 * 注册表的 `mineable/<类别>` 倍率表推导：能收获它的工具共同落在哪张 mineable 表，
 * 哪张就是它的类别。无 harvestTools 或无法唯一确定时不猜，保留原材质名。
 */
function blockToolMaterial(block: any, registry: any): string | null {
  const raw = typeof block?.material === 'string' && block.material !== '' ? block.material : null;
  if (raw == null) return null;
  if (!raw.startsWith('incorrect_for_')) return raw;
  const materials = registry?.materials;
  if (materials == null || typeof materials !== 'object') return raw;
  const harvestTools = block?.harvestTools;
  if (harvestTools == null || typeof harvestTools !== 'object') return raw;
  const ids = Object.keys(harvestTools).filter((id) => Boolean(harvestTools[id]));
  if (ids.length === 0) return raw;
  let best: string | null = null;
  let bestHits = 0;
  let tied = false;
  for (const [key, table] of Object.entries(materials as Record<string, unknown>)) {
    if (!key.startsWith('mineable/') || table == null || typeof table !== 'object') continue;
    const record = table as Record<string, unknown>;
    const hits = ids.filter((id) => {
      const value = Number(record[id] ?? record[String(id)]);
      return Number.isFinite(value) && value > 1;
    }).length;
    if (hits > bestHits) {
      best = key;
      bestHits = hits;
      tied = false;
    } else if (hits > 0 && hits === bestHits) {
      tied = true;
    }
  }
  return best != null && !tied ? best : raw;
}

/** 采掘时刻的真实环境状态：眼睛是否在水里、是否离地、药水效果（mineflayer 同口径）。 */
function digEnvironment(bot: any): {
  inWater: boolean;
  notOnGround: boolean;
  effects: Record<string, unknown>;
} {
  let inWater = false;
  try {
    let eyeBlock: any = null;
    if (typeof bot?._getBlockAtEyeLevel === 'function') {
      eyeBlock = bot._getBlockAtEyeLevel();
    } else {
      const pos = bot?.entity?.position;
      const eyeHeight = Number(bot?.entity?.eyeHeight);
      if (pos != null && Number.isFinite(eyeHeight) && typeof bot.blockAt === 'function') {
        eyeBlock = bot.blockAt(new Vec3(pos.x, pos.y + eyeHeight, pos.z));
      }
    }
    const eyeName = stripNamespace(eyeBlock?.name);
    inWater = eyeName === 'water' || eyeName === 'flowing_water';
  } catch {
    inWater = false;
  }
  const notOnGround = bot?.entity?.onGround === false;
  const rawEffects = bot?.entity?.effects;
  const effects = rawEffects != null && typeof rawEffects === 'object' ? (rawEffects as Record<string, unknown>) : {};
  return { inWater, notOnGround, effects };
}

/**
 * 工具对这块方块的采掘速度分（越高越快）：优先方块真实 digTime——把真实附魔（效率/
 * 水下速掘）、药水效果、水下与落地状态一起传入，并用推导出的真实工具类别修正
 * `incorrect_for_*` 材质；没有 digTime 时才查注册表材料倍率。读不到返回 null。
 */
function toolMiningSpeed(bot: any, block: any, item: any): number | null {
  const registry = bot?.registry;
  const material = blockToolMaterial(block, registry);
  if (typeof block?.digTime === 'function') {
    try {
      const view =
        material != null && material !== block.material ? Object.assign(Object.create(block), { material }) : block;
      const env = digEnvironment(bot);
      const enchants = digEnchantments(bot, item);
      const ms = Number(view.digTime(item?.type ?? null, false, env.inWater, env.notOnGround, enchants, env.effects));
      if (Number.isFinite(ms)) return -ms; // 耗时越短效率越高
      if (ms === Infinity) return null; // 无法破坏：不拿来比较
    } catch {
      // digTime 抛错：继续查注册表材料倍率。
    }
  }
  const table = material == null ? null : registry?.materials?.[material];
  if (table != null && typeof table === 'object') {
    const id = Number(item?.type);
    if (Number.isFinite(id)) {
      const multiplier = Number(
        (table as Record<string, unknown>)[id] ?? (table as Record<string, unknown>)[String(id)],
      );
      if (Number.isFinite(multiplier) && multiplier > 0) return multiplier;
    }
    return 1; // 倍率表存在但该物品没有加成：真实倍率为 1，不是未知
  }
  return null;
}

/** 候选是否就是当前手里的那件（同一引用/槽位；槽位都读不到时才按同名同类型视为同一件）。 */
function isHeldItem(bot: any, item: any): boolean {
  const held = bot?.heldItem;
  if (held == null || item == null) return false;
  if (held === item) return true;
  if (held.slot != null || item.slot != null) {
    return held.slot != null && item.slot != null && held.slot === item.slot;
  }
  return normalizeItemName(held.name) === normalizeItemName(item.name) && held.type === item.type;
}

interface HarvestToolResult {
  /** 尝试装备的物品名（失败时用于回执）。 */
  attempted?: string;
  /** 装备失败的真实原因；调用方必须如实报告，不得吞掉。 */
  equipError?: string;
}

/**
 * 先换上能收获它的工具（自写工具选择，不依赖第三方工具/采集插件）。
 *
 * 旧项目里 `mineBlock` 最致命的坑就是裸 `bot.dig`：手上拿着剑/泥土挖铁矿，
 * 服务器不给掉落，模型却以为挖到了。这里以“当前手持（或空手）能否收获 + 真实
 * 挖掘速度”为基线，从背包筛出 canHarvest 确认能收获的候选，只在以下情况切换：
 * - 当前已能收获：候选速度必须严格更快（速度读不到不换，同速也不按剩余耐久乱换）；
 * - 当前不能收获：候选必须能收获，速度已知者优先（读不到数据时不换）。
 * 速度来自方块真实 digTime（含附魔/药水/水下/落地状态与修正后的真实工具类别）；
 * 装备失败把原因带回给调用方，由 planDig 如实报告，不再吞掉。
 */
async function ensureHarvestTool(bot: any, block: any): Promise<HarvestToolResult> {
  if (bot?.game?.gameMode === 'creative') return {};
  let bestItem: any = null;
  let bestName = '';
  let bestSpeed: number | null = null;
  try {
    const held = bot?.heldItem ?? null;
    const currentVerdict = harvestVerdictForItem(block, held);
    const currentSpeed = toolMiningSpeed(bot, block, held);
    for (const item of inventoryItems(bot)) {
      if (item == null || isHeldItem(bot, item)) continue;
      if (harvestVerdictForItem(block, item) !== 'yes') continue;
      const speed = toolMiningSpeed(bot, block, item);
      if (currentVerdict === 'yes') {
        if (currentSpeed == null || speed == null || speed <= currentSpeed) continue;
      } else if (speed == null && bestSpeed != null) {
        continue;
      }
      if (bestItem == null || (speed != null && (bestSpeed == null || speed > bestSpeed))) {
        bestItem = item;
        bestName = normalizeItemName(item?.name);
        bestSpeed = speed;
      }
    }
  } catch {
    // 读取候选/速度数据失败：不乱换，交给 planDig 按当前真实数据判定。
    return {};
  }
  if (bestItem == null) return {};
  try {
    await bot.equip(bestItem, 'hand');
    return { attempted: bestName === '' ? undefined : bestName };
  } catch (error: unknown) {
    return {
      attempted: bestName === '' ? undefined : bestName,
      equipError: errorText(error),
    };
  }
}

type FootingStatus = 'footing' | 'safe' | 'unknown';

/**
 * 挖自己脚下真正承重的实体方块会连人一起掉下去（旧项目下界岩下面就是岩浆）。
 * 自身位置/目标坐标读不到，或脚下方块 boundingBox 读不到时返回 unknown——
 * 由调用方如实拒绝，不把未知当作"不是承重"（放行）或"是承重"。
 */
function footingStatus(
  position: { x: number; y: number; z: number } | null | undefined,
  target: { x: number; y: number; z: number } | null | undefined,
  block?: { boundingBox?: unknown },
): FootingStatus {
  if (position == null || target == null) return 'unknown';
  const fx = Math.floor(Number(position.x));
  const fy = Math.floor(Number(position.y));
  const fz = Math.floor(Number(position.z));
  const tx = Math.floor(Number(target.x));
  const ty = Math.floor(Number(target.y));
  const tz = Math.floor(Number(target.z));
  if (![fx, fy, fz, tx, ty, tz].every(Number.isFinite)) return 'unknown';
  if (tx !== fx || tz !== fz || ty !== fy - 1) return 'safe';
  const box = block?.boundingBox;
  if (box === 'empty') return 'safe';
  if (box === 'block') return 'footing';
  return 'unknown';
}

const PLACE_REPLACEABLE_NAMES = ['air', 'cave_air', 'void_air', 'water', 'lava', 'short_grass', 'tall_grass'] as const;

/** 方块是否可被放置替换（与 placeBlock 的判定同一口径）。 */
function isReplaceableBlock(block: any): boolean {
  return (
    block != null && (block.boundingBox === 'empty' || PLACE_REPLACEABLE_NAMES.includes(String(block.name) as never))
  );
}

/**
 * 放置失败时找附近当前可放置的位置（真实世界状态、在交互距离内、有实心面可依附、不在自己身体里）。
 * 返回可直接进回执的一句（最多列 4 个坐标），让模型换坐标重试，不用逐格碰运气。
 */
function nearbyPlaceableSpots(bot: any, center: { x: number; y: number; z: number }, limit = 4): string {
  const self = bot.entity?.position;
  if (self == null || ![Number(self.x), Number(self.y), Number(self.z)].every(Number.isFinite)) {
    return '附近可放置位置：读不到自身位置，无法确认可放置位置';
  }
  const selfFloor = { x: Math.floor(Number(self.x)), y: Math.floor(Number(self.y)), z: Math.floor(Number(self.z)) };
  const candidates: Array<{ x: number; y: number; z: number; dist: number }> = [];
  for (let dx = -2; dx <= 2; dx += 1) {
    for (let dy = -2; dy <= 2; dy += 1) {
      for (let dz = -2; dz <= 2; dz += 1) {
        if (dx === 0 && dy === 0 && dz === 0) continue;
        const x = center.x + dx;
        const y = center.y + dy;
        const z = center.z + dz;
        if (x === selfFloor.x && z === selfFloor.z && (y === selfFloor.y || y === selfFloor.y + 1)) {
          continue; // 不能放进自己身体占的格
        }
        const reach = Math.hypot(x + 0.5 - Number(self.x), y + 0.5 - Number(self.y), z + 0.5 - Number(self.z));
        if (reach > 4.5) continue;
        candidates.push({ x, y, z, dist: Math.hypot(dx, dy, dz) });
      }
    }
  }
  candidates.sort((a, b) => a.dist - b.dist || a.y - b.y || a.x - b.x || a.z - b.z);
  const spots: string[] = [];
  for (const candidate of candidates) {
    if (typeof bot.blockAt !== 'function') break;
    const block = bot.blockAt(new Vec3(candidate.x, candidate.y, candidate.z));
    if (!isReplaceableBlock(block)) continue;
    let hasSolidNeighbor = false;
    for (const [dx, dy, dz] of [
      [0, -1, 0],
      [0, 1, 0],
      [-1, 0, 0],
      [1, 0, 0],
      [0, 0, -1],
      [0, 0, 1],
    ] as const) {
      const ref = bot.blockAt(new Vec3(candidate.x + dx, candidate.y + dy, candidate.z + dz));
      if (ref != null && ref.name !== 'air' && ref.boundingBox === 'block' && liquidKind(ref) == null) {
        hasSolidNeighbor = true;
        break;
      }
    }
    if (!hasSolidNeighbor) continue;
    spots.push(`(${candidate.x},${candidate.y},${candidate.z})`);
    if (spots.length >= limit) break;
  }
  return spots.length > 0 ? `附近可放置位置：${spots.join('、')}` : '附近没有可放置的位置';
}

/** 挖之前裁决：force=false 时必须能拿到掉落；force=true 只求挖开。 */
function planDig(bot: any, block: any, force: boolean, tool?: HarvestToolResult): { ok: boolean; note: string } {
  if (force || bot?.game?.gameMode === 'creative') return { ok: true, note: '' };
  const verdict = harvestVerdict(bot, block);
  const heldName = bot?.heldItem?.name ?? '空手';
  if (tool?.equipError != null) {
    const attempted = tool.attempted ?? '收获工具';
    const heldText = heldName === '空手' ? '空手' : ` ${heldName}`;
    const why =
      verdict === 'yes'
        ? `当前${heldText}也能收获 ${block.name}，但未换上更快的工具`
        : verdict === 'unknown'
          ? `当前${heldText}的收获判定数据也不足`
          : `当前${heldText}不能收获 ${block.name}`;
    return {
      ok: false,
      note: `尝试装备 ${attempted} 失败：${tool.equipError}；${why}，未挖掘。用 force:true 只求挖开（无掉落），或排查装备失败原因后再试。`,
    };
  }
  if (verdict === 'yes') return { ok: true, note: '' };
  if (verdict === 'unknown') {
    return {
      ok: false,
      note: `无法确认当前工具能否收获 ${block.name}（方块缺少可用的收获判定数据或主手工具类型读不到）；未挖掘。用 force:true 只求挖开（无掉落），或确认方块与工具数据后再试。`,
    };
  }
  return {
    ok: false,
    note: `手上没有能收获 ${block.name} 的工具（当前是 ${heldName}；背包已自动搜索并尝试装备，没有可用的收获工具）；用 force:true 只求挖开（无掉落），或先合成能收获的工具。`,
  };
}

/** 两位置的距离；任一方坐标/距离读不到返回 null，不把未知当 0 或放行。 */
function positionDistance(a: any, b: any): number | null {
  if (a == null || b == null) return null;
  try {
    if (typeof a.distanceTo === 'function') {
      const distance = Number(a.distanceTo(b));
      return Number.isFinite(distance) ? distance : null;
    }
  } catch {
    return null;
  }
  const ax = Number(a.x);
  const ay = Number(a.y);
  const az = Number(a.z);
  const bx = Number(b.x);
  const by = Number(b.y);
  const bz = Number(b.z);
  if (![ax, ay, az, bx, by, bz].every(Number.isFinite)) return null;
  return Math.hypot(ax - bx, ay - by, az - bz);
}

/** 按名字/类型找实体目标（attack 与 useEntity 共用；不筛敌对）。 */
function resolveEntityTarget(
  bot: any,
  target: string,
  type: string | undefined,
): { entity: any | null; message: string } {
  const raw = target.trim();
  const numeric = Number(raw);
  if (Number.isFinite(numeric) && bot.entities[Math.floor(numeric)] != null) {
    const byId = bot.entities[Math.floor(numeric)];
    return { entity: byId, message: `锁定实体 #${Math.floor(numeric)} ${byId.name ?? ''}` };
  }
  const known = (Object.values(bot.entities ?? {}) as any[]).filter((entity) => {
    if (entity == null || entity === bot.entity || entity.isValid === false) return false;
    if (type === 'player' && entity.type !== 'player') return false;
    if (type === 'entity' && entity.type !== 'mob' && entity.type !== 'animal') return false;
    const name = String(entity.name ?? '').toLowerCase();
    const username = String(entity.username ?? '').toLowerCase();
    const wanted = raw.toLowerCase();
    return name === wanted || username === wanted || name.includes(wanted) || username.includes(wanted);
  });
  const self = bot.entity?.position;
  known.sort((a, b) => {
    const da = self == null ? Infinity : (positionDistance(a.position, self) ?? Infinity);
    const db = self == null ? Infinity : (positionDistance(b.position, self) ?? Infinity);
    return da - db;
  });
  const entity = known[0];
  return entity == null
    ? { entity: null, message: `附近没找到 ${raw}${type == null ? '' : `（${type}）`}` }
    : { entity, message: `锁定 ${entity.name ?? '实体'}${entity.username == null ? '' : `（${entity.username}）`}` };
}

/** 按物品类型决定装备到哪个部位（旧 equip 的 bodyPartForItem 简化版）。 */
function bodyPartForItem(name: string): 'hand' | 'head' | 'torso' | 'legs' | 'feet' | 'off-hand' {
  const key = normalizeItemName(name);
  if (key.endsWith('_helmet') || key === 'turtle_helmet' || key === 'carved_pumpkin') return 'head';
  if (key.endsWith('_chestplate') || key === 'elytra') return 'torso';
  if (key.endsWith('_leggings')) return 'legs';
  if (key.endsWith('_boots')) return 'feet';
  if (key === 'shield') return 'off-hand';
  return 'hand';
}

/**
 * smelt 检查点：续做与 Stop 清理都靠它找回熔炉与原来源槽；loaded=false 表示投料被打断。
 * expectedInput/expectedFuel 是投料时原料/燃料的完整身份：续做按种类核对炉槽与源槽——
 * 抢占可能把槽位里的物品换掉，不核对就会把错误的物品搬进炉槽烧掉（spec §6.7）。
 */
interface SmeltCheckpoint {
  op: 'smelt';
  furnace: { x: number; y: number; z: number };
  /** 动作发生时的维度：续做先比维度——不同维度的同一坐标不是同一座熔炉。 */
  dimension: string;
  /** 原料/燃料源槽与产物目标 to 的槽位地址（to 可为 null），全部是 inv:9–44。 */
  input: string;
  fuel: string;
  to: string | null;
  /** 投料时期望的原料/燃料身份（含数量与耐久/附魔/自定义名称）。 */
  expectedInput: ItemIdentity;
  expectedFuel: ItemIdentity;
  loaded: boolean;
}

/**
 * placeBlock 检查点：续做靠它找回主手槽并按完整身份核对剩余（未放成功时数量不变）。
 * hand 是装备时主手 stack 的完整身份——只比名字和数量挡不住同名不同实例的替换
 * （比如自定义名称不同的两叠 dirt，spec §6.5.5）。
 */
interface PlaceBlockCheckpoint {
  /** 来源槽地址（args.slot 规范化后）。 */
  slot: string;
  /** 装备后的主手槽地址（inv:36+quickBarSlot）。 */
  handSlot: string;
  /** 装备时主手 stack 的完整身份。 */
  hand: ItemIdentity;
}

/**
 * placeHere 检查点：续做按 cells 与 hand 从断点继续，不重放已完成步骤。
 * cells 是已垫高的格子（按顺序）：续做先逐格核对世界进度——垫好的格被破坏/换掉时
 * 停止，不在不一致的塔上继续垫；hand 是主手 slot 在该断点的完整身份（数量=期望剩余）。
 */
interface PlaceHereCheckpoint {
  /** 已垫高的格子坐标（按垫放顺序；长度即已垫格数）。 */
  cells: BlockPos[];
  /** 装备后的主手槽地址：stack 在这里，续做按它核对内容。 */
  handSlot: string;
  /** 该断点期望的主手完整身份（count = 装备数量 - 已垫格数）。 */
  hand: ItemIdentity;
}

/** smelt 的来源/目标槽必须是熔炉窗口里的 inv:9–44：护甲槽（5–8）与副手槽（45）不在窗口中。 */
function invAddressRejection(label: string, address: SlotAddress): string | null {
  if (address.scope !== 'inv') {
    return `${label} 必须是玩家背包槽位地址（inv:*），收到 ${address.raw}；熔炉与容器槽位不是 smelt 的来源/目标。`;
  }
  if (!invSlotAllowedInWindow(address.index as number, 'furnace')) {
    return `${address.raw} 不能在熔炉窗口中使用：容器/熔炉窗口只有 inv:9–44，护甲槽（5–8）与副手槽（45）不在窗口中；请先在玩家背包内操作。`;
  }
  return null;
}

/**
 * 解析 smelt 的三个槽位地址：input/fuel 必填、to 可选；全部必须是 inv:9–44，
 * 且 input 与 fuel 不能是同一槽。拒绝发生在开窗与投料之前——非法引用绝不映射出错误的窗口索引。
 */
function parseSmeltAddresses(raws: {
  input: unknown;
  fuel: unknown;
  to: unknown;
}): { ok: true; input: SlotAddress; fuel: SlotAddress; to: SlotAddress | null } | { ok: false; message: string } {
  if (raws.input == null) {
    return {
      ok: false,
      message: 'smelt 需要 input：原料源槽地址，比如 inv:12（整叠投入 furnace:input）。',
    };
  }
  if (raws.fuel == null) {
    return {
      ok: false,
      message: 'smelt 需要 fuel：燃料源槽地址，比如 inv:14（整叠投入 furnace:fuel）。',
    };
  }
  const parsedInput = parseSlotAddress(raws.input);
  if (!parsedInput.ok) return parsedInput;
  const parsedFuel = parseSlotAddress(raws.fuel);
  if (!parsedFuel.ok) return parsedFuel;
  const inputRejection = invAddressRejection('input', parsedInput.address);
  if (inputRejection != null) return { ok: false, message: inputRejection };
  const fuelRejection = invAddressRejection('fuel', parsedFuel.address);
  if (fuelRejection != null) return { ok: false, message: fuelRejection };
  if (parsedInput.address.raw === parsedFuel.address.raw) {
    return {
      ok: false,
      message: `input 与 fuel 不能是同一槽位（都是 ${parsedInput.address.raw}）；一叠物品只能投入一个熔炉槽。`,
    };
  }
  if (raws.to == null) return { ok: true, input: parsedInput.address, fuel: parsedFuel.address, to: null };
  const parsedTo = parseSlotAddress(raws.to);
  if (!parsedTo.ok) return parsedTo;
  const toRejection = invAddressRejection('to', parsedTo.address);
  if (toRejection != null) return { ok: false, message: toRejection };
  return { ok: true, input: parsedInput.address, fuel: parsedFuel.address, to: parsedTo.address };
}

/** 产物/燃料路由的回执行：移了多少、去了哪；装不下的剩余是多少、留在哪。 */
function routedMoveLine(
  prefix: string,
  verb: string,
  identity: ItemIdentity,
  moved: number,
  remaining: SlotObservation,
  destRaw: string,
  stayRaw: string,
): string {
  const head = `${prefix}：${formatItemIdentity({ ...identity, count: moved })} ${verb} ${destRaw}`;
  return remaining == null ? `${head}。` : `${head}；${formatItemIdentity(remaining)} 装不下，留在 ${stayRaw}。`;
}

/**
 * 走回检查点的熔炉坐标：已在 3 格内就不用动，否则寻路过去（只走回，绝不自动放置）。
 * 返回该坐标的方块（可能为 null）；它是不是熔炉由 openWindowContext 校验，这里不再查方块名。
 */
async function walkBackToFurnace(bot: any, at: BlockPos, context: ActionContext): Promise<any | string> {
  const position = finitePosition(bot.entity?.position);
  if (position == null) return '回不到熔炉：读不到自己的位置';
  const distance = Math.hypot(position.x - at.x, position.y - at.y, position.z - at.z);
  if (distance <= 3) return bot.blockAt(new Vec3(at.x, at.y, at.z));
  const nav = navigatorFor(bot);
  if (!nav.available) return '回不到熔炉：没有寻路';
  try {
    await nav.goto(navTargets.near(at.x, at.y, at.z, 2), context, {});
  } catch (error: unknown) {
    if (context.signal.aborted) return '回熔炉被中断了';
    return `回不到熔炉：${errorText(error)}`;
  }
  return bot.blockAt(new Vec3(at.x, at.y, at.z));
}

/**
 * **有序停机的清理**：按 output → input → fuel 顺序把熔炉三槽收回背包，
 * 优先退回检查点的来源槽（to/input/fuel）；来源槽收不下时在 inv:9–44 找第一个可接收槽；
 * 都放不下就留在炉内并如实报告。只处理 smelt 检查点——模型经 moveItem 故意存进去的东西不被 Stop 动。
 * 清理也是槽位操作：结束前按回读结果刷新观察记录（炉三槽 + inv:9–44），
 * 否则炉子作用域的观察永远停在清理前，下一次快照只刷新 inv，模型按 Stop 回执行动会被误拒。
 */
async function cleanFurnaceOnStop(
  bot: any,
  context: ActionContext,
  checkpoint: unknown,
  readbackTimeoutMs: number | undefined,
  observations: ObservationStore,
): Promise<string> {
  const saved = checkpoint as SmeltCheckpoint | null | undefined;
  // 只有 smelt 会往炉子里投料；其它检查点（或没有）不触发清理。
  if (saved?.op !== 'smelt' || saved.furnace == null) return '';
  const at = saved.furnace;
  const walked = await walkBackToFurnace(bot, at, context);
  if (typeof walked === 'string') return `熔炉没清：${walked}`;
  const opened = await openWindowContext(bot, 'furnace', [], `${at.x},${at.y},${at.z}`, context);
  if (!opened.ok) return `熔炉没清：${opened.message}`;
  const { ctx, close } = opened;
  const block = ctx.block;
  const where = `${block.name} @(${block.position.x},${block.position.y},${block.position.z})`;
  const taken: string[] = [];
  const left: string[] = [];
  const failures: string[] = [];
  try {
    for (const slotName of ['output', 'input', 'fuel'] as const) {
      const slot = furnaceAddress(slotName);
      const identity = readSlotIdentity(ctx, slot);
      if (identity == null) continue;
      const stackSize = readStackSize(ctx, slot);
      if (stackSize == null) {
        failures.push(`读不到 ${slot.raw} 中 ${identity.name} 的堆叠上限，未移动；`);
        const remaining = readSlotIdentity(ctx, slot);
        if (remaining != null) left.push(`${slot.raw}=${describeSlotItem(remaining)}`);
        continue;
      }
      // 去处：优先检查点里的来源槽（output→to、input→input、fuel→fuel）；
      // 来源槽收不下（被异类占用/已满/没有来源槽/解析不了）时，在 inv:9–44 找第一个可接收槽。
      const sourceRaw = slotName === 'output' ? saved.to : slotName === 'input' ? saved.input : saved.fuel;
      const source = sourceRaw == null ? null : parseSlotAddress(sourceRaw);
      type MovePlan = { moved: number; expectedFrom: SlotObservation; expectedTo: SlotObservation };
      let dest: SlotAddress | null = null;
      let plan: MovePlan | null = null;
      if (source != null && source.ok) {
        const candidate = planMove(
          identity,
          readSlotIdentity(ctx, source.address),
          null,
          stackSize,
          slot.raw,
          source.address.raw,
        );
        if (candidate.ok) {
          dest = source.address;
          plan = candidate;
        }
      }
      if (dest == null || plan == null) {
        const target = findLootTarget(ctx, slot, identity, stackSize);
        if (target != null) {
          dest = target.to;
          plan = target;
        }
      }
      // 每槽只移一次：移动失败说明状态未确认，不再对这个槽发起第二次移动，重读后如实报告。
      if (dest != null && plan != null) {
        const result = await moveInWindow(
          bot,
          ctx,
          slot,
          dest,
          plan.moved,
          plan.expectedFrom,
          plan.expectedTo,
          context,
          readbackTimeoutMs,
        );
        if (result.ok) {
          taken.push(`${formatItemIdentity({ ...identity, count: plan.moved })} → ${dest.raw}`);
        } else {
          failures.push(result.message);
        }
      }
      // 重读：炉里还剩的（收不下、移动失败或只放下一部分）如实列为「留下」
      const remaining = readSlotIdentity(ctx, slot);
      if (remaining != null) left.push(`${slot.raw}=${describeSlotItem(remaining)}`);
    }
    // 观察记录按回读结果刷新（炉三槽 + inv:9–44）：回执说的「留下/取回」就是模型下一步能看到的内容。
    recordWindowObservations(observations, ctx);
    if (taken.length === 0 && left.length === 0 && failures.length === 0) return `${where} 已经是空的。`;
    const lines = [`${where} 清理：`];
    lines.push(taken.length > 0 ? `取回：${taken.join('、')}` : '取回：没有');
    lines.push(left.length > 0 ? `留下：${left.join('、')}` : '留下：没有');
    if (failures.length > 0) lines.push(`失败：${failures.join('')}`);
    return lines.join('\n');
  } finally {
    close();
  }
}

/**
 * loot 的可接收槽查找：容器窗口里的玩家区只有 inv:9–44（护甲 5–8 与副手 45 不在窗口中），
 * 按槽号顺序找第一个能放下该物品的槽——空槽，或身份组件相同（忽略数量）且没满的同类槽。
 * 找到后搬运数量与期望结果交给 planMove 推导（与 moveItem 共用同一真源）：空槽收整叠、
 * 同类槽收到容量上限，装不下的留在容器槽。找不到返回 null（背包放不下）。
 */
function findLootTarget(
  ctx: WindowContext,
  from: SlotAddress,
  fromIdentity: SlotObservation,
  maxStack: number,
): { to: SlotAddress; moved: number; expectedFrom: SlotObservation; expectedTo: SlotObservation } | null {
  for (let slot = 9; slot <= 44; slot++) {
    const to: SlotAddress = { scope: 'inv', index: slot, raw: `inv:${slot}` };
    const toIdentity = readSlotIdentity(ctx, to);
    // 可接收 = 空槽，或同类（身份组件相同，忽略数量）且还有容量的槽。
    if (toIdentity != null && !(sameItemKind(fromIdentity, toIdentity) && toIdentity.count < maxStack)) continue;
    const plan = planMove(fromIdentity, toIdentity, null, maxStack, from.raw, to.raw);
    // 可接收槽必过 planMove（不同物品与满槽已在上面排除）；此分支只为类型收窄，不会执行。
    if (!plan.ok) continue;
    return { to, moved: plan.moved, expectedFrom: plan.expectedFrom, expectedTo: plan.expectedTo };
  }
  return null;
}

/** 造齐身体原语。Stop / UpdateGoal 不在这里（它们不属于身体）。 */
export function makePrimitives(bot: any, deps: PrimitiveDeps = {}): Record<string, Primitive> {
  // 观察记录存储：装配层传入与快照共享的那份；没传就自己建一份（守卫用，后续任务消费）。
  const observations = deps.observations ?? new ObservationStore();
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timeoutSeconds = Math.round(timeoutMs / 1000);
  /** 寻路收口：所有 goto/stop 都走 Navigator，不直接碰底层寻路库。 */
  const nav = navigatorFor(bot);
  const trackerOptions = deps.threatTracker == null ? {} : { threatTracker: deps.threatTracker };
  /**
   * 局部拾取统一带共享威胁跟踪器（没有注入时由 pickupDrops 自带默认扫描）。
   * options 必须由调用方显式给出完整策略参数（pickupDrops 核心不藏默认值）；
   * 各调用点按该动作既有语义写清自己的半径/预算/件数/到达半径/等待/寻路超时。
   */
  const pickup = (context: ActionContext, options: PickupOptions): Promise<number> =>
    pickupDrops(bot, context, { ...trackerOptions, ...options });
  /** 交易动作复用同一个共享追踪器（交易中拾取不再另建默认扫描）。 */
  const trade = (
    context: ActionContext,
    args: Record<string, unknown>,
    checkpoint?: TradeCheckpoint,
  ): Promise<string> => tradeWithPiglin(bot, context, args, checkpoint, trackerOptions);
  /** 守卫观测：每次守卫拒绝/避开目标留一条结构化记录；观测失败不影响动作本身。 */
  const noteGuard = (guard: string, detail: string): void => {
    if (deps.onGuard == null) return;
    try {
      deps.onGuard({ guard, detail });
    } catch {
      // 吞掉：观测钩子失败不影响动作。
    }
  };
  /** 收方块：priorInput = 已经收了多少（续做时从检查点来，第一次是 0）。 */
  async function collectBlockRun(
    args: Record<string, unknown>,
    context: ActionContext,
    priorInput: number,
  ): Promise<string> {
    const name = normalizeItemName(args.type);
    const countRaw = args.count === undefined ? 1 : args.count;
    if (typeof countRaw !== 'number' || !Number.isInteger(countRaw) || countRaw < 1 || countRaw > 64) {
      return `collectBlock 的 count 必须是 1–64 的整数，收到 ${String(countRaw)}。`;
    }
    const want = countRaw;
    const scope = String(args.scope ?? 'near');
    if (scope !== 'near' && scope !== 'loaded')
      return 'collectBlock 的 scope 只能是 near（默认，按半径扫）或 loaded（扫所有已加载区块）';
    const loadedScope = scope === 'loaded';
    const radiusRaw = args.radius === undefined ? 32 : args.radius;
    if (typeof radiusRaw !== 'number' || !Number.isInteger(radiusRaw) || radiusRaw < 8 || radiusRaw > 128) {
      return `collectBlock 的 radius 必须是 8–128 的整数，收到 ${String(radiusRaw)}。`;
    }
    const radius = radiusRaw;
    const prior = Math.max(0, Math.floor(Number(priorInput) || 0));
    const remaining = Math.max(0, want - prior);
    if (remaining === 0) return `收集 ${name}：已经够了（${prior}/${want}）`;
    let loadedScanComplete = true;
    const scanTargets = (count: number): any[] => {
      if (loadedScope) {
        const scan = scanLoadedBlocks(bot, name, count);
        if (!scan.known) loadedScanComplete = false;
        return scan.blocks;
      }
      return nearestBlocks(bot, name, count, radius);
    };
    const scanNote = (): string => (loadedScope && !loadedScanComplete ? '；已加载区块扫描不完整，结果可能不全' : '');
    const targets = scanTargets(remaining);
    if (targets.length === 0) {
      if (loadedScope && !loadedScanComplete) {
        return prior > 0
          ? `收集 ${name}：已加载区块扫描不完整，无法确认是否还有 ${name}；已收 ${prior} 个（累计 ${prior}/${want}）`
          : `收集 ${name}：已加载区块扫描不完整，无法确认是否有 ${name}`;
      }
      return prior > 0
        ? `收集 ${name}：已经收了 ${prior} 个，附近没有更多了`
        : loadedScope
          ? `已加载区块内没找到 ${name}`
          : `附近 ${radius} 格内没找到 ${name}（只扫描已加载区块）`;
    }

    // 收集自己走每一步：通常步行靠近 → 换收获工具 → dig → 捡；
    // 不把寻路+挖矿+捡起交给不透明的第三方采集流程，每一步都有取消与如实失败。

    // 挖不动的（液体/基岩等）直接跳过——这是方块自身的事实，与位置无关。
    // 液体风险不在扫描时判：那时人还没就位，远处判水流会漏放危险目标；
    // 全拒又把“先挪走”抛给模型。判定放在循环内挖前一刻（见下）。
    const targetPosKey = (pos: any): string | null => {
      const x = Number(pos?.x);
      const y = Number(pos?.y);
      const z = Number(pos?.z);
      if (![x, y, z].every(Number.isFinite)) return null;
      return `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
    };
    const seenTargets = new Set<string>();
    const classifyTargets = (raw: readonly any[]): { diggable: any[]; refused: number; total: number } => {
      const diggable: any[] = [];
      let refused = 0;
      let total = 0;
      for (const target of raw) {
        total += 1;
        const key = targetPosKey(target?.position);
        if (key != null) seenTargets.add(key);
        const block = target?.position == null ? null : bot.blockAt(target.position);
        if (block != null && digRefusal(block) == null) diggable.push(target);
        else refused += 1;
      }
      return { diggable, refused, total };
    };
    const initial = classifyTargets(targets);
    if (initial.refused > 0) {
      noteGuard(
        'dig-refusal',
        `collectBlock ${name}：${initial.refused}/${initial.total} 个目标挖不动（液体/不可破坏）`,
      );
    }
    const queue: any[] = [...initial.diggable];
    let totalFound = initial.total;
    let foundAnyDiggable = queue.length > 0;
    // 候选耗尽且仍 want 未满时继续往外补扫同类方块：按已看过的位置去重，
    // 每次只取比上次更远的未看过目标；扫描无新目标即停止，不会无限重扫同一批。
    const rescan = (needNew: number): number => {
      let raw: any[];
      if (loadedScope) {
        const scan = scanLoadedBlocks(bot, name, seenTargets.size + Math.max(1, needNew));
        if (!scan.known) loadedScanComplete = false;
        raw = scan.blocks;
      } else {
        raw = nearestBlocks(bot, name, seenTargets.size + Math.max(1, needNew), radius);
      }
      const fresh: any[] = [];
      for (const target of raw) {
        const key = targetPosKey(target?.position);
        if (key == null || seenTargets.has(key)) continue;
        seenTargets.add(key);
        fresh.push(target);
      }
      if (fresh.length === 0) return 0;
      const batch = classifyTargets(fresh);
      totalFound += batch.total;
      if (batch.refused > 0) {
        noteGuard('dig-refusal', `collectBlock ${name}：${batch.refused}/${batch.total} 个目标挖不动（液体/不可破坏）`);
      }
      if (batch.diggable.length > 0) foundAnyDiggable = true;
      queue.push(...batch.diggable);
      return fresh.length;
    };
    if (!foundAnyDiggable) {
      while (queue.length === 0 && !context.signal.aborted && rescan(Math.max(1, want - prior)) > 0) {
        // 近处目标都挖不动时继续补扫更远的目标，直到找到可挖目标或没有新目标。
      }
      if (queue.length === 0) {
        return `收集 ${name}：找到的 ${totalFound} 个目标都挖不动（液体/不可破坏）${scanNote()}`;
      }
    }
    let skipped = 0;
    let unreachable = 0;
    const gotoFailures: string[] = [];
    let pathUnavailable: string | null = null;
    const dropNames = blockDropNames(bot, name);
    if (dropNames == null) {
      return `收集 ${name}：读不到或无法确认 ${name} 的掉落物数据，无法按实际掉落计数；未开始收集${prior > 0 ? `（已有进度 ${prior}/${want}）` : ''}${scanNote()}。`;
    }
    const countDrops = (): number => dropNames.reduce((sum, drop) => sum + countInventory(bot, drop), 0);
    const before = countDrops();
    let got = prior;
    try {
      for (;;) {
        if (context.signal.aborted || got >= want) break;
        if (queue.length === 0) {
          if (pathUnavailable != null) break;
          const added = rescan(Math.max(1, want - got));
          if (added === 0) break;
          if (queue.length === 0) continue; // 新扫到的也都挖不动，继续往外补扫
        }
        const target = queue.shift();
        if (target == null) break;
        const block = bot.blockAt(target.position);
        if (block == null || block.name === 'air') continue;
        if (digRefusal(block) != null) continue;
        try {
          await nav.goto(navTargets.near(target.position.x, target.position.y, target.position.z, 1.5), context, {});
        } catch (error: unknown) {
          if (context.signal.aborted || isAbortedError(error)) {
            throw new Error('aborted');
          }
          if (isHealthDrop(error)) throw error;
          const failure = classifyGotoFailure(nav, error);
          if (failure === 'unavailable') {
            pathUnavailable = errorText(error);
            break;
          }
          if (failure === 'unreachable') unreachable += 1;
          else gotoFailures.push(errorText(error));
          continue; // 够不着/失败就换下一个目标
        }
        if (context.signal.aborted) throw new Error('aborted');
        // 挖前一刻、人已就位：按当前真实位置判液体。会流到身上就当场
        // 避开这个目标换下一个——工具自己消化，不把“先挪走”抛给模型。
        const risk = digLiquidRisk(bot, target.position);
        if (risk != null) {
          skipped += 1;
          const { what, target: where } = liquidRiskLabels(risk);
          noteGuard(
            'dig-liquid',
            `collectBlock ${name} 目标 (${target.position.x},${target.position.y},${target.position.z})：挖开之后${what}会流到${where}`,
          );
          continue;
        }
        const tool = await ensureHarvestTool(bot, block);
        const plan = planDig(bot, block, false, tool);
        if (!plan.ok) throw new Error(plan.note);
        try {
          await bounded(
            bot.dig(block),
            context,
            () => bot.stopDigging?.(),
            timeoutMs,
            `挖 ${name} 超过 ${timeoutSeconds} 秒`,
          );
        } catch {
          if (context.signal.aborted) throw new Error('aborted');
          continue;
        }
        // 每挖一块后局部拾取：调用方显式策略（原局部拾取既有行为，不依赖 pickupDrops 核心默认值）。
        await pickup(context, {
          radius: 6,
          budgetMs: 2_000,
          maxItems: 8,
          range: 0.8,
          waitMs: 800,
          gotoTimeoutMs: 8_000,
        });
        got = Math.max(got, prior + (countDrops() - before));
        context.checkpoint({ got });
      }
    } catch (error: unknown) {
      if (context.signal.aborted || isAbortedError(error)) {
        return `收集 ${name} 被打断（进度 ${got}/${want} 已上报）${scanNote()}`;
      }
      return `收集 ${name} 失败：${errorText(error)}（进度 ${got}/${want}）${scanNote()}`;
    }
    if (context.signal.aborted) {
      return `收集 ${name} 被打断（进度 ${got}/${want} 已上报）${scanNote()}`;
    }
    const finalGot = Math.max(got, prior + (countDrops() - before));
    if (finalGot !== got) context.checkpoint({ got: finalGot });
    // 收尾局部拾取：调用方显式策略（原局部拾取既有行为，不依赖 pickupDrops 核心默认值）。
    const picked = await pickup(context, {
      radius: 8,
      budgetMs: 5_000,
      maxItems: 8,
      range: 0.8,
      waitMs: 800,
      gotoTimeoutMs: 8_000,
    });
    if (context.signal.aborted) {
      return `收集 ${name} 被打断（进度 ${got}/${want} 已上报）${scanNote()}`;
    }
    const gained = Math.max(0, finalGot - prior);
    const unavailableText = pathUnavailableNote(pathUnavailable);
    const notes = [
      ...(unavailableText == null ? [] : [unavailableText]),
      ...(loadedScope && !loadedScanComplete ? ['已加载区块扫描不完整，结果可能不全'] : []),
      ...(skipped > 0 ? [`避开 ${skipped} 个挖开会引水/岩浆到身上的目标`] : []),
      ...(unreachable > 0 ? [`${unreachable} 个目标走不过去`] : []),
      ...(gotoFailures.length > 0 ? [`${gotoFailures.length} 个目标寻路失败：${gotoFailures.join('；')}`] : []),
    ];
    const noteText = notes.length > 0 ? `；${notes.join('；')}` : '';
    const pickedText = picked > 0 ? `，捡了 ${picked} 处掉落物` : '';
    if (gained === 0) {
      return `收集 ${name}：一个也没挖到（累计 ${finalGot}/${want}）${noteText}${pickedText}`;
    }
    const drops = dropNames.join('、');
    return `收集 ${name}：掉了 ${drops}，本次新增 ${gained} 个，累计 ${finalGot}/${want}${noteText}${pickedText}`;
  }
  /**
   * placeBlock/placeHere 共用的槽位校验（同一入口，不为单个工具写分支）：
   * 解析地址（仅 inv:5–45）→ 读原始物品与身份 → 模型来源快照守卫 → 非空 →
   * type 必须与槽位物品一致。全部拒绝都发生在第一次修改之前；容器/熔炉槽位
   * 引用明确拒绝，绝不映射到背包槽位号上。
   */
  function preparePlaceSlot(
    args: Record<string, unknown>,
    context: ActionContext,
    tool: string,
  ): { ok: true; address: SlotAddress; raw: any; identity: ItemIdentity } | { ok: false; message: string } {
    const parsed = parseSlotAddress(args.slot);
    if (!parsed.ok) return { ok: false, message: parsed.message };
    if (parsed.address.scope !== 'inv') {
      return {
        ok: false,
        message: `${tool} 只能从玩家背包槽位取物品（inv:5–inv:45），收到 ${parsed.address.raw}；容器与熔炉里的物品请先用 moveItem 搬进背包。`,
      };
    }
    const raw = bot.inventory.slots[parsed.address.index as number] ?? null;
    const identity = readItemIdentity(raw, bot.registry);
    // 快照守卫只约束模型来源的动作：反射/目标型直接读当前槽位。
    // 守卫先于空槽判定（与 inventory 同则）：观察后变空报「已变化」、未观察的空槽报「还没有观察过」。
    if (context.origin !== 'reflex') {
      const rejection = guardObserved(observations, INV_SCOPE_KEY, parsed.address.raw, identity);
      if (rejection != null) return { ok: false, message: rejection };
    }
    if (identity == null) return { ok: false, message: `槽位 ${parsed.address.raw} 是空的。` };
    const type = normalizeItemName(args.type);
    if (type !== identity.name) {
      return { ok: false, message: `槽位 ${parsed.address.raw} 是 ${identity.name}，不是 ${type}。` };
    }
    return { ok: true, address: parsed.address, raw, identity };
  }

  /** 按检查点的主手槽地址读原始物品与身份（resume 校验共用入口）：地址非法如实报错，不猜槽位号。 */
  function readCheckpointHandSlot(
    handSlotRaw: string,
  ): { ok: true; raw: any; identity: SlotObservation } | { ok: false; message: string } {
    const parsed = parseSlotAddress(handSlotRaw);
    if (!parsed.ok || parsed.address.scope !== 'inv') {
      return { ok: false, message: `检查点的主手槽地址 ${handSlotRaw} 不合法。` };
    }
    const raw = bot.inventory.slots[parsed.address.index as number] ?? null;
    return { ok: true, raw, identity: readItemIdentity(raw, bot.registry) };
  }

  /**
   * 跳起垫脚：从指定槽位取方块，跳起来在脚下放。resumeFrom 是 placeHere 检查点（null = 首次执行）：
   * 首次做共用槽位校验与 count 校验（执行前），装备后写初始检查点（已垫格子与主手完整身份），从 0 循环；
   * 续做以检查点期望状态为基准（spec 6.7，不再按观察记录拒绝）——先逐格核对已垫格子还在（塔的世界进度），
   * 格子数已达 count 返回完成确认，否则按完整身份核对主手槽与期望剩余（同名不同实例也区分），
   * 一致从断点继续且不重放已完成步骤，不一致停止并报告当前状态。
   */
  async function placeHereRun(
    args: Record<string, unknown>,
    context: ActionContext,
    resumeFrom: PlaceHereCheckpoint | null,
  ): Promise<string> {
    const type = normalizeItemName(args.type);
    const countResult = readPositiveIntArg(args.count, 1, 'count');
    if (!countResult.ok) return countResult.message;
    const count = countResult.value;
    let raw: any;
    let cells: BlockPos[];
    let handIdentity: ItemIdentity;
    if (resumeFrom != null) {
      // 续做：先逐格核对塔——已垫的格子被破坏/换掉时世界与检查点进度不符，
      // 停止并如实报告，不在不一致的塔上继续垫（spec §6.5.5）。
      cells = resumeFrom.cells.map((cell) => ({ x: cell.x, y: cell.y, z: cell.z }));
      for (const [i, cell] of cells.entries()) {
        const block = bot.blockAt(new Vec3(cell.x, cell.y, cell.z));
        const name = block == null ? '' : normalizeItemName(block.name);
        if (name !== type) {
          return [
            `续做停止：第 ${i + 1} 格已垫方块 (${cell.x},${cell.y},${cell.z}) 现在是 ${block == null ? '看不到' : block.name}，不是检查点记录的 ${type}。`,
            `塔与检查点进度不符（检查点记录已垫 ${cells.length} 格）；已停止续做，请重新观察后再决定。`,
          ].join('\n');
        }
      }
      if (cells.length >= count) return `续做确认：已垫高 ${cells.length} 格，不用再垫`;
      // 主手槽按完整身份核对（数量 = 期望剩余；耐久/附魔/自定义名称也参与比对）。
      handIdentity = resumeFrom.hand;
      const hand = readCheckpointHandSlot(resumeFrom.handSlot);
      if (!hand.ok) return `续做停止：${hand.message}`;
      if (!sameItemIdentity(hand.identity, handIdentity)) {
        return [
          `续做停止：主手槽 ${resumeFrom.handSlot} 与检查点期望不符。`,
          `检查点期望 ${formatItemIdentity(handIdentity)}；当前主手 ${describeSlotItem(hand.identity)}。`,
          `已垫高 ${cells.length} 格；请重新观察快照再决定。`,
        ].join('\n');
      }
      raw = hand.raw;
    } else {
      const prepared = preparePlaceSlot(args, context, 'placeHere');
      if (!prepared.ok) return prepared.message;
      // count 校验：正整数、1–8 且不超源槽数量——全部在第一次修改之前。
      if (count > 8) return `垫高一次最多 8 格，收到 ${count}。`;
      if (count > prepared.identity.count) {
        return `槽位 ${prepared.address.raw} 只有 ${prepared.identity.count} 个，最多垫 ${prepared.identity.count} 格。`;
      }
      raw = prepared.raw;
      cells = [];
      handIdentity = { ...prepared.identity };
    }
    const air = (block: any): boolean =>
      block != null && (block.boundingBox === 'empty' || ['air', 'cave_air', 'void_air'].includes(String(block.name)));
    const waitFor = async (check: () => boolean, timeoutMs: number): Promise<boolean> => {
      const started = Date.now();
      while (Date.now() - started < timeoutMs) {
        if (context.signal.aborted) return false;
        if (check()) return true;
        await sleep(20);
      }
      return false;
    };
    /**
     * 垫脚一步的环境检查（纯读取，零修改）：已落地、头顶两格畅通、脚下有实心参照方块。
     * 失败回执按已垫格数区分「已垫 N 格」与首格失败，与旧版文案一致。
     */
    const checkJumpSpot = async (): Promise<
      { ok: true; cell: { x: number; y: number; z: number }; reference: any } | { ok: false; message: string }
    > => {
      if (!(await waitFor(() => bot.entity?.onGround === true, 2_000))) {
        return {
          ok: false,
          message: cells.length > 0 ? `垫高了 ${cells.length} 格；人在空中/没落地` : '人没站在地上，垫不了',
        };
      }
      const position = bot.entity.position;
      const cell = { x: Math.floor(position.x), y: Math.floor(position.y), z: Math.floor(position.z) };
      if (
        !air(bot.blockAt(new Vec3(cell.x, cell.y + 1, cell.z))) ||
        !air(bot.blockAt(new Vec3(cell.x, cell.y + 2, cell.z)))
      ) {
        return {
          ok: false,
          message: cells.length > 0 ? `垫高了 ${cells.length} 格；头顶被挡，跳不起来` : '头顶被挡，跳不起来',
        };
      }
      const reference = bot.blockAt(new Vec3(cell.x, cell.y - 1, cell.z));
      if (reference == null || reference.boundingBox !== 'block') {
        return {
          ok: false,
          message: cells.length > 0 ? `垫高了 ${cells.length} 格；脚下不是实心方块` : '脚下不是实心方块，垫不了',
        };
      }
      return { ok: true, cell, reference };
    };
    // 首次执行：环境检查在装备之前——equip 会把 stack 移进主手槽（可能与原快捷栏物品对调），
    // 是第一次修改；环境失败必须先于它判定，绝不留下「垫脚失败但 stack 已搬家」的半完成状态。
    // 续做：stack 本就在手槽（原 run 的装备是检查点基准），循环内逐步检查为准。
    if (resumeFrom == null) {
      const spot = await checkJumpSpot();
      if (!spot.ok) return spot.message;
    }
    // 装备到主手：先关掉可能开着的容器窗口，否则装备会点到容器槽位。
    closeContainer(bot);
    try {
      await bot.equip(raw, 'hand');
    } catch (error: unknown) {
      if (context.signal.aborted) return '垫脚被中断';
      return `装备 ${type} 失败：${errorText(error)}`;
    }
    // 装备之后的失败返回都先按回读刷新观察：装备与已垫格已经改了槽位/世界，
    // 不刷新会让模型下一次槽位操作被过期观察误拒（首格环境失败在装备之前，零修改不刷新）。
    const failAfterEquip = (message: string): string => {
      recordPlayerObservations(bot, observations);
      return message;
    };
    // 主手槽地址：装备可能切换快捷栏选中格，装备之后再读 quickBarSlot。
    const handIndex = 36 + Number(bot.quickBarSlot);
    const handSlotRaw = `inv:${handIndex}`;
    if (resumeFrom == null) {
      // 预写日志：续做按已垫格子与主手完整身份从断点继续。
      context.checkpoint({ cells: [], handSlot: handSlotRaw, hand: { ...handIdentity } });
    }
    for (let step = cells.length; step < count; step += 1) {
      // 每步以检查时刻为准重查环境（装备与上一步之间世界可能已变化）。
      const spot = await checkJumpSpot();
      if (!spot.ok) return failAfterEquip(spot.message);
      const { cell, reference } = spot;
      const startY = bot.entity.position.y;
      bot.setControlState?.('jump', true);
      const jumped = await waitFor(() => {
        const velocityY = readVelocityY(bot.entity);
        return bot.entity.position.y >= startY + 1.0 && velocityY != null && velocityY <= 0.15;
      }, 1_500);
      if (!jumped) {
        bot.setControlState?.('jump', false);
        return failAfterEquip(cells.length > 0 ? `垫高了 ${cells.length} 格；这次没跳起来` : '没跳起来（可能被挡住）');
      }
      try {
        await bounded(
          bot.placeBlock(reference, new Vec3(0, 1, 0)),
          context,
          () => bot.stopDigging?.(),
          5_000,
          `放 ${type} 超过 5 秒`,
        );
      } catch (error: unknown) {
        bot.setControlState?.('jump', false);
        if (context.signal.aborted) return failAfterEquip(`垫脚被中断（已垫 ${cells.length} 格）`);
        return failAfterEquip(`垫脚时没放成 ${type}：${errorText(error)}（已垫 ${cells.length} 格）`);
      }
      bot.setControlState?.('jump', false);
      await waitFor(() => bot.entity.onGround === true, 2_000);
      const after = bot.blockAt(new Vec3(cell.x, cell.y, cell.z));
      if (after == null || after.name !== type) {
        return failAfterEquip(
          cells.length > 0
            ? `垫高了 ${cells.length} 格；下一格没放成（回读 ${after?.name ?? '未知'}）`
            : `没放成 ${type}（回读 ${after?.name ?? '未知'}）`,
        );
      }
      cells.push({ x: cell.x, y: cell.y, z: cell.z });
      handIdentity = { ...handIdentity, count: handIdentity.count - 1 };
      // 检查点写副本：编排层会存下这个值，后续步骤不能改动已存的内容。
      context.checkpoint({
        cells: cells.map((placed) => ({ ...placed })),
        handSlot: handSlotRaw,
        hand: { ...handIdentity },
      });
    }
    // 主手槽剩余回读：报事实，不报期望值。
    recordPlayerObservations(bot, observations);
    const remaining = readItemIdentity(bot.inventory.slots[handIndex] ?? null, bot.registry);
    return `跳起来垫了 ${cells.length} 格（${type}），${handSlotRaw} 现在 ${describeSlotItem(remaining)}`;
  }

  /**
   * 在指定坐标放一格方块：共用槽位校验 → 世界检查 → 支撑面搜索 → 装备到主手 →
   * 写检查点 → 放置 + 回读 → 记录观察。resumeFrom 是 placeBlock 检查点（null = 首次执行）：
   * 目标已是该方块返回续做确认；否则按完整身份核对主手槽（未放成功时数量不变，
   * 同名不同实例也能区分），一致继续放置，不一致停止并报告当前状态。
   * 所有失败都在第一次修改之前判定。
   */
  async function placeBlockRun(
    args: Record<string, unknown>,
    context: ActionContext,
    resumeFrom: PlaceBlockCheckpoint | null,
  ): Promise<string> {
    const type = normalizeItemName(args.type);
    const position = new Vec3(Number(args.x), Number(args.y), Number(args.z));
    const where = `(${position.x},${position.y},${position.z})`;
    const target = bot.blockAt(position);
    if (target == null) return `${where} 看不到（区块没加载）`;
    const targetName = String(target.name);
    // 目标已经是我们要放的方块：不是失败，是"上次已经放好/不用再放"。
    if (targetName === type) {
      return resumeFrom != null
        ? `续做确认：${where} 已经是 ${type}，上次已经放好，不需要再放`
        : `${where} 已经是 ${type}，不用再放`;
    }
    if (!isReplaceableBlock(target)) {
      return `${where} 已经有 ${targetName}，不能再放 ${type}。${nearbyPlaceableSpots(bot, position)}`;
    }

    // 物品引用：首次执行做共用槽位校验（含快照守卫）；续做以检查点为基准（spec 6.7），
    // 按完整身份核对主手槽（未放成功时数量不变；耐久/附魔/自定义名称也参与比对——
    // 同名不同实例的 stack 被换掉时能发现），不再按观察记录拒绝。
    let raw: any;
    let slotRaw: string;
    let checkpointHand: ItemIdentity | null = null;
    if (resumeFrom != null) {
      const hand = readCheckpointHandSlot(resumeFrom.handSlot);
      if (!hand.ok) return `续做停止：${hand.message}`;
      const handIdentity = hand.identity;
      if (!sameItemIdentity(handIdentity, resumeFrom.hand)) {
        return [
          `续做停止：主手槽 ${resumeFrom.handSlot} 与检查点期望不符。`,
          `检查点期望 ${formatItemIdentity(resumeFrom.hand)}；当前主手 ${describeSlotItem(handIdentity)}。`,
          `目标 ${where} 现在是 ${targetName}，还没放上 ${resumeFrom.hand.name}；请重新观察快照再决定。`,
        ].join('\n');
      }
      raw = hand.raw;
      slotRaw = resumeFrom.slot;
    } else {
      const prepared = preparePlaceSlot(args, context, 'placeBlock');
      if (!prepared.ok) return prepared.message;
      raw = prepared.raw;
      slotRaw = prepared.address.raw;
      checkpointHand = prepared.identity;
    }

    // 找可依附的面：优先脚下，其次四周，最后头顶。只对“实心方块”放。
    const offsets: Array<{ dx: number; dy: number; dz: number; face: any }> = [
      { dx: 0, dy: -1, dz: 0, face: new Vec3(0, 1, 0) },
      { dx: 0, dy: 1, dz: 0, face: new Vec3(0, -1, 0) },
      { dx: -1, dy: 0, dz: 0, face: new Vec3(1, 0, 0) },
      { dx: 1, dy: 0, dz: 0, face: new Vec3(-1, 0, 0) },
      { dx: 0, dy: 0, dz: -1, face: new Vec3(0, 0, 1) },
      { dx: 0, dy: 0, dz: 1, face: new Vec3(0, 0, -1) },
    ];
    const found = offsets
      .map((offset) => {
        const ref = bot.blockAt(new Vec3(position.x + offset.dx, position.y + offset.dy, position.z + offset.dz));
        return ref == null ? null : { ref, face: offset.face };
      })
      .find((entry) => entry != null && entry.ref.name !== 'air' && entry.ref.boundingBox === 'block');
    if (found == null) {
      return `(${position.x},${position.y},${position.z}) 周围没有可依附的实心方块，放不了 ${type}。${nearbyPlaceableSpots(bot, position)}`;
    }

    // 装备到主手：先关掉可能开着的容器窗口，否则装备会点到容器槽位。
    closeContainer(bot);
    try {
      await bot.equip(raw, 'hand');
    } catch (error: unknown) {
      if (context.signal.aborted) return `放 ${type} 被中断了`;
      return `装备 ${type} 失败：${errorText(error)}`;
    }
    // 主手槽地址：装备可能切换快捷栏选中格，装备之后再读 quickBarSlot。
    const handSlotRaw = `inv:${36 + Number(bot.quickBarSlot)}`;
    if (checkpointHand != null) {
      // 预写日志：续做靠它找回主手槽并按完整身份核对剩余数量。
      context.checkpoint({ slot: slotRaw, handSlot: handSlotRaw, hand: checkpointHand });
    }
    try {
      await abortable(bot.placeBlock(found.ref, found.face), context, () => bot.stopDigging?.());
    } catch (error: unknown) {
      if (context.signal.aborted) return `放 ${type} 被中断了`;
      return `没放成 ${type}：${errorText(error)}`;
    }
    // 回读：放置是服务器仲裁的，本地 resolve 不等于真的放下。
    const after = bot.blockAt(position);
    const actual = after?.name ?? '未知';
    if (after == null || normalizeItemName(actual) !== type) {
      return `尝试把 ${type} 放到 ${where}，但回读是 ${actual}`;
    }
    recordPlayerObservations(bot, observations);
    return `从 ${slotRaw} 在 ${where} 放了 ${type}（回读 ${actual}）`;
  }
  /**
   * 按指定实例烧炼一整轮：校验地址 → 开炉 →（首次）三槽全空 + 快照守卫 → 整叠投料 →
   * 等待 → 产物路由（绝不覆盖已有物品）→ 燃料退回 → 记录观察。
   * resumeFrom 是 smelt 检查点：续做先比维度再走回炉子，按检查点期望身份核对炉槽与源槽——
   * loaded=false 补投或跳过（已投的不重投、种类不符就停止），loaded=true 只等待与路由
   * （炉槽种类不符同样停止）；超时/中断/投料失败如实报告现场与收拾指路，不假装完成。
   */
  async function smeltInFurnace(
    args: Record<string, unknown>,
    context: ActionContext,
    resumeFrom: unknown,
  ): Promise<string> {
    const resume = resumeFrom as SmeltCheckpoint | null | undefined;
    const resumeAt = resume?.op === 'smelt' && resume.furnace != null ? resume : null;

    // 地址：首次来自 args，续做来自检查点（spec 6.7：续做以检查点期望状态为基准，不按观察记录重拒）
    const addresses = parseSmeltAddresses(
      resumeAt != null
        ? { input: resumeAt.input, fuel: resumeAt.fuel, to: resumeAt.to }
        : { input: args.input, fuel: args.fuel, to: args.to },
    );
    if (!addresses.ok) return addresses.message;
    const { input, fuel, to } = addresses;

    // 续做：先比维度再走回检查点的熔炉（只走回，不自动放置）——不同维度的同一坐标
    // 不是同一座熔炉；是不是熔炉由 openWindowContext 校验。
    if (resumeAt != null) {
      const dimension = str(bot.game?.dimension) ?? '';
      if (dimension !== resumeAt.dimension) {
        return [
          '续做停止：动作发生在别的维度，检查点的熔炉坐标在这里不是同一座熔炉。',
          `检查点维度 ${resumeAt.dimension || '未知'}，当前维度 ${dimension || '未知'}；已停止续做，请重新观察后再决定。`,
        ].join('\n');
      }
      const walked = await walkBackToFurnace(bot, resumeAt.furnace, context);
      if (typeof walked === 'string') return walked;
    }
    const coords = resumeAt != null ? `${resumeAt.furnace.x},${resumeAt.furnace.y},${resumeAt.furnace.z}` : args.coords;
    const opened = await openWindowContext(bot, 'furnace', [], coords, context);
    if (!opened.ok) return opened.message;
    const { ctx, close } = opened;
    const block = ctx.block;
    const where = `${block.name} @(${block.position.x},${block.position.y},${block.position.z})`;
    const inputSlot = furnaceAddress('input');
    const fuelSlot = furnaceAddress('fuel');
    const outputSlot = furnaceAddress('output');

    /** 投一整叠：源槽 → 熔炉逻辑槽；回读确认源槽变空、炉槽得到物品。失败返回消息。 */
    const loadOne = async (
      source: SlotAddress,
      slot: SlotAddress,
      sourceIdentity: SlotObservation,
    ): Promise<string | null> => {
      const maxStack = readStackSize(ctx, source);
      if (maxStack == null) {
        return `读不到源槽 ${source.raw} 中 ${sourceIdentity?.name ?? '物品'} 的堆叠上限，无法确认能投入多少，未投料。`;
      }
      const plan = planMove(sourceIdentity, null, null, maxStack, source.raw, slot.raw);
      // 源非空 + 空目标必过 planMove；此分支只为类型收窄，不会执行
      if (!plan.ok) return plan.message;
      const result = await moveInWindow(
        bot,
        ctx,
        source,
        slot,
        plan.moved,
        plan.expectedFrom,
        plan.expectedTo,
        context,
        deps.timeoutMs,
      );
      return result.ok ? null : result.message;
    };

    /** 当前现场一行：炉三槽与来源/目标槽的实读内容（停止/失败回执共用同一格式）。 */
    const sceneLine = (): string => {
      const parts = [
        `furnace:input=${describeSlotItem(readSlotIdentity(ctx, inputSlot))}`,
        `furnace:fuel=${describeSlotItem(readSlotIdentity(ctx, fuelSlot))}`,
        `furnace:output=${describeSlotItem(readSlotIdentity(ctx, outputSlot))}`,
        `${input.raw}=${describeSlotItem(readSlotIdentity(ctx, input))}`,
        `${fuel.raw}=${describeSlotItem(readSlotIdentity(ctx, fuel))}`,
      ];
      if (to != null) parts.push(`${to.raw}=${describeSlotItem(readSlotIdentity(ctx, to))}`);
      return parts.join('、');
    };

    /**
     * 续做停止回执：按当前现场刷新观察记录并列出炉三槽与来源/目标槽，指路
     * furnace read / moveItem——停止之后模型能直接按这些观察行动，不必先重读。
     */
    const resumeStop = (head: string): string => {
      recordWindowObservations(observations, ctx);
      return [
        head,
        `当前现场：${sceneLine()}。`,
        '续做已停止，没有继续烧炼；请 furnace read 确认现场后，用 moveItem 取回或重新烧炼。',
      ].join('\n');
    };

    /**
     * 投料失败回执：原语正常返回意味着这次 smelt 已结束——编排层不会再续做，
     * Stop 也看不到检查点，「Stop 清理或续做可收回」是做不到的建议。按当前现场
     * 刷新观察记录，列出炉三槽与来源/目标槽，指路 furnace read / moveItem 收拾。
     * 转移状态确不确定由错误本身携带（"未做任何修改"/"状态未确认"/"回读不符"），
     * 不确定时上面的 furnace read 指路就是先确认再行动。
     */
    const loadFailure = (head: string, detail: string): string => {
      recordWindowObservations(observations, ctx);
      return [
        `${where} ${head}：${detail}`,
        `当前现场：${sceneLine()}。`,
        '本次 smelt 已结束：不会再自动续做，Stop 也不会清理这次投料。',
        '请先 furnace read 确认现场，再用 moveItem 取回原料/燃料或重新烧炼。',
      ].join('\n');
    };

    try {
      if (resumeAt == null) {
        // 首次：三槽必须全空——任一槽有东西就拒绝并展示当前内容（先记观察，模型下一步能按它行动）
        const currentInputSlot = readSlotIdentity(ctx, inputSlot);
        const currentFuelSlot = readSlotIdentity(ctx, fuelSlot);
        const currentOutputSlot = readSlotIdentity(ctx, outputSlot);
        if (currentInputSlot != null || currentFuelSlot != null || currentOutputSlot != null) {
          recordWindowObservations(observations, ctx);
          return [
            `${where} 不是空的，smelt 不投入任何物品（未做修改）：`,
            `furnace:input=${describeSlotItem(currentInputSlot)}`,
            `furnace:fuel=${describeSlotItem(currentFuelSlot)}`,
            `furnace:output=${describeSlotItem(currentOutputSlot)}`,
            '请先用 moveItem 清空三槽，或改用 moveItem 逐槽操作。',
          ].join('\n');
        }
        const inputIdentity = readSlotIdentity(ctx, input);
        const fuelIdentity = readSlotIdentity(ctx, fuel);
        // 快照守卫（只约束模型来源）：来源/目标槽必须与模型最近看到的一致；续做不重查（检查点是基准）
        if (context.origin !== 'reflex') {
          const guarded: Array<[SlotAddress, SlotObservation]> = [
            [input, inputIdentity],
            [fuel, fuelIdentity],
          ];
          if (to != null) guarded.push([to, readSlotIdentity(ctx, to)]);
          for (const [address, identity] of guarded) {
            const rejection = guardObserved(observations, INV_SCOPE_KEY, address.raw, identity);
            if (rejection != null) return rejection;
          }
        }
        if (inputIdentity == null) {
          return `源槽 ${input.raw} 是空的，无法烧炼；请先看快照确认原料在哪一格。`;
        }
        if (fuelIdentity == null) {
          return `源槽 ${fuel.raw} 是空的，无法烧炼；请先看快照确认燃料在哪一格。`;
        }
        // **预写日志**：先记现场再动炉子；Stop 清理与续做都靠它找回熔炉、来源槽与
        // 投料时的期望身份——续做按身份核对炉槽/源槽，抢占换物后不会烧错物品。
        const pos = ctx.block.position as BlockPos;
        const checkpoint: SmeltCheckpoint = {
          op: 'smelt',
          furnace: { x: pos.x, y: pos.y, z: pos.z },
          dimension: str(bot.game?.dimension) ?? '',
          input: input.raw,
          fuel: fuel.raw,
          to: to?.raw ?? null,
          expectedInput: inputIdentity,
          expectedFuel: fuelIdentity,
          loaded: false,
        };
        context.checkpoint(checkpoint);
        const inputError = await loadOne(input, inputSlot, inputIdentity);
        if (inputError != null) return loadFailure('smelt 投料失败', inputError);
        // 投原料隔着一次 await：期间服务端槽位同步可能已改变燃料源槽。移动前必须重读
        // 并与投料前的身份比对——变化了就停下如实报告现场，绝不按旧身份搬运
        // （旧数量/旧期望会让回读空转满超时，还把错误的物品搬进炉槽）。
        const freshFuel = readSlotIdentity(ctx, fuel);
        if (!sameItemIdentity(freshFuel, fuelIdentity)) {
          recordWindowObservations(observations, ctx);
          return [
            `${where} smelt 投料中止：${input.raw} 的原料已投入 furnace:input，但燃料源槽 ${fuel.raw} 在投料期间变化，燃料未动。`,
            `${fuel.raw} 已变化：投料前 ${describeSlotItem(fuelIdentity)}，现在是 ${describeSlotItem(freshFuel)}。`,
            `炉内现场：furnace:input=${describeSlotItem(readSlotIdentity(ctx, inputSlot))}、furnace:fuel=${describeSlotItem(readSlotIdentity(ctx, fuelSlot))}、furnace:output=${describeSlotItem(readSlotIdentity(ctx, outputSlot))}。`,
            '请先看快照确认燃料槽，再用 moveItem 取回原料或重新烧炼。',
          ].join('\n');
        }
        const fuelError = await loadOne(fuel, fuelSlot, freshFuel);
        if (fuelError != null) {
          return loadFailure('smelt 投料失败', `${fuelError} ${input.raw} 的原料已投入 furnace:input，燃料未投入。`);
        }
        context.checkpoint({ ...checkpoint, loaded: true });
      } else if (resumeAt.loaded !== true) {
        // 续做补投：按检查点的期望身份核对——炉槽已有期望物品视为已投（烧掉一部分
        // 数量减少也允许，不重投）；炉槽空则源槽必须还是期望物品。抢占可能把炉槽或
        // 源槽换成别的物品：种类不符就停止并报告现场，绝不把错误的物品烧掉。
        for (const [source, slot, expected] of [
          [input, inputSlot, resumeAt.expectedInput],
          [fuel, fuelSlot, resumeAt.expectedFuel],
        ] as Array<[SlotAddress, SlotAddress, ItemIdentity]>) {
          const inFurnace = readSlotIdentity(ctx, slot);
          if (inFurnace != null) {
            if (!sameItemKind(inFurnace, expected)) {
              return resumeStop(
                `续做停止：${slot.raw} 现在是 ${describeSlotItem(inFurnace)}，与检查点期望的 ${formatItemIdentity(expected)} 不是同一种物品——炉槽在抢占期间被换过，不拿错误的物品继续烧炼。`,
              );
            }
            continue; // 炉槽是期望物品：已投过，不重投
          }
          const sourceIdentity = readSlotIdentity(ctx, source);
          if (sourceIdentity == null) {
            if (readSlotIdentity(ctx, outputSlot) == null) {
              return resumeStop(
                `续做停止：源槽 ${source.raw} 已空，而 ${slot.raw} 与 furnace:output 都是空的，这叠材料已经不在了，无法继续烧炼。`,
              );
            }
            continue; // 产物还在：烧炼已发生或正在进行，跳过这槽
          }
          if (!sameItemKind(sourceIdentity, expected)) {
            return resumeStop(
              `续做停止：源槽 ${source.raw} 现在是 ${describeSlotItem(sourceIdentity)}，与检查点期望的 ${formatItemIdentity(expected)} 不是同一种物品——源槽在抢占期间被换过，不把错误的物品搬进炉槽。`,
            );
          }
          const error = await loadOne(source, slot, sourceIdentity);
          if (error != null) return loadFailure('续做补投失败', error);
        }
        context.checkpoint({ ...resumeAt, loaded: true });
      } else {
        // loaded=true：不重复投料；但炉槽必须还是期望物品——抢占期间被换过就停止并
        // 如实报告，不拿错误的物品继续等待/路由/退燃料。炉槽已空（烧完/被取走）
        // 由等待循环与产物路由如实处理。
        for (const [slot, expected] of [
          [inputSlot, resumeAt.expectedInput],
          [fuelSlot, resumeAt.expectedFuel],
        ] as Array<[SlotAddress, ItemIdentity]>) {
          const inFurnace = readSlotIdentity(ctx, slot);
          if (inFurnace == null) continue;
          if (!sameItemKind(inFurnace, expected)) {
            return resumeStop(
              `续做停止：${slot.raw} 现在是 ${describeSlotItem(inFurnace)}，与检查点期望的 ${formatItemIdentity(expected)} 不是同一种物品——炉槽在抢占期间被换过，不拿错误的物品继续烧炼。`,
            );
          }
        }
      }

      // 等待：每 500ms 读 furnace:input 与 furnace:output；输入空/产物满栈/超时/中断退出。
      // 满栈用产物自己的堆叠上限（从物品或注册表读）；读不到就不猜测 64，继续等到原料空或超时并如实注明。
      const deadline = Date.now() + timeoutMs;
      let interrupted = false;
      let waitLine = '';
      let outputStackUnknown = false;
      for (;;) {
        if (context.signal.aborted) {
          interrupted = true;
          break;
        }
        const currentInput = readSlotIdentity(ctx, inputSlot);
        if (currentInput == null) {
          waitLine = '等待：原料已全部烧完，furnace:input 空。';
          break;
        }
        const currentOutput = readSlotIdentity(ctx, outputSlot);
        if (currentOutput != null) {
          const outputStackSize = readStackSize(ctx, outputSlot);
          if (outputStackSize == null) outputStackUnknown = true;
          else if (currentOutput.count >= outputStackSize) {
            waitLine = `等待：产物满栈（${describeSlotItem(currentOutput)}），提前停止；furnace:input 还剩 ${describeSlotItem(currentInput)}。`;
            break;
          }
        }
        if (Date.now() >= deadline) {
          waitLine = `等待：超时，furnace:input 还剩 ${describeSlotItem(currentInput)}${outputStackUnknown ? '（读不到产物堆叠上限，无法判断是否满栈）' : ''}。`;
          break;
        }
        // 遵守取消信号的睡眠：抢占发生时立刻醒来走中断路径，不多等一个 500ms 周期。
        await sleepUntil(context.signal, 500);
      }
      if (interrupted) {
        // 中断：不再发起任何移动；如实报告炉内现场（续做钩子稍后接着做）
        recordWindowObservations(observations, ctx);
        return [
          `${where} 烧炼被中断：产物与燃料都还没有移动。`,
          `炉内现场：furnace:input=${describeSlotItem(readSlotIdentity(ctx, inputSlot))}、furnace:fuel=${describeSlotItem(readSlotIdentity(ctx, fuelSlot))}、furnace:output=${describeSlotItem(readSlotIdentity(ctx, outputSlot))}。`,
        ].join('\n');
      }

      // 产物路由：绝不覆盖已有物品——目标为空或与产物同类且有余量才移动能放下的数量，
      // 其余留在 furnace:output 并如实报告。给了 to 就只认 to（重读当前内容）；没给就扫 inv:9–44。
      const outputIdentity = readSlotIdentity(ctx, outputSlot);
      let outputLine: string;
      if (outputIdentity == null) {
        outputLine = '产物：furnace:output 是空的（没有烧出东西）。';
      } else {
        const outputStack = readStackSize(ctx, outputSlot);
        if (outputStack == null) {
          outputLine = `产物：读不到 furnace:output 中 ${outputIdentity.name} 的堆叠上限，未移动；${describeSlotItem(outputIdentity)} 留在 furnace:output。`;
        } else if (to != null) {
          const toIdentity = readSlotIdentity(ctx, to);
          if (toIdentity != null && !sameItemKind(outputIdentity, toIdentity)) {
            outputLine = `产物：${to.raw} 被 ${describeSlotItem(toIdentity)} 占用，不覆盖；${describeSlotItem(outputIdentity)} 留在 furnace:output。`;
          } else if (toIdentity != null && toIdentity.count >= outputStack) {
            outputLine = `产物：${to.raw} 已满（${describeSlotItem(toIdentity)}），无法合并；${describeSlotItem(outputIdentity)} 留在 furnace:output。`;
          } else {
            const plan = planMove(outputIdentity, toIdentity, null, outputStack, outputSlot.raw, to.raw);
            // 空槽或同类有余量必过 planMove（异类与满槽已在上面排除）；此分支只为类型收窄，不会执行
            if (!plan.ok) {
              outputLine = `产物：${describeSlotItem(outputIdentity)} 留在 furnace:output（${plan.message}）。`;
            } else {
              const result = await moveInWindow(
                bot,
                ctx,
                outputSlot,
                to,
                plan.moved,
                plan.expectedFrom,
                plan.expectedTo,
                context,
                deps.timeoutMs,
              );
              outputLine = result.ok
                ? routedMoveLine('产物', '→', outputIdentity, plan.moved, plan.expectedFrom, to.raw, 'furnace:output')
                : `产物：移动失败，${describeSlotItem(outputIdentity)} 留在 furnace:output。${result.message}`;
            }
          }
        } else {
          const target = findLootTarget(ctx, outputSlot, outputIdentity, outputStack);
          if (target == null) {
            outputLine = `产物：背包 inv:9–44 没有可接收的槽位，${describeSlotItem(outputIdentity)} 留在 furnace:output。`;
          } else {
            const result = await moveInWindow(
              bot,
              ctx,
              outputSlot,
              target.to,
              target.moved,
              target.expectedFrom,
              target.expectedTo,
              context,
              deps.timeoutMs,
            );
            outputLine = result.ok
              ? routedMoveLine(
                  '产物',
                  '→',
                  outputIdentity,
                  result.moved,
                  target.expectedFrom,
                  target.to.raw,
                  'furnace:output',
                )
              : `产物：移动失败，${describeSlotItem(outputIdentity)} 留在 furnace:output。${result.message}`;
          }
        }
      }

      // 燃料退回：剩余燃料回原 fuel 源槽（空或同类有余量才移动）；否则留在 furnace:fuel 并报告，
      // 不覆盖、不猜别的槽位。
      const fuelRemainder = readSlotIdentity(ctx, fuelSlot);
      let fuelLine: string;
      if (fuelRemainder == null) {
        fuelLine = '燃料：furnace:fuel 是空的（烧完了）。';
      } else {
        const fuelStack = readStackSize(ctx, fuelSlot);
        if (fuelStack == null) {
          fuelLine = `燃料：读不到 furnace:fuel 中 ${fuelRemainder.name} 的堆叠上限，未退回；${describeSlotItem(fuelRemainder)} 留在 furnace:fuel。`;
        } else {
          const fuelTarget = readSlotIdentity(ctx, fuel);
          if (fuelTarget != null && !sameItemKind(fuelRemainder, fuelTarget)) {
            fuelLine = `燃料：${fuel.raw} 被 ${describeSlotItem(fuelTarget)} 占用，不覆盖；${describeSlotItem(fuelRemainder)} 留在 furnace:fuel。`;
          } else {
            const plan = planMove(fuelRemainder, fuelTarget, null, fuelStack, fuelSlot.raw, fuel.raw);
            // 这里只可能因「目标已满」拒绝（异类已被 sameItemKind 排除）
            if (!plan.ok) {
              fuelLine = `燃料：${fuel.raw} 已满（${describeSlotItem(fuelTarget)}），放不回；${describeSlotItem(fuelRemainder)} 留在 furnace:fuel。`;
            } else {
              const result = await moveInWindow(
                bot,
                ctx,
                fuelSlot,
                fuel,
                plan.moved,
                plan.expectedFrom,
                plan.expectedTo,
                context,
                deps.timeoutMs,
              );
              fuelLine = result.ok
                ? routedMoveLine('燃料', '退回', fuelRemainder, plan.moved, plan.expectedFrom, fuel.raw, 'furnace:fuel')
                : `燃料：退回失败，${describeSlotItem(fuelRemainder)} 留在 furnace:fuel。${result.message}`;
            }
          }
        }
      }

      recordWindowObservations(observations, ctx);
      return [`${where} 烧炼结果：`, waitLine, outputLine, fuelLine].join('\n');
    } finally {
      close();
    }
  }
  const prims: Record<string, Primitive> = {
    goTo: async (args, context) => {
      const x = finiteCoordinateArg(args.x);
      const y = finiteCoordinateArg(args.y);
      const z = finiteCoordinateArg(args.z);
      if (x == null || y == null || z == null) {
        return `没走到 (${String(args.x)},${String(args.y)},${String(args.z)})：目标坐标必须是有限数字`;
      }
      const targetText = `(${x},${y},${z})`;
      const startPos = finitePosition(bot.entity?.position);
      const startText =
        startPos == null ? null : `(${Math.floor(startPos.x)},${Math.floor(startPos.y)},${Math.floor(startPos.z)})`;
      let failure: unknown = null;
      try {
        // 万能可达交给 Navigator/baritone 统一负责（挖/垫/搭桥/过河与持续重规划）；
        // 不传 timeoutMs：不设业务超时，只靠 context.signal、NoPath、掉血中止收口。
        // 液体目标守卫在 Navigator 入口统一执行（goto-liquid 观测也由它记录）。
        await nav.goto(navTargets.near(x, y, z, 1), context, {});
      } catch (error: unknown) {
        if (context.signal.aborted || isAbortedError(error)) {
          return `去 ${targetText} 的路上被打断了`;
        }
        if (isHealthDrop(error)) {
          const startHealth = (error as Error & { start?: unknown }).start;
          const nowHealth = (error as Error & { now?: unknown }).now;
          const healthValue = (value: unknown): string => {
            if (typeof value !== 'number' || !Number.isFinite(value)) return '?';
            return Number.isInteger(value) ? String(value) : String(Math.round(value * 10) / 10);
          };
          return `中止 goTo：去 ${targetText} 的路上掉血了（${healthValue(startHealth)} → ${healthValue(nowHealth)}），已停手，不再继续走。`;
        }
        failure = error;
      }

      const nowPos = finitePosition(bot.entity?.position);
      // Navigator 的 goto 成功 resolve 就是到达的权威判定（GoalNear 按脚格整数距离判定，
      // 不能用玩家连续坐标到目标方块角 (x,y,z) 的原始欧氏距离二次否定成功）。
      if (failure == null) {
        if (nowPos == null) {
          return `寻路已成功到达 ${targetText} 附近，但读不到当前位置，无法确认所在格`;
        }
        const nowText = `(${Math.floor(nowPos.x)},${Math.floor(nowPos.y)},${Math.floor(nowPos.z)})`;
        if (startText == null) return `到了 ${nowText}，目标是 ${targetText}`;
        if (startText === nowText) return `已在目标附近：当前 ${nowText}，目标是 ${targetText}`;
        return `从 ${startText} 到了 ${nowText}，目标是 ${targetText}`;
      }

      if (nowPos == null) {
        return `没走到 ${targetText}：读不到当前位置，无法确认是否到达（${errorText(failure)}）`;
      }
      const nowText = `(${Math.floor(nowPos.x)},${Math.floor(nowPos.y)},${Math.floor(nowPos.z)})`;
      const left = Math.hypot(nowPos.x - x, nowPos.y - y, nowPos.z - z);
      const reason = `（${errorText(failure)}）`;
      if (left <= 1.5) {
        return `没走到 ${targetText}：已经到 ${nowText} 附近，但寻路没有正常完成${reason}`;
      }
      if (startPos == null || startText == null) {
        return `没走到 ${targetText}：当前位置 ${nowText}，距目标还差 ${left.toFixed(1)} 格${reason}（起始位置读不到）`;
      }
      const moved = Math.hypot(nowPos.x - startPos.x, nowPos.y - startPos.y, nowPos.z - startPos.z);
      if (moved < 0.5) {
        return `没走到 ${targetText}：原地没动（位置仍是 ${nowText}），距目标还差 ${left.toFixed(1)} 格${reason}`;
      }
      if (startText === nowText) {
        return `没走到 ${targetText}：仍在 ${nowText} 附近（位移 ${moved.toFixed(1)} 格），距目标还差 ${left.toFixed(1)} 格${reason}`;
      }
      return `没走到 ${targetText}：从 ${startText} 到 ${nowText}，还差 ${left.toFixed(1)} 格${reason}`;
    },

    mineBlock: async (args, context) => {
      const position = new Vec3(Number(args.x), Number(args.y), Number(args.z));
      const block = bot.blockAt(position);
      if (block == null) return `(${position.x},${position.y},${position.z}) 看不到（区块没加载或超出范围）`;
      if (block.name === 'air') return `(${position.x},${position.y},${position.z}) 已经是空气`;
      // 液体/基岩/传送门框等挖不动的方块：dig 会白等到超时，提前拒绝（force 也不放行）。
      const refusal = digRefusal(block);
      if (refusal != null) {
        noteGuard(
          'dig-refusal',
          `mineBlock 目标 (${position.x},${position.y},${position.z}) ${block.name}：${refusal}`,
        );
        return `(${position.x},${position.y},${position.z}) ${refusal}；别挖它，绕开或换目标`;
      }
      const footing = footingStatus(bot.entity?.position, block.position, block);
      if (footing === 'unknown') {
        const self = bot.entity?.position;
        const why =
          self == null || ![self.x, self.y, self.z].every((value: unknown) => Number.isFinite(Number(value)))
            ? '读不到自身位置'
            : block.position == null
              ? '读不到目标位置'
              : '读不到方块承重判定数据（boundingBox）';
        noteGuard(
          'footing',
          `mineBlock 目标 (${position.x},${position.y},${position.z}) ${block.name}：${why}，无法确认是否是脚下的承重方块`,
        );
        return `没有挖 ${block.name}（${position.x},${position.y},${position.z}）：${why}，无法确认它是否是你脚下的承重方块；未挖掘。`;
      }
      if (footing === 'footing') {
        noteGuard(
          'footing',
          `mineBlock 目标 (${position.x},${position.y},${position.z}) ${block.name} 是脚下的承重方块`,
        );
        return `没有挖 ${block.name}（${position.x},${position.y},${position.z}）：它是你脚下的承重方块，挖了会掉下去。`;
      }

      // mineflayer 的 dig 只等本地计时，不校验距离：服务器因超距不破坏时
      // 本地会假装挖掉并 resolve。先挡掉明显够不着的目标。
      const eye = bot.entity?.position;
      if (eye != null) {
        const reach = Math.hypot(position.x + 0.5 - eye.x, position.y + 0.5 - eye.y, position.z + 0.5 - eye.z);
        if (reach > 4.5) {
          noteGuard(
            'reach',
            `mineBlock 目标 (${position.x},${position.y},${position.z}) 离 ${reach.toFixed(1)} 格，够不着`,
          );
          return `离 (${position.x},${position.y},${position.z}) 有 ${reach.toFixed(1)} 格，太远够不着。`;
        }
      }

      // 液体保护：只看"挖开之后液体会不会流到 Bot 身上"，不管 Bot 现在是否已经在液体里。
      // 会流到脚下/头部就默认拒绝；确认安全用 force:true 显式放行。
      const risk = digLiquidRisk(bot, position);
      if (risk != null && args.force !== true) {
        const { what, danger, target } = liquidRiskLabels(risk);
        noteGuard(
          'dig-liquid',
          `mineBlock 目标 (${position.x},${position.y},${position.z}) ${block.name}：挖开之后${what}会流到${target}（force:true 可显式放行）`,
        );
        return `没有挖 ${block.name}（${position.x},${position.y},${position.z}）：挖开之后${what}会流到你${target}，${danger}。先换个位置；确认安全再加 force:true。`;
      }

      const force = args.force === true;
      // **先换上能收获它的工具**：裸 dig 用错工具会"挖掉但没掉落"。
      const tool = await ensureHarvestTool(bot, block);
      const plan = planDig(bot, block, force, tool);
      if (!plan.ok) return plan.note;

      try {
        await bot.lookAt(position.offset(0.5, 0.5, 0.5), true);
        await bounded(bot.dig(block), context, () => bot.stopDigging?.(), timeoutMs, `挖 ${timeoutSeconds} 秒还没挖开`);
      } catch (error: unknown) {
        if (context.signal.aborted) return `挖 ${block.name} 被中断了`;
        return `没挖动 ${block.name}（${position.x},${position.y},${position.z}）：${errorText(error)}`;
      }
      // 挖后局部拾取：调用方显式策略（原局部拾取既有行为，不依赖 pickupDrops 核心默认值）。
      const picked = await pickup(context, {
        radius: 8,
        budgetMs: 5_000,
        maxItems: 8,
        range: 0.8,
        waitMs: 800,
        gotoTimeoutMs: 8_000,
      });
      return `挖掉了 ${block.name}（${position.x},${position.y},${position.z}${force ? '，force' : ''}），手上是 ${bot.heldItem?.name ?? '空手'}${picked > 0 ? `，捡了 ${picked} 处掉落物` : ''}`;
    },

    placeBlock: (args, context) => placeBlockRun(args, context, null),

    useBlock: async (args, context) => {
      const position = new Vec3(Number(args.x), Number(args.y), Number(args.z));
      const block = bot.blockAt(position);
      if (block == null) return `(${position.x},${position.y},${position.z}) 看不到（区块没加载或超出范围）`;
      // 水/岩浆不能 activateBlock（右键不装桶，回执会骗人）：拿空桶对准源头走真实的装桶交互。
      const target = stripNamespace(block.name);
      if (target === 'water' || target === 'lava') {
        const label = target === 'water' ? '水' : '岩浆';
        const labelText = `（${position.x},${position.y},${position.z}）`;
        const metadata = block.metadata;
        if (typeof metadata !== 'number' || !Number.isInteger(metadata)) {
          return `未舀${label}${labelText}：读不到方块状态数据（metadata），无法确认是不是源头，未装桶、未右键`;
        }
        if (metadata !== 0) {
          return `未舀${label}${labelText}：流动${label}舀不进桶，只能舀源头，未右键`;
        }
        if (stripNamespace(bot.heldItem?.name) !== 'bucket') {
          return `未舀${label}${labelText}：手里不是空桶，装不了${label}，未右键（先拿空桶对准源头再试）`;
        }
        try {
          await abortable(
            Promise.resolve(bot.lookAt(new Vec3(position.x + 0.5, position.y + 0.5, position.z + 0.5), true)),
            context,
          );
          bot.activateItem();
          await sleep(150);
        } catch (error: unknown) {
          if (context.signal.aborted) return `舀${label}被中断了`;
          return `舀${label}失败：${errorText(error)}`;
        }
        if (stripNamespace(bot.heldItem?.name) === `${target}_bucket`) {
          return `舀起了${label}：${label}桶已拿在手上${labelText}`;
        }
        return `右键了${label}${labelText}：桶没有变化（可能不是水源或够不着）`;
      }
      // 打开的容器窗口要立刻关掉：否则后续背包操作会点到容器里。
      const closeOpened = (window: any): void => {
        try {
          bot.closeWindow(window);
        } catch {
          // 关不掉也不影响。
        }
      };
      if (typeof bot.once === 'function') bot.once('windowOpen', closeOpened);
      try {
        await abortable(bot.activateBlock(block), context);
      } catch (error: unknown) {
        if (context.signal.aborted) return `右键 ${block.name} 被中断了`;
        return `右键 ${block.name} 失败：${errorText(error)}`;
      } finally {
        closeContainer(bot);
      }
      return `右键了 ${block.name}（${position.x},${position.y},${position.z}）`;
    },

    collectBlock: (args, context) => collectBlockRun(args, context, 0),

    placeHere: (args, context) => placeHereRun(args, context, null),

    container: async (args, context) => {
      const op = String(args.op ?? '');
      if (op !== 'inspect' && op !== 'loot') {
        return 'container 的 op 只能是 inspect / loot';
      }
      // 找方块、开窗、坐标校验都在 openWindowContext 里：熔炉坐标会被指路到 furnace 工具。
      const opened = await openWindowContext(bot, 'container', [], args.coords, context);
      if (!opened.ok) return opened.message;
      const { ctx, close } = opened;
      const block = ctx.block;
      const where = `${block.name} @(${block.position.x},${block.position.y},${block.position.z})`;
      const containerCount = ctx.containerCount;
      const containerAddress = (slot: number): SlotAddress => ({
        scope: 'container',
        index: slot,
        raw: `container:${slot}`,
      });
      try {
        if (op === 'inspect') {
          // 逐槽列出 container:N 与内容（含空槽），不截断不折叠；观察记录写入窗口键与 inv。
          const lines = [`${where} 的内容：`];
          for (let slot = 0; slot < containerCount; slot++) {
            const address = containerAddress(slot);
            lines.push(`${address.raw}=${describeSlotItem(readSlotIdentity(ctx, address))}`);
          }
          recordWindowObservations(observations, ctx);
          return lines.join('\n');
        }
        // loot：把容器里的非空槽逐个搬空进背包（inv:9–44 的空位或同类叠）：
        // 同一槽的剩余反复找下一个可接收槽，直到搬空或背包真放不下（spec「直到容器空或背包放不下」）；
        // 移动失败或取消即停止，剩余在回执里如实列出。
        const movedLines: string[] = [];
        let stopNote: string | null = null;
        // 槽位状态未确认（取消/移动失败）时不刷新观察；搬空或"背包放不下"停止时内容已确证，照常刷新。
        let unconfirmed = false;
        for (let slot = 0; slot < containerCount && stopNote == null; slot++) {
          if (context.signal.aborted) {
            stopNote = 'loot 被取消，停止搬运。';
            unconfirmed = true;
            break;
          }
          const from = containerAddress(slot);
          // 内层循环把这一个容器槽搬空：每次成功移动都严格减少源槽数量（≥1），
          // 至多 stackSize 轮内搬空或触发停止，不会死循环。
          for (;;) {
            const fromIdentity = readSlotIdentity(ctx, from);
            if (fromIdentity == null) break; // 这槽搬空了，看下一槽
            const maxStack = readStackSize(ctx, from);
            if (maxStack == null) {
              stopNote = `读不到 ${from.raw} 中 ${fromIdentity.name} 的堆叠上限，停止搬运。`;
              break;
            }
            const target = findLootTarget(ctx, from, fromIdentity, maxStack);
            if (target == null) {
              stopNote = '背包没有能放下它的槽位，停止搬运。';
              break;
            }
            const result = await moveInWindow(
              bot,
              ctx,
              from,
              target.to,
              target.moved,
              target.expectedFrom,
              target.expectedTo,
              context,
              deps.timeoutMs,
            );
            if (!result.ok) {
              stopNote = result.message;
              unconfirmed = true;
              break;
            }
            movedLines.push(`${formatItemIdentity({ ...fromIdentity, count: result.moved })} → ${target.to.raw}`);
          }
        }
        // 窗口还开着：重读非空容器槽，回执如实列出剩余内容。
        const remaining: string[] = [];
        for (let slot = 0; slot < containerCount; slot++) {
          const address = containerAddress(slot);
          const identity = readSlotIdentity(ctx, address);
          if (identity != null) remaining.push(`${address.raw}=${describeSlotItem(identity)}`);
        }
        if (!unconfirmed) recordWindowObservations(observations, ctx);
        const lines = [`${where} 取走：`, movedLines.length > 0 ? movedLines.join('\n') : '没有可取物品'];
        if (stopNote != null) lines.push(stopNote);
        if (remaining.length > 0) lines.push(`剩余：\n${remaining.join('\n')}`);
        return lines.join('\n');
      } catch (error: unknown) {
        if (context.signal.aborted) return `容器操作 ${op} 被中断了`;
        return `容器操作 ${op} 失败：${errorText(error)}`;
      } finally {
        close();
      }
    },

    craft: async (args, context) => {
      const countResult = readPositiveIntArg(args.count, 1, 'count');
      if (!countResult.ok) return countResult.message;
      const count = countResult.value;
      // 名字先过共享解析：查不到时回执带候选（复数/近似词），别让它在一个错名字上反复撞。
      const resolved = resolveItem(bot, args.item);
      if (!resolved.ok) return resolved.message;
      const { name, def: item } = resolved;
      const before = countInventory(bot, name);
      // 没有工作台也没带工作台：先做一个（2×2 不需要工作台），findCraftingTable 会把它放下。
      const tableItemName = 'crafting_table';
      if (name !== tableItemName) {
        // 共享查找覆盖 inv:5–45（含副手）：工作台放在副手也算有。
        const hasTableItem = findInventoryItemByName(bot, [tableItemName]) != null;
        const tableBlockId = bot.registry?.blocksByName?.[tableItemName]?.id;
        const tableNearby = (() => {
          try {
            return tableBlockId != null && bot.findBlock({ matching: tableBlockId, maxDistance: 4 }) != null;
          } catch {
            return false;
          }
        })();
        const tableDef = bot.registry?.itemsByName?.[tableItemName];
        if (!hasTableItem && !tableNearby && tableDef != null) {
          try {
            const tableRecipes = discoverRecipes(bot, tableDef.id, null);
            if (tableRecipes.length > 0) {
              await ensureCraftMaterials(bot, tableDef.id, 1, null, context, 0, []);
              const tableRecipe = pickRecipe(bot, tableRecipes, 1, null);
              if (tableRecipe != null) await bot.craft(tableRecipe, 1, null);
            }
          } catch (error) {
            if (error instanceof RecipeReadError) return `做不出 ${name}：${error.message}`;
            // 做不出来就按"没有工作台"处理，下面照常报错。
          }
        }
      }
      const placeTable = (reference: any): Promise<void> =>
        abortable(bot.placeBlock(reference, new Vec3(0, 1, 0)), context);
      let table = await findCraftingTable(bot, placeTable);
      if (table == null && nav.available) {
        // 附近 16 格内有工作台就自己走过去：小模型不会规划"先走到工作台再合成"。
        const tableId = bot.registry?.blocksByName?.crafting_table?.id;
        const nearby = tableId == null ? null : bot.findBlock({ matching: tableId, maxDistance: 16 });
        if (nearby != null) {
          try {
            await nav.goto(navTargets.near(nearby.position.x, nearby.position.y, nearby.position.z, 2), context, {});
          } catch (error: unknown) {
            if (context.signal.aborted || isAbortedError(error)) return `合成 ${name} 被中断了`;
            if (isHealthDrop(error)) {
              return `中止合成 ${name}：${errorText(error)}，已停手，不再继续合成。`;
            }
            if (isNavigationUnavailable(error)) {
              return `做不出 ${name}：${pathUnavailableNote(errorText(error)) ?? errorText(error)}（附近有工作台，但走不过去）`;
            }
            // 其余（含 NoPath）：走不到就按"没有工作台"处理。
          }
          if (!context.signal.aborted) table = await findCraftingTable(bot, placeTable);
        }
      }
      // 先把缺的中间材料（木板/木棍）补出来：4B 模型不会自己规划这一步。
      // 注意传的是主配方的“合成次数”，不是产出个数——否则批量补料会按产出倍率放大消耗。
      let plannedTimes: number;
      try {
        const plannedRecipes = discoverRecipes(bot, item.id, table);
        const planned = pickRecipe(bot, plannedRecipes, count, table) ?? plannedRecipes[0];
        const plannedPerCraft = planned == null ? 1 : recipeOutputCount(planned);
        if (plannedPerCraft == null) {
          throw new RecipeReadError('读取合成配方失败：配方缺少有效的产出数量（result.count）');
        }
        plannedTimes = Math.max(1, Math.ceil(count / plannedPerCraft));
      } catch (error) {
        if (error instanceof RecipeReadError) return `做不出 ${name}：${error.message}`;
        throw error;
      }
      const prepared: string[] = [];
      try {
        await ensureCraftMaterials(bot, item.id, plannedTimes, table, context, 0, prepared);
      } catch (error) {
        if (error instanceof RecipeReadError) return `做不出 ${name}：${error.message}`;
        // 补材料失败不阻断主流程。
      }
      let recipes: any[];
      try {
        recipes = availableRecipes(bot, item.id, table);
        if (recipes.length === 0) {
          // 背包/界面刚变化时 mineflayer 的配方缓存会晚一拍：等一下再算一次。
          await sleep(100);
          recipes = availableRecipes(bot, item.id, table);
        }
      } catch (error) {
        if (error instanceof RecipeReadError) return `做不出 ${name}：${error.message}`;
        throw error;
      }
      if (recipes.length === 0) {
        try {
          return `做不出 ${name}：${diagnoseCraftFailure(bot, item.id, count, table)}`;
        } catch (error) {
          if (error instanceof RecipeReadError) return `做不出 ${name}：${error.message}`;
          throw error;
        }
      }
      // mineflayer 的 craft 参数是“合成次数”，不是产出个数：一个配方产 4 个就只做 1 次。
      let picked: any;
      try {
        picked = pickRecipe(bot, recipes, count, table) ?? recipes[0];
      } catch (error) {
        if (error instanceof RecipeReadError) return `做不出 ${name}：${error.message}`;
        throw error;
      }
      const perCraft = recipeOutputCount(picked);
      if (perCraft == null) return `做不出 ${name}：读取合成配方失败：配方缺少有效的产出数量（result.count）`;
      const times = Math.ceil(count / perCraft);
      const missing = missingCraftIngredients(bot, picked, times);
      if (missing.length > 0) return `做不出 ${name}：材料不够，缺 ${missing.join('、')}`;
      const expected = times * perCraft;
      const steps = await craftVerifiedSteps(bot, picked, times, table, context, name, perCraft, timeoutMs);
      if (steps.aborted) return `合成 ${name} 被中断了`;
      // 回执必须以后背包里的产物为准：mineflayer 的 craft resolve 只代表动作结束，
      // 不代表服务器已经把产物放进背包（曾出现“回执成功、材料没了、产物没有”）。
      const after = countInventory(bot, name);
      const delta = after - before;
      if (steps.error === '没有产出') {
        if (delta <= 0) {
          return `合成失败：动作结束了，但背包里 ${name} 没有增加（${before} → ${after}）。材料可能已被消耗。`;
        }
        return `合成不完整：期望 ${name}×${expected}，背包只从 ${before} 增到 ${after}（+${delta}）；第 ${steps.done + 1}/${times} 次合成没有产出。`;
      }
      if (steps.error != null) {
        const partial = steps.done > 0 ? `（已完成 ${steps.done}/${times} 次）` : '';
        return `合成 ${name} 失败：${craftFailureText(steps.error)}${partial}`;
      }
      if (delta <= 0) {
        return `合成失败：动作结束了，但背包里 ${name} 没有增加（${before} → ${after}）。材料可能已被消耗。`;
      }
      if (delta < expected) {
        return `合成不完整：期望 ${name}×${expected}，背包只从 ${before} 增到 ${after}（+${delta}）。`;
      }
      const preparedNote = prepared.length > 0 ? `（自动补材料：${prepared.join('、')}）` : '';
      return `合成了 ${name}×${delta}；背包里 ${name} 从 ${before} 个变成 ${after} 个${preparedNote}`;
    },

    furnace: async (args, context) => {
      const op = String(args.op ?? '');
      if (op !== 'read' && op !== 'smelt') return 'furnace 的 op 只能是 read / smelt';
      if (op === 'smelt') return smeltInFurnace(args, context, null);
      // read：开炉列三个逻辑槽与能否烧、记录观察、关窗；不放置、不修改。
      const opened = await openWindowContext(bot, 'furnace', [], args.coords, context);
      if (!opened.ok) return opened.message;
      const { ctx, close } = opened;
      try {
        const block = ctx.block;
        const where = `${block.name} @(${block.position.x},${block.position.y},${block.position.z})`;
        const inputIdentity = readSlotIdentity(ctx, furnaceAddress('input'));
        const fuelIdentity = readSlotIdentity(ctx, furnaceAddress('fuel'));
        const outputIdentity = readSlotIdentity(ctx, furnaceAddress('output'));
        const lines = [
          `${where}：`,
          `furnace:input=${describeSlotItem(inputIdentity)}`,
          `furnace:fuel=${describeSlotItem(fuelIdentity)}`,
          `furnace:output=${describeSlotItem(outputIdentity)}`,
          inputIdentity != null && fuelIdentity != null ? '原料和燃料都有，可以烧。' : '原料或燃料不齐，还不能烧。',
        ];
        recordWindowObservations(observations, ctx);
        return lines.join('\n');
      } finally {
        close();
      }
    },
    attack: async (args, context) => {
      // 旧 attack 的 target/type 语义：可以按实体 id、名字、类型选目标。
      const rawId = Number(args.entityId);
      let target: any | null = null;
      let lockedText = '';
      if (Number.isFinite(rawId)) {
        target = bot.entities[rawId] ?? null;
        lockedText = target == null ? `看不到实体 #${rawId}` : `锁定实体 #${rawId} ${target.name ?? ''}`;
      } else if (typeof args.target === 'string' && args.target.trim() !== '') {
        const resolved = resolveEntityTarget(bot, args.target, typeof args.type === 'string' ? args.type : undefined);
        target = resolved.entity;
        lockedText = resolved.message;
      } else {
        return 'attack 需要 entityId，或者 target（实体名字/类型）';
      }
      if (target == null) return lockedText;

      const targetKey = String(target.id ?? '');
      const name = target.name ?? targetKey;
      // 寻路未就绪/粘滞失败：明确拒绝攻击，不退回宽松默认配置。
      if (!nav.ensureReady()) {
        return `${lockedText}；${navigationUnavailableReceipt(nav, bot, '不能使用默认寻路配置')}`;
      }
      if (context.signal.aborted) return `打 ${name}#${targetKey} 被打断`;

      // 先换持续输出最高的近战物品（剑/斧/镐；不如空手的不换）。
      // 共享查找覆盖 inv:5–45（含副手）：副手里的剑也能被换上。
      combatDebug('target', name, 'type', target.type ?? '?', 'held', bot.heldItem?.name ?? '空手');
      const carryable = inventoryItems(bot);
      const best = pickWeapon(carryable, bot.registry);
      if (best != null && bot.heldItem?.name !== best) {
        const item = carryable.find((entry: any) => entry.name === best);
        if (item != null) {
          // 换手也可能 await 插件/窗口：同样接取消信号，别让 abort 卡在换武器上。
          await abortable(Promise.resolve(bot.equip(item, 'hand')), context).catch(() => undefined);
        }
      }
      if (context.signal.aborted) return `打 ${name}#${targetKey} 被打断`;
      combatDebug('weapon', best ?? '空手', 'held', bot.heldItem?.name ?? '空手');

      let hits = 0;
      let killed = false;
      const onHurt = (entity: any, source?: any): void => {
        if (entity?.id !== target.id) return;
        // mineflayer 1.20+ 的 entityHurt(entity, source) 附带伤害来源实体：有来源且不是
        // 自己时不计入我方命中（旧/假事件不带 source 时无法区分，保留计数以免丢命中）。
        if (source != null && source !== bot.entity && (bot.entity?.id == null || source.id !== bot.entity.id)) {
          return;
        }
        hits += 1;
        combatDebug('attack hit', 'target', `${name}#${targetKey}`, 'hits', hits);
      };
      const onDead = (entity: any): void => {
        if (entity?.id === target.id) killed = true;
      };
      const listenersAttached = typeof (bot as any).on === 'function';
      if (listenersAttached) {
        (bot as any).on('entityHurt', onHurt);
        (bot as any).on('entityDead', onDead);
      }

      let followController: AbortController | null = null;
      let followGoalKey: string | null = null;
      let followState: 'idle' | 'moving' | 'arrived' = 'idle';
      let followFailure: unknown = null;
      let blockingExplosion = false;
      let lastTickLog = 0;
      let nextAttackAt = 0;
      const goalKey = (pos: { x: number; y: number; z: number }): string =>
        `${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`;

      const cancelFollow = (): void => {
        if (followController != null) {
          followController.abort();
          followController = null;
        }
        followGoalKey = null;
        followState = 'idle';
      };

      const startFollow = (current: any): void => {
        cancelFollow();
        followFailure = null;
        const controller = new AbortController();
        const moveSignal = AbortSignal.any([context.signal, controller.signal]);
        followController = controller;
        followState = 'moving';
        followGoalKey = goalKey(current.position);
        const moveContext: ActionContext = { ...context, signal: moveSignal };
        const position = current.position;
        void nav.goto(navTargets.near(position.x, position.y, position.z, MELEE_FOLLOW_RANGE), moveContext, {}).then(
          () => {
            if (followController === controller) {
              followController = null;
              followState = 'arrived';
              // 保留 followGoalKey：同一格到达后不重复下发目标，等目标跨格或拉远再重设。
            }
          },
          (error: unknown) => {
            if (followController === controller) {
              followController = null;
              followGoalKey = null;
              followState = 'idle';
            }
            if (controller.signal.aborted || context.signal.aborted) return;
            followFailure = error;
          },
        );
      };

      let lost = false;
      let lostReason = '';
      let failure: unknown = null;
      // 攻击循环的收口：目标死亡（entityDead 或 health≤0）、目标丢失/超出视野、取消/Stop、
      // 掉血中止（HealthDrop）、寻路失败/寻路不可用、客户端错误。目标无敌或服务端持续拒绝
      // 伤害属于“无进展”，只由外部 Stop/取消收口——不发明隐藏时长或挥击次数上限（AGENTS.md）。
      try {
        while (!context.signal.aborted) {
          if (killed) break;
          const current = (bot.entities as any)?.[targetKey] ?? null;
          if (current == null || current.isValid === false) {
            lost = true;
            lostReason = '目标已丢失（不在实体表或已失效）';
            break;
          }
          const health = Number(current.health);
          if (Number.isFinite(health) && health <= 0) {
            killed = true;
            break;
          }
          const targetPos = finitePosition(current.position);
          const selfPos = finitePosition(bot.entity?.position);
          if (targetPos == null || selfPos == null) {
            lost = true;
            lostReason = '读不到自己或目标的位置，无法确认距离';
            break;
          }
          const dist = Math.hypot(selfPos.x - targetPos.x, selfPos.y - targetPos.y, selfPos.z - targetPos.z);
          if (dist > MELEE_VIEW_DISTANCE) {
            lost = true;
            lostReason = `目标已丢失（跑出 ${MELEE_VIEW_DISTANCE} 格视野，距离 ${dist.toFixed(1)} 格）`;
            break;
          }

          // 苦力怕引爆：副手有盾就停移动、看向它、举盾；metadata[16] 不再是 1 或目标消失即恢复（状态驱动）。
          if (creeperIgnited(current) && hasOffhandShield(bot)) {
            if (!blockingExplosion) {
              blockingExplosion = true;
              combatDebug('creeper ignite: blocking with shield');
              cancelFollow();
              nav.stop();
              try {
                if (typeof bot.lookAt === 'function') {
                  await abortable(
                    Promise.resolve(bot.lookAt(new Vec3(targetPos.x, targetPos.y + 1, targetPos.z), true)),
                    context,
                  );
                }
                bot.activateItem?.(true);
              } catch {
                // 举盾/看向失败不掩盖状态：下一轮仍按引爆状态等待。
              }
            }
            await sleepOrAbort(MELEE_POLL_MS, context.signal);
            continue;
          }
          if (blockingExplosion) {
            blockingExplosion = false;
            combatDebug('creeper ignite ended: lowering shield');
            try {
              bot.deactivateItem?.();
            } catch {
              // 放下盾失败不影响继续战斗。
            }
          }

          // 持续跟随到实际可达的站位（≤2.5 格）再停移动原地攻击；进入 3.5 格攻击边界时
          // 不提前停步（服务端实际攻击距离约 3.0 格，停在 3.0–3.5 会打不到）。目标跨格或
          // 被击退变远时按真实状态重设目标；同一格移动中不每 tick 重发目标。
          const currentKey = goalKey(targetPos);
          if (dist <= MELEE_STOP_DISTANCE) {
            if (followState !== 'idle' || followController != null) {
              cancelFollow();
              nav.stop();
            }
          } else {
            const keyChanged = followGoalKey != null && followGoalKey !== currentKey;
            const needFollow =
              followFailure == null &&
              (followState === 'idle' ||
                (followState === 'moving' && keyChanged) ||
                (followState === 'arrived' && (keyChanged || dist > MELEE_ATTACK_RANGE)));
            if (needFollow) startFollow(current);
          }
          if (followFailure != null) {
            failure = followFailure;
            followFailure = null;
            break;
          }

          const now = Date.now();
          if (now - lastTickLog >= 1_000) {
            lastTickLog = now;
            combatDebug(
              'attack tick',
              'health',
              Number.isFinite(health) ? health : '?',
              'hits',
              hits,
              'dist',
              dist.toFixed(2),
              'nextInMs',
              Math.max(0, nextAttackAt - now),
            );
          }

          if (dist <= MELEE_ATTACK_RANGE && now >= nextAttackAt) {
            // 判定在动作时刻：看向/挥击前再核对实体仍在、仍有生命、仍在攻击距离内。
            const latest = (bot.entities as any)?.[targetKey] ?? null;
            if (killed) break;
            if (latest == null || latest.isValid === false) {
              lost = true;
              lostReason = '目标已丢失（不在实体表或已失效）';
              break;
            }
            const latestHealth = Number(latest.health);
            if (Number.isFinite(latestHealth) && latestHealth <= 0) {
              killed = true;
              break;
            }
            const latestTargetPos = finitePosition(latest.position);
            const latestSelfPos = finitePosition(bot.entity?.position);
            if (latestTargetPos == null || latestSelfPos == null) {
              lost = true;
              lostReason = '读不到自己或目标的位置，无法确认距离';
              break;
            }
            const latestDist = Math.hypot(
              latestSelfPos.x - latestTargetPos.x,
              latestSelfPos.y - latestTargetPos.y,
              latestSelfPos.z - latestTargetPos.z,
            );
            if (latestDist <= MELEE_ATTACK_RANGE) {
              if (typeof bot.attack !== 'function') {
                failure = new Error('客户端没有 attack 方法');
                break;
              }
              const heightRaw = Number(latest.height);
              const height = Number.isFinite(heightRaw) ? heightRaw : 0;
              try {
                if (typeof bot.lookAt === 'function') {
                  await abortable(
                    Promise.resolve(
                      bot.lookAt(new Vec3(latestTargetPos.x, latestTargetPos.y + height, latestTargetPos.z), true),
                    ),
                    context,
                  );
                }
                if (!context.signal.aborted) {
                  // 正常 bot.attack 返回同步 undefined；假/真 bot 若返回永不 settle 的 Promise，
                  // abortable 会在 Stop 时立即收口，避免攻击循环卡死。
                  await abortable(Promise.resolve(bot.attack(latest)), context);
                  combatDebug(
                    'attack swing',
                    'target',
                    `${name}#${targetKey}`,
                    'dist',
                    latestDist.toFixed(2),
                    'hits',
                    hits,
                  );
                  nextAttackAt = Date.now() + meleeCooldownMs(bot);
                }
              } catch (error: unknown) {
                if (context.signal.aborted || isAbortedError(error)) break;
                failure = error;
                break;
              }
            }
          }
          await sleepOrAbort(MELEE_POLL_MS, context.signal);
        }
      } finally {
        cancelFollow();
        if (blockingExplosion) {
          blockingExplosion = false;
          try {
            bot.deactivateItem?.();
          } catch {
            // 清理阶段放下盾失败不抛出。
          }
        }
        // 无论完成、失败、取消还是被抢占，先停掉追击移动再返回。
        nav.stop();
        if (listenersAttached && typeof (bot as any).removeListener === 'function') {
          (bot as any).removeListener('entityHurt', onHurt);
          (bot as any).removeListener('entityDead', onDead);
        }
      }

      if (context.signal.aborted) return `打 ${name}#${targetKey} 被打断`;
      if (failure != null) {
        if (isHealthDrop(failure)) {
          return `${lockedText}；中止攻击：${errorText(failure)}，已停手。`;
        }
        const failureText = errorText(failure);
        if (isNavigationUnavailable(failure)) {
          return `${lockedText}；寻路不可用：${failureText.replace(/^寻路不可用：/, '')}`;
        }
        return `${lockedText}；打 ${name}#${targetKey} 失败：${failureText}（命中 ${hits} 次）`;
      }
      if (lost) {
        return `${lockedText}；打 ${name}#${targetKey} 期间${lostReason}，无法确认是否死亡（命中 ${hits} 次）。`;
      }
      if (!killed) {
        // 循环只会在取消/丢失/失败/死亡时退出；走到这里说明状态异常，如实报告不冒充击杀。
        return `${lockedText}；打 ${name}#${targetKey} 的循环意外结束，无法确认是否死亡（命中 ${hits} 次）。`;
      }
      // 击杀后局部拾取：调用方显式策略（原局部拾取既有行为，不依赖 pickupDrops 核心默认值）。
      const picked = await pickup(context, {
        radius: 8,
        budgetMs: 5_000,
        maxItems: 8,
        range: 0.8,
        waitMs: 800,
        gotoTimeoutMs: 8_000,
      });
      return `${lockedText}；打死了 ${name}#${targetKey}（命中 ${hits} 次）${picked > 0 ? `，捡了 ${picked} 处掉落物` : ''}`;
    },

    useEntity: async (args, context) => {
      const rawId = Number(args.entityId);
      let target: any | null = null;
      let lockedText = '';
      if (Number.isFinite(rawId)) {
        target = bot.entities[rawId] ?? null;
        lockedText = target == null ? `看不到实体 #${rawId}` : `锁定实体 #${rawId} ${target.name ?? ''}`;
      } else if (typeof args.target === 'string' && args.target.trim() !== '') {
        const resolved = resolveEntityTarget(bot, args.target, typeof args.type === 'string' ? args.type : undefined);
        target = resolved.entity;
        lockedText = resolved.message;
      } else {
        return 'useEntity 需要 entityId，或者 target（实体名字/类型）';
      }
      if (target == null) return lockedText;
      if (target === bot.entity) return '不能对自己用 useEntity';
      const distance = positionDistance(bot.entity?.position, target.position);
      if (distance == null) {
        return `${lockedText}；读不到自己或目标的位置，无法确认距离在 4.5 格内，未使用。`;
      }
      if (distance > 4.5) {
        return `${lockedText}；太远了够不着（要到旁边 4 格内）`;
      }
      try {
        await abortable(bot.activateEntity(target), context);
      } catch (error: unknown) {
        if (context.signal.aborted) return `${lockedText}；右键被打断了`;
        return `${lockedText}；右键失败：${errorText(error)}`;
      }
      return `${lockedText}；右键了 ${target.name ?? '实体'}${target.id == null ? '' : `#${target.id}`}（手上 ${bot.heldItem?.name ?? '空手'}）`;
    },

    moveItem: async (args, context) => {
      // 地址解析与 op 校验都在第一次修改之前；两个地址必须属于同一个窗口上下文。
      const fromParse = parseSlotAddress(args.from);
      if (!fromParse.ok) return fromParse.message;
      const toParse = parseSlotAddress(args.to);
      if (!toParse.ok) return toParse.message;
      const from = fromParse.address;
      const to = toParse.address;
      const op = String(args.op ?? '');
      if (op !== 'move' && op !== 'swap') return 'moveItem 的 op 只能是 move / swap';
      // 源与目标是同一格：move 是自己等回读空转、swap 是无意义 no-op——开窗之前拒绝。
      if (from.raw === to.raw) {
        return `from 与 to 是同一个槽位（${from.raw}）：${op === 'move' ? '移动' : '交换'}需要两个不同槽位；未做任何修改。`;
      }
      const scopes = new Set([from.scope, to.scope]);
      if (scopes.has('container') && scopes.has('furnace')) {
        return '一次操作不能跨容器和熔炉，请经背包中转。';
      }
      const kind = scopes.has('container') ? 'container' : scopes.has('furnace') ? 'furnace' : 'player';
      const opened = await openWindowContext(bot, kind, [from, to], args.coords, context);
      if (!opened.ok) return opened.message;
      const { ctx, close } = opened;
      // 跨窗口回执写明实际使用的方块类型与坐标（spec §6.1）：coords 缺省取最近、
      // 或双箱经一半打开时，模型要知道操作的是哪座方块。玩家背包窗口没有方块。
      const where =
        ctx.kind !== 'player' && ctx.block != null
          ? `${ctx.block.name} @(${ctx.block.position.x},${ctx.block.position.y},${ctx.block.position.z})`
          : null;
      const report = (text: string): string => (where == null ? text : `${where}：${text}`);
      try {
        const fromIdentity = readSlotIdentity(ctx, from);
        const toIdentity = readSlotIdentity(ctx, to);
        // 快照守卫只约束模型来源的动作：反射/目标型直接读当前槽位。
        if (context.origin !== 'reflex') {
          for (const [address, identity] of [
            [from, fromIdentity],
            [to, toIdentity],
          ] as const) {
            const scopeKey = address.scope === 'inv' ? INV_SCOPE_KEY : ctx.scopeKey;
            const rejection = guardObserved(observations, scopeKey, address.raw, identity);
            if (rejection != null) return report(rejection);
          }
        }
        // count 缺省 null（整叠/尽量合并）；非法值由 planMove/validateSwap 在执行前拒绝。
        const count = args.count == null ? null : Number(args.count);
        if (op === 'move') {
          if (fromIdentity == null) return report(`源槽 ${from.raw} 是空的，无法移动。`);
          const maxStack = readStackSize(ctx, from);
          if (maxStack == null) {
            return report(`读不到源槽 ${from.raw} 中 ${fromIdentity.name} 的堆叠上限，无法确认容量；未移动任何物品。`);
          }
          const plan = planMove(fromIdentity, toIdentity, count, maxStack, from.raw, to.raw);
          if (!plan.ok) return report(plan.message);
          // 回读超时取 deps.timeoutMs 原值：生产未注入 → undefined → window_ops 的 5 秒兜底；
          // 测试注入小值加快失败路径。不能传解析后的 timeoutMs（默认 120 秒）——
          // 回读不符会让身体锁挂着容器窗口空转两分钟。swap 调用同此。
          const result = await moveInWindow(
            bot,
            ctx,
            from,
            to,
            plan.moved,
            plan.expectedFrom,
            plan.expectedTo,
            context,
            deps.timeoutMs,
          );
          if (!result.ok) return report(result.message);
          recordWindowObservations(observations, ctx);
          const leftover = count == null && result.fromAfter != null ? '（目标装不下，剩余留在源槽）' : '';
          return report(
            `从 ${from.raw} 移动 ${result.moved} 个到 ${to.raw}${leftover}；${from.raw} 现在是 ${describeSlotItem(result.fromAfter)}，${to.raw} 现在是 ${describeSlotItem(result.toAfter)}。`,
          );
        }
        const validation = validateSwap(fromIdentity, toIdentity, count);
        if (!validation.ok) return report(validation.message);
        const result = await swapInWindow(bot, ctx, from, to, toIdentity, fromIdentity, context, deps.timeoutMs);
        if (!result.ok) return report(result.message);
        recordWindowObservations(observations, ctx);
        return report(
          `交换 ${from.raw} ↔ ${to.raw}；${from.raw} 现在是 ${describeSlotItem(result.aAfter)}，${to.raw} 现在是 ${describeSlotItem(result.bAfter)}。`,
        );
      } finally {
        close();
      }
    },

    /**
     * 只读查看单槽物品的附加详情：解析地址 → 按地址作用域开窗口上下文（玩家/容器/熔炉）→
     * 读原始物品与身份 → 只记录这一格的观察 → finally 关窗。不修改槽位、不自动放置方块、
     * 不登记 resume；取消/开窗超时沿用 openWindowContext 的回执，失败路径不写观察记录。
     * 详情完整输出不截断；无详情时明确说"没有更多附加详情"。
     */
    inspectItem: async (args, context) => {
      // 地址解析在开任何窗口之前：非法引用不开窗，也绝不映射出错误的槽位号。
      const parsed = parseSlotAddress(args.slot);
      if (!parsed.ok) return parsed.message;
      const address = parsed.address;
      const kind = address.scope === 'inv' ? 'player' : address.scope;
      const opened = await openWindowContext(bot, kind, [address], args.coords, context);
      if (!opened.ok) return opened.message;
      const { ctx, close } = opened;
      try {
        const raw = readRawSlot(ctx, address);
        const identity = readSlotIdentity(ctx, address);
        const scopeKey = address.scope === 'inv' ? INV_SCOPE_KEY : ctx.scopeKey;
        // 跨窗口回执写明实际方块与坐标（与 moveItem 一致）；玩家背包窗口没有方块。
        const where =
          ctx.kind !== 'player' && ctx.block != null
            ? `${ctx.block.name} @(${ctx.block.position.x},${ctx.block.position.y},${ctx.block.position.z})：`
            : '';
        if (raw == null) {
          // 确认为空槽：记录 null 观察（观察到是空槽），模型之后可以安全引用这一格。
          observations.record(scopeKey, address.raw, null);
          return `${where}${address.raw}=空`;
        }
        if (identity == null) {
          // 名称读不到：这一格不可读——不写观察记录（不可读不等于空槽）。
          return `${where}${address.raw} 的物品无法读取（名称读不到）。`;
        }
        const details = readItemDetails(raw, bot.registry);
        // 只刷新这一格的观察：同窗口其他槽位不刷新（模型没有看到它们，守卫保持严格）。
        observations.record(scopeKey, address.raw, identity);
        const lines = [`${where}${address.raw}=${describeSlotItem(identity)}`];
        if (details.length > 0) lines.push(...details);
        else lines.push('没有更多附加详情。');
        return lines.join('\n');
      } finally {
        close();
      }
    },

    inventory: async (args, context) => {
      const op = String(args.op ?? '');
      if (op !== 'equip' && op !== 'consume' && op !== 'discard') {
        return `不认识的背包操作：${op}（能用的有 equip / consume / discard）`;
      }
      // count 只有 discard 用：equip/consume 是整格操作，给了 count 必须显式拒绝，
      // 不能静默忽略——否则模型以为按数量生效了。
      if (op !== 'discard' && args.count != null) {
        return `${op} 不接受 count：只有 discard 支持按数量丢弃，收到 ${JSON.stringify(args.count)}。`;
      }
      // 先关掉可能开着的容器窗口，否则点的是容器槽位而不是背包。
      closeContainer(bot);

      // 物品引用统一为槽位地址：只接受 inv:5–45；容器/熔炉槽位引导到对应工具。
      const parsed = parseSlotAddress(args.slot);
      if (!parsed.ok) return parsed.message;
      if (parsed.address.scope !== 'inv') {
        return `inventory 只操作玩家背包槽位（inv:5–inv:45），收到 ${parsed.address.raw}；容器与熔炉槽位请用 moveItem / container / furnace 工具。`;
      }
      const slot = parsed.address.index as number;
      const raw = parsed.address.raw;
      const rawSlot = bot.inventory.slots[slot] ?? null;
      // 快照守卫只约束模型来源的动作：反射/目标型直接读当前槽位。
      // 守卫先于空槽判定（spec 6.3「所有操作先通过快照守卫校验源槽」）：
      // 观察后变空报「已变化」、未观察的空槽报「还没有观察过」；
      // 只有观察到就是空的槽位才放行到「是空的」回执。readItemIdentity(null) 为 null，空槽同样参与指纹比对。
      if (context.origin !== 'reflex') {
        const rejection = guardObserved(observations, INV_SCOPE_KEY, raw, readItemIdentity(rawSlot, bot.registry));
        if (rejection != null) return rejection;
      }
      if (rawSlot == null) return `槽位 ${raw} 是空的。`;
      try {
        if (op === 'equip') {
          const part = bodyPartForItem(String(rawSlot.name));
          if (part === 'hand' && Number(bot.heldItem?.slot) === slot) {
            return `${raw} ${rawSlot.name} 已经拿在手上，不用再换`;
          }
          await bot.equip(rawSlot, part);
          const where =
            part === 'head'
              ? '头上'
              : part === 'torso'
                ? '身上'
                : part === 'legs'
                  ? '腿上'
                  : part === 'feet'
                    ? '脚上'
                    : part === 'off-hand'
                      ? '副手'
                      : '手上';
          recordPlayerObservations(bot, observations);
          return `把 ${raw} ${rawSlot.name} 装备到了${where}`;
        }
        if (op === 'consume') {
          // 不能吃的东西直接拒绝：对非食物调用 bot.consume() 会一直等到超时。
          if (!isFood(String(rawSlot.name))) {
            const edible = (inventoryItems(bot) as Array<{ name?: string; slot?: number }>)
              .filter((entry) => isFood(String(entry?.name ?? '')))
              .map((entry) => `inv:${entry.slot} ${normalizeItemName(entry.name)}`);
            noteGuard('non-food', `inventory consume ${raw} ${rawSlot.name} 不是食物，拒绝`);
            return `${raw} ${rawSlot.name} 不能直接吃${
              edible.length === 0 ? '；背包里也没有能直接吃的食物' : `；能直接吃的是：${edible.join('、')}`
            }`;
          }
          await bot.equip(rawSlot, 'hand');
          await abortable(bot.consume(), context);
          recordPlayerObservations(bot, observations);
          return `吃/喝了 ${raw} ${rawSlot.name}`;
        }
        // discard：默认整叠；给了 count 就显式校验 1..have，越界在执行前报错、不静默截断。
        const rawCount = rawSlot.count;
        const have = Number(rawCount);
        if (typeof rawCount !== 'number' || !Number.isInteger(have) || have < 1) {
          return `${raw} ${rawSlot.name} 的数量读不到或无效（${String(rawCount)}），无法确定能丢几个；未丢弃。`;
        }
        let wanted = have;
        if (args.count != null) {
          const count = Number(args.count);
          if (!Number.isInteger(count) || count < 1) return `count 必须是正整数，收到 ${count}。`;
          if (count > have) return `槽位 ${raw} 只有 ${have} 个，最多丢 ${have} 个。`;
          wanted = count;
        }
        if (wanted >= have) {
          // 丢弃前记录现有 item 实体快照；丢出后只按新出现的真实实体身份免疫，不按位置/时间窗忽略附近掉落。
          const discardWatch = watchDiscardedItems(bot, context.signal);
          try {
            await abortable(bot.tossStack(rawSlot), context);
          } catch (error: unknown) {
            discardWatch.cancel();
            throw error;
          }
          // 整叠丢出 1 个 item 实体；服务端生成可能异步晚于 tossStack 回包，由观察器继续按身份标记。
          discardWatch.commit(1);
          recordPlayerObservations(bot, observations);
          return `丢掉了 ${raw} ${rawSlot.name}×${have}`;
        }
        if (typeof bot.clickWindow !== 'function') {
          return `${raw} ${rawSlot.name} 有 ${have} 个，这个客户端不支持只丢 ${wanted} 个；整叠没动`;
        }
        // 部分丢弃每次点击丢 1 个，预期新出现 wanted 个 item 实体（可能同步或异步生成）。
        const discardWatch = watchDiscardedItems(bot, context.signal);
        try {
          await abortable(
            (async () => {
              await bot.clickWindow(slot, 0, 0);
              for (let i = 0; i < wanted; i += 1) await bot.clickWindow(-999, 1, 0);
              await bot.clickWindow(slot, 0, 0);
            })(),
            context,
          );
        } catch (error: unknown) {
          discardWatch.cancel();
          throw error;
        }
        discardWatch.commit(wanted);
        recordPlayerObservations(bot, observations);
        return `从 ${raw} 丢了 ${wanted} 个 ${rawSlot.name}（原来 ${have} 个）`;
      } catch (error: unknown) {
        if (context.signal.aborted) return `${op} ${raw} ${rawSlot.name} 被中断了`;
        return `${op} ${raw} ${rawSlot.name} 失败：${errorText(error)}`;
      }
    },

    BuildNetherPortal: async (args, context) => buildNetherPortal(bot, context, Number(args.radius ?? 8)),
    FindFortress: async (args, context) => findFortress(bot, context, args),
    TradeWithPiglin: async (args, context) => trade(context, args),
  };
  // 有序停机的清理钩子：只有"会把东西留在外部世界"的动作需要它。
  prims.furnace.stop = (context, checkpoint) =>
    cleanFurnaceOnStop(bot, context, checkpoint, deps.timeoutMs, observations);
  // 续做钩子：只有登记了的动作会被自动续做（没登记 = 抢占后不续）。
  prims.goTo.resume = (args, context) => prims.goTo(args, context);
  prims.collectBlock.resume = (args, context, checkpoint) =>
    collectBlockRun(args, context, Number((checkpoint as { got?: number } | null)?.got ?? 0));
  prims.furnace.resume = async (args, context, checkpoint) => {
    const op = String(args.op ?? '');
    // 烧炼按检查点与炉子现场继续；read 不写检查点，被抢占就重读；put/take 已不存在。
    if (op === 'smelt') return smeltInFurnace(args, context, checkpoint);
    return prims.furnace(args, context);
  };
  prims.useBlock.resume = (args, context) => prims.useBlock(args, context);
  prims.placeHere.resume = (args, context, checkpoint) =>
    placeHereRun(args, context, (checkpoint as PlaceHereCheckpoint | null) ?? null);
  prims.mineBlock.resume = async (args, context) => {
    const position = new Vec3(Number(args.x), Number(args.y), Number(args.z));
    const block = bot.blockAt(position);
    if (block != null && block.name === 'air') {
      return `续做确认：(${position.x},${position.y},${position.z}) 已经是空气，上次已经挖掉了`;
    }
    return prims.mineBlock(args, context);
  };
  prims.attack.resume = async (args, context) => {
    const key = args.entityId == null ? '' : String(args.entityId);
    const entity = key === '' ? null : (bot.entities as Record<string, unknown> | undefined)?.[key];
    if (key !== '' && (entity == null || (entity as { isValid?: unknown }).isValid === false)) {
      return `打 #${key} 未继续：现在看不到目标 #${key}（暂时不可见或已丢失），无法确认是否死亡；请重新观察后再决定是否继续攻击。`;
    }
    return prims.attack(args, context);
  };
  // 目标已经是我们要放的方块时续做确认成功；否则按检查点核对主手槽后继续放置。
  prims.placeBlock.resume = (args, context, checkpoint) =>
    placeBlockRun(args, context, (checkpoint as PlaceBlockCheckpoint | null) ?? null);
  // 三个脚本的断点续做与有序停机：现场在世界里，resume 先读世界再继续。
  prims.BuildNetherPortal.resume = (args, context, checkpoint) =>
    buildNetherPortal(bot, context, Number(args.radius ?? 8), checkpoint as PortalCheckpoint);
  prims.BuildNetherPortal.stop = (context, checkpoint) =>
    stopNetherPortal(bot, checkpoint as PortalCheckpoint, context);
  prims.FindFortress.resume = (args, context, checkpoint) =>
    findFortress(bot, context, args, checkpoint as FortressCheckpoint);
  prims.FindFortress.stop = (_context, checkpoint) => stopFindFortress(bot, checkpoint as FortressCheckpoint);
  prims.TradeWithPiglin.resume = (args, context, checkpoint) => trade(context, args, checkpoint as TradeCheckpoint);
  prims.TradeWithPiglin.stop = (_context, checkpoint) => stopTradeWithPiglin(bot, checkpoint as TradeCheckpoint);
  return prims;
}
