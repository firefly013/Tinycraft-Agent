/** 命令施工执行器与撤销：分批发送、世界校验、超长、续做、越界。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createBuildPrimitives } from '../src/body/build.ts';
import { readUndo } from '../src/body/undo.ts';
import type { EmitCommand, EmitPlan } from '../src/body/mcbuild.ts';

/** 把假世界里的状态串拆成 block.name 与 block.getProperties()（stateOf 会拼回 name[props]）。 */
function parseWorldState(state: string): { name: string; props: Record<string, string> } {
  const text = state.replace(/^minecraft:/, '');
  const open = text.indexOf('[');
  if (open < 0) return { name: text, props: {} };
  const props: Record<string, string> = {};
  const body = text.slice(open + 1, text.endsWith(']') ? -1 : undefined);
  for (const pair of body.split(',')) {
    const [key, value] = pair.split('=');
    if (key != null && value != null) props[key] = value;
  }
  return { name: text.slice(0, open), props };
}

/**
 * 假世界：模拟服务器命令执行器——/setblock 真的改世界（replace 语义）；
 * rejectCommands 模拟"无权限/命令被拒"（命令发了但世界不变）。
 * blockAt 返回带完整属性的方块对象，stateOf 会拼回 `name[props]`，与真实世界同构。
 * 校验机制读世界（blockAt）而不是服务器回执文本，所以这里没有 message 监听通道。
 */
function worldBot(options: { rejectCommands?: boolean } = {}) {
  const sent: string[] = [];
  const world = new Map<string, string>();
  return {
    sent,
    world,
    chat(message: string) {
      sent.push(message);
      if (options.rejectCommands === true && message.startsWith('/') && !message.startsWith('/forceload')) return;
      const parts = message.split(' ');
      if (parts[0] === '/setblock') {
        const state = parts[4].split('{')[0];
        world.set(`${parts[1]},${parts[2]},${parts[3]}`, /^minecraft:/.test(state) ? state : `minecraft:${state}`);
      }
    },
    on: () => {},
    removeListener: () => {},
    blockAt(position: { x: number; y: number; z: number }): {
      name: string;
      getProperties: () => Record<string, string>;
    } | null {
      const state = world.get(`${position.x},${position.y},${position.z}`) ?? 'air';
      const { name, props } = parseWorldState(state);
      return { name, getProperties: () => ({ ...props }) };
    },
  };
}

function setblockCommands(count: number): EmitCommand[] {
  return Array.from({ length: count }, (_, i) => ({
    text: `/setblock ${i} 64 0 minecraft:stone replace`,
    state: 'minecraft:stone',
    region: { x1: i, y1: 64, z1: 0, x2: i, y2: 64, z2: 0 },
  }));
}

function planWith(commands: EmitCommand[], overrides: Partial<EmitPlan> = {}): EmitPlan {
  const blocks = commands.map((command) => ({
    x: command.region.x1,
    y: command.region.y1,
    z: command.region.z1,
    state: command.state,
  }));
  return {
    ok: true,
    size: { x: 3, y: 1, z: 3 },
    origin: { x: 0, y: 0, z: 0 },
    commands,
    blocks,
    stats: {
      cells: 9,
      nonAir: blocks.length,
      states: 1,
      fills: 0,
      setblocks: blocks.length,
      entities: 0,
      commands: commands.length,
      maxCommandLength: 60,
      maxCommandChars: 256,
      tooLong: 0,
    },
    forceload: { x1: 0, z1: 0, x2: 2, z2: 2 },
    tooLong: [],
    ...overrides,
  };
}

