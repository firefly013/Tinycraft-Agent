/** mc-build CLI 适配：build/emit 的 JSON 契约与失败语义。 */
import test from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

import { createMcBuild } from '../src/body/mcbuild.ts';
import type { RunResult } from '../src/body/mcbuild.ts';

const CHECKS = '/tmp/blueprint';
const SCHEM = '/tmp/blueprint/plan.schem';

function fakeRun(result: RunResult): {
  calls: string[][];
  cwds: string[];
  run: (argv: string[], cwd: string) => Promise<RunResult>;
} {
  const calls: string[][] = [];
  const cwds: string[] = [];
  return {
    calls,
    cwds,
    run: async (argv, cwd) => {
      calls.push(argv);
      cwds.push(cwd);
      return result;
    },
  };
}

test('build：参数、cwd、JSON 解析都对', async () => {
  const summary = {
    out: SCHEM,
    size: { x: 5, y: 4, z: 5 },
    origin: { x: 0, y: 0, z: 0 },
    dataVersion: 4189,
    nonAir: 42,
    paletteSize: 3,
    warnings: ['w'],
    selfcheck: {
      ok: true,
      errors: [],
      asciiPath: '/tmp/blueprint/house.ascii.txt',
      images: [],
      materials: [
        { name: 'stone', count: 30 },
        { name: 'oak_planks', count: 12 },
      ],
    },
  };
  const fake = fakeRun({ code: 0, stdout: JSON.stringify(summary), stderr: 'note' });
  const mc = createMcBuild({ dir: '/repo/mc-build', run: fake.run });
  const outcome = await mc.build('script.js', 'plan.schem', { mc: '1.21.4', cwd: CHECKS });

  assert.deepEqual(fake.calls[0], ['build', 'script.js', '-o', 'plan.schem', '--mc', '1.21.4', '--json']);
  assert.deepEqual(fake.cwds, [CHECKS]);
  assert.equal(outcome.ok, true);
  if (!outcome.ok) return;
  assert.equal(outcome.summary.schem, SCHEM);
  assert.equal(outcome.summary.blocks, 42);
  assert.equal(outcome.summary.selfcheck?.asciiPath, '/tmp/blueprint/house.ascii.txt');
  assert.equal(outcome.summary.selfcheck?.errors, 0);
  assert.deepEqual(outcome.summary.selfcheck?.materials, [
    { name: 'stone', count: 30 },
    { name: 'oak_planks', count: 12 },
  ]);
  assert.equal(outcome.summary.stderr, 'note');
});

test('build：传 importRoot 时追加 --import-root，不传不带', async () => {
  const summary = {
    out: SCHEM,
    size: { x: 1, y: 1, z: 1 },
    origin: { x: 0, y: 0, z: 0 },
    dataVersion: 4189,
    nonAir: 1,
    paletteSize: 1,
    warnings: [],
    selfcheck: { ok: true, errors: [], asciiPath: null, images: [], materials: [] },
  };
  const fake = fakeRun({ code: 0, stdout: JSON.stringify(summary), stderr: '' });
  const mc = createMcBuild({ dir: '/repo/mc-build', run: fake.run });

  await mc.build('script.js', 'plan.schem', { mc: '1.21.4', cwd: CHECKS, importRoot: '/workspace' });
  assert.deepEqual(fake.calls[0], [
    'build',
    'script.js',
    '-o',
    'plan.schem',
    '--mc',
    '1.21.4',
    '--json',
    '--import-root',
    '/workspace',
  ]);

  await mc.build('script.js', 'plan.schem', { mc: '1.21.4', cwd: CHECKS });
  assert.deepEqual(fake.calls[1], ['build', 'script.js', '-o', 'plan.schem', '--mc', '1.21.4', '--json']);
  assert.equal(fake.calls[1].includes('--import-root'), false);
});

test('build：selfcheck 没给 materials 时摘要给空数组', async () => {
  const summary = {
    out: SCHEM,
    size: { x: 1, y: 1, z: 1 },
    origin: { x: 0, y: 0, z: 0 },
    dataVersion: 4189,
    nonAir: 1,
    paletteSize: 1,
    warnings: [],
    selfcheck: { ok: true, errors: [], asciiPath: null, images: [] },
  };
  const fake = fakeRun({ code: 0, stdout: JSON.stringify(summary), stderr: '' });
  const mc = createMcBuild({ dir: '/repo/mc-build', run: fake.run });
  const outcome = await mc.build('script.js', 'plan.schem', { mc: '1.21.4', cwd: CHECKS });
  assert.equal(outcome.ok, true);
  if (!outcome.ok) return;
  assert.deepEqual(outcome.summary.selfcheck?.materials, []);
});

