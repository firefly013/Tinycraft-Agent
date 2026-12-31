/**
 * Token 预算：按 provider 每次终态响应累计，持久化到 state/token-budget.json。
 *
 * 为什么放在 hook 而不是日志里：日志是旁路，预算必须是硬约束；累计值要跨
 * 进程重启存活，所以落盘。达到上限后主进程退出，supervisor 看门狗
 * 也会读同一个文件做第二道停机。
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { GenerationTask, hook } from '@earendil-works/pi-durable';
import type { HookRegistration } from '@earendil-works/pi-durable';

/** 默认不设预算：0 = 只统计、不硬停（用户明确要求默认无预算）。 */
export const DEFAULT_TOKEN_BUDGET = 0;

/**
 * 解析 TOKEN_BUDGET 环境变量：空、0、unlimited、none 表示不限（返回 0），正数才是硬预算。
 *
 * 只接受明确的非负安全整数文法（纯十进制数字）；不取整、不接受科学计数法（避免
 * `1e-400` 下溢成 0 后被当成不限），也不接受超过 Number.MAX_SAFE_INTEGER 的数。
 * 非法值直接抛错，绝不回退成 0（0 是解禁硬停，fail-open）。
 */
export function parseTokenBudget(raw: string | undefined): number {
  const text = String(raw ?? '')
    .trim()
    .toLowerCase();
  if (text === '' || text === 'unlimited' || text === 'none') return DEFAULT_TOKEN_BUDGET;
  if (!/^\d+$/.test(text)) {
    throw new Error(`无效的 TOKEN_BUDGET：${JSON.stringify(raw)}（可选 0、空、unlimited、none 或非负安全整数）`);
  }
  const value = Number(text);
  if (!Number.isSafeInteger(value)) {
    throw new Error(
      `无效的 TOKEN_BUDGET：${JSON.stringify(raw)}（应为非负安全整数，不能超过 ${Number.MAX_SAFE_INTEGER}）`,
    );
  }
  return value === 0 ? DEFAULT_TOKEN_BUDGET : value;
}

/** 校验预算上限：0 或正数（非负安全整数）；undefined 用默认不限（0）。null 等非法值显式报错。 */
function normalizeLimit(limit: number | undefined): number {
  if (limit === undefined) return DEFAULT_TOKEN_BUDGET;
  if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 0) {
    throw new Error(`无效的 Token 预算上限：${String(limit)}（应为非负安全整数，0 表示不限）`);
  }
  return limit;
}

export interface TokenBudgetState {
  used: number;
  limit: number;
  updatedAt: number;
  exhausted: boolean;
}

export interface TokenBudgetOptions {
  statePath: string;
  limit?: number;
  /** 达到上限时调用一次；主进程在这里落停机标记并退出。 */
  onExhausted?: () => void;
  /** 每次有 usage 时调用（实时监控出口）。 */
  onUpdate?: (state: TokenBudgetState) => void;
}

export interface TokenBudget {
  hook: HookRegistration;
  snapshot(): TokenBudgetState;
}

export interface ParsedBudgetState {
  /** 已累计的非负安全整数 token 数。 */
  used: number;
  /** 预算上限（非负安全整数，0 = 不限）；文件未记录上限时为 0。 */
  limit: number;
}

/** JSON.parse reviver 的第三个参数（Node >= 21 提供 source，用于校验数字原始写法）。 */
interface JsonReviverContext {
  source?: string;
}

/**
 * 解析 state/token-budget.json 的 JSON 内容；主进程恢复累计值、self supervisor 判定耗尽共用。
 *
 * 只要求恢复真正需要的字段：
 * - `used` 必须是非负安全整数（拒绝小数、负数、字符串、溢出）；原始 JSON 数字必须是纯十进制写法
 *   （拒绝 `1e-400` 这类会下溢成 0、以及 `12.9` 被静默取整的写法）。
 * - `limit` 若存在必须是合法的非负安全整数（0 = 不限）；缺省视为 0。
 * - `updatedAt` / `exhausted` 是启动/写入时重算的字段：存在时校验类型，缺省不拒绝最小状态文件
 *   （例如 `{"used": 10}`）。
 * 非法/损坏内容显式抛错，绝不把未知当 0 或静默取整。
 */
