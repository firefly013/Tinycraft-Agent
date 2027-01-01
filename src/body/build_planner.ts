/**
 * 建造规划器：蓝图方块 + 世界现状 → 有序的放置步骤。
 *
 * 纯函数：不碰 mineflayer、不碰文件、不发命令。执行器只负责照着步骤做，
 * 所以“放哪、靠哪一面、要不要先挖、缺什么材料”这些判断都能离线测试。
 *
 * 排序：从下往上。同一层按 z、x 排——先有地基，再有墙，最后才是屋顶。
 */
import type { EmitBlock } from './mcbuild.ts';
import { resolvePlaceItem, stateName } from './place_items.ts';

export interface WorldCell {
  /** 方块状态串，形如 `minecraft:oak_stairs[facing=east]`。 */
  state: string;
  solid: boolean;
}

export interface WorldView {
  /** null = 这个坐标还没加载，规划器不猜。 */
  at(x: number, y: number, z: number): WorldCell | null;
}

export interface PlacementStep {
  x: number;
  y: number;
  z: number;
  /** 蓝图声明的原始状态（可只含部分属性）。 */
  state: string;
  item: string;
  /** 目标位置现有方块不同，要先挖掉。 */
  clear: boolean;
  /** 依附的实心邻格——执行器要走到能点到这一面的位置。 */
  face: { x: number; y: number; z: number };
}

export interface SkippedBlock {
  x: number;
  y: number;
  z: number;
  state: string;
  reason: string;
}

export interface MissingItem {
  item: string;
  need: number;
  have: number;
}

export interface BuildPlan {
  steps: PlacementStep[];
  skipped: SkippedBlock[];
  missing: MissingItem[];
  counts: {
    /** 蓝图里的方块数。 */
    planned: number;
    /** 需要放的（不含已经对的）。 */
    toPlace: number;
    /** 需要先挖的。 */
    toDig: number;
    /** 已经符合、跳过不做的。 */
    satisfied: number;
    skipped: number;
    missing: number;
  };
}

export interface BuildPlanOptions {
  world: WorldView;
  /** 背包：物品 id → 数量。 */
  inventory: Record<string, number>;
  /** 目标 MC 版本（用于查 minecraft-data 求放置物品）。 */
  mcVersion: string;
  /** 目标位置这个方块能不能挖；默认非空气、非液体都能挖。 */
  diggable?: (cell: WorldCell) => boolean;
}

const AIR = new Set(['minecraft:air', 'air', 'minecraft:cave_air', 'minecraft:void_air']);
const LIQUID = new Set([
  'minecraft:water',
  'water',
  'minecraft:flowing_water',
  'flowing_water',
  'minecraft:lava',
  'lava',
  'minecraft:flowing_lava',
  'flowing_lava',
]);

/** 状态串是不是空气（含 cave_air / void_air，带不带命名空间都认）。 */
export function isAirState(state: string): boolean {
  return AIR.has(state) || AIR.has(`minecraft:${state}`);
}

/** 把 `minecraft:oak_stairs[facing=east]` 拆成名字和属性表。 */
function parseState(state: string): { name: string; props: Record<string, string> } {
  const name = stateName(state);
  const open = state.indexOf('[');
  if (open < 0) return { name, props: {} };
  const props: Record<string, string> = {};
  const body = state.slice(open + 1, state.endsWith(']') ? -1 : undefined);
  for (const pair of body.split(',')) {
    const [key, value] = pair.split('=');
    if (key != null && value != null) props[key] = value;
  }
  return { name, props };
}

/**
 * 现有状态是否已经满足目标状态（按目标声明的属性子集比较）。
 *
 * 目标通常是蓝图声明的原始状态（可只含部分属性）：目标里写了的属性必须一致，
 * 没写的属性不比较——世界一侧 stateOf 带完整属性，游戏还会自动计算 shape 等
 * （如蓝图只写 facing=east，楼梯实际可能是 shape=outer_left）。若蓝图显式写了
 * shape=straight，则严格按显式 shape 比较。完整默认状态（fullState）只用于施工前
 * 快照判断现场是否会被修改，不用于“是否已满足”判断。
 */
