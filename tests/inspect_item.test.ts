/** inspectItem 原语：按槽位地址只读查看物品附加详情——窗口上下文、单槽观察记录、空槽/不可读/取消与晚开窗路径。 */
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

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** (0,64,0) 处单箱的观察作用域键（与 windowScopeKey 的 single 形态一致）。 */
const CHEST_SCOPE = 'container|minecraft:overworld|single|0,64,0';
/** (2,64,0) 处熔炉的观察作用域键。 */
const FURNACE_SCOPE = 'furnace|minecraft:overworld|single|2,64,0';

test('inspectItem 玩家槽位：详情完整返回、不修改槽位、只刷新该槽观察', async () => {
  const bot = makeSlotBot();
  const longPage = '长'.repeat(3000);
  bot.inventory.slots[9] = makeSlotItem({
    name: 'written_book',
    count: 1,
    components: [
      {
        type: 'written_book_content',
        data: { rawTitle: 'Book', author: 'Alex', generation: 0, pages: [{ content: longPage }] },
      },
    ],
  });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  observations.record(INV_SCOPE_KEY, 'inv:13', { name: 'dirt', count: 1 }); // 哨兵
  const prims = makePrimitives(bot, { observations });

  const text = await prims.inspectItem({ slot: 'inv:9', descriptions: '查看书' }, modelContext());
  assert.match(text, /^inv:9=written_book×1\+详情\n/);
  assert.match(text, /成书：标题《Book》，作者 Alex，代次 0/);
  assert.ok(text.includes(longPage), '长正文完整返回');
  assert.ok(!text.includes('截断'));
  assert.ok(bot.inventory.slots[9] != null, '只读不修改');
  assert.equal(observations.get(INV_SCOPE_KEY, 'inv:9')?.hasDetails, true);
  assert.deepEqual(observations.get(INV_SCOPE_KEY, 'inv:13'), { name: 'dirt', count: 1 });
});

test('inspectItem 容器：回执带实际方块与坐标，只记录被查看槽位，查看后可通过守卫', async () => {
  const loreItem = makeSlotItem({
    name: 'stone',
    count: 1,
    components: [{ type: 'lore', data: ['{"text":"note"}'] }],
  });
  const bot = makeSlotBot({
    blocks: { '0,64,0': { name: 'chest' } },
    // 机器人站在箱子处：moveItem 不带 coords 也能最近搜索找到箱子（与 move_item.test.ts 跨窗口用例一致）。
    entityPosition: { x: 0, y: 64, z: 0 },
    containerSlots: [null, null, null, loreItem],
  });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });

  // 查看前未观察 container:3：moveItem 被守卫拒绝，不发起转移
  const before = await prims.moveItem(
    { op: 'move', from: 'container:3', to: 'inv:20', descriptions: '测试未观察' },
    modelContext(),
  );
  assert.match(before, /还没有观察过 container:3/);
  assert.equal(bot.transferCalls.length, 0);

  const text = await prims.inspectItem(
    { slot: 'container:3', coords: '0,64,0', descriptions: '看容器物品' },
    modelContext(),
  );
  assert.match(text, /^chest @\(0,64,0\)：container:3=stone×1\+详情\n/);
  assert.match(text, /Lore：note/);
  assert.equal(observations.get(CHEST_SCOPE, 'container:3')?.hasDetails, true);
  assert.equal(observations.get(CHEST_SCOPE, 'container:4'), undefined);

  const after = await prims.moveItem(
    { op: 'move', from: 'container:3', to: 'inv:20', descriptions: '测试观察后可移动' },
    modelContext(),
  );
  assert.match(after, /从 container:3 移动 1 个到 inv:20/);
});

