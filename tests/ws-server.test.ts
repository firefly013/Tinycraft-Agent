/**
 * WS 服务器骨架门禁：token 鉴权 / 请求路由 / 每连接 seq 广播 / 错误回执。
 *
 * 测试内用裸 ws 客户端（不依赖 Task 8 封装）——本文件验的是服务器侧契约，
 * 客户端只是制造负载的手段。每例自起自停服务器（port 0 随机分配），互不干扰；
 * 清理钩子在任何可能失败的步骤之前注册，失败也不留悬挂句柄。
 *
 * 收帧必须缓冲（trackMessages）：多帧可能挤在同一轮 I/O 里到达（如广播连发
 * 三帧），服务器会在一个事件循环 turn 内同步 emit 多条 'message'——若按条
 * 注册 once 监听器，第 2 帧到达时监听器还没注册，消息即丢失、测试永挂。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { createProtocolServer } from '../src/protocol/ws-server.ts';
import { ERROR_CODES } from '../src/protocol/jsonrpc.ts';

/** 连接并等待握手结果：成功返回连接对象；被拒返回 Error（升级拒绝在客户端侧表现为 error 事件，HTTP 401）。 */
function tryConnect(port: number, token?: string): Promise<WebSocket | Error> {
  return new Promise((resolve) => {
    const ws = new WebSocket(
      `ws://127.0.0.1:${port}`,
      token === undefined ? {} : { headers: { 'x-protocol-token': token } },
    );
    ws.once('open', () => resolve(ws));
    ws.once('error', (err: Error) => resolve(err));
  });
}

/** 连接并要求成功：被拒则抛错让用例失败（意外连上的 socket 立即终止，不留悬挂句柄）。 */
async function mustConnect(port: number, token?: string): Promise<WebSocket> {
  const result = await tryConnect(port, token);
  if (result instanceof Error) throw result;
  return result;
}

/** 连接并要求被拒：连上了反而是失败（抛错并终止该 socket）。 */
async function mustRefuse(port: number, token?: string): Promise<Error> {
  const result = await tryConnect(port, token);
  if (!(result instanceof Error)) {
    result.terminate();
    throw new Error('期望连接被拒绝，实际却连上了');
  }
  return result;
}

/**
 * 消息追踪器：连接建立即挂常驻监听器，帧按到达顺序入队，next() 逐条取。
 * 非 JSON 帧、连接错误、队列空且连接已断都按失败处理（reject），绝不静默永等。
 */
function trackMessages(ws: WebSocket): { next(): Promise<Record<string, unknown>> } {
  const queue: Record<string, unknown>[] = [];
  const pending: { resolve: (msg: Record<string, unknown>) => void; reject: (err: Error) => void }[] = [];
  let dead: Error | null = null;

  const deliver = (msg: Record<string, unknown>): void => {
    const waiter = pending.shift();
    if (waiter === undefined) queue.push(msg);
    else waiter.resolve(msg);
  };
  const fail = (err: Error): void => {
    if (dead === null) dead = err;
    for (const waiter of pending.splice(0)) waiter.reject(dead);
  };

  ws.on('message', (data: WebSocket.RawData) => {
    try {
      deliver(JSON.parse(data.toString()) as Record<string, unknown>);
    } catch (err) {
      fail(err as Error);
    }
  });
  ws.on('error', (err: Error) => fail(err));
  ws.on('close', (code: number) => fail(new Error(`连接已关闭（code ${code}）`)));

  return {
    next(): Promise<Record<string, unknown>> {
      // 先取已缓冲的帧，再判死亡：断线前到达的消息仍是数据，断线只终结新的等待。
      const queued = queue.shift();
      if (queued !== undefined) return Promise.resolve(queued);
      if (dead !== null) return Promise.reject(dead);
      return new Promise((resolve, reject) => pending.push({ resolve, reject }));
    },
  };
}

test('token 不符被拒：错误/缺失 header 的客户端连不上', async (t) => {
  const server = createProtocolServer({ token: 'secret' });
  const port = await server.listen();
  const clients: WebSocket[] = [];
  t.after(async () => {
    for (const ws of clients) ws.terminate();
    await server.close();
  });

  await mustRefuse(port, 'wrong-token');
  await mustRefuse(port); // 缺失 header
  assert.equal(server.connectionCount(), 0, '被拒连接不得计入连接数');

  // 阳性对照：正确 token 能连上——证明鉴权不是「一律拒绝」。
  const good = await mustConnect(port, 'secret');
  clients.push(good);
  assert.equal(server.connectionCount(), 1);
});

