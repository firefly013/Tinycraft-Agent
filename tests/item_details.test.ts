import test from 'node:test';
import assert from 'node:assert/strict';
import { readItemDetails } from '../src/body/items.ts';

const registry = { effects: { '1': { name: 'Speed' } } };

test('详情：Lore、成书、可写书、药水、炖菜与未知组件；身份字段不重复', () => {
  const details = readItemDetails(
    {
      name: 'written_book',
      count: 1,
      components: [
        {
          type: 'lore',
          data: ['{"text":"Line 1"}', { type: 'compound', value: { text: { type: 'string', value: 'Line 2' } } }],
        },
        {
          type: 'potion_contents',
          data: {
            potionId: 3,
            customEffects: [{ id: 1, details: { amplifier: 1, duration: 600 } }],
            customColor: 0xff0000,
          },
        },
        { type: 'suspicious_stew_effects', data: { effects: [{ effect: 1, duration: 100 }] } },
        { type: 'custom_data', data: { foo: 'bar' } },
        { type: 'custom_name', data: '{"text":"Hidden"}' },
        { type: 'damage', data: 5 },
        { type: 'enchantments', data: { enchantments: [{ id: 8, level: 4 }], showTooltip: true } },
      ],
    },
    registry,
  );
  assert.deepEqual(details, [
    'Lore：Line 1 / Line 2',
    '药水：基础药水 #3，效果：Speed II 30s，颜色：#ff0000',
    '炖菜效果：Speed 5s',
    '组件 custom_data：{"foo":"bar"}',
  ]);
});

test('详情：成书与可写书保留页号与完整正文，不截断长页', () => {
  const longPage = '长'.repeat(3000);
  const details = readItemDetails({
    name: 'written_book',
    count: 1,
    components: [
      {
        type: 'written_book_content',
        data: {
          rawTitle: '{"text":"My Book"}',
          author: 'Alex',
          generation: 0,
          pages: [{ content: '{"text":"Page one"}' }, { content: longPage }],
        },
      },
    ],
  });
  assert.deepEqual(details, ['成书：标题《My Book》，作者 Alex，代次 0', '第 1 页：Page one', `第 2 页：${longPage}`]);
  assert.ok(details[2]!.length > 3000, '详情不设长度上限');
  assert.ok(!details.join('\n').includes('截断'));

  const writable = readItemDetails({
    name: 'writable_book',
    count: 1,
    components: [{ type: 'writable_book_content', data: { pages: [{ content: '{"text":"Draft"}' }] } }],
  });
  assert.deepEqual(writable, ['可写书：', '第 1 页：Draft']);
});

test('详情：空数据不产生行，未知组件按类型名排序', () => {
  assert.deepEqual(readItemDetails({ name: 'x', count: 1, components: [] }), []);
  assert.deepEqual(readItemDetails({ name: 'x', count: 1, components: [{ type: 'lore', data: ['', '   '] }] }), []);
  assert.deepEqual(readItemDetails({ name: 'x', count: 1, components: [{ type: 'custom_data', data: {} }] }), []);
  assert.deepEqual(
    readItemDetails({
      name: 'x',
      count: 1,
      components: [
        { type: 'z_comp', data: { z: 1 } },
        { type: 'a_comp', data: [0] },
      ],
    }),
    ['组件 a_comp：[0]', '组件 z_comp：{"z":1}'],
  );
});

