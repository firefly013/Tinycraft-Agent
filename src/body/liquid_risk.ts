/**
 * 液体安全判定：唯一共享入口。
 *
 * 判定的是“这次动作之后，液体能不能流到机器人身体将占据/经过的格子上”：
 * 位置相关的判定必须发生在动作前一刻，按当时的真实方块读取；扫描/规划时刻
 * 的旧快照会漏放危险目标（collectBlock 旧缺陷的教训）。
 *
 * 语言/工作方式：
 * - 调用方算出动作后的身体位置集合（原地挖掘是脚/头；向下挖且会坠落时还包含
 *   整条坠落路径和落点），并给出本次会移除的方块；
 * - 模块从身体位置反向追踪液体来源：液体只能向下直落或水平扩散，所以反推时
 *   只允许“向上（逆向瀑布）”和“同层水平扩展”；每个水平扩散段受 maxHorizontal
 *   限制，向上一步后重置水平预算；
 * - 不再用“目标邻格”或固定 32 格小窗口这类近似——搜索直到没有新格或触达
 *   显式预算上限。
 *
 * 默认参数的事实与边界（保留既有完整判定语义，不缩小范围）：
 * - maxHorizontal = 7：水在平地的最大水平流动距离是 7 格；当前实现对水与岩浆
 *   统一用 7 格（岩浆实际最大水平流动是 3 格），对岩浆源在 4–7 格的情况会偏保守
 *   地拒绝（不会漏放）。是否按液体种类拆分水平上限留给用户裁决。
 * - maxUp = 24：反向最多向上追 24 格（高于此的落水不会被发现）。
 * - maxVisited 默认不限制：旧默认 1024 会在开阔平地耗尽（水平可达的每个地表格
 *   向上展开空气柱），把安全方块误判成 unknown 而拒绝。显式传入 maxVisited 仍
 *   生效，耗尽时返回 unknown（调用方按风险处理，不当成安全）。
 * - 单次调用内对方块读取做缓存（同一格只向 blockAt 读一次），并按方块对象的
 *   状态（液体种类/是否可通行）记忆，避免重复映射与重复读取。
 *
 * 判定只回答事实（液体种类、会到脚下还是头部），不替调用方决定跳过/中止。
 */
import { createRequire } from 'node:module';
import { liquidKind, type LiquidKind } from './hazards.ts';

const require = createRequire(import.meta.url);
const { Vec3 } = require('vec3') as { Vec3: new (x: number, y: number, z: number) => any };

export type LiquidRiskKind = 'water' | 'lava' | 'unknown';

export interface LiquidRisk {
  kind: LiquidRiskKind;
  where: '脚下' | '头部';
}

export interface BlockPos {
  x: number;
  y: number;
  z: number;
}

export interface LiquidBodyCell extends BlockPos {
  where: '脚下' | '头部';
}

export type LiquidBlockAt = (x: number, y: number, z: number) => unknown;

export interface LiquidLimits {
  /** 一次水平流动最多跨多少格；默认 7 格（水/岩浆当前共用，见头注释）。 */
  maxHorizontal?: number;
  /** 反向最多向上追多少格；默认 24 格，给更高处的落水留空间，同时避免向天空无限扩散。 */
  maxUp?: number;
  /** 最多处理的格子数；默认不限制（完整判定直到没有新格），显式传入才会截断并返回 unknown。 */
  maxVisited?: number;
}

export interface LiquidReachInput extends LiquidLimits {
  blockAt: LiquidBlockAt;
  /** 本次动作会移除（变为可通行）的方块位置。 */
  removed?: readonly BlockPos[];
  /** 动作后机器人会占据或经过的身体格。 */
  bodyCells: readonly LiquidBodyCell[];
  /** 动作前机器人已经占据的格；这些格里已有的液体不算“动作导致的新接触”。 */
  initialCells?: readonly BlockPos[];
}

const DEFAULT_LIMITS = {
  maxHorizontal: 7,
  maxUp: 24,
  maxVisited: Number.POSITIVE_INFINITY,
} as const;

/** removed 格统一按空气处理（共享单例，避免每格分配对象）。 */
const EMPTY_BLOCK = Object.freeze({ name: 'air', boundingBox: 'empty' });

