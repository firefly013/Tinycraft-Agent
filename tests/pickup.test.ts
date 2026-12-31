/** 全局拾取：扫描、丢弃物身份免疫与唯一执行体。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { PathEvent } from 'baritone-mf';
import * as pickupModule from '../src/body/pickup.ts';
import {
  isDiscarded,
  markDiscarded,
  nearbyDrops,
  pickupDrops,
  watchDiscardedItems,
  type PickupOptions,
} from '../src/body/pickup.ts';
import { ThreatTracker } from '../src/body/threat.ts';
import { navigatorFor } from '../src/body/navigator.ts';
import { createFakeNavigatorFixture, type FakeNavigatorFixture } from './navigator_fake.ts';

interface ItemEntity {
  id?: number;
  name: string;
  position: { x: number; y: number; z: number };
}

const bot = (
  items: ItemEntity[],
  self = { x: 0, y: 64, z: 0 },
  blockAt: (pos: { x: number; y: number; z: number }) => unknown = () => ({ name: 'air', boundingBox: 'empty' }),
) => ({
  entity: { position: self, eyeHeight: 1.62 },
  entities: Object.fromEntries(items.map((item) => [String(item.id), item])) as Record<string, any>,
  blockAt,
});

const context = (signal: AbortSignal = new AbortController().signal): any => ({ signal, checkpoint: () => {} });

/** 所有调用方显式给出的参数；测试里省略的字段才验证“无隐藏默认”语义。 */
const callerOptions = (b: any, overrides: PickupOptions = {}): PickupOptions => ({
  radius: 8,
  budgetMs: 1_000,
  maxItems: 8,
  range: 0,
  gotoTimeoutMs: 500,
  waitMs: 50,
  threatTracker: new ThreatTracker(b),
  ...overrides,
});

const FAR_FEET = { x: -1_000_000, y: 0, z: -1_000_000 };

function goalPosition(goal: any): { x: number; y: number; z: number } {
  const json = typeof goal?.toJSON === 'function' ? goal.toJSON() : goal;
  return { x: json.x, y: json.y, z: json.z };
}

/** 假 baritone 的“证明无路”收口：写失败原因并触发 PathEvent.CALC_FAILED（exhausted）。 */
function failExhausted(fixture: FakeNavigatorFixture): void {
  fixture.pathingBehavior.lastFailureReason = 'exhausted';
  fixture.pathingBehavior.calcFailed = true;
  fixture.gameEventHandler.emitPathEvent(PathEvent.CALC_FAILED);
}

/**
 * 给 fixture 装上可控的假导航到达：
 * - onGoal 返回 false 表示本次寻路挂起（不触发到达，由调用方超时/取消/威胁停止）；
 * - 其它返回值把玩家脚部放到目标点并触发 AT_GOAL；
 * - forceCancel 时脚部复位到远处，避免下一次 goto 被当成“已在目标内”。
 */
function installFakeGoto(fixture: FakeNavigatorFixture, onGoal?: (goal: any) => boolean | void): void {
  const originalContext = fixture.baritone.getPlayerContext;
  const originalForceCancel = fixture.pathingBehavior.forceCancel;
  let feet = { ...FAR_FEET };
  fixture.pathingBehavior.forceCancel = () => {
    feet = { ...FAR_FEET };
    originalForceCancel();
  };
  fixture.baritone.getPlayerContext = () => {
    const ctx = originalContext();
    return {
      ...ctx,
      playerFeet: () => ({ ...feet }),
    };
  };
  const originalSetGoalAndPath = fixture.customGoalProcess.setGoalAndPath;
  fixture.customGoalProcess.setGoalAndPath = (goal) => {
    fixture.pathingBehavior.lastFailureReason = null;
    fixture.pathingBehavior.calcTimedOut = false;
    fixture.pathingBehavior.calcFailed = false;
    originalSetGoalAndPath(goal);
    if (goal == null) return;
    if (onGoal != null && onGoal(goal) === false) return;
    feet = goalPosition(goal);
    fixture.gameEventHandler.emitPathEvent(PathEvent.AT_GOAL);
  };
}

/** 走到 GoalNear 目标附近就收走离目标最近的那一个掉落物（旧假寻路器行为）。 */
function deleteNearestDrop(b: { entities: Record<string, any> }, goal: any, radius = 1.5): void {
  const target = goalPosition(goal);
  let targetKey: string | null = null;
  let best = Number.POSITIVE_INFINITY;
  for (const [key, entity] of Object.entries(b.entities)) {
    if (entity?.name !== 'item' || entity.position == null) continue;
    const d = Math.hypot(entity.position.x - target.x, entity.position.y - target.y, entity.position.z - target.z);
    if (d <= radius && d < best) {
      best = d;
      targetKey = key;
    }
  }
  if (targetKey != null) delete b.entities[targetKey];
}

