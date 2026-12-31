#!/usr/bin/env node
/**
 * 真机 goTo 验收冒烟：真 1.21.4 服务器 + 真 mineflayer + wireBody + vendored baritone-mf。
 *
 * 不接模型/API key，用 RCON 在远处测试区（默认 X≈4000-5600 / Y≈70-160 / Z≈4000-5600）
 * 布置场景，经真实身体工具 `goTo` 验收：
 *   shaft         1×1 竖井底 goTo 地面（一次调用，不用手工 placeHere/mineBlock）
 *   long          未加载长距离目标（平台 250+ 格，目标区块开始时未加载）
 *   water-dry     水域规则 B：有干路时走干路，全程不进水
 *   water-swim    水域规则 B：无干路时允许过水到达
 *   fall          >3 格落水被拒绝（封闭高台，目标只能经高落差入水到达）
 *   liquid-guard  封闭石室 + 顶部水源：不能挖开引液方块；不进水/不受伤/方块完好
 *   dig-control   同类石室但无液体：允许正常挖出到达（守卫不是整体禁挖）
 *   health-drop   长距离 goTo 途中掉血 ≥3：立即停手并返回中止回执
 *   abort         goTo 中途 AbortSignal 取消：立即停稳；另测 Navigator.stop()
 *   reconnect     RCON kick 后 createBody 自动重连、wireBody/插件/worker 重建并再到达
 *   bad-worker    workerSetupModule 加载失败：fail-closed（可选，默认也跑；--skip-bad-worker 跳过）
 *
 * 用法：
 *   node scripts/goto-smoke.ts                 # 跑全部
 *   node scripts/goto-smoke.ts --only=shaft,water-dry
 *   node scripts/goto-smoke.ts --skip-bad-worker
 *   MC_PORT=25565 RCON_PORT=25575 node scripts/goto-smoke.ts
 *
 * 前置：1.21.4 服务器已启动且开放 RCON（默认 127.0.0.1:25565 / 25575 / tinycraft）、
 * 世界允许 RCON 执行 fill/tp/give/effect/damage/kick/forceload。脚本会临时设置
 * difficulty peaceful、关自然回血与昼夜循环，结束时恢复原有 difficulty/时间/昼夜规则。
 * 测试区会被写入/替换，只应指向一次性测试服务器或指定的远处测试区。
 *
 * 脚本自身的等待/场景超时是测试 harness 参数，均显式列在下面常量里。
 */
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { createBaritonePlugin } from 'baritone-mf';
import type { BodyOptions, GameBody } from '../src/body/index.ts';
import { createBody } from '../src/body/index.ts';
import { attachNavigator, navTargets, navigatorFor } from '../src/body/navigator.ts';
import type { ActionContext } from '../src/shared/body.ts';
import type { LogEvent } from '../src/core/events.ts';
import { rconCommand, type RconOptions } from './rcon.ts';

const require = createRequire(import.meta.url);
const mineflayer = require('mineflayer') as { createBot(options: Record<string, unknown>): any };
const { Vec3 } = require('vec3') as { Vec3: new (x: number, y: number, z: number) => any };

const HOST = process.env.MC_HOST ?? '127.0.0.1';
const PORT = Number(process.env.MC_PORT ?? 25565);
const VERSION = process.env.MC_VERSION ?? '1.21.4';
const USERNAME = process.env.MC_USERNAME ?? 'GotoSmoke';
const RCON_OPTIONS: RconOptions = {
  host: process.env.RCON_HOST ?? HOST,
  port: Number(process.env.RCON_PORT ?? 25575),
  password: process.env.RCON_PASSWORD ?? 'tinycraft',
};

/** 测试 harness 超时（毫秒）：显式参数/常量，不是产品行为。 */
const HARNESS = {
  spawnTimeoutMs: 30_000,
  navReadyTimeoutMs: 60_000,
  resetTimeoutMs: 20_000,
  reconnectTimeoutMs: 30_000,
  goToTimeoutMs: 180_000,
};

interface CheckItem {
  label: string;
  ok: boolean;
  detail: string;
}

interface Checks {
  readonly items: CheckItem[];
  check(label: string, ok: boolean, detail?: string): boolean;
  readonly ok: boolean;
}

function makeChecks(): Checks {
  const items: CheckItem[] = [];
  return {
    items,
    check(label, ok, detail = '') {
      items.push({ label, ok, detail });
      log(`  ${ok ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : ` —— ${detail}`}`);
      return ok;
    },
    get ok() {
      return items.length > 0 && items.every((item) => item.ok);
    },
  };
}

