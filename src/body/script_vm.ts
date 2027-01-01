/**
 * 进程内脚本 vm 运行时。
 *
 * 每个 createScriptVm 建立独立的 vm 上下文，向脚本暴露真实 Mineflayer `bot` 与受控
 * 便利层；宿主能力只通过引导闭包内的 bridge 传入，不挂到全局对象上。vm 不是安全
 * 沙箱：脚本与宿主共享进程与对象图，按可信代码对待。
 *
 * run(code) 把用户代码包进 async IIFE 以支持顶层 await/return；run 结束（成功、失败
 * 或语法错误）与 terminate() 都会清理会话跟踪的定时器、拒绝未决 sleep 并 abort `signal`。
 * 注入的定时器/微任务回调的同步异常被捕获后交给 onCallbackError，不向宿主抛出。
 */
import vm from 'node:vm';
import { Buffer } from 'node:buffer';
import { isBuiltin } from 'node:module';
import { URL } from 'node:url';
import { TextDecoder, TextEncoder } from 'node:util';

export interface ScriptErrorInfo {
  kind: string;
  message: string;
  line?: number;
  column?: number;
  source?: string;
}

export class ScriptApiError extends Error {
  readonly kind: string;
  constructor(kind: string, message: string) {
    super(message);
    this.name = 'ScriptApiError';
    this.kind = kind;
  }
}

export interface ScriptVmCallbacks {
  bot: unknown;
  actions: readonly string[];
  action(name: string, args: unknown): Promise<string>;
  observe(): Promise<unknown>;
  locateBlock(name: unknown, radius: unknown): Promise<unknown>;
  setOverrides(names: unknown): Promise<null>;
  print(text: string): void;
  onCallbackError(info: ScriptErrorInfo): void;
}

export type ScriptVmOutcome = { ok: true; returned: string | null } | { ok: false; error: ScriptErrorInfo };

export interface ScriptVm {
  run(code: string): Promise<ScriptVmOutcome>;
  terminate(): void;
}

type TimerKind = 'timeout' | 'interval';

interface HostBridge {
  bot: unknown;
  signal: AbortSignal;
  actions: readonly string[];
  action(name: string, args: unknown): Promise<string>;
  observe(): Promise<unknown>;
  locateBlock(name: unknown, radius: unknown): Promise<unknown>;
  setOverrides(names: unknown): Promise<null>;
  print(text: string): void;
  sleep(ms: unknown): Promise<null>;
  scheduleTimer(kind: TimerKind, callback: unknown, delay: unknown, args: unknown[]): number;
  clearTimer(id: unknown): void;
  queueMicrotask(callback: unknown): void;
  importModule(specifier: unknown): Promise<Record<string, unknown>>;
  Buffer: unknown;
  URL: unknown;
  TextEncoder: unknown;
  TextDecoder: unknown;
  AbortController: unknown;
}

interface TrackedTimer {
  handle: NodeJS.Timeout;
  interval: boolean;
}

/**
 * 在 vm 上下文里建立用户可见的全局接口。
 *
 * 上下文内只拿到这里创建的函数与来自 bridge 的值；宿主的 bridge 对象只在闭包里，
 * 不挂在全局对象上。宿主回调的拒绝和异常在这里统一转成上下文域的 Error（带 kind）。
 */
