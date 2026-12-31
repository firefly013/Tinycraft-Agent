/**
 * 寻路收口：vendored baritone-mf 的唯一适配层。
 *
 * 为什么有这个模块：移动与寻路执行曾经散在多个调用方里，超时/取消/停止/目标语义
 * 各写一份，配置与液体守卫各管一段。现在所有移动只经过这一层：
 *   - Navigator 读取 wireBody 加载的 bot.baritone（插件生命周期归 wireBody），
 *     只有 baritone 已注入、世界/pathWorker 就绪且无致命错误时 available 才为 true；
 *     未就绪/致命错误明确拒绝（fail-closed），绝不退回宽松默认配置。粘滞失败原因由
 *     failureReason() 提供，并通过 attachNavigator 的 onUnavailable 回调只通知一次。
 *   - full/hunt 两套配置档由设置表统一应用（§8）：full 可挖可垫可搭桥、水域按
 *     极高代价回避（无干路仍可过河）；hunt 不挖不放不经过水。
 *   - 目标守卫：goto 入口先校验目标/超时参数，再按最终目的地 feet/head 液体判定拒绝
 *     （place 目标与方法可取代液体、allowLiquidWaypoint 放行；读不到不拦），且该安全
 *     拒绝先于引擎就绪检查；到达/成功收口前按实时世界复核目标两格，此时可读且为液体
 *     按 goto-liquid 拒绝并停手，有 blockAt 但两格都完全读不到则按确认失败拒绝（无 blockAt 的
 *     测试假 bot 保留放行）。超时参数只接受正有限数或 Infinity（NaN/<=0/非数字显式
 *     RangeError），大值由 scheduleTimeout 分段计时。
 *   - goto() 把结构化目标映射成 baritone Goal，通过 CustomGoalProcess.setGoalAndPath
 *     发起寻路；每个 bot 只为 PathEvent 注册一次监听并按当前在飞 goto 分发，同时用固定
 *     节拍轮询状态补充到达/失败判断。只接受当前会话 epoch 的失败与超时：陈旧
 *     CALC_FAILED/残留 failure 不误判新 goto。结果分类明确：到达 / 证明无路（exhausted
 *     → NoPath） / 搜索异常（exception → NavigationError 带 getLastCalcError 文本） /
 *     搜索超时（非终态：按次翻倍搜索预算并重发同一目标，不设隐藏总时长/次数上限，只受
 *     调用方 timeoutMs、exhausted、取消/健康中止约束） / 调用方超时（带 bounded-timeout
 *     标记） / 取消（'aborted'） / 掉血中止（HealthDrop，基线起累计 ≥3 点） / 引擎/致命
 *     错误（NavigationUnavailable 粘滞）。真实 vendor 的 timeout 不派发 CALC_FAILED 且
 *     下一 tick 自动重试会清掉短暂状态，适配层同时用连续 CALC_STARTED 识别这种超时重试。
 *     任何非正常返回前都 forceCancel() 并清输入，保证返回后身体不再移动。
 *   - 掉血监测沿用旧契约：100ms 轮询；起始血量读不到时等第一次读数作基线，不按
 *     满血 20 猜；相对基线累计掉 ≥3 点立即停手。
 *   - stop() 立即 forceCancel + 清输入，同步、幂等、null 安全；haltBaritone 无论
 *     baritone 是否存在都清引擎无关控制状态与停挖。settle(timeoutMs) 在调用方显式
 *     timeoutMs（正有限或 Infinity，大值分段）内等待确实停稳（无路径/目标/进程且输入
 *     已清；不额外要求落地/速度）。本模块不藏任何业务超时/限额：goto 的业务超时只
 *     来自调用方 timeoutMs。
 *   - 狩猎路线预检走 baritone 只读 preflightPath API（用独立的 hunt 设置快照，
 *     不改 live settings/goal/input，不移动）；非法目标/未就绪/无预检能力/配置构造失败
 *     按 cancelled 作废（不冒充不可达）；结果按（机器人方块位置，目标方块位置）缓存
 *     并复用进行中搜索，命中前实时复核路径节点/目标方块快照，随方块更新/chunk 事件、
 *     目标与机器人位置变化失效回收；success/noPath 缓存，timeout 不缓存（下次重新预检），
 *     取消/异常按 cancelled 收口且不缓存；pruneHuntPaths 按活跃目标回收且不设条数上限。
 *     preflight 返回未 reachedGoal 的分段成功时继续从段终点推进，半截路线不能当 success 缓存。
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  GoalBlock,
  GoalNear,
  GoalPlaceBlock,
  PathEvent,
  Settings,
  goalIsInGoal,
  preflightPath,
  withGoalSettings,
} from 'baritone-mf';
import type { Goal, PreflightPathOptions, PathPreflightOutcome } from 'baritone-mf';
import { Vec3 } from 'vec3';
import { bounded, scheduleTimeout, withAbort, type ActionContext, type GuardNote } from '../shared/body.ts';
import { finitePosition, num, readHealth } from '../shared/live_state.ts';
import { HAZARDS, isLiquidBlock } from './hazards.ts';
import { HUNT_MELEE_RANGE, type HuntPathNode, type HuntPathResult } from './hunt.ts';

type AnyBot = any;

/** 寻路配置模式：full 最大自由度，hunt 狩猎受限（不挖、不垫、不放、不经过水）。 */
export type MovementMode = 'full' | 'hunt';

/** 结构化寻路目标（调用方不接触 baritone Goal 类）。 */
export type NavTarget =
  | { readonly kind: 'near'; readonly x: number; readonly y: number; readonly z: number; readonly range: number }
  | { readonly kind: 'block'; readonly x: number; readonly y: number; readonly z: number }
  | { readonly kind: 'place'; readonly x: number; readonly y: number; readonly z: number; readonly range: number };

export const navTargets: {
  near(x: number, y: number, z: number, range?: number): NavTarget;
  block(x: number, y: number, z: number): NavTarget;
  place(x: number, y: number, z: number, range?: number): NavTarget;
} = {
  near(x, y, z, range = 0) {
    return { kind: 'near', x, y, z, range };
  },
  block(x, y, z) {
    return { kind: 'block', x, y, z };
  },
  place(x, y, z, range = 3) {
    return { kind: 'place', x, y, z, range };
  },
};

export interface GotoOptions {
  /**
   * 调用方显式业务超时（毫秒）：必须是正有限数或 Infinity（Infinity 视为不设业务超时）；
   * 省略 = 不设业务超时，只靠 context.signal / 引擎终止/健康中止。
   */
  timeoutMs?: number;
  /** 超时文案；缺省 `寻路超时（N 秒）`（有 timeoutMs 时）。 */
  timeoutText?: string;
  /** 仅对“目标在液体也要放行”的兼容场景（旧中转点）：新设计最终目的地仍默认拒绝液体；保留该开关语义。 */
  allowLiquidWaypoint?: boolean;
}

