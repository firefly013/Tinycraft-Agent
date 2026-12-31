/** 落地垫反射：落点检测、垫具选择、状态排除、真实成功判定、取消与并发约束。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { findLandingSurface, freezeBody, mlgWithBest, needsMlg, planMlg } from '../src/body/mlg.ts';
import { navigatorFor } from '../src/body/navigator.ts';
import { createFakeNavigatorFixture } from './navigator_fake.ts';

const mcData = createRequire(import.meta.url)('minecraft-data')('1.21.4');

const AIR = 'empty';

function defaultBoundingBox(name: string): string {
  return name === 'water' || name === 'flowing_water' || name === 'powder_snow' ? AIR : 'block';
}

function makeBlockAt(blocks: Map<string, any>): (position: { x: number; y: number; z: number }) => any {
  return (position: { x: number; y: number; z: number }): any => {
    const fx = Math.floor(position.x);
    const fy = Math.floor(position.y);
    const fz = Math.floor(position.z);
    const key = `${fx},${fy},${fz}`;
    const entry = blocks.get(key);
    const cellPos = { x: fx, y: fy, z: fz };
    if (entry == null) return { name: 'air', position: cellPos, boundingBox: AIR };
    if (typeof entry === 'string') {
      return { name: entry, position: cellPos, boundingBox: entry === 'air' ? AIR : defaultBoundingBox(entry) };
    }
    return {
      ...entry,
      position: entry.position ?? cellPos,
      boundingBox: entry.boundingBox ?? defaultBoundingBox(String(entry.name)),
    };
  };
}

function makeBot(options: {
  position?: { x: number; y: number; z: number };
  velocityY?: number | null;
  inWater?: boolean;
  inLava?: boolean;
  inWeb?: boolean;
  onGround?: boolean;
  items?: string[];
  blocks?: Map<string, any>;
  dimension?: string;
  sneaking?: boolean;
  gameMode?: string;
  elytraFlying?: boolean;
  onClimbable?: boolean;
}): any {
  const blocks = options.blocks ?? new Map<string, any>();
  const items = (options.items ?? []).map((name, index) => ({ name, count: 1, slot: 36 + index }));
  const entity: any = {
    position: options.position ?? { x: 0.5, y: 20, z: 0.5 },
    width: 0.6,
    height: 1.8,
    eyeHeight: 1.62,
    onGround: options.onGround ?? false,
    isInWater: options.inWater ?? false,
    isInLava: options.inLava ?? false,
    isInWeb: options.inWeb ?? false,
    isInPowderSnow: false,
    elytraFlying: options.elytraFlying ?? false,
    effects: {},
    onClimbable: options.onClimbable ?? false,
  };
  if (options.velocityY !== null) entity.velocity = { x: 0, y: options.velocityY ?? -0.717, z: 0 };
  return {
    entity,
    registry: mcData,
    game: {
      minY: -64,
      dimension: options.dimension ?? 'minecraft:overworld',
      gameMode: options.gameMode ?? 'survival',
    },
    health: 20,
    vehicle: null,
    inventory: { items: () => items },
    getControlState: (name: string) => (name === 'sneak' ? options.sneaking === true : false),
    blockAt: makeBlockAt(blocks),
  };
}

test('落地垫：找到脚下最高的可落方块', () => {
  const blocks = new Map<string, any>();
  for (let y = 10; y < 20; y += 1) blocks.set(`0,${y},0`, 'air');
  blocks.set('0,9,0', 'stone');
  const bot = makeBot({ blocks });
  const landing = findLandingSurface(bot);
  assert.equal(landing?.position.y, 9);
});

test('落地垫：水是落点，倍率为 0，不需要再放水', () => {
  const blocks = new Map<string, any>();
  blocks.set('0,12,0', 'water');
  blocks.set('0,9,0', 'stone');
  const bot = makeBot({ blocks, items: ['water_bucket'] });
  assert.equal(findLandingSurface(bot)?.position.y, 12);
  assert.equal(planMlg(bot), null);
  assert.equal(needsMlg(bot), false);
});

test('落地垫：够高 + 有水桶才触发水桶方案', () => {
  const blocks = new Map<string, any>();
  blocks.set('0,9,0', 'stone');
  const plan = planMlg(makeBot({ blocks, items: ['water_bucket'] }));
  assert.equal(plan?.item, 'water_bucket');
  assert.equal(plan?.multiplier, null, '表外落点倍率未知，不伪造成 1');
  assert.equal(needsMlg(makeBot({ blocks, items: ['bucket'] })), false);
});

test('落地垫：落差不够、已入水、不在下落都不触发', () => {
  const near = new Map<string, any>();
  near.set('0,17,0', 'stone');
  assert.equal(needsMlg(makeBot({ blocks: near, items: ['water_bucket'] })), false);

  const blocks = new Map<string, any>();
  blocks.set('0,9,0', 'stone');
  assert.equal(needsMlg(makeBot({ blocks, items: ['water_bucket'], inWater: true })), false);
  assert.equal(needsMlg(makeBot({ blocks, items: ['water_bucket'], velocityY: 0.2 })), false);
  assert.equal(needsMlg(makeBot({ blocks, items: ['water_bucket'], onGround: true })), false);
});

test('落地垫：真实 4 格坠落速度 -0.717 触发（原版 ceil 结算 1 点伤害）', () => {
  const blocks = new Map<string, any>();
  blocks.set('0,60,0', 'stone');
  // 落点在 y=60，格子顶面 y=61；脚在 y=65 → 落差 4 格 → ceil(4-3)=1 点伤害。
  const bot = makeBot({ blocks, items: ['water_bucket'], position: { x: 0.5, y: 65, z: 0.5 }, velocityY: -0.717 });
  assert.equal(planMlg(bot)?.item, 'water_bucket');
  assert.equal(needsMlg(bot), true);
});

test('落地垫：摔落伤害按 ceil 边界判定（3 整不触发，3.01/3.5/4.0 触发）', () => {
  const blocks = new Map<string, any>();
  blocks.set('0,9,0', 'stone'); // 落点顶面 y=10
  const at = (y: number): any =>
    makeBot({ blocks, items: ['water_bucket'], position: { x: 0.5, y, z: 0.5 }, velocityY: -0.717 });
  assert.equal(planMlg(at(13)), null, '落差 3.0 整无伤，不消耗垫具');
  assert.equal(planMlg(at(13.01))?.item, 'water_bucket', '落差 3.01 已造成 1 点伤害');
  assert.equal(planMlg(at(13.5))?.item, 'water_bucket', '落差 3.5 造成 1 点伤害');
  assert.equal(planMlg(at(14))?.item, 'water_bucket', '落差 4.0 造成 1 点伤害');
});

test('落地垫：速度未知不当作没在掉，向下缓慢移动也按物理落差判定', () => {
  const blocks = new Map<string, any>();
  blocks.set('0,9,0', 'stone');
  const unknown = makeBot({ blocks, items: ['water_bucket'], velocityY: null });
  assert.equal(planMlg(unknown)?.item, 'water_bucket');
  assert.equal(planMlg(makeBot({ blocks, items: ['water_bucket'], velocityY: -0.2 }))?.item, 'water_bucket');
});

test('落地垫：非坠落/不会积累摔落伤害的状态在 planMlg 内统一排除', () => {
  const blocks = new Map<string, any>();
  blocks.set('0,9,0', 'stone');
  const base = (): any => makeBot({ blocks, items: ['water_bucket'] });
  const expectNone = (label: string, mutate: (bot: any) => void): void => {
    const bot = base();
    mutate(bot);
    assert.equal(planMlg(bot), null, label);
  };

  expectNone('onGround', (bot) => {
    bot.entity.onGround = true;
  });
  expectNone('inWater', (bot) => {
    bot.entity.isInWater = true;
  });
  expectNone('inLava', (bot) => {
    bot.entity.isInLava = true;
  });
  expectNone('isInWeb', (bot) => {
    bot.entity.isInWeb = true;
  });
  expectNone('elytraFlying', (bot) => {
    bot.entity.elytraFlying = true;
  });
  expectNone('powder snow state flag', (bot) => {
    bot.entity.isInPowderSnow = true;
  });
  expectNone('bot.vehicle 骑乘', (bot) => {
    bot.vehicle = { id: 99 };
  });
  expectNone('entity.vehicle 骑乘', (bot) => {
    bot.entity.vehicle = { id: 99 };
  });
  expectNone('creative', (bot) => {
    bot.game.gameMode = 'creative';
  });
  expectNone('spectator', (bot) => {
    bot.game.gameMode = 'spectator';
  });
  expectNone('levitation effect', (bot) => {
    const id = mcData.effectsByName.Levitation.id;
    bot.entity.effects[id] = { id, amplifier: 0, duration: 100 };
  });
  expectNone('slow falling effect', (bot) => {
    const id = mcData.effectsByName.SlowFalling.id;
    bot.entity.effects[id] = { id, amplifier: 0, duration: 100 };
  });
  expectNone('entity.onClimbable', (bot) => {
    bot.entity.onClimbable = true;
  });
  expectNone('upward velocity', (bot) => {
    bot.entity.velocity.y = 0.2;
  });
});

test('落地垫：身体相交格的蛛网/细雪/水不触发', () => {
  const blocks = new Map<string, any>();
  blocks.set('0,9,0', 'stone');
  // 头部格（y=21，身体高 1.8）放这些方块，避免被 findLandingSurface 当作落点本身挡住。
  for (const [name, metadata] of [
    ['cobweb', 0],
    ['powder_snow', 0],
    ['water', 0],
  ] as const) {
    const map = new Map(blocks);
    map.set('0,21,0', { name, metadata, boundingBox: AIR });
    const bot = makeBot({ blocks: map, items: ['water_bucket'], position: { x: 0.5, y: 20, z: 0.5 } });
    assert.equal(planMlg(bot), null, `身体格是 ${name} 时不触发`);
  }
});

test('落地垫：可攀爬方块不触发（梯子/藤蔓/脚手架/洞穴藤蔓/缠怨藤/垂泪藤/大型垂滴叶）', () => {
  const clothable = [
    'ladder',
    'vine',
    'scaffolding',
    'cave_vines',
    'cave_vines_plant',
    'twisting_vines',
    'twisting_vines_plant',
    'weeping_vines',
    'weeping_vines_plant',
    'big_dripleaf',
    'big_dripleaf_stem',
  ];
  for (const name of clothable) {
    const blocks = new Map<string, any>();
    blocks.set('0,9,0', 'stone');
    blocks.set('0,20,0', { name, boundingBox: name === 'scaffolding' ? 'block' : AIR });
    const bot = makeBot({ blocks, items: ['water_bucket'], position: { x: 0.5, y: 20, z: 0.5 } });
    assert.equal(planMlg(bot), null, name);
  }
  // 梯子上方打开且朝向相同的活板门也可攀爬；关闭或朝向不同不排除。
  const makeTrapdoorBot = (open: boolean, trapdoorFacing: string, ladderFacing: string): any => {
    const blocks = new Map<string, any>();
    blocks.set('0,9,0', 'stone');
    blocks.set('0,19,0', { name: 'ladder', boundingBox: AIR, _properties: { facing: ladderFacing } });
    blocks.set('0,20,0', {
      name: 'oak_trapdoor',
      boundingBox: AIR,
      _properties: { open, facing: trapdoorFacing },
    });
    return makeBot({ blocks, items: ['water_bucket'], position: { x: 0.5, y: 20.5, z: 0.5 } });
  };
  assert.equal(planMlg(makeTrapdoorBot(true, 'north', 'north')), null, '打开且同向活板门可攀爬');
  assert.equal(planMlg(makeTrapdoorBot(false, 'north', 'north'))?.item, 'water_bucket', '关闭的活板门不算可攀爬');
  assert.equal(planMlg(makeTrapdoorBot(true, 'east', 'north'))?.item, 'water_bucket', '朝向不同的活板门不算可攀爬');
});

test('落地垫：干草落点只减 80%，高落差时仍然值得用水', () => {
  const blocks = new Map<string, any>();
  blocks.set('0,9,0', 'hay_block');
  const plan = planMlg(makeBot({ blocks, items: ['water_bucket'], position: { x: 0.5, y: 30, z: 0.5 } }));
  assert.equal(plan?.item, 'water_bucket');
  assert.equal(plan?.multiplier, 0.2);
});

test('落地垫：下界禁水，但细雪桶可用', () => {
  const blocks = new Map<string, any>();
  blocks.set('0,9,0', 'stone');
  const water = makeBot({ blocks, items: ['water_bucket'], dimension: 'minecraft:the_nether' });
  assert.equal(planMlg(water), null);
  const snow = makeBot({ blocks, items: ['powder_snow_bucket'], dimension: 'the_nether' });
  assert.equal(planMlg(snow)?.item, 'powder_snow_bucket');
});

test('落地垫：粘液块不潜行才免伤，潜行或潜行状态未知按全额算', () => {
  const blocks = new Map<string, any>();
  blocks.set('0,9,0', 'slime_block');
  const soft = makeBot({ blocks, items: ['water_bucket'] });
  assert.equal(planMlg(soft), null);
  const hard = makeBot({ blocks, items: ['water_bucket'], sneaking: true });
  assert.equal(planMlg(hard)?.item, 'water_bucket');
  const unknown = makeBot({ blocks, items: ['water_bucket'] });
  delete unknown.getControlState;
  assert.equal(planMlg(unknown)?.item, 'water_bucket', '潜行状态读不到不能假设不在潜行');
});

test('落地垫：血量读不到不套血量依赖捷径，按可靠性/伤害档位照常选', () => {
  const blocks = new Map<string, any>();
  blocks.set('0,9,0', 'stone');
  const position = { x: 0.5, y: 30, z: 0.5 };
  const known = makeBot({ blocks, items: ['hay_block', 'red_bed'], position });
  assert.equal(planMlg(known)?.item, 'hay_block');
  const unknown = makeBot({ blocks, items: ['hay_block', 'red_bed'], position });
  delete unknown.health;
  assert.equal(planMlg(unknown)?.item, 'hay_block', '血量未知：不当满血、照常选可靠垫具');
});

test('落地垫：落点方块读不到时不猜落点也不消耗垫具', () => {
  const bot = makeBot({ items: ['water_bucket'] });
  bot.blockAt = () => null;
  assert.equal(findLandingSurface(bot), null, '方块不可读不猜落点');
  assert.equal(planMlg(bot), null, '读不到落点不给方案');
  assert.equal(needsMlg(bot), false);
});

test('落地垫：第一块非空气是岩浆时放弃（不浪费垫具）', () => {
  const blocks = new Map<string, any>();
  blocks.set('0,12,0', 'lava');
  blocks.set('0,9,0', 'stone');
  const bot = makeBot({ blocks, items: ['water_bucket'] });
  assert.equal(findLandingSurface(bot), null);
  assert.equal(planMlg(bot), null);
});

test('落地垫：形状不可读的方块按落点保守处理，不跳过；不可读列不猜下面', () => {
  const bot = makeBot({ items: ['water_bucket'] });
  bot.blockAt = (p: { x: number; y: number; z: number }): any =>
    p.y === 9 ? { name: 'stone', position: p } : { name: 'air', position: p, boundingBox: AIR };
  assert.equal(findLandingSurface(bot)?.position.y, 9, '无 boundingBox 不当作可穿过');
  assert.equal(planMlg(bot)?.item, 'water_bucket', '落点倍率未知按最坏触发垫具');

  const gap = makeBot({ items: ['water_bucket'] });
  gap.blockAt = (p: { x: number; y: number; z: number }): any => {
    if (p.y === 12) return null;
    if (p.y === 9) return { name: 'stone', position: p, boundingBox: 'block' };
    return { name: 'air', position: p, boundingBox: AIR };
  };
  assert.equal(findLandingSurface(gap), null, '未知段不能跳过猜下面还有落点');

  // 宽身体跨两列：一列可读全空气，另一列中途不可读，不能因别的列有未知段就猜。
  const wide = makeBot({ items: ['water_bucket'] });
  wide.entity.width = 1.4; // 覆盖 x=0 与 x=1 两列
  wide.entity.position = { x: 1, y: 20, z: 0.5 };
  wide.blockAt = (p: { x: number; y: number; z: number }): any => {
    if (p.y < 15 && p.x === 1) return null; // x=1 列不可读
    return { name: 'air', position: p, boundingBox: AIR };
  };
  assert.equal(findLandingSurface(wide), null, '不可读列不猜落点');
});

test('落地垫：世界最低高度读不到时不猜 -64', () => {
  const blocks = new Map<string, any>();
  blocks.set('0,9,0', 'stone');
  const bot = makeBot({ blocks, items: ['water_bucket'] });
  delete bot.game.minY;
  assert.equal(findLandingSurface(bot), null);
  assert.equal(planMlg(bot), null);
});

/** 小型事件发射器，供假 bot 验证监听注册与解除。 */
function attachEmitter(bot: any): {
  handlers: Map<string, Array<(...args: any[]) => void>>;
} {
  const handlers = new Map<string, Array<(...args: any[]) => void>>();
  bot.on = (event: string, handler: (...args: any[]) => void): void => {
    const list = handlers.get(event) ?? [];
    list.push(handler);
    handlers.set(event, list);
  };
  bot.off = (event: string, handler: (...args: any[]) => void): void => {
    const list = handlers.get(event);
    if (list == null) return;
    const index = list.indexOf(handler);
    if (index >= 0) list.splice(index, 1);
  };
  bot.removeListener = bot.off;
  bot.emit = (event: string, ...args: any[]): void => {
    for (const handler of [...(handlers.get(event) ?? [])]) handler(...args);
  };
  return { handlers };
}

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
      velocity: { x: 0, y: -0.717, z: 0 },
      width: 0.6,
      height: 1.8,
      eyeHeight: 1.62,
      onGround: false,
      isInWater: false,
      isInLava: false,
      isInWeb: false,
      effects: {},
    },
    registry: mcData,
    game: { minY: -64, dimension: 'minecraft:overworld', gameMode: 'survival' },
    health: 20,
    inventory: { slots, items: () => slots.slice(5, 46).filter((entry) => entry != null) },
    heldItem: null,
    equipped: [] as string[],
    look: async () => {},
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
        bot.entity.position = { x: 0.5, y: 61, z: 0.5 };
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
    blockAt: makeBlockAt(blocks),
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

