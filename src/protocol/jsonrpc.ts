/**
 * JSON-RPC 2.0 消息层：类型、守卫、严格解析、序列化。
 *
 * 这是 wire 边界（Task 7/8 的 WS 服务器/客户端共用）：parseMessage 只做结构校验，
 * 不碰 params 业务内容——那是 Phase 1 route 层的职责。判形按 id/method 的 presence：
 *   - request：有 id 且有 method（id 不得为 null——那是响应专属）；
 *   - response：有 id 且 result/error 恰一（id 可为 null，承载无法关联的错误回执）；
 *   - notification：无 id 有 method。
 * 三类判形互斥且覆盖全部合法形状，其余一律拒绝为 null——错误绝不应悄悄溜走，
 * 畸形消息在入口就变成显式的 null，由调用方回 invalidRequest/parseError 回执。
 *
 * ERROR_CODES 是唯一真源常量；src/protocol/error-codes.json 是它的语义投影
 * （注册表，含 meaning），tests/jsonrpc.test.ts 逐条对比两者防漂移。
 */

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: string | number;
  method: string;
  params?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: JsonRpcError;
}

export interface JsonRpcNotification {
  jsonrpc: '2.0';
  method: string;
  params?: unknown;
}

export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

export type JsonRpcMessage = JsonRpcRequest | JsonRpcResponse | JsonRpcNotification;

/** 标准五条按 JSON-RPC 2.0 规范；项目三条对应设计 §5.6 的错误模型。 */
export const ERROR_CODES = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
  notInitialized: -32002,
  bodyBusy: -32010,
  duplicateAction: -32011,
} as const;

/** request：有 id 且有 method。 */
export function isRequest(m: JsonRpcMessage): m is JsonRpcMessage & JsonRpcRequest {
  return 'id' in m && 'method' in m;
}

/** response：有 id 且 result/error 恰一（异或——并存或皆无都不是合法响应）。 */
export function isResponse(m: JsonRpcMessage): m is JsonRpcMessage & JsonRpcResponse {
  return 'id' in m && 'result' in m !== 'error' in m;
}

/** notification：无 id 有 method。 */
export function isNotification(m: JsonRpcMessage): m is JsonRpcMessage & JsonRpcNotification {
  return !('id' in m) && 'method' in m;
}

/**
 * 严格结构解析：只认 jsonrpc==='2.0' 的三种判形，其余返回 null。
 * 校验顺序：先字段类型（method 必须是 string、id 必须是 string|number|null，
 * 类型错了无论落哪个分支都是畸形），再判形，再查各形的专属约束。
 */
export function parseMessage(raw: unknown): JsonRpcMessage | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const m = raw as Record<string, unknown>;
  if (m.jsonrpc !== '2.0') return null;
  if ('method' in m && typeof m.method !== 'string') return null;
  if ('id' in m && typeof m.id !== 'string' && typeof m.id !== 'number' && m.id !== null) return null;

  const hasMethod = 'method' in m;
  const hasId = 'id' in m;

  if (hasMethod && hasId) {
    // request：id 不得为 null，且不得混入 result/error（那是响应字段）
    if (m.id === null || 'result' in m || 'error' in m) return null;
    return m as unknown as JsonRpcRequest;
  }
  if (hasMethod) {
    // notification：无 id 有 method
    return m as unknown as JsonRpcNotification;
  }
  if (hasId) {
    // response：result/error 恰一；error 若在场还须是 {code:number, message:string} 的形状
    const hasResult = 'result' in m;
    const hasError = 'error' in m;
    if (hasResult === hasError) return null;
    if (hasError) {
      const err = m.error;
      if (typeof err !== 'object' || err === null || Array.isArray(err)) return null;
      const e = err as Record<string, unknown>;
      if (typeof e.code !== 'number' || typeof e.message !== 'string') return null;
    }
    return m as unknown as JsonRpcResponse;
  }
  return null; // 既无 method 也无 id：不属于任何一种消息
}

/** 序列化就是 JSON.stringify——wire 上没有别的花样。 */
export function serialize(m: JsonRpcMessage): string {
  return JSON.stringify(m);
}
