/**
 * 硅基流动（SiliconFlow）OpenAI 兼容供应商。
 *
 * **只允许免费模型 `Qwen/Qwen3.5-4B`**：账户里没钱，配错一个付费模型就是真扣钱，
 * 所以这里把模型白名单写死——不是免费那个就拒绝启动。
 *
 * 环境变量：
 *   SILICONFLOW_API_KEY   必填（放 .env，别提交）
 *   SILICONFLOW_MODEL     默认 Qwen/Qwen3.5-4B；填别的会被拒绝
 *   SILICONFLOW_CONTEXT   上下文窗口（tokens），默认 32768
 *   SILICONFLOW_MAX_TOKENS 单次输出上限，默认 2048
 */
import { createProvider } from '@earendil-works/pi-ai/models';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';

export const SILICONFLOW_PROVIDER_ID = 'siliconflow';
export const SILICONFLOW_BASE_URL = 'https://api.siliconflow.cn/v1';
export const SILICONFLOW_FREE_MODEL = 'Qwen/Qwen3.5-4B';

/** 读正整数环境变量；缺失/非法就用默认值（0 和负数也不接受）。 */
function num(name: string, fallback: number): number {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : fallback;
}

/** 模型白名单：任何不在名单里的 id 都拒绝（防扣费）。 */
export function assertFreeModel(modelId: string): void {
  if (modelId !== SILICONFLOW_FREE_MODEL) {
    throw new Error(
      `只用免费模型 ${SILICONFLOW_FREE_MODEL}（避免扣费），配置里是 ${modelId}：拒绝启动`,
    );
  }
}

/** 构造 SiliconFlow provider；模型 id 先过白名单，配置错直接拒绝启动。 */
export function siliconflowProvider() {
  const modelId = process.env.SILICONFLOW_MODEL ?? SILICONFLOW_FREE_MODEL;
  assertFreeModel(modelId);
  const baseUrl = SILICONFLOW_BASE_URL;
  const contextWindow = num('SILICONFLOW_CONTEXT', 32_768);
  const maxTokens = num('SILICONFLOW_MAX_TOKENS', 2_048);
  return createProvider({
    id: SILICONFLOW_PROVIDER_ID,
    name: 'SiliconFlow（Qwen3.5-4B 免费）',
    baseUrl,
    auth: {
      apiKey: {
        name: 'SiliconFlow API key',
        resolve: async () => ({
          auth: { apiKey: process.env.SILICONFLOW_API_KEY ?? '' },
          source: 'SILICONFLOW_API_KEY',
        }),
      },
    },
    models: [
      {
        id: modelId,
        name: modelId,
        api: 'openai-completions',
        provider: SILICONFLOW_PROVIDER_ID,
        baseUrl,
        input: ['text'],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        // reasoning=true 才走 thinkingFormat 分支：thinkingLevel=off 时发 enable_thinking=false。
        reasoning: true,
        contextWindow,
        maxTokens,
        compat: {
          thinkingFormat: 'qwen',
          maxTokensField: 'max_tokens',
          supportsDeveloperRole: false,
          supportsStore: false,
          supportsReasoningEffort: false,
          supportsUsageInStreaming: true,
          supportsStrictMode: false,
        },
      },
    ],
    api: openAICompletionsApi(),
  });
}
