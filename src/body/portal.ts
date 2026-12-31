/**
 * BuildNetherPortal：把最费力的建门机械劳动脚本化。
 *
 * 只做三件事：在主世界自动选址 → 用 10 个岩浆桶/1 个水桶浇筑黑曜石门框 → 点亮并走进下界。
 * 不找岩浆、不合成桶/打火石、不打怪；材料不够就拒绝开工。
 *
 * 关键约束：
 *   - 每阶段都按世界状态校验（不是只等固定时间），失败保留现场；
 *   - 所有等待都由真实状态驱动并响应 context.signal 取消，不设隐藏等待/重试上限；
 *   - 动作前做真实可判定性检查（手持物、交互距离、视线、目标格状态），动作后按世界状态收口；
 *   - 寻路失败只降级为原地尝试，但会明确写入最终回执的“过程提示”；
 *   - checkpoint 按“阶段 + 门框格序号”上报，resume 先读世界再继续；
 *   - stop 只收水/停手，不拆已经生成的 obsidian。
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { createRequire } from 'node:module';
import {
  isAbortedError,
  isHealthDrop,
  isNavigationUnavailable,
  withAbort,
  type ActionContext,
} from '../shared/body.ts';
import { waterEvaporatesIn } from './hazards.ts';
import { countInventoryByName, findInventoryItemByName, inventoryItems, stripNamespace } from './items.ts';
import { navTargets, navigatorFor, type NavTarget } from './navigator.ts';

const require = createRequire(import.meta.url);
const { Vec3 } = require('vec3') as { Vec3: new (x: number, y: number, z: number) => any };

export type PortalAxis = 'x' | 'z';
export interface PortalSite {
  readonly origin: { x: number; y: number; z: number };
  readonly axis: PortalAxis;
}

export interface PortalCheckpoint {
  readonly phase?: string;
  readonly site?: PortalSite;
  readonly index?: number;
}

interface Cell {
  x: number;
  y: number;
  z: number;
  dx: number;
  dy: number;
}

const MOLD_NAMES = ['dirt', 'cobblestone', 'stone', 'cobbled_deepslate', 'deepslate', 'netherrack'];
const REPLACEABLE = new Set([
  'air',
  'cave_air',
  'void_air',
  'short_grass',
  'tall_grass',
  'fern',
  'large_fern',
  'snow',
  'vine',
  'torch',
  'wall_torch',
  'redstone_torch',
  'dead_bush',
  'seagrass',
]);

/** 文档契约：走进门内等待传送最多约 12 秒（80 轮、每轮 3 游戏刻）。 */
const ENTER_ROUNDS = 80;
const ENTER_TICKS_PER_ROUND = 3;

/** 玩家方块交互的实际可及距离（与 mineBlock/useEntity 的判定一致）。 */
const INTERACTION_REACH = 4.5;

/** 无四角的 10 格门框（dx 0..3，dy 0..4）。 */
export const FRAME_CELLS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [2, 0],
  [0, 1],
  [0, 2],
  [0, 3],
  [3, 1],
  [3, 2],
  [3, 3],
  [1, 4],
  [2, 4],
];

/** 2×3 开口。 */
export const OPENING_CELLS: ReadonlyArray<readonly [number, number]> = [
  [1, 1],
  [2, 1],
  [1, 2],
  [2, 2],
  [1, 3],
  [2, 3],
];

type EquipResult = { ok: true } | { ok: false; reason: string };
interface PickWaterResult {
  ok: boolean;
  scooped: number;
  remaining: number;
  heldFull: boolean;
  reason: string;
}
type PlaceResult = { ok: true } | { ok: false; error: string };

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function checkAbort(context: ActionContext): void {
  if (context.signal.aborted) throw new Error('aborted');
}

function note(notes: string[], text: string): void {
  if (!notes.includes(text)) notes.push(text);
}

function withNotes(text: string, notes: readonly string[]): string {
  return notes.length === 0 ? text : `${text}；过程提示：${notes.join('；')}`;
}

function blockAt(bot: any, cell: { x: number; y: number; z: number }): any | null {
  try {
    return bot.blockAt(new Vec3(cell.x, cell.y, cell.z));
  } catch {
    // 方块读取失败统一返回 null，调用方必须按“读不到”处理，不能当成功。
    return null;
  }
}

function isSolid(block: any): boolean {
  return String(block?.boundingBox ?? '') === 'block';
}

function isLiquidName(name: string): boolean {
  return name === 'water' || name === 'flowing_water' || name === 'lava' || name === 'flowing_lava';
}

function isAirName(name: string): boolean {
  return name === 'air' || name === 'cave_air' || name === 'void_air';
}

function isWaterSource(block: any): boolean {
  return stripNamespace(block?.name) === 'water' && Number(block?.metadata ?? -1) === 0;
}

function isReplaceable(block: any): boolean {
  if (block == null) return false;
  const name = stripNamespace(block.name);
  if (REPLACEABLE.has(name)) return true;
  return !isSolid(block) && !isLiquidName(name);
}

function cellOf(site: PortalSite, dx: number, dy: number): Cell {
  return {
    x: site.origin.x + (site.axis === 'x' ? dx : 0),
    y: site.origin.y + dy,
    z: site.origin.z + (site.axis === 'x' ? 0 : dx),
    dx,
    dy,
  };
}

function fmtPos(pos: { x: number; y: number; z: number }): string {
  return `(${pos.x},${pos.y},${pos.z})`;
}

function eyePosition(bot: any): { x: number; y: number; z: number } | null {
  const pos = bot.entity?.position;
  if (pos == null || !Number.isFinite(pos.x) || !Number.isFinite(pos.y) || !Number.isFinite(pos.z)) {
    return null;
  }
  const rawEyeHeight = Number(bot.entity?.eyeHeight ?? 1.62);
  const eyeHeight = Number.isFinite(rawEyeHeight) ? rawEyeHeight : 1.62;
  return { x: pos.x, y: pos.y + eyeHeight, z: pos.z };
}

function reachProblem(bot: any, point: { x: number; y: number; z: number }, label: string): string | null {
  const eye = eyePosition(bot);
  if (eye == null) return `读不到自身位置，无法确认够不够得到${label}`;
  const reach = Math.hypot(point.x - eye.x, point.y - eye.y, point.z - eye.z);
  if (reach > INTERACTION_REACH) return `${label} 离 ${reach.toFixed(1)} 格，够不着`;
  return null;
}

function lineOfSightProblem(
  bot: any,
  block: any,
  point: { x: number; y: number; z: number },
  label: string,
): string | null {
  const pos = block?.position ?? null;
  if (pos == null) return `读不到${label}的坐标`;
  const reach = reachProblem(bot, point, label);
  if (reach != null) return reach;
  if (typeof bot.canSeeBlock === 'function') {
    try {
      if (bot.canSeeBlock(block) !== true) return `看不到${label}（视线被挡）`;
    } catch (error: unknown) {
      return `无法判断能否看到${label}：${errorText(error)}`;
    }
  }
  return null;
}

function viewProblem(bot: any, block: any, label: string): string | null {
  const pos = block?.position ?? null;
  if (pos == null) return `读不到${label}的坐标`;
  return lineOfSightProblem(bot, block, { x: pos.x + 0.5, y: pos.y + 0.5, z: pos.z + 0.5 }, label);
}

/** 参考方块上某个面的中心点（世界坐标）；direction 是从参考方块指向被点面外侧的目标格。 */
function facePointOf(ref: any, direction: any): { x: number; y: number; z: number } {
  const pos = ref.position;
  return {
    x: Number(pos.x) + 0.5 + Number(direction.x) * 0.5,
    y: Number(pos.y) + 0.5 + Number(direction.y) * 0.5,
    z: Number(pos.z) + 0.5 + Number(direction.z) * 0.5,
  };
}

/** mineflayer activateBlock / _genericPlace 的本地光标坐标（面中心，0..1）。 */
function faceCursor(direction: any): any {
  return new Vec3(0.5 + Number(direction.x) * 0.5, 0.5 + Number(direction.y) * 0.5, 0.5 + Number(direction.z) * 0.5);
}

/** 等待真实游戏刻；取消时立即以 aborted 拒绝。没有 waitForTicks 的 bot 不悄悄退化为墙钟睡眠。 */
async function waitTicks(bot: any, ticks: number, context: ActionContext): Promise<void> {
  checkAbort(context);
  if (typeof bot?.waitForTicks !== 'function') {
    throw new Error('bot 不支持 waitForTicks，无法等待游戏刻');
  }
  await withAbort(
    Promise.resolve().then(() => bot.waitForTicks(ticks)),
    context.signal,
  );
}

/** 状态驱动轮询：每读到一个确定状态才返回；读不到就等下一游戏刻，直到成功/取消。 */
async function waitForState<T>(bot: any, context: ActionContext, read: () => T | undefined): Promise<T> {
  for (;;) {
    checkAbort(context);
    const value = read();
    if (value !== undefined) return value;
    await waitTicks(bot, 1, context);
  }
}

async function lookAtPoint(bot: any, point: any, context: ActionContext): Promise<void> {
  checkAbort(context);
  await withAbort(
    Promise.resolve().then(() => bot.lookAt(point, true)),
    context.signal,
  );
}

function unavailableError(description: string): Error {
  const error = new Error(`寻路不可用：${description}（Navigator 未就绪）`);
  error.name = 'NavigationUnavailable';
  return error;
}

/**
 * 寻路失败的处理按错误性质区分：
 *   - 取消/Stop：直接抛取消，不再继续施工；
 *   - 掉血中止（HealthDrop）：原样抛出，由主流程返回明确的掉血中止回执，保留现场；
 *   - 寻路不可用（NavigationUnavailable / 未就绪）：不降级原地继续，如实失败；
 *   - NoPath 等普通走不到：降级为原地尝试，并把原因记入过程提示。
 */
async function attemptGoto(
  nav: ReturnType<typeof navigatorFor>,
  goal: NavTarget,
  context: ActionContext,
  notes: string[],
  description: string,
): Promise<boolean> {
  if (!nav.available) throw unavailableError(description);
  try {
    await nav.goto(goal, context, {});
    return true;
  } catch (error: unknown) {
    if (context.signal.aborted || isAbortedError(error)) {
      throw new Error('aborted');
    }
    if (isHealthDrop(error)) throw error;
    if (isNavigationUnavailable(error)) throw error;
    note(notes, `${description}失败，改为原地尝试：${errorText(error)}`);
    return false;
  }
}