export interface Navigator {
  readonly available: boolean;
  /**
   * 同步确认 baritone 就绪并应用/切换 full|hunt 配置档；省略沿用当前模式。
   * 未就绪返回 false（不算失败，下次再试）；配置应用失败进入粘滞不可用（fail-closed）。
   */
  ensureReady(mode?: MovementMode): boolean;
  /** 当前生效的寻路配置模式。 */
  movementMode(): MovementMode;
  /**
   * 寻路：到达时 resolve；证明无路 reject NoPath；搜索超时非终态继续等；调用方
   * timeoutMs 到点 reject 带 bounded-timeout 标记；context.signal abort / stop() reject
   * 'aborted'；掉血超阈值 reject HealthDrop；引擎异常明确 reject。
   */
  goto(target: NavTarget, context: ActionContext, opts?: GotoOptions): Promise<void>;
  /** 立即停掉寻路与输入（forceCancel + 清输入），幂等、null 安全；会取消在飞 goto。 */
  stop(): void;
  /**
   * 等确实停稳（无路径/目标/进程且输入已清；不额外要求落地/速度）；在调用方显式 timeoutMs
   * （正有限数或 Infinity）内满足返回 true，否则 false。参数非法按拒绝的 RangeError 收口。
   */
  settle(timeoutMs: number): Promise<boolean>;
  /** 粘滞不可用原因（供寻路不可用回执读取）；正常可用时为 null。 */
  failureReason(): string | null;
  /**
   * 用只读预检 API 异步预检到目标的狩猎路线（hunt 设置快照，不改 live settings/goal/input，
   * 不移动）：结果按（机器人方块位置，目标方块位置）缓存并复用进行中搜索，命中前实时
   * 复核路径节点/目标方块快照；取消/位置不可读/引擎异常按 cancelled 作废收口且不缓存。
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
  pollTimer: NodeJS.Timeout | null;
  settled: boolean;
}

interface HuntComputedOutcome {
  readonly status: 'success' | 'noPath' | 'timeout' | 'cancelled';
  readonly positions: readonly [number, number, number][];
}

/** 观察节拍（不是业务上限/超时）：轮询只用来尽快响应状态变化；真正的结论来自引擎状态与调用方参数。 */
const GOTO_STATUS_POLL_MS = 50;
const GOTO_HEALTH_POLL_MS = 100;
const HUNT_PLAN_POLL_MS = 20;
const SETTLE_POLL_MS = 10;
/** 掉血停止阈值：基线起累计掉 ≥3 点（沿用旧 goTo 契约，显式批准的安全规则）。 */
const GOTO_HEALTH_DROP_THRESHOLD = 3;

/** 与旧 scaffoldingNames 对齐的 28 种常见垫脚/搭桥方块（full 从背包自动取用）。 */
const SCAFFOLDING_ITEMS: readonly string[] = Object.freeze([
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
]);

const navigators = new WeakMap<object, Navigator>();

/**
 * 给真 bot 装配收口：记录（或返回）该 bot 唯一的 Navigator。
 * baritone 插件由 wireBody 负责 loadPlugin；这里不加载插件。
 */
export function attachNavigator(
  bot: AnyBot,
  opts: {
    onGuard?: (note: GuardNote) => void;
    mode?: MovementMode;
    /** 进入粘滞不可用（worker 致命错误/配置应用失败等）时通知一次；通知钩子自身异常不影响导航状态。 */
    onUnavailable?: (reason: string) => void;
  } = {},
): Navigator {
  const cached = navigators.get(bot);
  if (cached != null) return cached;
  const nav = createNavigator(bot, opts.onGuard, opts.mode ?? 'full', opts.onUnavailable);
  navigators.set(bot, nav);
  return nav;
}

/**
 * 取这个 bot 的 Navigator；测试假 bot / 未装配插件的 bot 也懒建同一实例。
 * bot.baritone 不存在时 available=false，goto/ensureReady 明确拒绝/返回 false。
 */
export function navigatorFor(bot: AnyBot): Navigator {
  const cached = navigators.get(bot);
  if (cached != null) return cached;
  const nav = createNavigator(bot, undefined, 'full');
  navigators.set(bot, nav);
  return nav;
}

function baritoneOf(bot: AnyBot): any {
  const b = bot?.baritone;
  return b != null && typeof b === 'object' ? b : null;
}

/** 真实流程就绪判定：插件已注入、事件入口齐全、世界/pathWorker 已初始化（handleWorldChanged 之后）。 */
function baritoneReady(bot: AnyBot): boolean {
  const b = baritoneOf(bot);
  if (b == null) return false;
  if (typeof b.settings !== 'function') return false;
  if (typeof b.getPathingBehavior !== 'function') return false;
  if (typeof b.getCustomGoalProcess !== 'function') return false;
  if (typeof b.getGameEventHandler !== 'function') return false;
  try {
    const geh = b.getGameEventHandler();
    if (geh == null || typeof geh.registerEventListener !== 'function') return false;
  } catch {
    return false; // 事件入口不可用 = 未就绪，不把未知当可用
  }
  // handleWorldChanged 之前 pathWorker 为 null，此时发目标会直接抛 No path worker available。
  if (b.pathWorker == null) return false;
  const dimension = bot?.game?.dimension;
  if (typeof dimension !== 'string' || dimension === '') return false;
  return true;
}

function unavailableError(reason: string): Error {
  const error = new Error(`寻路不可用：${reason}`);
  error.name = 'NavigationUnavailable';
  return error;
}

function noPathError(target: NavTarget): Error {
  const error = new Error(`没有路（NoPath）：去 (${target.x}, ${target.y}, ${target.z}) 到不了`);
  error.name = 'NoPath';
  return error;
}

function engineError(cause: unknown): Error {
  const message = cause instanceof Error && cause.message !== '' ? cause.message : String(cause);
  const error = new Error(`寻路引擎异常：${message}`);
  error.name = 'NavigationError';
  return error;
}

function arrivalConfirmError(target: NavTarget, pos: { x: number; y: number; z: number }): Error {
  return engineError(
    `到达目标 (${target.x}, ${target.y}, ${target.z}) 时无法确认目标格 (${pos.x}, ${pos.y}, ${pos.z}) / (${pos.x}, ${pos.y + 1}, ${pos.z}) 的方块状态（区块未加载或读取失败）`,
  );
}

function healthDropError(target: NavTarget, start: number, now: number): Error {
  const error = new Error(
    `去 (${target.x}, ${target.y}, ${target.z}) 的路上掉血了（${formatHealth(start)} → ${formatHealth(now)}）`,
  );
  error.name = 'HealthDrop';
  (error as Error & { start?: number; now?: number }).start = start;
  (error as Error & { start?: number; now?: number }).now = now;
  return error;
}

function formatHealth(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 10) / 10);
}

/** 两套配置档的数据表（§8）：新增字段只改这里，不再长分支。 */
function profileFor(mode: MovementMode): Record<string, unknown> {
  if (mode !== 'full' && mode !== 'hunt') {
    throw new Error(`未知寻路模式：${String(mode)}`);
  }
  const hunt = mode === 'hunt';
  return {
    allowBreak: !hunt,
    allowPlace: !hunt,
    allowInventory: !hunt,
    acceptableThrowawayItems: hunt ? [] : [...SCAFFOLDING_ITEMS],
    allowParkour: true,
    allowSprint: true,
    allowSwimming: !hunt,
    // 水域规则 B：full 用极高代价让步（vendor 单步封顶 50 万仍远高于干路）；hunt 靠 blocksToAvoid 禁水，此值保持上游默认。
    waterPathCost: hunt ? 0 : 1_000_000,
    // 有害方块唯一数据表在 hazards.ts：full 避开除水外的全部；hunt 额外避开 water/flowing_water。
    blocksToAvoid: Object.entries(HAZARDS)
      .filter(([, spec]) => spec.avoidPath && (hunt || spec.liquid !== 'water'))
      .map(([name]) => name),
    maxFallHeightNoWater: 3,
    allowWaterBucketFall: false,
    allowPlaceInFluidsSource: false,
    allowPlaceInFluidsFlow: false,
    strictLiquidCheck: true,
    exploreForBlocks: false,
    avoidUpdatingFallingBlocks: true,
    pauseMiningForFallingBlocks: true,
  };
}

