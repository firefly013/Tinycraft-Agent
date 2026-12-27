/**
 * BuildNetherPortal：把最费力的建门机械劳动脚本化。
 *
 * 只做三件事：在主世界自动选址 → 用 10 个岩浆桶/1 个水桶浇筑黑曜石门框 → 点亮并走进下界。
 * 不找岩浆、不合成桶/打火石、不打怪；材料不够就拒绝开工。
 *
 * 关键约束：
 *   - 每阶段都按世界状态校验（不是只等固定时间），失败保留现场；
 *   - checkpoint 按“阶段 + 门框格序号”上报，resume 先读世界再继续；
 *   - stop 只收水/停手，不拆已经生成的 obsidian。
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { createRequire } from 'node:module';
import type { ActionContext } from '../shared/body.ts';
import { clearStuckPathfinderMining } from './dig_guard.ts';
import { waterEvaporatesIn } from './hazards.ts';
import { countInventoryByName, findInventoryItemByName, inventoryItems, stripNamespace } from './items.ts';
import { goals, navigatorFor } from './navigator.ts';

const require = createRequire(import.meta.url);
const { Vec3 } = require('vec3') as { Vec3: new (x: number, y: number, z: number) => any };

export type PortalAxis = 'x' | 'z';
export interface PortalSite {
  readonly origin: { x: number; y: number; z: number };
  readonly axis: PortalAxis;
}

export interface PortalCheckpoint {
  readonly phase?: string;
  readonly site?: PortalSite;
  readonly index?: number;
}

interface Cell {
  x: number;
  y: number;
  z: number;
  dx: number;
  dy: number;
}

const MOLD_NAMES = ['dirt', 'cobblestone', 'stone', 'cobbled_deepslate', 'deepslate', 'netherrack'];
const REPLACEABLE = new Set([
  'air',
  'cave_air',
  'void_air',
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
]);

/** 无四角的 10 格门框（dx 0..3，dy 0..4）。 */
export const FRAME_CELLS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [2, 0],
  [0, 1],
  [0, 2],
  [0, 3],
  [3, 1],
  [3, 2],
  [3, 3],
  [1, 4],
  [2, 4],
];

/** 2×3 开口。 */
export const OPENING_CELLS: ReadonlyArray<readonly [number, number]> = [
  [1, 1],
  [2, 1],
  [1, 2],
  [2, 2],
  [1, 3],
  [2, 3],
];

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const waitTicks = async (bot: any, ticks: number): Promise<void> => {
  try {
    await bot.waitForTicks(ticks);
  } catch {
    await sleep(50 * ticks);
  }
};

function blockAt(bot: any, cell: { x: number; y: number; z: number }): any | null {
  try {
    return bot.blockAt(new Vec3(cell.x, cell.y, cell.z));
  } catch {
    return null;
  }
}

function isSolid(block: any): boolean {
  return String(block?.boundingBox ?? '') === 'block';
}

function isLiquidName(name: string): boolean {
  return name === 'water' || name === 'flowing_water' || name === 'lava' || name === 'flowing_lava';
}

function isReplaceable(block: any): boolean {
  if (block == null) return false;
  const name = stripNamespace(block.name);
  if (REPLACEABLE.has(name)) return true;
  return !isSolid(block) && !isLiquidName(name);
}

function cellOf(site: PortalSite, dx: number, dy: number): Cell {
  return {
    x: site.origin.x + (site.axis === 'x' ? dx : 0),
    y: site.origin.y + dy,
    z: site.origin.z + (site.axis === 'x' ? 0 : dx),
    dx,
    dy,
  };
}

/** 材料是否够开工；返回缺失说明，空字符串=够。 */
export function portalMaterialProblem(bot: any): string {
  const obsidian = countInventoryByName(bot, ['obsidian']);
  const flint = countInventoryByName(bot, ['flint_and_steel']);
  const mold = countInventoryByName(bot, MOLD_NAMES);
  if (obsidian >= 10) {
    const missing: string[] = [];
    if (flint < 1) missing.push(`打火石 ${flint}/1`);
    if (mold < 10) missing.push(`脚手架方块 ${mold}/10（土/圆石/石头；4 角 + 6 开口）`);
    return missing.length === 0 ? '' : `材料不够：${missing.join('，')}`;
  }
  const lava = countInventoryByName(bot, ['lava_bucket']);
  const water = countInventoryByName(bot, ['water_bucket']);
  const missing: string[] = [];
  if (lava < 10) missing.push(`岩浆桶 ${lava}/10`);
  if (water < 1) missing.push(`水桶 ${water}/1`);
  if (flint < 1) missing.push(`打火石 ${flint}/1`);
  if (mold < 80) missing.push(`模具方块 ${mold}/80（土/圆石/石头；前后墙/外侧/核心/柱子）`);
  return missing.length === 0 ? '' : `材料不够：${missing.join('，')}；BuildNetherPortal 不负责找岩浆/合成桶`;
}

/** 主世界校验：只允许在主世界建门；下界额外说明水会蒸发。 */
export function portalDimensionProblem(bot: any): string {
  const dimension = stripNamespace(bot.game?.dimension);
  if (dimension === 'overworld') return '';
  if (waterEvaporatesIn(dimension)) {
    return `当前维度是${String(bot.game?.dimension)}：下界水会蒸发，传送门必须在主世界浇筑`;
  }
  return `当前维度是${dimension === '' ? '未知' : dimension}：传送门必须在主世界浇筑`;
}

