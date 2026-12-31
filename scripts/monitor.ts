/**
 * 外部监控 / 控制器：轮询 admin 口的 /status 与 /logs，实时打印；卡住时发 /stop 兜底。
 *
 * 用法：node scripts/monitor.ts --port 39002 [--interval 2000] [--stuck 600] [--logdir bots/<bot>/logs]
 * 设置了 ADMIN_TOKEN 时请求自动带 x-admin-token 头。
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { actionTiming, formatLogLine, parseMonitorConfig, planLogWindow } from './poll.ts';
import type { LogWindow, MonitorConfig } from './poll.ts';
import type { CurrentAction } from '../src/agent/runner.ts';

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const loadConfig = (): MonitorConfig => {
  try {
    return parseMonitorConfig(process.argv.slice(2), process.env.BOT);
  } catch (error: unknown) {
    console.error(`[monitor] 参数错误：${errorText(error)}`);
    process.exit(1);
  }
};
const { port, intervalMs, stuckSec, logDir } = loadConfig();
const base = `http://127.0.0.1:${port}`;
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
let logWriteWarned = false;
/** 同时打到终端和监控日志；日志失败不影响轮询，但第一次失败要明说。 */
const out = (line: string): void => {
  console.log(line);
  try {
    appendFileSync(logFile, line + '\n');
  } catch (error: unknown) {
    if (!logWriteWarned) {
      logWriteWarned = true;
      console.error(`[监控] 写 ${logFile} 失败（后续不再重复提示，轮询继续）：${errorText(error)}`);
    }
  }
};

const adminToken = process.env.ADMIN_TOKEN;
const adminHeaders: Record<string, string> = adminToken == null ? {} : { 'x-admin-token': adminToken };

type JsonResult<T> = { ok: true; value: T } | { ok: false; error: string };

const getJson = async <T>(path: string): Promise<JsonResult<T>> => {
  try {
    const response = await fetch(base + path, { headers: adminHeaders });
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      return { ok: false, error: `HTTP ${response.status}${body === '' ? '' : ` ${body}`}` };
    }
    return { ok: true, value: (await response.json()) as T };
  } catch (error: unknown) {
    return { ok: false, error: errorText(error) };
  }
};

/** POST 成功返回 null，失败返回显式原因（调用方负责打印）。 */
const post = async (path: string, body: unknown = {}): Promise<string | null> => {
  try {
    const response = await fetch(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...adminHeaders },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      return `HTTP ${response.status}${text === '' ? '' : ` ${text}`}`;
    }
    return null;
  } catch (error: unknown) {
    return errorText(error);
  }
};

const LOG_TAIL = 200;

let lastLine: number | null = null;
let lastFileKey: string | null = null;
let lastStopAt = 0;
let polls = 0;
let stops = 0;
let budgetWarned = false;

const readLogWindow = (value: unknown): LogWindow | string => {
  if (value == null || typeof value !== 'object') return '响应不是对象';
  const record = value as { lines?: unknown; startLine?: unknown; fileKey?: unknown };
  if (typeof record.startLine !== 'number' || !Number.isInteger(record.startLine) || record.startLine < 0) {
    return 'startLine 不是非负整数';
  }
  if (typeof record.fileKey !== 'string' || record.fileKey === '') {
    return '未带 fileKey（agent 版本不匹配？）';
  }
  if (!Array.isArray(record.lines) || record.lines.some((line) => typeof line !== 'string')) {
    return 'lines 不是字符串数组';
  }
  return { lines: record.lines, startLine: record.startLine, fileKey: record.fileKey };
};

const emitWindow = (window: LogWindow, startIndex: number): void => {
  lastFileKey = window.fileKey;
  for (let index = startIndex; index < window.lines.length; index += 1) {
    lastLine = window.startLine + index;
    out(formatLogLine(window.lines[index]!));
  }
};

/** 重写/截断/换日后：完整重拉窗口从 0 重放（empty 时游标归零等待新内容）。 */
const replayAll = (window: LogWindow): void => {
  lastLine = null;
  emitWindow(window, 0);
};

/**
 * 增量拉日志：常规尾部窗口；fileKey 变化、截断/重写或窗口越过未读行时
 * 重拉完整 `/logs`（无 tail），不能只重放当前 tail 窗口导致丢行。
 * 重拉失败保留游标与 fileKey，下一轮重试并如实告警。
 */
const pollLogs = async (): Promise<void> => {
  const path = lastLine == null ? '/logs' : `/logs?tail=${LOG_TAIL}`;
  const result = await getJson<unknown>(path);
  if (!result.ok) {
    out(`[${stamp()}] ⚠ /logs 请求失败：${result.error}（下一轮重试，日志游标保持）`);
    return;
  }
  let window = readLogWindow(result.value);
  if (typeof window === 'string') {
    out(`[${stamp()}] ⚠ /logs ${window}，本轮日志跳过`);
    return;
  }
  let plan = planLogWindow({ lastLine, fileKey: lastFileKey }, window);
  if (plan.action === 'refetch' || plan.action === 'reset-and-refetch') {
    const reset = plan.action === 'reset-and-refetch';
    const full = await getJson<unknown>('/logs');
    if (!full.ok) {
      const why = reset ? '日志重写/截断/换日' : '日志窗口越过未读行';
      out(`[${stamp()}] ⚠ ${why}且重拉 /logs 失败：${full.error}（下一轮重试，日志游标保持）`);
      return;
    }
    window = readLogWindow(full.value);
    if (typeof window === 'string') {
      out(`[${stamp()}] ⚠ 重拉 /logs 后响应无效：${window}，本轮日志跳过`);
      return;
    }
    if (reset) {
      replayAll(window);
      return;
    }
    plan = planLogWindow({ lastLine, fileKey: lastFileKey }, window);
    if (plan.action === 'reset-and-refetch') {
      replayAll(window);
      return;
    }
    if (plan.action === 'refetch') {
      out(
        `[${stamp()}] ⚠ 重拉完整 /logs 后仍不连续（startLine=${window.startLine}，游标=${String(lastLine)}），本轮跳过`,
      );
      return;
    }
  }
  emitWindow(window, plan.startIndex);
};

/** 一次轮询：打状态、增量拉日志、卡死时 Stop、预算告警。 */
const tick = async (): Promise<void> => {
  const statusResult = await getJson<Status>('/status');
  if (!statusResult.ok) {
    out(`[${stamp()}] admin 口没响应（${statusResult.error}）（agent 还没起或已退出）`);
    return;
  }
  const status = statusResult.value;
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

  await pollLogs();

  // 外部控制器兜底：动作持续超过阈值还在跑 → Stop。
  if (timing.busy && timing.heldSec > stuckSec && Date.now() - lastStopAt > 60_000) {
    lastStopAt = Date.now();
    out(`[${stamp()}] ⚠ 动作卡了 ${timing.heldSec}s：POST /stop`);
    const failure = await post('/stop');
    if (failure != null) out(`[${stamp()}] ⚠ POST /stop 失败：${failure}`);
    else stops += 1;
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

out(`[监控] ${base}，每 ${intervalMs}ms；卡住阈值 ${stuckSec}s；日志 ${logFile}`);
process.on('SIGINT', () => {
  out(`[监控] 退出：${polls} 次轮询，${stops} 次自动 Stop`);
  process.exit(0);
});
for (;;) {
  await tick();
  await new Promise((resolve) => setTimeout(resolve, intervalMs));
}