test('build 失败：不抛异常，原样带回 stdout/stderr 与退出码', async () => {
  const fake = fakeRun({ code: 1, stdout: 'partial', stderr: 'boom' });
  const mc = createMcBuild({ dir: '/repo/mc-build', run: fake.run });
  const outcome = await mc.build('script.js', 'plan.schem', { mc: '1.21.4', cwd: CHECKS });
  assert.equal(outcome.ok, false);
  if (outcome.ok) return;
  assert.equal(outcome.code, 1);
  assert.equal(outcome.stderr, 'boom');
});

test('build 成功但输出不是 JSON：错误信息保留完整输出', async () => {
  const stdout = `${'x'.repeat(500)}END-MARKER`;
  const fake = fakeRun({ code: 0, stdout, stderr: '' });
  const mc = createMcBuild({ dir: '/repo/mc-build', run: fake.run });
  await assert.rejects(
    () => mc.build('script.js', 'plan.schem', { mc: '1.21.4', cwd: CHECKS }),
    (error: unknown) => error instanceof Error && error.message.includes('END-MARKER'),
  );
});

test('emit：默认不带 --clear-air，显式要求才带', async () => {
  const raw = 'minecraft:oak_stairs[facing=east]';
  const full = 'minecraft:oak_stairs[facing=east,half=bottom,shape=straight,waterlogged=false]';
  const plan = {
    ok: true,
    size: { x: 2, y: 1, z: 2 },
    origin: { x: 10, y: 20, z: 30 },
    commands: [
      {
        text: `/setblock 10 20 30 ${raw} replace`,
        state: raw,
        region: { x1: 10, y1: 20, z1: 30, x2: 10, y2: 20, z2: 30 },
      },
    ],
    blocks: [{ x: 10, y: 20, z: 30, state: raw, fullState: full }],
    stats: {
      cells: 4,
      nonAir: 1,
      states: 1,
      fills: 0,
      setblocks: 1,
      entities: 0,
      commands: 1,
      maxCommandLength: 40,
      maxCommandChars: 256,
      tooLong: 0,
    },
    forceload: { x1: 10, z1: 30, x2: 11, z2: 31 },
    tooLong: [],
  };
  const fake = fakeRun({ code: 0, stdout: JSON.stringify(plan), stderr: '' });
  const mc = createMcBuild({ dir: '/repo/mc-build', run: fake.run });

  const first = await mc.emit(SCHEM, { x: 10, y: 20, z: 30 }, { cwd: CHECKS });
  assert.deepEqual(fake.calls[0], ['emit', SCHEM, '--origin', '10,20,30', '--json']);
  assert.equal(first.ok, true);
  if (first.ok) {
    assert.equal(first.plan.stats.maxCommandChars, 256);
    assert.equal(first.plan.commands[0].state, raw, 'commands[].state 保持原始状态');
    assert.equal(first.plan.blocks[0].state, raw, 'blocks[].state 保持原始状态');
    assert.equal(first.plan.blocks[0].fullState, full, 'fullState 完整状态原样保留');
  }

  await mc.emit(SCHEM, { x: 10, y: 20, z: 30 }, { cwd: CHECKS, clearAir: true });
  assert.ok(fake.calls[1].includes('--clear-air'));
});

test('emit 退出码非 0：即使 stdout 有 JSON 也算失败', async () => {
  const plan = { size: { x: 1, y: 1, z: 1 }, origin: { x: 0, y: 0, z: 0 }, commands: [], blocks: [] };
  const fake = fakeRun({ code: 1, stdout: JSON.stringify(plan), stderr: '后半段失败' });
  const mc = createMcBuild({ dir: '/repo/mc-build', run: fake.run });
  const outcome = await mc.emit(SCHEM, { x: 0, y: 0, z: 0 }, { cwd: CHECKS });
  assert.equal(outcome.ok, false);
  if (outcome.ok) return;
  assert.equal(outcome.code, 1);
  assert.match(outcome.stderr, /后半段失败/);
});