/**
 * 在 bot 附近找一个 4×5 的平整、实心、无液体场地。
 * 返回 null = 没找到；调用方如实报“附近 N 格没找到”，模型可加大 radius 重试。
 */
export function selectPortalSite(bot: any, radius = 8): PortalSite | null {
  const pos = bot.entity?.position;
  if (pos == null) return null;
  const base = { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) };
  const originY = base.y;
  const botCell = { x: base.x, y: base.y, z: base.z };
  const max = Math.max(1, Math.min(32, Math.floor(radius)));
  const candidates: PortalSite[] = [];
  for (let r = 2; r <= max; r += 1) {
    for (let ox = base.x - r; ox <= base.x + r; ox += 1) {
      for (let oz = base.z - r; oz <= base.z + r; oz += 1) {
        if (Math.max(Math.abs(ox - base.x), Math.abs(oz - base.z)) !== r) continue;
        for (const axis of ['x', 'z'] as const) {
          candidates.push({ origin: { x: ox, y: originY, z: oz }, axis });
        }
      }
    }
  }
  for (const site of candidates) {
    // 机器人不能站在墙里（整个 4×5 体积都算）。
    let blocksBot = false;
    for (let dy = 0; dy <= 4 && !blocksBot; dy += 1) {
      for (let dx = 0; dx <= 3 && !blocksBot; dx += 1) {
        const cell = cellOf(site, dx, dy);
        if (cell.x === botCell.x && cell.z === botCell.z && (cell.y === botCell.y || cell.y === botCell.y + 1)) {
          blocksBot = true;
        }
      }
    }
    if (blocksBot) continue;
    let ok = true;
    for (let dy = 0; dy <= 4 && ok; dy += 1) {
      for (let dx = 0; dx <= 3 && ok; dx += 1) {
        const cell = cellOf(site, dx, dy);
        const block = blockAt(bot, cell);
        if (block == null) {
          ok = false;
          break;
        }
        if (isLiquidName(stripNamespace(block.name)) || isSolid(block)) {
          ok = false;
          break;
        }
        if (!isReplaceable(block)) {
          ok = false;
          break;
        }
      }
    }
    if (!ok) continue;
    // 底下一排必须有实心地面。
    for (let dx = 0; dx <= 3 && ok; dx += 1) {
      const below = blockAt(bot, { x: cellOf(site, dx, 0).x, y: originY - 1, z: cellOf(site, dx, 0).z });
      if (below == null || !isSolid(below) || isLiquidName(stripNamespace(below.name))) ok = false;
    }
    if (!ok) continue;
    return site;
  }
  return null;
}

async function equip(bot: any, names: readonly string[]): Promise<boolean> {
  const item = findInventoryItemByName(bot, names);
  if (item == null) return false;
  try {
    // equip 是异步包；挂起时不要让整条脚本停住。
    await Promise.race([bot.equip(item, 'hand'), sleep(2_000)]);
    return true;
  } catch {
    return false;
  }
}

async function digCell(bot: any, cell: { x: number; y: number; z: number }, context: ActionContext): Promise<void> {
  const block = blockAt(bot, cell);
  if (block == null) return;
  const name = stripNamespace(block.name);
  if (name === 'air') return;
  // 脚手架只拆模具方块；已经是黑曜石/基岩就说明这一步不需要挖。
  if (name === 'obsidian' || name === 'bedrock') return;
  try {
    await bot.lookAt(block.position.offset(0.5, 0.5, 0.5), true);
  } catch {
    // 看不过去也照样试 dig。
  }
  clearStuckPathfinderMining(bot);
  const dug = await Promise.race([
    bot.dig(block, true).then(
      () => true,
      () => false,
    ),
    sleep(5_000).then(() => false),
  ]);
  if (!dug) throw new Error(`挖 (${cell.x},${cell.y},${cell.z}) 超时/失败`);
  // dig 只是“开始挖/挖了一下”，服务端到空气还要时间；后续要放岩浆/方块，
  // 必须等目标真的空了，否则下一个 block_place 会被实体方块吃掉。
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (context.signal.aborted) throw new Error('aborted');
    await sleep(100);
    const now = blockAt(bot, cell);
    if (now == null || stripNamespace(now.name) === 'air') return;
  }
  throw new Error(
    `挖 (${cell.x},${cell.y},${cell.z}) 没有变成空气（还是 ${stripNamespace(blockAt(bot, cell)?.name)}）`,
  );
}

