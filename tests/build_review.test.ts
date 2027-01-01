/** 主模型审稿：编译、check、ASCII、图片与 preview 参数。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

import { reviewBuild } from '../src/agent/build_review.ts';
import type { BuildReviewDeps } from '../src/agent/build_review.ts';
import { createBlueprint, updateBlueprint } from '../src/agent/blueprints.ts';
import type { McBuild } from '../src/body/mcbuild.ts';

function fixture() {
  const base = mkdtempSync(join(tmpdir(), 'tc-review-'));
  const blueprintsRoot = join(base, 'blueprints');
  const blueprint = createBlueprint(blueprintsRoot, '一座有门廊的小屋', { mc: '1.21.4' });
  updateBlueprint(blueprintsRoot, blueprint.id, {
    size: { x: 7, y: 5, z: 7 },
    blocks: 80,
    materials: { stone_bricks: 50, oak_planks: 30 },
    tags: ['house'],
    reusable: true,
  });
  writeFileSync(join(blueprint.dir, 'script.js'), "builder.fill(0,0,0,7,1,7,'stone_bricks');");
  writeFileSync(join(blueprint.dir, 'plan.schem'), 'schem');
  writeFileSync(join(blueprint.dir, 'house.ascii.txt'), '# silhouette\nSTONE');
  writeFileSync(join(blueprint.dir, 'house.ascii-plan.txt'), '# plan\nSTONE');
  const images = ['main', 'south', 'east', 'north', 'west', 'top'].map((view) => {
    const path = join(blueprint.dir, `plan.${view}.png`);
    writeFileSync(path, `png-${view}`);
    return { view, path, bytes: 8, sha256: view, coverage: 1 };
  });
  const buildJson = {
    out: join(blueprint.dir, 'plan.schem'),
    size: { x: 7, y: 5, z: 7 },
    origin: { x: 0, y: 0, z: 0 },
    dataVersion: 4189,
    nonAir: 80,
    paletteSize: 3,
    warnings: [] as string[],
    selfcheck: {
      ok: true,
      errors: [],
      warnings: [],
      images,
      asciiPath: join(blueprint.dir, 'house.ascii.txt'),
      planPath: join(blueprint.dir, 'house.ascii-plan.txt'),
      materials: [
        { name: 'stone_bricks', count: 65 },
        { name: 'oak_planks', count: 20 },
      ],
    },
  };
  const checkJson = { ok: true, invalidCount: 0, invalid: [], nonAir: 80 };
  const mcBuild: McBuild = {
    dir: '/mc-build',
    run: async (argv) => {
      if (argv[0] === 'build') throw new Error('审稿不应绕过适配层直接跑 build');
      return { code: 0, stdout: JSON.stringify(checkJson), stderr: '' };
    },
    build: async () => ({
      ok: true,
      summary: {
        schem: buildJson.out,
        size: buildJson.size,
        origin: { x: 0, y: 0, z: 0 },
        dataVersion: 4189,
        blocks: buildJson.nonAir,
        paletteSize: buildJson.paletteSize,
        warnings: [],
        selfcheck: {
          ok: true,
          errors: 0,
          asciiPath: buildJson.selfcheck.asciiPath,
          images,
          materials: buildJson.selfcheck.materials,
        },
        stderr: '',
      },
      json: buildJson,
    }),
    emit: async () => {
      throw new Error('not used');
    },
  };
  return { base, blueprintsRoot, blueprint, mcBuild, images };
}

function review(env: ReturnType<typeof fixture>, overrides: Partial<BuildReviewDeps> = {}) {
  return reviewBuild({
    blueprintsRoot: env.blueprintsRoot,
    blueprintId: env.blueprint.id,
    sessionId: 'session-review',
    revision: 3,
    mcBuild: env.mcBuild,
    mc: () => '1.21.4',
    ...overrides,
  });
}

test('审稿报告列出六视图标签并始终直接附带图片', async () => {
  const env = fixture();
  try {
    const result = await review(env);
    assert.match(result.text, /session-review revision 3/);
    assert.match(result.text, /一座有门廊的小屋/);
    assert.match(result.text, /stone_bricks/);
    assert.match(result.text, /SELFCHECK OK/);
    assert.match(result.text, /# silhouette/);
    assert.match(result.text, /# plan/);
    assert.match(result.text, /已附图片（按顺序）：main、south、east、north、west、top/);
    assert.doesNotMatch(result.text, /plan\.main\.png/);
    assert.equal(result.text.includes(env.blueprint.dir), false);
    assert.deepEqual(
      result.images?.map((image) => image.label),
      ['main', 'south', 'east', 'north', 'west', 'top'],
    );
    assert.equal(result.images?.length, 6);
    assert.equal(result.images?.[0].mimeType, 'image/png');
    assert.equal(Buffer.from(result.images?.[0].data ?? '', 'base64').toString(), 'png-main');
  } finally {
    rmSync(env.base, { recursive: true, force: true });
  }
});

test('审稿重新编译传入 importRoot 为构建工作区根目录', async () => {
  const env = fixture();
  try {
    const seenOpts: { mc: string; cwd: string; importRoot?: string }[] = [];
    const mcBuild: McBuild = {
      ...env.mcBuild,
      build: async (script, out, opts) => {
        seenOpts.push(opts);
        return env.mcBuild.build(script, out, opts);
      },
    };
    const result = await review(env, { mcBuild });
    assert.doesNotMatch(result.text, /审稿失败/);
    assert.equal(seenOpts.length, 1);
    assert.equal(seenOpts[0]?.mc, '1.21.4');
    assert.equal(seenOpts[0]?.cwd, env.blueprint.dir);
    assert.equal(seenOpts[0]?.importRoot, env.base, 'blueprintsRoot 的父目录即工作区构建根');
    assert.ok(seenOpts[0]?.importRoot != null && isAbsolute(seenOpts[0].importRoot), 'importRoot 必须是绝对路径');
  } finally {
    rmSync(env.base, { recursive: true, force: true });
  }
});

test('审稿：blueprintsRoot 为相对路径时仍向 build 传入绝对 importRoot', async () => {
  const env = fixture();
  try {
    const seenOpts: { mc: string; cwd: string; importRoot?: string }[] = [];
    const mcBuild: McBuild = {
      ...env.mcBuild,
      build: async (script, out, opts) => {
        seenOpts.push(opts);
        return env.mcBuild.build(script, out, opts);
      },
    };
    const relativeRoot = relative(process.cwd(), env.blueprintsRoot);
    const result = await review(env, { blueprintsRoot: relativeRoot, mcBuild });
    assert.doesNotMatch(result.text, /审稿失败/);
    assert.equal(seenOpts.length, 1);
    const importRoot = seenOpts[0]?.importRoot;
    assert.ok(importRoot != null && isAbsolute(importRoot), 'importRoot 必须是绝对路径');
    assert.equal(importRoot, resolve(dirname(relativeRoot)), 'importRoot 应为相对根父目录 resolve 后的绝对路径');
    assert.equal(importRoot, env.base);
  } finally {
    rmSync(env.base, { recursive: true, force: true });
  }
});

test('清单里不存在的图片被跳过并列出缺失标签，全部缺失时列出无图', async () => {
  const env = fixture();
  try {
    rmSync(join(env.blueprint.dir, 'plan.main.png'));
    const partial = await review(env);
    assert.match(partial.text, /已附图片（按顺序）：south、east、north、west、top\n缺失图片：main/);
    assert.doesNotMatch(partial.text, /plan\.main\.png/);
    assert.deepEqual(
      partial.images?.map((image) => image.label),
      ['south', 'east', 'north', 'west', 'top'],
    );

    for (const image of env.images) rmSync(image.path, { force: true });
    const none = await review(env);
    assert.match(none.text, /已附图片（按顺序）：（无）\n缺失图片：main、south、east、north、west、top/);
    assert.deepEqual(none.images, []);
  } finally {
    rmSync(env.base, { recursive: true, force: true });
  }
});

test('详细预览从 manifest 读取全部产出图片并接在六视图之后', async () => {
  const env = fixture();
  try {
    const detail = join(env.blueprint.dir, 'detail.png');
    const orbit0 = join(env.blueprint.dir, 'orbit-0.png');
    const orbit1 = join(env.blueprint.dir, 'orbit-1.png');
    writeFileSync(detail, 'detail-png');
    writeFileSync(orbit0, 'orbit-0-png');
    writeFileSync(orbit1, 'orbit-1-png');
    const seenArgv: string[][] = [];
    const mcBuild: McBuild = {
      ...env.mcBuild,
      run: async (argv) => {
        if (argv[0] === 'preview') {
          seenArgv.push([...argv]);
          const manifestIndex = argv.indexOf('--manifest');
          assert.notEqual(manifestIndex, -1, '详细预览必须追加 --manifest');
          const manifestPath = argv[manifestIndex + 1];
          assert.ok(manifestPath != null && manifestPath !== '');
          writeFileSync(
            manifestPath,
            JSON.stringify({
              ok: true,
              out: join(env.blueprint.dir, 'plan.schem'),
              ascii: false,
              asciiText: null,
              orbit: null,
              shots: [{ path: detail }, { path: orbit0 }, { path: orbit1 }],
            }),
          );
          return { code: 0, stdout: 'OK preview detail.png', stderr: '' };
        }
        return env.mcBuild.run(argv, '');
      },
    };
    const result = await review(env, {
      mcBuild,
      previewArgs: ['preview', 'plan.schem', '-o', 'detail.png', '--crop', '0,0,0,2,2,2', '--persp'],
    });
    assert.equal(seenArgv.length, 1);
    assert.equal(seenArgv[0]?.[0], 'preview');
    assert.equal(seenArgv[0]?.[1], '--manifest');
    assert.match(seenArgv[0]?.[2] ?? '', /mc-build-manifest-[0-9a-f]+\.json$/);
    assert.deepEqual(seenArgv[0]?.slice(3), ['plan.schem', '-o', 'detail.png', '--crop', '0,0,0,2,2,2', '--persp']);
    assert.match(result.text, /详细预览（退出码 0）：\nOK preview detail\.png/);
    assert.doesNotMatch(result.text, /plan\.main\.png/);
    assert.equal(result.text.includes(env.blueprint.dir), false);
    assert.equal(result.images?.length, 9);
    assert.deepEqual(
      result.images?.map((image) => image.label),
      ['main', 'south', 'east', 'north', 'west', 'top', 'detail.png', 'orbit-0.png', 'orbit-1.png'],
    );
    assert.equal(result.images?.at(-1)?.label, 'orbit-1.png');
  } finally {
    rmSync(env.base, { recursive: true, force: true });
  }
});

test('详细预览没有写 manifest 时仍返回六视图且不报错', async () => {
  const env = fixture();
  try {
    const mcBuild: McBuild = {
      ...env.mcBuild,
      run: async (argv) => {
        if (argv[0] === 'preview') return { code: 0, stdout: 'preview 没有产出图片', stderr: '' };
        return env.mcBuild.run(argv, '');
      },
    };
    const result = await review(env, { mcBuild, previewArgs: ['preview', 'plan.schem'] });
    assert.doesNotMatch(result.text, /审稿失败/);
    assert.match(result.text, /详细预览（退出码 0）：\npreview 没有产出图片/);
    assert.equal(result.images?.length, 6);
    assert.deepEqual(
      result.images?.map((image) => image.label),
      ['main', 'south', 'east', 'north', 'west', 'top'],
    );
  } finally {
    rmSync(env.base, { recursive: true, force: true });
  }
});

test('详细预览参数不合格时直接审稿失败且不启动子进程', async () => {
  const env = fixture();
  try {
    let previewCalls = 0;
    let buildCalls = 0;
    let checkCalls = 0;
    const mcBuild: McBuild = {
      ...env.mcBuild,
      build: async (...args) => {
        buildCalls++;
        return env.mcBuild.build(...args);
      },
      run: async (argv) => {
        if (argv[0] === 'preview') previewCalls++;
        checkCalls++;
        return env.mcBuild.run(argv, '');
      },
    };
    const cases: { previewArgs: string[]; expected: RegExp }[] = [
      { previewArgs: ['build'], expected: /审稿失败：详细预览只允许 preview 子命令/ },
      {
        previewArgs: ['preview', 'plan.schem', '-o', '../outside.png'],
        expected: /审稿失败：预览输出路径越界：\.\.\/outside\.png/,
      },
      {
        previewArgs: ['preview', '--out', '../outside.png'],
        expected: /审稿失败：预览输出路径越界：\.\.\/outside\.png/,
      },
      { previewArgs: ['preview', '-o'], expected: /审稿失败：预览输出路径越界：（缺路径）/ },
      { previewArgs: ['preview', '../outside.schem'], expected: /审稿失败：预览输入路径越界：\.\.\/outside\.schem/ },
      { previewArgs: ['preview', 'plan.schem', '--json'], expected: /审稿失败：详细预览不能使用 --json/ },
      {
        previewArgs: ['preview', 'plan.schem', '--manifest', '/tmp/evil.json'],
        expected: /审稿失败：详细预览不能使用 --manifest/,
      },
      { previewArgs: ['preview', '-o', '.'], expected: /审稿失败：预览输出路径不能是目录：\./ },
      {
        previewArgs: ['preview', '-o', 'plan.schem'],
        expected: /审稿失败：预览输出路径不能覆盖核心文件：plan\.schem/,
      },
      {
        previewArgs: ['preview', '-o', 'script.js'],
        expected: /审稿失败：预览输出路径不能覆盖核心文件：script\.js/,
      },
      {
        previewArgs: ['preview', '-o', 'meta.json'],
        expected: /审稿失败：预览输出路径不能覆盖核心文件：meta\.json/,
      },
      {
        previewArgs: ['preview', '-o', 'plan.ascii.txt'],
        expected: /审稿失败：预览输出路径必须是 \.png 文件：plan\.ascii\.txt/,
      },
    ];
    for (const { previewArgs, expected } of cases) {
      const result = await review(env, { mcBuild, previewArgs });
      assert.match(result.text, expected);
      assert.equal(result.text.includes(env.blueprint.dir), false);
      assert.deepEqual(result.images, []);
    }
    assert.equal(previewCalls, 0);
    assert.equal(buildCalls, 0, '参数不合格时不能启动编译子进程');
    assert.equal(checkCalls, 0, '参数不合格时不能启动 check 子进程');
  } finally {
    rmSync(env.base, { recursive: true, force: true });
  }
});

test('详细预览输出与本次编译自检产物冲突时审稿失败且不启动 preview', async () => {
  const env = fixture();
  try {
    let previewCalls = 0;
    const mcBuild: McBuild = {
      ...env.mcBuild,
      run: async (argv) => {
        if (argv[0] === 'preview') previewCalls++;
        return env.mcBuild.run(argv, '');
      },
    };
    for (const out of ['plan.main.png', './plan.main.png']) {
      const conflict = await review(env, {
        mcBuild,
        previewArgs: ['preview', 'plan.schem', '-o', out],
      });
      assert.match(conflict.text, /审稿失败：预览输出路径与本次编译自检产物冲突：/);
      assert.equal(conflict.text.includes(env.blueprint.dir), false);
      assert.equal(conflict.text.includes('png-'), false);
      assert.deepEqual(conflict.images, []);
    }
    assert.equal(previewCalls, 0, '输出与自检产物冲突时不能启动 preview 子进程');

    const normal = await review(env, {
      mcBuild,
      previewArgs: ['preview', 'plan.schem', '-o', 'detail.png'],
    });
    assert.doesNotMatch(normal.text, /审稿失败/);
    const upper = await review(env, {
      mcBuild,
      previewArgs: ['preview', 'plan.schem', '-o', 'detail.PNG'],
    });
    assert.doesNotMatch(upper.text, /审稿失败/);
    assert.equal(previewCalls, 2, '合法的 .png（不区分大小写）输出仍启动 preview');
  } finally {
    rmSync(env.base, { recursive: true, force: true });
  }
});

test('审稿材料优先取本次重新编译的 SELFCHECK 统计，与旧 meta 不同时显示新值', async () => {
  const env = fixture();
  try {
    const result = await review(env);
    assert.match(result.text, /"stone_bricks": 65/);
    assert.match(result.text, /"oak_planks": 20/);
    assert.doesNotMatch(result.text, /"stone_bricks": 50/);
    assert.doesNotMatch(result.text, /"oak_planks": 30/);
  } finally {
    rmSync(env.base, { recursive: true, force: true });
  }
});

test('SELFCHECK 未返回时材料回退 meta，且不用目录残留的默认 ASCII 文件', async () => {
  const env = fixture();
  try {
    writeFileSync(join(env.blueprint.dir, 'plan.ascii.txt'), 'OLD-ASCII-SHOULD-NOT-APPEAR');
    writeFileSync(join(env.blueprint.dir, 'plan.ascii-plan.txt'), 'OLD-PLAN-SHOULD-NOT-APPEAR');
    const mcBuild: McBuild = {
      ...env.mcBuild,
      build: async () => {
        const built = await env.mcBuild.build('script.js', 'plan.schem', { mc: '1.21.4', cwd: env.blueprint.dir });
        if (!built.ok) throw new Error('fixture build should succeed');
        return {
          ok: true,
          summary: { ...built.summary, selfcheck: null },
          json: { ...built.json, selfcheck: null },
        };
      },
    };
    const result = await review(env, { mcBuild });
    assert.match(result.text, /SELFCHECK 未返回/);
    assert.match(result.text, /"stone_bricks": 50/);
    assert.match(result.text, /"oak_planks": 30/);
    assert.doesNotMatch(result.text, /"stone_bricks": 65/);
    assert.equal((result.text.match(/（没有对应文件）/g) ?? []).length, 2);
    assert.doesNotMatch(result.text, /OLD-ASCII-SHOULD-NOT-APPEAR/);
    assert.doesNotMatch(result.text, /OLD-PLAN-SHOULD-NOT-APPEAR/);
  } finally {
    rmSync(env.base, { recursive: true, force: true });
  }
});

test('SELFCHECK 没给 ASCII 路径时不回退读取目录里的旧文件', async () => {
  const env = fixture();
  try {
    writeFileSync(join(env.blueprint.dir, 'plan.ascii.txt'), 'OLD-ASCII-SHOULD-NOT-APPEAR');
    writeFileSync(join(env.blueprint.dir, 'plan.ascii-plan.txt'), 'OLD-PLAN-SHOULD-NOT-APPEAR');
    const mcBuild: McBuild = {
      ...env.mcBuild,
      build: async () => {
        const built = await env.mcBuild.build('script.js', 'plan.schem', { mc: '1.21.4', cwd: env.blueprint.dir });
        if (!built.ok) throw new Error('fixture build should succeed');
        if (built.json.selfcheck == null) throw new Error('fixture selfcheck should exist');
        const selfcheck = { ...built.json.selfcheck, asciiPath: null, planPath: null };
        return {
          ok: true,
          summary: {
            ...built.summary,
            selfcheck: built.summary.selfcheck == null ? null : { ...built.summary.selfcheck, asciiPath: null },
          },
          json: { ...built.json, selfcheck },
        };
      },
    };
    const result = await review(env, { mcBuild });
    assert.match(result.text, /SELFCHECK OK/);
    assert.equal((result.text.match(/（没有对应文件）/g) ?? []).length, 2);
    assert.doesNotMatch(result.text, /OLD-ASCII-SHOULD-NOT-APPEAR/);
    assert.doesNotMatch(result.text, /OLD-PLAN-SHOULD-NOT-APPEAR/);
  } finally {
    rmSync(env.base, { recursive: true, force: true });
  }
});

test('警告合并编译警告与自检警告，自检空数组不遮蔽编译警告', async () => {
  const env = fixture();
  try {
    const withWarnings = (compileWarnings: string[], selfWarnings: string[]): McBuild => ({
      ...env.mcBuild,
      build: async () => {
        const built = await env.mcBuild.build('script.js', 'plan.schem', { mc: '1.21.4', cwd: env.blueprint.dir });
        if (!built.ok) throw new Error('fixture build should succeed');
        if (built.json.selfcheck == null) throw new Error('fixture selfcheck should exist');
        return {
          ok: true,
          summary: built.summary,
          json: {
            ...built.json,
            warnings: compileWarnings,
            selfcheck: { ...built.json.selfcheck, warnings: selfWarnings },
          },
        };
      },
    });
    const emptySelf = await review(env, { mcBuild: withWarnings(['编译警告 A'], []) });
    assert.match(emptySelf.text, /编译警告 A/);
    const merged = await review(env, { mcBuild: withWarnings(['编译警告 A'], ['自检警告 B']) });
    assert.match(merged.text, /编译警告 A/);
    assert.match(merged.text, /自检警告 B/);
  } finally {
    rmSync(env.base, { recursive: true, force: true });
  }
});

test('审稿：SELFCHECK 与详细预览 manifest 的相对图片路径按蓝图目录解析，缺失图片列标签', async () => {
  const env = fixture();
  try {
    writeFileSync(join(env.blueprint.dir, 'relative-detail.png'), 'relative-detail-png');
    const mcBuild: McBuild = {
      ...env.mcBuild,
      build: async () => {
        const built = await env.mcBuild.build('script.js', 'plan.schem', { mc: '1.21.4', cwd: env.blueprint.dir });
        if (!built.ok) throw new Error('fixture build should succeed');
        if (built.json.selfcheck == null) throw new Error('fixture selfcheck should exist');
        const images = [{ view: 'main', path: 'plan.main.png' }];
        return {
          ok: true,
          summary: built.summary,
          json: { ...built.json, selfcheck: { ...built.json.selfcheck, images } },
        };
      },
      run: async (argv) => {
        if (argv[0] === 'preview') {
          const manifestIndex = argv.indexOf('--manifest');
          const manifestPath = argv[manifestIndex + 1];
          writeFileSync(
            manifestPath,
            JSON.stringify({
              shots: [{ path: 'relative-detail.png' }, { path: 'missing-shot.png' }],
            }),
          );
          return { code: 0, stdout: 'OK preview', stderr: '' };
        }
        return env.mcBuild.run(argv, '');
      },
    };
    const result = await review(env, { mcBuild, previewArgs: ['preview', 'plan.schem', '-o', 'detail.png'] });
    assert.deepEqual(
      result.images?.map((image) => image.label),
      ['main', 'relative-detail.png'],
    );
    assert.equal(Buffer.from(result.images?.[0].data ?? '', 'base64').toString(), 'png-main');
    assert.equal(Buffer.from(result.images?.[1].data ?? '', 'base64').toString(), 'relative-detail-png');
    assert.match(result.text, /已附图片（按顺序）：main、relative-detail\.png\n缺失图片：missing-shot\.png/);
    assert.equal(result.text.includes(env.blueprint.dir), false);
    assert.doesNotMatch(result.text, /plan\.main\.png/);
  } finally {
    rmSync(env.base, { recursive: true, force: true });
  }
});

test('编译失败返回完整错误且不附带图片', async () => {
  const env = fixture();
  try {
    const result = await review(env, {
      mcBuild: {
        ...env.mcBuild,
        build: async () => ({ ok: false, code: 1, stdout: '', stderr: '完整错误：未知方块 END' }),
      },
    });
    assert.match(result.text, /审稿失败/);
    assert.match(result.text, /未知方块 END/);
    assert.deepEqual(result.images, []);
  } finally {
    rmSync(env.base, { recursive: true, force: true });
  }
});
