/**
 * 落地垫反射（MLG）。
 *
 * 形式借自 @nxg-org/mineflayer-common-sense 的 "physicsTick → detect → respond"：
 * 检测是身体每 tick 的事，动作本身仍然是一个反射（有优先级、抢身体、可被记录）。
 *
 * 两条硬要求（实测踩出来的）：
 *   1. 保命反射期间**冻结身体**：清控制状态、停寻路/挖掘，否则被打断的动作会继续推人。
 *   2. 放置动作按真实限制发、按世界回读判定，不静默积压：垫块每个目标格只保留一个
 *      in-flight placeBlock；船走 mineflayer 1.21.4 的两包路径并扫描新实体；水/细雪
 *      可重复发（服务端只认真实距离与朝向），但同样只认世界回读。
 *
 * 垫具不是写死的九条 if：落点倍率在 landing.ts 的 LANDING_SURFACES，
 * 背包垫具在 CUSHION_ITEMS；这里只负责把选择器的结果执行出去。
 * 成功一律以真实世界回读为准：水只认水源方块（water 且 metadata 0），细雪看目标格，
 * 方块看目标格是否真是所选垫具，船看新出现的对应实体且已建立骑乘关系；放不出去就如实失败。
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

/** 原版玩家方块交互距离 4.5 格（游戏事实；与 portal 同口径）。 */
const BLOCK_INTERACTION_REACH = 4.5;

/** 原版 #minecraft:climbable 方块名（梯子/藤蔓/脚手架/洞穴藤蔓/缠怨藤/垂泪藤/大型垂滴叶及其茎）。 */
const CLIMBABLE_BLOCK_NAMES = new Set([
  'ladder',
  'vine',
  'scaffolding',
  'cave_vines',
  'cave_vines_plant',
  'twisting_vines',
  'twisting_vines_plant',
  'weeping_vines',
  'weeping_vines_plant',
  'big_dripleaf',
  'big_dripleaf_stem',
]);

/** 身体相交即被接住、不再积累摔落伤害的方块名。 */
const HELD_BODY_BLOCKS = new Set(['cobweb', 'powder_snow', 'water', 'flowing_water', 'lava', 'flowing_lava']);

/** 垂直速度（格/tick）：读不到返回 null——未知绝不按 0 处理（0 会被当成"没在掉"）。 */
export function readVelocityY(entity: unknown): number | null {
  const raw = (entity as { velocity?: { y?: unknown } } | null | undefined)?.velocity?.y;
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
}

interface BlockCell {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

const cellKey = (cell: BlockCell): string => `${cell.x},${cell.y},${cell.z}`;
const cellCenter = (cell: BlockCell): { x: number; y: number; z: number } => ({
  x: cell.x + 0.5,
  y: cell.y + 0.5,
  z: cell.z + 0.5,
});

const positionCell = (position: unknown): BlockCell | null => {
  const p = position as { x?: unknown; y?: unknown; z?: unknown } | null | undefined;
  const x = num(p?.x);
  const y = num(p?.y);
  const z = num(p?.z);
  if (x == null || y == null || z == null) return null;
  return { x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) };
};

const blockAt = (bot: any, position: { x: number; y: number; z: number }): any | null => {
  try {
    return bot.blockAt(new Vec3(position.x, position.y, position.z));
  } catch {
    return null;
  }
};

const targetCellOn = (landingBlock: any): BlockCell | null => {
  const floor = positionCell(landingBlock?.position);
  if (floor == null) return null;
  return { x: floor.x, y: floor.y + 1, z: floor.z };
};

const blockNameAt = (bot: any, cell: BlockCell): string => stripNamespace(blockAt(bot, cell)?.name);

const matchesPlacedBlock = (bot: any, cell: BlockCell, expectedName: string): boolean => {
  const name = blockNameAt(bot, cell);
  return name !== '' && name === expectedName;
};

function isPassThrough(name: string): boolean {
  return name === 'air' || name === 'cave_air' || name === 'void_air';
}

function isLandingName(name: string): boolean {
  return name.endsWith('_bed') || LANDING_SURFACES[name] != null;
}

/** 潜行状态：读不到返回 null（未知），落点倍率按最坏方向处理。 */
function isSneaking(bot: any): boolean | null {
  try {
    if (typeof bot?.getControlState === 'function') {
      const state = bot.getControlState('sneak');
      if (typeof state === 'boolean') return state;
    }
  } catch {
    // 读不到控制状态就继续看 entity.sneaking；都没有就是未知。
  }
  const raw = bot?.entity?.sneaking;
  return typeof raw === 'boolean' ? raw : null;
}

/** 脚手架从落点往下数连续几层；其他方块按 1 层。 */
function stackHeight(bot: any, block: any): number {
  if (stripNamespace(block?.name) !== 'scaffolding') return 1;
  const position = block?.position;
  if (position == null || num(position.x) == null || num(position.y) == null || num(position.z) == null) return 1;
  let height = 1;
  let y = position.y - 1;
  for (;;) {
    const below = blockAt(bot, { x: position.x, y, z: position.z });
    if (below == null || stripNamespace(below?.name) !== 'scaffolding') break;
    height += 1;
    y -= 1;
  }
  return height;
}

/** 实体碰撞箱覆盖的方块格；宽高读不到时至少覆盖脚部所在格。 */
function bodyBlockCells(entity: any): BlockCell[] | null {
  const pos = entity?.position;
  const x = num(pos?.x);
  const y = num(pos?.y);
  const z = num(pos?.z);
  if (x == null || y == null || z == null) return null;
  const width = num(entity?.width);
  const height = num(entity?.height);
  const half = width == null ? 0 : Math.max(0, width / 2 - 0.001);
  const top = height == null ? 0 : Math.max(0, height - 0.001);
  const x0 = Math.floor(x - half);
  const x1 = Math.floor(x + half);
  const z0 = Math.floor(z - half);
  const z1 = Math.floor(z + half);
  const y0 = Math.floor(y);
  const y1 = Math.floor(y + top);
  const cells: BlockCell[] = [];
  for (let cx = x0; cx <= x1; cx += 1) {
    for (let cy = y0; cy <= y1; cy += 1) {
      for (let cz = z0; cz <= z1; cz += 1) {
        cells.push({ x: cx, y: cy, z: cz });
      }
    }
  }
  return cells;
}

function bodyIntersectsAnyBlock(bot: any, entity: any, names: ReadonlySet<string>): boolean {
  const cells = bodyBlockCells(entity);
  if (cells == null) return false;
  for (const cell of cells) {
    if (names.has(blockNameAt(bot, cell))) return true;
  }
  return false;
}

