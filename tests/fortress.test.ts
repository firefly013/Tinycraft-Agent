/** FindFortress：下界校验、直线推进、发现报告与停手。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { findFortress, stopFindFortress } from '../src/body/fortress.ts';
import { navigatorFor } from '../src/body/navigator.ts';

const context = (): any => ({ signal: new AbortController().signal, checkpoint: () => {} });

function makeBot(options: {
  dimension?: string;
  hits?: Array<{ x: number; y: number; z: number }>;
  fail?: boolean;
  checkpoints?: unknown[];
}): any {
  const checkpoints = options.checkpoints ?? [];
  const hits = options.hits ?? [];
  return {
    game: { dimension: options.dimension ?? 'minecraft:the_nether' },
    entity: { position: { x: 0.5, y: 64, z: 0.5 }, yaw: 0 },
    entities: {},
    registry: { blocksByName: { nether_bricks: { id: 1 }, spawner: { id: 2 } } },
    pathfinder: {
      stop: () => {},
      goto: async () => {
        if (options.fail === true) throw new Error('NoPath');
      },
    },
    findBlocks: (opts: { matching: number[] }) => (opts.matching.includes(1) ? hits.map((hit) => ({ ...hit })) : []),
    blockAt: (position: { x: number; y: number; z: number }) => ({
      name: 'nether_bricks',
      position,
      boundingBox: 'block',
    }),
    checkpoints,
  };
}

test('FindFortress：非下界直接拒绝', async () => {
  const text = await findFortress(makeBot({ dimension: 'overworld' }), context(), {});
  assert.match(text, /只能在下界用/);
});

test('FindFortress：走满预算没发现，明确报告走到哪', async () => {
  const bot = makeBot({});
  const text = await findFortress(bot, context(), { direction: 'x+', maxDistance: 48 });
  assert.match(text, /朝 x\+ 走了 48 格没发现/);
});

test('FindFortress：发现下界砖就报告坐标', async () => {
  const text = await findFortress(makeBot({ hits: [{ x: 20, y: 64, z: 0 }] }), context(), {
    direction: 'x+',
    maxDistance: 48,
  });
  assert.match(text, /发现下界砖\/要塞/);
  assert.match(text, /\(20, 64, 0\)/);
});

test('FindFortress：寻路失败时把原因交回模型', async () => {
  const text = await findFortress(makeBot({ fail: true }), context(), { direction: 'x+', maxDistance: 24 });
  assert.match(text, /失败/);
  assert.match(text, /NoPath/);
});

test('FindFortress：停手回执带方向与距离', async () => {
  const text = await stopFindFortress(makeBot({}), { direction: 'z-', walked: 96 });
  assert.match(text, /已停手/);
  assert.match(text, /z-/);
  assert.match(text, /96/);
});

test('FindFortress：没有寻路插件时明确失败，不虚报走了 N 格', async () => {
  const bot = makeBot({});
  delete bot.pathfinder;
  const checkpoints: unknown[] = [];
  bot.checkpoints = checkpoints;
  const text = await findFortress(bot, context(), { direction: 'x+', maxDistance: 48 });
  assert.match(text, /失败/);
  assert.match(text, /没有寻路/);
  assert.doesNotMatch(text, /走了/);
  assert.deepEqual(checkpoints, [], '一段都没走成就不上报已走检查点');
});

test('FindFortress：Navigator 因 Movements 失败不可用时明确失败，不虚报走了 N 格', async () => {
  const require = createRequire(import.meta.url);
  const mcData = require('minecraft-data')('1.21.4');
  const bot = makeBot({});
  const checkpoints: unknown[] = [];
  bot.checkpoints = checkpoints;
  bot.registry = mcData;
  bot.inventory = { items: () => [] };
  bot.collectBlock = {};
  bot.blockAt = () => ({ name: 'air', boundingBox: 'empty' });
  bot.pathfinder.setMovements = () => {
    throw new Error('boom');
  };
  const nav = navigatorFor(bot);
  assert.equal(nav.ensureMovements(), false);
  assert.equal(nav.available, false);

  const text = await findFortress(bot, context(), { direction: 'x+', maxDistance: 48 });
  assert.match(text, /失败/);
  assert.match(text, /寻路不可用/);
  assert.doesNotMatch(text, /走了/);
  assert.deepEqual(checkpoints, [], '不可用时不上报伪造的行进进度');
});

test('要塞：部分烈焰人坐标不可读时准确报告未知数量', async () => {
  const bot = makeBot({});
  bot.entities = {
    '1': { id: 1, name: 'blaze', position: { x: 5, y: 64, z: 0.5 } },
    '2': { id: 2, name: 'blaze', position: { x: 40, y: 64, z: 0.5 } },
    '3': { id: 3, name: 'blaze', position: { x: Number.NaN, y: 64, z: 0.5 } },
    '4': { id: 4, name: 'blaze' },
  };
  const text = await findFortress(bot, context(), { direction: 'x+', maxDistance: 24 });
  assert.match(text, /附近有 1 只烈焰人/);
  assert.match(text, /坐标可读 2 只/);
  assert.match(text, /坐标不可读 2 只/);
  assert.match(text, /不能当作安全/);
  assert.doesNotMatch(text, /NaN/);

  const farBot = makeBot({});
  farBot.entities = {
    '1': { id: 1, name: 'blaze', position: { x: 40, y: 64, z: 0.5 } },
    '2': { id: 2, name: 'blaze', position: { x: Number.NaN, y: 64, z: 0.5 } },
  };
  const farText = await findFortress(farBot, context(), { direction: 'x+', maxDistance: 24 });
  assert.match(farText, /坐标可读 1 只/);
  assert.match(farText, /坐标不可读 1 只/);
  assert.match(farText, /不能当作安全/);
  assert.doesNotMatch(farText, /NaN/);
});

test('自身坐标非有限时不会算 NaN 距离', async () => {
  const bot = makeBot({ hits: [{ x: 20, y: 64, z: 0 }] });
  bot.pathfinder.goto = async () => {
    bot.entity.position = { x: Number.NaN, y: 64, z: 0.5 };
  };
  const text = await findFortress(bot, context(), { direction: 'x+', maxDistance: 24 });
  assert.doesNotMatch(text, /NaN/);
  assert.match(text, /发现下界砖\/要塞在 \(20, 64, 0\)，但自己的坐标读不到，算不出距离/);

  const earlyBot = makeBot({});
  earlyBot.entity.position = { x: Number.NaN, y: 64, z: 0.5 };
  const early = await findFortress(earlyBot, context(), { direction: 'x+', maxDistance: 24 });
  assert.match(early, /还没有自己的位置/);
  assert.doesNotMatch(early, /NaN/);
});

test('要塞：自身坐标读不到时仍报告烈焰人可读/不可读数量且不当安全', async () => {
  const bot = makeBot({});
  bot.entities = {
    '1': { id: 1, name: 'blaze', position: { x: 5, y: 64, z: 0.5 } },
    '2': { id: 2, name: 'blaze', position: { x: 40, y: 64, z: 0.5 } },
    '3': { id: 3, name: 'blaze', position: { x: Number.NaN, y: 64, z: 0.5 } },
  };
  bot.pathfinder.goto = async () => {
    bot.entity.position = { x: Number.NaN, y: 64, z: 0.5 };
  };
  const text = await findFortress(bot, context(), { direction: 'x+', maxDistance: 24 });
  assert.match(text, /检测到 3 只烈焰人（坐标可读 2 只、坐标不可读 1 只）/);
  assert.match(text, /自己的坐标读不到，无法计算距离，不能当作安全/);
  assert.doesNotMatch(text, /NaN/);

  // 全部烈焰人坐标不可读：自己的坐标可读也如实说明不可读数量，不当安全。
  const unreadableBlazes = makeBot({});
  unreadableBlazes.entities = {
    '1': { id: 1, name: 'blaze', position: { x: Number.NaN, y: 64, z: 0.5 } },
    '2': { id: 2, name: 'blaze' },
  };
  const unreadableText = await findFortress(unreadableBlazes, context(), { direction: 'x+', maxDistance: 24 });
  assert.match(unreadableText, /检测到 2 只烈焰人（坐标可读 0 只、坐标不可读 2 只）/);
  assert.match(unreadableText, /距离读不到，不能当作安全/);
});

test('要塞方块：区分坐标可读与不可读数量，不静默丢弃不可读项', async () => {
  // 两个命中：第一个坐标可读，第二个 blockAt 返回无 position 的方块（坐标不可读）。
  const bot = makeBot({
    hits: [
      { x: 20, y: 64, z: 0 },
      { x: 30, y: 64, z: 0 },
    ],
  });
  bot.blockAt = (position: { x: number; y: number; z: number }) =>
    position.x === 20
      ? { name: 'nether_bricks', position, boundingBox: 'block' }
      : { name: 'nether_bricks', boundingBox: 'block' };
  const mixed = await findFortress(bot, context(), { direction: 'x+', maxDistance: 24 });
  assert.match(mixed, /发现下界砖\/要塞：\(20, 64, 0\)/);
  assert.match(mixed, /另有 1 个下界砖\/要塞坐标不可读/);

  // 全部命中坐标不可读：报“发现但坐标读不到”，不假装没发现。
  const allUnreadable = makeBot({ hits: [{ x: 20, y: 64, z: 0 }] });
  allUnreadable.blockAt = () => ({ name: 'nether_bricks', boundingBox: 'block' });
  const text = await findFortress(allUnreadable, context(), { direction: 'x+', maxDistance: 24 });
  assert.match(text, /发现下界砖\/要塞，但坐标读不到，算不出距离/);
});

test('FindFortress：朝向读不到且未给方向时不默认向南走', async () => {
  const bot = makeBot({});
  delete bot.entity.yaw;
  const text = await findFortress(bot, context(), { maxDistance: 24 });
  assert.match(text, /朝向读不到/);
  assert.match(text, /direction/);
  assert.doesNotMatch(text, /朝 z\+/);
});
