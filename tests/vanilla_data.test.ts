import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import type { DamageTypeId } from '../src/body/vanilla_data.ts';
import {
  vanillaMobData,
  vanillaItemData,
  readEntityAttribute,
  VANILLA_MOB_DATA,
  VANILLA_MOB_ATTACKS,
  DAMAGE_TYPE_TRAITS,
  damageTypeTraits,
} from '../src/body/vanilla_data.ts';

// 类型检查防止 DamageTypeId 回流成 string 或重新纳入未使用的伤害类型。
// @ts-expect-error 未使用的 player_attack 不在伤害类型真源中
const deadDamageType: DamageTypeId = 'player_attack';
void deadDamageType;

const require = createRequire(import.meta.url);
const mcData = require('minecraft-data')('1.21.4');

test('mob follow ranges and behavioral categories', () => {
  assert.equal(vanillaMobData('zombie')?.followRange, 35);
  assert.equal(vanillaMobData('skeleton')?.followRange, 16);
  assert.equal(vanillaMobData('enderman')?.followRange, 64);
  assert.equal(vanillaMobData('enderman')?.category, 'neutral');
  assert.equal(vanillaMobData('breeze')?.category, 'hostile');
  assert.equal(vanillaMobData('creaking')?.category, 'hostile');
  assert.equal(vanillaMobData('cow')?.category, 'food');
  assert.equal(vanillaMobData('goat')?.category, 'passive');
  assert.equal(vanillaMobData('piglin')?.category, 'neutral');
  assert.equal(vanillaMobData('zombified_piglin')?.category, 'neutral');
});

test('mob eye heights match vanilla EntityDimensions', () => {
  // Explicit .eyeHeight(x) overrides baked into the jar's EntityType registrations.
  assert.equal(vanillaMobData('zombie')?.eyeHeight, 1.74);
  assert.equal(vanillaMobData('skeleton')?.eyeHeight, 1.74);
  assert.equal(vanillaMobData('enderman')?.eyeHeight, 2.55);
  assert.equal(vanillaMobData('cow')?.eyeHeight, 1.3);
  // No explicit override -> default defaultEyeHeight(height) = height * 0.85 (creeper height 1.7).
  assert.equal(vanillaMobData('creeper')?.eyeHeight, 1.445);
  assert.equal(vanillaMobData('blaze')?.eyeHeight, 1.53);
  assert.equal(vanillaMobData('warden')?.eyeHeight, 2.465);
  // Every mob resolves an eye height; none left null.
  for (const [name, data] of Object.entries(VANILLA_MOB_DATA)) {
    assert.ok(data.eyeHeight != null, `VANILLA_MOB_DATA missing eyeHeight: ${name}`);
  }
});

test('every mob resolves followRange/maxHealth/armor/armorToughness via the attribute chain', () => {
  // AttributeSupplier inheritance (Mob -> Animal -> per-mob) must fill these for all 83 mobs;
  // regression guard for the mobs whose chains previously stopped at their own supplier.
  for (const [name, data] of Object.entries(VANILLA_MOB_DATA)) {
    assert.ok(data.followRange != null, `missing followRange: ${name}`);
    assert.ok(data.maxHealth != null, `missing maxHealth: ${name}`);
    assert.ok(data.armor != null, `missing armor: ${name}`);
    assert.ok(data.armorToughness != null, `missing armorToughness: ${name}`);
  }
});

test('inherited horse/squid attribute chains fill previously-null values', () => {
  // camel: own maxHealth 32 overrides the AbstractHorse base; gains followRange/armor from the chain.
  assert.equal(vanillaMobData('camel')?.followRange, 16);
  assert.equal(vanillaMobData('camel')?.maxHealth, 32);
  assert.equal(vanillaMobData('camel')?.armor, 0);
  assert.equal(vanillaMobData('camel')?.armorToughness, 0);
  // donkey/mule/llama/trader_llama inherit the AbstractHorse base (maxHealth 53).
  for (const name of ['donkey', 'mule', 'llama', 'trader_llama']) {
    assert.equal(vanillaMobData(name)?.followRange, 16, name);
    assert.equal(vanillaMobData(name)?.maxHealth, 53, name);
    assert.equal(vanillaMobData(name)?.armor, 0, name);
    assert.equal(vanillaMobData(name)?.armorToughness, 0, name);
  }
  // glow_squid inherits the Squid base (maxHealth 10).
  assert.equal(vanillaMobData('glow_squid')?.followRange, 16);
  assert.equal(vanillaMobData('glow_squid')?.maxHealth, 10);
  assert.equal(vanillaMobData('glow_squid')?.armor, 0);
  assert.equal(vanillaMobData('glow_squid')?.armorToughness, 0);
  // skeleton_horse/zombie_horse: own maxHealth 15 overrides the base; gain followRange/armor.
  for (const name of ['skeleton_horse', 'zombie_horse']) {
    assert.equal(vanillaMobData(name)?.followRange, 16, name);
    assert.equal(vanillaMobData(name)?.maxHealth, 15, name);
    assert.equal(vanillaMobData(name)?.armor, 0, name);
    assert.equal(vanillaMobData(name)?.armorToughness, 0, name);
  }
});