/** 带 fake baritone 的拾取测试 bot：实体在自身上方 entity 属性上，导航到达由 onGoal 控制。 */
function pickupBot(
  items: ItemEntity[],
  options: {
    self?: { x: number; y: number; z: number };
    blockAt?: ((pos: { x: number; y: number; z: number }) => unknown) | null;
    onGoal?: (goal: any, b: any, fixture: FakeNavigatorFixture) => boolean | void;
  } = {},
): { bot: any; fixture: FakeNavigatorFixture } {
  const fixture = createFakeNavigatorFixture({ position: options.self ?? { x: 0, y: 64, z: 0 } });
  const b = fixture.bot;
  b.entity.eyeHeight = 1.62;
  b.entities = Object.fromEntries(items.map((item) => [String(item.id), item])) as Record<string, any>;
  if (options.blockAt === null) b.blockAt = () => null;
  else if (options.blockAt !== undefined) b.blockAt = options.blockAt;
  installFakeGoto(fixture, (goal) => options.onGoal?.(goal, b, fixture));
  return { bot: b, fixture };
}

test('nearbyDrops：只列附近的 item，按最近排序', () => {
  const b = bot([
    { id: 1, name: 'item', position: { x: 3, y: 64, z: 0 } },
    { id: 2, name: 'item', position: { x: 1, y: 64, z: 0 } },
    { id: 3, name: 'zombie', position: { x: 1, y: 64, z: 0 } },
    { id: 4, name: 'item', position: { x: 30, y: 64, z: 0 } },
  ]);
  const drops = nearbyDrops(b as never, 8);
  assert.deepEqual(
    drops.map((d) => d.entity.id),
    [2, 1],
  );
});

test('discard 免疫按真实掉落物实体身份：只忽略被标记的那个实体', () => {
  const dropped = { id: 9, name: 'item', position: { x: 1.2, y: 64, z: 0 } };
  const other = { id: 10, name: 'item', position: { x: 1.2, y: 64, z: 0 } };
  const b = {
    entity: { position: { x: 0, y: 64, z: 0 }, eyeHeight: 1.62 },
    entities: { '9': dropped, '10': other } as Record<string, any>,
  };
  markDiscarded(dropped);
  assert.equal(isDiscarded(dropped), true);
  assert.equal(isDiscarded(other), false);
  assert.deepEqual(
    nearbyDrops(b as never, 8).map((d) => d.entity.id),
    [10],
  );
  delete b.entities['9'];
  assert.deepEqual(
    nearbyDrops(b as never, 8).map((d) => d.entity.id),
    [10],
    '丢弃实体消失后不再影响其他掉落物',
  );
});

test('discard 标记只给坐标无法识别实体：不按半径/时间窗猜测忽略附近掉落', () => {
  const item = { id: 9, name: 'item', position: { x: 1.2, y: 64, z: 0 } };
  const b = bot([item]);
  markDiscarded({ x: 1.2, y: 64, z: 0 });
  assert.equal(isDiscarded(item), false);
  assert.equal(nearbyDrops(b as never, 8).length, 1, '位置相近不等于同一个掉落物');
});

test('静态丢弃时间/半径表已删除：pickup 模块不再导出 DISCARD_IGNORE_MS / DISCARD_IGNORE_RADIUS', () => {
  assert.equal('DISCARD_IGNORE_MS' in pickupModule, false);
  assert.equal('DISCARD_IGNORE_RADIUS' in pickupModule, false);
});

test('调用方策略常量已移出 pickup 核心：保留观察节拍，不保留兼容导出', () => {
  for (const name of [
    'PICKUP_RADIUS',
    'PICKUP_INTERVAL_MS',
    'PICKUP_TIMEOUT_MS',
    'PICKUP_HARD_MS',
    'PICKUP_GIVE_UP_MS',
  ]) {
    assert.equal(name in pickupModule, false, `${name} 应由调用方显式定义并传参`);
  }
  assert.equal(pickupModule.PICKUP_THREAT_POLL_MS, 250, '威胁观察节拍保留在核心');
});

test('pickupDrops：走到掉落物旁并确认实体消失才算捡到', async () => {
  const items = [{ id: 9, name: 'item', position: { x: 5, y: 64, z: 0 } }];
  const { bot: b, fixture } = pickupBot(items, {
    onGoal: (goal, current) => {
      deleteNearestDrop(current, goal);
      return true;
    },
  });
  const picked = await pickupDrops(b, context(), callerOptions(b, { budgetMs: 1_000, waitMs: 100 }));
  assert.equal(picked, 1);
  assert.equal(nearbyDrops(b, 8).length, 0);
  const goal = fixture.customGoalProcess.setGoalAndPathCalls[0];
  assert.ok(goal != null);
  assert.deepEqual(goal.toJSON(), { type: 'GoalNear', x: 5, y: 64, z: 0, range: 0 });
});

