/**
 * 身体侧脚本执行：RunScript 原语的进程内会话运行时。
 *
 * 每次 RunScript 在宿主进程内创建一个独立 vm 上下文（见 script_vm.ts），向脚本注入
 * 当前连接的真实 Mineflayer `bot` 与受控便利层。受控动作/只读接口复用宿主原语与
 * 参数校验，经单一串行队列执行；原始 `bot` 路径不经过这些队列与守卫，脚本按可信
 * 代码运行（vm 不是安全边界）。
 *
 * 可挂起：反射抢占身体时 Runner 调 suspend()，当前等待中的原语被 abort 并挂起，
 * 脚本会话保留；Runner 之后调 resume()：可续做原语用检查点恢复，不可续做/只读
 * 调用在脚本调用处收到 kind='interrupted' 错误（只读调用重做）。挂起时本次尝试
 * 以占位文本结算，Runner 因 interrupted 丢弃，最终完成时只发一条 tool.done。
 *
 * 超时完全由调用方参数 timeoutSeconds 指定（墙钟，从执行开始算起，挂起期间也计时），
 * 到点以 timeout 结束会话并清理脚本计时器、abort signal；没有能力调用次数上限，也没有
 * 固定内存上限。同步 CPU 阻塞无法被超时/Stop 打断（与宿主共享事件循环）。
 */
import type { ActionContext } from '../shared/body.ts';
import type { Primitive } from './primitives.ts';
import { createScriptVm, ScriptApiError, type ScriptErrorInfo, type ScriptVm } from './script_vm.ts';

export interface ScriptHost {
  /** 当前连接的真实 Mineflayer bot，脚本上下文以 `bot` 全局直接持有。 */
  bot: unknown;
  /** 脚本可以直接调用的动作原语名（不含 RunScript 自己）。 */
  actions: readonly string[];
  /** 复用 catalog 的参数校验；通过时返回补全默认值/descriptions 的参数。 */
  validateAction(
    name: string,
    args: Record<string, unknown>,
  ): { ok: true; args: Record<string, unknown> } | { ok: false; message: string };
  invoke(name: string, args: Record<string, unknown>, context: ActionContext): Promise<string>;
  resume(name: string, args: Record<string, unknown>, context: ActionContext, checkpoint: unknown): Promise<string>;
  canResume(name: string): boolean;
  /** 有序停机时清理脚本当前正在等待的动作留下的现场（与 Primitive.stop 语义一致）。 */
  stop?(name: string, args: Record<string, unknown>, context: ActionContext, checkpoint: unknown): Promise<string>;
  observe(): unknown;
  locateBlock(name: string, radius: number): unknown;
  reflexNames: readonly string[];
  overridableReflexes: readonly string[];
}

export interface ScriptPrimitive extends Primitive {
  suspend(args: Record<string, unknown>, context: ActionContext): void;
  resume(args: Record<string, unknown>, context: ActionContext, checkpoint: unknown): Promise<string>;
  stop(context: ActionContext, checkpoint: unknown): Promise<string>;
  shutdown(): void;
}

const SESSION_ENDED_MESSAGE = '脚本会话已结束';

type RpcOutcome = { ok: true; value: unknown } | { ok: false; error: { kind: string; message: string } };

interface QueuedRpc {
  method: 'action' | 'observe' | 'locateBlock';
  name?: string;
  args: Record<string, unknown>;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  scriptSettled: boolean;
}

interface ActiveRpc extends QueuedRpc {
  controller: AbortController | null;
  checkpoint: unknown;
  interruptedBySuspend: boolean;
  abortedBySuspend: boolean;
  outcomeSettled: boolean;
  outcome: RpcOutcome | null;
  done: Promise<void>;
  resolveDone: () => void;
}

interface PendingCleanup {
  name: string;
  args: Record<string, unknown>;
  checkpoint: unknown;
  done: Promise<void>;
}

interface AttemptInfo {
  context: ActionContext;
  resolve: (text: string) => void;
  settled: boolean;
  onAbort: () => void;
}