test('落地水回收：服务端没把水放进记录格时不算成功，也不误收自然水源', async () => {
  const { bot, blocks } = fallingWaterBot({
    naturalWater: { x: 2, y: 61, z: 0 },
    placeAt: null, // 服务端没有把水放进记录的放置格
  });
  assert.equal(await mlgWithBest(bot), false, '世界回读没有水，不能报成功');
  assert.deepEqual(bot.bucketTargets, [], '不对附近自然水源用桶');
  assert.equal(bot.equipped.includes('bucket'), false, '不装备空桶去收自然水');
  assert.equal(blocks.get('2,61,0')?.name, 'water', '附近原有自然水源保持原样');
});

test('落地水：流动水不算本次放置水源，不会据此收水或报成功', async () => {
  const { bot, blocks } = fallingWaterBot({
    naturalWater: { x: 2, y: 61, z: 0 },
    placeAt: { x: 0, y: 61, z: 0 },
  });
  // 把“水”落成流动水（metadata != 0）。
  const originalActivate = bot.activateItem;
  bot.activateItem = () => {
    if (bot.heldItem?.name === 'water_bucket') {
      blocks.set('0,61,0', {
        name: 'water',
        metadata: 1,
        position: { x: 0, y: 61, z: 0, offset: (dx: number, dy: number, dz: number) => ({ x: dx, y: 61 + dy, z: dz }) },
        boundingBox: 'empty',
      });
      bot.entity.isInWater = true;
      bot.entity.position = { x: 0.5, y: 61, z: 0.5 };
      return;
    }
    originalActivate();
  };
  assert.equal(await mlgWithBest(bot), false, '流动水不能冒充成功收回');
  assert.deepEqual(bot.bucketTargets, [], '不把流动水当本次放置去收');
  assert.equal(blocks.get('2,61,0')?.name, 'water', '自然水源保持原样');
});