/** 材料是否够开工；返回缺失说明，空字符串=够。 */
export function portalMaterialProblem(bot: any): string {
  const obsidian = countInventoryByName(bot, ['obsidian']);
  const flint = countInventoryByName(bot, ['flint_and_steel']);
  const mold = countInventoryByName(bot, MOLD_NAMES);
  if (obsidian >= 10) {
    const missing: string[] = [];
    if (flint < 1) missing.push(`打火石 ${flint}/1`);
    if (mold < 10) missing.push(`脚手架方块 ${mold}/10（土/圆石/石头；4 角 + 6 开口）`);
    return missing.length === 0 ? '' : `材料不够：${missing.join('，')}`;
  }
  const lava = countInventoryByName(bot, ['lava_bucket']);
  const water = countInventoryByName(bot, ['water_bucket']);
  const missing: string[] = [];
  if (lava < 10) missing.push(`岩浆桶 ${lava}/10`);
  if (water < 1) missing.push(`水桶 ${water}/1`);
  if (flint < 1) missing.push(`打火石 ${flint}/1`);
  if (mold < 80) missing.push(`模具方块 ${mold}/80（土/圆石/石头；前后墙/外侧/核心/柱子）`);
  return missing.length === 0 ? '' : `材料不够：${missing.join('，')}；BuildNetherPortal 不负责找岩浆/合成桶`;
}

/** 主世界校验：只允许在主世界建门；下界额外说明水会蒸发。 */
export function portalDimensionProblem(bot: any): string {
  const dimension = stripNamespace(bot.game?.dimension);
  if (dimension === 'overworld') return '';
  if (waterEvaporatesIn(dimension)) {
    return `当前维度是${String(bot.game?.dimension)}：下界水会蒸发，传送门必须在主世界浇筑`;
  }
  return `当前维度是${dimension === '' ? '未知' : dimension}：传送门必须在主世界浇筑`;
}

/** radius 必须是正整数；NaN/Infinity/小数/0/负数显式报错，不进入选址。 */
function portalRadiusProblem(radius: unknown): string {
  if (typeof radius !== 'number' || !Number.isFinite(radius) || !Number.isInteger(radius) || radius < 1) {
    return `radius 非法：需要正整数（收到 ${String(radius)}）`;
  }
  return '';
}

/**
 * 在 bot 附近找一个 4×5 的平整、实心、无液体场地。
 * 返回 null = 没找到；调用方如实报“附近 N 格没找到”，模型可加大 radius 重试。
 */
export function selectPortalSite(bot: any, radius = 8): PortalSite | null {
  const radiusProblem = portalRadiusProblem(radius);
  if (radiusProblem !== '') throw new Error(radiusProblem);
  const pos = bot.entity?.position;
  if (pos == null || !Number.isFinite(pos.x) || !Number.isFinite(pos.y) || !Number.isFinite(pos.z)) {
    return null;
  }
  const base = { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) };
  const originY = base.y;
  const botCell = { x: base.x, y: base.y, z: base.z };
  const max = Math.max(1, Math.min(32, Math.floor(radius)));
  const candidates: PortalSite[] = [];
  for (let r = 2; r <= max; r += 1) {
    for (let ox = base.x - r; ox <= base.x + r; ox += 1) {
      for (let oz = base.z - r; oz <= base.z + r; oz += 1) {
        if (Math.max(Math.abs(ox - base.x), Math.abs(oz - base.z)) !== r) continue;
        for (const axis of ['x', 'z'] as const) {
          candidates.push({ origin: { x: ox, y: originY, z: oz }, axis });
        }
      }
    }
  }
  for (const site of candidates) {
    // 机器人不能站在墙里（整个 4×5 体积都算）。
    let blocksBot = false;
    for (let dy = 0; dy <= 4 && !blocksBot; dy += 1) {
      for (let dx = 0; dx <= 3 && !blocksBot; dx += 1) {
        const cell = cellOf(site, dx, dy);
        if (cell.x === botCell.x && cell.z === botCell.z && (cell.y === botCell.y || cell.y === botCell.y + 1)) {
          blocksBot = true;
        }
      }
    }
    if (blocksBot) continue;
    let ok = true;
    for (let dy = 0; dy <= 4 && ok; dy += 1) {
      for (let dx = 0; dx <= 3 && ok; dx += 1) {
        const cell = cellOf(site, dx, dy);
        const block = blockAt(bot, cell);
        if (block == null) {
          ok = false;
          break;
        }
        if (isLiquidName(stripNamespace(block.name)) || isSolid(block)) {
          ok = false;
          break;
        }
        if (!isReplaceable(block)) {
          ok = false;
          break;
        }
      }
    }
    if (!ok) continue;
    // 底下一排必须有实心地面。
    for (let dx = 0; dx <= 3 && ok; dx += 1) {
      const below = blockAt(bot, { x: cellOf(site, dx, 0).x, y: originY - 1, z: cellOf(site, dx, 0).z });
      if (below == null || !isSolid(below) || isLiquidName(stripNamespace(below.name))) ok = false;
    }
    if (!ok) continue;
    return site;
  }
  return null;
}

/** 副手槽（45）。 */
function offhandItem(bot: any): any {
  try {
    return bot.inventory?.slots?.[45] ?? null;
  } catch {
    // 读不到槽位按空槽处理；后续装备会如实失败并报告原因。
    return null;
  }
}

function wornItem(bot: any, destination: 'hand' | 'off-hand'): any {
  return destination === 'hand' ? (bot.heldItem ?? null) : offhandItem(bot);
}

const QUICK_BAR_START = 36;
const QUICK_BAR_COUNT = 9;
const OFFHAND_SLOT = 45;

function heldName(bot: any, destination: 'hand' | 'off-hand'): string {
  return stripNamespace(wornItem(bot, destination)?.name);
}

function firstEmptyHotbarSlot(bot: any): number | null {
  const slots = bot.inventory?.slots;
  if (!Array.isArray(slots)) return null;
  for (let i = QUICK_BAR_START; i < QUICK_BAR_START + QUICK_BAR_COUNT; i += 1) {
    if (slots[i] == null) return i;
  }
  return null;
}

function cursorOccupied(bot: any): boolean {
  try {
    return bot.inventory?.selectedItem != null;
  } catch {
    // 读不到光标物品按没有处理；后续槽位核验会如实报告结果。
    return false;
  }
}

/**
 * 单次窗口点击，可取消：abort 之后不再发起任何新的点击包。
 * 已发出的那一次点击无法撤回（底层 Promise 可能晚些 resolve/reject），withAbort 挂有拒绝处理，不会产生未处理拒绝。
 */
async function clickWindowAbortable(bot: any, slot: number, button: number, context: ActionContext): Promise<void> {
  checkAbort(context);
  if (typeof bot.clickWindow !== 'function') {
    throw new Error('这个客户端不支持 clickWindow，无法切换物品槽位');
  }
  await withAbort(
    Promise.resolve().then(() => bot.clickWindow(slot, button, 0)),
    context.signal,
  );
}

/**
 * 装备物品到指定槽并检查实际手持：自己驱动 mineflayer 的 setQuickBarSlot / clickWindow，
 * 每次点击之间都检查取消，不用 bot.equip（它内部连续点击，abort 后仍会发出后续点击包）。
 * 中断抛出 aborted；其余失败返回原因。
 */
async function equipItem(
  bot: any,
  names: readonly string[],
  destination: 'hand' | 'off-hand',
  context: ActionContext,
): Promise<EquipResult> {
  checkAbort(context);
  const current = heldName(bot, destination);
  if (current !== '' && names.includes(current)) return { ok: true };
  const item = findInventoryItemByName(bot, names);
  if (item == null) return { ok: false, reason: `背包没有 ${names.join('/')}` };
  const srcSlot = Number(item.slot);
  if (!Number.isInteger(srcSlot) || srcSlot < 0 || srcSlot > OFFHAND_SLOT) {
    return { ok: false, reason: `物品 ${names.join('/')} 的槽位不可用：${String(item.slot)}` };
  }
  const slotLabel = destination === 'hand' ? '主手' : '副手';
  if (typeof bot.setQuickBarSlot !== 'function') {
    return { ok: false, reason: `这个客户端不支持 setQuickBarSlot，无法切换${slotLabel}物品` };
  }
  let destSlot: number;
  if (destination === 'off-hand') {
    destSlot = OFFHAND_SLOT;
  } else {
    if (srcSlot >= QUICK_BAR_START && srcSlot < QUICK_BAR_START + QUICK_BAR_COUNT) {
      checkAbort(context);
      bot.setQuickBarSlot(srcSlot - QUICK_BAR_START);
      const actual = heldName(bot, destination);
      if (names.includes(actual)) return { ok: true };
      return { ok: false, reason: `切换快捷栏后${slotLabel}是 ${actual || '空'}，不是 ${names.join('/')}` };
    }
    const empty = firstEmptyHotbarSlot(bot);
    const selected = Number.isInteger(Number(bot.quickBarSlot))
      ? Math.max(0, Math.min(QUICK_BAR_COUNT - 1, Number(bot.quickBarSlot)))
      : 0;
    destSlot = empty ?? QUICK_BAR_START + selected;
  }
  if (srcSlot !== destSlot) {
    try {
      await clickWindowAbortable(bot, srcSlot, 0, context);
      await clickWindowAbortable(bot, destSlot, 0, context);
      if (cursorOccupied(bot)) {
        await clickWindowAbortable(bot, srcSlot, 0, context);
      }
    } catch (error: unknown) {
      if (context.signal.aborted) throw new Error('aborted');
      return { ok: false, reason: `装备 ${names.join('/')} 失败：${errorText(error)}` };
    }
  }
  if (destination === 'hand' && bot.quickBarSlot !== destSlot - QUICK_BAR_START) {
    checkAbort(context);
    bot.setQuickBarSlot(destSlot - QUICK_BAR_START);
  }
  const actual = heldName(bot, destination);
  if (!names.includes(actual)) {
    return { ok: false, reason: `装备后${slotLabel}是 ${actual || '空'}，不是 ${names.join('/')}` };
  }
  return { ok: true };
}

function equipHand(bot: any, names: readonly string[], context: ActionContext): Promise<EquipResult> {
  return equipItem(bot, names, 'hand', context);
}

async function equipOffhandWater(bot: any, context: ActionContext): Promise<EquipResult> {
  return equipItem(bot, ['water_bucket'], 'off-hand', context);
}

const CLIMBABLE_BLOCKS = new Set([
  'ladder',
  'vine',
  'scaffolding',
  'twisting_vines',
  'weeping_vines',
  'cave_vines',
  'cave_vines_plant',
]);

