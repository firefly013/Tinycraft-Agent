/**
 * 统一条件监测器（身体层）：持续状态成对——`enter` 一次、`exit` 一次，共享同一个 key。
 *
 * 两种条件、两种驱动（谁调 begin 不含糊）：
 *
 * - **状态条件**（`danger`、`player.near`）由 `sample()` 驱动：spec 的 `evaluate()`
 *   每轮返回观测。两种回差都在这里成立、各是各的判定——时间回差（`clearSamples`：
 *   连续 N 轮不活跃才发 exit，`danger` 复用 30 次扫描）与值回差（spec 用
 *   `isActive()` 自判活跃，进入/退出阈值不同，如 `player.near` 进入 ≤24、退出 >32）。
 *   一个 `clearSamples` 盖不住两种，所以是两套逻辑。
 * - **活动条件**（`combat`、`flee`、`eat`、`pickup`、`mlg`）由 `begin`/`end` 驱动：
 *   **检测器 `begin`、执行体 `finally` `end`**（abort 路径也必须发），一轮执行 = 一对
 *   enter/exit；`begin`/`end` 幂等。enter 之后没人认领（被更高优先级反射占着、
 *   `stopping`、`yieldToModel` 让位）时，认领超时兜底 `end`——否则状态永久 active
 *   （`pickupSignaled` 卡住问题的推广形态）。
 *
 * 节拍：状态条件由调用方的秒级定时器驱动 `sample()`；`mlg` 这类 tick 级条件是
 * **活动条件**，节拍由检测器在 `physicsTick` 里调 `begin` 保证——摔死窗口远小于
 * 1 秒，压进秒级循环会漏。
 *
 * 事件经 emit 回调同步发出 → 现有单链投递（`emit()` → `BodyOptions.onEvent` →
 * `Runner.notify`）；enter/exit 不合并不去重，顺序即发射顺序。本文件不认识模型，
 * 只认识判定与事件草稿。
 */
import type { Level } from '../core/events.ts';

/** 条件发出事件的正文；level/silent/payload/text 与 LogEvent 同语义。 */
export interface ConditionDraft {
  level: Level;
  silent?: boolean;
  payload?: unknown;
  text: string;
}

export interface StateObservation {
  /** 状态实例标识；等于条件名时事件不带 key（消费方缺省用 type）。 */
  key: string;
  active: boolean;
  data?: unknown;
}

export interface StateConditionSpec {
  name: string;
  mode: 'state';
  /** 时间回差：连续这么多次样本不活跃才发 exit；缺省 1（首轮不活跃即退）。 */
  clearSamples?: number;
  /** 返回本轮观测；`isActive` 读 tracker 的 active 集合，值回差条件靠它自判。 */
  evaluate(helpers: { isActive(key: string): boolean }): StateObservation[];
  enter(obs: StateObservation): ConditionDraft;
  exit(obs: StateObservation): ConditionDraft;
}

export interface ActivityConditionSpec {
  name: string;
  mode: 'activity';
  /** 认领超时（毫秒）；缺省用 tracker 的 defaultClaimTimeoutMs。 */
  claimTimeoutMs?: number;
  enter(data?: unknown): ConditionDraft;
  exit(data?: unknown): ConditionDraft;
}

export type ConditionSpec = StateConditionSpec | ActivityConditionSpec;

/** 发射回调：name/phase/key/key 缺省规则见 StateObservation；由身体层拼成 LogEvent。 */
export type EmitCondition = (
  name: string,
  phase: 'enter' | 'exit',
  key: string | undefined,
  draft: ConditionDraft,
) => void;

interface ActiveStateKey {
  /** 连续不活跃次数（时间回差计数）。 */
  clear: number;
}

export class ConditionTracker {
  private readonly specs = new Map<string, ConditionSpec>();
  /** 状态条件：name → 活跃 key 集合（含回差计数）。 */
  private readonly stateActive = new Map<string, Map<string, ActiveStateKey>>();
  /** 活动条件：活跃名字集合。 */
  private readonly activityActive = new Set<string>();
  /** 活动条件：name → 认领超时定时器（begin 后未被 claimed 的）。 */
  private readonly claimTimers = new Map<string, NodeJS.Timeout>();
  private readonly defaultClaimTimeoutMs: number;
  private closed = false;