function setup(plan: EmitPlan, options: { batchSize?: number; rejectCommands?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'tc-build-'));
  const dir = join(root, 'tower');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'plan.schem'), 'x');
  const bot = worldBot(options.rejectCommands == null ? {} : { rejectCommands: options.rejectCommands });
  const checkpoints: unknown[] = [];
  const primitives = createBuildPrimitives(bot, {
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
    batchSize: options.batchSize ?? 10,
    throttleMs: 0,
  });
  const context = {
    signal: new AbortController().signal,
    checkpoint: (value: unknown) => checkpoints.push(value),
  };
  return {
    root,
    bot,
    checkpoints,
    build: (args: Record<string, unknown> = {}) =>
      primitives.BuildAt({ blueprint: 'tower', x: 0, y: 64, z: 0, ...args }, context),
    resume: (checkpoint: unknown, args: Record<string, unknown> = {}) =>
      primitives.BuildAt.resume!({ blueprint: 'tower', x: 0, y: 64, z: 0, ...args }, context, checkpoint),
    undo: (args: Record<string, unknown> = {}) => primitives.UndoBuild({ blueprint: 'tower', ...args }, context),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

test('命令执行器：按批发送、每批世界校验通过才报检查点、前后 forceload', async () => {
  const env = setup(planWith(setblockCommands(25)));
  const text = await env.build({ mode: 'command' });
  const setblocks = env.bot.sent.filter((line) => line.startsWith('/setblock'));
  assert.equal(setblocks.length, 25);
  assert.ok(env.bot.sent[0].startsWith('/forceload add'));
  assert.ok(env.bot.sent.at(-1)?.startsWith('/forceload remove'));
  assert.deepEqual(env.checkpoints, [
    { mode: 'command', index: 1 },
    { mode: 'command', index: 2 },
    { mode: 'command', index: 3 },
  ]);
  assert.match(text, /施工完成/);
  assert.match(text, /全部 3 批校验通过/);
  assert.match(text, /25 格/);
  env.cleanup();
});

test('命令执行器：世界校验失败 → 中止并事实型报告（不再读服务器回执文本）', async () => {
  const env = setup(planWith(setblockCommands(25)), { rejectCommands: true });
  const text = await env.build({ mode: 'command' });
  assert.match(text, /校验失败/);
  assert.match(text, /10\/10 格与计划不符/);
  assert.match(text, /\(0,64,0\) 预期 minecraft:stone，实际 air/);
  // 第一批失败即停：25 条只发了第一批的 10 条。
  assert.equal(env.bot.sent.filter((line) => line.startsWith('/setblock')).length, 10);
  // 校验没过就没有检查点：续做语义是"已校验批次"。
  assert.deepEqual(env.checkpoints, []);
  env.cleanup();
});

test('命令执行器：超长命令计划 ok=false 直接拒绝，一条都不发', async () => {
  const plan = planWith(setblockCommands(1), {
    ok: false,
    stats: {
      cells: 1,
      nonAir: 1,
      states: 1,
      fills: 0,
      setblocks: 1,
      entities: 0,
      commands: 1,
      maxCommandLength: 300,
      maxCommandChars: 256,
      tooLong: 1,
    },
    tooLong: ['/setblock ...'],
  });
  const env = setup(plan);
  await assert.rejects(() => env.build({ mode: 'command' }), /施工计划不可执行：有 1 条命令超过 256 字符/);
  assert.equal(env.bot.sent.length, 0);
  env.cleanup();
});

test('命令执行器：超长文案使用计划给的 maxCommandChars，不写死 256', async () => {
  const base = planWith(setblockCommands(1));
  const plan: EmitPlan = {
    ...base,
    ok: false,
    stats: { ...base.stats, maxCommandLength: 300, maxCommandChars: 512, tooLong: 1 },
    tooLong: ['/setblock ...'],
  };
  const env = setup(plan);
  await assert.rejects(() => env.build({ mode: 'command' }), /施工计划不可执行：有 1 条命令超过 512 字符/);
  assert.equal(env.bot.sent.length, 0);
  env.cleanup();
});

test('命令执行器：plan.ok=false 且 tooLong=0 → 明确报未标记 ok=true，不误报 0 条超长', async () => {
  const base = planWith(setblockCommands(1));
  const plan: EmitPlan = { ...base, ok: false };
  const env = setup(plan);
  await assert.rejects(
    () => env.build({ mode: 'command' }),
    /施工计划不可执行：施工计划未标记 ok=true（检查 mc-build 版本是否配套）/,
  );
  assert.equal(env.bot.sent.length, 0);
  env.cleanup();
});

test('命令执行器：旧版 mc-build 计划缺 ok 字段 → 明确报契约不配套', async () => {
  const base = planWith(setblockCommands(1));
  const legacy = { ...base } as Partial<EmitPlan>;
  delete legacy.ok;
  const env = setup(legacy as EmitPlan);
  await assert.rejects(
    () => env.build({ mode: 'command' }),
    /施工计划不可执行：施工计划未标记 ok=true（检查 mc-build 版本是否配套）/,
  );
  assert.equal(env.bot.sent.length, 0);
  env.cleanup();
});

test('命令执行器：旧计划缺 ok 但 tooLong>0 → 仍用精确超长文案', async () => {
  const base = planWith(setblockCommands(1));
  const legacy = {
    ...base,
    stats: { ...base.stats, maxCommandLength: 300, maxCommandChars: 512, tooLong: 2 },
    tooLong: ['/setblock ...', '/setblock ...'],
  } as Partial<EmitPlan>;
  delete legacy.ok;
  const env = setup(legacy as EmitPlan);
  await assert.rejects(() => env.build({ mode: 'command' }), /施工计划不可执行：有 2 条命令超过 512 字符/);
  assert.equal(env.bot.sent.length, 0);
  env.cleanup();
});

test('续做：从检查点的批次接着发，不重发前面的批次', async () => {
  const env = setup(planWith(setblockCommands(25)));
  await env.resume({ mode: 'command', index: 2 });
  assert.equal(env.bot.sent.filter((line) => line.startsWith('/setblock')).length, 5);
  env.cleanup();
});

test('蓝图 id 越出蓝图根目录：施工和撤销都直接拒绝', async () => {
  const env = setup(planWith([]));
  await assert.rejects(() => env.build({ blueprint: '../outside', mode: 'command' }), /蓝图 id 越界/);
  await assert.rejects(() => env.undo({ blueprint: '../outside' }), /蓝图 id 越界/);
  assert.equal(env.bot.sent.length, 0);
  env.cleanup();
});

test('蓝图缺 plan.schem：明确报错', async () => {
  const env = setup(planWith([]));
  await assert.rejects(() => env.build({ blueprint: 'missing', mode: 'command' }), /没有 plan\.schem/);
  env.cleanup();
});

test('校验明细：单格不符时报告坐标、预期与实际', async () => {
  const env = setup(planWith(setblockCommands(3)));
  const original = env.bot.chat.bind(env.bot);
  env.bot.chat = (message: string) => {
    if (message.startsWith('/setblock 1 64 0')) return; // 这一条服务器没有执行
    original(message);
  };
  const text = await env.build({ mode: 'command' });
  assert.match(text, /1\/3 格与计划不符/);
  assert.match(text, /\(1,64,0\) 预期 minecraft:stone，实际 air/);
  env.cleanup();
});

test('校验：blockAt 返回 null（区块未加载）→ 计为不符并如实报告', async () => {
  const env = setup(planWith(setblockCommands(2)));
  env.bot.blockAt = () => null;
  const text = await env.build({ mode: 'command' });
  assert.match(text, /区块未加载/);
  env.cleanup();
});

test('命令施工的撤销：按快照用 /setblock 逐格恢复', async () => {
  const env = setup(planWith(setblockCommands(4)));
  await env.build({ mode: 'command' });
  const text = await env.undo();
  assert.match(text, /还原完成：4 格（命令）/);
  assert.equal(env.bot.sent.filter((line) => line.includes('minecraft:air')).length, 4);
  env.cleanup();
});

test('续做不清空施工前快照：撤销仍能还原早先批次改过的格', async () => {
  const env = setup(planWith(setblockCommands(4)));
  await env.build({ mode: 'command' });
  // 模拟抢占发生在全部批次之后：世界已满足计划，从检查点 index=4 续做。
  const resumed = await env.resume({ mode: 'command', index: 4 });
  assert.match(resumed, /施工完成/);
  const text = await env.undo();
  assert.match(text, /还原完成：4 格（命令）/);
  for (let i = 0; i < 4; i += 1) {
    assert.equal(env.bot.world.get(`${i},64,0`), 'minecraft:air', `第 ${i} 格应还原为空气`);
  }
  env.cleanup();
});

test('快照只记真正不满足目标状态的格：施工前已满足的格不进撤销', async () => {
  const env = setup(planWith(setblockCommands(2)));
  env.bot.world.set('0,64,0', 'minecraft:stone');
  env.bot.world.set('1,64,0', 'minecraft:stone');
  await env.build({ mode: 'command' });
  const text = await env.undo();
  assert.match(text, /没有可还原的现场/);
  env.cleanup();
});

test('命令校验按声明状态子集比较：蓝图只写 facing=east，世界自动 shape=outer_left 仍通过', async () => {
  const raw = 'minecraft:oak_stairs[facing=east]';
  const outer = 'minecraft:oak_stairs[facing=east,half=bottom,shape=outer_left,waterlogged=false]';
  const plan = planWith([
    {
      text: `/setblock 0 64 0 ${raw} replace`,
      state: raw,
      region: { x1: 0, y1: 64, z1: 0, x2: 0, y2: 64, z2: 0 },
    },
  ]);
  const env = setup(plan);
  env.bot.world.set('0,64,0', outer);
  const original = env.bot.chat.bind(env.bot);
  env.bot.chat = (message: string) => {
    if (message.startsWith('/setblock 0 64 0')) return; // 世界保留自动计算的 outer_left
    original(message);
  };
  const text = await env.build({ mode: 'command' });
  assert.match(text, /施工完成/);
  assert.match(text, /1 格/);
  assert.ok(!text.includes('校验失败'));
  env.cleanup();
});

test('命令校验：蓝图声明 facing=east，世界 facing=west 判不符', async () => {
  const raw = 'minecraft:oak_stairs[facing=east]';
  const west = 'minecraft:oak_stairs[facing=west,half=bottom,shape=outer_left,waterlogged=false]';
  const plan = planWith([
    {
      text: `/setblock 0 64 0 ${raw} replace`,
      state: raw,
      region: { x1: 0, y1: 64, z1: 0, x2: 0, y2: 64, z2: 0 },
    },
  ]);
  const env = setup(plan);
  env.bot.world.set('0,64,0', west);
  const original = env.bot.chat.bind(env.bot);
  env.bot.chat = (message: string) => {
    if (message.startsWith('/setblock 0 64 0')) return;
    original(message);
  };
  const text = await env.build({ mode: 'command' });
  assert.match(text, /校验失败/);
  assert.match(text, /1\/1 格与计划不符/);
  assert.ok(text.includes(`预期 ${raw}`));
  assert.match(text, /实际 oak_stairs\[facing=west/);
  env.cleanup();
});

test('命令校验：蓝图显式声明 shape=straight 时，世界 outer_left 判不符', async () => {
  const declared = 'minecraft:oak_stairs[facing=east,shape=straight]';
  const outer = 'minecraft:oak_stairs[facing=east,half=bottom,shape=outer_left,waterlogged=false]';
  const plan = planWith([
    {
      text: `/setblock 0 64 0 ${declared} replace`,
      state: declared,
      region: { x1: 0, y1: 64, z1: 0, x2: 0, y2: 64, z2: 0 },
    },
  ]);
  const env = setup(plan);
  env.bot.world.set('0,64,0', outer);
  const original = env.bot.chat.bind(env.bot);
  env.bot.chat = (message: string) => {
    if (message.startsWith('/setblock 0 64 0')) return; // 模拟服务器保留原非默认 shape
    original(message);
  };
  const text = await env.build({ mode: 'command' });
  assert.match(text, /校验失败/);
  assert.match(text, /1\/1 格与计划不符/);
  assert.ok(text.includes(`预期 ${declared}`));
  assert.match(text, /实际 oak_stairs\[facing=east,half=bottom,shape=outer_left,waterlogged=false\]/);
  env.cleanup();
});

test('施工前快照用 fullState 比较：世界非默认 shape 记入撤销，完整默认态不记', async () => {
  const raw = 'minecraft:oak_stairs[facing=east]';
  const full = 'minecraft:oak_stairs[facing=east,half=bottom,shape=straight,waterlogged=false]';
  const outer = 'minecraft:oak_stairs[facing=east,half=bottom,shape=outer_left,waterlogged=false]';
  const commands: EmitCommand[] = [
    {
      text: `/setblock 0 64 0 ${raw} replace`,
      state: raw,
      region: { x1: 0, y1: 64, z1: 0, x2: 0, y2: 64, z2: 0 },
    },
    {
      text: `/setblock 1 64 0 ${raw} replace`,
      state: raw,
      region: { x1: 1, y1: 64, z1: 0, x2: 1, y2: 64, z2: 0 },
    },
  ];
  const base = planWith(commands);
  const plan: EmitPlan = {
    ...base,
    blocks: [
      { x: 0, y: 64, z: 0, state: raw, fullState: full },
      { x: 1, y: 64, z: 0, state: raw, fullState: full },
    ],
  };
  const env = setup(plan);
  env.bot.world.set('0,64,0', outer);
  env.bot.world.set('1,64,0', full);
  const text = await env.build({ mode: 'command' });
  assert.match(text, /施工完成/);
  const records = readUndo(join(env.root, 'tower'));
  assert.equal(records.length, 1);
  assert.equal(records[0].state, 'oak_stairs[facing=east,half=bottom,shape=outer_left,waterlogged=false]');
  env.cleanup();
});

test('forceload 拆分：施工与撤销共用同一分块规则（16 格区间、前后成对清理）', async () => {
  const commands: EmitCommand[] = [
    {
      text: '/setblock 0 64 0 minecraft:stone replace',
      state: 'minecraft:stone',
      region: { x1: 0, y1: 64, z1: 0, x2: 0, y2: 64, z2: 0 },
    },
    {
      text: '/setblock 20 64 0 minecraft:stone replace',
      state: 'minecraft:stone',
      region: { x1: 20, y1: 64, z1: 0, x2: 20, y2: 64, z2: 0 },
    },
  ];
  const env = setup(planWith(commands, { forceload: { x1: 0, z1: 0, x2: 20, z2: 5 } }));
  await env.build({ mode: 'command' });
  assert.deepEqual(
    env.bot.sent.filter((line) => line.startsWith('/forceload add')),
    ['/forceload add 0 0 15 5', '/forceload add 15 0 20 5'],
  );
  assert.deepEqual(
    env.bot.sent.filter((line) => line.startsWith('/forceload remove')),
    ['/forceload remove 0 0 15 5', '/forceload remove 15 0 20 5'],
  );
  env.bot.sent.length = 0;
  await env.undo();
  assert.deepEqual(
    env.bot.sent.filter((line) => line.startsWith('/forceload add')),
    ['/forceload add 0 0 15 0', '/forceload add 15 0 20 0'],
  );
  assert.deepEqual(
    env.bot.sent.filter((line) => line.startsWith('/forceload remove')),
    ['/forceload remove 0 0 15 0', '/forceload remove 15 0 20 0'],
  );
  env.cleanup();
});
