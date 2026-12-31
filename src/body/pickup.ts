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
import { isAbortedError, isHealthDrop, isNavigationUnavailable, type ActionContext } from '../shared/body.ts';
import { normalizeItemName } from './items.ts';
import { navTargets, navigatorFor } from './navigator.ts';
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
 * 一次丢弃动作的实体身份观察器：构造时同步记录丢弃前的 item 实体快照、丢弃前背包清点与
 * 丢弃位置；动作期间监听 entitySpawn 收集候选但不提前标记，动作成功后 `commit(expectedCount)`
 * 才把新出现的真实 item 实体逐个 markDiscarded，并继续收尾本动作的异步生成。
 * 动作失败调用 `cancel()`：不标记任何实体、不留监听。
 *
 * 未决批次的收口全部是状态驱动，没有固定毫秒或次数上限：
 *   - 同一 bot 同时只保留一个活动批次：新的丢弃动作开始（watch 构造）或 commit 时，
 *     旧未决批次立即收口并释放监听，旧批次不会继续等待或误标新动作的掉落；
 *   - 匹配用真实信息缩小范围：优先按背包清点差识别本次丢出的物品名，若实体 metadata
 *     可读出掉落物种类则要求一致，并按丢弃时自身位置限定掉落区域；读不到 metadata 时
 *     退化为“丢弃位置 + 仅本动作开始后的新实体”；
 *   - 观察到预期数量的新实体即收口；否则本动作的异步生成窗口到下一个物理 tick 的实体表
 *     扫描为止（一次世界同步节拍后仍未出现的不再归属本次动作）；取消信号、bot 断开即清理。
 */
export interface DiscardWatch {
  /** 丢弃动作成功：标记已出现的预期新 item 实体；剩余预期的异步生成继续观察。 */
  commit(expectedCount: number): void;
  /** 丢弃动作失败/取消：放弃本次观察，不标记任何实体。 */
  cancel(): void;
}

interface Point3 {
  x: number;
  y: number;
  z: number;
}

interface DroppedItemIdentity {
  name: string;
  count: number;
}

function finitePoint(value: unknown): Point3 | null {
  if (value == null || typeof value !== 'object') return null;
  const raw = value as { x?: unknown; y?: unknown; z?: unknown };
  const x = Number(raw.x);
  const y = Number(raw.y);
  const z = Number(raw.z);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  return { x, y, z };
}

function rawEntityPosition(entity: any): Point3 | null {
  return finitePoint(entity?.position);
}

function botPosition(bot: any): Point3 | null {
  return finitePoint(bot?.entity?.position);
}

/**
 * 从真实 item 实体读取掉落实体身份（1.21.4：metadataKeys 的 item ⇒ metadata[8] 是
 * 协议 Slot `{ itemCount, itemId, ... }`；mineflayer 的 prismarine-entity 提供
 * getDroppedItem() 把 Slot 解析成 Item）。读不到返回 null（不编造）。
 */
function droppedItemIdentity(bot: any, entity: any): DroppedItemIdentity | null {
  if (entity == null || typeof entity !== 'object') return null;
  try {
    if (typeof entity.getDroppedItem === 'function') {
      const item = entity.getDroppedItem();
      if (item != null && typeof item === 'object') {
        const name = normalizeItemName((item as { name?: unknown }).name);
        const count = Number((item as { count?: unknown }).count);
        if (name !== '' && Number.isFinite(count) && count > 0) return { name, count };
      }
    }
  } catch {
    // metadata 解析失败按读不到处理，继续尝试原始 metadata 槽位。
  }
  const metadata = entity.metadata;
  if (metadata == null || typeof metadata !== 'object') return null;
  const values: unknown[] = Array.isArray(metadata) ? metadata : Object.values(metadata as Record<string, unknown>);
  const registry = bot?.registry as
    | {
        items?: Record<string, { name?: unknown } | undefined>;
        itemsByInternalId?: Record<string, { name?: unknown } | undefined>;
      }
    | undefined;
  for (const value of values) {
    if (value == null || typeof value !== 'object') continue;
    const stack = value as { itemCount?: unknown; itemId?: unknown };
    const count = Number(stack.itemCount);
    const itemId = Number(stack.itemId);
    if (!Number.isFinite(count) || count <= 0 || !Number.isFinite(itemId)) continue;
    const template = registry?.items?.[itemId] ?? registry?.itemsByInternalId?.[itemId];
    const name = normalizeItemName(template?.name);
    if (name !== '') return { name, count };
  }
  return null;
}

