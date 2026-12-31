// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/schematic/SubstituteSchematic.java

import { BlockState, Blocks, type BlockDef } from '../../utils/BlockState'
import { getRegistryBlock, type BlockStatePropertyDef } from '../../utils/BlockRegistry'
import { AbstractSchematic } from './AbstractSchematic'
import type { ISchematic } from './ISchematic'

function sameBlock (a: BlockDef, b: BlockDef): boolean {
  return a.id === b.id && a.name === b.name
}

// Vanilla StateHolder#setValue resolves properties by Property instance identity
// (Reference2ObjectArrayMap), not by name: two blocks can share a property name while using
// different Property definitions (e.g. 6-way FACING on observer vs 4-way facing on stairs,
// or 3-value cocoa age vs 8-value crop age). Property definitions have no stable identity in
// minecraft-data, so identity is modelled by the definition itself: name, value type and the
// exact set of accepted values.
function propertySignature (def: BlockStatePropertyDef): string {
  if (def.values === undefined) {
    return `${def.name}|${def.type}|${def.num_values}`
  }
  const values = def.type === 'int'
    ? [...def.values].sort((a, b) => Number(a) - Number(b))
    : [...def.values].sort()
  return `${def.name}|${def.type}|${values.join(',')}`
}

export class SubstituteSchematic extends AbstractSchematic {
  private readonly schematic: ISchematic
  private readonly substitutions: ReadonlyMap<BlockDef, readonly BlockDef[]>
  private readonly blockStateCache = new Map<BlockState, Map<BlockDef, BlockState>>()

  constructor (
    schematic: ISchematic,
    substitutions: ReadonlyMap<BlockDef, readonly BlockDef[]>
  ) {
    super(schematic.widthX(), schematic.heightY(), schematic.lengthZ())
    this.schematic = schematic
    this.substitutions = substitutions
  }

  override inSchematic (x: number, y: number, z: number, currentState: BlockState | null): boolean {
    return this.schematic.inSchematic(x, y, z, currentState)
  }

  override desiredState (
    x: number,
    y: number,
    z: number,
    current: BlockState | null,
    approxPlaceable: BlockState[]
  ): BlockState {
    const desired = this.schematic.desiredState(x, y, z, current, approxPlaceable)
    const desiredBlock = desired.getBlock()
    const substitutes = this.lookupSubstitutes(desiredBlock)
    if (substitutes === null) {
      return desired
    }
    const currentBlock = current === null ? null : current.getBlock()
    if (
      currentBlock !== null &&
      current !== null &&
      !current.isAir() &&
      substitutes.some(substitute => sameBlock(substitute, currentBlock))
    ) {
      // don't preserve air, it's almost always there and almost never wanted
      return this.withBlock(desired, currentBlock)
    }
    for (const substitute of substitutes) {
      if (BlockState.fromName(substitute.name).isAir()) {
        return current !== null && current.isAir() ? current : BlockState.fromName(Blocks.AIR.name)
      }
      for (const placeable of approxPlaceable) {
        if (sameBlock(substitute, placeable.getBlock())) {
          return this.withBlock(desired, placeable.getBlock())
        }
      }
    }
    const first = substitutes[0]
    if (first === undefined) {
      throw new Error('IndexOutOfBoundsException: substitutions list is empty')
    }
    return BlockState.fromName(first.name)
  }

  private lookupSubstitutes (block: BlockDef): readonly BlockDef[] | null {
    for (const [key, value] of this.substitutions) {
      if (sameBlock(key, block)) {
        return value
      }
    }
    return null
  }

  private withBlock (state: BlockState, block: BlockDef): BlockState {
    const cached = this.blockStateCache.get(state)?.get(block)
    if (cached !== undefined) {
      return cached
    }
    const sourceDefs = new Map(
      (getRegistryBlock(state.getBlock().name).states ?? [])
        .map(def => [def.name, propertySignature(def)] as const)
    )
    const targetDefs = new Map(
      (getRegistryBlock(block.name).states ?? [])
        .map(def => [def.name, propertySignature(def)] as const)
    )
    const copied: Record<string, string | number | boolean> = {}
    for (const [property, value] of Object.entries(state.getProperties())) {
      const sourceSignature = sourceDefs.get(property)
      const targetSignature = targetDefs.get(property)
      if (sourceSignature !== undefined && sourceSignature === targetSignature) {
        copied[property] = value
      }
    }
    const newState = BlockState.fromName(block.name, copied)
    let byBlock = this.blockStateCache.get(state)
    if (byBlock === undefined) {
      byBlock = new Map()
      this.blockStateCache.set(state, byBlock)
    }
    byBlock.set(block, newState)
    return newState
  }
}
