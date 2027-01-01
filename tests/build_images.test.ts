/** 建筑图片附件：相对路径解析、缺失标签与 manifest 追加位置。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { loadImageAttachments, runMcBuildWithImages } from '../src/agent/build_images.ts';
import type { McBuild, RunResult } from '../src/body/mcbuild.ts';

function fakeMcBuild(run: (argv: string[], cwd: string) => Promise<RunResult>): McBuild {
  return {
    dir: '/mc-build',
    run,
    build: async () => {
      throw new Error('not used');
    },
    emit: async () => {
      throw new Error('not used');
    },
  };
}

test('图片附件：相对路径按 cwd 解析，缺失项带标签不阻断', () => {
  const base = mkdtempSync(join(tmpdir(), 'tc-build-images-'));
  const dir = join(base, 'work');
  mkdirSync(dir);
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x01, 0x02]);
  writeFileSync(join(dir, 'south.png'), bytes);
  try {
    const result = loadImageAttachments(
      [
        { view: 'main', path: 'missing-main.png' },
        { view: 'south', path: 'south.png' },
        { path: 'gone.png' },
        {},
        { path: '' },
      ],
      dir,
    );
    assert.deepEqual(
      result.images.map((image) => image.label),
      ['south'],
    );
    assert.equal(result.images[0].mimeType, 'image/png');
    assert.equal(Buffer.from(result.images[0].data, 'base64').toString(), bytes.toString());
    assert.deepEqual(result.missing, ['main', 'gone.png', '（未知图片）', '（未知图片）']);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('图片附件：--manifest 紧跟子命令，末尾缺值选项不会吞掉临时路径', async () => {
  const calls: string[][] = [];
  const mcBuild = fakeMcBuild(async (argv, cwd) => {
    calls.push([...argv]);
    assert.equal(cwd, '/work');
    return { code: 0, stdout: 'ok', stderr: '' };
  });
  const cases: string[][] = [
    ['build', 'script.js', '-o', 'plan.schem', '--mc'],
    ['preview', 'plan.schem', '--out'],
  ];
  for (const args of cases) {
    const result = await runMcBuildWithImages(mcBuild, args, '/work');
    assert.deepEqual(result, {
      result: { code: 0, stdout: 'ok', stderr: '' },
      images: [],
      missing: [],
    });
  }
  assert.equal(calls.length, 2);
  for (const [index, args] of cases.entries()) {
    const argv = calls[index];
    assert.equal(argv[0], args[0]);
    assert.equal(argv[1], '--manifest');
    assert.match(argv[2] ?? '', /mc-build-manifest-[0-9a-f]+\.json$/);
    assert.deepEqual(argv.slice(3), args.slice(1));
  }
});

function manifestPathOf(argv: readonly string[]): string {
  const manifestIndex = argv.indexOf('--manifest');
  assert.notEqual(manifestIndex, -1, 'argv 必须带 --manifest');
  const manifestPath = argv[manifestIndex + 1];
  assert.ok(manifestPath != null && manifestPath !== '', '--manifest 后必须有临时路径');
  return manifestPath;
}

test('图片附件：临时清单在成功与非零退出后都会被清理', async () => {
  for (const code of [0, 1]) {
    let manifestPath = '';
    const mcBuild = fakeMcBuild(async (argv) => {
      manifestPath = manifestPathOf(argv);
      writeFileSync(manifestPath, JSON.stringify({ shots: [] }));
      return { code, stdout: 'out', stderr: code === 0 ? '' : 'failed' };
    });
    const result = await runMcBuildWithImages(mcBuild, ['preview', 'plan.schem'], '/work');
    assert.equal(result.result.code, code);
    assert.ok(manifestPath !== '', '应记录到临时清单路径');
    assert.equal(existsSync(manifestPath), false, `退出码 ${code} 后临时清单应被删除`);
  }
});

test('图片附件：run 抛错与清单损坏时清理临时清单并显式抛错', async () => {
  let throwManifest = '';
  const throwing = fakeMcBuild(async (argv) => {
    throwManifest = manifestPathOf(argv);
    writeFileSync(throwManifest, '{}');
    throw new Error('spawn failed');
  });
  await assert.rejects(runMcBuildWithImages(throwing, ['build', 'script.js'], '/work'), /spawn failed/);
  assert.ok(throwManifest !== '', '应记录到临时清单路径');
  assert.equal(existsSync(throwManifest), false, 'run 抛错后临时清单应被删除');

  let corruptManifest = '';
  const corrupt = fakeMcBuild(async (argv) => {
    corruptManifest = manifestPathOf(argv);
    writeFileSync(corruptManifest, '{ not valid json');
    return { code: 0, stdout: 'ok', stderr: '' };
  });
  await assert.rejects(
    runMcBuildWithImages(corrupt, ['build', 'script.js'], '/work'),
    SyntaxError,
    '清单 JSON 损坏必须显式抛错',
  );
  assert.ok(corruptManifest !== '', '应记录到临时清单路径');
  assert.equal(existsSync(corruptManifest), false, '清单损坏抛错后临时清单应被删除');
});

test('图片附件：runMcBuildWithImages 把 cwd 交给 manifest 图片解析', async () => {
  const base = mkdtempSync(join(tmpdir(), 'tc-build-images-cwd-'));
  const dir = join(base, 'work');
  mkdirSync(dir);
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x03, 0x04]);
  writeFileSync(join(dir, 'detail.png'), bytes);
  try {
    const mcBuild = fakeMcBuild(async (argv) => {
      const manifestIndex = argv.indexOf('--manifest');
      const manifestPath = argv[manifestIndex + 1];
      writeFileSync(manifestPath, JSON.stringify({ shots: [{ path: 'detail.png' }] }));
      return { code: 0, stdout: 'OK preview', stderr: '' };
    });
    const result = await runMcBuildWithImages(mcBuild, ['preview', 'plan.schem'], dir);
    assert.equal(result.result.code, 0);
    assert.deepEqual(
      result.images.map((image) => image.label),
      ['detail.png'],
    );
    assert.equal(Buffer.from(result.images[0].data, 'base64').toString(), bytes.toString());
    assert.deepEqual(result.missing, []);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