type InventoryCounts = Map<string, number>;

/** 记录背包里各物品的总数量；读不到背包返回 null，不把未知当空背包。 */
function snapshotInventoryCounts(bot: any): InventoryCounts | null {
  try {
    const inventory = bot?.inventory;
    if (inventory == null || typeof inventory !== 'object') return null;
    let entries: unknown[] | null = null;
    if (Array.isArray(inventory.slots)) entries = inventory.slots;
    else if (typeof inventory.items === 'function') {
      const items = inventory.items();
      if (Array.isArray(items)) entries = items;
    }
    if (entries == null) return null;
    const counts: InventoryCounts = new Map();
    for (const item of entries) {
      if (item == null || typeof item !== 'object') continue;
      const name = normalizeItemName((item as { name?: unknown }).name);
      const count = Number((item as { count?: unknown }).count);
      if (name === '' || !Number.isFinite(count) || count <= 0) continue;
      counts.set(name, (counts.get(name) ?? 0) + count);
    }
    return counts;
  } catch {
    // 背包读取异常视为未知，退回位置 + 新实体匹配。
    return null;
  }
}

const NO_DISCARDED_NAMES: ReadonlySet<string> = new Set();

function removedInventoryNames(before: InventoryCounts | null, after: InventoryCounts | null): ReadonlySet<string> {
  if (before == null || after == null) return NO_DISCARDED_NAMES;
  const names = new Set<string>();
  for (const [name, count] of before) {
    if ((after.get(name) ?? 0) < count) names.add(name);
  }
  return names;
}

/**
 * 丢弃物落地/飞出的局部区域：以丢弃时的自身位置为基准，水平同格或相邻一格、
 * 垂直与自身高度相差不超过 2 格（投掷物从眼高附近生成、随后落到脚边）。
 * 这是位置归属边界，不是等待时间或次数上限。
 */
function withinDropArea(origin: Point3, position: Point3): boolean {
  return (
    Math.abs(Math.floor(position.x) - Math.floor(origin.x)) <= 1 &&
    Math.abs(Math.floor(position.z) - Math.floor(origin.z)) <= 1 &&
    Math.abs(position.y - origin.y) <= 2
  );
}

interface DiscardBatchMatch {
  readonly before: ItemEntitySnapshot;
  readonly names: ReadonlySet<string>;
  readonly origin: Point3 | null;
}

function matchesDiscardBatch(bot: any, batch: DiscardBatchMatch, entity: any): boolean {
  if (entity == null || typeof entity !== 'object' || entity.name !== 'item' || isDiscarded(entity)) return false;
  const identity = droppedItemIdentity(bot, entity);
  // 背包清点与实体 metadata 都读得到时，种类必须一致；metadata 读不到时不能冒充不符，交给位置约束。
  if (batch.names.size > 0 && identity != null && !batch.names.has(identity.name)) return false;
  if (batch.origin != null) {
    const position = rawEntityPosition(entity);
    if (position == null || !withinDropArea(batch.origin, position)) return false;
  }
  return true;
}

interface PendingDiscardBatch extends DiscardBatchMatch {
  remaining: number;
  abortCleanup: (() => void) | null;
}

