/**
 * supervisor 启动自我进化 Bot 的环境变量。
 *
 * 配置/人设留在主仓库（worktree 里没有 bots/），会话/日志仍写 worktree。
 * 思考默认 low：写代码需要一定推理，又不至于拖慢游戏反应；SELF_THINKING 可覆盖。
 */
export const DEFAULT_SELF_THINKING = 'low';

export function selfBotEnv(base: NodeJS.ProcessEnv, worktree: string, mainRepo: string): NodeJS.ProcessEnv {
  return {
    ...base,
    SELF_TOOLS: '1',
    SELF_REPO: worktree,
    CONFIG_ROOT: mainRepo,
    THINKING: base.SELF_THINKING ?? DEFAULT_SELF_THINKING,
  };
}
