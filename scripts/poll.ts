/**
 * 外部脚本（monitor / supervise / self supervisor）共享的纯函数。
 *
 * 脚本自身是顶层循环、无法 import 直测，所以把可判定的逻辑都沉到这里：
 * 忙闲与动作时长、CLI 参数解析、日志窗口增量定位、预算判定、重启计数与状态机。
 * 展示文本不参与任何判定（那是 M2 与 monitor 卡死检测失效的共同根因）。
 */
import { basename, resolve } from 'node:path';
import { parseBudgetState } from '../src/agent/budget.ts';
import type { ParsedBudgetState } from '../src/agent/budget.ts';
import type { CurrentAction } from '../src/agent/runner.ts';

export interface PollTiming {
  busy: boolean;
  /** 动作名；空闲时为「空闲」。仅用于展示与变化日志，不承载判定。 */
  name: string;
  /** 动作已运行秒数；由服务器侧 startedAt 直算，无需客户端变化检测。 */
  heldSec: number;
}

/** 忙闲与时长：唯一结构化来源是 /status 的 action（null = 空闲）。 */
export function actionTiming(action: CurrentAction | null, now: number): PollTiming {
  return {
    busy: action != null,
    name: action?.name ?? '空闲',
    heldSec: action == null ? 0 : Math.max(0, Math.round((now - action.startedAt) / 1000)),
  };
}

/**
 * 严格解析整段 argv：只接受 allowed 里列出的 --name，拒绝未知参数、重复参数、
 * 位置参数、未知短选项与缺值，报错带出具体参数名/原始 token。
 */
function parseArgv(argv: readonly string[], allowed: readonly string[]): Map<string, string> {
  const allowedNames = new Set(allowed);
  const values = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg.startsWith('--')) {
      const equals = arg.indexOf('=');
      const flag = equals === -1 ? arg : arg.slice(0, equals);
      const name = flag.slice(2);
      if (!allowedNames.has(name)) throw new Error(`未知参数 ${flag}`);
      if (values.has(name)) throw new Error(`参数 ${flag} 重复`);
      if (equals !== -1) {
        const value = arg.slice(equals + 1);
        if (value === '') throw new Error(`参数 ${flag} 缺少值`);
        values.set(name, value);
      } else {
        const value = argv[index + 1];
        if (value == null || value === '' || value.startsWith('--')) {
          throw new Error(`参数 ${flag} 缺少值`);
        }
        values.set(name, value);
        index += 1;
      }
      continue;
    }
    if (arg.startsWith('-') && arg !== '-') {
      throw new Error(`未知短选项 ${arg}`);
    }
    throw new Error(`未知位置参数 ${JSON.stringify(arg)}`);
  }
  return values;
}

function textValue(values: ReadonlyMap<string, string>, name: string, fallback: string): string {
  return values.get(name) ?? fallback;
}

export interface NumberArgBounds {
  min?: number;
  max?: number;
  integer?: boolean;
}

function parseNumber(raw: string, name: string, bounds: NumberArgBounds): number {
  const text = raw.trim();
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(text)) {
    throw new Error(`参数 --${name} 不是合法数字：${JSON.stringify(raw)}`);
  }
  const value = Number(text);
  if (!Number.isFinite(value)) {
    throw new Error(`参数 --${name} 不是合法数字：${JSON.stringify(raw)}`);
  }
  if (bounds.integer === true && !Number.isInteger(value)) {
    throw new Error(`参数 --${name} 必须是整数：${JSON.stringify(raw)}`);
  }
  if (bounds.min != null && value < bounds.min) {
    throw new Error(`参数 --${name} 不能小于 ${bounds.min}（收到 ${JSON.stringify(raw)}）`);
  }
  if (bounds.max != null && value > bounds.max) {
    throw new Error(`参数 --${name} 不能大于 ${bounds.max}（收到 ${JSON.stringify(raw)}）`);
  }
  return value;
}

function numberValue(
  values: ReadonlyMap<string, string>,
  name: string,
  fallback: number,
  bounds: NumberArgBounds,
): number {
  const raw = values.get(name);
  return raw === undefined ? fallback : parseNumber(raw, name, bounds);
}

/** 读 `--name value` 或 `--name=value`；未出现返回 fallback，其余（未知/重复/位置/短选项/缺值）直接报错。 */
export function argValue(argv: readonly string[], name: string, fallback: string): string;
export function argValue(argv: readonly string[], name: string): string | undefined;
export function argValue(argv: readonly string[], name: string, fallback?: string): string | undefined {
  const values = parseArgv(argv, [name]);
  return values.get(name) ?? fallback;
}

/** 解析单个数值参数并显式校验；非法值立即抛错，绝不落成 NaN 让阈值静默失效。 */
export function numberArg(
  argv: readonly string[],
  name: string,
  fallback: number,
  bounds: NumberArgBounds = {},
): number {
  return numberValue(parseArgv(argv, [name]), name, fallback, bounds);
}

