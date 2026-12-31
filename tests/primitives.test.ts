/** 身体原语：移动、挖掘、放置、合成、熔炉、容器、攻击。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { GoalNear, PathEvent } from 'baritone-mf';
import { TOOL_BY_NAME } from '../src/body/catalog.ts';
import { blockDropNames, makePrimitives, pickWeapon, type Primitive } from '../src/body/primitives.ts';
import { INV_SCOPE_KEY, ObservationStore } from '../src/body/slots.ts';
import { isDiscarded, nearbyDrops } from '../src/body/pickup.ts';
import { checkArgs } from '../src/shared/tools.ts';
import { recordPlayerObservations } from '../src/body/window_ops.ts';
import { attachNavigator, navigatorFor } from '../src/body/navigator.ts';
import type { ActionContext, GuardNote } from '../src/shared/body.ts';
import type { FakeFurnaceWindow, FakeSlotBot, FakeSlotItem, FakeSlotBotOptions } from './fake_slot_bot.ts';
import { makeSlotBot, makeSlotItem } from './fake_slot_bot.ts';
import { createFakeNavigatorFixture, type FakeNavigatorFixture } from './navigator_fake.ts';

function context(): { ctx: ActionContext; aborter: AbortController; checkpoints: unknown[] } {
  const aborter = new AbortController();
  const checkpoints: unknown[] = [];
  return {
    aborter,
    checkpoints,
    ctx: { signal: aborter.signal, checkpoint: (value) => checkpoints.push(value) },
  };
}

function baseBot(overrides: Record<string, unknown> = {}): Record<string, any> {
  return {
    registry: {
      itemsByName: { oak_planks: { id: 5 }, crafting_table: { id: 58 } },
      blocksByName: { crafting_table: { id: 58 }, iron_ore: { id: 15, drops: [841] } },
      items: { 841: { name: 'raw_iron' } },
    },
    inventory: { items: () => [], slots: [] },
    ...overrides,
  };
}

/** 带 on/off/emit 的 bot 桩：验证丢弃物异步实体生成的监听路径与清理。 */
function eventBot(overrides: Record<string, unknown> = {}): Record<string, any> {
  const listeners = new Map<string, Set<(...args: any[]) => void>>();
  const bot: Record<string, any> = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 }, eyeHeight: 1.62 },
    entities: {},
    on(event: string, handler: (...args: any[]) => void) {
      let handlers = listeners.get(event);
      if (handlers == null) {
        handlers = new Set();
        listeners.set(event, handlers);
      }
      handlers.add(handler);
      return bot;
    },
    off(event: string, handler: (...args: any[]) => void) {
      listeners.get(event)?.delete(handler);
      return bot;
    },
    removeListener(event: string, handler: (...args: any[]) => void) {
      listeners.get(event)?.delete(handler);
      return bot;
    },
    emit(event: string, ...args: any[]) {
      for (const handler of [...(listeners.get(event) ?? [])]) handler(...args);
      return true;
    },
    listenerCount(event: string) {
      return listeners.get(event)?.size ?? 0;
    },
    ...overrides,
  });
  return bot;
}

/** (1,64,0) 处单箱（27 槽）的观察作用域键（windowScopeKey 的 single 形态）。 */
const CHEST_SCOPE = 'container|minecraft:overworld|single|1,64,0';

/**
 * 给测试 bot 接上 baritone-mf 假 Navigator（不修改 navigator_fake.ts）。
 * - 玩家位置/世界读取指向传入的测试 bot（fixture 原本闭包在自己的假 bot 上）；
 * - 默认 setGoalAndPath 立刻把 bot 移到目标格并触发 AT_GOAL（GoalNear 快速成功）；
 * - onGoal 可定制移动/失败（NoPath 用 emit CALC_FAILED + exhausted，引擎异常直接抛错）；
 * - ready:false 构造 pathWorker 未初始化（available=false）。
 */
function attachFakeBaritone(
  bot: Record<string, any>,
  options: {
    onGoal?: (goal: any, fixture: FakeNavigatorFixture, bot: Record<string, any>) => void | Promise<void>;
    ready?: boolean;
  } = {},
): FakeNavigatorFixture {
  const fixture = createFakeNavigatorFixture({
    position: bot.entity?.position ?? null,
    ready: options.ready,
  });
  const world = fixture.baritone.getPlayerContext().world();
  fixture.baritone.getPlayerContext = () => ({
    playerFeet: () => {
      const pos = bot.entity?.position;
      if (pos == null) return { x: Number.NaN, y: Number.NaN, z: Number.NaN };
      return {
        x: Math.floor(Number(pos.x)),
        y: Math.floor(Number(pos.y) + 0.1251),
        z: Math.floor(Number(pos.z)),
      };
    },
    world: () => world,
  });
  fixture.customGoalProcess.setGoalAndPath = (goal) => {
    fixture.customGoalProcess.setGoalAndPathCalls.push(goal);
    if (goal == null) {
      fixture.customGoalProcess.onLostControl();
      return;
    }
    fixture.customGoalProcess.goal = goal;
    fixture.customGoalProcess.active = true;
    fixture.pathingBehavior.goal = goal;
    if (options.onGoal != null) {
      void options.onGoal(goal, fixture, bot);
      return;
    }
    const target = goal as { x?: unknown; y?: unknown; z?: unknown };
    if (typeof target.x === 'number' && typeof target.y === 'number' && typeof target.z === 'number') {
      bot.entity = bot.entity ?? {};
      bot.entity.position = { x: target.x, y: target.y, z: target.z };
    }
    fixture.gameEventHandler.emitPathEvent(PathEvent.AT_GOAL);
  };
  bot.baritone = fixture.baritone;
  bot.game = { ...(bot.game ?? {}), dimension: 'minecraft:overworld' };
  bot.controlState = bot.controlState ?? { ...fixture.controlState };
  bot.getControlState = bot.getControlState ?? ((key: string) => bot.controlState?.[key] === true);
  return fixture;
}

/** 让下一次 goto 证明无路（exhausted → NoPath）；onBeforeFail 可先移动 bot 模拟途中位移。 */
function failGoto(
  onBeforeFail?: (goal: any, fixture: FakeNavigatorFixture, bot: Record<string, any>) => void,
): (goal: any, fixture: FakeNavigatorFixture, bot: Record<string, any>) => void {
  return (goal, fixture, bot) => {
    onBeforeFail?.(goal, fixture, bot);
    fixture.pathingBehavior.lastFailureReason = 'exhausted';
    fixture.pathingBehavior.calcFailed = true;
    fixture.gameEventHandler.emitPathEvent(PathEvent.CALC_FAILED);
  };
}

/** (1,64,0) 处单箱的窗口测试 bot。 */
function chestBot(): FakeSlotBot {
  return makeSlotBot({ blocks: { '1,64,0': { name: 'chest' } } });
}

/** makeSlotBot 的容器窗口默认全空；包装 openContainer 在每次开窗后填入容器区物品。 */
function fillContainer(bot: FakeSlotBot, seeds: ReadonlyArray<readonly [number, FakeSlotItem]>): void {
  const open = bot.openContainer.bind(bot);
  bot.openContainer = async (block) => {
    const win = await open(block);
    for (const [index, item] of seeds) win.slots[index] = item;
    return win;
  };
}

/** (1,64,0) 处单座熔炉的观察作用域键（windowScopeKey 的 single 形态）。 */
const FURNACE_SCOPE = 'furnace|minecraft:overworld|single|1,64,0';

/** (1,64,0) 处熔炉的假 bot；bot 站在熔炉旁，续做/Stop 的走回不需要寻路。 */
function furnaceBot(options: FakeSlotBotOptions = {}): FakeSlotBot {
  return makeSlotBot({ blocks: { '1,64,0': { name: 'furnace' } }, entityPosition: { x: 1, y: 64, z: 0 }, ...options });
}

/**
 * 熔炉窗口包装：每次开窗后先执行 setup（填三槽 / 埋烧炼中途的变化），
 * 给了 smeltOutput 就在 delayMs 后消耗 furnace:input（consumeInput=false 时不消耗）
 * 并产出该产品——模拟服务端烧炼。返回开过的窗口列表，供测试断言窗口槽内容。
 */
function armFurnace(
  bot: FakeSlotBot,
  setup?: (win: FakeFurnaceWindow) => void,
  smeltOutput?: { make: () => FakeSlotItem; delayMs?: number; consumeInput?: boolean },
): FakeFurnaceWindow[] {
  const windows: FakeFurnaceWindow[] = [];
  const open = bot.openFurnace.bind(bot);
  bot.openFurnace = async (block) => {
    const win = await open(block);
    setup?.(win);
    windows.push(win);
    if (smeltOutput != null) {
      setTimeout(() => {
        if (smeltOutput.consumeInput !== false) win.slots[0] = null;
        win.slots[2] = smeltOutput.make();
      }, smeltOutput.delayMs ?? 300);
    }
    return win;
  };
  return windows;
}

/** smelt 检查点：炉在 (1,64,0)、主世界，原料 inv:12（iron_ore×3）、燃料 inv:14（coal×8）、无产物目标。 */
function smeltCheckpoint(loaded: boolean): Record<string, unknown> {
  return {
    op: 'smelt',
    furnace: { x: 1, y: 64, z: 0 },
    dimension: 'minecraft:overworld',
    input: 'inv:12',
    fuel: 'inv:14',
    to: null,
    expectedInput: { name: 'iron_ore', count: 3 },
    expectedFuel: { name: 'coal', count: 8 },
    loaded,
  };
}

/**
 * 放置假 bot：46 槽库存（绝对槽位号索引）+ quickBarSlot=0（主手槽 inv:36）。
 * equip 模拟 mineflayer 语义：把 stack 移到主手槽，原槽得到 occupant（空则写 null）；
 * 已在主手槽时是 no-op。equipCalls 记装备次数。世界（blockAt）与 placeBlock 桩由测试给。
 */
function placeBot(overrides: Record<string, unknown> = {}): Record<string, any> {
  const slots: Array<FakeSlotItem | null> = new Array(46).fill(null);
  const bot = baseBot({
    inventory: { items: () => slots.slice(5).filter((item): item is FakeSlotItem => item != null), slots },
    quickBarSlot: 0,
    ...overrides,
  });
  bot.equipCalls = 0;
  bot.equip = async (item: FakeSlotItem): Promise<void> => {
    bot.equipCalls += 1;
    const handSlot = 36 + Number(bot.quickBarSlot);
    const sourceSlot = slots.findIndex((entry) => entry === item);
    if (sourceSlot < 0 || sourceSlot === handSlot) return;
    const occupant = slots[handSlot];
    slots[handSlot] = item;
    slots[sourceSlot] = occupant ?? null;
  };
  return bot;
}

/** 放置世界的方块桩：已垫格子是 dirt，y≤63 是石 ground，其余空气；带 position 供放置回读。 */
function placeWorld(placedCells: Set<string>): (pos: { x: number; y: number; z: number }) => Record<string, unknown> {
  return (pos) => {
    const name = placedCells.has(`${pos.x},${pos.y},${pos.z}`) ? 'dirt' : pos.y <= 63 ? 'stone' : 'air';
    return { name, boundingBox: name === 'air' ? 'empty' : 'block', position: { ...pos } };
  };
}

test('选武器：按 DPS 挑剑/斧/镐，不如空手的不选', () => {
  assert.equal(pickWeapon([]), null);
  assert.equal(pickWeapon([{ name: 'dirt' }]), null);
  // 木/石镐 DPS 都低于空手 4.0，不换。
  assert.equal(pickWeapon([{ name: 'wooden_pickaxe' }]), null);
  assert.equal(pickWeapon([{ name: 'stone_pickaxe' }]), null);
  // 铁镐 4.8 > 空手 4.0，值得换。
  assert.equal(pickWeapon([{ name: 'dirt' }, { name: 'iron_pickaxe' }]), 'iron_pickaxe');
  // 剑的 DPS 高于同档斧（石剑 8.0 > 石斧 7.2）。
  assert.equal(pickWeapon([{ name: 'stone_axe' }, { name: 'stone_sword' }]), 'stone_sword');
  assert.equal(pickWeapon([{ name: 'wooden_sword' }, { name: 'iron_sword' }]), 'iron_sword');
  assert.equal(pickWeapon([{ name: 'minecraft:diamond_sword' }, { name: 'netherite_sword' }]), 'netherite_sword');
  assert.equal(pickWeapon([{ name: 'trident' }]), 'trident', '三叉戟 9×1.1=9.9 高于空手 4.0');
  assert.equal(pickWeapon([{ name: 'mace' }]), null, '锤 6×0.6=3.6 低于空手 4.0');
});

test('选武器：按真实属性修饰与附魔比较，不按名字表', () => {
  const mcData = createRequire(import.meta.url)('minecraft-data')('1.21.4');
  const weaponItem = (name: string, damage: number, speed: number, extraComponents: unknown[] = []) => ({
    name,
    count: 1,
    components: [
      {
        type: 'attribute_modifiers',
        data: {
          attributes: [
            { typeId: 2, name: 'minecraft:base_attack_damage', value: damage - 1, operation: 'add', slot: 'main_hand' },
            { typeId: 4, name: 'minecraft:base_attack_speed', value: speed - 4, operation: 'add', slot: 'main_hand' },
          ],
        },
      },
      ...extraComponents,
    ],
  });
  const sharpness = mcData.enchantmentsByName.sharpness.id;
  // 组件属性优先于物品名：同名钻石剑组件只有 3 点伤害时，不如铁剑（9.6 vs 4.8）。
  const weakDiamond = weaponItem('diamond_sword', 3, 1.6);
  assert.equal(pickWeapon([weakDiamond, { name: 'iron_sword' }]), 'iron_sword');
  const custom = weaponItem('custom_blade', 8, 2);
  assert.equal(pickWeapon([{ name: 'diamond_sword' }, custom]), 'custom_blade');
  // 附魔锋利计入持续输出：同一把木剑附魔后可能胜过基础伤害更高的物品。
  const sharpWood = weaponItem('wooden_sword', 4, 1.6, [
    { type: 'enchantments', data: { enchantments: [{ id: sharpness, level: 5 }], showTooltip: true } },
  ]);
  assert.equal(pickWeapon([{ name: 'iron_sword' }, sharpWood], mcData), 'wooden_sword');
  assert.equal(pickWeapon([{ name: 'unknown_weapon' }]), null);
});

test('合成：附近有工作台就直接用，逐次核对产物', async () => {
  const captured: Array<{ count: number; table: unknown }> = [];
  const inventory: Array<{ name: string; count: number }> = [];
  const bot = baseBot({
    inventory: { items: () => inventory, slots: [] },
    findBlock: () => ({ name: 'crafting_table' }),
    recipesFor: (_id: unknown, _meta: unknown, _n: unknown, table: unknown) =>
      table == null ? [] : [{ id: 'recipe', result: { count: 1 } }],
    craft: async (_recipe: unknown, count: number, table: unknown) => {
      captured.push({ count, table });
      inventory.push({ name: 'oak_planks', count });
    },
  });
  const prims = makePrimitives(bot);
  const { ctx } = context();

  const text = await prims.craft?.({ item: 'oak_planks', count: 4 }, ctx);
  assert.match(text ?? '', /^合成了 oak_planks×4/);
  assert.equal(captured.length, 4, '4 个逐个合成，每次只做 1 次');
  assert.ok(
    captured.every((entry) => entry.count === 1),
    '每次只合 1 次，避免批量 2×2 吞材料',
  );
  assert.notEqual(captured[0]?.table, null);
});

test('合成：服务器延迟入包时等产物真的出现', async () => {
  const inventory: Array<{ name: string; count: number }> = [];
  const bot = baseBot({
    inventory: { items: () => inventory, slots: [] },
    findBlock: () => ({ name: 'crafting_table' }),
    recipesFor: () => [{ result: { count: 1 } }],
    craft: async (_recipe: unknown, count: number) => {
      setTimeout(() => inventory.push({ name: 'oak_planks', count }), 80);
    },
  });
  const prims = makePrimitives(bot);
  const text = await prims.craft?.({ item: 'oak_planks', count: 4 }, context().ctx);
  assert.match(text ?? '', /^合成了 oak_planks×4/);
});

test('合成：动作结束但产物没进背包，明确报失败而不是“合成了”', async () => {
  const bot = baseBot({
    findBlock: () => ({ name: 'crafting_table' }),
    recipesFor: () => [{ result: { count: 1 } }],
    craft: async () => {},
  });
  const prims = makePrimitives(bot);
  const text = await prims.craft?.({ item: 'oak_planks', count: 1 }, context().ctx);
  assert.match(text ?? '', /^合成失败/);
  assert.match(text ?? '', /没有增加/);
  assert.doesNotMatch(text ?? '', /^合成了/);
});

test('合成：没材料也没工作台，回执说清楚', async () => {
  const bot = baseBot({ findBlock: () => null, recipesFor: () => [] });
  const prims = makePrimitives(bot);
  const { ctx } = context();
  assert.match((await prims.craft?.({ item: 'oak_planks' }, ctx)) ?? '', /做不出 oak_planks：/);
});

test('合成：缺木板/木棍时先在工具层补材料（4B 模型不会自己规划）', async () => {
  const inventory: Array<{ name: string; count: number; slot: number }> = [{ name: 'oak_log', count: 4, slot: 36 }];
  const itemNames: Record<number, string> = { 1: 'oak_log', 2: 'oak_planks', 3: 'stick', 4: 'wooden_pickaxe' };
  const items: Record<number, { name: string }> = {};
  for (const [id, name] of Object.entries(itemNames)) items[Number(id)] = { name };
  const recipes: Record<number, any[]> = {
    2: [
      {
        delta: [
          { id: 1, count: -1 },
          { id: 2, count: 4 },
        ],
        result: { id: 2, count: 4 },
      },
    ],
    3: [
      {
        delta: [
          { id: 2, count: -2 },
          { id: 3, count: 4 },
        ],
        result: { id: 3, count: 4 },
      },
    ],
    4: [
      {
        delta: [
          { id: 2, count: -3 },
          { id: 3, count: -2 },
          { id: 4, count: 1 },
        ],
        result: { id: 4, count: 1 },
      },
    ],
  };
  const craft = async (recipe: any, times: number): Promise<void> => {
    for (const delta of recipe.delta as Array<{ id: number; count: number }>) {
      const name = itemNames[delta.id]!;
      const entry = inventory.find((candidate) => candidate.name === name);
      if (entry == null) inventory.push({ name, count: delta.count * times, slot: 40 });
      else entry.count += delta.count * times;
    }
    for (let index = inventory.length - 1; index >= 0; index -= 1) {
      if (inventory[index]!.count <= 0) inventory.splice(index, 1);
    }
  };
  const bot = baseBot({
    registry: {
      items,
      itemsByName: { oak_log: { id: 1 }, oak_planks: { id: 2 }, stick: { id: 3 }, wooden_pickaxe: { id: 4 } },
      blocksByName: {},
    },
    inventory: { items: () => inventory, slots: [] },
    recipesFor: (id: number) => recipes[id] ?? [],
    craft,
    findBlock: () => null,
  });
  const prims = makePrimitives(bot);
  const text = await prims.craft?.({ item: 'wooden_pickaxe' }, context().ctx);
  assert.match(text ?? '', /合成了 wooden_pickaxe×1/);
  assert.match(text ?? '', /自动补材料/);
  assert.equal(inventory.find((entry) => entry.name === 'wooden_pickaxe')?.count, 1);
});
test('合成：recipesFor 因材料不足返回空时，用 recipesAll 规划并补料', async () => {
  const inventory: Array<{ name: string; count: number; slot: number }> = [{ name: 'oak_log', count: 4, slot: 36 }];
  const itemNames: Record<number, string> = { 1: 'oak_log', 2: 'oak_planks', 3: 'stick', 4: 'wooden_pickaxe' };
  const items: Record<number, { name: string }> = {};
  for (const [id, name] of Object.entries(itemNames)) items[Number(id)] = { name };
  const recipes: Record<number, any[]> = {
    2: [
      {
        delta: [
          { id: 1, count: -1 },
          { id: 2, count: 4 },
        ],
        result: { id: 2, count: 4 },
      },
    ],
    3: [
      {
        delta: [
          { id: 2, count: -2 },
          { id: 3, count: 4 },
        ],
        result: { id: 3, count: 4 },
      },
    ],
    4: [
      {
        delta: [
          { id: 2, count: -3 },
          { id: 3, count: -2 },
          { id: 4, count: 1 },
        ],
        result: { id: 4, count: 1 },
      },
    ],
  };
  const craft = async (recipe: any, times: number): Promise<void> => {
    for (const delta of recipe.delta as Array<{ id: number; count: number }>) {
      const name = itemNames[delta.id]!;
      const entry = inventory.find((candidate) => candidate.name === name);
      if (entry == null) inventory.push({ name, count: delta.count * times, slot: 40 });
      else entry.count += delta.count * times;
    }
    for (let index = inventory.length - 1; index >= 0; index -= 1) {
      if (inventory[index]!.count <= 0) inventory.splice(index, 1);
    }
  };
  // 和真 mineflayer 一样：recipesFor 只在材料够时返回配方；recipesAll 永远返回。
  const countOf = (name: string): number =>
    inventory.filter((entry) => entry.name === name).reduce((sum, entry) => sum + entry.count, 0);
  const materialOk = (recipe: any): boolean =>
    (recipe.delta as Array<{ id: number; count: number }>).every(
      (delta) => countOf(itemNames[delta.id]!) + delta.count >= 0,
    );
  const bot = baseBot({
    registry: {
      items,
      itemsByName: { oak_log: { id: 1 }, oak_planks: { id: 2 }, stick: { id: 3 }, wooden_pickaxe: { id: 4 } },
      blocksByName: {},
    },
    inventory: { items: () => inventory, slots: [] },
    recipesFor: (id: number) => (recipes[id] ?? []).filter(materialOk),
    recipesAll: (id: number) => recipes[id] ?? [],
    craft,
    findBlock: () => null,
  });
  const prims = makePrimitives(bot);
  const text = await prims.craft?.({ item: 'wooden_pickaxe' }, context().ctx);
  assert.match(text ?? '', /合成了 wooden_pickaxe×1/);
  assert.match(text ?? '', /自动补材料/);
});
test('收集：数量不放大，正好挖要的个数', async () => {
  let dug = 0;
  const items: Array<{ name: string; count: number }> = [];
  let requested = 0;
  let scanRadius = 0;
  const blocks = [
    { name: 'iron_ore', position: { x: 1, y: 64, z: 0 } },
    { name: 'iron_ore', position: { x: 2, y: 64, z: 0 } },
    { name: 'iron_ore', position: { x: 3, y: 64, z: 0 } },
    { name: 'iron_ore', position: { x: 4, y: 64, z: 0 } },
    { name: 'iron_ore', position: { x: 5, y: 64, z: 0 } },
  ];
  const bot = baseBot({
    findBlocks: (options: { count: number; maxDistance: number }) => {
      requested = options.count;
      scanRadius = options.maxDistance;
      return blocks.map((block) => block.position).slice(0, options.count);
    },
    blockAt: (pos: { x: number; y: number; z: number }) => {
      const block = blocks.find((candidate) => candidate.position.x === pos.x);
      return block == null ? null : { ...block, canHarvest: () => true, diggable: true, hardness: 1.5 };
    },
    inventory: { items: () => items, slots: [] },
    dig: async () => {
      dug += 1;
      items.push({ name: 'raw_iron', count: 1 });
    },
  });
  attachFakeBaritone(bot);
  const prims = makePrimitives(bot);
  const { ctx, checkpoints } = context();

  const text = await prims.collectBlock?.({ type: 'iron_ore', count: 2, radius: 64 }, ctx);
  assert.equal(requested, 2, 'findBlocks 的 count 必须就是要的数量');
  assert.equal(scanRadius, 64, 'radius 必须传给 findBlocks');
  assert.equal(dug, 2);
  assert.match(text ?? '', /累计 2\/2/);
  assert.deepEqual(checkpoints, [{ got: 1 }, { got: 2 }]);
});

test('收集：从检查点续做，只补剩下的', async () => {
  let dug = 0;
  const items: Array<{ name: string; count: number }> = [];
  let requested = 0;
  const blocks = [
    { name: 'iron_ore', position: { x: 1, y: 64, z: 0 } },
    { name: 'iron_ore', position: { x: 2, y: 64, z: 0 } },
    { name: 'iron_ore', position: { x: 3, y: 64, z: 0 } },
  ];
  const bot = baseBot({
    findBlocks: (options: { count: number }) => {
      requested = options.count;
      return blocks.map((block) => block.position).slice(0, options.count);
    },
    blockAt: (pos: { x: number; y: number; z: number }) => {
      const block = blocks.find((candidate) => candidate.position.x === pos.x);
      return block == null ? null : { ...block, canHarvest: () => true, diggable: true, hardness: 1.5 };
    },
    inventory: { items: () => items, slots: [] },
    dig: async () => {
      dug += 1;
      items.push({ name: 'raw_iron', count: 1 });
    },
  });
  attachFakeBaritone(bot);
  const prims = makePrimitives(bot);
  const { ctx } = context();

  const text = await prims.collectBlock?.resume?.({ type: 'iron_ore', count: 4 }, ctx, { got: 2 });
  assert.equal(requested, 2, '已经收了 2 个，只找剩下的 2 个');
  assert.equal(dug, 2);
  assert.match(text ?? '', /累计 4\/4/);
});

/**
 * 液体守卫必须在"挖掘时刻、人已就位"判定，不能在扫描时刻拿远处位置判定：
 * 扫描时 bot 离目标远，水流模拟够不到 bot，坏目标会漏进执行列表；
 * 走到目标旁挖开才进水。工具要当场避开坏目标，继续挖好的，不把"先挪走"抛给模型。
 *
 * 世界：bot 从 (0.5,64,0.5) 出发；第一块矿在 (20,64,0)，其 -x 邻居 (19,64,0) 是水，
 * (21,64,0) 是空气且 (21,63,0) 有支撑——goto 模拟步行把 bot 送到 (21.5,64,0.5)，
 * 水经挖开的矿格 (20,64,0) 水平流进 bot 脚格 (21,64,0)。第二块矿在 (25,64,0)，全石邻居，干。
 */
function liquidTrapBot(dugAt: Array<{ x: number; y: number; z: number }>, oreCount: number) {
  const air = { name: 'air', boundingBox: 'empty' };
  const stone = { name: 'stone', boundingBox: 'block', canHarvest: () => true, diggable: true, hardness: 1.5 };
  const items: Array<{ name: string; count: number }> = [];
  const orePositions = Array.from({ length: oreCount }, (_, i) => ({ x: 20 + i * 5, y: 64, z: 0 }));
  const known = new Map<string, unknown>([
    ['19,64,0', { name: 'water', position: { x: 19, y: 64, z: 0 }, boundingBox: 'empty' }],
    [`${orePositions[0]!.x + 1},64,0`, air],
  ]);
  for (const position of orePositions) {
    known.set(`${position.x},64,0`, {
      name: 'iron_ore',
      position,
      canHarvest: () => true,
      diggable: true,
      hardness: 3,
    });
  }
  const bot: Record<string, any> = {
    entity: { position: { x: 0.5, y: 64, z: 0.5 } },
    registry: {
      itemsByName: {},
      blocksByName: { iron_ore: { id: 15, drops: [841] } },
      items: { 841: { name: 'raw_iron' } },
    },
    findBlocks: (options: { count: number }) => orePositions.slice(0, options.count),
    blockAt: (pos: { x: number; y: number; z: number }) => known.get(`${pos.x},${pos.y},${pos.z}`) ?? stone,
    inventory: { items: () => items, slots: [] },
    dig: async (block: { position: { x: number; y: number; z: number } }) => {
      dugAt.push(block.position);
      items.push({ name: 'raw_iron', count: 1 });
    },
  };
  // 模拟步行：goto（GoalNear 1.5）之后 bot 真的站到目标旁。
  attachFakeBaritone(bot, {
    onGoal: (goal, fixture) => {
      bot.entity.position = { x: goal.x + 1.5, y: goal.y, z: goal.z + 0.5 };
      fixture.gameEventHandler.emitPathEvent(PathEvent.AT_GOAL);
    },
  });
  return bot;
}

test('收集：会引水到身上的目标走到跟前才发现——当场避开，不误伤别的矿', async () => {
  const dugAt: Array<{ x: number; y: number; z: number }> = [];
  const bot = liquidTrapBot(dugAt, 2) as any;
  const prims = makePrimitives(bot);
  const { ctx } = context();

  const text = await prims.collectBlock?.({ type: 'iron_ore', count: 2 }, ctx);
  assert.equal(dugAt.length, 1, '挨着水的矿应该当场避开，只挖干的那块');
  assert.equal(dugAt[0]?.x, 25, '挖到的是第二块矿，不是水边的第一块');
  assert.match(text ?? '', /本次新增 1 个/);
  assert.match(text ?? '', /累计 1\/2/);
  assert.match(text ?? '', /避开 1 个/);
  assert.doesNotMatch(text ?? '', /先 goTo/, '不该把"先挪到别处"抛给模型');
});

test('收集：唯一目标会引水到身上时如实报 0 并说避开了，不给模型下指令', async () => {
  const dugAt: Array<{ x: number; y: number; z: number }> = [];
  const bot = liquidTrapBot(dugAt, 1) as any;
  const prims = makePrimitives(bot);
  const { ctx } = context();

  const text = await prims.collectBlock?.({ type: 'iron_ore', count: 1 }, ctx);
  assert.equal(dugAt.length, 0, '挖开会引水到身上就不挖');
  assert.match(text ?? '', /一个也没挖到/);
  assert.match(text ?? '', /累计 0\/1/);
  assert.match(text ?? '', /避开 1 个/);
  assert.doesNotMatch(text ?? '', /掉了 iron_ore/, '没挖到就不能说掉了');
  assert.doesNotMatch(text ?? '', /先 goTo/, '不该把"先挪到别处"抛给模型');
});

test('收集：候选耗尽且仍不够时继续补扫远处同类方块', async () => {
  const blocks = [5, 10, 15].map((x) => ({ name: 'iron_ore', position: { x, y: 64, z: 0 } }));
  const items: Array<{ name: string; count: number }> = [];
  const dugAt: number[] = [];
  const scanCounts: number[] = [];
  const bot = baseBot({
    entity: { position: { x: 0.5, y: 64, z: 0.5 } },
    findBlocks: (options: { count: number }) => {
      scanCounts.push(options.count);
      return blocks.map((block) => block.position).slice(0, options.count);
    },
    blockAt: (pos: { x: number; y: number; z: number }) => {
      const block = blocks.find(
        (candidate) =>
          candidate.position.x === pos.x && candidate.position.y === pos.y && candidate.position.z === pos.z,
      );
      return block == null ? null : { ...block, canHarvest: () => true, diggable: true, hardness: 1.5 };
    },
    inventory: { items: () => items, slots: [] },
    dig: async (block: { position: { x: number } }) => {
      dugAt.push(block.position.x);
      items.push({ name: 'raw_iron', count: 1 });
    },
  });
  const fail = failGoto();
  attachFakeBaritone(bot, {
    onGoal: (goal, fixture, targetBot) => {
      if (goal.x === 5) {
        fail(goal, fixture, targetBot);
        return;
      }
      targetBot.entity.position = { x: goal.x, y: goal.y, z: goal.z };
      fixture.gameEventHandler.emitPathEvent(PathEvent.AT_GOAL);
    },
  });
  const text = await makePrimitives(bot).collectBlock?.({ type: 'iron_ore', count: 2 }, context().ctx);
  assert.deepEqual(dugAt, [10, 15], '第一个目标走不过去后补扫到第三个');
  assert.deepEqual(scanCounts, [2, 3], '补扫请求更多最近目标并按已看过位置去重');
  assert.match(text ?? '', /累计 2\/2/);
  assert.match(text ?? '', /1 个目标走不过去/);
});

test('收集：收尾拾取期间取消仍回被打断而不是成功', async () => {
  const pos = { x: 1, y: 64, z: 0 };
  const items: Array<{ name: string; count: number }> = [];
  const checkpoints: unknown[] = [];
  const aborter = new AbortController();
  let spawned = false;
  const bot: Record<string, any> = baseBot({
    entity: { position: { x: 0.5, y: 64, z: 0.5 } },
    entities: {},
    findBlocks: (options: { count: number }) => [pos].slice(0, options.count),
    blockAt: (p: { x: number; y: number; z: number }) =>
      p.x === 1 && p.y === 64 && p.z === 0
        ? { name: 'iron_ore', position: pos, canHarvest: () => true, diggable: true, hardness: 1.5 }
        : null,
    inventory: { items: () => items, slots: [] },
    dig: async () => {
      items.push({ name: 'raw_iron', count: 1 });
    },
  });
  attachFakeBaritone(bot, {
    onGoal: (goal, fixture, targetBot) => {
      if (goal.x === 3) return; // 收尾拾取走向掉落物时挂起，等取消
      targetBot.entity.position = { x: goal.x, y: goal.y, z: goal.z };
      fixture.gameEventHandler.emitPathEvent(PathEvent.AT_GOAL);
    },
  });
  const primitives = makePrimitives(bot);
  const ctx: ActionContext = {
    signal: aborter.signal,
    checkpoint: (value) => {
      checkpoints.push(value);
      if (!spawned) {
        spawned = true;
        bot.entities[99] = { id: 99, name: 'item', position: { x: 3.5, y: 64, z: 0.5 } };
      }
    },
  };
  const pending = primitives.collectBlock?.({ type: 'iron_ore', count: 1 }, ctx);
  await new Promise((resolve) => setTimeout(resolve, 20));
  aborter.abort();
  const text = await pending;
  assert.match(text ?? '', /被打断/);
  assert.match(text ?? '', /进度 1\/1/);
  assert.ok(checkpoints.some((cp) => (cp as { got?: number }).got === 1));
});

test('收集：装备失败保留真实原因，不再误报没有可用工具', async () => {
  const pos = { x: 1, y: 64, z: 0 };
  let dug = 0;
  const pick = { name: 'stone_pickaxe', type: 1, slot: 37 };
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    findBlocks: (options: { count: number }) => [pos].slice(0, options.count),
    blockAt: (p: { x: number; y: number; z: number }) =>
      p.x === 1 && p.y === 64 && p.z === 0
        ? {
            name: 'iron_ore',
            position: pos,
            boundingBox: 'block',
            harvestTools: { 1: true },
            diggable: true,
            hardness: 3,
          }
        : null,
    heldItem: null,
    inventory: { items: () => [pick], slots: [] },
    equip: async () => {
      throw new Error('equip boom');
    },
    lookAt: async () => {},
    dig: async () => {
      dug += 1;
    },
  });
  attachFakeBaritone(bot);
  const text = await makePrimitives(bot).collectBlock?.({ type: 'iron_ore', count: 1 }, context().ctx);
  assert.match(text ?? '', /尝试装备 stone_pickaxe 失败：equip boom/);
  assert.doesNotMatch(text ?? '', /没有能收获/);
  assert.equal(dug, 0);
});