async function placeAt(bot: any, site: PortalSite, cell: Cell): Promise<string> {
  const target = { x: cell.x, y: cell.y, z: cell.z };
  const candidates: Array<{ ref: any; face: any }> = [];
  const below = blockAt(bot, { x: cell.x, y: cell.y - 1, z: cell.z });
  if (below != null && isSolid(below)) candidates.push({ ref: below, face: new Vec3(0, 1, 0) });
  // 同一平面上任意实心邻格都可作依附面：门框格 0..3 之外还有外侧墙 -1/4，
  // 顶角下方是空气，只能靠外侧墙。不按 dx 边界裁剪。
  const left = blockAt(bot, cellOf(site, cell.dx - 1, cell.dy));
  if (left != null && isSolid(left)) {
    candidates.push({ ref: left, face: site.axis === 'x' ? new Vec3(1, 0, 0) : new Vec3(0, 0, 1) });
  }
  const right = blockAt(bot, cellOf(site, cell.dx + 1, cell.dy));
  if (right != null && isSolid(right)) {
    candidates.push({ ref: right, face: site.axis === 'x' ? new Vec3(-1, 0, 0) : new Vec3(0, 0, -1) });
  }
  const attempt = async (ref: any, face: any): Promise<{ ok: boolean; error: string }> => {
    try {
      const placed = await Promise.race([
        bot.placeBlock(ref, face).then(
          () => true,
          () => false,
        ),
        sleep(3_000).then(() => false),
      ]);
      if (!placed) return { ok: false, error: 'placeBlock 3 秒超时/被拒' };
      await sleep(120);
      const block = blockAt(bot, target);
      return { ok: block != null && isSolid(block), error: block == null ? '目标未加载' : '' };
    } catch (error: unknown) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  };
  let lastError = '';
  for (const candidate of candidates) {
    // 上一格刚放完，服务端可能还没把方块/手持状态同步回来；先等一拍。
    await sleep(120);
    const result = await attempt(candidate.ref, candidate.face);
    if (result.ok) return '';
    if (result.error !== '') lastError = result.error;
  }
  await sleep(200);
  // 下方是空气时发 packet 只会被服务端静默拒绝，等满 3 秒也无意义。
  if (below != null && isSolid(below)) {
    const result = await attempt(below, new Vec3(0, 1, 0));
    if (result.ok) return '';
    if (result.error !== '') lastError = result.error;
  }
  const p = bot.entity?.position;
  const at = p == null ? '?' : `${p.x.toFixed(1)},${p.y.toFixed(1)},${p.z.toFixed(1)}`;
  const belowName = below == null ? '未加载' : stripNamespace(below.name);
  return `${lastError === '' ? '没有可用的依附面' : lastError}（目标 ${target.x},${target.y},${target.z}；bot ${at}；下方 ${belowName}；手持 ${bot.heldItem?.name ?? '空'}）`;
}

/** 绕墙侧面走：避免 pathfinder 为了从正面到背面直接穿墙。 */
async function goAround(
  bot: any,
  site: PortalSite,
  to: { x: number; y: number; z: number },
  context: ActionContext,
): Promise<void> {
  const nav = navigatorFor(bot);
  if (!nav.available) return;
  const wall = site.axis === 'x' ? site.origin.z : site.origin.x;
  const self = bot.entity?.position;
  if (self == null) return;
  const lateral = site.axis === 'x' ? self.z : self.x;
  const goalLateral = site.axis === 'x' ? to.z : to.x;
  const crossing = (lateral - wall) * (goalLateral - wall) < 0;
  if (!crossing) return;
  const feetY = Math.floor(Number(self.y));
  const side = site.axis === 'x' ? site.origin.x - 2.5 : site.origin.z - 2.5;
  const points =
    site.axis === 'x'
      ? [
          { x: side, y: feetY, z: wall - 2.5 },
          { x: side, y: feetY, z: wall + 2.5 },
        ]
      : [
          { x: wall - 2.5, y: feetY, z: side },
          { x: wall + 2.5, y: feetY, z: side },
        ];
  for (const point of points) {
    try {
      await nav.goto(new goals.GoalNear(point.x, point.y, point.z, 1), context, { timeoutMs: 10_000 });
    } catch {
      // 走不过去就让后面的 goto 继续尝试。
    }
  }
}

async function waitForGround(bot: any, ms = 3_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (bot.entity?.onGround === true) return;
    await sleep(80);
  }
}

async function standNearSite(bot: any, site: PortalSite, context: ActionContext): Promise<void> {
  const nav = navigatorFor(bot);
  if (!nav.available) return;
  const x = site.axis === 'x' ? site.origin.x + 0.5 : site.origin.x - 2.5;
  const z = site.axis === 'x' ? site.origin.z - 2.5 : site.origin.z + 0.5;
  try {
    await nav.goto(new goals.GoalNear(x, site.origin.y, z, 1), context, { timeoutMs: 10_000 });
  } catch {
    // 走不过去就原地试；placeBlock 会告诉我们够不够得着。
  }
}

/**
 * 4×5 的墙从一站姿够不到远端；而且玩家身体不能和要操作的格子重叠。
 * 统一站到墙前 2.5 格，沿墙移动，不做“贴着墙”的作业。
 */
async function ensureReach(bot: any, site: PortalSite, cell: Cell, context: ActionContext): Promise<void> {
  const nav = navigatorFor(bot);
  const self = bot.entity?.position;
  if (self == null || !nav.available) return;
  const wall = site.axis === 'x' ? site.origin.z : site.origin.x;
  const lateral = site.axis === 'x' ? self.z : self.x;
  const distance = (): number => {
    const p = bot.entity?.position;
    return p == null ? 99 : Math.hypot(p.x - (cell.x + 0.5), p.y + 1 - (cell.y + 0.5), p.z - (cell.z + 0.5));
  };
  const tooClose = Math.abs(lateral - wall) < 1.6;
  // 目标格越往下，机器人也要跟着下到同一层的墙前；否则上层岩浆会挡住视线。
  // 保持当前高度，只做水平移动：浇筑时 bot 在台阶/柱顶，不能被拉回地面；
  // 黑曜石摆框/拆模具本来就在地面，也不受影响。
  const feetY = Math.floor(Number(self.y));
  const verticalOff = 0;
  // 顶层（dy=4）可以站在墙后的柱顶放；其余格子必须在正面，否则墙会挡住视线。
  const behind = (site.axis === 'x' ? self.z - wall : self.x - wall) > 0;
  const needFront = cell.dy < 4 && behind;
  if (distance() <= 4 && !tooClose && verticalOff <= 1.2 && !needFront) return;
  // 站在墙前 2.0 格：离门框格更近，同时身体不会和格子重叠。
  let goalX = cell.x + 0.5;
  let goalZ = cell.z + 0.5;
  if (site.axis === 'x') {
    goalZ = wall - 2.0;
  } else {
    goalX = wall - 2.0;
  }
  const goal = { x: goalX, y: feetY, z: goalZ };
  await goAround(bot, site, goal, context);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await nav.goto(new goals.GoalNear(goal.x, goal.y, goal.z, 0.5), context, { timeoutMs: 10_000 });
    } catch {
      // 走不过去就交给下一次尝试/placeBlock。
    }
    if (distance() <= 3.8) return;
  }
}