// 方块形状编码（blockState === 1 时有效）：
// 0 实心非液体；1 可通行非液体；2/3 水（非空/空 boundingBox）；4/5 岩浆（非空/空）。
const SHAPE_SOLID = 0;
const SHAPE_EMPTY = 1;
const SHAPE_WATER_SOLID = 2;
const SHAPE_WATER_EMPTY = 3;
const SHAPE_LAVA_SOLID = 4;
const SHAPE_LAVA_EMPTY = 5;

// 水平候选探针缓存编码：0 未算；1 阻塞；2 水；3 岩浆；4 可水平通行（有支撑）。
const PROBE_BLOCKED = 1;
const PROBE_WATER = 2;
const PROBE_LAVA = 3;
const PROBE_OPEN = 4;

const FLAG_REMOVED = 1;
const FLAG_INITIAL = 2;
const FLAG_IGNORED = 4;

function shapeKind(code: number): 0 | 1 | 2 {
  if (code < 2) return 0;
  return code >= 4 ? 2 : 1;
}

function shapeEmpty(code: number): boolean {
  return code === SHAPE_EMPTY || code === SHAPE_WATER_EMPTY || code === SHAPE_LAVA_EMPTY;
}

function blockAtSafe(blockAt: LiquidBlockAt, x: number, y: number, z: number): any {
  try {
    return blockAt(x, y, z);
  } catch {
    return null;
  }
}

interface BlockShape {
  readonly kind: LiquidKind | null;
  readonly empty: boolean;
}

/** 液体种类的中文描述（守卫/回执文案共用）。 */
export function liquidRiskLabels(risk: LiquidRisk): { what: string; danger: string; target: string } {
  const what = risk.kind === 'lava' ? '岩浆' : risk.kind === 'water' ? '水' : '液体（区块未加载，无法确认）';
  const danger = risk.kind === 'lava' ? '会烧死' : risk.kind === 'water' ? '会被淹' : '可能被淹或烧死';
  const target = risk.where === '头部' ? '头上' : '脚下';
  return { what, danger, target };
}

/**
 * 从动作后的身体位置反向追踪可能流来的液体。
 *
 * 液体正向规则：向下直落；水平扩散（这里保守允许进入任意可通行格）。
 * 因此反向：可向上（逆向瀑布）与同层水平扩展；每段水平扩展受 maxHorizontal 限制，
 * 向上一步后重置（相当于正向的瀑布落地后重新获得水平扩散能力）。
 *
 * 性能：单次调用用相对基准坐标的本地网格（覆盖常规扩散范围）+ 稀疏溢出表存每格状态；
 * 同一格方块只向 blockAt 读一次，形状/探针/bestH/标记合并，避免多层 Map 与重复对象分配。
 */
