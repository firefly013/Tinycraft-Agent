/**
 * JSON-RPC 2.0 消息层的机器可检门禁：round-trip 保形、畸形拒绝、错误码注册表一致。
 *
 * 两类职责分开钉：
 *   - parseMessage/serialize 是 wire 边界——三种消息各自 round-trip 后形状不变；
 *     结构畸形的三类输入（result 与 error 并存、两者皆无、缺 jsonrpc 字段）一律拒绝为 null。
 *     这里只做结构校验的测试；params 业务内容的校验属 Phase 1 route 层，不在本文件。
 *   - ERROR_CODES 与 error-codes.json 是同一真源的两份投影——逐条对比 code+name，
 *     防止注册表与常量漂移（Task 7/8 的错误回执只认这两处之一就会悄悄失真）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ERROR_CODES,
  isNotification,
  isRequest,
  isResponse,
  parseMessage,
  serialize,
} from '../src/protocol/jsonrpc.ts';

/**
 * serialize→parseMessage round-trip：消息原样保形（深比较逐字段）。
 * 中间必经 JSON.parse——wire 上是文本，parseMessage 校验的是解析后的值
 * （JSON.parse 属传输层，Task 7 的 WS 收帧后做；本层只认结构化消息）。
 */
function roundTrip(message: unknown): unknown {
  return parseMessage(JSON.parse(serialize(message as never)));
}

test('request round-trip 保形', () => {
  const request = { jsonrpc: '2.0', id: 1, method: 'dig', params: { x: 1, y: 64 } };
  assert.deepEqual(roundTrip(request), request);
  const stringId = { jsonrpc: '2.0', id: 'req-42', method: 'say', params: ['hi'] };
  assert.deepEqual(roundTrip(stringId), stringId);
});

test('response round-trip 保形（result 与 error 两种）', () => {
  const ok = { jsonrpc: '2.0', id: 1, result: { placed: true } };
  assert.deepEqual(roundTrip(ok), ok);
  const failed = { jsonrpc: '2.0', id: 1, error: { code: ERROR_CODES.methodNotFound, message: 'no such method' } };
  assert.deepEqual(roundTrip(failed), failed);
  const nullId = { jsonrpc: '2.0', id: null, error: { code: ERROR_CODES.parseError, message: 'bad json' } };
  assert.deepEqual(roundTrip(nullId), nullId);
});

test('notification round-trip 保形', () => {
  const notification = { jsonrpc: '2.0', method: 'log', params: { text: 'hello' } };
  assert.deepEqual(roundTrip(notification), notification);
});

test('result 与 error 并存的响应被拒', () => {
  const both = { jsonrpc: '2.0', id: 1, result: { ok: true }, error: { code: -32603, message: 'x' } };
  assert.equal(roundTrip(both), null);
});

test('result 与 error 两者皆无的响应被拒', () => {
  const neither = { jsonrpc: '2.0', id: 1 };
  assert.equal(roundTrip(neither), null);
});

test('缺 jsonrpc 字段被拒', () => {
  const noVersion = { id: 1, method: 'dig' };
  assert.equal(roundTrip(noVersion), null);
  const wrongVersion = { jsonrpc: '1.0', id: 1, method: 'dig' };
  assert.equal(roundTrip(wrongVersion), null);
});

test('守卫按 id/method presence 判形，且互斥', () => {
  const request = parseMessage({ jsonrpc: '2.0', id: 1, method: 'dig' });
  const response = parseMessage({ jsonrpc: '2.0', id: 1, result: null });
  const nullIdError = parseMessage({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'x' } });
  const notification = parseMessage({ jsonrpc: '2.0', method: 'log' });
  assert.ok(request != null && response != null && nullIdError != null && notification != null);
  assert.ok(isRequest(request) && !isResponse(request) && !isNotification(request));
  assert.ok(isResponse(response) && !isRequest(response) && !isNotification(response));
  // id: null 是响应专属（JSON-RPC 2.0 允许 id 为 null 的错误响应），不得被认成 request/notification
  assert.ok(isResponse(nullIdError) && !isRequest(nullIdError) && !isNotification(nullIdError));
  assert.ok(isNotification(notification) && !isRequest(notification) && !isResponse(notification));
});

test('ERROR_CODES 与 error-codes.json 逐条一致（八个 code+name）', () => {
  const registry = JSON.parse(
    readFileSync(new URL('../src/protocol/error-codes.json', import.meta.url), 'utf8'),
  ) as Array<{ code: number; name: string; meaning: string }>;
  assert.equal(Array.isArray(registry), true);
  assert.equal(registry.length, Object.keys(ERROR_CODES).length);
  assert.equal(registry.length, 8);
  const byName = Object.entries(ERROR_CODES) as Array<[string, number]>;
  for (const [name, code] of byName) {
    const entry = registry.find((e) => e.name === name);
    assert.ok(entry != null, `error-codes.json 缺条目：${name}`);
    assert.equal(entry.code, code, `${name} 的 code 不一致`);
    assert.ok(typeof entry.meaning === 'string' && entry.meaning.length > 0, `${name} 缺 meaning`);
  }
  for (const entry of registry) {
    assert.ok(Object.hasOwn(ERROR_CODES, entry.name), `ERROR_CODES 缺条目：${entry.name}`);
  }
});
