/** 窗口适配与槽位操作：地址→窗口槽位索引映射、开窗关窗与作用域键、观察读写、移动/交换执行与回读。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  moveInWindow,
  openWindowContext,
  parseCoords,
  readRawSlot,
  readSlotIdentity,
  readWindowObservations,
  recordPlayerObservations,
  recordWindowObservations,
  slotIndexInWindow,
  swapInWindow,
  type WindowContext,
} from '../src/body/window_ops.ts';
import { INV_SCOPE_KEY, ObservationStore, parseSlotAddress, type SlotAddress } from '../src/body/slots.ts';
import type { ActionContext } from '../src/shared/body.ts';
import { makeSlotBot, makeSlotItem, type FakeSlotBot } from './fake_slot_bot.ts';

function actionContext(): ActionContext {
  const aborter = new AbortController();
  return { signal: aborter.signal, checkpoint: () => {} };
}

function addr(raw: string): SlotAddress {
  const parsed = parseSlotAddress(raw);
  assert.ok(parsed.ok, `测试地址应当合法：${raw}`);
  return parsed.address;
}

/** 开窗并断言成功；失败直接抛出回执消息，让测试停在第一现场。 */
async function mustOpen<K extends WindowContext['kind']>(
  bot: FakeSlotBot,
  kind: K,
  addresses: readonly SlotAddress[] = [],
  coords: unknown = undefined,
  context: ActionContext = actionContext(),
): Promise<{ ctx: Extract<WindowContext, { kind: K }>; close: () => void }> {
  const result = await openWindowContext(bot, kind, addresses, coords, context);
  if (!result.ok) throw new Error(`预期开窗成功，实际失败：${result.message}`);
  return { ctx: result.ctx as Extract<WindowContext, { kind: K }>, close: result.close };
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

test('parseCoords：与现有 "x,y,z" 规则一致，格式不对返回 null', () => {
  assert.deepEqual(parseCoords('1,2,3'), { x: 1, y: 2, z: 3 });
  assert.deepEqual(parseCoords(' 1 , -2 , 3.5 '), { x: 1, y: -2, z: 3.5 });
  assert.equal(parseCoords('abc'), null);
  assert.equal(parseCoords('1,2'), null);
  assert.equal(parseCoords('1,2,3,4'), null);
  assert.equal(parseCoords(''), null);
  assert.equal(parseCoords(123), null);
  assert.equal(parseCoords(undefined), null);
});

test('开窗：容器 inventoryStart 非法时拒绝并关窗，不交付缺少 containerCount 的上下文', async () => {
  const bot = makeSlotBot({ blocks: { '0,64,0': { name: 'chest' } } });
  const open = bot.openContainer.bind(bot);
  bot.openContainer = async (block) => {
    const win = await open(block);
    win.inventoryStart = 0;
    return win;
  };
  const result = await openWindowContext(bot, 'container', [], '0,64,0', actionContext());
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.message, /缺少有效的 inventoryStart/);
  assert.equal(bot.currentWindow, null, '拒绝后窗口已关闭，不泄漏');
  assert.equal(bot.closedWindows.length, 1);
});