export function liquidReachRisk(input: LiquidReachInput): LiquidRisk | null {
  const maxHorizontal = Math.max(0, Math.floor(input.maxHorizontal ?? DEFAULT_LIMITS.maxHorizontal));
  const maxUp = Math.max(0, Math.floor(input.maxUp ?? DEFAULT_LIMITS.maxUp));
  const maxVisited = input.maxVisited == null ? DEFAULT_LIMITS.maxVisited : Math.max(1, Math.floor(input.maxVisited));

  const bodyCells = input.bodyCells.map((cell) => ({
    x: Math.floor(cell.x),
    y: Math.floor(cell.y),
    z: Math.floor(cell.z),
    where: cell.where,
  }));
  const baseX = bodyCells.length > 0 ? bodyCells[0]!.x : 0;
  const baseZ = bodyCells.length > 0 ? bodyCells[0]!.z : 0;
  let minBodyY = bodyCells.length > 0 ? bodyCells[0]!.y : 0;
  let maxBodyY = minBodyY;
  for (const cell of bodyCells) {
    if (cell.y < minBodyY) minBodyY = cell.y;
    if (cell.y > maxBodyY) maxBodyY = cell.y;
  }
  const yLow = minBodyY - 1;
  const yLayers = maxBodyY + maxUp - yLow + 1;
  const MAX_GRID_CELLS = 131072;
  const gridUsable = yLayers > 0 && yLayers <= 8192;
  const radiusLimit = gridUsable ? Math.max(1, Math.floor(Math.sqrt(MAX_GRID_CELLS / yLayers)) - 1) : 0;
  const radius = gridUsable ? Math.max(1, Math.min(maxHorizontal + 2, radiusLimit)) : 0;
  const width = radius * 2 + 1;
  const gridCells = gridUsable ? width * width * yLayers : 0;

  let capacity = gridCells + 256;
  let blockState = new Uint8Array(capacity); // 0 未读；1 已读；2 null/读取失败
  let shapeCode = new Uint8Array(capacity);
  let probeCode = new Uint8Array(capacity);
  let flags = new Uint8Array(capacity);
  let bestH = new Float64Array(capacity); // 存 h + 1；0 = 未入队
  let nextSlot = gridCells;
  const overflow = new Map<string, number>();

  const growStorage = (): void => {
    const newCapacity = capacity * 2;
    const nextBlockState = new Uint8Array(newCapacity);
    nextBlockState.set(blockState);
    blockState = nextBlockState;
    const nextShape = new Uint8Array(newCapacity);
    nextShape.set(shapeCode);
    shapeCode = nextShape;
    const nextProbe = new Uint8Array(newCapacity);
    nextProbe.set(probeCode);
    probeCode = nextProbe;
    const nextFlags = new Uint8Array(newCapacity);
    nextFlags.set(flags);
    flags = nextFlags;
    const nextBest = new Float64Array(newCapacity);
    nextBest.set(bestH);
    bestH = nextBest;
    capacity = newCapacity;
  };

  const slotFor = (x: number, y: number, z: number): number => {
    if (gridUsable) {
      const rx = x - baseX + radius;
      const rz = z - baseZ + radius;
      const ry = y - yLow;
      if (rx >= 0 && rx < width && rz >= 0 && rz < width && ry >= 0 && ry < yLayers) {
        return (ry * width + rx) * width + rz;
      }
    }
    const key = `${x},${y},${z}`;
    let slot = overflow.get(key);
    if (slot === undefined) {
      slot = nextSlot;
      nextSlot += 1;
      if (nextSlot > capacity) growStorage();
      overflow.set(key, slot);
    }
    return slot;
  };

  for (const cell of input.removed ?? []) {
    const slot = slotFor(Math.floor(cell.x), Math.floor(cell.y), Math.floor(cell.z));
    flags[slot]! |= FLAG_REMOVED;
  }

  // 同一方块对象（守卫的 BlockState 适配对象会跨格复用）只算一次液体种类/是否可通行。
  const shapeMemo = new WeakMap<object, BlockShape>();
  const shapeOf = (block: unknown): BlockShape => {
    const compute = (): BlockShape => ({
      kind: liquidKind(block),
      empty: String((block as { boundingBox?: unknown }).boundingBox ?? '') === 'empty',
    });
    if (block != null && typeof block === 'object') {
      const cached = shapeMemo.get(block as object);
      if (cached !== undefined) return cached;
      const shape = compute();
      shapeMemo.set(block as object, shape);
      return shape;
    }
    return compute();
  };

  // 读取某格方块并记录在槽位里；removed 格视为空气，null/异常格记为 unknown（不猜空气）。
  const readBlock = (x: number, y: number, z: number, slot: number): void => {
    if (blockState[slot] !== 0) return;
    if ((flags[slot]! & FLAG_REMOVED) !== 0) {
      blockState[slot] = 1;
      shapeCode[slot] = SHAPE_EMPTY;
      return;
    }
    const raw = blockAtSafe(input.blockAt, x, y, z);
    if (raw == null) {
      blockState[slot] = 2;
      return;
    }
    const shape = shapeOf(raw);
    blockState[slot] = 1;
    if (shape.kind === 'water') {
      shapeCode[slot] = shape.empty ? SHAPE_WATER_EMPTY : SHAPE_WATER_SOLID;
    } else if (shape.kind === 'lava') {
      shapeCode[slot] = shape.empty ? SHAPE_LAVA_EMPTY : SHAPE_LAVA_SOLID;
    } else {
      shapeCode[slot] = shape.empty ? SHAPE_EMPTY : SHAPE_SOLID;
    }
  };

  // 已经在身体格里的液体不算“动作导致的接触”，也不作为液源反向扩散。
  for (const cell of input.initialCells ?? []) {
    const x = Math.floor(cell.x);
    const y = Math.floor(cell.y);
    const z = Math.floor(cell.z);
    const slot = slotFor(x, y, z);
    flags[slot]! |= FLAG_INITIAL;
    readBlock(x, y, z, slot);
    if (blockState[slot] !== 2 && shapeKind(shapeCode[slot]!) !== 0) {
      flags[slot]! |= FLAG_IGNORED;
    }
  }

  if (bodyCells.length === 0) return null;

  const maxY = maxBodyY + maxUp;

  // 并行数组队列 + 头指针：避免 shift() 的 O(n) 搬移与每格对象分配。
  const qx: number[] = [];
  const qy: number[] = [];
  const qz: number[] = [];
  const qh: number[] = [];
  const qwhere: Array<'脚下' | '头部'> = [];
  const qslot: number[] = [];
  let head = 0;
  let processed = 0;

  const push = (x: number, y: number, z: number, h: number, where: '脚下' | '头部', slot: number): void => {
    qx.push(x);
    qy.push(y);
    qz.push(z);
    qh.push(h);
    qwhere.push(where);
    qslot.push(slot);
  };

  const consider = (
    x: number,
    y: number,
    z: number,
    h: number,
    where: '脚下' | '头部',
    requireSupport: boolean,
  ): LiquidRisk | null => {
    if (y > maxY) return null;
    const slot = slotFor(x, y, z);
    readBlock(x, y, z, slot);
    if (blockState[slot] === 2) return null; // 未加载/未知格不当作液源，也不可通行
    if ((flags[slot]! & FLAG_IGNORED) !== 0) return null;
    if (requireSupport) {
      let code = probeCode[slot]!;
      if (code === 0) {
        const shape = shapeCode[slot]!;
        const kind = shapeKind(shape);
        if (kind === 1) {
          code = PROBE_WATER;
        } else if (kind === 2) {
          code = PROBE_LAVA;
        } else if (shape !== SHAPE_EMPTY) {
          code = PROBE_BLOCKED;
        } else {
          // 水平流动需要落点下方有支撑；无支撑的空气格会先垂直下落，不会同层横向流过来。
          // 这条约束同时避免在开阔天空里把整片空气当成可能的液源、耗尽搜索。
          const supportSlot = slotFor(x, y - 1, z);
          readBlock(x, y - 1, z, supportSlot);
          code = blockState[supportSlot] === 2 || shapeEmpty(shapeCode[supportSlot]!) ? PROBE_BLOCKED : PROBE_OPEN;
        }
        probeCode[slot] = code;
      }
      if (code === PROBE_WATER) return { kind: 'water', where };
      if (code === PROBE_LAVA) return { kind: 'lava', where };
      if (code !== PROBE_OPEN) return null;
    } else {
      const shape = shapeCode[slot]!;
      const kind = shapeKind(shape);
      if (kind === 1) return { kind: 'water', where };
      if (kind === 2) return { kind: 'lava', where };
      if (shape !== SHAPE_EMPTY) return null;
    }
    const storedBest = bestH[slot]!;
    if (storedBest > 0 && storedBest - 1 <= h) return null;
    bestH[slot] = h + 1;
    push(x, y, z, h, where, slot);
    return null;
  };

  for (const cell of bodyCells) {
    const slot = slotFor(cell.x, cell.y, cell.z);
    readBlock(cell.x, cell.y, cell.z, slot);
    if (blockState[slot] === 2) {
      if ((flags[slot]! & FLAG_INITIAL) !== 0) continue; // 假 bot 的稀疏世界：初始身体格缺失不猜成危险
      return { kind: 'unknown', where: cell.where };
    }
    const shape = shapeCode[slot]!;
    const kind = shapeKind(shape);
    if (kind !== 0) {
      if ((flags[slot]! & (FLAG_IGNORED | FLAG_INITIAL)) !== 0) continue;
      return { kind: kind === 1 ? 'water' : 'lava', where: cell.where };
    }
    if (shape !== SHAPE_EMPTY) continue;
    const storedBest = bestH[slot]!;
    if (storedBest === 0 || storedBest > 1) {
      bestH[slot] = 1;
      push(cell.x, cell.y, cell.z, 0, cell.where, slot);
    }
  }

  // 单方向偏移表（避免每次循环分配数组）。
  const DX = [1, -1, 0, 0] as const;
  const DZ = [0, 0, 1, -1] as const;

  while (head < qx.length) {
    const x = qx[head]!;
    const y = qy[head]!;
    const z = qz[head]!;
    const h = qh[head]!;
    const where = qwhere[head]!;
    const slot = qslot[head]!;
    head += 1;
    if (bestH[slot] !== h + 1) continue;
    // 搜索预算耗尽时不能当作“没有液体风险”：按未知风险保守返回，由调用方拒绝/跳过。
    if (processed >= maxVisited) return { kind: 'unknown', where };
    processed += 1;

    // 逆向瀑布：正上方格里的液体会直接落下来；向上一步后水平预算重置。
    if (y < maxY) {
      const risk = consider(x, y + 1, z, 0, where, false);
      if (risk != null) return risk;
    }
    // 逆向水平扩散：同层相邻格里的液体可能水平流进来。
    if (h < maxHorizontal) {
      for (let i = 0; i < 4; i += 1) {
        const risk = consider(x + DX[i]!, y, z + DZ[i]!, h + 1, where, true);
        if (risk != null) return risk;
      }
    }
  }
  return null;
}

