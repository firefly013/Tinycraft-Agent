/** 事件协议：phase/key 字段与 batchText 的开始/结束前缀。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { batchText } from '../src/core/events.ts';
import type { LogEvent } from '../src/core/events.ts';

const event = (overrides: Partial<LogEvent>): LogEvent => ({
  type: 'danger',
  phase: 'point',
  kind: 'World',
  level: 3,
  payload: {},
  text: '文本',
  ts: 0,
  ...overrides,
});

test('batchText：enter 加 [开始]、exit 加 [结束]，point 不加', () => {
  const text = batchText([
    event({ type: 'danger', phase: 'enter', text: '危险：近处有僵尸' }),
    event({ type: 'danger', phase: 'exit', text: '危险解除' }),
    event({ type: 'player.chat', text: 'Steve：在吗' }),
  ]);
  assert.equal(text, '[开始] 危险：近处有僵尸\n\n[结束] 危险解除\n\nSteve：在吗');
});

test('batchText：前缀只由 phase 决定，发射点文本不自带前缀', () => {
  const text = batchText([event({ phase: 'enter', text: '玩家 Steve 靠近（20 格）', key: 'player:Steve' })]);
  assert.match(text, /^\[开始\] 玩家 Steve 靠近（20 格）$/);
});

test('key 是可选字段：point 事件可以不带，enter/exit 带状态实例标识', () => {
  const point = event({ type: 'self.death', level: 5 });
  assert.equal(point.key, undefined);
  const enter = event({ type: 'player.near', phase: 'enter', key: 'player:Steve' });
  assert.equal(enter.key, 'player:Steve');
});
