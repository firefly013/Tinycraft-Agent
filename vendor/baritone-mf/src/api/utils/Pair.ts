// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/utils/Pair.java

function valueEquals(x: unknown, y: unknown): boolean {
  if (x === y) {
    return true
  }
  if (x !== null && x !== undefined && typeof (x as { equals?: unknown }).equals === 'function') {
    return (x as { equals(v: unknown): boolean }).equals(y)
  }
  return false
}

/**
 * @author Brady
 */
export class Pair<A, B> {
  private readonly a: A
  private readonly b: B

  constructor(a: A, b: B) {
    this.a = a
    this.b = b
  }

  first(): A {
    return this.a
  }

  second(): B {
    return this.b
  }

  equals(o: unknown): boolean {
    if (this === o) {
      return true
    }
    if (o === null || o === undefined || (o as object).constructor !== Pair) {
      return false
    }
    const pair = o as Pair<unknown, unknown>
    return valueEquals(this.a, pair.a) && valueEquals(this.b, pair.b)
  }
}
