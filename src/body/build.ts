/**
 * 建造原语：把一份施工计划真的执行掉。
 *
 * 两种执行器共用同一份 `.schem`：
 *   - command：`/fill` + `/setblock`，需要 op，几秒钟完成；
 *   - place：以玩家身份逐块放置（规划器 + 寻路引擎），慢，但不需要权限。
 *
 * 检查点：
 *   - command：`{ mode: 'command', index }`，index = 已发完的批次数；
 *   - place：`{ mode: 'place', index }`，index = 已完成的步骤数。
 * 两种重放都安全：命令是 replace 语义，放置前会核对世界。
 */
import { existsSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { createRequire } from 'node:module';
import { isAbortedError, isHealthDrop, isNavigationUnavailable, type ActionContext } from '../shared/body.ts';
import type { McBuild, EmitCommand, EmitPlan } from './mcbuild.ts';
import { planBuild, isAirState, satisfiesState } from './build_planner.ts';
import { resolvePlaceItem } from './place_items.ts';
import type { BuildPlan, PlacementStep, WorldView } from './build_planner.ts';
import { alreadyThere, createPlaceBot, stateOf } from './place_bot.ts';
import type { PlaceOps } from './place_bot.ts';
import { appendUndo, clearUndo, readUndo, readUndoMode, resetUndo, setUndoMode } from './undo.ts';
import type { UndoRecord } from './undo.ts';
import type { Primitive } from './primitives.ts';

const require = createRequire(import.meta.url);
const { Vec3 } = require('vec3') as { Vec3: new (x: number, y: number, z: number) => unknown };

export interface BuildDeps {
  /** 蓝图根目录（`bots/<name>/build/blueprints` 的绝对路径）。 */
  blueprintsRoot: string;
  mcBuild: McBuild;
  /** 目标 MC 版本；null 表示还不知道，执行器会拒绝施工。 */
  mc: () => string | null;
  /** 每批命令数，默认 10。 */
  batchSize?: number;
  /** 两条命令之间的间隔，默认 50ms。 */
  throttleMs?: number;
  /** 真实放置器；不给就用 mineflayer 适配器（测试注入假实现）。 */
  placeOps?: PlaceOps;
}

interface CommandCheckpoint {
  mode: 'command';
  index: number;
}

type AnyBot = {
  chat(message: string): void;
  blockAt?(position: unknown): { name?: string; getProperties?: () => Record<string, unknown> } | null;
};

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    (timer as { unref?: () => void }).unref?.();
  });

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** 蓝图 id 必须落在蓝图根目录内；id 来自模型参数，不能当路径用。 */
function blueprintDir(deps: BuildDeps, id: string): string {
  if (id === '') throw new Error('缺少 blueprint（蓝图 id）');
  const root = resolve(deps.blueprintsRoot);
  const dir = resolve(root, id);
  if (dir === root || !dir.startsWith(`${root}${sep}`)) throw new Error(`蓝图 id 越界：${id}`);
  return dir;
}

/** 从蓝图目录里拿到 `.schem` 的绝对路径；不存在就抛。 */
function schematicPath(deps: BuildDeps, id: string): { dir: string; schem: string } {
  const dir = blueprintDir(deps, id);
  const schem = join(dir, 'plan.schem');
  if (!existsSync(schem)) throw new Error(`蓝图 ${id} 没有 plan.schem（${schem}）`);
  return { dir, schem };
}

/** 给回执用的一句话：尺寸、非空气格数、命令数。 */
function describePlan(plan: EmitPlan): string {
  const { stats } = plan;
  return `${plan.size.x}x${plan.size.y}x${plan.size.z} · ${stats.nonAir} 格 · ${stats.commands} 条命令`;
}

interface ForceloadArea {
  x1: number;
  z1: number;
  x2: number;
  z2: number;
}

type ForceloadAction = 'add' | 'remove';

/**
 * 把矩形范围按 16 格区间拆成 `/forceload add|remove` 命令。
 *
 * `/forceload` 的 x/z 参数是方块坐标，起止两端都包含（服务器内部换算到对应区块，
 * 单条命令最多加载 256 个区块）。这里 x/z 每轮各前进 15，一条命令覆盖
 * `x..min(x+15, x2)` × `z..min(z+15, z2)` 至多 16×16 格的方块区域，
 * 相邻区间在边界坐标上重叠 1 格。
 */
