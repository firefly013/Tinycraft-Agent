/** BuildNetherPortal：材料/维度/选址、状态驱动施工、点亮、进入与停手。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildNetherPortal,
  FRAME_CELLS,
  OPENING_CELLS,
  portalDimensionProblem,
  portalMaterialProblem,
  selectPortalSite,
  stopNetherPortal,
  type PortalSite,
} from '../src/body/portal.ts';
import { navigatorFor } from '../src/body/navigator.ts';
import { createPortalBot, fakePos } from './portal_fake.ts';

const context = (signal = new AbortController().signal): any => ({ signal, checkpoint: () => {} });

function cellAt(site: PortalSite, dx: number, dy: number): { x: number; y: number; z: number } {
  return {
    x: site.origin.x + (site.axis === 'x' ? dx : 0),
    y: site.origin.y + dy,
    z: site.origin.z + (site.axis === 'x' ? 0 : dx),
  };
}

function obsidianItems(): Array<{ name: string; count: number }> {
  return [
    { name: 'obsidian', count: 10 },
    { name: 'flint_and_steel', count: 1 },
    { name: 'dirt', count: 10 },
  ];
}

function castingItems(): Array<{ name: string; count: number }> {
  return [
    ...Array.from({ length: 10 }, () => ({ name: 'lava_bucket', count: 1 })),
    { name: 'water_bucket', count: 1 },
    { name: 'flint_and_steel', count: 1 },
    { name: 'dirt', count: 80 },
  ];
}

function installPlaceDigDelays(bot: any, opts: { placeDelay?: number; digDelay?: number } = {}): void {
  // 与真实 mineflayer 一致：placeBlock 的 resolve 对应方块更新已到；延后状态变化时先让
  // 虚拟游戏刻真实推进（await waitForTicks），再落地方块，然后才 resolve。
  bot.hooks.placeBlock = async (
    _ref: any,
    _face: any,
    b: any,
    _dest: any,
    apply: () => Promise<void>,
  ): Promise<void> => {
    if ((opts.placeDelay ?? 0) > 0) await b.waitForTicks(opts.placeDelay);
    await apply();
  };
  bot.hooks.dig = async (_block: any, b: any, apply: () => Promise<void>): Promise<void> => {
    if ((opts.digDelay ?? 0) > 0) await b.waitForTicks(opts.digDelay);
    await apply();
  };
}

function installLightAndEnterSim(
  bot: any,
  _site: PortalSite,
  opts: { portalDelay?: number; enterDelay?: number | null } = {},
): void {
  bot.hooks.activateBlock = async (
    _block: any,
    _direction: any,
    _cursor: any,
    b: any,
    apply: () => Promise<void>,
  ): Promise<void> => {
    if ((opts.portalDelay ?? 0) > 0) b.afterTicks(opts.portalDelay, () => void apply());
    else await apply();
  };
  bot.hooks.setControlState = (state: string, on: boolean, b: any, apply: () => void): void => {
    apply();
    if (state === 'forward' && on && opts.enterDelay !== null) {
      b.afterTicks(opts.enterDelay ?? 3, () => {
        b.game.dimension = 'minecraft:the_nether';
      });
    }
  };
}

function castTargetFromLook(
  bot: any,
  site: PortalSite,
  mode: 'lava' | 'water',
): { x: number; y: number; z: number } | null {
  const look = bot.lastLook;
  if (look == null) return null;
  const plane = site.axis === 'x' ? site.origin.z : site.origin.x;
  const matches = (p: { x: number; y: number; z: number }): boolean =>
    Math.abs(look.x - p.x) < 0.01 && Math.abs(look.y - p.y) < 0.01 && Math.abs(look.z - p.z) < 0.01;
  for (let dx = 0; dx <= 3; dx += 1) {
    for (let dy = 0; dy <= 4; dy += 1) {
      const cell = cellAt(site, dx, dy);
      const face =
        mode === 'lava'
          ? site.axis === 'x'
            ? { x: cell.x + 0.5, y: cell.y + 0.5, z: plane + 1 }
            : { x: plane + 1, y: cell.y + 0.5, z: cell.z + 0.5 }
          : site.axis === 'x'
            ? { x: cell.x + 0.5, y: cell.y, z: plane - 0.5 }
            : { x: plane - 0.5, y: cell.y, z: cell.z + 0.5 };
      if (matches(face)) return cell;
    }
  }
  return null;
}

function frontFloorWaterPos(
  site: PortalSite,
  cell: { x: number; y: number; z: number },
): { x: number; y: number; z: number } {
  const plane = site.axis === 'x' ? site.origin.z : site.origin.x;
  return site.axis === 'x' ? { x: cell.x, y: cell.y, z: plane - 1 } : { x: plane - 1, y: cell.y, z: cell.z };
}

function installCastSim(
  bot: any,
  site: PortalSite,
  opts: { lavaDelay?: number; waterDelay?: number; scoopDelay?: number } = {},
): void {
  bot.hooks.activateItem = (offhand: boolean, b: any): void => {
    const slotIndex = offhand ? 45 : 36 + b.quickBarSlot;
    const item = b.slots[slotIndex];
    if (item == null) throw new Error('fake activateItem：空手');
    if (!offhand && item.name === 'lava_bucket') {
      const cell = castTargetFromLook(b, site, 'lava');
      if (cell == null) throw new Error('fake activateItem：没有匹配的倒岩浆目标');
      const apply = (): void => {
        b.setBlock(cell.x, cell.y, cell.z, 'lava', 0);
        item.name = 'bucket';
      };
      if ((opts.lavaDelay ?? 0) > 0) b.afterTicks(opts.lavaDelay, apply);
      else apply();
      return;
    }
    if (offhand && item.name === 'water_bucket') {
      const cell = castTargetFromLook(b, site, 'water');
      if (cell == null) throw new Error('fake activateItem：没有匹配的倒水目标');
      const apply = (): void => {
        b.setBlock(cell.x, cell.y, cell.z, 'obsidian', 0);
        const water = frontFloorWaterPos(site, cell);
        b.setBlock(water.x, water.y, water.z, 'water', 0);
        item.name = 'bucket';
      };
      if ((opts.waterDelay ?? 0) > 0) b.afterTicks(opts.waterDelay, apply);
      else apply();
      return;
    }
    if (item.name === 'bucket') {
      const look = b.lastLook;
      if (look == null) throw new Error('fake activateItem：舀水没有看向目标');
      const x = Math.floor(look.x);
      const y = Math.floor(look.y);
      const z = Math.floor(look.z);
      const target = b.blockAt(fakePos(x, y, z));
      if (target?.name !== 'water' || target.metadata !== 0) {
        throw new Error(`fake activateItem：舀水目标不是水源 (${x},${y},${z})`);
      }
      const apply = (): void => {
        b.setBlock(x, y, z, 'air');
        item.name = 'water_bucket';
      };
      if ((opts.scoopDelay ?? 1) > 0) b.afterTicks(opts.scoopDelay, apply);
      else apply();
      return;
    }
    throw new Error(`fake activateItem：未预期手持 ${item.name}（offhand=${String(offhand)}）`);
  };
}

function installBucketScoopSim(bot: any): void {
  bot.hooks.activateItem = (offhand: boolean, b: any): void => {
    const slotIndex = offhand ? 45 : 36 + b.quickBarSlot;
    const item = b.slots[slotIndex];
    if (item?.name !== 'bucket') throw new Error('fake scoop：手里不是空桶');
    const look = b.lastLook;
    if (look == null) throw new Error('fake scoop：没有 lookAt');
    const x = Math.floor(look.x);
    const y = Math.floor(look.y);
    const z = Math.floor(look.z);
    const target = b.blockAt(fakePos(x, y, z));
    if (target?.name !== 'water' || target.metadata !== 0) {
      throw new Error(`fake scoop：目标不是水源 (${x},${y},${z})`);
    }
    b.afterTicks(1, () => {
      b.setBlock(x, y, z, 'air');
      item.name = 'water_bucket';
    });
  };
}

/** 第一个点火候选（OPENING [1,1] 配相邻门框 [0,1]）被点面的中心世界坐标。 */
function firstIgnitionFacePoint(site: PortalSite): { x: number; y: number; z: number } {
  const ref = cellAt(site, 0, 1);
  const target = cellAt(site, 1, 1);
  const dir = { x: target.x - ref.x, y: target.y - ref.y, z: target.z - ref.z };
  return {
    x: ref.x + 0.5 + dir.x * 0.5,
    y: ref.y + 0.5 + dir.y * 0.5,
    z: ref.z + 0.5 + dir.z * 0.5,
  };
}

