/** 安全撤退：离线地形规划、受控行走与逃跑循环。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_RETREAT_CONFIG,
  isStandableDryPoint,
  planRetreat,
  resolveStandableDryPoint,
  retreatPointKey,
  runSafeRetreat,
  safetyMarginAt,
} from '../src/body/retreat.ts';
import { isSafeFrom, safeDistanceFor } from '../src/body/threat.ts';
import type { MobSighting } from '../src/body/threat.ts';
import type {
  RetreatBlockAt,
  RetreatBlockLike,
  RetreatDeps,
  RetreatHostile,
  RetreatObservation,
  RetreatPoint,
  RetreatWalker,
} from '../src/body/retreat.ts';

const self: RetreatPoint = { x: 0.5, y: 64, z: 0.5 };

function zombie(x: number, z = 0.5): RetreatHostile {
  return { name: 'zombie', position: { x, y: 64, z } };
}

function block(name: string): RetreatBlockLike {
  return {
    name,
    boundingBox: name === 'air' || name === 'water' || name === 'fire' ? 'empty' : 'block',
  };
}

function flatWorld(overrides: Record<string, RetreatBlockLike | null> = {}): RetreatBlockAt {
  return (x, y, z) => {
    const key = `${x},${y},${z}`;
    if (Object.hasOwn(overrides, key)) return overrides[key] ?? null;
    return y <= 63 ? block('stone') : block('air');
  };
}

test('安全间距：取到所有敌对目标距离减安全距离的最小值；无敌对目标为无穷', () => {
  assert.equal(safetyMarginAt(self, []), Number.POSITIVE_INFINITY);
  assert.equal(
    safetyMarginAt({ x: 0, y: 64, z: 0 }, [
      { name: 'zombie', position: { x: 0, y: 64, z: 0 } },
      { name: 'spider', position: { x: 10, y: 64, z: 0 } },
    ]),
    -43.75,
  );
});

test('未知生物的安全距离按未知处理：safeDistanceFor null、isSafeFrom false、安全间距负无穷', () => {
  assert.equal(safeDistanceFor('unknown_mob'), null);
  assert.equal(safeDistanceFor('unknown_mob', {}), null, '实体无 attributes：安全距离仍未知');
  assert.equal(
    safeDistanceFor('unknown_mob', { attributes: { 'minecraft:max_health': { value: 20 } } }),
    null,
    '实体无 follow_range 属性：安全距离仍未知',
  );
  assert.equal(safeDistanceFor('zombie'), 43.75);
  const unknown: MobSighting = {
    id: 1,
    name: 'unknown_mob',
    distance: 100,
    position: { x: 100, y: 64, z: 0.5 },
    hp: 20,
    damage: 3,
    intervalSec: 1,
    explosive: false,
    kind: 'hostile',
    inWater: false,
    aggro: true,
    threat: true,
    followRange: null,
    known: false,
    attacks: [],
  };
  assert.equal(isSafeFrom([unknown]), false, '未知安全距离不能判安全');
  assert.equal(
    safetyMarginAt(self, [{ name: 'unknown_mob', position: { x: 100, y: 64, z: 0.5 } }]),
    Number.NEGATIVE_INFINITY,
  );
  assert.equal(
    safetyMarginAt(self, [
      { name: 'zombie', position: { x: 100, y: 64, z: 0.5 } },
      { name: 'unknown_mob', position: { x: 200, y: 64, z: 0.5 } },
    ]),
    Number.NEGATIVE_INFINITY,
  );
});

test('可站立干点：脚/头可容身、支撑实体且都非液体/危险；缺块不成立', () => {
  const world = flatWorld({
    '1,64,0': block('water'),
    '2,65,0': block('stone'),
    '3,63,0': null,
    '4,64,0': block('fire'),
    '5,63,0': block('cactus'),
  });
  assert.equal(isStandableDryPoint(world, { x: 0, y: 64, z: 0 }), true);
  assert.equal(isStandableDryPoint(world, { x: 1, y: 64, z: 0 }), false);
  assert.equal(isStandableDryPoint(world, { x: 2, y: 64, z: 0 }), false);
  assert.equal(isStandableDryPoint(world, { x: 3, y: 64, z: 0 }), false);
  assert.equal(isStandableDryPoint(world, { x: 4, y: 64, z: 0 }), false);
  assert.equal(isStandableDryPoint(world, { x: 5, y: 64, z: 0 }), false);
});

test('可站立干点：方块读取抛错按不可用处理', () => {
  const throwing: RetreatBlockAt = () => {
    throw new Error('chunk unloaded');
  };
  assert.equal(isStandableDryPoint(throwing, { x: 0, y: 64, z: 0 }), false);
  assert.equal(resolveStandableDryPoint(throwing, { x: 0, z: 0, referenceY: 64 }), null);
});

test('可站立干点解析：按参考脚高最近优先，窗口外/水柱/上坡正确', () => {
  const flat = flatWorld();
  assert.deepEqual(resolveStandableDryPoint(flat, { x: 4, z: 0, referenceY: 64 }), { x: 4, y: 64, z: 0 });
  const low = flatWorld({ '4,63,0': block('air') });
  assert.deepEqual(resolveStandableDryPoint(low, { x: 4, z: 0, referenceY: 64 }), { x: 4, y: 63, z: 0 });
  const waterColumn: RetreatBlockAt = (x, y, z) => (x === 8 && z === 0 ? block('water') : flat(x, y, z));
  assert.equal(resolveStandableDryPoint(waterColumn, { x: 8, z: 0, referenceY: 64 }), null);
  const deep: RetreatBlockAt = (x, y, z) =>
    x === 9 && z === 0 ? (y <= 58 ? block('stone') : block('air')) : flat(x, y, z);
  assert.equal(resolveStandableDryPoint(deep, { x: 9, z: 0, referenceY: 64 }), null, '向下窗口 4 看不到脚高 59');
  const hill = flatWorld({ '10,64,0': block('stone'), '10,65,0': block('stone') });
  assert.deepEqual(resolveStandableDryPoint(hill, { x: 10, z: 0, referenceY: 64 }), { x: 10, y: 66, z: 0 });
});

test('候选规划：12 格以外远距同权竞争，安全间距优先、同分选更远', () => {
  const plan = planRetreat({ self, hostiles: [zombie(10.5)], blockAt: flatWorld() });
  assert.deepEqual(DEFAULT_RETREAT_CONFIG.distances, [48, 32, 24, 16, 12, 8, 4, 2]);
  assert.equal(plan.ranked[0]?.requestedDistance, 48);
  assert.ok(plan.ranked[0]!.point!.x < 0);
  assert.ok(plan.ranked[0]!.margin! > plan.currentMargin);
  assert.ok(plan.candidates.length === 12 * 8);
});

test('候选规划：同分优先位移更远；不改善当前间距的候选不入选', () => {
  const plan = planRetreat({
    self,
    hostiles: [zombie(-1.5)],
    blockAt: flatWorld(),
    options: { bearings: 4, distances: [4, 8] },
  });
  const east4 = plan.candidates.find((c) => c.bearingIndex === 0 && c.requestedDistance === 4)!;
  const west8 = plan.candidates.find((c) => c.bearingIndex === 2 && c.requestedDistance === 8)!;
  assert.ok(Math.abs(east4.margin! - west8.margin!) < 1e-9);
  assert.ok(plan.ranked.indexOf(west8) < plan.ranked.indexOf(east4));
  const close = planRetreat({
    self,
    hostiles: [zombie(5.5)],
    blockAt: flatWorld(),
    options: { bearings: 4, distances: [2] },
  });
  const toward = close.candidates.find((c) => c.bearingIndex === 0)!;
  assert.equal(toward.status, 'not-improving');
  assert.ok(!close.ranked.includes(toward));
});

test('候选规划：坏远距点只淘汰该点，失败点记住跳过；负坐标按格子取整', () => {
  const flat = flatWorld();
  const withWater: RetreatBlockAt = (x, y, z) => (x === 24 && z === 0 ? block('water') : flat(x, y, z));
  const plan = planRetreat({
    self,
    hostiles: [zombie(-20.5)],
    blockAt: withWater,
    options: { bearings: 4, distances: [24, 12] },
  });
  const east24 = plan.candidates.find((c) => c.bearingIndex === 0 && c.requestedDistance === 24)!;
  const east12 = plan.candidates.find((c) => c.bearingIndex === 0 && c.requestedDistance === 12)!;
  assert.equal(east24.status, 'no-standable-point');
  assert.equal(east24.point, null);
  assert.equal(east12.status, 'eligible');
  assert.ok(plan.ranked.includes(east12));
  const failed = planRetreat({
    self,
    hostiles: [zombie(-20.5)],
    blockAt: flat,
    options: { bearings: 4, distances: [12] },
    failedPoints: new Set([retreatPointKey({ x: 12, y: 64, z: 0 })]),
  });
  assert.equal(failed.candidates.find((c) => c.bearingIndex === 0)?.status, 'previously-failed');
  const negative = planRetreat({
    self: { x: -0.5, y: 64, z: -0.5 },
    hostiles: [zombie(10.5, 0.5)],
    blockAt: flat,
    options: { bearings: 4, distances: [12] },
  });
  assert.equal(negative.candidates.find((c) => c.bearingIndex === 2)?.point?.x, -13);
});

test('逃跑循环：走到远距候选后重扫直到安全，观测记录完整不截断', async () => {
  const observations: RetreatObservation[] = [];
  const goals: RetreatPoint[] = [];
  let stops = 0;
  let position: RetreatPoint = { ...self };
  const hostiles: RetreatHostile[] = [zombie(10.5)];
  const walker: RetreatWalker = {
    async gotoExact(target) {
      goals.push({ ...target });
      position = { x: target.x + 0.5, y: target.y, z: target.z + 0.5 };
    },
    async stop() {
      stops += 1;
    },
  };
  const deps: RetreatDeps = {
    selfPosition: () => ({ ...position }),
    hostiles: () => hostiles,
    blockAt: flatWorld(),
    walker,
    observe: (observation) => observations.push(observation),
  };

  assert.equal(await runSafeRetreat(deps, new AbortController().signal), 'safe');
  assert.equal(goals.length, 1);
  assert.ok(goals[0]!.x < -12, '默认阶梯选了 12 格以外远距');
  assert.equal(stops, 1, '到达也先停稳');
  assert.equal(observations.filter((o) => o.event === 'candidate').length, 12 * 8);
  const roundStarts = observations.filter(
    (o): o is Extract<RetreatObservation, { event: 'round.start' }> => o.event === 'round.start',
  );
  assert.equal(roundStarts.length, 2);
  assert.equal(roundStarts[0]?.hostileCount, 1);
  assert.deepEqual(roundStarts[0]?.nearest, { name: 'zombie', distance: 10 });
  const roundEnds = observations.filter(
    (o): o is Extract<RetreatObservation, { event: 'round.end' }> => o.event === 'round.end',
  );
  assert.deepEqual(
    roundEnds.map((o) => o.result),
    ['advanced', 'safe'],
  );
  assert.deepEqual(roundEnds[0]?.chosen, goals[0]);
  const walks = observations.filter((o): o is Extract<RetreatObservation, { event: 'walk' }> => o.event === 'walk');
  assert.equal(walks[0]?.outcome, 'reached');
  assert.equal(walks[0]?.stoppedBy, 'resolved');
  assert.equal(walks[0]?.failure, null);
  assert.equal(walks[0]?.error, null);
  assert.deepEqual(walks[0]?.from, self);
  assert.ok(Math.abs((walks[0]?.marginAfter ?? NaN) - 14.25) < 1e-9);
  const retreatEnds = observations.filter(
    (o): o is Extract<RetreatObservation, { event: 'retreat.end' }> => o.event === 'retreat.end',
  );
  assert.equal(retreatEnds.length, 1);
  assert.equal(retreatEnds.at(-1)?.outcome, 'safe');
  assert.equal(retreatEnds.at(-1)?.rounds, 2);
});

test('观测出口抛错不影响逃跑且仍停稳', async () => {
  let stops = 0;
  let position: RetreatPoint = { ...self };
  const walker: RetreatWalker = {
    async gotoExact(target) {
      position = { x: target.x + 0.5, y: target.y, z: target.z + 0.5 };
    },
    async stop() {
      stops += 1;
    },
  };
  const deps: RetreatDeps = {
    selfPosition: () => ({ ...position }),
    hostiles: () => [zombie(10.5)],
    blockAt: flatWorld(),
    walker,
    observe: () => {
      throw new Error('observer down');
    },
  };

  assert.equal(await runSafeRetreat(deps, new AbortController().signal), 'safe');
  assert.equal(stops, 1);
});

test('受控行走：失败/超时后先停稳再试下一候选，迟到拒绝不影响结果', async () => {
  const goals: RetreatPoint[] = [];
  const stopCalls: Array<() => void> = [];
  const observations: RetreatObservation[] = [];
  const world = flatWorld();
  let position: RetreatPoint = { ...self };
  let hostiles: RetreatHostile[] = [{ name: 'spider', position: { ...self } }];
  const rejects: Array<(error: Error) => void> = [];
  let attempt = 0;
  const walker: RetreatWalker = {
    gotoExact(target) {
      attempt += 1;
      goals.push({ ...target });
      if (attempt === 1) {
        const error = new Error('no path');
        error.name = 'NoPath';
        return Promise.reject(error);
      }
      if (attempt === 2) {
        return new Promise<void>((_resolve, reject) => {
          rejects.push(reject);
        });
      }
      position = { x: target.x + 0.5, y: target.y, z: target.z + 0.5 };
      hostiles = [];
      return Promise.resolve();
    },
    stop() {
      return new Promise<void>((resolve) => {
        stopCalls.push(resolve);
      });
    },
  };
  const deps: RetreatDeps = {
    selfPosition: () => ({ ...position }),
    hostiles: () => hostiles,
    blockAt: world,
    walker,
    observe: (observation) => observations.push(observation),
  };
  const waitFor = async (predicate: () => boolean): Promise<void> => {
    for (let i = 0; i < 200 && !predicate(); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    assert.ok(predicate(), '等待条件超时');
  };

  const run = runSafeRetreat(deps, new AbortController().signal, {
    bearings: 4,
    distances: [12],
    walkTimeoutMs: 20,
  });

  await waitFor(() => stopCalls.length === 1);
  assert.equal(goals.length, 1);
  assert.deepEqual(goals[0], { x: 12, y: 64, z: 0 });
  stopCalls[0]!();

  await waitFor(() => goals.length === 2);
  await waitFor(() => stopCalls.length === 2);
  assert.deepEqual(goals[1], { x: 0, y: 64, z: 12 });
  assert.equal(rejects.length, 1);
  const stopped = new Error('stopped');
  stopped.name = 'PathStopped';
  rejects[0]!(stopped);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(goals.length, 2, '停稳未确认前不得尝试下一候选');

  stopCalls[1]!();
  await waitFor(() => goals.length === 3);
  await waitFor(() => stopCalls.length === 3);
  assert.deepEqual(goals[2], { x: -12, y: 64, z: 0 });
  stopCalls[2]!();

  assert.equal(await run, 'safe');
  assert.equal(stopCalls.length, 3);
  const walks = observations.filter((o): o is Extract<RetreatObservation, { event: 'walk' }> => o.event === 'walk');
  assert.deepEqual(
    walks.map((walk) => [walk.outcome, walk.stoppedBy, walk.failure]),
    [
      ['failed', 'rejected', 'no-path'],
      ['failed', 'timeout', 'no-improvement'],
      ['reached', 'resolved', null],
    ],
  );
  assert.equal(walks[0]?.error, 'no path');
  assert.equal(walks[1]?.error, null);
});

test('逃跑循环：所有候选失败只走一遍就无路可退', async () => {
  const goals: RetreatPoint[] = [];
  const observations: RetreatObservation[] = [];
  const walker: RetreatWalker = {
    gotoExact(target) {
      goals.push({ ...target });
      const error = new Error('no path');
      error.name = 'NoPath';
      return Promise.reject(error);
    },
    async stop() {},
  };
  const deps: RetreatDeps = {
    selfPosition: () => ({ ...self }),
    hostiles: () => [{ name: 'spider', position: { ...self } }],
    blockAt: flatWorld(),
    walker,
    observe: (observation) => observations.push(observation),
  };

  assert.equal(await runSafeRetreat(deps, new AbortController().signal, { bearings: 4, distances: [4] }), 'no-way');
  assert.equal(goals.length, 4);
  assert.equal(new Set(goals.map(retreatPointKey)).size, 4);
  const retreatEnds = observations.filter(
    (o): o is Extract<RetreatObservation, { event: 'retreat.end' }> => o.event === 'retreat.end',
  );
  assert.equal(retreatEnds.length, 1);
  assert.equal(retreatEnds[0]?.outcome, 'no-way');
});

test('受控行走：超时后干点且安全间距变大算有效推进', async () => {
  const observations: RetreatObservation[] = [];
  let position: RetreatPoint = { ...self };
  const spider: RetreatHostile = { name: 'spider', position: { x: 2.5, y: 64, z: 0.5 } };
  let moved = false;
  const walker: RetreatWalker = {
    gotoExact() {
      position = { x: -3.5, y: 64, z: 0.5 };
      moved = true;
      return new Promise<void>(() => {});
    },
    async stop() {},
  };
  const deps: RetreatDeps = {
    selfPosition: () => ({ ...position }),
    hostiles: () => (moved ? [] : [spider]),
    blockAt: flatWorld(),
    walker,
    observe: (observation) => observations.push(observation),
  };

  assert.equal(await runSafeRetreat(deps, new AbortController().signal, { walkTimeoutMs: 10 }), 'safe');
  const walks = observations.filter((o): o is Extract<RetreatObservation, { event: 'walk' }> => o.event === 'walk');
  assert.equal(walks.length, 1);
  const walk = walks[0]!;
  assert.equal(walk.outcome, 'advanced');
  assert.equal(walk.stoppedBy, 'timeout');
  assert.equal(walk.failure, null);
  assert.ok(walk.marginAfter > walk.marginBefore);
  assert.equal(walk.marginBefore, -18);
  assert.equal(walk.marginAfter, -14);
});

test('受控行走：超时后位置不可站立算失败', async () => {
  const observations: RetreatObservation[] = [];
  let position: RetreatPoint = { ...self };
  const walker: RetreatWalker = {
    gotoExact() {
      position = { x: 0.5, y: 70, z: 0.5 };
      return new Promise<void>(() => {});
    },
    async stop() {},
  };
  const deps: RetreatDeps = {
    selfPosition: () => ({ ...position }),
    hostiles: () => [{ name: 'spider', position: { ...self } }],
    blockAt: flatWorld(),
    walker,
    observe: (observation) => observations.push(observation),
  };

  assert.equal(
    await runSafeRetreat(deps, new AbortController().signal, {
      bearings: 4,
      distances: [2],
      walkTimeoutMs: 10,
    }),
    'no-way',
  );
  const walks = observations.filter((o): o is Extract<RetreatObservation, { event: 'walk' }> => o.event === 'walk');
  assert.ok(walks.length > 0);
  assert.ok(
    walks.every(
      (walk) => walk.outcome === 'failed' && walk.stoppedBy === 'timeout' && walk.failure === 'not-standable',
    ),
  );
});

test('受控行走：寻路器静默返回但实际位置未变算失败', async () => {
  let goals = 0;
  const observations: RetreatObservation[] = [];
  const walker: RetreatWalker = {
    async gotoExact() {
      goals += 1;
    },
    async stop() {},
  };
  const deps: RetreatDeps = {
    selfPosition: () => ({ ...self }),
    hostiles: () => [{ name: 'spider', position: { ...self } }],
    blockAt: flatWorld(),
    walker,
    observe: (observation) => observations.push(observation),
  };

  assert.equal(await runSafeRetreat(deps, new AbortController().signal, { bearings: 4, distances: [4] }), 'no-way');
  assert.equal(goals, 4);
  const walks = observations.filter((o): o is Extract<RetreatObservation, { event: 'walk' }> => o.event === 'walk');
  assert.equal(walks.length, 4);
  assert.ok(
    walks.every(
      (walk) => walk.outcome === 'failed' && walk.stoppedBy === 'resolved' && walk.failure === 'no-improvement',
    ),
  );
});

test('受控行走：中止先等停稳确认再退出，不设下一目标', async () => {
  const controller = new AbortController();
  const goals: RetreatPoint[] = [];
  const stops: Array<() => void> = [];
  const observations: RetreatObservation[] = [];
  const rejects: Array<(error: Error) => void> = [];
  const walker: RetreatWalker = {
    gotoExact(target) {
      goals.push({ ...target });
      return new Promise<void>((_resolve, reject) => {
        rejects.push(reject);
      });
    },
    stop() {
      return new Promise<void>((resolve) => {
        stops.push(resolve);
      });
    },
  };
  const deps: RetreatDeps = {
    selfPosition: () => ({ ...self }),
    hostiles: () => [{ name: 'spider', position: { ...self } }],
    blockAt: flatWorld(),
    walker,
    observe: (observation) => observations.push(observation),
  };
  const waitFor = async (predicate: () => boolean): Promise<void> => {
    for (let i = 0; i < 200 && !predicate(); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    assert.ok(predicate(), '等待条件超时');
  };
  const run = runSafeRetreat(deps, controller.signal, { bearings: 4, distances: [12] });
  let settled = false;
  void run.then(() => {
    settled = true;
  });

  await waitFor(() => goals.length === 1);
  controller.abort();
  await waitFor(() => stops.length === 1);
  assert.equal(goals.length, 1);
  assert.equal(settled, false);
  assert.equal(rejects.length, 1);
  const stopped = new Error('stopped');
  stopped.name = 'PathStopped';
  rejects[0]!(stopped);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(settled, false);
  assert.equal(goals.length, 1);
  stops[0]!();

  assert.equal(await run, 'aborted');
  assert.equal(goals.length, 1);
  const walks = observations.filter((o): o is Extract<RetreatObservation, { event: 'walk' }> => o.event === 'walk');
  assert.equal(walks.length, 1);
  assert.equal(walks[0]?.outcome, 'aborted');
  assert.equal(walks[0]?.stoppedBy, 'aborted');
  const retreatEnd = observations.find(
    (o): o is Extract<RetreatObservation, { event: 'retreat.end' }> => o.event === 'retreat.end',
  );
  assert.equal(retreatEnd?.outcome, 'aborted');
});

test('已中止的信号：不扫描候选也不走路', async () => {
  const controller = new AbortController();
  controller.abort();
  let hostilesCalls = 0;
  let gotoCalls = 0;
  const observations: RetreatObservation[] = [];
  const walker: RetreatWalker = {
    async gotoExact() {
      gotoCalls += 1;
    },
    async stop() {},
  };
  const deps: RetreatDeps = {
    selfPosition: () => ({ ...self }),
    hostiles: () => {
      hostilesCalls += 1;
      return [{ name: 'spider', position: { ...self } }];
    },
    blockAt: flatWorld(),
    walker,
    observe: (observation) => observations.push(observation),
  };

  assert.equal(await runSafeRetreat(deps, controller.signal), 'aborted');
  assert.equal(hostilesCalls, 0);
  assert.equal(gotoCalls, 0);
  const retreatEnds = observations.filter(
    (o): o is Extract<RetreatObservation, { event: 'retreat.end' }> => o.event === 'retreat.end',
  );
  assert.equal(retreatEnds.length, 1);
  assert.equal(retreatEnds[0]?.outcome, 'aborted');
  assert.equal(retreatEnds[0]?.rounds, 0);
});

test('受控行走：停止确认失败记录观测并以终态退出，不再尝试下一候选', async () => {
  const goals: RetreatPoint[] = [];
  const observations: RetreatObservation[] = [];
  let position: RetreatPoint = { ...self };
  let stops = 0;
  const walker: RetreatWalker = {
    async gotoExact(target) {
      goals.push({ ...target });
      position = { x: target.x + 0.5, y: target.y, z: target.z + 0.5 };
    },
    async stop() {
      stops += 1;
      throw new Error('stop unconfirmed');
    },
  };
  const deps: RetreatDeps = {
    selfPosition: () => ({ ...position }),
    hostiles: () => [{ name: 'spider', position: { ...self } }],
    blockAt: flatWorld(),
    walker,
    observe: (observation) => observations.push(observation),
  };

  assert.equal(await runSafeRetreat(deps, new AbortController().signal, { bearings: 4, distances: [12] }), 'no-way');
  assert.equal(goals.length, 1);
  assert.equal(stops, 1);
  const walks = observations.filter((o): o is Extract<RetreatObservation, { event: 'walk' }> => o.event === 'walk');
  assert.equal(walks.length, 1);
  assert.equal(walks[0]?.outcome, 'failed');
  assert.equal(walks[0]?.stoppedBy, 'resolved');
  assert.equal(walks[0]?.failure, 'stop-failed');
  assert.equal(walks[0]?.error, 'stop unconfirmed');
  const roundEnds = observations.filter(
    (o): o is Extract<RetreatObservation, { event: 'round.end' }> => o.event === 'round.end',
  );
  assert.deepEqual(
    roundEnds.map((o) => o.result),
    ['no-way'],
  );
  const retreatEnd = observations.at(-1);
  assert.ok(retreatEnd?.event === 'retreat.end' && retreatEnd.outcome === 'no-way');
});

test('撤退：威胁状态未知且无已知敌对时不判安全，按 unknown 收口且不移动', async () => {
  const observations: RetreatObservation[] = [];
  const goals: RetreatPoint[] = [];
  const deps: RetreatDeps = {
    selfPosition: () => ({ ...self }),
    hostiles: () => [],
    threatsKnown: () => false,
    blockAt: flatWorld(),
    walker: {
      async gotoExact(target) {
        goals.push({ ...target });
      },
      async stop() {},
    },
    observe: (observation) => observations.push(observation),
  };

  assert.equal(await runSafeRetreat(deps, new AbortController().signal), 'unknown');
  assert.deepEqual(goals, [], '威胁未知且无已知敌对：不凭空移动');
  const roundStarts = observations.filter(
    (o): o is Extract<RetreatObservation, { event: 'round.start' }> => o.event === 'round.start',
  );
  assert.equal(roundStarts[0]?.threatsKnown, false);
  assert.equal(roundStarts[0]?.currentMargin, null, '未知扫描不把空敌对列表报成无穷安全间距');
  const roundEnds = observations.filter(
    (o): o is Extract<RetreatObservation, { event: 'round.end' }> => o.event === 'round.end',
  );
  assert.deepEqual(
    roundEnds.map((o) => o.result),
    ['unknown'],
  );
  const retreatEnd = observations.at(-1);
  assert.ok(retreatEnd?.event === 'retreat.end' && retreatEnd.outcome === 'unknown');
});

test('受控行走：walk 处理器返回 HealthDrop 时立即中止整趟撤退，不再尝试下一候选点', async () => {
  const goals: RetreatPoint[] = [];
  const observations: RetreatObservation[] = [];
  let stops = 0;
  const walker: RetreatWalker = {
    async gotoExact(target) {
      goals.push({ ...target });
      const error = new Error('去 (-12, 64, 0) 的路上掉血了（20 → 16）');
      error.name = 'HealthDrop';
      throw error;
    },
    async stop() {
      stops += 1;
    },
  };
  const deps: RetreatDeps = {
    selfPosition: () => ({ ...self }),
    hostiles: () => [{ name: 'spider', position: { ...self } }],
    blockAt: flatWorld(),
    walker,
    observe: (observation) => observations.push(observation),
  };

  assert.equal(
    await runSafeRetreat(deps, new AbortController().signal, { bearings: 4, distances: [12] }),
    'aborted',
    '掉血中止按 aborted 收口，不冒充 no-way',
  );
  assert.equal(goals.length, 1, '第一候选点掉血后不得尝试下一候选点');
  assert.equal(stops, 1, '仍先停稳再收口');
  const walks = observations.filter((o): o is Extract<RetreatObservation, { event: 'walk' }> => o.event === 'walk');
  assert.equal(walks.length, 1);
  assert.equal(walks[0]?.outcome, 'aborted');
  assert.equal(walks[0]?.stoppedBy, 'rejected');
  assert.equal(walks[0]?.failure, 'health-drop');
  assert.match(walks[0]?.error ?? '', /掉血了（20 → 16）/);
  const roundEnds = observations.filter(
    (o): o is Extract<RetreatObservation, { event: 'round.end' }> => o.event === 'round.end',
  );
  assert.deepEqual(
    roundEnds.map((o) => o.result),
    ['aborted'],
  );
  const retreatEnd = observations.at(-1);
  assert.ok(retreatEnd?.event === 'retreat.end' && retreatEnd.outcome === 'aborted');
});

test('受控行走：stop 收到的时限与当前 walkTimeoutMs 配置一致（默认 6000 / 自定义同值）', async () => {
  const stopTimeouts: number[] = [];
  const run = async (options: Parameters<typeof runSafeRetreat>[2]): Promise<void> => {
    let position: RetreatPoint = { ...self };
    const walker: RetreatWalker = {
      async gotoExact(target) {
        position = { x: target.x + 0.5, y: target.y, z: target.z + 0.5 };
      },
      async stop(timeoutMs) {
        stopTimeouts.push(timeoutMs);
      },
    };
    const deps: RetreatDeps = {
      selfPosition: () => ({ ...position }),
      hostiles: () => [{ name: 'zombie', position: { x: 0.5, y: 64, z: 0.5 } }],
      blockAt: flatWorld(),
      walker,
    };
    assert.equal(await runSafeRetreat(deps, new AbortController().signal, options), 'safe');
  };
  await run(undefined);
  assert.deepEqual(stopTimeouts, [6000], '默认配置显式传 walkTimeoutMs=6000');
  stopTimeouts.length = 0;
  await run({ bearings: 4, distances: [48], walkTimeoutMs: 1234 });
  assert.deepEqual(stopTimeouts, [1234], '自定义 walkTimeoutMs 时 stop 使用同一数值');
});

test('撤退：威胁状态未知但仍有已知敌对时继续远离它们，脱险后仍只能按 unknown 收口', async () => {
  const observations: RetreatObservation[] = [];
  const goals: RetreatPoint[] = [];
  let current: RetreatPoint = { ...self };
  const deps: RetreatDeps = {
    selfPosition: () => ({ ...current }),
    hostiles: () => [{ name: 'zombie', position: { x: 10.5, y: 64, z: 0.5 } }],
    threatsKnown: () => false,
    blockAt: flatWorld(),
    walker: {
      async gotoExact(target) {
        goals.push({ ...target });
        current = { x: target.x + 0.5, y: target.y, z: target.z + 0.5 };
      },
      async stop() {},
    },
    observe: (observation) => observations.push(observation),
  };

  assert.equal(await runSafeRetreat(deps, new AbortController().signal, { bearings: 4, distances: [48] }), 'unknown');
  assert.equal(goals.length, 1, '已知敌对太近时仍要移动远离它');
  const roundStarts = observations.filter(
    (o): o is Extract<RetreatObservation, { event: 'round.start' }> => o.event === 'round.start',
  );
  assert.equal(roundStarts.length, 2);
  assert.ok(
    roundStarts[0]?.threatsKnown === false && (roundStarts[0]?.currentMargin ?? 0) < 0,
    '未知扫描只记录对已知敌对的负间距，并标明 threatsKnown=false',
  );
  assert.ok((roundStarts[1]!.currentMargin ?? Number.NEGATIVE_INFINITY) > 0, '第二步已远离已知敌对');
  const roundEnds = observations.filter(
    (o): o is Extract<RetreatObservation, { event: 'round.end' }> => o.event === 'round.end',
  );
  assert.deepEqual(
    roundEnds.map((o) => o.result),
    ['advanced', 'unknown'],
    '远离后仍不能宣告 safe',
  );
  assert.equal(
    observations.some(
      (o) => (o.event === 'retreat.end' || o.event === 'round.end') && 'outcome' in o && o.outcome === 'safe',
    ),
    false,
    '未知扫描全程不输出 safe',
  );
  assert.equal(
    observations.some((o) => o.event === 'round.end' && o.result === 'safe'),
    false,
  );
});
