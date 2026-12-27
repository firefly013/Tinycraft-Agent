/**
 * 建筑子模型会话的持久元数据。
 *
 * 对话与工具状态由 pi-durable 的 SQLite 存储负责；这里只保存可查询的生命周期、
 * revision 和最近一次交付。元数据用临时文件 + rename 原子写入。
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readMeta } from './meta.ts';

/**
 * 会话生命周期：运行中 → 待审 / 失败 / 取消；待审可被打回（回到运行中）或被接受。
 * `accepted` 与 `cancelled` 是终态，不再变化；`failed`（包括进程重启恢复的失败）可再次打回重跑。
 */
export type BuildSessionState = 'running' | 'awaiting_review' | 'accepted' | 'failed' | 'cancelled';

/** 子模型的一次交付：施工所需的一切事实，审稿与验收都看它。 */
export interface BuildDelivery {
  summary: string;
  tags: string[];
  reusable: boolean;
  size: { x: number; y: number; z: number };
  blocks: number;
  materials: Record<string, number>;
  revision: number;
}

/** 落盘的会话元数据；对话本体在 `conversation.db`，这里只存可查询的生命周期。 */
export interface BuildSessionMeta {
  sessionId: string;
  blueprintId: string;
  brief: string;
  state: BuildSessionState;
  /** 已经尝试交付到第几版（从 0 开始，每次运行 +1）。 */
  revision: number;
  createdAt: string;
  updatedAt: string;
  /** 最近一次成功交付；失败/取消时保留上一版，便于继续审。 */
  lastDelivery?: BuildDelivery;
  /** 最近一次失败原因（成功/取消时清空）。 */
  lastError?: string;
}

/** 一个会话一个目录。 */
function sessionDir(root: string, sessionId: string): string {
  return join(root, sessionId);
}

/** 会话元数据文件路径。 */
function metaPath(root: string, sessionId: string): string {
  return join(sessionDir(root, sessionId), 'meta.json');
}

/** 同一 Session ID 的持久对话库路径；重开必须指向同一路径。 */
export function buildSessionStoragePath(root: string, sessionId: string): string {
  return join(sessionDir(root, sessionId), 'conversation.db');
}

/** 新建一个随机 ID 的会话目录与 meta；撞名就重摇。 */
export function createBuildSession(root: string, input: { blueprintId: string; brief: string }): BuildSessionMeta {
  for (;;) {
    const sessionId = `session-${randomBytes(4).toString('hex')}`;
    const dir = sessionDir(root, sessionId);
    if (existsSync(dir)) continue;
    mkdirSync(dir, { recursive: true });
    const now = new Date().toISOString();
    const meta: BuildSessionMeta = {
      sessionId,
      blueprintId: input.blueprintId,
      brief: input.brief,
      state: 'running',
      revision: 0,
      createdAt: now,
      updatedAt: now,
    };
    writeBuildSession(root, meta);
    return meta;
  }
}

/** 读会话 meta；目录不存在或 meta 损坏都返回 null。 */
export function readBuildSession(root: string, sessionId: string): BuildSessionMeta | null {
  return readMeta<BuildSessionMeta>(metaPath(root, sessionId), (value): value is BuildSessionMeta => {
    const candidate = value as { sessionId?: unknown; blueprintId?: unknown } | null;
    return candidate?.sessionId === sessionId && typeof candidate.blueprintId === 'string';
  });
}

/** 原子写 meta（临时文件 + rename），并刷新 `updatedAt`。 */
export function writeBuildSession(root: string, meta: BuildSessionMeta): BuildSessionMeta {
  const next = { ...meta, updatedAt: new Date().toISOString() };
  const target = metaPath(root, meta.sessionId);
  mkdirSync(join(root, meta.sessionId), { recursive: true });
  const tmp = `${target}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(tmp, target);
  return next;
}

/** 列出全部会话，按最近更新倒序。 */
export function listBuildSessions(root: string): BuildSessionMeta[] {
  if (!existsSync(root)) return [];
  const found: BuildSessionMeta[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const meta = readBuildSession(root, entry.name);
    if (meta != null) found.push(meta);
  }
  return found.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** 进程重启后，没有活动运行句柄的 running 会话只能标记为失败。 */
export function recoverInterruptedSessions(root: string, active: ReadonlySet<string>): BuildSessionMeta[] {
  const recovered: BuildSessionMeta[] = [];
  for (const meta of listBuildSessions(root)) {
    if (meta.state !== 'running' || active.has(meta.sessionId)) continue;
    recovered.push(writeBuildSession(root, { ...meta, state: 'failed', lastError: '进程重启，任务中断' }));
  }
  return recovered;
}
