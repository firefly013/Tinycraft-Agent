/** TradeWithPiglin：金装备/金锭/猪灵前置、单次交易、停手与续做。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { stopTradeWithPiglin, tradeWithPiglin } from '../src/body/trade.ts';
import { ThreatTracker } from '../src/body/threat.ts';

const context = (): any => ({ signal: new AbortController().signal, checkpoint: () => {} });

function makeBot(options: {
  goldArmor?: boolean;
  gold?: number;
  piglin?: boolean;
  pearl?: number;
  onBarter?: (bot: any) => void;
}): any {
  // 46 槽是背包权威来源：物品只进 slots，items() 从 slots 派生，两边不分叉。
  const slots: Array<any> = new Array(46).fill(null);
  if (options.goldArmor === true) slots[5] = { name: 'golden_helmet', count: 1, slot: 5 };
  if ((options.gold ?? 0) > 0) slots[36] = { name: 'gold_ingot', count: options.gold, slot: 36 };
  if ((options.pearl ?? 0) > 0) slots[37] = { name: 'ender_pearl', count: options.pearl, slot: 37 };
  const entities: Record<string, any> = {};
  if (options.piglin !== false) {
    entities['9'] = { id: 9, name: 'piglin', height: 2, isValid: true, position: { x: 1, y: 64, z: 0 } };
  }
  const bot: any = {
    health: 20,
    registry: { itemsByName: { gold_ingot: { id: 266 }, ender_pearl: { id: 381 }, golden_helmet: { id: 417 } } },
    inventory: { slots, items: () => slots.slice(5, 46).filter((item: any) => item != null) },
    entity: { position: { x: 0, y: 64, z: 0 } },
    entities,
    equip: async () => {},
    activateEntity: async () => options.onBarter?.(bot),
    waitForTicks: async () => {},
    pathfinder: { goto: async () => {}, stop: () => {} },
  };
  return bot;
}

function barter(bot: any, pearl = false): void {
  const gold = bot.inventory.slots[36];
  if (gold != null) gold.count -= 1;
  if (pearl) {
    const found = bot.inventory.slots[37];
    if (found == null) bot.inventory.slots[37] = { name: 'ender_pearl', count: 1, slot: 37 };
    else found.count += 1;
  }
}

test('TradeWithPiglin：空目标与未知目标直接报错，不交易', async () => {
  const bot = makeBot({ gold: 5 });
  assert.match(await tradeWithPiglin(bot, context(), { item: '' }), /目标物品不能为空|需要物品名/);
  assert.match(await tradeWithPiglin(bot, context(), { item: 'not_an_item' }), /没有叫 not_an_item 的物品/);
  assert.equal(bot.inventory.slots[36]?.count, 5, '两次报错都在第一次修改之前，金锭一个没动');
});

test('交易：没有金装备直接拒绝', async () => {
  const text = await tradeWithPiglin(makeBot({ gold: 10 }), context(), {});
  assert.match(text, /没有金装备/);
});

test('交易：没有金锭直接拒绝', async () => {
  const text = await tradeWithPiglin(makeBot({ goldArmor: true, gold: 0 }), context(), {});
  assert.match(text, /没有 gold_ingot/);
});

test('交易：一次成功交易拿到目标物品', async () => {
  const bot = makeBot({
    goldArmor: true,
    gold: 2,
    onBarter: (b) => barter(b, true),
  });
  const text = await tradeWithPiglin(bot, context(), { item: 'ender_pearl', count: 1 });
  assert.match(text, /交易完成/);
  assert.match(text, /1 个 ender_pearl/);
});

test('交易：金锭耗尽仍没拿到目标，如实报告', async () => {
  const bot = makeBot({
    goldArmor: true,
    gold: 1,
    onBarter: (b) => barter(b, false),
  });
  const text = await tradeWithPiglin(bot, context(), { item: 'ender_pearl', count: 1 });
  assert.match(text, /金锭用完/);
});

test('交易：掉血就停手，不硬刚', async () => {
  const bot = makeBot({
    goldArmor: true,
    gold: 3,
    onBarter: (b) => {
      barter(b, true);
      b.health = 10;
    },
  });
  const text = await tradeWithPiglin(bot, context(), { item: 'ender_pearl', count: 1 });
  assert.match(text, /掉血/);
});

test('交易：起始血量未知不按满血 20 当基线，按首次读到的血量监测后续掉血', async () => {
  let trades = 0;
  const bot = makeBot({
    goldArmor: true,
    gold: 3,
    onBarter: (b) => {
      trades += 1;
      barter(b, false);
      b.health = trades === 1 ? 15 : 10;
    },
  });
  delete bot.health;
  const text = await tradeWithPiglin(bot, context(), { item: 'ender_pearl', count: 1 });
  assert.match(text, /交易时掉血了（15 → 10）/, '未知起点不能伪装成 20');
  assert.doesNotMatch(text, /20/, '不应出现凭空补出的满血 20');
});

test('交易：血量一直读不到时不按满血或零血报掉血', async () => {
  const bot = makeBot({
    goldArmor: true,
    gold: 1,
    onBarter: (b) => {
      barter(b, false);
    },
  });
  delete bot.health;
  const text = await tradeWithPiglin(bot, context(), { item: 'ender_pearl', count: 1 });
  assert.match(text, /金锭用完/);
  assert.doesNotMatch(text, /掉血|→ 0/);
});

test('交易：续做时已经拿到目标就不再消耗金锭', async () => {
  const bot = makeBot({ goldArmor: true, gold: 3, pearl: 1 });
  const text = await tradeWithPiglin(
    bot,
    context(),
    { item: 'ender_pearl', count: 1 },
    {
      barters: 1,
      got: 1,
      target: 'ender_pearl',
      count: 1,
    },
  );
  assert.match(text, /已经拿到/);
});

test('交易续做：按累计次数继续消耗剩余金锭，不提前停下', async () => {
  // 初始 10 锭，之前已交易 5 次、剩 5 锭；目标 3 个末影珍珠（当前背包 0 个）。
  const bot = makeBot({
    goldArmor: true,
    gold: 5,
    onBarter: (b) => barter(b, true),
  });
  const text = await tradeWithPiglin(
    bot,
    context(),
    { item: 'ender_pearl', count: 3 },
    { barters: 5, got: 0, goldLeft: 5, target: 'ender_pearl', count: 3 },
  );
  assert.match(text, /交易完成/);
  assert.match(text, /拿到 3 个 ender_pearl/);
  assert.equal(bot.inventory.slots[36]?.count, 2, '用了 3 个金锭，应剩 2 个');
});

test('交易续做：maxGold 是累计上限，续做不重复给满额', async () => {
  const bot = makeBot({
    goldArmor: true,
    gold: 5,
    onBarter: (b) => barter(b, true),
  });
  const text = await tradeWithPiglin(
    bot,
    context(),
    { item: 'ender_pearl', count: 5, maxGold: 8 },
    { barters: 5, got: 0, goldLeft: 5, target: 'ender_pearl', count: 5 },
  );
  assert.match(text, /到达上限/);
  assert.match(text, /交易了 8 次/);
  assert.equal(bot.inventory.slots[36]?.count, 2, '上限 8 次，已交易 5 次，只应再交易 3 次');
});

test('交易停手：回执带交易次数与目标', async () => {
  const text = await stopTradeWithPiglin(makeBot({}), {
    barters: 3,
    got: 1,
    target: 'ender_pearl',
  });
  assert.match(text, /已停手/);
  assert.match(text, /3 次/);
  assert.match(text, /ender_pearl/);
});

test('交易：自身或猪灵坐标不可读时不把它当可交易目标', async () => {
  let traded = 0;
  const badPiglin = makeBot({
    goldArmor: true,
    gold: 2,
    onBarter: () => {
      traded += 1;
    },
  });
  badPiglin.entities['9'].position = { x: Number.NaN, y: 64, z: 0 };
  const piglinText = await tradeWithPiglin(badPiglin, context(), { item: 'ender_pearl', count: 1 });
  assert.match(piglinText, /没有成年猪灵/);
  assert.equal(traded, 0, '坐标不可读的猪灵不能当目标');

  const badSelf = makeBot({
    goldArmor: true,
    gold: 2,
    onBarter: () => {
      traded += 1;
    },
  });
  badSelf.entity.position = { x: Number.NaN, y: 64, z: 0 };
  const selfText = await tradeWithPiglin(badSelf, context(), { item: 'ender_pearl', count: 1 });
  assert.match(selfText, /自己的坐标读不到/);
  assert.doesNotMatch(selfText, /没有成年猪灵/);
  assert.equal(traded, 0, '自身坐标不可读时不交易');
});

test('交易：中途血量读不到时不伪造掉血或安全', async () => {
  let trades = 0;
  const bot = makeBot({
    goldArmor: true,
    gold: 2,
    onBarter: (b) => {
      trades += 1;
      barter(b, false);
      if (trades === 1) delete b.health;
    },
  });
  const text = await tradeWithPiglin(bot, context(), { item: 'ender_pearl', count: 1 });
  assert.match(text, /金锭用完/);
  assert.doesNotMatch(text, /掉血|→/);
});

test('交易拾取沿用注入的共享威胁跟踪器宽限，不另建默认扫描', async () => {
  let now = 0;
  let walled = false;
  const bot = makeBot({
    goldArmor: true,
    gold: 1,
    onBarter: (b) => {
      barter(b, false);
      // 交易产出掉落在猪灵位置；同时视线被墙挡住，但仍在共享追踪器的 3000ms 宽限内。
      b.entities['50'] = { id: 50, name: 'item', position: { x: 1, y: 64, z: 0 } };
      walled = true;
      now = 1_000;
    },
  });
  bot.entities['7'] = { id: 7, name: 'zombie', position: { x: 8, y: 64, z: 0 } };
  bot.blockAt = (pos: { x: number; y: number; z: number }) =>
    walled && pos.x === 2 && pos.y === 65
      ? { name: 'stone', boundingBox: 'block' }
      : { name: 'air', boundingBox: 'empty' };
  let gotoCount = 0;
  bot.pathfinder.goto = async () => {
    gotoCount += 1;
  };
  const tracker = new ThreatTracker(bot, { now: () => now });
  assert.equal(tracker.scanContext(0).threats.length, 1, '先看到威胁');

  const text = await tradeWithPiglin(bot, context(), { item: 'ender_pearl', count: 1 }, undefined, {
    threatTracker: tracker,
  });
  assert.match(text, /金锭用完/);
  assert.equal(gotoCount, 0, '宽限内共享追踪器拦下交易拾取寻路');
});
