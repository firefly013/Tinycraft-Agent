/** 真实装备/附魔/护甲/状态效果的原版战斗数学。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  combatPower,
  damageAfterArmor,
  effectiveAttackDamage,
  effectiveDps,
  mobCombatStats,
  mobPower,
  readArmorProfile,
  readCombatEffects,
  readCombatSelf,
  readMobEquipmentEffects,
  readWeaponProfile,
} from '../src/body/combat_math.ts';
import type { ArmorCombatProfile, CombatSelf, MobCombatStats, WeaponCombatProfile } from '../src/body/combat_math.ts';
import { damageTypeTraits } from '../src/body/vanilla_data.ts';
import type { DamageSourceTraits } from '../src/body/vanilla_data.ts';
import { assessCombat } from '../src/body/combat.ts';
import { readItemComponent, readItemDetails, readItemIdentity } from '../src/body/items.ts';
import type { MobSighting } from '../src/body/threat.ts';

const require = createRequire(import.meta.url);
const registry = require('minecraft-data')('1.21.4');

function componentItem(name: string, attributes: unknown, extraComponents: unknown[] = []): Record<string, unknown> {
  const components: unknown[] = [];
  if (attributes != null) components.push({ type: 'attribute_modifiers', data: attributes });
  components.push(...extraComponents);
  return { name, count: 1, components };
}

/** 1.21.4 物品 attribute_modifiers 组件的真实协议条目（typeId/name/value/operation/slot）。 */
function modifier(typeId: number, value: number, slot: string, name: string): Record<string, unknown> {
  return { typeId, name, value, operation: 'add', slot };
}

function weaponAttributes(damage: number, speed: number): Record<string, unknown> {
  return {
    attributes: [
      modifier(2, damage - 1, 'main_hand', 'minecraft:base_attack_damage'),
      modifier(4, speed - 4, 'main_hand', 'minecraft:base_attack_speed'),
    ],
  };
}

function armorAttributes(armor: number, toughness: number, slot: string): Record<string, unknown> {
  return {
    attributes: [
      modifier(0, armor, slot, 'minecraft:base_armor'),
      modifier(1, toughness, slot, 'minecraft:base_armor_toughness'),
    ],
  };
}

function enchantComponent(name: string, level: number): unknown {
  const id = registry.enchantmentsByName[name]?.id;
  assert.equal(typeof id, 'number', `registry 缺附魔 ${name}`);
  return { type: 'enchantments', data: { enchantments: [{ id, level }], showTooltip: true } };
}