/** 该坐标上方/周围是否能把液体引到打开的格子上（寻路挖掘判定用）。 */
export function blockOpensLiquidRisk(blockAt: LiquidBlockAt, position: BlockPos, limits: LiquidLimits = {}): boolean {
  const pos = { x: Math.floor(position.x), y: Math.floor(position.y), z: Math.floor(position.z) };
  return (
    liquidReachRisk({
      blockAt,
      removed: [pos],
      bodyCells: [{ ...pos, where: '脚下' }],
      ...limits,
    }) != null
  );
}

/** 把 bot 的方块读取包装成共享判定需要的读取接口（单次调用内缓存同一格）。 */
function botBlockAt(bot: any): LiquidBlockAt {
  const cache = new Map<string, unknown>();
  return (x: number, y: number, z: number) => {
    const key = `${x},${y},${z}`;
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    let block: unknown = null;
    try {
      block = bot.blockAt(new Vec3(x, y, z), false);
    } catch {
      block = null;
    }
    if (block == null) block = null;
    cache.set(key, block);
    return block;
  };
}

/**
 * 挖开这个方块之后，液体（水/岩浆）会不会流到 Bot 身上？
 *
 * 按动作后的未来身体位置判定：
 * - 普通挖掘：当前脚格/头格；
 * - 挖掉脚下支撑后可能坠落：从当前脚格到第一次实心支撑之间的整条路径与落点
 *   （坠落路径上的水同样会淹到/烫到）。
 */
