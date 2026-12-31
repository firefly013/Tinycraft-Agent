// Portable replacement for Java's `Class<T>` argument-type tokens (Integer.class, ...).
// Tokens are compared by identity in ArgParserManager, mirroring upstream's target-class match.

export class ArgType<T> {
  static readonly Integer = new ArgType<number>('Integer')
  static readonly Long = new ArgType<number>('Long')
  static readonly Float = new ArgType<number>('Float')
  static readonly Double = new ArgType<number>('Double')
  static readonly Boolean = new ArgType<boolean>('Boolean')

  readonly name: string
  // Phantom use keeps the generic parameter visible to TypeScript's variance checks.
  declare readonly _type: T

  constructor (name: string) {
    this.name = name
  }

  getName (): string {
    return this.name
  }

  toString (): string {
    return this.name
  }
}