test('建门材料：缺什么报什么；齐全时通过', () => {
  const empty = portalMaterialProblem(createPortalBot());
  assert.match(empty, /岩浆桶 0\/10/);
  assert.match(empty, /水桶 0\/1/);
  assert.match(empty, /打火石 0\/1/);
  assert.match(empty, /模具方块 0\/80/);

  assert.equal(portalMaterialProblem(createPortalBot({ items: castingItems() })), '');
  assert.equal(portalMaterialProblem(createPortalBot({ items: obsidianItems() })), '');
});

test('建门维度：非主世界直接拒绝（下界说明水会蒸发）', () => {
  assert.match(portalDimensionProblem(createPortalBot({ dimension: 'minecraft:the_nether' })), /下界水会蒸发/);
  assert.match(portalDimensionProblem(createPortalBot({ dimension: 'minecraft:the_end' })), /传送门必须在主世界浇筑/);
  assert.equal(portalDimensionProblem(createPortalBot({ dimension: 'overworld' })), '');
  assert.equal(portalDimensionProblem(createPortalBot({ dimension: 'minecraft:overworld' })), '');
});

test('选址：找到 4×5 平整场地；全实心时返回 null', () => {
  const site = selectPortalSite(createPortalBot(), 8);
  assert.ok(site != null);
  assert.ok(site!.axis === 'x' || site!.axis === 'z');
  assert.equal(selectPortalSite(createPortalBot({ groundY: 80 }), 8), null);
});

test('建门：缺料不动工；非主世界不动工', async () => {
  const missing = await buildNetherPortal(createPortalBot(), context(), 8);
  assert.match(missing, /材料不够/);
  const nether = await buildNetherPortal(createPortalBot({ dimension: 'the_nether' }), context(), 8);
  assert.match(nether, /下界水会蒸发/);
  const end = await buildNetherPortal(createPortalBot({ dimension: 'the_end' }), context(), 8);
  assert.match(end, /传送门必须在主世界浇筑/);
});

test('参数校验：radius 要求正整数；NaN/Infinity/小数/0/负数与不可读位置显式报错', async () => {
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, 1.5, 0, -3]) {
    const text = await buildNetherPortal(createPortalBot({ items: obsidianItems() }), context(), bad);
    assert.match(text, /radius 非法：需要正整数/);
  }
  assert.throws(() => selectPortalSite(createPortalBot(), Number.NaN), /radius 非法：需要正整数/);
  assert.throws(() => selectPortalSite(createPortalBot(), 0), /radius 非法：需要正整数/);

  const badPos = createPortalBot({ items: obsidianItems() });
  badPos.entity.position = fakePos(Number.NaN, 64, 0);
  const text = await buildNetherPortal(badPos, context(), 8);
  assert.match(text, /读不到自身的有效位置/);
});

