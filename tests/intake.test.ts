/** 事件投递：事件只写一次；唤醒是独立令牌，经网关决定何时启动运行。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventIntake } from '../src/core/intake.ts';
import type { IntakeDeps, WakeAttempt } from '../src/core/intake.ts';
import type { Kind, Level, LogEvent } from '../src/core/events.ts';

const event = (
  type: string,
  level: Level,
  text = type,
  extra: Partial<Pick<LogEvent, 'phase' | 'key' | 'kind' | 'silent'>> = {},
): LogEvent => ({
  type,
  phase: extra.phase ?? 'point',
  ...(extra.key == null ? {} : { key: extra.key }),
  kind: extra.kind ?? ('World' as Kind),
  level,
  payload: {},
  text,
  ...(extra.silent === true ? { silent: true } : {}),
  ts: 0,
});

const tick = async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 0));
};

const waitFor = async (check: () => boolean, timeoutMs = 1000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('waitFor 超时');
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
};

interface Harness {
  intake: EventIntake;
  writes: string[];
  wakes: number;
  timeline: string[];
  actions: string[];
  errors: string[];
  aborts: () => number;
  setWake: (impl: () => Promise<WakeAttempt | void>) => void;
}

function harness(): Harness {
  const intake = new EventIntake();
  const writes: string[] = [];
  const timeline: string[] = [];
  const actions: string[] = [];
  const errors: string[] = [];
  let wakes = 0;
  let aborts = 0;
  let canWake = true;
  let wakeImpl: () => Promise<WakeAttempt | void> = async () => {
    wakes += 1;
    timeline.push('wake');
    return { started: true, settled: Promise.resolve('done') };
  };
  const deps: IntakeDeps = {
    write: async (_events, text) => {
      writes.push(text);
      timeline.push(`write:${text}`);
    },
    wake: async () => {
      return wakeImpl();
    },
    abort: async () => {
      aborts += 1;
      timeline.push('abort');
    },
    onEvent: (item, action) => actions.push(`${item.type}:${action}`),
    onError: (error) => errors.push(String(error)),
  };
  intake.attach(deps, { canWake: () => canWake });
  return {
    intake,
    writes,
    get wakes() {
      return wakes;
    },
    timeline,
    actions,
    errors,
    aborts: () => aborts,
    setWake: (impl) => {
      wakeImpl = impl;
    },
  };
}

test('L2 只写记录、不唤醒', async () => {
  const h = harness();
  h.intake.notify(event('inventory.changed', 2, '背包变了'));
  await h.intake.settle();
  await tick();
  assert.deepEqual(h.writes, ['背包变了']);
  assert.equal(h.wakes, 0);
  assert.deepEqual(h.actions, ['inventory.changed:written']);
});

test('L3 空闲：事件只写一次，另发一次唤醒（不携带文本）', async () => {
  const h = harness();
  h.intake.notify(event('player.chat', 3, '来砍树'));
  await h.intake.settle();
  await waitFor(() => h.wakes === 1);
  assert.deepEqual(h.writes, ['来砍树']);
  assert.equal(h.wakes, 1);
  assert.deepEqual(h.timeline, ['write:来砍树', 'wake']);
  assert.deepEqual(h.actions, ['player.chat:steer']);
});

test('反射期间事件照常写一次，唤醒等反射结束', async () => {
  const h = harness();
  h.intake.reflexStarted();
  h.intake.notify(event('flee', 5, '开撤', { phase: 'enter', silent: true }));
  h.intake.notify(event('danger', 3, '危险出现', { phase: 'enter', key: 'danger' }));
  await h.intake.settle();
  await tick();
  assert.equal(h.writes.length, 1);
  assert.match(h.writes[0] ?? '', /\[开始\] 开撤\n\n\[开始\] 危险出现/);
  assert.equal(h.wakes, 0, '反射占用期间不唤醒');
  h.intake.reflexFinished();
  await waitFor(() => h.wakes === 1);
  assert.equal(h.writes.length, 1, '唤醒不重写文本');
});

test('正在等待会话空闲时事件不重复写；空闲后重试唤醒', async () => {
  const h = harness();
  let resolveIdle: (v: 'idle') => void = () => {};
  const idle = new Promise<'idle'>((resolve) => {
    resolveIdle = resolve;
  });
  let calls = 0;
  h.setWake(async () => {
    calls += 1;
    if (calls === 1) return { started: false, settled: idle };
    return { started: true, settled: Promise.resolve('done') };
  });
  h.intake.notify(event('player.chat', 3, '在吗'));
  await h.intake.settle();
  await waitFor(() => calls === 1);
  assert.equal(h.writes.length, 1);
  resolveIdle('idle');
  await waitFor(() => calls === 2);
  assert.deepEqual(h.writes, ['在吗'], '同一事件只写一次');
  h.intake.notify(event('player.chat', 3, '再来'));
  await h.intake.settle();
  await waitFor(() => calls === 3);
  assert.deepEqual(h.writes, ['在吗', '再来']);
});

test('运行被中止：保留未读唤醒，重试只唤醒不重写事件', async () => {
  const h = harness();
  let settleFirst: (s: 'aborted') => void = () => {};
  let settleSecond: (s: 'done') => void = () => {};
  let calls = 0;
  h.setWake(async () => {
    calls += 1;
    if (calls === 1) {
      return {
        started: true,
        settled: new Promise<'aborted'>((resolve) => {
          settleFirst = resolve;
        }),
      };
    }
    return {
      started: true,
      settled: new Promise<'done'>((resolve) => {
        settleSecond = resolve;
      }),
    };
  });
  h.intake.notify(event('tool.done', 3, '挖完了', { kind: 'Tool' }));
  await h.intake.settle();
  await waitFor(() => calls === 1);
  assert.deepEqual(h.writes, ['挖完了']);
  settleFirst('aborted');
  await waitFor(() => calls === 2);
  assert.deepEqual(h.writes, ['挖完了'], '中止重试不重写事件');
  settleSecond('done');
  await tick();
  await tick();
  assert.equal(calls, 2, '完成后不再重试');
});

test('请求成功完成后推进已读：运行期间写入事件被看到则不再额外唤醒', async () => {
  const h = harness();
  let resolveIdle: (s: 'idle') => void = () => {};
  let calls = 0;
  h.setWake(async () => {
    calls += 1;
    return {
      started: false,
      settled: new Promise<'idle'>((resolve) => {
        resolveIdle = resolve;
      }),
    };
  });
  h.intake.notify(event('player.chat', 3, '消息'));
  await h.intake.settle();
  await waitFor(() => calls === 1);
  h.intake.requestStarted();
  h.intake.requestFinished(true);
  resolveIdle('idle');
  await tick();
  await tick();
  assert.equal(calls, 1, '模型已在当前请求中看到事件，不再补一次唤醒');
  assert.deepEqual(h.writes, ['消息']);
});

test('失败运行清除本次唤醒，避免永久循环；新事件仍可再次唤醒', async () => {
  const h = harness();
  let calls = 0;
  h.setWake(async () => {
    calls += 1;
    return { started: true, settled: Promise.resolve(calls === 1 ? 'failed' : 'done') };
  });
  h.intake.notify(event('a', 3, '第一条'));
  await h.intake.settle();
  await waitFor(() => calls === 1);
  await tick();
  assert.equal(calls, 1);
  h.intake.notify(event('b', 3, '第二条'));
  await h.intake.settle();
  await waitFor(() => calls === 2);
  assert.deepEqual(h.writes, ['第一条', '第二条']);
});

test('唤醒网关：不允许时不唤醒，状态变化后补唤醒；收到待唤醒类型', async () => {
  const intake = new EventIntake();
  let allowed = false;
  const kindsSeen: Array<ReadonlySet<Kind>> = [];
  let wakes = 0;
  const writes: string[] = [];
  intake.attach(
    {
      write: async (_events, text) => {
        writes.push(text);
      },
      wake: async () => {
        wakes += 1;
        return { started: true, settled: Promise.resolve('done') };
      },
      abort: async () => {},
    },
    {
      canWake: (kinds) => {
        kindsSeen.push(kinds);
        return allowed;
      },
    },
  );
  intake.notify(event('danger', 3, '危险', { kind: 'World' }));
  await intake.settle();
  await tick();
  assert.equal(wakes, 0);
  assert.ok(kindsSeen.length > 0 && kindsSeen[0]?.has('World'));
  allowed = true;
  intake.stateChanged();
  await waitFor(() => wakes === 1);
  assert.deepEqual(writes, ['危险']);
});

test('无文本唤醒请求：不写事件，直接进入已放置序列并可唤醒', async () => {
  const h = harness();
  h.intake.requestWake('Tool');
  await waitFor(() => h.wakes === 1);
  assert.deepEqual(h.writes, []);
});

test('成对顺序：enter 写入后 exit 才写，不因先到而倒序', async () => {
  const h = harness();
  h.intake.notify(event('danger', 3, '危险出现', { phase: 'enter', key: 'danger' }));
  h.intake.notify(event('danger', 2, '危险解除', { phase: 'exit', key: 'danger' }));
  await h.intake.settle();
  await tick();
  assert.deepEqual(
    h.timeline.filter((line) => line.startsWith('write:')),
    ['write:[开始] 危险出现', 'write:[结束] 危险解除'],
  );
});

test('写入尚未落定前不启动唤醒；落定后只唤醒一次', async () => {
  const intake = new EventIntake();
  let releaseWrite: () => void = () => {};
  const writeGate = new Promise<void>((resolve) => {
    releaseWrite = resolve;
  });
  const timeline: string[] = [];
  intake.attach({
    write: async (_events, text) => {
      timeline.push(`write:${text}`);
      await writeGate;
    },
    wake: async () => {
      timeline.push('wake');
      return { started: true, settled: Promise.resolve('done') };
    },
    abort: async () => {},
  });
  intake.notify(event('player.chat', 3, '你好'));
  await tick();
  assert.deepEqual(timeline, ['write:你好'], '写入未完成不唤醒');
  releaseWrite();
  await intake.settle();
  await waitFor(() => timeline.includes('wake'));
  assert.deepEqual(timeline, ['write:你好', 'wake']);
});

test('L4 先写记录再打断；L5 非静默写记录并打断、不唤醒；静默 L5 不打断', async () => {
  const h = harness();
  h.intake.requestStarted();
  h.intake.notify(event('preempt', 4, '紧急'));
  await h.intake.settle();
  await waitFor(() => h.wakes === 1);
  assert.deepEqual(h.writes, ['紧急']);
  assert.equal(h.aborts(), 1);
  assert.deepEqual(
    h.timeline.filter((line) => line.startsWith('write:') || line === 'abort' || line === 'wake'),
    ['write:紧急', 'abort', 'wake'],
    '先写记录，再打断，最后唤醒',
  );
  assert.deepEqual(h.actions, ['preempt:preempt']);

  const h2 = harness();
  h2.intake.requestStarted();
  h2.intake.notify(event('self.death', 5, '你死了'));
  await h2.intake.settle();
  await tick();
  assert.deepEqual(h2.writes, ['你死了']);
  assert.equal(h2.aborts(), 1);
  assert.equal(h2.wakes, 0);

  const h3 = harness();
  h3.intake.notify(event('combat', 5, '战斗接管', { silent: true }));
  await h3.intake.settle();
  assert.equal(h3.aborts(), 0);
  assert.equal(h3.wakes, 0);
});

test('等级 1 是非法协议：记录错误并丢弃', async () => {
  const h = harness();
  h.intake.notify(event('weird', 1 as Level));
  await h.intake.settle();
  assert.equal(h.errors.length, 1);
  assert.deepEqual(h.writes, []);
});

test('write 失败：一批只试一次，不唤醒；下一条事件触发重试', async () => {
  const intake = new EventIntake();
  let attempts = 0;
  let wakes = 0;
  const errors: unknown[] = [];
  let fail = true;
  intake.attach({
    write: async () => {
      attempts += 1;
      if (fail) throw new Error('disk full');
    },
    wake: async () => {
      wakes += 1;
      return { started: true, settled: Promise.resolve('done') };
    },
    abort: async () => {},
    onError: (error) => errors.push(error),
  });
  intake.notify(event('a', 3));
  await intake.settle();
  await tick();
  assert.equal(attempts, 1);
  assert.equal(wakes, 0, '写入失败不启动唤醒');
  assert.equal(errors.length, 1);
  fail = false;
  intake.notify(event('b', 2));
  await intake.settle();
  await waitFor(() => wakes === 1);
  assert.equal(attempts, 2);
});

test('interrupt：没有运行在飞时是空操作；请求在飞时中止；abort 失败不抛出', async () => {
  const h = harness();
  await h.intake.interrupt();
  assert.equal(h.aborts(), 0, '空闲时为空操作');
  h.intake.requestStarted();
  await h.intake.interrupt();
  assert.equal(h.aborts(), 1);
  let errors = 0;
  const intake = new EventIntake();
  intake.attach({
    write: async () => {},
    wake: async () => {},
    abort: async () => {
      throw new Error('abort failed');
    },
    onError: () => {
      errors += 1;
    },
  });
  intake.requestStarted();
  await intake.interrupt();
  assert.equal(errors, 1);
});

test('模型运行活跃贯穿多轮请求：requestFinished 不清活跃，runEnded 才清', async () => {
  const h = harness();
  h.intake.requestStarted();
  h.intake.requestFinished(true);
  await h.intake.interrupt();
  assert.equal(h.aborts(), 1, '请求结束但运行未结束时仍能中止运行');
  const h2 = harness();
  h2.intake.requestStarted();
  h2.intake.runEnded();
  await h2.intake.interrupt();
  assert.equal(h2.aborts(), 0, '运行结束后 interrupt 是空操作');
});

test('失败/中止的响应不推进已读：保留未读唤醒等待重试', async () => {
  const h = harness();
  let resolveFirst: (s: 'aborted') => void = () => {};
  let calls = 0;
  h.setWake(async () => {
    calls += 1;
    if (calls === 1) {
      return {
        started: true,
        settled: new Promise<'aborted'>((resolve) => {
          resolveFirst = resolve;
        }),
      };
    }
    return { started: true, settled: Promise.resolve('done') };
  });
  h.intake.notify(event('player.chat', 3, '收到'));
  await h.intake.settle();
  await waitFor(() => calls === 1);
  h.intake.requestStarted();
  h.intake.requestFinished(false);
  resolveFirst('aborted');
  await waitFor(() => calls === 2);
  assert.equal(h.writes.length, 1);
});

test('无文本唤醒不会越过仍未写入的较早唤醒事件', async () => {
  const intake = new EventIntake();
  let releaseWrite: () => void = () => {};
  const writeGate = new Promise<void>((resolve) => {
    releaseWrite = resolve;
  });
  const timeline: string[] = [];
  let wakes = 0;
  intake.attach({
    write: async (_events, text) => {
      timeline.push(`write:${text}`);
      await writeGate;
    },
    wake: async () => {
      wakes += 1;
      timeline.push('wake');
      return { started: true, settled: Promise.resolve('done') };
    },
    abort: async () => {},
  });
  intake.notify(event('player.chat', 3, '先到的事件'));
  await tick();
  intake.requestWake('Tool');
  await tick();
  assert.equal(wakes, 0, '更早的唤醒事件尚未放置就绪，不启动唤醒');
  releaseWrite();
  await intake.settle();
  await waitFor(() => wakes === 1);
  assert.deepEqual(timeline, ['write:先到的事件', 'wake']);
});

test('wake 失败：上报错误并清除本次待唤醒，不抛未处理 rejection', async () => {
  const h = harness();
  let calls = 0;
  h.setWake(async () => {
    calls += 1;
    if (calls === 1) throw new Error('wake boom');
    return { started: true, settled: Promise.resolve('done') };
  });
  h.intake.notify(event('a', 3, '第一条'));
  await h.intake.settle();
  await waitFor(() => calls === 1);
  await waitFor(() => h.errors.some((line) => line.includes('wake boom')));
  h.intake.notify(event('b', 3, '第二条'));
  await h.intake.settle();
  await waitFor(() => calls === 2);
  assert.equal(h.writes.length, 2);
});

test('并发批次下 L4/L5 抢占：等本事件批次写入受理后才打断', async () => {
  const intake = new EventIntake();
  let releaseFirst: () => void = () => {};
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const timeline: string[] = [];
  let wakes = 0;
  intake.attach({
    write: async (_events, text) => {
      timeline.push(`write-start:${text}`);
      if (text === 'a') await firstGate;
      timeline.push(`write-end:${text}`);
    },
    wake: async () => {
      wakes += 1;
      timeline.push('wake');
      return { started: true, settled: Promise.resolve('done') };
    },
    abort: async () => {
      timeline.push('abort');
    },
  });
  intake.requestStarted();
  intake.notify(event('a', 2, 'a'));
  await tick();
  assert.deepEqual(timeline, ['write-start:a']);
  intake.notify(event('preempt', 4, 'b'));
  await tick();
  assert.ok(!timeline.includes('abort'), '上一批还在写时不能提前打断');
  releaseFirst();
  await intake.settle();
  await waitFor(() => wakes === 1);
  assert.deepEqual(timeline, ['write-start:a', 'write-end:a', 'write-start:b', 'write-end:b', 'abort', 'wake']);
});
