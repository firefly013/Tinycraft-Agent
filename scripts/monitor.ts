/**
 * 外部监控 / 控制器：轮询 admin 口的 /status 与 /logs，实时打印；卡住时发 /stop 兜底。
 *
 * 用法：node scripts/monitor.ts --port 39002 [--interval 2000] [--stuck 600]
 * 设置了 ADMIN_TOKEN 时请求自动带 x-admin-token 头。
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { actionTiming, nextLogStart } from './poll.ts';
import type { CurrentAction } from '../src/agent/runner.ts';

const args = process.argv.slice(2);
/** 读 `--name value` 参数；缺失用 fallback。 */
const argOf = (name: string, fallback: string): string => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] != null ? args[index + 1]! : fallback;
};
const port = Number(argOf('port', '39002'));
const interval = Math.max(500, Number(argOf('interval', '2000')));
const stuckSec = Math.max(60, Number(argOf('stuck', '600')));
const base = `http://127.0.0.1:${port}`;
const logDir = argOf('logdir', `bots/${process.env.BOT ?? 'agent'}/logs`);
mkdirSync(logDir, { recursive: true });
const logFile = `${logDir}/monitor.log`;

interface Status {
  uptimeSec: number;
  describe: string;
  action: CurrentAction | null;
  vision: string;
  budget: { used: number; limit: number } | null;
}

const stamp = (): string => new Date().toLocaleTimeString('zh-CN', { hour12: false });
/** 同时打到终端和监控日志；日志失败不影响轮询。 */
const out = (line: string): void => {
  console.log(line);
  try {
    appendFileSync(logFile, line + '\n');
  } catch {
    // 监控日志写不进去不影响主流程。
  }
};

const adminToken = process.env.ADMIN_TOKEN;
const adminHeaders: Record<string, string> = adminToken == null ? {} : { 'x-admin-token': adminToken };

const getJson = async <T>(path: string): Promise<T | null> => {
  try {
    const response = await fetch(base + path, { headers: adminHeaders });
    return response.ok ? ((await response.json()) as T) : null;
  } catch {
    return null;
  }
};
const post = async (path: string, body: unknown = {}): Promise<unknown> => {
  try {
    const response = await fetch(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...adminHeaders },
      body: JSON.stringify(body),
    });
    return await response.json();
  } catch {
    return null;
  }
};

/** 把一行结构化日志压成可读文本；非 JSON 或调试/请求日志跳过。 */
const parseLine = (raw: string): string | null => {
  try {
    const event = JSON.parse(raw) as Record<string, unknown>;
    const mod = String(event.mod ?? '?');
    const level = String(event.level ?? 'info');
    if (mod === 'request' || level === 'debug') return null;
    const bits: string[] = [];
    for (const key of ['event', 'state', 'tool', 'stopReason', 'kind', 'detail', 'error', 'percent']) {
      if (event[key] != null) bits.push(`${key}=${String(event[key])}`);
    }
    const text = typeof event.text === 'string' ? event.text : '';
    return `  ${mod}/${level}: ${bits.join(' ')}${text === '' ? '' : ' · ' + text}`;
  } catch {
    return null;
  }
};

let lastLine: number | null = null;
let lastStopAt = 0;
let polls = 0;
let stops = 0;
let budgetWarned = false;

/** 一次轮询：打状态、增量拉日志、卡死时 Stop、预算告警。 */
const tick = async (): Promise<void> => {
  const status = await getJson<Status>('/status');
  if (status == null) {
    out(`[${stamp()}] admin 口没响应（agent 还没起或已退出）`);
    return;
  }
  polls += 1;
  // 时长由服务器侧 startedAt 直算；旧实现拿展示全串做变化检测，串里「已经 X.X 秒」
  // 每 100ms 在变 → held 恒≈0 → 卡死检测永不触发。结构化后这条链路消失。
  const timing = actionTiming(status.action, Date.now());
  const budget =
    status.budget == null
      ? 'budget=?'
      : `used=${status.budget.used.toLocaleString('en-US')}/${status.budget.limit.toLocaleString('en-US')}`;
  const actionPart =
    status.action == null
      ? ''
      : ` | ${timing.name}（${status.action.by === 'reflex' ? '反射' : '工具'}，${timing.heldSec}s）`;
  out(`[${stamp()}] ${status.describe}${actionPart} | ${budget} | up=${status.uptimeSec}s`);

  const logs = await getJson<{ lines: string[]; startLine: number }>('/logs?tail=200');
  if (logs != null) {
    if (!Number.isFinite(logs.startLine)) {
      // 错误不悄悄溜走：老版本 agent 没有 startLine，跳过并明说，不装作正常。
      out(`[${stamp()}] ⚠ /logs 未带 startLine（agent 版本不匹配？），本轮日志跳过`);
    } else {
      const lines = logs.lines ?? [];
      // 增量定位按绝对行号（L6）：旧实现 indexOf 整行内容，重复行会重放/跳过。
      const start = nextLogStart(lastLine, { lines, startLine: logs.startLine });
      for (let index = start; index < lines.length; index += 1) {
        lastLine = logs.startLine + index;
        const text = parseLine(lines[index] ?? '');
        if (text != null) out(text);
      }
    }
  }

  // 外部控制器兜底：动作持续超过阈值还在跑 → Stop。
  if (timing.busy && timing.heldSec > stuckSec && Date.now() - lastStopAt > 60_000) {
    lastStopAt = Date.now();
    stops += 1;
    out(`[${stamp()}] ⚠ 动作卡了 ${timing.heldSec}s：POST /stop`);
    await post('/stop');
  }
  if (
    !budgetWarned &&
    status.budget != null &&
    status.budget.limit > 0 &&
    status.budget.used / status.budget.limit > 0.9
  ) {
    budgetWarned = true;
    out(`[${stamp()}] ⚠ token 预算已用 ${((status.budget.used / status.budget.limit) * 100).toFixed(1)}%`);
  }
};

out(`[监控] ${base}，每 ${interval}ms；卡住阈值 ${stuckSec}s；日志 ${logFile}`);
process.on('SIGINT', () => {
  out(`[监控] 退出：${polls} 次轮询，${stops} 次自动 Stop`);
  process.exit(0);
});
for (;;) {
  await tick();
  await new Promise((resolve) => setTimeout(resolve, interval));
}
