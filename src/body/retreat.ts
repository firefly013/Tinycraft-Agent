/**
 * 安全撤退：候选点规划、受控行走与逃跑循环。
 *
 * 纯逻辑模块：不依赖 mineflayer，地形、敌对目标、行走器与观测出口通过窄接口
 * 注入。候选点按“方位 × 距离阶梯”取样，再用实时方块解析真实可站立干点，
 * 全局按安全间距排序；方向本身不淘汰，某个距离点不合格只淘汰该点。行走一次
 * 只设一个精确目标，到达/超时/无路/中止都先停稳再分类或尝试下一候选。
 */
import { isHealthDrop } from '../shared/body.ts';
import { safeDistanceFor } from './threat.ts';
import { hazardOf, isLiquidBlock } from './hazards.ts';

export interface RetreatPoint {
  x: number;
  y: number;
  z: number;
}

export interface RetreatHostile {
  name: string;
  position: RetreatPoint;
  /** 可选目标实体/属性来源；缺失时安全距离回退原版默认数据，无数据按未知处理。 */
  entity?: unknown;
}

export interface RetreatBlockLike {
  name?: unknown;
  boundingBox?: unknown;
  liquid?: unknown;
}

export type RetreatBlockAt = (x: number, y: number, z: number) => RetreatBlockLike | null;

export interface RetreatHeightWindow {
  up: number;
  down: number;
}

export interface RetreatConfig {
  bearings: number;
  distances: readonly number[];
  heightWindow: RetreatHeightWindow;
  walkTimeoutMs: number;
}

export type RetreatOptions = Partial<Omit<RetreatConfig, 'heightWindow'>> & {
  heightWindow?: Partial<RetreatHeightWindow>;
};

export const DEFAULT_RETREAT_CONFIG: RetreatConfig = {
  bearings: 12,
  distances: [48, 32, 24, 16, 12, 8, 4, 2],
  heightWindow: { up: 3, down: 4 },
  walkTimeoutMs: 6000,
};

export function retreatPointKey(point: RetreatPoint): string {
  return `${point.x},${point.y},${point.z}`;
}

function positiveInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 1 ? Math.floor(value) : fallback;
}

function nonNegativeInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}

export function resolveRetreatConfig(options: RetreatOptions = {}): RetreatConfig {
  const bearings = positiveInt(options.bearings, DEFAULT_RETREAT_CONFIG.bearings);
  const rawDistances = options.distances ?? DEFAULT_RETREAT_CONFIG.distances;
  const distances = [
    ...new Set(
      [...rawDistances].filter(
        (distance): distance is number => typeof distance === 'number' && Number.isFinite(distance) && distance > 0,
      ),
    ),
  ].sort((a, b) => b - a);
  const heightWindow: RetreatHeightWindow = {
    up: nonNegativeInt(options.heightWindow?.up, DEFAULT_RETREAT_CONFIG.heightWindow.up),
    down: nonNegativeInt(options.heightWindow?.down, DEFAULT_RETREAT_CONFIG.heightWindow.down),
  };
  const walkTimeoutMs =
    typeof options.walkTimeoutMs === 'number' && Number.isFinite(options.walkTimeoutMs) && options.walkTimeoutMs > 0
      ? options.walkTimeoutMs
      : DEFAULT_RETREAT_CONFIG.walkTimeoutMs;
  return {
    bearings,
    distances: distances.length > 0 ? distances : [...DEFAULT_RETREAT_CONFIG.distances],
    heightWindow,
    walkTimeoutMs,
  };
}

/**
 * 到所有敌对目标的距离减各自安全距离后的最小值；没有敌对目标时无穷大。
 * 任一目标的安全距离未知（safeDistanceFor === null）时返回负无穷，不判安全。
 */
export function safetyMarginAt(position: RetreatPoint, hostiles: readonly RetreatHostile[]): number {
  let margin = Number.POSITIVE_INFINITY;
  for (const hostile of hostiles) {
    const safe = safeDistanceFor(hostile.name, hostile.entity);
    if (safe == null) return Number.NEGATIVE_INFINITY;
    const value =
      Math.hypot(hostile.position.x - position.x, hostile.position.y - position.y, hostile.position.z - position.z) -
      safe;
    if (value < margin) margin = value;
  }
  return margin;
}

function isUnsafeBlock(block: RetreatBlockLike): boolean {
  return isLiquidBlock(block) || hazardOf(block.name) != null;
}