test('等待着地：状态驱动等到 onGround；读不到 onGround 显式失败', async () => {
  const bot = createPortalBot({ onGround: false });
  bot.entity.velocity.y = -0.5;
  bot.afterTicks(5, () => {
    bot.entity.onGround = true;
  });
  const waited = await buildNetherPortal(bot, context(), 8);
  assert.match(waited, /材料不够/);
  assert.ok(bot.waitCalls >= 5, `应等到 onGround 才继续（实际 waitCalls=${bot.waitCalls}）`);

  const broken = createPortalBot({ items: obsidianItems() });
  delete broken.entity.onGround;
  const brokenText = await buildNetherPortal(broken, context(), 8);
  assert.match(brokenText, /读不到着地状态/);
});

test('等待着地：落水/飞行/骑乘/攀爬不下降/静止未着地直接如实失败，不无限等待', async () => {
  const cases: Array<{ name: string; setup: (bot: any) => void; expect: RegExp }> = [
    {
      name: '落水',
      setup: (bot) => {
        bot.entity.isInWater = true;
        bot.entity.velocity.y = -0.5;
      },
      expect: /在水或岩浆中/,
    },
    {
      name: '飞行',
      setup: (bot) => {
        bot.entity.elytraFlying = true;
        bot.entity.velocity.y = -0.5;
      },
      expect: /正在飞行/,
    },
    {
      name: '骑乘',
      setup: (bot) => {
        bot.vehicle = { id: 1 };
        bot.entity.velocity.y = -0.5;
      },
      expect: /正在骑乘/,
    },
    {
      name: '攀爬且不下降',
      setup: (bot) => {
        bot.setBlock(0, 64, 0, 'ladder');
        bot.entity.velocity.y = 0;
      },
      expect: /可攀爬方块上且没有下降/,
    },
    {
      name: '静止未着地',
      setup: (bot) => {
        bot.entity.velocity.y = 0;
      },
      expect: /没有向下速度且未着地/,
    },
  ];
  for (const entry of cases) {
    const bot = createPortalBot({ onGround: false });
    entry.setup(bot);
    const text = await buildNetherPortal(bot, context(), 8);
    assert.match(text, /建门中断/, entry.name);
    assert.match(text, entry.expect, entry.name);
    assert.ok(bot.waitCalls < 5, `${entry.name} 不应进入长时间等待（waitCalls=${bot.waitCalls}）`);
  }

  // 在攀爬方块上但确实在下降：可以等下落到地，不误伤。
  const descending = createPortalBot({ onGround: false });
  descending.setBlock(0, 64, 0, 'ladder');
  descending.entity.velocity.y = -0.5;
  descending.afterTicks(2, () => {
    descending.entity.onGround = true;
  });
  const descendedText = await buildNetherPortal(descending, context(), 8);
  assert.match(descendedText, /材料不够/);
  assert.ok(descending.waitCalls >= 2);
});

test('停手：收水不拆 obsidian，回执带场地；有遗留水源但无桶时如实报收水失败', async () => {
  const site: PortalSite = { origin: { x: 2, y: 64, z: 0 }, axis: 'x' };
  const bot = createPortalBot();
  bot.setBlock(3, 68, 0, 'water', 0);
  const text = await stopNetherPortal(bot, { site }, context());
  assert.match(text, /已停手/);
  assert.match(text, /obsidian 保留/);
  assert.match(text, /2,64,0/);
  assert.match(text, /收水未完成：背包没有 bucket/);
});

test('停手：附近没有遗留水源时如实说明无需收水，不假装收水成功', async () => {
  const site: PortalSite = { origin: { x: 2, y: 64, z: 0 }, axis: 'x' };
  const emptyHanded = await stopNetherPortal(createPortalBot(), { site }, context());
  assert.match(emptyHanded, /无需收水/);
  assert.doesNotMatch(emptyHanded, /收水未完成/);
  assert.doesNotMatch(emptyHanded, /已收水/);

  const holdingFull = await stopNetherPortal(
    createPortalBot({ items: [{ name: 'water_bucket', count: 1, slot: 36 }] }),
    { site },
    context(),
  );
  assert.match(holdingFull, /已持有水桶/);
  assert.match(holdingFull, /无需收水/);
  assert.doesNotMatch(holdingFull, /已收水/);
});

test('停手收水：扫过前 3 个不可见水源，不再受 3 个水点上限', async () => {
  const site: PortalSite = { origin: { x: 2, y: 64, z: 0 }, axis: 'x' };
  const bot = createPortalBot({ items: [{ name: 'bucket', count: 1 }], position: { x: 3.5, y: 68, z: 0.5 } });
  const farSources = [
    [0, 66, -3],
    [0, 66, -2],
    [0, 66, -1],
  ] as const;
  for (const [x, y, z] of farSources) bot.setBlock(x, y, z, 'water', 0);
  bot.setBlock(3, 68, 0, 'water', 0);
  bot.canSeeBlock = (block: any): boolean =>
    block.position.x === 3 && block.position.y === 68 && block.position.z === 0;
  installBucketScoopSim(bot);
  const text = await stopNetherPortal(bot, { site }, context());
  assert.doesNotMatch(text, /收水未完成/);
  assert.match(text, /已收水 1 处/);
  assert.match(text, /仍有 3 处水源未收/);
  assert.equal(bot.heldItem?.name, 'water_bucket');
  assert.equal(bot.blockAt(fakePos(3, 68, 0)).name, 'air');
  for (const [x, y, z] of farSources) assert.equal(bot.blockAt(fakePos(x, y, z)).name, 'water');
  assert.equal(bot.activateItemCalls.length, 1);
});

