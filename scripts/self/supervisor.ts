/**
 * 自我修复循环的看门人（跑在机器人的世界之外）。
 *
 * 机器人的世界 = 一个独立的 git worktree。它运行那里的代码、也改那里的代码，
 * 重启后新代码直接应用到它自己身上。本进程负责：
 *   1. 准备 worktree（首次创建、共享 node_modules）；
 *   2. 启动/重启机器人（带 SELF_TOOLS=1、SELF_REPO=<worktree>）；
 *   3. 收到 state/restart-request 就重启；
 *   4. 异常退出 → 打 tag 并 reset 回上一提交，再重启；
 *   5. 连续崩溃（自上次成功 Restart 以来）到上限 → 停机，把现场写进 state/bugs.jsonl。
 *
 * 刻意不设补丁门禁：改了什么由人 review 筛选。机制只负责"崩了能退回能跑的版本"。
 * 主 checkout 不被这个循环触碰。
 *
 * 所有进程生命周期判定都走 poll.ts 的纯状态机 transitionSelfSupervisor：
 * 崩溃延迟定时器、Restart 请求、旧子进程退出统一按代次/阶段处理，任一时刻最多一个子进程。
 */
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { rollbackOne } from './rollback.ts';
import { selfBotEnv } from './env.ts';
import {
  evaluateSelfBudget,
  initialSelfSupervisorState,
  parseSelfSupervisorConfig,
  transitionSelfSupervisor,
} from '../poll.ts';
import type { SelfSupervisorConfig, SelfSupervisorEffect, SelfSupervisorEvent, SelfSupervisorState } from '../poll.ts';

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const mainRepo = process.cwd();
const loadConfig = (): SelfSupervisorConfig => {
  try {
    return parseSelfSupervisorConfig(process.argv.slice(2), mainRepo);
  } catch (error: unknown) {
    console.error(`[self supervisor] 参数错误：${errorText(error)}`);
    process.exit(1);
  }
};
const { worktree, branch, crashDelayMs, maxCrashes } = loadConfig();

/** 跑 git 并去掉首尾空白；失败会抛。 */
function git(cwd: string, ...args: string[]): string {
  return execGit(cwd, args).trim();
}