test('详情：旧形态 customLore 回退、合法零值与结构空值', () => {
  // 旧版 NBT 形态（没有组件表）：customLore getter 可读，与 lore 组件同样归一化。
  const legacy = {
    name: 'paper',
    count: 1,
    get customLore() {
      return ['{"text":"Old Lore"}'];
    },
  };
  assert.deepEqual(readItemDetails(legacy), ['Lore：Old Lore']);
  // getter 抛错只省略该节，不抛穿调用方。
  const throwing = {
    name: 'paper',
    count: 1,
    get customLore() {
      throw new Error('getter exploded');
    },
  };
  assert.deepEqual(readItemDetails(throwing), []);

  // customColor = 0 是合法值（#000000）；平铺效果形态与未知效果 id 显示 effect#<id>，不猜名称。
  assert.deepEqual(
    readItemDetails({
      name: 'potion',
      count: 1,
      components: [
        { type: 'potion_contents', data: { customColor: 0, customEffects: [{ id: 99, amplifier: 0, duration: 20 }] } },
      ],
    }),
    ['药水：效果：effect#99 I 1s，颜色：#000000'],
  );

  // 结构空值不产生行：空数组、空 NBT compound、空 list。
  assert.deepEqual(
    readItemDetails({
      name: 'x',
      count: 1,
      components: [
        { type: 'a_empty', data: [] },
        { type: 'b_compound', data: { type: 'compound', value: {} } },
        { type: 'c_list', data: { type: 'list', value: { type: 'string', value: [] } } },
      ],
    }),
    [],
  );
});

test('详情：炖菜直接数组形态、药水自定义名称与空页保留页号', () => {
  // suspicious_stew_effects 也接受直接数组形态。
  assert.deepEqual(
    readItemDetails(
      {
        name: 'stew',
        count: 1,
        components: [{ type: 'suspicious_stew_effects', data: [{ effect: 1, duration: 100 }] }],
      },
      registry,
    ),
    ['炖菜效果：Speed 5s'],
  );
  // 药水自定义名称经 itemText 归一化。
  assert.deepEqual(
    readItemDetails({
      name: 'potion',
      count: 1,
      components: [{ type: 'potion_contents', data: { customName: '{"text":"Healing"}' } }],
    }),
    ['药水：名称：Healing'],
  );
  // 空页跳过但保留原始页号：页号始终对应书的实际页。
  assert.deepEqual(
    readItemDetails({
      name: 'writable_book',
      count: 1,
      components: [
        {
          type: 'writable_book_content',
          data: { pages: [{ content: '{"text":"A"}' }, { content: '  ' }, { content: 'C' }] },
        },
      ],
    }),
    ['可写书：', '第 1 页：A', '第 3 页：C'],
  );
});

test('详情：染色/纹饰/旗帜/烟花/属性/可放置/地图/模型/头颅', () => {
  const registry = { attributes: {} };
  const details = readItemDetails(
    {
      name: 'test_item',
      count: 1,
      components: [
        { type: 'dyed_color', data: { color: 0 } },
        {
          type: 'trim',
          data: { material: { data: { assetName: 'gold' } }, pattern: { data: { assetId: 'silence' } } },
        },
        { type: 'base_color', data: 0 },
        {
          type: 'banner_patterns',
          data: { layers: [{ pattern: { data: { assetId: 'flower_banner_pattern' } }, colorId: 14 }] },
        },
        {
          type: 'fireworks',
          data: {
            flightDuration: 2,
            explosions: [
              { shape: 'star', colors: [0xff0000], fadeColors: [0x0000ff], hasTrail: true, hasTwinkle: true },
            ],
          },
        },
        {
          type: 'attribute_modifiers',
          data: { attributes: [{ type: 'attack_damage', value: 4, operation: 'add', slot: 'main_hand' }] },
        },
        { type: 'can_place_on', data: { predicates: [{ blockSet: { name: 'minecraft:stone' } }] } },
        { type: 'map_id', data: 0 },
        { type: 'map_color', data: 0xffffff },
        { type: 'custom_model_data', data: { floats: [1], flags: [], strings: [], colors: [] } },
        { type: 'profile', data: { name: 'Alex', uuid: 'uuid-1' } },
      ],
    },
    registry,
  );
  assert.deepEqual(details, [
    '染色：#000000',
    '纹饰：gold + silence',
    '旗帜：底色 white，图案 flower_banner_pattern（red）',
    '烟花：飞行时间 2，爆炸：star（颜色 #ff0000 / 淡出 #0000ff，拖尾，闪烁）',
    '属性修饰：attack_damage +4（add，main_hand）',
    '可放置于：stone',
    '地图：编号 0，颜色 #ffffff',
    '自定义模型数据：{"floats":[1],"flags":[],"strings":[],"colors":[]}',
    '玩家头颅：Alex（uuid-1）',
  ]);
  assert.deepEqual(
    readItemDetails({
      name: 'star',
      count: 1,
      components: [{ type: 'firework_explosion', data: { shape: 'creeper' } }],
    }),
    ['烟花：爆炸：creeper'],
  );
});

