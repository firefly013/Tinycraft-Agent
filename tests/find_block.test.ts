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

test('loaded 扫描：传给 blockAt/getBlockStateId 的坐标必须是 Vec3（mineflayer 会调 pos.floored）', async () => {
  const { nearestBlocksLoaded } = await import('../src/body/ores.ts');
  const logId = 20;
  const logState = 100;
  const logPos = { x: 85, y: 3, z: 3 };
  const bot: any = {
    registry: {
      blocksByName: { oak_log: { id: logId } },
      blocksByStateId: { [logState]: { id: logId }, 0: { id: 0 } },
    },
    entity: { position: { x: 0, y: 64, z: 0 } },
    game: { minY: 0 },
    world: {
      getColumns: () => [
        {
          chunkX: 5,
          chunkZ: 0,
          column: {
            sections: [{ palette: [logState] }],
            getBlockStateId: (pos: any) => {
              if (typeof pos.floored !== 'function') throw new TypeError('pos.floored is not a function');
              return pos.x === logPos.x && pos.y === logPos.y && pos.z === logPos.z ? logState : 0;
            },
          },
        },
      ],
    },
    blockAt: (pos: any) => {
      if (typeof pos.floored !== 'function') throw new TypeError('pos.floored is not a function');
      return pos.x === logPos.x && pos.y === logPos.y && pos.z === logPos.z ? { name: 'oak_log', position: pos } : null;
    },
  };

  const blocks = nearestBlocksLoaded(bot, 'oak_log', 1);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].name, 'oak_log');
});
