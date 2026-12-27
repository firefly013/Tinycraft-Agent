/** moveItem 原语：移动/合并/拆分、交换、数量边界、跨窗口槽位映射与观察守卫、回读失败。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { makePrimitives } from '../src/body/primitives.ts';
import { INV_SCOPE_KEY, ObservationStore } from '../src/body/slots.ts';
import { recordPlayerObservations } from '../src/body/window_ops.ts';
import type { ActionContext } from '../src/shared/body.ts';
import { makeSlotBot, makeSlotItem } from './fake_slot_bot.ts';

/** 模型来源（缺省 origin）：观察守卫生效。 */
function modelContext(): ActionContext {
  return { signal: new AbortController().signal, checkpoint: () => {} };
}

/** (0,64,0) 处单箱的观察作用域键（与 windowScopeKey 的 single 形态一致）。 */
const CHEST_SCOPE = 'container|minecraft:overworld|single|0,64,0';

test('move：空目标移动、同类合并与拆分；回执与实际槽位一致', async () => {
  const bot = makeSlotBot();
  bot.inventory.slots[12] = makeSlotItem({ name: 'dirt', count: 10 });
  bot.inventory.slots[21] = makeSlotItem({ name: 'dirt', count: 4 });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });

  // 整叠移入空目标 inv:20：回执与实际槽位一致，transfer 参数精确
  const whole = await prims.moveItem(
    { op: 'move', from: 'inv:12', to: 'inv:20', descriptions: '测试整叠移动' },
    modelContext(),
  );
  assert.match(whole, /从 inv:12 移动 10 个到 inv:20；inv:12 现在是 空，inv:20 现在是 dirt×10。/);
  assert.equal(bot.inventory.slots[12], null);
  assert.equal(bot.inventory.slots[20]?.count, 10);
  const wholeCall = bot.transferCalls[0];
  assert.equal(wholeCall.count, 10);
  assert.equal(wholeCall.sourceStart, 12);
  assert.equal(wholeCall.sourceEnd, 13);
  assert.equal(wholeCall.destStart, 20);
  assert.equal(wholeCall.destEnd, 21);
  assert.equal(wholeCall.window, bot.inventory);
  // 成功后观察记录已刷新，后续操作直接可用（不再重新记录）
  assert.equal(observations.get(INV_SCOPE_KEY, 'inv:12'), null);
  assert.deepEqual(observations.get(INV_SCOPE_KEY, 'inv:20'), { name: 'dirt', count: 10 });

  // 同类合并 4 个：目标 dirt×4 → dirt×8，源剩 dirt×6
  const merged = await prims.moveItem(
    { op: 'move', from: 'inv:20', to: 'inv:21', count: 4, descriptions: '测试合并' },
    modelContext(),
  );
  assert.match(merged, /从 inv:20 移动 4 个到 inv:21；inv:20 现在是 dirt×6，inv:21 现在是 dirt×8。/);
  assert.equal(bot.inventory.slots[20]?.count, 6);
  assert.equal(bot.inventory.slots[21]?.count, 8);
  const mergedCall = bot.transferCalls[1];
  assert.equal(mergedCall.count, 4);
  assert.equal(mergedCall.sourceStart, 20);
  assert.equal(mergedCall.destStart, 21);

  // 拆分 count=3 移入空槽 inv:30
  const split = await prims.moveItem(
    { op: 'move', from: 'inv:20', to: 'inv:30', count: 3, descriptions: '测试拆分' },
    modelContext(),
  );
  assert.match(split, /从 inv:20 移动 3 个到 inv:30；inv:20 现在是 dirt×3，inv:30 现在是 dirt×3。/);
  assert.equal(bot.inventory.slots[20]?.count, 3);
  assert.equal(bot.inventory.slots[30]?.count, 3);
  const splitCall = bot.transferCalls[2];
  assert.equal(splitCall.count, 3);
  assert.equal(splitCall.sourceStart, 20);
  assert.equal(splitCall.destStart, 30);
  assert.deepEqual(observations.get(INV_SCOPE_KEY, 'inv:30'), { name: 'dirt', count: 3 });
  assert.equal(bot.transferCalls.length, 3);
});