test('emit 退出码非 0：即使 stdout 是含 tooLong 的完整计划 JSON 也按失败处理', async () => {
  const plan = {
    ok: false,
    size: { x: 1, y: 1, z: 1 },
    origin: { x: 0, y: 0, z: 0 },
    commands: [],
    blocks: [],
    stats: {
      cells: 1,
      nonAir: 0,
      states: 0,
      fills: 0,
      setblocks: 0,
      entities: 0,
      commands: 0,
      maxCommandLength: 300,
      maxCommandChars: 256,
      tooLong: 1,
    },
    forceload: { x1: 0, z1: 0, x2: 0, z2: 0 },
    tooLong: ['/setblock ...'],
  };
  const fake = fakeRun({ code: 1, stdout: JSON.stringify(plan), stderr: '' });
  const mc = createMcBuild({ dir: '/repo/mc-build', run: fake.run });
  const outcome = await mc.emit(SCHEM, { x: 0, y: 0, z: 0 }, { cwd: CHECKS });
  assert.equal(outcome.ok, false);
  if (outcome.ok) return;
  assert.equal(outcome.code, 1);
});

test('emit 退出码 0 且计划内 ok=false：正常解析并返回计划，由调用方判断不可执行', async () => {
  const plan = {
    ok: false,
    size: { x: 1, y: 1, z: 1 },
    origin: { x: 0, y: 0, z: 0 },
    commands: [],
    blocks: [],
    stats: {
      cells: 1,
      nonAir: 0,
      states: 0,
      fills: 0,
      setblocks: 0,
      entities: 0,
      commands: 0,
      maxCommandLength: 300,
      maxCommandChars: 256,
      tooLong: 1,
    },
    forceload: { x1: 0, z1: 0, x2: 0, z2: 0 },
    tooLong: ['/setblock ...'],
  };
  const fake = fakeRun({ code: 0, stdout: JSON.stringify(plan), stderr: '' });
  const mc = createMcBuild({ dir: '/repo/mc-build', run: fake.run });
  const outcome = await mc.emit(SCHEM, { x: 0, y: 0, z: 0 }, { cwd: CHECKS });
  assert.equal(outcome.ok, true);
  if (!outcome.ok) return;
  assert.equal(outcome.plan.ok, false);
  assert.equal(outcome.plan.stats.tooLong, 1);
  assert.deepEqual(outcome.plan.tooLong, ['/setblock ...']);
});

test('emit 失败（stdout 为空）：ok=false，不尝试解析', async () => {
  const fake = fakeRun({ code: 1, stdout: '', stderr: '读 .schem 失败' });
  const mc = createMcBuild({ dir: '/repo/mc-build', run: fake.run });
  const outcome = await mc.emit(SCHEM, { x: 0, y: 0, z: 0 }, { cwd: CHECKS });
  assert.equal(outcome.ok, false);
  if (outcome.ok) return;
  assert.equal(outcome.code, 1);
  assert.match(outcome.stderr, /读 \.schem 失败/);
});

test('默认不设子进程超时：创建时不传 timeoutMs，执行器收到 undefined', async () => {
  let seen: number | undefined = 0;
  const mc = createMcBuild({
    dir: '/repo/mc-build',
    run: async (_argv, _cwd, timeoutMs) => {
      seen = timeoutMs;
      return { code: 0, stdout: '', stderr: '' };
    },
  });
  await mc.run(['tutorial', '--list'], CHECKS);
  assert.equal(seen, undefined);
});

test('mc-build 不存在：默认执行器直接拒绝', async () => {
  const mc = createMcBuild({ dir: '/definitely/not/here' });
  await assert.rejects(() => mc.build('script.js', 'plan.schem', { mc: '1.21.4', cwd: CHECKS }), /mc-build 不存在/);
});

test('子进程超时：结果保留超时原因，不只返回退出码', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-build-timeout-'));
  try {
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src', 'cli.mjs'), 'setTimeout(() => {}, 5000);\n');
    const mc = createMcBuild({ dir, timeoutMs: 50 });
    const result = await mc.run(['x'], dir);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /超时/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
