/**
 * 身体契约。
 *
 * 一次执行带四样东西：
 *   signal     —— 取消的唯一通道
 *   origin     —— 动作来源（模型/反射）；观察记录守卫只对模型来源生效
 *   resume     —— 上次被打断时存下的检查点（第一次执行是 undefined）
 *   checkpoint —— 执行中上报进度；被抢占时会被存下来，续做时原样送回来
 *
 * 它比 agent 低一层，所以类型放在这里，body 不需要反向 import agent。
 */
export interface ActionContext {
  readonly signal: AbortSignal;
  /**
   * 动作来源：'model' = 模型工具调用，'reflex' = 反射/清理/目标型动作。
   * 观察记录守卫只看模型来源：`origin !== 'reflex'`（含缺省）都按模型处理。
   */
  readonly origin?: 'model' | 'reflex';
  /** 执行中上报进度（只对数得清的工具有效，比如"已经收了几个"）。 */
  checkpoint(value: unknown): void;
  /**
   * 脚本作用域内声明自己负责的反射名（整份替换，空数组清空）。
   * 只有模型动作能调用；控制面把它挂在身体锁上，随抢占挂起/恢复/结束自动保存与清空。
   */
  overrides?(names: readonly string[]): void;
}

/**
 * 守卫触发的一条观测：守卫拒绝/避开一个目标（液体、基岩、脚下承重、够不着……）
 * 时留一条。纯观测——不改变动作结果，装配层接落日志，事后能回答"哪道守卫
 * 触发得少"。守卫的判定在动作时刻做（AGENTS.md），观测也必须在判定的那一刻留。
 */
export interface GuardNote {
  /** 守卫的稳定标识（如 dig-liquid / footing / reach / dig-refusal / goto-liquid / non-food），聚合查询用。 */
  guard: string;
  /** 这一次拒绝/避开的事实：目标、原因；人读与落盘。 */
  detail: string;
}

export interface Body {
  execute(name: string, args: Record<string, unknown>, context: ActionContext): Promise<{ text: string }>;
  /**
   * **有序停机的清理钩子**：只有登记了清理的动作才有，返回值是收拾结果（人话）。
   *
   * 它和 `execute` 的 abort 分工不同：abort 让动作**松手**（停寻路/停挖/关窗口），
   * cleanup 把动作留在外部世界里的状态**收回来**（比如把熔炉清空）。
   * 调用方保证：清理期间身体锁还在这条动作身上，且有自己的超时信号。
   */
  stop?(name: string, context: ActionContext, checkpoint: unknown): Promise<string>;
  /** 这条动作有没有登记续做钩子；Runner 据此决定被抢占后是否存 pendingResume。 */
  canResume?(name: string): boolean;
  /**
   * 这条动作被反射抢占时能不能原地挂起（保留活执行体，恢复后继续，不重放）。
   * 只有同时可续做的动作才生效。
   */
  canSuspend?(name: string): boolean;
  /** 挂起当前尝试：停掉正在等的身体动作、保留执行体；外层 signal 不 abort。 */
  suspend?(name: string, args: Record<string, unknown>, context: ActionContext): void | Promise<void>;
  /**
   * 这条动作的硬超时上限（毫秒）：
   *   undefined / null = 不设 Runner 硬超时（动作自身负责等待/取消，RunScript 显式返回 null 属这一类）；
   *   数字 = 为这条动作显式设置上限。
   */
  actionTimeoutMs?(name: string, args: Record<string, unknown>): number | null | undefined;
  /**
   * **续做钩子**：从检查点继续执行这条动作（和 `stop` 对称）。
   *
   * 没登记 `resume` = 不可续做；登记了就会被自动调用，`checkpoint` 是抢占时存下的值。
   */
  resume?(name: string, args: Record<string, unknown>, context: ActionContext, checkpoint: unknown): Promise<string>;
}

/**
 * bounded 超时拒绝带这个标记：调用方据此区分"到点放弃等待"与底层真实错误
 * （液体守卫、没寻路等）——前者通常跳过这一步继续，后者要如实上报。
 */
const BOUNDED_TIMEOUT = Symbol('bounded-timeout');

export function isBoundedTimeout(error: unknown): boolean {
  return (error as Record<symbol, unknown> | null | undefined)?.[BOUNDED_TIMEOUT] === true;
}

/** Navigator 掉血中止错误（name='HealthDrop'，起止血量在 message/属性里）。调用方必须按中止处理，不得当普通走不到降级继续。 */
export function isHealthDrop(error: unknown): boolean {
  return error instanceof Error && error.name === 'HealthDrop';
}

