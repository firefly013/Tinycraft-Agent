/** 装配线：工具调用、控制面、事件投递与反射接力。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Runner } from '../src/agent/runner.ts';
import type { Body } from '../src/shared/body.ts';
import type { ActionContext } from '../src/shared/body.ts';
import type { IntakeDeps } from '../src/core/intake.ts';
import type { LogEvent } from '../src/core/events.ts';
import type { ReflexSpec } from '../src/core/reflex.ts';
import type { ToolDeclaration } from '../src/shared/tools.ts';

const TOOLS: readonly ToolDeclaration[] = [
  {
    name: 'mineBlock',
    description: '挖一格',
    action: true,
    params: { x: { type: 'int' }, y: { type: 'int' }, z: { type: 'int' } },
  },
  { name: 'collectBlock', description: '收矿', action: true, params: { type: { type: 'string' } } },
  {
    name: 'goTo',
    description: '走过去',
    action: true,
    params: { x: { type: 'int' }, y: { type: 'int' }, z: { type: 'int' } },
  },
  { name: 'attack', description: '打实体', action: true, params: { entityId: { type: 'int' } } },
  { name: 'RunScript', description: '跑脚本', action: true, params: { code: { type: 'string' } } },
];

const COMBAT: ReflexSpec = { name: 'combat', priority: 30, interruptible: true, types: ['hostile'] };
const FALL: ReflexSpec = { name: 'landing_water', priority: 100, interruptible: false, types: ['fall'] };

/** 夹具事件默认是反射触发事件（enter）；不触发反射的事件用字面量构造。 */
const event = (
  type: string,
  level: 2 | 3 | 4 | 5 = 5,
  text = type,
  extra: Partial<Pick<LogEvent, 'phase' | 'key' | 'kind' | 'silent'>> = {},
): LogEvent => ({
  type,
  phase: extra.phase ?? 'enter',
  ...(extra.key == null ? {} : { key: extra.key }),
  kind: extra.kind ?? 'World',
  level,
  payload: {},
  text,
  ...(extra.silent === true ? { silent: true } : {}),
  ts: 0,
});

class FakeBody implements Body {
  calls: Array<{ name: string; args: Record<string, unknown>; checkpoint: unknown }> = [];
  /** execute 收到的每个 context（断言动作来源标记用）。 */
  contexts: ActionContext[] = [];
  cancels = 0;
  /** 哪些动作登记了续做钩子（真实身体里是原语上的 resume 函数）。 */
  resumable = new Set<string>(['collectBlock', 'goTo', 'smelt', 'attack']);
  /** 有序停机的清理钩子被调用的记录。 */
  stopCalls: Array<{ name: string; checkpoint: unknown }> = [];
  /** 清理钩子收到的每个 context（断言清理来源标记用）。 */
  stopContexts: ActionContext[] = [];
  stopText = '';
  suspendable = new Set<string>();
  suspendCalls = 0;
  resumes: Array<{ name: string; args: Record<string, unknown>; checkpoint: unknown }> = [];
  timeoutOverrides = new Map<string, number | null>();
  timeoutArgs = new Map<string, Record<string, unknown>>();
  private context: ActionContext | null = null;
  private pending: { resolve: (value: { text: string }) => void; reject: (error: Error) => void } | null = null;

  async stop(name: string, context: ActionContext, checkpoint: unknown): Promise<string> {
    this.stopCalls.push({ name, checkpoint });
    this.stopContexts.push(context);
    return this.stopText;
  }

  canResume(name: string): boolean {
    return this.resumable.has(name);
  }

  canSuspend(name: string): boolean {
    return this.suspendable.has(name);
  }

  async suspend(_name: string, _args: Record<string, unknown>, _context: ActionContext): Promise<void> {
    this.suspendCalls += 1;
    const pending = this.pending;
    this.pending = null;
    pending?.resolve({ text: '（已挂起）' });
  }

  actionTimeoutMs(name: string, args: Record<string, unknown>): number | null | undefined {
    this.timeoutArgs.set(name, args);
    return this.timeoutOverrides.get(name);
  }

  setOverrides(names: readonly string[]): void {
    this.context?.overrides?.(names);
  }

  async resume(
    name: string,
    args: Record<string, unknown>,
    context: ActionContext,
    checkpoint: unknown,
  ): Promise<string> {
    if (this.suspendable.has(name)) {
      this.resumes.push({ name, args, checkpoint });
      this.context = context;
      this.contexts.push(context);
      return new Promise<{ text: string }>((resolve, reject) => {
        this.pending = { resolve, reject };
        context.signal.addEventListener(
          'abort',
          () => {
            this.cancels += 1;
            reject(new Error('aborted'));
          },
          { once: true },
        );
      }).then((result) => result.text);
    }
    const result = await this.execute(name, args, context, checkpoint);
    return result.text;
  }

  execute(
    name: string,
    args: Record<string, unknown>,
    context: ActionContext,
    checkpoint?: unknown,
  ): Promise<{ text: string }> {
    this.calls.push({ name, args, checkpoint });
    this.contexts.push(context);
    this.context = context;
    return new Promise((resolve, reject) => {
      this.pending = { resolve, reject };
      context.signal.addEventListener(
        'abort',
        () => {
          this.cancels += 1;
          reject(new Error('aborted'));
        },
        { once: true },
      );
    });
  }

  report(progress: unknown): void {
    this.context?.checkpoint(progress);
  }

  finish(text: string): void {
    this.pending?.resolve({ text });
    this.pending = null;
  }
}

