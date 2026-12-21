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
import type { ActionContext, Body, GuardNote } from '../shared/body.ts';
import type { EventPhase, Kind, Level, LogEvent } from '../core/events.ts';
import { classifyChat } from '../core/chat.ts';
import { createBuildPrimitives } from './build.ts';
import { TOOL_BY_NAME } from './catalog.ts';
import type { McBuild } from './mcbuild.ts';
import type { PlaceOps } from './place_bot.ts';
import { assessCombat, armorPoints, combatPower, isInWaterLike, mobPower, scanTargets, scanThreats } from './combat.ts';
import { runSafeRetreat, type RetreatDeps, type RetreatObservation, type RetreatOutcome } from './retreat.ts';
import { createRetreatWalker } from './retreat_pathfinder.ts';
import { isAutoEatFood } from './food.ts';
import { inventoryItems, stripNamespace } from './items.ts';
import { ConditionTracker, type StateObservation } from './conditions.ts';
import { createScriptPrimitive, type ScriptHost } from './script.ts';
import { checkArgs } from '../shared/tools.ts';
import { attachNavigator } from './navigator.ts';
import { blockKnown, describeFindBlock, findNearestBlock } from './ores.ts';
import { makePrimitives } from './primitives.ts';
import { ObservationStore } from './slots.ts';
import { MLG_FALL_VELOCITY, mlgWithBest, planMlg } from './mlg.ts';
import type { Primitive } from './primitives.ts';
import { renderSnapshot, sampleNearbyPlayers, snapshotFromBot } from './live_state.ts';
import { PERCEPTION_RADIUS, dimensionName } from '../shared/live_state.ts';
import { COMBAT_REFLEX, EAT_REFLEX, FLEE_REFLEX, MLG_REFLEX, PICKUP_REFLEX, REFLEXES } from './reflexes.ts';
import {
  PICKUP_GIVE_UP_MS,
  PICKUP_HARD_MS,
  PICKUP_INTERVAL_MS,
  PICKUP_RADIUS,
  PICKUP_THREAT_RADIUS,
  PICKUP_TIMEOUT_MS,
  nearbyDrops,
  pickupDrops,
} from './pickup.ts';

// CJS 互操作：mineflayer 及其插件是 `module.exports`，命名 import 在 Node ESM
// 下运行时不可靠，统一走 createRequire。
const require = createRequire(import.meta.url);
const mineflayer = require('mineflayer') as { createBot(options: Record<string, unknown>): AnyBot };
const collectBlock = (require('mineflayer-collectblock') as { plugin: (bot: AnyBot) => void }).plugin;
const customPvpModule = require('@nxg-org/mineflayer-custom-pvp') as {
  default?: (bot: AnyBot) => void;
};
const customPvp = customPvpModule.default ?? (customPvpModule as unknown as (bot: AnyBot) => void);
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
  /** 测试注入：造一个新 bot。默认 mineflayer.createBot。 */
  createBot?: () => AnyBot;
}

export type VisionState = 'loading' | 'on' | 'failed';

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
  /** 手动扫一次怪（真机每秒自动扫；测试手动触发）。 */
  scan(): void;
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

/**
 * custom-pvp 视线门修复：插件 rotate() 瞄的是目标 AABB 顶部（position + height）。
 * 对蜘蛛这类矮目标，机器人眼高 1.62、攻击距离 3 格时，射线经过 AABB 近侧面会从
 * 身体上方掠过 → wasVisible=false → attemptAttack 直接返回、不发攻击（真机复现：
 * dist 3.0、inRange true、visible false 持续 20 秒）。
 * 正确的瞄准点是身体中心（AABB 中心）；客户端射线与服务端攻击视线检查都能命中。
 * 只改插件瞄准点，不新增战斗路径。
 */
