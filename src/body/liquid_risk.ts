/**
 * 挖开方块前的液体风险判定：挖掘原语、建筑执行器、熔炉自动放置共用这一个判定。
 *
 * 位置相关的判定必须在动作前一刻做（人已就位、按真实位置）——扫描/规划时刻
 * 判会把危险目标漏放，这是 collectBlock 旧缺陷的教训。
 */
import { createRequire } from 'node:module';
import { liquidKind } from './hazards.ts';

const require = createRequire(import.meta.url);
const { Vec3 } = require('vec3') as { Vec3: new (x: number, y: number, z: number) => any };

/**
 * 挖开这个方块之后，液体（水/岩浆）会不会流到 Bot 身上？
 *
 * 判定的是"挖开导致的接触"，不是"Bot 现在是否泡在液体里"：
 * 以目标六邻里的液体为源，按 Minecraft 的流动规则（向下直落、有支撑才水平扩散）
 * 走一遍空气格；只要流到 Bot 的脚下或头部格，就拒绝。
 */
export function digLiquidRisk(
  bot: any,
  target: { x: number; y: number; z: number },
): { kind: 'water' | 'lava'; where: '脚下' | '头部' } | null {
  const pos = bot.entity?.position;
  if (pos == null) return null;
  const tx = Math.floor(target.x);
  const ty = Math.floor(target.y);
  const tz = Math.floor(target.z);
  const feet = { x: Math.floor(pos.x), y: Math.floor(pos.y + 0.1), z: Math.floor(pos.z) };
  const head = { x: feet.x, y: feet.y + 1, z: feet.z };
  const isPassable = (x: number, y: number, z: number): boolean => {
    if (x === tx && y === ty && z === tz) return true; // 挖开后就是空气
    const block = bot.blockAt(new Vec3(x, y, z));
    if (block == null) return false;
    return String(block.boundingBox ?? '') === 'empty';
  };
  const liquidAt = (x: number, y: number, z: number): 'water' | 'lava' | null =>
    liquidKind(bot.blockAt(new Vec3(x, y, z)));
  const isBotCell = (x: number, y: number, z: number): boolean =>
    x === feet.x && z === feet.z && (y === feet.y || y === head.y);

  // 目标本身是液体：挖它就是直接接触。
  const selfLiquid = liquidAt(tx, ty, tz);
  if (selfLiquid != null) return { kind: selfLiquid, where: '脚下' };

  type Cell = { x: number; y: number; z: number; kind: 'water' | 'lava' };
  const queue: Cell[] = [];
  const seen = new Set<string>();
  const push = (cell: Cell): void => {
    const key = `${cell.x},${cell.y},${cell.z}`;
    if (seen.has(key)) return;
    if (Math.abs(cell.x - tx) > 6 || Math.abs(cell.z - tz) > 6) return;
    if (cell.y > ty + 2 || cell.y < ty - 6) return;
    seen.add(key);
    queue.push(cell);
  };
  for (const [dx, dy, dz] of [
    [0, 1, 0],
    [0, -1, 0],
    [1, 0, 0],
    [-1, 0, 0],
    [0, 0, 1],
    [0, 0, -1],
  ]) {
    const x = tx + dx;
    const y = ty + dy;
    const z = tz + dz;
    const kind = liquidAt(x, y, z);
    if (kind == null) continue;
    // Bot 自己那格本来就有液体：只说明"已经泡着"，不是"挖开导致的接触"。
    if (isBotCell(x, y, z)) continue;
    push({ x, y, z, kind });
  }

  while (queue.length > 0 && seen.size <= 32) {
    const cell = queue.shift() as Cell;
    if (isBotCell(cell.x, cell.y, cell.z)) {
      // 已经泡在液体里的那格不算"新接触"；只有空气格被淹才算。
      if (liquidAt(cell.x, cell.y, cell.z) != null) continue;
      return { kind: cell.kind, where: cell.y === feet.y ? '脚下' : '头部' };
    }
    // 向下直落
    if (isPassable(cell.x, cell.y - 1, cell.z)) {
      push({ x: cell.x, y: cell.y - 1, z: cell.z, kind: cell.kind });
    }
    // 水平扩散：目标格或空气，且下方有支撑（否则应该继续往下落）
    for (const [dx, dz] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ]) {
      const nx = cell.x + dx;
      const nz = cell.z + dz;
      if (!isPassable(nx, cell.y, nz)) continue;
      const below = bot.blockAt(new Vec3(nx, cell.y - 1, nz));
      const supported = below != null && (String(below.boundingBox ?? '') === 'block' || liquidKind(below) != null);
      if (!supported) continue;
      push({ x: nx, y: cell.y, z: nz, kind: cell.kind });
    }
  }
  return null;
}