async function pickWaterNear(bot: any, cell: { x: number; y: number; z: number }): Promise<boolean> {
  // 桶只能舀水源：流动水的名字同样是 water，必须用 metadata（level=0）= 水源。
  const isSource = (block: any): boolean =>
    stripNamespace(block?.name) === 'water' && Number(block?.metadata ?? -1) === 0;
  let tried = 0;
  for (let dx = -3; dx <= 3; dx += 1) {
    for (let dz = -3; dz <= 3; dz += 1) {
      for (let dy = -2; dy <= 3; dy += 1) {
        const target = blockAt(bot, { x: cell.x + dx, y: cell.y + dy, z: cell.z + dz });
        if (!isSource(target)) continue;
        if (tried >= 3) return false;
        tried += 1;
        if (!(await equip(bot, ['bucket']))) return false;
        try {
          await bot.lookAt(target.position.offset(0.5, 0.5, 0.5), true);
          bot.activateItem();
          await sleep(150);
        } catch {
          // 这一处舀不上就试下一处。
        }
        if (stripNamespace(bot.heldItem?.name) === 'water_bucket') return true;
      }
    }
  }
  return false;
}

/**
 * 有 10 块黑曜石时的可靠路径：直接摆 10 格框。
 *
 * 无四角的 10 格框，侧柱底部和顶排都没有下方支撑；用 4 个角部泥土 +
 * 6 格开口泥土做脚手架，摆完再拆。总共要 10 个模具方块。
 */
async function buildObsidianFrame(bot: any, site: PortalSite, context: ActionContext): Promise<string> {
  const obsidian = findInventoryItemByName(bot, ['obsidian']);
  if (obsidian == null) return '没有 obsidian';
  const placeMold = async (cells: ReadonlyArray<readonly [number, number]>): Promise<string> => {
    await equip(bot, MOLD_NAMES);
    for (const [dx, dy] of cells) {
      const cell = cellOf(site, dx, dy);
      await ensureReach(bot, site, cell, context);
      const current = stripNamespace(blockAt(bot, cell)?.name);
      if (current === 'dirt' || current === 'cobblestone' || current === 'stone') continue;
      const problem = await placeAt(bot, site, cell);
      if (problem !== '') return `脚手架放不上：(${cell.x},${cell.y},${cell.z})：${problem}`;
    }
    return '';
  };
  const placeObsidian = async (cells: ReadonlyArray<readonly [number, number]>): Promise<string> => {
    await equip(bot, ['obsidian']);
    for (const [dx, dy] of cells) {
      const cell = cellOf(site, dx, dy);
      await ensureReach(bot, site, cell, context);
      if (stripNamespace(blockAt(bot, cell)?.name) === 'obsidian') continue;
      const problem = await placeAt(bot, site, cell);
      if (problem !== '') return `黑曜石放不上：(${cell.x},${cell.y},${cell.z})：${problem}`;
      context.checkpoint({ phase: 'frame', site, index: dx + dy * 4 });
    }
    return '';
  };

  // 1) 底部两角做支撑；2) 底排；3) 侧柱；4) 顶部两角；5) 开口脚手架；6) 顶排。
  const bottomCorners: Array<readonly [number, number]> = [
    [0, 0],
    [3, 0],
  ];
  const bottomRow: Array<readonly [number, number]> = [
    [1, 0],
    [2, 0],
  ];
  const sides: Array<readonly [number, number]> = [
    [0, 1],
    [0, 2],
    [0, 3],
    [3, 1],
    [3, 2],
    [3, 3],
  ];
  const topCorners: Array<readonly [number, number]> = [
    [0, 4],
    [3, 4],
  ];
  const topRow: Array<readonly [number, number]> = [
    [1, 4],
    [2, 4],
  ];
  for (const step of [
    () => placeMold(bottomCorners),
    () => placeObsidian(bottomRow),
    () => placeObsidian(sides),
    () => placeMold(topCorners),
    () => placeMold(OPENING_CELLS),
    () => placeObsidian(topRow),
  ]) {
    const problem = await step();
    if (problem !== '') return problem;
  }
  // 拆脚手架，露出 2×3 开口。
  for (const [dx, dy] of [...bottomCorners, ...topCorners, ...OPENING_CELLS]) {
    const cell = cellOf(site, dx, dy);
    await ensureReach(bot, site, cell, context);
    await digCell(bot, cell, context);
  }
  return '';
}