test('停手收水：水源消失但桶没装满时切换下一候选', async () => {
  const site: PortalSite = { origin: { x: 2, y: 64, z: 0 }, axis: 'x' };
  const bot = createPortalBot({ items: [{ name: 'bucket', count: 1 }], position: { x: 3.5, y: 64, z: 0.5 } });
  bot.setBlock(3, 64, 0, 'water', 0);
  bot.setBlock(4, 64, 0, 'water', 0);
  let calls = 0;
  bot.hooks.activateItem = (offhand: boolean, b: any): void => {
    calls += 1;
    const slotIndex = offhand ? 45 : 36 + b.quickBarSlot;
    const item = b.slots[slotIndex];
    const look = b.lastLook;
    const x = Math.floor(look.x);
    const y = Math.floor(look.y);
    const z = Math.floor(look.z);
    if (calls === 1) {
      // 第一处水源消失但桶没装满：按状态证据判失败并换下一候选。
      b.setBlock(x, y, z, 'air');
      return;
    }
    b.afterTicks(1, () => {
      b.setBlock(x, y, z, 'air');
      item.name = 'water_bucket';
    });
  };
  const text = await stopNetherPortal(bot, { site }, context());
  assert.match(text, /已收水 1 处/);
  assert.doesNotMatch(text, /收水未完成/);
  assert.equal(calls, 2);
  assert.equal(bot.blockAt(fakePos(3, 64, 0)).name, 'air');
  assert.equal(bot.blockAt(fakePos(4, 64, 0)).name, 'air');
});

test('停手收水：等待状态不变时 abort 立刻返回（停寻路/停挖/停用物品）', async () => {
  const site: PortalSite = { origin: { x: 2, y: 64, z: 0 }, axis: 'x' };
  const bot = createPortalBot({ items: [{ name: 'bucket', count: 1 }], position: { x: 3.5, y: 64, z: 0.5 } });
  bot.setBlock(3, 64, 0, 'water', 0);
  // 服务端完全静默：不发状态变化，也不回执；随后由测试触发 abort。
  bot.hooks.activateItem = (): void => {};
  const controller = new AbortController();
  bot.hooks.waitForTicks = (_ticks: number, b: any): void => {
    if (b.waitCalls >= 3) controller.abort();
  };
  const started = Date.now();
  const text = await Promise.race([
    stopNetherPortal(bot, { site }, context(controller.signal)),
    new Promise<string>((_, reject) => {
      const timer = setTimeout(() => reject(new Error('stop 在 abort 后没有及时返回')), 500);
      (timer as { unref?: () => void }).unref?.();
    }),
  ]);
  assert.ok(Date.now() - started < 500);
  assert.match(text, /收水未完成：清理已被取消/);
  assert.ok(bot.waitCalls <= 5, `abort 后不应继续轮询（waitCalls=${bot.waitCalls}）`);
  assert.equal(bot.activateItemCalls.length, 1);
  assert.ok(bot.navStopCalls >= 1);
  assert.ok(bot.clearControlCalls >= 1, '停寻路时应清理控制状态');
  assert.ok(bot.fixture.inputOverrideHandler.clearAllKeysCalls >= 1, '停寻路时应清空引擎输入');
  assert.ok(bot.stopDigCalls >= 1);
  assert.ok(bot.deactivateCalls >= 1, '取消时应停用物品');
});

test('寻路目标：建门经 Navigator 发送 GoalNear（坐标取整、半径保持），到达后清理导航状态', async () => {
  const bot = createPortalBot({ items: obsidianItems() });
  const site = selectPortalSite(bot, 8);
  assert.ok(site != null);
  installPlaceDigDelays(bot);
  installLightAndEnterSim(bot, site!, { enterDelay: 3 });
  const text = await buildNetherPortal(bot, context(), 8);
  assert.match(text, /下界门已点亮并进入下界/);
  assert.ok(bot.navGoals.length > 0);
  for (const goal of bot.navGoals) {
    const json = goal.toJSON();
    assert.equal(json.type, 'GoalNear');
    assert.ok(Number.isInteger(json.x) && Number.isInteger(json.y) && Number.isInteger(json.z));
    assert.ok([0.5, 0.6, 1].includes(json.range));
  }
  const expectedStand =
    site!.axis === 'x'
      ? { x: site!.origin.x + 0.5, y: site!.origin.y, z: site!.origin.z - 2.5, range: 1 }
      : { x: site!.origin.x - 2.5, y: site!.origin.y, z: site!.origin.z + 0.5, range: 1 };
  const first = bot.navGoals[0].toJSON();
  assert.deepEqual(
    { x: first.x, y: first.y, z: first.z, range: first.range },
    {
      x: Math.floor(expectedStand.x),
      y: expectedStand.y,
      z: Math.floor(expectedStand.z),
      range: expectedStand.range,
    },
  );
  assert.ok(bot.clearControlCalls >= 1, '到达后导航清理控制状态');
  assert.ok(bot.fixture.inputOverrideHandler.clearAllKeysCalls >= 1, '到达后清空引擎输入');
});

test('摆框路线：放置/挖掘/点亮都等真实世界状态后完成', async () => {
  const bot = createPortalBot({ items: obsidianItems() });
  const site = selectPortalSite(bot, 8);
  assert.ok(site != null);
  installPlaceDigDelays(bot, { placeDelay: 2, digDelay: 2 });
  installLightAndEnterSim(bot, site!, { portalDelay: 2, enterDelay: 3 });
  const text = await buildNetherPortal(bot, context(), 8);
  assert.match(text, /下界门已点亮并进入下界/);
  assert.equal(bot.placed.length, 20);
  assert.equal(bot.dug.length, 10);
  assert.ok(bot.tick > 0);
  assert.doesNotMatch(text, /过程提示/);
});

test('摆框路线：放置结果与预期方块不符时如实失败（不把实心当成功）', async () => {
  const bot = createPortalBot({ items: obsidianItems() });
  let tampered = false;
  bot.hooks.placeBlock = async (_ref: any, _face: any, b: any, dest: any, apply: () => Promise<void>) => {
    if (tampered) {
      await apply();
      return;
    }
    tampered = true;
    b.setBlock(dest.x, dest.y, dest.z, 'bedrock');
  };
  const text = await buildNetherPortal(bot, context(), 8);
  assert.match(text, /脚手架放不上/);
  assert.match(text, /放成了 bedrock/);
  assert.equal(bot.placeCalls, 1);
  assert.equal(bot.placed.length, 0);
});