function harness(
  options: {
    reflexes?: readonly ReflexSpec[];
    runReflex?: (name: string, signal: AbortSignal) => Promise<void>;
    onToolCall?: (name: string, args: Record<string, unknown>) => void;
    onEventLog?: (event: LogEvent) => void;
    onReflexBlocked?: (spec: ReflexSpec, reason: string) => void;
    tools?: readonly ToolDeclaration[];
  } = {},
): { runner: Runner; body: FakeBody; writes: string[]; wakes: () => number; aborts: () => number } {
  const body = new FakeBody();
  const writes: string[] = [];
  let wakes = 0;
  let aborts = 0;
  const deps: IntakeDeps = {
    write: async (_events, text) => {
      writes.push(text);
    },
    wake: async () => {
      wakes += 1;
      return { started: true, settled: Promise.resolve('done') };
    },
    abort: async () => {
      aborts += 1;
    },
  };
  const runner = new Runner({
    tools: options.tools ?? TOOLS,
    body,
    deps,
    reflexes: options.reflexes ?? [COMBAT],
    runReflex: options.runReflex ?? (async () => {}),
    ...(options.onToolCall == null ? {} : { onToolCall: options.onToolCall }),
    ...(options.onEventLog == null ? {} : { onEventLog: options.onEventLog }),
    ...(options.onReflexBlocked == null ? {} : { onReflexBlocked: options.onReflexBlocked }),
    now: () => 1000,
  });
  return { runner, body, writes, wakes: () => wakes, aborts: () => aborts };
}

const tick = async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 0));
};

const waitFor = async (check: () => boolean, timeoutMs = 2000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('waitFor 超时');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

test('每条进入装配线的事件都过 onEventLog（B7：tool.done 曾绕过落盘）', async () => {
  const logged: LogEvent[] = [];
  const h = harness({ onEventLog: (event) => logged.push(event) });
  await h.runner.toolText('mineBlock', { x: 1, y: 2, z: 3 });
  h.body.finish('挖了一格');
  await waitFor(() => h.writes.some((line) => line.includes('挖了一格')));
  assert.ok(
    logged.some((event) => event.type === 'tool.done'),
    'tool.done 必须落日志：它是长动作唯一的结果来源',
  );
  assert.ok(
    logged.every((event) => event.phase === 'point'),
    '夹具事件都带 phase',
  );
});

test('每次工具调用都回调（聊天框逐条播报）', async () => {
  const calls: string[] = [];
  const h = harness({ onToolCall: (name, args) => calls.push(name + JSON.stringify(args)) });
  await h.runner.toolText('mineBlock', { x: 1, y: 2, z: 3 });
  await h.runner.toolText('mineBlock', { x: 1 }); // 参数不对也要播报
  assert.equal(calls.length, 2);
  assert.match(calls[0] ?? '', /mineBlock.*"x":1/);
  assert.match(calls[1] ?? '', /mineBlock.*"x":1/);
});

test('动作工具统一立刻 accepted；完成以 L3 Tool 事件回来', async () => {
  const h = harness();
  const accepted = await h.runner.toolText('mineBlock', { x: 1, y: 2, z: 3 });
  assert.equal(accepted, 'Accepted', '回执只承载“被接受”这一个事实；其余信息模型自己都有');
  assert.equal(h.body.calls.length, 1);
  assert.equal(h.body.contexts[0]?.origin, 'model', '模型来源的动作必须带 origin=model，观察守卫据此作用');
  h.body.finish('挖掉了石头');
  await waitFor(() => h.writes.length === 1);
  assert.match(h.writes[0] ?? '', /mineBlock 完成/);
  assert.match(h.writes[0] ?? '', /挖掉了石头/);
});

test('currentAction()：空闲返回 null；占用时返回 {name, by, startedAt}——忙闲由结构判定，不再解析展示文本', async () => {
  const h = harness();
  assert.equal(h.runner.currentAction(), null, '身体没被占用时空闲');
  await h.runner.toolText('mineBlock', { x: 1, y: 2, z: 3 });
  assert.deepEqual(
    h.runner.currentAction(),
    { name: 'mineBlock', by: 'model', startedAt: 1000 },
    'harness 时钟固定 1000',
  );
  h.body.finish('挖了一格');
  await waitFor(() => h.runner.control.body == null);
  assert.equal(h.runner.currentAction(), null, '动作结束后回到 null');
});

test('accepted / 被自己的动作挡住：结束本轮；参数错误不结束', async () => {
  const h = harness();
  const accepted = await h.runner.tool('mineBlock', { x: 1, y: 2, z: 3 });
  assert.equal(accepted.terminate, true, '动作已下达：模型该睡，完成事件再叫醒它');
  const again = await h.runner.tool('mineBlock', { x: 1, y: 2, z: 3 });
  assert.equal(again.terminate, true, '重复下发也要结束本轮，不能空转');
  const busy = await h.runner.tool('goTo', { x: 0, y: 64, z: 0 });
  assert.match(busy.text, /身体正忙/);
  assert.equal(busy.terminate, true, '挡路的是自己的动作：完成时一定有 tool.done 叫醒');
  const bad = await h.runner.tool('mineBlock', { x: 1 });
  assert.equal(bad.terminate, undefined, '参数错误：模型现在就要改');
});

test('身体被反射占着：busy 结束本轮并登记反射结束后的唤醒', async () => {
  let release = (): void => {};
  const h = harness({
    runReflex: async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    },
  });
  h.runner.notify(event('hostile'));
  await waitFor(() => h.runner.control.body?.by === 'reflex');
  const busy = await h.runner.tool('mineBlock', { x: 1, y: 2, z: 3 });
  assert.match(busy.text, /身体正忙/);
  assert.equal(busy.terminate, true, '反射占用时动作被拒也结束本轮，不在原地空转');
  assert.equal(h.wakes(), 0, '反射还没结束，不立刻唤醒');
  release();
  await h.runner.settleReflexes();
  await h.runner.settleDelivery();
  await waitFor(() => h.wakes() === 1);
});

