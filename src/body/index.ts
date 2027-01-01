/**
 * 身体：连接、事件、快照、命令分发。
 *
 * 单进程里它就是一个模块，不是子进程。只做三件事：
 *   1. 连接（mineflayer）；
 *   2. 把原生回调翻译成事件（等级由生产者定：chat L3、危险/状态 L2、死亡 L5）；
 *   3. 把工具名分发到原语。
 *
 * 不做任何判断：不拦截、不筛选、不替模型决定。
 */
import { createRequire } from 'node:module';
import { isHealthDrop, type ActionContext, type Body, type GuardNote } from '../shared/body.ts';
import type { EventPhase, Kind, Level, LogEvent } from '../core/events.ts';
import { classifyChat } from '../core/chat.ts';
import { createBuildPrimitives } from './build.ts';
import { TOOL_BY_NAME } from './catalog.ts';
import type { McBuild } from './mcbuild.ts';
import type { PlaceOps } from './place_bot.ts';
import { assessCombat, type CombatPlan } from './combat.ts';
import { combatPower, mobPower, readCombatSelf, type CombatSelf } from './combat_math.ts';
import {
  inWaterState,
  isInWaterAt,
  safeDistanceFor,
  ThreatTracker,
  type MobSighting,
  type ThreatScan,
} from './threat.ts';
import {
  evaluateHuntTargetVerdict,
  huntTargets,
  isHuntCandidate,
  type HuntPathProbe,
  type HuntPathResult,
} from './hunt.ts';
import { runSafeRetreat, type RetreatDeps, type RetreatObservation, type RetreatOutcome } from './retreat.ts';
import { createRetreatWalker } from './retreat_walker.ts';
import { isAutoEatFood } from './food.ts';
import { inventoryItems, stripNamespace } from './items.ts';
import { ConditionTracker, type StateObservation } from './conditions.ts';
import { createScriptPrimitive, type ScriptHost } from './script.ts';
import { checkArgs } from '../shared/tools.ts';
import { attachNavigator } from './navigator.ts';
import { createBaritonePlugin } from 'baritone-mf';
import { createLiquidBreakGuard } from './baritone_guard.ts';
import { blockKnown, describeFindBlock, findNearestBlock } from './ores.ts';
import { makePrimitives } from './primitives.ts';
import { ObservationStore } from './slots.ts';
import { mlgWithBest, planMlg, readVelocityY } from './mlg.ts';
import { FallDistanceTracker } from './weapon_context.ts';
import type { Primitive } from './primitives.ts';
import {
  renderSnapshot,
  sampleNearbyPlayers,
  snapshotFromBot,
  threatContextFromScan,
  type EntityThreatContext,
} from './live_state.ts';
import { PERCEPTION_RADIUS, dimensionName, dist3, finitePosition, readFood, readHealth } from '../shared/live_state.ts';
import {
  COMBAT_REFLEX,
  EAT_REFLEX,
  FLEE_REFLEX,
  HUNT_REFLEX,
  MLG_REFLEX,
  PICKUP_REFLEX,
  REFLEXES,
} from './reflexes.ts';
import { nearbyDrops, pickupDrops } from './pickup.ts';

// CJS 互操作：mineflayer 及其插件是 `module.exports`，命名 import 在 Node ESM
// 下运行时不可靠，统一走 createRequire。
const require = createRequire(import.meta.url);
const mineflayer = require('mineflayer') as { createBot(options: Record<string, unknown>): AnyBot };
const { Vec3 } = require('vec3') as { Vec3: new (x: number, y: number, z: number) => any };

/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyBot = any;

export interface BodyOptions {
  host: string;
  port: number;
  /** MC 里的用户名。 */
  username: string;
  /** Bot 目录名（bots/<botName>/）；默认跟 MC 用户名一致。配置/日志/截图都归这个目录。 */
  botName?: string;
  version?: string;
  auth?: 'offline' | 'microsoft';
  /** 模型的目标（会进每轮快照）。 */
  goal: () => string | null;
  /** 当前控制面动作（给快照的 currentAction；不提供就是 null）。 */
  action?: () => string | null;
  /**
   * 反射准入：在 `conditions.begin` 发 enter 前，由装配方按当前控制面状态判定能否启动。
   * 高优先级反射占用 / 已在跑 / 停机中 → false，条件直接拒绝（不发事件、不占 active）。
   * 不提供时默认允许（单测直接驱动身体）。
   */
  canStartReflex?: (type: string) => boolean;
  /** 视觉是强制依赖：不再提供关闭开关；缺依赖/资产会直接启动失败。 */
  /** 快照只渲染这些段落（给上下文小的模型做精简）；不给就全渲染。 */
  snapshotSections?: readonly string[];
  /** 自动战斗开关（KillAura 与危险提醒）；默认开。手动 attack 工具不受影响。 */
  combat?: boolean;
  /** 建筑：蓝图根目录与 mc-build。不给就没有 BuildAt / UndoBuild。 */
  build?: {
    blueprintsRoot: string;
    mcBuild: McBuild;
    /** 目标 MC 版本；不给就用握手后的 bot.version。用回调读同一个动态来源。 */
    mcVersion?: () => string | null;
    /** 测试注入：替换 mineflayer 放置适配层。 */
    placeOps?: PlaceOps;
  };
  /** 产出一条事件，由装配方接到 Runner.notify。 */
  onEvent: (event: LogEvent) => void;
  /** 守卫观测出口：每次守卫拒绝/避开目标都过一次；纯观测，不进事件链、不占模型上下文。 */
  onGuard?: (note: GuardNote) => void;
  /** 逃跑观测出口：每轮/候选/受控行走结构化记录；纯观测，不进事件链、不占模型上下文。 */
  onRetreat?: (observation: RetreatObservation) => void;
  /** 断线后多久重连（毫秒），默认 2000。 */
  reconnectDelayMs?: number;
  /** 视觉状态变化出口（on / failed）；纯观测，不进模型上下文。 */
  onVisionState?: (state: VisionState) => void;
  /** 测试注入：构造视觉解释器。默认动态加载 VisionInterpreter。 */
  createVision?: (bot: AnyBot, dir: string) => Promise<VisionLike> | VisionLike;
  /** 测试注入：造一个新 bot。默认 mineflayer.createBot。 */
  createBot?: () => AnyBot;
}

export type VisionState = 'loading' | 'on' | 'failed';

export interface VisionLike {
  camera?: { once?: (event: string, listener: () => void) => unknown };
  lastScreenshot: unknown;
  lastFrameView: unknown;
  lastFrameColor: unknown;
  captureBase64(): Promise<string | null>;
}

export interface GameBody extends Body {
  /** 当前的每轮快照文本。 */
  snapshot(): string;
  /** 视觉状态：off 没开 / loading 依赖加载中 / on 可用 / failed 加载失败。 */
  visionState(): VisionState;
  /** 现拍一张（base64 JPEG）；视觉关闭/没就绪时返回 null。 */
  captureBase64(): Promise<string | null>;
  /** 最近一张截图的文件名与拍摄时间（给外部管理口看）。 */
  lastScreenshot(): { file: string; takenAt: number } | null;
  /** 在已加载区块里找最近的指定方块，返回给模型看的回执；不移动。 */
  locateBlock(name: string, radius: number): string;
  /** 手动扫一次怪（真机每秒自动扫；测试手动触发）。狩猎路线预检异步，等它完成再返回。 */
  scan(): Promise<void>;
  /** 反射执行体：抢到身体之后真正去干活；被更高优先级抢占时 signal 会 abort。 */
  reflex(name: string, signal: AbortSignal): Promise<void>;
  /** 等出生（插件与世界都就绪）：给启动流程用。 */
  whenSpawned(): Promise<void>;
  /** 原始 bot，调试用。 */
  raw(): unknown;
  close(): void;
}

/** 反射内部调原语用的上下文：没有检查点；反射来源绕过观察守卫，直接读当前槽位。 */
function reflexContext(signal: AbortSignal): ActionContext {
  return { signal, checkpoint: () => {}, origin: 'reflex' };
}

/**
 * 进食循环的硬上限（0.6-2）：一次反射内循环吃到满 20 或没食物；
 * "满"判定与 consume 实际结果不一致时（判定说没满、吃完全没用），到这个上限就停，不空转。
 */
export const EAT_MAX_ROUNDS = 16;

/** 自然回血门槛：饱食 ≥18 才自然回血；自动进食以此作为启动门槛。 */
const REGEN_FOOD_MIN = 18;
/** 饱食上限：一旦开始吃就吃到满，拿饱和度并进入 20 满饱食的快速回血。 */
const FULL_FOOD = 20;

/** 把插件、事件、快照、分发接到一个 bot 上（真机与假 bot 共用）。 */
/** 玩家聊天包（minecraft-protocol playerChat 事件的字段，1.19.3+ 路径）；只声明用到的。 */
interface PlayerChatPacket {
  /** 玩家发的原文（零渲染损失）。 */
  plainMessage?: unknown;
  /** 发送者 UUID。 */
  sender?: unknown;
  /** 发送者名字组件（JSON 串）；某些协议版本可能缺失。 */
  senderName?: unknown;
  /** 接收者名字组件（JSON 串）；非空 = 私聊（/tell）。 */
  targetName?: unknown;
}

/** 从聊天组件（JSON 串）解析出单个值；extra 等嵌套结构不猜，返回 null 由调用方兜底。 */
function componentText(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw === '') return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'string') return parsed === '' ? null : parsed;
    if (parsed != null && typeof parsed === 'object' && typeof (parsed as { text?: unknown }).text === 'string') {
      const text = (parsed as { text: string }).text;
      return text === '' ? null : text;
    }
    return null;
  } catch {
    // 不是合法组件串；senderUsername 有结构化兜底，兜底再失败由调用方显式告警——没有静默路径。
    return null;
  }
}

/** playerChat 包的用户名：senderName 组件优先，缺失时兜底玩家信息表（同为结构化）。两路都缺返回 null（调用方显式告警）。 */
function senderUsername(bot: AnyBot, data: PlayerChatPacket): string | null {
  const fromComponent = componentText(data.senderName);
  if (fromComponent != null) return fromComponent;
  const players = (bot as { _client?: { _players?: Record<string, { displayName?: unknown }> } })._client?._players;
  const displayName = typeof data.sender === 'string' ? players?.[data.sender]?.displayName : undefined;
  return typeof displayName === 'string' && displayName !== '' ? displayName : null;
}