function blockProperties(block: any): Record<string, unknown> | null {
  if (block == null) return null;
  const direct = block._properties;
  if (direct != null && typeof direct === 'object') return direct as Record<string, unknown>;
  try {
    if (typeof block.getProperties === 'function') {
      const props = block.getProperties();
      if (props != null && typeof props === 'object') return props as Record<string, unknown>;
    }
  } catch {
    return null;
  }
  return null;
}

function isOpenTrapdoor(props: Record<string, unknown> | null): boolean {
  if (props == null) return false;
  const open = props.open;
  return open === true || open === 'true' || open === 1 || open === '1';
}

/**
 * 脚部所在格是否可攀爬：可攀爬方块名，或 prismarine-physics isOnLadder 的
 * “梯子上方打开且朝向相同的活板门”情形。方块读不到就不算可攀爬。
 */
function isClimbableCell(bot: any, cell: BlockCell): boolean {
  const block = blockAt(bot, cell);
  if (block == null) return false;
  const name = stripNamespace(block.name);
  if (name === '') return false;
  if (CLIMBABLE_BLOCK_NAMES.has(name)) return true;
  if (!name.endsWith('_trapdoor')) return false;
  const below = blockAt(bot, { x: cell.x, y: cell.y - 1, z: cell.z });
  if (below == null || stripNamespace(below.name) !== 'ladder') return false;
  const props = blockProperties(block);
  const belowProps = blockProperties(below);
  if (!isOpenTrapdoor(props)) return false;
  const facing = props?.facing;
  const ladderFacing = belowProps?.facing;
  return typeof facing === 'string' && facing !== '' && facing === ladderFacing;
}

function isActiveEffect(entry: any): boolean {
  if (entry == null) return false;
  const amplifier = entry.amplifier;
  return typeof amplifier !== 'number' || amplifier >= 0;
}

/** 实体是否带有指定药水效果（按注册表 id 读；没有注册表时按名字键/条目 name 字段）。 */
function hasEffect(bot: any, entity: any, effectName: string): boolean {
  const effects = entity?.effects;
  if (effects == null || typeof effects !== 'object') return false;
  const byName = bot?.registry?.effectsByName;
  const descriptor = byName != null && typeof byName === 'object' ? byName[effectName] : null;
  if (descriptor?.id != null) {
    if (isActiveEffect((effects as Record<string, unknown>)[String(descriptor.id)])) return true;
  }
  const canonical = effectName.toLowerCase().replace(/[_\s]/g, '');
  for (const [key, value] of Object.entries(effects as Record<string, unknown>)) {
    const entry = value as { name?: unknown } | null;
    const keyName = stripNamespace(key).toLowerCase().replace(/[_\s]/g, '');
    const entryName = stripNamespace(entry?.name).toLowerCase().replace(/[_\s]/g, '');
    if (keyName === canonical || entryName === canonical) {
      if (isActiveEffect(entry)) return true;
    }
  }
  return false;
}

/**
 * 下落路径上第一个“会接住人的”方块。
 *
 * 与旧 findLandingBlock 的区别：水和细雪/蛛网也是落点，不再跳过；
 * 第一块非空气是岩浆就返回 null——那一下救不了，不要浪费垫具。
 * 方块读不到（null）不跳过未知段去猜下面；方块形状不可读时按实心落点保守处理。
 */
export function findLandingSurface(bot: any): any | null {
  const entity = bot?.entity;
  if (entity?.position == null) return null;
  const pos = entity.position;
  if (num(pos.x) == null || num(pos.y) == null || num(pos.z) == null) return null;
  const rawWidth = num(entity.width);
  // 宽度未知时只看身体正下方一列（不猜 0.6）；真实 bot 有宽度，覆盖整个脚底碰撞箱。
  const half = rawWidth == null ? 0 : Math.max(0, rawWidth / 2 - 0.01);
  const x0 = Math.floor(pos.x - half);
  const x1 = Math.floor(pos.x + half);
  const z0 = Math.floor(pos.z - half);
  const z1 = Math.floor(pos.z + half);
  const minY = num(bot?.game?.minY);
  if (minY == null) return null; // 世界最低高度未知：不猜 -64
  let best: any | null = null;
  let bestY: number | null = null;
  for (let x = x0; x <= x1; x += 1) {
    for (let z = z0; z <= z1; z += 1) {
      for (let y = Math.floor(pos.y); y >= minY; y -= 1) {
        const block = blockAt(bot, { x, y, z });
        if (block == null) break; // 该列方块不可读：不跳过未知段去猜下面
        const name = stripNamespace(block.name);
        if (isPassThrough(name)) continue;
        if (name === 'lava' || name === 'flowing_lava') return null;
        const box = block.boundingBox;
        // 已知空碰撞箱且不是落点名的方块穿过去；形状不可读的方块按落点保守处理。
        if (box === 'empty' && !isLandingName(name)) continue;
        const blockCell = positionCell(block.position);
        if (blockCell == null) break;
        if (bestY == null || blockCell.y > bestY) {
          best = block;
          bestY = blockCell.y;
        }
        break;
      }
    }
  }
  if (best == null || bestY == null) return null;
  if (bestY + 1 >= pos.y) return null; // 已经站在上面，不算坠落
  return best;
}

export interface LandingHit {
  readonly block: any;
  /** null = 落点方块倍率未知（表外方块），不当已知安全落点。 */
  readonly multiplier: number | null;
  readonly fallDistance: number;
}

/** 落点 + 倍率 + 下落距离。 */
export function landingHit(bot: any): LandingHit | null {
  const entity = bot?.entity;
  if (entity?.position == null) return null;
  const pos = entity.position;
  if (num(pos.x) == null || num(pos.y) == null || num(pos.z) == null) return null;
  const block = findLandingSurface(bot);
  if (block == null) return null;
  const blockY = num(block?.position?.y);
  if (blockY == null) return null;
  const name = stripNamespace(block.name);
  const multiplier = landingMultiplier(name, {
    sneaking: isSneaking(bot),
    height: stackHeight(bot, block),
  });
  const fallDistance = pos.y - (blockY + 1);
  if (!Number.isFinite(fallDistance)) return null;
  return { block, multiplier, fallDistance };
}

export interface MlgPlan extends CushionChoice, LandingHit {
  readonly id: string;
}

/**
 * 这一摔要不要落地垫、用哪个。
 *
 * 只负责“物理上能不能救”：先统一排除非坠落/不会积累摔落伤害的状态
 * （着地、入水/岩浆、蛛网、细雪、鞘翅、悬浮/缓降、骑乘、创造/旁观、可攀爬、
 * 向上速度），再看落点倍率、下落距离、背包物品、维度。
 * 不决定“该不该救”（那是反射的本职）。
 */
