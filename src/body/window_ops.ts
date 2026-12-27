/*
 * mineflayer 窗口适配与槽位操作：把槽位地址映射到真实窗口槽位索引并执行移动/交换。
 *
 * slots.ts 管纯数据（地址、观察记录、校验推导），本模块管真实窗口：打开/关闭、
 * 地址→窗口槽位索引映射、观察读写、移动/交换的执行与回读。
 *
 * 要点：
 * - 每次操作自己打开窗口、用完即关（close 幂等、只关一次），不跨轮保持窗口；
 *   玩家背包操作前先关闭残留窗口，防止点到容器槽位；
 * - inv:X 在容器/熔炉窗口里映射为 inventoryStart + (X - 9)——窗口里只有 inv:9–44，
 *   护甲槽 5–8 与副手槽 45 不在窗口中；
 * - 地址校验（player/furnace 走 addressRejection，container 走 containerAddressRejection）
 *   是开窗/移动/交换的唯一入口：非法引用在第一次修改之前拒绝，绝不映射出错误的窗口索引
 *   （如 container:27 落到玩家区槽位上）；
 * - 移动/交换后必须轮询回读，与期望身份逐项比对（sameItemIdentity）；超时如实报告
 *   "回读不符"与实际内容，绝不凭点击完成就报成功；
 * - 取消优先：signal 已 abort 时不发起任何副作用（关窗/开窗/transfer/moveSlotItem），
 *   回执"被取消，未做任何修改"；进行中的取消如实报告"状态未确认"——已发出的点击仍可能落地。
 */
import { createRequire } from 'node:module';
import { withAbort, type ActionContext } from '../shared/body.ts';
import { str } from '../shared/live_state.ts';
import { closeContainer } from './crafting.ts';
import { readItemIdentity } from './items.ts';
import {
  INV_SCOPE_KEY,
  INV_SLOT_MAX,
  INV_SLOT_MIN,
  WINDOW_INV_SLOT_MAX,
  WINDOW_INV_SLOT_MIN,
  describeSlotItem,
  formatSlotAddress,
  invSlotAllowedInWindow,
  sameItemIdentity,
  windowScopeKey,
  type BlockPos,
  type FurnaceSlotName,
  type ObservationStore,
  type SlotAddress,
  type SlotObservation,
} from './slots.ts';

const require = createRequire(import.meta.url);
const { Vec3 } = require('vec3') as { Vec3: new (x: number, y: number, z: number) => any };

/** 打开容器/熔炉窗口的默认超时（毫秒）：openContainer/openFurnace 可能永远不 resolve。 */
const OPEN_TIMEOUT_MS = 10_000;
/** 移动/交换回读轮询的默认超时（毫秒）：服务端同步通常亚秒级，5 秒覆盖卡顿。 */
const READBACK_TIMEOUT_MS = 5_000;
/** 回读轮询间隔（毫秒）。 */
const READBACK_POLL_MS = 25;
/** 最近容器/熔炉的搜索半径（格）。 */
const SEARCH_MAX_DISTANCE = 4;

/**
 * 右键会打开存储容器窗口的方块。集合以 mineflayer chest 插件 `openContainer`
 * 实际接受的方块名为准（node_modules/mineflayer/lib/plugins/chest.js 的
 * allowedWindowTypes 去掉命名空间后的方块名部分）：工作台/附魔台/铁砧/酿造台
 * 打开的是别的窗口类型，openContainer 会抛 'Non-container window used as a
 * container'，放进这里只会在右键之后才失败；16 色潜影盒都是合法存储窗口。
 */
const CONTAINER_BLOCK_NAMES: ReadonlySet<string> = new Set([
  'chest',
  'trapped_chest',
  'barrel',
  'ender_chest',
  'hopper',
  'dispenser',
  'dropper',
  'shulker_box',
  'white_shulker_box',
  'orange_shulker_box',
  'magenta_shulker_box',
  'light_blue_shulker_box',
  'yellow_shulker_box',
  'lime_shulker_box',
  'pink_shulker_box',
  'gray_shulker_box',
  'light_gray_shulker_box',
  'cyan_shulker_box',
  'purple_shulker_box',
  'blue_shulker_box',
  'brown_shulker_box',
  'green_shulker_box',
  'red_shulker_box',
  'black_shulker_box',
]);

