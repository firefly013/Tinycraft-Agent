/**
 * 落地垫反射（MLG）。
 *
 * 形式借自 @nxg-org/mineflayer-common-sense 的 "physicsTick → detect → respond"：
 * 检测是身体每 tick 的事，动作本身仍然是一个反射（有优先级、抢身体、可被记录）。
 *
 * 两条硬要求（实测踩出来的）：
 *   1. 保命反射期间**冻结身体**：清控制状态、停寻路/挖掘，否则被打断的动作会继续推人。
 *   2. 放置要**每 tick 高频重试**：只发一次经常因为朝向/时序被服务器丢掉。
 *
 * 垫具不是写死的九条 if：落点倍率在 landing.ts 的 LANDING_SURFACES，
 * 背包垫具在 CUSHION_ITEMS；这里只负责把选择器的结果执行出去。
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { createRequire } from 'node:module';
import { num } from '../shared/live_state.ts';
import { clearStuckPathfinderMining } from './dig_guard.ts';
import { findInventoryItemByName, inventoryItems, stripNamespace } from './items.ts';
import {
  CUSHION_ITEMS,
  LANDING_SURFACES,
  fallDamage,
  landingMultiplier,
  selectCushion,
  type CushionChoice,
} from './landing.ts';
import { navigatorFor } from './navigator.ts';

const require = createRequire(import.meta.url);
const { Vec3 } = require('vec3') as { Vec3: new (x: number, y: number, z: number) => any };

/** 落差超过这个值才会摔伤（第 4 格起）。 */
export const MIN_MLG_FALL = 3.6;
/** 下落速度比它更负才算"在掉"；每 tick 的快速判据只用这一处定义。 */
export const MLG_FALL_VELOCITY = -0.8;
/** 离落点多近开始尝试放置（格）。 */
export const MLG_REACH = 5;
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** 垂直速度（格/tick）：读不到返回 null——未知绝不按 0 处理（0 会被当成"没在掉"）。 */
export function readVelocityY(entity: unknown): number | null {
  const raw = (entity as { velocity?: { y?: unknown } } | null | undefined)?.velocity?.y;
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
}

const waitTicks = async (bot: any, ticks: number): Promise<void> => {
  try {
    await bot.waitForTicks(ticks);
  } catch {
    await sleep(50 * ticks);
  }
};

const blockAt = (bot: any, position: { x: number; y: number; z: number }): any | null => {
  try {
    return bot.blockAt(new Vec3(position.x, position.y, position.z));
  } catch {
    return null;
  }
};

function isPassThrough(name: string): boolean {
  return name === 'air' || name === 'cave_air' || name === 'void_air';
}

function isLandingName(name: string): boolean {
  return name.endsWith('_bed') || LANDING_SURFACES[name] != null;
}

function isSneaking(bot: any): boolean {
  try {
    return bot.getControlState?.('sneak') === true || bot.entity?.sneaking === true;
  } catch {
    return false;
  }
}

/** 脚手架从落点往下数连续几层；其他方块按 1 层。 */
function stackHeight(bot: any, block: any): number {
  if (stripNamespace(block?.name) !== 'scaffolding') return 1;
  const position = block?.position;
  if (position == null || num(position.x) == null || num(position.y) == null || num(position.z) == null) return 1;
  let height = 1;
  let y = position.y - 1;
  while (height < 8) {
    const below = blockAt(bot, { x: position.x, y, z: position.z });
    if (stripNamespace(below?.name) !== 'scaffolding') break;
    height += 1;
    y -= 1;
  }
  return height;
}

/**
 * 下落路径上第一个“会接住人的”方块。
 *
 * 与旧 findLandingBlock 的区别：水和细雪/蛛网也是落点，不再跳过；
 * 第一块非空气是岩浆就返回 null——那一下救不了，不要浪费垫具。
 */
