/**
 * 外部控制器：起 agent 子进程，轮询 admin 口，异常重启 / 卡死 Stop / 预算兜底。
 *
 * 用法：node scripts/supervise.ts --port 39002 [--stuck 600] [--restart-limit 8] [--logdir bots/<bot>/logs]
 * 环境变量原样传给子进程（BOT / ADMIN_PORT / ADMIN_TOKEN / TOOLS / ... 由启动命令给）。
 * 设置了 ADMIN_TOKEN 时请求自动带 x-admin-token 头。
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import { accumulateRestart, actionTiming, parseSuperviseConfig, statusProbeBudget } from './poll.ts';
import type { SuperviseConfig } from './poll.ts';
import type { CurrentAction } from '../src/agent/runner.ts';

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const loadConfig = (): SuperviseConfig => {
  try {
    return parseSuperviseConfig(process.argv.slice(2), process.env.BOT);
  } catch (error: unknown) {
    console.error(`[supervise] 参数错误：${errorText(error)}`);
    process.exit(1);
  }
};
const { port, stuckSec, restartLimit, logDir } = loadConfig();
const base = `http://127.0.0.1:${port}`;
mkdirSync(logDir, { recursive: true });
const logFile = `${logDir}/supervisor.log`;

const adminToken = process.env.ADMIN_TOKEN;
const adminHeaders: Record<string, string> = adminToken == null ? {} : { 'x-admin-token': adminToken };

const log = (line: string): void => {
  const text = `[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] ${line}`;
  console.log(text);
  try {
    appendFileSync(logFile, text + '\n');
  } catch {
    // 日志写不进去不影响主流程（至少控制台已打印）。
  }
};

interface Status {
  describe: string;
  action: CurrentAction | null;
  budget: { used: number; limit: number; exhausted: boolean } | null;
}

type StatusResult = { ok: true; value: Status } | { ok: false; error: string };

/**
 * docs/OPERATIONS.md §7.3 的文档化保护：/status 连续 90 秒无响应就强杀子进程。
 * 同一个 90 秒预算作为 AbortController 超时，避免 fetch 挂死使保护永远触发不到。
 */
const STATUS_UNRESPONSIVE_MS = 90_000;

const getStatus = async (signal: AbortSignal, timeoutMs: number): Promise<StatusResult> => {
  try {
    const response = await fetch(base + '/status', { headers: adminHeaders, signal });
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      return { ok: false, error: `HTTP ${response.status}${body === '' ? '' : ` ${body}`}` };
    }
    return { ok: true, value: (await response.json()) as Status };
  } catch (error: unknown) {
    if (signal.aborted) return { ok: false, error: `/status 无响应（等待 ${timeoutMs}ms 后中止）` };
    return { ok: false, error: errorText(error) };
  }
};

/** POST 成功返回 null，失败返回显式原因（调用方记录到控制器日志）。 */
const post = async (path: string, body: unknown = {}): Promise<string | null> => {
  try {
    const response = await fetch(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...adminHeaders },
      body: JSON.stringify(body),
    });
    const text = await response.text().catch(() => '');
    if (!response.ok) return `HTTP ${response.status}${text === '' ? '' : ` ${text}`}`;
    return null;
  } catch (error: unknown) {
    return errorText(error);
  }
};

let child: ChildProcess | null = null;
let restarts = 0;
let lastRestartAt = 0;
let lastOkAt = Date.now();
let statusError: string | null = null;
let lastAction = 'idle';
let lastStopAt = 0;
let lastUsed = -1;
let lastUsedAt = Date.now();
let lastProdAt = 0;

const outputWriteWarned = new Set<string>();
/** 子进程输出流式追加到控制台日志；写失败第一次明说，不拖垮控制器。 */
const appendOutput = (file: string, chunk: Buffer): void => {
  try {
    appendFileSync(file, chunk);
  } catch (error: unknown) {
    if (!outputWriteWarned.has(file)) {
      outputWriteWarned.add(file);
      log(`⚠ 写 ${file} 失败（后续不再重复提示）：${errorText(error)}`);
    }
  }
};

