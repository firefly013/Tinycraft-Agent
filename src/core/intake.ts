/**
 * 事件投递：事件文本只写一次，唤醒是独立的令牌。
 *
 * 所有事件（记录级与唤醒级）都通过被动写进入上下文，按到达顺序落盘并保持
 * enter/exit 成对顺序。唤醒级事件额外分配唤醒序号；唤醒令牌只表示“模型有新事件
 * 要看”，由装配线的唤醒网关决定何时调用继续运行原语启动模型。中断、重试、反射
 * 抢占都不会重写事件文本，因此上下文里不会出现重复消息。
 *
 * 等级只决定是否产生唤醒令牌：
 *   2 只记录
 *   3 记录 + 唤醒（等网关允许）
 *   4 记录 + 唤醒 + 打断当前模型运行
 *   5 记录；非静默时打断当前模型运行，不唤醒
 */
import { batchText, isValidLevel, LEVEL } from './events.ts';
import type { Kind, LogEvent } from './events.ts';

export type EventAction = 'written' | 'steer' | 'preempt' | 'emergency';

/** 一次唤醒尝试：started 表示启动了模型运行或正在等待会话空闲；settled 给出落定状态。 */
export interface WakeAttempt {
  started: boolean;
  settled?: Promise<'done' | 'aborted' | 'failed' | 'idle'>;
}

export interface IntakeDeps {
  /** 把事件作为上下文记录写入一次（返回受理即可；后续边界会保证放置）；不启动运行。 */
  write(events: readonly LogEvent[], text: string): Promise<void>;
  /** 请求启动一次模型运行，不携带文本。 */
  wake(): Promise<WakeAttempt | void>;
  /** 打断当前模型运行。 */
  abort(): Promise<void>;
  onEvent?: (event: LogEvent, action: EventAction) => void;
  onError?: (error: unknown) => void;
}

export interface IntakeGates {
  /** 当前是否允许为这些待唤醒事件启动模型运行。 */
  canWake?: (kinds: ReadonlySet<Kind>) => boolean;
}

interface QueueItem {
  event: LogEvent;
  wakeSeq?: number;
  /** 该事件写完后需要打断当前模型运行（L4/非静默 L5）。 */
  preempt?: boolean;
}

interface WakeEntry {
  seq: number;
  kind: Kind;
  placed: boolean;
}

export class EventIntake {
  private deps: IntakeDeps | null = null;
  private gates: IntakeGates = {};
  private readonly queue: QueueItem[] = [];
  private wakeEntries: WakeEntry[] = [];
  private wakeSeq = 0;
  private requestSeenSeqs = new Set<number>();
  private reflexActive = 0;
  private modelActive = false;
  private pump: Promise<void> | null = null;
  private writeFailed = false;
  private waking = false;
  /** 尚未投递的 enter 的 key：它们的配对 exit 先按住，成对顺序才成立。 */
  private readonly pendingEnters = new Set<string>();
  /** 被按住的 exit：对应 enter 投递后按序放回队列。 */
  private readonly heldExits: LogEvent[] = [];

  attach(deps: IntakeDeps, gates: IntakeGates = {}): void {
    if (this.deps != null) throw new Error('EventIntake 已经接上运行时，不能重复接');
    this.deps = deps;
    this.gates = gates;
  }

  private keyOf(event: LogEvent): string {
    return event.key ?? event.type;
  }

