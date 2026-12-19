/**
 * WS 客户端骨架门禁：端到端 round-trip / ProtocolError / seq 通知 / 退避重连 /
 * exhausted 终态 / 断连时在飞请求结清 / token 鉴权。
 *
 * 每例自起自停服务器（port 0 随机分配）与客户端，互不干扰；清理钩子在任何可能
 * 失败的步骤之前注册，失败也不留悬挂句柄。状态等待用短间隔轮询 + deadline 快速
 * 失败（waitForState）：接口没有状态变更事件，轮询是唯一可观测手段；重连族例
 * 的退避窗口注入 10ms 级延迟，不涉及真实秒级等待。可能悬挂的 Promise（在飞请求
 * 的结清）一律套 deadline（withDeadline）——测试运行器没有默认超时，悬挂必须
 * 变成快速失败而非永等。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createProtocolServer } from '../src/protocol/ws-server.ts';
import { ProtocolClient, ProtocolError } from '../src/protocol/ws-client.ts';
import type { ProtocolClientState } from '../src/protocol/ws-client.ts';
import { ERROR_CODES } from '../src/protocol/jsonrpc.ts';

/**
 * 等待客户端进入目标状态。接口没有状态变更事件，轮询是唯一可观测手段；
 * 5ms 间隔保证低延迟，deadline 与终态检测快速失败而非永等。重连例的退避
 * 延迟是注入的（baseDelayMs:10），等待是真实必要的。
 */
async function waitForState(client: ProtocolClient, target: ProtocolClientState, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (client.state !== target) {
    if (client.state === 'closed' || client.state === 'exhausted') {
      throw new Error(`等待 state=${target} 期间客户端进入终态 ${client.state}`);
    }
    if (Date.now() > deadline) {
      throw new Error(`等待 state=${target} 超时（当前 ${client.state}）`);
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/**
 * 限时等待 Promise 结清：把「悬挂」变成显式失败。node:test 没有默认超时——
 * 永不结清的 Promise 会挂住整个门禁，与 waitForState 的 deadline 同一理由：
 * 缺陷必须快速失败而非永等。定时器在结清时必定清除，不阻塞进程退出。
 * 超时只在回归失败路径上耗时，正常路径毫秒级结清、deadline 不增加用时。
 */
function withDeadline<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label}：${timeoutMs}ms 内未结清（疑似悬挂）`)), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * 读取私有 pending 关联表的大小：孤儿条目（登记后永不被结清拒绝的残留）
 * 只有直接观测能钉死——行为面上它与「正常结清」不可区分。
 */
function pendingSize(client: ProtocolClient): number {
  return (client as unknown as { pending: Map<string | number, unknown> }).pending.size;
}

test('端到端 round-trip：request 解析 route 返回的 result', async (t) => {
  const server = createProtocolServer();
  server.route('echo', (params) => params);
  const port = await server.listen();
  const client = new ProtocolClient({ url: `ws://127.0.0.1:${port}` });
  t.after(async () => {
    await client.stop();
    await server.close();
  });

  await client.start();
  assert.equal(client.state, 'open');
  assert.deepEqual(await client.request('echo', { x: 1 }), { x: 1 });
});

test('错误响应成为 ProtocolError：未路由方法以 methodNotFound 拒绝', async (t) => {
  const server = createProtocolServer();
  const port = await server.listen();
  const client = new ProtocolClient({ url: `ws://127.0.0.1:${port}` });
  t.after(async () => {
    await client.stop();
    await server.close();
  });

  await client.start();
  await assert.rejects(client.request('no_such_method'), (err: unknown) => {
    assert.ok(err instanceof ProtocolError, '必须以 ProtocolError 拒绝');
    assert.equal(err.code, ERROR_CODES.methodNotFound);
    assert.equal(err.code, -32601, '注册表值必须与规格钉死的字面量一致');
    assert.ok(err.message.length > 0, '错误回执必须带可读 message');
    return true;
  });
});