test('窗口映射：玩家绝对槽位、容器 0..N-1 与 inv 9–44、熔炉逻辑槽；非法引用开窗即拒绝', async () => {
  // player：inv:X 就是绝对槽位 X
  const playerBot = makeSlotBot();
  const player = await mustOpen(playerBot, 'player');
  assert.equal(slotIndexInWindow(player.ctx, addr('inv:5')), 5);
  assert.equal(slotIndexInWindow(player.ctx, addr('inv:12')), 12);
  assert.equal(slotIndexInWindow(player.ctx, addr('inv:45')), 45);

  // container（27 槽）：container:N 是 N；inv:X 是 27 + (X - 9)
  const chestBot = makeSlotBot({ blocks: { '0,64,0': { name: 'chest' } } });
  const chest = await mustOpen(chestBot, 'container', [addr('container:3'), addr('inv:12')], '0,64,0');
  assert.equal(slotIndexInWindow(chest.ctx, addr('container:3')), 3);
  assert.equal(slotIndexInWindow(chest.ctx, addr('container:26')), 26);
  assert.equal(slotIndexInWindow(chest.ctx, addr('inv:9')), 27);
  assert.equal(slotIndexInWindow(chest.ctx, addr('inv:12')), 30);
  assert.equal(slotIndexInWindow(chest.ctx, addr('inv:44')), 62);

  // furnace：input/fuel/output 是 0/1/2；inv:X 是 3 + (X - 9)
  const furnaceBot = makeSlotBot({ blocks: { '0,64,0': { name: 'furnace' } } });
  const furnace = await mustOpen(furnaceBot, 'furnace', [addr('furnace:input'), addr('inv:9')], '0,64,0');
  assert.equal(slotIndexInWindow(furnace.ctx, addr('furnace:input')), 0);
  assert.equal(slotIndexInWindow(furnace.ctx, addr('furnace:fuel')), 1);
  assert.equal(slotIndexInWindow(furnace.ctx, addr('furnace:output')), 2);
  assert.equal(slotIndexInWindow(furnace.ctx, addr('inv:9')), 3);
  assert.equal(slotIndexInWindow(furnace.ctx, addr('inv:44')), 38);

  // 非法：container:27 越界（不能落到玩家区槽位上）
  const overflow = await openWindowContext(chestBot, 'container', [addr('container:27')], '0,64,0', actionContext());
  assert.equal(overflow.ok, false);
  if (!overflow.ok) assert.match(overflow.message, /container:0–26/);
  // 校验失败不留半开窗口
  assert.equal(chestBot.closedWindows.length, 1);

  // 非法：容器窗口里的 inv:5 / inv:45（窗口只有 inv:9–44）
  const armor = await openWindowContext(chestBot, 'container', [addr('inv:5')], '0,64,0', actionContext());
  assert.equal(armor.ok, false);
  if (!armor.ok) assert.match(armor.message, /inv:9–44/);
  const offhand = await openWindowContext(chestBot, 'container', [addr('inv:45')], '0,64,0', actionContext());
  assert.equal(offhand.ok, false);
  if (!offhand.ok) assert.match(offhand.message, /inv:9–44/);

  // 非法：furnace 配 container:0（一次操作只能在一个窗口上下文里）
  const mixed = await openWindowContext(furnaceBot, 'furnace', [addr('container:0')], '0,64,0', actionContext());
  assert.equal(mixed.ok, false);
  if (!mixed.ok) assert.match(mixed.message, /背包中转/);
  // 反向混用：container 配 furnace:input 同样拒绝
  const mixedBack = await openWindowContext(chestBot, 'container', [addr('furnace:input')], '0,64,0', actionContext());
  assert.equal(mixedBack.ok, false);
  if (!mixedBack.ok) assert.match(mixedBack.message, /背包中转/);
});

