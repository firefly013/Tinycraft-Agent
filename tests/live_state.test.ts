/** 快照采样与渲染：字段完整性、感知截断与截图引用。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import {
  renderSnapshot,
  sampleNearbyPlayers,
  skyExposed,
  snapshotFromBot,
  threatContextFromScan,
} from '../src/body/live_state.ts';
import { ThreatTracker } from '../src/body/threat.ts';
import { PERCEPTION_RADIUS } from '../src/shared/live_state.ts';

const mcData = createRequire(import.meta.url)('minecraft-data')('1.21.4');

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
      eyeHeight: 1.62,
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

function airBlock(position?: { x?: number; y?: number; z?: number }): any {
  return { name: 'air', boundingBox: 'empty', position };
}

function snapshotBot(
  entities: Record<string, any>,
  options: { blockAt?: (pos: { x: number; y: number; z: number }) => any; categories?: Record<string, string> } = {},
): any {
  return {
    username: 'Bot',
    entity: { id: 1, position: { x: 0, y: 64, z: 0 }, eyeHeight: 1.62 },
    health: 20,
    food: 20,
    foodSaturation: 5,
    experience: { level: 0, progress: 0 },
    inventory: { slots: new Array(46).fill(null) },
    heldItem: null,
    quickBarSlot: 0,
    game: { dimension: 'minecraft:overworld', gameMode: 'survival' },
    time: { timeOfDay: 6000, day: 1 },
    isRaining: false,
    currentWindow: null,
    registry: {
      entitiesByName: Object.fromEntries(
        Object.entries(options.categories ?? {}).map(([name, category]) => [name, { category }]),
      ),
    },
    getControlState: () => false,
    blockAt: options.blockAt ?? ((pos: { x: number; y: number; z: number }) => airBlock(pos)),
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0, y: 64, z: 0 } },
      ...entities,
    },
  };
}

/** 在 x 处 65 层放一整面碰撞墙（挡住眼到眼视线）。 */
function wallAt(x: number): (pos: { x: number; y: number; z: number }) => any {
  return (pos) =>
    pos.x === x && pos.y === 65 ? { name: 'stone', boundingBox: 'block', position: pos } : airBlock(pos);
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
    '主手 = heldItem 结构化 + 身份字段（耐久经组件感知 readItemIdentity；slot 是它所占的快捷栏绝对格）',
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
  assert.equal(zombie?.power, 6.4, '僵尸战力 = 3 伤害/秒 × 含原版 2 点护甲的有效血 21.28 / 10 ≈ 6.4');
  assert.equal(zombie?.threat, true, '可见僵尸属于威胁集合');
  assert.equal(cow?.power, 0, '牛按原版属性伤害为 0 → 战力 0');
  assert.equal(cow?.threat, undefined, '食物动物不构成威胁，不标记 threat');
  assert.equal(state.entitiesPower, 6.4, '威胁总战力只算威胁实体');
  assert.equal(state.selfPower, 10, '铁镐 DPS 4.8 × 含钻石头盔护甲/韧性的有效血 20.09 / 10 ≈ 10');

  assert.equal(state.meta.currentAction, 'mineBlock（工具，已经 3.2 秒）');
  assert.equal(state.meta.gamemode, 'survival');
  assert.equal(state.goal, '砍三棵树');
});

test('快照：自身战力使用真实武器附魔、护甲韧性与状态效果', () => {
  const bot = snapshotBot({});
  bot.registry.enchantments = mcData.enchantments;
  bot.health = 20;
  bot.heldItem = {
    name: 'diamond_sword',
    count: 1,
    slot: 0,
    components: [
      {
        type: 'enchantments',
        data: { enchantments: [{ id: mcData.enchantmentsByName.sharpness.id, level: 5 }], showTooltip: true },
      },
    ],
  };
  bot.inventory.slots[6] = { name: 'diamond_chestplate', count: 1, slot: 6 };
  bot.entity.effects = { 4: { id: 4, amplifier: 0, duration: 200 } };
  const state = snapshotFromBot(bot, null, null);
  // 钻石剑 7 + 力量 I(+3) + 锋利 V(+3) = 13 伤害 × 1.6 = 20.8 DPS；
  // 钻石胸甲 8 护甲 / 2 韧性 → 单位伤害减伤 30.4%，20 血有效血 28.74 → 战力 60。
  assert.equal(state.selfPower, 60);
});

test('快照：墙后僵尸仍列出但不构成威胁，威胁总战力为 0', () => {
  const bot = snapshotBot({ '7': { id: 7, name: 'zombie', position: { x: 10, y: 64, z: 0 } } }, { blockAt: wallAt(5) });
  const state = snapshotFromBot(bot, null, null);
  const zombie = state.entities.find((entity) => entity.id === 7);
  assert.ok(zombie != null, '墙后僵尸仍在感知半径内列出');
  assert.notEqual(zombie.threat, true, '视线被墙挡住 → 不属于威胁集合');
  assert.equal('threat' in zombie, false, '非威胁实体省略 threat 字段');
  assert.equal(zombie.power, 6.4, '僵尸战力仍按真实/原版属性给出');
  assert.equal(state.entitiesPower, 0, '威胁总战力只算威胁实体');
  const text = renderSnapshot(state);
  assert.match(text, /实体：1 个，威胁总战力 0/);
  const zombieLine = text.split('\n').find((line) => line.includes('zombie#7'));
  assert.ok(zombieLine != null);
  assert.doesNotMatch(zombieLine, /威胁/);
});

test('快照：33 格已锁定僵尸进入实体列表并标记威胁', () => {
  const bot = snapshotBot({
    '7': {
      id: 7,
      name: 'zombie',
      position: { x: 33, y: 64, z: 0 },
      attributes: { 'minecraft:follow_range': { value: 35 } },
    },
  });
  const state = snapshotFromBot(bot, null, null);
  const zombie = state.entities.find((entity) => entity.id === 7);
  assert.ok(zombie != null, '33 格在感知半径外但仍是威胁 → 必须列出');
  assert.equal(zombie.distance, 33);
  assert.equal(zombie.threat, true);
  assert.equal(zombie.power, 6.4);
  assert.equal(state.entitiesPower, 6.4);
  const text = renderSnapshot(state);
  assert.match(text, /实体：1 个，威胁总战力 6\.4/);
  const zombieLine = text.split('\n').find((line) => line.includes('zombie#7'));
  assert.ok(zombieLine != null);
  assert.match(zombieLine, /威胁/);
});

test('快照：玩家用户名或掉落物显示名不能伪造怪物战力', () => {
  const bot = snapshotBot({
    '20': { id: 20, name: 'player', username: 'zombie', position: { x: 3, y: 64, z: 0 } },
    '21': { id: 21, name: 'item', displayName: 'zombie', position: { x: 4, y: 64, z: 0 } },
  });
  const state = snapshotFromBot(bot, null, null);
  const player = state.entities.find((entity) => entity.id === 20);
  const item = state.entities.find((entity) => entity.id === 21);
  assert.ok(player != null);
  assert.equal(player.name, 'zombie', '玩家用 username 作名字');
  assert.equal(player.tag, 'player');
  assert.equal(player.power, undefined, '玩家不赋战力');
  assert.notEqual(player.threat, true);
  assert.equal('threat' in player, false);
  assert.ok(item != null);
  assert.equal(item.name, 'zombie', '掉落物用 displayName 作名字');
  assert.equal(item.power, undefined, '掉落物显示名是 zombie 也不赋战力');
  assert.notEqual(item.threat, true);
  assert.equal('threat' in item, false);
  assert.equal(state.entitiesPower, 0);
});