/** 熔炉族方块：右键打开熔炉窗口（含 lit 变体与 blast_furnace/smoker）。 */
const FURNACE_BLOCK_NAMES: ReadonlySet<string> = new Set([
  'furnace',
  'lit_furnace',
  'blast_furnace',
  'lit_blast_furnace',
  'smoker',
  'lit_smoker',
]);

/** 熔炉三个逻辑槽在窗口里的索引：槽按名字读写，不按索引。 */
const FURNACE_SLOT_INDEX: Record<FurnaceSlotName, number> = { input: 0, fuel: 1, output: 2 };

interface WindowContextCommon {
  /** mineflayer 窗口对象：player 是 bot.inventory，container/furnace 是刚打开的窗口。 */
  window: any;
  /** 观察记录作用域键：player 窗口是 INV_SCOPE_KEY，容器/熔炉是 windowScopeKey。 */
  scopeKey: string;
  /** bot 注册表（openWindowContext 写入 bot.registry）：槽位身份读取的附魔/物品名称解析用。 */
  registry?: any;
}

export interface PlayerWindowContext extends WindowContextCommon {
  kind: 'player';
}

export interface ContainerWindowContext extends WindowContextCommon {
  kind: 'container';
  /** 打开的容器方块。 */
  block: any;
  /** 容器方块坐标。 */
  coords: BlockPos;
  /** 容器区槽位数（win.inventoryStart），openWindowContext 已校验为正整数。 */
  containerCount: number;
}

export interface FurnaceWindowContext extends WindowContextCommon {
  kind: 'furnace';
  /** 打开的熔炉方块。 */
  block: any;
  /** 熔炉方块坐标。 */
  coords: BlockPos;
}

export type WindowContext = PlayerWindowContext | ContainerWindowContext | FurnaceWindowContext;

export type OpenWindowResult = { ok: true; ctx: WindowContext; close: () => void } | { ok: false; message: string };
type WindowContextFor<K extends WindowContext['kind']> = Extract<WindowContext, { kind: K }>;
type OpenWindowResultFor<K extends WindowContext['kind']> =
  { ok: true; ctx: WindowContextFor<K>; close: () => void } | { ok: false; message: string };

/** 解析 `"x,y,z"` 坐标；格式不对返回 null（与现有 coords 解析规则一致）。 */
export function parseCoords(raw: unknown): BlockPos | null {
  if (typeof raw !== 'string') return null;
  const parts = raw.split(',').map((part) => Number(part.trim()));
  if (parts.length !== 3 || !parts.every(Number.isFinite)) return null;
  return { x: parts[0]!, y: parts[1]!, z: parts[2]! };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 遵守取消信号的睡眠：abort 时立即醒来，由轮询循环检查 signal 退出。
 * 长动作的等待循环（如烧炼轮询）用它而不是裸 sleep——取消不该多等一个睡眠周期。
 */
export function sleepUntil(signal: AbortSignal, ms: number): Promise<void> {
  return new Promise((resolve) => {
    let timer: NodeJS.Timeout | null = null;
    const stop = (): void => {
      if (timer != null) clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      resolve();
    };
    timer = setTimeout(stop, ms);
    signal.addEventListener('abort', stop, { once: true });
  });
}

/**
 * 超时包装：到点以超时消息拒绝，取消信号以 'aborted' 拒绝。
 * openContainer/openFurnace 可能永远不 resolve——不能把身体锁挂在永远打不开的窗口上。
 */
function bounded<T>(work: Promise<T>, context: ActionContext, timeoutMs: number, timeoutText: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let timer: NodeJS.Timeout | null = null;
    const onOuter = (): void => {
      finish(() => reject(new Error('aborted')));
    };
    const cleanup = (): void => {
      if (timer != null) clearTimeout(timer);
      context.signal.removeEventListener('abort', onOuter);
    };
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      cleanup();
      fn();
    };
    if (context.signal.aborted) {
      finish(() => reject(new Error('aborted')));
      return;
    }
    timer = setTimeout(() => finish(() => reject(new Error(timeoutText))), timeoutMs);
    (timer as { unref?: () => void }).unref?.();
    context.signal.addEventListener('abort', onOuter, { once: true });
    work.then(
      (value) => finish(() => resolve(value)),
      (error: unknown) => finish(() => reject(error)),
    );
  });
}

