/**
 * 装配线：工具调用 ↔ 控制面 ↔ 身体；事件 ↔ 反射层 ↔ 投递。
 *
 * 只有这里同时认识「工具、身体、反射」；core 不认识它们。
 *
 * 动作工具统一契约（旧项目的标准）：
 *   调用 → 控制面 claim → 立刻返回 accepted（后台跑）
 *        → 完成/失败 → 一条 L3 Tool 事件送回模型
 * 同一动作重复下发 → “已在跑（N 秒）”，不重复执行、不排队；
 * 别的动作占着身体 → 直接回 busy（不排队，排队会制造第二遍执行）。
 *
 * 被反射抢占：
 *   claim-reflex → cancel-action（abort 身体）→ 反射跑完 → resume（带检查点）
 *   → 身体从断点继续 → 最终只报一条完成事件，附被打断次数。
 */
import { describe as describeControl, initialState, reduce as reduceControl } from '../core/control.ts';
import type { ControlState, Effect, Input } from '../core/control.ts';
import { EventIntake } from '../core/intake.ts';
import type { IntakeDeps } from '../core/intake.ts';
import { selectReflex } from '../core/reflex.ts';
import type { ReflexSpec } from '../core/reflex.ts';
import { Trace } from '../core/trace.ts';
import type { TraceNote } from '../core/trace.ts';
import type { Kind, LogEvent } from '../core/events.ts';
import type { ActionContext, Body } from '../shared/body.ts';
import { checkArgs } from '../shared/tools.ts';
import type { ToolDeclaration, ToolOutcome } from '../shared/tools.ts';

export type { ActionContext, Body } from '../shared/body.ts';

/** Stop 等动作收手的上限；超过就不等了（清理照做，但会说明）。 */
const STOP_SETTLE_MS = 2_000;
/** 清理本身的上限。 */
const STOP_CLEANUP_MS = 5_000;

const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    (timer as { unref?: () => void }).unref?.();
  });