export function planMlg(bot: any, exclude?: ReadonlySet<string>): MlgPlan | null {
  const entity = bot?.entity;
  if (entity?.position == null) return null;
  const pos = entity.position;
  if (num(pos.x) == null || num(pos.y) == null || num(pos.z) == null) return null;
  if (entity.onGround === true) return null;
  if (entity.isInWater === true) return null;
  if (entity.isInLava === true) return null;
  if (entity.isInWeb === true) return null;
  if (entity.elytraFlying === true) return null;
  if (entity.isInPowderSnow === true) return null;
  if (bot?.vehicle != null || entity.vehicle != null) return null;
  const gameMode = bot?.game?.gameMode;
  if (gameMode === 'creative' || gameMode === 'spectator') return null;
  if (entity.onClimbable === true || entity.isClimbable === true) return null;
  if (hasEffect(bot, entity, 'Levitation')) return null;
  if (hasEffect(bot, entity, 'SlowFalling')) return null;
  if (bodyIntersectsAnyBlock(bot, entity, HELD_BODY_BLOCKS)) return null;
  const feet = positionCell(entity.position);
  if (feet != null && isClimbableCell(bot, feet)) return null;
  // 速度可读且向上 = 不是下落；速度未知/向下/0 都交给落点与实际落差判定（安全方向：不猜没在掉）。
  const velocityY = readVelocityY(entity);
  if (velocityY != null && velocityY > 0) return null;
  const hit = landingHit(bot);
  if (hit == null) return null;
  if (hit.multiplier === 0) return null;
  // 实际摔落伤害按原版 ceil(fallDistance - 3) 结算；3 格整不受伤就不消耗垫具。
  if (fallDamage(hit.fallDistance) <= 0) return null;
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

/** 只有水源方块（water 且 metadata 0）能用桶收；流动水收不了，metadata 读不到不当水源。 */
const isWaterSource = (block: any): boolean => {
  const name = stripNamespace(block?.name);
  return name === 'water' && num(block?.metadata) === 0;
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

const isFluidCushion = (block: any, specId: string): boolean => {
  if (specId === 'powder_snow') return stripNamespace(block?.name) === 'powder_snow';
  // 放置水只认真正的本次水源；流动水（level != 0）不是“自己倒下去的那格”。
  return isWaterSource(block);
};

/**
 * 实体是否已经不在下落：真落地 / 被真实状态接住（水、岩浆、蛛网、细雪、可攀爬）/
 * 速度可读且不再向下。速度未知不当作已落地（继续等/试）；这取代固定 -0.2 速度与等待秒数，
 * 也避免蛛网里每 tick 只减 -0.004 时要等几十秒才靠 onGround 结束。
 */
function isNoLongerFalling(bot: any, entity: any): boolean {
  if (entity == null) return true;
  if (entity.onGround === true) return true;
  if (entity.isInWater === true) return true;
  if (entity.isInLava === true) return true;
  if (entity.isInWeb === true) return true;
  if (entity.isInPowderSnow === true) return true;
  if (entity.onClimbable === true || entity.isClimbable === true) return true;
  const velocityY = readVelocityY(entity);
  if (velocityY != null && velocityY >= 0) return true;
  if (bodyIntersectsAnyBlock(bot, entity, HELD_BODY_BLOCKS)) return true;
  const feet = positionCell(entity.position);
  if (feet != null && isClimbableCell(bot, feet)) return true;
  return false;
}

/** 眼位（脚底位置 + eyeHeight）；位置或眼高读不到返回 null，不猜 1.62。 */
function eyePosition(bot: any): { x: number; y: number; z: number } | null {
  const entity = bot?.entity;
  const pos = entity?.position;
  const x = num(pos?.x);
  const y = num(pos?.y);
  const z = num(pos?.z);
  const eyeHeight = num(entity?.eyeHeight);
  if (x == null || y == null || z == null || eyeHeight == null) return null;
  return { x, y: y + eyeHeight, z };
}

/**
 * 从眼位到目标格中心的网格射线：用世界方块判断是否被实心方块挡住。
 * 返回 true=被挡，false=通畅，null=沿途有方块读不到（未知）。
 */
function rayBlockedByWorld(
  bot: any,
  from: { x: number; y: number; z: number },
  to: { x: number; y: number; z: number },
  target: BlockCell,
): boolean | null {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  const length = Math.hypot(dx, dy, dz);
  if (!Number.isFinite(length)) return null;
  if (length === 0) return false;
  let cell: BlockCell = { x: Math.floor(from.x), y: Math.floor(from.y), z: Math.floor(from.z) };
  if (cell.x === target.x && cell.y === target.y && cell.z === target.z) return false;
  const stepX = Math.sign(dx);
  const stepY = Math.sign(dy);
  const stepZ = Math.sign(dz);
  const deltaX = dx === 0 ? Infinity : 1 / Math.abs(dx);
  const deltaY = dy === 0 ? Infinity : 1 / Math.abs(dy);
  const deltaZ = dz === 0 ? Infinity : 1 / Math.abs(dz);
  let maxX = dx === 0 ? Infinity : (stepX > 0 ? cell.x + 1 - from.x : from.x - cell.x) * deltaX;
  let maxY = dy === 0 ? Infinity : (stepY > 0 ? cell.y + 1 - from.y : from.y - cell.y) * deltaY;
  let maxZ = dz === 0 ? Infinity : (stepZ > 0 ? cell.z + 1 - from.z : from.z - cell.z) * deltaZ;
  let t = 0;
  let first = true;
  while (t <= 1) {
    if (cell.x === target.x && cell.y === target.y && cell.z === target.z) return false;
    if (!first) {
      const block = blockAt(bot, cell);
      if (block == null) return null;
      const name = stripNamespace(block.name);
      if (!isPassThrough(name)) {
        const box = block.boundingBox;
        if (box === 'empty') {
          // 非碰撞方块（水、草等）不挡视线。
        } else if (box === 'block') {
          return true;
        } else {
          return null; // 形状不可读：无法确认视线
        }
      }
    }
    first = false;
    if (maxX <= maxY && maxX <= maxZ) {
      t = maxX;
      cell = { x: cell.x + stepX, y: cell.y, z: cell.z };
      maxX += deltaX;
    } else if (maxY <= maxZ) {
      t = maxY;
      cell = { x: cell.x, y: cell.y + stepY, z: cell.z };
      maxY += deltaY;
    } else {
      t = maxZ;
      cell = { x: cell.x, y: cell.y, z: cell.z + stepZ };
      maxZ += deltaZ;
    }
  }
  return false;
}

type InteractionState = 'ok' | 'wait' | 'fail';

/**
 * 目标格交互可达性：
 *   - 距离按 eye 到目标格中心 <= 原版 4.5 格（游戏事实）；超出时返回 wait（下坠中可能进入距离）
 *   - 视线优先用 bot.canSeeBlock；没有该 API 就用自己的网格射线检查；
 *   - 读不到位置/眼高/视线，或视线确定被挡，返回 fail，不放行假动作。
 */
function interactionState(bot: any, block: any, target: BlockCell): InteractionState {
  const eye = eyePosition(bot);
  if (eye == null) return 'fail';
  const center = cellCenter(target);
  const reach = Math.hypot(center.x - eye.x, center.y - eye.y, center.z - eye.z);
  if (!Number.isFinite(reach)) return 'fail';
  if (reach > BLOCK_INTERACTION_REACH) return 'wait';
  if (typeof bot?.canSeeBlock === 'function') {
    try {
      return bot.canSeeBlock(block) === true ? 'ok' : 'fail';
    } catch {
      return 'fail';
    }
  }
  return rayBlockedByWorld(bot, eye, center, target) === false ? 'ok' : 'fail';
}

/** 挂 bot 事件监听并返回解除函数；无法解除就不挂，避免留下永久监听。 */
function addBotListener(bot: any, event: string, handler: (...args: any[]) => void): (() => void) | null {
  const canRemove = typeof bot?.off === 'function' || typeof bot?.removeListener === 'function';
  if (typeof bot?.on !== 'function' || !canRemove) return null;
  try {
    bot.on(event, handler);
  } catch {
    return null;
  }
  return () => removeBotListener(bot, event, handler);
}

function removeBotListener(bot: any, event: string, handler: (...args: any[]) => void): void {
  try {
    if (typeof bot?.off === 'function') bot.off(event, handler);
    else if (typeof bot?.removeListener === 'function') bot.removeListener(event, handler);
  } catch {
    // 清理失败不抛出。
  }
}

type AwaitResult<T> = { aborted: false; value: T } | { aborted: true };

/** 等 promise，同时在 abort 时立刻返回（迟到的 rejection 已在内部消化）。 */
async function awaitOrAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<AwaitResult<T>> {
  void promise.catch(() => {});
  if (signal == null) return { aborted: false, value: await promise };
  if (signal.aborted) return { aborted: true };
  let onAbort: (() => void) | null = null;
  const aborted = new Promise<AwaitResult<T>>((resolve) => {
    onAbort = () => resolve({ aborted: true });
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([promise.then((value) => ({ aborted: false as const, value })), aborted]);
  } finally {
    if (onAbort != null) signal.removeEventListener('abort', onAbort);
  }
}

/** 等一个游戏刻；abort 时立刻返回。 */
async function waitOneTick(bot: any, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return;
  if (typeof bot?.waitForTicks !== 'function') throw new Error('bot 不支持 waitForTicks');
  await awaitOrAbort(
    Promise.resolve().then(() => bot.waitForTicks(1)),
    signal,
  );
}

async function pulseJump(bot: any, signal?: AbortSignal): Promise<void> {
  let started = false;
  try {
    bot.setControlState?.('jump', true);
    started = true;
  } catch {
    // 没有控制器就算了。
  }
  try {
    await waitOneTick(bot, signal);
  } finally {
    if (started) {
      try {
        bot.setControlState?.('jump', false);
      } catch {
        // 没有控制器就算了。
      }
    }
  }
}

/**
 * 从细雪里跳出来；只有真实回读身体（脚/身体格）都不再是 powder_snow 才算成功。
 * abort 时立刻返回 false（并松开跳跃键）。
 */
async function jumpOutOfPowderSnow(bot: any, signal?: AbortSignal): Promise<boolean> {
  let jumping = false;
  try {
    while (!signal?.aborted) {
      const entity = bot.entity;
      if (entity == null) return false;
      if (!bodyIntersectsAnyBlock(bot, entity, new Set(['powder_snow']))) return true;
      const beforeY = num(entity.position?.y);
      if (!jumping) {
        try {
          bot.setControlState?.('jump', true);
          jumping = true;
        } catch {
          return false;
        }
      }
      await waitOneTick(bot, signal);
      if (signal?.aborted) return false;
      const after = bot.entity;
      if (after == null) return false;
      if (!bodyIntersectsAnyBlock(bot, after, new Set(['powder_snow']))) return true;
      const afterY = num(after.position?.y);
      const velocityY = readVelocityY(after);
      // 跳了几 tick 还在细雪里且没有上升：被挡住跳不出去，按要求返回失败。
      if (beforeY != null && afterY != null && afterY <= beforeY && (velocityY == null || velocityY <= 0)) {
        return false;
      }
    }
    return false;
  } finally {
    if (jumping) {
      try {
        bot.setControlState?.('jump', false);
      } catch {
        // 没有控制器就算了。
      }
    }
  }
}

/** 订阅 1.21.4 的 block_changed_ack（协议包名 acknowledge_player_digging，字段 sequenceId）。 */
function subscribeUseAcks(bot: any): { read: () => number | null; close: () => void } {
  const client = bot?._client;
  if (client == null || typeof client.on !== 'function') {
    return { read: () => null, close: () => {} };
  }
  let highest: number | null = null;
  const onAck = (packet: any): void => {
    const raw = packet?.sequenceId;
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      highest = highest == null ? raw : Math.max(highest, raw);
    }
  };
  const cleanup = (): void => {
    try {
      if (typeof client.off === 'function') client.off('acknowledge_player_digging', onAck);
      else if (typeof client.removeListener === 'function') client.removeListener('acknowledge_player_digging', onAck);
    } catch {
      // 解除失败不抛出。
    }
  };
  if (typeof client.off !== 'function' && typeof client.removeListener !== 'function') {
    // 不能解除监听就不挂，避免留下永久监听。
    return { read: () => null, close: () => {} };
  }
  try {
    client.on('acknowledge_player_digging', onAck);
  } catch {
    return { read: () => null, close: () => {} };
  }
  return { read: () => highest, close: cleanup };
}

/** 调用 bot.activateItem 并捕获它实际取用的 block-change sequence（1.21.4 use_item 包自带）。 */
function sendUseItem(bot: any): { sequence: number | null } {
  const original = bot?._nextSequence;
  if (typeof original !== 'function') {
    bot.activateItem();
    return { sequence: null };
  }
  const hadOwn = Object.prototype.hasOwnProperty.call(bot, '_nextSequence');
  let sequence: number | null = null;
  bot._nextSequence = function (...args: unknown[]) {
    const value = original.apply(bot, args);
    if (typeof value === 'number' && Number.isFinite(value)) sequence = value;
    return value;
  };
  try {
    bot.activateItem();
  } finally {
    if (hadOwn) bot._nextSequence = original;
    else delete bot._nextSequence;
  }
  return { sequence };
}

/**
 * 落地后把水收回来：等站稳 → 核对实际放置格 → 装备空桶 → 看准 → 用桶。
 *
 * 状态驱动重试（直到水源消失/被拒绝或取消信号中止），不设固定时限/次数。
 * 先做所有有事实依据的可判定失败退出：
 *   - 空桶不在背包（槽位包未到则状态驱动等待，不立刻 false）；
 *   - 空桶不在主手；
 *   - 实际距离超过原版方块交互距离 4.5 格（eye 到水源中心）；
 *   - 视线/瞄准不可达（bot.canSeeBlock 或自己算射线；读不到按未知，不放行假动作）；
 *   - 放置格不再是水源：变成流动水/别的方块不是“收回”，不能报 true；变成空气才算收回。
 *
 * 服务端回执：1.21.4 协议里 use_item 携带 block-change sequence，服务端用
 * ClientboundBlockChangedAckPacket（minecraft-data 包名 acknowledge_player_digging，
 * 字段 sequenceId）确认处理到哪个 sequence（mineflayer 自身不消费它）。收到覆盖本次
 * use_item 的 ack 后若方块仍是水源，说明服务端已处理但拒绝了交互（如保护区域/权限），
 * 可无超时地退出。ack 只覆盖到“服务端已处理”；若服务端/代理从不发送该 ack（或
 * bot._client 不可用），仍不存在非任意的“拒绝 vs 尚未回包”判定——此时不发明时间/
 * 次数上限，只能由取消信号或世界状态变化结束（留给用户裁决是否允许有界重试/解耦反射）。
 */
async function pickUpWater(
  bot: any,
  placement: { x: number; y: number; z: number } | null,
  signal?: AbortSignal,
): Promise<boolean> {
  if (placement == null) return false;
  if (typeof bot.activateItem !== 'function') return false;
  let settled = false;
  while (!signal?.aborted) {
    const entity = bot.entity;
    if (entity == null) return false;
    if (isNoLongerFalling(bot, entity)) {
      settled = true;
      break;
    }
    await waitOneTick(bot, signal);
  }
  if (!settled || signal?.aborted) return false;
  if (findWaterSource(bot, placement) == null) return false; // 进入回收时本次水源已不在：未收回
  const acks = subscribeUseAcks(bot);
  let issuedUse = false;
  let lastSequence: number | null = null;
  let ackSettled = false;
  try {
    while (!signal?.aborted) {
      const cellBlock = blockAt(bot, placement);
      if (cellBlock == null) return false; // 放置格读不到：不猜成功
      const blockName = stripNamespace(cellBlock.name);
      if (isWaterSource(cellBlock)) {
        // 仍是本次放置的水源，继续尝试/等待。
      } else if (isPassThrough(blockName)) {
        // 只有确实用空桶交互过之后变为空气才算收回；否则视为水源自行消失、未收回。
        return issuedUse;
      } else {
        // 流动水或被别的方块覆盖：不是成功收回，绝不能报 true。
        return false;
      }
      const ack = acks.read();
      if (lastSequence != null && ack != null && ack >= lastSequence) {
        if (ackSettled) {
          // 服务端已处理这次 use_item（sequence 已确认），又过一个游戏刻方块仍是水源：
          // 交互被拒绝（例如保护区域/权限），不是“尚未回包”。
          return false;
        }
        ackSettled = true;
        await waitOneTick(bot, signal);
        continue;
      }
      const empty = findInventoryItemByName(bot, ['bucket']);
      if (empty == null) {
        // 放置水后空桶槽位包可能还没到：状态驱动等待，不立刻 false、不设隐藏超时。
        await waitOneTick(bot, signal);
        continue;
      }
      if (stripNamespace(bot.heldItem?.name) !== 'bucket') {
        try {
          const equipped = await awaitOrAbort(
            Promise.resolve().then(() => bot.equip(empty, 'hand')),
            signal,
          );
          if (equipped.aborted) return false;
        } catch {
          return false;
        }
        if (signal?.aborted) return false;
        if (stripNamespace(bot.heldItem?.name) !== 'bucket') {
          // equip 已等到窗口同步，主手仍不是空桶：空桶不在主手，不能按旧手持物发包。
          return false;
        }
      }
      const source = findWaterSource(bot, placement);
      if (source == null) continue; // 状态变化在下一轮顶部按真实方块分类
      if (interactionState(bot, source, placement) !== 'ok') return false;
      const target = source.position.offset(0.5, 0.5, 0.5);
      try {
        const looked = await awaitOrAbort(
          Promise.resolve().then(() => bot.lookAt(target, true)),
          signal,
        );
        if (looked.aborted) return false;
      } catch {
        return false; // 瞄准失败：不按旧朝向发 use_item
      }
      if (signal?.aborted) return false;
      if (findWaterSource(bot, placement) == null) continue; // 动作时刻再核对仍是水源
      let sent: { sequence: number | null };
      try {
        sent = sendUseItem(bot);
      } catch {
        return false;
      }
      issuedUse = true;
      lastSequence = sent.sequence;
      ackSettled = false;
      await waitOneTick(bot, signal);
    }
    return false;
  } finally {
    acks.close();
  }
}

/**
 * 对准目标（不等 promise）。
 *
 * 用 bot.look(..., force=true)：它同步更新 entity.yaw/pitch，包由 physics 下一 tick 发出；
 * 自己 client.write('look') 在 1.21.3+ 需要 MovementFlags，手写容易错。
 * 返回是否真的成功瞄准：位置/眼高读不到、没有 look 或计算出错都返回 false，
 * 调用方不得继续发放置包/activateItem。
 */
function lookAtFast(bot: any, target: { x: number; y: number; z: number }): boolean {
  try {
    const entity = bot?.entity;
    const pos = entity?.position;
    const x = num(pos?.x);
    const y = num(pos?.y);
    const z = num(pos?.z);
    const eyeHeight = num(entity?.eyeHeight);
    if (x == null || y == null || z == null || eyeHeight == null) return false;
    if (typeof bot?.look !== 'function') return false;
    const dx = target.x - x;
    const dy = target.y - (y + eyeHeight);
    const dz = target.z - z;
    const yaw = Math.atan2(-dx, -dz);
    const pitch = Math.atan2(dy, Math.sqrt(dx * dx + dz * dz));
    if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) return false;
    const pending = bot.look(yaw, pitch, true);
    if (pending != null && typeof pending.catch === 'function') void pending.catch(() => {});
    return true;
  } catch {
    return false;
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

async function equipItem(bot: any, name: string, signal?: AbortSignal): Promise<boolean> {
  try {
    const item = findInventoryItemByName(bot, [name]);
    if (item == null) return false;
    const result = await awaitOrAbort(
      Promise.resolve().then(() => bot.equip(item, 'hand')),
      signal,
    );
    if (result.aborted) return false;
    // 主手回读确认真的换成了该物品；主手读不到不算成功。
    return stripNamespace(bot.heldItem?.name) === stripNamespace(name);
  } catch {
    return false;
  }
}

/** 水面/细雪：每 tick 瞄准并 activateItem，只认真实世界回读的对应流体。 */
async function executeFluid(bot: any, plan: MlgPlan, signal?: AbortSignal): Promise<boolean> {
  if (typeof bot.activateItem !== 'function') return false;
  const bucketName = plan.spec.id === 'powder_snow' ? 'powder_snow_bucket' : 'water_bucket';
  if (!(await equipItem(bot, bucketName, signal))) return false;
  if (signal?.aborted) return false;
  freezeBody(bot);
  const attempted = new Map<string, BlockCell>();
  let placement: BlockCell | null = null;
  let verified = false;
  while (!signal?.aborted) {
    const entity = bot.entity;
    if (entity == null) break;
    for (const cell of attempted.values()) {
      if (isFluidCushion(blockAt(bot, cell), plan.spec.id)) {
        placement = cell;
        verified = true;
        break;
      }
    }
    if (verified) break;
    if (isNoLongerFalling(bot, entity)) break;
    const landing = findLandingSurface(bot);
    if (landing == null) break;
    const cell = targetCellOn(landing);
    if (cell == null) break;
    freezeBody(bot);
    if (!lookAtFast(bot, { x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5 })) return false;
    if (signal?.aborted) break;
    try {
      bot.activateItem();
      attempted.set(cellKey(cell), cell);
    } catch {
      // 这一 tick 发不出去，下一 tick 继续。
    }
    await waitOneTick(bot, signal);
  }
  if (!verified || placement == null || signal?.aborted) return false;
  if (plan.spec.id === 'powder_snow') {
    // 细雪会冻人：等真正落地/落入细雪后再跳出来，不在半空提前结束。
    let settled = false;
    while (!signal?.aborted) {
      const entity = bot.entity;
      if (entity == null) return false;
      if (isNoLongerFalling(bot, entity)) {
        settled = true;
        break;
      }
      await waitOneTick(bot, signal);
    }
    if (!settled || signal?.aborted) return false;
    return jumpOutOfPowderSnow(bot, signal);
  }
  return pickUpWater(bot, placement, signal);
}

/**
 * 可被 abort 立刻中止的挖掘：取消时调用 stopDigging() 并返回 false；
 * 迟到的 dig promise 拒绝已在内部消化，不变成未处理拒绝。
 */
async function digWithAbort(bot: any, block: any, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return false;
  if (typeof bot.dig !== 'function') return false;
  const digging = Promise.resolve().then(() => bot.dig(block));
  void digging.catch(() => {});
  if (signal == null) {
    try {
      await digging;
      return true;
    } catch {
      return false;
    }
  }
  let onAbort: (() => void) | null = null;
  const aborted = new Promise<false>((resolve) => {
    onAbort = () => {
      try {
        bot.stopDigging?.();
      } catch {
        // 停止挖掘失败也不抛出，仍然按取消退出。
      }
      resolve(false);
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([
      digging.then(
        () => true,
        () => false,
      ),
      aborted,
    ]);
  } finally {
    if (onAbort != null) signal.removeEventListener('abort', onAbort);
  }
}

/** 实心垫块：在落点方块上放一块（脚手架放两块并潜行），回读名字匹配才算成功。 */
async function executeBlock(bot: any, plan: MlgPlan, signal?: AbortSignal): Promise<boolean> {
  if (typeof bot.placeBlock !== 'function') return false;
  const itemName = plan.item;
  if (!(await equipItem(bot, itemName, signal))) return false;
  if (signal?.aborted) return false;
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
  const expected = stripNamespace(itemName);
  const attempted = new Map<string, BlockCell>();
  let inFlight = false;
  let placedCell: BlockCell | null = null;
  const startPlacement = (reference: any, cell: BlockCell): void => {
    // 每个目标格只保留一个 in-flight placeBlock：先登记格，未 settle 不重发。
    inFlight = true;
    attempted.set(cellKey(cell), cell);
    try {
      const pending = bot.placeBlock(reference, new Vec3(0, 1, 0));
      if (pending != null && typeof pending.then === 'function') {
        void Promise.resolve(pending)
          .then(
            () => undefined,
            () => undefined,
          )
          .finally(() => {
            inFlight = false;
          });
      } else {
        inFlight = false;
      }
    } catch {
      inFlight = false; // 同步失败：下一 tick 再按条件尝试
    }
  };
  const findPlaced = (): BlockCell | null => {
    for (const cell of attempted.values()) {
      if (matchesPlacedBlock(bot, cell, expected)) return cell;
    }
    return null;
  };
  try {
    while (!signal?.aborted) {
      const found = findPlaced();
      if (found != null) {
        placedCell = found;
        break;
      }
      const entity = bot.entity;
      if (entity == null) return false;
      if (isNoLongerFalling(bot, entity)) return false;
      const landing = findLandingSurface(bot);
      if (landing == null) return false;
      const cell = targetCellOn(landing);
      if (cell == null) return false;
      if (inFlight) {
        await waitOneTick(bot, signal);
        continue;
      }
      // 只在真实交互距离且瞄准成功时发；距离外等下一 tick（下坠中会进入距离），
      // 位置/眼高读不到或瞄准失败则不发放置包并如实失败。
      const interaction = interactionState(bot, landing, cell);
      if (interaction === 'wait') {
        await waitOneTick(bot, signal);
        continue;
      }
      if (interaction === 'fail') return false;
      if (!lookAtFast(bot, { x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5 })) return false;
      if (signal?.aborted) return false;
      startPlacement(landing, cell);
      await waitOneTick(bot, signal);
    }
    if (placedCell == null || signal?.aborted) return false;
    if (plan.spec.id === 'scaffolding') {
      // 两层脚手架才保证任意高度免伤；第二层放不上就按失败处理，不假装成功。
      const secondCell: BlockCell = { x: placedCell.x, y: placedCell.y + 1, z: placedCell.z };
      let secondPlaced = false;
      while (!signal?.aborted) {
        if (matchesPlacedBlock(bot, secondCell, expected)) {
          secondPlaced = true;
          break;
        }
        const entity = bot.entity;
        if (entity == null) return false;
        if (isNoLongerFalling(bot, entity)) return false;
        if (inFlight) {
          await waitOneTick(bot, signal);
          continue;
        }
        const reference = blockAt(bot, placedCell);
        if (reference == null) return false;
        const interaction = interactionState(bot, reference, secondCell);
        if (interaction === 'wait') {
          await waitOneTick(bot, signal);
          continue;
        }
        if (interaction === 'fail') return false;
        if (!lookAtFast(bot, { x: secondCell.x + 0.5, y: secondCell.y, z: secondCell.z + 0.5 })) return false;
        if (signal?.aborted) return false;
        startPlacement(reference, secondCell);
        await waitOneTick(bot, signal);
      }
      if (!secondPlaced || signal?.aborted) return false;
    }
    // 等着陆/被接住（水、蛛网、细雪、可攀爬等真实状态），再做落地后的清理；不设固定等待秒数。
    while (!signal?.aborted) {
      const entity = bot.entity;
      if (entity == null) return false;
      if (isNoLongerFalling(bot, entity)) break;
      await waitOneTick(bot, signal);
    }
    if (signal?.aborted) return false;
    if (plan.spec.id === 'slime') await pulseJump(bot, signal);
    if (plan.spec.id === 'cobweb') {
      const web = blockAt(bot, placedCell);
      if (stripNamespace(web?.name) === 'cobweb') {
        clearStuckPathfinderMining(bot);
        await digWithAbort(bot, web, signal);
      }
    }
    return !signal?.aborted;
  } finally {
    try {
      bot.setControlState?.('sneak', false);
    } catch {
      // 没控制器就算了。
    }
  }
}

function sameEntity(a: any, b: any): boolean {
  if (a == null || b == null) return false;
  if (a === b) return true;
  return a.id != null && b.id != null && a.id === b.id;
}

function isTrackedBoat(bot: any, boat: any): boolean {
  if (boat == null) return false;
  if (boat.isValid === false) return false;
  const entities = bot?.entities;
  if (entities != null && typeof entities === 'object') {
    if (boat.id == null) return false;
    return entities[boat.id] === boat;
  }
  return true;
}

function isMounted(bot: any, boat: any): boolean {
  if (sameEntity(bot?.vehicle, boat)) return true;
  if (sameEntity(bot?.entity?.vehicle, boat)) return true;
  const passengers = boat?.passengers;
  return Array.isArray(passengers) && passengers.some((passenger: any) => sameEntity(passenger, bot?.entity));
}

function snapshotEntityIds(bot: any): Set<string> {
  const ids = new Set<string>();
  const entities = bot?.entities;
  if (entities != null && typeof entities === 'object') {
    for (const [key, entity] of Object.entries(entities as Record<string, any>)) {
      ids.add(String(entity?.id ?? key));
    }
  }
  return ids;
}

/** 新出现、名称属于手持船物品对应实体名、位于目标格或水平相邻 3×3 同 y 格内的实体。 */
function matchesNewBoat(entity: any, beforeIds: ReadonlySet<string>, expectedName: string, target: BlockCell): boolean {
  if (entity == null) return false;
  if (entity.isValid === false) return false;
  if (entity.id == null) return false; // 没有 id 无法证明是新出现的实体
  if (beforeIds.has(String(entity.id))) return false;
  if (stripNamespace(entity.name) !== expectedName) return false;
  const cell = positionCell(entity.position);
  if (cell == null) return false;
  if (cell.y !== target.y) return false;
  return Math.abs(cell.x - target.x) <= 1 && Math.abs(cell.z - target.z) <= 1;
}

function findNewBoat(
  bot: any,
  beforeIds: ReadonlySet<string>,
  expectedName: string,
  target: BlockCell,
  spawnCandidates: readonly any[],
): any | null {
  for (const candidate of spawnCandidates) {
    if (matchesNewBoat(candidate, beforeIds, expectedName, target)) return candidate;
  }
  const entities = bot?.entities;
  if (entities != null && typeof entities === 'object') {
    for (const entity of Object.values(entities as Record<string, any>)) {
      if (matchesNewBoat(entity, beforeIds, expectedName, target)) return entity;
    }
  }
  return null;
}

function lookPointForBoat(boat: any): { x: number; y: number; z: number } | null {
  const p = boat?.position;
  const x = num(p?.x);
  const y = num(p?.y);
  const z = num(p?.z);
  if (x == null || y == null || z == null) return null;
  return { x, y, z };
}

/**
 * 堕落后的迟到骑乘回包清理：abort/落地时 mount 包已经发出但还没收到 attach；
 * 若之后服务端终于把 bot 挂到这条船上，立刻 dismount 并解除监听。
 * 同一个 bot 只保留一个 watcher；船消失/死亡/已骑上处理后解除，不留永久监听。
 */
const lateMountWatchers = new WeakMap<object, () => void>();

function armLateMountCleanup(bot: any, boat: any): void {
  if (bot == null || typeof bot !== 'object') return;
  const previous = lateMountWatchers.get(bot);
  if (previous != null) previous();
  const cleanups: Array<() => void> = [];
  const detach = (): void => {
    for (const cleanup of cleanups.splice(0)) cleanup();
    if (lateMountWatchers.get(bot) === detach) lateMountWatchers.delete(bot);
  };
  const check = (): void => {
    if (!isTrackedBoat(bot, boat)) {
      detach();
      return;
    }
    if (!isMounted(bot, boat)) return;
    try {
      bot.dismount?.();
    } catch {
      // 清理失败不抛出。
    }
    detach();
  };
  const listeners: Array<[string, (...args: any[]) => void]> = [
    ['mount', check],
    ['physicsTick', check],
    ['death', detach],
  ];
  for (const [event, handler] of listeners) {
    const cleanup = addBotListener(bot, event, handler);
    if (cleanup != null) cleanups.push(cleanup);
  }
  if (cleanups.length === 0) return; // 无法监听或无法解除：不挂，避免泄漏
  lateMountWatchers.set(bot, detach);
  check();
}

/** 等待骑乘阶段的进展：被 mount/dismount/physicsTick 事件、下一游戏刻或 abort 唤醒。 */
async function waitForMountProgress(bot: any, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return;
  const cleanups: Array<() => void> = [];
  let resolveWake: (() => void) | null = null;
  const wake = new Promise<void>((resolve) => {
    resolveWake = resolve;
  });
  const finish = (): void => {
    resolveWake?.();
  };
  for (const event of ['mount', 'dismount', 'physicsTick']) {
    const cleanup = addBotListener(bot, event, finish);
    if (cleanup != null) cleanups.push(cleanup);
  }
  if (signal != null) {
    const onAbort = (): void => finish();
    if (signal.aborted) finish();
    else {
      signal.addEventListener('abort', onAbort, { once: true });
      cleanups.push(() => signal.removeEventListener('abort', onAbort));
    }
  }
  const tick =
    typeof bot?.waitForTicks === 'function'
      ? Promise.resolve()
          .then(() => bot.waitForTicks(1))
          .then(
            () => undefined,
            () => undefined,
          )
      : Promise.resolve();
  try {
    await Promise.race([wake, tick]);
  } finally {
    for (const cleanup of cleanups) cleanup();
  }
}

/**
 * 船：走 mineflayer 1.21.4 的真实发包路径（use_item_on + use_item），不调用
 * bot.placeEntity（它等待旧实体名 boat、对 bamboo_raft 直接 assert 失败，且每次挂 5 秒
 * 定时器与监听器）。先注册 entitySpawn / 每 tick 扫描 bot.entities，只认新出现且名称
 * 为手持船物品对应实体名（oak_boat / bamboo_raft ...）、位于目标格或水平相邻 3×3 同 y
 * 格的实体（服务端会按碰撞把船挪到相邻格）。同一目标格只发一次，不按时间重试；
 * 目标格改变才重新尝试新一轮，落地/取消即返回失败。
 */
async function executeEntity(bot: any, plan: MlgPlan, signal?: AbortSignal): Promise<boolean> {
  if (
    typeof bot._genericPlace !== 'function' ||
    typeof bot.activateItem !== 'function' ||
    typeof bot.mount !== 'function'
  ) {
    return false;
  }
  if (!(await equipItem(bot, plan.item, signal))) return false;
  if (signal?.aborted) return false;
  freezeBody(bot);
  // 1.21.4 实体名与物品名一致（oak_boat / spruce_boat / bamboo_raft / pale_oak_boat ...）。
  const expectedName = stripNamespace(plan.item);
  const spawnCandidates: any[] = [];
  const onEntitySpawn = (entity: any): void => {
    if (entity != null) spawnCandidates.push(entity);
  };
  const spawnCleanup = addBotListener(bot, 'entitySpawn', onEntitySpawn);
  let boat: any = null;
  let mountSent = false;
  let dismountIssued = false;
  try {
    let sentTargetKey: string | null = null;
    let currentTarget: BlockCell | null = null;
    let currentBeforeIds: Set<string> | null = null;
    const syncBoat = (): any | null => {
      if (currentTarget == null || currentBeforeIds == null) return null;
      return findNewBoat(bot, currentBeforeIds, expectedName, currentTarget, spawnCandidates);
    };
    while (!signal?.aborted) {
      const found = syncBoat();
      if (found != null) {
        boat = found;
        break;
      }
      const entity = bot.entity;
      if (entity == null) break;
      if (isNoLongerFalling(bot, entity)) break;
      const landing = findLandingSurface(bot);
      if (landing == null) break;
      const target = targetCellOn(landing);
      if (target == null) break;
      const key = cellKey(target);
      if (key !== sentTargetKey) {
        // 只有真实交互距离内且瞄准成功才发；距离外等下一 tick，读不到/瞄准失败如实失败。
        const interaction = interactionState(bot, landing, target);
        if (interaction === 'wait') {
          await waitOneTick(bot, signal);
          continue;
        }
        if (interaction === 'fail') return false;
        if (!lookAtFast(bot, { x: target.x + 0.5, y: target.y, z: target.z + 0.5 })) return false;
        if (signal?.aborted) break;
        const beforeIds = snapshotEntityIds(bot);
        sentTargetKey = key;
        currentTarget = target;
        currentBeforeIds = beforeIds;
        spawnCandidates.length = 0;
        try {
          const placed = await awaitOrAbort(
            Promise.resolve().then(() =>
              bot._genericPlace(landing, new Vec3(0, 1, 0), { swingArm: 'right', forceLook: 'ignore' }),
            ),
            signal,
          );
          if (placed.aborted) break;
        } catch {
          // 发包前置失败：不假装成功，由 mlgWithBest 换下一种垫具。
          return false;
        }
        if (signal?.aborted) break;
        try {
          // 与 mineflayer place_entity.js 一致：第二个 use_item 包（1.21.2+ rotation 自带）。
          bot.activateItem();
        } catch {
          // use_item 发不出去也不再对同一目标格重发，避免重复船只；等实体回读/落地。
        }
        const afterSend = syncBoat();
        if (afterSend != null) {
          boat = afterSend;
          break;
        }
      }
      await waitOneTick(bot, signal);
      const afterTick = syncBoat();
      if (afterTick != null) {
        boat = afterTick;
        break;
      }
    }
    if (boat == null || signal?.aborted) return false;
    // 骑上去：未骑上时才发 mount，确认 isMounted 回读；落地/取消/船消失即停。
    let mounted = isMounted(bot, boat);
    while (!mounted && !signal?.aborted) {
      const entity = bot.entity;
      if (entity == null) break;
      if (isNoLongerFalling(bot, entity)) break;
      if (!isTrackedBoat(bot, boat)) break;
      const point = lookPointForBoat(boat);
      if (point == null) break;
      if (!lookAtFast(bot, point)) break;
      if (signal?.aborted) break;
      try {
        bot.mount(boat);
        mountSent = true;
      } catch {
        // 这一 tick 发不出去，下一 tick 再试。
      }
      await waitForMountProgress(bot, signal);
      mounted = isMounted(bot, boat);
    }
    if (!mounted) return false;
    dismountIssued = true;
    try {
      bot.dismount?.();
    } catch {
      // 下船失败不改变已经确认的骑乘成功。
    }
    return !signal?.aborted;
  } finally {
    spawnCleanup?.();
    if (boat != null) {
      if (!dismountIssued && isMounted(bot, boat)) {
        try {
          bot.dismount?.();
        } catch {
          // 清理失败不抛出。
        }
        dismountIssued = true;
      }
      if (mountSent && !dismountIssued) {
        armLateMountCleanup(bot, boat);
      }
    }
  }
}

async function execute(bot: any, plan: MlgPlan, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return false;
  if (typeof bot?.waitForTicks !== 'function') return false;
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
 * 执行一次落地垫。返回是否真的成功（世界回读确认放置/骑乘，且清理如实完成）。
 *
 * 某种垫具放不上去就把该物品加入排除集，再选下一件，直到没有可用候选；
 * 不限制尝试种类数。
 */
export async function mlgWithBest(bot: any, signal?: AbortSignal): Promise<boolean> {
  const excluded = new Set<string>();
  for (;;) {
    if (signal?.aborted) return false;
    const plan = planMlg(bot, excluded);
    if (plan == null) return false;
    const ok = await execute(bot, plan, signal);
    if (ok) return true;
    excluded.add(plan.item);
  }
}

export { fallDamage, CUSHION_ITEMS };
