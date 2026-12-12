/** 落地垫反射：落点检测、垫具选择、维度闸门。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { findLandingSurface, needsMlg, planMlg } from '../src/body/mlg.ts';

interface FakeBlock {
  name: string;
  position: { x: number; y: number; z: number };
  boundingBox: string;
}

const AIR = 'empty';

function makeBot(options: {
  position?: { x: number; y: number; z: number };
  velocityY?: number;
  inWater?: boolean;
  items?: string[];
  blocks?: Map<string, string>;
  dimension?: string;
  sneaking?: boolean;
}): any {
  const blocks = options.blocks ?? new Map<string, string>();
  const items = (options.items ?? []).map((name, index) => ({ name, count: 1, slot: 36 + index }));
  return {
    entity: {
      position: options.position ?? { x: 0.5, y: 20, z: 0.5 },
      velocity: { x: 0, y: options.velocityY ?? -1.2, z: 0 },
      width: 0.6,
      isInWater: options.inWater ?? false,
      onGround: false,
    },
    game: { minY: -64, dimension: options.dimension ?? 'minecraft:overworld' },
    health: 20,
    inventory: { items: () => items },
    getControlState: (name: string) => (name === 'sneak' ? options.sneaking === true : false),
    blockAt: (position: { x: number; y: number; z: number }): FakeBlock | null => {
      const key = `${position.x},${position.y},${position.z}`;
      const name = blocks.get(key);
      if (name == null) {
        // 没写的就是空气，但只在一定范围内返回，模拟未加载区块返回 null。
        if (position.y < -10) return null;
        return { name: 'air', position, boundingBox: AIR };
      }
      return { name, position, boundingBox: name === 'air' ? AIR : name === 'water' ? AIR : 'block' };
    },
  };
}

test('落地垫：找到脚下最高的可落方块', () => {
  const blocks = new Map<string, string>();
  for (let y = 10; y < 20; y += 1) blocks.set(`0,${y},0`, 'air');
  blocks.set('0,9,0', 'stone');
  const bot = makeBot({ blocks });
  const landing = findLandingSurface(bot);
  assert.equal(landing?.position.y, 9);
});

test('落地垫：水是落点，倍率为 0，不需要再放水', () => {
  const blocks = new Map<string, string>();
  blocks.set('0,12,0', 'water');
  blocks.set('0,9,0', 'stone');
  const bot = makeBot({ blocks, items: ['water_bucket'] });
  assert.equal(findLandingSurface(bot)?.position.y, 12);
  assert.equal(planMlg(bot), null);
  assert.equal(needsMlg(bot), false);
});

test('落地垫：够高 + 有水桶才触发水桶方案', () => {
  const blocks = new Map<string, string>();
  blocks.set('0,9,0', 'stone');
  const plan = planMlg(makeBot({ blocks, items: ['water_bucket'] }));
  assert.equal(plan?.item, 'water_bucket');
  assert.equal(needsMlg(makeBot({ blocks, items: ['bucket'] })), false);
});

test('落地垫：落差不够、已入水、不在下落都不触发', () => {
  const near = new Map<string, string>();
  near.set('0,17,0', 'stone');
  assert.equal(needsMlg(makeBot({ blocks: near, items: ['water_bucket'] })), false);

  const blocks = new Map<string, string>();
  blocks.set('0,9,0', 'stone');
  assert.equal(needsMlg(makeBot({ blocks, items: ['water_bucket'], inWater: true })), false);
  assert.equal(needsMlg(makeBot({ blocks, items: ['water_bucket'], velocityY: -0.2 })), false);
});

test('落地垫：干草落点只减 80%，高落差时仍然值得用水', () => {
  const blocks = new Map<string, string>();
  blocks.set('0,9,0', 'hay_block');
  const plan = planMlg(makeBot({ blocks, items: ['water_bucket'], position: { x: 0.5, y: 30, z: 0.5 } }));
  assert.equal(plan?.item, 'water_bucket');
  assert.equal(plan?.multiplier, 0.2);
});

test('落地垫：下界禁水，但细雪桶可用', () => {
  const blocks = new Map<string, string>();
  blocks.set('0,9,0', 'stone');
  const water = makeBot({ blocks, items: ['water_bucket'], dimension: 'minecraft:the_nether' });
  assert.equal(planMlg(water), null);
  const snow = makeBot({ blocks, items: ['powder_snow_bucket'], dimension: 'the_nether' });
  assert.equal(planMlg(snow)?.item, 'powder_snow_bucket');
});

test('落地垫：粘液块不潜行才免伤，潜行按全额算', () => {
  const blocks = new Map<string, string>();
  blocks.set('0,9,0', 'slime_block');
  const soft = makeBot({ blocks, items: ['water_bucket'] });
  assert.equal(planMlg(soft), null);
  const hard = makeBot({ blocks, items: ['water_bucket'], sneaking: true });
  assert.equal(planMlg(hard)?.item, 'water_bucket');
});
