/**
 * TradeWithPiglin：重复“手持金锭 → 右键猪灵 → 等掉落 → 拾取”，直到目标数量或金锭耗尽。
 *
 * 只做以物易物，不攻击猪灵、不开猪灵旁边的容器、不挖金矿。
 * 前置必须有一件金装备，否则猪灵会敌对；没有就尝试从背包装备，仍没有就拒绝。
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import type { ActionContext } from '../shared/body.ts';
import { pickupDrops } from './pickup.ts';

export interface TradeCheckpoint {
  readonly barters?: number;
  readonly got?: number;
  readonly goldLeft?: number;
  readonly target?: string;
  readonly count?: number;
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

function normalize(value: unknown): string {
  if (typeof value === 'string') return value.replace(/^minecraft:/, '');
  const name = (value as { name?: unknown } | null)?.name;
  return typeof name === 'string' ? name.replace(/^minecraft:/, '') : '';
}

function items(bot: any): any[] {
  try {
    return (bot.inventory?.items?.() ?? []) as any[];
  } catch {
    return [];
  }
}

function countItem(bot: any, names: readonly string[]): number {
  return items(bot)
    .filter((item) => names.includes(normalize(item?.name)))
    .reduce((sum, item) => sum + Number(item?.count ?? 0), 0);
}

function findItem(bot: any, names: readonly string[]): any | null {
  return items(bot).find((item) => names.includes(normalize(item?.name))) ?? null;
}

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
    return slots.slice(5, 9).some((item) => isGoldArmor(normalize(item?.name)));
  } catch {
    return false;
  }
}

async function ensureGoldArmor(bot: any): Promise<boolean> {
  if (equippedGoldArmor(bot)) return true;
  const armor = items(bot).find((item) => isGoldArmor(normalize(item?.name))) ?? null;
  if (armor == null) return false;
  const slot = armorSlotFor(normalize(armor.name));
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

function findPiglin(bot: any, radius: number): PiglinHit | null {
  const self = bot.entity?.position;
  if (self == null) return null;
  const hits = Object.values(bot.entities ?? {})
    .map((entity: any) => {
      if (entity?.name !== 'piglin' || entity.isValid === false) return null;
      const position = entity.position;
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
  return countItem(bot, [target]);
}

function goldCount(bot: any): number {
  return countItem(bot, ['gold_ingot']);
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
): Promise<string> {
  const target = normalize(args.item ?? checkpoint?.target ?? DEFAULT_TARGET) || DEFAULT_TARGET;
  const want = Math.max(1, Math.floor(Number(args.count ?? checkpoint?.count ?? 1)));
  const radius = Math.max(2, Math.min(32, Math.floor(Number(args.radius ?? DEFAULT_RADIUS))));
  const maxGoldRaw = Number(args.maxGold ?? Number.POSITIVE_INFINITY);
  const maxGold = Number.isFinite(maxGoldRaw) && maxGoldRaw > 0 ? Math.floor(maxGoldRaw) : Number.POSITIVE_INFINITY;

  if (!(await ensureGoldArmor(bot))) {
    return '没有金装备：猪灵会敌对。先用 inventory 装备一件 golden_ 头盔/胸甲/护腿/靴子，再交易';
  }
  let goldLeft = goldCount(bot);
  if (goldLeft <= 0) return `背包没有 gold_ingot，交易不了；先去挖下界金矿或从其他途径拿金锭`;
  let got = Math.max(0, targetCount(bot, target));
  if (got >= want) return `已经拿到 ${got} 个 ${target}，不需要再交易`;
  const budget = Math.min(goldLeft, maxGold);
  let barters = Number(checkpoint?.barters ?? 0);
  const startHealth = Number(bot.health ?? 20);

  while (!context.signal.aborted && barters < budget && got < want) {
    const piglin = findPiglin(bot, radius);
    if (piglin == null) {
      return `附近 ${radius} 格没有成年猪灵；先 goTo 到猪灵附近再调用。已交易 ${barters} 次，拿到 ${got} 个 ${target}`;
    }
    const gold = findItem(bot, ['gold_ingot']);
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
      await pickupDrops(bot, context, { radius: 8, budgetMs: 5_000, maxItems: 4 });
    }
    got = targetCount(bot, target);
    goldLeft = goldCount(bot);
    context.checkpoint({ phase: 'trade', barters, got, goldLeft, target, count: want });

    if (Number(bot.health ?? 20) <= startHealth - 4) {
      return `交易时掉血了（${startHealth} → ${Math.round(Number(bot.health ?? 0))}）：先拉开距离，别硬刚。已交易 ${barters} 次，拿到 ${got} 个 ${target}`;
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
  try {
    bot.pathfinder?.stop?.();
  } catch {
    // 没寻路就算了。
  }
  return `TradeWithPiglin 已停手：已交易 ${checkpoint?.barters ?? 0} 次，拿到 ${checkpoint?.got ?? 0} 个 ${checkpoint?.target ?? DEFAULT_TARGET}`;
}