test('pickupDrops：寻路永不 resolve 时按显式 gotoTimeoutMs 返回，不挂死', async () => {
  const items = [{ id: 9, name: 'item', position: { x: 5, y: 64, z: 0 } }];
  const { bot: b, fixture } = pickupBot(items, { onGoal: () => false });
  const started = Date.now();
  const picked = await pickupDrops(b, context(), callerOptions(b, { budgetMs: 1_000, gotoTimeoutMs: 50, waitMs: 50 }));
  assert.equal(picked, 0);
  assert.ok(Date.now() - started < 900, `应该快速返回，实际 ${Date.now() - started}ms`);
  assert.ok(fixture.pathingBehavior.forceCancelCalls >= 1, '超时后停掉底层寻路');
  assert.ok(fixture.inputOverrideHandler.clearAllKeysCalls >= 1, '超时后清掉引擎输入');
});

test('pickupDrops：显式数值参数非法时直接报错，不静默猜测成无限制', async () => {
  const b = bot([]);
  await assert.rejects(() => pickupDrops(b as never, context(), { budgetMs: Number.NaN }), /budgetMs/);
  await assert.rejects(() => pickupDrops(b as never, context(), { maxItems: 1.5 }), /maxItems/);
  await assert.rejects(() => pickupDrops(b as never, context(), { radius: -1 }), /radius/);
  await assert.rejects(() => pickupDrops(b as never, context(), { budgetMs: -5 }), /budgetMs/);
  await assert.rejects(() => pickupDrops(b as never, context(), { maxItems: -1 }), /maxItems/);
  await assert.rejects(() => pickupDrops(b as never, context(), { range: Number.NaN }), /range/);
  await assert.rejects(() => pickupDrops(b as never, context(), { gotoTimeoutMs: -1 }), /gotoTimeoutMs/);
  await assert.rejects(() => pickupDrops(b as never, context(), { waitMs: Number.POSITIVE_INFINITY }), /waitMs/);
});

test('固定 16 格威胁门卫已删除：拾取模块不再导出 PICKUP_THREAT_RADIUS', () => {
  assert.equal(
    'PICKUP_THREAT_RADIUS' in pickupModule,
    false,
    '威胁判定只走完整威胁扫描（ThreatTracker.scanContext），固定半径门卫是一种降级',
  );
});

test('pickupDrops：未给 radius 时不套用隐藏的 8 格半径', async () => {
  const items = [{ id: 9, name: 'item', position: { x: 30, y: 64, z: 0 } }];
  const { bot: b } = pickupBot(items, {
    onGoal: (goal, current) => {
      deleteNearestDrop(current, goal);
      return true;
    },
  });
  const picked = await pickupDrops(
    b,
    context(),
    callerOptions(b, { radius: undefined, budgetMs: undefined, maxItems: undefined, waitMs: 50 }),
  );
  assert.equal(picked, 1, '省略 radius 表示不按距离过滤');
});

test('pickupDrops：未给 maxItems 时不套用隐藏的 8 件上限', async () => {
  const items = Array.from({ length: 10 }, (_, index) => ({
    id: 100 + index,
    name: 'item',
    position: { x: index + 1, y: 64, z: 0 },
  }));
  const { bot: b } = pickupBot(items, {
    onGoal: (goal, current) => {
      deleteNearestDrop(current, goal);
      return true;
    },
  });
  const picked = await pickupDrops(
    b,
    context(),
    callerOptions(b, { radius: undefined, budgetMs: undefined, maxItems: undefined, waitMs: 50 }),
  );
  assert.equal(picked, 10, '省略 maxItems 表示不限制尝试件数，直到没有目标');
});

test('pickupDrops：未给 waitMs 时等待真实实体消失，不套用隐藏等待上限', async () => {
  const items = [{ id: 9, name: 'item', position: { x: 5, y: 64, z: 0 } }];
  let timer: ReturnType<typeof setTimeout> | null = null;
  const { bot: b, fixture } = pickupBot(items, {
    onGoal: (_goal, current) => {
      timer = setTimeout(() => {
        delete current.entities['9'];
      }, 850);
      return true;
    },
  });
  try {
    const picked = await pickupDrops(b, context(), callerOptions(b, { maxItems: 1, waitMs: undefined }));
    assert.equal(picked, 1, '实体真实消失晚于旧 800ms 默认值也应计入');
    assert.equal(fixture.customGoalProcess.setGoalAndPathCalls.length, 1);
  } finally {
    if (timer != null) clearTimeout(timer);
  }
});