/** onGround=false 时判断“继续等也落不了地”的真实状态；null=仍在运动轨迹上，可以等。 */
function groundWaitProblem(bot: any, entity: any): string | null {
  if (bot.vehicle != null || entity.vehicle != null) return '正在骑乘（onGround=false），等待不会落地';
  if (entity.elytraFlying === true || entity.flying === true || bot.abilities?.flying === true) {
    return '正在飞行（onGround=false），等待不会落地';
  }
  if (entity.isInWater === true || entity.isInLava === true) return '在水或岩浆中（onGround=false），等待不会落地';
  if (entity.isInWeb === true) return '在蛛网中（onGround=false），等待不会落地';
  const rawVel = entity.velocity;
  const velocityY = rawVel != null && Number.isFinite(Number(rawVel.y)) ? Number(rawVel.y) : null;
  const pos = entity.position;
  if (pos != null && Number.isFinite(pos.x) && Number.isFinite(pos.y) && Number.isFinite(pos.z)) {
    const feet = { x: Math.floor(Number(pos.x)), y: Math.floor(Number(pos.y)), z: Math.floor(Number(pos.z)) };
    const feetBlock = blockAt(bot, feet);
    if (feetBlock != null) {
      const feetName = stripNamespace(feetBlock.name);
      if (isLiquidName(feetName)) return '在水或岩浆中（onGround=false），等待不会落地';
      const headBlock = blockAt(bot, { x: feet.x, y: feet.y + 1, z: feet.z });
      const climbing =
        CLIMBABLE_BLOCKS.has(feetName) || (headBlock != null && CLIMBABLE_BLOCKS.has(stripNamespace(headBlock.name)));
      if (climbing && !(velocityY != null && velocityY < 0)) {
        return '在可攀爬方块上且没有下降（onGround=false），等待不会落地';
      }
    }
  }
  if (velocityY == null) return '读不到向下速度，无法判断是否还在下落';
  if (velocityY === 0) return '没有向下速度且未着地，等待不会落地';
  return null;
}

async function waitForGround(bot: any, context: ActionContext): Promise<void> {
  for (;;) {
    checkAbort(context);
    const entity = bot.entity;
    if (entity == null) throw new Error('还没有自己的身体，无法等待落地');
    if (typeof entity.onGround !== 'boolean') throw new Error('读不到着地状态（onGround 不可读），无法确认已着陆');
    if (entity.onGround) return;
    const problem = groundWaitProblem(bot, entity);
    if (problem != null) throw new Error(problem);
    await waitTicks(bot, 1, context);
  }
}

async function digCell(bot: any, cell: { x: number; y: number; z: number }, context: ActionContext): Promise<void> {
  checkAbort(context);
  const block = blockAt(bot, cell);
  if (block == null) throw new Error(`无法读取方块 (${cell.x},${cell.y},${cell.z})`);
  const name = stripNamespace(block.name);
  if (isAirName(name)) return;
  // 脚手架只拆模具方块；已经是黑曜石/基岩就说明这一步不需要挖。
  if (name === 'obsidian' || name === 'bedrock') return;
  try {
    await lookAtPoint(bot, block.position.offset(0.5, 0.5, 0.5), context);
  } catch (error: unknown) {
    if (context.signal.aborted) throw new Error('aborted');
    throw new Error(`看向 (${cell.x},${cell.y},${cell.z}) 失败：${errorText(error)}`);
  }
  checkAbort(context);
  try {
    await withAbort(
      Promise.resolve().then(() => bot.dig(block, 'ignore')),
      context.signal,
      () => bot.stopDigging?.(),
    );
  } catch (error: unknown) {
    if (context.signal.aborted) throw new Error('aborted');
    throw new Error(`挖 (${cell.x},${cell.y},${cell.z}) 失败：${errorText(error)}`);
  }
  // dig 的 Promise 结束不等于服务端已把方块变成空气；必须回读真实方块状态。
  const dug = await waitForState(bot, context, () => {
    const now = blockAt(bot, cell);
    if (now == null) return 'unreadable' as const;
    const nowName = stripNamespace(now.name);
    if (isAirName(nowName)) return 'air' as const;
    if (nowName !== name) {
      throw new Error(`挖 (${cell.x},${cell.y},${cell.z}) 后变成 ${nowName}，不是空气`);
    }
    return undefined;
  });
  if (dug === 'unreadable') {
    throw new Error(`挖 (${cell.x},${cell.y},${cell.z}) 后读不到方块，无法确认已挖开`);
  }
}

/** 先做可取消的视线对准，再用 mineflayer 的 forceLook:'ignore' 路径发包：abort 后不会再发放置包。 */
async function placeBlockOnce(bot: any, ref: any, face: any, context: ActionContext): Promise<void> {
  checkAbort(context);
  const lookPoint = ref.position.offset(
    0.5 + Number(face.x) * 0.5,
    0.5 + Number(face.y) * 0.5,
    0.5 + Number(face.z) * 0.5,
  );
  await lookAtPoint(bot, lookPoint, context);
  checkAbort(context);
  const options = { forceLook: 'ignore', swingArm: 'right' };
  if (typeof bot._placeBlockWithOptions === 'function') {
    await withAbort(
      Promise.resolve().then(() => bot._placeBlockWithOptions(ref, face, options)),
      context.signal,
    );
    return;
  }
  if (typeof bot._genericPlace === 'function') {
    await withAbort(
      Promise.resolve().then(() => bot._genericPlace(ref, face, options)),
      context.signal,
    );
    return;
  }
  await withAbort(
    Promise.resolve().then(() => bot.placeBlock(ref, face)),
    context.signal,
  );
}

/** 放置方块并回读确认目标真的变成预期方块；中断抛出 aborted，其余失败返回原因。 */
async function placeBlockAt(
  bot: any,
  ref: any,
  face: any,
  target: { x: number; y: number; z: number },
  expectedNames: readonly string[],
  context: ActionContext,
): Promise<PlaceResult> {
  checkAbort(context);
  try {
    await placeBlockOnce(bot, ref, face, context);
  } catch (error: unknown) {
    if (context.signal.aborted) throw new Error('aborted');
    // placeBlock 可能已把方块放上但回包异常：按当前世界状态核实，不猜成功。
    const now = blockAt(bot, target);
    if (now != null) {
      const name = stripNamespace(now.name);
      if (expectedNames.includes(name)) return { ok: true };
      if (isSolid(now) || isLiquidName(name)) {
        return { ok: false, error: `目标 ${fmtPos(target)} 是 ${name || '液体'}，不是 ${expectedNames.join('/')}` };
      }
    }
    return { ok: false, error: `placeBlock 失败：${errorText(error)}` };
  }
  // placeBlock/_placeBlockWithOptions resolve 只说明服务端对这次放置给了回执；
  // 区块卸载时 mineflayer 的 newBlock=null 也会正常 resolve。这里再读一次真实目标格，
  // 不可读或没变成期望方块就如实失败，不再用无限 waitForState 死等。
  const now = blockAt(bot, target);
  if (now == null) return { ok: false, error: `放置后读不到目标方块 ${fmtPos(target)}，无法确认放置结果` };
  const name = stripNamespace(now.name);
  if (isSolid(now)) {
    if (!expectedNames.includes(name)) {
      return { ok: false, error: `目标 ${fmtPos(target)} 放成了 ${name}，不是 ${expectedNames.join('/')}` };
    }
    return { ok: true };
  }
  if (isLiquidName(name)) {
    return { ok: false, error: `目标 ${fmtPos(target)} 被 ${name || '液体'} 占据，放不上` };
  }
  return { ok: false, error: `放置后目标 ${fmtPos(target)} 仍是 ${name || '空气'}，没有放上方块` };
}

async function placeAt(
  bot: any,
  site: PortalSite,
  cell: Cell,
  expectedNames: readonly string[],
  context: ActionContext,
): Promise<string> {
  checkAbort(context);
  const target = { x: cell.x, y: cell.y, z: cell.z };
  const existing = blockAt(bot, target);
  if (existing == null) return `读取目标方块失败 ${fmtPos(target)}`;
  if (isSolid(existing)) {
    const name = stripNamespace(existing.name);
    if (expectedNames.includes(name)) return '';
    return `目标 ${fmtPos(target)} 已是 ${name}，不是 ${expectedNames.join('/')}`;
  }
  // 同一平面上任意实心邻格都可作依附面：门框格 0..3 之外还有外侧墙 -1/4，
  // 顶角下方是空气，只能靠外侧墙。不按 dx 边界裁剪。
  const candidates: Array<{ coord: { x: number; y: number; z: number }; face: any }> = [
    { coord: { x: cell.x, y: cell.y - 1, z: cell.z }, face: new Vec3(0, 1, 0) },
    {
      coord: cellOf(site, cell.dx - 1, cell.dy),
      face: site.axis === 'x' ? new Vec3(1, 0, 0) : new Vec3(0, 0, 1),
    },
    {
      coord: cellOf(site, cell.dx + 1, cell.dy),
      face: site.axis === 'x' ? new Vec3(-1, 0, 0) : new Vec3(0, 0, -1),
    },
  ];
  let lastError = '';
  for (const candidate of candidates) {
    checkAbort(context);
    // 动作时刻重读目标与依附面，不用准备阶段的旧状态判断。
    const nowTarget = blockAt(bot, target);
    if (nowTarget == null) return `读取目标方块失败 ${fmtPos(target)}`;
    if (isSolid(nowTarget)) {
      const name = stripNamespace(nowTarget.name);
      if (expectedNames.includes(name)) return '';
      return `目标 ${fmtPos(target)} 已是 ${name}，不是 ${expectedNames.join('/')}`;
    }
    const ref = blockAt(bot, candidate.coord);
    if (ref == null || !isSolid(ref)) continue;
    const result = await placeBlockAt(bot, ref, candidate.face, target, expectedNames, context);
    if (result.ok) return '';
    lastError = result.error;
    // 目标已经被放成了别的实心方块时，换依附面重试只会覆盖同一格，直接如实返回。
    const after = blockAt(bot, target);
    if (after != null && isSolid(after)) {
      return `目标 ${fmtPos(target)} 放成了 ${stripNamespace(after.name)}，不是 ${expectedNames.join('/')}`;
    }
  }
  const p = bot.entity?.position;
  const at = p == null ? '?' : `${Number(p.x).toFixed(1)},${Number(p.y).toFixed(1)},${Number(p.z).toFixed(1)}`;
  const below = blockAt(bot, { x: cell.x, y: cell.y - 1, z: cell.z });
  const belowName = below == null ? '未加载' : stripNamespace(below.name);
  return `${lastError === '' ? '没有可用的依附面' : lastError}（目标 ${target.x},${target.y},${target.z}；bot ${at}；下方 ${belowName}；手持 ${bot.heldItem?.name ?? '空'}）`;
}

/** 绕墙侧面走：避免寻路引擎为了从正面到背面直接穿墙。 */
async function goAround(
  bot: any,
  site: PortalSite,
  to: { x: number; y: number; z: number },
  context: ActionContext,
  notes: string[],
): Promise<void> {
  const nav = navigatorFor(bot);
  const wall = site.axis === 'x' ? site.origin.z : site.origin.x;
  const self = bot.entity?.position;
  if (self == null || !Number.isFinite(self.x) || !Number.isFinite(self.y) || !Number.isFinite(self.z)) {
    note(notes, '绕墙寻路读不到自身位置，改为原地尝试');
    return;
  }
  const lateral = site.axis === 'x' ? self.z : self.x;
  const goalLateral = site.axis === 'x' ? to.z : to.x;
  const crossing = (lateral - wall) * (goalLateral - wall) < 0;
  if (!crossing) return;
  const feetY = Math.floor(Number(self.y));
  const side = site.axis === 'x' ? site.origin.x - 2.5 : site.origin.z - 2.5;
  const points =
    site.axis === 'x'
      ? [
          { x: side, y: feetY, z: wall - 2.5 },
          { x: side, y: feetY, z: wall + 2.5 },
        ]
      : [
          { x: wall - 2.5, y: feetY, z: side },
          { x: wall + 2.5, y: feetY, z: side },
        ];
  for (const point of points) {
    checkAbort(context);
    await attemptGoto(nav, navTargets.near(point.x, point.y, point.z, 1), context, notes, `绕墙走到 ${fmtPos(point)}`);
  }
}