test('落地水：旧 attempted 格被流动水覆盖时不冒领，只认新格里的实际水源', async () => {
  const blocks = new Map<string, any>();
  putBlock(blocks, 0, 60, 0, 'stone');
  putBlock(blocks, 1, 60, 0, 'stone');
  const { bot, state } = makeExecBot({ items: ['water_bucket', 'bucket'], blocks });
  const lookTargets: Array<{ x: number; y: number; z: number }> = [];
  bot.lookAt = async (target: { x: number; y: number; z: number }) => {
    lookTargets.push(target);
  };
  bot.activateItem = () => {
    if (bot.heldItem?.name === 'water_bucket') {
      state.activateCalls += 1;
      if (state.activateCalls === 1) {
        // 第一次尝试格 (0,61,0) 后来被流动水覆盖（metadata != 0），并漂移到相邻列。
        putBlock(blocks, 0, 61, 0, 'water', 1);
        bot.entity.position.x = 1.5;
      } else {
        // 第二次尝试格 (1,61,0) 才是本次真正的水源。
        putBlock(blocks, 1, 61, 0, 'water', 0);
        bot.entity.isInWater = true;
      }
      return;
    }
    if (bot.heldItem?.name === 'bucket') {
      const target = lookTargets.at(-1);
      if (target == null) return;
      const x = Math.floor(target.x);
      const y = Math.floor(target.y);
      const z = Math.floor(target.z);
      if (blocks.get(`${x},${y},${z}`)?.metadata === 0) blocks.delete(`${x},${y},${z}`);
    }
  };
  assert.equal(await mlgWithBest(bot), true);
  assert.deepEqual(lookTargets.at(-1), { x: 1.5, y: 61.5, z: 0.5 }, '桶对准真正的水源格 (1,61,0)');
  assert.equal(blocks.get('1,61,0'), undefined, '实际水源格被收回');
  assert.equal(blocks.get('0,61,0')?.metadata, 1, '旧格的流动水不被当成水源收回');
});

/** 执行体通用假 bot：真实世界方块表 + 可配置等待/下落行为。 */
function makeExecBot(
  options: {
    items?: string[];
    blocks?: Map<string, any>;
    position?: { x: number; y: number; z: number };
    velocityY?: number;
    fallSpeed?: number;
    fallToY?: number | null;
    eyeHeight?: number | null;
    onWait?: (bot: any, tick: number) => void;
  } = {},
): {
  bot: any;
  blocks: Map<string, any>;
  state: any;
  handlers: Map<string, Array<(...args: any[]) => void>>;
} {
  const blocks = options.blocks ?? new Map<string, any>();
  const slots: any[] = new Array(46).fill(null);
  (options.items ?? []).forEach((name, index) => {
    slots[36 + index] = { name, count: 1, slot: 36 + index };
  });
  const state: any = {
    ticks: 0,
    equipped: [] as string[],
    placeCalls: 0,
    digCalls: 0,
    digNames: [] as string[],
    stopDiggingCalls: 0,
    mountCalls: 0,
    dismountCalls: 0,
    genericPlaceCalls: 0,
    genericPlaceArgs: [] as any[],
    activateCalls: 0,
  };
  const posOf = (x: number, y: number, z: number): any => ({
    x,
    y,
    z,
    offset: (dx: number, dy: number, dz: number) => posOf(x + dx, y + dy, z + dz),
  });
  const entity: any = {
    position: options.position ?? { x: 0.5, y: 65, z: 0.5 },
    velocity: { x: 0, y: options.velocityY ?? -0.717, z: 0 },
    width: 0.6,
    height: 1.8,
    eyeHeight: options.eyeHeight === null ? undefined : (options.eyeHeight ?? 1.62),
    onGround: false,
    isInWater: false,
    isInLava: false,
    isInWeb: false,
    isInPowderSnow: false,
    elytraFlying: false,
    effects: {},
  };
  const bot: any = {
    entity,
    registry: mcData,
    game: { minY: -64, dimension: 'minecraft:overworld', gameMode: 'survival' },
    health: 20,
    entities: {} as Record<string, any>,
    vehicle: null,
    inventory: { slots, items: () => slots.slice(5, 46).filter((entry) => entry != null) },
    heldItem: null,
    equipped: state.equipped,
    look: async () => {},
    lookAt: async () => {},
    equip: async (item: any) => {
      bot.heldItem = item;
      state.equipped.push(item.name);
    },
    waitForTicks: async () => {
      state.ticks += 1;
      const fallToY = options.fallToY === undefined ? 61 : options.fallToY;
      const fallSpeed = options.fallSpeed ?? 0.717;
      if (fallToY != null && !bot.entity.onGround) {
        const y = Math.max(fallToY, bot.entity.position.y - fallSpeed);
        bot.entity.position.y = y;
        if (y <= fallToY) {
          bot.entity.onGround = true;
          bot.entity.velocity.y = 0;
        }
      }
      options.onWait?.(bot, state.ticks);
    },
    setControlState: () => {},
    clearControlStates: () => {},
    stopDigging: () => {
      state.stopDiggingCalls += 1;
    },
    dig: async (block: any) => {
      state.digCalls += 1;
      state.digNames.push(String(block?.name ?? ''));
      if (block?.position != null) {
        blocks.delete(
          `${Math.floor(block.position.x)},${Math.floor(block.position.y)},${Math.floor(block.position.z)}`,
        );
      }
    },
    blockAt: makeBlockAt(blocks),
    _genericPlace: async (reference: any, face: any, opts: any) => {
      state.genericPlaceCalls += 1;
      state.genericPlaceArgs.push({ reference, face, opts });
      return reference.position;
    },
    activateItem: () => {
      state.activateCalls += 1;
    },
    mount: (boat: any) => {
      state.mountCalls += 1;
      void boat;
    },
    dismount: () => {
      state.dismountCalls += 1;
      bot.vehicle = null;
    },
  };
  const { handlers } = attachEmitter(bot);
  return { bot, blocks, state, handlers };
}

function putBlock(blocks: Map<string, any>, x: number, y: number, z: number, name: string, metadata = 0): void {
  blocks.set(`${x},${y},${z}`, {
    name,
    metadata,
    position: {
      x,
      y,
      z,
      offset: (dx: number, dy: number, dz: number) => ({ x: x + dx, y: y + dy, z: z + dz }),
    },
    boundingBox: name === 'water' || name === 'flowing_water' || name === 'powder_snow' ? 'empty' : 'block',
  });
}