test('pickupDrops：显式 waitMs 是上限：实体一直不消失时到点返回且不计已捡', async () => {
  const items = [{ id: 9, name: 'item', position: { x: 5, y: 64, z: 0 } }];
  const { bot: b } = pickupBot(items, { onGoal: () => true });
  const started = Date.now();
  const picked = await pickupDrops(b, context(), callerOptions(b, { budgetMs: 5_000, maxItems: 1, waitMs: 120 }));
  const elapsed = Date.now() - started;
  assert.equal(picked, 0, '没观察到位移消失不计已捡');
  assert.ok(elapsed >= 100, `至少等到 waitMs，实际 ${elapsed}ms`);
  assert.ok(elapsed < 1_000, `显式 waitMs 到点就返回，不等满 5 秒预算，实际 ${elapsed}ms`);
  assert.ok(b.entities['9'] != null, '掉落物仍在原地');
});

test('pickupDrops：省略 waitMs 时实体一直不消失会等到预算到点，而不是固定 800ms', async () => {
  const items = [{ id: 9, name: 'item', position: { x: 5, y: 64, z: 0 } }];
  const { bot: b } = pickupBot(items, { onGoal: () => true });
  const started = Date.now();
  const picked = await pickupDrops(b, context(), callerOptions(b, { budgetMs: 1_050, maxItems: 1, waitMs: undefined }));
  const elapsed = Date.now() - started;
  assert.equal(picked, 0);
  assert.ok(elapsed >= 950, `省略 waitMs 应等到预算到点（旧 800ms 默认会提前结束），实际 ${elapsed}ms`);
  assert.ok(elapsed < 2_000, `预算到点就返回，实际 ${elapsed}ms`);
  assert.ok(b.entities['9'] != null);
});

test('pickupDrops：省略 waitMs 时取消信号立即中止等待', async () => {
  const items = [{ id: 9, name: 'item', position: { x: 5, y: 64, z: 0 } }];
  const aborter = new AbortController();
  const { bot: b } = pickupBot(items, { onGoal: () => true });
  const started = Date.now();
  const running = pickupDrops(
    b,
    context(aborter.signal),
    callerOptions(b, { budgetMs: 5_000, maxItems: 1, waitMs: undefined }),
  );
  await new Promise((resolve) => setTimeout(resolve, 40));
  aborter.abort();
  const picked = await running;
  const elapsed = Date.now() - started;
  assert.equal(picked, 0);
  assert.ok(elapsed < 800, `取消后应快速结束，实际 ${elapsed}ms`);
  assert.ok(b.entities['9'] != null);
});

test('pickupDrops：gotoTimeoutMs 大于预算剩余时仍受 budgetMs 约束', async () => {
  const items = [{ id: 9, name: 'item', position: { x: 5, y: 64, z: 0 } }];
  const { bot: b, fixture } = pickupBot(items, { onGoal: () => false });
  const started = Date.now();
  const picked = await pickupDrops(
    b,
    context(),
    callerOptions(b, { budgetMs: 150, gotoTimeoutMs: 5_000, maxItems: 1, waitMs: 50 }),
  );
  const elapsed = Date.now() - started;
  assert.equal(picked, 0);
  assert.ok(elapsed >= 120, `应尊重显式预算，实际 ${elapsed}ms`);
  assert.ok(elapsed < 1_000, `应按剩余预算超时而不是等到 gotoTimeoutMs，实际 ${elapsed}ms`);
  assert.ok(fixture.pathingBehavior.forceCancelCalls >= 1, '预算到点停掉底层寻路');
});

test('pickupDrops：budgetMs 与 gotoTimeoutMs 都省略时不设假超时，靠 signal 取消', async () => {
  const items = [{ id: 9, name: 'item', position: { x: 5, y: 64, z: 0 } }];
  const aborter = new AbortController();
  const { bot: b, fixture } = pickupBot(items, { onGoal: () => false });
  const started = Date.now();
  const running = pickupDrops(
    b,
    context(aborter.signal),
    callerOptions(b, {
      radius: undefined,
      budgetMs: undefined,
      maxItems: 1,
      gotoTimeoutMs: undefined,
      waitMs: undefined,
      threatTracker: undefined,
    }),
  );
  await new Promise((resolve) => setTimeout(resolve, 30));
  aborter.abort();
  const picked = await running;
  const elapsed = Date.now() - started;
  assert.equal(picked, 0);
  assert.ok(fixture.pathingBehavior.forceCancelCalls >= 1, '取消时经 navigator.stop 停掉底层寻路');
  assert.ok(fixture.inputOverrideHandler.clearAllKeysCalls >= 1, '取消时清掉引擎输入');
  assert.ok(fixture.clearControlStatesCalls >= 1, '取消时清掉身体控制状态');
  assert.ok(elapsed < 800, `不应被假超时挂住，取消后立即返回，实际 ${elapsed}ms`);
});