async function standNearSite(bot: any, site: PortalSite, context: ActionContext, notes: string[]): Promise<void> {
  const nav = navigatorFor(bot);
  const x = site.axis === 'x' ? site.origin.x + 0.5 : site.origin.x - 2.5;
  const z = site.axis === 'x' ? site.origin.z - 2.5 : site.origin.z + 0.5;
  await attemptGoto(
    nav,
    navTargets.near(x, site.origin.y, z, 1),
    context,
    notes,
    `走到场地附近 (${x},${site.origin.y},${z})`,
  );
}

/**
 * 4×5 的墙从一站姿够不到远端；而且玩家身体不能和要操作的格子重叠。
 * 统一站到墙前 2.5 格，沿墙移动，不做“贴着墙”的作业。
 */
async function ensureReach(
  bot: any,
  site: PortalSite,
  cell: Cell,
  context: ActionContext,
  notes: string[],
): Promise<void> {
  const self = bot.entity?.position;
  if (self == null || !Number.isFinite(self.x) || !Number.isFinite(self.y) || !Number.isFinite(self.z)) {
    note(notes, `读不到自身位置，无法靠近 ${fmtPos(cell)}，改为原地尝试`);
    return;
  }
  const nav = navigatorFor(bot);
  if (!nav.available) throw unavailableError(`无法靠近 ${fmtPos(cell)}`);
  const wall = site.axis === 'x' ? site.origin.z : site.origin.x;
  const lateral = site.axis === 'x' ? self.z : self.x;
  const cellLabel = `操作格 ${fmtPos(cell)}`;
  const cellCenter = { x: cell.x + 0.5, y: cell.y + 0.5, z: cell.z + 0.5 };
  const tooClose = Math.abs(lateral - wall) < 1.6;
  const feetY = Math.floor(Number(self.y));
  // 顶层（dy=4）可以站在墙后的柱顶放；其余格子必须在正面，否则墙会挡住视线。
  const behind = (site.axis === 'x' ? self.z - wall : self.x - wall) > 0;
  const needFront = cell.dy < 4 && behind;
  if (!tooClose && !needFront && reachProblem(bot, cellCenter, cellLabel) == null) return;
  // 站在墙前 2.0 格：离门框格更近，同时身体不会和格子重叠。
  let goalX = cell.x + 0.5;
  let goalZ = cell.z + 0.5;
  if (site.axis === 'x') {
    goalZ = wall - 2.0;
  } else {
    goalX = wall - 2.0;
  }
  const goal = { x: goalX, y: feetY, z: goalZ };
  await goAround(bot, site, goal, context, notes);
  const gotoOk = await attemptGoto(
    nav,
    navTargets.near(goal.x, goal.y, goal.z, 0.5),
    context,
    notes,
    `靠近 ${fmtPos(cell)}`,
  );
  if (gotoOk) {
    const problem = reachProblem(bot, cellCenter, cellLabel);
    if (problem != null) note(notes, `靠近 ${fmtPos(cell)} 后仍够不到：${problem}，改为原地尝试`);
  }
}

async function walkTo(
  bot: any,
  goal: { x: number; y: number; z: number },
  context: ActionContext,
  notes: string[],
): Promise<void> {
  await attemptGoto(
    navigatorFor(bot),
    navTargets.near(goal.x, goal.y, goal.z, 0.6),
    context,
    notes,
    `走到 ${fmtPos(goal)}`,
  );
}

/** 在指定位置放一块模具（贴着它下方实心块）；失败返回原因而不是静默跳过。 */
async function placeOnSolid(
  bot: any,
  pos: { x: number; y: number; z: number },
  context: ActionContext,
): Promise<string> {
  checkAbort(context);
  const targetBlock = blockAt(bot, pos);
  if (targetBlock == null) return `无法读取目标方块 ${fmtPos(pos)}`;
  if (isSolid(targetBlock)) return '';
  const belowCoord = { x: pos.x, y: pos.y - 1, z: pos.z };
  const below = blockAt(bot, belowCoord);
  if (below == null) return `下方 ${fmtPos(belowCoord)} 不可读，无法放置`;
  if (!isSolid(below))
    return `下方 ${fmtPos(belowCoord)} 不是实心方块（${stripNamespace(below.name) || '未知'}），放不上`;
  const equipped = await equipHand(bot, MOLD_NAMES, context);
  if (!equipped.ok) return `无法装备模具方块：${equipped.reason}`;
  // 动作时刻重读，避免准备阶段的旧状态。
  const nowTarget = blockAt(bot, pos);
  if (nowTarget == null) return `无法读取目标方块 ${fmtPos(pos)}`;
  if (isSolid(nowTarget)) return '';
  const nowBelow = blockAt(bot, belowCoord);
  if (nowBelow == null) return `下方 ${fmtPos(belowCoord)} 不可读，无法放置`;
  if (!isSolid(nowBelow))
    return `下方 ${fmtPos(belowCoord)} 不是实心方块（${stripNamespace(nowBelow.name) || '未知'}），放不上`;
  const result = await placeBlockAt(bot, nowBelow, new Vec3(0, 1, 0), pos, MOLD_NAMES, context);
  return result.ok ? '' : `${fmtPos(pos)} 放不上：${result.error}`;
}

/** 站位太高的行：在站位前面砌一级级向外展开的台阶；任何一块失败都如实返回。 */
async function buildStairs(
  bot: any,
  site: PortalSite,
  stand: { x: number; y: number; z: number },
  h: number,
  context: ActionContext,
): Promise<string> {
  const groundY = site.origin.y;
  for (let k = 1; k <= h; k += 1) {
    for (let d = 0; d <= h - k; d += 1) {
      checkAbort(context);
      const pos =
        site.axis === 'x'
          ? { x: Math.floor(stand.x), y: groundY + k - 1, z: Math.floor(stand.z) - d }
          : { x: Math.floor(stand.x) - d, y: groundY + k - 1, z: Math.floor(stand.z) };
      const problem = await placeOnSolid(bot, pos, context);
      if (problem !== '') return problem;
    }
  }
  return '';
}

/** 前格地板：水要倒进岩浆正前方那一格，先给它垫一块实心块，才能瞄准顶面。 */
async function placeFrontFloor(bot: any, site: PortalSite, cell: Cell, context: ActionContext): Promise<string> {
  checkAbort(context);
  const plane = site.axis === 'x' ? site.origin.z : site.origin.x;
  const target =
    site.axis === 'x' ? { x: cell.x, y: cell.y - 1, z: plane - 1 } : { x: plane - 1, y: cell.y - 1, z: cell.z };
  const refCoord = site.axis === 'x' ? { x: cell.x, y: cell.y - 1, z: plane } : { x: plane, y: cell.y - 1, z: cell.z };
  const targetBlock = blockAt(bot, target);
  if (targetBlock == null) return `无法读取前格地板目标 ${fmtPos(target)}`;
  if (isSolid(targetBlock)) return '';
  const refBlock = blockAt(bot, refCoord);
  if (refBlock == null) return `前方可依附方块 ${fmtPos(refCoord)} 不可读`;
  if (!isSolid(refBlock)) return '前方没有可依附的方块';
  const equipped = await equipHand(bot, MOLD_NAMES, context);
  if (!equipped.ok) return `无法装备模具方块：${equipped.reason}`;
  // 动作时刻重读目标与依附方块。
  const nowTarget = blockAt(bot, target);
  if (nowTarget == null) return `无法读取前格地板目标 ${fmtPos(target)}`;
  if (isSolid(nowTarget)) return '';
  const nowRef = blockAt(bot, refCoord);
  if (nowRef == null) return `前方可依附方块 ${fmtPos(refCoord)} 不可读`;
  if (!isSolid(nowRef)) return '前方没有可依附的方块';
  const face = site.axis === 'x' ? new Vec3(0, 0, -1) : new Vec3(-1, 0, 0);
  const result = await placeBlockAt(bot, nowRef, face, target, MOLD_NAMES, context);
  return result.ok ? '' : `前格地板放不上：${result.error}`;
}

const WATER_SCAN_DX = 3;
const WATER_SCAN_DZ = 3;
const WATER_SCAN_DY_MIN = -2;
const WATER_SCAN_DY_MAX = 3;

/** 扫描范围内当前可读的水源（只认 metadata=0 的真实水源，流动水舀不起来）。 */
function waterSourcesAround(
  bot: any,
  cell: { x: number; y: number; z: number },
): Array<{ pos: { x: number; y: number; z: number }; block: any }> {
  const sources: Array<{ pos: { x: number; y: number; z: number }; block: any }> = [];
  for (let dx = -WATER_SCAN_DX; dx <= WATER_SCAN_DX; dx += 1) {
    for (let dz = -WATER_SCAN_DZ; dz <= WATER_SCAN_DZ; dz += 1) {
      for (let dy = WATER_SCAN_DY_MIN; dy <= WATER_SCAN_DY_MAX; dy += 1) {
        const pos = { x: cell.x + dx, y: cell.y + dy, z: cell.z + dz };
        const block = blockAt(bot, pos);
        if (isWaterSource(block)) sources.push({ pos, block });
      }
    }
  }
  return sources;
}

/**
 * 依次尝试附近水源并舀起一处。动作前按真实可判定性筛选（可达距离、视线、空桶、水源状态），
 * 动作时重读目标与手持；动作后按真实世界状态（手持变成 water_bucket / 水源消失）收口。
 *
 * 关于无阈值失败出口（1.21.4 / mineflayer 调研结论）：
 * - 1.21.4 协议里 use_item / block_place 带 sequence，服务端处理时会回
 *   `acknowledge_player_digging`(sequenceId)，但 mineflayer 的 activateItem 不暴露该回执，
 *   且回执只表示“服务端收到了包”，成功后的 set_slot/方块更新与静默拒绝之间没有可区分的
 *   同步标记；不同步的服务端插件还可能延迟发方块更新。
 * - 因此这里不新设固定超时/等待上限：若服务端在全部前置条件都满足后仍静默拒绝且世界状态
 *   完全不变，单靠状态无法与“回包/更新尚未到达”区分。这是已上报的阻塞点，由用户裁决是否
 *   允许有界等待或重试；当前只在世界状态给出失败证据（水源消失但桶没满/方块不可读）或
 *   前置条件不满足时切换下一候选。
 */