test('参数不对 / 未知工具：给模型能看懂的回执', async () => {
  const h = harness();
  assert.match(await h.runner.toolText('mineBlock', { x: 1 }), /参数不对/);
  assert.match(await h.runner.toolText('fly', {}), /没有这个工具/);
});

test('身体被占：别的动作直接 busy，不排队、不执行第二遍', async () => {
  const h = harness();
  await h.runner.toolText('mineBlock', { x: 1, y: 2, z: 3 });
  const busy = await h.runner.toolText('goTo', { x: 0, y: 64, z: 0 });
  assert.match(busy, /身体正忙/);
  assert.equal(h.body.calls.length, 1, '不能排队执行第二个动作');
});

test('同一动作重复下发：幂等，回“已在跑”且与接受回执可区分，不重复执行', async () => {
  const h = harness();
  await h.runner.toolText('mineBlock', { x: 1, y: 2, z: 3 });
  const again = await h.runner.toolText('mineBlock', { x: 1, y: 2, z: 3 });
  assert.match(again, /已在跑/);
  assert.doesNotMatch(again, /Accepted/, '重复下发不是新接受：回执必须可区分');
  assert.equal(h.body.calls.length, 1);
});

test('拾取让位：模型动作直接拿到身体（不 busy），反射被 abort', async () => {
  let reflexSignal: AbortSignal | null = null;
  const h = harness({
    reflexes: [{ name: 'pickup', priority: 10, interruptible: true, yieldToModel: true, types: ['pickup'] }],
    runReflex: async (_name, signal) => {
      reflexSignal = signal;
      await new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
    },
  });
  h.runner.notify({ ...event('pickup'), silent: true });
  await waitFor(() => h.runner.control.body?.by === 'reflex');

  const outcome = await h.runner.tool('mineBlock', { x: 1, y: 2, z: 3 });
  assert.match(outcome.text, /Accepted/, '模型动作直接生效，不再返回身体正忙');
  assert.equal(outcome.terminate, true);
  await waitFor(() => reflexSignal?.aborted === true);
  assert.equal(h.body.calls.length, 1);
  await h.runner.settleReflexes();
  assert.equal(h.runner.control.body?.by, 'model', '让位后身体归模型，反射收尾不能清掉它');
  assert.ok(
    !h.runner.traceLines.some((line) => line.includes('没有在跑')),
    '让位后反射收尾不该再发一条被拒的 reflex-done',
  );
});

test('静默反射接管：掐掉正在生成的那一轮，写进上下文但不唤醒', async () => {
  let release = (): void => {};
  const h = harness({
    runReflex: async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    },
  });
  h.runner.requestStarted(); // 模型正在生成
  h.runner.notify({ ...event('hostile'), silent: true });
  await waitFor(() => h.aborts() === 1);
  assert.equal(h.wakes(), 0, '反射期间绝不唤醒');
  release();
  await h.runner.settleReflexes();
  await h.runner.settleDelivery();
  assert.deepEqual(h.writes, ['[开始] hostile'], '静默事件作为记录写进上下文（enter 带 [开始] 前缀）');
});

test('静默事件但没抢到反射：不 abort 模型请求，只写记录（A2）', async () => {
  let release = (): void => {};
  const h = harness({
    reflexes: [FALL, COMBAT], // 更高优先级的反射先占着身体
    runReflex: async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    },
  });
  h.runner.notify({ ...event('fall'), silent: true }); // 高优先级反射先占着身体（静默：不打断计数）
  await waitFor(() => h.runner.control.body?.by === 'reflex');
  h.runner.requestStarted(); // 模型这之后才开始生成
  h.runner.notify({ ...event('hostile'), silent: true }); // combat(30) 让给 landing_water(100)
  await tick();
  assert.equal(h.aborts(), 0, '没抢到就什么都不动');
  assert.equal(h.wakes(), 0, '不唤醒');
  release();
  await h.runner.settleReflexes();
  await h.runner.settleDelivery();
  assert.ok(
    h.writes.join('\n\n').includes('[开始] hostile'),
    'L5 记录仍写上下文（静默只影响唤醒与 abort，不影响记录）',
  );
});

test('武装了但跑不了：blocked 观测落下来（让给更高优先级 / 例行事件不落）', async () => {
  const blocked: Array<{ name: string; reason: string }> = [];
  let release = (): void => {};
  const h = harness({
    reflexes: [FALL, COMBAT],
    runReflex: async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    },
    onReflexBlocked: (spec, reason) => blocked.push({ name: spec.name, reason }),
  });
  h.runner.notify(event('fall')); // landing_water 占着身体
  await waitFor(() => h.runner.control.body?.by === 'reflex');
  h.runner.notify(event('hostile')); // combat(30) 武装了，但让给 landing_water(100)
  await tick();
  assert.equal(blocked.length, 1, '让给要落一条 blocked 观测');
  assert.equal(blocked[0]?.name, 'combat');
  assert.match(blocked[0]?.reason ?? '', /让给/);
  // 例行不触发（没有反射接的类型、exit）不落 blocked：那是投递的事，不是观测的事。
  h.runner.notify(event('player.chat'));
  h.runner.notify({ ...event('hostile'), phase: 'exit' });
  await tick();
  assert.equal(blocked.length, 1, '例行 ignore 不落 blocked');
  release();
  await h.runner.settleReflexes();
});

