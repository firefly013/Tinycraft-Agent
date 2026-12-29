/** 全链路：Runner + 控制面 + 反射 + 真实脚本子进程原语。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Runner } from '../src/agent/runner.ts';
import { createScriptPrimitive } from '../src/body/script.ts';
import type { ScriptHost } from '../src/body/script.ts';
import type { ActionContext, Body } from '../src/shared/body.ts';
import type { IntakeDeps } from '../src/core/intake.ts';
import type { LogEvent } from '../src/core/events.ts';
import type { ReflexSpec } from '../src/core/reflex.ts';
import type { ToolDeclaration } from '../src/shared/tools.ts';

const TOOLS: readonly ToolDeclaration[] = [
  {
    name: 'RunScript',
    description: '跑脚本',
    action: true,
    params: {
      code: { type: 'string' },
      timeoutSeconds: { type: 'int', min: 1 },
      descriptions: { type: 'string' },
    },
  },
];

const COMBAT: ReflexSpec = {
  name: 'combat',
  priority: 30,
  interruptible: true,
  overridable: true,
  types: ['combat'],
};

const HUNT: ReflexSpec = {
  name: 'hunt',
  priority: 15,
  interruptible: true,
  overridable: true,
  types: ['hunt'],
};

const MLG: ReflexSpec = {
  name: 'mlg',
  priority: 40,
  interruptible: false,
  overridable: true,
  types: ['mlg'],
};

const event = (type: string, silent = true): LogEvent => ({
  type,
  phase: 'enter',
  kind: 'World',
  level: 5,
  payload: {},
  text: type,
  ...(silent ? { silent: true } : {}),
  ts: 0,
});

const waitFor = async (check: () => boolean, timeoutMs = 5000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('waitFor 超时');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

interface IntegHarness {
  runner: Runner;
  writes: string[];
  wakes: () => number;
  aborts: () => number;
  calls: Array<{ name: string; args: Record<string, unknown> }>;
  resumes: Array<{ name: string; args: Record<string, unknown>; checkpoint: unknown }>;
  outerAborted: () => boolean;
  hold: (name: string, args: Record<string, unknown>, context: ActionContext) => Promise<string>;
  shutdown: () => void;
}

function makeHarness(
  options: {
    reflexes?: readonly ReflexSpec[];
    runReflex?: (name: string, signal: AbortSignal) => Promise<void>;
  } = {},
): IntegHarness {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const resumes: Array<{ name: string; args: Record<string, unknown>; checkpoint: unknown }> = [];
  let hold: IntegHarness['hold'] = async (name, args, _context) => {
    return `${name}:${JSON.stringify(args)}`;
  };
  const host: ScriptHost = {
    actions: ['goTo', 'wait'],
    validateAction(name, args) {
      if (!['goTo', 'wait'].includes(name)) return { ok: false, message: `没有可用的动作：${name}` };
      return { ok: true, args: { ...args, descriptions: '脚本调用' } };
    },
    async invoke(name, args, context) {
      calls.push({ name, args });
      return hold(name, args, context);
    },
    async resume(name, args, context, checkpoint) {
      resumes.push({ name, args, checkpoint });
      return hold(name, args, context);
    },
    canResume: (name) => name === 'goTo' || name === 'wait',
    observe: () => ({}),
    locateBlock: () => null,
    reflexNames: ['mlg', 'combat', 'flee', 'eat', 'hunt', 'pickup'],
    overridableReflexes: ['mlg', 'combat', 'flee', 'eat', 'hunt', 'pickup'],
  };
  const { primitive, shutdown } = createScriptPrimitive(host);
  let outerSignal: AbortSignal | null = null;
  const body: Body = {
    execute: async (name, args, context) => {
      outerSignal = context.signal;
      return { text: await primitive(args, context) };
    },
    canResume: (name) => name === 'RunScript',
    canSuspend: (name) => name === 'RunScript',
    suspend: async (name, args, context) => primitive.suspend(args, context),
    resume: async (name, args, context, checkpoint) => primitive.resume(args, context, checkpoint),
    stop: async (_name, context, checkpoint) => primitive.stop(context, checkpoint),
    actionTimeoutMs: (name) => (name === 'RunScript' ? null : undefined),
  };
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
    tools: TOOLS,
    body,
    deps,
    reflexes: options.reflexes ?? [COMBAT],
    runReflex: options.runReflex ?? (async () => {}),
    now: () => 1000,
  });
  return {
    runner,
    writes,
    wakes: () => wakes,
    aborts: () => aborts,
    calls,
    resumes,
    outerAborted: () => outerSignal?.aborted === true,
    get hold() {
      return hold;
    },
    set hold(fn) {
      hold = fn;
    },
    shutdown,
  };
}

test('全链路：脚本被反射抢占挂起，反射结束后从原调用续做，只产生一条 tool.done', async () => {
  let releaseReflex = (): void => {};
  let firstHold: { resolve: (text: string) => void; signal: AbortSignal } | null = null;
  let x1Calls = 0;
  let h!: IntegHarness;
  h = makeHarness({
    runReflex: async () => {
      await new Promise<void>((resolve) => {
        releaseReflex = resolve;
      });
    },
  });
  h.hold = async (name, args, context) => {
    if (name === 'goTo' && (args as { x?: number }).x === 1) {
      x1Calls += 1;
      if (x1Calls === 1) {
        return new Promise<string>((resolve, reject) => {
          firstHold = { resolve, signal: context.signal };
          context.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
      }
      return '到达1（续做）';
    }
    return `${name}:${JSON.stringify(args)}`;
  };
  try {
    const code = ['const a = await goTo({ x: 1 });', "print('a=' + a);", "return '完成';"].join('\n');
    const accepted = await h.runner.toolText('RunScript', { code, timeoutSeconds: 30, descriptions: '测试' });
    assert.equal(accepted, 'Accepted');
    await waitFor(() => firstHold != null);

    h.runner.notify(event('combat'));
    await waitFor(() => h.runner.control.body?.by === 'reflex');
    await waitFor(() => firstHold?.signal.aborted === true);
    assert.equal(h.outerAborted(), false, '挂起不 abort 外层脚本 signal');

    releaseReflex();
    await waitFor(() => h.resumes.length === 1);
    await waitFor(() => h.writes.some((line) => line.includes('完成')));
    const done = h.writes.filter((line) => line.includes('RunScript 完成'));
    assert.equal(done.length, 1, '只报一条完成事件');
    assert.match(done[0] ?? '', /a=到达1（续做）/);
    assert.match(done[0] ?? '', /完成/);
    assert.equal(h.wakes(), 1, '完成事件只唤醒一次');
  } finally {
    h.shutdown();
  }
});

test('全链路：脚本 claim("combat") 期间战斗反射不启动，脚本结束后覆盖自动释放', async () => {
  let started = 0;
  let releaseWait = (): void => {};
  const h = makeHarness({
    runReflex: async () => {
      started += 1;
    },
  });
  h.hold = async (name, args) => {
    if (name === 'wait') {
      return new Promise<string>((resolve) => {
        releaseWait = () => resolve('等完了');
      });
    }
    return `${name}:${JSON.stringify(args)}`;
  };
  try {
    const code = ["await reflexes.claim('combat');", 'await wait({});', "return '结束';"].join('\n');
    await h.runner.toolText('RunScript', { code, timeoutSeconds: 30, descriptions: '测试' });
    await waitFor(() => h.calls.some((call) => call.name === 'wait'));
    assert.deepEqual(h.runner.control.body?.overrides, ['combat']);
    assert.equal(h.runner.canStartReflex('combat'), false, '脚本覆盖期间反射入口拒绝');

    h.runner.notify(event('combat'));
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(started, 0, '被覆盖的反射不能启动');

    releaseWait();
    await waitFor(() => h.writes.some((line) => line.includes('RunScript 完成')));
    assert.equal(h.runner.control.body, null);
    assert.equal(h.runner.canStartReflex('combat'), true, '脚本结束后覆盖自动释放');
  } finally {
    h.shutdown();
  }
});

test('全链路：脚本 claim("hunt") 合法，狩猎反射在覆盖期间不启动，结束后自动释放', async () => {
  let started = 0;
  let releaseWait = (): void => {};
  const h = makeHarness({
    reflexes: [COMBAT, HUNT],
    runReflex: async () => {
      started += 1;
    },
  });
  h.hold = async (name, args) => {
    if (name === 'wait') {
      return new Promise<string>((resolve) => {
        releaseWait = () => resolve('等完了');
      });
    }
    return `${name}:${JSON.stringify(args)}`;
  };
  try {
    const code = ["await reflexes.claim('hunt');", 'await wait({});', "return '结束';"].join('\n');
    await h.runner.toolText('RunScript', { code, timeoutSeconds: 30, descriptions: '测试' });
    await waitFor(() => h.calls.some((call) => call.name === 'wait'));
    assert.deepEqual(h.runner.control.body?.overrides, ['hunt']);
    assert.equal(h.runner.canStartReflex('hunt'), false, '脚本覆盖期间狩猎反射入口拒绝');

    h.runner.notify(event('hunt'));
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(started, 0, '被覆盖的狩猎反射不能启动');

    releaseWait();
    await waitFor(() => h.writes.some((line) => line.includes('RunScript 完成')));
    assert.equal(h.runner.control.body, null);
    assert.equal(h.runner.canStartReflex('hunt'), true, '脚本结束后覆盖自动释放');
  } finally {
    h.shutdown();
  }
});

test('全链路：Stop 杀死运行中的脚本进程，不产生完成事件', async () => {
  const observed: { signal: AbortSignal | null } = { signal: null };
  const h = makeHarness();
  h.hold = async (name, _args, context) => {
    observed.signal = context.signal;
    return new Promise<string>((_resolve, reject) => {
      context.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
  };
  try {
    await h.runner.toolText('RunScript', {
      code: "await wait({}); return '不该到这里';",
      timeoutSeconds: 30,
      descriptions: '测试',
    });
    await waitFor(() => observed.signal != null);
    const stopped = await h.runner.stop();
    assert.match(stopped, /已停止 RunScript/);
    assert.equal(observed.signal?.aborted, true, 'Stop 必须 abort 脚本等待中的原语');
    assert.match(h.runner.describe(), /body=idle/);
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(
      h.writes.some((line) => line.includes('RunScript 完成')),
      false,
      'Stop 不产生完成事件',
    );
  } finally {
    h.shutdown();
  }
});

test('全链路：脚本执行中世界事件只写不唤醒，玩家消息立即唤醒，脚本完成再唤醒', async () => {
  let releaseWait = (): void => {};
  const h = makeHarness();
  h.hold = async (name) => {
    if (name === 'wait') {
      return new Promise<string>((resolve) => {
        releaseWait = () => resolve('ok');
      });
    }
    return 'ok';
  };
  try {
    await h.runner.toolText('RunScript', {
      code: 'await wait({}); return 1;',
      timeoutSeconds: 30,
      descriptions: '测试',
    });
    await waitFor(() => h.calls.some((call) => call.name === 'wait'));

    h.runner.notify({ ...event('player.near', false), level: 3, type: 'player.near', text: '玩家靠近' });
    await h.runner.settleDelivery();
    assert.equal(h.wakes(), 0, '世界事件在脚本执行中只记录');

    h.runner.notify({
      type: 'player.chat',
      phase: 'point',
      kind: 'User',
      level: 3,
      payload: {},
      text: '你在吗',
      ts: 0,
    });
    await waitFor(() => h.wakes() === 1, 1000);

    releaseWait();
    await waitFor(() => h.writes.some((line) => line.includes('RunScript 完成')));
    await waitFor(() => h.wakes() === 2);
  } finally {
    h.shutdown();
  }
});

test('全链路：脚本 claim("mlg") 期间落地垫反射不启动，脚本结束后覆盖自动释放', async () => {
  let started = 0;
  let releaseWait = (): void => {};
  const h = makeHarness({
    reflexes: [MLG],
    runReflex: async () => {
      started += 1;
    },
  });
  h.hold = async (name, args) => {
    if (name === 'wait') {
      return new Promise<string>((resolve) => {
        releaseWait = () => resolve('等完了');
      });
    }
    return `${name}:${JSON.stringify(args)}`;
  };
  try {
    const code = ["await reflexes.claim('mlg');", 'await wait({});', "return '结束';"].join('\n');
    await h.runner.toolText('RunScript', { code, timeoutSeconds: 30, descriptions: '测试' });
    await waitFor(() => h.calls.some((call) => call.name === 'wait'));
    assert.deepEqual(h.runner.control.body?.overrides, ['mlg']);
    assert.equal(h.runner.canStartReflex('mlg'), false, '脚本覆盖期间落地垫反射入口拒绝');

    h.runner.notify(event('mlg'));
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(started, 0, '被覆盖的落地垫反射不能启动');

    releaseWait();
    await waitFor(() => h.writes.some((line) => line.includes('RunScript 完成')));
    assert.equal(h.runner.control.body, null);
    assert.equal(h.runner.canStartReflex('mlg'), true, '脚本结束后覆盖自动释放');
  } finally {
    h.shutdown();
  }
});
test('全链路：Stop 杀死脚本时调用脚本内当前动作登记的清理钩子', async () => {
  const stops: Array<{ name: string; checkpoint: unknown }> = [];
  let cleanupHostSignal: AbortSignal | null = null;
  // 通过 body 的 stop 钩子验证清理链：给脚本宿主补一个 stop 实现。
  // makeHarness 没暴露 host，所以直接用一个独立的沙箱原语构造最小身体。
  const calls: string[] = [];
  const host: ScriptHost = {
    actions: ['furnace'],
    validateAction: (name, args) => ({ ok: true, args: { ...args, descriptions: '脚本调用' } }),
    async invoke(name, args, context) {
      calls.push(name);
      void args;
      return new Promise<string>((_resolve, reject) => {
        context.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    },
    async resume() {
      return '';
    },
    canResume: () => true,
    observe: () => ({}),
    locateBlock: () => null,
    reflexNames: [],
    overridableReflexes: [],
    async stop(name, _args, context, checkpoint) {
      cleanupHostSignal = context.signal;
      stops.push({ name, checkpoint });
      return '熔炉已清空';
    },
  };
  const { primitive, shutdown } = createScriptPrimitive(host);
  const body: Body = {
    execute: async (_name, args, context) => ({ text: await primitive(args, context) }),
    canResume: (name) => name === 'RunScript',
    canSuspend: (name) => name === 'RunScript',
    suspend: async (_name, args, context) => primitive.suspend(args, context),
    resume: async (_name, args, context, checkpoint) => primitive.resume(args, context, checkpoint),
    stop: async (_name, context, checkpoint) => primitive.stop(context, checkpoint),
  };
  const runner = new Runner({
    tools: TOOLS,
    body,
    deps: {
      write: async () => {},
      wake: async () => ({ started: true, settled: Promise.resolve('done') }),
      abort: async () => {},
    },
    reflexes: [],
    now: () => 1000,
  });
  try {
    await runner.toolText('RunScript', {
      code: "await furnace({ op: 'smelt' });",
      timeoutSeconds: 30,
      descriptions: '测试清理',
    });
    await waitFor(() => calls.length === 1);
    const text = await runner.stop();
    assert.match(text, /已停止 RunScript/);
    assert.match(text, /熔炉已清空/);
    assert.equal(stops.length, 1);
    assert.equal(stops[0]?.name, 'furnace');
    assert.ok(cleanupHostSignal != null, '清理钩子拿到自己的信号');
  } finally {
    shutdown();
  }
});