export interface MonitorConfig {
  port: number;
  intervalMs: number;
  stuckSec: number;
  logDir: string;
}

/** monitor 的 CLI 配置：保留默认值与文档最小值语义。 */
export function parseMonitorConfig(argv: readonly string[], bot: string | undefined): MonitorConfig {
  const values = parseArgv(argv, ['port', 'interval', 'stuck', 'logdir']);
  return {
    port: numberValue(values, 'port', 39002, { min: 1, max: 65535, integer: true }),
    intervalMs: numberValue(values, 'interval', 2000, { min: 500, integer: true }),
    stuckSec: numberValue(values, 'stuck', 600, { min: 60, integer: true }),
    logDir: textValue(values, 'logdir', `bots/${bot ?? 'agent'}/logs`),
  };
}

export interface SuperviseConfig {
  port: number;
  stuckSec: number;
  restartLimit: number;
  logDir: string;
}

/** supervise 的 CLI 配置：保留默认值与文档最小值语义。 */
export function parseSuperviseConfig(argv: readonly string[], bot: string | undefined): SuperviseConfig {
  const values = parseArgv(argv, ['port', 'stuck', 'restart-limit', 'logdir']);
  return {
    port: numberValue(values, 'port', 39002, { min: 1, max: 65535, integer: true }),
    stuckSec: numberValue(values, 'stuck', 600, { min: 60, integer: true }),
    restartLimit: numberValue(values, 'restart-limit', 8, { min: 1, integer: true }),
    logDir: textValue(values, 'logdir', `bots/${bot ?? 'agent'}/logs`),
  };
}

export interface SelfSupervisorConfig {
  worktree: string;
  branch: string;
  crashDelayMs: number;
  maxCrashes: number;
}

/** self supervisor 的 CLI 配置；worktree 默认与主仓同级目录。 */
export function parseSelfSupervisorConfig(argv: readonly string[], cwd: string): SelfSupervisorConfig {
  const values = parseArgv(argv, ['worktree', 'branch', 'crash-delay-ms', 'max-crashes']);
  const mainRepo = resolve(cwd);
  const worktreeArg = values.get('worktree');
  return {
    worktree:
      worktreeArg == null ? resolve(mainRepo, '..', `${basename(mainRepo)}-self`) : resolve(mainRepo, worktreeArg),
    branch: textValue(values, 'branch', 'self/auto'),
    crashDelayMs: numberValue(values, 'crash-delay-ms', 3000, { min: 0, integer: true }),
    maxCrashes: numberValue(values, 'max-crashes', 3, { min: 1, integer: true }),
  };
}

export interface LogWindow {
  /** 物理连续行（包含空行），下标 i 对应物理绝对行号 startLine + i。 */
  lines: readonly string[];
  /** 窗口首行的物理绝对行号（/logs 的 startLine）。 */
  startLine: number;
  /** 当前日志文件标识（路径 + stat mtime/size 等），跨天/截断/重写时变化。 */
  fileKey: string;
}

export interface LogCursor {
  /** 已处理到的物理绝对行号；null = 尚未读过任何行。 */
  lastLine: number | null;
  /** 上一份响应所属文件的 fileKey；null = 尚未记录。 */
  fileKey: string | null;
}

export type LogWindowPlan =
  { action: 'emit'; startIndex: number } | { action: 'refetch' } | { action: 'reset-and-refetch' };

/**
 * 日志窗口增量定位：按物理绝对行号续读，不按整行内容，也不按过滤空行后的编号。
 *
 * - 首 poll 展示窗口全部行（调用方应拉取完整日志）；
 * - fileKey 变化（换日/重写）、窗口为空、窗口结束不超过游标（截断/重写）→
 *   reset-and-refetch：调用方必须重拉完整 `/logs` 并从 0 重放，不能只重放 tail 窗口；
 * - 窗口越过未读行（tail 固定窗口遇到日志爆发）→ refetch：重拉完整日志后从游标续读；
 * - 窗口连续覆盖游标之后的行 → 从对应下标续读；空行占物理行号，所以空行跨窗口也成立。
 */
export function planLogWindow(cursor: LogCursor, logWindow: LogWindow): LogWindowPlan {
  const { lines, startLine, fileKey } = logWindow;
  if (cursor.lastLine == null) return { action: 'emit', startIndex: 0 };
  if (cursor.fileKey != null && cursor.fileKey !== fileKey) return { action: 'reset-and-refetch' };
  if (lines.length === 0) return { action: 'reset-and-refetch' };
  if (startLine + lines.length <= cursor.lastLine) return { action: 'reset-and-refetch' };
  if (startLine > cursor.lastLine + 1) return { action: 'refetch' };
  return { action: 'emit', startIndex: cursor.lastLine + 1 - startLine };
}

