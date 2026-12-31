/** 架构师会话：工具、路径边界、持久化与交付材料。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createModels } from '@earendil-works/pi-ai/models';
import { CompactionTask, GenerationTask, ToolTask, hook } from '@earendil-works/pi-durable';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';

import { createBlueprint } from '../src/agent/blueprints.ts';
import { createDesignSession } from '../src/agent/design_session.ts';
import type { McBuild } from '../src/body/mcbuild.ts';
import type { DesignInput } from '../src/agent/architect.ts';

function fakeMcBuild(): McBuild {
  return {
    dir: '/mc-build',
    run: async () => ({ code: 0, stdout: 'OK build → plan.schem', stderr: '' }),
    build: async () => ({
      ok: true,
      summary: {
        schem: '/tmp/plan.schem',
        size: { x: 1, y: 1, z: 1 },
        origin: { x: 0, y: 0, z: 0 },
        dataVersion: 4189,
        blocks: 1,
        paletteSize: 2,
        warnings: [],
        selfcheck: { ok: true, errors: 0, asciiPath: null, images: [], materials: [{ name: 'stone', count: 1 }] },
        stderr: '',
      },
      json: {
        out: '/tmp/plan.schem',
        size: { x: 1, y: 1, z: 1 },
        origin: { x: 0, y: 0, z: 0 },
        dataVersion: 4189,
        nonAir: 1,
        paletteSize: 2,
        warnings: [],
        selfcheck: {
          ok: true,
          errors: [],
          images: [],
          asciiPath: null,
          materials: [{ name: 'stone', count: 1 }],
        },
      },
    }),
    emit: async () => ({
      ok: true,
      plan: {
        size: { x: 1, y: 1, z: 1 },
        origin: { x: 0, y: 0, z: 0 },
        commands: [],
        blocks: [{ x: 0, y: 0, z: 0, state: 'minecraft:stone' }],
        stats: {
          cells: 1,
          nonAir: 1,
          states: 1,
          fills: 0,
          setblocks: 1,
          entities: 0,
          commands: 0,
          maxCommandLength: 0,
          maxCommandChars: 256,
          tooLong: 0,
        },
        forceload: { x1: 0, z1: 0, x2: 0, z2: 0 },
        tooLong: [],
      },
    }),
  };
}

test('设计会话：写脚本 → 编译 → 交卷，产出尺寸/材料/标签', async () => {
  const base = mkdtempSync(join(tmpdir(), 'tc-design-'));
  const root = join(base, 'blueprints');
  const blueprint = createBlueprint(root, '小塔', { mc: '1.21.4' });
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);

  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('writeScript', { content: "builder.set(0, 0, 0, 'stone');" })], {
      stopReason: 'toolUse',
    }),
    fauxAssistantMessage(
      [
        fauxToolCall('runMcBuild', {
          args: ['build', 'script.js', '-o', 'plan.schem', '--mc', '1.21.4', '--views', 'top,south', '--json'],
        }),
      ],
      { stopReason: 'toolUse' },
    ),
    fauxAssistantMessage([fauxToolCall('finish', { summary: '一个石头方块', tags: 'stone, test', reusable: true })], {
      stopReason: 'toolUse',
    }),
  ]);

  const fake = fakeMcBuild();
  let emitCalls = 0;
  const mcBuild: McBuild = {
    ...fake,
    emit: async (...args) => {
      emitCalls++;
      return fake.emit(...args);
    },
  };
  const session = createDesignSession({
    models,
    model: { provider: 'faux', modelId: faux.getModel().id },
    blueprintsRoot: root,
    workspaceRoot: base,
    storagePath: join(base, 'session.db'),
    sessionId: 'session-test',
    mcBuild,
    mc: () => '1.21.4',
  });
  const input: DesignInput = {
    sessionId: 'session-test',
    blueprintDir: blueprint.dir,
    blueprintId: blueprint.id,
    brief: '放一块石头',
    message: '放一块石头',
    revision: 1,
    signal: new AbortController().signal,
  };
  const result = await session.run(input);
  assert.ok(result != null);
  assert.equal(result.summary, '一个石头方块');
  assert.deepEqual(result.tags, ['stone', 'test']);
  assert.equal(result.reusable, true);
  assert.deepEqual(result.size, { x: 1, y: 1, z: 1 });
  assert.deepEqual(result.materials, { stone: 1 });
  assert.equal(emitCalls, 0, '交付材料取自 SELFCHECK，不再额外调用 emit');
  rmSync(base, { recursive: true, force: true });
});

test('设计会话：没有 SELFCHECK 结果时交卷被拒，不算交付', async () => {
  const base = mkdtempSync(join(tmpdir(), 'tc-design-no-selfcheck-'));
  const root = join(base, 'blueprints');
  const blueprint = createBlueprint(root, '没有自检', { mc: '1.21.4' });
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  let finishText = '';
  let emitCalls = 0;
  const fake = fakeMcBuild();
  const mcBuild: McBuild = {
    ...fake,
    build: async () => {
      const outcome = await fake.build('script.js', 'plan.schem', { mc: '1.21.4', cwd: blueprint.dir });
      if (!outcome.ok) throw new Error('假 build 不该失败');
      return {
        ok: true,
        summary: { ...outcome.summary, selfcheck: null },
        json: { ...outcome.json, selfcheck: null },
      };
    },
    emit: async (...args) => {
      emitCalls++;
      return fake.emit(...args);
    },
  };

  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('writeScript', { content: "builder.set(0, 0, 0, 'stone');" })], {
      stopReason: 'toolUse',
    }),
    fauxAssistantMessage([fauxToolCall('finish', { summary: '完成', tags: '', reusable: false })], {
      stopReason: 'toolUse',
    }),
    fauxAssistantMessage('交卷被拒，结束。'),
  ]);

  const session = createDesignSession({
    models,
    model: { provider: 'faux', modelId: faux.getModel().id },
    blueprintsRoot: root,
    workspaceRoot: base,
    storagePath: join(base, 'session.db'),
    sessionId: 'session-no-selfcheck',
    mcBuild,
    mc: () => '1.21.4',
    hooks: [
      hook(ToolTask, {
        afterTool: (call, result) => {
          if (call.name === 'finish')
            finishText = result.output?.map((part) => (part.type === 'text' ? part.text : '')).join('') ?? '';
          return undefined;
        },
      }),
    ],
  });
  const result = await session.run({
    sessionId: 'session-no-selfcheck',
    blueprintDir: blueprint.dir,
    blueprintId: blueprint.id,
    brief: '没有自检',
    message: '没有自检',
    revision: 1,
    signal: new AbortController().signal,
  });
  assert.equal(result, null, '没有 SELFCHECK 时不能产生交付');
  assert.match(finishText, /交卷失败：没有拿到 SELFCHECK 结果，先修脚本或重试编译。/);
  assert.equal(emitCalls, 0, '被拒时不调用 emit');
  rmSync(base, { recursive: true, force: true });
});

test('设计会话：不确定时先查 CLI 教程，并能完整拿到教程输出', async () => {
  const base = mkdtempSync(join(tmpdir(), 'tc-design-tutorial-'));
  const root = join(base, 'blueprints');
  const blueprint = createBlueprint(root, '查教程', { mc: '1.21.4' });
  const tutorial = 'overview  概览\nbuild  编译\npreview  相机';
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  let seen = '';
  let promptSeen = false;

  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('runMcBuild', { args: ['tutorial', '--list'] })], { stopReason: 'toolUse' }),
    fauxAssistantMessage([fauxToolCall('writeScript', { content: "builder.set(0, 0, 0, 'stone');" })], {
      stopReason: 'toolUse',
    }),
    fauxAssistantMessage([fauxToolCall('finish', { summary: '完成', tags: '', reusable: false })], {
      stopReason: 'toolUse',
    }),
  ]);

  const session = createDesignSession({
    models,
    model: { provider: 'faux', modelId: faux.getModel().id },
    blueprintsRoot: root,
    workspaceRoot: base,
    storagePath: join(base, 'session.db'),
    sessionId: 'session-tutorial',
    mcBuild: { ...fakeMcBuild(), run: async () => ({ code: 0, stdout: tutorial, stderr: '' }) },
    mc: () => '1.21.4',
    hooks: [
      hook(GenerationTask, {
        beforeRequest: (request) => {
          promptSeen = JSON.stringify(request.messages).includes('先查教程');
          return undefined;
        },
      }),
      hook(ToolTask, {
        afterTool: (call, result) => {
          if (call.name === 'runMcBuild')
            seen = result.output?.map((part) => (part.type === 'text' ? part.text : '')).join('') ?? '';
          return undefined;
        },
      }),
    ],
  });
  const result = await session.run({
    sessionId: 'session-tutorial',
    blueprintDir: blueprint.dir,
    blueprintId: blueprint.id,
    brief: '测试教程查询',
    message: '测试教程查询',
    revision: 1,
    signal: new AbortController().signal,
  });
  assert.ok(result != null);
  assert.equal(promptSeen, true, '系统提示必须要求不确定时先查教程');
  assert.ok(seen.includes(tutorial));
  rmSync(base, { recursive: true, force: true });
});

test('设计会话：SQLite 持久化后，第二次运行继续第一次对话', async () => {
  const base = mkdtempSync(join(tmpdir(), 'tc-design-persist-'));
  const root = join(base, 'blueprints');
  const blueprint = createBlueprint(root, '持久化小塔', { mc: '1.21.4' });
  const storagePath = join(base, 'session.db');
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  let secondRequest = '';

  const makeSession = () =>
    createDesignSession({
      models,
      model: { provider: 'faux', modelId: faux.getModel().id },
      blueprintsRoot: root,
      workspaceRoot: base,
      storagePath,
      sessionId: 'session-persist',
      mcBuild: fakeMcBuild(),
      mc: () => '1.21.4',
      hooks: [
        hook(GenerationTask, {
          beforeRequest: (request) => {
            secondRequest = JSON.stringify(request.messages);
            return undefined;
          },
        }),
      ],
    });
  const input = {
    sessionId: 'session-persist',
    blueprintDir: blueprint.dir,
    blueprintId: blueprint.id,
    brief: '放一块石头',
    message: '放一块石头',
    revision: 1,
    signal: new AbortController().signal,
  };

  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('writeScript', { content: "builder.set(0, 0, 0, 'stone');" })], {
      stopReason: 'toolUse',
    }),
    fauxAssistantMessage([fauxToolCall('finish', { summary: '第一次交付', tags: '', reusable: false })], {
      stopReason: 'toolUse',
    }),
  ]);
  const first = await makeSession().run(input);
  assert.equal(first?.summary, '第一次交付');

  faux.setResponses([
    fauxAssistantMessage(
      [fauxToolCall('writeScript', { content: "builder.set(0, 0, 0, 'stone'); builder.set(1, 0, 0, 'stone');" })],
      { stopReason: 'toolUse' },
    ),
    fauxAssistantMessage([fauxToolCall('finish', { summary: '第二次交付', tags: '', reusable: false })], {
      stopReason: 'toolUse',
    }),
  ]);
  const second = await makeSession().run({ ...input, brief: '', message: '在旁边再加一块石头', revision: 2 });
  assert.equal(second?.summary, '第二次交付');
  assert.ok(secondRequest.includes('放一块石头'), '第二次请求必须保留第一次需求');
  assert.ok(secondRequest.includes('第一次交付'), '第二次请求必须保留第一次交付记录');
  rmSync(base, { recursive: true, force: true });
});

test('设计会话：build 工具回执自动附加 manifest 声明的视图图片', async () => {
  const base = mkdtempSync(join(tmpdir(), 'tc-design-build-images-'));
  const root = join(base, 'blueprints');
  const blueprint = createBlueprint(root, '带图建筑', { mc: '1.21.4' });
  const pngPath = join(base, 'south.png');
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02, 0x03]);
  writeFileSync(pngPath, bytes);
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const seenArgv: string[][] = [];
  let output: readonly { type: string; text?: string; data?: string; mimeType?: string }[] = [];

  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('writeScript', { content: "builder.set(0, 0, 0, 'stone');" })], {
      stopReason: 'toolUse',
    }),
    fauxAssistantMessage(
      [
        fauxToolCall('runMcBuild', {
          args: ['build', 'script.js', '-o', 'plan.schem', '--mc', '1.21.4', '--views', 'south', '--json'],
        }),
      ],
      { stopReason: 'toolUse' },
    ),
    fauxAssistantMessage([fauxToolCall('finish', { summary: '完成', tags: '', reusable: false })], {
      stopReason: 'toolUse',
    }),
  ]);

  const session = createDesignSession({
    models,
    model: { provider: 'faux', modelId: faux.getModel().id },
    blueprintsRoot: root,
    workspaceRoot: base,
    storagePath: join(base, 'session.db'),
    sessionId: 'session-build-images',
    mcBuild: {
      ...fakeMcBuild(),
      run: async (argv) => {
        seenArgv.push([...argv]);
        const manifestIndex = argv.indexOf('--manifest');
        assert.ok(manifestIndex >= 0, 'build 必须追加 --manifest');
        const manifestPath = argv[manifestIndex + 1];
        writeFileSync(manifestPath, JSON.stringify({ selfcheck: { images: [{ view: 'south', path: pngPath }] } }));
        return { code: 0, stdout: 'OK build → plan.schem', stderr: '' };
      },
    },
    mc: () => '1.21.4',
    hooks: [
      hook(ToolTask, {
        afterTool: (call, result) => {
          if (call.name === 'runMcBuild') output = result.output ?? [];
          return undefined;
        },
      }),
    ],
  });

  const result = await session.run({
    sessionId: 'session-build-images',
    blueprintDir: blueprint.dir,
    blueprintId: blueprint.id,
    brief: '带图建筑',
    message: '带图建筑',
    revision: 1,
    signal: new AbortController().signal,
  });
  assert.ok(result != null);
  assert.equal(seenArgv[0][0], 'build');
  assert.equal(seenArgv[0][1], '--manifest');
  assert.match(seenArgv[0][2] ?? '', /mc-build-manifest-[0-9a-f]+\.json$/);
  assert.deepEqual(seenArgv[0].slice(3), [
    'script.js',
    '-o',
    'plan.schem',
    '--mc',
    '1.21.4',
    '--views',
    'south',
    '--json',
  ]);
  assert.equal(output.length, 3, '回执应为文本 + 图片说明 + 图片');
  assert.equal(output[0].type, 'text');
  assert.equal(output[0].text, '退出码 0\nOK build → plan.schem');
  assert.equal(output[1].type, 'text');
  assert.equal(output[1].text, '图片：south');
  assert.equal(output[2].type, 'image');
  assert.equal(output[2].data, bytes.toString('base64'));
  assert.equal(output[2].mimeType, 'image/png');
  for (const part of output) {
    if (part.type === 'text') {
      assert.ok(!part.text!.includes(pngPath), '回执文本不能包含图片绝对路径');
      assert.ok(!part.text!.includes(base), '回执文本不能包含工作区绝对路径');
    }
  }
  rmSync(base, { recursive: true, force: true });
});

test('设计会话：preview 工具回执自动附加 shots 图片并以文件名作说明', async () => {
  const base = mkdtempSync(join(tmpdir(), 'tc-design-preview-images-'));
  const root = join(base, 'blueprints');
  const blueprint = createBlueprint(root, '预览带图', { mc: '1.21.4' });
  const pngPath = join(base, 'preview-crop.png');
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x04, 0x05, 0x06]);
  writeFileSync(pngPath, bytes);
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const seenArgv: string[][] = [];
  let output: readonly { type: string; text?: string; data?: string; mimeType?: string }[] = [];

  faux.setResponses([
    fauxAssistantMessage(
      [fauxToolCall('runMcBuild', { args: ['preview', 'plan.schem', '--view', 'south', '--crop', '0,0,16,16'] })],
      { stopReason: 'toolUse' },
    ),
    fauxAssistantMessage([fauxToolCall('finish', { summary: '完成', tags: '', reusable: false })], {
      stopReason: 'toolUse',
    }),
  ]);

  const session = createDesignSession({
    models,
    model: { provider: 'faux', modelId: faux.getModel().id },
    blueprintsRoot: root,
    workspaceRoot: base,
    storagePath: join(base, 'session.db'),
    sessionId: 'session-preview-images',
    mcBuild: {
      ...fakeMcBuild(),
      run: async (argv) => {
        seenArgv.push([...argv]);
        const manifestIndex = argv.indexOf('--manifest');
        assert.ok(manifestIndex >= 0, 'preview 必须追加 --manifest');
        const manifestPath = argv[manifestIndex + 1];
        writeFileSync(manifestPath, JSON.stringify({ shots: [{ path: pngPath }] }));
        return { code: 0, stdout: 'OK preview', stderr: '' };
      },
    },
    mc: () => '1.21.4',
    hooks: [
      hook(ToolTask, {
        afterTool: (call, result) => {
          if (call.name === 'runMcBuild') output = result.output ?? [];
          return undefined;
        },
      }),
    ],
  });

  const result = await session.run({
    sessionId: 'session-preview-images',
    blueprintDir: blueprint.dir,
    blueprintId: blueprint.id,
    brief: '预览带图',
    message: '预览带图',
    revision: 1,
    signal: new AbortController().signal,
  });
  assert.ok(result != null);
  assert.equal(seenArgv[0][0], 'preview');
  assert.equal(seenArgv[0][1], '--manifest');
  assert.match(seenArgv[0][2] ?? '', /mc-build-manifest-[0-9a-f]+\.json$/);
  assert.deepEqual(seenArgv[0].slice(3), ['plan.schem', '--view', 'south', '--crop', '0,0,16,16']);
  assert.equal(output.length, 3, '回执应为文本 + 图片说明 + 图片');
  assert.equal(output[0].type, 'text');
  assert.equal(output[0].text, '退出码 0\nOK preview');
  assert.equal(output[1].type, 'text');
  assert.equal(output[1].text, `图片：${basename(pngPath)}`);
  assert.equal(output[2].type, 'image');
  assert.equal(output[2].data, bytes.toString('base64'));
  assert.equal(output[2].mimeType, 'image/png');
  rmSync(base, { recursive: true, force: true });
});

test('设计会话：manifest 相对路径按蓝图目录解析，缺失图片在回执末尾提示标签', async () => {
  const base = mkdtempSync(join(tmpdir(), 'tc-design-relative-images-'));
  const root = join(base, 'blueprints');
  const blueprint = createBlueprint(root, '相对路径带图', { mc: '1.21.4' });
  const pngPath = join(blueprint.dir, 'south.png');
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x07, 0x08]);
  writeFileSync(pngPath, bytes);
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  let output: readonly { type: string; text?: string; data?: string; mimeType?: string }[] = [];

  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('writeScript', { content: "builder.set(0, 0, 0, 'stone');" })], {
      stopReason: 'toolUse',
    }),
    fauxAssistantMessage(
      [
        fauxToolCall('runMcBuild', {
          args: ['build', 'script.js', '-o', 'plan.schem', '--mc', '1.21.4', '--json'],
        }),
      ],
      { stopReason: 'toolUse' },
    ),
    fauxAssistantMessage([fauxToolCall('finish', { summary: '完成', tags: '', reusable: false })], {
      stopReason: 'toolUse',
    }),
  ]);

  const session = createDesignSession({
    models,
    model: { provider: 'faux', modelId: faux.getModel().id },
    blueprintsRoot: root,
    workspaceRoot: base,
    storagePath: join(base, 'session.db'),
    sessionId: 'session-relative-images',
    mcBuild: {
      ...fakeMcBuild(),
      run: async (argv) => {
        const manifestIndex = argv.indexOf('--manifest');
        const manifestPath = argv[manifestIndex + 1];
        writeFileSync(
          manifestPath,
          JSON.stringify({
            selfcheck: {
              images: [
                { view: 'main', path: 'missing-main.png' },
                { view: 'south', path: 'south.png' },
                { path: 'gone.png' },
              ],
            },
          }),
        );
        return { code: 0, stdout: 'OK build → plan.schem', stderr: '' };
      },
    },
    mc: () => '1.21.4',
    hooks: [
      hook(ToolTask, {
        afterTool: (call, result) => {
          if (call.name === 'runMcBuild') output = result.output ?? [];
          return undefined;
        },
      }),
    ],
  });

  const result = await session.run({
    sessionId: 'session-relative-images',
    blueprintDir: blueprint.dir,
    blueprintId: blueprint.id,
    brief: '相对路径带图',
    message: '相对路径带图',
    revision: 1,
    signal: new AbortController().signal,
  });
  assert.ok(result != null);
  assert.equal(output.length, 3, '回执应为文本 + 图片说明 + 图片');
  assert.equal(output[0].text, '退出码 0\nOK build → plan.schem\n[提示] 以下图片读不到：main、gone.png');
  assert.equal(output[1].text, '图片：south');
  assert.equal(output[2].data, bytes.toString('base64'));
  for (const part of output) {
    if (part.type === 'text') {
      assert.ok(!part.text!.includes(base), '回执文本不能包含工作区绝对路径');
      assert.ok(!part.text!.includes('missing-main.png'), '缺失提示只写标签不写路径');
      assert.ok(!part.text!.includes('south.png'), '已附图片说明只写视角名');
    }
  }
  rmSync(base, { recursive: true, force: true });
});

test('设计会话：调用方传入 --manifest 被明确拒绝，不启动子进程', async () => {
  const base = mkdtempSync(join(tmpdir(), 'tc-design-manifest-guard-'));
  const root = join(base, 'blueprints');
  const blueprint = createBlueprint(root, '拒绝 manifest', { mc: '1.21.4' });
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const seen: string[] = [];
  let runCalls = 0;
  const fake = fakeMcBuild();

  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('writeScript', { content: "builder.set(0, 0, 0, 'stone');" })], {
      stopReason: 'toolUse',
    }),
    fauxAssistantMessage(
      [
        fauxToolCall('runMcBuild', {
          args: ['build', 'script.js', '-o', 'plan.schem', '--manifest', '/tmp/evil.json'],
        }),
      ],
      { stopReason: 'toolUse' },
    ),
    fauxAssistantMessage(
      [
        fauxToolCall('runMcBuild', {
          args: ['preview', 'plan.schem', '--manifest', 'x.json'],
        }),
      ],
      { stopReason: 'toolUse' },
    ),
    fauxAssistantMessage(
      [
        fauxToolCall('runMcBuild', {
          args: ['build', '--manifest=/tmp/evil.json'],
        }),
      ],
      { stopReason: 'toolUse' },
    ),
    fauxAssistantMessage([fauxToolCall('finish', { summary: '完成', tags: '', reusable: false })], {
      stopReason: 'toolUse',
    }),
  ]);

  const session = createDesignSession({
    models,
    model: { provider: 'faux', modelId: faux.getModel().id },
    blueprintsRoot: root,
    workspaceRoot: base,
    storagePath: join(base, 'session.db'),
    sessionId: 'session-manifest-guard',
    mcBuild: {
      ...fake,
      run: async (argv, cwd) => {
        runCalls++;
        return fake.run(argv, cwd);
      },
    },
    mc: () => '1.21.4',
    hooks: [
      hook(ToolTask, {
        afterTool: (call, result) => {
          if (call.name === 'runMcBuild')
            seen.push(result.output?.map((part) => (part.type === 'text' ? part.text : '')).join('') ?? '');
          return undefined;
        },
      }),
    ],
  });

  const result = await session.run({
    sessionId: 'session-manifest-guard',
    blueprintDir: blueprint.dir,
    blueprintId: blueprint.id,
    brief: '拒绝 manifest',
    message: '拒绝 manifest',
    revision: 1,
    signal: new AbortController().signal,
  });
  assert.ok(result != null);
  assert.equal(runCalls, 0, '被拒的调用不能启动 mc-build 子进程');
  assert.equal(seen.length, 3);
  for (const text of seen) {
    assert.match(text, /--manifest 由系统内部使用，不能传入/);
  }
  rmSync(base, { recursive: true, force: true });
});

test('设计会话：工具表与提示词不再提供 viewImage，也不再区分模型是否支持图片', async () => {
  const base = mkdtempSync(join(tmpdir(), 'tc-design-no-vision-'));
  const root = join(base, 'blueprints');
  const blueprint = createBlueprint(root, '无视图工具', { mc: '1.21.4' });
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const toolNames = new Set<string>();
  const toolDescriptions = new Map<string, string>();
  let systemText = '';

  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('writeScript', { content: "builder.set(0, 0, 0, 'stone');" })], {
      stopReason: 'toolUse',
    }),
    fauxAssistantMessage([fauxToolCall('finish', { summary: '完成', tags: '', reusable: false })], {
      stopReason: 'toolUse',
    }),
  ]);

  const session = createDesignSession({
    models,
    model: { provider: 'faux', modelId: faux.getModel().id },
    blueprintsRoot: root,
    workspaceRoot: base,
    storagePath: join(base, 'session.db'),
    sessionId: 'session-no-vision',
    mcBuild: fakeMcBuild(),
    mc: () => '1.21.4',
    hooks: [
      hook(GenerationTask, {
        beforeRequest: (request) => {
          for (const message of request.messages) {
            if (message.role !== 'system') continue;
            for (const tool of message.toolsAdded ?? []) {
              toolNames.add(tool.name);
              toolDescriptions.set(tool.name, tool.description ?? '');
            }
            systemText +=
              typeof message.content === 'string' ? message.content : message.content.map((part) => part.text).join('');
            if (message.sections != null) {
              for (const section of Object.values(message.sections)) {
                if (section != null) systemText += section;
              }
            }
          }
          return undefined;
        },
      }),
    ],
  });

  const result = await session.run({
    sessionId: 'session-no-vision',
    blueprintDir: blueprint.dir,
    blueprintId: blueprint.id,
    brief: '无视图工具',
    message: '无视图工具',
    revision: 1,
    signal: new AbortController().signal,
  });
  assert.ok(result != null);
  assert.equal(toolNames.has('viewImage'), false, '工具表不能再包含 viewImage');
  assert.deepEqual(
    [...toolNames].sort(),
    ['finish', 'listBlueprints', 'readScript', 'runMcBuild', 'writeScript'],
    '工具表应固定为五个窄工具',
  );
  const runMcBuildDescription = toolDescriptions.get('runMcBuild') ?? '';
  assert.ok(runMcBuildDescription.includes('调用方参数原样保留'), 'runMcBuild 说明应写明参数原样保留');
  assert.ok(
    runMcBuildDescription.includes('系统内部会注入 --manifest 以读取 build/preview 产出图片'),
    'runMcBuild 说明应写明系统注入 --manifest 读取 build/preview 图片',
  );
  assert.ok(
    runMcBuildDescription.includes('--manifest 保留给系统，调用方传入会被拒绝'),
    'runMcBuild 说明应写明调用方传入 --manifest 会被拒绝',
  );
  assert.equal(runMcBuildDescription.includes('参数原样透传'), false, 'runMcBuild 说明不再声称完全原样透传');
  assert.ok(systemText.includes('先查教程'), '提示词保留先查教程的工作方式');
  assert.ok(systemText.includes('直接附在工具结果里'), '提示词说明 build/preview 图片会直接附图');
  assert.ok(systemText.includes('直接看图判断'), '提示词要求直接看图判断');
  assert.equal(systemText.includes('不支持图片输入'), false, '提示词不再出现不支持图片输入的分支');
  rmSync(base, { recursive: true, force: true });
});

test('设计会话：mc-build 的 stdout/stderr 超过旧上限仍完整返回', async () => {
  const base = mkdtempSync(join(tmpdir(), 'tc-design-full-'));
  const root = join(base, 'blueprints');
  const blueprint = createBlueprint(root, '长输出', { mc: '1.21.4' });
  const stdout = 'a'.repeat(13_000);
  const stderr = 'b'.repeat(5_000);
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  let seen = '';

  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('writeScript', { content: "builder.set(0, 0, 0, 'stone');" })], {
      stopReason: 'toolUse',
    }),
    fauxAssistantMessage([fauxToolCall('runMcBuild', { args: ['build', 'script.js', '-o', 'plan.schem', '--json'] })], {
      stopReason: 'toolUse',
    }),
    fauxAssistantMessage([fauxToolCall('finish', { summary: '完成', tags: '', reusable: false })], {
      stopReason: 'toolUse',
    }),
  ]);

  const session = createDesignSession({
    models,
    model: { provider: 'faux', modelId: faux.getModel().id },
    blueprintsRoot: root,
    workspaceRoot: base,
    storagePath: join(base, 'session.db'),
    sessionId: 'session-long-output',
    mcBuild: { ...fakeMcBuild(), run: async () => ({ code: 0, stdout, stderr }) },
    mc: () => '1.21.4',
    hooks: [
      hook(ToolTask, {
        afterTool: (call, result) => {
          if (call.name === 'runMcBuild')
            seen = result.output?.map((part) => (part.type === 'text' ? part.text : '')).join('') ?? '';
          return undefined;
        },
      }),
    ],
  });
  const result = await session.run({
    sessionId: 'session-long-output',
    blueprintDir: blueprint.dir,
    blueprintId: blueprint.id,
    brief: '测试长输出',
    message: '测试长输出',
    revision: 1,
    signal: new AbortController().signal,
  });
  assert.ok(result != null);
  assert.ok(seen.includes(stdout));
  assert.ok(seen.includes(stderr));
  rmSync(base, { recursive: true, force: true });
});

test('设计会话：压缩策略按模型窗口推导，小窗口会话会触发压缩', async () => {
  const base = mkdtempSync(join(tmpdir(), 'tc-design-compact-'));
  const root = join(base, 'blueprints');
  const blueprint = createBlueprint(root, '压缩塔', { mc: '1.21.4' });
  const storagePath = join(base, 'session.db');
  const faux = fauxProvider({ models: [{ id: 'faux-small', contextWindow: 1_000, maxTokens: 200 }] });
  const models = createModels();
  models.setProvider(faux.provider);
  let compacted = false;
  const makeSession = () =>
    createDesignSession({
      models,
      model: { provider: 'faux', modelId: 'faux-small' },
      blueprintsRoot: root,
      workspaceRoot: base,
      storagePath,
      sessionId: 'session-compact',
      mcBuild: fakeMcBuild(),
      mc: () => '1.21.4',
      hooks: [
        hook(CompactionTask, {
          beforeCompact: () => {
            compacted = true;
            return undefined;
          },
        }),
      ],
    });
  const input = {
    sessionId: 'session-compact',
    blueprintDir: blueprint.dir,
    blueprintId: blueprint.id,
    brief: '放一块石头',
    message: '放一块石头',
    revision: 1,
    signal: new AbortController().signal,
  };
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('writeScript', { content: "builder.set(0, 0, 0, 'stone');" })], {
      stopReason: 'toolUse',
    }),
    fauxAssistantMessage([fauxToolCall('finish', { summary: '第一次交付', tags: '', reusable: false })], {
      stopReason: 'toolUse',
    }),
  ]);
  assert.equal((await makeSession().run(input))?.summary, '第一次交付');
  faux.setResponses([
    fauxAssistantMessage('## Goal\n继续'),
    fauxAssistantMessage([fauxToolCall('writeScript', { content: "builder.set(0, 0, 0, 'stone');" })], {
      stopReason: 'toolUse',
    }),
    fauxAssistantMessage([fauxToolCall('finish', { summary: '第二次交付', tags: '', reusable: false })], {
      stopReason: 'toolUse',
    }),
  ]);
  const second = await makeSession().run({ ...input, message: '继续'.repeat(20_000), revision: 2 });
  assert.equal(second?.summary, '第二次交付');
  assert.equal(compacted, true, '建筑子会话使用按窗口推导的压缩策略并触发压缩');
  rmSync(base, { recursive: true, force: true });
});
