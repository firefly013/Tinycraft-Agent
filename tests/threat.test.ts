/** 原版索敌与威胁扫描：分类、属性、视线、水中状态、跟踪宽限与安全距离。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  ThreatTracker,
  armorVisibilityScale,
  canMobTargetPlayer,
  effectiveFollowRange,
  followRangeFor,
  hasVanillaLineOfSight,
  mobEyeHeight,
  isInWaterAt,
  isNonMobEntity,
  isSafeFrom,
  safeDistanceFor,
  scanTargets,
  scanThreatContext,
  scanThreats,
} from '../src/body/threat.ts';
import { safetyMarginAt } from '../src/body/retreat.ts';
import { assessCombat } from '../src/body/combat.ts';
import { damageAfterArmor, mobCombatStats, type CombatSelf, type MobCombatStats } from '../src/body/combat_math.ts';
import { damageTypeTraits } from '../src/body/vanilla_data.ts';
import { snapshotFromBot } from '../src/body/live_state.ts';
import type { MobSighting } from '../src/body/threat.ts';

const air = (pos?: { x?: number; y?: number; z?: number }): any => ({
  name: 'air',
  boundingBox: 'empty',
  position: pos,
});

function makeBot(overrides: Record<string, unknown> = {}): any {
  return {
    entity: { id: 1, position: { x: 0.5, y: 64, z: 0.5 }, eyeHeight: 1.62 },
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
    },
    game: { dimension: 'minecraft:overworld' },
    registry: {
      entitiesByName: {
        zombie: { category: 'Hostile mobs' },
        skeleton: { category: 'Hostile mobs' },
        breeze: { category: 'Hostile mobs' },
        enderman: { category: 'Hostile mobs' },
      },
    },
    blockAt: (pos: { x: number; y: number; z: number }) => air(pos),
    ...overrides,
  };
}

function coreStats(
  stats: MobCombatStats,
): Pick<MobCombatStats, 'hp' | 'damage' | 'intervalSec' | 'explosive' | 'armor' | 'armorToughness'> {
  return {
    hp: stats.hp,
    damage: stats.damage,
    intervalSec: stats.intervalSec,
    explosive: stats.explosive,
    armor: stats.armor,
    armorToughness: stats.armorToughness,
  };
}

function mobSighting(name: string, distance: number, overrides: Partial<MobSighting> = {}): MobSighting {
  const base = {
    id: 100,
    name,
    distance,
    position: { x: distance, y: 64, z: 0.5 },
    hp: 20,
    damage: 3,
    intervalSec: 1,
    explosive: false,
    known: true,
    kind: 'hostile' as const,
    inWater: false,
    aggro: true,
    threat: true,
    followRange: 35,
    ...overrides,
  };
  return {
    ...base,
    attacks: overrides.attacks ?? [
      {
        attack: 'melee',
        damage: base.damage,
        intervalSec: base.intervalSec,
        damageType: 'mob_attack',
        ranged: base.ranged === true,
        special: base.special === true,
      },
    ],
  };
}

test('扫描：真实注册表分类值 Hostile mobs 识别未知敌对，中立生物不被误算成通用敌对', () => {
  const bot = makeBot({
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '7': { id: 7, name: 'zombie', position: { x: 3.5, y: 64, z: 0.5 } },
      '8': { id: 8, name: 'enderman', position: { x: 4.5, y: 64, z: 0.5 } },
    },
  });
  assert.deepEqual(
    scanTargets(bot, 96).map((t) => t.name),
    ['zombie'],
  );
  bot.entities['9'] = { id: 9, name: 'breeze', position: { x: 5.5, y: 64, z: 0.5 } };
  assert.equal(
    scanTargets(bot, 96).some((t) => t.name === 'breeze'),
    true,
  );
  assert.equal(
    scanTargets(bot, 96).some((t) => t.name === 'enderman'),
    false,
  );
  assert.equal(
    scanThreats(bot).some((t) => t.name === 'enderman'),
    false,
  );

  // 表里没有的物种：按注册表真实分类 Hostile mobs 兜底，仍标 hostile 并使用保守档案。
  bot.entities['10'] = {
    id: 10,
    name: 'mystery_hostile',
    position: { x: 2.5, y: 64, z: 0.5 },
    eyeHeight: 1.62,
    attributes: { 'minecraft:follow_range': { value: 16 } },
  };
  bot.registry.entitiesByName.mystery_hostile = { category: 'Hostile mobs' };
  const mystery = scanTargets(bot, 96).find((t) => t.name === 'mystery_hostile');
  assert.ok(mystery != null, '未知敌对必须命中分类兜底');
  assert.equal(mystery.kind, 'hostile');
  assert.equal(mystery.threat, true);
  assert.equal(mystery.hp, 20);
  assert.equal(mystery.damage, 3);
  assert.equal(mystery.intervalSec, 1);

  // 中立生物即使注册表分类写成 Hostile mobs，也以原版行为分类为准，不进入通用敌对。
  bot.registry.entitiesByName.enderman = { category: 'Hostile mobs' };
  assert.equal(
    scanThreats(bot).some((t) => t.name === 'enderman'),
    false,
  );
});

test('扫描：食物生物按原版索敌判定，不因 kind=food 被硬编码成非仇恨', () => {
  const bot = makeBot({
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '11': {
        id: 11,
        name: 'cow',
        position: { x: 3.5, y: 64, z: 0.5 },
        target: { id: 1 },
      },
    },
  });
  const cow = scanTargets(bot, 16).find((t) => t.name === 'cow');
  assert.ok(cow != null);
  assert.equal(cow.kind, 'food');
  assert.equal(cow.aggro, true, '已有明确目标的食物生物仍按索敌结果标记 aggro');
  assert.equal(cow.threat, true);

  const plainBot = makeBot({
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '11': { id: 11, name: 'cow', position: { x: 3.5, y: 64, z: 0.5 } },
    },
  });
  const plain = scanTargets(plainBot, 16).find((t) => t.name === 'cow');
  assert.equal(plain?.aggro, false, '未被激怒的被动食物动物不会锁定玩家');
  assert.equal(plain?.threat, false);
});

test('威胁：33 格僵尸算威胁，20 格骷髅不算；墙/玻璃/树叶阻挡，水不阻挡；超 128 格不算', () => {
  const bot = makeBot({
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '7': { id: 7, name: 'zombie', position: { x: 33.5, y: 64, z: 0.5 } },
      '8': { id: 8, name: 'skeleton', position: { x: 20.5, y: 64, z: 0.5 } },
    },
  });
  assert.deepEqual(
    scanThreats(bot).map((t) => t.name),
    ['zombie'],
  );

  const visibleZombie = makeBot({
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '7': { id: 7, name: 'zombie', position: { x: 5.5, y: 64, z: 0.5 } },
    },
  });
  assert.deepEqual(
    scanThreats(visibleZombie).map((t) => t.name),
    ['zombie'],
  );

  for (const blockName of ['stone', 'glass', 'oak_leaves']) {
    const walled = makeBot({
      entities: {
        '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
        '7': { id: 7, name: 'zombie', position: { x: 5.5, y: 64, z: 0.5 } },
      },
      blockAt: (pos: { x: number; y: number; z: number }) =>
        pos.x === 2 && pos.y === 65 ? { name: blockName, boundingBox: 'block' } : air(pos),
    });
    assert.deepEqual(scanThreats(walled), [], `${blockName} 是碰撞方块，应挡住视线`);
  }

  const throughWater = makeBot({
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '7': { id: 7, name: 'zombie', position: { x: 5.5, y: 64, z: 0.5 } },
    },
    blockAt: (pos: { x: number; y: number; z: number }) =>
      pos.x === 2 && pos.y === 65 ? { name: 'water', boundingBox: 'block', liquid: true } : air(pos),
  });
  assert.deepEqual(
    scanThreats(throughWater).map((t) => t.name),
    ['zombie'],
    '流体不阻挡视线',
  );

  const far = makeBot({
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '7': {
        id: 7,
        name: 'zombie',
        position: { x: 130.5, y: 64, z: 0.5 },
        attributes: { 'minecraft:follow_range': { value: 200 } },
      },
    },
  });
  assert.deepEqual(scanThreats(far), [], '超过 128 格射线上限直接判定不可见');
});

test('目标条件：canMobTargetPlayer 同维度、存活、可攻击、队伍与距离/视线', () => {
  const raw = { id: 7, name: 'zombie', position: { x: 5.5, y: 64, z: 0.5 } };
  const bot = makeBot({ entities: { '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } }, '7': raw } });
  assert.equal(canMobTargetPlayer(bot, raw), true);
  assert.equal(
    canMobTargetPlayer(bot, { ...raw, position: { x: Number.NaN, y: 64, z: 0.5 } }),
    null,
    '坐标读不到时目标判定是未知而不是 false',
  );
  assert.equal(canMobTargetPlayer(bot, { ...raw, health: 0 }), false, '死亡目标不可锁定');
  assert.equal(canMobTargetPlayer(bot, { ...raw, dimension: 'minecraft:the_nether' }), false, '不同维度不可锁定');
  assert.equal(canMobTargetPlayer(bot, { ...raw, name: 'enderman' }), false, '中立生物不做通用敌对索敌');
  const walled = makeBot({
    entities: { '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } }, '7': raw },
    blockAt: (pos: { x: number; y: number; z: number }) =>
      pos.x === 2 && pos.y === 65 ? { name: 'stone', boundingBox: 'block' } : air(pos),
  });
  assert.equal(canMobTargetPlayer(walled, raw), false, '视线被墙挡住');
  assert.equal(canMobTargetPlayer(walled, { ...raw, target: { id: 1 } }), false, '引擎 target 字段不能绕过视线');
  assert.equal((bot.game as any).gameMode, undefined);
  assert.equal(
    canMobTargetPlayer({ ...bot, game: { dimension: 'minecraft:overworld', gameMode: 'creative' } }, raw),
    false,
    '创造模式玩家不可被攻击',
  );
});

test('威胁：读取实体自身 follow_range 属性，不查静态表', () => {
  const bot = makeBot({
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '7': {
        id: 7,
        name: 'zombie',
        position: { x: 90.5, y: 64, z: 0.5 },
        attributes: { 'minecraft:follow_range': { value: 100 } },
      },
    },
  });
  const [zombie] = scanThreats(bot);
  assert.equal(zombie?.name, 'zombie');
  assert.equal(zombie?.followRange, 100);
  assert.equal(followRangeFor('zombie', bot.entities['7']), 100);

  // 没有属性时回退原版 1.21.4 默认表。
  assert.equal(followRangeFor('zombie'), 35);
  assert.equal(followRangeFor('skeleton'), 16);
  assert.equal(followRangeFor('unknown_mob'), null);
  assert.equal(safeDistanceFor('zombie'), 43.75);
  assert.equal(safeDistanceFor('spider'), 20);
  assert.equal(safeDistanceFor('enderman'), 80);
  assert.equal(safeDistanceFor('unknown_mob'), null);
});

test('目标保留使用可见度调整范围并支持头颅减半', () => {
  // 原版 LivingEntity.getVisibilityPercent：玩家戴对应生物头颅时该生物可见度 ×0.5
  // （jar 1.21.4：SKELETON+skeleton_skull、ZOMBIE+zombie_head、PIGLIN/PIGLIN_BRUTE+piglin_head、
  //  CREEPER+creeper_head）。有效范围 = max(follow_range × 可见度, 2.0)。
  const slots: any[] = new Array(46).fill(null);
  let walled = false;
  const bot = makeBot({
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '7': { id: 7, name: 'zombie', position: { x: 20.5, y: 64, z: 0.5 } },
      '8': { id: 8, name: 'skeleton', position: { x: 10.5, y: 64, z: 0.5 } },
    },
    inventory: { slots },
    blockAt: (pos: { x: number; y: number; z: number }) =>
      walled && pos.x === 2 && pos.y === 65 ? { name: 'stone', boundingBox: 'block' } : air(pos),
  });
  const setHead = (name: string | null): void => {
    slots[5] = name == null ? null : { name };
  };
  assert.equal(effectiveFollowRange(bot, bot.entities['7']), 35);
  assert.equal(effectiveFollowRange(bot, bot.entities['8']), 16);
  assert.deepEqual(
    scanThreats(bot).map((t) => t.name),
    ['skeleton', 'zombie'],
  );

  // 僵尸头只对僵尸减半：机器人 (0.5,64,0.5) 到僵尸 (20.5,64,0.5) 距离 20 > 35×0.5=17.5 脱离，
  // 骷髅距离 10 < 16 仍在。
  setHead('zombie_head');
  assert.equal(effectiveFollowRange(bot, bot.entities['7']), 17.5);
  assert.equal(effectiveFollowRange(bot, bot.entities['8']), 16);
  assert.deepEqual(
    scanThreats(bot).map((t) => t.name),
    ['skeleton'],
  );

  // 骷髅头只对骷髅减半：骷髅距离 10 > 16×0.5=8 脱离，僵尸距离 20 < 35 仍在。
  setHead('skeleton_skull');
  assert.equal(effectiveFollowRange(bot, bot.entities['8']), 8);
  assert.equal(effectiveFollowRange(bot, bot.entities['7']), 35);
  assert.deepEqual(
    scanThreats(bot).map((t) => t.name),
    ['zombie'],
  );

  // 最低有效距离 2 格同样在头颅减半后生效。
  const tiny = makeBot({
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '7': {
        id: 7,
        name: 'zombie',
        position: { x: 2.0, y: 64, z: 0.5 },
        attributes: { 'minecraft:follow_range': { value: 3 } },
      },
    },
    inventory: { slots: new Array(46).fill(null).fill({ name: 'zombie_head' }, 5, 6) },
  });
  assert.equal(effectiveFollowRange(tiny, tiny.entities['7']), 2);
  assert.equal(scanThreats(tiny).length, 1);

  // 追踪保留同样走可见度调整后的有效范围：视线丢失 + 戴头颅导致超出有效范围时立即移除，不走宽限。
  setHead(null);
  let now = 0;
  walled = false;
  const tracker = new ThreatTracker(bot, { now: () => now });
  assert.deepEqual(
    tracker.scan().map((t) => t.name),
    ['skeleton', 'zombie'],
  );
  walled = true;
  setHead('zombie_head');
  now = 1000;
  assert.deepEqual(
    tracker.scan().map((t) => t.name),
    ['skeleton'],
    '僵尸超过可见度调整后的 17.5 格有效范围，即使还在宽限内也立即移除；骷髅仍在宽限内',
  );

  // 潜行（0.8）对保留同样生效：距离 17 > 20×0.8=16。
  const sneaky = makeBot({
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '7': {
        id: 7,
        name: 'zombie',
        position: { x: 17.5, y: 64, z: 0.5 },
        attributes: { 'minecraft:follow_range': { value: 20 } },
      },
    },
  });
  let sneakyWalled = false;
  let sneakyNow = 0;
  let sneak = false;
  sneaky.blockAt = (pos: { x: number; y: number; z: number }) =>
    sneakyWalled && pos.x === 2 && pos.y === 65 ? { name: 'stone', boundingBox: 'block' } : air(pos);
  Object.defineProperty(sneaky.entity, 'sneaking', { get: () => sneak });
  const sneakyTracker = new ThreatTracker(sneaky, { now: () => sneakyNow });
  assert.equal(sneakyTracker.scan().length, 1);
  sneakyWalled = true;
  sneak = true;
  sneakyNow = 1000;
  assert.deepEqual(sneakyTracker.scan(), [], '潜行后有效范围 16 < 距离 17，保留目标立即移除');

  // 头颅也可从 mineflayer 1.21.4 的 entity.equipment（第 6 槽=head）读取。
  const equipmentBot = makeBot({
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '7': { id: 7, name: 'zombie', position: { x: 20.5, y: 64, z: 0.5 } },
    },
  });
  (equipmentBot.entity as any).equipment = [null, null, null, null, null, { name: 'zombie_head' }];
  assert.equal(effectiveFollowRange(equipmentBot, equipmentBot.entities['7']), 17.5);
  // 不匹配的头颅不降可见度。
  (equipmentBot.entity as any).equipment = [null, null, null, null, null, { name: 'creeper_head' }];
  assert.equal(effectiveFollowRange(equipmentBot, equipmentBot.entities['7']), 35);
  // 对象槽位不是 1.21.4 装备协议形态，不生效。
  (equipmentBot.entity as any).equipment = { head: { name: 'zombie_head' } };
  assert.equal(effectiveFollowRange(equipmentBot, equipmentBot.entities['7']), 35);
});

test('可见度：1.21.4 六槽装备布局（主手/副手/靴/腿/胸/头）与隐身护甲比例', () => {
  const invisibilityId = 13;
  const bot = makeBot({
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '7': {
        id: 7,
        name: 'zombie',
        position: { x: 18.0, y: 64, z: 0.5 },
        attributes: { 'minecraft:follow_range': { value: 35 } },
      },
    },
  });
  (bot.entity as any).effects = { [invisibilityId]: { id: invisibilityId, amplifier: 0, duration: 100 } };

  // 隐身 + 副手 + 无头盔：护甲可见比例 3/4 → 35 × 0.7 × 0.75 = 18.375。
  const near = (actual: number, expected: number, message: string): void => {
    assert.ok(Math.abs(actual - expected) < 1e-9, `${message}：${actual} != ${expected}`);
  };
  (bot.entity as any).equipment = [
    null,
    { name: 'shield' },
    { name: 'diamond_boots' },
    { name: 'diamond_leggings' },
    { name: 'diamond_chestplate' },
    null,
  ];
  near(effectiveFollowRange(bot, bot.entities['7'])!, 18.375, '副手不计护甲，缺头盔按 3/4');

  // 只有副手、没有护甲：护甲可见比例按 0.1 下限，且副手不是护甲。
  (bot.entity as any).equipment = [null, { name: 'shield' }, null, null, null, null];
  near(effectiveFollowRange(bot, bot.entities['7'])!, 2.45, '副手不贡献护甲可见比例');

  // 头颅（第 6 槽 head）既算一件护甲，也触发对应生物头颅的 ×0.5 减半。
  (bot.entity as any).equipment = [
    null,
    { name: 'shield' },
    { name: 'diamond_boots' },
    { name: 'diamond_leggings' },
    { name: 'diamond_chestplate' },
    { name: 'zombie_head' },
  ];
  near(effectiveFollowRange(bot, bot.entities['7'])!, 12.25, '头颅在槽 5 且减少可见度');

  // 稀疏长度 5 数组按 1.21.4 槽位 2–5 解释：2 靴/3 腿/4 胸有值、5 头缺省；
  // 不按旧五槽布局把第 4 槽当头盔（所以无头颅减半，护甲可见 3/4）。
  (bot.entity as any).equipment = [
    null,
    { name: 'shield' },
    { name: 'diamond_boots' },
    { name: 'diamond_leggings' },
    { name: 'zombie_head' },
  ];
  near(effectiveFollowRange(bot, bot.entities['7'])!, 18.375, '五元素稀疏数组按 1.21.4 槽位解释');
});

test('不因引擎 target 字段绕过视线', () => {
  let walled = true;
  const raw: any = {
    id: 7,
    name: 'zombie',
    position: { x: 5.5, y: 64, z: 0.5 },
    target: { id: 1 },
  };
  const bot = makeBot({
    entities: { '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } }, '7': raw },
    blockAt: (pos: { x: number; y: number; z: number }) =>
      walled && pos.x === 2 && pos.y === 65 ? { name: 'stone', boundingBox: 'block' } : air(pos),
  });
  assert.equal(canMobTargetPlayer(bot, raw), false, '有 target 字段也不能穿过实墙');
  assert.deepEqual(scanThreats(bot), []);

  const targetIdOnly: any = {
    id: 7,
    name: 'zombie',
    position: { x: 5.5, y: 64, z: 0.5 },
    targetId: 1,
  };
  bot.entities['7'] = targetIdOnly;
  assert.equal(canMobTargetPlayer(bot, targetIdOnly), false, 'targetId 同样不能绕过视线');
  assert.deepEqual(scanThreats(bot), []);

  walled = false;
  assert.equal(canMobTargetPlayer(bot, targetIdOnly), true, '视线通畅时已锁定目标仍按原版可锁定');

  // target 字段也不能绕过可见度调整后的有效范围（机器人到僵尸距离 17 > 潜行 20×0.8=16）。
  const sneakyBot = makeBot({
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '7': {
        id: 7,
        name: 'zombie',
        position: { x: 17.5, y: 64, z: 0.5 },
        attributes: { 'minecraft:follow_range': { value: 20 } },
        target: { id: 1 },
      },
    },
  });
  (sneakyBot.entity as any).sneaking = true;
  assert.equal(canMobTargetPlayer(sneakyBot, sneakyBot.entities['7']), false);
  assert.deepEqual(scanThreats(sneakyBot), []);
});

test('空气/部分形状/含水/不可读方块的碰撞与水状态', () => {
  const low = { x: 0.5, y: 64.25, z: 0.5 };
  const high = { x: 0.5, y: 64.75, z: 0.5 };
  const lowEnd = { x: 5.5, y: 64.25, z: 0.5 };
  const highEnd = { x: 5.5, y: 64.75, z: 0.5 };

  // 空气：字符串名与真实方块（boundingBox empty / shapes []）都无碰撞且不是水。
  assert.equal(hasVanillaLineOfSight(makeBot({ blockAt: () => 'air' }), low, lowEnd), true);
  assert.equal(hasVanillaLineOfSight(makeBot(), low, lowEnd), true);
  assert.equal(isInWaterAt(makeBot({ blockAt: () => 'air' }), { x: 2.5, y: 64, z: 0.5 }), false);
  assert.equal(isInWaterAt(makeBot({ blockAt: () => 'minecraft:air' }), { x: 2.5, y: 64, z: 0.5 }), false);

  // 部分形状：下半砖挡住低位射线、高位射线从上表面掠过；boundingBox=block 但 shapes=[] 仍按整块碰撞。
  const slab = { name: 'oak_slab', boundingBox: 'block', shapes: [[0, 0, 0, 1, 0.5, 1]] };
  const slabBot = makeBot({
    blockAt: (pos: { x: number; y: number; z: number }) =>
      pos.x === 2 && pos.y === 64 && pos.z === 0 ? slab : air(pos),
  });
  assert.equal(hasVanillaLineOfSight(slabBot, low, lowEnd), false, '下半砖挡住低位射线');
  assert.equal(hasVanillaLineOfSight(slabBot, high, highEnd), true, '高位射线从砖上方掠过');
  const fallbackStone = makeBot({
    blockAt: (pos: { x: number; y: number; z: number }) =>
      pos.x === 2 && pos.y === 64 ? { name: 'stone', boundingBox: 'block', shapes: [] } : air(pos),
  });
  assert.equal(hasVanillaLineOfSight(fallbackStone, low, lowEnd), false, 'shapes 为空时退回 boundingBox');

  // 含水方块：仍按碰撞形状挡视线，同时水状态为 true；properties 支持 boolean/string。
  const waterloggedStairs = {
    name: 'oak_stairs',
    boundingBox: 'block',
    shapes: [[0, 0, 0, 1, 0.5, 1]],
    getProperties: () => ({ waterlogged: true }),
  };
  const wetBot = makeBot({
    blockAt: (pos: { x: number; y: number; z: number }) => (pos.x === 2 && pos.y === 64 ? waterloggedStairs : air(pos)),
  });
  assert.equal(hasVanillaLineOfSight(wetBot, low, lowEnd), false);
  assert.equal(hasVanillaLineOfSight(wetBot, high, highEnd), true);
  assert.equal(isInWaterAt(wetBot, { x: 2.5, y: 64, z: 0.5 }), true);
  assert.equal(
    isInWaterAt(makeBot({ blockAt: () => ({ name: 'oak_slab', properties: { waterlogged: 'true' } }) }), {
      x: 2.5,
      y: 64,
      z: 0.5,
    }),
    true,
  );
  assert.equal(
    isInWaterAt(makeBot({ blockAt: () => ({ name: 'oak_slab', properties: { waterlogged: false } }) }), {
      x: 2.5,
      y: 64,
      z: 0.5,
    }),
    false,
  );

  // 不可读：null / 抛错 / 空对象 / 形状不可读都返回未知（null），不猜安全或实体，也不猜干燥。
  assert.equal(hasVanillaLineOfSight(makeBot({ blockAt: () => null }), low, lowEnd), null);
  assert.equal(
    hasVanillaLineOfSight(
      makeBot({
        blockAt: () => {
          throw new Error('chunk unloaded');
        },
      }),
      low,
      lowEnd,
    ),
    null,
  );
  assert.equal(hasVanillaLineOfSight(makeBot({ blockAt: () => ({}) }), low, lowEnd), null);
  assert.equal(
    hasVanillaLineOfSight(makeBot({ blockAt: () => ({ name: 'stone', shapes: 'unknown' }) }), low, lowEnd),
    null,
  );
  assert.equal(isInWaterAt(makeBot({ blockAt: () => null }), { x: 2.5, y: 64, z: 0.5 }), null);
  assert.equal(
    isInWaterAt(
      makeBot({
        blockAt: () => ({
          name: 'oak_slab',
          getProperties: () => {
            throw new Error('unreadable');
          },
        }),
      }),
      { x: 2.5, y: 64, z: 0.5 },
    ),
    null,
  );

  // 世界不可读时威胁扫描标记 unknown（known=false），不把未知当零威胁。
  const unreadableWorld = makeBot({
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '7': { id: 7, name: 'zombie', position: { x: 5.5, y: 64, z: 0.5 } },
    },
    blockAt: () => null,
  });
  const scan = scanThreatContext(unreadableWorld, 16);
  assert.equal(scan.known, false);
  assert.deepEqual(scan.threats, []);
  assert.equal(scan.candidates.length, 1);
  assert.equal(scan.candidates[0]?.threat, false);
  assert.equal(scan.candidates[0]?.aggro, false);
});

test('非生物分类唯一实现（威胁与快照一致）', () => {
  const nonMobs: Array<Record<string, unknown>> = [
    { id: 20, name: 'player', username: 'zombie', position: { x: 3, y: 64, z: 0.5 } },
    { id: 21, name: 'item', displayName: 'zombie', position: { x: 4, y: 64, z: 0.5 } },
    { id: 22, name: 'zombie', type: 'item', position: { x: 5, y: 64, z: 0.5 } },
    { id: 23, name: 'zombie', kind: 'projectile', position: { x: 6, y: 64, z: 0.5 } },
    { id: 24, name: 'armor_stand', position: { x: 7, y: 64, z: 0.5 } },
    { id: 25, name: 'zombie', username: 'Zed', position: { x: 8, y: 64, z: 0.5 } },
  ];
  for (const raw of nonMobs) {
    assert.equal(isNonMobEntity(raw as any), true, `${String(raw.name)}#${String(raw.id)} 是非生物实体`);
  }
  assert.equal(isNonMobEntity({ id: 7, name: 'zombie' }), false);
  assert.equal(isNonMobEntity({ id: 11, name: 'cow' }), false);

  // 威胁扫描与快照共用同一分类：非生物既不当候选/威胁，也不赋战力。
  const bot = makeBot({
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '7': { id: 7, name: 'zombie', position: { x: 9.5, y: 64, z: 0.5 } },
      ...Object.fromEntries(nonMobs.map((raw) => [String(raw.id), raw])),
    },
  });
  const scan = scanThreatContext(bot, 32);
  assert.deepEqual(
    scan.candidates.map((target) => target.id),
    [7],
  );
  assert.deepEqual(
    scan.threats.map((target) => target.id),
    [7],
  );

  const state = snapshotFromBot(
    {
      username: 'Bot',
      entity: { id: 1, position: { x: 0.5, y: 64, z: 0.5 }, eyeHeight: 1.62 },
      health: 20,
      food: 20,
      foodSaturation: 5,
      inventory: { slots: new Array(46).fill(null) },
      heldItem: null,
      quickBarSlot: 0,
      game: { dimension: 'minecraft:overworld' },
      time: { timeOfDay: 6000, day: 1 },
      isRaining: false,
      currentWindow: null,
      registry: { entitiesByName: {} },
      getControlState: () => false,
      blockAt: (pos: { x: number; y: number; z: number }) => ({ name: 'air', boundingBox: 'empty', position: pos }),
      entities: {
        '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
        ...Object.fromEntries(nonMobs.map((raw) => [String(raw.id), raw])),
      },
    },
    null,
    null,
  );
  for (const raw of nonMobs) {
    const entity = state.entities.find((entry) => entry.id === Number(raw.id));
    assert.ok(entity != null, `快照应列出 ${String(raw.name)}#${String(raw.id)}`);
    assert.equal(entity.power, undefined, '非生物不赋战力');
    assert.notEqual(entity.threat, true, '非生物不标威胁');
    assert.equal('threat' in entity, false);
  }
  assert.equal(state.entitiesPower, 0);
});

test('威胁：有效索敌距离按目标可见度调整并保留最小 2 格', () => {
  const bot = makeBot({
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '7': {
        id: 7,
        name: 'zombie',
        position: { x: 17.5, y: 64, z: 0.5 },
        attributes: { 'minecraft:follow_range': { value: 20 } },
      },
    },
  });
  assert.equal(scanThreats(bot).length, 1);
  (bot.entity as any).sneaking = true;
  assert.equal(scanThreats(bot).length, 0, '潜行目标可见度 0.8，有效距离 16 格');

  const tinyRange = makeBot({
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '7': {
        id: 7,
        name: 'zombie',
        position: { x: 2.0, y: 64, z: 0.5 },
        attributes: { 'minecraft:follow_range': { value: 1 } },
      },
    },
  });
  assert.equal(scanThreats(tinyRange).length, 1, '再小的跟随距离也保留原版 2 格下限');
});

test('威胁：未知 Hostile mobs 且无 attributes 时保持 followRange=null 并按保守威胁处理', () => {
  const bot = makeBot({
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '10': { id: 10, name: 'mystery_hostile', position: { x: 5.5, y: 64, z: 0.5 }, eyeHeight: 1.62 },
    },
  });
  bot.registry.entitiesByName.mystery_hostile = { category: 'Hostile mobs' };

  const sighting = scanTargets(bot, 16).find((t) => t.name === 'mystery_hostile');
  assert.ok(sighting != null, '未知敌对必须进入候选');
  assert.equal(sighting.kind, 'hostile');
  assert.equal(sighting.followRange, null, '不编造跟随距离数字');
  assert.equal(sighting.aggro, true);
  assert.equal(sighting.threat, true);
  assert.deepEqual(
    scanThreats(bot).map((t) => t.name),
    ['mystery_hostile'],
    'range 未知不能当成零威胁',
  );

  // 仍受原版 128 格上限、视线、同维度、存活、队伍/攻击合法性约束。
  const airAt = bot.blockAt;
  bot.blockAt = (pos: { x: number; y: number; z: number }) =>
    pos.x === 2 && pos.y === 65 ? { name: 'stone', boundingBox: 'block' } : airAt(pos);
  assert.deepEqual(scanThreats(bot), [], '视线被挡不算威胁');
  bot.blockAt = airAt;
  bot.entities['10'].position = { x: 130.5, y: 64, z: 0.5 };
  assert.deepEqual(scanThreats(bot), [], '超过 128 格不算威胁');
  bot.entities['10'].position = { x: 5.5, y: 64, z: 0.5 };
  assert.equal(scanThreats(bot).length, 1);
  (bot.entity as any).team = 'red';
  bot.entities['10'].team = 'red';
  assert.deepEqual(scanThreats(bot), [], '同队不算威胁');
});

test('威胁：隐身效果 id 锚定真实 1.21.4 效果表（13），registry 优先解析', () => {
  const require = createRequire(import.meta.url);
  const effects = require('minecraft-data')('1.21.4').effects as Record<
    string,
    { id?: number; name?: string; displayName?: string }
  >;
  const findEffectId = (pattern: RegExp): number => {
    const entry = Object.values(effects).find((effect) =>
      pattern.test(String(effect.name ?? effect.displayName ?? '')),
    );
    assert.ok(entry?.id != null, `1.21.4 效果表缺少 ${pattern}`);
    return Number(entry.id);
  };
  const invisibilityId = findEffectId(/^invisibility$/i);
  const blindnessId = findEffectId(/^blindness$/i);
  assert.equal(invisibilityId, 13, '原版 1.21.4 隐身效果网络 id 是 13');
  assert.equal(blindnessId, 14, '原版 1.21.4 失明效果网络 id 是 14');

  const makeSeeingBot = (): any =>
    makeBot({
      entities: {
        '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
        '7': {
          id: 7,
          name: 'zombie',
          position: { x: 17.5, y: 64, z: 0.5 },
          attributes: { 'minecraft:follow_range': { value: 20 } },
        },
      },
    });

  // 回退表：无 registry 效果表时按真实 1.21.4 id 识别隐身。
  const bot = makeSeeingBot();
  assert.equal(scanThreats(bot).length, 1);
  (bot.entity as any).effects = { [invisibilityId]: { id: invisibilityId, amplifier: 1, duration: 100 } };
  assert.equal(
    scanThreats(bot).length,
    0,
    '真实 1.21.4 隐身数字 id 13（无 name/displayName）识别为隐身，有效距离降到 2 格',
  );
  (bot.entity as any).effects = { [blindnessId]: { id: blindnessId, amplifier: 0, duration: 100 } };
  assert.equal(scanThreats(bot).length, 1, '失明 id 14 不是隐身，不误降可见度');

  // registry 优先：非默认数字 id 从效果表解析；表里明确标成失明时以表为准。
  const regBot = makeSeeingBot();
  regBot.registry.effects = {
    '2': { id: 2, name: 'Invisibility', displayName: 'Invisibility' },
    '13': { id: 13, name: 'Blindness', displayName: 'Blindness' },
  };
  (regBot.entity as any).effects = { 2: { id: 2, amplifier: 0, duration: 100 } };
  assert.equal(scanThreats(regBot).length, 0, 'registry 解析出的非默认数字 id 隐身同样生效');
  (regBot.entity as any).effects = { 13: { id: 13, amplifier: 0, duration: 100 } };
  assert.equal(scanThreats(regBot).length, 1, 'registry 明确标成失明时优先于回退表');
});

test('威胁：不同维度不能锁定玩家，同队也不锁定', () => {
  const bot = makeBot({
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '7': {
        id: 7,
        name: 'zombie',
        position: { x: 5.5, y: 64, z: 0.5 },
        dimension: 'minecraft:the_nether',
      },
    },
  });
  assert.deepEqual(scanThreats(bot), []);
  bot.entities['7'].dimension = 'minecraft:overworld';
  assert.equal(scanThreats(bot).length, 1);
  (bot.entity as any).team = 'red';
  bot.entities['7'].team = 'red';
  assert.deepEqual(scanThreats(bot), [], '队伍不同才可攻击');
});

test('视线：眼到眼方块碰撞射线，目标眼高不同导致阻挡结果不同', () => {
  const wallAt = (pos: { x: number; y: number; z: number }) =>
    pos.x === 2 && pos.y === 65 ? { name: 'stone', boundingBox: 'block' } : air(pos);
  const lowEye = makeBot({
    entity: { id: 1, position: { x: 0.5, y: 64, z: 0.5 }, eyeHeight: 0.2 },
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '7': { id: 7, name: 'zombie', position: { x: 5.5, y: 64, z: 0.5 } },
    },
    blockAt: wallAt,
  });
  const highEye = makeBot({
    entity: { id: 1, position: { x: 0.5, y: 64, z: 0.5 }, eyeHeight: 2.0 },
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '7': { id: 7, name: 'zombie', position: { x: 5.5, y: 64, z: 0.5 } },
    },
    blockAt: wallAt,
  });
  assert.equal(scanThreats(lowEye).length, 1, '目标眼睛低于墙顶，视线从墙下穿过');
  assert.equal(scanThreats(highEye).length, 0, '目标眼睛抬高后视线撞墙');

  // 怪物眼睛到目标眼睛：直接调用射线函数验证。
  assert.equal(hasVanillaLineOfSight(lowEye, { x: 5.5, y: 65.74, z: 0.5 }, { x: 0.5, y: 64.2, z: 0.5 }), true);
  assert.equal(hasVanillaLineOfSight(highEye, { x: 5.5, y: 65.74, z: 0.5 }, { x: 0.5, y: 66, z: 0.5 }), false);
  assert.equal(
    hasVanillaLineOfSight(lowEye, { x: 0.5, y: 65.62, z: 0.5 }, { x: 130, y: 65.62, z: 0.5 }),
    false,
    '视线距离超过 128 格直接不可见',
  );
});

test('水中状态：按真实方块/液体/含水方块判定，读不到返回 null', () => {
  const drownedPos = { x: 2.5, y: 64, z: 0.5 };
  const land = makeBot();
  assert.equal(isInWaterAt(land, drownedPos), false, '陆地溺尸不是水里');

  for (const block of [
    { name: 'water' },
    { name: 'minecraft:flowing_water' },
    { name: 'oak_stairs', getProperties: () => ({ waterlogged: true }) },
  ]) {
    const bot = makeBot({
      blockAt: (pos: { x: number; y: number; z: number }) =>
        Math.floor(pos.x) === 2 && Math.floor(pos.y) === 64 && Math.floor(pos.z) === 0 ? block : air(pos),
    });
    assert.equal(isInWaterAt(bot, drownedPos), true, `${block.name} 应判为在水里`);
  }

  const unreadable = makeBot({ blockAt: () => null });
  assert.equal(isInWaterAt(unreadable, drownedPos), null, '方块读不到返回 null，不返回 false');
  const throwing = makeBot({
    blockAt: () => {
      throw new Error('chunk unloaded');
    },
  });
  assert.equal(isInWaterAt(throwing, drownedPos), null, '方块读取抛错返回 null');
  const noBlockAt = makeBot({ blockAt: undefined });
  assert.equal(isInWaterAt(noBlockAt, drownedPos), null);
});

test('ThreatTracker：视线丢失宽限 3000ms，重新可见清零，离开跟随距离立即移除', () => {
  let now = 0;
  let walled = false;
  const bot = makeBot({
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '7': { id: 7, name: 'zombie', position: { x: 5.5, y: 64, z: 0.5 } },
    },
    blockAt: (pos: { x: number; y: number; z: number }) =>
      walled && pos.x === 2 && pos.y === 65 ? { name: 'stone', boundingBox: 'block' } : air(pos),
  });
  const tracker = new ThreatTracker(bot, { now: () => now });
  assert.deepEqual(
    tracker.scan().map((t) => t.name),
    ['zombie'],
  );

  // 视线被挡：2000ms 仍保留，3000ms 仍保留，超过 3000ms 才移除。
  walled = true;
  now = 2000;
  assert.deepEqual(
    tracker.scan().map((t) => t.name),
    ['zombie'],
    '遮挡 2000ms 内仍在宽限内',
  );
  now = 3000;
  assert.deepEqual(
    tracker.scan().map((t) => t.name),
    ['zombie'],
    '恰好 3000ms 尚未超过宽限',
  );
  now = 3001;
  assert.deepEqual(tracker.scan(), [], '超过 3000ms 移除');

  // 重新可见后宽限清零。
  walled = false;
  now = 4000;
  assert.deepEqual(
    tracker.scan().map((t) => t.name),
    ['zombie'],
  );
  walled = true;
  now = 6000;
  assert.deepEqual(
    tracker.scan().map((t) => t.name),
    ['zombie'],
    '从最后一次可见 4000 起算 2000ms 仍保留',
  );
  now = 6500;
  walled = false;
  assert.equal(tracker.scan().length, 1, '重新可见');
  walled = true;
  now = 8500;
  assert.deepEqual(
    tracker.scan().map((t) => t.name),
    ['zombie'],
    '重新可见把宽限起点重置到 6500',
  );
  now = 9501;
  assert.deepEqual(tracker.scan(), [], '超过重新起算的 3000ms 移除');

  // 离开跟随距离立即移除（即使视线无遮挡也不在宽限内）。
  walled = false;
  now = 10000;
  assert.equal(tracker.scan().length, 1);
  bot.entities['7'].position = { x: 40.5, y: 64, z: 0.5 };
  assert.deepEqual(tracker.scan(), [], '离开僵尸 35 格跟随距离立即移除');
  bot.entities['7'].position = { x: 5.5, y: 64, z: 0.5 };
  now = 10001;
  assert.equal(tracker.scan().length, 1, '再次进入距离立即判定为威胁');
  bot.entities['7'].position = { x: 130.5, y: 64, z: 0.5 };
  bot.entities['7'].attributes = { 'minecraft:follow_range': { value: 200 } };
  assert.deepEqual(tracker.scan(), [], '离开 128 格立即移除');
});

test('安全距离：未知生物不判安全，安全间距为负无穷', () => {
  assert.equal(safeDistanceFor('unknown_mob'), null);
  assert.equal(isSafeFrom([mobSighting('unknown_mob', 500, { followRange: null })]), false);
  assert.equal(isSafeFrom([mobSighting('zombie', 30)]), false);
  assert.equal(isSafeFrom([mobSighting('zombie', 50)]), true);
  assert.equal(isSafeFrom([]), true);

  const self = { x: 0, y: 64, z: 0 };
  assert.equal(
    safetyMarginAt(self, [{ name: 'unknown_mob', position: { x: 100, y: 64, z: 0 } }]),
    Number.NEGATIVE_INFINITY,
  );
  assert.equal(
    safetyMarginAt(self, [
      { name: 'zombie', position: { x: 100, y: 64, z: 0 } },
      { name: 'unknown_mob', position: { x: 200, y: 64, z: 0 } },
    ]),
    Number.NEGATIVE_INFINITY,
  );
});

test('战斗数值：实体属性优先、攻击速度换算，特殊攻击生物使用原版特殊档案', () => {
  const bot = makeBot({
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '7': {
        id: 7,
        name: 'zombie',
        position: { x: 5.5, y: 64, z: 0.5 },
        attributes: {
          'minecraft:max_health': { value: 30 },
          'minecraft:attack_damage': { value: 4 },
          'minecraft:attack_speed': { value: 2 },
        },
      },
      '40': { id: 40, name: 'ghast', position: { x: 3.5, y: 64, z: 0.5 } },
    },
  });
  const zombie = scanTargets(bot, 16).find((target) => target.id === 7);
  assert.ok(zombie != null);
  assert.equal(zombie.hp, 30, '实体属性包 max_health 优先于原版默认值');
  assert.equal(zombie.damage, 4, '实体属性包 attack_damage 优先于原版默认值');
  assert.equal(zombie.intervalSec, 0.5, '攻击速度 2 次/秒换算为攻击间隔 0.5s');
  assert.equal(zombie.armor, 2, '缺实体护甲属性时回退原版默认护甲');
  assert.equal(zombie.explosive, false);

  assert.deepEqual(coreStats(mobCombatStats('enderman')), {
    hp: 40,
    damage: 7,
    intervalSec: 1,
    explosive: false,
    armor: 0,
    armorToughness: 0,
  });
  assert.deepEqual(coreStats(mobCombatStats('cow')), {
    hp: 10,
    damage: 0,
    intervalSec: 0,
    explosive: false,
    armor: 0,
    armorToughness: 0,
  });
  assert.deepEqual(coreStats(mobCombatStats('zombie', { attributes: { 'minecraft:attack_speed': { value: 4 } } })), {
    hp: 20,
    damage: 3,
    intervalSec: 0.25,
    explosive: false,
    armor: 2,
    armorToughness: 0,
  });
  assert.equal(mobCombatStats('creeper').explosive, true);

  // 真实投掷物/接触攻击的敌对生物没有 attack_damage 属性：使用 jar 推导的特殊攻击档案。
  assert.deepEqual(coreStats(mobCombatStats('ghast')), {
    hp: 10,
    damage: 15,
    intervalSec: 3,
    explosive: false,
    armor: 0,
    armorToughness: 0,
  });
  assert.deepEqual(coreStats(mobCombatStats('shulker')), {
    hp: 30,
    damage: 4,
    intervalSec: 3.25,
    explosive: false,
    armor: 0,
    armorToughness: 0,
  });
  assert.deepEqual(coreStats(mobCombatStats('ender_dragon')), {
    hp: 200,
    damage: 10,
    intervalSec: 0.5,
    explosive: false,
    armor: 0,
    armorToughness: 0,
  });
  const ghast = scanTargets(bot, 16).find((target) => target.id === 40);
  assert.ok(ghast != null);
  assert.equal(ghast.threat, true);
  assert.equal(ghast.damage, 15, '扫描结果同样走共享战斗数值 helper');
  assert.equal(ghast.intervalSec, 3);
  assert.equal(ghast.attacks?.[0]?.damageType, 'explosion', '扫描结果携带伤害类型与完整攻击档案');
  assert.deepEqual(coreStats(mobCombatStats('mystery_hostile')), {
    hp: 20,
    damage: 3,
    intervalSec: 1,
    explosive: false,
    armor: 0,
    armorToughness: 0,
  });
});

test('伤害来源标记：保护附魔生效族按 jar 攻击机制区分', () => {
  const primaryTraits = (name: string) => damageTypeTraits(mobCombatStats(name).attacks[0]!.damageType)!;
  // 远程：箭/弩箭/头颅/弹射物/风弹 ∈ #is_projectile（射弹保护生效）。
  for (const name of ['skeleton', 'stray', 'bogged', 'pillager', 'illusioner', 'shulker', 'breeze']) {
    assert.deepEqual(primaryTraits(name).kinds, ['projectile'], name);
  }
  assert.deepEqual(primaryTraits('wither').kinds, ['projectile']);
  // 猪灵默认 50% 弩 / 50% 金剑：主攻击弩（arrow → projectile），近战保留在 attacks。
  assert.equal(mobCombatStats('piglin').attacks[0]!.damageType, 'arrow');
  assert.ok(
    mobCombatStats('piglin').attacks.some((mode) => mode.attack === 'melee' && mode.damageType === 'mob_attack'),
  );
  // 凋灵骷髅默认持石剑近战（8 点，mob_attack → generic），持弓时才射点燃箭。
  assert.equal(mobCombatStats('wither_skeleton').attacks[0]!.damageType, 'mob_attack');
  assert.equal(mobCombatStats('wither_skeleton').damage, 8);
  // 爆炸：苦力怕爆炸、ghast 火球爆炸 ∈ #is_explosion（防爆保护生效）；凋灵骷髅头撞方块爆炸同级入档。
  assert.deepEqual(primaryTraits('creeper').kinds, ['explosion']);
  assert.deepEqual(primaryTraits('ghast').kinds, ['explosion']);
  assert.ok(
    mobCombatStats('wither').attacks.some(
      (mode) => mode.attack === 'wither_skull_explosion' && mode.damageType === 'explosion',
    ),
  );
  // 火焰：blaze 火球 ∈ #is_fire 且 ∈ #is_projectile（双标签）。
  assert.equal(mobCombatStats('blaze').attacks[0]!.damageType, 'fireball');
  assert.deepEqual(primaryTraits('blaze').kinds, ['fire', 'projectile']);
  // 近战/魔法族（mob_attack、magic、indirect_magic、sonic_boom）：无专属减伤族（generic）。
  for (const name of [
    'zombie',
    'husk',
    'spider',
    'cave_spider',
    'drowned',
    'enderman',
    'evoker',
    'witch',
    'warden',
    'ender_dragon',
    'elder_guardian',
    'guardian',
    'ravager',
    'vindicator',
    'vex',
    'hoglin',
    'zoglin',
    'creaking',
    'phantom',
  ]) {
    assert.deepEqual(primaryTraits(name).kinds, ['generic'], name);
  }
  // 无档案时的兜底清晰：有 attack_damage 的被动生物按 mob_attack；无攻击属性（含 horse 类）无攻击模式；
  // 未知物种保守兜底为 mob_attack；羊驼（horse 类会 spit）走档案的 thrown。
  assert.equal(mobCombatStats('wolf').attacks[0]!.damageType, 'mob_attack');
  assert.equal(mobCombatStats('wolf').damage, 4);
  assert.deepEqual(mobCombatStats('horse').attacks, []);
  const llama = mobCombatStats('llama');
  assert.equal(llama.attacks[0]!.damageType, 'thrown');
  assert.deepEqual(damageTypeTraits(llama.attacks[0]!.damageType)?.kinds, ['projectile']);
  assert.deepEqual(mobCombatStats('cow').attacks, []);
  assert.equal(mobCombatStats('mystery_hostile').attacks[0]!.damageType, 'mob_attack');
  assert.deepEqual(primaryTraits('mystery_hostile').kinds, ['generic']);
  // 扫描结果透传完整攻击档案与伤害类型（buildSighting）。
  const bot = makeBot({
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '40': { id: 40, name: 'ghast', position: { x: 3.5, y: 64, z: 0.5 } },
      '41': { id: 41, name: 'skeleton', position: { x: 4.5, y: 64, z: 0.5 } },
    },
  });
  const found = scanTargets(bot, 16);
  assert.equal(found.find((target) => target.id === 40)?.attacks?.[0]?.damageType, 'explosion');
  assert.equal(found.find((target) => target.id === 41)?.attacks?.[0]?.damageType, 'arrow');
});

test('远程/特殊攻击档案进入 MobSighting 并被战斗评估使用', () => {
  const bot = makeBot({
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '20': { id: 20, name: 'skeleton', position: { x: 5.5, y: 64, z: 0.5 } },
      '21': { id: 21, name: 'warden', position: { x: 6.5, y: 64, z: 0.5 } },
      '22': { id: 22, name: 'piglin', position: { x: 7.5, y: 64, z: 0.5 }, target: { id: 1 } },
      '23': { id: 23, name: 'drowned', position: { x: 8.5, y: 64, z: 0.5 } },
      '24': { id: 24, name: 'blaze', position: { x: 9.5, y: 64, z: 0.5 } },
      '25': { id: 25, name: 'witch', position: { x: 10.5, y: 64, z: 0.5 } },
    },
  });
  const found = scanTargets(bot, 16);
  const byId = (id: number): MobSighting => {
    const sighting = found.find((target) => target.id === id);
    assert.ok(sighting != null, `missing sighting ${id}`);
    return sighting;
  };
  const attackOf = (sighting: MobSighting, attack: string) => sighting.attacks?.find((mode) => mode.attack === attack);

  const skeleton = byId(20);
  assert.equal(skeleton.damage, 4);
  assert.equal(skeleton.intervalSec, 3);
  assert.equal(skeleton.ranged, true);
  assert.equal(skeleton.special, false);
  const skeletonArrow = attackOf(skeleton, 'arrow');
  assert.ok(skeletonArrow != null);
  assert.equal(skeletonArrow.damageType, 'arrow');
  assert.deepEqual(damageTypeTraits(skeletonArrow.damageType)?.kinds, ['projectile']);
  assert.equal(attackOf(skeleton, 'melee')?.damageType, 'mob_attack');

  const warden = byId(21);
  assert.equal(warden.damage, 10);
  assert.equal(warden.intervalSec, 5);
  assert.equal(warden.ranged, true);
  assert.equal(warden.special, true);
  const sonic = attackOf(warden, 'sonic_boom');
  assert.ok(sonic != null);
  assert.equal(sonic.damage, 10);
  assert.equal(sonic.damageType, 'sonic_boom');
  assert.deepEqual(damageTypeTraits(sonic.damageType), {
    kinds: ['generic'],
    bypassesArmor: true,
    bypassesEnchantments: true,
  });
  assert.equal(attackOf(warden, 'melee')?.damage, 30);

  const piglin = byId(22);
  assert.equal(piglin.damage, 4);
  assert.equal(piglin.ranged, true);
  const crossbow = attackOf(piglin, 'crossbow');
  assert.ok(crossbow != null);
  assert.equal(crossbow.damageType, 'arrow');
  assert.deepEqual(damageTypeTraits(crossbow.damageType)?.kinds, ['projectile']);
  assert.equal(attackOf(piglin, 'melee')?.damage, 8);

  const drowned = byId(23);
  assert.equal(drowned.damage, 3);
  const trident = attackOf(drowned, 'trident_throw');
  assert.ok(trident != null);
  assert.equal(trident.damage, 8);
  assert.equal(trident.intervalSec, 2);
  assert.equal(trident.damageType, 'trident');
  assert.deepEqual(damageTypeTraits(trident.damageType)?.kinds, ['projectile']);

  const blaze = byId(24);
  assert.equal(blaze.damage, 5);
  const fireball = attackOf(blaze, 'fireball');
  assert.ok(fireball != null);
  assert.equal(fireball.damageType, 'fireball');
  assert.deepEqual(damageTypeTraits(fireball.damageType)?.kinds, ['fire', 'projectile']);

  const witch = byId(25);
  assert.equal(witch.damage, 6);
  const potion = attackOf(witch, 'potion');
  assert.ok(potion != null);
  assert.equal(potion.damageType, 'indirect_magic');
  assert.equal(damageTypeTraits(potion.damageType)?.bypassesArmor, true);
  assert.equal(damageTypeTraits(potion.damageType)?.bypassesEnchantments, false);

  const baseSelf: CombatSelf = {
    health: 20,
    weapon: null,
    armor: { armor: 0, armorToughness: 0, enchantments: {} },
  };
  const armoredSelf = (enchantments: Record<string, number>): CombatSelf => ({
    ...baseSelf,
    armor: { armor: 20, armorToughness: 8, enchantments },
  });
  const onlyAttack = (sighting: MobSighting, attack: string): MobSighting => ({
    ...sighting,
    attacks: sighting.attacks!.filter((mode) => mode.attack === attack),
  });

  // 全部适用攻击方式都参与评估：骷髅近战 2/1s 强于箭 4/3s；箭的射弹保护单独按模式验证。
  assert.ok(Math.abs(assessCombat(baseSelf, [skeleton]).ttd - 20 / 2) < 1e-9);
  const skeletonArrowOnly = onlyAttack(skeleton, 'arrow');
  const arrowArmored = assessCombat(armoredSelf({}), [skeletonArrowOnly]).ttd;
  assert.ok(assessCombat(armoredSelf({ projectile_protection: 4 }), [skeletonArrowOnly]).ttd > arrowArmored);
  assert.equal(assessCombat(armoredSelf({ fire_protection: 4 }), [skeletonArrowOnly]).ttd, arrowArmored);

  // 火焰：近战 6/1s 主导全模式 ttd；火焰弹 5/2.9667s 的 fire+projectile 双标签按模式验证。
  assert.ok(Math.abs(assessCombat(baseSelf, [blaze]).ttd - 20 / 6) < 1e-9);
  const blazeFireballOnly = onlyAttack(blaze, 'fireball');
  const fireballArmored = assessCombat(armoredSelf({}), [blazeFireballOnly]).ttd;
  assert.ok(assessCombat(armoredSelf({ fire_protection: 4 }), [blazeFireballOnly]).ttd > fireballArmored);
  assert.ok(assessCombat(armoredSelf({ projectile_protection: 4 }), [blazeFireballOnly]).ttd > fireballArmored);

  // 监守者：近战 30/0.9s 主导来袭威胁；音波 10/5s 绕过护甲与保护附魔单独验证。
  const wardenBare = assessCombat(baseSelf, [warden]).ttd;
  assert.ok(Math.abs(wardenBare - 20 / (30 / 0.9)) < 1e-9);
  const armoredProt: CombatSelf['armor'] = { armor: 20, armorToughness: 8, enchantments: { protection: 4 } };
  const meleeArmored = damageAfterArmor(30, armoredProt, undefined, 'mob_attack');
  assert.equal(damageAfterArmor(10, armoredProt, undefined, 'sonic_boom'), 10, '音波绕过护甲与保护附魔');
  assert.ok(meleeArmored < 30, '近战被护甲与保护附魔减伤');
  assert.ok(
    Math.abs(assessCombat({ ...baseSelf, armor: armoredProt }, [warden]).ttd - 20 / (meleeArmored / 0.9)) < 1e-9,
  );

  // 猪灵：近战 8/1s 强于弩 4/2.825s；淹没：三叉戟 8/2s 强于近战 3/1s。
  assert.ok(Math.abs(assessCombat(baseSelf, [piglin]).ttd - 20 / 8) < 1e-9);
  assert.ok(Math.abs(assessCombat(baseSelf, [drowned]).ttd - 20 / (8 / 2)) < 1e-9);

  // 女巫药水直接绕过护甲（不绕过保护附魔）：裸甲与满甲无附魔 ttd 相同。
  const witchBare = assessCombat(baseSelf, [witch]).ttd;
  assert.equal(assessCombat(armoredSelf({}), [witch]).ttd, witchBare);
  assert.ok(Math.abs(witchBare - 20 / (6 / 3)) < 1e-9);
  assert.equal(damageAfterArmor(6, armoredProt, undefined, 'indirect_magic'), 6 * (1 - 4 / 25));
});

test('单一导出路径：旧转出与兼容数学入口不再存在', async () => {
  const retreat = await import('../src/body/retreat.ts');
  const threat = await import('../src/body/threat.ts');
  const combat = await import('../src/body/combat.ts');
  const combatMath = await import('../src/body/combat_math.ts');
  assert.equal('isSafeFrom' in retreat, false, 'isSafeFrom 只在 threat.ts 导出');
  assert.equal('mobCombatStats' in threat, false, 'threat 不再转出 mobCombatStats');
  assert.equal('mobCombatStats' in combat, false, 'mobCombatStats 只在 combat_math.ts 导出');
  assert.equal('mobPower' in combat, false, 'combat.ts 不再转出战斗数学');
  assert.equal('damageAfterArmor' in combat, false, 'combat.ts 只保留战力评估接口');
  assert.equal('damageTypeTraits' in combatMath, false, '伤害类型真源只从 vanilla_data 导出');
});

test('可见度：长度 5 稀疏装备数组按槽位 2–5 读护甲可见比例（不因缺 6 号位退化为 0）', () => {
  const bot = makeBot({
    entity: {
      id: 1,
      position: { x: 0.5, y: 64, z: 0.5 },
      eyeHeight: 1.62,
      effects: [{ id: 13, amplifier: 0 }],
      // prismarine-entity 初始化为稀疏长度 5：只有靴/腿/胸（index 2–4），没有头（index 5）。
      equipment: [null, null, { name: 'diamond_boots' }, { name: 'diamond_leggings' }, { name: 'diamond_chestplate' }],
    },
  });
  const range = effectiveFollowRange(bot, { id: 7, name: 'skeleton' });
  assert.ok(range != null);
  // 16 × 0.7 × (3/4) = 8.4；旧实现读不到 6 槽数组会退化成 0 护甲可见比例 → 最低 2 格。
  assert.ok(Math.abs(range - 8.4) < 1e-9, `期望 8.4，实际 ${range}`);

  // 装备数组存在但全空 = 没有装备观测数据：护甲未知时按最大可见度（1）保守计算范围，
  // 不把未知护甲当无甲而缩小索敌范围。
  const emptyEquipment = makeBot({
    entity: {
      id: 1,
      position: { x: 0.5, y: 64, z: 0.5 },
      eyeHeight: 1.62,
      effects: [{ id: 13, amplifier: 0 }],
      equipment: [null, null, null, null, null],
    },
  });
  assert.equal(effectiveFollowRange(emptyEquipment, { id: 7, name: 'skeleton' }), 11.2);
});

test('扫描：未知位置/名称/水状态的生物不计为扫描完整可知（known=false）', () => {
  const positionUnknown = makeBot({
    entities: {
      '7': { id: 7, name: 'zombie', position: { x: Number.NaN, y: 64, z: 0.5 } },
    },
  });
  const unknownPosScan = scanThreatContext(positionUnknown, 16);
  assert.equal(unknownPosScan.known, false, '僵尸坐标读不到不能声称扫描可知');
  assert.deepEqual(unknownPosScan.threats, []);

  const nameUnknown = makeBot({
    entities: {
      '8': { id: 8, position: { x: 3.5, y: 64, z: 0.5 }, type: 'mob' },
    },
  });
  assert.equal(scanThreatContext(nameUnknown, 16).known, false, '生物名字读不到不能静默丢弃');

  // 僵尸可见（未知液体无碰撞不挡视线），但水状态读不到 → known=false，候选仍保留真实 inWater=null。
  const unknownWater = makeBot({
    entities: {
      '7': { id: 7, name: 'zombie', position: { x: 3.5, y: 64, z: 0.5 } },
    },
    blockAt: (pos: { x: number; y: number; z: number }) =>
      Math.floor(pos.x) === 3 && (Math.floor(pos.y) === 64 || Math.floor(pos.y) === 65) && Math.floor(pos.z) === 0
        ? { name: 'unknown_fluid', liquid: true, position: pos }
        : air(pos),
  });
  const unknownWaterScan = scanThreatContext(unknownWater, 16);
  assert.equal(unknownWaterScan.known, false, '水状态未知计入扫描未知');
  assert.equal(unknownWaterScan.threats.length, 1, '可见威胁仍按真实状态列入威胁集合');
  assert.equal(unknownWaterScan.threats[0]?.inWater, null);
  assert.equal(unknownWaterScan.candidates[0]?.inWater, null);

  // 一个可见威胁 + 一个视线不可读目标：known=false，但可见威胁仍在 threats 中。
  const mixed = makeBot({
    entities: {
      '7': { id: 7, name: 'zombie', position: { x: 3.5, y: 64, z: 0.5 } },
      '8': { id: 8, name: 'zombie', position: { x: 0.5, y: 64, z: 4.5 } },
    },
    blockAt: (pos: { x: number; y: number; z: number }) =>
      Math.floor(pos.x) === 0 && Math.floor(pos.y) === 65 && Math.floor(pos.z) === 2 ? null : air(pos),
  });
  const mixedScan = scanThreatContext(mixed, 16);
  assert.equal(mixedScan.known, false);
  assert.deepEqual(
    mixedScan.threats.map((threat) => threat.id),
    [7],
    '未知目标不吞掉已知可见威胁',
  );
});

test('威胁：护甲不可读不按无甲缩小范围（隐身 0.7 上限），扫描标记 known=false 且不漏威胁', () => {
  const invisibleBot = makeBot({
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '7': {
        id: 7,
        name: 'zombie',
        position: { x: 18.5, y: 64, z: 0.5 },
        attributes: { 'minecraft:follow_range': { value: 35 } },
      },
    },
  });
  (invisibleBot.entity as any).effects = { 13: { id: 13, amplifier: 0, duration: 100 } };
  // 无背包槽、无 equipment：护甲不可读，未知（不是无甲 0）。
  assert.equal(armorVisibilityScale(invisibleBot), null);
  // 隐身可见度上限 = 0.7 × 1（未知护甲按最大可见比例）→ 35 × 0.7 = 24.5，18 格仍在范围内。
  assert.ok(Math.abs((effectiveFollowRange(invisibleBot, invisibleBot.entities['7']) ?? 0) - 24.5) < 1e-9);
  const scan = scanThreatContext(invisibleBot, 32);
  assert.equal(scan.known, false, '护甲不可读必须标记扫描未知，不当成完整可知');
  assert.deepEqual(
    scan.threats.map((threat) => threat.name),
    ['zombie'],
    '未知护甲不能把隐身可见度压到 0.07 而漏掉本应纳入范围的威胁',
  );

  // 背包槽位不足（长度 ≤ 8）且无 equipment：同样未知。
  const shortSlots = makeBot({
    inventory: { slots: new Array(6).fill(null) },
    entities: {
      '7': {
        id: 7,
        name: 'zombie',
        position: { x: 18.5, y: 64, z: 0.5 },
        attributes: { 'minecraft:follow_range': { value: 35 } },
      },
    },
  });
  (shortSlots.entity as any).effects = [{ id: 13, amplifier: 0 }];
  assert.equal(armorVisibilityScale(shortSlots), null);
  assert.equal(scanThreatContext(shortSlots, 32).known, false);

  // 背包/装备读取抛错：返回未知而不是崩溃或当无甲。
  const throwingInventory = makeBot({
    entities: {
      '7': {
        id: 7,
        name: 'zombie',
        position: { x: 18.5, y: 64, z: 0.5 },
        attributes: { 'minecraft:follow_range': { value: 35 } },
      },
    },
  });
  Object.defineProperty(throwingInventory, 'inventory', {
    get() {
      throw new Error('inventory unreadable');
    },
  });
  (throwingInventory.entity as any).effects = [{ id: 13, amplifier: 0 }];
  assert.equal(armorVisibilityScale(throwingInventory), null);
  const throwingScan = scanThreatContext(throwingInventory, 32);
  assert.equal(throwingScan.known, false);
  assert.deepEqual(
    throwingScan.threats.map((threat) => threat.name),
    ['zombie'],
  );

  // 装备可读时仍按真实护甲比例：3/4 → 35 × 0.7 × 0.75 = 18.375。
  (invisibleBot.entity as any).equipment = [
    null,
    null,
    { name: 'diamond_boots' },
    { name: 'diamond_leggings' },
    { name: 'diamond_chestplate' },
    null,
  ];
  assert.equal(armorVisibilityScale(invisibleBot), 0.75);
  assert.ok(Math.abs((effectiveFollowRange(invisibleBot, invisibleBot.entities['7']) ?? 0) - 18.375) < 1e-9);
  assert.equal(scanThreatContext(invisibleBot, 32).known, true);
});

test('威胁：未知物种标记扫描未知（known=false），不静默当成零威胁', () => {
  const bot = makeBot({
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '9': { id: 9, name: 'mystery_unknown', position: { x: 3.5, y: 64, z: 0.5 }, eyeHeight: 1.62 },
    },
  });
  const scan = scanThreatContext(bot, 16);
  assert.equal(scan.known, false, '物种/分类不可读必须报告未知');
  assert.deepEqual(scan.threats, []);
  assert.equal(canMobTargetPlayer(bot, bot.entities['9']), null, '未知物种的目标判定是未知而不是 false');
  assert.equal(
    canMobTargetPlayer(bot, { id: 9, name: '', position: { x: 3.5, y: 64, z: 0.5 } }),
    null,
    '名字读不到的目标判定也是未知',
  );
  // 未锁定玩家的未知物种不会被编造为敌对；但已锁定玩家的未知物种按实际仇恨处理。
  const locked = { ...bot.entities['9'], target: { id: 1 } };
  assert.equal(canMobTargetPlayer(bot, locked), true);
});

test('威胁：眼高读不到时如实未知、不猜默认值；视线无 blockAt 也返回未知', () => {
  assert.equal(mobEyeHeight({ name: 'unknown_mob' }), null, '无原版数据且无实体读数 = 未知');
  assert.equal(mobEyeHeight({ name: 'unknown_mob', height: 2 }), null, '不用身高乘系数猜眼高');
  assert.equal(mobEyeHeight({ name: 'zombie' }), 1.74, '已知物种读原版 eyeHeight');
  assert.equal(mobEyeHeight({ name: 'zombie', eyeHeight: 1.2 }), 1.2, '实体读数优先');

  // 注册表分类为敌对但眼高读不到：目标判定未知、扫描 known=false，不猜 1.62。
  const bot = makeBot({
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '10': {
        id: 10,
        name: 'mystery_hostile',
        position: { x: 3.5, y: 64, z: 0.5 },
        attributes: { 'minecraft:follow_range': { value: 16 } },
      },
    },
  });
  bot.registry.entitiesByName.mystery_hostile = { category: 'Hostile mobs' };
  const scan = scanThreatContext(bot, 16);
  assert.equal(scan.known, false);
  assert.deepEqual(scan.threats, [], '眼高未知不猜视线可见，也不把未知当安全：known=false');
  assert.equal(scan.candidates.length, 1, '未知目标仍如实列入候选');
  assert.equal(canMobTargetPlayer(bot, bot.entities['10']), null);

  // 没有 blockAt 的 bot：眼到眼视线无法判定 = null，不是 true。
  const noWorld = makeBot({ blockAt: undefined });
  assert.equal(hasVanillaLineOfSight(noWorld, { x: 0.5, y: 65.62, z: 0.5 }, { x: 5.5, y: 65.62, z: 0.5 }), null);
});

test('威胁：潜行控制状态读取异常时如实未知，仍按最大可见度保守判定威胁', () => {
  const bot = makeBot({
    getControlState: () => {
      throw new Error('control state unreadable');
    },
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '7': {
        id: 7,
        name: 'zombie',
        position: { x: 18.5, y: 64, z: 0.5 },
        attributes: { 'minecraft:follow_range': { value: 20 } },
      },
    },
  });
  // 潜行未知按未潜行（最大可见度 1）计算范围，不缩小 20 格范围。
  assert.equal(effectiveFollowRange(bot, bot.entities['7']), 20);
  const scan = scanThreatContext(bot, 32);
  assert.equal(scan.known, false, '潜行状态未知必须标记扫描未知');
  assert.deepEqual(
    scan.threats.map((threat) => threat.name),
    ['zombie'],
    '未知潜行不把威胁范围缩成 16 而漏掉 18.5 格的僵尸',
  );
});

test('威胁：自身眼高读不到时判定未知，不按身高系数或默认玩家眼高猜', () => {
  const bot = makeBot({
    entity: { id: 1, position: { x: 0.5, y: 64, z: 0.5 }, height: 1.8 },
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '7': { id: 7, name: 'zombie', position: { x: 5.5, y: 64, z: 0.5 } },
    },
  });
  const scan = scanThreatContext(bot, 16);
  assert.equal(scan.known, false, '自身眼高未知 → 威胁判定未知');
  assert.deepEqual(scan.threats, []);
  assert.equal(scan.candidates.length, 1);
  assert.equal(scan.candidates[0]?.threat, false);
  assert.equal(canMobTargetPlayer(bot, bot.entities['7']), null, '眼高未知的目标判定是未知而不是 false/true');
});

test('威胁：潜行状态、护甲与物种未知时 ThreatTracker.scanContext 传播 known=false', () => {
  // 未知物种：扫描未知。
  const speciesBot = makeBot({
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '9': { id: 9, name: 'mystery_unknown', position: { x: 3.5, y: 64, z: 0.5 }, eyeHeight: 1.62 },
    },
  });
  assert.equal(new ThreatTracker(speciesBot).scanContext(16).known, false, '未知物种不声明扫描完整');

  // 未知护甲（真实形态但未同步）：隐身时按最大可见度保守计算并标记未知。
  const armorBot = synchronizedInvisibleBot();
  assert.equal(new ThreatTracker(armorBot).scanContext(32).known, false, '背包未同步/护甲未知不声明扫描完整');

  // 未知潜行：控制状态抛错。
  const sneakBot = makeBot({
    getControlState: () => {
      throw new Error('control state unreadable');
    },
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '7': { id: 7, name: 'zombie', position: { x: 5.5, y: 64, z: 0.5 } },
    },
  });
  const sneakScan = new ThreatTracker(sneakBot).scanContext(16);
  assert.equal(sneakScan.known, false, '潜行未知不声明扫描完整');
  assert.deepEqual(
    sneakScan.threats.map((threat) => threat.name),
    ['zombie'],
    '已知可见威胁仍照常列入威胁集合',
  );
});

test('威胁：无 blockAt 时 canMobTargetPlayer 因视线未知返回 null', () => {
  const bot = makeBot({
    blockAt: undefined,
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '7': { id: 7, name: 'zombie', position: { x: 5.5, y: 64, z: 0.5 } },
    },
  });
  assert.equal(canMobTargetPlayer(bot, bot.entities['7']), null, '没有方块读取接口 → 视线未知，不是可锁定也不是 false');
  const scan = scanThreatContext(bot, 16);
  assert.equal(scan.known, false);
  assert.deepEqual(scan.threats, []);
});

test('威胁：头部装备读取未知路径标记 known=false；显式给出装备/槽位才算已知', () => {
  // 既无 slots 又无 equipment 的简化 bot：头部装备未知，即便不隐身也不声称扫描完整。
  const bare = makeBot({
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '7': { id: 7, name: 'zombie', position: { x: 5.5, y: 64, z: 0.5 } },
    },
  });
  assert.equal(scanThreatContext(bare, 16).known, false, '头部装备未知不能声称扫描完整');
  // 读取抛错同样未知。
  const throwing = makeBot({
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '7': { id: 7, name: 'zombie', position: { x: 5.5, y: 64, z: 0.5 } },
    },
  });
  Object.defineProperty(throwing, 'inventory', {
    get() {
      throw new Error('inventory unreadable');
    },
  });
  assert.equal(scanThreatContext(throwing, 16).known, false, '背包/头部读取抛错 → 未知');
  // 显式给出 slots 数组 → 已知。
  const explicit = makeBot({
    inventory: { slots: new Array(46).fill(null) },
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '7': { id: 7, name: 'zombie', position: { x: 5.5, y: 64, z: 0.5 } },
    },
  });
  assert.equal(scanThreatContext(explicit, 16).known, true, '显式给出完整 slots 的假 bot 视为已知');
});

test('威胁：未知战斗数值的 MobSighting 标记 known=false 并使扫描 known=false', () => {
  // 注册表分类为敌对但无原版档案/数据的物种：数值是占位估算，known=false。
  const bot = makeBot({
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '9': { id: 9, name: 'mystery_hostile', position: { x: 3.5, y: 64, z: 0.5 }, eyeHeight: 1.62 },
    },
  });
  bot.registry.entitiesByName.mystery_hostile = { category: 'Hostile mobs' };
  const scan = scanThreatContext(bot, 16);
  const sighting = scan.candidates[0];
  assert.ok(sighting != null);
  assert.equal(sighting.known, false, '未知战斗数值不能声称 known');
  assert.equal(scan.known, false, '战斗数值未知计入扫描未知');
});

/** 真实形态（带协议客户端）的假 bot：slots 都是 null 但尚未收到 window_items（未同步）。 */
function synchronizedInvisibleBot(): any {
  const listeners = new Map<string, Array<(...args: any[]) => void>>();
  const slots: any[] = new Array(46).fill(null);
  const bot = makeBot({
    entity: {
      id: 1,
      position: { x: 0.5, y: 64, z: 0.5 },
      eyeHeight: 1.62,
      effects: [{ id: 13, amplifier: 0 }],
    },
    inventory: { slots },
    _client: {
      on: (name: string, handler: (...args: any[]) => void) => {
        const list = listeners.get(name) ?? [];
        list.push(handler);
        listeners.set(name, list);
      },
      write: () => {},
    },
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0.5, y: 64, z: 0.5 } },
      '7': {
        id: 7,
        name: 'zombie',
        position: { x: 18.5, y: 64, z: 0.5 },
        attributes: { 'minecraft:follow_range': { value: 35 } },
      },
    },
  });
  bot.emitClient = (name: string, ...args: any[]) => {
    for (const handler of listeners.get(name) ?? []) handler(...args);
  };
  return bot;
}