function containerAddressRejection(address: SlotAddress, containerCount: number): string | null {
  if (address.scope === 'furnace') {
    return `容器和熔炉窗口不能混用：${address.raw} 是熔炉槽位，请经背包中转（先把物品移到背包，再用 furnace 工具）。`;
  }
  if (address.scope === 'inv') {
    return invSlotAllowedInWindow(address.index as number, 'container')
      ? null
      : `${address.raw} 不能在容器窗口中使用：容器/熔炉窗口只有 inv:9–44，护甲槽（5–8）与副手槽（45）不在窗口中；请先在玩家背包内操作。`;
  }
  const index = address.index as number;
  return index >= 0 && index < containerCount
    ? null
    : `${address.raw} 越界：该容器窗口只有 container:0–${containerCount - 1}。`;
}

/**
 * 地址是否属于 player/furnace 窗口：返回拒绝消息（含原因），属于则返回 null。
 * 容器窗口另走 containerAddressRejection（类型保证 containerCount 为正整数）。
 */
function addressRejection(kind: 'player' | 'furnace', address: SlotAddress): string | null {
  if (kind === 'player') {
    return address.scope === 'inv' && invSlotAllowedInWindow(address.index as number, 'player')
      ? null
      : `玩家背包窗口只能引用 inv:5–45 槽位，收到 ${address.raw}。`;
  }
  if (address.scope === 'container') {
    return `容器和熔炉窗口不能混用：${address.raw} 是容器槽位，请经背包中转（先把物品移到背包，再用 furnace 工具）。`;
  }
  if (address.scope === 'inv') {
    return invSlotAllowedInWindow(address.index as number, 'furnace')
      ? null
      : `${address.raw} 不能在熔炉窗口中使用：容器/熔炉窗口只有 inv:9–44，护甲槽（5–8）与副手槽（45）不在窗口中；请先在玩家背包内操作。`;
  }
  return null;
}

/** 按上下文的窗口种类校验地址；container 分支由类型保证有 containerCount。 */
function contextAddressRejection(ctx: WindowContext, address: SlotAddress): string | null {
  return ctx.kind === 'container'
    ? containerAddressRejection(address, ctx.containerCount)
    : addressRejection(ctx.kind, address);
}

/** 找目标方块：给了 coords 就查那个方块，否则找 4 格内最近的；都不是就报清楚（含实际方块与坐标）。 */
function findWindowBlock(
  bot: any,
  kind: 'container' | 'furnace',
  coordsRaw: unknown,
): { block: any } | { message: string } {
  if (coordsRaw != null) {
    const coords = parseCoords(coordsRaw);
    if (coords == null) {
      return { message: `coords 格式不对：需要 "x,y,z"，收到 ${JSON.stringify(coordsRaw) ?? String(coordsRaw)}。` };
    }
    const block = bot.blockAt(new Vec3(coords.x, coords.y, coords.z));
    if (block == null) return { message: `(${coords.x},${coords.y},${coords.z}) 看不到方块。` };
    const name = String(block.name ?? '');
    if (kind === 'container' && FURNACE_BLOCK_NAMES.has(name)) {
      return { message: `(${coords.x},${coords.y},${coords.z}) 是熔炉：用 furnace 工具（read / smelt）。` };
    }
    if (kind === 'furnace' && !FURNACE_BLOCK_NAMES.has(name)) {
      return { message: `(${coords.x},${coords.y},${coords.z}) 是 ${name}，不是熔炉。` };
    }
    if (kind === 'container' && !CONTAINER_BLOCK_NAMES.has(name)) {
      return { message: `(${coords.x},${coords.y},${coords.z}) 是 ${name}，不是容器。` };
    }
    return { block };
  }
  const names = kind === 'furnace' ? FURNACE_BLOCK_NAMES : CONTAINER_BLOCK_NAMES;
  const ids = [
    ...new Set(
      [...names]
        .map((name) => bot.registry?.blocksByName?.[name]?.id)
        .filter((id: unknown): id is number => typeof id === 'number'),
    ),
  ];
  const block = bot.findBlock({ matching: ids, maxDistance: SEARCH_MAX_DISTANCE });
  if (block == null) {
    return kind === 'furnace'
      ? { message: '附近 4 格没有熔炉：先用 placeBlock 放一个，或用 coords 指定已有熔炉。' }
      : { message: '附近 4 格没有容器。' };
  }
  return { block };
}

