/** 蓝图目录与 meta：创建、读取、更新、检索。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  blueprintRoot,
  checkedBlueprintDir,
  createBlueprint,
  describeBlueprint,
  isBlueprintReusable,
  listBlueprints,
  materialsToRecord,
  readBlueprint,
  slugify,
  updateBlueprint,
} from '../src/agent/blueprints.ts';

function freshRoot(): string {
  return join(mkdtempSync(join(tmpdir(), 'tc-blueprints-')), 'blueprints');
}

test('蓝图根目录挂在 bot 目录下', () => {
  assert.equal(blueprintRoot('bots/alice'), join('bots/alice', 'build', 'blueprints'));
});

test('slug 只留 ascii；中文 brief 退回 build', () => {
  assert.equal(slugify('Stone Tower!'), 'stone-tower');
  assert.equal(slugify('  ---  '), 'build');
  assert.equal(slugify('建造一座石塔'), 'build');
  assert.equal(slugify('a'.repeat(60)), 'a'.repeat(60));
});

test('新建蓝图：目录、meta、id 格式都对', () => {
  const root = freshRoot();
  const blueprint = createBlueprint(root, 'small cabin', { mc: '1.21.4' });
  assert.match(blueprint.id, /^small-cabin-[0-9a-f]{4}$/);
  assert.ok(existsSync(join(blueprint.dir, 'meta.json')));
  assert.equal(blueprint.mc, '1.21.4');
  assert.deepEqual(blueprint.size, { x: 0, y: 0, z: 0 });
  assert.equal(blueprint.reusable, false);
  rmSync(join(root, '..'), { recursive: true, force: true });
});

test('读不存在的蓝图返回 null，坏 meta 也返回 null', () => {
  const root = freshRoot();
  assert.equal(readBlueprint(root, 'nope'), null);
  const blueprint = createBlueprint(root, 'x');
  writeFileSync(join(blueprint.dir, 'meta.json'), '{ not json');
  assert.equal(readBlueprint(root, blueprint.id), null);
  rmSync(join(root, '..'), { recursive: true, force: true });
});

test('meta 形状校验：合法 JSON 但缺字段或字段类型错按不可读返回 null', () => {
  const root = freshRoot();
  try {
    const blueprint = createBlueprint(root, 'tower');
    const metaPath = join(blueprint.dir, 'meta.json');
    const valid: Record<string, unknown> = {
      id: blueprint.id,
      brief: 'tower',
      tags: ['tower'],
      reusable: false,
      size: { x: 1, y: 2, z: 3 },
      blocks: 6,
      materials: { stone: 6 },
      mc: '1.21.4',
      createdAt: '2025-01-01T00:00:00.000Z',
      updatedAt: '2025-01-01T00:00:00.000Z',
    };

    writeFileSync(metaPath, JSON.stringify(valid));
    assert.ok(readBlueprint(root, blueprint.id) != null, '完整合法 meta 可读');
    writeFileSync(metaPath, JSON.stringify({ ...valid, mc: null }));
    assert.ok(readBlueprint(root, blueprint.id) != null, 'mc 可为 null');
    writeFileSync(metaPath, JSON.stringify({ ...valid, reusableByMain: true }));
    assert.ok(readBlueprint(root, blueprint.id) != null, 'reusableByMain 可为布尔');

    const { createdAt: _createdAt, ...withoutCreatedAt } = valid;
    const { updatedAt: _updatedAt, ...withoutUpdatedAt } = valid;
    const invalid: Array<[string, unknown]> = [
      ['缺字段', { id: blueprint.id }],
      ['id 不匹配', { ...valid, id: 'other-id' }],
      ['brief 非字符串', { ...valid, brief: 1 }],
      ['tags 非数组', { ...valid, tags: 'tower' }],
      ['tags 元素非字符串', { ...valid, tags: ['tower', 1] }],
      ['reusable 非布尔', { ...valid, reusable: 'false' }],
      ['reusableByMain 非布尔', { ...valid, reusableByMain: 'true' }],
      ['size 缺字段', { ...valid, size: { x: 1, y: 2 } }],
      ['size 字段类型错', { ...valid, size: { x: 1, y: '2', z: 3 } }],
      ['size 非对象', { ...valid, size: [1, 2, 3] }],
      ['blocks 非数字', { ...valid, blocks: '6' }],
      ['materials 非对象', { ...valid, materials: ['stone'] }],
      ['materials 值非数字', { ...valid, materials: { stone: '6' } }],
      ['mc 类型错', { ...valid, mc: 1 }],
      ['createdAt 缺失', withoutCreatedAt],
      ['updatedAt 类型错', { ...valid, updatedAt: 1 }],
    ];
    for (const [name, candidate] of invalid) {
      writeFileSync(metaPath, JSON.stringify(candidate));
      assert.equal(readBlueprint(root, blueprint.id), null, `${name} 应不可读`);
    }
  } finally {
    rmSync(join(root, '..'), { recursive: true, force: true });
  }
});

test('更新 meta：patch 生效，id 不会被覆盖', () => {
  const root = freshRoot();
  const created = createBlueprint(root, 'tower');
  const updated = updateBlueprint(root, created.id, {
    size: { x: 5, y: 9, z: 5 },
    blocks: 120,
    reusable: true,
    tags: ['tower', 'stone'],
  });
  assert.ok(updated != null);
  assert.equal(updated.id, created.id);
  assert.deepEqual(updated.size, { x: 5, y: 9, z: 5 });
  assert.equal(updated.blocks, 120);
  assert.equal(updated.reusable, true);
  assert.equal(updateBlueprint(root, 'missing', { blocks: 1 }), null);
  rmSync(join(root, '..'), { recursive: true, force: true });
});

test('检索：按可复用 / tag / 文本 / 最大尺寸过滤，按创建时间倒序', () => {
  const root = freshRoot();
  const a = createBlueprint(root, 'stone tower');
  updateBlueprint(root, a.id, { size: { x: 8, y: 12, z: 8 }, reusable: true, tags: ['tower'] });
  writeFileSync(join(a.dir, 'plan.schem'), 'A');
  const b = createBlueprint(root, 'window unit');
  updateBlueprint(root, b.id, { size: { x: 3, y: 3, z: 1 }, reusable: true, tags: ['window'] });
  writeFileSync(join(b.dir, 'plan.schem'), 'B');
  const c = createBlueprint(root, 'temporary scaffold');
  updateBlueprint(root, c.id, { size: { x: 2, y: 2, z: 2 } });

  assert.equal(listBlueprints(root).length, 3);
  assert.deepEqual(
    listBlueprints(root, { reusable: true })
      .map((item) => item.id)
      .sort(),
    [a.id, b.id].sort(),
  );
  assert.deepEqual(
    listBlueprints(root, { tag: 'window' }).map((item) => item.id),
    [b.id],
  );
  assert.deepEqual(
    listBlueprints(root, { text: 'tower' }).map((item) => item.id),
    [a.id],
  );
  assert.deepEqual(
    listBlueprints(root, { maxSize: 3 })
      .map((item) => item.id)
      .sort(),
    [b.id, c.id].sort(),
  );
  rmSync(join(root, '..'), { recursive: true, force: true });
});

test('材料条目累计成映射：同名累加，与条目顺序无关', () => {
  const a = materialsToRecord([
    { name: 'stone', count: 2 },
    { name: 'oak_planks', count: 1 },
    { name: 'stone', count: 3 },
  ]);
  const b = materialsToRecord([
    { name: 'oak_planks', count: 1 },
    { name: 'stone', count: 3 },
    { name: 'stone', count: 2 },
  ]);
  assert.deepEqual(a, { stone: 5, oak_planks: 1 });
  assert.deepEqual(b, { stone: 5, oak_planks: 1 });
  assert.deepEqual(materialsToRecord([]), {});
});

test('蓝图 id 只能是蓝图根下的直接子目录名：越界输入返回 null / 读不到', () => {
  const root = freshRoot();
  const blueprint = createBlueprint(root, 'tower');
  assert.equal(checkedBlueprintDir(root, blueprint.id), join(root, blueprint.id));
  for (const bad of ['', '.', '..', '../x', 'a/b', 'a\\b']) {
    assert.equal(checkedBlueprintDir(root, bad), null, `应拒绝 ${JSON.stringify(bad)}`);
  }
  assert.equal(readBlueprint(root, '../escape'), null);
  rmSync(join(root, '..'), { recursive: true, force: true });
});

test('检索 text 不区分大小写匹配 id / brief / tags；tag 精确匹配且条件之间是 AND', () => {
  const root = freshRoot();
  const a = createBlueprint(root, 'Stone Tower');
  updateBlueprint(root, a.id, { tags: ['tower', 'Stone'], reusable: true });
  writeFileSync(join(a.dir, 'plan.schem'), 'A');
  const b = createBlueprint(root, 'wooden cabin');
  updateBlueprint(root, b.id, { tags: ['cabin'], reusable: false });

  assert.deepEqual(
    listBlueprints(root, { text: 'TOWER' }).map((item) => item.id),
    [a.id],
  );
  assert.deepEqual(
    listBlueprints(root, { text: 'STONE' }).map((item) => item.id),
    [a.id],
  );
  assert.deepEqual(
    listBlueprints(root, { text: a.id.slice(0, 5) }).map((item) => item.id),
    [a.id],
  );
  assert.deepEqual(
    listBlueprints(root, { tag: 'Stone' }).map((item) => item.id),
    [a.id],
  );
  assert.deepEqual(
    listBlueprints(root, { tag: 'sto' }).map((item) => item.id),
    [],
    'tag 不做子串匹配',
  );
  assert.deepEqual(
    listBlueprints(root, { tag: 'tower', reusable: false }).map((item) => item.id),
    [],
    '条件之间是与关系',
  );
  rmSync(join(root, '..'), { recursive: true, force: true });
});

test('摘要一行能看出尺寸、格数、tag 与可复用', () => {
  const root = freshRoot();
  const blueprint = createBlueprint(root, 'tower');
  const updated = updateBlueprint(root, blueprint.id, {
    size: { x: 8, y: 12, z: 8 },
    blocks: 320,
    reusable: true,
    tags: ['tower'],
  });
  assert.ok(updated != null);
  writeFileSync(join(blueprint.dir, 'plan.schem'), 'SCHEM');
  const effective = readBlueprint(root, blueprint.id);
  assert.ok(effective != null);
  assert.equal(describeBlueprint(effective), `${blueprint.id} 8x12x8 · 320 格 · tower · 可复用`);
  rmSync(join(root, '..'), { recursive: true, force: true });
});

test('有效可复用：meta true 但缺 plan.schem 不算可复用，补回后恢复', () => {
  const root = freshRoot();
  const blueprint = createBlueprint(root, 'tower');
  const marked = updateBlueprint(root, blueprint.id, {
    size: { x: 8, y: 12, z: 8 },
    blocks: 320,
    reusable: true,
    tags: ['tower'],
  });
  assert.ok(marked != null);
  assert.equal(isBlueprintReusable(marked), false, '缺 plan.schem 时不是有效可复用');
  assert.equal(describeBlueprint(marked), `${blueprint.id} 8x12x8 · 320 格 · tower`);
  assert.deepEqual(
    listBlueprints(root, { reusable: true }).map((item) => item.id),
    [],
  );
  assert.deepEqual(
    listBlueprints(root, { reusable: false }).map((item) => item.id),
    [blueprint.id],
  );

  writeFileSync(join(blueprint.dir, 'plan.schem'), 'SCHEM');
  const restored = readBlueprint(root, blueprint.id);
  assert.ok(restored != null);
  assert.equal(isBlueprintReusable(restored), true);
  assert.equal(describeBlueprint(restored), `${blueprint.id} 8x12x8 · 320 格 · tower · 可复用`);
  assert.deepEqual(
    listBlueprints(root, { reusable: true }).map((item) => item.id),
    [blueprint.id],
  );
  assert.deepEqual(
    listBlueprints(root, { reusable: false }).map((item) => item.id),
    [],
  );

  rmSync(join(blueprint.dir, 'plan.schem'));
  const missingAgain = readBlueprint(root, blueprint.id);
  assert.ok(missingAgain != null);
  assert.equal(isBlueprintReusable(missingAgain), false);
  assert.equal(describeBlueprint(missingAgain), `${blueprint.id} 8x12x8 · 320 格 · tower`);
  rmSync(join(root, '..'), { recursive: true, force: true });
});

test('updateBlueprint：patch 中 undefined 的可选字段从内存与 JSON 中移除', () => {
  const root = freshRoot();
  const blueprint = createBlueprint(root, 'tower');
  const locked = updateBlueprint(root, blueprint.id, { reusable: true, reusableByMain: true });
  assert.equal(locked?.reusableByMain, true);
  assert.match(readFileSync(join(blueprint.dir, 'meta.json'), 'utf8'), /"reusableByMain": true/);

  const unlocked = updateBlueprint(root, blueprint.id, { reusable: false, reusableByMain: undefined });
  assert.ok(unlocked != null);
  assert.equal(unlocked.reusable, false);
  assert.equal('reusableByMain' in unlocked, false, '返回对象里干净移除');
  assert.doesNotMatch(readFileSync(join(blueprint.dir, 'meta.json'), 'utf8'), /reusableByMain/);
  rmSync(join(root, '..'), { recursive: true, force: true });
});
