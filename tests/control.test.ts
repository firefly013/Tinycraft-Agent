/** 控制面纯函数状态机：认领、抢占、续做、让位。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { describe as describeState, initialState, reduce } from '../src/core/control.ts';
import type { ControlState, Input, Reduction } from '../src/core/control.ts';

const NOW = 1_000_000;

function run(input: Input, from: ControlState = initialState(), now = NOW): Reduction {
  return reduce(from, input, now);
}

function model(tool = 'mineBlock', args: unknown = {}, resumable = true): ControlState {
  return run({ kind: 'claim-model', tool, args, resumable }).state;
}

test('模型认领空闲身体', () => {
  const r = run({ kind: 'claim-model', tool: 'mineBlock', args: { x: 1 } });
  assert.equal(r.outcome, 'applied');
  assert.equal(r.state.body?.by, 'model');
  assert.deepEqual(r.effects, []);
  assert.equal(r.trace.kind, 'claim');
  assert.equal(r.trace.detail, 'model mineBlock {"x":1}');
});

test('认领 trace 记录完整参数：超过 160 字符也不截断', () => {
  const args = { code: 'x'.repeat(300), note: '尾部标记' };
  const r = run({ kind: 'claim-model', tool: 'RunScript', args });
  assert.equal(r.outcome, 'applied');
  assert.equal(r.trace.detail, `model RunScript ${JSON.stringify(args)}`);
});

test('让位认领 trace 记录完整参数：超过 160 字符也不截断', () => {
  const pickup = run({ kind: 'claim-reflex', name: 'pickup', priority: 10, yieldToModel: true }).state;
  const args = { code: 'y'.repeat(300), note: '尾部标记' };
  const r = reduce(pickup, { kind: 'claim-model', tool: 'RunScript', args }, NOW + 5);
  assert.equal(r.outcome, 'applied');
  assert.equal(r.trace.detail, `model RunScript ${JSON.stringify(args)} ← pickup（让位）`);
});

test('身体忙时再认领：拒绝，不排队、不顶替', () => {
  const busy = model();
  const r = reduce(busy, { kind: 'claim-model', tool: 'goTo', args: {} }, NOW + 5);
  assert.equal(r.outcome, 'rejected');
  assert.equal(r.state, busy);
  assert.deepEqual(r.effects, []);
});

test('反射认领空闲身体', () => {
  const r = run({ kind: 'claim-reflex', name: 'combat', priority: 30 });
  assert.equal(r.outcome, 'applied');
  assert.equal(r.state.body?.by, 'reflex');
});

test('反射抢占可续做的模型动作：存下进度', () => {
  const claimed = reduce(
    model('collectBlock', { type: 'iron_ore' }),
    { kind: 'checkpoint', value: { got: 3 } },
    NOW,
  ).state;
  const r = reduce(claimed, { kind: 'claim-reflex', name: 'combat', priority: 30 }, NOW + 2000);
  assert.equal(r.outcome, 'applied');
  assert.equal(r.state.body?.name, 'combat');
  assert.deepEqual(r.state.pendingResume, {
    tool: 'collectBlock',
    args: { type: 'iron_ore' },
    checkpoint: { got: 3 },
    at: NOW + 2000,
  });
  assert.deepEqual(r.effects, [{ kind: 'cancel-action' }]);
});

test('没上报检查点的可续做动作：重新开始', () => {
  const claimed = model('mineBlock');
  const preempted = reduce(claimed, { kind: 'claim-reflex', name: 'combat', priority: 30 }, NOW + 1).state;
  assert.equal(preempted.pendingResume?.checkpoint, undefined);

  const r = reduce(preempted, { kind: 'reflex-done', name: 'combat' }, NOW + 9);
  assert.deepEqual(r.effects, [{ kind: 'resume', tool: 'mineBlock', args: {} }]);
  assert.match(r.trace.detail, /重新开始/);
});

test('有检查点的动作续做：检查点原样送回去', () => {
  const claimed = reduce(
    model('collectBlock', { type: 'iron_ore' }),
    { kind: 'checkpoint', value: { got: 3 } },
    NOW,
  ).state;
  const preempted = reduce(claimed, { kind: 'claim-reflex', name: 'combat', priority: 30 }, NOW + 1_000).state;
  const r = reduce(preempted, { kind: 'reflex-done', name: 'combat' }, NOW + 8_000);

  assert.equal(r.state.body?.by, 'model');
  assert.equal(r.state.pendingResume, null);
  assert.deepEqual(r.effects, [
    { kind: 'resume', tool: 'collectBlock', args: { type: 'iron_ore' }, checkpoint: { got: 3 } },
  ]);
  assert.match(r.trace.detail, /从检查点续做/);
});

test('不可续做的动作：被抢占后不续做', () => {
  const manual = reduce(
    initialState(),
    { kind: 'claim-model', tool: 'mineTunnel', args: {}, resumable: false },
    NOW,
  ).state;
  const preempted = reduce(manual, { kind: 'claim-reflex', name: 'combat', priority: 30 }, NOW + 1).state;
  assert.equal(preempted.pendingResume, null);
  const done = reduce(preempted, { kind: 'reflex-done', name: 'combat' }, NOW + 2);
  assert.equal(done.state.body, null);
  assert.deepEqual(done.effects, []);
});

test('让位反射（拾取）被模型动作抢占：拿身体、发 cancel-reflex', () => {
  const pickup = run({ kind: 'claim-reflex', name: 'pickup', priority: 10, yieldToModel: true }).state;
  const r = reduce(pickup, { kind: 'claim-model', tool: 'mineBlock', args: { x: 1 } }, NOW + 5);
  assert.equal(r.outcome, 'applied');
  assert.equal(r.state.body?.by, 'model');
  assert.equal(r.state.body?.name, 'mineBlock');
  assert.deepEqual(r.effects, [{ kind: 'cancel-reflex' }]);
});

test('不让位的反射仍然拒模型动作（战斗/进食）', () => {
  const combat = run({ kind: 'claim-reflex', name: 'combat', priority: 30 }).state;
  const r = reduce(combat, { kind: 'claim-model', tool: 'mineBlock', args: {} }, NOW + 5);
  assert.equal(r.outcome, 'rejected');
  assert.equal(r.state.body?.name, 'combat');
});

test('有等着续做的模型动作时不让位（否则它永远等不到续做）', () => {
  const goto = model('goTo');
  const pickup = reduce(
    goto,
    { kind: 'claim-reflex', name: 'pickup', priority: 10, yieldToModel: true },
    NOW + 1,
  ).state;
  assert.notEqual(pickup.pendingResume, null);
  const r = reduce(pickup, { kind: 'claim-model', tool: 'mineBlock', args: {} }, NOW + 2);
  assert.equal(r.outcome, 'rejected');
  assert.equal(r.state.body?.name, 'pickup');
});

test('反射抢反射：优先级高的能抢，低的被拒', () => {
  const combat = run({ kind: 'claim-reflex', name: 'combat', priority: 30 }).state;
  const landing = reduce(combat, { kind: 'claim-reflex', name: 'landing_water', priority: 100 }, NOW + 1);
  assert.equal(landing.outcome, 'applied');
  assert.equal(landing.state.body?.name, 'landing_water');

  const low = reduce(landing.state, { kind: 'claim-reflex', name: 'combat', priority: 30 }, NOW + 2);
  assert.equal(low.outcome, 'rejected');
  assert.equal(low.state.body?.name, 'landing_water');
});

test('不可中断的反射抢不动', () => {
  const landing = run({ kind: 'claim-reflex', name: 'landing_water', priority: 100, interruptible: false }).state;
  const r = reduce(landing, { kind: 'claim-reflex', name: 'drowning', priority: 90 }, NOW + 1);
  assert.equal(r.outcome, 'rejected');
  assert.equal(r.state.body?.name, 'landing_water');
});

test('Stop：作废代次、清续做、打断动作', () => {
  const claimed = reduce(model(), { kind: 'claim-reflex', name: 'combat', priority: 30 }, NOW).state;
  const r = reduce(claimed, { kind: 'stop' }, NOW + 1);
  assert.equal(r.state.epoch, claimed.epoch + 1);
  assert.equal(r.state.body, null);
  assert.equal(r.state.pendingResume, null);
  assert.deepEqual(
    r.effects.map((effect) => effect.kind),
    ['cancel-action', 'resolve-tool'],
  );
});

test('过期的动作结果被丢弃，不改状态', () => {
  const claimed = model();
  const stale = reduce(claimed, { kind: 'action-done', epoch: claimed.epoch - 1 }, NOW + 1);
  assert.equal(stale.outcome, 'rejected');
  assert.equal(stale.state.body?.name, 'mineBlock');

  const ok = reduce(claimed, { kind: 'action-done', epoch: claimed.epoch }, NOW + 1);
  assert.equal(ok.outcome, 'applied');
  assert.equal(ok.state.body, null);
});

test('检查点只写在模型动作上', () => {
  const claimed = model();
  const r = reduce(claimed, { kind: 'checkpoint', value: { got: 1 } }, NOW + 1);
  assert.equal(r.outcome, 'applied');
  assert.deepEqual(r.state.body?.checkpoint, { got: 1 });

  const ignored = reduce(initialState(), { kind: 'checkpoint', value: 1 }, NOW);
  assert.equal(ignored.outcome, 'rejected');
});

test('describe 一行能读', () => {
  const claimed = model();
  assert.equal(describeState(claimed, NOW + 3200), 'body=model:mineBlock(3.2s) epoch=0');

  const reflex = run({ kind: 'claim-reflex', name: 'landing_water', priority: 100 }).state;
  assert.equal(describeState(reflex, NOW + 500), 'body=reflex:landing_water(0.5s, prio 100) epoch=0');
});

test('可挂起动作被反射抢占：发 suspend-action，挂起标记与覆盖随 pendingResume 保留', () => {
  const claimed = reduce(
    initialState(),
    { kind: 'claim-model', tool: 'RunScript', args: { code: 'x' }, resumable: true, suspendable: true },
    NOW,
  ).state;
  const overridden = reduce(claimed, { kind: 'overrides', names: ['combat', 'combat', 'flee'] }, NOW + 1);
  assert.equal(overridden.outcome, 'applied');
  assert.deepEqual(overridden.state.body?.overrides, ['combat', 'flee']);

  const preempted = reduce(overridden.state, { kind: 'claim-reflex', name: 'combat', priority: 30 }, NOW + 2);
  assert.equal(preempted.outcome, 'applied');
  assert.deepEqual(preempted.effects, [{ kind: 'suspend-action' }]);
  assert.equal(preempted.state.pendingResume?.suspendable, true);
  assert.deepEqual(preempted.state.pendingResume?.overrides, ['combat', 'flee']);

  const resumed = reduce(preempted.state, { kind: 'reflex-done', name: 'combat' }, NOW + 3);
  assert.equal(resumed.state.body?.by, 'model');
  assert.equal(resumed.state.body?.suspendable, true);
  assert.deepEqual(resumed.state.body?.overrides, ['combat', 'flee']);
  assert.deepEqual(resumed.effects, [{ kind: 'resume', tool: 'RunScript', args: { code: 'x' } }]);
});

test('覆盖只写在模型动作上：空闲或被反射占用时拒绝', () => {
  const idle = reduce(initialState(), { kind: 'overrides', names: ['combat'] }, NOW);
  assert.equal(idle.outcome, 'rejected');
  assert.equal(idle.state.body, null);

  const reflex = reduce(initialState(), { kind: 'claim-reflex', name: 'flee', priority: 35 }, NOW).state;
  const rejected = reduce(reflex, { kind: 'overrides', names: ['combat'] }, NOW + 1);
  assert.equal(rejected.outcome, 'rejected');
  assert.equal(rejected.state.body?.overrides, undefined);
});

test('Stop 清掉模型动作上的覆盖声明', () => {
  const claimed = reduce(
    initialState(),
    { kind: 'claim-model', tool: 'RunScript', args: {}, resumable: true, suspendable: true },
    NOW,
  ).state;
  const overridden = reduce(claimed, { kind: 'overrides', names: ['eat'] }, NOW + 1).state;
  const stopped = reduce(overridden, { kind: 'stop' }, NOW + 2);
  assert.equal(stopped.state.body, null);
  assert.equal(stopped.state.pendingResume, null);
});
