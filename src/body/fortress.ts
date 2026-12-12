/**
 * FindFortress：在下界沿一个方向直线搜索，报告最近的要塞/烈焰人。
 *
 * 只负责“走过去 + 看 + 报告”，不主动进要塞、不打怪、不决定要不要继续。
 * 1.16+ 的要塞是 432×432 区域抽样，没有方向捷径；所以这里按用户给的方向走，
 * 找不到就明确说“走了 N 格没发现”，把换方向的决定交回模型。
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { createRequire } from 'node:module';
import type { ActionContext } from '../shared/body.ts';
import { nearestBlocks } from './ores.ts';

const require = createRequire(import.meta.url);
const { goals } = require('mineflayer-pathfinder') as {
  goals: { GoalNear: new (x: number, y: number, z: number, range?: number) => unknown };
};

export type Direction = 'x+' | 'x-' | 'z+' | 'z-';

export interface FortressCheckpoint {
  readonly origin?: { x: number; y: number; z: number };
  readonly direction?: Direction;
  readonly walked?: number;
}

const STEP = 24;
const DEFAULT_MAX = 512;
const STOP_AT = 16;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function normalizeDimension(value: unknown): string {
  return typeof value === 'string' ? value.replace(/^minecraft:/, '') : '';
}

function inNether(bot: any): boolean {
  const dimension = normalizeDimension(bot.game?.dimension);
  return dimension === 'the_nether' || dimension === 'nether';
}

function directionFromYaw(yaw: number): Direction {
  // Minecraft yaw: 0=南(+z), 90=西(-x), 180=北(-z), 270=东(+x)。
  const normalized = ((yaw % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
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

function nearbyDanger(bot: any): string | null {
  try {
    const blazes = Object.values(bot.entities ?? {}).filter(
      (entity: any) =>
        entity?.name === 'blaze' && Number(entity.position?.distanceTo?.(bot.entity?.position) ?? 999) <= 24,
    ) as any[];
    if (blazes.length === 0) return null;
    const first = blazes[0]!;
    return `附近有 ${blazes.length} 只烈焰人，最近在 (${Math.floor(first.position.x)}, ${Math.floor(first.position.y)}, ${Math.floor(first.position.z)})`;
  } catch {
    return null;
  }
}

function reportFound(bot: any, blocks: any[], label: string): string | null {
  const self = bot.entity?.position;
  if (self == null || blocks.length === 0) return null;
  const nearest = blocks
    .map((block) => ({
      block,
      distance: Math.hypot(
        block.position.x + 0.5 - self.x,
        block.position.y + 0.5 - self.y,
        block.position.z + 0.5 - self.z,
      ),
    }))
    .sort((a, b) => a.distance - b.distance)[0]!;
  const at = nearest.block.position;
  const where = `(${Math.floor(at.x)}, ${Math.floor(at.y)}, ${Math.floor(at.z)})，距离 ${nearest.distance.toFixed(1)} 格`;
  if (nearest.distance <= STOP_AT) {
    return `发现${label}就在附近：${where}。先停在这里，别直接冲进去；确认周围再决定怎么打`;
  }
  return `发现${label}：${where}。朝这个坐标 goTo 过去，别一路直线冲过头`;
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
    return `FindFortress 只能在下界用；当前维度是 ${normalizeDimension(bot.game?.dimension) || '未知'}，先进传送门`;
  }
  const self = bot.entity?.position;
  if (self == null) return '还没有自己的位置，等出生/加载完再找';
  const direction =
    parseDirection(args.direction) ?? checkpoint?.direction ?? directionFromYaw(Number(bot.entity?.yaw ?? 0));
  const maxDistance = Math.max(STEP, Math.min(4096, Number(args.maxDistance ?? DEFAULT_MAX)));
  const origin = checkpoint?.origin ?? { x: Math.floor(self.x), y: Math.floor(self.y), z: Math.floor(self.z) };
  let walked = Math.max(0, Number(checkpoint?.walked ?? 0));
  const { dx, dz } = offsetOf(direction);
  const targetY = Math.max(60, Math.min(80, Math.floor(origin.y)));

  const deadline = Date.now() + 10 * 60_000;
  while (!context.signal.aborted && Date.now() < deadline && walked < maxDistance) {
    const next = Math.min(maxDistance, walked + STEP);
    const x = origin.x + dx * next;
    const z = origin.z + dz * next;
    try {
      if (bot.pathfinder?.goto != null) {
        await Promise.race([bot.pathfinder.goto(new goals.GoalNear(x, targetY, z, 2)), sleep(45_000)]);
      }
    } catch (error: unknown) {
      return `走到 (${x},${targetY},${z}) 失败：${error instanceof Error ? error.message : String(error)}；地形挡住了，换方向或先搭桥`;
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
  if (Date.now() >= deadline) return `FindFortress 超时：朝 ${direction} 走了 ${walked} 格还没发现要塞；换方向或继续`;
  return `朝 ${direction} 走了 ${walked} 格没发现要塞/下界砖/刷怪笼；建议换一个方向再调用`;
}

export async function stopFindFortress(bot: any, checkpoint?: FortressCheckpoint): Promise<string> {
  try {
    bot.pathfinder?.stop?.();
  } catch {
    // 没寻路就算了。
  }
  return `FindFortress 已停手（朝 ${checkpoint?.direction ?? '未知方向'} 走了 ${checkpoint?.walked ?? 0} 格）`;
}
