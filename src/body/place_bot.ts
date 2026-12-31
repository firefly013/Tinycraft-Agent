/**
 * 真实放置器的适配层：把 mineflayer 的零碎 API 收成几个动作。
 *
 * 执行器只依赖这个接口，所以排序、跳过、检查点这些逻辑可以用假 bot 测。
 */
import { createRequire } from 'node:module';
import { isAbortedError, isHealthDrop, isNavigationUnavailable, type ActionContext } from '../shared/body.ts';
import { satisfiesState } from './build_planner.ts';
import { liquidKind } from './hazards.ts';
import { digLiquidRisk, liquidRiskLabels } from './liquid_risk.ts';
import { findInventoryItemByName, inventoryItems } from './items.ts';
import { navTargets, navigatorFor } from './navigator.ts';

const require = createRequire(import.meta.url);
const { Vec3 } = require('vec3') as { Vec3: new (x: number, y: number, z: number) => AnyVec };

/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyVec = any;
type AnyBot = any;
type AnyBlock = any;

export interface Pos {
  x: number;
  y: number;
  z: number;
}

export interface PlaceOps {
  /** 现有方块状态；null = 区块未加载。 */
  stateAt(pos: Pos): string | null;
  solidAt(pos: Pos): boolean;
  inventory(): Record<string, number>;
  dig(pos: Pos): Promise<void>;
  equip(item: string): Promise<void>;
  /** 走到能点到这个位置的地方（寻路收口；靠取消/NoPath/掉血收口，不设隐藏超时）。 */
  reach(pos: Pos, context: ActionContext): Promise<void>;
  place(pos: Pos, state: string): Promise<void>;
  /** 中断在飞的寻路。 */
  stop(): void;
}

/** mineflayer block → 与 emit 同构的状态串。 */
export function stateOf(block: AnyBlock): string {
  const name = String(block?.name ?? 'air');
  const props = typeof block?.getProperties === 'function' ? (block.getProperties() as Record<string, unknown>) : {};
  const keys = Object.keys(props).sort();
  if (keys.length === 0) return name;
  return `${name}[${keys.map((key) => `${key}=${String(props[key])}`).join(',')}]`;
}

const DIRS: readonly Pos[] = [
  { x: 0, y: -1, z: 0 },
  { x: 0, y: 1, z: 0 },
  { x: 0, y: 0, z: -1 },
  { x: 0, y: 0, z: 1 },
  { x: -1, y: 0, z: 0 },
  { x: 1, y: 0, z: 0 },
];

/** 从状态里取出朝向；lookAt 用。 */
function facingVector(state: string): Pos | null {
  if (/facing=east/.test(state)) return { x: 1, y: 0, z: 0 };
  if (/facing=west/.test(state)) return { x: -1, y: 0, z: 0 };
  if (/facing=south/.test(state)) return { x: 0, y: 0, z: 1 };
  if (/facing=north/.test(state)) return { x: 0, y: 0, z: -1 };
  if (/facing=up/.test(state)) return { x: 0, y: 1, z: 0 };
  if (/facing=down/.test(state)) return { x: 0, y: -1, z: 0 };
  return null;
}

/** 面向属性决定该从哪一面贴：axis=x 的木头要从侧面放，不能从顶上放。 */
function preferredDir(state: string): Pos | null {
  const axis = /axis=(\w+)/.exec(state)?.[1];
  if (axis === 'x') return { x: 1, y: 0, z: 0 };
  if (axis === 'z') return { x: 0, y: 0, z: 1 };
  if (axis === 'y') return { x: 0, y: 1, z: 0 };
  return null;
}

/** 用真实 bot 实现放置接口；所有错误都抛给执行器，由它决定跳过/中断。 */
export function createPlaceBot(bot: AnyBot): PlaceOps {
  const vec = (pos: Pos): AnyVec => new Vec3(pos.x, pos.y, pos.z);
  const blockAt = (pos: Pos): AnyBlock => bot.blockAt(vec(pos), false);
  const nav = navigatorFor(bot);

  return {
    stateAt(pos) {
      const block = blockAt(pos);
      if (block == null) return null;
      return stateOf(block);
    },
    solidAt(pos) {
      const block = blockAt(pos);
      return block != null && block.boundingBox === 'block';
    },
    inventory() {
      const counts: Record<string, number> = {};
      for (const item of inventoryItems(bot)) counts[item.name] = (counts[item.name] ?? 0) + item.count;
      return counts;
    },
    async dig(pos) {
      const block = blockAt(pos);
      if (block == null) return;
      // 液体不是要清除的障碍：放置会取代水/岩浆，不用挖；挖它只会挂死。
      if (liquidKind(block) != null) return;
      if (String(block.boundingBox ?? '') === 'block') {
        // 挖前一刻、人已就位：挖开会引液到身上就不挖——失败由调用方消化。
        const risk = digLiquidRisk(bot, pos);
        if (risk != null) {
          const { what } = liquidRiskLabels(risk);
          throw new Error(`挖开会引${what}到身上`);
        }
      }
      if (block.boundingBox != null) {
        await bot.dig(block, true);
      }
    },
    async equip(item) {
      const found = findInventoryItemByName(bot, [item]);
      if (found == null) throw new Error(`背包里没有 ${item}`);
      await bot.equip(found, 'hand');
    },
    async reach(pos, context) {
      // 优先走到能看见并可放置到目标面的站位；失败回退到目标 3 格内。
      // 不传 timeoutMs：不设隐藏行走预算，靠取消/NoPath/掉血收口。
      try {
        await nav.goto(navTargets.place(pos.x, pos.y, pos.z, 3), context, {});
      } catch (error: unknown) {
        if (context.signal.aborted || isAbortedError(error)) throw error;
        // 掉血/寻路不可用不是“站位目标走不到”，不得降级重试 near。
        if (isHealthDrop(error) || isNavigationUnavailable(error)) throw error;
        await nav.goto(navTargets.near(pos.x, pos.y, pos.z, 3), context, {});
      }
    },
    async place(pos, state) {
      const target = vec(pos);
      const preferred = preferredDir(state);
      const order = preferred == null ? DIRS : [preferred, ...DIRS.filter((dir) => dir !== preferred)];
      for (const dir of order) {
        const relative = vec(dir);
        const ref = bot.blockAt(target.plus(relative), false);
        if (ref == null || ref.boundingBox !== 'block') continue;
        const look = facingVector(state);
        if (look != null) {
          await bot.lookAt(target.plus(vec(look)).offset(0.5, 0.5, 0.5), true);
        }
        await bot.placeBlock(ref, relative.scaled(-1));
        return;
      }
      throw new Error('没有可依附的实心面');
    },
    stop() {
      nav.stop();
    },
  };
}

/** 现有状态是否已经满足目标。给执行器做“续做前先核对世界”。 */
export function alreadyThere(actual: string | null, target: string): boolean {
  return actual != null && satisfiesState(actual, target);
}
