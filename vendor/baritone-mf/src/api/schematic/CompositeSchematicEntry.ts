// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/schematic/CompositeSchematicEntry.java

import type { ISchematic } from './ISchematic'

export class CompositeSchematicEntry {
  constructor (
    readonly schematic: ISchematic,
    readonly x: number,
    readonly y: number,
    readonly z: number
  ) {}
}
