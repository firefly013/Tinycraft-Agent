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
 *   只允许“向上（逆向瀑布）”和“同层水平扩展”；水水平最多 7 格、岩浆 3 格，
 *   反向搜索每段垂直上升后重置水平预算；
 * - 不再用“目标邻格”或固定 32 格小窗口这类近似——搜索直到没有新格或触达
 *   显式预算上限。
 *
 * 判定只回答事实（液体种类、会到脚下还是头部），不替调用方决定跳过/中止。
 */
import { createRequire } from 'node:module';
import { liquidKind } from './hazards.ts';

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
  /** 一次水平流动最多跨多少格；默认水 7 格。 */
  maxHorizontal?: number;
  /** 反向最多向上追多少格；给“更高处的落水”留足空间，同时避免向天空无限扩散。 */
  maxUp?: number;
  /** 最多处理的格子数，防止在开阔空气里无界膨胀。 */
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
  maxVisited: 1024,
} as const;

function cellKey(x: number, y: number, z: number): string {
  return `${x},${y},${z}`;
}

function blockAtSafe(blockAt: LiquidBlockAt, x: number, y: number, z: number): any {
  try {
    return blockAt(x, y, z);
  } catch {
    return null;
  }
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
 */
export function liquidReachRisk(input: LiquidReachInput): LiquidRisk | null {
  const maxHorizontal = Math.max(0, Math.floor(input.maxHorizontal ?? DEFAULT_LIMITS.maxHorizontal));
  const maxUp = Math.max(0, Math.floor(input.maxUp ?? DEFAULT_LIMITS.maxUp));
  const maxVisited = Math.max(1, Math.floor(input.maxVisited ?? DEFAULT_LIMITS.maxVisited));

  const removed = new Set<string>();
  for (const cell of input.removed ?? []) {
    removed.add(cellKey(Math.floor(cell.x), Math.floor(cell.y), Math.floor(cell.z)));
  }
  const initialKeys = new Set<string>();
  for (const cell of input.initialCells ?? []) {
    initialKeys.add(cellKey(Math.floor(cell.x), Math.floor(cell.y), Math.floor(cell.z)));
  }

  const readBlock = (x: number, y: number, z: number): any => {
    if (removed.has(cellKey(x, y, z))) return { name: 'air', boundingBox: 'empty' };
    return blockAtSafe(input.blockAt, x, y, z);
  };
  const liquidAt = (x: number, y: number, z: number): 'water' | 'lava' | null => liquidKind(readBlock(x, y, z));

  // 已经在身体格里的液体不算“动作导致的接触”，也不作为液源反向扩散。
  const ignoredInitialLiquid = new Set<string>();
  for (const key of initialKeys) {
    const [x, y, z] = key.split(',').map(Number) as [number, number, number];
    if (liquidAt(x, y, z) != null) ignoredInitialLiquid.add(key);
  }

  const bodyCells = input.bodyCells.map((cell) => ({
    x: Math.floor(cell.x),
    y: Math.floor(cell.y),
    z: Math.floor(cell.z),
    where: cell.where,
  }));
  if (bodyCells.length === 0) return null;

  const maxY = Math.max(...bodyCells.map((cell) => cell.y)) + maxUp;
  const queue: Array<{ x: number; y: number; z: number; h: number; where: '脚下' | '头部' }> = [];
  const bestH = new Map<string, number>();
  let processed = 0;

  const consider = (
    x: number,
    y: number,
    z: number,
    h: number,
    where: '脚下' | '头部',
    requireSupport = false,
  ): LiquidRisk | null => {
    if (y > maxY) return null;
    const key = cellKey(x, y, z);
    if (ignoredInitialLiquid.has(key)) return null;
    const block = readBlock(x, y, z);
    if (block == null) return null; // 未加载/未知格不当作液源，也不可通行
    const kind = liquidKind(block);
    if (kind != null) return { kind, where };
    if (String(block.boundingBox ?? '') !== 'empty') return null;
    // 水平流动需要落点下方有支撑；无支撑的空气格会先垂直下落，不会同层横向流过来。
    // 这条约束同时避免在开阔天空里把整片空气当成可能的液源、耗尽搜索预算。
    if (requireSupport) {
      const support = readBlock(x, y - 1, z);
      if (support == null || String(support.boundingBox ?? '') === 'empty') return null;
    }
    const previous = bestH.get(key);
    if (previous != null && previous <= h) return null;
    bestH.set(key, h);
    queue.push({ x, y, z, h, where });
    return null;
  };

  for (const cell of bodyCells) {
    const key = cellKey(cell.x, cell.y, cell.z);
    const block = readBlock(cell.x, cell.y, cell.z);
    if (block == null) {
      if (initialKeys.has(key)) continue; // 假 bot 的稀疏世界：初始身体格缺失不猜成危险
      return { kind: 'unknown', where: cell.where };
    }
    const kind = liquidKind(block);
    if (kind != null) {
      if (ignoredInitialLiquid.has(key) || initialKeys.has(key)) continue;
      return { kind, where: cell.where };
    }
    if (String(block.boundingBox ?? '') !== 'empty') continue;
    const previous = bestH.get(key);
    if (previous == null || previous > 0) {
      bestH.set(key, 0);
      queue.push({ ...cell, h: 0 });
    }
  }

  while (queue.length > 0) {
    const current = queue.shift() as { x: number; y: number; z: number; h: number; where: '脚下' | '头部' };
    const key = cellKey(current.x, current.y, current.z);
    if (bestH.get(key) !== current.h) continue;
    // 搜索预算耗尽时不能当作“没有液体风险”：按未知风险保守返回，由调用方拒绝/跳过。
    if (processed >= maxVisited) return { kind: 'unknown', where: current.where };
    processed += 1;

    // 逆向瀑布：正上方格里的液体会直接落下来；向上一步后水平预算重置。
    if (current.y + 1 <= maxY) {
      const risk = consider(current.x, current.y + 1, current.z, 0, current.where);
      if (risk != null) return risk;
    }
    // 逆向水平扩散：同层相邻格里的液体可能水平流进来。
    if (current.h < maxHorizontal) {
      for (const [dx, dz] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const) {
        const risk = consider(current.x + dx, current.y, current.z + dz, current.h + 1, current.where, true);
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

/** 把 bot 的方块读取包装成共享判定需要的读取接口。 */
function botBlockAt(bot: any): LiquidBlockAt {
  return (x: number, y: number, z: number) => {
    try {
      return bot.blockAt(new Vec3(x, y, z), false);
    } catch {
      return null;
    }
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
