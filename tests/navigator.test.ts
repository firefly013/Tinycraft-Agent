/** 寻路适配器：full/hunt 配置切换与只读 hunt 路线预检。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { navigatorFor } from '../src/body/navigator.ts';
import type { HuntPathResult } from '../src/body/hunt.ts';

function fakeBot() {
  const require = createRequire(import.meta.url);
  const mcData = require('minecraft-data')('1.21.4');
  const installed: any[] = [];
  const pathCalls: Array<{ movements: any; startPos: any; goal: any; options: any }> = [];
  const getPathToCalls: unknown[] = [];
  const gotos: unknown[] = [];
  let slices: HuntPathResult[] = [{ status: 'success', path: [] }];
  let continued = 0;
  const pathfinder = {
    thinkTimeout: 0,
    searchRadius: 0,
    setMovements: (movements: unknown) => installed.push(movements),
    *getPathFromTo(movements: unknown, startPos: unknown, goal: unknown, options: unknown) {
      pathCalls.push({ movements, startPos, goal, options });
      for (let index = 0; index < slices.length; index += 1) {
        // 每恢复一次生成器就多消费了一片（第一片在首次 next() 时消费）。
        if (index > 0) continued += 1;
        yield { result: slices[index], astarContext: { preflight: true } };
      }
    },
    getPathTo: (...args: unknown[]) => {
      getPathToCalls.push(args);
      return slices[0];
    },
    goto: async (goal: unknown) => {
      gotos.push(goal);
    },
    setGoal: (goal: unknown) => {
      gotos.push(goal);
    },
    stop: () => {},
  };
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const bot: any = {
    version: '1.21.4',
    registry: mcData,
    entity: { position: { x: 0, y: 64, z: 0 } },
    inventory: { items: () => [] },
    blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
    pathfinder,
    collectBlock: {},
    on: (name: string, handler: (...args: unknown[]) => void) => {
      const list = listeners.get(name) ?? [];
      list.push(handler);
      listeners.set(name, list);
    },
  };
  return {
    bot,
    pathfinder,
    installed,
    pathCalls,
    getPathToCalls,
    gotos,
    continued: () => continued,
    setNextResult: (result: HuntPathResult) => {
      slices = [result];
    },
    setSlices: (next: HuntPathResult[]) => {
      slices = next;
    },
    emit: (name: string, ...args: unknown[]) => {
      for (const handler of listeners.get(name) ?? []) handler(...args);
    },
  };
}

test('ensureMovements 切换 full/hunt 并同步 collectblock，省略参数沿用当前模式', () => {
  const { bot, pathfinder, installed } = fakeBot();
  const nav = navigatorFor(bot);
  assert.equal(nav.movementMode(), 'full', '初始模式是 full');

  assert.equal(nav.ensureMovements(), true);
  assert.equal(nav.movementMode(), 'full');
  assert.equal(installed.length, 1);
  assert.equal(pathfinder.thinkTimeout, 20_000);
  assert.equal(pathfinder.searchRadius, -1);
  assert.equal(bot.collectBlock.movements, installed[0]);

  assert.equal(nav.ensureMovements('hunt'), true);
  assert.equal(nav.movementMode(), 'hunt');
  assert.equal(installed.length, 2);
  assert.equal(installed[1].canDig, false);
  assert.equal(installed[1].allow1by1towers, false);
  assert.deepEqual(installed[1].scafoldingBlocks, []);
  assert.equal(bot.collectBlock.movements, installed[1]);

  // 省略参数沿用当前模式：狩猎期间近战原语内部的 ensureMovements() 不会把配置重置成 full。
  assert.equal(nav.ensureMovements(), true);
  assert.equal(nav.movementMode(), 'hunt');
  assert.equal(installed.length, 2, '同模式幂等，不重复安装');

  assert.equal(nav.ensureMovements('full'), true);
  assert.equal(nav.movementMode(), 'full');
  assert.equal(installed.length, 3);
  assert.equal(installed[2].canDig, true);
  assert.equal(installed[2].allow1by1towers, true);
  assert.ok(installed[2].scafoldingBlocks.length > 0);
  assert.equal(bot.collectBlock.movements, installed[2]);
});

test('planHuntPath 用 hunt 配置异步预检，不调用 getPathTo、不移动也不改装当前寻路配置', async () => {
  const { bot, installed, pathCalls, getPathToCalls, gotos, continued, setNextResult } = fakeBot();
  const nav = navigatorFor(bot);
  assert.equal(nav.ensureMovements('full'), true);
  assert.equal(installed.length, 1);

  setNextResult({
    status: 'success',
    path: [
      { x: 1, y: 64, z: 0, toBreak: [], toPlace: [] },
      { x: 5, y: 64, z: 0, toBreak: [{ x: 5, y: 64, z: 0 }], toPlace: [] },
    ],
  });
  const result = await nav.planHuntPath({ x: 6.4, y: 64.2, z: 0.2 });

  assert.deepEqual(result, {
    status: 'success',
    path: [
      { x: 1, y: 64, z: 0, toBreak: [], toPlace: [] },
      { x: 5, y: 64, z: 0, toBreak: [{ x: 5, y: 64, z: 0 }], toPlace: [] },
    ],
  });
  assert.equal(pathCalls.length, 1, '走底层 getPathFromTo 生成器，不发起移动');
  assert.equal(getPathToCalls.length, 0, '不经过会覆盖 astarContext 的 getPathTo');
  assert.equal(continued(), 0, '首片已是最终状态，不再继续迭代');
  const call = pathCalls[0]!;
  assert.equal(call.movements.canDig, false, '预检使用 hunt 配置');
  assert.equal(call.movements.allow1by1towers, false);
  assert.deepEqual(call.movements.scafoldingBlocks, []);
  assert.equal(call.startPos, bot.entity.position, '从当前位置开始预检');
  assert.deepEqual(call.options, {}, '不新增超时/上限，沿用 pathfinder 现有预算');
  assert.equal(call.goal.constructor.name, 'GoalNear');
  assert.deepEqual([call.goal.x, call.goal.y, call.goal.z], [6, 64, 0], '目标坐标取整传给 goal');
  assert.equal(call.goal.rangeSq, 9, 'GoalNear 覆盖近战攻击距离 3 格');
  assert.equal(gotos.length, 0, '预检不调用 goto/setGoal');
  assert.equal(installed.length, 1, '预检不改装已安装的寻路配置');
  assert.equal(nav.movementMode(), 'full');

  let offset = 0;
  for (const status of ['noPath', 'timeout'] as const) {
    offset += 1;
    setNextResult({ status, path: [] });
    assert.deepEqual(await nav.planHuntPath({ x: 6 + offset, y: 64, z: 0 }), { status, path: [] });
  }
  assert.equal(pathCalls.length, 3);
  assert.equal(getPathToCalls.length, 0);
  assert.equal(gotos.length, 0);
  assert.equal(nav.movementMode(), 'full');
});

test('planHuntPath 跨片异步推进：partial 前缀不算路线，片间让出事件循环直到 success', async () => {
  const { bot, pathCalls, continued, setSlices } = fakeBot();
  const nav = navigatorFor(bot);
  const partialPath = [{ x: 1, y: 64, z: 0, toBreak: [], toPlace: [] }];
  const fullPath = [
    { x: 1, y: 64, z: 0, toBreak: [], toPlace: [] },
    { x: 5, y: 64, z: 0, toBreak: [], toPlace: [] },
  ];
  setSlices([
    { status: 'partial', path: partialPath },
    { status: 'partial', path: partialPath },
    { status: 'partial', path: partialPath },
    { status: 'success', path: fullPath },
  ]);
  let eventLoopTurned = false;
  setImmediate(() => {
    eventLoopTurned = true;
  });

  const pending = nav.planHuntPath({ x: 6.4, y: 64.2, z: 0.2 });
  assert.ok(pending instanceof Promise, '预检返回 Promise，不要求同步阻塞等完整 A*');
  assert.equal(pathCalls.length, 1);
  assert.equal(continued(), 0, '首片 partial 后同步返回；未在本轮事件循环里跑完后续片');
  assert.equal(eventLoopTurned, false);

  const result = await pending;
  assert.deepEqual(result, { status: 'success', path: fullPath });
  assert.equal(eventLoopTurned, true, '片间让出事件循环，后续片在 macrotask 之后继续');
  assert.equal(continued(), 3, '连续跨过 3 个 partial 分片，未设隐藏分片上限');
});

test('planHuntPath 不可达目标沿既有 status 收口为 timeout/noPath，不把 partial 前缀当合格', async () => {
  const { bot, pathCalls, continued, setSlices } = fakeBot();
  const nav = navigatorFor(bot);
  setSlices([
    { status: 'partial', path: [{ x: 1, y: 64, z: 0, toBreak: [], toPlace: [] }] },
    { status: 'timeout', path: [] },
  ]);
  assert.deepEqual(await nav.planHuntPath({ x: 10, y: 64, z: 0 }), { status: 'timeout', path: [] });
  assert.equal(pathCalls.length, 1, '一次预检只启动一个生成器');
  assert.equal(continued(), 1, '跨过 partial 片后在既有 timeout 状态收口');
  assert.deepEqual(await nav.planHuntPath({ x: 10.9, y: 64, z: 0.2 }), { status: 'timeout', path: [] });
  assert.equal(pathCalls.length, 1, '同一方块位置的不可达结果被缓存，不重复 A*');
  assert.equal(continued(), 1);

  setSlices([
    { status: 'partial', path: [] },
    { status: 'noPath', path: [] },
  ]);
  assert.deepEqual(await nav.planHuntPath({ x: 12, y: 64, z: 0 }), { status: 'noPath', path: [] });
  assert.equal(pathCalls.length, 2);
  assert.equal(continued(), 2);
});

test('planHuntPath 按（目标方块位置，机器人方块位置）缓存并复用进行中搜索', async () => {
  const { bot, pathCalls, continued, setSlices } = fakeBot();
  const nav = navigatorFor(bot);
  setSlices([
    { status: 'partial', path: [{ x: 1, y: 64, z: 0, toBreak: [], toPlace: [] }] },
    { status: 'success', path: [{ x: 5, y: 64, z: 0, toBreak: [], toPlace: [] }] },
  ]);
  const target = { x: 6.4, y: 64.2, z: 0.2 };
  const first = nav.planHuntPath(target);
  const second = nav.planHuntPath({ x: 6.9, y: 64.1, z: 0.2 });
  assert.equal(pathCalls.length, 1, '同方块位置并发调用复用同一进行中的预检');
  const [r1, r2] = await Promise.all([first, second]);
  assert.deepEqual(r1, r2);
  assert.equal(r1.status, 'success');
  assert.equal(pathCalls.length, 1);
  assert.equal(continued(), 1, '同一搜索只推进一次生成器');

  const cached = await nav.planHuntPath(target);
  assert.deepEqual(cached, r1);
  assert.equal(pathCalls.length, 1, '位置未变的成功结果命中缓存，不再启动 A*');
  assert.equal(continued(), 1);

  await nav.planHuntPath({ x: 7.4, y: 64.2, z: 0.2 });
  assert.equal(pathCalls.length, 2, '目标方块位置变化后重新预检');
  bot.entity.position = { x: 4.5, y: 64, z: 0 };
  await nav.planHuntPath({ x: 7.4, y: 64.2, z: 0.2 });
  assert.equal(pathCalls.length, 3, '机器人方块位置变化后重新预检');
});

test('狩猎缓存：世界方块变化使路线需挖/放时失效并重算', async () => {
  const fake = fakeBot();
  const { bot, pathCalls, setNextResult, emit } = fake;
  const nav = navigatorFor(bot);
  const blocks = new Map<string, string>();
  bot.blockAt = (pos: { x: number; y: number; z: number }) => ({
    name: blocks.get(`${pos.x},${pos.y},${pos.z}`) ?? 'air',
    boundingBox: 'empty',
    position: pos,
  });
  const target = { x: 6, y: 64, z: 0 };
  const dryPath: HuntPathResult = {
    status: 'success',
    path: [
      { x: 1, y: 64, z: 0, toBreak: [], toPlace: [] },
      { x: 5, y: 64, z: 0, toBreak: [], toPlace: [] },
    ],
  };
  setNextResult(dryPath);
  assert.deepEqual(await nav.planHuntPath(target), dryPath);
  assert.equal(pathCalls.length, 1);

  // 同位置世界方块变化：路线节点被堵住，重算后拿到需要挖方块的新路线。
  blocks.set('5,64,0', 'stone');
  const digPath: HuntPathResult = {
    status: 'success',
    path: [
      { x: 1, y: 64, z: 0, toBreak: [], toPlace: [] },
      { x: 5, y: 64, z: 0, toBreak: [{ x: 5, y: 64, z: 0 }], toPlace: [] },
    ],
  };
  setNextResult(digPath);
  assert.deepEqual(await nav.planHuntPath(target), digPath);
  assert.equal(pathCalls.length, 2, '路径节点方块变化使缓存失效并重算');
  assert.equal(pathCalls[1]?.movements, pathCalls[0]?.movements, '重算仍使用同一套 hunt 限制配置');

  // 方块版本事件（如方块更新/chunk 变化）同样使缓存失效，即使路径节点快照未变。
  emit('blockUpdate', null, { name: 'stone' });
  const rerunPath: HuntPathResult = {
    status: 'success',
    path: [{ x: 1, y: 64, z: 0, toBreak: [], toPlace: [] }],
  };
  setNextResult(rerunPath);
  assert.deepEqual(await nav.planHuntPath(target), rerunPath);
  assert.equal(pathCalls.length, 3, '收到世界更新事件后缓存失效并重算');
});

test('planHuntPath 世界版本变化作废进行中搜索返回 cancelled 且不缓存', async () => {
  const { bot, pathCalls, setSlices, setNextResult, emit } = fakeBot();
  const nav = navigatorFor(bot);
  const target = { x: 6, y: 64, z: 0 };
  setSlices([
    { status: 'partial', path: [{ x: 1, y: 64, z: 0, toBreak: [], toPlace: [] }] },
    { status: 'success', path: [{ x: 5, y: 64, z: 0, toBreak: [], toPlace: [] }] },
  ]);
  const pending = nav.planHuntPath(target);
  emit('blockUpdate', null, { name: 'stone' });
  assert.deepEqual(await pending, { status: 'cancelled', path: [] }, '世界版本变化作废预检，不返回真实不可达 noPath');
  assert.equal(pathCalls.length, 1);
  setNextResult({ status: 'success', path: [{ x: 5, y: 64, z: 0, toBreak: [], toPlace: [] }] });
  assert.equal((await nav.planHuntPath(target)).status, 'success', '作废结果未入缓存，按新版本重算');
  assert.equal(pathCalls.length, 2);
});

test('狩猎缓存：按活跃目标同步回收且不设固定条数上限', async () => {
  const { bot, pathCalls, setNextResult, setSlices, continued } = fakeBot();
  const nav = navigatorFor(bot);
  const targets = Array.from({ length: 64 }, (_, index) => ({ x: 10 + index, y: 64, z: 0 }));
  const pathTo = (target: { x: number; y: number; z: number }): HuntPathResult => ({
    status: 'success',
    path: [{ x: target.x, y: 64, z: 0, toBreak: [], toPlace: [] }],
  });
  for (const target of targets) {
    setNextResult(pathTo(target));
    await nav.planHuntPath(target);
  }
  assert.equal(pathCalls.length, targets.length);
  for (const target of targets) {
    assert.deepEqual(await nav.planHuntPath(target), pathTo(target), '活跃目标命中缓存');
  }
  assert.equal(pathCalls.length, targets.length, '64 个活跃条目全部保留，不设固定条数上限');

  // 目标离开：同步到仍活跃集合后按目标生命周期回收离开目标的缓存。
  const active = targets.slice(32);
  nav.pruneHuntPaths(active);
  for (const target of targets.slice(0, 32)) {
    setNextResult(pathTo(target));
    await nav.planHuntPath(target);
  }
  assert.equal(pathCalls.length, targets.length + 32, '离开目标的缓存已回收并重新预检');
  await nav.planHuntPath(active[0]!);
  assert.equal(pathCalls.length, targets.length + 32, '仍活跃的目标缓存保留');

  // 进行中的搜索在目标离开时取消，且取消结果不写入缓存。
  const departing = { x: 99, y: 64, z: 0 };
  setSlices([{ status: 'partial', path: [] }, pathTo(departing)]);
  const pending = nav.planHuntPath(departing);
  assert.equal(pathCalls.length, targets.length + 33, '首片 partial 后暂停等待下一片');
  assert.equal(continued(), 0);
  nav.pruneHuntPaths(active);
  assert.deepEqual(await pending, { status: 'cancelled', path: [] }, '目标离开作废预检而非真实不可达');
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(continued(), 0, '目标离开后不再推进后续分片');
  setNextResult(pathTo(departing));
  assert.deepEqual(await nav.planHuntPath(departing), pathTo(departing));
  assert.equal(pathCalls.length, targets.length + 34, '取消结果未写入缓存，重新预检');

  // 机器人离开方块位置：整批缓存回收。
  bot.entity.position = { x: 3, y: 64, z: 3 };
  setNextResult(pathTo(active[0]!));
  await nav.planHuntPath(active[0]!);
  assert.equal(pathCalls.length, targets.length + 35, '机器人换位后缓存整批回收并重算');
});

test('planHuntPath 取消时不等待后续分片，也不缓存中止结果', async () => {
  const { bot, pathCalls, continued, setSlices } = fakeBot();
  const nav = navigatorFor(bot);
  setSlices([
    { status: 'partial', path: [] },
    { status: 'success', path: [{ x: 5, y: 64, z: 0, toBreak: [], toPlace: [] }] },
  ]);
  const aborter = new AbortController();
  const pending = nav.planHuntPath({ x: 6, y: 64, z: 0 }, aborter.signal);
  assert.equal(pathCalls.length, 1);
  assert.equal(continued(), 0);
  aborter.abort();
  assert.deepEqual(await pending, { status: 'cancelled', path: [] }, '取消作废预检而非真实不可达');
  const alreadyAborted = new AbortController();
  alreadyAborted.abort();
  assert.deepEqual(
    await nav.planHuntPath({ x: 6, y: 64, z: 0 }, alreadyAborted.signal),
    { status: 'cancelled', path: [] },
    '已中止信号直接返回作废且不缓存',
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(continued(), 0, '中止后不再推进后续分片');

  setSlices([{ status: 'success', path: [{ x: 6, y: 64, z: 0, toBreak: [], toPlace: [] }] }]);
  const retried = await nav.planHuntPath({ x: 6, y: 64, z: 0 });
  assert.equal(retried.status, 'success', '中止结果未被缓存，下一次重新预检');
  assert.equal(pathCalls.length, 2);
});

test('planHuntPath 取消判据异常时按已取消收口（fail-closed）且不缓存', async () => {
  const { bot, pathCalls } = fakeBot();
  const nav = navigatorFor(bot);
  const result = await nav.planHuntPath({ x: 6, y: 64, z: 0 }, undefined, () => {
    throw new Error('取消判据读不到');
  });
  assert.deepEqual(result, { status: 'cancelled', path: [] }, '无法确认调用方仍需结果时取消，不冒充不可达');
  assert.equal(pathCalls.length, 0, '不发起 A* 预检');

  const retried = await nav.planHuntPath({ x: 6, y: 64, z: 0 });
  assert.equal(retried.status, 'success', '取消结果未写入缓存，正常调用仍可预检');
  assert.equal(pathCalls.length, 1);
});

test('planHuntPath 搜索生成器抛出异常按作废收口且不缓存（下一次重新预检可成功）', async () => {
  const { bot, pathCalls } = fakeBot();
  const original = (bot.pathfinder as any).getPathFromTo.bind(bot.pathfinder);
  let calls = 0;
  (bot.pathfinder as any).getPathFromTo = function* (...args: unknown[]) {
    calls += 1;
    if (calls === 1) throw new Error('transient search failure');
    yield* original(...args);
  };
  const nav = navigatorFor(bot);
  const first = await nav.planHuntPath({ x: 6, y: 64, z: 0 });
  assert.deepEqual(first, { status: 'cancelled', path: [] }, '生成器异常是搜索失败/未知，不冒充真实 noPath');
  assert.equal(pathCalls.length, 0, '第一次抛错没有生产结果');
  const retried = await nav.planHuntPath({ x: 6, y: 64, z: 0 });
  assert.equal(retried.status, 'success', '异常结果不写入缓存，下一次重新预检成功');
  assert.equal(pathCalls.length, 1);
  assert.equal(calls, 2, '确实发起两次搜索');
});

test('planHuntPath 起点位置不可读按作废收口且不缓存（不把未知起点当不可达）', async () => {
  const { bot, pathCalls } = fakeBot();
  const nav = navigatorFor(bot);
  bot.entity.position = { x: Number.NaN, y: 64, z: 0 };
  assert.deepEqual(await nav.planHuntPath({ x: 6, y: 64, z: 0 }), { status: 'cancelled', path: [] });
  bot.entity.position = null;
  assert.deepEqual(await nav.planHuntPath({ x: 6, y: 64, z: 0 }), { status: 'cancelled', path: [] });
  assert.equal(pathCalls.length, 0, '起点未知不发起 A* 预检');
  bot.entity.position = { x: 0, y: 64, z: 0 };
  const retried = await nav.planHuntPath({ x: 6, y: 64, z: 0 });
  assert.equal(retried.status, 'success', '未知起点结果不缓存，位置恢复后正常预检');
  assert.equal(pathCalls.length, 1);
});

test('planHuntPath 在缺少 getPathFromTo 或注册表时返回 noPath（不退回 getPathTo，准入 fail-closed）', async () => {
  const noGenerator = fakeBot();
  delete (noGenerator.bot.pathfinder as any).getPathFromTo;
  assert.deepEqual(await navigatorFor(noGenerator.bot).planHuntPath({ x: 1, y: 64, z: 1 }), {
    status: 'noPath',
    path: [],
  });
  assert.equal(noGenerator.getPathToCalls.length, 0, '不退回 getPathTo');

  const noRegistry = fakeBot();
  noRegistry.bot.registry = undefined;
  assert.deepEqual(await navigatorFor(noRegistry.bot).planHuntPath({ x: 1, y: 64, z: 1 }), {
    status: 'noPath',
    path: [],
  });
  assert.equal(noRegistry.getPathToCalls.length, 0);
});

test('ensureMovements 失败后进入不可用状态：available=false、goto 明确拒绝、不退回默认配置', async () => {
  const { bot, pathfinder, gotos, pathCalls } = fakeBot();
  const nav = navigatorFor(bot);
  assert.equal(nav.available, true, '初始化失败前寻路插件存在');
  pathfinder.setMovements = () => {
    throw new Error('安装 Movements 失败');
  };

  assert.equal(nav.ensureMovements(), false, '安装失败返回 false');
  assert.equal(nav.available, false, '失败后进入不可用状态');
  assert.equal(nav.ensureMovements(), false, '不可用状态粘滞，不重试默认配置');
  const context = { signal: new AbortController().signal, checkpoint: () => {} };
  await assert.rejects(nav.goto({}, context, { timeoutMs: 1000 }), /寻路不可用/);
  assert.equal(gotos.length, 0, '不调用 pathfinder.goto（默认配置可能乱挖乱放）');
  assert.deepEqual(await nav.planHuntPath({ x: 1, y: 64, z: 1 }), { status: 'noPath', path: [] });
  assert.equal(pathCalls.length, 0, '不可用时不发起狩猎路线预检');
});

test('ensureMovements 切换模式失败也进入不可用状态，不退回复用旧配置', async () => {
  const { bot, pathfinder, gotos, pathCalls } = fakeBot();
  const nav = navigatorFor(bot);
  assert.equal(nav.ensureMovements('full'), true);
  pathfinder.setMovements = () => {
    throw new Error('切换 hunt 失败');
  };

  assert.equal(nav.ensureMovements('hunt'), false);
  assert.equal(nav.available, false);
  assert.equal(nav.ensureMovements('full'), false, '失败后不再重装旧配置');
  await assert.rejects(
    nav.goto({}, { signal: new AbortController().signal, checkpoint: () => {} }, { timeoutMs: 1000 }),
    /寻路不可用/,
  );
  assert.equal(gotos.length, 0);
  assert.deepEqual(await nav.planHuntPath({ x: 1, y: 64, z: 1 }), { status: 'noPath', path: [] });
  assert.equal(pathCalls.length, 0);
});
