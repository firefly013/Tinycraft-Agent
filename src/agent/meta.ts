/**
 * 持久元数据读取：蓝图与建筑会话共用这一条路径。
 *
 * 文件不存在、JSON 损坏、形状不对都按"没有这份 meta"处理；
 * 具体怎么向调用方措辞由各自模块决定。
 */
import { existsSync, readFileSync } from 'node:fs';

export function readMeta<T>(path: string, isValid: (meta: unknown) => meta is T): T | null {
  if (!existsSync(path)) return null;
  try {
    const meta: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return isValid(meta) ? meta : null;
  } catch {
    return null;
  }
}