test('开窗：coords 显式与最近搜索；熔炉族指路；没有熔炉直接拒绝且不放置方块', async () => {
  // 容器 coords 指向熔炉：指路 furnace 工具
  const mixedBot = makeSlotBot({ blocks: { '0,64,0': { name: 'furnace' } } });
  const furnaceGuide = await openWindowContext(mixedBot, 'container', [], '0,64,0', actionContext());
  assert.equal(furnaceGuide.ok, false);
  if (!furnaceGuide.ok) assert.match(furnaceGuide.message, /是熔炉：用 furnace 工具（read \/ smelt）/);

  // coords 看不到方块 / 不是容器 / 格式不对：都给明确错误
  const emptyBot = makeSlotBot();
  const invisible = await openWindowContext(emptyBot, 'container', [], '9,64,9', actionContext());
  assert.equal(invisible.ok, false);
  if (!invisible.ok) assert.match(invisible.message, /看不到方块/);
  const stoneBot = makeSlotBot({ blocks: { '9,64,9': { name: 'stone' } } });
  const notContainer = await openWindowContext(stoneBot, 'container', [], '9,64,9', actionContext());
  assert.equal(notContainer.ok, false);
  if (!notContainer.ok) assert.match(notContainer.message, /是 stone，不是容器/);
  const badCoords = await openWindowContext(stoneBot, 'container', [], 'abc', actionContext());
  assert.equal(badCoords.ok, false);
  if (!badCoords.ok) assert.match(badCoords.message, /coords 格式不对/);

  // 最近搜索：不带 coords 找 4 格内熔炉，回执带实际方块与坐标
  const searchBot = makeSlotBot({
    blocks: { '2,64,0': { name: 'lit_furnace' } },
    entityPosition: { x: 0, y: 64, z: 0 },
  });
  const searched = await mustOpen(searchBot, 'furnace');
  assert.deepEqual(searched.ctx.coords, { x: 2, y: 64, z: 0 });
  assert.equal(searched.ctx.block.name, 'lit_furnace');
  assert.equal(searched.ctx.scopeKey, 'furnace|minecraft:overworld|single|2,64,0');

  // 没有熔炉：直接拒绝，提示 placeBlock/coords，且绝不放置方块、不探方块
  const missing = await openWindowContext(makeSlotBot(), 'furnace', [], undefined, actionContext());
  assert.equal(missing.ok, false);
  if (!missing.ok) {
    assert.equal(missing.message, '附近 4 格没有熔炉：先用 placeBlock 放一个，或用 coords 指定已有熔炉。');
  }
  const quietBot = makeSlotBot();
  await openWindowContext(quietBot, 'furnace', [], undefined, actionContext());
  assert.equal(quietBot.blockAtCalls, 0);
  assert.equal(quietBot.placeBlockCalls, 0);

  // 双箱两个半箱：从任一半开窗得到同一个作用域键（pair 键）
  const pairBot = makeSlotBot({
    blocks: { '0,64,0': { name: 'chest' }, '1,64,0': { name: 'chest' } },
    containerSize: 54,
  });
  const left = await mustOpen(pairBot, 'container', [], '0,64,0');
  const right = await mustOpen(pairBot, 'container', [], '1,64,0');
  assert.equal(left.ctx.scopeKey, right.ctx.scopeKey);
  assert.equal(left.ctx.scopeKey, 'container|minecraft:overworld|pair|0,64,0;1,64,0');
  assert.equal(left.ctx.containerCount, 54);

  // 开窗超时：有界等待，不留 currentWindow（这次确实发起过开窗）
  let timeoutOpenCalls = 0;
  const hanging = makeSlotBot({
    blocks: { '0,64,0': { name: 'chest' } },
    onOpen: () => {
      timeoutOpenCalls++;
      return new Promise(() => {});
    },
  });
  const timedOut = await openWindowContext(hanging, 'container', [], '0,64,0', actionContext(), { timeoutMs: 20 });
  assert.equal(timedOut.ok, false);
  if (!timedOut.ok) assert.match(timedOut.message, /打开 chest 超过 20 毫秒/);
  assert.equal(timeoutOpenCalls, 1);
  assert.equal(hanging.currentWindow, null);

  // 已取消：连开窗都不发起（onOpen 一次都不被调用，不留窗口）
  let abortedOpenCalls = 0;
  const abortBot = makeSlotBot({
    blocks: { '0,64,0': { name: 'chest' } },
    onOpen: () => {
      abortedOpenCalls++;
    },
  });
  const aborter = new AbortController();
  aborter.abort();
  const cancelled = await openWindowContext(abortBot, 'container', [], '0,64,0', {
    signal: aborter.signal,
    checkpoint: () => {},
  });
  assert.equal(cancelled.ok, false);
  if (!cancelled.ok) assert.match(cancelled.message, /取消/);
  assert.equal(abortedOpenCalls, 0);
  assert.equal(abortBot.currentWindow, null);

  // player 分支已取消：也不关闭残留窗口
  const playerCancelBot = makeSlotBot({
    blocks: { '0,64,0': { name: 'chest' } },
    entityPosition: { x: 0, y: 64, z: 0 },
  });
  await mustOpen(playerCancelBot, 'container');
  assert.equal(playerCancelBot.currentWindow != null, true);
  const playerCancelled = await openWindowContext(playerCancelBot, 'player', [], undefined, {
    signal: aborter.signal,
    checkpoint: () => {},
  });
  assert.equal(playerCancelled.ok, false);
  if (!playerCancelled.ok) assert.match(playerCancelled.message, /取消/);
  assert.equal(playerCancelBot.closedWindows.length, 0);

  // close 只关一次；player 窗口的 close 是空操作
  const closeBot = makeSlotBot({
    blocks: { '0,64,0': { name: 'chest' } },
    entityPosition: { x: 0, y: 64, z: 0 },
  });
  const opened = await mustOpen(closeBot, 'container');
  assert.equal(closeBot.currentWindow != null, true);
  opened.close();
  opened.close();
  assert.equal(closeBot.currentWindow, null);
  assert.equal(closeBot.closedWindows.length, 1);
  const playerOpened = await mustOpen(makeSlotBot(), 'player');
  playerOpened.close();
});

