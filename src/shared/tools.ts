/**
 * 工具声明：模型看到的与身体实现的唯一契约。
 *
 * 动作类工具（action=true）的执行契约统一由 Runner 保证：
 *   调用立刻 accepted 并**结束本轮 run**（`terminate`），完成/失败以 L3 Tool
 *   事件回来再叫醒模型。没有 terminate 的话，框架会在回执之后再问模型一次，
 *   模型只能在一个信息为零的回合里轮询或重发——这是撞锁的来源。
 * 续做策略由身体侧的 resume 钩子决定；控制面只存不透明检查点，不认识工具。
 */

/** 随工具回执直接进入模型上下文的图片；label 是可选的说明文字（如视角名）。 */
export interface ToolImage {
  data: string;
  mimeType: string;
  label?: string;
}

/** 一次工具调用的结果：给模型看的文本 + 是否就此结束本轮。 */
export interface ToolOutcome {
  text: string;
  /** 工具产出图片时直接附加，不返回文件路径让模型自己读。 */
  images?: readonly ToolImage[];
  /**
   * true = 这一轮到此为止，不要再向模型发下一次请求。
   *
   * 只给"动作已下达、身体在跑"的回执：模型该睡，完成事件会再叫醒它。
   * 参数错误 / 身体忙 / 查询类结果一律不发 terminate——那些信息模型现在就要用。
   */
  terminate?: boolean;
}

/** 把图片附件转成工具输出的内容块；有 label 时在图片前插一段文字说明。 */
export function imageOutputParts(
  images: readonly ToolImage[] | undefined,
): ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[] {
  return (images ?? []).flatMap((image) => [
    ...(image.label == null ? [] : [{ type: 'text' as const, text: `图片：${image.label}` }]),
    { type: 'image' as const, data: image.data, mimeType: image.mimeType },
  ]);
}

export interface ToolParam {
  type: 'string' | 'int' | 'float' | 'boolean' | 'array';
  description?: string;
  optional?: boolean;
  min?: number; // 数值下界（含），仅 int/float 校验
  max?: number; // 数值上界（含），仅 int/float 校验
  enum?: readonly string[]; // 字符串参数允许值
  default?: string | number | boolean; // 可选参数缺失时填入 args
  items?: { type: 'string' }; // array 参数元素类型（现在只有 string）
}

export interface ToolDeclaration {
  name: string;
  description: string;
  /** 动作类要占身体通道；查询类不占。 */
  action: boolean;
  params?: Record<string, ToolParam>;
}

export interface ValidationIssue {
  path: string;
  message: string;
}

export type Validation = { ok: true; args: Record<string, unknown> } | { ok: false; issues: ValidationIssue[] };

/**
 * 只校验输入，不裁决意图。
 *
 * 参数名拼错、类型不对、少必填、越界、枚举外 —— 报错，模型能自己修。
 * "该不该挖这块石头"不在这里，也不在任何别的地方。
 *
 * 通过时把缺失可选参数的 default 填进返回的 args（写副本，不动调用方的对象）：
 * 身体于是总看到显式值，不必再各自 `?? 默认`。
 */
export function checkArgs(declaration: ToolDeclaration, args: Record<string, unknown> | null | undefined): Validation {
  const given: Record<string, unknown> = args ?? {};
  const params = declaration.params ?? {};
  const issues: ValidationIssue[] = [];
  const filled: Record<string, unknown> = { ...given };

  for (const key of Object.keys(given)) {
    // Object.hasOwn 只认声明里真实存在的键：`key in params` 会沿原型链命中
    // Object.prototype 成员（toString、constructor、__proto__），未知参数被误判为已知。
    if (!Object.hasOwn(params, key)) issues.push({ path: key, message: '没有这个参数' });
  }
  for (const [key, param] of Object.entries(params)) {
    const value = given[key];
    if (value === undefined || value === null) {
      if (param.optional !== true) {
        issues.push({ path: key, message: '缺少必填参数' });
      } else if (param.default !== undefined) {
        filled[key] = param.default;
      }
      continue;
    }
    if (!matchesType(param.type, value)) {
      issues.push({ path: key, message: `要 ${param.type}，给的是 ${typeof value}` });
      continue;
    }
    if (param.type === 'int' || param.type === 'float') {
      const n = value as number;
      if (param.min !== undefined && n < param.min) {
        issues.push({ path: key, message: `不能小于 ${param.min}，给的是 ${n}` });
      }
      if (param.max !== undefined && n > param.max) {
        issues.push({ path: key, message: `不能大于 ${param.max}，给的是 ${n}` });
      }
    } else if (param.type === 'string' && param.enum !== undefined) {
      const s = value as string;
      if (!param.enum.includes(s)) {
        issues.push({ path: key, message: `只能是 ${param.enum.join('、')} 之一，给的是 ${s}` });
      }
    } else if (param.type === 'array' && param.items !== undefined) {
      const list = value as unknown[];
      for (let i = 0; i < list.length; i++) {
        if (!matchesType(param.items.type, list[i])) {
          issues.push({ path: `${key}[${i}]`, message: `元素要 ${param.items.type}，给的是 ${typeof list[i]}` });
        }
      }
    }
  }

  return issues.length === 0 ? { ok: true, args: filled } : { ok: false, issues };
}

/** 参数类型校验；int 必须是整数，float 接受任意有限数，array 用 Array.isArray。 */
function matchesType(type: ToolParam['type'], value: unknown): boolean {
  switch (type) {
    case 'string':
      return typeof value === 'string';
    case 'boolean':
      return typeof value === 'boolean';
    case 'int':
      return typeof value === 'number' && Number.isInteger(value);
    case 'float':
      return typeof value === 'number' && Number.isFinite(value);
    case 'array':
      return Array.isArray(value);
    default:
      return false;
  }
}
