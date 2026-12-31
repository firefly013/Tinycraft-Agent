/** 寻路适配层：假 baritone 驱动的 goto/stop/settle/配置档/只读 hunt 预检测试。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { GoalBlock, GoalNear, GoalPlaceBlock, PathEvent, Settings } from 'baritone-mf';
import { isBoundedTimeout, type ActionContext, type GuardNote } from '../src/shared/body.ts';
import { attachNavigator, navTargets, navigatorFor, type NavTarget, type Navigator } from '../src/body/navigator.ts';
import {
  createDeferredPreflight,
  createFakeNavigatorFixture,
  type FakeNavigatorFixture,
  type PreflightOutcomeInput,
} from './navigator_fake.ts';

function makeContext(signal: AbortSignal = new AbortController().signal): ActionContext {
  return { signal, checkpoint: () => {} };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function isPending(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let settled = false;
  void promise.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  await delay(ms);
  return !settled;
}

function successOutcome(positions: number[][], reachedGoal = true): PreflightOutcomeInput {
  return {
    status: 'success',
    positions: positions.map((p) => [p[0]!, p[1]!, p[2]!] as [number, number, number]),
    reachedGoal,
  };
}

/** 启动一个 goto 并返回句柄；不自动消费 rejection（调用方必须 await/assert.rejects）。 */
function startGoto(
  nav: Navigator,
  target: NavTarget,
  opts?: { timeoutMs?: number; timeoutText?: string; allowLiquidWaypoint?: boolean },
): { controller: AbortController; context: ActionContext; promise: Promise<void> } {
  const controller = new AbortController();
  const context = makeContext(controller.signal);
  return { controller, context, promise: nav.goto(target, context, opts) };
}

/** 假 baritone 到达：把实体放到目标位置并触发 AT_GOAL 事件。 */
function arriveAt(fixture: FakeNavigatorFixture, position: { x: number; y: number; z: number }): void {
  fixture.bot.entity.position = position;
  fixture.gameEventHandler.emitPathEvent(PathEvent.AT_GOAL);
}

test('navTargets 构造结构化目标：near 默认 0，place 默认 3', () => {
  assert.deepEqual(navTargets.near(1, 2, 3), { kind: 'near', x: 1, y: 2, z: 3, range: 0 });
  assert.deepEqual(navTargets.near(1, 2, 3, 1.5), { kind: 'near', x: 1, y: 2, z: 3, range: 1.5 });
  assert.deepEqual(navTargets.block(1, 2, 3), { kind: 'block', x: 1, y: 2, z: 3 });
  assert.deepEqual(navTargets.place(1, 2, 3), { kind: 'place', x: 1, y: 2, z: 3, range: 3 });
  assert.deepEqual(navTargets.place(1, 2, 3, 2.25), { kind: 'place', x: 1, y: 2, z: 3, range: 2.25 });
});

test('goto 把 near/block/place 映射为 baritone Goal（坐标取整对齐旧语义）并成功到达停手', async () => {
  // near
  {
    const f = createFakeNavigatorFixture();
    const nav = navigatorFor(f.bot);
    assert.equal(nav.available, true);
    const { promise, context } = startGoto(nav, navTargets.near(10.9, 64.2, -3.7, 1.5));
    assert.equal(f.customGoalProcess.setGoalAndPathCalls.length, 1);
    const goal = f.customGoalProcess.setGoalAndPathCalls[0]!;
    assert.ok(goal instanceof GoalNear);
    assert.deepEqual(goal.toJSON(), { type: 'GoalNear', x: 10, y: 64, z: -4, range: 1.5 });
    // goto 自动应用当前 full 配置档
    assert.equal(f.settings.allowBreak.value, true);
    assert.equal(f.settings.allowPlace.value, true);
    assert.equal(f.settings.allowInventory.value, true);
    assert.equal(f.settings.acceptableThrowawayItems.value.length, 28);
    assert.ok(f.settings.acceptableThrowawayItems.value.includes('dirt'));
    assert.equal(f.settings.allowParkour.value, true);
    assert.equal(f.settings.allowSprint.value, true);
    assert.equal(f.settings.allowSwimming.value, true);
    assert.equal(f.settings.waterPathCost.value, 1_000_000);
    assert.ok(!f.settings.blocksToAvoid.value.includes('water'));
    assert.ok(!f.settings.blocksToAvoid.value.includes('flowing_water'));
    assert.ok(f.settings.blocksToAvoid.value.includes('lava'));
    assert.ok(f.settings.blocksToAvoid.value.includes('flowing_lava'));
    assert.ok(f.settings.blocksToAvoid.value.includes('powder_snow'));
    assert.equal(f.settings.maxFallHeightNoWater.value, 3);
    assert.equal(f.settings.allowWaterBucketFall.value, false);
    assert.equal(f.settings.allowPlaceInFluidsSource.value, false);
    assert.equal(f.settings.allowPlaceInFluidsFlow.value, false);
    assert.equal(f.settings.strictLiquidCheck.value, true);
    assert.equal(f.settings.exploreForBlocks.value, false);
    assert.equal(f.settings.avoidUpdatingFallingBlocks.value, true);
    assert.equal(f.settings.pauseMiningForFallingBlocks.value, true);
    arriveAt(f, { x: 10.5, y: 64, z: -3.5 });
    await promise;
    assert.ok(f.pathingBehavior.forceCancelCalls >= 1, '到达后停手清状态');
    assert.equal(f.customGoalProcess.isActive(), false);
    assert.equal(f.pathingBehavior.current, null);
    assert.equal(f.pathingBehavior.goal, null);
    assert.ok(f.inputOverrideHandler.clearAllKeysCalls >= 1);
    assert.equal(f.controlState.forward, false);
    void context;
  }

  // block
  {
    const f = createFakeNavigatorFixture();
    const nav = navigatorFor(f.bot);
    const { promise } = startGoto(nav, navTargets.block(5.9, 64.2, 2.1));
    const goal = f.customGoalProcess.setGoalAndPathCalls[0]!;
    assert.ok(goal instanceof GoalBlock);
    assert.deepEqual(goal.toJSON(), { type: 'GoalBlock', x: 5, y: 64, z: 2 });
    arriveAt(f, { x: 5.5, y: 64, z: 2.5 });
    await promise;
  }

  // place（默认 range 3；走到目标旁可放置站位）
  {
    const f = createFakeNavigatorFixture();
    f.setBlock(2, 63, 0, 'stone');
    const nav = navigatorFor(f.bot);
    const { promise } = startGoto(nav, navTargets.place(2.2, 64.1, 0.4));
    const goal = f.customGoalProcess.setGoalAndPathCalls[0]!;
    assert.ok(goal instanceof GoalPlaceBlock);
    assert.deepEqual(goal.toJSON(), {
      type: 'GoalPlaceBlock',
      x: 2,
      y: 64,
      z: 0,
      range: 3,
      LOS: true,
      faces: ['down', 'up', 'north', 'south', 'west', 'east'],
    });
    // 位置满足可放置站位（距目标 1 格、视线能打到石头顶面）→ AT_GOAL 收口
    arriveAt(f, { x: 1.5, y: 64, z: 0.5 });
    await promise;
  }
});

test('goto 已在目标内时不发起寻路直接成功', async () => {
  const f = createFakeNavigatorFixture({ position: { x: 4.5, y: 64, z: 0.5 } });
  const nav = navigatorFor(f.bot);
  await nav.goto(navTargets.block(4, 64, 0), makeContext(), { timeoutMs: 1000 });
  assert.equal(f.customGoalProcess.setGoalAndPathCalls.length, 0);
  assert.equal(f.pathingBehavior.forceCancelCalls, 0);
});

test('available/ensureReady 在无 baritone、pathWorker 未初始化或维度未知时 fail-closed', async () => {
  // 没有 baritone：不回退 pathfinder
  const noBaritone = {
    entity: { position: { x: 0.5, y: 64, z: 0.5 } },
    game: { dimension: 'minecraft:overworld' },
  };
  const nav0 = navigatorFor(noBaritone);
  assert.equal(nav0.available, false);
  assert.equal(nav0.ensureReady(), false);
  await assert.rejects(() => nav0.goto(navTargets.near(1, 64, 0), makeContext()), /寻路不可用/);
  assert.deepEqual(await nav0.planHuntPath({ x: 1, y: 64, z: 1 }), { status: 'cancelled', path: [] });
  nav0.stop(); // null 安全
  assert.equal(await nav0.settle(10), true);

  // baritone 已注入但 world/pathWorker 未初始化
  const f = createFakeNavigatorFixture({ ready: false });
  const nav = navigatorFor(f.bot);
  assert.equal(nav.available, false);
  assert.equal(nav.ensureReady(), false);
  assert.equal(nav.ensureReady('full'), false);
  await assert.rejects(() => nav.goto(navTargets.near(1, 64, 0), makeContext()), /寻路不可用/);
  assert.equal(f.customGoalProcess.setGoalAndPathCalls.length, 0);

  // world 初始化完成（handleWorldChanged 后 pathWorker 非空）→ 可用
  f.baritone.pathWorker = {};
  assert.equal(nav.available, true);
  assert.equal(nav.ensureReady(), true);

  // 维度未就绪 → 不可用；维度恢复 → 可用
  f.bot.game.dimension = '';
  assert.equal(nav.available, false);
  assert.equal(nav.ensureReady(), false);
  f.bot.game.dimension = 'minecraft:the_nether';
  assert.equal(nav.available, true);
  assert.equal(nav.ensureReady(), true);

  // 未就绪不算粘滞失败：配置失败前恢复后仍可正常寻路
  const f2 = createFakeNavigatorFixture({ ready: false });
  const nav2 = navigatorFor(f2.bot);
  assert.equal(nav2.ensureReady(), false);
  f2.baritone.pathWorker = {};
  const { promise } = startGoto(nav2, navTargets.block(3, 64, 0));
  assert.equal(f2.customGoalProcess.setGoalAndPathCalls.length, 1);
  arriveAt(f2, { x: 3.5, y: 64, z: 0.5 });
  await promise;
});

