/** 落地垫数据表：落点倍率与垫具选择。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { fallDamage, landingMultiplier, selectCushion } from '../src/body/landing.ts';

test('落点倍率：水/蛛网/细雪/甜浆果=0，干草/蜂蜜=0.2，床=0.5', () => {
  for (const name of ['water', 'flowing_water', 'cobweb', 'powder_snow', 'sweet_berry_bush']) {
    assert.equal(landingMultiplier(name), 0, name);
  }
  assert.equal(landingMultiplier('hay_block'), 0.2);
  assert.equal(landingMultiplier('honey_block'), 0.2);
  assert.equal(landingMultiplier('red_bed'), 0.5);
});

test('落点倍率：表里没有的方块是未知（null），不猜 1 当已知', () => {
  assert.equal(landingMultiplier('stone'), null);
  assert.equal(landingMultiplier('oak_leaves'), null);
  assert.equal(landingMultiplier(''), null);
  assert.equal(landingMultiplier(null), null);
});

test('落点倍率：粘液块不潜行才免伤；潜行未知按最坏全额', () => {
  assert.equal(landingMultiplier('slime_block', { sneaking: false }), 0);
  assert.equal(landingMultiplier('slime_block', { sneaking: true }), 1);
  assert.equal(landingMultiplier('slime_block'), 1, '潜行状态未知：不能假设不在潜行');
  assert.equal(landingMultiplier('slime_block', { sneaking: null }), 1);
});

test('落点倍率：脚手架要潜行且至少 2 层，状态/层数未知按最坏全额', () => {
  assert.equal(landingMultiplier('scaffolding', { sneaking: true, height: 2 }), 0);
  assert.equal(landingMultiplier('scaffolding', { sneaking: true, height: 1 }), 1);
  assert.equal(landingMultiplier('scaffolding', { sneaking: true }), 1, '层数未知按 1 层');
  assert.equal(landingMultiplier('scaffolding', { sneaking: true, height: null }), 1);
  assert.equal(landingMultiplier('scaffolding', { sneaking: false, height: 3 }), 1);
  assert.equal(landingMultiplier('scaffolding', { height: 3 }), 1, '潜行未知按最坏');
});

test('摔落伤害：原版 ceil(fallDistance - 3)，3 格整无伤、超过 3 格起至少 1 点', () => {
  assert.equal(fallDamage(0), 0);
  assert.equal(fallDamage(2.5), 0);
  assert.equal(fallDamage(3), 0);
  assert.equal(fallDamage(3.01), 1);
  assert.equal(fallDamage(3.5), 1);
  assert.equal(fallDamage(4), 1);
  assert.equal(fallDamage(4.5), 2);
  assert.equal(fallDamage(10), 7);
});

test('垫具选择：正常落点优先水；下界禁水', () => {
  const normal = { fallDistance: 20, health: 20, landingMultiplier: 1 };
  assert.equal(selectCushion(['water_bucket'], normal)?.item, 'water_bucket');
  assert.equal(selectCushion(['water_bucket'], { ...normal, dimension: 'minecraft:the_nether' }), null);
});

test('垫具选择：没有水时按可靠性选干草/细雪/船/床', () => {
  const normal = { fallDistance: 20, health: 20, landingMultiplier: 1 };
  assert.equal(selectCushion(['hay_block'], normal)?.item, 'hay_block');
  assert.equal(selectCushion(['hay_block', 'powder_snow_bucket'], normal)?.item, 'powder_snow_bucket');
  assert.equal(selectCushion(['oak_boat'], normal)?.item, 'oak_boat');
  assert.equal(selectCushion(['red_bed'], normal)?.item, 'red_bed');
});

test('垫具选择：落点本身已免伤或没物品时不消耗', () => {
  assert.equal(selectCushion(['water_bucket'], { fallDistance: 20, health: 20, landingMultiplier: 0 }), null);
  assert.equal(selectCushion([], { fallDistance: 20, health: 20, landingMultiplier: 1 }), null);
});

test('垫具选择：只要真能减少伤害就尝试，不因伤害小于 3 放弃', () => {
  // 落差 4 格 → 1 点伤害；水桶能降到 0，仍应使用。
  assert.equal(
    selectCushion(['water_bucket'], { fallDistance: 4, health: 20, landingMultiplier: 1 })?.item,
    'water_bucket',
  );
  // 原版 ceil 口径下 3.5 格已造成 1 点伤害，需要垫具。
  assert.equal(
    selectCushion(['water_bucket'], { fallDistance: 3.5, health: 20, landingMultiplier: 1 })?.item,
    'water_bucket',
  );
  // 3 格整不受伤（fallDamage=0）才不尝试。
  assert.equal(selectCushion(['water_bucket'], { fallDistance: 3, health: 20, landingMultiplier: 1 }), null);
});

test('垫具选择：落点与垫具同倍率（无改善）时不消耗，血量未知同样比较', () => {
  const opts = { fallDistance: 20, landingMultiplier: 0.5 };
  assert.equal(selectCushion(['red_bed'], { ...opts, health: 20 }), null);
  assert.equal(selectCushion(['red_bed'], { ...opts, health: null }), null, '血量未知也不能浪费在同伤害垫具上');
  assert.equal(selectCushion(['red_bed'], opts), null, 'health 缺失同样');
  // 落点已是干草（0.2），水桶仍能减少伤害。
  assert.equal(
    selectCushion(['water_bucket'], { fallDistance: 20, health: 20, landingMultiplier: 0.2 })?.item,
    'water_bucket',
  );
  // 落点已是干草，只有干草时不改善。
  assert.equal(selectCushion(['hay_block'], { fallDistance: 20, health: 20, landingMultiplier: 0.2 }), null);
});

test('垫具选择：未知落点倍率不当安全，按最坏全额伤害保守比较', () => {
  // 落点倍率未知：不能认为落点已经免伤；水桶能把最坏伤害降到 0。
  assert.equal(
    selectCushion(['water_bucket'], { fallDistance: 10, health: 20, landingMultiplier: null })?.item,
    'water_bucket',
  );
  assert.equal(
    selectCushion(['water_bucket'], { fallDistance: 10, health: 20 })?.item,
    'water_bucket',
    '缺省 landingMultiplier 同样是未知而非 1 当已知',
  );
  // 落差 4 格、未知落点：1 点基础伤害，床把它减半，仍按减少伤害选择。
  assert.equal(selectCushion(['red_bed'], { fallDistance: 4, health: 20, landingMultiplier: null })?.item, 'red_bed');
});

test('垫具选择：能活的优先于伤害更低的致命项', () => {
  // 落差 30 格 → 27 伤害；干草 5.4 能活，床 13.5 也能活；优先可靠性更高的干草。
  const choice = selectCushion(['hay_block', 'red_bed'], { fallDistance: 30, health: 20, landingMultiplier: 1 });
  assert.equal(choice?.item, 'hay_block');
  // 血量只有 10：床 13.5 致命，干草 5.4 能活。
  const low = selectCushion(['hay_block', 'red_bed'], { fallDistance: 30, health: 10, landingMultiplier: 1 });
  assert.equal(low?.item, 'hay_block');
  // 血量 4：干草/床都致命，但水（若有）能活，优先水。
  const survive = selectCushion(['hay_block', 'water_bucket'], { fallDistance: 30, health: 4, landingMultiplier: 1 });
  assert.equal(survive?.item, 'water_bucket');
});

test('垫具选择：血量未知不套血量捷径，按可靠性与伤害档位选', () => {
  const opts = { fallDistance: 20, landingMultiplier: null };
  // 落点未知按最坏 17 伤害；血量未知时按可靠性选干草。
  assert.equal(selectCushion(['hay_block', 'red_bed'], { ...opts, health: null })?.item, 'hay_block');
  assert.equal(selectCushion(['hay_block', 'red_bed'], opts)?.item, 'hay_block');
});