/** 给执行体假 bot 装上默认的放方块回调：写入 heldItem 同名方块。 */
function installSimplePlaceBlock(bot: any, blocks: Map<string, any>, state: any): void {
  bot.placeBlock = async (reference: any, face: any) => {
    state.placeCalls += 1;
    putBlock(
      blocks,
      Math.floor(reference.position.x + face.x),
      Math.floor(reference.position.y + face.y),
      Math.floor(reference.position.z + face.z),
      String(bot.heldItem?.name ?? 'air'),
    );
  };
}

test('落地水回收：进入回收时本次放置的水源已不在，如实返回未收回', async () => {
  const blocks = new Map<string, any>();
  putBlock(blocks, 0, 60, 0, 'stone');
  const { bot, state } = makeExecBot({ items: ['water_bucket', 'bucket'], blocks });
  bot.activateItem = () => {
    if (bot.heldItem?.name === 'water_bucket') putBlock(blocks, 0, 61, 0, 'water', 0);
  };
  bot.equip = async (item: any) => {
    bot.heldItem = item;
    state.equipped.push(item.name);
  };
  bot.waitForTicks = async () => {
    state.ticks += 1;
    // 水在落地等待期间消失（被流动覆盖/移走）：回收开始时就没有本次水源可收。
    if (state.ticks === 2) {
      bot.entity.onGround = true;
      blocks.delete('0,61,0');
    }
  };
  assert.equal(await mlgWithBest(bot), false);
  assert.equal(state.equipped.includes('bucket'), false, '没有可回收的水源就不装备空桶');
});

test('落地水回收：空桶槽位包延迟到达时状态驱动等待，不立刻 false', async () => {
  const blocks = new Map<string, any>();
  putBlock(blocks, 0, 60, 0, 'stone');
  const { bot, state } = makeExecBot({ items: ['water_bucket', 'bucket'], blocks });
  // 先只给水桶，空桶在落地进入回收等待后才进入背包。
  const slots = bot.inventory.slots;
  const bucketSlotIndex = slots.findIndex((entry: any) => entry?.name === 'bucket');
  const bucketItem = slots[bucketSlotIndex];
  slots[bucketSlotIndex] = null;
  let injected = false;
  bot.activateItem = () => {
    if (bot.heldItem?.name === 'water_bucket') putBlock(blocks, 0, 61, 0, 'water', 0);
    else if (bot.heldItem?.name === 'bucket') blocks.delete('0,61,0');
  };
  const originalWait = bot.waitForTicks;
  bot.waitForTicks = async () => {
    await originalWait();
    if (!injected && state.ticks >= 8) {
      injected = true;
      slots[bucketSlotIndex] = bucketItem;
    }
  };
  assert.equal(await mlgWithBest(bot), true, '等空桶同步后正常收水');
  assert.equal(injected, true);
  assert.ok(state.equipped.includes('bucket'));
});

test('落地水回收：水源变成流动水时如实返回失败，不报成功收回', async () => {
  const blocks = new Map<string, any>();
  putBlock(blocks, 0, 60, 0, 'stone');
  const { bot } = makeExecBot({ items: ['water_bucket', 'bucket'], blocks });
  bot.activateItem = () => {
    if (bot.heldItem?.name === 'water_bucket') {
      putBlock(blocks, 0, 61, 0, 'water', 0);
      bot.entity.isInWater = true;
    } else if (bot.heldItem?.name === 'bucket') {
      // 服务端把水源变成流动水（不是收回）。
      putBlock(blocks, 0, 61, 0, 'water', 1);
    }
  };
  assert.equal(await mlgWithBest(bot), false);
  assert.equal(blocks.get('0,61,0')?.metadata, 1, '流动水仍留在原地');
});

test('落地水回收：服务端 sequence ack 确认处理后水源仍在 = 拒绝交互，无超时退出', async () => {
  const blocks = new Map<string, any>();
  putBlock(blocks, 0, 60, 0, 'stone');
  const { bot, state } = makeExecBot({ items: ['water_bucket', 'bucket'], blocks });
  const client: any = {};
  const { handlers: clientHandlers } = attachEmitter(client);
  let sequence = 0;
  bot._client = client;
  bot._nextSequence = () => ++sequence;
  let lastSequence = 0;
  let acked = false;
  bot.activateItem = () => {
    if (bot.heldItem?.name === 'water_bucket') {
      putBlock(blocks, 0, 61, 0, 'water', 0);
      bot.entity.isInWater = true;
      return;
    }
    if (bot.heldItem?.name === 'bucket') {
      state.activateCalls += 1;
      lastSequence = bot._nextSequence();
      // 模拟服务端已处理但拒绝：方块保持水源不变，回 ack。
      if (!acked) {
        acked = true;
        (clientHandlers.get('acknowledge_player_digging') ?? []).forEach((handler) =>
          handler({ sequenceId: lastSequence }),
        );
      }
    }
  };
  assert.equal(await mlgWithBest(bot), false, '服务端 ack 后无变化 = 拒绝，不能挂死');
  assert.ok(lastSequence > 0);
  assert.equal(clientHandlers.get('acknowledge_player_digging')?.length ?? 0, 0, 'ack 监听已解除');
});

test('落地水回收：没有 ack 时只由取消信号结束（不发明超时/次数上限）', async () => {
  const blocks = new Map<string, any>();
  putBlock(blocks, 0, 60, 0, 'stone');
  const aborter = new AbortController();
  const { bot, state } = makeExecBot({
    items: ['water_bucket', 'bucket'],
    blocks,
    onWait: (b, tick) => {
      if (b.heldItem?.name === 'bucket' && state.activateCalls >= 3 && tick >= 8) aborter.abort();
    },
  });
  bot.activateItem = () => {
    if (bot.heldItem?.name === 'water_bucket') {
      putBlock(blocks, 0, 61, 0, 'water', 0);
      bot.entity.isInWater = true;
    } else if (bot.heldItem?.name === 'bucket') {
      state.activateCalls += 1; // 服务端拒绝且不回 ack：水源一直在
    }
  };
  assert.equal(await mlgWithBest(bot, aborter.signal), false);
  assert.ok(state.activateCalls >= 3, '取消前持续按状态重试，没有提前报错');
});

test('落地水回收：服务端不回包时 abort 也能立刻打断（不等待任何固定时限）', async () => {
  const blocks = new Map<string, any>();
  putBlock(blocks, 0, 60, 0, 'stone');
  const aborter = new AbortController();
  const { bot, state } = makeExecBot({
    items: ['water_bucket', 'bucket'],
    blocks,
    onWait: (b, tick) => {
      if (b.heldItem?.name === 'bucket' && tick >= 4) aborter.abort();
    },
  });
  bot.activateItem = () => {
    if (bot.heldItem?.name === 'water_bucket') {
      putBlock(blocks, 0, 61, 0, 'water', 0);
      bot.entity.isInWater = true;
    } else {
      state.activateCalls += 1;
    }
  };
  assert.equal(await mlgWithBest(bot, aborter.signal), false);
  assert.equal(state.equipped.includes('bucket'), true);
});

test('落地水回收：眼高读不到不发 use_item（不按旧朝向假动作）', async () => {
  const blocks = new Map<string, any>();
  putBlock(blocks, 0, 60, 0, 'stone');
  const { bot, state } = makeExecBot({ items: ['water_bucket', 'bucket'], blocks });
  bot.activateItem = () => {
    state.activateCalls += 1;
    if (bot.heldItem?.name === 'water_bucket') {
      putBlock(blocks, 0, 61, 0, 'water', 0);
      bot.entity.isInWater = true;
      // 进入回收前眼高变得不可读。
      bot.entity.eyeHeight = undefined;
    }
  };
  assert.equal(await mlgWithBest(bot), false);
  assert.equal(state.activateCalls, 1, '只有最初的倒水，不会用空桶再发 use_item');
});

test('落地水放置：眼高读不到或 look 抛错时不发 activateItem', async () => {
  const noEyeBlocks = new Map<string, any>();
  putBlock(noEyeBlocks, 0, 60, 0, 'stone');
  const noEye = makeExecBot({
    items: ['water_bucket'],
    blocks: noEyeBlocks,
    eyeHeight: null,
    onWait: (b, tick) => {
      if (tick >= 2) b.entity.onGround = true;
    },
  });
  assert.equal(await mlgWithBest(noEye.bot), false);
  assert.equal(noEye.state.activateCalls, 0, '眼高读不到不发放置包');

  const badLookBlocks = new Map<string, any>();
  putBlock(badLookBlocks, 0, 60, 0, 'stone');
  const badLook = makeExecBot({
    items: ['water_bucket'],
    blocks: badLookBlocks,
    onWait: (b, tick) => {
      if (tick >= 2) b.entity.onGround = true;
    },
  });
  badLook.bot.look = () => {
    throw new Error('look failed');
  };
  assert.equal(await mlgWithBest(badLook.bot), false);
  assert.equal(badLook.state.activateCalls, 0, '瞄准失败不发放置包');
});