/** 脚格/头格可容身、支撑格是实体，且三格都不是液体或危险方块。读不到就不可用。 */
export function isStandableDryPoint(blockAt: RetreatBlockAt, point: RetreatPoint): boolean {
  try {
    const foot = blockAt(point.x, point.y, point.z);
    const head = blockAt(point.x, point.y + 1, point.z);
    const support = blockAt(point.x, point.y - 1, point.z);
    if (foot == null || head == null || support == null) return false;
    if (foot.boundingBox !== 'empty' || head.boundingBox !== 'empty' || support.boundingBox !== 'block') {
      return false;
    }
    if (isUnsafeBlock(foot) || isUnsafeBlock(head) || isUnsafeBlock(support)) return false;
    return true;
  } catch {
    // 区块不可读或方块查询失败：按不可用处理，绝不猜成可站立干点。
    return false;
  }
}

export function resolveStandableDryPoint(
  blockAt: RetreatBlockAt,
  column: { x: number; z: number; referenceY: number },
  heightWindow: RetreatHeightWindow = DEFAULT_RETREAT_CONFIG.heightWindow,
): RetreatPoint | null {
  const baseY = Math.floor(column.referenceY);
  const up = nonNegativeInt(heightWindow.up, DEFAULT_RETREAT_CONFIG.heightWindow.up);
  const down = nonNegativeInt(heightWindow.down, DEFAULT_RETREAT_CONFIG.heightWindow.down);
  const maxOffset = Math.max(up, down);
  for (let distance = 0; distance <= maxOffset; distance += 1) {
    if (distance === 0) {
      const point = { x: column.x, y: baseY, z: column.z };
      if (isStandableDryPoint(blockAt, point)) return point;
      continue;
    }
    if (distance <= up) {
      const point = { x: column.x, y: baseY + distance, z: column.z };
      if (isStandableDryPoint(blockAt, point)) return point;
    }
    if (distance <= down) {
      const point = { x: column.x, y: baseY - distance, z: column.z };
      if (isStandableDryPoint(blockAt, point)) return point;
    }
  }
  return null;
}

export type CandidateStatus = 'eligible' | 'no-standable-point' | 'not-improving' | 'previously-failed';

export interface RetreatCandidate {
  bearingIndex: number;
  bearingDegrees: number;
  dx: number;
  dz: number;
  distanceIndex: number;
  requestedDistance: number;
  point: RetreatPoint | null;
  margin: number | null;
  displacement: number | null;
  status: CandidateStatus;
}

export interface RetreatPlan {
  self: RetreatPoint;
  currentMargin: number;
  candidates: readonly RetreatCandidate[];
  ranked: readonly RetreatCandidate[];
}

export function planRetreat(input: {
  self: RetreatPoint;
  hostiles: readonly RetreatHostile[];
  blockAt: RetreatBlockAt;
  failedPoints?: ReadonlySet<string>;
  options?: RetreatOptions;
}): RetreatPlan {
  const config = resolveRetreatConfig(input.options);
  const self = input.self;
  const currentMargin = safetyMarginAt(self, input.hostiles);
  const referenceY = Math.floor(self.y);
  const candidates: RetreatCandidate[] = [];

  for (let bearingIndex = 0; bearingIndex < config.bearings; bearingIndex += 1) {
    const angle = (Math.PI * 2 * bearingIndex) / config.bearings;
    const dx = Math.cos(angle);
    const dz = Math.sin(angle);
    const bearingDegrees = (360 * bearingIndex) / config.bearings;
    for (let distanceIndex = 0; distanceIndex < config.distances.length; distanceIndex += 1) {
      const requestedDistance = config.distances[distanceIndex]!;
      const columnX = Math.floor(self.x + dx * requestedDistance);
      const columnZ = Math.floor(self.z + dz * requestedDistance);
      const point = resolveStandableDryPoint(
        input.blockAt,
        { x: columnX, z: columnZ, referenceY },
        config.heightWindow,
      );
      if (point == null) {
        candidates.push({
          bearingIndex,
          bearingDegrees,
          dx,
          dz,
          distanceIndex,
          requestedDistance,
          point: null,
          margin: null,
          displacement: null,
          status: 'no-standable-point',
        });
        continue;
      }
      const center = { x: point.x + 0.5, y: point.y, z: point.z + 0.5 };
      const margin = safetyMarginAt(center, input.hostiles);
      const displacement = Math.hypot(center.x - self.x, center.y - self.y, center.z - self.z);
      let status: CandidateStatus;
      if (margin <= currentMargin) status = 'not-improving';
      else if (input.failedPoints?.has(retreatPointKey(point))) status = 'previously-failed';
      else status = 'eligible';
      candidates.push({
        bearingIndex,
        bearingDegrees,
        dx,
        dz,
        distanceIndex,
        requestedDistance,
        point,
        margin,
        displacement,
        status,
      });
    }
  }

  const sorted = candidates
    .filter((candidate) => candidate.status === 'eligible')
    .sort(
      (a, b) =>
        (b.margin ?? Number.NEGATIVE_INFINITY) - (a.margin ?? Number.NEGATIVE_INFINITY) ||
        (b.displacement ?? Number.NEGATIVE_INFINITY) - (a.displacement ?? Number.NEGATIVE_INFINITY) ||
        a.bearingIndex - b.bearingIndex ||
        a.distanceIndex - b.distanceIndex,
    );
  const seen = new Set<string>();
  const ranked: RetreatCandidate[] = [];
  for (const candidate of sorted) {
    const key = retreatPointKey(candidate.point!);
    if (seen.has(key)) continue;
    seen.add(key);
    ranked.push(candidate);
  }

  return { self, currentMargin, candidates, ranked };
}

