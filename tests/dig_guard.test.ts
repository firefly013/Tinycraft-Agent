/** 清理 mineflayer-pathfinder 遗留的“正在挖掘”状态：卡住后模型所有挖掘都会被它取消。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { clearStuckPathfinderMining } from '../src/body/dig_guard.ts';

function stuckPathfinderBot(): {
  bot: any;
  state: { digging: boolean; setGoalCalls: number; events: string[] };
} {
  const handlers = new Map<string, Array<(...args: unknown[]) => void>>();
  const state = { digging: true, setGoalCalls: 0, events: [] as string[] };
  const bot: any = {
    targetDigBlock: null,
    on(event: string, handler: (...args: unknown[]) => void) {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
    },
    removeListener(event: string, handler: (...args: unknown[]) => void) {
      handlers.set(
        event,
        (handlers.get(event) ?? []).filter((entry) => entry !== handler),
      );
    },
    emit(event: string, ...args: unknown[]) {
      state.events.push(event);
      for (const handler of [...(handlers.get(event) ?? [])]) handler(...args);
    },
    // 没有真实挖掘目标时 mineflayer 的 stopDigging 什么也不做、不发事件。
    stopDigging: () => {},
    pathfinder: {
      isMining: () => state.digging,
      setGoal: (goal: unknown) => {
        state.setGoalCalls += 1;
        if (goal === null && state.digging) {
          // 模拟 pathfinder.resetPath：挂上 detectDiggingStopped 监听，再调 stopDigging。
          bot.on('diggingAborted', () => {
            state.digging = false;
          });
          bot.stopDigging();
        }
      },
    },
  };
  return { bot, state };
}

test('清理遗留寻路挖掘状态：没有真实挖掘目标时也能复位并解除卡死', () => {
  const { bot, state } = stuckPathfinderBot();
  clearStuckPathfinderMining(bot);
  assert.equal(state.setGoalCalls, 1);
  assert.equal(state.digging, false, '遗留标志必须被清掉');
});

test('清理遗留寻路挖掘状态：没卡住时不打扰寻路', () => {
  const { bot, state } = stuckPathfinderBot();
  state.digging = false;
  clearStuckPathfinderMining(bot);
  assert.equal(state.setGoalCalls, 0);
  assert.deepEqual(state.events, []);
});

test('清理后模型自己的 dig 不再被 pathfinder 状态取消', async () => {
  const { bot, state } = stuckPathfinderBot();
  clearStuckPathfinderMining(bot);
  assert.doesNotThrow(() => {
    if (bot.pathfinder.isMining()) throw new Error('Digging aborted');
  });
  assert.equal(state.digging, false);
});
test('mineBlock 前清理卡住的寻路挖掘状态，模型挖掘正常完成', async () => {
  const { makePrimitives } = await import('../src/body/primitives.ts');
  const { bot, state } = stuckPathfinderBot();
  const target = { x: 1, y: 64, z: 0 };
  bot.entity = { position: { x: 0.5, y: 64, z: 0.5 } };
  bot.blockAt = (pos: { x: number; y: number; z: number }) =>
    pos.x === target.x && pos.y === target.y && pos.z === target.z
      ? { name: 'stone', position: target, boundingBox: 'block', diggable: true, hardness: 1.5 }
      : { name: 'air', position: pos, boundingBox: 'empty' };
  bot.inventory = { items: () => [], slots: [] };
  bot.lookAt = async () => {};
  bot.dig = async () => {
    if (state.digging) throw new Error('Digging aborted');
  };
  const prims = makePrimitives(bot);
  const text = await prims.mineBlock?.(
    { x: target.x, y: target.y, z: target.z, force: true },
    { signal: new AbortController().signal, checkpoint: () => {} },
  );
  assert.match(text ?? '', /挖掉了 stone/);
  assert.equal(state.digging, false);
});