/** 门平面另一侧的背墙坐标；机器人站在 -2.5 侧，所以背墙在 +1 侧。 */
function backingSite(site: PortalSite): PortalSite {
  return {
    origin:
      site.axis === 'x'
        ? { x: site.origin.x, y: site.origin.y, z: site.origin.z + 1 }
        : { x: site.origin.x + 1, y: site.origin.y, z: site.origin.z },
    axis: site.axis,
  };
}

/** 背墙朝向门平面的面（从背墙指向平面）。 */
async function walkTo(bot: any, goal: { x: number; y: number; z: number }, context: ActionContext): Promise<void> {
  const nav = navigatorFor(bot);
  if (!nav.available) return;
  try {
    await nav.goto(new goals.GoalNear(goal.x, goal.y, goal.z, 0.6), context, { timeoutMs: 10_000 });
  } catch {
    // 走不到就原地浇；能不能够到由 lookAt/activateItem 自己决定。
  }
}

/** 在指定位置放一块模具（贴着它下方实心块）。 */
async function placeOnSolid(bot: any, pos: { x: number; y: number; z: number }): Promise<void> {
  if (isSolid(blockAt(bot, pos))) return;
  const below = blockAt(bot, { x: pos.x, y: pos.y - 1, z: pos.z });
  if (below == null || !isSolid(below)) return;
  if (!(await equip(bot, MOLD_NAMES))) return;
  try {
    await Promise.race([
      bot.placeBlock(below, new Vec3(0, 1, 0)).then(
        () => true,
        () => false,
      ),
      sleep(3_000).then(() => false),
    ]);
  } catch {
    // 放不上就少一级台阶，后面浇筑会报角度不足。
  }
}

/** 站位太高的行：在站位前面砌一级级向外展开的台阶。 */
async function buildStairs(
  bot: any,
  site: PortalSite,
  stand: { x: number; y: number; z: number },
  h: number,
): Promise<void> {
  const groundY = site.origin.y;
  for (let k = 1; k <= h; k += 1) {
    for (let d = 0; d <= h - k; d += 1) {
      const pos =
        site.axis === 'x'
          ? { x: Math.floor(stand.x), y: groundY + k - 1, z: Math.floor(stand.z) - d }
          : { x: Math.floor(stand.x) - d, y: groundY + k - 1, z: Math.floor(stand.z) };
      await placeOnSolid(bot, pos);
    }
  }
}