test('move：不同物品拒绝并提示 swap；swap 交换两格内容', async () => {
  const bot = makeSlotBot();
  bot.inventory.slots[12] = makeSlotItem({ name: 'dirt', count: 10 });
  bot.inventory.slots[13] = makeSlotItem({ name: 'bread', count: 3 });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });

  // 目标为不同物品：拒绝并提示改用 op=swap，不发起 transfer、不改槽位
  const refused = await prims.moveItem(
    { op: 'move', from: 'inv:12', to: 'inv:13', descriptions: '测试不同物品' },
    modelContext(),
  );
  assert.match(refused, /不是同一叠物品，不能合并；需要交换两格内容时请用 op=swap。/);
  assert.equal(bot.transferCalls.length, 0);
  assert.equal(bot.inventory.slots[12]?.name, 'dirt');
  assert.equal(bot.inventory.slots[13]?.name, 'bread');

  // swap：两格整叠互换，回读一致，观察记录刷新
  const swapped = await prims.moveItem(
    { op: 'swap', from: 'inv:12', to: 'inv:13', descriptions: '测试交换' },
    modelContext(),
  );
  assert.match(swapped, /交换 inv:12 ↔ inv:13；inv:12 现在是 bread×3，inv:13 现在是 dirt×10。/);
  assert.deepEqual(bot.moveSlotCalls, [[12, 13]]);
  assert.equal(bot.inventory.slots[12]?.name, 'bread');
  assert.equal(bot.inventory.slots[13]?.name, 'dirt');
  assert.deepEqual(observations.get(INV_SCOPE_KEY, 'inv:12'), { name: 'bread', count: 3 });
  assert.deepEqual(observations.get(INV_SCOPE_KEY, 'inv:13'), { name: 'dirt', count: 10 });
});

test('move：数量边界一律执行前拒绝且不改槽位', async () => {
  const bot = makeSlotBot();
  bot.inventory.slots[12] = makeSlotItem({ name: 'dirt', count: 10 });
  bot.inventory.slots[20] = makeSlotItem({ name: 'dirt', count: 64 });
  bot.inventory.slots[21] = makeSlotItem({ name: 'dirt', count: 60 });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });
  const context = modelContext();

  const cases: Array<[Record<string, unknown>, RegExp]> = [
    [{ op: 'move', from: 'inv:12', to: 'inv:30', count: 0 }, /count 必须是正整数，收到 0。/],
    [{ op: 'move', from: 'inv:12', to: 'inv:30', count: -1 }, /count 必须是正整数，收到 -1。/],
    [{ op: 'move', from: 'inv:12', to: 'inv:30', count: 2.5 }, /count 必须是正整数，收到 2.5。/],
    [{ op: 'move', from: 'inv:12', to: 'inv:30', count: 11 }, /源槽 inv:12 只有 10 个，最多移动 10 个。/],
    [{ op: 'move', from: 'inv:12', to: 'inv:20', count: 1 }, /目标槽 inv:20 已满（dirt×64），无法合并更多 dirt。/],
    [{ op: 'move', from: 'inv:12', to: 'inv:21', count: 5 }, /目标槽 inv:21 剩余容量 4，最多移动 4 个。/],
    [{ op: 'move', from: 'inv:30', to: 'inv:31' }, /源槽 inv:30 是空的，无法移动。/],
    [{ op: 'swap', from: 'inv:30', to: 'inv:31' }, /两个槽位都是空的，无需交换。/],
    [
      { op: 'swap', from: 'inv:12', to: 'inv:20', count: 1 },
      /swap 不接受 count，收到 1；交换是整格内容互换，请去掉 count。/,
    ],
  ];
  for (const [args, pattern] of cases) {
    const text = await prims.moveItem({ ...args, descriptions: '测试边界' }, context);
    assert.match(text, pattern, `回执应匹配 ${pattern}，实际：${text}`);
  }
  // 全部在执行前拒绝：不发起 transfer / moveSlotItem，槽位与观察记录都没动
  assert.equal(bot.transferCalls.length, 0);
  assert.equal(bot.moveSlotCalls.length, 0);
  assert.equal(bot.inventory.slots[12]?.count, 10);
  assert.equal(bot.inventory.slots[20]?.count, 64);
  assert.equal(bot.inventory.slots[21]?.count, 60);
  assert.equal(bot.inventory.slots[30], null);
  assert.deepEqual(observations.get(INV_SCOPE_KEY, 'inv:12'), { name: 'dirt', count: 10 });
});

