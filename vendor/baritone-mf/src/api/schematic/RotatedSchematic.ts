// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/schematic/RotatedSchematic.java

import type { BlockState } from '../../utils/BlockState'
import type { SchematicRotation } from '../Settings'
import { AbstractSchematic } from './AbstractSchematic'
import type { ISchematic } from './ISchematic'

export class RotatedSchematic extends AbstractSchematic {
  private readonly schematic: ISchematic
  private readonly rotation: SchematicRotation
  private readonly inverseRotation: SchematicRotation

  constructor (schematic: ISchematic, rotation: SchematicRotation) {
    super()
    this.schematic = schematic
    this.rotation = rotation
    this.inverseRotation = RotatedSchematic.inverseOf(rotation)
  }

  override inSchematic (x: number, y: number, z: number, currentState: BlockState | null): boolean {
    return this.schematic.inSchematic(
      RotatedSchematic.rotateX(x, z, this.widthX(), this.lengthZ(), this.inverseRotation),
      y,
      RotatedSchematic.rotateZ(x, z, this.widthX(), this.lengthZ(), this.inverseRotation),
      RotatedSchematic.rotateState(currentState, this.inverseRotation)
    )
  }

  override desiredState (
    x: number,
    y: number,
    z: number,
    current: BlockState | null,
    approxPlaceable: BlockState[]
  ): BlockState {
    return RotatedSchematic.rotateState(
      this.schematic.desiredState(
        RotatedSchematic.rotateX(x, z, this.widthX(), this.lengthZ(), this.inverseRotation),
        y,
        RotatedSchematic.rotateZ(x, z, this.widthX(), this.lengthZ(), this.inverseRotation),
        RotatedSchematic.rotateState(current, this.inverseRotation),
        RotatedSchematic.rotateStates(approxPlaceable, this.inverseRotation)
      ),
      this.rotation
    )
  }

  override reset (): void {
    this.schematic.reset()
  }

  override widthX (): number {
    return RotatedSchematic.flipsCoordinates(this.rotation) ? this.schematic.lengthZ() : this.schematic.widthX()
  }

  override heightY (): number {
    return this.schematic.heightY()
  }

  override lengthZ (): number {
    return RotatedSchematic.flipsCoordinates(this.rotation) ? this.schematic.widthX() : this.schematic.lengthZ()
  }

  private static inverseOf (rotation: SchematicRotation): SchematicRotation {
    switch (rotation) {
      case 'NONE':
        return 'NONE'
      case 'CLOCKWISE_90':
        return 'COUNTERCLOCKWISE_90'
      case 'CLOCKWISE_180':
        return 'CLOCKWISE_180'
      case 'COUNTERCLOCKWISE_90':
        return 'CLOCKWISE_90'
      default:
        throw new Error(`IllegalArgumentException: Unknown rotation ${String(rotation)}`)
    }
  }

  /** Whether rotation swaps the x and z components. */
  private static flipsCoordinates (rotation: SchematicRotation): boolean {
    return rotation === 'CLOCKWISE_90' || rotation === 'COUNTERCLOCKWISE_90'
  }

  /** The x component of x,z after applying the rotation. */
  private static rotateX (
    x: number,
    z: number,
    sizeX: number,
    sizeZ: number,
    rotation: SchematicRotation
  ): number {
    switch (rotation) {
      case 'NONE':
        return x
      case 'CLOCKWISE_90':
        return sizeZ - z - 1
      case 'CLOCKWISE_180':
        return sizeX - x - 1
      case 'COUNTERCLOCKWISE_90':
        return z
      default:
        throw new Error(`IllegalArgumentException: Unknown rotation ${String(rotation)}`)
    }
  }

  /** The z component of x,z after applying the rotation. */
  private static rotateZ (
    x: number,
    z: number,
    sizeX: number,
    sizeZ: number,
    rotation: SchematicRotation
  ): number {
    switch (rotation) {
      case 'NONE':
        return z
      case 'CLOCKWISE_90':
        return x
      case 'CLOCKWISE_180':
        return sizeZ - z - 1
      case 'COUNTERCLOCKWISE_90':
        return sizeX - x - 1
      default:
        throw new Error(`IllegalArgumentException: Unknown rotation ${String(rotation)}`)
    }
  }

  private static rotateState (state: BlockState, rotation: SchematicRotation): BlockState
  private static rotateState (state: BlockState | null, rotation: SchematicRotation): BlockState | null
  private static rotateState (state: BlockState | null, rotation: SchematicRotation): BlockState | null {
    if (state === null) return null
    return state.rotate(rotation)
  }

  private static rotateStates (states: BlockState[], rotation: SchematicRotation): BlockState[] {
    return states.map(state => state.rotate(rotation))
  }
}
