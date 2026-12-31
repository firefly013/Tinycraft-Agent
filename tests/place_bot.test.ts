/** 真实放置适配层 createPlaceBot：液体守卫、基础动作与 Navigator 站位目标迁移。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { GoalNear, GoalPlaceBlock, PathEvent } from 'baritone-mf';
import { createPlaceBot } from '../src/body/place_bot.ts';
import type { ActionContext } from '../src/shared/body.ts';
import { createFakeNavigatorFixture, type FakeNavigatorFixture } from './navigator_fake.ts';

const block = (name: string, x: number, y: number, z: number, boundingBox: string) => ({
  name,
  boundingBox,
  x,
  y,
  z,
  position: { x, y, z },
});

function trapBot(cells: Record<string, unknown>) {
  const dug: Array<{ x: number; y: number; z: number }> = [];
  const bot = {
    entity: { position: { x: 0.5, y: 64, z: 0.5 } },
    blockAt: (v: { x: number; y: number; z: number }) => cells[`${v.x},${v.y},${v.z}`] ?? null,
    inventory: { items: () => [], slots: [] },
    dig: async (b: { position: { x: number; y: number; z: number } }) => {
      dug.push(b.position);
    },
    lookAt: async () => {},
    placeBlock: async () => {},
    equip: async () => {},
  };
  return { bot, dug };
}

function context(): { ctx: ActionContext; aborter: AbortController } {
  const aborter = new AbortController();
  return {
    aborter,
    ctx: { signal: aborter.signal, checkpoint: () => {} },
  };
}

/** 假 Navigator bot：用 navigator_fake 的 baritone，玩家位置/世界读到这个 bot 上。 */
function navigableBot(): FakeNavigatorFixture {
  const fixture = createFakeNavigatorFixture({ position: { x: 0.5, y: 64, z: 0.5 } });
  fixture.bot.blockAt = () => ({ name: 'air', boundingBox: 'empty', position: { x: 0, y: 0, z: 0 } });
  fixture.bot.inventory = { items: () => [], slots: [] };
  return fixture;
}

test('ops.dig：液体格直接返回——水是放置的介质，不是要清除的障碍', async () => {
  const { bot, dug } = trapBot({
    '2,64,0': block('water', 2, 64, 0, 'empty'),
    '3,64,0': block('flowing_water', 3, 64, 0, 'empty'),
    '4,64,0': block('lava', 4, 64, 0, 'empty'),
    '5,64,0': block('flowing_lava', 5, 64, 0, 'empty'),
  });
  const ops = createPlaceBot(bot);
  // 不得挂起（真 mineflayer 对液体 dig 永不落地），也不得报错。
  for (const x of [2, 3, 4, 5]) await ops.dig({ x, y: 64, z: 0 });
  assert.equal(dug.length, 0, '液体不发起 dig');
});

test('ops.dig：挖开会引水到身上的实心块——拒挖并报错，不发起 dig', async () => {
  const { bot, dug } = trapBot({
    '0,64,0': block('air', 0, 64, 0, 'empty'), // bot 脚格
    '0,63,0': block('stone', 0, 63, 0, 'block'),
    '1,63,0': block('stone', 1, 63, 0, 'block'),
    '1,64,0': block('water', 1, 64, 0, 'empty'), // 水源：目标 -x 邻居
    '2,63,0': block('stone', 2, 63, 0, 'block'),
    '2,64,0': block('stone', 2, 64, 0, 'block'), // 目标：挖开水会经它流进 bot 脚格
  });
  const ops = createPlaceBot(bot);
  await assert.rejects(() => ops.dig({ x: 2, y: 64, z: 0 }), /会引水到身上/);
  assert.equal(dug.length, 0, '会引水到身上就不发起 dig');
});

test('ops.dig：干燥实心块照常挖', async () => {
  const { bot, dug } = trapBot({
    '0,64,0': block('air', 0, 64, 0, 'empty'),
    '5,64,0': block('stone', 5, 64, 0, 'block'),
  });
  const ops = createPlaceBot(bot);
  await ops.dig({ x: 5, y: 64, z: 0 });
  assert.equal(dug.length, 1, '干燥实心块应发起一次 dig');
});