  constructor(emit: EmitCondition, options: { claimTimeoutMs?: number } = {}) {
    this.emit = emit;
    this.defaultClaimTimeoutMs = options.claimTimeoutMs ?? 5_000;
  }

  private readonly emit: EmitCondition;

  /** 登记一个条件；同名重复登记是装配错误，直接抛。 */
  add(spec: ConditionSpec): void {
    if (this.specs.has(spec.name)) throw new Error(`条件重复：${spec.name}`);
    this.specs.set(spec.name, spec);
  }

  private activitySpec(name: string): ActivityConditionSpec {
    const spec = this.specs.get(name);
    if (spec == null || spec.mode !== 'activity') throw new Error(`没有这个活动条件：${name}`);
    return spec;
  }

  /** 驱动全部状态条件一轮（秒级节拍由调用方定时器保证）。 */
  sample(): void {
    for (const spec of this.specs.values()) {
      if (spec.mode === 'state') this.sampleState(spec);
    }
  }

  private sampleState(spec: StateConditionSpec): void {
    const observations = spec.evaluate({
      isActive: (key) => this.stateActive.get(spec.name)?.has(key) ?? false,
    });
    let activeKeys = this.stateActive.get(spec.name);
    if (activeKeys == null) {
      activeKeys = new Map<string, ActiveStateKey>();
      this.stateActive.set(spec.name, activeKeys);
    }
    // 本轮要判定的 key：活跃集合 ∪ 观测集合。观测里缺席的活跃 key = 不活跃观测
    // （值回差条件超出感知半径时就是这种形态）。
    const keys = new Set<string>([...activeKeys.keys(), ...observations.map((obs) => obs.key)]);
    for (const key of keys) {
      const obs = observations.find((candidate) => candidate.key === key) ?? { key, active: false };
      const current = activeKeys.get(key);
      if (obs.active) {
        if (current == null) {
          activeKeys.set(key, { clear: 0 });
          this.emit(spec.name, 'enter', key === spec.name ? undefined : key, spec.enter(obs));
        } else {
          current.clear = 0; // 抖动不复位：重新活跃就把回差计数清零
        }
        continue;
      }
      if (current == null) continue; // 不活跃且从未活跃：无事发生
      current.clear += 1;
      if (current.clear >= (spec.clearSamples ?? 1)) {
        activeKeys.delete(key);
        this.emit(spec.name, 'exit', key === spec.name ? undefined : key, spec.exit(obs));
      }
    }
  }

  /** 活动条件开始：检测器调用。幂等；先发 enter 前挂好认领超时（认领是同步发生的）。 */
  begin(name: string, data?: unknown): void {
    const spec = this.activitySpec(name);
    if (this.closed) throw new Error(`条件监测器已关闭：${name}`);
    if (this.activityActive.has(name)) return; // 幂等：条件持续期间不重复 enter
    this.activityActive.add(name);
    const timer = setTimeout(() => {
      this.claimTimers.delete(name);
      if (!this.activityActive.has(name)) return;
      // 认领超时兜底：enter 发了但没人认领（被占着/停机/让位），状态不能永久 active。
      this.activityActive.delete(name);
      this.emit(name, 'exit', undefined, spec.exit(undefined));
    }, spec.claimTimeoutMs ?? this.defaultClaimTimeoutMs);
    (timer as { unref?: () => void }).unref?.();
    this.claimTimers.set(name, timer);
    this.emit(name, 'enter', undefined, spec.enter(data));
  }

  /** 执行体认领：取消认领超时；此后 exit 只能由执行体的 finally 发。 */
  claimed(name: string): void {
    const timer = this.claimTimers.get(name);
    if (timer == null) return;
    clearTimeout(timer);
    this.claimTimers.delete(name);
  }

  /** 活动条件结束：执行体 finally / abort 路径调用。幂等；没活跃就什么都不发。 */
  end(name: string, data?: unknown): void {
    const spec = this.activitySpec(name);
    const timer = this.claimTimers.get(name);
    if (timer != null) {
      clearTimeout(timer);
      this.claimTimers.delete(name);
    }
    if (!this.activityActive.has(name)) return; // 幂等
    this.activityActive.delete(name);
    this.emit(name, 'exit', undefined, spec.exit(data));
  }

  /** 身体关闭：取消全部待决认领超时，不再发任何事件。 */
  close(): void {
    this.closed = true;
    for (const timer of this.claimTimers.values()) clearTimeout(timer);
    this.claimTimers.clear();
  }
}