/** 前格地板：水要倒进岩浆正前方那一格，先给它垫一块实心块，才能瞄准顶面。 */
async function placeFrontFloor(bot: any, site: PortalSite, cell: Cell): Promise<string> {
  const plane = site.axis === 'x' ? site.origin.z : site.origin.x;
  const target =
    site.axis === 'x' ? { x: cell.x, y: cell.y - 1, z: plane - 1 } : { x: plane - 1, y: cell.y - 1, z: cell.z };
  if (isSolid(blockAt(bot, target))) return '';
  const attach = { x: cell.x, y: cell.y - 1, z: plane };
  const ref = blockAt(bot, site.axis === 'x' ? attach : { x: plane, y: cell.y - 1, z: cell.z });
  if (ref == null || !isSolid(ref)) return '前方没有可依附的方块';
  if (!(await equip(bot, MOLD_NAMES))) return '没有模具方块';
  try {
    const ok = await Promise.race([
      bot.placeBlock(ref, site.axis === 'x' ? new Vec3(0, 0, -1) : new Vec3(-1, 0, 0)).then(
        () => true,
        () => false,
      ),
      sleep(3_000).then(() => false),
    ]);
    if (!ok) return '前格地板放不上';
    await sleep(100);
    return isSolid(blockAt(bot, target)) ? '' : '前格地板没放上';
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** 副手槽（45）。水桶放副手，岩浆一倒完就能用同一个 tick 的水，避开换手延迟。 */
function offhandItem(bot: any): any {
  try {
    return bot.inventory?.slots?.[45] ?? null;
  } catch {
    return null;
  }
}

async function equipOffhandWater(bot: any): Promise<boolean> {
  if (stripNamespace(offhandItem(bot)?.name) === 'water_bucket') return true;
  const item = findInventoryItemByName(bot, ['water_bucket']);
  if (item == null) return false;
  try {
    await Promise.race([bot.equip(item, 'off-hand'), sleep(2_000)]);
  } catch {
    return false;
  }
  for (let i = 0; i < 10; i += 1) {
    await waitTicks(bot, 1);
    if (stripNamespace(offhandItem(bot)?.name) === 'water_bucket') return true;
  }
  return false;
}

/** 用副手空桶把附近的水源舀回来（只舀水源）。 */
async function pickWaterOffhand(bot: any, cell: { x: number; y: number; z: number }): Promise<boolean> {
  if (stripNamespace(offhandItem(bot)?.name) === 'water_bucket') return true;
  for (let dx = -3; dx <= 3; dx += 1) {
    for (let dz = -3; dz <= 3; dz += 1) {
      for (let dy = -2; dy <= 3; dy += 1) {
        const target = blockAt(bot, { x: cell.x + dx, y: cell.y + dy, z: cell.z + dz });
        if (stripNamespace(target?.name) !== 'water' || Number(target?.metadata ?? -1) !== 0) continue;
        try {
          await bot.lookAt(target.position.offset(0.5, 0.5, 0.5), true);
          bot.activateItem(true);
          await waitTicks(bot, 4);
        } catch {
          // 这一处舀不上就看下一处。
        }
        if (stripNamespace(offhandItem(bot)?.name) === 'water_bucket') return true;
      }
    }
  }
  return false;
}

/**
 * 逐格浇筑。每格：
 *   1. 在岩浆正前方垫一块实心地板（水格的地板）；
 *   2. 点背墙正面倒岩浆，坑里确认岩浆源；
 *   3. 立刻点地板顶面倒水——水落在前格，横向流进岩浆源。
 * 站位按行抬高：dy=3 站高一格、dy=4 站高两格，保证视线能穿过正面开口。
 * 任何一步没成，重试整格；3 次仍失败就报出当前方块。
 */
async function castCells(
  bot: any,
  site: PortalSite,
  context: ActionContext,
  cells: ReadonlyArray<readonly [number, number]>,
): Promise<string> {
  const plane = site.axis === 'x' ? site.origin.z : site.origin.x;
  const groundY = site.origin.y;
  const standPoint = (cell: Cell): { x: number; y: number; z: number } => {
    // 水要倒在前格地板顶面（y = cell.y）：眼睛必须高于它，dy>=2 起站高。
    const feetY = groundY + Math.max(0, cell.dy - 1);
    return site.axis === 'x'
      ? { x: cell.x + 0.5, y: feetY, z: plane - 2.2 }
      : { x: plane - 2.2, y: feetY, z: cell.z + 0.5 };
  };
  const backFace = (cell: Cell): any =>
    site.axis === 'x'
      ? new Vec3(cell.x + 0.5, cell.y + 0.5, plane + 1)
      : new Vec3(plane + 1, cell.y + 0.5, cell.z + 0.5);
  const frontFloorFace = (cell: Cell): any =>
    site.axis === 'x' ? new Vec3(cell.x + 0.5, cell.y, plane - 0.5) : new Vec3(plane - 0.5, cell.y, cell.z + 0.5);

  const castCell = async (cell: Cell, stand: { x: number; y: number; z: number }): Promise<string> => {
    // 自动拾取等反射可能在浇筑中途把身体带走；每次倒之前先回到站位。
    const ensureStand = async (): Promise<void> => {
      const p = bot.entity?.position;
      if (p == null) return;
      if (Math.hypot(p.x - stand.x, p.y - stand.y, p.z - stand.z) <= 2.5) return;
      await walkTo(bot, stand, context);
    };
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (context.signal.aborted) throw new Error('aborted');
      if (stripNamespace(blockAt(bot, cell)?.name) === 'obsidian') return '';
      if (stripNamespace(blockAt(bot, cell)?.name) !== 'lava') {
        await ensureStand();
        if (!(await equip(bot, ['lava_bucket']))) return '缺少岩浆桶';
        await waitTicks(bot, 2);
        try {
          await bot.lookAt(backFace(cell), true);
          bot.activateItem();
        } catch {
          return '倒岩浆失败';
        }
        for (let i = 0; i < 8; i += 1) {
          await waitTicks(bot, 1);
          if (stripNamespace(blockAt(bot, cell)?.name) === 'lava') break;
        }
        if (stripNamespace(blockAt(bot, cell)?.name) !== 'lava') continue;
      }
      // 岩浆源已就位，立刻用副手倒水：水倒进前格地板，横向流进岩浆源。
      await ensureStand();
      if (!(await equipOffhandWater(bot))) {
        const refilled = await pickWaterOffhand(bot, cell);
        if (!(await equipOffhandWater(bot))) {
          const bag = inventoryItems(bot)
            .map((it) => `${stripNamespace(it?.name)}x${it?.count}`)
            .join(',');
          return `缺少水桶（补舀=${refilled}，背包 ${bag || '空'}，副手 ${stripNamespace(offhandItem(bot)?.name) || '空'}）`;
        }
      }
      try {
        await bot.lookAt(frontFloorFace(cell), true);
        bot.activateItem(true);
      } catch {
        return '倒水失败';
      }
      for (let i = 0; i < 20; i += 1) {
        await waitTicks(bot, 2);
        if (stripNamespace(blockAt(bot, cell)?.name) === 'obsidian') return '';
      }
    }
    return `浇筑没成功（当前 ${stripNamespace(blockAt(bot, cell)?.name) || '未知'}）`;
  };

  if (!(await equipOffhandWater(bot))) return '缺少水桶（副手放不进去）';
  for (const [dx, dy] of cells) {
    const cell = cellOf(site, dx, dy);
    if (stripNamespace(blockAt(bot, cell)?.name) === 'obsidian') {
      context.checkpoint({ phase: 'cast', site, index: dy * 4 + dx });
      continue;
    }
    const stand = standPoint(cell);
    const h = Math.max(0, cell.dy - 1);
    if (h > 0) {
      // 机器人正站在台阶位置时放不了方块：先退后两格，再砌台阶。
      const staging =
        site.axis === 'x' ? { x: stand.x, y: groundY, z: stand.z - 2 } : { x: stand.x - 2, y: groundY, z: stand.z };
      await walkTo(bot, staging, context);
      await buildStairs(bot, site, stand, h);
    }
    await walkTo(bot, stand, context);
    const floorProblem = await placeFrontFloor(bot, site, cell);
    if (floorProblem !== '') return `(${cell.x},${cell.y},${cell.z}) ${floorProblem}`;
    const problem = await castCell(cell, stand);
    if (problem !== '') return `(${cell.x},${cell.y},${cell.z}) ${problem}`;
    await pickWaterOffhand(bot, cell);
    context.checkpoint({ phase: 'cast', site, index: dy * 4 + dx });
  }
  return '';
}

/**
 * 浇筑几何（社区标准做法）：背墙 + 门框层实体（外侧墙/四角/内部核心），
 * 10 个门框格是只在正面开口的一格深坑。坑的其余五面由模具或地面挡住，
 * 正面开口只为让机器人看得见、点得中；岩浆和水的倾倒见 castCells。
 */
async function buildOpenCast(bot: any, site: PortalSite, context: ActionContext): Promise<string> {
  const back = backingSite(site);
  const place = async (target: PortalSite, dx: number, dy: number): Promise<string> => {
    const cell = cellOf(target, dx, dy);
    await ensureReach(bot, target, cell, context);
    const current = blockAt(bot, cell);
    if (current != null && isSolid(current) && !isLiquidName(stripNamespace(current.name))) return '';
    if (!(await equip(bot, MOLD_NAMES))) return '没有模具方块';
    return placeAt(bot, target, cell);
  };

  // 背墙先立：它是倒岩浆时的点击面。
  for (let dy = 0; dy <= 4; dy += 1) {
    for (let dx = 0; dx <= 3; dx += 1) {
      const problem = await place(back, dx, dy);
      if (problem !== '') return `背墙放不上：${problem}`;
    }
  }
  // 外侧墙挡住两侧柱的外侧。
  for (let dy = 0; dy <= 4; dy += 1) {
    for (const dx of [-1, 4]) {
      const problem = await place(site, dx, dy);
      if (problem !== '') return `外侧墙放不上：${problem}`;
    }
  }
  // 四角给侧柱当底/顶。
  for (const [dx, dy] of [
    [0, 0],
    [3, 0],
    [0, 4],
    [3, 4],
  ]) {
    const problem = await place(site, dx, dy);
    if (problem !== '') return `角部放不上：${problem}`;
  }

  // 底排先浇：它上面的核心坑此时还是空气，岩浆不会上流；正面倒水也不受影响。
  const bottomProblem = await castCells(bot, site, context, [
    [1, 0],
    [2, 0],
  ]);
  if (bottomProblem !== '') return bottomProblem;

  // 底排成黑曜石后，核心第一层才有下方支撑；核心同时挡住侧柱内侧、给顶排当底。
  for (let dy = 1; dy <= 3; dy += 1) {
    for (const dx of [1, 2]) {
      const problem = await place(site, dx, dy);
      if (problem !== '') return `核心放不上：${problem}`;
    }
  }

  const castProblem = await castCells(bot, site, context, FRAME_CELLS);
  if (castProblem !== '') return castProblem;

  // 拆模具：门框层的模具全拆；背墙只拆开口正后方看得见的部分，
  // 藏在黑曜石后面的土不影响门，也不可达。
  for (let dy = 0; dy <= 4; dy += 1) {
    for (const dx of [-1, 4]) {
      await ensureReach(bot, site, cellOf(site, dx, dy), context);
      await digCell(bot, cellOf(site, dx, dy), context);
    }
  }
  for (const [dx, dy] of [
    [0, 0],
    [3, 0],
    [0, 4],
    [3, 4],
  ]) {
    await ensureReach(bot, site, cellOf(site, dx, dy), context);
    await digCell(bot, cellOf(site, dx, dy), context);
  }
  for (let dy = 1; dy <= 3; dy += 1) {
    for (const dx of [1, 2]) {
      await ensureReach(bot, site, cellOf(site, dx, dy), context);
      await digCell(bot, cellOf(site, dx, dy), context);
    }
  }
  // 门正前方的前格地板和台阶也拆掉。
  const plane = site.axis === 'x' ? site.origin.z : site.origin.x;
  for (let dy = 0; dy <= 4; dy += 1) {
    for (let dx = -1; dx <= 4; dx += 1) {
      for (let d = 1; d <= 5; d += 1) {
        const c = cellOf(site, dx, dy);
        const pos = site.axis === 'x' ? { x: c.x, y: c.y, z: plane - d } : { x: plane - d, y: c.y, z: c.z };
        const b = blockAt(bot, pos);
        if (b == null || !isSolid(b) || stripNamespace(b.name) === 'obsidian') continue;
        await ensureReach(bot, site, c, context);
        await digCell(bot, pos, context);
      }
    }
  }
  for (const [dx, dy] of OPENING_CELLS) {
    await digCell(bot, cellOf(back, dx, dy), context);
  }
  return '';
}

async function lightPortal(bot: any, site: PortalSite, context: ActionContext): Promise<boolean> {
  if (!(await equip(bot, ['flint_and_steel']))) return false;
  await waitTicks(bot, 2);
  if (stripNamespace(bot.heldItem?.name) !== 'flint_and_steel') return false;
  const candidates = [...FRAME_CELLS].filter(([, dy]) => dy <= 1);
  for (const [dx, dy] of candidates) {
    const cell = cellOf(site, dx, dy);
    const block = blockAt(bot, cell);
    if (block == null) continue;
    await ensureReach(bot, site, cell, context);
    try {
      // 真机验证：点火用 activateBlock（默认朝上点黑曜石），activateItem 不生效。
      const lit = await Promise.race([
        bot.activateBlock(block).then(
          () => true,
          () => false,
        ),
        sleep(3_000).then(() => false),
      ]);
      if (!lit) continue;
    } catch {
      continue;
    }
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await waitTicks(bot, 2);
      for (const [ox, oy] of OPENING_CELLS) {
        if (stripNamespace(blockAt(bot, cellOf(site, ox, oy))?.name) === 'nether_portal') return true;
      }
    }
  }
  return false;
}

