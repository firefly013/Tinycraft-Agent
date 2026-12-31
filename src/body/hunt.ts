/**
 * 狩猎准入：目标必须是干燥的食物物种，路线必须全程干燥且不需要挖/放方块。
 *
 * 规则只读当前世界状态，不猜安全默认：
 *   - 食物列表来自 vanilla_data 的行为分类（山羊是 passive，不在食物表）；
 *   - 目标属于食物列表、不是威胁、不在水中才进入路线预检；
 *   - 每个路线节点的脚格与头格都必须明确不是水/流动水/含水方块，读不到方块按不合格处理；
 *   - 空成功路径不直接当作已到达也不直接等同于不可达：单独做近身可达性判断
 *     （baritone 预检的路线节点是取整后的脚格方块坐标，GoalNear 在取整坐标上判三维距离；
 *     空路径没有引擎起点节点可用，按双方脚格 floor 的三维距离 ≤ 近战距离、双方脚/头格
 *     干燥且脚格水平线与眼到眼视线无方块阻挡；被围栏隔开等才拒绝，不猜半高方块偏移）；
 *   - 只有寻路预检明确成功且整条路线满足规则，目标才合格；预检作废（取消/世界变化）
 *     与真实不可达分开表达，调用方不得把作废当成目标不可达。
 */
import { finitePosition } from '../shared/live_state.ts';
import {
  hasVanillaLineOfSight,
  isInWaterAt,
  mobEyeHeight,
  playerEyeHeight,
  type MobSighting,
  type ThreatBotLike,
} from './threat.ts';
import { vanillaMobData } from './vanilla_data.ts';

/** 近战攻击距离：GoalNear 预检半径与空路径近身可达判定共用同一数值。 */
export const HUNT_MELEE_RANGE = 3;

export interface HuntPathNode {
  x: number;
  y: number;
  z: number;
  toBreak?: readonly unknown[];
  toPlace?: readonly unknown[];
}

export interface HuntPathResult {
  status: 'success' | 'noPath' | 'timeout' | 'partial' | 'cancelled';
  path: readonly HuntPathNode[];
}

/** 食物列表（按 vanilla_data 行为分类，山羊等 passive 生物不在其中）。 */
function isFoodSpecies(name: string): boolean {
  return vanillaMobData(name)?.category === 'food';
}

/** 狩猎候选：食物物种、不是威胁、明确不在水中（水状态未知不当作干燥）。 */
export function isHuntCandidate(target: MobSighting): boolean {
  if (target == null || typeof target !== 'object') return false;
  if (target.threat === true) return false;
  if (target.inWater !== false) return false;
  return isFoodSpecies(target.name);
}

function hasBreakOrPlace(node: HuntPathNode): boolean {
  for (const value of [node.toBreak, node.toPlace]) {
    if (value == null) continue;
    if (!Array.isArray(value)) return true;
    if (value.length > 0) return true;
  }
  return false;
}

/**
 * 空成功路径的近身可达性：空路径本身不是“已到达”的证明，也不代表目标不可达。
 * baritone 的 GoalNear 在取整脚格方块坐标上判三维欧氏距离 ≤ 半径；空路径没有引擎
 * 起点节点可用，这里同样用双方脚格 floor 坐标计算距离（不保留 pathfinder 时代对半高
 * 方块起点猜 y+1 的偏移：真实预检路线包含引擎自己的起点节点，由逐节点检查覆盖；
 * 空路径兜底不猜未知偏移，拿不准就不放行）。再要求双方脚/头格明确干燥、脚格水平线
 * 与眼到眼视线无方块碰撞阻挡（复用威胁判定的方块/视线适配）；方块/视线读不到一律不合格。
 */
function meleeReachAllowed(bot: ThreatBotLike, target: MobSighting): boolean {
  const self = finitePosition(bot.entity?.position);
  const prey = finitePosition(target.position);
  if (self == null || prey == null) return false;
  const distance = Math.hypot(
    Math.floor(prey.x) - Math.floor(self.x),
    Math.floor(prey.y) - Math.floor(self.y),
    Math.floor(prey.z) - Math.floor(self.z),
  );
  if (distance > HUNT_MELEE_RANGE) return false;
  if (isInWaterAt(bot, self) !== false || isInWaterAt(bot, prey) !== false) return false;
  const footLine = hasVanillaLineOfSight(
    bot,
    { x: self.x, y: self.y + 0.5, z: self.z },
    { x: prey.x, y: prey.y + 0.5, z: prey.z },
  );
  if (footLine !== true) return false;
  const selfEyeHeight = playerEyeHeight(bot.entity);
  const preyEyeHeight = mobEyeHeight(target);
  if (selfEyeHeight == null || preyEyeHeight == null) return false;
  const selfEye = { x: self.x, y: self.y + selfEyeHeight, z: self.z };
  const preyEye = { x: prey.x, y: prey.y + preyEyeHeight, z: prey.z };
  return hasVanillaLineOfSight(bot, selfEye, preyEye) === true;
}

/**
 * 从某个站位（路线终点）复核近身可达：把自身位置投影到终点块中心，沿用原 bot 的
 * 方块读取与眼高，复用同一套视线/干燥/围栏判定，终点与目标之间被挡住（如围栏）会被拒。
 */
