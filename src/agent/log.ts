/**
 * 日志：结构化 agent 日志 + 请求快照 + 生命周期 hooks。
 *
 * 三样东西：
 *   1. `agent-YYYYMMDD.log`：一行一个 JSON，级别/模块/字段完整；同步写盘，
 *      崩了最后几行也还在；写不进去绝不拖垮 agent。
 *   2. `request-<页>.log`：模型这次**实际收到的消息列**。每次请求覆盖当前页，
 *      上下文压缩时翻页（新一代上下文 = 新文件）。
 *   3. hooks：provider 终态（stopReason / errorMessage / usage）；压缩翻页/compact.info
 *      由 compaction 摘要钩子在成功产出摘要时单点回调（见 compaction.ts / bot.ts）。
 *
 * 另外每 60 秒记一行 `memory`：RSS/heap。OOM 被杀时 stderr 通常什么都没有，
 * 这一行是唯一能看出"崩之前内存在涨"的证据。
 */
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GenerationTask, hook } from '@earendil-works/pi-durable';
import type { HookRegistration } from '@earendil-works/pi-durable';
import type { Message } from '@earendil-works/pi-ai';
import type { LogEvent } from '../core/events.ts';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LoggerOptions {
  /** 落盘目录，通常是 `./bots/<name>/logs`。 */
  dir: string;
  /** 注入时钟（测试用）。 */
  now?: () => Date;
  /** 注入 stdout 镜像（测试用；默认 warn/error 走 console）。 */
  mirror?: (level: LogLevel, line: string) => void;
}

export interface ModuleLogger {
  debug(data?: Record<string, unknown>): void;
  info(data?: Record<string, unknown>): void;
  warn(data?: Record<string, unknown>): void;
  error(data?: Record<string, unknown>): void;
}

export interface Logger extends ModuleLogger {
  /** 固定模块名，省得每行都写一遍。 */
  with(mod: string): ModuleLogger;
  /** 当前落盘目录与文件（诊断用）。 */
  readonly dir: string;
  readonly file: string;
}

export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 事件落盘字段：事件等级写在 eventLevel，不覆盖日志器的公共 level。 */
export function eventLogFields(event: LogEvent): Record<string, unknown> {
  return {
    type: event.type,
    phase: event.phase,
    ...(event.key == null ? {} : { key: event.key }),
    kind: event.kind,
    eventLevel: event.level,
    silent: event.silent === true,
    text: event.text,
    payload: event.payload ?? null,
    eventTs: event.ts,
  };
}