test('详情：叠放/修复/无法破坏与内容物；修复 0 与 unbreakable false 不输出', () => {
  assert.deepEqual(
    readItemDetails({
      name: 'x',
      count: 1,
      components: [
        { type: 'max_stack_size', data: 16 },
        { type: 'repair_cost', data: 2 },
        { type: 'unbreakable', data: true },
      ],
    }),
    ['叠放上限：16', '修复成本：2', '无法破坏'],
  );
  assert.deepEqual(
    readItemDetails({
      name: 'x',
      count: 1,
      components: [
        { type: 'repair_cost', data: 0 },
        { type: 'unbreakable', data: false },
        { type: 'custom_model_data', data: { floats: [], flags: [], strings: [], colors: [] } },
      ],
    }),
    [],
  );

  const registry = { items: { '1': { name: 'stone' } } };
  assert.deepEqual(
    readItemDetails(
      {
        name: 'shulker_box',
        count: 1,
        components: [
          {
            type: 'container',
            data: { contents: [{ itemId: 1, itemCount: 2, components: [] }, { itemCount: 0 }] },
          },
          { type: 'bundle_contents', data: { contents: [{ itemId: 1, itemCount: 3, components: [] }] } },
          { type: 'charged_projectiles', data: { projectiles: [{ itemId: 1, itemCount: 1, components: [] }] } },
        ],
      },
      registry,
    ),
    ['容器内容：stone×2', '收纳袋内容：stone×3', '装填物：stone×1'],
  );
});

test('详情：纹饰与旗帜的 registry-ID holder 解码形态（{ materialId } / { patternId }）解析为 #<id>', () => {
  // registryEntryHolder 解码（minecraft-protocol compiler-minecraft.js）：ID 引用为 { baseName: n-1 }
  // （纹饰材料 { materialId }、纹饰图案/旗帜图案 { patternId }），内联数据为 { data: {...} }。
  // ID 引用形态必须解析为 #<id>，不得静默隐藏。
  assert.deepEqual(
    readItemDetails({
      name: 'test_item',
      count: 1,
      components: [
        { type: 'trim', data: { material: { materialId: 2 }, pattern: { patternId: 5 } } },
        { type: 'base_color', data: 0 },
        { type: 'banner_patterns', data: { layers: [{ pattern: { patternId: 2 }, colorId: 14 }] } },
      ],
    }),
    ['纹饰：#2 + #5', '旗帜：底色 white，图案 #2（red）'],
  );
});

test('详情：带字符串 type 但无 value 字段的未知组件不被误判为空而隐藏', () => {
  // { type, other } 没有 value 字段，不是 NBT tag；应递归判断其值，非空 → 显示。
  // 回归：isEmptyData 曾把任何带字符串 type 的对象当 NBT tag 只看 .value，
  // 导致 { type: "foo_bar", other: 1 } 被误判为空、组件静默消失。
  assert.deepEqual(
    readItemDetails({
      name: 'x',
      count: 1,
      components: [{ type: 'future_comp', data: { type: 'foo_bar', other: 1 } }],
    }),
    ['组件 future_comp：{"type":"foo_bar","other":1}'],
  );
  // { type }（只有 type 字段）同样不应被误判为空而隐藏。
  assert.deepEqual(
    readItemDetails({
      name: 'x',
      count: 1,
      components: [{ type: 'future_comp', data: { type: 'foo_bar' } }],
    }),
    ['组件 future_comp：{"type":"foo_bar"}'],
  );
  // 真正的空 NBT tag（有 value 字段，按 value 判断）仍然跳过。
  assert.deepEqual(
    readItemDetails({
      name: 'x',
      count: 1,
      components: [{ type: 'empty_comp', data: { type: 'compound', value: {} } }],
    }),
    [],
  );
});

