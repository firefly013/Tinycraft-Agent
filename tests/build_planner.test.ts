/** 建造规划器：排序、依附面、跳过、材料缺口。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import { isAirState, planBuild } from '../src/body/build_planner.ts';
import { resolvePlaceItem } from '../src/body/place_items.ts';
import type { WorldCell, WorldView } from '../src/body/build_planner.ts';

const AIR: WorldCell = { state: 'minecraft:air', solid: false };
const STONE: WorldCell = { state: 'minecraft:stone', solid: true };

/** 默认全是空气；cells 里给的坐标覆盖。 */
function airWorld(cells: Record<string, WorldCell | null | undefined> = {}): WorldView {
  return {
    at(x, y, z) {
      const key = `${x},${y},${z}`;
      return key in cells ? (cells[key] ?? null) : AIR;
    },
  };
}

test('单块放在石头上：依附面是下面，不用先挖', () => {
  const plan = planBuild([{ x: 0, y: 1, z: 0, state: 'minecraft:stone' }], {
    world: airWorld({ '0,0,0': STONE, '0,1,0': AIR }),
    inventory: { stone: 1 },
    mcVersion: '1.21.4',
  });
  assert.equal(plan.steps.length, 1);
  assert.deepEqual(plan.steps[0].face, { x: 0, y: 0, z: 0 });
  assert.equal(plan.steps[0].clear, false);
  assert.equal(plan.steps[0].item, 'stone');
  assert.equal(plan.counts.toDig, 0);
});

test('已经是目标状态：不算要放，记 satisfied', () => {
  const plan = planBuild([{ x: 0, y: 1, z: 0, state: 'minecraft:stone' }], {
    world: airWorld({ '0,0,0': STONE, '0,1,0': STONE }),
    inventory: {},
    mcVersion: '1.21.4',
  });
  assert.equal(plan.steps.length, 0);
  assert.equal(plan.counts.satisfied, 1);
  assert.deepEqual(plan.missing, []);
});

test('现有方块不同且可挖：标记 clear，计入 toDig', () => {
  const dirt: WorldCell = { state: 'minecraft:dirt', solid: true };
  const plan = planBuild([{ x: 0, y: 1, z: 0, state: 'minecraft:stone' }], {
    world: airWorld({ '0,0,0': STONE, '0,1,0': dirt }),
    inventory: { stone: 1 },
    mcVersion: '1.21.4',
  });
  assert.equal(plan.steps[0].clear, true);
  assert.equal(plan.counts.toDig, 1);
});

test('不可挖的方块：跳过并说明原因', () => {
  const bedrock: WorldCell = { state: 'minecraft:bedrock', solid: true };
  const plan = planBuild([{ x: 0, y: 1, z: 0, state: 'minecraft:stone' }], {
    world: airWorld({ '0,0,0': STONE, '0,1,0': bedrock }),
    inventory: { stone: 1 },
    mcVersion: '1.21.4',
  });
  assert.equal(plan.steps.length, 0);
  assert.equal(plan.skipped.length, 1);
  assert.match(plan.skipped[0].reason, /不可挖/);
});

test('液体格：水与流动水都在规划层不可挖，跳过并说明原因', () => {
  const water: WorldCell = { state: 'minecraft:water', solid: false };
  const flowing: WorldCell = { state: 'minecraft:flowing_water', solid: false };
  for (const current of [water, flowing]) {
    const plan = planBuild([{ x: 0, y: 1, z: 0, state: 'minecraft:stone' }], {
      world: airWorld({ '0,1,0': current }),
      inventory: { stone: 1 },
      mcVersion: '1.21.4',
    });
    assert.equal(plan.steps.length, 0, `${current.state} 不该生成步骤`);
    assert.match(plan.skipped[0].reason, /不可挖/);
  }
});

test('四周全是空气：没有依附面，跳过', () => {
  const plan = planBuild([{ x: 0, y: 5, z: 0, state: 'minecraft:stone' }], {
    world: airWorld(),
    inventory: { stone: 1 },
    mcVersion: '1.21.4',
  });
  assert.equal(plan.steps.length, 0);
  assert.match(plan.skipped[0].reason, /依附/);
});