function forceloadCommands(area: ForceloadArea, action: ForceloadAction): string[] {
  const commands: string[] = [];
  const { x1, z1, x2, z2 } = area;
  const tile = 15;
  for (let x = x1; x <= x2; x += tile) {
    for (let z = z1; z <= z2; z += tile) {
      commands.push(`/forceload ${action} ${x} ${z} ${Math.min(x + tile, x2)} ${Math.min(z + tile, z2)}`);
    }
  }
  return commands;
}

/** 找到蓝图 `.schem` 并让 mc-build 产出施工计划；失败抛可读错误。 */
async function emitPlan(
  deps: BuildDeps,
  id: string,
  origin: { x: number; y: number; z: number },
  clearAir: boolean,
): Promise<EmitPlan> {
  const { dir, schem } = schematicPath(deps, id);
  const outcome = await deps.mcBuild.emit(schem, origin, { cwd: dir, clearAir });
  if (!outcome.ok) {
    const detail = (outcome.stderr || outcome.stdout || '').trim();
    throw new Error(`施工计划失败：${detail === '' ? `mc-build 退出码 ${outcome.code}` : detail}`);
  }
  return outcome.plan;
}

/**
 * 命令模式执行：forceload → 收施工前快照 → 分批发送 → 按世界状态校验该批目标方块 → 撤 forceload。
 *
 * 世界校验是唯一成败判据（去文本匹配 B 阶段）：不再读服务器回执文本——回执依赖
 * 服务端措辞版本，世界状态不会说谎。命令是异步执行的，每批之后等一拍再校验，
 * 否则读到的是上一帧的区块。`snapshot()` 必须在区块加载后、施工前调用。
 */
async function runCommandPlan(
  bot: AnyBot,
  plan: EmitPlan,
  context: ActionContext,
  deps: BuildDeps,
  start: number,
  snapshot: () => void,
): Promise<CommandRunOutcome> {
  if (plan.ok !== true) {
    if (plan.stats.tooLong > 0) {
      throw new Error(
        `施工计划不可执行：有 ${plan.stats.tooLong} 条命令超过 ${plan.stats.maxCommandChars} 字符，服务器会拒绝。`,
      );
    }
    // 旧版 mc-build 的计划没有 ok 字段或未标记 ok=true：明确报契约不配套，不误报“有 0 条超过”。
    throw new Error('施工计划不可执行：施工计划未标记 ok=true（检查 mc-build 版本是否配套）');
  }
  const batchSize = deps.batchSize ?? 10;
  const throttle = deps.throttleMs ?? 50;
  const batches = chunk(plan.commands, batchSize);

  try {
    for (const command of forceloadCommands(plan.forceload, 'add')) {
      if (context.signal.aborted) throw new Error('aborted');
      bot.chat(command);
      await sleep(throttle);
    }
    // 区块加载之后才能读到原始方块；撤销快照必须在这个点做。
    await sleep(300);
    snapshot();
    let verified = 0;
    for (let index = start; index < batches.length; index++) {
      if (context.signal.aborted) throw new Error('aborted');
      for (const command of batches[index]) {
        bot.chat(command.text);
        await sleep(throttle);
      }
      // 命令是异步执行的：等一拍再校验，否则读到的是上一帧的区块。
      await sleep(200);
      const check = verifyRegions(bot, batches[index]);
      verified += check.checked - check.mismatched;
      if (check.mismatched > 0) {
        const first = check.first;
        const detail =
          first == null
            ? ''
            : ` 首个不符：(${first.x},${first.y},${first.z}) 预期 ${first.expected}，实际 ${first.actual}。`;
        return {
          ok: false,
          failedAt: index,
          report: `命令施工校验失败：第 ${index + 1}/${batches.length} 批，${check.mismatched}/${check.checked} 格与计划不符。${detail}已发批次是 replace 语义，重跑安全。`,
        };
      }
      context.checkpoint({ mode: 'command', index: index + 1 } satisfies CommandCheckpoint);
    }
    return {
      ok: true,
      failedAt: -1,
      report: `施工完成：${describePlan(plan)}，全部 ${batches.length} 批校验通过（${verified} 格，命令模式）`,
    };
  } finally {
    for (const command of forceloadCommands(plan.forceload, 'remove')) {
      try {
        bot.chat(command);
      } catch {
        // 清理失败不改变施工结果。
      }
    }
  }
}