function safeString(value: unknown): string {
  try {
    return String(value);
  } catch {
    // Object.create(null)、抛错 toString 等不可字符串化值统一回落固定文本
    return '[unprintable]';
  }
}

function safeStringField(error: unknown, key: string): string | undefined {
  try {
    if (error == null) return undefined;
    const value = (error as Record<string, unknown>)[key];
    return typeof value === 'string' ? value : undefined;
  } catch {
    // 读取 message getter / Proxy 抛错时视作字段不可读
    return undefined;
  }
}

function errorText(error: unknown): string {
  return safeStringField(error, 'message') ?? safeString(error);
}

/**
 * 把脚本上下文域传入的参数对象归一化成宿主对象。
 *
 * 跨 vm 上下文的对象/数组原型属于脚本域；JSON 往返把它们变成宿主普通对象/数组，
 * 供参数校验、队列和 overrides 记录使用。不可 JSON 化的值保持原样，由校验拒绝。
 */
function toHostValue(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  try {
    return JSON.parse(JSON.stringify(value)) as unknown;
  } catch {
    return value;
  }
}

function formatWall(ms: number): string {
  if (ms >= 60_000) return ms % 60_000 === 0 ? `${ms / 60_000} 分钟` : `${(ms / 60_000).toFixed(1)} 分钟`;
  if (ms >= 1000) {
    const seconds = ms / 1000;
    return Number.isInteger(seconds) ? `${seconds} 秒` : `${seconds.toFixed(1)} 秒`;
  }
  return `${ms} 毫秒`;
}

function formatSuccess(returned: string | null, stdout: string): string {
  const sections: string[] = [];
  if (returned !== null) sections.push(`返回值：\n${returned}`);
  if (stdout !== '') sections.push(`输出：\n${stdout.endsWith('\n') ? stdout.slice(0, -1) : stdout}`);
  return sections.length === 0 ? '脚本执行完成（没有输出）' : sections.join('\n\n');
}

function formatFailure(kind: unknown, message: unknown, stdout: string, line?: unknown, source?: unknown): string {
  const location = line == null ? '' : `\n第 ${safeString(line)} 行${source == null ? '' : `：${safeString(source)}`}`;
  const output = stdout === '' ? '' : `\n\n输出：\n${stdout.endsWith('\n') ? stdout.slice(0, -1) : stdout}`;
  return `脚本失败（${safeString(kind)}）：${safeString(message)}${location}${output}`;
}

class ScriptSession {
  private readonly code: string;
  private readonly host: ScriptHost;
  private readonly timeoutMs: number;
  private runtime: ScriptVm | null = null;
  private stdout = '';
  private queue: QueuedRpc[] = [];
  private activeRpc: ActiveRpc | null = null;
  private processing = false;
  private attemptInfo: AttemptInfo | null = null;
  private suspended = false;
  private desiredOverrides: readonly string[] | null = null;
  private finished = false;
  private terminalText: string | null = null;
  private pendingCleanup: PendingCleanup | null = null;
  private wallTimer: NodeJS.Timeout | null = null;
  private readonly deadline: number;

  constructor(code: string, host: ScriptHost, timeoutMs: number) {
    this.code = code;
    this.host = host;
    this.timeoutMs = timeoutMs;
    this.deadline = Date.now() + timeoutMs;
    this.armWallTimer();
  }

  attempt(context: ActionContext): Promise<string> {
    if (this.finished) return Promise.resolve(this.terminalText ?? '');
    this.suspended = false;
    this.detachAttemptListener();
    return new Promise<string>((resolve) => {
      const info: AttemptInfo = {
        context,
        resolve,
        settled: false,
        onAbort: () => {
          this.abortExternal();
        },
      };
      this.attemptInfo = info;
      if (context.signal.aborted) {
        this.abortExternal();
        return;
      }
      context.signal.addEventListener('abort', info.onAbort, { once: true });
      if (this.desiredOverrides != null) context.overrides?.(this.desiredOverrides);
      if (this.runtime == null) this.startRuntime();
      if (this.activeRpc?.interruptedBySuspend === true) {
        void this.resumeInterruptedRpc();
      } else {
        this.pumpRpc();
      }
      if (this.finished && !info.settled) {
        info.settled = true;
        info.resolve(this.terminalText ?? '');
      }
    });
  }

