/** 真实放置适配层 createPlaceBot：液体守卫与基础动作。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlaceBot } from '../src/body/place_bot.ts';

const block = (name: string, x: number, y: number, z: number, boundingBox: string) => ({
  name,
  boundingBox,
  x,
  y,
  z,
  position: { x, y, z },
});

function trapBot(cells: Record<string, unknown>) {
  const dug: Array<{ x: number; y: number; z: number }> = [];
  const bot = {
    entity: { position: { x: 0.5, y: 64, z: 0.5 } },
    blockAt: (v: { x: number; y: number; z: number }) => cells[`${v.x},${v.y},${v.z}`] ?? null,
    inventory: { items: () => [], slots: [] },
    pathfinder: { goto: async () => {}, stop: () => {} },
    dig: async (b: { position: { x: number; y: number; z: number } }) => {
      dug.push(b.position);
    },
    lookAt: async () => {},
    placeBlock: async () => {},
    equip: async () => {},
  };
  return { bot, dug };
}

test('ops.dig：液体格直接返回——水是放置的介质，不是要清除的障碍', async () => {
  const { bot, dug } = trapBot({
    '2,64,0': block('water', 2, 64, 0, 'empty'),
    '3,64,0': block('flowing_water', 3, 64, 0, 'empty'),
    '4,64,0': block('lava', 4, 64, 0, 'empty'),
    '5,64,0': block('flowing_lava', 5, 64, 0, 'empty'),
  });
  const ops = createPlaceBot(bot);
  // 不得挂起（真 mineflayer 对液体 dig 永不落地），也不得报错。
  for (const x of [2, 3, 4, 5]) await ops.dig({ x, y: 64, z: 0 });
  assert.equal(dug.length, 0, '液体不发起 dig');
});

test('ops.dig：挖开会引水到身上的实心块——拒挖并报错，不发起 dig', async () => {
  const { bot, dug } = trapBot({
    '0,64,0': block('air', 0, 64, 0, 'empty'), // bot 脚格
    '0,63,0': block('stone', 0, 63, 0, 'block'),
    '1,63,0': block('stone', 1, 63, 0, 'block'),
    '1,64,0': block('water', 1, 64, 0, 'empty'), // 水源：目标 -x 邻居
    '2,63,0': block('stone', 2, 63, 0, 'block'),
    '2,64,0': block('stone', 2, 64, 0, 'block'), // 目标：挖开水会经它流进 bot 脚格
  });
  const ops = createPlaceBot(bot);
  await assert.rejects(() => ops.dig({ x: 2, y: 64, z: 0 }), /会引水到身上/);
  assert.equal(dug.length, 0, '会引水到身上就不发起 dig');
});

test('ops.dig：干燥实心块照常挖', async () => {
  const { bot, dug } = trapBot({
    '0,64,0': block('air', 0, 64, 0, 'empty'),
    '5,64,0': block('stone', 5, 64, 0, 'block'),
  });
  const ops = createPlaceBot(bot);
  await ops.dig({ x: 5, y: 64, z: 0 });
  assert.equal(dug.length, 1, '干燥实心块应发起一次 dig');
});
