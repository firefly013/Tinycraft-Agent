/**
 * 脚本子进程入口。
 *
 * 由 script.ts 用 `fork(..., { execArgv: [权限开关], env: {} })` 启动：
 * 没有文件/网络/子进程权限，也没有父进程环境变量。用户代码在 vm 上下文里跑，
 * 只注入受控 API 函数；宿主 bridge 对象藏在引导闭包里，不挂在全局对象上。
 */
import vm from 'node:vm';

type ParentMessage =
  | { type: 'init'; code: string; actions: string[] }
  | {
      type: 'reply';
      id: number;
      ok: boolean;
      value?: unknown;
      error?: { kind?: string; message?: string };
    };

interface ChildBridge {
  send(message: unknown): void;
  print(text: string): void;
  sleep(ms: number, done: () => void): void;
  actions: readonly string[];
}

interface DispatchMessage {
  id: number;
  ok: boolean;
  value?: unknown;
  error?: unknown;
}

interface ErrorInfo {
  kind: string;
  message: string;
  line?: number;
  column?: number;
  source?: string;
}

let dispatch: ((msg: DispatchMessage) => void) | null = null;
let initialized = false;

function send(message: unknown, done?: () => void): void {
  if (process.send == null) {
    done?.();
    return;
  }
  try {
    process.send(message, undefined, undefined, () => done?.());
  } catch {
    done?.();
  }
}

function finish(message: unknown): void {
  send(message, () => process.exit(0));
}

/**
 * 运行时错误定位到用户源码行。
 *
 * 用户代码被包在 `(async () => {\n...\n})()` 里，所以 script.js 的行号比用户源码大 1。
 */
function errorInfo(error: unknown, code: string): ErrorInfo {
  const err = error as { name?: unknown; message?: unknown; stack?: unknown; kind?: unknown } | null;
  const message = typeof err?.message === 'string' ? err.message : String(error);
  const kind = typeof err?.kind === 'string' && err.kind !== '' ? err.kind : 'runtime';
  const text = [typeof err?.stack === 'string' ? err.stack : '', message].join('\n');
  const match = /script\.js:(\d+)(?::(\d+))?/.exec(text);
  const info: ErrorInfo = { kind, message };
  if (match != null) {
    const rawLine = Number(match[1]);
    const line = rawLine - 1;
    if (Number.isInteger(line) && line >= 1) {
      info.line = line;
      const lines = code.split('\n');
      if (line <= lines.length) info.source = lines[line - 1] ?? '';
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

/**
 * 在沙箱上下文里建立用户可见的全局函数。
 *
 * 上下文内只拿到这里创建的函数；宿主的 bridge 对象只在闭包里，不暴露属性。
 * rpc 返回上下文自身的 Promise，宿主错误在 dispatch 里被转成上下文 Error（带 kind）。
 */
const BOOTSTRAP = `(function bootstrap(bridge) {
  const pending = new Map();
  let seq = 0;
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
  function rpc(method, args) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      bridge.send({ type: 'rpc', id, method, args });
    });
  }
  function print(...args) { bridge.print(args.map(safeString).join(' ')); }
  globalThis.print = print;
  globalThis.console = { log: print, info: print, warn: print, error: print };
  globalThis.sleep = (ms) => {
    const n = Number(ms);
    if (!Number.isFinite(n) || n < 0) return Promise.reject(new TypeError('sleep 需要非负毫秒数'));
    return new Promise((resolve) => bridge.sleep(n, resolve));
  };
  for (const name of bridge.actions) {
    globalThis[name] = (args = {}) => rpc('action', { name, args });
  }
  globalThis.observe = () => rpc('observe', {});
  globalThis.locateBlock = (name, radius = 64) => rpc('locateBlock', { name, radius });
  const claimed = new Set();
  globalThis.reflexes = {
    async claim(...names) {
      const next = new Set(claimed);
      for (const name of names) next.add(String(name));
      await rpc('setOverrides', { names: [...next] });
      for (const name of names) claimed.add(String(name));
    },
    async release(...names) {
      const next = new Set(claimed);
      if (names.length === 0) next.clear();
      else for (const name of names) next.delete(String(name));
      await rpc('setOverrides', { names: [...next] });
      claimed.clear();
      for (const name of next) claimed.add(name);
    },
  };
  return {
    dispatch(msg) {
      const entry = pending.get(msg.id);
      if (entry === undefined) return;
      pending.delete(msg.id);
      if (msg.ok) {
        entry.resolve(msg.value);
      } else {
        const error = new Error(msg.error && msg.error.message ? msg.error.message : '调用失败');
        error.kind = msg.error && msg.error.kind ? msg.error.kind : 'failed';
        entry.reject(error);
      }
    },
  };
})`;

async function run(code: string, actions: string[]): Promise<void> {
  let context: vm.Context;
  let hooks: { dispatch: (msg: DispatchMessage) => void };
  try {
    context = vm.createContext(vm.constants.DONT_CONTEXTIFY, {
      codeGeneration: { strings: false, wasm: false },
    });
    const bridge: ChildBridge = {
      actions,
      send: (message) => send(message),
      print: (text) => send({ type: 'print', text }),
      sleep: (ms, done) => {
        const timer = setTimeout(done, ms);
        (timer as { unref?: () => void }).unref?.();
      },
    };
    const setup = new vm.Script(BOOTSTRAP, { filename: 'script-bootstrap.js' });
    hooks = setup.runInContext(context)(bridge) as { dispatch: (msg: DispatchMessage) => void };
  } catch (error: unknown) {
    finish({ type: 'result', ok: false, error: errorInfo(error, code) });
    return;
  }
  dispatch = hooks.dispatch;
  let script: vm.Script;
  try {
    const wrapped = `(async () => {\n${code}\n})()`;
    script = new vm.Script(wrapped, { filename: 'script.js' });
  } catch (error: unknown) {
    const info = errorInfo(error, code);
    info.kind = 'syntax';
    finish({ type: 'result', ok: false, error: info });
    return;
  }
  try {
    const value: unknown = await script.runInContext(context);
    finish({ type: 'result', ok: true, returned: formatReturned(value) });
  } catch (error: unknown) {
    // 运行期抛出的 SyntaxError（例如 JSON.parse 失败）保持 runtime，不冒充编译期语法错误。
    finish({ type: 'result', ok: false, error: errorInfo(error, code) });
  }
}

process.on('message', (raw: unknown) => {
  const msg = raw as ParentMessage | null;
  if (msg == null || typeof msg !== 'object') return;
  if (msg.type === 'init') {
    if (initialized) return;
    initialized = true;
    void run(msg.code, msg.actions);
    return;
  }
  if (msg.type === 'reply') {
    dispatch?.({
      id: msg.id,
      ok: msg.ok,
      ...(msg.value === undefined ? {} : { value: msg.value }),
      ...(msg.error == null ? {} : { error: msg.error }),
    });
  }
});
