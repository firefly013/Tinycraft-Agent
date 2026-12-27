/** 槽位地址、观察记录与移动校验纯函数：地址解析/格式化、窗口作用域键、快照守卫、移动与交换校验。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INV_SCOPE_KEY,
  ObservationStore,
  describeSlotItem,
  formatSlotAddress,
  guardObserved,
  invSlotAllowedInWindow,
  parseSlotAddress,
  planMove,
  sameItemIdentity,
  validateSwap,
  windowScopeKey,
  type BlockPos,
} from '../src/body/slots.ts';

test('地址解析：inv 5–45、container 非负整数、furnace 三逻辑槽；非法报可行动信息', () => {
  assert.equal(parseSlotAddress('inv:12').ok, true);
  assert.equal(parseSlotAddress('inv:5').ok, true);
  assert.equal(parseSlotAddress('inv:45').ok, true);
  assert.match((parseSlotAddress('inv:4') as any).message, /5–45/);
  assert.match((parseSlotAddress('inv:46') as any).message, /5–45/);
  assert.match((parseSlotAddress('chest:3') as any).message, /格式不对/);
  assert.match((parseSlotAddress('furnace:top') as any).message, /input.*fuel.*output/);
  assert.equal(formatSlotAddress((parseSlotAddress(' inv:12 ') as any).address), 'inv:12');
});

test('地址解析：非字符串、空串、非法数字与未知前缀都给格式说明；合法地址往返一致', () => {
  assert.match((parseSlotAddress(12) as any).message, /格式不对/);
  assert.match((parseSlotAddress(null) as any).message, /格式不对/);
  assert.match((parseSlotAddress('') as any).message, /格式不对/);
  assert.match((parseSlotAddress('inv:abc') as any).message, /格式不对/);
  assert.match((parseSlotAddress('container:-1') as any).message, /格式不对/);
  assert.match((parseSlotAddress('furnace:input:extra') as any).message, /格式不对/);
  for (const raw of ['container:0', 'container:26', 'furnace:input', 'furnace:fuel', 'furnace:output']) {
    const parsed = parseSlotAddress(raw);
    assert.ok(parsed.ok && parsed.address.raw === raw);
    assert.equal(formatSlotAddress(parsed.address), raw);
  }
  assert.deepEqual(parseSlotAddress(' inv:7 '), { ok: true, address: { scope: 'inv', index: 7, raw: 'inv:7' } });
});

test('跨窗口允许范围：容器/熔炉只接受 inv:9–44', () => {
  assert.equal(invSlotAllowedInWindow(5, 'player'), true);
  assert.equal(invSlotAllowedInWindow(45, 'player'), true);
  assert.equal(invSlotAllowedInWindow(5, 'container'), false);
  assert.equal(invSlotAllowedInWindow(45, 'container'), false);
  assert.equal(invSlotAllowedInWindow(9, 'container'), true);
  assert.equal(invSlotAllowedInWindow(44, 'furnace'), true);
});

test('invSlotAllowedInWindow：窗口边界外拒绝（4、8、45），边界内放行（9、44）', () => {
  assert.equal(invSlotAllowedInWindow(4, 'player'), false);
  assert.equal(invSlotAllowedInWindow(8, 'container'), false);
  assert.equal(invSlotAllowedInWindow(44, 'container'), true);
  assert.equal(invSlotAllowedInWindow(45, 'furnace'), false);
  assert.equal(invSlotAllowedInWindow(9, 'furnace'), true);
});

test('双箱两半坐标归并到同一个窗口键，单箱/熔炉用方块坐标', () => {
  const left = { name: 'chest', position: { x: 10, y: 64, z: 0 } };
  const right = { name: 'chest', position: { x: 11, y: 64, z: 0 } };
  const neighbor = (pos: BlockPos) => (pos.x === 10 || pos.x === 11 ? (pos.x === 10 ? right : left) : null);
  const a = windowScopeKey('container', 'overworld', left, neighbor);
  const b = windowScopeKey('container', 'overworld', right, neighbor);
  assert.equal(a, b);
  const single = windowScopeKey('container', 'overworld', left, () => null);
  assert.notEqual(single, a);
  assert.match(single, /overworld/);
});

test('windowScopeKey：熔炉与普通容器恒为单方块键；双箱 pair 键格式精确', () => {
  const furnace = { name: 'furnace', position: { x: 3, y: 64, z: -2 } };
  assert.equal(
    windowScopeKey('furnace', 'the_nether', furnace, () => ({ name: 'furnace', position: { x: 4, y: 64, z: -2 } })),
    'furnace|the_nether|single|3,64,-2',
  );
  const barrel = { name: 'barrel', position: { x: 1, y: 64, z: 1 } };
  assert.equal(
    windowScopeKey('container', 'overworld', barrel, () => ({ name: 'barrel', position: { x: 2, y: 64, z: 1 } })),
    'container|overworld|single|1,64,1',
  );
  const chestA = { name: 'chest', position: { x: 0, y: 64, z: 0 } };
  const chestB = { name: 'chest', position: { x: 1, y: 64, z: 0 } };
  const pairAt = (pos: BlockPos) => (pos.x === 0 || pos.x === 1 ? { name: 'chest', position: { ...pos } } : null);
  assert.equal(windowScopeKey('container', 'overworld', chestA, pairAt), 'container|overworld|pair|0,64,0;1,64,0');
  assert.equal(windowScopeKey('container', 'overworld', chestB, pairAt), 'container|overworld|pair|0,64,0;1,64,0');
});

test('观察记录：记录快照/空槽、缺少记录与变化都拒绝', () => {
  const store = new ObservationStore();
  store.record(INV_SCOPE_KEY, 'inv:12', { name: 'iron_pickaxe', count: 1, enchantments: ['efficiency IV'] });
  store.record(INV_SCOPE_KEY, 'inv:13', null);
  assert.equal(
    guardObserved(store, INV_SCOPE_KEY, 'inv:12', { name: 'iron_pickaxe', count: 1, enchantments: ['efficiency IV'] }),
    null,
  );
  assert.match(
    guardObserved(store, INV_SCOPE_KEY, 'inv:12', { name: 'bread', count: 5 })!,
    /已变化.*iron_pickaxe.*bread/,
  );
  assert.match(guardObserved(store, INV_SCOPE_KEY, 'inv:14', null)!, /还没有观察过 inv:14/);
  const items = [{ slot: 5, held: false, name: 'diamond_helmet', count: 1 }];
  store.recordInv(items);
  assert.equal(store.get(INV_SCOPE_KEY, 'inv:5')?.name, 'diamond_helmet');
  assert.equal(store.get(INV_SCOPE_KEY, 'inv:6'), null);
});

test('ObservationStore：recordEntries 批量写入；未观察返回 undefined，观察到空槽返回 null', () => {
  const store = new ObservationStore();
  const scope = 'container|overworld|single|1,2,3';
  store.recordEntries(scope, [
    { address: 'container:0', item: { name: 'coal', count: 5 } },
    { address: 'container:1', item: null },
  ]);
  assert.deepEqual(store.get(scope, 'container:0'), { name: 'coal', count: 5 });
  assert.equal(store.get(scope, 'container:1'), null);
  assert.equal(store.get(scope, 'container:2'), undefined);
  assert.equal(store.get(INV_SCOPE_KEY, 'container:0'), undefined);
  const empty = new ObservationStore();
  empty.recordInv([]);
  assert.equal(empty.get(INV_SCOPE_KEY, 'inv:5'), null);
  assert.equal(empty.get(INV_SCOPE_KEY, 'inv:45'), null);
  assert.equal(empty.get(INV_SCOPE_KEY, 'inv:99'), undefined);
});

test('recordInv：写入的是物品身份（不带 slot/held），缺槽写空', () => {
  const store = new ObservationStore();
  store.recordInv([{ slot: 36, held: true, name: 'oak_log', count: 3 }]);
  assert.deepEqual(store.get(INV_SCOPE_KEY, 'inv:36'), { name: 'oak_log', count: 3 });
  assert.equal(store.get(INV_SCOPE_KEY, 'inv:35'), null);
});

test('guardObserved：观察到的空槽与当前一致放行，空与非空互变报「空」', () => {
  const store = new ObservationStore();
  store.record(INV_SCOPE_KEY, 'inv:13', null);
  store.record(INV_SCOPE_KEY, 'inv:14', { name: 'bread', count: 1 });
  assert.equal(guardObserved(store, INV_SCOPE_KEY, 'inv:13', null), null);
  assert.match(
    guardObserved(store, INV_SCOPE_KEY, 'inv:13', { name: 'bread', count: 1 })!,
    /上次看到 空，现在是 bread×1/,
  );
  assert.match(guardObserved(store, INV_SCOPE_KEY, 'inv:14', null)!, /上次看到 bread×1，现在是 空/);
});

test('sameItemIdentity：null 与 null 相等，身份字段逐项比较，附魔缺省视为空表', () => {
  assert.equal(sameItemIdentity(null, null), true);
  assert.equal(sameItemIdentity(null, { name: 'dirt', count: 1 }), false);
  assert.equal(sameItemIdentity({ name: 'dirt', count: 1 }, null), false);
  assert.equal(sameItemIdentity({ name: 'dirt', count: 1 }, { name: 'dirt', count: 1 }), true);
  assert.equal(sameItemIdentity({ name: 'stick', count: 1 }, { name: 'stick', count: 1, enchantments: [] }), true);
  assert.equal(
    sameItemIdentity({ name: 'stick', count: 1, enchantments: ['unbreaking III'] }, { name: 'stick', count: 1 }),
    false,
  );
  assert.equal(
    sameItemIdentity(
      { name: 'iron_pickaxe', count: 1, enchantments: ['efficiency IV'] },
      { name: 'iron_pickaxe', count: 1, enchantments: ['efficiency V'] },
    ),
    false,
  );
  assert.equal(
    sameItemIdentity({ name: 'iron_pickaxe', count: 1, durabilityUsed: 3 }, { name: 'iron_pickaxe', count: 1 }),
    false,
  );
  assert.equal(
    sameItemIdentity({ name: 'iron_pickaxe', count: 1, customName: 'Mine' }, { name: 'iron_pickaxe', count: 1 }),
    false,
  );
  assert.equal(sameItemIdentity({ name: 'oak_log', count: 3 }, { name: 'oak_log', count: 4 }), false);
});

test('planMove：空目标/同类合并/数量边界/不同物品拒绝/剩余推导', () => {
  const pick = { name: 'iron_pickaxe', count: 1, enchantments: ['efficiency IV'] };
  const log = { name: 'oak_log', count: 10 };
  assert.deepEqual(planMove(log, null, null, 64, 'inv:1', 'inv:2'), {
    ok: true,
    moved: 10,
    expectedFrom: null,
    expectedTo: log,
  });
  const split = planMove(log, null, 3, 64, 'inv:1', 'inv:2');
  assert.ok(
    split.ok && split.moved === 3 && (split.expectedFrom as any).count === 7 && (split.expectedTo as any).count === 3,
  );
  const merge = planMove(log, { name: 'oak_log', count: 60 }, null, 64, 'inv:1', 'inv:2');
  assert.ok(
    merge.ok && merge.moved === 4 && (merge.expectedFrom as any).count === 6 && (merge.expectedTo as any).count === 64,
  );
  assert.match((planMove(log, null, 0, 64, 'inv:1', 'inv:2') as any).message, /正整数/);
  assert.match((planMove(log, null, 11, 64, 'inv:1', 'inv:2') as any).message, /只有 10 个/);
  assert.match((planMove(log, pick, null, 64, 'inv:1', 'inv:2') as any).message, /op=swap/);
  assert.match((planMove(null, null, null, 64, 'inv:1', 'inv:2') as any).message, /是空的/);
  assert.match(
    (planMove({ name: 'oak_log', count: 1 }, { name: 'oak_log', count: 64 }, null, 64, 'inv:1', 'inv:2') as any)
      .message,
    /已满/,
  );
});

test('planMove：count 非整数与超目标容量在执行前拒绝', () => {
  const log = { name: 'oak_log', count: 10 };
  assert.match((planMove(log, null, 2.5, 64, 'inv:1', 'inv:2') as any).message, /正整数/);
  assert.match((planMove(log, null, -1, 64, 'inv:1', 'inv:2') as any).message, /正整数/);
  assert.match((planMove(log, { name: 'oak_log', count: 60 }, 10, 64, 'inv:1', 'inv:2') as any).message, /剩余容量 4/);
  const partial = planMove(log, { name: 'oak_log', count: 60 }, 3, 64, 'inv:1', 'inv:2');
  assert.ok(
    partial.ok &&
      partial.moved === 3 &&
      (partial.expectedFrom as any).count === 7 &&
      (partial.expectedTo as any).count === 63,
  );
});

test('planMove：同名但身份组件（自定义名称/耐久/附魔）不同按不同物品拒绝并提示 op=swap', () => {
  const renamed = planMove(
    { name: 'oak_log', count: 10 },
    { name: 'oak_log', count: 1, customName: '柴火' },
    null,
    64,
    'inv:1',
    'inv:2',
  );
  assert.match((renamed as any).message, /op=swap/);
  assert.match((renamed as any).message, /柴火/);
  const worn = planMove(
    { name: 'iron_pickaxe', count: 1, durabilityUsed: 37, durabilityMax: 251 },
    { name: 'iron_pickaxe', count: 1 },
    null,
    1,
    'inv:36',
    'inv:37',
  );
  assert.match((worn as any).message, /op=swap/);
  const effIV = planMove(
    { name: 'iron_pickaxe', count: 1, enchantments: ['efficiency IV'] },
    { name: 'iron_pickaxe', count: 1, enchantments: ['efficiency V'] },
    null,
    1,
    'inv:36',
    'inv:37',
  );
  assert.match((effIV as any).message, /op=swap/);
  assert.doesNotMatch((effIV as any).message, /已满/);
});

test('planMove：身份组件完全相同（含自定义名称）的 stack 合并不受影响', () => {
  const labeled = planMove(
    { name: 'oak_log', count: 10, customName: '柴火' },
    { name: 'oak_log', count: 60, customName: '柴火' },
    null,
    64,
    'inv:1',
    'inv:2',
  );
  assert.ok(
    labeled.ok &&
      labeled.moved === 4 &&
      (labeled.expectedFrom as any).count === 6 &&
      (labeled.expectedTo as any).count === 64 &&
      (labeled.expectedTo as any).customName === '柴火',
  );
});

test('validateSwap：拒绝 count 与双空交换', () => {
  assert.deepEqual(validateSwap({ name: 'dirt', count: 1 }, null, null), { ok: true });
  assert.match((validateSwap({ name: 'dirt', count: 1 }, null, 1) as any).message, /不接受 count/);
  assert.match((validateSwap(null, null, null) as any).message, /都是空的/);
});

test('详情标记：describeSlotItem 显示 +详情，身份指纹忽略 hasDetails', () => {
  assert.equal(describeSlotItem({ name: 'book', count: 1, hasDetails: true }), 'book×1+详情');
  assert.equal(sameItemIdentity({ name: 'book', count: 1 }, { name: 'book', count: 1, hasDetails: true }), true);
  assert.equal(
    sameItemIdentity({ name: 'book', count: 1, hasDetails: true }, { name: 'book', count: 1, hasDetails: false }),
    true,
  );
});
