/** FindFortress：下界校验、直线推进、发现报告与停手。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { findFortress, stopFindFortress } from '../src/body/fortress.ts';
import { navigatorFor } from '../src/body/navigator.ts';
import { bounded } from '../src/shared/body.ts';

const context = (): any => ({ signal: new AbortController().signal, checkpoint: () => {} });

async function timeoutError(): Promise<Error> {
  try {
    await bounded(new Promise<void>(() => {}), context(), undefined, 1, '寻路超时');
  } catch (error) {
    return error as Error;
  }
  throw new Error('bounded 没有产生超时');
}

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

test('FindFortress：停手按当前真实坐标报告进度，不照抄检查点', async () => {
  const bot = makeBot({});
  bot.entity.position = { x: 10.5, y: 64, z: 0.5 };
  const text = await stopFindFortress(bot, {
    origin: { x: 0, y: 64, z: 0 },
    direction: 'x+',
    walked: 96,
  });
  assert.match(text, /已停手/);
  assert.match(text, /x\+/);
  assert.match(text, /走了 10 格/);
  assert.doesNotMatch(text, /96 格/);
});

test('FindFortress：停手时坐标读不到或检查点缺少起点，如实报告无法确认实际进度', async () => {
  const unreadable = makeBot({});
  unreadable.entity.position = { x: Number.NaN, y: 64, z: 0.5 };
  const text = await stopFindFortress(unreadable, {
    origin: { x: 0, y: 64, z: 0 },
    direction: 'x+',
    walked: 24,
  });
  assert.match(text, /已停手/);
  assert.match(text, /坐标读不到/);
  assert.match(text, /无法确认实际进度/);
  assert.doesNotMatch(text, /走了 24 格/);

  const noOrigin = makeBot({});
  const missing = await stopFindFortress(noOrigin, { direction: 'x+', walked: 24 });
  assert.match(missing, /已停手/);
  assert.match(missing, /无法确认实际进度/);
  assert.match(missing, /24/);
  assert.doesNotMatch(missing, /走了 24 格/);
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

test('FindFortress：单段超时按真实位置记录进度，不把未到达段计为已走', async () => {
  const timeout = await timeoutError();
  const checkpoints: any[] = [];
  const bot = makeBot({});
  bot.pathfinder.goto = async () => {
    bot.entity.position = { x: 10.5, y: 64, z: 0.5 };
    throw timeout;
  };
  const text = await findFortress(
    bot,
    { signal: new AbortController().signal, checkpoint: (value: unknown) => checkpoints.push(value) },
    { direction: 'x+', maxDistance: 24 },
  );
  assert.match(text, /朝 x\+ 走了 10 格没发现/);
  assert.doesNotMatch(text, /走了 24 格/);
  assert.equal(checkpoints.length, 1);
  assert.equal(checkpoints[0].walked, 10, '检查点只记真实进度');
});

test('FindFortress：超时零前进时如实报 0 格，不跳到名义下一段', async () => {
  const timeout = await timeoutError();
  const checkpoints: any[] = [];
  const goalXs: number[] = [];
  const bot = makeBot({});
  bot.pathfinder.goto = async (goal: any) => {
    goalXs.push(goal.x);
    throw timeout;
  };
  const text = await findFortress(
    bot,
    { signal: new AbortController().signal, checkpoint: (value: unknown) => checkpoints.push(value) },
    { direction: 'x+', maxDistance: 48 },
  );
  assert.deepEqual(goalXs, [24], '零前进时下一段仍是同一目标，不能跳到名义 48');
  assert.match(text, /朝 x\+ 走了 0 格没发现/);
  assert.ok(checkpoints.length >= 1);
  for (const checkpoint of checkpoints) assert.equal(checkpoint.walked, 0);
});

test('FindFortress：超时后下一段基于真实进度推进，不从名义目标起跳', async () => {
  const timeout = await timeoutError();
  const checkpoints: any[] = [];
  const goalXs: number[] = [];
  const bot = makeBot({});
  bot.pathfinder.goto = async (goal: any) => {
    goalXs.push(goal.x);
    if (goalXs.length === 1) {
      bot.entity.position = { x: 10.5, y: 64, z: 0.5 };
      throw timeout;
    }
    if (goalXs.length === 2) {
      bot.entity.position = { x: 34.5, y: 64, z: 0.5 };
      throw timeout;
    }
    bot.entity.position = { x: 48.5, y: 64, z: 0.5 };
  };
  const text = await findFortress(
    bot,
    { signal: new AbortController().signal, checkpoint: (value: unknown) => checkpoints.push(value) },
    { direction: 'x+', maxDistance: 48 },
  );
  assert.deepEqual(goalXs, [24, 34, 48], '实际到 10 后下一段目标是 34，不是名义 48');
  assert.match(text, /朝 x\+ 走了 48 格没发现/);
  assert.deepEqual(
    checkpoints.map((checkpoint) => checkpoint.walked),
    [10, 34, 48],
  );
});

test('FindFortress：超时后自身坐标读不到时如实停下，不虚报进度', async () => {
  const timeout = await timeoutError();
  const checkpoints: unknown[] = [];
  const bot = makeBot({});
  bot.pathfinder.goto = async () => {
    bot.entity.position = { x: Number.NaN, y: 64, z: 0.5 };
    throw timeout;
  };
  const text = await findFortress(
    bot,
    { signal: new AbortController().signal, checkpoint: (value: unknown) => checkpoints.push(value) },
    { direction: 'x+', maxDistance: 48 },
  );
  assert.match(text, /坐标读不到/);
  assert.match(text, /无法确认/);
  assert.doesNotMatch(text, /走了 (24|48) 格/);
  assert.deepEqual(checkpoints, []);
});

test('FindFortress：maxDistance 非法时明确报错，不静默返回 0 格', async () => {
  for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '48', 24.5]) {
    const checkpoints: unknown[] = [];
    let gotoCalls = 0;
    const bot = makeBot({});
    bot.pathfinder.goto = async () => {
      gotoCalls += 1;
    };
    const text = await findFortress(
      bot,
      { signal: new AbortController().signal, checkpoint: (value: unknown) => checkpoints.push(value) },
      { direction: 'x+', maxDistance: value },
    );
    assert.match(text, /maxDistance/, `maxDistance=${String(value)} 应报参数错误`);
    assert.match(text, /无效|必须/);
    assert.equal(gotoCalls, 0, '非法参数不应开始寻路');
    assert.deepEqual(checkpoints, []);
  }
});

test('FindFortress：检查点坐标或已走距离无效时明确报错', async () => {
  let gotoCalls = 0;
  const badOrigin = makeBot({});
  badOrigin.pathfinder.goto = async () => {
    gotoCalls += 1;
  };
  const originText = await findFortress(
    badOrigin,
    context(),
    { direction: 'x+', maxDistance: 24 },
    { origin: { x: Number.NaN, y: 64, z: 0 } },
  );
  assert.match(originText, /检查点/);
  assert.match(originText, /origin/);
  assert.equal(gotoCalls, 0);

  const badWalked = makeBot({});
  badWalked.pathfinder.goto = async () => {
    gotoCalls += 1;
  };
  const walkedText = await findFortress(
    badWalked,
    context(),
    { direction: 'x+', maxDistance: 24 },
    { origin: { x: 0, y: 64, z: 0 }, walked: Number.NaN },
  );
  assert.match(walkedText, /检查点/);
  assert.match(walkedText, /walked/);
  assert.equal(gotoCalls, 0);
});

test('FindFortress：扫描不受 4 个命中上限约束，不因近处不可读而漏掉可读目标', async () => {
  const bot = makeBot({});
  const positions = [
    { x: 5, y: 64, z: 0 },
    { x: 6, y: 64, z: 0 },
    { x: 7, y: 64, z: 0 },
    { x: 8, y: 64, z: 0 },
    { x: 40, y: 64, z: 0 },
  ];
  bot.findBlocks = (opts: { matching: number[]; count?: number }) => {
    if (!opts.matching.includes(1)) return [];
    const sorted = [...positions].sort((a, b) => (a.x - 0.5) ** 2 - (b.x - 0.5) ** 2);
    const count = opts.count ?? 1;
    return Number.isFinite(count) ? sorted.slice(0, count) : sorted;
  };
  bot.blockAt = (position: { x: number; y: number; z: number }) =>
    position.x === 40
      ? { name: 'nether_bricks', position, boundingBox: 'block' }
      : { name: 'nether_bricks', boundingBox: 'block' };
  const text = await findFortress(bot, context(), { direction: 'x+', maxDistance: 24 });
  assert.match(text, /发现下界砖\/要塞：\(40, 64, 0\)/);
  assert.match(text, /另有 4 个下界砖\/要塞坐标不可读/);
  assert.doesNotMatch(text, /坐标读不到，算不出距离/);
});

test('FindFortress：目标高度按记载夹在 60–80 之间', async () => {
  for (const [y, expected] of [
    [20, 60],
    [100, 80],
  ] as const) {
    const bot = makeBot({});
    bot.entity.position = { x: 0.5, y, z: 0.5 };
    const goalYs: number[] = [];
    bot.pathfinder.goto = async (goal: any) => {
      goalYs.push(goal.y);
    };
    await findFortress(bot, context(), { direction: 'x+', maxDistance: 24 });
    assert.deepEqual(goalYs, [expected]);
  }
});

test('FindFortress：中断等待时如实报告已走进度，不把取消当寻路失败', async () => {
  const controller = new AbortController();
  const bot = makeBot({});
  bot.pathfinder.goto = () => new Promise<void>(() => {});
  setTimeout(() => controller.abort(), 5);
  const text = await findFortress(
    bot,
    { signal: controller.signal, checkpoint: () => {} },
    { direction: 'x+', maxDistance: 24 },
  );
  assert.match(text, /被打断/);
  assert.match(text, /走了 0 格/);
});

test('FindFortress：goto 被取消时按当前真实坐标投影报告进度，不返回旧检查点', async () => {
  const controller = new AbortController();
  const checkpoints: any[] = [];
  const bot = makeBot({});
  bot.pathfinder.goto = () => {
    bot.entity.position = { x: 10.5, y: 64, z: 0.5 };
    queueMicrotask(() => controller.abort());
    return new Promise<void>(() => {});
  };
  const text = await findFortress(
    bot,
    { signal: controller.signal, checkpoint: (value: unknown) => checkpoints.push(value) },
    { direction: 'x+', maxDistance: 48 },
  );
  assert.match(text, /被打断/);
  assert.match(text, /走了 10 格/);
  assert.equal(checkpoints.at(-1)?.walked, 10);
});

test('FindFortress：取消时坐标读不到如实报未知，不猜旧检查点进度', async () => {
  const controller = new AbortController();
  const checkpoints: any[] = [];
  const bot = makeBot({});
  bot.pathfinder.goto = () => {
    bot.entity.position = { x: Number.NaN, y: 64, z: 0.5 };
    queueMicrotask(() => controller.abort());
    return new Promise<void>(() => {});
  };
  const text = await findFortress(
    bot,
    { signal: controller.signal, checkpoint: (value: unknown) => checkpoints.push(value) },
    { direction: 'x+', maxDistance: 48 },
    { origin: { x: 0, y: 64, z: 0 }, direction: 'x+', walked: 0 },
  );
  assert.match(text, /被打断/);
  assert.match(text, /坐标读不到/);
  assert.match(text, /无法确认/);
  assert.doesNotMatch(text, /已经朝 x\+ 走了/);
  assert.deepEqual(checkpoints, []);
});

test('FindFortress：检查点已走超过 maxDistance 时不再前进并明确报告', async () => {
  let gotoCalls = 0;
  const bot = makeBot({});
  bot.pathfinder.goto = async () => {
    gotoCalls += 1;
  };
  const text = await findFortress(
    bot,
    context(),
    { direction: 'x+', maxDistance: 48 },
    { origin: { x: 0, y: 64, z: 0 }, direction: 'x+', walked: 100 },
  );
  assert.equal(gotoCalls, 0);
  assert.match(text, /100 格/);
  assert.match(text, /maxDistance/);
  assert.match(text, /48/);
});

test('FindFortress：direction 优先级为显式合法值 > 检查点方向 > 当前朝向，非法值按未给处理', async () => {
  const bot = makeBot({});
  const goals: any[] = [];
  bot.pathfinder.goto = async (goal: any) => {
    goals.push(goal);
  };
  const invalidText = await findFortress(
    bot,
    context(),
    { direction: 'bad', maxDistance: 24 },
    { origin: { x: 0, y: 64, z: 0 }, direction: 'z-', walked: 0 },
  );
  assert.equal(goals.at(-1).x, 0);
  assert.equal(goals.at(-1).z, -24);
  assert.match(invalidText, /朝 z- 走了/);

  const second = makeBot({});
  const secondGoals: any[] = [];
  second.pathfinder.goto = async (goal: any) => {
    secondGoals.push(goal);
  };
  await findFortress(
    second,
    context(),
    { direction: 'x+', maxDistance: 24 },
    { origin: { x: 0, y: 64, z: 0 }, direction: 'z-', walked: 0 },
  );
  assert.equal(secondGoals[0].x, 24);
  assert.equal(secondGoals[0].z, 0);
});