test('canStartReflex：空闲允许，被高优先级/已在跑/停机中直接拒绝，释放后恢复', async () => {
  let release = (): void => {};
  const h = harness({
    reflexes: [FALL, COMBAT],
    runReflex: async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    },
  });
  assert.equal(h.runner.canStartReflex('hostile'), true, '空闲允许');
  h.runner.notify(event('fall'));
  await waitFor(() => h.runner.control.body?.by === 'reflex');
  assert.equal(h.runner.canStartReflex('hostile'), false, '被更高优先级占用时直接拒绝');
  assert.equal(h.runner.canStartReflex('fall'), false, '同一反射已在跑也拒绝');
  release();
  await h.runner.settleReflexes();
  assert.equal(h.runner.canStartReflex('hostile'), true, '释放后恢复准入');
});

test('canStartReflex 入口拒绝也落 blocked 观测（让给 / 已在跑 / 不可中断）', async () => {
  const blocked: Array<{ name: string; reason: string }> = [];
  let release = (): void => {};
  const h = harness({
    reflexes: [FALL, COMBAT],
    runReflex: async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    },
    onReflexBlocked: (spec, reason) => blocked.push({ name: spec.name, reason }),
  });
  h.runner.notify(event('fall'));
  await waitFor(() => h.runner.control.body?.by === 'reflex');
  blocked.length = 0;

  assert.equal(h.runner.canStartReflex('hostile'), false);
  assert.deepEqual(
    blocked.map((b) => b.name),
    ['combat'],
  );
  assert.match(blocked[0]?.reason ?? '', /让给 landing_water/);

  assert.equal(h.runner.canStartReflex('fall'), false);
  assert.deepEqual(
    blocked.map((b) => b.name),
    ['combat', 'landing_water'],
  );
  assert.match(blocked[1]?.reason ?? '', /已经在跑/);
  release();
  await h.runner.settleReflexes();

  // 更高优先级也抢不动“不可中断”的反射
  const HARD: ReflexSpec = { name: 'hard', priority: 50, interruptible: false, types: ['hard'] };
  const TOP: ReflexSpec = { name: 'top', priority: 80, interruptible: true, types: ['top'] };
  let release2 = (): void => {};
  const h2 = harness({
    reflexes: [HARD, TOP],
    runReflex: async () => {
      await new Promise<void>((resolve) => {
        release2 = resolve;
      });
    },
    onReflexBlocked: (spec, reason) => blocked.push({ name: spec.name, reason }),
  });
  h2.runner.notify(event('hard'));
  await waitFor(() => h2.runner.control.body?.by === 'reflex');
  blocked.length = 0;
  assert.equal(h2.runner.canStartReflex('top'), false);
  assert.deepEqual(
    blocked.map((b) => b.name),
    ['top'],
  );
  assert.match(blocked[0]?.reason ?? '', /不可中断.*hard/);
  release2();
  await h2.runner.settleReflexes();
});

test('canStartReflex：脚本覆盖声明的入口拒绝也落 blocked 观测', async () => {
  const blocked: string[] = [];
  const h = harness({
    runReflex: async () => {},
    onReflexBlocked: (_spec, reason) => blocked.push(reason),
  });
  h.body.resumable.add('RunScript');
  h.body.suspendable.add('RunScript');
  await h.runner.toolText('RunScript', { code: 'x' });
  h.body.setOverrides(['combat']);
  assert.equal(h.runner.canStartReflex('hostile'), false);
  assert.ok(
    blocked.some((reason) => reason.includes('脚本')),
    '入口拒绝原因要说明是脚本声明负责',
  );
  h.body.finish('完了');
  await waitFor(() => h.writes.some((line) => line.includes('完了')));
});

test('静默事件：触发反射，写进上下文但不唤醒', async () => {
  const h = harness();
  h.runner.notify({ ...event('hostile'), silent: true });
  await h.runner.settleReflexes();
  await h.runner.settleDelivery();
  assert.deepEqual(h.writes, ['[开始] hostile'], '静默事件写进上下文（enter 带 [开始] 前缀）');
  assert.equal(h.wakes(), 0, '不唤醒模型');
});

test('checkpoint 策略：被抢占后从上报的进度续做，最终只报一条完成事件', async () => {
  const h = harness();
  const accepted = await h.runner.toolText('collectBlock', { type: 'iron_ore' });
  assert.match(accepted, /Accepted/);
  assert.equal(h.body.calls.length, 1);

  h.body.report({ got: 3 });
  h.runner.notify(event('hostile'));
  await waitFor(() => h.body.calls.length === 2);
  assert.equal(h.body.cancels, 1);
  assert.deepEqual(h.body.calls[1]?.checkpoint, { got: 3 }, '续做要带上检查点');

  h.body.finish('收了 8 个铁');
  await waitFor(() => h.writes.some((line) => line.includes('收了 8 个铁')));
  const done = h.writes.find((line) => line.includes('收了 8 个铁')) ?? '';
  assert.match(done, /已从断点续做/);
  assert.ok(h.runner.traceLines.some((line) => line.includes('preempt')));
});

