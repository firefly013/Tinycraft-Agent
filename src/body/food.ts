import { normalizeItemName } from './items.ts';

/**
 * 能直接吃/喝的东西：1.21.4 全部原版可食用物品（不祥之瓶除外——会触发袭击，不自动喝）。
 *
 * 可食用表只回答“能不能直接吃”，不替饥饿判定做取舍。漏掉常见可食用物品会让进食反射
 * 饿到 0 也找不到食物（例如打猎掉落的生鸡肉、土豆、生鱼）；表外物品一律拒绝，
 * 避免对非食物调用 consume 等到超时。测试与 1.21.4 游戏数据对齐。
 */
const FOODS: ReadonlySet<string> = new Set([
  'apple',
  'baked_potato',
  'beef',
  'beetroot',
  'beetroot_soup',
  'bread',
  'carrot',
  'chicken',
  'chorus_fruit',
  'cod',
  'cooked_beef',
  'cooked_chicken',
  'cooked_cod',
  'cooked_mutton',
  'cooked_porkchop',
  'cooked_rabbit',
  'cooked_salmon',
  'cookie',
  'dried_kelp',
  'enchanted_golden_apple',
  'glow_berries',
  'golden_apple',
  'golden_carrot',
  'honey_bottle',
  'melon_slice',
  'mushroom_stew',
  'mutton',
  'poisonous_potato',
  'porkchop',
  'potato',
  'pufferfish',
  'pumpkin_pie',
  'rabbit',
  'rabbit_stew',
  'rotten_flesh',
  'salmon',
  'spider_eye',
  'suspicious_stew',
  'sweet_berries',
  'tropical_fish',
]);

/**
 * 虽然能被 consume，但不应进入自动进食的物品：
 * 紫颂果是传送道具，自动吃会随机改变位置（可能落水/岩浆/摔落），不属于自动进食候选。
 */
const AUTO_EAT_EXCLUDED: ReadonlySet<string> = new Set(['chorus_fruit']);

/** 规范化物品名后查表：能不能吃（用于手动 consume 合法性）。 */
export function isFood(name: string): boolean {
  return FOODS.has(normalizeItemName(name));
}

/** 自动进食候选：能直接吃，且主要用途是恢复饱食而不是传送等非进食用途。 */
export function isAutoEatFood(name: string): boolean {
  const normalized = normalizeItemName(name);
  return FOODS.has(normalized) && !AUTO_EAT_EXCLUDED.has(normalized);
}
