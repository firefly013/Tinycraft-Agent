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
