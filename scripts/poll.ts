/**
 * 外部轮询控制器（supervise/monitor）共享的纯函数。
 *
 * 两个脚本自身是顶层循环、无法 import 直测，所以把可判定的逻辑都沉到这里：
 * 忙闲与动作时长、日志增量定位。两个函数都只吃结构化输入——
 * 展示文本不参与任何判定（那是 M2 与 monitor 卡死检测失效的共同根因）。
 */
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
 * 日志窗口的增量起始索引：按绝对行号（/logs 的 startLine）定位，不按整行内容相等。
 * 首次（lastLine=null）展示窗口末尾 3 行；绝对行号倒退（文件被重写）→ 回到窗口开头，
 * 宁可重放不可漏。
 */
export function nextLogStart(
  lastLine: number | null,
  logWindow: { lines: readonly string[]; startLine: number },
): number {
  if (lastLine == null) return Math.max(0, logWindow.lines.length - 3);
  return Math.max(0, lastLine + 1 - logWindow.startLine);
}

/** 把一行结构化日志压成可读文本；非 JSON 或调试/请求日志跳过。 */
export function formatLogLine(raw: string): string | null {
  try {
    const event = JSON.parse(raw) as Record<string, unknown>;
    const mod = String(event.mod ?? '?');
    const level = String(event.level ?? 'info');
    if (mod === 'request' || level === 'debug') return null;
    const bits: string[] = [];
    for (const key of ['event', 'state', 'eventLevel', 'tool', 'stopReason', 'kind', 'detail', 'error', 'percent']) {
      if (event[key] != null) bits.push(`${key}=${String(event[key])}`);
    }
    const text = typeof event.text === 'string' ? event.text : '';
    return `  ${mod}/${level}: ${bits.join(' ')}${text === '' ? '' : ' · ' + text}`;
  } catch {
    return null;
  }
}
