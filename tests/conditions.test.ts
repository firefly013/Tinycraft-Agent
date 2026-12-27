/** 统一条件监测器：状态条件回差、活动条件幂等与准入拒绝、多 key 互不影响。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { ConditionTracker } from '../src/body/conditions.ts';
import type { ConditionDraft } from '../src/body/conditions.ts';

interface Emitted {
  name: string;
  phase: 'enter' | 'exit';
  key?: string;
  draft: ConditionDraft;
}

function harness(options?: { canBegin?: (name: string) => boolean }): {
  tracker: ConditionTracker;
  emitted: Emitted[];
} {
  const emitted: Emitted[] = [];
  const tracker = new ConditionTracker((name, phase, key, draft) => {
    emitted.push({ name, phase, ...(key == null ? {} : { key }), draft });
  }, options);
  return { tracker, emitted };
}

const phases = (emitted: Emitted[], phase: 'enter' | 'exit'): Emitted[] =>
  emitted.filter((event) => event.phase === phase);

test('状态条件：enter 一次、exit 一次；时间回差未满不发 exit', () => {
  let active = false;
  const { tracker, emitted } = harness();
  tracker.add({
    name: 'danger',
    mode: 'state',
    clearSamples: 3,
    evaluate: () => [{ key: 'danger', active }],
    enter: () => ({ level: 3, text: '危险' }),
    exit: () => ({ level: 2, text: '危险解除' }),
  });

  active = true;
  tracker.sample();
  tracker.sample();
  assert.equal(phases(emitted, 'enter').length, 1, '持续活跃不重复 enter');
  assert.equal(phases(emitted, 'enter')[0]?.key, undefined, '单实例条件 key 缺省（=type，不进事件）');

  active = false;
  tracker.sample();
  tracker.sample();
  assert.equal(phases(emitted, 'exit').length, 0, '回差未满：连续 2 轮不活跃还不发 exit');
  tracker.sample();
  assert.equal(phases(emitted, 'exit').length, 1, '连续 3 轮不活跃才发 exit');
  tracker.sample();
  assert.equal(phases(emitted, 'exit').length, 1, 'exit 后不重复发');
});

test('值回差：条件用 isActive 自判活跃，迟滞带内不翻转', () => {
  let distance = 40;
  const { tracker, emitted } = harness();
  tracker.add({
    name: 'player.near',
    mode: 'state',
    evaluate: ({ isActive }) =>
      // 超出感知半径（32）时观测里根本没有这个玩家——tracker 必须把"缺席"当不活跃。
      distance > 32
        ? []
        : [{ key: 'player:Steve', active: isActive('player:Steve') ? distance <= 32 : distance <= 24, data: distance }],
    enter: (obs) => ({ level: 3, text: `玩家 Steve 靠近（${obs.data} 格）` }),
    exit: (obs) => ({ level: 2, text: `玩家 Steve 离开（${obs.data ?? '?'} 格）` }),
  });

  distance = 20;
  tracker.sample();
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0]?.phase, 'enter');
  assert.equal(emitted[0]?.key, 'player:Steve', '多实例条件必须带 key');

  distance = 30; // 迟滞带（24,32]：已活跃就不翻转
  tracker.sample();
  assert.equal(emitted.length, 1, '迟滞带内不发 exit');

  distance = 40; // 离开感知半径：缺席 = 不活跃，无 clearSamples 立即 exit
  tracker.sample();
  assert.equal(emitted.length, 2);
  assert.equal(emitted[1]?.phase, 'exit');
});

test('多 key：每个玩家各自一对，互不影响', () => {
  const positions = new Map<string, number>([
    ['Steve', 20],
    ['Alex', 22],
  ]);
  const { tracker, emitted } = harness();
  tracker.add({
    name: 'player.near',
    mode: 'state',
    evaluate: ({ isActive }) =>
      [...positions.entries()]
        .filter(([, distance]) => distance <= 32)
        .map(([name, distance]) => ({
          key: `player:${name}`,
          active: isActive(`player:${name}`) ? distance <= 32 : distance <= 24,
          data: distance,
        })),
    enter: () => ({ level: 3, text: '靠近' }),
    exit: () => ({ level: 2, text: '离开' }),
  });

  tracker.sample();
  assert.equal(phases(emitted, 'enter').length, 2, '两个玩家各发一条 enter');

  positions.set('Alex', 40);
  tracker.sample();
  assert.equal(phases(emitted, 'exit').length, 1, '只有走远的 Alex 发 exit');
  assert.equal(emitted.find((event) => event.phase === 'exit')?.key, 'player:Alex');

  positions.set('Steve', 40);
  tracker.sample();
  assert.equal(phases(emitted, 'exit').length, 2);
  assert.equal(emitted[3]?.key, 'player:Steve');
});

test('活动条件：begin/end 幂等，一轮执行一对', () => {
  const { tracker, emitted } = harness();
  tracker.add({
    name: 'combat',
    mode: 'activity',
    enter: () => ({ level: 5, silent: true, text: '战斗接管' }),
    exit: () => ({ level: 5, silent: true, text: '战斗结束' }),
  });

  tracker.begin('combat');
  tracker.begin('combat');
  assert.equal(phases(emitted, 'enter').length, 1, 'begin 幂等');

  tracker.end('combat');
  tracker.end('combat');
  assert.equal(phases(emitted, 'exit').length, 1, 'end 幂等');

  tracker.begin('combat'); // 条件仍在：下一轮重新武装
  assert.equal(phases(emitted, 'enter').length, 2);
  tracker.end('combat');
});

test('准入拒绝：canBegin=false 时 begin 直接拒绝，不发事件、不占 active', () => {
  let allow = false;
  const { tracker, emitted } = harness({ canBegin: (name) => (name === 'eat' ? allow : true) });
  tracker.add({
    name: 'eat',
    mode: 'activity',
    enter: () => ({ level: 5, silent: true, text: '进食' }),
    exit: () => ({ level: 5, silent: true, text: '吃完' }),
  });

  assert.equal(tracker.begin('eat'), false, '被更高优先级占用：直接拒绝');
  assert.equal(emitted.length, 0, '拒绝时不发 enter/exit');

  allow = true;
  assert.equal(tracker.begin('eat'), true, '准入放开后正常武装');
  assert.equal(phases(emitted, 'enter').length, 1);
  tracker.end('eat');
  assert.equal(phases(emitted, 'exit').length, 1);
});

test('没有认领超时兜底：begin 后只能由 end 结束', async () => {
  const { tracker, emitted } = harness();
  tracker.add({
    name: 'pickup',
    mode: 'activity',
    enter: () => ({ level: 5, silent: true, text: '自动拾取接管' }),
    exit: () => ({ level: 5, silent: true, text: '自动拾取结束' }),
  });
  tracker.begin('pickup');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(phases(emitted, 'exit').length, 0, '不存在自动超时退出');
  tracker.end('pickup');
  assert.equal(phases(emitted, 'exit').length, 1, '执行体 finally 发 exit');
});

test('close 后拒绝再 begin', () => {
  const { tracker, emitted } = harness();
  tracker.add({
    name: 'mlg',
    mode: 'activity',
    enter: () => ({ level: 5, silent: true, text: '高空坠落' }),
    exit: () => ({ level: 5, silent: true, text: '落地' }),
  });
  tracker.begin('mlg');
  tracker.close();
  assert.throws(() => tracker.begin('mlg'), /已关闭/);
  assert.equal(emitted.length, 1, 'close 后不再发事件');
});

test('名字打错就抛：不静默吞掉未登记的条件', () => {
  const { tracker } = harness();
  tracker.add({
    name: 'eat',
    mode: 'activity',
    enter: () => ({ level: 5, silent: true, text: '进食' }),
    exit: () => ({ level: 5, silent: true, text: '吃完' }),
  });
  assert.throws(() => tracker.begin('eatt'), /eatt/);
  assert.throws(() => tracker.end('eatt'), /eatt/);
  assert.throws(
    () =>
      tracker.add({
        name: 'eat',
        mode: 'activity',
        enter: () => ({ level: 5, text: '' }),
        exit: () => ({ level: 5, text: '' }),
      }),
    /重复/,
  );
});
