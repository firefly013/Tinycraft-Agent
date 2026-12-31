/**
 * path worker 的破坏守卫注册入口（传给 createBaritonePlugin 的 workerSetupModule）。
 *
 * worker 线程启动时由 baritone 的 path worker 执行 `await import(workerSetupModule)`；
 * 本模块顶层把 tinycraft 的完整液体破坏守卫登记到 baritone-mf 的线程级注册表
 * （Symbol.for 共享，worker bundle 与通过包入口加载的 registerBreakGuard 看到同一项）。
 * 模块只有注册副作用，不输出日志；重复导入或重复调用 register() 都是幂等的。
 */
import { registerBreakGuard } from 'baritone-mf';
import type { BreakGuard } from 'baritone-mf';
import { createLiquidBreakGuard } from './baritone_guard.ts';

/** 当前线程共享的液体破坏守卫实例。 */
export const guard: BreakGuard = createLiquidBreakGuard();

/** 把共享守卫登记到 baritone-mf 注册表（幂等；注册表被清空后可再次调用）。 */
export function register(): void {
  registerBreakGuard(guard);
}

register();
