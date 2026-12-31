/** 安全撤退的导航适配层：精确目标、停稳确认与错误透传。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { GoalBlock, PathEvent } from 'baritone-mf';
import { createRetreatWalker } from '../src/body/retreat_walker.ts';
import { navigatorFor } from '../src/body/navigator.ts';
import { runSafeRetreat, type RetreatObservation } from '../src/body/retreat.ts';
import { createFakeNavigatorFixture } from './navigator_fake.ts';

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test('寻路适配：使用 GoalBlock 精确节点而不是 GoalNear', async () => {
  const f = createFakeNavigatorFixture();
  const walker = createRetreatWalker(f.bot);
  const walking = walker.gotoExact({ x: -8, y: 63, z: 4 });
  assert.equal(f.customGoalProcess.setGoalAndPathCalls.length, 1);
  const goal = f.customGoalProcess.setGoalAndPathCalls[0]!;
  assert.ok(goal instanceof GoalBlock);
  assert.deepEqual(goal.toJSON(), { type: 'GoalBlock', x: -8, y: 63, z: 4 });
  f.bot.entity.position = { x: -7.5, y: 63, z: 4.5 };
  f.gameEventHandler.emitPathEvent(PathEvent.AT_GOAL);
  await walking;
});

test('寻路适配：NoPath 原样透传（名称保持 NoPath），引擎不可用/液体守卫错误如实透传', async () => {
  // 证明无路 → NoPath（retreat 按 error.name === 'NoPath' 分类）
  {
    const f = createFakeNavigatorFixture();
    const walker = createRetreatWalker(f.bot);
    const walking = walker.gotoExact({ x: 5, y: 64, z: 0 });
    f.pathingBehavior.current = {};
    f.pathingBehavior.lastFailureReason = 'exhausted';
    f.pathingBehavior.calcFailed = true;
    f.gameEventHandler.emitPathEvent(PathEvent.CALC_FAILED);
    await assert.rejects(walking, (error: any) => {
      assert.equal(error.name, 'NoPath');
      assert.match(error.message, /NoPath/);
      return true;
    });
  }

  // 没有 baritone：引擎不可用如实报 NavigationUnavailable，不冒充 NoPath
  {
    const walker = createRetreatWalker({});
    await assert.rejects(
      () => walker.gotoExact({ x: 0, y: 64, z: 0 }),
      (error: any) => error.name === 'NavigationUnavailable' && error.name !== 'NoPath',
    );
    await walker.stop(100); // 没有寻路器时 stop 安全返回
  }

  // 目标落在液体：Navigator 入口守卫拒绝，不启动寻路
  {
    const f = createFakeNavigatorFixture();
    f.setBlock(3, 64, 2, 'water');
    const walker = createRetreatWalker(f.bot);
    await assert.rejects(() => walker.gotoExact({ x: 3, y: 64, z: 2 }), /拒绝寻路：目标 \(3, 64, 2\) 是液体/);
    assert.equal(f.customGoalProcess.setGoalAndPathCalls.length, 0);
  }
});

test('寻路适配：stop 先停手并等到 settle 确认停稳后才 resolve，幂等', async () => {
  const f = createFakeNavigatorFixture();
  f.pathingBehavior.current = {};
  f.controlState.forward = true;
  f.pathingBehavior.forceCancelLeavesMoving = true;
  const walker = createRetreatWalker(f.bot);

  let resolved = false;
  const stopping = walker.stop(500).then(() => {
    resolved = true;
  });
  await delay(1);
  assert.ok(f.pathingBehavior.forceCancelCalls >= 1, 'stop 先请求引擎立即停手');
  assert.ok(f.inputOverrideHandler.clearAllKeysCalls >= 1, 'stop 清空输入');
  assert.equal(f.controlState.forward, false);
  assert.equal(f.customGoalProcess.isActive(), false);
  assert.equal(f.pathingBehavior.goal, null);
  assert.equal(resolved, false, 'settle 未确认停稳前不能 resolve');

  f.pathingBehavior.current = null;
  await stopping;
  assert.equal(resolved, true);

  await walker.stop(500); // 已停稳后再次 stop 仍立即成功（幂等）
  assert.ok(f.pathingBehavior.forceCancelCalls >= 2);
});

test('寻路适配：stop 未在显式时限内停稳时抛“寻路器停止未确认…”，不继续下一目标', async () => {
  const f = createFakeNavigatorFixture();
  f.pathingBehavior.current = {};
  f.controlState.forward = true;
  f.pathingBehavior.forceCancelLeavesMoving = true;
  const walker = createRetreatWalker(f.bot);
  await assert.rejects(
    () => walker.stop(20),
    (error: any) => error.message === '寻路器停止未确认：旧路径尚未停稳，不能继续设置下一目标',
  );
  assert.ok(f.pathingBehavior.forceCancelCalls >= 1);
  assert.ok(f.inputOverrideHandler.clearAllKeysCalls >= 1);
  assert.equal(f.controlState.forward, false);
  assert.equal(f.customGoalProcess.isActive(), false);
  assert.equal(f.pathingBehavior.goal, null);
  assert.notEqual(f.pathingBehavior.current, null, '残留路径未清，如实按未确认收口');
});

test('寻路适配：stop 的停稳时限只取调用方显式传入值（无隐藏默认）', async () => {
  const f = createFakeNavigatorFixture();
  const nav = navigatorFor(f.bot);
  const seen: number[] = [];
  const originalSettle = nav.settle.bind(nav);
  nav.settle = async (timeoutMs: number): Promise<boolean> => {
    seen.push(timeoutMs);
    return true;
  };
  try {
    const walker = createRetreatWalker(f.bot);
    await walker.stop(6000);
    await walker.stop(1234);
    assert.deepEqual(seen, [6000, 1234], 'stop 直接使用调用方传入的当前 walkTimeoutMs');
  } finally {
    nav.settle = originalSettle;
  }
});

test('寻路适配：停稳未确认时撤退终态退出，绝不设置下一候选目标', async () => {
  const f = createFakeNavigatorFixture({ position: { x: 0.5, y: 64, z: 0.5 } });
  const goals: GoalBlock[] = [];
  const observations: RetreatObservation[] = [];
  f.bot.blockAt = (pos: { x: number; y: number; z: number }) => ({
    name: pos.y <= 63 ? 'stone' : 'air',
    boundingBox: pos.y <= 63 ? 'block' : 'empty',
  });
  f.pathingBehavior.forceCancelLeavesMoving = true;
  f.customGoalProcess.setGoalAndPath = (goal: any) => {
    f.customGoalProcess.setGoalAndPathCalls.push(goal);
    if (goal == null) return;
    if (goal instanceof GoalBlock) goals.push(goal);
    f.pathingBehavior.current = {};
    f.bot.entity.position = { x: goal.x + 0.5, y: goal.y, z: goal.z + 0.5 };
    f.gameEventHandler.emitPathEvent(PathEvent.AT_GOAL);
  };
  const walker = createRetreatWalker(f.bot);
  const outcome = await runSafeRetreat(
    {
      selfPosition: () => ({ ...f.bot.entity.position }),
      hostiles: () => [{ name: 'zombie', position: { x: 10.5, y: 64, z: 0.5 } }],
      blockAt: (x, y, z) => f.bot.blockAt({ x, y, z }),
      walker,
      observe: (observation) => observations.push(observation),
    },
    new AbortController().signal,
    { bearings: 4, distances: [12], walkTimeoutMs: 20 },
  );
  assert.equal(outcome, 'no-way');
  assert.equal(goals.length, 1, '停稳未确认后不得尝试下一候选节点');
  const walks = observations.filter((o): o is Extract<RetreatObservation, { event: 'walk' }> => o.event === 'walk');
  assert.equal(walks.length, 1);
  assert.equal(walks[0]?.failure, 'stop-failed');
  assert.match(walks[0]?.error ?? '', /寻路器停止未确认：旧路径尚未停稳/);
});