export interface RetreatWalker {
  gotoExact(target: RetreatPoint): Promise<void>;
  /** 停手并等停稳；timeoutMs 由撤退循环显式传入（与当前 walkTimeoutMs 同一配置，无隐藏默认）。 */
  stop(timeoutMs: number): Promise<void>;
}

export type RetreatOutcome = 'safe' | 'no-way' | 'unknown' | 'aborted';
export type WalkOutcome = 'reached' | 'advanced' | 'failed' | 'aborted';
export type WalkStoppedBy = 'resolved' | 'rejected' | 'timeout' | 'aborted';
export type WalkFailure =
  'no-path' | 'walker-error' | 'not-standable' | 'no-improvement' | 'stop-failed' | 'health-drop';

export type RetreatObservation =
  | {
      event: 'round.start';
      round: number;
      self: RetreatPoint;
      hostileCount: number;
      nearest: { name: string; distance: number } | null;
      /** 安全间距；威胁未知且无任何已知敌对时为 null（不可作为安全依据）。 */
      currentMargin: number | null;
      /** 本轮威胁状态是否已知；false 时不判安全，只按已知敌对继续撤离。 */
      threatsKnown: boolean;
    }
  | {
      event: 'candidate';
      round: number;
      bearingIndex: number;
      bearingDegrees: number;
      requestedDistance: number;
      point: RetreatPoint | null;
      margin: number | null;
      displacement: number | null;
      currentMargin: number;
      status: CandidateStatus;
    }
  | {
      event: 'walk';
      round: number;
      target: RetreatPoint;
      outcome: WalkOutcome;
      stoppedBy: WalkStoppedBy;
      failure: WalkFailure | null;
      error: string | null;
      from: RetreatPoint | null;
      to: RetreatPoint | null;
      displacement: number | null;
      elapsedMs: number;
      marginBefore: number;
      marginAfter: number;
    }
  | {
      event: 'round.end';
      round: number;
      result: 'advanced' | 'safe' | 'no-way' | 'unknown' | 'aborted';
      chosen: RetreatPoint | null;
    }
  | {
      event: 'retreat.end';
      outcome: RetreatOutcome;
      rounds: number;
      self: RetreatPoint | null;
    };

export interface RetreatDeps {
  selfPosition(): RetreatPoint | null;
  hostiles(): readonly RetreatHostile[];
  /**
   * 与最近一次 hostiles() 对应的威胁状态是否已知（默认 true）。
   * false 表示扫描失败/不可知：可以继续躲开已知敌对，但不得输出 safe（按 unknown 收口）。
   */
  threatsKnown?(): boolean;
  blockAt: RetreatBlockAt;
  walker: RetreatWalker;
  observe?(observation: RetreatObservation): void;
}

type WalkSettlement =
  { kind: 'resolved' } | { kind: 'rejected'; error: unknown } | { kind: 'timeout' } | { kind: 'aborted' };

function copyPoint(point: RetreatPoint): RetreatPoint {
  return { x: point.x, y: point.y, z: point.z };
}

