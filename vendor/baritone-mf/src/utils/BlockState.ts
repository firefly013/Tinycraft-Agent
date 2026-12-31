import {
  createBlockForStateId,
  createBlockFromName,
  getBlockDefForStateId,
  type PrismarineBlock
} from './BlockRegistry'
import { mirrorBlockState, rotateBlockState } from './BlockStateTransform'
import { BLOCK_OUTLINE_SHAPES } from './generated/blockOutlineShapes'
import type { SchematicMirror, SchematicRotation } from '../api/Settings'

export interface BlockDef {
  readonly id: number
  readonly name: string
}

export interface FluidState {
  isEmpty (): boolean
  isWater (): boolean
  isLava (): boolean
}

const AIR_BLOCK_NAMES = new Set(['air', 'cave_air', 'void_air'])

// LiquidBlockContainer implementations without a waterlogged block state.
const WATER_FLUID_BLOCK_NAMES = new Set([
  'seagrass',
  'tall_seagrass',
  'kelp',
  'kelp_plant',
  'bubble_column'
])

function fluidState (kind: 'empty' | 'water' | 'lava'): FluidState {
  return Object.freeze({
    isEmpty: () => kind === 'empty',
    isWater: () => kind === 'water',
    isLava: () => kind === 'lava'
  })
}

const EMPTY_FLUID = fluidState('empty')
const WATER_FLUID = fluidState('water')
const LAVA_FLUID = fluidState('lava')

function computeFluidState (name: string, waterlogged: boolean): FluidState {
  if (name === 'water') return WATER_FLUID
  if (name === 'lava') return LAVA_FLUID
  if (waterlogged) return WATER_FLUID
  if (WATER_FLUID_BLOCK_NAMES.has(name)) return WATER_FLUID
  return EMPTY_FLUID
}

/**
 * Immutable view of a 1.21.4 block state. Instances are cached per stateId;
 * BlockDef values are singletons per block id.
 */
export class BlockState {
  private static readonly instances = new Map<number, BlockState>()
  private static readonly rotateCache = new Map<string, BlockState>()
  private static readonly mirrorCache = new Map<string, BlockState>()

  readonly stateId: number
  private readonly blockName: string
  private readonly blockDef: BlockDef
  private readonly properties: Record<string, string | number | boolean>
  private readonly shapes: number[][]
  private readonly outlineShapes: readonly (readonly number[])[]
  private readonly boundingBox: string
  private readonly hardness: number
  private readonly diggable: boolean
  private readonly waterlogged: boolean
  private readonly fluid: FluidState
  private readonly air: boolean

  private constructor (prismarineBlock: PrismarineBlock) {
    this.stateId = prismarineBlock.stateId
    this.blockName = prismarineBlock.name
    this.blockDef = getBlockDefForStateId(prismarineBlock.stateId)
    this.properties = prismarineBlock.getProperties()
    this.shapes = prismarineBlock.shapes
    this.outlineShapes = BLOCK_OUTLINE_SHAPES.get(prismarineBlock.stateId) ?? this.shapes
    this.boundingBox = prismarineBlock.boundingBox
    this.hardness = prismarineBlock.hardness
    this.diggable = prismarineBlock.diggable
    this.waterlogged = this.properties.waterlogged === true
    this.fluid = computeFluidState(this.blockName, this.waterlogged)
    this.air = AIR_BLOCK_NAMES.has(this.blockName)
  }

  static fromStateId (stateId: number): BlockState {
    const cached = BlockState.instances.get(stateId)
    if (cached) return cached
    return BlockState.getOrCreate(createBlockForStateId(stateId))
  }

  static fromName (
    name: string,
    properties?: Record<string, string | number | boolean>
  ): BlockState {
    return BlockState.getOrCreate(createBlockFromName(name, properties))
  }

  private static getOrCreate (block: PrismarineBlock): BlockState {
    const cached = BlockState.instances.get(block.stateId)
    if (cached) return cached
    const state = new BlockState(block)
    BlockState.instances.set(block.stateId, state)
    return state
  }

  getName (): string {
    return this.blockName
  }

  getBlock (): BlockDef {
    return this.blockDef
  }

  is (block: BlockDef): boolean {
    return this.blockDef.id === block.id && this.blockDef.name === block.name
  }

  isAir (): boolean {
    return this.air
  }

  isLiquid (): boolean {
    return !this.fluid.isEmpty()
  }

  isWaterlogged (): boolean {
    return this.waterlogged
  }

  getValue (prop: string): string | number | boolean | undefined {
    return this.properties[prop]
  }

  hasProperty (prop: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.properties, prop)
  }

  getProperties (): Readonly<Record<string, string | number | boolean>> {
    return this.properties
  }

  /** Mirrors net.minecraft.world.level.block.state.BlockState#rotate. */
  rotate (rotation: SchematicRotation): BlockState {
    if (rotation === 'NONE') return this
    const key = `${this.stateId}|${rotation}`
    const cached = BlockState.rotateCache.get(key)
    if (cached) return cached
    const rotated = BlockState.fromName(
      this.blockName,
      rotateBlockState(this.blockName, this.properties, rotation)
    )
    BlockState.rotateCache.set(key, rotated)
    return rotated
  }

  /** Mirrors net.minecraft.world.level.block.state.BlockState#mirror. */
  mirror (mirror: SchematicMirror): BlockState {
    if (mirror === 'NONE') return this
    const key = `${this.stateId}|${mirror}`
    const cached = BlockState.mirrorCache.get(key)
    if (cached) return cached
    const mirrored = BlockState.fromName(
      this.blockName,
      mirrorBlockState(this.blockName, this.properties, mirror)
    )
    BlockState.mirrorCache.set(key, mirrored)
    return mirrored
  }

  getFluidState (): FluidState {
    return this.fluid
  }

  /** Collision shape (BlockState#getCollisionShape, ClipContext.Block.COLLIDER). */
  getShapes (): number[][] {
    return this.shapes
  }

  /**
   * Outline shape (BlockState#getShape, ClipContext.Block.OUTLINE) evaluated in vanilla's empty
   * world with CollisionContext.empty(), as used by vanilla ray traces and objectMouseOver.
   * Falls back to the prismarine collision shape table for states where the two coincide.
   */
  getOutlineShapes (): readonly (readonly number[])[] {
    return this.outlineShapes
  }

  getBoundingBox (): string {
    return this.boundingBox
  }

  getHardness (): number {
    return this.hardness
  }

  isDiggable (): boolean {
    return this.diggable
  }

  /** Mirrors vanilla StateHolder#toString: Block{minecraft:name}[prop=value,...]. */
  toString (): string {
    let result = `Block{minecraft:${this.blockName}}`
    const entries = Object.entries(this.properties)
    if (entries.length > 0) {
      result += '[' + entries.map(([key, value]) => `${key}=${String(value)}`).join(',') + ']'
    }
    return result
  }
}

export { Blocks, blockByName } from './Blocks'