const BOOTSTRAP = `(function bootstrap(bridge) {
  function safeString(value) {
    if (typeof value === 'string') return value;
    if (value === undefined) return 'undefined';
    if (typeof value === 'function') return '[Function]';
    try {
      const json = JSON.stringify(value);
      if (json !== undefined) return json;
    } catch {}
    try { return String(value); } catch { return '[unprintable]'; }
  }
  function toContextError(error) {
    let message = '调用失败';
    let kind = 'failed';
    if (error != null) {
      try {
        const rawMessage = error.message;
        if (typeof rawMessage === 'string') {
          if (rawMessage !== '') message = rawMessage;
        } else {
          const text = String(error);
          if (text !== '') message = text;
        }
      } catch {}
      try {
        const rawKind = error.kind;
        if (typeof rawKind === 'string' && rawKind !== '') kind = rawKind;
      } catch {}
    }
    const out = new Error(message);
    out.kind = kind;
    return out;
  }
  function callHost(fn) {
    return new Promise((resolve, reject) => {
      let result;
      try {
        result = fn();
      } catch (error) {
        reject(toContextError(error));
        return;
      }
      Promise.resolve(result).then(resolve, (error) => reject(toContextError(error)));
    });
  }
  function print(...args) { bridge.print(args.map(safeString).join(' ')); }
  globalThis.print = print;
  globalThis.console = { log: print, info: print, warn: print, error: print };
  globalThis.bot = bridge.bot;
  globalThis.signal = bridge.signal;
  globalThis.Buffer = bridge.Buffer;
  globalThis.URL = bridge.URL;
  globalThis.TextEncoder = bridge.TextEncoder;
  globalThis.TextDecoder = bridge.TextDecoder;
  globalThis.AbortController = bridge.AbortController;
  globalThis.sleep = (ms) => {
    const n = Number(ms);
    if (!Number.isFinite(n) || n < 0) return Promise.reject(new TypeError('sleep 需要非负毫秒数'));
    return callHost(() => bridge.sleep(n)).then(() => undefined);
  };
  for (const name of bridge.actions) {
    globalThis[name] = (args = {}) => callHost(() => bridge.action(name, args));
  }
  globalThis.observe = () => callHost(() => bridge.observe());
  globalThis.locateBlock = (name, radius = 64) => callHost(() => bridge.locateBlock(name, radius));
  const claimed = new Set();
  let reflexQueue = Promise.resolve();
  function enqueueReflex(task) {
    const result = reflexQueue.then(task);
    reflexQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
  globalThis.reflexes = {
    claim(...names) {
      return enqueueReflex(async () => {
        const next = new Set(claimed);
        for (const name of names) next.add(String(name));
        await callHost(() => bridge.setOverrides([...next]));
        claimed.clear();
        for (const name of next) claimed.add(name);
      });
    },
    release(...names) {
      return enqueueReflex(async () => {
        const next = new Set(claimed);
        if (names.length === 0) next.clear();
        else for (const name of names) next.delete(String(name));
        await callHost(() => bridge.setOverrides([...next]));
        claimed.clear();
        for (const name of next) claimed.add(name);
      });
    },
  };
  function normalizeDelay(delay) {
    const n = Number(delay);
    return Number.isFinite(n) ? n : 0;
  }
  function assertCallback(callback, label) {
    if (typeof callback !== 'function') throw new TypeError(label + ' 需要函数回调');
  }
  globalThis.setTimeout = (callback, delay, ...args) => {
    assertCallback(callback, 'setTimeout');
    return bridge.scheduleTimer('timeout', callback, normalizeDelay(delay), args);
  };
  globalThis.setInterval = (callback, delay, ...args) => {
    assertCallback(callback, 'setInterval');
    return bridge.scheduleTimer('interval', callback, normalizeDelay(delay), args);
  };
  globalThis.clearTimeout = (id) => bridge.clearTimer(id);
  globalThis.clearInterval = (id) => bridge.clearTimer(id);
  globalThis.queueMicrotask = (callback) => {
    assertCallback(callback, 'queueMicrotask');
    bridge.queueMicrotask(callback);
  };
  globalThis.importModule = (specifier) => callHost(() => bridge.importModule(specifier));
})`;

function safeString(error: unknown): string {
  try {
    return String(error);
  } catch {
    return '[unprintable]';
  }
}

function safeStringField(error: unknown, key: 'message' | 'stack' | 'kind'): string | undefined {
  try {
    if (error == null) return undefined;
    const value = (error as Record<string, unknown>)[key];
    return typeof value === 'string' ? value : undefined;
  } catch {
    // 读取属性时 getter/Proxy 抛错 → 视作字段不可读
    return undefined;
  }
}

function errorText(error: unknown): string {
  return safeStringField(error, 'message') ?? safeString(error);
}

/**
 * 脚本错误定位到用户源码行。
 *
 * 用户代码被包在 `(async () => {\n...\n})()` 里，所以 script.js 的行号比用户源码大 1。
 */