test('跨窗口：容器槽位映射与观察守卫；未清点或清点后变化都拒绝', async () => {
  const bot = makeSlotBot({
    blocks: { '0,64,0': { name: 'chest' } },
    entityPosition: { x: 0, y: 64, z: 0 },
  });
  bot.inventory.slots[12] = makeSlotItem({ name: 'dirt', count: 10 });
  bot.inventory.slots[5] = makeSlotItem({ name: 'bread', count: 1 });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });
  const context = modelContext();

  // 未清点：container:3 没有观察记录 → 拒绝，不发起 transfer
  const unobserved = await prims.moveItem(
    { op: 'move', from: 'inv:12', to: 'container:3', coords: '0,64,0', descriptions: '测试未清点' },
    context,
  );
  assert.match(unobserved, /还没有观察过 container:3，请先看快照或清点容器。/);
  assert.equal(bot.transferCalls.length, 0);

  // 清点前置观察（inspect 的效果，用 recordEntries 模拟）→ inv:12 → container:3 成功
  observations.recordEntries(CHEST_SCOPE, [{ address: 'container:3', item: null }]);
  const moved = await prims.moveItem(
    { op: 'move', from: 'inv:12', to: 'container:3', coords: '0,64,0', descriptions: '测试入箱' },
    context,
  );
  assert.match(moved, /从 inv:12 移动 10 个到 container:3；inv:12 现在是 空，container:3 现在是 dirt×10。/);
  // 槽位映射：inv:12 → 窗口槽 30（inventoryStart 27 + 3），container:3 → 3
  const movedCall = bot.transferCalls[0];
  assert.equal(movedCall.count, 10);
  assert.equal(movedCall.sourceStart, 30);
  assert.equal(movedCall.sourceEnd, 31);
  assert.equal(movedCall.destStart, 3);
  assert.equal(movedCall.destEnd, 4);
  // 观察记录刷新：inv:12 变空，container:3 变 dirt×10
  assert.equal(observations.get(INV_SCOPE_KEY, 'inv:12'), null);
  assert.deepEqual(observations.get(CHEST_SCOPE, 'container:3'), { name: 'dirt', count: 10 });

  // 再次用旧观察调用：窗口重开后容器区是空的（清点后变化）→ 拒绝，transfer 调用次数不变
  const stale = await prims.moveItem(
    { op: 'move', from: 'container:3', to: 'inv:12', coords: '0,64,0', descriptions: '测试过期观察' },
    context,
  );
  assert.match(stale, /槽位 container:3 已变化：上次看到 dirt×10，现在是 空。/);
  assert.equal(bot.transferCalls.length, 1);

  // inv:5（护甲槽）与容器组合：不在窗口内 → 拒绝，不发起 transfer
  const armor = await prims.moveItem(
    { op: 'move', from: 'inv:5', to: 'container:3', coords: '0,64,0', descriptions: '测试护甲槽' },
    context,
  );
  assert.match(armor, /inv:9–44/);
  assert.equal(bot.transferCalls.length, 1);

  // 容器与熔炉混用：直接拒绝，连方块都不探、窗口都不开
  const beforeMixed = bot.blockAtCalls;
  const mixed = await prims.moveItem(
    { op: 'move', from: 'container:3', to: 'furnace:input', descriptions: '测试混用' },
    context,
  );
  assert.equal(mixed, '一次操作不能跨容器和熔炉，请经背包中转。');
  assert.equal(bot.blockAtCalls, beforeMixed);
  assert.equal(bot.transferCalls.length, 1);
  assert.equal(bot.moveSlotCalls.length, 0);
});

test('同槽拒绝：from 与 to 相同（move/swap）在开窗之前拒绝，不发起任何操作', async () => {
  const bot = makeSlotBot({ blocks: { '0,64,0': { name: 'chest' } }, entityPosition: { x: 0, y: 64, z: 0 } });
  bot.inventory.slots[12] = makeSlotItem({ name: 'dirt', count: 10 });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });

  // move inv:12 → inv:12：过去会过 planMove 然后自己等 5 秒回读——现在直接拒绝
  const selfMove = await prims.moveItem(
    { op: 'move', from: 'inv:12', to: 'inv:12', descriptions: '测试同槽移动' },
    modelContext(),
  );
  assert.match(selfMove, /from 与 to 是同一个槽位（inv:12）：移动需要两个不同槽位；未做任何修改。/);
  // swap inv:12 ↔ inv:12：过去返回成功 no-op——现在直接拒绝
  const selfSwap = await prims.moveItem(
    { op: 'swap', from: 'inv:12', to: 'inv:12', descriptions: '测试同槽交换' },
    modelContext(),
  );
  assert.match(selfSwap, /from 与 to 是同一个槽位（inv:12）：交换需要两个不同槽位；未做任何修改。/);
  // 跨窗口同槽（container:3 → container:3）同样在找方块/开窗之前拒绝
  const sameContainer = await prims.moveItem(
    { op: 'move', from: 'container:3', to: 'container:3', coords: '0,64,0', descriptions: '测试同槽跨窗口' },
    modelContext(),
  );
  assert.match(sameContainer, /from 与 to 是同一个槽位（container:3）/);
  // 拒绝发生在任何副作用之前：不开窗、不探方块、零转移、零交换、槽位与观察不变
  assert.equal(bot.closedWindows.length, 0);
  assert.equal(bot.blockAtCalls, 0);
  assert.equal(bot.transferCalls.length, 0);
  assert.equal(bot.moveSlotCalls.length, 0);
  assert.equal(bot.inventory.slots[12]?.count, 10);
  assert.deepEqual(observations.get(INV_SCOPE_KEY, 'inv:12'), { name: 'dirt', count: 10 });
});

