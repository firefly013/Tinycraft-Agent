/** 建筑会话调度：交付、失败、取消、打回、接受与并发。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createArchitecture } from '../src/agent/architect.ts';
import type { BuildDelivery } from '../src/agent/build_sessions.ts';
import type { DesignEvent, DesignInput, DesignSession } from '../src/agent/architect.ts';
import { readBlueprint } from '../src/agent/blueprints.ts';
import { readBuildSession } from '../src/agent/build_sessions.ts';
import { libraryRoot, setBlueprintReusable } from '../src/agent/library.ts';

const OK: BuildDelivery = {
  summary: '一座小塔',
  tags: ['tower', 'stone'],
  reusable: true,
  size: { x: 5, y: 9, z: 5 },
  blocks: 120,
  materials: { stone: 120 },
  revision: 1,
};

function setup(
  sessionFor: (sessionId: string, blueprintId: string) => DesignSession,
  options: {
    onLibraryError?: (message: string) => void;
    prepare?: (paths: { base: string; blueprintsRoot: string; sessionsRoot: string }) => void;
    tmpPrefix?: string;
  } = {},
) {
  const base = mkdtempSync(join(tmpdir(), options.tmpPrefix ?? 'tc-arch-'));
  const blueprintsRoot = join(base, 'blueprints');
  const sessionsRoot = join(base, 'sessions');
  options.prepare?.({ base, blueprintsRoot, sessionsRoot });
  const events: DesignEvent[] = [];
  const architecture = createArchitecture({
    blueprintsRoot,
    sessionsRoot,
    mc: () => '1.21.4',
    createSession: sessionFor,
    onEvent: (event) => events.push(event),
    ...(options.onLibraryError == null ? {} : { onLibraryError: options.onLibraryError }),
  });
  return {
    base,
    blueprintsRoot,
    sessionsRoot,
    events,
    architecture,
    cleanup: () => rmSync(base, { recursive: true, force: true }),
  };
}

function instant(result: BuildDelivery | null): DesignSession {
  return { run: async () => result };
}

test('设计交付：稳定 Session ID、awaiting_review、revision 1、done 事件带 ID', async () => {
  const env = setup(() => instant(OK));
  const task = env.architecture.start('小塔', ['tower']);
  assert.match(task.sessionId, /^session-/);
  assert.equal(task.state, 'running');
  await env.architecture.settle();

  const meta = readBlueprint(env.blueprintsRoot, task.blueprintId);
  assert.ok(meta != null);
  assert.deepEqual(meta.size, { x: 5, y: 9, z: 5 });
  assert.equal(meta.blocks, 120);
  const session = readBuildSession(env.sessionsRoot, task.sessionId);
  assert.equal(session?.state, 'awaiting_review');
  assert.equal(session?.revision, 1);
  assert.equal(session?.lastDelivery?.summary, '一座小塔');
  assert.equal(session?.lastDelivery?.reusable, true);
  assert.equal(env.events.length, 1);
  assert.equal(env.events[0].kind, 'done');
  assert.equal(env.events[0].sessionId, task.sessionId);
  assert.equal(env.events[0].revision, 1);
  const lib = libraryRoot(env.blueprintsRoot);
  assert.ok(existsSync(lib), '构造调度器时会创建组件库目录');
  assert.equal(existsSync(join(lib, `${task.blueprintId}.schem`)), false, '没有 plan.schem 时不给可复用蓝图建库条目');
  assert.equal(existsSync(join(lib, `${task.blueprintId}.json`)), false);
  env.cleanup();
});

test('交付联动组件库：可复用入仓、新版本刷新、取消可复用移出', async () => {
  let deliveries = 0;
  const env = setup(() => ({
    run: async (input: DesignInput) => {
      deliveries += 1;
      writeFileSync(join(input.blueprintDir, 'plan.schem'), `SCHEM-V${deliveries}`);
      if (deliveries === 1) {
        return { ...OK, size: { x: 5, y: 9, z: 5 }, blocks: 120, revision: input.revision, reusable: true };
      }
      if (deliveries === 2) {
        return {
          ...OK,
          size: { x: 6, y: 10, z: 6 },
          blocks: 140,
          tags: ['tower', 'stone', 'v2'],
          revision: input.revision,
          reusable: true,
        };
      }
      return { ...OK, size: { x: 6, y: 10, z: 6 }, blocks: 140, revision: input.revision, reusable: false };
    },
  }));
  const first = env.architecture.start('小塔', ['tower']);
  await env.architecture.settle();
  const lib = libraryRoot(env.blueprintsRoot);
  const schemPath = join(lib, `${first.blueprintId}.schem`);
  const metaPath = join(lib, `${first.blueprintId}.json`);
  assert.equal(readFileSync(schemPath, 'utf8'), 'SCHEM-V1');
  const meta1 = JSON.parse(readFileSync(metaPath, 'utf8')) as { reusable: boolean; size: unknown; blocks: number };
  assert.equal(meta1.reusable, true);
  assert.deepEqual(meta1.size, { x: 5, y: 9, z: 5 });
  assert.equal(meta1.blocks, 120);

  env.architecture.send(first.sessionId, '加高一层');
  await env.architecture.settle();
  assert.equal(readFileSync(schemPath, 'utf8'), 'SCHEM-V2');
  const meta2 = JSON.parse(readFileSync(metaPath, 'utf8')) as {
    reusable: boolean;
    size: unknown;
    blocks: number;
    tags: string[];
  };
  assert.equal(meta2.reusable, true);
  assert.deepEqual(meta2.size, { x: 6, y: 10, z: 6 });
  assert.equal(meta2.blocks, 140);
  assert.deepEqual(meta2.tags, ['tower', 'stone', 'v2']);

  env.architecture.send(first.sessionId, '取消可复用');
  await env.architecture.settle();
  assert.equal(existsSync(schemPath), false, '取消可复用后库条目移除');
  assert.equal(existsSync(metaPath), false);
  assert.equal(readBlueprint(env.blueprintsRoot, first.blueprintId)?.reusable, false);
  env.cleanup();
});

test('交付 reusable=false：不建库条目', async () => {
  const env = setup(() => ({
    run: async (input: DesignInput) => {
      writeFileSync(join(input.blueprintDir, 'plan.schem'), 'SCHEM');
      return { ...OK, reusable: false, revision: input.revision };
    },
  }));
  const task = env.architecture.start('临时棚');
  await env.architecture.settle();
  const lib = libraryRoot(env.blueprintsRoot);
  assert.equal(existsSync(join(lib, `${task.blueprintId}.schem`)), false);
  assert.equal(existsSync(join(lib, `${task.blueprintId}.json`)), false);
  assert.equal(readBlueprint(env.blueprintsRoot, task.blueprintId)?.reusable, false);
  assert.equal(readBuildSession(env.sessionsRoot, task.sessionId)?.lastDelivery?.reusable, false);
  env.cleanup();
});

test('设计失败：状态 failed，事件带原因，不增加 revision', async () => {
  const env = setup(() => instant(null));
  const task = env.architecture.start('小塔');
  await env.architecture.settle();
  const session = readBuildSession(env.sessionsRoot, task.sessionId);
  assert.equal(session?.state, 'failed');
  assert.equal(session?.revision, 0);
  assert.equal(env.events[0].kind, 'failed');
  assert.match(env.events[0].text, /没有通过自检/);
  env.cleanup();
});

test('取消：abort 正在跑的会话，状态 cancelled，不发 done', async () => {
  const env = setup(() => ({
    run: (input: DesignInput) =>
      new Promise<BuildDelivery | null>((_resolve, reject) => {
        input.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      }),
  }));
  const task = env.architecture.start('大教堂');
  assert.equal(env.architecture.cancel(task.sessionId), true);
  await env.architecture.settle();
  assert.equal(readBuildSession(env.sessionsRoot, task.sessionId)?.state, 'cancelled');
  assert.equal(env.events[0].kind, 'cancelled');
  assert.equal(env.architecture.cancel('nope'), false);
  env.cleanup();
});

test('打回：同一 Session ID 重开，revision 递增，意见追加到原会话', async () => {
  const calls: Array<{ sessionId: string; blueprintId: string; message: string; revision: number }> = [];
  const env = setup((sessionId, blueprintId) => ({
    run: async (input: DesignInput) => {
      calls.push({ sessionId, blueprintId, message: input.message, revision: input.revision });
      return { ...OK, summary: `第${input.revision}版`, revision: input.revision };
    },
  }));
  const first = env.architecture.start('旧塔');
  await env.architecture.settle();
  const second = env.architecture.send(first.sessionId, '屋顶换成深色木');
  assert.equal(second.sessionId, first.sessionId);
  assert.equal(second.blueprintId, first.blueprintId);
  assert.equal(second.state, 'running');
  await env.architecture.settle();

  assert.deepEqual(
    calls.map((call) => call.message),
    ['旧塔', '屋顶换成深色木'],
  );
  assert.deepEqual(
    calls.map((call) => call.revision),
    [1, 2],
  );
  assert.ok(calls.every((call) => call.sessionId === first.sessionId && call.blueprintId === first.blueprintId));
  const session = readBuildSession(env.sessionsRoot, first.sessionId);
  assert.equal(session?.state, 'awaiting_review');
  assert.equal(session?.revision, 2);
  assert.equal(session?.lastDelivery?.summary, '第2版');
  env.cleanup();
});

test('运行中打回拒绝；接受只允许 awaiting_review', async () => {
  let release: (() => void) | undefined;
  const env = setup(() => ({
    run: async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return OK;
    },
  }));
  const task = env.architecture.start('塔');
  assert.throws(() => env.architecture.send(task.sessionId, '改'), /正在运行/);
  release?.();
  await env.architecture.settle();
  assert.equal(env.architecture.accept(task.sessionId), true);
  assert.equal(readBuildSession(env.sessionsRoot, task.sessionId)?.state, 'accepted');
  assert.equal(env.architecture.accept(task.sessionId), false);
  assert.throws(() => env.architecture.send(task.sessionId, '再改'), /已接受，不能再打回/);
  env.cleanup();
});

test('打回不存在或不存在的会话：明确报错', () => {
  const env = setup(() => instant(OK));
  assert.throws(() => env.architecture.send('missing', '改'), /没有这个会话/);
  assert.throws(() => env.architecture.accept('missing'), /没有这个会话/);
  env.cleanup();
});

test('并发：两个会话同时跑，各自完成', async () => {
  let active = 0;
  let peak = 0;
  const env = setup(() => ({
    run: async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 20));
      active -= 1;
      return OK;
    },
  }));
  env.architecture.start('塔 A');
  env.architecture.start('塔 B');
  await env.architecture.settle();
  assert.equal(peak, 2);
  assert.deepEqual(
    env.architecture.list().map((task) => task.state),
    ['awaiting_review', 'awaiting_review'],
  );
  env.cleanup();
});

test('构造调度器时组件库同步失败不阻断启动，逐条通过 onLibraryError 上报', () => {
  const errors: string[] = [];
  const env = setup(() => instant(OK), {
    prepare: ({ base }) => {
      writeFileSync(join(base, 'library'), 'BLOCK');
    },
    onLibraryError: (message) => errors.push(message),
  });
  try {
    assert.equal(errors.length, 1);
    assert.match(errors[0], /组件库目录不可用/);
    assert.match(errors[0], /build\/library/);
    assert.ok(!errors[0].includes(env.base), '启动同步错误不含宿主绝对路径');
    assert.deepEqual(env.architecture.list(), []);
  } finally {
    env.cleanup();
  }
});

test('主模型 MarkReusable 优先：子模型交付不得改回 false，取消后交付可重新决定', async () => {
  let deliveryReusable = false;
  let version = 0;
  const env = setup(() => ({
    run: async (input: DesignInput) => {
      version += 1;
      writeFileSync(join(input.blueprintDir, 'plan.schem'), `SCHEM-${version}`);
      return {
        ...OK,
        reusable: deliveryReusable,
        size: { x: version, y: version, z: version },
        blocks: version * 10,
        revision: input.revision,
      };
    },
  }));
  try {
    const lib = libraryRoot(env.blueprintsRoot);
    const task = env.architecture.start('优先级塔', ['tower']);
    const id = task.blueprintId;
    const libSchem = join(lib, `${id}.schem`);
    const libMeta = join(lib, `${id}.json`);
    await env.architecture.settle();
    assert.equal(readBlueprint(env.blueprintsRoot, id)?.reusable, false);
    assert.equal(existsSync(libSchem), false);

    const locked = setBlueprintReusable(env.blueprintsRoot, id, true);
    assert.equal(locked.reusable, true);
    assert.equal(locked.reusableByMain, true);
    assert.equal(readFileSync(libSchem, 'utf8'), 'SCHEM-1');
    assert.equal((JSON.parse(readFileSync(libMeta, 'utf8')) as { reusableByMain?: boolean }).reusableByMain, true);

    deliveryReusable = false;
    env.architecture.send(task.sessionId, '继续但交付不可复用');
    await env.architecture.settle();
    const afterLocked = readBlueprint(env.blueprintsRoot, id);
    assert.equal(afterLocked?.reusable, true, '主模型锁定后子模型交付 false 不得改回');
    assert.equal(afterLocked?.reusableByMain, true);
    assert.equal(readFileSync(libSchem, 'utf8'), 'SCHEM-2', '库条目仍随交付更新');
    const libMeta2 = JSON.parse(readFileSync(libMeta, 'utf8')) as { reusable: boolean; reusableByMain?: boolean };
    assert.equal(libMeta2.reusable, true);
    assert.equal(libMeta2.reusableByMain, true);
    const lockedSession = readBuildSession(env.sessionsRoot, task.sessionId);
    assert.equal(lockedSession?.lastDelivery?.reusable, true, '锁定场景交付摘要记录最终可复用 true');
    assert.equal(lockedSession?.lastDelivery?.revision, 2);
    assert.match(env.events.at(-1)?.text ?? '', /可复用/, '交付事件展示最终可复用状态');

    setBlueprintReusable(env.blueprintsRoot, id, false);
    const cancelled = readBlueprint(env.blueprintsRoot, id);
    assert.equal(cancelled?.reusable, false);
    assert.equal(cancelled?.reusableByMain, undefined);
    assert.equal(existsSync(libSchem), false);
    assert.equal(existsSync(libMeta), false);

    deliveryReusable = true;
    env.architecture.send(task.sessionId, '再声明可复用');
    await env.architecture.settle();
    const again = readBlueprint(env.blueprintsRoot, id);
    assert.equal(again?.reusable, true, '主模型取消后后续交付按 delivery');
    assert.equal(again?.reusableByMain, undefined);
    assert.equal(readFileSync(libSchem, 'utf8'), 'SCHEM-3');
    const libMeta3 = JSON.parse(readFileSync(libMeta, 'utf8')) as { reusableByMain?: boolean };
    assert.equal('reusableByMain' in libMeta3, false);
    assert.equal(readBuildSession(env.sessionsRoot, task.sessionId)?.lastDelivery?.reusable, true);

    deliveryReusable = false;
    env.architecture.send(task.sessionId, '再次取消');
    await env.architecture.settle();
    assert.equal(readBlueprint(env.blueprintsRoot, id)?.reusable, false);
    assert.equal(readBuildSession(env.sessionsRoot, task.sessionId)?.lastDelivery?.reusable, false);
    assert.equal(existsSync(libSchem), false);
  } finally {
    env.cleanup();
  }
});

test('交付同步组件库失败：meta 完整回滚、会话 failed、事件文本不含宿主绝对路径', async () => {
  let version = 0;
  let nextReusable = false;
  const env = setup(() => ({
    run: async (input: DesignInput) => {
      version += 1;
      writeFileSync(join(input.blueprintDir, 'plan.schem'), `SCHEM-V${version}`);
      return {
        ...OK,
        reusable: nextReusable,
        size: { x: version + 4, y: version + 8, z: version + 4 },
        blocks: version * 50,
        tags: [`t${version}`],
        revision: input.revision,
      };
    },
  }));
  try {
    const task = env.architecture.start('回滚塔');
    await env.architecture.settle();
    const before = readBlueprint(env.blueprintsRoot, task.blueprintId);
    assert.ok(before != null);
    assert.equal(before.reusable, false);

    // 用普通文件占住组件库路径，让下一次交付的库同步必然失败。
    const lib = libraryRoot(env.blueprintsRoot);
    rmSync(lib, { recursive: true, force: true });
    writeFileSync(lib, 'BLOCK');
    nextReusable = true;
    env.architecture.send(task.sessionId, '再交付一次');
    await env.architecture.settle();

    const session = readBuildSession(env.sessionsRoot, task.sessionId);
    assert.equal(session?.state, 'failed');
    assert.equal(session?.revision, 1, '失败不增加持久化 revision');
    const after = readBlueprint(env.blueprintsRoot, task.blueprintId);
    assert.deepEqual(after, before, 'meta 完整回滚（含尺寸/格数/reusable/updatedAt）');
    assert.equal(after?.updatedAt, before.updatedAt);
    assert.equal(after?.reusable, false);

    const failedEvent = env.events.at(-1);
    assert.equal(failedEvent?.kind, 'failed');
    assert.match(failedEvent?.text ?? '', /设计失败/);
    assert.match(failedEvent?.text ?? '', /build\/library/);
    assert.ok(!(failedEvent?.text ?? '').includes(env.base), '事件文本不含宿主绝对路径');
    assert.ok(!(failedEvent?.text ?? '').includes('/tmp/'), '事件文本不含 /tmp 绝对路径');
    assert.ok(!(session?.lastError ?? '').includes(env.base), 'lastError 也清理路径');
    assert.ok(!(session?.lastError ?? '').includes('/tmp/'));

    // 移除障碍后，正常交付仍成功入库。
    rmSync(lib, { force: true });
    nextReusable = true;
    env.architecture.send(task.sessionId, '修好后再交付');
    await env.architecture.settle();
    const recovered = readBuildSession(env.sessionsRoot, task.sessionId);
    assert.equal(recovered?.state, 'awaiting_review');
    assert.equal(recovered?.revision, 2);
    assert.equal(readBlueprint(env.blueprintsRoot, task.blueprintId)?.reusable, true);
    const libSchem = join(lib, `${task.blueprintId}.schem`);
    const libMeta = join(lib, `${task.blueprintId}.json`);
    assert.equal(existsSync(libSchem), true);
    assert.equal(existsSync(libMeta), true);
    assert.equal(readFileSync(libSchem, 'utf8'), 'SCHEM-V3');
  } finally {
    env.cleanup();
  }
});

test('交付失败事件：含空格的宿主路径整体清理，不残留路径片段', async () => {
  let version = 0;
  const env = setup(
    () => ({
      run: async (input: DesignInput) => {
        version += 1;
        writeFileSync(join(input.blueprintDir, 'plan.schem'), `SCHEM-V${version}`);
        return { ...OK, reusable: true, revision: input.revision };
      },
    }),
    { tmpPrefix: 'tc-arch space-' },
  );
  try {
    assert.ok(env.base.includes(' '), '临时目录含空格');
    const task = env.architecture.start('空格路径塔');
    await env.architecture.settle();
    assert.equal(readBuildSession(env.sessionsRoot, task.sessionId)?.state, 'awaiting_review');

    const lib = libraryRoot(env.blueprintsRoot);
    const libMeta = join(lib, `${task.blueprintId}.json`);
    rmSync(libMeta, { force: true });
    mkdirSync(libMeta);
    env.architecture.send(task.sessionId, '再交付一次');
    await env.architecture.settle();

    const event = env.events.at(-1);
    assert.equal(event?.kind, 'failed');
    const text = event?.text ?? '';
    assert.match(text, /设计失败/);
    assert.match(text, /build\/library/);
    assert.ok(!text.includes(env.base), '事件文本不含完整宿主目录');
    const suffix = env.base.split('/').at(-1)!.split(' ').at(-1)!;
    assert.ok(!text.includes(suffix), '事件文本不残留空格后的路径片段');
    assert.ok(!text.includes('/tmp/'));
    const session = readBuildSession(env.sessionsRoot, task.sessionId);
    assert.equal(session?.state, 'failed');
    assert.ok(!(session?.lastError ?? '').includes(suffix));
    assert.ok(!(session?.lastError ?? '').includes('/tmp/'));
  } finally {
    env.cleanup();
  }
});