function meleeReachAllowedAt(
  bot: ThreatBotLike,
  point: { x: number; y: number; z: number },
  target: MobSighting,
): boolean {
  const blockAt = typeof bot.blockAt === 'function' ? bot.blockAt.bind(bot) : undefined;
  const projected: ThreatBotLike = {
    ...(bot.game == null ? {} : { game: bot.game }),
    ...(bot.registry == null ? {} : { registry: bot.registry }),
    entity: {
      ...(bot.entity ?? {}),
      position: { x: point.x + 0.5, y: point.y, z: point.z + 0.5 },
    },
    ...(blockAt == null ? {} : { blockAt }),
  };
  return meleeReachAllowed(projected, target);
}

/**
 * 路线规则：自身或目标位置读不到一律不合格；空路径或起点已在近战范围内（baritone 起点
 * 已满足 GoalNear 时会返回只含起点或几个近身起点的成功路径）仍要走近身可达检查
 * （视线/围栏/眼高）；其余路线节点（baritone 预检输出的脚格方块节点，含起点与终点）
 * 不挖不放、脚/头格明确干燥，终点必须在近战距离内，并从终点站位复核近身可达；
 * 读不到方块一律不合格。
 */
export function pathMeetsHuntRules(bot: ThreatBotLike, path: readonly HuntPathNode[], target: MobSighting): boolean {
  if (!Array.isArray(path)) return false;
  if (target == null || typeof target !== 'object') return false;
  const self = finitePosition(bot.entity?.position);
  const prey = finitePosition(target.position);
  if (self == null || prey == null) return false;
  for (const node of path) {
    if (node == null || typeof node !== 'object') return false;
    if (hasBreakOrPlace(node)) return false;
    // isInWaterAt 返回 null 表示方块读不到；只有明确的 false 才代表干燥。
    if (isInWaterAt(bot, { x: node.x, y: node.y, z: node.z }) !== false) return false;
  }
  if (path.length === 0) return meleeReachAllowed(bot, target);
  const startDistance = Math.hypot(
    Math.floor(prey.x) - Math.floor(self.x),
    Math.floor(prey.y) - Math.floor(self.y),
    Math.floor(prey.z) - Math.floor(self.z),
  );
  const last = path[path.length - 1]!;
  // 非空路线无论起点是否已在近战范围，终点都必须在近战距离内。
  const endDistance = Math.hypot(
    Math.floor(prey.x) - Math.floor(last.x),
    Math.floor(prey.y) - Math.floor(last.y),
    Math.floor(prey.z) - Math.floor(last.z),
  );
  if (endDistance > HUNT_MELEE_RANGE) return false;
  // 终点在近战距离内，仍要确认从终点站位到目标无围栏/实体阻挡且双方干燥。
  const reachableAtEnd = meleeReachAllowedAt(bot, last, target);
  if (!reachableAtEnd) return false;
  // 起点已在 GoalNear 半径内：引擎可能只返回起点节点（零移动），不能因此跳过
  // 当前站位的围栏/视线复核——真正要开打的是当前位置。
  if (startDistance <= HUNT_MELEE_RANGE) return meleeReachAllowed(bot, target);
  return true;
}

/** 路线预检函数：可以是同步结果，也可以是跨片异步搜索（可接收取消信号）。 */
export type HuntPathProbe = (target: MobSighting, signal?: AbortSignal) => HuntPathResult | Promise<HuntPathResult>;

/** 狩猎准入判定：允许 / 明确拒绝 / 预检作废（取消、世界变化等，不代表目标不可达）。 */
export type HuntTargetVerdict = 'allowed' | 'rejected' | 'cancelled';

/**
 * 目标在候选与路线预检两层都合格才可狩猎：
 * 候选层先拒绝（不探测路线），预检状态不是 success 或路线违规则 rejected；
 * 预检返回 cancelled 或 signal 中止则 cancelled（调用方不得据此放弃目标）。
 */
export async function evaluateHuntTargetVerdict(
  bot: ThreatBotLike,
  target: MobSighting,
  probe: HuntPathProbe,
  signal?: AbortSignal,
): Promise<HuntTargetVerdict> {
  if (signal?.aborted) return 'cancelled';
  if (!isHuntCandidate(target)) return 'rejected';
  const result = await probe(target, signal);
  if (signal?.aborted) return 'cancelled';
  if (result == null) return 'rejected';
  if (result.status === 'cancelled') return 'cancelled';
  if (result.status !== 'success') return 'rejected';
  return pathMeetsHuntRules(bot, result.path, target) ? 'allowed' : 'rejected';
}

/** 目标在候选与路线预检两层都合格才可狩猎（布尔入口：作废同样不算合格）。 */
export async function evaluateHuntTarget(
  bot: ThreatBotLike,
  target: MobSighting,
  probe: HuntPathProbe,
  signal?: AbortSignal,
): Promise<boolean> {
  return (await evaluateHuntTargetVerdict(bot, target, probe, signal)) === 'allowed';
}

/** 狩猎准入的唯一过滤入口：扫描武装与追猎执行体共用，避免两处各拼一套条件。 */
export async function huntTargets(
  bot: ThreatBotLike,
  targets: readonly MobSighting[],
  probe: HuntPathProbe,
  signal?: AbortSignal,
): Promise<MobSighting[]> {
  const out: MobSighting[] = [];
  for (const target of targets) {
    if (signal?.aborted) break;
    if (await evaluateHuntTarget(bot, target, probe, signal)) out.push(target);
  }
  return out;
}