/** (2,64,0) 处单箱的观察作用域键。 */
const SEARCHED_CHEST_SCOPE = 'container|minecraft:overworld|single|2,64,0';

test('跨窗口回执写明实际方块类型与坐标：最近搜索、显式坐标与双箱一半都看得出操作对象', async () => {
  // 最近搜索（不带 coords）：回执必须写明选中的是哪座方块
  const searched = makeSlotBot({
    blocks: { '2,64,0': { name: 'chest' } },
    entityPosition: { x: 0, y: 64, z: 0 },
  });
  searched.inventory.slots[12] = makeSlotItem({ name: 'dirt', count: 10 });
  const searchedObservations = new ObservationStore();
  recordPlayerObservations(searched, searchedObservations);
  searchedObservations.recordEntries(SEARCHED_CHEST_SCOPE, [{ address: 'container:3', item: null }]);
  const searchedPrims = makePrimitives(searched, { observations: searchedObservations });
  const moved = await searchedPrims.moveItem(
    { op: 'move', from: 'inv:12', to: 'container:3', descriptions: '测试最近搜索回执' },
    modelContext(),
  );
  assert.match(moved, /^chest @\(2,64,0\)：从 inv:12 移动 10 个到 container:3；/);
  assert.match(moved, /container:3 现在是 dirt×10。$/);

  // swap 回执同样写明方块（假容器窗口每次开窗重新播种：container:3 固定 dirt×10，观察同步）
  const swapBot = makeSlotBot({
    blocks: { '2,64,0': { name: 'chest' } },
    entityPosition: { x: 0, y: 64, z: 0 },
  });
  const openSwap = swapBot.openContainer.bind(swapBot);
  swapBot.openContainer = async (block) => {
    const win = await openSwap(block);
    win.slots[3] = makeSlotItem({ name: 'dirt', count: 10 });
    return win;
  };
  swapBot.inventory.slots[12] = makeSlotItem({ name: 'dirt', count: 5 });
  const swapObservations = new ObservationStore();
  recordPlayerObservations(swapBot, swapObservations);
  swapObservations.recordEntries(SEARCHED_CHEST_SCOPE, [{ address: 'container:3', item: { name: 'dirt', count: 10 } }]);
  const swapPrims = makePrimitives(swapBot, { observations: swapObservations });
  const swapped = await swapPrims.moveItem(
    { op: 'swap', from: 'container:3', to: 'inv:12', descriptions: '测试交换回执' },
    modelContext(),
  );
  assert.match(
    swapped,
    /^chest @\(2,64,0\)：交换 container:3 ↔ inv:12；container:3 现在是 dirt×5，inv:12 现在是 dirt×10。$/,
  );

  // 执行前拒绝的失败回执也写明操作对象：模型知道是哪个方块被检查
  const failBot = makeSlotBot({
    blocks: { '2,64,0': { name: 'chest' } },
    entityPosition: { x: 0, y: 64, z: 0 },
  });
  failBot.inventory.slots[12] = makeSlotItem({ name: 'dirt', count: 10 });
  const failObservations = new ObservationStore();
  recordPlayerObservations(failBot, failObservations);
  failObservations.recordEntries(SEARCHED_CHEST_SCOPE, [{ address: 'container:3', item: null }]);
  const failPrims = makePrimitives(failBot, { observations: failObservations });
  const rejected = await failPrims.moveItem(
    { op: 'move', from: 'inv:12', to: 'container:3', count: 999, descriptions: '测试失败回执' },
    modelContext(),
  );
  assert.match(rejected, /^chest @\(2,64,0\)：源槽 inv:12 只有 10 个，最多移动 10 个。$/);

  // 双箱经左半边打开：回执写的是实际打开的那一半坐标（不是归并键）
  const pair = makeSlotBot({
    blocks: { '0,64,0': { name: 'chest' }, '1,64,0': { name: 'chest' } },
    containerSize: 54,
    entityPosition: { x: 0, y: 64, z: 0 },
  });
  pair.inventory.slots[12] = makeSlotItem({ name: 'dirt', count: 5 });
  const pairObservations = new ObservationStore();
  recordPlayerObservations(pair, pairObservations);
  pairObservations.recordEntries('container|minecraft:overworld|pair|0,64,0;1,64,0', [
    { address: 'container:5', item: null },
  ]);
  const pairPrims = makePrimitives(pair, { observations: pairObservations });
  const pairMoved = await pairPrims.moveItem(
    { op: 'move', from: 'inv:12', to: 'container:5', coords: '0,64,0', descriptions: '测试双箱回执' },
    modelContext(),
  );
  assert.match(pairMoved, /^chest @\(0,64,0\)：从 inv:12 移动 5 个到 container:5；/);

  // 玩家背包窗口的回执没有方块前缀（没有可写的操作对象）
  const player = makeSlotBot();
  player.inventory.slots[12] = makeSlotItem({ name: 'dirt', count: 10 });
  const playerObservations = new ObservationStore();
  recordPlayerObservations(player, playerObservations);
  const playerPrims = makePrimitives(player, { observations: playerObservations });
  const playerMoved = await playerPrims.moveItem(
    { op: 'move', from: 'inv:12', to: 'inv:20', descriptions: '测试背包回执' },
    modelContext(),
  );
  assert.equal(playerMoved.startsWith('chest'), false);
  assert.match(playerMoved, /^从 inv:12 移动 10 个到 inv:20；/);
});