/**
 * 打开窗口（有界：超时/取消都变成明确错误）。
 * 已取消：绝不发起开窗——openContainer/openFurnace 一调用就发出交互包，
 * 取消后再发起等于修改服务端状态。进行中的取消：交互包可能已发出、窗口可能仍会晚开，
 * 回执如实说"被取消"。
 *
 * 超时/取消后开窗 promise 仍可能晚 resolve：那个窗口会成为 bot.currentWindow，
 * 而反射直调的 bot.equip（moveSlotItem）会点击 currentWindow 的槽位号——泄漏的
 * 容器/熔炉窗口会让反射把容器槽当背包槽点。所以有界等待失败后给底层 promise
 * 挂结算清理：窗口晚开出来就立刻关掉（只关 resolve 出来的这一个窗口）。
 */
async function openBounded(
  bot: any,
  kind: 'container' | 'furnace',
  block: any,
  context: ActionContext,
  timeoutMs: number,
): Promise<{ ok: true; win: any } | { ok: false; message: string }> {
  const name = String(block.name ?? '');
  if (context.signal.aborted) {
    return { ok: false, message: `打开 ${name} 窗口被取消，未发起开窗。` };
  }
  const open = kind === 'furnace' ? bot.openFurnace(block) : bot.openContainer(block);
  try {
    const win = await bounded(open, context, timeoutMs, `打开 ${name} 超过 ${timeoutMs} 毫秒`);
    return { ok: true, win };
  } catch (error) {
    // 有界等待已失败（超时/取消/开窗本身抛错）：开窗 promise 若仍晚 resolve，
    // 把晚开出来的窗口关掉，不留在 currentWindow 上；resolve 失败则没有窗口可关。
    open.then(
      (win: any) => {
        try {
          if (typeof bot.closeWindow === 'function') bot.closeWindow(win);
          else if (typeof win?.close === 'function') win.close();
        } catch {
          // 关不掉也不影响已返回的错误回执（同 makeClose 的既有约定）。
        }
      },
      () => {
        // 开窗本身失败：没有窗口，无需清理。
      },
    );
    return { ok: false, message: context.signal.aborted ? `打开 ${name} 窗口被取消。` : errorText(error) };
  }
}

/** 关窗：优先 bot.closeWindow，退而求其次 win.close；只关一次，关不掉不抛（同 closeContainer）。 */
function makeClose(bot: any, win: any): () => void {
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    try {
      if (typeof bot.closeWindow === 'function') bot.closeWindow(win);
      else if (typeof win.close === 'function') win.close();
    } catch {
      // 关不掉也不影响主流程（同 closeContainer 的既有约定）。
    }
  };
}

/**
 * 打开窗口上下文：player 直接以 bot.inventory 为窗口并先关闭残留窗口；
 * container/furnace 找到目标方块、有界打开、校验全部地址后才交付，
 * 校验失败立即关窗返回错误——不留半开窗口。
 * 已取消：直接拒绝——不关残留窗口、不找方块、不开窗（取消优先于任何副作用）。
 */
