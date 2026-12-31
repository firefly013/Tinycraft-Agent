/** 有害方块表：唯一判定源。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { HAZARDS, hazardOf, isLiquidBlock, liquidKind, waterEvaporatesIn } from '../src/body/hazards.ts';

test('有害方块表覆盖火/灵魂火/岩浆块/细雪/仙人掌等下界危险', () => {
  for (const name of ['fire', 'soul_fire', 'magma_block', 'powder_snow', 'cactus', 'sweet_berry_bush']) {
    assert.ok(HAZARDS[name] != null, name);
    assert.equal(hazardOf(name)?.avoidPath, true, name);
  }
  assert.equal(hazardOf('minecraft:fire')?.label, '火');
});

test('只有水/岩浆算液体；火/岩浆块不算', () => {
  assert.equal(liquidKind({ name: 'water' }), 'water');
  assert.equal(liquidKind({ name: 'flowing_lava' }), 'lava');
  assert.equal(liquidKind({ name: 'fire' }), null);
  assert.equal(liquidKind({ name: 'magma_block' }), null);
  assert.equal(isLiquidBlock({ name: 'lava' }), true);
  assert.equal(isLiquidBlock({ name: 'stone' }), false);
});

test('注册表没列出的模组液体保留 block.liquid 兜底', () => {
  assert.equal(liquidKind({ name: 'mod_water', liquid: true }), 'water');
  assert.equal(liquidKind({ name: 'mod_lava', liquid: true }), 'lava');
  assert.equal(liquidKind({ name: 'mod_unknown', liquid: true }), null);
});

test('水在下界蒸发：两种维度写法都认', () => {
  assert.equal(waterEvaporatesIn('the_nether'), true);
  assert.equal(waterEvaporatesIn('minecraft:the_nether'), true);
  assert.equal(waterEvaporatesIn('overworld'), false);
  assert.equal(waterEvaporatesIn(null), false);
});

test('寻路回避标记包含水/岩浆/火/岩浆块（寻路配置档据此生成回避名单）', () => {
  const names = Object.entries(HAZARDS)
    .filter(([, spec]) => spec.avoidPath)
    .map(([name]) => name);
  for (const name of ['water', 'flowing_water', 'lava', 'flowing_lava', 'fire', 'soul_fire', 'magma_block']) {
    assert.ok(names.includes(name), name);
  }
  for (const name of ['stone', 'oak_planks', 'air']) {
    assert.equal(hazardOf(name)?.avoidPath === true, false, `${name} 不应进入寻路回避名单`);
  }
});
