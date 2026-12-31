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
 * 1M 上下文、384K 最大输出、图片输入模态与 qwen 思考格式（low / high / max）。
 * 上游实际能力以服务端为准；这里只声明客户端配置。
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
        // 不在 pi-durable 工具层缩小或重编码图片：显式声明安全整数上限，避免未配置缩放参数时
        // 回退到工具的 2000×2000 / 4.5MiB 默认值。这是客户端工具配置，不代表上游端点无尺寸/字节限制。
        inputLimits: {
          images: {
            resize: {
              maxWidth: Number.MAX_SAFE_INTEGER,
              maxHeight: Number.MAX_SAFE_INTEGER,
              maxBytes: Number.MAX_SAFE_INTEGER,
            },
          },
        },
      },
    ],
    api: openAICompletionsApi(),
  });
}