test('回读失败：move/swap 后槽位未改变时报错，不假装成功', async () => {
  // onTransfer 不更新槽位：服务端没落地；注入 timeoutMs 小值让回读快速超时
  const bot = makeSlotBot({ onTransfer: () => {} });
  bot.inventory.slots[12] = makeSlotItem({ name: 'dirt', count: 10 });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations, timeoutMs: 100 });

  const text = await prims.moveItem(
    { op: 'move', from: 'inv:12', to: 'inv:20', descriptions: '测试回读失败' },
    modelContext(),
  );
  assert.match(text, /移动后回读不符：inv:12 现在是 dirt×10，inv:20 现在是 空。/);
  assert.equal(bot.transferCalls.length, 1);
  assert.equal(bot.inventory.slots[20], null);
  // 失败不改观察记录：inv:12 的观察仍是 dirt×10
  assert.deepEqual(observations.get(INV_SCOPE_KEY, 'inv:12'), { name: 'dirt', count: 10 });

  // swap 回读失败同款路径：onMoveSlot 不交换 → 小回读超时如实报错，不假装成功
  const swapBot = makeSlotBot({ onMoveSlot: () => {} });
  swapBot.inventory.slots[12] = makeSlotItem({ name: 'dirt', count: 10 });
  swapBot.inventory.slots[13] = makeSlotItem({ name: 'bread', count: 3 });
  const swapObservations = new ObservationStore();
  recordPlayerObservations(swapBot, swapObservations);
  const swapPrims = makePrimitives(swapBot, { observations: swapObservations, timeoutMs: 100 });
  const swapText = await swapPrims.moveItem(
    { op: 'swap', from: 'inv:12', to: 'inv:13', descriptions: '测试交换回读失败' },
    modelContext(),
  );
  assert.match(swapText, /交换后回读不符：inv:12 现在是 dirt×10，inv:13 现在是 bread×3。/);
  assert.deepEqual(swapBot.moveSlotCalls, [[12, 13]]);
  assert.equal(swapBot.inventory.slots[12]?.name, 'dirt');
  assert.deepEqual(swapObservations.get(INV_SCOPE_KEY, 'inv:12'), { name: 'dirt', count: 10 });
});

