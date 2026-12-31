/**
 * portal 单测用假 bot：内存方块世界、46 槽玩家背包（含光标点击状态机）、可控动作钩子与虚拟游戏刻。
 *
 * 按真实 mineflayer 1.21.4 的语义模拟 portal.ts 用到的路径：
 * - 背包切换走 setQuickBarSlot + clickWindow 的拿取/放下/交换/光标状态；
 * - 放置走 _placeBlockWithOptions/_genericPlace（forceLook:'ignore' 时不再自行 lookAt）；
 * - activateBlock(block, direction, cursorPos) 根据参考方块 + 面方向算出目标格，
 *   只有目标格是空气/可替换、参考块是 obsidian、主手真是打火石时才会生成火/portal；
 * - activateItem 记录发包，由测试钩子模拟倒岩浆/倒水/舀水或静默拒绝；
 * - 寻路走 vendored baritone 假装置（复用 navigator_fake 的 Settings/进程/事件）：
 *   默认 goto 立即把 bot 移到目标中心并触发 AT_GOAL；测试可用 hooks.goto 模拟失败/挂起/记录目标；
 * - 动作钩子可把状态变化延后若干游戏刻、抛错、挂起 Promise，用来验证状态驱动等待与取消语义。
 *
 * 每个动作发出的包都记入 bot.packets，便于断言“取消后不再发新包/不产生状态”。
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { PathEvent } from 'baritone-mf';
import { FRAME_CELLS, OPENING_CELLS } from '../src/body/portal.ts';
import { createFakeNavigatorFixture } from './navigator_fake.ts';

export interface FakePos {
  x: number;
  y: number;
  z: number;
  offset(dx: number, dy: number, dz: number): FakePos;
}

export function fakePos(x: number, y: number, z: number): FakePos {
  return {
    x,
    y,
    z,
    offset(dx: number, dy: number, dz: number) {
      return fakePos(x + dx, y + dy, z + dz);
    },
  };
}

interface FakeBlock {
  name: string;
  metadata: number;
  boundingBox: string;
  position: FakePos;
}

export interface FakeItem {
  name: string;
  count: number;
  slot: number;
  metadata?: number;
  [key: string]: unknown;
}

export interface FakePortalHooks {
  clickWindow?: (slot: number, button: number, mode: number, bot: any, apply: () => Promise<void>) => any;
  dig?: (block: any, bot: any, apply: () => Promise<void>) => any;
  placeBlock?: (
    ref: any,
    face: any,
    bot: any,
    dest: { x: number; y: number; z: number },
    apply: () => Promise<void>,
  ) => any;
  activateBlock?: (block: any, direction: any, cursor: any, bot: any, apply: () => Promise<void>) => any;
  activateItem?: (offhand: boolean, bot: any) => void;
  lookAt?: (point: any, bot: any, apply: () => void) => any;
  goto?: (goal: any, bot: any, apply: () => void) => any;
  waitForTicks?: (ticks: number, bot: any) => any;
  setControlState?: (state: string, on: boolean, bot: any, apply: () => void) => void;
  canSeeBlock?: (block: any, bot: any) => boolean;
}

const SOLID_BLOCKS = new Set([
  'stone',
  'dirt',
  'cobblestone',
  'obsidian',
  'cobbled_deepslate',
  'deepslate',
  'netherrack',
  'bedrock',
]);

const AIR_BLOCKS = new Set(['air', 'cave_air', 'void_air']);
const REPLACEABLE_BLOCKS = new Set([
  ...AIR_BLOCKS,
  'short_grass',
  'tall_grass',
  'fern',
  'large_fern',
  'snow',
  'vine',
  'torch',
  'wall_torch',
  'redstone_torch',
  'dead_bush',
  'seagrass',
  'fire',
]);

export interface PortalBotOptions {
  dimension?: string;
  position?: { x: number; y: number; z: number };
  groundY?: number;
  onGround?: boolean;
  items?: Array<{ name: string; count?: number; slot?: number; metadata?: number }>;
}

export function createPortalBot(options: PortalBotOptions = {}): any {
  const bot: any = {};
  const groundY = options.groundY ?? 63;
  const initialPos = options.position ?? { x: 0.5, y: 64, z: 0.5 };
  const world = new Map<string, FakeBlock | null>();
  const unreadable = new Set<string>();
  const tasks: Array<{ due: number; fn: () => void }> = [];
  const hooks: FakePortalHooks = {};

  const keyOf = (x: number, y: number, z: number): string => `${x},${y},${z}`;
  const makeBlock = (name: string, x: number, y: number, z: number, metadata = 0): FakeBlock => ({
    name,
    metadata,
    boundingBox: SOLID_BLOCKS.has(name) ? 'block' : 'empty',
    position: fakePos(x, y, z),
  });

  function blockAt(position: any): any {
    if (position == null) return null;
    const x = Math.floor(Number(position.x));
    const y = Math.floor(Number(position.y));
    const z = Math.floor(Number(position.z));
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
    const key = keyOf(x, y, z);
    if (unreadable.has(key)) return null;
    if (world.has(key)) return world.get(key);
    return makeBlock(y <= groundY ? 'stone' : 'air', x, y, z);
  }

  function setBlock(x: number, y: number, z: number, name: string, metadata = 0): void {
    const key = keyOf(x, y, z);
    unreadable.delete(key);
    if (name === (y <= groundY ? 'stone' : 'air') && metadata === 0) {
      world.delete(key);
      return;
    }
    world.set(key, makeBlock(name, x, y, z, metadata));
  }

  const slots: Array<FakeItem | null> = new Array(46).fill(null);
  for (let i = 0; i < (options.items ?? []).length; i += 1) {
    const spec = options.items![i];
    const slot = spec.slot ?? 10 + i;
    slots[slot] = {
      name: spec.name,
      count: spec.count ?? 1,
      slot,
      metadata: spec.metadata ?? 0,
    };
  }
  const syncSlots = (): void => {
    for (let i = 0; i < slots.length; i += 1) {
      if (slots[i] != null) slots[i]!.slot = i;
    }
  };
  syncSlots();

  const cursor: { item: FakeItem | null } = { item: null };
  const defaultLookAt = (point: any): void => {
    bot.lastLook = { x: Number(point?.x), y: Number(point?.y), z: Number(point?.z) };
  };

  bot.game = { dimension: options.dimension ?? 'minecraft:overworld', minY: -64 };
  bot.health = 20;
  bot.entity = {
    position: fakePos(initialPos.x, initialPos.y, initialPos.z),
    velocity: { x: 0, y: 0, z: 0 },
    onGround: options.onGround ?? true,
    eyeHeight: 1.62,
    width: 0.6,
  };
  bot.quickBarSlot = 0;
  Object.defineProperty(bot, 'heldItem', {
    get: () => slots[36 + bot.quickBarSlot] ?? null,
    configurable: true,
  });
  bot.inventory = {
    slots,
    items: () => slots.slice(5, 46).filter((item) => item != null),
    get selectedItem() {
      return cursor.item;
    },
    set selectedItem(item: FakeItem | null) {
      cursor.item = item;
    },
  };
  bot.world = world;
  bot.unreadable = unreadable;
  bot.slots = slots;
  bot.hooks = hooks;
  bot.blockAt = blockAt;
  bot.setBlock = setBlock;
  bot.canSeeBlock = (block: any): boolean => {
    if (hooks.canSeeBlock) return hooks.canSeeBlock(block, bot);
    return block != null && blockAt(block.position) != null;
  };
  bot.tick = 0;
  bot.waitCalls = 0;
  bot.placeCalls = 0;
  bot.digCalls = 0;
  bot.activateBlockCalls = 0;
  bot.activateItemCalls = [] as boolean[];
  bot.clickCalls = 0;
  bot.clickPackets = [] as Array<{ slot: number; button: number; mode: number }>;
  bot.quickBarSlotCalls = [] as number[];
  bot.lookCalls = 0;
  bot.navStopCalls = 0;
  bot.navGoals = [] as any[];
  bot.stopDigCalls = 0;
  bot.clearControlCalls = 0;
  bot.deactivateCalls = 0;
  bot.usingHeldItem = false;
  bot.packets = [] as Array<Record<string, unknown>>;
  bot.placed = [] as Array<{ x: number; y: number; z: number; name: string }>;
  bot.dug = [] as Array<{ x: number; y: number; z: number }>;
  bot.controls = { forward: false, jump: false };
  bot.lastLook = null;
  bot.afterTicks = (delay: number, fn: () => void): void => {
    if (!Number.isFinite(delay) || delay <= 0) {
      fn();
      return;
    }
    tasks.push({ due: bot.tick + Math.floor(delay), fn });
  };
  bot.waitForTicks = async (ticks: number): Promise<void> => {
    bot.waitCalls += 1;
    if (bot.waitCalls > 20000) throw new Error('fake waitForTicks 调用过多（疑似无限轮询）');
    const n = Number(ticks);
    if (!Number.isFinite(n) || n <= 0) throw new Error(`fake waitForTicks 收到非法游戏刻 ${String(ticks)}`);
    bot.tick += n;
    if (hooks.waitForTicks) await hooks.waitForTicks(n, bot);
    for (;;) {
      let next = -1;
      for (let i = 0; i < tasks.length; i += 1) {
        if (tasks[i].due <= bot.tick && (next < 0 || tasks[i].due < tasks[next].due)) next = i;
      }
      if (next < 0) break;
      const [task] = tasks.splice(next, 1);
      task.fn();
    }
  };
  bot.lookAt = async (point: any): Promise<void> => {
    bot.lookCalls += 1;
    if (hooks.lookAt) await hooks.lookAt(point, bot, () => defaultLookAt(point));
    else defaultLookAt(point);
  };
  bot.setQuickBarSlot = (slot: number): void => {
    if (!Number.isInteger(slot) || slot < 0 || slot >= 9) {
      throw new Error(`fake setQuickBarSlot 收到非法槽位 ${String(slot)}`);
    }
    bot.quickBarSlotCalls.push(slot);
    if (bot.quickBarSlot === slot) return;
    bot.quickBarSlot = slot;
    bot.packets.push({ name: 'held_item_slot', slot });
  };

  const basicClick = (slot: number, button: number): void => {
    if (button !== 0) throw new Error(`fake clickWindow 仅支持左键，收到 button=${button}`);
    if (slot === -999) {
      cursor.item = null;
      return;
    }
    if (!Number.isInteger(slot) || slot < 0 || slot >= slots.length) {
      throw new Error(`fake clickWindow 槽位非法：${String(slot)}`);
    }
    const slotItem = slots[slot];
    if (cursor.item == null) {
      if (slotItem == null) return;
      cursor.item = slotItem;
      slots[slot] = null;
    } else if (slotItem == null) {
      slots[slot] = cursor.item;
      cursor.item = null;
    } else if (
      slotItem.name === cursor.item.name &&
      Number(slotItem.metadata ?? 0) === Number(cursor.item.metadata ?? 0)
    ) {
      slotItem.count = Number(slotItem.count ?? 1) + Number(cursor.item.count ?? 1);
      cursor.item = null;
    } else {
      slots[slot] = cursor.item;
      cursor.item = slotItem;
    }
    syncSlots();
  };
  bot.clickWindow = async (slot: number, button = 0, mode = 0): Promise<void> => {
    if (mode !== 0) throw new Error(`fake clickWindow 不支持 mode=${mode}`);
    bot.clickCalls += 1;
    bot.clickPackets.push({ slot, button, mode });
    bot.packets.push({ name: 'window_click', slot, button, mode });
    const apply = async (): Promise<void> => {
      basicClick(slot, button);
    };
    if (hooks.clickWindow) await hooks.clickWindow(slot, button, mode, bot, apply);
    else await apply();
  };

  bot.dig = async (block: any): Promise<void> => {
    bot.digCalls += 1;
    const position = block?.position;
    bot.packets.push({ name: 'block_dig', status: 0, location: position });
    const apply = async (): Promise<void> => {
      const x = Math.floor(Number(position?.x));
      const y = Math.floor(Number(position?.y));
      const z = Math.floor(Number(position?.z));
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        throw new Error('fake dig：方块没有有效坐标');
      }
      setBlock(x, y, z, 'air');
      bot.dug.push({ x, y, z });
    };
    if (hooks.dig) await hooks.dig(block, bot, apply);
    else await apply();
  };

  const genericPlace = async (ref: any, face: any, options: any = {}): Promise<any> => {
    bot.placeCalls += 1;
    if (options.offhand) {
      if (slots[45] == null) throw new Error('must be holding an item in the off-hand to place');
    } else if (bot.heldItem == null) {
      throw new Error('must be holding an item to place');
    }
    const rx = Number(ref?.position?.x);
    const ry = Number(ref?.position?.y);
    const rz = Number(ref?.position?.z);
    const fx = Number(face?.x);
    const fy = Number(face?.y);
    const fz = Number(face?.z);
    const dest = { x: Math.floor(rx + fx), y: Math.floor(ry + fy), z: Math.floor(rz + fz) };
    bot.packets.push({
      name: 'block_place',
      location: { x: Math.floor(rx), y: Math.floor(ry), z: Math.floor(rz) },
      direction: { x: fx, y: fy, z: fz },
      forceLook: options.forceLook,
    });
    const apply = async (): Promise<void> => {
      const held = bot.heldItem;
      if (held == null) throw new Error('没有手持方块，无法放置');
      setBlock(dest.x, dest.y, dest.z, String(held.name), Number(held.metadata ?? 0));
      const count = Number(held.count ?? 1) - 1;
      held.count = count;
      if (count <= 0) {
        const slotIndex = 36 + bot.quickBarSlot;
        if (slots[slotIndex] === held) slots[slotIndex] = null;
        syncSlots();
      }
      bot.placed.push({ ...dest, name: String(held.name) });
    };
    if (hooks.placeBlock) await hooks.placeBlock(ref, face, bot, dest, apply);
    else await apply();
    return ref?.position;
  };
  bot._genericPlace = genericPlace;
  bot._placeBlockWithOptions = async (ref: any, face: any, options: any = {}): Promise<void> => {
    await genericPlace(ref, face, options);
  };
  bot.placeBlock = async (ref: any, face: any): Promise<void> => {
    await bot._placeBlockWithOptions(ref, face, { swingArm: 'right' });
  };

  bot.activateItem = (offhand = false): void => {
    bot.activateItemCalls.push(Boolean(offhand));
    const item = offhand ? slots[45] : bot.heldItem;
    if (item == null) return;
    bot.packets.push({ name: 'use_item', hand: offhand ? 1 : 0 });
    bot.usingHeldItem = true;
    if (hooks.activateItem) hooks.activateItem(Boolean(offhand), bot);
  };
  bot.deactivateItem = (): void => {
    bot.deactivateCalls += 1;
    bot.usingHeldItem = false;
  };

  const unitDirection = (direction: any): { x: number; y: number; z: number } => {
    const x = Number(direction?.x ?? 0);
    const y = Number(direction?.y ?? 0);
    const z = Number(direction?.z ?? 0);
    const parts = [x, y, z];
    const nonZero = parts.filter((v) => v !== 0);
    if (nonZero.length !== 1 || Math.abs(nonZero[0]) !== 1) {
      throw new Error(`fake activateBlock 方向必须是单位轴向量：(${x},${y},${z})`);
    }
    return { x, y, z };
  };
  const faceCenter = (dir: { x: number; y: number; z: number }): { x: number; y: number; z: number } => ({
    x: 0.5 + dir.x * 0.5,
    y: 0.5 + dir.y * 0.5,
    z: 0.5 + dir.z * 0.5,
  });

  const looksLikeOpenedPortalAround = (target: { x: number; y: number; z: number }): boolean => {
    const cellOf = (
      origin: { x: number; y: number; z: number },
      axis: 'x' | 'z',
      dx: number,
      dy: number,
    ): { x: number; y: number; z: number } => ({
      x: origin.x + (axis === 'x' ? dx : 0),
      y: origin.y + dy,
      z: origin.z + (axis === 'x' ? 0 : dx),
    });
    for (const axis of ['x', 'z'] as const) {
      for (const [ox, oy] of OPENING_CELLS) {
        const origin =
          axis === 'x'
            ? { x: target.x - ox, y: target.y - oy, z: target.z }
            : { x: target.x, y: target.y - oy, z: target.z - ox };
        let ok = true;
        for (const [fx, fy] of FRAME_CELLS) {
          const cell = cellOf(origin, axis, fx, fy);
          const block = blockAt(cell);
          if (block == null || block.name !== 'obsidian') {
            ok = false;
            break;
          }
        }
        if (!ok) continue;
        for (const [cx, cy] of OPENING_CELLS) {
          const cell = cellOf(origin, axis, cx, cy);
          const block = blockAt(cell);
          if (block == null || (!AIR_BLOCKS.has(block.name) && block.name !== 'fire')) {
            ok = false;
            break;
          }
        }
        if (ok) return true;
      }
    }
    return false;
  };

  const defaultFlintUse = (block: any, dir: { x: number; y: number; z: number }): void => {
    const refPos = {
      x: Math.floor(Number(block?.position?.x)),
      y: Math.floor(Number(block?.position?.y)),
      z: Math.floor(Number(block?.position?.z)),
    };
    if (!Number.isFinite(refPos.x) || !Number.isFinite(refPos.y) || !Number.isFinite(refPos.z)) return;
    const refNow = blockAt(refPos);
    if (refNow == null || refNow.name !== 'obsidian') return;
    const held = bot.heldItem;
    if (held?.name !== 'flint_and_steel') return;
    const target = { x: refPos.x + dir.x, y: refPos.y + dir.y, z: refPos.z + dir.z };
    const targetBlock = blockAt(target);
    if (targetBlock == null || !REPLACEABLE_BLOCKS.has(targetBlock.name)) return;
    if (looksLikeOpenedPortalAround(target)) {
      // 找到目标格所属的 4×5 门框：开口全部替换成 portal。重新按同一 origin 计算。
      for (const axis of ['x', 'z'] as const) {
        for (const [ox, oy] of OPENING_CELLS) {
          const origin =
            axis === 'x'
              ? { x: target.x - ox, y: target.y - oy, z: target.z }
              : { x: target.x, y: target.y - oy, z: target.z - ox };
          let ok = true;
          for (const [fx, fy] of FRAME_CELLS) {
            const cell = {
              x: origin.x + (axis === 'x' ? fx : 0),
              y: origin.y + fy,
              z: origin.z + (axis === 'x' ? 0 : fx),
            };
            const b = blockAt(cell);
            if (b == null || b.name !== 'obsidian') {
              ok = false;
              break;
            }
          }
          if (!ok) continue;
          for (const [cx, cy] of OPENING_CELLS) {
            const cell = {
              x: origin.x + (axis === 'x' ? cx : 0),
              y: origin.y + cy,
              z: origin.z + (axis === 'x' ? 0 : cx),
            };
            setBlock(cell.x, cell.y, cell.z, 'nether_portal');
          }
          return;
        }
      }
      return;
    }
    setBlock(target.x, target.y, target.z, 'fire');
  };

  bot.activateBlock = async (block: any, direction: any, cursorPos: any): Promise<void> => {
    const dir = unitDirection(direction);
    const cursor = cursorPos == null ? faceCenter(dir) : cursorPos;
    const expected = faceCenter(dir);
    for (const axis of ['x', 'y', 'z'] as const) {
      const actual = Number(cursor?.[axis]);
      if (!Number.isFinite(actual) || Math.abs(actual - expected[axis]) > 1e-6) {
        throw new Error(
          `fake activateBlock 光标不在被点面中心：期望 (${expected.x},${expected.y},${expected.z})，收到 (${cursor?.x},${cursor?.y},${cursor?.z})`,
        );
      }
    }
    bot.activateBlockCalls += 1;
    bot.packets.push({
      name: 'block_place',
      location: {
        x: Math.floor(Number(block?.position?.x)),
        y: Math.floor(Number(block?.position?.y)),
        z: Math.floor(Number(block?.position?.z)),
      },
      direction: dir,
      cursor: { x: cursor.x, y: cursor.y, z: cursor.z },
    });
    const apply = async (): Promise<void> => {
      defaultFlintUse(block, dir);
    };
    if (hooks.activateBlock) await hooks.activateBlock(block, dir, cursor, bot, apply);
    else await apply();
  };

  bot.stopDigging = (): void => {
    bot.stopDigCalls += 1;
  };
  bot.setControlState = (state: string, on: boolean): void => {
    const apply = (): void => {
      if (state === 'forward' || state === 'jump') bot.controls[state] = Boolean(on);
    };
    if (hooks.setControlState) hooks.setControlState(state, on, bot, apply);
    else apply();
  };
  bot.getControlState = (state: string): boolean => bot.controls[state] === true;
  bot.clearControlStates = (): void => {
    bot.clearControlCalls += 1;
    bot.controls.forward = false;
    bot.controls.jump = false;
  };

  const fixture = createFakeNavigatorFixture({ position: initialPos, health: bot.health });
  const baritone = fixture.baritone;
  // navigator 用 baritone 的 playerFeet 判断是否到达；这里是 portal 自己的假 bot，
  // 所以玩家上下文必须读 portal bot 的位置，而不是 fixture 自带 bot。
  baritone.getPlayerContext = () => ({
    playerFeet() {
      const pos = bot.entity?.position;
      if (pos == null) return { x: Number.NaN, y: Number.NaN, z: Number.NaN };
      return {
        x: Math.floor(Number(pos.x)),
        y: Math.floor(Number(pos.y) + 0.1251),
        z: Math.floor(Number(pos.z)),
      };
    },
    world: () => ({
      getState: () => ({ isAir: () => true, getShapes: () => [] }),
      clip: () => ({ getType: () => 'MISS' }),
    }),
  });
  const originalForceCancel = fixture.pathingBehavior.forceCancel;
  fixture.pathingBehavior.forceCancel = (): void => {
    bot.navStopCalls += 1;
    originalForceCancel.call(fixture.pathingBehavior);
  };
  const goalJson = (goal: any): { x: number; y: number; z: number } | null => {
    const raw = typeof goal?.toJSON === 'function' ? goal.toJSON() : goal;
    const x = Number(raw?.x);
    const y = Number(raw?.y);
    const z = Number(raw?.z);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
    return { x, y, z };
  };
  const customGoalProcess = fixture.customGoalProcess;
  customGoalProcess.setGoalAndPath = (goal: any): void => {
    customGoalProcess.setGoalAndPathCalls.push(goal);
    if (goal == null) {
      customGoalProcess.onLostControl();
      return;
    }
    customGoalProcess.goal = goal;
    customGoalProcess.active = true;
    fixture.pathingBehavior.goal = goal;
    bot.navGoals.push(goal);
    let settled = false;
    const arrive = (): void => {
      if (settled) return;
      const pos = goalJson(goal);
      if (pos == null) {
        failNoPath();
        return;
      }
      settled = true;
      bot.entity.position = fakePos(pos.x + 0.5, pos.y, pos.z + 0.5);
      fixture.gameEventHandler.emitPathEvent(PathEvent.AT_GOAL);
    };
    const failNoPath = (): void => {
      if (settled) return;
      settled = true;
      fixture.pathingBehavior.lastFailureReason = 'exhausted';
      fixture.pathingBehavior.calcFailed = true;
      fixture.pathingBehavior.goal = null;
      customGoalProcess.onLostControl();
      fixture.gameEventHandler.emitPathEvent(PathEvent.CALC_FAILED);
    };
    // 延迟到微任务再跑钩子/到达，保证 navigator.goto 已挂上 signal 监听（abort 测试）。
    queueMicrotask(() => {
      if (settled) return;
      if (typeof hooks.goto !== 'function') {
        arrive();
        return;
      }
      let result: any;
      try {
        result = hooks.goto(goal, bot, arrive);
      } catch {
        failNoPath();
        return;
      }
      if (result != null && typeof result.then === 'function') {
        Promise.resolve(result).then(
          () => {
            if (!settled) arrive();
          },
          () => failNoPath(),
        );
      } else if (!settled) {
        arrive();
      }
    });
  };

  bot.baritone = baritone;
  bot.fixture = fixture;
  return bot;
}
