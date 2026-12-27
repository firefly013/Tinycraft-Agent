# 传输协议参考（Phase 0 骨架）

本文档描述 `src/protocol/` 里已实现的通用传输层骨架：JSON-RPC 2.0 over WebSocket 的服务端、客户端、错误码与 JSON Schema 工件。

> 当前状态：这是 Phase 0 传输边界，尚未接入 `src/main.ts` / 身体主流程；协议业务方法（`initialize` 握手分发、工具调用、事件桥接、MCP 适配器、订阅等）还没有实现。本文档只记录仓库里已经存在、有测试覆盖的行为，不描述未来计划。

## 1. 模块地图

| 文件                                                | 职责                                                                     |
| --------------------------------------------------- | ------------------------------------------------------------------------ |
| `src/protocol/jsonrpc.ts`                           | JSON-RPC 2.0 消息类型、三类消息判形、严格解析、序列化、错误码常量        |
| `src/protocol/error-codes.json`                     | 错误码注册表（编号、名称、中文含义）；测试逐条对比 `ERROR_CODES` 防漂移  |
| `src/protocol/ws-server.ts`                         | WebSocket 服务器：升级鉴权、请求路由、错误回执、事件广播与每连接单调序号 |
| `src/protocol/ws-client.ts`                         | WebSocket 客户端：连接/请求关联/通知分派/指数退避重连/终态结清           |
| `src/protocol/schemas/capabilities.schema.json`     | `initialize` 请求/响应形状的能力协商 schema                              |
| `src/protocol/schemas/event.schema.json`            | 事件 wire 信封 `{ seq, event }` 与 `LogEvent` 形状                       |
| `src/protocol/schemas/tool-declaration.schema.json` | 工具声明（与 `src/shared/tools.ts` 的 `ToolDeclaration` 同构）形状       |

## 2. 消息层与错误码

### 2.1 三种 JSON-RPC 2.0 消息

`parseMessage(raw)` 只做结构校验（不碰业务参数），要求 `jsonrpc === "2.0"` 且满足三类之一，其余返回 `null`：

| 类别         | 判形条件                                                                                                                     |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| request      | 有 `method` 且有 `id`；`id` 是 string/number 且不能为 `null`；不能混入 `result` 或 `error`                                   |
| notification | 有 `method` 且没有 `id`                                                                                                      |
| response     | 有 `id`（可为 `null`）且 `result`/`error` 恰有一个；若有 `error`，必须是 `{ code: number, message: string, data?: unknown }` |

字段类型错误（`method` 非字符串、`id` 不是 string/number/null）也判为无效。`serialize` 就是 `JSON.stringify`。

### 2.2 错误码

| 编号     | 名称              | 含义                                 |
| -------- | ----------------- | ------------------------------------ |
| `-32700` | `parseError`      | JSON 无法解析                        |
| `-32600` | `invalidRequest`  | 不是有效的 JSON-RPC 2.0 Request      |
| `-32601` | `methodNotFound`  | 方法不存在或不可用                   |
| `-32602` | `invalidParams`   | 无效的方法参数（预留给业务层）       |
| `-32603` | `internalError`   | 内部 JSON-RPC 错误                   |
| `-32002` | `notInitialized`  | 握手完成前调用（预留给业务层）       |
| `-32010` | `bodyBusy`        | 身体被其他持有者占用（预留给业务层） |
| `-32011` | `duplicateAction` | 同一动作被重复下发（预留给业务层）   |

后三个项目错误码目前只有定义和 schema，尚未有业务实现使用。

## 3. WebSocket 服务器 `createProtocolServer`

```ts
const server = createProtocolServer({ host?: string, port?: number, token?: string });
server.route(method, handler);    // handler: (params) => unknown | Promise<unknown>
server.notify(event);             // 广播事件
await server.listen();            // 返回实际监听的端口
await server.close();
server.connectionCount();
```

- 默认监听 `127.0.0.1` 的随机端口（`port: 0`）。
- **鉴权在升级阶段**：设置 `token` 时，WebSocket 升级请求头 `x-protocol-token` 必须与 token 完全相等；否则在 HTTP 升级阶段返回 401 并销毁连接，连接回调不会触发（不存在先连上再验的窗口）。未设 token 则不鉴权。
- **请求分发**：`route` 表按方法名查找。未路由方法回 `methodNotFound`；handler 同步抛出、异步 reject、或成功值无法序列化（BigInt、循环引用）都回 `internalError`。成功值中的 `undefined`/`function`/`symbol` 规范化为 `null`，保证响应必带 `result` 成员。
- **坏帧不杀进程**：JSON 解析失败回 `id: null` 的 `parseError`；合法 JSON 但不是 JSON-RPC 2.0 形状回 `id: null` 的 `invalidRequest`；连接保留，后续帧继续处理。客户端发来的通知/响应按规范显式忽略。
- **广播**：`notify(event)` 给每个已连接客户端发送 JSON-RPC 通知：
  ```json
  { "jsonrpc": "2.0", "method": "event", "params": { "seq": 1, "event": { ... } } }
  ```
  `seq` 是**每连接独立**的单调计数器（从 1 起），连接断开时删除对应状态。`notify` 先对 `{ seq: 0, event }` 做一次完整序列化探测；坏事件（不可序列化）在此同步抛出，发生在任何 seq 推进与广播之前，不会出现部分连接已消耗序号却没收到事件的半截广播。