test('开窗超时/取消后晚 resolve 的窗口被结算清理关掉，不泄漏成 currentWindow', async () => {
  // onOpen 50ms 后才 resolve；有界等待 20ms 就失败返回——但底层开窗 promise 仍会 resolve。
  // 泄漏的窗口会成为 bot.currentWindow，反射直调的 bot.equip 会把容器槽当背包槽点。
  // 结算清理：晚开出来的窗口立刻被关掉（只关 resolve 出来的这一个）。
  const timedOutBot = makeSlotBot({
    blocks: { '0,64,0': { name: 'chest' } },
    onOpen: () => sleep(50),
  });
  const timedOut = await openWindowContext(timedOutBot, 'container', [], '0,64,0', actionContext(), {
    timeoutMs: 20,
  });
  assert.equal(timedOut.ok, false);
  if (!timedOut.ok) assert.match(timedOut.message, /打开 chest 超过 20 毫秒/);
  assert.equal(timedOutBot.currentWindow, null, '超时时刻窗口还没开出来');
  await sleep(150); // 等晚 resolve 的窗口出现并被结算清理关掉
  assert.equal(timedOutBot.currentWindow, null, '晚开的窗口不能留在 currentWindow 上');
  assert.equal(timedOutBot.closedWindows.length, 1);

  // 取消（开窗进行中 signal abort）：有界等待同样失败，晚开的窗口照样被关掉。
  const abortedBot = makeSlotBot({
    blocks: { '0,64,0': { name: 'chest' } },
    onOpen: () => sleep(50),
  });
  const aborter = new AbortController();
  const pending = openWindowContext(abortedBot, 'container', [], '0,64,0', {
    signal: aborter.signal,
    checkpoint: () => {},
  });
  setTimeout(() => aborter.abort(), 10);
  const cancelled = await pending;
  assert.equal(cancelled.ok, false);
  if (!cancelled.ok) assert.match(cancelled.message, /取消/);
  await sleep(150);
  assert.equal(abortedBot.currentWindow, null);
  assert.equal(abortedBot.closedWindows.length, 1);
});

test('容器方块集合与 openContainer 一致：非存储方块拒绝，16 色潜影盒可开', async () => {
  // 工作台/铁砧/酿造台/附魔台打开的不是存储容器窗口：真实 openContainer 会抛错，
  // 容器工具的方块集合不能收录它们——按名字直接拒绝，连窗都不开。
  for (const name of ['crafting_table', 'anvil', 'brewing_stand', 'enchanting_table']) {
    const bot = makeSlotBot({ blocks: { '0,64,0': { name } } });
    const result = await openWindowContext(bot, 'container', [], '0,64,0', actionContext());
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.message, new RegExp(`是 ${name}，不是容器`));
    assert.equal(bot.closedWindows.length, 0);
    assert.equal(bot.currentWindow, null);
  }
  // 假 bot 自身按真实行为校验：对非存储方块 openContainer 直接抛错（防止集合悄悄混进无效条目）。
  const strictBot = makeSlotBot({ blocks: { '0,64,0': { name: 'crafting_table' } } });
  await assert.rejects(
    () => strictBot.openContainer({ name: 'crafting_table', position: { x: 0, y: 64, z: 0 } }),
    /neither a block nor an entity/,
  );
  // 彩色潜影盒是合法存储窗口：显式坐标与最近搜索都能打开。
  const shulkerBot = makeSlotBot({
    blocks: { '2,64,0': { name: 'white_shulker_box' } },
    entityPosition: { x: 0, y: 64, z: 0 },
  });
  const byCoords = await mustOpen(shulkerBot, 'container', [], '2,64,0');
  assert.equal(byCoords.ctx.block.name, 'white_shulker_box');
  byCoords.close();
  const bySearch = await mustOpen(shulkerBot, 'container');
  assert.deepEqual(bySearch.ctx.coords, { x: 2, y: 64, z: 0 });
  bySearch.close();
});