/** 文档化的 /status 无响应保护：单次请求最多等到距上次成功满 limitMs 的时刻。 */
export interface StatusProbeBudget {
  /** 本次请求可用的 Abort 预算（毫秒）；到点即中止，不会无限挂起。 */
  timeoutMs: number;
  /** 已经达到无响应上限：本次失败即应强杀子进程。 */
  unresponsive: boolean;
}

export function statusProbeBudget(lastOkAt: number, now: number, limitMs: number): StatusProbeBudget {
  const elapsed = Math.max(0, now - lastOkAt);
  return { timeoutMs: Math.max(0, limitMs - elapsed), unresponsive: elapsed >= limitMs };
}

/**
 * 原样缩进展示一行日志：不跳过 debug/request，不抽取字段，
 * 完整保留 JSON 全部字段（包括 payload）与非 JSON 原文。
 */
export function formatLogLine(raw: string): string {
  return `  ${raw}`;
}

export type SelfBudgetState = { ok: true; exhausted: boolean } | { ok: false; reason: string };

/**
 * 判定 self worktree 的预算状态，解析/校验复用 src/agent/budget.ts 的 parseBudgetState
 * （字段类型、非负安全整数、原始数字写法等与主进程完全一致，绝不比主进程宽松）。
 *
 * 停机标记存在 → 已耗尽；预算文件尚未写入（raw=null）→ 未耗尽；
 * 文件损坏/字段非法、或 `exhausted:true` 与 used/limit 推导结果不一致 → 明确报错，
 * 由调用方 fail-closed 停机并写 bugs.jsonl，绝不当成“未耗尽”放行。
 */
export function evaluateSelfBudget(stopMarker: boolean, raw: string | null): SelfBudgetState {
  if (stopMarker) return { ok: true, exhausted: true };
  if (raw == null) return { ok: true, exhausted: false };
  let state: ParsedBudgetState;
  try {
    state = parseBudgetState(raw);
  } catch (error: unknown) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
  const stored = JSON.parse(raw) as { exhausted?: unknown };
  const derived = state.limit > 0 && state.used >= state.limit;
  if (stored.exhausted === true && !derived) {
    return {
      ok: false,
      reason: `exhausted=true 与 used=${state.used}/limit=${state.limit} 不一致`,
    };
  }
  return { ok: true, exhausted: derived };
}

export interface RestartCount {
  count: number;
  exhausted: boolean;
}

/** supervise 的累计重启：第 limit+1 次（超过 --restart-limit）才放弃，与文档一致。 */
export function accumulateRestart(previous: number, limit: number): RestartCount {
  const count = previous + 1;
  return { count, exhausted: count > limit };
}

/** self supervisor 的连续崩溃：达到 --max-crashes 即停机；成功 Restart 后由调用方清零。 */
export function accumulateCrash(previous: number, maxCrashes: number): RestartCount {
  const count = previous + 1;
  return { count, exhausted: count >= maxCrashes };
}

export type SelfSupervisorPhase = 'initial' | 'running' | 'crash-delay' | 'stopped';

/**
 * self supervisor 的单一状态机状态：
 * 子进程要么由当前代次持有（running），要么处于崩溃延迟等待（crash-delay），
 * 或已经彻底停机（stopped）。旧子进程的 exit、过期定时器都因代次/阶段不匹配被忽略，
 * 因此任一时刻最多只会有一次 spawn。
 */
export interface SelfSupervisorState {
  phase: SelfSupervisorPhase;
  /** 连续崩溃次数（自上次成功 Restart 以来）。 */
  crashes: number;
  /** 当前（或最后一次）子进程代次；每次 spawn 递增。 */
  generation: number;
  /** 已收到但尚未随子进程退出生效的重启请求（提交号）。 */
  pendingRestart: string | null;
  /** 当前 crash-delay 定时器对应的代次；无定时器为 null。 */
  timerGeneration: number | null;
}

export function initialSelfSupervisorState(): SelfSupervisorState {
  return { phase: 'initial', crashes: 0, generation: 0, pendingRestart: null, timerGeneration: null };
}

export interface SelfSupervisorOptions {
  crashDelayMs: number;
  maxCrashes: number;
}

export type SelfSupervisorEvent =
  | { type: 'start' }
  | { type: 'restart-request'; request: string }
  | { type: 'timer'; generation: number }
  | { type: 'exit'; generation: number; code: number | null; signal: string | null }
  | { type: 'shutdown'; reason: string; exitCode: number };

export type SelfSupervisorEffect =
  | { type: 'spawn'; generation: number; reason: 'initial' | 'restart' | 'crash' }
  | { type: 'kill-child'; signal: 'SIGTERM' }
  | { type: 'schedule-timer'; generation: number; delayMs: number }
  | { type: 'cancel-timer' }
  | { type: 'crash'; generation: number; code: number | null; signal: string | null; reason: string }
  | { type: 'shutdown'; reason: string; exitCode: number; killChild: boolean };

