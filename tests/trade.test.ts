/** TradeWithPiglin：金装备/金锭/猪灵前置、单次交易、停手与续做。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { stopTradeWithPiglin, tradeWithPiglin } from '../src/body/trade.ts';

const context = (): any => ({ signal: new AbortController().signal, checkpoint: () => {} });

function makeBot(options: {
  goldArmor?: boolean;
  gold?: number;
  piglin?: boolean;
  pearl?: number;
  onBarter?: (bot: any) => void;
}): any {
  const slots: Array<any> = new Array(46).fill(null);
  if (options.goldArmor === true) slots[5] = { name: 'golden_helmet', count: 1, slot: 5 };
  const items: any[] = [];
  if ((options.gold ?? 0) > 0) items.push({ name: 'gold_ingot', count: options.gold, slot: 36 });
  if ((options.pearl ?? 0) > 0) items.push({ name: 'ender_pearl', count: options.pearl, slot: 37 });
  const entities: Record<string, any> = {};
  if (options.piglin !== false) {
    entities['9'] = { id: 9, name: 'piglin', height: 2, isValid: true, position: { x: 1, y: 64, z: 0 } };
  }
  const bot: any = {
    health: 20,
    inventory: { slots, items: () => items },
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
  const gold = bot.inventory.items().find((item: any) => item.name === 'gold_ingot');
  if (gold != null) gold.count -= 1;
  if (pearl) {
    const found = bot.inventory.items().find((item: any) => item.name === 'ender_pearl');
    if (found == null) bot.inventory.items().push({ name: 'ender_pearl', count: 1, slot: 37 });
    else found.count += 1;
  }
}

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