test('ensureReady 应用 full/hunt 配置档并幂等切换，省略参数沿用当前模式', () => {
  const f = createFakeNavigatorFixture();
  const nav = attachNavigator(f.bot, { mode: 'hunt' });
  assert.equal(nav.movementMode(), 'hunt', 'attachNavigator 的初始模式生效');
  assert.equal(nav.ensureReady(), true);
  assert.equal(nav.movementMode(), 'hunt');
  assert.equal(f.settings.allowBreak.value, false);
  assert.equal(f.settings.allowPlace.value, false);
  assert.equal(f.settings.allowInventory.value, false);
  assert.deepEqual(f.settings.acceptableThrowawayItems.value, []);
  assert.equal(f.settings.allowSwimming.value, false);
  assert.equal(f.settings.allowParkour.value, true);
  assert.equal(f.settings.allowSprint.value, true);
  assert.equal(f.settings.waterPathCost.value, 0);
  assert.ok(f.settings.blocksToAvoid.value.includes('water'));
  assert.ok(f.settings.blocksToAvoid.value.includes('flowing_water'));
  assert.ok(f.settings.blocksToAvoid.value.includes('lava'));
  assert.equal(f.settings.maxFallHeightNoWater.value, 3);
  assert.equal(f.settings.allowWaterBucketFall.value, false);
  assert.equal(f.settings.strictLiquidCheck.value, true);
  assert.equal(f.settings.exploreForBlocks.value, false);

  // 同模式幂等：不再重复注册监听/重复写设置
  assert.equal(nav.ensureReady(), true);
  assert.equal(nav.ensureReady('hunt'), true);
  assert.equal(f.gameEventHandler.registerCalls, 1);
  assert.equal(nav.movementMode(), 'hunt');

  // 切回 full
  assert.equal(nav.ensureReady('full'), true);
  assert.equal(nav.movementMode(), 'full');
  assert.equal(f.settings.allowBreak.value, true);
  assert.equal(f.settings.allowPlace.value, true);
  assert.equal(f.settings.allowInventory.value, true);
  assert.equal(f.settings.acceptableThrowawayItems.value.length, 28);
  assert.equal(f.settings.allowSwimming.value, true);
  assert.equal(f.settings.waterPathCost.value, 1_000_000);
  assert.ok(!f.settings.blocksToAvoid.value.includes('water'));
  assert.ok(!f.settings.blocksToAvoid.value.includes('flowing_water'));
  assert.equal(nav.ensureReady(), true);
  assert.equal(f.gameEventHandler.registerCalls, 1);
  assert.equal(nav.movementMode(), 'full');
});

test('ensureReady 配置应用失败进入粘滞不可用：available=false、goto 拒绝、不退回宽松默认', async () => {
  const f = createFakeNavigatorFixture();
  const nav = navigatorFor(f.bot);
  assert.equal(nav.ensureReady('full'), true);
  f.baritone.settings = () => ({ allowBreak: { value: true } }); // 缺少其余字段
  assert.equal(nav.ensureReady('hunt'), false);
  assert.equal(nav.available, false);
  assert.equal(nav.ensureReady('full'), false, '失败后粘滞，不重装旧配置');
  assert.equal(nav.ensureReady(), false);
  await assert.rejects(() => nav.goto(navTargets.near(1, 64, 0), makeContext()), /寻路不可用/);
  assert.equal(f.customGoalProcess.setGoalAndPathCalls.length, 0);
  assert.deepEqual(await nav.planHuntPath({ x: 1, y: 64, z: 1 }), { status: 'cancelled', path: [] });
  assert.equal(f.preflightCalls.length, 0);

  const f2 = createFakeNavigatorFixture();
  f2.baritone.settings = () => {
    throw new Error('settings broke');
  };
  const nav2 = navigatorFor(f2.bot);
  assert.equal(nav2.ensureReady(), false);
  assert.equal(nav2.available, false);
  await assert.rejects(
    () => nav2.goto(navTargets.near(1, 64, 0), makeContext()),
    (error: any) => /寻路不可用/.test(error.message) && /settings broke/.test(error.message),
  );
});

test('world 变化/重连后仍可用：baritone 实例更换时重新应用配置并只在新实例注册一次监听', async () => {
  const f1 = createFakeNavigatorFixture();
  const nav = navigatorFor(f1.bot);
  assert.equal(nav.ensureReady('full'), true);
  // world 变化：handleWorldChanged 创建新 pathWorker
  f1.baritone.pathWorker = {};
  assert.equal(nav.available, true);
  assert.equal(nav.ensureReady(), true);

  // 模拟同一 bot 上 baritone 实例重建（新插件实例）
  const f2 = createFakeNavigatorFixture();
  f2.bot.entity.position = f1.bot.entity.position;
  f1.bot.baritone = f2.baritone;
  assert.equal(nav.available, true);
  assert.equal(nav.ensureReady(), true, '新实例重新应用 full 配置');
  assert.equal(f2.settings.allowBreak.value, true);
  assert.equal(f2.settings.waterPathCost.value, 1_000_000);
  assert.equal(f2.gameEventHandler.registerCalls, 1);
  assert.equal(f1.gameEventHandler.registerCalls, 1);
  const { promise } = startGoto(nav, navTargets.block(5, 64, 0));
  assert.equal(f2.customGoalProcess.setGoalAndPathCalls.length, 1);
  arriveAt(f2, { x: 5.5, y: 64, z: 0.5 });
  await promise;
});

test('每个 bot 只注册一次 PathEvent 监听器，多次调用不重复注册不泄漏', async () => {
  const f = createFakeNavigatorFixture();
  const nav = navigatorFor(f.bot);
  assert.equal(attachNavigator(f.bot), nav);
  assert.equal(navigatorFor(f.bot), nav);
  nav.ensureReady('full');
  nav.ensureReady('hunt');
  nav.ensureReady('full');
  const first = startGoto(nav, navTargets.block(2, 64, 0));
  arriveAt(f, { x: 2.5, y: 64, z: 0.5 });
  await first.promise;
  const second = startGoto(nav, navTargets.block(3, 64, 0));
  arriveAt(f, { x: 3.5, y: 64, z: 0.5 });
  await second.promise;
  assert.equal(f.gameEventHandler.registerCalls, 1);
  assert.equal(f.gameEventHandler.listeners.length, 1);
  // goto 结束后事件仍不越界影响下一条消息
  f.gameEventHandler.emitPathEvent(PathEvent.AT_GOAL);
  assert.equal(f.pathingBehavior.forceCancelCalls, 2, '陈旧的 AT_GOAL 不会触发额外停手');
});

test('goto 证明无路（exhausted）reject NoPath 并停底层与输入', async () => {
  const f = createFakeNavigatorFixture();
  const nav = navigatorFor(f.bot);
  f.controlState.forward = true;
  const { promise } = startGoto(nav, navTargets.near(10, 64, 0));
  f.pathingBehavior.current = {};
  f.pathingBehavior.lastFailureReason = 'exhausted';
  f.pathingBehavior.calcFailed = true;
  f.gameEventHandler.emitPathEvent(PathEvent.CALC_FAILED);
  await assert.rejects(promise, (error: any) => {
    assert.equal(error.name, 'NoPath');
    assert.match(error.message, /NoPath/);
    return true;
  });
  assert.ok(f.pathingBehavior.forceCancelCalls >= 1);
  assert.ok(f.inputOverrideHandler.clearAllKeysCalls >= 1);
  assert.ok(f.inputOverrideHandler.releaseOwnedControlsCalls >= 1);
  assert.equal(f.stopDiggingCalls, 1);
  assert.equal(f.controlState.forward, false);
  assert.equal(f.customGoalProcess.isActive(), false);
  assert.equal(f.pathingBehavior.goal, null);
  assert.equal(f.pathingBehavior.current, null);
});

test('goto CALC_FAILED 失败原因缺失（旧失败）按 NoPath 收口', async () => {
  const f = createFakeNavigatorFixture();
  const nav = navigatorFor(f.bot);
  const { promise } = startGoto(nav, navTargets.block(5, 64, 0));
  f.pathingBehavior.lastFailureReason = null;
  f.pathingBehavior.calcTimedOut = false;
  f.pathingBehavior.calcFailed = true;
  f.gameEventHandler.emitPathEvent(PathEvent.CALC_FAILED);
  await assert.rejects(promise, (error: any) => error.name === 'NoPath');
});

test('goto 搜索超时非终态：增长预算并重发，不冒充无路、不提前停手，之后成功或 exhaustion 才收口', async () => {
  const f = createFakeNavigatorFixture();
  const nav = navigatorFor(f.bot);
  const basePrimary = f.settings.primaryTimeoutMS.value;
  const baseFailure = f.settings.failureTimeoutMS.value;
  const { promise } = startGoto(nav, navTargets.near(10, 64, 0));
  f.pathingBehavior.current = {};
  f.pathingBehavior.lastFailureReason = 'timeout';
  f.pathingBehavior.calcTimedOut = true;
  f.pathingBehavior.calcFailed = false;
  f.pathingBehavior.inProgress = null;
  f.gameEventHandler.emitPathEvent(PathEvent.CALC_FAILED);
  assert.equal(await isPending(promise, 120), true, '搜索超时不结束 goto');
  assert.equal(f.pathingBehavior.forceCancelCalls, 0, '搜索超时不停止重试');
  assert.equal(f.settings.primaryTimeoutMS.value, basePrimary * 2, '搜索预算翻倍');
  assert.equal(f.settings.failureTimeoutMS.value, baseFailure * 2, '失败超时预算翻倍');
  assert.equal(f.customGoalProcess.setGoalAndPathCalls.length, 2, '超时后重发同一目标');

  // 第二次仍超时：继续翻倍，不设隐藏上限
  f.pathingBehavior.lastFailureReason = 'timeout';
  f.pathingBehavior.calcTimedOut = true;
  f.pathingBehavior.calcFailed = false;
  f.gameEventHandler.emitPathEvent(PathEvent.CALC_FAILED);
  assert.equal(await isPending(promise, 70), true, '连续超时仍不结束 goto');
  assert.equal(f.settings.primaryTimeoutMS.value, basePrimary * 4);
  assert.equal(f.settings.failureTimeoutMS.value, baseFailure * 4);
  assert.equal(f.customGoalProcess.setGoalAndPathCalls.length, 3);

  // 这次真正证明无路：不再重发
  f.pathingBehavior.lastFailureReason = 'exhausted';
  f.pathingBehavior.calcTimedOut = false;
  f.pathingBehavior.calcFailed = true;
  f.gameEventHandler.emitPathEvent(PathEvent.CALC_FAILED);
  await assert.rejects(promise, (error: any) => error.name === 'NoPath');
  assert.equal(f.customGoalProcess.setGoalAndPathCalls.length, 3, 'exhausted 不再重发');
  assert.equal(f.settings.primaryTimeoutMS.value, basePrimary, '会话结束后还原搜索预算');
  assert.equal(f.settings.failureTimeoutMS.value, baseFailure, '会话结束后还原失败预算');

  // 超时后继续等待并最终到达 → 成功
  const second = startGoto(nav, navTargets.near(12, 64, 0));
  f.pathingBehavior.lastFailureReason = 'timeout';
  f.pathingBehavior.calcTimedOut = true;
  f.pathingBehavior.calcFailed = false;
  f.gameEventHandler.emitPathEvent(PathEvent.CALC_FAILED);
  assert.equal(await isPending(second.promise, 90), true);
  f.pathingBehavior.lastFailureReason = null;
  f.pathingBehavior.calcTimedOut = false;
  arriveAt(f, { x: 12.5, y: 64, z: 0.5 });
  await second.promise;
  assert.equal(f.settings.primaryTimeoutMS.value, basePrimary);
});