function nearestHostile(
  self: RetreatPoint,
  hostiles: readonly RetreatHostile[],
): { name: string; distance: number } | null {
  let nearest: { name: string; distance: number } | null = null;
  for (const hostile of hostiles) {
    const distance = Math.hypot(hostile.position.x - self.x, hostile.position.y - self.y, hostile.position.z - self.z);
    if (nearest == null || distance < nearest.distance) nearest = { name: hostile.name, distance };
  }
  return nearest;
}

function errorName(error: unknown): string {
  if (error instanceof Error) return error.name;
  if (error != null && typeof error === 'object' && 'name' in error) {
    return String((error as { name?: unknown }).name ?? '');
  }
  return '';
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function runControlledWalk(
  walker: RetreatWalker,
  target: RetreatPoint,
  signal: AbortSignal,
  walkTimeoutMs: number,
): Promise<WalkSettlement> {
  if (signal.aborted) return Promise.resolve({ kind: 'aborted' });
  return new Promise<WalkSettlement>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (settlement: WalkSettlement): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      signal.removeEventListener('abort', onAbort);
      resolve(settlement);
    };
    const onAbort = (): void => finish({ kind: 'aborted' });
    signal.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => finish({ kind: 'timeout' }), walkTimeoutMs);
    try {
      const result = walker.gotoExact(target);
      // 立即挂上拒绝处理：超时/中止后原 goto 迟到拒绝也不能变成未处理拒绝。
      Promise.resolve(result).then(
        () => finish({ kind: 'resolved' }),
        (error: unknown) => finish({ kind: 'rejected', error }),
      );
    } catch (error) {
      finish({ kind: 'rejected', error });
    }
  });
}

