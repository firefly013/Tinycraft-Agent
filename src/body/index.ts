/**
 * 身体：连接、事件、快照、命令分发。
 *
 * 单进程里它就是一个模块，不是子进程。只做三件事：
 *   1. 连接（mineflayer）；
 *   2. 把原生回调翻译成事件（等级由生产者定：chat L3、扣血 L2、死亡 L4）；
 *   3. 把工具名分发到原语。
 *
 * 不做任何判断：不拦截、不筛选、不替模型决定。
 */
import { createRequire } from 'node:module';
import type { ActionContext, Body } from '../shared/body.ts';
import type { Kind, Level, LogEvent } from '../core/events.ts';
import { CHAT_REPEAT_WINDOW_MS, classifyChat } from '../core/chat.ts';
import { createBuildPrimitives } from './build.ts';
import type { McBuild } from './mcbuild.ts';
import type { PlaceOps } from './place_bot.ts';
import {
  assessCombat,
  armorPoints,
  combatPower,
  isInWaterLike,
  isSafeFrom,
  mobPower,
  rankFleeDirections,
  scanTargets,
} from './combat.ts';
import { isFood } from './food.ts';
import { isLiquidBlock, pathfinderAvoidNames } from './hazards.ts';
import { describeFindBlock } from './ores.ts';
import { makePrimitives } from './primitives.ts';
import { MLG_FALL_VELOCITY, mlgWithBest, planMlg } from './mlg.ts';
import type { MovementProfile, Primitive } from './primitives.ts';
import { renderSnapshot, snapshotFromBot } from './live_state.ts';
import { dimensionName } from '../shared/live_state.ts';
import { COMBAT_REFLEX, EAT_REFLEX, FLEE_REFLEX, MLG_REFLEX, PICKUP_REFLEX } from './reflexes.ts';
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
const pathfinder = (require('mineflayer-pathfinder') as { pathfinder: (bot: AnyBot) => void }).pathfinder;
const collectBlock = (require('mineflayer-collectblock') as { plugin: (bot: AnyBot) => void }).plugin;
const customPvpModule = require('@nxg-org/mineflayer-custom-pvp') as {
  default?: (bot: AnyBot) => void;
};
const customPvp = customPvpModule.default ?? (customPvpModule as unknown as (bot: AnyBot) => void);
const Movements = (require('mineflayer-pathfinder') as { Movements: new (bot: AnyBot) => AnyMovements }).Movements;
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const goals = (
  require('mineflayer-pathfinder') as {
    goals: { GoalNear: new (x: number, y: number, z: number, range?: number) => unknown };
  }
).goals;
const { Vec3 } = require('vec3') as { Vec3: new (x: number, y: number, z: number) => any };

/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyBot = any;
type AnyMovements = any;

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

/** 反射内部调原语用的上下文：没有检查点。 */
function reflexContext(signal: AbortSignal): ActionContext {
  return { signal, checkpoint: () => {} };
}

/**
 * 挖开这个方块之后，两格内的液体会不会经一个空气格流进来？
 *
 * 库自带的 `dontCreateFlow` 只查紧邻一格（正上方 + 四个侧面）；这里补第二步：
 * 紧邻格可流通、下方有支撑时，再看它外侧一格有没有液体。固定约 20 次 blockAt，
 * 常数开销，可以放进 A* 的 safeToBreak 里反复调用。
 */
function indirectLiquidRisk(bot: AnyBot, block: any): boolean {
  const position = block?.position;
  if (position == null) return false;
  const at = (x: number, y: number, z: number): any => {
    try {
      return bot.blockAt(new Vec3(x, y, z), false);
    } catch {
      return null;
    }
  };
  const directions = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  for (const [dx, dz] of directions) {
    const nx = position.x + dx;
    const nz = position.z + dz;
    const neighbor = at(nx, position.y, nz);
    if (neighbor == null || isLiquidBlock(neighbor)) continue;
    if (String(neighbor.boundingBox ?? '') !== 'empty') continue; // 中间格不通
    const below = at(nx, position.y - 1, nz);
    if (below == null) continue;
    if (String(below.boundingBox ?? '') !== 'block' && !isLiquidBlock(below)) continue; // 没有底，水会往下落
    for (const [ex, ez] of directions) {
      if (ex === -dx && ez === -dz) continue; // 不回头
      if (isLiquidBlock(at(nx + ex, position.y, nz + ez))) return true;
    }
  }
  return false;
}

