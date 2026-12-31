/** 逐块放置执行器与撤销：规划、失败、续做、还原。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createBuildPrimitives } from '../src/body/build.ts';
import type { PlaceOps, Pos } from '../src/body/place_bot.ts';
import type { EmitBlock, EmitPlan } from '../src/body/mcbuild.ts';

const AIR = 'minecraft:air';
const key = (pos: Pos): string => `${pos.x},${pos.y},${pos.z}`;

function planOfBlocks(blocks: EmitBlock[]): EmitPlan {
  return {
    size: { x: 3, y: 3, z: 3 },
    origin: { x: 0, y: 0, z: 0 },
    commands: [],
    blocks,
    stats: {
      cells: 27,
      nonAir: blocks.length,
      states: 1,
      fills: 0,
      setblocks: 0,
      entities: 0,
      commands: 0,
      maxCommandLength: 0,
      tooLong: 0,
    },
    forceload: { x1: 0, z1: 0, x2: 2, z2: 2 },
    tooLong: [],
  };
}

function makeOps(initial: Record<string, string>, inventory: Record<string, number>) {
  const cells = new Map<string, string>(Object.entries(initial));
  const calls: string[] = [];
  let failPlace = false;
  let failNext = 0;
  let reachError: unknown = null;
  let reachErrorCount = 0;
  const ops: PlaceOps = {
    stateAt: (pos) => (cells.has(key(pos)) ? (cells.get(key(pos)) as string) : AIR),
    solidAt: (pos) => {
      const state = cells.get(key(pos));
      return state != null && state !== AIR && !state.includes('water');
    },
    inventory: () => inventory,
    dig: async (pos) => {
      calls.push(`dig ${key(pos)}`);
      cells.set(key(pos), AIR);
    },
    equip: async (item) => {
      calls.push(`equip ${item}`);
    },
    reach: async (pos) => {
      calls.push(`reach ${key(pos)}`);
      if (reachError != null && reachErrorCount > 0) {
        reachErrorCount -= 1;
        const error = reachError;
        if (reachErrorCount === 0) reachError = null;
        throw error;
      }
    },
    place: async (pos, state) => {
      calls.push(`place ${key(pos)}`);
      if (failPlace || failNext > 0) {
        if (failNext > 0) failNext--;
        throw new Error('够不着');
      }
      cells.set(key(pos), state);
    },
    stop: () => {},
  };
  return {
    ops,
    cells,
    calls,
    fail: () => (failPlace = true),
    failNext: (count: number) => {
      failNext = count;
    },
    failNextReach: (error: unknown) => {
      reachError = error;
      reachErrorCount = 1;
    },
  };
}

function setup(plan: EmitPlan, world: Record<string, string>, inventory: Record<string, number> = { stone: 99 }) {
  const root = mkdtempSync(join(tmpdir(), 'tc-place-'));
  const dir = join(root, 'tower');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'plan.schem'), 'x');
  const fake = makeOps(world, inventory);
  const checkpoints: unknown[] = [];
  const primitives = createBuildPrimitives({} as never, {
    blueprintsRoot: root,
    mcBuild: {
      dir: '/mc-build',
      run: async () => ({ code: 0, stdout: '', stderr: '' }),
      build: async () => {
        throw new Error('not used');
      },
      emit: async () => ({ ok: true, plan }),
    },
    mc: () => '1.21.4',
    placeOps: fake.ops,
    throttleMs: 0,
  });
  const context = {
    signal: new AbortController().signal,
    checkpoint: (value: unknown) => checkpoints.push(value),
  };
  return {
    fake,
    checkpoints,
    build: (args: Record<string, unknown> = {}) =>
      primitives.BuildAt({ blueprint: 'tower', x: 0, y: 0, z: 0, mode: 'place', ...args }, context),
    resume: (checkpoint: unknown) =>
      primitives.BuildAt.resume!({ blueprint: 'tower', x: 0, y: 0, z: 0 }, context, checkpoint),
    undo: (args: Record<string, unknown> = {}) => primitives.UndoBuild({ blueprint: 'tower', ...args }, context),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

test('真实执行器：空地上放一块，按 place 顺序执行并核对状态', async () => {
  const env = setup(planOfBlocks([{ x: 0, y: 1, z: 0, state: 'minecraft:stone' }]), { '0,0,0': 'minecraft:stone' });
  const text = await env.build();
  assert.match(text, /施工完成：计划 1 步，放置 1/);
  assert.deepEqual(env.fake.calls, ['reach 0,1,0', 'equip stone', 'place 0,1,0']);
  assert.equal(env.fake.cells.get('0,1,0'), 'minecraft:stone');
  assert.deepEqual(env.checkpoints, [
    { mode: 'place', index: 0, total: 1 },
    { mode: 'place', index: 1, total: 1 },
  ]);
  env.cleanup();
});

test('真实执行器：规划阶段已经满足的方块不生成步骤', async () => {
  const env = setup(planOfBlocks([{ x: 0, y: 1, z: 0, state: 'minecraft:stone' }]), {
    '0,0,0': 'minecraft:stone',
    '0,1,0': 'minecraft:stone',
  });
  const text = await env.build();
  assert.match(text, /计划 0 步，放置 0/);
  assert.deepEqual(env.fake.calls, []);
  assert.deepEqual(env.checkpoints, [{ mode: 'place', index: 0, total: 0 }]);
  env.cleanup();
});

test('真实执行器：目标位置有别的方块，先走到位再挖再装备再放', async () => {
  const env = setup(planOfBlocks([{ x: 0, y: 1, z: 0, state: 'minecraft:stone' }]), {
    '0,0,0': 'minecraft:stone',
    '0,1,0': 'minecraft:dirt',
  });
  await env.build();
  assert.deepEqual(env.fake.calls, ['reach 0,1,0', 'dig 0,1,0', 'equip stone', 'place 0,1,0']);
  env.cleanup();
});

test('真实执行器：材料不足时不开工，报缺口', async () => {
  const env = setup(
    planOfBlocks([
      { x: 0, y: 1, z: 0, state: 'minecraft:stone' },
      { x: 1, y: 1, z: 0, state: 'minecraft:stone' },
    ]),
    { '0,0,0': 'minecraft:stone', '1,0,0': 'minecraft:stone' },
    { stone: 1 },
  );
  const text = await env.build();
  assert.match(text, /材料不足，未开工/);
  assert.match(text, /stone 需要 2，只有 1/);
  assert.deepEqual(env.fake.calls, []);
  env.cleanup();
});

test('真实执行器：单块失败跳过，连续 10 块才整体停', async () => {
  const blocks = Array.from({ length: 12 }, (_, i) => ({ x: i, y: 1, z: 0, state: 'minecraft:stone' }));
  const world: Record<string, string> = {};
  for (let i = 0; i < 12; i++) world[`${i},0,0`] = 'minecraft:stone';
  const env = setup(planOfBlocks(blocks), world);
  env.fake.fail();
  const text = await env.build();
  assert.match(text, /施工中断：连续失败 10 块/);
  assert.match(text, /够不着/);
  assert.equal(env.fake.calls.filter((call) => call.startsWith('place')).length, 10);
  env.cleanup();
});

test('真实执行器：失败明细超过 8 条时全部返回', async () => {
  const blocks = Array.from({ length: 19 }, (_, i) => ({ x: i, y: 1, z: 0, state: 'minecraft:stone' }));
  const world: Record<string, string> = {};
  for (let i = 0; i < 19; i++) world[`${i},0,0`] = 'minecraft:stone';
  const env = setup(planOfBlocks(blocks), world);
  env.fake.failNext(9);
  const text = await env.build();
  assert.match(text, /跳过 9/);
  assert.equal((text.match(/够不着/g) ?? []).length, 9);
  env.cleanup();
});

test('真实执行器：续做从检查点的步骤继续，不重放前面的', async () => {
  const blocks = Array.from({ length: 3 }, (_, i) => ({ x: i, y: 1, z: 0, state: 'minecraft:stone' }));
  const world: Record<string, string> = {
    '0,0,0': 'minecraft:stone',
    '1,0,0': 'minecraft:stone',
    '2,0,0': 'minecraft:stone',
  };
  const env = setup(planOfBlocks(blocks), world);
  const text = await env.resume({ mode: 'place', index: 2 });
  assert.match(text, /放置 1/);
  assert.deepEqual(
    env.fake.calls.filter((call) => call.startsWith('place')),
    ['place 2,1,0'],
  );
  env.cleanup();
});

test('真实执行器：续做时已满足的格子从步骤里剔除，按 total 对齐后不跳过未处理块', async () => {
  const blocks = [
    { x: 0, y: 1, z: 0, state: 'minecraft:stone' },
    { x: 1, y: 1, z: 0, state: 'minecraft:stone' },
  ];
  const world: Record<string, string> = {
    '0,0,0': 'minecraft:stone',
    '1,0,0': 'minecraft:stone',
    '0,1,0': 'minecraft:stone', // 模拟第一块在抢占前已经放好
  };
  const env = setup(planOfBlocks(blocks), world);
  const text = await env.resume({ mode: 'place', index: 1, total: 2 });
  assert.match(text, /放置 1/);
  assert.deepEqual(
    env.fake.calls.filter((call) => call.startsWith('place')),
    ['place 1,1,0'],
  );
  assert.equal(env.fake.cells.get('1,1,0'), 'minecraft:stone');
  env.cleanup();
});

test('撤销：按快照把挖掉的方块放回去、把新放的方块挖掉', async () => {
  const env = setup(
    planOfBlocks([
      { x: 0, y: 1, z: 0, state: 'minecraft:stone' },
      { x: 1, y: 1, z: 0, state: 'minecraft:stone' },
    ]),
    { '0,0,0': 'minecraft:stone', '1,0,0': 'minecraft:stone', '0,1,0': 'minecraft:dirt' },
    { stone: 9, dirt: 9 },
  );
  await env.build();
  assert.equal(env.fake.cells.get('0,1,0'), 'minecraft:stone');
  assert.equal(env.fake.cells.get('1,1,0'), 'minecraft:stone');

  const text = await env.undo();
  assert.match(text, /还原完成/);
  assert.equal(env.fake.cells.get('0,1,0'), 'minecraft:dirt');
  assert.equal(env.fake.cells.get('1,1,0'), 'minecraft:air');
  env.cleanup();
});

test('撤销：没有快照时明确说没有现场', async () => {
  const env = setup(planOfBlocks([]), {});
  const text = await env.undo();
  assert.match(text, /没有可还原的现场/);
  env.cleanup();
});

test('真实执行器：施工中掉血中止整个计划，不继续后续移动/放置', async () => {
  const env = setup(
    planOfBlocks([
      { x: 0, y: 1, z: 0, state: 'minecraft:stone' },
      { x: 1, y: 1, z: 0, state: 'minecraft:stone' },
    ]),
    { '0,0,0': 'minecraft:stone', '1,0,0': 'minecraft:stone' },
  );
  const error = new Error('去 (0, 1, 0) 的路上掉血了（20 → 16）');
  error.name = 'HealthDrop';
  env.fake.failNextReach(error);
  const text = await env.build();
  assert.match(text, /施工中断：.*掉血/);
  assert.equal(env.fake.calls.length, 1, '掉血后不得继续移动/挖/放后续块');
  assert.match(env.fake.calls[0]!, /^reach /);
  assert.deepEqual(env.checkpoints, [{ mode: 'place', index: 0, total: 2 }], '中止步不推进检查点');
  env.cleanup();
});

test('真实执行器：寻路不可用中止整个计划并如实报告', async () => {
  const env = setup(
    planOfBlocks([
      { x: 0, y: 1, z: 0, state: 'minecraft:stone' },
      { x: 1, y: 1, z: 0, state: 'minecraft:stone' },
    ]),
    { '0,0,0': 'minecraft:stone', '1,0,0': 'minecraft:stone' },
  );
  const error = new Error('寻路不可用：baritone 插件或世界尚未就绪');
  error.name = 'NavigationUnavailable';
  env.fake.failNextReach(error);
  const text = await env.build();
  assert.match(text, /施工中断：寻路不可用/);
  assert.equal(env.fake.calls.length, 1);
  env.cleanup();
});

test('真实执行器：取消（aborted）中止整个计划，不继续后续块', async () => {
  const env = setup(
    planOfBlocks([
      { x: 0, y: 1, z: 0, state: 'minecraft:stone' },
      { x: 1, y: 1, z: 0, state: 'minecraft:stone' },
    ]),
    { '0,0,0': 'minecraft:stone', '1,0,0': 'minecraft:stone' },
  );
  env.fake.failNextReach(new Error('aborted'));
  await assert.rejects(() => env.build(), /aborted/);
  assert.equal(env.fake.calls.length, 1);
  assert.equal(env.fake.cells.has('0,1,0'), false, '中止后不放置任何目标块');
  env.cleanup();
});

test('撤销：先走到位，再挖/装备/放', async () => {
  const env = setup(
    planOfBlocks([{ x: 0, y: 1, z: 0, state: 'minecraft:stone' }]),
    { '0,0,0': 'minecraft:stone', '0,1,0': 'minecraft:dirt' },
    { stone: 9, dirt: 9 },
  );
  await env.build();
  env.fake.calls.length = 0;
  const text = await env.undo();
  assert.match(text, /还原完成/);
  assert.deepEqual(env.fake.calls, ['reach 0,1,0', 'dig 0,1,0', 'equip dirt', 'place 0,1,0']);
  assert.equal(env.fake.cells.get('0,1,0'), 'minecraft:dirt');
  env.cleanup();
});

test('撤销：还原成空气时也先走到位再挖', async () => {
  const env = setup(planOfBlocks([{ x: 0, y: 1, z: 0, state: 'minecraft:stone' }]), {
    '0,0,0': 'minecraft:stone',
  });
  await env.build();
  env.fake.calls.length = 0;
  const text = await env.undo();
  assert.match(text, /还原完成/);
  assert.deepEqual(env.fake.calls, ['reach 0,1,0', 'dig 0,1,0']);
  assert.equal(env.fake.cells.get('0,1,0'), 'minecraft:air');
  env.cleanup();
});

test('撤销：掉血中止整个还原并保留快照，去掉故障后可续做', async () => {
  const env = setup(
    planOfBlocks([{ x: 0, y: 1, z: 0, state: 'minecraft:stone' }]),
    { '0,0,0': 'minecraft:stone', '0,1,0': 'minecraft:dirt' },
    { stone: 9, dirt: 9 },
  );
  await env.build();
  env.fake.calls.length = 0;
  const error = new Error('去 (0, 1, 0) 的路上掉血了（20 → 16）');
  error.name = 'HealthDrop';
  env.fake.failNextReach(error);
  const text = await env.undo();
  assert.match(text, /还原中断：.*掉血/);
  assert.equal(env.fake.calls.length, 1);
  assert.match(env.fake.calls[0]!, /^reach /);
  assert.equal(env.fake.cells.get('0,1,0'), 'minecraft:stone');
  const again = await env.undo();
  assert.match(again, /还原完成/);
  assert.equal(env.fake.cells.get('0,1,0'), 'minecraft:dirt');
  env.cleanup();
});
