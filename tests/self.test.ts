/** 自我修复工具：编码工具、Restart 与崩溃回滚。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createSelfTools,
  requestRestart,
  selfPrompt,
  selfToolNames,
  shellToolName,
  takeRollbackNotice,
} from '../src/agent/self.ts';
import { selfEvolutionPrompt } from '../src/prompts.ts';
import { rollbackOne } from '../scripts/self/rollback.ts';
import { selfBotEnv } from '../scripts/self/env.ts';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { MemoryStorage } from '@earendil-works/pi-durable';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxProvider } from '@earendil-works/pi-ai/providers/faux';
import { BUILDING_TOOLS, startBaseline } from '../src/agent/bot.ts';
import { CATALOG } from '../src/body/catalog.ts';

function git(dir: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
}

function makeRepo(): { dir: string; head: string } {
  const dir = mkdtempSync(join(tmpdir(), 'baseline-self-'));
  git(dir, 'init', '-q');
  git(dir, 'config', 'user.email', 'test@local');
  git(dir, 'config', 'user.name', 'test');
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = 1;\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'base');
  return { dir, head: git(dir, 'rev-parse', '--short', 'HEAD') };
}

test('自我修复工具：四个编码工具 + Restart，Windows 用 powershell', () => {
  assert.deepEqual(selfToolNames('win32'), ['read', 'write', 'edit', 'powershell', 'Restart']);
  assert.deepEqual(selfToolNames('linux'), ['read', 'write', 'edit', 'bash', 'Restart']);
  assert.equal(shellToolName('win32'), 'powershell');
  assert.deepEqual(
    createSelfTools('C:\\bot', 'linux').map((tool) => tool.name),
    [...selfToolNames('linux')],
  );
});

test('自我修复 read：超过 2000 行与 50 KiB 仍全文返回', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'baseline-read-full-'));
  const text = Array.from({ length: 2_500 }, (_, i) => `第${i}行${'x'.repeat(30)}`).join('\n');
  writeFileSync(join(dir, 'big.txt'), text);
  const read = createSelfTools(dir).find((tool) => tool.name === 'read')!;
  const result = await read.execute(
    { path: 'big.txt' },
    { env: new NodeExecutionEnv({ cwd: dir }) } as never,
    BACKGROUND_CONTEXT,
  );
  const returned = result.output?.map((part) => (part.type === 'text' ? part.text : '')).join('') ?? '';
  assert.equal(returned, text);
  assert.ok(Buffer.byteLength(returned) > 50 * 1024);
});

test('自我修复 shell：超过 50 KiB 仍全文返回', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'baseline-shell-full-'));
  const shell = createSelfTools(dir).find((tool) => tool.name === shellToolName())!;
  const command = process.platform === 'win32' ? "'x' * 60000" : "head -c 60000 /dev/zero | tr '\\0' x";
  const result = await shell.execute({ command }, {} as never, BACKGROUND_CONTEXT);
  const returned = result.output?.map((part) => (part.type === 'text' ? part.text : '')).join('') ?? '';
  assert.equal(returned.replace(/\r?\n$/, ''), 'x'.repeat(60_000));
  assert.ok(Buffer.byteLength(returned) > 50 * 1024);
});

test('自我修复 shell：取消会终止命令', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'baseline-shell-abort-'));
  const shell = createSelfTools(dir).find((tool) => tool.name === shellToolName())!;
  const controller = new AbortController();
  const command = process.platform === 'win32' ? 'Start-Sleep -Seconds 2' : 'sleep 2';
  const pending = shell.execute({ command }, {} as never, { abortSignal: controller.signal } as never);
  setTimeout(() => controller.abort(), 50);
  await assert.rejects(pending, /aborted/);
});

test('自我修复工具没有输出长度上限', () => {
  for (const tool of createSelfTools('C:\\bot')) {
    assert.equal(tool.outputLimits?.maxBytes, Infinity);
    assert.equal(tool.outputLimits?.maxLines, Infinity);
  }
});

test('Restart：有未提交改动就拒绝，且不发重启请求', () => {
  const { dir } = makeRepo();
  writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = 1;\nexport const b = 2;\n');

  const result = requestRestart(dir);
  assert.equal(result.ok, false);
  assert.match(result.text, /未提交/);
  assert.match(result.text, /a\.ts/);
  assert.equal(existsSync(join(dir, 'state', 'restart-request')), false);
});

test('Restart：干净工作区才发请求，内容为当前 commit', () => {
  const { dir, head } = makeRepo();

  const result = requestRestart(dir);
  assert.equal(result.ok, true);
  assert.match(result.text, new RegExp(head));
  const request = readFileSync(join(dir, 'state', 'restart-request'), 'utf8').trim();
  assert.equal(request, head);
});

test('崩溃回滚：退回父提交，坏版本留 tag', () => {
  const { dir } = makeRepo();
  writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = 1;\nexport const broken = true;\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'fix(self): bug-9');
  const bad = git(dir, 'rev-parse', 'HEAD');
  const parent = git(dir, 'rev-parse', 'HEAD~1');

  const result = rollbackOne(dir);
  assert.deepEqual(result, { from: bad, to: parent });
  assert.equal(git(dir, 'rev-parse', 'HEAD'), parent);
  assert.ok(git(dir, 'tag', '-l', 'self-bad-*').length > 0, '坏版本应该留 tag');
});

test('崩溃回滚：仓库第一个提交没有上一版，返回 null', () => {
  const { dir } = makeRepo();
  assert.equal(rollbackOne(dir), null);
  assert.equal(git(dir, 'rev-parse', 'HEAD'), git(dir, 'rev-parse', 'HEAD'));
});

test('回滚通知：只说事实——被回滚、以及不一定是代码问题', () => {
  const { dir } = makeRepo();
  mkdirSync(join(dir, 'state'), { recursive: true });
  writeFileSync(
    join(dir, 'state', 'rollback-notice'),
    JSON.stringify({ from: 'abcdef123456', to: '123456abcdef', reason: '进程异常退出（code=1, signal=无）' }),
  );

  const notice = takeRollbackNotice(dir);
  assert.ok(notice != null);
  assert.match(notice, /被回滚/);
  assert.match(notice, /abcdef12/);
  assert.match(notice, /123456ab/);
  assert.match(notice, /没有生效/);
  assert.match(notice, /不一定是代码有错/);
  assert.match(notice, /supervisor\.log/);
  assert.ok(!notice.includes('不要原样重试'), '不替它下结论');
  assert.equal(existsSync(join(dir, 'state', 'rollback-notice')), false);
  assert.equal(takeRollbackNotice(dir), null);
});

test('自我进化提示词：默认不限预算，可显式传入', () => {
  const previous = process.env.TOKEN_BUDGET;
  process.env.TOKEN_BUDGET = '123456789';
  try {
    assert.match(selfPrompt('C:\\bot'), /Token 不限/, '默认不限预算，不读环境变量');
  } finally {
    if (previous == null) delete process.env.TOKEN_BUDGET;
    else process.env.TOKEN_BUDGET = previous;
  }
  const custom = selfEvolutionPrompt('C:\\bot', 'powershell', 5_000_000);
  assert.match(custom, /5,000,000/);
  assert.ok(!custom.includes('30,000,000'), '显式预算不残留默认值');
  const unlimited = selfEvolutionPrompt('C:\\bot', 'powershell', null);
  assert.match(unlimited, /Token 不限/);
});

test('自我进化提示词：只写自我进化模式特有契约，不复述项目文档规范', () => {
  const prompt = selfPrompt('C:\\bot');
  assert.match(prompt, /自我进化/);
  assert.match(prompt, /任何你觉得不合理的地方都可以改/);
  assert.match(prompt, /充足时间/);
  assert.match(prompt, /尽可能通关游戏/);
  assert.match(prompt, /Token 不限/);
  assert.match(prompt, /tune\(self\)/);
  assert.match(prompt, /state\/bugs\.jsonl/);
  assert.match(prompt, /Restart/);
  assert.match(prompt, /未提交的改动会被拒绝/);
  assert.match(prompt, /被回滚/);
  for (const phrase of [
    'Less is More',
    '能删就不加',
    '不新增依赖',
    '净增行数',
    '一次只改一件事',
    'npm run check',
    'npm run smoke',
    '给自己添加需要的工具',
    '回归测试',
  ]) {
    assert.ok(!prompt.includes(phrase), `项目文档已有的开发规范不应重复注入提示词：${phrase}`);
  }
  assert.ok(!prompt.includes('worktree'), '机器人不该知道外面的世界');
  assert.ok(!prompt.includes('≤120'), '不设 diff 数字门禁');
});

test('自我进化 Bot 环境：默认 low 思考，SELF_THINKING 可覆盖', () => {
  const env = selfBotEnv({}, '/wt', '/main');
  assert.equal(env.SELF_TOOLS, '1');
  assert.equal(env.SELF_REPO, '/wt');
  assert.equal(env.CONFIG_ROOT, '/main');
  assert.equal(env.THINKING, 'low');
  assert.equal(selfBotEnv({ SELF_THINKING: 'high' }, '/wt', '/main').THINKING, 'high');
});

test('自我修复：5 个工具真的进入模型的工具注册表', async () => {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const baseline = await startBaseline({
    models,
    model: { provider: 'faux', modelId: faux.getModel().id },
    storage: new MemoryStorage(),
    body: {
      snapshot: () => 'snap',
      execute: async () => ({ text: 'ok' }),
    },
    systemPrompt: 'sys',
    goal: { value: null },
    say: () => {},
    self: { repoRoot: process.cwd() },
  });
  try {
    const expected = [
      ...CATALOG.filter((tool) => !BUILDING_TOOLS.has(tool.name)).map((tool) => tool.name),
      ...selfToolNames(process.platform),
    ];
    assert.deepEqual([...baseline.toolNames], expected);
    assert.ok(baseline.toolNames.includes('read'));
    assert.ok(baseline.toolNames.includes('Restart'));
  } finally {
    await baseline.close();
  }
});