test('详情：字面 JSON 样式的成书标题/页与 lore 原样保留，真 JSON 文本组件正常解码', () => {
  // 玩家写的字面文本恰好长得像 JSON：必须原样保留，不静默丢失。
  // 回归：itemText 曾把 "[1]" / "[1,2]" / "{\"foo\":1}" 解析后读不出文本就返回 null，
  // 导致整本成书的标题与两页正文全部消失，只剩作者。
  assert.deepEqual(
    readItemDetails({
      name: 'written_book',
      count: 1,
      components: [
        {
          type: 'written_book_content',
          data: {
            rawTitle: '[1]',
            author: 'A',
            generation: 0,
            pages: [{ content: '[1,2]' }, { content: '{"foo":1}' }],
          },
        },
      ],
    }),
    ['成书：标题《[1]》，作者 A，代次 0', '第 1 页：[1,2]', '第 2 页：{"foo":1}'],
  );
  // lore 混合字面 JSON 与普通文本：两行都按原顺序保留。
  assert.deepEqual(
    readItemDetails({
      name: 'paper',
      count: 1,
      components: [{ type: 'lore', data: ['[1]', 'normal'] }],
    }),
    ['Lore：[1] / normal'],
  );
  // 真 JSON 文本组件仍解码为纯文本（既有行为不回归）。
  assert.deepEqual(
    readItemDetails({
      name: 'written_book',
      count: 1,
      components: [
        {
          type: 'written_book_content',
          data: {
            rawTitle: '{"text":"My Book"}',
            author: 'Alex',
            generation: 0,
            pages: [{ content: '{"text":"Page"}' }],
          },
        },
      ],
    }),
    ['成书：标题《My Book》，作者 Alex，代次 0', '第 1 页：Page'],
  );
});

test('详情：谓词保留 properties/nbt 约束，blockIds 经注册表解析，空 blockSet/空 predicates 不产生行', () => {
  const registry = { blocks: { '1': { name: 'minecraft:stone' } } };
  // properties 约束（ItemBlockProperty）附加在方块名后，不被静默丢弃。
  assert.deepEqual(
    readItemDetails(
      {
        name: 'x',
        count: 1,
        components: [
          {
            type: 'can_place_on',
            data: {
              predicates: [
                {
                  blockSet: { name: 'minecraft:stone' },
                  properties: [{ name: 'facing', isExactMatch: true, exactValue: 'north' }],
                },
              ],
            },
          },
        ],
      },
      registry,
    ),
    ['可放置于：stone（属性 [{"name":"facing","isExactMatch":true,"exactValue":"north"}]）'],
  );
  // nbt 约束（匿名 NBT）不被静默丢弃。
  assert.deepEqual(
    readItemDetails(
      {
        name: 'x',
        count: 1,
        components: [
          {
            type: 'can_break',
            data: {
              predicates: [
                {
                  blockSet: { name: 'minecraft:dirt' },
                  nbt: { type: 'compound', value: { foo: { type: 'string', value: 'bar' } } },
                },
              ],
            },
          },
        ],
      },
      registry,
    ),
    ['可破坏：dirt（NBT {"type":"compound","value":{"foo":{"type":"string","value":"bar"}}}）'],
  );
  // blockIds 经注册表解析为方块名。
  assert.deepEqual(
    readItemDetails(
      {
        name: 'x',
        count: 1,
        components: [{ type: 'can_place_on', data: { predicates: [{ blockSet: { blockIds: [1] } }] } }],
      },
      registry,
    ),
    ['可放置于：stone'],
  );
  // 空 blockSet（blockIds 为空数组）且无约束 → 不产生行、不触发 +详情。
  // 回归：renderPredicate 曾对空 blockSet 落到 compactJson，输出 可放置于：{"blockIds":[]} 并触发标记。
  assert.deepEqual(
    readItemDetails({
      name: 'x',
      count: 1,
      components: [{ type: 'can_place_on', data: { predicates: [{ blockSet: { blockIds: [] } }] } }],
    }),
    [],
  );
  // 空 predicates 数组 → 不产生行。
  assert.deepEqual(
    readItemDetails({
      name: 'x',
      count: 1,
      components: [{ type: 'can_break', data: { predicates: [] } }],
    }),
    [],
  );
});