test('goto 外部 timeoutMs 到点以 bounded-timeout 拒绝并停底层；缺省文案与自定义文案', async () => {
  const f = createFakeNavigatorFixture();
  const nav = navigatorFor(f.bot);
  f.controlState.forward = true;
  const custom = startGoto(nav, navTargets.near(10, 64, 0), { timeoutMs: 40, timeoutText: '自定义寻路超时' });
  await assert.rejects(custom.promise, (error: any) => {
    assert.equal(isBoundedTimeout(error), true);
    assert.equal(error.message, '自定义寻路超时');
    return true;
  });
  assert.ok(f.pathingBehavior.forceCancelCalls >= 1);
  assert.ok(f.inputOverrideHandler.clearAllKeysCalls >= 1);
  assert.equal(f.stopDiggingCalls, 1);
  assert.equal(f.controlState.forward, false);
  assert.equal(f.customGoalProcess.isActive(), false);
  assert.equal(f.pathingBehavior.goal, null);
  assert.equal(f.pathingBehavior.current, null);

  const defaultText = startGoto(nav, navTargets.near(11, 64, 0), { timeoutMs: 600 });
  await assert.rejects(defaultText.promise, (error: any) => {
    assert.equal(isBoundedTimeout(error), true);
    assert.equal(error.message, '寻路超时（1 秒）');
    return true;
  });
});

test('goto 搜索超时到调用方 timeoutMs 时只报调用方超时，不停在搜索超时上', async () => {
  const f = createFakeNavigatorFixture();
  const nav = navigatorFor(f.bot);
  const basePrimary = f.settings.primaryTimeoutMS.value;
  const { promise } = startGoto(nav, navTargets.near(10, 64, 0), { timeoutMs: 80, timeoutText: '预算到了' });
  f.pathingBehavior.lastFailureReason = 'timeout';
  f.pathingBehavior.calcTimedOut = true;
  f.gameEventHandler.emitPathEvent(PathEvent.CALC_FAILED);
  assert.equal(f.settings.primaryTimeoutMS.value, basePrimary * 2, '超时仍按会话增长预算');
  await assert.rejects(promise, (error: any) => isBoundedTimeout(error) && error.message === '预算到了');
  assert.ok(f.pathingBehavior.forceCancelCalls >= 1);
  assert.equal(f.settings.primaryTimeoutMS.value, basePrimary, '调用方超时收口后还原搜索预算');
});

test('goto 无 timeoutMs 时不设业务超时：长等待不被打断，直到到达或取消', async () => {
  const f = createFakeNavigatorFixture();
  const nav = navigatorFor(f.bot);
  const { promise } = startGoto(nav, navTargets.near(10, 64, 0));
  assert.equal(await isPending(promise, 260), true);
  arriveAt(f, { x: 10.5, y: 64, z: 0.5 });
  await promise;
});

test('context.signal abort 立即停底层与输入并 reject aborted；已中止信号不启动寻路', async () => {
  const f = createFakeNavigatorFixture();
  const nav = navigatorFor(f.bot);
  f.controlState.forward = true;
  const { promise, controller } = startGoto(nav, navTargets.near(10, 64, 0));
  assert.equal(f.customGoalProcess.setGoalAndPathCalls.length, 1);
  controller.abort();
  await assert.rejects(promise, (error: any) => error.message === 'aborted');
  assert.ok(f.pathingBehavior.forceCancelCalls >= 1);
  assert.ok(f.inputOverrideHandler.clearAllKeysCalls >= 1);
  assert.equal(f.stopDiggingCalls, 1);
  assert.equal(f.controlState.forward, false);
  assert.equal(f.customGoalProcess.isActive(), false);
  assert.equal(f.pathingBehavior.goal, null);

  const preAborted = new AbortController();
  preAborted.abort();
  const callsBefore = f.customGoalProcess.setGoalAndPathCalls.length;
  await assert.rejects(
    () => nav.goto(navTargets.near(11, 64, 0), makeContext(preAborted.signal)),
    (error: any) => error.message === 'aborted',
  );
  assert.equal(f.customGoalProcess.setGoalAndPathCalls.length, callsBefore, '已中止信号不发起寻路');

  // 带 timeoutMs 时取消仍报 aborted（不带 bounded-timeout 标记）
  const withTimeout = startGoto(nav, navTargets.near(12, 64, 0), { timeoutMs: 5000 });
  withTimeout.controller.abort();
  await assert.rejects(
    withTimeout.promise,
    (error: any) => error.message === 'aborted' && isBoundedTimeout(error) === false,
  );
});

test('stop() 取消在飞 goto 为 aborted，幂等且对无 baritone 的 bot 安全', async () => {
  const f = createFakeNavigatorFixture();
  const nav = navigatorFor(f.bot);
  f.controlState.forward = true;
  const { promise } = startGoto(nav, navTargets.near(10, 64, 0));
  nav.stop();
  await assert.rejects(promise, (error: any) => error.message === 'aborted');
  assert.ok(f.pathingBehavior.forceCancelCalls >= 1);
  assert.equal(f.stopDiggingCalls, 1);
  assert.equal(f.controlState.forward, false);
  assert.equal(f.pathingBehavior.goal, null);
  assert.equal(f.pathingBehavior.current, null);
  assert.equal(f.customGoalProcess.isActive(), false);
  const after = {
    force: f.pathingBehavior.forceCancelCalls,
    clear: f.inputOverrideHandler.clearAllKeysCalls,
  };
  nav.stop();
  nav.stop();
  assert.equal(f.pathingBehavior.current, null);
  assert.equal(f.customGoalProcess.isActive(), false);
  assert.ok(f.inputOverrideHandler.clearAllKeysCalls >= after.clear);

  const empty = navigatorFor({});
  empty.stop();
  empty.stop();
});

test('陈旧 CANCELED 不误杀新 goto；非目标 CANCELED 以 aborted 收口', async () => {
  const f = createFakeNavigatorFixture();
  const nav = navigatorFor(f.bot);
  const first = startGoto(nav, navTargets.near(10, 64, 0));
  nav.stop();
  await assert.rejects(first.promise, (error: any) => error.message === 'aborted');

  const second = startGoto(nav, navTargets.near(12, 64, 0));
  assert.equal(f.customGoalProcess.isActive(), true);
  // 模拟上一条 halt 排队的陈旧 CANCELED 在新目标仍活跃时到达
  f.gameEventHandler.emitPathEvent(PathEvent.CANCELED);
  assert.equal(await isPending(second.promise, 70), true, '进程仍持有目标时忽略 CANCELED');
  arriveAt(f, { x: 12.5, y: 64, z: 0.5 });
  await second.promise;

  const third = startGoto(nav, navTargets.near(14, 64, 0));
  f.customGoalProcess.onLostControl();
  f.gameEventHandler.emitPathEvent(PathEvent.CANCELED);
  await assert.rejects(third.promise, (error: any) => error.message === 'aborted');
  assert.ok(f.pathingBehavior.forceCancelCalls >= 3);
  assert.equal(f.customGoalProcess.isActive(), false);
});

test('goto 掉血监测：基线起累计掉 ≥3 点立即停手并带起止血量，<3 不中止', async () => {
  const f = createFakeNavigatorFixture({ health: 20 });
  const nav = navigatorFor(f.bot);
  f.controlState.forward = true;
  const { promise } = startGoto(nav, navTargets.near(10, 64, 0));
  f.bot.health = 18;
  assert.equal(await isPending(promise, 140), true, '掉 2 点不中止');
  f.bot.health = 17;
  await assert.rejects(promise, (error: any) => {
    assert.equal(error.name, 'HealthDrop');
    assert.equal(error.start, 20);
    assert.equal(error.now, 17);
    assert.match(error.message, /去 \(10, 64, 0\) 的路上掉血了（20 → 17）/);
    return true;
  });
  assert.ok(f.pathingBehavior.forceCancelCalls >= 1);
  assert.equal(f.stopDiggingCalls, 1);
  assert.ok(f.inputOverrideHandler.clearAllKeysCalls >= 1);
  assert.equal(f.controlState.forward, false);
  assert.equal(f.pathingBehavior.goal, null);
});

test('goto 起始血量未知时等首次读数作基线，不按满血 20 猜测', async () => {
  const f = createFakeNavigatorFixture({ health: null });
  const nav = navigatorFor(f.bot);
  const { promise } = startGoto(nav, navTargets.near(10, 64, 0));
  // 尚未有任何读数：不因未知血量中止
  await delay(30);
  f.bot.health = 15;
  assert.equal(await isPending(promise, 140), true, '首次读数 15 只作基线');
  f.bot.health = 12;
  await assert.rejects(promise, (error: any) => {
    assert.equal(error.name, 'HealthDrop');
    assert.equal(error.start, 15);
    assert.equal(error.now, 12);
    assert.match(error.message, /15 → 12/);
    return true;
  });

  // 血量一直读不到也不误报掉血
  const f2 = createFakeNavigatorFixture({ health: null });
  const nav2 = navigatorFor(f2.bot);
  const second = startGoto(nav2, navTargets.near(10, 64, 0));
  assert.equal(await isPending(second.promise, 140), true);
  arriveAt(f2, { x: 10.5, y: 64, z: 0.5 });
  await second.promise;
});