interface CommandRunOutcome {
  ok: boolean;
  /** 失败发生在哪一批（0 起）；无失败为 -1。 */
  failedAt: number;
  report: string;
}

interface RegionCheck {
  checked: number;
  mismatched: number;
  first: { x: number; y: number; z: number; expected: string; actual: string } | null;
}

/**
 * 校验一批命令的目标方块与世界是否一致：satisfiesState + stateOf，与 place 模式同一套结构化比较。
 * command.state 是蓝图声明状态（可只含部分属性），按声明属性子集比较；世界一侧带完整属性与自动 shape。
 * blockAt 是区块缓存读取，无网络往返。region 来自 mc-build emit 的结构化字段——不解析命令文本。
 * 已知真机确认项：重力方块（sand/gravel）放置后会下落 → 原位校验会不符；若成问题，
 * 应由规划器处理支撑顺序，不在校验层打补丁。
 */
function verifyRegions(bot: AnyBot, batch: readonly EmitCommand[]): RegionCheck {
  let checked = 0;
  let mismatched = 0;
  let first: RegionCheck['first'] = null;
  for (const command of batch) {
    const { x1, y1, z1, x2, y2, z2 } = command.region;
    for (let y = y1; y <= y2; y++) {
      for (let z = z1; z <= z2; z++) {
        for (let x = x1; x <= x2; x++) {
          checked += 1;
          const block = bot.blockAt?.(new Vec3(x, y, z)) ?? null;
          const actual = block == null ? '区块未加载' : stateOf(block);
          if (block == null || !satisfiesState(actual, command.state)) {
            mismatched += 1;
            first ??= { x, y, z, expected: command.state, actual };
          }
        }
      }
    }
  }
  return { checked, mismatched, first };
}

/** 命令施工的撤销：用 /setblock 逐格恢复，不依赖背包材料。 */
async function runCommandUndo(
  bot: AnyBot,
  records: readonly UndoRecord[],
  context: ActionContext,
  deps: BuildDeps,
): Promise<string> {
  const throttle = deps.throttleMs ?? 50;
  const xs = records.map((record) => record.x);
  const zs = records.map((record) => record.z);
  const x1 = Math.min(...xs);
  const x2 = Math.max(...xs);
  const z1 = Math.min(...zs);
  const z2 = Math.max(...zs);
  const area = { x1, z1, x2, z2 };
  const load = forceloadCommands(area, 'add');
  const unload = forceloadCommands(area, 'remove');
  try {
    for (const command of load) {
      if (context.signal.aborted) throw new Error('aborted');
      bot.chat(command);
      await sleep(throttle);
    }
    await sleep(300);
    for (const record of records) {
      if (context.signal.aborted) throw new Error('aborted');
      const state = record.state.includes(':') ? record.state : `minecraft:${record.state}`;
      bot.chat(`/setblock ${record.x} ${record.y} ${record.z} ${state} replace`);
      await sleep(throttle);
    }
    await sleep(200);
  } finally {
    for (const command of unload) {
      try {
        bot.chat(command);
      } catch {
        // 清理失败不改变还原结果。
      }
    }
  }
  return `还原完成：${records.length} 格（命令）`;
}

/** 把放置器适配成规划器认识的只读世界视图。 */
function worldView(ops: PlaceOps): WorldView {
  return {
    at(x, y, z) {
      const state = ops.stateAt({ x, y, z });
      if (state == null) return null;
      return { state, solid: ops.solidAt({ x, y, z }) };
    },
  };
}

/** 规划阶段被跳过的格子汇总（全量列出，不截断）；无规划跳过返回空串。 */
function describePlanSkips(build: BuildPlan): string {
  if (build.skipped.length === 0) return '';
  const head = `规划跳过（${build.skipped.length} 格；蓝图共 ${build.counts.planned} 格，其中已满足 ${build.counts.satisfied} 格、计划 ${build.steps.length} 步）：`;
  const lines = build.skipped.map((item) => `(${item.x},${item.y},${item.z}) ${item.reason}`);
  return `${head}\n${lines.join('\n')}`;
}

