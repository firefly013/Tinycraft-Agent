/** 落地垫数据表：落点倍率与垫具选择。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { fallDamage, landingMultiplier, selectCushion } from '../src/body/landing.ts';

test('落点倍率：水/蛛网/细雪/甜浆果=0，干草/蜂蜜=0.2，床=0.5，树叶=1', () => {
  for (const name of ['water', 'flowing_water', 'cobweb', 'powder_snow', 'sweet_berry_bush']) {
    assert.equal(landingMultiplier(name), 0, name);
  }
  assert.equal(landingMultiplier('hay_block'), 0.2);
  assert.equal(landingMultiplier('honey_block'), 0.2);
  assert.equal(landingMultiplier('red_bed'), 0.5);
  assert.equal(landingMultiplier('oak_leaves'), 1);
  assert.equal(landingMultiplier('stone'), 1);
});

test('落点倍率：粘液块潜行按全额；脚手架要潜行且至少 2 层', () => {
  assert.equal(landingMultiplier('slime_block'), 0);
  assert.equal(landingMultiplier('slime_block', { sneaking: true }), 1);
  assert.equal(landingMultiplier('scaffolding', { sneaking: true, height: 2 }), 0);
  assert.equal(landingMultiplier('scaffolding', { sneaking: true, height: 1 }), 1);
  assert.equal(landingMultiplier('scaffolding', { sneaking: false, height: 3 }), 1);
});

test('摔落伤害：3 格内为 0，之后每格 1 点', () => {
  assert.equal(fallDamage(0), 0);
  assert.equal(fallDamage(3), 0);
  assert.equal(fallDamage(10), 7);
});

test('垫具选择：正常落点优先水；下界禁水', () => {
  const normal = { fallDistance: 20, health: 20, landingMultiplier: 1 };
  assert.equal(selectCushion(['water_bucket'], normal)?.item, 'water_bucket');
  assert.equal(selectCushion(['water_bucket'], { ...normal, dimension: 'minecraft:the_nether' }), null);
});

test('垫具选择：没有水时按可靠性选干草/细雪/船', () => {
  const normal = { fallDistance: 20, health: 20, landingMultiplier: 1 };
  assert.equal(selectCushion(['hay_block'], normal)?.item, 'hay_block');
  assert.equal(selectCushion(['hay_block', 'powder_snow_bucket'], normal)?.item, 'powder_snow_bucket');
  assert.equal(selectCushion(['oak_boat'], normal)?.item, 'oak_boat');
  assert.equal(selectCushion(['red_bed'], normal)?.item, 'red_bed');
});

test('垫具选择：落点已经安全/落差小/没物品时不浪费', () => {
  assert.equal(selectCushion(['water_bucket'], { fallDistance: 20, health: 20, landingMultiplier: 0 }), null);
  assert.equal(selectCushion(['water_bucket'], { fallDistance: 4, health: 20, landingMultiplier: 1 }), null);
  assert.equal(selectCushion([], { fallDistance: 20, health: 20, landingMultiplier: 1 }), null);
});

test('垫具选择：能活的优先于伤害更低的致命项', () => {
  // 落差 30 格 → 27 伤害；干草 5.4 能活，床 13.5 也能活；优先可靠性更高的干草。
  const choice = selectCushion(['hay_block', 'red_bed'], { fallDistance: 30, health: 20, landingMultiplier: 1 });
  assert.equal(choice?.item, 'hay_block');
});