export interface SelfSupervisorTransition {
  state: SelfSupervisorState;
  effects: SelfSupervisorEffect[];
}

function unchanged(state: SelfSupervisorState): SelfSupervisorTransition {
  return { state, effects: [] };
}

/**
 * self supervisor 状态转移（纯函数）：返回新状态与需要执行的副作用。
 *
 * - 子进程异常退出：记录一次连续崩溃 → 达到上限停机，否则进入 crash-delay；
 * - 崩溃延迟期间收到 Restart：取消定时器、清零崩溃计数并立刻重启；
 * - 运行中收到 Restart：挂起 pendingRestart 并 SIGTERM 旧子进程，旧子进程退出后才启动新进程；
 * - 子进程带 pendingRestart 退出：清零崩溃计数并启动新进程（成功 Restart）；
 * - 过期的 exit / timer 事件（代次或阶段不匹配）一律忽略。
 */
export function transitionSelfSupervisor(
  state: SelfSupervisorState,
  event: SelfSupervisorEvent,
  options: SelfSupervisorOptions,
): SelfSupervisorTransition {
  switch (event.type) {
    case 'start': {
      if (state.phase !== 'initial') return unchanged(state);
      const generation = state.generation + 1;
      return {
        state: { ...state, phase: 'running', generation },
        effects: [{ type: 'spawn', generation, reason: 'initial' }],
      };
    }
    case 'restart-request': {
      if (state.phase === 'running') {
        if (state.pendingRestart != null) {
          return { state: { ...state, pendingRestart: event.request }, effects: [] };
        }
        return {
          state: { ...state, pendingRestart: event.request },
          effects: [{ type: 'kill-child', signal: 'SIGTERM' }],
        };
      }
      if (state.phase === 'crash-delay') {
        const generation = state.generation + 1;
        return {
          state: {
            ...state,
            phase: 'running',
            crashes: 0,
            generation,
            pendingRestart: null,
            timerGeneration: null,
          },
          effects: [
            ...(state.timerGeneration == null ? [] : [{ type: 'cancel-timer' } as const]),
            { type: 'spawn', generation, reason: 'restart' },
          ],
        };
      }
      return unchanged(state);
    }
    case 'timer': {
      if (
        state.phase !== 'crash-delay' ||
        state.timerGeneration !== event.generation ||
        state.generation !== event.generation
      ) {
        return unchanged(state);
      }
      const generation = state.generation + 1;
      return {
        state: { ...state, phase: 'running', generation, timerGeneration: null },
        effects: [{ type: 'spawn', generation, reason: 'crash' }],
      };
    }
    case 'exit': {
      if (state.phase !== 'running' || state.generation !== event.generation) return unchanged(state);
      if (state.pendingRestart != null) {
        const generation = state.generation + 1;
        return {
          state: { ...state, generation, crashes: 0, pendingRestart: null },
          effects: [{ type: 'spawn', generation, reason: 'restart' }],
        };
      }
      if (event.code === 0) {
        return {
          state: { ...state, phase: 'stopped' },
          effects: [{ type: 'shutdown', reason: '机器人正常退出', exitCode: 0, killChild: false }],
        };
      }
      const reason = `进程异常退出（code=${String(event.code)}, signal=${String(event.signal ?? '无')}）`;
      const next = accumulateCrash(state.crashes, options.maxCrashes);
      if (next.exhausted) {
        return {
          state: { ...state, phase: 'stopped', crashes: next.count, timerGeneration: null },
          effects: [
            { type: 'crash', generation: event.generation, code: event.code, signal: event.signal, reason },
            { type: 'shutdown', reason: '连续崩溃', exitCode: 1, killChild: false },
          ],
        };
      }
      return {
        state: {
          ...state,
          phase: 'crash-delay',
          crashes: next.count,
          timerGeneration: event.generation,
        },
        effects: [
          { type: 'crash', generation: event.generation, code: event.code, signal: event.signal, reason },
          {
            type: 'schedule-timer',
            generation: event.generation,
            delayMs: options.crashDelayMs,
          },
        ],
      };
    }
    case 'shutdown': {
      if (state.phase === 'stopped') return unchanged(state);
      const effects: SelfSupervisorEffect[] = [];
      if (state.timerGeneration != null) effects.push({ type: 'cancel-timer' });
      effects.push({
        type: 'shutdown',
        reason: event.reason,
        exitCode: event.exitCode,
        killChild: state.phase === 'running',
      });
      return {
        state: { ...state, phase: 'stopped', pendingRestart: null, timerGeneration: null },
        effects,
      };
    }
  }
}