export function digLiquidRisk(bot: any, target: { x: number; y: number; z: number }): LiquidRisk | null {
  const pos = bot.entity?.position;
  if (pos == null) return null;
  const tx = Math.floor(target.x);
  const ty = Math.floor(target.y);
  const tz = Math.floor(target.z);
  const blockAt = botBlockAt(bot);
  const targetBlock = blockAtSafe(blockAt, tx, ty, tz) as { name?: unknown } | null;
  if (targetBlock != null) {
    const selfLiquid = liquidKind(targetBlock);
    if (selfLiquid != null) return { kind: selfLiquid, where: '脚下' };
  }

  const feet = { x: Math.floor(pos.x), y: Math.floor(pos.y + 0.1), z: Math.floor(pos.z) };
  const head = { x: feet.x, y: feet.y + 1, z: feet.z };
  const bodyCells: LiquidBodyCell[] = [
    { ...feet, where: '脚下' },
    { ...head, where: '头部' },
  ];
  const removed: BlockPos[] = [{ x: tx, y: ty, z: tz }];

  // 挖掉脚下支撑：按重力逐格下落到第一次实心支撑，把途经位置也纳入未来身体格。
  if (tx === feet.x && tz === feet.z && ty === feet.y - 1) {
    let fy = feet.y;
    for (let step = 0; step < 64; step += 1) {
      const belowY = fy - 1;
      const block =
        belowY === ty ? { name: 'air', boundingBox: 'empty' } : blockAtSafe(blockAt, feet.x, belowY, feet.z);
      if (block == null) return { kind: 'unknown', where: '脚下' };
      const kind = liquidKind(block);
      if (kind != null) return { kind, where: '脚下' };
      if (String((block as { boundingBox?: unknown }).boundingBox ?? '') !== 'empty') break;
      fy = belowY;
      bodyCells.push(
        { x: feet.x, y: fy, z: feet.z, where: '脚下' },
        { x: feet.x, y: fy + 1, z: feet.z, where: '头部' },
      );
    }
  }

  return liquidReachRisk({
    blockAt,
    removed,
    bodyCells,
    initialCells: [feet, head],
  });
}
