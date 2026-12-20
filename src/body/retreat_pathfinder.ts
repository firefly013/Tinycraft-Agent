/**
 * 安全撤退的真实寻路器适配层：精确方块目标 + 停稳确认。
 *
 * 每次调用动态读取 bot.pathfinder：出生后才安装的液体目标守卫会替换 goto，
 * 缓存方法引用会绕过守卫。停止时先让 pathfinder 置位，再清目标触发同步收尾，
 * 并等到 path_stop 或路径/目标/移动状态确认后才返回。
 */
import { createRequire } from 'node:module';
import type { RetreatPoint, RetreatWalker } from './retreat.ts';

// CJS 互操作：pathfinder 的 `module.exports = {…}` 无法被 Node ESM 静态识别，
// 命名 import 在运行时会炸，所以统一走 createRequire。
const require = createRequire(import.meta.url);
const { goals } = require('mineflayer-pathfinder') as {
  goals: { GoalBlock: new (x: number, y: number, z: number) => unknown };
};

export interface RetreatPathfinder {
  goto?(goal: unknown): Promise<void> | void;
  stop?(): void;
  setGoal?(goal: unknown): void;
  isMoving?(): boolean;
  readonly goal?: unknown;
}

export interface RetreatPathfinderBot {
  pathfinder?: RetreatPathfinder;
  on?(event: string, listener: () => void): unknown;
  removeListener?(event: string, listener: () => void): unknown;
}

const STOP_CONFIRM_TICKS = 50;

export function createRetreatWalker(bot: RetreatPathfinderBot): RetreatWalker {
  return {
    async gotoExact(target: RetreatPoint): Promise<void> {
      const pathfinder = bot.pathfinder;
      if (pathfinder == null || typeof pathfinder.goto !== 'function') {
        const error = new Error(`没有可用的寻路器，无法走到精确节点 (${target.x}, ${target.y}, ${target.z})`);
        error.name = 'NoPath';
        throw error;
      }
      await pathfinder.goto(new goals.GoalBlock(target.x, target.y, target.z));
    },

    async stop(): Promise<void> {
      const pathfinder = bot.pathfinder;
      if (pathfinder == null) return;
      let pathStopped = false;
      const onPathStop = (): void => {
        pathStopped = true;
      };
      bot.on?.('path_stop', onPathStop);
      try {
        // pathfinder.stop() 只置 stopPathing 标志；紧接着的 setGoal(null) 触发
        // resetPath → stop，清掉旧路径/旧目标/控制状态并发出 path_stop。
        pathfinder.stop?.();
        pathfinder.setGoal?.(null);
        const confirmed = (): boolean => pathStopped || (!pathfinder.isMoving?.() && pathfinder.goal == null);
        for (let tick = 0; tick < STOP_CONFIRM_TICKS && !confirmed(); tick += 1) {
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
        if (!confirmed()) {
          throw new Error('寻路器停止未确认：旧路径尚未停稳，不能继续设置下一目标');
        }
      } finally {
        bot.removeListener?.('path_stop', onPathStop);
      }
    },
  };
}
