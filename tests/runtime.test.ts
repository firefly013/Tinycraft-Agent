/** 运行时装配：会话、hooks 与动态尾巴。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { CompactionTask, MemoryStorage, UsageDoc, hook } from '@earendil-works/pi-durable';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { openRuntime } from '../src/agent/runtime.ts';
import { createIntakeDeps } from '../src/agent/bridge.ts';
import { runnerTools } from '../src/agent/loop.ts';
import { Runner } from '../src/agent/runner.ts';
import type { Body } from '../src/agent/runner.ts';
import type { ToolDeclaration } from '../src/shared/tools.ts';

async function setup(): Promise<{
  runtime: Awaited<ReturnType<typeof openRuntime>>;
  faux: ReturnType<typeof fauxProvider>;
  models: ReturnType<typeof createModels>;
}> {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const runtime = await openRuntime({
    models,
    model: { provider: 'faux', modelId: faux.getModel().id },
    storage: new MemoryStorage(),
    systemPrompt: () => '你是 Minecraft 机器人。',
    tail: () => '## 世界快照\n位置 (0,64,0)',
  });
  return { runtime, faux, models };
}

test('尾巴带图：有截图时作为 image part 附在请求里', async () => {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const runtime = await openRuntime({
    models,
    model: { provider: 'faux', modelId: faux.getModel().id },
    storage: new MemoryStorage(),
    systemPrompt: () => '你是机器人。',
    tail: () => '## 世界快照\n位置 (0,64,0)',
    image: async () => 'QUJD',
  });

  let last: any = null;
  faux.setResponses([
    (context: any) => {
      last = context.messages[context.messages.length - 1];
      return fauxAssistantMessage('收到');
    },
  ]);
  await (
    await runtime.conversation.submit({ type: 'input', content: '你好' }, BACKGROUND_CONTEXT)
  ).wait(BACKGROUND_CONTEXT);

  assert.ok(Array.isArray(last.content), '有图时 content 应该是消息数组');
  const image = last.content.find((part: { type: string }) => part.type === 'image');
  assert.equal(image?.data, 'QUJD');
  assert.equal(image?.mimeType, 'image/jpeg');
  const text = last.content.find((part: { type: string }) => part.type === 'text');
  assert.match(text?.text ?? '', /## 世界快照/);
  await runtime.close();
});

test('faux 模型答一句话：一整轮跑通', async () => {
  const { runtime, faux } = await setup();
  faux.setResponses([fauxAssistantMessage('你好，我是机器人')]);
  const settled = await (
    await runtime.conversation.submit({ type: 'input', content: '你好' }, BACKGROUND_CONTEXT)
  ).wait(BACKGROUND_CONTEXT);
  assert.equal(settled.status, 'done');
  assert.equal(faux.state.callCount, 1);
  await runtime.close();
});

test('动态尾巴作为最后一条 user 消息送达（但不落 transcript）', async () => {
  const { runtime, faux } = await setup();
  faux.setResponses([
    (context) => {
      const last = context.messages.at(-1);
      assert.ok(JSON.stringify(last).includes('世界快照'), '最后一条消息应是世界快照');
      return fauxAssistantMessage('看到了');
    },
  ]);
  const settled = await (
    await runtime.conversation.submit({ type: 'input', content: '现在在哪' }, BACKGROUND_CONTEXT)
  ).wait(BACKGROUND_CONTEXT);
  assert.equal(settled.status, 'done');
  await runtime.close();
});

test('L2 写入：不唤醒模型，但下一次请求看得到', async () => {
  const { runtime, faux } = await setup();
  const deps = createIntakeDeps(runtime.conversation);

  faux.setResponses([fauxAssistantMessage('第一轮完成')]);
  await (
    await runtime.conversation.submit({ type: 'input', content: '开始' }, BACKGROUND_CONTEXT)
  ).wait(BACKGROUND_CONTEXT);
  assert.equal(faux.state.callCount, 1);

  await deps.write([], '背包里多了 3 个圆石');
  assert.equal(faux.state.callCount, 1, '写入不许叫醒模型');

  faux.setResponses([
    (context) => {
      assert.ok(JSON.stringify(context.messages).includes('背包里多了 3 个圆石'), '写入应进下一轮上下文');
      return fauxAssistantMessage('收到');
    },
  ]);
  await (
    await runtime.conversation.submit({ type: 'input', content: '继续' }, BACKGROUND_CONTEXT)
  ).wait(BACKGROUND_CONTEXT);
  assert.equal(faux.state.callCount, 2);
  await runtime.close();
});

class ImmediateBody implements Body {
  calls: Array<{ name: string; args: Record<string, unknown> }> = [];

  execute(name: string, args: Record<string, unknown>): Promise<{ text: string }> {
    this.calls.push({ name, args });
    return Promise.resolve({ text: `挖掉了 (${String(args.x)},${String(args.y)},${String(args.z)})` });
  }

  cancel(): void {}
}

test('端到端：模型调工具 → 控制面 → 身体 → 结果回模型 → 第二轮回答', async () => {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);

  const declarations: readonly ToolDeclaration[] = [
    {
      name: 'mineBlock',
      description: '挖一格方块',
      action: true,
      params: { x: { type: 'int' }, y: { type: 'int' }, z: { type: 'int' } },
    },
  ];

  const body = new ImmediateBody();
  let runner: Runner | null = null;

  const runtime = await openRuntime({
    models,
    model: { provider: 'faux', modelId: faux.getModel().id },
    storage: new MemoryStorage(),
    systemPrompt: () => '你是一个 Minecraft 机器人。',
    tools: runnerTools(
      {
        tool: (name, args) => (runner == null ? Promise.resolve({ text: '还没准备好' }) : runner.tool(name, args)),
      },
      declarations,
    ),
  });
  runner = new Runner({ tools: declarations, body, deps: createIntakeDeps(runtime.conversation) });

  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('mineBlock', { x: 1, y: 2, z: 3 })], { stopReason: 'toolUse' }),
    (context) => {
      assert.ok(JSON.stringify(context.messages).includes('挖掉了 (1,2,3)'), '工具结果应回到模型上下文');
      return fauxAssistantMessage('挖完了，还挖吗？');
    },
  ]);

  const settled = await (
    await runtime.conversation.submit({ type: 'input', content: '挖一块石头' }, BACKGROUND_CONTEXT)
  ).wait(BACKGROUND_CONTEXT);

  assert.equal(settled.status, 'done');
  assert.equal(body.calls.length, 1);
  assert.equal(body.calls[0]?.name, 'mineBlock');
  assert.deepEqual(body.calls[0]?.args, { x: 1, y: 2, z: 3 });
  // accepted 结束了第一轮；完成事件开第二轮，等它落定再断言。
  for (let i = 0; i < 200 && faux.state.callCount < 2; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(faux.state.callCount, 2);
  assert.match(runner.describe(), /body=idle/);
  await runtime.close();
});

test('压缩设置确实接入会话：小窗口触发自定义摘要并保留摘要；COMPACT=off 关闭压缩', async () => {
  const run = async (compaction: { enabled: boolean }) => {
    const faux = fauxProvider({ models: [{ id: 'faux-small', contextWindow: 1_000, maxTokens: 200 }] });
    const models = createModels();
    models.setProvider(faux.provider);
    let compacted = false;
    const runtime = await openRuntime({
      models,
      model: { provider: 'faux', modelId: 'faux-small' },
      storage: new MemoryStorage(),
      systemPrompt: () => '你是机器人。',
      compaction: { enabled: compaction.enabled, reserveTokens: 200, keepRecentTokens: 100, backgroundTokens: 0 },
      hooks: [
        hook(CompactionTask, {
          beforeCompact: () => {
            compacted = true;
            return undefined;
          },
        }),
      ],
    });
    const seen: string[] = [];
    faux.setResponses([
      fauxAssistantMessage('第一轮完成'),
      fauxAssistantMessage('SUMMARY-MARKER'),
      (context) => {
        seen.push(JSON.stringify(context.messages));
        return fauxAssistantMessage('第二轮完成');
      },
    ]);
    await (
      await runtime.conversation.submit({ type: 'input', content: '第一句' }, BACKGROUND_CONTEXT)
    ).wait(BACKGROUND_CONTEXT);
    await (
      await runtime.conversation.submit({ type: 'input', content: '长'.repeat(4000) }, BACKGROUND_CONTEXT)
    ).wait(BACKGROUND_CONTEXT);
    const usage = await runtime.harness.snapshot(UsageDoc, runtime.conversation.id, BACKGROUND_CONTEXT);
    await runtime.close();
    return { compacted, seen, calls: faux.state.callCount, usage };
  };

  const on = await run({ enabled: true });
  assert.equal(on.compacted, true, '压缩设置生效并触发压缩');
  assert.equal(on.calls, 3, '摘要模型调用一次 + 两轮正常回答');
  assert.match(on.seen[0] ?? '', /SUMMARY-MARKER/, '摘要进入后续模型上下文');
  assert.ok(on.usage?.models['faux/faux-small'] != null, '摘要用量记入会话用量账本');

  const off = await run({ enabled: false });
  assert.equal(off.compacted, false, 'COMPACT=off 关闭压缩');
  assert.equal(off.calls, 2);
});

test('压缩摘要失败：返回拒绝、上报错误且不回落内置截断摘要器', async () => {
  const faux = fauxProvider({ models: [{ id: 'faux-small', contextWindow: 1_000, maxTokens: 200 }] });
  const models = createModels();
  models.setProvider(faux.provider);
  const errors: string[] = [];
  const runtime = await openRuntime({
    models,
    model: { provider: 'faux', modelId: 'faux-small' },
    storage: new MemoryStorage(),
    systemPrompt: () => '你是机器人。',
    compaction: { enabled: true, reserveTokens: 200, keepRecentTokens: 100, backgroundTokens: 0 },
    onCompactionError: (error) => errors.push(error.message),
  });
  let seen = '';
  faux.setResponses([
    fauxAssistantMessage('第一轮完成'),
    fauxAssistantMessage('半截摘要', { stopReason: 'length' }),
    (context) => {
      seen = JSON.stringify(context.messages);
      return fauxAssistantMessage('第二轮完成');
    },
  ]);
  await (
    await runtime.conversation.submit({ type: 'input', content: '第一句' }, BACKGROUND_CONTEXT)
  ).wait(BACKGROUND_CONTEXT);
  await (
    await runtime.conversation.submit({ type: 'input', content: '长'.repeat(4000) }, BACKGROUND_CONTEXT)
  ).wait(BACKGROUND_CONTEXT);
  await runtime.close();
  assert.equal(errors.length, 1);
  assert.match(errors[0] ?? '', /上限|不完整/);
  assert.ok(!seen.includes('The conversation history before this point was compacted'), '没有落半截摘要');
  assert.ok(seen.includes('第一轮完成'), '压缩被拒绝后原上下文保持原样');
});

test('桥接：写入不唤醒；唤醒用继续运行且事件文本只出现一次', async () => {
  const { runtime, faux } = await setup();
  const deps = createIntakeDeps(runtime.conversation);
  let seen = '';
  faux.setResponses([
    (context) => {
      seen = JSON.stringify(context.messages);
      return fauxAssistantMessage('收到');
    },
  ]);
  await deps.write([], '事件甲');
  assert.equal(faux.state.callCount, 0, '写入本身不唤醒模型');
  const attempt = await deps.wake();
  assert.equal(attempt?.started, true);
  assert.equal(await attempt?.settled, 'done');
  assert.equal(faux.state.callCount, 1);
  assert.equal((seen.match(/事件甲/g) ?? []).length, 1, '事件只出现一次');
  await runtime.close();
});

test('桥接：会话忙时唤醒等待空闲；空闲后重试可看到排队写入的事件', async () => {
  const { runtime, faux } = await setup();
  const deps = createIntakeDeps(runtime.conversation);
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  faux.setResponses([
    async () => {
      await gate;
      return fauxAssistantMessage('忙完了');
    },
    (context) => {
      const text = JSON.stringify(context.messages);
      assert.equal((text.match(/事件乙/g) ?? []).length, 1);
      return fauxAssistantMessage('看到了');
    },
  ]);
  const running = await runtime.conversation.submit({ type: 'input', content: '第一轮' }, BACKGROUND_CONTEXT);
  const writePromise = deps.write([], '事件乙');
  await Promise.race([
    writePromise,
    new Promise<void>((_, reject) => setTimeout(() => reject(new Error('写入在请求进行中被阻塞')), 500)),
  ]);
  const attempt = await deps.wake();
  assert.equal(attempt?.started, false, '会话忙时不强行继续运行');
  release();
  await running.wait(BACKGROUND_CONTEXT);
  assert.equal(await attempt?.settled, 'idle');
  const second = await deps.wake();
  assert.equal(second?.started, true);
  assert.equal(await second?.settled, 'done');
  await runtime.close();
});
