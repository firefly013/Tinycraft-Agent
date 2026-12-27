/**
 * 清理 mineflayer-pathfinder 遗留的“正在挖掘”状态。
 *
 * pathfinder 自己在需要挖穿路径时会维护一个 digging 标志。重置路径时若它仍认为在挖，
 * 会挂上 diggingAborted/diggingCompleted 监听再调用 stopDigging；但如果此刻没有真实
 * 挖掘目标，mineflayer 的 stopDigging 直接返回、不发任何事件，这个标志就永远不落。
 * 之后每次 pathfinder 重置路径都会误取消模型当前真正的 bot.dig，表现为所有 mineBlock
 * 立即报 "Digging aborted"，只能重启进程。
 *
 * 在项目自己的每个 bot.dig 入口统一调用：先把 pathfinder 的事件监听挂上，
 * 若标志仍在，就发一次 diggingAborted 触发它自己的清理回调（pathfinder 监听同一个事件）。
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
export function clearStuckPathfinderMining(bot: any): void {
  const pathfinder = bot?.pathfinder;
  if (pathfinder == null || typeof pathfinder.isMining !== 'function') return;
  if (pathfinder.isMining() !== true) return;
  try {
    // resetPath 在这里挂上 diggingAborted 监听；若没有真实挖掘目标，stopDigging 不会发事件。
    pathfinder.setGoal?.(null);
    if (pathfinder.isMining() === true) bot.emit?.('diggingAborted');
  } catch {
    // 清理失败不能打断后续动作：调用方的 dig 流程会按真实结果报告。
  }
}