test('摆框路线：placeBlock 返回但目标未更新/不可读时立刻如实失败，不再无限死等', async () => {
  const unchanged = createPortalBot({ items: obsidianItems() });
  unchanged.hooks.placeBlock = async () => {};
  const unchangedText = await buildNetherPortal(unchanged, context(), 8);
  assert.match(unchangedText, /脚手架放不上/);
  assert.match(unchangedText, /没有放上方块/);
  assert.equal(unchanged.placeCalls, 1);
  assert.equal(unchanged.placed.length, 0);

  const unreadable = createPortalBot({ items: obsidianItems() });
  unreadable.hooks.placeBlock = async (_ref: any, _face: any, b: any, dest: any) => {
    b.unreadable.add(`${dest.x},${dest.y},${dest.z}`);
  };
  const unreadableText = await buildNetherPortal(unreadable, context(), 8);
  assert.match(unreadableText, /脚手架放不上/);
  assert.match(unreadableText, /读取目标方块失败|读不到目标方块/);
  assert.equal(unreadable.placeCalls, 1);
});

test('摆框路线：lookAt 挂起时 abort 后不再发放置包/不产生方块', async () => {
  const bot = createPortalBot({ items: obsidianItems() });
  const controller = new AbortController();
  const before = bot.packets.length;
  bot.hooks.lookAt = async (_point: any, b: any, apply: () => void) => {
    controller.abort();
    apply(); // 模拟底层 lookAt 在 abort 后仍继续完成，但不应再触发放置
  };
  const text = await buildNetherPortal(bot, context(controller.signal), 8);
  assert.match(text, /建门中断：aborted/);
  assert.equal(bot.placeCalls, 0);
  assert.equal(bot.placed.length, 0);
  assert.equal(bot.packets.filter((p: any) => p.name === 'block_place').length, before);
});

test('摆框路线：placeBlock 挂起时取消立刻中断，取消后不再产生放置', async () => {
  const bot = createPortalBot({ items: obsidianItems() });
  const controller = new AbortController();
  bot.hooks.placeBlock = () => {
    controller.abort();
    return new Promise<void>(() => {});
  };
  const text = await buildNetherPortal(bot, context(controller.signal), 8);
  assert.match(text, /建门中断：aborted/);
  assert.equal(bot.placeCalls, 1);
  assert.equal(bot.placed.length, 0);
});

test('摆框路线：equip 被拒或装备后手持不对都如实失败且不继续放置', async () => {
  const rejected = createPortalBot({ items: obsidianItems() });
  rejected.hooks.clickWindow = async () => {
    throw new Error('装备被拒');
  };
  const rejectedText = await buildNetherPortal(rejected, context(), 8);
  assert.match(rejectedText, /脚手架放不上/);
  assert.match(rejectedText, /装备被拒/);
  assert.equal(rejected.placeCalls, 0);

  const unchanged = createPortalBot({ items: obsidianItems() });
  unchanged.hooks.clickWindow = async () => {};
  const unchangedText = await buildNetherPortal(unchanged, context(), 8);
  assert.match(unchangedText, /脚手架放不上/);
  assert.match(unchangedText, /装备后主手是 空/);
  assert.equal(unchanged.placeCalls, 0);
});

test('摆框路线：equip 挂起时响应取消，不再发后续切换包/不产生物品状态', async () => {
  const hanging = createPortalBot({ items: obsidianItems() });
  const controller = new AbortController();
  hanging.hooks.clickWindow = () => {
    controller.abort();
    return new Promise<void>(() => {});
  };
  const hangingText = await buildNetherPortal(hanging, context(controller.signal), 8);
  assert.match(hangingText, /建门中断：aborted/);
  assert.equal(hanging.placeCalls, 0);
  assert.equal(hanging.clickCalls, 1);
  assert.equal(hanging.heldItem, null);
  assert.equal(hanging.slots[12]?.name, 'dirt');

  // 第一次点击已拿起、第二次点击时 abort：不再发出第三次点击，目标槽不出现物品。
  const midMove = createPortalBot({ items: obsidianItems() });
  const midController = new AbortController();
  midMove.hooks.clickWindow = async (
    slot: number,
    button: number,
    mode: number,
    b: any,
    apply: () => Promise<void>,
  ) => {
    if (b.clickCalls === 1) {
      await apply();
      return;
    }
    midController.abort();
    return new Promise<void>(() => {});
  };
  const midText = await buildNetherPortal(midMove, context(midController.signal), 8);
  assert.match(midText, /建门中断：aborted/);
  assert.equal(midMove.clickCalls, 2);
  assert.equal(midMove.packets.filter((p: any) => p.name === 'window_click').length, 2);
  assert.equal(midMove.heldItem, null, 'abort 后不再完成装备到主手');
  assert.equal(midMove.placeCalls, 0);
});

test('摆框路线：dig 被拒如实报错；dig 挂起时取消会调用 stopDigging', async () => {
  const rejected = createPortalBot({ items: obsidianItems() });
  installLightAndEnterSim(rejected, selectPortalSite(rejected, 8)!, {});
  rejected.hooks.dig = async () => {
    throw new Error('挖掘被拒');
  };
  const rejectedText = await buildNetherPortal(rejected, context(), 8);
  assert.match(rejectedText, /挖掘被拒/);
  assert.match(rejectedText, /已保留/);

  const hanging = createPortalBot({ items: obsidianItems() });
  const controller = new AbortController();
  hanging.hooks.dig = () => {
    controller.abort();
    return new Promise<void>(() => {});
  };
  const hangingText = await buildNetherPortal(hanging, context(controller.signal), 8);
  assert.match(hangingText, /建门中断：aborted/);
  assert.ok(hanging.stopDigCalls >= 1, '取消时应调用 stopDigging');
  assert.equal(hanging.dug.length, 0);
});

