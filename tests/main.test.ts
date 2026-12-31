/** 启动配置解析与出生等待：非法值显式报错，不用静默兜底。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatToolCall, parseAdminPort, parseToolChoice, resolveSnapshotSections, waitForSpawn } from '../src/main.ts';
import type { SpawnEvent, SpawnSignalSource } from '../src/main.ts';
import { SNAPSHOT_SECTIONS } from '../src/shared/live_state.ts';

function deferred<T = void>(): {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
} {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface FakeSpawnSource extends SpawnSignalSource {
  emit(event: SpawnEvent): void;
  resolveSpawn(): void;
  setConnected(connected: boolean): void;
}

function fakeSpawnSource(initialConnected: boolean): FakeSpawnSource {
  let connected = initialConnected;
  let spawned = deferred();
  const handlers = new Set<(event: SpawnEvent) => void>();
  return {
    connected: () => connected,
    whenSpawned: () => spawned.promise,
    subscribe: (handler) => {
      handlers.add(handler);
      return () => {
        handlers.delete(handler);
      };
    },
    emit: (event) => {
      for (const handler of handlers) handler(event);
    },
    resolveSpawn: () => spawned.resolve(),
    setConnected: (next) => {
      connected = next;
      if (next) spawned = deferred();
    },
  };
}

test('ADMIN_PORT：未设置关闭管理口，正整数开启，其他显式报错', () => {
  assert.equal(parseAdminPort(undefined), null);
  assert.equal(parseAdminPort('39002'), 39002);
  assert.equal(parseAdminPort(' 1 '), 1);
  assert.equal(parseAdminPort('65535'), 65535);
  for (const bad of ['', '  ', '0', '-1', 'abc', 'NaN', 'Infinity', '1.5', '65536', '0x10']) {
    assert.throws(() => parseAdminPort(bad), /ADMIN_PORT/, `应拒绝 ${bad}`);
  }
});

test('TOOL_CHOICE：默认 auto，required 生效，非法值报错', () => {
  assert.equal(parseToolChoice(undefined), 'auto');
  assert.equal(parseToolChoice(''), 'auto');
  assert.equal(parseToolChoice('auto'), 'auto');
  assert.equal(parseToolChoice(' REQUIRED '), 'required');
  for (const bad of ['none', 'required_tool', 'true', '1']) {
    assert.throws(() => parseToolChoice(bad), /TOOL_CHOICE/, `应拒绝 ${bad}`);
  }
});

test('SNAPSHOT 配置：SNAPSHOT 优先，SNAPSHOT_SECTIONS 非法段落/空配置显式报错', () => {
  assert.equal(resolveSnapshotSections(undefined, undefined), null);
  assert.deepEqual(resolveSnapshotSections('small', undefined), [
    'body',
    'position',
    'backpack',
    'blocks',
    'entities',
    'goal',
    'meta',
  ]);
  assert.equal(resolveSnapshotSections('large', undefined), null, '未知 SNAPSHOT 按文档回退全量');
  assert.equal(resolveSnapshotSections('large', 'not-a-section'), null, 'SNAPSHOT 优先于 SNAPSHOT_SECTIONS');
  // 原型链上的名字不是配置项：不能返回 function/object 当段落列表。
  for (const key of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    assert.equal(resolveSnapshotSections(key, undefined), null, `原型键 ${key} 应按未知 SNAPSHOT 处理`);
    assert.throws(() => resolveSnapshotSections(undefined, key), /SNAPSHOT_SECTIONS/, `原型键 ${key} 不是合法段落`);
  }
  assert.deepEqual(resolveSnapshotSections(undefined, 'body, meta'), ['body', 'meta']);
  for (const section of SNAPSHOT_SECTIONS) {
    assert.deepEqual(resolveSnapshotSections(undefined, section), [section]);
  }
  assert.throws(() => resolveSnapshotSections(undefined, ''), /SNAPSHOT_SECTIONS/);
  assert.throws(() => resolveSnapshotSections(undefined, ' , '), /SNAPSHOT_SECTIONS/);
  assert.throws(() => resolveSnapshotSections(undefined, 'body,ghost'), /ghost/);
});

test('工具调用播报：空参数省略，正常参数保留 JSON，序列化失败保留完整原始参数', () => {
  assert.equal(formatToolCall('Finish', {}), '[tool] Finish');
  assert.equal(formatToolCall('goTo', { x: 1 }), '[tool] goTo {"x":1}');

  const circular: Record<string, unknown> = { name: 'loop' };
  circular.self = circular;
  const circularText = formatToolCall('Circular', circular);
  assert.match(circularText, /参数 JSON 序列化失败/);
  assert.ok(circularText.includes("name: 'loop'"), '原始参数应可见');
  assert.ok(circularText.includes(`self: [Circular`), '循环引用也要完整标出');

  const longText = 'x'.repeat(12_000);
  const bigText = formatToolCall('Big', { n: 42n, text: longText });
  assert.ok(bigText.includes('42n'));
  assert.ok(bigText.includes(longText), '长参数不截断');
});

test('等待出生：当前连接出生后启动继续', async () => {
  const source = fakeSpawnSource(true);
  const waiting = waitForSpawn(source);
  source.resolveSpawn();
  await waiting;
});

test('等待出生：bot 明确 error 且未出生时拒绝，不静默继续', async () => {
  const source = fakeSpawnSource(true);
  const waiting = waitForSpawn(source);
  source.emit({ type: 'system.error', text: '客户端出错：connect ECONNREFUSED' });
  await assert.rejects(waiting, /ECONNREFUSED/);
});

test('等待出生：出生瞬间的伴随错误不覆盖已成功的出生', async () => {
  const source = fakeSpawnSource(true);
  const waiting = waitForSpawn(source);
  source.emit({ type: 'system.error', text: 'Movements 初始化失败' });
  source.resolveSpawn();
  await waiting;
  await new Promise((resolve) => setTimeout(resolve, 10));
});

test('等待出生：断线后等重连出生事件，旧连接的结果作废', async () => {
  const source = fakeSpawnSource(true);
  const waiting = waitForSpawn(source);
  source.emit({ type: 'system.disconnected', text: '和服务器断开了' });
  source.setConnected(false);
  source.resolveSpawn();
  await new Promise((resolve) => setTimeout(resolve, 10));
  source.emit({ type: 'system.reconnected', text: '重连回来了。' });
  await waiting;
});

test('等待出生：启动时正在重连则等重连出生事件；重连期间出错仍显式失败', async () => {
  const ok = fakeSpawnSource(false);
  const waitingOk = waitForSpawn(ok);
  ok.emit({ type: 'system.reconnected', text: '重连回来了。' });
  await waitingOk;

  const failed = fakeSpawnSource(false);
  const waitingFailed = waitForSpawn(failed);
  failed.emit({ type: 'system.error', text: '客户端出错：connect ECONNREFUSED' });
  await assert.rejects(waitingFailed, /ECONNREFUSED/);
});

test('启动配置：非法 COMPACT / COMPACT_*_TOKENS 经统一 parseConfig 输出单行错误并 exit 1，不打印堆栈', () => {
  const root = mkdtempSync(join(tmpdir(), 'baseline-main-compact-'));
  try {
    mkdirSync(join(root, 'providers'), { recursive: true });
    writeFileSync(
      join(root, 'providers', 'faux.json'),
      JSON.stringify({
        id: 'faux',
        module: '@earendil-works/pi-ai/providers/faux',
        factory: 'fauxProvider',
        defaultModel: 'faux-1',
      }),
    );
    const mainPath = fileURLToPath(new URL('../src/main.ts', import.meta.url));
    const baseEnv: Record<string, string | undefined> = {
      ...process.env,
      CONFIG_ROOT: root,
      BOT: 'compact-test',
      MC_PORT: '25565',
      MODEL_PROVIDER: 'faux',
      MODEL_ID: 'faux-1',
    };
    const cases: Array<[string, Record<string, string>]> = [
      ['COMPACT 非法', { ...baseEnv, COMPACT: 'maybe' } as Record<string, string>],
      [
        'COMPACT_RESERVE_TOKENS 非法',
        { ...baseEnv, COMPACT: 'on', COMPACT_RESERVE_TOKENS: '1e3' } as Record<string, string>,
      ],
      [
        'COMPACT_KEEP_RECENT_TOKENS 非法',
        { ...baseEnv, COMPACT: 'on', COMPACT_KEEP_RECENT_TOKENS: '1.5' } as Record<string, string>,
      ],
    ];
    for (const [label, env] of cases) {
      const result = spawnSync(process.execPath, [mainPath], { cwd: root, encoding: 'utf8', env });
      assert.equal(result.status, 1, `${label} 应以状态码 1 退出`);
      const stderr = (result.stderr ?? '').trim();
      assert.match(stderr, /COMPACT/, `${label} 应输出可读错误`);
      assert.equal(stderr.split('\n').length, 1, `${label} 应只输出一行错误，实际：${stderr}`);
      assert.doesNotMatch(stderr, /RangeError|(?:\s+at\s+)/, `${label} 不应输出未捕获异常堆栈`);
      assert.doesNotMatch(result.stdout ?? '', /\[admin\]|已连上/, `${label} 不应继续启动`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