async function scoopOneSource(
  bot: any,
  cell: { x: number; y: number; z: number },
  destination: 'hand' | 'off-hand',
  context: ActionContext,
): Promise<{ kind: 'scooped' } | { kind: 'none'; skipped: string[]; failed: string[] }> {
  const sources = waterSourcesAround(bot, cell);
  const skipped: string[] = [];
  const failed: string[] = [];
  for (const source of sources) {
    checkAbort(context);
    const pos = source.pos;
    const target = blockAt(bot, pos);
    if (!isWaterSource(target)) continue;
    const view = viewProblem(bot, target, `水源 ${fmtPos(pos)}`);
    if (view != null) {
      skipped.push(view);
      continue;
    }
    if (heldName(bot, destination) !== 'bucket') {
      const equipped = await equipItem(bot, ['bucket'], destination, context);
      if (!equipped.ok) {
        failed.push(equipped.reason);
        return { kind: 'none', skipped, failed };
      }
    }
    const center = target.position.offset(0.5, 0.5, 0.5);
    try {
      await lookAtPoint(bot, center, context);
    } catch (error: unknown) {
      if (context.signal.aborted) throw new Error('aborted');
      failed.push(`舀 ${fmtPos(pos)} 失败：${errorText(error)}`);
      continue;
    }
    checkAbort(context);
    // 动作时刻重读：目标仍是水源、手里仍是空桶（不用准备阶段的旧状态）。
    const nowSource = blockAt(bot, pos);
    if (!isWaterSource(nowSource)) {
      if (heldName(bot, destination) === 'water_bucket') return { kind: 'scooped' };
      failed.push(`舀 ${fmtPos(pos)} 前水源已消失`);
      continue;
    }
    if (heldName(bot, destination) !== 'bucket') {
      failed.push(`舀 ${fmtPos(pos)} 前${destination === 'hand' ? '主手' : '副手'}不是空桶`);
      continue;
    }
    try {
      bot.activateItem(destination === 'off-hand');
    } catch (error: unknown) {
      if (context.signal.aborted) throw new Error('aborted');
      failed.push(`舀 ${fmtPos(pos)} 失败：${errorText(error)}`);
      continue;
    }
    const outcome = await waitForState(bot, context, () => {
      if (heldName(bot, destination) === 'water_bucket') return 'filled' as const;
      const now = blockAt(bot, pos);
      if (now == null) return 'unreadable' as const;
      if (!isWaterSource(now)) return 'gone' as const;
      return undefined;
    });
    if (outcome === 'filled') return { kind: 'scooped' };
    if (outcome === 'unreadable') {
      failed.push(`舀 ${fmtPos(pos)} 后水源方块不可读`);
      continue;
    }
    failed.push(`舀 ${fmtPos(pos)} 时水源消失但桶没装满`);
  }
  return { kind: 'none', skipped, failed };
}

/**
 * 统一水点搜寻：手/副手两种目标槽共用同一遍历与状态确认，不设“只试 N 个水点”的隐藏上限。
 * 会把扫描范围内可舀的水源都收掉（每成功一处就回读真实世界继续，直到没有可舀水源、
 * 没有空桶或全部候选被前置条件排除）；开头若已持有水桶，会按附近是否还有遗留水源如实判定，
 * 不再把“无需/无法舀水”误报成收水成功。
 */
async function pickWater(
  bot: any,
  cell: { x: number; y: number; z: number },
  destination: 'hand' | 'off-hand',
  context: ActionContext,
): Promise<PickWaterResult> {
  checkAbort(context);
  const initiallyFull = heldName(bot, destination) === 'water_bucket';
  let scooped = 0;
  const skipped: string[] = [];
  const failed: string[] = [];
  for (;;) {
    checkAbort(context);
    const sources = waterSourcesAround(bot, cell);
    if (sources.length === 0) {
      const full = heldName(bot, destination) === 'water_bucket';
      if (full) {
        return {
          ok: true,
          scooped,
          remaining: 0,
          heldFull: true,
          reason: scooped === 0 && initiallyFull ? '已持有水桶，附近没有遗留水源' : '',
        };
      }
      if (scooped > 0) {
        return { ok: true, scooped, remaining: 0, heldFull: false, reason: '' };
      }
      return {
        ok: false,
        scooped,
        remaining: 0,
        heldFull: false,
        reason: failed.length > 0 ? failed.join('；') : '附近没有水源',
      };
    }
    // 附近有水源：目标槽必须是空桶。手持满水桶时先换空桶；没有空桶就如实失败。
    if (heldName(bot, destination) !== 'bucket') {
      const equipped = await equipItem(bot, ['bucket'], destination, context);
      if (!equipped.ok) {
        const reasons = [...skipped, ...failed];
        const suffix = reasons.length > 0 ? `（${reasons.join('；')}）` : '';
        const reason = equipped.reason.startsWith('背包没有')
          ? `${equipped.reason}（附近仍有 ${sources.length} 处水源）${suffix}`
          : `附近仍有 ${sources.length} 处水源，但无法换上空桶：${equipped.reason}${suffix}`;
        return {
          ok: false,
          scooped,
          remaining: sources.length,
          heldFull: heldName(bot, destination) === 'water_bucket',
          reason,
        };
      }
    }
    const attempt = await scoopOneSource(bot, cell, destination, context);
    if (attempt.kind === 'scooped') {
      scooped += 1;
      continue;
    }
    skipped.push(...attempt.skipped);
    failed.push(...attempt.failed);
    const remainingList = waterSourcesAround(bot, cell);
    const full = heldName(bot, destination) === 'water_bucket';
    const reasons = [...skipped, ...failed];
    if (remainingList.length === 0) {
      if (full) {
        return {
          ok: scooped > 0,
          scooped,
          remaining: 0,
          heldFull: true,
          reason: reasons.join('；'),
        };
      }
      return {
        ok: false,
        scooped,
        remaining: 0,
        heldFull: false,
        reason: reasons.length > 0 ? reasons.join('；') : '附近没有水源',
      };
    }
    return {
      ok: false,
      scooped,
      remaining: remainingList.length,
      heldFull: full,
      reason: reasons.length > 0 ? reasons.join('；') : `附近仍有 ${remainingList.length} 处水源无法舀取`,
    };
  }
}

/**
 * 有 10 块黑曜石时的可靠路径：直接摆 10 格框。
 *
 * 无四角的 10 格框，侧柱底部和顶排都没有下方支撑；用 4 个角部泥土 +
 * 6 格开口泥土做脚手架，摆完再拆。总共要 10 个模具方块。
 */
async function buildObsidianFrame(
  bot: any,
  site: PortalSite,
  context: ActionContext,
  notes: string[],
): Promise<string> {
  const obsidian = findInventoryItemByName(bot, ['obsidian']);
  if (obsidian == null) return '没有 obsidian';
  const placeMold = async (cells: ReadonlyArray<readonly [number, number]>): Promise<string> => {
    for (const [dx, dy] of cells) {
      checkAbort(context);
      const cell = cellOf(site, dx, dy);
      await ensureReach(bot, site, cell, context, notes);
      const current = blockAt(bot, cell);
      if (current == null) return `脚手架放不上：无法读取方块 ${fmtPos(cell)}`;
      if (MOLD_NAMES.includes(stripNamespace(current.name))) continue;
      const equipped = await equipHand(bot, MOLD_NAMES, context);
      if (!equipped.ok) return `脚手架放不上：${equipped.reason}`;
      const problem = await placeAt(bot, site, cell, MOLD_NAMES, context);
      if (problem !== '') return `脚手架放不上：${fmtPos(cell)}：${problem}`;
    }
    return '';
  };
  const placeObsidian = async (cells: ReadonlyArray<readonly [number, number]>): Promise<string> => {
    for (const [dx, dy] of cells) {
      checkAbort(context);
      const cell = cellOf(site, dx, dy);
      await ensureReach(bot, site, cell, context, notes);
      const current = blockAt(bot, cell);
      if (current == null) return `黑曜石放不上：无法读取方块 ${fmtPos(cell)}`;
      if (stripNamespace(current.name) === 'obsidian') continue;
      const equipped = await equipHand(bot, ['obsidian'], context);
      if (!equipped.ok) return `黑曜石放不上：${equipped.reason}`;
      const problem = await placeAt(bot, site, cell, ['obsidian'], context);
      if (problem !== '') return `黑曜石放不上：${fmtPos(cell)}：${problem}`;
      context.checkpoint({ phase: 'frame', site, index: dx + dy * 4 });
    }
    return '';
  };

  // 1) 底部两角做支撑；2) 底排；3) 侧柱；4) 顶部两角；5) 开口脚手架；6) 顶排。
  const bottomCorners: Array<readonly [number, number]> = [
    [0, 0],
    [3, 0],
  ];
  const bottomRow: Array<readonly [number, number]> = [
    [1, 0],
    [2, 0],
  ];
  const sides: Array<readonly [number, number]> = [
    [0, 1],
    [0, 2],
    [0, 3],
    [3, 1],
    [3, 2],
    [3, 3],
  ];
  const topCorners: Array<readonly [number, number]> = [
    [0, 4],
    [3, 4],
  ];
  const topRow: Array<readonly [number, number]> = [
    [1, 4],
    [2, 4],
  ];
  for (const step of [
    () => placeMold(bottomCorners),
    () => placeObsidian(bottomRow),
    () => placeObsidian(sides),
    () => placeMold(topCorners),
    () => placeMold(OPENING_CELLS),
    () => placeObsidian(topRow),
  ]) {
    const problem = await step();
    if (problem !== '') return problem;
  }
  // 拆脚手架，露出 2×3 开口。
  for (const [dx, dy] of [...bottomCorners, ...topCorners, ...OPENING_CELLS]) {
    checkAbort(context);
    const cell = cellOf(site, dx, dy);
    await ensureReach(bot, site, cell, context, notes);
    await digCell(bot, cell, context);
  }
  return '';
}

/** 门平面另一侧的背墙坐标；机器人站在 -2.5 侧，所以背墙在 +1 侧。 */
function backingSite(site: PortalSite): PortalSite {
  return {
    origin:
      site.axis === 'x'
        ? { x: site.origin.x, y: site.origin.y, z: site.origin.z + 1 }
        : { x: site.origin.x + 1, y: site.origin.y, z: site.origin.z },
    axis: site.axis,
  };
}

/**
 * 逐格浇筑。每格：
 *   1. 在岩浆正前方垫一块实心地板（水格的地板）；
 *   2. 点背墙正面倒岩浆，坑里回读到岩浆源；
 *   3. 立刻点地板顶面倒水——水落在前格，横向流进岩浆源，回读到 obsidian。
 * 站位按行抬高：dy=3 站高一格、dy=4 站高两格，保证视线能穿过正面开口。
 * 全程状态驱动、无固定重试次数；失败如实返回当前状态。
 */
