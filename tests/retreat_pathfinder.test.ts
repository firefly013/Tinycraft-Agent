/** 安全撤退的真实寻路器适配层：精确目标与停稳确认。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRetreatWalker } from '../src/body/retreat_pathfinder.ts';

test('寻路适配：使用 GoalBlock 精确节点而不是 GoalNear', async () => {
  let seen: any;
  const walker = createRetreatWalker({
    pathfinder: {
      async goto(goal: any) {
        seen = goal;
      },
      stop() {},
      setGoal() {},
      isMoving: () => false,
    },
  });
  await walker.gotoExact({ x: -8, y: 63, z: 4 });
  assert.equal(seen?.constructor?.name, 'GoalBlock');
  assert.deepEqual([seen.x, seen.y, seen.z], [-8, 63, 4]);
});

test('寻路适配：stop 先请求停止再清目标，并等待 path_stop/状态确认后才 resolve', async () => {
  const calls: string[] = [];
  const bot = new EventEmitter() as EventEmitter & { pathfinder: any };
  let goal: unknown = { x: 1, y: 64, z: 1 };
  let moving = true;
  let stopScheduled = false;
  bot.pathfinder = {
    goto: async () => {},
    stop() {
      calls.push('stop');
    },
    setGoal(next: unknown) {
      calls.push(`setGoal:${next === null ? 'null' : 'goal'}`);
      if (next === null && !stopScheduled) {
        stopScheduled = true;
        setTimeout(() => {
          goal = null;
          moving = false;
          bot.emit('path_stop');
        }, 5);
      }
    },
    isMoving: () => moving,
  };
  Object.defineProperty(bot.pathfinder, 'goal', { get: () => goal });

  const walker = createRetreatWalker(bot);
  let resolved = false;
  const stopping = walker.stop().then(() => {
    resolved = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 1));
  assert.deepEqual(calls, ['stop', 'setGoal:null']);
  assert.equal(resolved, false);
  await stopping;
  assert.equal(resolved, true);
  assert.equal(bot.listenerCount('path_stop'), 0);

  await walker.stop();
  assert.equal(bot.listenerCount('path_stop'), 0);
});

test('寻路适配：没有寻路器时 gotoExact 抛 NoPath，stop 安全返回', async () => {
  const walker = createRetreatWalker({});
  await assert.rejects(
    () => walker.gotoExact({ x: 0, y: 64, z: 0 }),
    (error: any) => error.name === 'NoPath',
  );
  await walker.stop();
});