test('快照：真实注册表 Hostile mobs 的未知生物进入威胁口径', () => {
  const bot = snapshotBot(
    {
      '30': {
        id: 30,
        name: 'breeze',
        position: { x: 5, y: 64, z: 0 },
        attributes: {
          'minecraft:max_health': { value: 30 },
          'minecraft:attack_damage': { value: 3 },
          'minecraft:follow_range': { value: 24 },
        },
      },
      '31': {
        id: 31,
        name: 'creaking',
        position: { x: 8, y: 64, z: 0 },
        attributes: {
          'minecraft:max_health': { value: 1 },
          'minecraft:attack_damage': { value: 3 },
          'minecraft:follow_range': { value: 32 },
        },
      },
    },
    { categories: { breeze: 'Hostile mobs', creaking: 'Hostile mobs' } },
  );
  const state = snapshotFromBot(bot, null, null);
  // 按 1.21.4 攻击档案：breeze 风弹 1 / 2.5s（hp30 → 1.2）；creaking 近战 3 / 2s（hp1 → 0.2）。
  for (const [id, expectedPower] of [
    [30, 1.2],
    [31, 0.2],
  ] as const) {
    const entity = state.entities.find((entry) => entry.id === id);
    assert.ok(entity != null);
    assert.equal(entity.threat, true, `${entity.name} 应进入威胁集合`);
    assert.equal(typeof entity.power, 'number');
    assert.equal(entity.power, expectedPower);
  }
  assert.equal(state.entitiesPower, 1.4);
});

test('快照：威胁总战力只汇总威胁实体', () => {
  const bot = snapshotBot(
    {
      '7': { id: 7, name: 'zombie', position: { x: 10, y: 64, z: 0 } },
      '8': { id: 8, name: 'zombie', position: { x: 4, y: 64, z: 0 } },
    },
    { blockAt: wallAt(5) },
  );
  const state = snapshotFromBot(bot, null, null);
  const walled = state.entities.find((entity) => entity.id === 7);
  const visible = state.entities.find((entity) => entity.id === 8);
  assert.ok(walled != null);
  assert.ok(visible != null);
  assert.notEqual(walled.threat, true);
  assert.equal(visible.threat, true);
  assert.equal(walled.power, 6.4);
  assert.equal(visible.power, 6.4);
  assert.equal(state.entitiesPower, 6.4, '只汇总可见威胁，不把墙后僵尸算进去');
  const text = renderSnapshot(state);
  assert.match(text, /实体：2 个，威胁总战力 6\.4/);
  const lines = text.split('\n');
  assert.doesNotMatch(lines.find((line) => line.includes('zombie#7')) ?? '', /威胁/);
  assert.match(lines.find((line) => line.includes('zombie#8')) ?? '', /威胁/);
});

test('快照：威胁扫描失败时 entitiesPower 为 null 且渲染未知，不从候选扫描补出 threat', () => {
  // 单次扫描访问半径外实体的 target 时抛错：威胁状态未知，不能显示成“威胁总战力 0”。
  const poison: any = { id: 99, name: 'zombie', position: { x: 50, y: 64, z: 0 } };
  Object.defineProperty(poison, 'target', {
    get() {
      throw new Error('threat scan failed');
    },
  });
  const bot = snapshotBot({
    '7': { id: 7, name: 'zombie', position: { x: 3, y: 64, z: 0 } },
    '99': poison,
  });
  const state = snapshotFromBot(bot, null, null);
  const zombie = state.entities.find((entity) => entity.id === 7);
  assert.ok(zombie != null);
  assert.equal('threat' in zombie, false, '威胁状态未知时不得从候选数据补出 threat');
  assert.equal(state.entitiesPower, null, '扫描失败/不可知 → 威胁总战力未知，不再显示 0');
  assert.equal(
    state.entities.some((entity) => entity.id === 99),
    false,
    '半径外非威胁实体不列出',
  );
  const text = renderSnapshot(state);
  assert.match(text, /实体：1 个，威胁总战力 \?/);
  assert.doesNotMatch(text, /威胁总战力 0/);
  const zombieLine = text.split('\n').find((line) => line.includes('zombie#7'));
  assert.ok(zombieLine != null);
  assert.doesNotMatch(zombieLine, /威胁/);
});

test('快照：方块不可读导致威胁未知时 entitiesPower 为 null 且渲染未知', () => {
  const bot = snapshotBot({ '7': { id: 7, name: 'zombie', position: { x: 3, y: 64, z: 0 } } }, { blockAt: () => null });
  const state = snapshotFromBot(bot, null, null);
  assert.equal(state.entitiesPower, null);
  assert.match(renderSnapshot(state), /实体：1 个，威胁总战力 \?/);
});

test('快照：单次威胁扫描，不重复局部+全局两次扫描', () => {
  let targetReads = 0;
  const zombie: any = { id: 7, name: 'zombie', position: { x: 3, y: 64, z: 0 } };
  Object.defineProperty(zombie, 'target', {
    get() {
      targetReads += 1;
      return undefined;
    },
  });
  const bot = snapshotBot({ '7': zombie });
  const state = snapshotFromBot(bot, null, null);
  assert.equal(targetReads, 1, '一次实体遍历即同时得到候选和威胁；旧实现局部+全局各扫一次');
  assert.equal(state.entitiesPower, 6.4);
  assert.equal(state.entities.find((entity) => entity.id === 7)?.threat, true);
});

test('快照：接收外部共享威胁上下文时不重复扫描', () => {
  let targetReads = 0;
  const zombie: any = { id: 7, name: 'zombie', position: { x: 3, y: 64, z: 0 } };
  Object.defineProperty(zombie, 'target', {
    get() {
      targetReads += 1;
      throw new Error('快照拿到外部上下文时不应再扫描威胁');
    },
  });
  const bot = snapshotBot({ '7': zombie });
  const state = snapshotFromBot(
    bot,
    null,
    null,
    null,
    threatContextFromScan({ candidates: [], threats: [], known: true }),
  );
  assert.equal(targetReads, 0);
  assert.equal(state.entitiesPower, 0);
  const zombieEntity = state.entities.find((entity) => entity.id === 7);
  assert.ok(zombieEntity != null);
  assert.equal('threat' in zombieEntity, false);
});

test('快照：威胁宽限与身体一致（共享 ThreatTracker 上下文）', () => {
  let walled = false;
  const bot = snapshotBot(
    { '7': { id: 7, name: 'zombie', position: { x: 10, y: 64, z: 0 } } },
    {
      blockAt: (pos: { x: number; y: number; z: number }) =>
        walled && pos.x === 5 && pos.y === 65 ? { name: 'stone', boundingBox: 'block', position: pos } : airBlock(pos),
    },
  );
  let now = 0;
  const tracker = new ThreatTracker(bot, { now: () => now });
  const sample = () =>
    snapshotFromBot(bot, null, null, null, threatContextFromScan(tracker.scanContext(PERCEPTION_RADIUS)));
  let state = sample();
  assert.equal(state.entities.find((entity) => entity.id === 7)?.threat, true);
  assert.equal(state.entitiesPower, 6.4);

  walled = true;
  now = 2000;
  state = sample();
  assert.equal(state.entities.find((entity) => entity.id === 7)?.threat, true, '视线丢失 2000ms 仍在宽限内');
  assert.equal(state.entitiesPower, 6.4);

  now = 3001;
  state = sample();
  assert.notEqual(state.entities.find((entity) => entity.id === 7)?.threat, true, '超过 3000ms 移除');
  assert.equal(state.entitiesPower, 0);
});

