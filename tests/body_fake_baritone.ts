/**
 * body.test.ts 用的假 baritone 导航辅助：复用 navigator_fake.ts 的完整公开接口，
 * 只补 body 级测试需要的“假到达”行为（记录移动与拾取模拟，对应真实到达的副作用）。
 */
import { PathEvent } from 'baritone-mf';
import { createFakeNavigatorFixture, type FakeNavigatorFixture, type PreflightOutcomeInput } from './navigator_fake.ts';

export interface GoalPos {
  x: number;
  y: number;
  z: number;
}

export function goalPosition(goal: any): GoalPos {
  if (goal != null && typeof goal.getGoalPos === 'function') {
    const pos = goal.getGoalPos();
    if (pos != null && Number.isFinite(pos.x) && Number.isFinite(pos.y) && Number.isFinite(pos.z)) {
      return { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) };
    }
  }
  return {
    x: Math.floor(Number(goal?.x ?? 0)),
    y: Math.floor(Number(goal?.y ?? 0)),
    z: Math.floor(Number(goal?.z ?? 0)),
  };
}

export function successOutcome(positions: number[][], reachedGoal = true): PreflightOutcomeInput {
  return {
    status: 'success',
    positions: positions.map((p) => [p[0]!, p[1]!, p[2]!] as [number, number, number]),
    reachedGoal,
  };
}

export interface BodyNavigationHarness {
  fixture: FakeNavigatorFixture;
  /** 假 goTo 到达记录（旧测试里的 raw.moves）。 */
  moves: GoalPos[];
  /** 是否在 setGoalAndPath 后自动走到目标并触发 AT_GOAL；挂起寻路的测试可关掉。 */
  autoArrive: boolean;
  /** 到达目标后的额外模拟（例如默认模拟顺手捡起目标旁掉落物）。 */
  onArrive?: (pos: GoalPos) => void;
  /** 当前假 baritone 收到的预检目标（按调用顺序）。 */
  preflightQueries(): GoalPos[];
}

export function installBodyNavigation(options: { ready?: boolean } = {}): {
  fixture: FakeNavigatorFixture;
  navigation: BodyNavigationHarness;
} {
  const fixture = createFakeNavigatorFixture({ ready: options.ready });
  const navigation: BodyNavigationHarness = {
    fixture,
    moves: [],
    autoArrive: true,
    preflightQueries: () => fixture.preflightCalls.map((call) => goalPosition(call.goal)),
  };
  const originalSetGoalAndPath = fixture.customGoalProcess.setGoalAndPath;
  fixture.customGoalProcess.setGoalAndPath = (goal: any) => {
    originalSetGoalAndPath(goal);
    if (goal == null || !navigation.autoArrive) return;
    const pos = goalPosition(goal);
    queueMicrotask(() => {
      if (fixture.pathingBehavior.goal !== goal) return;
      navigation.moves.push(pos);
      const entity = fixture.bot.entity as { position?: { x: number; y: number; z: number } } | undefined;
      if (entity?.position != null) {
        entity.position.x = pos.x + 0.5;
        entity.position.y = pos.y;
        entity.position.z = pos.z + 0.5;
      }
      navigation.onArrive?.(pos);
      fixture.gameEventHandler.emitPathEvent(PathEvent.AT_GOAL);
    });
  };
  // 默认预检：从当前位置直达目标的一条干燥、不挖不放路线。
  fixture.setPreflightHandler((goal) => {
    const { x, y, z } = goalPosition(goal);
    return successOutcome([[x, y, z]], true);
  });
  return { fixture, navigation };
}