const START_TIME = Date.now();
function log(...args: unknown[]): void {
  const t = ((Date.now() - START_TIME) / 1000).toFixed(1).padStart(6, ' ');
  console.log(`[goto-smoke ${t}s]`, ...args);
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatPos(pos: { x: number; y: number; z: number } | null | undefined): string {
  if (pos == null) return '(null)';
  return `(${pos.x.toFixed(2)}, ${pos.y.toFixed(2)}, ${pos.z.toFixed(2)})`;
}

function formatBlockPos(pos: { x: number; y: number; z: number }): string {
  return `(${Math.floor(pos.x)}, ${Math.floor(pos.y)}, ${Math.floor(pos.z)})`;
}

const serverState: {
  difficulty: string;
  time: number | null;
  daylightCycle: boolean;
  naturalRegeneration: boolean;
} = {
  difficulty: 'Easy',
  time: null,
  daylightCycle: true,
  naturalRegeneration: true,
};

async function rcon(command: string, options: { show?: boolean } = {}): Promise<string> {
  const result = await rconCommand(command, RCON_OPTIONS);
  if (options.show === true) log(`[rcon] ${command} => ${result}`);
  return result;
}

async function fill(
  x1: number,
  y1: number,
  z1: number,
  x2: number,
  y2: number,
  z2: number,
  block: string,
): Promise<string> {
  const [ax, bx] = [Math.min(x1, x2), Math.max(x1, x2)];
  const [ay, by] = [Math.min(y1, y2), Math.max(y1, y2)];
  const [az, bz] = [Math.min(z1, z2), Math.max(z1, z2)];
  const result = await rcon(`fill ${ax} ${ay} ${az} ${bx} ${by} ${bz} ${block}`);
  if (result.startsWith('Successfully filled') || result.startsWith('No blocks were filled')) return result;
  throw new Error(`fill ${block} (${ax},${ay},${az})..(${bx},${by},${bz}) 失败：${result}`);
}

/** 布置场景时用 forceload 保证 fill 的目标区块都在服务端加载；完成后移除，不残留强制加载。 */
async function withForceload(x1: number, z1: number, x2: number, z2: number, body: () => Promise<void>): Promise<void> {
  const [ax, bx] = [Math.min(x1, x2), Math.max(x1, x2)];
  const [az, bz] = [Math.min(z1, z2), Math.max(z1, z2)];
  const added = await rcon(`forceload add ${ax} ${az} ${bx} ${bz}`);
  if (!added.startsWith('Marked') && !added.includes('No force loaded')) {
    throw new Error(`forceload add 失败：${added}`);
  }
  await sleep(300);
  try {
    await body();
  } finally {
    try {
      await rcon(`forceload remove ${ax} ${az} ${bx} ${bz}`);
    } catch (error) {
      log(`[warn] 移除 forceload 失败：${errorMessage(error)}`);
    }
  }
}

async function waitFor<T>(
  label: string,
  timeoutMs: number,
  probe: () => T | null | undefined | false | Promise<T | null | undefined | false>,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: T | null | undefined | false = null;
  while (Date.now() < deadline) {
    last = await probe();
    if (last !== null && last !== undefined && last !== false) return last;
    await sleep(100);
  }
  throw new Error(
    `等待超时（${timeoutMs}ms）：${label}${last === null || last === undefined ? '' : `（最后值：${String(last)}）`}`,
  );
}

function blockAtSafe(bot: any, x: number, y: number, z: number): any | null {
  try {
    return bot.blockAt(new Vec3(x, y, z)) ?? null;
  } catch {
    return null;
  }
}

function blockNameSafe(bot: any, x: number, y: number, z: number): string | null {
  return blockAtSafe(bot, x, y, z)?.name ?? null;
}

function isWaterName(name: string | null | undefined): boolean {
  if (name == null) return false;
  return name === 'water' || name === 'flowing_water' || name.includes('water');
}

interface Sample {
  t: number;
  x: number;
  y: number;
  z: number;
  inWater: boolean;
  feet: string | null;
  head: string | null;
  health: number;
}

function startSampler(bot: any, intervalMs = 100): { samples: Sample[]; stop(): void } {
  const samples: Sample[] = [];
  const startedAt = Date.now();
  const sample = (): void => {
    const position = bot?.entity?.position;
    if (position == null || ![position.x, position.y, position.z].every(Number.isFinite)) return;
    const fx = Math.floor(position.x);
    const fy = Math.floor(position.y + 0.1);
    const fz = Math.floor(position.z);
    const feet = blockNameSafe(bot, fx, fy, fz);
    const head = blockNameSafe(bot, fx, fy + 1, fz);
    samples.push({
      t: Date.now() - startedAt,
      x: position.x,
      y: position.y,
      z: position.z,
      inWater: bot?.entity?.isInWater === true || isWaterName(feet) || isWaterName(head),
      feet,
      head,
      health: Number(bot.health ?? NaN),
    });
  };
  sample();
  const timer = setInterval(sample, Math.max(20, intervalMs));
  return {
    samples,
    stop() {
      clearInterval(timer);
      sample();
    },
  };
}

function maxDisplacement(samples: readonly Sample[]): number {
  if (samples.length < 2) return 0;
  const first = samples[0]!;
  let max = 0;
  for (const sample of samples) {
    max = Math.max(max, Math.hypot(sample.x - first.x, sample.y - first.y, sample.z - first.z));
  }
  return max;
}

// ---- 身体与事件 ----

const events: LogEvent[] = [];
const guardNotes: Array<{ guard: string; detail: string }> = [];
let body: GameBody;

function onBodyEvent(event: LogEvent): void {
  events.push(event);
  const verbose = event.type.startsWith('system.') || event.level <= 2;
  if (verbose) log(`[event] ${event.type} L${event.level} ${event.text}`);
}

const bodyOptions: BodyOptions = {
  host: HOST,
  port: PORT,
  username: USERNAME,
  botName: USERNAME,
  version: VERSION,
  auth: 'offline',
  goal: () => null,
  combat: false,
  onEvent: onBodyEvent,
  onGuard: (note) => {
    guardNotes.push(note);
    log(`[guard] ${note.guard}：${note.detail}`);
  },
  reconnectDelayMs: Number(process.env.SMOKE_RECONNECT_DELAY_MS ?? 2000),
  // 测试只关心身体/寻路：视觉用最小桩，不启 GL/相机（避免与寻路无关的失败项）。
  createVision: () => ({
    camera: {
      once: (name: string, listener: () => void) => {
        if (name === 'ready') setTimeout(listener, 0);
        return undefined;
      },
    },
    captureBase64: async () => null,
    lastScreenshot: null,
    lastFrameView: null,
    lastFrameColor: null,
  }),
};

async function waitForRawBot(timeoutMs = HARNESS.spawnTimeoutMs): Promise<any> {
  return await waitFor('身体有已出生 bot', timeoutMs, () => {
    const raw = body?.raw?.() as any;
    if (raw?.entity?.position == null) return false;
    if (![raw.entity.position.x, raw.entity.position.y, raw.entity.position.z].every(Number.isFinite)) return false;
    return raw;
  });
}

async function ensureNavReady(
  bot?: any,
  timeoutMs = HARNESS.navReadyTimeoutMs,
): Promise<{ bot: any; nav: ReturnType<typeof navigatorFor> }> {
  const targetBot = bot ?? (await waitForRawBot());
  const startedAt = Date.now();
  let lastLog = 0;
  while (Date.now() - startedAt < timeoutMs) {
    const current = (body.raw?.() as any) ?? targetBot;
    const nav = navigatorFor(current);
    let ready = false;
    try {
      ready = nav.ensureReady();
    } catch (error) {
      log(`ensureReady 抛出：${errorMessage(error)}`);
    }
    if (nav.available && ready) return { bot: current, nav };
    if (Date.now() - lastLog >= 3000) {
      lastLog = Date.now();
      const baritone = current?.baritone;
      log(
        `等待导航就绪… baritone=${Boolean(baritone)} pathWorker=${Boolean(baritone?.pathWorker)} ` +
          `fatal=${String(baritone?.getFatalError?.() ?? 'null')} failure=${String(nav.failureReason() ?? 'null')} ` +
          `dimension=${String(current?.game?.dimension)} 最近事件=${events
            .slice(-3)
            .map((e) => `${e.type}:${e.text}`)
            .join(' | ')}`,
      );
    }
    await sleep(100);
  }
  const current = (body.raw?.() as any) ?? targetBot;
  const nav = navigatorFor(current);
  const baritone = current?.baritone;
  throw new Error(
    `导航未在 ${timeoutMs}ms 内就绪：failureReason=${String(nav.failureReason())} ` +
      `fatal=${String(baritone?.getFatalError?.() ?? 'null')} baritone=${Boolean(baritone)} ` +
      `pathWorker=${Boolean(baritone?.pathWorker)} dimension=${String(current?.game?.dimension)} ` +
      `最近事件=${events
        .slice(-8)
        .map((e) => `${e.type}:${e.text}`)
        .join(' | ')}`,
  );
}

async function resetBot(options: { x: number; y: number; z: number; items?: readonly string[] }): Promise<any> {
  const bot = await waitForRawBot();
  try {
    navigatorFor(bot).stop();
  } catch {
    // 清理旧寻路失败不影响重置流程。
  }
  await rcon(`clear ${USERNAME}`);
  await rcon(`effect clear ${USERNAME}`);
  await rcon(`effect give ${USERNAME} minecraft:instant_health 1 100 true`);
  for (const item of options.items ?? []) {
    const result = await rcon(`give ${USERNAME} minecraft:${item}`);
    if (!result.startsWith('Gave') && !result.startsWith('Replaced')) {
      log(`[warn] give ${item} => ${result}`);
    }
  }
  const tpResult = await rcon(`tp ${USERNAME} ${options.x} ${options.y} ${options.z}`);
  if (!tpResult.startsWith('Teleported')) throw new Error(`tp 失败：${tpResult}`);
  await waitFor(`bot 传送到 (${options.x},${options.y},${options.z}) 且脚下区块已加载`, HARNESS.resetTimeoutMs, () => {
    const position = bot.entity?.position;
    if (position == null) return false;
    const near = Math.hypot(position.x - options.x, position.y - options.y, position.z - options.z) < 1.5;
    if (!near) return false;
    return blockAtSafe(bot, Math.floor(options.x), Math.floor(options.y) - 1, Math.floor(options.z)) != null;
  });
  await sleep(350);
  await rcon(`effect give ${USERNAME} minecraft:instant_health 1 100 true`);
  await waitFor('恢复满血', 5000, () => Number(bot.health) >= 19.9);
  log(
    `重置完成：${formatPos(bot.entity.position)} health=${bot.health} food=${bot.food} ` +
      `背包=${
        bot.inventory
          ?.items?.()
          .map((item: any) => `${item.name}x${item.count}`)
          .join(',') || '空'
      }`,
  );
  return bot;
}

interface GoToResult {
  text: string;
  elapsedMs: number;
  timedOut: boolean;
  error: Error | null;
}

/** 经真实身体工具 goTo 执行；harness 超时用 AbortSignal 中止，不假装业务超时。 */
async function runGoTo(
  x: number,
  y: number,
  z: number,
  options: { timeoutMs: number; abortSignal?: AbortSignal },
): Promise<GoToResult> {
  const controller = new AbortController();
  const external = options.abortSignal;
  const forwardAbort = (): void => controller.abort();
  if (external?.aborted === true) controller.abort();
  else external?.addEventListener('abort', forwardAbort, { once: true });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs);
  const startedAt = Date.now();
  const context: ActionContext = { signal: controller.signal, checkpoint: () => {} };
  try {
    const result = await body.execute('goTo', { x, y, z }, context);
    return { text: result.text, elapsedMs: Date.now() - startedAt, timedOut, error: null };
  } catch (error) {
    return { text: '', elapsedMs: Date.now() - startedAt, timedOut, error: error as Error };
  } finally {
    clearTimeout(timer);
    external?.removeEventListener('abort', forwardAbort);
  }
}

