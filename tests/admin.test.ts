/** 外部管理口：鉴权、状态/日志、消息注入与 Stop。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startAdmin } from '../src/agent/admin.ts';
import type { AdminServer } from '../src/agent/admin.ts';
import type { CurrentAction } from '../src/agent/runner.ts';

function tempLog(): string {
  const file = join(mkdtempSync(join(tmpdir(), 'baseline-admin-')), 'agent.log');
  writeFileSync(file, 'line-1\nline-2\nline-3\n');
  return file;
}

async function serve(
  overrides: { token?: string; sent?: string[]; stopped?: string[]; logFile?: () => string } = {},
): Promise<{
  server: AdminServer;
  sent: string[];
  stopped: string[];
}> {
  const sent = overrides.sent ?? [];
  const stopped = overrides.stopped ?? [];
  const defaultLog = overrides.logFile == null ? tempLog() : null;
  const server = await startAdmin({
    port: 0,
    ...(overrides.token == null ? {} : { token: overrides.token }),
    username: 'Bot',
    describe: () => 'body=idle epoch=0',
    action: (): CurrentAction => ({ name: 'mineBlock', by: 'model', startedAt: 1000 }),
    vision: () => 'off',
    trace: () => ['+0.0s claim model mineBlock'],
    screenshot: () => ({ file: 'screenshot_x', takenAt: 123 }),
    logFile: overrides.logFile ?? (() => defaultLog as string),
    message: async (text) => {
      sent.push(text);
    },
    stop: () => {
      stopped.push('stop');
      return '已打断 mineBlock';
    },
  });
  return { server, sent, stopped };
}

test('状态口：带 token 才能读，返回 describe/动作/截图/trace', async () => {
  const { server, ...rest } = await serve({ token: 'secret' });
  void rest;
  try {
    const denied = await fetch(`${server.url}/status`);
    assert.equal(denied.status, 401);

    const response = await fetch(`${server.url}/status`, { headers: { 'x-admin-token': 'secret' } });
    assert.equal(response.status, 200);
    const body = (await response.json()) as Record<string, unknown>;
    assert.equal(body.username, 'Bot');
    assert.equal(body.describe, 'body=idle epoch=0');
    assert.deepEqual(body.action, { name: 'mineBlock', by: 'model', startedAt: 1000 });
    assert.equal(body.vision, 'off');
    assert.deepEqual(body.screenshot, { file: 'screenshot_x', takenAt: 123 });
    assert.deepEqual(body.trace, ['+0.0s claim model mineBlock']);
  } finally {
    await server.close();
  }
});

test('日志口：超过 500 行时仍返回全部行', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'baseline-admin-full-')), 'agent.log');
  writeFileSync(file, Array.from({ length: 501 }, (_, i) => `line-${i}`).join('\n'));
  const server = await startAdmin({
    port: 0,
    username: 'Bot',
    describe: () => 'body=idle',
    action: (): CurrentAction => ({ name: 'mineBlock', by: 'model', startedAt: 1000 }),
    vision: () => 'off',
    trace: () => [],
    screenshot: () => null,
    logFile: () => file,
    message: async () => {},
    stop: () => '停',
  });
  try {
    const response = await fetch(`${server.url}/logs?tail=9999`);
    const body = (await response.json()) as { lines: string[] };
    assert.equal(body.lines.length, 501);
    assert.equal(body.lines[0], 'line-0');
    assert.equal(body.lines.at(-1), 'line-500');
  } finally {
    await server.close();
  }
});

test('发消息：注入一条用户消息；空文本/坏 JSON 拒绝', async () => {
  const sent: string[] = [];
  const { server } = await serve({ sent });
  try {
    const ok = await fetch(`${server.url}/message`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '回来挖矿' }),
    });
    assert.equal(ok.status, 200);
    assert.deepEqual(sent, ['回来挖矿']);

    const empty = await fetch(`${server.url}/message`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '   ' }),
    });
    assert.equal(empty.status, 400);

    const bad = await fetch(`${server.url}/message`, { method: 'POST', body: 'not json' });
    assert.equal(bad.status, 400);
  } finally {
    await server.close();
  }
});

test('Stop：打断当前动作并返回回执', async () => {
  const stopped: string[] = [];
  const { server } = await serve({ stopped });
  try {
    const response = await fetch(`${server.url}/stop`, { method: 'POST' });
    assert.equal(response.status, 200);
    const body = (await response.json()) as Record<string, unknown>;
    assert.equal(body.result, '已打断 mineBlock');
    assert.deepEqual(stopped, ['stop']);
  } finally {
    await server.close();
  }
});

test('日志：tail 返回文件末尾若干行', async () => {
  const { server } = await serve();
  try {
    const response = await fetch(`${server.url}/logs?tail=2`);
    assert.equal(response.status, 200);
    const body = (await response.json()) as { lines: string[]; startLine: number };
    assert.deepEqual(body.lines, ['line-2', 'line-3']);
    assert.equal(body.startLine, 1, '窗口首行绝对行号：文件 3 行、tail=2 → startLine=1');
  } finally {
    await server.close();
  }
});

test('日志：非法 tail 显式 400，不再当作未传返回全部', async () => {
  const { server } = await serve();
  try {
    for (const raw of ['abc', '', 'NaN', 'Infinity']) {
      const response = await fetch(`${server.url}/logs?tail=${raw}`);
      assert.equal(response.status, 400, `tail=${raw} 应显式拒绝`);
      const body = (await response.json()) as { error?: string };
      assert.match(body.error ?? '', /tail/);
    }
  } finally {
    await server.close();
  }
});

test('日志：tail 按 max(1, floor(N)) 取行', async () => {
  const { server } = await serve();
  try {
    for (const raw of ['0', '-5', '1.9']) {
      const response = await fetch(`${server.url}/logs?tail=${raw}`);
      assert.equal(response.status, 200, `tail=${raw}`);
      const body = (await response.json()) as { lines: string[]; startLine: number };
      assert.deepEqual(body.lines, ['line-3'], `tail=${raw} 取 1 行`);
      assert.equal(body.startLine, 2, `tail=${raw} 的窗口首行绝对行号为 2`);
    }
    const frac = await fetch(`${server.url}/logs?tail=2.9`);
    const body = (await frac.json()) as { lines: string[]; startLine: number };
    assert.deepEqual(body.lines, ['line-2', 'line-3']);
    assert.equal(body.startLine, 1);
  } finally {
    await server.close();
  }
});

test('日志：返回物理连续行（包含空行）与物理 startLine', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'baseline-admin-blank-')), 'agent.log');
  writeFileSync(file, '\na\n\nb\nc\n');
  const { server } = await serve({ logFile: () => file });
  try {
    const allResponse = await fetch(`${server.url}/logs`);
    const all = (await allResponse.json()) as { lines: string[]; startLine: number };
    assert.deepEqual(all.lines, ['', 'a', '', 'b', 'c'], '空行是物理行，必须连续返回');
    assert.equal(all.startLine, 0, '全量窗口从物理行 0 开始');

    const tailResponse = await fetch(`${server.url}/logs?tail=2`);
    const tail = (await tailResponse.json()) as { lines: string[]; startLine: number };
    assert.deepEqual(tail.lines, ['b', 'c']);
    assert.equal(tail.startLine, 3, '窗口首行 b 在物理行 3');

    const tailWithBlank = await fetch(`${server.url}/logs?tail=3`);
    const withBlank = (await tailWithBlank.json()) as { lines: string[]; startLine: number };
    assert.deepEqual(withBlank.lines, ['', 'b', 'c']);
    assert.equal(withBlank.startLine, 2, '窗口包含物理空行，startLine 是窗口首行 2');
  } finally {
    await server.close();
  }
});

test('日志：fileKey 随文件重写与 logFile 切换（跨天）变化，file 每请求求值', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'baseline-admin-key-'));
  const day1 = join(dir, 'agent-20260101.log');
  const day2 = join(dir, 'agent-20260102.log');
  writeFileSync(day1, 'old-1\nold-2\n');
  writeFileSync(day2, 'new-1\n');
  let current = day1;
  const { server } = await serve({ logFile: () => current });
  try {
    const firstResponse = await fetch(`${server.url}/logs`);
    const first = (await firstResponse.json()) as {
      file: string;
      fileKey: string;
      lines: string[];
      startLine: number;
    };
    assert.equal(first.file, day1);
    assert.deepEqual(first.lines, ['old-1', 'old-2']);
    assert.equal(typeof first.fileKey, 'string');
    assert.ok(first.fileKey.length > 0);

    // 文件被重写（大小变化）→ fileKey 变化，调用方需重拉。
    writeFileSync(day1, 'rewritten-longer-line\n');
    const rewrittenResponse = await fetch(`${server.url}/logs`);
    const rewritten = (await rewrittenResponse.json()) as { fileKey: string; lines: string[] };
    assert.notEqual(rewritten.fileKey, first.fileKey);
    assert.deepEqual(rewritten.lines, ['rewritten-longer-line']);

    // 跨天切到新文件 → file 与 fileKey 都变化。
    current = day2;
    const nextDayResponse = await fetch(`${server.url}/logs`);
    const nextDay = (await nextDayResponse.json()) as { file: string; fileKey: string; lines: string[] };
    assert.equal(nextDay.file, day2);
    assert.notEqual(nextDay.fileKey, rewritten.fileKey);
    assert.deepEqual(nextDay.lines, ['new-1']);

    // 切回旧文件仍能得到它自己的 key。
    current = day1;
    const backResponse = await fetch(`${server.url}/logs`);
    const back = (await backResponse.json()) as { fileKey: string };
    assert.equal(back.fileKey, rewritten.fileKey);
  } finally {
    await server.close();
  }
});

test('日志：文件不存在返回空窗口（带 fileKey）；读取失败返回明确错误，不伪装空文件', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'baseline-admin-read-'));
  const missingPath = join(dir, 'missing.log');
  const missingServer = (await serve({ logFile: () => missingPath })).server;
  try {
    const response = await fetch(`${missingServer.url}/logs`);
    assert.equal(response.status, 200);
    const body = (await response.json()) as {
      file: string;
      fileKey: string;
      lines: string[];
      startLine: number;
    };
    assert.equal(body.file, missingPath);
    assert.equal(typeof body.fileKey, 'string');
    assert.ok(body.fileKey.length > 0);
    assert.deepEqual(body.lines, []);
    assert.equal(body.startLine, 0);
  } finally {
    await missingServer.close();
  }

  const dirAsLog = mkdtempSync(join(tmpdir(), 'baseline-admin-dir-'));
  const errorServer = (await serve({ logFile: () => dirAsLog })).server;
  try {
    const response = await fetch(`${errorServer.url}/logs`);
    assert.equal(response.status, 500);
    const body = (await response.json()) as { error?: string };
    assert.match(body.error ?? '', /read log failed/);
  } finally {
    await errorServer.close();
  }
});

test('发消息：请求体超过 64KiB 返回明确 413，不误报 JSON 错误', async () => {
  const sent: string[] = [];
  const { server } = await serve({ sent });
  try {
    const response = await fetch(`${server.url}/message`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'x'.repeat(70 * 1024) }),
    });
    assert.equal(response.status, 413);
    const body = (await response.json()) as { error?: string };
    assert.match(body.error ?? '', /body too large/i);
    assert.doesNotMatch(body.error ?? '', /body must be JSON/);
    assert.deepEqual(sent, []);
  } finally {
    await server.close();
  }
});

test('未知路径：404', async () => {
  const { server } = await serve();
  try {
    assert.equal((await fetch(`${server.url}/nope`)).status, 404);
  } finally {
    await server.close();
  }
});