test('ops.reach：优先用放置站位目标（range 3），失败回退到 3 格内', async () => {
  const fixture = navigableBot();
  const goals: unknown[] = [];
  fixture.customGoalProcess.setGoalAndPath = (goal) => {
    fixture.customGoalProcess.setGoalAndPathCalls.push(goal);
    if (goal == null) {
      fixture.customGoalProcess.onLostControl();
      return;
    }
    goals.push(goal);
    fixture.customGoalProcess.goal = goal;
    fixture.customGoalProcess.active = true;
    fixture.pathingBehavior.goal = goal;
    if (goals.length === 1) {
      fixture.pathingBehavior.lastFailureReason = 'exhausted';
      fixture.pathingBehavior.calcFailed = true;
      fixture.gameEventHandler.emitPathEvent(PathEvent.CALC_FAILED);
      return;
    }
    fixture.bot.entity.position = { x: 4.5, y: 64, z: 0.5 };
    fixture.gameEventHandler.emitPathEvent(PathEvent.AT_GOAL);
  };
  const ops = createPlaceBot(fixture.bot);
  await ops.reach({ x: 5, y: 64, z: 0 }, context().ctx);
  assert.equal(goals.length, 2, 'place 站位失败后回退 near');
  assert.ok(goals[0] instanceof GoalPlaceBlock, '第一目标是放置站位');
  assert.deepEqual(goals[0].toJSON(), {
    type: 'GoalPlaceBlock',
    x: 5,
    y: 64,
    z: 0,
    range: 3,
    LOS: true,
    faces: ['down', 'up', 'north', 'south', 'west', 'east'],
  });
  assert.ok(goals[1] instanceof GoalNear, '回退目标是 GoalNear');
  assert.deepEqual(goals[1].toJSON(), { type: 'GoalNear', x: 5, y: 64, z: 0, range: 3 });
});

test('ops.reach：放置站位目标直接可达时不回退 near，也不设隐藏超时', async () => {
  const fixture = navigableBot();
  fixture.setBlock(2, 63, 0, 'stone');
  const goals: unknown[] = [];
  fixture.customGoalProcess.setGoalAndPath = (goal) => {
    fixture.customGoalProcess.setGoalAndPathCalls.push(goal);
    if (goal == null) {
      fixture.customGoalProcess.onLostControl();
      return;
    }
    goals.push(goal);
    fixture.customGoalProcess.goal = goal;
    fixture.customGoalProcess.active = true;
    fixture.pathingBehavior.goal = goal;
    fixture.bot.entity.position = { x: 1.5, y: 64, z: 0.5 };
    fixture.gameEventHandler.emitPathEvent(PathEvent.AT_GOAL);
  };
  const ops = createPlaceBot(fixture.bot);
  await ops.reach({ x: 2, y: 64, z: 0 }, context().ctx);
  assert.equal(goals.length, 1);
  assert.ok(goals[0] instanceof GoalPlaceBlock);
});

test('ops.reach：取消时立刻以 aborted 收口并停手', async () => {
  const fixture = navigableBot();
  const goals: unknown[] = [];
  fixture.customGoalProcess.setGoalAndPath = (goal) => {
    fixture.customGoalProcess.setGoalAndPathCalls.push(goal);
    if (goal == null) {
      fixture.customGoalProcess.onLostControl();
      return;
    }
    goals.push(goal);
    fixture.customGoalProcess.goal = goal;
    fixture.customGoalProcess.active = true;
    fixture.pathingBehavior.goal = goal;
  };
  const ops = createPlaceBot(fixture.bot);
  const { ctx, aborter } = context();
  const pending = ops.reach({ x: 2, y: 64, z: 0 }, ctx);
  await new Promise((resolve) => setTimeout(resolve, 10));
  aborter.abort();
  await assert.rejects(pending, (error: unknown) => (error as Error).message === 'aborted');
  assert.equal(goals.length, 1, '取消后的回退不再发起第二次 goto');
  assert.ok(fixture.pathingBehavior.forceCancelCalls >= 1);
  assert.equal(fixture.pathingBehavior.goal, null);
});