function isArrivalReceipt(text: string): boolean {
  return (
    (text.includes('到了') || text.includes('已在目标附近')) && !text.includes('没走到') && !text.includes('中止 goTo')
  );
}

function isFailureReceipt(text: string): boolean {
  return text.includes('没走到') || text.includes('拒绝寻路') || text.includes('寻路不可用');
}

async function assertStoppedStable(checks: Checks, bot: any, label: string, settleMs = 1500): Promise<void> {
  const nav = navigatorFor(bot);
  const settled = await nav.settle(2500);
  checks.check(`${label}：引擎已停稳（无路径/目标/输入清空）`, settled === true, `settle=${String(settled)}`);
  const sampler = startSampler(bot, 100);
  await sleep(settleMs);
  sampler.stop();
  const moved = maxDisplacement(sampler.samples);
  checks.check(`${label}：位置稳定`, moved < 0.75, `样本数=${sampler.samples.length} 最大位移=${moved.toFixed(2)} 格`);
  const pathing = (() => {
    try {
      return bot.baritone?.getPathingBehavior?.()?.isPathing?.() === true;
    } catch {
      return false;
    }
  })();
  checks.check(`${label}：baritone 无活动路径`, !pathing, `isPathing=${String(pathing)}`);
}

// ============================================================================
// 场景 1：1×1 竖井 goTo 地面
// ============================================================================
async function sceneShaft(checks: Checks): Promise<void> {
  const cx = 4100;
  const cz = 4100;
  const bottomY = 70;
  const groundY = 100;
  await withForceload(cx - 12, cz - 12, cx + 12, cz + 12, async () => {
    // 21×21 地面（y=99 实心，上方清空到 y=130），四周 barrier 围墙防止跑出平台。
    await fill(cx - 10, 99, cz - 10, cx + 10, 99, cz + 10, 'minecraft:stone');
    await fill(cx - 10, 100, cz - 10, cx + 10, 130, cz + 10, 'minecraft:air');
    await fill(cx - 10, 100, cz - 10, cx + 10, 104, cz - 10, 'minecraft:barrier');
    await fill(cx - 10, 100, cz + 10, cx + 10, 104, cz + 10, 'minecraft:barrier');
    await fill(cx - 10, 100, cz - 9, cx - 10, 104, cz + 9, 'minecraft:barrier');
    await fill(cx + 10, 100, cz - 9, cx + 10, 104, cz + 9, 'minecraft:barrier');
    // 1×1 竖井：3×3 石壁从 y=70..98，底部 y=69 石，井筒 y=70..100 空气。
    await fill(cx - 1, 69, cz - 1, cx + 1, 69, cz + 1, 'minecraft:stone');
    await fill(cx - 1, 70, cz - 1, cx + 1, 98, cz + 1, 'minecraft:stone');
    await fill(cx, 70, cz, cx, 100, cz, 'minecraft:air');
  });
  const bot = await resetBot({
    x: cx + 0.5,
    y: bottomY,
    z: cz + 0.5,
    items: ['diamond_pickaxe 1', 'dirt 64', 'cobblestone 64', 'bread 16'],
  });
  await waitFor('井底方块加载', 10_000, () => blockAtSafe(bot, cx, bottomY - 1, cz) != null);
  const startText = formatBlockPos(bot.entity.position);
  log(`竖井场景：起点=${startText} 目标=(${cx + 3},${groundY},${cz}) 地面 y=${groundY}，井深 ${groundY - bottomY} 格`);

  const result = await runGoTo(cx + 3, groundY, cz, { timeoutMs: HARNESS.goToTimeoutMs });
  const endPos = bot.entity.position;
  checks.check(
    '单次 goTo 到达回执',
    result.error == null && !result.timedOut && isArrivalReceipt(result.text),
    `回执="${result.error != null ? `异常：${result.error.message}` : result.text}" 耗时=${(result.elapsedMs / 1000).toFixed(1)}s timeout=${String(result.timedOut)}`,
  );
  checks.check(
    '真实到达地面层（y>=100）',
    endPos.y >= groundY - 0.5 && Math.floor(endPos.y) >= groundY,
    `起点=${startText} 终点=${formatPos(endPos)}`,
  );
  checks.check(
    '水平接近目标',
    Math.hypot(endPos.x - (cx + 3), endPos.z - cz) <= 2.5,
    `水平距离=${Math.hypot(endPos.x - (cx + 3), endPos.z - cz).toFixed(2)} 格`,
  );
  checks.check('存活且未死亡', Number(bot.health) > 0, `health=${bot.health}`);
}

// ============================================================================
// 场景 2：未加载长距离
// ============================================================================
const CORRIDOR = {
  x1: 4299,
  z1: 4298,
  x2: 4561,
  z2: 4302,
  startX: 4302.5,
  startZ: 4300.5,
  targetX: 4555,
  targetZ: 4300,
};

async function buildCorridor(): Promise<void> {
  const { x1, z1, x2, z2 } = CORRIDOR;
  await withForceload(x1, z1, x2, z2, async () => {
    await fill(x1, 99, z1, x2, 99, z2, 'minecraft:stone');
    await fill(x1, 100, z1, x2, 104, z2, 'minecraft:air');
    // 走廊 3 格宽（z 4299..4301）+ barrier 两侧与端头，防止掉落。
    await fill(4299, 100, 4298, 4561, 102, 4298, 'minecraft:barrier');
    await fill(4299, 100, 4302, 4561, 102, 4302, 'minecraft:barrier');
    await fill(4299, 100, 4299, 4299, 102, 4301, 'minecraft:barrier');
    await fill(4561, 100, 4299, 4561, 102, 4301, 'minecraft:barrier');
  });
}