/** 把配置档应用到 baritone 的 Settings；缺失字段或校验失败直接抛错（由调用方置粘滞不可用）。 */
function applyProfile(settings: any, mode: MovementMode): void {
  for (const [key, value] of Object.entries(profileFor(mode))) {
    const slot = settings?.[key];
    if (slot == null || typeof slot !== 'object' || !('value' in slot)) {
      throw new Error(`baritone settings 缺少字段 ${key}`);
    }
    (slot as { value: unknown }).value = value;
  }
}

function assertValidTimeoutMs(value: unknown, label: string): void {
  if (typeof value !== 'number' || Number.isNaN(value) || value <= 0) {
    throw new RangeError(`${label} 必须是正数或 Infinity，收到 ${String(value)}`);
  }
}

function validateTarget(target: NavTarget): void {
  if (target == null || typeof target !== 'object') {
    throw new Error('无效的寻路目标：目标为空');
  }
  if (!Number.isFinite(target.x) || !Number.isFinite(target.y) || !Number.isFinite(target.z)) {
    throw new Error('无效的寻路目标：坐标必须是有限数字');
  }
  if (target.kind !== 'near' && target.kind !== 'block' && target.kind !== 'place') {
    throw new Error(`无效的寻路目标：未知类型 ${String((target as { kind?: unknown }).kind)}`);
  }
  if (target.kind === 'near' || target.kind === 'place') {
    if (typeof target.range !== 'number' || !Number.isFinite(target.range) || target.range < 0) {
      throw new Error('无效的寻路目标：range 必须是非负有限数字');
    }
  }
}

/** 结构化目标 → baritone Goal（坐标取整语义：GoalNear/GoalBlock 也 floor）。 */
function buildGoal(target: NavTarget): Goal {
  validateTarget(target);
  switch (target.kind) {
    case 'near':
      return new GoalNear(Math.floor(target.x), Math.floor(target.y), Math.floor(target.z), target.range);
    case 'block':
      return new GoalBlock(Math.floor(target.x), Math.floor(target.y), Math.floor(target.z));
    case 'place':
      return new GoalPlaceBlock(Math.floor(target.x), Math.floor(target.y), Math.floor(target.z), {
        range: target.range,
      });
    default: {
      const unknownTarget: never = target;
      throw new Error(`无效的寻路目标：${JSON.stringify(unknownTarget)}`);
    }
  }
}

/** 目标方块坐标：所有目标类型都按目标所在方块取整（液体守卫与目标探测共用）。 */
function targetBlockPos(target: NavTarget): { x: number; y: number; z: number } {
  return { x: Math.floor(target.x), y: Math.floor(target.y), z: Math.floor(target.z) };
}

function readKnownBlock(bot: AnyBot, x: number, y: number, z: number): { known: boolean; block: unknown } {
  if (typeof bot?.blockAt !== 'function') return { known: false, block: null };
  try {
    const block = bot.blockAt(new Vec3(x, y, z), false);
    if (block == null) return { known: false, block: null };
    return { known: true, block };
  } catch {
    // 读取抛错与读不到同样按未知格处理，不猜成空气/非液体。
    return { known: false, block: null };
  }
}

/**
 * 液体目标拒绝判据：入口与到达收口共用同一套目标 feet/head 两格检查。
 * allowLiquidWaypoint 与 place 目标（放置可取代液体）不拦；读不到方块不在这里拦
 * （入口保留旧语义；到达收口另做可读性确认）。
 */
function liquidTargetRejection(
  bot: AnyBot,
  target: NavTarget,
  onGuard: ((note: GuardNote) => void) | undefined,
  allowLiquidWaypoint: boolean,
): Error | null {
  if (allowLiquidWaypoint || target.kind === 'place') return null;
  const pos = targetBlockPos(target);
  for (const y of [pos.y, pos.y + 1]) {
    const { known, block } = readKnownBlock(bot, pos.x, y, pos.z);
    if (!known || !isLiquidBlock(block)) continue;
    const detail = `寻路目标 (${pos.x}, ${y}, ${pos.z}) 是液体，不主动进水/岩浆`;
    try {
      onGuard?.({ guard: 'goto-liquid', detail });
    } catch {
      // 明确吞掉：观测钩子失败不影响守卫拒绝。
    }
    return new Error(`拒绝寻路：目标 (${pos.x}, ${y}, ${pos.z}) 是液体，不主动进水/岩浆`);
  }
  return null;
}

/**
 * 统一拦截：goto 的最终目的地落在液体里就拒绝，并留 goto-liquid 观测。
 * 读不到方块不拦；place 目标与 allowLiquidWaypoint 不拦。
 */
function guardLiquidTarget(
  bot: AnyBot,
  target: NavTarget,
  onGuard?: (note: GuardNote) => void,
  allowLiquidWaypoint = false,
): void {
  const error = liquidTargetRejection(bot, target, onGuard, allowLiquidWaypoint);
  if (error != null) throw error;
}

/**
 * 到达/成功收口前的实时世界复核：
 * - 目标 feet/head 两格任一可读且是液体（非 place、非 allowLiquidWaypoint）→ 按液体目标拒绝；
 * - 有 blockAt 接口但目标两格都读不到（返回 null/抛错）→ 完全无法确认，按确认失败拒绝；
 * - 只有部分格读不到（如稀疏测试假 bot 只提供目标格/头格缺失）时不拿未知当液体；
 * - 完全没有 blockAt 的测试假 bot 无法复核，保留旧语义放行（生产 mineflayer 总有 blockAt）。
 */
function verifyArrivalTarget(
  bot: AnyBot,
  target: NavTarget,
  onGuard?: (note: GuardNote) => void,
  allowLiquidWaypoint = false,
): Error | null {
  if (typeof bot?.blockAt !== 'function') return null;
  const pos = targetBlockPos(target);
  let knownCount = 0;
  for (const y of [pos.y, pos.y + 1]) {
    const { known, block } = readKnownBlock(bot, pos.x, y, pos.z);
    if (!known) continue;
    knownCount += 1;
    if (target.kind === 'place' || allowLiquidWaypoint) continue;
    if (!isLiquidBlock(block)) continue;
    const detail = `寻路目标 (${pos.x}, ${y}, ${pos.z}) 是液体，不主动进水/岩浆`;
    try {
      onGuard?.({ guard: 'goto-liquid', detail });
    } catch {
      // 明确吞掉：观测钩子失败不影响守卫拒绝。
    }
    return new Error(`拒绝寻路：目标 (${pos.x}, ${y}, ${pos.z}) 是液体，不主动进水/岩浆`);
  }
  if (knownCount === 0) return arrivalConfirmError(target, pos);
  return null;
}

/** 玩家脚格：优先 baritone 的 playerFeet；读不到时按 vendor 同一口径（+0.1251 与台阶）计算，未知返回 null。 */
function playerFeetNow(bot: AnyBot, b: any): { x: number; y: number; z: number } | null {
  try {
    const pc = typeof b.getPlayerContext === 'function' ? b.getPlayerContext() : null;
    const pf = pc != null && typeof pc.playerFeet === 'function' ? pc.playerFeet() : null;
    if (pf != null) {
      const x = num(pf.x);
      const y = num(pf.y);
      const z = num(pf.z);
      if (x != null && y != null && z != null) {
        return { x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) };
      }
    }
  } catch {
    // 玩家上下文读不到时走下方 entity.position 同口径回退，不把读不到当到达。
  }
  const pos = finitePosition(bot?.entity?.position);
  if (pos == null) return null;
  let feet = { x: Math.floor(pos.x), y: Math.floor(pos.y + 0.1251), z: Math.floor(pos.z) };
  try {
    const block = typeof bot?.blockAt === 'function' ? bot.blockAt(new Vec3(feet.x, feet.y, feet.z), false) : null;
    const name = typeof (block as { name?: unknown } | null)?.name === 'string' ? (block as { name: string }).name : '';
    if (name.endsWith('_slab')) feet = { ...feet, y: feet.y + 1 };
  } catch {
    // 与 vendor playerFeet 的 catch 一致：读不到方块时保留按 +0.1251 取整的脚格。
  }
  return feet;
}