test('落地水回收：放置格超出手臂距离时不发 use_item', async () => {
  const blocks = new Map<string, any>();
  putBlock(blocks, 0, 60, 0, 'stone');
  const { bot, state } = makeExecBot({
    items: ['water_bucket', 'bucket'],
    blocks,
    position: { x: 0.5, y: 65, z: 0.5 },
  });
  bot.activateItem = () => {
    state.activateCalls += 1;
    if (bot.heldItem?.name === 'water_bucket') {
      putBlock(blocks, 0, 61, 0, 'water', 0);
      bot.entity.isInWater = true;
      // 落地后被人推远：eye 到水源中心 > 4.5 格
      bot.entity.position = { x: 10.5, y: 61, z: 0.5 };
    }
  };
  assert.equal(await mlgWithBest(bot), false);
  assert.equal(state.activateCalls, 1, '超距不发放假 use_item');
});

test('落地水回收：视线被方块挡住时不发 use_item', async () => {
  const blocks = new Map<string, any>();
  putBlock(blocks, 0, 60, 0, 'stone');
  const { bot, state } = makeExecBot({ items: ['water_bucket', 'bucket'], blocks });
  bot.activateItem = () => {
    state.activateCalls += 1;
    if (bot.heldItem?.name === 'water_bucket') {
      putBlock(blocks, 0, 61, 0, 'water', 0);
      bot.entity.isInWater = true;
      // 在眼睛与水源之间放一块实心方块挡住视线。
      putBlock(blocks, 0, 62, 0, 'stone');
    }
  };
  assert.equal(await mlgWithBest(bot), false);
  assert.equal(state.activateCalls, 1, '视线被挡不发 use_item');
});

test('细雪：目标格真的出现细雪、落地后跳出才算成功', async () => {
  const blocks = new Map<string, any>();
  putBlock(blocks, 0, 60, 0, 'stone');
  const { bot, state } = makeExecBot({ items: ['powder_snow_bucket'], blocks });
  const controls: Array<boolean> = [];
  bot.setControlState = (name: string, value: boolean) => {
    if (name === 'jump') controls.push(value);
  };
  bot.activateItem = () => {
    if (bot.heldItem?.name === 'powder_snow_bucket') putBlock(blocks, 0, 61, 0, 'powder_snow', 0);
  };
  bot.waitForTicks = async () => {
    state.ticks += 1;
    if (state.ticks === 1) {
      bot.entity.onGround = true;
      bot.entity.position.y = 61;
      bot.entity.velocity = { x: 0, y: 0, z: 0 };
    } else if (state.ticks === 2) {
      bot.entity.onGround = false;
      bot.entity.position.y = 62;
    }
  };
  assert.equal(await mlgWithBest(bot), true);
  assert.equal(blocks.get('0,61,0')?.name, 'powder_snow');
  assert.deepEqual(controls, [true, false], '落地后在细雪里起跳并松开');
});

test('细雪：跳不出细雪格时如实失败', async () => {
  const blocks = new Map<string, any>();
  putBlock(blocks, 0, 60, 0, 'stone');
  const { bot, state } = makeExecBot({ items: ['powder_snow_bucket'], blocks });
  const controls: Array<boolean> = [];
  bot.setControlState = (name: string, value: boolean) => {
    if (name === 'jump') controls.push(value);
  };
  bot.activateItem = () => {
    if (bot.heldItem?.name === 'powder_snow_bucket') putBlock(blocks, 0, 61, 0, 'powder_snow', 0);
  };
  bot.waitForTicks = async () => {
    state.ticks += 1;
    if (state.ticks === 1) {
      bot.entity.onGround = true;
      bot.entity.position.y = 61;
      bot.entity.velocity = { x: 0, y: 0, z: 0 };
    }
    // 之后一直卡在 y=61 的细雪里，没有上升。
  };
  assert.equal(await mlgWithBest(bot), false, '没跳出细雪不能按成功报');
  assert.deepEqual(controls, [true, false], '失败也要松开跳跃键');
});

test('细雪：起跳等待中 abort 立刻退出并松开跳跃键', async () => {
  const blocks = new Map<string, any>();
  putBlock(blocks, 0, 60, 0, 'stone');
  const aborter = new AbortController();
  const { bot, state } = makeExecBot({ items: ['powder_snow_bucket'], blocks });
  const controls: Array<boolean> = [];
  bot.setControlState = (name: string, value: boolean) => {
    if (name === 'jump') controls.push(value);
  };
  bot.activateItem = () => {
    if (bot.heldItem?.name === 'powder_snow_bucket') putBlock(blocks, 0, 61, 0, 'powder_snow', 0);
  };
  bot.waitForTicks = async () => {
    state.ticks += 1;
    if (state.ticks === 1) {
      bot.entity.onGround = true;
      bot.entity.position.y = 61;
      bot.entity.velocity = { x: 0, y: 0, z: 0 };
    } else if (state.ticks === 2) {
      aborter.abort();
    }
  };
  assert.equal(await mlgWithBest(bot, aborter.signal), false);
  assert.deepEqual(controls, [true, false], 'abort 也立刻松开跳跃键');
});

test('落地水：中断时中止，不因发出的 activateItem 报成功', async () => {
  const blocks = new Map<string, any>();
  blocks.set('0,60,0', {
    name: 'stone',
    position: { x: 0, y: 60, z: 0 },
    boundingBox: 'block',
  });
  const aborter = new AbortController();
  let activations = 0;
  let ticks = 0;
  const slots: any[] = new Array(46).fill(null);
  slots[36] = { name: 'water_bucket', count: 1, slot: 36 };
  const bot: any = {
    entity: {
      position: { x: 0.5, y: 70, z: 0.5 },
      velocity: { x: 0, y: -0.717, z: 0 },
      width: 0.6,
      height: 1.8,
      eyeHeight: 1.62,
      onGround: false,
      isInWater: false,
      isInLava: false,
      isInWeb: false,
      effects: {},
    },
    registry: mcData,
    game: { minY: -64, dimension: 'minecraft:overworld', gameMode: 'survival' },
    health: 20,
    inventory: { slots, items: () => slots.slice(5, 46).filter((entry) => entry != null) },
    heldItem: null,
    equipped: [] as string[],
    look: async () => {},
    equip: async (item: any) => {
      bot.heldItem = item;
      bot.equipped.push(item.name);
    },
    activateItem: () => {
      activations += 1;
    },
    waitForTicks: async () => {
      ticks += 1;
      if (ticks >= 3) aborter.abort();
    },
    getControlState: () => false,
    blockAt: makeBlockAt(blocks),
  };
  assert.equal(await mlgWithBest(bot, aborter.signal), false);
  assert.ok(activations >= 1, '中断前确实尝试过放置');
});

test('垫块：回读目标格确实是所选方块才成功，并在落地后清理', async () => {
  const blocks = new Map<string, any>();
  putBlock(blocks, 0, 60, 0, 'stone');
  const { bot, state } = makeExecBot({
    items: ['cobweb'],
    blocks,
    onWait: (b, tick) => {
      if (tick >= 3) b.entity.onGround = true;
    },
  });
  installSimplePlaceBlock(bot, blocks, state);
  assert.equal(await mlgWithBest(bot), true);
  assert.deepEqual(state.digNames, ['cobweb'], '目标格真的是蛛网且落地后挖掉');
  assert.equal(state.digCalls, 1);
  assert.equal(state.placeCalls, 1, '一次放成即停，不重复发包');
});

test('垫块：服务端并未放成目标方块时如实失败，不把非空方块当成功', async () => {
  const blocks = new Map<string, any>();
  putBlock(blocks, 0, 60, 0, 'stone');
  const { bot, state } = makeExecBot({
    items: ['cobweb'],
    blocks,
    onWait: (b, tick) => {
      if (tick >= 3) b.entity.onGround = true;
    },
  });
  bot.placeBlock = async (reference: any, face: any) => {
    state.placeCalls += 1;
    putBlock(
      blocks,
      Math.floor(reference.position.x + face.x),
      Math.floor(reference.position.y + face.y),
      Math.floor(reference.position.z + face.z),
      'dirt',
    );
  };
  assert.equal(await mlgWithBest(bot), false);
  assert.ok(state.placeCalls >= 1);
  assert.equal(state.digCalls, 0, '没有误挖');
});

test('垫块：脚手架必须放成两层才算成功，第二层放不上如实失败', async () => {
  const successBlocks = new Map<string, any>();
  putBlock(successBlocks, 0, 60, 0, 'stone');
  const success = makeExecBot({
    items: ['scaffolding'],
    blocks: successBlocks,
    onWait: (b, tick) => {
      if (tick >= 4) b.entity.onGround = true;
    },
  });
  installSimplePlaceBlock(success.bot, successBlocks, success.state);
  assert.equal(await mlgWithBest(success.bot), true);
  assert.equal(successBlocks.get('0,61,0')?.name, 'scaffolding');
  assert.equal(successBlocks.get('0,62,0')?.name, 'scaffolding');

  const failBlocks = new Map<string, any>();
  putBlock(failBlocks, 0, 60, 0, 'stone');
  const fail = makeExecBot({
    items: ['scaffolding'],
    blocks: failBlocks,
    onWait: (b, tick) => {
      if (tick >= 4) b.entity.onGround = true;
    },
  });
  fail.bot.placeBlock = async (reference: any, face: any) => {
    fail.state.placeCalls += 1;
    const dest = {
      x: Math.floor(reference.position.x + face.x),
      y: Math.floor(reference.position.y + face.y),
      z: Math.floor(reference.position.z + face.z),
    };
    // 只放第一层，第二层永远放不上。
    if (dest.y === 61) putBlock(failBlocks, dest.x, dest.y, dest.z, 'scaffolding');
  };
  assert.equal(await mlgWithBest(fail.bot), false, '只有一层脚手架不能按成功报');
  assert.equal(failBlocks.get('0,61,0')?.name, 'scaffolding');
});