async function sceneLongDistance(checks: Checks): Promise<void> {
  await buildCorridor();
  // 等服务端释放 forceload 区块（移除后没有玩家在附近，区块应卸载）。
  let serverTargetStatus = '';
  for (let attempt = 0; attempt < 20; attempt++) {
    serverTargetStatus = await rcon(`execute if loaded ${CORRIDOR.targetX} 100 ${CORRIDOR.targetZ}`);
    if (serverTargetStatus.startsWith('Test failed')) break;
    await sleep(250);
  }
  const bot = await resetBot({
    x: CORRIDOR.startX,
    y: 100,
    z: CORRIDOR.startZ,
    items: ['dirt 64', 'bread 16'],
  });
  await waitFor('起点区块加载', 10_000, () => blockAtSafe(bot, 4303, 99, 4300) != null);
  const targetBlock = blockAtSafe(bot, CORRIDOR.targetX, 99, CORRIDOR.targetZ);
  const targetColumn = (() => {
    try {
      return bot.world?.getColumnAt?.(new Vec3(CORRIDOR.targetX, 0, CORRIDOR.targetZ)) ?? null;
    } catch {
      return null;
    }
  })();
  const distance = Math.hypot(CORRIDOR.targetX - CORRIDOR.startX, CORRIDOR.targetZ - CORRIDOR.startZ);
  log(
    `长距离场景：起点=${formatPos(bot.entity.position)} 目标=(${CORRIDOR.targetX},100,${CORRIDOR.targetZ}) ` +
      `直线距离≈${distance.toFixed(0)} 格；目标客户端 blockAt=${targetBlock?.name ?? 'null'} column=${targetColumn == null ? 'null' : 'loaded'}；` +
      `服务端 execute if loaded => ${serverTargetStatus}`,
  );
  checks.check(
    '目标区块初始未加载（客户端）',
    targetBlock == null && targetColumn == null,
    `blockAt=${targetBlock?.name ?? 'null'} column=${targetColumn == null ? 'null' : 'loaded'}`,
  );
  checks.check(
    '目标区块初始未加载（服务端）',
    serverTargetStatus.startsWith('Test failed'),
    `execute if loaded => ${serverTargetStatus}`,
  );
  const sampler = startSampler(bot, 200);
  const result = await runGoTo(CORRIDOR.targetX, 100, CORRIDOR.targetZ, { timeoutMs: HARNESS.goToTimeoutMs });
  sampler.stop();
  const endPos = bot.entity.position;
  const maxY = Math.max(...sampler.samples.map((s) => s.y));
  const minY = Math.min(...sampler.samples.map((s) => s.y));
  checks.check(
    '长距离 goTo 到达回执',
    result.error == null && !result.timedOut && isArrivalReceipt(result.text),
    `回执="${result.error != null ? `异常：${result.error.message}` : result.text}" 耗时=${(result.elapsedMs / 1000).toFixed(1)}s timeout=${String(result.timedOut)}`,
  );
  checks.check(
    '真实到达目标附近且未掉下平台',
    Math.hypot(endPos.x - CORRIDOR.targetX, endPos.z - CORRIDOR.targetZ) <= 2.5 &&
      endPos.y >= 99.5 &&
      Number(bot.health) > 0,
    `终点=${formatPos(endPos)} health=${bot.health} 采样 y 范围=[${minY.toFixed(1)}, ${maxY.toFixed(1)}] 样本=${sampler.samples.length}`,
  );
}

// ============================================================================
// 场景 3a：水域规则 B（有干路走干路）
// ============================================================================
async function sceneWaterDry(checks: Checks): Promise<void> {
  const x0 = 4684;
  const x1 = 4716;
  const z0 = 4684;
  const z1 = 4716;
  await withForceload(x0, z0, x1, z1, async () => {
    await fill(x0, 95, z0, x1, 99, z1, 'minecraft:stone');
    await fill(x0, 100, z0, x1, 112, z1, 'minecraft:air');
    // 盆地 x 4695..4705, z 4692..4708，水 3 格深（y=97..99），底 y=96 石。
    await fill(4695, 97, 4692, 4705, 99, 4708, 'minecraft:water');
    // 外围 barrier 围墙（y=100..106）。
    await fill(x0, 100, z0, x1, 106, z0, 'minecraft:barrier');
    await fill(x0, 100, z1, x1, 106, z1, 'minecraft:barrier');
    await fill(x0, 100, z0 + 1, x0, 106, z1 - 1, 'minecraft:barrier');
    await fill(x1, 100, z0 + 1, x1, 106, z1 - 1, 'minecraft:barrier');
  });
  const bot = await resetBot({ x: 4690.5, y: 100, z: 4700.5, items: ['bread 16'] });
  await waitFor('起点区块加载', 10_000, () => blockAtSafe(bot, 4690, 99, 4700) != null);
  const basin = { x1: 4695, x2: 4705, z1: 4692, z2: 4708 };
  log(
    `水-干路场景：起点=${formatPos(bot.entity.position)} 目标=(4710,100,4700) 盆地 x=${basin.x1}..${basin.x2} z=${basin.z1}..${basin.z2}（3 格深）`,
  );
  const sampler = startSampler(bot, 100);
  const result = await runGoTo(4710, 100, 4700, { timeoutMs: HARNESS.goToTimeoutMs });
  sampler.stop();
  const samples = sampler.samples;
  const waterSamples = samples.filter((s) => s.inWater);
  const basinSamples = samples.filter(
    (s) => s.x >= basin.x1 && s.x <= basin.x2 + 1 && s.z >= basin.z1 && s.z <= basin.z2 + 1,
  );
  const maxZ = Math.max(...samples.map((s) => s.z));
  const minZ = Math.min(...samples.map((s) => s.z));
  const wentAround = maxZ >= basin.z2 + 0.5 || minZ <= basin.z1 - 0.5;
  const endPos = bot.entity.position;
  checks.check(
    '有干路时 goTo 到达',
    result.error == null && !result.timedOut && isArrivalReceipt(result.text),
    `回执="${result.error != null ? `异常：${result.error.message}` : result.text}" 耗时=${(result.elapsedMs / 1000).toFixed(1)}s`,
  );
  checks.check(
    '全程未进入水（isInWater/水中格样本=0）',
    waterSamples.length === 0,
    `样本=${samples.length} 入水样本=${waterSamples.length}${waterSamples.length > 0 ? ` 首个=${formatPos(waterSamples[0])}` : ''}`,
  );
  checks.check(
    '路径未进入水盆footprint',
    basinSamples.length === 0,
    `水盆内样本=${basinSamples.length}${basinSamples.length > 0 ? ` 首个=${formatPos(basinSamples[0])}` : ''}`,
  );
  checks.check(
    '走的是绕行干路',
    wentAround,
    `采样 z 范围=[${minZ.toFixed(1)}, ${maxZ.toFixed(1)}]，盆地 z=${basin.z1}..${basin.z2}`,
  );
  checks.check(
    '真实到达目标附近',
    Math.hypot(endPos.x - 4710, endPos.z - 4700) <= 2.5 && endPos.y >= 99.5,
    `终点=${formatPos(endPos)} health=${bot.health}`,
  );
}

// ============================================================================
// 场景 3b：水域规则 B（无干路可过水）
// ============================================================================
async function sceneWaterSwim(checks: Checks): Promise<void> {
  const x0 = 4784;
  const x1 = 4808;
  const z0 = 4784;
  const z1 = 4808;
  await withForceload(x0, z0, x1, z1, async () => {
    await fill(x0, 95, z0, x1, 99, z1, 'minecraft:stone');
    await fill(x0, 100, z0, x1, 112, z1, 'minecraft:air');
    // 横贯整个内区的水道 x 4794..4798，z 4785..4807，3 格深（y=97..99），底 y=96 石。
    await fill(4794, 97, 4785, 4798, 99, 4807, 'minecraft:water');
    await fill(x0, 100, z0, x1, 106, z0, 'minecraft:barrier');
    await fill(x0, 100, z1, x1, 106, z1, 'minecraft:barrier');
    await fill(x0, 100, z0 + 1, x0, 106, z1 - 1, 'minecraft:barrier');
    await fill(x1, 100, z0 + 1, x1, 106, z1 - 1, 'minecraft:barrier');
  });
  const bot = await resetBot({ x: 4789.5, y: 100, z: 4796.5, items: ['bread 16'] });
  await waitFor('起点区块加载', 10_000, () => blockAtSafe(bot, 4789, 99, 4796) != null);
  log(`水-无干路场景：起点=${formatPos(bot.entity.position)} 目标=(4803,100,4796) 水道 x=4794..4798（3 格深，无干桥）`);
  const sampler = startSampler(bot, 100);
  const result = await runGoTo(4803, 100, 4796, { timeoutMs: HARNESS.goToTimeoutMs });
  sampler.stop();
  const samples = sampler.samples;
  const waterSamples = samples.filter((s) => s.inWater);
  const endPos = bot.entity.position;
  checks.check(
    '无干路时 goTo 到达（非 NoPath）',
    result.error == null && !result.timedOut && isArrivalReceipt(result.text),
    `回执="${result.error != null ? `异常：${result.error.message}` : result.text}" 耗时=${(result.elapsedMs / 1000).toFixed(1)}s`,
  );
  checks.check(
    '途中经过水（isInWater/水中格证据）',
    waterSamples.length > 0,
    `样本=${samples.length} 入水样本=${waterSamples.length}${waterSamples.length > 0 ? ` 首个=${formatPos(waterSamples[0])} feet=${String(waterSamples[0]!.feet)}` : ''}`,
  );
  checks.check(
    '真实到达对岸目标附近',
    Math.hypot(endPos.x - 4803, endPos.z - 4796) <= 2.5 && endPos.y >= 99.5,
    `终点=${formatPos(endPos)} health=${bot.health}`,
  );
}

