// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/schematic/CompositeSchematic.java

import type { BlockState } from '../../utils/BlockState'
import { AbstractSchematic } from './AbstractSchematic'
import { CompositeSchematicEntry } from './CompositeSchematicEntry'
import type { ISchematic } from './ISchematic'

export class CompositeSchematic extends AbstractSchematic {
  private readonly schematics: CompositeSchematicEntry[] = []
  private schematicArr: CompositeSchematicEntry[] = []

  constructor (x: number, y: number, z: number) {
    super(x, y, z)
    this.recalcArr()
  }

  private recalcArr (): void {
    this.schematicArr = [...this.schematics]
    for (const entry of this.schematicArr) {
      this.x = Math.max(this.x, entry.x + entry.schematic.widthX())
      this.y = Math.max(this.y, entry.y + entry.schematic.heightY())
      this.z = Math.max(this.z, entry.z + entry.schematic.lengthZ())
    }
  }

  put (extra: ISchematic, x: number, y: number, z: number): void {
    this.schematics.push(new CompositeSchematicEntry(extra, x, y, z))
    this.recalcArr()
  }

  private getSchematic (x: number, y: number, z: number, currentState: BlockState | null): CompositeSchematicEntry | null {
    for (const entry of this.schematicArr) {
      if (
        x >= entry.x && y >= entry.y && z >= entry.z &&
        entry.schematic.inSchematic(x - entry.x, y - entry.y, z - entry.z, currentState)
      ) {
        return entry
      }
    }
    return null
  }

  override inSchematic (x: number, y: number, z: number, currentState: BlockState | null): boolean {
    const entry = this.getSchematic(x, y, z, currentState)
    return entry !== null && entry.schematic.inSchematic(x - entry.x, y - entry.y, z - entry.z, currentState)
  }

  override desiredState (
    x: number,
    y: number,
    z: number,
    current: BlockState | null,
    approxPlaceable: BlockState[]
  ): BlockState {
    const entry = this.getSchematic(x, y, z, current)
    if (entry === null) {
      throw new Error("IllegalStateException: couldn't find schematic for this position")
    }
    return entry.schematic.desiredState(x - entry.x, y - entry.y, z - entry.z, current, approxPlaceable)
  }

  override reset (): void {
    for (const entry of this.schematicArr) {
      entry.schematic.reset()
    }
  }
}