test('观察读写：inv 记到 inv 作用域，容器/熔炉记到窗口键；读回包含全部空槽', async () => {
  // player 窗口：inv:5..45 共 41 条，空槽写 null
  const bot = makeSlotBot();
  bot.inventory.slots[12] = makeSlotItem({ name: 'dirt', count: 10 });
  bot.inventory.slots[45] = makeSlotItem({ name: 'bread', count: 2 });
  const player = await mustOpen(bot, 'player');
  const observations = readWindowObservations(player.ctx);
  assert.equal(observations.length, 41);
  assert.equal(observations[0].address, 'inv:5');
  assert.equal(observations[0].scopeKey, INV_SCOPE_KEY);
  assert.equal(observations[0].item, null);
  assert.deepEqual(observations.find((entry) => entry.address === 'inv:12')?.item, { name: 'dirt', count: 10 });
  assert.deepEqual(observations.find((entry) => entry.address === 'inv:45')?.item, { name: 'bread', count: 2 });

  // readRawSlot/readSlotIdentity：原始对象与身份读取
  assert.equal(readRawSlot(player.ctx, addr('inv:12')), bot.inventory.slots[12]);
  assert.equal(readRawSlot(player.ctx, addr('inv:20')), null);
  assert.deepEqual(readSlotIdentity(player.ctx, addr('inv:12')), { name: 'dirt', count: 10 });
  assert.equal(readSlotIdentity(player.ctx, addr('inv:20')), null);

  // recordPlayerObservations：5–45 全部写入 inv 作用域，缺的写 null
  const store = new ObservationStore();
  recordPlayerObservations(bot, store);
  assert.deepEqual(store.get(INV_SCOPE_KEY, 'inv:12'), { name: 'dirt', count: 10 });
  assert.equal(store.get(INV_SCOPE_KEY, 'inv:20'), null);
  assert.deepEqual(store.get(INV_SCOPE_KEY, 'inv:45'), { name: 'bread', count: 2 });
  assert.equal(store.get(INV_SCOPE_KEY, 'inv:4'), undefined);

  // container 窗口：container:0..26 + inv:9..44 共 63 条；容器条目用窗口键，inv 条目用 inv 键
  const chestBot = makeSlotBot({
    blocks: { '0,64,0': { name: 'chest' } },
    entityPosition: { x: 0, y: 64, z: 0 },
  });
  const chest = await mustOpen(chestBot, 'container');
  chest.ctx.window.slots[0] = makeSlotItem({ name: 'iron_ingot', count: 5 });
  const chestObservations = readWindowObservations(chest.ctx);
  assert.equal(chestObservations.length, 63);
  assert.equal(chestObservations[0].address, 'container:0');
  assert.equal(chestObservations[0].scopeKey, chest.ctx.scopeKey);
  assert.deepEqual(chestObservations[0].item, { name: 'iron_ingot', count: 5 });
  assert.equal(chestObservations[1].item, null);
  assert.equal(chestObservations[27].address, 'inv:9');
  assert.equal(chestObservations[27].scopeKey, INV_SCOPE_KEY);
  const chestStore = new ObservationStore();
  recordWindowObservations(chestStore, chest.ctx);
  assert.deepEqual(chestStore.get(chest.ctx.scopeKey, 'container:0'), { name: 'iron_ingot', count: 5 });
  assert.equal(chestStore.get(chest.ctx.scopeKey, 'container:26'), null);
  assert.equal(chestStore.get(INV_SCOPE_KEY, 'inv:12'), null);

  // furnace 窗口：三个逻辑槽 + inv:9..44 共 39 条
  const furnaceBot = makeSlotBot({
    blocks: { '0,64,0': { name: 'furnace' } },
    entityPosition: { x: 0, y: 64, z: 0 },
  });
  const furnace = await mustOpen(furnaceBot, 'furnace');
  furnace.ctx.window.slots[2] = makeSlotItem({ name: 'iron_ingot', count: 3 });
  const furnaceObservations = readWindowObservations(furnace.ctx);
  assert.equal(furnaceObservations.length, 39);
  assert.equal(furnaceObservations[0].address, 'furnace:input');
  assert.equal(furnaceObservations[2].address, 'furnace:output');
  assert.deepEqual(furnaceObservations[2].item, { name: 'iron_ingot', count: 3 });
  assert.equal(furnaceObservations[3].address, 'inv:9');
  assert.equal(furnaceObservations[3].scopeKey, INV_SCOPE_KEY);
});