async function castCells(
  bot: any,
  site: PortalSite,
  context: ActionContext,
  cells: ReadonlyArray<readonly [number, number]>,
  notes: string[],
): Promise<string> {
  const plane = site.axis === 'x' ? site.origin.z : site.origin.x;
  const groundY = site.origin.y;
  const standPoint = (cell: Cell): { x: number; y: number; z: number } => {
    // 水要倒在前格地板顶面（y = cell.y）：眼睛必须高于它，dy>=2 起站高。
    const feetY = groundY + Math.max(0, cell.dy - 1);
    return site.axis === 'x'
      ? { x: cell.x + 0.5, y: feetY, z: plane - 2.2 }
      : { x: plane - 2.2, y: feetY, z: cell.z + 0.5 };
  };
  const backFace = (cell: Cell): any =>
    site.axis === 'x'
      ? new Vec3(cell.x + 0.5, cell.y + 0.5, plane + 1)
      : new Vec3(plane + 1, cell.y + 0.5, cell.z + 0.5);
  const frontFloorFace = (cell: Cell): any =>
    site.axis === 'x' ? new Vec3(cell.x + 0.5, cell.y, plane - 0.5) : new Vec3(plane - 0.5, cell.y, cell.z + 0.5);

  const cellBlock = (cell: Cell): any => {
    const block = blockAt(bot, cell);
    if (block == null) throw new Error(`无法读取方块 ${fmtPos(cell)}`);
    return block;
  };
  const ensureStand = async (cell: Cell, stand: { x: number; y: number; z: number }): Promise<void> => {
    const p = bot.entity?.position;
    if (p == null || !Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) {
      throw new Error('读不到自身位置，无法确认浇筑站位');
    }
    if (Math.hypot(p.x - stand.x, p.y - stand.y, p.z - stand.z) <= 2.5) return;
    await walkTo(bot, stand, context, notes);
  };
  const lookFor = async (point: any, label: string): Promise<string> => {
    try {
      await lookAtPoint(bot, point, context);
      return '';
    } catch (error: unknown) {
      if (context.signal.aborted) throw new Error('aborted');
      return `${label}失败：无法看向目标：${errorText(error)}`;
    }
  };

  const castCell = async (cell: Cell, stand: { x: number; y: number; z: number }): Promise<string> => {
    const startBlock = cellBlock(cell);
    const startName = stripNamespace(startBlock.name);
    if (startName === 'obsidian') return '';
    if (startName !== 'lava' && !isReplaceable(startBlock)) {
      return `浇筑没成功（当前 ${startName || '未知'}）`;
    }
    const backRefCoord =
      site.axis === 'x' ? { x: cell.x, y: cell.y, z: plane + 1 } : { x: plane + 1, y: cell.y, z: cell.z };
    const frontFloorCoord =
      site.axis === 'x' ? { x: cell.x, y: cell.y - 1, z: plane - 1 } : { x: plane - 1, y: cell.y - 1, z: cell.z };
    if (startName !== 'lava') {
      await ensureStand(cell, stand);
      const backPoint = backFace(cell);
      const backRef = blockAt(bot, backRefCoord);
      if (backRef == null) return `倒岩浆失败：读不到背墙方块 ${fmtPos(backRefCoord)}`;
      if (!isSolid(backRef)) {
        return `倒岩浆失败：背墙 ${fmtPos(backRefCoord)} 不是实心方块（${stripNamespace(backRef.name) || '未知'}）`;
      }
      const aim = lineOfSightProblem(bot, backRef, backPoint, `背墙 ${fmtPos(cell)}`);
      if (aim != null) return `倒岩浆失败：${aim}`;
      const equipped = await equipHand(bot, ['lava_bucket'], context);
      if (!equipped.ok) return `无法装备岩浆桶：${equipped.reason}`;
      checkAbort(context);
      const currentBlock = cellBlock(cell);
      const currentName = stripNamespace(currentBlock.name);
      if (currentName === 'obsidian') return '';
      if (currentName !== 'lava') {
        if (!isReplaceable(currentBlock)) return `浇筑没成功（当前 ${currentName || '未知'}）`;
        if (heldName(bot, 'hand') !== 'lava_bucket') return '倒岩浆失败：主手不是 lava_bucket';
        const lookProblem = await lookFor(backPoint, '倒岩浆');
        if (lookProblem !== '') return lookProblem;
        checkAbort(context);
        if (heldName(bot, 'hand') !== 'lava_bucket') return '倒岩浆失败：主手不是 lava_bucket';
        const afterLook = cellBlock(cell);
        const afterLookName = stripNamespace(afterLook.name);
        if (afterLookName !== 'lava') {
          if (!isReplaceable(afterLook)) return `浇筑没成功（当前 ${afterLookName || '未知'}）`;
          try {
            bot.activateItem();
          } catch (error: unknown) {
            if (context.signal.aborted) throw new Error('aborted');
            return `倒岩浆失败：${errorText(error)}`;
          }
          // 与 pickWater 相同：1.21.4 use_item 的 sequence ack 只证明服务端收到了包，
          // mineflayer activateItem 不暴露回执，静默拒绝与状态更新尚未到达无法无阈值区分
          // （详见 scoopOneSource 注释）；这里只等真实世界状态，不另设超时/重试上限。
          const lavaOutcome = await waitForState(bot, context, () => {
            const block = blockAt(bot, cell);
            if (block == null) return { kind: 'other' as const, name: '未加载' };
            const name = stripNamespace(block.name);
            if (name === 'lava') return { kind: 'lava' as const };
            if (name === 'obsidian') return { kind: 'obsidian' as const };
            if (isAirName(name) || isReplaceable(block)) return undefined;
            return { kind: 'other' as const, name };
          });
          if (lavaOutcome.kind === 'obsidian') return '';
          if (lavaOutcome.kind === 'other') return `浇筑没成功（当前 ${lavaOutcome.name}）`;
        }
      }
    }
    // 岩浆源已就位，立刻用副手倒水：水倒进前格地板，横向流进岩浆源。
    const beforeWater = cellBlock(cell);
    const beforeWaterName = stripNamespace(beforeWater.name);
    if (beforeWaterName === 'obsidian') return '';
    if (beforeWaterName !== 'lava') return `浇筑没成功（当前 ${beforeWaterName || '未知'}）`;
    await ensureStand(cell, stand);
    const frontPoint = frontFloorFace(cell);
    const frontRef = blockAt(bot, frontFloorCoord);
    if (frontRef == null) return `倒水失败：读不到前格地板 ${fmtPos(frontFloorCoord)}`;
    if (!isSolid(frontRef)) {
      return `倒水失败：前格地板 ${fmtPos(frontFloorCoord)} 不是实心方块（${stripNamespace(frontRef.name) || '未知'}）`;
    }
    const aim = lineOfSightProblem(bot, frontRef, frontPoint, `前格地板 ${fmtPos(cell)}`);
    if (aim != null) return `倒水失败：${aim}`;
    let water = await equipOffhandWater(bot, context);
    if (!water.ok) {
      const refilled = await pickWater(bot, cell, 'off-hand', context);
      water = await equipOffhandWater(bot, context);
      if (!water.ok) {
        const bag = inventoryItems(bot)
          .map((it) => `${stripNamespace(it?.name)}x${it?.count}`)
          .join(',');
        const refillText = refilled.scooped > 0 || refilled.heldFull ? '已舀到水但装备失败' : refilled.reason;
        return `缺少水桶（补舀=${refillText}，背包 ${bag || '空'}，副手 ${stripNamespace(offhandItem(bot)?.name) || '空'}，${water.reason}）`;
      }
    }
    checkAbort(context);
    if (heldName(bot, 'off-hand') !== 'water_bucket') return '倒水失败：副手不是 water_bucket';
    const beforeLook = cellBlock(cell);
    const beforeLookName = stripNamespace(beforeLook.name);
    if (beforeLookName === 'obsidian') return '';
    if (beforeLookName !== 'lava') return `浇筑没成功（当前 ${beforeLookName || '未知'}）`;
    const lookProblem = await lookFor(frontPoint, '倒水');
    if (lookProblem !== '') return lookProblem;
    checkAbort(context);
    if (heldName(bot, 'off-hand') !== 'water_bucket') return '倒水失败：副手不是 water_bucket';
    const afterLook = cellBlock(cell);
    const afterLookName = stripNamespace(afterLook.name);
    if (afterLookName === 'obsidian') return '';
    if (afterLookName !== 'lava') return `浇筑没成功（当前 ${afterLookName || '未知'}）`;
    try {
      bot.activateItem(true);
    } catch (error: unknown) {
      if (context.signal.aborted) throw new Error('aborted');
      return `倒水失败：${errorText(error)}`;
    }
    const waterOutcome = await waitForState(bot, context, () => {
      const block = blockAt(bot, cell);
      if (block == null) return { kind: 'other' as const, name: '未加载' };
      const name = stripNamespace(block.name);
      if (name === 'obsidian') return { kind: 'obsidian' as const };
      if (name === 'lava') return undefined; // 水还在横向流入，继续等状态变化
      return { kind: 'other' as const, name };
    });
    if (waterOutcome.kind === 'obsidian') return '';
    return `浇筑没成功（当前 ${waterOutcome.name}）`;
  };

  const initialWater = await equipOffhandWater(bot, context);
  if (!initialWater.ok) return `缺少水桶（副手放不进去：${initialWater.reason}）`;
  for (const [dx, dy] of cells) {
    checkAbort(context);
    const cell = cellOf(site, dx, dy);
    if (stripNamespace(cellBlock(cell).name) === 'obsidian') {
      context.checkpoint({ phase: 'cast', site, index: dy * 4 + dx });
      continue;
    }
    const stand = standPoint(cell);
    const h = Math.max(0, cell.dy - 1);
    if (h > 0) {
      // 机器人正站在台阶位置时放不了方块：先退后两格，再砌台阶。
      const staging =
        site.axis === 'x' ? { x: stand.x, y: groundY, z: stand.z - 2 } : { x: stand.x - 2, y: groundY, z: stand.z };
      await walkTo(bot, staging, context, notes);
      const stairProblem = await buildStairs(bot, site, stand, h, context);
      if (stairProblem !== '') return `${fmtPos(cell)} 台阶砌不上：${stairProblem}`;
    }
    await walkTo(bot, stand, context, notes);
    const floorProblem = await placeFrontFloor(bot, site, cell, context);
    if (floorProblem !== '') return `${fmtPos(cell)} ${floorProblem}`;
    const problem = await castCell(cell, stand);
    if (problem !== '') return `${fmtPos(cell)} ${problem}`;
    const refill = await pickWater(bot, cell, 'off-hand', context);
    if (!refill.heldFull) {
      note(notes, `${fmtPos(cell)} 浇完后没舀回水：${refill.reason}`);
    } else if (!refill.ok) {
      note(notes, `${fmtPos(cell)} 浇完后附近仍有水源未收：${refill.reason}`);
    }
    context.checkpoint({ phase: 'cast', site, index: dy * 4 + dx });
  }
  return '';
}