/** 同步执行 git：非 0 退出统一抛成带命令和 stderr 的错误。 */
function execGit(cwd: string, args: readonly string[]): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} 失败：${result.stderr ?? ''}`);
  return result.stdout ?? '';
}

const stateDir = join(worktree, 'state');
const restartFile = join(stateDir, 'restart-request');
const bugFile = join(stateDir, 'bugs.jsonl');
const logFile = join(stateDir, 'supervisor.log');
const budgetFile = join(stateDir, 'token-budget.json');
const budgetStopFile = join(stateDir, 'token-budget-exhausted');
const stderrLogFile = join(stateDir, 'agent-stderr.log');

let child: ChildProcess | null = null;
let state: SelfSupervisorState = initialSelfSupervisorState();
let crashTimer: NodeJS.Timeout | null = null;
let shutdownExitCode: number | null = null;
const stderrCaptures = new Map<number, StderrCapture>();

/** 写 supervisor 日志；文件系统不可用时至少打到控制台。 */
function log(line: string): void {
  const text = `[${new Date().toISOString()}] ${line}`;
  // 首次启动时 state/ 还不存在；日志不能成为启动的前置失败条件。
  try {
    mkdirSync(stateDir, { recursive: true });
    appendFileSync(logFile, `${text}\n`);
  } catch {
    // 写日志失败不影响主循环，至少打到控制台。
  }
  console.log(`[supervisor] ${line}`);
}

/** 追加一条 bug 记录（JSONL），供下次启动的机器人和人排查。 */
function recordBug(source: string, text: string): void {
  try {
    mkdirSync(stateDir, { recursive: true });
    appendFileSync(bugFile, `${JSON.stringify({ ts: Date.now(), source, text })}\n`);
  } catch (error: unknown) {
    log(`⚠ 写 ${bugFile} 失败：${errorText(error)}`);
  }
}

type BudgetCheck = { kind: 'ok'; exhausted: boolean } | { kind: 'error'; reason: string };

/** 读预算状态：停机标记优先；文件缺失视为尚未写入；损坏/不可读显式报错而非 fail-open。 */
function budgetStatus(): BudgetCheck {
  if (existsSync(budgetStopFile)) return { kind: 'ok', exhausted: true };
  let raw: string;
  try {
    raw = readFileSync(budgetFile, 'utf8');
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { kind: 'ok', exhausted: false };
    }
    return { kind: 'error', reason: `读取 ${budgetFile} 失败：${errorText(error)}` };
  }
  const result = evaluateSelfBudget(false, raw);
  if (!result.ok) return { kind: 'error', reason: `解析 ${budgetFile} 失败：${result.reason}` };
  return { kind: 'ok', exhausted: result.exhausted };
}

/** 只在耗尽标记不存在时写，保留首次耗尽的时间戳。 */
function writeBudgetStopMarker(): void {
  if (existsSync(budgetStopFile)) return;
  try {
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(budgetStopFile, `${new Date().toISOString()}\n`, { flag: 'wx' });
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return;
    const text = `写预算停机标记 ${budgetStopFile} 失败：${errorText(error)}`;
    log(`⚠ ${text}`);
    recordBug('budget-marker', text);
  }
}

/**
 * 预算检查：耗尽则停机（正常预算停机）；状态损坏/不可读则按不继续造成超支的方向中止，
 * 记录错误与 bugs.jsonl，绝不静默当成未耗尽继续跑，也不启动子进程触发回滚。
 */
function enforceBudget(): boolean {
  if (state.phase === 'stopped') return true;
  const status = budgetStatus();
  if (status.kind === 'error') {
    const text = `Token 预算状态不可判定：${status.reason}；为避免超支，停止运行`;
    log(`⚠ ${text}`);
    recordBug('budget-error', text);
    requestShutdown(text, 1);
    return true;
  }
  if (!status.exhausted) return false;
  writeBudgetStopMarker();
  requestShutdown('Token 预算耗尽', 0);
  return true;
}

/** worktree 当前提交。 */
function head(): string {
  return git(worktree, 'rev-parse', 'HEAD');
}

/** 确保 worktree 存在，并把主仓的 node_modules 链接进来（不重复安装）。 */
function prepareWorktree(): void {
  const created = !existsSync(worktree);
  if (created) {
    // 先建 worktree 再写日志：日志会确保 state/ 存在，顺序反了会提前把目录建出来。
    const hasBranch = spawnSync('git', ['rev-parse', '--verify', branch], { cwd: mainRepo }).status === 0;
    execGit(
      mainRepo,
      hasBranch ? ['worktree', 'add', worktree, branch] : ['worktree', 'add', '-b', branch, worktree, 'HEAD'],
    );
    log(`已创建 worktree ${worktree}（分支 ${branch}）`);
  }
  const modules = join(worktree, 'node_modules');
  if (!existsSync(modules)) {
    // worktree 不共享主仓的 node_modules；用 junction/符号链接省一次安装。
    symlinkSync(join(mainRepo, 'node_modules'), modules, process.platform === 'win32' ? 'junction' : 'dir');
  }
  mkdirSync(stateDir, { recursive: true });
}

/** 回滚一个提交，并留下一次性的“你被回滚了”通知。 */
function rollback(reason: string): void {
  const result = rollbackOne(worktree);
  if (result == null) {
    log(`没有上一版可回滚（${reason}）`);
    return;
  }
  // 机器人进程已死，没法在运行时通知它：落一条通知，下次启动由 main 喂给它。
  writeFileSync(
    join(stateDir, 'rollback-notice'),
    JSON.stringify({ at: Date.now(), from: result.from, to: result.to, reason }),
  );
  recordBug('rollback', `${reason}：${result.from} -> ${result.to}`);
  log(`回滚一个提交 ${result.from} -> ${result.to}（坏版本保留为 tag）`);
}

interface StderrCapture {
  write(chunk: Buffer): void;
  summary(): string;
}

/** 流式记录本次运行的 stderr 到独立文件，不把整段输出堆在内存里；崩溃记录只引用落盘位置。 */
function createStderrCapture(): StderrCapture {
  let offset: number | null = null;
  let bytes = 0;
  let writeError: string | null = null;
  try {
    mkdirSync(stateDir, { recursive: true });
    offset = existsSync(stderrLogFile) ? statSync(stderrLogFile).size : 0;
  } catch (error: unknown) {
    writeError = `无法准备 ${stderrLogFile}：${errorText(error)}`;
    log(`⚠ ${writeError}`);
  }
  return {
    write(chunk: Buffer): void {
      if (offset == null || writeError != null) return;
      try {
        appendFileSync(stderrLogFile, chunk);
        bytes += chunk.length;
      } catch (error: unknown) {
        writeError = `写 ${stderrLogFile} 失败：${errorText(error)}`;
        log(`⚠ ${writeError}（stderr 后续只镜像到控制台）`);
      }
    },
    summary(): string {
      if (offset == null) return `stderr 未能落盘${writeError == null ? '' : `：${writeError}`}`;
      if (bytes > 0) {
        const suffix = writeError == null ? '' : `；写入中途失败：${writeError}`;
        return `stderr ${bytes} 字节已落盘：${stderrLogFile}（偏移 ${offset}）${suffix}`;
      }
      if (writeError != null) return `stderr 未落盘：${writeError}`;
      return `stderr 为空（${stderrLogFile}）`;
    },
  };
}

/** 启动机器人子进程；退出处理后由状态机决定重启、回滚还是停机。 */
function spawnChild(generation: number, reason: 'initial' | 'restart' | 'crash'): void {
  if (reason === 'initial') log(`启动机器人：${worktree}`);
  else if (reason === 'restart') log(`应用补丁并重启 ${head()}`);
  else log('崩溃延迟结束，重启机器人');
  const env = selfBotEnv(process.env, worktree, mainRepo);
  const stderr = createStderrCapture();
  stderrCaptures.set(generation, stderr);
  const proc = spawn(process.execPath, ['src/main.ts'], {
    cwd: worktree,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child = proc;
  proc.stdout?.on('data', (chunk: Buffer) => process.stdout.write(`[self] ${String(chunk)}`));
  proc.stderr?.on('data', (chunk: Buffer) => {
    process.stderr.write(`[self] ${String(chunk)}`);
    stderr.write(chunk);
  });
  proc.on('error', (error) => {
    log(`⚠ 机器人子进程错误：${error.message}`);
  });

  proc.on('close', (code, signal) => {
    if (child !== proc) return; // 过期子进程的退出事件，不能影响当前代次
    child = null;
    if (state.phase === 'stopped') {
      process.exit(shutdownExitCode ?? 0);
    }
    log(`机器人退出 code=${String(code)} signal=${String(signal ?? '无')}`);
    if (enforceBudget()) return;
    dispatch({ type: 'exit', generation, code, signal });
    stderrCaptures.delete(generation);
  });
}

/** 终止控制器与子进程并退出（失败/预算错误/崩溃上限等停机路径）。 */
function performShutdown(reason: string, exitCode: number, killChild: boolean): void {
  if (shutdownExitCode != null) return;
  shutdownExitCode = exitCode;
  log(`停机：${reason}`);
  if (!killChild || child == null) {
    process.exit(exitCode);
  }
  try {
    if (!child.kill('SIGTERM')) {
      log('子进程已不存在，直接退出');
      process.exit(exitCode);
    }
  } catch (error: unknown) {
    log(`发送 SIGTERM 失败：${errorText(error)}，直接退出`);
    process.exit(exitCode);
  }
}

function executeEffect(effect: SelfSupervisorEffect): void {
  switch (effect.type) {
    case 'spawn': {
      if (enforceBudget()) return;
      spawnChild(effect.generation, effect.reason);
      return;
    }
    case 'kill-child': {
      if (child == null) return;
      try {
        if (!child.kill(effect.signal)) log('发送 SIGTERM 失败：子进程已不存在');
      } catch (error: unknown) {
        log(`发送 SIGTERM 失败：${errorText(error)}`);
      }
      return;
    }
    case 'schedule-timer': {
      if (crashTimer != null) clearTimeout(crashTimer);
      crashTimer = setTimeout(() => {
        crashTimer = null;
        dispatch({ type: 'timer', generation: effect.generation });
      }, effect.delayMs);
      return;
    }
    case 'cancel-timer': {
      if (crashTimer != null) {
        clearTimeout(crashTimer);
        crashTimer = null;
      }
      return;
    }
    case 'crash': {
      const stderr = stderrCaptures.get(effect.generation);
      stderrCaptures.delete(effect.generation);
      const summary = stderr?.summary() ?? 'stderr 未记录';
      recordBug('crash', `exit ${String(effect.code)} signal=${String(effect.signal ?? '无')}；${summary}`);
      rollback(effect.reason);
      return;
    }
    case 'shutdown': {
      performShutdown(effect.reason, effect.exitCode, effect.killChild);
      return;
    }
  }
}

function dispatch(event: SelfSupervisorEvent): void {
  const transition = transitionSelfSupervisor(state, event, { crashDelayMs, maxCrashes });
  state = transition.state;
  for (const effect of transition.effects) executeEffect(effect);
}

function requestShutdown(reason: string, exitCode: number): void {
  if (state.phase === 'stopped') return;
  dispatch({ type: 'shutdown', reason, exitCode });
}

// 轮询重启请求：文件由 Restart 工具写（它已检查过必须已提交）。
// 这里再查一次：绕过工具直接写文件也过不了"未提交不许重启"这条纪律。
setInterval(() => {
  if (state.phase !== 'running' && state.phase !== 'crash-delay') return;
  if (!existsSync(restartFile)) return;
  try {
    const requested = readFileSync(restartFile, 'utf8').trim();
    rmSync(restartFile, { force: true });
    if (git(worktree, 'status', '--porcelain') !== '') {
      log(`拒绝重启：工作区有未提交改动（请求 ${requested}）`);
      recordBug('restart-refused', '工作区有未提交改动，拒绝重启');
      return;
    }
    log(`收到重启请求 ${requested}`);
    dispatch({ type: 'restart-request', request: requested });
  } catch (error: unknown) {
    log(`处理重启请求失败：${errorText(error)}`);
  }
}, 1000);

setInterval(() => {
  if (state.phase === 'stopped') return;
  enforceBudget();
}, 1000);

prepareWorktree();
log(`世界根：${worktree}`);
dispatch({ type: 'start' });

/**
 * 第一次信号触发有序停机（SIGTERM 等子进程自行退出）；
 * 没有固定超时，但再次收到 SIGINT/SIGTERM 立即 SIGKILL 并退出，避免永久挂死。
 */
function handleSignal(signal: NodeJS.Signals): void {
  if (shutdownExitCode != null) {
    log(`再次收到 ${signal}：强制终止子进程并立即退出`);
    try {
      child?.kill('SIGKILL');
    } catch (error: unknown) {
      log(`强制终止子进程失败：${errorText(error)}`);
    }
    process.exit(shutdownExitCode);
  }
  requestShutdown(`收到 ${signal}`, 0);
}

process.on('SIGINT', () => handleSignal('SIGINT'));
process.on('SIGTERM', () => handleSignal('SIGTERM'));