- **连接错误**：显式吞掉 `ws` 的 `error` 事件（它在 `error` 后立即发 `close`，清理在 `close` 回调里做），避免 EventEmitter 把错误抛成进程崩溃。
- **关闭**：`close()` 直接终止全部连接并关闭 HTTP 服务器；未 `listen` 时调用会 reject。

## 4. WebSocket 客户端 `ProtocolClient`

```ts
const client = new ProtocolClient({
  url: 'ws://127.0.0.1:39002',
  token?: '...',                 // 发送 x-protocol-token 头
  reconnect?: { maxRetries?: 3, baseDelayMs?: 1000 }, // 默认 3 次 / 1000ms
  onNotification?: (params: { seq: number; event: unknown }) => void,
});
await client.start();            // idle → open；token 不符/不可达时 reject
await client.request(method, params?); // Promise<unknown>
await client.stop();             // → closed
client.state;                    // idle | open | reconnecting | closed | exhausted
```

状态机：

```text
idle ──start()──▶ open ──意外断连──▶ reconnecting ──重试成功──▶ open
                    │                    │
                    │                    └─重试预算耗尽──▶ exhausted（终态）
                    └─stop()──────────────────────────────▶ closed（终态）
```

- `start()` 只能在 `idle` 调用；握手期调用 `stop()` 会放弃刚建立的连接，不进入 `open`。
- `request(method, params?)`：
  - `exhausted` 状态一律 reject `ProtocolError(-32603, 'reconnect exhausted')`；
  - 非 `open` 状态 reject `ProtocolError(-32603, '连接不可用（state=...）')`；
  - 参数不可序列化（BigInt/循环引用等）在登记关联前 reject `ProtocolError(-32603, '请求参数不可序列化：...')`，`request()` 不会同步抛异常，也不留孤儿关联条目；
  - 响应按 `id` 结清：`result` 原样 resolve；`error` 映射为 `ProtocolError(code, message, data)`；
  - 意外断连或 `stop()` 时一次性拒绝全部未决请求（`连接已断开` / `客户端已停止`），不留悬挂 Promise。
- **通知分派**：只透传服务器 `method === "event"` 的通知给 `onNotification`，`params` 即 `{ seq, event }` 信封；不校验事件内容（由 `event.schema.json` 与服务器保证）。畸形帧、无主响应、服务器发起的请求目前显式忽略。
- **重连**：意外断连进入 `reconnecting`，按 `baseDelayMs × 2^n` 指数退避，至多 `maxRetries` 次；重连成功计数归零（下一次断连有全新预算）；预算耗尽进入 `exhausted`（终态）。`stop()` 取消待执行重连，不再重连。
- 收帧用常驻 `message` 监听器：多个帧可能在同一轮 I/O 同步到达，按条注册 `once` 会丢后续帧。

## 5. Schema 工件

### 5.1 `event.schema.json`

事件 wire 信封：

```json
{
  "seq": 1,
  "event": {
    "type": "player.chat",
    "phase": "point",
    "kind": "User",
    "level": 3,
    "payload": {},
    "text": "...",
    "silent": false,
    "ts": 1730000000000
  }
}
```

`seq` 为 ≥1 的整数；`event` 必填 `type`（非空字符串）、`phase`（`point`/`enter`/`exit`）、`kind`（`User`/`World`/`Tool`/`Model`）、`level`（2–5 整数）、`payload`、`text`（字符串）、`ts`（整数），可选 `key`、`silent`；不允许多余字段。它对应 `src/core/events.ts` 的 `LogEvent`。

### 5.2 `tool-declaration.schema.json`

一条工具声明必须有 `name`（匹配 `^[A-Za-z][A-Za-z0-9]*$`）、`description`（非空）、`action`（布尔）；可选 `params`（参数名 → 参数定义）。参数定义必须有 `type`（`string`/`int`/`float`/`boolean`/`array`），可选 `description`、`optional`、`min`、`max`、`enum`、`default`、`items`（`{ "type": "string" }`）；不允许多余字段。它对应 `src/shared/tools.ts` 的 `ToolDeclaration`。

### 5.3 `capabilities.schema.json`

定义了 `initialize` 握手请求/响应的形状（顶层 `$ref` 指向 `initializeResponse`）：

- 请求：`protocolVersion`、`clientInfo { name, version }`、`capabilities { images?, subscriptions? }`；
- 响应：`protocolVersion`、`serverInfo { name, implementation }`、`capabilities { body, contract, tools }`：
  - `body`：`implementation`、`vision`（`off`/`loading`/`on`/`failed`）、`combat`、`build`，可选 `serverVersion`、`maxChatChars`；
  - `contract`：`asyncActions`、`idempotent`、`pairing`、`actionTimeoutMs`、`resumable`（工具名数组）、`reflexes`（每项 `{ name, priority, armed }`）；
  - `tools`：工具声明数组。

这些 schema 目前在测试中校验 `CATALOG` 形状与信封形状；握手分发属于后续阶段，尚未实现。

## 6. 测试

相关测试位于 `tests/jsonrpc.test.ts`、`tests/ws-server.test.ts`、`tests/ws.test.ts`、`tests/protocol.test.ts`：覆盖消息判形、错误码与 registry 一致性、服务器鉴权/路由/坏帧/广播序号、客户端请求关联/断连结清/重连退避终态、schema 与 `CATALOG` 的一致性。