export function openWindowContext(
  bot: any,
  kind: 'player',
  addresses: readonly SlotAddress[],
  coordsRaw: unknown,
  context: ActionContext,
  options?: { timeoutMs?: number },
): Promise<OpenWindowResultFor<'player'>>;
export function openWindowContext(
  bot: any,
  kind: 'container',
  addresses: readonly SlotAddress[],
  coordsRaw: unknown,
  context: ActionContext,
  options?: { timeoutMs?: number },
): Promise<OpenWindowResultFor<'container'>>;
export function openWindowContext(
  bot: any,
  kind: 'furnace',
  addresses: readonly SlotAddress[],
  coordsRaw: unknown,
  context: ActionContext,
  options?: { timeoutMs?: number },
): Promise<OpenWindowResultFor<'furnace'>>;
export function openWindowContext(
  bot: any,
  kind: WindowContext['kind'],
  addresses: readonly SlotAddress[],
  coordsRaw: unknown,
  context: ActionContext,
  options?: { timeoutMs?: number },
): Promise<OpenWindowResult>;
export async function openWindowContext(
  bot: any,
  kind: WindowContext['kind'],
  addresses: readonly SlotAddress[],
  coordsRaw: unknown,
  context: ActionContext,
  options?: { timeoutMs?: number },
): Promise<OpenWindowResult> {
  if (context.signal.aborted) return { ok: false, message: '操作已取消，未做任何修改。' };
  if (kind === 'player') {
    for (const address of addresses) {
      const rejection = addressRejection('player', address);
      if (rejection != null) return { ok: false, message: rejection };
    }
    closeContainer(bot);
    return {
      ok: true,
      ctx: { kind: 'player', window: bot.inventory, scopeKey: INV_SCOPE_KEY, registry: bot.registry },
      close: () => {},
    };
  }
  const found = findWindowBlock(bot, kind, coordsRaw);
  if ('message' in found) return { ok: false, message: found.message };
  const block = found.block;
  const opened = await openBounded(bot, kind, block, context, options?.timeoutMs ?? OPEN_TIMEOUT_MS);
  if (!opened.ok) return { ok: false, message: opened.message };
  const win = opened.win;
  const close = makeClose(bot, win);
  const dimension = str(bot.game?.dimension) ?? '';
  if (kind === 'container') {
    const containerCount = Number(win.inventoryStart);
    if (!Number.isInteger(containerCount) || containerCount <= 0) {
      close();
      return {
        ok: false,
        message: `容器窗口缺少有效的 inventoryStart（读到 ${String(win.inventoryStart)}），无法定位容器区。`,
      };
    }
    for (const address of addresses) {
      const rejection = containerAddressRejection(address, containerCount);
      if (rejection != null) {
        close();
        return { ok: false, message: rejection };
      }
    }
    return {
      ok: true,
      ctx: {
        kind: 'container',
        window: win,
        block,
        scopeKey: windowScopeKey('container', dimension, block, (pos: BlockPos) =>
          bot.blockAt(new Vec3(pos.x, pos.y, pos.z)),
        ),
        coords: block.position,
        containerCount,
        registry: bot.registry,
      },
      close,
    };
  }
  for (const address of addresses) {
    const rejection = addressRejection('furnace', address);
    if (rejection != null) {
      close();
      return { ok: false, message: rejection };
    }
  }
  return {
    ok: true,
    ctx: {
      kind: 'furnace',
      window: win,
      block,
      scopeKey: windowScopeKey('furnace', dimension, block, (pos: BlockPos) =>
        bot.blockAt(new Vec3(pos.x, pos.y, pos.z)),
      ),
      coords: block.position,
      registry: bot.registry,
    },
    close,
  };
}

/**
 * 地址 → mineflayer 窗口槽位索引（唯一映射入口）：
 * - player 窗口：inv:X 就是绝对槽位 X（窗口槽数组即 46 槽背包）；
 * - container/furnace 窗口：inv:X → inventoryStart + (X - 9)（窗口里玩家区只有 9–44）；
 *   container:N → N；furnace:input|fuel|output → 0|1|2。
 * 调用方保证地址属于该窗口种类（openWindowContext / moveInWindow / swapInWindow 都先校验）。
 */
export function slotIndexInWindow(ctx: WindowContext, address: SlotAddress): number {
  if (address.scope === 'inv') {
    if (ctx.kind === 'player') return address.index as number;
    return (ctx.window.inventoryStart as number) + ((address.index as number) - WINDOW_INV_SLOT_MIN);
  }
  if (ctx.kind === 'container') return address.index as number;
  return FURNACE_SLOT_INDEX[address.index as FurnaceSlotName];
}

/** 读窗口槽的原始物品对象；空槽与越界读一律 null（不编造）。 */
export function readRawSlot(ctx: WindowContext, address: SlotAddress): any | null {
  return ctx.window.slots[slotIndexInWindow(ctx, address)] ?? null;
}

/** 读窗口槽的模型可见身份；空槽 null。注册表来自 ctx（openWindowContext 写入 bot.registry）。 */
export function readSlotIdentity(ctx: WindowContext, address: SlotAddress): SlotObservation {
  return readItemIdentity(readRawSlot(ctx, address), ctx.registry);
}

export interface WindowObservation {
  scopeKey: string;
  address: string;
  item: SlotObservation;
}

function invAddress(slot: number): SlotAddress {
  return { scope: 'inv', index: slot, raw: `inv:${slot}` };
}