function aimPvpAtBodyCenter(bot: AnyBot): void {
  const pvp = (bot as { swordpvp?: any }).swordpvp;
  if (pvp == null || typeof pvp.rotate !== 'function') return;
  pvp.rotate = function rotateAtBodyCenter(this: any): boolean {
    const options = this.options?.rotateConfig;
    if (options?.enabled !== true || this.target == null) return false;
    if (options.lookAtHidden !== true && this.wasVisible !== true) return false;
    const half = Number(this.target.height ?? 1.8) / 2;
    const pos = this.target.position.offset(0, half, 0);
    const look =
      options.smooth === true && this.bot?.smoothLook?.lookAt != null
        ? this.bot.smoothLook.lookAt.bind(this.bot.smoothLook)
        : this.bot.lookAt.bind(this.bot);
    if (options.mode === 'constant') {
      look(pos);
      return true;
    }
    if (this.ticksToNextAttack !== -1) return false;
    switch (options.mode) {
      case 'legit':
        look(pos);
        break;
      case 'instant':
        this.bot.lookAt(pos, true);
        break;
      case 'silent':
        this.bot.util?.move?.forceLookAt?.(pos);
        break;
      default:
        return false;
    }
    return true;
  };
}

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
  // 寻路收口：加载 pathfinder 插件 + 装液体守卫，返回唯一的 Navigator。
  const nav = attachNavigator(bot, { onGuard: noteGuard });
  // custom-pvp：同时装上 swordpvp（近战）与 bowpvp（远程）。战斗只走它，不另建路径。
  try {
    bot.loadPlugin(customPvp);
  } catch (error: unknown) {
    console.warn('[pvp] custom-pvp 加载失败，攻击将直接报错：', error instanceof Error ? error.message : String(error));
  }
  aimPvpAtBodyCenter(bot);
  bot.loadPlugin(collectBlock);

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

  let spawned = false;
  const spawnWaiters: Array<() => void> = [];
  const onSpawn = (): void => {
    spawned = true;
    // Movements 依赖 registry 与插件注入，必须等 spawn 之后才构造；
    // 注册表还没到位就不算失败，等下次 spawn 再试。
    if (bot.registry != null && !nav.ensureMovements()) {
      emit({
        type: 'system.error',
        kind: 'World',
        level: 2,
        text: 'Movements 初始化失败：寻路会用默认配置（可能乱挖）',
      });
    }
    startVision();
    for (const resolve of spawnWaiters.splice(0)) resolve();
  };
  if (typeof bot.once === 'function') bot.once('spawn', onSpawn);
  else if (typeof bot.on === 'function') bot.on('spawn', onSpawn);

  // 视觉：**等出生后**再动态加载。相机初始化第一行就读 `bot.entity.position`，
  // 在 wireBody 里提前构造会在 spawn 前失败（曾导致截图一直没生效）。
  interface VisionLike {
    camera?: { once?: (event: string, listener: () => void) => unknown };
    lastScreenshot: unknown;
    lastFrameView: unknown;
    lastFrameColor: unknown;
    captureBase64(): Promise<string | null>;
  }
  let vision: VisionLike | null = null;
  let visionState: VisionState = 'loading';

  function startVision(): void {
    if (visionState !== 'loading') return;
    const dir = `./bots/${options.botName ?? options.username}/screenshots`;
    void import('./vision/vision_interpreter.ts')
      .then(({ VisionInterpreter }) => {
        if (visionState !== 'loading') return;
        try {
          const interpreter = new VisionInterpreter({ bot, dir });
          const camera = interpreter.camera as {
            once?: (event: string, listener: () => void) => unknown;
          };
          vision = interpreter as unknown as VisionLike;
          camera.once?.('ready', () => {
            visionState = 'on';
            console.log(`[vision] 相机就绪：${dir}`);
          });
          camera.once?.('failed', () => {
            visionState = 'failed';
            vision = null;
            emit({
              type: 'system.error',
              kind: 'World',
              level: 3,
              text: '视觉初始化失败（视觉是强制依赖）：相机不可用',
            });
          });
        } catch (error: unknown) {
          visionState = 'failed';
          emit({
            type: 'system.error',
            kind: 'World',
            level: 3,
            text: `视觉初始化失败（视觉是强制依赖）：${error instanceof Error ? error.message : String(error)}`,
          });
        }
      })
      .catch((error: unknown) => {
        visionState = 'failed';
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
  const snapshot = (): string => {
    const state = snapshotFromBot(bot, options.goal(), options.action?.() ?? null, vision);
    observations.recordInv(state.backpack.items);
    return renderSnapshot(state, options.snapshotSections);
  };
  const primitives: Record<string, Primitive> = {
    ...makePrimitives(bot, { onGuard: noteGuard, observations }),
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

  // 脚本执行：动作名取已装配的原语（含建筑原语，不含 RunScript 自己）；调用复用同一
  // 参数校验与原语入口，不另写一套动作实现。只读观测走快照采样与既有方块查找。
  const scriptHost: ScriptHost = {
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
    observe: () => snapshotFromBot(bot, options.goal(), options.action?.() ?? null, vision),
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
  let lastDeath: { x: number; y: number; z: number; dimension: string | null } | null = null;
  bot.on('death', () => {
    const pos = bot.entity?.position ?? { x: 0, y: 0, z: 0 };
    lastDeath = {
      x: Math.floor(pos.x),
      y: Math.floor(pos.y),
      z: Math.floor(pos.z),
      dimension: typeof bot.game?.dimension === 'string' ? bot.game.dimension : null,
    };
    // 死亡瞬间身体不可用：打断在飞的动作/请求 + 记录，**不唤醒**。
    // 坐标与维度由这条消息单源携带（它落 transcript，重生唤醒时模型仍看得到）；
    // 重生 L3 只负责唤醒——重复坐标=0 信息量。
    emit({
      type: 'self.death',
      kind: 'World',
      level: 5,
      text: `你死了，掉落物在 (${lastDeath.x},${lastDeath.y},${lastDeath.z})（${dimensionName(lastDeath.dimension)}）`,
      payload: { x: lastDeath.x, y: lastDeath.y, z: lastDeath.z, dimension: lastDeath.dimension },
    });
  });
  let firstSpawnSeen = false;
  let lastSpawnDimension: string | null = null;
  bot.on('spawn', () => {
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
      const pos = bot.entity?.position;
      const at = pos == null ? '' : `，坐标 (${Math.floor(pos.x)}, ${Math.floor(pos.y)}, ${Math.floor(pos.z)})`;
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

  const combatSelf = (): { health: number; weapon: string | null; armor: number } => {
    const armorSlots = (bot.inventory?.slots ?? [])
      .slice(5, 9)
      .map((item: { name?: string } | null) => item?.name ?? null);
    return {
      health: Number(bot.health ?? 20),
      weapon: (bot.heldItem?.name as string | undefined) ?? null,
      armor: armorPoints(armorSlots),
    };
  };

  /** 出生/重连窗口里 entity 可能尚未出现；水层判断必须容忍这个真实中间态。 */
  const selfInWater = (): boolean => {
    const position = bot.entity?.position;
    if (position == null) return false;
    return bot.entity?.isInWater === true || isInWaterLike(bot, position, null);
  };

  // 每秒扫一次；状态表达全部交给条件监测器（成对 enter/exit），身体侧不再有节流锁存。
  /** 一次 KillAura 最多连续打多久：太长会把排队的模型动作也拖住。 */
  const KILLAURA_MAX_MS = 30_000;
  /** 硬上限：比循环上限多 5 秒，让还在跑的 attack/pathfinder 真的被 abort。 */
  const KILLAURA_HARD_MS = KILLAURA_MAX_MS + 5_000;
  const DROP_PICKUP_MS = 5000;
  /** 自动战斗开关：false 时 KillAura 与危险判定都不做；手动 attack 工具仍可用。 */
  const combatEnabled = options.combat !== false;
  /** 战斗反射在跑时不再做扫描判定——裁决权在跑着的执行体手里。 */
  let combatReflexRunning = false;
  /**
   * 危险脱离的时间回差：连续这么多次扫描都不判 flee 才发 exit。
   *
   * "危险"会抖（怪走两步又回来），抖动不能重复发 enter 或唤醒模型；同一次危险
   * 不需要第二个 enter——回差由条件监测器统一持有，身体侧不再有布尔锁存。
   */
  const DANGER_CLEAR_SCANS = 30;
  /** 逃跑扫描半径：覆盖末影人/恶魂的 64 格仇恨 × 1.25 的安全线。 */
  const FLEE_SCAN_RADIUS = 96;

  /** 按威胁从高到低列出目标，给模型看的“敌方战力”顺序。 */
  const orderText = (targets: readonly ReturnType<typeof scanTargets>[number][]): string =>
    [...targets]
      .sort((a, b) => mobPower(b) - mobPower(a) || a.distance - b.distance)
      .map((target) => `${target.name}(${mobPower(target)})`)
      .join('、');

  /** 危险 enter 的正文：裁决理由 + 双方战力。进行时文案已删——撤退由 flee 成对表达（B2）。 */
  const dangerText = (
    self: ReturnType<typeof combatSelf>,
    hostiles: ReturnType<typeof scanTargets>,
    plan: ReturnType<typeof assessCombat>,
  ): string => `危险：${plan.reason}；我战力 ${combatPower(self)}，敌方 ${orderText(hostiles)}。`;

  /**
   * danger 是状态条件：扫描判定落进观测格，监测器采样时成对发 enter/exit。
   * enter/exit 都是 L2（只记录）：逃跑由反射处理，不唤醒模型；回差 30 次扫描。
   */
  interface DangerData {
    self: ReturnType<typeof combatSelf>;
    hostiles: ReturnType<typeof scanTargets>;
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
    self: ReturnType<typeof combatSelf>,
    hostiles: ReturnType<typeof scanTargets>,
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
   * 记录照常写上下文。执行体一次循环吃到饱食满 20 或没食物（0.6-2）。
   */
  conditions.add({
    name: EAT_REFLEX,
    mode: 'activity',
    enter: (data) => {
      const d = data as { health: number; food: number; item: string };
      return {
        level: 5,
        silent: true,
        text: `进食：血 ${Math.round(d.health)}、饱食 ${Math.round(d.food)}，背包有 ${d.item}`,
        payload: {},
      };
    },
    exit: (data) => {
      // 执行体 finally 总会带收尾读数；无数据的直接调用只报结束。
      const d = data as { health: number; food: number } | undefined;
      return {
        level: 5,
        silent: true,
        text: d == null ? '进食结束。' : `进食结束：血 ${Math.round(d.health)}、饱食 ${Math.round(d.food)}。`,
        payload: {},
      };
    },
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
  const threatKeyOf = (hostiles: readonly ReturnType<typeof scanTargets>[number][]): string =>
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
    self: ReturnType<typeof combatSelf>,
    hostiles: ReturnType<typeof scanTargets>,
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
   * 各自安全距离（或明确无路/被抢占）。撤退开始后跟踪原有威胁直到甩出安全线外，
   * 避免怪暂时脱锁/隔墙就提前判安全；期间新锁定仇恨的怪加入同一趟撤退。
   */
  const fleeFromDanger = async (signal: AbortSignal): Promise<RetreatOutcome> => {
    if (bot.pathfinder?.goto == null) return 'no-way';
    const tracked = new Set<number>();
    const deps: RetreatDeps = {
      selfPosition: () => {
        const position = bot.entity?.position;
        return position == null ? null : { x: position.x, y: position.y, z: position.z };
      },
      hostiles: () => {
        const threats = scanThreats(bot, FLEE_SCAN_RADIUS);
        for (const threat of threats) tracked.add(threat.id);
        return scanTargets(bot, FLEE_SCAN_RADIUS)
          .filter((mob) => mob.kind !== 'food' && tracked.has(mob.id))
          .map((mob) => ({
            name: mob.name,
            position: { x: mob.position.x, y: mob.position.y, z: mob.position.z },
          }));
      },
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
    } else if (outcome === 'no-way') {
      const hostiles = scanThreats(bot, FLEE_SCAN_RADIUS);
      fleeNoWay = {
        threatKey: threatKeyOf(hostiles),
        posKey: selfPositionKey(),
        until: Date.now() + FLEE_NO_WAY_RETRY_MS,
      };
    }
    return outcome;
  };

  /** 每秒一次战斗扫描：危险判定落进观测格（成对事件由监测器发）；安全时按同层目标发起战斗接管。 */
  const scanCombat = (): void => {
    if (!combatEnabled || combatReflexRunning) return;
    if (bot.entity == null) return; // 还没出生：没有坐标就没法算战斗
    const self = combatSelf();
    // 威胁 = 能锁定或已锁定仇恨的怪（按仇恨机制 + 视线，不是固定半径）。
    const threats = scanThreats(bot, FLEE_SCAN_RADIUS);
    const plan = threats.length > 0 ? assessCombat(self, threats) : null;

    // 打不过：与 KillAura 中途判 flee 走同一条路径（A3）——危险判定落地 + 武装撤退。
    if (plan?.action === 'flee') {
      signalFlee(self, threats, plan);
      return;
    }
    dangerObs = { key: 'danger', active: false };
    const targets = scanTargets(bot, 16);
    const threatIds = new Set(threats.map((target) => target.id));
    // **只打和自己同一层（水/陆）的目标**：岸上别下水追鱼/溺尸，水里也别去够岸上的怪。
    // 否则模型走在河边时身体会被抢去追水里的目标，在水里耽误撤离。
    const wet = selfInWater();
    const sameSurface = targets.filter((target) => (target.inWater === true) === wet);
    // 同层里优先打能锁定仇恨的敌人；没有这样的敌人时就打同层的食物动物（狩猎补给）。
    const engagedHostiles = sameSurface.filter((target) => target.kind !== 'food' && threatIds.has(target.id));
    const engageable =
      engagedHostiles.length > 0 ? engagedHostiles : sameSurface.filter((target) => target.kind === 'food');
    if (engageable.length === 0) return;

    // begin 幂等：战斗反射在跑时不重复武装；一轮执行结束（exit）后下一轮扫描重新武装。
    conditions.begin(COMBAT_REFLEX, {
      // reason 只带事实：“见啥打啥”类行为描述是执行体自己的事，写进事件纯属白烧。
      reason: plan?.reason ?? `${engageable.length} 个近处目标`,
      selfPower: combatPower(self),
      targets: orderText(engageable),
      action: plan?.action ?? 'engage',
    });
  };

  /** 背包里第一件自动进食候选；没有就 null。 */
  const findFood = (): { slot: number; name: string } | null => {
    const food = inventoryItems(bot).find((item: any) => isAutoEatFood(item.name));
    return food == null ? null : { slot: food.slot, name: food.name };
  };

  /**
   * 启动进食的判定：饱食低于自然回血门槛（18）就开始吃；执行体接管后继续吃到满 20 才停。
   * 回血门槛负责“什么时候启动”，满饱食负责让这一顿拿到饱和度和快速回血；不再等低血或饿到 6。
   */
  const isHungry = (): boolean => Number(bot.food ?? FULL_FOOD) < REGEN_FOOD_MIN;

  /** 吃饱判定：吃到满 20 才停，不在 18–19（只够慢速回血）的位置停。 */
  const isFull = (): boolean => Number(bot.food ?? FULL_FOOD) >= FULL_FOOD;

  /** 饱食低于自然回血门槛且背包有可食用物品时，武装静默进食条件。 */
  const scanEat = (): void => {
    if (!isHungry()) return;
    const item = findFood();
    if (item == null) return;
    conditions.begin(EAT_REFLEX, {
      health: Number(bot.health ?? 20),
      food: Number(bot.food ?? 20),
      item: item.name,
    });
  };

  /* ── 全局自动拾取：身体空闲 + 附近无威胁时，自己走过去捡掉落物 ── */
  let lastPickupAt = 0;
  let pickupSuppressedUntil = 0;

  const scanPickup = (): void => {
    const current = options.action?.() ?? null;
    // 模型/反射正在用身体时不抢；等它空下来再捡。
    if (current != null && current !== '空闲') return;
    const now = Date.now();
    if (now < pickupSuppressedUntil) return;
    if (now - lastPickupAt < PICKUP_INTERVAL_MS) return;
    const hostiles = scanThreats(bot, PICKUP_THREAT_RADIUS);
    if (hostiles.length > 0) return;
    const drops = nearbyDrops(bot, PICKUP_RADIUS, now);
    if (drops.length === 0) return;
    // begin 幂等：拾取活跃期间不重复武装；执行体收尾后，掉落仍在就下一轮扫描重新武装——
    // "附近有掉落"与"身体正在捡"由 enter/exit 分开表达（B13）。
    lastPickupAt = now;
    conditions.begin(PICKUP_REFLEX, { count: drops.length });
  };

  const scan = (): void => {
    scanCombat();
    // 状态条件（danger 等）在这一轮判定之后采样；活动条件的 begin 由各自检测器调。
    conditions.sample();
    scanEat();
    scanPickup();
  };
  const scanTimer = setInterval(scan, 1000);
  (scanTimer as { unref?: () => void }).unref?.();

  /* ── 落地水：每 tick 检测"要摔死了"，武装最高优先级反射 ── */
  const checkFalling = (): void => {
    const entity = bot.entity;
    if (entity == null) return;
    // 廉价快速退出：没在快速下落就别做落点/背包扫描。阈值只有 MLG_FALL_VELOCITY 一处定义。
    if (Number(entity.velocity?.y ?? 0) > MLG_FALL_VELOCITY) {
      conditions.end(MLG_REFLEX); // 着地/被打断 = 方案失效；end 幂等，不活跃时空操作
      return;
    }
    // 水、落点、背包的完整判定只在 planMlg 里回答一次。
    const plan = planMlg(bot);
    if (plan == null) {
      conditions.end(MLG_REFLEX);
      return;
    }
    // begin 幂等：同一次下坠不重复武装；L5 静默——摔死这件事模型来不及处理。
    conditions.begin(MLG_REFLEX, { item: plan.item });
  };
  bot.on('physicsTick', checkFalling);

  /** 战斗反射的执行体：同层目标按战力从高到低打；攻击中持续点检自身血量与威胁变化。 */
  const runKillAura = async (context: ActionContext): Promise<void> => {
    const deadline = Date.now() + KILLAURA_MAX_MS;
    while (!context.signal.aborted && Date.now() < deadline) {
      // 每轮重新算一次水层：追到水边就别继续追水里的目标。
      const wet = selfInWater();
      const threats = scanThreats(bot, FLEE_SCAN_RADIUS);
      if (threats.length > 0) {
        const plan = assessCombat(combatSelf(), threats);
        // 打到一半发现打不过：停手，改走与 scanCombat 相同的撤退路径（A3），不做"逃 10 格"这种无效动作。
        if (plan.action === 'flee') {
          signalFlee(combatSelf(), threats, plan);
          return;
        }
      }
      const threatIds = new Set(threats.map((target) => target.id));
      const targets = scanTargets(bot, 16).filter(
        (target) => (target.inWater === true) === wet && (target.kind === 'food' || threatIds.has(target.id)),
      );
      if (targets.length === 0) {
        await pickupDrops(bot, context, { radius: 12, budgetMs: DROP_PICKUP_MS });
        return;
      }
      const target = [...targets].sort((a, b) => mobPower(b) - mobPower(a) || a.distance - b.distance)[0];
      if (target == null) return;
      // attack 可能追一个目标几十秒：子控制器让点检能中止当前攻击，而不是打完整个目标才发现打不过。
      const attackAbort = new AbortController();
      const forwardAbort = (): void => attackAbort.abort();
      if (context.signal.aborted) attackAbort.abort();
      else context.signal.addEventListener('abort', forwardAbort, { once: true });
      let attackDone = false;
      const attackPromise = runPrimitive('attack', { entityId: target.id }, reflexContext(attackAbort.signal)).finally(
        () => {
          attackDone = true;
        },
      );
      let fleeNow = false;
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
          const self = combatSelf();
          const currentThreats = scanThreats(bot, FLEE_SCAN_RADIUS);
          if (currentThreats.length > 0) {
            const plan = assessCombat(self, currentThreats);
            if (plan.action === 'flee') {
              signalFlee(self, currentThreats, plan);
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
      if (fleeNow || context.signal.aborted) return;
      await pickupDrops(bot, context, { radius: 12, budgetMs: DROP_PICKUP_MS });
    }
  };

  /** 反射分发：按名字选执行体；每个都自带硬超时，避免 pathfinder 卡住锁死身体。 */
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
          if (context.signal.aborted || isFull()) break;
          const food = findFood();
          if (food == null) break;
          await runPrimitive('inventory', { op: 'consume', slot: `inv:${food.slot}` }, context);
        }
      } finally {
        conditions.end(EAT_REFLEX, { health: Number(bot.health ?? 20), food: Number(bot.food ?? 20) });
      }
      return;
    }
    if (name === PICKUP_REFLEX) {
      // 硬上限：pathfinder 卡住时 pickupDrops 里的单次超时可能被绕过，
      // 反射本身再兜一层，别把身体锁死（真机出现过 pickup 403 秒不动）。
      const pickupAbort = new AbortController();
      const forwardAbort = (): void => pickupAbort.abort();
      if (signal.aborted) pickupAbort.abort();
      else signal.addEventListener('abort', forwardAbort, { once: true });
      const hardTimer = setTimeout(() => pickupAbort.abort(), PICKUP_HARD_MS);
      (hardTimer as { unref?: () => void }).unref?.();
      let picked = 0;
      try {
        picked = await pickupDrops(bot, reflexContext(pickupAbort.signal), {
          radius: PICKUP_RADIUS,
          budgetMs: PICKUP_TIMEOUT_MS,
          maxItems: 16,
          range: 0.5,
        });
      } finally {
        clearTimeout(hardTimer);
        signal.removeEventListener('abort', forwardAbort);
        // abort 路径也走这里：exit 必发，状态不永久 active。
        conditions.end(PICKUP_REFLEX);
      }
      lastPickupAt = Date.now();
      // 有东西捡不到/没捡完：静默一会儿，别每 1.5 秒试一次。
      if (!picked || nearbyDrops(bot, PICKUP_RADIUS).length > 0) pickupSuppressedUntil = Date.now() + PICKUP_GIVE_UP_MS;
      return;
    }
    if (name !== COMBAT_REFLEX || !combatEnabled) return;
    if (combatReflexRunning) return;
    combatReflexRunning = true;
    // 硬超时：attack 里的 pathfinder.goto 可能卡住（真机对着水里的羊卡了 113 秒），
    // 只靠循环条件兜不住，必须让底层 context.signal 真的 abort。
    const combatAbort = new AbortController();
    const forwardAbort = (): void => combatAbort.abort();
    if (signal.aborted) combatAbort.abort();
    else signal.addEventListener('abort', forwardAbort, { once: true });
    const hardTimer = setTimeout(() => combatAbort.abort(), KILLAURA_HARD_MS);
    (hardTimer as { unref?: () => void }).unref?.();
    try {
      await runKillAura(reflexContext(combatAbort.signal));
    } finally {
      clearTimeout(hardTimer);
      signal.removeEventListener('abort', forwardAbort);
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
      shutdownScript();
      clearInterval(scanTimer);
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
    scan: () => inner?.scan(),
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
