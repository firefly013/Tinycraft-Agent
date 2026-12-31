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

test('loaded 扫描旧包装已删除：不再导出 nearestBlocksLoaded（无法区分未知的数组入口）', async () => {
  const ores = await import('../src/body/ores.ts');
  assert.equal('nearestBlocksLoaded' in ores, false);
});

test('loaded 扫描：传给 blockAt/getBlockStateId 的坐标必须是 Vec3（mineflayer 会调 pos.floored）', async () => {
  const { scanLoadedBlocks } = await import('../src/body/ores.ts');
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

  const scan = scanLoadedBlocks(bot, 'oak_log', 1);
  assert.equal(scan.known, true);
  assert.equal(scan.blocks.length, 1);
  assert.equal(scan.blocks[0].name, 'oak_log');
});

test('loaded 扫描：注册表/世界/已加载列不可用或空列时 known=false，不把不可用当 0 个', async () => {
  const { scanLoadedBlocks } = await import('../src/body/ores.ts');
  const baseBot = (): any => ({
    registry: {
      blocksByName: { oak_log: { id: 20 } },
      blocksByStateId: { 100: { id: 20 }, 0: { id: 0 } },
    },
    entity: { position: { x: 0, y: 64, z: 0 } },
    game: { minY: 0 },
    world: {
      getColumns: () => [
        {
          chunkX: 0,
          chunkZ: 0,
          column: {
            sections: [{ palette: [0] }],
            getBlockStateId: () => 0,
          },
        },
      ],
    },
    blockAt: () => null,
  });
  const ok = scanLoadedBlocks(baseBot(), 'oak_log', 1);
  assert.deepEqual(ok, { blocks: [], known: true }, '完整扫描无目标 → 空且已知');

  // 注册表缺失（方块名/状态表读不到）
  const noRegistry = baseBot();
  noRegistry.registry = undefined;
  assert.deepEqual(scanLoadedBlocks(noRegistry, 'oak_log', 1), { blocks: [], known: false });
  const noStateTable = baseBot();
  noStateTable.registry = { blocksByName: { oak_log: { id: 20 } } };
  assert.deepEqual(scanLoadedBlocks(noStateTable, 'oak_log', 1), { blocks: [], known: false });

  // 无 world / 无 getColumns / getColumns 抛错 / 空列
  const noWorld = baseBot();
  noWorld.world = undefined;
  assert.deepEqual(scanLoadedBlocks(noWorld, 'oak_log', 1), { blocks: [], known: false });
  const noColumnsApi = baseBot();
  noColumnsApi.world = {};
  assert.deepEqual(scanLoadedBlocks(noColumnsApi, 'oak_log', 1), { blocks: [], known: false });
  const throwingColumns = baseBot();
  throwingColumns.world = {
    getColumns: () => {
      throw new Error('world unreadable');
    },
  };
  assert.deepEqual(scanLoadedBlocks(throwingColumns, 'oak_log', 1), { blocks: [], known: false });
  const emptyColumns = baseBot();
  emptyColumns.world = { getColumns: () => [] };
  assert.deepEqual(scanLoadedBlocks(emptyColumns, 'oak_log', 1), { blocks: [], known: false });

  // 已加载列没有 sections（空列）→ 不能证明覆盖完整。
  const emptyColumn = baseBot();
  emptyColumn.world = {
    getColumns: () => [{ chunkX: 0, chunkZ: 0, column: { sections: [], getBlockStateId: () => 0 } }],
  };
  assert.deepEqual(scanLoadedBlocks(emptyColumn, 'oak_log', 1), { blocks: [], known: false });
  const missingColumn = baseBot();
  missingColumn.world = { getColumns: () => [{ chunkX: 0, chunkZ: 0, column: null }] };
  assert.deepEqual(scanLoadedBlocks(missingColumn, 'oak_log', 1), { blocks: [], known: false });

  // 自身坐标不可读 / 缺少 minY。
  const noPosition = baseBot();
  noPosition.entity = {};
  assert.deepEqual(scanLoadedBlocks(noPosition, 'oak_log', 1), { blocks: [], known: false });
  const noMinY = baseBot();
  noMinY.game = {};
  assert.deepEqual(scanLoadedBlocks(noMinY, 'oak_log', 1), { blocks: [], known: false });

  // 列状态读取抛错：保留其它已找到的方块，但 known=false。
  const partial = baseBot();
  partial.world = {
    getColumns: () => [
      {
        chunkX: 0,
        chunkZ: 0,
        column: {
          sections: [{ palette: [0, 100] }],
          getBlockStateId: (pos: any) => {
            if (pos.x === 0 && pos.y === 0 && pos.z === 0) return 100;
            if (pos.x === 1 && pos.y === 0 && pos.z === 0) throw new Error('state unreadable');
            return 0;
          },
        },
      },
    ],
  };
  partial.blockAt = (pos: any) =>
    pos.x === 0 && pos.y === 0 && pos.z === 0 ? { name: 'oak_log', position: pos } : null;
  const partialScan = scanLoadedBlocks(partial, 'oak_log', 1);
  assert.equal(partialScan.known, false, '单格状态不可读 → 扫描不完整');
  // 该段不完整，不可缓存，但已找到的方块仍保留。
  assert.equal(partialScan.blocks.length, 1);

  // 找到的最近方块在回读 blockAt 时为 null → known=false（不把读不到当不存在）。
  const unreadableResult = baseBot();
  unreadableResult.world = {
    getColumns: () => [
      {
        chunkX: 0,
        chunkZ: 0,
        column: { sections: [{ palette: [100] }], getBlockStateId: () => 100 },
      },
    ],
  };
  unreadableResult.blockAt = () => null;
  assert.deepEqual(scanLoadedBlocks(unreadableResult, 'oak_log', 1), { blocks: [], known: false });
});
