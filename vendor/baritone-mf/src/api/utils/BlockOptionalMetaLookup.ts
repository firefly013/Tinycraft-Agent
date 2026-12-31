// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/utils/BlockOptionalMetaLookup.java

import { BlockOptionalMeta, itemStackHash } from './BlockOptionalMeta'
import { BlockState, type BlockDef } from '../../utils/BlockState'
import type { ItemLike } from './PlayerLike'

export type BlockOptionalMetaLookupInput = BlockOptionalMeta | BlockDef | string

function toBlockOptionalMeta (input: BlockOptionalMetaLookupInput): BlockOptionalMeta {
  if (input instanceof BlockOptionalMeta) {
    return input
  }
  return typeof input === 'string' ? new BlockOptionalMeta(input) : new BlockOptionalMeta(input)
}

/**
 * @author Brady
 * @since 9/23/2018
 */
export class BlockOptionalMetaLookup {
  private readonly blockSet: Set<number>
  private readonly blockStateSet: Set<number>
  private readonly stackHashes: Set<number>
  private readonly boms: BlockOptionalMeta[]

  constructor (boms: readonly BlockOptionalMeta[], considerSilkTouch: boolean)
  constructor (elements: readonly BlockOptionalMetaLookupInput[])
  constructor (...elements: BlockOptionalMetaLookupInput[])
  constructor (
    first?: readonly BlockOptionalMetaLookupInput[] | BlockOptionalMetaLookupInput,
    second?: boolean | BlockOptionalMetaLookupInput,
    ...rest: BlockOptionalMetaLookupInput[]
  ) {
    if (Array.isArray(first) && ((second !== undefined && typeof second !== 'boolean') || rest.length > 0)) {
      throw new Error('IllegalArgumentException: Expected a single list of entries or variadic entries')
    }
    let boms: BlockOptionalMeta[]
    if (Array.isArray(first) && typeof second === 'boolean') {
      boms = (first as readonly BlockOptionalMeta[]).map(
        bom => new BlockOptionalMeta(bom, second)
      )
    } else {
      const elements: BlockOptionalMetaLookupInput[] = []
      if (first !== undefined) {
        if (Array.isArray(first)) {
          elements.push(...(first as readonly BlockOptionalMetaLookupInput[]))
        } else {
          elements.push(first as BlockOptionalMetaLookupInput)
        }
      }
      if (second !== undefined && typeof second !== 'boolean') {
        elements.push(second)
      }
      elements.push(...rest)
      boms = elements.map(toBlockOptionalMeta)
    }

    const blockSet = new Set<number>()
    const blockStateSet = new Set<number>()
    const stackHashes = new Set<number>()
    for (const bom of boms) {
      blockSet.add(bom.getBlock().id)
      for (const stateHash of bom.stateHashes()) {
        blockStateSet.add(stateHash)
      }
      for (const stackHash of bom.stackHashes()) {
        stackHashes.add(stackHash)
      }
    }
    this.boms = boms
    this.blockSet = blockSet
    this.blockStateSet = blockStateSet
    this.stackHashes = stackHashes
  }

  has (block: BlockDef): boolean
  has (state: BlockState): boolean
  has (stack: ItemLike): boolean
  has (value: BlockDef | BlockState | ItemLike): boolean {
    if (value instanceof BlockState) {
      return this.blockStateSet.has(value.stateId)
    }
    if ('count' in value) {
      return this.stackHashes.has(itemStackHash(value))
    }
    return this.blockSet.has(value.id)
  }

  /** Fast state-id membership used by the world scanners (same set as has(BlockState)). */
  hasStateId (stateId: number): boolean {
    return this.blockStateSet.has(stateId)
  }

  blocks (): BlockOptionalMeta[] {
    return [...this.boms]
  }

  toString (): string {
    return `BlockOptionalMetaLookup{[${this.boms.map(bom => bom.toString()).join(', ')}]}`
  }
}