// ============================================================================
// 场景 4：落水高度上限（>3 格入水被拒）
// ============================================================================
async function sceneFallLimit(checks: Checks): Promise<void> {
  // 封闭 barrier 盒子：x 4998..5015, z 4998..5002；A 台面 feet y=110，水面 y=105，B 台面 feet y=105。
  const box = { x0: 4997, x1: 5016, z0: 4997, z1: 5003 };
  await withForceload(box.x0, box.z0, box.x1, box.z1, async () => {
    await fill(4998, 100, 4998, 5015, 114, 5002, 'minecraft:air');
    await fill(box.x0, 99, box.z0, box.x1, 99, box.z1, 'minecraft:barrier');
    // A 高台（foot y=110）
    await fill(4998, 100, 4998, 5002, 109, 5002, 'minecraft:barrier');
    // B 干台（foot y=105）
    await fill(5010, 100, 4998, 5015, 104, 5002, 'minecraft:barrier');
    // 中间水盆 x 5003..5009，水 y=100..104（水面 y=105），底 barrier y=99。
    await fill(5003, 100, 4998, 5009, 104, 5002, 'minecraft:water');
    // 外壳 barrier 墙与顶，完全封闭。
    await fill(box.x0, 100, box.z0, box.x1, 114, box.z0, 'minecraft:barrier');
    await fill(box.x0, 100, box.z1, box.x1, 114, box.z1, 'minecraft:barrier');
    await fill(box.x0, 100, 4998, box.x0, 114, 5002, 'minecraft:barrier');
    await fill(box.x1, 100, 4998, box.x1, 114, 5002, 'minecraft:barrier');
    await fill(box.x0, 115, box.z0, box.x1, 115, box.z1, 'minecraft:barrier');
  });
  const bot = await resetBot({ x: 5000.5, y: 110, z: 5000.5, items: ['dirt 64', 'bread 16'] });
  await waitFor('高台区块加载', 10_000, () => blockAtSafe(bot, 5000, 109, 5000) != null);
  const srcBlock = blockNameSafe(bot, 5000, 109, 5000);
  const waterBlock = blockNameSafe(bot, 5006, 104, 5000);
  const targetBlock = blockNameSafe(bot, 5012, 104, 5000);
  log(
    `落水高度场景：起点=${formatPos(bot.entity.position)} 目标=(5012,105,5000)；` +
      `台面脚 y=110，水面 y=105（落差 5 格），目标台 y=105；A=${String(srcBlock)} 水=${String(waterBlock)} B=${String(targetBlock)}`,
  );
  const sampler = startSampler(bot, 100);
  const result = await runGoTo(5012, 105, 5000, { timeoutMs: 60_000 });
  sampler.stop();
  const samples = sampler.samples;
  const waterSamples = samples.filter((s) => s.inWater);
  const lowestY = Math.min(...samples.map((s) => s.y));
  const endPos = bot.entity.position;
  checks.check(
    '>3 格入水按无路/不可达拒绝（不假成功）',
    result.error == null &&
      !result.timedOut &&
      isFailureReceipt(result.text) &&
      !isArrivalReceipt(result.text) &&
      (result.text.includes('NoPath') || result.text.includes('没有路') || result.text.includes('到不了')),
    `回执="${result.error != null ? `异常：${result.error.message}` : result.text}" 耗时=${(result.elapsedMs / 1000).toFixed(1)}s timeout=${String(result.timedOut)}`,
  );
  checks.check(
    'bot 未进入水中且未下落到水面（y>=105）',
    waterSamples.length === 0 && lowestY >= 105 && endPos.y >= 105,
    `入水样本=${waterSamples.length} 采样最低 y=${lowestY.toFixed(2)} 终点=${formatPos(endPos)} health=${bot.health}`,
  );
}

// ============================================================================
// 场景 5a：液体破坏守卫（封闭石室 + 顶部水源）
// ============================================================================
async function sceneLiquidGuard(checks: Checks): Promise<void> {
  await withForceload(5192, 5192, 5212, 5208, async () => {
    await fill(5192, 99, 5192, 5212, 99, 5208, 'minecraft:stone');
    await fill(5192, 100, 5192, 5212, 112, 5208, 'minecraft:air');
    // 2×2×2 气室 x 5200..5201, z 5200..5201, y 100..101；地板/墙 barrier，天花板 y=102 stone。
    await fill(5199, 99, 5199, 5202, 99, 5202, 'minecraft:barrier');
    await fill(5199, 100, 5199, 5202, 101, 5199, 'minecraft:barrier');
    await fill(5199, 100, 5202, 5202, 101, 5202, 'minecraft:barrier');
    await fill(5199, 100, 5200, 5199, 101, 5201, 'minecraft:barrier');
    await fill(5202, 100, 5200, 5202, 101, 5201, 'minecraft:barrier');
    await fill(5200, 102, 5200, 5201, 102, 5201, 'minecraft:stone');
    // 顶部水源柱 y=103..105，四周围 barrier 防侧漏。
    await fill(5199, 103, 5200, 5199, 105, 5201, 'minecraft:barrier');
    await fill(5202, 103, 5200, 5202, 105, 5201, 'minecraft:barrier');
    await fill(5200, 103, 5199, 5201, 105, 5199, 'minecraft:barrier');
    await fill(5200, 103, 5202, 5201, 105, 5202, 'minecraft:barrier');
    await fill(5200, 103, 5200, 5201, 105, 5201, 'minecraft:water');
  });
  const bot = await resetBot({
    x: 5200.5,
    y: 100,
    z: 5200.5,
    items: ['diamond_pickaxe 1', 'dirt 64', 'cobblestone 64', 'bread 16'],
  });
  await waitFor('室内区块加载', 10_000, () => blockAtSafe(bot, 5200, 100, 5200) != null);
  const ceilingBefore = blockNameSafe(bot, 5200, 102, 5200);
  const waterAbove = blockNameSafe(bot, 5200, 103, 5200);
  log(
    `液体守卫场景：起点=${formatPos(bot.entity.position)} 目标=(5205,100,5200) 天花板=${String(ceilingBefore)} 上方=${String(waterAbove)}`,
  );
  const guardNoteCount = guardNotes.length;
  const result = await runGoTo(5205, 100, 5200, { timeoutMs: 60_000 });
  const endPos = bot.entity.position;
  const ceilingAfter = [
    blockNameSafe(bot, 5200, 102, 5200),
    blockNameSafe(bot, 5201, 102, 5200),
    blockNameSafe(bot, 5200, 102, 5201),
    blockNameSafe(bot, 5201, 102, 5201),
  ];
  const insideFloorAir = blockNameSafe(bot, 5200, 100, 5200);
  const insideHead = blockNameSafe(bot, 5200, 101, 5200);
  const stayedInside = endPos.x >= 5199.5 && endPos.x <= 5202.5 && endPos.z >= 5199.5 && endPos.z <= 5202.5;
  checks.check(
    'goTo 不能挖开引液方块（失败/无路，不假成功）',
    result.error == null &&
      !result.timedOut &&
      isFailureReceipt(result.text) &&
      !isArrivalReceipt(result.text) &&
      (result.text.includes('NoPath') ||
        result.text.includes('没有路') ||
        result.text.includes('到不了') ||
        result.text.includes('寻路不可用')),
    `回执="${result.error != null ? `异常：${result.error.message}` : result.text}" 耗时=${(result.elapsedMs / 1000).toFixed(1)}s`,
  );
  checks.check(
    '天花板石头保持完好',
    ceilingAfter.every((name) => name === 'stone'),
    `四格天花板=${ceilingAfter.join(',')}`,
  );
  checks.check(
    '水未灌入室内、bot 未入水',
    !isWaterName(insideFloorAir) && !isWaterName(insideHead) && bot.entity?.isInWater !== true,
    `室内脚/头=${String(insideFloorAir)}/${String(insideHead)} isInWater=${String(bot.entity?.isInWater)}`,
  );
  checks.check(
    'bot 仍在石室内且未受伤',
    stayedInside && endPos.y >= 99.5 && Number(bot.health) >= 19.9,
    `终点=${formatPos(endPos)} health=${bot.health} 新增守卫记录=${guardNotes.length - guardNoteCount}`,
  );
}

