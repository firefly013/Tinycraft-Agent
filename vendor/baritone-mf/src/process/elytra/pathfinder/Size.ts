// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/elytra/pathfinder/Size.java

/** The edge length of a cube in the octree, as a power of two. */
export class Size {
  static readonly X1 = new Size(0)
  static readonly X2 = new Size(1)
  static readonly X4 = new Size(2)
  static readonly X8 = new Size(3)
  static readonly X16 = new Size(4)

  private constructor (private readonly index: number) {}

  ordinal (): number {
    return this.index
  }

  shift (): number {
    return this.index
  }

  width (): number {
    return 1 << this.index
  }

  smaller (): Size {
    return SIZE_VALUES[this.index - 1]!
  }

  larger (): Size {
    return SIZE_VALUES[this.index + 1]!
  }
}

const SIZE_VALUES: Size[] = [Size.X1, Size.X2, Size.X4, Size.X8, Size.X16]
