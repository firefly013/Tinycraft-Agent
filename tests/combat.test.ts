/** 战力评估与目标扫描：打/跑/不管。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { assessCombat } from '../src/body/combat.ts';
import {
  combatPower,
  effectiveAttackDamage,
  effectiveDps,
  mobPower,
  readArmorProfile,
  readWeaponProfile,
  type ArmorCombatProfile,
  type CombatSelf,
  type WeaponCombatProfile,
} from '../src/body/combat_math.ts';
import { isInWaterAt, isSafeFrom, safeDistanceFor, scanTargets, scanThreats } from '../src/body/threat.ts';
import type { MobSighting } from '../src/body/threat.ts';

function armorProfile(armor: number, armorToughness = 0): ArmorCombatProfile {
  return { armor, armorToughness, enchantments: {} };
}

function weapon(name: string | null): WeaponCombatProfile | null {
  return name == null ? null : readWeaponProfile({ name });
}

function self(overrides: Partial<CombatSelf> = {}): CombatSelf {
  return { health: 20, weapon: null, armor: armorProfile(0), ...overrides };
}

function mob(name: string, overrides: Partial<MobSighting> = {}): MobSighting {
  const base = {
    id: 1,
    name,
    distance: 5,
    position: { x: 5, y: 64, z: 0 },
    hp: 20,
    damage: 3,
    intervalSec: 1,
    explosive: false,
    kind: 'hostile' as const,
    inWater: false,
    aggro: true,
    threat: true,
    followRange: null,
    known: true,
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

test('没有怪：不管', () => {
  assert.equal(assessCombat(self(), []).action, 'ignore');
});

test('一只僵尸 + 铁剑：打得过', () => {
  const plan = assessCombat(self({ weapon: weapon('iron_sword') }), [mob('zombie')]);
  assert.equal(plan.action, 'engage');
  assert.ok(plan.ttk < plan.ttd);
});

test('一只僵尸 + 空手：不划算，撤', () => {
  const plan = assessCombat(self({ weapon: null }), [mob('zombie')]);
  assert.equal(plan.action, 'flee');
});

test('三只僵尸 + 铁剑：撤', () => {
  const plan = assessCombat(self({ weapon: weapon('iron_sword') }), [
    mob('zombie'),
    mob('zombie', { id: 2 }),
    mob('zombie', { id: 3 }),
  ]);
  assert.equal(plan.action, 'flee');
});

test('食物动物：战斗评估不接管，返回 ignore（食物动物归狩猎执行体）', () => {
  const cow = mob('cow', { hp: 10, damage: 0, intervalSec: 0, kind: 'food' });
  const plan = assessCombat(self({ weapon: null }), [cow]);
  assert.equal(plan.action, 'ignore', '没有敌对目标：ignore，不再对食物列表判 engage');
  assert.equal(plan.ttd, Number.POSITIVE_INFINITY);
});

test('扫描：食物动物与怪物分开标记，中立怪跳过', () => {
  const bot = {
    entity: { id: 1, position: { x: 0, y: 64, z: 0 }, eyeHeight: 1.62 },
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

test('扫描：表里没写的新怪按注册表 category 兜底（Hostile mobs 才打）', () => {
  const bot = {
    entity: { id: 1, position: { x: 0, y: 64, z: 0 }, eyeHeight: 1.62 },
    entities: {
      '1': { id: 1, name: 'Bot', position: { x: 0, y: 64, z: 0 } },
      '20': { id: 20, name: 'new_hostile', position: { x: 3, y: 64, z: 0 } },
      '21': { id: 21, name: 'new_passive', position: { x: 4, y: 64, z: 0 } },
    },
    registry: {
      entitiesByName: {
        new_hostile: { category: 'Hostile mobs' },
        new_passive: { category: 'Passive mobs' },
      },
    },
  };
  assert.deepEqual(
    scanTargets(bot).map((target) => target.name),
    ['new_hostile'],
  );
});

test('战斗力：武器越好、护甲越厚，数值越高', () => {
  assert.ok(combatPower(self({ weapon: null })) < combatPower(self({ weapon: weapon('iron_sword') })));
  assert.ok(
    combatPower(self({ weapon: weapon('iron_sword') })) <
      combatPower(self({ weapon: weapon('iron_sword'), armor: armorProfile(15) })),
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
  const plan = assessCombat(self({ weapon: weapon('diamond_sword') }), [
    mob('creeper', { explosive: true, damage: 0, intervalSec: 0 }),
  ]);
  assert.equal(plan.action, 'flee');
  assert.match(plan.reason, /苦力怕/);
});

test('目标整体或任一攻击方式 known=false：不判可打，直接撤', () => {
  const strong = self({ weapon: weapon('diamond_sword'), armor: armorProfile(20) });
  const wholeUnknown = assessCombat(strong, [mob('zombie', { known: false })]);
  assert.equal(wholeUnknown.action, 'flee', 'mob.known=false 即使攻击方式未标 known=false 也不能判可打');
  assert.match(wholeUnknown.reason, /未知/);

  const attackUnknown = assessCombat(strong, [
    mob('zombie', {
      attacks: [
        {
          attack: 'melee',
          damage: 3,
          intervalSec: 1,
          damageType: 'mob_attack',
          ranged: false,
          special: false,
          known: false,
        },
      ],
    }),
  ]);
  assert.equal(attackUnknown.action, 'flee', '任一攻击方式 known=false 也不能判可打');
  assert.match(attackUnknown.reason, /未知/);
});

test('低血量没有固定阈值：仍按时序对比决定打还是撤', () => {
  // 6 血满甲钻石剑：杀僵尸约 1.8s，僵尸打穿 20 点甲后要 7.7s，时序上打得过。
  const tank = assessCombat(self({ health: 6, weapon: weapon('diamond_sword'), armor: armorProfile(20) }), [
    mob('zombie'),
  ]);
  assert.ok(tank.ttk < tank.ttd);
  assert.equal(tank.action, 'engage', '不按固定 6 血阈值直接逃');
});

test('低血量按时序判定仍会撤，理由只讲时序', () => {
  const plan = assessCombat(self({ health: 4, weapon: weapon('diamond_sword') }), [mob('zombie')]);
  assert.equal(plan.action, 'flee');
  assert.ok(plan.ttd < plan.ttk);
  assert.doesNotMatch(plan.reason, /自己只有/);
});

test('战斗评估只用真实时序对比，不加隐藏安全边距', () => {
  const plan = assessCombat(self({ weapon: weapon('diamond_sword') }), [
    mob('zombie', { hp: 20, armor: 0, damage: 8, intervalSec: 1 }),
  ]);
  assert.ok(plan.ttk < plan.ttd);
  assert.ok(plan.ttd <= plan.ttk * 1.5, '旧 1.5 倍安全边距会在这里误判为不划算');
  assert.equal(plan.action, 'engage');
});

test('护甲 profile：认四个槽，也认带命名空间的名字', () => {
  assert.equal(readArmorProfile([]).armor, 0);
  assert.equal(readArmorProfile([{ name: 'iron_helmet' }, { name: 'iron_chestplate' }]).armor, 8);
  assert.equal(readArmorProfile([{ name: 'minecraft:diamond_boots' }, null]).armor, 3);
});

test('护甲提升生存时间；空手仍打不过一只僵尸，有剑就能打', () => {
  const zombie = mob('zombie');
  // 空手有效 DPS 受 0.5s 受击冷却限制只有 2：杀僵尸要 10.6s，铁甲下它杀我要 9s，仍不划算。
  assert.equal(assessCombat(self({ weapon: null }), [zombie]).action, 'flee');
  assert.equal(assessCombat(self({ weapon: null, armor: armorProfile(8) }), [zombie]).action, 'flee');
  // 木剑有效 DPS 6.3（僵尸 2 点护甲）：3.2s 就能杀，加护甲后明确可以打。
  assert.equal(
    assessCombat(self({ weapon: weapon('wooden_sword'), armor: armorProfile(8) }), [zombie]).action,
    'engage',
  );
});

test('满甲显著拉长生存时间（原版护甲/韧性公式，不是固定 4% 线性）', () => {
  // 20 点甲对僵尸 3 点伤害：clamp(20 - 3/2, 4, 20) = 18.5 → 减伤 74%，空手也扛得住。
  const plan = assessCombat(self({ weapon: null, armor: armorProfile(20) }), [mob('zombie')]);
  assert.equal(plan.action, 'engage');
  const expectedTtd = 20 / (3 * (1 - 18.5 / 25));
  assert.ok(Math.abs(plan.ttd - expectedTtd) < 1e-6, `ttd 应按原版公式为 ${expectedTtd}，实际 ${plan.ttd}`);
  assert.ok(plan.ttd > 25, `满甲承受 3 点/zombie 应超过 25s，实际 ${plan.ttd}`);
});

test('扫描：只报会主动打我的怪，排除自己与太远的', () => {
  const bot = {
    entity: { id: 1, position: { x: 0, y: 64, z: 0 }, eyeHeight: 1.62 },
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
    entity: { id: 1, position: { x: 0, y: 64, z: 0 }, eyeHeight: 1.62 },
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
  assert.equal(isInWaterAt(bot, { x: 9, y: 64, z: 9 }), false, '没有真实水方块就不按物种名算水里');
  assert.equal(isInWaterAt(bot, { x: 3, y: 64, z: 0 }), false);
});

test('无敌帧：有效 DPS 受 0.5s 受击冷却封顶', () => {
  assert.equal(effectiveDps(null), 2); // 空手 1 伤害 × 每秒最多 2 次
  assert.equal(effectiveDps(weapon('stone_sword'), 'zombie'), 8); // 5 × 1.6，低于 5/0.5 = 10，不受限
  assert.equal(effectiveDps(weapon('stone_axe'), 'zombie'), 7.2);
  assert.equal(effectiveDps(null, undefined, undefined, 2), 4); // 两只怪轮流打，不受单目标封顶
});

test('ttk 用有效 DPS：空手打 16 血蜘蛛 8 秒，石剑 2 秒', () => {
  const spider = mob('spider', { hp: 16, position: { x: 2, y: 64, z: 0 } });
  const bare = assessCombat(self({ weapon: null }), [spider]);
  assert.equal(bare.ttk, 8);
  const sword = assessCombat(self({ weapon: weapon('stone_sword') }), [spider]);
  assert.equal(sword.ttk, 2);
});

test('有效单次伤害与 DPS 分开算（真实物品属性）', () => {
  assert.equal(effectiveAttackDamage(null), 1);
  assert.equal(effectiveDps(null), 2);
  assert.equal(effectiveAttackDamage(weapon('wooden_pickaxe')), 2);
  assert.equal(effectiveDps(weapon('wooden_pickaxe')), 2.4);
  assert.equal(effectiveDps(weapon('iron_sword')), 9.6);
  assert.equal(effectiveDps(weapon('diamond_sword')), 11.2);
  assert.equal(effectiveDps(weapon('stone_axe')), 7.2);
  assert.equal(effectiveAttackDamage(weapon('mace')), 6);
  assert.equal(effectiveDps(weapon('trident')), 9.9);
});

test('安全距离：按怪的跟随距离 × 1.25，未知生物返回 null 且不判安全', () => {
  assert.equal(safeDistanceFor('zombie'), 43.75);
  assert.equal(safeDistanceFor('spider'), 20);
  assert.equal(safeDistanceFor('enderman'), 80);
  assert.equal(safeDistanceFor('unknown_mob'), null);
  const zombie = mob('zombie', { distance: 30 });
  assert.equal(isSafeFrom([zombie]), false, '僵尸 30 格仍在安全线内');
  assert.equal(isSafeFrom([mob('zombie', { distance: 50 })]), true);
  assert.equal(isSafeFrom([mob('unknown_mob', { distance: 100 })]), false, '未知生物不判安全');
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
  assert.deepEqual(scanThreats(aggroBot({ entities, wall: true })), [], '中间有实心墙，仇恨锁不到');
  const visible = scanThreats(aggroBot({ entities, wall: false }));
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
    scanThreats(aggroBot({ entities, wall: false })).map((target) => target.name),
    ['zombie'],
  );
});

test('仇恨锁定：target 字段不能绕过视线，墙后不算威胁', () => {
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
    scanThreats(aggroBot({ entities, wall: true })),
    [],
    '引擎 target 字段不能代替原版视线检查；视线丢失宽限由 ThreatTracker 处理',
  );
  assert.deepEqual(
    scanThreats(aggroBot({ entities, wall: false })).map((target) => target.name),
    ['zombie'],
  );
});
