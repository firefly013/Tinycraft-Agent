/**
 * 外部控制器：起 agent 子进程，轮询 admin 口，异常重启 / 卡死 Stop / 预算兜底。
 *
 * 用法：node scripts/supervise.ts --port 39002 [--stuck 600] [--restart-limit 8]
 * 环境变量原样传给子进程（BOT / ADMIN_PORT / ADMIN_TOKEN / TOOLS / ... 由启动命令给）。
 * 设置了 ADMIN_TOKEN 时请求自动带 x-admin-token 头。
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import { actionTiming } from './poll.ts';
import type { CurrentAction } from '../src/agent/runner.ts';

const args = process.argv.slice(2);
/** 读 `--name value` 参数；缺失用 fallback。 */
const argOf = (name: string, fallback: string): string => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] != null ? args[index + 1]! : fallback;
};
const port = Number(argOf('port', '39002'));
const stuckSec = Math.max(60, Number(argOf('stuck', '600')));
const restartLimit = Math.max(1, Number(argOf('restart-limit', '8')));
const base = `http://127.0.0.1:${port}`;
const logDir = argOf('logdir', `bots/${process.env.BOT ?? 'agent'}/logs`);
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
    // 日志写不进去不影响主流程。
  }
};

interface Status {
  describe: string;
  action: CurrentAction | null;
  budget: { used: number; limit: number; exhausted: boolean } | null;
}

const getStatus = async (): Promise<Status | null> => {
  try {
    const response = await fetch(base + '/status', { headers: adminHeaders });
    return response.ok ? ((await response.json()) as Status) : null;
  } catch {
    return null;
  }
};
const post = async (path: string, body: unknown = {}): Promise<void> => {
  try {
    await fetch(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...adminHeaders },
      body: JSON.stringify(body),
    });
  } catch {
    // 控制口不通就算了。
  }
};

let child: ChildProcess | null = null;
let restarts = 0;
let lastRestartAt = 0;
let lastOkAt = Date.now();
let lastAction = 'idle';
let lastStopAt = 0;
let lastUsed = -1;
let lastUsedAt = Date.now();
let lastProdAt = 0;

/** 起 agent 子进程；stdout/stderr 落盘，退出码只记录，重启由主循环决定。 */
const start = (): void => {
  const proc = spawn(process.execPath, ['src/main.ts'], {
    cwd: process.cwd(),
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child = proc;
  lastRestartAt = Date.now();
  proc.stdout?.on('data', (chunk: Buffer) => appendFileSync(`${logDir}/agent-console.log`, chunk));
  proc.stderr?.on('data', (chunk: Buffer) => appendFileSync(`${logDir}/agent-console.err.log`, chunk));
  proc.on('exit', (code) => {
    log(`agent 退出 code=${String(code)}`);
    if (child === proc) child = null;
  });
  log(`agent 已启动 pid=${String(proc.pid)}`);
};

/** 终止控制器与子进程并退出（放弃重启 / 预算耗尽时使用）。 */
const stopForever = (reason: string): never => {
  log(reason);
  const current = child;
  child = null;
  try {
    current?.kill('SIGKILL');
  } catch {
    // 子进程已经退出。
  }
  process.exit(0);
};

start();

for (;;) {
  await new Promise((resolve) => setTimeout(resolve, 10_000));
  if (child == null) {
    // 子进程已经退出：距上次启动超过 15 秒后重启；否则等下一轮。
    if (Date.now() - lastRestartAt <= 15_000) continue;
    restarts += 1;
    if (restarts > restartLimit) stopForever(`重启 ${restarts} 次仍失败，放弃`);
    log(`agent 不在了：第 ${restarts} 次重启`);
    start();
    continue;
  }
  const status = await getStatus();
  if (status == null) {
    if (Date.now() - lastOkAt > 90_000) {
      log('admin 口 90 秒没响应：重启 agent');
      const dead = child as ChildProcess | null;
      child = null;
      try {
        dead?.kill('SIGKILL');
      } catch {
        // 子进程可能刚好已经退出。
      }
      restarts += 1;
      if (restarts > restartLimit) stopForever(`连续重启 ${restarts} 次，放弃`);
      lastOkAt = Date.now();
      start();
    }
    continue;
  }
  lastOkAt = Date.now();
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
    await post('/message', { text: '继续：按清单做下一个动作。只发一个工具，不要长篇解释。' });
  }
  if (busy && held > stuckSec && Date.now() - lastStopAt > 60_000) {
    lastStopAt = Date.now();
    log(`⚠ 动作卡了 ${held}s（${actionName}）：POST /stop`);
    await post('/stop');
  }
  if (status.budget != null && status.budget.limit > 0 && status.budget.used / status.budget.limit > 0.99) {
    stopForever('⚠ token 预算耗尽：停止');
  }
}
