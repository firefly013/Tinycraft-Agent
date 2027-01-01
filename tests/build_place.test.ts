/** 逐块放置执行器与撤销：规划、失败、续做、还原。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createBuildPrimitives } from '../src/body/build.ts';
import type { PlaceOps, Pos } from '../src/body/place_bot.ts';
import type { EmitBlock, EmitPlan } from '../src/body/mcbuild.ts';
import { readUndo, readUndoMode } from '../src/body/undo.ts';

const AIR = 'minecraft:air';
const key = (pos: Pos): string => `${pos.x},${pos.y},${pos.z}`;

function planOfBlocks(blocks: EmitBlock[]): EmitPlan {
  return {
    ok: true,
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
      maxCommandChars: 256,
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

function setup(
  plan: EmitPlan,
  world: Record<string, string>,
  inventory: Record<string, number> = { stone: 99 },
  options: { mc?: () => string | null } = {},
) {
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
    mc: options.mc ?? (() => '1.21.4'),
    placeOps: fake.ops,
    throttleMs: 0,
  });
  const context = {
    signal: new AbortController().signal,
    checkpoint: (value: unknown) => checkpoints.push(value),
  };
  return {
    root,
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
  assert.equal(text, '施工完成：计划 1 步，放置 1，跳过 0（逐块放置）');
  assert.ok(!text.includes('规划跳过'), '无规划跳过时回执保持原文不追加');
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

test('逐块放置校验按声明状态子集比较：蓝图只写 facing=east，世界自动 shape=outer_left 仍算成功', async () => {
  const raw = 'minecraft:oak_stairs[facing=east]';
  const outer = 'minecraft:oak_stairs[facing=east,half=bottom,shape=outer_left,waterlogged=false]';
  const env = setup(
    planOfBlocks([{ x: 0, y: 1, z: 0, state: raw }]),
    { '0,0,0': 'minecraft:stone' },
    { oak_stairs: 1 },
  );
  const originalPlace = env.fake.ops.place;
  env.fake.ops.place = async (pos, state) => {
    await originalPlace(pos, state);
    env.fake.cells.set(key(pos), outer); // 模拟游戏按邻格自动算出 outer_left
  };
  const text = await env.build();
  assert.match(text, /施工完成：计划 1 步，放置 1，跳过 0/);
  assert.equal(env.fake.cells.get('0,1,0'), outer);
  env.cleanup();
});

test('逐块放置校验：蓝图声明 facing=east，世界 facing=west 判不符并跳过', async () => {
  const raw = 'minecraft:oak_stairs[facing=east]';
  const west = 'minecraft:oak_stairs[facing=west,half=bottom,shape=outer_left,waterlogged=false]';
  const env = setup(
    planOfBlocks([{ x: 0, y: 1, z: 0, state: raw }]),
    { '0,0,0': 'minecraft:stone' },
    { oak_stairs: 1 },
  );
  const originalPlace = env.fake.ops.place;
  env.fake.ops.place = async (pos, state) => {
    await originalPlace(pos, state);
    env.fake.cells.set(key(pos), west);
  };
  const text = await env.build();
  assert.match(text, /施工完成：计划 1 步，放置 0，跳过 1（逐块放置）/);
  assert.match(text, /\(0,1,0\) 放完状态不符/);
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

test('真实执行器：挂墙悬挂告示牌按解析出的物品装备与检查材料', async () => {
  const env = setup(
    planOfBlocks([{ x: 0, y: 1, z: 0, state: 'minecraft:oak_wall_hanging_sign[facing=north,waterlogged=false]' }]),
    { '0,0,0': 'minecraft:stone' },
    { oak_hanging_sign: 1 },
  );
  const text = await env.build();
  assert.match(text, /计划 1 步，放置 1/);
  assert.ok(env.fake.calls.includes('equip oak_hanging_sign'));
  assert.ok(!env.fake.calls.includes('equip oak_wall_hanging_sign'));
  env.cleanup();
});

test('真实执行器：含方块实体的格子不尝试放置，其它格正常施工，规划跳过进入回执', async () => {
  const env = setup(
    planOfBlocks([
      { x: 0, y: 1, z: 0, state: 'minecraft:oak_sign[rotation=0,waterlogged=false]', entity: '{"Text1":"hi"}' },
      { x: 1, y: 1, z: 0, state: 'minecraft:stone' },
    ]),
    { '0,0,0': 'minecraft:stone', '1,0,0': 'minecraft:stone' },
    { stone: 1 },
  );
  const text = await env.build();
  assert.match(text, /施工完成：计划 1 步，放置 1，跳过 0（逐块放置）/);
  assert.match(text, /规划跳过（1 格；蓝图共 2 格，其中已满足 0 格、计划 1 步）：/);
  assert.match(text, /\(0,1,0\) 该方块含方块实体数据，逐块模式无法保留/);
  assert.ok(!env.fake.calls.some((call) => call.includes('0,1,0')), '含方块实体的格子不应进入步骤');
  assert.deepEqual(
    env.fake.calls.filter((call) => call.startsWith('place')),
    ['place 1,1,0'],
  );
  env.cleanup();
});

test('真实执行器：规划跳过明细全部进入回执，不截断', async () => {
  const signs = Array.from({ length: 12 }, (_, i) => ({
    x: i,
    y: 1,
    z: 0,
    state: 'minecraft:oak_sign[rotation=0,waterlogged=false]',
    entity: `{"Text1":"${i}"}`,
  }));
  const env = setup(planOfBlocks([...signs, { x: 0, y: 1, z: 1, state: 'minecraft:stone' }]), {
    '0,0,0': 'minecraft:stone',
    '0,0,1': 'minecraft:stone',
  });
  const text = await env.build();
  assert.match(text, /施工完成：计划 1 步，放置 1，跳过 0（逐块放置）/);
  assert.match(text, /规划跳过（12 格；蓝图共 13 格，其中已满足 0 格、计划 1 步）：/);
  assert.equal((text.match(/逐块模式无法保留/g) ?? []).length, 12);
  for (let i = 0; i < 12; i += 1) {
    assert.ok(text.includes(`(${i},1,0) 该方块含方块实体数据`), `第 ${i} 条规划跳过明细应完整出现`);
  }
  env.cleanup();
});

test('撤销：原状态是小麦时解析为 wheat_seeds 还原', async () => {
  const env = setup(
    planOfBlocks([{ x: 0, y: 1, z: 0, state: 'minecraft:stone' }]),
    { '0,0,0': 'minecraft:stone', '0,1,0': 'minecraft:wheat[age=0]' },
    { stone: 9, wheat_seeds: 9 },
  );
  await env.build();
  assert.equal(env.fake.cells.get('0,1,0'), 'minecraft:stone');
  const before = env.fake.calls.length;
  const text = await env.undo();
  assert.match(text, /还原完成：1 格，跳过 0/);
  assert.ok(env.fake.calls.slice(before).includes('equip wheat_seeds'));
  assert.equal(env.fake.cells.get('0,1,0'), 'minecraft:wheat[age=0]');
  assert.equal(readUndo(join(env.root, 'tower')).length, 0, '全成功应清理快照');
  env.cleanup();
});

test('撤销状态判断按声明状态子集比较：原状态只写 facing=east，放回 outer_left 也算成功', async () => {
  const raw = 'minecraft:oak_stairs[facing=east]';
  const outer = 'minecraft:oak_stairs[facing=east,half=bottom,shape=outer_left,waterlogged=false]';
  const env = setup(
    planOfBlocks([{ x: 0, y: 1, z: 0, state: 'minecraft:stone' }]),
    { '0,0,0': 'minecraft:stone', '0,1,0': raw },
    { stone: 9, oak_stairs: 9 },
  );
  await env.build();
  const originalPlace = env.fake.ops.place;
  env.fake.ops.place = async (pos, state) => {
    await originalPlace(pos, state);
    env.fake.cells.set(key(pos), outer);
  };
  const text = await env.undo();
  assert.equal(text, '还原完成：1 格，跳过 0');
  assert.equal(env.fake.cells.get('0,1,0'), outer);
  env.cleanup();
});

test('撤销：部分成功部分失败保留快照；重试跳过已还原格，只补失败格', async () => {
  const env = setup(
    planOfBlocks([
      { x: 0, y: 1, z: 0, state: 'minecraft:stone' },
      { x: 1, y: 1, z: 0, state: 'minecraft:stone' },
    ]),
    {
      '0,0,0': 'minecraft:stone',
      '1,0,0': 'minecraft:stone',
      '0,1,0': 'minecraft:dirt',
      '1,1,0': 'minecraft:dirt',
    },
    { stone: 9, dirt: 9 },
  );
  await env.build();
  const originalPlace = env.fake.ops.place;
  let corruptOnce = true;
  env.fake.ops.place = async (pos, state) => {
    await originalPlace(pos, state);
    if (corruptOnce && pos.x === 0) {
      corruptOnce = false;
      env.fake.cells.set(key(pos), 'minecraft:coarse_dirt');
    }
  };
  const first = await env.undo();
  assert.equal(first, '还原完成：1 格，跳过 1（现场快照已保留，可重试）');
  assert.equal(env.fake.cells.get('1,1,0'), 'minecraft:dirt');
  assert.equal(env.fake.cells.get('0,1,0'), 'minecraft:coarse_dirt');
  const dir = join(env.root, 'tower');
  assert.equal(readUndo(dir).length, 2);

  const beforeRetry = env.fake.calls.length;
  const retry = await env.undo();
  assert.equal(retry, '还原完成：1 格，跳过 0');
  const retryCalls = env.fake.calls.slice(beforeRetry);
  assert.ok(retryCalls.includes('place 0,1,0'));
  assert.ok(!retryCalls.includes('place 1,1,0'), '已还原格走 alreadyThere 幂等分支，不重复放置');
  assert.equal(env.fake.cells.get('0,1,0'), 'minecraft:dirt');
  assert.equal(env.fake.cells.get('1,1,0'), 'minecraft:dirt');
  assert.equal(readUndo(dir).length, 0);
  env.cleanup();
});

test('撤销：原状态无法解析成物品时跳过，不挖也不乱放，保留快照', async () => {
  const env = setup(
    planOfBlocks([{ x: 0, y: 1, z: 0, state: 'minecraft:stone' }]),
    { '0,0,0': 'minecraft:stone', '0,1,0': 'minecraft:potted_poppy' },
    { stone: 9 },
  );
  await env.build();
  const before = env.fake.calls.length;
  const text = await env.undo();
  assert.match(text, /还原完成：0 格，跳过 1（现场快照已保留，可重试）/);
  assert.deepEqual(env.fake.calls.slice(before), []);
  assert.equal(env.fake.cells.get('0,1,0'), 'minecraft:stone');
  assert.equal(readUndo(join(env.root, 'tower')).length, 1);
  assert.equal(readUndoMode(join(env.root, 'tower')), 'place');
  env.cleanup();
});

test('撤销：不知道 MC 版本时逐块还原直接失败，不挖不动，不删快照', async () => {
  let version: string | null = '1.21.4';
  const env = setup(
    planOfBlocks([{ x: 0, y: 1, z: 0, state: 'minecraft:stone' }]),
    { '0,0,0': 'minecraft:stone', '0,1,0': 'minecraft:dirt' },
    { stone: 9 },
    { mc: () => version },
  );
  await env.build();
  version = null;
  const before = env.fake.calls.length;
  const text = await env.undo();
  assert.match(text, /还原失败：还不知道目标 MC 版本，无法按逐块方式还原/);
  assert.deepEqual(env.fake.calls.slice(before), []);
  assert.equal(env.fake.cells.get('0,1,0'), 'minecraft:stone');
  const dir = join(env.root, 'tower');
  assert.equal(readUndo(dir).length, 1, '版本未知不得删除 undo 日志');
  assert.ok(existsSync(join(dir, 'undo.jsonl')));
  assert.equal(readUndoMode(dir), 'place', '版本未知不得删除模式文件');
  assert.ok(existsSync(join(dir, 'undo.mode')));
  env.cleanup();
});

test('撤销：water_cauldron 原状态无法解析 → 跳过、不挖当前方块、保留快照', async () => {
  const env = setup(
    planOfBlocks([{ x: 0, y: 1, z: 0, state: 'minecraft:stone' }]),
    { '0,0,0': 'minecraft:stone', '0,1,0': 'minecraft:water_cauldron[level=2]' },
    { stone: 9 },
  );
  await env.build();
  assert.equal(env.fake.cells.get('0,1,0'), 'minecraft:stone');
  const before = env.fake.calls.length;
  const text = await env.undo();
  assert.match(text, /还原完成：0 格，跳过 1（现场快照已保留，可重试）/);
  assert.deepEqual(env.fake.calls.slice(before), [], '解析失败必须在挖掘前失败，不破坏当前方块');
  assert.equal(env.fake.cells.get('0,1,0'), 'minecraft:stone');
  const dir = join(env.root, 'tower');
  assert.equal(readUndo(dir).length, 1, '有跳过时保留 undo 日志');
  assert.equal(readUndoMode(dir), 'place', '有跳过时保留模式文件');
  assert.ok(existsSync(join(dir, 'undo.jsonl')));
  assert.ok(existsSync(join(dir, 'undo.mode')));
  env.cleanup();
});

test('撤销：放置后状态不符 → 跳过且保留快照；修复后重试成功并清理', async () => {
  const env = setup(
    planOfBlocks([{ x: 0, y: 1, z: 0, state: 'minecraft:stone' }]),
    { '0,0,0': 'minecraft:stone', '0,1,0': 'minecraft:dirt' },
    { stone: 9, dirt: 9 },
  );
  await env.build();
  assert.equal(env.fake.cells.get('0,1,0'), 'minecraft:stone');

  const originalPlace = env.fake.ops.place;
  let corrupt = true;
  env.fake.ops.place = async (pos, state) => {
    await originalPlace(pos, state);
    if (corrupt) {
      corrupt = false;
      env.fake.cells.set(key(pos), 'minecraft:coarse_dirt');
    }
  };

  const first = await env.undo();
  assert.match(first, /还原完成：0 格，跳过 1（现场快照已保留，可重试）/);
  assert.equal(env.fake.cells.get('0,1,0'), 'minecraft:coarse_dirt');
  const dir = join(env.root, 'tower');
  assert.equal(readUndo(dir).length, 1, '放置后状态不符不得记 restored，也不得清空快照');
  assert.equal(readUndoMode(dir), 'place');

  const retry = await env.undo();
  assert.equal(retry, '还原完成：1 格，跳过 0');
  assert.equal(env.fake.cells.get('0,1,0'), 'minecraft:dirt');
  assert.equal(readUndo(dir).length, 0, '重试全成功后清理快照');
  assert.ok(!existsSync(join(dir, 'undo.jsonl')));
  assert.ok(!existsSync(join(dir, 'undo.mode')));
  env.cleanup();
});

test('撤销：原状态是空气但挖完仍不是空气 → 跳过且保留快照；重试成功清理', async () => {
  const env = setup(
    planOfBlocks([{ x: 0, y: 1, z: 0, state: 'minecraft:stone' }]),
    { '0,0,0': 'minecraft:stone' },
    { stone: 9 },
  );
  await env.build();
  assert.equal(env.fake.cells.get('0,1,0'), 'minecraft:stone');

  const originalDig = env.fake.ops.dig;
  let skipDig = true;
  env.fake.ops.dig = async (pos) => {
    if (skipDig) {
      skipDig = false;
      env.fake.calls.push(`dig-noop ${key(pos)}`);
      return;
    }
    await originalDig(pos);
  };

  const first = await env.undo();
  assert.match(first, /还原完成：0 格，跳过 1（现场快照已保留，可重试）/);
  assert.equal(env.fake.cells.get('0,1,0'), 'minecraft:stone');
  const dir = join(env.root, 'tower');
  assert.equal(readUndo(dir).length, 1);

  const retry = await env.undo();
  assert.equal(retry, '还原完成：1 格，跳过 0');
  assert.equal(env.fake.cells.get('0,1,0'), 'minecraft:air');
  assert.equal(readUndo(dir).length, 0);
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
