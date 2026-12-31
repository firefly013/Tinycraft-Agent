/**
 * navigator 适配层单测用假 baritone 与假 bot。
 *
 * 按 vendored baritone-mf 的真实公开接口模拟：
 * - Settings（直接用真实 Settings 类，字段名/默认值与生产一致）；
 * - CustomGoalProcess.setGoalAndPath / getGoal / isActive / onLostControl；
 * - PathingBehavior 的路径/目标/失败原因/超时查询与 forceCancel；
 * - GameEventHandler.registerEventListener + onPathEvent 分发；
 * - InputOverrideHandler 清输入与停挖辅助；
 * - baritone.preflightPath（只读预检，不碰 live 状态）。
 *
 * 假 bot 提供 mineflayer 实际存在的 blockAt / entity / health / game.dimension /
 * getControlState / setControlState / clearControlStates / stopDigging / on 接口。
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { Settings, type Goal, type PathPreflightOutcome, type PreflightPathOptions } from 'baritone-mf';

export type FailureReason = 'exhausted' | 'timeout' | 'exception';

export interface FakeWorldState {
  isAir(): boolean;
  getShapes(): number[][];
}

export interface FakeBlock {
  name: string;
  stateId: number;
  properties: Record<string, unknown>;
  boundingBox: string;
  position: { x: number; y: number; z: number };
}

export interface FakePathingBehavior {
  goal: Goal | null;
  current: object | null;
  next: object | null;
  inProgress: object | null;
  lastFailureReason: FailureReason | null;
  lastCalcError: string | null;
  lastFailureEpoch: number;
  calcTimedOut: boolean;
  calcFailed: boolean;
  forceCancelCalls: number;
  /** 测试可把 forceCancel 配置成“停不下来”（遗留路径），验证 settle 超时 false。 */
  forceCancelLeavesMoving: boolean;
  isPathing(): boolean;
  hasPath(): boolean;
  getGoal(): Goal | null;
  getCurrent(): object | null;
  getNext(): object | null;
  getInProgress(): object | null;
  forceCancel(): void;
  secretInternalSetGoal(goal: Goal | null): void;
  getLastCalcFailureReason(): FailureReason | null;
  getLastCalcError(): string | null;
  getGoalEpoch(): number;
  getLastCalcFailureEpoch(): number;
  beginGoalSession(): number;
  calcTimedOutLastTick(): boolean;
  calcFailedLastTick(): boolean;
}

export interface FakeCustomGoalProcess {
  goal: Goal | null;
  active: boolean;
  setGoalAndPathCalls: Array<Goal | null>;
  setGoalAndPath(goal: Goal | null): void;
  getGoal(): Goal | null;
  isActive(): boolean;
  onLostControl(): void;
}

export interface FakeGameEventHandler {
  listeners: Array<{ onPathEvent?(event: any): void }>;
  registerCalls: number;
  registerEventListener(listener: { onPathEvent?(event: any): void }): void;
  emitPathEvent(event: any): void;
}

export interface FakeInputOverrideHandler {
  forced: boolean;
  clearAllKeysCalls: number;
  releaseOwnedControlsCalls: number;
  stopBreakingCalls: number;
  clearAllKeys(): void;
  releaseOwnedControls(): void;
  getBlockBreakHelper(): { stopBreakingBlock(): void };
}

export interface FakePreflightCall {
  goal: Goal;
  options: PreflightPathOptions;
}

export type PreflightOutcomeInput = Partial<PathPreflightOutcome> & {
  status: PathPreflightOutcome['status'];
};
export type PreflightHandler = (
  goal: Goal,
  options: PreflightPathOptions,
) => PreflightOutcomeInput | Promise<PreflightOutcomeInput>;

function normalizeOutcomeInput(input: PreflightOutcomeInput): PathPreflightOutcome {
  return {
    status: input.status,
    positions: input.positions ?? null,
    steps: input.steps ?? null,
    numNodesConsidered: input.numNodesConsidered ?? 0,
    reachedGoal: input.reachedGoal ?? false,
    ...(input.error === undefined ? {} : { error: input.error }),
  };
}

export interface FakeNavigatorFixture {
  bot: any;
  baritone: any;
  settings: Settings;
  pathingBehavior: FakePathingBehavior;
  customGoalProcess: FakeCustomGoalProcess;
  gameEventHandler: FakeGameEventHandler;
  inputOverrideHandler: FakeInputOverrideHandler;
  blocks: Map<string, FakeBlock>;
  setBlock(x: number, y: number, z: number, name: string, extra?: Partial<FakeBlock>): void;
  blockAtCalls: number;
  stopDiggingCalls: number;
  clearControlStatesCalls: number;
  controlState: Record<string, boolean>;
  preflightCalls: FakePreflightCall[];
  setPreflightHandler(handler: PreflightHandler | null): void;
  setPreflightQueue(outcomes: Array<PreflightOutcomeInput | PreflightHandler>): void;
  /** 模拟 path worker 不可用：preflightPath 返回 error（不冒充无路）。 */
  emitClientEvent(name: string, ...args: unknown[]): void;
}