test('未加载的坐标：不猜，跳过', () => {
  const world: WorldView = { at: () => null };
  const plan = planBuild([{ x: 0, y: 1, z: 0, state: 'minecraft:stone' }], {
    world,
    inventory: { stone: 1 },
    mcVersion: '1.21.4',
  });
  assert.equal(plan.steps.length, 0);
  assert.match(plan.skipped[0].reason, /未加载/);
});

test('材料不足：按物品汇总 need / have，并给出缺口总数', () => {
  const plan = planBuild(
    [
      { x: 0, y: 1, z: 0, state: 'minecraft:stone' },
      { x: 1, y: 1, z: 0, state: 'minecraft:stone' },
    ],
    {
      world: airWorld({ '0,0,0': STONE, '1,0,0': STONE }),
      inventory: { stone: 1 },
      mcVersion: '1.21.4',
    },
  );
  assert.equal(plan.steps.length, 2);
  assert.deepEqual(plan.missing, [{ item: 'stone', need: 2, have: 1 }]);
  assert.equal(plan.counts.missing, 1);
});

test('步骤从下往上排，同层按 z、x', () => {
  const plan = planBuild(
    [
      { x: 0, y: 2, z: 0, state: 'minecraft:stone' },
      { x: 1, y: 1, z: 1, state: 'minecraft:stone' },
      { x: 0, y: 1, z: 1, state: 'minecraft:stone' },
    ],
    {
      world: airWorld({ '0,0,0': STONE, '1,0,0': STONE, '1,0,1': STONE, '0,0,1': STONE, '0,1,0': STONE }),
      inventory: { stone: 3 },
      mcVersion: '1.21.4',
    },
  );
  assert.deepEqual(
    plan.steps.map((step) => `${step.y}:${step.z}:${step.x}`),
    ['1:1:0', '1:1:1', '2:0:0'],
  );
});

test('方块状态 → 放置物品：1.21.4 挂墙变体、作物、空手物品与易错状态', () => {
  const md = createRequire(import.meta.url)('minecraft-data')('1.21.4') as {
    itemsByName: Record<string, unknown>;
  };
  const cases: Array<[string, string]> = [
    ['minecraft:oak_stairs[facing=east,half=bottom]', 'oak_stairs'],
    ['minecraft:stone', 'stone'],
    ['minecraft:oak_wall_hanging_sign[facing=north,waterlogged=false]', 'oak_hanging_sign'],
    ['minecraft:spruce_wall_hanging_sign[facing=north]', 'spruce_hanging_sign'],
    ['minecraft:birch_wall_hanging_sign', 'birch_hanging_sign'],
    ['minecraft:jungle_wall_hanging_sign', 'jungle_hanging_sign'],
    ['minecraft:acacia_wall_hanging_sign', 'acacia_hanging_sign'],
    ['minecraft:dark_oak_wall_hanging_sign', 'dark_oak_hanging_sign'],
    ['minecraft:mangrove_wall_hanging_sign', 'mangrove_hanging_sign'],
    ['minecraft:cherry_wall_hanging_sign', 'cherry_hanging_sign'],
    ['minecraft:bamboo_wall_hanging_sign', 'bamboo_hanging_sign'],
    ['minecraft:crimson_wall_hanging_sign', 'crimson_hanging_sign'],
    ['minecraft:warped_wall_hanging_sign', 'warped_hanging_sign'],
    ['minecraft:pale_oak_wall_hanging_sign', 'pale_oak_hanging_sign'],
    ['minecraft:oak_wall_sign[rotation=0]', 'oak_sign'],
    ['minecraft:white_wall_banner[facing=north]', 'white_banner'],
    ['minecraft:skeleton_wall_skull[facing=north]', 'skeleton_skull'],
    ['minecraft:wall_torch[facing=south]', 'torch'],
    ['minecraft:redstone_wall_torch[facing=west,lit=true]', 'redstone_torch'],
    ['minecraft:soul_wall_torch[facing=east]', 'soul_torch'],
    ['minecraft:redstone_wire[power=0]', 'redstone'],
    ['minecraft:wheat[age=0]', 'wheat_seeds'],
    ['minecraft:wheat', 'wheat_seeds'],
    ['minecraft:carrots[age=0]', 'carrot'],
    ['minecraft:potatoes[age=0]', 'potato'],
    ['minecraft:beetroots[age=0]', 'beetroot_seeds'],
    ['minecraft:cocoa[age=0,facing=north]', 'cocoa_beans'],
    ['minecraft:nether_wart[age=0]', 'nether_wart'],
    ['minecraft:sweet_berry_bush[age=0]', 'sweet_berries'],
    ['minecraft:sweet_berry_bush', 'sweet_berries'],
    ['minecraft:tripwire[powered=false,attached=false,disarmed=false]', 'string'],
    ['minecraft:tube_coral_wall_fan[facing=north,waterlogged=false]', 'tube_coral_fan'],
    ['minecraft:dead_tube_coral_wall_fan[facing=north]', 'dead_tube_coral_fan'],
    ['minecraft:pumpkin_stem[age=0]', 'pumpkin_seeds'],
    ['minecraft:pumpkin_stem', 'pumpkin_seeds'],
    ['minecraft:melon_stem[age=0]', 'melon_seeds'],
    ['minecraft:melon_stem', 'melon_seeds'],
    ['minecraft:oak_sign[rotation=0,waterlogged=false]', 'oak_sign'],
    // 数据里空心的同名物品方块：不能因为 drops 与同名不同就误映射成掉落物。
    ['minecraft:cobweb', 'cobweb'],
    ['minecraft:dead_bush', 'dead_bush'],
    ['minecraft:resin_clump', 'resin_clump'],
  ];
  for (const [state, expected] of cases) {
    assert.deepEqual(resolvePlaceItem(state, '1.21.4'), { item: expected }, state);
    assert.ok(md.itemsByName[expected] != null, `${expected} 必须存在于 itemsByName`);
  }
});

