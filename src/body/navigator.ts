/**
 * 寻路收口：bot.pathfinder 的唯一适配器。
 *
 * 为什么有这个模块：pathfinder 的调用曾经散在七个文件里——超时/取消五种写法
 * （bounded、手搓计时器、sleep 竞态、裸 await 无超时），goals 五处本地 require
 * 各写一份类型，Movements 配置、液体守卫、thinkTimeout 各管一段，collectblock
 * 插件还会在内部调 bot.pathfinder.goto 并自换 Movements。改一处寻路行为，就得
 * 追着所有调用点改一遍。
 *
 * 现在只有一个收口：
 *   - 我们的寻路全走 nav.goto()：超时/取消都先停底层寻路再 reject；
 *   - 液体目标守卫是对 bot.pathfinder.goto 的补丁式收口——collectblock 这类
 *     库的隐藏调用也经过这个补丁，一处收口全部覆盖；nav.goto 自身也走同一补丁，
 *     我们的代码与库内调用共享同一道守卫；
 *   - Movements 配置归 ensureMovements()（含 thinkTimeout、collectblock 同步），
 *     其他代码只调它确认装好。
 *
 * CJS 互操作：mineflayer-pathfinder 是 module.exports，命名 import 在 Node ESM
 * 下运行时不可靠，统一走 createRequire——只做这一次。
 */
import { createRequire } from 'node:module';
import { bounded, type ActionContext, type GuardNote } from '../shared/body.ts';
import { isLiquidBlock, pathfinderAvoidNames } from './hazards.ts';
import { blockOpensLiquidRisk } from './liquid_risk.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyBot = any;
type AnyMovements = any;

const require = createRequire(import.meta.url);
const pathfinderModule = require('mineflayer-pathfinder') as {
  pathfinder: (bot: AnyBot) => void;
  Movements: new (bot: AnyBot) => AnyMovements;
  goals: PathfinderGoals;
};
const { Vec3 } = require('vec3') as { Vec3: new (x: number, y: number, z: number) => any };

/** 本项目用到的目标构造器（库里还有别的 goal，只给用到的上类型）。 */
export interface PathfinderGoals {
  /** GoalNear：接受 (vec3, range) 或 (x, y, z, range) 两种构造。 */
  GoalNear: new (posOrX: any, y?: number, z?: number, range?: number) => unknown;
  /** GoalPlaceBlock：走到能放置到 pos 的位置。 */
  GoalPlaceBlock: new (pos: any, world: unknown, options?: Record<string, unknown>) => unknown;
}

export const goals = pathfinderModule.goals;

export interface GotoOptions {
  /** 硬超时（毫秒）：pathfinder 的 goto 有时永不 resolve（目标不可达/物理卡住）。 */
  timeoutMs: number;
  /** 超时回执文案；缺省"寻路超时（N 秒）"。 */
  timeoutText?: string;
  /** 这次寻路期间把 thinkTimeout 临时抬到该值（毫秒）（深目标/复杂洞穴），结束还原。 */
  thinkTimeoutMs?: number;
  /** 分段/下潜的内部中转点：目的地液体守卫只拦最终目的地，不拦中转点。 */
  allowLiquidWaypoint?: boolean;
}

export interface Navigator {
  /** 寻路是否可用（插件已装且 goto 存在）。 */
  readonly available: boolean;
  /**
   * 有界寻路：超时/取消都先停底层寻路再 reject。
   * 超时拒绝带 bounded-timeout 标记（isBoundedTimeout 可区分液体守卫等真实错误）；
   * 液体目标守卫在 goto 收口内强制生效。
   */
  goto(goal: unknown, context: ActionContext, opts: GotoOptions): Promise<void>;
  /** 停掉当前寻路（null 安全、幂等）。 */
  stop(): void;
  /**
   * 确保最大自由度 Movements 已装上（含 thinkTimeout、collectblock 同步）。幂等；
   * 注册表未就绪返回 false（不算失败），下次再试。
   */
  ensureMovements(): boolean;
}

const navigators = new WeakMap<object, Navigator>();

/**
 * 给真 bot 装收口：加载 pathfinder 插件 + 液体守卫，返回 Navigator。
 * wireBody 启动时调一次；之后所有代码经 navigatorFor 拿到同一实例。
 */
export function attachNavigator(bot: AnyBot, opts: { onGuard?: (note: GuardNote) => void } = {}): Navigator {
  const cached = navigators.get(bot);
  if (cached != null) return cached;
  bot.loadPlugin(pathfinderModule.pathfinder);
  const nav = createNavigator(bot, opts.onGuard);
  navigators.set(bot, nav);
  return nav;
}

/**
 * 取这个 bot 的 Navigator。测试假 bot 不走 wireBody：插件已挂在 bot.pathfinder 上，
 * 这里懒装收口（守卫补丁）。同一 bot 永远返回同一实例。
 */