export function wireBody(bot: AnyBot, options: BodyOptions): GameBody {
  /** 守卫观测出口：每次守卫拒绝/避开目标留一条结构化记录；观测失败不影响动作。 */
  const noteGuard = (note: GuardNote): void => {
    if (options.onGuard == null) return;
    try {
      options.onGuard(note);
    } catch {
      // 吞掉：观测钩子失败不影响动作。
    }
  };
  // 寻路收口：先建唯一的 Navigator（读取 bot.baritone 动态判定就绪），再按需加载 baritone 插件。
  // onUnavailable：粘滞配置失败或 worker 致命初始化失败时通知一次，走 fail-closed 的 system.error。
  const nav = attachNavigator(bot, { onGuard: noteGuard, onUnavailable: failPathfinding });
  /** 身体关闭标记与控制扫描预检取消：close 后未完成的异步预检不再发事件/写状态。 */
  let bodyClosed = false;
  const scanAbort = new AbortController();
  /** 自动寻路开关：插件/world 未就绪前关闭，初始化失败后保持关闭（fail-closed），依赖寻路的反射不再武装。 */
  let autoPathfindingEnabled = false;
  let pathfindingFailed = false;
  let spawned = false;
  const spawnWaiters: Array<() => void> = [];

  /** 发射点统一入口：phase 缺省 point；enter/exit 由条件监测器带 phase/key 进来。 */
  const emit = (input: {
    type: string;
    kind: Kind;
    level: Level;
    text: string;
    payload?: unknown;
    silent?: boolean;
    phase?: EventPhase;
    key?: string;
  }): void => {
    options.onEvent({
      type: input.type,
      phase: input.phase ?? 'point',
      ...(input.key == null ? {} : { key: input.key }),
      kind: input.kind,
      level: input.level,
      payload: input.payload ?? {},
      text: input.text,
      ...(input.silent === true ? { silent: true } : {}),
      ts: Date.now(),
    });
  };

  /** 插件加载/world 初始化失败：发 system.error 并停用自动寻路（不退回其它寻路）。 */
  function failPathfinding(reason: string): void {
    if (pathfindingFailed) return;
    pathfindingFailed = true;
    autoPathfindingEnabled = false;
    nav.stop();
    emit({
      type: 'system.error',
      kind: 'World',
      level: 2,
      text: `寻路不可用：${reason}；自动寻路已停用`,
    });
  }

  const baritoneWorldReady = (): boolean => {
    const baritone = bot.baritone;
    if (baritone == null || typeof baritone !== 'object') return false;
    if (baritone.pathWorker == null) return false;
    const dimension = bot.game?.dimension;
    return typeof dimension === 'string' && dimension !== '';
  };

  let baritoneLoadError: string | null = null;
  /**
   * 同步确认 baritone 插件与 world/pathWorker 就绪并切进 full 配置档。
   * 未就绪（插件还在 mineflayer 注入队列、world 尚未初始化）保持等待；出生后仍缺插件或
   * world 就绪但 ensureReady 失败（配置应用/事件注册失败，Navigator 进入粘滞不可用）才 fail-closed。
   */
  const syncPathfinding = (): void => {
    if (bodyClosed || pathfindingFailed) return;
    if (baritoneLoadError != null) {
      failPathfinding(baritoneLoadError);
      return;
    }
    if (bot.baritone == null) {
      if (spawned) failPathfinding('baritone 插件加载后未注入 bot.baritone');
      return;
    }
    if (!baritoneWorldReady()) return;
    if (nav.ensureReady()) {
      autoPathfindingEnabled = true;
      return;
    }
    failPathfinding('baritone 初始化失败');
  };

  if (bot.baritone == null) {
    if (typeof bot.loadPlugin !== 'function') {
      baritoneLoadError = 'bot 不支持 loadPlugin，无法加载 baritone 插件';
    } else {
      const baritonePlugin = createBaritonePlugin({
        dataDir: `./bots/${options.botName ?? options.username}/baritone`,
        chatControl: false,
        canBreak: createLiquidBreakGuard(),
        workerSetupModule: new URL('./baritone_guard_worker.ts', import.meta.url).href,
      });
      try {
        // 包一层接住插件在 mineflayer inject_allowed 内同步抛出的初始化异常，走 fail-closed 事件。
        bot.loadPlugin((targetBot: AnyBot, botOptions?: unknown): void => {
          try {
            (baritonePlugin as (targetBot: AnyBot, botOptions?: unknown) => void)(targetBot, botOptions);
          } catch (error: unknown) {
            baritoneLoadError = `baritone 插件加载失败：${error instanceof Error ? error.message : String(error)}`;
            failPathfinding(baritoneLoadError);
          }
        });
      } catch (error: unknown) {
        baritoneLoadError = `baritone 插件加载失败：${error instanceof Error ? error.message : String(error)}`;
      }
    }
  }
  if (baritoneLoadError != null) failPathfinding(baritoneLoadError);
  else syncPathfinding();
  const canAutoPathfind = (): boolean => autoPathfindingEnabled && nav.available;

  /* ── 统一条件监测器：持续状态成对（enter/exit），见 conditions.ts ── */
  const conditions = new ConditionTracker(
    (name, phase, key, draft) => {
      emit({
        type: name,
        phase,
        ...(key == null ? {} : { key }),
        kind: 'World',
        level: draft.level,
        text: draft.text,
        payload: draft.payload,
        silent: draft.silent,
      });
    },
    { ...(options.canStartReflex == null ? {} : { canBegin: options.canStartReflex }) },
  );

  const onSpawn = (): void => {
    spawned = true;
    syncPathfinding();
    startVision();
    for (const resolve of spawnWaiters.splice(0)) resolve();
  };
  if (typeof bot.once === 'function') bot.once('spawn', onSpawn);
  else if (typeof bot.on === 'function') bot.on('spawn', onSpawn);
  if (typeof bot.on === 'function') {
    bot.on('game', () => {
      syncPathfinding();
      // baritone 插件自己的 game 监听可能排在本监听之后才初始化 world/pathWorker；补一次。
      queueMicrotask(syncPathfinding);
    });
  }

  // 视觉：**等出生后**再动态加载。相机初始化第一行就读 `bot.entity.position`，
  // 在 wireBody 里提前构造会在 spawn 前失败（曾导致截图一直没生效）。
  let vision: VisionLike | null = null;
  let visionState: VisionState = 'loading';
  const setVisionState = (next: VisionState): void => {
    visionState = next;
    try {
      options.onVisionState?.(next);
    } catch {
      // 观测失败不影响视觉状态流转。
    }
  };

  function startVision(): void {
    if (visionState !== 'loading') return;
    const dir = `./bots/${options.botName ?? options.username}/screenshots`;
    // 一次加载分两段：先拿到“造解释器”的工厂（依赖加载失败落外层 catch），
    // 再在独立 try 里构造并登记相机（构造失败属于初始化失败，不能混成依赖不可用）。
    void Promise.resolve()
      .then(async (): Promise<() => Promise<VisionLike> | VisionLike> => {
        if (options.createVision != null) {
          const create = options.createVision;
          return () => create(bot, dir);
        }
        const { VisionInterpreter } = await import('./vision/vision_interpreter.ts');
        return () => new VisionInterpreter({ bot, dir }) as unknown as VisionLike;
      })
      .then(async (createVision) => {
        if (visionState !== 'loading') return;
        try {
          const interpreter = await createVision();
          const camera = interpreter.camera as {
            once?: (event: string, listener: () => void) => unknown;
          };
          vision = interpreter;
          camera.once?.('ready', () => {
            setVisionState('on');
            console.log(`[vision] 相机就绪：${dir}`);
          });
          camera.once?.('failed', () => {
            setVisionState('failed');
            vision = null;
            emit({
              type: 'system.error',
              kind: 'World',
              level: 3,
              text: '视觉初始化失败（视觉是强制依赖）：相机不可用',
            });
          });
        } catch (error: unknown) {
          vision = null;
          setVisionState('failed');
          emit({
            type: 'system.error',
            kind: 'World',
            level: 3,
            text: `视觉初始化失败（视觉是强制依赖）：${error instanceof Error ? error.message : String(error)}`,
          });
        }
      })
      .catch((error: unknown) => {
        vision = null;
        setVisionState('failed');
        emit({
          type: 'system.error',
          kind: 'World',
          level: 3,
          text: `视觉依赖不可用（视觉是强制依赖）：${error instanceof Error ? error.message : String(error)}`,
        });
      });
  }

  // 观察记录存储：快照与原语共享同一份——快照渲染前写入背包观察，
  // 模型槽位动作靠它守卫"操作的是不是模型最后被告知的内容"。
  const observations = new ObservationStore();
  // 统一威胁追踪器：快照/战斗/狩猎/拾取共用同一次扫描与宽限状态，不再各自重复扫描。
  const threatTracker = new ThreatTracker(bot);
  // 运行时武器上下文：重锤下落高度由 physicsTick 真实位置差跟踪（mineflayer 不暴露 fallDistance）；
  // 身体只走近战攻击，不投掷三叉戟，所以运行时上下文不提供 thrown。
  const fallDistanceTracker = new FallDistanceTracker();
  let lastThreatContext: EntityThreatContext | null = null;
  const refreshThreats = (radius = PERCEPTION_RADIUS): ThreatScan => {
    const scan = threatTracker.scanContext(radius);
    lastThreatContext = threatContextFromScan(scan);
    return scan;
  };
  const currentThreatContext = (): EntityThreatContext => {
    if (lastThreatContext == null) refreshThreats();
    return lastThreatContext as EntityThreatContext;
  };
  const sampleState = () =>
    snapshotFromBot(
      bot,
      options.goal(),
      options.action?.() ?? null,
      vision,
      currentThreatContext(),
      fallDistanceTracker.context(),
    );
  const snapshot = (): string => {
    const state = sampleState();
    observations.recordInv(state.backpack.items);
    return renderSnapshot(state, options.snapshotSections);
  };
  const primitives: Record<string, Primitive> = {
    ...makePrimitives(bot, { onGuard: noteGuard, observations, threatTracker }),
    ...(options.build == null
      ? {}
      : createBuildPrimitives(bot, {
          blueprintsRoot: options.build.blueprintsRoot,
          mcBuild: options.build.mcBuild,
          mc: () => options.build?.mcVersion?.() ?? (typeof bot.version === 'string' ? bot.version : null),
          ...(options.build.placeOps == null ? {} : { placeOps: options.build.placeOps }),
        })),
  };
  const runPrimitive = async (name: string, args: Record<string, unknown>, context: ActionContext): Promise<string> => {
    const primitive = primitives[name];
    return primitive == null ? `身体没有这个动作：${name}` : primitive(args, context);
  };

  // 脚本执行：脚本直接持有当前连接的真实 bot；动作名取已装配的原语（含建筑原语，
  // 不含 RunScript 自己），调用复用同一参数校验与原语入口，不另写一套动作实现。
  // 只读观测走快照采样与既有方块查找。
  const scriptHost: ScriptHost = {
    bot,
    actions: Object.keys(primitives),
    validateAction: (name, args) => {
      const declaration = TOOL_BY_NAME.get(name);
      if (declaration == null) return { ok: false, message: `身体没有这个动作：${name}` };
      const descriptions =
        typeof args.descriptions === 'string' && args.descriptions.trim() !== ''
          ? args.descriptions
          : `脚本内调用 ${name}`;
      const checked = checkArgs(declaration, { ...args, descriptions });
      if (!checked.ok) {
        return {
          ok: false,
          message: `参数不对：${checked.issues.map((issue) => `${issue.path} ${issue.message}`).join('；')}`,
        };
      }
      return { ok: true, args: checked.args };
    },
    invoke: (name, args, context) => runPrimitive(name, args, context),
    resume: async (name, args, context, checkpoint) => {
      const primitive = primitives[name];
      if (typeof primitive?.resume === 'function') return primitive.resume.call(primitive, args, context, checkpoint);
      return runPrimitive(name, args, context);
    },
    canResume: (name) => typeof primitives[name]?.resume === 'function',
    stop: async (name, _args, context, checkpoint) => {
      const primitive = primitives[name];
      if (typeof primitive?.stop !== 'function') return '';
      return primitive.stop.call(primitive, context, checkpoint);
    },
    observe: () => sampleState(),
    locateBlock: (name, radius) => {
      const key = stripNamespace(name);
      if (key === '') throw new Error('locateBlock 需要方块 id');
      if (!blockKnown(bot, key)) throw new Error(`没有叫 ${key} 的方块`);
      const block = findNearestBlock(bot, key, radius);
      if (block == null) return null;
      const pos = bot.entity?.position;
      let distance: number | null = null;
      if (pos != null) {
        const dx = block.position.x + 0.5 - pos.x;
        const dy = block.position.y + 0.5 - pos.y;
        const dz = block.position.z + 0.5 - pos.z;
        distance = Math.round(Math.hypot(dx, dy, dz) * 10) / 10;
      }
      return { name: key, x: block.position.x, y: block.position.y, z: block.position.z, distance };
    },
    reflexNames: REFLEXES.map((reflex) => reflex.name),
    overridableReflexes: REFLEXES.filter((reflex) => reflex.overridable === true).map((reflex) => reflex.name),
  };
  const { primitive: scriptPrimitive, shutdown: shutdownScript } = createScriptPrimitive(scriptHost);
  primitives.RunScript = scriptPrimitive;

  // 聊天路由（去文本匹配 A 阶段）：玩家话只从结构化 playerChat 包来；服务器回执只从
  // systemChat 包来（下面的 message 事件 system 位）。不再用 mineflayer 的 chat/whisper
  // 事件——它们是旧版正则链的产物（匹配 "<Steve> hello" 渲染文本），用户名来自正则
  // 捕获组，senderName 缺失时静默变 "undefined"。复读抑制 B12 已整条删除；点名检测随 addressed 残骸删除。
  const handlePlayerChat = (data: PlayerChatPacket): void => {
    const message = typeof data.plainMessage === 'string' ? data.plainMessage : '';
    if (message === '') return;
    const username = senderUsername(bot, data);
    if (username == null) {
      // 错误绝不悄悄溜走：username 两路都缺 = 协议形状变化或数据异常，说出来，不静默丢消息。
      console.warn(`[chat] playerChat 没有可解析的用户名（sender=${String(data.sender ?? '?')}），跳过这条消息`);
      return;
    }
    if (username === String(bot.username ?? options.username)) return;
    const whisper = data.targetName != null;
    const decision = classifyChat({ username, message, whisper });
    emit({
      type: 'player.chat',
      kind: 'User',
      level: decision.level,
      text: decision.text,
      payload: { username, message, whisper, expectReply: decision.expectReply },
    });
  };
  bot._client?.on?.('playerChat', handlePlayerChat);
  // 血量不再产事件（A1 已定）：快照 body 段每轮都给同一组数字（血量/饱食/战力），
  // 逐次事件没有时刻、没有原因，唯一损失的"两次请求之间掉血又回满"的历史已决定不保留。
  /**
   * 服务端公屏文本（minecraft-protocol 转发的一切 chat/systemChat）原样注入。
   *
   * 不再从措辞里猜死因：死亡播报只是另一条公屏文本，模型自己读。
   * 玩家说话仍走 playerChat 包 → player.chat（唯一 User 来源），这里只收系统文本，
   * 否则同一句话会进两次上下文。position 是 mineflayer 的 'chat' / 'system' / 'game_info'。
   */
  bot.on('message', (message: unknown, position?: string) => {
    if (position !== 'system') return;
    const text = typeof (message as { toString?: () => string })?.toString === 'function' ? String(message) : '';
    if (text === '') return;
    emit({ type: 'chat.system', kind: 'World', level: 2, text: `[公屏] ${text}`, payload: { position, text } });
  });
  /** 最近一次死亡的位置与维度：重生时一起告诉模型。死因不在这里，在上面的公屏文本里。 */
  let lastDeath: { x: number | null; y: number | null; z: number | null; dimension: string | null } | null = null;
  bot.on('death', () => {
    // baritone 不会因死亡自动取消寻路：立即清路径/目标/输入（Runner 同步取消在飞动作）。
    nav.stop();
    const pos = finitePosition(bot.entity?.position);
    lastDeath = {
      x: pos == null ? null : Math.floor(pos.x),
      y: pos == null ? null : Math.floor(pos.y),
      z: pos == null ? null : Math.floor(pos.z),
      dimension: typeof bot.game?.dimension === 'string' ? bot.game.dimension : null,
    };
    // 死亡瞬间身体不可用：打断在飞的动作/请求 + 记录，**不唤醒**。
    // 坐标与维度由这条消息单源携带（它落 transcript，重生唤醒时模型仍看得到）；
    // 重生 L3 只负责唤醒——重复坐标=0 信息量。
    const where =
      lastDeath.x == null || lastDeath.y == null || lastDeath.z == null
        ? '掉落物位置未知'
        : `掉落物在 (${lastDeath.x},${lastDeath.y},${lastDeath.z})`;
    emit({
      type: 'self.death',
      kind: 'World',
      level: 5,
      text: `你死了，${where}（${dimensionName(lastDeath.dimension)}）`,
      payload: { x: lastDeath.x, y: lastDeath.y, z: lastDeath.z, dimension: lastDeath.dimension },
    });
  });
  let firstSpawnSeen = false;
  let lastSpawnDimension: string | null = null;
  bot.on('spawn', () => {
    // 首次出生由 onSpawn 处理；重生/维度切换的 spawn 也同步一次寻路就绪（幂等）。
    syncPathfinding();
    const current = typeof bot.game?.dimension === 'string' ? bot.game.dimension : null;
    // 首次出生不是"重生"；先记基线，不发事件。
    if (!firstSpawnSeen) {
      firstSpawnSeen = true;
      lastSpawnDimension = current;
      return;
    }
    // 死亡后重生：优先于维度比较（死亡时 dimension 可能已经切换）。
    if (lastDeath != null) {
      const died = lastDeath;
      lastDeath = null;
      lastSpawnDimension = current;
      emit({
        type: 'self.respawn',
        kind: 'World',
        level: 3,
        text: '重生了',
        payload: { dimension: current, death: died },
      });
      return;
    }
    // 传送门切换维度：mineflayer 先更新 game.dimension，再触发 spawn。
    if (current !== lastSpawnDimension) {
      const from = lastSpawnDimension;
      lastSpawnDimension = current;
      const pos = finitePosition(bot.entity?.position);
      const at =
        pos == null ? '，坐标读不到' : `，坐标 (${Math.floor(pos.x)}, ${Math.floor(pos.y)}, ${Math.floor(pos.z)})`;
      emit({
        type: 'self.dimension',
        kind: 'World',
        level: 3,
        text: `你到了${dimensionName(current)}（从${dimensionName(from)}）${at}`,
        payload: { from, to: current },
      });
      return;
    }
    lastSpawnDimension = current;
  });
  // 被踢/出错时身体已经不可用：打断在飞的动作和请求，但**不唤醒模型**——
  // 重连成功会发 L3，那才是能做事的时候。
  bot.on('kicked', (reason: unknown) => {
    nav.stop();
    emit({
      type: 'system.kicked',
      kind: 'World',
      level: 5,
      text: `被踢下线：${typeof reason === 'string' ? reason : JSON.stringify(reason)}`,
    });
  });
  // EventEmitter 的 error 不接会直接抛出去杀进程。只记录不唤醒：客户端错误模型无从处置。
  bot.on('error', (error: unknown) => {
    emit({
      type: 'system.error',
      kind: 'World',
      level: 2,
      text: `客户端出错：${error instanceof Error ? error.message : String(error)}`,
    });
  });

  /** 血量/饱食的模型可见渲染：未知显示 ?，不猜满值。 */
  const statText = (value: number | null): string => (value == null ? '?' : String(Math.round(value)));

  /** 自身战斗状态：血量读不到返回 null——调用方跳过战斗评估，不按满血兜底。 */
  const combatSelf = (): CombatSelf | null => {
    const health = readHealth(bot);
    if (health == null) return null;
    const slots: unknown[] = Array.isArray(bot.inventory?.slots) ? bot.inventory.slots : [];
    return readCombatSelf({
      health,
      heldItem: bot.heldItem ?? null,
      armorItems: slots.slice(5, 9),
      weaponContext: fallDistanceTracker.context(),
      effectsEntity: bot.entity,
      registry: bot.registry,
    });
  };

  /** 出生/重连窗口里 entity 可能尚未出现；自己的水层读不到返回 null（未知，不当作干燥）。 */
  const selfInWater = (): boolean | null => {
    const position = finitePosition(bot.entity?.position);
    if (position == null) return null;
    return inWaterState(bot, bot.entity, position);
  };
  /** 战斗/狩猎同层目标过滤：自身或目标水状态未知时都不归类为同层干燥/潮湿。 */
  const targetInSameWaterLayer = (target: MobSighting, wet: boolean | null): boolean =>
    wet !== null && target.inWater !== null && target.inWater === wet;

  // 每秒扫一次；状态表达全部交给条件监测器（成对 enter/exit），身体侧不再有节流锁存。
  const DROP_PICKUP_MS = 5000;
  /**
   * 自动拾取反射的调用方显式策略参数（拾取核心不藏默认值）：扫描半径、扫描间隔与拾取预算。
   * 不设反射级硬上限/无进展静默计时；停止只靠 context.signal（Stop/抢占/死亡/断线）与预算参数。
   */
  const PICKUP_RADIUS = 8;
  const PICKUP_INTERVAL_MS = 1_500;
  const PICKUP_TIMEOUT_MS = 12_000;
  /** 战斗/狩猎反射收尾的局部拾取显式参数（半径 12 格、预算 5 秒、最多 8 件）。 */
  const combatDropPickup = {
    radius: 12,
    budgetMs: DROP_PICKUP_MS,
    maxItems: 8,
    range: 0.8,
    waitMs: 800,
    gotoTimeoutMs: 8_000,
  };
  /** 自动战斗开关：false 时 KillAura 与危险判定都不做；手动 attack 工具仍可用。 */
  const combatEnabled = options.combat !== false;
  /** 战斗反射在跑时不再做扫描判定——裁决权在跑着的执行体手里。 */
  let combatReflexRunning = false;
  /** 狩猎反射在跑时 scanHunt 不重复预检（路线复核由执行体用同一份位置缓存做）。 */
  let huntReflexRunning = false;
  /**
   * 危险脱离的时间回差：连续这么多次扫描都不判 flee 才发 exit。
   *
   * "危险"会抖（怪走两步又回来），抖动不能重复发 enter 或唤醒模型；同一次危险
   * 不需要第二个 enter——回差由条件监测器统一持有，身体侧不再有布尔锁存。
   */
  const DANGER_CLEAR_SCANS = 30;

  /**
   * 目标战力：整体或其任一攻击方式标 known=false 时数值含占位估算，不能当真实战力展示/排序；
   * 返回 null 表示战力未知，调用方必须显示“战力未知”而不是占位数字。
   */
  const targetPower = (target: MobSighting): number | null => {
    if (target.known === false) return null;
    if (Array.isArray(target.attacks) && target.attacks.some((attack) => attack.known === false)) return null;
    return mobPower(target);
  };
  /** 目标排序：未知战力置前（更保守），已知按战力从高到低，同分按距离。 */
  const compareTargets = (a: MobSighting, b: MobSighting): number => {
    const pa = targetPower(a);
    const pb = targetPower(b);
    if (pa == null && pb != null) return -1;
    if (pa != null && pb == null) return 1;
    if (pa != null && pb != null && pa !== pb) return pb - pa;
    return a.distance - b.distance;
  };
  const targetPowerText = (target: MobSighting): string => {
    const power = targetPower(target);
    return power == null ? '战力未知' : String(power);
  };

  /** 按威胁从高到低列出目标，给模型看的“敌方战力”顺序；未知战力不显示占位数字。 */
  const orderText = (targets: readonly MobSighting[]): string =>
    [...targets]
      .sort(compareTargets)
      .map((target) => `${target.name}(${targetPowerText(target)})`)
      .join('、');

  /** 危险 enter 的正文：裁决理由 + 双方战力。进行时文案已删——撤退由 flee 成对表达（B2）。 */
  const dangerText = (
    self: CombatSelf,
    hostiles: readonly MobSighting[],
    plan: ReturnType<typeof assessCombat>,
  ): string => `危险：${plan.reason}；我战力 ${combatPower(self)}，敌方 ${orderText(hostiles)}。`;

  /**
   * danger 是状态条件：扫描判定落进观测格，监测器采样时成对发 enter/exit。
   * enter/exit 都是 L2（只记录）：逃跑由反射处理，不唤醒模型；回差 30 次扫描。
   */
  interface DangerData {
    self: CombatSelf;
    hostiles: readonly MobSighting[];
    plan: ReturnType<typeof assessCombat>;
  }
  let dangerObs: StateObservation = { key: 'danger', active: false };
  conditions.add({
    name: 'danger',
    mode: 'state',
    clearSamples: DANGER_CLEAR_SCANS,
    evaluate: () => [dangerObs],
    enter: (obs) => {
      const data = obs.data as DangerData | undefined;
      if (data == null) return { level: 2, text: '危险：附近出现了打不过的目标。' };
      return {
        level: 2,
        text: dangerText(data.self, data.hostiles, data.plan),
        payload: { action: 'flee', ttk: data.plan.ttk, ttd: data.plan.ttd },
      };
    },
    exit: () => ({ level: 2, text: '危险解除：附近没有判定为打不过的目标。' }),
  });

  /**
   * player.near 是状态条件（A5/0.8-04）：半径 24、回差 8 格——
   * 进入 ≤24 发 enter（L3，叫醒看是谁来了）；(24,32] 迟滞带内不翻转；
   * 离开感知半径（>32）发 exit（L2，只记录）。每个玩家一对，key=`player:<username>`。
   * 数据源与快照是同一份实体采样（sampleNearbyPlayers），随 scan 每秒采一次，
   * 不另读 `bot.players`（同一件事不留两套真源）。
   */
  const PLAYER_NEAR_RADIUS = 24;
  const playerNameOf = (key: string): string => key.slice('player:'.length);
  conditions.add({
    name: 'player.near',
    mode: 'state',
    evaluate: ({ isActive }) =>
      sampleNearbyPlayers(bot).map((player) => ({
        key: `player:${player.name}`,
        active: isActive(`player:${player.name}`)
          ? player.distance <= PERCEPTION_RADIUS
          : player.distance <= PLAYER_NEAR_RADIUS,
        data: player,
      })),
    enter: (obs) => {
      const player = obs.data as { name: string; distance: number };
      return {
        level: 3,
        text: `玩家 ${player.name} 靠近（${player.distance} 格）`,
        payload: { name: player.name, distance: player.distance },
      };
    },
    exit: (obs) => {
      // exit 时玩家已离开感知半径，距离只确定 >32——不编具体数字。
      const name = playerNameOf(obs.key);
      return { level: 2, text: `玩家 ${name} 离开（超过 ${PERCEPTION_RADIUS} 格）。`, payload: { name } };
    },
  });

  /** 危险判定落地：更新观测格并立刻采样——提醒在判定的那一刻发，不等下一轮扫描。 */
  const noteDanger = (
    self: CombatSelf,
    hostiles: readonly MobSighting[],
    plan: ReturnType<typeof assessCombat>,
  ): void => {
    dangerObs = { key: 'danger', active: true, data: { self, hostiles, plan } };
    conditions.sample();
  };

  /**
   * combat/flee 是活动条件：**检测器 `begin`、执行体 `finally` `end`**，一轮执行一对。
   * begin 幂等——条件持续期间不重复武装；执行体收尾后下一轮扫描重新触发。
   * 更高优先级反射占着身体时，`canStartReflex` 在 begin 前直接拒绝，不进入条件。
   */
  conditions.add({
    name: COMBAT_REFLEX,
    mode: 'activity',
    enter: (data) => {
      const d = data as { reason: string; selfPower: number; targets: string; action: string };
      return {
        level: 5,
        silent: true,
        text: `战斗接管：${d.reason}；我战力 ${d.selfPower}，目标 ${d.targets}`,
        payload: { action: d.action },
      };
    },
    exit: () => ({ level: 5, silent: true, text: '战斗结束。', payload: {} }),
  });
  conditions.add({
    name: FLEE_REFLEX,
    mode: 'activity',
    enter: (data) => {
      const d = data as { reason: string };
      return { level: 5, silent: true, text: `开撤：${d.reason}`, payload: {} };
    },
    exit: (data) => {
      const d = data as { outcome?: RetreatOutcome } | undefined;
      if (d?.outcome === 'no-way') {
        // 找不到路线不是安全：唤醒模型，让它决定挖通道/垫脚/战斗/换位置。
        return {
          level: 3,
          text: '撤退失败：找不到可行的安全撤退路线，威胁仍在。',
          payload: { outcome: 'no-way' },
        };
      }
      if (d?.outcome === 'unknown') {
        return {
          level: 3,
          text: '撤退中止：威胁状态未知，无法确认安全。',
          payload: { outcome: 'unknown' },
        };
      }
      if (d?.outcome === 'aborted') {
        return { level: 5, silent: true, text: '撤退中止（未确认安全）。', payload: { outcome: 'aborted' } };
      }
      if (d?.outcome === 'safe') {
        return { level: 5, silent: true, text: '撤退结束：身体已安全。', payload: { outcome: 'safe' } };
      }
      return { level: 5, silent: true, text: '撤退结束。', payload: {} };
    },
  });
  /**
   * eat 是活动条件（A2）：enter/exit 都静默——平时维护饱食度，不应无条件打断模型；
   * 记录照常写上下文。执行体一次循环吃到饱食满 20、没食物或饱食读不到即停（0.6-2）。
   * 血量/饱食读不到时文案显示 ?，不猜满值。
   */
  conditions.add({
    name: EAT_REFLEX,
    mode: 'activity',
    enter: (data) => {
      const d = data as { health: number | null; food: number | null; item: string };
      return {
        level: 5,
        silent: true,
        text: `进食：血 ${statText(d.health)}、饱食 ${statText(d.food)}，背包有 ${d.item}`,
        payload: {},
      };
    },
    exit: (data) => {
      // 执行体 finally 总会带收尾读数；无数据的直接调用只报结束。
      const d = data as { health: number | null; food: number | null } | undefined;
      return {
        level: 5,
        silent: true,
        text: d == null ? '进食结束。' : `进食结束：血 ${statText(d.health)}、饱食 ${statText(d.food)}。`,
        payload: {},
      };
    },
  });

  /**
   * hunt 是活动条件（狩猎补给）：enter/exit 均静默 L5，风格与 combat 一致。
   * 只在威胁集合为空且存在通过狩猎准入（干燥目标 + 受限路线）的同层食物时武装；
   * 被更高优先级占用时在 begin 前直接拒绝。
   */
  conditions.add({
    name: HUNT_REFLEX,
    mode: 'activity',
    enter: (data) => {
      const d = data as { targets: string };
      return {
        level: 5,
        silent: true,
        text: `狩猎接管：食物目标 ${d.targets}`,
        payload: {},
      };
    },
    exit: () => ({ level: 5, silent: true, text: '狩猎结束。', payload: {} }),
  });

  /**
   * pickup 是活动条件：enter/exit 均静默 L5。执行体 finally 发 end——
   * "附近无威胁 + 有掉落"与"身体正在捡"从此分开表达；被更高优先级占用时在 begin 前直接拒绝。
   */
  conditions.add({
    name: PICKUP_REFLEX,
    mode: 'activity',
    enter: (data) => {
      const d = data as { count: number };
      return {
        level: 5,
        silent: true,
        text: `自动拾取接管：附近 ${d.count} 件掉落物`,
        payload: {},
      };
    },
    exit: () => ({ level: 5, silent: true, text: '拾取结束。', payload: {} }),
  });
  /**
   * mlg 是活动条件，节拍在 tick：检测器（checkFalling）在 `physicsTick` 里 begin——
   * 摔死窗口远小于 1 秒，压进秒级循环会漏。着地/方案失效/abort 都走 end（幂等）。
   */
  conditions.add({
    name: MLG_REFLEX,
    mode: 'activity',
    enter: (data) => {
      const d = data as { item: string };
      return { level: 5, silent: true, text: `高空坠落：用 ${d.item} 落地`, payload: {} };
    },
    exit: () => ({ level: 5, silent: true, text: '落地水结束。', payload: {} }),
  });

  /** 威胁集合的稳定签名：怪 id + 取整坐标。局面变了才允许无路失败后重新尝试。 */
  const threatKeyOf = (hostiles: readonly MobSighting[]): string =>
    [...hostiles]
      .sort((a, b) => a.id - b.id)
      .map(
        (mob) => `${mob.id}:${Math.round(mob.position.x)},${Math.round(mob.position.y)},${Math.round(mob.position.z)}`,
      )
      .join('|');

  const selfPositionKey = (): string => {
    const p = bot.entity?.position;
    return p == null ? '' : `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
  };

  const FLEE_NO_WAY_RETRY_MS = 15_000;
  /** 无路可走的退避：同一威胁、同一位置、15 秒内不反复触发注定失败的撤退。 */
  let fleeNoWay: { threatKey: string; posKey: string; until: number } | null = null;

  /** 判到打不过的公共路径（A3）：危险判定落地 + 武装撤退反射；扫描与 KillAura 中途都用它。 */
  const signalFlee = (
    self: CombatSelf,
    hostiles: readonly MobSighting[],
    plan: ReturnType<typeof assessCombat>,
  ): void => {
    noteDanger(self, hostiles, plan);
    if (fleeNoWay != null) {
      const sameThreat = threatKeyOf(hostiles) === fleeNoWay.threatKey;
      const samePos = selfPositionKey() === fleeNoWay.posKey;
      if (Date.now() < fleeNoWay.until && sameThreat && samePos) return;
      fleeNoWay = null;
    }
    conditions.begin(FLEE_REFLEX, { reason: plan.reason });
  };

  /**
   * 撤退执行：交给独立的安全撤退模块——每轮重新扫描能锁定/已锁定仇恨的目标，
   * 全局按安全间距排序真实可站立干点、逐个精确节点受控行走，直到所有威胁都超出
   * 各自安全距离（或明确无路/被抢占）。威胁集合走 ThreatTracker（视线丢失按原版
   * 60 tick 宽限，无固定半径截断）；跟踪的威胁只要仍在威胁集合或未超出各自安全
   * 距离（安全距离未知按未超出）就保留，避免怪暂时脱锁/隔墙就提前判安全；期间
   * 新锁定仇恨的怪加入同一趟撤退。
   */
  const fleeFromDanger = async (signal: AbortSignal): Promise<RetreatOutcome> => {
    if (!canAutoPathfind()) return 'no-way';
    const tracked = new Set<number>();
    let threatsKnown = false;
    const deps: RetreatDeps = {
      selfPosition: () => {
        const position = bot.entity?.position;
        return position == null ? null : { x: position.x, y: position.y, z: position.z };
      },
      hostiles: () => {
        const scan = refreshThreats(Number.POSITIVE_INFINITY);
        threatsKnown = scan.known;
        const threatIds = new Set(scan.threats.map((threat) => threat.id));
        for (const id of threatIds) tracked.add(id);
        return scan.candidates
          .filter((mob) => mob.kind !== 'food' && tracked.has(mob.id))
          .filter((mob) => {
            // 保留规则：仍在威胁集合，或未超出各自安全距离（安全距离未知按未超出）。
            if (threatIds.has(mob.id)) return true;
            const safe = safeDistanceFor(mob.name, mob);
            return safe == null || mob.distance <= safe;
          })
          .map((mob) => ({
            name: mob.name,
            position: { x: mob.position.x, y: mob.position.y, z: mob.position.z },
            entity: mob,
          }));
      },
      threatsKnown: () => threatsKnown,
      blockAt: (x, y, z) => {
        try {
          return bot.blockAt(new Vec3(x, y, z), false);
        } catch {
          // 区块不可读按不可用干点处理：绝不把未知方块当成可站立干点。
          return null;
        }
      },
      walker: createRetreatWalker(bot),
      ...(options.onRetreat == null ? {} : { observe: options.onRetreat }),
    };
    const outcome = await runSafeRetreat(deps, signal);
    if (outcome === 'safe') {
      fleeNoWay = null;
    } else if (outcome !== 'aborted') {
      // no-way / unknown 都不能确认安全：同一威胁/位置短退避，避免每秒重复唤醒模型。
      const hostiles = refreshThreats(Number.POSITIVE_INFINITY).threats;
      fleeNoWay = {
        threatKey: threatKeyOf(hostiles),
        posKey: selfPositionKey(),
        until: Date.now() + FLEE_NO_WAY_RETRY_MS,
      };
    }
    return outcome;
  };

  /** 狩猎路线预检入口：扫描、执行体与动态复核共用同一个 probe。 */
  const probeHuntPath = (
    target: MobSighting,
    signal?: AbortSignal,
    isCancelled?: () => boolean,
  ): Promise<HuntPathResult> => nav.planHuntPath(target.position, signal, isCancelled);

  /**
   * 被放弃的狩猎目标：按 id + 取整坐标记住，同位置不再攻击。
   * 记录跨扫描与狩猎轮次保留（进食抢占恢复后也不重打）；位置变化（取整坐标不同）
   * 或下一轮扫描里已经看不到它（死亡/走远/卸载）时清除，允许重新评估。
   */
  const abandonedHuntTargets = new Map<number, { x: number; y: number; z: number }>();
  const roundedPosition = (position: { x: number; y: number; z: number }): { x: number; y: number; z: number } => ({
    x: Math.round(position.x),
    y: Math.round(position.y),
    z: Math.round(position.z),
  });
  const sameRoundedPosition = (
    a: { x: number; y: number; z: number },
    b: { x: number; y: number; z: number },
  ): boolean => a.x === b.x && a.y === b.y && a.z === b.z;
  const abandonHuntTarget = (id: number, position: { x: number; y: number; z: number }): void => {
    abandonedHuntTargets.set(id, roundedPosition(position));
  };
  const isAbandonedHuntTarget = (target: MobSighting): boolean => {
    const record = abandonedHuntTargets.get(target.id);
    if (record == null) return false;
    if (!sameRoundedPosition(record, roundedPosition(target.position))) {
      abandonedHuntTargets.delete(target.id);
      return false;
    }
    return true;
  };
  const pruneAbandonedHuntTargets = (sightings: readonly MobSighting[]): void => {
    if (abandonedHuntTargets.size === 0) return;
    const positions = new Map(sightings.map((target) => [target.id, target.position]));
    for (const [id, record] of abandonedHuntTargets) {
      const position = positions.get(id);
      if (position == null || !sameRoundedPosition(record, roundedPosition(position))) {
        abandonedHuntTargets.delete(id);
      }
    }
  };
  /** 当前实体表里的存活目标；已消失/失效/坐标读不到/血量归零（尸体尚未移除）都不算可打。 */
  const liveHuntEntity = (id: number): any | null => {
    const raw = (bot.entities as Record<string, any> | undefined)?.[String(id)];
    if (raw == null) return null;
    if (raw.isValid === false || raw.dead === true || raw.isAlive === false) return null;
    if (finitePosition(raw.position) == null) return null;
    const health = Number(raw.health);
    if (Number.isFinite(health) && health <= 0) return null;
    return raw;
  };
  /**
   * 用真实实体位置与水状态刷新狩猎候选视图：目标暂时离开 16 格候选扫描窗时
   * 仍按真实实体复核（位置/水状态/路线），不把扫描候选缺失当成消失。
   */
  const liveHuntSighting = (base: MobSighting, raw: any): MobSighting | null => {
    const position = finitePosition(raw.position);
    const selfPosition = finitePosition(bot.entity?.position);
    if (position == null || selfPosition == null) return null;
    const name = typeof raw.name === 'string' && raw.name !== '' ? raw.name : base.name;
    return {
      ...base,
      id: typeof raw.id === 'number' ? raw.id : base.id,
      name,
      distance: dist3(position.x, position.y, position.z, selfPosition.x, selfPosition.y, selfPosition.z),
      position,
      inWater: inWaterState(bot, raw, position),
    };
  };

  /**
   * 每秒一次战斗扫描：只求威胁集合——有威胁按战斗评估判战斗/逃跑，战斗目标只来自
   * 完整威胁集合（不回退到固定半径列表）。血量读不到时整体跳过评估：不武装战斗、
   * 不发危险/安全结论、不按满血兜底。狩猎武装在 scanHunt——战斗扫描不再寻找食物。
   */
  const scanCombat = (scan: ThreatScan): void => {
    if (!combatEnabled || combatReflexRunning) return;
    if (!canAutoPathfind()) return; // 寻路不可用：不武装依赖寻路配置的自动战斗/逃跑
    if (bot.entity == null) return; // 还没出生：没有坐标就没法算战斗
    const self = combatSelf();
    if (self == null) return; // 血量未知：跳过战斗评估，不武装也不发结论。
    // 威胁 = 统一威胁集合（含原版宽限，不是固定半径）。扫描未知只抑制“安全/零威胁”
    // 结论（不清危险、不武装非紧急活动），已知威胁仍照常评估战斗/逃跑。
    const threats = scan.threats;
    if (threats.length === 0) {
      if (!scan.known) return;
      dangerObs = { key: 'danger', active: false };
      return;
    }
    const plan = assessCombat(self, threats);
    // 打不过：与 KillAura 中途判 flee 走同一条路径（A3）——危险判定落地 + 武装撤退。
    if (plan.action === 'flee') {
      signalFlee(self, threats, plan);
      return;
    }
    // 打得过：战斗目标只来自完整威胁集合（敌对、同层）。**只打和自己同一层（水/陆）的目标**：
    // 岸上别下水追鱼/溺尸，水里也别去够岸上的怪——否则模型走在河边时身体会被抢去追
    // 水里的目标，在水里耽误撤离。食物动物归狩猎，战斗不碰；任一水状态未知都跳过。
    const wet = selfInWater();
    const engagedHostiles = threats.filter((target) => target.kind !== 'food' && targetInSameWaterLayer(target, wet));
    if (engagedHostiles.length === 0) {
      // 未知扫描下没有任何可行动目标：不能顺手把已有危险清掉（不清危险、不下安全结论）。
      if (scan.known) dangerObs = { key: 'danger', active: false };
      return;
    }
    // 有同层目标可打：照常武装战斗反射；扫描未知时不清危险（只抑制安全/零威胁结论）。
    if (scan.known) dangerObs = { key: 'danger', active: false };
    // begin 幂等：战斗反射在跑时不重复武装；一轮执行结束（exit）后下一轮扫描重新武装。
    conditions.begin(COMBAT_REFLEX, {
      // reason 只带事实：“见啥打啥”类行为描述是执行体自己的事，写进事件纯属白烧。
      reason: plan.reason,
      selfPower: combatPower(self),
      targets: orderText(engagedHostiles),
      action: plan.action,
    });
  };

  /** 当前身体是否被模型动作或反射占用（与 scanPickup 的“空闲”判定同一口径）。 */
  const bodyBusy = (): boolean => {
    const current = options.action?.() ?? null;
    return current != null && current !== '空闲';
  };

  /**
   * 每秒一次狩猎扫描：威胁集合为空时才武装（狩猎是无威胁时的补给活动，出现威胁即让位）；
   * 候选过统一狩猎准入（候选层 + 受限路线预检），不合格跳过。战斗扫描不再寻找食物。
   * 路线预检异步跨片且按位置缓存：身体忙碌（含 HUNT_REFLEX 运行）时不再发起探测；
   * 同一轮扫描只保留一份在飞探测，结果回来前局面变了就不武装过期目标。
   */
  let huntScanPromise: Promise<void> | null = null;
  let huntPreflightAbort: AbortController | null = null;
  const activeHuntPositions = (scan: ThreatScan): Array<{ x: number; y: number; z: number }> => {
    const positions: Array<{ x: number; y: number; z: number }> = [];
    for (const target of scan.candidates) {
      if (target.kind !== 'food') continue;
      if (liveHuntEntity(target.id) == null) continue;
      positions.push(target.position);
    }
    return positions;
  };
  const probeHuntPathForScan = (controller: AbortController): HuntPathProbe => {
    const cancelled = (signal?: AbortSignal): boolean =>
      bodyClosed || bodyBusy() || controller.signal.aborted || signal?.aborted === true;
    return (target, signal) => {
      if (cancelled(signal)) {
        controller.abort();
        return Promise.resolve({ status: 'cancelled' as const, path: [] });
      }
      return probeHuntPath(
        target,
        signal ?? controller.signal,
        () => bodyClosed || bodyBusy() || controller.signal.aborted,
      ).then((result) => {
        if (cancelled(signal)) {
          controller.abort();
          return { status: 'cancelled' as const, path: [] };
        }
        return result;
      });
    };
  };
  /**
   * 狩猎候选统一过滤：16 格内、同层（水/陆）、实体仍存在、未被放弃；调用方再走统一狩猎准入。
   * 扫描武装与追猎执行体共用这一入口。
   */
  const huntCandidates = (scan: ThreatScan, wet: boolean | null = selfInWater()): MobSighting[] => {
    const sightings = scan.candidates.filter((target) => target.distance <= 16);
    pruneAbandonedHuntTargets(sightings);
    return sightings.filter(
      (target) =>
        targetInSameWaterLayer(target, wet) && liveHuntEntity(target.id) != null && !isAbandonedHuntTarget(target),
    );
  };
  const scanHunt = (scan: ThreatScan): Promise<void> => {
    if (bodyClosed) return Promise.resolve();
    if (huntReflexRunning) return Promise.resolve(); // 追猎中由执行体复核/回收当前目标缓存
    // 路线缓存随扫描生命周期回收：只保留本轮仍在场的食物候选目标位置（不设条数上限）。
    nav.pruneHuntPaths(activeHuntPositions(scan));
    if (!combatEnabled || combatReflexRunning) {
      huntPreflightAbort?.abort();
      return Promise.resolve(); // 与战斗同一开关：combat:false 时也不狩猎（既有契约）。
    }
    if (!canAutoPathfind() || bot.entity == null || bodyBusy()) {
      huntPreflightAbort?.abort();
      return Promise.resolve(); // 寻路不可用/身体被占用：中止剩余与进行中预检（取消不写缓存）
    }
    if (!scan.known || scan.threats.length > 0) {
      huntPreflightAbort?.abort();
      return Promise.resolve();
    }
    if (huntScanPromise != null) return huntScanPromise;
    const foodCandidates = huntCandidates(scan);
    if (foodCandidates.length === 0) return Promise.resolve();
    const controller = new AbortController();
    huntPreflightAbort = controller;
    const forwardScanAbort = (): void => controller.abort();
    if (scanAbort.signal.aborted) controller.abort();
    else scanAbort.signal.addEventListener('abort', forwardScanAbort, { once: true });
    const pending = (async (): Promise<void> => {
      try {
        const foodTargets = await huntTargets(bot, foodCandidates, probeHuntPathForScan(controller), controller.signal);
        if (bodyClosed || controller.signal.aborted) return;
        if (!combatEnabled || combatReflexRunning || huntReflexRunning) return;
        if (!canAutoPathfind() || bot.entity == null || bodyBusy()) return;
        // 预检可能跨多片：用新鲜共享扫描复核威胁与目标位置，不用过期结果开局。
        const currentScan = refreshThreats();
        if (!currentScan.known || currentScan.threats.length > 0) return;
        if (foodTargets.length === 0) return;
        const wet = selfInWater();
        const currentById = new Map(huntCandidates(currentScan, wet).map((sighting) => [sighting.id, sighting]));
        const stillValid = foodTargets.filter((target) => {
          const current = currentById.get(target.id);
          return current != null && sameRoundedPosition(current.position, target.position) && isHuntCandidate(current);
        });
        if (stillValid.length === 0) return;
        conditions.begin(HUNT_REFLEX, { targets: orderText(stillValid) });
      } finally {
        scanAbort.signal.removeEventListener('abort', forwardScanAbort);
        if (huntPreflightAbort === controller) huntPreflightAbort = null;
        huntScanPromise = null;
      }
    })();
    huntScanPromise = pending;
    return pending;
  };

  /** 背包里第一件自动进食候选；没有就 null。 */
  const findFood = (): { slot: number; name: string } | null => {
    const food = inventoryItems(bot).find((item: any) => isAutoEatFood(item.name));
    return food == null ? null : { slot: food.slot, name: food.name };
  };

  /**
   * 启动进食的判定：饱食低于自然回血门槛（18）就开始吃；执行体接管后继续吃到满 20 才停。
   * 回血门槛负责“什么时候启动”，满饱食负责让这一顿拿到饱和度和快速回血；不再等低血或饿到 6。
   * 饱食读不到返回 null（未知）：跳过进食判定，不默认满饱食。
   */
  const isHungry = (): boolean | null => {
    const food = readFood(bot);
    return food == null ? null : food < REGEN_FOOD_MIN;
  };

  /** 吃饱判定：吃到满 20 才停，不在 18–19（只够慢速回血）的位置停。饱食读不到返回 null：未知不当吃饱。 */
  const isFull = (): boolean | null => {
    const food = readFood(bot);
    return food == null ? null : food >= FULL_FOOD;
  };

  /** 饱食低于自然回血门槛且背包有可食用物品时，武装静默进食条件。饱食未知时不武装。 */
  const scanEat = (): void => {
    if (isHungry() !== true) return; // 未知或不饿：不武装。
    const item = findFood();
    if (item == null) return;
    conditions.begin(EAT_REFLEX, {
      health: readHealth(bot),
      food: readFood(bot),
      item: item.name,
    });
  };

  /* ── 全局自动拾取：身体空闲 + 附近无威胁时，自己走过去捡掉落物 ── */
  let lastPickupAt = 0;
  /**
   * 自动拾取的失败记忆（状态驱动，不设时间/次数上限）：
   * 记录上一轮尝试失败后仍留在原处的掉落物身份（实体 id/对象身份 + 取整坐标）以及局部方块探针。
   * 扫描只考虑不在失败集合里的掉落物：不可达/液体中的掉落物不会每个扫描节拍重复武装反射；
   * 实体消失、换 id（对象更换）、位置变化或所在方块变化后记忆自然清理并允许重试。
   */
  interface PickupFailureRecord {
    entity: object;
    probe: string | null;
  }
  const pickupFailures = new Map<string, PickupFailureRecord>();
  const pickupEntityTokens = new WeakMap<object, number>();
  let nextPickupEntityToken = 1;
  const pickupEntityToken = (entity: any): string => {
    if (entity == null || typeof entity !== 'object') return 'unknown';
    if (entity.id != null) return `id:${String(entity.id)}`;
    let token = pickupEntityTokens.get(entity);
    if (token == null) {
      token = nextPickupEntityToken;
      nextPickupEntityToken += 1;
      pickupEntityTokens.set(entity, token);
    }
    return `obj:${token}`;
  };
  const pickupDropKey = (entity: any, position: { x: number; y: number; z: number }): string =>
    `${pickupEntityToken(entity)}@${Math.round(position.x)},${Math.round(position.y)},${Math.round(position.z)}`;
  const pickupBlockProbe = (position: { x: number; y: number; z: number }): string | null => {
    try {
      if (typeof bot.blockAt !== 'function') return null;
      const x = Math.floor(position.x);
      const y = Math.floor(position.y);
      const z = Math.floor(position.z);
      const blockName = (yy: number): string => {
        const block = bot.blockAt(new Vec3(x, yy, z));
        return block == null ? '?' : stripNamespace((block as { name?: unknown }).name) || '?';
      };
      return `${blockName(y)}|${blockName(y - 1)}`;
    } catch {
      // 方块读不到时不把探针当变化依据（仅保留实体身份/位置约束）。
      return null;
    }
  };
  const prunePickupFailures = (drops: ReturnType<typeof nearbyDrops>): void => {
    if (pickupFailures.size === 0) return;
    const current = new Map<string, { entity: any; position: { x: number; y: number; z: number } }>();
    for (const drop of drops) current.set(pickupDropKey(drop.entity, drop.position), drop);
    for (const [key, record] of pickupFailures) {
      const present = current.get(key);
      if (present == null || present.entity !== record.entity) {
        pickupFailures.delete(key);
        continue;
      }
      if (record.probe != null) {
        const probe = pickupBlockProbe(present.position);
        if (probe != null && probe !== record.probe) pickupFailures.delete(key);
      }
    }
  };
  const recordPickupFailures = (entities: readonly unknown[]): void => {
    if (entities.length === 0) return;
    const live = Object.values((bot.entities ?? {}) as Record<string, any>);
    for (const value of entities) {
      if (value == null || typeof value !== 'object') continue;
      const entity = value as any;
      if (entity.name !== 'item' || !live.includes(entity)) continue; // 已消失的不记失败
      const position = finitePosition(entity.position);
      if (position == null) continue;
      const key = pickupDropKey(entity, position);
      pickupFailures.set(key, { entity, probe: pickupBlockProbe(position) });
    }
  };

  const scanPickup = (scan: ThreatScan): void => {
    if (!canAutoPathfind()) return; // 寻路不可用：不武装依赖寻路的自动拾取
    const current = options.action?.() ?? null;
    // 模型/反射正在用身体时不抢；等它空下来再捡。
    if (current != null && current !== '空闲') return;
    const now = Date.now();
    if (now - lastPickupAt < PICKUP_INTERVAL_MS) return;
    if (!scan.known) return; // 威胁未知：不按安全启动拾取
    if (scan.threats.length > 0) return;
    const allDrops = nearbyDrops(bot, PICKUP_RADIUS);
    prunePickupFailures(allDrops);
    const drops = allDrops.filter((entry) => !pickupFailures.has(pickupDropKey(entry.entity, entry.position)));
    if (drops.length === 0) return;
    // begin 幂等：拾取活跃期间不重复武装；执行体收尾后只有未失败的新掉落/移动后的掉落才重新武装——
    // "附近有掉落"与"身体正在捡"由 enter/exit 分开表达（B13）。
    lastPickupAt = now;
    conditions.begin(PICKUP_REFLEX, { count: drops.length });
  };

  const scan = (): Promise<void> => {
    const threatScan = refreshThreats();
    scanCombat(threatScan);
    const huntScan = scanHunt(threatScan);
    // 状态条件（danger 等）在这一轮判定之后采样；活动条件的 begin 由各自检测器调。
    conditions.sample();
    scanEat();
    scanPickup(threatScan);
    return huntScan;
  };
  const scanTimer = setInterval(scan, 1000);
  (scanTimer as { unref?: () => void }).unref?.();

  /* ── 落地水：每 tick 检测"要摔死了"，武装最高优先级反射 ── */
  /** 上一 tick 位置：速度未知时的下落兜底证据（只用于判下落，绝不用于清掉已武装状态）。 */
  let lastPhysicsPosition: { x: number; y: number; z: number } | null = null;
  const checkFalling = (): void => {
    const entity = bot.entity;
    fallDistanceTracker.update(entity);
    if (entity == null) return;
    const position = entity.position;
    const positionKnown =
      position != null && Number.isFinite(position.x) && Number.isFinite(position.y) && Number.isFinite(position.z);
    const previous = lastPhysicsPosition;
    if (positionKnown) lastPhysicsPosition = { x: position.x, y: position.y, z: position.z };
    const velocityY = readVelocityY(entity);
    if (velocityY == null) {
      // 速度未知：不把 0 当"没在掉"。上一 tick 位置差在下降 = 下落证据；
      // 连证据也没有时保持当前已武装状态，绝不静默清掉，也不猜"已在安全状态"。
      const descending = positionKnown && previous != null && position.y < previous.y;
      if (!descending) return;
    }
    // 速度可读（含 <=0 与上升）或位置差在下降：非坠落状态（着地/水/蛛网/梯子/悬浮/
    // 缓降/骑乘/创造等）、落点、背包的单一完整判定只在 planMlg 里回答一次。
    // 不再用快速下落速度阈值做检测门：真实 4 格坠落末速度只有约 -0.717。
    const plan = planMlg(bot);
    if (plan == null) {
      conditions.end(MLG_REFLEX); // 着地/被打断 = 方案失效；end 幂等，不活跃时空操作
      return;
    }
    // begin 幂等：同一次下坠不重复武装；L5 静默——摔死这件事模型来不及处理。
    conditions.begin(MLG_REFLEX, { item: plan.item });
  };
  bot.on('physicsTick', checkFalling);

  /** 战斗/狩猎期间自身掉血中止阈值：与 Navigator/goTo 掉血停手同一阈值（基线起累计 ≥3 点）。 */
  const COMBAT_HEALTH_DROP_THRESHOLD = 3;
  const formatHealthValue = (value: number): string =>
    Number.isInteger(value) ? String(value) : String(Math.round(value * 10) / 10);
  interface HealthSample {
    health: number;
    baseline: number;
    dropped: boolean;
  }
  /**
   * 战斗/狩猎执行体的自身血量基线监测：起始血量读不到时等首次读数作基线，不按 20 猜测；
   * 相对基线累计下降达到阈值即判掉血，供执行体中止当前攻击并转撤退/停止移动。
   */
  const createHealthWatch = (): { sample(): HealthSample | null } => {
    let baseline: number | null = null;
    return {
      sample(): HealthSample | null {
        const health = readHealth(bot);
        if (health == null) return null;
        if (baseline == null) baseline = health;
        return { health, baseline, dropped: health <= baseline - COMBAT_HEALTH_DROP_THRESHOLD };
      },
    };
  };
  const healthDropReason = (sample: HealthSample): string =>
    `战斗中掉血（${formatHealthValue(sample.baseline)} → ${formatHealthValue(sample.health)}）`;
  const fightHealthDropPlan = (sample: HealthSample | null, fallbackReason?: string): CombatPlan => ({
    action: 'flee',
    ttk: 0,
    ttd: 0,
    reason: sample != null ? healthDropReason(sample) : (fallbackReason ?? '战斗中掉血中止'),
  });
  /** attack 原语在 HealthDrop 时可能以回执文本报告（不依赖其返回类型）；命中即按掉血中止处理。 */
  const attackReportedHealthDrop = (text: string): boolean => text.includes('中止攻击') && text.includes('掉血');

  /** 攻击后目标是否仍活着（实体仍在、未失效且血量未归零）；用于攻击原语正常返回后避免原地重打。 */
  const targetStillAlive = (id: number): boolean => {
    const raw = (bot.entities as Record<string, any> | undefined)?.[String(id)];
    if (raw == null) return false;
    if (raw.isValid === false || raw.dead === true || raw.isAlive === false) return false;
    const health = Number(raw.health);
    return !(Number.isFinite(health) && health <= 0);
  };

  /**
   * 战斗反射的执行体：只打敌对威胁，同层按战力从高到低；攻击中持续点检自身血量与威胁变化。
   * 不设固定最长战斗时长：仅由 context.signal（Stop/抢占/死亡/断线）、无法战斗时的撤退、
   * 目标消失/死亡与攻击原语正常返回收口；攻击中仍按 250ms 节拍动态复核。
   */
  const runKillAura = async (context: ActionContext): Promise<void> => {
    const healthWatch = createHealthWatch();
    while (!context.signal.aborted) {
      if (!canAutoPathfind()) return; // 寻路不可用：停止自动追击/战斗
      // 掉血监测：相对基线累计下降达到阈值即中止战斗并转撤退，不再按新基线重新接战。
      const healthSample = healthWatch.sample();
      // 血量未知：跳过战斗评估——不凭猜测攻击、不武装逃跑、不发安全结论。
      const self = combatSelf();
      if (self == null) return;
      // 每轮重新算一次水层：追到水边就别继续追水里的目标。
      const wet = selfInWater();
      const scan = refreshThreats();
      const threats = scan.threats;
      if (healthSample?.dropped) {
        signalFlee(self, threats, fightHealthDropPlan(healthSample));
        return;
      }
      if (threats.length > 0) {
        const plan = assessCombat(self, threats);
        // 打到一半发现打不过：停手，改走与 scanCombat 相同的撤退路径（A3），不做"逃 10 格"这种无效动作。
        if (plan.action === 'flee') {
          signalFlee(self, threats, plan);
          return;
        }
      }
      // 战斗只打敌对威胁：食物动物归狩猎反射，战斗不再回退到它们。
      // 目标只来自完整威胁集合（不回退到固定半径列表），按同层过滤；水状态未知跳过。
      const targets = threats.filter((target) => target.kind !== 'food' && targetInSameWaterLayer(target, wet));
      if (targets.length === 0) {
        if (!scan.known) return; // 扫描未完整且无已知目标：不启动局部拾取等非紧急活动
        await pickupDrops(bot, context, { ...combatDropPickup, threatTracker });
        return;
      }
      const target = [...targets].sort(compareTargets)[0];
      if (target == null) return;
      // attack 可能追一个目标几十秒：子控制器让点检能中止当前攻击，而不是打完整个目标才发现打不过。
      const attackAbort = new AbortController();
      const forwardAbort = (): void => attackAbort.abort();
      if (context.signal.aborted) attackAbort.abort();
      else context.signal.addEventListener('abort', forwardAbort, { once: true });
      let attackDone = false;
      let attackText = '';
      let attackError: unknown = null;
      const attackPromise = runPrimitive('attack', { entityId: target.id }, reflexContext(attackAbort.signal))
        .then(
          (text: string) => {
            attackText = text;
            return text;
          },
          (error: unknown) => {
            attackError = error;
            throw error;
          },
        )
        .finally(() => {
          attackDone = true;
        });
      let fleeNow = false;
      const fleeByHealthDrop = (sample: HealthSample | null, hostiles: readonly MobSighting[]): void => {
        const selfNow = combatSelf() ?? self;
        const fallbackReason =
          isHealthDrop(attackError) && attackError instanceof Error
            ? attackError.message
            : attackReportedHealthDrop(attackText)
              ? '战斗攻击报告掉血中止'
              : undefined;
        signalFlee(selfNow, hostiles, fightHealthDropPlan(sample, fallbackReason));
      };
      try {
        while (!attackDone && !context.signal.aborted) {
          await Promise.race([
            attackPromise.then(
              () => undefined,
              () => undefined,
            ),
            new Promise<void>((resolve) => setTimeout(resolve, 250)),
          ]);
          if (attackDone || context.signal.aborted) break;
          const currentHealth = healthWatch.sample();
          const currentSelf = combatSelf();
          const currentScan = refreshThreats();
          // 已知威胁照常点检；扫描未知且无已知威胁时不宣告安全、继续攻击当前目标。
          const currentThreats = currentScan.threats;
          // 自身掉血达到阈值：不等目标死亡/攻击结束，立即中止攻击转撤退。
          if (currentHealth?.dropped) {
            fleeByHealthDrop(currentHealth, currentThreats.length > 0 ? currentThreats : targets);
            attackAbort.abort();
            fleeNow = true;
            break;
          }
          // 血量未知：跳过这次点检——不凭猜测判逃跑（外层循环顶部会按同一跳过收口）。
          if (currentSelf == null) continue;
          if (currentThreats.length > 0) {
            const plan = assessCombat(currentSelf, currentThreats);
            if (plan.action === 'flee') {
              signalFlee(currentSelf, currentThreats, plan);
              attackAbort.abort();
              fleeNow = true;
              break;
            }
          }
        }
      } finally {
        context.signal.removeEventListener('abort', forwardAbort);
      }
      await attackPromise.catch(() => undefined);
      if (context.signal.aborted) return;
      if (fleeNow) return;
      // 攻击原语返回/抛错后再次核对掉血（攻击可能在两次点检之间结束或原语直接报告 HealthDrop）。
      const postHealth = healthWatch.sample();
      const reportedHealthDrop = isHealthDrop(attackError) || attackReportedHealthDrop(attackText);
      if (reportedHealthDrop || postHealth?.dropped) {
        const hostiles = refreshThreats().threats;
        fleeByHealthDrop(postHealth?.dropped ? postHealth : null, hostiles.length > 0 ? hostiles : targets);
        return;
      }
      await pickupDrops(bot, context, { ...combatDropPickup, threatTracker });
      // 攻击原语正常返回但目标仍活着（未击杀/启动失败/目标仍存在）：本轮收口，不原地死循环。
      if (targetStillAlive(target.id)) return;
    }
  };

  /**
   * 狩猎反射的执行体：只打同层食物目标（威胁集合为空时的狩猎补给），按战力与距离就近打；
   * 进入前切 hunt 寻路配置（不挖/不垫/不放），所有退出路径在 finally 恢复 full。
   * 攻击期间每 250ms 动态复核：完整威胁集合（有威胁立即让位给战斗/逃跑并退出狩猎）、
   * 目标存在性与干燥状态、统一狩猎准入（候选 + 受限路线）。目标进水/水状态未知/路线失效
   * 立即中止攻击并按 id+取整坐标放弃，不再打它；位置变化或下一轮扫描清理后重新评估。
   * 攻击原语返回但目标仍活着（启动失败、提前返回或抛错）同样放弃，不让同一目标原地死循环；
   * 只有目标死亡/消失才继续下一个目标。攻击原语挂起或异常都不会卡死身体锁。
   * 更高优先级反射抢占时信号 abort，子控制器立即中止攻击原语。
   */
  const runHunt = async (context: ActionContext): Promise<void> => {
    // 受限寻路配置装不上（或 Navigator 已不可用）就不狩猎：不能拿 full/默认自由度去追猎。
    if (!canAutoPathfind() || !nav.ensureReady('hunt')) return;
    const healthWatch = createHealthWatch();
    let yieldToThreat = false;
    let healthDropAborted = false;
    try {
      while (!context.signal.aborted) {
        // 掉血中止：不再继续移动/追猎下一个目标。
        const healthSample = healthWatch.sample();
        if (healthSample?.dropped) {
          healthDropAborted = true;
          break;
        }
        // 每轮重新算一次水层：追到水边就别继续追水里的目标。
        const wet = selfInWater();
        const scan = refreshThreats();
        if (scan.threats.length > 0) {
          // 任何已知威胁都让位给战斗/逃跑；扫描未知不能掩盖 scan.threats 里的已知威胁。
          scanCombat(scan);
          yieldToThreat = true;
          break;
        }
        if (!scan.known) break; // 威胁状态未知且无已知威胁：不按安全继续狩猎
        // 狩猎反射运行期间 scanHunt 不代管缓存；本循环按当前扫描目标同步回收。
        nav.pruneHuntPaths(activeHuntPositions(scan));
        const targets = await huntTargets(bot, huntCandidates(scan, wet), probeHuntPath, context.signal);
        if (context.signal.aborted) break;
        if (targets.length === 0) break;
        const target = [...targets].sort(compareTargets)[0];
        if (target == null) break;
        // attack 可能追一个目标很久：子控制器让 250ms 动态复核能立即中止当前攻击；
        // reviewAbort 单独管本轮路线预检，攻击一旦完成就立即作废在飞预检，不等待搜索结束。
        const attackAbort = new AbortController();
        const reviewAbort = new AbortController();
        const forwardAbort = (): void => {
          attackAbort.abort();
          reviewAbort.abort();
        };
        if (context.signal.aborted) forwardAbort();
        else context.signal.addEventListener('abort', forwardAbort, { once: true });
        let attackDone = false;
        let attackText = '';
        let attackError: unknown = null;
        const attackPromise = runPrimitive('attack', { entityId: target.id }, reflexContext(attackAbort.signal))
          .then(
            (text: string) => {
              attackText = text;
              return text;
            },
            (error: unknown) => {
              // 攻击原语异常不能抛穿狩猎反射：记下来按“未击杀”收口（目标活着就放弃），
              // 否则同一轮会立刻重打同一目标形成死循环；下面会如实打日志，不静默吞掉。
              attackError = error;
              return '';
            },
          )
          .finally(() => {
            attackDone = true;
            reviewAbort.abort();
          });
        let outcome: 'finished' | 'abandoned' | 'gone' | 'threat' | 'health-drop' = 'finished';
        try {
          while (!attackDone && !context.signal.aborted) {
            await Promise.race([
              attackPromise.then(
                () => undefined,
                () => undefined,
              ),
              new Promise<void>((resolve) => setTimeout(resolve, 250)),
            ]);
            if (attackDone || context.signal.aborted) break;
            // 自身掉血达到阈值：立即中止攻击，不再追猎下一个目标。
            const currentHealth = healthWatch.sample();
            if (currentHealth?.dropped) {
              attackAbort.abort();
              outcome = 'health-drop';
              break;
            }
            // 统一刷新共享威胁扫描：威胁让位、目标状态与路线复核都基于同一次扫描。
            const currentScan = refreshThreats();
            // 1) 完整威胁集合：任何已知威胁都让位（即使扫描因其他目标未知）；统一扫描入口判逃跑
            //    发 signalFlee、判战斗立即武装。
            if (currentScan.threats.length > 0) {
              scanCombat(currentScan);
              attackAbort.abort();
              outcome = 'threat';
              break;
            }
            // 扫描未知只抑制“无威胁/安全”判断，不跳过当前目标自身的存在性/水状态与路线复核：
            // 目标水状态未知或路线失效仍按不合格中止并放弃（isHuntCandidate 最终门卫）。
            // 2) 目标存在性：消失/失效/血量<=0 交给攻击原语或下一轮扫描收口，不标记放弃。
            const raw = liveHuntEntity(target.id);
            if (raw == null) {
              attackAbort.abort();
              outcome = 'gone';
              break;
            }
            // 3) 以真实实体位置/水状态复核受限路线：暂时超出 16 格不当作消失；
            //    读不到位置/进水/水未知/路线失效才停手并放弃。
            const scanned = currentScan.candidates.find((sighting) => sighting.id === target.id);
            const liveTarget = liveHuntSighting(scanned ?? target, raw);
            if (liveTarget == null) {
              attackAbort.abort();
              outcome = 'gone';
              break;
            }
            let currentTarget = liveTarget;
            nav.pruneHuntPaths([...activeHuntPositions(currentScan), currentTarget.position]);
            let verdict = await evaluateHuntTargetVerdict(bot, currentTarget, probeHuntPath, reviewAbort.signal);
            if (context.signal.aborted) break;
            if (attackDone) break; // 攻击已结束：预检随 reviewAbort 作废，交给攻击结束收口
            if (verdict === 'cancelled') {
              // 世界版本/位置/取消作废预检不代表目标不可达：刷新真实实体后按新世界立即重算一次。
              const retryRaw = liveHuntEntity(target.id);
              if (retryRaw == null) {
                attackAbort.abort();
                outcome = 'gone';
                break;
              }
              const refreshed = liveHuntSighting(currentTarget, retryRaw);
              if (refreshed == null) {
                attackAbort.abort();
                outcome = 'gone';
                break;
              }
              currentTarget = refreshed;
              nav.pruneHuntPaths([...activeHuntPositions(currentScan), currentTarget.position]);
              verdict = await evaluateHuntTargetVerdict(bot, currentTarget, probeHuntPath, reviewAbort.signal);
              if (context.signal.aborted) break;
              if (attackDone) break; // 攻击结束后不再重试预检
              if (verdict === 'cancelled') continue; // 仍作废：下一轮动态复核重试，不记入放弃表
            }
            if (verdict === 'rejected') {
              abandonHuntTarget(target.id, currentTarget.position);
              attackAbort.abort();
              outcome = 'abandoned';
              break;
            }
          }
        } finally {
          reviewAbort.abort();
          context.signal.removeEventListener('abort', forwardAbort);
        }
        await attackPromise;
        if (context.signal.aborted) return;
        const postHealth = healthWatch.sample();
        const attackHealthDrop =
          outcome === 'health-drop' ||
          isHealthDrop(attackError) ||
          attackReportedHealthDrop(attackText) ||
          postHealth?.dropped === true;
        if (attackHealthDrop) {
          healthDropAborted = true;
          const currentRaw = liveHuntEntity(target.id);
          abandonHuntTarget(target.id, finitePosition(currentRaw?.position) ?? target.position);
          break;
        }
        if (attackError != null) {
          console.warn(
            '[hunt] 攻击原语异常：',
            attackError instanceof Error ? attackError.message : String(attackError),
          );
        }
        if (outcome === 'threat') {
          yieldToThreat = true;
          break;
        }
        if (outcome === 'abandoned' || outcome === 'gone') continue;
        // 攻击原语正常返回但目标仍活着 = 没打死（启动失败/提前返回等）：同样放弃，
        // 避免下一个循环立刻重打；目标消失或血量归零才视为击杀，继续找下一个。
        const afterRaw = liveHuntEntity(target.id);
        if (afterRaw != null) {
          abandonHuntTarget(target.id, afterRaw.position ?? target.position);
          continue;
        }
      }
    } finally {
      nav.ensureReady('full');
    }
    if (context.signal.aborted || yieldToThreat || healthDropAborted) return;
    await pickupDrops(bot, context, { ...combatDropPickup, threatTracker });
  };

  /** 反射分发：按名字选执行体；停止/抢占统一由 abort 信号收口，不设反射级隐藏超时。 */
  const reflex = async (name: string, signal: AbortSignal): Promise<void> => {
    const context = reflexContext(signal);
    if (name === MLG_REFLEX) {
      try {
        await mlgWithBest(bot, signal);
      } finally {
        // abort 路径也走这里：exit 必发，状态不永久 active。
        conditions.end(MLG_REFLEX);
      }
      return;
    }
    if (name === FLEE_REFLEX) {
      let outcome: RetreatOutcome = 'aborted';
      try {
        outcome = await fleeFromDanger(signal);
      } finally {
        conditions.end(FLEE_REFLEX, { outcome });
      }
      return;
    }
    if (name === EAT_REFLEX) {
      try {
        // 一次反射内循环吃到满 20 或没食物（0.6-2）：边沿化后没有周期重发，
        // 只吃一口会退化成"进入一次、再也不吃"。EAT_MAX_ROUNDS 兜住判定与 consume 不一致的空转。
        for (let round = 0; round < EAT_MAX_ROUNDS; round += 1) {
          // 饱食未知（null）不能确认是否吃饱，也绝不继续消耗食物：与已经吃饱同样立即停止。
          const full = isFull();
          if (context.signal.aborted || full !== false) break;
          const food = findFood();
          if (food == null) break;
          await runPrimitive('inventory', { op: 'consume', slot: `inv:${food.slot}` }, context);
        }
      } finally {
        conditions.end(EAT_REFLEX, { health: readHealth(bot), food: readFood(bot) });
      }
      return;
    }
    if (name === PICKUP_REFLEX) {
      if (!canAutoPathfind()) {
        conditions.end(PICKUP_REFLEX);
        return;
      }
      const failedThisRound: unknown[] = [];
      try {
        await pickupDrops(bot, context, {
          radius: PICKUP_RADIUS,
          budgetMs: PICKUP_TIMEOUT_MS,
          maxItems: 16,
          range: 0.5,
          waitMs: 800,
          gotoTimeoutMs: 8_000,
          threatTracker,
          onItemFailed: (entity) => failedThisRound.push(entity),
        });
      } finally {
        recordPickupFailures(failedThisRound);
        // abort 路径也走这里：exit 必发，状态不永久 active。
        conditions.end(PICKUP_REFLEX);
      }
      lastPickupAt = Date.now();
      return;
    }
    if (name === HUNT_REFLEX) {
      if (!combatEnabled) return; // 自动接管总开关关掉时不狩猎（与战斗同一开关：食物采集本来就在它下面）。
      huntReflexRunning = true;
      try {
        await runHunt(reflexContext(signal));
      } finally {
        huntReflexRunning = false;
        // abort 路径也走这里：exit 必发，状态不永久 active。
        conditions.end(HUNT_REFLEX);
      }
      return;
    }
    if (name !== COMBAT_REFLEX || !combatEnabled) return;
    if (combatReflexRunning) return;
    combatReflexRunning = true;
    try {
      await runKillAura(context);
    } finally {
      combatReflexRunning = false;
      conditions.end(COMBAT_REFLEX);
    }
  };
  return {
    execute: async (name, args, context) => ({ text: await runPrimitive(name, args, context) }),
    // 有序停机：只有登记了清理钩子的动作返回收拾结果；没有就是空字符串。
    stop: async (name, context, checkpoint) => {
      const primitive = primitives[name];
      const stop = primitive?.stop;
      if (typeof stop !== 'function') return '';
      return stop.call(primitive, context, checkpoint);
    },
    // 续做：只有登记了 resume 钩子的动作可续（没登记 = 抢占后不续）。
    canResume: (name) => typeof primitives[name]?.resume === 'function',
    canSuspend: (name) => typeof primitives[name]?.suspend === 'function',
    suspend: async (name, args, context) => {
      const suspend = primitives[name]?.suspend;
      if (typeof suspend === 'function') await suspend.call(primitives[name], args, context);
    },
    actionTimeoutMs: (name) => (name === 'RunScript' ? null : undefined),
    resume: async (name, args, context, checkpoint) => {
      const primitive = primitives[name];
      const resume = primitive?.resume;
      if (typeof resume !== 'function') return `没有为 ${name} 登记续做钩子`;
      return resume.call(primitive, args, context, checkpoint);
    },
    snapshot,
    visionState: () => visionState,
    captureBase64: async () => (vision == null ? null : vision.captureBase64()),
    lastScreenshot: () => {
      const shot = vision?.lastScreenshot as { file?: unknown; takenAt?: unknown } | null | undefined;
      return shot != null && typeof shot.file === 'string' && typeof shot.takenAt === 'number'
        ? { file: shot.file, takenAt: shot.takenAt }
        : null;
    },
    locateBlock: (name, radius) => describeFindBlock(bot, name, radius),
    scan,
    reflex,
    whenSpawned: () => (spawned ? Promise.resolve() : new Promise<void>((resolve) => spawnWaiters.push(resolve))),
    raw: () => bot,
    close: () => {
      bodyClosed = true;
      nav.stop();
      scanAbort.abort();
      shutdownScript();
      clearInterval(scanTimer);
      pickupFailures.clear();
      conditions.close();
      bot.quit();
    },
  };
}

/**
 * 连上 Minecraft，断线自动重连。
 *
 * 对外始终是同一个 GameBody（Runner 拿着它），里面换 bot。
 */
export function createBody(options: BodyOptions): GameBody {
  const factory =
    options.createBot ??
    (() =>
      mineflayer.createBot({
        host: options.host,
        port: options.port,
        username: options.username,
        ...(options.version == null ? {} : { version: options.version }),
        auth: options.auth ?? 'offline',
      }));

  let inner: GameBody | null = null;
  let closed = false;
  let attempts = 0;
  /** 断线时在飞的动作必须被拒绝：否则身体锁会一直卡着，重连后干不了活。 */
  const pendingCalls = new Set<(error: Error) => void>();

  const connect = (): void => {
    const bot: AnyBot = factory();
    // 服务器挂掉/连接被拒时原始客户端会 emit 'error'；这里先挂一个兜底监听，
    // 否则 EventEmitter 会把进程直接抛死（wireBody 的日志监听之前也有窗口期）。
    bot.on('error', () => {});
    try {
      (bot as any)._client?.on?.('error', () => {});
    } catch {
      // 假 bot 没有 _client。
    }
    const body = wireBody(bot, options);
    const reconnected = attempts > 0;
    attempts += 1;
    bot.on('end', () => {
      body.close();
      inner = null;
      for (const reject of pendingCalls) reject(new Error('disconnected'));
      pendingCalls.clear();
      if (closed) return;
      // L5 = 打断在飞的动作/请求 + 只记录、**不唤醒**：身体已经不在了，
      // 叫醒模型它也只能拿到"身体正在重连"。重连成功那条 L3 再叫它。
      options.onEvent({
        type: 'system.disconnected',
        phase: 'point',
        kind: 'World',
        level: 5,
        payload: {},
        text: `和服务器断开了，${((options.reconnectDelayMs ?? 2000) / 1000).toFixed(1)} 秒后重连`,
        ts: Date.now(),
      });
      setTimeout(() => {
        if (!closed) connect();
      }, options.reconnectDelayMs ?? 2000);
    });
    inner = body;
    if (reconnected) {
      // 断线期间模型可能已经闲着：重连要叫醒它一次，否则它会一直等。
      // 但必须等新生出生、插件注入完再叫——出生前发 L3 会让模型对着空世界行动。
      const announce = (): void => {
        options.onEvent({
          type: 'system.reconnected',
          phase: 'point',
          kind: 'World',
          level: 3,
          payload: {},
          text: '重连回来了。',
          ts: Date.now(),
        });
      };
      if (typeof bot.once === 'function') bot.once('spawn', announce);
      else if (typeof bot.on === 'function') bot.on('spawn', announce);
    }
  };
  connect();

  return {
    execute: async (name, args, context) => {
      if (inner == null) return { text: '身体正在重连，等一下再试' };
      const call = inner.execute(name, args, context);
      return new Promise<{ text: string }>((resolve, reject) => {
        const rejectOnDisconnect = (error: Error): void => reject(error);
        pendingCalls.add(rejectOnDisconnect);
        call.then(
          (value) => {
            pendingCalls.delete(rejectOnDisconnect);
            resolve(value);
          },
          (error: unknown) => {
            pendingCalls.delete(rejectOnDisconnect);
            reject(error);
          },
        );
      });
    },
    // 续做/停机是身体契约的一部分，必须穿透重连代理；
    // 漏转发会让所有动作在抢占时都变成“不续做”，Stop 的清理也不执行。
    canResume: (name) => (inner == null || typeof inner.canResume !== 'function' ? false : inner.canResume(name)),
    canSuspend: (name) => (inner == null || typeof inner.canSuspend !== 'function' ? false : inner.canSuspend(name)),
    suspend: async (name, args, context) => {
      if (inner != null && typeof inner.suspend === 'function') await inner.suspend(name, args, context);
    },
    actionTimeoutMs: (name, args) => (inner == null ? undefined : inner.actionTimeoutMs?.(name, args)),
    resume: async (name, args, context, checkpoint) => {
      if (inner == null || typeof inner.resume !== 'function') return '身体正在重连，等一下再试';
      return inner.resume(name, args, context, checkpoint);
    },
    stop: async (name, context, checkpoint) => {
      if (inner == null || typeof inner.stop !== 'function') return '';
      return inner.stop(name, context, checkpoint);
    },
    snapshot: () => (inner == null ? '## 世界快照\n（身体正在重连）' : inner.snapshot()),
    locateBlock: (name, radius) => (inner == null ? '身体正在重连，等一下再查' : inner.locateBlock(name, radius)),
    visionState: () => (inner == null ? 'failed' : inner.visionState()),
    captureBase64: async () => (inner == null ? null : inner.captureBase64()),
    lastScreenshot: () => (inner == null ? null : inner.lastScreenshot()),
    scan: () => inner?.scan() ?? Promise.resolve(),
    reflex: async (name, signal) => {
      if (inner != null) await inner.reflex(name, signal);
    },
    whenSpawned: () => (inner == null ? Promise.resolve() : inner.whenSpawned()),
    raw: () => inner?.raw() ?? null,
    close: () => {
      closed = true;
      inner?.close();
    },
  };
}
