/** 工作台查找与放置：贴身 4 格放不下时要在附近找合法空位，放不下要说清原因。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { findCraftingTable } from '../src/body/crafting.ts';

function tableBot(options: {
  airCells?: ReadonlyArray<{ x: number; y: number; z: number }>;
  failFirstPlace?: boolean;
}): { bot: any; placed: Array<{ x: number; y: number; z: number }>; equipped: number } {
  const air = new Set((options.airCells ?? []).map((cell) => `${cell.x},${cell.y},${cell.z}`));
  const placed: Array<{ x: number; y: number; z: number }> = [];
  let tablePlaced = false;
  const state = { equipped: 0 };
  const bot: any = {
    entity: { position: { x: 0.5, y: 64, z: 0.5, floored: () => ({ x: 0, y: 64, z: 0 }) } },
    registry: { blocksByName: {} },
    inventory: { items: () => [{ name: 'crafting_table', count: 1, slot: 36 }], slots: [] },
    blockAt: (pos: { x: number; y: number; z: number }) => {
      if (tablePlaced && pos.x === 2 && pos.y === 64 && pos.z === 0) {
        return { name: 'crafting_table', position: pos, boundingBox: 'block' };
      }
      if (pos.y === 63) return { name: 'stone', position: pos, boundingBox: 'block' };
      if (air.has(`${pos.x},${pos.y},${pos.z}`)) return { name: 'air', position: pos, boundingBox: 'empty' };
      return { name: 'stone', position: pos, boundingBox: 'block' };
    },
    equip: async () => {
      state.equipped += 1;
    },
  };
  Object.defineProperty(bot, 'equipped', { get: () => state.equipped });
  return { bot, placed } as any;
}

test('工作台放置：贴身 4 格被挡时，在附近 2 格内找到空位放', async () => {
  const { bot, placed } = tableBot({ airCells: [{ x: 2, y: 64, z: 0 }] });
  // 让 place 成功对应 (2,64,0)
  const originalBlockAt = bot.blockAt;
  let placedCell: { x: number; y: number; z: number } | null = null;
  bot.blockAt = (pos: { x: number; y: number; z: number }) => {
    if (placedCell != null && pos.x === placedCell.x && pos.y === placedCell.y + 1 && pos.z === placedCell.z) {
      return { name: 'crafting_table', position: pos, boundingBox: 'block' };
    }
    return originalBlockAt(pos);
  };
  const table = await findCraftingTable(bot, async (ground: { position: { x: number; y: number; z: number } }) => {
    placed.push({ x: ground.position.x, y: ground.position.y, z: ground.position.z });
    placedCell = { x: ground.position.x, y: ground.position.y, z: ground.position.z };
  });
  assert.deepEqual(placed, [{ x: 2, y: 63, z: 0 }], '应选到 2 格处的空位而不是贴身 4 格');
  assert.equal(table?.name, 'crafting_table');
  assert.ok(bot.equipped >= 1);
});

test('工作台放置：附近确实没有空位时返回 null 且不尝试放置', async () => {
  const { bot } = tableBot({});
  const placed: unknown[] = [];
  const table = await findCraftingTable(bot, async (ground: unknown) => {
    placed.push(ground);
  });
  assert.equal(table, null);
  assert.equal(placed.length, 0);
});