test('pickupDrops：实体没有 id 且仍在世界里时不能虚报已捡', async () => {
  const item = { name: 'item', position: { x: 5, y: 64, z: 0 } };
  const { bot: b, fixture } = pickupBot([], { onGoal: () => true });
  b.entities = { '9': item } as Record<string, any>;
  const picked = await pickupDrops(b, context(), callerOptions(b, { budgetMs: 500, maxItems: 8, waitMs: 50 }));
  assert.equal(picked, 0, '没有观察到实体消失就不能算捡到');
  assert.equal(fixture.customGoalProcess.setGoalAndPathCalls.length, 1, '失败的同一件不原地反复重试');
});

test('pickupDrops：实体没有 id 但真实消失时按实际状态计入', async () => {
  const item = { name: 'item', position: { x: 5, y: 64, z: 0 } };
  const { bot: b } = pickupBot([], {
    onGoal: (_goal, current) => {
      delete current.entities['9'];
      return true;
    },
  });
  b.entities = { '9': item } as Record<string, any>;
  const picked = await pickupDrops(b, context(), callerOptions(b));
  assert.equal(picked, 1);
});

test('pickupDrops：单件失败后继续尝试其余掉落物，不在 3 次失败后静默停止', async () => {
  const items = [1, 2, 3, 4].map((x) => ({ id: x, name: 'item', position: { x, y: 64, z: 0 } }));
  const { bot: b, fixture } = pickupBot(items, {
    onGoal: (goal, current, f) => {
      if (goalPosition(goal).x <= 3) {
        failExhausted(f);
        return false;
      }
      delete current.entities['4'];
      return true;
    },
  });
  const picked = await pickupDrops(b, context(), callerOptions(b, { budgetMs: 2_000, maxItems: 4 }));
  assert.equal(fixture.customGoalProcess.setGoalAndPathCalls.length, 4, '前三件失败后仍应尝试第四件');
  assert.equal(picked, 1, '只计入真实捡到的第四件');
});

test('pickupDrops：僵尸在 20 格（跟随 35）属威胁，不寻路直接返回 0', async () => {
  const items = [{ id: 9, name: 'item', position: { x: 5, y: 64, z: 0 } }];
  const { bot: b, fixture } = pickupBot(items, {
    onGoal: (_goal, current) => {
      delete current.entities['9'];
      return true;
    },
  });
  b.entities['7'] = { id: 7, name: 'zombie', position: { x: 20, y: 64, z: 0 } };
  const picked = await pickupDrops(b, context(), callerOptions(b));
  assert.equal(picked, 0, '有威胁：不捡');
  assert.equal(fixture.customGoalProcess.setGoalAndPathCalls.length, 0, '有威胁：不寻路');
  assert.ok(b.entities['9'] != null, '掉落物原样不动');
});

test('pickupDrops：未注入共享追踪器时仍做完整威胁扫描（不把未知当安全）', async () => {
  const items = [{ id: 9, name: 'item', position: { x: 5, y: 64, z: 0 } }];
  const { bot: b, fixture } = pickupBot(items, { onGoal: () => true });
  b.entities['7'] = { id: 7, name: 'zombie', position: { x: 20, y: 64, z: 0 } };
  const picked = await pickupDrops(b, context(), callerOptions(b, { threatTracker: undefined }));
  assert.equal(picked, 0);
  assert.equal(fixture.customGoalProcess.setGoalAndPathCalls.length, 0);
});

test('拾取中途遇威胁返回已捡数量，不继续走下一步', async () => {
  const items = [
    { id: 9, name: 'item', position: { x: 4, y: 64, z: 0 } },
    { id: 10, name: 'item', position: { x: 6, y: 64, z: 0 } },
  ];
  const { bot: b, fixture } = pickupBot(items, {
    onGoal: (_goal, current) => {
      // 第一步捡到最近的掉落物后，僵尸出现（拾取中途的威胁）。
      if (current.entities['9'] != null) {
        delete current.entities['9'];
        current.entities['7'] = { id: 7, name: 'zombie', position: { x: 20, y: 64, z: 0 } };
      } else {
        delete current.entities['10'];
      }
      return true;
    },
  });
  const picked = await pickupDrops(b, context(), callerOptions(b, { budgetMs: 2_000 }));
  assert.equal(fixture.customGoalProcess.setGoalAndPathCalls.length, 1, '威胁出现：立即停止，不寻路下一件');
  assert.ok(b.entities['10'] != null, '第二件掉落物没有被捡走');
  assert.equal(picked, 1, '威胁中断返回真实已捡数量，不把部分成功当完全失败');
});