test('goto 液体目标守卫：拒绝并记录 goto-liquid；allowLiquidWaypoint 放行；读不到方块不拦', async () => {
  const notes: GuardNote[] = [];
  const f = createFakeNavigatorFixture();
  f.setBlock(5, 64, 0, 'water');
  const nav = attachNavigator(f.bot, { onGuard: (note) => notes.push(note) });
  await assert.rejects(
    () => nav.goto(navTargets.near(5.5, 64.2, 0.5), makeContext()),
    /拒绝寻路：目标 \(5, 64, 0\) 是液体，不主动进水\/岩浆/,
  );
  assert.equal(notes.length, 1);
  assert.equal(notes[0]!.guard, 'goto-liquid');
  assert.match(notes[0]!.detail, /\(5, 64, 0\)/);
  assert.equal(f.customGoalProcess.setGoalAndPathCalls.length, 0);
  assert.equal(f.pathingBehavior.forceCancelCalls, 0);

  // 头部格是液体同样拒绝
  const fHead = createFakeNavigatorFixture();
  fHead.setBlock(5, 65, 0, 'lava');
  const headNotes: GuardNote[] = [];
  const navHead = attachNavigator(fHead.bot, { onGuard: (note) => headNotes.push(note) });
  await assert.rejects(
    () => navHead.goto(navTargets.near(5.5, 64.2, 0.5), makeContext()),
    /拒绝寻路：目标 \(5, 65, 0\) 是液体/,
  );
  assert.match(headNotes[0]!.detail, /\(5, 65, 0\)/);

  // place 目标在水里/上方有水也允许：放置可以取代目标格液体，站位目标不是最终落脚身体格
  const fPlace = createFakeNavigatorFixture();
  fPlace.setBlock(5, 64, 6, 'water');
  fPlace.setBlock(5, 65, 6, 'water');
  fPlace.setBlock(5, 63, 6, 'stone');
  const placeNav = navigatorFor(fPlace.bot);
  const placeGoto = startGoto(placeNav, navTargets.place(5.2, 64.9, 6.2));
  assert.equal(fPlace.customGoalProcess.setGoalAndPathCalls.length, 1, 'place 目标不因水被入口拦截');
  arriveAt(fPlace, { x: 4.5, y: 64, z: 6.5 });
  await placeGoto.promise;
  assert.equal(fPlace.customGoalProcess.isActive(), false);

  // allowLiquidWaypoint 放行
  const fAllow = createFakeNavigatorFixture();
  fAllow.setBlock(5, 64, 0, 'water');
  const allowNotes: GuardNote[] = [];
  const navAllow = attachNavigator(fAllow.bot, { onGuard: (note) => allowNotes.push(note) });
  const allowed = startGoto(navAllow, navTargets.near(5.5, 64.2, 0.5), { allowLiquidWaypoint: true });
  assert.equal(fAllow.customGoalProcess.setGoalAndPathCalls.length, 1);
  arriveAt(fAllow, { x: 5.5, y: 64, z: 0.5 });
  await allowed.promise;
  assert.equal(allowNotes.length, 0);

  // 完全没有 blockAt 的测试假 bot：入口与到达都无法复核，保留旧语义放行（生产 mineflayer 总有 blockAt）。
  {
    const fUnknown = createFakeNavigatorFixture();
    delete fUnknown.bot.blockAt;
    const unknownNotes: GuardNote[] = [];
    const navUnknown = attachNavigator(fUnknown.bot, { onGuard: (note) => unknownNotes.push(note) });
    const pending = startGoto(navUnknown, navTargets.near(2, 64, 0));
    assert.equal(fUnknown.customGoalProcess.setGoalAndPathCalls.length, 1);
    arriveAt(fUnknown, { x: 2.5, y: 64, z: 0.5 });
    await pending.promise;
    assert.equal(unknownNotes.length, 0);
  }
  // 有 blockAt 但读不到目标（返回 null / 抛错）：入口不按液体拦，但到达收口前无法确认目标格 → 不能断言成功。
  for (const blockAt of [
    () => null,
    () => {
      throw new Error('unloaded');
    },
  ]) {
    const fUnknown = createFakeNavigatorFixture();
    fUnknown.bot.blockAt = blockAt;
    const unknownNotes: GuardNote[] = [];
    const navUnknown = attachNavigator(fUnknown.bot, { onGuard: (note) => unknownNotes.push(note) });
    const pending = startGoto(navUnknown, navTargets.near(2, 64, 0));
    assert.equal(fUnknown.customGoalProcess.setGoalAndPathCalls.length, 1, '入口未知不拦、先启动寻路');
    arriveAt(fUnknown, { x: 2.5, y: 64, z: 0.5 });
    await assert.rejects(
      pending.promise,
      (error: any) => error.name === 'NavigationError' && /无法确认/.test(error.message),
    );
    assert.equal(unknownNotes.length, 0, '未知不是液体拒绝，不记 goto-liquid');
    assert.ok(fUnknown.pathingBehavior.forceCancelCalls >= 1, '确认失败按停手收口');
  }
});

test('新 goto 覆盖在飞 goto：旧调用以 aborted 收口，新目标继续', async () => {
  const f = createFakeNavigatorFixture();
  const nav = navigatorFor(f.bot);
  const first = startGoto(nav, navTargets.near(10, 64, 0));
  const second = startGoto(nav, navTargets.near(20, 64, 0));
  await assert.rejects(first.promise, (error: any) => error.message === 'aborted');
  assert.equal(f.customGoalProcess.setGoalAndPathCalls.length, 2);
  assert.equal(await isPending(second.promise, 60), true);
  arriveAt(f, { x: 20.5, y: 64, z: 0.5 });
  await second.promise;
});

test('goto 引擎异常明确收口并停手：setGoalAndPath 抛错、baritone 卸载、状态读取抛错', async () => {
  // setGoalAndPath 抛错
  {
    const f = createFakeNavigatorFixture();
    f.customGoalProcess.setGoalAndPath = () => {
      throw new Error('boom');
    };
    const nav = navigatorFor(f.bot);
    await assert.rejects(
      () => nav.goto(navTargets.near(10, 64, 0), makeContext()),
      (error: any) => error.name === 'NavigationError' && /寻路引擎异常：boom/.test(error.message),
    );
    assert.ok(f.pathingBehavior.forceCancelCalls >= 1);
    assert.equal(f.customGoalProcess.isActive(), false);
  }
  // baritone 在等待期间被卸载
  {
    const f = createFakeNavigatorFixture();
    const nav = navigatorFor(f.bot);
    const { promise } = startGoto(nav, navTargets.near(10, 64, 0));
    delete f.bot.baritone;
    await assert.rejects(promise, (error: any) => error.name === 'NavigationError');
  }
  // 状态读取抛错
  {
    const f = createFakeNavigatorFixture();
    const nav = navigatorFor(f.bot);
    const { promise } = startGoto(nav, navTargets.near(10, 64, 0));
    f.pathingBehavior.calcFailedLastTick = () => {
      throw new Error('state broken');
    };
    await assert.rejects(
      promise,
      (error: any) => error.name === 'NavigationError' && /state broken/.test(error.message),
    );
    assert.ok(f.pathingBehavior.forceCancelCalls >= 1);
  }
});

test('settle 在显式 timeoutMs 内停稳返回 true，否则 false；stop 后立即停稳', async () => {
  const f = createFakeNavigatorFixture();
  const nav = navigatorFor(f.bot);
  assert.equal(await nav.settle(100), true, '初始无路径/目标/输入');
  await assert.rejects(() => nav.settle(0), RangeError, '0 是非法参数，即使已停稳也显式拒绝');
  await assert.rejects(() => nav.settle(Number.NaN), RangeError);
  await assert.rejects(() => nav.settle(-5), RangeError);
  await assert.rejects(() => nav.settle('10' as any), RangeError);

  f.pathingBehavior.current = {};
  f.pathingBehavior.goal = new GoalNear(0, 64, 0, 0);
  f.controlState.forward = true;
  assert.equal(await nav.settle(30), false, '路径/目标/输入仍在时超时返回 false');
  nav.stop();
  assert.equal(await nav.settle(1000), true, 'stop 后立即可停稳');
  assert.equal(f.controlState.forward, false);
  assert.equal(f.pathingBehavior.current, null);
  assert.equal(f.pathingBehavior.goal, null);
  assert.equal(f.customGoalProcess.isActive(), false);

  // 输入仍按着时不算停稳
  f.controlState.jump = true;
  assert.equal(await nav.settle(25), false, '输入未清不算停稳');
  f.controlState.jump = false;
  assert.equal(await nav.settle(100), true);

  // 引擎无法停掉残留路径时不能假称停稳
  f.pathingBehavior.forceCancelLeavesMoving = true;
  f.pathingBehavior.current = {};
  f.pathingBehavior.goal = new GoalNear(0, 64, 0, 0);
  nav.stop();
  assert.equal(await nav.settle(30), false, '残留路径未清时超时返回 false');
  f.pathingBehavior.forceCancelLeavesMoving = false;
  f.pathingBehavior.current = null;
  assert.equal(await nav.settle(100), true);
});

test('planHuntPath 用只读预检和 hunt 配置快照：GoalNear(取整,3)，不改 live settings/goal/input', async () => {
  const f = createFakeNavigatorFixture();
  const nav = navigatorFor(f.bot);
  assert.equal(nav.ensureReady('full'), true);
  f.setPreflightQueue([
    successOutcome([
      [0, 64, 0],
      [6, 64, 0],
    ]),
  ]);
  const result = await nav.planHuntPath({ x: 6.4, y: 64.2, z: 0.2 });
  assert.deepEqual(result, {
    status: 'success',
    path: [
      { x: 0, y: 64, z: 0, toBreak: [], toPlace: [] },
      { x: 6, y: 64, z: 0, toBreak: [], toPlace: [] },
    ],
  });
  assert.equal(f.preflightCalls.length, 1);
  const call = f.preflightCalls[0]!;
  assert.ok(call.goal instanceof GoalNear);
  assert.deepEqual(call.goal.toJSON(), { type: 'GoalNear', x: 6, y: 64, z: 0, range: 3 });
  const huntSettings = call.options.settings as Settings;
  assert.ok(huntSettings instanceof Settings);
  assert.equal(huntSettings.allowBreak.value, false);
  assert.equal(huntSettings.allowPlace.value, false);
  assert.equal(huntSettings.allowInventory.value, false);
  assert.deepEqual(huntSettings.acceptableThrowawayItems.value, []);
  assert.equal(huntSettings.allowParkour.value, true);
  assert.equal(huntSettings.allowSprint.value, true);
  assert.equal(huntSettings.allowSwimming.value, false);
  assert.equal(huntSettings.waterPathCost.value, 0);
  assert.ok(huntSettings.blocksToAvoid.value.includes('water'));
  assert.ok(huntSettings.blocksToAvoid.value.includes('flowing_water'));
  assert.ok(huntSettings.blocksToAvoid.value.includes('lava'));
  assert.ok(huntSettings.blocksToAvoid.value.includes('fire'));
  assert.equal(huntSettings.maxFallHeightNoWater.value, 3);
  assert.equal(huntSettings.allowWaterBucketFall.value, false);
  assert.equal(huntSettings.strictLiquidCheck.value, true);
  assert.equal(huntSettings.exploreForBlocks.value, false);
  assert.equal(call.options.start, undefined, '首段从玩家当前位置/引擎 pathStart 起算');
  assert.equal(call.options.previousPath, undefined);
  assert.ok(call.options.signal instanceof AbortSignal);

  // live settings（full）未被修改
  assert.equal(f.settings.allowBreak.value, true);
  assert.equal(f.settings.allowPlace.value, true);
  assert.equal(f.settings.allowInventory.value, true);
  assert.equal(f.settings.allowSwimming.value, true);
  assert.equal(f.settings.waterPathCost.value, 1_000_000);
  assert.equal(f.settings.acceptableThrowawayItems.value.length, 28);
  assert.ok(!f.settings.blocksToAvoid.value.includes('water'));
  assert.ok(f.settings.blocksToAvoid.value.includes('lava'));
  // 不设目标、不停手、不动输入、不移动、不切换模式
  assert.equal(f.customGoalProcess.setGoalAndPathCalls.length, 0);
  assert.equal(f.pathingBehavior.forceCancelCalls, 0);
  assert.equal(f.inputOverrideHandler.clearAllKeysCalls, 0);
  assert.equal(f.inputOverrideHandler.releaseOwnedControlsCalls, 0);
  assert.equal(f.bot.entity.position.x, 0.5);
  assert.equal(nav.movementMode(), 'full');
});

