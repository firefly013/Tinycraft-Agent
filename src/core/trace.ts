/**
 * 轨迹：控制面每次转移一行，用来回答"刚才这 9 秒发生了什么"。
 *
 * 内存里保留全部轨迹，落盘是 JSONL（由装配方接）。
 */

export interface TraceNote {
  /** 绝对时间（毫秒）。 */
  t: number;
  kind: string;
  detail: string;
}

/** 一条轨迹渲染成 `+1.2s kind detail`；`base` 是相对时间原点。 */
export function formatNote(note: TraceNote, base: number): string {
  const dt = ((note.t - base) / 1000).toFixed(1);
  return `+${dt}s ${note.kind.padEnd(8)} ${note.detail}`;
}

/** 内存轨迹：只追加、不设容量上限（一次会话的转移量很小）。 */
export class Trace {
  private readonly notes: TraceNote[] = [];
  /** 第一条轨迹的时间，格式化时的相对原点。 */
  readonly base: number;

  constructor(base = Date.now()) {
    this.base = base;
  }

  push(note: TraceNote): void {
    this.notes.push(note);
  }

  get size(): number {
    return this.notes.length;
  }

  recent(count?: number): readonly TraceNote[] {
    return count == null ? this.notes : this.notes.slice(-Math.max(1, Math.floor(count)));
  }

  lines(count?: number): string[] {
    return this.recent(count).map((note) => formatNote(note, this.base));
  }
}
