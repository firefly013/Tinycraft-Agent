/**
 * 全局自动拾取的策略、丢弃物身份免疫和唯一的拾取执行体。
 *
 * 三个调用方（自动拾取反射、挖矿/采集/攻击后的局部拾取）都必须走这里，
 * 不允许再各写一套扫描 + 寻路。
 *
 * 统一威胁门卫：执行体在开始、寻路/到位等待期间与每件之间都通过完整威胁扫描
 * 检查威胁集合（无固定半径）与 known 状态；有威胁或未知立即停止、不寻路，
 * 返回真实已捡数量——拾取是最低优先级填充活动，让位给战斗/逃跑；部分成功不当作
 * 完全失败。寻路/等待期间用同一守卫按固定观察节拍轮询（共享扫描，不是新事件通道），
 * 触发时中止子上下文并停掉底层寻路，当前这件不计入已捡数量。
 *
 * 核心不藏默认限额：radius / budgetMs / maxItems / waitMs 省略时分别表示不按距离
 * 过滤、不设截止时间、不限尝试件数、等待真实实体消失直到预算或取消；需要约束的
 * 调用方必须在 PickupOptions 里显式给出。执行体不按连续失败次数静默停止，单件失败
 * 只跳过该实体并继续其余目标；只有观察到实体真实消失才计入已捡。
 */
import type { ActionContext } from '../shared/body.ts';
import { goals, navigatorFor } from './navigator.ts';
import { scanThreatContext } from './threat.ts';
import type { ThreatTracker } from './threat.ts';

/**
 * 拾取寻路/等待期间威胁轮询节拍（毫秒）。这是观察节拍，不是超时或调用上限；
 * 与战斗/狩猎 250ms 动态复核同节拍，复用调用方共享的 ThreatTracker 完整扫描。
 */
export const PICKUP_THREAT_POLL_MS = 250;

/** 等待实体消失时的实体表轮询节拍（毫秒），不是等待上限。 */
const PICKUP_WAIT_POLL_MS = 100;

/**
 * 被模型主动丢弃的掉落物实体身份。
 * WeakSet 以实体对象本身为键：实体从 bot.entities 消失后不再参与扫描；不按位置/时间窗猜测。
 */
const discardedItems = new WeakSet<object>();

/**
 * 模型主动丢东西后调用：传入被丢出的真实 item 实体对象。
 * 免疫只绑定这个实体本身，不误伤附近其他掉落物；没有时间窗。
 * 非 item 对象或只有坐标的对象不会加入免疫（无法识别具体掉落实体时不猜测）。
 */
export function markDiscarded(item: unknown): void {
  if (item == null || typeof item !== 'object') return;
  if ((item as { name?: unknown }).name !== 'item') return;
  discardedItems.add(item);
}

/** 这个掉落物实体是否被模型主动丢弃（按实体身份，不是位置/时间近似）。 */
export function isDiscarded(entity: unknown): boolean {
  return entity != null && typeof entity === 'object' && discardedItems.has(entity);
}

/**
 * 丢弃动作前的现有 item 实体快照：按实体对象身份与实体 id 区分新旧，
 * 不按位置/半径/时间窗猜测。新出现的 item 实体必须同时不在对象集合与 id 集合里。
 */
export interface ItemEntitySnapshot {
  /** 丢弃前已存在的 item 实体对象。 */
  objects: Set<object>;
  /** 丢弃前已存在的 item 实体 id（无 id 时用实体表键）。 */
  ids: Set<string>;
}

/** 记录当前世界实体表里的全部 item 实体（必须在丢弃动作前调用）。 */
export function snapshotItemEntities(bot: any): ItemEntitySnapshot {
  const objects = new Set<object>();
  const ids = new Set<string>();
  const entities = bot?.entities;
  if (entities != null && typeof entities === 'object') {
    for (const [key, entity] of Object.entries(entities as Record<string, any>)) {
      if (entity == null || typeof entity !== 'object' || entity.name !== 'item') continue;
      objects.add(entity);
      ids.add(String(entity.id ?? key));
    }
  }
  return { objects, ids };
}

function isNewItemEntity(snapshot: ItemEntitySnapshot, entity: any, key?: string): boolean {
  if (entity == null || typeof entity !== 'object' || entity.name !== 'item') return false;
  if (snapshot.objects.has(entity)) return false;
  const id = entity.id != null ? String(entity.id) : key;
  return id == null || !snapshot.ids.has(id);
}

