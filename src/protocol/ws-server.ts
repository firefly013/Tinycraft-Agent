/**
 * WS 服务器骨架：JSON-RPC 2.0 over WebSocket 的 Phase 0 传输边界。
 *
 * 三个职责，各一个真源：
 *   1. 鉴权发生在升级阶段：token 设置时，升级请求头 x-protocol-token 必须全等
 *      （verifyClient），不符即 401 拒绝并销毁 socket——连接回调不会触发，
 *      不存在「先连上再验」的窗口。不设 token 则不鉴权。
 *   2. 请求分发走 route 表：未路由方法 → methodNotFound；handler 失败（同步抛、
 *      异步 rejection、成功值序列化失败）一律 internalError——成功分支同样包
 *      try/catch，serialize 抛错不产生 unhandledRejection。成功值中 JSON 无法
 *      表达的 undefined/function/symbol 规范化为 null：响应必带 result 成员
 *      （缺失即客户端判形拒绝、请求永挂）。notify 的坏事件在入口探针同步抛出，
 *      早于任何 seq 推进，不产生半截广播。
 *   3. 广播 seq 是每连接独立单调计数器（从 1 起）：Map<连接, seq> 即真源，
 *      键集合就是全部已鉴权连接（connectionCount 直接读它的 size）。
 *      信封 {seq, event} 与 schemas/event.schema.json 同形——信封一致是
 *      Phase 1 事件扇出的前提。
 *
 * 坏帧不杀进程：JSON 解析失败 → parseError 回执；parseMessage 判形拒绝 →
 * invalidRequest 回执（两者 id 均为 null，无法关联请求）；WebSocket 协议层
 * 错误由连接的 error 监听器显式吞掉（ws 在 'error' 后立即发 'close'，清理
 * 在 close 回调里做）。客户端发来的通知/响应按 JSON-RPC 规范显式忽略。
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import WebSocket, { WebSocketServer } from 'ws';
import { ERROR_CODES, isRequest, parseMessage, serialize } from './jsonrpc.ts';
import type { JsonRpcMessage, JsonRpcRequest } from './jsonrpc.ts';

export interface ProtocolServerOptions {
  host?: string;
  port?: number;
  token?: string;
}

export interface ProtocolServer {
  listen(): Promise<number>;
  close(): Promise<void>;
  route(method: string, handler: (params: unknown) => unknown | Promise<unknown>): void;
  notify(event: unknown): void;
  connectionCount(): number;
}

export function createProtocolServer(options?: ProtocolServerOptions): ProtocolServer {
  const host = options?.host ?? '127.0.0.1';
  const port = options?.port ?? 0;
  const token = options?.token;

  const routes = new Map<string, (params: unknown) => unknown | Promise<unknown>>();
  // 每连接 seq 计数器；键集合即全部已鉴权连接，close 时删除。
  const seqByConnection = new Map<WebSocket, number>();

  const httpServer = createServer();
  const wss = new WebSocketServer({
    noServer: true,
    // done(false) 时 handleUpgrade 内部以 401 拒绝并销毁 socket，连接回调不触发。
    // header 重复出现时值为数组，全等比较自然为 false → 拒绝。
    // （双参形态：单参箭头在此联合类型上拿不到上下文类型，tsc 报隐式 any。）
    verifyClient: (info, done) => {
      done(token === undefined || info.req.headers['x-protocol-token'] === token);
    },
  });

  httpServer.on('upgrade', (req, socket, head) => {
    wss.handleUpgrade(req, socket, head, onConnection);
  });

  function onConnection(ws: WebSocket): void {
    seqByConnection.set(ws, 0); // 首广播 ++ 到 1：seq 从 1 起
    ws.on('message', (data) => onMessage(ws, data));
    // 显式吞掉（唯一允许的静默路径）：ws 在 'error' 后立即发 'close'
    // （emitErrorAndClose），连接清理在 close 回调里做；不挂此监听器，
    // EventEmitter 会把 error 抛出并崩掉整个进程。
    ws.on('error', () => {});
    ws.on('close', () => seqByConnection.delete(ws));
  }

  function onMessage(ws: WebSocket, data: WebSocket.RawData): void {
    let raw: unknown;
    try {
      raw = JSON.parse(data.toString());
    } catch {
      // JSON 无法解析：无从关联 id，回 parseError（id null）；连接保留，
      // 后续帧照常处理——一个坏帧不杀死连接。
      send(ws, { jsonrpc: '2.0', id: null, error: { code: ERROR_CODES.parseError, message: 'JSON 解析失败' } });
      return;
    }
    const message = parseMessage(raw);
    if (message === null) {
      // 合法 JSON 但非 JSON-RPC 2.0 形状：invalidRequest，同样 id null。
      send(ws, {
        jsonrpc: '2.0',
        id: null,
        error: { code: ERROR_CODES.invalidRequest, message: '不是有效的 JSON-RPC 2.0 消息' },
      });
      return;
    }
    if (!isRequest(message)) {
      // 客户端发来的通知/响应：按 JSON-RPC 规范通知永不获回应，服务器侧也
      // 没有未决请求可供响应关联——骨架阶段显式忽略（Phase 1 接 route 时再定）。
      return;
    }
    dispatch(ws, message);
  }

  function dispatch(ws: WebSocket, request: JsonRpcRequest): void {
    const handler = routes.get(request.method);
    if (handler === undefined) {
      sendError(ws, request.id, ERROR_CODES.methodNotFound, `方法不存在: ${request.method}`);
      return;
    }
    try {
      // Promise.resolve 同时包裹同步返回值；.then 双参接住异步 rejection——
      // 任何 handler 失败都变成显式回执，绝不产生 unhandledRejection。
      // 成功分支同样包 try/catch：serialize 可能对 JSON 无法表达的值（BigInt、
      // 循环引用）抛错——若让它逃出 .then，就成了没人接的 rejection，违反
      // 「handler 失败一律 internalError」的契约。
      Promise.resolve(handler(request.params)).then(
        (result) => {
          try {
            // JSON.stringify 丢弃值为 undefined/function/symbol 的成员：成功值
            // 若是其中之一，响应会缺少必需的 result → 客户端判形拒绝 → 请求永挂。
            // 统一规范化为 null（JSON 里「无值」的唯一表达），result 成员恒在场。
            const value =
              result === undefined || typeof result === 'function' || typeof result === 'symbol' ? null : result;
            send(ws, { jsonrpc: '2.0', id: request.id, result: value });
          } catch (err) {
            sendError(ws, request.id, ERROR_CODES.internalError, errorMessage(err));
          }
        },
        (err: unknown) => sendError(ws, request.id, ERROR_CODES.internalError, errorMessage(err)),
      );
    } catch (err) {
      // 同步抛：与异步 rejection 同一回执。
      sendError(ws, request.id, ERROR_CODES.internalError, errorMessage(err));
    }
  }

  function sendError(ws: WebSocket, id: string | number, code: number, message: string): void {
    send(ws, { jsonrpc: '2.0', id, error: { code, message } });
  }

  function send(ws: WebSocket, message: JsonRpcMessage): void {
    // 向已关闭连接发送是安全的：ws.send 无回调时非 OPEN 态静默丢弃
    // （websocket.js sendAfterClose）——异步 handler 的响应赶上客户端断开
    // 是传输层固有竞态，无需在此设防。
    ws.send(serialize(message));
  }

  function errorMessage(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
  }

  return {
    listen(): Promise<number> {
      return new Promise((resolve, reject) => {
        const onError = (err: Error): void => reject(err);
        httpServer.once('error', onError);
        httpServer.listen(port, host, () => {
          // 监听成功即移除 error 监听器：不留残余（监听器挂到进程结束是无意义的常驻）。
          httpServer.off('error', onError);
          // TCP 监听成功必有 AddressInfo（null/string 只属于 pipe/匿名场景）。
          resolve((httpServer.address() as AddressInfo).port);
        });
      });
    },
    close(): Promise<void> {
      return new Promise((resolve, reject) => {
        // 骨架语义：close 即终止全部连接（Phase 0 无优雅排空要求），
        // close() 不会挂在活连接上；未 listen 时 httpServer.close 回调
        // 携错误而来，经 reject 显式抛出。
        for (const ws of seqByConnection.keys()) ws.terminate();
        httpServer.close((err) => (err ? reject(err) : resolve()));
      });
    },
    route(method: string, handler: (params: unknown) => unknown | Promise<unknown>): void {
      routes.set(method, handler);
    },
    notify(event: unknown): void {
      // 入口探针：先对事件做一次完整序列化，坏事件（BigInt、循环引用等 JSON
      // 无法表达的值）在这里同步抛给调用方——发生在任何 seq 推进与帧发出之前。
      // 没有它，坏事件会在广播循环中途炸掉，留下「部分连接已消耗 seq 却没收到
      // 事件」的半截广播，破坏每连接 seq 单调契约。
      serialize({ jsonrpc: '2.0', method: 'event', params: { seq: 0, event } });
      for (const ws of seqByConnection.keys()) {
        const seq = (seqByConnection.get(ws) ?? 0) + 1;
        seqByConnection.set(ws, seq);
        // 通知族 method=event（规格 §5「通知：event（带序号）」）；
        // params 即 {seq, event} 信封（event.schema.json）。
        send(ws, { jsonrpc: '2.0', method: 'event', params: { seq, event } });
      }
    },
    connectionCount(): number {
      return seqByConnection.size;
    },
  };
}