/**
 * 最大自由度的 pathfinder 配置。
 *
 * GoTo 是核心移动工具，必须能挖穿、垫柱、跳远、从竖井/地下出来；
 * 不再保留“赶路不许挖”的第二套配置——那正是地下 NoPath 的根因。
 * 自由度的硬边界是**不掉血**：下落最多 3 格（MC 从第 4 格才开始摔伤），
 * 并避开岩浆、火、仙人掌、甜浆果、岩浆块等伤害方块；不做无碰撞自由移动。
 */
export function createMovements(bot: AnyBot): MovementProfile | null {
  try {
    const reach = new Movements(bot);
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
    const baseSafeToBreak = reach.safeToBreak.bind(reach);
    reach.safeToBreak = (block: any): boolean => baseSafeToBreak(block) && !indirectLiquidRisk(bot, block);

    // A* 默认只思考 5 秒；长距离/复杂洞穴里会假性 NoPath。给核心工具足够预算。
    if (bot.pathfinder != null) {
      bot.pathfinder.thinkTimeout = Math.max(Number(bot.pathfinder.thinkTimeout) || 0, 20_000);
      bot.pathfinder.searchRadius = -1;
    }
    bot.collectBlock.movements = reach;
    bot.pathfinder.setMovements(reach);
    return { reach };
  } catch {
    return null;
  }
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
 * 统一拦截：任何 `pathfinder.goto` 的目标点落在液体里就拒绝。
 *
 * 一处收口，模型动作、反射、脚本全部生效——不主动进水域/岩浆。
 * 高液体代价只影响“路径成本”，管不到“目标点本身在水里”；这里补上。
 */
function guardLiquidGoals(bot: AnyBot): void {
  const pathfinder = (bot as { pathfinder?: { goto?: (...args: any[]) => Promise<void> } }).pathfinder;
  if (pathfinder == null || typeof pathfinder.goto !== 'function') return;
  const original = pathfinder.goto.bind(pathfinder);
  pathfinder.goto = async (...args: any[]): Promise<void> => {
    const target = goalTarget(args[0]);
    if (target != null) {
      const feet = Math.floor(Number(bot.entity?.position?.y ?? target.y ?? 0));
      const ys = target.y == null ? [feet, feet + 1] : [target.y, target.y + 1];
      for (const y of ys) {
        const block = bot.blockAt(new Vec3(target.x, y, target.z), false);
        if (isLiquidBlock(block)) {
          throw new Error(`拒绝寻路：目标 (${target.x}, ${y}, ${target.z}) 是液体，不主动进水/岩浆`);
        }
      }
    }
    return original(...args);
  };
}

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
export function wireBody(bot: AnyBot, options: BodyOptions): GameBody {
  bot.loadPlugin(pathfinder);
  // custom-pvp：同时装上 swordpvp（近战）与 bowpvp（远程）。战斗只走它，不另建路径。
  try {
    bot.loadPlugin(customPvp);
  } catch (error: unknown) {
    console.warn('[pvp] custom-pvp 加载失败，攻击将直接报错：', error instanceof Error ? error.message : String(error));
  }
  aimPvpAtBodyCenter(bot);
  bot.loadPlugin(collectBlock);

  const emit = (type: string, kind: Kind, level: Level, text: string, payload: unknown = {}, silent = false): void => {
    options.onEvent({ type, kind, level, payload, text, ...(silent ? { silent } : {}), ts: Date.now() });
  };

  // Movements 依赖 registry 与插件注入，必须等 spawn 之后才构造；
  // 之前同步构造 100% 失败并被 catch 吞掉。
  let movements: MovementProfile | null = null;
  let liquidGuardInstalled = false;
  const initMovements = (): void => {
    // 液体目标拦截与 Movements 无关：先装，保证所有 goto 都被收口。
    if (!liquidGuardInstalled) {
      guardLiquidGoals(bot);
      liquidGuardInstalled = true;
    }
    if (movements != null) return;
    // 注册表都没有（假 bot / 插件未注入）就不算失败，等下次需要时再试。
    if (bot.registry == null) return;
    movements = createMovements(bot);
    if (movements == null) {
      emit('system.error', 'World', 2, 'Movements 初始化失败：寻路会用默认配置（可能乱挖）');
    }
  };

  let spawned = false;
  const spawnWaiters: Array<() => void> = [];
  const onSpawn = (): void => {
    spawned = true;
    initMovements();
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
            emit('system.error', 'World', 3, '视觉初始化失败（视觉是强制依赖）：相机不可用');
          });
        } catch (error: unknown) {
          visionState = 'failed';
          emit(
            'system.error',
            'World',
            3,
            `视觉初始化失败（视觉是强制依赖）：${error instanceof Error ? error.message : String(error)}`,
          );
        }
      })
      .catch((error: unknown) => {
        visionState = 'failed';
        emit(
          'system.error',
          'World',
          3,
          `视觉依赖不可用（视觉是强制依赖）：${error instanceof Error ? error.message : String(error)}`,
        );
      });
  }

  const snapshot = (): string =>
    renderSnapshot(snapshotFromBot(bot, options.goal(), options.action?.() ?? null, vision), options.snapshotSections);
  const primitives: Record<string, Primitive> = {
    ...makePrimitives(bot, { movements: () => movements }),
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

  // 聊天判级：身体只转发，classifyChat 决定 L2/L3/L4 与是否丢弃。
  const chatRepeat = new Map<string, { count: number; windowStart: number }>();
  const handleChat = (username: string, message: string, whisper: boolean): void => {
    if (username === bot.username || message === '') return;
    const key = `${username}\u0000${message}`;
    const now = Date.now();
    const seen = chatRepeat.get(key);
    let repeatCount = 0;
    if (seen != null && now - seen.windowStart < CHAT_REPEAT_WINDOW_MS) {
      repeatCount = seen.count;
      seen.count += 1;
    } else {
      chatRepeat.set(key, { count: 1, windowStart: now });
    }
    const decision = classifyChat({
      username,
      message,
      selfName: String(bot.username ?? options.username),
      whisper,
      repeatCount,
    });
    if (decision.drop === true) return;
    emit('player.chat', 'User', decision.level, decision.text, {
      username,
      message,
      whisper,
      expectReply: decision.expectReply,
    });
  };
  bot.on('chat', (username: string, message: string) => handleChat(username, message, false));
  bot.on('whisper', (username: string, message: string) => handleChat(username, message, true));
  /** 血量事件的节流：挨打时每次变化都写一条会刷屏，至少隔 2 秒。 */
  const HEALTH_EVENT_MIN_MS = 2000;
  let lastHealthEventAt = 0;
  bot.on('health', () => {
    const now = Date.now();
    if (now - lastHealthEventAt < HEALTH_EVENT_MIN_MS) return;
    lastHealthEventAt = now;
    emit('self.health', 'World', 2, `血量 ${Math.round(bot.health)}/20，饱食 ${Math.round(bot.food)}/20`);
  });
  /**
   * 服务端公屏文本（minecraft-protocol 转发的一切 chat/systemChat）原样注入。
   *
   * 不再从措辞里猜死因：死亡播报只是另一条公屏文本，模型自己读。
   * 玩家说话仍走 chat/whisper → player.chat（唯一 User 来源），这里只收系统文本，
   * 否则同一句话会进两次上下文。position 是 mineflayer 的 'chat' / 'system' / 'game_info'。
   */
  bot.on('message', (message: unknown, position?: string) => {
    if (position !== 'system') return;
    const text = typeof (message as { toString?: () => string })?.toString === 'function' ? String(message) : '';
    if (text === '') return;
    emit('chat.system', 'World', 2, `[公屏] ${text}`, { position, text });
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
    // 重生（下面那条 L3）才是模型能做事的时候，届时代价与坐标一起给。
    emit(
      'self.death',
      'World',
      5,
      `你死了，掉落物在 (${lastDeath.x},${lastDeath.y},${lastDeath.z})（${dimensionName(lastDeath.dimension)}）`,
      { x: lastDeath.x, y: lastDeath.y, z: lastDeath.z, dimension: lastDeath.dimension },
    );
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
      emit(
        'self.respawn',
        'World',
        3,
        `重生了，上次死亡在 (${died.x}, ${died.y}, ${died.z})（${dimensionName(died.dimension)}），掉落物可能还在那`,
        { dimension: current, death: died },
      );
      return;
    }
    // 传送门切换维度：mineflayer 先更新 game.dimension，再触发 spawn。
    if (current !== lastSpawnDimension) {
      const from = lastSpawnDimension;
      lastSpawnDimension = current;
      const pos = bot.entity?.position;
      const at = pos == null ? '' : `，坐标 (${Math.floor(pos.x)}, ${Math.floor(pos.y)}, ${Math.floor(pos.z)})`;
      emit('self.dimension', 'World', 3, `你到了${dimensionName(current)}（从${dimensionName(from)}）${at}`, {
        from,
        to: current,
      });
      return;
    }
    lastSpawnDimension = current;
  });
  // 被踢/出错时身体已经不可用：打断在飞的动作和请求，但**不唤醒模型**——
  // 重连成功会发 L3，那才是能做事的时候。
  bot.on('kicked', (reason: unknown) => {
    emit('system.kicked', 'World', 5, `被踢下线：${typeof reason === 'string' ? reason : JSON.stringify(reason)}`);
  });
  // EventEmitter 的 error 不接会直接抛出去杀进程。只记录不唤醒：客户端错误模型无从处置。
  bot.on('error', (error: unknown) => {
    emit('system.error', 'World', 2, `客户端出错：${error instanceof Error ? error.message : String(error)}`);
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

  // 每秒扫一次，但只有状态变化才发事件（边缘触发），不按秒刷。
  const ENGAGE_COOLDOWN_MS = 3000;
  /** 一次 KillAura 最多连续打多久：太长会把排队的模型动作也拖住。 */
  const KILLAURA_MAX_MS = 30_000;
  /** 硬上限：比循环上限多 5 秒，让还在跑的 attack/pathfinder 真的被 abort。 */
  const KILLAURA_HARD_MS = KILLAURA_MAX_MS + 5_000;
  const DROP_PICKUP_MS = 5000;
  /** 自动战斗开关：false 时 KillAura 与危险提醒都不发；手动 attack 工具仍可用。 */
  const combatEnabled = options.combat !== false;
  let lastEngageAt = 0;
  /** 反射在跑时扫描不再发 engage——否则一场仗每 3 秒往上下文写一条。 */
  let combatReflexRunning = false;
  /**
   * 危险提醒：进入危险发一次；要连续这么多次扫描都不危险才算脱离。
   *
   * 边缘触发本身是对的，但"危险"会抖（怪走两步又回来），一抖就再叫醒模型一次。
   * 同一次危险不需要第二个提醒——身体本来就没动，决定权在模型手里。
   */
  const DANGER_CLEAR_SCANS = 30;
  /** 逃跑扫描半径：覆盖末影人/恶魂的 64 格仇恨 × 1.25 的安全线。 */
  const FLEE_SCAN_RADIUS = 96;
  let dangerActive = false;
  let dangerClearScans = 0;
  let fleeRunning = false;
  let lastFleeEmitAt = 0;
  /** 进食节流：吃一口需要时间，4 秒内不重复发；只要还饿就会继续吃。 */
  const EAT_COOLDOWN_MS = 4_000;
  let lastEatAt = 0;

  /** 按威胁从高到低列出目标，给模型看的“敌方战力”顺序。 */
  const orderText = (targets: readonly ReturnType<typeof scanTargets>[number][]): string =>
    [...targets]
      .sort((a, b) => mobPower(b) - mobPower(a) || a.distance - b.distance)
      .map((target) => `${target.name}(${mobPower(target)})`)
      .join('、');

  /** 危险提醒的正文：裁决理由 + 双方战力；`suffix` 说明身体有没有动。 */
  const dangerText = (
    self: ReturnType<typeof combatSelf>,
    hostiles: ReturnType<typeof scanTargets>,
    plan: ReturnType<typeof assessCombat>,
    suffix: string,
  ): string => `危险：${plan.reason}；我战力 ${combatPower(self)}，敌方 ${orderText(hostiles)}。${suffix}`;

  const signalDanger = (
    self: ReturnType<typeof combatSelf>,
    hostiles: ReturnType<typeof scanTargets>,
    plan: ReturnType<typeof assessCombat>,
    suffix = '身体正在往怪物最少的方向撤。',
  ): void => {
    if (!combatEnabled || dangerActive) return;
    dangerActive = true;
    dangerClearScans = 0;
    emit('danger.nearby', 'World', 3, dangerText(self, hostiles, plan, suffix), {
      action: 'flee',
      ttk: plan.ttk,
      ttd: plan.ttd,
    });
  };

  /** 扫描半径内的所有敌对目标（食物不算）。 */
  const nearbyHostiles = (): ReturnType<typeof scanTargets> =>
    scanTargets(bot, FLEE_SCAN_RADIUS).filter((target) => target.kind !== 'food');

  /**
   * 撤退执行：**一直跑到安全为止**。每轮重新扫描、重算“怪物最少”的方向，
   * 走一段（6 秒上限）就重评；直到 20 格内没有敌人，或被抢占/停机。
   */
  const fleeFromDanger = async (signal: AbortSignal): Promise<void> => {
    if (bot.pathfinder?.goto == null) return;
    while (!signal.aborted) {
      const hostiles = nearbyHostiles();
      // 安全 = 每只怪都超出它自己的仇恨距离 × 1.25；不是固定的 20 格。
      if (isSafeFrom(hostiles)) return;
      const self = bot.entity?.position;
      if (self == null) return;
      const ranked = rankFleeDirections({ x: self.x, y: self.y, z: self.z }, hostiles, {
        // 不往水里跑：候选点的脚/头/脚下是液体就换方向。
        avoid: (point) => {
          for (const dy of [0, 1, -1]) {
            if (
              isLiquidBlock(bot.blockAt(new Vec3(Math.floor(point.x), Math.floor(point.y) + dy, Math.floor(point.z))))
            ) {
              return true;
            }
          }
          return false;
        },
      });
      const choice = ranked[0];
      if (choice == null) return;
      try {
        await Promise.race([
          bot.pathfinder.goto(new goals.GoalNear(choice.to.x, Math.floor(choice.to.y), choice.to.z, 2)),
          sleep(6_000),
        ]);
      } catch {
        // 走不通就下一轮重新选方向。
      }
      await sleep(150);
    }
  };

  /** 每秒一次战斗扫描：危险只提醒一次；安全时按同层目标发起 reflex.engage（静默 L5）。 */
  const scanCombat = (): void => {
    if (!combatEnabled || combatReflexRunning) return;
    if (bot.entity == null) return; // 还没出生：没有坐标就没法算战斗
    const targets = scanTargets(bot, 16);
    const hostiles = targets.filter((target) => target.kind !== 'food');
    const self = combatSelf();
    const plan = hostiles.length > 0 ? assessCombat(self, hostiles) : null;

    // 打不过：提醒一次（进入危险才发），并让身体持续撤到安全为止。
    if (plan?.action === 'flee') {
      dangerClearScans = 0;
      // 饥饿 ≤6 时根本不能疾跑，跑也跑不掉：先吃（有食物的话），吃完再撤。
      const food = Number(bot.food ?? 20);
      const mustEatFirst = food <= 6 && findFood() != null;
      signalDanger(self, hostiles, plan, mustEatFirst ? '饿得跑不动，先吃再撤。' : '身体正在往怪物最少的方向撤。');
      // 反射启动前可能有一两秒窗口；2 秒内不重复发，避免把事件队列刷爆。
      if (!mustEatFirst && !fleeRunning && Date.now() - lastFleeEmitAt > 2_000) {
        lastFleeEmitAt = Date.now();
        emit('reflex.flee', 'World', 5, `打不过，开撤：${plan.reason}`, { reflex: FLEE_REFLEX }, true);
      }
      return;
    }
    // 脱离危险要连续 30 秒（扫描 1 秒一次）都不危险才算数，避免抖动反复唤醒。
    if (dangerActive) {
      dangerClearScans += 1;
      if (dangerClearScans >= DANGER_CLEAR_SCANS) {
        dangerActive = false;
        dangerClearScans = 0;
      }
    }
    // **只打和自己同一层（水/陆）的目标**：岸上别下水追鱼/溺尸，水里也别去够岸上的怪。
    // 否则模型走在河边时身体会被抢去追水里的目标，最后被溺水反射接管。
    const wet = selfInWater();
    const sameSurface = targets.filter((target) => (target.inWater === true) === wet);
    // 同层里优先打敌人；同层没有敌人时就打同层的食物动物（狩猎补给）。
    const engageable = hostiles.length > 0 ? sameSurface.filter((target) => target.kind !== 'food') : sameSurface;
    if (engageable.length === 0) return;

    const now = Date.now();
    if (now - lastEngageAt < ENGAGE_COOLDOWN_MS) return;
    lastEngageAt = now;
    emit(
      'reflex.engage',
      'World',
      5,
      `战斗接管：${plan?.reason ?? `${engageable.length} 个近处目标，见啥打啥`}；我战力 ${combatPower(self)}，目标 ${orderText(engageable)}`,
      { reflex: COMBAT_REFLEX, action: plan?.action ?? 'engage' },
      // 静默事件：触发反射，不唤醒模型；作为一条记录写进上下文，模型下一轮能看到。
      true,
    );
  };

  /** 背包里第一件“能直接吃”的食物；没有就 null。 */
  const findFood = (): { slot: number; name: string } | null => {
    const items = (bot.inventory?.items?.() ?? []) as Array<{ name: string; slot: number }>;
    const food = items.find((item) => isFood(item.name));
    return food == null ? null : { slot: food.slot, name: food.name };
  };

  /** 低血且饱食不足以自然回血（或饿到 6 以下）时，发静默进食反射。 */
  const scanEat = (): void => {
    const health = Number(bot.health ?? 20);
    const food = Number(bot.food ?? 20);
    // 自然回血要饱食 ≥18：血少且饱食不够时才吃；饿到 6 以下无条件吃。
    const hungry = (health < 14 && food < 18) || food <= 6;
    if (!hungry) return;
    // 节流而不是“只发一次”：吃完一口仍然饿，下一轮继续吃，直到不饿或没食物。
    if (Date.now() - lastEatAt < EAT_COOLDOWN_MS) return;
    const item = findFood();
    if (item == null) return;
    lastEatAt = Date.now();
    emit(
      'reflex.eat',
      'World',
      5,
      `进食反射要接管：血 ${Math.round(health)}、饱食 ${Math.round(food)}，背包有 ${item.name}`,
      {
        reflex: EAT_REFLEX,
        food: item.name,
      },
    );
  };

  /* ── 全局自动拾取：身体空闲 + 附近无威胁时，自己走过去捡掉落物 ── */
  let lastPickupAt = 0;
  let pickupSuppressedUntil = 0;
  let pickupSignaled = false;

  const scanPickup = (): void => {
    const current = options.action?.() ?? null;
    // 模型/反射正在用身体时不抢；等它空下来再捡。
    if (current != null && current !== '空闲') return;
    const now = Date.now();
    if (now < pickupSuppressedUntil) return;
    if (now - lastPickupAt < PICKUP_INTERVAL_MS) return;
    const hostiles = scanTargets(bot, PICKUP_THREAT_RADIUS).filter((target) => target.kind !== 'food');
    if (hostiles.length > 0) {
      pickupSignaled = false;
      return;
    }
    const drops = nearbyDrops(bot, PICKUP_RADIUS, now);
    if (drops.length === 0) {
      pickupSignaled = false;
      return;
    }
    if (pickupSignaled) return;
    pickupSignaled = true;
    lastPickupAt = now;
    emit(
      'item.drop.nearby',
      'World',
      5,
      `自动拾取接管：附近 ${drops.length} 件掉落物，走过去捡起来`,
      { reflex: PICKUP_REFLEX, count: drops.length },
      // 静默：自动拾取对模型无感，不写上下文、不唤醒。
      true,
    );
  };

  const scan = (): void => {
    scanCombat();
    scanEat();
    scanPickup();
  };
  const scanTimer = setInterval(scan, 1000);
  (scanTimer as { unref?: () => void }).unref?.();

  /* ── 落地水：每 tick 检测"要摔死了"，触发最高优先级反射 ── */
  let mlgSignaled = false;
  const checkFalling = (): void => {
    const entity = bot.entity;
    if (entity == null) return;
    // 廉价快速退出：没在快速下落就别做落点/背包扫描。阈值只有 MLG_FALL_VELOCITY 一处定义。
    if (Number(entity.velocity?.y ?? 0) > MLG_FALL_VELOCITY) {
      mlgSignaled = false;
      return;
    }
    // 水、落点、背包的完整判定只在 planMlg 里回答一次。
    const plan = planMlg(bot);
    if (plan == null) {
      mlgSignaled = false;
      return;
    }
    if (mlgSignaled) return;
    mlgSignaled = true;
    // L5：打断在飞的动作、不叫醒模型——摔死这件事模型来不及处理。
    emit('reflex.mlg', 'World', 5, `高空坠落：用 ${plan.item} 落地`, { reflex: MLG_REFLEX, item: plan.item }, true);
  };
  bot.on('physicsTick', checkFalling);

  /** 战斗反射的执行体：同层目标按战力从高到低打，打到打不过就停手提醒。 */
  const runKillAura = async (context: ActionContext): Promise<void> => {
    // KillAura：见啥打啥，按目标战斗力从高到低；每杀一只顺手捡掉落。
    const deadline = Date.now() + KILLAURA_MAX_MS;
    while (!context.signal.aborted && Date.now() < deadline) {
      // 每轮重新算一次水层：追到水边就别继续追水里的目标。
      const wet = selfInWater();
      const targets = scanTargets(bot, 16).filter((target) => (target.inWater === true) === wet);
      if (targets.length === 0) {
        await pickupDrops(bot, context, { radius: 12, budgetMs: DROP_PICKUP_MS });
        return;
      }
      const hostiles = targets.filter((target) => target.kind !== 'food');
      if (hostiles.length > 0) {
        const plan = assessCombat(combatSelf(), hostiles);
        // 打到一半发现打不过：停手 + 提醒，不再做"逃 10 格"这种无效动作。
        if (plan.action === 'flee') {
          signalDanger(combatSelf(), hostiles, plan, '停手了，你定怎么处理。');
          return;
        }
      }
      const target = [...targets].sort((a, b) => mobPower(b) - mobPower(a) || a.distance - b.distance)[0];
      if (target == null) return;
      await runPrimitive('attack', { entityId: target.id }, context);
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
        mlgSignaled = false;
      }
      return;
    }
    if (name === FLEE_REFLEX) {
      fleeRunning = true;
      try {
        await fleeFromDanger(signal);
      } finally {
        fleeRunning = false;
      }
      return;
    }
    if (name === EAT_REFLEX) {
      const food = findFood();
      if (food != null) await runPrimitive('inventory', { op: 'consume', slot: food.slot }, context);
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
      }
      pickupSignaled = false;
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
      clearInterval(scanTimer);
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
          kind: 'World',
          level: 3,
          payload: {},
          text: '重连回来了，看一眼四周再继续。',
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
