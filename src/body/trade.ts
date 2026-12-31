/**
 * TradeWithPiglin：重复“手持金锭 → 右键猪灵 → 等掉落 → 拾取”，直到目标数量或金锭耗尽。
 *
 * 只做以物易物，不攻击猪灵、不开猪灵旁边的容器、不挖金矿。
 * 目标物品先过 resolveItem 校验：给了空名/未知名就直接报错，不静默回退默认值；
 * args.item 与 checkpoint.target 都没有才用默认目标。
 * 前置必须有一件金装备，否则猪灵会敌对；没有就尝试从背包装备，仍没有就拒绝。
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { withAbort, type ActionContext } from '../shared/body.ts';
import { finitePosition, readHealth } from '../shared/live_state.ts';
import {
  countInventoryByName,
  findInventoryItemByName,
  inventoryItems,
  normalizeItemName,
  resolveItem,
} from './items.ts';
import { navigatorFor } from './navigator.ts';
import { pickupDrops } from './pickup.ts';
import type { ThreatTracker } from './threat.ts';

export interface TradeCheckpoint {
  readonly barters?: number;
  readonly got?: number;
  readonly goldLeft?: number;
  readonly target?: string;
  readonly count?: number;
}

export interface TradeOptions {
  /** 共享威胁跟踪器：交易中拾取沿用身体同一条扫描/宽限状态；不给时拾取自建。 */
  readonly threatTracker?: ThreatTracker;
}

const DEFAULT_TARGET = 'ender_pearl';
const DEFAULT_RADIUS = 16;
const MIN_RADIUS = 2;
const MAX_RADIUS = 32;
/** 猪灵端详金锭约 6 秒（120 tick）。 */
const BARTER_TICKS = 120;
/** 端详后最多再等约 2 秒（10 次 × 4 tick = 40 tick）确认掉落物出现。 */
const DROP_WAIT_ATTEMPTS = 10;
const DROP_WAIT_TICKS = 4;
/**
 * 交易掉落的确认与统一拾取半径（格）：原共享拾取半径 8 的既有行为，作为 trade 自己的显式契约。
 * dropNear 确认掉落与 pickupDrops 拾取共用同一半径。
 */
const TRADE_DROP_RADIUS = 8;
/**
 * 交易掉落的统一拾取参数：单次最多 4 件、预算 5 秒（文档 NETHER 契约）；
 * range / waitMs / gotoTimeoutMs 沿用统一拾取核心原默认值（0.8 格、800ms、8 秒），
 * 现在显式写在 trade 调用方，不依赖 pickupDrops 核心默认值。
 */
const PICKUP_BUDGET_MS = 5_000;
const PICKUP_MAX_ITEMS = 4;
const PICKUP_RANGE = 0.8;
const PICKUP_WAIT_MS = 800;
const PICKUP_GOTO_TIMEOUT_MS = 8_000;
/** 自身血量相对开始时下降达到 4 点就停手报信。 */
const HEALTH_DROP_STOP = 4;
/** minecraft-data 1.21.4 的 piglin metadataKeys[17] === 'baby'。 */
const PIGLIN_BABY_METADATA_INDEX = 17;