/**
 * 浇筑几何（社区标准做法）：背墙 + 门框层实体（外侧墙/四角/内部核心），
 * 10 个门框格是只在正面开口的一格深坑。坑的其余五面由模具或地面挡住，
 * 正面开口只为让机器人看得见、点得中；岩浆和水的倾倒见 castCells。
 */
async function buildOpenCast(bot: any, site: PortalSite, context: ActionContext, notes: string[]): Promise<string> {
  const back = backingSite(site);
  const place = async (target: PortalSite, dx: number, dy: number): Promise<string> => {
    checkAbort(context);
    const cell = cellOf(target, dx, dy);
    await ensureReach(bot, target, cell, context, notes);
    const current = blockAt(bot, cell);
    if (current == null) return `无法读取方块 ${fmtPos(cell)}`;
    if (isSolid(current) && !isLiquidName(stripNamespace(current.name))) return '';
    const equipped = await equipHand(bot, MOLD_NAMES, context);
    if (!equipped.ok) return `无法装备模具方块：${equipped.reason}`;
    return placeAt(bot, target, cell, MOLD_NAMES, context);
  };

  // 背墙先立：它是倒岩浆时的点击面。
  for (let dy = 0; dy <= 4; dy += 1) {
    for (let dx = 0; dx <= 3; dx += 1) {
      const problem = await place(back, dx, dy);
      if (problem !== '') return `背墙放不上：${problem}`;
    }
  }
  // 外侧墙挡住两侧柱的外侧。
  for (let dy = 0; dy <= 4; dy += 1) {
    for (const dx of [-1, 4]) {
      const problem = await place(site, dx, dy);
      if (problem !== '') return `外侧墙放不上：${problem}`;
    }
  }
  // 四角给侧柱当底/顶。
  for (const [dx, dy] of [
    [0, 0],
    [3, 0],
    [0, 4],
    [3, 4],
  ]) {
    const problem = await place(site, dx, dy);
    if (problem !== '') return `角部放不上：${problem}`;
  }

  // 底排先浇：它上面的核心坑此时还是空气，岩浆不会上流；正面倒水也不受影响。
  const bottomProblem = await castCells(
    bot,
    site,
    context,
    [
      [1, 0],
      [2, 0],
    ],
    notes,
  );
  if (bottomProblem !== '') return bottomProblem;

  // 底排成黑曜石后，核心第一层才有下方支撑；核心同时挡住侧柱内侧、给顶排当底。
  for (let dy = 1; dy <= 3; dy += 1) {
    for (const dx of [1, 2]) {
      const problem = await place(site, dx, dy);
      if (problem !== '') return `核心放不上：${problem}`;
    }
  }

  const castProblem = await castCells(bot, site, context, FRAME_CELLS, notes);
  if (castProblem !== '') return castProblem;

  // 拆模具：门框层的模具全拆；背墙只拆开口正后方看得见的部分，
  // 藏在黑曜石后面的土不影响门，也不可达。
  for (let dy = 0; dy <= 4; dy += 1) {
    for (const dx of [-1, 4]) {
      checkAbort(context);
      const cell = cellOf(site, dx, dy);
      await ensureReach(bot, site, cell, context, notes);
      await digCell(bot, cell, context);
    }
  }
  for (const [dx, dy] of [
    [0, 0],
    [3, 0],
    [0, 4],
    [3, 4],
  ]) {
    checkAbort(context);
    const cell = cellOf(site, dx, dy);
    await ensureReach(bot, site, cell, context, notes);
    await digCell(bot, cell, context);
  }
  for (let dy = 1; dy <= 3; dy += 1) {
    for (const dx of [1, 2]) {
      checkAbort(context);
      const cell = cellOf(site, dx, dy);
      await ensureReach(bot, site, cell, context, notes);
      await digCell(bot, cell, context);
    }
  }
  // 门正前方的前格地板和台阶也拆掉。
  const plane = site.axis === 'x' ? site.origin.z : site.origin.x;
  for (let dy = 0; dy <= 4; dy += 1) {
    for (let dx = -1; dx <= 4; dx += 1) {
      for (let d = 1; d <= 5; d += 1) {
        checkAbort(context);
        const c = cellOf(site, dx, dy);
        const pos = site.axis === 'x' ? { x: c.x, y: c.y, z: plane - d } : { x: plane - d, y: c.y, z: c.z };
        const b = blockAt(bot, pos);
        if (b == null) return `清理前格/台阶时无法读取方块 ${fmtPos(pos)}`;
        if (!isSolid(b) || stripNamespace(b.name) === 'obsidian') continue;
        await ensureReach(bot, site, c, context, notes);
        await digCell(bot, pos, context);
      }
    }
  }
  for (const [dx, dy] of OPENING_CELLS) {
    checkAbort(context);
    const cell = cellOf(back, dx, dy);
    await ensureReach(bot, site, cell, context, notes);
    await digCell(bot, cell, context);
  }
  return '';
}

interface IgnitionCandidate {
  target: Cell;
  refCoord: { x: number; y: number; z: number };
  direction: any;
}

/**
 * 点火候选：每个 OPENING_CELLS 空气格 + 与它相邻的 10 格门框黑曜石参考块。
 * direction 从参考块指向目标空气格（mineflayer activateBlock 的面方向语义），
 * cursor 落在该面中心，点击后使用物品作用在目标空气格上。
 */
function ignitionCandidates(site: PortalSite): IgnitionCandidate[] {
  const frameKeys = new Set(FRAME_CELLS.map(([dx, dy]) => `${dx},${dy}`));
  const offsets: ReadonlyArray<readonly [number, number]> = [
    [-1, 0],
    [1, 0],
    [0, -1],
    [0, 1],
  ];
  const candidates: IgnitionCandidate[] = [];
  for (const [ox, oy] of OPENING_CELLS) {
    const target = cellOf(site, ox, oy);
    for (const [ddx, ddy] of offsets) {
      const rdx = ox + ddx;
      const rdy = oy + ddy;
      if (!frameKeys.has(`${rdx},${rdy}`)) continue;
      const refCell = cellOf(site, rdx, rdy);
      const refCoord = { x: refCell.x, y: refCell.y, z: refCell.z };
      const direction = new Vec3(target.x - refCoord.x, target.y - refCoord.y, target.z - refCoord.z);
      candidates.push({ target, refCoord, direction });
    }
  }
  return candidates;
}

async function lightPortal(bot: any, site: PortalSite, context: ActionContext, notes: string[]): Promise<boolean> {
  const equipped = await equipHand(bot, ['flint_and_steel'], context);
  if (!equipped.ok) {
    note(notes, `打火石没法装备：${equipped.reason}`);
    return false;
  }
  const candidates = ignitionCandidates(site);
  for (const candidate of candidates) {
    checkAbort(context);
    const { target, refCoord, direction } = candidate;
    // 准备阶段初筛（不依赖位置）；位置相关的判定在 ensureReach 后重新做。
    const initialTarget = blockAt(bot, target);
    if (initialTarget == null) {
      note(notes, `读不到开口格 ${fmtPos(target)}，跳过`);
      continue;
    }
    if (!isReplaceable(initialTarget)) {
      note(notes, `开口格 ${fmtPos(target)} 是 ${stripNamespace(initialTarget.name) || '未知'}，不能点燃，跳过`);
      continue;
    }
    const initialRef = blockAt(bot, refCoord);
    if (initialRef == null || stripNamespace(initialRef.name) !== 'obsidian') {
      note(notes, `门框格 ${fmtPos(refCoord)} 是 ${stripNamespace(initialRef?.name) || '未知'}，不是 obsidian，跳过`);
      continue;
    }
    await ensureReach(bot, site, target, context, notes);
    checkAbort(context);
    // 动作时刻重读目标格/参考块，不用准备阶段状态。
    const nowTarget = blockAt(bot, target);
    if (nowTarget == null) {
      note(notes, `读不到开口格 ${fmtPos(target)}，跳过`);
      continue;
    }
    if (!isReplaceable(nowTarget)) {
      note(notes, `开口格 ${fmtPos(target)} 是 ${stripNamespace(nowTarget.name) || '未知'}，不能点燃，跳过`);
      continue;
    }
    const nowRef = blockAt(bot, refCoord);
    if (nowRef == null || stripNamespace(nowRef.name) !== 'obsidian') {
      note(notes, `门框格 ${fmtPos(refCoord)} 已不是 obsidian，跳过`);
      continue;
    }
    const facePoint = facePointOf(nowRef, direction);
    const aim = lineOfSightProblem(bot, nowRef, facePoint, `门框格 ${fmtPos(refCoord)}`);
    if (aim != null) {
      note(notes, `${aim}，跳过`);
      continue;
    }
    if (heldName(bot, 'hand') !== 'flint_and_steel') {
      const reequip = await equipHand(bot, ['flint_and_steel'], context);
      if (!reequip.ok) {
        note(notes, `打火石没法装备：${reequip.reason}`);
        return false;
      }
    }
    checkAbort(context);
    if (heldName(bot, 'hand') !== 'flint_and_steel') {
      note(notes, '主手不是打火石，跳过点火');
      continue;
    }
    const lookPoint = new Vec3(facePoint.x, facePoint.y, facePoint.z);
    try {
      await lookAtPoint(bot, lookPoint, context);
    } catch (error: unknown) {
      if (context.signal.aborted) throw new Error('aborted');
      note(notes, `看向门框格 ${fmtPos(refCoord)} 失败：${errorText(error)}`);
      continue;
    }
    checkAbort(context);
    if (heldName(bot, 'hand') !== 'flint_and_steel') {
      note(notes, '主手不是打火石，跳过点火');
      continue;
    }
    const actionTarget = blockAt(bot, target);
    if (actionTarget == null || !isReplaceable(actionTarget)) {
      note(notes, `开口格 ${fmtPos(target)} 在点火前状态变了，跳过`);
      continue;
    }
    const actionRef = blockAt(bot, refCoord);
    if (actionRef == null || stripNamespace(actionRef.name) !== 'obsidian') {
      note(notes, `门框格 ${fmtPos(refCoord)} 在点火前已不是 obsidian，跳过`);
      continue;
    }
    const cursor = faceCursor(direction);
    try {
      await withAbort(
        Promise.resolve().then(() => bot.activateBlock(actionRef, direction, cursor)),
        context.signal,
      );
    } catch (error: unknown) {
      if (context.signal.aborted) throw new Error('aborted');
      note(notes, `点燃 ${fmtPos(refCoord)} 失败：${errorText(error)}`);
      continue;
    }
    // 点火不经 activateBlock 的返回值判断，回读真实世界：
    // 开口出现 portal = 成功；火焰+门框不完整 = 失败；开口被实心方块挡住 = 失败；
    // 门框完整时火焰可能只是转成 portal 的中间状态，继续等真实状态，不用固定计时猜。
    // 若服务端静默拒绝且世界状态完全不变，状态回读无法与“更新尚未到达”区分（见 scoopOneSource
    // 顶部关于 1.21.4 sequence ack 的调研说明），不私自加 timeout/次数上限。
    const frameComplete = (): boolean =>
      FRAME_CELLS.every(([fx, fy]) => {
        const b = blockAt(bot, cellOf(site, fx, fy));
        return b != null && stripNamespace(b.name) === 'obsidian';
      });
    const outcome = await waitForState(bot, context, () => {
      let sawFire = false;
      let blocked: string | null = null;
      for (const [ox, oy] of OPENING_CELLS) {
        const b = blockAt(bot, cellOf(site, ox, oy));
        if (b == null) continue;
        const n = stripNamespace(b.name);
        if (n === 'nether_portal') return { kind: 'portal' as const };
        if (n === 'fire') sawFire = true;
        else if (!isAirName(n) && blocked == null) blocked = n || '实心方块';
      }
      if (blocked != null) return { kind: 'blocked' as const, name: blocked };
      if (sawFire && !frameComplete()) return { kind: 'fire' as const };
      if (sawFire) return undefined;
      const after = blockAt(bot, target);
      if (after == null) return { kind: 'unreadable' as const };
      const afterName = stripNamespace(after.name);
      if (!isAirName(afterName) && !isReplaceable(after)) {
        return { kind: 'other' as const, name: afterName || '未知' };
      }
      return undefined;
    });
    if (outcome.kind === 'portal') return true;
    if (outcome.kind === 'fire') {
      note(notes, `在 ${fmtPos(refCoord)} 点火后开口出现火焰但没有形成传送门，门框可能不完整`);
      return false;
    }
    if (outcome.kind === 'blocked') {
      note(notes, `开口被 ${outcome.name} 挡住，无法形成传送门`);
      return false;
    }
    if (outcome.kind === 'unreadable') {
      note(notes, `点火后读不到开口格 ${fmtPos(target)}，无法确认结果`);
      continue;
    }
    if (outcome.kind === 'other') {
      note(notes, `在 ${fmtPos(refCoord)} 点火后开口格变成 ${outcome.name}，没有形成传送门`);
      continue;
    }
  }
  note(notes, '没有可点燃的 obsidian 门框格');
  return false;
}

