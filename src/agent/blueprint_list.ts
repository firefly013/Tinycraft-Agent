/**
 * 主模型的蓝图检索视图：直接搜索蓝图根下的全部 meta，按 blueprintId 关联会话。
 *
 * 结果包含历史完成的蓝图、未编译蓝图与可复用组件；主模型拿到 blueprintId 后可直接
 * 用 BuildAt 施工。找不到对应蓝图 meta 的孤立会话（meta 被删除或损坏）也保留一行，
 * 避免会话从列表里消失。这里只做检索与格式化，不碰文件系统之外的调度状态。
 */
import { describeBlueprint, isBlueprintReusable, listBlueprints } from './blueprints.ts';
import type { Blueprint } from './blueprints.ts';

/** 主模型 ListBlueprints 的过滤条件；空条件列出全部蓝图。 */
export interface BlueprintListFilter {
  query?: string;
  tag?: string;
  reusable?: boolean;
}

/** 与蓝图关联的设计会话摘要（结构上兼容 Architecture.list() 的视图）。 */
export interface BlueprintSessionSummary {
  sessionId: string;
  blueprintId: string;
  state: string;
  revision: number;
  /** 会话原始需求；有则孤立会话行附带 brief。 */
  brief?: string;
}

/**
 * 列表项：正常蓝图条目带 blueprint 与可选 session；
 * 蓝图 meta 缺失/损坏的孤立会话只有 session（blueprint 为 null）。
 */
export type BlueprintListEntry =
  | { blueprint: Blueprint; session: BlueprintSessionSummary | null }
  | { blueprint: null; session: BlueprintSessionSummary };

/** 空结果提示。 */
export const EMPTY_BLUEPRINT_LIST = '（没有匹配的蓝图）';

/**
 * 检索蓝图与孤立会话：
 * - 蓝图条目：tag/reusable 按有效语义过滤，query 匹配 blueprintId / brief / tags / 关联 sessionId；
 * - 孤立会话（找不到对应蓝图 meta）：无 tag 过滤、且 reusable 不为 true 时显示；
 *   query 匹配 sessionId / blueprintId / session brief；排列在蓝图条目之后。
 * reusable=false 将孤立会话视为不可复用（未入库）而包含；reusable=true 不包含；tag 过滤不含。
 */
export function searchBlueprints(
  blueprintsRoot: string,
  filter: BlueprintListFilter = {},
  sessions: readonly BlueprintSessionSummary[] = [],
): BlueprintListEntry[] {
  const all = listBlueprints(blueprintsRoot);
  const knownIds = new Set(all.map((blueprint) => blueprint.id));
  const sessionByBlueprint = new Map<string, BlueprintSessionSummary>();
  for (const session of sessions) {
    if (!sessionByBlueprint.has(session.blueprintId)) sessionByBlueprint.set(session.blueprintId, session);
  }
  const query = filter.query?.toLowerCase();
  const matchesQuery = (haystack: string): boolean =>
    query == null || query === '' || haystack.toLowerCase().includes(query);

  const filtered = all.filter((blueprint) => {
    if (filter.tag != null && !blueprint.tags.includes(filter.tag)) return false;
    if (filter.reusable != null && isBlueprintReusable(blueprint) !== filter.reusable) return false;
    return true;
  });
  const entries: BlueprintListEntry[] = filtered
    .map((blueprint) => ({ blueprint, session: sessionByBlueprint.get(blueprint.id) ?? null }))
    .filter(({ blueprint, session }) => {
      const sessionPart = session == null ? '' : ` ${session.sessionId}`;
      const haystack = `${blueprint.id} ${blueprint.brief} ${blueprint.tags.join(' ')}${sessionPart}`;
      return matchesQuery(haystack);
    });

  if (filter.tag == null && filter.reusable !== true) {
    const seen = new Set<string>();
    for (const session of sessions) {
      if (knownIds.has(session.blueprintId) || seen.has(session.blueprintId)) continue;
      seen.add(session.blueprintId);
      const haystack = `${session.sessionId} ${session.blueprintId} ${session.brief ?? ''}`;
      if (!matchesQuery(haystack)) continue;
      entries.push({ blueprint: null, session });
    }
  }
  return entries;
}

/** 孤立会话一行：`<sessionId> <blueprintId> 未编译 revision <N> <state>[ | brief：<brief>]`。 */
function formatOrphanSession(session: BlueprintSessionSummary): string {
  const head = `${session.sessionId} ${session.blueprintId} 未编译 revision ${session.revision} ${session.state}`;
  return session.brief == null ? head : `${head} | brief：${session.brief}`;
}

/**
 * 一行一条：
 * - 蓝图：`<sessionId|-> <describeBlueprint> [revision <N> <state>] | brief：<完整 brief>`；
 * - 孤立会话：`<sessionId> <blueprintId> 未编译 revision <N> <state>[ | brief：<完整 brief>]`。
 * 无关联会话时 sessionId 写 `-`、省略 revision 与 state；brief 原样输出不截断。
 */
export function formatBlueprintList(entries: readonly BlueprintListEntry[]): string {
  if (entries.length === 0) return EMPTY_BLUEPRINT_LIST;
  return entries
    .map((entry) => {
      if (entry.blueprint == null) return formatOrphanSession(entry.session);
      const summary = describeBlueprint(entry.blueprint);
      const head =
        entry.session == null
          ? `- ${summary}`
          : `${entry.session.sessionId} ${summary} revision ${entry.session.revision} ${entry.session.state}`;
      return `${head} | brief：${entry.blueprint.brief}`;
    })
    .join('\n');
}
