/**
 * 建筑子模型会话调度。
 *
 * 会话元数据持久化，真正的模型运行时按需打开/关闭；这里只保留活动运行句柄。
 * 主模型通过稳定 Session ID 打回意见，同一蓝图逐 revision 交付。
 *
 * 状态机（持久在 meta.json）：
 *   running → awaiting_review（交卷） / failed（没产出或报错） / cancelled（被取消）
 *   awaiting_review → running（主模型打回，revision+1） / accepted（主模型接受）
 * 只有 `awaiting_review` 能接受；`running` 不能打回；`accepted`/`cancelled` 不能再打回；
 * `failed` 可以再次打回；取消只对活动句柄有效。
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Blueprint } from './blueprints.ts';
import { createBlueprint, isBlueprintReusable, readBlueprint, updateBlueprint, writeMeta } from './blueprints.ts';
import { sanitizeErrorText, syncBlueprintLibrary, syncLibrary } from './library.ts';
import type { BuildDelivery, BuildSessionMeta } from './build_sessions.ts';
import {
  createBuildSession,
  listBuildSessions,
  readBuildSession,
  recoverInterruptedSessions,
  writeBuildSession,
} from './build_sessions.ts';

export type { BuildDelivery } from './build_sessions.ts';

/** 一次设计运行的全部输入；每次打回都会带新的 revision 和主模型意见。 */
export interface DesignInput {
  sessionId: string;
  blueprintDir: string;
  blueprintId: string;
  brief: string;
  /** 本次追加给子模型的输入：首次是 brief，后续是主模型审稿意见。 */
  message: string;
  /** 本次尝试交付的 revision。 */
  revision: number;
  signal: AbortSignal;
}

/** 子模型会话的执行体；`run` 返回 null = 没有通过自检，不算交付。 */
export interface DesignSession {
  run(input: DesignInput): Promise<BuildDelivery | null>;
  close?(): Promise<void>;
}

/** 一次设计运行的终态通知：完成 / 失败 / 取消。 */
export interface DesignEvent {
  kind: 'done' | 'failed' | 'cancelled';
  sessionId: string;
  blueprintId: string;
  revision: number;
  text: string;
}

/** 装配依赖：目录、目标版本、会话工厂与事件出口。 */
export interface ArchitectureOptions {
  blueprintsRoot: string;
  sessionsRoot: string;
  mc: () => string | null;
  createSession: (sessionId: string, blueprintId: string) => DesignSession;
  onEvent: (event: DesignEvent) => void;
  /** 组件库同步失败的逐条上报出口；启动同步失败不阻断构造，只通过它上报。 */
  onLibraryError?: (message: string) => void;
}

/** 给管理口/工具看的会话视图（不暴露 lastDelivery 等大字段）。 */
export interface DesignTaskView {
  sessionId: string;
  blueprintId: string;
  brief: string;
  state: BuildSessionMeta['state'];
  revision: number;
}

/** 建筑会话调度面：启动、打回、接受、取消、查询、等待全部收尾。 */
export interface Architecture {
  start(brief: string, tags?: readonly string[]): DesignTaskView;
  send(sessionId: string, message: string): DesignTaskView;
  accept(sessionId: string): boolean;
  cancel(sessionId: string): boolean;
  get(sessionId: string): BuildSessionMeta | null;
  list(): DesignTaskView[];
  settle(): Promise<void>;
}

/** 一个正在跑的设计运行：abort 让子模型收手，work 用来等待它真正结束。 */
interface ActiveRun {
  controller: AbortController;
  work: Promise<void>;
}

/** 标签输入可能是 `a,b` 或 `['a','b']`：拆开、去空、去重，保持首次出现顺序。 */
function parseTags(tags: readonly string[] | undefined): string[] {
  const out: string[] = [];
  for (const tag of tags ?? []) {
    for (const part of tag.split(',')) {
      const trimmed = part.trim();
      if (trimmed !== '' && !out.includes(trimmed)) out.push(trimmed);
    }
  }
  return out;
}

