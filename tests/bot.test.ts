/** 完整装配：模型 ↔ 工具 ↔ 身体 ↔ 公聊的端到端行为。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { MemoryStorage } from '@earendil-works/pi-durable';
import type { Storage } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { splitChatText, startBaseline, withToolChoice } from '../src/agent/bot.ts';
import type { Baseline, BuildingBridge } from '../src/agent/bot.ts';
import type { BlueprintListFilter } from '../src/agent/blueprint_list.ts';
import { startupKickoff } from '../src/agent/goal.ts';
import type { ReflexSpec } from '../src/core/reflex.ts';

class FakeBody {
  calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  private readonly goal: { value: string | null };

  constructor(goal: { value: string | null }) {
    this.goal = goal;
  }

  snapshot(): string {
    return `## 世界快照\n位置 (0, 64, 0) 主世界\n目标：${this.goal.value ?? '（无）'}`;
  }

  execute(name: string, args: Record<string, unknown>): Promise<{ text: string }> {
    this.calls.push({ name, args });
    return Promise.resolve({ text: `身体执行了 ${name}` });
  }

  cancel(): void {}
}

async function setup(
  storage: Storage = new MemoryStorage(),
  building?: BuildingBridge,
  reflexes?: readonly ReflexSpec[],
): Promise<{
  faux: ReturnType<typeof fauxProvider>;
  body: FakeBody;
  said: string[];
  goal: { value: string | null };
  start: () => Promise<Baseline>;
}> {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const said: string[] = [];
  const goal: { value: string | null } = { value: null };
  const body = new FakeBody(goal);
  const start = (): Promise<Baseline> =>
    startBaseline({
      models,
      model: { provider: 'faux', modelId: faux.getModel().id },
      storage,
      body,
      systemPrompt: '你是 Minecraft 机器人。',
      goal,
      say: (text) => said.push(text),
      ...(building == null ? {} : { building }),
      ...(reflexes == null ? {} : { reflexes }),
    });
  return { faux, body, said, goal, start };
}

const idle = (baseline: Baseline): Promise<void> => baseline.conversation.waitForIdle(BACKGROUND_CONTEXT);

const waitFor = async (check: () => boolean, timeoutMs = 2000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('waitFor 超时');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

test('完整装配：模型调工具 → 身体 → 结果回模型 → 第二轮回答', async () => {
  const { faux, body, start } = await setup();
  const baseline = await start();

  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('mineBlock', { x: 1, y: 2, z: 3, descriptions: '挖掉这块石头' })], {
      stopReason: 'toolUse',
    }),
    (context) => {
      assert.ok(JSON.stringify(context.messages).includes('身体执行了 mineBlock'));
      return fauxAssistantMessage('挖好了');
    },
  ]);

  await baseline.kick('挖一块石头');
  await waitFor(() => faux.state.callCount === 2);
  await idle(baseline);

  assert.equal(body.calls.length, 1);
  assert.deepEqual(body.calls[0]?.args, { x: 1, y: 2, z: 3, descriptions: '挖掉这块石头' });
  assert.equal(faux.state.callCount, 2);
  await baseline.close();
});

test('项目规范：每轮请求动态附加，改了文件下一轮立刻生效', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rules-'));
  try {
    writeFileSync(join(dir, 'AGENTS.md'), '规则一\n', 'utf8');
    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);
    const goal: { value: string | null } = { value: null };
    const body = new FakeBody(goal);
    const baseline = await startBaseline({
      models,
      model: { provider: 'faux', modelId: faux.getModel().id },
      storage: new MemoryStorage(),
      body,
      systemPrompt: '你是 Minecraft 机器人。',
      projectRoot: dir,
      goal,
      say: () => {},
    });
    const seen: string[] = [];
    faux.setResponses([
      (context) => {
        seen.push(JSON.stringify(context.messages));
        return fauxAssistantMessage('一');
      },
      (context) => {
        seen.push(JSON.stringify(context.messages));
        return fauxAssistantMessage('二');
      },
    ]);

    await baseline.kick('开始');
    await idle(baseline);
    writeFileSync(join(dir, 'AGENTS.md'), '规则二\n', 'utf8');
    await baseline.kick('再来');
    await idle(baseline);

    assert.match(seen[0] ?? '', /规则一/);
    assert.match(seen[1] ?? '', /规则二/);
    // 规范放进 system 段后，框架按“增量 system 消息”下发变化（保前缀缓存）；
    // 旧内容可能作为历史增量留在 transcript，但**最后一条规范**必须是新内容。
    const last = (seen[1] ?? '').lastIndexOf('规则');
    assert.ok(last >= 0);
    assert.match((seen[1] ?? '').slice(last), /^规则二/, '最后一条规范必须是本轮重新读到的新内容');
    await baseline.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('模型正文自动进公聊；Stop 在空闲时是空操作；UpdateGoal 写进快照', async () => {
  const { faux, said, goal, start } = await setup();
  const baseline = await start();

  assert.equal(await baseline.runner.toolText('Stop', { descriptions: '确认身体空闲' }), '身体空闲，没有要停的动作');
  assert.equal(
    await baseline.runner.toolText('UpdateGoal', { goal: '砍三棵树', descriptions: '设定砍树目标' }),
    '目标更新为：砍三棵树',
  );
  assert.equal(goal.value, '砍三棵树');

  faux.setResponses([
    (context) => {
      assert.ok(JSON.stringify(context.messages).includes('砍三棵树'), '目标应出现在每轮尾巴里');
      return fauxAssistantMessage('知道了');
    },
  ]);
  await baseline.kick('继续');
  await idle(baseline);
  assert.deepEqual(said, ['知道了'], '模型正文应该直接被发到公聊');
  await baseline.close();
});

test('身体动作失败/不存在：回执说清楚，不崩', async () => {
  const { start } = await setup();
  const baseline = await start();
  assert.match(await baseline.runner.toolText('mineBlock', {}), /参数不对/);
  assert.match(await baseline.runner.toolText('Stop', { descriptions: '   ' }), /descriptions 不能为空/);
  assert.match(await baseline.runner.toolText('fly', {}), /没有这个工具/);
  await baseline.close();
});

test('findBlock 越界 radius 被校验拒绝，不再静默钳位', async () => {
  // 行为收紧（设计 §8 Phase 0 批准）：radius=200 过去被身体 clamp 成 128 继续跑，现在回参数错误。
  const { start } = await setup();
  const baseline = await start();
  try {
    const result = await baseline.runner.tool('findBlock', {
      name: 'nether_bricks',
      radius: 200,
      descriptions: '找方块',
    });
    assert.match(result.text, /参数不对/);
    assert.match(result.text, /radius/);
    assert.doesNotMatch(result.text, /身体还没准备好/, '越界应在 checkArgs 层被拒，到不了身体');
  } finally {
    await baseline.close();
  }
});

test('目标存在会话文档里：重启后还在', async () => {
  const dbPath = join(tmpdir(), `baseline-goal-${process.pid}-${Date.now()}.db`);
  try {
    const first = await setup(await openNodeSqliteStorage(dbPath));
    const one = await first.start();
    assert.equal(
      await one.runner.toolText('UpdateGoal', { goal: '挖 8 个铁', descriptions: '设定挖铁目标' }),
      '目标更新为：挖 8 个铁',
    );
    assert.equal(first.goal.value, '挖 8 个铁');
    await one.close();

    const second = await setup(await openNodeSqliteStorage(dbPath));
    const two = await second.start();
    assert.equal(second.goal.value, '挖 8 个铁', '重启后目标应该还在');
    assert.match(second.body.snapshot(), /目标：挖 8 个铁/, '目标应出现在每轮快照里');
    await two.close();
  } finally {
    for (const suffix of ['', '-wal', '-shm']) rmSync(`${dbPath}${suffix}`, { force: true });
  }
});

test('模型正文切块：不丢行、不超过聊天上限', () => {
  const long = 'a'.repeat(500);
  const chunks = splitChatText(`第一行\n\n${long}\n第二行`);
  assert.equal(chunks[0], '第一行');
  assert.equal(chunks.at(-1), '第二行');
  assert.ok(chunks.every((chunk) => chunk.length <= 256));
  assert.equal(chunks.join(''), `第一行${long}第二行`);
  assert.equal(splitChatText('x'.repeat(256)).length, 1, '256 字符正好一条');
  assert.equal(splitChatText('x'.repeat(257)).length, 2, '257 字符切两条');
});

test('Finish：本地空操作工具，不占身体、不产生执行', async () => {
  const { body, start } = await setup();
  const baseline = await start();
  try {
    const text = await baseline.runner.toolText('Finish', { descriptions: '本轮没有动作' });
    assert.match(text, /本轮结束/);
    assert.equal(body.calls.length, 0, 'Finish 不该碰身体');
  } finally {
    await baseline.close();
  }
});

test('withToolChoice：只在有 tools 时注入；auto 原样不动', () => {
  const payload = { model: 'm', tools: [{ type: 'function' }] };
  assert.deepEqual(withToolChoice(payload, 'required'), { ...payload, tool_choice: 'required' });
  assert.equal(withToolChoice(payload, 'auto'), undefined);
  assert.equal(withToolChoice({ model: 'm', messages: [] }, 'required'), undefined, '没工具不注入（压缩请求）');
  assert.equal(withToolChoice(null, 'required'), undefined);
});

test('建筑：Session ID、审稿、打回、接受、检索与可复用工具完整接线', async () => {
  const calls: string[] = [];
  const reviews: string[][] = [];
  const listFilters: BlueprintListFilter[] = [];
  const markCalls: Array<[string, boolean]> = [];
  const building: BuildingBridge = {
    design: (brief, tags) => {
      calls.push(`${brief}:${tags ?? '-'}`);
      return 'accepted：会话 session-1（蓝图 b1）已开始';
    },
    send: (sessionId, instructions) => {
      calls.push(`${sessionId}:${instructions}`);
      return 'accepted：已打回 session-1';
    },
    review: async (sessionId, previewArgs) => {
      reviews.push([...(previewArgs ?? [])]);
      return { text: `审稿 ${sessionId}`, images: [{ data: 'aW1n', mimeType: 'image/png' }] };
    },
    accept: (sessionId) => (sessionId === 'session-1' ? '已接受 session-1' : '不能接受'),
    cancel: (sessionId) => sessionId === 'session-1',
    list: (filter) => {
      listFilters.push({ ...(filter ?? {}) });
      return 'session-1 b1 revision 1 awaiting_review';
    },
    markReusable: (blueprintId, reusable) => {
      markCalls.push([blueprintId, reusable]);
      return `${reusable ? '已声明' : '已取消'}：${blueprintId}`;
    },
  };
  const { start } = await setup(new MemoryStorage(), building);
  const baseline = await start();
  assert.equal(baseline.toolNames.length, 31);
  assert.ok(baseline.toolNames.includes('MarkReusable'));
  assert.ok(baseline.toolNames.includes('ListBlueprints'));
  assert.match(await baseline.runner.toolText('DesignBuild', { brief: '小塔', descriptions: '设计小塔' }), /session-1/);
  assert.deepEqual(calls, ['小塔:-']);
  assert.match(
    await baseline.runner.toolText('SendToSubagent', {
      sessionId: 'session-1',
      instructions: '屋顶改深色',
      descriptions: '打回修改',
    }),
    /已打回/,
  );
  const review = await baseline.runner.tool('ReviewBuild', { sessionId: 'session-1', descriptions: '审稿' });
  assert.match(review.text, /审稿 session-1/);
  assert.equal(review.images?.[0].data, 'aW1n');
  await baseline.runner.toolText('ReviewBuild', {
    sessionId: 'session-1',
    preview: ['preview', 'plan.schem', '-o', 'detail.png', '--persp'],
    descriptions: '看细节',
  });
  assert.deepEqual(reviews.at(-1), ['preview', 'plan.schem', '-o', 'detail.png', '--persp']);
  assert.equal(
    await baseline.runner.toolText('AcceptBuild', { sessionId: 'session-1', descriptions: '接受' }),
    '已接受 session-1',
  );
  assert.equal(
    await baseline.runner.toolText('CancelDesign', { sessionId: 'session-1', descriptions: '取消它' }),
    '已取消会话 session-1',
  );
  assert.match(await baseline.runner.toolText('ListBlueprints', { descriptions: '看看蓝图' }), /revision 1/);
  assert.deepEqual(listFilters.at(-1), {}, '无过滤条件时传空过滤对象');
  assert.match(
    await baseline.runner.toolText('ListBlueprints', {
      query: 'tower',
      tag: 'stone',
      reusable: true,
      descriptions: '搜可复用石塔',
    }),
    /revision 1/,
  );
  assert.deepEqual(listFilters.at(-1), { query: 'tower', tag: 'stone', reusable: true });
  assert.equal(
    await baseline.runner.toolText('MarkReusable', { blueprint: 'b1', descriptions: '声明可复用' }),
    '已声明：b1',
  );
  assert.equal(
    await baseline.runner.toolText('MarkReusable', {
      blueprint: 'b1',
      reusable: false,
      descriptions: '取消可复用',
    }),
    '已取消：b1',
  );
  assert.deepEqual(markCalls, [
    ['b1', true],
    ['b1', false],
  ]);
  await baseline.close();
});

test('建筑：没配置 mc-build 时，9 个建筑工具不出现在工具表里', async () => {
  const { start } = await setup();
  const baseline = await start();
  assert.equal(baseline.toolNames.length, 22);
  assert.ok(!baseline.toolNames.includes('DesignBuild'));
  assert.ok(!baseline.toolNames.includes('BuildAt'));
  assert.ok(!baseline.toolNames.includes('ListBlueprints'));
  assert.ok(!baseline.toolNames.includes('MarkReusable'));
  await baseline.close();
});

test('启动消息：已有会话历史时不再重复注入完整初始目标', () => {
  assert.equal(
    startupKickoff({ initMessage: '目标：挖钻石', resumed: false }),
    '目标：挖钻石',
    '首次启动仍注入完整目标',
  );
  assert.equal(
    startupKickoff({ initMessage: '目标：挖钻石', resumed: true }),
    '继续当前目标。',
    '重启只发短唤醒，完整目标已在历史里',
  );
  assert.equal(
    startupKickoff({ initMessage: '目标：挖钻石', resumed: true, rollbackNotice: '上一版被回滚了' }),
    '上一版被回滚了',
    '回滚通知本身就是唤醒消息，不叠短唤醒也不重发目标',
  );
  assert.equal(
    startupKickoff({ initMessage: '目标：挖钻石', resumed: false, rollbackNotice: '上一版被回滚了' }),
    '上一版被回滚了\n\n目标：挖钻石',
  );
});

test('hasHistory：同一会话重启后为真', async () => {
  const dbPath = join(tmpdir(), `baseline-history-${process.pid}-${Date.now()}.db`);
  try {
    const first = await setup(await openNodeSqliteStorage(dbPath));
    const one = await first.start();
    assert.equal(one.hasHistory, false, '新会话还没有历史');
    first.faux.setResponses([fauxAssistantMessage('收到')]);
    await one.kick('开始');
    await idle(one);
    await one.close();

    const second = await setup(await openNodeSqliteStorage(dbPath));
    const two = await second.start();
    assert.equal(two.hasHistory, true, '重启后会话已有历史');
    await two.close();
  } finally {
    for (const suffix of ['', '-wal', '-shm']) rmSync(`${dbPath}${suffix}`, { force: true });
  }
});

test('用户输入触发的运行失败结束后清活跃：反射抢占不再多余 abort', async () => {
  const { faux, start } = await setup(undefined, undefined, [
    { name: 'combat', priority: 30, interruptible: true, types: ['hostile'] },
  ]);
  const baseline = await start();
  let aborts = 0;
  const conversation = baseline.conversation as unknown as {
    abort: (...args: unknown[]) => Promise<void>;
  };
  const original = conversation.abort.bind(conversation);
  conversation.abort = async (...args: unknown[]): Promise<void> => {
    aborts += 1;
    return original(...args);
  };
  faux.setResponses([fauxAssistantMessage('', { stopReason: 'error', errorMessage: 'boom' })]);
  await baseline.kick('失败一次');
  await idle(baseline);
  await new Promise((resolve) => setTimeout(resolve, 20));
  baseline.runner.notify({
    type: 'hostile',
    phase: 'enter',
    kind: 'World',
    level: 5,
    silent: true,
    payload: {},
    text: '干扰',
    ts: 0,
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(aborts, 0, '失败运行落定后不应残留活跃标志');
  await baseline.close();
});
