/** FindFortress：下界校验、直线推进、发现报告与停手。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { PathEvent } from 'baritone-mf';
import { findFortress, stopFindFortress } from '../src/body/fortress.ts';
import { navigatorFor } from '../src/body/navigator.ts';
import { createFakeNavigatorFixture } from './navigator_fake.ts';

const context = (): any => ({ signal: new AbortController().signal, checkpoint: () => {} });

interface GotoOutcome {
  arrive(): void;
  failNoPath(): void;
}

type GotoHandler = (goal: any, bot: any, outcome: GotoOutcome) => void | Promise<void>;

function makeBot(options: {
  dimension?: string;
  hits?: Array<{ x: number; y: number; z: number }>;
  position?: { x: number; y: number; z: number } | null;
}): any {
  const fixture = createFakeNavigatorFixture({
    position: options.position === undefined ? { x: 0.5, y: 64, z: 0.5 } : options.position,
    health: 20,
  });
  const bot = fixture.bot;
  bot.game.dimension = options.dimension ?? 'minecraft:the_nether';
  bot.entity.yaw = 0;
  bot.entities = {};
  bot.registry = { blocksByName: { nether_bricks: { id: 1 }, spawner: { id: 2 } } };
  const hits = options.hits ?? [];
  bot.findBlocks = (opts: { matching: number[] }) => (opts.matching.includes(1) ? hits.map((hit) => ({ ...hit })) : []);
  bot.blockAt = (position: { x: number; y: number; z: number }) => ({
    name: 'nether_bricks',
    position,
    boundingBox: 'block',
  });

  let gotoHandler: GotoHandler | null = null;
  const customGoalProcess = fixture.customGoalProcess;
  const goalPosition = (goal: any): { x: number; y: number; z: number } => {
    const json = typeof goal?.toJSON === 'function' ? goal.toJSON() : goal;
    return { x: Number(json.x), y: Number(json.y), z: Number(json.z) };
  };
  customGoalProcess.setGoalAndPath = (goal: any): void => {
    customGoalProcess.setGoalAndPathCalls.push(goal);
    if (goal == null) {
      customGoalProcess.onLostControl();
      return;
    }
    customGoalProcess.goal = goal;
    customGoalProcess.active = true;
    fixture.pathingBehavior.goal = goal;
    let settled = false;
    const arrive = (): void => {
      if (settled) return;
      settled = true;
      const pos = goalPosition(goal);
      bot.entity.position = { x: pos.x + 0.5, y: pos.y, z: pos.z + 0.5 };
      fixture.gameEventHandler.emitPathEvent(PathEvent.AT_GOAL);
    };
    const failNoPath = (): void => {
      if (settled) return;
      settled = true;
      fixture.pathingBehavior.lastFailureReason = 'exhausted';
      fixture.pathingBehavior.calcFailed = true;
      fixture.pathingBehavior.goal = null;
      customGoalProcess.onLostControl();
      fixture.gameEventHandler.emitPathEvent(PathEvent.CALC_FAILED);
    };
    // 延迟到微任务再跑钩子/到达，保证 navigator.goto 已挂上 signal 监听（abort 测试）。
    queueMicrotask(() => {
      if (settled) return;
      if (gotoHandler == null) {
        arrive();
        return;
      }
      let result: void | Promise<void>;
      try {
        result = gotoHandler(goal, bot, { arrive, failNoPath });
      } catch {
        failNoPath();
        return;
      }
      if (result != null && typeof (result as Promise<void>).then === 'function') {
        Promise.resolve(result).then(
          () => {
            if (!settled) arrive();
          },
          () => failNoPath(),
        );
      } else if (!settled) {
        arrive();
      }
    });
  };
  bot.fixture = fixture;
  bot.setGoto = (handler: GotoHandler | null): void => {
    gotoHandler = handler;
  };
  return bot;
}

test('FindFortress：非下界直接拒绝', async () => {
  const text = await findFortress(makeBot({ dimension: 'overworld' }), context(), {});
  assert.match(text, /只能在下界用/);
});

test('FindFortress：走满预算没发现，明确报告走到哪', async () => {
  const bot = makeBot({});
  const text = await findFortress(bot, context(), { direction: 'x+', maxDistance: 48 });
  assert.match(text, /朝 x\+ 走了 48 格没发现/);
});

test('FindFortress：发现下界砖就报告坐标', async () => {
  const text = await findFortress(makeBot({ hits: [{ x: 20, y: 64, z: 0 }] }), context(), {
    direction: 'x+',
    maxDistance: 48,
  });
  assert.match(text, /发现下界砖\/要塞/);
  assert.match(text, /\(20, 64, 0\)/);
});

test('FindFortress：寻路失败时把原因交回模型', async () => {
  const bot = makeBot({});
  bot.setGoto((_goal: any, _bot: any, outcome: GotoOutcome) => outcome.failNoPath());
  const text = await findFortress(bot, context(), { direction: 'x+', maxDistance: 24 });
  assert.match(text, /失败/);
  assert.match(text, /NoPath/);
});

test('FindFortress：停手按当前真实坐标报告进度，不照抄检查点', async () => {
  const bot = makeBot({});
  bot.entity.position = { x: 10.5, y: 64, z: 0.5 };
  const text = await stopFindFortress(bot, {
    origin: { x: 0, y: 64, z: 0 },
    direction: 'x+',
    walked: 96,
  });
  assert.match(text, /已停手/);
  assert.match(text, /x\+/);
  assert.match(text, /走了 10 格/);
  assert.doesNotMatch(text, /96 格/);
});

test('FindFortress：停手时坐标读不到或检查点缺少起点，如实报告无法确认实际进度', async () => {
  const unreadable = makeBot({});
  unreadable.entity.position = { x: Number.NaN, y: 64, z: 0.5 };
  const text = await stopFindFortress(unreadable, {
    origin: { x: 0, y: 64, z: 0 },
    direction: 'x+',
    walked: 24,
  });
  assert.match(text, /已停手/);
  assert.match(text, /坐标读不到/);
  assert.match(text, /无法确认实际进度/);
  assert.doesNotMatch(text, /走了 24 格/);

  const noOrigin = makeBot({});
  const missing = await stopFindFortress(noOrigin, { direction: 'x+', walked: 24 });
  assert.match(missing, /已停手/);
  assert.match(missing, /无法确认实际进度/);
  assert.match(missing, /24/);
  assert.doesNotMatch(missing, /走了 24 格/);
});

test('FindFortress：没有寻路引擎时明确失败，不虚报走了 N 格', async () => {
  const bot = makeBot({});
  delete bot.baritone;
  const checkpoints: unknown[] = [];
  const text = await findFortress(
    bot,
    { signal: new AbortController().signal, checkpoint: (value: unknown) => checkpoints.push(value) },
    { direction: 'x+', maxDistance: 48 },
  );
  assert.match(text, /失败/);
  assert.match(text, /寻路不可用/);
  assert.doesNotMatch(text, /走了/);
  assert.match(text, /实际已走 0 格/);
  assert.deepEqual(checkpoints, [], '一段都没走成就不上报已走检查点');
});

test('FindFortress：Navigator 因配置失败不可用时明确失败，不虚报走了 N 格', async () => {
  const bot = makeBot({});
  bot.fixture.baritone.settings = () => ({});
  const nav = navigatorFor(bot);
  assert.equal(nav.ensureReady(), false);
  assert.equal(nav.available, false);
  const checkpoints: unknown[] = [];
  const text = await findFortress(
    bot,
    { signal: new AbortController().signal, checkpoint: (value: unknown) => checkpoints.push(value) },
    { direction: 'x+', maxDistance: 48 },
  );
  assert.match(text, /失败/);
  assert.match(text, /寻路不可用/);
  assert.match(text, /寻路配置应用失败/);
  assert.doesNotMatch(text, /走了/);
  assert.deepEqual(checkpoints, [], '不可用时不上报伪造的行进进度');
});

test('要塞：部分烈焰人坐标不可读时准确报告未知数量', async () => {
  const bot = makeBot({});
  bot.entities = {
    '1': { id: 1, name: 'blaze', position: { x: 5, y: 64, z: 0.5 } },
    '2': { id: 2, name: 'blaze', position: { x: 60, y: 64, z: 0.5 } },
    '3': { id: 3, name: 'blaze', position: { x: Number.NaN, y: 64, z: 0.5 } },
    '4': { id: 4, name: 'blaze' },
  };
  const text = await findFortress(bot, context(), { direction: 'x+', maxDistance: 24 });
  assert.match(text, /附近有 1 只烈焰人/);
  assert.match(text, /坐标可读 2 只/);
  assert.match(text, /坐标不可读 2 只/);
  assert.match(text, /不能当作安全/);
  assert.doesNotMatch(text, /NaN/);

  const farBot = makeBot({});
  farBot.entities = {
    '1': { id: 1, name: 'blaze', position: { x: 60, y: 64, z: 0.5 } },
    '2': { id: 2, name: 'blaze', position: { x: Number.NaN, y: 64, z: 0.5 } },
  };
  const farText = await findFortress(farBot, context(), { direction: 'x+', maxDistance: 24 });
  assert.match(farText, /坐标可读 1 只/);
  assert.match(farText, /坐标不可读 1 只/);
  assert.match(farText, /不能当作安全/);
  assert.doesNotMatch(farText, /NaN/);
});

test('自身坐标非有限时不会算 NaN 距离', async () => {
  const bot = makeBot({ hits: [{ x: 20, y: 64, z: 0 }] });
  const text = await findFortress(
    bot,
    {
      signal: new AbortController().signal,
      checkpoint: () => {
        bot.entity.position = { x: Number.NaN, y: 64, z: 0.5 };
      },
    },
    { direction: 'x+', maxDistance: 24 },
  );
  assert.doesNotMatch(text, /NaN/);
  assert.match(text, /发现下界砖\/要塞在 \(20, 64, 0\)，但自己的坐标读不到，算不出距离/);

  const earlyBot = makeBot({});
  earlyBot.entity.position = { x: Number.NaN, y: 64, z: 0.5 };
  const early = await findFortress(earlyBot, context(), { direction: 'x+', maxDistance: 24 });
  assert.match(early, /还没有自己的位置/);
  assert.doesNotMatch(early, /NaN/);
});

test('要塞：自身坐标读不到时仍报告烈焰人可读/不可读数量且不当安全', async () => {
  const bot = makeBot({});
  bot.entities = {
    '1': { id: 1, name: 'blaze', position: { x: 5, y: 64, z: 0.5 } },
    '2': { id: 2, name: 'blaze', position: { x: 40, y: 64, z: 0.5 } },
    '3': { id: 3, name: 'blaze', position: { x: Number.NaN, y: 64, z: 0.5 } },
  };
  const text = await findFortress(
    bot,
    {
      signal: new AbortController().signal,
      checkpoint: () => {
        bot.entity.position = { x: Number.NaN, y: 64, z: 0.5 };
      },
    },
    { direction: 'x+', maxDistance: 24 },
  );
  assert.match(text, /检测到 3 只烈焰人（坐标可读 2 只、坐标不可读 1 只）/);
  assert.match(text, /自己的坐标读不到，无法计算距离，不能当作安全/);
  assert.doesNotMatch(text, /NaN/);

  // 全部烈焰人坐标不可读：自己的坐标可读也如实说明不可读数量，不当安全。
  const unreadableBlazes = makeBot({});
  unreadableBlazes.entities = {
    '1': { id: 1, name: 'blaze', position: { x: Number.NaN, y: 64, z: 0.5 } },
    '2': { id: 2, name: 'blaze' },
  };
  const unreadableText = await findFortress(unreadableBlazes, context(), { direction: 'x+', maxDistance: 24 });
  assert.match(unreadableText, /检测到 2 只烈焰人（坐标可读 0 只、坐标不可读 2 只）/);
  assert.match(unreadableText, /距离读不到，不能当作安全/);
});

test('要塞方块：区分坐标可读与不可读数量，不静默丢弃不可读项', async () => {
  // 两个命中：第一个坐标可读，第二个 blockAt 返回无 position 的方块（坐标不可读）。
  const bot = makeBot({
    hits: [
      { x: 20, y: 64, z: 0 },
      { x: 30, y: 64, z: 0 },
    ],
  });
  bot.blockAt = (position: { x: number; y: number; z: number }) =>
    position.x === 20
      ? { name: 'nether_bricks', position, boundingBox: 'block' }
      : { name: 'nether_bricks', boundingBox: 'block' };
  const mixed = await findFortress(bot, context(), { direction: 'x+', maxDistance: 24 });
  assert.match(mixed, /发现下界砖\/要塞(?:就在附近)?：\(20, 64, 0\)/);
  assert.match(mixed, /另有 1 个下界砖\/要塞坐标不可读/);

  // 全部命中坐标不可读：报“发现但坐标读不到”，不假装没发现。
  const allUnreadable = makeBot({ hits: [{ x: 20, y: 64, z: 0 }] });
  allUnreadable.blockAt = () => ({ name: 'nether_bricks', boundingBox: 'block' });
  const text = await findFortress(allUnreadable, context(), { direction: 'x+', maxDistance: 24 });
  assert.match(text, /发现下界砖\/要塞，但坐标读不到，算不出距离/);
});

test('FindFortress：朝向读不到且未给方向时不默认向南走', async () => {
  const bot = makeBot({});
  delete bot.entity.yaw;
  const text = await findFortress(bot, context(), { maxDistance: 24 });
  assert.match(text, /朝向读不到/);
  assert.match(text, /direction/);
  assert.doesNotMatch(text, /朝 z\+/);
});

test('FindFortress：goto 失败时按真实坐标报告已走距离并停止，不把未到达段计为已走', async () => {
  const checkpoints: any[] = [];
  const bot = makeBot({});
  bot.setGoto((_goal: any, b: any, outcome: GotoOutcome) => {
    b.entity.position = { x: 10.5, y: 64, z: 0.5 };
    outcome.failNoPath();
  });
  const text = await findFortress(
    bot,
    { signal: new AbortController().signal, checkpoint: (value: unknown) => checkpoints.push(value) },
    { direction: 'x+', maxDistance: 24 },
  );
  assert.match(text, /失败/);
  assert.match(text, /NoPath/);
  assert.match(text, /实际已走 10 格/);
  assert.doesNotMatch(text, /实际已走 24 格/);
  assert.deepEqual(checkpoints, [], '失败段不冒充到达，不上报检查点');
});

test('FindFortress：goto 零前进失败时如实报 0 格，不继续尝试下一段', async () => {
  const checkpoints: any[] = [];
  const bot = makeBot({});
  bot.setGoto((_goal: any, _b: any, outcome: GotoOutcome) => outcome.failNoPath());
  const text = await findFortress(
    bot,
    { signal: new AbortController().signal, checkpoint: (value: unknown) => checkpoints.push(value) },
    { direction: 'x+', maxDistance: 48 },
  );
  const goalXs = bot.fixture.customGoalProcess.setGoalAndPathCalls.map((goal: any) => goal.toJSON().x);
  assert.deepEqual(goalXs, [24], '失败后不跳到名义 48');
  assert.match(text, /失败/);
  assert.match(text, /实际已走 0 格/);
  assert.doesNotMatch(text, /走了 48 格/);
  assert.deepEqual(checkpoints, []);
});

test('FindFortress：外部 stop 打断 goto 时按真实坐标报告进度，不当作寻路失败', async () => {
  const controller = new AbortController();
  const checkpoints: any[] = [];
  const bot = makeBot({});
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  bot.setGoto((_goal: any, b: any) => {
    b.entity.position = { x: 10.5, y: 64, z: 0.5 };
    markStarted();
    return new Promise<void>(() => {});
  });
  const pending = findFortress(
    bot,
    { signal: controller.signal, checkpoint: (value: unknown) => checkpoints.push(value) },
    { direction: 'x+', maxDistance: 48 },
  );
  await started;
  navigatorFor(bot).stop();
  const text = await pending;
  assert.match(text, /被打断/);
  assert.match(text, /走了 10 格/);
  assert.equal(controller.signal.aborted, false);
  assert.equal(checkpoints.at(-1)?.walked, 10);
});

test('FindFortress：goto 失败且自身坐标读不到时如实停下，不虚报进度', async () => {
  const checkpoints: unknown[] = [];
  const bot = makeBot({});
  bot.setGoto((_goal: any, b: any, outcome: GotoOutcome) => {
    b.entity.position = { x: Number.NaN, y: 64, z: 0.5 };
    outcome.failNoPath();
  });
  const text = await findFortress(
    bot,
    { signal: new AbortController().signal, checkpoint: (value: unknown) => checkpoints.push(value) },
    { direction: 'x+', maxDistance: 48 },
  );
  assert.match(text, /失败/);
  assert.match(text, /坐标读不到/);
  assert.match(text, /无法确认已走距离/);
  assert.doesNotMatch(text, /实际已走 (24|48) 格/);
  assert.deepEqual(checkpoints, []);
});

test('FindFortress：maxDistance 非法时明确报错，不静默返回 0 格', async () => {
  for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '48', 24.5]) {
    const checkpoints: unknown[] = [];
    const bot = makeBot({});
    const text = await findFortress(
      bot,
      { signal: new AbortController().signal, checkpoint: (value: unknown) => checkpoints.push(value) },
      { direction: 'x+', maxDistance: value },
    );
    assert.match(text, /maxDistance/, `maxDistance=${String(value)} 应报参数错误`);
    assert.match(text, /无效|必须/);
    assert.equal(bot.fixture.customGoalProcess.setGoalAndPathCalls.length, 0, '非法参数不应开始寻路');
    assert.deepEqual(checkpoints, []);
  }
});

test('FindFortress：检查点坐标或已走距离无效时明确报错', async () => {
  const badOrigin = makeBot({});
  const originText = await findFortress(
    badOrigin,
    context(),
    { direction: 'x+', maxDistance: 24 },
    { origin: { x: Number.NaN, y: 64, z: 0 } },
  );
  assert.match(originText, /检查点/);
  assert.match(originText, /origin/);
  assert.equal(badOrigin.fixture.customGoalProcess.setGoalAndPathCalls.length, 0);

  const badWalked = makeBot({});
  const walkedText = await findFortress(
    badWalked,
    context(),
    { direction: 'x+', maxDistance: 24 },
    { origin: { x: 0, y: 64, z: 0 }, walked: Number.NaN },
  );
  assert.match(walkedText, /检查点/);
  assert.match(walkedText, /walked/);
  assert.equal(badWalked.fixture.customGoalProcess.setGoalAndPathCalls.length, 0);
});

test('FindFortress：扫描不受 4 个命中上限约束，不因近处不可读而漏掉可读目标', async () => {
  const bot = makeBot({});
  const positions = [
    { x: 5, y: 64, z: 0 },
    { x: 6, y: 64, z: 0 },
    { x: 7, y: 64, z: 0 },
    { x: 8, y: 64, z: 0 },
    { x: 40, y: 64, z: 0 },
  ];
  bot.findBlocks = (opts: { matching: number[]; count?: number }) => {
    if (!opts.matching.includes(1)) return [];
    const sorted = [...positions].sort((a, b) => (a.x - 0.5) ** 2 - (b.x - 0.5) ** 2);
    const count = opts.count ?? 1;
    return Number.isFinite(count) ? sorted.slice(0, count) : sorted;
  };
  bot.blockAt = (position: { x: number; y: number; z: number }) =>
    position.x === 40
      ? { name: 'nether_bricks', position, boundingBox: 'block' }
      : { name: 'nether_bricks', boundingBox: 'block' };
  const text = await findFortress(bot, context(), { direction: 'x+', maxDistance: 24 });
  assert.match(text, /发现下界砖\/要塞(?:就在附近)?：\(40, 64, 0\)/);
  assert.match(text, /另有 4 个下界砖\/要塞坐标不可读/);
  assert.doesNotMatch(text, /坐标读不到，算不出距离/);
});

test('FindFortress：目标高度按记载夹在 60–80 之间', async () => {
  for (const [y, expected] of [
    [20, 60],
    [100, 80],
  ] as const) {
    const bot = makeBot({});
    bot.entity.position = { x: 0.5, y, z: 0.5 };
    await findFortress(bot, context(), { direction: 'x+', maxDistance: 24 });
    const goalYs = bot.fixture.customGoalProcess.setGoalAndPathCalls.map((goal: any) => goal.toJSON().y);
    assert.deepEqual(goalYs, [expected]);
  }
});

test('FindFortress：中断等待时如实报告已走进度，不把取消当寻路失败', async () => {
  const controller = new AbortController();
  const bot = makeBot({});
  bot.setGoto(() => new Promise<void>(() => {}));
  setTimeout(() => controller.abort(), 5);
  const text = await findFortress(
    bot,
    { signal: controller.signal, checkpoint: () => {} },
    { direction: 'x+', maxDistance: 24 },
  );
  assert.match(text, /被打断/);
  assert.match(text, /走了 0 格/);
});

test('FindFortress：goto 被取消时按当前真实坐标投影报告进度，不返回旧检查点', async () => {
  const controller = new AbortController();
  const checkpoints: any[] = [];
  const bot = makeBot({});
  bot.setGoto((_goal: any, b: any) => {
    b.entity.position = { x: 10.5, y: 64, z: 0.5 };
    queueMicrotask(() => controller.abort());
    return new Promise<void>(() => {});
  });
  const text = await findFortress(
    bot,
    { signal: controller.signal, checkpoint: (value: unknown) => checkpoints.push(value) },
    { direction: 'x+', maxDistance: 48 },
  );
  assert.match(text, /被打断/);
  assert.match(text, /走了 10 格/);
  assert.equal(checkpoints.at(-1)?.walked, 10);
});

test('FindFortress：取消时坐标读不到如实报未知，不猜旧检查点进度', async () => {
  const controller = new AbortController();
  const checkpoints: any[] = [];
  const bot = makeBot({});
  bot.setGoto((_goal: any, b: any) => {
    b.entity.position = { x: Number.NaN, y: 64, z: 0.5 };
    queueMicrotask(() => controller.abort());
    return new Promise<void>(() => {});
  });
  const text = await findFortress(
    bot,
    { signal: controller.signal, checkpoint: (value: unknown) => checkpoints.push(value) },
    { direction: 'x+', maxDistance: 48 },
    { origin: { x: 0, y: 64, z: 0 }, direction: 'x+', walked: 0 },
  );
  assert.match(text, /被打断/);
  assert.match(text, /坐标读不到/);
  assert.match(text, /无法确认/);
  assert.doesNotMatch(text, /已经朝 x\+ 走了/);
  assert.deepEqual(checkpoints, []);
});

test('FindFortress：检查点已走超过 maxDistance 时不再前进并明确报告', async () => {
  const bot = makeBot({});
  const text = await findFortress(
    bot,
    context(),
    { direction: 'x+', maxDistance: 48 },
    { origin: { x: 0, y: 64, z: 0 }, direction: 'x+', walked: 100 },
  );
  assert.equal(bot.fixture.customGoalProcess.setGoalAndPathCalls.length, 0);
  assert.match(text, /100 格/);
  assert.match(text, /maxDistance/);
  assert.match(text, /48/);
});

test('FindFortress：direction 优先级为显式合法值 > 检查点方向 > 当前朝向，非法值按未给处理', async () => {
  const bot = makeBot({});
  const invalidText = await findFortress(
    bot,
    context(),
    { direction: 'bad', maxDistance: 24 },
    { origin: { x: 0, y: 64, z: 0 }, direction: 'z-', walked: 0 },
  );
  const goals = bot.fixture.customGoalProcess.setGoalAndPathCalls.map((goal: any) => goal.toJSON());
  assert.equal(goals.at(-1).x, 0);
  assert.equal(goals.at(-1).z, -24);
  assert.match(invalidText, /朝 z- 走了/);

  const second = makeBot({});
  await findFortress(
    second,
    context(),
    { direction: 'x+', maxDistance: 24 },
    { origin: { x: 0, y: 64, z: 0 }, direction: 'z-', walked: 0 },
  );
  const secondGoals = second.fixture.customGoalProcess.setGoalAndPathCalls.map((goal: any) => goal.toJSON());
  assert.equal(secondGoals[0].x, 24);
  assert.equal(secondGoals[0].z, 0);
});