test('all minecraft-data 1.21.4 Hostile mobs (hostile/mob types) are present', () => {
  const hostileNames = Object.values(mcData.entities)
    .filter((e: any) => e.category === 'Hostile mobs' && (e.type === 'hostile' || e.type === 'mob'))
    .map((e: any) => e.name as string);
  assert.ok(hostileNames.length > 0, 'expected minecraft-data to expose hostile mobs');
  for (const name of hostileNames) {
    assert.ok(VANILLA_MOB_DATA[name] != null, `VANILLA_MOB_DATA missing hostile mob: ${name}`);
  }
});

test('item combat and armor values', () => {
  assert.equal(vanillaItemData('diamond_sword')?.attackDamage, 7);
  assert.equal(vanillaItemData('diamond_sword')?.attackSpeed, 1.6);
  assert.equal(vanillaItemData('netherite_chestplate')?.armor, 8);
  assert.equal(vanillaItemData('netherite_chestplate')?.armorToughness, 3);
  // Vanilla values confirmed against the jar (not anomalies): diamond chestplate is armor 8 /
  // toughness 2; turtle shell (helmet slot) is armor 2 / toughness 0.
  assert.equal(vanillaItemData('diamond_chestplate')?.armor, 8);
  assert.equal(vanillaItemData('diamond_chestplate')?.armorToughness, 2);
  assert.equal(vanillaItemData('turtle_helmet')?.armor, 2);
  assert.equal(vanillaItemData('turtle_helmet')?.armorToughness, 0);
  // 攻击速度取规范十进制值，不带 float 运算噪声（1.2000000000000002 等）。
  assert.equal(vanillaItemData('diamond_pickaxe')?.attackSpeed, 1.2);
  assert.equal(vanillaItemData('iron_axe')?.attackSpeed, 0.9);
  assert.equal(vanillaItemData('stone_axe')?.attackSpeed, 0.8);
  assert.equal(vanillaItemData('wooden_axe')?.attackSpeed, 0.8);
});

test('readEntityAttribute normalizes keys and applies modifiers in vanilla order', () => {
  assert.equal(
    readEntityAttribute(
      { attributes: { 'minecraft:follow_range': { value: 32, modifiers: [{ amount: 8, operation: 0 }] } } },
      'follow_range',
    ),
    40,
  );
  assert.equal(
    Math.abs(
      readEntityAttribute(
        {
          attributes: {
            'minecraft:follow_range': {
              value: 10,
              modifiers: [
                { amount: 2, operation: 0 },
                { amount: 0.5, operation: 1 },
                { amount: 0.2, operation: 2 },
              ],
            },
          },
        },
        'follow_range',
      )! - 21.6,
    ) < 1e-9,
    true,
    'add → multiply_base → multiply_total：(10+2)×1.5×1.2=21.6',
  );
  assert.equal(readEntityAttribute({ attributes: { 'generic:armor': { value: 10 } } }, 'armor'), 10);
  assert.equal(readEntityAttribute({}, 'follow_range'), null);
});

test('伤害来源唯一真源：攻击档案只保留 damageType，不再有 damageKind 镜像字段', () => {
  for (const [name, attack] of Object.entries(VANILLA_MOB_ATTACKS)) {
    assert.equal('damageKind' in attack, false, `${name} 主攻击仍有 damageKind`);
    assert.equal('damageKinds' in attack, false, `${name} 仍有多值 damageKinds`);
    for (const mode of attack.attacks) {
      assert.equal(typeof mode.damageType, 'string', `${name} 攻击缺少 damageType`);
      assert.equal('damageKind' in mode, false, `${name} 攻击模式仍有 damageKind`);
    }
  }
  for (const [name, data] of Object.entries(VANILLA_MOB_DATA)) {
    assert.equal('damageKind' in data, false, `${name} 默认数据仍有 damageKind`);
  }
});