test('auto 策略：被抢占后重新开始，回执不撒谎', async () => {
  const h = harness();
  await h.runner.toolText('goTo', { x: 1, y: 2, z: 3 });
  h.runner.notify(event('hostile'));
  await waitFor(() => h.body.calls.length === 2);
  assert.equal(h.body.calls[1]?.checkpoint, undefined);
  h.body.finish('走到了');
  await waitFor(() => h.writes.some((line) => line.includes('走到了')));
  const done = h.writes.find((line) => line.includes('走到了')) ?? '';
  assert.match(done, /已重新开始/);
});

test('反射优先级：高优先级反射真的打断低优先级', async () => {
  const started: string[] = [];
  const signals: Record<string, AbortSignal> = {};
  const releases: Record<string, () => void> = {};
  const h = harness({
    reflexes: [COMBAT, FALL],
    runReflex: async (name, signal) => {
      started.push(name);
      signals[name] = signal;
      await new Promise<void>((resolve) => {
        releases[name] = resolve;
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
    },
  });

  h.runner.notify(event('hostile'));
  await tick();
  assert.deepEqual(started, ['combat']);

  h.runner.notify(event('fall'));
  await tick();
  assert.deepEqual(started, ['combat', 'landing_water']);
  assert.equal(signals.combat?.aborted, true, '低优先级反射要收到取消');

  releases.landing_water?.();
  await h.runner.settleReflexes();
  assert.ok(h.runner.traceLines.some((line) => line.includes('preempt')));
  assert.ok(
    !h.runner.traceLines.some((line) => line.includes('没有在跑')),
    '被抢的反射收尾不该再发一条被拒的 reflex-done',
  );
});

test('Stop：打断动作，不产生完成事件', async () => {
  const h = harness();
  await h.runner.toolText('mineBlock', { x: 1, y: 2, z: 3 });
  assert.equal(await h.runner.stop(), '已停止 mineBlock');
  assert.equal(h.body.cancels, 1);
  assert.match(h.runner.describe(), /body=idle/);
  await h.runner.settleDelivery();
  assert.deepEqual(h.writes, []);
});
test('Stop 是有序停机：先等动作收手，再跑清理钩子，回执里带结果', async () => {
  const declarations: readonly ToolDeclaration[] = [
    ...TOOLS,
    { name: 'smelt', description: '', action: true, params: { item: { type: 'string' } } },
  ];
  const h = harness({ tools: declarations });
  h.body.stopText = '熔炉已清空（取回 iron_ingot×3、coal×7）';
  await h.runner.toolText('smelt', { item: 'iron_ore' });
  h.body.report({ op: 'smelt', furnace: { x: 1, y: 64, z: 0 } });

  const text = await h.runner.stop();
  assert.match(text, /已停止 smelt/);
  assert.match(text, /熔炉已清空/);
  assert.deepEqual(h.body.stopCalls, [{ name: 'smelt', checkpoint: { op: 'smelt', furnace: { x: 1, y: 64, z: 0 } } }]);
  assert.equal(h.body.stopContexts[0]?.origin, 'reflex', '清理钩子是反射来源：绕过观察守卫，直接收拾现场');
  assert.equal(h.body.cancels, 1, '清理之前动作必须已经被 abort');
  assert.match(h.runner.describe(), /body=idle/);
  await h.runner.settleDelivery();
  assert.deepEqual(h.writes, [], '有序停机不产生完成事件');
});

test('被反射抢占不是 stop：不跑清理钩子，检查点留给续做', async () => {
  const h = harness();
  await h.runner.toolText('collectBlock', { type: 'iron_ore' });
  h.body.report({ furnace: { x: 1, y: 64, z: 0 } });
  h.runner.notify(event('hostile'));
  await waitFor(() => h.body.calls.length === 2);
  assert.deepEqual(h.body.stopCalls, [], '抢占只存检查点，不清现场');
  assert.deepEqual(h.body.calls[1]?.checkpoint, { furnace: { x: 1, y: 64, z: 0 } });
});

test('manual 策略：被抢占后不续做，给一条明确的完成事件', async () => {
  const h = harness();
  await h.runner.toolText('mineBlock', { x: 1, y: 2, z: 3 });
  h.runner.notify(event('hostile'));
  await waitFor(() => h.writes.length === 1);
  assert.equal(h.body.calls.length, 1, 'manual 策略不重新执行');
  assert.match(h.writes[0] ?? '', /被 combat 打断，未续做/);
});

test('Stop 也打断正在跑的反射：身体同一时刻只有一个执行者', async () => {
  const signals: AbortSignal[] = [];
  const h = harness({
    runReflex: async (_name, signal) => {
      signals.push(signal);
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
    },
  });
  h.runner.notify(event('hostile'));
  await tick();
  assert.equal(h.runner.control.body?.by, 'reflex');

  await h.runner.stop();
  await h.runner.settleReflexes();
  assert.equal(signals[0]?.aborted, true, 'Stop 必须 abort 反射执行体');
  assert.equal(h.runner.control.body, null);
});

test('断线：在飞动作被中止，锁释放，后续动作能继续', async () => {
  const h = harness();
  await h.runner.toolText('mineBlock', { x: 1, y: 2, z: 3 });
  h.runner.notify({
    type: 'system.disconnected',
    phase: 'point',
    kind: 'World',
    level: 5,
    payload: {},
    text: '断线',
    ts: 0,
  });
  assert.match(h.runner.describe(), /body=idle/);

  const accepted = await h.runner.toolText('mineBlock', { x: 2, y: 2, z: 3 });
  assert.match(accepted, /Accepted/);
  assert.equal(h.body.calls.length, 2, '断线后新动作必须能认领身体');
  h.body.finish('继续挖');
  await waitFor(() => h.writes.some((line) => line.includes('继续挖')));
  assert.ok(h.writes.some((line) => line.includes('继续挖')));
});

test('KillAura 抢占模型攻击：取消 → 反射收手 → 按原参数续做', async () => {
  const h = harness({ tools: [{ ...TOOLS[3]! }] });
  await h.runner.toolText('attack', { entityId: 7 });
  assert.deepEqual(h.body.calls[0]?.args, { entityId: 7 });

  h.runner.notify(event('hostile'));
  await waitFor(() => h.body.calls.length === 2);
  assert.equal(h.body.cancels, 1, '模型攻击要被取消');
  assert.deepEqual(h.body.calls[1]?.args, { entityId: 7 }, '续做沿用原参数');
  assert.equal(h.body.calls[1]?.checkpoint, undefined, '没写检查点时续做不带数据');

  h.body.finish('打死了僵尸');
  await waitFor(() => h.writes.some((line) => line.includes('打死了僵尸')));
  const done = h.writes.find((line) => line.includes('打死了僵尸')) ?? '';
  assert.match(done, /已重新开始/);
});

test('L5 事件只写记录、不唤醒', async () => {
  const h = harness();
  h.runner.notify(event('hostile'));
  await h.runner.settleReflexes();
  await h.runner.settleDelivery();
  assert.deepEqual(h.writes, ['[开始] hostile']);
  assert.equal(h.wakes(), 0);
});

test('本地工具走本地、不认领身体；没有本地实现的查询工具直接报错', async () => {
  const declarations: readonly ToolDeclaration[] = [
    { name: 'Say', description: '', action: false, params: { text: { type: 'string' } } },
    { name: 'Stop', description: '', action: false },
    { name: 'ghost', description: '', action: false },
  ];
  const body = {
    execute: async (name: string) => ({ text: `身体答：${name}` }),
  };
  let runnerRef: Runner | null = null;
  const runner = new Runner({
    tools: declarations,
    body,
    deps: { write: async () => {}, wake: async () => {}, abort: async () => {} },
    localTools: {
      Say: (args) => `说了：${String(args.text)}`,
      Stop: () => runnerRef?.stop() ?? '没准备好',
    },
    now: () => 1000,
  });
  runnerRef = runner;
  assert.equal(await runner.toolText('Say', { text: '你好' }), '说了：你好');
  assert.match(runner.describe(), /body=idle/);
  assert.match(await runner.toolText('ghost', {}), /没有这个本地工具/, '查询工具必须有本地实现');
  assert.match(runner.describe(), /body=idle/);
  assert.equal(await runner.toolText('Stop', {}), '身体空闲，没有要停的动作');
});

test('工具结果超长时完整返回，不截头尾', async () => {
  const text = 'a'.repeat(25_001);
  const runner = new Runner({
    tools: [{ name: 'Read', description: '读全文', action: false }],
    body: { execute: async () => ({ text: 'ok' }) },
    deps: { write: async () => {}, wake: async () => {}, abort: async () => {} },
    localTools: { Read: () => text },
  });
  assert.equal(await runner.toolText('Read', {}), text);
});

test('模型动作执行中：世界事件只写不唤醒，玩家消息允许唤醒，动作完成再唤醒', async () => {
  const h = harness();
  await h.runner.toolText('mineBlock', { x: 1, y: 2, z: 3 });
  h.runner.notify({ ...event('player.near', 3, '玩家靠近', { kind: 'World' }) });
  await h.runner.settleDelivery();
  await tick();
  assert.ok(h.writes.some((line) => line.includes('玩家靠近')));
  assert.equal(h.wakes(), 0, '世界事件在动作执行中只写记录');
  h.runner.notify({ ...event('player.chat', 3, '你在吗', { kind: 'User' }) });
  await h.runner.settleDelivery();
  await waitFor(() => h.wakes() === 1);
  assert.ok(h.writes.some((line) => line.includes('你在吗')));
  h.body.finish('挖完了');
  await waitFor(() => h.wakes() === 2);
  assert.ok(h.writes.some((line) => line.includes('mineBlock 完成')));
});

test('拾取反射占用身体不中断模型生成', async () => {
  let release = (): void => {};
  const h = harness({
    reflexes: [{ name: 'pickup', priority: 10, interruptible: true, yieldToModel: true, types: ['pickup'] }],
    runReflex: async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    },
  });
  h.runner.requestStarted();
  h.runner.notify({ ...event('pickup'), silent: true });
  await waitFor(() => h.runner.control.body?.by === 'reflex');
  await tick();
  assert.equal(h.aborts(), 0, '让位型拾取反射不中断模型运行');
  release();
  await h.runner.settleReflexes();
});

test('死亡取消在飞动作与待续做动作；重生只写一次并唤醒，旧动作不续做', async () => {
  const h = harness();
  await h.runner.toolText('collectBlock', { type: 'iron_ore' });
  h.body.report({ got: 2 });
  h.runner.notify({
    type: 'self.death',
    phase: 'point',
    kind: 'World',
    level: 5,
    payload: {},
    text: '你死了',
    ts: 0,
  });
  assert.match(h.runner.describe(), /body=idle/);
  assert.equal(h.body.cancels, 1);
  assert.equal(h.body.calls.length, 1);
  h.runner.notify({
    type: 'self.respawn',
    phase: 'point',
    kind: 'World',
    level: 3,
    payload: {},
    text: '重生了',
    ts: 0,
  });
  await h.runner.settleDelivery();
  await waitFor(() => h.wakes() === 1);
  assert.equal(h.writes.filter((line) => line.includes('重生了')).length, 1, '重生只写一次');
  assert.equal(h.body.calls.length, 1, '旧动作不得续做');
});

test('死亡也打断被反射抢占待续做的模型动作', async () => {
  let release = (): void => {};
  const h = harness({
    runReflex: async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    },
  });
  await h.runner.toolText('collectBlock', { type: 'iron_ore' });
  h.body.report({ got: 1 });
  h.runner.notify(event('hostile'));
  await waitFor(() => h.runner.control.body?.by === 'reflex');
  assert.ok(h.runner.describe().includes('resume=collectBlock'));
  h.runner.notify({
    type: 'self.death',
    phase: 'point',
    kind: 'World',
    level: 5,
    payload: {},
    text: '你死了',
    ts: 0,
  });
  release();
  await h.runner.settleReflexes();
  assert.match(h.runner.describe(), /body=idle/);
  assert.equal(h.body.calls.length, 1, '待续做动作被死亡清掉，反射退出后不再续做');
});