test('planHuntPath 分段成功（reachedGoal=false）从段终点继续推进并拼接整条路线', async () => {
  const f = createFakeNavigatorFixture();
  const nav = navigatorFor(f.bot);
  f.setPreflightQueue([
    successOutcome(
      [
        [0, 64, 0],
        [3, 64, 0],
      ],
      false,
    ),
    successOutcome(
      [
        [3, 64, 0],
        [6, 64, 0],
      ],
      false,
    ),
    successOutcome(
      [
        [6, 64, 0],
        [8, 64, 0],
      ],
      true,
    ),
  ]);
  const result = await nav.planHuntPath({ x: 8, y: 64, z: 0 });
  assert.deepEqual(
    result.path.map((node) => [node.x, node.y, node.z]),
    [
      [0, 64, 0],
      [3, 64, 0],
      [6, 64, 0],
      [8, 64, 0],
    ],
    '跨段拼接并去掉重复衔接点',
  );
  assert.equal(result.status, 'success');
  assert.equal(f.preflightCalls.length, 3, '不设隐藏分段次数上限，持续到 reachedGoal');
  const second = f.preflightCalls[1]!;
  assert.deepEqual(second.options.start, { x: 3, y: 64, z: 0 });
  assert.deepEqual(second.options.previousPath, [
    { x: 0, y: 64, z: 0 },
    { x: 3, y: 64, z: 0 },
  ]);
  const third = f.preflightCalls[2]!;
  assert.deepEqual(third.options.start, { x: 6, y: 64, z: 0 });
  assert.deepEqual(third.options.previousPath, [
    { x: 0, y: 64, z: 0 },
    { x: 3, y: 64, z: 0 },
    { x: 6, y: 64, z: 0 },
  ]);
});

test('planHuntPath 分段未推进或后续 noPath 都如实收口，半截路线不当 success 缓存', async () => {
  // 首段仅起点节点且未到达 → 无法推进，按 cancelled 且不缓存
  {
    const f = createFakeNavigatorFixture();
    const nav = navigatorFor(f.bot);
    f.setPreflightQueue([
      successOutcome([[0, 64, 0]], false),
      successOutcome(
        [
          [0, 64, 0],
          [5, 64, 0],
        ],
        true,
      ),
    ]);
    assert.deepEqual(await nav.planHuntPath({ x: 5, y: 64, z: 0 }), { status: 'cancelled', path: [] });
    assert.equal(f.preflightCalls.length, 1, '不原地打转无限重试');
    assert.equal((await nav.planHuntPath({ x: 5, y: 64, z: 0 })).status, 'success');
    assert.equal(f.preflightCalls.length, 2, '作废结果未缓存');
  }
  // 后续分段 noPath → 整条路线 noPath 并缓存
  {
    const f = createFakeNavigatorFixture();
    const nav = navigatorFor(f.bot);
    f.setPreflightQueue([
      successOutcome(
        [
          [0, 64, 0],
          [3, 64, 0],
        ],
        false,
      ),
      { status: 'noPath' },
    ]);
    assert.deepEqual(await nav.planHuntPath({ x: 8, y: 64, z: 0 }), { status: 'noPath', path: [] });
    assert.equal(f.preflightCalls.length, 2);
    assert.deepEqual(await nav.planHuntPath({ x: 8, y: 64, z: 0 }), { status: 'noPath', path: [] });
    assert.equal(f.preflightCalls.length, 2, 'noPath 结果命中缓存');
  }
  // 后续分段 timeout → timeout 并缓存
  {
    const f = createFakeNavigatorFixture();
    const nav = navigatorFor(f.bot);
    f.setPreflightQueue([
      successOutcome(
        [
          [0, 64, 0],
          [3, 64, 0],
        ],
        false,
      ),
      { status: 'timeout' },
    ]);
    assert.deepEqual(await nav.planHuntPath({ x: 8, y: 64, z: 0 }), { status: 'timeout', path: [] });
    assert.equal(f.preflightCalls.length, 2);
  }
});

test('planHuntPath 透传 noPath 并缓存；timeout 保留语义且不缓存；canceled/error 按 cancelled 不缓存', async () => {
  const f = createFakeNavigatorFixture();
  const nav = navigatorFor(f.bot);
  f.setPreflightQueue([
    { status: 'noPath' },
    { status: 'timeout' },
    { status: 'timeout' },
    successOutcome([
      [0, 64, 0],
      [8, 64, 0],
    ]),
    { status: 'canceled' },
    { status: 'error', error: 'engine failed' },
    successOutcome([
      [0, 64, 0],
      [10, 64, 0],
    ]),
    { status: 'canceled' },
  ]);
  assert.deepEqual(await nav.planHuntPath({ x: 6, y: 64, z: 0 }), { status: 'noPath', path: [] });
  assert.deepEqual(await nav.planHuntPath({ x: 6, y: 64, z: 0 }), { status: 'noPath', path: [] });
  assert.equal(f.preflightCalls.length, 1, 'noPath 命中缓存');
  assert.deepEqual(await nav.planHuntPath({ x: 8, y: 64, z: 0 }), { status: 'timeout', path: [] });
  assert.equal(f.preflightCalls.length, 2);
  assert.deepEqual(await nav.planHuntPath({ x: 8, y: 64, z: 0 }), { status: 'timeout', path: [] });
  assert.equal(f.preflightCalls.length, 3, 'timeout 不缓存，下次重新预检');
  assert.equal((await nav.planHuntPath({ x: 8, y: 64, z: 0 })).status, 'success', '下一次预检成功');
  assert.equal(f.preflightCalls.length, 4);
  assert.deepEqual(await nav.planHuntPath({ x: 10, y: 64, z: 0 }), { status: 'cancelled', path: [] });
  assert.equal(f.preflightCalls.length, 5, 'canceled 按 cancelled 不缓存');
  assert.deepEqual(await nav.planHuntPath({ x: 10, y: 64, z: 0 }), { status: 'cancelled', path: [] });
  assert.equal(f.preflightCalls.length, 6, 'error 按 cancelled 不缓存');
  assert.equal((await nav.planHuntPath({ x: 10, y: 64, z: 0 })).status, 'success', '下一次预检成功');
  assert.equal(f.preflightCalls.length, 7);
  assert.deepEqual(await nav.planHuntPath({ x: 12, y: 64, z: 0 }), { status: 'cancelled', path: [] });
  assert.equal(f.preflightCalls.length, 8);
});

test('planHuntPath 按（机器人方块位置，目标方块位置）缓存并复用进行中搜索', async () => {
  const f = createFakeNavigatorFixture();
  const nav = navigatorFor(f.bot);
  const deferred = createDeferredPreflight();
  f.setPreflightHandler(deferred.handler);
  const target = { x: 6.4, y: 64.2, z: 0.2 };
  const first = nav.planHuntPath(target);
  const second = nav.planHuntPath({ x: 6.9, y: 64.1, z: 0.2 });
  assert.equal(f.preflightCalls.length, 1, '同方块位置并发调用复用同一进行中预检');
  deferred.resolve(
    successOutcome([
      [0, 64, 0],
      [6, 64, 0],
    ]),
  );
  const [r1, r2] = await Promise.all([first, second]);
  assert.deepEqual(r1, r2);
  assert.equal(r1.status, 'success');
  assert.equal(f.preflightCalls.length, 1);

  f.setPreflightHandler(null);
  f.setPreflightQueue([
    successOutcome([
      [0, 64, 0],
      [6, 64, 0],
    ]),
  ]);
  const cached = await nav.planHuntPath(target);
  assert.deepEqual(cached, r1);
  assert.equal(f.preflightCalls.length, 1, '位置未变命中缓存不再启动预检');

  // 目标方块位置变化 → 重算
  f.setPreflightQueue([
    successOutcome([
      [0, 64, 0],
      [7, 64, 0],
    ]),
  ]);
  await nav.planHuntPath({ x: 7.4, y: 64.2, z: 0.2 });
  assert.equal(f.preflightCalls.length, 2, '目标方块位置变化后重新预检');

  // 机器人方块位置变化 → 整批缓存失效并重算
  f.bot.entity.position = { x: 4.5, y: 64, z: 0 };
  f.setPreflightQueue([
    successOutcome([
      [4, 64, 0],
      [7, 64, 0],
    ]),
  ]);
  await nav.planHuntPath({ x: 7.4, y: 64.2, z: 0.2 });
  assert.equal(f.preflightCalls.length, 3, '机器人方块位置变化后重新预检');
});

test('狩猎缓存：路径节点/目标方块变化与 blockUpdate/chunk 事件使缓存失效重算', async () => {
  const f = createFakeNavigatorFixture();
  const nav = navigatorFor(f.bot);
  const target = { x: 6, y: 64, z: 0 };
  f.setPreflightQueue([
    successOutcome([
      [0, 64, 0],
      [5, 64, 0],
      [6, 64, 0],
    ]),
  ]);
  const first = await nav.planHuntPath(target);
  assert.equal(first.status, 'success');
  assert.equal(f.preflightCalls.length, 1);

  // 路径节点方块变化（实时复核探针）
  f.setBlock(5, 64, 0, 'stone');
  f.setPreflightQueue([
    successOutcome([
      [0, 64, 0],
      [5, 64, 0],
      [6, 64, 0],
    ]),
  ]);
  const second = await nav.planHuntPath(target);
  assert.equal(second.status, 'success');
  assert.equal(f.preflightCalls.length, 2, '路径节点方块变化使缓存失效重算');

  // 目标方块变化
  f.setBlock(6, 64, 0, 'water');
  f.setPreflightQueue([
    successOutcome([
      [0, 64, 0],
      [6, 64, 0],
    ]),
  ]);
  await nav.planHuntPath(target);
  assert.equal(f.preflightCalls.length, 3, '目标方块变化使缓存失效重算');

  // 世界事件（blockUpdate / chunkColumnLoad / chunkColumnUnload）使缓存失效
  for (const event of ['blockUpdate', 'chunkColumnLoad', 'chunkColumnUnload'] as const) {
    const before: number = f.preflightCalls.length;
    f.setPreflightQueue([
      successOutcome([
        [0, 64, 0],
        [6, 64, 0],
      ]),
    ]);
    await nav.planHuntPath(target);
    assert.equal(f.preflightCalls.length, before, '事件前命中缓存');
    f.emitClientEvent(event, { x: 6, y: 64, z: 0 }, { name: 'stone' });
    const beforeEvent: number = f.preflightCalls.length;
    f.setPreflightQueue([
      successOutcome([
        [0, 64, 0],
        [6, 64, 0],
      ]),
    ]);
    await nav.planHuntPath(target);
    assert.equal(f.preflightCalls.length, beforeEvent + 1, `${event} 事件后缓存失效重算`);
  }
});