test('inspectItem 熔炉：coords 指定与最近搜索；空槽返回空并记录 null 观察', async () => {
  const loreItem = makeSlotItem({
    name: 'stone',
    count: 1,
    components: [{ type: 'lore', data: ['{"text":"note"}'] }],
  });
  const makeFurnaceBot = () =>
    makeSlotBot({
      blocks: { '2,64,0': { name: 'furnace' } },
      // 机器人站在 (0,64,0)：距熔炉 2 格，最近搜索能找到。
      entityPosition: { x: 0, y: 64, z: 0 },
      furnaceSlots: { input: loreItem },
    });

  // coords 指定：回执带实际方块与坐标，只记录被查看槽位，看完关窗
  const bot = makeFurnaceBot();
  const observations = new ObservationStore();
  const prims = makePrimitives(bot, { observations });
  const byCoords = await prims.inspectItem(
    { slot: 'furnace:input', coords: '2,64,0', descriptions: '测试熔炉坐标' },
    modelContext(),
  );
  assert.match(byCoords, /^furnace @\(2,64,0\)：furnace:input=stone×1\+详情\n/);
  assert.match(byCoords, /Lore：note/);
  assert.equal(observations.get(FURNACE_SCOPE, 'furnace:input')?.hasDetails, true);
  assert.equal(observations.get(FURNACE_SCOPE, 'furnace:fuel'), undefined);
  assert.equal(bot.currentWindow, null);
  assert.equal(bot.closedWindows.length, 1);

  // 省略 coords：最近搜索找到同一座熔炉，回执同款
  const searchedBot = makeFurnaceBot();
  const searchedObservations = new ObservationStore();
  const searchedPrims = makePrimitives(searchedBot, { observations: searchedObservations });
  const bySearch = await searchedPrims.inspectItem(
    { slot: 'furnace:input', descriptions: '测试熔炉最近搜索' },
    modelContext(),
  );
  assert.match(bySearch, /^furnace @\(2,64,0\)：furnace:input=stone×1\+详情\n/);
  assert.equal(searchedObservations.get(FURNACE_SCOPE, 'furnace:input')?.hasDetails, true);

  // 空槽：furnace:fuel 返回空并记录 null 观察（观察到是空槽）
  const emptyBot = makeFurnaceBot();
  const emptyObservations = new ObservationStore();
  const emptyPrims = makePrimitives(emptyBot, { observations: emptyObservations });
  const emptyText = await emptyPrims.inspectItem(
    { slot: 'furnace:fuel', coords: '2,64,0', descriptions: '测试熔炉空槽' },
    modelContext(),
  );
  assert.equal(emptyText, 'furnace @(2,64,0)：furnace:fuel=空');
  assert.equal(emptyObservations.get(FURNACE_SCOPE, 'furnace:fuel'), null);
});

test('inspectItem 非空无详情：身份摘要后写"没有更多附加详情。"', async () => {
  const bot = makeSlotBot();
  bot.inventory.slots[12] = makeSlotItem({ name: 'dirt', count: 1 });
  const observations = new ObservationStore();
  const prims = makePrimitives(bot, { observations });

  const text = await prims.inspectItem({ slot: 'inv:12', descriptions: '查看普通物品' }, modelContext());
  assert.equal(text, 'inv:12=dirt×1\n没有更多附加详情。');
  assert.deepEqual(observations.get(INV_SCOPE_KEY, 'inv:12'), { name: 'dirt', count: 1 });
});

test('inspectItem 玩家空槽：返回"空"并记录 null 观察', async () => {
  const bot = makeSlotBot();
  const observations = new ObservationStore();
  const prims = makePrimitives(bot, { observations });

  const text = await prims.inspectItem({ slot: 'inv:30', descriptions: '查看空槽' }, modelContext());
  assert.equal(text, 'inv:30=空');
  assert.equal(observations.get(INV_SCOPE_KEY, 'inv:30'), null);
});