test('furnace read：按 furnace:* 地址列三槽与能否烧，记录观察，关窗一次', async () => {
  const bot = furnaceBot();
  const windows = armFurnace(bot, (win) => {
    win.slots[0] = makeSlotItem({ name: 'iron_ore', count: 5 });
    win.slots[1] = makeSlotItem({ name: 'coal', count: 8 });
  });
  const observations = new ObservationStore();
  const prims = makePrimitives(bot, { observations });
  const text = await prims.furnace({ op: 'read', coords: '1,64,0', descriptions: '看熔炉' }, context().ctx);
  assert.match(text, /furnace @\(1,64,0\)：/);
  assert.match(text, /furnace:input=iron_ore×5/);
  assert.match(text, /furnace:fuel=coal×8/);
  assert.match(text, /furnace:output=空/);
  assert.match(text, /原料和燃料都有，可以烧/);
  // read 不修改：零转移；窗口只关一次
  assert.equal(bot.transferCalls.length, 0);
  assert.equal(bot.closedWindows.length, 1);
  assert.equal(windows.length, 1);
  // 观察记录：熔炉槽写窗口键（空槽写 null），inv:9–44 写 inv 作用域
  assert.deepEqual(observations.get(FURNACE_SCOPE, 'furnace:input'), { name: 'iron_ore', count: 5 });
  assert.equal(observations.get(FURNACE_SCOPE, 'furnace:output'), null);
  assert.deepEqual(observations.get(INV_SCOPE_KEY, 'inv:9'), null);
});

test('furnace read：原料或燃料不齐时说还不能烧', async () => {
  const bot = furnaceBot();
  armFurnace(bot, (win) => {
    win.slots[0] = makeSlotItem({ name: 'iron_ore', count: 5 });
  });
  const prims = makePrimitives(bot);
  const text = await prims.furnace({ op: 'read', coords: '1,64,0', descriptions: '看熔炉' }, context().ctx);
  assert.match(text, /furnace:fuel=空/);
  assert.match(text, /原料或燃料不齐，还不能烧/);
});

test('furnace smelt：只投指定实例（两把附魔不同的铁镐，取 inv:12 不取 inv:13）', async () => {
  const bot = furnaceBot();
  const pickaxe1 = makeSlotItem({
    name: 'iron_pickaxe',
    count: 1,
    stackSize: 1,
    enchants: [{ name: 'efficiency', lvl: 4 }],
  });
  const pickaxe2 = makeSlotItem({
    name: 'iron_pickaxe',
    count: 1,
    stackSize: 1,
    enchants: [{ name: 'efficiency', lvl: 5 }],
  });
  bot.inventory.slots[12] = pickaxe1;
  bot.inventory.slots[13] = pickaxe2;
  bot.inventory.slots[14] = makeSlotItem({ name: 'coal', count: 8 });
  armFurnace(bot, undefined, { make: () => makeSlotItem({ name: 'iron_nugget', count: 1 }) });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations, timeoutMs: 5_000 });
  const text = await prims.furnace(
    { op: 'smelt', input: 'inv:12', fuel: 'inv:14', descriptions: '烧这把镐' },
    context().ctx,
  );
  // 只有 inv:12 那把进了炉：源槽变空；inv:13 原封未动（还是原来那个对象、附魔 V）
  assert.equal(bot.inventory.slots[12], null);
  assert.equal(bot.inventory.slots[13], pickaxe2);
  assert.deepEqual(bot.inventory.slots[13]?.enchants, [{ name: 'efficiency', lvl: 5 }]);
  // 第一次转移是投原料：inv:12（窗口槽 6）→ furnace:input（窗口槽 0），数量 1
  const first = bot.transferCalls[0];
  assert.equal(first.sourceStart, 6);
  assert.equal(first.destStart, 0);
  assert.equal(first.count, 1);
  assert.equal(first.itemType, pickaxe1.type);
  // 产物路由到背包第一个可接收槽（未给 to）：inv:9；燃料剩余退回原燃料槽
  assert.equal(bot.inventory.slots[9]?.name, 'iron_nugget');
  assert.equal(bot.inventory.slots[14]?.count, 8);
  assert.match(text, /等待：原料已全部烧完/);
  assert.match(text, /产物：iron_nugget×1 → inv:9/);
  assert.match(text, /燃料：coal×8 退回 inv:14/);
});

test('furnace smelt：给了 to 且为空时，整份产物进 to', async () => {
  const bot = furnaceBot();
  bot.inventory.slots[12] = makeSlotItem({ name: 'iron_ore', count: 3 });
  bot.inventory.slots[14] = makeSlotItem({ name: 'coal', count: 8 });
  armFurnace(bot, undefined, { make: () => makeSlotItem({ name: 'iron_ingot', count: 3 }) });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations, timeoutMs: 5_000 });
  const text = await prims.furnace(
    { op: 'smelt', input: 'inv:12', fuel: 'inv:14', to: 'inv:20', descriptions: '烧进 inv:20' },
    context().ctx,
  );
  assert.match(text, /产物：iron_ingot×3 → inv:20/);
  assert.equal(bot.inventory.slots[20]?.count, 3);
  // 燃料照常退回
  assert.equal(bot.inventory.slots[14]?.count, 8);
});

test('furnace smelt：to 同类只放得下一部分时移动能放下的并报告剩余', async () => {
  const bot = furnaceBot();
  bot.inventory.slots[12] = makeSlotItem({ name: 'iron_ore', count: 3 });
  bot.inventory.slots[14] = makeSlotItem({ name: 'coal', count: 8 });
  // inv:20 已有 iron_ingot×62：同类只剩 2 个容量
  bot.inventory.slots[20] = makeSlotItem({ name: 'iron_ingot', count: 62 });
  const windows = armFurnace(bot, undefined, { make: () => makeSlotItem({ name: 'iron_ingot', count: 3 }) });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations, timeoutMs: 5_000 });
  const text = await prims.furnace(
    { op: 'smelt', input: 'inv:12', fuel: 'inv:14', to: 'inv:20', descriptions: '烧进 inv:20' },
    context().ctx,
  );
  // 合并匹配忽略数量：iron_ingot×3 对 iron_ingot×62 可合并，只放得下 2 个
  assert.match(text, /产物：iron_ingot×2 → inv:20；iron_ingot×1 装不下，留在 furnace:output/);
  assert.equal(bot.inventory.slots[20]?.count, 64);
  assert.equal(windows[0].slots[2]?.count, 1);
});

test('furnace smelt：烧炼期间 to 被别的物品占用，产物留在 furnace:output 不覆盖', async () => {
  const bot = furnaceBot();
  bot.inventory.slots[12] = makeSlotItem({ name: 'iron_ore', count: 3 });
  bot.inventory.slots[14] = makeSlotItem({ name: 'coal', count: 8 });
  // 开炉时 inv:20 是空的（守卫放行）；烧炼中途被 dirt×3 占用——路由时必须重读当前内容
  const windows = armFurnace(
    bot,
    (win) => {
      setTimeout(() => {
        win.slots[3 + 20 - 9] = makeSlotItem({ name: 'dirt', count: 3 });
      }, 350);
    },
    { make: () => makeSlotItem({ name: 'iron_ingot', count: 3 }), delayMs: 300 },
  );
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations, timeoutMs: 5_000 });
  const text = await prims.furnace(
    { op: 'smelt', input: 'inv:12', fuel: 'inv:14', to: 'inv:20', descriptions: '烧进 inv:20' },
    context().ctx,
  );
  assert.match(text, /产物：inv:20 被 dirt×3 占用，不覆盖；iron_ingot×3 留在 furnace:output/);
  // dirt 原封未动；产物留在 furnace:output（窗口槽 2）
  assert.equal(windows[0].slots[14]?.name, 'dirt');
  assert.equal(windows[0].slots[2]?.count, 3);
  // 三次转移都是投料/退燃料（dest 0/1/8）：没有任何产物移动进 inv:20（窗口槽 14）
  assert.equal(bot.transferCalls.length, 3);
  assert.ok(bot.transferCalls.every((call) => call.destStart !== 14));
});

test('furnace smelt：未给 to 且背包无空位/同类余量时，产物留在 furnace:output', async () => {
  const bot = furnaceBot();
  bot.inventory.slots[12] = makeSlotItem({ name: 'iron_ore', count: 1 });
  bot.inventory.slots[14] = makeSlotItem({ name: 'coal', count: 1 });
  for (let slot = 9; slot <= 44; slot++) {
    if (slot === 12 || slot === 14) continue;
    bot.inventory.slots[slot] = makeSlotItem({ name: 'gravel', count: 64 });
  }
  // 烧炼中途源槽被"反射拾取"重新填满：路由时背包 9–44 全是满叠异类，没有可接收槽
  const windows = armFurnace(
    bot,
    (win) => {
      setTimeout(() => {
        win.slots[6] = makeSlotItem({ name: 'gravel', count: 64 }); // inv:12
        win.slots[8] = makeSlotItem({ name: 'gravel', count: 64 }); // inv:14
      }, 100);
    },
    { make: () => makeSlotItem({ name: 'iron_ingot', count: 1 }), delayMs: 300 },
  );
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations, timeoutMs: 5_000 });
  const text = await prims.furnace(
    { op: 'smelt', input: 'inv:12', fuel: 'inv:14', descriptions: '烧炼' },
    context().ctx,
  );
  assert.match(text, /产物：背包 inv:9–44 没有可接收的槽位，iron_ingot×1 留在 furnace:output/);
  // 燃料源槽同样被占 → 燃料也留在炉内
  assert.match(text, /燃料：inv:14 被 gravel×64 占用，不覆盖；coal×1 留在 furnace:fuel/);
  assert.equal(windows[0].slots[2]?.count, 1);
  assert.equal(windows[0].slots[1]?.count, 1);
  // 只有两次投料转移：产物与燃料都没有移动
  assert.equal(bot.transferCalls.length, 2);
});

test('furnace smelt：燃料源槽烧炼期间被占用时，剩余燃料留在 furnace:fuel 并报告', async () => {
  const bot = furnaceBot();
  bot.inventory.slots[12] = makeSlotItem({ name: 'iron_ore', count: 1 });
  bot.inventory.slots[14] = makeSlotItem({ name: 'coal', count: 3 });
  const windows = armFurnace(
    bot,
    (win) => {
      setTimeout(() => {
        win.slots[8] = makeSlotItem({ name: 'dirt', count: 5 }); // inv:14
      }, 100);
    },
    { make: () => makeSlotItem({ name: 'iron_ingot', count: 1 }), delayMs: 300 },
  );
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations, timeoutMs: 5_000 });
  const text = await prims.furnace(
    { op: 'smelt', input: 'inv:12', fuel: 'inv:14', descriptions: '烧炼' },
    context().ctx,
  );
  // 产物照常路由到背包第一个可接收槽 inv:9（窗口槽 3）
  assert.match(text, /产物：iron_ingot×1 → inv:9/);
  assert.equal(bot.inventory.slots[9]?.count, 1);
  // 燃料源槽被 dirt 占用 → 不覆盖、不猜别的槽，留在 furnace:fuel
  assert.match(text, /燃料：inv:14 被 dirt×5 占用，不覆盖；coal×3 留在 furnace:fuel/);
  assert.equal(windows[0].slots[1]?.count, 3);
  assert.ok(bot.transferCalls.some((call) => call.destStart === 3));
  assert.ok(bot.transferCalls.every((call) => call.destStart !== 8));
});

test('furnace smelt：非法槽位地址在开窗与投料之前拒绝（护甲/副手槽、同槽、非 inv、缺失）', async () => {
  const bot = furnaceBot();
  bot.inventory.slots[12] = makeSlotItem({ name: 'iron_ore', count: 3 });
  bot.inventory.slots[5] = makeSlotItem({ name: 'bread', count: 1 });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });
  const { ctx, checkpoints } = context();
  const cases: Array<[Record<string, unknown>, RegExp]> = [
    [{ op: 'smelt', input: 'inv:5', fuel: 'inv:12', descriptions: '护甲槽' }, /inv:5 不能在熔炉窗口中使用/],
    [{ op: 'smelt', input: 'inv:12', fuel: 'inv:45', descriptions: '副手槽' }, /inv:45 不能在熔炉窗口中使用/],
    [
      { op: 'smelt', input: 'inv:12', fuel: 'inv:14', to: 'inv:45', descriptions: '副手目标' },
      /inv:45 不能在熔炉窗口中使用/,
    ],
    [{ op: 'smelt', input: 'inv:12', fuel: 'inv:12', descriptions: '同槽' }, /input 与 fuel 不能是同一槽位/],
    [{ op: 'smelt', input: 'container:3', fuel: 'inv:14', descriptions: '容器地址' }, /必须是玩家背包槽位地址/],
    [{ op: 'smelt', input: 'furnace:input', fuel: 'inv:14', descriptions: '熔炉地址' }, /必须是玩家背包槽位地址/],
    [{ op: 'smelt', fuel: 'inv:14', descriptions: '缺 input' }, /smelt 需要 input/],
    [{ op: 'smelt', input: 'inv:12', descriptions: '缺 fuel' }, /smelt 需要 fuel/],
  ];
  for (const [args, pattern] of cases) {
    const text = (await prims.furnace(args, ctx)) ?? '';
    assert.match(text, pattern, `回执应匹配 ${pattern}，实际：${text}`);
  }
  // 全部在第一次修改之前拒绝：不开窗、不探方块、零转移、零检查点
  assert.equal(bot.closedWindows.length, 0);
  assert.equal(bot.blockAtCalls, 0);
  assert.equal(bot.transferCalls.length, 0);
  assert.equal(checkpoints.length, 0);
});

test('furnace smelt：模型来源受快照守卫，未观察或已变化的源槽拒绝且不修改', async () => {
  const bot = furnaceBot();
  bot.inventory.slots[12] = makeSlotItem({ name: 'iron_ore', count: 3 });
  bot.inventory.slots[14] = makeSlotItem({ name: 'coal', count: 8 });
  const observations = new ObservationStore();
  const prims = makePrimitives(bot, { observations });
  const { ctx, checkpoints } = context();
  // 未观察：拒绝并提示先看快照
  const unobserved = await prims.furnace({ op: 'smelt', input: 'inv:12', fuel: 'inv:14', descriptions: '烧炼' }, ctx);
  assert.match(unobserved, /还没有观察过 inv:12/);
  // 记录观察后源槽内容被改掉（模拟反射换手）：守卫报「已变化」
  recordPlayerObservations(bot, observations);
  bot.inventory.slots[12] = makeSlotItem({ name: 'dirt', count: 5 });
  const stale = await prims.furnace({ op: 'smelt', input: 'inv:12', fuel: 'inv:14', descriptions: '烧炼' }, ctx);
  assert.match(stale, /槽位 inv:12 已变化：上次看到 iron_ore×3，现在是 dirt×5/);
  // 整次拒绝在第一次修改之前：零转移、零检查点；两次调用各开各关窗口
  assert.equal(bot.transferCalls.length, 0);
  assert.equal(checkpoints.length, 0);
  assert.equal(bot.closedWindows.length, 2);
});

test('furnace smelt：投料期间燃料源槽变化，投料前重读并停止，不按旧身份移动', async () => {
  // 第一次转移是投原料（dest furnace:input = 窗口槽 0）；就在它期间，
  // 「服务端同步」把燃料源槽 inv:14（窗口槽 8）从 coal×8 改成 dirt×5
  const bot = furnaceBot({
    onTransfer: (call, applyDefault) => {
      applyDefault();
      if (call.destStart === 0 && bot.currentWindow != null) {
        bot.currentWindow.slots[8] = makeSlotItem({ name: 'dirt', count: 5 });
      }
    },
  });
  bot.inventory.slots[12] = makeSlotItem({ name: 'iron_ore', count: 3 });
  bot.inventory.slots[14] = makeSlotItem({ name: 'coal', count: 8 });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations, timeoutMs: 5_000 });
  const windows = armFurnace(bot);
  const text = await prims.furnace(
    { op: 'smelt', input: 'inv:12', fuel: 'inv:14', descriptions: '烧炼' },
    context().ctx,
  );
  assert.match(text, /smelt 投料中止：inv:12 的原料已投入 furnace:input，但燃料源槽 inv:14 在投料期间变化，燃料未动/);
  assert.match(text, /inv:14 已变化：投料前 coal×8，现在是 dirt×5/);
  assert.match(text, /炉内现场：furnace:input=iron_ore×3、furnace:fuel=空、furnace:output=空/);
  // 只有一次转移（投原料）：没有按投料前的 coal×8 旧身份去移动燃料；dirt 未被搬进炉、未被覆盖
  assert.equal(bot.transferCalls.length, 1);
  assert.equal(windows[0].slots[8]?.name, 'dirt');
  assert.equal(windows[0].slots[1], null);
  // 观察记录刷新为当前现场：模型下一步能据此取回原料、重选燃料
  assert.deepEqual(observations.get(FURNACE_SCOPE, 'furnace:input'), { name: 'iron_ore', count: 3 });
  assert.deepEqual(observations.get(INV_SCOPE_KEY, 'inv:14'), { name: 'dirt', count: 5 });
});

test('furnace smelt：燃料投料失败，回执给现场与 furnace read/moveItem 指路，不承诺做不到的 Stop/续做', async () => {
  // 投原料成功、投燃料时 transfer 抛错：原语正常返回后编排层不会再续做，
  // Stop 也看不到检查点——「Stop 清理或续做可收回」是做不到的建议。
  const bot = furnaceBot({
    onTransfer: (call, applyDefault) => {
      if (call.destStart === 1) throw new Error('destination full'); // dest 1 = furnace:fuel
      applyDefault();
    },
  });
  bot.inventory.slots[12] = makeSlotItem({ name: 'iron_ore', count: 3 });
  bot.inventory.slots[14] = makeSlotItem({ name: 'coal', count: 8 });
  const windows = armFurnace(bot);
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations, timeoutMs: 5_000 });
  const text = await prims.furnace(
    { op: 'smelt', input: 'inv:12', fuel: 'inv:14', descriptions: '烧炼' },
    context().ctx,
  );
  assert.match(
    text,
    /furnace @\(1,64,0\) smelt 投料失败：移动 inv:14 → furnace:fuel 失败：destination full。 inv:12 的原料已投入 furnace:input，燃料未投入。/,
  );
  // 现场列出：原料已投入、燃料没投入、源槽如实
  assert.match(
    text,
    /当前现场：furnace:input=iron_ore×3、furnace:fuel=空、furnace:output=空、inv:12=空、inv:14=coal×8。/,
  );
  // 动作已结束的如实说明 + 可行动的收拾指路；不再建议 Stop/续做
  assert.match(text, /本次 smelt 已结束：不会再自动续做，Stop 也不会清理这次投料。/);
  assert.match(text, /请先 furnace read 确认现场，再用 moveItem 取回原料\/燃料或重新烧炼。/);
  assert.doesNotMatch(text, /Stop 清理或续做可收回/);
  // 观察记录按现场刷新：模型下一步能直接据此行动
  assert.deepEqual(observations.get(FURNACE_SCOPE, 'furnace:input'), { name: 'iron_ore', count: 3 });
  assert.deepEqual(observations.get(INV_SCOPE_KEY, 'inv:14'), { name: 'coal', count: 8 });
  // 原料投入（1 次转移）+ 燃料转移失败（第 2 次）：没有后续路由
  assert.equal(bot.transferCalls.length, 2);
  assert.equal(windows[0].slots[0]?.count, 3);
  assert.equal(windows[0].slots[1], null);
  assert.equal(bot.inventory.slots[14]?.count, 8);
  assert.equal(bot.closedWindows.length, 1);
});

test('furnace smelt：炉内任一槽非空时拒绝并展示当前 furnace:* 内容，不修改', async () => {
  const bot = furnaceBot();
  armFurnace(bot, (win) => {
    win.slots[1] = makeSlotItem({ name: 'coal', count: 2 });
    win.slots[2] = makeSlotItem({ name: 'iron_ingot', count: 1 });
  });
  bot.inventory.slots[12] = makeSlotItem({ name: 'iron_ore', count: 3 });
  bot.inventory.slots[14] = makeSlotItem({ name: 'coal', count: 8 });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });
  const { ctx, checkpoints } = context();
  const text = await prims.furnace({ op: 'smelt', input: 'inv:12', fuel: 'inv:14', descriptions: '烧炼' }, ctx);
  assert.match(text, /furnace @\(1,64,0\) 不是空的，smelt 不投入任何物品（未做修改）：/);
  assert.match(text, /furnace:input=空/);
  assert.match(text, /furnace:fuel=coal×2/);
  assert.match(text, /furnace:output=iron_ingot×1/);
  assert.match(text, /moveItem/);
  // 零修改：不投料、源槽原样、窗口关一次
  assert.equal(bot.transferCalls.length, 0);
  assert.equal(bot.inventory.slots[12]?.count, 3);
  assert.equal(bot.inventory.slots[14]?.count, 8);
  assert.equal(bot.closedWindows.length, 1);
  // 拒绝发生在写检查点之前：不留半完成状态
  assert.equal(checkpoints.length, 0);
  // 观察已记录：模型下一步可以直接按这些内容 moveItem
  assert.deepEqual(observations.get(FURNACE_SCOPE, 'furnace:fuel'), { name: 'coal', count: 2 });
  assert.equal(observations.get(FURNACE_SCOPE, 'furnace:input'), null);
});

test('furnace smelt：烧不出产物时超时如实报告，产物与燃料情况完整返回', async () => {
  const bot = furnaceBot();
  bot.inventory.slots[12] = makeSlotItem({ name: 'iron_ore', count: 3 });
  bot.inventory.slots[14] = makeSlotItem({ name: 'coal', count: 8 });
  armFurnace(bot); // 不做烧炼模拟：原料烧不完、产物不出现
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations, timeoutMs: 200 });
  const text = await prims.furnace(
    { op: 'smelt', input: 'inv:12', fuel: 'inv:14', descriptions: '烧炼' },
    context().ctx,
  );
  assert.match(text, /等待：超时，furnace:input 还剩 iron_ore×3/);
  assert.match(text, /产物：furnace:output 是空的（没有烧出东西）/);
  assert.match(text, /燃料：coal×8 退回 inv:14/);
  assert.equal(bot.inventory.slots[12], null);
  assert.equal(bot.inventory.slots[14]?.count, 8);
  assert.equal(bot.inventory.slots[9], null);
});

test('furnace smelt：产物满栈时提前退出并报告原料剩余（避免卡死）', async () => {
  const bot = furnaceBot();
  bot.inventory.slots[12] = makeSlotItem({ name: 'iron_ore', count: 3 });
  bot.inventory.slots[14] = makeSlotItem({ name: 'coal', count: 8 });
  const windows = armFurnace(bot, undefined, {
    make: () => makeSlotItem({ name: 'iron_ingot', count: 64 }),
    delayMs: 300,
    consumeInput: false, // 产物满栈但原料没烧完：熔炉不会再继续烧
  });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations, timeoutMs: 10_000 });
  const text = await prims.furnace(
    { op: 'smelt', input: 'inv:12', fuel: 'inv:14', descriptions: '烧炼' },
    context().ctx,
  );
  assert.match(text, /等待：产物满栈（iron_ingot×64），提前停止；furnace:input 还剩 iron_ore×3/);
  // 产物路由进背包第一个可接收槽；原料留在炉内
  assert.equal(bot.inventory.slots[9]?.count, 64);
  assert.equal(windows[0].slots[0]?.count, 3);
  assert.match(text, /燃料：coal×8 退回 inv:14/);
});

test('furnace smelt：烧炼中被中断立刻醒来（信号感知睡眠），不移动产物与燃料，如实报告炉内现场', async () => {
  const bot = furnaceBot();
  bot.inventory.slots[12] = makeSlotItem({ name: 'iron_ore', count: 3 });
  bot.inventory.slots[14] = makeSlotItem({ name: 'coal', count: 8 });
  // 烧炼模拟 300ms 后才产出；中断在 50ms——信号感知睡眠必须立刻醒来，
  // 报告的是中断时刻的现场（产物还没烧出来），而不是等满 500ms 睡眠周期。
  const windows = armFurnace(bot, undefined, {
    make: () => makeSlotItem({ name: 'iron_ingot', count: 3 }),
    delayMs: 300,
  });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations, timeoutMs: 10_000 });
  const { ctx, aborter } = context();
  const started = Date.now();
  const running = prims.furnace({ op: 'smelt', input: 'inv:12', fuel: 'inv:14', descriptions: '烧炼' }, ctx);
  setTimeout(() => aborter.abort(), 50);
  const text = await running;
  const elapsed = Date.now() - started;
  assert.match(text, /烧炼被中断：产物与燃料都还没有移动/);
  assert.match(text, /炉内现场：furnace:input=iron_ore×3、furnace:fuel=coal×8、furnace:output=空/);
  // 等待循环的睡眠遵守取消信号：abort 后立刻退出，远早于 500ms 睡眠周期与 300ms 烧炼模拟
  assert.ok(elapsed < 300, `中断应立刻醒来，实际耗时 ${elapsed}ms`);
  // 产物与燃料都没有被移动；产物也还没烧出来（300ms 模拟没等到）
  assert.equal(bot.inventory.slots[9], null);
  assert.equal(windows[0].slots[2], null);
  assert.equal(windows[0].slots[1]?.count, 8);
  assert.equal(bot.closedWindows.length, 1);
  // 观察记录刷新为中断时刻的现场（续做与后续操作以此为准）
  assert.equal(observations.get(FURNACE_SCOPE, 'furnace:output'), null);
  assert.deepEqual(observations.get(FURNACE_SCOPE, 'furnace:input'), { name: 'iron_ore', count: 3 });
});

test('furnace：附近没有熔炉时 read 与 smelt 都拒绝，不自动放置', async () => {
  const bot = makeSlotBot();
  bot.inventory.slots[12] = makeSlotItem({ name: 'iron_ore', count: 3 });
  bot.inventory.slots[14] = makeSlotItem({ name: 'coal', count: 8 });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });
  const read = await prims.furnace({ op: 'read', descriptions: '看熔炉' }, context().ctx);
  assert.match(read, /附近 4 格没有熔炉/);
  assert.match(read, /placeBlock/);
  const smelt = await prims.furnace(
    { op: 'smelt', input: 'inv:12', fuel: 'inv:14', descriptions: '烧炼' },
    context().ctx,
  );
  assert.match(smelt, /附近 4 格没有熔炉/);
  // 绝不自动放置：placeBlock 从未调用，背包原样
  assert.equal(bot.placeBlockCalls, 0);
  assert.equal(bot.inventory.slots[12]?.count, 3);
  assert.equal(bot.transferCalls.length, 0);
});

test('furnace：未知 op 拒绝；schema 不再接受 slot/items，新参数形态放行', async () => {
  const prims = makePrimitives(baseBot());
  const ctx = context().ctx;
  assert.match((await prims.furnace?.({ op: 'eat' }, ctx)) ?? '', /furnace 的 op 只能是 read \/ smelt/);
  assert.match(
    (await prims.furnace?.({ op: 'put', slot: 'fuel', items: 'coal:1' }, ctx)) ?? '',
    /furnace 的 op 只能是 read \/ smelt/,
  );
  assert.match((await prims.furnace?.({ op: 'take' }, ctx)) ?? '', /furnace 的 op 只能是 read \/ smelt/);
  const furnace = TOOL_BY_NAME.get('furnace');
  assert.ok(furnace != null);
  const bySlot = checkArgs(furnace, { op: 'smelt', slot: 'fuel', descriptions: '测试' });
  assert.equal(bySlot.ok, false);
  const slotIssues = bySlot.ok === false ? bySlot.issues : [];
  assert.ok(slotIssues.some((issue) => issue.path === 'slot' && issue.message === '没有这个参数'));
  const byItems = checkArgs(furnace, { op: 'smelt', items: 'coal:1', descriptions: '测试' });
  assert.equal(byItems.ok, false);
  const itemsIssues = byItems.ok === false ? byItems.issues : [];
  assert.ok(itemsIssues.some((issue) => issue.path === 'items' && issue.message === '没有这个参数'));
  const byNew = checkArgs(furnace, {
    op: 'smelt',
    input: 'inv:12',
    fuel: 'inv:14',
    to: 'inv:20',
    coords: '1,64,0',
    descriptions: '测试',
  });
  assert.ok(byNew.ok === true);
  const byRead = checkArgs(furnace, { op: 'read', descriptions: '测试' });
  assert.ok(byRead.ok === true);
});

test('furnace stop：按 output→input→fuel 顺序把三槽内容退回检查点来源槽，观察按回读刷新', async () => {
  const bot = furnaceBot();
  const windows = armFurnace(bot, (win) => {
    win.slots[2] = makeSlotItem({ name: 'iron_ingot', count: 3 });
    win.slots[0] = makeSlotItem({ name: 'iron_ore', count: 2 });
    win.slots[1] = makeSlotItem({ name: 'coal', count: 7 });
  });
  const observations = new ObservationStore();
  const prims = makePrimitives(bot, { observations });
  const text = await prims.furnace!.stop!(context().ctx, {
    op: 'smelt',
    furnace: { x: 1, y: 64, z: 0 },
    input: 'inv:12',
    fuel: 'inv:14',
    to: 'inv:20',
    loaded: true,
  });
  assert.match(text, /furnace @\(1,64,0\) 清理：/);
  assert.match(text, /取回：iron_ingot×3 → inv:20、iron_ore×2 → inv:12、coal×7 → inv:14/);
  assert.match(text, /留下：没有/);
  // 三次转移按序：output→inv:20（窗口槽 14）、input→inv:12（窗口槽 6）、fuel→inv:14（窗口槽 8）
  assert.equal(bot.transferCalls.length, 3);
  const [out, inp, fuel] = bot.transferCalls;
  assert.deepEqual([out.sourceStart, out.destStart], [2, 14]);
  assert.deepEqual([inp.sourceStart, inp.destStart], [0, 6]);
  assert.deepEqual([fuel.sourceStart, fuel.destStart], [1, 8]);
  assert.equal(bot.inventory.slots[20]?.count, 3);
  assert.equal(bot.inventory.slots[12]?.count, 2);
  assert.equal(bot.inventory.slots[14]?.count, 7);
  assert.equal(bot.closedWindows.length, 1);
  assert.equal(windows.length, 1);
  // Stop 清理也是槽位操作：观察记录按回读刷新——炉三槽已清空、inv 来源槽得到退回的物品。
  // 下一次快照只刷新 inv；炉子作用域不刷新就会停在清理前，后续 moveItem/furnace 操作被误拒。
  assert.equal(observations.get(FURNACE_SCOPE, 'furnace:output'), null);
  assert.equal(observations.get(FURNACE_SCOPE, 'furnace:input'), null);
  assert.equal(observations.get(FURNACE_SCOPE, 'furnace:fuel'), null);
  assert.deepEqual(observations.get(INV_SCOPE_KEY, 'inv:20'), { name: 'iron_ingot', count: 3 });
  assert.deepEqual(observations.get(INV_SCOPE_KEY, 'inv:12'), { name: 'iron_ore', count: 2 });
  assert.deepEqual(observations.get(INV_SCOPE_KEY, 'inv:14'), { name: 'coal', count: 7 });
});

test('furnace stop：来源槽被占用时改找 inv:9–44 的可接收槽', async () => {
  const bot = furnaceBot();
  // 检查点来源槽 inv:12/14/20 都被别的物品占着 → 来源槽收不下，走兜底扫描
  bot.inventory.slots[12] = makeSlotItem({ name: 'dirt', count: 5 });
  bot.inventory.slots[14] = makeSlotItem({ name: 'dirt', count: 5 });
  bot.inventory.slots[20] = makeSlotItem({ name: 'dirt', count: 5 });
  const windows = armFurnace(bot, (win) => {
    win.slots[2] = makeSlotItem({ name: 'iron_ingot', count: 3 });
  });
  const prims = makePrimitives(bot);
  const text = await prims.furnace!.stop!(context().ctx, {
    op: 'smelt',
    furnace: { x: 1, y: 64, z: 0 },
    input: 'inv:12',
    fuel: 'inv:14',
    to: 'inv:20',
    loaded: true,
  });
  // inv:9 是第一个空槽 → 产物落进去；dirt 原封未动
  assert.match(text, /取回：iron_ingot×3 → inv:9/);
  assert.equal(bot.inventory.slots[9]?.count, 3);
  assert.equal(bot.inventory.slots[12]?.count, 5);
  assert.equal(bot.inventory.slots[20]?.count, 5);
  assert.equal(windows[0].slots[2], null);
  assert.equal(bot.transferCalls.length, 1);
});

test('furnace stop：背包没有可接收槽时产物留在炉内并报告', async () => {
  const bot = furnaceBot();
  for (let slot = 9; slot <= 44; slot++) {
    bot.inventory.slots[slot] = makeSlotItem({ name: 'gravel', count: 64 });
  }
  const windows = armFurnace(bot, (win) => {
    win.slots[2] = makeSlotItem({ name: 'iron_ingot', count: 3 });
  });
  const prims = makePrimitives(bot);
  const text = await prims.furnace!.stop!(context().ctx, {
    op: 'smelt',
    furnace: { x: 1, y: 64, z: 0 },
    input: 'inv:12',
    fuel: 'inv:14',
    to: 'inv:20',
    loaded: true,
  });
  assert.match(text, /取回：没有/);
  assert.match(text, /留下：furnace:output=iron_ingot×3/);
  // 没有可接收槽 → 零转移，产物原样留在炉内
  assert.equal(bot.transferCalls.length, 0);
  assert.equal(windows[0].slots[2]?.count, 3);
});

test('furnace stop：移动失败时回执列出失败原因，内容留在炉内，不做第二次移动', async () => {
  // transfer 一律抛错：唯一一次移动尝试失败 → 状态未确认，不再对这个槽发起兜底移动
  const bot = furnaceBot({
    onTransfer: () => {
      throw new Error('destination full');
    },
  });
  const windows = armFurnace(bot, (win) => {
    win.slots[2] = makeSlotItem({ name: 'iron_ingot', count: 3 });
  });
  const prims = makePrimitives(bot);
  const text = await prims.furnace!.stop!(context().ctx, {
    op: 'smelt',
    furnace: { x: 1, y: 64, z: 0 },
    input: 'inv:12',
    fuel: 'inv:14',
    to: 'inv:20',
    loaded: true,
  });
  assert.match(text, /取回：没有/);
  assert.match(text, /留下：furnace:output=iron_ingot×3/);
  // 失败原因如实返回，不吞错
  assert.match(text, /失败：移动 furnace:output → inv:20 失败：destination full/);
  // 每槽只尝试一次移动：失败后没有第二次（兜底）转移
  assert.equal(bot.transferCalls.length, 1);
  assert.equal(windows[0].slots[2]?.count, 3);
  assert.equal(bot.closedWindows.length, 1);
});