test('死亡期间不唤醒；重生才一并唤醒挂起事件一次', async () => {
  const h = harness();
  await h.runner.toolText('collectBlock', { type: 'iron_ore' });
  h.runner.notify(event('player.near', 3, '玩家靠近', { kind: 'World' }));
  await h.runner.settleDelivery();
  await tick();
  assert.equal(h.wakes(), 0, '模型动作期间世界事件挂起');
  h.runner.notify({
    type: 'self.death',
    phase: 'point',
    kind: 'World',
    level: 5,
    payload: {},
    text: '你死了',
    ts: 0,
  });
  await h.runner.settleDelivery();
  await tick();
  assert.equal(h.wakes(), 0, '死亡期间不能唤醒模型');
  h.runner.notify({
    type: 'self.respawn',
    phase: 'point',
    kind: 'World',
    level: 3,
    payload: {},
    text: '重生了',
    ts: 0,
  });
  await h.runner.settleDelivery();
  await waitFor(() => h.wakes() === 1);
  assert.equal(h.wakes(), 1, '重生只唤醒一次，并带出挂起事件');
});

test('断线期间不唤醒；重连才唤醒挂起事件一次', async () => {
  const h = harness();
  await h.runner.toolText('collectBlock', { type: 'iron_ore' });
  h.runner.notify(event('player.near', 3, '玩家靠近', { kind: 'World' }));
  await h.runner.settleDelivery();
  await tick();
  h.runner.notify({
    type: 'system.disconnected',
    phase: 'point',
    kind: 'World',
    level: 5,
    payload: {},
    text: '断线',
    ts: 0,
  });
  await h.runner.settleDelivery();
  await tick();
  assert.equal(h.wakes(), 0, '断线期间不能唤醒模型');
  h.runner.notify({
    type: 'system.reconnected',
    phase: 'point',
    kind: 'World',
    level: 3,
    payload: {},
    text: '重连回来了',
    ts: 0,
  });
  await h.runner.settleDelivery();
  await waitFor(() => h.wakes() === 1);
  assert.equal(h.wakes(), 1);
});