function formatDuration(ms: number): string {
  if (ms >= 60_000) return ms % 60_000 === 0 ? `${ms / 60_000} 分钟` : `${(ms / 60_000).toFixed(1)} 分钟`;
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)} 秒`;
  return `${ms} 毫秒`;
}

/** 当前动作（结构化）：真源是 state.body；actionSummary() 只是它的快照展示投影。 */
export interface CurrentAction {
  name: string;
  by: 'model' | 'reflex';
  /** 毫秒时间戳（Date.now 口径）；消费方用它直算动作时长。 */
  startedAt: number;
}

export interface RunnerOptions {
  tools: readonly ToolDeclaration[];
  body: Body;
  /** 投递出口（装配层注入）。 */
  deps: IntakeDeps;
  reflexes?: readonly ReflexSpec[];
  /** 反射实现：抢到身体之后真正去干活；被更高优先级抢占时 signal 会 abort。 */
  runReflex?: (name: string, signal: AbortSignal) => Promise<void>;
  /** 每次模型工具调用开始时回调（用于在聊天框里逐条打印）。 */
  onToolCall?: (name: string, args: Record<string, unknown>) => void;
  /**
   * 反射武装了但这次没跑（已在跑 / 让给更高优先级）：观测出口，装配层接落日志。
   * 这是反射触发频率的观测盲区——enter 事件有、控制面 trace 没有，不落就永远说不清
   * "这个反射是没人武装，还是武装了总被占着"。
   */
  onReflexBlocked?: (spec: ReflexSpec, reason: string) => void;
  /**
   * 事件落盘观测出口：每条进入装配线的事件都过一次（notify 是单点）。
   * tool.done、design.* 都从这里走——它们不经过身体的 onEvent，曾经绕过落盘（B7/B8）。
   */
  onEventLog?: (event: LogEvent) => void;
  /** 不占身体、也不进身体的动作：Finish / Stop / UpdateGoal；可以返回 terminate 来结束本轮。 */
  localTools?: Readonly<
    Record<string, (args: Record<string, unknown>) => string | ToolOutcome | Promise<string | ToolOutcome>>
  >;
  /** 每条控制面转移的回调（TRACE=1 时接到日志）。 */
  onTrace?: (note: TraceNote) => void;
  now?: () => number;
}

interface ActiveCall {
  tool: string;
  args: Record<string, unknown>;
  callId: string;
  epoch: number;
  resumable: boolean;
  /** 第几次执行（被抢占后重开一次 +1）。过期结果靠它作废。 */
  attempt: number;
  interrupted: boolean;
  interrupts: number;
  interruptMs: number;
  interruptedAt: number;
  controller: AbortController;
  /** 这一次执行的 promise（runAndDeliver）：Stop 要等它真的收手。 */
  settled: Promise<void>;
  /** 续做时给身体的检查点。 */
  resumeFrom: unknown;
  /** 这次执行是不是"续做"（走 body.resume 而不是 body.execute）。 */
  resuming: boolean;
  /** 本次执行是否被硬超时中止。 */
  timedOut: boolean;
  hardTimer: NodeJS.Timeout | null;
  /** 这条动作的硬超时上限（毫秒）；null = 不设硬超时（由动作自身处理等待/取消）。 */
  hardTimeoutMs: number | null;
}

export class Runner {
  private readonly tools: Map<string, ToolDeclaration>;
  private readonly body: Body;
  private readonly intake: EventIntake;
  private readonly reflexes: readonly ReflexSpec[];
  private readonly runReflexImpl: ((name: string, signal: AbortSignal) => Promise<void>) | null;
  private readonly onToolCall: ((name: string, args: Record<string, unknown>) => void) | null;
  private readonly onEventLog: ((event: LogEvent) => void) | null;
  private readonly onReflexBlocked: ((spec: ReflexSpec, reason: string) => void) | null;
  private readonly localTools: Readonly<
    Record<string, (args: Record<string, unknown>) => string | ToolOutcome | Promise<string | ToolOutcome>>
  >;
  private readonly onTrace: ((note: TraceNote) => void) | null;
  private readonly nowMs: () => number;
  private readonly trace: Trace;
  private state: ControlState = initialState();
  private active: ActiveCall | null = null;
  /** 所有在跑的反射（可能不止一个：被抢的那个要等它真的收手）。 */
  private readonly reflexWorks = new Set<Promise<void>>();
  /** 有序停机清理中：这段时间不再让反射抢身体。 */
  private stopping = false;
  /** 与服务器断线：期间不唤醒模型，等重连事件。 */
  private offline = false;
  /** 角色死亡、尚未重生：期间不唤醒模型，等重生事件。 */
  private dead = false;
  private reflexAbort: AbortController | null = null;
  private callSeq = 0;

  constructor(options: RunnerOptions) {
    this.tools = new Map(options.tools.map((tool) => [tool.name, tool]));
    this.body = options.body;
    this.intake = new EventIntake();
    this.intake.attach(options.deps, { canWake: (kinds) => this.canWakeKinds(kinds) });
    this.reflexes = options.reflexes ?? [];
    this.runReflexImpl = options.runReflex ?? null;
    this.onToolCall = options.onToolCall ?? null;
    this.onEventLog = options.onEventLog ?? null;
    this.onReflexBlocked = options.onReflexBlocked ?? null;
    this.localTools = options.localTools ?? {};
    this.onTrace = options.onTrace ?? null;
    this.nowMs = options.now ?? Date.now;
    this.trace = new Trace(this.nowMs());
  }

  /** 模型调用一个工具。`terminate` = 这一轮到此结束，不要再问模型。 */
  async tool(name: string, args: Record<string, unknown>): Promise<ToolOutcome> {
    const declaration = this.tools.get(name);
    if (declaration == null) return { text: `没有这个工具：${name}` };
    // 观测钩子：每次调用都通知（不参与执行逻辑，失败也不影响工具）。
    try {
      this.onToolCall?.(name, args);
    } catch {
      // 打印失败不能拖垮工具。
    }
    const checked = checkArgs(declaration, args);
    if (!checked.ok) {
      return { text: `参数不对：${checked.issues.map((issue) => `${issue.path} ${issue.message}`).join('；')}` };
    }
    // descriptions 是“这次调用要干什么”的解释：有就必须是真话，空字符串不接受。
    const intent = checked.args.descriptions;
    if (intent !== undefined && (typeof intent !== 'string' || intent.trim() === '')) {
      return { text: '参数不对：descriptions 不能为空。' };
    }

    // 本地工具（Finish / Stop / UpdateGoal）不占身体：同步立即返回，结果模型现在就要用。
    if (!declaration.action) {
      const local = this.localTools[name];
      if (local == null) return { text: `没有这个本地工具：${name}` };
      const result = await local(checked.args);
      if (typeof result === 'string') return { text: result };
      return {
        text: result.text,
        ...(result.images == null ? {} : { images: result.images }),
        ...(result.terminate === true ? { terminate: true } : {}),
      };
    }

    // 同一动作已经在跑：幂等，重复下发不再执行一遍；那条动作完成时会叫醒模型。
    const holder = this.state.body;
    if (holder != null && holder.by === 'model' && holder.name === name) {
      const seconds = Math.max(0, Math.round((this.nowMs() - holder.startedAt) / 1000));
      return {
        // 与“Accepted”可区分：重复下发不是新接受；秒数是唯一增量信息（没被重启）。
        text: `已在跑（${seconds} 秒）`,
        terminate: true,
      };
    }

    // 续做能力由身体侧登记（有 resume 钩子才可续）；没有就不存 pendingResume。
    const resumable = this.body.canResume?.(name) === true;
    const suspendable = resumable && this.body.canSuspend?.(name) === true;
    const claim = {
      kind: 'claim-model' as const,
      tool: name,
      args: checked.args,
      resumable,
      ...(suspendable ? { suspendable: true } : {}),
    };
    const reduction = this.reduce(claim);
    if (reduction.outcome !== 'applied') {
      const now = this.state.body;
      if (now == null) return { text: `没抢到身体：${reduction.trace.detail}` };
      const seconds = Math.max(0, Math.round((this.nowMs() - now.startedAt) / 1000));
      if (now.by === 'reflex') this.intake.requestWake('Tool');
      return {
        text: `身体正忙：${now.by === 'reflex' ? `反射 ${now.name}` : now.name} 还在跑，已经 ${seconds} 秒；等它完成或先 Stop。`,
        // 占着身体的是模型自己的动作：它完成时一定会有 tool.done 叫醒模型；
        // 占着的是反射：登记一次无文本唤醒，反射结束后按网关决定是否继续，
        // 两种都让本轮先结束，避免模型原地反复调用。
        terminate: true,
      };
    }

    const declaredTimeout = this.body.actionTimeoutMs?.(name, checked.args);
    // 不设通用默认硬超时：只有身体为这条动作显式声明数字上限时才由 Runner 计时。
    const hardTimeoutMs = declaredTimeout == null ? null : declaredTimeout;
    const call: ActiveCall = {
      tool: name,
      args: checked.args,
      callId: `${name}#${++this.callSeq}`,
      epoch: this.state.epoch,
      resumable,
      attempt: 0,
      interrupted: false,
      interrupts: 0,
      interruptMs: 0,
      interruptedAt: 0,
      controller: new AbortController(),
      settled: Promise.resolve(),
      resumeFrom: undefined,
      resuming: false,
      timedOut: false,
      hardTimer: null,
      hardTimeoutMs,
    };
    this.active = call;

    // 统一异步：动作在后台跑，结果以后以 L3 Tool 事件回来。
    call.settled = this.runAndDeliver(call);
    // **terminate**：命令已下达、身体在跑，模型该睡——完成事件会再叫醒它。
    // 不 terminate 的话框架会立刻再问一次，模型只能在一个信息为零的回合里轮询。
    // 回执只承载“被接受”这一个事实：工具名模型刚发过、callId 无人消费、
    // 后台机制 SYSTEM_PROMPT 已写——复述=0 信息量，每轮白烧上下文。
    return {
      text: 'Accepted',
      terminate: true,
    };
  }

  /** 只要文本（脚本/测试用）；模型路径用 `tool()`，它还会带回 terminate。 */
  async toolText(name: string, args: Record<string, unknown>): Promise<string> {
    return (await this.tool(name, args)).text;
  }

  /**
   * 事件发出前的反射准入：当前能否启动 `type` 对应的反射。
   *
   * 与 `notify` 同源（`selectReflex` + 当前占用 + 停机/在飞守卫）；身体扫描器在
   * `conditions.begin` 前调用，被更高优先级反射占用等情形直接拒绝——不发条件事件、
   * 不进入 active，不靠超时兜底清理。
   */
  canStartReflex(type: string): boolean {
    if (this.stopping) return false;
    const verdict = this.reflexVerdict({ type, phase: 'enter' });
    if (verdict.kind === 'blocked') {
      this.noteReflexBlocked(verdict.spec, verdict.reason);
      return false;
    }
    if (verdict.kind !== 'run') return false;
    // 与 startReflex 的守卫一致：已有反射在跑时，只有更高优先级且对方可中断才允许抢占。
    if (this.reflexWorks.size > 0) {
      const active = this.activeReflex();
      if (active == null) {
        this.noteReflexBlocked(verdict.spec, `${verdict.spec.name} 等上一条反射收手`);
        return false;
      }
      if (!active.interruptible || verdict.spec.priority <= active.priority) {
        const reason = active.interruptible
          ? `${verdict.spec.name}(${verdict.spec.priority}) 让给 ${active.name}(${active.priority})`
          : `${verdict.spec.name}(${verdict.spec.priority}) 无法抢占不可中断的 ${active.name}(${active.priority})`;
        this.noteReflexBlocked(verdict.spec, reason);
        return false;
      }
    }
    return true;
  }

  /** 反射武装了但这次没跑（入口拒绝 / notify 让位）：统一落观测，吞错不影响控制面。 */
  private noteReflexBlocked(spec: ReflexSpec, reason: string): void {
    try {
      this.onReflexBlocked?.(spec, reason);
    } catch {
      // 观测失败不影响准入与投递。
    }
  }

  /** 一条事件进来：先落日志（单点），再给反射层（它可能抢占），最后投递（L5 写记录、不唤醒）。 */
  notify(event: LogEvent): void {
    try {
      this.onEventLog?.(event);
    } catch {
      // 落盘失败不能打死事件链：日志是观测，不是投递的一部分。
    }
    // 身体没了/角色死亡：正在跑的动作和反射都必须停，锁不能留着。
    if (event.type === 'system.disconnected') this.offline = true;
    if (event.type === 'self.death') this.dead = true;
    if (event.type === 'system.reconnected') {
      this.offline = false;
      this.dead = false;
    }
    if (event.type === 'self.respawn') this.dead = false;
    if (event.type === 'system.disconnected' || event.type === 'self.death') {
      this.cancelActive();
      this.reflexAbort?.abort();
      this.active = null;
      this.reduce({ kind: 'stop' });
    }
    const verdict = this.reflexVerdict(event);
    // 武装了但跑不了：落观测（例行 ignore 不落——那是投递的事，不是观测的事）。
    if (verdict.kind === 'blocked') this.noteReflexBlocked(verdict.spec, verdict.reason);
    // 停机清理期间不放反射进来：清理要独占身体，抢进来就是两只手抢同一副身体。
    if (verdict.kind === 'run' && !this.stopping) this.startReflex(verdict.spec);
    // 静默事件不唤醒模型，但会写进上下文：模型下一轮能看到反射做过什么。
    if (event.silent === true) {
      // 反射一旦真的接管了身体，模型正在生成的那一轮就该掐掉——它的结论必然是
      // 撞 busy。让位型反射（拾取）例外：它会让位给模型，不应中断模型生成。
      const claimed = verdict.kind === 'run' && this.activeReflex()?.name === verdict.spec.name;
      if (claimed && verdict.spec.yieldToModel !== true) void this.intake.interrupt();
      this.intake.notify(event);
      this.intake.stateChanged();
      return;
    }
    this.intake.notify(event);
    this.intake.stateChanged();
  }

  /**
   * 反射选择的唯一入口：先按事件/优先级选，再看当前模型动作（脚本）有没有在作用域内声明负责它。
   * 两条调用路径（canStartReflex 准入、notify 投递）都走这里，不在别处再判一次。
   */
  private reflexVerdict(event: { type: string; phase: LogEvent['phase'] }) {
    const verdict = selectReflex(this.reflexes, event, this.activeReflex());
    if (verdict.kind !== 'run') return verdict;
    const holder = this.state.body;
    if (holder?.by === 'model' && holder.overrides?.includes(verdict.spec.name) === true) {
      return {
        kind: 'blocked' as const,
        spec: verdict.spec,
        reason: `脚本声明负责 ${verdict.spec.name}`,
      };
    }
    return verdict;
  }

  /** 唤醒网关：身体被占用时，模型动作执行中仅直接玩家消息可以唤醒。 */
  private canWakeKinds(kinds: ReadonlySet<Kind>): boolean {
    if (this.stopping || this.offline || this.dead) return false;
    const body = this.state.body;
    if (body == null) return true;
    if (body.by === 'reflex') return false;
    return kinds.has('User');
  }

  /**
   * 模型 Stop：**有序停机**。
   *
   * 顺序：反射收手 → 模型动作收手（abort + 等 settle）→ 跑动作的清理钩子
   * （身体锁还在这条动作身上）→ 才放锁。回执带清理结果，模型可以直接回复玩家。
   */
  async stop(): Promise<string> {
    // 反射占着身体：先让它真的收手。可续做的模型动作会被 reflex-done 自动续起来，
    // 下面按"模型动作在跑"走完整协议。
    const stoppedReflex = this.activeReflex();
    if (stoppedReflex != null) {
      this.reflexAbort?.abort();
      try {
        await this.settleReflexes();
      } catch {
        // 反射收尾失败也要继续停机。
      }
    }
    const call = this.active;
    if (call == null) {
      this.reduce({ kind: 'stop' });
      this.intake.stateChanged();
      return stoppedReflex == null ? '身体空闲，没有要停的动作' : `已停止反射 ${stoppedReflex.name}`;
    }
    const holder = this.state.body;
    const pending = this.state.pendingResume;
    // 动作被反射抢占、还等在 pendingResume 里时，检查点在那里；不能因为锁现在是反射
    // 就跳过清理钩子（熔炉/下界脚本等会把现场留在世界里）。
    const checkpoint =
      holder?.by === 'model' && holder.name === call.tool
        ? holder.checkpoint
        : pending?.tool === call.tool
          ? pending.checkpoint
          : undefined;
    this.stopping = true;
    this.cancelActive();
    try {
      // 等动作真的收手：它的 finally 会关窗口、停寻路。
      await Promise.race([call.settled, delay(STOP_SETTLE_MS)]);
      if (this.active !== call) {
        // 极小概率：abort 之前它自己完成了。
        return `已停止 ${call.tool}（动作已经完成）`;
      }
      const cleanup = await this.cleanup(call, checkpoint);
      return cleanup === '' ? `已停止 ${call.tool}` : `已停止 ${call.tool}；${cleanup}`;
    } finally {
      this.stopping = false;
      this.reduce({ kind: 'stop' });
      this.intake.stateChanged();
    }
  }

  /** 跑动作登记的清理钩子；有界、绝不抛。 */
  private async cleanup(call: ActiveCall, checkpoint: unknown): Promise<string> {
    const stop = this.body.stop;
    if (typeof stop !== 'function') return '';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), STOP_CLEANUP_MS);
    (timer as { unref?: () => void }).unref?.();
    try {
      const text = await stop.call(
        this.body,
        call.tool,
        // 清理是反射来源：绕过观察守卫，直接收拾动作留下的现场。
        { signal: controller.signal, checkpoint: () => {}, origin: 'reflex' },
        checkpoint,
      );
      if (!controller.signal.aborted) return typeof text === 'string' ? text : '';
      return typeof text === 'string' && text !== ''
        ? `${text}（清理超时，可能没收拾干净）`
        : '清理超时，现场没收拾干净';
    } catch (error: unknown) {
      return `清理失败：${error instanceof Error ? error.message : String(error)}`;
    } finally {
      clearTimeout(timer);
    }
  }

  // ── 请求与运行生命周期：由 generation hooks 驱动 ──

  requestStarted(): void {
    this.intake.requestStarted();
  }

  requestFinished(ok = true): void {
    this.intake.requestFinished(ok);
  }

  /** 一次模型运行正常结束（answer/terminate）后由 afterRun 钩子调用。 */
  runEnded(): void {
    this.intake.runEnded();
  }

  /** 等所有反射（包括被抢占、还在收手的）真的结束。 */
  async settleReflexes(): Promise<void> {
    while (this.reflexWorks.size > 0) await Promise.all([...this.reflexWorks]);
  }

  /** 等投递落定。 */
  async settleDelivery(): Promise<void> {
    await this.intake.settle();
  }

  get control(): ControlState {
    return this.state;
  }

  get traceLines(): string[] {
    return this.trace.lines();
  }

  describe(): string {
    return describeControl(this.state, this.nowMs());
  }

  /** 给每轮快照用的"当前动作"一句话。 */
  actionSummary(): string | null {
    const body = this.state.body;
    if (body == null) return '空闲';
    const seconds = ((this.nowMs() - body.startedAt) / 1000).toFixed(1);
    return `${body.name}（${body.by === 'reflex' ? '反射' : '工具'}，已经 ${seconds} 秒）`;
  }

  /** 结构化当前动作：admin 口与外部控制器判忙闲的唯一来源；null = 空闲。 */
  currentAction(): CurrentAction | null {
    const body = this.state.body;
    return body == null ? null : { name: body.name, by: body.by, startedAt: body.startedAt };
  }

  private reduce(input: Input) {
    const reduction = reduceControl(this.state, input, this.nowMs());
    this.state = reduction.state;
    this.trace.push(reduction.trace);
    try {
      this.onTrace?.(reduction.trace);
    } catch {
      // 观测钩子不能影响状态机。
    }
    this.applyEffects(reduction.effects);
    return reduction;
  }

  private applyEffects(effects: readonly Effect[]): void {
    for (const effect of effects) {
      switch (effect.kind) {
        case 'cancel-action':
          this.cancelActive();
          break;
        case 'suspend-action':
          this.suspendActive();
          break;
        case 'cancel-reflex':
          // 让位给模型：打断正在跑的反射，它的 finally 会自己收尾。
          this.reflexAbort?.abort();
          break;
        case 'resume':
          this.resumeActive(effect.args, effect.checkpoint);
          break;
        case 'resolve-tool':
          // 动作工具已经异步返回 accepted，这里只清掉当前调用。
          this.active = null;
          break;
      }
    }
  }

  private context(call: ActiveCall, attempt: number): ActionContext {
    return {
      signal: call.controller.signal,
      origin: 'model',
      checkpoint: (value: unknown) => {
        // 过期执行的进度不能写进新一轮：attempt 也必须是当前这次。
        if (this.active !== call || call.attempt !== attempt) return;
        this.reduce({ kind: 'checkpoint', value });
      },
      overrides: (names: readonly string[]) => {
        if (this.active !== call || call.attempt !== attempt) return;
        this.reduce({ kind: 'overrides', names });
      },
    };
  }

  private armHardTimer(call: ActiveCall, controller: AbortController): void {
    if (call.hardTimeoutMs == null) return;
    call.hardTimer = setTimeout(() => {
      call.timedOut = true;
      controller.abort();
    }, call.hardTimeoutMs);
    (call.hardTimer as { unref?: () => void }).unref?.();
  }

  private clearHardTimer(call: ActiveCall): void {
    if (call.hardTimer != null) clearTimeout(call.hardTimer);
    call.hardTimer = null;
  }

  private cancelActive(): void {
    const call = this.active;
    if (call == null) return;
    // 即使当前尝试已被挂起标记（外层 signal 没 abort，活执行体还在），也要真正 abort：
    // Stop/死亡/断线必须终止挂起中的脚本，不能让它留在身体外复活。
    call.controller.abort();
    if (call.interrupted) return;
    call.interrupted = true;
    call.interrupts += 1;
    call.interruptedAt = this.nowMs();
  }

  /** 可挂起动作被反射抢占：暂停当前尝试、保留执行体；不 abort 外层 signal。 */
  private suspendActive(): void {
    const call = this.active;
    if (call == null) return;
    if (!call.interrupted) {
      call.interrupted = true;
      call.interrupts += 1;
      call.interruptedAt = this.nowMs();
    }
    this.clearHardTimer(call);
    try {
      void Promise.resolve(this.body.suspend?.(call.tool, call.args, this.context(call, call.attempt))).catch(() => {
        // 挂起失败不应打死反射抢占；外层的完成/中止路径仍会收口。
      });
    } catch {
      // 同步抛出同样不影响反射抢占。
    }
  }

  private resumeActive(args: unknown, checkpoint: unknown): void {
    const call = this.active;
    if (call == null) return;
    call.resuming = true;
    call.interrupted = false;
    if (args != null && typeof args === 'object') call.args = args as Record<string, unknown>;
    call.resumeFrom = checkpoint;
    call.interruptMs += Math.max(0, this.nowMs() - call.interruptedAt);
    call.controller = new AbortController();
    call.timedOut = false;
    call.settled = this.runAndDeliver(call);
  }

  /** 异步动作的完成出口：只发一条 L3 Tool 事件。 */
  private deliverToolDone(call: ActiveCall, text: string): void {
    this.notify({
      type: 'tool.done',
      phase: 'point',
      kind: 'Tool',
      level: 3,
      payload: { tool: call.tool, callId: call.callId },
      text: `${call.tool} 完成：${text}`,
      ts: this.nowMs(),
    });
  }

  private async runAndDeliver(call: ActiveCall): Promise<void> {
    const text = await this.execute(call);
    if (text == null) return; // 被抢占，等续做；或已被 Stop/断线
    if (this.active !== call) return;
    this.active = null;
    this.deliverToolDone(
      call,
      call.timedOut ? `动作超过 ${formatDuration(call.hardTimeoutMs ?? 0)}，已强制中止` : text,
    );
  }

  private async execute(call: ActiveCall): Promise<string | null> {
    const attempt = ++call.attempt;
    this.armHardTimer(call, call.controller);
    try {
      const result =
        call.resuming && typeof this.body.resume === 'function'
          ? {
              text: await this.body.resume(call.tool, call.args, this.context(call, attempt), call.resumeFrom),
            }
          : await this.body.execute(call.tool, call.args, this.context(call, attempt));
      if (call.interrupted || call.attempt !== attempt) return null;
      return this.finish(call, result.text);
    } catch (error: unknown) {
      if (call.interrupted || call.attempt !== attempt) return null;
      if (call.timedOut) return this.finish(call, '动作超时，已强制中止');
      return this.finish(call, `执行出错：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      // 旧尝试（被挂起/抢占）收尾时不能清掉恢复后新尝试的计时器。
      if (call.attempt === attempt) this.clearHardTimer(call);
    }
  }

  private finish(call: ActiveCall, text: string): string {
    let note = '';
    if (call.interrupts > 0) {
      const how = call.resumeFrom === undefined ? '已重新开始' : '已从断点续做';
      note = `\n（中途被打断 ${call.interrupts} 次，共 ${Math.round(call.interruptMs)}ms，${how}）`;
    }
    const reduction = this.reduce({ kind: 'action-done', epoch: call.epoch });
    const body = reduction.outcome !== 'applied' ? `${reduction.trace.detail}：` : '';
    return `${body}${text}${note}`;
  }

  // ── 反射层：同一时刻只跑一个；高优先级可以抢低优先级 ──

  private activeReflex(): ReflexSpec | null {
    const body = this.state.body;
    if (body == null || body.by !== 'reflex') return null;
    return this.reflexes.find((spec) => spec.name === body.name) ?? null;
  }

  private startReflex(spec: ReflexSpec): void {
    const active = this.activeReflex();
    if (this.reflexWorks.size > 0) {
      if (active == null || !active.interruptible || spec.priority <= active.priority) return;
      this.reflexAbort?.abort();
    }
    const work = this.runReflex(spec);
    this.reflexWorks.add(work);
    void work
      .finally(() => {
        this.reflexWorks.delete(work);
      })
      .catch(() => {
        // runReflex 内部已有兜底；这里防 finally 阶段出现未处理 rejection。
      });
  }

  private async runReflex(spec: ReflexSpec): Promise<void> {
    const reduction = this.reduce({
      kind: 'claim-reflex',
      name: spec.name,
      priority: spec.priority,
      interruptible: spec.interruptible,
      ...(spec.yieldToModel === true ? { yieldToModel: true } : {}),
    });
    if (reduction.outcome !== 'applied') return;

    // 反射持有身体期间事件照常写入，唤醒令牌延后，避免模型被叫醒抢走/终止安全反射。
    this.intake.reflexStarted();

    const controller = new AbortController();
    this.reflexAbort = controller;
    try {
      await this.runReflexImpl?.(spec.name, controller.signal);
    } catch {
      // 反射失败不能拖垮装配线；它自己应该把失败写成事件。
    } finally {
      if (this.reflexAbort === controller) this.reflexAbort = null;
      // 信号被 abort = 它已经被抢走了（更高优先级反射 / 模型要动手 / Stop / 断线），
      // 身体早就不属于它了：再发 reflex-done 只会被"没有在跑"拒绝，把轨迹弄脏。
      if (!controller.signal.aborted) this.reduce({ kind: 'reflex-done', name: spec.name });
      // manual 策略：不续做，给模型一条明确的完成事件。
      if (this.active != null && this.state.body == null && this.state.pendingResume == null) {
        const call = this.active;
        this.active = null;
        this.deliverToolDone(call, `被 ${spec.name} 打断，未续做`);
      }
      // 所有反射都结束后再按网关检查待唤醒。
      this.intake.reflexFinished();
    }
  }
}
