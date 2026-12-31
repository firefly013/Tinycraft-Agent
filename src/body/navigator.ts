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
 *   - Movements 配置归 ensureMovements()（含 thinkTimeout、collectblock 同步与
 *     full/hunt 两种模式），其他代码只调它确认装好；构造/安装失败会把 Navigator
 *     置为不可用（available=false、goto 明确拒绝、planHuntPath 返回 noPath），
 *     绝不退回 pathfinder 默认自由度配置（会乱挖乱放）；
 *   - 狩猎路线预检走 planHuntPath()：用 hunt 配置从 getPathFromTo 生成器跨片只读搜索，
 *     不经过会写库内部 astarContext 的 getPathTo，不移动。每片（pathfinder 的 tickTimeout）
 *     之后让出事件循环，直到 pathfinder 按既有 thinkTimeout/status 给出 success/noPath/timeout；
 *     partial 只是分片前缀，不当作路线结论。结果按（机器人方块位置，目标方块位置）缓存并
 *     复用进行中的搜索；缓存命中前实时复核路径节点/目标方块快照，并随方块更新/chunk 事件、
 *     目标与机器人位置、扫描同步的生命周期失效回收；调用取消（含片间取消检查）、起点位置
 *     不可读或搜索生成器异常都按 cancelled 作废收口，不等待不确定结果、不冒充真实不可达、
 *     不缓存中止/失败结果。
 *
 * CJS 互操作：mineflayer-pathfinder 是 module.exports，命名 import 在 Node ESM
 * 下运行时不可靠，统一走 createRequire——只做这一次。
 */
import { createRequire } from 'node:module';
import { bounded, withAbort, type ActionContext, type GuardNote } from '../shared/body.ts';
import { finitePosition, num } from '../shared/live_state.ts';
import { isLiquidBlock, pathfinderAvoidNames } from './hazards.ts';
import { blockOpensLiquidRisk } from './liquid_risk.ts';
import { HUNT_MELEE_RANGE, type HuntPathNode, type HuntPathResult } from './hunt.ts';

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
  /** 可选业务超时（毫秒）；省略时不设业务超时，只由 context.signal 取消与底层寻路失败/不可达结束。 */
  timeoutMs?: number;
  /** 超时回执文案；缺省"寻路超时（N 秒）"（仅设置 timeoutMs 时使用）。 */
  timeoutText?: string;
  /** 这次寻路期间把 thinkTimeout 临时抬到该值（毫秒）（深目标/复杂洞穴），结束还原。 */
  thinkTimeoutMs?: number;
  /** 分段/下潜的内部中转点：目的地液体守卫只拦最终目的地，不拦中转点。 */
  allowLiquidWaypoint?: boolean;
}

/** 寻路配置模式：full 最大自由度，hunt 狩猎受限（不挖、不垫、不放）。 */
export type MovementMode = 'full' | 'hunt';

