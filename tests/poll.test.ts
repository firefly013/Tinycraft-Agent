/** 外部轮询控制器（supervise/monitor）的共享纯函数：忙闲判定与日志增量定位。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { actionTiming, formatLogLine, nextLogStart } from '../scripts/poll.ts';
import type { CurrentAction } from '../src/agent/runner.ts';

const ACTION: CurrentAction = { name: 'mineBlock', by: 'model', startedAt: 5_000 };

test('actionTiming：action=null → 不忙、名字为「空闲」、时长 0', () => {
  assert.deepEqual(actionTiming(null, 99_000), { busy: false, name: '空闲', heldSec: 0 });
});

test('actionTiming：占用中 → 时长由 startedAt 直算（服务器时间戳），与展示文本无关', () => {
  assert.deepEqual(actionTiming(ACTION, 8_000), { busy: true, name: 'mineBlock', heldSec: 3 });
});

test('actionTiming：名字带「空闲」字样的动作仍算忙——旧 /^(空闲|idle)/ 正则会把它误判成空闲', () => {
  const weird: CurrentAction = { name: '空闲检测器', by: 'reflex', startedAt: 0 };
  assert.equal(actionTiming(weird, 10_000).busy, true);
});

test('nextLogStart：首poll展示窗口末尾 3 行；其后从最后处理行的绝对行号续起', () => {
  const win = { lines: ['a', 'b', 'c', 'd'], startLine: 10 }; // 绝对行号 10..13
  assert.equal(nextLogStart(null, win), 1, '首次只展示末尾 3 行');
  assert.equal(nextLogStart(11, win), 2, '最后处理到绝对行 11 → 从索引 2 续');
  assert.equal(nextLogStart(13, win), 4, '全部处理完 → start=length，循环自然跳过');
});

test('nextLogStart：日志被截断/重写（绝对行号倒退）→ 回到窗口开头，宁可重放不可漏', () => {
  assert.equal(nextLogStart(5, { lines: ['x', 'y'], startLine: 50 }), 0);
});

test('formatLogLine：事件行展示 eventLevel，保留公共 level；debug/非 JSON 跳过', () => {
  const line = JSON.stringify({
    ts: '2026-12-27T00:00:00.000Z',
    level: 'info',
    mod: 'event',
    type: 'self.death',
    eventLevel: 5,
    text: '你死了',
  });
  const formatted = formatLogLine(line);
  assert.match(formatted ?? '', /^ {2}event\/info:/);
  assert.match(formatted ?? '', /eventLevel=5/);
  assert.match(formatted ?? '', /你死了/);
  assert.equal(formatLogLine(JSON.stringify({ level: 'debug', mod: 'trace' })), null);
  assert.equal(formatLogLine('not json'), null);
});