  suspend(): void {
    if (this.finished || this.suspended) return;
    this.suspended = true;
    const info = this.attemptInfo;
    if (info != null && !info.settled) {
      info.settled = true;
      info.resolve('');
    }
    const req = this.activeRpc;
    if (req != null) {
      if (!req.outcomeSettled) {
        req.abortedBySuspend = true;
        req.controller?.abort();
      }
      req.interruptedBySuspend = true;
    }
  }

  abortExternal(): void {
    if (this.finished) return;
    const info = this.attemptInfo;
    const req = this.activeRpc;
    if (req != null && req.method === 'action' && req.name != null) {
      this.pendingCleanup = { name: req.name, args: req.args, checkpoint: req.checkpoint, done: req.done };
    }
    this.finished = true;
    this.terminalText = '';
    // 脚本被 Stop/死亡/断线/外部 abort 终止时，正在等的身体原语也必须停手。
    req?.controller?.abort();
    this.failPendingRpcs();
    this.cleanup();
    if (info != null && !info.settled) {
      info.settled = true;
      info.resolve('');
    }
  }

  shutdown(): void {
    this.abortExternal();
  }

  takeCleanup(): PendingCleanup | null {
    const cleanup = this.pendingCleanup;
    this.pendingCleanup = null;
    return cleanup;
  }

  get isFinished(): boolean {
    return this.finished;
  }

  private detachAttemptListener(): void {
    const info = this.attemptInfo;
    if (info != null) info.context.signal.removeEventListener('abort', info.onAbort);
  }

  private cleanup(): void {
    this.detachAttemptListener();
    this.attemptInfo = null;
    if (this.wallTimer != null) {
      clearTimeout(this.wallTimer);
      this.wallTimer = null;
    }
    this.runtime?.terminate();
  }

  private armWallTimer(): void {
    if (this.finished) return;
    const remaining = this.deadline - Date.now();
    if (remaining <= 0) {
      this.wallTimer = null;
      this.finishWithFailure('timeout', `脚本达到指定超时（${formatWall(this.timeoutMs)}），已强制停止`);
      return;
    }
    // Node 定时器单次最大约 24.8 天；超过时分段续等，避免溢出成 1ms 提前超时。
    const chunk = Math.min(remaining, 2_147_483_647);
    this.wallTimer = setTimeout(() => {
      this.wallTimer = null;
      this.armWallTimer();
    }, chunk);
    (this.wallTimer as { unref?: () => void }).unref?.();
  }

  private finishWithFailure(kind: string, message: string): void {
    this.finishWithText(formatFailure(kind, message, this.stdout));
  }

  private finishWithText(text: string): void {
    if (this.finished) return;
    const info = this.attemptInfo;
    this.finished = true;
    this.terminalText = text;
    // 指定超时/脚本自己结束时，正在等的身体原语也要停手。
    this.activeRpc?.controller?.abort();
    this.failPendingRpcs();
    this.cleanup();
    if (info != null && !info.settled) {
      info.settled = true;
      info.resolve(text);
    }
  }

  private resolveRpc(rpc: QueuedRpc, value: unknown): void {
    if (rpc.scriptSettled) return;
    rpc.scriptSettled = true;
    rpc.resolve(value);
  }

  private rejectRpc(rpc: QueuedRpc, error: ScriptApiError): void {
    if (rpc.scriptSettled) return;
    rpc.scriptSettled = true;
    rpc.reject(error);
  }

  private failPendingRpcs(): void {
    const fail = (rpc: QueuedRpc): void => {
      this.rejectRpc(rpc, new ScriptApiError('failed', SESSION_ENDED_MESSAGE));
    };
    if (this.activeRpc != null) fail(this.activeRpc);
    const queued = this.queue;
    this.queue = [];
    for (const rpc of queued) fail(rpc);
  }

