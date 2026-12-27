/** 落地垫反射：落点检测、垫具选择、维度闸门。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { findLandingSurface, mlgWithBest, needsMlg, planMlg } from '../src/body/mlg.ts';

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

test('落地垫：竖直速度读不到不当作没在掉，按落差点照常给方案', () => {
  const blocks = new Map<string, string>();
  blocks.set('0,9,0', 'stone');
  const bot = makeBot({ blocks, items: ['water_bucket'] });
  delete bot.entity.velocity;
  assert.equal(planMlg(bot)?.item, 'water_bucket');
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

test('落地垫：血量读不到不套血量依赖捷径，按可靠性/伤害档位照常选', () => {
  const blocks = new Map<string, string>();
  blocks.set('0,9,0', 'red_bed');
  const position = { x: 0.5, y: 30, z: 0.5 };
  // 落差 20 格 → 17 伤害，落点是床已减半（8.5）；再放一张床几乎不改善。
  const known = makeBot({ blocks, items: ['red_bed'], position });
  assert.equal(planMlg(known), null, '血量 20：落点与垫具差不了多少，不消耗物品（既有捷径）');
  const unknown = makeBot({ blocks, items: ['red_bed'], position });
  delete unknown.health;
  assert.equal(planMlg(unknown)?.item, 'red_bed', '血量未知：不当满血、不套捷径，照常给出方案');
});

test('落地垫：落点方块读不到时不猜落点也不消耗垫具', () => {
  const bot = makeBot({ items: ['water_bucket'] });
  bot.blockAt = () => null;
  assert.equal(findLandingSurface(bot), null, '方块不可读不猜落点');
  assert.equal(planMlg(bot), null, '读不到落点不给方案');
  assert.equal(needsMlg(bot), false);
});

/**
 * 触发落地水执行体的假 bot：从 70 格下落，落点 stone 在 y=60（落差 9 够 mlg）。
 * 水桶激活时按 placeAt 放水（null = 实际水源与记录的放置格错位）；桶激活时
 * 按 lookAt 目标格收水并记录 bucketTargets。
 */
function fallingWaterBot(options: {
  naturalWater?: { x: number; y: number; z: number };
  placeAt: { x: number; y: number; z: number } | null;
}): { bot: any; blocks: Map<string, any> } {
  const blocks = new Map<string, any>();
  const posOf = (x: number, y: number, z: number): any => ({
    x,
    y,
    z,
    offset: (dx: number, dy: number, dz: number) => ({ x: x + dx, y: y + dy, z: z + dz }),
  });
  const setBlock = (x: number, y: number, z: number, name: string, metadata = 0): void => {
    blocks.set(`${x},${y},${z}`, {
      name,
      metadata,
      position: posOf(x, y, z),
      boundingBox: name === 'stone' ? 'block' : 'empty',
    });
  };
  setBlock(0, 60, 0, 'stone');
  if (options.naturalWater != null) {
    setBlock(options.naturalWater.x, options.naturalWater.y, options.naturalWater.z, 'water', 0);
  }
  const slots: any[] = new Array(46).fill(null);
  slots[36] = { name: 'water_bucket', count: 1, slot: 36 };
  slots[37] = { name: 'bucket', count: 1, slot: 37 };
  const bot: any = {
    entity: {
      position: { x: 0.5, y: 70, z: 0.5 },
      velocity: { x: 0, y: -1.2, z: 0 },
      width: 0.6,
      eyeHeight: 1.62,
      onGround: false,
      isInWater: false,
    },
    game: { minY: -64, dimension: 'minecraft:overworld' },
    health: 20,
    inventory: { slots, items: () => slots.slice(5, 46).filter((entry) => entry != null) },
    heldItem: null,
    equipped: [] as string[],
    lookTargets: [] as Array<{ x: number; y: number; z: number }>,
    bucketTargets: [] as Array<{ x: number; y: number; z: number }>,
    equip: async (item: any) => {
      bot.heldItem = item;
      bot.equipped.push(item.name);
    },
    lookAt: async (target: { x: number; y: number; z: number }) => {
      bot.lookTargets.push(target);
    },
    activateItem: () => {
      if (bot.heldItem?.name === 'water_bucket') {
        if (options.placeAt != null) {
          setBlock(options.placeAt.x, options.placeAt.y, options.placeAt.z, 'water', 0);
        }
        // 落地水把身体送进水里/水面：让执行体继续走回收流程，不再重复发水。
        bot.entity.isInWater = true;
      } else if (bot.heldItem?.name === 'bucket') {
        const target = bot.lookTargets.at(-1);
        if (target == null) return;
        const cell = { x: Math.floor(target.x), y: Math.floor(target.y), z: Math.floor(target.z) };
        bot.bucketTargets.push(cell);
        const block = blocks.get(`${cell.x},${cell.y},${cell.z}`);
        if (block?.name === 'water' && Number(block?.metadata ?? 1) === 0) {
          blocks.delete(`${cell.x},${cell.y},${cell.z}`);
        }
      }
    },
    waitForTicks: async () => {
      bot.entity.position.y -= 1;
    },
    getControlState: () => false,
    blockAt: (position: { x: number; y: number; z: number }) => {
      const key = `${Math.floor(position.x)},${Math.floor(position.y)},${Math.floor(position.z)}`;
      return (
        blocks.get(key) ?? { name: 'air', boundingBox: 'empty', position: posOf(position.x, position.y, position.z) }
      );
    },
  };
  return { bot, blocks };
}

test('落地水回收：实际放置格与附近自然水源同时存在时，只回收放置格水源', async () => {
  const placement = { x: 0, y: 61, z: 0 };
  const { bot, blocks } = fallingWaterBot({
    naturalWater: { x: 2, y: 61, z: 0 },
    placeAt: placement,
  });
  assert.equal(await mlgWithBest(bot), true);
  assert.deepEqual(bot.bucketTargets, [placement], '桶只对准这次实际放置格');
  assert.equal(blocks.get('0,61,0'), undefined, '放置格的水源被收回');
  assert.equal(blocks.get('2,61,0')?.name, 'water', '附近原有自然水源不被误收');
});

test('落地水回收：放置格与水源错位时不误收附近原有自然水源', async () => {
  const { bot, blocks } = fallingWaterBot({
    naturalWater: { x: 2, y: 61, z: 0 },
    placeAt: null, // 服务端没有把水放进记录的放置格
  });
  assert.equal(await mlgWithBest(bot), true, '放置动作完成即算成功，回收跳过');
  assert.deepEqual(bot.bucketTargets, [], '不对附近自然水源用桶');
  assert.equal(bot.equipped.includes('bucket'), false, '不装备空桶去收自然水');
  assert.equal(blocks.get('2,61,0')?.name, 'water', '附近原有自然水源保持原样');
});