function received(value: unknown): string {
  return typeof value === 'string' ? JSON.stringify(value) : String(value);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 动作已经启动后 signal 可能恰好同步取消：withAbort 在调用时发现已取消会直接拒绝，
 * 不再接管 work 的拒绝；这里先挂上处理器，避免那个被取消取代的拒绝变成未处理拒绝。
 */
function handledWork<T>(work: T | Promise<T>): Promise<T> {
  const promise = Promise.resolve(work);
  promise.catch(() => {
    // 真实错误在未取消时仍由 withAbort 的 await 侧原样抛出；这里只防止取消竞态产生孤立拒绝。
  });
  return promise;
}

const waitTicks = async (bot: any, ticks: number, signal: AbortSignal): Promise<void> => {
  // 先检查取消信号再调用 waitForTicks：已取消时不能启动新的等待。
  if (signal.aborted) throw new Error('aborted');
  // 以游戏刻状态为准，不做墙钟 sleep 回退；异常如实抛给主流程报告。
  await withAbort(handledWork(bot.waitForTicks(ticks)), signal);
};

function isGoldArmor(name: string): boolean {
  return /^golden_(helmet|chestplate|leggings|boots)$/.test(name);
}

function armorSlotFor(name: string): 'head' | 'torso' | 'legs' | 'feet' | null {
  if (name.endsWith('_helmet')) return 'head';
  if (name.endsWith('_chestplate')) return 'torso';
  if (name.endsWith('_leggings')) return 'legs';
  if (name.endsWith('_boots')) return 'feet';
  return null;
}

function equippedGoldArmor(bot: any): boolean {
  const slots = bot.inventory?.slots;
  if (!Array.isArray(slots)) throw new Error('读不到背包槽位，无法确认是否穿着金装备');
  return slots.slice(5, 9).some((item: { name?: string } | null) => isGoldArmor(normalizeItemName(item?.name)));
}

type GoldArmorResult = { ok: true } | { ok: false; aborted?: true; message: string };

async function ensureGoldArmor(bot: any, signal: AbortSignal): Promise<GoldArmorResult> {
  if (equippedGoldArmor(bot)) return { ok: true };
  const armor = inventoryItems(bot).find((item) => isGoldArmor(normalizeItemName(item?.name))) ?? null;
  if (armor == null) return { ok: false, message: '没有金装备：猪灵会敌对。' };
  const slot = armorSlotFor(normalizeItemName(armor.name));
  if (slot == null) {
    return { ok: false, message: `无法判断金装备 ${normalizeItemName(armor.name)} 的护甲槽` };
  }
  if (signal.aborted) return { ok: false, aborted: true, message: '被打断' };
  try {
    await withAbort(handledWork(bot.equip(armor, slot)), signal);
  } catch (error: unknown) {
    if (signal.aborted) return { ok: false, aborted: true, message: '被打断' };
    return { ok: false, message: `装备金装备失败：${errorText(error)}` };
  }
  if (signal.aborted) return { ok: false, aborted: true, message: '被打断' };
  if (!equippedGoldArmor(bot)) {
    return { ok: false, message: '装备金装备后身上仍未检测到金装备' };
  }
  return { ok: true };
}

interface PiglinHit {
  entity: any;
  distance: number;
}

interface PiglinSearch {
  hit: PiglinHit | null;
  unknownBaby: number;
}

/**
 * 读取猪灵的 baby 元数据标记；true=幼年，false=成年，读不到/非法返回 null（未知，不猜）。
 * 1.21.4 的 piglin 身高恒为 1.95，不能用身高判断幼年。
 */
function piglinBabyFlag(bot: any, entity: any): boolean | null {
  let metadata: unknown;
  try {
    metadata = entity?.metadata;
  } catch {
    return null;
  }
  if (metadata == null || typeof metadata !== 'object') return null;
  const metadataKeys = bot.registry?.entitiesByName?.piglin?.metadataKeys;
  const keyIndex = Array.isArray(metadataKeys) ? metadataKeys.indexOf('baby') : -1;
  const index = keyIndex >= 0 ? keyIndex : PIGLIN_BABY_METADATA_INDEX;
  let value: unknown;
  try {
    value = (metadata as Record<number, unknown>)[index];
  } catch {
    return null;
  }
  if (value === true || value === 1) return true;
  if (value === false || value === 0) return false;
  return null;
}

function findPiglin(self: { x: number; y: number; z: number }, bot: any, radius: number): PiglinSearch {
  let unknownBaby = 0;
  const hits: PiglinHit[] = [];
  for (const entity of Object.values(bot.entities ?? {}) as any[]) {
    if (entity?.name !== 'piglin' || entity.isValid === false) continue;
    const position = finitePosition(entity.position);
    if (position == null) continue;
    const distance = Math.hypot(position.x - self.x, position.y - self.y, position.z - self.z);
    if (distance > radius) continue;
    const baby = piglinBabyFlag(bot, entity);
    if (baby == null) {
      // baby 标记读不到就无法判断是否成年：不当成年，单独记下交给回执说明。
      unknownBaby += 1;
      continue;
    }
    // 幼年猪灵只收金锭不交易：跳过。
    if (baby) continue;
    hits.push({ entity, distance });
  }
  hits.sort((a, b) => a.distance - b.distance);
  return { hit: hits[0] ?? null, unknownBaby };
}

function targetCount(bot: any, target: string): number {
  return countInventoryByName(bot, [target]);
}

function goldCount(bot: any): number {
  return countInventoryByName(bot, ['gold_ingot']);
}

function readCounts(bot: any, target: string): { got: number; goldLeft: number } | null {
  try {
    return { got: targetCount(bot, target), goldLeft: goldCount(bot) };
  } catch {
    // 背包读不到时返回 null，由调用方保留最近一次确认的计数并如实说明。
    return null;
  }
}

function interruptedReceipt(
  bot: any,
  target: string,
  barters: number,
  lastGot: number | null,
  lastGold: number | null,
): string {
  const counts = readCounts(bot, target);
  const got = counts?.got ?? lastGot;
  const goldLeft = counts?.goldLeft ?? lastGold;
  return `TradeWithPiglin 被打断了：已交易 ${barters} 次，拿到 ${got ?? '未知'} 个 ${target}，剩 ${goldLeft ?? '未知'} 金锭`;
}

interface DropProbe {
  found: boolean;
  unreadable: number;
}

/**
 * 在猪灵附近找掉落物。单个掉落物坐标读不到时跳过继续找可读目标，不整体抛错；
 * 全都没找到时把不可读数量带回去，供调用方如实说明（不当作已确认）。
 */
function dropNear(bot: any, position: { x: number; y: number; z: number }, radius: number): DropProbe {
  let unreadable = 0;
  for (const entity of Object.values(bot.entities ?? {}) as any[]) {
    if (entity?.name !== 'item' && entity?.name !== 'Item') continue;
    let p: { x: number; y: number; z: number } | null;
    try {
      p = finitePosition(entity.position);
    } catch {
      // 该掉落物坐标读不到：跳过它，继续检查其他掉落物。
      p = null;
    }
    if (p == null) {
      unreadable += 1;
      continue;
    }
    if (Math.hypot(p.x - position.x, p.y - position.y, p.z - position.z) <= radius) {
      return { found: true, unreadable };
    }
  }
  return { found: false, unreadable };
}

function parseCount(value: unknown): { ok: true; value: number } | { ok: false; message: string } {
  if (value == null) return { ok: true, value: 1 };
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
    return { ok: false, message: `count 无效：必须是整数，收到 ${received(value)}。` };
  }
  return { ok: true, value: Math.max(1, value) };
}

