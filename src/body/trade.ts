/**
 * TradeWithPiglin：重复“手持金锭 → 右键猪灵 → 等掉落 → 拾取”，直到目标数量或金锭耗尽。
 *
 * 只做以物易物，不攻击猪灵、不开猪灵旁边的容器、不挖金矿。
 * 目标物品先过 resolveItem 校验：给了空名/未知名就直接报错，不静默回退默认值；
 * args.item 与 checkpoint.target 都没有才用默认目标。
 * 前置必须有一件金装备，否则猪灵会敌对；没有就尝试从背包装备，仍没有就拒绝。
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import type { ActionContext } from '../shared/body.ts';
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
/** 猪灵端详金锭约 6 秒（120 tick）。 */
const BARTER_TICKS = 120;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const waitTicks = async (bot: any, ticks: number): Promise<void> => {
  try {
    await bot.waitForTicks(ticks);
  } catch {
    await sleep(Math.min(50 * ticks, 8_000));
  }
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
  try {
    const slots = (bot.inventory?.slots ?? []) as Array<{ name?: string } | null>;
    return slots.slice(5, 9).some((item) => isGoldArmor(normalizeItemName(item?.name)));
  } catch {
    return false;
  }
}

async function ensureGoldArmor(bot: any): Promise<boolean> {
  if (equippedGoldArmor(bot)) return true;
  const armor = inventoryItems(bot).find((item) => isGoldArmor(normalizeItemName(item?.name))) ?? null;
  if (armor == null) return false;
  const slot = armorSlotFor(normalizeItemName(armor.name));
  if (slot == null) return false;
  try {
    await bot.equip(armor, slot);
    return equippedGoldArmor(bot);
  } catch {
    return false;
  }
}

interface PiglinHit {
  entity: any;
  distance: number;
}

function findPiglin(self: { x: number; y: number; z: number }, bot: any, radius: number): PiglinHit | null {
  const hits = Object.values(bot.entities ?? {})
    .map((entity: any) => {
      if (entity?.name !== 'piglin' || entity.isValid === false) return null;
      const position = finitePosition(entity.position);
      if (position == null) return null;
      const distance = Math.hypot(position.x - self.x, position.y - self.y, position.z - self.z);
      if (distance > radius) return null;
      // 幼年猪灵只收金锭不交易；能用 height 区分就跳过。
      const height = Number(entity.height);
      if (Number.isFinite(height) && height > 0 && height < 1.2) return null;
      return { entity, distance };
    })
    .filter((hit): hit is PiglinHit => hit != null)
    .sort((a, b) => a.distance - b.distance);
  return hits[0] ?? null;
}

function targetCount(bot: any, target: string): number {
  return countInventoryByName(bot, [target]);
}

function goldCount(bot: any): number {
  return countInventoryByName(bot, ['gold_ingot']);
}

function dropNear(bot: any, position: { x: number; y: number; z: number }, radius = 8): boolean {
  try {
    return Object.values(bot.entities ?? {}).some((entity: any) => {
      if (entity?.name !== 'item' && entity?.name !== 'Item') return false;
      const p = entity.position;
      if (p == null) return false;
      return Math.hypot(p.x - position.x, p.y - position.y, p.z - position.z) <= radius;
    });
  } catch {
    return false;
  }
}

/**
 * 主流程。checkpoint 里的 barters/got 是“已完成”的计数，resume 从下一锭继续；
 * 金锭数量每次重新读背包，不会因为续做重复扣同一锭。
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
  const want = Math.max(1, Math.floor(Number(args.count ?? checkpoint?.count ?? 1)));
  const radius = Math.max(2, Math.min(32, Math.floor(Number(args.radius ?? DEFAULT_RADIUS))));
  const maxGoldRaw = Number(args.maxGold ?? Number.POSITIVE_INFINITY);
  const maxGold = Number.isFinite(maxGoldRaw) && maxGoldRaw > 0 ? Math.floor(maxGoldRaw) : Number.POSITIVE_INFINITY;

  if (!(await ensureGoldArmor(bot))) {
    return '没有金装备：猪灵会敌对。';
  }
  let goldLeft = goldCount(bot);
  if (goldLeft <= 0) return `背包没有 gold_ingot，交易不了。`;
  let got = Math.max(0, targetCount(bot, target));
  if (got >= want) return `已经拿到 ${got} 个 ${target}，不需要再交易`;
  // barters 是累计交易次数（续做时从检查点来）；budget 是累计允许交易次数的上限：
  // 已交易次数 + 当前剩余金锭能支持的次数，再受 maxGold（整个动作最多用几个金锭）限制。
  const spentBefore = Math.max(0, Math.floor(Number(checkpoint?.barters ?? 0)));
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
    const piglin = findPiglin(self, bot, radius);
    if (piglin == null) {
      return `附近 ${radius} 格没有成年猪灵。已交易 ${barters} 次，拿到 ${got} 个 ${target}`;
    }
    const gold = findInventoryItemByName(bot, ['gold_ingot']);
    if (gold == null) break;
    try {
      await bot.equip(gold, 'hand');
    } catch {
      return `装备金锭失败；已交易 ${barters} 次，拿到 ${got} 个 ${target}`;
    }
    try {
      await bot.activateEntity(piglin.entity);
    } catch (error: unknown) {
      return `右键猪灵失败：${error instanceof Error ? error.message : String(error)}；已交易 ${barters} 次`;
    }
    barters += 1;
    // 猪灵端详 6 秒后把物品扔出来；等掉落实体出现，最多再等 2 秒。
    await waitTicks(bot, BARTER_TICKS);
    for (let attempt = 0; attempt < 10 && !dropNear(bot, piglin.entity.position); attempt += 1) {
      await waitTicks(bot, 4);
    }
    if (dropNear(bot, piglin.entity.position)) {
      await pickupDrops(bot, context, {
        radius: 8,
        budgetMs: 5_000,
        maxItems: 4,
        ...(options.threatTracker == null ? {} : { threatTracker: options.threatTracker }),
      });
    }
    got = targetCount(bot, target);
    goldLeft = goldCount(bot);
    context.checkpoint({ phase: 'trade', barters, got, goldLeft, target, count: want });

    const currentHealth = readHealth(bot);
    if (startHealth == null) {
      if (currentHealth != null) startHealth = currentHealth;
    } else if (currentHealth != null && currentHealth <= startHealth - 4) {
      return `交易时掉血了（${startHealth} → ${Math.round(currentHealth)}）：先拉开距离，别硬刚。已交易 ${barters} 次，拿到 ${got} 个 ${target}`;
    }
  }

  if (context.signal.aborted) {
    return `TradeWithPiglin 被打断了：已交易 ${barters} 次，拿到 ${got} 个 ${target}，剩 ${goldLeft} 金锭`;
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
