/** 液体风险判定：按动作后身体位置做连通性/洪水填充，而不是只看目标邻格。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { digLiquidRisk, liquidReachRisk } from '../src/body/liquid_risk.ts';

type BlockName = string;

function fakeBot(position: { x: number; y: number; z: number }, overrides: Record<string, BlockName>) {
  const blockFor = (name: string, pos: { x: number; y: number; z: number }) => ({
    name,
    boundingBox: name === 'stone' ? 'block' : 'empty',
    position: pos,
  });
  return {
    entity: { position },
    blockAt: (pos: { x: number; y: number; z: number }) => {
      const x = Math.floor(pos.x);
      const y = Math.floor(pos.y);
      const z = Math.floor(pos.z);
      const name = overrides[`${x},${y},${z}`] ?? 'stone';
      return blockFor(name, { x, y, z });
    },
  };
}

test('液体判定：水平通道里隔着的远处水源也会经挖开的格流到脚下', () => {
  const bot = fakeBot(
    { x: 0.5, y: 64, z: 0.5 },
    {
      '0,64,0': 'air',
      '0,65,0': 'air',
      '1,64,0': 'stone', // 要挖开的目标
      '2,64,0': 'air',
      '3,64,0': 'air',
      '4,64,0': 'air',
      '5,64,0': 'air',
      '6,64,0': 'air',
      '7,64,0': 'water',
    },
  );
  const risk = digLiquidRisk(bot, { x: 1, y: 64, z: 0 });
  assert.deepEqual(risk, { kind: 'water', where: '脚下' });
});

test('液体判定：超出水平流动极限的水不会被误报', () => {
  const bot = fakeBot(
    { x: 0.5, y: 64, z: 0.5 },
    {
      '0,64,0': 'air',
      '0,65,0': 'air',
      '1,64,0': 'stone',
      '2,64,0': 'air',
      '3,64,0': 'air',
      '4,64,0': 'air',
      '5,64,0': 'air',
      '6,64,0': 'air',
      '7,64,0': 'air',
      '8,64,0': 'water',
    },
  );
  assert.equal(digLiquidRisk(bot, { x: 1, y: 64, z: 0 }), null);
});

test('液体判定：头顶上方隔着空气柱的水，挖开后也会落到头上', () => {
  const bot = fakeBot(
    { x: 0.5, y: 64, z: 0.5 },
    {
      '0,64,0': 'air',
      '0,65,0': 'air',
      '0,66,0': 'stone', // 要挖开的目标
      '0,67,0': 'air',
      '0,68,0': 'water',
    },
  );
  const risk = digLiquidRisk(bot, { x: 0, y: 66, z: 0 });
  assert.deepEqual(risk, { kind: 'water', where: '头部' });
});

test('液体判定：脚下挖空后坠落路径上的水也会被识别', () => {
  const bot = fakeBot(
    { x: 0.5, y: 64, z: 0.5 },
    {
      '0,64,0': 'air',
      '0,65,0': 'air',
      '0,63,0': 'stone', // 脚下承重方块（要挖开）
      '0,62,0': 'air',
      '0,61,0': 'water',
      '0,60,0': 'stone',
    },
  );
  const risk = digLiquidRisk(bot, { x: 0, y: 63, z: 0 });
  assert.deepEqual(risk, { kind: 'water', where: '脚下' });
});

test('液体判定：实心墙挡住了水，不会误报', () => {
  const bot = fakeBot(
    { x: 0.5, y: 64, z: 0.5 },
    {
      '0,64,0': 'air',
      '0,65,0': 'air',
      '1,64,0': 'stone', // 要挖开的目标
      '2,64,0': 'stone', // 墙
      '3,64,0': 'water',
    },
  );
  assert.equal(digLiquidRisk(bot, { x: 1, y: 64, z: 0 }), null);
});

test('液体判定：自己已经泡在水里的脚格不算“挖开导致的新接触”', () => {
  const bot = fakeBot(
    { x: 0.5, y: 64, z: 0.5 },
    {
      '0,64,0': 'water',
      '0,65,0': 'air',
      '1,64,0': 'stone',
    },
  );
  assert.equal(digLiquidRisk(bot, { x: 1, y: 64, z: 0 }), null);
});

test('液体判定：搜索预算耗尽返回 unknown 风险，不能按无风险处理', () => {
  const blockAt = (pos: unknown) => ({ name: 'air', boundingBox: 'empty', position: pos });
  const risk = liquidReachRisk({
    blockAt,
    bodyCells: [{ x: 0, y: 64, z: 0, where: '脚下' }],
    maxVisited: 1,
  });
  assert.equal(risk?.kind, 'unknown');
  assert.equal(risk?.where, '脚下');
});

test('默认不设访问格数上限：开阔平地完整判定返回安全而不是 unknown，同一格只读一次', () => {
  const AIR = { name: 'air', boundingBox: 'empty' };
  const STONE = { name: 'stone', boundingBox: 'block' };
  const reads = new Map<string, number>();
  const blockAt = (x: number, y: number, z: number) => {
    const key = `${x},${y},${z}`;
    reads.set(key, (reads.get(key) ?? 0) + 1);
    return y === 63 ? STONE : AIR;
  };
  const risk = liquidReachRisk({
    blockAt,
    bodyCells: [{ x: 0, y: 64, z: 0, where: '脚下' }],
  });
  assert.equal(risk, null, '开阔平地没有液源，不能因隐含预算把安全格误判 unknown');
  let total = 0;
  for (const count of reads.values()) {
    assert.equal(count, 1, '单次调用内同一格最多向 blockAt 读一次');
    total += count;
  }
  assert.ok(total > 1000, '仍做完整洪水判定（展开水平 7 格与向上 24 格），不是邻格近似');
  assert.ok(total < 6000, `完整判定配合单格缓存后读取次数应显著下降，实际 ${total}`);
});

test('完整判定性能基准：开阔平地单次调用耗时合理且不随访问格数误拒', () => {
  const AIR = { name: 'air', boundingBox: 'empty' };
  const STONE = { name: 'stone', boundingBox: 'block' };
  const blockAt = (_x: number, y: number) => (y === 63 ? STONE : AIR);
  const input = {
    blockAt,
    bodyCells: [{ x: 0, y: 64, z: 0, where: '脚下' as const }],
  };
  liquidReachRisk(input); // 预热
  const rounds = 10;
  const started = Date.now();
  for (let i = 0; i < rounds; i += 1) {
    assert.equal(liquidReachRisk(input), null);
  }
  const averageMs = (Date.now() - started) / rounds;
  // 阈值只防退化回毛刺/超时级实现，真实平均值远低于此（实测见报告）。
  assert.ok(averageMs < 50, `开阔平地完整判定平均耗时过高：${averageMs.toFixed(2)}ms`);
});

test('显式 maxHorizontal 仍按调用方参数截断；默认水与岩浆共用 7 格水平预算（岩浆偏保守）', () => {
  const AIR = { name: 'air', boundingBox: 'empty' };
  const STONE = { name: 'stone', boundingBox: 'block' };
  const WATER = { name: 'water', boundingBox: 'empty' };
  const LAVA = { name: 'lava', boundingBox: 'empty' };
  // 水平 4 格水源：maxHorizontal 默认 7 检出；显式 3 不检出。
  const blockAt = (x: number, y: number, z: number) => {
    if (y === 63) return STONE;
    if (x === 4 && y === 64 && z === 0) return WATER;
    return AIR;
  };
  assert.deepEqual(liquidReachRisk({ blockAt, bodyCells: [{ x: 0, y: 64, z: 0, where: '脚下' }] }), {
    kind: 'water',
    where: '脚下',
  });
  assert.equal(liquidReachRisk({ blockAt, bodyCells: [{ x: 0, y: 64, z: 0, where: '脚下' }], maxHorizontal: 3 }), null);

  // 岩浆在 4 格水平处当前也按 maxHorizontal=7 检出（实现与水共用预算，比岩浆实际 3 格保守）。
  const lavaBlockAt = (x: number, y: number, z: number) => {
    if (y === 63) return STONE;
    if (x === 4 && y === 64 && z === 0) return LAVA;
    return AIR;
  };
  assert.deepEqual(liquidReachRisk({ blockAt: lavaBlockAt, bodyCells: [{ x: 0, y: 64, z: 0, where: '脚下' }] }), {
    kind: 'lava',
    where: '脚下',
  });
});
