/**
 * 聊天判级：身体只如实转发"有人说了什么"，这里决定"要不要叫模型、叫多大声"。
 *
 * 基线只有玩家，没有队友/profile，所以规则比旧项目少：
 *   - 玩家说的话统一 → L3，带 expectReply；不做"急停词 L4"的启发式；
 *   - 私聊同样处理，文本里注明（whisper 来自 playerChat 包的结构化 targetName）。
 *
 * 服务器/命令回执不再从这里走：它们从 systemChat 包到达（message 事件的
 * system 位），由 chat.system 原样注入。旧 COMMAND_FEEDBACK_PREFIXES 前缀表
 * 在生产是死代码（回执从不进玩家聊天路径），已删除（去文本匹配 A 阶段）。
 * 复读抑制已整条删除（B12，2026-12-12 用户已接受代价）：宏或连发重复同一句话时，
 * 每条都 L3 唤醒并进上下文。
 * 点名检测已随 addressed 残骸删除：路由从不看它、标注零信息——
 * 是否点名由模型从原文自己读。
 */

export interface ChatInput {
  username: string;
  message: string;
  whisper?: boolean;
}

export interface ChatDecision {
  level: 3;
  expectReply: true;
  /** 给模型看的正文。 */
  text: string;
}

/** 玩家消息 → L3 唤醒文本。全部结构化输入，零文本匹配。 */
export function classifyChat(input: ChatInput): ChatDecision {
  const { username, message, whisper } = input;
  const where = whisper ? '（这是私聊，别人听不到）' : '';
  const text =
    `玩家 ${username} 对你说：${message}${where}\n` +
    `**有人在直接跟你说话，先用一句文字回应（会自动进公聊），再继续手上的活。**`;

  return { level: 3, expectReply: true, text };
}