test('furnace stop：没有检查点或非 smelt 检查点时什么都不做', async () => {
  const prims = makePrimitives(baseBot({ blockAt: () => null }));
  const ctx = context().ctx;
  assert.equal(await prims.furnace!.stop!(ctx, undefined), '');
  assert.equal(await prims.furnace!.stop!(ctx, { op: 'read' }), '');
  assert.equal(await prims.furnace!.stop!(ctx, { op: 'smelt' }), '');
});

test('furnace resume：loaded=true 时不重复投料，只等待并路由产物', async () => {
  const bot = furnaceBot();
  // 抢占前投料已完成：炉内有原料和燃料，源槽已空
  armFurnace(
    bot,
    (win) => {
      win.slots[0] = makeSlotItem({ name: 'iron_ore', count: 3 });
      win.slots[1] = makeSlotItem({ name: 'coal', count: 8 });
    },
    { make: () => makeSlotItem({ name: 'iron_ingot', count: 3 }), delayMs: 300 },
  );
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations, timeoutMs: 5_000 });
  const text = await prims.furnace!.resume!(
    { op: 'smelt', input: 'inv:12', fuel: 'inv:14', descriptions: '续做烧炼' },
    context().ctx,
    smeltCheckpoint(true),
  );
  assert.match(text, /等待：原料已全部烧完/);
  assert.match(text, /产物：iron_ingot×3 → inv:9/);
  assert.match(text, /燃料：coal×8 退回 inv:14/);
  // 没有重复投料：没有任何转移的 dest 是 furnace:input（窗口槽 0）或 furnace:fuel（窗口槽 1）
  const dests = bot.transferCalls.map((call) => call.destStart);
  assert.ok(!dests.includes(0) && !dests.includes(1), `不得重复投料，实际 dests：${dests}`);
  assert.equal(bot.inventory.slots[9]?.count, 3);
  assert.equal(bot.inventory.slots[14]?.count, 8);
});

test('furnace resume：loaded=false 且什么都没投时，按当前源槽补投后继续', async () => {
  const bot = furnaceBot();
  // 抢占发生在投料之前：源槽还有原料和燃料，炉内是空的
  bot.inventory.slots[12] = makeSlotItem({ name: 'iron_ore', count: 3 });
  bot.inventory.slots[14] = makeSlotItem({ name: 'coal', count: 8 });
  armFurnace(bot, undefined, { make: () => makeSlotItem({ name: 'iron_ingot', count: 3 }), delayMs: 300 });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations, timeoutMs: 5_000 });
  const text = await prims.furnace!.resume!(
    { op: 'smelt', input: 'inv:12', fuel: 'inv:14', descriptions: '续做烧炼' },
    context().ctx,
    smeltCheckpoint(false),
  );
  assert.match(text, /等待：原料已全部烧完/);
  assert.match(text, /产物：iron_ingot×3 → inv:9/);
  // 补投了原料和燃料：转移 dest 里有 furnace:input（0）与 furnace:fuel（1）
  const dests = bot.transferCalls.map((call) => call.destStart);
  assert.ok(dests.includes(0) && dests.includes(1), `应补投原料与燃料，实际 dests：${dests}`);
});

test('furnace resume：loaded=false 且原料已在炉内时，只补投燃料不重复投原料', async () => {
  const bot = furnaceBot();
  // 抢占发生在投完原料之后：furnace:input 已有料、inv:12 已空；燃料还在 inv:14
  const windows = armFurnace(
    bot,
    (win) => {
      win.slots[0] = makeSlotItem({ name: 'iron_ore', count: 3 });
    },
    { make: () => makeSlotItem({ name: 'iron_ingot', count: 3 }), delayMs: 300 },
  );
  bot.inventory.slots[14] = makeSlotItem({ name: 'coal', count: 8 });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations, timeoutMs: 5_000 });
  const text = await prims.furnace!.resume!(
    { op: 'smelt', input: 'inv:12', fuel: 'inv:14', descriptions: '续做烧炼' },
    context().ctx,
    smeltCheckpoint(false),
  );
  assert.match(text, /等待：原料已全部烧完/);
  // 原料不重复投（没有 dest 0）；燃料补投了（有 dest 1）；退燃料后 inv:14 收回 coal×8
  const dests = bot.transferCalls.map((call) => call.destStart);
  assert.ok(!dests.includes(0), `不得重复投原料，实际 dests：${dests}`);
  assert.ok(dests.includes(1), `应补投燃料，实际 dests：${dests}`);
  assert.equal(bot.inventory.slots[14]?.count, 8);
  assert.equal(windows[0].slots[0], null);
});

test('furnace resume：loaded=false 且源槽与炉内都空时，停止并报告现场', async () => {
  const bot = furnaceBot();
  armFurnace(bot); // 炉内空、无烧炼模拟；源槽 inv:12/14 也空
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });
  const text = await prims.furnace!.resume!(
    { op: 'smelt', input: 'inv:12', fuel: 'inv:14', descriptions: '续做烧炼' },
    context().ctx,
    smeltCheckpoint(false),
  );
  assert.match(text, /续做停止：源槽 inv:12 已空，而 furnace:input 与 furnace:output 都是空的/);
  assert.match(text, /当前现场：furnace:input=空、furnace:fuel=空、furnace:output=空、inv:12=空、inv:14=空。/);
  // 停止回执指路 furnace read / moveItem，不再建议做不到的 Stop/续做
  assert.match(text, /furnace read/);
  assert.match(text, /moveItem/);
  // 停止即不再做任何修改：零转移，窗口关一次；观察记录刷新为当前现场
  assert.equal(bot.transferCalls.length, 0);
  assert.equal(bot.closedWindows.length, 1);
  assert.equal(observations.get(FURNACE_SCOPE, 'furnace:input'), null);
});

test('furnace resume：loaded=false 且源槽在抢占期间被换掉，停止报告，不把错误物品搬进炉', async () => {
  const bot = furnaceBot();
  // 抢占期间「反射」把 inv:12 的 iron_ore×3 换成了 diamond_sword：检查点期望 iron_ore。
  // 旧实现见源槽非空就搬——会把剑送进 furnace:input 烧掉。
  bot.inventory.slots[12] = makeSlotItem({ name: 'diamond_sword', count: 1, stackSize: 1 });
  bot.inventory.slots[14] = makeSlotItem({ name: 'coal', count: 8 });
  const windows = armFurnace(bot);
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });
  const text = await prims.furnace!.resume!(
    { op: 'smelt', input: 'inv:12', fuel: 'inv:14', descriptions: '续做烧炼' },
    context().ctx,
    smeltCheckpoint(false),
  );
  assert.match(text, /续做停止：源槽 inv:12 现在是 diamond_sword×1，与检查点期望的 iron_ore×3 不是同一种物品/);
  assert.match(
    text,
    /当前现场：furnace:input=空、furnace:fuel=空、furnace:output=空、inv:12=diamond_sword×1、inv:14=coal×8。/,
  );
  assert.match(text, /furnace read/);
  // 停止即不再做任何修改：零转移，剑没被搬进炉，窗口关一次
  assert.equal(bot.transferCalls.length, 0);
  assert.equal(windows[0].slots[0], null);
  assert.equal(bot.inventory.slots[12]?.name, 'diamond_sword');
  assert.equal(bot.closedWindows.length, 1);
  // 观察记录刷新为当前现场：模型下一步能直接据此行动
  assert.deepEqual(observations.get(INV_SCOPE_KEY, 'inv:12'), { name: 'diamond_sword', count: 1 });
});

test('furnace resume：loaded=false 且炉槽在抢占期间被换掉，停止且不重投', async () => {
  const bot = furnaceBot();
  bot.inventory.slots[12] = makeSlotItem({ name: 'iron_ore', count: 3 });
  bot.inventory.slots[14] = makeSlotItem({ name: 'coal', count: 8 });
  // furnace:input 里是 diamond_sword（抢占期间被换过）：不是检查点期望的 iron_ore，
  // 旧实现见炉槽非空就当"已投过"继续烧——会烧错误物品。
  const windows = armFurnace(bot, (win) => {
    win.slots[0] = makeSlotItem({ name: 'diamond_sword', count: 1, stackSize: 1 });
  });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });
  const text = await prims.furnace!.resume!(
    { op: 'smelt', input: 'inv:12', fuel: 'inv:14', descriptions: '续做烧炼' },
    context().ctx,
    smeltCheckpoint(false),
  );
  assert.match(text, /续做停止：furnace:input 现在是 diamond_sword×1，与检查点期望的 iron_ore×3 不是同一种物品/);
  // 零转移：错误物品没被取出，正确物品也没被补投
  assert.equal(bot.transferCalls.length, 0);
  assert.equal(windows[0].slots[0]?.name, 'diamond_sword');
  assert.equal(bot.inventory.slots[12]?.count, 3);
  assert.equal(bot.closedWindows.length, 1);
});

test('furnace resume：loaded=true 且炉槽在抢占期间被换掉，停止等待与路由', async () => {
  const bot = furnaceBot();
  // loaded=true：投料已完成。但 furnace:input 被换成 diamond_sword、output 已有产物——
  // 必须在身份核对处停止，不拿错误物品继续等待/路由/退燃料。
  const windows = armFurnace(bot, (win) => {
    win.slots[0] = makeSlotItem({ name: 'diamond_sword', count: 1, stackSize: 1 });
    win.slots[1] = makeSlotItem({ name: 'coal', count: 8 });
    win.slots[2] = makeSlotItem({ name: 'iron_ingot', count: 3 });
  });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });
  const text = await prims.furnace!.resume!(
    { op: 'smelt', input: 'inv:12', fuel: 'inv:14', descriptions: '续做烧炼' },
    context().ctx,
    smeltCheckpoint(true),
  );
  assert.match(text, /续做停止：furnace:input 现在是 diamond_sword×1，与检查点期望的 iron_ore×3 不是同一种物品/);
  // 不路由产物、不退燃料：零转移，产物留在炉内
  assert.equal(bot.transferCalls.length, 0);
  assert.equal(bot.inventory.slots[9], null);
  assert.equal(windows[0].slots[2]?.count, 3);
  assert.equal(bot.closedWindows.length, 1);
});

test('furnace resume：loaded=false 且炉槽原料数量被烧掉一部分（种类一致），视为已投继续', async () => {
  const bot = furnaceBot();
  // furnace:input 是 iron_ore×1（检查点期望 ×3，烧炼消耗了一部分）：种类一致就算已投过，
  // 不重投、不误停；燃料照常补投。
  armFurnace(
    bot,
    (win) => {
      win.slots[0] = makeSlotItem({ name: 'iron_ore', count: 1 });
    },
    { make: () => makeSlotItem({ name: 'iron_ingot', count: 1 }), delayMs: 100 },
  );
  bot.inventory.slots[14] = makeSlotItem({ name: 'coal', count: 8 });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations, timeoutMs: 5_000 });
  const text = await prims.furnace!.resume!(
    { op: 'smelt', input: 'inv:12', fuel: 'inv:14', descriptions: '续做烧炼' },
    context().ctx,
    smeltCheckpoint(false),
  );
  // 原料不重投（没有 dest 0）；燃料补投了（有 dest 1）
  const dests = bot.transferCalls.map((call) => call.destStart);
  assert.ok(!dests.includes(0), `不得重复投原料，实际 dests：${dests}`);
  assert.ok(dests.includes(1), `应补投燃料，实际 dests：${dests}`);
  assert.match(text, /等待：原料已全部烧完/);
  assert.match(text, /产物：iron_ingot×1 → inv:9/);
});

test('furnace resume：检查点维度与当前维度不符，停止（不同维度的同一坐标不是同一座熔炉）', async () => {
  const bot = furnaceBot({ dimension: 'minecraft:the_nether' });
  const observations = new ObservationStore();
  const prims = makePrimitives(bot, { observations });
  const text = await prims.furnace!.resume!(
    { op: 'smelt', input: 'inv:12', fuel: 'inv:14', descriptions: '续做烧炼' },
    context().ctx,
    smeltCheckpoint(false),
  );
  assert.match(text, /续做停止：动作发生在别的维度，检查点的熔炉坐标在这里不是同一座熔炉/);
  assert.match(text, /检查点维度 minecraft:overworld，当前维度 minecraft:the_nether/);
  // 维度不符在走回与开窗之前就停止：零转移、零开窗
  assert.equal(bot.transferCalls.length, 0);
  assert.equal(bot.closedWindows.length, 0);
});

test('furnace resume：自身坐标不可读时不当作已经站在熔炉旁', async () => {
  for (const position of [null, { x: Number.NaN, y: 64, z: 0 }] as const) {
    const bot = furnaceBot();
    (bot.entity as { position: unknown }).position = position;
    const observations = new ObservationStore();
    const prims = makePrimitives(bot, { observations });
    const text = await prims.furnace!.resume!(
      { op: 'smelt', input: 'inv:12', fuel: 'inv:14', descriptions: '续做烧炼' },
      context().ctx,
      smeltCheckpoint(true),
    );
    assert.match(text, /回不到熔炉：读不到自己的位置/);
    assert.equal(bot.closedWindows.length, 0, '不在未知位置上开炉');
  }
});

test('挖方块：先自动换上能收获的工具，再 dig', async () => {
  const events: string[] = [];
  const dirt = { name: 'dirt', type: 3, slot: 36 };
  const pick = { name: 'stone_pickaxe', type: 1, slot: 37 };
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    blockAt: () => ({
      name: 'iron_ore',
      position: { x: 1, y: 64, z: 0 },
      canHarvest: (type: number) => type === 1,
      diggable: true,
      hardness: 3,
    }),
    heldItem: dirt,
    inventory: { items: () => [dirt, pick], slots: [] },
    equip: async (item: any) => {
      events.push(`equip:${item.name}`);
      bot.heldItem = item;
    },
    lookAt: async () => {},
    dig: async () => {
      events.push('dig');
    },
    entities: {},
  });
  const prims = makePrimitives(bot);
  const text = await prims.mineBlock?.({ x: 1, y: 64, z: 0 }, context().ctx);
  assert.deepEqual(events, ['equip:stone_pickaxe', 'dig'], '必须先换工具再挖');
  assert.match(text ?? '', /挖掉了 iron_ore/);
  assert.equal(bot.heldItem?.name, 'stone_pickaxe');
});

test('挖方块：按方块 digTime 与剩余耐久选最合适的收获工具', async () => {
  // 两种都能收获：digTime 更短（效率更高）的优先，哪怕剩下耐久少。
  {
    const stone = { name: 'stone_pickaxe', type: 101, slot: 36, durabilityUsed: 120, maxDurability: 131 };
    const iron = { name: 'iron_pickaxe', type: 102, slot: 37, durabilityUsed: 200, maxDurability: 250 };
    const bot = baseBot({
      entity: { position: { x: 0, y: 64, z: 0 } },
      blockAt: () => ({
        name: 'stone',
        position: { x: 1, y: 64, z: 0 },
        boundingBox: 'block',
        harvestTools: { 101: true, 102: true },
        diggable: true,
        hardness: 1.5,
        digTime: (type: number) => (type === 101 ? 40 : 10),
      }),
      heldItem: stone,
      inventory: { items: () => [stone, iron], slots: [] },
      equip: async (item: any) => {
        bot.heldItem = item;
      },
      lookAt: async () => {},
      dig: async () => {},
    });
    const text = await makePrimitives(bot).mineBlock?.({ x: 1, y: 64, z: 0 }, context().ctx);
    assert.equal(bot.heldItem?.name, 'iron_pickaxe', 'digTime 更短的铁镐应被选中');
    assert.match(text ?? '', /挖掉了 stone/);
  }
  // 效率相同时不按剩余耐久乱换（不再用同速耐久 tie-break）。
  {
    const worn = { name: 'stone_pickaxe', type: 101, slot: 36, durabilityUsed: 130, maxDurability: 131 };
    const fresh = { name: 'iron_pickaxe', type: 102, slot: 37, durabilityUsed: 20, maxDurability: 250 };
    let equips = 0;
    const bot = baseBot({
      entity: { position: { x: 0, y: 64, z: 0 } },
      blockAt: () => ({
        name: 'stone',
        position: { x: 1, y: 64, z: 0 },
        boundingBox: 'block',
        harvestTools: { 101: true, 102: true },
        diggable: true,
        hardness: 1.5,
        digTime: () => 10,
      }),
      heldItem: worn,
      inventory: { items: () => [worn, fresh], slots: [] },
      equip: async (item: any) => {
        equips += 1;
        bot.heldItem = item;
      },
      lookAt: async () => {},
      dig: async () => {},
    });
    await makePrimitives(bot).mineBlock?.({ x: 1, y: 64, z: 0 }, context().ctx);
    assert.equal(equips, 0, '同速不换工具');
    assert.equal(bot.heldItem?.name, 'stone_pickaxe', '不能按剩余耐久把同速工具换掉');
  }
  // 无 digTime 时用注册表材料倍率比较采集效率。
  {
    const wood = { name: 'wooden_axe', type: 201, slot: 36 };
    const iron = { name: 'iron_axe', type: 202, slot: 37 };
    const bot = baseBot({
      registry: {
        itemsByName: {},
        blocksByName: {},
        materials: { 'mineable/axe': { 201: 2, 202: 6 } },
      },
      entity: { position: { x: 0, y: 64, z: 0 } },
      blockAt: () => ({
        name: 'oak_log',
        position: { x: 1, y: 64, z: 0 },
        boundingBox: 'block',
        material: 'mineable/axe',
        harvestTools: { 201: true, 202: true },
        diggable: true,
        hardness: 2,
      }),
      heldItem: wood,
      inventory: { items: () => [wood, iron], slots: [] },
      equip: async (item: any) => {
        bot.heldItem = item;
      },
      lookAt: async () => {},
      dig: async () => {},
    });
    await makePrimitives(bot).mineBlock?.({ x: 1, y: 64, z: 0 }, context().ctx);
    assert.equal(bot.heldItem?.name, 'iron_axe', '材料倍率高的铁斧应被选中');
  }
  // 同名同类型不同槽位但同速：不因剩余耐久换工具。
  {
    const worn = { name: 'stone_pickaxe', type: 101, slot: 36, durabilityUsed: 130, maxDurability: 131 };
    const fresh = { name: 'stone_pickaxe', type: 101, slot: 37, durabilityUsed: 0, maxDurability: 131 };
    let equips = 0;
    const bot = baseBot({
      entity: { position: { x: 0, y: 64, z: 0 } },
      blockAt: () => ({
        name: 'stone',
        position: { x: 1, y: 64, z: 0 },
        boundingBox: 'block',
        harvestTools: { 101: true },
        diggable: true,
        hardness: 1.5,
        digTime: () => 10,
      }),
      heldItem: worn,
      inventory: { items: () => [worn, fresh], slots: [] },
      equip: async (item: any) => {
        equips += 1;
        bot.heldItem = item;
      },
      lookAt: async () => {},
      dig: async () => {},
    });
    await makePrimitives(bot).mineBlock?.({ x: 1, y: 64, z: 0 }, context().ctx);
    assert.equal(equips, 0);
    assert.equal(bot.heldItem?.slot, 36, '同速不换槽位');
  }
});

test('挖方块：手采方块只在有已知效率工具时换手，不随便换成背包里的非工具方块', async () => {
  const dirt = { name: 'dirt', type: 3, slot: 36 };
  const shovel = { name: 'stone_shovel', type: 301, slot: 37 };
  const block = {
    name: 'dirt',
    position: { x: 1, y: 64, z: 0 },
    boundingBox: 'block',
    material: 'mineable/shovel',
    diggable: true,
    hardness: 0.5,
    canHarvest: () => true, // 手采方块：空手/任意类型都能收获
  };
  let equips = 0;
  const bot = baseBot({
    registry: { itemsByName: {}, blocksByName: {}, materials: { 'mineable/shovel': { 301: 4 } } },
    entity: { position: { x: 0, y: 64, z: 0 } },
    blockAt: () => block,
    heldItem: dirt,
    inventory: { items: () => [dirt, shovel], slots: [] },
    equip: async (item: any) => {
      equips += 1;
      bot.heldItem = item;
    },
    lookAt: async () => {},
    dig: async () => {},
  });
  await makePrimitives(bot).mineBlock?.({ x: 1, y: 64, z: 0 }, context().ctx);
  assert.equal(equips, 1);
  assert.equal(bot.heldItem?.name, 'stone_shovel');

  // 只有非工具方块时：保持手里原样，不把手里的 dirt 换成背包里另一块 dirt。
  let equips2 = 0;
  const dirt2 = { name: 'dirt', type: 3, slot: 37 };
  const bot2 = baseBot({
    registry: { itemsByName: {}, blocksByName: {}, materials: { 'mineable/shovel': { 301: 4 } } },
    entity: { position: { x: 0, y: 64, z: 0 } },
    blockAt: () => block,
    heldItem: dirt,
    inventory: { items: () => [dirt, dirt2, { name: 'cobblestone', type: 4, slot: 38 }], slots: [] },
    equip: async (item: any) => {
      equips2 += 1;
      bot2.heldItem = item;
    },
    lookAt: async () => {},
    dig: async () => {},
  });
  await makePrimitives(bot2).mineBlock?.({ x: 1, y: 64, z: 0 }, context().ctx);
  assert.equal(equips2, 0);
});

/** 真实 1.21.4 方块/物品环境：块是 prismarine-block 实例，物品带真实 id/组件。 */
function realHarvestEnv(blockName: string, options: { held?: any; items?: any[]; equipError?: string } = {}) {
  const require = createRequire(import.meta.url);
  const mcData = require('minecraft-data')('1.21.4');
  const Block = require('prismarine-block')('1.21.4');
  const targetBlock = Block.fromProperties(blockName, {}, 0);
  targetBlock.position = { x: 1, y: 64, z: 0 };
  const air = Block.fromProperties('air', {}, 0);
  const events: string[] = [];
  const bot: Record<string, any> = baseBot({
    registry: mcData,
    entity: { position: { x: 0.5, y: 64, z: 0.5 }, onGround: true },
    blockAt: (pos: any) => {
      if (pos != null && Math.floor(pos.x) === 1 && Math.floor(pos.y) === 64 && Math.floor(pos.z) === 0) {
        return targetBlock;
      }
      const block = Object.create(air) as any;
      block.position = {
        x: Math.floor(Number(pos?.x) || 0),
        y: Math.floor(Number(pos?.y) || 0),
        z: Math.floor(Number(pos?.z) || 0),
      };
      return block;
    },
    inventory: { items: () => options.items ?? [], slots: [] },
    heldItem: options.held ?? null,
    equip: async (item: any) => {
      events.push(`equip:${item.name}#${item.slot}`);
      if (options.equipError != null) throw new Error(options.equipError);
      bot.heldItem = item;
    },
    lookAt: async () => {},
    dig: async () => {
      events.push('dig');
    },
    entities: {},
  });
  return { bot, events, mcData };
}

test('挖方块（真实 1.21.4 数据）：dirt 手/镐同速不换，铲子更快才换', async () => {
  const require = createRequire(import.meta.url);
  const mcData = require('minecraft-data')('1.21.4');
  const item = (name: string, slot: number) => ({ name, type: mcData.itemsByName[name].id, slot });
  {
    const pick = item('stone_pickaxe', 36);
    const other = item('diamond_pickaxe', 37);
    const { bot, events } = realHarvestEnv('dirt', { held: pick, items: [pick, other] });
    const text = await makePrimitives(bot).mineBlock?.({ x: 1, y: 64, z: 0 }, context().ctx);
    assert.deepEqual(events, ['dig'], '镐对 dirt 同速不换');
    assert.equal(bot.heldItem?.name, 'stone_pickaxe');
    assert.match(text ?? '', /挖掉了 dirt/);
  }
  {
    const pick = item('stone_pickaxe', 37);
    const { bot, events } = realHarvestEnv('dirt', { held: null, items: [pick] });
    await makePrimitives(bot).mineBlock?.({ x: 1, y: 64, z: 0 }, context().ctx);
    assert.deepEqual(events, ['dig'], '空手与镐对 dirt 同速不换');
    assert.equal(bot.heldItem, null);
  }
  {
    const shovel = item('stone_shovel', 37);
    const { bot, events } = realHarvestEnv('dirt', { held: null, items: [shovel] });
    const text = await makePrimitives(bot).mineBlock?.({ x: 1, y: 64, z: 0 }, context().ctx);
    assert.deepEqual(events, ['equip:stone_shovel#37', 'dig']);
    assert.equal(bot.heldItem?.name, 'stone_shovel');
    assert.match(text ?? '', /挖掉了 dirt/);
  }
  {
    const pick = item('stone_pickaxe', 36);
    const shovel = item('stone_shovel', 37);
    const { bot, events } = realHarvestEnv('dirt', { held: pick, items: [pick, shovel] });
    await makePrimitives(bot).mineBlock?.({ x: 1, y: 64, z: 0 }, context().ctx);
    assert.deepEqual(events, ['equip:stone_shovel#37', 'dig']);
  }
});

test('挖方块（真实 1.21.4 数据）：iron_ore 不把钻石镐换成慢石镐，黑曜石按 harvestTools 选', async () => {
  const require = createRequire(import.meta.url);
  const mcData = require('minecraft-data')('1.21.4');
  const item = (name: string, slot: number) => ({ name, type: mcData.itemsByName[name].id, slot });
  {
    const diamond = item('diamond_pickaxe', 36);
    const stone = item('stone_pickaxe', 37);
    const { bot, events } = realHarvestEnv('iron_ore', { held: diamond, items: [diamond, stone] });
    await makePrimitives(bot).mineBlock?.({ x: 1, y: 64, z: 0 }, context().ctx);
    assert.deepEqual(events, ['dig'], '钻石镐不应被同表倍率误判成与石镐同速而换掉');
    assert.equal(bot.heldItem?.name, 'diamond_pickaxe');
  }
  {
    const stone = item('stone_pickaxe', 36);
    const diamond = item('diamond_pickaxe', 37);
    const { bot, events } = realHarvestEnv('iron_ore', { held: stone, items: [stone, diamond] });
    await makePrimitives(bot).mineBlock?.({ x: 1, y: 64, z: 0 }, context().ctx);
    assert.deepEqual(events, ['equip:diamond_pickaxe#37', 'dig'], '石镐应换成更快的钻石镐');
    assert.equal(bot.heldItem?.name, 'diamond_pickaxe');
  }
  {
    const diamond = item('diamond_pickaxe', 37);
    const { bot, events } = realHarvestEnv('obsidian', { held: null, items: [diamond] });
    await makePrimitives(bot).mineBlock?.({ x: 1, y: 64, z: 0 }, context().ctx);
    assert.deepEqual(events, ['equip:diamond_pickaxe#37', 'dig'], '空手不能收获黑曜石，应换钻石镐');
  }
});

test('挖方块（真实 1.21.4 数据）：效率附魔按真实组件计入采掘速度', async () => {
  const require = createRequire(import.meta.url);
  const mcData = require('minecraft-data')('1.21.4');
  const efficiencyId = mcData.enchantmentsByName.efficiency.id;
  const diamond = { name: 'diamond_pickaxe', type: mcData.itemsByName.diamond_pickaxe.id, slot: 36 };
  // 效率 V 石镐挖铁矿 (150ms) 比无附魔钻石镐 (600ms) 更快：真实附魔必须参与选择。
  const enchantedStone = {
    name: 'stone_pickaxe',
    type: mcData.itemsByName.stone_pickaxe.id,
    slot: 37,
    components: [
      { type: 'enchantments', data: { enchantments: [{ id: efficiencyId, level: 5 }], showInTooltip: true } },
    ],
  };
  const { bot, events } = realHarvestEnv('iron_ore', { held: diamond, items: [diamond, enchantedStone] });
  await makePrimitives(bot).mineBlock?.({ x: 1, y: 64, z: 0 }, context().ctx);
  assert.deepEqual(events, ['equip:stone_pickaxe#37', 'dig']);
  assert.equal(bot.heldItem?.slot, 37);
});

test('挖方块（真实 1.21.4 数据）：装备失败保留真实原因，不再误报没有工具', async () => {
  const require = createRequire(import.meta.url);
  const mcData = require('minecraft-data')('1.21.4');
  const pick = { name: 'stone_pickaxe', type: mcData.itemsByName.stone_pickaxe.id, slot: 37 };
  {
    const { bot, events } = realHarvestEnv('iron_ore', {
      held: null,
      items: [pick],
      equipError: 'server rejected equip',
    });
    const text = await makePrimitives(bot).mineBlock?.({ x: 1, y: 64, z: 0 }, context().ctx);
    assert.match(text ?? '', /尝试装备 stone_pickaxe 失败：server rejected equip/);
    assert.match(text ?? '', /未挖掘/);
    assert.doesNotMatch(text ?? '', /没有能收获|背包已自动搜索/);
    assert.equal(events.includes('dig'), false);
  }
  {
    const stone = { name: 'stone_pickaxe', type: mcData.itemsByName.stone_pickaxe.id, slot: 36 };
    const diamond = { name: 'diamond_pickaxe', type: mcData.itemsByName.diamond_pickaxe.id, slot: 37 };
    const { bot, events } = realHarvestEnv('iron_ore', {
      held: stone,
      items: [stone, diamond],
      equipError: 'equip failed',
    });
    const text = await makePrimitives(bot).mineBlock?.({ x: 1, y: 64, z: 0 }, context().ctx);
    assert.match(text ?? '', /尝试装备 diamond_pickaxe 失败：equip failed/);
    assert.match(text ?? '', /未挖掘/);
    assert.equal(events.includes('dig'), false);
  }
});

test('挖方块（真实 1.21.4 数据）：没有能收获的工具时拒绝裸挖', async () => {
  const { bot, events } = realHarvestEnv('iron_ore', { held: null, items: [] });
  const text = await makePrimitives(bot).mineBlock?.({ x: 1, y: 64, z: 0 }, context().ctx);
  assert.match(text ?? '', /没有能收获 iron_ore 的工具/);
  assert.deepEqual(events, []);
});

test('挖方块：没有能收获的工具时，要掉落就拒绝挖', async () => {
  let dug = false;
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    blockAt: () => ({
      name: 'iron_ore',
      position: { x: 1, y: 64, z: 0 },
      canHarvest: () => false,
      harvestTools: { 1: true },
      diggable: true,
      hardness: 3,
    }),
    heldItem: null,
    inventory: { items: () => [], slots: [] },
    lookAt: async () => {},
    dig: async () => {
      dug = true;
    },
    entities: {},
  });
  const prims = makePrimitives(bot);
  const text = await prims.mineBlock?.({ x: 1, y: 64, z: 0 }, context().ctx);
  assert.match(text ?? '', /没有能收获 iron_ore 的工具/);
  assert.equal(dug, false, '要掉落时不能裸挖');
});

test('挖方块：没有收获工具时，回执如实说背包已搜过，不派模型做工具做不了的活', async () => {
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    blockAt: () => ({
      name: 'iron_ore',
      position: { x: 1, y: 64, z: 0 },
      canHarvest: () => false,
      harvestTools: { 1: true },
      diggable: true,
      hardness: 3,
    }),
    heldItem: null,
    inventory: { items: () => [], slots: [] },
    lookAt: async () => {},
    dig: async () => {},
    entities: {},
  });
  const prims = makePrimitives(bot);
  const text = await prims.mineBlock?.({ x: 1, y: 64, z: 0 }, context().ctx);
  // ensureHarvestTool 已搜遍背包并尝试装备——"去背包换工具"是死胡同差遣，不许再说。
  assert.match(text ?? '', /背包已自动搜索/);
  assert.doesNotMatch(text ?? '', /去背包换工具/);
  assert.match(text ?? '', /force:true/);
});

test('挖方块：force 允许只求挖开', async () => {
  let dug = false;
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    blockAt: () => ({
      name: 'iron_ore',
      position: { x: 1, y: 64, z: 0 },
      canHarvest: () => false,
      harvestTools: { 1: true },
      diggable: true,
      hardness: 3,
    }),
    heldItem: null,
    inventory: { items: () => [], slots: [] },
    lookAt: async () => {},
    dig: async () => {
      dug = true;
    },
    entities: {},
  });
  const prims = makePrimitives(bot);
  const text = await prims.mineBlock?.({ x: 1, y: 64, z: 0, force: true }, context().ctx);
  assert.equal(dug, true);
  assert.match(text ?? '', /force/);
});

test('挖方块：不挖自己脚下的承重方块', async () => {
  let dug = false;
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    blockAt: () => ({
      name: 'stone',
      position: { x: 0, y: 63, z: 0 },
      boundingBox: 'block',
      diggable: true,
      hardness: 1.5,
    }),
    heldItem: null,
    inventory: { items: () => [], slots: [] },
    lookAt: async () => {},
    dig: async () => {
      dug = true;
    },
  });
  const prims = makePrimitives(bot);
  const text = await prims.mineBlock?.({ x: 0, y: 63, z: 0 }, context().ctx);
  assert.match(text ?? '', /脚下的承重方块/);
  assert.equal(dug, false);
});
test('挖方块：太远够不着就不挖', async () => {
  let dug = false;
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    blockAt: () => ({ name: 'stone', position: { x: 100, y: 64, z: 0 }, diggable: true, hardness: 1.5 }),
    dig: async () => {
      dug = true;
    },
    lookAt: async () => {},
  });
  const prims = makePrimitives(bot);
  const { ctx } = context();

  const text = await prims.mineBlock?.({ x: 100, y: 64, z: 0 }, ctx);
  assert.match(text ?? '', /太远够不着/);
  assert.equal(dug, false, '够不着就不该调用 dig');
});

test('收集：方块没真的消失就不算收到', async () => {
  const blocks = [{ name: 'iron_ore', position: { x: 1, y: 64, z: 0 } }];
  const bot = baseBot({
    findBlocks: (options: { count: number }) => blocks.map((block) => block.position).slice(0, options.count),
    blockAt: (pos: { x: number }) => {
      const block = blocks.find((candidate) => candidate.position.x === pos.x);
      return block == null ? null : { ...block, canHarvest: () => true, diggable: true, hardness: 1.5 };
    },
    dig: async () => {},
  });
  attachFakeBaritone(bot);
  const prims = makePrimitives(bot);
  const { ctx } = context();

  const text = await prims.collectBlock?.({ type: 'iron_ore', count: 1 }, ctx);
  assert.match(text ?? '', /一个也没挖到/);
  assert.doesNotMatch(text ?? '', /掉了 iron_ore/, '没挖到就不能说掉了');
});

test('收集：目标走不过去时回执说明一个也没挖到和走不过去的数量', async () => {
  const blocks = [
    { name: 'iron_ore', position: { x: 5, y: 64, z: 0 } },
    { name: 'iron_ore', position: { x: 6, y: 64, z: 0 } },
  ];
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    findBlocks: (options: { count: number }) => blocks.map((block) => block.position).slice(0, options.count),
    blockAt: (pos: { x: number }) => {
      const block = blocks.find((candidate) => candidate.position.x === pos.x);
      return block == null ? null : { ...block, canHarvest: () => true, diggable: true, hardness: 1.5 };
    },
    inventory: { items: () => [], slots: [] },
    dig: async () => {
      throw new Error('不该挖到');
    },
  });
  attachFakeBaritone(bot, { onGoal: failGoto() });
  const prims = makePrimitives(bot);
  const text = await prims.collectBlock?.({ type: 'iron_ore', count: 2 }, context().ctx);
  assert.match(text ?? '', /一个也没挖到/);
  assert.match(text ?? '', /累计 0\/2/);
  assert.match(text ?? '', /2 个目标走不过去/);
  assert.doesNotMatch(text ?? '', /寻路不可用/);
  assert.doesNotMatch(text ?? '', /掉了 iron_ore/);
});