test('方块状态 → 放置物品：不支持的状态给出明确 reason', () => {
  const reasonOf = (state: string, version = '1.21.4'): string => {
    const result = resolvePlaceItem(state, version);
    assert.ok('reason' in result, `${state} 应返回 reason`);
    return result.reason;
  };
  assert.match(reasonOf('minecraft:potted_poppy'), /多件物品/);
  assert.match(reasonOf('minecraft:potted_poppy'), /flower_pot \+ poppy/);
  for (const state of [
    'minecraft:water[level=0]',
    'minecraft:lava[level=0]',
    'minecraft:fire[age=0]',
    'minecraft:soul_fire',
    'minecraft:nether_portal',
    'minecraft:piston_head[facing=north,type=normal,short=false]',
    'minecraft:weeping_vines_plant',
    'minecraft:cave_vines_plant',
    'minecraft:cave_vines[age=0,berries=true]',
    'minecraft:cave_vines',
  ]) {
    assert.match(reasonOf(state), /无法用物品直接放置/, state);
  }
  // drops 兜底会拿到“同名方块但不是目标方块”的物品：物品放下只会得到另一个方块，不能误映射。
  for (const [state, blockName] of [
    ['minecraft:water_cauldron[level=2]', 'water_cauldron'],
    ['minecraft:lava_cauldron', 'lava_cauldron'],
    ['minecraft:powder_snow_cauldron[level=1]', 'powder_snow_cauldron'],
    ['minecraft:candle_cake', 'candle_cake'],
    ['minecraft:white_candle_cake', 'white_candle_cake'],
    ['minecraft:big_dripleaf_stem[facing=north]', 'big_dripleaf_stem'],
    ['minecraft:kelp_plant', 'kelp_plant'],
    ['minecraft:bamboo_sapling', 'bamboo_sapling'],
  ] as const) {
    const reason = reasonOf(state);
    assert.match(reason, /无法放出/, state);
    assert.match(reason, new RegExp(blockName), state);
  }
  // 附着的瓜茎由果实长成自动形成，不能由种子直接放置。
  for (const state of [
    'minecraft:attached_pumpkin_stem[facing=north]',
    'minecraft:attached_melon_stem[facing=north]',
  ]) {
    assert.match(reasonOf(state), /附着的方块/, state);
    assert.match(reasonOf(state), /不能由物品直接放置/, state);
  }
  assert.match(reasonOf('minecraft:not_a_real_block'), /不认识/);
  assert.match(reasonOf('minecraft:stone', 'bogus'), /版本/);
});