test('pickupDrops：威胁状态未知（视线方块不可读）时不寻路', async () => {
  const items = [{ id: 9, name: 'item', position: { x: 5, y: 64, z: 0 } }];
  const { bot: b, fixture } = pickupBot(items, { blockAt: null, onGoal: () => true });
  b.entities['7'] = { id: 7, name: 'zombie', position: { x: 8, y: 64, z: 0 } };
  const picked = await pickupDrops(b, context(), callerOptions(b));
  assert.equal(picked, 0, '威胁未知不能当安全');
  assert.equal(fixture.customGoalProcess.setGoalAndPathCalls.length, 0, '威胁未知不寻路');
  assert.ok(b.entities['9'] != null, '掉落物原样不动');
});

test('pickupDrops：注入共享 ThreatTracker 时沿用视线丢失宽限', async () => {
  let now = 0;
  let walled = false;
  const items = [{ id: 9, name: 'item', position: { x: 5, y: 64, z: 0 } }];
  const { bot: b, fixture } = pickupBot(items, {
    onGoal: (_goal, current) => {
      delete current.entities['9'];
      return true;
    },
  });
  b.entities['7'] = { id: 7, name: 'zombie', position: { x: 8, y: 64, z: 0 } };
  b.blockAt = (pos: { x: number; y: number; z: number }) =>
    walled && pos.x === 2 && pos.y === 65
      ? { name: 'stone', boundingBox: 'block', position: pos }
      : { name: 'air', boundingBox: 'empty', position: pos };
  const tracker = new ThreatTracker(b, { now: () => now });
  assert.equal(tracker.scanContext(0).threats.length, 1, '先看到威胁');
  walled = true;
  now = 1_000; // 视线刚被挡，仍在 3000ms 宽限内
  const picked = await pickupDrops(b, context(), callerOptions(b, { threatTracker: tracker }));
  assert.equal(picked, 0, '宽限内仍按威胁处理');
  assert.equal(fixture.customGoalProcess.setGoalAndPathCalls.length, 0, '共享追踪器拦下寻路');
});

test('pickupDrops：寻路途中出现威胁立即中止，当前掉落物不计入已捡数量', async () => {
  const items = [{ id: 9, name: 'item', position: { x: 5, y: 64, z: 0 } }];
  const { bot: b, fixture } = pickupBot(items, { onGoal: () => false });
  const running = pickupDrops(b, context(), callerOptions(b, { budgetMs: 2_000, gotoTimeoutMs: 1_500 }));
  await new Promise((resolve) => setTimeout(resolve, 30));
  b.entities['7'] = { id: 7, name: 'zombie', position: { x: 20, y: 64, z: 0 } };
  const picked = await running;
  assert.equal(fixture.customGoalProcess.setGoalAndPathCalls.length, 1);
  assert.ok(fixture.pathingBehavior.forceCancelCalls >= 1, '威胁出现后经 nav.stop 停掉底层寻路');
  assert.ok(fixture.inputOverrideHandler.clearAllKeysCalls >= 1, '威胁出现后清掉引擎输入');
  assert.ok(fixture.clearControlStatesCalls >= 1, '威胁出现后清掉身体控制状态');
  assert.equal(picked, 0, '寻路途中被威胁打断：当前掉落物不计数');
  assert.ok(b.entities['9'] != null, '掉落物仍在原地');
});

test('pickupDrops：等待实体消失期间出现威胁立即停止且不把当前掉落物算作已捡', async () => {
  const items = [{ id: 9, name: 'item', position: { x: 5, y: 64, z: 0 } }];
  const { bot: b, fixture } = pickupBot(items, { onGoal: () => true });
  const started = Date.now();
  // 不传 waitMs：等待真实实体消失没有隐藏上限，但威胁期间仍须立即中止。
  const running = pickupDrops(b, context(), callerOptions(b, { budgetMs: 2_000, waitMs: undefined }));
  await new Promise((resolve) => setTimeout(resolve, 50));
  b.entities['7'] = { id: 7, name: 'zombie', position: { x: 20, y: 64, z: 0 } };
  const picked = await running;
  assert.equal(fixture.customGoalProcess.setGoalAndPathCalls.length, 1);
  assert.ok(fixture.pathingBehavior.forceCancelCalls >= 1, '威胁出现后停掉底层寻路');
  assert.ok(fixture.inputOverrideHandler.clearAllKeysCalls >= 1, '威胁出现后清掉引擎输入');
  assert.equal(picked, 0, '等待期间威胁出现：当前掉落物不计入已捡');
  assert.equal(b.entities['9'] != null, true, '掉落物未被收走');
  assert.ok(Date.now() - started < 900, '威胁出现后应快速中止等待，不等到预算结束');
});

