/** 全局拾取：扫描、丢弃物身份免疫与唯一执行体。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as pickupModule from '../src/body/pickup.ts';
import { isDiscarded, markDiscarded, nearbyDrops, pickupDrops, type PickupOptions } from '../src/body/pickup.ts';
import { ThreatTracker } from '../src/body/threat.ts';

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

/** 假 pathfinder：走到 GoalNear 的目标方块附近就收走离目标最近的那一个掉落物。 */
function pathfinderCollecting(b: { entities: Record<string, any> }, onGoto?: (goal: any) => void) {
  return {
    goto: async (goal: { x?: number; y?: number; z?: number }) => {
      onGoto?.(goal);
      let targetKey: string | null = null;
      let best = Number.POSITIVE_INFINITY;
      for (const [key, entity] of Object.entries(b.entities)) {
        if (entity?.name !== 'item' || entity.position == null) continue;
        const d = Math.hypot(
          entity.position.x - Number(goal?.x ?? 0),
          entity.position.y - Number(goal?.y ?? 0),
          entity.position.z - Number(goal?.z ?? 0),
        );
        if (d <= 1.5 && d < best) {
          best = d;
          targetKey = key;
        }
      }
      if (targetKey != null) delete b.entities[targetKey];
    },
    stop: () => {},
  };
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
  const b = bot(items);
  const pf = pathfinderCollecting(b);
  const picked = await pickupDrops(
    { ...b, pathfinder: pf } as never,
    context(),
    callerOptions(b, { budgetMs: 1_000, waitMs: 100 }),
  );
  assert.equal(picked, 1);
  assert.equal(nearbyDrops({ ...b, pathfinder: pf } as never, 8).length, 0);
});