test('摆框路线：dig 的 lookAt 挂起时 abort 后不再发挖掘包', async () => {
  const bot = createPortalBot({ items: obsidianItems() });
  const site = selectPortalSite(bot, 8);
  assert.ok(site != null);
  const target = cellAt(site!, 0, 0);
  const controller = new AbortController();
  let aborted = false;
  bot.hooks.lookAt = async (point: any, b: any, apply: () => void) => {
    if (
      !aborted &&
      Math.abs(point.x - (target.x + 0.5)) < 1e-6 &&
      Math.abs(point.y - (target.y + 0.5)) < 1e-6 &&
      Math.abs(point.z - (target.z + 0.5)) < 1e-6
    ) {
      aborted = true;
      controller.abort();
    }
    apply();
  };
  const text = await buildNetherPortal(bot, context(controller.signal), 8);
  assert.match(text, /建门中断：aborted/);
  assert.equal(bot.digCalls, 0);
  assert.equal(bot.dug.length, 0);
  assert.equal(bot.packets.filter((p: any) => p.name === 'block_dig').length, 0);
});

test('点亮：等待超过旧 10 轮窗口后 portal 出现也算成功（无固定轮数上限）', async () => {
  const bot = createPortalBot({ items: obsidianItems() });
  const site = selectPortalSite(bot, 8);
  assert.ok(site != null);
  installLightAndEnterSim(bot, site!, { portalDelay: 81, enterDelay: 3 });
  const text = await buildNetherPortal(bot, context(), 8);
  assert.match(text, /下界门已点亮并进入下界/);
  assert.equal(bot.activateBlockCalls, 1);
  for (const [dx, dy] of OPENING_CELLS) {
    const cell = cellAt(site!, dx, dy);
    assert.equal(bot.blockAt(fakePos(cell.x, cell.y, cell.z)).name, 'nether_portal');
  }
});

test('点亮：按参考方块与面方向命中空气开口格，而不是对门框顶面无效点击', async () => {
  const bot = createPortalBot({ items: obsidianItems() });
  const site = selectPortalSite(bot, 8);
  assert.ok(site != null);
  let targetChecked = false;
  bot.hooks.activateBlock = async (block: any, direction: any, cursor: any, b: any, apply: () => Promise<void>) => {
    const refPos = { x: block.position.x, y: block.position.y, z: block.position.z };
    const target = { x: refPos.x + direction.x, y: refPos.y + direction.y, z: refPos.z + direction.z };
    const isOpening = OPENING_CELLS.some(([ox, oy]) => {
      const cell = cellAt(site!, ox, oy);
      return cell.x === target.x && cell.y === target.y && cell.z === target.z;
    });
    assert.ok(isOpening, `点火目标必须是开口空气格，实际 (${target.x},${target.y},${target.z})`);
    assert.equal(b.blockAt(fakePos(target.x, target.y, target.z)).name, 'air');
    assert.equal(Number(cursor.x), 0.5 + Number(direction.x) * 0.5);
    assert.equal(Number(cursor.y), 0.5 + Number(direction.y) * 0.5);
    assert.equal(Number(cursor.z), 0.5 + Number(direction.z) * 0.5);
    targetChecked = true;
    await apply();
  };
  bot.hooks.setControlState = (state: string, on: boolean, b: any, apply: () => void): void => {
    apply();
    if (state === 'forward' && on) b.afterTicks(3, () => (b.game.dimension = 'minecraft:the_nether'));
  };
  const text = await buildNetherPortal(bot, context(), 8);
  assert.match(text, /下界门已点亮并进入下界/);
  assert.ok(targetChecked);
  assert.equal(bot.activateBlockCalls, 1);
});

test('点亮：开口被实心方块挡住时如实失败并写过程提示，不无限等待', async () => {
  const bot = createPortalBot({ items: obsidianItems() });
  const site = selectPortalSite(bot, 8);
  assert.ok(site != null);
  const siteValue = site!;
  const blockedCell = cellAt(siteValue, 2, 3);
  bot.hooks.activateBlock = async (_block: any, _direction: any, _cursor: any, b: any, apply: () => Promise<void>) => {
    b.setBlock(blockedCell.x, blockedCell.y, blockedCell.z, 'stone');
    await apply();
  };
  const text = await buildNetherPortal(bot, context(), 8);
  assert.match(text, /打火石没能点亮/);
  assert.match(text, /开口被 stone 挡住/);
  assert.equal(bot.activateBlockCalls, 1);
});

test('点亮：开口出现火焰但没有 portal 时如实报失败并写入过程提示', async () => {
  const bot = createPortalBot({ items: obsidianItems() });
  const site = selectPortalSite(bot, 8);
  assert.ok(site != null);
  bot.hooks.activateBlock = async (_block: any, _direction: any, _cursor: any, b: any, apply: () => Promise<void>) => {
    const missing = cellAt(site!, 3, 2);
    b.afterTicks(1, () => {
      // 模拟门框缺一格黑曜石：点火后开口留下火焰但不会形成传送门。
      b.setBlock(missing.x, missing.y, missing.z, 'air');
      void apply();
    });
  };
  const text = await buildNetherPortal(bot, context(), 8);
  assert.match(text, /打火石没能点亮/);
  assert.match(text, /火焰但没有形成传送门/);
});