  private startRuntime(): void {
    if (this.runtime != null || this.finished) return;
    try {
      const runtime = createScriptVm({
        bot: this.host.bot,
        actions: this.host.actions,
        action: (name, args) => this.action(name, args),
        observe: () => this.observe(),
        locateBlock: (name, radius) => this.locateBlock(name, radius),
        setOverrides: (names) => this.setOverrides(names),
        print: (text) => {
          this.stdout += `${text}\n`;
        },
        onCallbackError: (info: ScriptErrorInfo) => {
          if (this.finished) return;
          this.finishWithText(formatFailure(info.kind, info.message, this.stdout, info.line, info.source));
        },
      });
      this.runtime = runtime;
      void runtime.run(this.code).then(
        (outcome) => {
          if (this.finished) return;
          if (outcome.ok) {
            this.finishWithText(formatSuccess(outcome.returned, this.stdout));
          } else {
            const err = outcome.error;
            this.finishWithText(formatFailure(err.kind, err.message, this.stdout, err.line, err.source));
          }
        },
        (error: unknown) => {
          if (this.finished) return;
          this.finishWithText(formatFailure('failed', errorText(error), this.stdout));
        },
      );
    } catch (error: unknown) {
      this.finished = true;
      this.terminalText = formatFailure('failed', `脚本启动失败：${errorText(error)}`, this.stdout);
      this.failPendingRpcs();
      this.cleanup();
    }
  }