export async function runSafeRetreat(
  deps: RetreatDeps,
  signal: AbortSignal,
  options: RetreatOptions = {},
): Promise<RetreatOutcome> {
  const config = resolveRetreatConfig(options);
  const failedPoints = new Set<string>();
  let round = 0;
  let lastSelf: RetreatPoint | null = null;

  const emit = (observation: RetreatObservation): void => {
    if (deps.observe == null) return;
    try {
      deps.observe(observation);
    } catch {
      // 观测旁路失败（日志/回调异常）不影响逃跑动作与停稳清理。
    }
  };

  const emitEnd = (outcome: RetreatOutcome): RetreatOutcome => {
    emit({
      event: 'retreat.end',
      outcome,
      rounds: round,
      self: lastSelf == null ? null : copyPoint(lastSelf),
    });
    return outcome;
  };

  for (;;) {
    if (signal.aborted) return emitEnd('aborted');

    const selfRaw = deps.selfPosition();
    if (selfRaw == null) return emitEnd('no-way');
    const self = copyPoint(selfRaw);
    lastSelf = self;
    round += 1;
    const hostiles = [...deps.hostiles()];
    const threatsKnown = deps.threatsKnown == null ? true : deps.threatsKnown();
    const currentMargin = safetyMarginAt(self, hostiles);
    emit({
      event: 'round.start',
      round,
      self: copyPoint(self),
      hostileCount: hostiles.length,
      nearest: nearestHostile(self, hostiles),
      // 未知扫描且无任何已知敌对时，安全间距没有意义（旧实现会报 Infinity）→ null；
      // 有已知敌对时仍记录只针对它们的间距，同时用 threatsKnown=false 标明不是完整安全依据。
      currentMargin: threatsKnown || hostiles.length > 0 ? currentMargin : null,
      threatsKnown,
    });
    if (!threatsKnown) {
      // 威胁状态未知：不得判安全；没有已知敌对可躲或已知敌对都已在安全距离外时
      // 以 unknown 收口（不是 no-way，也不是 safe）；已知敌对仍太近则继续撤离它们。
      if (hostiles.length === 0 || currentMargin > 0) {
        emit({ event: 'round.end', round, result: 'unknown', chosen: null });
        return emitEnd('unknown');
      }
    } else if (currentMargin > 0) {
      emit({ event: 'round.end', round, result: 'safe', chosen: null });
      return emitEnd('safe');
    }

    const plan = planRetreat({ self, hostiles, blockAt: deps.blockAt, failedPoints, options: config });
    for (const candidate of plan.candidates) {
      emit({
        event: 'candidate',
        round,
        bearingIndex: candidate.bearingIndex,
        bearingDegrees: candidate.bearingDegrees,
        requestedDistance: candidate.requestedDistance,
        point: candidate.point == null ? null : copyPoint(candidate.point),
        margin: candidate.margin,
        displacement: candidate.displacement,
        currentMargin: plan.currentMargin,
        status: candidate.status,
      });
    }

    let chosen: RetreatPoint | null = null;
    for (const candidate of plan.ranked) {
      const target = candidate.point!;
      if (failedPoints.has(retreatPointKey(target))) continue;
      const fromRaw = deps.selfPosition();
      if (fromRaw == null) {
        emit({ event: 'round.end', round, result: 'no-way', chosen: null });
        return emitEnd('no-way');
      }
      const from = copyPoint(fromRaw);
      lastSelf = from;
      const startedAt = Date.now();
      const settlement = await runControlledWalk(deps.walker, target, signal, config.walkTimeoutMs);
      // 到达/超时/无路/中止都先停稳并等待确认，再分类或尝试下一候选。
      let stopError: unknown = null;
      try {
        await deps.walker.stop(config.walkTimeoutMs);
      } catch (error) {
        stopError = error;
      }
      const elapsedMs = Date.now() - startedAt;
      const toRaw = deps.selfPosition();
      const to = toRaw == null ? null : copyPoint(toRaw);
      if (to != null) lastSelf = to;
      const marginBefore = safetyMarginAt(from, hostiles);
      const marginAfter = to == null ? Number.NEGATIVE_INFINITY : safetyMarginAt(to, hostiles);
      const displacement = to == null ? null : Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z);
      const footBlock = to == null ? null : { x: Math.floor(to.x), y: Math.floor(to.y), z: Math.floor(to.z) };
      const standable = footBlock != null && isStandableDryPoint(deps.blockAt, footBlock);
      const aborted = settlement.kind === 'aborted' || signal.aborted;
      const healthDrop =
        settlement.kind === 'rejected' &&
        (isHealthDrop(settlement.error) || errorName(settlement.error) === 'HealthDrop');
      const reached =
        footBlock != null && footBlock.x === target.x && footBlock.y === target.y && footBlock.z === target.z;
      let outcome: WalkOutcome;
      let stoppedBy: WalkStoppedBy;
      let failure: WalkFailure | null = null;
      let error: string | null = null;
      if (stopError != null) {
        // 停稳未确认：本腿记失败并立即终态退出，绝不设置下一目标。
        outcome = 'failed';
        stoppedBy = aborted ? 'aborted' : settlement.kind;
        failure = healthDrop ? 'health-drop' : 'stop-failed';
        error =
          settlement.kind === 'rejected'
            ? `${errorText(settlement.error)}; 停止失败：${errorText(stopError)}`
            : errorText(stopError);
      } else if (healthDrop) {
        // 掉血中止是终态：立即停止整趟撤退，不再尝试下一候选点。
        outcome = 'aborted';
        stoppedBy = 'rejected';
        failure = 'health-drop';
        error = errorText(settlement.error);
      } else {
        if (aborted) outcome = 'aborted';
        else if (reached) outcome = 'reached';
        else if (standable && marginAfter > marginBefore) outcome = 'advanced';
        else outcome = 'failed';
        stoppedBy = aborted ? 'aborted' : settlement.kind;
        if (outcome === 'failed') {
          if (settlement.kind === 'rejected') {
            failure = errorName(settlement.error) === 'NoPath' ? 'no-path' : 'walker-error';
          } else {
            failure = !standable ? 'not-standable' : 'no-improvement';
          }
        }
        error = settlement.kind === 'rejected' ? errorText(settlement.error) : null;
      }
      emit({
        event: 'walk',
        round,
        target: copyPoint(target),
        outcome,
        stoppedBy,
        failure,
        error,
        from: copyPoint(from),
        to: to == null ? null : copyPoint(to),
        displacement,
        elapsedMs,
        marginBefore,
        marginAfter,
      });
      if (stopError != null) {
        if (aborted || healthDrop) {
          emit({ event: 'round.end', round, result: 'aborted', chosen: null });
          return emitEnd('aborted');
        }
        emit({ event: 'round.end', round, result: 'no-way', chosen: null });
        return emitEnd('no-way');
      }
      if (outcome === 'aborted') {
        emit({ event: 'round.end', round, result: 'aborted', chosen: null });
        return emitEnd('aborted');
      }
      if (outcome === 'reached' || outcome === 'advanced') {
        chosen = copyPoint(target);
        break;
      }
      failedPoints.add(retreatPointKey(target));
    }
    if (chosen != null) {
      emit({ event: 'round.end', round, result: 'advanced', chosen: copyPoint(chosen) });
      continue;
    }
    emit({ event: 'round.end', round, result: 'no-way', chosen: null });
    return emitEnd('no-way');
  }
}