function errorInfo(error: unknown, code: string, defaultKind = 'runtime'): ScriptErrorInfo {
  const message = safeStringField(error, 'message') ?? safeString(error);
  const kindText = safeStringField(error, 'kind');
  const kind = kindText !== undefined && kindText !== '' ? kindText : defaultKind;
  const stack = safeStringField(error, 'stack') ?? '';
  const text = [stack, message].join('\n');
  const match = /script\.js:(\d+)(?::(\d+))?/.exec(text);
  const info: ScriptErrorInfo = { kind, message };
  if (match != null) {
    const rawLine = Number(match[1]);
    const line = rawLine - 1;
    if (Number.isInteger(line) && line >= 1) {
      const lines = code.split('\n');
      const clamped = Math.min(line, lines.length);
      info.line = clamped;
      info.source = lines[clamped - 1] ?? '';
      if (match[2] != null) info.column = Number(match[2]);
    }
  }
  return info;
}

function formatReturned(value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value === 'string') return value;
  try {
    const json = JSON.stringify(value, null, 2);
    if (json !== undefined) return json;
  } catch {
    // 循环引用/不可序列化 → 退回 String
  }
  try {
    return String(value);
  } catch {
    return '[不可序列化的返回值]';
  }
}

function badSpecifier(specifier: unknown): ScriptApiError {
  return new ScriptApiError('bad_argument', `importModule 只接受已安装的裸包名：${specifier}`);
}

function hasTraversalSegment(specifier: string): boolean {
  return specifier.split(/[\\/]/).some((rawSegment) => {
    if (rawSegment === '') return true;
    let segment: string;
    try {
      segment = decodeURIComponent(rawSegment);
    } catch {
      // 非法百分号编码不可能来自合法裸包说明符
      return true;
    }
    return segment === '.' || segment === '..' || segment.includes('/') || segment.includes('\\');
  });
}

function bareSpecifier(specifier: unknown): string {
  if (typeof specifier !== 'string' || specifier === '' || specifier.trim() !== specifier) {
    throw new ScriptApiError('bad_argument', 'importModule 需要包名字符串');
  }
  if (
    specifier.startsWith('.') ||
    specifier.startsWith('/') ||
    specifier.startsWith('\\') ||
    specifier.startsWith('#') ||
    isBuiltin(specifier) ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(specifier)
  ) {
    throw badSpecifier(specifier);
  }
  if (hasTraversalSegment(specifier)) {
    throw badSpecifier(specifier);
  }
  return specifier;
}

async function importHostModule(specifier: unknown, isClosed: () => boolean): Promise<Record<string, unknown>> {
  if (isClosed()) throw new ScriptApiError('failed', '脚本会话已结束');
  const name = bareSpecifier(specifier);
  let namespace: Record<string, unknown>;
  try {
    namespace = (await import(name)) as Record<string, unknown>;
  } catch (error: unknown) {
    throw new ScriptApiError('failed', errorText(error));
  }
  if (isClosed()) throw new ScriptApiError('failed', '脚本会话已结束');
  try {
    const normalized: Record<string, unknown> = {};
    const fallback = namespace.default;
    if ((typeof fallback === 'object' && fallback !== null) || typeof fallback === 'function') {
      for (const key of Object.keys(fallback as object)) {
        normalized[key] = (fallback as Record<string, unknown>)[key];
      }
    }
    for (const key of Object.keys(namespace)) {
      normalized[key] = namespace[key];
    }
    return normalized;
  } catch (error: unknown) {
    throw new ScriptApiError('failed', errorText(error));
  }
}

