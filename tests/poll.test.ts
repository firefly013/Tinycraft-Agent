/** 运维脚本（monitor/supervise/self supervisor）的共享纯函数：忙闲、参数、日志窗口、预算与状态机。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  accumulateCrash,
  accumulateRestart,
  actionTiming,
  argValue,
  evaluateSelfBudget,
  formatLogLine,
  initialSelfSupervisorState,
  numberArg,
  parseMonitorConfig,
  parseSelfSupervisorConfig,
  parseSuperviseConfig,
  planLogWindow,
  statusProbeBudget,
  transitionSelfSupervisor,
} from '../scripts/poll.ts';
import type { SelfSupervisorState } from '../scripts/poll.ts';
import type { CurrentAction } from '../src/agent/runner.ts';

const ACTION: CurrentAction = { name: 'mineBlock', by: 'model', startedAt: 5_000 };
const SELF_OPTIONS = { crashDelayMs: 3000, maxCrashes: 3 };

test('actionTiming：action=null → 不忙、名字为「空闲」、时长 0', () => {
  assert.deepEqual(actionTiming(null, 99_000), { busy: false, name: '空闲', heldSec: 0 });
});

test('actionTiming：占用中 → 时长由 startedAt 直算（服务器时间戳），与展示文本无关', () => {
  assert.deepEqual(actionTiming(ACTION, 8_000), { busy: true, name: 'mineBlock', heldSec: 3 });
});

test('actionTiming：名字带「空闲」字样的动作仍算忙——旧 /^(空闲|idle)/ 正则会把它误判成空闲', () => {
  const weird: CurrentAction = { name: '空闲检测器', by: 'reflex', startedAt: 0 };
  assert.equal(actionTiming(weird, 10_000).busy, true);
});

test('planLogWindow：首 poll 展示窗口内全部物理行（包含空行），不再静默只留末尾 3 行', () => {
  const win = { lines: ['a', 'b', '', 'd'], startLine: 0, fileKey: 'f1' };
  assert.deepEqual(planLogWindow({ lastLine: null, fileKey: null }, win), { action: 'emit', startIndex: 0 });
  assert.deepEqual(
    planLogWindow({ lastLine: null, fileKey: null }, { lines: ['x', 'y'], startLine: 10, fileKey: 'f1' }),
    {
      action: 'emit',
      startIndex: 0,
    },
  );
});

test('planLogWindow：后续按物理行号续读（lines 连续且含空行，startLine + index 成立）', () => {
  const win = { lines: ['a', 'b', '', 'd'], startLine: 10, fileKey: 'f1' }; // 物理行 10..13
  assert.deepEqual(planLogWindow({ lastLine: 11, fileKey: 'f1' }, win), { action: 'emit', startIndex: 2 });
  // 窗口正好追上游标（没有新行）：正常 emit 0 行，不能误判成重写
  assert.deepEqual(planLogWindow({ lastLine: 13, fileKey: 'f1' }, win), { action: 'emit', startIndex: 4 });
});

test('planLogWindow：空行跨窗口时下标仍按物理行号对齐，不跳行不漏行', () => {
  const fileKey = 'f1';
  // 物理行：0='a' 1='' 2='b' 3='' 4='c'
  // 第一窗口处理了 0..0，第二窗口从物理行 1（空行）开始
  const second = { lines: ['', 'b'], startLine: 1, fileKey };
  assert.deepEqual(planLogWindow({ lastLine: 0, fileKey }, second), { action: 'emit', startIndex: 0 });
  // 第二窗口处理后游标到物理行 2；第三窗口从物理行 2 开始，空行 3 依然占位
  const third = { lines: ['b', '', 'c'], startLine: 2, fileKey };
  assert.deepEqual(planLogWindow({ lastLine: 2, fileKey }, third), { action: 'emit', startIndex: 1 });
});

test('planLogWindow：窗口越过未读行（日志爆发）→ refetch 完整日志后续读，不静默漏行', () => {
  assert.deepEqual(planLogWindow({ lastLine: 5, fileKey: 'f1' }, { lines: ['x', 'y'], startLine: 50, fileKey: 'f1' }), {
    action: 'refetch',
  });
  const all = Array.from({ length: 600 }, (_, i) => `line-${i}`);
  // tail=200 固定窗口只剩 400..599，跳过 100..399；重拉完整日志后应从 100 续上。
  assert.deepEqual(
    planLogWindow({ lastLine: 99, fileKey: 'f1' }, { lines: all.slice(400), startLine: 400, fileKey: 'f1' }),
    { action: 'refetch' },
  );
  assert.deepEqual(planLogWindow({ lastLine: 99, fileKey: 'f1' }, { lines: all, startLine: 0, fileKey: 'f1' }), {
    action: 'emit',
    startIndex: 100,
  });
});

test('planLogWindow：变长重写 / 同长重写（fileKey 变化）→ reset-and-refetch，从 0 完整重放', () => {
  // 变长重写：旧游标 50，新文件更长；即使窗口结束已越过游标，也必须按 fileKey 识别并重放
  const longer = { lines: ['n0', 'n1', 'n2'], startLine: 0, fileKey: 'f2' };
  assert.deepEqual(planLogWindow({ lastLine: 50, fileKey: 'f1' }, longer), { action: 'reset-and-refetch' });
  // 同长重写：行列数、startLine 与旧文件完全一致，只有 fileKey 变了
  const sameLength = { lines: ['x', 'y', 'z'], startLine: 0, fileKey: 'f2' };
  assert.deepEqual(planLogWindow({ lastLine: 2, fileKey: 'f1' }, sameLength), { action: 'reset-and-refetch' });
});

test('planLogWindow：换日（新文件 fileKey 变化）→ reset-and-refetch，重拉新文件从 0 重放', () => {
  const nextDay = { lines: ['new-0', 'new-1'], startLine: 0, fileKey: '/logs/agent-20261231.log:1:20' };
  assert.deepEqual(planLogWindow({ lastLine: 500, fileKey: '/logs/agent-20261230.log:9:9999' }, nextDay), {
    action: 'reset-and-refetch',
  });
});

test('planLogWindow：截断/重写（窗口结束不超过游标，或窗口为空）→ reset-and-refetch', () => {
  assert.deepEqual(
    planLogWindow({ lastLine: 50, fileKey: 'f1' }, { lines: ['x', 'y'], startLine: 10, fileKey: 'f1' }),
    {
      action: 'reset-and-refetch',
    },
  );
  assert.deepEqual(planLogWindow({ lastLine: 10, fileKey: 'f1' }, { lines: [], startLine: 0, fileKey: 'f1' }), {
    action: 'reset-and-refetch',
  });
});

test('statusProbeBudget：以文档化的 /status 无响应上限算 Abort 预算，到点标 unresponsive', () => {
  assert.deepEqual(statusProbeBudget(1_000, 1_000, 90_000), { timeoutMs: 90_000, unresponsive: false });
  assert.deepEqual(statusProbeBudget(1_000, 30_000, 90_000), { timeoutMs: 61_000, unresponsive: false });
  assert.deepEqual(statusProbeBudget(1_000, 91_000, 90_000), { timeoutMs: 0, unresponsive: true });
  // 时钟回拨不产生负 elapsed / 超过上限的预算
  assert.deepEqual(statusProbeBudget(5_000, 4_000, 90_000), { timeoutMs: 90_000, unresponsive: false });
});

test('formatLogLine：保留完整原始行，不跳过 debug/request、不丢 payload/未知字段', () => {
  const event = JSON.stringify({
    ts: '2026-12-27T00:00:00.000Z',
    level: 'info',
    mod: 'event',
    type: 'self.death',
    eventLevel: 5,
    text: '你死了',
    payload: { cause: 'lava', nested: [1, 2, { x: 3 }] },
  });
  assert.equal(formatLogLine(event), `  ${event}`);

  const debug = JSON.stringify({ level: 'debug', mod: 'trace', detail: 'claim model mineBlock', extra: '保留' });
  assert.equal(formatLogLine(debug), `  ${debug}`);

  const request = JSON.stringify({ level: 'info', mod: 'request', page: 2, bytes: 1234 });
  assert.equal(formatLogLine(request), `  ${request}`);

  assert.equal(formatLogLine('not json'), '  not json');
  assert.equal(formatLogLine(''), '  ');
});

test('argValue：支持 --name value 与 --name=value；缺值/未知/重复/位置/短选项报错', () => {
  assert.equal(argValue(['--port', '40000'], 'port'), '40000');
  assert.equal(argValue(['--port=40000'], 'port'), '40000');
  assert.equal(argValue([], 'port', '39002'), '39002');
  assert.throws(() => argValue(['--port'], 'port'), /--port.*缺少值/);
  assert.throws(() => argValue(['--port', '--stuck', '600'], 'port'), /--port.*缺少值/);
  assert.throws(() => argValue(['--port='], 'port'), /--port.*缺少值/);
  assert.throws(() => argValue(['--intervl', '500'], 'interval'), /未知参数 --intervl/);
  assert.throws(() => argValue(['--port', '1', '--port', '2'], 'port'), /--port.*重复/);
  assert.throws(() => argValue(['extra'], 'port'), /未知位置参数.*extra/);
  assert.throws(() => argValue(['-p', '40000'], 'port'), /未知短选项 -p/);
});

test('numberArg：显式校验非法数字、小数与非有限值，不落成 NaN', () => {
  assert.equal(numberArg([], 'interval', 2000, { min: 500, integer: true }), 2000);
  assert.equal(numberArg(['--interval', '500'], 'interval', 2000, { min: 500, integer: true }), 500);
  for (const bad of ['abc', 'NaN', 'Infinity', '', '12x']) {
    assert.throws(
      () => numberArg(['--interval', bad], 'interval', 2000, { min: 500, integer: true }),
      /--interval.*(不是合法数字|缺少值)/,
    );
  }
  assert.throws(
    () => numberArg(['--interval', '12.5'], 'interval', 2000, { min: 500, integer: true }),
    /--interval.*整数/,
  );
  assert.throws(
    () => numberArg(['--interval', '499'], 'interval', 2000, { min: 500, integer: true }),
    /--interval.*不能小于 500/,
  );
  assert.throws(
    () => numberArg(['--port', '70000'], 'port', 39002, { min: 1, max: 65535, integer: true }),
    /--port.*不能大于 65535/,
  );
  assert.throws(() => numberArg(['--intervl', '500'], 'interval', 2000), /未知参数 --intervl/);
});

test('monitor 参数：保留默认值、文档最小值语义与非法值报错', () => {
  assert.deepEqual(parseMonitorConfig([], undefined), {
    port: 39002,
    intervalMs: 2000,
    stuckSec: 600,
    logDir: 'bots/agent/logs',
  });
  assert.deepEqual(
    parseMonitorConfig(['--port=40001', '--interval', '500', '--stuck', '60', '--logdir', '/tmp/logs'], 'alice'),
    { port: 40001, intervalMs: 500, stuckSec: 60, logDir: '/tmp/logs' },
  );
  assert.equal(parseMonitorConfig([], 'alice').logDir, 'bots/alice/logs');
  assert.throws(() => parseMonitorConfig(['--interval', '499'], undefined), /--interval.*不能小于 500/);
  assert.throws(() => parseMonitorConfig(['--stuck', '59'], undefined), /--stuck.*不能小于 60/);
  assert.throws(() => parseMonitorConfig(['--port', 'abc'], undefined), /--port.*不是合法数字/);
  assert.throws(() => parseMonitorConfig(['--port', '0'], undefined), /--port.*不能小于 1/);
  assert.throws(() => parseMonitorConfig(['--port', '65536'], undefined), /--port.*不能大于 65535/);
});

test('参数严格校验：拼错/未知/重复/位置参数/短选项都报错并指出来源', () => {
  assert.throws(() => parseMonitorConfig(['--intervl', '500'], undefined), /未知参数 --intervl/);
  assert.throws(() => parseSuperviseConfig(['--restartlimit', '3'], undefined), /未知参数 --restartlimit/);
  assert.throws(() => parseSelfSupervisorConfig(['--max-crash', '2'], '/repo/app'), /未知参数 --max-crash/);
  assert.throws(() => parseMonitorConfig(['--port', '40000', '--port', '40001'], undefined), /--port.*重复/);
  assert.throws(() => parseSuperviseConfig(['--port=40000', '--port', '40001'], undefined), /--port.*重复/);
  assert.throws(() => parseSelfSupervisorConfig(['--branch=a', '--branch=b'], '/repo/app'), /--branch.*重复/);
  assert.throws(() => parseMonitorConfig(['extra'], undefined), /未知位置参数.*extra/);
  assert.throws(() => parseSuperviseConfig(['--port', '40000', 'extra'], undefined), /未知位置参数.*extra/);
  assert.throws(() => parseSelfSupervisorConfig(['-b', 'x'], '/repo/app'), /未知短选项 -b/);
});

test('supervise 参数：保留默认值、restart-limit 最小值 1 与非法值报错', () => {
  assert.deepEqual(parseSuperviseConfig([], undefined), {
    port: 39002,
    stuckSec: 600,
    restartLimit: 8,
    logDir: 'bots/agent/logs',
  });
  assert.deepEqual(
    parseSuperviseConfig(['--port', '40001', '--stuck', '60', '--restart-limit', '1', '--logdir', 'logs'], 'bob'),
    { port: 40001, stuckSec: 60, restartLimit: 1, logDir: 'logs' },
  );
  assert.throws(() => parseSuperviseConfig(['--restart-limit', '0'], undefined), /--restart-limit.*不能小于 1/);
  assert.throws(() => parseSuperviseConfig(['--restart-limit', '1.5'], undefined), /--restart-limit.*整数/);
  assert.throws(() => parseSuperviseConfig(['--stuck', 'NaN'], undefined), /--stuck.*不是合法数字/);
  assert.throws(() => parseSuperviseConfig(['--port', '99999'], undefined), /--port.*不能大于 65535/);
});

test('self supervisor 参数：默认 worktree/branch/延迟/上限与显式校验', () => {
  assert.deepEqual(parseSelfSupervisorConfig([], '/repo/app'), {
    worktree: '/repo/app-self',
    branch: 'self/auto',
    crashDelayMs: 3000,
    maxCrashes: 3,
  });
  assert.deepEqual(
    parseSelfSupervisorConfig(
      ['--worktree', '../wt', '--branch=self/test', '--crash-delay-ms', '0', '--max-crashes', '1'],
      '/repo/app',
    ),
    { worktree: '/repo/wt', branch: 'self/test', crashDelayMs: 0, maxCrashes: 1 },
  );
  assert.throws(() => parseSelfSupervisorConfig(['--crash-delay-ms', '-1'], '/repo/app'), /crash-delay-ms.*不能小于 0/);
  assert.throws(
    () => parseSelfSupervisorConfig(['--crash-delay-ms', 'NaN'], '/repo/app'),
    /crash-delay-ms.*不是合法数字/,
  );
  assert.throws(() => parseSelfSupervisorConfig(['--max-crashes', '0'], '/repo/app'), /max-crashes.*不能小于 1/);
  assert.throws(() => parseSelfSupervisorConfig(['--max-crashes', '2.5'], '/repo/app'), /max-crashes.*整数/);
  assert.throws(() => parseSelfSupervisorConfig(['--worktree'], '/repo/app'), /--worktree.*缺少值/);
});

test('重启策略：supervise 累计计数超过上限才放弃；self 崩溃达到上限即停机', () => {
  assert.deepEqual(accumulateRestart(0, 8), { count: 1, exhausted: false });
  assert.deepEqual(accumulateRestart(7, 8), { count: 8, exhausted: false });
  assert.deepEqual(accumulateRestart(8, 8), { count: 9, exhausted: true });

  assert.deepEqual(accumulateCrash(0, 3), { count: 1, exhausted: false });
  assert.deepEqual(accumulateCrash(1, 3), { count: 2, exhausted: false });
  assert.deepEqual(accumulateCrash(2, 3), { count: 3, exhausted: true });
});

test('self 预算判定：与 budget.ts 统一 schema；损坏/exhausted 不一致不再 fail-open', () => {
  assert.deepEqual(evaluateSelfBudget(true, null), { ok: true, exhausted: true });
  assert.deepEqual(evaluateSelfBudget(false, null), { ok: true, exhausted: false });
  assert.deepEqual(evaluateSelfBudget(false, JSON.stringify({ used: 100, limit: 100 })), {
    ok: true,
    exhausted: true,
  });
  assert.deepEqual(evaluateSelfBudget(false, JSON.stringify({ used: 99, limit: 100 })), {
    ok: true,
    exhausted: false,
  });
  assert.deepEqual(evaluateSelfBudget(false, JSON.stringify({ used: 1_000_000, limit: 0 })), {
    ok: true,
    exhausted: false,
  });
  // 最小状态文件：limit 缺省按 0（不限），与 parseBudgetState 一致
  assert.deepEqual(evaluateSelfBudget(false, JSON.stringify({ used: 10 })), { ok: true, exhausted: false });
  // 一致的 exhausted 字段可接受；即使写 false，used>=limit 也按耗尽停机
  assert.deepEqual(
    evaluateSelfBudget(false, JSON.stringify({ used: 100, limit: 100, exhausted: true, updatedAt: 1 })),
    { ok: true, exhausted: true },
  );
  assert.deepEqual(
    evaluateSelfBudget(false, JSON.stringify({ used: 100, limit: 100, exhausted: false, updatedAt: 1 })),
    { ok: true, exhausted: true },
  );

  for (const raw of [
    'not json',
    '[]',
    'null',
    '{"used":"10","limit":100}',
    '{"used":-1,"limit":100}',
    '{"used":10.5,"limit":100}',
    '{"used":10,"limit":1e3}',
    '{"used":10,"limit":9007199254740992}',
    '{"used":10,"limit":100,"updatedAt":null}',
    '{"used":10,"limit":100,"exhausted":"no"}',
  ]) {
    const result = evaluateSelfBudget(false, raw);
    assert.equal(result.ok, false, `应判为损坏而不是当作未耗尽：${raw}`);
    assert.ok(!result.ok && result.reason.length > 0);
  }

  for (const raw of [
    JSON.stringify({ used: 99, limit: 100, exhausted: true, updatedAt: 1 }),
    JSON.stringify({ used: 1_000_000, limit: 0, exhausted: true, updatedAt: 1 }),
  ]) {
    const result = evaluateSelfBudget(false, raw);
    assert.equal(result.ok, false, `exhausted:true 与 used/limit 不一致应 fail-closed：${raw}`);
    assert.match(!result.ok ? result.reason : '', /exhausted/);
  }
});

test('self 状态机：启动、正常退出、崩溃达到上限停机', () => {
  const started = transitionSelfSupervisor(initialSelfSupervisorState(), { type: 'start' }, SELF_OPTIONS);
  assert.equal(started.state.phase, 'running');
  assert.equal(started.state.generation, 1);
  assert.deepEqual(started.effects, [{ type: 'spawn', generation: 1, reason: 'initial' }]);

  const normal = transitionSelfSupervisor(
    started.state,
    { type: 'exit', generation: 1, code: 0, signal: null },
    SELF_OPTIONS,
  );
  assert.equal(normal.state.phase, 'stopped');
  assert.deepEqual(normal.effects, [{ type: 'shutdown', reason: '机器人正常退出', exitCode: 0, killChild: false }]);

  let state: SelfSupervisorState = started.state;
  for (let crash = 1; crash <= 3; crash += 1) {
    const exited = transitionSelfSupervisor(
      state,
      { type: 'exit', generation: state.generation, code: 1, signal: null },
      SELF_OPTIONS,
    );
    assert.equal(exited.state.crashes, crash);
    if (crash < 3) {
      assert.equal(exited.state.phase, 'crash-delay');
      assert.equal(exited.effects[0]?.type, 'crash');
      assert.deepEqual(exited.effects[1], { type: 'schedule-timer', generation: state.generation, delayMs: 3000 });
      const fired = transitionSelfSupervisor(
        exited.state,
        { type: 'timer', generation: exited.state.generation },
        SELF_OPTIONS,
      );
      assert.equal(fired.state.phase, 'running');
      assert.deepEqual(fired.effects, [{ type: 'spawn', generation: fired.state.generation, reason: 'crash' }]);
      state = fired.state;
    } else {
      assert.equal(exited.state.phase, 'stopped');
      assert.deepEqual(
        exited.effects.map((effect) => effect.type),
        ['crash', 'shutdown'],
      );
      assert.deepEqual(exited.effects[1], { type: 'shutdown', reason: '连续崩溃', exitCode: 1, killChild: false });
    }
  }
});

test('self 状态机：崩溃延迟期间收到 Restart 立刻重启并清零崩溃计数，旧定时器不再重复启动', () => {
  const started = transitionSelfSupervisor(initialSelfSupervisorState(), { type: 'start' }, SELF_OPTIONS);
  const crashed = transitionSelfSupervisor(
    started.state,
    { type: 'exit', generation: 1, code: 1, signal: null },
    SELF_OPTIONS,
  );
  assert.equal(crashed.state.phase, 'crash-delay');
  assert.equal(crashed.state.crashes, 1);

  const restarted = transitionSelfSupervisor(
    crashed.state,
    { type: 'restart-request', request: 'abc1234' },
    SELF_OPTIONS,
  );
  assert.equal(restarted.state.phase, 'running');
  assert.equal(restarted.state.crashes, 0);
  assert.equal(restarted.state.generation, 2);
  assert.equal(restarted.state.timerGeneration, null);
  assert.deepEqual(restarted.effects, [{ type: 'cancel-timer' }, { type: 'spawn', generation: 2, reason: 'restart' }]);

  // 旧崩溃定时器即使迟到触发也被忽略：不会出现第二个子进程
  const staleTimer = transitionSelfSupervisor(restarted.state, { type: 'timer', generation: 1 }, SELF_OPTIONS);
  assert.deepEqual(staleTimer.effects, []);
  assert.equal(staleTimer.state.generation, 2);
  // 旧子进程迟到的 exit 同样忽略
  const staleExit = transitionSelfSupervisor(
    restarted.state,
    { type: 'exit', generation: 1, code: 1, signal: null },
    SELF_OPTIONS,
  );
  assert.deepEqual(staleExit.effects, []);
  assert.equal(staleExit.state, restarted.state);
});

test('self 状态机：运行中 Restart 等旧子进程退出后只启动一次并清零计数', () => {
  let state = transitionSelfSupervisor(initialSelfSupervisorState(), { type: 'start' }, SELF_OPTIONS).state;
  // 先制造一次崩溃并延迟重启，得到 crashes=1、running 的状态
  const crashed = transitionSelfSupervisor(state, { type: 'exit', generation: 1, code: 1, signal: null }, SELF_OPTIONS);
  state = transitionSelfSupervisor(crashed.state, { type: 'timer', generation: 1 }, SELF_OPTIONS).state;
  assert.equal(state.phase, 'running');
  assert.equal(state.crashes, 1);

  const requested = transitionSelfSupervisor(state, { type: 'restart-request', request: 'deadbee' }, SELF_OPTIONS);
  assert.equal(requested.state.pendingRestart, 'deadbee');
  assert.deepEqual(requested.effects, [{ type: 'kill-child', signal: 'SIGTERM' }]);
  // 重复 Restart 请求在旧进程退出前只更新请求，不重复发信号/不并发启动
  const secondRequest = transitionSelfSupervisor(
    requested.state,
    { type: 'restart-request', request: 'cafef00' },
    SELF_OPTIONS,
  );
  assert.equal(secondRequest.state.pendingRestart, 'cafef00');
  assert.deepEqual(secondRequest.effects, []);

  const exited = transitionSelfSupervisor(
    secondRequest.state,
    { type: 'exit', generation: state.generation, code: null, signal: 'SIGTERM' },
    SELF_OPTIONS,
  );
  assert.equal(exited.state.phase, 'running');
  assert.equal(exited.state.crashes, 0, '成功 Restart 清零连续崩溃');
  assert.equal(exited.state.pendingRestart, null);
  assert.deepEqual(exited.effects, [{ type: 'spawn', generation: exited.state.generation, reason: 'restart' }]);
});

test('self 状态机：停机取消崩溃定时器，运行中停机才 killChild；重复停机幂等', () => {
  const started = transitionSelfSupervisor(initialSelfSupervisorState(), { type: 'start' }, SELF_OPTIONS);
  const crashed = transitionSelfSupervisor(
    started.state,
    { type: 'exit', generation: 1, code: 1, signal: null },
    SELF_OPTIONS,
  );
  const stoppedDelay = transitionSelfSupervisor(
    crashed.state,
    { type: 'shutdown', reason: '收到 SIGTERM', exitCode: 0 },
    SELF_OPTIONS,
  );
  assert.equal(stoppedDelay.state.phase, 'stopped');
  assert.deepEqual(stoppedDelay.effects, [
    { type: 'cancel-timer' },
    { type: 'shutdown', reason: '收到 SIGTERM', exitCode: 0, killChild: false },
  ]);

  const stoppedRunning = transitionSelfSupervisor(
    started.state,
    { type: 'shutdown', reason: '预算错误', exitCode: 1 },
    SELF_OPTIONS,
  );
  assert.deepEqual(stoppedRunning.effects, [{ type: 'shutdown', reason: '预算错误', exitCode: 1, killChild: true }]);
  assert.deepEqual(
    transitionSelfSupervisor(stoppedRunning.state, { type: 'shutdown', reason: '再次', exitCode: 0 }, SELF_OPTIONS),
    { state: stoppedRunning.state, effects: [] },
  );
});