  private action(name: string, rawArgs: unknown): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      if (this.finished) {
        reject(new ScriptApiError('failed', SESSION_ENDED_MESSAGE));
        return;
      }
      if (!this.host.actions.includes(name)) {
        reject(new ScriptApiError('bad_argument', `没有可用的动作：${name || '（空）'}`));
        return;
      }
      const args = toHostValue(rawArgs);
      if (args != null && (typeof args !== 'object' || Array.isArray(args))) {
        reject(new ScriptApiError('bad_argument', '动作参数必须是对象'));
        return;
      }
      const validation = this.host.validateAction(name, args == null ? {} : (args as Record<string, unknown>));
      if (!validation.ok) {
        reject(new ScriptApiError('bad_argument', validation.message));
        return;
      }
      this.queue.push({
        method: 'action',
        name,
        args: validation.args,
        resolve: (value) => resolve(value as string),
        reject,
        scriptSettled: false,
      });
      this.pumpRpc();
    });
  }

  private observe(): Promise<unknown> {
    return new Promise<unknown>((resolve, reject) => {
      if (this.finished) {
        reject(new ScriptApiError('failed', SESSION_ENDED_MESSAGE));
        return;
      }
      this.queue.push({ method: 'observe', args: {}, resolve, reject, scriptSettled: false });
      this.pumpRpc();
    });
  }

  private locateBlock(name: unknown, radius: unknown): Promise<unknown> {
    return new Promise<unknown>((resolve, reject) => {
      if (this.finished) {
        reject(new ScriptApiError('failed', SESSION_ENDED_MESSAGE));
        return;
      }
      const blockName = typeof name === 'string' ? name : '';
      const parsedRadius = radius == null ? 64 : radius;
      if (blockName.trim() === '') {
        reject(new ScriptApiError('bad_argument', 'locateBlock 需要方块 id'));
        return;
      }
      if (
        typeof parsedRadius !== 'number' ||
        !Number.isInteger(parsedRadius) ||
        parsedRadius < 8 ||
        parsedRadius > 128
      ) {
        reject(new ScriptApiError('bad_argument', 'locateBlock 的 radius 要是 8–128 的整数'));
        return;
      }
      this.queue.push({
        method: 'locateBlock',
        args: { name: blockName, radius: parsedRadius },
        resolve,
        reject,
        scriptSettled: false,
      });
      this.pumpRpc();
    });
  }

  private setOverrides(rawNames: unknown): Promise<null> {
    return new Promise<null>((resolve, reject) => {
      if (this.finished) {
        reject(new ScriptApiError('failed', SESSION_ENDED_MESSAGE));
        return;
      }
      if (!Array.isArray(rawNames)) {
        reject(new ScriptApiError('bad_argument', 'reflexes.claim 需要反射名字符串'));
        return;
      }
      const rawList = Array.from(rawNames as readonly unknown[]);
      if (rawList.some((name) => typeof name !== 'string')) {
        reject(new ScriptApiError('bad_argument', 'reflexes.claim 需要反射名字符串'));
        return;
      }
      const names = [...new Set(rawList as string[])];
      for (const name of names) {
        if (!this.host.reflexNames.includes(name)) {
          reject(new ScriptApiError('bad_argument', `没有叫 ${name} 的反射`));
          return;
        }
        if (!this.host.overridableReflexes.includes(name)) {
          reject(new ScriptApiError('bad_argument', `反射 ${name} 不可覆盖`));
          return;
        }
      }
      this.desiredOverrides = names;
      if (!this.suspended && this.attemptInfo != null && !this.attemptInfo.settled) {
        this.attemptInfo.context.overrides?.(names);
      }
      resolve(null);
    });
  }

  private pumpRpc(): void {
    if (this.finished || this.suspended || this.processing) return;
    const next = this.queue.shift();
    if (next == null) return;
    this.processing = true;
    let resolveDone = (): void => {};
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    const req: ActiveRpc = {
      ...next,
      controller: null,
      checkpoint: undefined,
      interruptedBySuspend: false,
      abortedBySuspend: false,
      outcomeSettled: false,
      outcome: null,
      done,
      resolveDone,
    };
    this.activeRpc = req;
    if (next.method === 'action') {
      this.startActionAttempt(req, next.name ?? '', next.args, 'invoke');
      return;
    }
    this.executeReadOnly(req);
  }

  private executeReadOnly(req: ActiveRpc): void {
    try {
      const value =
        req.method === 'observe'
          ? this.host.observe()
          : this.host.locateBlock(String(req.args.name), Number(req.args.radius));
      this.resolveRpc(req, value);
    } catch (error: unknown) {
      this.rejectRpc(req, new ScriptApiError('failed', errorText(error)));
    }
    this.completeRpc();
  }

  private startActionAttempt(
    req: ActiveRpc,
    name: string,
    args: Record<string, unknown>,
    mode: 'invoke' | 'resume',
    checkpoint?: unknown,
  ): void {
    const controller = new AbortController();
    req.controller = controller;
    req.abortedBySuspend = false;
    req.outcomeSettled = false;
    req.outcome = null;
    let resolveDone = (): void => {};
    req.done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    req.resolveDone = resolveDone;
    const context: ActionContext = {
      signal: controller.signal,
      origin: 'model',
      checkpoint: (value: unknown) => {
        req.checkpoint = value;
      },
    };
    let work: Promise<string>;
    try {
      work = Promise.resolve(
        mode === 'invoke' ? this.host.invoke(name, args, context) : this.host.resume(name, args, context, checkpoint),
      );
    } catch (error: unknown) {
      // 宿主同步抛错与异步拒绝走同一失败结算路径
      work = Promise.reject(error);
    }
    work
      .then(
        (text) => {
          req.outcomeSettled = true;
          req.outcome = { ok: true, value: text };
        },
        (error: unknown) => {
          req.outcomeSettled = true;
          req.outcome = { ok: false, error: { kind: 'failed', message: errorText(error) } };
        },
      )
      .finally(() => {
        req.resolveDone();
        if (this.finished) {
          this.rejectRpc(req, new ScriptApiError('failed', SESSION_ENDED_MESSAGE));
          this.completeRpc();
          return;
        }
        if (req.interruptedBySuspend || this.suspended) return;
        const outcome = req.outcome;
        if (outcome == null) return;
        if (outcome.ok) this.resolveRpc(req, outcome.value);
        else this.rejectRpc(req, new ScriptApiError(outcome.error.kind, outcome.error.message));
        this.completeRpc();
      });
  }

  private async resumeInterruptedRpc(): Promise<void> {
    const req = this.activeRpc;
    if (req == null || !req.interruptedBySuspend) {
      this.pumpRpc();
      return;
    }
    await req.done;
    if (this.finished || this.suspended) return;
    if (req.outcomeSettled && !req.abortedBySuspend && req.outcome != null) {
      if (req.outcome.ok) this.resolveRpc(req, req.outcome.value);
      else this.rejectRpc(req, new ScriptApiError(req.outcome.error.kind, req.outcome.error.message));
      this.completeRpc();
      return;
    }
    if (req.method === 'action' && req.name != null && this.host.canResume(req.name)) {
      req.interruptedBySuspend = false;
      this.startActionAttempt(req, req.name, req.args, 'resume', req.checkpoint);
      return;
    }
    if (req.method !== 'action') {
      req.interruptedBySuspend = false;
      this.executeReadOnly(req);
      return;
    }
    this.rejectRpc(
      req,
      new ScriptApiError('interrupted', `动作 ${req.name ?? ''} 被反射打断，调用处收到 interrupted 错误`),
    );
    this.completeRpc();
  }

  private completeRpc(): void {
    this.activeRpc = null;
    this.processing = false;
    this.pumpRpc();
  }
}