test('采集失败回执区分寻路不可用与目标不可达', async () => {
  const positions = [
    { x: 5, y: 64, z: 0 },
    { x: 6, y: 64, z: 0 },
  ];
  const collectBot = () =>
    baseBot({
      entity: { position: { x: 0, y: 64, z: 0 } },
      findBlocks: (options: { count: number }) => positions.slice(0, options.count),
      blockAt: (pos: { x: number; y: number; z: number }) =>
        positions.some((p) => p.x === pos.x && p.y === pos.y && p.z === pos.z)
          ? { name: 'iron_ore', position: pos, canHarvest: () => true, diggable: true, hardness: 3 }
          : null,
      inventory: { items: () => [], slots: [] },
      dig: async () => {
        throw new Error('不该挖到');
      },
    });

  // 没有 baritone 插件：寻路不可用，不能算成目标走不过去。
  const noPathfinder = makePrimitives(collectBot());
  const noPathfinderText = await noPathfinder.collectBlock?.({ type: 'iron_ore', count: 2 }, context().ctx);
  assert.match(noPathfinderText ?? '', /寻路不可用/);
  assert.doesNotMatch(noPathfinderText ?? '', /走不过去/);

  // Navigator 配置应用失败粘滞不可用：同样如实报寻路不可用。
  const brokenBot = collectBot();
  const brokenFixture = attachFakeBaritone(brokenBot);
  brokenFixture.baritone.settings = () => {
    throw new Error('settings broke');
  };
  const brokenText = await makePrimitives(brokenBot).collectBlock?.({ type: 'iron_ore', count: 2 }, context().ctx);
  assert.match(brokenText ?? '', /寻路不可用/);
  assert.match(brokenText ?? '', /settings broke/);
  assert.doesNotMatch(brokenText ?? '', /走不过去/);

  // 其他真实寻路错误（引擎异常）保留原因逐个列出，不冒充走不过去或寻路不可用。
  const rejectedBot = collectBot();
  attachFakeBaritone(rejectedBot, {
    onGoal: () => {
      throw new Error('boom');
    },
  });
  const rejectedText = await makePrimitives(rejectedBot).collectBlock?.({ type: 'iron_ore', count: 2 }, context().ctx);
  assert.match(rejectedText ?? '', /2 个目标寻路失败/);
  assert.match(rejectedText ?? '', /寻路引擎异常：boom/);
  assert.doesNotMatch(rejectedText ?? '', /走不过去/);
  assert.doesNotMatch(rejectedText ?? '', /寻路不可用/);
});

test('收集：路上掉血中止并如实回报进度，不继续挖', async () => {
  const pos = { x: 5, y: 64, z: 0 };
  let dug = 0;
  const bot = baseBot({
    health: 20,
    entity: { position: { x: 0, y: 64, z: 0 } },
    findBlocks: (options: { count: number }) => [pos, { x: 6, y: 64, z: 0 }].slice(0, options.count),
    blockAt: (p: { x: number; y: number; z: number }) =>
      p.x === 5 || p.x === 6
        ? {
            name: 'iron_ore',
            position: { x: p.x, y: p.y, z: p.z },
            canHarvest: () => true,
            diggable: true,
            hardness: 3,
          }
        : null,
    inventory: { items: () => [], slots: [] },
    dig: async () => {
      dug += 1;
    },
  });
  const fixture = attachFakeBaritone(bot, { onGoal: () => {} });
  const prims = makePrimitives(bot);
  const pending = prims.collectBlock?.({ type: 'iron_ore', count: 2 }, context().ctx);
  await new Promise((resolve) => setTimeout(resolve, 10));
  bot.health = 17;
  const text = await pending;
  assert.match(text ?? '', /收集 iron_ore 失败：去 \(5, 64, 0\) 的路上掉血了（20 → 17）/);
  assert.match(text ?? '', /进度 0\/2/);
  assert.equal(dug, 0, '掉血中止后不再继续挖');
  assert.ok(fixture.pathingBehavior.forceCancelCalls >= 1);
});

test('合成：走向工作台时掉血立即停手并如实回报，不继续合成', async () => {
  let craftCalls = 0;
  const bot = baseBot({
    health: 20,
    entity: { position: { x: 0, y: 64, z: 0 } },
    registry: {
      itemsByName: { oak_planks: { id: 5 } },
      blocksByName: { crafting_table: { id: 58 } },
      items: { 5: { name: 'oak_planks' } },
    },
    inventory: { items: () => [], slots: [] },
    findBlock: (options: { maxDistance: number }) =>
      options.maxDistance >= 16 ? { name: 'crafting_table', position: { x: 10, y: 64, z: 0 } } : null,
    recipesFor: () => [],
    recipesAll: () => [],
    craft: async () => {
      craftCalls += 1;
    },
  });
  attachFakeBaritone(bot, { onGoal: () => {} });
  const prims = makePrimitives(bot);
  const pending = prims.craft?.({ item: 'oak_planks', count: 1 }, context().ctx);
  await new Promise((resolve) => setTimeout(resolve, 10));
  bot.health = 16;
  const text = await pending;
  assert.match(text ?? '', /中止合成 oak_planks：.*掉血/);
  assert.match(text ?? '', /20 → 16/);
  assert.equal(craftCalls, 0, '掉血后不得继续调用 bot.craft');
});

test('合成：寻路不可用时不降级继续，如实报寻路不可用', async () => {
  let craftCalls = 0;
  const bot = baseBot({
    health: 20,
    entity: { position: { x: 0, y: 64, z: 0 } },
    registry: {
      itemsByName: { oak_planks: { id: 5 } },
      blocksByName: { crafting_table: { id: 58 } },
      items: { 5: { name: 'oak_planks' } },
    },
    inventory: { items: () => [], slots: [] },
    findBlock: (options: { maxDistance: number }) =>
      options.maxDistance >= 16 ? { name: 'crafting_table', position: { x: 10, y: 64, z: 0 } } : null,
    recipesFor: () => [],
    recipesAll: () => [],
    craft: async () => {
      craftCalls += 1;
    },
  });
  const fixture = attachFakeBaritone(bot);
  fixture.baritone.settings = () => {
    throw new Error('settings broke');
  };
  const text = await makePrimitives(bot).craft?.({ item: 'oak_planks', count: 1 }, context().ctx);
  assert.match(text ?? '', /做不出 oak_planks/);
  assert.match(text ?? '', /寻路不可用/);
  assert.match(text ?? '', /settings broke/);
  assert.equal(craftCalls, 0);
});

test('合成：count 是产出个数，配方一次产 4 个就只合成 1 次', async () => {
  const times: number[] = [];
  const inventory: Array<{ name: string; count: number }> = [];
  const bot = baseBot({
    inventory: { items: () => inventory, slots: [] },
    findBlock: () => ({ name: 'crafting_table' }),
    recipesFor: () => [{ result: { count: 4 } }],
    craft: async (_recipe: unknown, count: number) => {
      times.push(count);
      inventory.push({ name: 'oak_planks', count: count * 4 });
    },
  });
  const prims = makePrimitives(bot);

  const text = await prims.craft?.({ item: 'oak_planks', count: 4 }, context().ctx);
  assert.match(text ?? '', /合成了 oak_planks×4/);
  const text2 = await prims.craft?.({ item: 'oak_planks', count: 6 }, context().ctx);
  assert.match(text2 ?? '', /合成了 oak_planks×8/);
  assert.deepEqual(times, [1, 1, 1], '4 个 = 1 次；6 个按每次 1 次分两次做，避免批量吞材料');
});

test('合成：中途一次没产出就停下并如实报告已产出多少', async () => {
  const calls: number[] = [];
  const inventory: Array<{ name: string; count: number }> = [];
  const bot = baseBot({
    inventory: { items: () => inventory, slots: [] },
    findBlock: () => ({ name: 'crafting_table' }),
    recipesFor: () => [{ result: { count: 1 } }],
    craft: async (_recipe: unknown, count: number) => {
      calls.push(count);
      if (calls.length === 1) inventory.push({ name: 'oak_planks', count });
    },
  });
  const prims = makePrimitives(bot);
  const text = await prims.craft?.({ item: 'oak_planks', count: 3 }, context().ctx);
  assert.equal(calls.length, 2, '第二次没产出就立刻停，不再继续吞材料');
  assert.match(text ?? '', /合成不完整：期望 oak_planks×3/);
  assert.match(text ?? '', /\+1/);
  assert.match(text ?? '', /第 2\/3 次/);
});

test('合成：材料不足时在消耗前拒绝，不调用 craft', async () => {
  let craftCalls = 0;
  const inventory = [{ name: 'oak_log', count: 1, slot: 36 }];
  const recipe = {
    delta: [
      { id: 1, count: -1 },
      { id: 2, count: 4 },
    ],
    result: { id: 2, count: 4 },
  };
  const bot = baseBot({
    registry: {
      items: { 1: { name: 'oak_log' }, 2: { name: 'oak_planks' } },
      itemsByName: { oak_log: { id: 1 }, oak_planks: { id: 2 } },
      blocksByName: {},
    },
    inventory: { items: () => inventory, slots: [] },
    findBlock: () => null,
    recipesAll: (id: number) => (id === 2 ? [recipe] : []),
    recipesFor: (id: number) => (id === 2 ? [recipe] : []),
    craft: async () => {
      craftCalls += 1;
    },
  });
  const prims = makePrimitives(bot);
  const text = await prims.craft?.({ item: 'oak_planks', count: 32 }, context().ctx);
  assert.equal(craftCalls, 0, '材料不够不能先消耗再报错');
  assert.match(text ?? '', /材料不够/);
  assert.match(text ?? '', /oak_log×7/);
});

test('合成：批量补中间材料按真实合成次数算，不按产出个数放大', async () => {
  const itemNames: Record<number, string> = { 1: 'oak_log', 2: 'oak_planks', 3: 'stick' };
  const items = Object.fromEntries(Object.entries(itemNames).map(([id, name]) => [Number(id), { name }]));
  const inventory: Array<{ name: string; count: number; slot: number }> = [{ name: 'oak_log', count: 2, slot: 36 }];
  const recipes: Record<number, any[]> = {
    2: [
      {
        delta: [
          { id: 1, count: -1 },
          { id: 2, count: 4 },
        ],
        result: { id: 2, count: 4 },
      },
    ],
    3: [
      {
        delta: [
          { id: 2, count: -2 },
          { id: 3, count: 4 },
        ],
        result: { id: 3, count: 4 },
      },
    ],
  };
  const craft = async (recipe: any, times: number): Promise<void> => {
    for (const delta of recipe.delta as Array<{ id: number; count: number }>) {
      const name = itemNames[delta.id]!;
      const entry = inventory.find((candidate) => candidate.name === name);
      if (entry == null) inventory.push({ name, count: delta.count * times, slot: 40 });
      else entry.count += delta.count * times;
    }
    for (let index = inventory.length - 1; index >= 0; index -= 1) {
      if (inventory[index]!.count <= 0) inventory.splice(index, 1);
    }
  };
  const countOf = (name: string): number =>
    inventory.filter((entry) => entry.name === name).reduce((sum, entry) => sum + entry.count, 0);
  const materialOk = (recipe: any): boolean =>
    (recipe.delta as Array<{ id: number; count: number }>).every(
      (delta) => countOf(itemNames[delta.id]!) + delta.count >= 0,
    );
  const bot = baseBot({
    registry: {
      items,
      itemsByName: { oak_log: { id: 1 }, oak_planks: { id: 2 }, stick: { id: 3 } },
      blocksByName: {},
    },
    inventory: { items: () => inventory, slots: [] },
    recipesAll: (id: number) => recipes[id] ?? [],
    recipesFor: (id: number) => (recipes[id] ?? []).filter(materialOk),
    craft,
    findBlock: () => null,
  });
  const prims = makePrimitives(bot);
  const text = await prims.craft?.({ item: 'stick', count: 8 }, context().ctx);
  assert.match(text ?? '', /合成了 stick×8/);
  assert.equal(countOf('oak_log'), 1, '只需 1 根原木做 4 木板；不能按 8 个产出放大成 4 根');
});

test('挖方块：取消真的停手', async () => {
  let stopped = false;
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    blockAt: () => ({
      name: 'stone',
      position: { x: 1, y: 64, z: 0 },
      canHarvest: () => true,
      diggable: true,
      hardness: 1.5,
    }),
    lookAt: async () => {},
    dig: () => new Promise(() => {}),
    stopDigging: () => {
      stopped = true;
    },
    heldItem: null,
  });
  const prims = makePrimitives(bot);
  const { ctx, aborter } = context();

  const pending = prims.mineBlock?.({ x: 1, y: 64, z: 0 }, ctx);
  await new Promise((resolve) => setTimeout(resolve, 5));
  aborter.abort();
  assert.match((await pending) ?? '', /被中断/);
  assert.equal(stopped, true, '取消时应该调用 stopDigging');
});

test('挖方块：超时也停手，不只是不再等', async () => {
  let stopped = false;
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    blockAt: () => ({
      name: 'stone',
      position: { x: 1, y: 64, z: 0 },
      canHarvest: () => true,
      diggable: true,
      hardness: 1.5,
    }),
    lookAt: async () => {},
    dig: () => new Promise(() => {}),
    stopDigging: () => {
      stopped = true;
    },
    heldItem: null,
  });
  const prims = makePrimitives(bot, { timeoutMs: 10 });
  const { ctx } = context();

  const text = await prims.mineBlock?.({ x: 1, y: 64, z: 0 }, ctx);
  assert.match(text ?? '', /还没挖开/);
  assert.equal(stopped, true, '超时必须 abort 底层操作');
});

test('攻击怪物：自写近战在攻击距离内 lookAt 后挥击，直到击杀', async () => {
  const swings: number[] = [];
  const looks: Array<{ x: number; y: number; z: number }> = [];
  const target: any = {
    id: 7,
    name: 'zombie',
    height: 1.95,
    isValid: true,
    health: 1,
    position: { x: 1, y: 64, z: 0 },
  };
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    entities: { 7: target },
    inventory: { items: () => [{ name: 'stone_sword', slot: 36 }], slots: [] },
    heldItem: { name: 'stone_sword', slot: 36 },
    lookAt: async (point: any) => {
      looks.push({ x: point.x, y: point.y, z: point.z });
    },
    attack: async (entity: any) => {
      swings.push(entity.id);
      target.health = 0;
    },
  });
  const fixture = attachFakeBaritone(bot);
  const prims = makePrimitives(bot);
  const text = await prims.attack?.({ entityId: 7 }, context().ctx);
  assert.equal(swings.length, 1, '在攻击距离内直接挥击');
  assert.equal(fixture.customGoalProcess.setGoalAndPathCalls.length, 0, '在攻击距离内不发起寻路');
  assert.equal(looks.length, 1, '挥击前必须 lookAt 目标');
  assert.equal(looks[0]?.x, 1);
  assert.ok(Math.abs((looks[0]?.y ?? 0) - (64 + 1.95)) < 1e-9, '看向目标位置 + 目标高度');
  assert.match(text ?? '', /打死了 zombie#7/);
  assert.doesNotMatch(text ?? '', /mineflayer-pvp/);
});

test('攻击玩家：目标在攻击距离外用 Navigator 追近后再打', async () => {
  let followGoal: any = null;
  const target: any = {
    id: 7,
    name: 'Steve',
    type: 'player',
    isValid: true,
    health: 1,
    position: { x: 10, y: 64, z: 0 },
  };
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    entities: { 7: target },
    inventory: { items: () => [{ name: 'iron_sword', slot: 36 }], slots: [] },
    heldItem: { name: 'iron_sword', slot: 36 },
    lookAt: async () => {},
    attack: async (entity: any) => {
      assert.equal(entity.id, 7);
      target.health = 0;
    },
  });
  const fixture = attachFakeBaritone(bot, {
    onGoal: (goal, f) => {
      followGoal = goal;
      bot.entity.position = { x: goal.x - 1, y: goal.y, z: goal.z };
      f.gameEventHandler.emitPathEvent(PathEvent.AT_GOAL);
    },
  });
  const prims = makePrimitives(bot);
  const text = await prims.attack?.({ entityId: 7 }, context().ctx);
  assert.ok(followGoal instanceof GoalNear);
  assert.deepEqual(followGoal.toJSON(), { type: 'GoalNear', x: 10, y: 64, z: 0, range: 2 });
  assert.match(text ?? '', /打死了 Steve#7/);
  assert.ok(fixture.pathingBehavior.forceCancelCalls >= 1, '结束后停掉追击移动');
});

test('placeBlock：两把自定义名称不同的同名 dirt 栈，只装备并放置指定槽位那格', async () => {
  const dirtA = makeSlotItem({ name: 'dirt', count: 5, customName: 'A' });
  const dirtB = makeSlotItem({ name: 'dirt', count: 3, customName: 'B' });
  let placeCalls = 0;
  const placedCells = new Set<string>();
  const bot = placeBot({
    blockAt: (pos: { x: number; y: number; z: number }) => {
      if (pos.x === 1 && pos.y === 64 && pos.z === 0) {
        return placedCells.has('1,64,0')
          ? { name: 'dirt', boundingBox: 'block', position: { ...pos } }
          : { name: 'air', boundingBox: 'empty', position: { ...pos } };
      }
      return pos.y === 63
        ? { name: 'stone', boundingBox: 'block', position: { ...pos } }
        : { name: 'air', boundingBox: 'empty', position: { ...pos } };
    },
    placeBlock: async () => {
      placeCalls += 1;
      placedCells.add('1,64,0');
      const held = bot.inventory.slots[36 + bot.quickBarSlot];
      if (held != null) held.count -= 1;
    },
    stopDigging: () => {},
  });
  bot.inventory.slots[12] = dirtA;
  bot.inventory.slots[13] = dirtB;
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });
  const { ctx, checkpoints } = context();
  const text = await prims.placeBlock(
    { slot: 'inv:13', type: 'dirt', x: 1, y: 64, z: 0, descriptions: '放 dirt' },
    ctx,
  );
  // 只有 inv:13 被使用：inv:12 的 A 栈原封未动（同一对象、数量不变、仍在原槽）
  assert.equal(bot.inventory.slots[12], dirtA);
  assert.equal(dirtA.count, 5);
  // inv:13 的 B 栈被装备到主手槽（原槽变空），放掉一格后数量减 1
  assert.equal(bot.inventory.slots[13], null);
  assert.equal(bot.inventory.slots[36], dirtB);
  assert.equal(dirtB.count, 2);
  assert.equal(placeCalls, 1);
  assert.match(text ?? '', /从 inv:13 在 \(1,64,0\) 放了 dirt/);
  assert.match(text ?? '', /回读 dirt/);
  // 检查点：slot/handSlot/hand 完整身份（装备后主手槽 = 36+quickBarSlot；customName 参与比对）
  assert.deepEqual(checkpoints, [
    { slot: 'inv:13', handSlot: 'inv:36', hand: { name: 'dirt', count: 3, customName: 'B' } },
  ]);
  // 成功后观察刷新：后续模型操作能按新内容通过守卫
  assert.deepEqual(observations.get(INV_SCOPE_KEY, 'inv:36'), { name: 'dirt', count: 2, customName: 'B' });
  assert.equal(observations.get(INV_SCOPE_KEY, 'inv:13'), null);
  assert.deepEqual(observations.get(INV_SCOPE_KEY, 'inv:12'), { name: 'dirt', count: 5, customName: 'A' });
});

test('placeBlock：type 与槽位物品不一致时拒绝，且不调用 equip/placeBlock', async () => {
  let placeCalls = 0;
  const bot = placeBot({
    blockAt: (pos: { x: number; y: number; z: number }) =>
      pos.y === 63
        ? { name: 'stone', boundingBox: 'block', position: { ...pos } }
        : { name: 'air', boundingBox: 'empty', position: { ...pos } },
    placeBlock: async () => {
      placeCalls += 1;
    },
  });
  bot.inventory.slots[13] = makeSlotItem({ name: 'dirt', count: 3 });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });
  const text = await prims.placeBlock(
    { slot: 'inv:13', type: 'cobblestone', x: 1, y: 64, z: 0, descriptions: '放石头' },
    context().ctx,
  );
  assert.match(text ?? '', /槽位 inv:13 是 dirt，不是 cobblestone/);
  assert.equal(bot.equipCalls, 0);
  assert.equal(placeCalls, 0);
  assert.equal(bot.inventory.slots[13]?.count, 3);
});

test('placeBlock：未观察或观察后槽位变化拒绝，且不修改', async () => {
  let placeCalls = 0;
  const bot = placeBot({
    blockAt: (pos: { x: number; y: number; z: number }) =>
      pos.y === 63
        ? { name: 'stone', boundingBox: 'block', position: { ...pos } }
        : { name: 'air', boundingBox: 'empty', position: { ...pos } },
    placeBlock: async () => {
      placeCalls += 1;
    },
  });
  bot.inventory.slots[13] = makeSlotItem({ name: 'dirt', count: 5 });
  const observations = new ObservationStore();
  const prims = makePrimitives(bot, { observations });
  const { ctx, checkpoints } = context();
  // 未观察：拒绝并提示先看快照
  const unobserved = await prims.placeBlock(
    { slot: 'inv:13', type: 'dirt', x: 1, y: 64, z: 0, descriptions: '放 dirt' },
    ctx,
  );
  assert.match(unobserved ?? '', /还没有观察过 inv:13/);
  // 记录观察后槽位内容被改掉（模拟反射换手）：守卫报「已变化」
  recordPlayerObservations(bot, observations);
  bot.inventory.slots[13] = makeSlotItem({ name: 'cobblestone', count: 3 });
  const stale = await prims.placeBlock(
    { slot: 'inv:13', type: 'dirt', x: 1, y: 64, z: 0, descriptions: '放 dirt' },
    ctx,
  );
  assert.match(stale ?? '', /槽位 inv:13 已变化：上次看到 dirt×5，现在是 cobblestone×3/);
  // 全部在第一次修改之前拒绝：零装备、零放置、零检查点
  assert.equal(bot.equipCalls, 0);
  assert.equal(placeCalls, 0);
  assert.equal(checkpoints.length, 0);
});

test('placeBlock/placeHere：容器与熔炉槽位引用明确拒绝，不映射到背包槽位', async () => {
  // placeBlock 先做世界检查再校验槽位引用：目标格给空气，让拒绝落在槽位引用上。
  const bot = placeBot({
    blockAt: (pos: { x: number; y: number; z: number }) => ({
      name: 'air',
      boundingBox: 'empty',
      position: { ...pos },
    }),
  });
  const prims = makePrimitives(bot);
  const ctx = context().ctx;
  const cases: Array<[Primitive, Record<string, unknown>, RegExp]> = [
    [
      prims.placeBlock!,
      { slot: 'container:3', type: 'dirt', x: 1, y: 64, z: 0, descriptions: '容器槽' },
      /只能从玩家背包槽位取物品（inv:5–inv:45），收到 container:3/,
    ],
    [
      prims.placeBlock!,
      { slot: 'furnace:input', type: 'dirt', x: 1, y: 64, z: 0, descriptions: '熔炉槽' },
      /只能从玩家背包槽位取物品（inv:5–inv:45），收到 furnace:input/,
    ],
    [
      prims.placeBlock!,
      { slot: 'inv:4', type: 'dirt', x: 1, y: 64, z: 0, descriptions: '越界' },
      /inv 槽位地址必须在 5–45 范围内/,
    ],
    [
      prims.placeHere!,
      { slot: 'container:0', type: 'dirt', descriptions: '容器槽' },
      /只能从玩家背包槽位取物品（inv:5–inv:45），收到 container:0/,
    ],
    [prims.placeHere!, { slot: 'dirt', type: 'dirt', descriptions: '无前缀' }, /槽位地址格式不对/],
  ];
  for (const [prim, args, pattern] of cases) {
    const text = (await prim(args, ctx)) ?? '';
    assert.match(text, pattern, `回执应匹配 ${pattern}，实际：${text}`);
  }
  assert.equal(bot.equipCalls, 0);
});

test('placeBlock/placeHere schema：slot 为必填字符串地址，缺 slot 与旧整数 slot 被拒绝', () => {
  const placeBlock = TOOL_BY_NAME.get('placeBlock');
  const placeHere = TOOL_BY_NAME.get('placeHere');
  assert.ok(placeBlock != null);
  assert.ok(placeHere != null);
  // 缺必填 slot：拒绝
  const noSlot = checkArgs(placeBlock, { type: 'dirt', x: 1, y: 64, z: 0, descriptions: '测试' });
  assert.equal(noSlot.ok, false);
  const noSlotIssues = noSlot.ok === false ? noSlot.issues : [];
  assert.ok(noSlotIssues.some((issue) => issue.path === 'slot' && issue.message === '缺少必填参数'));
  // 旧的整数槽位号不再被接受
  const numeric = checkArgs(placeBlock, { slot: 13, type: 'dirt', x: 1, y: 64, z: 0, descriptions: '测试' });
  assert.equal(numeric.ok, false);
  const numericIssues = numeric.ok === false ? numeric.issues : [];
  assert.ok(numericIssues.some((issue) => issue.path === 'slot' && issue.message === '要 string，给的是 number'));
  // 新形态放行：placeBlock 必填 slot/type/x/y/z；placeHere 的 count 可选
  assert.ok(
    checkArgs(placeBlock, { slot: 'inv:13', type: 'dirt', x: 1, y: 64, z: 0, descriptions: '测试' }).ok === true,
  );
  assert.ok(checkArgs(placeHere, { slot: 'inv:13', type: 'dirt', descriptions: '测试' }).ok === true);
  assert.ok(checkArgs(placeHere, { slot: 'inv:13', type: 'dirt', count: 3, descriptions: '测试' }).ok === true);
  const hereNoSlot = checkArgs(placeHere, { type: 'dirt', descriptions: '测试' });
  assert.equal(hereNoSlot.ok, false);
});

test('placeBlock resume：目标已经放好，回执是续做确认而不是失败', async () => {
  let placeCalls = 0;
  const bot = placeBot({
    blockAt: (pos: { x: number; y: number; z: number }) => ({
      name: 'dirt',
      boundingBox: 'block',
      position: { ...pos },
    }),
    placeBlock: async () => {
      placeCalls += 1;
    },
  });
  const prims = makePrimitives(bot);
  const text = await prims.placeBlock!.resume!(
    { slot: 'inv:13', type: 'dirt', x: 1, y: 64, z: 0, descriptions: '续做放置' },
    context().ctx,
    { slot: 'inv:13', handSlot: 'inv:36', hand: { name: 'dirt', count: 3 } },
  );
  assert.match(text ?? '', /续做确认/);
  assert.match(text ?? '', /已经是 dirt/);
  assert.equal(bot.equipCalls, 0);
  assert.equal(placeCalls, 0);
});

test('placeBlock resume：目标未放且手槽内容与检查点不符时停止并报告', async () => {
  let placeCalls = 0;
  const bot = placeBot({
    blockAt: (pos: { x: number; y: number; z: number }) =>
      pos.y === 63
        ? { name: 'stone', boundingBox: 'block', position: { ...pos } }
        : { name: 'air', boundingBox: 'empty', position: { ...pos } },
    placeBlock: async () => {
      placeCalls += 1;
    },
  });
  // 检查点期望主手 dirt×3，实际只剩 dirt×2（模拟被反射消耗）
  bot.inventory.slots[36] = makeSlotItem({ name: 'dirt', count: 2 });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });
  const text = await prims.placeBlock!.resume!(
    { slot: 'inv:13', type: 'dirt', x: 1, y: 64, z: 0, descriptions: '续做放置' },
    context().ctx,
    { slot: 'inv:13', handSlot: 'inv:36', hand: { name: 'dirt', count: 3 } },
  );
  assert.match(text ?? '', /续做停止：主手槽 inv:36 与检查点期望不符/);
  assert.match(text ?? '', /检查点期望 dirt×3；当前主手 dirt×2/);
  assert.match(text ?? '', /目标 \(1,64,0\) 现在是 air，还没放上 dirt/);
  assert.equal(bot.equipCalls, 0);
  assert.equal(placeCalls, 0);
});

test('placeBlock resume：手槽与检查点一致时继续放置并刷新观察', async () => {
  const dirt = makeSlotItem({ name: 'dirt', count: 3 });
  let placeCalls = 0;
  const placedCells = new Set<string>();
  const bot = placeBot({
    blockAt: placeWorld(placedCells),
    placeBlock: async (ref: { position: { x: number; y: number; z: number } }) => {
      placeCalls += 1;
      placedCells.add(`${ref.position.x},${ref.position.y + 1},${ref.position.z}`);
      dirt.count -= 1;
    },
    stopDigging: () => {},
  });
  // 抢占前装备已完成：stack 在主手槽 inv:36
  bot.inventory.slots[36] = dirt;
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });
  const { ctx, checkpoints } = context();
  const text = await prims.placeBlock!.resume!(
    { slot: 'inv:13', type: 'dirt', x: 1, y: 64, z: 0, descriptions: '续做放置' },
    ctx,
    { slot: 'inv:13', handSlot: 'inv:36', hand: { name: 'dirt', count: 3 } },
  );
  assert.equal(placeCalls, 1);
  assert.match(text ?? '', /从 inv:13 在 \(1,64,0\) 放了 dirt/);
  assert.match(text ?? '', /回读 dirt/);
  assert.equal(dirt.count, 2);
  // 续做不重写初始检查点（检查点是编排层的基准）
  assert.equal(checkpoints.length, 0);
  // 观察刷新为当前内容
  assert.deepEqual(observations.get(INV_SCOPE_KEY, 'inv:36'), { name: 'dirt', count: 2 });
});

test('placeBlock：目标已经是同一方块时不说“不能再放”', async () => {
  const bot = placeBot({
    blockAt: (pos: { x: number; y: number; z: number }) => ({
      name: 'dirt',
      boundingBox: 'block',
      position: { ...pos },
    }),
  });
  const prims = makePrimitives(bot);
  const text = await prims.placeBlock(
    { slot: 'inv:13', type: 'dirt', x: 1, y: 64, z: 0, descriptions: '放 dirt' },
    context().ctx,
  );
  assert.match(text ?? '', /已经是 dirt，不用再放/);
  assert.doesNotMatch(text ?? '', /不能再放/);
  // 目标已达成：不装备、不放置、不写检查点
  assert.equal(bot.equipCalls, 0);
});

test('mineBlock：自己已经泡在水里不算“挖开导致接触”，不因此拒绝', async () => {
  const stone = {
    name: 'stone',
    boundingBox: 'block',
    position: { x: 1, y: 64, z: 0 },
    canHarvest: () => true,
    diggable: true,
    hardness: 1.5,
  };
  const bot = baseBot({
    entity: { position: { x: 0.5, y: 64, z: 0.5 } },
    blockAt: (pos: any) => {
      const x = Math.floor(pos.x);
      const y = Math.floor(pos.y);
      const z = Math.floor(pos.z);
      if (x === 1 && y === 64 && z === 0) return stone;
      if (x === 0 && y === 64 && z === 0) return { name: 'water', boundingBox: 'empty' }; // Bot 脚下本来就泡着
      if (y <= 63) return { name: 'stone', boundingBox: 'block' };
      return { name: 'air', boundingBox: 'empty' };
    },
  });
  const prims = makePrimitives(bot);
  const { ctx } = context();
  const text = await prims.mineBlock?.({ x: 1, y: 64, z: 0 }, ctx);
  assert.doesNotMatch(text ?? '', /流到你/);
  // 没有被液体保护挡住：要么挖了，要么是别的失败原因。
  assert.match(text ?? '', /挖掉了|没挖动|没有能收获/);
});

test('mineBlock：挖开会把水引到头上时拒绝', async () => {
  const stone = { name: 'stone', boundingBox: 'block', position: { x: 0, y: 66, z: 0 }, diggable: true, hardness: 1.5 };
  const bot = baseBot({
    entity: { position: { x: 0.5, y: 64, z: 0.5 } },
    blockAt: (pos: any) => {
      const x = Math.floor(pos.x);
      const y = Math.floor(pos.y);
      const z = Math.floor(pos.z);
      if (x === 0 && y === 66 && z === 0) return stone; // 目标
      if (x === 0 && y === 67 && z === 0) return { name: 'water', boundingBox: 'empty' }; // 上方水源
      if (y <= 63) return { name: 'stone', boundingBox: 'block' }; // 地面
      return { name: 'air', boundingBox: 'empty' };
    },
  });
  const prims = makePrimitives(bot);
  const { ctx } = context();
  const text = await prims.mineBlock?.({ x: 0, y: 66, z: 0 }, ctx);
  assert.match(text ?? '', /水会流到你头上/);
  assert.match(text ?? '', /会被淹/);
});

test('mineBlock：挖开会把岩浆引到脚下时拒绝', async () => {
  const stone = { name: 'stone', boundingBox: 'block', position: { x: 1, y: 64, z: 0 }, diggable: true, hardness: 1.5 };
  const bot = baseBot({
    entity: { position: { x: 0.5, y: 64, z: 0.5 } },
    blockAt: (pos: any) => {
      const x = Math.floor(pos.x);
      const y = Math.floor(pos.y);
      const z = Math.floor(pos.z);
      if (x === 1 && y === 64 && z === 0) return stone; // 目标
      if (x === 2 && y === 64 && z === 0) return { name: 'lava', boundingBox: 'empty' }; // 侧面岩浆
      if (y <= 63) return { name: 'stone', boundingBox: 'block' }; // 地面
      return { name: 'air', boundingBox: 'empty' };
    },
  });
  const prims = makePrimitives(bot);
  const { ctx } = context();
  const text = await prims.mineBlock?.({ x: 1, y: 64, z: 0 }, ctx);
  assert.match(text ?? '', /岩浆会流到你脚下/);
  assert.match(text ?? '', /会烧死/);
});

test('mineBlock：水/岩浆直接拒绝，force 也不放行', async () => {
  const water = { name: 'water', boundingBox: 'empty', position: { x: 1, y: 64, z: 0 } };
  const bot = baseBot({
    entity: { position: { x: 0.5, y: 64, z: 0.5 } },
    blockAt: () => water,
  });
  const prims = makePrimitives(bot);
  const { ctx } = context();
  const text = await prims.mineBlock?.({ x: 1, y: 64, z: 0, force: true }, ctx);
  assert.match(text ?? '', /液体，挖不了/);
  assert.doesNotMatch(text ?? '', /挖掉了/);
});