test('通知到达带 seq：同轮两帧连发都到达且 seq 单调', async (t) => {
  const server = createProtocolServer();
  const port = await server.listen();
  const queue: { seq: number; event: unknown }[] = [];
  let wake: (() => void) | null = null;
  const client = new ProtocolClient({
    url: `ws://127.0.0.1:${port}`,
    onNotification: (params) => {
      queue.push(params);
      wake?.();
      wake = null;
    },
  });
  t.after(async () => {
    await client.stop();
    await server.close();
  });

  await client.start();
  // 两条通知连发：帧挤在同一轮 I/O 里到达——常驻 'message' 监听器必须两帧都
  // 收到（若按条注册 once('message')，第 2 帧会被静默丢弃，这里会永等）。
  server.notify({ note: 'first' });
  server.notify({ note: 'second' });

  const expected = [
    { seq: 1, event: { note: 'first' } },
    { seq: 2, event: { note: 'second' } },
  ];
  for (const want of expected) {
    while (queue.length === 0) {
      // 事件驱动等待：尚无通知时等 onNotification 的唤醒信号，不盲睡；
      // withDeadline 兜底——丢帧类回归（帧永不到达）时快速失败而非永挂
      // 整个测试运行（node:test 没有默认超时，永挂不是失败而是灾难）。
      const wait = new Promise<void>((resolve) => {
        wake = resolve;
      });
      await withDeadline(wait, 1000, `等待通知 seq=${want.seq}`);
      wake = null;
    }
    assert.deepEqual(queue.shift(), want);
  }
});

test('重连：服务器原端口重启后请求再次成功', async (t) => {
  const server = createProtocolServer({ token: 'secret' });
  server.route('echo', (params) => params);
  const port = await server.listen();
  const client = new ProtocolClient({
    url: `ws://127.0.0.1:${port}`,
    token: 'secret',
    reconnect: { maxRetries: 5, baseDelayMs: 10 }, // 注入小延迟：测试不等真实秒级
  });
  let server1Down = false;
  t.after(async () => {
    await client.stop();
    if (!server1Down) await server.close(); // 用例中途失败时兜底关闭，不留悬挂句柄
  });

  await client.start();
  assert.deepEqual(await client.request('echo', { first: true }), { first: true });

  await server.close();
  server1Down = true;
  await waitForState(client, 'reconnecting'); // 意外断连必须被检测到并进入重连态

  // 原端口重启：第二台服务器必须带同一 token——重连携带 x-protocol-token 头
  // 才能通过鉴权；listen 至多数毫秒，远小于注入的退避预算（10+20+40+80+160=310ms）。
  const server2 = createProtocolServer({ port, token: 'secret' });
  server2.route('echo', (params) => params);
  await server2.listen();
  t.after(async () => {
    await server2.close();
  });

  await waitForState(client, 'open');
  assert.deepEqual(await client.request('echo', { second: true }), { second: true });
});

test('exhausted 终态：request 一律 reject 钉死的 code+message；stop() → closed', async (t) => {
  const server = createProtocolServer();
  server.route('echo', (params) => params);
  const port = await server.listen();
  const client = new ProtocolClient({
    url: `ws://127.0.0.1:${port}`,
    reconnect: { maxRetries: 2, baseDelayMs: 10 }, // 注入延迟：10+20=30ms 耗尽预算，不等真实秒级
  });
  let serverDown = false;
  t.after(async () => {
    await client.stop();
    if (!serverDown) await server.close(); // 用例中途失败时兜底关闭，不留悬挂句柄
  });

  await client.start();
  // 耗尽前连接真实可用：exhausted 的断言才有意义（否则可能是从未连上）。
  assert.deepEqual(await client.request('echo', { live: true }), { live: true });

  await server.close();
  serverDown = true;
  // open → reconnecting →（10ms、20ms 两次重连全部失败）→ exhausted。
  await waitForState(client, 'exhausted');

  // exhausted 终态契约：request 一律 reject ProtocolError(-32603, 'reconnect exhausted')，
  // code 与 message 逐字符合规格钉死；没有任何请求永远悬挂。
  await assert.rejects(client.request('echo'), (err: unknown) => {
    assert.ok(err instanceof ProtocolError, '必须以 ProtocolError 拒绝');
    assert.equal(err.code, ERROR_CODES.internalError);
    assert.equal(err.code, -32603, '注册表值必须与规格钉死的字面量一致');
    assert.equal(err.message, 'reconnect exhausted', 'message 必须与规格逐字一致');
    return true;
  });

  await client.stop();
  assert.equal(client.state, 'closed', 'exhausted 后 stop()：state closed');
});

