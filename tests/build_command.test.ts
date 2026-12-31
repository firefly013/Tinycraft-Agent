/** 命令施工执行器与撤销：分批发送、世界校验、超长、续做、越界。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createBuildPrimitives } from '../src/body/build.ts';
import type { EmitCommand, EmitPlan } from '../src/body/mcbuild.ts';

/**
 * 假世界：模拟服务器命令执行器——/setblock 真的改世界（replace 语义）；
 * rejectCommands 模拟"无权限/命令被拒"（命令发了但世界不变）。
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
      if (parts[0] === '/setblock') world.set(`${parts[1]},${parts[2]},${parts[3]}`, parts[4].split('{')[0]);
    },
    on: () => {},
    removeListener: () => {},
    blockAt(position: { x: number; y: number; z: number }): { name: string } | null {
      const state = world.get(`${position.x},${position.y},${position.z}`);
      // 名字级模拟：satisfiesState 只比较目标里写明的属性。
      return { name: state == null ? 'air' : state.replace(/^minecraft:/, '').split('[')[0] };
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

test('命令执行器：超长命令直接拒绝，一条都不发', async () => {
  const plan = planWith(setblockCommands(1), {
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
  await assert.rejects(() => env.build({ mode: 'command' }), /超过 256/);
  assert.equal(env.bot.sent.length, 0);
  env.cleanup();
});

test('命令执行器：超长文案使用计划给的 maxCommandChars，不写死 256', async () => {
  const base = planWith(setblockCommands(1));
  const plan: EmitPlan = {
    ...base,
    stats: { ...base.stats, maxCommandLength: 300, maxCommandChars: 512, tooLong: 1 },
    tooLong: ['/setblock ...'],
  };
  const env = setup(plan);
  await assert.rejects(() => env.build({ mode: 'command' }), /超过 512 字符/);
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