test('快照：特殊攻击生物按原版特殊攻击档案给出战力并标记威胁', () => {
  const bot = snapshotBot({
    '40': { id: 40, name: 'ghast', position: { x: 5, y: 64, z: 0 } },
    '41': { id: 41, name: 'shulker', position: { x: 8, y: 64, z: 0 } },
    '42': { id: 42, name: 'ender_dragon', position: { x: 12, y: 64, z: 0 } },
  });
  const state = snapshotFromBot(bot, null, null);
  for (const [id, name, power] of [
    [40, 'ghast', 5],
    [41, 'shulker', 3.7],
    [42, 'ender_dragon', 400],
  ] as const) {
    const entity = state.entities.find((entry) => entry.id === id);
    assert.ok(entity != null, `${name} 应进入实体列表`);
    assert.equal(entity.threat, true, `${name} 应属于威胁集合`);
    assert.equal(entity.power, power, `${name} 使用原版特殊攻击档案，不是保守伤害 3`);
  }
  assert.equal(state.entitiesPower, 408.7);
});

test('快照：中立/被动生物走后备属性路径，攻击速度换算为攻击间隔', () => {
  const bot = snapshotBot({
    '50': {
      id: 50,
      name: 'enderman',
      position: { x: 5, y: 64, z: 0 },
      attributes: { 'minecraft:attack_speed': { value: 2 } },
    },
    '51': {
      id: 51,
      name: 'villager',
      position: { x: 8, y: 64, z: 0 },
      attributes: { 'minecraft:attack_speed': { value: 2 } },
    },
  });
  const state = snapshotFromBot(bot, null, null);
  const enderman = state.entities.find((entity) => entity.id === 50);
  const villager = state.entities.find((entity) => entity.id === 51);
  assert.ok(enderman != null);
  assert.ok(villager != null);
  assert.equal('threat' in enderman, false, '中立生物未被锁定不算威胁');
  assert.equal(enderman.power, 56, '末影人 40 血、7 伤害、攻速 2 → 7/0.5×40/10');
  assert.equal(villager.power, 0, '被动生物没有攻击伤害 → 战力 0');
  assert.equal(state.entitiesPower, 0);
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

/** 把若干方块按区块/段拼成 bot.world.getColumns() 的假世界（液体快照测试用）。 */
function loadedWorld(minY: number, blocks: Array<{ x: number; y: number; z: number; stateId: number }>): any {
  interface Chunk {
    chunkX: number;
    chunkZ: number;
    blocks: Map<string, { x: number; y: number; z: number; stateId: number }>;
    sections: any[];
    column: any;
  }
  const chunks = new Map<string, Chunk>();
  const reads = { total: 0, byChunk: new Map<string, number>() };
  const emitter = new EventEmitter();
  const chunkKey = (chunkX: number, chunkZ: number): string => `${chunkX},${chunkZ}`;
  const blockKey = (x: number, y: number, z: number): string => `${x},${y},${z}`;
  const sectionIndexFor = (y: number): number => Math.floor((y - minY) / 16);
  const paletteFor = (chunk: Chunk, sectionIndex: number): number[] => {
    const ids = new Set<number>();
    const baseY = minY + sectionIndex * 16;
    for (const block of chunk.blocks.values()) {
      if (block.y >= baseY && block.y < baseY + 16) ids.add(block.stateId);
    }
    return [...ids];
  };
  const createChunk = (
    chunkX: number,
    chunkZ: number,
    initial: Array<{ x: number; y: number; z: number; stateId: number }>,
  ): Chunk => {
    const chunk: Chunk = { chunkX, chunkZ, blocks: new Map(), sections: [], column: null };
    chunk.column = {
      sections: chunk.sections,
      getBlockStateId: (pos: { x: number; y: number; z: number }) => {
        const key = chunkKey(chunkX, chunkZ);
        reads.total += 1;
        reads.byChunk.set(key, (reads.byChunk.get(key) ?? 0) + 1);
        return chunk.blocks.get(blockKey(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)))?.stateId ?? 0;
      },
    };
    for (const block of initial) {
      chunk.blocks.set(blockKey(block.x, block.y, block.z), { ...block });
    }
    const sectionIndices = new Set<number>();
    for (const block of chunk.blocks.values()) {
      const index = sectionIndexFor(block.y);
      sectionIndices.add(index);
      while (chunk.sections.length <= index) chunk.sections.push(null);
    }
    for (const index of sectionIndices) {
      chunk.sections[index] = { palette: paletteFor(chunk, index) };
    }
    return chunk;
  };

  const grouped = new Map<string, Array<{ x: number; y: number; z: number; stateId: number }>>();
  for (const block of blocks) {
    const key = chunkKey(Math.floor(block.x / 16), Math.floor(block.z / 16));
    const list = grouped.get(key) ?? [];
    list.push(block);
    grouped.set(key, list);
  }
  for (const [key, entries] of grouped) {
    const chunkX = Math.floor(entries[0]!.x / 16);
    const chunkZ = Math.floor(entries[0]!.z / 16);
    chunks.set(key, createChunk(chunkX, chunkZ, entries));
  }

  const world = {
    stateReads: reads,
    getColumns: () =>
      [...chunks.values()].map((chunk) => ({
        chunkX: chunk.chunkX,
        chunkZ: chunk.chunkZ,
        column: chunk.column,
      })),
    on: (name: string, listener: (...args: unknown[]) => void) => {
      emitter.on(name, listener);
      return world;
    },
    off: (name: string, listener: (...args: unknown[]) => void) => {
      emitter.off(name, listener);
      return world;
    },
    emit: (name: string, ...args: unknown[]) => emitter.emit(name, ...args),
    stateIdAt: (x: number, y: number, z: number): number => {
      const fx = Math.floor(x);
      const fy = Math.floor(y);
      const fz = Math.floor(z);
      const chunk = chunks.get(chunkKey(Math.floor(fx / 16), Math.floor(fz / 16)));
      return chunk?.blocks.get(blockKey(fx, fy, fz))?.stateId ?? 0;
    },
    setBlock: (x: number, y: number, z: number, stateId: number): void => {
      const chunk = chunks.get(chunkKey(Math.floor(x / 16), Math.floor(z / 16)));
      if (chunk == null) throw new Error('setBlock 只能修改已加载区块');
      const oldBlock = {
        position: { x, y, z },
        stateId: chunk.blocks.get(blockKey(x, y, z))?.stateId ?? 0,
      };
      chunk.blocks.set(blockKey(x, y, z), { x, y, z, stateId });
      const index = sectionIndexFor(y);
      while (chunk.sections.length <= index) chunk.sections.push(null);
      const section = chunk.sections[index] ?? { palette: [] };
      section.palette = paletteFor(chunk, index);
      chunk.sections[index] = section;
      emitter.emit('blockUpdate', oldBlock, { position: { x, y, z }, stateId });
    },
    loadChunk: (
      chunkX: number,
      chunkZ: number,
      entries: Array<{ x: number; y: number; z: number; stateId: number }> = [],
    ): void => {
      chunks.set(chunkKey(chunkX, chunkZ), createChunk(chunkX, chunkZ, entries));
      emitter.emit('chunkColumnLoad', { x: chunkX * 16, y: 0, z: chunkZ * 16 });
    },
    removeChunk: (chunkX: number, chunkZ: number): void => {
      if (!chunks.delete(chunkKey(chunkX, chunkZ))) return;
      emitter.emit('chunkColumnUnload', { x: chunkX * 16, y: 0, z: chunkZ * 16 });
    },
  };
  return world;
}

const WATER_SOURCE_STATE = mcData.blocksByName.water.minStateId;
const WATER_FLOWING_STATE = WATER_SOURCE_STATE + 3;
const LAVA_SOURCE_STATE = mcData.blocksByName.lava.minStateId;

/** 液体快照夹具：完整 1.21.4 注册表 + 假已加载世界；不提供 findBlocks。 */
function loadedFluidBot(blocks: Array<{ x: number; y: number; z: number; stateId: number }>): any {
  const bot = snapshotBot({});
  bot.registry = mcData;
  bot.game.minY = 0;
  const world = loadedWorld(0, blocks);
  bot.world = world;
  bot.blockAt = (pos: { x: number; y: number; z: number }) => {
    const stateId = world.stateIdAt(pos.x, pos.y, pos.z);
    if (stateId !== WATER_SOURCE_STATE && stateId !== WATER_FLOWING_STATE && stateId !== LAVA_SOURCE_STATE) {
      return airBlock(pos);
    }
    const isSource = stateId === WATER_SOURCE_STATE || stateId === LAVA_SOURCE_STATE;
    return {
      name: stateId === LAVA_SOURCE_STATE ? 'lava' : 'water',
      position: pos,
      boundingBox: 'empty',
      metadata: isSource ? 0 : 3,
      getProperties: () => ({ level: isSource ? 0 : 3 }),
    };
  };
  return bot;
}

test('液体扫描：从已加载区块里找最近的水/岩浆源头，跳过流动液体', () => {
  const bot = loadedFluidBot([
    { x: 1, y: 64, z: 0, stateId: WATER_FLOWING_STATE }, // 近处流动水：不是源头，不列
    { x: 20, y: 64, z: 0, stateId: WATER_SOURCE_STATE },
    { x: -30, y: 64, z: 10, stateId: LAVA_SOURCE_STATE },
  ]);
  const state = snapshotFromBot(bot, null, null);
  const water = state.fluids.find((fluid) => fluid.name === 'water');
  const lava = state.fluids.find((fluid) => fluid.name === 'lava');
  assert.deepEqual(water, { name: 'water', distance: 20, x: 20, y: 64, z: 0 });
  assert.equal(lava?.x, -30);
  assert.equal(lava?.y, 64);
  assert.equal(lava?.z, 10);
  assert.equal(lava?.distance, 31.6);
  const text = renderSnapshot(state);
  assert.match(text, /寻找液体（全已加载区块）：水 最近 20 格 \(20, 64, 0\)；岩浆 最近 31\.6 格 \(-30, 64, 10\)/);
  assert.doesNotMatch(text, /\(1, 64, 0\)/, '流动水不作为源头列出');
});

test('液体扫描：最近 16 个液体方块都是流动水时仍能找到远处已加载区块的水源，文案与实际一致', () => {
  const flowing = Array.from({ length: 16 }, (_, index) => ({
    x: 1 + (index % 8),
    y: 64,
    z: Math.floor(index / 8),
    stateId: WATER_FLOWING_STATE,
  }));
  // 水源在 165 格外的已加载区块：不受 128 格半径或“最近 16 个”预筛限制。
  const bot = loadedFluidBot([...flowing, { x: 165, y: 64, z: 0, stateId: WATER_SOURCE_STATE }]);
  bot.findBlocks = () => {
    throw new Error('液体快照不应先用 findBlocks 的半径/数量预筛');
  };
  const state = snapshotFromBot(bot, null, null);
  assert.deepEqual(state.fluids, [{ name: 'water', distance: 165, x: 165, y: 64, z: 0 }]);
  const text = renderSnapshot(state);
  assert.match(text, /寻找液体（全已加载区块）：水 最近 165 格 \(165, 64, 0\)/);
  assert.doesNotMatch(text, /流动|寻找液体（[^全]/);
});

test('液体扫描缓存：重复快照复用结果，世界变化后失效且保持全已加载覆盖', () => {
  const bot = loadedFluidBot([
    { x: 1, y: 64, z: 0, stateId: WATER_FLOWING_STATE },
    { x: 20, y: 64, z: 0, stateId: WATER_FLOWING_STATE }, // 占住 chunk (1,0)，后续改成水源
    { x: 165, y: 64, z: 0, stateId: WATER_SOURCE_STATE },
  ]);
  const world = bot.world;
  const readsOf = (chunkKey: string): number => world.stateReads.byChunk.get(chunkKey) ?? 0;

  const first = snapshotFromBot(bot, null, null);
  assert.deepEqual(first.fluids, [{ name: 'water', distance: 165, x: 165, y: 64, z: 0 }]);
  const readsAfterFirst = world.stateReads.total;
  const farColumnReads = readsOf('10,0');
  assert.ok(farColumnReads > 0, '首次快照扫描已加载的远处区块');

  const second = snapshotFromBot(bot, null, null);
  assert.deepEqual(second.fluids, first.fluids);
  assert.equal(world.stateReads.total, readsAfterFirst, '重复快照复用缓存，不重新逐格扫描');

  world.setBlock(20, 64, 0, WATER_SOURCE_STATE); // 触发 blockUpdate，只失效所在段
  const third = snapshotFromBot(bot, null, null);
  assert.deepEqual(third.fluids, [{ name: 'water', distance: 20, x: 20, y: 64, z: 0 }]);
  assert.ok(readsOf('1,0') > 0, '变化所在区块重新扫描');
  assert.equal(readsOf('10,0'), farColumnReads, '未变化的远处区块缓存保持');

  world.setBlock(20, 64, 0, WATER_FLOWING_STATE); // 近处源头消失：回落到远处已加载源头
  const fourth = snapshotFromBot(bot, null, null);
  assert.deepEqual(
    fourth.fluids,
    [{ name: 'water', distance: 165, x: 165, y: 64, z: 0 }],
    '缓存失效后仍保持全已加载覆盖，不遗漏远处源头',
  );
  assert.equal(readsOf('10,0'), farColumnReads, '未变化的远处区块仍走缓存');

  world.removeChunk(10, 0);
  const unloaded = snapshotFromBot(bot, null, null);
  assert.deepEqual(unloaded.fluids, [], '区块卸载后不再报告未加载区块的液体');

  world.loadChunk(10, 0, [{ x: 170, y: 64, z: 0, stateId: WATER_SOURCE_STATE }]);
  const reloaded = snapshotFromBot(bot, null, null);
  assert.deepEqual(reloaded.fluids, [{ name: 'water', distance: 170, x: 170, y: 64, z: 0 }]);
  assert.ok(readsOf('10,0') > farColumnReads, '重新加载的区块重新扫描');
});

test('液体扫描性能：不因缓存遗漏流动水后方的真实源头', () => {
  const flowing = Array.from({ length: 16 }, (_, index) => ({
    x: 1 + (index % 8),
    y: 64,
    z: Math.floor(index / 8),
    stateId: WATER_FLOWING_STATE,
  }));
  const bot = loadedFluidBot([...flowing, { x: 165, y: 64, z: 0, stateId: WATER_SOURCE_STATE }]);
  bot.findBlocks = () => {
    throw new Error('液体快照不应先用 findBlocks 的半径/数量预筛');
  };
  const first = snapshotFromBot(bot, null, null);
  assert.deepEqual(first.fluids, [{ name: 'water', distance: 165, x: 165, y: 64, z: 0 }]);
  const readsAfterFirst = bot.world.stateReads.total;

  const second = snapshotFromBot(bot, null, null);
  assert.deepEqual(
    second.fluids,
    [{ name: 'water', distance: 165, x: 165, y: 64, z: 0 }],
    '缓存重复快照仍找到流动水后方的真实源头',
  );
  assert.equal(bot.world.stateReads.total, readsAfterFirst, '第二次快照不重新逐格扫描');
  assert.match(renderSnapshot(second), /寻找液体（全已加载区块）：水 最近 165 格 \(165, 64, 0\)/);
});

test('液体扫描：注册表缺状态表时回退 getProperties().level===0，流动水不被当作源头', () => {
  const blocks = [
    { x: 1, y: 64, z: 0, stateId: 101 }, // 近处流动水
    { x: 5, y: 64, z: 0, stateId: 100 }, // 远处水源
    { x: 2, y: 64, z: 0, stateId: 103 }, // 近处流动岩浆
    { x: 8, y: 64, z: 0, stateId: 102 }, // 远处岩浆源
  ];
  const bot = snapshotBot({});
  bot.game.minY = 0;
  // 只有方块 id、没有 minStateId/states：状态表无法判断源头，必须回退读方块属性。
  bot.registry = {
    blocksByName: { water: { id: 9 }, lava: { id: 11 } },
    blocksByStateId: {
      0: { id: 0 },
      100: { id: 9 },
      101: { id: 9 },
      102: { id: 11 },
      103: { id: 11 },
    },
  };
  bot.world = loadedWorld(0, blocks);
  const fluidByState: Record<number, { name: string; level: number; metadata: number }> = {
    100: { name: 'water', level: 0, metadata: 0 },
    101: { name: 'water', level: 3, metadata: 3 },
    102: { name: 'lava', level: 0, metadata: 0 },
    103: { name: 'lava', level: 3, metadata: 3 },
  };
  bot.blockAt = (pos: { x: number; y: number; z: number }) => {
    const hit = blocks.find((entry) => entry.x === pos.x && entry.y === pos.y && entry.z === pos.z);
    if (hit == null) return airBlock(pos);
    const fluid = fluidByState[hit.stateId]!;
    return {
      name: fluid.name,
      position: pos,
      boundingBox: 'empty',
      metadata: fluid.metadata,
      getProperties: () => ({ level: fluid.level }),
    };
  };

  const state = snapshotFromBot(bot, null, null);
  assert.deepEqual(state.fluids, [
    { name: 'water', distance: 5, x: 5, y: 64, z: 0 },
    { name: 'lava', distance: 8, x: 8, y: 64, z: 0 },
  ]);
  const text = renderSnapshot(state);
  assert.match(text, /水 最近 5 格 \(5, 64, 0\)/);
  assert.match(text, /岩浆 最近 8 格 \(8, 64, 0\)/);
  assert.doesNotMatch(text, /\(1, 64, 0\)|\(2, 64, 0\)/, '流动水/岩浆不能当源头列出');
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
  assert.match(text, /威胁总战力 6/);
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
  assert.equal(state.backpack.synced, false, '没有任何背包/装备数据的假 bot 不按已知空背包处理');
  assert.equal(state.entitiesKnown, false);
  assert.equal(state.blocksKnown, false);
  assert.equal(state.fluidsKnown, false);
  assert.match(renderSnapshot(state), /## 世界快照/);
  assert.match(renderSnapshot(state, ['held']), /装备：未同步/);
  assert.match(renderSnapshot(state, ['backpack']), /背包：未同步/);
});

test('快照：缺失状态字段显示 ?，不显示满血/满饱食', () => {
  const state = snapshotFromBot(
    {
      username: 'Bot',
      entity: { id: 1, position: { x: 0, y: 64, z: 0 }, eyeHeight: 1.62 },
      inventory: { slots: new Array(46).fill(null) },
      game: { dimension: 'minecraft:overworld' },
      entities: { '1': { id: 1, name: 'Bot', position: { x: 0, y: 64, z: 0 } } },
    },
    null,
  );
  assert.equal(state.body.health, null, '血量读不到就是 null，不默认满血');
  assert.equal(state.body.food, null, '饱食读不到就是 null，不默认满饱食');
  assert.equal(state.selfPower, null, '血量未知时自身战力未知，不按 0/满血计算');
  const text = renderSnapshot(state);
  assert.match(text, /血量 \?\/20/);
  assert.match(text, /饱食 \?\/20/);
  assert.match(text, /战力 \?/);
  assert.doesNotMatch(text, /血量 20\/20/);
  assert.doesNotMatch(text, /饱食 20\/20/);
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

test('快照：自身坐标不可读时不按原点伪造位置相关的采样', () => {
  const bot = fakeBot();
  bot.entity.position = { x: Number.NaN, y: 64, z: -3.2 };
  const state = snapshotFromBot(bot, null, null);
  assert.equal(state.position.x, null, '不可读的坐标轴标未知');
  assert.equal(state.body.inWater, null, '位置未知不猜不在水里');
  assert.equal(state.environment.light, null);
  assert.equal(state.environment.lightConfidence, 'unknown');
  assert.equal(state.entitiesKnown, false, '位置不可读：实体采样未知');
  assert.equal(state.blocksKnown, false, '位置不可读：方块采样未知');
  assert.equal(state.fluidsKnown, false, '位置不可读：液体采样未知');
  assert.deepEqual(state.entities, []);
  assert.equal(state.entitiesPower, null, '位置未知不把威胁当零');
  assert.deepEqual(state.blocks, []);
  assert.deepEqual(state.fluids, []);
  const text = renderSnapshot(state);
  assert.match(text, /实体：\? 个（实体采样不完整），威胁总战力 \?/, '实体数量未知显示 ?');
  assert.match(text, /关键方块：\?（方块采样不完整）/, '关键方块未知显示 ?');
  assert.match(text, /寻找液体（全已加载区块）：\?（液体扫描不完整）/, '液体扫描未知显示 ?');
  assert.doesNotMatch(text, /关键方块：0 个/);
  assert.doesNotMatch(text, /实体：0 个/);
  assert.doesNotMatch(text, /位置未知，未扫描/);
});

test('快照耐久：组件 damage/max_damage 优先，removedComponents 不回退原始 getter', () => {
  const bot = fakeBot();
  bot.inventory.slots = new Array(46).fill(null);
  bot.registry = { itemsByName: { diamond_pickaxe: { maxDurability: 1561 }, stone_pickaxe: { maxDurability: 131 } } };
  bot.heldItem = {
    name: 'diamond_pickaxe',
    count: 1,
    durabilityUsed: 50,
    maxDurability: 1561,
    components: [
      { type: 'damage', data: 50 },
      { type: 'max_damage', data: 1000 },
    ],
  } as any;
  const state = snapshotFromBot(bot, null, null);
  assert.equal(state.held.mainHand?.durabilityUsed, 50);
  assert.equal(state.held.mainHand?.durabilityMax, 1000);
  assert.equal(state.held.mainHandDurabilityUsed, 50);
  assert.equal(state.held.mainHandDurabilityMax, 1000);
  assert.equal(state.held.mainHandDurability, 0.95);
  const text = renderSnapshot(state);
  assert.match(text, /手持 \*\[inv:36\]diamond_pickaxe×1（耐久 50\/1000）/);
  assert.doesNotMatch(text, /1561/);

  bot.heldItem = {
    name: 'diamond_pickaxe',
    count: 1,
    durabilityUsed: 50,
    maxDurability: 1561,
    components: [],
    removedComponents: [{ type: 'damage' }, { type: 'max_damage' }],
  } as any;
  const removed = snapshotFromBot(bot, null, null);
  assert.equal(removed.held.mainHand?.durabilityUsed, undefined);
  assert.equal(removed.held.mainHand?.durabilityMax, undefined);
  assert.equal(removed.held.mainHandDurabilityUsed, null);
  assert.equal(removed.held.mainHandDurabilityMax, null);
  assert.equal(removed.held.mainHandDurability, null);
  assert.doesNotMatch(renderSnapshot(removed), /耐久/);

  // 组件缺失时：原始 getter 上限 ≤1 无效 → 回退注册表默认，摘要与主手耐久读数同源。
  bot.heldItem = { name: 'stone_pickaxe', count: 1, durabilityUsed: 5, maxDurability: 1 } as any;
  const fallback = snapshotFromBot(bot, null, null);
  assert.equal(fallback.held.mainHandDurabilityUsed, 5);
  assert.equal(fallback.held.mainHandDurabilityMax, 131);
  assert.equal(fallback.held.mainHand?.durabilityMax, 131);
  assert.equal(fallback.held.mainHandDurabilityMaxInvalid, true);
});

test('药水等级：任意 amplifier 完整准确显示（VI/IX 不截断成 V，超大等级写明确数字）', () => {
  const bot = snapshotBot({});
  bot.registry.effects = {
    '1': { id: 1, displayName: 'Speed' },
    '2': { id: 2, displayName: 'Slowness' },
    '3': { id: 3, displayName: 'Strength' },
  };
  bot.entity.effects = [
    { id: 1, amplifier: 0, duration: 200 }, // I
    { id: 2, amplifier: 5, duration: 200 }, // VI（旧实现截成 V）
    { id: 3, amplifier: 8, duration: 200 }, // IX
  ];
  assert.deepEqual(snapshotFromBot(bot, null, null).body.effects, [
    'Speed I 10s',
    'Slowness VI 10s',
    'Strength IX 10s',
  ]);

  bot.entity.effects = [
    { id: 1, amplifier: 9, duration: 100 }, // X
    { id: 2, amplifier: 3999, duration: 100 }, // 4000 超出标准罗马数字 → 明确等级N
  ];
  assert.deepEqual(snapshotFromBot(bot, null, null).body.effects, ['Speed X 5s', 'Slowness 等级4000 5s']);
});

test('附近玩家：采样失败保留上次已知结果，不把读不到当无人（避免假 exit）', () => {
  const bot = snapshotBot({
    '20': { id: 20, name: 'player', username: 'Steve', position: { x: 5, y: 64, z: 0 } },
  });
  assert.deepEqual(sampleNearbyPlayers(bot), [{ name: 'Steve', distance: 5 }]);

  // 实体表读取抛错：返回上次成功结果（条件不会收到缺席观测而发 exit）。
  Object.defineProperty(bot, 'entities', {
    configurable: true,
    get() {
      throw new Error('entities unreadable');
    },
  });
  assert.deepEqual(sampleNearbyPlayers(bot), [{ name: 'Steve', distance: 5 }]);

  // 自身坐标读不到同样是未知，不返回空列表。
  const positionBroken = snapshotBot({
    '20': { id: 20, name: 'player', username: 'Alex', position: { x: 5, y: 64, z: 0 } },
  });
  assert.deepEqual(sampleNearbyPlayers(positionBroken), [{ name: 'Alex', distance: 5 }]);
  Object.defineProperty(positionBroken, 'entity', {
    configurable: true,
    get() {
      throw new Error('position unreadable');
    },
  });
  assert.deepEqual(sampleNearbyPlayers(positionBroken), [{ name: 'Alex', distance: 5 }]);

  // 从未成功采样过：返回空且不抛错。
  const neverSampled = snapshotBot({});
  Object.defineProperty(neverSampled, 'entity', {
    configurable: true,
    get() {
      throw new Error('position unreadable');
    },
  });
  assert.deepEqual(sampleNearbyPlayers(neverSampled), []);
});

test('天空暴露：扫描到真实遮挡/世界顶，读不到时返回未知', () => {
  const feet = { x: 0, y: 64, z: 0 };
  const botWith = (
    blockAt: (pos: { x: number; y: number; z: number }) => unknown,
    bounds: { minY?: unknown; height?: unknown } = { minY: -64, height: 384 },
  ): Record<string, unknown> => ({ game: bounds, blockAt });

  // 遮挡在第 11 格（旧实现只查 10 格会误判露天）。
  assert.equal(
    skyExposed(
      botWith((pos) => (pos.y === 75 ? { name: 'stone', transparent: false } : { name: 'air', transparent: true })),
      feet,
    ),
    false,
  );

  // 全透明一直扫到世界顶（-64 + 384 = 320 上界）→ 露天。
  let topReads = 0;
  assert.equal(
    skyExposed(
      botWith((pos) => {
        topReads = Math.max(topReads, pos.y);
        return { name: 'glass', transparent: true };
      }),
      feet,
    ),
    true,
  );
  assert.equal(topReads, 319, '扫到真实世界顶，不是固定 10 格上限');

  // 世界顶下方有遮挡（y=319）→ 不露天。
  assert.equal(
    skyExposed(
      botWith((pos) => (pos.y === 319 ? { name: 'bedrock', transparent: false } : { name: 'air', transparent: true })),
      feet,
    ),
    false,
  );

  // 中途方块读不到（未加载/异常）→ 未知，不把空数据当露天。
  assert.equal(
    skyExposed(
      botWith((pos) => (pos.y === 75 ? null : { name: 'air', transparent: true })),
      feet,
    ),
    null,
  );
  assert.equal(
    skyExposed(
      botWith((pos) => {
        if (pos.y === 75) throw new Error('chunk unloaded');
        return { name: 'air', transparent: true };
      }),
      feet,
    ),
    null,
  );
  assert.equal(
    skyExposed(
      botWith(() => ({})),
      feet,
    ),
    null,
    '方块状态不可读（无 name/transparent）返回未知',
  );
  // 世界高度不可读 → 无法知道世界顶，返回未知。
  assert.equal(
    skyExposed(
      botWith(() => ({ name: 'air', transparent: true }), {}),
      feet,
    ),
    null,
  );
  assert.equal(
    skyExposed(
      botWith(() => ({ name: 'air', transparent: true })),
      null,
    ),
    null,
  );
});

test('光照可信度：天空扫描遇到未读方块时降级为 unknown，不声称 high', () => {
  const bot = snapshotBot(
    {},
    {
      blockAt: (pos: { x: number; y: number; z: number }) =>
        pos.y === 75 ? null : { name: 'air', transparent: true, light: 0, skyLight: 15, position: pos },
    },
  );
  bot.game.minY = -64;
  bot.game.height = 384;
  const state = snapshotFromBot(bot, null, null);
  assert.equal(state.environment.lightConfidence, 'unknown');
  assert.match(renderSnapshot(state), /光照 15（可能过期）/);

  const openBot = snapshotBot(
    {},
    {
      blockAt: (pos: { x: number; y: number; z: number }) => ({
        name: 'air',
        transparent: true,
        light: 0,
        skyLight: 15,
        position: pos,
      }),
    },
  );
  openBot.game.minY = -64;
  openBot.game.height = 384;
  assert.equal(snapshotFromBot(openBot, null, null).environment.lightConfidence, 'high');

  // 时辰不可读也不声称 high，更不拿天光值冒充当前光照。
  const noTime = snapshotBot(
    {},
    {
      blockAt: (pos: { x: number; y: number; z: number }) => ({
        name: 'air',
        transparent: true,
        light: 0,
        skyLight: 15,
        position: pos,
      }),
    },
  );
  noTime.game.minY = -64;
  noTime.game.height = 384;
  delete noTime.time;
  const noTimeState = snapshotFromBot(noTime, null, null);
  assert.equal(noTimeState.environment.light, null, '读不到时辰时光照未知，不用天光值猜白天');
  assert.equal(noTimeState.environment.lightConfidence, 'unknown');
});

test('采样异常：entities 采样半途失败只标记 entitiesKnown=false，不把部分当完整', () => {
  const bot = snapshotBot({});
  const entities: Record<string, any> = {
    '1': { id: 1, name: 'Bot', position: { x: 0, y: 64, z: 0 } },
  };
  Object.defineProperty(entities, '7', {
    enumerable: true,
    get() {
      throw new Error('entity unreadable');
    },
  });
  bot.entities = entities;
  bot.game.minY = -64;
  bot.game.height = 384;
  const state = snapshotFromBot(bot, null, null);
  assert.equal(state.entitiesKnown, false);
  assert.equal(state.blocksKnown, true, '方块采样本身完整，不受实体采样失败影响');
  assert.equal(state.entitiesPower, null);
  const text = renderSnapshot(state);
  assert.match(text, /实体：\? 个（实体采样不完整），威胁总战力 \?/);
  assert.doesNotMatch(text, /实体：0 个/);
});

test('采样异常：方块采样外层异常只标记 blocksKnown=false，不把空当 0 个', () => {
  const bot = snapshotBot(
    {},
    {
      blockAt: (pos: { x: number; y: number; z: number }) => {
        if (pos.x === 1 && pos.y === 64 && pos.z === 0) {
          return {
            get name(): string {
              throw new Error('block name unreadable');
            },
          };
        }
        return { name: 'air', transparent: true, light: 0, skyLight: 15, position: pos };
      },
    },
  );
  bot.game.minY = -64;
  bot.game.height = 384;
  const state = snapshotFromBot(bot, null, null);
  assert.equal(state.blocksKnown, false);
  assert.equal(state.entitiesKnown, true, '实体采样本身完整，不受方块采样失败影响');
  assert.deepEqual(state.blocks, []);
  assert.match(renderSnapshot(state), /关键方块：\?/);
  assert.doesNotMatch(renderSnapshot(state), /关键方块：0 个/);
});

test('采样异常：液体扫描异常只标记 fluidsKnown=false，不把空当没有液体', () => {
  const bot = snapshotBot({});
  bot.game.minY = -64;
  bot.game.height = 384;
  bot.registry.blocksByName = { water: { id: 9 }, lava: { id: 11 } };
  bot.world = {
    getColumns() {
      throw new Error('world unreadable');
    },
  };
  const state = snapshotFromBot(bot, null, null);
  assert.equal(state.fluidsKnown, false);
  assert.equal(state.entitiesKnown, true);
  assert.equal(state.blocksKnown, true);
  assert.deepEqual(state.fluids, []);
  assert.match(renderSnapshot(state), /寻找液体（全已加载区块）：\?（液体扫描不完整）/);
});

test('采样异常：方块采样 blockAt 返回 null 标 blocksKnown=false 且保留已采到条目', () => {
  const bot = snapshotBot(
    {},
    {
      blockAt: (pos: { x: number; y: number; z: number }) => {
        if (pos.x === 1 && pos.y === 64 && pos.z === 0) return null; // 未加载/读不到
        if (pos.x === 2 && pos.y === 64 && pos.z === 0) {
          return { name: 'iron_ore', transparent: false, position: pos };
        }
        return { name: 'air', transparent: true, light: 0, skyLight: 15, position: pos };
      },
    },
  );
  bot.game.minY = -64;
  bot.game.height = 384;
  const state = snapshotFromBot(bot, null, null);
  assert.equal(state.blocksKnown, false, '任一格 blockAt 返回 null 不能声称方块采样完整');
  assert.ok(
    state.blocks.some((block) => block.name === 'iron_ore'),
    '已采到的方块条目保留',
  );
  const text = renderSnapshot(state);
  assert.match(text, /关键方块：\?（方块采样不完整，已列出 \d+ 条）/);
  assert.match(text, /iron_ore/);
  assert.doesNotMatch(text, /关键方块：0 个/);
});

test('采样异常：注册表缺失/无世界/无 getColumns/空列标 fluidsKnown=false，不声称没有液体', () => {
  const base = (): any => {
    const bot = snapshotBot({});
    bot.game.minY = 0;
    bot.world = {
      getColumns: () => [
        {
          chunkX: 0,
          chunkZ: 0,
          column: { sections: [{ palette: [0] }], getBlockStateId: () => 0 },
        },
      ],
    };
    return bot;
  };
  // 注册表没有水/岩浆方块定义（含状态表缺省）
  const noRegistry = base();
  noRegistry.registry = {};
  let state = snapshotFromBot(noRegistry, null, null);
  assert.equal(state.fluidsKnown, false, '注册表缺失不能声称液体扫描完整');
  assert.match(renderSnapshot(state), /寻找液体（全已加载区块）：\?（液体扫描不完整）/);

  // 无 world
  const noWorld = base();
  noWorld.world = undefined;
  state = snapshotFromBot(noWorld, null, null);
  assert.equal(state.fluidsKnown, false, '没有世界不能声称液体扫描完整');

  // world 无 getColumns
  const noColumnsApi = base();
  noColumnsApi.world = {};
  state = snapshotFromBot(noColumnsApi, null, null);
  assert.equal(state.fluidsKnown, false, '没有 getColumns 不能声称液体扫描完整');

  // 空列（getColumns 返回空 / 列没有 sections）
  const emptyColumns = base();
  emptyColumns.world = { getColumns: () => [] };
  state = snapshotFromBot(emptyColumns, null, null);
  assert.equal(state.fluidsKnown, false, '空已加载列不能声称液体扫描完整');

  const emptySectionColumn = base();
  emptySectionColumn.world = {
    getColumns: () => [{ chunkX: 0, chunkZ: 0, column: { sections: [], getBlockStateId: () => 0 } }],
  };
  state = snapshotFromBot(emptySectionColumn, null, null);
  assert.equal(state.fluidsKnown, false, '空列不能证明覆盖完整');
});

test('采样异常：sampleLiveState 外层异常标记三类采样未知，保留已读事实', () => {
  const bot = snapshotBot({});
  bot.game.minY = -64;
  bot.game.height = 384;
  Object.defineProperty(bot, 'inventory', {
    configurable: true,
    get() {
      throw new Error('inventory unreadable');
    },
  });
  const state = snapshotFromBot(bot, null, null);
  assert.equal(state.body.health, 20, '异常前已读到的身体事实保留');
  assert.equal(state.entitiesKnown, false, '异常后的半截快照不能声称实体采样已知');
  assert.equal(state.blocksKnown, false, '异常后的半截快照不能声称方块采样已知');
  assert.equal(state.fluidsKnown, false, '异常后的半截快照不能声称液体采样已知');
  assert.equal(state.entitiesPower, null);
  const text = renderSnapshot(state);
  assert.match(text, /关键方块：\?/);
  assert.match(text, /实体：\? 个（实体采样不完整），威胁总战力 \?/);
});

test('采样异常：缺少 blockAt 时方块采样未知，不把读不到当 0 个', () => {
  const bot = snapshotBot({});
  bot.game.minY = -64;
  bot.game.height = 384;
  bot.blockAt = undefined;
  const state = snapshotFromBot(bot, null, null);
  assert.equal(state.blocksKnown, false);
  assert.deepEqual(state.blocks, []);
  assert.match(renderSnapshot(state), /关键方块：\?（方块采样不完整）/);
});

test('采样标志拆分：仅实体未知时方块与液体照常渲染', () => {
  const bot = loadedFluidBot([{ x: 20, y: 64, z: 0, stateId: WATER_SOURCE_STATE }]);
  bot.entities['7'] = { id: 7, name: 'zombie', position: { x: Number.NaN, y: 64, z: 0 } };
  const state = snapshotFromBot(bot, null, null);
  assert.equal(state.entitiesKnown, false);
  assert.equal(state.blocksKnown, true, '方块采样完整');
  assert.equal(state.fluidsKnown, true, '液体扫描完整');
  const text = renderSnapshot(state);
  assert.match(text, /实体：\? 个（实体采样不完整/);
  assert.match(text, /关键方块：0 个/, '方块类别已知：明确 0 个');
  assert.match(text, /寻找液体（全已加载区块）：水 最近 20 格 \(20, 64, 0\)/, '液体类别已知：照常渲染');
});

test('采样标志拆分：仅方块未知时实体与液体照常渲染', () => {
  const bot = loadedFluidBot([{ x: 20, y: 64, z: 0, stateId: WATER_SOURCE_STATE }]);
  bot.entities['7'] = { id: 7, name: 'zombie', position: { x: 5.5, y: 64, z: 0.5 } };
  const originalBlockAt = bot.blockAt;
  bot.blockAt = (pos: { x: number; y: number; z: number }) => {
    if (pos.x === 1 && pos.y === 64 && pos.z === 1) return null; // 采样网格中的某一格读不到
    return originalBlockAt(pos);
  };
  const state = snapshotFromBot(bot, null, null);
  assert.equal(state.blocksKnown, false);
  assert.equal(state.entitiesKnown, true, '实体采样完整');
  assert.equal(state.fluidsKnown, true, '液体扫描完整');
  const text = renderSnapshot(state);
  assert.match(text, /实体：1 个，威胁总战力/);
  assert.match(text, /zombie#7/);
  assert.match(text, /关键方块：\?（方块采样不完整）/);
  assert.match(text, /寻找液体（全已加载区块）：水 最近 20 格 \(20, 64, 0\)/);
});

test('采样：液体扫描部分不完整时保留已找到液体并注明不完整', () => {
  const bot = loadedFluidBot([{ x: 20, y: 64, z: 0, stateId: WATER_SOURCE_STATE }]);
  const originalGetColumns = bot.world.getColumns;
  bot.world.getColumns = () => [
    ...originalGetColumns(),
    {
      chunkX: 0,
      chunkZ: 0,
      column: {
        sections: [{ palette: [WATER_SOURCE_STATE] }],
        getBlockStateId: () => {
          throw new Error('column unreadable');
        },
      },
    },
  ];
  const state = snapshotFromBot(bot, null, null);
  assert.equal(state.fluidsKnown, false, '有列读不到不能声称液体扫描完整');
  assert.deepEqual(state.fluids, [{ name: 'water', distance: 20, x: 20, y: 64, z: 0 }], '已找到的液体保留');
  const text = renderSnapshot(state);
  assert.match(text, /寻找液体（全已加载区块）：\?（液体扫描不完整），已找到 水 最近 20 格 \(20, 64, 0\)/);
});

test('背包同步：真实形态未同步时渲染未同步，收到窗包含 windowId=0 后恢复，重生重置', () => {
  const listeners = new Map<string, Array<(...args: any[]) => void>>();
  const bot = snapshotBot({
    '20': { id: 20, name: 'player', username: 'Steve', position: { x: 5, y: 64, z: 0 } },
  });
  bot.inventory.slots[36] = { name: 'oak_log', count: 3, slot: 36 };
  bot.inventory.slots[5] = { name: 'diamond_helmet', count: 1, slot: 5 };
  bot._client = {
    on: (name: string, handler: (...args: any[]) => void) => {
      const list = listeners.get(name) ?? [];
      list.push(handler);
      listeners.set(name, list);
    },
    write: () => {},
  };
  const emitClient = (name: string, ...args: any[]) => {
    for (const handler of listeners.get(name) ?? []) handler(...args);
  };
  const before = snapshotFromBot(bot, null, null);
  assert.equal(before.held.synced, false, '真实形态在收到 window_items(0) 前未同步');
  assert.equal(before.backpack.synced, false);
  const beforeText = renderSnapshot(before);
  assert.match(beforeText, /装备：未同步/);
  assert.match(beforeText, /背包：未同步/);

  emitClient('window_items', { windowId: 3 });
  assert.equal(snapshotFromBot(bot, null, null).backpack.synced, false, '其它窗口不置为同步');

  emitClient('window_items', { windowId: 0, items: [] });
  const after = snapshotFromBot(bot, null, null);
  assert.equal(after.held.synced, true);
  assert.equal(after.backpack.synced, true);
  const afterText = renderSnapshot(after);
  assert.match(afterText, /护甲 \[inv:5\]diamond_helmet×1/);
  assert.match(afterText, /背包：空位 35/);

  emitClient('respawn');
  assert.equal(snapshotFromBot(bot, null, null).backpack.synced, false, '重生后等待新同步');
  emitClient('window_items', { windowId: 0 });
  assert.equal(snapshotFromBot(bot, null, null).backpack.synced, true);
});

test('附近玩家采样：无关坏实体不阻断更新，玩家坏实体恢复后缓存能重新更新', () => {
  // 1) 无关坏实体（僵尸坐标异常）不影响玩家列表更新。
  const bot = snapshotBot({
    '20': { id: 20, name: 'player', username: 'Steve', position: { x: 5, y: 64, z: 0 } },
  });
  assert.deepEqual(sampleNearbyPlayers(bot), [{ name: 'Steve', distance: 5 }]);
  bot.entities['21'] = { id: 21, name: 'player', username: 'Alex', position: { x: 8, y: 64, z: 0 } };
  bot.entities['99'] = { id: 99, name: 'zombie', position: { x: Number.NaN, y: 64, z: 0 } };
  assert.deepEqual(
    sampleNearbyPlayers(bot),
    [
      { name: 'Steve', distance: 5 },
      { name: 'Alex', distance: 8 },
    ],
    '一个无关坏实体不能永久冻结附近玩家缓存',
  );

  // 2) 玩家自身坐标读不到时保留旧值；恢复后更新缓存；确认无玩家后缓存清空。
  const playerBot = snapshotBot({
    '20': { id: 20, name: 'player', username: 'Steve', position: { x: 5, y: 64, z: 0 } },
  });
  assert.deepEqual(sampleNearbyPlayers(playerBot), [{ name: 'Steve', distance: 5 }]);
  playerBot.entities['21'] = { id: 21, name: 'player', username: 'Alex', position: { x: Number.NaN, y: 64, z: 0 } };
  assert.deepEqual(sampleNearbyPlayers(playerBot), [{ name: 'Steve', distance: 5 }], '可能有玩家读不到时保留旧值');
  playerBot.entities['21'].position = { x: 8, y: 64, z: 0 };
  assert.deepEqual(
    sampleNearbyPlayers(playerBot),
    [
      { name: 'Steve', distance: 5 },
      { name: 'Alex', distance: 8 },
    ],
    '坏玩家实体恢复后成功采样并更新缓存',
  );
  delete playerBot.entities['20'];
  delete playerBot.entities['21'];
  assert.deepEqual(sampleNearbyPlayers(playerBot), [], '成功采样确认无玩家后清空缓存');
  Object.defineProperty(playerBot, 'entities', {
    configurable: true,
    get() {
      throw new Error('entities unreadable');
    },
  });
  assert.deepEqual(sampleNearbyPlayers(playerBot), [], '之后的失败返回已更新的空缓存而不是旧玩家');
});

test('快照：战斗数值未知的威胁实体不给战力，威胁总战力为未知（null）', () => {
  const bot = snapshotBot(
    {
      '30': {
        id: 30,
        name: 'mystery_hostile',
        position: { x: 5, y: 64, z: 0 },
        eyeHeight: 1.62,
        attributes: { 'minecraft:follow_range': { value: 16 } },
      },
    },
    { categories: { mystery_hostile: 'Hostile mobs' } },
  );
  const state = snapshotFromBot(bot, null, null);
  const entity = state.entities.find((entry) => entry.id === 30);
  assert.ok(entity != null);
  assert.equal(entity.threat, true, '仍属于威胁集合');
  assert.equal(entity.power, undefined, '战斗数值未知不给战力，不编造数值');
  assert.equal(state.entitiesPower, null, '威胁实体缺战力 → 总战力未知');
  assert.match(renderSnapshot(state), /威胁总战力 \?/);
});