  /** 同步接收一条事件：只入队与登记唤醒令牌，异步泵负责写入与唤醒。 */
  notify(event: LogEvent): void {
    const deps = this.deps;
    if (deps == null) return;
    if (!isValidLevel(event.level)) {
      this.reportError(deps, new RangeError(`非法事件等级 ${String(event.level)}（1 是保留空位）：${event.type}`));
      return;
    }
    if (event.phase === 'enter') this.pendingEnters.add(this.keyOf(event));
    if (event.phase === 'exit' && this.pendingEnters.has(this.keyOf(event))) {
      this.heldExits.push(event);
      return;
    }
    let wakeSeq: number | undefined;
    if (event.level === LEVEL.WAKE || event.level === LEVEL.PREEMPT) {
      wakeSeq = ++this.wakeSeq;
      this.wakeEntries.push({ seq: wakeSeq, kind: event.kind, placed: false });
    }
    const preempt = event.level === LEVEL.PREEMPT || (event.level === LEVEL.EMERGENCY && event.silent !== true);
    this.queue.push({ event, ...(wakeSeq === undefined ? {} : { wakeSeq }), ...(preempt ? { preempt: true } : {}) });
    void this.start(deps);
  }

  private actionOf(event: LogEvent): EventAction {
    if (event.level === LEVEL.PREEMPT) return 'preempt';
    if (event.level === LEVEL.WAKE) return 'steer';
    if (event.level === LEVEL.EMERGENCY) return 'emergency';
    return 'written';
  }

  private start(deps: IntakeDeps): Promise<void> {
    if (this.pump == null) {
      this.pump = Promise.resolve()
        .then(async () => {
          this.writeFailed = false;
          do {
            await this.drain(deps);
          } while (!this.writeFailed && this.queue.length > 0);
          this.pump = null;
          this.scheduleWake();
        })
        .catch((error: unknown) => {
          this.pump = null;
          this.reportError(deps, error);
        });
    }
    return this.pump;
  }

  private async drain(deps: IntakeDeps): Promise<void> {
    while (this.queue.length > 0) {
      const batch = this.queue.splice(0);
      const events = batch.map((item) => item.event);
      try {
        await deps.write(events, batchText(events));
      } catch (error: unknown) {
        this.writeFailed = true;
        this.queue.unshift(...batch);
        this.reportError(deps, error);
        return;
      }
      for (const item of batch) {
        if (item.wakeSeq != null) {
          const entry = this.wakeEntries.find((candidate) => candidate.seq === item.wakeSeq);
          if (entry != null) entry.placed = true;
        }
        try {
          deps.onEvent?.(item.event, this.actionOf(item.event));
        } catch {
          // 观测失败不影响投递。
        }
      }
      // 打断只在本事件所在批次写入受理之后发生；并发时不会被上一批提前消费。
      if (batch.some((item) => item.preempt === true)) await this.interrupt();
      this.settleDelivered(events);
    }
  }

  /** 写入已落定：释放被按住的配对 exit。 */
  private settleDelivered(batch: readonly LogEvent[]): void {
    for (const event of batch) {
      if (event.phase === 'enter') this.pendingEnters.delete(this.keyOf(event));
    }
    if (this.heldExits.length === 0) return;
    const released = this.heldExits.filter((event) => !this.pendingEnters.has(this.keyOf(event)));
    if (released.length === 0) return;
    this.heldExits.splice(
      0,
      this.heldExits.length,
      ...this.heldExits.filter((event) => this.pendingEnters.has(this.keyOf(event))),
    );
    for (const event of released) this.queue.push({ event });
  }

  /** 反射占用计数：期间事件照常写入，唤醒延后。 */
  reflexStarted(): void {
    this.reflexActive += 1;
  }

  reflexFinished(): void {
    this.reflexActive = Math.max(0, this.reflexActive - 1);
    if (this.reflexActive === 0) {
      this.scheduleWake();
    }
    const deps = this.deps;
    if (deps != null && this.queue.length > 0) void this.start(deps);
  }

  /** 控制面身体状态变化后调用（动作完成/停止/死亡等），以便检查待唤醒。 */
  stateChanged(): void {
    this.scheduleWake();
  }

  /** 请求一次不携带事件文本的唤醒（例如反射占用时动作被拒）。 */
  requestWake(kind: Kind = 'Tool'): void {
    const seq = ++this.wakeSeq;
    this.wakeEntries.push({ seq, kind, placed: true });
    this.scheduleWake();
  }