test('方块状态 → 放置物品：显式非默认 age 拒绝，默认 age 或省略 age 允许（四版本）', () => {
  const versions = ['1.20.1', '1.20.4', '1.21.1', '1.21.4'];
  const crops: Array<{ name: string; nonDefault: string; item: string }> = [
    { name: 'wheat', nonDefault: 'age=7', item: 'wheat_seeds' },
    { name: 'carrots', nonDefault: 'age=1', item: 'carrot' },
    { name: 'potatoes', nonDefault: 'age=7', item: 'potato' },
    { name: 'beetroots', nonDefault: 'age=3', item: 'beetroot_seeds' },
    { name: 'cocoa', nonDefault: 'age=2,facing=north', item: 'cocoa_beans' },
    { name: 'nether_wart', nonDefault: 'age=3', item: 'nether_wart' },
    { name: 'sweet_berry_bush', nonDefault: 'age=3', item: 'sweet_berries' },
    { name: 'pumpkin_stem', nonDefault: 'age=7', item: 'pumpkin_seeds' },
    { name: 'melon_stem', nonDefault: 'age=7', item: 'melon_seeds' },
  ];
  for (const version of versions) {
    for (const crop of crops) {
      const mature = `minecraft:${crop.name}[${crop.nonDefault}]`;
      const rejected = resolvePlaceItem(mature, version);
      assert.ok('reason' in rejected, `${version} ${mature} 应拒绝`);
      assert.match(rejected.reason, /无法复现成熟度/, `${version} ${mature}`);

      const defaultAge = `minecraft:${crop.name}[${crop.nonDefault.replace(/age=\d+/, 'age=0')}]`;
      assert.deepEqual(resolvePlaceItem(defaultAge, version), { item: crop.item }, `${version} ${defaultAge}`);

      const bare = `minecraft:${crop.name}`;
      assert.deepEqual(resolvePlaceItem(bare, version), { item: crop.item }, `${version} ${bare}`);
    }
  }
});

test('方块状态 → 放置物品：数量/成对属性偏离默认拒绝，默认或裸名允许（1.21.4）', () => {
  const allowed: Array<[string, string]> = [
    ['minecraft:candle', 'candle'],
    ['minecraft:candle[candles=1]', 'candle'],
    ['minecraft:white_candle[candles=1]', 'white_candle'],
    ['minecraft:sea_pickle', 'sea_pickle'],
    ['minecraft:sea_pickle[pickles=1]', 'sea_pickle'],
    ['minecraft:turtle_egg', 'turtle_egg'],
    ['minecraft:turtle_egg[eggs=1]', 'turtle_egg'],
    ['minecraft:pink_petals', 'pink_petals'],
    ['minecraft:pink_petals[flower_amount=1]', 'pink_petals'],
    ['minecraft:cake', 'cake'],
    ['minecraft:cake[bites=0]', 'cake'],
    ['minecraft:oak_door', 'oak_door'],
    ['minecraft:oak_door[half=lower]', 'oak_door'],
    ['minecraft:tall_grass[half=lower]', 'tall_grass'],
    ['minecraft:red_bed', 'red_bed'],
    ['minecraft:red_bed[part=foot]', 'red_bed'],
    // stairs/trapdoor 的 half=bottom/top 不属于成对规则，保持既有映射。
    ['minecraft:oak_stairs[facing=east,half=bottom]', 'oak_stairs'],
    ['minecraft:oak_stairs[facing=east,half=top]', 'oak_stairs'],
  ];
  for (const [state, expected] of allowed) {
    assert.deepEqual(resolvePlaceItem(state, '1.21.4'), { item: expected }, state);
  }

  const rejected: Array<[string, RegExp]> = [
    ['minecraft:candle[candles=4]', /candles=4.*默认值 candles=1.*无法复现.*多件物品/],
    ['minecraft:white_candle[candles=2]', /candles=2.*默认值 candles=1.*无法复现.*多件物品/],
    ['minecraft:sea_pickle[pickles=4]', /pickles=4.*默认值 pickles=1.*无法复现.*多件物品/],
    ['minecraft:turtle_egg[eggs=4]', /eggs=4.*默认值 eggs=1.*无法复现.*多件物品/],
    ['minecraft:pink_petals[flower_amount=4]', /flower_amount=4.*默认值 flower_amount=1.*无法复现.*多件物品/],
    ['minecraft:cake[bites=3]', /bites=3.*默认值 bites=0.*无法复现.*多件物品/],
    ['minecraft:oak_door[half=upper]', /half=upper.*默认 half=lower.*无法复现/],
    ['minecraft:tall_grass[half=upper]', /half=upper.*默认 half=lower.*无法复现/],
    ['minecraft:red_bed[part=head]', /part=head.*默认 part=foot.*无法复现/],
  ];
  for (const [state, pattern] of rejected) {
    const result = resolvePlaceItem(state, '1.21.4');
    assert.ok('reason' in result, `${state} 应返回 reason`);
    assert.match(result.reason, pattern, `${state}: ${result.reason}`);
  }
});

