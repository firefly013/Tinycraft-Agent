/** 战力评估与目标扫描：打/跑/不管。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MOB_PROFILES,
  armorPoints,
  assessCombat,
  combatPower,
  effectiveDps,
  isInWaterLike,
  isSafeFrom,
  mobPower,
  safeDistanceFor,
  scanTargets,
  scanThreats,
  weaponDamage,
  weaponDps,
} from '../src/body/combat.ts';
import type { MobSighting } from '../src/body/combat.ts';

function mob(name: string, overrides: Partial<MobSighting> = {}): MobSighting {
  return {
    id: 1,
    name,
    distance: 5,
    position: { x: 5, y: 64, z: 0 },
    hp: 20,
    damage: 3,
    intervalSec: 1,
    explosive: false,
    ...overrides,
  };
}

test('没有怪：不管', () => {
  assert.equal(assessCombat({ health: 20 }, []).action, 'ignore');
});

test('一只僵尸 + 铁剑：打得过', () => {
  const plan = assessCombat({ health: 20, weapon: 'iron_sword' }, [mob('zombie')]);
  assert.equal(plan.action, 'engage');
  assert.ok(plan.ttk < plan.ttd);
});

test('一只僵尸 + 空手：不划算，撤', () => {
  const plan = assessCombat({ health: 20, weapon: null }, [mob('zombie')]);
  assert.equal(plan.action, 'flee');
});

test('三只僵尸 + 铁剑：撤', () => {
  const plan = assessCombat({ health: 20, weapon: 'iron_sword' }, [
    mob('zombie'),
    mob('zombie', { id: 2 }),
    mob('zombie', { id: 3 }),
  ]);
  assert.equal(plan.action, 'flee');
});

test('食物动物：不还手，直接判打', () => {
  const cow = mob('cow', { hp: 10, damage: 0, intervalSec: 0, kind: 'food' });
  assert.equal(assessCombat({ health: 20, weapon: null }, [cow]).action, 'engage');
  assert.match(assessCombat({ health: 20, weapon: null }, [cow]).reason, /食物动物/);
});

test('扫描：食物动物与怪物分开标记，中立怪跳过', () => {
  const bot = {
    entity: { id: 1, position: { x: 0, y: 64, z: 0 } },
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0, y: 64, z: 0 } },
      '7': { id: 7, name: 'zombie', position: { x: 3, y: 64, z: 0 } },
      '11': { id: 11, name: 'cow', position: { x: 5, y: 64, z: 0 } },
      '12': { id: 12, name: 'enderman', position: { x: 4, y: 64, z: 0 } },
    },
  };
  const targets = scanTargets(bot);
  assert.deepEqual(
    targets.map((target) => [target.name, target.kind]),
    [
      ['zombie', 'hostile'],
      ['cow', 'food'],
    ],
  );
  assert.deepEqual(
    scanTargets(bot)
      .filter((target) => target.kind !== 'food')
      .map((target) => target.name),
    ['zombie'],
  );
});

test('扫描：表里没写的新怪按注册表 category 兜底（Hostile 才打）', () => {
  const bot = {
    entity: { id: 1, position: { x: 0, y: 64, z: 0 } },
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0, y: 64, z: 0 } },
      '20': { id: 20, name: 'creaking', position: { x: 3, y: 64, z: 0 } },
      '21': { id: 21, name: 'penguin', position: { x: 4, y: 64, z: 0 } },
    },
    registry: {
      entitiesByName: {
        creaking: { category: 'Hostile' },
        penguin: { category: 'Passive' },
      },
    },
  };
  assert.deepEqual(
    scanTargets(bot).map((target) => target.name),
    ['creaking'],
  );
});

test('怪物表覆盖常见怪物与食物动物', () => {
  for (const name of [
    'zombie',
    'husk',
    'drowned',
    'skeleton',
    'stray',
    'bogged',
    'wither_skeleton',
    'spider',
    'cave_spider',
    'silverfish',
    'endermite',
    'slime',
    'magma_cube',
    'creeper',
    'witch',
    'phantom',
    'guardian',
    'elder_guardian',
    'shulker',
    'pillager',
    'vindicator',
    'evoker',
    'illusioner',
    'vex',
    'ravager',
    'warden',
    'blaze',
    'ghast',
    'hoglin',
    'zoglin',
    'piglin_brute',
    'wither',
    'ender_dragon',
    'cow',
    'pig',
    'sheep',
    'chicken',
    'rabbit',
    'cod',
    'salmon',
  ]) {
    assert.ok(MOB_PROFILES[name] != null, `怪物表缺 ${name}`);
  }
  assert.equal(MOB_PROFILES['cow']?.food, true);
  assert.equal(MOB_PROFILES['creeper']?.explosive, true);
});

test('战斗力：武器越好、护甲越厚，数值越高', () => {
  assert.ok(combatPower({ health: 20, weapon: null }) < combatPower({ health: 20, weapon: 'iron_sword' }));
  assert.ok(
    combatPower({ health: 20, weapon: 'iron_sword' }) < combatPower({ health: 20, weapon: 'iron_sword', armor: 15 }),
  );
});

test('目标战力：僵尸 > 骷髅 > 牛；苦力怕单独最高', () => {
  const zombie = mob('zombie', { hp: 20, damage: 3, intervalSec: 1 });
  const skeleton = mob('skeleton', { hp: 20, damage: 3, intervalSec: 2 });
  const cow = mob('cow', { hp: 10, damage: 0, intervalSec: 0, kind: 'food' });
  assert.ok(mobPower(zombie) > mobPower(skeleton));
  assert.ok(mobPower(skeleton) > mobPower(cow));
  assert.equal(mobPower(mob('creeper', { explosive: true })), 100);
});

test('苦力怕：不拼，跑', () => {
  const plan = assessCombat({ health: 20, weapon: 'diamond_sword' }, [
    mob('creeper', { explosive: true, damage: 0, intervalSec: 0 }),
  ]);
  assert.equal(plan.action, 'flee');
  assert.match(plan.reason, /苦力怕/);
});

test('血太少：先撤', () => {
  const plan = assessCombat({ health: 4, weapon: 'diamond_sword' }, [mob('zombie')]);
  assert.equal(plan.action, 'flee');
  assert.match(plan.reason, /血/);
});

test('护甲点数：认四个槽，也认带命名空间的名字', () => {
  assert.equal(armorPoints([]), 0);
  assert.equal(armorPoints(['iron_helmet', 'iron_chestplate']), 8);
  assert.equal(armorPoints(['minecraft:diamond_boots', null]), 3);
});

test('护甲提升生存时间；空手仍打不过一只僵尸，有剑就能打', () => {
  const zombie = mob('zombie');
  // 空手受无敌帧限制只有 2 DPS：杀僵尸要 10s，铁甲下它杀我要 9.8s，仍不划算。
  assert.equal(assessCombat({ health: 20, weapon: null }, [zombie]).action, 'flee');
  assert.equal(assessCombat({ health: 20, weapon: null, armor: 8 }, [zombie]).action, 'flee');
  // 木剑有效 DPS 6.4：3.1s 就能杀，加护甲后明确可以打。
  assert.equal(assessCombat({ health: 20, weapon: 'wooden_sword', armor: 8 }, [zombie]).action, 'engage');
});

test('满甲有效血是 5 倍（不是 1.8 倍）', () => {
  // 20 点甲减 80% 伤害：空手打一只僵尸，td 从 6.7s 变 33s。
  const plan = assessCombat({ health: 20, weapon: null, armor: 20 }, [mob('zombie')]);
  assert.equal(plan.action, 'engage');
  assert.ok(plan.ttd > 30, `tdd 应该约 33s，实际 ${plan.ttd}`);
});

test('扫描：只报会主动打我的怪，排除自己与太远的', () => {
  const bot = {
    entity: { id: 1, position: { x: 0, y: 64, z: 0 } },
    entities: {
      '1': { id: 1, name: 'bot', position: { x: 0, y: 64, z: 0 } },
      '2': { id: 2, name: 'zombie', position: { x: 3, y: 64, z: 0 } },
      '3': { id: 3, name: 'chicken', position: { x: 1, y: 64, z: 0 } },
      '4': { id: 4, name: 'skeleton', position: { x: 40, y: 64, z: 0 } },
      '5': { id: 5, name: 'enderman', position: { x: 2, y: 64, z: 0 } },
    },
  };
  const hostiles = scanTargets(bot, 16).filter((target) => target.kind !== 'food');
  assert.deepEqual(
    hostiles.map((target) => target.name),
    ['zombie'],
  );
  assert.equal(hostiles[0]?.id, 2);
  assert.equal(hostiles[0]?.distance, 3);
});

test('水里/陆上：扫描结果带 inWater', () => {
  const waterAt = new Set(['2,64,0']);
  const bot: any = {
    entity: { id: 1, position: { x: 0, y: 64, z: 0 } },
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0, y: 64, z: 0 } },
      '2': { id: 2, name: 'cod', position: { x: 2, y: 64, z: 0 } },
      '3': { id: 3, name: 'zombie', position: { x: 3, y: 64, z: 0 } },
    },
    registry: { entitiesByName: {} },
    blockAt: (pos: any) => ({
      name: waterAt.has([pos.x, pos.y, pos.z].map((v: number) => Math.floor(v)).join(',')) ? 'water' : 'air',
    }),
  };
  const found = scanTargets(bot, 16);
  const cod = found.find((entry) => entry.name === 'cod');
  const zombie = found.find((entry) => entry.name === 'zombie');
  assert.equal(cod?.inWater, true, '鱼在水里');
  assert.equal(zombie?.inWater, false, '僵尸在岸上');
  assert.equal(isInWaterLike(bot, { x: 9, y: 64, z: 9 }, 'salmon'), true, '水生生物名字直接算水里');
  assert.equal(isInWaterLike(bot, { x: 3, y: 64, z: 0 }, null), false);
});

test('无敌帧：有效 DPS 受 0.5s 受击冷却封顶', () => {
  assert.equal(effectiveDps(null, 1), 2); // 空手 1 伤害 × 每秒最多 2 次
  assert.equal(effectiveDps('stone_sword', 1), 8); // 5 × 1.6，低于 5/0.5 = 10，不受限
  assert.equal(effectiveDps('stone_axe', 1), 7.2);
  assert.equal(effectiveDps(null, 2), 4); // 两只怪轮流打，不受单目标封顶
});

test('ttk 用有效 DPS：空手打 16 血蜘蛛 8 秒，石剑 2 秒', () => {
  const spider = mob('spider', { hp: 16, position: { x: 2, y: 64, z: 0 } });
  const bare = assessCombat({ health: 20, weapon: null }, [spider]);
  assert.equal(bare.ttk, 8);
  const sword = assessCombat({ health: 20, weapon: 'stone_sword' }, [spider]);
  assert.equal(sword.ttk, 2);
});

test('武器伤害：单次伤害与 DPS 分开算（空手 1 伤害 / 4 DPS，木镐 2 / 2.4）', () => {
  assert.equal(weaponDamage(null), 1);
  assert.equal(weaponDamage('wooden_pickaxe'), 2);
  assert.equal(weaponDps(null), 4);
  assert.equal(weaponDps('wooden_pickaxe'), 2.4);
  assert.equal(weaponDps('iron_sword'), 9.6);
  assert.equal(weaponDps('diamond_sword'), 11.2);
  assert.equal(weaponDps('stone_axe'), 7.2);
});

test('安全距离：按怪的跟随距离 × 1.25，而不是固定 20 格', () => {
  assert.equal(safeDistanceFor('zombie'), 43.75);
  assert.equal(safeDistanceFor('spider'), 20);
  assert.equal(safeDistanceFor('enderman'), 80);
  assert.equal(safeDistanceFor('unknown_mob'), 20);
  const zombie = mob('zombie', { distance: 30 });
  assert.equal(isSafeFrom([zombie]), false, '僵尸 30 格仍在安全线内');
  assert.equal(isSafeFrom([mob('zombie', { distance: 50 })]), true);
  assert.equal(isSafeFrom([]), true);
});

function aggroBot(options: {
  wall?: boolean;
  entities?: Record<string, any>;
  blockAt?: (pos: { x: number; y: number; z: number }) => unknown;
}): any {
  return {
    entity: { id: 1, position: { x: 0.5, y: 64, z: 0.5 }, eyeHeight: 1.62 },
    entities: options.entities ?? {},
    blockAt:
      options.blockAt ??
      ((pos: { x: number; y: number; z: number }) => {
        if (options.wall === true && pos.x === 2 && pos.y >= 64 && pos.y <= 66) {
          return { name: 'stone', boundingBox: 'block' };
        }
        return { name: 'air', boundingBox: 'empty' };
      }),
  };
}

test('仇恨锁定：墙后看不见的怪不算威胁，视线打开才算', () => {
  const entities = {
    '7': { id: 7, name: 'zombie', position: { x: 5, y: 64, z: 0 }, height: 1.95 },
  };
  assert.deepEqual(scanThreats(aggroBot({ entities, wall: true }), 96), [], '中间有实心墙，仇恨锁不到');
  const visible = scanThreats(aggroBot({ entities, wall: false }), 96);
  assert.deepEqual(
    visible.map((target) => target.name),
    ['zombie'],
    '无遮挡且在僵尸仇恨范围内才纳入威胁',
  );
});

test('仇恨锁定：按每只怪自己的仇恨范围判断，不是统一固定半径', () => {
  const entities = {
    '7': { id: 7, name: 'zombie', position: { x: 35, y: 64, z: 0.5 } }, // 34.5 格，僵尸仇恨 35
    '8': { id: 8, name: 'skeleton', position: { x: 20, y: 64, z: 0.5 } }, // 19.5 格，骷髅仇恨 16
  };
  assert.deepEqual(
    scanThreats(aggroBot({ entities, wall: false }), 96).map((target) => target.name),
    ['zombie'],
  );
});

test('仇恨锁定：已经锁定我的怪即使暂时隔墙也仍算威胁', () => {
  const entities = {
    '7': {
      id: 7,
      name: 'zombie',
      position: { x: 5, y: 64, z: 0 },
      height: 1.95,
      target: { id: 1 },
    },
  };
  assert.deepEqual(
    scanThreats(aggroBot({ entities, wall: true }), 96).map((target) => target.name),
    ['zombie'],
    '已经锁定的仇恨不能因为一眼看不见就当成不存在',
  );
});