test('mineBlock：基岩等不可破坏方块直接拒绝', async () => {
  const bedrock = { name: 'bedrock', boundingBox: 'block', diggable: false, position: { x: 1, y: 64, z: 0 } };
  const bot = baseBot({
    entity: { position: { x: 0.5, y: 64, z: 0.5 } },
    blockAt: () => bedrock,
  });
  const prims = makePrimitives(bot);
  const { ctx } = context();
  const text = await prims.mineBlock?.({ x: 1, y: 64, z: 0 }, ctx);
  assert.match(text ?? '', /不可破坏/);
});

test('收集：全是液体时直接说挖不动，不发起 dig', async () => {
  let dug = 0;
  const blocks = [{ name: 'water', position: { x: 1, y: 64, z: 0 }, boundingBox: 'empty' }];
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    registry: { itemsByName: {}, blocksByName: { water: { id: 9 } } },
    findBlocks: (options: { count: number }) => blocks.map((block) => block.position).slice(0, options.count),
    blockAt: (pos: { x: number }) => blocks.find((block) => block.position.x === pos.x) ?? null,
    inventory: { items: () => [], slots: [] },
    dig: async () => {
      dug += 1;
    },
  });
  const prims = makePrimitives(bot);
  const { ctx } = context();
  const text = await prims.collectBlock?.({ type: 'water', count: 1 }, ctx);
  assert.match(text ?? '', /都挖不动/);
  assert.equal(dug, 0, '液体不应该发起 dig');
});

test('mineBlock：续做时目标已是空气，回执是确认而不是失败', async () => {
  const bot = baseBot({ blockAt: () => ({ name: 'air', boundingBox: 'empty' }) });
  const prims = makePrimitives(bot);
  const { ctx } = context();
  const text = await prims.mineBlock?.resume?.({ x: 1, y: 64, z: 0 }, ctx, { x: 1, y: 64, z: 0 });
  assert.match(text ?? '', /续做确认/);
  assert.match(text ?? '', /已经是空气/);
});

test('attack：续做时目标看不到，如实说无法确认是否死亡而不是冒充已死', async () => {
  const bot = baseBot({ entities: {} });
  const prims = makePrimitives(bot);
  const { ctx } = context();
  const text = await prims.attack?.resume?.({ entityId: 7 }, ctx, null);
  assert.match(text ?? '', /看不到目标 #7/);
  assert.match(text ?? '', /无法确认是否死亡/);
  assert.doesNotMatch(text ?? '', /续做确认|可能已经死了|打死了/);
});

/** 垫脚世界的跳起/落地/放置桩：跳起升高 1.25，放置后站上 ref 上方两格，主手 stack 减 1。 */
function armJumpWorld(
  bot: Record<string, any>,
  entity: { position: { x: number; y: number; z: number }; onGround: boolean; velocity: { y: number } },
  placedCells: Set<string>,
  onPlace: () => void,
): void {
  bot.setControlState = (state: string, on: boolean) => {
    if (state !== 'jump' || !on) return;
    entity.onGround = false;
    entity.position.y += 1.25;
    entity.velocity.y = 0;
  };
  bot.placeBlock = async (ref: { position: { x: number; y: number; z: number } }) => {
    onPlace();
    placedCells.add(`${Math.floor(ref.position.x)},${Math.floor(ref.position.y) + 1},${Math.floor(ref.position.z)}`);
    entity.onGround = true;
    entity.position.y = Math.floor(ref.position.y) + 2;
    const handSlot = 36 + Number(bot.quickBarSlot);
    const held = bot.inventory.slots[handSlot];
    if (held != null) {
      held.count -= 1;
      if (held.count <= 0) bot.inventory.slots[handSlot] = null;
    }
  };
  bot.stopDigging = () => {};
}

test('placeHere：跳起来在脚下垫方块，回执与实际槽位减少一致', async () => {
  const entity: any = { position: { x: 0.5, y: 64, z: 0.5 }, onGround: true, velocity: { y: 0 } };
  const placedCells = new Set<string>();
  let placeCalls = 0;
  const dirt = makeSlotItem({ name: 'dirt', count: 4 });
  const bot = placeBot({ entity, blockAt: placeWorld(placedCells) });
  armJumpWorld(bot, entity, placedCells, () => {
    placeCalls += 1;
  });
  bot.inventory.slots[13] = dirt;
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });
  const { ctx, checkpoints } = context();
  const text = await prims.placeHere({ slot: 'inv:13', type: 'dirt', count: 2, descriptions: '垫高 2 格' }, ctx);
  assert.equal(placeCalls, 2);
  assert.match(text ?? '', /跳起来垫了 2 格（dirt），inv:36 现在 dirt×2/);
  // 回执的剩余与实际槽位减少一致：4-2=2，源槽已空
  assert.equal(dirt.count, 2);
  assert.equal(bot.inventory.slots[13], null);
  assert.equal(bot.inventory.slots[36]?.count, 2);
  // 检查点：初始 cells 空/hand 完整身份，每步成功后追加已垫格子、hand 数量递减
  assert.deepEqual(checkpoints, [
    { cells: [], handSlot: 'inv:36', hand: { name: 'dirt', count: 4 } },
    { cells: [{ x: 0, y: 64, z: 0 }], handSlot: 'inv:36', hand: { name: 'dirt', count: 3 } },
    {
      cells: [
        { x: 0, y: 64, z: 0 },
        { x: 0, y: 65, z: 0 },
      ],
      handSlot: 'inv:36',
      hand: { name: 'dirt', count: 2 },
    },
  ]);
  // 观察刷新：主手槽剩余与源槽变空
  assert.deepEqual(observations.get(INV_SCOPE_KEY, 'inv:36'), { name: 'dirt', count: 2 });
  assert.equal(observations.get(INV_SCOPE_KEY, 'inv:13'), null);
});

test('跳跃辅助：竖直速度未知不当零', async () => {
  const entity: any = { position: { x: 0.5, y: 64, z: 0.5 }, onGround: true, velocity: { y: 0 } };
  const placedCells = new Set<string>();
  let placeCalls = 0;
  const dirt = makeSlotItem({ name: 'dirt', count: 2 });
  const bot = placeBot({ entity, blockAt: placeWorld(placedCells) });
  armJumpWorld(bot, entity, placedCells, () => {
    placeCalls += 1;
  });
  const arm = bot.setControlState;
  bot.setControlState = (state: string, on: boolean) => {
    arm(state, on);
    if (state === 'jump' && on) delete entity.velocity; // 起跳后竖直速度读不到
  };
  bot.inventory.slots[13] = dirt;
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20);
  const ctx: ActionContext = { signal: controller.signal, checkpoint: () => {} };
  try {
    const text = await prims.placeHere({ slot: 'inv:13', type: 'dirt', count: 1, descriptions: '垫高 1 格' }, ctx);
    assert.equal(placeCalls, 0, '速度未知不能当成 0 来满足跳顶判据');
    assert.match(text ?? '', /没跳起来/);
  } finally {
    clearTimeout(timer);
  }
});

test('placeHere：count 超槽位数量/超上限/非正整数都在执行前报错，不装备不放置', async () => {
  let placeCalls = 0;
  const bot = placeBot({ placeBlock: async () => void (placeCalls += 1) });
  bot.inventory.slots[13] = makeSlotItem({ name: 'dirt', count: 2 });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });
  const { ctx, checkpoints } = context();
  const tooMany = await prims.placeHere({ slot: 'inv:13', type: 'dirt', count: 5, descriptions: '垫高 5 格' }, ctx);
  assert.match(tooMany ?? '', /槽位 inv:13 只有 2 个，最多垫 2 格/);
  for (const bad of [0, -1, 1.5]) {
    const message =
      (await prims.placeHere({ slot: 'inv:13', type: 'dirt', count: bad, descriptions: '垫高' }, ctx)) ?? '';
    assert.match(message, /count 必须是正整数/, `count=${bad} 应被拒绝`);
  }
  const overEight = await prims.placeHere({ slot: 'inv:13', type: 'dirt', count: 9, descriptions: '垫高 9 格' }, ctx);
  assert.match(overEight ?? '', /垫高一次最多 8 格，收到 9/);
  // 全部在执行之前拒绝：零装备、零放置、零检查点
  assert.equal(bot.equipCalls, 0);
  assert.equal(placeCalls, 0);
  assert.equal(checkpoints.length, 0);
});

test('placeHere：首格环境失败（没落地/头顶被挡/脚下无实心参照）在装备之前判定，零修改', async () => {
  const cases: Array<{
    entity: Record<string, any>;
    blockAt: (pos: { x: number; y: number; z: number }) => Record<string, unknown>;
    pattern: RegExp;
  }> = [
    {
      // 没落地：onGround 始终 false（waitFor 超时后如实报告）
      entity: { position: { x: 0.5, y: 64, z: 0.5 }, onGround: false, velocity: { y: 0 } },
      blockAt: (pos) => ({ name: 'air', boundingBox: 'empty', position: { ...pos } }),
      pattern: /人没站在地上，垫不了/,
    },
    {
      // 头顶被挡：头顶第一格就是石头
      entity: { position: { x: 0.5, y: 64, z: 0.5 }, onGround: true, velocity: { y: 0 } },
      blockAt: (pos) =>
        pos.y === 65
          ? { name: 'stone', boundingBox: 'block', position: { ...pos } }
          : { name: 'air', boundingBox: 'empty', position: { ...pos } },
      pattern: /头顶被挡，跳不起来/,
    },
    {
      // 脚下无实心参照：全空气
      entity: { position: { x: 0.5, y: 64, z: 0.5 }, onGround: true, velocity: { y: 0 } },
      blockAt: (pos) => ({ name: 'air', boundingBox: 'empty', position: { ...pos } }),
      pattern: /脚下不是实心方块，垫不了/,
    },
  ];
  for (const scenario of cases) {
    let placeCalls = 0;
    const bot = placeBot({
      entity: scenario.entity,
      blockAt: scenario.blockAt,
      placeBlock: async () => void (placeCalls += 1),
    });
    bot.inventory.slots[13] = makeSlotItem({ name: 'dirt', count: 4 });
    const observations = new ObservationStore();
    recordPlayerObservations(bot, observations);
    const prims = makePrimitives(bot, { observations });
    const { ctx, checkpoints } = context();
    const text = (await prims.placeHere({ slot: 'inv:13', type: 'dirt', count: 1, descriptions: '垫高' }, ctx)) ?? '';
    assert.match(text, scenario.pattern, `回执应匹配 ${scenario.pattern}，实际：${text}`);
    // 环境失败在第一次修改之前判定：零装备、零放置、stack 留在源槽、手槽未动、零检查点
    assert.equal(bot.equipCalls, 0);
    assert.equal(placeCalls, 0);
    assert.equal(bot.inventory.slots[13]?.count, 4);
    assert.equal(bot.inventory.slots[36], null);
    assert.equal(checkpoints.length, 0);
  }
});

test('placeHere resume：已垫 2/4 格后从检查点继续完成剩余 2 格，不重放前 2 格', async () => {
  const entity: any = { position: { x: 0.5, y: 66, z: 0.5 }, onGround: true, velocity: { y: 0 } };
  // 前 2 格已垫好：(0,64,0)、(0,65,0) 是 dirt；手槽剩 2 个
  const placedCells = new Set(['0,64,0', '0,65,0']);
  let placeCalls = 0;
  const remaining = makeSlotItem({ name: 'dirt', count: 2 });
  const bot = placeBot({ entity, blockAt: placeWorld(placedCells) });
  armJumpWorld(bot, entity, placedCells, () => {
    placeCalls += 1;
  });
  bot.inventory.slots[36] = remaining;
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });
  const { ctx, checkpoints } = context();
  const text = await prims.placeHere!.resume!(
    { slot: 'inv:13', type: 'dirt', count: 4, descriptions: '继续垫高' },
    ctx,
    {
      cells: [
        { x: 0, y: 64, z: 0 },
        { x: 0, y: 65, z: 0 },
      ],
      handSlot: 'inv:36',
      hand: { name: 'dirt', count: 2 },
    },
  );
  // 只放剩余 2 格：前 2 格不重放
  assert.equal(placeCalls, 2);
  assert.match(text ?? '', /跳起来垫了 4 格（dirt），inv:36 现在 空/);
  assert.equal(remaining.count, 0);
  assert.equal(bot.inventory.slots[36], null);
  assert.deepEqual(checkpoints, [
    {
      cells: [
        { x: 0, y: 64, z: 0 },
        { x: 0, y: 65, z: 0 },
        { x: 0, y: 66, z: 0 },
      ],
      handSlot: 'inv:36',
      hand: { name: 'dirt', count: 1 },
    },
    {
      cells: [
        { x: 0, y: 64, z: 0 },
        { x: 0, y: 65, z: 0 },
        { x: 0, y: 66, z: 0 },
        { x: 0, y: 67, z: 0 },
      ],
      handSlot: 'inv:36',
      hand: { name: 'dirt', count: 0 },
    },
  ]);
});

test('placeHere resume：手槽内容与检查点期望不符时停止并报告当前状态与已完成格数', async () => {
  let placeCalls = 0;
  const entity: any = { position: { x: 0.5, y: 66, z: 0.5 }, onGround: true, velocity: { y: 0 } };
  const bot = placeBot({ entity, blockAt: placeWorld(new Set(['0,64,0', '0,65,0'])) });
  armJumpWorld(bot, entity, new Set(['0,64,0', '0,65,0']), () => {
    placeCalls += 1;
  });
  // 检查点期望手槽剩 dirt×2，实际只剩 dirt×1（模拟被反射消耗）
  bot.inventory.slots[36] = makeSlotItem({ name: 'dirt', count: 1 });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });
  const text = await prims.placeHere!.resume!(
    { slot: 'inv:13', type: 'dirt', count: 4, descriptions: '继续垫高' },
    context().ctx,
    {
      cells: [
        { x: 0, y: 64, z: 0 },
        { x: 0, y: 65, z: 0 },
      ],
      handSlot: 'inv:36',
      hand: { name: 'dirt', count: 2 },
    },
  );
  assert.match(text ?? '', /续做停止：主手槽 inv:36 与检查点期望不符/);
  assert.match(text ?? '', /检查点期望 dirt×2；当前主手 dirt×1/);
  assert.match(text ?? '', /已垫高 2 格/);
  assert.equal(bot.equipCalls, 0);
  assert.equal(placeCalls, 0);
});

test('placeHere resume：全部垫完时返回完成确认（先核对已垫格子）', async () => {
  // 完成确认也要先核对塔：四格都在才说"已垫高 4 格"，不让模型对着被破坏的塔收工。
  const cells = new Set(['0,64,0', '0,65,0', '0,66,0', '0,67,0']);
  const bot = placeBot({ blockAt: placeWorld(cells) });
  const prims = makePrimitives(bot);
  const text = await prims.placeHere!.resume!(
    { slot: 'inv:13', type: 'dirt', count: 4, descriptions: '继续垫高' },
    context().ctx,
    {
      cells: [
        { x: 0, y: 64, z: 0 },
        { x: 0, y: 65, z: 0 },
        { x: 0, y: 66, z: 0 },
        { x: 0, y: 67, z: 0 },
      ],
      handSlot: 'inv:36',
      hand: { name: 'dirt', count: 0 },
    },
  );
  assert.match(text ?? '', /续做确认：已垫高 4 格/);
  assert.equal(bot.equipCalls, 0);
});

test('placeHere resume：检查点的塔格在抢占期间被破坏，停止且不在不一致的塔上继续', async () => {
  const entity: any = { position: { x: 0.5, y: 66, z: 0.5 }, onGround: true, velocity: { y: 0 } };
  // 检查点记录已垫 (0,64,0) 与 (0,65,0)；抢占期间 (0,65,0) 被破坏（不在 placedCells → 回读是空气）。
  const placedCells = new Set(['0,64,0']);
  let placeCalls = 0;
  const bot = placeBot({ entity, blockAt: placeWorld(placedCells) });
  armJumpWorld(bot, entity, placedCells, () => {
    placeCalls += 1;
  });
  bot.inventory.slots[36] = makeSlotItem({ name: 'dirt', count: 2 });
  const prims = makePrimitives(bot);
  const text = await prims.placeHere!.resume!(
    { slot: 'inv:13', type: 'dirt', count: 4, descriptions: '继续垫高' },
    context().ctx,
    {
      cells: [
        { x: 0, y: 64, z: 0 },
        { x: 0, y: 65, z: 0 },
      ],
      handSlot: 'inv:36',
      hand: { name: 'dirt', count: 2 },
    },
  );
  assert.match(text ?? '', /续做停止：第 2 格已垫方块 \(0,65,0\) 现在是 air，不是检查点记录的 dirt/);
  assert.match(text ?? '', /塔与检查点进度不符（检查点记录已垫 2 格）；已停止续做/);
  // 停止即零修改：不装备、不放置
  assert.equal(bot.equipCalls, 0);
  assert.equal(placeCalls, 0);
});

test('placeHere resume：主手槽是同名 dirt 但自定义名称不同（抢占换过实例），停止', async () => {
  const entity: any = { position: { x: 0.5, y: 66, z: 0.5 }, onGround: true, velocity: { y: 0 } };
  const placedCells = new Set(['0,64,0', '0,65,0']);
  const bot = placeBot({ entity, blockAt: placeWorld(placedCells) });
  // 检查点期望主手 dirt×2 自定义名称 'A'；实际是同名称同数量的 dirt×2 'B'——
  // 只比名字和数量挡不住实例替换（spec §6.5.5 要求完整身份）。
  bot.inventory.slots[36] = makeSlotItem({ name: 'dirt', count: 2, customName: 'B' });
  const prims = makePrimitives(bot);
  const text = await prims.placeHere!.resume!(
    { slot: 'inv:13', type: 'dirt', count: 4, descriptions: '继续垫高' },
    context().ctx,
    {
      cells: [
        { x: 0, y: 64, z: 0 },
        { x: 0, y: 65, z: 0 },
      ],
      handSlot: 'inv:36',
      hand: { name: 'dirt', count: 2, customName: 'A' },
    },
  );
  assert.match(text ?? '', /续做停止：主手槽 inv:36 与检查点期望不符/);
  assert.match(text ?? '', /检查点期望 dirt×2（名称 "A"）；当前主手 dirt×2（名称 "B"）/);
  assert.match(text ?? '', /已垫高 2 格/);
  assert.equal(bot.equipCalls, 0);
});

test('placeBlock resume：主手槽是同名 dirt 但自定义名称不同（抢占换过实例），停止不放错实例', async () => {
  let placeCalls = 0;
  const bot = placeBot({
    blockAt: (pos: { x: number; y: number; z: number }) =>
      pos.y === 63
        ? { name: 'stone', boundingBox: 'block', position: { ...pos } }
        : { name: 'air', boundingBox: 'empty', position: { ...pos } },
    placeBlock: async () => {
      placeCalls += 1;
    },
  });
  // 检查点期望主手 dirt×3 自定义名称 'B'；实际是同名称同数量的 dirt×3 'A'
  bot.inventory.slots[36] = makeSlotItem({ name: 'dirt', count: 3, customName: 'A' });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });
  const text = await prims.placeBlock!.resume!(
    { slot: 'inv:13', type: 'dirt', x: 1, y: 64, z: 0, descriptions: '续做放置' },
    context().ctx,
    { slot: 'inv:13', handSlot: 'inv:36', hand: { name: 'dirt', count: 3, customName: 'B' } },
  );
  assert.match(text ?? '', /续做停止：主手槽 inv:36 与检查点期望不符/);
  assert.match(text ?? '', /检查点期望 dirt×3（名称 "B"）；当前主手 dirt×3（名称 "A"）/);
  assert.equal(bot.equipCalls, 0);
  assert.equal(placeCalls, 0);
});

test('placeHere：装备后的失败也按回读刷新观察（stack 已搬家，下一次操作不被过期观察误拒）', async () => {
  const entity: any = { position: { x: 0.5, y: 64, z: 0.5 }, onGround: true, velocity: { y: 0 } };
  const placedCells = new Set<string>();
  // 第一格放成功后「跳不起来」：第二格的 jump 不再抬升实体
  let jumpArmed = true;
  const dirt = makeSlotItem({ name: 'dirt', count: 2 });
  const bot = placeBot({ entity, blockAt: placeWorld(placedCells) });
  bot.setControlState = (state: string, on: boolean) => {
    if (state !== 'jump' || !on || !jumpArmed) return;
    entity.onGround = false;
    entity.position.y += 1.25;
    entity.velocity.y = 0;
  };
  bot.placeBlock = async (ref: { position: { x: number; y: number; z: number } }) => {
    jumpArmed = false;
    placedCells.add(`${Math.floor(ref.position.x)},${Math.floor(ref.position.y) + 1},${Math.floor(ref.position.z)}`);
    entity.onGround = true;
    entity.position.y = Math.floor(ref.position.y) + 2;
    const handSlot = 36 + Number(bot.quickBarSlot);
    const held = bot.inventory.slots[handSlot];
    if (held != null) {
      held.count -= 1;
      if (held.count <= 0) bot.inventory.slots[handSlot] = null;
    }
  };
  bot.stopDigging = () => {};
  bot.inventory.slots[13] = dirt;
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });
  const text =
    (await prims.placeHere({ slot: 'inv:13', type: 'dirt', count: 2, descriptions: '垫高 2 格' }, context().ctx)) ?? '';
  assert.match(text, /垫高了 1 格；这次没跳起来/);
  // 装备把 stack 移进主手、第一格已垫：观察按回读刷新为实际内容，
  // 模型下一次按 inv:36 操作不会被「已变化」误拒。
  assert.deepEqual(observations.get(INV_SCOPE_KEY, 'inv:36'), { name: 'dirt', count: 1 });
  assert.equal(observations.get(INV_SCOPE_KEY, 'inv:13'), null);
  assert.equal(dirt.count, 1);
});

test('container inspect：逐槽列出 container:N 与内容，窗口关一次，观察写入窗口键与 inv', async () => {
  const bot = chestBot();
  fillContainer(bot, [[0, makeSlotItem({ name: 'iron_ingot', count: 5 })]]);
  bot.inventory.slots[12] = makeSlotItem({ name: 'dirt', count: 10 });
  const observations = new ObservationStore();
  const prims = makePrimitives(bot, { observations });
  const text = await prims.container({ op: 'inspect', coords: '1,64,0', descriptions: '清点箱子' }, context().ctx);
  assert.match(text, /chest @\(1,64,0\)/);
  assert.match(text, /container:0=iron_ingot×5/);
  assert.match(text, /container:1=空/);
  assert.match(text, /container:26=空/);
  // 头 + 27 个槽位行：一行一槽、含空槽，不截断不折叠
  assert.equal(text.split('\n').length, 28);
  assert.equal(bot.closedWindows.length, 1);
  // 观察记录：容器槽写窗口键（空槽写 null），inv:9–44 写 inv 作用域
  assert.deepEqual(observations.get(CHEST_SCOPE, 'container:0'), { name: 'iron_ingot', count: 5 });
  assert.equal(observations.get(CHEST_SCOPE, 'container:1'), null);
  assert.deepEqual(observations.get(INV_SCOPE_KEY, 'inv:12'), { name: 'dirt', count: 10 });
  assert.equal(observations.get(INV_SCOPE_KEY, 'inv:9'), null);
});

test('container loot：容器非空槽搬入背包空位，回执给移动明细并刷新观察', async () => {
  const bot = chestBot();
  fillContainer(bot, [
    [0, makeSlotItem({ name: 'iron_ingot', count: 5 })],
    [2, makeSlotItem({ name: 'coal', count: 3 })],
  ]);
  const observations = new ObservationStore();
  const prims = makePrimitives(bot, { observations });
  const text = await prims.container({ op: 'loot', coords: '1,64,0', descriptions: '全取' }, context().ctx);
  assert.match(text, /iron_ingot×5 → inv:9/);
  assert.match(text, /coal×3 → inv:10/);
  assert.doesNotMatch(text, /剩余/);
  assert.equal(bot.inventory.slots[9]?.count, 5);
  assert.equal(bot.inventory.slots[10]?.name, 'coal');
  assert.equal(bot.transferCalls.length, 2);
  assert.equal(bot.closedWindows.length, 1);
  // 观察刷新：搬空的容器槽写 null，背包槽写入身份
  assert.equal(observations.get(CHEST_SCOPE, 'container:0'), null);
  assert.deepEqual(observations.get(INV_SCOPE_KEY, 'inv:9'), { name: 'iron_ingot', count: 5 });
});

test('container loot：同类叠只放得下部分时移动能放下的；背包真放不下时停止并在回执说明', async () => {
  const bot = chestBot();
  // 背包 9–44 全占满：inv:9 是 stone×60（只剩 4 个容量），其余是满的 gravel
  bot.inventory.slots[9] = makeSlotItem({ name: 'stone', count: 60 });
  for (let slot = 10; slot <= 44; slot++) {
    bot.inventory.slots[slot] = makeSlotItem({ name: 'gravel', count: 64 });
  }
  fillContainer(bot, [
    [0, makeSlotItem({ name: 'stone', count: 10 })],
    [1, makeSlotItem({ name: 'dirt', count: 7 })],
  ]);
  const observations = new ObservationStore();
  const prims = makePrimitives(bot, { observations });
  const text = await prims.container({ op: 'loot', coords: '1,64,0', descriptions: '全取' }, context().ctx);
  // stone×10 合并进 stone×60：只放得下 4 个（合并匹配忽略数量）
  assert.match(text, /stone×4 → inv:9/);
  // 剩余 stone×6 在背包里找不到任何可接收槽（无空位、无其他 stone 叠）：停止并说明，剩余如实列出
  assert.match(text, /背包没有能放下它的槽位，停止搬运。/);
  assert.match(text, /剩余：\ncontainer:0=stone×6\ncontainer:1=dirt×7/);
  assert.equal(bot.inventory.slots[9]?.count, 64);
  assert.equal(bot.transferCalls.length, 1);
  // 停止不是失败：观察记录照常刷新为当前实际内容
  assert.deepEqual(observations.get(CHEST_SCOPE, 'container:0'), { name: 'stone', count: 6 });
  assert.deepEqual(observations.get(CHEST_SCOPE, 'container:1'), { name: 'dirt', count: 7 });
});

test('container loot：同类叠放不下的剩余继续找下一个可接收槽，直到容器槽搬空', async () => {
  const bot = chestBot();
  // inv:9=stone×60（只剩 4 个容量）、inv:10=空位：合并 4 个后，剩余 6 个应搬进空位
  bot.inventory.slots[9] = makeSlotItem({ name: 'stone', count: 60 });
  fillContainer(bot, [[0, makeSlotItem({ name: 'stone', count: 10 })]]);
  const observations = new ObservationStore();
  const prims = makePrimitives(bot, { observations });
  const text = await prims.container({ op: 'loot', coords: '1,64,0', descriptions: '全取' }, context().ctx);
  assert.match(text, /stone×4 → inv:9/);
  assert.match(text, /stone×6 → inv:10/);
  assert.doesNotMatch(text, /剩余/);
  assert.doesNotMatch(text, /停止搬运/);
  assert.equal(bot.inventory.slots[9]?.count, 64);
  assert.equal(bot.inventory.slots[10]?.count, 6);
  // 两次转移：先合并 4 个进 inv:9（窗口槽 27），再把剩余 6 个搬进空位 inv:10（窗口槽 28）
  assert.equal(bot.transferCalls.length, 2);
  const first = bot.transferCalls[0];
  assert.equal(first.count, 4);
  assert.equal(first.sourceStart, 0);
  assert.equal(first.destStart, 27);
  const second = bot.transferCalls[1];
  assert.equal(second.count, 6);
  assert.equal(second.sourceStart, 0);
  assert.equal(second.destStart, 28);
  assert.equal(observations.get(CHEST_SCOPE, 'container:0'), null);
  assert.deepEqual(observations.get(INV_SCOPE_KEY, 'inv:10'), { name: 'stone', count: 6 });
});

test('container loot：容器为空，报告没有可取物品', async () => {
  const bot = chestBot();
  const observations = new ObservationStore();
  const prims = makePrimitives(bot, { observations });
  const text = await prims.container({ op: 'loot', coords: '1,64,0', descriptions: '全取' }, context().ctx);
  assert.match(text, /没有可取物品/);
  assert.equal(bot.transferCalls.length, 0);
  assert.equal(bot.closedWindows.length, 1);
  // 空容器也照常记录观察（全部空槽）
  assert.equal(observations.get(CHEST_SCOPE, 'container:0'), null);
});

test('container：未知 op 直接拒绝', async () => {
  const prims = makePrimitives(baseBot());
  assert.match((await prims.container?.({ op: 'eat' }, context().ctx)) ?? '', /container 的 op 只能是 inspect \/ loot/);
});

test('container：熔炉坐标被拒，并指路到 furnace 工具', async () => {
  const bot = baseBot({
    blockAt: () => ({ name: 'furnace', position: { x: 1, y: 64, z: 0 } }),
  });
  const prims = makePrimitives(bot);
  const text = await prims.container?.({ op: 'inspect', coords: '1,64,0' }, context().ctx);
  assert.match(text ?? '', /用 furnace 工具/);
});

test('container schema：type/items 参数被拒绝，take/put 不再是操作', async () => {
  const container = TOOL_BY_NAME.get('container');
  assert.ok(container != null);
  const byType = checkArgs(container, { op: 'inspect', type: 'chest', descriptions: '测试' });
  assert.equal(byType.ok, false);
  const issues = byType.ok === false ? byType.issues : [];
  assert.ok(issues.some((issue) => issue.path === 'type' && issue.message === '没有这个参数'));
  const byItems = checkArgs(container, { op: 'loot', items: 'iron_ingot:5', descriptions: '测试' });
  assert.equal(byItems.ok, false);
  const itemsIssues = byItems.ok === false ? byItems.issues : [];
  assert.ok(itemsIssues.some((issue) => issue.path === 'items' && issue.message === '没有这个参数'));
  const byOp = checkArgs(container, { op: 'inspect', coords: '1,64,0', descriptions: '测试' });
  assert.ok(byOp.ok === true);
  // take/put 已从操作里删除：原语拒绝
  const prims = makePrimitives(baseBot());
  const take = await prims.container?.({ op: 'take' }, context().ctx);
  assert.match(take ?? '', /container 的 op 只能是 inspect \/ loot/);
  const put = await prims.container?.({ op: 'put' }, context().ctx);
  assert.match(put ?? '', /container 的 op 只能是 inspect \/ loot/);
});

test('container 与 moveItem 集成：inspect 的观察放行 container→inv 移动，未清点被守卫拒绝', async () => {
  const bot = chestBot();
  fillContainer(bot, [[0, makeSlotItem({ name: 'iron_ingot', count: 5 })]]);
  const observations = new ObservationStore();
  const prims = makePrimitives(bot, { observations });
  const { ctx } = context();
  // 未清点：container:0 没有观察记录 → 守卫拒绝，不发起 transfer
  const refused = await prims.moveItem(
    { op: 'move', from: 'container:0', to: 'inv:12', coords: '1,64,0', descriptions: '未清点直接移动' },
    ctx,
  );
  assert.match(refused, /还没有观察过 container:0/);
  assert.equal(bot.transferCalls.length, 0);
  // 清点后：观察写入窗口键 → 移动成功，槽位与观察一致
  const inspected = await prims.container({ op: 'inspect', coords: '1,64,0', descriptions: '清点' }, ctx);
  assert.match(inspected, /container:0=iron_ingot×5/);
  const moved = await prims.moveItem(
    { op: 'move', from: 'container:0', to: 'inv:12', coords: '1,64,0', descriptions: '取出铁锭' },
    ctx,
  );
  assert.match(moved, /从 container:0 移动 5 个到 inv:12/);
  assert.equal(bot.inventory.slots[12]?.count, 5);
  assert.equal(observations.get(CHEST_SCOPE, 'container:0'), null);
});

test('双箱：清点任一半后，用另一半坐标的移动命中同一份观察记录', async () => {
  const bot = makeSlotBot({
    blocks: { '0,64,0': { name: 'chest' }, '1,64,0': { name: 'chest' } },
    containerSize: 54,
  });
  fillContainer(bot, [[30, makeSlotItem({ name: 'iron_ingot', count: 5 })]]);
  const observations = new ObservationStore();
  const prims = makePrimitives(bot, { observations });
  const { ctx } = context();
  // 从左半箱清点：观察写入 pair 键
  const inspected = await prims.container({ op: 'inspect', coords: '0,64,0', descriptions: '清点左半箱' }, ctx);
  assert.match(inspected, /container:30=iron_ingot×5/);
  const pairScope = 'container|minecraft:overworld|pair|0,64,0;1,64,0';
  assert.deepEqual(observations.get(pairScope, 'container:30'), { name: 'iron_ingot', count: 5 });
  // 用右半箱坐标移动 container:30：命中同一份观察记录，守卫放行
  const moved = await prims.moveItem(
    { op: 'move', from: 'container:30', to: 'inv:12', coords: '1,64,0', descriptions: '右半箱取出' },
    ctx,
  );
  assert.match(moved, /从 container:30 移动 5 个到 inv:12/);
  assert.equal(bot.inventory.slots[12]?.count, 5);
});

test('goTo：走 Navigator 的 full 配置档，目标 near(x,y,z,1)，到达回执完整', async () => {
  const require = createRequire(import.meta.url);
  const mcData = require('minecraft-data')('1.21.4');
  const position = { x: 0, y: 64, z: 0 };
  const bot: Record<string, any> = baseBot({ registry: mcData, entity: { position } });
  const fixture = attachFakeBaritone(bot);
  const prims = makePrimitives(bot);
  const text = await prims.goTo?.({ x: 5, y: 65, z: 5 }, context().ctx);
  const goals = fixture.customGoalProcess.setGoalAndPathCalls;
  assert.equal(goals.length, 1, '不本地分段，直接交给统一引擎');
  assert.ok(goals[0] instanceof GoalNear);
  assert.deepEqual(goals[0].toJSON(), { type: 'GoalNear', x: 5, y: 65, z: 5, range: 1 });
  assert.equal(fixture.settings.allowBreak.value, true, 'full 配置档可挖');
  assert.equal(fixture.settings.allowPlace.value, true, 'full 配置档可垫/放');
  assert.equal(fixture.settings.allowInventory.value, true);
  assert.equal(fixture.settings.allowSwimming.value, true);
  assert.equal(fixture.settings.waterPathCost.value, 1_000_000);
  assert.equal(fixture.settings.maxFallHeightNoWater.value, 3);
  assert.equal(fixture.settings.allowWaterBucketFall.value, false);
  assert.equal(text, '从 (0,64,0) 到了 (5,65,5)，目标是 (5,65,5)');
});

test('goTo：非有限坐标目标直接拒绝，不发起寻路', async () => {
  const bot = baseBot({ entity: { position: { x: 0, y: 64, z: 0 } } });
  const fixture = attachFakeBaritone(bot);
  const text = await makePrimitives(bot).goTo?.({ x: Number.NaN, y: 64, z: 0 }, context().ctx);
  assert.match(text ?? '', /目标坐标必须是有限数字/);
  assert.equal(fixture.customGoalProcess.setGoalAndPathCalls.length, 0);
});