test('planHuntPath 世界版本/机器人位置变化作废进行中搜索返回 cancelled 且不缓存', async () => {
  const f = createFakeNavigatorFixture();
  const nav = navigatorFor(f.bot);
  const target = { x: 6, y: 64, z: 0 };

  // 世界事件作废进行中搜索
  const d1 = createDeferredPreflight();
  f.setPreflightHandler(d1.handler);
  const pending1 = nav.planHuntPath(target);
  assert.equal(f.preflightCalls.length, 1);
  f.emitClientEvent('blockUpdate', null, { name: 'stone' });
  assert.deepEqual(await pending1, { status: 'cancelled', path: [] });
  assert.equal(d1.aborted(), true, '进行中预检信号被中止');
  f.setPreflightHandler(null);
  f.setPreflightQueue([
    successOutcome([
      [0, 64, 0],
      [6, 64, 0],
    ]),
  ]);
  assert.equal((await nav.planHuntPath(target)).status, 'success', '作废结果未缓存，按新版本重算');
  assert.equal(f.preflightCalls.length, 2);

  // 机器人位置变化作废进行中搜索
  const d2 = createDeferredPreflight();
  f.setPreflightHandler(d2.handler);
  const target2 = { x: 8, y: 64, z: 0 };
  const pending2 = nav.planHuntPath(target2);
  f.bot.entity.position = { x: 3.2, y: 64, z: 1.1 };
  assert.deepEqual(await pending2, { status: 'cancelled', path: [] });
  assert.equal(d2.aborted(), true);
  f.setPreflightHandler(null);
  f.setPreflightQueue([
    successOutcome([
      [3, 64, 1],
      [8, 64, 0],
    ]),
  ]);
  assert.equal((await nav.planHuntPath(target2)).status, 'success', '位置变化结果未缓存');

  // 起点位置不可读 → cancelled 且不发预检、不缓存
  f.bot.entity.position = { x: Number.NaN, y: 64, z: 0 };
  const callsBefore = f.preflightCalls.length;
  assert.deepEqual(await nav.planHuntPath({ x: 9, y: 64, z: 0 }), { status: 'cancelled', path: [] });
  assert.equal(f.preflightCalls.length, callsBefore, '起点未知不发预检');
  f.bot.entity.position = null;
  assert.deepEqual(await nav.planHuntPath({ x: 9, y: 64, z: 0 }), { status: 'cancelled', path: [] });
  assert.equal(f.preflightCalls.length, callsBefore);
  f.bot.entity.position = { x: 0.5, y: 64, z: 0.5 };
  f.setPreflightQueue([
    successOutcome([
      [0, 64, 0],
      [9, 64, 0],
    ]),
  ]);
  assert.equal((await nav.planHuntPath({ x: 9, y: 64, z: 0 })).status, 'success', '未知起点结果不缓存');
});

test('pruneHuntPaths 按活跃目标回收缓存且不设条数上限；进行中搜索随目标离开取消', async () => {
  const f = createFakeNavigatorFixture();
  const nav = navigatorFor(f.bot);
  f.setPreflightHandler((goal) => {
    const json = goal.toJSON() as unknown as { x: number };
    return successOutcome([
      [0, 64, 0],
      [json.x, 64, 0],
    ]);
  });
  const targets = Array.from({ length: 64 }, (_, index) => ({ x: 10 + index, y: 64, z: 0 }));
  for (const target of targets) {
    assert.equal((await nav.planHuntPath(target)).status, 'success');
  }
  assert.equal(f.preflightCalls.length, targets.length);
  for (const target of targets) {
    assert.equal((await nav.planHuntPath(target)).status, 'success');
  }
  assert.equal(f.preflightCalls.length, targets.length, '64 个活跃条目全部保留，不设固定条数上限');

  const active = targets.slice(32);
  nav.pruneHuntPaths(active);
  for (const target of targets.slice(0, 32)) {
    assert.equal((await nav.planHuntPath(target)).status, 'success');
  }
  assert.equal(f.preflightCalls.length, targets.length + 32, '离开目标的缓存已回收并重新预检');
  await nav.planHuntPath(active[0]!);
  assert.equal(f.preflightCalls.length, targets.length + 32, '仍活跃目标缓存保留');

  // 进行中搜索在目标离开时取消，且取消结果不写缓存
  const deferred = createDeferredPreflight();
  f.setPreflightHandler(deferred.handler);
  const departing = { x: 99, y: 64, z: 0 };
  const pending = nav.planHuntPath(departing);
  assert.equal(f.preflightCalls.length, targets.length + 33);
  nav.pruneHuntPaths(active);
  assert.deepEqual(await pending, { status: 'cancelled', path: [] });
  assert.equal(deferred.aborted(), true);
  f.setPreflightHandler((goal) => {
    const json = goal.toJSON() as unknown as { x: number };
    return successOutcome([
      [0, 64, 0],
      [json.x, 64, 0],
    ]);
  });
  assert.equal((await nav.planHuntPath(departing)).status, 'success');
  assert.equal(f.preflightCalls.length, targets.length + 34, '取消结果未入缓存，重新预检');

  // 机器人离开方块位置：整批缓存回收
  f.bot.entity.position = { x: 3.5, y: 64, z: 3.5 };
  await nav.planHuntPath(active[0]!);
  assert.equal(f.preflightCalls.length, targets.length + 35, '机器人换位后缓存整批回收并重算');
});

test('planHuntPath 取消：signal 中止、isCancelled 各阶段响应且不缓存', async () => {
  const f = createFakeNavigatorFixture();
  const nav = navigatorFor(f.bot);

  const preAborted = new AbortController();
  preAborted.abort();
  assert.deepEqual(await nav.planHuntPath({ x: 6, y: 64, z: 0 }, preAborted.signal), {
    status: 'cancelled',
    path: [],
  });
  assert.equal(f.preflightCalls.length, 0, '已中止信号直接返回 cancelled');
  assert.deepEqual(await nav.planHuntPath({ x: 6, y: 64, z: 0 }, undefined, () => true), {
    status: 'cancelled',
    path: [],
  });
  assert.deepEqual(
    await nav.planHuntPath({ x: 6, y: 64, z: 0 }, undefined, () => {
      throw new Error('取消判据读不到');
    }),
    { status: 'cancelled', path: [] },
    '取消判据异常 fail-closed 按取消收口',
  );
  assert.equal(f.preflightCalls.length, 0);

  // 请求中 signal 中止
  const d1 = createDeferredPreflight();
  f.setPreflightHandler(d1.handler);
  const controller = new AbortController();
  const pending1 = nav.planHuntPath({ x: 6, y: 64, z: 0 }, controller.signal);
  assert.equal(f.preflightCalls.length, 1);
  controller.abort();
  assert.deepEqual(await pending1, { status: 'cancelled', path: [] });
  assert.equal(d1.aborted(), true);
  assert.equal(d1.calls[0]!.options.signal?.aborted, true);
  f.setPreflightHandler(null);
  f.setPreflightQueue([
    successOutcome([
      [0, 64, 0],
      [6, 64, 0],
    ]),
  ]);
  assert.equal((await nav.planHuntPath({ x: 6, y: 64, z: 0 })).status, 'success', '中止结果未缓存');

  // 请求中 isCancelled 翻转为 true（无 signal）
  const d2 = createDeferredPreflight();
  f.setPreflightHandler(d2.handler);
  let cancelled = false;
  const pending2 = nav.planHuntPath({ x: 8, y: 64, z: 0 }, undefined, () => cancelled);
  assert.equal(f.preflightCalls.length, 3);
  cancelled = true;
  assert.deepEqual(await pending2, { status: 'cancelled', path: [] });
  assert.equal(d2.aborted(), true, 'isCancelled 触发请求中取消');
  f.setPreflightHandler(null);
  f.setPreflightQueue([
    successOutcome([
      [0, 64, 0],
      [8, 64, 0],
    ]),
  ]);
  assert.equal((await nav.planHuntPath({ x: 8, y: 64, z: 0 })).status, 'success');

  // 首段成功后（片间）isCancelled 为 true：不发起后续分段
  let cancelAfterFirst = false;
  const callsBefore = f.preflightCalls.length;
  f.setPreflightHandler(() => {
    cancelAfterFirst = true;
    return successOutcome(
      [
        [0, 64, 0],
        [4, 64, 0],
      ],
      false,
    );
  });
  const segmentResult = await nav.planHuntPath({ x: 9, y: 64, z: 0 }, undefined, () => cancelAfterFirst);
  assert.deepEqual(segmentResult, { status: 'cancelled', path: [] });
  assert.equal(f.preflightCalls.length, callsBefore + 1, '片间取消后不再发起下一段');
});

test('planHuntPath 共享进行中搜索：单个等待者取消不打断其他等待者；全部取消则中止搜索', async () => {
  const f = createFakeNavigatorFixture();
  const nav = navigatorFor(f.bot);
  const d1 = createDeferredPreflight();
  f.setPreflightHandler(d1.handler);
  const controller = new AbortController();
  const p1 = nav.planHuntPath({ x: 6, y: 64, z: 0 }, controller.signal);
  const p2 = nav.planHuntPath({ x: 6.4, y: 64.2, z: 0.2 });
  assert.equal(f.preflightCalls.length, 1);
  controller.abort();
  assert.deepEqual(await p1, { status: 'cancelled', path: [] });
  assert.equal(d1.aborted(), false, '还有其他等待者时不能中止共享搜索');
  assert.equal(await isPending(p2, 40), true);
  d1.resolve(
    successOutcome([
      [0, 64, 0],
      [6, 64, 0],
    ]),
  );
  const r2 = await p2;
  assert.equal(r2.status, 'success');
  assert.equal((await nav.planHuntPath({ x: 6, y: 64, z: 0 })).status, 'success');
  assert.equal(f.preflightCalls.length, 1, '共享结果已入缓存');

  // 所有等待者都取消 → 中止预检信号
  const d2 = createDeferredPreflight();
  f.setPreflightHandler(d2.handler);
  const c1 = new AbortController();
  const c2 = new AbortController();
  const q1 = nav.planHuntPath({ x: 10, y: 64, z: 0 }, c1.signal);
  const q2 = nav.planHuntPath({ x: 10.5, y: 64.2, z: 0.2 }, c2.signal);
  c1.abort();
  c2.abort();
  assert.deepEqual(await q1, { status: 'cancelled', path: [] });
  assert.deepEqual(await q2, { status: 'cancelled', path: [] });
  assert.equal(d2.aborted(), true, '无人等待时中止预检');
});

test('planHuntPath 准入 fail-closed 与异常/坏形状按 cancelled 不缓存', async () => {
  // 无 baritone：不可用不冒充目标不可达
  const noBaritone = {
    entity: { position: { x: 0, y: 64, z: 0 } },
    game: { dimension: 'minecraft:overworld' },
  };
  assert.deepEqual(await navigatorFor(noBaritone).planHuntPath({ x: 1, y: 64, z: 1 }), {
    status: 'cancelled',
    path: [],
  });

  // 缺少预检能力（无 preflightPath 且 pathWorker 无 preflight）
  const f = createFakeNavigatorFixture();
  delete f.baritone.preflightPath;
  f.baritone.pathWorker = {};
  const nav = navigatorFor(f.bot);
  assert.deepEqual(await nav.planHuntPath({ x: 1, y: 64, z: 1 }), { status: 'cancelled', path: [] });

  // 粘滞不可用
  const f2 = createFakeNavigatorFixture();
  const nav2 = navigatorFor(f2.bot);
  f2.baritone.settings = () => ({});
  assert.equal(nav2.ensureReady(), false);
  assert.deepEqual(await nav2.planHuntPath({ x: 1, y: 64, z: 1 }), { status: 'cancelled', path: [] });
  assert.equal(f2.preflightCalls.length, 0);

  // 预检 Promise 异常 → cancelled，不缓存，重试成功
  const f3 = createFakeNavigatorFixture();
  const nav3 = navigatorFor(f3.bot);
  let attempt = 0;
  f3.setPreflightHandler(() => {
    attempt += 1;
    if (attempt === 1) return Promise.reject(new Error('transient search failure'));
    return successOutcome([
      [0, 64, 0],
      [6, 64, 0],
    ]);
  });
  assert.deepEqual(await nav3.planHuntPath({ x: 6, y: 64, z: 0 }), { status: 'cancelled', path: [] });
  assert.equal((await nav3.planHuntPath({ x: 6, y: 64, z: 0 })).status, 'success');
  assert.equal(attempt, 2);

  // 返回形状损坏（坐标不合法）→ cancelled，不缓存
  const f4 = createFakeNavigatorFixture();
  const nav4 = navigatorFor(f4.bot);
  f4.setPreflightQueue([
    { status: 'success', positions: [[0, 64]] as any, reachedGoal: true },
    successOutcome([
      [0, 64, 0],
      [1, 64, 0],
    ]),
  ]);
  assert.deepEqual(await nav4.planHuntPath({ x: 1, y: 64, z: 0 }), { status: 'cancelled', path: [] });
  assert.equal((await nav4.planHuntPath({ x: 1, y: 64, z: 0 })).status, 'success');
});