test('点亮：lookAt 挂起时 abort 后不再发出点火包', async () => {
  const bot = createPortalBot({ items: obsidianItems() });
  const site = selectPortalSite(bot, 8);
  assert.ok(site != null);
  const face = firstIgnitionFacePoint(site!);
  const controller = new AbortController();
  let packetsAtAbort = -1;
  let aborted = false;
  bot.hooks.lookAt = async (point: any, b: any, apply: () => void) => {
    if (
      !aborted &&
      Math.abs(point.x - face.x) < 1e-6 &&
      Math.abs(point.y - face.y) < 1e-6 &&
      Math.abs(point.z - face.z) < 1e-6
    ) {
      aborted = true;
      packetsAtAbort = b.packets.length;
      controller.abort();
    }
    apply();
  };
  const text = await buildNetherPortal(bot, context(controller.signal), 8);
  assert.match(text, /建门中断：aborted/);
  assert.equal(bot.activateBlockCalls, 0);
  assert.ok(packetsAtAbort >= 0);
  assert.equal(bot.packets.length, packetsAtAbort, 'abort 后不再发出任何新包');
});

test('进入：文档范围 12 秒（80 轮 × 3 刻）内成功；超过才返回没等到传送', async () => {
  const within = createPortalBot({ items: obsidianItems() });
  const withinSite = selectPortalSite(within, 8);
  assert.ok(withinSite != null);
  installLightAndEnterSim(within, withinSite!, { enterDelay: 120 });
  const withinText = await buildNetherPortal(within, context(), 8);
  assert.match(withinText, /下界门已点亮并进入下界/);
  assert.equal(within.tick, 120);

  const timeout = createPortalBot({ items: obsidianItems() });
  const timeoutSite = selectPortalSite(timeout, 8);
  assert.ok(timeoutSite != null);
  installLightAndEnterSim(timeout, timeoutSite!, { enterDelay: null });
  const timeoutText = await buildNetherPortal(timeout, context(), 8);
  assert.match(timeoutText, /没等到传送/);
  assert.equal(timeout.tick, 240, '应等待文档规定的 80×3 游戏刻');
  assert.equal(timeout.controls.forward, false);
  assert.equal(timeout.controls.jump, false);
});

test('进入：等待途中被取消时如实报中断而不是“没等到传送”', async () => {
  const bot = createPortalBot({ items: obsidianItems() });
  const site = selectPortalSite(bot, 8);
  assert.ok(site != null);
  const controller = new AbortController();
  installLightAndEnterSim(bot, site!, { enterDelay: null });
  bot.hooks.waitForTicks = () => {
    if (bot.controls.forward && bot.tick >= 15) controller.abort();
  };
  const text = await buildNetherPortal(bot, context(controller.signal), 8);
  assert.match(text, /建门中断：aborted/);
  assert.doesNotMatch(text, /没等到传送/);
  assert.equal(bot.controls.forward, false);
});

test('寻路失败降级原地尝试，但把降级原因显式写入最终回执', async () => {
  const bot = createPortalBot({ items: obsidianItems() });
  const site = selectPortalSite(bot, 8);
  assert.ok(site != null);
  installPlaceDigDelays(bot);
  installLightAndEnterSim(bot, site!, { enterDelay: 3 });
  bot.hooks.goto = async () => {
    throw new Error('无路可走');
  };
  const text = await buildNetherPortal(bot, context(), 8);
  assert.match(text, /下界门已点亮并进入下界/);
  assert.match(text, /过程提示/);
  assert.match(text, /NoPath/);
  assert.ok(bot.navGoals.length > 0, '寻路失败前已通过导航请求目标');
  assert.equal(bot.placed.length, 20);
  assert.equal(bot.dug.length, 10);
});

test('建门中 goto 触发 HealthDrop：立即中止并返回掉血回执，不再施工/浇筑/点火', async () => {
  const bot = createPortalBot({ items: obsidianItems() });
  const nav = navigatorFor(bot);
  nav.goto = async () => {
    const error = new Error('去 (0, 64, 0) 的路上掉血了（20 → 16）');
    error.name = 'HealthDrop';
    throw error;
  };
  const text = await buildNetherPortal(bot, context(), 8);
  assert.match(text, /建门中断（掉血中止）/);
  assert.match(text, /路上掉血了（20 → 16）/);
  assert.match(text, /场地 .*已保留，可再次调用续做/);
  assert.equal(bot.placed.length, 0, '掉血中止后不得继续放置方块');
  assert.equal(bot.digCalls, 0, '掉血中止后不得继续挖掘');
  assert.equal(bot.activateBlockCalls, 0, '掉血中止后不得点火');
  assert.equal(bot.activateItemCalls.length, 0, '掉血中止后不得浇筑物品');
});

test('建门中进入阶段触发 HealthDrop：保留已建好的门框与过程提示，不再继续进入', async () => {
  const bot = createPortalBot({ items: obsidianItems() });
  const site = selectPortalSite(bot, 8);
  assert.ok(site != null);
  installPlaceDigDelays(bot);
  installLightAndEnterSim(bot, site!, { enterDelay: 3 });
  const nav = navigatorFor(bot);
  const originalGoto = nav.goto.bind(nav);
  nav.goto = async (target, ctx, opts) => {
    if (bot.placed.length >= 20 && bot.dug.length >= 10) {
      const error = new Error('去 (0, 64, 0) 的路上掉血了（20 → 16）');
      error.name = 'HealthDrop';
      throw error;
    }
    return originalGoto(target, ctx, opts);
  };
  const text = await buildNetherPortal(bot, context(), 8);
  assert.match(text, /建门中断（掉血中止）/);
  assert.match(text, /路上掉血了（20 → 16）/);
  assert.match(text, /场地 .*已保留，可再次调用续做/);
  assert.equal(bot.placed.length, 20, '掉血前已完成的摆框进度保留');
  assert.equal(bot.dug.length, 10, '掉血前已完成的拆脚手架进度保留');
  assert.equal(bot.controls.forward, false, '掉血后不再继续按前进键进入');
  assert.equal(bot.game.dimension, 'minecraft:overworld', '掉血中止后没有进入下界');
});