/** 逐块放置：单块失败跳过，连续 10 块失败整体停（设计 Q25）。 */
async function runPlacePlan(
  ops: PlaceOps,
  steps: readonly PlacementStep[],
  context: ActionContext,
  start: number,
  record: (pos: { x: number; y: number; z: number }, state: string) => void,
): Promise<string> {
  let placed = 0;
  let skipped = 0;
  let consecutive = 0;
  const details: string[] = [];

  for (let index = start; index < steps.length; index++) {
    if (context.signal.aborted) throw new Error('aborted');
    const step = steps[index];
    const current = ops.stateAt(step);
    if (alreadyThere(current, step.state)) {
      context.checkpoint({ mode: 'place', index: index + 1, total: steps.length });
      continue;
    }
    if (current != null) record(step, current);
    try {
      // 先走到位再挖/装备/放：mineflayer 的 dig 只等本地计时、不校验距离（远处白挖），
      // 且 digLiquidRisk 必须在人已就位的动作时刻判定（ops.dig 内部重新判）；寻路引擎
      // 移动时会重排快捷栏（allowInventory），装备放在 reach 之后才不会被换出。
      await ops.reach(step, context);
      if (step.clear) await ops.dig(step);
      await ops.equip(step.item);
      await ops.place(step, step.state);
      if (!alreadyThere(ops.stateAt(step), step.state)) throw new Error('放完状态不符');
      placed += 1;
      consecutive = 0;
    } catch (error: unknown) {
      if (context.signal.aborted || isAbortedError(error)) throw new Error('aborted');
      const reason = error instanceof Error ? error.message : String(error);
      if (isHealthDrop(error) || isNavigationUnavailable(error)) {
        // 掉血/寻路不可用是中止信号：不得跳过当前块继续移动/放置后续块。
        details.push(`(${step.x},${step.y},${step.z}) ${reason}`);
        const head = `施工中断：${reason}。已放置 ${placed}，跳过 ${skipped}（逐块放置，停在第 ${index + 1}/${steps.length} 步）。`;
        return details.length === 0 ? head : `${head}\n${details.join('\n')}`;
      }
      skipped += 1;
      consecutive += 1;
      details.push(`(${step.x},${step.y},${step.z}) ${reason}`);
    }
    context.checkpoint({ mode: 'place', index: index + 1, total: steps.length });
    if (consecutive >= 10) {
      const head = `施工中断：连续失败 ${consecutive} 块。已放置 ${placed}，跳过 ${skipped}。`;
      return details.length === 0 ? head : `${head}\n${details.join('\n')}`;
    }
  }

  const head = `施工完成：计划 ${steps.length} 步，放置 ${placed}，跳过 ${skipped}（逐块放置）`;
  return details.length === 0 ? head : `${head}\n跳过明细：\n${details.join('\n')}`;
}

/**
 * 建造原语：BuildAt（施工）与 UndoBuild（还原）。
 *
 * 每次施工先重置撤销日志；命令模式在命令前按世界现状记快照，逐块模式在每块
 * 改动前记录旧状态。两种模式的重做/撤销都以“世界现状”为准，不重放盲命令。
 */