/**
 * 目标是否已在目标内：用 baritone 自己的 playerFeet（与引擎到达判定同源）+ 世界传入
 * goalIsInGoal；Goal 判定包裹 withGoalSettings 以免多 bot/全局 settings 串用；玩家位置
 * 读不到或依赖世界的 Goal 没有世界时都不判到达（轮询等待，不拿近似冒充成功）。
 */
function goalReached(bot: AnyBot, b: any, goal: Goal): boolean {
  const feet = playerFeetNow(bot, b);
  if (feet == null) return false;
  let world: unknown = null;
  try {
    const pc = typeof b.getPlayerContext === 'function' ? b.getPlayerContext() : null;
    world = pc != null && typeof pc.world === 'function' ? pc.world() : null;
  } catch {
    world = null; // 世界读不到时仍可对不依赖世界的目标做判定；依赖世界的目标见下方直接拒绝近似
  }
  if (world == null && typeof (goal as { isInGoalWithWorld?: unknown }).isInGoalWithWorld === 'function') {
    return false;
  }
  let settings: unknown = null;
  try {
    settings = typeof b.settings === 'function' ? b.settings() : null;
  } catch {
    settings = null;
  }
  const evaluate = (): boolean => goalIsInGoal(goal, feet.x, feet.y, feet.z, world as never);
  if (settings != null) return withGoalSettings(settings as Settings, evaluate);
  return evaluate();
}

function blockPositionKey(position: { x: number; y: number; z: number }): string {
  return `${Math.floor(position.x)},${Math.floor(position.y)},${Math.floor(position.z)}`;
}

function validHuntTarget(value: unknown): value is { x: number; y: number; z: number } {
  if (value == null || typeof value !== 'object') return false;
  const target = value as { x?: unknown; y?: unknown; z?: unknown };
  return (
    typeof target.x === 'number' &&
    Number.isFinite(target.x) &&
    typeof target.y === 'number' &&
    Number.isFinite(target.y) &&
    typeof target.z === 'number' &&
    Number.isFinite(target.z)
  );
}

