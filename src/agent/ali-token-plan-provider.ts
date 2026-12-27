/**
 * 阿里 Token Plan（千问 AI 平台）供应商，OpenAI 兼容接口。
 *
 * 配置口径来自 CC-Switch 的“千问AI平台 Token Plan”：
 *   baseUrl https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1
 *   model   deepseek-v4.1-flash-1214
 *
 * 环境变量：
 *   ALI_TOKEN_PLAN_API_KEY  必填（放 .env，别提交）
 *
 * 模型元数据对齐 pi-ai 内置 qwen-token-plan-cn 目录里的 deepseek-v4.1-flash：
 * 1M 上下文、384K 最大输出、支持图片输入与 qwen 思考格式（low / high / max）。
 * 实际端点实测：tool use、reasoning_content、图片与 cache_control 均可用。
 */
import { createProvider } from '@earendil-works/pi-ai/models';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';

export const ALI_TOKEN_PLAN_PROVIDER_ID = 'ali-token-plan';
export const ALI_TOKEN_PLAN_BASE_URL = 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1';
export const ALI_TOKEN_PLAN_MODEL = 'deepseek-v4.1-flash-1214';

/** 构造阿里 Token Plan provider；只暴露白名单模型。 */
export function aliTokenPlanProvider() {
  return createProvider({
    id: ALI_TOKEN_PLAN_PROVIDER_ID,
    name: '阿里 Token Plan（DeepSeek-V4.1-Flash-1214）',
    baseUrl: ALI_TOKEN_PLAN_BASE_URL,
    auth: {
      apiKey: {
        name: '阿里 Token Plan API key',
        resolve: async () => {
          const apiKey = process.env.ALI_TOKEN_PLAN_API_KEY;
          if (apiKey == null || apiKey === '') return undefined;
          return { auth: { apiKey }, source: 'ALI_TOKEN_PLAN_API_KEY' };
        },
      },
    },
    models: [
      {
        id: ALI_TOKEN_PLAN_MODEL,
        name: 'DeepSeek-V4.1-Flash-1214',
        api: 'openai-completions',
        provider: ALI_TOKEN_PLAN_PROVIDER_ID,
        baseUrl: ALI_TOKEN_PLAN_BASE_URL,
        input: ['text', 'image'],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        reasoning: true,
        contextWindow: 1_000_000,
        maxTokens: 384_000,
        thinkingLevelMap: {
          off: null,
          minimal: null,
          low: 'low',
          medium: null,
          high: 'high',
          xhigh: null,
          max: 'max',
        },
        compat: {
          supportsStrictMode: true,
          thinkingFormat: 'qwen',
          supportsDeveloperRole: false,
          supportsStore: false,
          supportsReasoningEffort: true,
        },
        inputLimits: {
          images: { resize: { maxWidth: 2000, maxHeight: 2000, maxBytes: 4_718_592, jpegQuality: 80 } },
        },
      },
    ],
    api: openAICompletionsApi(),
  });
}