test('goTo：证明无路时把 NoPath 原因如实交给模型并停手', async () => {
  const bot = baseBot({ entity: { position: { x: 0, y: 64, z: 0 } } });
  const fixture = attachFakeBaritone(bot, { onGoal: failGoto() });
  const prims = makePrimitives(bot);
  const text = await prims.goTo?.({ x: 5, y: 65, z: 5 }, context().ctx);
  assert.match(text ?? '', /没走到 \(5,65,5\)/);
  assert.match(text ?? '', /NoPath/);
  assert.ok(fixture.pathingBehavior.forceCancelCalls >= 1, '失败返回前已停底层');
  assert.equal(fixture.customGoalProcess.isActive(), false);
  assert.equal(fixture.pathingBehavior.goal, null);
});

test('goTo：向上远处/深目标都只发一次统一目标，不本地分段也不走旧下潜分支', async () => {
  for (const target of [
    { x: 0, y: 120, z: 0 },
    { x: 100, y: -59, z: 0 },
  ]) {
    const bot = baseBot({ entity: { position: { x: 0, y: 64, z: 0 } } });
    const fixture = attachFakeBaritone(bot);
    const prims = makePrimitives(bot);
    const text = await prims.goTo?.(target, context().ctx);
    const goals = fixture.customGoalProcess.setGoalAndPathCalls;
    assert.equal(goals.length, 1, `目标 ${JSON.stringify(target)} 应一次交给统一引擎`);
    assert.ok(goals[0] instanceof GoalNear);
    assert.deepEqual(goals[0].toJSON(), { type: 'GoalNear', ...target, range: 1 });
    assert.match(text ?? '', /到了/);
    assert.ok((text ?? '').includes(`目标是 (${target.x},${target.y},${target.z})`));
  }
  const mod = (await import('../src/body/primitives.ts')) as unknown as Record<string, unknown>;
  assert.equal(mod.descendShaft, undefined, '旧下潜步骤已移除');
});

test('goTo：不设业务超时，长时间未到达仍等待直到到达或取消', async () => {
  const position = { x: 0, y: 64, z: 0 };
  const bot = baseBot({ entity: { position } });
  const fixture = attachFakeBaritone(bot, { onGoal: () => {} });
  const prims = makePrimitives(bot);
  let settled = false;
  const pending = (prims.goTo?.({ x: 5, y: 65, z: 5 }, context().ctx) ?? Promise.resolve('')).then((text) => {
    settled = true;
    return text;
  });
  await new Promise((resolve) => setTimeout(resolve, 160));
  assert.equal(settled, false, '没有 timeoutMs 时不得自行超时结束');
  position.x = 5;
  position.y = 65;
  position.z = 5;
  fixture.gameEventHandler.emitPathEvent(PathEvent.AT_GOAL);
  const text = await pending;
  assert.match(text, /到了/);
});

test('goTo：液体目标由 Navigator 入口统一拒绝并记录 goto-liquid，不发起寻路', async () => {
  const notes: GuardNote[] = [];
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    blockAt: (pos: { x: number; y: number; z: number }) =>
      Math.floor(pos.x) === 5 && Math.floor(pos.z) === 0 && (pos.y === 64 || pos.y === 65)
        ? { name: 'water', position: pos, boundingBox: 'empty' }
        : { name: 'air', position: pos, boundingBox: 'empty' },
  });
  const fixture = attachFakeBaritone(bot);
  attachNavigator(bot, { onGuard: (note) => notes.push(note) });
  const prims = makePrimitives(bot);
  const text = await prims.goTo?.({ x: 5, y: 64, z: 0 }, context().ctx);
  assert.match(text ?? '', /没走到 \(5,64,0\)/);
  assert.match(text ?? '', /拒绝寻路：目标 \(5, 64, 0\) 是液体/);
  assert.equal(fixture.customGoalProcess.setGoalAndPathCalls.length, 0, '液体目标不发起寻路');
  assert.ok(
    notes.some((note) => note.guard === 'goto-liquid' && note.detail.includes('(5, 64, 0)')),
    'goto-liquid 观测由 Navigator 统一记录',
  );
});

test('goTo：取消时返回被打断，Navigator 已停稳', async () => {
  const bot = baseBot({ entity: { position: { x: 0, y: 64, z: 0 } } });
  const fixture = attachFakeBaritone(bot, { onGoal: () => {} });
  const prims = makePrimitives(bot);
  const { ctx, aborter } = context();
  const pending = prims.goTo?.({ x: 5, y: 65, z: 5 }, ctx);
  await new Promise((resolve) => setTimeout(resolve, 10));
  aborter.abort();
  const text = await pending;
  assert.equal(text, '去 (5,65,5) 的路上被打断了');
  assert.ok(fixture.pathingBehavior.forceCancelCalls >= 1);
  assert.equal(fixture.customGoalProcess.isActive(), false);
  assert.equal(fixture.pathingBehavior.goal, null);
});

test('goTo：路上掉血立即停手并如实回报（Navigator HealthDrop 驱动）', async () => {
  const bot = baseBot({ health: 20, entity: { position: { x: 0, y: 64, z: 0 } } });
  const fixture = attachFakeBaritone(bot, { onGoal: () => {} });
  const prims = makePrimitives(bot);
  const pending = prims.goTo?.({ x: 5, y: 65, z: 5 }, context().ctx);
  await new Promise((resolve) => setTimeout(resolve, 10));
  bot.health = 17;
  const text = await pending;
  assert.match(text ?? '', /中止 goTo：去 \(5,65,5\) 的路上掉血了（20 → 17），已停手，不再继续走。/);
  assert.ok(fixture.pathingBehavior.forceCancelCalls >= 1);
  assert.equal(fixture.customGoalProcess.isActive(), false);
});

test('goTo：起始血量未知不按满血 20 当基线，后来的 18 血不误报掉血', async () => {
  const position = { x: 0, y: 64, z: 0 };
  const bot = baseBot({ entity: { position } });
  const fixture = attachFakeBaritone(bot, { onGoal: () => {} });
  const prims = makePrimitives(bot);
  let settled = false;
  const pending = (prims.goTo?.({ x: 5, y: 64, z: 0 }, context().ctx) ?? Promise.resolve('')).then((text) => {
    settled = true;
    return text;
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  bot.health = 18; // 第一次读数作为基线，不是拿满血 20 当起点
  await new Promise((resolve) => setTimeout(resolve, 140));
  assert.equal(settled, false, '基线 18 本身不触发掉血中止');
  position.x = 5;
  position.y = 64;
  position.z = 0;
  fixture.gameEventHandler.emitPathEvent(PathEvent.AT_GOAL);
  const text = await pending;
  assert.doesNotMatch(text, /掉血/, '起始血量读不到时不能拿 20 当基线');
  assert.match(text, /目标/);
});

test('goTo：掉血回执按基线起止读数（20 → 16），不把未知显示成 0', async () => {
  const bot = baseBot({ health: 20, entity: { position: { x: 0, y: 64, z: 0 } } });
  attachFakeBaritone(bot, { onGoal: () => {} });
  const prims = makePrimitives(bot);
  const pending = prims.goTo?.({ x: 5, y: 64, z: 0 }, context().ctx);
  await new Promise((resolve) => setTimeout(resolve, 10));
  bot.health = 16;
  const text = await pending;
  assert.match(text ?? '', /掉血了（20 → 16）/);
  assert.doesNotMatch(text ?? '', /→ 0/);
});

test('goTo：掉血错误缺少起止读数时回执显示 ? 而不是 0', async () => {
  const bot = baseBot({ entity: { position: { x: 0, y: 64, z: 0 } }, health: 20 });
  attachFakeBaritone(bot);
  const nav = navigatorFor(bot);
  nav.goto = async () => {
    const error = new Error('去 (5, 65, 5) 的路上掉血了（? → ?）');
    error.name = 'HealthDrop';
    throw error;
  };
  const text = await makePrimitives(bot).goTo?.({ x: 5, y: 65, z: 5 }, context().ctx);
  assert.match(text ?? '', /中止 goTo：去 \(5,65,5\) 的路上掉血了（\? → \?），已停手，不再继续走。/);
  assert.doesNotMatch(text ?? '', /→ 0/);
});

test('goTo：脚格距离 1 的相邻格中心（连续欧氏 1.58 格）成功到达不误判失败', async () => {
  const bot = baseBot({ entity: { position: { x: 0.5, y: 64, z: 0.5 } }, health: 20 });
  attachFakeBaritone(bot, {
    onGoal: (_goal, fixture, targetBot) => {
      // 目标 (5,65,5)；玩家站到相邻格 (6,65,5) 中心，GoalNear(range 1) 按脚格判定已到达。
      targetBot.entity.position = { x: 6.5, y: 65, z: 5.5 };
      fixture.gameEventHandler.emitPathEvent(PathEvent.AT_GOAL);
    },
  });
  const text = await makePrimitives(bot).goTo?.({ x: 5, y: 65, z: 5 }, context().ctx);
  assert.match(text ?? '', /到了 \(6,65,5\)/);
  assert.doesNotMatch(text ?? '', /没走到|还差|没有正常完成/);
});

test('goTo：到达相邻格成功回执从起点到终点完整', async () => {
  const bot = baseBot({ entity: { position: { x: 0.5, y: 64, z: 0.5 } }, health: 20 });
  attachFakeBaritone(bot, {
    onGoal: (_goal, fixture, targetBot) => {
      targetBot.entity.position = { x: 4.5, y: 64, z: 0.5 };
      fixture.gameEventHandler.emitPathEvent(PathEvent.AT_GOAL);
    },
  });
  const text = await makePrimitives(bot).goTo?.({ x: 5, y: 64, z: 0 }, context().ctx);
  assert.equal(text, '从 (0,64,0) 到了 (4,64,0)，目标是 (5,64,0)');
});

test('goTo：寻路成功但读不到当前位置时如实说明未知，不冒充没走到', async () => {
  const bot = baseBot({ entity: { position: { x: 0, y: 64, z: 0 } }, health: 20 });
  attachFakeBaritone(bot);
  navigatorFor(bot).goto = async () => {
    bot.entity.position = null;
  };
  const text = await makePrimitives(bot).goTo?.({ x: 5, y: 65, z: 5 }, context().ctx);
  assert.match(text ?? '', /成功到达/);
  assert.match(text ?? '', /读不到当前位置/);
  assert.doesNotMatch(text ?? '', /没走到/);
});

test('goTo：已在目标附近成功时不输出“从 A 到 A”', async () => {
  const bot = baseBot({ entity: { position: { x: 0.5, y: 64, z: 0.5 } }, health: 20 });
  attachFakeBaritone(bot);
  const text = await makePrimitives(bot).goTo?.({ x: 0, y: 64, z: 0 }, context().ctx);
  assert.match(text ?? '', /已在目标附近/);
  assert.doesNotMatch(text ?? '', /从 \(0,64,0\) 到 \(0,64,0\)/);
});

test('goTo：非 number/数值字符串的坐标直接拒绝，不发起寻路；数值字符串按数值接受', async () => {
  for (const bad of [true, null, {}, '', 'abc', undefined]) {
    const bot = baseBot({ entity: { position: { x: 0, y: 64, z: 0 } } });
    const fixture = attachFakeBaritone(bot);
    const text = await makePrimitives(bot).goTo?.({ x: bad, y: 64, z: 0 }, context().ctx);
    assert.match(text ?? '', /目标坐标必须是有限数字/);
    assert.equal(fixture.customGoalProcess.setGoalAndPathCalls.length, 0);
  }
  const bot = baseBot({ entity: { position: { x: 0, y: 64, z: 0 } } });
  attachFakeBaritone(bot);
  const text = await makePrimitives(bot).goTo?.({ x: '5', y: '65', z: '5' }, context().ctx);
  assert.match(text ?? '', /到了 \(5,65,5\)/);
});

test('收集 scope=loaded：扫所有已加载区块，不受 radius 限制', async () => {
  const logId = 20;
  const logState = 100;
  const logPos = { x: 85, y: 3, z: 3 };
  const items: Array<{ name: string; count: number }> = [];
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    game: { minY: 0 },
    registry: {
      itemsByName: {},
      blocksByName: { oak_log: { id: logId, drops: [134] } },
      items: { 134: { name: 'oak_log' } },
      blocksByStateId: { [logState]: { id: logId }, 0: { id: 0 } },
    },
    world: {
      getColumns: () => [
        {
          chunkX: 5,
          chunkZ: 0,
          column: {
            sections: [{ palette: [logState] }],
            getBlockStateId: (pos: { x: number; y: number; z: number }) =>
              pos.x === logPos.x && pos.y === logPos.y && pos.z === logPos.z ? logState : 0,
          },
        },
      ],
    },
    findBlocks: () => [],
    blockAt: (pos: { x: number; y: number; z: number }) =>
      pos.x === logPos.x && pos.y === logPos.y && pos.z === logPos.z
        ? { name: 'oak_log', position: logPos, canHarvest: () => true, diggable: true, hardness: 2 }
        : null,
    inventory: { items: () => items, slots: [] },
    dig: async () => {
      items.push({ name: 'oak_log', count: 1 });
    },
  });
  attachFakeBaritone(bot);
  const prims = makePrimitives(bot);

  const missed = await prims.collectBlock?.({ type: 'oak_log', count: 1 }, context().ctx);
  assert.match(missed ?? '', /附近 32 格内没找到 oak_log/);

  const text = await prims.collectBlock?.({ type: 'oak_log', count: 1, scope: 'loaded' }, context().ctx);
  assert.match(text ?? '', /累计 1\/1/);
});

test('收集 scope=loaded：扫描不完整但已找到部分目标时继续处理并在回执注明', async () => {
  const logId = 20;
  const logState = 100;
  const logPos = { x: 5, y: 3, z: 5 };
  const items: Array<{ name: string; count: number }> = [];
  let dug = 0;
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    game: { minY: 0 },
    registry: {
      itemsByName: {},
      blocksByName: { oak_log: { id: logId, drops: [134] } },
      items: { 134: { name: 'oak_log' } },
      blocksByStateId: { [logState]: { id: logId }, 0: { id: 0 } },
    },
    world: {
      getColumns: () => [
        {
          chunkX: 0,
          chunkZ: 0,
          column: {
            sections: [{ palette: [logState] }],
            getBlockStateId: (pos: { x: number; y: number; z: number }) =>
              pos.x === logPos.x && pos.y === logPos.y && pos.z === logPos.z ? logState : 0,
          },
        },
        // 第二列方块状态不可读：known=false，但第一列已找到的目标仍要继续处理。
        {
          chunkX: 1,
          chunkZ: 0,
          column: {
            sections: [{ palette: [0, logState] }],
            getBlockStateId: () => {
              throw new Error('state unreadable');
            },
          },
        },
      ],
    },
    findBlocks: () => [],
    blockAt: (pos: { x: number; y: number; z: number }) =>
      pos.x === logPos.x && pos.y === logPos.y && pos.z === logPos.z
        ? { name: 'oak_log', position: logPos, canHarvest: () => true, diggable: true, hardness: 2 }
        : null,
    inventory: { items: () => items, slots: [] },
    dig: async () => {
      dug += 1;
      items.push({ name: 'oak_log', count: 1 });
    },
  });
  attachFakeBaritone(bot);
  const prims = makePrimitives(bot);
  const text = await prims.collectBlock?.({ type: 'oak_log', count: 1, scope: 'loaded' }, context().ctx);
  assert.equal(dug, 1, '已找到的局部目标仍要处理');
  assert.match(text ?? '', /累计 1\/1/);
  assert.match(text ?? '', /已加载区块扫描不完整/);
});

test('收集 scope=loaded：扫描不完整且没有目标时如实说无法确认，不报没找到', async () => {
  let dug = 0;
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    game: { minY: 0 },
    registry: {
      itemsByName: {},
      blocksByName: { oak_log: { id: 20, drops: [134] } },
      items: { 134: { name: 'oak_log' } },
      blocksByStateId: { 100: { id: 20 }, 0: { id: 0 } },
    },
    // 空列：扫描无法证明完整覆盖（known=false），不能把空结果当“没有”。
    world: { getColumns: () => [] },
    dig: async () => {
      dug += 1;
    },
  });
  const prims = makePrimitives(bot);
  const text = await prims.collectBlock?.({ type: 'oak_log', count: 1, scope: 'loaded' }, context().ctx);
  assert.match(text ?? '', /已加载区块扫描不完整/);
  assert.match(text ?? '', /无法确认是否有 oak_log/);
  assert.doesNotMatch(text ?? '', /没找到/);
  assert.equal(dug, 0);

  const resumed = await prims.collectBlock?.resume?.({ type: 'oak_log', count: 2, scope: 'loaded' }, context().ctx, {
    got: 1,
  });
  assert.match(resumed ?? '', /已加载区块扫描不完整/);
  assert.match(resumed ?? '', /无法确认是否还有 oak_log/);
  assert.match(resumed ?? '', /已收 1 个/);
  assert.match(resumed ?? '', /累计 1\/2/);
});

test('合成：物品名写错（复数）时给出候选，而不是只说没有', async () => {
  const bot = baseBot({
    registry: {
      items: { 1: { name: 'stick' }, 2: { name: 'oak_planks' } },
      itemsByName: { stick: { id: 1 }, oak_planks: { id: 2 } },
      blocksByName: {},
    },
    recipesAll: () => [],
    recipesFor: () => [],
    findBlock: () => null,
  });
  const prims = makePrimitives(bot);
  const text = (await prims.craft?.({ item: 'sticks' }, context().ctx)) ?? '';
  assert.match(text, /没有叫 sticks 的物品/);
  assert.match(text, /是不是 stick/);
});

test('合成：失败回执说清缺什么料/要不要工作台', async () => {
  const items: Record<number, { name: string }> = {
    1: { name: 'oak_log' },
    2: { name: 'oak_planks' },
    3: { name: 'stick' },
    4: { name: 'wooden_pickaxe' },
  };
  const recipes: Record<number, any[]> = {
    2: [
      {
        requiresTable: false,
        delta: [
          { id: 1, count: -1 },
          { id: 2, count: 4 },
        ],
        result: { id: 2, count: 4 },
      },
    ],
    4: [
      {
        requiresTable: true,
        delta: [
          { id: 2, count: -3 },
          { id: 3, count: -2 },
          { id: 4, count: 1 },
        ],
        result: { id: 4, count: 1 },
      },
    ],
  };
  const bot = baseBot({
    registry: {
      items,
      itemsByName: { oak_log: { id: 1 }, oak_planks: { id: 2 }, stick: { id: 3 }, wooden_pickaxe: { id: 4 } },
      blocksByName: {},
    },
    inventory: { items: () => [], slots: [] },
    recipesFor: () => [],
    recipesAll: (id: number) => recipes[id] ?? [],
    craft: async () => {},
    findBlock: () => null,
  });
  const prims = makePrimitives(bot);
  const text = (await prims.craft?.({ item: 'wooden_pickaxe' }, context().ctx)) ?? '';
  assert.match(text, /材料不够，缺/);
  assert.match(text, /oak_planks×3/);
});

test('合成：背包有工作台但周围放不下时，说明没有空位而不是再让模型做一张', async () => {
  const bot = baseBot({
    registry: {
      items: { 1: { name: 'oak_planks' }, 2: { name: 'wooden_pickaxe' }, 3: { name: 'crafting_table' } },
      itemsByName: { oak_planks: { id: 1 }, wooden_pickaxe: { id: 2 }, crafting_table: { id: 3 } },
      blocksByName: { crafting_table: { id: 58 } },
    },
    inventory: {
      items: () => [
        { name: 'crafting_table', count: 1, slot: 36 },
        { name: 'oak_planks', count: 8, slot: 37 },
      ],
      slots: [],
    },
    entity: { position: { x: 0.5, y: 64, z: 0.5, floored: () => ({ x: 0, y: 64, z: 0 }) } },
    blockAt: () => ({ name: 'stone', boundingBox: 'block' }),
    findBlock: () => null,
    recipesFor: () => [],
    recipesAll: (id: number) =>
      id === 2
        ? [
            {
              requiresTable: true,
              delta: [
                { id: 1, count: -3 },
                { id: 2, count: 1 },
              ],
              result: { id: 2, count: 1 },
            },
          ]
        : [],
    craft: async () => {},
  });
  const prims = makePrimitives(bot);
  const text = await prims.craft?.({ item: 'wooden_pickaxe' }, context().ctx);
  assert.match(text ?? '', /工作台/);
  assert.match(text ?? '', /空位/);
  assert.doesNotMatch(text ?? '', /先 craft crafting_table/);
});

test('背包 equip：按 inv: 地址装备到对应部位；无参数/按名入口不再存在', async () => {
  const equipped: Array<{ name: string; part: string }> = [];
  const helmet = { name: 'diamond_helmet', count: 1, slot: 28, type: 1 };
  const slots: Array<any> = new Array(46).fill(null);
  slots[28] = helmet;
  const bot = baseBot({
    inventory: { items: () => [helmet], slots },
    heldItem: { name: 'cobblestone', slot: 0 },
    quickBarSlot: 0,
    // equip 模拟 mineflayer 语义：物品移进部位槽（头5/胸6/腿7/脚8/副手45/手36+quickBarSlot），
    // 原槽得到部位槽的占用者（空则写 null）——观察刷新断言必须基于真实变化，
    // 假 equip 不改槽位的话「刷新后观察」断言就是空转。
    equip: async (item: any, part: string) => {
      equipped.push({ name: item.name, part });
      const partSlot =
        part === 'head'
          ? 5
          : part === 'torso'
            ? 6
            : part === 'legs'
              ? 7
              : part === 'feet'
                ? 8
                : part === 'off-hand'
                  ? 45
                  : 36 + Number(bot.quickBarSlot);
      const sourceSlot = slots.findIndex((entry: any) => entry === item);
      if (sourceSlot < 0 || sourceSlot === partSlot) return;
      const occupant = slots[partSlot];
      slots[partSlot] = item;
      slots[sourceSlot] = occupant ?? null;
    },
  });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });
  const { ctx } = context();

  const text = (await prims.inventory?.({ op: 'equip', slot: 'inv:28' }, ctx)) ?? '';
  assert.match(text, /把 inv:28 diamond_helmet 装备到了头上/);
  assert.deepEqual(equipped, [{ name: 'diamond_helmet', part: 'head' }]);
  // equip 真的把物品移进了护甲槽：inv:28 变空、inv:5 得到头盔——观察刷新反映真实变化，
  // 后续操作直接可用。
  assert.equal(slots[28], null);
  assert.equal(slots[5]?.name, 'diamond_helmet');
  assert.equal(observations.get(INV_SCOPE_KEY, 'inv:28'), null);
  assert.deepEqual(observations.get(INV_SCOPE_KEY, 'inv:5'), { name: 'diamond_helmet', count: 1 });

  // 无参数 equip（旧「自动穿整套盔甲」入口）：缺 slot，地址解析失败，不触发 equip。
  const noSlot = (await prims.inventory?.({ op: 'equip' }, ctx)) ?? '';
  assert.match(noSlot, /槽位地址格式不对/);
  // 按名 item 参数：同样没有 slot，被地址解析拒绝。
  const byName = (await prims.inventory?.({ op: 'equip', item: 'diamond_helmet' }, ctx)) ?? '';
  assert.match(byName, /槽位地址格式不对/);
  assert.equal(equipped.length, 1, '非法调用不触发 equip');
});

test('背包 consume：指定槽食物生效；非食物回执列出可吃物品的 inv:N 地址', async () => {
  const bread = { name: 'bread', count: 2, slot: 38 };
  const dirt = { name: 'dirt', count: 5, slot: 12 };
  const slots: Array<any> = new Array(46).fill(null);
  slots[38] = bread;
  slots[12] = dirt;
  let consumed = 0;
  const equipped: string[] = [];
  const bot = baseBot({
    inventory: { items: () => [bread, dirt], slots },
    equip: async (item: any) => {
      equipped.push(item.name);
    },
    consume: async () => {
      consumed += 1;
      bread.count -= 1; // 模拟服务器吃掉一个
    },
  });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });
  const { ctx } = context();

  const eaten = (await prims.inventory?.({ op: 'consume', slot: 'inv:38' }, ctx)) ?? '';
  assert.match(eaten, /吃\/喝了 inv:38 bread/);
  assert.deepEqual(equipped, ['bread'], '吃之前先换到手上');
  assert.equal(consumed, 1);
  // 成功后观察记录刷新为吃后的内容。
  assert.deepEqual(observations.get(INV_SCOPE_KEY, 'inv:38'), { name: 'bread', count: 1 });

  const refused = (await prims.inventory?.({ op: 'consume', slot: 'inv:12' }, ctx)) ?? '';
  assert.match(refused, /inv:12 dirt 不能直接吃；能直接吃的是：inv:38 bread/);
  assert.equal(consumed, 1, '非食物不触发 consume');
  assert.deepEqual(equipped, ['bread'], '非食物不触发 equip');
});

test('背包 consume：原版可食用物品（生鸡肉）不再被误判为非食物', async () => {
  const chicken = { name: 'chicken', count: 2, slot: 38 };
  const slots: Array<any> = new Array(46).fill(null);
  slots[38] = chicken;
  let consumed = 0;
  const equipped: string[] = [];
  const bot = baseBot({
    inventory: { items: () => [chicken], slots },
    equip: async (item: any) => {
      equipped.push(item.name);
    },
    consume: async () => {
      consumed += 1;
      chicken.count -= 1;
    },
  });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });
  const { ctx } = context();

  const eaten = (await prims.inventory?.({ op: 'consume', slot: 'inv:38' }, ctx)) ?? '';
  assert.match(eaten, /吃\/喝了 inv:38 chicken/);
  assert.deepEqual(equipped, ['chicken'], '吃之前先换到手上');
  assert.equal(consumed, 1);
});

test('背包 discard：整叠与部分数量；count 越界执行前报错且 tossStack/clickWindow 未调用', async () => {
  const dirt = makeSlotItem({ name: 'dirt', count: 5 });
  const slots: Array<any> = new Array(46).fill(null);
  slots[36] = dirt;
  const tosses: unknown[] = [];
  const clicks: Array<[number, number, number]> = [];
  // clickWindow 模拟服务器点击事务：点槽位拿起整叠（cursor）、点 -999 从 cursor 丢 1 个、
  // 再点槽位把 cursor 放回；tossStack 整叠抛出（槽位清空）。假实现不改槽位的话，
  // 「丢弃后观察刷新」断言就是空转。
  let cursor: { name: string; count: number } | null = null;
  const bot = baseBot({
    inventory: { items: () => [dirt], slots },
    tossStack: async (item: any) => {
      tosses.push(item);
      const idx = slots.findIndex((entry: any) => entry === item);
      if (idx >= 0) slots[idx] = null;
    },
    clickWindow: async (slot: number, mode: number, button: number) => {
      clicks.push([slot, mode, button]);
      if (slot === 36 && cursor == null) {
        cursor = slots[36];
        slots[36] = null;
      } else if (slot === -999) {
        if (cursor != null) cursor.count -= 1;
      } else if (slot === 36 && cursor != null) {
        slots[36] = cursor;
        cursor = null;
      }
    },
  });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });
  const { ctx } = context();

  // 部分数量：5 个丢 2 个——拿起整叠、丢 2 个进虚空、放回剩余 3 个；观察刷新为真实剩余。
  const partial = (await prims.inventory?.({ op: 'discard', slot: 'inv:36', count: 2 }, ctx)) ?? '';
  assert.match(partial, /从 inv:36 丢了 2 个 dirt（原来 5 个）/);
  assert.deepEqual(clicks, [
    [36, 0, 0],
    [-999, 1, 0],
    [-999, 1, 0],
    [36, 0, 0],
  ]);
  assert.deepEqual(tosses, []);
  assert.equal(dirt.count, 3);
  assert.deepEqual(observations.get(INV_SCOPE_KEY, 'inv:36'), { name: 'dirt', count: 3 });

  // 整叠：tossStack 清空槽位；观察刷新为空。
  const whole = (await prims.inventory?.({ op: 'discard', slot: 'inv:36' }, ctx)) ?? '';
  assert.match(whole, /丢掉了 inv:36 dirt×3/);
  assert.deepEqual(tosses, [dirt]);
  assert.equal(slots[36], null);
  assert.equal(observations.get(INV_SCOPE_KEY, 'inv:36'), null);

  // count=0 / 超数量：执行前报错，不发起点击与 toss，槽位不动。
  clicks.length = 0;
  tosses.length = 0;
  slots[36] = makeSlotItem({ name: 'dirt', count: 5 });
  // 重新播种的槽位先刷新观察：否则守卫按"已变化"拒绝，到不了 count 校验。
  recordPlayerObservations(bot, observations);
  const zero = (await prims.inventory?.({ op: 'discard', slot: 'inv:36', count: 0 }, ctx)) ?? '';
  assert.match(zero, /count 必须是正整数，收到 0。/);
  const over = (await prims.inventory?.({ op: 'discard', slot: 'inv:36', count: 11 }, ctx)) ?? '';
  assert.match(over, /槽位 inv:36 只有 5 个，最多丢 5 个。/);
  assert.deepEqual(clicks, []);
  assert.deepEqual(tosses, []);
  assert.equal(slots[36]?.count, 5, '拒绝路径全程槽位内容不变');
});

test('背包 discard：整叠丢弃按新出现的真实 item 实体身份免疫，不误标原有附近掉落', async () => {
  const dirt = makeSlotItem({ name: 'dirt', count: 5 });
  const slots: Array<any> = new Array(46).fill(null);
  slots[36] = dirt;
  const existing = { id: 90, name: 'item', position: { x: 0.5, y: 64, z: 0.5 } };
  let dropped: any = null;
  const bot = eventBot({
    inventory: { items: () => slots.slice(5).filter((entry) => entry != null), slots },
    entities: { '90': existing },
    tossStack: async (item: any) => {
      const idx = slots.findIndex((entry: any) => entry === item);
      if (idx >= 0) slots[idx] = null;
      dropped = { id: 91, name: 'item', position: { x: 0.5, y: 64, z: 0.5 } };
      bot.entities['91'] = dropped;
      bot.emit('entitySpawn', dropped);
    },
  });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });
  const text = (await prims.inventory?.({ op: 'discard', slot: 'inv:36' }, context().ctx)) ?? '';
  assert.match(text, /丢掉了 inv:36 dirt×5/);
  assert.equal(isDiscarded(dropped), true, '新出现的掉落实体被标记为主动丢弃');
  assert.equal(isDiscarded(existing), false, '原有附近掉落不被误标');
  assert.deepEqual(
    nearbyDrops(bot as never, 8).map((entry) => entry.entity.id),
    [90],
  );
  assert.equal(bot.listenerCount('entitySpawn'), 0, '观察到目标实体后监听不残留');
  assert.deepEqual(observations.get(INV_SCOPE_KEY, 'inv:36'), null);
});

test('背包 discard：部分丢弃后异步生成的多个新 item 实体逐个标记，后续同位置新掉落不被误标', async () => {
  const dirt = makeSlotItem({ name: 'dirt', count: 5 });
  const slots: Array<any> = new Array(46).fill(null);
  slots[36] = dirt;
  let cursor: { name: string; count: number } | null = null;
  let dropsScheduled = 0;
  const existing = { id: 90, name: 'item', position: { x: 0.5, y: 64, z: 0.5 } };
  const spawned: any[] = [];
  const bot = eventBot({
    inventory: { items: () => slots.slice(5).filter((entry) => entry != null), slots },
    entities: { '90': existing },
    clickWindow: async (slot: number) => {
      if (slot === 36 && cursor == null) {
        cursor = slots[36];
        slots[36] = null;
      } else if (slot === -999) {
        if (cursor != null) cursor.count -= 1;
        dropsScheduled += 1;
        spawned.push({ id: 100 + dropsScheduled, name: 'item', position: { x: 0.5, y: 64, z: 0.5 } });
      } else if (slot === 36 && cursor != null) {
        slots[36] = cursor;
        cursor = null;
      }
    },
  });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });
  const text = (await prims.inventory?.({ op: 'discard', slot: 'inv:36', count: 2 }, context().ctx)) ?? '';
  assert.match(text, /从 inv:36 丢了 2 个 dirt（原来 5 个）/);
  assert.equal(spawned.length, 2);
  assert.equal(isDiscarded(spawned[0]), false, '动作刚完成、服务端还没生成实体时不能提前误标');
  assert.equal(isDiscarded(spawned[1]), false);
  // 模拟服务端在 toss 回包之后若干 tick 才异步生成实体：一条走 entitySpawn，一条只进实体表靠 tick 扫描。
  await new Promise((resolve) => setTimeout(resolve, 10));
  bot.entities[String(spawned[0].id)] = spawned[0];
  bot.emit('entitySpawn', spawned[0]);
  assert.equal(isDiscarded(spawned[0]), true);
  await new Promise((resolve) => setTimeout(resolve, 10));
  bot.entities[String(spawned[1].id)] = spawned[1];
  bot.emit('physicsTick');
  assert.equal(isDiscarded(spawned[1]), true);
  assert.equal(isDiscarded(existing), false, '原有附近掉落不被误标');
  assert.deepEqual(
    nearbyDrops(bot as never, 8).map((entry) => entry.entity.id),
    [90],
  );
  assert.deepEqual(observations.get(INV_SCOPE_KEY, 'inv:36'), { name: 'dirt', count: 3 });
  assert.equal(bot.listenerCount('entitySpawn'), 0, '预期实体全部观察完毕后释放监听');
  assert.equal(bot.listenerCount('physicsTick'), 0);
  // 之后同位置出现的新掉落是另一个实体，身份不同，不延续免疫。
  const later = { id: 200, name: 'item', position: { x: 0.5, y: 64, z: 0.5 } };
  bot.entities['200'] = later;
  bot.emit('entitySpawn', later);
  assert.equal(isDiscarded(later), false, '免疫绑定实体身份，不按位置延续');
});