/** 保留原值；只有不能 JSON 序列化时才退成明确文本。 */
function serializable(value: unknown): unknown {
  if (value == null || typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string')
    return value;
  try {
    JSON.stringify(value);
    return value;
  } catch {
    return '[unserializable]';
  }
}

function dayStamp(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

/** 建结构化日志器；按天切文件，warn/error 同时镜像到控制台。 */
export function createLogger(options: LoggerOptions): Logger {
  const now = options.now ?? ((): Date => new Date());
  const mirror =
    options.mirror ??
    ((level: LogLevel, line: string): void => {
      if (level === 'error') console.error(line);
      else if (level === 'warn') console.warn(line);
    });

  const fileAt = (date: Date): string => join(options.dir, `agent-${dayStamp(date)}.log`);
  let dirReady = false;
  let failureReported = false;

  const write = (level: LogLevel, mod: string, data?: Record<string, unknown>): void => {
    const timestamp = now();
    const record: Record<string, unknown> = { ts: timestamp.toISOString(), level, mod };
    for (const [key, value] of Object.entries(data ?? {})) record[key] = serializable(value);
    const line = JSON.stringify(record);
    try {
      if (!dirReady) {
        mkdirSync(options.dir, { recursive: true });
        dirReady = true;
      }
      appendFileSync(fileAt(timestamp), `${line}\n`);
    } catch (error: unknown) {
      // 日志是旁路：写不进去不能拖垮 agent；只在首次失败时提示控制台，之后不再刷屏。
      if (!failureReported) {
        failureReported = true;
        console.error('agent log unavailable:', describeError(error));
      }
    }
    if (level === 'warn' || level === 'error') mirror(level, `[${level}] ${mod} ${line}`);
  };

  const at = (mod: string): ModuleLogger => ({
    debug: (data) => write('debug', mod, data),
    info: (data) => write('info', mod, data),
    warn: (data) => write('warn', mod, data),
    error: (data) => write('error', mod, data),
  });

  return {
    ...at('root'),
    with: at,
    dir: options.dir,
    get file(): string {
      return fileAt(now());
    },
  };
}

// ── 请求快照：一页 = 一代上下文 ──

function pageFile(dir: string, page: number): string {
  return join(dir, `request-${String(page).padStart(3, '0')}.log`);
}

function renderMessage(message: Message): string {
  const text =
    typeof message.content === 'string'
      ? message.content
      : (() => {
          try {
            return JSON.stringify(message.content) ?? 'null';
          } catch {
            return '[unserializable]';
          }
        })();
  const lines: string[] = [`[${String(message.role)}] ${text.replace(/\n/g, '\n  ')}`];
  // 系统消息的提示词正文在 sections 里，不在 content：只打 content 会看到空的 [system]。
  const sections = (message as { sections?: Record<string, string | null> }).sections;
  for (const [key, value] of Object.entries(sections ?? {})) {
    lines.push(`  [section:${key}]`);
    if (value == null) {
      lines.push('    (removed)');
      continue;
    }
    for (const line of value.split('\n')) lines.push(`    ${line}`);
  }
  return lines.join('\n');
}

export interface RequestLogOptions {
  dir: string;
  /** 当前工具名列表，写进日志头。 */
  tools: () => readonly string[];
  now?: () => Date;
}

export interface RequestLog {
  /** 写一代上下文（**覆盖写**当前页）。 */
  writeRequest(messages: readonly Message[]): void;
  /** 翻页：发生上下文压缩，下一代上下文开始。 */
  nextPage(): void;
  readonly page: number;
  readonly file: string;
}

/** 建请求快照日志；每页覆盖写，压缩时 `nextPage()` 切到新文件。 */
export function createRequestLog(options: RequestLogOptions): RequestLog {
  const now = options.now ?? ((): Date => new Date());
  let page = 1;
  let round = 0;
  return {
    get page(): number {
      return page;
    },
    get file(): string {
      return pageFile(options.dir, page);
    },
    writeRequest(messages: readonly Message[]): void {
      round += 1;
      const header = [
        `# request at ${now().toISOString()}`,
        `# round ${round}`,
        `# page ${page}`,
        `# tools ${options.tools().join(', ')}`,
      ].join('\n');
      const body = messages.map(renderMessage).join('\n\n');
      try {
        mkdirSync(options.dir, { recursive: true });
        writeFileSync(this.file, `${header}\n\n${body}\n`);
      } catch (error: unknown) {
        // 旁路，不拖垮 agent。
        console.error('request log write failed:', describeError(error));
      }
    },
    nextPage(): void {
      page += 1;
      round = 0;
    },
  };
}

// ── 生命周期 hooks ──

export interface LoggingHooksOptions {
  logger: Logger;
  requestLog: RequestLog;
  /**
   * 每轮请求终态附带的现场快照（身体/位置/背包/环境）。
   * 事后还原“它当时看到什么、拿着什么、在哪”靠这一条，不靠猜。
   */
  state?: () => Record<string, unknown>;
}

/** provider 终态的日志 hooks；不改变请求内容。压缩日志/翻页不在钩子这里处理。 */
export function loggingHooks(options: LoggingHooksOptions): HookRegistration[] {
  const provider = options.logger.with('provider');
  let pendingSnapshot: { state: Record<string, unknown>; error: string | null } | null = null;
  return [
    hook(GenerationTask, {
      beforeRequest: (request) => {
        options.requestLog.writeRequest(request.messages);
        try {
          pendingSnapshot = { state: options.state?.() ?? {}, error: null };
        } catch (error: unknown) {
          // 快照是诊断旁路：采样失败如实记录错误，既不静默成空对象，也不拖垮请求。
          pendingSnapshot = { state: {}, error: describeError(error) };
        }
        return undefined;
      },
      afterResponse: (message) => {
        const failed = message.stopReason === 'error' || message.errorMessage != null;
        const snapshot = pendingSnapshot;
        pendingSnapshot = null;
        const snapshotFields =
          snapshot == null
            ? { snapshot: null, snapshotError: '快照未在请求前采样' }
            : snapshot.error != null
              ? { snapshot: null, snapshotError: snapshot.error }
              : snapshot.state;
        const data: Record<string, unknown> = {
          ...snapshotFields,
          provider: message.provider,
          model: message.model,
          stopReason: message.stopReason,
          inputTokens: message.usage?.input ?? null,
          outputTokens: message.usage?.output ?? null,
          cacheReadTokens: message.usage?.cacheRead ?? null,
          cacheWriteTokens: message.usage?.cacheWrite ?? null,
          totalTokens: message.usage?.totalTokens ?? null,
          error: message.errorMessage ?? null,
          content: Array.isArray(message.content) ? message.content.map((part) => part.type) : typeof message.content,
        };
        if (failed) provider.error(data);
        else provider.info(data);
        return undefined;
      },
    }),
  ];
}

/** 每 60 秒记一行内存；返回停止函数。定时器 unref，不会吊住进程。 */
export function startMemorySampler(logger: Logger, intervalMs = 60_000): () => void {
  const log = logger.with('memory');
  const timer = setInterval(() => {
    const usage = process.memoryUsage();
    log.info({
      rssMb: Math.round(usage.rss / 1024 / 1024),
      heapUsedMb: Math.round(usage.heapUsed / 1024 / 1024),
      heapTotalMb: Math.round(usage.heapTotal / 1024 / 1024),
      externalMb: Math.round(usage.external / 1024 / 1024),
      arrayBuffersMb: Math.round(usage.arrayBuffers / 1024 / 1024),
    });
  }, intervalMs);
  (timer as { unref?: () => void }).unref?.();
  return () => clearInterval(timer);
}