async function enterPortal(bot: any, site: PortalSite, context: ActionContext, notes: string[]): Promise<boolean> {
  const center = cellOf(site, 1, 1);
  // 先到门前的地面（不是开口那层，否则目标在空中站不住）。
  const front =
    site.axis === 'x'
      ? { x: center.x + 0.5, y: site.origin.y, z: center.z - 1.5 }
      : { x: center.x - 1.5, y: site.origin.y, z: center.z + 0.5 };
  await attemptGoto(
    navigatorFor(bot),
    navTargets.near(front.x, front.y, front.z, 1),
    context,
    notes,
    `走到门前 ${fmtPos({ x: front.x, y: front.y, z: front.z })}`,
  );
  try {
    await lookAtPoint(bot, new Vec3(center.x + 0.5, center.y + 1, center.z + 0.5), context);
  } catch (error: unknown) {
    if (context.signal.aborted) throw new Error('aborted');
    note(notes, `看向门内失败：${errorText(error)}`);
  }
  let controlAvailable = typeof bot.setControlState === 'function';
  if (!controlAvailable) {
    note(notes, 'bot 不支持 setControlState，无法主动前进，只能原地等待传送');
  } else {
    try {
      bot.setControlState('forward', true);
    } catch (error: unknown) {
      controlAvailable = false;
      note(notes, `无法开始前进：${errorText(error)}`);
    }
  }
  let unknownPosNoted = false;
  const inNether = (): boolean => {
    const dimension = stripNamespace(bot.game?.dimension);
    return dimension === 'the_nether' || dimension === 'nether';
  };
  try {
    for (let round = 0; round < ENTER_ROUNDS; round += 1) {
      checkAbort(context);
      if (inNether()) return true;
      if (controlAvailable) {
        const pos = bot.entity?.position;
        const targetCoord = site.axis === 'x' ? center.z + 0.5 : center.x + 0.5;
        const currentCoord = site.axis === 'x' ? pos?.z : pos?.x;
        if (currentCoord == null || !Number.isFinite(currentCoord)) {
          if (!unknownPosNoted) {
            unknownPosNoted = true;
            note(notes, '读不到自身位置，改为持续按前进键等待传送');
          }
        }
        const distance =
          currentCoord == null || !Number.isFinite(currentCoord) ? null : Math.abs(currentCoord - targetCoord);
        try {
          const move = distance == null ? true : distance > 0.7;
          bot.setControlState('forward', move);
          bot.setControlState('jump', distance == null ? false : move && round % 3 === 0);
        } catch (error: unknown) {
          controlAvailable = false;
          note(notes, `控制前进失败：${errorText(error)}`);
        }
      }
      await waitTicks(bot, ENTER_TICKS_PER_ROUND, context);
    }
    return inNether();
  } finally {
    if (typeof bot.setControlState === 'function') {
      try {
        bot.setControlState('forward', false);
        bot.setControlState('jump', false);
      } catch (error: unknown) {
        note(notes, `停止前进控制失败：${errorText(error)}`);
      }
    }
  }
}

/**
 * 主流程。checkpoint 里有 site 就从那个场地继续（先读世界，幂等）。
 */
export async function buildNetherPortal(
  bot: any,
  context: ActionContext,
  radius: number,
  checkpoint?: PortalCheckpoint,
): Promise<string> {
  const dimensionProblem = portalDimensionProblem(bot);
  if (dimensionProblem !== '') return dimensionProblem;
  const radiusProblem = portalRadiusProblem(radius);
  if (radiusProblem !== '') return radiusProblem;
  const notes: string[] = [];
  try {
    await waitForGround(bot, context);
  } catch (error: unknown) {
    return withNotes(`建门中断：${errorText(error)}`, notes);
  }
  const position = bot.entity?.position;
  if (
    position == null ||
    !Number.isFinite(position.x) ||
    !Number.isFinite(position.y) ||
    !Number.isFinite(position.z)
  ) {
    return withNotes('建门中断：读不到自身的有效位置，无法选址', notes);
  }
  let site: PortalSite | null;
  if (checkpoint?.site != null) {
    site = checkpoint.site;
  } else {
    site = selectPortalSite(bot, radius);
  }
  if (site == null) return withNotes(`附近 ${radius} 格没找到 4×5 的平整实心场地。`, notes);
  if (checkpoint?.site == null) {
    const materialProblem = portalMaterialProblem(bot);
    if (materialProblem !== '') return withNotes(materialProblem, notes);
    context.checkpoint({ phase: 'site', site });
  }

  try {
    await standNearSite(bot, site, context, notes);
    if (countInventoryByName(bot, ['obsidian']) >= 10) {
      // 有现成黑曜石：直接摆框，最可靠。
      const frameProblem = await buildObsidianFrame(bot, site, context, notes);
      if (frameProblem !== '') {
        return withNotes(`${frameProblem}；场地 (${site.origin.x},${site.origin.y},${site.origin.z}) 已保留`, notes);
      }
    } else {
      const castProblem = await buildOpenCast(bot, site, context, notes);
      if (castProblem !== '') {
        return withNotes(`${castProblem}；场地 (${site.origin.x},${site.origin.y},${site.origin.z}) 已保留`, notes);
      }
    }
    if (!(await lightPortal(bot, site, context, notes))) {
      return withNotes('10 格黑曜石已就位，但打火石没能点亮；检查门框是否完整，或自己用 useBlock 点一次', notes);
    }
    const entered = await enterPortal(bot, site, context, notes);
    const frame = cellOf(site, 1, 0);
    const openingCenter = cellOf(site, 1, 1);
    if (!entered) {
      return withNotes(`下界门已点亮在 (${frame.x},${frame.y},${frame.z})，但没等到传送；走进门内等待传送即可`, notes);
    }
    return withNotes(
      `下界门已点亮并进入下界：门框在 (${frame.x},${frame.y},${frame.z})，开口中心 (${openingCenter.x},${openingCenter.y},${openingCenter.z})`,
      notes,
    );
  } catch (error: unknown) {
    const prefix = isHealthDrop(error) ? '建门中断（掉血中止）' : '建门中断';
    return withNotes(
      `${prefix}：${errorText(error)}；场地 (${site.origin.x},${site.origin.y},${site.origin.z}) 已保留，可再次调用续做`,
      notes,
    );
  }
}

/**
 * stop：收水、停手，不拆已成的 obsidian。
 *
 * context 由调用方（BuildNetherPortal.stop）完整传入；清理里的等待/收水/移动/取消检查
 * 全部响应它的 signal。abort 时立刻停止当前等待并返回（停寻路、停挖、停用物品），
 * 不再用永不取消的缺省 signal 挂住身体锁。
 */
export async function stopNetherPortal(
  bot: any,
  checkpoint: PortalCheckpoint | undefined,
  context: ActionContext,
): Promise<string> {
  const stopUsingItem = (): void => {
    try {
      if (bot.usingHeldItem === true && typeof bot.deactivateItem === 'function') bot.deactivateItem();
    } catch {
      // 停用物品失败不影响停手回执。
    }
  };
  navigatorFor(bot).stop();
  try {
    bot.stopDigging?.();
  } catch {
    // 没在挖就算了。
  }
  stopUsingItem();
  const site = checkpoint?.site;
  let waterFailure = '';
  let waterNote = '';
  if (site != null) {
    try {
      // 以门框中部为中心扫描，覆盖整座门的 y 范围（水可能留在任何一行的前格地板上）。
      const result = await pickWater(bot, cellOf(site, 1, 2), 'hand', context);
      if (result.ok) {
        if (result.scooped > 0) {
          waterNote = `；已收水 ${result.scooped} 处`;
        } else if (result.remaining > 0) {
          waterNote = `；仍有 ${result.remaining} 处水源未收${result.reason ? `（${result.reason}）` : ''}`;
        } else {
          waterNote = result.heldFull ? '；已持有水桶，附近没有遗留水源，无需收水' : '；附近没有遗留水源，无需收水';
        }
      } else if (result.scooped > 0) {
        const tail = result.remaining > 0 ? `，仍有 ${result.remaining} 处水源未收` : '';
        waterNote = `；已收水 ${result.scooped} 处${tail}${result.reason ? `（${result.reason}）` : ''}`;
      } else if (result.remaining === 0 && result.reason === '附近没有水源') {
        waterNote = '；附近没有遗留水源，无需收水';
      } else {
        waterFailure = result.reason || `附近仍有 ${result.remaining} 处水源`;
      }
    } catch (error: unknown) {
      waterFailure = context.signal.aborted ? `清理已被取消：${errorText(error)}` : errorText(error);
    } finally {
      stopUsingItem();
    }
  }
  const at = site == null ? '' : `（场地 ${site.origin.x},${site.origin.y},${site.origin.z}）`;
  const waterPart = waterFailure !== '' ? `；收水未完成：${waterFailure}` : waterNote;
  return `建门已停手${at}；已生成的 obsidian 保留，可再次调用续做${waterPart}`;
}