test('垫块：只在真实交互距离内发 placeBlock，眼高读不到/瞄准失败也不发', async () => {
  const blocks = new Map<string, any>();
  putBlock(blocks, 0, 60, 0, 'stone');
  // y=64.4 → eye(66.02) 到目标格中心(61.5) = 4.52 > 4.5；不下降并立即落地。
  const far = makeExecBot({
    items: ['cobweb'],
    blocks,
    position: { x: 0.5, y: 64.4, z: 0.5 },
    fallSpeed: 0,
    onWait: (b) => {
      b.entity.onGround = true;
    },
  });
  installSimplePlaceBlock(far.bot, blocks, far.state);
  assert.equal(await mlgWithBest(far.bot), false);
  assert.equal(far.state.placeCalls, 0, '超出交互距离不发 placeBlock');

  // y=64.3 → 4.42 <= 4.5，立即发。
  const nearBlocks = new Map<string, any>();
  putBlock(nearBlocks, 0, 60, 0, 'stone');
  const near = makeExecBot({
    items: ['cobweb'],
    blocks: nearBlocks,
    position: { x: 0.5, y: 64.3, z: 0.5 },
    fallSpeed: 0,
    onWait: (b) => {
      b.entity.onGround = true;
    },
  });
  installSimplePlaceBlock(near.bot, nearBlocks, near.state);
  assert.equal(await mlgWithBest(near.bot), true);
  assert.equal(near.state.placeCalls, 1);

  // 眼高读不到 = 无法瞄准：不发放置包，落地后如实失败。
  const noEyeBlocks = new Map<string, any>();
  putBlock(noEyeBlocks, 0, 60, 0, 'stone');
  const noEye = makeExecBot({
    items: ['cobweb'],
    blocks: noEyeBlocks,
    eyeHeight: null,
    onWait: (b, tick) => {
      if (tick >= 2) b.entity.onGround = true;
    },
  });
  installSimplePlaceBlock(noEye.bot, noEyeBlocks, noEye.state);
  assert.equal(await mlgWithBest(noEye.bot), false);
  assert.equal(noEye.state.placeCalls, 0, '眼高读不到不发放置包');
  assert.equal(noEye.state.activateCalls, 0);

  // look 抛错 = 瞄准失败：同样不发放置包。
  const badAimBlocks = new Map<string, any>();
  putBlock(badAimBlocks, 0, 60, 0, 'stone');
  const badAim = makeExecBot({
    items: ['cobweb'],
    blocks: badAimBlocks,
    onWait: (b, tick) => {
      if (tick >= 2) b.entity.onGround = true;
    },
  });
  badAim.bot.look = () => {
    throw new Error('look failed');
  };
  installSimplePlaceBlock(badAim.bot, badAimBlocks, badAim.state);
  assert.equal(await mlgWithBest(badAim.bot), false);
  assert.equal(badAim.state.placeCalls, 0);
});

test('垫块：同目标格只保留一个 in-flight placeBlock，未 settle 不重发且落地及时停', async () => {
  const blocks = new Map<string, any>();
  putBlock(blocks, 0, 60, 0, 'stone');
  const { bot, state } = makeExecBot({
    items: ['cobweb'],
    blocks,
    onWait: (b, tick) => {
      if (tick >= 8) b.entity.onGround = true;
    },
  });
  // 模拟 mineflayer placeBlock：回包/超时前一直 pending。
  bot.placeBlock = () => {
    state.placeCalls += 1;
    return new Promise(() => {});
  };
  const started = Date.now();
  assert.equal(await mlgWithBest(bot), false, '落地后即使 placeBlock 未 settle 也及时失败退出');
  assert.equal(state.placeCalls, 1, '同一目标格未 settle 期间不重复发包');
  assert.ok(Date.now() - started < 2000, '不等待 mineflayer 5 秒超时');
});

test('垫块：目标格漂移时已放好的旧格不会被遗忘而重复消耗第二块', async () => {
  const blocks = new Map<string, any>();
  putBlock(blocks, 0, 60, 0, 'stone');
  putBlock(blocks, 1, 60, 0, 'stone');
  let resolvePlace: (() => void) | null = null;
  let resolvedOnce = false;
  const { bot, state } = makeExecBot({
    items: ['hay_block'],
    blocks,
    position: { x: 0.5, y: 65, z: 0.5 },
    onWait: (b, tick) => {
      // 发包后身体水平漂移，落点目标格从 (0,61,0) 变为 (1,61,0)。
      if (state.placeCalls >= 1 && b.entity.position.x < 1.5) b.entity.position.x = 1.5;
      // 旧格在服务端放成（返回结果），此时目标格已经是新格。
      if (!resolvedOnce && resolvePlace != null && tick >= 4) {
        resolvedOnce = true;
        resolvePlace();
      }
      if (tick >= 10) b.entity.onGround = true;
    },
  });
  bot.placeBlock = (reference: any, face: any) => {
    state.placeCalls += 1;
    return new Promise<void>((resolve) => {
      resolvePlace = () => {
        putBlock(
          blocks,
          Math.floor(reference.position.x + face.x),
          Math.floor(reference.position.y + face.y),
          Math.floor(reference.position.z + face.z),
          String(bot.heldItem?.name ?? 'air'),
        );
        resolve();
      };
    });
  };
  assert.equal(await mlgWithBest(bot), true);
  assert.equal(blocks.get('0,61,0')?.name, 'hay_block');
  assert.equal(state.placeCalls, 1, '旧格已放成即成功，不再对漂移后的新格放第二块');
});

test('垫块：前一次 placeBlock 失败（settle）后目标格变化才重新尝试', async () => {
  const blocks = new Map<string, any>();
  putBlock(blocks, 0, 60, 0, 'stone');
  putBlock(blocks, 1, 60, 0, 'stone');
  const { bot, state } = makeExecBot({
    items: ['hay_block'],
    blocks,
    position: { x: 0.5, y: 65, z: 0.5 },
    onWait: (b, tick) => {
      if (state.placeCalls >= 1 && b.entity.position.x < 1.5) b.entity.position.x = 1.5;
      if (tick >= 12) b.entity.onGround = true;
    },
  });
  bot.placeBlock = async (reference: any, face: any) => {
    state.placeCalls += 1;
    const dest = {
      x: Math.floor(reference.position.x + face.x),
      y: Math.floor(reference.position.y + face.y),
      z: Math.floor(reference.position.z + face.z),
    };
    // 第一次拒绝（不放开），新目标格放成。
    if (dest.x === 1) putBlock(blocks, dest.x, dest.y, dest.z, String(bot.heldItem?.name ?? 'air'));
    else throw new Error('refused');
  };
  assert.equal(await mlgWithBest(bot), true);
  assert.equal(blocks.get('1,61,0')?.name, 'hay_block');
  assert.equal(state.placeCalls, 2, '旧格失败 settle 后，目标格变化才发第二次');
});

test('垫块：放置等待中 abort 立刻返回且迟到的拒绝不成为未处理拒绝', async () => {
  const blocks = new Map<string, any>();
  putBlock(blocks, 0, 60, 0, 'stone');
  const aborter = new AbortController();
  const { bot, state } = makeExecBot({
    items: ['cobweb'],
    blocks,
    onWait: (_b, tick) => {
      if (tick >= 3) aborter.abort();
    },
  });
  const pendingPlace: { reject: ((error: Error) => void) | null } = { reject: null };
  bot.placeBlock = () => {
    state.placeCalls += 1;
    return new Promise((_resolve, reject) => {
      pendingPlace.reject = reject;
    });
  };
  assert.equal(await mlgWithBest(bot, aborter.signal), false);
  assert.equal(state.placeCalls, 1);
  pendingPlace.reject?.(new Error('late rejection'));
  await new Promise((resolve) => setTimeout(resolve, 5));
});

