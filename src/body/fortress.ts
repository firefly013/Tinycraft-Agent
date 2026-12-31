/**
 * FindFortress：在下界沿一个方向直线搜索，报告最近的要塞/烈焰人。
 *
 * 只负责“走过去 + 看 + 报告”，不主动进要塞、不打怪、不决定要不要继续。
 * 1.16+ 的要塞是 432×432 区域抽样，没有方向捷径；所以这里按用户给的方向走，
 * 找不到就明确说“走了 N 格没发现”，把换方向的决定交回模型。
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { isBoundedTimeout, type ActionContext } from '../shared/body.ts';
import { finitePosition, num } from '../shared/live_state.ts';
import { stripNamespace } from './items.ts';
import { goals, navigatorFor } from './navigator.ts';
import { nearestBlocks } from './ores.ts';

export type Direction = 'x+' | 'x-' | 'z+' | 'z-';

export interface FortressCheckpoint {
  readonly origin?: { x: number; y: number; z: number };
  readonly direction?: Direction;
  readonly walked?: number;
}

const STEP = 24;
const DEFAULT_MAX = 512;
const MAX_DISTANCE = 4096;
const STOP_AT = 16;
const SCAN_RADIUS = 48;
const BLAZE_RADIUS = 24;
const TARGET_Y_MIN = 60;
const TARGET_Y_MAX = 80;
/**
 * 单段寻路不设隐藏墙钟超时：只由取消信号（Stop）或寻路自身错误结束。
 * Navigator.goto 接口要求毫秒超时，这里取 Node 定时器允许的最大延迟（约 24.8 天），
 * 不再保留未批准的 45 秒单段上限。
 */
const NO_SEGMENT_TIMEOUT_MS = 2_147_483_647;

function received(value: unknown): string {
  return typeof value === 'string' ? JSON.stringify(value) : String(value);
}

function parseMaxDistance(value: unknown): { ok: true; value: number } | { ok: false; message: string } {
  if (value == null) return { ok: true, value: DEFAULT_MAX };
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
    return { ok: false, message: `maxDistance 无效：必须是有限整数，收到 ${received(value)}。` };
  }
  return { ok: true, value: Math.max(STEP, Math.min(MAX_DISTANCE, value)) };
}

function progressAlongDirection(
  position: { x: number; y: number; z: number },
  origin: { x: number; y: number; z: number },
  direction: Direction,
): number {
  const { dx, dz } = offsetOf(direction);
  return Math.floor((position.x - origin.x) * dx + (position.z - origin.z) * dz);
}

/** 当前真实坐标沿方向相对起点的实际进度；坐标读不到返回 null（未知，不猜）。 */
function actualProgress(
  bot: any,
  origin: { x: number; y: number; z: number },
  direction: Direction,
  maxDistance?: number,
): number | null {
  let position: { x: number; y: number; z: number } | null;
  try {
    position = finitePosition(bot.entity?.position);
  } catch {
    position = null;
  }
  if (position == null) return null;
  const progress = Math.max(0, progressAlongDirection(position, origin, direction));
  return maxDistance == null ? progress : Math.min(maxDistance, progress);
}

function interruptedReport(
  bot: any,
  context: ActionContext,
  origin: { x: number; y: number; z: number },
  direction: Direction,
  maxDistance: number,
  lastWalked: number,
): string {
  const actual = actualProgress(bot, origin, direction, maxDistance);
  if (actual == null) {
    return `FindFortress 被打断了，但自己的坐标读不到，无法确认朝 ${direction} 的实际进度；上次检查点进度 ${lastWalked} 格`;
  }
  context.checkpoint({ phase: 'walk', origin, direction, walked: actual });
  return `FindFortress 被打断了，已经朝 ${direction} 走了 ${actual} 格`;
}

function inNether(bot: any): boolean {
  const dimension = stripNamespace(bot.game?.dimension);
  return dimension === 'the_nether' || dimension === 'nether';
}

