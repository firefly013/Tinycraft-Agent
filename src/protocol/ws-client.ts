/**
 * WS 客户端骨架：JSON-RPC 2.0 over WebSocket——连接、请求关联、通知分派、退避重连。
 *
 * 生命周期是状态机（内部字段 phase，公共面是 state getter）：
 *   idle --start()--> open；意外断连 --> reconnecting（指数退避重试）；
 *   重试预算耗尽 --> exhausted（终态，此后 request 一律 reject
 *   ProtocolError(-32603, 'reconnect exhausted')）；stop() --> closed（终态，不再重连）。
 *   每条路径都经由终态或 reconnecting 离开，没有卡死态。
 *
 * 请求关联：Map<id, {resolve,reject}>——request() 先序列化、再登记、后发送，
 * 响应按 id 结清；request() 永不抛同步异常（签名是 Promise<unknown>）：不可
 * 序列化的 params 在登记前就被拒成 rejected Promise，不留孤儿关联条目。
 * 断连/stop 时 failPending 一次性结清全部未决请求（它们永不会获响应：显式拒绝，
 * 不留悬挂 Promise，也不留泄漏的关联条目）。
 *
 * 收帧必须用常驻 'message' 监听器：多帧可能挤在同一轮 I/O 里到达，ws 会同步
 * 连发 'message'；若按条注册 once('message')，第 2 帧到达时监听器还没注册，
 * 消息即被静默丢弃——Task 7 测试实测踩过的坑（见 tests/ws-server.test.ts
 * trackMessages 头注释）。
 *
 * 通知分派：服务器广播是 method='event'、params 即 {seq, event} 信封（唯一定义
 * 点：ws-server.ts notify）；客户端透传给 onNotification，不再校验形状（信封形状
 * 由 event.schema.json 与服务器端保证）。畸形帧/无主响应/服务器发起的请求：骨架
 * 阶段接口只钉了 onNotification，没有上报通道——显式忽略，不因对端坏帧崩进程。
 *
 * 重连：意外断连 → baseDelayMs×2^n，至多 maxRetries 次（默认 3 次/1000ms）；
 * 延迟序列可注入，测试用 10ms 级。重连成功后计数归零——下一次意外断连拥有全新
 * 重试预算（退避属于每次断连）。握手期监听器（dial）一次结清即移除其余；连接
 * 成功后挂常驻监听器（bind）。
 */
import WebSocket from 'ws';
import { ERROR_CODES, isNotification, isResponse, parseMessage, serialize } from './jsonrpc.ts';

export type ProtocolClientState = 'idle' | 'open' | 'reconnecting' | 'closed' | 'exhausted';

export interface ProtocolClientOptions {
  url: string; // ws://127.0.0.1:<port>
  token?: string; // 以 x-protocol-token 头发送
  reconnect?: { maxRetries?: number; baseDelayMs?: number }; // 默认 {maxRetries:3, baseDelayMs:1000}；指数退避；delay 可注入供测试
  onNotification?: (params: { seq: number; event: unknown }) => void;
}

export class ProtocolError extends Error {
  code: number;
  data?: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = 'ProtocolError';
    this.code = code;
    this.data = data;
  }
}

/** 等待响应的请求：响应按 id 结清；断连/stop 时由 failPending 一次性结清。 */
interface PendingRequest {
  resolve: (result: unknown) => void;
  reject: (err: Error) => void;
}

export class ProtocolClient {
  private readonly options: ProtocolClientOptions;
  private readonly maxRetries: number;
  private readonly baseDelayMs: number;
  private phase: ProtocolClientState = 'idle';
  private ws: WebSocket | null = null;
  private nextId = 0;
  private reconnectAttempts = 0;
  private reconnectTimer: NodeJS.Timeout | undefined;
  private readonly pending = new Map<string | number, PendingRequest>();

  constructor(options: ProtocolClientOptions) {
    this.options = options;
    this.maxRetries = options.reconnect?.maxRetries ?? 3;
    this.baseDelayMs = options.reconnect?.baseDelayMs ?? 1000;
  }

  get state(): ProtocolClientState {
    return this.phase;
  }