/**
 * 一次丢弃动作的实体身份观察器：构造时同步记录丢弃前的 item 实体快照；
 * 动作期间监听 entitySpawn 收集候选但不提前标记，动作成功后 `commit(expectedCount)` 才把
 * 新出现的真实 item 实体逐个 markDiscarded，并继续监听异步晚到的服务端生成。
 * 动作失败调用 `cancel()`：不标记任何实体、不留监听。
 *
 * 非阻塞：commit 不等待实体生成，回执立即返回；未决批次由每个 bot 共用的一组监听
 * （entitySpawn / physicsTick 实体表扫描 / end·kicked 清理）承载，预期数量观察完毕、
 * 取消信号中断或 bot 断开时释放监听；没有固定等待毫秒或次数上限。
 */
export interface DiscardWatch {
  /** 丢弃动作成功：标记已出现的预期新 item 实体；剩余预期的异步生成继续监听。 */
  commit(expectedCount: number): void;
  /** 丢弃动作失败/取消：放弃本次观察，不标记任何实体。 */
  cancel(): void;
}

interface PendingDiscardBatch {
  readonly before: ItemEntitySnapshot;
  remaining: number;
  abortCleanup: (() => void) | null;
}

interface PendingDiscardState {
  readonly batches: PendingDiscardBatch[];
  detach: (() => void) | null;
}

const pendingDiscardStates = new WeakMap<object, PendingDiscardState>();

function addBotListener(bot: any, event: string, handler: (...args: any[]) => void): (() => void) | null {
  const canRemove = typeof bot?.off === 'function' || typeof bot?.removeListener === 'function';
  if (typeof bot?.on !== 'function' || !canRemove) return null;
  try {
    bot.on(event, handler);
  } catch {
    return null;
  }
  return () => {
    try {
      if (typeof bot.off === 'function') bot.off(event, handler);
      else bot.removeListener(event, handler);
    } catch {
      // 清理失败不抛出。
    }
  };
}

function pendingDiscardStateFor(bot: any): PendingDiscardState {
  const existing = pendingDiscardStates.get(bot);
  if (existing != null) return existing;
  const created: PendingDiscardState = { batches: [], detach: null };
  pendingDiscardStates.set(bot, created);
  return created;
}

function considerPendingDiscard(bot: any, state: PendingDiscardState, entity: any, key?: string): void {
  if (state.batches.length === 0) return;
  if (entity == null || typeof entity !== 'object' || entity.name !== 'item' || isDiscarded(entity)) return;
  for (const batch of [...state.batches]) {
    if (batch.remaining <= 0) continue;
    if (!isNewItemEntity(batch.before, entity, key)) continue;
    markDiscarded(entity);
    batch.remaining -= 1;
    if (batch.remaining === 0) finishPendingDiscardBatch(bot, state, batch);
    return;
  }
}

function scanPendingDiscardEntities(bot: any, state: PendingDiscardState): void {
  const entities = bot?.entities;
  if (entities == null || typeof entities !== 'object') return;
  for (const [key, entity] of Object.entries(entities as Record<string, any>)) {
    if (state.batches.length === 0) return;
    considerPendingDiscard(bot, state, entity, key);
  }
}

function finishPendingDiscardBatch(bot: any, state: PendingDiscardState, batch: PendingDiscardBatch): void {
  const index = state.batches.indexOf(batch);
  if (index < 0) return;
  state.batches.splice(index, 1);
  batch.abortCleanup?.();
  batch.abortCleanup = null;
  if (state.batches.length > 0) return;
  const detach = state.detach;
  state.detach = null;
  detach?.();
  if (pendingDiscardStates.get(bot) === state) pendingDiscardStates.delete(bot);
}

function clearPendingDiscardState(bot: any, state: PendingDiscardState): void {
  for (const batch of state.batches) {
    batch.abortCleanup?.();
    batch.abortCleanup = null;
  }
  state.batches.length = 0;
  const detach = state.detach;
  state.detach = null;
  detach?.();
  if (pendingDiscardStates.get(bot) === state) pendingDiscardStates.delete(bot);
}

