/**
 * 安全撤退的导航适配层：精确方块目标 + 停稳确认。
 *
 * 行走与停止全部经 Navigator（唯一导航引擎）：每次调用动态读取 navigatorFor(bot)，
 * 不缓存方法引用，保证与身体装配共享同一实例与目标守卫。停止先让 Navigator 立即
 * 停手（forceCancel + 清输入），再在调用方显式给出的时限内等它确实停稳；未确认
 * 停稳时抛错，撤退循环据此终态退出、绝不设置下一目标。
 */
import type { ActionContext } from '../shared/body.ts';
import type { RetreatPoint, RetreatWalker } from './retreat.ts';
import { navTargets, navigatorFor } from './navigator.ts';

export function createRetreatWalker(bot: unknown): RetreatWalker {
  // 撤退是反射来源；gotoExact 没有外部取消参数，取消/停止统一由 stop()/Navigator.stop 负责。
  const context: ActionContext = {
    signal: new AbortController().signal,
    checkpoint: () => {},
    origin: 'reflex',
  };
  return {
    async gotoExact(target: RetreatPoint): Promise<void> {
      // 精确方块目标（对应 Navigator 的 block/GoalBlock），不设业务超时：
      // 单腿行走时限由撤退循环的受控行走预算统一控制，超时后先调 stop() 停稳再分类。
      // NoPath 原样透传（retreat 按 error.name === 'NoPath' 分类），引擎不可用/取消等如实透传。
      await navigatorFor(bot).goto(navTargets.block(target.x, target.y, target.z), context);
    },

    async stop(timeoutMs: number): Promise<void> {
      const nav = navigatorFor(bot);
      nav.stop();
      const settled = await nav.settle(timeoutMs);
      if (!settled) {
        throw new Error('寻路器停止未确认：旧路径尚未停稳，不能继续设置下一目标');
      }
    },
  };
}
