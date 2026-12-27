/** 食物识别：原版可食用物品都能被反射与 consume 识别。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { isAutoEatFood, isFood } from '../src/body/food.ts';

const require = createRequire(import.meta.url);
const mcData = require('minecraft-data')('1.21.4') as { foodsByName: Record<string, unknown> };

test('食物白名单覆盖 1.21.4 全部可食用物品（不祥之瓶除外），非食物拒绝', () => {
  for (const name of Object.keys(mcData.foodsByName)) {
    if (name === 'ominous_bottle') continue;
    assert.equal(isFood(name), true, `${name} 应该能吃`);
  }
  assert.equal(isFood('ominous_bottle'), false, '不祥之瓶会触发袭击，不自动吃');
  for (const name of ['dirt', 'stone', 'oak_log', 'brown_mushroom', '']) {
    assert.equal(isFood(name), false, `${name} 不能吃`);
  }
});

test('食物名规范化：带命名空间也能识别', () => {
  assert.equal(isFood('minecraft:chicken'), true);
  assert.equal(isFood(' minecraft:cooked_beef '), true);
  assert.equal(isFood('minecraft:dirt'), false);
});

test('自动进食候选排除传送道具紫颂果，其他可食用食物保持可选', () => {
  assert.equal(isFood('chorus_fruit'), true, '紫颂果可以作为手动 consume 的可食用物品识别');
  assert.equal(isAutoEatFood('chorus_fruit'), false, '自动进食不能吃会随机传送的紫颂果');
  for (const name of ['bread', 'chicken', 'mutton', 'potato', 'golden_carrot']) {
    assert.equal(isAutoEatFood(name), true, `${name} 仍是自动进食候选`);
  }
  assert.equal(isAutoEatFood('dirt'), false);
  assert.equal(isAutoEatFood(' minecraft:chorus_fruit '), false);
});