/** 挂上每个 bot 共用的一组监听；无法挂监听（不支持 on/off 的测试桩）返回 false。 */
function attachPendingDiscardListeners(bot: any, state: PendingDiscardState): boolean {
  if (state.detach != null) return true;
  const cleanups: Array<() => void> = [];
  const add = (event: string, handler: (...args: any[]) => void): void => {
    const cleanup = addBotListener(bot, event, handler);
    if (cleanup != null) cleanups.push(cleanup);
  };
  add('entitySpawn', (entity: any) => considerPendingDiscard(bot, state, entity));
  add('physicsTick', () => scanPendingDiscardEntities(bot, state));
  add('end', () => clearPendingDiscardState(bot, state));
  add('kicked', () => clearPendingDiscardState(bot, state));
  if (cleanups.length === 0) return false;
  state.detach = () => {
    while (cleanups.length > 0) cleanups.pop()?.();
  };
  return true;
}

/** 在丢弃动作开始前创建观察器（内部已记录快照）。 */
export function watchDiscardedItems(bot: any, signal?: AbortSignal): DiscardWatch {
  const before = snapshotItemEntities(bot);
  const candidates: any[] = [];
  let closed = false;
  let tempCleanup: (() => void) | null =
    bot != null && typeof bot === 'object'
      ? addBotListener(bot, 'entitySpawn', (entity: any) => {
          if (closed || isDiscarded(entity) || !isNewItemEntity(before, entity)) return;
          candidates.push(entity);
        })
      : null;
  const closeTemp = (): void => {
    closed = true;
    const cleanup = tempCleanup;
    tempCleanup = null;
    cleanup?.();
  };
  return {
    commit(expectedCount: number): void {
      if (closed) return;
      closeTemp();
      if (!Number.isInteger(expectedCount) || expectedCount < 1) {
        throw new RangeError(`丢弃物观察的预期数量必须是正整数，收到 ${String(expectedCount)}`);
      }
      if (bot == null || typeof bot !== 'object') return;
      const seen = new Set<object>();
      const fresh: any[] = [];
      for (const entity of candidates) {
        if (entity == null || typeof entity !== 'object' || seen.has(entity)) continue;
        seen.add(entity);
        fresh.push(entity);
      }
      const entities = bot.entities;
      if (entities != null && typeof entities === 'object') {
        for (const [key, entity] of Object.entries(entities as Record<string, any>)) {
          if (entity == null || typeof entity !== 'object' || seen.has(entity)) continue;
          if (!isNewItemEntity(before, entity, key)) continue;
          seen.add(entity);
          fresh.push(entity);
        }
      }
      let remaining = expectedCount;
      for (const entity of fresh) {
        if (remaining <= 0) break;
        if (isDiscarded(entity)) continue;
        markDiscarded(entity);
        remaining -= 1;
      }
      if (remaining <= 0 || signal?.aborted === true) return;
      const state = pendingDiscardStateFor(bot);
      // 已有未决批次时，把本次动作开始前就已存在的实体并入旧批次快照，
      // 避免旧批次把新动作开始前就存在的东西误认为自己的新掉落。
      for (const batch of state.batches) {
        for (const object of before.objects) batch.before.objects.add(object);
        for (const id of before.ids) batch.before.ids.add(id);
      }
      const batch: PendingDiscardBatch = { before, remaining, abortCleanup: null };
      if (signal != null) {
        const onAbort = (): void => finishPendingDiscardBatch(bot, state, batch);
        signal.addEventListener('abort', onAbort, { once: true });
        batch.abortCleanup = () => signal.removeEventListener('abort', onAbort);
      }
      state.batches.push(batch);
      const attached = attachPendingDiscardListeners(bot, state);
      if (!attached) {
        // 无法挂监听时无法观察异步生成，不留下永远等不到的批次。
        finishPendingDiscardBatch(bot, state, batch);
      } else {
        // 监听挂上之后再扫一次实体表，兜住 commit 前后同步进入实体表的新实体。
        scanPendingDiscardEntities(bot, state);
      }
    },
    cancel(): void {
      if (closed) return;
      closeTemp();
    },
  };
}