export function createScriptPrimitive(host: ScriptHost): { primitive: ScriptPrimitive; shutdown: () => void } {
  let active: ScriptSession | null = null;
  let lastCleanup: PendingCleanup | null = null;
  let seq = 0;

  const primitive = (async (args: Record<string, unknown>, context: ActionContext): Promise<string> => {
    if (active != null) {
      active.shutdown();
      active = null;
    }
    lastCleanup = null;
    const timeoutSeconds = Number(args.timeoutSeconds);
    if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1) {
      return '参数不对：timeoutSeconds 必须是正整数';
    }
    const id = `s${++seq}`;
    const session = new ScriptSession(safeString(args.code ?? ''), host, timeoutSeconds * 1000);
    active = session;
    context.checkpoint({ scriptId: id });
    try {
      return await session.attempt(context);
    } finally {
      if (session.isFinished && active === session) {
        lastCleanup = session.takeCleanup() ?? lastCleanup;
        active = null;
      }
    }
  }) as ScriptPrimitive;

  primitive.suspend = (): void => {
    active?.suspend();
  };

  primitive.resume = async (
    _args: Record<string, unknown>,
    context: ActionContext,
    _checkpoint: unknown,
  ): Promise<string> => {
    const session = active;
    if (session == null) return '脚本续做失败：找不到还在运行的脚本';
    try {
      return await session.attempt(context);
    } finally {
      if (session.isFinished && active === session) {
        lastCleanup = session.takeCleanup() ?? lastCleanup;
        active = null;
      }
    }
  };

  primitive.stop = async (context: ActionContext): Promise<string> => {
    const session = active;
    if (session != null && !session.isFinished) session.abortExternal();
    const cleanup = session?.takeCleanup() ?? lastCleanup;
    lastCleanup = null;
    active = null;
    if (cleanup == null || host.stop == null) return '';
    // 等正在等的内部原语真的收手；等待跟随停止调用传入的 signal（不再另设固定秒数）。
    await new Promise<void>((resolve) => {
      if (context.signal.aborted) {
        resolve();
        return;
      }
      const onAbort = (): void => resolve();
      context.signal.addEventListener('abort', onAbort, { once: true });
      void cleanup.done.then(() => {
        context.signal.removeEventListener('abort', onAbort);
        resolve();
      });
    });
    try {
      return await host.stop(cleanup.name, cleanup.args, context, cleanup.checkpoint);
    } catch (error: unknown) {
      return `脚本内动作清理失败：${errorText(error)}`;
    }
  };

  primitive.shutdown = (): void => {
    active?.shutdown();
    active = null;
    lastCleanup = null;
  };

  return { primitive, shutdown: primitive.shutdown };
}
