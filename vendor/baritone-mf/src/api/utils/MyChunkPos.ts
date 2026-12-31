// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/utils/MyChunkPos.java

/**
 * Need a non obfed chunkpos that we can load using GSON
 */
export class MyChunkPos {
  x: number
  z: number

  constructor (x: number = 0, z: number = 0) {
    this.x = x
    this.z = z
  }

  toString (): string {
    return `${this.x}, ${this.z}`
  }
}
