/** 全局拾取：扫描、丢弃物免疫与唯一执行体。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as pickupModule from '../src/body/pickup.ts';
import { DISCARD_IGNORE_MS, isDiscarded, markDiscarded, nearbyDrops, pickupDrops } from '../src/body/pickup.ts';
import { ThreatTracker } from '../src/body/threat.ts';

const bot = (
  items: Array<{ id: number; name: string; position: { x: number; y: number; z: number } }>,
  self = { x: 0, y: 64, z: 0 },
) => ({
  entity: { position: self },
  entities: Object.fromEntries(items.map((item) => [item.id, item])),
});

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

test('discard 免疫：刚扔的落点附近不自动捡，过窗口后恢复', () => {
  const drop = { x: 1, y: 64, z: 0 };
  const now = Date.now();
  markDiscarded({ x: 1.2, y: 64, z: 0 }, now);
  assert.equal(isDiscarded(drop, now + 1000), true);
  assert.equal(isDiscarded(drop, now + DISCARD_IGNORE_MS + 1), false);
  const b = bot([{ id: 9, name: 'item', position: drop }]);
  assert.equal(nearbyDrops(b as never, 8, now + 1000).length, 0);
});

test('pickupDrops：走到掉落物旁并确认实体消失才算捡到', async () => {
  const items = [{ id: 9, name: 'item', position: { x: 5, y: 64, z: 0 } }];
  const b = bot(items);
  const pathfinder = {
    goto: async () => {
      // 走到旁边，假服务器把掉落物收走
      items.length = 0;
      delete (b.entities as Record<string, unknown>)['9'];
    },
    stop: () => {},
  };
  const context = { signal: new AbortController().signal, checkpoint: () => {} };
  const picked = await pickupDrops({ ...b, pathfinder } as never, context, { budgetMs: 1000, waitMs: 100 });
  assert.equal(picked, 1);
  assert.equal(nearbyDrops({ ...b, pathfinder } as never, 8).length, 0);
});

test('pickupDrops：pathfinder 永不 resolve 时不会挂死（硬超时）', async () => {
  const items = [{ id: 9, name: 'item', position: { x: 5, y: 64, z: 0 } }];
  const b = bot(items);
  const pathfinder = { goto: () => new Promise<void>(() => {}), stop: () => {} };
  const context = { signal: new AbortController().signal, checkpoint: () => {} };
  const started = Date.now();
  const picked = await pickupDrops({ ...b, pathfinder } as never, context, {
    budgetMs: 1_000,
    gotoTimeoutMs: 50,
    waitMs: 50,
  });
  assert.equal(picked, 0);
  assert.ok(Date.now() - started < 900, `应该快速返回，实际 ${Date.now() - started}ms`);
});

test('固定 16 格威胁门卫已删除：拾取模块不再导出 PICKUP_THREAT_RADIUS', () => {
  assert.equal(
    'PICKUP_THREAT_RADIUS' in pickupModule,
    false,
    '威胁判定只走完整威胁扫描（ThreatTracker.scanContext），固定半径门卫是一种降级',
  );
});

test('pickupDrops：僵尸在 20 格（跟随 35）属威胁，不寻路直接返回 0', async () => {
  const items = [{ id: 9, name: 'item', position: { x: 5, y: 64, z: 0 } }];
  const b = bot(items);
  (b.entities as Record<string, unknown>)['7'] = { id: 7, name: 'zombie', position: { x: 20, y: 64, z: 0 } };
  let gotoCalls = 0;
  const pathfinder = {
    goto: async () => {
      gotoCalls += 1;
      delete (b.entities as Record<string, unknown>)['9'];
    },
    stop: () => {},
  };
  const context = { signal: new AbortController().signal, checkpoint: () => {} };
  const picked = await pickupDrops({ ...b, pathfinder } as never, context, { budgetMs: 1_000, waitMs: 50 });
  assert.equal(picked, 0, '有威胁：不捡');
  assert.equal(gotoCalls, 0, '有威胁：不寻路');
  assert.ok((b.entities as Record<string, unknown>)['9'] != null, '掉落物原样不动');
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
        delete (b.entities as Record<string, unknown>)['9'];
        (b.entities as Record<string, unknown>)['7'] = { id: 7, name: 'zombie', position: { x: 20, y: 64, z: 0 } };
      } else {
        delete (b.entities as Record<string, unknown>)['10'];
      }
    },
    stop: () => {},
  };
  const context = { signal: new AbortController().signal, checkpoint: () => {} };
  const picked = await pickupDrops({ ...b, pathfinder } as never, context, { budgetMs: 2_000, waitMs: 50 });
  assert.equal(gotoCalls, 1, '威胁出现：立即停止，不寻路下一件');
  assert.ok((b.entities as Record<string, unknown>)['10'] != null, '第二件掉落物没有被捡走');
  assert.equal(picked, 1, '威胁中断返回真实已捡数量，不把部分成功当完全失败');
});

test('pickupDrops：威胁状态未知（视线方块不可读）时不寻路', async () => {
  const items = [{ id: 9, name: 'item', position: { x: 5, y: 64, z: 0 } }];
  const b = bot(items);
  (b.entities as Record<string, unknown>)['7'] = { id: 7, name: 'zombie', position: { x: 8, y: 64, z: 0 } };
  let gotoCalls = 0;
  const pathfinder = {
    goto: async () => {
      gotoCalls += 1;
      delete (b.entities as Record<string, unknown>)['9'];
    },
    stop: () => {},
  };
  const context = { signal: new AbortController().signal, checkpoint: () => {} };
  const picked = await pickupDrops({ ...b, blockAt: () => null, pathfinder } as never, context, {
    budgetMs: 1_000,
    waitMs: 50,
  });
  assert.equal(picked, 0, '威胁未知不能当安全');
  assert.equal(gotoCalls, 0, '威胁未知不寻路');
  assert.ok((b.entities as Record<string, unknown>)['9'] != null, '掉落物原样不动');
});

test('pickupDrops：注入共享 ThreatTracker 时沿用视线丢失宽限', async () => {
  let now = 0;
  let walled = false;
  const items = [{ id: 9, name: 'item', position: { x: 5, y: 64, z: 0 } }];
  const b = bot(items);
  (b.entities as Record<string, unknown>)['7'] = { id: 7, name: 'zombie', position: { x: 8, y: 64, z: 0 } };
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
      delete (b.entities as Record<string, unknown>)['9'];
    },
    stop: () => {},
  };
  const context = { signal: new AbortController().signal, checkpoint: () => {} };
  const picked = await pickupDrops({ ...botWithWorld, pathfinder } as never, context, {
    budgetMs: 1_000,
    waitMs: 50,
    threatTracker: tracker,
  });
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
  const context = { signal: new AbortController().signal, checkpoint: () => {} };
  const running = pickupDrops({ ...b, pathfinder } as never, context, {
    budgetMs: 2_000,
    waitMs: 50,
    gotoTimeoutMs: 1_500,
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  (b.entities as Record<string, unknown>)['7'] = { id: 7, name: 'zombie', position: { x: 20, y: 64, z: 0 } };
  const picked = await running;
  assert.equal(gotoCalls, 1);
  assert.ok(stopCalls >= 1, '威胁出现后调用 nav.stop 停掉底层寻路');
  assert.equal(picked, 0, '寻路途中被威胁打断：当前掉落物不计数');
  assert.ok((b.entities as Record<string, unknown>)['9'] != null, '掉落物仍在原地');
});

test('pickupDrops：到位等待期间出现威胁立即停止且不把当前掉落物算作已捡', async () => {
  const items = [{ id: 9, name: 'item', position: { x: 5, y: 64, z: 0 } }];
  const b = bot(items);
  let gotoCalls = 0;
  const pathfinder = {
    goto: async () => {
      gotoCalls += 1;
    },
    stop: () => {},
  };
  const context = { signal: new AbortController().signal, checkpoint: () => {} };
  const started = Date.now();
  const running = pickupDrops({ ...b, pathfinder } as never, context, {
    budgetMs: 2_000,
    waitMs: 1_000,
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  (b.entities as Record<string, unknown>)['7'] = { id: 7, name: 'zombie', position: { x: 20, y: 64, z: 0 } };
  const picked = await running;
  assert.equal(gotoCalls, 1);
  assert.equal(picked, 0, '等待期间威胁出现：当前掉落物不计入已捡');
  assert.equal((b.entities as Record<string, unknown>)['9'] != null, true, '掉落物未被收走');
  assert.ok(Date.now() - started < 900, '威胁出现后应快速中止等待，不等满 waitMs');
});