test('请求 round-trip：route("echo") 回同 id 的 result 响应', async (t) => {
  const server = createProtocolServer();
  server.route('echo', (params) => params);
  server.route('later', async (params) => params);
  const port = await server.listen();
  const clients: WebSocket[] = [];
  t.after(async () => {
    for (const ws of clients) ws.terminate();
    await server.close();
  });

  const ws = await mustConnect(port);
  clients.push(ws);
  const inbox = trackMessages(ws);

  ws.send(JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'echo', params: { hello: 'world' } }));
  assert.deepEqual(await inbox.next(), { jsonrpc: '2.0', id: 7, result: { hello: 'world' } });

  // 返回 Promise 的 handler + 字符串 id：响应同样带同 id 的 result。
  ws.send(JSON.stringify({ jsonrpc: '2.0', id: 'req-42', method: 'later', params: [1, 2] }));
  assert.deepEqual(await inbox.next(), { jsonrpc: '2.0', id: 'req-42', result: [1, 2] });
});

test('广播 seq 每连接单调：两客户端各收 1,2,3', async (t) => {
  const server = createProtocolServer();
  const port = await server.listen();
  const clients: WebSocket[] = [];
  t.after(async () => {
    for (const ws of clients) ws.terminate();
    await server.close();
  });

  // 追踪器必须在 notify 之前挂好：三帧广播会挤在同一轮 I/O 里到达。
  const a = await mustConnect(port);
  const b = await mustConnect(port);
  clients.push(a, b);
  const inboxA = trackMessages(a);
  const inboxB = trackMessages(b);

  const events = [{ note: 'first' }, { note: 'second' }, { note: 'third' }];
  for (const event of events) server.notify(event);

  // 每连接独立计数（全局计数器会让 b 收到 4,5,6——本断言钉住独立性）；
  // 通知 method=event（规格 §5「通知：event（带序号）」），params 即 {seq, event} 信封。
  for (const inbox of [inboxA, inboxB]) {
    for (const [i, event] of events.entries()) {
      assert.deepEqual(await inbox.next(), {
        jsonrpc: '2.0',
        method: 'event',
        params: { seq: i + 1, event },
      });
    }
  }
});

test('未路由方法回 methodNotFound 错误对象', async (t) => {
  const server = createProtocolServer();
  const port = await server.listen();
  const clients: WebSocket[] = [];
  t.after(async () => {
    for (const ws of clients) ws.terminate();
    await server.close();
  });

  const ws = await mustConnect(port);
  clients.push(ws);
  const inbox = trackMessages(ws);

  ws.send(JSON.stringify({ jsonrpc: '2.0', id: 42, method: 'no_such_method' }));
  const response = await inbox.next();
  assert.equal(response.jsonrpc, '2.0');
  assert.equal(response.id, 42);
  const error = response.error as { code: number; message: string };
  assert.equal(error.code, ERROR_CODES.methodNotFound);
  assert.equal(error.code, -32601, '注册表值必须与规格钉死的字面量一致');
  assert.ok(error.message.length > 0, '错误回执必须带可读 message');
});

test('handler 抛错（同步/异步）回 internalError，连接仍可用', async (t) => {
  const server = createProtocolServer();
  server.route('boom', () => {
    throw new Error('sync kaboom');
  });
  server.route('async-boom', () => Promise.reject(new Error('async kaboom')));
  server.route('ok', () => 'fine');
  const port = await server.listen();
  const clients: WebSocket[] = [];
  t.after(async () => {
    for (const ws of clients) ws.terminate();
    await server.close();
  });

  const ws = await mustConnect(port);
  clients.push(ws);
  const inbox = trackMessages(ws);

  ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'boom' }));
  const syncErr = await inbox.next();
  assert.equal(syncErr.id, 1);
  assert.equal((syncErr.error as { code: number }).code, ERROR_CODES.internalError);

  // 异步 rejection：同样回 internalError（且被 .then 双参接住，不产生 unhandledRejection）。
  ws.send(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'async-boom' }));
  const asyncErr = await inbox.next();
  assert.equal(asyncErr.id, 2);
  assert.equal((asyncErr.error as { code: number }).code, ERROR_CODES.internalError);

  // 连接不被坏 handler 杀死：后续正常请求仍有回执。
  ws.send(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'ok' }));
  assert.deepEqual(await inbox.next(), { jsonrpc: '2.0', id: 3, result: 'fine' });
});

test('void handler（同步/异步）：响应必带 result 成员，值为 null', async (t) => {
  // JSON.stringify 丢弃值为 undefined 的成员：success 分支若原样携带 undefined，
  // 序列化后的响应缺少必需的 result → 客户端 parseMessage 判形拒绝 → 请求永挂。
  // 服务器契约：JSON 无法表达的成功值（undefined/function/symbol）规范化为 null，
  // result 成员恒在场。
  const server = createProtocolServer();
  server.route('void-sync', () => {});
  server.route('void-async', async () => {});
  const port = await server.listen();
  const clients: WebSocket[] = [];
  t.after(async () => {
    for (const ws of clients) ws.terminate();
    await server.close();
  });

  const ws = await mustConnect(port);
  clients.push(ws);
  const inbox = trackMessages(ws);

  ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'void-sync' }));
  assert.deepEqual(await inbox.next(), { jsonrpc: '2.0', id: 1, result: null });

  ws.send(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'void-async' }));
  assert.deepEqual(await inbox.next(), { jsonrpc: '2.0', id: 2, result: null });
});