export function findLandingSurface(bot: any): any | null {
  const entity = bot?.entity;
  if (entity?.position == null) return null;
  const pos = entity.position;
  const half = Math.max(0.1, Number(entity.width ?? 0.6) / 2 - 0.01);
  const x0 = Math.floor(pos.x - half);
  const x1 = Math.floor(pos.x + half);
  const z0 = Math.floor(pos.z - half);
  const z1 = Math.floor(pos.z + half);
  const minY = Number(bot?.game?.minY ?? -64);
  let best: any | null = null;
  for (let x = x0; x <= x1; x += 1) {
    for (let z = z0; z <= z1; z += 1) {
      for (let y = Math.floor(pos.y); y >= minY; y -= 1) {
        const block = blockAt(bot, { x, y, z });
        if (block == null) continue; // 未加载的段跳过，别整列放弃
        const name = stripNamespace(block.name);
        if (isPassThrough(name)) continue;
        if (name === 'lava' || name === 'flowing_lava') return null;
        const solid = String(block.boundingBox ?? '') === 'block';
        if (!solid && !isLandingName(name)) continue; // 草/雪层/火把等穿过去
        if (best == null || block.position.y > best.position.y) best = block;
        break;
      }
    }
  }
  if (best == null) return null;
  if (best.position.y + 1 >= pos.y) return null; // 已经站在上面，不算坠落
  return best;
}

export interface LandingHit {
  readonly block: any;
  readonly multiplier: number;
  readonly fallDistance: number;
}

/** 落点 + 倍率 + 下落距离。 */
export function landingHit(bot: any): LandingHit | null {
  const entity = bot?.entity;
  if (entity?.position == null) return null;
  const block = findLandingSurface(bot);
  if (block == null) return null;
  const name = stripNamespace(block.name);
  const multiplier = landingMultiplier(name, {
    sneaking: isSneaking(bot),
    height: stackHeight(bot, block),
  });
  return {
    block,
    multiplier,
    fallDistance: entity.position.y - (block.position.y + 1),
  };
}

export interface MlgPlan extends CushionChoice, LandingHit {
  readonly id: string;
}

/**
 * 这一摔要不要落地垫、用哪个。
 *
 * 只负责“物理上能不能救”：落点倍率、下落距离、背包物品、维度；
 * 不决定“该不该救”（那是反射的本职）。
 */
export function planMlg(bot: any, exclude?: ReadonlySet<string>): MlgPlan | null {
  const entity = bot?.entity;
  if (entity?.position == null) return null;
  if (entity.isInWater === true) return null;
  // 速度未知不按"没在掉"拒绝：是否真摔由落点与落差（MIN_MLG_FALL）决定。
  const velocityY = readVelocityY(entity);
  if (velocityY != null && velocityY > MLG_FALL_VELOCITY) return null;
  const hit = landingHit(bot);
  if (hit == null || hit.multiplier === 0) return null;
  if (hit.fallDistance <= MIN_MLG_FALL) return null;
  // 共享清点覆盖 inv:5–45（含副手）：副手里的水桶/垫具也是 MLG 的候选。
  const inventory = inventoryItems(bot)
    .map((item: any) => stripNamespace(item?.name))
    .filter((name: string) => name !== '' && exclude?.has(name) !== true);
  // 血量读不到传 null：垫具选择把未知当满血会套错"能活/不值得消耗"捷径。
  const rawHealth = bot.health;
  const health = typeof rawHealth === 'number' && Number.isFinite(rawHealth) ? rawHealth : null;
  const choice = selectCushion(inventory, {
    dimension: bot.game?.dimension,
    health,
    fallDistance: hit.fallDistance,
    landingMultiplier: hit.multiplier,
  });
  if (choice == null) return null;
  return { ...choice, id: choice.spec.id, ...hit };
}

export function needsMlg(bot: any): boolean {
  return planMlg(bot) != null;
}

