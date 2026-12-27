/** 项目规范动态注入：每轮重新读取，不复制进系统提示词。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { projectRulesMessage, readProjectRules } from '../src/agent/project_rules.ts';
import { SYSTEM_PROMPT, TOOL_TEXT } from '../src/prompts.ts';
import { selfPrompt } from '../src/agent/self.ts';

test('项目规范：AGENTS.md / CLAUDE.md 都读进来', () => {
  const dir = mkdtempSync(join(tmpdir(), 'project-rules-'));
  try {
    writeFileSync(join(dir, 'AGENTS.md'), '# 规范\n先定位，再动手。\n', 'utf8');
    writeFileSync(join(dir, 'CLAUDE.md'), '项目记忆入口。\n', 'utf8');
    const message = projectRulesMessage(dir);
    assert.match(message, /每轮重新读取/);
    assert.match(message, /先定位，再动手/);
    assert.match(message, /项目记忆入口/);
    assert.equal(readProjectRules(dir).length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('项目规范：每次调用重新读盘，文件改了下一轮立刻生效', () => {
  const dir = mkdtempSync(join(tmpdir(), 'project-rules-'));
  try {
    const file = join(dir, 'AGENTS.md');
    writeFileSync(file, '规则一\n', 'utf8');
    assert.match(projectRulesMessage(dir), /规则一/);
    writeFileSync(file, '规则二\n', 'utf8');
    const next = projectRulesMessage(dir);
    assert.match(next, /规则二/);
    assert.doesNotMatch(next, /规则一/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('项目规范：CONVENTIONS.md 一并注入；缺失时不报错', () => {
  const dir = mkdtempSync(join(tmpdir(), 'project-rules-'));
  try {
    mkdirSync(join(dir, 'docs'), { recursive: true });
    writeFileSync(join(dir, 'docs', 'CONVENTIONS.md'), '分层对照表。\n', 'utf8');
    assert.match(projectRulesMessage(dir), /分层对照表/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  const empty = mkdtempSync(join(tmpdir(), 'project-rules-'));
  try {
    assert.equal(projectRulesMessage(empty), '');
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test('提示词：动作执行等待时可用 Finish，且不要用查询工具等待', () => {
  assert.match(SYSTEM_PROMPT, /Finish\(\)/);
  assert.match(SYSTEM_PROMPT, /动作在后台执行/);
  assert.match(SYSTEM_PROMPT, /不要用查询工具等待/);
  assert.match(TOOL_TEXT.Finish?.description ?? '', /等待完成事件/);
});

test('自我进化：规范不复制进系统提示词', () => {
  const dir = mkdtempSync(join(tmpdir(), 'project-rules-'));
  try {
    writeFileSync(join(dir, 'AGENTS.md'), '不要复制我\n', 'utf8');
    const prompt = selfPrompt(dir);
    // 规范由 project_rules 独立注入，提示词只字不提它，更不复制它的内容。
    assert.doesNotMatch(prompt, /不要复制我/);
    assert.doesNotMatch(prompt, /项目规范/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