function tupleKey(x: number, y: number, z: number): string {
  return `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
}

function makeAirBlock(x: number, y: number, z: number): FakeBlock {
  return {
    name: 'air',
    stateId: 0,
    properties: {},
    boundingBox: 'empty',
    position: { x, y, z },
  };
}

/**
 * 可手动 resolve 的预检：模拟真实 preflight 在信号中止时返回 canceled 的行为。
 * 调用返回的 handler 即注册为 preflight 实现；resolve 时写回结果。
 */
export function createDeferredPreflight(): {
  handler: PreflightHandler;
  calls: FakePreflightCall[];
  resolve(outcome: Partial<PathPreflightOutcome> & { status: PathPreflightOutcome['status'] }): void;
  aborted: () => boolean;
} {
  const calls: FakePreflightCall[] = [];
  let finish: ((outcome: PathPreflightOutcome) => void) | null = null;
  let settled = false;
  let wasAborted = false;
  const canceledOutcome = (): PathPreflightOutcome => ({
    status: 'canceled',
    positions: null,
    steps: null,
    numNodesConsidered: 0,
    reachedGoal: false,
  });
  const handler: PreflightHandler = (goal, options) => {
    calls.push({ goal, options });
    return new Promise<PathPreflightOutcome>((resolve) => {
      const settle = (outcome: PathPreflightOutcome): void => {
        if (settled) return;
        settled = true;
        resolve(outcome);
      };
      finish = (outcome) => settle(outcome);
      const signal = options.signal;
      if (signal?.aborted === true) {
        wasAborted = true;
        settle(canceledOutcome());
        return;
      }
      signal?.addEventListener(
        'abort',
        () => {
          wasAborted = true;
          settle(canceledOutcome());
        },
        { once: true },
      );
    });
  };
  return {
    handler,
    calls,
    resolve(outcome) {
      if (finish == null) throw new Error('deferred preflight 尚未被调用');
      finish(normalizeOutcomeInput(outcome));
    },
    aborted: () => wasAborted,
  };
}

export function createFakeNavigatorFixture(
  options: {
    ready?: boolean;
    health?: number | null;
    position?: { x: number; y: number; z: number } | null;
  } = {},
): FakeNavigatorFixture {
  const blocks = new Map<string, FakeBlock>();
  const clientListeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const preflightCalls: FakePreflightCall[] = [];
  let preflightHandler: PreflightHandler | null = null;
  let preflightQueue: Array<PreflightOutcomeInput | PreflightHandler> = [];

  const settings = new Settings();

  let failureReason: FailureReason | null = null;
  let failureError: string | null = null;
  let failureEpoch = 0;
  let goalEpochValue = 0;
  let calcTimedOutState = false;
  let calcFailedState = false;
  const clearCalcFailureState = (): void => {
    failureReason = null;
    failureError = null;
    failureEpoch = 0;
    calcTimedOutState = false;
    calcFailedState = false;
  };
  const beginGoalSession = (): number => {
    // 对应 vendor PathingBehavior.beginGoalSession：推进 epoch、清掉上一会话的失败/超时/错误状态。
    goalEpochValue += 1;
    clearCalcFailureState();
    return goalEpochValue;
  };

  const pathingBehavior: FakePathingBehavior = {
    goal: null,
    current: null,
    next: null,
    inProgress: null,
    lastFailureReason: null,
    lastCalcError: null,
    lastFailureEpoch: 0,
    calcTimedOut: false,
    calcFailed: false,
    forceCancelCalls: 0,
    forceCancelLeavesMoving: false,
    isPathing: () => pathingBehavior.current != null,
    hasPath: () => pathingBehavior.current != null,
    getGoal: () => pathingBehavior.goal,
    getCurrent: () => pathingBehavior.current,
    getNext: () => pathingBehavior.next,
    getInProgress: () => pathingBehavior.inProgress,
    forceCancel() {
      pathingBehavior.forceCancelCalls += 1;
      pathingBehavior.inProgress = null;
      if (!pathingBehavior.forceCancelLeavesMoving) {
        pathingBehavior.current = null;
        pathingBehavior.next = null;
      }
      // 真实 forceCancel → cancelEverything → resetGoalSessionState（推进 epoch、清失败状态）
      // 与所有进程 onLostControl；PathingBehavior.goal 由下一次 tick preTick 清空
      // （navigator 停手时会显式 secretInternalSetGoal(null)）。
      beginGoalSession();
      customGoalProcess.onLostControl();
    },
    secretInternalSetGoal(goal: Goal | null) {
      pathingBehavior.goal = goal;
    },
    getLastCalcFailureReason: () => failureReason,
    getLastCalcError: () => failureError,
    getGoalEpoch: () => goalEpochValue,
    getLastCalcFailureEpoch: () => failureEpoch,
    beginGoalSession,
    calcTimedOutLastTick: () => calcTimedOutState || failureReason === 'timeout',
    calcFailedLastTick: () => calcFailedState,
  };
  // 直接赋值 lastFailureReason/lastCalcError 时同步记录失败 epoch 与错误文本（模拟 vendor recordCalcFailure）。
  Object.defineProperties(pathingBehavior, {
    lastFailureReason: {
      get: () => failureReason,
      set: (value: FailureReason | null) => {
        failureReason = value;
        if (value === null) {
          failureError = null;
          failureEpoch = 0;
        } else {
          if (value !== 'exception') failureError = null;
          failureEpoch = goalEpochValue;
        }
      },
      enumerable: true,
      configurable: true,
    },
    lastCalcError: {
      get: () => failureError,
      set: (value: string | null) => {
        failureError = value;
      },
      enumerable: true,
      configurable: true,
    },
    lastFailureEpoch: {
      get: () => failureEpoch,
      set: (value: number) => {
        failureEpoch = value;
      },
      enumerable: true,
      configurable: true,
    },
    calcTimedOut: {
      get: () => calcTimedOutState,
      set: (value: boolean) => {
        calcTimedOutState = value === true;
      },
      enumerable: true,
      configurable: true,
    },
    calcFailed: {
      get: () => calcFailedState,
      set: (value: boolean) => {
        calcFailedState = value === true;
      },
      enumerable: true,
      configurable: true,
    },
  });

  const customGoalProcess: FakeCustomGoalProcess = {
    goal: null,
    active: false,
    setGoalAndPathCalls: [],
    setGoalAndPath(goal: Goal | null) {
      customGoalProcess.setGoalAndPathCalls.push(goal);
      // 与 vendor CustomGoalProcess.setGoalAndPath 一致：同步开新会话（推进 epoch、清失败/超时状态）。
      pathingBehavior.beginGoalSession();
      if (goal == null) {
        customGoalProcess.onLostControl();
        return;
      }
      customGoalProcess.goal = goal;
      customGoalProcess.active = true;
      pathingBehavior.goal = goal;
    },
    getGoal: () => customGoalProcess.goal,
    isActive: () => customGoalProcess.active,
    onLostControl() {
      customGoalProcess.goal = null;
      customGoalProcess.active = false;
    },
  };

  const gameEventHandler: FakeGameEventHandler = {
    listeners: [],
    registerCalls: 0,
    registerEventListener(listener) {
      gameEventHandler.registerCalls += 1;
      gameEventHandler.listeners.push(listener);
    },
    emitPathEvent(event) {
      for (const listener of [...gameEventHandler.listeners]) listener.onPathEvent?.(event);
    },
  };

  const inputOverrideHandler: FakeInputOverrideHandler = {
    forced: false,
    clearAllKeysCalls: 0,
    releaseOwnedControlsCalls: 0,
    stopBreakingCalls: 0,
    clearAllKeys() {
      inputOverrideHandler.forced = false;
      inputOverrideHandler.clearAllKeysCalls += 1;
    },
    releaseOwnedControls() {
      inputOverrideHandler.releaseOwnedControlsCalls += 1;
    },
    getBlockBreakHelper() {
      return {
        stopBreakingBlock() {
          inputOverrideHandler.stopBreakingCalls += 1;
        },
      };
    },
  };

  const controlState: Record<string, boolean> = {
    forward: false,
    back: false,
    left: false,
    right: false,
    jump: false,
    sprint: false,
    sneak: false,
  };

  const bot: any = {
    entity: {
      position:
        options.position === undefined
          ? { x: 0.5, y: 64, z: 0.5 }
          : options.position == null
            ? null
            : { ...options.position },
    },
    game: { dimension: 'minecraft:overworld' },
    health: options.health === undefined ? 20 : options.health,
    controlState,
    getControlState: (key: string): boolean => controlState[key] === true,
    setControlState: (key: string, on: boolean): void => {
      controlState[key] = on === true;
    },
    clearControlStates: (): void => {
      fixture.clearControlStatesCalls += 1;
      for (const key of Object.keys(controlState)) controlState[key] = false;
    },
    stopDigging: (): void => {
      fixture.stopDiggingCalls += 1;
    },
    blockAt: (pos: { x: number; y: number; z: number }) => {
      fixture.blockAtCalls += 1;
      const key = tupleKey(pos.x, pos.y, pos.z);
      const stored = blocks.get(key);
      if (stored == null) return makeAirBlock(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z));
      return { ...stored, position: { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) } };
    },
    on: (name: string, handler: (...args: unknown[]) => void): void => {
      const list = clientListeners.get(name) ?? [];
      list.push(handler);
      clientListeners.set(name, list);
    },
  };

  const world = {
    getState(x: number, y: number, z: number): FakeWorldState {
      const block = blocks.get(tupleKey(x, y, z));
      if (block == null || block.name === 'air') {
        return { isAir: () => true, getShapes: () => [] };
      }
      return { isAir: () => false, getShapes: () => [[0, 0, 0, 1, 1, 1]] };
    },
    clip(): {
      getType(): string;
      getBlockPos?(): { equals(other: any): boolean };
      getDirection?(): unknown;
    } {
      const goal = (pathingBehavior.goal ?? customGoalProcess.goal) as any;
      if (goal != null && Array.isArray(goal.faces)) {
        for (const dir of goal.faces) {
          const ref = {
            x: goal.x + dir.getStepX(),
            y: goal.y + dir.getStepY(),
            z: goal.z + dir.getStepZ(),
          };
          const block = blocks.get(tupleKey(ref.x, ref.y, ref.z));
          if (block != null && block.name !== 'air') {
            return {
              getType: () => 'BLOCK',
              getBlockPos: () => ({
                equals: (other: any) => other != null && other.x === ref.x && other.y === ref.y && other.z === ref.z,
              }),
              getDirection: () => dir.getOpposite(),
            };
          }
        }
      }
      return { getType: () => 'MISS' };
    },
  };

  const playerContext = {
    playerFeet() {
      const pos = bot.entity?.position;
      if (pos == null) return { x: Number.NaN, y: Number.NaN, z: Number.NaN };
      return {
        x: Math.floor(Number(pos.x)),
        y: Math.floor(Number(pos.y) + 0.1251),
        z: Math.floor(Number(pos.z)),
      };
    },
    world: () => world,
  };

  const baritone: any = {
    fatalError: null,
    getFatalError: () => baritone.fatalError,
    pathWorker: options.ready === false ? null : {},
    settings: () => settings,
    getPathingBehavior: () => pathingBehavior,
    getCustomGoalProcess: () => customGoalProcess,
    getGameEventHandler: () => gameEventHandler,
    getInputOverrideHandler: () => inputOverrideHandler,
    getPlayerContext: () => playerContext,
    async preflightPath(goal: Goal, opts: PreflightPathOptions = {}): Promise<PathPreflightOutcome> {
      preflightCalls.push({ goal, options: opts });
      if (opts.signal?.aborted === true) {
        return {
          status: 'canceled',
          positions: null,
          steps: null,
          numNodesConsidered: 0,
          reachedGoal: false,
        };
      }
      if (preflightHandler != null) return normalizeOutcomeInput(await preflightHandler(goal, opts));
      const next = preflightQueue.shift();
      if (next == null) {
        return {
          status: 'error',
          positions: null,
          steps: null,
          numNodesConsidered: 0,
          reachedGoal: false,
          error: 'no preflight outcome configured',
        };
      }
      if (typeof next === 'function') return normalizeOutcomeInput(await next(goal, opts));
      return normalizeOutcomeInput(next);
    },
  };

  bot.baritone = baritone;

  const fixture: FakeNavigatorFixture = {
    bot,
    baritone,
    settings,
    pathingBehavior,
    customGoalProcess,
    gameEventHandler,
    inputOverrideHandler,
    blocks,
    setBlock(x, y, z, name, extra = {}) {
      blocks.set(tupleKey(x, y, z), {
        name,
        stateId: extra.stateId ?? (name === 'air' ? 0 : 1),
        properties: extra.properties ?? {},
        boundingBox: extra.boundingBox ?? (name === 'air' ? 'empty' : 'block'),
        position: { x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) },
      });
    },
    blockAtCalls: 0,
    stopDiggingCalls: 0,
    clearControlStatesCalls: 0,
    controlState,
    preflightCalls,
    setPreflightHandler(handler) {
      preflightHandler = handler;
    },
    setPreflightQueue(outcomes) {
      preflightQueue = [...outcomes];
    },
    emitClientEvent(name, ...args) {
      for (const handler of [...(clientListeners.get(name) ?? [])]) handler(...args);
    },
  };
  return fixture;
}