/** 附近可捡的掉落物实体（最近优先）。 */
export function nearbyDrops(
  bot: { entities?: Record<string, unknown>; entity?: { position?: { x: number; y: number; z: number } } },
  radius: number = Number.POSITIVE_INFINITY,
): Array<{ entity: any; position: { x: number; y: number; z: number }; distance: number }> {
  const self = bot.entity?.position;
  if (self == null) return [];
  return (Object.values(bot.entities ?? {}) as any[])
    .filter((entity) => entity?.name === 'item' && entity.position != null && !isDiscarded(entity))
    .map((entity) => ({
      entity,
      position: entity.position as { x: number; y: number; z: number },
      distance: Math.hypot(entity.position.x - self.x, entity.position.y - self.y, entity.position.z - self.z),
    }))
    .filter((entry) => entry.distance <= radius)
    .sort((a, b) => a.distance - b.distance);
}

/** 拾取执行的参数；省略表示无对应限制/等待真实状态，不给隐藏默认值。 */
export interface PickupOptions {
  /** 只捡这个半径内的掉落物（格）；省略 = 不按距离过滤（所有已加载的 item）。 */
  radius?: number;
  /** 总的拾取预算（毫秒）；省略 = 不设截止时间，直到取消/没有目标/达到 maxItems。 */
  budgetMs?: number;
  /** 最多尝试捡几件；省略 = 不限制尝试件数，直到没有目标/取消/预算到点。 */
  maxItems?: number;
  /** 走到掉落物旁边的 GoalNear 半径（格）；省略 = 0（站到掉落物所在方块）。 */
  range?: number;
  /** 单次寻路超时（毫秒）；省略时给了 budgetMs 用剩余预算，否则不设业务超时（靠 context.signal 取消）。 */
  gotoTimeoutMs?: number;
  /** 到位后等实体消失的上限（毫秒）；省略 = 等到实体真实消失、预算到点或取消。 */
  waitMs?: number;
  /**
   * 共享威胁跟踪器（保留视线丢失宽限，与其他反射共享扫描）。
   * 不给时直接用同一个完整扫描 scanThreatContext(bot, 0) 做门卫（不新建隐式追踪状态，仍检查 known）。
   */
  threatTracker?: ThreatTracker;
}

function assertNonNegativeOption(name: string, value: number | undefined, integer = false): void {
  if (value === undefined) return;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || (integer && !Number.isInteger(value))) {
    throw new RangeError(`pickupDrops 的 ${name} 必须是非负${integer ? '整数' : '有限数字'}，收到 ${String(value)}`);
  }
}

/** 实体是否仍在世界实体表里；实体表读不到时不能确认已消失（返回 true，不虚报已捡）。 */
function entityPresent(bot: any, entity: any): boolean {
  const entities = bot?.entities;
  if (entities == null || typeof entities !== 'object') return true;
  const id = entity?.id;
  if (id != null) return entities[id] != null;
  for (const value of Object.values(entities)) {
    if (value === entity) return true;
  }
  return false;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted === true) return Promise.resolve();
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onAbort = (): void => {
      if (timer != null) clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
  });
}

async function waitForEntityGone(
  bot: any,
  entity: any,
  waitMs: number | undefined,
  deadline: number,
  signal: AbortSignal,
): Promise<void> {
  const limit = waitMs === undefined ? deadline : Math.min(deadline, Date.now() + waitMs);
  while (!signal.aborted && Date.now() < limit && entityPresent(bot, entity)) {
    const remaining = limit - Date.now();
    const chunk = Number.isFinite(remaining)
      ? Math.min(PICKUP_WAIT_POLL_MS, Math.max(1, remaining))
      : PICKUP_WAIT_POLL_MS;
    await sleep(chunk, signal);
  }
}

/**
 * 唯一的拾取执行体：威胁门卫 → 扫描最近的掉落物 → 寻路靠近 → 等实体消失 → 下一件。
 *
 * 取消信号、失败跳过、丢弃物身份免疫都在这一层，调用方不重复实现。
 * 威胁门卫（开始、寻路/等待期间每 250ms、每件之间都查）：完整威胁集合非空或状态未知
 * 立即停止、不寻路，返回已经捡到的真实数量（不用固定半径截断威胁，不把未知当安全）。
 */