test('handler 返回不可序列化值（BigInt）：internalError 回执，进程不因 unhandledRejection 崩溃', async (t) => {
  // serialize 在 .then fulfillment 里抛错若逃出，就是没人接的 rejection——违反
  // 文件头「handler 失败一律 internalError、不产生 unhandledRejection」的契约。
  // BigInt 是 JSON 无法表达值的典型：修复前进程在此直接崩（unhandledRejection）。
  const server = createProtocolServer();
  server.route('big', () => 1n);
  server.route('async-big', async () => 2n);
  server.route('ok', () => 'fine');
  const port = await server.listen();
  const clients: WebSocket[] = [];
  t.after(async () => {
    for (const ws of clients) ws.terminate();
    await server.close();
  });

  const ws = await mustConnect(port);
  clients.push(ws);
  const inbox = trackMessages(ws);

  ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'big' }));
  const syncBig = await inbox.next();
  assert.equal(syncBig.id, 1);
  assert.equal((syncBig.error as { code: number }).code, ERROR_CODES.internalError);

  ws.send(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'async-big' }));
  const asyncBig = await inbox.next();
  assert.equal(asyncBig.id, 2);
  assert.equal((asyncBig.error as { code: number }).code, ERROR_CODES.internalError);

  // 连接不被坏结果杀死：后续正常请求仍有回执。
  ws.send(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'ok' }));
  assert.deepEqual(await inbox.next(), { jsonrpc: '2.0', id: 3, result: 'fine' });
});

test('notify 坏事件（BigInt）：入口同步抛出，seq 不推进、无半截广播', async (t) => {
  // 坏事件必须在任何 seq 推进/帧发出之前同步抛给调用方：否则广播循环中途炸掉，
  // 留下「部分连接已消耗 seq 却没收到事件」的半截广播，破坏每连接 seq 单调契约。
  const server = createProtocolServer();
  const port = await server.listen();
  const clients: WebSocket[] = [];
  t.after(async () => {
    for (const ws of clients) ws.terminate();
    await server.close();
  });

  const a = await mustConnect(port);
  const b = await mustConnect(port);
  clients.push(a, b);
  const inboxA = trackMessages(a);
  const inboxB = trackMessages(b);
  const framesA: Record<string, unknown>[] = [];
  const framesB: Record<string, unknown>[] = [];
  a.on('message', (d: WebSocket.RawData) => framesA.push(JSON.parse(d.toString()) as Record<string, unknown>));
  b.on('message', (d: WebSocket.RawData) => framesB.push(JSON.parse(d.toString()) as Record<string, unknown>));

  assert.throws(() => server.notify({ big: 1n }));
  assert.throws(() => server.notify(1n));

  // 无半截广播：短暂等待后两个连接都没收到任何帧。
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(framesA, [], '坏事件不得发出任何帧');
  assert.deepEqual(framesB, [], '坏事件不得发出任何帧');

  // seq 未推进：下一次正常通知仍从 1 开始（若坏事件消耗了 seq，这里会是 2/3）。
  server.notify({ ok: true });
  assert.deepEqual(await inboxA.next(), { jsonrpc: '2.0', method: 'event', params: { seq: 1, event: { ok: true } } });
  assert.deepEqual(await inboxB.next(), { jsonrpc: '2.0', method: 'event', params: { seq: 1, event: { ok: true } } });
});

test('坏帧得到显式错误回执，绝不杀死连接', async (t) => {
  const server = createProtocolServer();
  server.route('echo', (params) => params);
  const port = await server.listen();
  const clients: WebSocket[] = [];
  t.after(async () => {
    for (const ws of clients) ws.terminate();
    await server.close();
  });

  const ws = await mustConnect(port);
  clients.push(ws);
  const inbox = trackMessages(ws);

  // JSON 无法解析 → parseError（无法关联，id 为 null）；连接保留。
  ws.send('not-json{{{');
  const parseErr = await inbox.next();
  assert.equal(parseErr.id, null);
  assert.equal((parseErr.error as { code: number }).code, ERROR_CODES.parseError);

  // 合法 JSON 但非 JSON-RPC 形状 → invalidRequest，同样 id null。
  ws.send(JSON.stringify({ hello: 'world' }));
  const invalidErr = await inbox.next();
  assert.equal(invalidErr.id, null);
  assert.equal((invalidErr.error as { code: number }).code, ERROR_CODES.invalidRequest);

  // 客户端发来的通知：按 JSON-RPC 规范不得回应；下一条收到的必须是后续请求的响应
  // （若服务器错误地回应了通知，这里的 deepEqual 会收到别的消息而失败）。
  ws.send(JSON.stringify({ jsonrpc: '2.0', method: 'client-note' }));
  ws.send(JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'echo', params: 'alive' }));
  assert.deepEqual(await inbox.next(), { jsonrpc: '2.0', id: 9, result: 'alive' });
});