function view(meta: BuildSessionMeta): DesignTaskView {
  return {
    sessionId: meta.sessionId,
    blueprintId: meta.blueprintId,
    brief: meta.brief,
    state: meta.state,
    revision: meta.revision,
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 建调度器；构造时先把上次进程遗留的 `running` 会话标记为失败。 */
export function createArchitecture(options: ArchitectureOptions): Architecture {
  const active = new Map<string, ActiveRun>();
  // 组件库是蓝图可复用状态的镜像：构造时全量对齐一次，历史可复用蓝图迁入库、过期条目不残留。
  // 同步失败逐条上报，不阻断调度器构造。
  for (const error of syncLibrary(options.blueprintsRoot).errors) {
    try {
      options.onLibraryError?.(error.message);
    } catch {
      // 错误上报出口自身失败不影响启动。
    }
  }
  recoverInterruptedSessions(options.sessionsRoot, new Set());

  /** 开一次运行：立刻把状态写回 running 并在后台跑，事件在终态发出。 */
  const run = (initial: BuildSessionMeta, message: string): DesignTaskView => {
    const revision = initial.revision + 1;
    const running = writeBuildSession(options.sessionsRoot, {
      ...initial,
      state: 'running',
      lastError: undefined,
    });
    const controller = new AbortController();
    const session = options.createSession(running.sessionId, running.blueprintId);
    const work = (async (): Promise<void> => {
      try {
        const result = await session.run({
          sessionId: running.sessionId,
          blueprintDir: join(options.blueprintsRoot, running.blueprintId),
          blueprintId: running.blueprintId,
          brief: running.brief,
          message,
          revision,
          signal: controller.signal,
        });
        if (controller.signal.aborted) {
          writeBuildSession(options.sessionsRoot, { ...running, state: 'cancelled' });
          options.onEvent({
            kind: 'cancelled',
            sessionId: running.sessionId,
            blueprintId: running.blueprintId,
            revision,
            text: `已取消会话 ${running.sessionId}`,
          });
          return;
        }
        if (result == null) {
          writeBuildSession(options.sessionsRoot, {
            ...running,
            state: 'failed',
            lastError: '没有通过自检，蓝图未产出',
          });
          options.onEvent({
            kind: 'failed',
            sessionId: running.sessionId,
            blueprintId: running.blueprintId,
            revision,
            text: `设计失败：${running.sessionId} 没有通过自检，蓝图未产出（脚本留在目录里）`,
          });
          return;
        }
        const delivery: BuildDelivery = { ...result, revision };
        const before = readBlueprint(options.blueprintsRoot, running.blueprintId);
        if (before == null) throw new Error(`蓝图 ${running.blueprintId} 的 meta 读取失败`);
        const { dir: beforeDir, ...beforeMeta } = before;
        // 主模型用 MarkReusable 锁定可复用后，子模型交付不得把它改回 false。
        const finalDelivery: BuildDelivery = {
          ...delivery,
          reusable: before.reusableByMain === true ? true : delivery.reusable,
        };
        let updated: Blueprint | null;
        try {
          updated = updateBlueprint(options.blueprintsRoot, running.blueprintId, {
            tags: finalDelivery.tags,
            reusable: finalDelivery.reusable,
            ...(before.reusableByMain === true ? {} : { reusableByMain: undefined }),
            size: finalDelivery.size,
            blocks: finalDelivery.blocks,
            materials: finalDelivery.materials,
            mc: options.mc(),
          });
        } catch (error: unknown) {
          throw new Error(sanitizeErrorText(errorText(error), options.blueprintsRoot));
        }
        if (updated == null) throw new Error(`蓝图 ${running.blueprintId} 的 meta 写不进去`);
        try {
          syncBlueprintLibrary(options.blueprintsRoot, running.blueprintId);
        } catch (syncError: unknown) {
          const reason = sanitizeErrorText(errorText(syncError), options.blueprintsRoot);
          let rollbackNote = '';
          try {
            writeMeta(beforeDir, beforeMeta);
          } catch (rollbackError: unknown) {
            rollbackNote = `；回滚蓝图 meta 也失败：${sanitizeErrorText(errorText(rollbackError), options.blueprintsRoot)}`;
          }
          throw new Error(`${reason}${rollbackNote}`);
        }
        writeBuildSession(options.sessionsRoot, {
          ...running,
          state: 'awaiting_review',
          revision,
          lastDelivery: finalDelivery,
          lastError: undefined,
        });
        options.onEvent({
          kind: 'done',
          sessionId: running.sessionId,
          blueprintId: running.blueprintId,
          revision,
          text: doneText(updated, finalDelivery, running.sessionId),
        });
      } catch (error: unknown) {
        const cancelled = controller.signal.aborted;
        const reason = sanitizeErrorText(errorText(error), options.blueprintsRoot);
        writeBuildSession(options.sessionsRoot, {
          ...running,
          state: cancelled ? 'cancelled' : 'failed',
          lastError: reason,
        });
        options.onEvent({
          kind: cancelled ? 'cancelled' : 'failed',
          sessionId: running.sessionId,
          blueprintId: running.blueprintId,
          revision,
          text: cancelled ? `已取消会话 ${running.sessionId}` : `设计失败：${running.sessionId}（${reason}）`,
        });
      } finally {
        try {
          await session.close?.();
        } catch {
          // 关闭失败不改变交付结论。
        }
      }
    })();
    active.set(running.sessionId, { controller, work });
    void work.finally(() => active.delete(running.sessionId));
    return view(running);
  };

  return {
    start(brief, tags) {
      const blueprint = createBlueprint(options.blueprintsRoot, brief, { mc: options.mc() });
      updateBlueprint(options.blueprintsRoot, blueprint.id, { tags: parseTags(tags) });
      const session = createBuildSession(options.sessionsRoot, { blueprintId: blueprint.id, brief });
      return run(session, brief);
    },

    send(sessionId, message) {
      const session = readBuildSession(options.sessionsRoot, sessionId);
      if (session == null) throw new Error(`没有这个会话：${sessionId}`);
      if (active.has(sessionId) || session.state === 'running') throw new Error(`会话 ${sessionId} 正在运行`);
      if (session.state === 'cancelled') throw new Error(`会话 ${sessionId} 已取消`);
      if (session.state === 'accepted') throw new Error(`会话 ${sessionId} 已接受，不能再打回`);
      if (message.trim() === '') throw new Error('打回意见不能为空');
      return run(session, message);
    },

    accept(sessionId) {
      const session = readBuildSession(options.sessionsRoot, sessionId);
      if (session == null) throw new Error(`没有这个会话：${sessionId}`);
      if (session.state !== 'awaiting_review') return false;
      writeBuildSession(options.sessionsRoot, { ...session, state: 'accepted' });
      return true;
    },

    cancel(sessionId) {
      const current = active.get(sessionId);
      if (current == null) return false;
      current.controller.abort();
      return true;
    },

    get(sessionId) {
      return readBuildSession(options.sessionsRoot, sessionId);
    },

    list() {
      return listBuildSessions(options.sessionsRoot).map(view);
    },

    async settle() {
      while (active.size > 0) await Promise.all([...active.values()].map((item) => item.work));
    },
  };
}

/** 交付成功的事件正文：尺寸、方块数、标签、可复用标记和目录。 */
function doneText(meta: Blueprint, delivery: BuildDelivery, sessionId: string): string {
  const { x, y, z } = delivery.size;
  const tags = delivery.tags.length === 0 ? '' : ` · ${delivery.tags.join(',')}`;
  const reusable = isBlueprintReusable(meta) ? ' · 可复用' : '';
  return (
    `设计完成：会话 ${sessionId} revision ${delivery.revision} ${x}x${y}x${z} · ${delivery.blocks} 格${tags}${reusable}\n` +
    `${delivery.summary}\n` +
    `目录：build/blueprints/${meta.id}`
  );
}

/** 蓝图目录是否存在（给施工做前置检查）。 */
export function blueprintExists(root: string, id: string): boolean {
  return existsSync(join(root, id, 'plan.schem'));
}