test('方块状态 → 放置物品：数量/成对属性规则跨版本覆盖全部相关方块且不误伤默认状态', () => {
  const mcData = createRequire(import.meta.url)('minecraft-data') as (version: string) => {
    blocksArray: Array<{
      name: string;
      states?: Array<{ name: string; values?: string[] }>;
    }>;
  };
  const versions = ['1.20.1', '1.20.4', '1.21.1', '1.21.4'];
  const countDefaults: Readonly<Record<string, string>> = {
    candles: '1',
    pickles: '1',
    eggs: '1',
    flower_amount: '1',
    bites: '0',
  };
  for (const version of versions) {
    let countProps = 0;
    let halfUpperBlocks = 0;
    let partHeadBlocks = 0;
    for (const block of mcData(version).blocksArray) {
      const states = block.states ?? [];
      for (const state of states) {
        const defaultValue = countDefaults[state.name];
        if (defaultValue == null) continue;
        const values = state.values ?? [];
        assert.ok(values.includes(defaultValue), `${version} ${block.name}.${state.name} 应含默认值 ${defaultValue}`);
        const bare = resolvePlaceItem(`minecraft:${block.name}`, version);
        assert.ok('item' in bare, `${version} ${block.name} 裸名不应被数量规则拒绝`);
        const same = `minecraft:${block.name}[${state.name}=${defaultValue}]`;
        assert.deepEqual(resolvePlaceItem(same, version), bare, `${version} ${same}`);
        const nonDefault = values.find((value) => value !== defaultValue);
        assert.ok(nonDefault != null, `${version} ${block.name}.${state.name} 应有多值`);
        const other = `minecraft:${block.name}[${state.name}=${nonDefault}]`;
        const rejected = resolvePlaceItem(other, version);
        assert.ok('reason' in rejected, `${version} ${other} 应拒绝`);
        assert.match(rejected.reason, new RegExp(`${state.name}=${nonDefault}`), `${version} ${other}`);
        assert.match(rejected.reason, new RegExp(`默认值 ${state.name}=${defaultValue}`), `${version} ${other}`);
        assert.match(rejected.reason, /无法复现/, `${version} ${other}`);
        assert.match(rejected.reason, /多件物品/, `${version} ${other}`);
        countProps += 1;
      }
      const halfState = states.find((state) => state.name === 'half');
      if (halfState?.values?.includes('upper')) {
        const bare = resolvePlaceItem(`minecraft:${block.name}`, version);
        const lower = `minecraft:${block.name}[half=lower]`;
        assert.deepEqual(resolvePlaceItem(lower, version), bare, `${version} ${lower}`);
        const upper = `minecraft:${block.name}[half=upper]`;
        const rejected = resolvePlaceItem(upper, version);
        assert.ok('reason' in rejected, `${version} ${upper} 应拒绝`);
        assert.match(rejected.reason, /half=upper/, `${version} ${upper}`);
        assert.match(rejected.reason, /默认 half=lower/, `${version} ${upper}`);
        assert.match(rejected.reason, /无法复现/, `${version} ${upper}`);
        halfUpperBlocks += 1;
      }
      if (halfState?.values?.includes('top')) {
        const bare = resolvePlaceItem(`minecraft:${block.name}`, version);
        for (const value of ['top', 'bottom']) {
          const state = `minecraft:${block.name}[half=${value}]`;
          assert.deepEqual(resolvePlaceItem(state, version), bare, `${version} ${state} 不应受成对规则影响`);
        }
      }
      const partState = states.find((state) => state.name === 'part');
      if (partState?.values?.includes('head')) {
        const bare = resolvePlaceItem(`minecraft:${block.name}`, version);
        const foot = `minecraft:${block.name}[part=foot]`;
        assert.deepEqual(resolvePlaceItem(foot, version), bare, `${version} ${foot}`);
        const head = `minecraft:${block.name}[part=head]`;
        const rejected = resolvePlaceItem(head, version);
        assert.ok('reason' in rejected, `${version} ${head} 应拒绝`);
        assert.match(rejected.reason, /part=head/, `${version} ${head}`);
        assert.match(rejected.reason, /默认 part=foot/, `${version} ${head}`);
        assert.match(rejected.reason, /无法复现/, `${version} ${head}`);
        partHeadBlocks += 1;
      }
    }
    assert.equal(countProps, 21, `${version} 应含 21 个数量属性方块，实际 ${countProps}`);
    assert.ok(halfUpperBlocks >= 22, `${version} 应含至少 22 个带 half=upper 的方块，实际 ${halfUpperBlocks}`);
    assert.equal(partHeadBlocks, 16, `${version} 应含 16 个床方块，实际 ${partHeadBlocks}`);
  }
});

