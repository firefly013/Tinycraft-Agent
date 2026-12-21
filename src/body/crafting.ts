/**
 * 合成相关的小工具：工作台查找/放置、容器窗口关闭。
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { createRequire } from 'node:module';
import { liquidKind } from './hazards.ts';
import { findInventoryItemByName } from './items.ts';

const require = createRequire(import.meta.url);
const { Vec3 } = require('vec3') as { Vec3: new (x: number, y: number, z: number) => any };

/** 右键容器会打开窗口：没有搬运工具时，开着窗口只会让后续背包操作点错窗口。 */
export function closeContainer(bot: any): void {
  try {
    const window = bot.currentWindow;
    if (window != null) bot.closeWindow(window);
  } catch {
    // 关不掉也不影响主流程。
  }
}

/**
 * 找一个 3×3 配方能用的工作台：附近有就用；背包里有就放一个。
 *
 * `place` 由调用方给（它知道取消信号/超时）；放下不回收（少一个真正的多步脚本）。
 */
export async function findCraftingTable(bot: any, place: (reference: any) => Promise<void>): Promise<any | null> {
  try {
    const blockId = bot.registry?.blocksByName?.crafting_table?.id;
    if (blockId != null) {
      const found = bot.findBlock({ matching: blockId, maxDistance: 4 });
      if (found != null) return found;
    }
  } catch {
    // 没有 findBlock（假 bot）就继续往下试放一个。
  }
  const tableItem = findInventoryItemByName(bot, ['crafting_table']);
  if (tableItem == null) return null;
  const base = bot.entity?.position?.floored?.();
  if (base == null) return null;
  // 贴身 4 格放不下（竖井/窄隧道）时再向外找 2 格内的合法空位；仍按距离由近到远。
  const candidates: Array<{ x: number; y: number; z: number; dx: number; dz: number; dy: number }> = [];
  for (let dx = -2; dx <= 2; dx += 1) {
    for (let dz = -2; dz <= 2; dz += 1) {
      if (dx === 0 && dz === 0) continue;
      for (const dy of [0, -1]) {
        candidates.push({ x: base.x + dx, y: base.y + dy, z: base.z + dz, dx, dz, dy });
      }
    }
  }
  candidates.sort(
    (a, b) => Math.hypot(a.dx, a.dz) - Math.hypot(b.dx, b.dz) || Math.abs(a.dy) - Math.abs(b.dy) || a.dy - b.dy,
  );
  const self = bot.entity?.position;
  for (const candidate of candidates) {
    if (self != null) {
      const reach = Math.hypot(
        candidate.x + 0.5 - Number(self.x),
        candidate.y + 0.5 - Number(self.y),
        candidate.z + 0.5 - Number(self.z),
      );
      if (Number.isFinite(reach) && reach > 4.5) continue;
    }
    const ground = bot.blockAt(new Vec3(candidate.x, candidate.y - 1, candidate.z));
    const above = bot.blockAt(new Vec3(candidate.x, candidate.y, candidate.z));
    if (ground == null || ground.name === 'air' || ground.boundingBox === 'empty' || liquidKind(ground) != null)
      continue;
    if (above == null || !['air', 'cave_air', 'void_air'].includes(String(above.name))) continue;
    try {
      await bot.equip(tableItem, 'hand');
      await place(ground);
      return bot.blockAt(new Vec3(candidate.x, candidate.y, candidate.z));
    } catch {
      continue;
    }
  }
  return null;
}