/** 起 agent 子进程；stdout/stderr 落盘，退出码只记录，重启由主循环决定。 */
const start = (): void => {
  const proc = spawn(process.execPath, ['src/main.ts'], {
    cwd: process.cwd(),
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child = proc;
  lastRestartAt = Date.now();
  lastOkAt = Date.now();
  statusError = null;
  proc.stdout?.on('data', (chunk: Buffer) => appendOutput(`${logDir}/agent-console.log`, chunk));
  proc.stderr?.on('data', (chunk: Buffer) => appendOutput(`${logDir}/agent-console.err.log`, chunk));
  proc.on('error', (error) => {
    log(`⚠ agent 子进程错误：${error.message}`);
    if (child === proc) child = null;
  });
  proc.on('exit', (code, signal) => {
    log(`agent 退出 code=${String(code)} signal=${String(signal ?? '无')}`);
    if (child === proc) child = null;
  });
  log(`agent 已启动 pid=${String(proc.pid)}`);
};

/** 终止控制器与子进程并退出（放弃重启 / 预算兜底时使用）；异常停机用非零退出码。 */
const stopForever = (reason: string): never => {
  log(reason);
  const current = child;
  child = null;
  try {
    current?.kill('SIGKILL');
  } catch (error: unknown) {
    log(`终止子进程失败：${errorText(error)}`);
  }
  process.exit(1);
};

start();

for (;;) {
  await new Promise((resolve) => setTimeout(resolve, 10_000));
  if (child == null) {
    // 子进程已经退出：距上次启动超过 15 秒后重启；否则等下一轮。
    if (Date.now() - lastRestartAt <= 15_000) continue;
    const next = accumulateRestart(restarts, restartLimit);
    restarts = next.count;
    if (next.exhausted) stopForever(`累计重启 ${restarts} 次，超过上限 ${restartLimit}，放弃`);
    log(`agent 不在了：累计第 ${restarts} 次重启（上限 ${restartLimit}）`);
    start();
    continue;
  }
  const probe = statusProbeBudget(lastOkAt, Date.now(), STATUS_UNRESPONSIVE_MS);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), probe.timeoutMs);
  let statusResult: StatusResult;
  try {
    statusResult = await getStatus(controller.signal, probe.timeoutMs);
  } finally {
    clearTimeout(timer);
  }
  // 等请求期间子进程可能已经退出（exit 事件把 child 置空），交给下一轮的子进程分支处理。
  if (child == null) continue;
  if (!statusResult.ok) {
    if (statusError == null) {
      statusError = statusResult.error;
      log(`admin 口无响应：${statusError}`);
    }
    if (statusProbeBudget(lastOkAt, Date.now(), STATUS_UNRESPONSIVE_MS).unresponsive) {
      log(`admin 口 90 秒无响应（${statusError}）：强杀并重启 agent`);
      const dead = child as ChildProcess;
      child = null;
      try {
        dead.kill('SIGKILL');
      } catch (error: unknown) {
        log(`强杀子进程失败：${errorText(error)}`);
      }
      const next = accumulateRestart(restarts, restartLimit);
      restarts = next.count;
      if (next.exhausted) stopForever(`累计重启 ${restarts} 次，超过上限 ${restartLimit}，放弃`);
      log(`累计第 ${restarts} 次重启（上限 ${restartLimit}）`);
      start();
    }
    continue;
  }
  if (statusError != null) {
    log(`admin 口恢复（此前失败：${statusError}）`);
    statusError = null;
  }
  lastOkAt = Date.now();
  const status = statusResult.value;
  // 忙闲与时长全部来自结构化 action（null = 空闲）；展示文本不参与判定（M2）。
  const timing = actionTiming(status.action, Date.now());
  const busy = timing.busy;
  const actionName = timing.name;
  if (actionName !== lastAction) {
    lastAction = actionName;
    if (busy) log(`动作变化：${actionName}`);
  }
  const held = timing.heldSec;
  // 空转检测：模型可能只回一段文字、没调工具（小模型常见），这时没人叫醒它。
  // 用 budget.used 是否变化判断它还在干活；空闲超过 90 秒就注入一条「继续」。
  if (status.budget != null && status.budget.used !== lastUsed) {
    lastUsed = status.budget.used;
    lastUsedAt = Date.now();
  }
  const idleSec = Math.round((Date.now() - lastUsedAt) / 1000);
  if (!busy && idleSec > 90 && Date.now() - lastProdAt > 120_000) {
    lastProdAt = Date.now();
    log(`空闲 ${idleSec}s、没有新请求：注入「继续」`);
    const failure = await post('/message', { text: '继续：按清单做下一个动作。只发一个工具，不要长篇解释。' });
    if (failure != null) log(`⚠ 注入「继续」失败：${failure}`);
  }
  if (busy && held > stuckSec && Date.now() - lastStopAt > 60_000) {
    lastStopAt = Date.now();
    log(`⚠ 动作卡了 ${held}s（${actionName}）：POST /stop`);
    const failure = await post('/stop');
    if (failure != null) log(`⚠ POST /stop 失败：${failure}`);
  }
  if (status.budget != null && status.budget.limit > 0 && status.budget.used / status.budget.limit > 0.99) {
    const pct = ((status.budget.used / status.budget.limit) * 100).toFixed(1);
    stopForever(`⚠ token 预算已用 ${pct}%（上限 ${status.budget.limit}）：停止`);
  }
}