test('goto 真实 vendor 超时形态：连续 CALC_STARTED（自动重试不派发 CALC_FAILED）识别超时并增长预算重发', async () => {
  const f = createFakeNavigatorFixture();
  const nav = navigatorFor(f.bot);
  const basePrimary = f.settings.primaryTimeoutMS.value;
  const baseFailure = f.settings.failureTimeoutMS.value;
  const { promise } = startGoto(nav, navTargets.near(10, 64, 0));
  f.gameEventHandler.emitPathEvent(PathEvent.CALC_STARTED);
  assert.equal(f.settings.primaryTimeoutMS.value, basePrimary, '单次搜索开始不增长预算');
  assert.equal(f.customGoalProcess.setGoalAndPathCalls.length, 1);

  // 上一次主搜索没产出 CALC_FINISHED/CALC_FAILED 事件就开始了下一次：vendor 的 timeout 自动重试
  f.gameEventHandler.emitPathEvent(PathEvent.CALC_STARTED);
  assert.equal(f.settings.primaryTimeoutMS.value, basePrimary * 2);
  assert.equal(f.settings.failureTimeoutMS.value, baseFailure * 2);
  assert.equal(f.customGoalProcess.setGoalAndPathCalls.length, 2, '识别超时后重发同一目标');
  assert.equal(await isPending(promise, 40), true);

  // 段执行成功后重新搜索不是超时，不再增长预算
  f.gameEventHandler.emitPathEvent(PathEvent.CALC_FINISHED_NOW_EXECUTING);
  f.gameEventHandler.emitPathEvent(PathEvent.CALC_STARTED);
  assert.equal(f.settings.primaryTimeoutMS.value, basePrimary * 2);
  assert.equal(f.customGoalProcess.setGoalAndPathCalls.length, 2);

  arriveAt(f, { x: 10.5, y: 64, z: 0.5 });
  await promise;
  assert.equal(f.settings.primaryTimeoutMS.value, basePrimary, '成功后还原预算');
  assert.equal(f.settings.failureTimeoutMS.value, baseFailure);
});

test('goto 连续多次超时持续翻倍且无隐藏总超时；无 timeoutMs 不会被固定时长打断', async () => {
  const f = createFakeNavigatorFixture();
  const nav = navigatorFor(f.bot);
  const basePrimary = f.settings.primaryTimeoutMS.value;
  const baseFailure = f.settings.failureTimeoutMS.value;
  const { promise } = startGoto(nav, navTargets.near(10, 64, 0));
  for (let i = 1; i <= 12; i += 1) {
    f.pathingBehavior.lastFailureReason = 'timeout';
    f.pathingBehavior.calcTimedOut = true;
    f.pathingBehavior.calcFailed = false;
    f.gameEventHandler.emitPathEvent(PathEvent.CALC_FAILED);
    assert.equal(f.settings.primaryTimeoutMS.value, basePrimary * 2 ** i);
    assert.equal(f.settings.failureTimeoutMS.value, baseFailure * 2 ** i);
    assert.equal(f.customGoalProcess.setGoalAndPathCalls.length, i + 1);
  }
  assert.equal(await isPending(promise, 40), true, '12 次超时后仍在会话中，没有隐藏次数/总时长上限');
  arriveAt(f, { x: 10.5, y: 64, z: 0.5 });
  await promise;
  assert.equal(f.settings.primaryTimeoutMS.value, basePrimary);
  assert.equal(f.settings.failureTimeoutMS.value, baseFailure);
});

test('goto 搜索异常（reason=exception）映射为 NavigationError 并带 getLastCalcError，不误判 NoPath', async () => {
  const f = createFakeNavigatorFixture();
  const nav = navigatorFor(f.bot);
  const { promise } = startGoto(nav, navTargets.near(10, 64, 0));
  f.pathingBehavior.lastFailureReason = 'exception';
  f.pathingBehavior.lastCalcError = 'worker exploded';
  f.pathingBehavior.calcFailed = true;
  f.gameEventHandler.emitPathEvent(PathEvent.CALC_FAILED);
  await assert.rejects(promise, (error: any) => {
    assert.equal(error.name, 'NavigationError');
    assert.match(error.message, /寻路引擎异常：worker exploded/);
    assert.doesNotMatch(error.message, /NoPath/);
    return true;
  });
  assert.ok(f.pathingBehavior.forceCancelCalls >= 1);
  assert.equal(f.customGoalProcess.isActive(), false);
});

test('陈旧失败/残留状态（旧 epoch）不影响新 goto；新 epoch 的失败才收口', async () => {
  const f = createFakeNavigatorFixture();
  const nav = navigatorFor(f.bot);
  const first = startGoto(nav, navTargets.near(10, 64, 0));
  const oldEpoch = f.pathingBehavior.getGoalEpoch();
  nav.stop();
  await assert.rejects(first.promise, (error: any) => error.message === 'aborted');
  const callsBeforeSecond = f.customGoalProcess.setGoalAndPathCalls.length;

  // 取消旧 goto 后立即新 goto；旧失败状态/旧 CALC_FAILED 事件到达
  const second = startGoto(nav, navTargets.near(20, 64, 0));
  const newEpoch = f.pathingBehavior.getGoalEpoch();
  assert.notEqual(newEpoch, oldEpoch);
  assert.equal(f.customGoalProcess.setGoalAndPathCalls.length, callsBeforeSecond + 1);
  const basePrimary = f.settings.primaryTimeoutMS.value;
  f.pathingBehavior.lastFailureReason = 'exhausted';
  f.pathingBehavior.lastFailureEpoch = oldEpoch;
  f.pathingBehavior.calcFailed = true;
  f.gameEventHandler.emitPathEvent(PathEvent.CALC_FAILED);
  assert.equal(await isPending(second.promise, 70), true, '旧 epoch 的 CALC_FAILED 不得误杀新 goto');

  // 旧 epoch 的残留 timeout 状态（无事件、轮询可见）不得增长预算或重发
  f.pathingBehavior.lastFailureReason = 'timeout';
  f.pathingBehavior.lastFailureEpoch = oldEpoch;
  f.pathingBehavior.calcTimedOut = true;
  assert.equal(f.settings.primaryTimeoutMS.value, basePrimary);
  await delay(120);
  assert.equal(await isPending(second.promise, 40), true);
  assert.equal(f.settings.primaryTimeoutMS.value, basePrimary, '陈旧 timeout 不触发预算增长');
  assert.equal(f.customGoalProcess.setGoalAndPathCalls.length, callsBeforeSecond + 1, '陈旧 timeout 不重发');

  // 新会话当前 epoch 的失败才生效
  f.pathingBehavior.calcTimedOut = false;
  f.pathingBehavior.lastFailureReason = 'exhausted';
  f.pathingBehavior.calcFailed = true;
  assert.equal(f.pathingBehavior.getLastCalcFailureEpoch(), newEpoch);
  f.gameEventHandler.emitPathEvent(PathEvent.CALC_FAILED);
  await assert.rejects(second.promise, (error: any) => error.name === 'NoPath');
});

test('getFatalError 非 null：粘滞不可用、available=false、goto 明确拒绝并只通知 onUnavailable 一次', async () => {
  const reasons: string[] = [];
  const f = createFakeNavigatorFixture();
  const nav = attachNavigator(f.bot, { onUnavailable: (reason) => reasons.push(reason) });
  assert.equal(nav.available, true, '初始可用');
  f.baritone.fatalError = 'path worker 初始化失败：setup module import failed';
  assert.equal(nav.available, false);
  assert.equal(nav.ensureReady(), false);
  assert.equal(reasons.length, 1);
  assert.match(reasons[0]!, /path worker 初始化失败/);
  assert.match(nav.failureReason() ?? '', /寻路引擎致命错误：path worker 初始化失败/);
  const reasonBefore = nav.failureReason();
  await assert.rejects(
    () => nav.goto(navTargets.near(1, 64, 0), makeContext()),
    (error: any) => error.name === 'NavigationUnavailable' && /path worker 初始化失败/.test(error.message),
  );
  assert.equal(f.customGoalProcess.setGoalAndPathCalls.length, 0);
  assert.deepEqual(await nav.planHuntPath({ x: 1, y: 64, z: 1 }), { status: 'cancelled', path: [] });
  assert.equal(reasons.length, 1, '多次读取/调用仍只通知一次');
  assert.equal(nav.failureReason(), reasonBefore);
  // 粘滞：即使底层错误字段后来清空也不恢复可用
  f.baritone.fatalError = null;
  assert.equal(nav.available, false);
  assert.equal(nav.ensureReady(), false);
  assert.equal(reasons.length, 1);

  // 在飞 goto 遇到致命错误：按 NavigationUnavailable 收口并停手
  const f2 = createFakeNavigatorFixture();
  const reasons2: string[] = [];
  const nav2 = attachNavigator(f2.bot, { onUnavailable: (reason) => reasons2.push(reason) });
  const { promise } = startGoto(nav2, navTargets.near(5, 64, 0));
  f2.baritone.fatalError = 'worker died';
  await assert.rejects(
    promise,
    (error: any) => error.name === 'NavigationUnavailable' && /寻路引擎致命错误：worker died/.test(error.message),
  );
  assert.equal(reasons2.length, 1);
  assert.equal(nav2.available, false);
  assert.ok(f2.pathingBehavior.forceCancelCalls >= 1);
});

test('配置应用失败也触发 onUnavailable 一次并可供 failureReason 读取', () => {
  const reasons: string[] = [];
  const f = createFakeNavigatorFixture();
  f.baritone.settings = () => ({});
  const nav = attachNavigator(f.bot, { onUnavailable: (reason) => reasons.push(reason) });
  assert.equal(nav.ensureReady(), false);
  assert.equal(reasons.length, 1);
  assert.match(reasons[0]!, /寻路配置应用失败/);
  assert.equal(nav.failureReason(), reasons[0]);
  assert.equal(nav.available, false);
  assert.equal(nav.ensureReady('full'), false);
  assert.equal(reasons.length, 1);
});