async function enterPortal(bot: any, site: PortalSite, context: ActionContext): Promise<boolean> {
  const center = cellOf(site, 1, 1);
  // 先到门前的地面（不是开口那层，否则目标在空中站不住）。
  const front =
    site.axis === 'x'
      ? { x: center.x + 0.5, y: site.origin.y, z: center.z - 1.5 }
      : { x: center.x - 1.5, y: site.origin.y, z: center.z + 0.5 };
  const nav = navigatorFor(bot);
  try {
    if (nav.available) {
      await nav.goto(new goals.GoalNear(front.x, front.y, front.z, 1), context, { timeoutMs: 8_000 });
    }
  } catch {
    // 走不到门前也继续尝试前进。
  }
  try {
    await bot.lookAt(new Vec3(center.x + 0.5, center.y + 1, center.z + 0.5), true);
    bot.setControlState?.('forward', true);
  } catch {
    // 没有控制器就退回等待。
  }
  try {
    for (let attempt = 0; attempt < 80; attempt += 1) {
      if (context.signal.aborted) break;
      const dimension = stripNamespace(bot.game?.dimension);
      if (dimension === 'the_nether' || dimension === 'nether') return true;
      const pos = bot.entity?.position;
      const target = site.axis === 'x' ? center.z + 0.5 : center.x + 0.5;
      const current = site.axis === 'x' ? pos?.z : pos?.x;
      const distance = current == null ? 99 : Math.abs(current - target);
      try {
        // 到门平面附近就停住，站在紫块里等 4 秒；不能一路冲过去。
        bot.setControlState?.('forward', distance > 0.7);
        bot.setControlState?.('jump', distance > 0.7 && attempt % 3 === 0);
      } catch {
        // 没控制器就算了。
      }
      await waitTicks(bot, 3);
    }
    return false;
  } finally {
    try {
      bot.setControlState?.('forward', false);
      bot.setControlState?.('jump', false);
    } catch {
      // 没控制器就算了。
    }
  }
}

