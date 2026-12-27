/** 物品身份：名称规范化、身份字段读取、共享查找与槽位无关展示。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { formatItemIdentity } from '../src/shared/live_state.ts';
import {
  inventoryItems,
  itemText,
  normalizeItemName,
  readItemComponent,
  readItemIdentity,
  resolveItem,
} from '../src/body/items.ts';

test('normalizeItemName：字符串和对象都去 minecraft: 并 trim', () => {
  assert.equal(normalizeItemName(' minecraft:iron_pickaxe '), 'iron_pickaxe');
  assert.equal(normalizeItemName({ name: 'minecraft:diamond_sword' }), 'diamond_sword');
  assert.equal(normalizeItemName(null), '');
});

test('resolveItem：空名/未知名给可行动信息与候选；已知名返回规范化 id', () => {
  const bot = { registry: { itemsByName: { ender_pearl: { id: 1 }, iron_ingot: { id: 2 } } } };
  assert.deepEqual(resolveItem(bot, ' minecraft:ender_pearl '), { ok: true, name: 'ender_pearl', def: { id: 1 } });
  assert.match((resolveItem(bot, '') as any).message, /需要物品名/);
  assert.match((resolveItem(bot, 'ender_pearls') as any).message, /ender_pearl/);
});

test('inventoryItems：真实 46 槽读取包含护甲与副手；槽位缺失时回退 items()', () => {
  const slots: any[] = new Array(46).fill(null);
  slots[5] = { name: 'diamond_helmet', count: 1 };
  slots[45] = { name: 'bread', count: 2 };
  const bot = { inventory: { slots, items: () => [{ name: 'missed', count: 1 }] } };
  assert.deepEqual(
    inventoryItems(bot).map((i) => i.name),
    ['diamond_helmet', 'bread'],
  );
  const fallback = { inventory: { slots: [], items: () => [{ name: 'bread', count: 1 }] } };
  assert.deepEqual(
    inventoryItems(fallback).map((i) => i.name),
    ['bread'],
  );
});

test('readItemComponent：唯一 1.21.4 组件协议形态，components 与 componentMap 合并、移除即 null', () => {
  const data = {
    attributes: [{ typeId: 2, name: 'minecraft:base_attack_damage', value: 6, operation: 'add', slot: 'main_hand' }],
  };
  const raw = {
    name: 'diamond_sword',
    count: 1,
    components: [{ type: 'attribute_modifiers', data }],
    componentMap: new Map([
      ['attribute_modifiers', { type: 'attribute_modifiers', data }],
      ['custom_name', { type: 'custom_name', data: '{"text":"Mine"}' }],
    ]),
  };
  assert.deepEqual(readItemComponent(raw, 'attribute_modifiers'), data);
  assert.equal(readItemComponent(raw, 'custom_name'), '{"text":"Mine"}');
  assert.equal(readItemComponent(raw, 'missing'), null);
  assert.equal(
    readItemComponent({ ...raw, removedComponents: [{ type: 'attribute_modifiers' }] }, 'attribute_modifiers'),
    null,
    '显式移除组件后不再返回旧组件数据',
  );
  // 顶层旧字段不是 1.21.4 组件协议形态：item 组件只认 components / componentMap。
  assert.equal(readItemComponent({ name: 'diamond_sword', attribute_modifiers: data }, 'attribute_modifiers'), null);
});

test('readItemIdentity：读取耐久、附魔与自定义名称；读不到不编造', () => {
  const item = readItemIdentity({
    name: 'iron_pickaxe',
    count: 1,
    durabilityUsed: 37,
    maxDurability: 251,
    enchants: [{ name: 'efficiency', lvl: 4 }],
    customName: 'Mine',
  });
  assert.deepEqual(item, {
    name: 'iron_pickaxe',
    count: 1,
    durabilityUsed: 37,
    durabilityMax: 251,
    enchantments: ['efficiency IV'],
    customName: 'Mine',
  });
  assert.equal(readItemIdentity({ name: 'stone', count: 12, maxDurability: 1 })?.durabilityMax, undefined);
  assert.equal(readItemIdentity(null), null);
});

test('readItemIdentity：name/count 的 getter 抛错也当读不到，不抛穿调用方', () => {
  // 真机的物品 getter 可能抛（prismarine-item 在未知注册表下就 throw）：
  // 名字读不到 → 该格不可识别（null）；数量读不到 → 按 1；异常绝不抛穿窗口读取/快照采样。
  const throwingName = {
    get name(): string {
      throw new Error('boom');
    },
    count: 5,
  };
  assert.equal(readItemIdentity(throwingName), null);
  const throwingCount = {
    name: 'dirt',
    get count(): number {
      throw new Error('boom');
    },
  };
  assert.deepEqual(readItemIdentity(throwingCount), { name: 'dirt', count: 1 });
});

test('itemText：JSON 文本组件、聊天组件与匿名 NBT tag 归一化为纯文本', () => {
  assert.equal(itemText('{"text":"Mine"}'), 'Mine');
  assert.equal(itemText({ text: 'Line', extra: [{ text: ' 2' }] }), 'Line 2');
  assert.equal(itemText({ type: 'compound', value: { text: { type: 'string', value: 'Mine' } } }), 'Mine');
  assert.equal(itemText('   '), null);
  assert.equal(itemText({ type: 'string', value: '' }), null);
});

test('itemText：prismarine-nbt list tag 与 compound 内嵌 list 形态的 extra 不丢文本', () => {
  // 真实解码形态（prismarine-nbt builder.list / simplify）：list tag 的 value 是
  // `{ type: 元素类型, value: 元素数组 }` 嵌套包装，不是直接数组。
  assert.equal(
    itemText({ type: 'list', value: { type: 'compound', value: [{ text: { type: 'string', value: 'Hi' } }] } }),
    'Hi',
  );
  // 1.21.4 custom_name（anonymousNbt）带 extra 的真实线上形态：text + list extra 顺序拼接。
  assert.equal(
    itemText({
      type: 'compound',
      value: {
        text: { type: 'string', value: 'Hello' },
        extra: { type: 'list', value: { type: 'compound', value: [{ text: { type: 'string', value: ' World' } }] } },
      },
    }),
    'Hello World',
  );
  // 空 list（value 为 []）读不出文本 → null，不编造。
  assert.equal(itemText({ type: 'list', value: { type: 'end', value: [] } }), null);
});

test('itemText：字面 JSON 样式文本不丢失，解析不出文本时回退原字符串', () => {
  // 真 JSON 文本组件 → 解码为纯文本（既有行为不变）。
  assert.equal(itemText('{"text":"Mine"}'), 'Mine');
  assert.equal(itemText('{"text":"a","extra":[{"text":"b"}]}'), 'ab');
  // 恰好是合法 JSON 但读不出文本的字面文本 → 保留原字符串，不静默丢弃。
  // 回归：itemText 曾直接返回 itemText(parsed) 的 null，导致玩家写的 "[1]" /
  // "[1,2]" / "{\"foo\":1}" 等字面内容被悄悄丢掉（成书标题/页/lore 丢失）。
  assert.equal(itemText('[1]'), '[1]');
  assert.equal(itemText('[1,2]'), '[1,2]');
  assert.equal(itemText('{"foo":1}'), '{"foo":1}');
  assert.equal(itemText('[]'), '[]');
  assert.equal(itemText('{}'), '{}');
  // 非 JSON 的非空字符串 → 原样返回。
  assert.equal(itemText('hello'), 'hello');
});

test('readItemIdentity：1.21.4 协议组件形态的附魔与自定义名称', () => {
  const registry = {
    enchantments: { '8': { name: 'efficiency' }, '34': { name: 'mending' } },
  };
  const pickaxe = readItemIdentity(
    {
      name: 'iron_pickaxe',
      count: 1,
      components: [
        { type: 'damage', data: 15 },
        { type: 'max_damage', data: 250 },
        { type: 'enchantments', data: { enchantments: [{ id: 8, level: 4 }], showTooltip: true } },
        { type: 'custom_name', data: { type: 'compound', value: { text: { type: 'string', value: 'Mine' } } } },
      ],
    },
    registry,
  );
  assert.deepEqual(pickaxe, {
    name: 'iron_pickaxe',
    count: 1,
    durabilityUsed: 15,
    durabilityMax: 250,
    enchantments: ['efficiency IV'],
    customName: 'Mine',
  });

  const book = readItemIdentity(
    {
      name: 'enchanted_book',
      count: 1,
      components: [
        { type: 'enchantments', data: { enchantments: [{ id: 8, level: 1 }], showTooltip: true } },
        { type: 'stored_enchantments', data: { enchantments: [{ id: 34, level: 1 }], showInTooltip: true } },
      ],
    },
    registry,
  );
  assert.deepEqual(book?.enchantments, ['mending I']);

  const unknown = readItemIdentity(
    {
      name: 'iron_pickaxe',
      count: 1,
      components: [{ type: 'enchantments', data: { enchantments: [{ id: 99, level: 2 }], showTooltip: true } }],
    },
    registry,
  );
  assert.deepEqual(unknown?.enchantments, ['enchantment#99 II']);

  // JSON 字符串形态的 custom_name 也归一化为可读文本
  const jsonNamed = readItemIdentity(
    { name: 'dirt', count: 1, components: [{ type: 'custom_name', data: '{"text":"Mine"}' }] },
    registry,
  );
  assert.equal(jsonNamed?.customName, 'Mine');
});

test('readItemIdentity：componentMap 与 components 合并读取，setter 更新的组件不丢失', () => {
  const registry = { enchantments: { '8': { name: 'efficiency' } } };
  // prismarine-item 的本地 setter（customName/customLore/repairCost）只更新 componentMap，
  // components 数组保持为空或陈旧。回归：componentEntries 曾在 components 是数组
  // （哪怕空数组）时立即返回，从不查 componentMap，导致附魔/自定义名称丢失。
  const mapOnly = {
    name: 'iron_pickaxe',
    count: 1,
    components: [],
    componentMap: new Map([
      ['enchantments', { type: 'enchantments', data: { enchantments: [{ id: 8, level: 4 }], showTooltip: true } }],
    ]),
  };
  assert.deepEqual(readItemIdentity(mapOnly, registry)?.enchantments, ['efficiency IV']);

  // components 与 componentMap 合并：damage 来自 components，custom_name 来自 componentMap。
  const mixed = {
    name: 'dirt',
    count: 1,
    components: [{ type: 'damage', data: 5 }],
    componentMap: new Map([['custom_name', { type: 'custom_name', data: '{"text":"Mine"}' }]]),
  };
  const mixedIdentity = readItemIdentity(mixed);
  assert.equal(mixedIdentity?.durabilityUsed, 5);
  assert.equal(mixedIdentity?.customName, 'Mine');

  // components getter 抛错：不阻断 componentMap 读取（两个源独立包裹）。
  const throwingComponents = {
    name: 'dirt',
    count: 1,
    get components(): unknown[] {
      throw new Error('boom');
    },
    componentMap: new Map([['custom_name', { type: 'custom_name', data: '{"text":"Mine"}' }]]),
  };
  assert.equal(readItemIdentity(throwingComponents)?.customName, 'Mine');

  // 同一类型两处都有：componentMap 优先（本地 setter 更新的是较新值）。
  const overridden = {
    name: 'dirt',
    count: 1,
    components: [{ type: 'custom_name', data: '{"text":"Old"}' }],
    componentMap: new Map([['custom_name', { type: 'custom_name', data: '{"text":"New"}' }]]),
  };
  assert.equal(readItemIdentity(overridden)?.customName, 'New');
});

test('readItemIdentity：enchantmentsArray 回退解析附魔名称；max_damage 组件 ≤1 不当耐久上限', () => {
  // 没有 enchantments 字符串键表、只有 enchantmentsArray（按 id 索引）→ 回退解析。
  const enchantmentsArray: Array<{ name: string } | undefined> = [];
  enchantmentsArray[8] = { name: 'efficiency' };
  const arrayResolved = readItemIdentity(
    {
      name: 'iron_pickaxe',
      count: 1,
      components: [{ type: 'enchantments', data: { enchantments: [{ id: 8, level: 4 }], showTooltip: true } }],
    },
    { enchantmentsArray },
  );
  assert.deepEqual(arrayResolved?.enchantments, ['efficiency IV']);

  // max_damage 组件 ≤1（堆叠上限误读）不当耐久上限（与旧 maxDurability ≤1 同规则）。
  const fakeMax = readItemIdentity({
    name: 'stone_pickaxe',
    count: 1,
    components: [{ type: 'max_damage', data: 1 }],
  });
  assert.equal(fakeMax?.durabilityMax, undefined);
  // max_damage >1 才是有效上限。
  const realMax = readItemIdentity({
    name: 'iron_pickaxe',
    count: 1,
    components: [{ type: 'max_damage', data: 250 }],
  });
  assert.equal(realMax?.durabilityMax, 250);
});

test('readItemIdentity：旧字段形态保持兼容，无组件对象仍可读', () => {
  const legacy = readItemIdentity({
    name: 'iron_pickaxe',
    count: 1,
    durabilityUsed: 37,
    maxDurability: 251,
    enchants: [{ name: 'efficiency', lvl: 4 }],
    customName: 'Mine',
  });
  assert.deepEqual(legacy, {
    name: 'iron_pickaxe',
    count: 1,
    durabilityUsed: 37,
    durabilityMax: 251,
    enchantments: ['efficiency IV'],
    customName: 'Mine',
  });
});

test('formatItemIdentity：槽位无关的 name×count 加身份后缀', () => {
  assert.equal(
    formatItemIdentity({
      name: 'iron_pickaxe',
      count: 1,
      durabilityUsed: 37,
      durabilityMax: 251,
      enchantments: ['efficiency IV'],
      customName: 'Mine',
    }),
    'iron_pickaxe×1（耐久 37/251，efficiency IV，名称 "Mine"）',
  );
  assert.equal(formatItemIdentity({ name: 'oak_log', count: 3 }), 'oak_log×3');
});

test('formatItemIdentity：有附加详情时追加 +详情，无详情保持原样', () => {
  assert.equal(formatItemIdentity({ name: 'potion', count: 1, hasDetails: true }), 'potion×1+详情');
  assert.equal(
    formatItemIdentity({ name: 'iron_pickaxe', count: 1, durabilityUsed: 37, durabilityMax: 251, hasDetails: true }),
    'iron_pickaxe×1（耐久 37/251）+详情',
  );
  assert.equal(formatItemIdentity({ name: 'oak_log', count: 3 }), 'oak_log×3');
});

test('readItemIdentity：有附加详情时设置 hasDetails，普通物品不设置', () => {
  const withLore = readItemIdentity({
    name: 'written_book',
    count: 1,
    components: [{ type: 'lore', data: ['{"text":"note"}'] }],
  });
  assert.equal(withLore?.hasDetails, true);
  const plain = readItemIdentity({ name: 'iron_pickaxe', count: 1, durabilityUsed: 1, maxDurability: 251 });
  assert.equal(plain?.hasDetails, undefined);
  assert.equal('hasDetails' in (plain ?? {}), false);
});

test('readItemIdentity：组件耐久优先于原始 getter，移除组件不回退，注册表仅作缺失兜底', () => {
  const registry = { itemsByName: { diamond_pickaxe: { maxDurability: 1561 }, stone_pickaxe: { maxDurability: 131 } } };
  const componentBacked = readItemIdentity(
    {
      name: 'diamond_pickaxe',
      count: 1,
      durabilityUsed: 50,
      maxDurability: 1561,
      components: [
        { type: 'damage', data: 50 },
        { type: 'max_damage', data: 1000 },
      ],
    },
    registry,
  );
  assert.deepEqual(componentBacked, {
    name: 'diamond_pickaxe',
    count: 1,
    durabilityUsed: 50,
    durabilityMax: 1000,
  });

  const removed = readItemIdentity(
    {
      name: 'diamond_pickaxe',
      count: 1,
      durabilityUsed: 50,
      maxDurability: 1561,
      components: [],
      removedComponents: [{ type: 'damage' }, { type: 'max_damage' }],
    },
    registry,
  );
  assert.deepEqual(removed, { name: 'diamond_pickaxe', count: 1 }, '显式移除耐久组件后不读原始 getter/注册表');

  const invalidGetter = readItemIdentity(
    { name: 'stone_pickaxe', count: 1, durabilityUsed: 5, maxDurability: 1 },
    registry,
  );
  assert.deepEqual(invalidGetter, {
    name: 'stone_pickaxe',
    count: 1,
    durabilityUsed: 5,
    durabilityMax: 131,
  });
  const registryOnly = readItemIdentity({ name: 'stone_pickaxe', count: 1, durabilityUsed: 5 }, registry);
  assert.deepEqual(registryOnly, {
    name: 'stone_pickaxe',
    count: 1,
    durabilityUsed: 5,
    durabilityMax: 131,
  });

  // 显式组件上限 <=1 仍是无效上限：不回退原始 getter/注册表。
  const invalidComponent = readItemIdentity(
    {
      name: 'stone_pickaxe',
      count: 1,
      maxDurability: 131,
      components: [{ type: 'max_damage', data: 1 }],
    },
    registry,
  );
  assert.equal(invalidComponent?.durabilityMax, undefined);
});
