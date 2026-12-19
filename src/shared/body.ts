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
   * **续做钩子**：从检查点继续执行这条动作（和 `stop` 对称）。
   *
   * 没登记 `resume` = 不可续做；登记了就会被自动调用，`checkpoint` 是抢占时存下的值。
   */
  resume?(name: string, args: Record<string, unknown>, context: ActionContext, checkpoint: unknown): Promise<string>;
}

/**
 * 把一段可能立刻返回、也可能跑很久的操作接到取消信号上。
 *
 * 取消时先调 `onAbort`（停掉底层动作，比如 `stopDigging` / `pathfinder.stop`），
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