test('readEntityAttribute normalizes camelCase and snake_case attribute spellings', () => {
  // Legacy camelCase key spellings resolve through snake_case queries (and vice versa).
  assert.equal(readEntityAttribute({ attributes: { 'generic.followRange': { value: 32 } } }, 'follow_range'), 32);
  assert.equal(readEntityAttribute({ attributes: { maxHealth: { value: 20 } } }, 'max_health'), 20);
  assert.equal(readEntityAttribute({ attributes: { 'minecraft:attackDamage': { value: 7 } } }, 'attack_damage'), 7);
  assert.equal(readEntityAttribute({ attributes: { follow_range: { value: 16 } } }, 'followRange'), 16);
  // Modifiers still apply on top of a camelCase base.
  assert.equal(
    readEntityAttribute(
      { attributes: { 'generic.armorToughness': { value: 2, modifiers: [{ amount: 1, operation: 0 }] } } },
      'armor_toughness',
    ),
    3,
  );
});

test('全部已知敌对生物都有原版攻击档案', () => {
  const hostileNames = Object.entries(VANILLA_MOB_DATA)
    .filter(([, data]) => data.category === 'hostile')
    .map(([name]) => name);
  assert.ok(hostileNames.length > 0);
  for (const name of hostileNames) {
    const attack = VANILLA_MOB_ATTACKS[name];
    assert.ok(attack != null, `missing attack profile: ${name}`);
    assert.ok(Number.isFinite(attack.damage) && attack.damage > 0, name);
    assert.ok(Number.isFinite(attack.intervalSec) && attack.intervalSec > 0, name);
    assert.ok(attack.attacks.length > 0, name);
    assert.equal(attack.attacks[0]!.attack, attack.attack, name);
    assert.equal(attack.attacks[0]!.damage, attack.damage, name);
    assert.equal(attack.attacks[0]!.intervalSec, attack.intervalSec, name);
    assert.equal(attack.attacks[0]!.damageType, attack.damageType, name);
    assert.equal(attack.armor, VANILLA_MOB_DATA[name]!.armor, name);
    assert.equal(attack.armorToughness, VANILLA_MOB_DATA[name]!.armorToughness, name);
    for (const mode of attack.attacks) {
      assert.ok(damageTypeTraits(mode.damageType) != null, `${name}:${mode.attack}`);
      assert.ok(mode.intervalSec > 0, `${name}:${mode.attack}`);
    }
  }

  // 代表项数值/来源按 1.21.4 jar 机制核对；伤害来源只由 damageType + DAMAGE_TYPE_TRAITS 推导。
  const skeleton = VANILLA_MOB_ATTACKS.skeleton!;
  assert.equal(skeleton.attack, 'arrow');
  assert.equal(skeleton.damageType, 'arrow');
  assert.deepEqual(damageTypeTraits(skeleton.damageType)?.kinds, ['projectile']);
  assert.equal(skeleton.ranged, true);
  assert.equal(skeleton.damage, 4);
  assert.equal(skeleton.intervalSec, 3);
  assert.ok(skeleton.attacks.some((mode) => mode.attack === 'melee' && mode.damageType === 'mob_attack'));

  const blaze = VANILLA_MOB_ATTACKS.blaze!;
  assert.equal(blaze.attack, 'fireball');
  assert.equal(blaze.damageType, 'fireball');
  assert.deepEqual(damageTypeTraits(blaze.damageType)?.kinds, ['fire', 'projectile']);
  assert.equal(blaze.damage, 5);
  assert.ok(Math.abs(blaze.intervalSec - 178 / 60) < 1e-6);
  assert.equal(blaze.ranged, true);
  assert.equal(blaze.special, true);
  assert.ok(blaze.attacks.some((mode) => mode.attack === 'melee' && mode.damage === 6));

  const ghast = VANILLA_MOB_ATTACKS.ghast!;
  assert.equal(ghast.damageType, 'explosion');
  assert.deepEqual(damageTypeTraits(ghast.damageType)?.kinds, ['explosion']);
  assert.equal(ghast.damage, 15);
  assert.equal(ghast.intervalSec, 3);
  assert.equal('explosive' in ghast, false, '爆炸来源只由 damageType + DAMAGE_TYPE_TRAITS 表达');
  assert.equal(ghast.special, true);
  assert.ok(
    ghast.attacks.some(
      (mode) => mode.attack === 'fireball_direct' && mode.damage === 6 && mode.damageType === 'fireball',
    ),
  );

  const wither = VANILLA_MOB_ATTACKS.wither!;
  assert.equal(wither.damageType, 'wither_skull');
  assert.deepEqual(damageTypeTraits(wither.damageType)?.kinds, ['projectile']);
  assert.equal(wither.damage, 8);
  assert.equal(wither.intervalSec, 2);
  assert.equal(wither.ranged, true);
  const witherExplosion = wither.attacks.find((mode) => mode.attack === 'wither_skull_explosion');
  assert.ok(witherExplosion != null, '凋灵骷髅头撞方块爆炸档案缺失');
  assert.equal(witherExplosion.damage, 15);
  assert.equal(witherExplosion.intervalSec, 2);
  assert.equal(witherExplosion.damageType, 'explosion');
  assert.deepEqual(damageTypeTraits(witherExplosion.damageType)?.kinds, ['explosion']);

  const warden = VANILLA_MOB_ATTACKS.warden!;
  assert.equal(warden.attack, 'sonic_boom');
  assert.equal(warden.damageType, 'sonic_boom');
  assert.equal(warden.damage, 10);
  assert.equal(warden.intervalSec, 5);
  assert.deepEqual(damageTypeTraits(warden.damageType), {
    kinds: ['generic'],
    bypassesArmor: true,
    bypassesEnchantments: true,
  });
  assert.equal(warden.ranged, true);
  assert.equal(warden.special, true);
  assert.ok(warden.attacks.some((mode) => mode.attack === 'melee' && mode.damage === 30));

  const piglin = VANILLA_MOB_ATTACKS.piglin!;
  assert.equal(piglin.attack, 'crossbow');
  assert.equal(piglin.damageType, 'arrow');
  assert.deepEqual(damageTypeTraits(piglin.damageType)?.kinds, ['projectile']);
  assert.equal(piglin.damage, 4);
  assert.equal(piglin.ranged, true);
  assert.ok(
    piglin.attacks.some((mode) => mode.attack === 'melee' && mode.damage === 8 && mode.damageType === 'mob_attack'),
  );

  const drowned = VANILLA_MOB_ATTACKS.drowned!;
  assert.equal(drowned.damageType, 'mob_attack');
  assert.ok(
    drowned.attacks.some(
      (mode) =>
        mode.attack === 'trident_throw' && mode.damage === 8 && mode.intervalSec === 2 && mode.damageType === 'trident',
    ),
  );

  const evoker = VANILLA_MOB_ATTACKS.evoker!;
  assert.equal(evoker.damage, 6);
  assert.equal(evoker.damageType, 'indirect_magic');
  assert.equal(damageTypeTraits(evoker.damageType)?.bypassesArmor, true);
  assert.equal(damageTypeTraits(evoker.damageType)?.bypassesEnchantments, false);
  assert.equal(evoker.intervalSec, 5);

  const witch = VANILLA_MOB_ATTACKS.witch!;
  assert.equal(witch.damage, 6);
  assert.equal(witch.damageType, 'indirect_magic');
  assert.equal(damageTypeTraits(witch.damageType)?.bypassesArmor, true);
  assert.equal(witch.intervalSec, 3);

  const guardian = VANILLA_MOB_ATTACKS.guardian!;
  assert.equal(guardian.damage, 1);
  assert.equal(guardian.intervalSec, 4.5);
  assert.equal(damageTypeTraits(guardian.damageType)?.bypassesArmor, true);
  assert.equal(VANILLA_MOB_ATTACKS.elder_guardian!.damage, 3);
  assert.equal(VANILLA_MOB_ATTACKS.elder_guardian!.intervalSec, 3.5);
  for (const name of ['guardian', 'elder_guardian'] as const) {
    const thorns = VANILLA_MOB_ATTACKS[name]!.attacks.find((mode) => mode.attack === 'thorns');
    assert.ok(thorns != null, `${name} 受击反伤入档`);
    assert.equal(thorns.damage, 2);
    assert.equal(thorns.damageType, 'thorns');
  }
  // 远程模式声明所需武器类别（装备可读时据此筛选模式）。
  assert.equal(VANILLA_MOB_ATTACKS.skeleton!.attacks.find((mode) => mode.attack === 'arrow')?.weapon, 'bow');
  assert.equal(VANILLA_MOB_ATTACKS.stray!.attacks.find((mode) => mode.attack === 'arrow')?.weapon, 'bow');
  assert.equal(VANILLA_MOB_ATTACKS.bogged!.attacks.find((mode) => mode.attack === 'arrow')?.weapon, 'bow');
  assert.equal(VANILLA_MOB_ATTACKS.illusioner!.attacks.find((mode) => mode.attack === 'arrow')?.weapon, 'bow');
  assert.equal(VANILLA_MOB_ATTACKS.wither_skeleton!.attacks.find((mode) => mode.attack === 'arrow')?.weapon, 'bow');
  assert.equal(VANILLA_MOB_ATTACKS.piglin!.attacks.find((mode) => mode.attack === 'crossbow')?.weapon, 'crossbow');
  assert.equal(VANILLA_MOB_ATTACKS.pillager!.attacks.find((mode) => mode.attack === 'crossbow')?.weapon, 'crossbow');
  assert.equal(VANILLA_MOB_ATTACKS.drowned!.attacks.find((mode) => mode.attack === 'trident_throw')?.weapon, 'trident');

  const dragon = VANILLA_MOB_ATTACKS.ender_dragon!;
  assert.equal(dragon.damage, 10);
  assert.equal(dragon.intervalSec, 0.5);
  assert.ok(
    dragon.attacks.some(
      (mode) =>
        mode.attack === 'dragon_breath' &&
        mode.damage === 6 &&
        damageTypeTraits(mode.damageType)?.bypassesArmor === true,
    ),
  );

  // 1.21.4 凋灵骷髅：finalizeSpawn 基础 attack_damage 4 + 石剑 +4 = 8，默认近战（持弓才射火焰箭）。
  const witherSkeleton = VANILLA_MOB_ATTACKS.wither_skeleton!;
  assert.equal(witherSkeleton.attack, 'melee');
  assert.equal(witherSkeleton.damageType, 'mob_attack');
  assert.equal(witherSkeleton.damage, 8);
  assert.equal(witherSkeleton.intervalSec, 1);
  assert.equal(vanillaMobData('wither_skeleton')?.attackDamage, 4);

  const creeper = VANILLA_MOB_ATTACKS.creeper!;
  assert.equal(creeper.binaryExplosive, true, '苦力怕式二值爆炸威胁用 binaryExplosive，不与伤害来源混淆');
  assert.equal('explosive' in creeper, false);
  assert.equal(creeper.damageType, 'explosion');
  assert.equal(creeper.damage, 43);

  // 中性生物与会攻击的 horse 类（羊驼唾液）也在档案内。
  for (const name of ['enderman', 'piglin', 'zombified_piglin', 'llama', 'trader_llama']) {
    assert.ok(VANILLA_MOB_ATTACKS[name] != null, name);
  }
  const llama = VANILLA_MOB_ATTACKS.llama!;
  assert.equal(llama.attack, 'spit');
  assert.equal(llama.damage, 1);
  assert.equal(llama.intervalSec, 2);
  assert.equal(llama.damageType, 'thrown');
  assert.deepEqual(damageTypeTraits(llama.damageType)?.kinds, ['projectile']);

  // 伤害类型标签唯一真源：fireball 双标签、sonic_boom 双绕过、fall 绕护甲。
  assert.deepEqual(DAMAGE_TYPE_TRAITS.fireball.kinds, ['fire', 'projectile']);
  assert.deepEqual(DAMAGE_TYPE_TRAITS.sonic_boom, {
    kinds: ['generic'],
    bypassesArmor: true,
    bypassesEnchantments: true,
  });
  assert.equal(DAMAGE_TYPE_TRAITS.fall.bypassesArmor, true);
  assert.deepEqual(DAMAGE_TYPE_TRAITS.thorns, {
    kinds: ['generic'],
    bypassesArmor: false,
    bypassesEnchantments: false,
  });
  // 表只保留实际攻击/摔落/反伤用到的来源；未知 id 返回 null，不猜。
  for (const dead of ['player_attack', 'magic', 'dragon_breath', 'wither', 'mace_smash']) {
    assert.equal(Object.hasOwn(DAMAGE_TYPE_TRAITS, dead), false, `不应保留未使用伤害类型 ${dead}`);
  }
  assert.equal(damageTypeTraits('not_a_damage_type'), null);
});
