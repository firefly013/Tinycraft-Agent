/**
 * 身体侧脚本执行：RunScript 原语的运行时。
 *
 * 一个 RunScript 动作 = 一个受控子进程 + vm 上下文，通过 IPC 调用宿主提供的现有
 * 原语与只读观测。用户代码不接触 Mineflayer、文件、网络、进程能力。
 *
 * 可挂起：反射抢占身体时 Runner 调 suspend()，当前等待中的原语被 abort 并挂起，
 * 脚本进程保留；Runner 之后调 resume()：可续做原语用检查点恢复，不可续做/只读
 * 调用在脚本调用处收到 kind='interrupted' 错误（只读调用重做）。挂起时本次尝试
 * 以占位文本结算，Runner 因 interrupted 丢弃，最终完成时只发一条 tool.done。
 *
 * 超时完全由调用方参数 timeoutSeconds 指定（墙钟，从执行开始算起，挂起期间也计时）；
 * 没有能力调用次数上限，也没有固定内存上限。
 */
import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { ActionContext } from '../shared/body.ts';
import type { Primitive } from './primitives.ts';

export interface ScriptHost {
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

type RpcOutcome = { ok: true; value: unknown } | { ok: false; error: { kind: string; message: string } };

interface QueuedRpc {
  id: number;
  method: 'action' | 'observe' | 'locateBlock';
  name?: string;
  args: Record<string, unknown>;
}

interface ActiveRpc extends QueuedRpc {
  controller: AbortController | null;
  checkpoint: unknown;
  interruptedBySuspend: boolean;
  abortedBySuspend: boolean;
  settled: boolean;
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

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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

function formatFailure(kind: string, message: string, stdout: string, line?: number, source?: string): string {
  const location = line == null ? '' : `\n第 ${line} 行${source == null ? '' : `：${source}`}`;
  const output = stdout === '' ? '' : `\n\n输出：\n${stdout.endsWith('\n') ? stdout.slice(0, -1) : stdout}`;
  return `脚本失败（${kind}）：${message}${location}${output}`;
}

class ScriptSession {
  private readonly code: string;
  private readonly host: ScriptHost;
  private readonly timeoutMs: number;
  private child: ChildProcess | null = null;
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
    try {
      this.child = this.spawnChild();
    } catch (error: unknown) {
      this.finished = true;
      this.terminalText = formatFailure('failed', `脚本进程启动失败：${errorText(error)}`, '');
      return;
    }
    this.armWallTimer();
  }

