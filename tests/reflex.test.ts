/** 反射选择：优先级、抢占与让位；夹具只用真实反射表里存在的成员。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { assertUniquePriorities, selectReflex } from '../src/core/reflex.ts';
import type { ReflexSpec } from '../src/core/reflex.ts';
import type { EventPhase } from '../src/core/events.ts';
import { MLG_REFLEX, FLEE_REFLEX, COMBAT_REFLEX } from '../src/body/reflexes.ts';

const SPECS: readonly ReflexSpec[] = [
  { name: MLG_REFLEX, priority: 40, interruptible: false, types: ['mlg', 'combat'] },
  { name: FLEE_REFLEX, priority: 35, interruptible: true, types: ['flee', 'combat'] },
  { name: COMBAT_REFLEX, priority: 30, interruptible: true, types: ['combat'] },
];

const ev = (type: string, phase: EventPhase = 'enter'): { type: string; phase: EventPhase } => ({ type, phase });

test('同一事件类型：优先级高的赢', () => {
  const verdict = selectReflex(SPECS, ev('combat'), null);
  assert.equal(verdict.kind, 'run');
  if (verdict.kind === 'run') assert.equal(verdict.spec.name, MLG_REFLEX);
});

test('只有 enter 触发反射：exit 与 point 一律不触发', () => {
  assert.equal(selectReflex(SPECS, ev('combat', 'exit'), null).kind, 'ignore');
  assert.equal(selectReflex(SPECS, ev('combat', 'point'), null).kind, 'ignore');
  assert.equal(selectReflex(SPECS, ev('mlg', 'exit'), null).kind, 'ignore');
});

test('没有反射接这个类型：ignore', () => {
  assert.equal(selectReflex(SPECS, ev('player.chat'), null).kind, 'ignore');
});

test('当前反射优先级更高：blocked（武装了但这次跑不了）', () => {
  const same = selectReflex(SPECS, ev('mlg'), { name: MLG_REFLEX, priority: 40 });
  assert.equal(same.kind, 'blocked'); // 选中的还是落地水自己 → 已在跑
  if (same.kind === 'blocked') assert.equal(same.spec.name, MLG_REFLEX);
  const lower = selectReflex(SPECS, ev('flee'), { name: MLG_REFLEX, priority: 40 });
  assert.equal(lower.kind, 'blocked'); // 逃跑(35) 让给落地水(40)
  if (lower.kind === 'blocked') {
    assert.equal(lower.spec.name, FLEE_REFLEX);
    assert.match(lower.reason, /让给/);
  }
});

test('当前反射优先级更低：允许尝试抢占', () => {
  const verdict = selectReflex(SPECS, ev('mlg'), { name: COMBAT_REFLEX, priority: 30 });
  assert.equal(verdict.kind, 'run');
  if (verdict.kind === 'run') assert.equal(verdict.spec.name, MLG_REFLEX);
});

test('优先级必须唯一', () => {
  assert.doesNotThrow(() => assertUniquePriorities(SPECS));
  assert.throws(
    () => assertUniquePriorities([...SPECS, { name: 'dup', priority: 30, interruptible: true, types: ['x'] }]),
    /优先级重复/,
  );
});

test('名字也必须唯一（reflex-done 只按名字匹配）', () => {
  assert.throws(
    () => assertUniquePriorities([...SPECS, { name: COMBAT_REFLEX, priority: 10, interruptible: true, types: ['x'] }]),
    /名字重复/,
  );
});