test('背包 discard：失败不标记任何实体也不留监听；无新实体时回执不阻塞且断开清理监听', async () => {
  const dirt = makeSlotItem({ name: 'dirt', count: 5 });
  const slots: Array<any> = new Array(46).fill(null);
  slots[36] = dirt;
  const existing = { id: 90, name: 'item', position: { x: 0, y: 64, z: 0 } };
  const failing = eventBot({
    inventory: { items: () => slots.slice(5).filter((entry) => entry != null), slots },
    entities: { '90': existing },
    tossStack: async () => {
      throw new Error('toss boom');
    },
  });
  const observations = new ObservationStore();
  recordPlayerObservations(failing, observations);
  const prims = makePrimitives(failing, { observations });
  const failed = (await prims.inventory?.({ op: 'discard', slot: 'inv:36' }, context().ctx)) ?? '';
  assert.match(failed, /失败：toss boom/);
  assert.equal(isDiscarded(existing), false, '丢弃失败不误标附近实体');
  assert.equal(failing.listenerCount('entitySpawn'), 0, '失败路径不残留监听');

  // 成功但服务端不生成实体：回执立即返回，不阻塞；监听在 bot 断开时清理。
  const quiet = eventBot({
    inventory: { items: () => slots.slice(5).filter((entry) => entry != null), slots },
    entities: {},
    tossStack: async (item: any) => {
      const idx = slots.findIndex((entry: any) => entry === item);
      if (idx >= 0) slots[idx] = null;
    },
  });
  const quietObservations = new ObservationStore();
  recordPlayerObservations(quiet, quietObservations);
  const quietPrims = makePrimitives(quiet, { observations: quietObservations });
  const started = Date.now();
  const ok = (await quietPrims.inventory?.({ op: 'discard', slot: 'inv:36' }, context().ctx)) ?? '';
  assert.match(ok, /丢掉了 inv:36 dirt×5/);
  assert.ok(Date.now() - started < 1_000, '服务端不生成实体时也不能阻塞回执');
  assert.equal(Object.values(quiet.entities).filter((entity: any) => isDiscarded(entity)).length, 0);
  assert.ok(quiet.listenerCount('entitySpawn') >= 1, '无新实体时等待异步生成');
  quiet.emit('end');
  assert.equal(quiet.listenerCount('entitySpawn'), 0, 'bot 断开后清理 entitySpawn 监听');
  assert.equal(quiet.listenerCount('physicsTick'), 0, 'bot 断开后清理实体表扫描监听');
  assert.equal(quiet.listenerCount('end'), 0);
  assert.equal(quiet.listenerCount('kicked'), 0);
});

test('inventory：count 只有 discard 用，equip/consume 给了 count 显式拒绝且不执行', async () => {
  const bread = { name: 'bread', count: 2, slot: 38 };
  const helmet = { name: 'diamond_helmet', count: 1, slot: 28 };
  const slots: Array<any> = new Array(46).fill(null);
  slots[38] = bread;
  slots[28] = helmet;
  let equipped = 0;
  let consumed = 0;
  const bot = baseBot({
    inventory: { items: () => [bread, helmet], slots },
    equip: async () => {
      equipped += 1;
    },
    consume: async () => {
      consumed += 1;
    },
  });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });
  const { ctx } = context();

  // 旧实现静默忽略 count：模型以为按数量生效了。现在显式拒绝，且不触发任何动作。
  const equipRejected = (await prims.inventory?.({ op: 'equip', slot: 'inv:28', count: 2 }, ctx)) ?? '';
  assert.match(equipRejected, /equip 不接受 count：只有 discard 支持按数量丢弃，收到 2。/);
  const consumeRejected = (await prims.inventory?.({ op: 'consume', slot: 'inv:38', count: 1 }, ctx)) ?? '';
  assert.match(consumeRejected, /consume 不接受 count：只有 discard 支持按数量丢弃，收到 1。/);
  assert.equal(equipped, 0, '拒绝不触发 equip');
  assert.equal(consumed, 0, '拒绝不触发 consume');
  assert.equal(bread.count, 2);
  assert.equal(slots[28]?.name, 'diamond_helmet');
});

test('背包快照守卫：未观察（含空槽）拒绝；观察后变化或变空拒绝且不修改；只有已观察的空槽报空', async () => {
  const dirt = { name: 'dirt', count: 10, slot: 12 };
  const slots: Array<any> = new Array(46).fill(null);
  slots[12] = dirt;
  let consumed = 0;
  const equipped: string[] = [];
  const tosses: unknown[] = [];
  const clicks: number[] = [];
  const bot = baseBot({
    inventory: { items: () => [dirt], slots },
    equip: async (item: any) => {
      equipped.push(item.name);
    },
    consume: async () => {
      consumed += 1;
    },
    tossStack: async (item: unknown) => {
      tosses.push(item);
    },
    clickWindow: async (slot: number) => {
      clicks.push(slot);
    },
  });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });
  const { ctx } = context();

  // 未观察：整次拒绝，不触发 equip/consume。
  const cold = makePrimitives(bot, { observations: new ObservationStore() });
  const unobserved = (await cold.inventory?.({ op: 'consume', slot: 'inv:12' }, ctx)) ?? '';
  assert.match(unobserved, /还没有观察过 inv:12，请先看快照或清点容器。/);
  assert.equal(consumed, 0);
  assert.deepEqual(equipped, []);

  // 观察后槽位变化（模拟反射换手）：dirt×10 → bread×3，拒绝且不修改。
  slots[12] = { name: 'bread', count: 3, slot: 12 };
  const changed = (await prims.inventory?.({ op: 'consume', slot: 'inv:12' }, ctx)) ?? '';
  assert.match(changed, /槽位 inv:12 已变化：上次看到 dirt×10，现在是 bread×3。/);
  assert.equal(consumed, 0, '拒绝不触发 consume');
  assert.deepEqual(equipped, [], '拒绝不触发 equip');
  assert.equal(slots[12]?.name, 'bread', '拒绝不修改槽位');

  // 观察后槽位变空（模拟死亡掉落/反射丢弃）：守卫报"已变化"，不是"是空的"。
  slots[12] = null;
  const emptied = (await prims.inventory?.({ op: 'consume', slot: 'inv:12' }, ctx)) ?? '';
  assert.match(emptied, /槽位 inv:12 已变化：上次看到 dirt×10，现在是 空。/);
  assert.equal(consumed, 0, '拒绝不触发 consume');
  assert.equal(slots[12], null, '拒绝不修改槽位');

  // 未观察的空槽：守卫先拒绝（还没有观察过），不是"是空的"。
  const coldEmpty = (await cold.inventory?.({ op: 'discard', slot: 'inv:31' }, ctx)) ?? '';
  assert.match(coldEmpty, /还没有观察过 inv:31，请先看快照或清点容器。/);

  // 已观察的空槽：守卫放行（观察到就是空），才报"是空的"，不发起丢弃动作。
  const empty = (await prims.inventory?.({ op: 'discard', slot: 'inv:30' }, ctx)) ?? '';
  assert.match(empty, /槽位 inv:30 是空的。/);
  assert.deepEqual(tosses, [], '空槽不触发 tossStack');
  assert.deepEqual(clicks, [], '空槽不触发 clickWindow');
});

test('背包反射来源：无观察记录也能消费成功（守卫绕过）', async () => {
  const bread = { name: 'bread', count: 2, slot: 38 };
  const slots: Array<any> = new Array(46).fill(null);
  slots[38] = bread;
  let consumed = 0;
  const bot = baseBot({
    inventory: { items: () => [bread], slots },
    equip: async () => {},
    consume: async () => {
      consumed += 1;
    },
  });
  const observations = new ObservationStore(); // 空观察库：从未观察过
  const prims = makePrimitives(bot, { observations });
  const reflexCtx: ActionContext = {
    signal: new AbortController().signal,
    origin: 'reflex',
    checkpoint: () => {},
  };

  const text = (await prims.inventory?.({ op: 'consume', slot: 'inv:38' }, reflexCtx)) ?? '';
  assert.match(text, /吃\/喝了 inv:38 bread/);
  assert.equal(consumed, 1);
  // 成功后照常刷新观察记录。
  assert.deepEqual(observations.get(INV_SCOPE_KEY, 'inv:38'), { name: 'bread', count: 2 });
});

/* ── 守卫观测：每次守卫拒绝/避开目标留一条结构化记录（"哪道守卫触发得少"的数据源） ── */

test('守卫观测：mineBlock 各拒绝各落一条（承重脚下 / 够不着 / 挖不动）', async () => {
  const notes: Array<{ guard: string; detail: string }> = [];
  const observe = { onGuard: (note: { guard: string; detail: string }) => notes.push(note) };

  const footingBot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    blockAt: () => ({
      name: 'stone',
      position: { x: 0, y: 63, z: 0 },
      boundingBox: 'block',
      diggable: true,
      hardness: 1.5,
    }),
    heldItem: null,
    lookAt: async () => {},
    dig: async () => {},
  });
  await makePrimitives(footingBot, observe).mineBlock?.({ x: 0, y: 63, z: 0 }, context().ctx);
  assert.ok(
    notes.some((n) => n.guard === 'footing'),
    '脚下承重方块 → footing',
  );

  const reachBot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    blockAt: () => ({ name: 'stone', position: { x: 100, y: 64, z: 0 }, diggable: true, hardness: 1.5 }),
    lookAt: async () => {},
    dig: async () => {},
  });
  await makePrimitives(reachBot, observe).mineBlock?.({ x: 100, y: 64, z: 0 }, context().ctx);
  assert.ok(
    notes.some((n) => n.guard === 'reach'),
    '太远够不着 → reach',
  );

  const liquidBot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    blockAt: () => ({ name: 'water', position: { x: 1, y: 64, z: 0 }, boundingBox: 'empty' }),
    lookAt: async () => {},
    dig: async () => {},
  });
  await makePrimitives(liquidBot, observe).mineBlock?.({ x: 1, y: 64, z: 0 }, context().ctx);
  assert.ok(
    notes.some((n) => n.guard === 'dig-refusal'),
    '液体目标 → dig-refusal',
  );
});

test('守卫观测：collectBlock 避开会引液的目标落 dig-liquid 记录', async () => {
  const notes: Array<{ guard: string; detail: string }> = [];
  const dugAt: Array<{ x: number; y: number; z: number }> = [];
  const bot = liquidTrapBot(dugAt, 1) as any;
  const prims = makePrimitives(bot, { onGuard: (note) => notes.push(note) });
  const text = await prims.collectBlock?.({ type: 'iron_ore', count: 1 }, context().ctx);
  assert.equal(dugAt.length, 0);
  assert.ok(
    notes.some((n) => n.guard === 'dig-liquid'),
    '避开会引水的目标 → dig-liquid',
  );
  assert.match(text ?? '', /避开 1 个/);
});

test('守卫观测：collectBlock 扫描里留下挖不动的目标落 dig-refusal 记录', async () => {
  const notes: Array<{ guard: string; detail: string }> = [];
  const orePos = { x: 20, y: 64, z: 0 };
  const bot = {
    entity: { position: { x: 0.5, y: 64, z: 0.5 } },
    registry: { itemsByName: {}, blocksByName: { iron_ore: { id: 15 } } },
    findBlocks: () => [orePos],
    blockAt: (p: { x: number; y: number; z: number }) =>
      p.x === orePos.x && p.y === orePos.y
        ? { name: 'bedrock', position: orePos }
        : { name: 'stone', boundingBox: 'block' },
    inventory: { items: () => [], slots: [] },
  } as any;
  const prims = makePrimitives(bot, { onGuard: (note) => notes.push(note) });
  const text = await prims.collectBlock?.({ type: 'iron_ore', count: 1 }, context().ctx);
  assert.match(text ?? '', /都挖不动/);
  assert.ok(
    notes.some((n) => n.guard === 'dig-refusal'),
    '挖不动的目标 → dig-refusal',
  );
});

test('守卫观测：consume 非食物拒绝落 non-food 记录', async () => {
  const notes: Array<{ guard: string; detail: string }> = [];
  const slots: any[] = new Array(46).fill(null);
  slots[12] = { name: 'stone', count: 1, slot: 12 };
  const bot = baseBot({
    inventory: {
      items: () => [{ name: 'stone', count: 1, slot: 12 }],
      slots,
    },
  });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations, onGuard: (note) => notes.push(note) });
  const text = (await prims.inventory?.({ op: 'consume', slot: 'inv:12' }, context().ctx)) ?? '';
  assert.match(text, /不能直接吃/);
  assert.ok(
    notes.some((n) => n.guard === 'non-food'),
    '非食物 → non-food',
  );
});

test('mineBlock：水在更上方隔着空气柱，挖开后也会流到头上时拒绝', async () => {
  const stone = { name: 'stone', boundingBox: 'block', position: { x: 0, y: 66, z: 0 }, diggable: true, hardness: 1.5 };
  const bot = baseBot({
    entity: { position: { x: 0.5, y: 64, z: 0.5 } },
    heldItem: null,
    lookAt: async () => {},
    dig: async () => {},
    blockAt: (pos: any) => {
      const x = Math.floor(pos.x);
      const y = Math.floor(pos.y);
      const z = Math.floor(pos.z);
      if (x === 0 && y === 66 && z === 0) return stone; // 目标
      if (x === 0 && y === 68 && z === 0) return { name: 'water', boundingBox: 'empty' }; // 隔一格空气的上方水源
      if (y <= 63) return { name: 'stone', boundingBox: 'block' }; // 地面
      return { name: 'air', boundingBox: 'empty' };
    },
  });
  const prims = makePrimitives(bot);
  const { ctx } = context();
  const text = await prims.mineBlock?.({ x: 0, y: 66, z: 0 }, ctx);
  assert.match(text ?? '', /水会流到你头上/);
  assert.match(text ?? '', /会被淹/);
});

test('守卫观测：观测钩子失败不影响动作本身', async () => {
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    blockAt: () => ({
      name: 'stone',
      position: { x: 0, y: 63, z: 0 },
      boundingBox: 'block',
      diggable: true,
      hardness: 1.5,
    }),
    heldItem: null,
    lookAt: async () => {},
    dig: async () => {},
  });
  const prims = makePrimitives(bot, {
    onGuard: () => {
      throw new Error('观测钩子失败');
    },
  });
  const text = (await prims.mineBlock?.({ x: 0, y: 63, z: 0 }, context().ctx)) ?? '';
  assert.match(text, /脚下的承重方块/, '观测失败不能吞掉拒绝本身');
});

test('挖方块：脚下的非固体植物（short_grass）不是承重方块，可以挖', async () => {
  let dug = false;
  const target = { x: 7, y: 64, z: -1 };
  const air = { name: 'air', boundingBox: 'empty' };
  const bot = baseBot({
    entity: { position: { x: 7.4, y: 64, z: -0.2 } },
    blockAt: (pos: { x: number; y: number; z: number }) =>
      pos.x === target.x && pos.y === target.y && pos.z === target.z
        ? {
            name: 'short_grass',
            position: target,
            boundingBox: 'empty',
            canHarvest: () => true,
            diggable: true,
            hardness: 0,
          }
        : air,
    heldItem: null,
    inventory: { items: () => [], slots: [] },
    lookAt: async () => {},
    dig: async () => {
      dug = true;
    },
  });
  const prims = makePrimitives(bot);
  const text = await prims.mineBlock?.({ x: target.x, y: target.y, z: target.z }, context().ctx);
  assert.equal(dug, true, 'short_grass 不该被当成承重方块拦截');
  assert.doesNotMatch(text ?? '', /承重方块/);
});

test('placeBlock：目标被占时返回附近可放置位置', async () => {
  let placed = 0;
  const bot = placeBot({
    entity: { position: { x: 0.5, y: 64, z: 0.5 } },
    blockAt: (pos: { x: number; y: number; z: number }) => {
      if (pos.x === 2 && pos.y === 64 && pos.z === 0) {
        return { name: 'air', boundingBox: 'empty', position: { ...pos } };
      }
      return { name: 'stone', boundingBox: 'block', position: { ...pos } };
    },
    placeBlock: async () => {
      placed += 1;
    },
  });
  const prims = makePrimitives(bot);
  const text = await prims.placeBlock(
    { slot: 'inv:13', type: 'dirt', x: 1, y: 64, z: 0, descriptions: '放 dirt' },
    context().ctx,
  );
  assert.equal(placed, 0);
  assert.match(text ?? '', /已经有 stone，不能再放 dirt/);
  assert.match(text ?? '', /附近可放置位置/);
  assert.match(text ?? '', /\(2,64,0\)/);
});

test('goTo：一步没动时回执说“原地没动”而不是“从 A 到 A”', async () => {
  const bot = baseBot({ entity: { position: { x: 0, y: 64, z: 0 } }, health: 20 });
  attachFakeBaritone(bot, { onGoal: failGoto() });
  const prims = makePrimitives(bot);
  const text = await prims.goTo?.({ x: 5, y: 64, z: 0 }, context().ctx);
  assert.match(text ?? '', /原地没动/);
  assert.match(text ?? '', /还差 5\.0 格/);
});

test('goTo：小幅移动仍在原整格时回执不说“从 A 到 A”', async () => {
  const entity = { position: { x: 0, y: 64, z: 0 } };
  const bot = baseBot({ health: 20, entity });
  attachFakeBaritone(bot, {
    onGoal: failGoto((_goal, _fixture, b) => {
      // 真机每次 tick 换新 Vec3；原地替换新对象才能表达“动了一点但整格坐标没变”
      b.entity.position = { x: 0.6, y: 64, z: 0 };
    }),
  });
  const prims = makePrimitives(bot);
  const text = await prims.goTo?.({ x: 5, y: 64, z: 0 }, context().ctx);
  assert.match(text ?? '', /仍在 \(0,64,0\) 附近（位移 0\.6 格）/);
  assert.doesNotMatch(text ?? '', /从 \(0,64,0\) 到 \(0,64,0\)/);
});

test('合成：自动补材料超过 4 种时说明完整列出全部变化，不截断', async () => {
  const ingredientIds = [11, 12, 13, 14, 15];
  const itemNames: Record<number, string> = { 1: 'raw', 58: 'crafting_table', 99: 'target' };
  for (const [index, id] of ingredientIds.entries()) itemNames[id] = `mid${index + 1}`;
  const items: Record<number, { name: string }> = {};
  for (const [id, name] of Object.entries(itemNames)) items[Number(id)] = { name };
  const recipes: Record<number, any[]> = {};
  for (const id of ingredientIds) {
    recipes[id] = [
      {
        delta: [
          { id: 1, count: -1 },
          { id, count: 1 },
        ],
        result: { id, count: 1 },
      },
    ];
  }
  recipes[99] = [
    {
      delta: [...ingredientIds.map((id) => ({ id, count: -1 })), { id: 99, count: 1 }],
      result: { id: 99, count: 1 },
    },
  ];
  const inventory: Array<{ name: string; count: number; slot: number }> = [
    { name: 'crafting_table', count: 1, slot: 36 },
    { name: 'raw', count: 5, slot: 37 },
  ];
  const craft = async (recipe: any, times: number): Promise<void> => {
    for (const delta of recipe.delta as Array<{ id: number; count: number }>) {
      const name = itemNames[delta.id]!;
      const entry = inventory.find((candidate) => candidate.name === name);
      if (entry == null) inventory.push({ name, count: delta.count * times, slot: 40 });
      else entry.count += delta.count * times;
    }
    for (let index = inventory.length - 1; index >= 0; index -= 1) {
      if (inventory[index]!.count <= 0) inventory.splice(index, 1);
    }
  };
  const countOf = (name: string): number =>
    inventory.filter((entry) => entry.name === name).reduce((sum, entry) => sum + entry.count, 0);
  const materialOk = (recipe: any): boolean =>
    (recipe.delta as Array<{ id: number; count: number }>).every(
      (delta) => countOf(itemNames[delta.id]!) + delta.count >= 0,
    );
  const bot = baseBot({
    registry: {
      items,
      itemsByName: Object.fromEntries(Object.entries(itemNames).map(([id, name]) => [name, { id: Number(id) }])),
      blocksByName: { crafting_table: { id: 58 } },
    },
    inventory: { items: () => inventory, slots: [] },
    recipesFor: (id: number) => (recipes[id] ?? []).filter(materialOk),
    recipesAll: (id: number) => recipes[id] ?? [],
    craft,
    findBlock: () => null,
  });
  const prims = makePrimitives(bot);
  const text = await prims.craft?.({ item: 'target', count: 1 }, context().ctx);
  assert.match(text ?? '', /自动补材料/);
  for (const name of ['mid1', 'mid2', 'mid3', 'mid4', 'mid5']) {
    assert.ok((text ?? '').includes(name), `自动补材料说明应包含 ${name}`);
  }
});

test('useBlock：水源上拿空桶真正装水并如实回执', async () => {
  const events: string[] = [];
  const bot = baseBot({
    blockAt: (pos: { x: number; y: number; z: number }) => ({ name: 'water', metadata: 0, position: pos }),
    heldItem: { name: 'bucket', count: 1, slot: 36 },
    lookAt: async () => {
      events.push('lookAt');
    },
    activateItem: () => {
      events.push('activateItem');
      bot.heldItem = { name: 'water_bucket', count: 1, slot: 36 };
    },
    activateBlock: async () => {
      events.push('activateBlock');
    },
  });
  const prims = makePrimitives(bot);
  const text = await prims.useBlock?.({ x: 1, y: 62, z: 0 }, context().ctx);
  assert.equal(text, '舀起了水：水桶已拿在手上（1,62,0）');
  assert.deepEqual(events, ['lookAt', 'activateItem'], '不能走 activateBlock');
});

test('useBlock：流动水/手里不是空桶时不触发右键且如实说明', async () => {
  const events: string[] = [];
  const mk = (block: { name: string; metadata?: number }, heldItem: unknown) =>
    baseBot({
      blockAt: (pos: any) => ({ ...block, position: pos }),
      heldItem,
      lookAt: async () => {
        events.push('lookAt');
      },
      activateItem: () => {
        events.push('activateItem');
      },
      activateBlock: async () => {
        events.push('activateBlock');
      },
    });
  const flow = await makePrimitives(mk({ name: 'water', metadata: 1 }, { name: 'bucket' })).useBlock?.(
    { x: 1, y: 62, z: 0 },
    context().ctx,
  );
  assert.match(flow ?? '', /流动水舀不进桶/);
  assert.match(flow ?? '', /未右键/);
  assert.doesNotMatch(flow ?? '', /右键了/);
  const noBucket = await makePrimitives(mk({ name: 'lava', metadata: 0 }, null)).useBlock?.(
    { x: 1, y: 62, z: 0 },
    context().ctx,
  );
  assert.match(noBucket ?? '', /不是空桶/);
  assert.match(noBucket ?? '', /未右键/);
  assert.doesNotMatch(noBucket ?? '', /右键了/);
  assert.deepEqual(events, [], '两种情况都不触发 lookAt/activateItem/activateBlock');
});

test('useBlock：读不到水/岩浆 metadata 时如实报未装桶、未右键，不触发交互', async () => {
  const cases: Array<{ name: 'water' | 'lava'; metadata?: unknown }> = [
    { name: 'water', metadata: undefined },
    { name: 'lava', metadata: Number.NaN },
    { name: 'water', metadata: '' },
    { name: 'lava', metadata: false },
  ];
  for (const { name, metadata } of cases) {
    const events: string[] = [];
    const bot = baseBot({
      blockAt: (pos: { x: number; y: number; z: number }) => ({ name, position: pos, metadata }),
      heldItem: { name: 'bucket', count: 1, slot: 36 },
      lookAt: async () => {
        events.push('lookAt');
      },
      activateItem: () => {
        events.push('activateItem');
      },
      activateBlock: async () => {
        events.push('activateBlock');
      },
    });
    const text = await makePrimitives(bot).useBlock?.({ x: 1, y: 62, z: 0 }, context().ctx);
    assert.match(text ?? '', /读不到方块状态数据/, `${name} metadata=${String(metadata)}`);
    assert.match(text ?? '', /未装桶/);
    assert.match(text ?? '', /未右键/);
    assert.doesNotMatch(text ?? '', /右键了/, '没有执行右键，回执不能说右键了');
    assert.deepEqual(events, [], '未触发 lookAt/activateItem/activateBlock');
  }
});

test('useBlock：普通方块仍 activateBlock 并原样回执，自动关闭打开的窗口', async () => {
  let activated = 0;
  const closed: unknown[] = [];
  const handlers: Array<{ event: string; listener: (window: unknown) => void }> = [];
  const currentWindow = { id: 1 };
  const block = { name: 'crafting_table', position: { x: 1, y: 64, z: 0 } };
  const bot = baseBot({
    blockAt: () => block,
    once: (event: string, listener: (window: unknown) => void) => {
      handlers.push({ event, listener });
    },
    currentWindow,
    closeWindow: (window: unknown) => {
      closed.push(window);
    },
    activateBlock: async (b: unknown) => {
      activated += 1;
      assert.equal(b, block);
    },
  });
  const text = await makePrimitives(bot).useBlock?.({ x: 1, y: 64, z: 0 }, context().ctx);
  assert.equal(text, '右键了 crafting_table（1,64,0）');
  assert.equal(activated, 1);
  const listener = handlers.find((h) => h.event === 'windowOpen')?.listener;
  assert.ok(listener != null, '必须监听 windowOpen 自动关窗');
  const opened = { id: 2 };
  listener(opened);
  assert.ok(closed.includes(opened), 'windowOpen 打开的窗口必须立即关闭');
  assert.ok(closed.includes(currentWindow), 'finally 里的 closeContainer 也必须关闭当前窗口');
});

test('合成：服务器抛出的已知英文错误翻译成中文并保留原始原因', async () => {
  const bot = baseBot({
    findBlock: () => ({ name: 'crafting_table' }),
    recipesFor: () => [{ result: { count: 1 } }],
    craft: async () => {
      throw new Error('missing ingredient');
    },
  });
  const text = await makePrimitives(bot).craft?.({ item: 'oak_planks', count: 1 }, context().ctx);
  assert.match(text ?? '', /^合成 oak_planks 失败：材料不够/);
  assert.match(text ?? '', /missing ingredient/);

  const tableBot = baseBot({
    findBlock: () => ({ name: 'crafting_table' }),
    recipesFor: () => [{ result: { count: 1 } }],
    craft: async () => {
      throw new Error('Recipe requires craftingTable, but one was not supplied: []');
    },
  });
  const tableText = await makePrimitives(tableBot).craft?.({ item: 'oak_planks', count: 1 }, context().ctx);
  assert.match(tableText ?? '', /需要工作台/);
  assert.match(tableText ?? '', /Recipe requires craftingTable/);
});

/* ── 未知≠默认放行：读不到数据时如实报告/拒绝，不猜 64、不静态兜底、不冒充击杀 ── */

/** 造一个没有 stackSize 字段的槽位物品（模拟客户端/数据源读不到堆叠上限）。 */
function itemWithoutStackSize(name: string, count: number, type = 999): FakeSlotItem {
  const item = makeSlotItem({ name, count, type });
  delete (item as { stackSize?: number }).stackSize;
  return item;
}

test('攻击：目标从实体表消失时立即如实报丢失，不冒充击杀', async () => {
  let reads = 0;
  const target: any = { id: 7, name: 'zombie', isValid: true, position: { x: 1, y: 64, z: 0 } };
  const entities: Record<string, unknown> = {};
  Object.defineProperty(entities, '7', {
    enumerable: true,
    configurable: true,
    get: () => (++reads === 1 ? target : undefined),
  });
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    entities,
    inventory: { items: () => [], slots: [] },
    heldItem: null,
    lookAt: async () => {},
    attack: async () => {},
  });
  attachFakeBaritone(bot);
  const text = await makePrimitives(bot).attack?.({ entityId: 7 }, context().ctx);
  assert.match(text ?? '', /已丢失/);
  assert.match(text ?? '', /无法确认是否死亡/);
  assert.doesNotMatch(text ?? '', /打死了/);
  assert.doesNotMatch(text ?? '', /90 秒/);
});

test('攻击：超出 128 格视野按丢失去向如实收尾，不发起追击', async () => {
  const target: any = { id: 7, name: 'zombie', isValid: true, health: 20, position: { x: 200, y: 64, z: 0 } };
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    entities: { 7: target },
    inventory: { items: () => [], slots: [] },
    heldItem: null,
  });
  const fixture = attachFakeBaritone(bot);
  const text = await makePrimitives(bot).attack?.({ entityId: 7 }, context().ctx);
  assert.match(text ?? '', /已丢失/);
  assert.match(text ?? '', /超出 128 格|跑出 128 格/);
  assert.doesNotMatch(text ?? '', /打死了/);
  assert.equal(fixture.customGoalProcess.setGoalAndPathCalls.length, 0, '超出视野不发起追击');
});

test('攻击：收到 entityDead 事件才算确认死亡并报击杀（health 未归零也能确认）', async () => {
  const handlers = new Map<string, Array<(...args: unknown[]) => void>>();
  const target: any = { id: 7, name: 'zombie', isValid: true, health: 20, position: { x: 1, y: 64, z: 0 } };
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    entities: { 7: target },
    inventory: { items: () => [], slots: [] },
    heldItem: null,
    lookAt: async () => {},
    attack: async () => {
      for (const handler of handlers.get('entityHurt') ?? []) handler(target);
      for (const handler of handlers.get('entityDead') ?? []) handler(target);
    },
    on: (name: string, handler: (...args: unknown[]) => void) => {
      const list = handlers.get(name) ?? [];
      list.push(handler);
      handlers.set(name, list);
    },
    removeListener: (name: string, handler: (...args: unknown[]) => void) => {
      const list = handlers.get(name) ?? [];
      handlers.set(
        name,
        list.filter((entry) => entry !== handler),
      );
    },
  });
  attachFakeBaritone(bot);
  const text = await makePrimitives(bot).attack?.({ entityId: 7 }, context().ctx);
  assert.match(text ?? '', /打死了 zombie#7/);
  assert.match(text ?? '', /命中 1 次/);
  assert.equal(handlers.get('entityDead')?.length ?? 0, 0, '结束后要移除监听');
  assert.equal(handlers.get('entityHurt')?.length ?? 0, 0, '结束后要移除命中监听');
});

test('攻击：苦力怕引爆时副手有盾先停手举盾，metadata 解除后继续打', async () => {
  const swings: string[] = [];
  let raised = 0;
  let lowered = 0;
  let lookedAtCreeper = false;
  const target: any = {
    id: 9,
    name: 'creeper',
    isValid: true,
    health: 2,
    metadata: { 16: 1 },
    position: { x: 2, y: 64, z: 0 },
  };
  const offhandSlot = 45;
  const slots: any[] = new Array(46).fill(null);
  slots[offhandSlot] = { name: 'shield', count: 1, slot: offhandSlot };
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    entities: { 9: target },
    inventory: { items: () => [slots[offhandSlot]], slots },
    getEquipmentDestSlot: () => offhandSlot,
    heldItem: null,
    lookAt: async (point: any) => {
      if (Math.abs(point.x - 2) < 0.01 && point.y === 65) lookedAtCreeper = true;
    },
    activateItem: (offhand?: boolean) => {
      if (offhand === true) raised += 1;
    },
    deactivateItem: () => {
      lowered += 1;
    },
    attack: async () => {
      assert.equal(target.metadata[16], 0, '引爆状态解除后才挥击');
      swings.push(target.id);
      target.health = 0;
    },
  });
  attachFakeBaritone(bot);
  const prims = makePrimitives(bot);
  const aborter = new AbortController();
  const timer = setTimeout(() => {
    target.metadata[16] = 0;
  }, 120);
  const text = await prims.attack?.({ entityId: 9 }, { signal: aborter.signal, checkpoint: () => {} });
  clearTimeout(timer);
  assert.equal(raised, 1, '引爆时举盾一次');
  assert.ok(lookedAtCreeper, '引爆时看向苦力怕');
  assert.equal(lowered, 1, '引爆状态解除后放下盾');
  assert.equal(swings.length, 1);
  assert.match(text ?? '', /打死了 creeper#9/);
});

test('攻击：挥击冷却按主手武器真实攻速（4.0 攻速约 250ms 一次）', async () => {
  const swingTimes: number[] = [];
  const target: any = { id: 7, name: 'zombie', isValid: true, health: 100, position: { x: 1, y: 64, z: 0 } };
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    entities: { 7: target },
    inventory: { items: () => [{ name: 'netherite_hoe', slot: 36 }], slots: [] },
    heldItem: { name: 'netherite_hoe', slot: 36 },
    lookAt: async () => {},
    attack: async () => {
      swingTimes.push(Date.now());
    },
  });
  attachFakeBaritone(bot);
  const { ctx, aborter } = context();
  const pending = makePrimitives(bot).attack?.({ entityId: 7 }, ctx);
  const deadline = Date.now() + 800;
  while (swingTimes.length < 2 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  aborter.abort();
  const text = await pending;
  assert.ok(swingTimes.length >= 2, '冷却结束后应继续挥击');
  const gap = swingTimes[1]! - swingTimes[0]!;
  // netherite_hoe 原版攻速 4.0 → 完整充能 250ms；不能按 50ms 观察节拍连挥。
  assert.ok(gap >= 230, `两次挥击间隔 ${gap}ms 应接近 250ms 充能`);
  assert.match(text ?? '', /被打断/);
});

test('攻击：追近目标寻路证明无路时如实报失败并停手', async () => {
  const target: any = { id: 7, name: 'zombie', isValid: true, health: 20, position: { x: 10, y: 64, z: 0 } };
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    entities: { 7: target },
    inventory: { items: () => [], slots: [] },
    heldItem: null,
    lookAt: async () => {},
  });
  const fixture = attachFakeBaritone(bot, { onGoal: failGoto() });
  const text = await makePrimitives(bot).attack?.({ entityId: 7 }, context().ctx);
  assert.match(text ?? '', /失败：.*NoPath/);
  assert.ok(fixture.pathingBehavior.forceCancelCalls >= 1);
});

test('攻击：苦力怕引爆但副手没有盾时不举盾，照常近战', async () => {
  let raised = 0;
  let swings = 0;
  const target: any = {
    id: 9,
    name: 'creeper',
    isValid: true,
    health: 1,
    metadata: { 16: 1 },
    position: { x: 2, y: 64, z: 0 },
  };
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    entities: { 9: target },
    inventory: { items: () => [], slots: [] },
    heldItem: null,
    lookAt: async () => {},
    activateItem: () => {
      raised += 1;
    },
    attack: async () => {
      swings += 1;
      target.health = 0;
    },
  });
  attachFakeBaritone(bot);
  const text = await makePrimitives(bot).attack?.({ entityId: 9 }, context().ctx);
  assert.equal(raised, 0, '没有盾就不举盾');
  assert.equal(swings, 1);
  assert.match(text ?? '', /打死了 creeper#9/);
});

test('攻击：追击途中取消立刻停手并返回被打断', async () => {
  const target: any = { id: 7, name: 'zombie', isValid: true, health: 20, position: { x: 10, y: 64, z: 0 } };
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    entities: { 7: target },
    inventory: { items: () => [], slots: [] },
    heldItem: null,
    lookAt: async () => {},
  });
  const fixture = attachFakeBaritone(bot, { onGoal: () => {} });
  const { ctx, aborter } = context();
  const pending = makePrimitives(bot).attack?.({ entityId: 7 }, ctx);
  await new Promise((resolve) => setTimeout(resolve, 10));
  aborter.abort();
  const text = await pending;
  assert.match(text ?? '', /打 zombie#7 被打断/);
  assert.ok(fixture.pathingBehavior.forceCancelCalls >= 1, '取消后停掉追击移动');
  assert.equal(fixture.customGoalProcess.isActive(), false);
});

