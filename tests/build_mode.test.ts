/** 施工模式选择：command 是默认乐观模式，世界校验定成败；被拒自动降级 place（去文本匹配 B 阶段）。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createBuildPrimitives } from '../src/body/build.ts';
import type { PlaceOps, Pos } from '../src/body/place_bot.ts';
import type { EmitBlock, EmitPlan } from '../src/body/mcbuild.ts';
import { readUndoMode } from '../src/body/undo.ts';

/** 假世界：/setblock 真的改世界；rejectCommands 模拟"无权限/命令被拒"。 */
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
    blockAt(position: { x: number; y: number; z: number }) {
      const state = world.get(`${position.x},${position.y},${position.z}`);
      return { name: state == null ? 'air' : state.replace(/^minecraft:/, '').split('[')[0] };
    },
  };
}

function planOfBlocks(blocks: EmitBlock[]): EmitPlan {
  return {
    size: { x: 1, y: 1, z: 1 },
    origin: { x: 0, y: 0, z: 0 },
    commands: blocks.map((block) => ({
      text: `/setblock ${block.x} ${block.y} ${block.z} ${block.state} replace`,
      state: block.state,
      region: { x1: block.x, y1: block.y, z1: block.z, x2: block.x, y2: block.y, z2: block.z },
    })),
    blocks,
    stats: {
      cells: 1,
      nonAir: blocks.length,
      states: 1,
      fills: 0,
      setblocks: blocks.length,
      entities: 0,
      commands: blocks.length,
      maxCommandLength: 40,
      tooLong: 0,
    },
    forceload: { x1: 0, z1: 0, x2: 0, z2: 0 },
    tooLong: [],
  };
}

function placeOps(initial: Record<string, string>, inventory: Record<string, number>) {
  const cells = new Map<string, string>(Object.entries(initial));
  const calls: string[] = [];
  const key = (pos: Pos): string => `${pos.x},${pos.y},${pos.z}`;
  const ops: PlaceOps = {
    stateAt: (pos) => cells.get(key(pos)) ?? 'minecraft:air',
    solidAt: (pos) => (cells.get(key(pos)) ?? 'minecraft:air') !== 'minecraft:air',
    inventory: () => inventory,
    dig: async (pos) => {
      calls.push(`dig ${key(pos)}`);
      cells.set(key(pos), 'minecraft:air');
    },
    equip: async (item) => {
      calls.push(`equip ${item}`);
    },
    reach: async (pos) => {
      calls.push(`reach ${key(pos)}`);
    },
    place: async (pos, state) => {
      calls.push(`place ${key(pos)}`);
      cells.set(key(pos), state);
    },
    stop: () => {},
  };
  return { ops, cells, calls };
}

function setup(plan: EmitPlan, options: { rejectCommands?: boolean; ops?: PlaceOps } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'tc-mode-'));
  const dir = join(root, 'tower');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'plan.schem'), 'x');
  const bot = worldBot(options.rejectCommands == null ? {} : { rejectCommands: options.rejectCommands });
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
    throttleMs: 0,
    ...(options.ops == null ? {} : { placeOps: options.ops }),
  });
  const checkpoints: unknown[] = [];
  const context = {
    signal: new AbortController().signal,
    checkpoint: (value: unknown) => checkpoints.push(value),
  };
  return {
    root,
    bot,
    checkpoints,
    build: (args: Record<string, unknown> = {}) =>
      primitives.BuildAt({ blueprint: 'tower', x: 0, y: 0, z: 0, ...args }, context),
    resume: (checkpoint: unknown, args: Record<string, unknown> = {}) =>
      primitives.BuildAt.resume!({ blueprint: 'tower', x: 0, y: 0, z: 0, ...args }, context, checkpoint),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

const STONE = [{ x: 0, y: 0, z: 0, state: 'minecraft:stone' }];

test('默认模式：command + 世界配合 → 施工完成；不再用 /seed 探测权限', async () => {
  const env = setup(planOfBlocks(STONE));
  const text = await env.build();
  assert.match(text, /命令模式/);
  assert.ok(env.bot.sent.some((line) => line.startsWith('/setblock')));
  assert.ok(!env.bot.sent.includes('/seed'), 'probeOp 已删除：不再发 /seed 探测');
  assert.equal(env.bot.world.get('0,0,0'), 'minecraft:stone');
  env.cleanup();
});

test('默认模式：command 被世界拒绝 → 自动降级逐块放置，报告含两个事实', async () => {
  const ops = placeOps({ '0,-1,0': 'minecraft:stone' }, { stone: 4 });
  const env = setup(planOfBlocks(STONE), { rejectCommands: true, ops: ops.ops });
  const text = await env.build();
  assert.match(text, /校验失败/, '命令模式失败的事实');
  assert.match(text, /逐块放置/, '降级行为');
  assert.ok(ops.calls.includes('place 0,0,0'), '降级后真的完成了逐块放置');
  assert.ok(
    env.checkpoints.some((cp) => typeof cp === 'object' && cp != null && (cp as { mode?: unknown }).mode === 'place'),
    '降级时立即落 place 模式检查点，抢占后续做不回命令模式',
  );
  env.cleanup();
});

test('显式 mode=command：校验失败不降级，事实型报告', async () => {
  const ops = placeOps({ '0,-1,0': 'minecraft:stone' }, { stone: 4 });
  const env = setup(planOfBlocks(STONE), { rejectCommands: true, ops: ops.ops });
  const text = await env.build({ mode: 'command' });
  assert.match(text, /校验失败/);
  assert.ok(!text.includes('逐块放置'), '显式要求命令模式：失败也不擅自降级');
  assert.deepEqual(ops.calls, [], 'place 执行器完全没被碰');
  env.cleanup();
});

test('显式 mode=place：直接逐块放置，不发命令', async () => {
  const ops = placeOps({ '0,-1,0': 'minecraft:stone' }, { stone: 4 });
  const env = setup(planOfBlocks(STONE), { ops: ops.ops });
  const text = await env.build({ mode: 'place' });
  assert.match(text, /逐块放置/);
  assert.ok(!env.bot.sent.some((line) => line.startsWith('/setblock')));
  assert.ok(ops.calls.includes('place 0,0,0'));
  env.cleanup();
});

test('续做：place 检查点走逐块，不回命令模式', async () => {
  const ops = placeOps({ '0,-1,0': 'minecraft:stone' }, { stone: 4 });
  const env = setup(planOfBlocks(STONE), { ops: ops.ops });
  await env.resume({ mode: 'place', index: 0 });
  assert.ok(ops.calls.includes('place 0,0,0'), 'place 检查点续做逐块');
  assert.ok(!env.bot.sent.some((line) => line.startsWith('/setblock')), 'checkpoint.mode=place 不得回命令模式');
  env.cleanup();
});

test('降级后撤销标记变 place：无 op 也能还原', async () => {
  const ops = placeOps({ '0,-1,0': 'minecraft:stone' }, { stone: 4 });
  const env = setup(planOfBlocks(STONE), { rejectCommands: true, ops: ops.ops });
  await env.build();
  assert.equal(
    readUndoMode(join(env.root, 'tower')),
    'place',
    '降级施工后必须用 place 式还原——无 op 时 /setblock 式还原走不通',
  );
  env.cleanup();
});