export function createScriptVm(callbacks: ScriptVmCallbacks): ScriptVm {
  let closed = false;
  let currentCode = '';
  let nextTimerId = 0;
  const controller = new AbortController();
  const timers = new Map<number, TrackedTimer>();
  const sleepTimers = new Map<NodeJS.Timeout, (error: ScriptApiError) => void>();
  const context = vm.createContext(vm.constants.DONT_CONTEXTIFY);

  function clearTrackedTimer(entry: TrackedTimer): void {
    if (entry.interval) clearInterval(entry.handle);
    else clearTimeout(entry.handle);
  }

  function scheduleSleep(ms: unknown): Promise<null> {
    return new Promise<null>((resolve, reject) => {
      if (closed) {
        reject(new ScriptApiError('failed', '脚本会话已结束'));
        return;
      }
      const handle = setTimeout(() => {
        sleepTimers.delete(handle);
        resolve(null);
      }, Number(ms));
      sleepTimers.set(handle, reject);
    });
  }

  function scheduleTimer(kind: TimerKind, callback: unknown, delay: unknown, args: unknown[]): number {
    if (closed) return 0;
    const id = ++nextTimerId;
    const fn = callback as (...values: unknown[]) => unknown;
    const fire = (): void => {
      if (closed) return;
      if (kind === 'timeout') timers.delete(id);
      try {
        fn(...args);
      } catch (error: unknown) {
        callbacks.onCallbackError(errorInfo(error, currentCode));
      }
    };
    const ms = Number(delay);
    const handle = kind === 'interval' ? setInterval(fire, ms) : setTimeout(fire, ms);
    timers.set(id, { handle, interval: kind === 'interval' });
    return id;
  }

  function clearTimer(id: unknown): void {
    if (typeof id !== 'number') return;
    const entry = timers.get(id);
    if (entry == null) return;
    timers.delete(id);
    clearTrackedTimer(entry);
  }

  function enqueueMicrotask(callback: unknown): void {
    if (closed) return;
    const fn = callback as () => unknown;
    globalThis.queueMicrotask(() => {
      if (closed) return;
      try {
        fn();
      } catch (error: unknown) {
        callbacks.onCallbackError(errorInfo(error, currentCode));
      }
    });
  }

  const bridge: HostBridge = {
    bot: callbacks.bot,
    signal: controller.signal,
    actions: [...callbacks.actions],
    action: (name, args) => callbacks.action(name, args),
    observe: () => callbacks.observe(),
    locateBlock: (name, radius) => callbacks.locateBlock(name, radius),
    setOverrides: (names) => callbacks.setOverrides(names),
    print: (text) => callbacks.print(text),
    sleep: (ms) => scheduleSleep(ms),
    scheduleTimer: (kind, callback, delay, args) => scheduleTimer(kind, callback, delay, args),
    clearTimer: (id) => clearTimer(id),
    queueMicrotask: (callback) => enqueueMicrotask(callback),
    importModule: (specifier) => importHostModule(specifier, () => closed),
    Buffer,
    URL,
    TextEncoder,
    TextDecoder,
    AbortController,
  };

  const setup = new vm.Script(BOOTSTRAP, { filename: 'script-bootstrap.js' }).runInContext(context) as (
    bridge: HostBridge,
  ) => void;
  setup(bridge);

  function close(): void {
    if (closed) return;
    closed = true;
    for (const [id, entry] of timers) {
      timers.delete(id);
      clearTrackedTimer(entry);
    }
    for (const [handle, reject] of sleepTimers) {
      sleepTimers.delete(handle);
      clearTimeout(handle);
      reject(new ScriptApiError('failed', '脚本会话已结束'));
    }
    controller.abort();
  }

  async function run(code: string): Promise<ScriptVmOutcome> {
    if (closed) {
      return { ok: false, error: { kind: 'failed', message: '脚本会话已结束' } };
    }
    currentCode = code;
    try {
      let script: vm.Script;
      try {
        const wrapped = `(async () => {\n${code}\n})()`;
        script = new vm.Script(wrapped, { filename: 'script.js' });
      } catch (error: unknown) {
        const info = errorInfo(error, code);
        info.kind = 'syntax';
        return { ok: false, error: info };
      }
      try {
        // 跨 realm Promise 的 await 会多出一个微任务；直接在脚本 Promise 的结算回调里 close，
        // 保证主函数返回后立刻置 closed，后续排入的微任务不会把成功会话改写成失败。
        const scriptPromise = script.runInContext(context) as Promise<unknown>;
        return await new Promise<ScriptVmOutcome>((resolve, reject) => {
          scriptPromise.then(
            (value: unknown) => {
              try {
                const outcome: ScriptVmOutcome = { ok: true, returned: formatReturned(value) };
                close();
                resolve(outcome);
              } catch (error: unknown) {
                close();
                reject(error);
              }
            },
            (error: unknown) => {
              // 运行期抛出的 SyntaxError（例如 JSON.parse 失败）保持 runtime，不冒充编译期语法错误。
              const outcome: ScriptVmOutcome = { ok: false, error: errorInfo(error, code) };
              close();
              resolve(outcome);
            },
          );
        });
      } catch (error: unknown) {
        return { ok: false, error: errorInfo(error, code) };
      }
    } finally {
      close();
    }
  }

  function terminate(): void {
    close();
  }

  return { run, terminate };
}