test('详情：stored_enchantments 与 max_damage 身份组件不重复进入详情；炖菜多效果以、连接', () => {
  // stored_enchantments / max_damage 是身份组件（身份摘要已表达），不重复进入详情、不触发标记。
  assert.deepEqual(
    readItemDetails({
      name: 'enchanted_book',
      count: 1,
      components: [
        { type: 'stored_enchantments', data: { enchantments: [{ id: 8, level: 4 }], showInTooltip: true } },
        { type: 'max_damage', data: 250 },
      ],
    }),
    [],
  );
  // 炖菜多效果以、连接，各自换算秒数（duration/20）。
  const reg = { effects: { '1': { name: 'Speed' }, '3': { name: 'Slowness' } } };
  assert.deepEqual(
    readItemDetails(
      {
        name: 'stew',
        count: 1,
        components: [
          {
            type: 'suspicious_stew_effects',
            data: {
              effects: [
                { effect: 1, duration: 100 },
                { effect: 3, duration: 200 },
              ],
            },
          },
        ],
      },
      reg,
    ),
    ['炖菜效果：Speed 5s、Slowness 10s'],
  );
});

test('详情：未知染料编号、数字 operation、多爆炸、地图单字段、item#id 回退与空内容列表', () => {
  // 未知染料编号显示 #<id>，绝不猜名称。
  assert.deepEqual(readItemDetails({ name: 'x', count: 1, components: [{ type: 'base_color', data: 99 }] }), [
    '旗帜：底色 #99',
  ]);
  // 数字 operation 映射名称（1 → multiply_base）。
  assert.deepEqual(
    readItemDetails({
      name: 'x',
      count: 1,
      components: [
        {
          type: 'attribute_modifiers',
          data: { attributes: [{ type: 'attack_damage', value: 4, operation: 1, slot: 'main_hand' }] },
        },
      ],
    }),
    ['属性修饰：attack_damage +4（multiply_base，main_hand）'],
  );
  // 多爆炸以；连接。
  assert.deepEqual(
    readItemDetails({
      name: 'x',
      count: 1,
      components: [
        { type: 'fireworks', data: { flightDuration: 1, explosions: [{ shape: 'star' }, { shape: 'creeper' }] } },
      ],
    }),
    ['烟花：飞行时间 1，爆炸：star；creeper'],
  );
  // 地图只列存在字段（仅 map_id）。
  assert.deepEqual(readItemDetails({ name: 'x', count: 1, components: [{ type: 'map_id', data: 3 }] }), [
    '地图：编号 3',
  ]);
  // 内容物未知 itemId 显示 item#<id>（无注册表），不猜名称。
  assert.deepEqual(
    readItemDetails({
      name: 'shulker_box',
      count: 1,
      components: [{ type: 'container', data: { contents: [{ itemId: 77, itemCount: 2, components: [] }] } }],
    }),
    ['容器内容：item#77×2'],
  );
  // 内容物全空槽 → 不产生行。
  assert.deepEqual(
    readItemDetails({
      name: 'shulker_box',
      count: 1,
      components: [{ type: 'container', data: { contents: [{ itemCount: 0 }] } }],
    }),
    [],
  );
});
