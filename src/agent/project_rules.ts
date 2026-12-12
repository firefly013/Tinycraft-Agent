/**
 * 项目规范：每轮请求前重新读取，不复制进系统提示词。
 *
 * 与 Claude Code 的 AGENTS.md / CLAUDE.md 行为一致：人在这里改了规范，
 * 下一轮请求就能立刻看到，不需要重启。读取失败/文件不存在不报错。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const PROJECT_RULE_FILES = ['AGENTS.md', 'CLAUDE.md', 'docs/CONVENTIONS.md'] as const;

export interface ProjectRule {
  readonly name: string;
  readonly text: string;
}

/** 读当前仓库里的规范文件；内容随时可变，所以每次调用都重新读盘。 */
export function readProjectRules(repoRoot: string): ProjectRule[] {
  const rules: ProjectRule[] = [];
  const seen = new Set<string>();
  for (const name of PROJECT_RULE_FILES) {
    try {
      const text = readFileSync(join(repoRoot, name), 'utf8').trim();
      if (text === '' || seen.has(text)) continue;
      seen.add(text);
      rules.push({ name, text });
    } catch {
      // 文件不存在就跳过。
    }
  }
  return rules;
}

/** 拼成一段动态上下文；没有规范文件时返回空串。 */
export function projectRulesMessage(repoRoot: string): string {
  const rules = readProjectRules(repoRoot);
  if (rules.length === 0) return '';
  return [
    '## 项目规范（每轮重新读取）',
    '以下内容来自仓库里的规范文件；它们可能随时更新，以本轮读取到的内容为准：',
    ...rules.map((rule) => `### ${rule.name}\n${rule.text}`),
  ].join('\n');
}