function cancelledHuntPath(): HuntPathResult {
  return { status: 'cancelled', path: [] };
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
  if (typeof bot?.blockAt !== 'function') return '?unreadable';
  try {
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

function normalizePositions(raw: unknown): [number, number, number][] | null {
  if (!Array.isArray(raw)) return null;
  const positions: [number, number, number][] = [];
  for (const entry of raw) {
    if (!Array.isArray(entry) || entry.length < 3) return null;
    const x = entry[0];
    const y = entry[1];
    const z = entry[2];
    if (
      typeof x !== 'number' ||
      !Number.isFinite(x) ||
      typeof y !== 'number' ||
      !Number.isFinite(y) ||
      typeof z !== 'number' ||
      !Number.isFinite(z)
    ) {
      return null;
    }
    positions.push([x, y, z]);
  }
  return positions;
}

function appendSegment(target: [number, number, number][], segment: readonly [number, number, number][]): void {
  if (segment.length === 0) return;
  let startIndex = 0;
  if (target.length > 0) {
    const joint = target[target.length - 1]!;
    const first = segment[0]!;
    if (joint[0] === first[0] && joint[1] === first[1] && joint[2] === first[2]) startIndex = 1;
  }
  for (let index = startIndex; index < segment.length; index += 1) {
    target.push(segment[index]!);
  }
}

function nodesFromPositions(positions: readonly [number, number, number][]): HuntPathNode[] {
  // PathStepDescriptor 不含破坏/放置字段；hunt 配置已关闭 allowBreak/allowPlace，
  // 能成功的路线按契约不含挖/放，节点用空数组如实表达这一点。
  return positions.map(([x, y, z]) => ({ x, y, z, toBreak: [], toPlace: [] }));
}

const CONTROL_KEYS = ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak'] as const;

function inputsCleared(bot: AnyBot): boolean {
  try {
    const hasGetter = typeof bot?.getControlState === 'function';
    const state = bot?.controlState;
    for (const key of CONTROL_KEYS) {
      if (hasGetter) {
        if (bot.getControlState(key) === true) return false;
      } else if (state != null && typeof state === 'object' && state[key] === true) {
        return false;
      }
      // 两个入口都读不到时没有可核验的输入状态，不把不可读当按下（停手时已显式清空控制状态）。
    }
    return true;
  } catch {
    // 读输入状态抛错按未停稳处理，交给调用方显式 timeoutMs 决定是否放弃等待。
    return false;
  }
}

/** 引擎无关的身体清理：无论 baritone 是否存在都清控制状态并停挖。 */
function clearBotControls(bot: AnyBot): void {
  const attempt = (action: () => void): void => {
    try {
      action();
    } catch {
      // 明确吞掉：停手清理的每一步独立尽力，单步失败不能把身体留在移动状态。
    }
  };
  attempt(() => bot?.clearControlStates?.());
  attempt(() => {
    const result = bot?.stopDigging?.();
    if (result != null && typeof (result as { catch?: unknown }).catch === 'function') {
      void (result as Promise<unknown>).catch(() => {
        // 明确吞掉：停挖是尽力清理，失败不阻塞停手。
      });
    }
  });
}

/** 停执行器输入/路径/进程；每一步独立尽力，任何一步失败都不能阻止其余清理。 */
function haltBaritone(bot: AnyBot): void {
  const b = baritoneOf(bot);
  if (b != null) {
    const attempt = (action: () => void): void => {
      try {
        action();
      } catch {
        // 明确吞掉：停手清理的每一步独立尽力，单步失败不能把身体留在移动状态。
      }
    };
    attempt(() => b.getCustomGoalProcess?.()?.onLostControl?.());
    attempt(() => b.getPathingBehavior?.()?.forceCancel?.());
    attempt(() => b.getPathingBehavior?.()?.secretInternalSetGoal?.(null));
    attempt(() => {
      const input = b.getInputOverrideHandler?.();
      input?.clearAllKeys?.();
      input?.releaseOwnedControls?.();
      input?.getBlockBreakHelper?.()?.stopBreakingBlock?.();
    });
  }
  clearBotControls(bot);
}

function isSettledAt(bot: AnyBot): boolean {
  const b = baritoneOf(bot);
  if (b != null) {
    try {
      const pb = typeof b.getPathingBehavior === 'function' ? b.getPathingBehavior() : null;
      if (pb != null) {
        if (typeof pb.isPathing === 'function' && pb.isPathing() === true) return false;
        if (typeof pb.hasPath === 'function' && pb.hasPath() === true) return false;
        if (typeof pb.getGoal === 'function' && pb.getGoal() != null) return false;
        if (typeof pb.getCurrent === 'function' && pb.getCurrent() != null) return false;
        if (typeof pb.getNext === 'function' && pb.getNext() != null) return false;
        if (typeof pb.getInProgress === 'function' && pb.getInProgress() != null) return false;
      }
      const cgp = typeof b.getCustomGoalProcess === 'function' ? b.getCustomGoalProcess() : null;
      if (cgp != null) {
        if (typeof cgp.isActive === 'function' && cgp.isActive() === true) return false;
        if (typeof cgp.getGoal === 'function' && cgp.getGoal() != null) return false;
      }
    } catch {
      // 状态读不到时无法确认已停稳：不冒充停稳，交给调用方显式 timeoutMs 决定放弃等待。
      return false;
    }
  }
  // 没有 baritone 或 baritone 已无路径/目标/进程：仍要确认身体输入已清，不能把按住的键当停稳。
  return inputsCleared(bot);
}

interface GotoSession {
  readonly promise: Promise<void>;
  readonly goal: Goal;
  readonly target: NavTarget;
  onPathEvent(event: PathEvent): void;
  start(): void;
  cancel(): void;
}

function createNavigator(
  bot: AnyBot,
  onGuard: ((note: GuardNote) => void) | undefined,
  initialMode: MovementMode,
  onUnavailable?: (reason: string) => void,
): Navigator {
  let failure: string | null = null;
  let unavailableNotified = false;
  let currentMode: MovementMode = initialMode;
  let appliedBaritone: object | null = null;
  let appliedMode: MovementMode | null = null;
  let activeGoto: GotoSession | null = null;
  const registeredEventHandlers = new WeakSet<object>();

  /** 预检结果缓存：键 = 机器人方块位置 | 目标方块位置；随位置/目标/世界变化失效回收。 */
  const huntPathCache = new Map<string, HuntPathCacheEntry>();
  const huntPathInflight = new Map<string, InflightHuntPlan>();
  let huntCacheBotKey: string | null = null;
  /** 方块版本：方块更新/chunk 变化事件递增；缓存条目与进行中搜索据此失效。 */
  let worldRevision = 0;
  let huntCacheRevision = 0;
  let huntPreflightSettings: Settings | null = null;

  /** 进入粘滞不可用：只记录第一次原因，并只通知 onUnavailable 一次。 */
  const setFailure = (reason: string): string => {
    if (failure == null) {
      failure = reason;
      if (!unavailableNotified) {
        unavailableNotified = true;
        try {
          onUnavailable?.(reason);
        } catch {
          // 明确吞掉：观测回调自身失败不影响导航状态与拒绝结果。
        }
      }
    }
    return failure;
  };

  /** 检查 path worker / plugin 的致命初始化错误；非空即进入粘滞不可用（不可自愈）。 */
  const observeFatal = (): string | null => {
    if (failure != null) return failure;
    const b = baritoneOf(bot);
    if (b == null || typeof b.getFatalError !== 'function') return null;
    let fatal: unknown;
    try {
      fatal = b.getFatalError();
    } catch (error) {
      const message = error instanceof Error && error.message !== '' ? error.message : String(error);
      return setFailure(`寻路引擎致命错误：${message}`);
    }
    if (typeof fatal === 'string' && fatal !== '') return setFailure(`寻路引擎致命错误：${fatal}`);
    return null;
  };

  const stop = (): void => {
    if (activeGoto != null) activeGoto.cancel();
    else haltBaritone(bot);
  };

  function cancelHuntPlan(plan: InflightHuntPlan, result: HuntPathResult = cancelledHuntPath()): void {
    if (plan.settled) return;
    plan.settled = true;
    if (plan.pollTimer != null) {
      clearInterval(plan.pollTimer);
      plan.pollTimer = null;
    }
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

  function checkCancelledWaiters(plan: InflightHuntPlan): void {
    for (const waiter of [...plan.waiters]) {
      if (isCancelledNow(waiter.isCancelled)) settleHuntWaiter(plan, waiter, cancelledHuntPath());
    }
  }

  function botAtPlanStart(plan: InflightHuntPlan): boolean {
    const pos = finitePosition(bot?.entity?.position);
    return pos != null && blockPositionKey(pos) === plan.startedBotKey;
  }

  function tickInflightPlan(plan: InflightHuntPlan): void {
    if (plan.settled) return;
    if (worldRevision !== plan.startedRevision) {
      cancelHuntPlan(plan);
      return;
    }
    if (!botAtPlanStart(plan)) {
      cancelHuntPlan(plan);
      return;
    }
    checkCancelledWaiters(plan);
  }

  if (typeof bot?.on === 'function') {
    const bumpWorldRevision = (): void => {
      worldRevision += 1;
      // 进行中的预检按旧世界快照计算，世界一变就作废（cancelled 收口，不写缓存）。
      for (const plan of [...huntPathInflight.values()]) cancelHuntPlan(plan);
    };
    bot.on('blockUpdate', bumpWorldRevision);
    bot.on('chunkColumnLoad', bumpWorldRevision);
    bot.on('chunkColumnUnload', bumpWorldRevision);
  }

  function bindPathEvents(b: any): void {
    const geh = b.getGameEventHandler();
    if (geh == null || typeof geh.registerEventListener !== 'function') {
      throw new Error('baritone 缺少 gameEventHandler.registerEventListener');
    }
    if (registeredEventHandlers.has(geh)) return;
    geh.registerEventListener({
      onPathEvent: (event: PathEvent) => {
        activeGoto?.onPathEvent(event);
      },
    });
    registeredEventHandlers.add(geh);
  }

  function huntPreflightSettingsOrNull(): Settings | null {
    if (huntPreflightSettings != null) return huntPreflightSettings;
    try {
      const settings = new Settings();
      applyProfile(settings, 'hunt');
      huntPreflightSettings = settings;
      return settings;
    } catch {
      // 构造 hunt 配置失败：预检按 cancelled 作废（不冒充目标不可达），不能拿宽松默认配置放行。
      return null;
    }
  }

  async function callPreflight(b: any, goal: Goal, options: PreflightPathOptions): Promise<PathPreflightOutcome> {
    if (typeof b.preflightPath === 'function') return await b.preflightPath(goal, options);
    return await preflightPath(b, goal, options);
  }

  async function computeHuntPath(
    b: any,
    goal: Goal,
    huntSettings: Settings,
    plan: InflightHuntPlan,
  ): Promise<HuntComputedOutcome> {
    const positions: [number, number, number][] = [];
    let start: { x: number; y: number; z: number } | null = null;
    const stopped = (): boolean => plan.settled || plan.controller.signal.aborted;
    for (;;) {
      if (stopped()) return { status: 'cancelled', positions: [] };
      if (worldRevision !== plan.startedRevision || !botAtPlanStart(plan)) {
        return { status: 'cancelled', positions: [] };
      }
      checkCancelledWaiters(plan);
      if (stopped()) return { status: 'cancelled', positions: [] };
      const options: PreflightPathOptions = {
        settings: huntSettings,
        signal: plan.controller.signal,
        ...(start == null ? {} : { start }),
        ...(positions.length === 0 ? {} : { previousPath: positions.map(([x, y, z]) => ({ x, y, z })) }),
      };
      const outcome = await callPreflight(b, goal, options);
      if (stopped()) return { status: 'cancelled', positions: [] };
      if (worldRevision !== plan.startedRevision || !botAtPlanStart(plan)) {
        return { status: 'cancelled', positions: [] };
      }
      if (outcome == null || typeof outcome !== 'object') {
        return { status: 'cancelled', positions: [] };
      }
      switch (outcome.status) {
        case 'noPath':
          return { status: 'noPath', positions: [] };
        case 'timeout':
          return { status: 'timeout', positions: [] };
        case 'canceled':
        case 'error':
          // canceled 是调用方/世界变化取消；error 是引擎异常（无 worker / worker 挂了 / 搜索抛错）。
          // 两者都是"预检作废"：不能冒充目标不可达，也不缓存，由调用方稍后重试。
          return { status: 'cancelled', positions: [] };
        case 'success': {
          const segment = normalizePositions(outcome.positions);
          if (segment == null) return { status: 'cancelled', positions: [] };
          if (outcome.reachedGoal === true) {
            appendSegment(positions, segment);
            return { status: 'success', positions };
          }
          // 未到达目标：静态截断（pathCutoffFactor）等会返回分段成功。半截路线不是完整可达证明：
          // 从段终点继续预检，直到 reachedGoal、明确失败或取消；不设隐藏次数上限。
          if (segment.length === 0) return { status: 'cancelled', positions: [] };
          const last = segment[segment.length - 1]!;
          if (start == null) {
            if (segment.length < 2) return { status: 'cancelled', positions: [] };
          } else if (last[0] === start.x && last[1] === start.y && last[2] === start.z) {
            // 分段没推进又没到达：继续请求会原地打转，按作废收口（不是"不可达"）。
            return { status: 'cancelled', positions: [] };
          }
          appendSegment(positions, segment);
          start = { x: last[0], y: last[1], z: last[2] };
          break;
        }
        default:
          return { status: 'cancelled', positions: [] };
      }
    }
  }

  async function finishHuntPlan(plan: InflightHuntPlan, b: any, goal: Goal, huntSettings: Settings): Promise<void> {
    try {
      const outcome = await computeHuntPath(b, goal, huntSettings, plan);
      if (plan.settled) return;
      if (plan.controller.signal.aborted) {
        cancelHuntPlan(plan);
        return;
      }
      if (worldRevision !== plan.startedRevision || !botAtPlanStart(plan)) {
        cancelHuntPlan(plan);
        return;
      }
      if (outcome.status === 'cancelled') {
        cancelHuntPlan(plan);
        return;
      }
      const result: HuntPathResult = {
        status: outcome.status,
        path: nodesFromPositions(outcome.positions),
      };
      // timeout 是非终态（设计 §6.5：返回 timeout/不缓存），下次调用必须重新预检、不得永久拒绝；
      // success / noPath 才缓存，随探针、世界事件、位置与 prune 失效。
      if (result.status === 'success' || result.status === 'noPath') {
        const probes = snapshotHuntWorld(bot, result, plan.target);
        huntPathCache.set(plan.key, { result, targetKey: plan.targetKey, probes });
      }
      plan.settled = true;
      if (plan.pollTimer != null) {
        clearInterval(plan.pollTimer);
        plan.pollTimer = null;
      }
      if (huntPathInflight.get(plan.key) === plan) huntPathInflight.delete(plan.key);
      for (const waiter of [...plan.waiters]) settleHuntWaiter(plan, waiter, result);
    } catch {
      // 预检内部异常/结果形状损坏同搜索失败：按作废（cancelled）收口且不写入缓存，不冒充真实不可达。
      cancelHuntPlan(plan);
    }
  }

  function startHuntPlan(
    key: string,
    botKey: string,
    targetKey: string,
    target: { x: number; y: number; z: number },
    b: any,
    huntSettings: Settings,
  ): InflightHuntPlan {
    const controller = new AbortController();
    const goal = new GoalNear(Math.floor(target.x), Math.floor(target.y), Math.floor(target.z), HUNT_MELEE_RANGE);
    const plan: InflightHuntPlan = {
      key,
      targetKey,
      startedBotKey: botKey,
      startedRevision: worldRevision,
      target: { x: target.x, y: target.y, z: target.z },
      controller,
      waiters: new Set(),
      pollTimer: null,
      settled: false,
    };
    huntPathInflight.set(key, plan);
    plan.pollTimer = setInterval(() => tickInflightPlan(plan), HUNT_PLAN_POLL_MS);
    void finishHuntPlan(plan, b, goal, huntSettings);
    return plan;
  }

  function waitForHuntPlan(
    plan: InflightHuntPlan,
    signal: AbortSignal | undefined,
    isCancelled: (() => boolean) | undefined,
  ): Promise<HuntPathResult> {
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
      // 等待者加入后立刻复核取消：即使判据在同步窗口内翻转，也能把最后等待者取消并中止刚启动的预检。
      if (signal?.aborted === true || isCancelledNow(isCancelled)) {
        settleHuntWaiter(plan, waiter, cancelledHuntPath());
      }
    });
  }

  function createGotoSession(b: any, goal: Goal, target: NavTarget, allowLiquidWaypoint: boolean): GotoSession {
    let settled = false;
    let pollTimer: NodeJS.Timeout | null = null;
    let healthTimer: NodeJS.Timeout | null = null;
    const readHealthNow = (): number | null => {
      try {
        return readHealth(bot);
      } catch {
        return null; // 读不到血量按未知处理，等下一次读数作基线，不猜满血
      }
    };
    let startHealth = readHealthNow();
    let resolveWork!: () => void;
    let rejectWork!: (error: Error) => void;
    const promise = new Promise<void>((resolve, reject) => {
      resolveWork = resolve;
      rejectWork = reject;
    });

    const disposeTimers = (): void => {
      if (pollTimer != null) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      if (healthTimer != null) {
        clearInterval(healthTimer);
        healthTimer = null;
      }
    };

    const settingsRef = (() => {
      try {
        return typeof b.settings === 'function' ? b.settings() : null;
      } catch {
        return null;
      }
    })();
    const readBudgetSlot = (key: 'primaryTimeoutMS' | 'failureTimeoutMS'): number | null => {
      try {
        const slot = settingsRef?.[key] as { value?: unknown } | undefined;
        return slot != null && typeof slot.value === 'number' ? slot.value : null;
      } catch {
        return null;
      }
    };
    const initialPrimaryTimeout = readBudgetSlot('primaryTimeoutMS');
    const initialFailureTimeout = readBudgetSlot('failureTimeoutMS');
    const restoreSearchBudget = (): void => {
      if (settingsRef == null) return;
      try {
        if (initialPrimaryTimeout != null && settingsRef.primaryTimeoutMS != null) {
          settingsRef.primaryTimeoutMS.value = initialPrimaryTimeout;
        }
      } catch {
        // 恢复搜索预算失败不影响停手与结果收口。
      }
      try {
        if (initialFailureTimeout != null && settingsRef.failureTimeoutMS != null) {
          settingsRef.failureTimeoutMS.value = initialFailureTimeout;
        }
      } catch {
        // 恢复搜索预算失败不影响停手与结果收口。
      }
    };
    const growSearchBudget = (): void => {
      if (settingsRef == null) return;
      for (const key of ['primaryTimeoutMS', 'failureTimeoutMS'] as const) {
        try {
          const slot = settingsRef[key] as { value?: unknown } | undefined;
          if (slot != null && typeof slot === 'object' && typeof slot.value === 'number') {
            const current = slot.value;
            if (Number.isFinite(current)) slot.value = current * 2;
          }
        } catch {
          // 单项预算写不进去时继续尝试另一项；至少能扩大已有那一项。
        }
      }
    };

    const pathingBehavior = (): any => {
      if (typeof b.getPathingBehavior !== 'function') return null;
      return b.getPathingBehavior();
    };
    const readGoalEpoch = (pb: any): number | null => {
      try {
        return pb != null && typeof pb.getGoalEpoch === 'function' ? pb.getGoalEpoch() : null;
      } catch {
        return null;
      }
    };
    let sessionEpoch: number | null = null;
    /**
     * 主搜索是否已开始而尚未见到成功/失败事件：真实 baritone 的搜索超时不派发 CALC_FAILED
     * （下一 tick 自动重试直接发 CALC_STARTED，并清掉短暂的 timeout 状态），这里据此识别超时重试。
     */
    let searchAwaitingOutcome = false;

    const goalReachedNow = (): boolean => goalReached(bot, b, goal);

    const finishReached = (): void => {
      const error = verifyArrivalTarget(bot, target, onGuard, allowLiquidWaypoint);
      complete(error ?? undefined);
    };

    const complete = (error?: Error): void => {
      if (settled) return;
      settled = true;
      disposeTimers();
      restoreSearchBudget();
      if (activeGoto === session) activeGoto = null;
      haltBaritone(bot);
      if (error !== undefined) rejectWork(error);
      else resolveWork();
    };

    /**
     * 超时是非终态：在会话内按次翻倍搜索预算并重发同一目标，不设隐藏总时长/次数上限；
     * 只受调用方显式 timeoutMs、exhausted、取消/健康中止约束。重发会开新 epoch，同步更新。
     */
    const restartAfterTimeout = (): void => {
      if (settled) return;
      growSearchBudget();
      searchAwaitingOutcome = false;
      try {
        const cgp = typeof b.getCustomGoalProcess === 'function' ? b.getCustomGoalProcess() : null;
        if (cgp == null || typeof cgp.setGoalAndPath !== 'function') {
          complete(engineError('baritone 缺少 CustomGoalProcess.setGoalAndPath'));
          return;
        }
        const pb = pathingBehavior();
        cgp.setGoalAndPath(goal);
        sessionEpoch = readGoalEpoch(pb);
      } catch (error) {
        complete(engineError(error));
      }
    };

    interface CalcFailureState {
      readonly reason: string | null;
      readonly epoch: number | null;
      readonly error: string | null;
      readonly timedOut: boolean;
    }
    const readFailureState = (pb: any): CalcFailureState => ({
      reason: typeof pb.getLastCalcFailureReason === 'function' ? pb.getLastCalcFailureReason() : null,
      epoch: typeof pb.getLastCalcFailureEpoch === 'function' ? pb.getLastCalcFailureEpoch() : null,
      error: typeof pb.getLastCalcError === 'function' ? pb.getLastCalcError() : null,
      timedOut: typeof pb.calcTimedOutLastTick === 'function' && pb.calcTimedOutLastTick() === true,
    });
    const isStaleFailure = (state: CalcFailureState): boolean => {
      if (sessionEpoch == null || state.epoch == null) return false;
      // 无失败原因记录的旧式失败事件不参与 epoch 判定，仍按当前会话处理。
      if (state.reason == null && !state.timedOut) return false;
      return state.epoch !== sessionEpoch;
    };

    const handleCalcState = (triggeredByEvent: boolean): void => {
      if (settled) return;
      const pb = pathingBehavior();
      if (pb == null) {
        complete(engineError('baritone 缺少 PathingBehavior'));
        return;
      }
      const state = readFailureState(pb);
      if (isStaleFailure(state)) return; // 旧会话/取消前的失败与残留状态不影响新 goto
      if (state.reason === 'timeout' || (state.timedOut && (state.reason == null || state.reason === 'timeout'))) {
        restartAfterTimeout();
        return;
      }
      if (state.reason === 'exhausted') {
        complete(noPathError(target));
        return;
      }
      if (state.reason === 'exception') {
        const message = typeof state.error === 'string' && state.error.trim() !== '' ? state.error : '路径搜索异常';
        complete(engineError(message));
        return;
      }
      if (state.reason != null) {
        complete(noPathError(target));
        return;
      }
      const calcFailedLastTick = typeof pb.calcFailedLastTick === 'function' && pb.calcFailedLastTick() === true;
      if (triggeredByEvent || calcFailedLastTick) {
        // 失败原因缺失的旧失败按无路收口。
        complete(noPathError(target));
      }
    };

    const onPathEvent = (event: PathEvent): void => {
      if (settled) return;
      try {
        const fatal = observeFatal();
        if (fatal != null) {
          complete(unavailableError(fatal));
          return;
        }
        if (event === PathEvent.CALC_STARTED) {
          if (searchAwaitingOutcome) {
            // 上一次主搜索没产出路径成功/失败事件就开始了新搜索：真实 baritone 超时自动重试
            // （不派发 CALC_FAILED）或重搜前取消都落在这里，按超时升级预算并重发。
            restartAfterTimeout();
          } else {
            searchAwaitingOutcome = true;
          }
          return;
        }
        if (event === PathEvent.CALC_FINISHED_NOW_EXECUTING) {
          searchAwaitingOutcome = false;
          return;
        }
        if (event === PathEvent.CALC_FAILED) {
          searchAwaitingOutcome = false;
          handleCalcState(true);
          return;
        }
        if (event === PathEvent.AT_GOAL) {
          searchAwaitingOutcome = false;
          if (goalReachedNow()) finishReached();
          return;
        }
        if (event === PathEvent.CANCELED) {
          searchAwaitingOutcome = false;
          if (goalReachedNow()) {
            finishReached();
            return;
          }
          let cgp: any = null;
          try {
            cgp = typeof b.getCustomGoalProcess === 'function' ? b.getCustomGoalProcess() : null;
          } catch (error) {
            complete(engineError(error));
            return;
          }
          if (cgp != null && typeof cgp.isActive === 'function') {
            // 目标进程仍持有本次目标：陈旧的取消事件或段内重新规划，继续等待。
            if (cgp.isActive() === true) return;
          } else {
            let currentGoal: unknown = null;
            try {
              currentGoal = typeof b.getPathingBehavior === 'function' ? b.getPathingBehavior()?.getGoal?.() : null;
            } catch {
              currentGoal = null;
            }
            if (currentGoal != null) return;
          }
          complete(new Error('aborted'));
          return;
        }
      } catch (error) {
        complete(engineError(error));
      }
    };

    const tickStatus = (): void => {
      if (settled) return;
      try {
        if (baritoneOf(bot) !== b) {
          complete(engineError('baritone 实例已卸载或更换'));
          return;
        }
        const fatal = observeFatal();
        if (fatal != null) {
          complete(unavailableError(fatal));
          return;
        }
        if (goalReachedNow()) {
          finishReached();
          return;
        }
        const pb = pathingBehavior();
        if (pb == null) return; // 缺状态接口时交给事件/调用方取消，不猜
        if (typeof pb.calcFailedLastTick === 'function' && pb.calcFailedLastTick() === true) {
          handleCalcState(true);
          return;
        }
        // 真实 vendor 的 timeout 状态不派发 CALC_FAILED，且下一 tick 重启搜索时会清理；
        // 每次轮询都读取失败原因/超时标记，命中当前会话 epoch 才处理。
        const reason = typeof pb.getLastCalcFailureReason === 'function' ? pb.getLastCalcFailureReason() : null;
        const timedOut = typeof pb.calcTimedOutLastTick === 'function' && pb.calcTimedOutLastTick() === true;
        if (reason != null || timedOut) {
          handleCalcState(false);
        }
      } catch (error) {
        complete(engineError(error));
      }
    };

    const tickHealth = (): void => {
      if (settled) return;
      const health = readHealthNow();
      if (health == null) return;
      if (startHealth == null) {
        startHealth = health;
        return;
      }
      if (health <= startHealth - GOTO_HEALTH_DROP_THRESHOLD) {
        complete(healthDropError(target, startHealth, health));
      }
    };

    const session: GotoSession = {
      promise,
      goal,
      target,
      onPathEvent,
      start(): void {
        pollTimer = setInterval(tickStatus, GOTO_STATUS_POLL_MS);
        healthTimer = setInterval(tickHealth, GOTO_HEALTH_POLL_MS);
        try {
          const fatal = observeFatal();
          if (fatal != null) {
            complete(unavailableError(fatal));
            return;
          }
          const cgp = typeof b.getCustomGoalProcess === 'function' ? b.getCustomGoalProcess() : null;
          if (cgp == null || typeof cgp.setGoalAndPath !== 'function') {
            complete(engineError('baritone 缺少 CustomGoalProcess.setGoalAndPath'));
            return;
          }
          const pb = pathingBehavior();
          if (pb == null) {
            complete(engineError('baritone 缺少 PathingBehavior'));
            return;
          }
          cgp.setGoalAndPath(goal);
          sessionEpoch = readGoalEpoch(pb);
        } catch (error) {
          complete(engineError(error));
        }
      },
      cancel(): void {
        complete(new Error('aborted'));
      },
    };
    return session;
  }

  const ensureReady = (mode?: MovementMode): boolean => {
    if (failure != null) return false;
    if (observeFatal() != null) return false;
    const target = mode ?? currentMode;
    const b = baritoneOf(bot);
    if (!baritoneReady(bot) || b == null) return false;
    if (appliedBaritone === b && appliedMode === target) return true;
    try {
      bindPathEvents(b);
      applyProfile(b.settings(), target);
      appliedBaritone = b;
      appliedMode = target;
      currentMode = target;
      return true;
    } catch (error) {
      // fail-closed：配置应用失败后进入粘滞不可用状态，不继续用默认自由度配置。
      const message = error instanceof Error && error.message !== '' ? error.message : String(error);
      setFailure(`寻路配置应用失败：${message}`);
      appliedBaritone = null;
      appliedMode = null;
      for (const plan of [...huntPathInflight.values()]) cancelHuntPlan(plan, cancelledHuntPath());
      huntPathCache.clear();
      stop();
      return false;
    }
  };

  return {
    get available(): boolean {
      if (failure == null) observeFatal();
      return failure == null && baritoneReady(bot);
    },
    ensureReady,
    movementMode(): MovementMode {
      return currentMode;
    },
    failureReason(): string | null {
      if (failure == null) observeFatal();
      return failure;
    },
    async goto(target: NavTarget, context: ActionContext, opts: GotoOptions = {}): Promise<void> {
      // 目标合法性/液体守卫先于引擎就绪检查：插件不可用时液体目标仍按安全拒绝并记 note，
      // 不会被报成“寻路不可用”而绕过目标守卫。参数错误同样在启动寻路前显式抛出。
      validateTarget(target);
      if (opts.timeoutMs !== undefined) assertValidTimeoutMs(opts.timeoutMs, 'goto 的 timeoutMs');
      const goal = buildGoal(target);
      guardLiquidTarget(bot, target, onGuard, opts.allowLiquidWaypoint === true);
      const fatal = observeFatal();
      if (fatal != null) throw unavailableError(fatal);
      if (!baritoneReady(bot)) throw unavailableError('baritone 插件或世界尚未就绪');
      if (!ensureReady()) throw unavailableError(failure ?? 'baritone 配置未能应用');
      if (failure != null) throw unavailableError(failure);
      const b = baritoneOf(bot);
      if (b == null || !baritoneReady(bot)) throw unavailableError('baritone 插件或世界尚未就绪');
      if (context.signal.aborted) throw new Error('aborted');
      if (activeGoto != null) {
        // 新目标覆盖旧目标：先停掉旧寻路并以 aborted 收口旧调用方，避免两个等待者互相干扰。
        activeGoto.cancel();
      }
      let alreadyThere: boolean;
      try {
        alreadyThere = goalReached(bot, b, goal);
      } catch (error) {
        throw engineError(error);
      }
      if (alreadyThere) {
        // 已在目标内：到达收口前同样实时复核目标 feet/head（未加载/液体按规则拒绝）。
        const arrivalError = verifyArrivalTarget(bot, target, onGuard, opts.allowLiquidWaypoint === true);
        if (arrivalError != null) throw arrivalError;
        return;
      }
      const session = createGotoSession(b, goal, target, opts.allowLiquidWaypoint === true);
      activeGoto = session;
      session.start();
      const onAbort = (): void => {
        if (activeGoto === session) session.cancel();
        else haltBaritone(bot);
      };
      const timeoutMs = opts.timeoutMs;
      if (timeoutMs != null && timeoutMs !== Number.POSITIVE_INFINITY) {
        // Infinity 视为不设业务超时；缺省文案只在有限超时时生成，不会出现 Infinity 秒。
        const timeoutText = opts.timeoutText ?? `寻路超时（${Math.round(timeoutMs / 1000)} 秒）`;
        await bounded(session.promise, context, onAbort, timeoutMs, timeoutText);
      } else {
        await withAbort(session.promise, context.signal, onAbort);
      }
    },
    stop,
    async settle(timeoutMs: number): Promise<boolean> {
      assertValidTimeoutMs(timeoutMs, 'settle 的 timeoutMs');
      if (isSettledAt(bot)) return true;
      return await new Promise<boolean>((resolve) => {
        let done = false;
        let interval: NodeJS.Timeout | null = null;
        let cancelDeadline: (() => void) | null = null;
        const finish = (value: boolean): void => {
          if (done) return;
          done = true;
          if (interval != null) clearInterval(interval);
          cancelDeadline?.();
          resolve(value);
        };
        // 轮询间隔只是观察节拍；等待上限只来自调用方显式传入的 timeoutMs。
        interval = setInterval(() => {
          if (isSettledAt(bot)) finish(true);
        }, SETTLE_POLL_MS);
        if (Number.isFinite(timeoutMs)) {
          cancelDeadline = scheduleTimeout(timeoutMs, () => finish(isSettledAt(bot)));
        }
      });
    },
    planHuntPath(
      target: { x: number; y: number; z: number },
      signal?: AbortSignal,
      isCancelled?: () => boolean,
    ): Promise<HuntPathResult> {
      // 目标坐标非法（null/NaN/Infinity 等）按预检作废（cancelled）收口，不生成 NaN 键/GoalNear。
      if (!validHuntTarget(target)) return Promise.resolve(cancelledHuntPath());
      if (signal?.aborted === true || isCancelledNow(isCancelled)) return Promise.resolve(cancelledHuntPath());
      if (failure != null) return Promise.resolve(cancelledHuntPath());
      if (observeFatal() != null) return Promise.resolve(cancelledHuntPath());
      const b = baritoneOf(bot);
      // 无引擎/无预检能力/未就绪不是“目标不可达”：按 cancelled 作废且不缓存。
      if (b == null) return Promise.resolve(cancelledHuntPath());
      const canPreflight =
        typeof b.preflightPath === 'function' || (b.pathWorker != null && typeof b.pathWorker.preflight === 'function');
      if (!canPreflight) return Promise.resolve(cancelledHuntPath());
      const startPos = finitePosition(bot?.entity?.position);
      // 自身坐标读不到不是“目标不可达”：按预检作废（cancelled）收口且不缓存。
      if (startPos == null) return Promise.resolve(cancelledHuntPath());
      const huntSettings = huntPreflightSettingsOrNull();
      if (huntSettings == null) return Promise.resolve(cancelledHuntPath());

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
        plan = startHuntPlan(key, botKey, targetKey, target, b, huntSettings);
      }
      return waitForHuntPlan(plan, signal, isCancelled);
    },
    pruneHuntPaths(activeTargets: readonly { x: number; y: number; z: number }[]): void {
      const activeKeys = new Set<string>();
      for (const target of activeTargets) {
        if (validHuntTarget(target)) activeKeys.add(blockPositionKey(target));
      }
      for (const [key, entry] of [...huntPathCache]) {
        if (!activeKeys.has(entry.targetKey)) huntPathCache.delete(key);
      }
      for (const plan of [...huntPathInflight.values()]) {
        if (!activeKeys.has(plan.targetKey)) cancelHuntPlan(plan);
      }
    },
  };
}