test('inspectItem 非法地址与越界：格式错误不开窗；越界拒绝并关闭窗口', async () => {
  const bot = makeSlotBot({ blocks: { '0,64,0': { name: 'chest' } } });
  const observations = new ObservationStore();
  const prims = makePrimitives(bot, { observations });

  // inv:4 低于下限：parseSlotAddress 直接拒绝，不开窗、不写观察
  const inv4 = await prims.inspectItem({ slot: 'inv:4', descriptions: '测试非法地址' }, modelContext());
  assert.match(inv4, /inv 槽位地址必须在 5–45 范围内/);
  assert.equal(bot.closedWindows.length, 0);
  assert.equal(observations.get(INV_SCOPE_KEY, 'inv:4'), undefined);

  // container:27 越界（单箱 27 槽）：openWindowContext 校验拒绝并关闭窗口，不写观察
  const overflow = await prims.inspectItem(
    { slot: 'container:27', coords: '0,64,0', descriptions: '测试越界' },
    modelContext(),
  );
  assert.match(overflow, /container:27 越界：该容器窗口只有 container:0–26。/);
  assert.equal(bot.closedWindows.length, 1);
  assert.equal(bot.currentWindow, null);
  assert.equal(observations.get(CHEST_SCOPE, 'container:27'), undefined);
});

test('inspectItem 取消：预先 abort 返回取消回执不写观察；中途取消不留窗口不写观察', async () => {
  // 预先 abort：连开窗都不发起，不写观察
  const bot = makeSlotBot({ blocks: { '0,64,0': { name: 'chest' } } });
  const observations = new ObservationStore();
  const prims = makePrimitives(bot, { observations });
  const aborter = new AbortController();
  aborter.abort();
  const cancelled = await prims.inspectItem(
    { slot: 'container:0', coords: '0,64,0', descriptions: '测试预先取消' },
    { signal: aborter.signal, checkpoint: () => {} },
  );
  assert.equal(cancelled, '操作已取消，未做任何修改。');
  assert.equal(bot.closedWindows.length, 0);
  assert.equal(observations.get(CHEST_SCOPE, 'container:0'), undefined);

  // 中途取消：开窗进行中 abort；晚 resolve 的窗口被结算清理关掉，不泄漏成 currentWindow，不写观察
  const slowBot = makeSlotBot({
    blocks: { '0,64,0': { name: 'chest' } },
    onOpen: () => sleep(50),
  });
  const slowObservations = new ObservationStore();
  const slowPrims = makePrimitives(slowBot, { observations: slowObservations });
  const midAborter = new AbortController();
  const pending = slowPrims.inspectItem(
    { slot: 'container:0', coords: '0,64,0', descriptions: '测试中途取消' },
    { signal: midAborter.signal, checkpoint: () => {} },
  );
  setTimeout(() => midAborter.abort(), 10);
  const midCancelled = await pending;
  assert.match(midCancelled, /取消/);
  assert.equal(slowBot.currentWindow, null, '取消时刻窗口还没开出来');
  await sleep(150); // 等晚 resolve 的窗口出现并被结算清理关掉
  assert.equal(slowBot.currentWindow, null, '晚开的窗口不能留在 currentWindow 上');
  assert.equal(slowBot.closedWindows.length, 1);
  assert.equal(slowObservations.get(CHEST_SCOPE, 'container:0'), undefined);
});

test('inspectItem 不可读物品：名称读不到返回明确错误，不写观察记录', async () => {
  const bot = makeSlotBot();
  // name getter 抛错：raw 非空但 readItemIdentity 读不到名称 → identity null。
  const unreadable = { ...makeSlotItem({ name: 'x', count: 1 }) };
  Object.defineProperty(unreadable, 'name', {
    get(): string {
      throw new Error('name getter exploded');
    },
  });
  bot.inventory.slots[12] = unreadable;
  const observations = new ObservationStore();
  const prims = makePrimitives(bot, { observations });

  const text = await prims.inspectItem({ slot: 'inv:12', descriptions: '测试不可读' }, modelContext());
  assert.equal(text, 'inv:12 的物品无法读取（名称读不到）。');
  assert.equal(observations.get(INV_SCOPE_KEY, 'inv:12'), undefined);
});