export interface Navigator {
  /** 寻路是否可用（插件已装且 goto 存在）。 */
  readonly available: boolean;
  /**
   * 寻路：省略 timeoutMs 时不设业务超时（只由 context.signal 取消与底层结果结束）；
   * 设置 timeoutMs 时超时/取消都先停底层寻路再 reject，超时拒绝带 bounded-timeout 标记
   * （isBoundedTimeout 可区分液体守卫等真实错误）。
   * 液体目标守卫在 goto 收口内强制生效。
   */
  goto(goal: unknown, context: ActionContext, opts: GotoOptions): Promise<void>;
  /** 停掉当前寻路（null 安全、幂等）。 */
  stop(): void;
  /**
   * 确保当前模式的 Movements 已装上（含 thinkTimeout、collectblock 同步）。
   * 传入 mode 时切换到该配置；省略时沿用当前模式（初始 full）。幂等；
   * 注册表未就绪返回 false（不算失败），下次再试。
   */
  ensureMovements(mode?: MovementMode): boolean;
  /** 当前生效的寻路配置模式。 */
  movementMode(): MovementMode;
  /**
   * 用 hunt 配置异步预检到目标的路线：跨片推进 getPathFromTo 生成器，片间让出事件循环，
   * 直到 pathfinder 按既有预算返回最终状态（partial 前缀不算路线）。只读搜索，不写
   * pathfinder 续算上下文，不移动也不改已安装配置；按（机器人方块位置，目标方块位置）
   * 缓存并复用进行中搜索，命中前复核路径节点与目标方块快照（世界事件/方块变化会失效重算）；
   * signal 中止、isCancelled 片间返回 true、世界版本/位置作废时以 cancelled 收口
   * （不代表目标不可达）且不缓存中止结果。
   */
  planHuntPath(
    target: { x: number; y: number; z: number },
    signal?: AbortSignal,
    isCancelled?: () => boolean,
  ): Promise<HuntPathResult>;
  /**
   * 按当前仍活跃的目标位置同步路线缓存：离开的条目按目标生命周期回收，进行中搜索取消
   * 且不写缓存；不设固定条数上限。
   */
  pruneHuntPaths(activeTargets: readonly { x: number; y: number; z: number }[]): void;
}

interface WorldBlockProbe {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly block: string;
}

interface HuntPathCacheEntry {
  readonly result: HuntPathResult;
  readonly targetKey: string;
  readonly probes: readonly WorldBlockProbe[];
}

interface HuntPlanWaiter {
  readonly isCancelled?: () => boolean;
  readonly resolve: (result: HuntPathResult) => void;
  readonly detach: () => void;
  done: boolean;
}