/** 只有水源方块（metadata 0）能用桶收；流动水收不了。 */
const isWaterSource = (block: any): boolean => {
  const name = stripNamespace(block?.name);
  return (name === 'water' || name === 'flowing_water') && Number(block?.metadata ?? 1) === 0;
};

/**
 * 只认这一次实际放置的水源格：落地水要收回的是自己倒下去的那一格，
 * 不能去附近立方体里挑最近的自然水源（会把原有的水误收走）。
 * 放置格不是水源（已收回 / 被流动覆盖 / 放置错位）就返回 null 跳过回收。
 */
const findWaterSource = (bot: any, placement: { x: number; y: number; z: number } | null): any | null => {
  if (placement == null) return null;
  const block = blockAt(bot, {
    x: Math.floor(placement.x),
    y: Math.floor(placement.y),
    z: Math.floor(placement.z),
  });
  return isWaterSource(block) ? block : null;
};

/** 落地后把水收回来：等站稳 → 核对实际放置格 → 装备桶 → 看准 → 用桶；失败重试。 */
async function pickUpWater(
  bot: any,
  placement: { x: number; y: number; z: number } | null,
  signal?: AbortSignal,
): Promise<boolean> {
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    const entity = bot.entity;
    if (entity == null) return false;
    if (entity.onGround === true || entity.isInWater === true) break;
    await sleep(80);
  }
  for (let attempt = 0; attempt < 8 && Date.now() < deadline; attempt += 1) {
    if (signal?.aborted) return false;
    const source = findWaterSource(bot, placement);
    if (source == null) return true;
    const empty = findInventoryItemByName(bot, ['bucket']);
    if (empty == null) return false;
    try {
      await bot.equip(empty, 'hand');
    } catch {
      await sleep(100);
      continue;
    }
    try {
      await bot.lookAt(source.position.offset(0.5, 0.5, 0.5), true);
    } catch {
      // 看不过去也接着用桶，下一轮再对准。
    }
    try {
      bot.activateItem();
    } catch {
      // 这一轮发不出去就重试。
    }
    await sleep(150);
  }
  return findWaterSource(bot, placement) == null;
}

/**
 * 对准目标（不等 promise）。
 *
 * 用 bot.look(..., force=true)：它同步更新 entity.yaw/pitch，包由 physics 下一 tick 发出；
 * 自己 client.write('look') 在 1.21.3+ 需要 MovementFlags，手写容易错。
 */
function lookAtFast(bot: any, target: { x: number; y: number; z: number }): void {
  try {
    const entity = bot.entity;
    if (entity?.position == null) return;
    const eyeY = Number(entity.eyeHeight ?? 1.62);
    const dx = target.x - entity.position.x;
    const dy = target.y - (entity.position.y + eyeY);
    const dz = target.z - entity.position.z;
    const yaw = Math.atan2(-dx, -dz);
    const pitch = Math.atan2(dy, Math.sqrt(dx * dx + dz * dz));
    void bot.look?.(yaw, pitch, true);
  } catch {
    // 换下一 tick 再对准。
  }
}

/** 冻结身体：保命反射期间不许别的动作继续推人。 */
export function freezeBody(bot: any): void {
  try {
    bot.clearControlStates?.();
  } catch {
    // 没有控制器就算了。
  }
  navigatorFor(bot).stop();
  try {
    bot.stopDigging?.();
  } catch {
    // 没在挖就算了。
  }
  try {
    bot.physics?.clearControlStates?.();
  } catch {
    // 没有 physics 就算了。
  }
}

async function equipItem(bot: any, name: string): Promise<boolean> {
  try {
    const item = findInventoryItemByName(bot, [name]);
    if (item == null) return false;
    await bot.equip(item, 'hand');
    return true;
  } catch {
    return false;
  }
}