export function navigatorFor(bot: AnyBot): Navigator {
  const cached = navigators.get(bot);
  if (cached != null) return cached;
  const nav = createNavigator(bot, undefined);
  navigators.set(bot, nav);
  return nav;
}

function createNavigator(bot: AnyBot, onGuard?: (note: GuardNote) => void): Navigator {
  installLiquidGuard(bot, onGuard);
  let movementsInstalled = false;

  const stop = (): void => {
    try {
      bot.pathfinder?.stop?.();
    } catch {
      // 停不下来也按已停处理，不卡调用方。
    }
  };

  return {
    get available(): boolean {
      const pathfinder = bot.pathfinder;
      return pathfinder != null && typeof pathfinder.goto === 'function';
    },
    async goto(goal, context, opts) {
      const pathfinder = bot.pathfinder;
      if (pathfinder == null || typeof pathfinder.goto !== 'function') {
        throw new Error('没有寻路：pathfinder 插件未装配');
      }
      // 深目标/复杂洞穴需要更大的 A* 搜索预算：这一次 goto 临时抬高，结束还原。
      let restoreThinkTimeout: (() => void) | null = null;
      if (opts.thinkTimeoutMs != null) {
        const previous = pathfinder.thinkTimeout;
        pathfinder.thinkTimeout = Math.max(Number(previous) || 0, opts.thinkTimeoutMs);
        restoreThinkTimeout = () => {
          pathfinder.thinkTimeout = previous;
        };
      }
      const timeoutText = opts.timeoutText ?? `寻路超时（${Math.round(opts.timeoutMs / 1000)} 秒）`;
      try {
        const callArgs: unknown[] = opts.allowLiquidWaypoint === true ? [goal, { allowLiquidWaypoint: true }] : [goal];
        await bounded(
          (pathfinder.goto as (...args: unknown[]) => Promise<void>)(...callArgs),
          context,
          stop,
          opts.timeoutMs,
          timeoutText,
        );
      } finally {
        restoreThinkTimeout?.();
      }
    },
    stop,
    ensureMovements(): boolean {
      if (movementsInstalled) return true;
      // 注册表都没有（假 bot / 插件未注入）就不算失败，等下次需要时再试。
      if (bot.registry == null) return false;
      try {
        const reach = buildMovements(bot);
        if (bot.pathfinder != null) {
          // A* 默认只思考 5 秒；长距离/复杂洞穴里会假性 NoPath。给核心工具足够预算。
          bot.pathfinder.thinkTimeout = Math.max(Number(bot.pathfinder.thinkTimeout) || 0, 20_000);
          bot.pathfinder.searchRadius = -1;
        }
        // collectblock 真跑任务时要用同一套 Movements，不能用它默认的。
        if (bot.collectBlock != null) bot.collectBlock.movements = reach;
        bot.pathfinder?.setMovements?.(reach);
        movementsInstalled = true;
        return true;
      } catch {
        return false;
      }
    },
  };
}

/**
 * 最大自由度的 pathfinder 配置。
 *
 * GoTo 是核心移动工具，必须能挖穿、垫柱、跳远、从竖井/地下出来；
 * 不再保留“赶路不许挖”的第二套配置——那正是地下 NoPath 的根因。
 * 自由度的硬边界是**不掉血**：下落最多 3 格（MC 从第 4 格才开始摔伤），
 * 并避开岩浆、火、仙人掌、甜浆果、岩浆块等伤害方块；不做无碰撞自由移动。
 */