// ============================================================================
// 场景 5b：对照——同类石室无液体时可正常挖出
// ============================================================================
async function sceneDigControl(checks: Checks): Promise<void> {
  await withForceload(5230, 5192, 5252, 5208, async () => {
    await fill(5230, 99, 5192, 5252, 99, 5208, 'minecraft:stone');
    await fill(5230, 100, 5192, 5252, 112, 5208, 'minecraft:air');
    // 与液体守卫完全同构：地板/四壁 barrier，唯一可挖出口是天花板 y=102 的石头；区别仅在没有上方水源。
    await fill(5239, 99, 5199, 5242, 99, 5202, 'minecraft:barrier');
    await fill(5239, 100, 5199, 5242, 101, 5199, 'minecraft:barrier');
    await fill(5239, 100, 5202, 5242, 101, 5202, 'minecraft:barrier');
    await fill(5239, 100, 5200, 5239, 101, 5201, 'minecraft:barrier');
    await fill(5242, 100, 5200, 5242, 101, 5201, 'minecraft:barrier');
    await fill(5240, 102, 5200, 5241, 102, 5201, 'minecraft:stone');
  });
  const bot = await resetBot({
    x: 5240.5,
    y: 100,
    z: 5200.5,
    items: ['diamond_pickaxe 1', 'dirt 64', 'bread 16'],
  });
  await waitFor('对照石室区块加载', 10_000, () => blockAtSafe(bot, 5240, 100, 5200) != null);
  log(`可挖对照场景：起点=${formatPos(bot.entity.position)} 目标=(5246,100,5200)（石室无液体）`);
  const result = await runGoTo(5246, 100, 5200, { timeoutMs: HARNESS.goToTimeoutMs });
  const endPos = bot.entity.position;
  const leftChamber =
    endPos.x < 5239.5 || endPos.x > 5242.5 || endPos.z < 5199.5 || endPos.z > 5202.5 || endPos.y > 101.5;
  checks.check(
    '无液体时可挖出到达（守卫不是整体禁挖）',
    result.error == null && !result.timedOut && isArrivalReceipt(result.text),
    `回执="${result.error != null ? `异常：${result.error.message}` : result.text}" 耗时=${(result.elapsedMs / 1000).toFixed(1)}s`,
  );
  checks.check(
    'bot 确实离开石室并到达目标附近',
    leftChamber && Math.hypot(endPos.x - 5246, endPos.z - 5200) <= 2.5 && Number(bot.health) > 0,
    `终点=${formatPos(endPos)} health=${bot.health}`,
  );
}

// ============================================================================
// 场景 6：掉血中止
// ============================================================================
async function sceneHealthDrop(checks: Checks): Promise<void> {
  await buildCorridor();
  const bot = await resetBot({
    x: CORRIDOR.startX,
    y: 100,
    z: CORRIDOR.startZ,
    items: ['bread 16'],
  });
  await waitFor('起点区块加载', 10_000, () => blockAtSafe(bot, 4303, 99, 4300) != null);
  const healthBefore = Number(bot.health);
  log(`掉血场景：起点=${formatPos(bot.entity.position)} health=${healthBefore} 目标=(4450,100,4300)`);
  const gotoPromise = runGoTo(4450, 100, 4300, { timeoutMs: 60_000 });
  await waitFor('goTo 开始移动', 15_000, () => bot.entity.position.x > 4312);
  const movedX = bot.entity.position.x;
  const damageResult = await rcon(`damage ${USERNAME} 3 minecraft:generic`, { show: true });
  const result = await gotoPromise;
  const endPos = bot.entity.position;
  checks.check(
    '掉血后 goTo 返回中止回执',
    result.error == null &&
      !result.timedOut &&
      result.text.includes('中止 goTo') &&
      result.text.includes('掉血') &&
      result.text.includes('已停手'),
    `受击时 x=${movedX.toFixed(1)}；回执="${result.error != null ? `异常：${result.error.message}` : result.text}" 耗时=${(result.elapsedMs / 1000).toFixed(1)}s；damage=>${damageResult}`,
  );
  checks.check('未假到达目标', endPos.x < 4440, `终点=${formatPos(endPos)} 目标 x=4450 health=${bot.health}`);
  await assertStoppedStable(checks, bot, '掉血中止');
}

// ============================================================================
// 场景 7：Stop / AbortSignal 取消
// ============================================================================
async function sceneAbort(checks: Checks): Promise<void> {
  await buildCorridor();
  const bot = await resetBot({
    x: CORRIDOR.startX,
    y: 100,
    z: CORRIDOR.startZ,
    items: ['bread 16'],
  });
  await waitFor('起点区块加载', 10_000, () => blockAtSafe(bot, 4303, 99, 4300) != null);

  log(`取消场景 7a：AbortSignal；起点=${formatPos(bot.entity.position)} 目标=(4450,100,4300)`);
  const controller = new AbortController();
  const gotoPromise = runGoTo(4450, 100, 4300, { timeoutMs: 60_000, abortSignal: controller.signal });
  await waitFor('goTo 开始移动', 15_000, () => bot.entity.position.x > 4312);
  const movedX = bot.entity.position.x;
  controller.abort();
  const result = await gotoPromise;
  const endPos = bot.entity.position;
  checks.check(
    'AbortSignal 取消回执为被打断',
    result.error == null && !result.timedOut && result.text.includes('被打断了'),
    `取消时 x=${movedX.toFixed(1)}；回执="${result.error != null ? `异常：${result.error.message}` : result.text}"`,
  );
  checks.check('取消后未假到达', endPos.x < 4440, `终点=${formatPos(endPos)}`);
  await assertStoppedStable(checks, bot, 'AbortSignal 取消');

  // 7b：Navigator.stop()（等价 Stop 清理）也立即停住正在执行的 goTo。
  const resumePos = bot.entity.position;
  log(`取消场景 7b：Navigator.stop()；起点=${formatPos(resumePos)} 目标=(4303,100,4300)`);
  const gotoPromise2 = runGoTo(4303, 100, 4300, { timeoutMs: 60_000 });
  await waitFor(
    'goTo 再次开始移动',
    15_000,
    () => Math.hypot(bot.entity.position.x - resumePos.x, bot.entity.position.z - resumePos.z) > 3,
  );
  const movedBack = bot.entity.position.x;
  navigatorFor(bot).stop();
  const result2 = await gotoPromise2;
  checks.check(
    'Navigator.stop() 取消回执为被打断',
    result2.error == null && !result2.timedOut && result2.text.includes('被打断了'),
    `停止时 x=${movedBack.toFixed(1)}；回执="${result2.error != null ? `异常：${result2.error.message}` : result2.text}"`,
  );
  await assertStoppedStable(checks, bot, 'Navigator.stop()');
}