test('pickupDrops：某件 goto 抛 HealthDrop 后立即停止整轮，后续掉落物不再尝试 goto', async () => {
  const items = [
    { id: 9, name: 'item', position: { x: 4, y: 64, z: 0 } },
    { id: 10, name: 'item', position: { x: 6, y: 64, z: 0 } },
    { id: 11, name: 'item', position: { x: 8, y: 64, z: 0 } },
  ];
  const { bot: b } = pickupBot(items);
  const nav = navigatorFor(b);
  const goals: unknown[] = [];
  const failures: unknown[] = [];
  nav.goto = async (target) => {
    goals.push(target);
    if (goals.length === 1) {
      delete b.entities['9'];
      return;
    }
    const error = new Error('去 (6, 64, 0) 的路上掉血了（20 → 16）');
    error.name = 'HealthDrop';
    throw error;
  };
  const picked = await pickupDrops(
    b,
    context(),
    callerOptions(b, { budgetMs: 2_000, maxItems: 5, onItemFailed: (entity) => failures.push(entity) }),
  );
  assert.equal(goals.length, 2, '第二件掉血后不再尝试第三件掉落物');
  assert.equal(picked, 1, '返回真实已捡数量，不把掉血中止的当前件计入');
  assert.ok(b.entities['10'] != null, '当前件仍在原地');
  assert.ok(b.entities['11'] != null, '后续掉落物未被尝试');
  assert.deepEqual(failures, [], '掉血中止不记作单件失败记忆');
});

test('pickupDrops：寻路不可用中断整轮，不再继续尝试下一件', async () => {
  const items = [
    { id: 9, name: 'item', position: { x: 4, y: 64, z: 0 } },
    { id: 10, name: 'item', position: { x: 6, y: 64, z: 0 } },
  ];
  const { bot: b } = pickupBot(items);
  const nav = navigatorFor(b);
  let calls = 0;
  nav.goto = async () => {
    calls += 1;
    const error = new Error('寻路不可用：引擎未就绪');
    error.name = 'NavigationUnavailable';
    throw error;
  };
  const picked = await pickupDrops(b, context(), callerOptions(b, { budgetMs: 2_000, maxItems: 5 }));
  assert.equal(picked, 0);
  assert.equal(calls, 1, '寻路不可用后不再对后续掉落物发起移动');
});

function watcherBot(
  entities: Record<string, any> = {},
  options: { self?: { x: number; y: number; z: number }; inventory?: Array<{ name: string; count: number }> } = {},
): any {
  const listeners = new Map<string, Set<(...args: any[]) => void>>();
  const bot: any = {
    entity: { position: options.self ?? { x: 0, y: 64, z: 0 }, eyeHeight: 1.62 },
    entities,
    on(event: string, handler: (...args: any[]) => void) {
      const set = listeners.get(event) ?? new Set();
      set.add(handler);
      listeners.set(event, set);
      return bot;
    },
    off(event: string, handler: (...args: any[]) => void) {
      listeners.get(event)?.delete(handler);
      return bot;
    },
    removeListener(event: string, handler: (...args: any[]) => void) {
      listeners.get(event)?.delete(handler);
      return bot;
    },
    emit(event: string, ...args: any[]) {
      for (const handler of [...(listeners.get(event) ?? [])]) handler(...args);
      return true;
    },
    listenerCount(event: string) {
      return listeners.get(event)?.size ?? 0;
    },
  };
  if (options.inventory != null) {
    bot.inventory = { slots: options.inventory.map((item, index) => ({ ...item, slot: 36 + index })) };
  }
  return bot;
}

test('discard 观察：预期数量未出现后，后续不同物品/新位置的无关掉落不被误标', () => {
  const bot = watcherBot({}, { inventory: [{ name: 'dirt', count: 2 }] });
  bot.registry = { items: { 1: { name: 'dirt' }, 2: { name: 'cobblestone' } } };
  const watch = watchDiscardedItems(bot);
  bot.inventory.slots.length = 0; // 整叠 dirt×2 已丢出
  watch.commit(1);
  assert.equal(bot.listenerCount('entitySpawn'), 1, '预期实体未出现，保留异步观察');

  const wrongItem = {
    id: 50,
    name: 'item',
    position: { x: 0.5, y: 64, z: 0.5 },
    metadata: { 8: { itemCount: 1, itemId: 2 } },
  };
  bot.entities['50'] = wrongItem;
  bot.emit('entitySpawn', wrongItem);
  assert.equal(isDiscarded(wrongItem), false, '不同物品（cobblestone）不误标为丢出的 dirt');

  const farSameItem = {
    id: 51,
    name: 'item',
    position: { x: 8.5, y: 64, z: 8.5 },
    metadata: { 8: { itemCount: 2, itemId: 1 } },
  };
  bot.entities['51'] = farSameItem;
  bot.emit('entitySpawn', farSameItem);
  assert.equal(isDiscarded(farSameItem), false, '新位置的无关掉落不误标');

  bot.emit('physicsTick');
  assert.equal(bot.listenerCount('entitySpawn'), 0, '下一个物理 tick 实体表扫描后收口');
  assert.equal(bot.listenerCount('physicsTick'), 0);
  const later = { id: 52, name: 'item', position: { x: 0.5, y: 64, z: 0.5 } };
  bot.entities['52'] = later;
  bot.emit('entitySpawn', later);
  assert.equal(isDiscarded(later), false, '收口后的后续掉落不再被旧批次匹配');
});