function buildMovements(bot: AnyBot): AnyMovements {
  const reach = new pathfinderModule.Movements(bot);
  reach.canDig = true;
  reach.digCost = 1; // 挖也是合法路径，不再为省工具而绕死路
  reach.placeCost = 1;
  reach.allow1by1towers = true; // 出竖井/上地表
  reach.allowParkour = true;
  reach.allowSprinting = true;
  reach.allowFreeMotion = false; // 不穿墙；否则不是寻路
  reach.maxDropDown = 3; // 3 格落差不摔伤（第 4 格起才掉血）；掉血时 goTo 还有硬停
  // 生存契约：自动寻路不进水。代价调到极高，A* 只在别无选择时才考虑水域；
  // 同时禁止"从高处跳进水里当捷径"。
  reach.liquidCost = 1_000_000;
  reach.infiniteLiquidDropdownDistance = false;

  // 背包里常见的方块都允许当垫脚石，避免“有方块但 pathfinder 不知道”
  const scaffoldingNames = [
    'dirt',
    'cobblestone',
    'stone',
    'netherrack',
    'deepslate',
    'cobbled_deepslate',
    'andesite',
    'diorite',
    'granite',
    'tuff',
    'calcite',
    'basalt',
    'blackstone',
    'sand',
    'gravel',
    'oak_planks',
    'spruce_planks',
    'birch_planks',
    'jungle_planks',
    'acacia_planks',
    'dark_oak_planks',
    'mangrove_planks',
    'cherry_planks',
    'crimson_planks',
    'warped_planks',
    'snow_block',
    'clay',
    'mossy_cobblestone',
  ];
  for (const name of scaffoldingNames) {
    const item = bot.registry?.itemsByName?.[name];
    if (item?.id != null) reach.scafoldingBlocks.push(item.id);
  }

  // 有害方块统一从 hazards.ts 取；新增一类只改表，不再改这里。
  // 水/岩浆/火/岩浆块等都在表里；水走得进去就出不来，过河靠 placeCost 搭桥。
  for (const name of pathfinderAvoidNames()) {
    const block = bot.registry?.blocksByName?.[name];
    if (block?.id != null) reach.blocksToAvoid.add(block.id);
  }

  // 库的 `dontCreateFlow` 默认开，但只挡紧邻一格；再补一层"隔一格"的间接流动：
  // 水可以先流进旁边那格空气，再灌进刚挖开的洞（历史"斜着挖穿水层"就是这样）。
  // 库的 `dontCreateFlow` 只挡紧邻一格；共享液体判定负责更远的连通水流：
  // 水可以先流进旁边空气格、再灌进刚挖开的洞（历史“斜着挖穿水层”就是这样）。
  const baseSafeToBreak = reach.safeToBreak.bind(reach);
  reach.safeToBreak = (block: any): boolean => {
    if (!baseSafeToBreak(block)) return false;
    const position = block?.position;
    if (position == null) return true;
    return !blockOpensLiquidRisk(
      (x, y, z) => {
        try {
          return bot.blockAt(new Vec3(x, y, z), false);
        } catch {
          return null;
        }
      },
      position,
      { maxVisited: 256, maxUp: 12, maxHorizontal: 7 },
    );
  };
  return reach;
}

/** 从 pathfinder 的 goal 里取目标坐标；GoalFollow 从实体位置取。 */
function goalTarget(goal: unknown): { x: number; y: number | null; z: number } | null {
  if (goal == null || typeof goal !== 'object') return null;
  const raw = goal as {
    x?: unknown;
    y?: unknown;
    z?: unknown;
    entity?: { position?: { x?: unknown; y?: unknown; z?: unknown } };
  };
  const source = raw.entity?.position ?? raw;
  const x = Number(source.x);
  const z = Number(source.z);
  if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
  const y = Number.isFinite(Number(source.y)) ? Math.floor(Number(source.y)) : null;
  return { x: Math.floor(x), y, z: Math.floor(z) };
}

/**
 * 统一拦截：任何 `pathfinder.goto` 的**最终目的地**落在液体里就拒绝。
 *
 * 补丁式收口在 bot.pathfinder.goto 上：模型动作、反射、脚本、以及 collectblock
 * 这类库的隐藏调用全部经过这个补丁，一处收口全部生效——不主动进水域/岩浆。
 * 高液体代价只影响“路径成本”，管不到“目标点本身在水里”；这里补上。
 * 分段寻路/下潜的内部中转点显式带 allowLiquidWaypoint 放行：它们不是行动目的地，
 * 把人已经在液体里时的上岸路径卡死是错误判定。
 */
function installLiquidGuard(bot: AnyBot, onGuard?: (note: GuardNote) => void): void {
  const pathfinder = bot.pathfinder;
  if (pathfinder == null || typeof pathfinder.goto !== 'function') return;
  // 读不到方块（区块没加载、或 bot 没有 blockAt）当非液体不拦：守卫只拒绝
  // "确定的液体"，与 blockAt 返回 null 的"读不到就放行"是同一语义。
  const blockAt = (x: number, y: number, z: number): any => {
    try {
      return bot.blockAt(new Vec3(x, y, z), false);
    } catch {
      return null;
    }
  };
  const original = pathfinder.goto.bind(pathfinder);
  pathfinder.goto = async (...args: any[]): Promise<void> => {
    const options = args[1] as { allowLiquidWaypoint?: unknown } | undefined;
    const target = options?.allowLiquidWaypoint === true ? null : goalTarget(args[0]);
    if (target != null) {
      const feet = Math.floor(Number(bot.entity?.position?.y ?? target.y ?? 0));
      const ys = target.y == null ? [feet, feet + 1] : [target.y, target.y + 1];
      for (const y of ys) {
        const block = blockAt(target.x, y, target.z);
        if (isLiquidBlock(block)) {
          onGuard?.({
            guard: 'goto-liquid',
            detail: `寻路目标 (${target.x}, ${y}, ${target.z}) 是液体，不主动进水/岩浆`,
          });
          throw new Error(`拒绝寻路：目标 (${target.x}, ${y}, ${target.z}) 是液体，不主动进水/岩浆`);
        }
      }
    }
    return original(...args);
  };
}