test('垫具失败会继续尝试全部可用候选，不受 3 种上限限制', async () => {
  const blocks = new Map<string, any>();
  putBlock(blocks, 0, 60, 0, 'stone');
  const failing = new Set(['cobweb', 'slime_block', 'hay_block', 'honey_block']);
  const { bot, state } = makeExecBot({
    items: ['cobweb', 'slime_block', 'hay_block', 'honey_block', 'red_bed'],
    blocks,
    onWait: (b, tick) => {
      if (tick >= 3) b.entity.onGround = true;
    },
  });
  bot.equip = async (item: any) => {
    state.equipped.push(item.name);
    if (failing.has(item.name)) throw new Error('equip failed');
    bot.heldItem = item;
  };
  installSimplePlaceBlock(bot, blocks, state);
  assert.equal(await mlgWithBest(bot), true);
  assert.deepEqual(state.equipped, ['cobweb', 'slime_block', 'hay_block', 'honey_block', 'red_bed']);
  assert.equal(blocks.get('0,61,0')?.name, 'red_bed');

  const allBlocks = new Map<string, any>();
  putBlock(allBlocks, 0, 60, 0, 'stone');
  const allFail = makeExecBot({
    items: ['cobweb', 'slime_block', 'hay_block', 'honey_block', 'red_bed'],
    blocks: allBlocks,
  });
  allFail.bot.equip = async (item: any) => {
    allFail.state.equipped.push(item.name);
    throw new Error('equip failed');
  };
  allFail.bot.placeBlock = async () => {
    allFail.state.placeCalls += 1;
  };
  assert.equal(await mlgWithBest(allFail.bot), false);
  assert.equal(allFail.state.equipped.length, 5, '全部候选都试过才收手');
  assert.equal(allFail.state.placeCalls, 0);
});

test('蛛网：落入蛛网后 1-2 tick 内结束落地等待并开始挖，不靠速度/onGround 长等', async () => {
  const blocks = new Map<string, any>();
  putBlock(blocks, 0, 60, 0, 'stone');
  let enteredWebAt = -1;
  let digAt = -1;
  const { bot, state } = makeExecBot({
    items: ['cobweb'],
    blocks,
    onWait: (b, tick) => {
      if (enteredWebAt < 0 && blocks.get('0,61,0')?.name === 'cobweb') {
        enteredWebAt = tick;
        // 模拟 prismarine-physics 蛛网里的缓慢下坠：每 tick 只有 -0.004，远未 onGround。
        b.entity.position.y = 61.5;
        b.entity.velocity = { x: 0, y: -0.004, z: 0 };
        b.entity.isInWeb = true;
      }
    },
  });
  installSimplePlaceBlock(bot, blocks, state);
  const originalDig = bot.dig;
  bot.dig = async (block: any) => {
    digAt = state.ticks;
    await originalDig(block);
  };
  assert.equal(await mlgWithBest(bot), true);
  assert.equal(state.digCalls, 1);
  assert.ok(enteredWebAt > 0);
  assert.ok(digAt >= enteredWebAt && digAt - enteredWebAt <= 2, '入网 1-2 tick 内就开始挖掘');
});

test('蛛网：身体相交格是蛛网同样视为已落地（无需 isInWeb 标志）', async () => {
  const blocks = new Map<string, any>();
  putBlock(blocks, 0, 60, 0, 'stone');
  let inWebPos = false;
  const { bot, state } = makeExecBot({
    items: ['cobweb'],
    blocks,
    onWait: (b) => {
      if (!inWebPos && blocks.get('0,61,0')?.name === 'cobweb') {
        inWebPos = true;
        b.entity.position.y = 61.5;
        b.entity.velocity = { x: 0, y: -0.004, z: 0 };
        // 不设置 entity.isInWeb，只靠身体相交格里的 cobweb。
      }
    },
  });
  installSimplePlaceBlock(bot, blocks, state);
  assert.equal(await mlgWithBest(bot), true);
  assert.equal(state.digCalls, 1);
});

test('蛛网：abort 中止挖掘（调用 stopDigging 并立刻退出，迟到拒绝不泄漏）', async () => {
  const blocks = new Map<string, any>();
  putBlock(blocks, 0, 60, 0, 'stone');
  const aborter = new AbortController();
  const { bot, state } = makeExecBot({
    items: ['cobweb'],
    blocks,
    onWait: (b) => {
      if (blocks.get('0,61,0')?.name === 'cobweb') {
        b.entity.position.y = 61.5;
        b.entity.velocity = { x: 0, y: -0.004, z: 0 };
        b.entity.isInWeb = true;
      }
    },
  });
  installSimplePlaceBlock(bot, blocks, state);
  bot.dig = () => {
    state.digCalls += 1;
    aborter.abort();
    return new Promise((_resolve, reject) => {
      setTimeout(() => reject(new Error('late dig failure')), 5);
    });
  };
  assert.equal(await mlgWithBest(bot, aborter.signal), false);
  assert.equal(state.digCalls, 1);
  assert.ok(state.stopDiggingCalls >= 1, '取消时调用 stopDigging');
  await new Promise((resolve) => setTimeout(resolve, 15));
});

test('可攀爬方块：落入梯子时结束落地等待并清理蛛网', async () => {
  const blocks = new Map<string, any>();
  putBlock(blocks, 0, 60, 0, 'stone');
  let ladderPlaced = false;
  const { bot, state } = makeExecBot({
    items: ['cobweb'],
    blocks,
    onWait: (b) => {
      if (!ladderPlaced && blocks.get('0,61,0')?.name === 'cobweb') {
        ladderPlaced = true;
        // 脚部格（y=62）是可攀爬梯子；速度仍为 -0.004（未 onGround）。
        putBlock(blocks, 0, 62, 0, 'ladder');
        blocks.get('0,62,0')!.boundingBox = 'empty';
        b.entity.position.y = 62.5;
        b.entity.velocity = { x: 0, y: -0.004, z: 0 };
      }
    },
  });
  installSimplePlaceBlock(bot, blocks, state);
  assert.equal(await mlgWithBest(bot), true);
  assert.ok(ladderPlaced);
  assert.equal(state.digCalls, 1, '可攀爬状态结束落地等待后仍按回读挖掉蛛网');
});

test('船：真实 1.21.4 实体名 oak_boat、延迟生成也能确认并骑乘', async () => {
  const blocks = new Map<string, any>();
  putBlock(blocks, 0, 60, 0, 'stone');
  let spawnIn = -1;
  let boatEntity: any = null;
  const ctx = makeExecBot({
    items: ['oak_boat'],
    blocks,
    onWait: (b, tick) => {
      if (spawnIn > 0) {
        spawnIn -= 1;
        if (spawnIn === 0 && boatEntity != null) {
          b.entities[boatEntity.id] = boatEntity;
          b.emit('entitySpawn', boatEntity);
        }
      }
      if (tick >= 15) b.entity.onGround = true;
    },
  });
  const { bot, state } = ctx;
  bot.activateItem = () => {
    state.activateCalls += 1;
    spawnIn = 3;
    boatEntity = { id: 501, name: 'oak_boat', position: { x: 0.5, y: 61, z: 0.5 }, passengers: [] };
  };
  bot.mount = (boat: any) => {
    state.mountCalls += 1;
    bot.vehicle = boat;
  };
  assert.equal(await mlgWithBest(bot), true);
  assert.equal(state.genericPlaceCalls, 1, '同一目标格只发一次 use_item_on');
  assert.equal(state.activateCalls, 1, '同一目标格只发一次 use_item');
  assert.equal(state.genericPlaceArgs[0].opts.forceLook, 'ignore');
  assert.equal(state.genericPlaceArgs[0].opts.swingArm, 'right');
  assert.equal(state.genericPlaceArgs[0].face.y, 1);
  assert.ok(state.mountCalls >= 1);
  assert.equal(state.dismountCalls, 1, '确认真骑乘后再下船');
  assert.equal(bot.vehicle, null);
  assert.equal(ctx.handlers.get('entitySpawn')?.length ?? 0, 0, 'entitySpawn 监听已解除');
});

test('船：bamboo_raft 实体名与水平相邻 3×3 偏移都认', async () => {
  const blocks = new Map<string, any>();
  putBlock(blocks, 0, 60, 0, 'stone');
  const ctx = makeExecBot({
    items: ['bamboo_raft'],
    blocks,
    onWait: (b, tick) => {
      if (state.activateCalls >= 1 && state.ticks >= 4 && b.entities[601] == null) {
        // 服务端按碰撞把竹筏挪到相邻格（水平 +1 格、同 y）。
        const raft = { id: 601, name: 'bamboo_raft', position: { x: 1.5, y: 61, z: 0.5 }, passengers: [] };
        b.entities[601] = raft;
      }
      if (tick >= 14) b.entity.onGround = true;
    },
  });
  const { bot, state } = ctx;
  bot.activateItem = () => {
    state.activateCalls += 1;
  };
  bot.mount = (boat: any) => {
    state.mountCalls += 1;
    bot.vehicle = boat;
  };
  assert.equal(await mlgWithBest(bot), true);
  assert.equal(state.genericPlaceCalls, 1);
  assert.equal(state.mountCalls, 1);
  assert.equal(state.dismountCalls, 1);
});

