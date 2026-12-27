/**
 * 崩溃恢复：回滚一个提交。
 *
 * 不判断"健康窗口"——任何时刻崩了都退一层：坏版本打 tag 留着，HEAD 退回父提交。
 * 连续崩溃由 supervisor 计数兜底。
 */
import { execFileSync } from 'node:child_process';

export interface Rollback {
  from: string;
  to: string;
}

/** 同步跑 git 并去掉首尾空白；失败会抛。 */
function git(repo: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
}

/** 退回父提交；没有父提交（仓库第一个提交）就返回 null。 */
export function rollbackOne(repo: string): Rollback | null {
  try {
    git(repo, 'rev-parse', '--verify', 'HEAD~1');
  } catch {
    return null;
  }
  const from = git(repo, 'rev-parse', 'HEAD');
  const to = git(repo, 'rev-parse', 'HEAD~1');
  try {
    git(repo, 'tag', '-f', `self-bad-${Date.now()}`, from);
  } catch {
    // tag 失败不阻止回滚。
  }
  git(repo, 'reset', '--hard', to);
  return { from, to };
}