test('威胁：真实形态背包未同步时隐身护甲按最大可见度且 known=false，收到 window_items 后恢复', () => {
  const bot = synchronizedInvisibleBot();
  // slots 全 null 但尚未同步：不是“无甲”，按最大可见度 0.7（35 × 0.7 = 24.5），known=false。
  assert.equal(armorVisibilityScale(bot), null, '未同步不能把空 slots 当成无甲');
  assert.ok(Math.abs((effectiveFollowRange(bot, bot.entities['7']) ?? 0) - 24.5) < 1e-9);
  const before = scanThreatContext(bot, 32);
  assert.equal(before.known, false, '未同步/护甲未知不声明扫描完整');
  assert.deepEqual(
    before.threats.map((threat) => threat.name),
    ['zombie'],
    '仍按最大可见度纳入 18 格威胁',
  );

  // 同步后按实际护甲：头盔 + 胸甲 = 2/4 → 35 × 0.7 × 0.5 = 12.25。
  bot.inventory.slots[5] = { name: 'diamond_helmet', count: 1, slot: 5 };
  bot.inventory.slots[6] = { name: 'diamond_chestplate', count: 1, slot: 6 };
  bot.emitClient('window_items', { windowId: 0, items: [] });
  assert.equal(armorVisibilityScale(bot), 0.5, '同步后按实际护甲计算');
  assert.ok(Math.abs((effectiveFollowRange(bot, bot.entities['7']) ?? 0) - 12.25) < 1e-9);
  assert.equal(scanThreatContext(bot, 32).known, true, '同步后可见度与头部均已知');

  // 其他窗口的 window_items 不影响玩家背包同步；respawn/login 后回到未同步。
  bot.emitClient('respawn');
  assert.equal(armorVisibilityScale(bot), null, '重生后等待新的完整背包包');
  bot.emitClient('window_items', { windowId: 3 });
  assert.equal(armorVisibilityScale(bot), null, '非 0 号窗口不能置为已同步');
  bot.emitClient('window_items', { windowId: 0 });
  assert.equal(armorVisibilityScale(bot), 0.5, '收到玩家背包窗口重新同步');
  bot.emitClient('login');
  assert.equal(armorVisibilityScale(bot), null, 'login 重置为未同步');
});