interface PendingDiscardState {
  batch: PendingDiscardBatch | null;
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

function retirePendingDiscard(bot: any, state?: PendingDiscardState): void {
  const current = state ?? pendingDiscardStates.get(bot);
  if (current == null) return;
  const batch = current.batch;
  current.batch = null;
  batch?.abortCleanup?.();
  if (batch != null) batch.abortCleanup = null;
  const detach = current.detach;
  current.detach = null;
  detach?.();
  if (pendingDiscardStates.get(bot) === current) pendingDiscardStates.delete(bot);
}

function considerPendingDiscard(bot: any, state: PendingDiscardState, entity: any, key?: string): void {
  const batch = state.batch;
  if (batch == null || batch.remaining <= 0) return;
  if (entity == null || typeof entity !== 'object' || entity.name !== 'item' || isDiscarded(entity)) return;
  if (!isNewItemEntity(batch.before, entity, key)) return;
  if (!matchesDiscardBatch(bot, batch, entity)) return;
  markDiscarded(entity);
  batch.remaining -= 1;
  if (batch.remaining <= 0) retirePendingDiscard(bot, state);
}

function scanPendingDiscardEntities(bot: any, state: PendingDiscardState): void {
  const batch = state.batch;
  if (batch == null) return;
  const entities = bot?.entities;
  if (entities == null || typeof entities !== 'object') return;
  for (const [key, entity] of Object.entries(entities as Record<string, any>)) {
    if (state.batch !== batch) return;
    considerPendingDiscard(bot, state, entity, key);
  }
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
  add('physicsTick', () => {
    scanPendingDiscardEntities(bot, state);
    // 本次丢弃动作的异步生成观察窗口收口在下一个物理 tick 的实体表扫描之后：
    // 仍未出现的预期实体不再归属本次动作，不会继续等待/误标之后的无关掉落。
    if (state.batch != null) retirePendingDiscard(bot, state);
  });
  add('end', () => retirePendingDiscard(bot, state));
  add('kicked', () => retirePendingDiscard(bot, state));
  if (cleanups.length === 0) return false;
  state.detach = () => {
    while (cleanups.length > 0) cleanups.pop()?.();
  };
  return true;
}

/** 在丢弃动作开始前创建观察器（内部已记录快照）。 */
export function watchDiscardedItems(bot: any, signal?: AbortSignal): DiscardWatch {
  const before = snapshotItemEntities(bot);
  const beforeInventory = snapshotInventoryCounts(bot);
  const initialOrigin = botPosition(bot);
  // 新的丢弃动作开始即收口旧未决批次：同一 bot 同时只允许一个活动观察批次。
  if (bot != null && typeof bot === 'object') retirePendingDiscard(bot);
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
      // 防御：commit 与 watch 构造之间若另有旧批次，也在此收口，避免跨批次归属。
      retirePendingDiscard(bot);
      const names = removedInventoryNames(beforeInventory, snapshotInventoryCounts(bot));
      const origin = initialOrigin ?? botPosition(bot);
      const matcher: DiscardBatchMatch = { before, names, origin };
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
        if (!matchesDiscardBatch(bot, matcher, entity)) continue;
        markDiscarded(entity);
        remaining -= 1;
      }
      if (remaining <= 0 || signal?.aborted === true) return;
      let state = pendingDiscardStates.get(bot);
      if (state == null) {
        state = { batch: null, detach: null };
        pendingDiscardStates.set(bot, state);
      }
      const batch: PendingDiscardBatch = { before, names, origin, remaining, abortCleanup: null };
      if (signal != null) {
        const onAbort = (): void => {
          if (state!.batch === batch) retirePendingDiscard(bot, state!);
        };
        signal.addEventListener('abort', onAbort, { once: true });
        batch.abortCleanup = () => signal.removeEventListener('abort', onAbort);
      }
      state.batch = batch;
      const attached = attachPendingDiscardListeners(bot, state);
      if (!attached) {
        // 无法挂监听时无法观察异步生成，不留下永远等不到的批次。
        retirePendingDiscard(bot, state);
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
  /** 走到掉落物旁边的导航到达半径（格）；省略 = 0（站到掉落物所在方块）。 */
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
  /**
   * 单件尝试确认为失败（走不到/到位后实体仍在等）时回调，供调用方做状态驱动的失败记忆。
   * 被取消、威胁打断、掉血中止或寻路不可用中断整轮时不回调；不影响本函数的数字返回语义。
   */
  onItemFailed?: (entity: unknown) => void;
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
    let itemFailed = false;
    try {
      await nav.goto(
        navTargets.near(nearest.position.x, nearest.position.y, nearest.position.z, range),
        approachContext,
        gotoTimeout === undefined ? {} : { timeoutMs: gotoTimeout, timeoutText: 'pickup goto timeout' },
      );
      await waitForEntityGone(bot, nearest.entity, waitMs, deadline, threatAbort.signal);
      // 途中出现威胁/未知或外部取消：当前这件不计入已捡，立即停止。
      if (threatAbort.signal.aborted || threatHit) break;
      if (!entityPresent(bot, nearest.entity)) picked += 1;
      else itemFailed = true;
    } catch (error: unknown) {
      // 威胁打断 / 外部取消 / 掉血中止 / 寻路不可用：整轮立即停止，不计数、不继续下一件。
      // 其余单件寻路失败（NoPath/超时/液体守卫等）：不虚报已捡，记一次失败后继续尝试其余掉落物。
      if (threatHit) break;
      if (context.signal.aborted || isAbortedError(error)) break;
      if (isHealthDrop(error) || isNavigationUnavailable(error)) break;
      itemFailed = true;
    } finally {
      clearInterval(monitor);
      context.signal.removeEventListener('abort', forwardContextAbort);
    }
    if (itemFailed) options.onItemFailed?.(nearest.entity);
  }
  return picked;
}