export function satisfiesState(actual: string, target: string): boolean {
  const a = parseState(actual);
  const t = parseState(target);
  if (a.name !== t.name) return false;
  return Object.entries(t.props).every(([key, value]) => a.props[key] === value);
}

const NEIGHBORS: readonly { x: number; y: number; z: number }[] = [
  { x: 0, y: -1, z: 0 },
  { x: 0, y: 0, z: -1 },
  { x: 0, y: 0, z: 1 },
  { x: -1, y: 0, z: 0 },
  { x: 1, y: 0, z: 0 },
  { x: 0, y: 1, z: 0 },
];

/** 默认可挖规则：空气、非液体、非基岩。 */
function defaultDiggable(cell: WorldCell): boolean {
  if (isAirState(cell.state)) return true;
  if (LIQUID.has(cell.state)) return false;
  return !cell.state.includes('bedrock');
}

/** 蓝图方块 → 建造计划。`blocks` 来自 `mc-build emit` 的方块清单（世界坐标）。 */
export function planBuild(blocks: readonly EmitBlock[], options: BuildPlanOptions): BuildPlan {
  const diggable = options.diggable ?? defaultDiggable;
  const required = new Map<string, number>();
  const steps: PlacementStep[] = [];
  const skipped: SkippedBlock[] = [];
  let satisfied = 0;
  let toDig = 0;

  const ordered = [...blocks].sort((a, b) => a.y - b.y || a.z - b.z || a.x - b.x);

  for (const block of ordered) {
    // 方块实体数据（如告示牌文字）无法靠逐块放置保留：先于世界现状判断，既不误报已满足，也不放空壳。
    if (block.entity != null) {
      skipped.push({
        x: block.x,
        y: block.y,
        z: block.z,
        state: block.state,
        reason: '该方块含方块实体数据，逐块模式无法保留',
      });
      continue;
    }
    const current = options.world.at(block.x, block.y, block.z);
    if (current == null) {
      skipped.push({ x: block.x, y: block.y, z: block.z, state: block.state, reason: '区块未加载' });
      continue;
    }
    // 只按蓝图声明的原始状态判断是否已满足；不用 fullState，避免自动属性（shape 等）误判为需重放。
    if (satisfiesState(current.state, block.state)) {
      satisfied += 1;
      continue;
    }
    if (!isAirState(current.state) && !diggable(current)) {
      skipped.push({
        x: block.x,
        y: block.y,
        z: block.z,
        state: block.state,
        reason: `现有方块不可挖：${current.state}`,
      });
      continue;
    }

    const resolved = resolvePlaceItem(block.state, options.mcVersion);
    if ('reason' in resolved) {
      skipped.push({ x: block.x, y: block.y, z: block.z, state: block.state, reason: resolved.reason });
      continue;
    }

    const faceIndex = NEIGHBORS.map((delta) =>
      options.world.at(block.x + delta.x, block.y + delta.y, block.z + delta.z),
    ).findIndex((cell) => cell != null && cell.solid);
    if (faceIndex < 0) {
      skipped.push({ x: block.x, y: block.y, z: block.z, state: block.state, reason: '没有可依附的实心面' });
      continue;
    }

    const item = resolved.item;
    required.set(item, (required.get(item) ?? 0) + 1);

    const clear = !isAirState(current.state);
    if (clear) toDig += 1;
    const delta = NEIGHBORS[faceIndex];
    steps.push({
      x: block.x,
      y: block.y,
      z: block.z,
      state: block.state,
      item,
      clear,
      face: { x: block.x + delta.x, y: block.y + delta.y, z: block.z + delta.z },
    });
  }

  const missing: MissingItem[] = [];
  for (const [item, need] of required) {
    const have = options.inventory[item] ?? 0;
    if (need > have) missing.push({ item, need, have });
  }

  return {
    steps,
    skipped,
    missing,
    counts: {
      planned: blocks.length,
      toPlace: steps.length,
      toDig,
      satisfied,
      skipped: skipped.length,
      missing: missing.reduce((sum, entry) => sum + (entry.need - entry.have), 0),
    },
  };
}