test('断连时在飞请求结清：及时拒绝不悬挂；reconnecting 态 stop() 干净收口', async (t) => {
  const server = createProtocolServer();
  // 永不结清的 handler：模拟服务器端长任务，制造真正在飞的请求——客户端已登记
  // 关联、服务器已收到并持有、响应永不会来。
  let handlerEntered: (() => void) | null = null;
  const entered = new Promise<void>((resolve) => {
    handlerEntered = resolve;
  });
  server.route('hang', () => {
    handlerEntered?.();
    return new Promise(() => {}); // 永不结清：响应永不会来
  });
  const port = await server.listen();
  const client = new ProtocolClient({
    url: `ws://127.0.0.1:${port}`,
    reconnect: { maxRetries: 2, baseDelayMs: 10 },
  });
  let serverDown = false;
  t.after(async () => {
    await client.stop();
    if (!serverDown) await server.close();
  });

  await client.start();
  const inFlight = client.request('hang');
  await withDeadline(entered, 1000, '请求到达永不结清的 handler');

  await server.close();
  serverDown = true;

  // 在飞请求随断连显式结清：及时拒绝、不悬挂。结清发生在 close 事件的同步链路
  // （onSocketClose → failPending），实测毫秒级；deadline 只把「悬挂」变成显式
  // 失败——node:test 没有默认超时，悬挂会挂住整个门禁。
  await assert.rejects(withDeadline(inFlight, 1000, '在飞请求结清'), (err: unknown) => {
    assert.ok(err instanceof ProtocolError, '必须以 ProtocolError 拒绝');
    assert.equal(err.code, ERROR_CODES.internalError);
    assert.equal(err.code, -32603, '注册表值必须与规格钉死的字面量一致');
    assert.equal(err.message, '连接已断开', '断连结清消息钉死当前行为');
    return true;
  });
  assert.equal(client.state, 'reconnecting', '断连必须被检测到并进入退避重连');

  // reconnecting 态（退避定时器挂起中）stop()：干净收口——state closed，不再重连。
  await client.stop();
  assert.equal(client.state, 'closed');
});

test('void handler：客户端 request 解析为 null（同步/异步）', async (t) => {
  // 服务器把 JSON 无法表达的成功值规范化为 null（result 成员恒在场）；
  // 客户端侧的可观测契约：request 解析为 null，而不是永挂。withDeadline
  // 兜底：修复前响应缺 result 成员 → 客户端判形丢弃 → 请求永挂，必须快速失败。
  const server = createProtocolServer();
  server.route('void-sync', () => {});
  server.route('void-async', async () => {});
  const port = await server.listen();
  const client = new ProtocolClient({ url: `ws://127.0.0.1:${port}` });
  t.after(async () => {
    await client.stop();
    await server.close();
  });

  await client.start();
  assert.equal(await withDeadline(client.request('void-sync'), 1000, 'void-sync 请求结清'), null);
  assert.equal(await withDeadline(client.request('void-async'), 1000, 'void-async 请求结清'), null);
});

