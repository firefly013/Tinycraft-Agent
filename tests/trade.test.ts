/** TradeWithPiglin：金装备/金锭/猪灵前置、单次交易、停手与续做。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { PathEvent } from 'baritone-mf';
import { stopTradeWithPiglin, tradeWithPiglin } from '../src/body/trade.ts';
import { ThreatTracker } from '../src/body/threat.ts';
import { createFakeNavigatorFixture, type FakeNavigatorFixture } from './navigator_fake.ts';

const context = (): any => ({ signal: new AbortController().signal, checkpoint: () => {} });

const FAR_FEET = { x: -1_000_000, y: 0, z: -1_000_000 };

function goalPosition(goal: any): { x: number; y: number; z: number } {
  const json = typeof goal?.toJSON === 'function' ? goal.toJSON() : goal;
  return { x: json.x, y: json.y, z: json.z };
}

/**
 * 给 fixture 装上可控的假导航到达：pickup 的每次 goto 由 handler 决定是否到达
 * （返回 false 挂起；其它值把玩家脚部放到目标点并触发 AT_GOAL）。
 * forceCancel 时脚部复位到远处，避免下一次 goto 被当成“已在目标内”。
 */
function installFakeGoto(fixture: FakeNavigatorFixture, onGoal?: (goal: any) => boolean | void): void {
  const originalContext = fixture.baritone.getPlayerContext;
  const originalForceCancel = fixture.pathingBehavior.forceCancel;
  let feet = { ...FAR_FEET };
  fixture.pathingBehavior.forceCancel = () => {
    feet = { ...FAR_FEET };
    originalForceCancel();
  };
  fixture.baritone.getPlayerContext = () => {
    const ctx = originalContext();
    return {
      ...ctx,
      playerFeet: () => ({ ...feet }),
    };
  };
  const originalSetGoalAndPath = fixture.customGoalProcess.setGoalAndPath;
  fixture.customGoalProcess.setGoalAndPath = (goal) => {
    fixture.pathingBehavior.lastFailureReason = null;
    fixture.pathingBehavior.calcTimedOut = false;
    fixture.pathingBehavior.calcFailed = false;
    originalSetGoalAndPath(goal);
    if (goal == null) return;
    if (onGoal != null && onGoal(goal) === false) return;
    feet = goalPosition(goal);
    fixture.gameEventHandler.emitPathEvent(PathEvent.AT_GOAL);
  };
}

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
    // 1.21.4 的 piglin 身高恒为 1.95，幼年标记在实体 metadata 的 baby 字段（index 17）。
    const metadata: any[] = [];
    metadata[17] = false;
    entities['9'] = {
      id: 9,
      name: 'piglin',
      height: 1.95,
      metadata,
      isValid: true,
      position: { x: 1, y: 64, z: 0 },
    };
  }
  const metadataKeys = Array.from({ length: 17 }, (_, index) => `k${index}`);
  metadataKeys.push('baby');
  const fixture = createFakeNavigatorFixture({ position: { x: 0, y: 64, z: 0 }, health: 20 });
  const bot: any = fixture.bot;
  let nextDropId = 500;
  bot.entity.eyeHeight = 1.62;
  bot.entities = entities;
  bot.registry = {
    itemsByName: { gold_ingot: { id: 266 }, ender_pearl: { id: 381 }, golden_helmet: { id: 417 } },
    entitiesByName: { piglin: { metadataKeys } },
  };
  bot.inventory = { slots, items: () => slots.slice(5, 46).filter((item: any) => item != null) };
  bot.equip = async () => {};
  bot.activateEntity = async () => options.onBarter?.(bot);
  bot.waitForTicks = async () => {};
  let pickupGotoHandler: ((goal: any) => boolean | void) | null = null;
  const defaultPickupGoto = (): boolean => {
    const key = Object.keys(bot.entities).find((id) => {
      const entity = bot.entities[id];
      return entity?.name === 'item' || entity?.name === 'Item';
    });
    if (key != null) delete bot.entities[key];
    return true;
  };
  installFakeGoto(fixture, (goal) => (pickupGotoHandler != null ? pickupGotoHandler(goal) : defaultPickupGoto()));
  bot.setPickupGoto = (handler: (goal: any) => boolean | void): void => {
    pickupGotoHandler = handler;
  };
  bot.navigatorFixture = fixture;
  bot.addDrop = (position = { x: 1, y: 64, z: 0 }) => {
    const id = nextDropId++;
    bot.entities[String(id)] = { id, name: 'item', position };
    return id;
  };
  return bot;
}