function containerAddress(slot: number): SlotAddress {
  return { scope: 'container', index: slot, raw: `container:${slot}` };
}

/** 熔炉逻辑槽地址构造（primitives 的烧炼/清理/读取共用同一个真源）。 */
export function furnaceAddress(name: FurnaceSlotName): SlotAddress {
  return { scope: 'furnace', index: name, raw: `furnace:${name}` };
}

/**
 * 读出该窗口全部可引用地址的当前观察：player 覆盖 inv:5–45；
 * container 覆盖 container:0..count-1 与 inv:9–44；furnace 覆盖三个逻辑槽与 inv:9–44。
 * inv 地址记到 INV_SCOPE_KEY，容器/熔炉地址记到窗口键；空槽写 null（观察到是空槽）。
 */
export function readWindowObservations(ctx: WindowContext): WindowObservation[] {
  const entries: WindowObservation[] = [];
  const observe = (address: SlotAddress): void => {
    entries.push({
      scopeKey: address.scope === 'inv' ? INV_SCOPE_KEY : ctx.scopeKey,
      address: formatSlotAddress(address),
      item: readSlotIdentity(ctx, address),
    });
  };
  if (ctx.kind === 'player') {
    for (let slot = INV_SLOT_MIN; slot <= INV_SLOT_MAX; slot++) observe(invAddress(slot));
    return entries;
  }
  if (ctx.kind === 'container') {
    for (let slot = 0; slot < ctx.containerCount; slot++) observe(containerAddress(slot));
  } else {
    for (const name of Object.keys(FURNACE_SLOT_INDEX) as FurnaceSlotName[]) observe(furnaceAddress(name));
  }
  for (let slot = WINDOW_INV_SLOT_MIN; slot <= WINDOW_INV_SLOT_MAX; slot++) observe(invAddress(slot));
  return entries;
}

/** 把窗口的全部观察写入观察库（清点/操作成功后刷新"模型最近被告知的内容"）。 */
export function recordWindowObservations(store: ObservationStore, ctx: WindowContext): void {
  for (const observation of readWindowObservations(ctx)) {
    store.record(observation.scopeKey, observation.address, observation.item);
  }
}

/** 从 bot.inventory.slots 读 inv:5–45 写入 inv 作用域；缺失槽写 null（观察到是空槽）。 */
export function recordPlayerObservations(bot: any, store: ObservationStore): void {
  const slots: unknown[] = Array.isArray(bot?.inventory?.slots) ? bot.inventory.slots : [];
  for (let slot = INV_SLOT_MIN; slot <= INV_SLOT_MAX; slot++) {
    const address = invAddress(slot);
    store.record(INV_SCOPE_KEY, formatSlotAddress(address), readItemIdentity(slots[slot] ?? null, bot?.registry));
  }
}

/**
 * 回读轮询：反复比对两个槽的当前身份与期望，直到一致、超时或取消。
 * 服务端同步是异步的——点击完成后槽位可能晚一点才更新；必须回读确认，
 * 超时如实报告两槽现在的内容，不报成功。
 */
async function pollReadback(
  ctx: WindowContext,
  a: SlotAddress,
  expectedA: SlotObservation,
  b: SlotAddress,
  expectedB: SlotObservation,
  timeoutMs: number,
  signal: AbortSignal,
  label: '移动' | '交换',
): Promise<{ ok: true; aAfter: SlotObservation; bAfter: SlotObservation } | { ok: false; message: string }> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const aAfter = readSlotIdentity(ctx, a);
    const bAfter = readSlotIdentity(ctx, b);
    if (sameItemIdentity(aAfter, expectedA) && sameItemIdentity(bAfter, expectedB)) {
      return { ok: true, aAfter, bAfter };
    }
    if (signal.aborted) {
      return { ok: false, message: `${label}被取消，回读未确认；请重新观察槽位后再操作。` };
    }
    if (Date.now() >= deadline) {
      return {
        ok: false,
        message: `${label}后回读不符：${a.raw} 现在是 ${describeSlotItem(aAfter)}，${b.raw} 现在是 ${describeSlotItem(bAfter)}。`,
      };
    }
    await sleepUntil(signal, READBACK_POLL_MS);
  }
}