test('方块状态 → 放置物品：melon_stem / pumpkin_stem 跨版本映射种子，attached_* 跨版本全部拒绝', () => {
  const mcData = createRequire(import.meta.url)('minecraft-data') as (version: string) => {
    blocksArray: Array<{ name: string }>;
  };
  const versions = ['1.20.1', '1.20.4', '1.21.1', '1.21.4'];
  for (const version of versions) {
    for (const [name, item] of [
      ['melon_stem', 'melon_seeds'],
      ['pumpkin_stem', 'pumpkin_seeds'],
    ] as const) {
      assert.deepEqual(resolvePlaceItem(`minecraft:${name}`, version), { item }, `${version} ${name}`);
      assert.deepEqual(resolvePlaceItem(`minecraft:${name}[age=0]`, version), { item }, `${version} ${name}[age=0]`);
    }
    const attachedNames: string[] = [];
    for (const block of mcData(version).blocksArray) {
      if (!block.name.startsWith('attached_')) continue;
      attachedNames.push(block.name);
      const result = resolvePlaceItem(block.name, version);
      assert.ok('reason' in result, `${version} ${block.name} 应拒绝`);
      assert.match(result.reason, /不能由物品直接放置/, `${version} ${block.name}`);
    }
    assert.ok(attachedNames.includes('attached_pumpkin_stem'), `${version} 数据应含 attached_pumpkin_stem`);
    assert.ok(attachedNames.includes('attached_melon_stem'), `${version} 数据应含 attached_melon_stem`);
  }
});

test('方块状态 → 放置物品：所有 *_candle_cake 与所有带 age 方块的非默认 age 跨版本拒绝', () => {
  const mcData = createRequire(import.meta.url)('minecraft-data') as (version: string) => {
    blocksArray: Array<{
      name: string;
      states?: Array<{ name: string; values?: string[] }>;
    }>;
  };
  const versions = ['1.20.1', '1.20.4', '1.21.1', '1.21.4'];
  for (const version of versions) {
    let candleCakes = 0;
    let ageBlocks = 0;
    for (const block of mcData(version).blocksArray) {
      if (block.name === 'candle_cake' || block.name.endsWith('_candle_cake')) {
        candleCakes += 1;
        const result = resolvePlaceItem(block.name, version);
        assert.ok('reason' in result, `${version} ${block.name} 应拒绝`);
        assert.match(result.reason, /无法放出/, `${version} ${block.name}`);
      }
      const ageState = (block.states ?? []).find((state) => state.name === 'age');
      if (ageState == null) continue;
      const nonDefault = (ageState.values ?? []).find((value) => value !== '0');
      if (nonDefault == null) continue;
      ageBlocks += 1;
      const mature = `minecraft:${block.name}[age=${nonDefault}]`;
      const result = resolvePlaceItem(mature, version);
      assert.ok('reason' in result, `${version} ${mature} 应拒绝`);
      assert.match(result.reason, /无法复现成熟度/, `${version} ${mature}`);
    }
    assert.ok(candleCakes >= 17, `${version} 应含至少 17 种 candle_cake，实际 ${candleCakes}`);
    assert.ok(ageBlocks >= 15, `${version} 应含至少 15 种带 age 方块，实际 ${ageBlocks}`);
  }
});