test('goto 液体目标守卫先于引擎就绪检查：插件不可用/未就绪时仍按液体拒绝并记 note', async () => {
  const f = createFakeNavigatorFixture({ ready: false });
  f.setBlock(5, 64, 0, 'water');
  const notes: GuardNote[] = [];
  const nav = attachNavigator(f.bot, { onGuard: (note) => notes.push(note) });
  await assert.rejects(
    () => nav.goto(navTargets.near(5.5, 64.2, 0.5), makeContext()),
    /拒绝寻路：目标 \(5, 64, 0\) 是液体/,
  );
  assert.equal(notes.length, 1);
  assert.equal(notes[0]!.guard, 'goto-liquid');
  assert.equal(f.customGoalProcess.setGoalAndPathCalls.length, 0);
  // allowLiquidWaypoint 跳过液体守卫后仍按引擎未就绪拒绝
  await assert.rejects(
    () => nav.goto(navTargets.near(5.5, 64.2, 0.5), makeContext(), { allowLiquidWaypoint: true }),
    /寻路不可用/,
  );

  // 完全没有 baritone 时同样先按液体拒绝
  const notes2: GuardNote[] = [];
  const noBaritone = {
    entity: { position: { x: 0.5, y: 64, z: 0.5 } },
    game: { dimension: 'minecraft:overworld' },
    blockAt: (pos: { x: number; y: number; z: number }) =>
      pos.x === 5 && pos.y === 64 && pos.z === 0
        ? { name: 'water', boundingBox: 'empty' }
        : { name: 'air', boundingBox: 'empty' },
  };
  const nav0 = attachNavigator(noBaritone, { onGuard: (note) => notes2.push(note) });
  await assert.rejects(
    () => nav0.goto(navTargets.near(5.5, 64.2, 0.5), makeContext()),
    /拒绝寻路：目标 \(5, 64, 0\) 是液体/,
  );
  assert.equal(notes2.length, 1);
});

test('到达收口前实时复核目标：入口未加载后变水→拒绝并记 note/停手；变空气→成功', async () => {
  {
    const f = createFakeNavigatorFixture();
    const originalBlockAt = f.bot.blockAt;
    let loaded = false;
    let targetName = 'water';
    f.bot.blockAt = (pos: { x: number; y: number; z: number }) => {
      const x = Math.floor(pos.x);
      const y = Math.floor(pos.y);
      const z = Math.floor(pos.z);
      if (x === 5 && z === 0 && (y === 64 || y === 65)) {
        if (!loaded) return null;
        return { name: targetName, boundingBox: 'empty', position: { x, y, z } };
      }
      return originalBlockAt(pos);
    };
    const notes: GuardNote[] = [];
    const nav = attachNavigator(f.bot, { onGuard: (note) => notes.push(note) });
    const { promise } = startGoto(nav, navTargets.near(5.5, 64.2, 0.5));
    assert.equal(f.customGoalProcess.setGoalAndPathCalls.length, 1, '入口未加载不拦、正常启动');
    loaded = true;
    targetName = 'water';
    arriveAt(f, { x: 5.5, y: 64, z: 0.5 });
    await assert.rejects(promise, (error: any) => /拒绝寻路：目标 \(5, 64, 0\) 是液体/.test(error.message));
    assert.equal(notes.length, 1);
    assert.equal(notes[0]!.guard, 'goto-liquid');
    assert.match(notes[0]!.detail, /\(5, 64, 0\)/);
    assert.ok(f.pathingBehavior.forceCancelCalls >= 1, '到达复核失败要停手');
    assert.equal(f.customGoalProcess.isActive(), false);
  }

  {
    const f = createFakeNavigatorFixture();
    const originalBlockAt = f.bot.blockAt;
    let loaded = false;
    f.bot.blockAt = (pos: { x: number; y: number; z: number }) => {
      const x = Math.floor(pos.x);
      const y = Math.floor(pos.y);
      const z = Math.floor(pos.z);
      if (x === 5 && z === 0 && (y === 64 || y === 65)) {
        if (!loaded) return null;
        return { name: 'air', boundingBox: 'empty', position: { x, y, z } };
      }
      return originalBlockAt(pos);
    };
    const notes: GuardNote[] = [];
    const nav = attachNavigator(f.bot, { onGuard: (note) => notes.push(note) });
    const { promise } = startGoto(nav, navTargets.near(5.5, 64.2, 0.5));
    loaded = true;
    arriveAt(f, { x: 5.5, y: 64, z: 0.5 });
    await promise;
    assert.equal(notes.length, 0);
  }
});

test('goto timeoutMs 参数校验：NaN/<=0/非数字显式 RangeError 且不启动寻路；Infinity 与超大值按不设/分段超时', async () => {
  const f = createFakeNavigatorFixture();
  const nav = navigatorFor(f.bot);
  for (const bad of [0, -1, Number.NaN, '1000', null] as unknown[]) {
    await assert.rejects(
      () => nav.goto(navTargets.near(1, 64, 0), makeContext(), { timeoutMs: bad as number }),
      (error: any) => error instanceof RangeError && /timeoutMs/.test(error.message),
    );
  }
  assert.equal(f.customGoalProcess.setGoalAndPathCalls.length, 0, '参数错误不启动寻路');

  // Infinity 视为不设业务超时：长等待不触发超时原文案
  const infinite = startGoto(nav, navTargets.near(10, 64, 0), { timeoutMs: Number.POSITIVE_INFINITY });
  assert.equal(await isPending(infinite.promise, 120), true);
  arriveAt(f, { x: 10.5, y: 64, z: 0.5 });
  await infinite.promise;

  // 超过 2^31-1 的有限值不能溢出成立即超时
  const large = startGoto(nav, navTargets.near(11, 64, 0), { timeoutMs: 3_000_000_000 });
  assert.equal(await isPending(large.promise, 50), true);
  arriveAt(f, { x: 11.5, y: 64, z: 0.5 });
  await large.promise;
});

test('settle 大值与 Infinity：不溢出立即到期；无 baritone 时仍检查输入是否已清', async () => {
  const f = createFakeNavigatorFixture();
  const nav = navigatorFor(f.bot);
  f.pathingBehavior.current = {};
  const large = nav.settle(3_000_000_000);
  let largeDone = false;
  void large.then(() => {
    largeDone = true;
  });
  await delay(30);
  assert.equal(largeDone, false, '3e9ms 不应被原生定时器溢出成 1ms 到期');
  f.pathingBehavior.current = null;
  assert.equal(await large, true);

  f.pathingBehavior.goal = new GoalNear(0, 64, 0, 0);
  const infinite = nav.settle(Number.POSITIVE_INFINITY);
  let infiniteDone = false;
  void infinite.then(() => {
    infiniteDone = true;
  });
  await delay(30);
  assert.equal(infiniteDone, false, 'Infinity 不设截止，未停稳前持续等待');
  f.pathingBehavior.goal = null;
  assert.equal(await infinite, true);

  // 无 baritone：forward=true 时 settle 不误报 true，stop() 清空输入/停挖后才算停稳
  const controlState: Record<string, boolean> = {
    forward: true,
    back: false,
    left: false,
    right: false,
    jump: false,
    sprint: false,
    sneak: false,
  };
  let clearCalls = 0;
  let stopDiggingCalls = 0;
  const noBaritone = {
    entity: { position: { x: 0.5, y: 64, z: 0.5 } },
    game: { dimension: 'minecraft:overworld' },
    controlState,
    getControlState: (key: string) => controlState[key] === true,
    clearControlStates: () => {
      clearCalls += 1;
      for (const key of Object.keys(controlState)) controlState[key] = false;
    },
    stopDigging: () => {
      stopDiggingCalls += 1;
    },
  };
  const navNo = navigatorFor(noBaritone);
  assert.equal(await navNo.settle(20), false, '无输入接口未清时不能报停稳');
  assert.equal(clearCalls, 0, 'settle 只观察不擅自清输入');
  navNo.stop();
  assert.equal(controlState.forward, false);
  assert.equal(clearCalls, 1);
  assert.equal(stopDiggingCalls, 1);
  assert.equal(await navNo.settle(20), true);

  // 停稳口径只要求无路径/目标/进程且输入已清，不额外要求落地/速度
  const airborne = createFakeNavigatorFixture();
  airborne.bot.entity.position = { x: 0.5, y: 120, z: 0.5 };
  airborne.bot.entity.velocity = { x: 0, y: -2, z: 0 };
  assert.equal(await navigatorFor(airborne.bot).settle(100), true);
});

test('goalReached 位置回退按 vendor playerFeet 语义（+0.1251/slab），未知位置不判到达', async () => {
  // playerFeet 不可读 → 用 entity.position 复制 vendor 语义：站在下半台阶上脚格抬高 1
  const f = createFakeNavigatorFixture({ position: { x: 4.5, y: 64, z: 0.5 } });
  f.setBlock(4, 64, 0, 'oak_slab');
  f.baritone.getPlayerContext = () => ({
    playerFeet: () => {
      throw new Error('feet unavailable');
    },
    world: () => ({}),
  });
  const nav = navigatorFor(f.bot);
  await nav.goto(navTargets.block(4, 65, 0), makeContext(), { timeoutMs: 1000 });
  assert.equal(f.customGoalProcess.setGoalAndPathCalls.length, 0, 'slab 语义命中已在目标内');

  // 位置完全不可读：不拿粗糙 floor 近似冒充到达，仍启动寻路
  const f2 = createFakeNavigatorFixture({ position: null });
  f2.baritone.getPlayerContext = () => ({
    playerFeet: () => null,
    world: () => null,
  });
  const nav2 = navigatorFor(f2.bot);
  const { promise, controller } = startGoto(nav2, navTargets.near(10, 64, 0));
  assert.equal(f2.customGoalProcess.setGoalAndPathCalls.length, 1, '位置未知不判已在目标内');
  controller.abort();
  await assert.rejects(promise, (error: any) => error.message === 'aborted');
});

test('planHuntPath 非法目标坐标按 cancelled 收口，不生成 NaN 键、不抛未捕获异常、不缓存', async () => {
  const f = createFakeNavigatorFixture();
  const nav = navigatorFor(f.bot);
  const invalidTargets: unknown[] = [
    null,
    undefined,
    { x: Number.NaN, y: 64, z: 0 },
    { x: 1, y: Number.POSITIVE_INFINITY, z: 0 },
    { x: 1, y: 64, z: Number.NaN },
    { x: '1', y: 64, z: 0 },
  ];
  for (const bad of invalidTargets) {
    assert.deepEqual(await nav.planHuntPath(bad as never), { status: 'cancelled', path: [] });
  }
  assert.equal(f.preflightCalls.length, 0, '非法目标不发预检');
  f.setPreflightQueue([
    successOutcome([
      [0, 64, 0],
      [6, 64, 0],
    ]),
  ]);
  assert.equal((await nav.planHuntPath({ x: 6, y: 64, z: 0 })).status, 'success', '非法目标不影响后续正常预检');
  assert.equal(f.preflightCalls.length, 1);
});