test('死亡打断在飞模型运行', async () => {
  const h = harness();
  h.runner.requestStarted();
  h.runner.notify({
    type: 'self.death',
    phase: 'point',
    kind: 'World',
    level: 5,
    payload: {},
    text: '你死了',
    ts: 0,
  });
  await h.runner.settleDelivery();
  assert.equal(h.aborts(), 1);
});

test('Stop 早退路径也触发状态变化检查：挂起的唤醒在停机后释放', async () => {
  let release = (): void => {};
  const h = harness({
    runReflex: async (_name, signal) => {
      await new Promise<void>((resolve) => {
        release = resolve;
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
    },
  });
  h.runner.notify(event('hostile', 5, 'hostile', { silent: true }));
  await waitFor(() => h.runner.control.body?.by === 'reflex');
  h.runner.notify(event('player.near', 3, '玩家靠近', { kind: 'World' }));
  await h.runner.settleDelivery();
  await tick();
  assert.equal(h.wakes(), 0, '反射占用期间挂起');
  await h.runner.stop();
  await h.runner.settleReflexes();
  await waitFor(() => h.wakes() === 1);
  release();
  assert.equal(h.wakes(), 1, 'Stop 清空身体后唤醒挂起事件');
});

test('死亡后断线重连清除死亡状态，重连事件仍能唤醒挂起事件', async () => {
  const h = harness();
  await h.runner.toolText('collectBlock', { type: 'iron_ore' });
  h.runner.notify(event('player.near', 3, '玩家靠近', { kind: 'World' }));
  await h.runner.settleDelivery();
  h.runner.notify({
    type: 'self.death',
    phase: 'point',
    kind: 'World',
    level: 5,
    payload: {},
    text: '你死了',
    ts: 0,
  });
  await h.runner.settleDelivery();
  h.runner.notify({
    type: 'system.disconnected',
    phase: 'point',
    kind: 'World',
    level: 5,
    payload: {},
    text: '断线',
    ts: 0,
  });
  await h.runner.settleDelivery();
  await tick();
  assert.equal(h.wakes(), 0);
  h.runner.notify({
    type: 'system.reconnected',
    phase: 'point',
    kind: 'World',
    level: 3,
    payload: {},
    text: '重连回来了',
    ts: 0,
  });
  await h.runner.settleDelivery();
  await waitFor(() => h.wakes() === 1);
  assert.equal(h.wakes(), 1, '重连必须同时清除 offline 与 dead');
});

test('可挂起动作被反射抢占：挂起不取消，反射结束后恢复同一执行，只报一条完成', async () => {
  const h = harness();
  h.body.resumable.add('RunScript');
  h.body.suspendable.add('RunScript');
  await h.runner.toolText('RunScript', { code: 'x' });
  assert.equal(h.body.calls.length, 1);

  h.runner.notify(event('hostile'));
  await waitFor(() => h.body.suspendCalls === 1);
  assert.equal(h.body.cancels, 0, '挂起不能 abort 外层脚本');
  await waitFor(() => h.body.resumes.length === 1);
  assert.equal(h.body.calls.length, 1, '恢复不重新 execute 整个动作');
  assert.match(await h.runner.describe(), /^body=model:RunScript/);

  h.body.finish('脚本结果');
  await waitFor(() => h.writes.some((line) => line.includes('脚本结果')));
  assert.equal(h.writes.filter((line) => line.includes('RunScript 完成')).length, 1);
  assert.ok(h.runner.traceLines.some((line) => line.includes('挂起')));
});

test('脚本覆盖声明挡住对应反射；释放后恢复；动作结束自动清空', async () => {
  const h = harness();
  h.body.resumable.add('RunScript');
  h.body.suspendable.add('RunScript');
  await h.runner.toolText('RunScript', { code: 'x' });
  h.body.setOverrides(['combat']);
  assert.equal(h.runner.canStartReflex('hostile'), false, '覆盖期间对应反射入口直接拒绝');

  const blocked: string[] = [];
  const h2 = harness({
    runReflex: async () => {},
    onReflexBlocked: (_spec, reason) => blocked.push(reason),
  });
  h2.body.resumable.add('RunScript');
  h2.body.suspendable.add('RunScript');
  await h2.runner.toolText('RunScript', { code: 'x' });
  h2.body.setOverrides(['combat']);
  h2.runner.notify(event('hostile'));
  await tick();
  assert.equal(h2.body.suspendCalls, 0, '被覆盖的反射不能抢占脚本');
  assert.ok(
    blocked.some((reason) => reason.includes('脚本')),
    '拦截原因要说明是脚本声明负责',
  );

  h2.body.setOverrides([]);
  assert.equal(h2.runner.canStartReflex('hostile'), true, '释放后反射恢复准入');
  h2.body.finish('完了');
  await waitFor(() => h2.writes.some((line) => line.includes('完了')));
  assert.equal(h2.runner.canStartReflex('hostile'), true, '动作结束后不存在残留覆盖');
});

test('挂起中的脚本被死亡取消：外层信号要 abort，反射退出后不恢复', async () => {
  let release = (): void => {};
  const h = harness({
    runReflex: async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    },
  });
  h.body.resumable.add('RunScript');
  h.body.suspendable.add('RunScript');
  await h.runner.toolText('RunScript', { code: 'x' });
  h.runner.notify(event('hostile'));
  await waitFor(() => h.body.suspendCalls === 1);
  assert.equal(h.body.cancels, 0);

  h.runner.notify({
    type: 'self.death',
    phase: 'point',
    kind: 'World',
    level: 5,
    payload: {},
    text: '你死了',
    ts: 0,
  });
  assert.equal(h.body.cancels, 1, '死亡必须 abort 挂起中的脚本外层信号');
  release();
  await h.runner.settleReflexes();
  assert.equal(h.body.resumes.length, 0, '待续做的脚本已被死亡清掉，不得复活');
  assert.match(h.runner.describe(), /body=idle/);
});

test('动作硬超时按身体为该动作声明的上限计时', async () => {
  const h = harness();
  h.body.timeoutOverrides.set('RunScript', 10);
  await h.runner.toolText('RunScript', { code: 'x' });
  await waitFor(() => h.writes.some((line) => line.includes('RunScript 完成')), 1000);
  const done = h.writes.find((line) => line.includes('RunScript 完成')) ?? '';
  assert.match(done, /强制中止/);
  assert.equal(h.body.cancels, 1);
});

test('只有反射占身时 Stop：中止反射并返回已停止反射', async () => {
  const h = harness({
    runReflex: async (_name, signal) => {
      await new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
    },
  });
  h.runner.notify(event('hostile'));
  await waitFor(() => h.runner.control.body?.by === 'reflex');
  const text = await h.runner.stop();
  assert.equal(text, '已停止反射 combat');
  assert.match(h.runner.describe(), /body=idle/);
});

test('反射占身且模型动作待续做时 Stop：仍要跑动作的清理钩子并带检查点', async () => {
  const h = harness({
    runReflex: async (_name, signal) => {
      await new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
    },
  });
  h.body.stopText = '炉子已清空';
  await h.runner.toolText('collectBlock', { type: 'iron_ore' });
  h.body.report({ got: 2 });
  h.runner.notify(event('hostile'));
  await waitFor(() => h.runner.control.body?.by === 'reflex');
  const text = await h.runner.stop();
  assert.match(text, /已停止 collectBlock/);
  assert.match(text, /炉子已清空/);
  assert.deepEqual(h.body.stopCalls, [{ name: 'collectBlock', checkpoint: { got: 2 } }]);
  assert.match(h.runner.describe(), /body=idle/);
});