  /** 一次 provider 请求开始：记录此刻已放置且未读的唤醒条目；成功完成后标记已读。 */
  requestStarted(): void {
    this.modelActive = true;
    this.requestSeenSeqs = new Set(this.wakeEntries.filter((entry) => entry.placed).map((entry) => entry.seq));
  }

  requestFinished(ok = true): void {
    if (ok) {
      const seen = this.requestSeenSeqs;
      this.wakeEntries = this.wakeEntries.filter((entry) => !seen.has(entry.seq));
    }
    this.requestSeenSeqs.clear();
  }

  /** 一次模型运行正常结束（answer/terminate）后调用。 */
  runEnded(): void {
    this.modelActive = false;
    this.scheduleWake();
  }

  /** 打断当前模型运行；没有运行在飞时是空操作。中断本身不唤醒、不重写事件。 */
  async interrupt(): Promise<void> {
    const deps = this.deps;
    if (deps == null || !this.modelActive) return;
    this.modelActive = false;
    try {
      await deps.abort();
    } catch (error: unknown) {
      this.reportError(deps, error);
    }
    this.scheduleWake();
  }

  async settle(): Promise<void> {
    while (this.pump != null) await this.pump;
  }

  private removeEntriesUpTo(maxSeq: number): void {
    this.wakeEntries = this.wakeEntries.filter((entry) => entry.seq > maxSeq);
  }

  private scheduleWake(): void {
    const deps = this.deps;
    if (deps == null || this.waking) return;
    const pending = this.wakeEntries;
    if (pending.length === 0) return;
    if (pending.some((entry) => !entry.placed)) return;
    if (this.reflexActive > 0) return;
    const kinds = new Set(pending.map((entry) => entry.kind));
    if (this.gates.canWake != null && !this.gates.canWake(kinds)) return;
    const attemptMaxSeq = Math.max(...pending.map((entry) => entry.seq));
    this.waking = true;
    void Promise.resolve()
      .then(() => deps.wake())
      .then((attempt) => {
        if (attempt != null && attempt.started) {
          this.modelActive = true;
          if (attempt.settled == null) {
            this.finishAttempt(deps, attemptMaxSeq, 'done');
            return;
          }
          void attempt.settled.then(
            (status) => this.finishAttempt(deps, attemptMaxSeq, status),
            (error: unknown) => {
              this.failWakeAttempt(deps, attemptMaxSeq, error);
            },
          );
          return;
        }
        if (attempt != null && attempt.settled != null) {
          void attempt.settled.then(
            (status) => {
              if (status === 'failed') {
                this.failWakeAttempt(deps, attemptMaxSeq, new Error('等待会话空闲失败，放弃本次唤醒重试'));
                return;
              }
              this.waking = false;
              this.scheduleWake();
            },
            () => {
              this.waking = false;
              this.scheduleWake();
            },
          );
          return;
        }
        this.waking = false;
      })
      .catch((error: unknown) => {
        this.failWakeAttempt(deps, attemptMaxSeq, error);
      });
  }

  private failWakeAttempt(deps: IntakeDeps, attemptMaxSeq: number, error: unknown): void {
    this.waking = false;
    this.modelActive = false;
    this.removeEntriesUpTo(attemptMaxSeq);
    this.reportError(deps, error);
    this.scheduleWake();
  }

  private finishAttempt(deps: IntakeDeps, attemptMaxSeq: number, status: 'done' | 'aborted' | 'failed' | 'idle'): void {
    this.waking = false;
    this.modelActive = false;
    if (status === 'done' || status === 'failed') {
      this.removeEntriesUpTo(attemptMaxSeq);
    }
    if (status === 'failed') this.reportError(deps, new Error('模型运行失败，放弃本次唤醒重试'));
    this.scheduleWake();
  }

  private reportError(deps: IntakeDeps, error: unknown): void {
    try {
      deps.onError?.(error);
    } catch {
      // 观测钩子自己抛错不能打死投递泵。
    }
  }
}
