// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/argparser/DefaultArgParsers.java
// (parsing primitives shared by the default arg parsers)

/**
 * Value parsers matching Java's Integer/Long/Float/Double/Boolean parsing used upstream.
 */
export class ArgParser {
  static readonly TRUTHY_VALUES: readonly string[] = ['1', 'true', 'yes', 't', 'y', 'on', 'enable']
  static readonly FALSY_VALUES: readonly string[] = ['0', 'false', 'no', 'f', 'n', 'off', 'disable']

  private static readonly FLOAT_PATTERN = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)|)$/

  static parseInteger (raw: string): number {
    if (!/^[+-]?\d+$/.test(raw)) {
      throw new Error(`For input string: "${raw}"`)
    }
    const value = Number(raw)
    if (!Number.isInteger(value) || value < -2147483648 || value > 2147483647) {
      throw new Error(`For input string: "${raw}"`)
    }
    return value === 0 ? 0 : value
  }

  static parseLong (raw: string): number {
    if (!/^[+-]?\d+$/.test(raw)) {
      throw new Error(`For input string: "${raw}"`)
    }
    const digits = raw.startsWith('+') ? raw.slice(1) : raw
    const value = BigInt(digits)
    if (value < -(1n << 63n) || value > (1n << 63n) - 1n) {
      throw new Error(`For input string: "${raw}"`)
    }
    return Number(raw)
  }

  static parseFloat (raw: string): number {
    if (!this.FLOAT_PATTERN.test(raw) || raw === '') {
      throw new Error(`For input string: "${raw}"`)
    }
    return Math.fround(Number(raw))
  }

  static parseDouble (raw: string): number {
    if (!this.FLOAT_PATTERN.test(raw) || raw === '') {
      throw new Error(`For input string: "${raw}"`)
    }
    return Number(raw)
  }

  static parseBoolean (raw: string): boolean {
    const value = raw.toLowerCase()
    if (ArgParser.TRUTHY_VALUES.includes(value)) {
      return true
    }
    if (ArgParser.FALSY_VALUES.includes(value)) {
      return false
    }
    throw new Error('invalid boolean')
  }
}