function directionFromYaw(yaw: unknown): Direction | null {
  const value = num(yaw);
  if (value == null) return null;
  // Minecraft yaw: 0=南(+z), 90=西(-x), 180=北(-z), 270=东(+x)。
  const normalized = ((value % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
  const quarter = Math.round(normalized / (Math.PI / 2)) % 4;
  return (['z+', 'x-', 'z-', 'x+'] as const)[quarter]!;
}

function parseDirection(value: unknown): Direction | null {
  return value === 'x+' || value === 'x-' || value === 'z+' || value === 'z-' ? value : null;
}

function offsetOf(direction: Direction): { dx: number; dz: number } {
  switch (direction) {
    case 'x+':
      return { dx: 1, dz: 0 };
    case 'x-':
      return { dx: -1, dz: 0 };
    case 'z+':
      return { dx: 0, dz: 1 };
    case 'z-':
      return { dx: 0, dz: -1 };
  }
}

/**
 * 烈焰人危险报告。坐标/距离读不到不按"很远/没危险"处理：
 * 精确区分坐标可读与不可读的烈焰人数量，未知不当安全。
 */
function nearbyDanger(bot: any): string | null {
  const blazes = (Object.values(bot.entities ?? {}) as any[]).filter((entity) => entity?.name === 'blaze');
  if (blazes.length === 0) return null;
  const self = finitePosition(bot.entity?.position);
  const readable = blazes
    .map((blaze) => finitePosition(blaze?.position))
    .filter((position): position is { x: number; y: number; z: number } => position != null);
  const unreadable = blazes.length - readable.length;
  if (self == null) {
    return `检测到 ${blazes.length} 只烈焰人（坐标可读 ${readable.length} 只、坐标不可读 ${unreadable} 只），但自己的坐标读不到，无法计算距离，不能当作安全`;
  }
  let nearCount = 0;
  let nearest: { x: number; y: number; z: number } | null = null;
  let nearestDistance = Number.POSITIVE_INFINITY;
  for (const position of readable) {
    const distance = Math.hypot(position.x - self.x, position.y - self.y, position.z - self.z);
    if (distance <= BLAZE_RADIUS) {
      nearCount += 1;
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearest = position;
      }
    }
  }
  if (nearest != null) {
    const unknownNote =
      unreadable > 0
        ? `（坐标可读 ${readable.length} 只、坐标不可读 ${unreadable} 只，其中不可读的距离读不到，不能当作安全）`
        : '';
    return `附近有 ${nearCount} 只烈焰人${unknownNote}，最近在 (${Math.floor(nearest.x)}, ${Math.floor(nearest.y)}, ${Math.floor(nearest.z)})`;
  }
  if (unreadable > 0) {
    const readableNote = readable.length > 0 ? `坐标可读的 ${readable.length} 只都在 ${BLAZE_RADIUS} 格以外；` : '';
    return `检测到 ${blazes.length} 只烈焰人（坐标可读 ${readable.length} 只、坐标不可读 ${unreadable} 只）：${readableNote}坐标不可读的 ${unreadable} 只距离读不到，不能当作安全`;
  }
  return null; // 全部可读且都超出 BLAZE_RADIUS：确实没有近处危险。
}

function reportFound(bot: any, blocks: any[], label: string): string | null {
  if (blocks.length === 0) return null;
  const readable = blocks
    .map((block) => finitePosition(block?.position))
    .filter((position): position is { x: number; y: number; z: number } => position != null);
  const unreadable = blocks.length - readable.length;
  const unknownBlocksNote = unreadable > 0 ? `（另有 ${unreadable} 个${label}坐标不可读）` : '';
  if (readable.length === 0) return `发现${label}，但坐标读不到，算不出距离`;
  const self = finitePosition(bot.entity?.position);
  if (self == null) {
    // 自己的坐标未知：算不出距离，但"发现了"是事实——报坐标、距离标未知，不假装没发现。
    const at = readable[0]!;
    return `发现${label}在 (${Math.floor(at.x)}, ${Math.floor(at.y)}, ${Math.floor(at.z)})，但自己的坐标读不到，算不出距离${unknownBlocksNote}`;
  }
  const nearest = readable
    .map((position) => ({
      position,
      distance: Math.hypot(position.x + 0.5 - self.x, position.y + 0.5 - self.y, position.z + 0.5 - self.z),
    }))
    .sort((a, b) => a.distance - b.distance)[0]!;
  const at = nearest.position;
  const where = `(${Math.floor(at.x)}, ${Math.floor(at.y)}, ${Math.floor(at.z)})，距离 ${nearest.distance.toFixed(1)} 格`;
  if (nearest.distance <= STOP_AT) {
    return `发现${label}就在附近：${where}。先停在这里，别直接冲进去；确认周围再决定怎么打${unknownBlocksNote}`;
  }
  return `发现${label}：${where}。朝这个坐标 goTo 过去，别一路直线冲过头${unknownBlocksNote}`;
}

/**
 * 主流程。checkpoint 里有 origin/direction/walked 就从断点继续。
 */
export async function findFortress(
  bot: any,
  context: ActionContext,
  args: Record<string, unknown>,
  checkpoint?: FortressCheckpoint,
): Promise<string> {
  if (!inNether(bot)) {
    return `FindFortress 只能在下界用；当前维度是 ${stripNamespace(bot.game?.dimension) || '未知'}`;
  }
  const self = finitePosition(bot.entity?.position);
  if (self == null) return '还没有自己的位置，等出生/加载完再找';
  const nav = navigatorFor(bot);
  const direction =
    parseDirection(args.direction) ?? parseDirection(checkpoint?.direction) ?? directionFromYaw(bot.entity?.yaw);
  if (direction == null) {
    return '当前朝向读不到，无法确定前进方向；请显式给 direction（x+ / x- / z+ / z-）';
  }
  const maxDistanceParsed = parseMaxDistance(args.maxDistance);
  if (!maxDistanceParsed.ok) return maxDistanceParsed.message;
  const maxDistance = maxDistanceParsed.value;

  let origin: { x: number; y: number; z: number };
  if (checkpoint?.origin == null) {
    origin = { x: Math.floor(self.x), y: Math.floor(self.y), z: Math.floor(self.z) };
  } else {
    const checkedOrigin = finitePosition(checkpoint.origin);
    if (checkedOrigin == null) {
      return '检查点 origin 坐标无效（读不到有限坐标），无法继续；请重新调用 FindFortress。';
    }
    origin = checkedOrigin;
  }
  let walked: number;
  if (checkpoint?.walked == null) {
    walked = 0;
  } else {
    const rawWalked = checkpoint.walked;
    if (typeof rawWalked !== 'number' || !Number.isFinite(rawWalked) || !Number.isInteger(rawWalked) || rawWalked < 0) {
      return `检查点 walked 无效：必须是非负整数，收到 ${received(rawWalked)}。`;
    }
    walked = rawWalked;
  }
  const { dx, dz } = offsetOf(direction);
  const targetY = Math.max(TARGET_Y_MIN, Math.min(TARGET_Y_MAX, Math.floor(origin.y)));
  if (context.signal.aborted) {
    return interruptedReport(bot, context, origin, direction, maxDistance, walked);
  }
  if (walked > maxDistance) {
    return `检查点已朝 ${direction} 走了 ${walked} 格，超过本次 maxDistance ${maxDistance}；不再前进。`;
  }
  // 每段目标始终基于真实进度 walked 推进（超时也只更新真实进度后再算下一段）；
  // lastTarget 防止超时零前进时反复重试同一个目标。
  let lastTarget: number | null = null;

  while (!context.signal.aborted && walked < maxDistance) {
    const next = Math.min(maxDistance, walked + STEP);
    if (lastTarget != null && next <= lastTarget) break;
    lastTarget = next;
    const x = origin.x + dx * next;
    const z = origin.z + dz * next;
    let timedOut = false;
    try {
      // 不走 `if (nav.available)` 分支：寻路不可用时 goto 会立即明确拒绝，
      // 不能跳过行走却照样推进 walked、最后虚报“走了 N 格”。
      await nav.goto(new goals.GoalNear(x, targetY, z, 2), context, { timeoutMs: NO_SEGMENT_TIMEOUT_MS });
    } catch (error: unknown) {
      if (context.signal.aborted) {
        return interruptedReport(bot, context, origin, direction, maxDistance, walked);
      }
      // 超时 = 这一段放弃等待，继续朝下一段走；真实错误（寻路不可用/液体守卫等）停手如实报。
      if (!isBoundedTimeout(error)) {
        return `走到 (${x},${targetY},${z}) 失败：${error instanceof Error ? error.message : String(error)}`;
      }
      timedOut = true;
    }
    if (timedOut) {
      const actual = actualProgress(bot, origin, direction, maxDistance);
      if (actual == null) {
        return `走到 (${x},${targetY},${z}) 寻路超时，且自己的坐标读不到，无法确认实际位置和进度；上次检查点进度 ${walked} 格。`;
      }
      walked = actual;
    } else {
      walked = next;
    }
    context.checkpoint({ phase: 'walk', origin, direction, walked });

    // 不设命中数量上限：最近 4 个都不可读时仍要看到更远的可读目标。
    const bricks = nearestBlocks(bot, 'nether_bricks', Number.POSITIVE_INFINITY, SCAN_RADIUS);
    const foundBricks = reportFound(bot, bricks, '下界砖/要塞');
    if (foundBricks != null) return foundBricks;
    const spawners = nearestBlocks(bot, 'spawner', Number.POSITIVE_INFINITY, SCAN_RADIUS);
    const foundSpawner = reportFound(bot, spawners, '刷怪笼');
    if (foundSpawner != null) return foundSpawner;
    const blaze = nearbyDanger(bot);
    if (blaze != null) return `${blaze}；要塞很可能就在附近`;
  }

  if (context.signal.aborted) {
    return interruptedReport(bot, context, origin, direction, maxDistance, walked);
  }
  return `朝 ${direction} 走了 ${walked} 格没发现要塞/下界砖/刷怪笼。`;
}

export async function stopFindFortress(bot: any, checkpoint?: FortressCheckpoint): Promise<string> {
  navigatorFor(bot).stop();
  const direction = parseDirection(checkpoint?.direction);
  let origin: { x: number; y: number; z: number } | null = null;
  if (checkpoint?.origin != null) {
    try {
      origin = finitePosition(checkpoint.origin);
    } catch {
      origin = null;
    }
  }
  const lastWalked =
    typeof checkpoint?.walked === 'number' && Number.isFinite(checkpoint.walked) ? `${checkpoint.walked}` : null;
  const lastNote = lastWalked == null ? '' : `；上次检查点进度 ${lastWalked} 格`;
  if (direction == null) {
    return `FindFortress 已停手（无法确认实际进度：检查点缺少有效方向${lastNote}）`;
  }
  if (origin == null) {
    return `FindFortress 已停手（朝 ${direction}，无法确认实际进度：检查点缺少有效起点${lastNote}）`;
  }
  const actual = actualProgress(bot, origin, direction);
  if (actual == null) {
    return `FindFortress 已停手（朝 ${direction}，无法确认实际进度：自己的坐标读不到${lastNote}）`;
  }
  return `FindFortress 已停手（朝 ${direction} 走了 ${actual} 格）`;
}