  /** 建连：token 不符（升级 401）或不可达 → reject；成功则 state='open'。 */
  async start(): Promise<void> {
    if (this.phase !== 'idle') {
      throw new Error(`start() 只能在初始状态调用（当前：${this.phase}）`);
    }
    const ws = await this.dial();
    if (this.phase !== 'idle') {
      // 握手期间 stop()：放弃刚建立的连接，不进入 open。
      ws.terminate();
      return;
    }
    this.ws = ws;
    this.bind(ws);
    this.phase = 'open';
  }

  /** 发送请求：result 原样 resolve；error 响应 reject ProtocolError(code, message, data)；params 不可序列化 → reject（绝不抛同步异常）。 */
  request(method: string, params?: unknown): Promise<unknown> {
    if (this.phase === 'exhausted') {
      return Promise.reject(new ProtocolError(ERROR_CODES.internalError, 'reconnect exhausted'));
    }
    if (this.phase !== 'open' || this.ws === null) {
      return Promise.reject(new ProtocolError(ERROR_CODES.internalError, `连接不可用（state=${this.phase}）`));
    }
    const id = (this.nextId += 1);
    // 先序列化再登记：serialize 可能对 params 抛错（BigInt、循环引用等 JSON 无法
    // 表达的值）。request() 的签名是 Promise<unknown>——绝不允许同步抛出；坏参数
    // → 拒绝的 Promise。若在登记之后才抛，还会留下孤儿关联条目，断连时被
    // failPending 拒绝而无人接住 → unhandledRejection。
    let frame: string;
    try {
      frame = serialize({ jsonrpc: '2.0', id, method, params });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return Promise.reject(new ProtocolError(ERROR_CODES.internalError, `请求参数不可序列化：${message}`));
    }
    // 先登记后发送：响应可能在 send 之后立刻到达，关联条目必须先于发送存在。
    const result = new Promise<unknown>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
    });
    this.ws.send(frame);
    return result;
  }

  /** 主动关闭：state='closed'，取消待执行的重连，不再重连。 */
  async stop(): Promise<void> {
    this.phase = 'closed';
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    this.failPending(new ProtocolError(ERROR_CODES.internalError, '客户端已停止'));
    const ws = this.ws;
    this.ws = null; // 先置空再关：常驻 close 监听器的身份守卫使这次关闭不触发重连
    if (ws !== null && ws.readyState !== WebSocket.CLOSED) {
      await new Promise<void>((resolve) => {
        ws.once('close', () => resolve());
        ws.close();
      });
    }
  }

  /** 握手：'open' 即 resolve；'error' 或提前 'close' 即 reject。一次结清即移除其余监听器。 */
  private dial(): Promise<WebSocket> {
    const { url, token } = this.options;
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, token === undefined ? {} : { headers: { 'x-protocol-token': token } });
      const onOpen = (): void => {
        ws.off('error', onHandshakeError);
        ws.off('close', onHandshakeClose);
        resolve(ws);
      };
      const onHandshakeError = (err: Error): void => {
        ws.off('open', onOpen);
        ws.off('close', onHandshakeClose);
        reject(err);
      };
      const onHandshakeClose = (): void => {
        ws.off('open', onOpen);
        ws.off('error', onHandshakeError);
        reject(new Error('连接在握手完成前关闭'));
      };
      ws.once('open', onOpen);
      ws.once('error', onHandshakeError);
      ws.once('close', onHandshakeClose);
    });
  }

  /** 连接成功后挂常驻监听器。 */
  private bind(ws: WebSocket): void {
    // 常驻 'message' 监听器的理由：多帧可能挤在同一轮 I/O 里到达，ws 同步连发
    // 'message'；按条注册 once('message') 会在第 2 帧到达时尚未注册监听器，消息
    // 被静默丢弃——Task 7 测试实测踩过的坑（tests/ws-server.test.ts trackMessages）。
    ws.on('message', (data: WebSocket.RawData) => this.onFrame(data));
    // 显式吞掉（唯一允许的静默路径）：ws 在 'error' 后立即发 'close'
    // （emitErrorAndClose），清理在 close 回调里做；不挂此监听器，EventEmitter
    // 会把 error 抛出并崩掉进程（与服务器端同一理由）。
    ws.on('error', () => {});
    ws.on('close', () => this.onSocketClose(ws));
  }

  /** 收帧分派：JSON.parse → parseMessage → 守卫分派。 */
  private onFrame(data: WebSocket.RawData): void {
    let raw: unknown;
    try {
      raw = JSON.parse(data.toString());
    } catch {
      // 服务器只会发送 serialize 产物与 id=null 回执，都是合法 JSON；收到无法解析
      // 的帧属协议违规。骨架阶段没有上报通道（接口只钉了 onNotification）——显式忽略。
      return;
    }
    const message = parseMessage(raw);
    if (message === null) return; // 合法 JSON 但非 JSON-RPC 2.0 形状：同上，显式忽略
    if (isResponse(message)) {
      // id=null 回执（服务器 parseError/invalidRequest，无法关联任何请求）：无关联对象。
      if (message.id === null) return;
      const entry = this.pending.get(message.id);
      if (entry === undefined) return; // 无主响应（意外 id）：无关联对象
      this.pending.delete(message.id);
      if (message.error !== undefined) {
        entry.reject(new ProtocolError(message.error.code, message.error.message, message.error.data));
      } else {
        entry.resolve(message.result);
      }
    } else if (isNotification(message)) {
      // 服务器广播只有 method='event'（唯一定义点：ws-server.ts notify）；params 即
      // {seq, event} 信封，形状由 event.schema.json 与服务器端保证，客户端透传不校验。
      if (message.method !== 'event') return;
      this.options.onNotification?.(message.params as { seq: number; event: unknown });
    }
    // isRequest（服务器发起请求）：Phase 0 服务器不会发起请求，出现即协议违规，同上显式忽略。
  }

  /** 当前连接关闭：身份守卫滤掉旧连接与 stop() 已接管的关闭；意外断连进入退避重连。 */
  private onSocketClose(ws: WebSocket): void {
    // 身份守卫：这次 close 要么属于旧连接（已处理过），要么 stop() 已接管
    // （this.ws 已置空、phase='closed'）——都不触发重连。
    if (ws !== this.ws) return;
    this.ws = null;
    this.phase = 'reconnecting';
    // 未决请求永不会获响应（服务器状态已丢）：显式结清，不留悬挂 Promise。
    this.failPending(new ProtocolError(ERROR_CODES.internalError, '连接已断开'));
    this.scheduleReconnect();
  }

  /** 退避调度：baseDelayMs×2^n，至多 maxRetries 次；预算耗尽 → exhausted（终态）。 */
  private scheduleReconnect(): void {
    // 等待期间 stop() 已把 phase 置为 'closed'：不再调度。
    if (this.phase !== 'reconnecting') return;
    if (this.reconnectAttempts >= this.maxRetries) {
      this.phase = 'exhausted';
      return;
    }
    const delay = this.baseDelayMs * 2 ** this.reconnectAttempts;
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      void this.reconnectOnce();
    }, delay);
  }

  /** 单次重连尝试：成功 → open（预算归零）；失败 → 继续调度。 */
  private async reconnectOnce(): Promise<void> {
    try {
      const ws = await this.dial();
      if (this.phase !== 'reconnecting') {
        // 握手期间 stop()：放弃刚建立的连接（dial 只在 'open' 后 resolve，
        // 对 OPEN 连接 terminate 只发 'close' 不发 'error'，无常驻监听器也安全）。
        ws.terminate();
        return;
      }
      this.ws = ws;
      this.bind(ws);
      this.phase = 'open';
      // 重连成功即归零预算：下一次意外断连拥有全新重试额度（退避属于每次断连）。
      this.reconnectAttempts = 0;
    } catch {
      // dial 失败 = 服务器还没回来：这是退避机制的常规路径而非要上报的错误；
      // scheduleReconnect 内部有 phase 门（握手期间 stop() → phase='closed' → 不再调度）。
      this.scheduleReconnect();
    }
  }

  /** 一次性结清：拒绝全部未决请求并清空关联条目（不留泄漏条目）。 */
  private failPending(err: Error): void {
    for (const entry of this.pending.values()) entry.reject(err);
    this.pending.clear();
  }
}