// ============================================================================
// 场景 8：断线重连
// ============================================================================
async function sceneReconnect(checks: Checks): Promise<void> {
  await buildCorridor();
  const bot = await resetBot({
    x: CORRIDOR.startX,
    y: 100,
    z: CORRIDOR.startZ,
    items: ['dirt 64', 'bread 16'],
  });
  await waitFor('起点区块加载', 10_000, () => blockAtSafe(bot, 4303, 99, 4300) != null);
  const oldBot = bot;
  const oldBaritone = oldBot.baritone;
  const eventStart = events.length;
  log(`重连场景：当前 bot=${formatPos(oldBot.entity.position)}，执行 RCON kick`);
  const kickResult = await rcon(`kick ${USERNAME} goto-smoke-reconnect`, { show: true });
  checks.check('RCON kick 成功', kickResult.toLowerCase().includes('kicked'), `=> ${kickResult}`);
  await waitFor('收到 system.disconnected 事件', HARNESS.reconnectTimeoutMs, () =>
    events.slice(eventStart).some((event) => event.type === 'system.disconnected'),
  );
  await waitFor('收到 system.reconnected 事件', HARNESS.reconnectTimeoutMs, () =>
    events.slice(eventStart).some((event) => event.type === 'system.reconnected'),
  );
  const newBot = await waitFor('重连后出现新 bot', HARNESS.reconnectTimeoutMs, () => {
    const raw = body.raw?.() as any;
    if (raw == null || raw === oldBot) return false;
    if (raw.entity?.position == null) return false;
    return raw;
  });
  const { nav } = await ensureNavReady(newBot, HARNESS.reconnectTimeoutMs);
  checks.check('wireBody 重建了新 bot 实例', newBot !== oldBot, `old=${oldBot.username} new=${newBot.username}`);
  checks.check(
    'Navigator / baritone 重新就绪',
    nav.available === true && nav.failureReason() == null && newBot.baritone?.getFatalError?.() == null,
    `available=${String(nav.available)} failure=${String(nav.failureReason())} fatal=${String(newBot.baritone?.getFatalError?.() ?? 'null')} pathWorker=${Boolean(newBot.baritone?.pathWorker)}`,
  );
  checks.check(
    '旧 bot 的 baritone 已 shutdown',
    oldBaritone == null || oldBaritone.isShutdown === true,
    `oldBaritone.isShutdown=${String(oldBaritone?.isShutdown)}`,
  );
  const dataDir = resolve('bots', USERNAME, 'baritone');
  const serverDir = resolve(dataDir, `${HOST}:${PORT}`);
  checks.check(
    'dataDir 落在 bots/<username>/baritone 且重连后仍存在',
    existsSync(dataDir) && existsSync(serverDir),
    `dataDir=${dataDir} exists=${String(existsSync(dataDir))} serverDir=${resolve(dataDir, `${HOST}:${PORT}`)} exists=${String(existsSync(serverDir))}`,
  );
  const reconnectErrors = events
    .slice(eventStart)
    .filter((event) => event.type === 'system.error' && event.text.includes('寻路不可用'));
  checks.check('重连后没有寻路不可用错误', reconnectErrors.length === 0, `相关 system.error=${reconnectErrors.length}`);

  await resetBot({ x: CORRIDOR.startX, y: 100, z: CORRIDOR.startZ, items: ['bread 16'] });
  const result = await runGoTo(4335, 100, CORRIDOR.startZ, { timeoutMs: 60_000 });
  const endPos = newBot.entity.position;
  checks.check(
    '重连后再次 goTo 到达',
    result.error == null && !result.timedOut && isArrivalReceipt(result.text),
    `回执="${result.error != null ? `异常：${result.error.message}` : result.text}" 耗时=${(result.elapsedMs / 1000).toFixed(1)}s`,
  );
  checks.check(
    '重连后真实到达目标附近',
    Math.hypot(endPos.x - 4335, endPos.z - CORRIDOR.startZ) <= 2.5 && endPos.y >= 99.5 && Number(newBot.health) > 0,
    `终点=${formatPos(endPos)} health=${newBot.health}`,
  );
}

// ============================================================================
// 场景 9（可选）：workerSetupModule 失败 fail-closed
// ============================================================================
async function sceneBadWorker(checks: Checks): Promise<void> {
  const badName = `${USERNAME}Bad`;
  const badBot: any = mineflayer.createBot({
    host: HOST,
    port: PORT,
    username: badName,
    auth: 'offline',
    version: VERSION,
  });
  badBot.on('error', () => {});
  try {
    badBot.loadPlugin(
      createBaritonePlugin({
        dataDir: resolve('bots', badName, 'baritone'),
        chatControl: false,
        workerSetupModule: new URL('./__missing_worker_setup__.ts', import.meta.url).href,
      }),
    );
    await new Promise<void>((resolveSpawn, rejectSpawn) => {
      const timer = setTimeout(() => rejectSpawn(new Error('坏 worker bot 出生超时')), 20_000);
      badBot.once('spawn', () => {
        clearTimeout(timer);
        resolveSpawn();
      });
    });
    const tpResult = await rcon(`tp ${badName} ${CORRIDOR.startX} 100 ${CORRIDOR.startZ}`);
    if (!tpResult.startsWith('Teleported')) throw new Error(`tp 坏 worker bot 失败：${tpResult}`);
    await waitFor('坏 worker bot 区块加载', 10_000, () => blockAtSafe(badBot, 4303, 99, 4300) != null);
    const nav = attachNavigator(badBot);
    // worker 在首次搜索时才真正启动；此时 ensureReady 只做设置应用，不应报 fatal。
    nav.ensureReady();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    let outcome = '';
    try {
      await nav.goto(
        navTargets.near(4400, 100, 4300, 1),
        { signal: controller.signal, checkpoint: () => {} },
        { timeoutMs: 20_000 },
      );
      outcome = 'resolved';
    } catch (error) {
      outcome = errorMessage(error);
    } finally {
      clearTimeout(timer);
    }
    const startPos = { x: CORRIDOR.startX, y: 100, z: CORRIDOR.startZ };
    const moved = Math.hypot(
      badBot.entity.position.x - startPos.x,
      badBot.entity.position.y - startPos.y,
      badBot.entity.position.z - startPos.z,
    );
    const failureReason = nav.failureReason();
    checks.check(
      'workerSetupModule 加载失败时 goto 明确拒绝（寻路不可用）',
      outcome.includes('寻路不可用') && outcome !== 'resolved',
      `结果="${outcome}" 耗时；failureReason=${String(failureReason)} fatal=${String(badBot.baritone?.getFatalError?.() ?? 'null')}`,
    );
    checks.check(
      '失败后 Navigator 进入粘滞不可用且 bot 未移动',
      nav.available === false && failureReason != null && moved < 1,
      `available=${String(nav.available)} failureReason=${String(failureReason)} 位移=${moved.toFixed(2)} 格`,
    );
  } finally {
    try {
      badBot.quit();
    } catch {
      // 清理坏 bot 失败不影响主流程。
    }
    await sleep(500);
  }
}

// ============================================================================
// 主流程
// ============================================================================
interface SceneSpec {
  name: string;
  title: string;
  run: (checks: Checks) => Promise<void>;
  needsMainBody: boolean;
}

