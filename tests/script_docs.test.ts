/** RunScript 标准库文档质量门禁：模型可见说明与开发者文档必须覆盖全部脚本接口。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CATALOG, TOOL_BY_NAME } from '../src/body/catalog.ts';

const ACTIONS = CATALOG.filter((tool) => tool.action && tool.name !== 'RunScript');

function assertCoreTokens(text: string, label: string): void {
  for (const token of [
    'observe()',
    'locateBlock(',
    'print(',
    'sleep(',
    'reflexes.claim',
    'reflexes.release',
    'timeoutSeconds',
    'importModule(',
    'importModule(specifier)',
    'setTimeout',
    'queueMicrotask',
    'signal',
    '不是安全沙箱',
    '同步阻塞',
    '`bot`',
    'unhandledRejection',
    'uncaughtException',
    '同步异常',
    'finally',
    'bad_argument',
    'interrupted',
    'failed',
    'syntax',
    'runtime',
    'timeout',
  ]) {
    assert.ok(text.includes(token), `${label} 缺少接口/错误契约：${token}`);
  }
  for (const action of ACTIONS) {
    assert.ok(text.includes(`await ${action.name}`), `${label} 缺少动作 ${action.name}`);
    for (const param of Object.keys(action.params ?? {})) {
      if (param === 'descriptions') continue;
      assert.ok(text.includes(param), `${label} 缺少参数 ${action.name}.${param}`);
    }
  }
}

test('模型看到的 RunScript 说明是完整标准库参考', () => {
  const tool = TOOL_BY_NAME.get('RunScript');
  assert.ok(tool != null);
  const description = tool.description;
  for (const heading of [
    '## 执行模型与语言',
    '## 动作函数',
    '## 只读接口',
    '## 输出与返回值',
    '## 反射、挂起与覆盖',
    '## 错误与回执',
    '## 超时、停止与事件',
    '## 示例',
  ]) {
    assert.ok(description.includes(heading), `缺少章节：${heading}`);
  }
  assert.ok(description.includes('Promise<string>'));
  assert.ok(description.includes('## 动作函数'));
  for (const obsolete of ['沙箱没有 Mineflayer', 'eval/Function/WebAssembly 被禁用']) {
    assert.ok(!description.includes(obsolete), `RunScript 说明仍包含旧承诺：${obsolete}`);
  }
  assertCoreTokens(description, 'RunScript 说明');
});

test('docs/RUNSCRIPT.md 是完整标准库参考与教程', () => {
  const doc = readFileSync(new URL('../docs/RUNSCRIPT.md', import.meta.url), 'utf8');
  for (const heading of [
    '## 2. 一次脚本的完整生命周期',
    '## 4. 动作函数参考',
    '## 5. 只读接口',
    '## 7. 反射、挂起与覆盖',
    '## 8. 错误与回执',
    '## 10. 教程：从零写脚本',
    '## 11. 常见陷阱',
  ]) {
    assert.ok(doc.includes(heading), `缺少章节：${heading}`);
  }
  for (const obsolete of ['不能接触 Mineflayer', '独立子进程']) {
    assert.ok(!doc.includes(obsolete), `docs/RUNSCRIPT.md 仍包含旧承诺：${obsolete}`);
  }
  assertCoreTokens(doc, 'docs/RUNSCRIPT.md');
});

test('README、ARCHITECTURE、TOOLS、CONTEXT 不再出现旧 RunScript 契约表述', () => {
  const obsolete = [
    '受控沙箱',
    '隔离沙箱',
    '脚本进程保留',
    '不能接触 Mineflayer',
    '独立子进程',
    '子进程隔离',
    '杀子进程',
    '杀死脚本进程',
    '空环境变量',
  ];
  const texts: Array<[string, string]> = [
    ['README.md', readFileSync(new URL('../README.md', import.meta.url), 'utf8')],
    ['docs/ARCHITECTURE.md', readFileSync(new URL('../docs/ARCHITECTURE.md', import.meta.url), 'utf8')],
    ['docs/TOOLS.md', readFileSync(new URL('../docs/TOOLS.md', import.meta.url), 'utf8')],
    ['CONTEXT.md', readFileSync(new URL('../CONTEXT.md', import.meta.url), 'utf8')],
  ];
  for (const [label, text] of texts) {
    for (const phrase of obsolete) {
      assert.ok(!text.includes(phrase), `${label} 仍包含旧 RunScript 契约：${phrase}`);
    }
  }
});