test('船：名称不匹配/放置前已存在的旧船不当作新实体，落地后如实失败', async () => {
  // 持有 oak_boat，但生成的是 spruce_boat：不认。
  const blocks = new Map<string, any>();
  putBlock(blocks, 0, 60, 0, 'stone');
  const wrongName = makeExecBot({
    items: ['oak_boat'],
    blocks,
    onWait: (b, tick) => {
      if (state.activateCalls >= 1 && state.ticks >= 4 && b.entities[701] == null) {
        b.entities[701] = { id: 701, name: 'spruce_boat', position: { x: 0.5, y: 61, z: 0.5 } };
      }
      if (tick >= 14) b.entity.onGround = true;
    },
  });
  let state = wrongName.state;
  wrongName.bot.activateItem = () => {
    state.activateCalls += 1;
  };
  wrongName.bot.mount = () => {
    state.mountCalls += 1;
  };
  assert.equal(await mlgWithBest(wrongName.bot), false);
  assert.equal(state.mountCalls, 0);

  // 放置前就存在的同名船（id 在快照里）：不算新生成。
  const existingBlocks = new Map<string, any>();
  putBlock(existingBlocks, 0, 60, 0, 'stone');
  const existing = makeExecBot({
    items: ['oak_boat'],
    blocks: existingBlocks,
    onWait: (b, tick) => {
      if (tick >= 14) b.entity.onGround = true;
    },
  });
  state = existing.state;
  existing.bot.entities[702] = { id: 702, name: 'oak_boat', position: { x: 0.5, y: 61, z: 0.5 } };
  existing.bot.activateItem = () => {
    state.activateCalls += 1;
  };
  existing.bot.mount = () => {
    state.mountCalls += 1;
  };
  assert.equal(await mlgWithBest(existing.bot), false);
  assert.equal(state.mountCalls, 0, '旧实体不能当作本次放置的船');
});

test('船：骑不上时落地如实失败；entitySpawn 监听解除', async () => {
  const blocks = new Map<string, any>();
  putBlock(blocks, 0, 60, 0, 'stone');
  const ctx = makeExecBot({
    items: ['oak_boat'],
    blocks,
    onWait: (_b, tick) => {
      if (state.activateCalls >= 1 && state.ticks >= 4 && ctx.bot.entities[703] == null) {
        ctx.bot.entities[703] = { id: 703, name: 'oak_boat', position: { x: 0.5, y: 61, z: 0.5 } };
        ctx.bot.emit('entitySpawn', ctx.bot.entities[703]);
      }
      if (tick >= 14) ctx.bot.entity.onGround = true;
    },
  });
  const { bot, state } = ctx;
  bot.activateItem = () => {
    state.activateCalls += 1;
  };
  bot.mount = () => {
    state.mountCalls += 1;
  };
  assert.equal(await mlgWithBest(bot), false, '没有真实乘坐关系不能报成功');
  assert.ok(state.mountCalls >= 1);
  assert.equal(state.dismountCalls, 0);
  assert.equal(ctx.handlers.get('entitySpawn')?.length ?? 0, 0);
});

test('船：目标格改变时重新尝试新一轮发包（仅目标格变化才重发）', async () => {
  const blocks = new Map<string, any>();
  putBlock(blocks, 0, 60, 0, 'stone');
  putBlock(blocks, 1, 60, 0, 'stone');
  const ctx = makeExecBot({
    items: ['oak_boat'],
    blocks,
    position: { x: 0.5, y: 65, z: 0.5 },
    onWait: (b, tick) => {
      // 第一轮发包后漂移到相邻列，目标格从 (0,61,0) 变为 (1,61,0)。
      if (state.genericPlaceCalls >= 1 && tick >= 4 && b.entity.position.x < 1.5) {
        b.entity.position.x = 1.5;
      }
      if (state.genericPlaceCalls >= 2 && b.entities[801] == null) {
        b.entities[801] = { id: 801, name: 'oak_boat', position: { x: 1.5, y: 61, z: 0.5 } };
      }
      if (tick >= 15) b.entity.onGround = true;
    },
  });
  const { bot, state } = ctx;
  bot.activateItem = () => {
    state.activateCalls += 1;
  };
  bot.mount = (boat: any) => {
    state.mountCalls += 1;
    bot.vehicle = boat;
  };
  assert.equal(await mlgWithBest(bot), true);
  assert.equal(state.genericPlaceCalls, 2, '只有目标格改变才发第二轮');
  assert.equal(state.activateCalls, 2);
});

test('船：放置等待中 abort 不留下监听，也不调用 mount', async () => {
  const blocks = new Map<string, any>();
  putBlock(blocks, 0, 60, 0, 'stone');
  const aborter = new AbortController();
  const ctx = makeExecBot({
    items: ['oak_boat'],
    blocks,
    onWait: (_b, tick) => {
      if (state.activateCalls >= 1 && tick >= 4) aborter.abort();
    },
  });
  const { bot, state } = ctx;
  bot.activateItem = () => {
    state.activateCalls += 1;
  };
  bot.mount = () => {
    state.mountCalls += 1;
  };
  assert.equal(await mlgWithBest(bot, aborter.signal), false);
  assert.equal(state.mountCalls, 0);
  assert.equal(ctx.handlers.get('entitySpawn')?.length ?? 0, 0, 'entitySpawn 监听已解除');
});

test('船：abort 后迟到的 mount 回包会立刻 dismount 并解除监听', async () => {
  const blocks = new Map<string, any>();
  putBlock(blocks, 0, 60, 0, 'stone');
  const aborter = new AbortController();
  const ctx = makeExecBot({
    items: ['oak_boat'],
    blocks,
    onWait: (b, tick) => {
      if (state.activateCalls >= 1 && state.ticks >= 4 && b.entities[901] == null) {
        b.entities[901] = { id: 901, name: 'oak_boat', position: { x: 0.5, y: 61, z: 0.5 } };
      }
      if (state.mountCalls >= 1 && tick >= 7) aborter.abort();
    },
  });
  const { bot, state } = ctx;
  bot.activateItem = () => {
    state.activateCalls += 1;
  };
  bot.mount = () => {
    state.mountCalls += 1; // 服务端还没回 attach
  };
  assert.equal(await mlgWithBest(bot, aborter.signal), false);
  const boat = bot.entities[901];
  assert.ok(boat != null);
  assert.equal(state.dismountCalls, 0, 'abort 当时还没被骑上');
  // 迟到的服务端挂载回包。
  bot.vehicle = boat;
  bot.emit('mount');
  assert.equal(state.dismountCalls, 1, '迟到挂载立刻下船');
  assert.equal(bot.vehicle, null);
  const lingering = ['mount', 'physicsTick', 'death'].map((event) => ctx.handlers.get(event)?.length ?? 0);
  assert.deepEqual(lingering, [0, 0, 0], '迟到清理监听全部解除');
  assert.equal(ctx.handlers.get('entitySpawn')?.length ?? 0, 0);
});

test('船：眼高读不到时不发 boat 放置包', async () => {
  const blocks = new Map<string, any>();
  putBlock(blocks, 0, 60, 0, 'stone');
  const ctx = makeExecBot({
    items: ['oak_boat'],
    blocks,
    eyeHeight: null,
    onWait: (b, tick) => {
      if (tick >= 3) b.entity.onGround = true;
    },
  });
  const { bot, state } = ctx;
  bot.activateItem = () => {
    state.activateCalls += 1;
  };
  assert.equal(await mlgWithBest(bot), false);
  assert.equal(state.genericPlaceCalls, 0);
  assert.equal(state.activateCalls, 0);
});

test('冻结身体：清控制状态并停止 baritone 导航/输入/挖掘/physics', () => {
  const fixture = createFakeNavigatorFixture({ position: { x: 0.5, y: 65, z: 0.5 }, health: 20 });
  const bot = fixture.bot;
  assert.equal(navigatorFor(bot).available, true, 'fixture 满足新 navigator 就绪条件');
  fixture.controlState.forward = true;
  fixture.controlState.jump = true;
  let physicsCleared = 0;
  bot.physics = {
    clearControlStates: () => {
      physicsCleared += 1;
    },
  };
  freezeBody(bot);
  assert.equal(fixture.controlState.forward, false, '身体控制状态被冻结');
  assert.equal(fixture.controlState.jump, false, '跳跃输入被冻结');
  assert.ok(fixture.clearControlStatesCalls >= 1, '清身体控制状态');
  assert.ok(fixture.pathingBehavior.forceCancelCalls >= 1, '经 navigator.stop 触发 baritone forceCancel');
  assert.ok(fixture.inputOverrideHandler.clearAllKeysCalls >= 1, '清 baritone 输入');
  assert.ok(fixture.inputOverrideHandler.releaseOwnedControlsCalls >= 1, '释放 baritone 占用的控制');
  assert.ok(fixture.inputOverrideHandler.stopBreakingCalls >= 1, '停止 baritone 挖掘');
  assert.ok(fixture.stopDiggingCalls >= 1, '停止挖掘');
  assert.equal(physicsCleared, 1, 'physics 控制状态也冻结');
  assert.equal(fixture.pathingBehavior.forceCancelCalls, 1, '单次冻结只触发一次 forceCancel');
});