test('pickupDrops：pathfinder 永不 resolve 时按显式 gotoTimeoutMs 返回，不挂死', async () => {
  const items = [{ id: 9, name: 'item', position: { x: 5, y: 64, z: 0 } }];
  const b = bot(items);
  const pathfinder = { goto: () => new Promise<void>(() => {}), stop: () => {} };
  const started = Date.now();
  const picked = await pickupDrops(
    { ...b, pathfinder } as never,
    context(),
    callerOptions(b, { budgetMs: 1_000, gotoTimeoutMs: 50, waitMs: 50 }),
  );
  assert.equal(picked, 0);
  assert.ok(Date.now() - started < 900, `应该快速返回，实际 ${Date.now() - started}ms`);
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
  const b = bot(items);
  const pf = pathfinderCollecting(b);
  const picked = await pickupDrops(
    { ...b, pathfinder: pf } as never,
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
  const b = bot(items);
  const pf = pathfinderCollecting(b);
  const picked = await pickupDrops(
    { ...b, pathfinder: pf } as never,
    context(),
    callerOptions(b, { radius: undefined, budgetMs: undefined, maxItems: undefined, waitMs: 50 }),
  );
  assert.equal(picked, 10, '省略 maxItems 表示不限制尝试件数，直到没有目标');
});

test('pickupDrops：未给 waitMs 时等待真实实体消失，不套用隐藏等待上限', async () => {
  const items = [{ id: 9, name: 'item', position: { x: 5, y: 64, z: 0 } }];
  const b = bot(items);
  let gotoCalls = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const pathfinder = {
    goto: async () => {
      gotoCalls += 1;
      timer = setTimeout(() => {
        delete b.entities['9'];
      }, 850);
    },
    stop: () => {},
  };
  try {
    const picked = await pickupDrops(
      { ...b, pathfinder } as never,
      context(),
      callerOptions(b, { maxItems: 1, waitMs: undefined }),
    );
    assert.equal(picked, 1, '实体真实消失晚于旧 800ms 默认值也应计入');
    assert.equal(gotoCalls, 1);
  } finally {
    if (timer != null) clearTimeout(timer);
  }
});

test('pickupDrops：显式 waitMs 是上限：实体一直不消失时到点返回且不计已捡', async () => {
  const items = [{ id: 9, name: 'item', position: { x: 5, y: 64, z: 0 } }];
  const b = bot(items);
  const pathfinder = { goto: async () => {}, stop: () => {} };
  const started = Date.now();
  const picked = await pickupDrops(
    { ...b, pathfinder } as never,
    context(),
    callerOptions(b, { budgetMs: 5_000, maxItems: 1, waitMs: 120 }),
  );
  const elapsed = Date.now() - started;
  assert.equal(picked, 0, '没观察到位移消失不计已捡');
  assert.ok(elapsed >= 100, `至少等到 waitMs，实际 ${elapsed}ms`);
  assert.ok(elapsed < 1_000, `显式 waitMs 到点就返回，不等满 5 秒预算，实际 ${elapsed}ms`);
  assert.ok(b.entities['9'] != null, '掉落物仍在原地');
});

test('pickupDrops：省略 waitMs 时实体一直不消失会等到预算到点，而不是固定 800ms', async () => {
  const items = [{ id: 9, name: 'item', position: { x: 5, y: 64, z: 0 } }];
  const b = bot(items);
  const pathfinder = { goto: async () => {}, stop: () => {} };
  const started = Date.now();
  const picked = await pickupDrops(
    { ...b, pathfinder } as never,
    context(),
    callerOptions(b, { budgetMs: 1_050, maxItems: 1, waitMs: undefined }),
  );
  const elapsed = Date.now() - started;
  assert.equal(picked, 0);
  assert.ok(elapsed >= 950, `省略 waitMs 应等到预算到点（旧 800ms 默认会提前结束），实际 ${elapsed}ms`);
  assert.ok(elapsed < 2_000, `预算到点就返回，实际 ${elapsed}ms`);
  assert.ok(b.entities['9'] != null);
});

test('pickupDrops：省略 waitMs 时取消信号立即中止等待', async () => {
  const items = [{ id: 9, name: 'item', position: { x: 5, y: 64, z: 0 } }];
  const b = bot(items);
  const aborter = new AbortController();
  const pathfinder = { goto: async () => {}, stop: () => {} };
  const started = Date.now();
  const running = pickupDrops(
    { ...b, pathfinder } as never,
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
  const b = bot(items);
  const pathfinder = { goto: () => new Promise<void>(() => {}), stop: () => {} };
  const started = Date.now();
  const picked = await pickupDrops(
    { ...b, pathfinder } as never,
    context(),
    callerOptions(b, { budgetMs: 150, gotoTimeoutMs: 5_000, maxItems: 1, waitMs: 50 }),
  );
  const elapsed = Date.now() - started;
  assert.equal(picked, 0);
  assert.ok(elapsed >= 120, `应尊重显式预算，实际 ${elapsed}ms`);
  assert.ok(elapsed < 1_000, `应按剩余预算超时而不是等到 gotoTimeoutMs，实际 ${elapsed}ms`);
});

test('pickupDrops：budgetMs 与 gotoTimeoutMs 都省略时不设假超时，靠 signal 取消', async () => {
  const items = [{ id: 9, name: 'item', position: { x: 5, y: 64, z: 0 } }];
  const b = bot(items);
  const aborter = new AbortController();
  let stopCalls = 0;
  const pathfinder = {
    goto: () => new Promise<void>(() => {}),
    stop: () => {
      stopCalls += 1;
    },
  };
  const started = Date.now();
  const running = pickupDrops(
    { ...b, pathfinder } as never,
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
  assert.ok(stopCalls >= 1, '取消时停掉底层寻路');
  assert.ok(elapsed < 800, `不应被假超时挂住，取消后立即返回，实际 ${elapsed}ms`);
});

test('pickupDrops：实体没有 id 且仍在世界里时不能虚报已捡', async () => {
  const item = { name: 'item', position: { x: 5, y: 64, z: 0 } };
  const b = {
    entity: { position: { x: 0, y: 64, z: 0 }, eyeHeight: 1.62 },
    entities: { '9': item } as Record<string, any>,
  };
  let gotoCalls = 0;
  const pathfinder = {
    goto: async () => {
      gotoCalls += 1;
    },
    stop: () => {},
  };
  const picked = await pickupDrops(
    { ...b, pathfinder } as never,
    context(),
    callerOptions(b, { budgetMs: 500, maxItems: 8, waitMs: 50 }),
  );
  assert.equal(picked, 0, '没有观察到实体消失就不能算捡到');
  assert.equal(gotoCalls, 1, '失败的同一件不原地反复重试');
});

test('pickupDrops：实体没有 id 但真实消失时按实际状态计入', async () => {
  const item = { name: 'item', position: { x: 5, y: 64, z: 0 } };
  const b = {
    entity: { position: { x: 0, y: 64, z: 0 }, eyeHeight: 1.62 },
    entities: { '9': item } as Record<string, any>,
  };
  const pathfinder = {
    goto: async () => {
      delete b.entities['9'];
    },
    stop: () => {},
  };
  const picked = await pickupDrops({ ...b, pathfinder } as never, context(), callerOptions(b));
  assert.equal(picked, 1);
});

test('pickupDrops：单件失败后继续尝试其余掉落物，不在 3 次失败后静默停止', async () => {
  const items = [1, 2, 3, 4].map((x) => ({ id: x, name: 'item', position: { x, y: 64, z: 0 } }));
  const b = bot(items);
  let gotoCalls = 0;
  const pathfinder = {
    goto: async (goal: { x?: number }) => {
      gotoCalls += 1;
      if (Number(goal?.x ?? 0) <= 3) throw new Error('NoPath');
      delete b.entities['4'];
    },
    stop: () => {},
  };
  const picked = await pickupDrops(
    { ...b, pathfinder } as never,
    context(),
    callerOptions(b, { budgetMs: 2_000, maxItems: 4 }),
  );
  assert.equal(gotoCalls, 4, '前三件失败后仍应尝试第四件');
  assert.equal(picked, 1, '只计入真实捡到的第四件');
});

test('pickupDrops：僵尸在 20 格（跟随 35）属威胁，不寻路直接返回 0', async () => {
  const items = [{ id: 9, name: 'item', position: { x: 5, y: 64, z: 0 } }];
  const b = bot(items);
  b.entities['7'] = { id: 7, name: 'zombie', position: { x: 20, y: 64, z: 0 } };
  let gotoCalls = 0;
  const pathfinder = {
    goto: async () => {
      gotoCalls += 1;
      delete b.entities['9'];
    },
    stop: () => {},
  };
  const picked = await pickupDrops({ ...b, pathfinder } as never, context(), callerOptions(b));
  assert.equal(picked, 0, '有威胁：不捡');
  assert.equal(gotoCalls, 0, '有威胁：不寻路');
  assert.ok(b.entities['9'] != null, '掉落物原样不动');
});

test('pickupDrops：未注入共享追踪器时仍做完整威胁扫描（不把未知当安全）', async () => {
  const items = [{ id: 9, name: 'item', position: { x: 5, y: 64, z: 0 } }];
  const b = bot(items);
  b.entities['7'] = { id: 7, name: 'zombie', position: { x: 20, y: 64, z: 0 } };
  let gotoCalls = 0;
  const pathfinder = {
    goto: async () => {
      gotoCalls += 1;
    },
    stop: () => {},
  };
  const picked = await pickupDrops(
    { ...b, pathfinder } as never,
    context(),
    callerOptions(b, { threatTracker: undefined }),
  );
  assert.equal(picked, 0);
  assert.equal(gotoCalls, 0);
});

test('拾取中途遇威胁返回已捡数量，不继续走下一步', async () => {
  const items = [
    { id: 9, name: 'item', position: { x: 4, y: 64, z: 0 } },
    { id: 10, name: 'item', position: { x: 6, y: 64, z: 0 } },
  ];
  const b = bot(items);
  let gotoCalls = 0;
  const pathfinder = {
    goto: async () => {
      gotoCalls += 1;
      if (gotoCalls === 1) {
        // 第一步捡到最近的掉落物后，僵尸出现（拾取中途的威胁）。
        delete b.entities['9'];
        b.entities['7'] = { id: 7, name: 'zombie', position: { x: 20, y: 64, z: 0 } };
      } else {
        delete b.entities['10'];
      }
    },
    stop: () => {},
  };
  const picked = await pickupDrops({ ...b, pathfinder } as never, context(), callerOptions(b, { budgetMs: 2_000 }));
  assert.equal(gotoCalls, 1, '威胁出现：立即停止，不寻路下一件');
  assert.ok(b.entities['10'] != null, '第二件掉落物没有被捡走');
  assert.equal(picked, 1, '威胁中断返回真实已捡数量，不把部分成功当完全失败');
});

test('pickupDrops：威胁状态未知（视线方块不可读）时不寻路', async () => {
  const items = [{ id: 9, name: 'item', position: { x: 5, y: 64, z: 0 } }];
  const b = bot(items, { x: 0, y: 64, z: 0 }, () => null);
  b.entities['7'] = { id: 7, name: 'zombie', position: { x: 8, y: 64, z: 0 } };
  let gotoCalls = 0;
  const pathfinder = {
    goto: async () => {
      gotoCalls += 1;
      delete b.entities['9'];
    },
    stop: () => {},
  };
  const picked = await pickupDrops({ ...b, pathfinder } as never, context(), callerOptions(b));
  assert.equal(picked, 0, '威胁未知不能当安全');
  assert.equal(gotoCalls, 0, '威胁未知不寻路');
  assert.ok(b.entities['9'] != null, '掉落物原样不动');
});

test('pickupDrops：注入共享 ThreatTracker 时沿用视线丢失宽限', async () => {
  let now = 0;
  let walled = false;
  const items = [{ id: 9, name: 'item', position: { x: 5, y: 64, z: 0 } }];
  const b = bot(items);
  b.entities['7'] = { id: 7, name: 'zombie', position: { x: 8, y: 64, z: 0 } };
  const blockAt = (pos: { x: number; y: number; z: number }) =>
    walled && pos.x === 2 && pos.y === 65
      ? { name: 'stone', boundingBox: 'block', position: pos }
      : { name: 'air', boundingBox: 'empty', position: pos };
  const botWithWorld = { ...b, blockAt };
  const tracker = new ThreatTracker(botWithWorld as never, { now: () => now });
  assert.equal(tracker.scanContext(0).threats.length, 1, '先看到威胁');
  walled = true;
  now = 1_000; // 视线刚被挡，仍在 3000ms 宽限内
  let gotoCalls = 0;
  const pathfinder = {
    goto: async () => {
      gotoCalls += 1;
      delete b.entities['9'];
    },
    stop: () => {},
  };
  const picked = await pickupDrops(
    { ...botWithWorld, pathfinder } as never,
    context(),
    callerOptions(botWithWorld, { threatTracker: tracker }),
  );
  assert.equal(picked, 0, '宽限内仍按威胁处理');
  assert.equal(gotoCalls, 0, '共享追踪器拦下寻路');
});

test('pickupDrops：寻路途中出现威胁立即中止，当前掉落物不计入已捡数量', async () => {
  const items = [{ id: 9, name: 'item', position: { x: 5, y: 64, z: 0 } }];
  const b = bot(items);
  let gotoCalls = 0;
  let stopCalls = 0;
  const pathfinder = {
    goto: () => {
      gotoCalls += 1;
      return new Promise<void>(() => {});
    },
    stop: () => {
      stopCalls += 1;
    },
  };
  const running = pickupDrops(
    { ...b, pathfinder } as never,
    context(),
    callerOptions(b, { budgetMs: 2_000, gotoTimeoutMs: 1_500 }),
  );
  await new Promise((resolve) => setTimeout(resolve, 30));
  b.entities['7'] = { id: 7, name: 'zombie', position: { x: 20, y: 64, z: 0 } };
  const picked = await running;
  assert.equal(gotoCalls, 1);
  assert.ok(stopCalls >= 1, '威胁出现后调用 nav.stop 停掉底层寻路');
  assert.equal(picked, 0, '寻路途中被威胁打断：当前掉落物不计数');
  assert.ok(b.entities['9'] != null, '掉落物仍在原地');
});

test('pickupDrops：等待实体消失期间出现威胁立即停止且不把当前掉落物算作已捡', async () => {
  const items = [{ id: 9, name: 'item', position: { x: 5, y: 64, z: 0 } }];
  const b = bot(items);
  let gotoCalls = 0;
  let stopCalls = 0;
  const pathfinder = {
    goto: async () => {
      gotoCalls += 1;
    },
    stop: () => {
      stopCalls += 1;
    },
  };
  const started = Date.now();
  // 不传 waitMs：等待真实实体消失没有隐藏上限，但威胁期间仍须立即中止。
  const running = pickupDrops(
    { ...b, pathfinder } as never,
    context(),
    callerOptions(b, { budgetMs: 2_000, waitMs: undefined }),
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  b.entities['7'] = { id: 7, name: 'zombie', position: { x: 20, y: 64, z: 0 } };
  const picked = await running;
  assert.equal(gotoCalls, 1);
  assert.ok(stopCalls >= 1, '威胁出现后停掉底层寻路');
  assert.equal(picked, 0, '等待期间威胁出现：当前掉落物不计入已捡');
  assert.equal(b.entities['9'] != null, true, '掉落物未被收走');
  assert.ok(Date.now() - started < 900, '威胁出现后应快速中止等待，不等到预算结束');
});