export function createBuildPrimitives(bot: AnyBot, deps: BuildDeps): Record<string, Primitive> {
  const ops = deps.placeOps ?? createPlaceBot(bot);

  /**
   * 施工主流程；`start` 是续做时已经完成的批次数/步骤数。`resumeMode` 是检查点记录的
   * 模式（降级后续做不得回命令模式）；`resumeTotal` 是逐块检查点记录的当时步骤总数，
   * 用于在续做重新规划后把索引对齐到去掉已满足格子的新步骤列表。
   */
  const execute = async (
    args: Record<string, unknown>,
    context: ActionContext,
    start: number,
    resumeMode?: 'command' | 'place',
    resumeTotal?: number,
  ): Promise<string> => {
    const version = deps.mc();
    if (version == null) throw new Error('不知道目标 MC 版本：在 bot.json 写 mc.version，或先连上服务器');
    if (!existsSync(deps.blueprintsRoot)) throw new Error(`蓝图目录不存在：${deps.blueprintsRoot}`);

    const id = String(args.blueprint ?? '');
    const x = Number(args.x);
    const y = Number(args.y);
    const z = Number(args.z);
    if (![x, y, z].every(Number.isInteger)) throw new Error('x/y/z 必须是整数');

    const requested = args.mode === 'command' ? 'command' : args.mode === 'place' ? 'place' : null;
    // 模式选择（去文本匹配 B 阶段）：probeOp 已删除——command 是默认乐观模式，世界校验定成败；
    // 被拒时自动降级逐块放置。显式 mode 被尊重：显式要 command 就不降级。
    const mode = resumeMode ?? requested ?? 'command';
    const plan = await emitPlan(deps, id, { x, y, z }, mode === 'command' && args.clearAir !== false);

    const dir = blueprintDir(deps, id);
    // 续做保留第一次施工前的快照（已记录的格子把原状态带回）：新施工才重置。
    const freshStart = resumeMode == null && start === 0;
    if (freshStart) resetUndo(dir, mode);
    const seen = new Set<string>(freshStart ? [] : readUndo(dir).map((item) => `${item.x},${item.y},${item.z}`));
    const record = (pos: { x: number; y: number; z: number }, state: string): void => {
      const key = `${pos.x},${pos.y},${pos.z}`;
      if (seen.has(key)) return;
      seen.add(key);
      appendUndo(dir, { x: pos.x, y: pos.y, z: pos.z, state });
    };

    const snapshot = (): void => {
      for (const block of plan.blocks) {
        const current = ops.stateAt(block);
        // 快照判断“世界是否会被改到”用完整默认状态：世界若带非默认自动属性（如 outer_left）
        // 而完整默认目标是 straight，要记录原状态；世界已等于完整默认状态则不记。
        const fullTarget = block.fullState ?? block.state;
        if (current != null && !satisfiesState(current, fullTarget)) record(block, current);
      }
    };

    /** 逐块放置分支：planBuild 排步骤 → 执行（材料不足不开工；逐块 alreadyThere 校验）。 */
    const runPlace = async (placePlan: EmitPlan, placeStart: number): Promise<string> => {
      const build = planBuild(placePlan.blocks, {
        world: worldView(ops),
        inventory: ops.inventory(),
        mcVersion: version,
      });
      if (build.missing.length > 0) {
        const lines = build.missing.map((entry) => `${entry.item} 需要 ${entry.need}，只有 ${entry.have}`);
        return `材料不足，未开工：\n${lines.join('\n')}`;
      }
      // 续做时重新规划的步骤列表会剔除已经满足目标的格子而变短；直接沿用旧索引会跳过未处理的块。
      let placeIndex = placeStart;
      if (resumeMode === 'place' && resumeTotal != null) {
        const removed = Math.max(0, resumeTotal - build.steps.length);
        placeIndex = Math.max(0, placeStart - removed);
      }
      placeIndex = Math.min(placeIndex, build.steps.length);
      context.checkpoint({ mode: 'place', index: placeIndex, total: build.steps.length });
      const stop = (): void => ops.stop();
      context.signal.addEventListener('abort', stop, { once: true });
      try {
        const report = await runPlacePlan(ops, build.steps, context, placeIndex, record);
        const planSkips = describePlanSkips(build);
        return planSkips === '' ? report : `${report}\n${planSkips}`;
      } finally {
        context.signal.removeEventListener('abort', stop);
      }
    };

    if (mode === 'place') return runPlace(plan, start);

    const outcome = await runCommandPlan(bot, plan, context, deps, start, snapshot);
    if (outcome.ok || requested != null) return outcome.report;
    // 命令被世界拒绝（无权限/命令无效）：自动降级逐块放置。撤销记录保留（前态已记、
    // seen 去重防重复），只改写模式标记——无 op 时 /setblock 式还原走不通，还原必须走 place 式。
    // 立即落 place 模式检查点：避免降级后在第一个逐块步骤前被抢占时仍按旧 command 检查点续做。
    setUndoMode(dir, 'place');
    context.checkpoint({ mode: 'place', index: 0 });
    const placePlan = await emitPlan(deps, id, { x, y, z }, false);
    const placeReport = await runPlace(placePlan, 0);
    return `${outcome.report}\n降级为逐块放置：${placeReport}`;
  };

  const BuildAt = (args: Record<string, unknown>, context: ActionContext): Promise<string> => execute(args, context, 0);
  const resume = (args: Record<string, unknown>, context: ActionContext, checkpoint: unknown): Promise<string> => {
    const cp = (checkpoint ?? {}) as { mode?: unknown; index?: unknown; total?: unknown };
    const index = typeof cp.index === 'number' ? Number(cp.index) : 0;
    const total = typeof cp.total === 'number' && Number.isFinite(cp.total) ? Number(cp.total) : undefined;
    // 检查点模式优先：command→place 降级后检查点是 {mode:'place'}，续做不得回命令模式。
    const resumeMode = cp.mode === 'place' || cp.mode === 'command' ? cp.mode : undefined;
    return execute(args, context, index, resumeMode, total);
  };

  const UndoBuild = async (args: Record<string, unknown>, context: ActionContext): Promise<string> => {
    const id = String(args.blueprint ?? '');
    const dir = blueprintDir(deps, id);
    const records = readUndo(dir);
    if (records.length === 0) return `没有可还原的现场：${id}`;

    const mode = readUndoMode(dir);
    if (mode === 'command') {
      const text = await runCommandUndo(bot, records, context, deps);
      clearUndo(dir);
      return text;
    }

    const version = deps.mc();
    if (version == null) return '还原失败：还不知道目标 MC 版本，无法按逐块方式还原';

    const stop = (): void => ops.stop();
    context.signal.addEventListener('abort', stop, { once: true });
    let restored = 0;
    let skipped = 0;
    let fatal: string | null = null;
    try {
      for (const record of records.reverse()) {
        if (context.signal.aborted) throw new Error('aborted');
        try {
          const current = ops.stateAt(record);
          const needDig = current != null && !isAirState(current);
          if (isAirState(record.state)) {
            if (needDig) {
              await ops.reach(record, context);
              await ops.dig(record);
              const after = ops.stateAt(record);
              if (after == null || !isAirState(after)) throw new Error('挖完状态不符：目标应为空气');
            }
          } else {
            if (current != null && alreadyThere(current, record.state)) continue;
            // 先解析物品再挖：解析失败时不破坏现场原方块。
            const resolved = resolvePlaceItem(record.state, version);
            if ('reason' in resolved) throw new Error(`无法确定还原物品：${resolved.reason}`);
            // 与施工同一顺序：先走到位，再挖/装备/放——避免远处挖（dig 不校验距离、
            // 液体风险须在动作时刻判定）和寻路重排快捷栏把已装备方块换出。
            await ops.reach(record, context);
            if (needDig) await ops.dig(record);
            await ops.equip(resolved.item);
            await ops.place(record, record.state);
            if (!alreadyThere(ops.stateAt(record), record.state)) throw new Error('放完状态不符');
          }
          restored += 1;
        } catch (error: unknown) {
          if (context.signal.aborted || isAbortedError(error)) throw new Error('aborted');
          if (isHealthDrop(error) || isNavigationUnavailable(error)) {
            fatal = error instanceof Error ? error.message : String(error);
            break;
          }
          skipped += 1;
        }
      }
    } finally {
      context.signal.removeEventListener('abort', stop);
    }
    if (fatal != null) {
      // 中止时未还原完，保留撤销快照供续做；不冒充还原完成。
      return `还原中断：${fatal}。已还原 ${restored} 格，跳过 ${skipped} 格（剩余快照保留）。`;
    }
    if (skipped === 0) {
      clearUndo(dir);
      return `还原完成：${restored} 格，跳过 ${skipped}`;
    }
    return `还原完成：${restored} 格，跳过 ${skipped}（现场快照已保留，可重试）`;
  };

  return {
    BuildAt: Object.assign(BuildAt, { resume }) as Primitive,
    UndoBuild: UndoBuild as Primitive,
  };
}