function enchantmentComponent(levels: Record<string, number>): unknown {
  const enchantments = Object.entries(levels).map(([name, level]) => {
    const id = registry.enchantmentsByName[name]?.id;
    assert.equal(typeof id, 'number', `registry 缺附魔 ${name}`);
    return { id, level };
  });
  return { type: 'enchantments', data: { enchantments, showTooltip: true } };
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

function sighting(name: string, overrides: Partial<MobSighting> = {}): MobSighting {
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

const bareArmor: ArmorCombatProfile = { armor: 0, armorToughness: 0, enchantments: {} };
const enchantedArmor = (enchantments: Record<string, number>): ArmorCombatProfile => ({
  armor: 0,
  armorToughness: 0,
  enchantments,
});

function statsSighting(name: string, overrides: Partial<MobSighting> = {}): MobSighting {
  const stats = mobCombatStats(name);
  return sighting(name, {
    known: stats.known,
    hp: stats.hp,
    damage: stats.damage,
    intervalSec: stats.intervalSec,
    explosive: stats.explosive,
    ranged: stats.ranged,
    special: stats.special,
    armor: stats.armor,
    armorToughness: stats.armorToughness,
    armorEnchantments: stats.armorEnchantments,
    attacks: stats.attacks,
    ...overrides,
  });
}

test('武器基础属性来自物品属性修饰，不按名字估算', () => {
  const sword = componentItem('diamond_sword', weaponAttributes(7, 1.6));
  assert.deepEqual(readWeaponProfile(sword, registry), { attackDamage: 7, attackSpeed: 1.6, enchantments: {} });
  assert.equal(effectiveDps(readWeaponProfile(sword, registry), 'zombie'), 11.2);

  // 1.21.4 协议真实组件：typeId 定位属性，modifier 的 operation 应用到玩家基础属性（伤害 1 / 攻速 4）。
  const protocolSword = componentItem('diamond_sword', {
    attributes: [
      { typeId: 2, name: 'minecraft:base_attack_damage', value: 6, operation: 'add', slot: 'main_hand' },
      { typeId: 4, name: 'minecraft:base_attack_speed', value: -2.4, operation: 'add', slot: 'main_hand' },
    ],
  });
  assert.deepEqual(readWeaponProfile(protocolSword, registry), {
    attackDamage: 7,
    attackSpeed: 1.6,
    enchantments: {},
  });

  // 未知物品提供了真实组件时按组件算，不按名字猜。
  const custom = componentItem('mystery_blade', weaponAttributes(12, 1.2));
  assert.deepEqual(readWeaponProfile(custom, registry), { attackDamage: 12, attackSpeed: 1.2, enchantments: {} });
});

test('属性修饰按 add → multiply_base → multiply_total 原版顺序合成', () => {
  // 伤害：(基础 1 + add 2) × (1 + multiply_base 0.5) × (1 + multiply_total 0.2) = 5.4
  // 攻速：(基础 4 − 1) × (1 − 0.25) = 2.25
  const sword = componentItem('diamond_sword', {
    attributes: [
      { typeId: 2, name: 'minecraft:base_attack_damage', value: 2, operation: 'add', slot: 'main_hand' },
      { typeId: 2, name: 'minecraft:base_attack_damage', value: 0.5, operation: 'multiply_base', slot: 'main_hand' },
      { typeId: 2, name: 'minecraft:base_attack_damage', value: 0.2, operation: 'multiply_total', slot: 'main_hand' },
      { typeId: 4, name: 'minecraft:base_attack_speed', value: -1, operation: 'add', slot: 'main_hand' },
      { typeId: 4, name: 'minecraft:base_attack_speed', value: -0.25, operation: 'multiply_total', slot: 'main_hand' },
    ],
  });
  assert.deepEqual(readWeaponProfile(sword, registry), {
    attackDamage: 5.4,
    attackSpeed: 2.25,
    enchantments: {},
  });

  // 护甲：(0 + 5) × 1.25 × 1.2 = 7.5；韧性：(0 + 2) × 1.5 = 3。
  const chest = componentItem('diamond_chestplate', {
    attributes: [
      { typeId: 0, name: 'minecraft:base_armor', value: 5, operation: 'add', slot: 'chest' },
      { typeId: 0, name: 'minecraft:base_armor', value: 0.25, operation: 'multiply_base', slot: 'chest' },
      { typeId: 0, name: 'minecraft:base_armor', value: 0.2, operation: 'multiply_total', slot: 'chest' },
      { typeId: 1, name: 'minecraft:base_armor_toughness', value: 2, operation: 'add', slot: 'chest' },
      {
        typeId: 1,
        name: 'minecraft:base_armor_toughness',
        value: 0.5,
        operation: 'multiply_total',
        slot: 'chest',
      },
    ],
  });
  assert.deepEqual(readArmorProfile([chest], registry), {
    armor: 7.5,
    armorToughness: 3,
    enchantments: {},
  });
});

test('锋利/亡灵杀手/节肢杀手按目标类型计入伤害', () => {
  const sharpness = readWeaponProfile(
    componentItem('diamond_sword', weaponAttributes(7, 1.6), [enchantComponent('sharpness', 5)]),
    registry,
  );
  assert.equal(sharpness?.enchantments.sharpness, 5);
  assert.equal(effectiveAttackDamage(sharpness, 'zombie'), 10);

  const smite: WeaponCombatProfile = { attackDamage: 7, attackSpeed: 1.6, enchantments: { smite: 5 } };
  assert.equal(effectiveAttackDamage(smite, 'zombie'), 19.5);
  assert.equal(effectiveAttackDamage(smite, 'skeleton'), 19.5);
  assert.equal(effectiveAttackDamage(smite, 'spider'), 7);

  const bane: WeaponCombatProfile = {
    attackDamage: 7,
    attackSpeed: 1.6,
    enchantments: { bane_of_arthropods: 5 },
  };
  assert.equal(effectiveAttackDamage(bane, 'spider'), 19.5);
  assert.equal(effectiveAttackDamage(bane, 'cave_spider'), 19.5);
  assert.equal(effectiveAttackDamage(bane, 'zombie'), 7);

  const impaling: WeaponCombatProfile = { attackDamage: 9, attackSpeed: 1.1, enchantments: { impaling: 5 } };
  assert.equal(effectiveAttackDamage(impaling, 'cod'), 21.5);
  assert.equal(effectiveAttackDamage(impaling, 'zombie'), 9);

  // 1.21.4 组件附魔 id 经注册表解析；缺属性修饰时仍回退原版物品基础值。
  const componentEnchanted = componentItem('diamond_sword', null, [enchantComponent('smite', 5)]);
  const profile = readWeaponProfile(componentEnchanted, registry);
  assert.equal(profile?.enchantments.smite, 5);
  assert.equal(profile?.attackDamage, 7);
  assert.equal(effectiveAttackDamage(profile, 'zombie'), 19.5);
});

test('护甲韧性参与原版减伤公式，保护附魔与抗性提升叠加', () => {
  const armored: ArmorCombatProfile = { armor: 20, armorToughness: 12, enchantments: { protection: 16 } };
  assert.ok(damageAfterArmor(10, armored) < damageAfterArmor(10, { ...armored, enchantments: {} }));
  assert.equal(damageAfterArmor(10, { armor: 20, armorToughness: 12, enchantments: {} }), 2.8);
  assert.equal(damageAfterArmor(10, { armor: 0, armorToughness: 0, enchantments: {} }, { resistance: 2 }), 6);
  assert.equal(
    damageAfterArmor(10, { armor: 20, armorToughness: 12, enchantments: { protection: 20 } }),
    0.56,
    '保护附魔按原版上限 EPF 20 → 再减 80%',
  );
  // 抗性提升按等级每级 5%，与原版 LivingEntity.getDamageAfterMagicAbsorb 一致。
  assert.equal(damageAfterArmor(10, bareArmor, { resistance: 1 }), 8);
  assert.equal(damageAfterArmor(10, bareArmor, { resistance: 5 }), 0);
  // 韧性越高，同一护甲点对高伤害的减伤越有效。
  assert.ok(
    damageAfterArmor(10, { armor: 20, armorToughness: 12, enchantments: {} }) <
      damageAfterArmor(10, { armor: 20, armorToughness: 0, enchantments: {} }),
  );
});

test('保护附魔按伤害来源生效', () => {
  // 1.21.4 保护附魔是数据驱动条件效果（Enchantments bootstrap 核对）：
  // protection 每级 1 EPF 对除 #bypasses_invulnerability 外的全部来源生效（怪物伤害恒生效）；
  // fire/blast/projectile_protection 每级 2 EPF，只分别对 #is_fire/#is_explosion/#is_projectile 生效；
  // feather_falling 每级 3 EPF，只对 #is_fall 生效；EPF 上限 20，减伤 ×(1−EPF/25)。
  const fire = enchantedArmor({ fire_protection: 4 });
  assert.equal(damageAfterArmor(10, fire, undefined, 'fire'), 6.8, '火焰保护 IV：EPF 8 → 10×(1−8/25)');
  assert.equal(damageAfterArmor(10, fire), 10, '火焰保护不减通用近战');
  assert.equal(damageAfterArmor(10, fire, undefined, 'explosion'), 10);
  assert.equal(damageAfterArmor(10, fire, undefined, 'projectile'), 10);
  assert.equal(damageAfterArmor(10, fire, undefined, 'fall'), 10);
  const blast = enchantedArmor({ blast_protection: 4 });
  assert.equal(damageAfterArmor(10, blast, undefined, 'explosion'), 6.8);
  assert.equal(damageAfterArmor(10, blast, undefined, 'fire'), 10);
  assert.equal(damageAfterArmor(10, blast, undefined, 'projectile'), 10);
  const projectile = enchantedArmor({ projectile_protection: 4 });
  assert.equal(damageAfterArmor(10, projectile, undefined, 'projectile'), 6.8);
  assert.equal(damageAfterArmor(10, projectile, undefined, 'fire'), 10);
  assert.equal(damageAfterArmor(10, projectile, undefined, 'explosion'), 10);
  const feather = enchantedArmor({ feather_falling: 4 });
  assert.equal(damageAfterArmor(10, feather, undefined, 'fall'), 5.2, '摔落保护 IV：EPF 12 → 10×(1−12/25)');
  assert.equal(damageAfterArmor(10, feather), 10);
  assert.equal(damageAfterArmor(10, feather, undefined, 'fire'), 10);
  const protection = enchantedArmor({ protection: 4 });
  for (const kind of ['generic', 'fire', 'explosion', 'projectile', 'fall'] as const) {
    assert.equal(damageAfterArmor(10, protection, undefined, kind), 8.4, `通用保护对 ${kind} 生效：EPF 4`);
  }
  // 通用保护与来源专属保护叠加（EPF 4+8=12）；缺省来源按 generic。
  assert.equal(damageAfterArmor(10, enchantedArmor({ protection: 4, fire_protection: 4 }), undefined, 'fire'), 5.2);
  assert.equal(damageAfterArmor(10, protection), 8.4);
});

test('战斗评估按目标伤害来源扣血', () => {
  const selfWith = (armor: ArmorCombatProfile): CombatSelf => ({ health: 20, weapon: null, armor });
  const fireProt = enchantedArmor({ fire_protection: 4 });
  const blastProt = enchantedArmor({ blast_protection: 4 });
  const near = (actual: number, expected: number): void =>
    assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} != ${expected}`);
  // 火焰攻击目标：火焰保护拉长 ttd（6 → 6×(1−8/25)=4.08）。
  const fireMob = sighting('blaze', {
    damage: 6,
    intervalSec: 1,
    attacks: [
      {
        attack: 'test_fire',
        damage: 6,
        intervalSec: 1,
        damageType: 'fireball',
        ranged: true,
        special: true,
      },
    ],
  });
  const ttdFireNoProt = assessCombat(selfWith(bareArmor), [fireMob]).ttd;
  const ttdFireProt = assessCombat(selfWith(fireProt), [fireMob]).ttd;
  near(ttdFireNoProt, 20 / 6);
  near(ttdFireProt, 20 / (6 * (1 - 8 / 25)));
  assert.ok(ttdFireProt > ttdFireNoProt, '火焰保护必须降低火焰来源伤害');
  // 爆炸攻击目标：防爆保护拉长 ttd；火焰保护对爆炸来源无效。
  const boomMob = sighting('ghast', {
    damage: 15,
    intervalSec: 3,
    attacks: [
      {
        attack: 'test_explosion',
        damage: 15,
        intervalSec: 3,
        damageType: 'explosion',
        ranged: true,
        special: true,
      },
    ],
  });
  const ttdBoomNoProt = assessCombat(selfWith(bareArmor), [boomMob]).ttd;
  const ttdBoomProt = assessCombat(selfWith(blastProt), [boomMob]).ttd;
  near(ttdBoomNoProt, 20 / (15 / 3));
  near(ttdBoomProt, 20 / ((15 * (1 - 8 / 25)) / 3));
  assert.ok(ttdBoomProt > ttdBoomNoProt, '防爆保护必须降低爆炸来源伤害');
  assert.equal(assessCombat(selfWith(fireProt), [boomMob]).ttd, ttdBoomNoProt, '火焰保护不减爆炸来源');
  // 通用近战目标：两种专属保护都不生效。
  const zombieMob = sighting('zombie', { damage: 3, intervalSec: 1 });
  assert.equal(assessCombat(selfWith(fireProt), [zombieMob]).ttd, assessCombat(selfWith(bareArmor), [zombieMob]).ttd);
  assert.equal(assessCombat(selfWith(blastProt), [zombieMob]).ttd, assessCombat(selfWith(bareArmor), [zombieMob]).ttd);
});

test('护甲 profile 从全部护甲槽累计护甲、韧性与附魔', () => {
  const chest = componentItem('diamond_chestplate', armorAttributes(8, 2, 'chest'), [
    enchantComponent('protection', 4),
  ]);
  const profile = readArmorProfile(
    [chest, { name: 'turtle_helmet' }, { name: 'minecraft:diamond_boots' }, { name: 'unknown_armor' }, null],
    registry,
  );
  assert.deepEqual(profile, {
    armor: 13,
    armorToughness: 4,
    enchantments: { protection: 4 },
  });

  const full = readArmorProfile(
    [
      { name: 'diamond_helmet' },
      { name: 'diamond_chestplate' },
      { name: 'diamond_leggings' },
      { name: 'diamond_boots' },
    ],
    registry,
  );
  assert.deepEqual(full, {
    armor: 20,
    armorToughness: 8,
    enchantments: {},
  });

  // 1.21.4 协议真实组件的护甲属性（typeId 0=armor, 1=armor_toughness）。
  const protocolChest = componentItem('netherite_chestplate', {
    attributes: [
      { typeId: 0, name: 'minecraft:base_armor.chest', value: 8, operation: 'add', slot: 'chest' },
      { typeId: 1, name: 'minecraft:base_armor.chest', value: 3, operation: 'add', slot: 'chest' },
    ],
  });
  assert.deepEqual(readArmorProfile([protocolChest], registry), {
    armor: 8,
    armorToughness: 3,
    enchantments: {},
  });
});

test('力量、虚弱、吸收影响有效 DPS 与有效血量', () => {
  const sword: WeaponCombatProfile = { attackDamage: 7, attackSpeed: 1.6, enchantments: {} };
  assert.equal(effectiveAttackDamage(sword, undefined, { strength: 1 }), 10);
  assert.equal(effectiveAttackDamage(sword, undefined, { weakness: 1 }), 3);
  assert.equal(effectiveAttackDamage(sword, undefined, { strength: 1, weakness: 1 }), 6);
  assert.equal(effectiveAttackDamage(null, undefined, { weakness: 2 }), 0);
  assert.ok(effectiveDps(sword, undefined, { strength: 1 }) > effectiveDps(sword));
  assert.ok(effectiveDps(sword, undefined, { weakness: 1 }) < effectiveDps(sword));

  const self = { health: 20, weapon: sword, armor: bareArmor };
  assert.ok(combatPower({ ...self, absorption: 4 }) > combatPower(self), '吸收直接增加有效血量');
  assert.ok(combatPower({ ...self, effects: { absorption: 1 } }) > combatPower(self), '吸收效果等级按每级 4 点血');
  assert.ok(combatPower({ ...self, effects: { resistance: 2 } }) > combatPower(self), '抗性提升降低受伤');
  assert.ok(combatPower({ ...self, effects: { strength: 1 } }) > combatPower(self), '力量提高有效 DPS');

  const effects = readCombatEffects(
    {
      effects: {
        4: { id: 4, amplifier: 0, duration: 200 },
        17: { id: 17, amplifier: 1, duration: 200 },
        10: { id: 10, amplifier: 1, duration: 200 },
        21: { id: 21, amplifier: 0, duration: 200 },
        1: { id: 1, amplifier: 0, duration: 200 },
      },
    },
    registry,
  );
  assert.deepEqual(effects, { strength: 1, weakness: 2, resistance: 2, absorption: 1 });

  // 非默认数字 id 经注册表效果名解析；未知 id 忽略。
  const customRegistry = {
    effects: {
      '99': { id: 99, name: 'Strength', displayName: 'Strength' },
      '98': { id: 98, name: 'Weakness', displayName: 'Weakness' },
      '97': { id: 97, name: 'DamageResistance', displayName: 'Damage Resistance' },
    },
  };
  const custom = readCombatEffects(
    {
      effects: {
        99: { id: 99, amplifier: 1 },
        98: { id: 98, amplifier: 0 },
        97: { id: 97, amplifier: 1 },
        1000: { id: 1000, amplifier: 0 },
      },
    },
    customRegistry,
  );
  assert.deepEqual(custom, { strength: 2, weakness: 1, resistance: 2 });
  // 数组/具名效果对象不是 mineflayer entity.effects 协议形态（数字 id -> 效果条目），不再读取。
  assert.deepEqual(readCombatEffects({ effects: [{ id: 4, amplifier: 0 }] }, registry), {});
  assert.deepEqual(readCombatEffects({ effects: { strength: { amplifier: 0 } } }, registry), {});
});

test('读不到附魔/属性时使用原版物品默认值；未知物品不编造属性', () => {
  assert.deepEqual(readWeaponProfile({ name: 'iron_sword' }, registry), {
    attackDamage: 6,
    attackSpeed: 1.6,
    enchantments: {},
  });
  assert.deepEqual(readWeaponProfile({ name: 'mace' }, registry), {
    attackDamage: 6,
    attackSpeed: 0.6,
    enchantments: {},
  });
  assert.deepEqual(readWeaponProfile({ name: 'trident' }, registry), {
    attackDamage: 9,
    attackSpeed: 1.1,
    enchantments: {},
  });
  assert.equal(readWeaponProfile({ name: 'unknown_weapon' }, registry), null);
  assert.equal(readWeaponProfile(null, registry), null);
  assert.equal(readWeaponProfile({}, registry), null);

  // 读不到的属性修饰回退原版默认，但真实可读的附魔仍保留。
  const enchanted = componentItem('iron_sword', null, [enchantComponent('sharpness', 2)]);
  assert.deepEqual(readWeaponProfile(enchanted, registry), {
    attackDamage: 6,
    attackSpeed: 1.6,
    enchantments: { sharpness: 2 },
  });
  // 显式 attribute_modifiers 组件（即使只有无关属性）按组件语义覆盖默认修饰，不回退物品默认值。
  const unrelated = componentItem('iron_sword', {
    attributes: [modifier(3, 3, 'main_hand', 'minecraft:base_attack_knockback')],
  });
  assert.deepEqual(readWeaponProfile(unrelated, registry), {
    attackDamage: 1,
    attackSpeed: 4,
    enchantments: {},
  });

  assert.deepEqual(
    readArmorProfile([{ name: 'diamond_chestplate' }, { name: 'unknown_armor' }, { name: 'turtle_helmet' }], registry),
    { armor: 10, armorToughness: 2, enchantments: {} },
  );
  assert.deepEqual(readArmorProfile([], registry), bareArmor);
});

test('CombatSelf 工厂从同一套真实物品与状态效果构造 profile', () => {
  const self = readCombatSelf({
    health: 18,
    heldItem: { name: 'iron_pickaxe' },
    armorItems: [{ name: 'diamond_helmet' }],
    effectsEntity: { effects: { 4: { id: 4, amplifier: 0, duration: 200 } } },
    registry,
  });
  assert.equal(self.health, 18);
  assert.deepEqual(self.weapon, { attackDamage: 4, attackSpeed: 1.2, enchantments: {} });
  assert.deepEqual(self.armor, { armor: 3, armorToughness: 2, enchantments: {} });
  assert.deepEqual(self.effects, { strength: 1 });
});

test('特殊攻击生物按原版攻击档案给出战力，不再用保守伤害兜底', () => {
  assert.deepEqual(coreStats(mobCombatStats('ghast')), {
    hp: 10,
    damage: 15,
    intervalSec: 3,
    explosive: false,
    armor: 0,
    armorToughness: 0,
  });
  assert.equal(mobCombatStats('ghast').attacks[0]?.damageType, 'explosion');
  assert.deepEqual(coreStats(mobCombatStats('shulker')), {
    hp: 30,
    damage: 4,
    intervalSec: 3.25,
    explosive: false,
    armor: 0,
    armorToughness: 0,
  });
  assert.equal(mobCombatStats('shulker').attacks[0]?.damageType, 'mob_projectile');
  assert.deepEqual(coreStats(mobCombatStats('ender_dragon')), {
    hp: 200,
    damage: 10,
    intervalSec: 0.5,
    explosive: false,
    armor: 0,
    armorToughness: 0,
  });
  assert.equal(mobCombatStats('ender_dragon').attacks[0]?.damageType, 'mob_attack');
  // 实体属性包优先于特殊档案。
  const liveGhast = mobCombatStats('ghast', {
    attributes: {
      'minecraft:attack_damage': { value: 8 },
      'minecraft:attack_speed': { value: 0.5 },
    },
  });
  assert.equal(liveGhast.damage, 8);
  assert.equal(liveGhast.intervalSec, 2);

  assert.equal(mobPower(statsSighting('ghast')), 5);
  assert.equal(mobPower(statsSighting('shulker')), 3.7);
  assert.equal(mobPower(statsSighting('ender_dragon')), 400);
  assert.equal(mobPower(sighting('creeper', { explosive: true })), 100);

  // 原版僵尸自带 2 点护甲：单位伤害下减伤 6%，战力由 6 提升为 6.4。
  assert.equal(mobPower(statsSighting('zombie')), 6.4);
  assert.equal(mobPower(statsSighting('zombie', { armor: 0 })), 6);
  assert.ok(mobPower(statsSighting('zombie', { armor: 20, armorToughness: 0 })) > mobPower(statsSighting('zombie')));
  assert.equal(mobPower(statsSighting('cow', { kind: 'food' })), 0);
});

test('mobCombatStats 对真实属性优先、原版分类与特殊攻击分工', () => {
  assert.deepEqual(coreStats(mobCombatStats('zombie')), {
    hp: 20,
    damage: 3,
    intervalSec: 1,
    explosive: false,
    armor: 2,
    armorToughness: 0,
  });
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
  assert.deepEqual(
    coreStats(
      mobCombatStats('zombie', {
        attributes: {
          'minecraft:max_health': { value: 30 },
          'minecraft:attack_damage': { value: 4 },
          'minecraft:attack_speed': { value: 2 },
          'minecraft:armor': { value: 5 },
          'minecraft:armor_toughness': { value: 1 },
        },
      }),
    ),
    { hp: 30, damage: 4, intervalSec: 0.5, explosive: false, armor: 5, armorToughness: 1 },
  );
  assert.deepEqual(coreStats(mobCombatStats('mystery_hostile')), {
    hp: 20,
    damage: 3,
    intervalSec: 1,
    explosive: false,
    armor: 0,
    armorToughness: 0,
  });
  assert.equal(mobCombatStats('creeper').explosive, true);
});

test('未知物种不按零威胁或安全：数值标未知、战力非零、战斗不判可打', () => {
  const stats = mobCombatStats('mystery_hostile');
  assert.equal(stats.known, false, '未知物种不冒充已知战斗数值');
  assert.ok(
    stats.attacks.every((mode) => mode.known === false),
    '攻击模式携带未知标记',
  );
  const unknown = statsSighting('mystery_hostile');
  assert.equal(unknown.known, false, 'known 传播到 MobSighting');
  assert.equal(typeof mobPower(unknown), 'number');
  assert.ok(mobPower(unknown) > 0, '未知物种不按零威胁（占位战力仅供排序/展示，不是可信战力）');

  const strong: CombatSelf = {
    health: 20,
    weapon: { attackDamage: 7, attackSpeed: 1.6, enchantments: {} },
    armor: { armor: 20, armorToughness: 8, enchantments: {} },
  };
  const plan = assessCombat(strong, [unknown]);
  assert.equal(plan.action, 'flee', '战斗数值未知时不能判定打得过');
  assert.match(plan.reason, /未知/);

  // 实体实时属性只补部分数值；未知物种仍可能带未建模机制，不因此视为已确认。
  const liveUnknown = mobCombatStats('mystery_hostile', {
    attributes: {
      'minecraft:max_health': { value: 10 },
      'minecraft:attack_damage': { value: 1 },
    },
  });
  assert.equal(liveUnknown.known, false);
});

test('史莱姆/岩浆怪体型读不到时数值未知，不按典型值当安全', () => {
  const strong: CombatSelf = {
    health: 20,
    weapon: { attackDamage: 7, attackSpeed: 1.6, enchantments: {} },
    armor: { armor: 20, armorToughness: 8, enchantments: {} },
  };
  for (const name of ['slime', 'magma_cube']) {
    const stats = mobCombatStats(name);
    assert.equal(stats.known, false, `${name} 体型未知 → 战斗数值未知`);
    assert.ok(
      stats.attacks.every((mode) => mode.known === false),
      `${name} 攻击模式携带未知标记`,
    );
    const target = statsSighting(name);
    assert.equal(target.known, false, `${name} 已知标记传播到 MobSighting`);
    assert.ok(mobPower(target) > 0, `${name} 未知不按零威胁`);
    const plan = assessCombat(strong, [target]);
    assert.equal(plan.action, 'flee', `${name} 未知不判打`);
    assert.match(plan.reason, /未知/);
  }
  const readable = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 4];
  assert.equal(mobCombatStats('slime', { metadata: readable }).known, true);
  assert.equal(mobCombatStats('magma_cube', { metadata: readable }).known, true);
});

test('近似周期来源标 known=false；实时属性与原版档案仍 known=true', () => {
  const strong: CombatSelf = {
    health: 20,
    weapon: { attackDamage: 7, attackSpeed: 1.6, enchantments: {} },
    armor: { armor: 20, armorToughness: 8, enchantments: {} },
  };
  // 无攻击档案的已知生物：伤害来自原版属性，1s 周期是近似估计 → 未知，不用于判可打。
  const wolf = mobCombatStats('wolf');
  assert.equal(wolf.known, false, '无档案兜底的 1s 近似周期不算已知');
  assert.equal(wolf.attacks[0]?.known, false, '攻击方式携带 known=false');
  assert.match(wolf.attacks[0]?.note ?? '', /近似/);
  const wolfPlan = assessCombat(strong, [statsSighting('wolf')]);
  assert.equal(wolfPlan.action, 'flee', '近似周期不能支撑可打结论');
  assert.match(wolfPlan.reason, /未知/);

  // 实时 attack_speed 可读：周期改用实时值，不再依赖近似周期 → 恢复已知。
  const wolfLiveSpeed = mobCombatStats('wolf', { attributes: { 'minecraft:attack_speed': { value: 2 } } });
  assert.equal(wolfLiveSpeed.known, true);
  assert.equal(wolfLiveSpeed.intervalSec, 0.5);
  assert.equal(wolfLiveSpeed.attacks[0]?.known, true);

  // 实时 attack_damage 但读不到 attack_speed：同样 1s 近似周期 → 未知。
  const horseLive = mobCombatStats('horse', { attributes: { 'minecraft:attack_damage': { value: 4 } } });
  assert.equal(horseLive.known, false, '实时 attack_damage 无 attack_speed 时 1s 周期近似');
  assert.equal(horseLive.damage, 4);
  assert.equal(horseLive.intervalSec, 1);
  assert.equal(horseLive.attacks[0]?.known, false);
  assert.match(horseLive.attacks[0]?.note ?? '', /近似/);
  const horseLiveSighting = sighting('horse', {
    known: horseLive.known,
    hp: horseLive.hp,
    damage: horseLive.damage,
    intervalSec: horseLive.intervalSec,
    attacks: horseLive.attacks,
  });
  assert.equal(assessCombat(strong, [horseLiveSighting]).action, 'flee');
  const horseLiveSpeed = mobCombatStats('horse', {
    attributes: {
      'minecraft:attack_damage': { value: 4 },
      'minecraft:attack_speed': { value: 2 },
    },
  });
  assert.equal(horseLiveSpeed.known, true, '实时 attack_damage + attack_speed 都是真实读数');
  assert.equal(horseLiveSpeed.intervalSec, 0.5);
  assert.equal(horseLiveSpeed.attacks[0]?.known, true);

  // Vex 原版无固定冷却：档案里的 1s 是近似估计（非原版数值）→ 未知。
  const vex = mobCombatStats('vex');
  assert.equal(vex.known, false);
  assert.equal(vex.attacks[0]?.known, false);
  assert.match(vex.attacks[0]?.note ?? '', /近似/);

  // 正常原版档案（僵尸/苦力怕/骷髅）与可读体型的史莱姆/岩浆怪仍是已知。
  const readable = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 4];
  const knownEntities: Array<[string, unknown]> = [
    ['zombie', undefined],
    ['creeper', undefined],
    ['skeleton', undefined],
    ['slime', { metadata: readable }],
    ['magma_cube', { metadata: readable }],
  ];
  for (const [name, entity] of knownEntities) {
    const stats = mobCombatStats(name, entity);
    assert.equal(stats.known, true, `${name} 原版档案/可读体型应已知`);
    for (const mode of stats.attacks) {
      assert.equal(mode.known, true, `${name}:${mode.attack} 应标已知`);
    }
  }
  // 原版档案叠加实体实时 attack_speed：周期用实时读数，仍为已知。
  const zombieLiveSpeed = mobCombatStats('zombie', { attributes: { 'minecraft:attack_speed': { value: 2 } } });
  assert.equal(zombieLiveSpeed.known, true);
  assert.equal(zombieLiveSpeed.intervalSec, 0.5);
  assert.equal(zombieLiveSpeed.attacks[0]?.known, true);
});

test('MobSighting 整体 known=false 且攻击方式未标 known=false：同样撤离', () => {
  const strong: CombatSelf = {
    health: 20,
    weapon: { attackDamage: 7, attackSpeed: 1.6, enchantments: {} },
    armor: { armor: 20, armorToughness: 8, enchantments: {} },
  };
  assert.equal(assessCombat(strong, [sighting('zombie', { known: false })]).action, 'flee');
});

test('未知主手与未知移动状态不降低威胁', () => {
  // 主手未知：保留全部档案模式（不缩成空手），按最坏情况参与战力。
  const piglinUnknown = mobCombatStats('piglin', { equipment: [{ name: 'mystery_item' }] }, registry);
  assert.deepEqual(
    piglinUnknown.attacks.map((mode) => mode.attack),
    ['crossbow', 'melee'],
  );
  assert.ok(
    mobPower(statsSighting('piglin', { attacks: piglinUnknown.attacks })) >= mobPower(statsSighting('piglin')),
    '未知主手不降低威胁',
  );

  // 守卫者移动状态读不到：保留反伤（最坏情况），不把未知当安全。
  const guardianUnknown = mobCombatStats('guardian', { metadata: [] });
  assert.ok(guardianUnknown.attacks.some((mode) => mode.attack === 'thorns'));
});

test('伤害来源双标签与绕过标签按原版标签生效', () => {
  // 火焰弹 ∈ #is_fire 且 ∈ #is_projectile：火焰保护与射弹保护同时生效，EPF 8+8=16。
  const fireball: DamageSourceTraits = {
    kinds: ['fire', 'projectile'],
    bypassesArmor: false,
    bypassesEnchantments: false,
  };
  const both = enchantedArmor({ fire_protection: 4, projectile_protection: 4 });
  assert.equal(damageAfterArmor(10, both, undefined, fireball), 3.6);
  assert.equal(damageAfterArmor(10, both, undefined, { ...fireball, kinds: ['fire'] }), 6.8);
  assert.equal(damageAfterArmor(10, both, undefined, { ...fireball, kinds: ['projectile'] }), 6.8);

  // #bypasses_armor（magic/indirect_magic）：跳过护甲但仍吃保护附魔与抗性提升。
  const magic: DamageSourceTraits = { kinds: ['generic'], bypassesArmor: true, bypassesEnchantments: false };
  assert.equal(
    damageAfterArmor(10, { armor: 20, armorToughness: 8, enchantments: { protection: 4 } }, undefined, magic),
    8.4,
  );
  assert.equal(
    damageAfterArmor(10, { armor: 20, armorToughness: 8, enchantments: { fire_protection: 4 } }, undefined, magic),
    10,
  );
  // #bypasses_enchantments（sonic_boom）：跳过护甲与全部保护附魔，抗性提升仍生效。
  const sonic: DamageSourceTraits = { kinds: ['generic'], bypassesArmor: true, bypassesEnchantments: true };
  const armoredProt = { armor: 20, armorToughness: 8, enchantments: { protection: 4 } };
  assert.equal(damageAfterArmor(10, armoredProt, undefined, sonic), 10);
  assert.equal(damageAfterArmor(10, armoredProt, { resistance: 1 }, sonic), 8);
  // 摔落（#is_fall）成员 ∈ #bypasses_armor：护甲无效，摔落保护仍生效。
  assert.equal(
    damageAfterArmor(10, { armor: 20, armorToughness: 8, enchantments: { feather_falling: 4 } }, undefined, 'fall'),
    5.2,
  );
});

test('护甲附魔按槽位求和（仅保留计算中实际消费的附魔档）', () => {
  const chest = componentItem('diamond_chestplate', armorAttributes(8, 2, 'chest'), [
    enchantmentComponent({ fire_protection: 4, blast_protection: 2 }),
  ]);
  const profile = readArmorProfile([chest], registry);
  assert.equal(profile.armor, 8);
  assert.equal(profile.armorToughness, 2);
  assert.deepEqual(profile.enchantments, { fire_protection: 4, blast_protection: 2 });
  assert.equal('burningTimeMultiplier' in profile, false);
  assert.equal('explosionKnockbackResistance' in profile, false);

  const stacked = readArmorProfile(
    [
      componentItem('diamond_chestplate', null, [enchantmentComponent({ fire_protection: 4 })]),
      componentItem('diamond_helmet', null, [enchantmentComponent({ fire_protection: 2 })]),
    ],
    registry,
  );
  assert.deepEqual(stacked.enchantments, { fire_protection: 6 });
});

test('重锤下落加成与三叉戟投掷按原版规则计入', () => {
  // 重锤：下落 > 1.5 格才触发猛击；前 3 格每格 4、3–8 格每格 2、8 格后每格 1（MaceItem.getAttackDamageBonus）。
  assert.equal(readWeaponProfile({ name: 'mace' }, registry)?.attackDamage, 6);
  assert.equal(readWeaponProfile({ name: 'mace' }, registry, { fallDistance: 1.5 })?.attackDamage, 6);
  assert.equal(readWeaponProfile({ name: 'mace' }, registry, { fallDistance: 4 })?.attackDamage, 20);
  assert.equal(readWeaponProfile({ name: 'mace' }, registry, { fallDistance: 10 })?.attackDamage, 30);
  assert.deepEqual(readWeaponProfile({ name: 'mace' }, registry, { fallDistance: 4 }), {
    attackDamage: 20,
    attackSpeed: 0.6,
    enchantments: {},
  });
  // 密度每级每下落格 +0.5；非猛击不生效。
  const densityMace = componentItem('mace', null, [enchantmentComponent({ density: 5 })]);
  assert.equal(readWeaponProfile(densityMace, registry, { fallDistance: 4 })?.attackDamage, 30);
  assert.equal(readWeaponProfile(densityMace, registry, { fallDistance: 1 })?.attackDamage, 6);

  // 三叉戟：近战 9 / 1.1；投掷基础 8.0，最短 10 tick 蓄力 → 2 次/秒；附魔仍按命中目标生效。
  const melee = readWeaponProfile({ name: 'trident' }, registry);
  const thrown = readWeaponProfile({ name: 'trident' }, registry, { thrown: true });
  assert.deepEqual(melee, { attackDamage: 9, attackSpeed: 1.1, enchantments: {} });
  assert.deepEqual(thrown, { attackDamage: 8, attackSpeed: 2, enchantments: {} });
  const impalingTrident = componentItem('trident', null, [enchantmentComponent({ impaling: 5 })]);
  const thrownImpaling = readWeaponProfile(impalingTrident, registry, { thrown: true });
  assert.equal(effectiveAttackDamage(thrownImpaling, 'guardian'), 20.5);
  assert.equal(effectiveAttackDamage(thrownImpaling, 'zombie'), 8);
});

test('攻击方附魔与怪物装备效果纳入有效伤害/有效防御', () => {
  // 破甲：armor_effectiveness 直接减去 0.15×等级（下限 0，不乘算）；无护甲时不生效。
  const armored: ArmorCombatProfile = { armor: 20, armorToughness: 0, enchantments: {} };
  assert.equal(damageAfterArmor(10, armored), 4);
  const breach2: WeaponCombatProfile = { attackDamage: 6, attackSpeed: 0.6, enchantments: { breach: 2 } };
  assert.equal(damageAfterArmor(10, armored, undefined, 'generic', breach2), 7);
  const breach4: WeaponCombatProfile = { attackDamage: 6, attackSpeed: 0.6, enchantments: { breach: 4 } };
  assert.equal(damageAfterArmor(10, armored, undefined, 'generic', breach4), 10);
  assert.equal(damageAfterArmor(10, bareArmor, undefined, 'generic', breach4), 10);

  // 怪物装备：主手铁剑（+5 攻击伤害，锋利 V +3）加到僵尸基础 3 → 11；
  // 胸甲 +8 护甲/+2 韧性叠加僵尸自带 2 护甲 → 10/2；护甲保护 IV 进入有效防御。
  const gear = {
    equipment: [
      componentItem('iron_sword', null, [enchantComponent('sharpness', 5)]),
      null,
      null,
      null,
      componentItem('diamond_chestplate', armorAttributes(8, 2, 'chest'), [enchantmentComponent({ protection: 4 })]),
      null,
    ],
  };
  const effects = readMobEquipmentEffects(gear, registry);
  assert.ok(effects != null);
  assert.equal(effects.weapon?.attackDamage, 6);
  assert.deepEqual(effects.weapon?.enchantments, { sharpness: 5 });
  assert.equal(effects.weaponAttackDamageModifier, 5);
  assert.equal(effects.armor.armor, 8);
  assert.equal(effects.armor.armorToughness, 2);
  assert.deepEqual(effects.armor.enchantments, { protection: 4 });

  const geared = mobCombatStats('zombie', gear, registry);
  assert.equal(geared.damage, 11);
  assert.equal(geared.armor, 10);
  assert.equal(geared.armorToughness, 2);
  assert.deepEqual(geared.armorEnchantments, { protection: 4 });
  assert.equal(geared.attacks[0]?.damage, 11);
  // 实时 attack_damage 为未含装备的基础值或已含装备的合算值时，结果都一致（不重复叠加装备修饰）。
  for (const baseDamage of [3, 8]) {
    const live = mobCombatStats(
      'zombie',
      { ...gear, attributes: { 'minecraft:attack_damage': { value: baseDamage } } },
      registry,
    );
    assert.equal(live.damage, 11, `live attack_damage=${baseDamage}`);
  }

  // 有效防御：玩家钻石剑打带保护 IV 护甲的僵尸更慢；带锋利铁剑的僵尸打玩家更快。
  const sword: WeaponCombatProfile = { attackDamage: 7, attackSpeed: 1.6, enchantments: {} };
  const self = { health: 20, weapon: sword, armor: bareArmor };
  const barePlan = assessCombat(self, [statsSighting('zombie')]);
  const gearedSighting = sighting('zombie', {
    known: geared.known,
    hp: geared.hp,
    damage: geared.damage,
    intervalSec: geared.intervalSec,
    explosive: geared.explosive,
    ranged: geared.ranged,
    special: geared.special,
    armor: geared.armor,
    armorToughness: geared.armorToughness,
    armorEnchantments: geared.armorEnchantments,
    attacks: geared.attacks,
  });
  const gearedPlan = assessCombat(self, [gearedSighting]);
  assert.ok(gearedPlan.ttk > barePlan.ttk, '装备护甲与保护附魔必须提高击杀时间');
  assert.ok(gearedPlan.ttd < barePlan.ttd, '怪物武器属性与攻击方附魔必须提高来袭伤害');

  // 重锤/三叉戟上下文进入战斗自身档案。
  const smashSelf = readCombatSelf({
    health: 20,
    heldItem: { name: 'mace' },
    armorItems: [],
    weaponContext: { fallDistance: 4 },
    registry,
  });
  assert.equal(smashSelf.weapon?.attackDamage, 20);
  assert.ok(
    smashSelf.weapon!.attackDamage >
      readCombatSelf({ health: 20, heldItem: { name: 'mace' }, armorItems: [] }).weapon!.attackDamage,
  );
  assert.ok(
    combatPower(smashSelf) > combatPower(readCombatSelf({ health: 20, heldItem: { name: 'mace' }, armorItems: [] })),
  );
  const thrownSelf = readCombatSelf({
    health: 20,
    heldItem: { name: 'trident' },
    armorItems: [],
    weaponContext: { thrown: true },
    registry,
  });
  assert.equal(thrownSelf.weapon?.attackDamage, 8);
});

test('物品属性只读 1.21.4 组件协议；装备只认实体 equipment 数组', () => {
  // 顶层旧 attribute_modifiers 不是组件协议形态：不生效，回退原版物品默认值。
  const legacyTopLevel = { name: 'diamond_sword', count: 1, attribute_modifiers: weaponAttributes(99, 9) };
  assert.deepEqual(readWeaponProfile(legacyTopLevel, registry), {
    attackDamage: 7,
    attackSpeed: 1.6,
    enchantments: {},
  });

  // 对象槽位/空 equipment 不是真实装备观测：按装备未知返回 null。
  assert.equal(readMobEquipmentEffects({ equipment: [] }, registry), null);
  assert.equal(
    readMobEquipmentEffects(
      { equipment: { mainHand: { name: 'iron_sword' }, chest: { name: 'diamond_chestplate' } } },
      registry,
    ),
    null,
  );
  // 1.21.4 六槽装备数组：0 主手、1 副手、2 靴、3 腿、4 胸、5 头；副手物品不计入护甲槽。
  const real = readMobEquipmentEffects(
    {
      equipment: [
        { name: 'iron_sword' },
        { name: 'diamond_chestplate' },
        null,
        null,
        { name: 'diamond_chestplate' },
        null,
      ],
    },
    registry,
  );
  assert.ok(real != null);
  assert.equal(real.weapon?.attackDamage, 6);
  assert.equal(real.armor.armor, 8, '只累计护甲槽（2..6），副手槽不贡献护甲');
  assert.equal(real.armor.armorToughness, 2);
});

test('显式移除物品组件时不回退到默认属性', () => {
  const removedSword = {
    name: 'diamond_sword',
    count: 1,
    components: [],
    removedComponents: [{ type: 'attribute_modifiers' }],
  };
  assert.deepEqual(readWeaponProfile(removedSword, registry), {
    attackDamage: 1,
    attackSpeed: 4,
    enchantments: {},
  });

  // 显式空组件同样覆盖默认物品修饰；只有组件缺失时才回退原版物品默认数据。
  const emptySword = componentItem('diamond_sword', { attributes: [] });
  assert.deepEqual(readWeaponProfile(emptySword, registry), {
    attackDamage: 1,
    attackSpeed: 4,
    enchantments: {},
  });
  assert.deepEqual(readWeaponProfile({ name: 'diamond_sword' }, registry), {
    attackDamage: 7,
    attackSpeed: 1.6,
    enchantments: {},
  });
  const damageOnlySword = componentItem('diamond_sword', {
    attributes: [modifier(2, 6, 'main_hand', 'minecraft:base_attack_damage')],
  });
  assert.deepEqual(readWeaponProfile(damageOnlySword, registry), {
    attackDamage: 7,
    attackSpeed: 4,
    enchantments: {},
  });

  const removedChest = {
    name: 'diamond_chestplate',
    count: 1,
    components: [],
    removedComponents: [{ type: 'attribute_modifiers' }],
  };
  assert.deepEqual(readArmorProfile([removedChest], registry), { armor: 0, armorToughness: 0, enchantments: {} });
  const emptyChest = componentItem('diamond_chestplate', { attributes: [] });
  assert.deepEqual(readArmorProfile([emptyChest], registry), { armor: 0, armorToughness: 0, enchantments: {} });

  // 移除 enchantments 组件时即使对象带旧 enchants 字段也不回退。
  const removedEnchants = {
    name: 'diamond_sword',
    count: 1,
    components: [],
    removedComponents: [{ type: 'enchantments' }],
    enchants: [{ name: 'sharpness', lvl: 5 }],
  };
  assert.deepEqual(readWeaponProfile(removedEnchants, registry), {
    attackDamage: 7,
    attackSpeed: 1.6,
    enchantments: {},
  });

  // 物品读取层：移除组件不返回 stale 组件数据，也不走旧 getter/NBT 回退。
  assert.equal(readItemComponent(removedSword, 'attribute_modifiers'), null);
  assert.equal(
    readItemIdentity({
      name: 'dirt',
      count: 1,
      components: [],
      removedComponents: [{ type: 'custom_name' }],
      customName: 'Legacy',
    })?.customName,
    undefined,
  );
  assert.deepEqual(
    readItemDetails(
      {
        name: 'diamond_sword',
        count: 1,
        components: [],
        removedComponents: [{ type: 'lore' }],
        customLore: ['legacy'],
      },
      registry,
    ),
    [],
  );
});

test('远程武器装备与附魔：武器类别筛选模式，Power/Quick Charge 按 1.21.4 数据生效', () => {
  const powerBow = componentItem('bow', null, [enchantmentComponent({ power: 5 })]);
  const expectedIntervals: Record<string, number> = { skeleton: 3, stray: 3, bogged: 4.5, illusioner: 2 };
  for (const name of ['skeleton', 'stray', 'bogged', 'illusioner']) {
    const stats = mobCombatStats(name, { equipment: [powerBow] }, registry);
    assert.deepEqual(
      stats.attacks.map((mode) => mode.attack),
      ['arrow'],
      `${name} 持弓时只有箭模式（弓模式替换近战）`,
    );
    assert.equal(stats.attacks[0]!.damage, 7, 'Power V：1 + 0.5×4 = +3 直接箭伤害');
    assert.equal(stats.attacks[0]!.intervalSec, expectedIntervals[name]);
    assert.equal(stats.damage, 7, '主攻击视图同步为箭模式');
    assert.equal(stats.ranged, true);
  }
  const power1Bow = componentItem('bow', null, [enchantmentComponent({ power: 1 })]);
  assert.equal(mobCombatStats('skeleton', { equipment: [power1Bow] }, registry).damage, 5, 'Power I = +1');
  const plainBow = mobCombatStats('skeleton', { equipment: [{ name: 'bow' }] }, registry);
  assert.deepEqual(
    plainBow.attacks.map((mode) => mode.attack),
    ['arrow'],
  );
  assert.equal(plainBow.damage, 4);

  // 凋灵骷髅持弓改射火焰箭，近战模式随弓模式切换移除。
  const witherBow = mobCombatStats('wither_skeleton', { equipment: [powerBow] }, registry);
  assert.deepEqual(
    witherBow.attacks.map((mode) => mode.attack),
    ['arrow'],
  );
  assert.equal(witherBow.damage, 7);
  assert.equal(witherBow.attacks[0]!.damageType, 'arrow');

  // 骷髅持近战武器：无弓不射箭，近战吃武器属性修饰（基础 2 + 铁剑 +5 = 7）。
  const skeletonSword = mobCombatStats('skeleton', { equipment: [{ name: 'iron_sword' }] }, registry);
  assert.deepEqual(
    skeletonSword.attacks.map((mode) => mode.attack),
    ['melee'],
  );
  assert.equal(skeletonSword.damage, 7);
  assert.equal(skeletonSword.ranged, false);

  // 装备观测到护甲但主手为空：按空手处理（骷髅只剩近战 2；猪灵只剩空手近战 5）。
  const emptySkeleton = mobCombatStats(
    'skeleton',
    { equipment: [null, null, null, null, { name: 'diamond_chestplate' }, null] },
    registry,
  );
  assert.deepEqual(
    emptySkeleton.attacks.map((mode) => mode.attack),
    ['melee'],
  );
  assert.equal(emptySkeleton.damage, 2);
  const emptyPiglin = mobCombatStats(
    'piglin',
    { equipment: [null, null, null, null, { name: 'golden_chestplate' }, null] },
    registry,
  );
  assert.deepEqual(
    emptyPiglin.attacks.map((mode) => mode.attack),
    ['melee'],
  );
  assert.equal(emptyPiglin.damage, 5, '空手猪灵没有金剑修饰：基础 5');

  // 弩：Quick Charge III → 25t 蓄力降为 floor((1.25−0.75)×20)=10t（省 0.75s）；
  // 周期 2.825−0.75=2.075s。持弩猪灵不近战（原版 MeleeAttack 检查可发射弹射武器）。
  const quick3Crossbow = componentItem('crossbow', null, [enchantmentComponent({ quick_charge: 3 })]);
  const piglinCrossbow = mobCombatStats('piglin', { equipment: [quick3Crossbow] }, registry);
  assert.deepEqual(
    piglinCrossbow.attacks.map((mode) => mode.attack),
    ['crossbow'],
  );
  assert.equal(piglinCrossbow.damage, 4);
  assert.equal(piglinCrossbow.intervalSec, 2.075);
  assert.equal(piglinCrossbow.ranged, true);
  const quick1Crossbow = componentItem('crossbow', null, [enchantmentComponent({ quick_charge: 1 })]);
  assert.equal(mobCombatStats('piglin', { equipment: [quick1Crossbow] }, registry).intervalSec, 2.575);
  const plainCrossbow = mobCombatStats('piglin', { equipment: [{ name: 'crossbow' }] }, registry);
  assert.deepEqual(
    plainCrossbow.attacks.map((mode) => mode.attack),
    ['crossbow'],
  );
  assert.equal(plainCrossbow.intervalSec, 2.825);

  // 猪灵持金剑/近战武器：弩模式移除，近战 5+3=8；未知主手物品保守保留档案两模式。
  const piglinSword = mobCombatStats('piglin', { equipment: [{ name: 'golden_sword' }] }, registry);
  assert.deepEqual(
    piglinSword.attacks.map((mode) => mode.attack),
    ['melee'],
  );
  assert.equal(piglinSword.damage, 8);
  assert.equal(piglinSword.ranged, false);
  const piglinUnknown = mobCombatStats('piglin', { equipment: [{ name: 'mystery_item' }] }, registry);
  assert.deepEqual(
    piglinUnknown.attacks.map((mode) => mode.attack),
    ['crossbow', 'melee'],
  );
  assert.equal(piglinUnknown.attacks.find((mode) => mode.attack === 'melee')?.damage, 8);

  // 淹没持三叉戟：投掷模式保留且近战吃三叉戟修饰（3+8=11）；空手时只剩近战 3。
  const drownedTrident = mobCombatStats('drowned', { equipment: [{ name: 'trident' }] }, registry);
  assert.deepEqual(
    drownedTrident.attacks.map((mode) => mode.attack),
    ['melee', 'trident_throw'],
  );
  assert.equal(drownedTrident.attacks.find((mode) => mode.attack === 'melee')?.damage, 11);
  assert.equal(drownedTrident.attacks.find((mode) => mode.attack === 'trident_throw')?.damage, 8);
  const drownedEmpty = mobCombatStats(
    'drowned',
    { equipment: [null, null, null, null, { name: 'leather_chestplate' }, null] },
    registry,
  );
  assert.deepEqual(
    drownedEmpty.attacks.map((mode) => mode.attack),
    ['melee'],
  );
  assert.equal(drownedEmpty.damage, 3);

  // 装备解析暴露主手类别与远程附魔（弓/弩没有近战档案也能读到附魔）。
  const effects = readMobEquipmentEffects({ equipment: [powerBow] }, registry);
  assert.equal(effects?.heldKind, 'bow');
  assert.equal(effects?.weapon, null);
  assert.deepEqual(effects?.heldEnchantments, { power: 5 });
  assert.equal(effects?.weaponAttackDamageModifier, 0);
  const unknownEffects = readMobEquipmentEffects({ equipment: [{ name: 'mystery_item' }] }, registry);
  assert.equal(unknownEffects?.heldKind, 'unknown');
  assert.equal(unknownEffects?.weaponAttackDamageModifier, null);
});

test('守卫者受击反伤与史莱姆/岩浆怪体型进入战斗模型', () => {
  const guardian = mobCombatStats('guardian');
  const thorns = guardian.attacks.find((mode) => mode.attack === 'thorns');
  assert.ok(thorns != null);
  assert.equal(thorns.damage, 2);
  assert.equal(thorns.intervalSec, 0.5);
  assert.equal(thorns.damageType, 'thorns');
  assert.deepEqual(damageTypeTraits('thorns'), {
    kinds: ['generic'],
    bypassesArmor: false,
    bypassesEnchantments: false,
  });
  assert.equal(guardian.damage, 1, '主攻击仍是光束');
  const moving = mobCombatStats('guardian', {
    metadata: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, true],
  });
  assert.equal(
    moving.attacks.some((mode) => mode.attack === 'thorns'),
    false,
    '移动中尖刺收起不反伤',
  );
  const elder = mobCombatStats('elder_guardian');
  assert.ok(elder.attacks.some((mode) => mode.attack === 'thorns'));

  const self = { health: 20, weapon: null, armor: bareArmor };
  const elderSighting = statsSighting('elder_guardian');
  assert.ok(Math.abs(assessCombat(self, [elderSighting]).ttd - 20 / 4) < 1e-9, '反伤 2/0.5s 主导来袭 DPS');
  const movingElder = statsSighting('elder_guardian', {
    attacks: mobileAttacks('elder_guardian'),
  });
  assert.ok(Math.abs(assessCombat(self, [movingElder]).ttd - 20 / (3 / 3.5)) < 1e-9, '移动中只剩光束');
  function mobileAttacks(name: string): MobSighting['attacks'] {
    return mobCombatStats(name, {
      metadata: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, true],
    }).attacks;
  }

  const slime4 = mobCombatStats('slime', { metadata: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 4] });
  assert.equal(slime4.hp, 16, 'size² 生命');
  assert.equal(slime4.damage, 4, 'size 伤害');
  assert.equal(slime4.armor, 0);
  const slime1 = mobCombatStats('slime', { metadata: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1] });
  assert.equal(slime1.hp, 1);
  assert.equal(slime1.damage, 0, 'tiny slime（size≤1）不造成伤害');
  const magma4 = mobCombatStats('magma_cube', { metadata: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 4] });
  assert.equal(magma4.hp, 16);
  assert.equal(magma4.damage, 6, '岩浆怪伤害 = size + 2');
  assert.equal(magma4.armor, 12, '岩浆怪护甲 3×size');
  const magma1 = mobCombatStats('magma_cube', { metadata: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1] });
  assert.equal(magma1.damage, 3, 'size 1 岩浆怪仍造成 1 + 2 伤害');
  const slimeFallback = mobCombatStats('slime');
  assert.equal(slimeFallback.known, false, '体型读不到标为未知，不按典型值假装已知');
  assert.equal(slimeFallback.hp, 20, '未知时保留非零占位值（不按零威胁）');
  assert.equal(slimeFallback.damage, 2);
  const magmaInvalid = mobCombatStats('magma_cube', {
    metadata: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  });
  assert.equal(magmaInvalid.known, false);
  assert.equal(magmaInvalid.hp, 20);
  assert.equal(magmaInvalid.damage, 2);
  assert.equal(magmaInvalid.armor, 0);
});

test('战斗评估按全部适用攻击方式取最大有效 DPS', () => {
  const selfWith = (armor: ArmorCombatProfile = bareArmor): CombatSelf => ({ health: 20, weapon: null, armor });
  const statsOf = (name: string): MobSighting => statsSighting(name);

  // 监守者近战 30/0.9s 主导来袭威胁；音波 10/5s 绕过单独验证。
  const warden = statsOf('warden');
  assert.ok(Math.abs(assessCombat(selfWith(), [warden]).ttd - 20 / (30 / 0.9)) < 1e-9);
  const armoredProt: ArmorCombatProfile = { armor: 20, armorToughness: 8, enchantments: { protection: 4 } };
  const meleeDps = damageAfterArmor(30, armoredProt, undefined, 'mob_attack') / 0.9;
  const sonicDps = damageAfterArmor(10, armoredProt, undefined, 'sonic_boom') / 5;
  assert.equal(damageAfterArmor(10, armoredProt, undefined, 'sonic_boom'), 10, '音波绕过护甲与保护附魔');
  assert.ok(damageAfterArmor(30, armoredProt, undefined, 'mob_attack') < 30, '近战被护甲与保护附魔减伤');
  assert.ok(meleeDps > sonicDps, '满甲保护下仍由近战主导');
  assert.ok(Math.abs(assessCombat(selfWith(armoredProt), [warden]).ttd - 20 / meleeDps) < 1e-9);

  // 猪灵近战 8/1s 强于弩 4/2.825s；烈焰人近战 6/1s 强于火焰弹 5/2.9667s；淹没三叉戟 8/2s 强于近战 3/1s。
  assert.ok(Math.abs(assessCombat(selfWith(), [statsOf('piglin')]).ttd - 20 / 8) < 1e-9);
  assert.ok(Math.abs(assessCombat(selfWith(), [statsOf('blaze')]).ttd - 20 / 6) < 1e-9);
  assert.ok(Math.abs(assessCombat(selfWith(), [statsOf('drowned')]).ttd - 20 / 4) < 1e-9);
  // 火焰弹双标签（fire + projectile）在逐模式减伤中仍按 DAMAGE_TYPE_TRAITS 生效。
  assert.equal(
    damageAfterArmor(10, enchantedArmor({ fire_protection: 4, projectile_protection: 4 }), undefined, 'fireball'),
    3.6,
  );
  // 骷髅默认弓模式与无弓近战模式都在档案里；近战 2/1s 主导全模式评估，箭的 projectile 标签单独验证。
  const skeleton = statsOf('skeleton');
  assert.ok(Math.abs(assessCombat(selfWith(), [skeleton]).ttd - 20 / 2) < 1e-9);
  assert.equal(damageTypeTraits(skeleton.attacks![0]!.damageType)?.kinds[0], 'projectile');
});

test('凋灵骷髅头撞方块爆炸模式参与防爆保护与战斗评估', () => {
  const wither = mobCombatStats('wither');
  assert.equal(wither.damage, 8);
  assert.equal(wither.intervalSec, 2);
  const explosion = wither.attacks.find((attack) => attack.attack === 'wither_skull_explosion');
  assert.ok(explosion != null);
  assert.equal(explosion.damage, 15);
  assert.equal(explosion.intervalSec, 2);
  assert.equal(explosion.damageType, 'explosion');
  assert.deepEqual(damageTypeTraits(explosion.damageType)?.kinds, ['explosion']);

  const witherSighting = statsSighting('wither');
  const selfWith = (armor: ArmorCombatProfile): CombatSelf => ({ health: 20, weapon: null, armor });
  const bare = assessCombat(selfWith(bareArmor), [witherSighting]);
  assert.ok(Math.abs(bare.ttd - 20 / (15 / 2)) < 1e-9, '爆炸 15/2s 强于直击 8/2s');
  const blast = assessCombat(selfWith({ armor: 0, armorToughness: 0, enchantments: { blast_protection: 4 } }), [
    witherSighting,
  ]);
  assert.ok(Math.abs(blast.ttd - 20 / ((15 * (1 - 8 / 25)) / 2)) < 1e-9, '防爆保护降低爆炸模式');
  assert.ok(blast.ttd > bare.ttd);
  const projectile = assessCombat(
    selfWith({ armor: 0, armorToughness: 0, enchantments: { projectile_protection: 4 } }),
    [witherSighting],
  );
  assert.equal(projectile.ttd, bare.ttd, '射弹保护只降直击，爆炸仍主导');
});
