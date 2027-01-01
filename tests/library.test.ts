/** 可复用组件库：发布/撤回/全量同步/MarkReusable 原子 helper 与主模型蓝图检索。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createArchitecture } from '../src/agent/architect.ts';
import { createBlueprint, readBlueprint, updateBlueprint } from '../src/agent/blueprints.ts';
import { EMPTY_BLUEPRINT_LIST, formatBlueprintList, searchBlueprints } from '../src/agent/blueprint_list.ts';
import type { BlueprintListEntry } from '../src/agent/blueprint_list.ts';
import {
  libraryRoot,
  sanitizeErrorText,
  setBlueprintReusable,
  syncBlueprintLibrary,
  syncLibrary,
} from '../src/agent/library.ts';

function freshRoot(): { base: string; root: string; cleanup: () => void } {
  const base = mkdtempSync(join(tmpdir(), 'tc-library-'));
  return {
    base,
    root: join(base, 'blueprints'),
    cleanup: () => rmSync(base, { recursive: true, force: true }),
  };
}

function addBlueprint(
  root: string,
  brief: string,
  options: {
    reusable?: boolean;
    tags?: string[];
    plan?: string;
    size?: { x: number; y: number; z: number };
    blocks?: number;
  } = {},
) {
  const blueprint = createBlueprint(root, brief, { mc: '1.21.4' });
  const updated = updateBlueprint(root, blueprint.id, {
    ...(options.tags == null ? {} : { tags: options.tags }),
    ...(options.size == null ? {} : { size: options.size }),
    ...(options.blocks == null ? {} : { blocks: options.blocks }),
    ...(options.reusable == null ? {} : { reusable: options.reusable }),
  });
  assert.ok(updated != null);
  if (options.plan != null) writeFileSync(join(blueprint.dir, 'plan.schem'), options.plan);
  return updated;
}

const ids = (entries: readonly BlueprintListEntry[]): string[] =>
  entries.map((entry) => (entry.blueprint == null ? entry.session.blueprintId : entry.blueprint.id)).sort();

test('组件库根目录与蓝图根同级', () => {
  assert.equal(libraryRoot(join('bots', 'alice', 'build', 'blueprints')), join('bots', 'alice', 'build', 'library'));
});

test('发布：可复用蓝图的 schem 字节一致，json 元数据一致；取消后两文件移除', () => {
  const env = freshRoot();
  try {
    const plan = 'FAKE-SCHEM-BYTES-\u0000\u0001\n';
    const blueprint = addBlueprint(env.root, 'stone tower', {
      plan,
      tags: ['tower', 'stone'],
      size: { x: 8, y: 12, z: 8 },
      blocks: 320,
    });
    assert.equal(readBlueprint(env.root, blueprint.id)?.reusable, false);

    const updated = setBlueprintReusable(env.root, blueprint.id, true);
    assert.equal(updated.reusable, true);
    assert.equal(updated.reusableByMain, true, '主模型声明可复用带优先级标记');
    const lib = libraryRoot(env.root);
    const schemPath = join(lib, `${blueprint.id}.schem`);
    const metaPath = join(lib, `${blueprint.id}.json`);
    assert.deepEqual(readFileSync(schemPath), Buffer.from(plan), '库内 schem 与 plan.schem 字节一致');
    const libMeta = JSON.parse(readFileSync(metaPath, 'utf8')) as Record<string, unknown>;
    const persisted = readBlueprint(env.root, blueprint.id);
    assert.ok(persisted != null);
    const { dir: _dir, ...persistedMeta } = persisted;
    assert.deepEqual(libMeta, persistedMeta, '库内 json 与蓝图元数据一致');
    assert.equal(libMeta.reusable, true);
    assert.equal(libMeta.reusableByMain, true);
    assert.equal(libMeta.id, blueprint.id);
    assert.equal(libMeta.brief, 'stone tower');

    const cancelled = setBlueprintReusable(env.root, blueprint.id, false);
    assert.equal(cancelled.reusable, false);
    assert.equal(cancelled.reusableByMain, undefined, '取消可复用移除优先级标记');
    assert.doesNotMatch(readFileSync(join(blueprint.dir, 'meta.json'), 'utf8'), /reusableByMain/);
    assert.equal(existsSync(schemPath), false);
    assert.equal(existsSync(metaPath), false);
  } finally {
    env.cleanup();
  }
});

test('全量同步：构造调度器时历史可复用入仓，取消/垃圾/缺 plan 清理，未知文件保留', () => {
  const env = freshRoot();
  try {
    const reusable = addBlueprint(env.root, 'stone tower', {
      plan: 'SCHEM-A',
      reusable: true,
      tags: ['tower'],
      size: { x: 5, y: 9, z: 5 },
      blocks: 120,
    });
    const missingPlan = addBlueprint(env.root, 'no plan yet', { reusable: true });
    const plain = addBlueprint(env.root, 'plain house', { plan: 'SCHEM-C', reusable: false });

    const lib = libraryRoot(env.root);
    mkdirSync(lib, { recursive: true });
    writeFileSync(join(lib, 'garbage.schem'), 'OLD');
    writeFileSync(join(lib, 'garbage.json'), '{}');
    writeFileSync(join(lib, `${missingPlan.id}.schem`), 'STALE');
    writeFileSync(join(lib, `${missingPlan.id}.json`), '{}');
    writeFileSync(join(lib, `${reusable.id}.schem`), 'STALE-A');
    writeFileSync(join(lib, 'keep.txt'), 'KEEP');

    createArchitecture({
      blueprintsRoot: env.root,
      sessionsRoot: join(env.base, 'sessions'),
      mc: () => '1.21.4',
      createSession: () => {
        throw new Error('构造时不应启动会话');
      },
      onEvent: () => {},
    });

    assert.equal(readFileSync(join(lib, `${reusable.id}.schem`), 'utf8'), 'SCHEM-A');
    const libMeta = JSON.parse(readFileSync(join(lib, `${reusable.id}.json`), 'utf8')) as Record<string, unknown>;
    const persisted = readBlueprint(env.root, reusable.id);
    assert.ok(persisted != null);
    const { dir: _dir, ...persistedMeta } = persisted;
    assert.deepEqual(libMeta, persistedMeta);
    assert.equal(existsSync(join(lib, `${missingPlan.id}.schem`)), false, 'reusable 但缺 plan.schem 不崩并清库条目');
    assert.equal(existsSync(join(lib, `${missingPlan.id}.json`)), false);
    assert.equal(existsSync(join(lib, `${plain.id}.schem`)), false);
    assert.equal(existsSync(join(lib, 'garbage.schem')), false);
    assert.equal(existsSync(join(lib, 'garbage.json')), false);
    assert.equal(readFileSync(join(lib, 'keep.txt'), 'utf8'), 'KEEP', '未知扩展名文件不动');

    const summary = syncLibrary(env.root);
    assert.deepEqual(summary.published, [reusable.id]);
    assert.deepEqual(summary.removed, []);
    assert.deepEqual(summary.errors, []);
    assert.equal(syncBlueprintLibrary(env.root, reusable.id), 'published');
    assert.equal(syncBlueprintLibrary(env.root, plain.id), 'removed');
  } finally {
    env.cleanup();
  }
});

test('MarkReusable helper：不存在/越界/缺 plan.schem 拒绝；成功后可检索且库存在；取消移除', () => {
  const env = freshRoot();
  try {
    assert.throws(() => setBlueprintReusable(env.root, 'missing', true), /没有这个蓝图/);
    assert.throws(() => setBlueprintReusable(env.root, '../escape', true), /越界/);

    const blueprint = addBlueprint(env.root, 'tower', { tags: ['tower'] });
    assert.throws(() => setBlueprintReusable(env.root, blueprint.id, true), /plan\.schem/);
    assert.equal(readBlueprint(env.root, blueprint.id)?.reusable, false, '缺少 plan.schem 时 meta 不变');
    assert.equal(existsSync(join(libraryRoot(env.root), `${blueprint.id}.schem`)), false);

    writeFileSync(join(blueprint.dir, 'plan.schem'), 'SCHEM');
    const updated = setBlueprintReusable(env.root, blueprint.id, true);
    assert.equal(updated.reusable, true);
    assert.equal(updated.reusableByMain, true, '主模型声明可复用带优先级标记');
    assert.equal(readBlueprint(env.root, blueprint.id)?.reusable, true);
    assert.deepEqual(ids(searchBlueprints(env.root, { reusable: true })), [blueprint.id]);
    assert.equal(existsSync(join(libraryRoot(env.root), `${blueprint.id}.schem`)), true);
    assert.equal(existsSync(join(libraryRoot(env.root), `${blueprint.id}.json`)), true);

    setBlueprintReusable(env.root, blueprint.id, false);
    assert.equal(readBlueprint(env.root, blueprint.id)?.reusable, false);
    assert.deepEqual(ids(searchBlueprints(env.root, { reusable: true })), []);
    assert.equal(existsSync(join(libraryRoot(env.root), `${blueprint.id}.schem`)), false);
    assert.equal(existsSync(join(libraryRoot(env.root), `${blueprint.id}.json`)), false);
  } finally {
    env.cleanup();
  }
});

test('MarkReusable helper：库写入失败时回滚 meta', () => {
  const env = freshRoot();
  try {
    const blueprint = addBlueprint(env.root, 'tower', { plan: 'SCHEM' });
    const before = readBlueprint(env.root, blueprint.id);
    assert.ok(before != null);
    // 用同名文件堵住组件库目录路径，让同步必然失败。
    writeFileSync(join(env.base, 'library'), 'BLOCK');
    let thrown: unknown;
    try {
      setBlueprintReusable(env.root, blueprint.id, true);
    } catch (error: unknown) {
      thrown = error;
    }
    assert.ok(thrown instanceof Error);
    assert.match(thrown.message, /组件库目录不可用/);
    assert.match(thrown.message, /build\/library/);
    assert.ok(!thrown.message.includes(env.base), '错误文本不含宿主绝对路径');
    const after = readBlueprint(env.root, blueprint.id);
    assert.equal(after?.reusable, false, '失败后 meta 回滚');
    assert.equal(after?.reusableByMain, undefined, '失败后不留下优先级标记');
    assert.equal(after?.updatedAt, before.updatedAt, '回滚恢复原 updatedAt');
  } finally {
    env.cleanup();
  }
});

test('主模型蓝图检索：query 匹配 sessionId/id/brief/tags，tag 精确，reusable 过滤，空结果提示', () => {
  const env = freshRoot();
  try {
    const longBrief = `stone tower ${'很长的细节描述'.repeat(60)}`;
    const a = addBlueprint(env.root, longBrief, {
      plan: 'A',
      reusable: true,
      tags: ['tower', 'stone', 'medieval'],
      size: { x: 8, y: 12, z: 8 },
      blocks: 320,
    });
    const b = addBlueprint(env.root, 'window unit', {
      plan: 'B',
      reusable: true,
      tags: ['window'],
      size: { x: 3, y: 3, z: 1 },
      blocks: 20,
    });
    const c = addBlueprint(env.root, 'temporary scaffold', { plan: 'C', reusable: false, tags: ['tower'] });
    const sessions = [
      { sessionId: 'session-aaa', blueprintId: a.id, state: 'awaiting_review', revision: 2 },
      { sessionId: 'session-ccc', blueprintId: c.id, state: 'running', revision: 1 },
    ];

    assert.deepEqual(ids(searchBlueprints(env.root, {}, sessions)), [a.id, b.id, c.id].sort());
    assert.deepEqual(ids(searchBlueprints(env.root, { query: 'WINDOW' }, sessions)), [b.id]);
    assert.deepEqual(ids(searchBlueprints(env.root, { query: 'MEDIEVAL' }, sessions)), [a.id], 'query 匹配 tags');
    assert.deepEqual(ids(searchBlueprints(env.root, { query: 'scaffold' }, sessions)), [c.id], 'query 匹配 brief');
    assert.deepEqual(ids(searchBlueprints(env.root, { query: a.id.slice(0, 5) }, sessions)), [a.id], 'query 匹配 id');
    assert.deepEqual(
      ids(searchBlueprints(env.root, { query: 'SESSION-AAA' }, sessions)),
      [a.id],
      'query 匹配 sessionId',
    );
    assert.deepEqual(ids(searchBlueprints(env.root, { tag: 'tower' }, sessions)), [a.id, c.id].sort());
    assert.deepEqual(ids(searchBlueprints(env.root, { tag: 'tow' }, sessions)), [], 'tag 精确匹配');
    assert.deepEqual(ids(searchBlueprints(env.root, { reusable: true }, sessions)), [a.id, b.id].sort());
    assert.deepEqual(ids(searchBlueprints(env.root, { reusable: false }, sessions)), [c.id]);
    assert.deepEqual(
      ids(searchBlueprints(env.root, { query: 'session-aaa', tag: 'tower', reusable: true }, sessions)),
      [a.id],
    );
    assert.deepEqual(searchBlueprints(env.root, { query: 'nothing-matches' }, sessions), []);
    assert.equal(formatBlueprintList([]), EMPTY_BLUEPRINT_LIST);

    const formattedA = formatBlueprintList(searchBlueprints(env.root, { query: 'MEDIEVAL' }, sessions));
    assert.equal(
      formattedA,
      `session-aaa ${a.id} 8x12x8 · 320 格 · tower,stone,medieval · 可复用 revision 2 awaiting_review | brief：${longBrief}`,
    );
    assert.ok(formattedA.includes(longBrief), 'brief 完整不截断');
    const formattedB = formatBlueprintList(searchBlueprints(env.root, { query: 'WINDOW' }, sessions));
    assert.equal(formattedB, `- ${b.id} 3x3x1 · 20 格 · window · 可复用 | brief：window unit`);
    const formattedC = formatBlueprintList(searchBlueprints(env.root, { query: 'scaffold' }, sessions));
    assert.equal(
      formattedC,
      `session-ccc ${c.id} 未编译 · 0 格 · tower revision 1 running | brief：temporary scaffold`,
    );
  } finally {
    env.cleanup();
  }
});

test('全量同步不抛异常：库目录不可用时记 errors，构造调度器继续并逐条上报', () => {
  const env = freshRoot();
  try {
    const blueprint = addBlueprint(env.root, 'stone tower', { plan: 'SCHEM', reusable: true });
    writeFileSync(join(env.base, 'library'), 'BLOCK');
    const summary = syncLibrary(env.root);
    assert.equal(summary.errors.length, 1);
    assert.deepEqual(summary.published, []);
    assert.match(summary.errors[0].message, /组件库目录不可用/);
    assert.match(summary.errors[0].message, /build\/library/);
    assert.ok(!summary.errors[0].message.includes(env.base), '同步错误不含宿主绝对路径');

    const reported: string[] = [];
    const architecture = createArchitecture({
      blueprintsRoot: env.root,
      sessionsRoot: join(env.base, 'sessions'),
      mc: () => '1.21.4',
      createSession: () => {
        throw new Error('构造时不应启动会话');
      },
      onEvent: () => {},
      onLibraryError: (message) => reported.push(message),
    });
    assert.deepEqual(reported.length, 1, '构造时逐条上报组件库同步错误');
    assert.ok(!reported[0].includes(env.base));
    assert.deepEqual(architecture.list(), [], '库不可用仍能构造并查询调度器');

    rmSync(join(env.base, 'library'), { force: true });
    const fixed = syncLibrary(env.root);
    assert.deepEqual(fixed.errors, []);
    assert.deepEqual(fixed.published, [blueprint.id]);
    assert.equal(existsSync(join(libraryRoot(env.root), `${blueprint.id}.schem`)), true);
  } finally {
    env.cleanup();
  }
});

test('全量同步：蓝图目录存在但 meta 不可读时保留库条目并记错误', () => {
  const env = freshRoot();
  try {
    const good = addBlueprint(env.root, 'good tower', { plan: 'GOOD', reusable: true });
    const broken = addBlueprint(env.root, 'broken tower', { plan: 'BROKEN', reusable: true });
    const first = syncLibrary(env.root);
    assert.deepEqual(first.errors, []);
    const lib = libraryRoot(env.root);
    assert.equal(existsSync(join(lib, `${broken.id}.schem`)), true);

    writeFileSync(join(broken.dir, 'meta.json'), '{ broken json');
    const summary = syncLibrary(env.root);
    assert.equal(summary.errors.length, 1);
    assert.equal(summary.errors[0].id, broken.id);
    assert.match(summary.errors[0].message, /元数据不可读，跳过组件库同步/);
    assert.equal(existsSync(join(lib, `${broken.id}.schem`)), true, 'meta 不可读不误删库条目');
    assert.equal(existsSync(join(lib, `${broken.id}.json`)), true);
    assert.deepEqual(summary.published, [good.id]);

    assert.throws(() => syncBlueprintLibrary(env.root, broken.id), /元数据不可读/);
    assert.equal(existsSync(join(lib, `${broken.id}.schem`)), true, '单条同步也不撤回不可读条目');
  } finally {
    env.cleanup();
  }
});

test('全量同步与检索：合法 JSON 但形状不对的 meta 按不可读处理，修复后恢复', () => {
  const env = freshRoot();
  try {
    const good = addBlueprint(env.root, 'good tower', { plan: 'GOOD', reusable: true });
    const bad = addBlueprint(env.root, 'bad tower', {
      plan: 'BAD',
      reusable: true,
      tags: ['bad'],
      size: { x: 2, y: 3, z: 4 },
      blocks: 24,
    });
    assert.deepEqual(syncLibrary(env.root).published.sort(), [good.id, bad.id].sort());
    const lib = libraryRoot(env.root);
    const badSchem = join(lib, `${bad.id}.schem`);
    const badMeta = join(lib, `${bad.id}.json`);
    const originalMetaRaw = readFileSync(join(bad.dir, 'meta.json'), 'utf8');
    const originalMeta = JSON.parse(originalMetaRaw) as Record<string, unknown>;
    const sessions = [
      { sessionId: 'session-bad', blueprintId: bad.id, state: 'awaiting_review', revision: 2, brief: '坏塔' },
      { sessionId: 'session-good', blueprintId: good.id, state: 'accepted', revision: 1 },
    ];
    const malformedCases: Array<[string, Record<string, unknown>]> = [
      ['缺字段', { id: bad.id }],
      ['tags 非数组', { ...originalMeta, tags: 'bad' }],
      ['size 缺字段', { ...originalMeta, size: { x: 2, y: 3 } }],
      ['reusable 非布尔', { ...originalMeta, reusable: 'true' }],
    ];
    for (const [name, candidate] of malformedCases) {
      writeFileSync(join(bad.dir, 'meta.json'), JSON.stringify(candidate));
      assert.equal(readBlueprint(env.root, bad.id), null, `${name} 应不可读`);

      const summary = syncLibrary(env.root);
      assert.deepEqual(summary.published, [good.id], `${name} 时只发布正常蓝图`);
      assert.equal(summary.errors.length, 1, `${name} 时记一条不可读错误`);
      assert.equal(summary.errors[0].id, bad.id);
      assert.match(summary.errors[0].message, /元数据不可读，跳过组件库同步/);
      assert.equal(existsSync(badSchem), true, `${name} 时不删已有库 schem`);
      assert.equal(existsSync(badMeta), true, `${name} 时不删已有库 json`);
      assert.equal(readFileSync(badSchem, 'utf8'), 'BAD');
      assert.throws(() => syncBlueprintLibrary(env.root, bad.id), /元数据不可读/);

      const entries = searchBlueprints(env.root, {}, sessions);
      const orphan = entries.find(
        (entry): entry is Extract<BlueprintListEntry, { blueprint: null }> =>
          entry.blueprint == null && entry.session.blueprintId === bad.id,
      );
      assert.ok(orphan != null, `${name} 时会话作为孤立行显示且不崩溃`);
      assert.equal(orphan.session.sessionId, 'session-bad');
      assert.equal(
        formatBlueprintList([orphan]),
        `session-bad ${bad.id} 未编译 revision 2 awaiting_review | brief：坏塔`,
      );
    }

    writeFileSync(join(bad.dir, 'meta.json'), originalMetaRaw);
    assert.ok(readBlueprint(env.root, bad.id) != null);
    const restored = syncLibrary(env.root);
    assert.deepEqual(restored.errors, []);
    assert.deepEqual(restored.published.sort(), [good.id, bad.id].sort());
    assert.deepEqual(JSON.parse(readFileSync(badMeta, 'utf8')), originalMeta);
    const restoredEntries = searchBlueprints(env.root, {}, sessions);
    const restoredBad = restoredEntries.find((entry) => entry.blueprint?.id === bad.id);
    assert.ok(restoredBad?.blueprint != null, '修复 meta 后恢复正常蓝图行');
    assert.deepEqual(restoredBad.blueprint.tags, ['bad']);
    assert.match(formatBlueprintList(restoredEntries), new RegExp(`session-bad ${bad.id} .*可复用`));
  } finally {
    env.cleanup();
  }
});

test('全量同步：清理本机制残留的 .tmp 文件，保留 note.txt 等未知文件', () => {
  const env = freshRoot();
  try {
    const lib = libraryRoot(env.root);
    mkdirSync(lib, { recursive: true });
    writeFileSync(join(lib, '.tower-1234.schem.tmp'), 'STALE');
    writeFileSync(join(lib, '.tower-1234.abcd.json.tmp'), 'STALE');
    writeFileSync(join(lib, 'note.txt'), 'KEEP');
    const summary = syncLibrary(env.root);
    assert.deepEqual(summary.errors, []);
    assert.equal(existsSync(join(lib, '.tower-1234.schem.tmp')), false);
    assert.equal(existsSync(join(lib, '.tower-1234.abcd.json.tmp')), false);
    assert.equal(readFileSync(join(lib, 'note.txt'), 'utf8'), 'KEEP');
  } finally {
    env.cleanup();
  }
});

test('发布双文件一致性：第二个 rename 失败时清掉已替换的 schem，障碍移除后可再次发布', () => {
  const env = freshRoot();
  try {
    const blueprint = addBlueprint(env.root, 'tower', { plan: 'NEW-SCHEM' });
    const meta = updateBlueprint(env.root, blueprint.id, { reusable: true });
    assert.ok(meta != null);
    const lib = libraryRoot(env.root);
    mkdirSync(lib, { recursive: true });
    const schemPath = join(lib, `${blueprint.id}.schem`);
    const metaPath = join(lib, `${blueprint.id}.json`);
    mkdirSync(metaPath);

    let thrown: unknown;
    try {
      syncBlueprintLibrary(env.root, blueprint.id);
    } catch (error: unknown) {
      thrown = error;
    }
    assert.ok(thrown instanceof Error);
    assert.match(thrown.message, /同步到组件库失败/);
    assert.ok(!thrown.message.includes(env.base), '错误文本不含宿主绝对路径');
    assert.equal(existsSync(schemPath), false, '不留下已替换的新 schem');
    assert.deepEqual(
      readdirSync(lib).filter((name) => name.endsWith('.tmp')),
      [],
      '不残留临时文件',
    );

    rmSync(metaPath, { recursive: true, force: true });
    assert.equal(syncBlueprintLibrary(env.root, blueprint.id), 'published');
    assert.equal(readFileSync(schemPath, 'utf8'), 'NEW-SCHEM');
    assert.equal((JSON.parse(readFileSync(metaPath, 'utf8')) as { reusable: boolean }).reusable, true);
  } finally {
    env.cleanup();
  }
});

test('sanitizeErrorText：替换宿主绝对路径为语义位置', () => {
  const env = freshRoot();
  try {
    const id = 'tower-1234';
    const text = `失败 ${libraryRoot(env.root)}/.${id}.x.schem.tmp 与 ${env.root}/${id}/meta.json，蓝图根 ${env.root}，其它 /tmp/host/secret.txt`;
    const clean = sanitizeErrorText(text, env.root);
    assert.match(clean, /build\/library/);
    assert.match(clean, new RegExp(`蓝图 ${id}/meta\\.json`));
    assert.match(clean, /build\/blueprints/);
    assert.match(clean, /\[路径\]/);
    assert.ok(!clean.includes(env.base));
    assert.ok(!clean.includes('/tmp/'));
  } finally {
    env.cleanup();
  }
});

test('sanitizeErrorText：引号内带空格的宿主绝对路径整体替换，不误伤正常文本', () => {
  const env = freshRoot();
  try {
    const text =
      `open '/tmp/My Temp/sessions/x.tmp' 失败；` +
      `open "/tmp/My Temp/other dir/y.json"；` +
      `rename '/tmp/host/data/plain.txt' -> '/tmp/host/out.txt'；` +
      `普通句子 and/or 与 1/2 保持不变`;
    const clean = sanitizeErrorText(text, env.root);
    assert.ok(!clean.includes('/tmp/My Temp'), '不残留带空格宿主路径');
    assert.ok(!clean.includes('Temp/sessions'));
    assert.ok(!clean.includes('/tmp/'), '不残留其它宿主绝对路径');
    assert.match(clean, /open '\[路径\]' 失败/);
    assert.match(clean, /open "\[路径\]"/);
    assert.match(clean, /rename '\[路径\]' -> '\[路径\]'/);
    assert.match(clean, /普通句子 and\/or 与 1\/2 保持不变/);
  } finally {
    env.cleanup();
  }
});

test('sanitizeErrorText：蓝图/组件库根含空格时也替换为语义位置', () => {
  const base = mkdtempSync(join(tmpdir(), 'tc-lib space-'));
  const root = join(base, 'blueprints');
  try {
    const lib = libraryRoot(root);
    const text = `open '${root}/tower-1234/meta.json' 与 '${lib}/tower-1234.schem' 及 '${base}/sessions/x.tmp'`;
    const clean = sanitizeErrorText(text, root);
    assert.match(clean, /蓝图 tower-1234\/meta\.json/);
    assert.match(clean, /'build\/library\/tower-1234\.schem'/);
    assert.match(clean, /'\[路径\]'/);
    assert.ok(!clean.includes(base), '不残留含空格宿主目录');
    assert.ok(!clean.includes('/tmp/'));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('含空格宿主目录的库同步失败：错误文本不残留宿主路径片段且保留语义', () => {
  const base = mkdtempSync(join(tmpdir(), 'tc-lib space-'));
  const root = join(base, 'blueprints');
  try {
    const blueprint = addBlueprint(root, 'tower', { plan: 'SCHEM', reusable: true });
    const lib = libraryRoot(root);
    mkdirSync(lib, { recursive: true });
    mkdirSync(join(lib, `${blueprint.id}.json`));

    let thrown: unknown;
    try {
      syncBlueprintLibrary(root, blueprint.id);
    } catch (error: unknown) {
      thrown = error;
    }
    assert.ok(thrown instanceof Error);
    assert.match(thrown.message, /同步到组件库失败/);
    assert.match(thrown.message, /build\/library/);
    const suffix = base.split('/').at(-1)!.split(' ').at(-1)!;
    assert.ok(!thrown.message.includes(base), '错误文本不含完整宿主目录');
    assert.ok(!thrown.message.includes(suffix), '错误文本不残留空格后的路径片段');
    assert.ok(!thrown.message.includes('/tmp/'));

    rmSync(join(lib, `${blueprint.id}.json`), { recursive: true, force: true });
    assert.equal(syncBlueprintLibrary(root, blueprint.id), 'published');
    assert.equal(existsSync(join(lib, `${blueprint.id}.schem`)), true);
    assert.equal(existsSync(join(lib, `${blueprint.id}.json`)), true);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('有效可复用语义：meta true 但缺 plan.schem 不标可复用、不命中 reusable:true，恢复后恢复', () => {
  const env = freshRoot();
  try {
    const blueprint = addBlueprint(env.root, 'tower', {
      plan: 'SCHEM',
      reusable: true,
      tags: ['tower'],
      size: { x: 1, y: 2, z: 3 },
      blocks: 10,
    });
    const lib = libraryRoot(env.root);
    assert.deepEqual(syncLibrary(env.root).published, [blueprint.id]);
    assert.equal(existsSync(join(lib, `${blueprint.id}.schem`)), true);

    rmSync(join(blueprint.dir, 'plan.schem'));
    assert.deepEqual(ids(searchBlueprints(env.root, { reusable: true })), []);
    assert.deepEqual(ids(searchBlueprints(env.root, { reusable: false })), [blueprint.id]);
    assert.doesNotMatch(formatBlueprintList(searchBlueprints(env.root, {})), /可复用/);
    const cleaned = syncLibrary(env.root);
    assert.deepEqual(cleaned.errors, []);
    assert.equal(existsSync(join(lib, `${blueprint.id}.schem`)), false, '缺 plan.schem 时撤回库条目');

    writeFileSync(join(blueprint.dir, 'plan.schem'), 'SCHEM');
    assert.deepEqual(ids(searchBlueprints(env.root, { reusable: true })), [blueprint.id]);
    assert.match(formatBlueprintList(searchBlueprints(env.root, {})), /可复用/);
    assert.deepEqual(syncLibrary(env.root).published, [blueprint.id]);
  } finally {
    env.cleanup();
  }
});

test('ListBlueprints 孤立会话：蓝图 meta 缺失/损坏仍显示，过滤与 query 语义明确', () => {
  const env = freshRoot();
  try {
    const alive = addBlueprint(env.root, 'alive tower', {
      plan: 'A',
      reusable: true,
      tags: ['tower'],
      size: { x: 1, y: 1, z: 1 },
      blocks: 1,
    });
    const lost = addBlueprint(env.root, 'lost tower', {
      plan: 'L',
      reusable: true,
      tags: ['lost'],
      size: { x: 2, y: 2, z: 2 },
      blocks: 2,
    });
    rmSync(join(lost.dir, 'meta.json'));
    const broken = addBlueprint(env.root, 'broken tower', { plan: 'B', reusable: false, tags: ['broken'] });
    writeFileSync(join(broken.dir, 'meta.json'), '{ broken');
    const sessions = [
      { sessionId: 'session-lost', blueprintId: lost.id, state: 'failed', revision: 3, brief: '失落的塔' },
      { sessionId: 'session-broken', blueprintId: broken.id, state: 'awaiting_review', revision: 1 },
      { sessionId: 'session-alive', blueprintId: alive.id, state: 'accepted', revision: 2, brief: '活着' },
    ];

    const all = searchBlueprints(env.root, {}, sessions);
    assert.deepEqual(ids(all), [alive.id, lost.id, broken.id].sort());
    const lostEntry = all.find(
      (entry): entry is Extract<BlueprintListEntry, { blueprint: null }> =>
        entry.blueprint == null && entry.session.blueprintId === lost.id,
    );
    assert.ok(lostEntry != null);
    assert.equal(lostEntry.session.sessionId, 'session-lost');
    assert.equal(lostEntry.session.blueprintId, lost.id);
    const brokenEntry = all.find(
      (entry): entry is Extract<BlueprintListEntry, { blueprint: null }> =>
        entry.blueprint == null && entry.session.blueprintId === broken.id,
    );
    assert.ok(brokenEntry != null);
    assert.equal(brokenEntry.session.sessionId, 'session-broken');

    const lines = formatBlueprintList(all).split('\n');
    assert.ok(lines.includes(`session-lost ${lost.id} 未编译 revision 3 failed | brief：失落的塔`));
    assert.ok(lines.includes(`session-broken ${broken.id} 未编译 revision 1 awaiting_review`));

    assert.deepEqual(ids(searchBlueprints(env.root, { reusable: true }, sessions)), [alive.id]);
    assert.deepEqual(ids(searchBlueprints(env.root, { reusable: false }, sessions)), [broken.id, lost.id].sort());
    assert.deepEqual(ids(searchBlueprints(env.root, { tag: 'tower' }, sessions)), [alive.id]);
    assert.deepEqual(ids(searchBlueprints(env.root, { query: 'SESSION-LOST' }, sessions)), [lost.id]);
    assert.deepEqual(ids(searchBlueprints(env.root, { query: lost.id.slice(0, 5) }, sessions)), [lost.id]);
    assert.deepEqual(ids(searchBlueprints(env.root, { query: '失落的塔' }, sessions)), [lost.id]);
    assert.deepEqual(ids(searchBlueprints(env.root, { query: 'nothing' }, sessions)), []);

    const only = searchBlueprints(join(env.base, 'empty-blueprints'), {}, [
      { sessionId: 'session-only', blueprintId: 'ghost-1234', state: 'cancelled', revision: 1 },
    ]);
    assert.deepEqual(ids(only), ['ghost-1234']);
    assert.equal(formatBlueprintList(only), 'session-only ghost-1234 未编译 revision 1 cancelled');
  } finally {
    env.cleanup();
  }
});

test('全量同步：单条目发布失败记错误并继续其它条目', () => {
  const env = freshRoot();
  try {
    const good = addBlueprint(env.root, 'good', { plan: 'GOOD', reusable: true });
    const bad = addBlueprint(env.root, 'bad', { plan: 'BAD', reusable: true });
    const lib = libraryRoot(env.root);
    mkdirSync(lib, { recursive: true });
    mkdirSync(join(lib, `${bad.id}.json`));
    const summary = syncLibrary(env.root);
    assert.deepEqual(summary.published, [good.id]);
    assert.equal(summary.errors.length, 1);
    assert.equal(summary.errors[0].id, bad.id);
    assert.match(summary.errors[0].message, /同步到组件库失败/);
    assert.ok(!summary.errors[0].message.includes(env.base));
    assert.equal(existsSync(join(lib, `${good.id}.schem`)), true);
    assert.equal(existsSync(join(lib, `${bad.id}.schem`)), false);
  } finally {
    env.cleanup();
  }
});