/** 水面/细雪：每 tick 对准并 activateItem，直到方块真的出现。 */
async function executeFluid(bot: any, plan: MlgPlan, signal?: AbortSignal): Promise<boolean> {
  const bucketName = plan.spec.id === 'powder_snow' ? 'powder_snow_bucket' : 'water_bucket';
  if (!(await equipItem(bot, bucketName))) return false;
  freezeBody(bot);
  let placed = false;
  let placement: { x: number; y: number; z: number } | null = null;
  const deadline = Date.now() + 8_000;
  while (!signal?.aborted && Date.now() < deadline) {
    const entity = bot.entity;
    if (entity == null) break;
    if (entity.isInWater === true) break;
    // 速度未知不当"已停/落地"：继续尝试放置，由既有预算收口。
    const velocityY = readVelocityY(entity);
    if (velocityY != null && velocityY > -0.2) break;
    freezeBody(bot);
    const landing = findLandingSurface(bot);
    if (landing == null) break;
    const above = entity.position.y - (landing.position.y + 1);
    if (above > MLG_REACH) {
      await waitTicks(bot, 1);
      continue;
    }
    lookAtFast(bot, { x: landing.position.x + 0.5, y: landing.position.y + 1, z: landing.position.z + 0.5 });
    try {
      bot.activateItem();
      placed = true;
      if (placement == null) placement = { x: landing.position.x, y: landing.position.y + 1, z: landing.position.z };
    } catch {
      // 这一 tick 发不出去，下一 tick 继续。
    }
    await sleep(30);
    const landed = placement == null ? null : blockAt(bot, placement);
    if (stripNamespace(landed?.name) === 'water' || stripNamespace(landed?.name) === 'powder_snow') break;
    await waitTicks(bot, 1);
  }
  if (!placed) return false;
  if (plan.spec.id === 'powder_snow') {
    // 细雪会冻人：落地后立刻跳出来。收不收得回桶不重要。
    try {
      bot.setControlState?.('jump', true);
      await waitTicks(bot, 6);
      bot.setControlState?.('jump', false);
    } catch {
      // 没有控制器就算了。
    }
    return true;
  }
  await pickUpWater(bot, placement, signal);
  return true;
}

/** 实心垫块：在落点方块上放一块（脚手架放两块并潜行）。 */
async function executeBlock(bot: any, plan: MlgPlan, signal?: AbortSignal): Promise<boolean> {
  const itemName = plan.item;
  if (!(await equipItem(bot, itemName))) return false;
  freezeBody(bot);
  if (plan.spec.id === 'slime') {
    try {
      bot.setControlState?.('sneak', false);
    } catch {
      // 没控制器就算了。
    }
  }
  if (plan.spec.id === 'scaffolding') {
    try {
      bot.setControlState?.('sneak', true);
    } catch {
      // 没控制器就算了。
    }
  }
  const deadline = Date.now() + 6_000;
  let placedBlock: any = null;
  while (!signal?.aborted && Date.now() < deadline) {
    const entity = bot.entity;
    if (entity == null) break;
    const landing = findLandingSurface(bot);
    if (landing == null) break;
    const above = entity.position.y - (landing.position.y + 1);
    if (above > MLG_REACH) {
      await waitTicks(bot, 1);
      continue;
    }
    lookAtFast(bot, { x: landing.position.x + 0.5, y: landing.position.y + 1, z: landing.position.z + 0.5 });
    try {
      await bot.placeBlock(landing, new Vec3(0, 1, 0));
      placedBlock = blockAt(bot, { x: landing.position.x, y: landing.position.y + 1, z: landing.position.z });
      break;
    } catch {
      await waitTicks(bot, 1);
    }
  }
  if (placedBlock == null) return false;
  if (plan.spec.id === 'scaffolding') {
    // 两层脚手架才保证任意高度免伤；第二层放在第一层上面。
    try {
      await bot.placeBlock(placedBlock, new Vec3(0, 1, 0));
    } catch {
      // 第二层放不上就按一层算，可能只减伤不免伤；别假装成功。
    }
  }
  // 等着陆，再做落地后的清理。速度未知不当"已落地"，由既有预算收口。
  const landDeadline = Date.now() + 5_000;
  while (!signal?.aborted && Date.now() < landDeadline) {
    const entity = bot.entity;
    if (entity == null) break;
    if (entity.onGround === true) break;
    const velocityY = readVelocityY(entity);
    if (velocityY != null && velocityY > -0.2) break;
    await waitTicks(bot, 1);
  }
  if (plan.spec.id === 'slime') {
    try {
      bot.setControlState?.('jump', true);
      await waitTicks(bot, 6);
      bot.setControlState?.('jump', false);
    } catch {
      // 没控制器就算了。
    }
  }
  if (plan.spec.id === 'cobweb') {
    const web = blockAt(bot, {
      x: placedBlock.position.x,
      y: placedBlock.position.y,
      z: placedBlock.position.z,
    });
    if (stripNamespace(web?.name) === 'cobweb') {
      try {
        clearStuckPathfinderMining(bot);
        await bot.dig(web);
      } catch {
        // 挖不掉就先把人挪出去，模型下一轮还能处理。
      }
    }
  }
  try {
    bot.setControlState?.('sneak', false);
  } catch {
    // 没控制器就算了。
  }
  return true;
}

