// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/process/IBuilderProcess.java
//
// TS adaptations:
// - java.io.File maps to a Node file path string.
// - Java Optional<Integer> maps to number | null.
// - Java Vec3i origin accepts any position-shaped value (BlockPos/BetterBlockPos/Vec3i).

import type { Vec3i } from '../Settings'
import type { ISchematic } from '../schematic/ISchematic'
import type { BlockPos } from '../utils/BlockPos'
import type { BlockState } from '../../utils/BlockState'
import type { IBaritoneProcess } from './IBaritoneProcess'

/**
 * @author Brady
 * @since 1/15/2019
 */
export interface IBuilderProcess extends IBaritoneProcess {
  /**
   * Requests a build for the specified schematic, labeled as specified, with the specified origin.
   *
   * @param name      A user-friendly name for the schematic
   * @param schematic The object representation of the schematic
   * @param origin    The origin position of the schematic being built
   */
  build(name: string, schematic: ISchematic, origin: Vec3i): void

  /**
   * Requests a build for the specified schematic, labeled as specified, with the specified origin.
   *
   * @param name      A user-friendly name for the schematic
   * @param schematic The file path of the schematic
   * @param origin    The origin position of the schematic being built
   * @return Whether or not the schematic was able to load from file
   */
  build(name: string, schematic: string, origin: Vec3i): boolean

  /**
   * @deprecated Use build(name, file, origin) with the schematic file path.
   */
  build(schematicFile: string, origin: BlockPos): boolean

  buildOpenSchematic(): void

  buildOpenLitematic(i: number): void

  pause(): void

  isPaused(): boolean

  resume(): void

  clearArea(corner1: BlockPos, corner2: BlockPos): void

  /**
   * @return A list of block states that are estimated to be placeable by this builder process. You can use this in
   * schematics, for example, to pick a state that the builder process will be happy with, because any variation will
   * cause it to give up. This is updated every tick, but only while the builder process is active.
   */
  getApproxPlaceable(): BlockState[]

  /**
   * Returns the lower bound of the current mining layer if buildInLayers is true.
   * If buildInLayers is false, this will return null.
   * @return The lower bound of the current mining layer
   */
  getMinLayer(): number | null

  /**
   * Returns the upper bound of the current mining layer if buildInLayers is true.
   * If buildInLayers is false, this will return null.
   * @return The upper bound of the current mining layer
   */
  getMaxLayer(): number | null
}
