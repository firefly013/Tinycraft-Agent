/** 工具目录的结构、文案来源与意图参数。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { CATALOG, TOOL_BY_NAME } from '../src/body/catalog.ts';
import { TOOL_TEXT } from '../src/prompts.ts';
import { checkArgs } from '../src/shared/tools.ts';

test('工具面是 31 个，名字唯一', () => {
  assert.equal(CATALOG.length, 31);
  assert.equal(new Set(CATALOG.map((tool) => tool.name)).size, 31);
  assert.ok(TOOL_BY_NAME.has('RunScript'));
  assert.ok(TOOL_BY_NAME.has('ReviewBuild'));
  assert.ok(TOOL_BY_NAME.has('SendToSubagent'));
  assert.ok(TOOL_BY_NAME.has('AcceptBuild'));
  assert.ok(TOOL_BY_NAME.has('MarkReusable'));
  assert.ok(!TOOL_BY_NAME.has('ReworkDesign'));
});

test('工具文案总量 ≤ 15000 字符（含 RunScript 标准库参考）', () => {
  let total = 0;
  for (const tool of CATALOG) {
    total += tool.description.length;
    for (const param of Object.values(tool.params ?? {})) total += param.description?.length ?? 0;
  }
  assert.ok(total <= 15000, `工具文案 ${total} 字符，超过 15000`);
});

test('ReviewBuild 文案与 preview 参数约束一致', () => {
  const tool = TOOL_BY_NAME.get('ReviewBuild');
  assert.ok(tool != null);
  for (const token of ['preview 子命令', '--json', '--manifest', '蓝图目录', '.png']) {
    assert.ok(tool.description.includes(token), `ReviewBuild 说明缺少约束 ${token}`);
  }
  assert.equal(tool.description.includes('任意 preview 参数'), false, 'ReviewBuild 说明不再声称任意参数');
});

test('工具说明全部来自 src/prompts.ts（RunScript 的动作参考由 catalog 声明与 prompts 文案生成）', () => {
  for (const tool of CATALOG) {
    if (tool.name === 'RunScript') {
      assert.ok(
        tool.description.startsWith(TOOL_TEXT.RunScript!.description.split('{{SCRIPT_ACTIONS}}')[0]!.trimEnd()),
      );
      assert.ok(!tool.description.includes('{{SCRIPT_ACTIONS}}'), '占位符必须被生成的动作参考替换');
      assert.ok(tool.description.includes('## 动作函数'));
      for (const action of CATALOG.filter((item) => item.action && item.name !== 'RunScript')) {
        assert.ok(tool.description.includes(`await ${action.name}`), `RunScript 标准库参考缺少动作 ${action.name}`);
        for (const param of Object.keys(action.params ?? {})) {
          if (param === 'descriptions') continue;
          assert.ok(tool.description.includes(`\`${param}\``), `RunScript 标准库参考缺少 ${action.name}.${param}`);
        }
      }
      continue;
    }
    assert.equal(tool.description, TOOL_TEXT[tool.name]?.description, `${tool.name} 的说明不在 prompts.ts`);
  }
});

test('身体原语与大脑工具分得开', () => {
  const bodyTools = CATALOG.filter((tool) => tool.action);
  assert.equal(bodyTools.length, 20);
  const localTools = CATALOG.filter((tool) => !tool.action);
  assert.equal(localTools.length, 11);
  // 占身体的动作与本地查询分得开。
  assert.equal(TOOL_BY_NAME.get('inventory')?.action, true);
  assert.equal(TOOL_BY_NAME.get('mineBlock')?.action, true);
  assert.equal(TOOL_BY_NAME.get('moveItem')?.action, true);
  assert.equal(TOOL_BY_NAME.get('inspectItem')?.action, true);
  assert.equal(TOOL_BY_NAME.get('BuildAt')?.action, true);
  assert.equal(TOOL_BY_NAME.get('DesignBuild')?.action, false);
  assert.equal(TOOL_BY_NAME.get('ListBlueprints')?.action, false);
  assert.equal(TOOL_BY_NAME.get('MarkReusable')?.action, false);
});

test('ListBlueprints 过滤参数与 MarkReusable 声明符合契约', () => {
  const list = TOOL_BY_NAME.get('ListBlueprints');
  assert.ok(list != null);
  assert.deepEqual(
    Object.keys(list.params ?? {}).sort(),
    ['descriptions', 'query', 'reusable', 'tag'],
    'ListBlueprints 参数应为 query/tag/reusable + descriptions',
  );
  assert.equal(list.params?.query?.type, 'string');
  assert.equal(list.params?.query?.optional, true);
  assert.equal(list.params?.tag?.type, 'string');
  assert.equal(list.params?.tag?.optional, true);
  assert.equal(list.params?.reusable?.type, 'boolean');
  assert.equal(list.params?.reusable?.optional, true);
  for (const token of ['sessionId', 'blueprintId', 'brief', 'tags', 'reusable', 'tag']) {
    assert.ok(JSON.stringify(list.params).includes(token), `ListBlueprints 文案应说明 ${token} 过滤`);
  }

  const mark = TOOL_BY_NAME.get('MarkReusable');
  assert.ok(mark != null);
  assert.equal(mark.action, false, 'MarkReusable 是本地工具，不占身体');
  assert.deepEqual(Object.keys(mark.params ?? {}).sort(), ['blueprint', 'descriptions', 'reusable']);
  assert.equal(mark.params?.blueprint?.type, 'string');
  assert.equal(mark.params?.blueprint?.optional, undefined, 'blueprint 必填');
  assert.equal(mark.params?.reusable?.type, 'boolean');
  assert.equal(mark.params?.reusable?.optional, true);
  assert.equal(mark.params?.reusable?.default, true, 'reusable 默认 true');

  const defaulted = checkArgs(mark, { blueprint: 'tower-1', descriptions: '声明可复用' });
  assert.equal(defaulted.ok, true);
  assert.equal(defaulted.ok === true ? defaulted.args.reusable : undefined, true, '缺省填 true');
  const cancelled = checkArgs(mark, { blueprint: 'tower-1', reusable: false, descriptions: '取消可复用' });
  assert.equal(cancelled.ok, true);
  assert.equal(cancelled.ok === true ? cancelled.args.reusable : undefined, false);
  const missing = checkArgs(mark, { descriptions: '声明可复用' });
  assert.equal(missing.ok, false, '缺 blueprint 必须拒绝');
});

test('prompts 与 catalog 的参数集合完全一致（文案承诺的参数，schema 必须放行）', () => {
  for (const tool of CATALOG) {
    const textKeys = Object.keys(TOOL_TEXT[tool.name]?.params ?? {}).sort();
    const catalogKeys = Object.keys(tool.params ?? {})
      .filter((key) => key !== 'descriptions')
      .sort();
    assert.deepEqual(
      textKeys,
      catalogKeys,
      `${tool.name} 参数漂移：文案 ${textKeys.join(',')} ≠ schema ${catalogKeys.join(',')}`,
    );
  }
});

test('槽位/物品物理工具的参数契约：只有槽位地址形态，旧按名参数已删除', () => {
  const paramSets: ReadonlyArray<readonly [string, readonly string[]]> = [
    ['inventory', ['count', 'descriptions', 'op', 'slot']],
    ['container', ['coords', 'descriptions', 'op']],
    ['furnace', ['coords', 'descriptions', 'fuel', 'input', 'op', 'to']],
    ['moveItem', ['coords', 'count', 'descriptions', 'from', 'op', 'to']],
    ['inspectItem', ['coords', 'descriptions', 'slot']],
  ];
  for (const [name, expected] of paramSets) {
    const tool = TOOL_BY_NAME.get(name);
    assert.ok(tool != null, `${name} 不存在`);
    assert.deepEqual(
      Object.keys(tool.params ?? {}).sort(),
      [...expected].sort(),
      `${name} 参数集合漂移：期望 ${expected.join(',')}，实际 ${Object.keys(tool.params ?? {}).join(',')}`,
    );
  }
  // placeBlock/placeHere：slot 是必填的字符串槽位地址。
  for (const name of ['placeBlock', 'placeHere']) {
    const slot = TOOL_BY_NAME.get(name)?.params?.slot;
    assert.ok(slot != null, `${name} 缺 slot 参数`);
    assert.equal(slot.type, 'string');
    assert.equal(slot.optional, undefined, `${name} 的 slot 必须必填`);
  }
});

test('checkArgs 拒绝旧按名参数：container 的 items/type、furnace 的 items/slot', () => {
  const rejects = (name: string, args: Record<string, unknown>, oldParams: readonly string[]): void => {
    const tool = TOOL_BY_NAME.get(name);
    assert.ok(tool != null);
    const result = checkArgs(tool, args);
    assert.equal(result.ok, false, `${name} 应拒绝 ${oldParams.join('/')}`);
    const issues = result.ok === false ? result.issues : [];
    for (const key of oldParams) {
      assert.ok(
        issues.some((issue) => issue.path === key && issue.message === '没有这个参数'),
        `${name} 没有拒绝旧参数 ${key}`,
      );
    }
  };
  rejects('container', { op: 'loot', items: 'iron_ingot:5', type: 'minecraft:chest', descriptions: '测试' }, [
    'items',
    'type',
  ]);
  rejects('furnace', { op: 'smelt', items: 'coal:1', slot: 'fuel', descriptions: '测试' }, ['items', 'slot']);
});

test('槽位/物品物理工具全部占身体：action 必为 true', () => {
  for (const name of ['moveItem', 'inventory', 'container', 'furnace', 'placeBlock', 'placeHere', 'inspectItem']) {
    assert.equal(TOOL_BY_NAME.get(name)?.action, true, `${name} 必须 action: true`);
  }
});

test('inventory 回归：item 参数已删除，slot 为必填的字符串槽位地址', () => {
  const inventory = TOOL_BY_NAME.get('inventory');
  assert.ok(inventory != null);
  // 按名调用：item 不再是参数，且缺必填 slot——schema 必须拒绝。
  const byName = checkArgs(inventory, { op: 'equip', item: 'diamond_sword', descriptions: '测试' });
  assert.equal(byName.ok, false);
  const issues = byName.ok === false ? byName.issues : [];
  assert.ok(issues.some((issue) => issue.path === 'item' && issue.message === '没有这个参数'));
  assert.ok(issues.some((issue) => issue.path === 'slot' && issue.message === '缺少必填参数'));
  // slot 为字符串地址可通过。
  const bySlot = checkArgs(inventory, { op: 'equip', slot: 'inv:28', descriptions: '测试' });
  assert.ok(bySlot.ok === true, JSON.stringify(bySlot.ok === false ? bySlot.issues : bySlot));
  // 旧的整数槽位号不再被接受。
  const numeric = checkArgs(inventory, { op: 'discard', slot: 28, count: 1, descriptions: '测试' });
  assert.equal(numeric.ok, false);
});

test('每个工具都有必填的 descriptions（解释这次调用干什么）', () => {
  for (const tool of CATALOG) {
    const intent = tool.params?.descriptions;
    assert.ok(intent != null, `${tool.name} 缺少 descriptions 参数`);
    assert.equal(intent.type, 'string');
    assert.equal(intent.optional, undefined, `${tool.name} 的 descriptions 必须必填`);
    assert.ok((intent.description ?? '').length > 0);
  }
});

test('RunScript 超时参数由模型指定且没有上限；次数限制不存在', () => {
  const tool = TOOL_BY_NAME.get('RunScript');
  assert.ok(tool != null);
  assert.deepEqual(Object.keys(tool.params ?? {}).sort(), ['code', 'descriptions', 'timeoutSeconds']);
  const ok = checkArgs(tool, { code: 'return 1;', timeoutSeconds: 100000, descriptions: '长脚本' });
  assert.equal(ok.ok, true, 'timeoutSeconds 不设上限');
  const bad = checkArgs(tool, { code: 'return 1;', timeoutSeconds: 0, descriptions: '长脚本' });
  assert.equal(bad.ok, false, 'timeoutSeconds 必须是正整数');
  const missing = checkArgs(tool, { code: 'return 1;', descriptions: '长脚本' });
  assert.equal(missing.ok, false, 'timeoutSeconds 必填');
});
