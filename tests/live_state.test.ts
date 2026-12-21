/** 快照采样与渲染：字段完整性、感知截断与截图引用。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderSnapshot, snapshotFromBot } from '../src/body/live_state.ts';

function blockAt(position: { x: number; y: number; z: number }): {
  name: string;
  light: number;
  skyLight: number;
  biome: { name: string };
  transparent: boolean;
} {
  const key = `${position.x},${position.y},${position.z}`;
  const special: Record<string, string> = {
    '8,62,-1': 'iron_ore',
    '9,62,-1': 'stone',
    '20,62,-1': 'lava',
    '10,64,-3': 'grass_block',
  };
  const name = special[key] ?? 'air';
  return { name, light: 0, skyLight: 15, biome: { name: 'plains' }, transparent: name === 'air' };
}

function fakeBot(): any {
  const slots: any[] = new Array(46).fill(null);
  slots[5] = { name: 'diamond_helmet', count: 1, slot: 5 };
  slots[36] = { name: 'oak_log', count: 3, slot: 36 };
  slots[37] = { name: 'stone', count: 12, slot: 37 };
  slots[44] = { name: 'cooked_beef', count: 2, slot: 44 };
  return {
    username: 'Bot',
    entity: {
      id: 1,
      position: { x: 10.4, y: 64, z: -3.2 },
      yaw: 0.5,
      pitch: -0.2,
      velocity: { x: 0.1, y: 0, z: 0.2 },
      onGround: true,
      height: 1.62,
      metadata: [],
      effects: [{ id: 1, amplifier: 0, duration: 200 }],
    },
    health: 18,
    food: 17,
    foodSaturation: 4.2,
    experience: { level: 7, progress: 0.3 },
    inventory: { slots },
    heldItem: { name: 'iron_pickaxe', count: 1, durabilityUsed: 20, maxDurability: 250, ...{ slot: 0 } },
    quickBarSlot: 0,
    game: { dimension: 'minecraft:overworld', gameMode: 'survival' },
    time: { timeOfDay: 6000, day: 3 },
    isRaining: false,
    currentWindow: null,
    registry: {
      itemsByName: { iron_pickaxe: { maxDurability: 250 } },
      effects: { '1': { id: 1, displayName: 'Speed' } },
    },
    getControlState: () => false,
    blockAt,
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 10.4, y: 64, z: -3.2 } },
      '5': { id: 5, name: 'zombie', position: { x: 13, y: 64, z: -3 } },
      '9': { id: 9, name: 'item', displayName: 'oak_log', position: { x: 11, y: 64, z: -4 } },
      '11': { id: 11, name: 'cow', position: { x: 12, y: 64, z: -4 } },
    },
  };
}

test('快照字段：身体/装备/背包/位置/环境/实体/方块/当前动作', () => {
  const state = snapshotFromBot(fakeBot(), '砍三棵树', 'mineBlock（工具，已经 3.2 秒）');

  assert.equal(state.body.health, 18);
  assert.equal(state.body.food, 17);
  assert.equal(state.body.saturation, 4.2);
  assert.equal(state.body.xpLevel, 7);
  assert.equal(state.body.onGround, true);
  assert.equal(state.body.effects[0], 'Speed I 10s');

  assert.deepEqual(
    state.held.mainHand,
    { slot: 36, held: true, name: 'iron_pickaxe', count: 1, durabilityUsed: 20, durabilityMax: 250 },
    '主手 = heldItem 结构化 + 身份字段（耐久来自 resolveMaxDurability 解析结果）；slot 是它所占的快捷栏绝对格',
  );
  assert.equal(state.held.mainHandDurabilityMax, 250);
  assert.equal(state.held.mainHandDurabilityUsed, 20);
  assert.deepEqual(state.held.armor, [{ slot: 5, held: false, name: 'diamond_helmet', count: 1 }]);

  assert.deepEqual(
    state.backpack.items.find((item) => item.slot === 36),
    { slot: 36, held: true, name: 'oak_log', count: 3 },
    '快捷栏当前格 held=true',
  );
  assert.deepEqual(
    state.backpack.items.find((item) => item.slot === 37),
    { slot: 37, held: false, name: 'stone', count: 12 },
  );
  assert.ok(
    state.backpack.items.some((item) => item.slot === 5 && item.name === 'diamond_helmet'),
    '护甲槽也要列出来',
  );
  assert.equal(state.backpack.freeSlots != null, true);

  assert.equal(state.position.dimension, 'minecraft:overworld');
  assert.equal('biome' in state.position, false, '群系在当前版本读不到，不再输出无效字段');
  assert.equal(state.position.speed, 4.47);
  assert.equal(state.body.inWater, false, '站在空气里 = 不在水里');

  assert.equal(state.environment.day, 3);
  assert.equal(state.environment.timeOfDay, 6000);
  assert.equal(state.environment.weather, 'Clear');

  const entityNames = state.entities.map((entity) => entity.name);
  assert.ok(entityNames.includes('zombie'));
  assert.ok(entityNames.includes('oak_log'), '掉落物用 displayName，不是 item#id');

  assert.ok(state.blocks.some((block) => block.name === 'iron_ore'));

  const zombie = state.entities.find((entity) => entity.name === 'zombie');
  const cow = state.entities.find((entity) => entity.name === 'cow');
  assert.equal(zombie?.power, 6, '僵尸战力 = 3 伤害/秒 × 20 血 / 10');
  assert.equal(cow?.power, undefined, '食物动物没有威胁值');
  assert.equal(state.entitiesPower, 6, '总战力只算敌对实体');
  assert.equal(state.selfPower, 10, '铁镐 DPS 4.8 × 有效血 20.45 / 10 ≈ 10');

  assert.equal(state.meta.currentAction, 'mineBlock（工具，已经 3.2 秒）');
  assert.equal(state.meta.gamemode, 'survival');
  assert.equal(state.goal, '砍三棵树');
});

test('矿脉合并（A4 方案 1）：26 邻域同名 flood-fill，每脉一条记录带格数与最近格', () => {
  const bot = fakeBot();
  delete bot.entities['5'];
  for (let i = 0; i < 20; i++) {
    bot.entities[String(100 + i)] = { id: 100 + i, name: 'zombie', position: { x: 10 + i, y: 64, z: -3 } };
  }
  const baseAt = bot.blockAt;
  bot.blockAt = (pos: { x: number; y: number; z: number }) => {
    if (pos.x >= 10 && pos.x < 30 && pos.y === 64 && pos.z === -3) return { ...baseAt(pos), name: 'iron_ore' };
    return baseAt(pos); // '8,62,-1' 也是 iron_ore（孤立一格）
  };
  const state = snapshotFromBot(bot, null, null);
  assert.equal(
    state.entities.filter((entity: { name: string }) => entity.name === 'zombie').length,
    20,
    '实体明细不截断',
  );
  const ironVeins = state.blocks.filter((block) => block.name === 'iron_ore');
  assert.equal(ironVeins.length, 2, '20 连格并成 1 脉，孤立 1 格另成 1 脉');
  const big = ironVeins.find((block) => (block.count ?? 1) === 20);
  assert.ok(big != null, '×20 脉存在');
  assert.deepEqual([big.x, big.y, big.z], [10, 64, -3], '最近格坐标');
  const text = renderSnapshot(state);
  assert.match(text, /zombie#119/);
  assert.match(text, /iron_ore 矿脉×20，最近格 \(10, 64, -3\)，距离 [\d.]+ 格/);
  assert.equal((text.match(/iron_ore，距离/g) ?? []).length, 0, '不再逐格列矿石');
});

test('矿脉合并：对角相邻也连成同脉（26 邻域含对角线）', () => {
  const bot = fakeBot(); // 基础夹具在 (8,62,-1) 已有一格 iron_ore
  const baseAt = bot.blockAt;
  bot.blockAt = (pos: { x: number; y: number; z: number }) => {
    // (9,63,-2) 与 (8,62,-1) 是 26 邻域里的对角相邻（x/y/z 各差 1）。
    if (pos.x === 9 && pos.y === 63 && pos.z === -2) return { ...baseAt(pos), name: 'iron_ore' };
    return baseAt(pos);
  };
  const state = snapshotFromBot(bot, null, null);
  const iron = state.blocks.filter((block) => block.name === 'iron_ore');
  assert.equal(iron.length, 1, '对角相邻也并进同一条脉');
  assert.equal(iron[0]?.count, 2);
  assert.deepEqual([iron[0]?.x, iron[0]?.y, iron[0]?.z], [9, 63, -2], '最近格是对角那格');
});

test('矿脉合并契约：深板岩变体按精确方块名独立成脉，非矿关键方块仍逐格', () => {
  // 相邻但不同名：coal_ore 与 deepslate_coal_ore 不合并。
  const bot = fakeBot();
  const baseAt = bot.blockAt;
  bot.blockAt = (pos: { x: number; y: number; z: number }) => {
    if (pos.y === 62 && pos.z === -1 && (pos.x === 8 || pos.x === 9)) {
      return { ...baseAt(pos), name: pos.x === 8 ? 'coal_ore' : 'deepslate_coal_ore' };
    }
    return baseAt(pos);
  };
  const state = snapshotFromBot(bot, null, null);
  const coal = state.blocks.filter((block) => block.name.endsWith('coal_ore'));
  assert.equal(coal.length, 2, '同名才合并：相邻的两种矿各自成脉');
  assert.deepEqual(coal.map((block) => block.count).sort(), [1, 1]);

  // 非矿关键方块：两个相邻箱子仍逐格列出（无 count，旧格式行）。
  const bot2 = fakeBot();
  const baseAt2 = bot2.blockAt;
  bot2.blockAt = (pos: { x: number; y: number; z: number }) => {
    if (pos.y === 62 && pos.z === -1 && (pos.x === 8 || pos.x === 9)) return { ...baseAt2(pos), name: 'chest' };
    return baseAt2(pos);
  };
  const state2 = snapshotFromBot(bot2, null, null);
  const chests = state2.blocks.filter((block) => block.name === 'chest');
  assert.equal(chests.length, 2, '非矿关键方块逐格保留');
  assert.ok(
    chests.every((block) => block.count == null),
    '逐格条目不带 count',
  );
  const text2 = renderSnapshot(state2);
  assert.match(text2, /chest，距离 [\d.]+ 格，坐标 \(8, 62, -1\)/);
  assert.match(text2, /chest，距离 [\d.]+ 格，坐标 \(9, 62, -1\)/);
});

test('液体扫描：报告最近的水/岩浆源方块，跳过流动液体', () => {
  const bot = fakeBot();
  bot.registry.blocksByName = { water: { id: 9 }, lava: { id: 11 } };
  const flowing = { name: 'water', position: { x: -50, y: -39, z: 20 }, getProperties: () => ({ level: 3 }) };
  const source = { name: 'water', position: { x: -50, y: -40, z: 20 }, getProperties: () => ({ level: 0 }) };
  const lava = { name: 'lava', position: { x: -45, y: -44, z: 22 }, getProperties: () => ({ level: 0 }) };
  bot.findBlocks = ({ matching }: { matching: number[] }) => {
    if (matching[0] === 9) return [flowing.position, source.position];
    if (matching[0] === 11) return [lava.position];
    return [];
  };
  const baseAt = bot.blockAt;
  bot.blockAt = (pos: { x: number; y: number; z: number }) => {
    if (pos.x === -50 && pos.z === 20) return pos.y === -39 ? flowing : source;
    if (pos.x === -45 && pos.z === 22) return lava;
    return baseAt(pos);
  };
  const text = renderSnapshot(snapshotFromBot(bot, null, null));
  assert.match(text, /寻找液体/);
  assert.match(text, /水 最近 [\d.]+ 格 \(-50, -40, 20\)/);
  assert.match(text, /岩浆 最近 [\d.]+ 格 \(-45, -44, 22\)/);
});

test('渲染：模型能看到的关键行都在', () => {
  const text = renderSnapshot(snapshotFromBot(fakeBot(), '砍三棵树', null));
  assert.match(text, /## 世界快照/);
  assert.match(text, /身体：血量 18\/20/);
  assert.match(text, /装备：手持 \*\[inv:36\]iron_pickaxe×1（耐久 20\/250）/);
  assert.match(text, /护甲 \[inv:5\]diamond_helmet×1/);
  assert.match(text, /背包：空位 33/);
  assert.match(text, /朝向 29°\/-11°/);
  assert.match(text, /环境：第 3 天/);
  assert.match(text, /zombie#5/);
  assert.match(text, /敌对总战力 6/);
  assert.match(text, /战力 6/);
  assert.match(text, /身体：.*战力 10/);
  assert.ok(text.length <= 800, `快照渲染 ${text.length} 字符，超出预算 800`);
  assert.match(text, /iron_ore 矿脉×1，最近格 \(8, 62, -1\)，距离 4.1 格/);
  assert.match(text, /动作 idle/);
  assert.match(text, /截图：无/);
});

test('截图引用：有图时渲染拍摄时间与这一帧的朝向', () => {
  const vision = {
    lastScreenshot: { file: 'screenshot_x', takenAt: Date.now() - 3000 },
    lastFrameView: { yaw: 0, pitch: -1.5 },
    lastFrameColor: null,
  };
  const state = snapshotFromBot(fakeBot(), null, null, vision);
  assert.equal(state.screenshot.ref?.file, 'screenshot_x');
  const text = renderSnapshot(state);
  assert.match(text, /截图：screenshot_x/);
  assert.match(text, /低头 86°，朝北/);
});

test('空 bot 也返回完整结构，不抛错', () => {
  const state = snapshotFromBot({}, null);
  assert.equal(state.body.health, null);
  assert.deepEqual(state.entities, []);
  assert.equal(state.backpack.synced, true);
  assert.match(renderSnapshot(state), /## 世界快照/);
});

test('合计：同名跨槽求和是结构化聚合；渲染文本保持 name×count 与 [inv:槽位] 装饰', () => {
  const bot = fakeBot();
  bot.inventory.slots = new Array(46).fill(null);
  bot.inventory.slots[36] = { name: 'oak_log', count: 3, slot: 36 };
  bot.inventory.slots[37] = { name: 'oak_log', count: 16, slot: 37 };
  const state = snapshotFromBot(bot, null, null);
  assert.deepEqual(
    state.backpack.items.filter((item) => item.name === 'oak_log').map((item) => item.count),
    [3, 16],
    'items 是结构化数据，数量直接可读',
  );
  const text = renderSnapshot(state);
  assert.match(text, /合计：oak_log×19/, '3+16=19：合计由数据求和，不解析文本');
  assert.match(
    text,
    /\*\[inv:36\]oak_log×3 \[inv:37\]oak_log×16/,
    '背包清单渲染：手持标记、inv 槽位地址、× 全部在渲染层产生',
  );
});

test('快照身份展示：同名 stack 的耐久/附魔/自定义名称在文本中可区分', () => {
  const bot = fakeBot();
  bot.inventory.slots[9] = {
    name: 'iron_pickaxe',
    count: 1,
    durabilityUsed: 37,
    maxDurability: 251,
    enchants: [{ name: 'efficiency', lvl: 4 }],
    customName: 'Mine',
  };
  bot.inventory.slots[10] = { name: 'iron_pickaxe', count: 1, durabilityUsed: 5, maxDurability: 251 };
  const text = renderSnapshot(snapshotFromBot(bot, null, null));
  assert.match(text, /\[inv:9\]iron_pickaxe×1（耐久 37\/251，efficiency IV，名称 "Mine"）/);
  assert.match(text, /\[inv:10\]iron_pickaxe×1（耐久 5\/251）/);
});

test('采样：1.21.4 组件形态附魔与自定义名称经注册表进入快照', () => {
  const bot = fakeBot();
  (bot as any).registry = { enchantments: { '8': { name: 'efficiency' } } };
  bot.inventory.slots = new Array(46).fill(null);
  bot.inventory.slots[9] = {
    name: 'iron_pickaxe',
    count: 1,
    slot: 9,
    components: [
      { type: 'enchantments', data: { enchantments: [{ id: 8, level: 4 }], showTooltip: true } },
      { type: 'custom_name', data: '{"text":"Mine"}' },
    ],
  };
  const state = snapshotFromBot(bot, null, null);
  const item = state.backpack.items.find((entry) => entry.slot === 9);
  assert.deepEqual(item?.enchantments, ['efficiency IV']);
  assert.equal(item?.customName, 'Mine');
});

test('快照标记：有详情物品带 +详情，合计行无标记', () => {
  const bot = fakeBot();
  bot.inventory.slots = new Array(46).fill(null);
  bot.inventory.slots[9] = {
    name: 'written_book',
    count: 1,
    slot: 9,
    components: [{ type: 'lore', data: ['{"text":"note"}'] }],
  };
  const text = renderSnapshot(snapshotFromBot(bot, null, null));
  assert.match(text, /\[inv:9\]written_book×1\+详情/);
  assert.match(text, /合计：written_book×1(?:\s|$)/);
  assert.ok(!/合计：.*\+详情/.test(text));
});

test('快照装备行：手持与护甲的详情物品带 +详情 标记', () => {
  // 回归：装备行（主手/护甲）经 readItemIdentity 派生 hasDetails，slotLabel→formatItemIdentity
  // 同样追加 +详情；此前只有背包行被测过，装备行标记只靠代码 inspection 保证。
  const bot = fakeBot();
  bot.inventory.slots = new Array(46).fill(null);
  bot.heldItem = {
    name: 'written_book',
    count: 1,
    components: [{ type: 'lore', data: ['{"text":"note"}'] }],
    slot: 0,
  };
  bot.inventory.slots[5] = {
    name: 'diamond_helmet',
    count: 1,
    slot: 5,
    components: [{ type: 'lore', data: ['{"text":"helm"}'] }],
  };
  const text = renderSnapshot(snapshotFromBot(bot, null, null));
  assert.match(text, /装备：手持 \*\[inv:36\]written_book×1\+详情/);
  assert.match(text, /护甲 \[inv:5\]diamond_helmet×1\+详情/);
});

test('快照字段：只报告是否在水里，不再暴露废的氧气值/姿势/群系占位', () => {
  const bot = fakeBot();
  const air = bot.blockAt;
  bot.blockAt = (pos: { x: number; y: number; z: number }) => {
    if (pos.x === 10 && pos.y === 64 && pos.z === -4) return { ...air(pos), name: 'water' };
    return air(pos);
  };
  const state = snapshotFromBot(bot, null, null);
  assert.equal(state.body.inWater, true, '脚格在水里 = 在水里');
  assert.equal('oxygen' in state.body, false, '氧气值在这个版本不可用，不展示');
  assert.equal('pose' in state.body, false, '姿势在当前版本读不到，不展示');
  const text = renderSnapshot(state);
  assert.match(text, /在水里/);
  assert.doesNotMatch(text, /氧气/);
  assert.doesNotMatch(text, /主世界，\?/);
  assert.doesNotMatch(text, /姿势 \?/);
});