export function parseBudgetState(rawText: string): ParsedBudgetState {
  let badNumber: { key: 'used' | 'limit'; source: string } | null = null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText, (key: string, value: unknown, context?: JsonReviverContext) => {
      if (
        (key === 'used' || key === 'limit') &&
        context?.source !== undefined &&
        !/^(?:0|[1-9]\d*)$/.test(context.source)
      ) {
        badNumber = { key, source: context.source };
      }
      return value;
    });
  } catch (error: unknown) {
    throw new Error(`Token 预算状态不是合法 JSON：${error instanceof Error ? error.message : String(error)}`);
  }
  if (badNumber != null) {
    const { key, source } = badNumber as { key: 'used' | 'limit'; source: string };
    throw new Error(`Token 预算状态 ${key} 非法：${JSON.stringify(source)}（应为非负安全整数）`);
  }
  if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Token 预算状态格式非法：应为 JSON 对象');
  }
  const raw = parsed as Record<string, unknown>;
  if (!Object.hasOwn(raw, 'used')) {
    throw new Error('Token 预算状态 used 非法：缺少 used 字段');
  }
  if (typeof raw.used !== 'number' || !Number.isSafeInteger(raw.used) || raw.used < 0) {
    throw new Error(`Token 预算状态 used 非法：${JSON.stringify(raw.used)}（应为非负安全整数）`);
  }
  let limit = DEFAULT_TOKEN_BUDGET;
  if (Object.hasOwn(raw, 'limit')) {
    if (typeof raw.limit !== 'number' || !Number.isSafeInteger(raw.limit) || raw.limit < 0) {
      throw new Error(`Token 预算状态 limit 非法：${JSON.stringify(raw.limit)}（应为非负安全整数）`);
    }
    limit = raw.limit;
  }
  if (Object.hasOwn(raw, 'updatedAt') && (typeof raw.updatedAt !== 'number' || !Number.isFinite(raw.updatedAt))) {
    throw new Error(`Token 预算状态 updatedAt 非法：${JSON.stringify(raw.updatedAt)}（应为有限数字）`);
  }
  if (Object.hasOwn(raw, 'exhausted') && typeof raw.exhausted !== 'boolean') {
    throw new Error(`Token 预算状态 exhausted 非法：${JSON.stringify(raw.exhausted)}（应为布尔值）`);
  }
  return { used: raw.used, limit };
}

/**
 * 读回上次的累计用量。
 *
 * 文件不存在 = 第一次启动（used=0）。文件不可读/损坏/字段非法必须显式抛错：
 * 把未知当 0 会静默清零累计用量并解除硬停。
 */
function readState(path: string): ParsedBudgetState | null {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return null;
    throw new Error(`读取 Token 预算状态失败（${path}）：${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    return parseBudgetState(text);
  } catch (error: unknown) {
    throw new Error(`Token 预算状态文件非法（${path}）：${error instanceof Error ? error.message : String(error)}`);
  }
}

/** 原子写预算状态（临时文件 + rename），崩溃时不会留下半截 JSON。 */
function writeState(path: string, state: TokenBudgetState): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state)}\n`);
  renameSync(tmp, path);
}

/** 一次响应的 token 数：优先 totalTokens，没有就 input + output。 */
function tokenCount(message: { usage?: { totalTokens?: number; input?: number; output?: number } }): number {
  const usage = message.usage;
  if (usage == null) return 0;
  if (typeof usage.totalTokens === 'number' && Number.isFinite(usage.totalTokens)) {
    return Math.max(0, Math.floor(usage.totalTokens));
  }
  const input = typeof usage.input === 'number' && Number.isFinite(usage.input) ? usage.input : 0;
  const output = typeof usage.output === 'number' && Number.isFinite(usage.output) ? usage.output : 0;
  return Math.max(0, Math.floor(input + output));
}

/**
 * 建预算对象：启动时恢复累计值，之后每次终态响应累加并落盘。
 *
 * `limit = 0` 表示只统计、不硬停。`onExhausted` 只调用一次，即使后续还有响应。
 */
export function createTokenBudget(options: TokenBudgetOptions): TokenBudget {
  // limit = 0 表示不限：只统计用量，不做硬停。
  const limit = normalizeLimit(options.limit);
  const previous = readState(options.statePath);
  const state: TokenBudgetState = {
    used: previous?.used ?? 0,
    limit,
    updatedAt: Date.now(),
    exhausted: false,
  };
  state.exhausted = limit > 0 && state.used >= state.limit;
  writeState(options.statePath, state);

  let exhaustedCalled = false;
  const checkExhausted = (): void => {
    if (state.limit <= 0 || state.used < state.limit) return;
    state.exhausted = true;
    writeState(options.statePath, state);
    if (exhaustedCalled) return;
    exhaustedCalled = true;
    options.onExhausted?.();
  };

  const budgetHook = hook(GenerationTask, {
    afterResponse: (message) => {
      const tokens = tokenCount(message as { usage?: { totalTokens?: number; input?: number; output?: number } });
      if (tokens <= 0) return undefined;
      state.used += tokens;
      state.updatedAt = Date.now();
      state.exhausted = state.limit > 0 && state.used >= state.limit;
      writeState(options.statePath, state);
      options.onUpdate?.({ ...state });
      checkExhausted();
      return undefined;
    },
  });

  return {
    hook: budgetHook,
    snapshot: () => ({ ...state }),
  };
}
