/** 狩猎准入：食物/干燥目标、受限路线规则与 hunt 寻路配置。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateHuntTarget,
  evaluateHuntTargetVerdict,
  huntTargets,
  isHuntCandidate,
  pathMeetsHuntRules,
  type HuntPathNode,
  type HuntPathResult,
} from '../src/body/hunt.ts';
import { navigatorFor } from '../src/body/navigator.ts';
import type { MobSighting, ThreatBlockLike, ThreatBotLike } from '../src/body/threat.ts';
import { createFakeNavigatorFixture } from './navigator_fake.ts';

function sighting(name: string, over: Partial<MobSighting> = {}): MobSighting {
  const base = {
    id: 11,
    name,
    distance: 6,
    position: { x: 6, y: 64, z: 0 },
    hp: 10,
    damage: 0,
    intervalSec: 1,
    explosive: false,
    known: true,
    kind: 'food' as const,
    inWater: false,
    aggro: false,
    threat: false,
    followRange: 16,
    ...over,
  };
  return {
    ...base,
    attacks: over.attacks ?? [
      {
        attack: 'melee',
        damage: base.damage,
        intervalSec: base.intervalSec,
        damageType: 'mob_attack',
        ranged: false,
        special: false,
      },
    ],
  };
}

test('狩猎候选：食物列表且干燥且非威胁；山羊与水中目标不合格', () => {
  for (const name of ['cow', 'mooshroom', 'pig', 'sheep', 'chicken', 'rabbit', 'cod', 'salmon']) {
    assert.equal(isHuntCandidate(sighting(name)), true, `${name} 属于食物列表`);
  }
  assert.equal(isHuntCandidate(sighting('cow', { threat: true })), false, '威胁目标不能狩猎');
  assert.equal(isHuntCandidate(sighting('cow', { inWater: true })), false, '水中目标不能狩猎');
  assert.equal(isHuntCandidate(sighting('cow', { inWater: null })), false, '水状态未知不能当作干燥');
  assert.equal(isHuntCandidate(sighting('cod', { inWater: true })), false, '水里的鱼同样不合格');
  assert.equal(isHuntCandidate(sighting('goat', { kind: 'food' })), false, '山羊不在食物列表');
  assert.equal(isHuntCandidate(sighting('zombie', { kind: 'hostile' })), false, '敌对生物不是食物');
  assert.equal(isHuntCandidate(sighting('unknown_mob')), false, '未知物种不在食物列表');
});

test('路线规则：挖/放节点、经过水或含水方块、未知方块一律不合格', () => {
  const routeTarget = sighting('cow');
  const blocks: Record<string, ThreatBlockLike> = {
    '1,64,0': { name: 'water', liquid: true },
    '2,65,0': { name: 'flowing_water', liquid: true },
    '3,64,0': { name: 'oak_stairs', getProperties: () => ({ waterlogged: true }) },
    '4,64,0': { name: 'stone_slab', properties: { waterlogged: 'true' } },
  };
  const bot: ThreatBotLike = {
    entity: { position: { x: 0, y: 64, z: 0 }, eyeHeight: 1.62 },
    blockAt: (rawPos) => {
      const pos = rawPos as { x: number; y: number; z: number };
      if (pos.x === 8) return null;
      if (pos.x === 9) throw new Error('chunk unloaded');
      return blocks[`${pos.x},${pos.y},${pos.z}`] ?? { name: 'air', boundingBox: 'empty' };
    },
  };
  assert.equal(pathMeetsHuntRules(bot, [{ x: 5, y: 64, z: 0, toBreak: [], toPlace: [] }], routeTarget), true);
  assert.equal(
    pathMeetsHuntRules(bot, [{ x: 0, y: 64, z: 0, toBreak: [{ x: 0, y: 64, z: 0 }] }], routeTarget),
    false,
    '需要挖',
  );
  assert.equal(
    pathMeetsHuntRules(bot, [{ x: 0, y: 64, z: 0, toPlace: [{ x: 0, y: 64, z: 0 }] }], routeTarget),
    false,
    '需要放',
  );
  assert.equal(pathMeetsHuntRules(bot, [{ x: 1, y: 64, z: 0 }], routeTarget), false, '脚格是水');
  assert.equal(pathMeetsHuntRules(bot, [{ x: 2, y: 64, z: 0 }], routeTarget), false, '头格是流动水');
  assert.equal(pathMeetsHuntRules(bot, [{ x: 3, y: 64, z: 0 }], routeTarget), false, '含水方块（getProperties）');
  assert.equal(pathMeetsHuntRules(bot, [{ x: 4, y: 64, z: 0 }], routeTarget), false, '含水方块（properties）');
  assert.equal(pathMeetsHuntRules(bot, [{ x: 8, y: 64, z: 0 }], routeTarget), false, 'blockAt 返回 null 不能假设干燥');
  assert.equal(pathMeetsHuntRules(bot, [{ x: 9, y: 64, z: 0 }], routeTarget), false, 'blockAt 抛错不能假设干燥');
  assert.equal(pathMeetsHuntRules({}, [{ x: 0, y: 64, z: 0 }], routeTarget), false, '没有 blockAt 读不到也拒绝');
  const mixed: HuntPathNode[] = [
    { x: 0, y: 64, z: 0 },
    { x: 1, y: 64, z: 0 },
  ];
  assert.equal(pathMeetsHuntRules(bot, mixed, routeTarget), false, '任一节点不合格整条路线不合格');
});

test('路线规则：自身或目标位置读不到一律不合格，不能跳过检查放行', () => {
  const airBlockAt = () => ({ name: 'air', boundingBox: 'empty' });
  const target = sighting('cow', { position: { x: 6, y: 64, z: 0 } });
  const noSelf: ThreatBotLike = { blockAt: airBlockAt };
  assert.equal(pathMeetsHuntRules(noSelf, [], target), false, '自身位置读不到（空路径）拒绝');
  assert.equal(pathMeetsHuntRules(noSelf, [{ x: 5, y: 64, z: 0 }], target), false, '自身位置读不到（非空路线）拒绝');
  const withSelf: ThreatBotLike = {
    entity: { position: { x: 2, y: 64, z: 0 }, eyeHeight: 1.62 },
    blockAt: airBlockAt,
  };
  const noTargetPosition = { ...target, position: undefined as never };
  assert.equal(pathMeetsHuntRules(withSelf, [], noTargetPosition), false, '目标位置读不到（空路径）拒绝');
  assert.equal(
    pathMeetsHuntRules(withSelf, [{ x: 5, y: 64, z: 0 }], noTargetPosition),
    false,
    '目标位置读不到（非空路线）拒绝',
  );
});

test('路线规则：非空路线终点在近战距离内，但从终点站位被围栏隔开时拒绝', () => {
  const target = sighting('cow', { distance: 8, position: { x: 8, y: 64, z: 0 } });
  const path: HuntPathNode[] = [{ x: 5, y: 64, z: 0, toBreak: [], toPlace: [] }];
  const openBot: ThreatBotLike = {
    entity: { position: { x: 0, y: 64, z: 0 }, eyeHeight: 1.62 },
    blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
  };
  assert.equal(pathMeetsHuntRules(openBot, path, target), true, '终点在 3 格内且无阻挡放行');
  const fencedBot: ThreatBotLike = {
    entity: { position: { x: 0, y: 64, z: 0 }, eyeHeight: 1.62 },
    blockAt: (rawPos) => {
      const pos = rawPos as { x: number; y: number; z: number };
      if (pos.x === 6 && pos.y === 64) return { name: 'oak_fence', boundingBox: 'block' };
      return { name: 'air', boundingBox: 'empty' };
    },
  };
  assert.equal(pathMeetsHuntRules(fencedBot, path, target), false, '终点到目标之间被围栏挡住仍拒绝');
});

test('路线预检：候选层不合格的目标不探测路线', async () => {
  let probed = 0;
  const dryBot = {
    entity: { position: { x: 2, y: 64, z: 0 }, eyeHeight: 1.62 },
    blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
  };
  const dryPath: HuntPathResult = { status: 'success', path: [{ x: 5, y: 64, z: 0, toBreak: [], toPlace: [] }] };
  const probe = (): HuntPathResult => {
    probed += 1;
    return dryPath;
  };
  assert.equal(await evaluateHuntTarget(dryBot, sighting('cow', { inWater: null }), probe), false, '水状态未知拒绝');
  assert.equal(await evaluateHuntTarget(dryBot, sighting('cow', { threat: true }), probe), false, '威胁拒绝');
  assert.equal(await evaluateHuntTarget(dryBot, sighting('goat'), probe), false, '非食物物种拒绝');
  assert.equal(probed, 0, '候选层已拒绝的目标不做路线预检');
});

test('狩猎过滤：候选层与路线预检走同一个入口，不合格目标跳过', async () => {
  const dryBot = {
    entity: { position: { x: 2, y: 64, z: 0 }, eyeHeight: 1.62 },
    blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
  };
  const good = sighting('cow', { id: 21 });
  const wet = sighting('pig', { id: 22, inWater: true });
  const unknownWater = sighting('sheep', { id: 23, inWater: null });
  const blocked = sighting('chicken', { id: 24 });
  const probedIds: number[] = [];
  const picked = await huntTargets(dryBot, [good, wet, unknownWater, blocked], (target) => {
    probedIds.push(target.id);
    if (target.id === blocked.id) {
      return { status: 'success', path: [{ x: 5, y: 64, z: 0, toBreak: [{ x: 5, y: 64, z: 0 }] }] };
    }
    return { status: 'success', path: [{ x: 5, y: 64, z: 0, toBreak: [], toPlace: [] }] };
  });
  assert.deepEqual(
    picked.map((target) => target.id),
    [good.id],
  );
  assert.deepEqual(probedIds, [good.id, blocked.id], '候选层不合格的目标不进入路线预检');
});

test('狩猎预检：空路径按近身可达判断，近战距离内无阻挡放行、被围栏隔开拒绝', async () => {
  const nearBot: ThreatBotLike = {
    entity: { position: { x: 0, y: 64, z: 0 }, eyeHeight: 1.62 },
    blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
  };
  const nearCow = sighting('cow', { distance: 2, position: { x: 2, y: 64, z: 0 } });
  assert.equal(pathMeetsHuntRules(nearBot, [], nearCow), true, '近战距离内干燥无阻挡的空成功路径合格');
  assert.equal(
    await evaluateHuntTarget(nearBot, nearCow, () => ({ status: 'success', path: [] })),
    true,
    '近处食物在真实 GoalNear 空成功路径下可通过预检',
  );

  // 跨方块边界浮点位置：GoalNear 先把双方 floor 到方块坐标再判 3 格，7.4→7、10.9→10
  // 取整后相距 3 格，虽然原始浮点距离约 3.5，空成功路径仍应放行。
  const boundaryBot: ThreatBotLike = {
    entity: { position: { x: 7.4, y: 64, z: 0 }, eyeHeight: 1.62 },
    blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
  };
  const boundaryCow = sighting('cow', { distance: 3.5, position: { x: 10.9, y: 64, z: 0 } });
  assert.equal(
    pathMeetsHuntRules(boundaryBot, [], boundaryCow),
    true,
    '空路径近身距离与 GoalNear 一致按取整方块坐标判断',
  );
  assert.equal(
    await evaluateHuntTarget(boundaryBot, boundaryCow, () => ({ status: 'success', path: [] })),
    true,
    '跨方块边界但取整后 3 格内的空成功路径放行',
  );
  const floorFarCow = sighting('cow', { distance: 3.7, position: { x: 11.1, y: 64, z: 0 } });
  assert.equal(
    await evaluateHuntTarget(boundaryBot, floorFarCow, () => ({ status: 'success', path: [] })),
    false,
    '取整后超出近战距离（7→11 相距 4 格）的空路径仍拒绝',
  );

  // 空路径近身判断按双方脚格 floor 坐标：不保留 pathfinder 时代对半高方块起点猜 y+1 的偏移。
  // 目标 (0,65,3) 与起点脚格 (0,64,0) 取整后相距 sqrt(0+1+9)≈3.16 > 3，空路径拒绝。
  const slabBot: ThreatBotLike = {
    entity: { position: { x: 0.2, y: 64.5, z: 0.2 }, onGround: true, eyeHeight: 1.62 },
    blockAt: (rawPos) => {
      const pos = rawPos as { x: number; y: number; z: number };
      if (pos.x === 0 && pos.y === 64 && pos.z === 0) return { name: 'stone_slab', boundingBox: 'block' };
      return { name: 'air', boundingBox: 'empty' };
    },
  };
  const elevatedCow = sighting('cow', { distance: 3, position: { x: 0.2, y: 65, z: 3.2 } });
  assert.equal(
    pathMeetsHuntRules(slabBot, [], elevatedCow),
    false,
    '空路径近身按双方脚格 floor 距离，不对半高起点加偏移',
  );
  const elevatedNearCow = sighting('cow', { distance: 2.3, position: { x: 0.2, y: 65, z: 2.2 } });
  assert.equal(
    pathMeetsHuntRules(slabBot, [], elevatedNearCow),
    true,
    '取整脚格距离 3 格内且双方干燥、视线无阻的空路径放行',
  );

  // 近战距离（GoalNear 半径 3）内但被围栏隔开：空路径不能当作“已到达”。
  const fencedBot: ThreatBotLike = {
    entity: { position: { x: 0, y: 64, z: 0 }, eyeHeight: 1.62 },
    blockAt: (rawPos) => {
      const pos = rawPos as { x: number; y: number; z: number };
      if (pos.x === 1 && pos.y === 64) return { name: 'oak_fence', boundingBox: 'block' };
      return { name: 'air', boundingBox: 'empty' };
    },
  };
  let probes = 0;
  assert.equal(
    await evaluateHuntTarget(fencedBot, nearCow, () => {
      probes += 1;
      return { status: 'success', path: [] };
    }),
    false,
    '空路径的被围栏目标仍被拒绝',
  );
  assert.equal(probes, 1, '目标通过候选层后在路线预检阶段被拒绝');

  const farCow = sighting('cow', { distance: 4, position: { x: 4, y: 64, z: 0 } });
  assert.equal(
    await evaluateHuntTarget(nearBot, farCow, () => ({ status: 'success', path: [] })),
    false,
    '空路径但超出近战距离不可达',
  );
  const blockedBot: ThreatBotLike = {
    entity: { position: { x: 0, y: 64, z: 0 }, eyeHeight: 1.62 },
    blockAt: () => null,
  };
  assert.equal(
    await evaluateHuntTarget(blockedBot, nearCow, () => ({ status: 'success', path: [] })),
    false,
    '视线/方块读不到不当近身可达',
  );

  const dryBot = {
    entity: { position: { x: 2, y: 64, z: 0 }, eyeHeight: 1.62 },
    blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
  };
  assert.equal(
    await evaluateHuntTarget(dryBot, nearCow, () => ({
      status: 'success',
      path: [{ x: 1, y: 64, z: 0, toBreak: [], toPlace: [] }],
    })),
    true,
    '有真实路线节点且干燥不挖不放的目标仍合格',
  );
});

test('狩猎路线：起点已在近战范围时，单节点/零移动成功路径仍复核围栏视线与终点距离', () => {
  const nearCow = sighting('cow', { distance: 2, position: { x: 2, y: 64, z: 0 } });
  const openBot: ThreatBotLike = {
    entity: { position: { x: 0, y: 64, z: 0 }, eyeHeight: 1.62 },
    blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
  };
  assert.equal(
    pathMeetsHuntRules(openBot, [{ x: 0, y: 64, z: 0, toBreak: [], toPlace: [] }], nearCow),
    true,
    '起点已在 GoalNear 内的单节点成功路径，无遮挡时放行',
  );
  const fencedBot: ThreatBotLike = {
    entity: { position: { x: 0, y: 64, z: 0 }, eyeHeight: 1.62 },
    blockAt: (rawPos) => {
      const pos = rawPos as { x: number; y: number; z: number };
      if (pos.x === 1 && pos.y === 64) return { name: 'oak_fence', boundingBox: 'block' };
      return { name: 'air', boundingBox: 'empty' };
    },
  };
  assert.equal(
    pathMeetsHuntRules(fencedBot, [{ x: 0, y: 64, z: 0, toBreak: [], toPlace: [] }], nearCow),
    false,
    '单节点零移动路径不能跳过围栏视线复核',
  );
  const farCow = sighting('cow', { distance: 5, position: { x: 5, y: 64, z: 0 } });
  assert.equal(
    pathMeetsHuntRules(
      openBot,
      [
        { x: 1, y: 64, z: 0, toBreak: [], toPlace: [] },
        { x: 2, y: 64, z: 0, toBreak: [], toPlace: [] },
      ],
      farCow,
    ),
    true,
    '终点进入近战距离的干燥路线合格',
  );
  assert.equal(
    pathMeetsHuntRules(openBot, [{ x: 1, y: 64, z: 0, toBreak: [], toPlace: [] }], farCow),
    false,
    '终点仍在近战距离外时路线不合格',
  );
});

test('近身可达：自身或目标眼高读不到时拒绝，不按默认玩家眼高或身高系数猜', () => {
  const nearCow = sighting('cow', { distance: 2, position: { x: 2, y: 64, z: 0 } });
  const airBlockAt = () => ({ name: 'air', boundingBox: 'empty' });
  const withoutSelfEye: ThreatBotLike = {
    entity: { position: { x: 0, y: 64, z: 0 }, height: 1.8 },
    blockAt: airBlockAt,
  };
  assert.equal(pathMeetsHuntRules(withoutSelfEye, [], nearCow), false, '自身眼高未知 → 近身可达不合格');
  const withSelfEye: ThreatBotLike = {
    entity: { position: { x: 0, y: 64, z: 0 }, eyeHeight: 1.62 },
    blockAt: airBlockAt,
  };
  assert.equal(pathMeetsHuntRules(withSelfEye, [], nearCow), true, '双方眼高已知时正常放行');
  const unknownPrey = sighting('unknown_mob', {
    distance: 2,
    position: { x: 2, y: 64, z: 0 },
    kind: 'food',
    inWater: false,
  });
  assert.equal(pathMeetsHuntRules(withSelfEye, [], unknownPrey), false, '目标眼高未知 → 近身可达不合格');
});

test('路线预检：预检作废（取消/世界变化）与真实不可达可区分', async () => {
  const bot: ThreatBotLike = {
    entity: { position: { x: 0, y: 64, z: 0 }, eyeHeight: 1.62 },
    blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
  };
  const target = sighting('cow', { distance: 2, position: { x: 2, y: 64, z: 0 } });
  assert.equal(await evaluateHuntTargetVerdict(bot, target, () => ({ status: 'cancelled', path: [] })), 'cancelled');
  assert.equal(
    await evaluateHuntTarget(bot, target, () => ({ status: 'cancelled', path: [] })),
    false,
    '布尔入口仍不允许作废目标',
  );
  assert.equal(
    await evaluateHuntTargetVerdict(bot, target, () => ({ status: 'noPath', path: [] })),
    'rejected',
    '真实 noPath 属于明确拒绝',
  );
  assert.equal(await evaluateHuntTargetVerdict(bot, target, () => ({ status: 'success', path: [] })), 'allowed');
  assert.equal(
    await evaluateHuntTargetVerdict(bot, target, () => ({
      status: 'success',
      path: [{ x: 1, y: 64, z: 0, toBreak: [{ x: 1, y: 64, z: 0 }] }],
    })),
    'rejected',
  );
  const aborter = new AbortController();
  aborter.abort();
  assert.equal(
    await evaluateHuntTargetVerdict(bot, target, () => ({ status: 'success', path: [] }), aborter.signal),
    'cancelled',
    'signal 中止属于作废',
  );
});

test('路线预检：noPath/timeout/partial 放弃目标，成功且干燥不挖不放才合格', async () => {
  const dryBot = {
    entity: { position: { x: 2, y: 64, z: 0 }, eyeHeight: 1.62 },
    blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
  };
  const target = sighting('cow');
  const dryPath: HuntPathResult = {
    status: 'success',
    path: [{ x: 5, y: 64, z: 0, toBreak: [], toPlace: [] }],
  };
  const seen: number[] = [];
  assert.equal(
    await evaluateHuntTarget(dryBot, target, (probed) => {
      seen.push(probed.id);
      return dryPath;
    }),
    true,
  );
  assert.deepEqual(seen, [target.id], 'probe 收到同一个目标');
  for (const status of ['noPath', 'timeout', 'partial'] as const) {
    let probed = 0;
    assert.equal(
      await evaluateHuntTarget(dryBot, target, async () => {
        probed += 1;
        await new Promise<void>((resolve) => setImmediate(resolve));
        return { status, path: [] };
      }),
      false,
      `${status} 放弃目标`,
    );
    assert.equal(probed, 1);
  }
  assert.equal(
    await evaluateHuntTarget(dryBot, target, () => ({
      status: 'success',
      path: [{ x: 5, y: 64, z: 0, toBreak: [{ x: 5, y: 64, z: 0 }] }],
    })),
    false,
    '需要挖不合格',
  );
  assert.equal(
    await evaluateHuntTarget(dryBot, target, () => ({
      status: 'success',
      path: [{ x: 5, y: 64, z: 0, toPlace: [{ x: 5, y: 64, z: 0 }] }],
    })),
    false,
    '需要放不合格',
  );
  const wetBot = { blockAt: () => ({ name: 'water', liquid: true }) };
  assert.equal(await evaluateHuntTarget(wetBot, target, () => dryPath), false, '成功但路线经过水不合格');
});

test('路线预检：异步 probe 的结果会被等待，signal 透传，已中止时不探测', async () => {
  const dryBot = {
    entity: { position: { x: 2, y: 64, z: 0 }, eyeHeight: 1.62 },
    blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
  };
  const target = sighting('cow');
  const dryPath: HuntPathResult = {
    status: 'success',
    path: [{ x: 5, y: 64, z: 0, toBreak: [], toPlace: [] }],
  };
  const controller = new AbortController();
  let seenSignal: AbortSignal | undefined;
  const ok = await evaluateHuntTarget(
    dryBot,
    target,
    async (_probed, signal) => {
      seenSignal = signal;
      await new Promise<void>((resolve) => setImmediate(resolve));
      return dryPath;
    },
    controller.signal,
  );
  assert.equal(ok, true);
  assert.equal(seenSignal, controller.signal);

  const aborted = new AbortController();
  aborted.abort();
  let probed = 0;
  assert.equal(
    await evaluateHuntTarget(
      dryBot,
      target,
      async () => {
        probed += 1;
        return dryPath;
      },
      aborted.signal,
    ),
    false,
  );
  assert.equal(probed, 0, '已中止时不发起路线探测');
});

test('寻路配置：hunt 模式关闭挖掘/垫脚/放方块，恢复 full 后恢复完整自由度', () => {
  const f = createFakeNavigatorFixture();
  const nav = navigatorFor(f.bot);
  assert.equal(nav.ensureReady('hunt'), true);
  assert.equal(nav.movementMode(), 'hunt');
  assert.equal(f.settings.allowBreak.value, false, 'hunt 不挖方块');
  assert.equal(f.settings.allowPlace.value, false, 'hunt 不放方块');
  assert.equal(f.settings.allowInventory.value, false, 'hunt 不取背包垫脚方块');
  assert.deepEqual(f.settings.acceptableThrowawayItems.value, [], 'hunt 没有垫脚方块');
  assert.equal(f.settings.allowSwimming.value, false, 'hunt 不游泳');
  assert.equal(f.settings.waterPathCost.value, 0, 'hunt 靠 blocksToAvoid 禁水');
  for (const name of ['water', 'flowing_water', 'lava', 'fire', 'magma_block', 'cactus']) {
    assert.ok(f.settings.blocksToAvoid.value.includes(name), `hunt 仍避 ${name}`);
  }

  assert.equal(nav.ensureReady('full'), true);
  assert.equal(nav.movementMode(), 'full');
  assert.equal(f.settings.allowBreak.value, true, 'full 恢复挖掘');
  assert.equal(f.settings.allowPlace.value, true, 'full 恢复放方块');
  assert.equal(f.settings.allowInventory.value, true, 'full 恢复背包垫脚方块');
  assert.ok(f.settings.acceptableThrowawayItems.value.length > 0, 'full 恢复垫脚方块');
  assert.equal(f.settings.allowSwimming.value, true, 'full 开启游泳过河');
  assert.equal(f.settings.waterPathCost.value, 1_000_000, 'full 水域按极高代价回避（无干路仍可过河）');
  assert.ok(!f.settings.blocksToAvoid.value.includes('water'), 'full 不把水放入绝对回避表');
  assert.ok(f.settings.blocksToAvoid.value.includes('lava'), 'full 仍绝对避开岩浆');
});
