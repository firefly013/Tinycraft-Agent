/** 反射选择：优先级、抢占与让位；夹具只用真实反射表里存在的成员。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { assertUniquePriorities, selectReflex } from '../src/core/reflex.ts';
import type { ReflexSpec } from '../src/core/reflex.ts';
import type { EventPhase } from '../src/core/events.ts';
import {
  MLG_REFLEX,
  FLEE_REFLEX,
  COMBAT_REFLEX,
  EAT_REFLEX,
  HUNT_REFLEX,
  PICKUP_REFLEX,
  REFLEXES,
} from '../src/body/reflexes.ts';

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

test('真实反射表：优先级顺序 mlg(40) > flee(35) > combat(30) > eat(20) > hunt(15) > pickup(10)，且唯一', () => {
  assert.deepEqual(
    [...REFLEXES].sort((a, b) => b.priority - a.priority).map((reflex) => reflex.name),
    [MLG_REFLEX, FLEE_REFLEX, COMBAT_REFLEX, EAT_REFLEX, HUNT_REFLEX, PICKUP_REFLEX],
  );
  const byName = new Map(REFLEXES.map((reflex) => [reflex.name, reflex]));
  assert.equal(byName.get(HUNT_REFLEX)?.priority, 15);
  assert.equal(byName.get(HUNT_REFLEX)?.interruptible, true, '狩猎可被更高优先级打断');
  assert.equal(byName.get(HUNT_REFLEX)?.overridable, true, '狩猎可被脚本声明负责');
  assert.deepEqual([...(byName.get(HUNT_REFLEX)?.types ?? [])], ['hunt']);
  assert.equal(byName.get(HUNT_REFLEX)?.yieldToModel, undefined, '只有拾取让位模型，狩猎不让位');
  assert.doesNotThrow(() => assertUniquePriorities(REFLEXES), '真实反射表优先级与名字必须唯一');
});

test('真实反射表仲裁：eat/combat/flee 都能抢占正在跑的 hunt，hunt 抢不动它们', () => {
  const hunting = { name: HUNT_REFLEX, priority: 15 };
  for (const [type, expected] of [
    ['flee', FLEE_REFLEX],
    ['combat', COMBAT_REFLEX],
    ['eat', EAT_REFLEX],
  ] as const) {
    const verdict = selectReflex(REFLEXES, ev(type), hunting);
    assert.equal(verdict.kind, 'run', `${type} 应能抢占 hunt`);
    if (verdict.kind === 'run') assert.equal(verdict.spec.name, expected);
  }
  const huntingOverEat = selectReflex(REFLEXES, ev('hunt'), { name: EAT_REFLEX, priority: 20 });
  assert.equal(huntingOverEat.kind, 'blocked', 'hunt(15) 让给 eat(20)');
  if (huntingOverEat.kind === 'blocked') assert.match(huntingOverEat.reason, /让给/);
});
