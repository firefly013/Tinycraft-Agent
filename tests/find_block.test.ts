/** findBlock：已加载区块扫描与模型回执。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { describeFindBlock } from '../src/body/ores.ts';

function makeBot(hits: Array<{ x: number; y: number; z: number }>, known = ['nether_bricks', 'spawner']): any {
  const blocksByName: Record<string, { id: number }> = {};
  known.forEach((name, index) => {
    blocksByName[name] = { id: index + 1 };
  });
  let lastRadius = 0;
  return {
    registry: { blocksByName },
    entity: { position: { x: 0.5, y: 64, z: 0.5 } },
    findBlocks: (options: { maxDistance: number }) => {
      lastRadius = options.maxDistance;
      return hits.map((hit) => ({ ...hit }));
    },
    blockAt: (position: { x: number; y: number; z: number }) => ({
      name: 'nether_bricks',
      position,
    }),
    lastRadius: () => lastRadius,
  };
}

test('findBlock：返回坐标、距离、方向，并把半径透传给 findBlocks', () => {
  const bot = makeBot([{ x: 10, y: 64, z: 0 }]);
  const text = describeFindBlock(bot, 'nether_bricks', 32);
  assert.match(text, /\(10, 64, 0\)/);
  assert.match(text, /距离/);
  assert.match(text, /东/);
  assert.equal(bot.lastRadius(), 32);
});

test('findBlock：未知方块名和“没找到”分开报', () => {
  const bot = makeBot([]);
  assert.match(describeFindBlock(bot, 'not_a_block', 32), /没有叫 not_a_block 的方块/);
  assert.match(describeFindBlock(bot, 'nether_bricks', 32), /半径 32 内已加载区块没有 nether_bricks/);
});

test('findBlock：空名字给可行动的提示', () => {
  const bot = makeBot([]);
  assert.match(describeFindBlock(bot, '', 32), /需要方块 id/);
});

test('minecraft: 前缀名与不带前缀回执一致', () => {
  // 归一化唯一真源在身体（describeFindBlock 剥 minecraft: 前缀）；大脑侧不再剥。
  const bot = makeBot([{ x: 10, y: 64, z: 0 }]);
  assert.equal(describeFindBlock(bot, 'minecraft:nether_bricks', 32), describeFindBlock(bot, 'nether_bricks', 32));
});