test('未注入 timeoutMs 时回读用 window_ops 的 5 秒兜底（回归：不得用 120 秒原语超时）', async () => {
  // 生产装配不注入 timeoutMs：回读不符必须按 window_ops 的 5 秒兜底报错，
  // 而不是拿解析后的原语超时（默认 120 秒）挂着身体锁空转。
  const bot = makeSlotBot({ onTransfer: () => {} });
  bot.inventory.slots[12] = makeSlotItem({ name: 'dirt', count: 10 });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });

  const started = Date.now();
  const text = await prims.moveItem(
    { op: 'move', from: 'inv:12', to: 'inv:20', descriptions: '测试生产回读兜底' },
    modelContext(),
  );
  const elapsed = Date.now() - started;
  assert.match(text, /移动后回读不符：inv:12 现在是 dirt×10，inv:20 现在是 空。/);
  assert.ok(elapsed >= 4_000, `回读应轮询到约 5 秒才报不符，实际只用了 ${elapsed}ms`);
  assert.ok(elapsed < 30_000, `回读应走 5 秒兜底而不是 120 秒原语超时，实际耗时 ${elapsed}ms`);
});

test('move：带附加详情的物品回执显示 +详情，槽位只移动一次', async () => {
  const bot = makeSlotBot();
  bot.inventory.slots[12] = makeSlotItem({
    name: 'stone',
    count: 1,
    components: [{ type: 'lore', data: ['{"text":"note"}'] }],
  });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });

  const text = await prims.moveItem(
    { op: 'move', from: 'inv:12', to: 'inv:20', descriptions: '测试详情回执' },
    modelContext(),
  );
  assert.match(text, /inv:20 现在是 stone×1\+详情。/);
  // 整叠一次移动：transfer 只调用一次，源槽清空、目标槽到位
  assert.equal(bot.transferCalls.length, 1);
  assert.equal(bot.inventory.slots[12], null);
  assert.equal(bot.inventory.slots[20]?.count, 1);
});

test('反射来源绕过观察守卫：没有观察记录也能按当前槽位执行', async () => {
  const bot = makeSlotBot();
  bot.inventory.slots[12] = makeSlotItem({ name: 'dirt', count: 10 });
  const observations = new ObservationStore();
  const prims = makePrimitives(bot, { observations });
  const reflexContext: ActionContext = {
    signal: new AbortController().signal,
    origin: 'reflex',
    checkpoint: () => {},
  };

  const text = await prims.moveItem(
    { op: 'move', from: 'inv:12', to: 'inv:20', descriptions: '测试反射' },
    reflexContext,
  );
  assert.match(text, /从 inv:12 移动 10 个到 inv:20；inv:12 现在是 空，inv:20 现在是 dirt×10。/);
  assert.equal(bot.inventory.slots[20]?.count, 10);
  // 成功后照常刷新观察记录
  assert.deepEqual(observations.get(INV_SCOPE_KEY, 'inv:20'), { name: 'dirt', count: 10 });
});

test('守卫错误回执带 +详情：观察到的物品有附加详情，槽位变化后回执显示标记', async () => {
  // 回归：守卫错误回执经 describeSlotItem（含 +详情 标记）。有详情的物品被观察后槽位变化，
  // 回执应显示 stone×1+详情，而非只有裸名字——否则模型看不出"上次看到的那件"可查详情。
  const bot = makeSlotBot();
  bot.inventory.slots[12] = makeSlotItem({
    name: 'stone',
    count: 1,
    components: [{ type: 'lore', data: ['{"text":"note"}'] }],
  });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });
  // 观察后改变槽位内容：stone（有详情）→ dirt，守卫指纹不符。
  bot.inventory.slots[12] = makeSlotItem({ name: 'dirt', count: 1 });
  const text = await prims.moveItem(
    { op: 'move', from: 'inv:12', to: 'inv:20', descriptions: '测试守卫详情标记' },
    modelContext(),
  );
  assert.match(text, /槽位 inv:12 已变化：上次看到 stone×1\+详情，现在是 dirt×1。/);
});

test('交换回执带 +详情：换入的详情物品标记显示', async () => {
  const bot = makeSlotBot();
  bot.inventory.slots[12] = makeSlotItem({
    name: 'stone',
    count: 1,
    components: [{ type: 'lore', data: ['{"text":"note"}'] }],
  });
  bot.inventory.slots[13] = makeSlotItem({ name: 'dirt', count: 1 });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });
  const text = await prims.moveItem(
    { op: 'swap', from: 'inv:12', to: 'inv:13', descriptions: '测试交换详情标记' },
    modelContext(),
  );
  assert.match(text, /交换 inv:12 ↔ inv:13；inv:12 现在是 dirt×1，inv:13 现在是 stone×1\+详情。/);
});
