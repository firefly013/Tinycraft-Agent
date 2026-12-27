/**
 * 自我修复循环的看门人（跑在机器人的世界之外）。
 *
 * 机器人的世界 = 一个独立的 git worktree。它运行那里的代码、也改那里的代码，
 * 重启后新代码直接应用到它自己身上。本进程负责：
 *   1. 准备 worktree（首次创建、共享 node_modules）；
 *   2. 启动/重启机器人（带 SELF_TOOLS=1、SELF_REPO=<worktree>）；
 *   3. 收到 state/restart-request 就重启；
 *   4. 健康窗口内崩了 → 打 tag 并 reset 回 last-good，再重启；
 *   5. 连续崩溃到上限 → 停机，把现场写进 state/bugs.jsonl。
 *
 * 刻意不设补丁门禁：改了什么由人 review 筛选。机制只负责"崩了能退回能跑的版本"。
 * 主 checkout 不被这个循环触碰。
 */
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { rollbackOne } from './rollback.ts';
import { selfBotEnv } from './env.ts';

const mainRepo = process.cwd();
const worktree = resolve(argOf('worktree') ?? join(mainRepo, '..', `${basename(mainRepo)}-self`));
const branch = argOf('branch') ?? 'self/auto';
const crashDelayMs = Number(argOf('crash-delay-ms') ?? 3_000);
const maxCrashes = Number(argOf('max-crashes') ?? 3);

/** 读 `--name=value` 或 `--name value` 形式的参数。 */
function argOf(name: string): string | undefined {
  const prefix = `--${name}=`;
  const inline = process.argv.find((arg) => arg.startsWith(prefix));
  if (inline != null) return inline.slice(prefix.length);
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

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

let child: ChildProcess | null = null;
let crashes = 0;
let stopped = false;
let pendingRestart: string | null = null;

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
  } catch {
    // 记录失败不影响循环。
  }
}

/** 预算是否耗尽：先看停机标记，再看 token-budget.json；读不到就当没耗尽。 */
function budgetExhausted(): boolean {
  if (existsSync(budgetStopFile)) return true;
  try {
    const state = JSON.parse(readFileSync(budgetFile, 'utf8')) as { used?: unknown; limit?: unknown };
    const used = Number(state.used);
    const limit = Number(state.limit);
    return Number.isFinite(used) && Number.isFinite(limit) && limit > 0 && used >= limit;
  } catch {
    return false;
  }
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

/** 启动机器人子进程；退出处理决定重启、回滚还是停机。 */
function start(): void {
  if (stopped) return;
  if (budgetExhausted()) {
    shutdown('Token 预算耗尽');
    return;
  }
  const env = selfBotEnv(process.env, worktree, mainRepo);
  log(`启动机器人：${worktree}`);
  child = spawn(process.execPath, ['src/main.ts'], {
    cwd: worktree,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let tail = '';
  child.stdout?.on('data', (chunk: Buffer) => process.stdout.write(`[self] ${String(chunk)}`));
  child.stderr?.on('data', (chunk: Buffer) => {
    const text = String(chunk);
    tail += text;
    process.stderr.write(`[self] ${text}`);
  });

  child.on('exit', (code, signal) => {
    child = null;
    if (stopped) return;
    log(`机器人退出 code=${String(code)} signal=${String(signal)}`);
    if (budgetExhausted()) {
      shutdown('Token 预算耗尽');
      return;
    }
    if (pendingRestart != null) {
      pendingRestart = null;
      handleRestart();
      return;
    }
    if (code === 0) {
      shutdown('机器人正常退出');
      return;
    }
    recordBug('crash', tail === '' ? `exit ${String(code)}` : tail);
    rollback(`进程异常退出（code=${String(code)}, signal=${String(signal ?? '无')}）`);
    crashes += 1;
    if (crashes >= maxCrashes) {
      log(`连续崩溃 ${crashes} 次，停机`);
      shutdown('连续崩溃');
      return;
    }
    setTimeout(start, crashDelayMs);
  });
}

/** 应用已提交的补丁并重启；重启成功会清零崩溃计数。 */
function handleRestart(): void {
  log(`应用补丁并重启 ${head()}`);
  crashes = 0;
  start();
}

/** 停机：停掉子进程并退出看门人；之后不再重启。 */
function shutdown(reason: string): void {
  stopped = true;
  log(`停机：${reason}`);
  if (child != null) child.kill('SIGTERM');
  setTimeout(() => process.exit(0), 500);
}

// 轮询重启请求：文件由 Restart 工具写（它已检查过必须已提交）。
// 这里再查一次：绕过工具直接写文件也过不了"未提交不许重启"这条纪律。
setInterval(() => {
  if (stopped || !existsSync(restartFile)) return;
  try {
    const requested = readFileSync(restartFile, 'utf8').trim();
    rmSync(restartFile, { force: true });
    if (git(worktree, 'status', '--porcelain') !== '') {
      log(`拒绝重启：工作区有未提交改动（请求 ${requested}）`);
      recordBug('restart-refused', '工作区有未提交改动，拒绝重启');
      return;
    }
    pendingRestart = requested;
    log(`收到重启请求 ${requested}`);
    if (child != null) child.kill('SIGTERM');
    else handleRestart();
  } catch (error: unknown) {
    log(`处理重启请求失败：${error instanceof Error ? error.message : String(error)}`);
  }
}, 1000);

setInterval(() => {
  if (stopped) return;
  if (budgetExhausted()) {
    try {
      writeFileSync(budgetStopFile, `${new Date().toISOString()}\n`);
    } catch {
      // ignore
    }
    shutdown('Token 预算耗尽');
  }
}, 1000);

prepareWorktree();
log(`世界根：${worktree}`);
start();

process.on('SIGINT', () => shutdown('收到 SIGINT'));
process.on('SIGTERM', () => shutdown('收到 SIGTERM'));