/**
 * 主流程。checkpoint 里有 site 就从那个场地继续（先读世界，幂等）。
 */
export async function buildNetherPortal(
  bot: any,
  context: ActionContext,
  radius: number,
  checkpoint?: PortalCheckpoint,
): Promise<string> {
  const dimensionProblem = portalDimensionProblem(bot);
  if (dimensionProblem !== '') return dimensionProblem;
  await waitForGround(bot);
  const site = checkpoint?.site ?? selectPortalSite(bot, radius);
  if (site == null) return `附近 ${radius} 格没找到 4×5 的平整实心场地。`;
  if (checkpoint?.site == null) {
    const materialProblem = portalMaterialProblem(bot);
    if (materialProblem !== '') return materialProblem;
    context.checkpoint({ phase: 'site', site });
  }

  await standNearSite(bot, site, context);
  try {
    if (countInventoryByName(bot, ['obsidian']) >= 10) {
      // 有现成黑曜石：直接摆框，最可靠。
      const frameProblem = await buildObsidianFrame(bot, site, context);
      if (frameProblem !== '')
        return `${frameProblem}；场地 (${site.origin.x},${site.origin.y},${site.origin.z}) 已保留`;
    } else {
      const castProblem = await buildOpenCast(bot, site, context);
      if (castProblem !== '') return `${castProblem}；场地 (${site.origin.x},${site.origin.y},${site.origin.z}) 已保留`;
    }
  } catch (error) {
    return `建门中断：${error instanceof Error ? error.message : String(error)}；场地 (${site.origin.x},${site.origin.y},${site.origin.z}) 已保留，可再次调用续做`;
  }
  if (!(await lightPortal(bot, site, context))) {
    return `10 格黑曜石已就位，但打火石没能点亮；检查门框是否完整，或自己用 useBlock 点一次`;
  }
  const entered = await enterPortal(bot, site, context);
  const frame = cellOf(site, 1, 0);
  if (!entered) {
    return `下界门已点亮在 (${frame.x},${frame.y},${frame.z})，但没等到传送；走进门内等待传送即可`;
  }
  return `下界门已点亮并进入下界：门框在 (${frame.x},${frame.y},${frame.z})，开口中心 (${site.origin.x + 1},${site.origin.y + 1},${site.origin.z + 1})`;
}

/** stop：收水、停手，不拆已成的 obsidian。 */
export async function stopNetherPortal(bot: any, checkpoint?: PortalCheckpoint): Promise<string> {
  navigatorFor(bot).stop();
  try {
    bot.stopDigging?.();
  } catch {
    // 没在挖就算了。
  }
  const site = checkpoint?.site;
  if (site != null) {
    await pickWaterNear(bot, cellOf(site, 1, 4));
  }
  const at = site == null ? '' : `（场地 ${site.origin.x},${site.origin.y},${site.origin.z}）`;
  return `建门已停手${at}；已生成的 obsidian 保留，可再次调用续做`;
}
