// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/elytra/PathCalculationException.java

/**
 * @author Brady
 */
export class PathCalculationException extends Error {
  constructor (message: string) {
    super(message)
    this.name = 'PathCalculationException'
  }
}