test('声明状态子集比较：蓝图只写 facing=east 时，世界自动 shape=outer_left 仍算已满足', () => {
  const raw = 'minecraft:oak_stairs[facing=east]';
  const full = 'minecraft:oak_stairs[facing=east,half=bottom,shape=straight,waterlogged=false]';
  const outer = 'minecraft:oak_stairs[facing=east,half=bottom,shape=outer_left,waterlogged=false]';
  // 规划只看原始声明状态，不看 fullState：世界自动算出 outer_left 也必须判为已满足，不能标记 clear。
  const satisfied = planBuild([{ x: 0, y: 1, z: 0, state: raw, fullState: full }], {
    world: airWorld({ '0,0,0': STONE, '0,1,0': { state: outer, solid: true } }),
    inventory: {},
    mcVersion: '1.21.4',
  });
  assert.equal(satisfied.steps.length, 0);
  assert.equal(satisfied.counts.satisfied, 1);
  assert.equal(satisfied.counts.toDig, 0);

  const wrongFacing = planBuild([{ x: 0, y: 1, z: 0, state: raw }], {
    world: airWorld({
      '0,0,0': STONE,
      '0,1,0': {
        state: 'minecraft:oak_stairs[facing=west,half=bottom,shape=outer_left,waterlogged=false]',
        solid: true,
      },
    }),
    inventory: { oak_stairs: 1 },
    mcVersion: '1.21.4',
  });
  assert.equal(wrongFacing.steps.length, 1);
  assert.equal(wrongFacing.steps[0].clear, true);
  assert.equal(wrongFacing.counts.satisfied, 0);
});

test('声明状态显式写了 shape=straight 时按显式值比较：世界 outer_left 不满足', () => {
  const explicit = 'minecraft:oak_stairs[facing=east,shape=straight]';
  const outer = 'minecraft:oak_stairs[facing=east,half=bottom,shape=outer_left,waterlogged=false]';
  const plan = planBuild([{ x: 0, y: 1, z: 0, state: explicit }], {
    world: airWorld({ '0,0,0': STONE, '0,1,0': { state: outer, solid: true } }),
    inventory: { oak_stairs: 1 },
    mcVersion: '1.21.4',
  });
  assert.equal(plan.steps.length, 1);
  assert.equal(plan.steps[0].clear, true);
  assert.equal(plan.counts.satisfied, 0);

  const sameExplicit = planBuild([{ x: 0, y: 1, z: 0, state: 'minecraft:oak_stairs[facing=east,shape=outer_left]' }], {
    world: airWorld({ '0,0,0': STONE, '0,1,0': { state: outer, solid: true } }),
    inventory: {},
    mcVersion: '1.21.4',
  });
  assert.equal(sameExplicit.steps.length, 0);
  assert.equal(sameExplicit.counts.satisfied, 1);

  // 蓝图显式声明的其它属性同样必须一致。
  const declared = 'minecraft:oak_stairs[facing=east,half=bottom,shape=straight,waterlogged=false]';
  for (const props of [
    'facing=west,half=bottom,shape=straight,waterlogged=false',
    'facing=east,half=top,shape=straight,waterlogged=false',
    'facing=east,half=bottom,shape=inner_left,waterlogged=false',
    'facing=east,half=bottom,shape=straight,waterlogged=true',
  ]) {
    const diff = planBuild([{ x: 0, y: 1, z: 0, state: declared }], {
      world: airWorld({ '0,0,0': STONE, '0,1,0': { state: `minecraft:oak_stairs[${props}]`, solid: true } }),
      inventory: { oak_stairs: 1 },
      mcVersion: '1.21.4',
    });
    assert.equal(diff.steps.length, 1, `${props} 与显式声明的属性不一致时应需放置`);
    assert.equal(diff.counts.satisfied, 0);
  }
});