function barter(bot: any, pearl = false, options: { drop?: boolean } = {}): void {
  const gold = bot.inventory.slots[36];
  if (gold != null) gold.count -= 1;
  if (pearl) {
    const found = bot.inventory.slots[37];
    if (found == null) bot.inventory.slots[37] = { name: 'ender_pearl', count: 1, slot: 37 };
    else found.count += 1;
  }
  if (options.drop !== false) bot.addDrop();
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

test('交易停手：回执带交易次数与目标，并停掉底层 baritone 寻路与输入', async () => {
  const bot = makeBot({});
  const fixture = bot.navigatorFixture;
  const text = await stopTradeWithPiglin(bot, {
    barters: 3,
    got: 1,
    target: 'ender_pearl',
  });
  assert.match(text, /已停手/);
  assert.match(text, /3 次/);
  assert.match(text, /ender_pearl/);
  assert.ok(fixture.pathingBehavior.forceCancelCalls >= 1, '停手经 navigator.stop 触发 baritone forceCancel');
  assert.ok(fixture.inputOverrideHandler.clearAllKeysCalls >= 1, '停手清掉引擎输入');
  assert.ok(fixture.clearControlStatesCalls >= 1, '停手清掉身体控制状态');
  assert.ok(fixture.stopDiggingCalls >= 1, '停手停止挖掘');
});

test('交易停手：没有 baritone 的 bot 也 null 安全', async () => {
  const bot: any = { entity: { position: { x: 0, y: 64, z: 0 } } };
  const text = await stopTradeWithPiglin(bot, { barters: 1, got: 0, target: 'ender_pearl' });
  assert.match(text, /已停手/);
  assert.match(text, /1 次/);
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

test('交易：等待游戏刻失败时如实报告，且不把未确认交易计入确认次数', async () => {
  const checkpoints: any[] = [];
  const bot = makeBot({ goldArmor: true, gold: 1, onBarter: (b) => barter(b, false, { drop: false }) });
  bot.waitForTicks = async (ticks: number) => {
    if (ticks === 120) throw new Error('wait boom');
  };
  const text = await tradeWithPiglin(
    bot,
    { signal: new AbortController().signal, checkpoint: (value: unknown) => checkpoints.push(value) },
    { item: 'ender_pearl', count: 1 },
  );
  assert.match(text, /等待猪灵交易结果失败/);
  assert.match(text, /wait boom/);
  assert.match(text, /已交易 0 次/);
  assert.deepEqual(checkpoints, [], '未确认的交易不写检查点');
});

test('交易：等待交易结果时收到取消信号立即中断，且不把未确认交易计入确认次数', async () => {
  const controller = new AbortController();
  const checkpoints: any[] = [];
  const bot = makeBot({ goldArmor: true, gold: 2, onBarter: (b) => barter(b, false) });
  bot.waitForTicks = () => new Promise<void>(() => {});
  setTimeout(() => controller.abort(), 10);
  const result = await Promise.race([
    tradeWithPiglin(
      bot,
      { signal: controller.signal, checkpoint: (value: unknown) => checkpoints.push(value) },
      { item: 'ender_pearl', count: 1 },
    ),
    new Promise<string>((resolve) => setTimeout(() => resolve('TIMEOUT'), 400)),
  ]);
  assert.match(result, /被打断/);
  assert.match(result, /已交易 0 次/);
  assert.match(result, /剩 1 金锭/);
  assert.doesNotMatch(result, /TIMEOUT/);
  assert.deepEqual(checkpoints, []);
});

test('交易：等待失败后不计入确认次数，续做仍受 maxGold 约束', async () => {
  let phase = 1;
  const checkpoints: Array<{ barters?: number }> = [];
  const record = (value: unknown): void => {
    checkpoints.push(value as { barters?: number });
  };
  const bot = makeBot({
    goldArmor: true,
    gold: 4,
    onBarter: (b) => {
      if (phase === 1) barter(b, false, { drop: false });
      else barter(b, true);
    },
  });
  bot.waitForTicks = async () => {
    if (phase === 1) throw new Error('wait fail');
  };
  const first = await tradeWithPiglin(
    bot,
    { signal: new AbortController().signal, checkpoint: record },
    { item: 'ender_pearl', count: 5, maxGold: 1 },
  );
  assert.match(first, /等待猪灵交易结果失败/);
  assert.match(first, /已交易 0 次/);
  assert.equal(checkpoints.length, 0);

  phase = 2;
  const resumed = await tradeWithPiglin(
    bot,
    { signal: new AbortController().signal, checkpoint: record },
    { item: 'ender_pearl', count: 5, maxGold: 1 },
  );
  assert.match(resumed, /交易了 1 次/);
  assert.match(resumed, /到达上限/);
  assert.equal(checkpoints.at(-1)?.barters, 1);
  assert.ok(
    checkpoints.every((checkpoint) => (checkpoint.barters ?? 0) <= 1),
    '确认次数不超过 maxGold',
  );
});

test('交易：等待中被取消不计入确认次数，续做不突破 maxGold', async () => {
  const controller = new AbortController();
  const checkpoints: Array<{ barters?: number }> = [];
  const record = (value: unknown): void => {
    checkpoints.push(value as { barters?: number });
  };
  let abortNext = true;
  const bot = makeBot({
    goldArmor: true,
    gold: 4,
    onBarter: (b) => {
      if (abortNext) barter(b, false, { drop: false });
      else barter(b, true);
    },
  });
  bot.waitForTicks = () => {
    if (!abortNext) return Promise.resolve();
    return new Promise<void>((_, reject) => {
      queueMicrotask(() => {
        controller.abort();
        reject(new Error('aborted'));
      });
    });
  };
  const first = await tradeWithPiglin(
    bot,
    { signal: controller.signal, checkpoint: record },
    { item: 'ender_pearl', count: 5, maxGold: 1 },
  );
  assert.match(first, /被打断/);
  assert.match(first, /已交易 0 次/);
  assert.equal(checkpoints.length, 0);

  abortNext = false;
  const resumed = await tradeWithPiglin(
    bot,
    { signal: new AbortController().signal, checkpoint: record },
    { item: 'ender_pearl', count: 5, maxGold: 1 },
  );
  assert.match(resumed, /交易了 1 次/);
  assert.match(resumed, /到达上限/);
  assert.equal(checkpoints.at(-1)?.barters, 1);
  assert.ok(
    checkpoints.every((checkpoint) => (checkpoint.barters ?? 0) <= 1),
    '确认次数不超过 maxGold',
  );
});

test('交易：抢占续做只按已确认次数计入，不突破 maxGold', async () => {
  const controller = new AbortController();
  const checkpoints: any[] = [];
  let activateCalls = 0;
  const bot = makeBot({
    goldArmor: true,
    gold: 5,
    onBarter: (b) => {
      activateCalls += 1;
      barter(b, true);
    },
  });
  bot.waitForTicks = async () => {
    if (activateCalls === 2) controller.abort();
  };
  const first = await tradeWithPiglin(
    bot,
    { signal: controller.signal, checkpoint: (value: unknown) => checkpoints.push(value) },
    { item: 'ender_pearl', count: 5, maxGold: 2 },
  );
  assert.match(first, /被打断/);
  assert.match(first, /已交易 1 次/);
  const saved = checkpoints.at(-1);
  assert.equal(saved.barters, 1);

  const resumed = await tradeWithPiglin(
    bot,
    { signal: new AbortController().signal, checkpoint: (value: unknown) => checkpoints.push(value) },
    { item: 'ender_pearl', count: 5, maxGold: 2 },
    saved,
  );
  assert.match(resumed, /交易了 2 次/);
  assert.match(resumed, /到达上限/);
  assert.equal(checkpoints.at(-1).barters, 2);
  assert.ok(
    checkpoints.every((checkpoint) => checkpoint.barters <= 2),
    '确认次数不超过 maxGold',
  );
});

test('交易：调用前已取消时不装备护甲/金锭，也不发起交易', async () => {
  const controller = new AbortController();
  controller.abort();
  const bot = makeBot({ gold: 2 });
  bot.inventory.slots[20] = { name: 'golden_helmet', count: 1, slot: 20 };
  let equipCalls = 0;
  let activateCalls = 0;
  let waitCalls = 0;
  bot.equip = async () => {
    equipCalls += 1;
  };
  bot.activateEntity = async () => {
    activateCalls += 1;
  };
  bot.waitForTicks = async () => {
    waitCalls += 1;
  };
  const checkpoints: any[] = [];
  const text = await tradeWithPiglin(
    bot,
    { signal: controller.signal, checkpoint: (value: unknown) => checkpoints.push(value) },
    { item: 'ender_pearl', count: 1 },
  );
  assert.match(text, /被打断/);
  assert.match(text, /已交易 0 次/);
  assert.equal(equipCalls, 0);
  assert.equal(activateCalls, 0);
  assert.equal(waitCalls, 0);
  assert.deepEqual(checkpoints, []);
});

test('交易：装备金锭时被取消后不再右键猪灵或计数', async () => {
  const controller = new AbortController();
  const bot = makeBot({ goldArmor: true, gold: 2 });
  let activateCalls = 0;
  let waitCalls = 0;
  bot.equip = async (_item: unknown, slot: string) => {
    if (slot === 'hand') controller.abort();
  };
  bot.activateEntity = async () => {
    activateCalls += 1;
  };
  bot.waitForTicks = async () => {
    waitCalls += 1;
  };
  const checkpoints: any[] = [];
  const text = await tradeWithPiglin(
    bot,
    { signal: controller.signal, checkpoint: (value: unknown) => checkpoints.push(value) },
    { item: 'ender_pearl', count: 1 },
  );
  assert.match(text, /被打断/);
  assert.match(text, /已交易 0 次/);
  assert.equal(activateCalls, 0);
  assert.equal(waitCalls, 0);
  assert.deepEqual(checkpoints, []);
});

test('交易：右键猪灵时被取消后不再等待或计数', async () => {
  const controller = new AbortController();
  const bot = makeBot({ goldArmor: true, gold: 2 });
  let waitCalls = 0;
  bot.activateEntity = async () => {
    controller.abort();
  };
  bot.waitForTicks = async () => {
    waitCalls += 1;
  };
  const checkpoints: any[] = [];
  const text = await tradeWithPiglin(
    bot,
    { signal: controller.signal, checkpoint: (value: unknown) => checkpoints.push(value) },
    { item: 'ender_pearl', count: 1 },
  );
  assert.match(text, /被打断/);
  assert.match(text, /已交易 0 次/);
  assert.equal(waitCalls, 0);
  assert.deepEqual(checkpoints, []);
});

test('交易：猪灵读不到 baby 标记时不当作成年，跳过并说明未知数量', async () => {
  let traded = 0;
  const bot = makeBot({
    goldArmor: true,
    gold: 2,
    onBarter: () => {
      traded += 1;
    },
  });
  delete bot.entities['9'].metadata[17];
  const text = await tradeWithPiglin(bot, context(), { item: 'ender_pearl', count: 1 });
  assert.match(text, /没有成年猪灵/);
  assert.match(text, /读不到.*标记|无法判断是否成年/);
  assert.equal(traded, 0);
  assert.equal(bot.inventory.slots[36]?.count, 2);
});

test('交易：幼年猪灵（metadata baby=true）不交易，即使身高仍是 1.95', async () => {
  let traded = 0;
  const bot = makeBot({
    goldArmor: true,
    gold: 1,
    onBarter: () => {
      traded += 1;
    },
  });
  bot.entities['9'].metadata[17] = true;
  assert.equal(bot.entities['9'].height, 1.95);
  const text = await tradeWithPiglin(bot, context(), { item: 'ender_pearl', count: 1 });
  assert.match(text, /没有成年猪灵/);
  assert.equal(traded, 0);
});

test('交易：count/radius/maxGold 非法时明确报错，不静默交易', async () => {
  for (const args of [
    { count: Number.NaN },
    { count: Number.POSITIVE_INFINITY },
    { count: 1.5 },
    { radius: Number.NaN },
    { radius: Number.POSITIVE_INFINITY },
    { radius: 2.5 },
    { maxGold: '5' },
  ]) {
    let traded = 0;
    const bot = makeBot({
      goldArmor: true,
      gold: 2,
      onBarter: () => {
        traded += 1;
      },
    });
    const text = await tradeWithPiglin(bot, context(), { item: 'ender_pearl', count: 1, ...args });
    assert.match(text, /count|radius|maxGold/, `参数 ${JSON.stringify(args)} 应报参数错误`);
    assert.match(text, /必须|无效/);
    assert.equal(traded, 0);
    assert.equal(bot.inventory.slots[36]?.count, 2);
  }
});

test('交易：检查点累计次数无效时明确报错', async () => {
  const bot = makeBot({ goldArmor: true, gold: 2 });
  const text = await tradeWithPiglin(bot, context(), { item: 'ender_pearl', count: 1 }, { barters: Number.NaN });
  assert.match(text, /barters|检查点/);
  assert.match(text, /必须|无效/);
});

test('交易：count 小于 1 按 1 处理，radius 夹到 2–32', async () => {
  const countBot = makeBot({ goldArmor: true, gold: 2, onBarter: (b) => barter(b, true) });
  const countText = await tradeWithPiglin(countBot, context(), { item: 'ender_pearl', count: 0 });
  assert.match(countText, /交易完成/);
  assert.match(countText, /拿到 1 个 ender_pearl/);

  const lower = makeBot({ goldArmor: true, gold: 1, onBarter: (b) => barter(b, true) });
  lower.entities['9'].position = { x: 1.5, y: 64, z: 0 };
  const lowerText = await tradeWithPiglin(lower, context(), { item: 'ender_pearl', count: 1, radius: 0 });
  assert.match(lowerText, /交易完成/);

  const upper = makeBot({ goldArmor: true, gold: 1 });
  upper.entities['9'].position = { x: 40, y: 64, z: 0 };
  const upperText = await tradeWithPiglin(upper, context(), { item: 'ender_pearl', count: 1, radius: 100 });
  assert.match(upperText, /附近 32 格没有成年猪灵/);
});

test('交易：maxGold 非正数或非有限值按不限处理', async () => {
  for (const maxGold of [0, -5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const bot = makeBot({ goldArmor: true, gold: 2, onBarter: (b) => barter(b, true) });
    const text = await tradeWithPiglin(bot, context(), { item: 'ender_pearl', count: 2, maxGold });
    assert.match(text, /交易完成/);
    assert.match(text, /拿到 2 个 ender_pearl/);
  }
});

test('交易：端详等待 120 tick，掉落确认最多再等 10×4 tick；没等到掉落不算确认交易', async () => {
  const waits: number[] = [];
  const checkpoints: any[] = [];
  const bot = makeBot({ goldArmor: true, gold: 1, onBarter: (b) => barter(b, false, { drop: false }) });
  bot.waitForTicks = async (ticks: number) => {
    waits.push(ticks);
  };
  const text = await tradeWithPiglin(
    bot,
    { signal: new AbortController().signal, checkpoint: (value: unknown) => checkpoints.push(value) },
    { item: 'ender_pearl', count: 1 },
  );
  assert.match(text, /等待猪灵交易结果失败/);
  assert.match(text, /没等到掉落物/);
  assert.match(text, /已交易 0 次/);
  assert.deepEqual(checkpoints, []);
  assert.deepEqual(waits, [120, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4]);
});

test('交易：交易掉落走统一拾取，单次最多捡 4 件', async () => {
  let gotoCalls = 0;
  const goals: any[] = [];
  const bot = makeBot({
    goldArmor: true,
    gold: 1,
    onBarter: (b) => {
      barter(b, false, { drop: false });
      for (let i = 0; i < 5; i += 1) {
        b.entities[`50${i}`] = { id: 500 + i, name: 'item', position: { x: 1 + i * 0.2, y: 64, z: 0 } };
      }
    },
  });
  bot.setPickupGoto((goal: any) => {
    gotoCalls += 1;
    goals.push(goal);
    const key = Object.keys(bot.entities).find((id) => bot.entities[id]?.name === 'item');
    if (key != null) delete bot.entities[key];
    return true;
  });
  const text = await tradeWithPiglin(bot, context(), { item: 'ender_pearl', count: 1 });
  assert.match(text, /金锭用完/);
  assert.equal(gotoCalls, 4, '单次拾取最多 4 件');
  assert.equal(Object.values(bot.entities).filter((entity: any) => entity?.name === 'item').length, 1);
  assert.deepEqual(goals[0].toJSON(), { type: 'GoalNear', x: 1, y: 64, z: 0, range: 0.8 });
});

test('交易：掉落确认与拾取沿用 trade 自己的 8 格半径，9 格外掉落不算确认交易', async () => {
  const bot = makeBot({
    goldArmor: true,
    gold: 1,
    onBarter: (b) => {
      barter(b, false, { drop: false });
      b.addDrop({ x: 10, y: 64, z: 0 }); // 猪灵在 (1,64,0)，距离 9 格 > 8
    },
  });
  const text = await tradeWithPiglin(bot, context(), { item: 'ender_pearl', count: 1 });
  assert.match(text, /等待猪灵交易结果失败/);
  assert.match(text, /已交易 0 次/);
});

test('交易：装备金装备出错时如实报告原因，不伪装成没有金装备', async () => {
  const bot = makeBot({ gold: 2 });
  bot.inventory.slots[20] = { name: 'golden_helmet', count: 1, slot: 20 };
  bot.equip = async () => {
    throw new Error('equip boom');
  };
  const text = await tradeWithPiglin(bot, context(), { item: 'ender_pearl', count: 1 });
  assert.match(text, /装备金装备失败/);
  assert.match(text, /equip boom/);
  assert.doesNotMatch(text, /没有金装备/);
});

test('交易：某个掉落物坐标不可读时跳过它，继续在可读目标中确认掉落', async () => {
  let pickupGotos = 0;
  const checkpoints: any[] = [];
  const bot = makeBot({
    goldArmor: true,
    gold: 1,
    onBarter: (b) => barter(b, false, { drop: false }),
  });
  bot.entities['50'] = { id: 50, name: 'item', position: { x: Number.NaN, y: 64, z: 0 } };
  bot.entities['51'] = { id: 51, name: 'item', position: { x: 1, y: 64, z: 0 } };
  bot.setPickupGoto(() => {
    pickupGotos += 1;
    delete bot.entities['51'];
    return true;
  });
  const text = await tradeWithPiglin(
    bot,
    { signal: new AbortController().signal, checkpoint: (value: unknown) => checkpoints.push(value) },
    { item: 'ender_pearl', count: 1 },
  );
  assert.match(text, /金锭用完/);
  assert.equal(pickupGotos, 1);
  assert.equal(checkpoints.at(-1)?.barters, 1);
});

test('交易：读取掉落物坐标抛错时不整体抛错，也不把交易算成功', async () => {
  const checkpoints: any[] = [];
  const bot = makeBot({
    goldArmor: true,
    gold: 1,
    onBarter: (b) => barter(b, false, { drop: false }),
  });
  const broken: any = { id: 50, name: 'item' };
  Object.defineProperty(broken, 'position', {
    get() {
      throw new Error('pos boom');
    },
  });
  bot.entities['50'] = broken;
  const text = await tradeWithPiglin(
    bot,
    { signal: new AbortController().signal, checkpoint: (value: unknown) => checkpoints.push(value) },
    { item: 'ender_pearl', count: 1 },
  );
  assert.match(text, /等待猪灵交易结果失败/);
  assert.match(text, /没等到掉落物|坐标读不到/);
  assert.match(text, /已交易 0 次/);
  assert.doesNotMatch(text, /pos boom/);
  assert.deepEqual(checkpoints, []);
});

test('交易拾取沿用注入的共享威胁跟踪器宽限，不另建默认扫描', async () => {
  let now = 0;
  let walled = false;
  const bot = makeBot({
    goldArmor: true,
    gold: 1,
    onBarter: (b) => {
      barter(b, false, { drop: false });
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
  bot.setPickupGoto(() => {
    gotoCount += 1;
    return true;
  });
  const tracker = new ThreatTracker(bot, { now: () => now });
  assert.equal(tracker.scanContext(0).threats.length, 1, '先看到威胁');

  const text = await tradeWithPiglin(bot, context(), { item: 'ender_pearl', count: 1 }, undefined, {
    threatTracker: tracker,
  });
  assert.match(text, /金锭用完/);
  assert.equal(gotoCount, 0, '宽限内共享追踪器拦下交易拾取寻路');
});