test('moveInWindow：调用 transfer 精确参数；回读一致成功；回读不符超时报错', async () => {
  const bot = makeSlotBot();
  const dirt = makeSlotItem({ name: 'dirt', count: 10 });
  bot.inventory.slots[12] = dirt;
  const opened = await mustOpen(bot, 'player', [addr('inv:12'), addr('inv:20')]);

  // 拆分移动 5 个：transfer 收到精确参数，回读一致即成功
  const result = await moveInWindow(
    bot,
    opened.ctx,
    addr('inv:12'),
    addr('inv:20'),
    5,
    { name: 'dirt', count: 5 },
    { name: 'dirt', count: 5 },
    actionContext(),
  );
  if (!result.ok) throw new Error(result.message);
  assert.equal(result.moved, 5);
  assert.deepEqual(result.fromAfter, { name: 'dirt', count: 5 });
  assert.deepEqual(result.toAfter, { name: 'dirt', count: 5 });
  assert.equal(bot.transferCalls.length, 1);
  const call = bot.transferCalls[0];
  assert.equal(call.window, bot.inventory);
  assert.equal(call.itemType, dirt.type);
  assert.equal(call.metadata, dirt.metadata);
  assert.equal(call.nbt, dirt.nbt);
  assert.equal(call.count, 5);
  assert.equal(call.sourceStart, 12);
  assert.equal(call.sourceEnd, 13);
  assert.equal(call.destStart, 20);
  assert.equal(call.destEnd, 21);
  assert.equal(bot.inventory.slots[12]?.count, 5);
  assert.equal(bot.inventory.slots[20]?.count, 5);

  // 合并移动：目标已有同类 5 个，再移 3 个 → 目标 8、源剩 2
  const merged = await moveInWindow(
    bot,
    opened.ctx,
    addr('inv:12'),
    addr('inv:20'),
    3,
    { name: 'dirt', count: 2 },
    { name: 'dirt', count: 8 },
    actionContext(),
  );
  assert.equal(merged.ok, true);
  assert.equal(bot.inventory.slots[12]?.count, 2);
  assert.equal(bot.inventory.slots[20]?.count, 8);

  // 回读不符：onTransfer 不更新槽位 + 短超时 → 如实报错，不假装成功
  const stalled = makeSlotBot({ onTransfer: () => {} });
  stalled.inventory.slots[12] = makeSlotItem({ name: 'dirt', count: 10 });
  const stalledOpened = await mustOpen(stalled, 'player', [addr('inv:12'), addr('inv:20')]);
  const mismatch = await moveInWindow(
    stalled,
    stalledOpened.ctx,
    addr('inv:12'),
    addr('inv:20'),
    5,
    { name: 'dirt', count: 5 },
    { name: 'dirt', count: 5 },
    actionContext(),
    20,
  );
  assert.equal(mismatch.ok, false);
  if (!mismatch.ok) {
    assert.match(mismatch.message, /移动后回读不符：inv:12 现在是 dirt×10，inv:20 现在是 空。/);
  }
  assert.equal(stalled.inventory.slots[20], null);

  // transfer 抛错：如实报告失败
  const failing = makeSlotBot({
    onTransfer: () => {
      throw new Error('destination full');
    },
  });
  failing.inventory.slots[12] = makeSlotItem({ name: 'dirt', count: 10 });
  const failingOpened = await mustOpen(failing, 'player', [addr('inv:12'), addr('inv:20')]);
  const failed = await moveInWindow(
    failing,
    failingOpened.ctx,
    addr('inv:12'),
    addr('inv:20'),
    5,
    { name: 'dirt', count: 5 },
    { name: 'dirt', count: 5 },
    actionContext(),
  );
  assert.equal(failed.ok, false);
  if (!failed.ok) assert.match(failed.message, /移动 inv:12 → inv:20 失败：destination full/);

  // 源空：执行前拒绝，不调用 transfer
  const emptyResult = await moveInWindow(
    failing,
    failingOpened.ctx,
    addr('inv:30'),
    addr('inv:20'),
    1,
    null,
    null,
    actionContext(),
  );
  assert.equal(emptyResult.ok, false);
  if (!emptyResult.ok) assert.match(emptyResult.message, /源槽 inv:30 是空的/);

  // 已取消：transfer 根本不发起，槽位不变
  const preAborter = new AbortController();
  preAborter.abort();
  const freshBot = makeSlotBot();
  freshBot.inventory.slots[12] = makeSlotItem({ name: 'dirt', count: 10 });
  const freshOpened = await mustOpen(freshBot, 'player', [addr('inv:12'), addr('inv:20')]);
  const preCancelled = await moveInWindow(
    freshBot,
    freshOpened.ctx,
    addr('inv:12'),
    addr('inv:20'),
    5,
    { name: 'dirt', count: 5 },
    { name: 'dirt', count: 5 },
    { signal: preAborter.signal, checkpoint: () => {} },
  );
  assert.equal(preCancelled.ok, false);
  if (!preCancelled.ok) assert.match(preCancelled.message, /移动 inv:12 → inv:20 被取消，未做任何修改。/);
  assert.equal(freshBot.transferCalls.length, 0);
  assert.equal(freshBot.inventory.slots[12]?.count, 10);
  assert.equal(freshBot.inventory.slots[20], null);

  // 进行中取消：回读等待遵守 context.signal，abort 后报取消而不是成功
  const aborter = new AbortController();
  const delaying = makeSlotBot({
    onTransfer: async (_call, applyDefault) => {
      await sleep(50);
      applyDefault();
    },
  });
  delaying.inventory.slots[12] = makeSlotItem({ name: 'dirt', count: 10 });
  const delayingOpened = await mustOpen(delaying, 'player', [addr('inv:12'), addr('inv:20')]);
  const cancelTimer = setTimeout(() => aborter.abort(), 10);
  const cancelled = await moveInWindow(
    delaying,
    delayingOpened.ctx,
    addr('inv:12'),
    addr('inv:20'),
    5,
    { name: 'dirt', count: 5 },
    { name: 'dirt', count: 5 },
    { signal: aborter.signal, checkpoint: () => {} },
  );
  clearTimeout(cancelTimer);
  assert.equal(cancelled.ok, false);
  if (!cancelled.ok) assert.match(cancelled.message, /移动 inv:12 → inv:20 被取消，槽位状态未确认/);
  // 进行中的 transfer 仍可能落地（点击已发出）——这正是回执说"状态未确认"而非"未做任何修改"的原因
  await sleep(80);
  assert.equal(delaying.inventory.slots[12]?.count, 5);
  assert.equal(delaying.inventory.slots[20]?.count, 5);
});