test('planner：按 resolver 解析物品统计，不支持状态跳过并继续其它格', () => {
  const plan = planBuild(
    [
      { x: 0, y: 1, z: 0, state: 'minecraft:oak_wall_hanging_sign[facing=north]' },
      { x: 1, y: 1, z: 0, state: 'minecraft:potted_poppy' },
      { x: 2, y: 1, z: 0, state: 'minecraft:wheat[age=0]' },
    ],
    {
      world: airWorld({ '0,0,0': STONE, '1,0,0': STONE, '2,0,0': STONE }),
      inventory: { oak_hanging_sign: 1, wheat_seeds: 1 },
      mcVersion: '1.21.4',
    },
  );
  assert.deepEqual(
    plan.steps.map((step) => [step.x, step.item]),
    [
      [0, 'oak_hanging_sign'],
      [2, 'wheat_seeds'],
    ],
  );
  assert.equal(plan.skipped.length, 1);
  assert.equal(plan.skipped[0].state, 'minecraft:potted_poppy');
  assert.match(plan.skipped[0].reason, /多件物品/);
  assert.deepEqual(plan.missing, []);
});

test('planner：含方块实体的格子先于世界状态判断跳过，其它格照常规划', () => {
  const sign = 'minecraft:oak_sign[rotation=0,waterlogged=false]';
  const plan = planBuild(
    [
      { x: 0, y: 1, z: 0, state: sign, entity: '{"Text1":"hello"}' },
      { x: 1, y: 1, z: 0, state: sign, entity: '{"Text1":"world"}' },
      { x: 2, y: 1, z: 0, state: 'minecraft:stone' },
    ],
    {
      world: airWorld({
        '0,0,0': STONE,
        '0,1,0': { state: sign, solid: false }, // 世界已满足也不能当 satisfied
        '1,0,0': STONE,
        '1,1,0': null, // 未加载也不能当“区块未加载”报
        '2,0,0': STONE,
      }),
      inventory: { stone: 1 },
      mcVersion: '1.21.4',
    },
  );
  assert.deepEqual(
    plan.steps.map((step) => [step.x, step.item]),
    [[2, 'stone']],
  );
  assert.equal(plan.counts.satisfied, 0);
  assert.equal(plan.skipped.length, 2);
  for (const skipped of plan.skipped) {
    assert.match(skipped.reason, /方块实体/);
    assert.match(skipped.reason, /逐块模式无法保留/);
  }
  assert.deepEqual(plan.missing, []);
});

test('裸 cave_air / void_air 视为空气：不标记 clear、可挖、不跳过', () => {
  assert.equal(isAirState('cave_air'), true);
  assert.equal(isAirState('void_air'), true);
  assert.equal(isAirState('minecraft:cave_air'), true);
  for (const state of ['cave_air', 'void_air']) {
    const current: WorldCell = { state, solid: false };
    const plan = planBuild([{ x: 0, y: 1, z: 0, state: 'minecraft:stone' }], {
      world: airWorld({ '0,0,0': STONE, '0,1,0': current }),
      inventory: { stone: 1 },
      mcVersion: '1.21.4',
    });
    assert.equal(plan.steps.length, 1, `${state} 应生成步骤`);
    assert.equal(plan.steps[0].clear, false, `${state} 不该标记 clear`);
    assert.equal(plan.counts.toDig, 0);
    // 自定义规则说不可挖也不该跳过：裸空气名同样先被认成空气。
    const strict = planBuild([{ x: 0, y: 1, z: 0, state: 'minecraft:stone' }], {
      world: airWorld({ '0,0,0': STONE, '0,1,0': current }),
      inventory: { stone: 1 },
      mcVersion: '1.21.4',
      diggable: () => false,
    });
    assert.equal(strict.steps.length, 1, `${state} 不应触发“现有方块不可挖”`);
    assert.equal(strict.skipped.length, 0);
  }
});
