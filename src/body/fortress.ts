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
const STOP_AT = 16;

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
    if (distance <= 24) {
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
    const readableNote = readable.length > 0 ? `坐标可读的 ${readable.length} 只都在 24 格以外；` : '';
    return `检测到 ${blazes.length} 只烈焰人（坐标可读 ${readable.length} 只、坐标不可读 ${unreadable} 只）：${readableNote}坐标不可读的 ${unreadable} 只距离读不到，不能当作安全`;
  }
  return null; // 全部可读且都超出 24 格：确实没有近处危险。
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
  const maxDistance = Math.max(STEP, Math.min(4096, Number(args.maxDistance ?? DEFAULT_MAX)));
  const origin = checkpoint?.origin ?? { x: Math.floor(self.x), y: Math.floor(self.y), z: Math.floor(self.z) };
  let walked = Math.max(0, Number(checkpoint?.walked ?? 0));
  const { dx, dz } = offsetOf(direction);
  const targetY = Math.max(60, Math.min(80, Math.floor(origin.y)));

  while (!context.signal.aborted && walked < maxDistance) {
    const next = Math.min(maxDistance, walked + STEP);
    const x = origin.x + dx * next;
    const z = origin.z + dz * next;
    try {
      // 不走 `if (nav.available)` 分支：寻路不可用时 goto 会立即明确拒绝，
      // 不能跳过行走却照样推进 walked、最后虚报“走了 N 格”。
      await nav.goto(new goals.GoalNear(x, targetY, z, 2), context, { timeoutMs: 45_000 });
    } catch (error: unknown) {
      // 超时 = 这一段放弃等待，继续朝下一段走；真实错误（寻路不可用/液体守卫等）停手如实报。
      if (!isBoundedTimeout(error)) {
        return `走到 (${x},${targetY},${z}) 失败：${error instanceof Error ? error.message : String(error)}`;
      }
    }
    walked = next;
    context.checkpoint({ phase: 'walk', origin, direction, walked });

    const bricks = nearestBlocks(bot, 'nether_bricks', 4, 48);
    const foundBricks = reportFound(bot, bricks, '下界砖/要塞');
    if (foundBricks != null) return foundBricks;
    const spawners = nearestBlocks(bot, 'spawner', 4, 48);
    const foundSpawner = reportFound(bot, spawners, '刷怪笼');
    if (foundSpawner != null) return foundSpawner;
    const blaze = nearbyDanger(bot);
    if (blaze != null) return `${blaze}；要塞很可能就在附近`;
  }

  if (context.signal.aborted) return `FindFortress 被打断了，已经朝 ${direction} 走了 ${walked} 格`;
  return `朝 ${direction} 走了 ${walked} 格没发现要塞/下界砖/刷怪笼。`;
}

export async function stopFindFortress(bot: any, checkpoint?: FortressCheckpoint): Promise<string> {
  navigatorFor(bot).stop();
  return `FindFortress 已停手（朝 ${checkpoint?.direction ?? '未知方向'} 走了 ${checkpoint?.walked ?? 0} 格）`;
}