function parseRadius(value: unknown): { ok: true; value: number } | { ok: false; message: string } {
  if (value == null) return { ok: true, value: DEFAULT_RADIUS };
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
    return { ok: false, message: `radius 无效：必须是整数，收到 ${received(value)}。` };
  }
  return { ok: true, value: Math.max(MIN_RADIUS, Math.min(MAX_RADIUS, value)) };
}

function parseMaxGold(value: unknown): { ok: true; value: number } | { ok: false; message: string } {
  if (value == null) return { ok: true, value: Number.POSITIVE_INFINITY };
  if (typeof value !== 'number') {
    return { ok: false, message: `maxGold 无效：必须是整数，收到 ${received(value)}。` };
  }
  // docs/NETHER：非正数或非有限值按不限处理。
  if (!Number.isFinite(value) || value <= 0) return { ok: true, value: Number.POSITIVE_INFINITY };
  if (!Number.isInteger(value)) {
    return { ok: false, message: `maxGold 无效：必须是整数，收到 ${received(value)}。` };
  }
  return { ok: true, value };
}

function parseSpentBarters(checkpoint?: TradeCheckpoint): { ok: true; value: number } | { ok: false; message: string } {
  const value = checkpoint?.barters ?? 0;
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value) || value < 0) {
    return { ok: false, message: `检查点 barters 无效：必须是非负整数，收到 ${received(value)}。` };
  }
  return { ok: true, value };
}

/**
 * 主流程。checkpoint 里的 barters/got 是“已确认完成”的计数，resume 从下一锭继续；
 * 只有掉落物出现（交易被确认）后才累计 barters 并写检查点；未确认的等待失败/取消
 * 不计入次数、不更新检查点。金锭数量每次重新读背包，不会因为续做重复扣同一锭。
 */