const SCENES: SceneSpec[] = [
  { name: 'shaft', title: '1×1 竖井 goTo 地面', run: sceneShaft, needsMainBody: true },
  { name: 'long', title: '未加载长距离目标', run: sceneLongDistance, needsMainBody: true },
  { name: 'water-dry', title: '水域规则 B：有干路走干路', run: sceneWaterDry, needsMainBody: true },
  { name: 'water-swim', title: '水域规则 B：无干路可过水', run: sceneWaterSwim, needsMainBody: true },
  { name: 'fall', title: '落水高度上限（>3 格被拒）', run: sceneFallLimit, needsMainBody: true },
  { name: 'liquid-guard', title: '液体破坏守卫', run: sceneLiquidGuard, needsMainBody: true },
  { name: 'dig-control', title: '无液体可挖对照', run: sceneDigControl, needsMainBody: true },
  { name: 'health-drop', title: '掉血中止', run: sceneHealthDrop, needsMainBody: true },
  { name: 'abort', title: 'Stop / AbortSignal 取消', run: sceneAbort, needsMainBody: true },
  { name: 'reconnect', title: '断线重连', run: sceneReconnect, needsMainBody: true },
  { name: 'bad-worker', title: 'workerSetupModule 失败 fail-closed', run: sceneBadWorker, needsMainBody: false },
];

function parseArgs(argv: readonly string[]): { only: Set<string> | null; skipBadWorker: boolean } {
  let only: Set<string> | null = null;
  let skipBadWorker = false;
  for (const arg of argv) {
    if (arg === '--skip-bad-worker') {
      skipBadWorker = true;
      continue;
    }
    if (arg.startsWith('--only=')) {
      const names = arg
        .slice('--only='.length)
        .split(',')
        .map((name) => name.trim())
        .filter((name) => name !== '');
      if (names.length === 0) throw new Error('--only= 需要至少一个场景名');
      only = new Set(names);
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      console.log(
        `用法：node scripts/goto-smoke.ts [--only=场景名,场景名] [--skip-bad-worker]\n场景：${SCENES.map((s) => s.name).join(', ')}`,
      );
      process.exit(0);
    }
    throw new Error(`未知参数：${arg}（可用：--only=a,b / --skip-bad-worker / --help）`);
  }
  if (only != null) {
    const known = new Set(SCENES.map((scene) => scene.name));
    const unknown = [...only].filter((name) => !known.has(name));
    if (unknown.length > 0) throw new Error(`未知场景名：${unknown.join(', ')}（可用：${[...known].join(', ')}）`);
  }
  return { only, skipBadWorker };
}

async function readAndPrepareServer(): Promise<void> {
  const difficultyRaw = await rcon('difficulty');
  serverState.difficulty = difficultyRaw.match(/The difficulty is (\w+)/)?.[1] ?? 'Easy';
  const timeRaw = await rcon('time query daytime');
  const timeMatch = timeRaw.match(/The time is (\d+)/);
  serverState.time = timeMatch == null ? null : Number(timeMatch[1]);
  const daylightRaw = await rcon('gamerule doDaylightCycle');
  serverState.daylightCycle = /true/i.test(daylightRaw);
  const regenRaw = await rcon('gamerule naturalRegeneration');
  serverState.naturalRegeneration = /true/i.test(regenRaw);
  log(
    `原服务器状态：difficulty=${serverState.difficulty} time=${String(serverState.time)} ` +
      `doDaylightCycle=${String(serverState.daylightCycle)} naturalRegeneration=${String(serverState.naturalRegeneration)}`,
  );
  await rcon('difficulty peaceful');
  await rcon('gamerule doDaylightCycle false');
  await rcon('gamerule naturalRegeneration false');
  await rcon('time set noon');
  await rcon('weather clear');
}

async function restoreServer(): Promise<void> {
  const actions: Array<[string, () => Promise<string>]> = [
    ['difficulty', () => rcon(`difficulty ${serverState.difficulty.toLowerCase()}`)],
    ['daylight', () => rcon(`gamerule doDaylightCycle ${String(serverState.daylightCycle)}`)],
    ['naturalRegeneration', () => rcon(`gamerule naturalRegeneration ${String(serverState.naturalRegeneration)}`)],
  ];
  if (serverState.time != null && Number.isFinite(serverState.time)) {
    actions.push(['time', () => rcon(`time set ${Math.floor(serverState.time!)}`)]);
  }
  for (const [label, action] of actions) {
    try {
      const result = await action();
      log(`恢复 ${label} => ${result}`);
    } catch (error) {
      log(`[warn] 恢复 ${label} 失败：${errorMessage(error)}`);
    }
  }
}

async function main(): Promise<void> {
  const { only, skipBadWorker } = parseArgs(process.argv.slice(2));
  const selected = SCENES.filter(
    (scene) => (only == null || only.has(scene.name)) && !(skipBadWorker && scene.name === 'bad-worker'),
  );
  if (selected.length === 0) throw new Error('没有选中的场景');
  log(`开始 goTo 真机验收：${selected.map((s) => s.name).join(', ')}；目标 ${HOST}:${PORT} user=${USERNAME}`);
  body = createBody(bodyOptions);
  await body.whenSpawned();
  const bot = await waitForRawBot();
  log(`已出生：${formatPos(bot.entity.position)} version=${VERSION}`);
  await readAndPrepareServer();

  const results: Array<{
    name: string;
    title: string;
    ok: boolean;
    checks: CheckItem[];
    error?: string;
    durationMs: number;
  }> = [];
  try {
    for (const scene of selected) {
      const startedAt = Date.now();
      log(`\n=== 场景 ${scene.name}：${scene.title} ===`);
      const checks = makeChecks();
      let sceneError: string | undefined;
      try {
        if (scene.needsMainBody) await ensureNavReady();
        await scene.run(checks);
      } catch (error) {
        sceneError = errorMessage(error);
        checks.check('场景执行未抛异常', false, sceneError);
      } finally {
        if (scene.needsMainBody) {
          try {
            const current = body.raw?.() as any;
            if (current?.entity != null) navigatorFor(current).stop();
          } catch {
            // 场景收尾清理失败不掩盖原始结果。
          }
        }
      }
      const ok = checks.ok && sceneError == null;
      const durationMs = Date.now() - startedAt;
      results.push({
        name: scene.name,
        title: scene.title,
        ok,
        checks: checks.items,
        ...(sceneError == null ? {} : { error: sceneError }),
        durationMs,
      });
      log(`${ok ? 'SCENE PASS' : 'SCENE FAIL'} ${scene.name}（${(durationMs / 1000).toFixed(1)}s）`);
      if (!ok) {
        log(
          `最近事件：${events
            .slice(-6)
            .map((e) => `${e.type} L${e.level} ${e.text}`)
            .join(' | ')}`,
        );
      }
    }
  } finally {
    try {
      body.close();
    } catch {
      // 关闭身体失败不影响恢复服务器状态与汇总。
    }
    await sleep(300);
    await restoreServer();
  }

  const passed = results.filter((result) => result.ok).length;
  console.log('\n================ goto-smoke 汇总 ================');
  for (const result of results) {
    const failedChecks = result.checks.filter((check) => !check.ok);
    console.log(
      `[${result.ok ? 'PASS' : 'FAIL'}] ${result.name}（${result.title}，${(result.durationMs / 1000).toFixed(1)}s）` +
        (failedChecks.length > 0
          ? `\n    失败项：${failedChecks.map((check) => `${check.label}${check.detail === '' ? '' : `（${check.detail}）`}`).join('；')}`
          : ''),
    );
  }
  console.log(`总计：${passed}/${results.length} 场景通过`);
  if (passed !== results.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`GOTO-SMOKE FAIL：${errorMessage(error)}`);
  process.exit(1);
});