test('swapInWindow：调用 moveSlotItem 并回读交换结果', async () => {
  const bot = makeSlotBot();
  bot.inventory.slots[12] = makeSlotItem({ name: 'dirt', count: 10 });
  bot.inventory.slots[13] = makeSlotItem({ name: 'bread', count: 3 });
  const opened = await mustOpen(bot, 'player', [addr('inv:12'), addr('inv:13')]);

  const result = await swapInWindow(
    bot,
    opened.ctx,
    addr('inv:12'),
    addr('inv:13'),
    { name: 'bread', count: 3 },
    { name: 'dirt', count: 10 },
    actionContext(),
  );
  if (!result.ok) throw new Error(result.message);
  assert.deepEqual(result.aAfter, { name: 'bread', count: 3 });
  assert.deepEqual(result.bAfter, { name: 'dirt', count: 10 });
  assert.deepEqual(bot.moveSlotCalls, [[12, 13]]);
  assert.equal(bot.inventory.slots[12]?.name, 'bread');
  assert.equal(bot.inventory.slots[13]?.name, 'dirt');

  // 回读不符：期望与交换结果对不上 → 短超时报错。
  // 用新 bot（12=dirt×10、13=空）：交换后 12 变空、13 得 dirt×10，期望故意写错。
  const mismatchBot = makeSlotBot();
  mismatchBot.inventory.slots[12] = makeSlotItem({ name: 'dirt', count: 10 });
  const mismatchOpened = await mustOpen(mismatchBot, 'player', [addr('inv:12'), addr('inv:13')]);
  const mismatch = await swapInWindow(
    mismatchBot,
    mismatchOpened.ctx,
    addr('inv:12'),
    addr('inv:13'),
    { name: 'dirt', count: 10 },
    { name: 'bread', count: 1 },
    actionContext(),
    20,
  );
  assert.equal(mismatch.ok, false);
  if (!mismatch.ok) {
    assert.match(mismatch.message, /交换后回读不符：inv:12 现在是 空，inv:13 现在是 dirt×10。/);
  }

  // 已取消：不发起交换、不改动槽位
  const aborter = new AbortController();
  aborter.abort();
  const cancelled = await swapInWindow(
    bot,
    opened.ctx,
    addr('inv:12'),
    addr('inv:13'),
    { name: 'bread', count: 3 },
    { name: 'dirt', count: 10 },
    { signal: aborter.signal, checkpoint: () => {} },
  );
  assert.equal(cancelled.ok, false);
  if (!cancelled.ok) assert.match(cancelled.message, /交换 inv:12 ↔ inv:13 被取消，未做任何修改。/);
  assert.equal(bot.moveSlotCalls.length, 1);
  assert.equal(bot.inventory.slots[12]?.name, 'bread');

  // moveSlotItem 拒绝（事务超时/服务器拒绝）：如实报告失败，不抛出、不交换
  const rejectBot = makeSlotBot({
    onMoveSlot: () => {
      throw new Error('transaction timeout');
    },
  });
  rejectBot.inventory.slots[12] = makeSlotItem({ name: 'dirt', count: 10 });
  rejectBot.inventory.slots[13] = makeSlotItem({ name: 'bread', count: 3 });
  const rejectOpened = await mustOpen(rejectBot, 'player', [addr('inv:12'), addr('inv:13')]);
  const rejected = await swapInWindow(
    rejectBot,
    rejectOpened.ctx,
    addr('inv:12'),
    addr('inv:13'),
    { name: 'bread', count: 3 },
    { name: 'dirt', count: 10 },
    actionContext(),
  );
  assert.equal(rejected.ok, false);
  if (!rejected.ok) assert.match(rejected.message, /交换 inv:12 ↔ inv:13 失败：transaction timeout/);
  assert.equal(rejectBot.inventory.slots[12]?.name, 'dirt');
  assert.equal(rejectBot.inventory.slots[13]?.name, 'bread');

  // 进行中取消：moveSlotItem 挂起不返回，abort 让 withAbort 拒绝——报取消且不执行交换
  const stallAborter = new AbortController();
  const stallBot = makeSlotBot({ onMoveSlot: () => new Promise(() => {}) });
  stallBot.inventory.slots[12] = makeSlotItem({ name: 'dirt', count: 10 });
  stallBot.inventory.slots[13] = makeSlotItem({ name: 'bread', count: 3 });
  const stallOpened = await mustOpen(stallBot, 'player', [addr('inv:12'), addr('inv:13')]);
  const stallTimer = setTimeout(() => stallAborter.abort(), 10);
  const stalledSwap = await swapInWindow(
    stallBot,
    stallOpened.ctx,
    addr('inv:12'),
    addr('inv:13'),
    { name: 'bread', count: 3 },
    { name: 'dirt', count: 10 },
    { signal: stallAborter.signal, checkpoint: () => {} },
  );
  clearTimeout(stallTimer);
  assert.equal(stalledSwap.ok, false);
  if (!stalledSwap.ok) assert.match(stalledSwap.message, /交换 inv:12 ↔ inv:13 被取消，槽位状态未确认/);
  assert.equal(stallBot.moveSlotCalls.length, 1);
  assert.equal(stallBot.inventory.slots[12]?.name, 'dirt');
  assert.equal(stallBot.inventory.slots[13]?.name, 'bread');
});