test('handler 返回 BigInt：客户端收到 internalError 拒绝（不悬挂、进程不崩）', async (t) => {
  // 服务器成功分支的序列化失败必须变成显式 internalError 回执（文件头契约：
  // handler 失败一律 internalError）。修复前：serialize 抛错逃出 .then →
  // unhandledRejection 崩掉测试进程，客户端什么也收不到。
  const server = createProtocolServer();
  server.route('big', () => 1n);
  const port = await server.listen();
  const client = new ProtocolClient({ url: `ws://127.0.0.1:${port}` });
  t.after(async () => {
    await client.stop();
    await server.close();
  });

  await client.start();
  await withDeadline(
    assert.rejects(client.request('big'), (err: unknown) => {
      assert.ok(err instanceof ProtocolError, '必须以 ProtocolError 拒绝');
      assert.equal(err.code, ERROR_CODES.internalError);
      assert.ok(err.message.length > 0, '必须带可读 message');
      return true;
    }),
    1000,
    'BigInt 结果回执',
  );
});

test('request 不可序列化参数：拒绝的 Promise（非同步抛出），无孤儿关联条目', async (t) => {
  // serialize 对 BigInt/循环引用 params 同步抛错。修复前：pending 登记之后才抛
  // → request() 同步抛出（违反 Promise<unknown> 签名），且孤儿条目在断连时被
  // failPending 拒绝而无人接住 → unhandledRejection 崩进程。
  const server = createProtocolServer();
  server.route('echo', (params) => params);
  const port = await server.listen();
  const client = new ProtocolClient({ url: `ws://127.0.0.1:${port}` });
  let serverDown = false;
  t.after(async () => {
    await client.stop();
    if (!serverDown) await server.close(); // 用例中途失败时兜底关闭，不留悬挂句柄
  });

  await client.start();
  // 修复前这里同步抛出 TypeError，assert.rejects 直接被击穿。
  await assert.rejects(client.request('echo', { big: 1n }), (err: unknown) => {
    assert.ok(err instanceof ProtocolError, '必须以 ProtocolError 拒绝');
    assert.ok(err.message.length > 0, '必须带可读 message');
    return true;
  });
  assert.equal(pendingSize(client), 0, '坏参数请求不得留下孤儿关联条目');

  // 坏参数不破坏连接：后续正常请求照常结清。
  assert.deepEqual(await client.request('echo', { x: 1 }), { x: 1 });

  // 孤儿条目回归探测：关服务器触发断连 failPending——若存在孤儿条目，它会在此
  // 被拒绝而无人接住，进程以 unhandledRejection 崩溃；进程活着走到这里即通过。
  await server.close();
  serverDown = true;
  await new Promise((resolve) => setTimeout(resolve, 100));
});

test('有上限的等待：队列永不填充时在预算内快速失败而非永挂', async () => {
  // 回归保护：通知等待循环的旧形态（while(queue.length===0) await 唤醒 Promise）
  // 没有 deadline——丢帧类回归会让 node --test 永挂（运行器没有默认超时，
  // 永挂不是失败而是灾难）。这里钉住修复后的形态：等待必须套 withDeadline，
  // 坏路径在预算内显式失败。
  const start = Date.now();
  await assert.rejects(withDeadline(new Promise<void>(() => {}), 50, '等待永不到达的帧'), /未结清/);
  const elapsed = Date.now() - start;
  assert.ok(elapsed >= 40 && elapsed < 1000, `必须在预算附近快速失败（实际 ${elapsed}ms）`);
});

test('token 不符：start 即 reject', async (t) => {
  const server = createProtocolServer({ token: 'secret' });
  const port = await server.listen();
  const client = new ProtocolClient({ url: `ws://127.0.0.1:${port}`, token: 'wrong-token' });
  t.after(async () => {
    await client.stop();
    await server.close();
  });

  await assert.rejects(client.start());
  assert.equal(client.state, 'idle', 'start 被拒：未建立连接，状态保持 idle');

  // 阳性对照：正确 token 能连上——证明鉴权不是「一律拒绝」。
  const good = new ProtocolClient({ url: `ws://127.0.0.1:${port}`, token: 'secret' });
  t.after(async () => {
    await good.stop();
  });
  await good.start();
  assert.equal(good.state, 'open');
});