export async function tradeWithPiglin(
  bot: any,
  context: ActionContext,
  args: Record<string, unknown>,
  checkpoint?: TradeCheckpoint,
  options: TradeOptions = {},
): Promise<string> {
  // 目标校验放在一切修改之前：给了名字就必须解析得了，空名/未知名直接报错，
  // 不静默回退默认值——模型会以为自己在交易别的东西。两者都没给才用默认目标。
  const rawTarget = args.item ?? checkpoint?.target;
  let target: string;
  if (rawTarget == null) {
    target = DEFAULT_TARGET;
  } else {
    const resolved = resolveItem(bot, rawTarget);
    if (!resolved.ok) return resolved.message;
    target = resolved.name;
  }
  const countParsed = parseCount(args.count ?? checkpoint?.count);
  if (!countParsed.ok) return countParsed.message;
  const want = countParsed.value;
  const radiusParsed = parseRadius(args.radius);
  if (!radiusParsed.ok) return radiusParsed.message;
  const radius = radiusParsed.value;
  const maxGoldParsed = parseMaxGold(args.maxGold);
  if (!maxGoldParsed.ok) return maxGoldParsed.message;
  const maxGold = maxGoldParsed.value;
  const spentParsed = parseSpentBarters(checkpoint);
  if (!spentParsed.ok) return spentParsed.message;
  const spentBefore = spentParsed.value;

  if (context.signal.aborted) return interruptedReceipt(bot, target, spentBefore, null, null);

  let armorResult: GoldArmorResult;
  try {
    armorResult = await ensureGoldArmor(bot, context.signal);
  } catch (error: unknown) {
    return `检查金装备失败：${errorText(error)}`;
  }
  if (!armorResult.ok) {
    if (armorResult.aborted === true) return interruptedReceipt(bot, target, spentBefore, null, null);
    return armorResult.message;
  }
  let goldLeft = goldCount(bot);
  if (goldLeft <= 0) return `背包没有 gold_ingot，交易不了。`;
  let got = Math.max(0, targetCount(bot, target));
  if (got >= want) return `已经拿到 ${got} 个 ${target}，不需要再交易`;
  // barters 是累计确认交易次数（续做时从检查点来）；budget 是累计允许确认交易次数的上限：
  // 已确认次数 + 当前剩余金锭能支持的次数，再受 maxGold（整个动作最多用几个金锭）限制。
  let barters = spentBefore;
  const remainingByMax = Number.isFinite(maxGold) ? Math.max(0, maxGold - spentBefore) : Number.POSITIVE_INFINITY;
  const budget = spentBefore + Math.min(goldLeft, remainingByMax);
  // 起始血量读不到时为 null：等第一次读到再作为基线，不拿满血 20 当起点。
  let startHealth = readHealth(bot);

  while (!context.signal.aborted && barters < budget && got < want) {
    const self = finitePosition(bot.entity?.position);
    if (self == null) {
      return `自己的坐标读不到，无法确认附近 ${radius} 格有没有猪灵；已交易 ${barters} 次，拿到 ${got} 个 ${target}`;
    }
    const piglinSearch = findPiglin(self, bot, radius);
    const piglin = piglinSearch.hit;
    if (piglin == null) {
      const unknownBabyNote =
        piglinSearch.unknownBaby > 0
          ? `（另有 ${piglinSearch.unknownBaby} 只猪灵读不到 baby 标记，无法判断是否成年，已跳过）`
          : '';
      return `附近 ${radius} 格没有成年猪灵${unknownBabyNote}。已交易 ${barters} 次，拿到 ${got} 个 ${target}`;
    }
    const gold = findInventoryItemByName(bot, ['gold_ingot']);
    if (gold == null) break;
    if (context.signal.aborted) return interruptedReceipt(bot, target, barters, got, goldLeft);
    try {
      await withAbort(handledWork(bot.equip(gold, 'hand')), context.signal);
    } catch (error: unknown) {
      if (context.signal.aborted) return interruptedReceipt(bot, target, barters, got, goldLeft);
      return `装备金锭失败：${errorText(error)}；已交易 ${barters} 次，拿到 ${got} 个 ${target}`;
    }
    if (context.signal.aborted) return interruptedReceipt(bot, target, barters, got, goldLeft);
    try {
      await withAbort(handledWork(bot.activateEntity(piglin.entity)), context.signal);
    } catch (error: unknown) {
      if (context.signal.aborted) return interruptedReceipt(bot, target, barters, got, goldLeft);
      return `右键猪灵失败：${errorText(error)}；已交易 ${barters} 次`;
    }
    if (context.signal.aborted) return interruptedReceipt(bot, target, barters, got, goldLeft);

    // 猪灵端详 6 秒后把物品扔出来；等掉落实体出现，最多再等 2 秒。
    let dropped: DropProbe;
    try {
      await waitTicks(bot, BARTER_TICKS, context.signal);
      if (context.signal.aborted) return interruptedReceipt(bot, target, barters, got, goldLeft);
      let piglinPosition = finitePosition(piglin.entity.position);
      if (piglinPosition == null) throw new Error('猪灵坐标读不到，无法确认交易掉落物');
      dropped = dropNear(bot, piglinPosition, TRADE_DROP_RADIUS);
      for (let attempt = 0; attempt < DROP_WAIT_ATTEMPTS && !dropped.found; attempt += 1) {
        if (context.signal.aborted) return interruptedReceipt(bot, target, barters, got, goldLeft);
        await waitTicks(bot, DROP_WAIT_TICKS, context.signal);
        if (context.signal.aborted) return interruptedReceipt(bot, target, barters, got, goldLeft);
        piglinPosition = finitePosition(piglin.entity.position);
        if (piglinPosition == null) throw new Error('猪灵坐标读不到，无法确认交易掉落物');
        dropped = dropNear(bot, piglinPosition, TRADE_DROP_RADIUS);
      }
    } catch (error: unknown) {
      if (context.signal.aborted) return interruptedReceipt(bot, target, barters, got, goldLeft);
      return `等待猪灵交易结果失败：${errorText(error)}；已交易 ${barters} 次，拿到 ${got} 个 ${target}`;
    }
    if (!dropped.found) {
      const unreadableNote = dropped.unreadable > 0 ? `（有 ${dropped.unreadable} 个掉落物坐标读不到，无法确认）` : '';
      return `等待猪灵交易结果失败：没等到掉落物出现${unreadableNote}；已交易 ${barters} 次，拿到 ${got} 个 ${target}`;
    }

    // 掉落物出现 = 交易被确认；从这一刻起计入 barters 并立即写检查点。
    barters += 1;
    const confirmedCounts = readCounts(bot, target);
    if (confirmedCounts != null) {
      got = confirmedCounts.got;
      goldLeft = confirmedCounts.goldLeft;
    }
    context.checkpoint({ phase: 'trade', barters, got, goldLeft, target, count: want });

    if (!context.signal.aborted) {
      try {
        await pickupDrops(bot, context, {
          radius: TRADE_DROP_RADIUS,
          budgetMs: PICKUP_BUDGET_MS,
          maxItems: PICKUP_MAX_ITEMS,
          range: PICKUP_RANGE,
          waitMs: PICKUP_WAIT_MS,
          gotoTimeoutMs: PICKUP_GOTO_TIMEOUT_MS,
          ...(options.threatTracker == null ? {} : { threatTracker: options.threatTracker }),
        });
      } catch (error: unknown) {
        if (context.signal.aborted) return interruptedReceipt(bot, target, barters, got, goldLeft);
        const afterPickup = readCounts(bot, target);
        if (afterPickup != null) {
          got = afterPickup.got;
          goldLeft = afterPickup.goldLeft;
        }
        context.checkpoint({ phase: 'trade', barters, got, goldLeft, target, count: want });
        return `拾取交易掉落失败：${errorText(error)}；已交易 ${barters} 次，拿到 ${got} 个 ${target}`;
      }
    }
    const afterPickup = readCounts(bot, target);
    if (afterPickup != null) {
      got = afterPickup.got;
      goldLeft = afterPickup.goldLeft;
    }
    context.checkpoint({ phase: 'trade', barters, got, goldLeft, target, count: want });
    if (context.signal.aborted) return interruptedReceipt(bot, target, barters, got, goldLeft);

    const currentHealth = readHealth(bot);
    if (startHealth == null) {
      if (currentHealth != null) startHealth = currentHealth;
    } else if (currentHealth != null && currentHealth <= startHealth - HEALTH_DROP_STOP) {
      return `交易时掉血了（${startHealth} → ${Math.round(currentHealth)}）：先拉开距离，别硬刚。已交易 ${barters} 次，拿到 ${got} 个 ${target}`;
    }
  }

  if (context.signal.aborted) return interruptedReceipt(bot, target, barters, got, goldLeft);
  const finalCounts = readCounts(bot, target);
  if (finalCounts != null) {
    got = finalCounts.got;
    goldLeft = finalCounts.goldLeft;
  }
  if (got >= want) return `交易完成：${barters} 次，拿到 ${got} 个 ${target}，剩 ${goldLeft} 金锭`;
  if (goldLeft <= 0 || barters >= budget) {
    return `交易了 ${barters} 次，拿到 ${got} 个 ${target}，金锭用完/到达上限（剩 ${goldLeft}）`;
  }
  return `交易中断：${barters} 次，拿到 ${got} 个 ${target}，剩 ${goldLeft} 金锭`;
}

export async function stopTradeWithPiglin(bot: any, checkpoint?: TradeCheckpoint): Promise<string> {
  navigatorFor(bot).stop();
  return `TradeWithPiglin 已停手：已交易 ${checkpoint?.barters ?? 0} 次，拿到 ${checkpoint?.got ?? 0} 个 ${checkpoint?.target ?? DEFAULT_TARGET}`;
}