interface InflightHuntPlan {
  readonly key: string;
  readonly targetKey: string;
  readonly startedBotKey: string;
  readonly startedRevision: number;
  readonly target: { x: number; y: number; z: number };
  readonly controller: AbortController;
  readonly waiters: Set<HuntPlanWaiter>;
  settled: boolean;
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

/** 注册表是否具备构造 Movements 的完整数据（未就绪不算失败，等下次再试）。 */
function movementsRegistryReady(registry: AnyBot): boolean {
  return (
    registry != null &&
    typeof registry === 'object' &&
    Array.isArray(registry.blocksArray) &&
    registry.blocksByStateId != null &&
    registry.blocksByName != null &&
    registry.itemsByName != null
  );
}

function createNavigator(bot: AnyBot, onGuard?: (note: GuardNote) => void): Navigator {
  installLiquidGuard(bot, onGuard);
  let movementsInstalled = false;
  let currentMode: MovementMode = 'full';
  /** 非 null = ensureMovements 失败过：粘滞不可用，防止退回 pathfinder 默认配置。 */
  let failure: string | null = null;
  const movementsByMode = new Map<MovementMode, AnyMovements>();
  /** 预检结果缓存：键 = 机器人方块位置 | 目标方块位置；随位置/目标/世界变化失效回收。 */
  const huntPathCache = new Map<string, HuntPathCacheEntry>();
  const huntPathInflight = new Map<string, InflightHuntPlan>();
  let huntCacheBotKey: string | null = null;
  /** 方块版本：方块更新/chunk 变化事件递增；缓存条目与进行中搜索据此失效。 */
  let worldRevision = 0;
  let huntCacheRevision = 0;
  if (typeof bot.on === 'function') {
    const bumpWorldRevision = (): void => {
      worldRevision += 1;
    };
    bot.on('blockUpdate', bumpWorldRevision);
    bot.on('chunkColumnLoad', bumpWorldRevision);
    bot.on('chunkColumnUnload', bumpWorldRevision);
  }

  const stop = (): void => {
    try {
      bot.pathfinder?.stop?.();
    } catch {
      // 停不下来也按已停处理，不卡调用方。
    }
  };

  const movementsFor = (mode: MovementMode): AnyMovements | null => {
    const cached = movementsByMode.get(mode);
    if (cached != null) return cached;
    if (bot.registry == null) return null;
    const built = buildMovements(bot, mode);
    movementsByMode.set(mode, built);
    return built;
  };

  return {
    get available(): boolean {
      if (failure != null) return false;
      const pathfinder = bot.pathfinder;
      return pathfinder != null && typeof pathfinder.goto === 'function';
    },
    async goto(goal, context, opts) {
      if (failure != null) throw new Error(`寻路不可用：${failure}`);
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
      try {
        const callArgs: unknown[] = opts.allowLiquidWaypoint === true ? [goal, { allowLiquidWaypoint: true }] : [goal];
        const work = (pathfinder.goto as (...args: unknown[]) => Promise<void>)(...callArgs);
        if (opts.timeoutMs != null) {
          const timeoutText = opts.timeoutText ?? `寻路超时（${Math.round(opts.timeoutMs / 1000)} 秒）`;
          await bounded(work, context, stop, opts.timeoutMs, timeoutText);
        } else {
          await withAbort(work, context.signal, stop);
        }
      } finally {
        restoreThinkTimeout?.();
      }
    },
    stop,
    ensureMovements(mode?: MovementMode): boolean {
      if (failure != null) return false;
      const target = mode ?? currentMode;
      if (movementsInstalled && currentMode === target) return true;
      // 注册表尚未就绪（假 bot / 插件未注入）不算失败，等下次需要时再试。
      if (!movementsRegistryReady(bot.registry)) return false;
      try {
        const reach = movementsFor(target);
        if (reach == null) return false;
        if (bot.pathfinder != null) {
          if (typeof bot.pathfinder.setMovements !== 'function') {
            throw new Error('pathfinder 缺少 setMovements，无法安装 Movements');
          }
          // A* 默认只思考 5 秒；长距离/复杂洞穴里会假性 NoPath。给核心工具足够预算。
          bot.pathfinder.thinkTimeout = Math.max(Number(bot.pathfinder.thinkTimeout) || 0, 20_000);
          bot.pathfinder.searchRadius = -1;
          bot.pathfinder.setMovements(reach);
        }
        // collectblock 真跑任务时要用同一套 Movements，不能用它默认的。
        if (bot.collectBlock != null) bot.collectBlock.movements = reach;
        movementsInstalled = true;
        currentMode = target;
        return true;
      } catch (error: unknown) {
        // fail-closed：构造或安装失败后进入不可用状态，不继续用默认自由度配置。
        failure = `Movements 初始化失败${error instanceof Error && error.message !== '' ? `：${error.message}` : ''}`;
        movementsInstalled = false;
        for (const plan of [...huntPathInflight.values()]) cancelHuntPlan(plan, noHuntPath());
        huntPathCache.clear();
        stop();
        return false;
      }
    },
    movementMode(): MovementMode {
      return currentMode;
    },
    planHuntPath(
      target: { x: number; y: number; z: number },
      signal?: AbortSignal,
      isCancelled?: () => boolean,
    ): Promise<HuntPathResult> {
      if (signal?.aborted === true || isCancelledNow(isCancelled)) return Promise.resolve(cancelledHuntPath());
      if (failure != null) return Promise.resolve(noHuntPath());
      const pathfinder = bot.pathfinder;
      if (pathfinder == null || typeof pathfinder.getPathFromTo !== 'function') return Promise.resolve(noHuntPath());
      const rawStartPos = bot.entity?.position;
      // 保留真实 Vec3 对象传给 pathfinder（它调用 startPos.floored()）；
      // 自身坐标读不到不是“目标不可达”：按预检作废（cancelled）收口且不缓存。
      if (rawStartPos == null || finitePosition(rawStartPos) == null) return Promise.resolve(cancelledHuntPath());
      const startPos = rawStartPos;
      let huntMovements: AnyMovements | null;
      try {
        huntMovements = movementsFor('hunt');
      } catch {
        // 构造 hunt 配置失败：预检 fail-closed，不能拿宽松配置放行。
        return Promise.resolve(noHuntPath());
      }
      if (huntMovements == null) return Promise.resolve(noHuntPath());

      const botKey = blockPositionKey(startPos);
      const targetKey = blockPositionKey(target);
      const key = `${botKey}|${targetKey}`;
      if (huntCacheBotKey !== botKey) {
        huntCacheBotKey = botKey;
        huntPathCache.clear();
        for (const plan of [...huntPathInflight.values()]) {
          if (plan.startedBotKey !== botKey) cancelHuntPlan(plan);
        }
      }
      if (huntCacheRevision !== worldRevision) {
        huntCacheRevision = worldRevision;
        huntPathCache.clear();
        for (const plan of [...huntPathInflight.values()]) {
          if (plan.startedRevision !== worldRevision) cancelHuntPlan(plan);
        }
      }
      const cached = huntPathCache.get(key);
      if (cached != null) {
        if (huntWorldMatches(bot, cached.probes)) return Promise.resolve(cached.result);
        huntPathCache.delete(key);
      }

      let plan = huntPathInflight.get(key);
      if (plan == null) {
        plan = startHuntPlan(key, botKey, targetKey, target, pathfinder, huntMovements, startPos);
      }
      return waitForHuntPlan(plan, signal, isCancelled);
    },
    pruneHuntPaths(activeTargets: readonly { x: number; y: number; z: number }[]): void {
      const activeKeys = new Set(activeTargets.map(blockPositionKey));
      for (const [key, entry] of [...huntPathCache]) {
        if (!activeKeys.has(entry.targetKey)) huntPathCache.delete(key);
      }
      for (const plan of [...huntPathInflight.values()]) {
        if (!activeKeys.has(plan.targetKey)) cancelHuntPlan(plan);
      }
    },
  };

  function cancelHuntPlan(plan: InflightHuntPlan, result: HuntPathResult = cancelledHuntPath()): void {
    if (plan.settled) return;
    plan.settled = true;
    if (huntPathInflight.get(plan.key) === plan) huntPathInflight.delete(plan.key);
    plan.controller.abort();
    for (const waiter of [...plan.waiters]) settleHuntWaiter(plan, waiter, result);
  }

  function settleHuntWaiter(plan: InflightHuntPlan, waiter: HuntPlanWaiter, result: HuntPathResult): void {
    if (waiter.done) return;
    waiter.done = true;
    waiter.detach();
    plan.waiters.delete(waiter);
    waiter.resolve(result);
    if (plan.waiters.size === 0 && !plan.settled) cancelHuntPlan(plan);
  }

  function cancelRequestedHuntWaiters(plan: InflightHuntPlan): boolean {
    for (const waiter of [...plan.waiters]) {
      if (isCancelledNow(waiter.isCancelled)) settleHuntWaiter(plan, waiter, cancelledHuntPath());
    }
    return plan.controller.signal.aborted;
  }

  function waitForHuntPlan(
    plan: InflightHuntPlan,
    signal: AbortSignal | undefined,
    isCancelled: (() => boolean) | undefined,
  ): Promise<HuntPathResult> {
    if (signal?.aborted === true || isCancelledNow(isCancelled)) return Promise.resolve(cancelledHuntPath());
    if (plan.settled || plan.controller.signal.aborted) return Promise.resolve(cancelledHuntPath());
    return new Promise<HuntPathResult>((resolve) => {
      const onAbort = (): void => {
        settleHuntWaiter(plan, waiter, cancelledHuntPath());
      };
      const detach = (): void => {
        signal?.removeEventListener('abort', onAbort);
      };
      const waiter: HuntPlanWaiter = { isCancelled, resolve, detach, done: false };
      plan.waiters.add(waiter);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  function startHuntPlan(
    key: string,
    botKey: string,
    targetKey: string,
    target: { x: number; y: number; z: number },
    pathfinder: AnyBot,
    huntMovements: AnyMovements,
    startPos: any,
  ): InflightHuntPlan {
    const controller = new AbortController();
    const goal = new goals.GoalNear(target.x, target.y, target.z, HUNT_MELEE_RANGE);
    const plan: InflightHuntPlan = {
      key,
      targetKey,
      startedBotKey: botKey,
      startedRevision: worldRevision,
      target: { x: target.x, y: target.y, z: target.z },
      controller,
      waiters: new Set(),
      settled: false,
    };
    huntPathInflight.set(key, plan);
    void finishHuntPlan(plan, pathfinder, huntMovements, startPos, goal);
    return plan;
  }

  async function finishHuntPlan(
    plan: InflightHuntPlan,
    pathfinder: AnyBot,
    huntMovements: AnyMovements,
    startPos: any,
    goal: unknown,
  ): Promise<void> {
    try {
      const outcome = await computeHuntPath(pathfinder, huntMovements, startPos, goal, plan.controller.signal, () =>
        cancelRequestedHuntWaiters(plan),
      );
      if (plan.settled) return;
      if (outcome.aborted) {
        cancelHuntPlan(plan);
        return;
      }
      const currentPos = bot.entity?.position;
      const sameBotPos = currentPos != null && blockPositionKey(currentPos) === plan.startedBotKey;
      if (worldRevision !== plan.startedRevision || !sameBotPos) {
        cancelHuntPlan(plan);
        return;
      }
      const probes = snapshotHuntWorld(bot, outcome.result, plan.target);
      huntPathCache.set(plan.key, {
        result: outcome.result,
        targetKey: plan.targetKey,
        probes,
      });
      plan.settled = true;
      if (huntPathInflight.get(plan.key) === plan) huntPathInflight.delete(plan.key);
      for (const waiter of [...plan.waiters]) settleHuntWaiter(plan, waiter, outcome.result);
    } catch {
      // 预检内部异常同搜索失败：按作废（cancelled）收口且不写入缓存，不冒充真实不可达。
      cancelHuntPlan(plan);
    }
  }
}

interface HuntPathOutcome {
  readonly result: HuntPathResult;
  readonly aborted: boolean;
}

function noHuntPath(): HuntPathResult {
  return { status: 'noPath', path: [] };
}

function cancelledHuntPath(): HuntPathResult {
  return { status: 'cancelled', path: [] };
}

function blockPositionKey(position: { x: number; y: number; z: number }): string {
  return `${Math.floor(position.x)},${Math.floor(position.y)},${Math.floor(position.z)}`;
}

/** 片间取消判据：判据自身异常时无法确认调用方仍需结果，按已取消收口（不缓存）。 */
function isCancelledNow(isCancelled?: () => boolean): boolean {
  if (isCancelled == null) return false;
  try {
    return isCancelled() === true;
  } catch {
    // 显式 fail-closed：取消检查失败时宁可取消这次预检，也不缓存可能过期或无人需要的结果。
    return true;
  }
}

/** 方块快照签名：名字 + 状态 id + 属性，任何变化都会让命中的路线缓存失效重算。 */
function blockSignature(block: unknown): string {
  if (block == null) return '?unreadable';
  if (typeof block === 'string') return `name:${block}`;
  if (typeof block !== 'object') return '?unreadable';
  const value = block as {
    name?: unknown;
    stateId?: unknown;
    properties?: unknown;
    getProperties?: () => unknown;
  };
  const name = typeof value.name === 'string' && value.name !== '' ? value.name : '?unreadable';
  let properties = '';
  try {
    if (typeof value.getProperties === 'function') {
      const raw = value.getProperties();
      if (raw != null) properties = JSON.stringify(raw) ?? '';
    } else if (value.properties != null) {
      properties = JSON.stringify(value.properties) ?? '';
    }
  } catch {
    // 属性读不到也留下可比较的不可读签名，不猜成空气或默认状态。
    properties = '!unreadable';
  }
  const state = typeof value.stateId === 'number' && Number.isFinite(value.stateId) ? `@${value.stateId}` : '';
  return `${name}${state}|${properties}`;
}

function probeBlockAt(bot: AnyBot, x: number, y: number, z: number): string {
  try {
    if (typeof bot.blockAt !== 'function') return '?unreadable';
    return blockSignature(bot.blockAt(new Vec3(x, y, z), false));
  } catch {
    // 方块读不到按不可读签名记录，不猜空气。
    return '?unreadable';
  }
}

/** 缓存路线依赖的方块快照：路径每格脚/头格，加目标脚/头格。 */
function snapshotHuntWorld(
  bot: AnyBot,
  result: HuntPathResult,
  target: { x: number; y: number; z: number },
): WorldBlockProbe[] {
  const seen = new Set<string>();
  const probes: WorldBlockProbe[] = [];
  const add = (x: number, y: number, z: number): void => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    const fx = Math.floor(x);
    const fy = Math.floor(y);
    const fz = Math.floor(z);
    const key = `${fx},${fy},${fz}`;
    if (seen.has(key)) return;
    seen.add(key);
    probes.push({ x: fx, y: fy, z: fz, block: probeBlockAt(bot, fx, fy, fz) });
  };
  for (const node of result.path) {
    if (node == null || typeof node !== 'object') continue;
    add(node.x, node.y, node.z);
    add(node.x, node.y + 1, node.z);
  }
  add(target.x, target.y, target.z);
  add(target.x, target.y + 1, target.z);
  return probes;
}

function huntWorldMatches(bot: AnyBot, probes: readonly WorldBlockProbe[]): boolean {
  for (const probe of probes) {
    if (probeBlockAt(bot, probe.x, probe.y, probe.z) !== probe.block) return false;
  }
  return true;
}

/** 片间让出事件循环（不是超时）：给定时器、I/O 与 aborts 一个运行回合。 */
function yieldToEventLoop(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let immediate: ReturnType<typeof setImmediate> | null = null;
    const onAbort = (): void => {
      if (immediate != null) clearImmediate(immediate);
      immediate = null;
      resolve();
    };
    immediate = setImmediate(() => {
      immediate = null;
      signal.removeEventListener('abort', onAbort);
      resolve();
    });
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * 跨片推进 getPathFromTo 生成器：partial 只是 pathfinder 的 tickTimeout 分片，
 * 既不返回前缀也不视为路线结论；持续到 pathfinder 自己的 timeout/noPath/success 状态。
 * 片间用 setImmediate 让出事件循环，因此长路线/不可达目标不会同步卡住调用方。
 */
async function computeHuntPath(
  pathfinder: AnyBot,
  huntMovements: AnyMovements,
  startPos: any,
  goal: unknown,
  signal: AbortSignal,
  beforeSlice?: () => boolean,
): Promise<HuntPathOutcome> {
  try {
    // 不经过 bot.pathfinder.getPathTo：那会把结果写进库内部闭包的 astarContext，
    // 覆盖正在由 setGoal 驱动的部分路径续算上下文。options 留空沿用 pathfinder
    // 现有 thinkTimeout/tickTimeout 预算，不新增超时/上限。
    const generator = pathfinder.getPathFromTo(huntMovements, startPos, goal, {}) as Iterator<unknown>;
    for (;;) {
      if (signal.aborted || beforeSlice?.() === true) return { result: noHuntPath(), aborted: true };
      const slice = generator.next();
      if (slice.done === true || slice.value == null) {
        return { result: noHuntPath(), aborted: signal.aborted };
      }
      const value = slice.value as { result?: unknown };
      const raw = value != null && typeof value === 'object' && 'result' in value ? value.result : slice.value;
      const result = normalizeHuntPathResult(raw);
      if (signal.aborted) return { result: noHuntPath(), aborted: true };
      if (result.status !== 'partial') return { result, aborted: false };
      await yieldToEventLoop(signal);
    }
  } catch {
    // 生成器抛出异常是搜索失败/未知（不是真实 noPath）：按作废收口且不写缓存，下次可重试。
    return { result: noHuntPath(), aborted: true };
  }
}

/** 把 pathfinder 的搜索结果收敛成 HuntPathResult；形状不完整按 noPath 处理。 */
function normalizeHuntPathResult(raw: unknown): HuntPathResult {
  const result = raw as { status?: unknown; path?: unknown } | null | undefined;
  const status = result?.status;
  if (status !== 'success' && status !== 'noPath' && status !== 'timeout' && status !== 'partial') {
    return { status: 'noPath', path: [] };
  }
  if (!Array.isArray(result?.path)) {
    return status === 'success' ? { status: 'noPath', path: [] } : { status, path: [] };
  }
  const path: HuntPathNode[] = [];
  for (const entry of result.path) {
    if (entry == null || typeof entry !== 'object') return { status: 'noPath', path: [] };
    const node = entry as { x?: unknown; y?: unknown; z?: unknown; toBreak?: unknown; toPlace?: unknown };
    if (
      typeof node.x !== 'number' ||
      !Number.isFinite(node.x) ||
      typeof node.y !== 'number' ||
      !Number.isFinite(node.y) ||
      typeof node.z !== 'number' ||
      !Number.isFinite(node.z)
    ) {
      return { status: 'noPath', path: [] };
    }
    const huntNode: HuntPathNode = { x: node.x, y: node.y, z: node.z };
    for (const key of ['toBreak', 'toPlace'] as const) {
      const value = node[key];
      if (value == null) continue;
      if (!Array.isArray(value)) return { status: 'noPath', path: [] };
      huntNode[key] = [...value];
    }
    path.push(huntNode);
  }
  return { status, path };
}

/**
 * 两种 pathfinder 配置的共享构造。
 *
 * full：最大自由度。GoTo 是核心移动工具，必须能挖穿、垫柱、跳远、从竖井/地下出来。
 * hunt：狩猎专用受限配置。不挖方块、不垫脚上柱、没有垫脚方块（不放置），
 *       路线只走现成的干燥陆地；仍沿用同一套伤害/液体规避。
 * 两者的硬边界都是**不掉血**：下落最多 3 格（MC 从第 4 格才开始摔伤），
 * 并避开岩浆、火、仙人掌、甜浆果、岩浆块等伤害方块；不做无碰撞自由移动。
 */
function buildMovements(bot: AnyBot, mode: MovementMode): AnyMovements {
  const reach = new pathfinderModule.Movements(bot);
  const hunt = mode === 'hunt';
  reach.canDig = !hunt;
  reach.digCost = 1; // 挖也是合法路径，不再为省工具而绕死路
  reach.placeCost = 1;
  reach.allow1by1towers = !hunt; // 出竖井/上地表；狩猎不垫脚
  reach.allowParkour = true;
  reach.allowSprinting = true;
  reach.allowFreeMotion = false; // 不穿墙；否则不是寻路
  reach.maxDropDown = 3; // 3 格落差不摔伤（第 4 格起才掉血）；掉血时 goTo 还有硬停
  // 生存契约：自动寻路不进水。代价调到极高，A* 只在别无选择时才考虑水域；
  // 同时禁止"从高处跳进水里当捷径"。
  reach.liquidCost = 1_000_000;
  reach.infiniteLiquidDropdownDistance = false;

  if (hunt) {
    reach.scafoldingBlocks = [];
  } else {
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
      const selfY = num(bot.entity?.position?.y);
      const fallback = target.y ?? (selfY == null ? null : Math.floor(selfY));
      const ys = fallback == null ? [] : [fallback, fallback + 1];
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
