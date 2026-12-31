// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/schematic/MirroredSchematic.java

import type { BlockState } from '../../utils/BlockState'
import type { SchematicMirror } from '../Settings'
import { AbstractSchematic } from './AbstractSchematic'
import type { ISchematic } from './ISchematic'

export class MirroredSchematic extends AbstractSchematic {
  private readonly schematic: ISchematic
  private readonly mirrorMode: SchematicMirror

  constructor (schematic: ISchematic, mirror: SchematicMirror) {
    super()
    this.schematic = schematic
    this.mirrorMode = mirror
  }

  override inSchematic (x: number, y: number, z: number, currentState: BlockState | null): boolean {
    return this.schematic.inSchematic(
      MirroredSchematic.mirrorX(x, this.widthX(), this.mirrorMode),
      y,
      MirroredSchematic.mirrorZ(z, this.lengthZ(), this.mirrorMode),
      MirroredSchematic.mirrorState(currentState, this.mirrorMode)
    )
  }

  override desiredState (
    x: number,
    y: number,
    z: number,
    current: BlockState | null,
    approxPlaceable: BlockState[]
  ): BlockState {
    return MirroredSchematic.mirrorState(
      this.schematic.desiredState(
        MirroredSchematic.mirrorX(x, this.widthX(), this.mirrorMode),
        y,
        MirroredSchematic.mirrorZ(z, this.lengthZ(), this.mirrorMode),
        MirroredSchematic.mirrorState(current, this.mirrorMode),
        MirroredSchematic.mirrorStates(approxPlaceable, this.mirrorMode)
      ),
      this.mirrorMode
    )
  }

  override reset (): void {
    this.schematic.reset()
  }

  override widthX (): number {
    return this.schematic.widthX()
  }

  override heightY (): number {
    return this.schematic.heightY()
  }

  override lengthZ (): number {
    return this.schematic.lengthZ()
  }

  private static mirrorX (x: number, sizeX: number, mirror: SchematicMirror): number {
    switch (mirror) {
      case 'NONE':
      case 'LEFT_RIGHT':
        return x
      case 'FRONT_BACK':
        return sizeX - x - 1
      default:
        throw new Error(`IllegalArgumentException: Unknown mirror ${String(mirror)}`)
    }
  }

  private static mirrorZ (z: number, sizeZ: number, mirror: SchematicMirror): number {
    switch (mirror) {
      case 'NONE':
      case 'FRONT_BACK':
        return z
      case 'LEFT_RIGHT':
        return sizeZ - z - 1
      default:
        throw new Error(`IllegalArgumentException: Unknown mirror ${String(mirror)}`)
    }
  }

  private static mirrorState (state: BlockState, mirror: SchematicMirror): BlockState
  private static mirrorState (state: BlockState | null, mirror: SchematicMirror): BlockState | null
  private static mirrorState (state: BlockState | null, mirror: SchematicMirror): BlockState | null {
    if (state === null) return null
    return state.mirror(mirror)
  }

  private static mirrorStates (states: BlockState[], mirror: SchematicMirror): BlockState[] {
    return states.map(state => state.mirror(mirror))
  }
}