export async function pickupDrops(bot: any, context: ActionContext, options: PickupOptions = {}): Promise<number> {
  assertNonNegativeOption('radius', options.radius);
  assertNonNegativeOption('budgetMs', options.budgetMs);
  assertNonNegativeOption('maxItems', options.maxItems, true);
  assertNonNegativeOption('range', options.range);
  assertNonNegativeOption('gotoTimeoutMs', options.gotoTimeoutMs);
  assertNonNegativeOption('waitMs', options.waitMs);

  const radius = options.radius ?? Number.POSITIVE_INFINITY;
  const maxItems = options.maxItems ?? Number.POSITIVE_INFINITY;
  const range = options.range ?? 0;
  const waitMs = options.waitMs;
  const nav = navigatorFor(bot);
  const threatTracker = options.threatTracker;
  const threatened = (): boolean => {
    try {
      const scan = threatTracker != null ? threatTracker.scanContext(0) : scanThreatContext(bot, 0);
      return !scan.known || scan.threats.length > 0;
    } catch {
      // 扫描失败 = 威胁状态未知；未知与有威胁一样阻止拾取和寻路。
      return true;
    }
  };

  const deadline = options.budgetMs === undefined ? Number.POSITIVE_INFINITY : Date.now() + options.budgetMs;
  let picked = 0;
  if (context.signal.aborted || threatened()) return 0;

  const attemptedIds = new Set<unknown>();
  const attemptedEntities = new Set<object>();
  const wasAttempted = (entity: any): boolean => {
    if (entity?.id != null) return attemptedIds.has(entity.id);
    return entity != null && typeof entity === 'object' && attemptedEntities.has(entity);
  };
  const markAttempted = (entity: any): void => {
    if (entity?.id != null) attemptedIds.add(entity.id);
    else if (entity != null && typeof entity === 'object') attemptedEntities.add(entity);
  };

  for (let iter = 0; iter < maxItems; iter += 1) {
    if (context.signal.aborted || Date.now() >= deadline) break;
    if (threatened()) break; // 拾取中途出现威胁或威胁未知：立即停止，不寻路下一件，返回真实已捡数量。
    const nearest = nearbyDrops(bot, radius).find((entry) => !wasAttempted(entry.entity));
    if (nearest == null) break;
    markAttempted(nearest.entity);
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    // 显式给了 gotoTimeoutMs 就尊重它（但不超过调用方显式预算的剩余时间）；
    // 没给时只受显式 budgetMs 约束，两者都没给则不传 timeoutMs，只靠 context.signal 取消，
    // 不用平台最大定时器时长假造业务超时。
    const gotoTimeout =
      options.gotoTimeoutMs !== undefined
        ? Number.isFinite(remaining)
          ? Math.min(options.gotoTimeoutMs, remaining)
          : options.gotoTimeoutMs
        : Number.isFinite(remaining)
          ? remaining
          : undefined;
    // 本轮接近/等待的威胁监视：子信号接到主取消信号；轮到威胁/未知就中止寻路并停底层。
    const threatAbort = new AbortController();
    const forwardContextAbort = (): void => threatAbort.abort();
    if (context.signal.aborted) threatAbort.abort();
    else context.signal.addEventListener('abort', forwardContextAbort, { once: true });
    let threatHit = false;
    const monitor = setInterval(() => {
      if (threatAbort.signal.aborted) return;
      if (!threatened()) return;
      threatHit = true;
      threatAbort.abort();
      nav.stop();
    }, PICKUP_THREAT_POLL_MS);
    (monitor as { unref?: () => void }).unref?.();
    const approachContext: ActionContext = { ...context, signal: threatAbort.signal };
    try {
      await nav.goto(
        new goals.GoalNear(nearest.position.x, nearest.position.y, nearest.position.z, range),
        approachContext,
        gotoTimeout === undefined ? {} : { timeoutMs: gotoTimeout, timeoutText: 'pickup goto timeout' },
      );
      await waitForEntityGone(bot, nearest.entity, waitMs, deadline, threatAbort.signal);
      // 途中出现威胁/未知或外部取消：当前这件不计入已捡，立即停止。
      if (threatAbort.signal.aborted || threatHit) break;
      if (!entityPresent(bot, nearest.entity)) picked += 1;
    } catch {
      // 单件寻路失败（NoPath/超时/液体守卫等）或取消：不虚报已捡；该实体已记入 attempted，
      // 不会在同一轮拾取里原地重试，继续尝试其余掉落物（不按失败次数静默停止）。
      if (threatHit) break; // 威胁打断寻路：不计数、不继续下一件
      if (context.signal.aborted) break;
    } finally {
      clearInterval(monitor);
      context.signal.removeEventListener('abort', forwardContextAbort);
    }
  }
  return picked;
}