/** 船：放下 → 骑上去 → 落地后下船。 */
async function executeEntity(bot: any, plan: MlgPlan, signal?: AbortSignal): Promise<boolean> {
  if (!(await equipItem(bot, plan.item))) return false;
  freezeBody(bot);
  const deadline = Date.now() + 6_000;
  while (!signal?.aborted && Date.now() < deadline) {
    const entity = bot.entity;
    if (entity == null) break;
    const landing = findLandingSurface(bot);
    if (landing == null) break;
    const above = entity.position.y - (landing.position.y + 1);
    if (above > MLG_REACH) {
      await waitTicks(bot, 1);
      continue;
    }
    lookAtFast(bot, { x: landing.position.x + 0.5, y: landing.position.y + 1, z: landing.position.z + 0.5 });
    try {
      const boat = await bot.placeEntity(landing, new Vec3(0, 1, 0));
      bot.mount(boat);
      await waitTicks(bot, 2);
      break;
    } catch {
      await waitTicks(bot, 1);
    }
  }
  // 等着陆/入船。速度未知不当"已落地"，由既有预算收口。
  const landDeadline = Date.now() + 5_000;
  while (!signal?.aborted && Date.now() < landDeadline) {
    if (bot.vehicle != null || bot.entity?.onGround === true) break;
    const velocityY = readVelocityY(bot.entity);
    if (velocityY != null && velocityY > -0.2) break;
    await waitTicks(bot, 1);
  }
  try {
    bot.dismount?.();
  } catch {
    // 不在船上就算了。
  }
  return true;
}

async function execute(bot: any, plan: MlgPlan, signal?: AbortSignal): Promise<boolean> {
  switch (plan.spec.method) {
    case 'fluid':
      return executeFluid(bot, plan, signal);
    case 'block':
      return executeBlock(bot, plan, signal);
    case 'entity':
      return executeEntity(bot, plan, signal);
    default:
      return false;
  }
}

/**
 * 执行一次落地垫。返回是否真的放下了东西。
 *
 * 选择失败（物品放不上去）时把该物品加入排除集，再选下一件；
 * 最多试 3 种，避免在坠落中无限换手。
 */
export async function mlgWithBest(bot: any, signal?: AbortSignal): Promise<boolean> {
  const excluded = new Set<string>();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (signal?.aborted) return false;
    const plan = planMlg(bot, excluded);
    if (plan == null) return false;
    const ok = await execute(bot, plan, signal);
    if (ok) return true;
    excluded.add(plan.item);
  }
  return false;
}

export { fallDamage, CUSHION_ITEMS };