/** 取消/停止导致的中止错误（Navigator.stop() 或 signal abort 以 'aborted' 拒绝）。 */
export function isAbortedError(error: unknown): boolean {
  return error instanceof Error && (error.message === 'aborted' || error.name === 'AbortError');
}

/** 寻路引擎证明目标不可达（NoPath）。 */
export function isNoPathError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === 'NoPath') return true;
  return /NoPath|No path/i.test(error.message);
}

/** 寻路引擎未就绪/不可用（fail-closed）。 */
export function isNavigationUnavailable(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === 'NavigationUnavailable' || error.message.startsWith('寻路不可用');
}

/** Node 定时器可接受的最大延时（2^31-1 ms）；更大的有限值与 Infinity 需要分段/不设。 */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

/**
 * 安排一个延时；返回取消函数。
 * - Infinity：不设超时（不创建定时器）；
 * - 超过 2^31-1 ms 的有限值：分段续排，不会像原生 setTimeout 那样被 Node 溢出成 1ms；
 * - NaN/非正数：按立即到期异步触发（调用方仍应先做参数校验）。
 */
export function scheduleTimeout(delayMs: number, fn: () => void): () => void {
  if (delayMs === Number.POSITIVE_INFINITY) return () => {};
  if (typeof delayMs !== 'number' || Number.isNaN(delayMs) || delayMs <= 0) {
    const immediate = setTimeout(fn, 0);
    (immediate as { unref?: () => void }).unref?.();
    return () => clearTimeout(immediate);
  }
  let cancelled = false;
  let timer: NodeJS.Timeout | null = null;
  const deadline = Date.now() + delayMs;
  const arm = (): void => {
    if (cancelled) return;
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      fn();
      return;
    }
    timer = setTimeout(arm, Math.min(remaining, MAX_TIMER_DELAY_MS));
    (timer as { unref?: () => void }).unref?.();
  };
  arm();
  return () => {
    cancelled = true;
    if (timer != null) clearTimeout(timer);
  };
}

/**
 * 超时不只是"不再等"：到点必须 abort 底层操作（stopDigging / Navigator.stop），
 * 否则回执已经返回、锁已经释放，身体却还在动。
 *
 * 三条拒绝路径：超时（带 bounded-timeout 标记）、取消（'aborted'）、底层错误（原样透传）。
 */
export function bounded<T>(
  work: Promise<T>,
  context: ActionContext,
  onAbort: (() => void) | undefined,
  timeoutMs: number,
  timeoutText: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let cancelTimer: (() => void) | null = null;
    const onOuter = (): void => {
      stop(new Error('aborted'));
    };
    const cleanup = (): void => {
      cancelTimer?.();
      context.signal.removeEventListener('abort', onOuter);
    };
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      cleanup();
      fn();
    };
    const stop = (error: Error): void => {
      try {
        onAbort?.();
      } catch {
        // 停不下来也照样按取消/超时处理。
      }
      finish(() => reject(error));
    };
    if (context.signal.aborted) {
      stop(new Error('aborted'));
      return;
    }
    cancelTimer = scheduleTimeout(timeoutMs, function fire() {
      const error = new Error(timeoutText);
      (error as unknown as Record<symbol, unknown>)[BOUNDED_TIMEOUT] = true;
      stop(error);
    });
    context.signal.addEventListener('abort', onOuter, { once: true });
    work.then(
      (value) => finish(() => resolve(value)),
      (error) => finish(() => reject(error)),
    );
  });
}

/**
 * 把一段可能立刻返回、也可能跑很久的操作接到取消信号上。
 *
 * 取消时先调 `onAbort`（停掉底层动作，比如 `stopDigging` / `Navigator.stop`），
 * 再以 `aborted` 拒绝——否则回执已经返回、锁已经释放，身体却还在动。
 */
export function withAbort<T>(work: Promise<T>, signal: AbortSignal, onAbort?: () => void): Promise<T> {
  const abortWork = (): void => {
    try {
      onAbort?.();
    } catch {
      // 停不下来也照样按取消处理。
    }
  };
  if (signal.aborted) {
    abortWork();
    return Promise.reject(new Error('aborted'));
  }
  return new Promise<T>((resolve, reject) => {
    const stop = (): void => {
      abortWork();
      reject(new Error('aborted'));
    };
    signal.addEventListener('abort', stop, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener('abort', stop);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', stop);
        reject(error);
      },
    );
  });
}