/**
 * 在窗口里移动：源槽取原始物品的 type/metadata/nbt 交给 bot.transfer 精确搬运，
 * 随后轮询回读，直到两槽与期望身份一致；超时/取消如实报告，不自动重试、不找别的槽。
 * count 的合法性（正整数、不超源/目标）由调用方的 planMove 在执行前校验。
 * 已取消：绝不发起 transfer；进行中的取消如实报告"状态未确认"——已发出的点击仍可能落地。
 */
export async function moveInWindow(
  bot: any,
  ctx: WindowContext,
  from: SlotAddress,
  to: SlotAddress,
  count: number,
  expectedFrom: SlotObservation,
  expectedTo: SlotObservation,
  context: ActionContext,
  readbackTimeoutMs?: number,
): Promise<
  { ok: true; moved: number; fromAfter: SlotObservation; toAfter: SlotObservation } | { ok: false; message: string }
> {
  for (const address of [from, to]) {
    const rejection = contextAddressRejection(ctx, address);
    if (rejection != null) return { ok: false, message: rejection };
  }
  if (context.signal.aborted) {
    return { ok: false, message: `移动 ${from.raw} → ${to.raw} 被取消，未做任何修改。` };
  }
  const source = readRawSlot(ctx, from);
  if (source == null) return { ok: false, message: `源槽 ${from.raw} 是空的，无法移动。` };
  const fromIdx = slotIndexInWindow(ctx, from);
  const toIdx = slotIndexInWindow(ctx, to);
  try {
    await withAbort(
      bot.transfer({
        window: ctx.window,
        itemType: source.type,
        metadata: source.metadata,
        nbt: source.nbt,
        count,
        sourceStart: fromIdx,
        sourceEnd: fromIdx + 1,
        destStart: toIdx,
        destEnd: toIdx + 1,
      }),
      context.signal,
    );
  } catch (error) {
    return {
      ok: false,
      message: context.signal.aborted
        ? `移动 ${from.raw} → ${to.raw} 被取消，槽位状态未确认；请重新观察后再操作。`
        : `移动 ${from.raw} → ${to.raw} 失败：${errorText(error)}。`,
    };
  }
  const poll = await pollReadback(
    ctx,
    from,
    expectedFrom,
    to,
    expectedTo,
    readbackTimeoutMs ?? READBACK_TIMEOUT_MS,
    context.signal,
    '移动',
  );
  if (!poll.ok) return poll;
  return { ok: true, moved: count, fromAfter: poll.aAfter, toAfter: poll.bAfter };
}

/**
 * 在窗口里交换两格整叠内容：bot.moveSlotItem 交换窗口槽位，随后轮询回读，
 * 直到两槽与期望身份一致；超时/取消如实报告，不自动重试、不找别的槽。
 * 期望值由调用方按"交换后 a 得到 b 的原内容、b 得到 a 的原内容"给出。
 * moveSlotItem 拒绝（事务超时/服务器拒绝）如实报告失败；已取消：绝不发起交换，
 * 进行中的取消如实报告"状态未确认"——已发出的点击仍可能落地。
 */
export async function swapInWindow(
  bot: any,
  ctx: WindowContext,
  a: SlotAddress,
  b: SlotAddress,
  expectedA: SlotObservation,
  expectedB: SlotObservation,
  context: ActionContext,
  readbackTimeoutMs?: number,
): Promise<{ ok: true; aAfter: SlotObservation; bAfter: SlotObservation } | { ok: false; message: string }> {
  for (const address of [a, b]) {
    const rejection = contextAddressRejection(ctx, address);
    if (rejection != null) return { ok: false, message: rejection };
  }
  if (context.signal.aborted) {
    return { ok: false, message: `交换 ${a.raw} ↔ ${b.raw} 被取消，未做任何修改。` };
  }
  try {
    await withAbort(bot.moveSlotItem(slotIndexInWindow(ctx, a), slotIndexInWindow(ctx, b)), context.signal);
  } catch (error) {
    return {
      ok: false,
      message: context.signal.aborted
        ? `交换 ${a.raw} ↔ ${b.raw} 被取消，槽位状态未确认；请重新观察后再操作。`
        : `交换 ${a.raw} ↔ ${b.raw} 失败：${errorText(error)}。`,
    };
  }
  return pollReadback(
    ctx,
    a,
    expectedA,
    b,
    expectedB,
    readbackTimeoutMs ?? READBACK_TIMEOUT_MS,
    context.signal,
    '交换',
  );
}