test('建门中寻路不可用（NavigationUnavailable）：如实失败中止，不降级原地尝试或施工', async () => {
  const bot = createPortalBot({ items: obsidianItems() });
  const nav = navigatorFor(bot);
  nav.goto = async () => {
    const error = new Error('寻路不可用：测试引擎不可用');
    error.name = 'NavigationUnavailable';
    throw error;
  };
  const text = await buildNetherPortal(bot, context(), 8);
  assert.match(text, /建门中断：寻路不可用：测试引擎不可用/);
  assert.doesNotMatch(text, /改为原地尝试/);
  assert.equal(bot.placed.length, 0);
  assert.equal(bot.activateBlockCalls, 0);
  assert.equal(bot.activateItemCalls.length, 0);
});

test('建门中 Navigator 未就绪：寻路不可用如实失败，不降级原地施工', async () => {
  const bot = createPortalBot({ items: obsidianItems() });
  bot.fixture.baritone.pathWorker = null;
  const text = await buildNetherPortal(bot, context(), 8);
  assert.match(text, /建门中断：寻路不可用：/);
  assert.doesNotMatch(text, /改为原地尝试/);
  assert.equal(bot.placed.length, 0);
  assert.equal(bot.activateBlockCalls, 0);
});

test('寻路无业务超时：goto 挂起时只由 signal 取消，abort 立刻中断并停寻路', async () => {
  const bot = createPortalBot({ items: obsidianItems() });
  const controller = new AbortController();
  bot.hooks.goto = () => {
    controller.abort();
    return new Promise<void>(() => {});
  };
  const text = await buildNetherPortal(bot, context(controller.signal), 8);
  assert.match(text, /建门中断：aborted/);
  assert.ok(bot.navStopCalls >= 1);
  assert.ok(bot.clearControlCalls >= 1, 'abort 后应清理控制状态');
  assert.ok(bot.fixture.inputOverrideHandler.clearAllKeysCalls >= 1, 'abort 后应清空引擎输入');
});

test('浇筑路线：岩浆/水回读等待真实状态（超过旧轮询窗口也成功），最终 10 格门框都是 obsidian', async () => {
  const bot = createPortalBot({ items: castingItems() });
  const site = selectPortalSite(bot, 8);
  assert.ok(site != null);
  installCastSim(bot, site!, { lavaDelay: 12, waterDelay: 45, scoopDelay: 1 });
  installLightAndEnterSim(bot, site!, { portalDelay: 2, enterDelay: 3 });
  const text = await buildNetherPortal(bot, context(), 8);
  assert.match(text, /下界门已点亮并进入下界/);
  assert.ok(bot.activateItemCalls.length > 0);
  for (const [dx, dy] of FRAME_CELLS) {
    const cell = cellAt(site!, dx, dy);
    assert.equal(bot.blockAt(fakePos(cell.x, cell.y, cell.z)).name, 'obsidian', `门框格 (${dx},${dy}) 应为 obsidian`);
  }
  for (const [dx, dy] of OPENING_CELLS) {
    const cell = cellAt(site!, dx, dy);
    assert.notEqual(bot.blockAt(fakePos(cell.x, cell.y, cell.z)).name, 'obsidian');
  }
});

test('浇筑路线：视线被挡时动作前判失败，不发岩浆桶使用包', async () => {
  const bot = createPortalBot({ items: castingItems() });
  const site = selectPortalSite(bot, 8);
  assert.ok(site != null);
  bot.canSeeBlock = (): boolean => false;
  const text = await buildNetherPortal(bot, context(), 8);
  assert.match(text, /倒岩浆失败：看不到背墙/);
  assert.equal(bot.activateItemCalls.length, 0);
});

test('浇筑路线：lookAt 挂起时 abort 后不再发出使用物品包', async () => {
  const bot = createPortalBot({ items: castingItems() });
  const site = selectPortalSite(bot, 8);
  assert.ok(site != null);
  const plane = site!.axis === 'x' ? site!.origin.z : site!.origin.x;
  const cell = cellAt(site!, 1, 0);
  const backFace =
    site!.axis === 'x'
      ? { x: cell.x + 0.5, y: cell.y + 0.5, z: plane + 1 }
      : { x: plane + 1, y: cell.y + 0.5, z: cell.z + 0.5 };
  const controller = new AbortController();
  let aborted = false;
  bot.hooks.lookAt = async (point: any, b: any, apply: () => void) => {
    if (
      !aborted &&
      Math.abs(point.x - backFace.x) < 1e-6 &&
      Math.abs(point.y - backFace.y) < 1e-6 &&
      Math.abs(point.z - backFace.z) < 1e-6
    ) {
      aborted = true;
      controller.abort();
    }
    apply();
  };
  const text = await buildNetherPortal(bot, context(controller.signal), 8);
  assert.match(text, /建门中断：aborted/);
  assert.equal(bot.activateItemCalls.length, 0);
  assert.equal(bot.packets.filter((p: any) => p.name === 'use_item').length, 0);
});

test('浇筑路线：台阶失败如实中断', async () => {
  const failing = createPortalBot({ items: castingItems() });
  const failingSite = selectPortalSite(failing, 8);
  assert.ok(failingSite != null);
  installCastSim(failing, failingSite!);
  installLightAndEnterSim(failing, failingSite!, {});
  const plane = failingSite!.axis === 'x' ? failingSite!.origin.z : failingSite!.origin.x;
  failing.hooks.placeBlock = async (_ref: any, _face: any, _b: any, dest: any, apply: () => Promise<void>) => {
    const lateral = failingSite!.axis === 'x' ? dest.z : dest.x;
    if (lateral <= plane - 3) throw new Error('测试拒绝放台阶');
    await apply();
  };
  const failingText = await buildNetherPortal(failing, context(), 8);
  assert.match(failingText, /台阶砌不上/);
  assert.match(failingText, /测试拒绝放台阶/);
  assert.match(failingText, /已保留/);
});