  private spawnChild(): ChildProcess {
    const childPath = fileURLToPath(new URL('./script_child.ts', import.meta.url));
    const permissionFlag = process.allowedNodeEnvironmentFlags.has('--permission')
      ? '--permission'
      : '--experimental-permission';
    const child = fork(childPath, [], {
      execArgv: [permissionFlag],
      env: {},
      serialization: 'json',
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    child.on('message', (message: unknown) => this.onChildMessage(message));
    child.on('error', (error: Error) => this.finishWithFailure('failed', `脚本进程启动失败：${error.message}`));
    child.on('exit', (code, signal) => {
      if (this.finished) return;
      this.finishWithFailure(
        'failed',
        `脚本进程异常退出（${signal == null ? `退出码 ${code ?? '未知'}` : `信号 ${signal}`}）`,
      );
    });
    child.on('spawn', () => {
      this.sendToChild({ type: 'init', code: this.code, actions: [...this.host.actions] });
    });
    return child;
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
      if (!req.settled) {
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
    // 脚本被 Stop/死亡/断线/模型指定超时终止时，正在等的身体原语也必须停手。
    req?.controller?.abort();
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
    this.killChild();
  }

  private killChild(): void {
    const child = this.child;
    this.child = null;
    if (child == null) return;
    try {
      if (!child.killed) child.kill('SIGKILL');
    } catch {
      // 进程已经没了；忽略。
    }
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
    this.cleanup();
    if (info != null && !info.settled) {
      info.settled = true;
      info.resolve(text);
    }
  }

  private sendToChild(message: object): void {
    const child = this.child;
    if (child == null || !child.connected) return;
    try {
      child.send(message);
    } catch {
      // 子进程已经断开；exit 处理器会收尾。
    }
  }

  private reply(id: number, ok: boolean, value?: unknown, error?: { kind: string; message: string }): void {
    this.sendToChild({
      type: 'reply',
      id,
      ok,
      ...(value === undefined ? {} : { value }),
      ...(error == null ? {} : { error }),
    });
  }

  private onChildMessage(raw: unknown): void {
    const msg = raw as Record<string, unknown> | null;
    if (msg == null || typeof msg !== 'object') return;
    if (msg.type === 'print') {
      this.stdout += (typeof msg.text === 'string' ? msg.text : '') + '\n';
      return;
    }
    if (msg.type === 'result') {
      if (this.finished) return;
      if (msg.ok === true) {
        const returned = typeof msg.returned === 'string' ? msg.returned : null;
        this.finishWithText(formatSuccess(returned, this.stdout));
      } else {
        const err = (msg.error ?? {}) as { kind?: unknown; message?: unknown; line?: unknown; source?: unknown };
        const kind = typeof err.kind === 'string' ? err.kind : 'runtime';
        const message = typeof err.message === 'string' ? err.message : '脚本执行失败';
        const line = typeof err.line === 'number' ? err.line : undefined;
        const source = typeof err.source === 'string' ? err.source : undefined;
        this.finishWithText(formatFailure(kind, message, this.stdout, line, source));
      }
      return;
    }
    if (msg.type === 'rpc') {
      const id = Number(msg.id);
      const method = typeof msg.method === 'string' ? msg.method : '';
      const rawArgs = msg.args;
      const args =
        rawArgs != null && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
          ? (rawArgs as Record<string, unknown>)
          : {};
      if (!Number.isInteger(id) || method === '') return;
      this.handleRpc(id, method, args);
    }
  }

  private handleRpc(id: number, method: string, args: Record<string, unknown>): void {
    if (this.finished) return;
    if (method === 'setOverrides') {
      const raw = args.names;
      if (!Array.isArray(raw) || raw.some((name) => typeof name !== 'string')) {
        this.reply(id, false, undefined, { kind: 'bad_argument', message: 'reflexes.claim 需要反射名字符串' });
        return;
      }
      const names = [...new Set(raw as string[])];
      for (const name of names) {
        if (!this.host.reflexNames.includes(name)) {
          this.reply(id, false, undefined, { kind: 'bad_argument', message: `没有叫 ${name} 的反射` });
          return;
        }
        if (!this.host.overridableReflexes.includes(name)) {
          this.reply(id, false, undefined, { kind: 'bad_argument', message: `反射 ${name} 不可覆盖` });
          return;
        }
      }
      this.desiredOverrides = names;
      if (!this.suspended && this.attemptInfo != null && !this.attemptInfo.settled) {
        this.attemptInfo.context.overrides?.(names);
      }
      this.reply(id, true, null);
      return;
    }

    if (method === 'action') {
      const name = typeof args.name === 'string' ? args.name : '';
      if (!this.host.actions.includes(name)) {
        this.reply(id, false, undefined, { kind: 'bad_argument', message: `没有可用的动作：${name || '（空）'}` });
        return;
      }
      const rawActionArgs = args.args;
      if (rawActionArgs != null && (typeof rawActionArgs !== 'object' || Array.isArray(rawActionArgs))) {
        this.reply(id, false, undefined, { kind: 'bad_argument', message: '动作参数必须是对象' });
        return;
      }
      const validation = this.host.validateAction(
        name,
        rawActionArgs == null ? {} : (rawActionArgs as Record<string, unknown>),
      );
      if (!validation.ok) {
        this.reply(id, false, undefined, { kind: 'bad_argument', message: validation.message });
        return;
      }
      this.queue.push({ id, method: 'action', name, args: validation.args });
      this.pumpRpc();
      return;
    }

    if (method === 'observe') {
      this.queue.push({ id, method: 'observe', args: {} });
      this.pumpRpc();
      return;
    }

    if (method === 'locateBlock') {
      const name = typeof args.name === 'string' ? args.name : '';
      const radius = args.radius == null ? 64 : args.radius;
      if (name.trim() === '') {
        this.reply(id, false, undefined, { kind: 'bad_argument', message: 'locateBlock 需要方块 id' });
        return;
      }
      if (typeof radius !== 'number' || !Number.isInteger(radius) || radius < 8 || radius > 128) {
        this.reply(id, false, undefined, { kind: 'bad_argument', message: 'locateBlock 的 radius 要是 8–128 的整数' });
        return;
      }
      this.queue.push({ id, method: 'locateBlock', args: { name, radius } });
      this.pumpRpc();
      return;
    }

    this.reply(id, false, undefined, { kind: 'bad_argument', message: `未知脚本接口：${method}` });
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
      settled: false,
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
      this.reply(req.id, true, value);
    } catch (error: unknown) {
      this.reply(req.id, false, undefined, { kind: 'failed', message: errorText(error) });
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
    req.settled = false;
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
    const work =
      mode === 'invoke' ? this.host.invoke(name, args, context) : this.host.resume(name, args, context, checkpoint);
    work
      .then(
        (text) => {
          req.settled = true;
          req.outcome = { ok: true, value: text };
        },
        (error: unknown) => {
          req.settled = true;
          req.outcome = { ok: false, error: { kind: 'failed', message: errorText(error) } };
        },
      )
      .finally(() => {
        req.resolveDone();
        if (this.finished) return;
        if (req.interruptedBySuspend || this.suspended) return;
        const outcome = req.outcome;
        if (outcome == null) return;
        if (outcome.ok) this.reply(req.id, true, outcome.value);
        else this.reply(req.id, false, undefined, outcome.error);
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
    if (req.settled && !req.abortedBySuspend && req.outcome != null) {
      if (req.outcome.ok) this.reply(req.id, true, req.outcome.value);
      else this.reply(req.id, false, undefined, req.outcome.error);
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
    this.reply(req.id, false, undefined, {
      kind: 'interrupted',
      message: `动作 ${req.name ?? ''} 被反射打断，调用处收到 interrupted 错误`,
    });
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
    const session = new ScriptSession(String(args.code ?? ''), host, timeoutSeconds * 1000);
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