test('攻击：目标在 3.0–3.5 格时继续跟随（GoalNear 2）而不是提前停步', async () => {
  const target: any = { id: 7, name: 'zombie', isValid: true, health: 20, position: { x: 3.2, y: 64, z: 0 } };
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    entities: { 7: target },
    inventory: { items: () => [], slots: [] },
    heldItem: null,
    lookAt: async () => {},
    attack: async () => {},
  });
  const fixture = attachFakeBaritone(bot, { onGoal: () => {} });
  const { ctx, aborter } = context();
  const pending = makePrimitives(bot).attack?.({ entityId: 7 }, ctx);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const goals = fixture.customGoalProcess.setGoalAndPathCalls.filter((goal) => goal != null);
  assert.equal(goals.length, 1, '同一格只下发一次跟随目标');
  assert.deepEqual((goals[0] as any).toJSON(), { type: 'GoalNear', x: 3, y: 64, z: 0, range: 2 });
  assert.equal(fixture.pathingBehavior.forceCancelCalls, 0, '进入 3.5 格攻击边界不得提前停步');
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(
    fixture.customGoalProcess.setGoalAndPathCalls.filter((goal) => goal != null).length,
    1,
    '不每 tick 重发同一目标',
  );
  aborter.abort();
  const text = await pending;
  assert.match(text ?? '', /被打断/);
});

test('攻击：目标跨格移动时重设跟随目标', async () => {
  const target: any = { id: 7, name: 'zombie', isValid: true, health: 20, position: { x: 3.2, y: 64, z: 0 } };
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    entities: { 7: target },
    inventory: { items: () => [], slots: [] },
    heldItem: null,
    lookAt: async () => {},
    attack: async () => {},
  });
  const fixture = attachFakeBaritone(bot, { onGoal: () => {} });
  const { ctx, aborter } = context();
  const pending = makePrimitives(bot).attack?.({ entityId: 7 }, ctx);
  const deadline = Date.now() + 500;
  const goalsNow = () => fixture.customGoalProcess.setGoalAndPathCalls.filter((goal) => goal != null);
  while (goalsNow().length < 1 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(goalsNow().length, 1);
  target.position = { x: 4.5, y: 64, z: 0 };
  while (goalsNow().length < 2 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(goalsNow().length, 2, '目标跨格后重设一次目标');
  assert.deepEqual((goalsNow()[1] as any).toJSON(), { type: 'GoalNear', x: 4, y: 64, z: 0, range: 2 });
  aborter.abort();
  const text = await pending;
  assert.match(text ?? '', /被打断/);
});

test('攻击：进入 2.5 格内原地攻击，不发起跟随移动', async () => {
  let swings = 0;
  const target: any = { id: 7, name: 'zombie', isValid: true, health: 20, position: { x: 2, y: 64, z: 0 } };
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    entities: { 7: target },
    inventory: { items: () => [], slots: [] },
    heldItem: null,
    lookAt: async () => {},
    attack: async () => {
      swings += 1;
      target.health = 0;
    },
  });
  const fixture = attachFakeBaritone(bot);
  const text = await makePrimitives(bot).attack?.({ entityId: 7 }, context().ctx);
  assert.equal(swings, 1);
  assert.equal(fixture.customGoalProcess.setGoalAndPathCalls.length, 0, '已在停手距离内不发起跟随');
  assert.match(text ?? '', /打死了 zombie#7/);
});

test('攻击：目标被击退变远后重新跟随', async () => {
  let swings = 0;
  const target: any = { id: 7, name: 'zombie', isValid: true, health: 100, position: { x: 2, y: 64, z: 0 } };
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    entities: { 7: target },
    inventory: { items: () => [], slots: [] },
    heldItem: null,
    lookAt: async () => {},
    attack: async () => {
      swings += 1;
      if (swings === 1) target.position = { x: 4, y: 64, z: 0 };
    },
  });
  const fixture = attachFakeBaritone(bot);
  const { ctx, aborter } = context();
  const pending = makePrimitives(bot).attack?.({ entityId: 7 }, ctx);
  const deadline = Date.now() + 800;
  const goalsNow = () => fixture.customGoalProcess.setGoalAndPathCalls.filter((goal) => goal != null);
  while (goalsNow().length < 1 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(swings >= 1);
  assert.deepEqual((goalsNow()[0] as any).toJSON(), { type: 'GoalNear', x: 4, y: 64, z: 0, range: 2 });
  aborter.abort();
  const text = await pending;
  assert.match(text ?? '', /被打断/);
});

test('攻击：bot.attack 返回永不 resolve 的 Promise 时 Stop 不卡死', async () => {
  let attackCalls = 0;
  const target: any = { id: 7, name: 'zombie', isValid: true, health: 20, position: { x: 1, y: 64, z: 0 } };
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    entities: { 7: target },
    inventory: { items: () => [], slots: [] },
    heldItem: null,
    lookAt: async () => {},
    attack: () => {
      attackCalls += 1;
      return new Promise<void>(() => {});
    },
  });
  attachFakeBaritone(bot);
  const { ctx, aborter } = context();
  const pending = makePrimitives(bot).attack?.({ entityId: 7 }, ctx);
  const deadline = Date.now() + 500;
  while (attackCalls === 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(attackCalls, 1);
  aborter.abort();
  const text = await Promise.race([
    pending,
    new Promise<string>((_, reject) => setTimeout(() => reject(new Error('Stop 卡在 bot.attack')), 1_000)),
  ]);
  assert.match(text ?? '', /被打断/);
});

test('攻击：bot.lookAt 返回永不 resolve 的 Promise 时 Stop 不卡死', async () => {
  let swings = 0;
  const target: any = { id: 7, name: 'zombie', isValid: true, health: 20, position: { x: 1, y: 64, z: 0 } };
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    entities: { 7: target },
    inventory: { items: () => [], slots: [] },
    heldItem: null,
    lookAt: () => new Promise<void>(() => {}),
    attack: async () => {
      swings += 1;
    },
  });
  attachFakeBaritone(bot);
  const { ctx, aborter } = context();
  const pending = makePrimitives(bot).attack?.({ entityId: 7 }, ctx);
  await new Promise((resolve) => setTimeout(resolve, 20));
  aborter.abort();
  const text = await Promise.race([
    pending,
    new Promise<string>((_, reject) => setTimeout(() => reject(new Error('Stop 卡在 bot.lookAt')), 1_000)),
  ]);
  assert.match(text ?? '', /被打断/);
  assert.equal(swings, 0);
});

test('攻击：追击途中掉血立即停手并返回中止回执，不再挥击', async () => {
  let swings = 0;
  const target: any = { id: 7, name: 'zombie', isValid: true, health: 20, position: { x: 10, y: 64, z: 0 } };
  const bot = baseBot({
    health: 20,
    entity: { position: { x: 0, y: 64, z: 0 } },
    entities: { 7: target },
    inventory: { items: () => [], slots: [] },
    heldItem: null,
    lookAt: async () => {},
    attack: async () => {
      swings += 1;
    },
  });
  const fixture = attachFakeBaritone(bot, { onGoal: () => {} });
  const pending = makePrimitives(bot).attack?.({ entityId: 7 }, context().ctx);
  await new Promise((resolve) => setTimeout(resolve, 10));
  bot.health = 16;
  const text = await pending;
  assert.match(text ?? '', /中止攻击：.*掉血/);
  assert.match(text ?? '', /20 → 16/);
  assert.equal(swings, 0, '掉血中止后不得继续挥击');
  assert.ok(fixture.pathingBehavior.forceCancelCalls >= 1);
});

test('攻击：entityHurt 来自其他实体时不计入我方命中', async () => {
  const handlers = new Map<string, Array<(...args: unknown[]) => void>>();
  const target: any = { id: 7, name: 'zombie', isValid: true, health: 20, position: { x: 1, y: 64, z: 0 } };
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    entities: { 7: target },
    inventory: { items: () => [], slots: [] },
    heldItem: null,
    lookAt: async () => {},
    attack: async () => {
      for (const handler of handlers.get('entityHurt') ?? []) handler(target, { id: 99 });
      for (const handler of handlers.get('entityDead') ?? []) handler(target);
    },
    on: (name: string, handler: (...args: unknown[]) => void) => {
      const list = handlers.get(name) ?? [];
      list.push(handler);
      handlers.set(name, list);
    },
    removeListener: (name: string, handler: (...args: unknown[]) => void) => {
      const list = handlers.get(name) ?? [];
      handlers.set(
        name,
        list.filter((entry) => entry !== handler),
      );
    },
  });
  attachFakeBaritone(bot);
  const text = await makePrimitives(bot).attack?.({ entityId: 7 }, context().ctx);
  assert.match(text ?? '', /打死了 zombie#7/);
  assert.match(text ?? '', /命中 0 次/);
});

test('攻击：寻路未就绪时拒绝并说明原因，不发起攻击', async () => {
  let swings = 0;
  const target: any = { id: 7, name: 'zombie', isValid: true, health: 20, position: { x: 1, y: 64, z: 0 } };
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    entities: { 7: target },
    inventory: { items: () => [], slots: [] },
    heldItem: null,
    lookAt: async () => {},
    attack: async () => {
      swings += 1;
    },
  });
  attachFakeBaritone(bot, { ready: false });
  const text = await makePrimitives(bot).attack?.({ entityId: 7 }, context().ctx);
  assert.match(text ?? '', /寻路不可用/);
  assert.match(text ?? '', /尚未就绪/);
  assert.equal(swings, 0);
});

test('挖方块：方块缺少 canHarvest 与 harvestTools 时如实拒绝，不默认放行', async () => {
  let dug = false;
  const held = { name: 'stone_pickaxe', type: 1, slot: 36 };
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    blockAt: () => ({
      name: 'iron_ore',
      position: { x: 1, y: 64, z: 0 },
      boundingBox: 'block',
      diggable: true,
      hardness: 3,
    }),
    heldItem: held,
    inventory: { items: () => [held], slots: [] },
    lookAt: async () => {},
    dig: async () => {
      dug = true;
    },
  });
  const text = await makePrimitives(bot).mineBlock?.({ x: 1, y: 64, z: 0 }, context().ctx);
  assert.match(text ?? '', /无法确认/);
  assert.match(text ?? '', /未挖掘/);
  assert.equal(dug, false, '读不到收获判定时不能裸挖');
});

test('挖方块：canHarvest 抛错时不当作可收获', async () => {
  let dug = false;
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    blockAt: () => ({
      name: 'iron_ore',
      position: { x: 1, y: 64, z: 0 },
      boundingBox: 'block',
      diggable: true,
      hardness: 3,
      canHarvest: () => {
        throw new Error('canHarvest exploded');
      },
    }),
    heldItem: null,
    inventory: { items: () => [], slots: [] },
    lookAt: async () => {},
    dig: async () => {
      dug = true;
    },
  });
  const text = await makePrimitives(bot).mineBlock?.({ x: 1, y: 64, z: 0 }, context().ctx);
  assert.match(text ?? '', /无法确认/);
  assert.equal(dug, false);
});

test('挖方块：没有 canHarvest 时按可靠 harvestTools 数据换工具并允许挖掘', async () => {
  let dug = false;
  const pick = { name: 'stone_pickaxe', type: 1, slot: 37 };
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    blockAt: (pos: { x: number; y: number; z: number }) =>
      pos.x === 1 && pos.y === 64 && pos.z === 0
        ? {
            name: 'iron_ore',
            position: { x: 1, y: 64, z: 0 },
            boundingBox: 'block',
            harvestTools: { 1: true },
            diggable: true,
            hardness: 3,
          }
        : { name: 'air', boundingBox: 'empty', position: pos },
    heldItem: null,
    inventory: { items: () => [pick], slots: [] },
    equip: async (item: { name: string; type: number }) => {
      bot.heldItem = item;
    },
    lookAt: async () => {},
    dig: async () => {
      dug = true;
    },
  });
  const text = await makePrimitives(bot).mineBlock?.({ x: 1, y: 64, z: 0 }, context().ctx);
  assert.equal(dug, true, 'harvestTools 表明石镐能收获，应换工具后挖掘');
  assert.equal(bot.heldItem?.name, 'stone_pickaxe');
  assert.match(text ?? '', /挖掉了 iron_ore/);
});

test('收集：无法确认收获数据时如实失败，不裸挖', async () => {
  let dug = false;
  const pos = { x: 1, y: 64, z: 0 };
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    findBlocks: (options: { count: number }) => [pos].slice(0, options.count),
    blockAt: (p: { x: number; y: number; z: number }) =>
      p.x === pos.x ? { name: 'iron_ore', position: pos, boundingBox: 'block', diggable: true, hardness: 3 } : null,
    inventory: { items: () => [], slots: [] },
    dig: async () => {
      dug = true;
    },
  });
  attachFakeBaritone(bot);
  const text = await makePrimitives(bot).collectBlock?.({ type: 'iron_ore', count: 1 }, context().ctx);
  assert.match(text ?? '', /失败：无法确认/);
  assert.equal(dug, false);
});

test('挖方块：脚下方块读不到 boundingBox 时如实拒绝，不当作实体也不放行', async () => {
  let dug = false;
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    blockAt: () => ({ name: 'stone', position: { x: 0, y: 63, z: 0 }, diggable: true, hardness: 1.5 }),
    heldItem: null,
    inventory: { items: () => [], slots: [] },
    lookAt: async () => {},
    dig: async () => {
      dug = true;
    },
  });
  const text = await makePrimitives(bot).mineBlock?.({ x: 0, y: 63, z: 0 }, context().ctx);
  assert.match(text ?? '', /无法确认/);
  assert.match(text ?? '', /承重/);
  assert.equal(dug, false);
});

test('挖方块：读不到自身位置时拒绝判断脚下承重，不挖掘', async () => {
  let dug = false;
  const bot = baseBot({
    entity: { position: null },
    blockAt: () => ({
      name: 'stone',
      position: { x: 1, y: 64, z: 0 },
      boundingBox: 'block',
      canHarvest: () => true,
      diggable: true,
      hardness: 1.5,
    }),
    heldItem: null,
    inventory: { items: () => [], slots: [] },
    lookAt: async () => {},
    dig: async () => {
      dug = true;
    },
  });
  const text = await makePrimitives(bot).mineBlock?.({ x: 1, y: 64, z: 0 }, context().ctx);
  assert.match(text ?? '', /读不到自身位置|无法确认/);
  assert.equal(dug, false);
});

test('合成：recipesAll 抛错时如实报读取失败，不退回 recipesFor 也不当作没有配方', async () => {
  let recipesForCalls = 0;
  let craftCalls = 0;
  const bot = baseBot({
    inventory: { items: () => [], slots: [] },
    findBlock: () => ({ name: 'crafting_table' }),
    recipesAll: () => {
      throw new Error('registry exploded');
    },
    recipesFor: () => {
      recipesForCalls += 1;
      return [{ result: { count: 1 } }];
    },
    craft: async () => {
      craftCalls += 1;
    },
  });
  const text = await makePrimitives(bot).craft?.({ item: 'oak_planks', count: 1 }, context().ctx);
  assert.match(text ?? '', /读取合成配方失败/);
  assert.match(text ?? '', /recipesAll/);
  assert.match(text ?? '', /registry exploded/);
  assert.equal(recipesForCalls, 0, 'recipesAll 失败不退回只返回材料已够子集的 recipesFor');
  assert.equal(craftCalls, 0);
  assert.doesNotMatch(text ?? '', /没有这个物品的合成配方/);
});

test('合成：recipesFor 抛错或返回非列表时如实报读取失败，不当作没有配方', async () => {
  const make = (recipesFor: unknown) =>
    baseBot({
      inventory: { items: () => [], slots: [] },
      findBlock: () => ({ name: 'crafting_table' }),
      recipesFor,
    });
  const thrown = await makePrimitives(
    make(() => {
      throw new Error('recipe read failed');
    }),
  ).craft?.({ item: 'oak_planks', count: 1 }, context().ctx);
  assert.match(thrown ?? '', /读取合成配方失败/);
  assert.match(thrown ?? '', /recipesFor/);
  assert.match(thrown ?? '', /recipe read failed/);
  assert.doesNotMatch(thrown ?? '', /没有这个物品的合成配方/);

  const malformed = await makePrimitives(make(() => null)).craft?.({ item: 'oak_planks', count: 1 }, context().ctx);
  assert.match(malformed ?? '', /读取合成配方失败/);
  assert.match(malformed ?? '', /不是配方列表/);
  assert.doesNotMatch(malformed ?? '', /没有这个物品的合成配方/);
});

test('moveItem：源物品读不到堆叠上限时拒绝移动，不猜 64', async () => {
  const bot = makeSlotBot();
  bot.inventory.slots[12] = itemWithoutStackSize('dirt', 5);
  bot.inventory.slots[20] = null;
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });
  const text = await prims.moveItem({ op: 'move', from: 'inv:12', to: 'inv:20', descriptions: '移动' }, context().ctx);
  assert.match(text, /读不到源槽 inv:12 中 dirt 的堆叠上限/);
  assert.equal(bot.transferCalls.length, 0);
  assert.equal(bot.inventory.slots[12]?.count, 5);
  assert.equal(bot.inventory.slots[20], null);
});

test('moveItem：畸形 type（null/空串/false）不按 0 命中 air 的堆叠上限', async () => {
  for (const malformed of [null, '', false] as const) {
    const bot = makeSlotBot();
    (bot.registry.items as Record<string, unknown>)[0] = { name: 'air', stackSize: 64 };
    (bot.registry as unknown as { itemsArray?: unknown }).itemsArray = [{ name: 'air', stackSize: 64 }];
    const item = makeSlotItem({ name: 'dirt', count: 5, type: 999 });
    delete (item as { stackSize?: number }).stackSize;
    (item as { type: unknown }).type = malformed;
    bot.inventory.slots[12] = item;
    bot.inventory.slots[20] = null;
    const observations = new ObservationStore();
    recordPlayerObservations(bot, observations);
    const prims = makePrimitives(bot, { observations });
    const text =
      (await prims.moveItem({ op: 'move', from: 'inv:12', to: 'inv:20', descriptions: '移动' }, context().ctx)) ?? '';
    assert.match(text, /读不到源槽 inv:12 中 dirt 的堆叠上限/, `type=${String(malformed)} 应被拒绝`);
    assert.equal(bot.transferCalls.length, 0);
    assert.equal(bot.inventory.slots[12]?.count, 5);
    assert.equal(bot.inventory.slots[20], null);
  }
});

test('moveItem：物品对象缺 stackSize 时按注册表堆叠上限判定容量，不猜 64', async () => {
  const bot = makeSlotBot();
  (bot.registry.itemsByName as Record<string, unknown>).dirt = { id: 5, name: 'dirt', stackSize: 1 };
  (bot.registry.items as Record<string, unknown>)[5] = { name: 'dirt', stackSize: 1 };
  bot.inventory.slots[12] = itemWithoutStackSize('dirt', 2, 5);
  bot.inventory.slots[20] = itemWithoutStackSize('dirt', 1, 5);
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });
  const text = await prims.moveItem({ op: 'move', from: 'inv:12', to: 'inv:20', descriptions: '合并' }, context().ctx);
  assert.match(text, /目标槽 inv:20 已满/);
  assert.equal(bot.transferCalls.length, 0);
});

test('container loot：容器物品读不到堆叠上限时停止搬运并如实报告', async () => {
  const bot = makeSlotBot({
    blocks: { '1,64,0': { name: 'chest' } },
    containerSlots: [itemWithoutStackSize('dirt', 5)],
  });
  const prims = makePrimitives(bot);
  const text = await prims.container({ op: 'loot', coords: '1,64,0', descriptions: '全取' }, context().ctx);
  assert.match(text, /读不到 container:0 中 dirt 的堆叠上限/);
  assert.match(text, /剩余：\ncontainer:0=dirt×5/);
  assert.equal(bot.transferCalls.length, 0);
  assert.equal(bot.closedWindows.length, 1);
});

test('furnace smelt：原料读不到堆叠上限时如实拒绝投料，不猜 64', async () => {
  const bot = furnaceBot();
  bot.inventory.slots[12] = itemWithoutStackSize('iron_ore', 3);
  bot.inventory.slots[14] = makeSlotItem({ name: 'coal', count: 8 });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations, timeoutMs: 5_000 });
  const text = await prims.furnace(
    { op: 'smelt', input: 'inv:12', fuel: 'inv:14', descriptions: '烧炼' },
    context().ctx,
  );
  assert.match(text, /读不到.*iron_ore.*堆叠上限/);
  assert.match(text, /smelt 投料失败/);
  assert.equal(bot.transferCalls.length, 0);
});

test('furnace stop：炉内物品读不到堆叠上限时留在炉内并报告失败', async () => {
  const bot = furnaceBot();
  armFurnace(bot, (win) => {
    win.slots[2] = itemWithoutStackSize('iron_ingot', 3);
  });
  const observations = new ObservationStore();
  const prims = makePrimitives(bot, { observations });
  const text = (await prims.furnace!.stop!(context().ctx, smeltCheckpoint(true))) ?? '';
  assert.match(text, /读不到 furnace:output 中 iron_ingot 的堆叠上限/);
  assert.match(text, /留下：furnace:output=iron_ingot×3/);
  assert.equal(bot.transferCalls.length, 0);
  assert.deepEqual(observations.get(FURNACE_SCOPE, 'furnace:output'), { name: 'iron_ingot', count: 3 });
});

test('furnace smelt：产物与燃料读不到堆叠上限时不猜 64，不移动并如实报告', async () => {
  const bot = furnaceBot();
  bot.inventory.slots[12] = makeSlotItem({ name: 'iron_ore', count: 1 });
  bot.inventory.slots[14] = makeSlotItem({ name: 'coal', count: 1 });
  armFurnace(
    bot,
    (win) => {
      setTimeout(() => {
        if (win.slots[1] != null) delete (win.slots[1] as { stackSize?: number }).stackSize;
      }, 50);
    },
    { make: () => itemWithoutStackSize('iron_ingot', 1), delayMs: 300 },
  );
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations, timeoutMs: 5_000 });
  const text = await prims.furnace(
    { op: 'smelt', input: 'inv:12', fuel: 'inv:14', descriptions: '烧炼' },
    context().ctx,
  );
  assert.match(text, /等待：原料已全部烧完/);
  assert.match(text, /产物：读不到 furnace:output 中 iron_ingot 的堆叠上限/);
  assert.match(text, /燃料：读不到 furnace:fuel 中 coal 的堆叠上限/);
  assert.match(text, /留在 furnace:output/);
  assert.match(text, /留在 furnace:fuel/);
  assert.equal(bot.transferCalls.length, 2, '只投料两次；产物与燃料都没有被移动');
});

test('合成：count 非正整数显式拒绝，不静默变成 1 或 NaN', async () => {
  let craftCalls = 0;
  let recipeCalls = 0;
  const bot = baseBot({
    findBlock: () => ({ name: 'crafting_table' }),
    recipesFor: () => {
      recipeCalls += 1;
      return [{ result: { count: 1 } }];
    },
    craft: async () => {
      craftCalls += 1;
    },
  });
  const prims = makePrimitives(bot);
  for (const bad of [0, -1, 1.5, Number.NaN, '2', null]) {
    const text = (await prims.craft?.({ item: 'oak_planks', count: bad }, context().ctx)) ?? '';
    assert.match(text, /count 必须是正整数/, `count=${String(bad)} 应被拒绝`);
  }
  assert.equal(craftCalls, 0);
  assert.equal(recipeCalls, 0);
});

test('collectBlock：非法 count/radius 显式拒绝，不静默钳位或变默认', async () => {
  let findCalls = 0;
  let digCalls = 0;
  const bot = baseBot({
    findBlocks: () => {
      findCalls += 1;
      return [];
    },
    dig: async () => {
      digCalls += 1;
    },
  });
  const prims = makePrimitives(bot);
  const cases: Array<[Record<string, unknown>, RegExp]> = [
    [{ count: 0 }, /count 必须是 1–64 的整数，收到 0/],
    [{ count: 65 }, /count 必须是 1–64 的整数，收到 65/],
    [{ count: 1.5 }, /count 必须是 1–64 的整数/],
    [{ count: Number.NaN }, /count 必须是 1–64 的整数，收到 NaN/],
    [{ radius: 0 }, /radius 必须是 8–128 的整数，收到 0/],
    [{ radius: 200 }, /radius 必须是 8–128 的整数，收到 200/],
    [{ radius: 8.5 }, /radius 必须是 8–128 的整数/],
    [{ radius: Number.NaN }, /radius 必须是 8–128 的整数，收到 NaN/],
  ];
  for (const [extra, pattern] of cases) {
    const text = (await prims.collectBlock?.({ type: 'iron_ore', ...extra }, context().ctx)) ?? '';
    assert.match(text, pattern, `参数 ${JSON.stringify(extra)} 应被拒绝`);
  }
  assert.equal(findCalls, 0);
  assert.equal(digCalls, 0);
});

test('方块掉落：只读注册表真实 drops，不靠静态表或同名兜底', () => {
  const bot = baseBot({
    registry: {
      blocksByName: {
        stone: { id: 1, drops: [35] },
        glass: { id: 2, drops: [] },
        grass_block: { id: 3 },
        mystery: { id: 4, drops: [999] },
      },
      items: { 35: { name: 'cobblestone' } },
      itemsByName: {},
    },
  });
  assert.deepEqual(blockDropNames(bot, 'stone'), ['cobblestone']);
  assert.equal(blockDropNames(bot, 'glass'), null, '空 drops 且没有 blockLoot 时是未知，不是确认无掉落');
  assert.equal(blockDropNames(bot, 'grass_block'), null, '缺 drops 是未知，不退回静态表');
  assert.equal(blockDropNames(bot, 'mystery'), null, 'drop id 解析不出物品名是未知');
  assert.equal(blockDropNames(bot, 'nonexistent'), null);
});

test('方块掉落：blockLoot 优先于空 drops，真实掉落表为空才算确认无掉落', () => {
  const bot = baseBot({
    registry: {
      blocksByName: {
        oak_leaves: { id: 1, drops: [] },
        glass: { id: 2, drops: [] },
        seagrass: { id: 3, drops: [] },
        tall_grass: { id: 4, drops: [] },
        spawner: { id: 5, drops: [] },
        short_grass: { id: 6, drops: [] },
        brown_mushroom_block: { id: 7, drops: [0] },
      },
      blockLoot: {
        oak_leaves: {
          block: 'oak_leaves',
          drops: [
            { item: 'oak_leaves', dropChance: 0.5, stackSizeRange: [1, 1] },
            { item: 'oak_sapling', dropChance: 0.5, stackSizeRange: [1, 1] },
            { item: 'stick', dropChance: 1, stackSizeRange: [1, 1] },
            { item: 'apple', dropChance: 1, stackSizeRange: [1, 1] },
          ],
        },
        glass: {
          block: 'glass',
          drops: [{ item: 'glass', dropChance: 1, stackSizeRange: [1, 1], silkTouch: true }],
        },
        seagrass: { block: 'seagrass', drops: [{ item: 'seagrass', dropChance: 1, stackSizeRange: [1, 1] }] },
        tall_grass: {
          block: 'tall_grass',
          drops: [
            { item: 'grass', dropChance: 0.5, stackSizeRange: [2, 2] },
            { item: 'wheat_seeds', dropChance: 0.0625, stackSizeRange: [1, 1] },
          ],
        },
        spawner: { block: 'spawner', drops: [] },
        brown_mushroom_block: {
          block: 'brown_mushroom_block',
          drops: [
            { item: 'brown_mushroom_block', dropChance: 0.5, stackSizeRange: [1, 1], silkTouch: true },
            { item: 'brown_mushroom', dropChance: 0.5, stackSizeRange: [0, null], noSilkTouch: true },
          ],
        },
      },
      items: { 0: { name: 'air' } },
      itemsByName: {
        oak_leaves: { id: 1 },
        oak_sapling: { id: 2 },
        stick: { id: 3 },
        apple: { id: 4 },
        glass: { id: 5 },
        seagrass: { id: 6 },
        wheat_seeds: { id: 7 },
        short_grass: { id: 8 },
        brown_mushroom_block: { id: 9 },
        brown_mushroom: { id: 10 },
      },
    },
  });
  assert.deepEqual(blockDropNames(bot, 'oak_leaves'), ['oak_leaves', 'oak_sapling', 'stick', 'apple']);
  assert.deepEqual(blockDropNames(bot, 'glass'), ['glass'], '空 drops 的方块按 blockLoot 真实规则解析');
  assert.deepEqual(blockDropNames(bot, 'seagrass'), ['seagrass']);
  assert.deepEqual(
    blockDropNames(bot, 'brown_mushroom_block'),
    ['brown_mushroom_block', 'brown_mushroom'],
    'drops 含 id 0 时优先读真实掉落表',
  );
  assert.deepEqual(blockDropNames(bot, 'spawner'), [], '真实掉落表明确为空才算确认无掉落');
  assert.equal(blockDropNames(bot, 'tall_grass'), null, 'blockLoot 引用的物品名不在物品注册表里，无法按实际掉落计数');
  assert.equal(blockDropNames(bot, 'short_grass'), null, 'blockLoot 缺失且 drops 为空：未知而不是确认无掉落');
});

test('方块掉落：drops 里的 id 0（air）被过滤，过滤后为空仍是未知', () => {
  const bot = baseBot({
    registry: {
      blocksByName: {
        brown_mushroom_block: { id: 1, drops: [0] },
        resin_clump: { id: 2, drops: [0] },
        chorus_plant: { id: 3, drops: [0, 35] },
        malformed: { id: 4, drops: [{ id: null }, 35] },
      },
      items: { 0: { name: 'air' }, 35: { name: 'cobblestone' } },
      itemsByName: {},
    },
  });
  assert.equal(blockDropNames(bot, 'brown_mushroom_block'), null, '只有 air 的空 drops 是未知，不是确认无掉落');
  assert.equal(blockDropNames(bot, 'resin_clump'), null, '过滤 air 后为空按未知处理');
  assert.deepEqual(blockDropNames(bot, 'chorus_plant'), ['cobblestone'], '空气条目被过滤，真实掉落保留');
  assert.equal(blockDropNames(bot, 'malformed'), null, '畸形 drop id 不按 0/air 静默过滤，按未知处理');
});

test('收集：读不到或无法确定方块掉落数据时在挖前拒绝，不把空 drops 当确认 0', async () => {
  const pos = { x: 1, y: 64, z: 0 };
  const block = { name: 'iron_ore', position: pos, canHarvest: () => true, diggable: true, hardness: 3 };
  const registries: Array<{
    label: string;
    blocksByName: Record<string, unknown>;
    blockLoot?: Record<string, unknown>;
  }> = [
    { label: '缺 drops', blocksByName: { iron_ore: { id: 15 } } },
    { label: '空 drops 且无 blockLoot', blocksByName: { iron_ore: { id: 15, drops: [] } } },
    { label: 'drops 只有 id 0', blocksByName: { iron_ore: { id: 15, drops: [0] } } },
    {
      label: 'blockLoot 引用不存在的物品',
      blocksByName: { iron_ore: { id: 15, drops: [] } },
      blockLoot: {
        iron_ore: { block: 'iron_ore', drops: [{ item: 'missing_item', dropChance: 1, stackSizeRange: [1, 1] }] },
      },
    },
  ];
  for (const registry of registries) {
    let dug = 0;
    const bot = baseBot({
      entity: { position: { x: 0, y: 64, z: 0 } },
      registry: {
        itemsByName: {},
        items: { 0: { name: 'air' } },
        blocksByName: registry.blocksByName,
        blockLoot: registry.blockLoot,
      },
      findBlocks: (options: { count: number }) => [pos].slice(0, options.count),
      blockAt: (p: { x: number; y: number; z: number }) => (p.x === pos.x ? block : null),
      inventory: { items: () => [], slots: [] },
      dig: async () => {
        dug += 1;
      },
    });
    const text = await makePrimitives(bot).collectBlock?.({ type: 'iron_ore', count: 1 }, context().ctx);
    assert.match(text ?? '', /读不到.*掉落/, registry.label);
    assert.match(text ?? '', /未开始收集/, registry.label);
    assert.equal(dug, 0, `${registry.label}：挖前拒绝，不挖也不把掉落计 0`);
  }
});

test('背包 discard：槽位数量读不到时拒绝丢弃，不按 1 个或整叠猜测', async () => {
  let tossed = 0;
  let clicked = 0;
  const slots: Array<any> = new Array(46).fill(null);
  slots[36] = { name: 'dirt', slot: 36 }; // count 缺失
  const bot = baseBot({
    inventory: { items: () => [slots[36]], slots },
    tossStack: async () => {
      tossed += 1;
    },
    clickWindow: async () => {
      clicked += 1;
    },
  });
  const observations = new ObservationStore();
  recordPlayerObservations(bot, observations);
  const prims = makePrimitives(bot, { observations });
  const text = (await prims.inventory?.({ op: 'discard', slot: 'inv:36' }, context().ctx)) ?? '';
  assert.match(text, /数量读不到或无效/);
  assert.equal(tossed, 0);
  assert.equal(clicked, 0);
  assert.ok(slots[36] != null, '槽位内容原样未动');
});

test('useEntity：读不到自身或目标位置时拒绝，不跳过 4.5 格距离检查', async () => {
  for (const [selfPos, targetPos] of [
    [null, { x: 1, y: 64, z: 0, distanceTo: () => 1 }],
    [{ x: 0, y: 64, z: 0, distanceTo: () => 1 }, null],
  ] as const) {
    let used = 0;
    const bot = baseBot({
      entity: { position: selfPos },
      entities: { 7: { id: 7, name: 'cow', position: targetPos } },
      activateEntity: async () => {
        used += 1;
      },
    });
    const text = (await makePrimitives(bot).useEntity?.({ entityId: 7 }, context().ctx)) ?? '';
    assert.match(text, /读不到.*位置/);
    assert.match(text, /无法确认/);
    assert.equal(used, 0);
  }
});

test('挖方块：方块读不到 diggable/hardness 数据时如实拒绝，不默认可挖', async () => {
  let dug = false;
  const bot = baseBot({
    entity: { position: { x: 0, y: 64, z: 0 } },
    blockAt: () => ({
      name: 'stone',
      position: { x: 1, y: 64, z: 0 },
      boundingBox: 'block',
      canHarvest: () => true,
    }),
    heldItem: null,
    inventory: { items: () => [], slots: [] },
    lookAt: async () => {},
    dig: async () => {
      dug = true;
    },
  });
  const text = await makePrimitives(bot).mineBlock?.({ x: 1, y: 64, z: 0 }, context().ctx);
  assert.match(text ?? '', /读不到可挖掘性/);
  assert.equal(dug, false);
});

test('合成：配方缺少有效产出数量时如实报读取失败，不按 1 个算', async () => {
  let craftCalls = 0;
  const bot = baseBot({
    inventory: { items: () => [], slots: [] },
    findBlock: () => ({ name: 'crafting_table' }),
    recipesFor: () => [{ result: {}, delta: [] }],
    craft: async () => {
      craftCalls += 1;
    },
  });
  const text = await makePrimitives(bot).craft?.({ item: 'oak_planks', count: 1 }, context().ctx);
  assert.match(text ?? '', /产出数量/);
  assert.match(text ?? '', /读取合成配方失败/);
  assert.equal(craftCalls, 0);
});