test('discard 观察：新 discard 开始即收口旧未决批次，连续两次丢弃不串批', () => {
  const bot = watcherBot();
  const first = watchDiscardedItems(bot);
  first.commit(1); // 第一次预期实体始终没出现，留下未决批次
  assert.equal(bot.listenerCount('entitySpawn'), 1);

  const second = watchDiscardedItems(bot); // 第二次丢弃动作开始：旧批次立即收口
  second.commit(1);
  const firstDrop = { id: 60, name: 'item', position: { x: 0.5, y: 64, z: 0.5 } };
  bot.entities['60'] = firstDrop;
  bot.emit('entitySpawn', firstDrop);
  assert.equal(isDiscarded(firstDrop), true, '第二次丢弃的实体被标记');
  assert.equal(bot.listenerCount('entitySpawn'), 0, '预期数量满足后释放监听');

  const laterDrop = { id: 61, name: 'item', position: { x: 0.5, y: 64, z: 0.5 } };
  bot.entities['61'] = laterDrop;
  bot.emit('entitySpawn', laterDrop);
  bot.emit('physicsTick');
  assert.equal(isDiscarded(laterDrop), false, '已收口的第一次批次不会误标之后的掉落');
});

test('discard 观察：异步/多实体生成仍逐个标记，原有附近掉落不受影响', () => {
  const existing = { id: 90, name: 'item', position: { x: 0.5, y: 64, z: 0.5 } };
  const bot = watcherBot({ '90': existing }, { inventory: [{ name: 'dirt', count: 5 }] });
  bot.registry = { items: { 1: { name: 'dirt' } } };
  const watch = watchDiscardedItems(bot);
  bot.inventory.slots[0]!.count = 3; // 部分丢弃 2 个
  watch.commit(2);

  const one = {
    id: 100,
    name: 'item',
    position: { x: 0.5, y: 64, z: 0.5 },
    metadata: { 8: { itemCount: 1, itemId: 1 } },
  };
  bot.entities['100'] = one;
  bot.emit('entitySpawn', one);
  assert.equal(isDiscarded(one), true, '第一条异步生成实体被标记');
  assert.equal(bot.listenerCount('entitySpawn'), 1, '预期数量未满继续观察');

  const two = {
    id: 101,
    name: 'item',
    position: { x: 0.5, y: 64, z: 0.5 },
    metadata: { 8: { itemCount: 1, itemId: 1 } },
  };
  bot.entities['101'] = two;
  bot.emit('physicsTick');
  assert.equal(isDiscarded(two), true, '物理 tick 实体表扫描兜住第二条生成实体');
  assert.equal(isDiscarded(existing), false, '原有附近掉落不被误标');
  assert.equal(bot.listenerCount('entitySpawn'), 0, '预期数量满足后释放监听');
  assert.equal(bot.listenerCount('physicsTick'), 0);
  assert.deepEqual(
    nearbyDrops(bot, 8).map((entry) => entry.entity.id),
    [90],
  );
});

test('discard 观察：断线清理所有监听，之后的新掉落不被标记', () => {
  const bot = watcherBot();
  const watch = watchDiscardedItems(bot);
  watch.commit(1);
  assert.ok(bot.listenerCount('entitySpawn') >= 1);
  assert.ok(bot.listenerCount('physicsTick') >= 1);
  bot.emit('end');
  assert.equal(bot.listenerCount('entitySpawn'), 0);
  assert.equal(bot.listenerCount('physicsTick'), 0);
  assert.equal(bot.listenerCount('end'), 0);
  assert.equal(bot.listenerCount('kicked'), 0);
  const after = { id: 70, name: 'item', position: { x: 0.5, y: 64, z: 0.5 } };
  bot.entities['70'] = after;
  bot.emit('entitySpawn', after);
  assert.equal(isDiscarded(after), false);
});
