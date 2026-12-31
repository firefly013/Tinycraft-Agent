/**
 * 最小外部管理口：只绑 127.0.0.1，默认关。
 *
 * 用途：外面看一眼状态 / 日志 / 最近截图，或者塞一句话给它、让它停下。
 * 不做鉴权体系：可选一个 `ADMIN_TOKEN` 头，够本机开发用。
 */
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { readFileSync, statSync } from 'node:fs';
import type { CurrentAction } from './runner.ts';

export interface AdminOptions {
  /** 0 = 随机端口（测试用）。 */
  port: number;
  host?: string;
  token?: string;
  username: string;
  describe: () => string;
  /** 当前动作（结构化）；null = 空闲。忙闲判定看 null，展示文案不参与。 */
  action: () => CurrentAction | null;
  /** 视觉状态（off / loading / on / failed）。 */
  vision: () => string;
  trace: () => readonly string[];
  screenshot: () => { file: string; takenAt: number } | null;
  /** Token 预算快照（used/limit/exhausted）；不给就不显示。 */
  budget?: () => unknown;
  /** 当前 agent 日志文件；每次 `/logs` 请求求值（天切后返回新文件）。 */
  logFile: () => string;
  /** 注入一条用户消息（等价于有人跟它说话）。 */
  message: (text: string) => Promise<void>;
  /** 有序停机：等动作把现场收拾完再返回回执。 */
  stop: () => string | Promise<string>;
}

export interface AdminServer {
  port: number;
  url: string;
  close(): Promise<void>;
}

interface Reply {
  status: number;
  json: unknown;
}

const MAX_BODY = 64 * 1024;

class BodyTooLargeError extends Error {
  constructor() {
    super(`body too large (limit ${MAX_BODY} bytes)`);
    this.name = 'BodyTooLargeError';
  }
}

/** 读请求体并限长；超过 `MAX_BODY` 拒绝并继续排空请求体，让 413 响应能发回客户端。 */
function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooLarge = false;
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > MAX_BODY) {
        tooLarge = true;
        chunks.length = 0;
        reject(new BodyTooLargeError());
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (!tooLarge) resolve(Buffer.concat(chunks).toString('utf8'));
    });
    request.on('error', (error) => {
      if (!tooLarge) reject(error);
    });
  });
}

type LogWindow =
  { ok: true; file: string; fileKey: string; lines: string[]; startLine: number } | { ok: false; error: string };

/** 文件物理行（0 基）：去掉末尾换行终止符，中间/结尾的连续空行都按物理空行保留。 */
function physicalLines(text: string): string[] {
  if (text === '') return [];
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function fileKeyOf(file: string, stat: { ino: number; mtimeMs: number; size: number }): string {
  return `${file}|ino=${stat.ino}|mtime=${stat.mtimeMs}|size=${stat.size}`;
}

/**
 * 读日志文件末尾若干行；返回物理连续窗口（包含空行）、窗口首行的物理绝对行号（0 基）与
 * fileKey（路径+inode+mtime+size，跨天换文件或文件被重写时变化）。文件不存在返回空窗口；
 * 其它读取/stat 失败如实返回错误，不伪装成空文件。
 */
function tailWindow(file: string, count?: number): LogWindow {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error: unknown) {
    const code = error instanceof Error && 'code' in error ? String((error as { code?: unknown }).code) : undefined;
    if (code === 'ENOENT') return { ok: true, file, fileKey: `${file}|missing`, lines: [], startLine: 0 };
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  let fileKey: string;
  try {
    const stat = statSync(file);
    fileKey = fileKeyOf(file, stat);
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  const lines = physicalLines(text);
  const startLine = count == null ? 0 : Math.max(0, lines.length - Math.max(1, Math.floor(count)));
  return {
    ok: true,
    file,
    fileKey,
    lines: lines.slice(startLine),
    startLine: lines.length === 0 ? 0 : startLine,
  };
}

/** 启动管理 HTTP 服务；只处理几个固定路由，其余一律 404。 */
export function startAdmin(options: AdminOptions): Promise<AdminServer> {
  const host = options.host ?? '127.0.0.1';
  const startedAt = Date.now();

  const authorized = (request: IncomingMessage): boolean =>
    options.token == null || request.headers['x-admin-token'] === options.token;

  const handle = async (request: IncomingMessage): Promise<Reply> => {
    const url = new URL(request.url ?? '/', `http://${host}`);
    if (!authorized(request)) return { status: 401, json: { error: 'unauthorized' } };

    if (request.method === 'GET' && url.pathname === '/status') {
      return {
        status: 200,
        json: {
          username: options.username,
          uptimeSec: Math.round((Date.now() - startedAt) / 1000),
          describe: options.describe(),
          action: options.action(),
          vision: options.vision(),
          screenshot: options.screenshot(),
          budget: options.budget?.() ?? null,
          trace: options.trace(),
        },
      };
    }

    if (request.method === 'GET' && url.pathname === '/logs') {
      const rawTail = url.searchParams.get('tail');
      let tail: number | undefined;
      if (rawTail != null) {
        const parsed = rawTail.trim() === '' ? Number.NaN : Number(rawTail);
        if (!Number.isFinite(parsed)) return { status: 400, json: { error: 'tail must be a finite number' } };
        tail = parsed;
      }
      const logWindow = tailWindow(options.logFile(), tail);
      if (!logWindow.ok) return { status: 500, json: { error: `read log failed: ${logWindow.error}` } };
      return {
        status: 200,
        json: {
          file: logWindow.file,
          fileKey: logWindow.fileKey,
          lines: logWindow.lines,
          startLine: logWindow.startLine,
        },
      };
    }

    if (request.method === 'POST' && url.pathname === '/message') {
      let raw: string;
      try {
        raw = await readBody(request);
      } catch (error: unknown) {
        if (error instanceof BodyTooLargeError) return { status: 413, json: { error: error.message } };
        return {
          status: 400,
          json: { error: `failed to read request body: ${error instanceof Error ? error.message : String(error)}` },
        };
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return { status: 400, json: { error: 'body must be JSON: {"text":"..."}' } };
      }
      if (parsed == null || typeof parsed !== 'object') {
        return { status: 400, json: { error: 'body must be JSON: {"text":"..."}' } };
      }
      const payload = parsed as { text?: unknown };
      const text = typeof payload.text === 'string' ? payload.text.trim() : '';
      if (text === '') return { status: 400, json: { error: 'text is required' } };
      await options.message(text);
      return { status: 200, json: { ok: true } };
    }

    if (request.method === 'POST' && url.pathname === '/stop') {
      return { status: 200, json: { ok: true, result: await options.stop() } };
    }

    return { status: 404, json: { error: 'not found' } };
  };

  const server: Server = createServer((request, response: ServerResponse) => {
    void handle(request)
      .then((reply) => {
        const headers: Record<string, string> = { 'content-type': 'application/json; charset=utf-8' };
        // 请求体超限：返回明确错误后断开连接（呼应文档“超过会断开连接”）。
        if (reply.status === 413) headers.connection = 'close';
        response.writeHead(reply.status, headers);
        response.end(JSON.stringify(reply.json));
      })
      .catch((error: unknown) => {
        response.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
      });
  });

  return new Promise<AdminServer>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, host, () => {
      const address = server.address();
      const port = typeof address === 'object' && address != null ? address.port : options.port;
      resolve({
        port,
        url: `http://${host}:${port}`,
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done());
          }),
      });
    });
  });
}