test('跨窗口非法引用：move/swap 在执行前拒绝，不算出错误的窗口索引', async () => {
  // 容器窗口 + inv:5 / inv:45：拒绝且 transfer 一次都不调用
  const bot = makeSlotBot({ blocks: { '0,64,0': { name: 'chest' } } });
  bot.inventory.slots[5] = makeSlotItem({ name: 'dirt', count: 1 });
  bot.inventory.slots[45] = makeSlotItem({ name: 'bread', count: 1 });
  bot.inventory.slots[12] = makeSlotItem({ name: 'iron_ingot', count: 2 });
  const opened = await mustOpen(bot, 'container', [addr('container:0'), addr('inv:12')], '0,64,0');
  const armorMove = await moveInWindow(bot, opened.ctx, addr('inv:5'), addr('inv:12'), 1, null, null, actionContext());
  assert.equal(armorMove.ok, false);
  if (!armorMove.ok) assert.match(armorMove.message, /inv:9–44/);
  const offhandMove = await moveInWindow(
    bot,
    opened.ctx,
    addr('inv:45'),
    addr('container:0'),
    1,
    null,
    null,
    actionContext(),
  );
  assert.equal(offhandMove.ok, false);
  if (!offhandMove.ok) assert.match(offhandMove.message, /inv:9–44/);
  assert.equal(bot.transferCalls.length, 0);
  assert.equal(bot.inventory.slots[5]?.count, 1);

  // 容器窗口 + container:27（越界）：拒绝，不映射到玩家区槽位
  const overflowMove = await moveInWindow(
    bot,
    opened.ctx,
    addr('container:27'),
    addr('inv:12'),
    1,
    null,
    null,
    actionContext(),
  );
  assert.equal(overflowMove.ok, false);
  if (!overflowMove.ok) assert.match(overflowMove.message, /越界/);

  // 熔炉窗口 + container:0：拒绝混用，提示经背包中转，不调用 moveSlotItem
  const furnaceBot = makeSlotBot({ blocks: { '0,64,0': { name: 'furnace' } } });
  const furnace = await mustOpen(furnaceBot, 'furnace', [addr('furnace:input'), addr('inv:12')], '0,64,0');
  const mixedSwap = await swapInWindow(
    furnaceBot,
    furnace.ctx,
    addr('container:0'),
    addr('inv:12'),
    null,
    null,
    actionContext(),
  );
  assert.equal(mixedSwap.ok, false);
  if (!mixedSwap.ok) assert.match(mixedSwap.message, /背包中转/);
  assert.equal(furnaceBot.moveSlotCalls.length, 0);
});

test('readSlotIdentity/recordPlayerObservations：注册表贯通，附魔组件名称经 bot.registry 解析', async () => {
  // 回归：窗口身份读取与观察记录写入都必须把 bot.registry 传进 readItemIdentity，
  // 否则 1.21.4 附魔组件 id 解析不到名称（退化成 enchantment#8），观察指纹与快照标记都会错。
  const bot = makeSlotBot({ registry: { enchantments: { '8': { name: 'efficiency' } } } });
  bot.inventory.slots[12] = makeSlotItem({
    name: 'iron_pickaxe',
    count: 1,
    components: [{ type: 'enchantments', data: { enchantments: [{ id: 8, level: 4 }], showTooltip: true } }],
  });
  const opened = await mustOpen(bot, 'player');
  assert.deepEqual(readSlotIdentity(opened.ctx, addr('inv:12'))?.enchantments, ['efficiency IV']);
  const store = new ObservationStore();
  recordPlayerObservations(bot, store);
  assert.deepEqual(store.get(INV_SCOPE_KEY, 'inv:12')?.enchantments, ['efficiency IV']);
});
