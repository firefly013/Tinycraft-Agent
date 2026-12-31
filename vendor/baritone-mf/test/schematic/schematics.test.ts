import { describe, expect, it, vi } from 'vitest'
import { AbstractMask, AbstractStaticMask } from '../../src/api/schematic/mask/AbstractMask'
import { BinaryOperatorMask } from '../../src/api/schematic/mask/operator/BinaryOperatorMask'
import { NotMask } from '../../src/api/schematic/mask/operator/NotMask'
import { PreComputedMask } from '../../src/api/schematic/mask/PreComputedMask'
import { CylinderMask } from '../../src/api/schematic/mask/shape/CylinderMask'
import { SphereMask } from '../../src/api/schematic/mask/shape/SphereMask'
import { AbstractSchematic } from '../../src/api/schematic/AbstractSchematic'
import { CompositeSchematic } from '../../src/api/schematic/CompositeSchematic'
import { CompositeSchematicEntry } from '../../src/api/schematic/CompositeSchematicEntry'
import { FillSchematic } from '../../src/api/schematic/FillSchematic'
import { MapArtSchematic } from '../../src/api/schematic/MapArtSchematic'
import { MaskSchematic } from '../../src/api/schematic/MaskSchematic'
import { MirroredSchematic } from '../../src/api/schematic/MirroredSchematic'
import { ReplaceSchematic } from '../../src/api/schematic/ReplaceSchematic'
import { RotatedSchematic } from '../../src/api/schematic/RotatedSchematic'
import { ShellSchematic } from '../../src/api/schematic/ShellSchematic'
import { StaticSchematic } from '../../src/api/schematic/StaticSchematic'
import { SubstituteSchematic } from '../../src/api/schematic/SubstituteSchematic'
import { WallsSchematic } from '../../src/api/schematic/WallsSchematic'
import { BlockOptionalMeta } from '../../src/api/utils/BlockOptionalMeta'
import { BlockOptionalMetaLookup } from '../../src/api/utils/BlockOptionalMetaLookup'
import { BooleanBinaryOperators } from '../../src/api/utils/BooleanBinaryOperators'
import { Direction, DirectionAxis } from '../../src/api/utils/Direction'
import { BlockState, Blocks, type BlockDef } from '../../src/utils/BlockState'

const state = (name: string, props?: Record<string, string | number | boolean>): BlockState =>
  BlockState.fromName(name, props)
const block = (name: string): BlockDef => state(name).getBlock()
const air = state('air')
const stone = state('stone')
const dirt = state('dirt')

function makeStatic (
  width: number,
  height: number,
  length: number,
  fill: (x: number, y: number, z: number) => BlockState
): StaticSchematic {
  const states: BlockState[][][] = new Array(width)
  for (let x = 0; x < width; x++) {
    const zs: BlockState[][] = new Array(length)
    for (let z = 0; z < length; z++) {
      const column = new Array<BlockState>(height)
      for (let y = 0; y < height; y++) {
        column[y] = fill(x, y, z)
      }
      zs[z] = column
    }
    states[x] = zs
  }
  return new StaticSchematic(states)
}

function solid (width: number, height: number, length: number, fill: BlockState): StaticSchematic {
  return makeStatic(width, height, length, () => fill)
}

class RecordingSchematic extends AbstractSchematic {
  resets = 0
  lastDesired: {
    x: number
    y: number
    z: number
    current: BlockState | null
    approxPlaceable: BlockState[]
  } | null = null
  lastInSchematic: { x: number, y: number, z: number, currentState: BlockState | null } | null = null

  constructor (
    width: number,
    height: number,
    length: number,
    private readonly result: BlockState = stone
  ) {
    super(width, height, length)
  }

  override desiredState (
    x: number,
    y: number,
    z: number,
    current: BlockState | null,
    approxPlaceable: BlockState[]
  ): BlockState {
    this.lastDesired = { x, y, z, current, approxPlaceable }
    return this.result
  }

  override inSchematic (x: number, y: number, z: number, currentState: BlockState | null): boolean {
    this.lastInSchematic = { x, y, z, currentState }
    return super.inSchematic(x, y, z, currentState)
  }

  override reset (): void {
    this.resets++
  }
}

describe('StaticSchematic / AbstractSchematic', () => {
  it('stores states indexed [x][z][y] and exposes dimensions, columns and size(axis)', () => {
    const cells: BlockState[][][] = []
    let counter = 0
    for (let x = 0; x < 2; x++) {
      const zs: BlockState[][] = []
      for (let z = 0; z < 4; z++) {
        const column: BlockState[] = []
        for (let y = 0; y < 3; y++) {
          column.push(state('oak_stairs', {
            facing: (['north', 'east', 'south', 'west'] as const)[counter % 4]!,
            half: (['bottom', 'top'] as const)[Math.floor(counter / 4) % 2]!,
            shape: (['straight', 'inner_left', 'inner_right', 'outer_left', 'outer_right'] as const)[Math.floor(counter / 8) % 5]!,
            waterlogged: false
          }))
          counter++
        }
        zs.push(column)
      }
      cells.push(zs)
    }
    const schematic = new StaticSchematic(cells)
    expect(schematic.widthX()).toBe(2)
    expect(schematic.heightY()).toBe(3)
    expect(schematic.lengthZ()).toBe(4)
    expect(schematic.size(DirectionAxis.X)).toBe(2)
    expect(schematic.size(DirectionAxis.Y)).toBe(3)
    expect(schematic.size(DirectionAxis.Z)).toBe(4)
    for (let x = 0; x < 2; x++) {
      for (let z = 0; z < 4; z++) {
        expect(schematic.getColumn(x, z)).toBe(cells[x]![z])
        for (let y = 0; y < 3; y++) {
          expect(schematic.getDirect(x, y, z)).toBe(cells[x]![z]![y])
          expect(schematic.desiredState(x, y, z, null, [])).toBe(cells[x]![z]![y])
        }
      }
    }
    expect(schematic.inSchematic(0, 0, 0, null)).toBe(true)
    expect(schematic.inSchematic(1, 2, 3, null)).toBe(true)
    expect(schematic.inSchematic(2, 0, 0, null)).toBe(false)
    expect(schematic.inSchematic(-1, 0, 0, null)).toBe(false)
    expect(schematic.inSchematic(0, 3, 0, null)).toBe(false)
    expect(schematic.inSchematic(0, 0, 4, null)).toBe(false)
  })

  it('treats empty state arrays as zero-size schematics', () => {
    expect(new StaticSchematic().widthX()).toBe(0)
    const empty = new StaticSchematic([])
    expect([empty.widthX(), empty.heightY(), empty.lengthZ()]).toEqual([0, 0, 0])
    const emptyColumn = new StaticSchematic([[]])
    expect([emptyColumn.widthX(), emptyColumn.heightY(), emptyColumn.lengthZ()]).toEqual([0, 0, 0])
  })
})

describe('FillSchematic', () => {
  it('fills with a block-state selector and consults current and approxPlaceable', () => {
    const bottomSlab = state('stone_slab', { type: 'bottom', waterlogged: false })
    const topSlab = state('stone_slab', { type: 'top', waterlogged: true })
    const quartzTop = state('quartz_slab', { type: 'top', waterlogged: false })
    const fill = new FillSchematic(2, 3, 4, new BlockOptionalMeta('stone_slab[type=top]'))
    expect(fill.widthX()).toBe(2)
    expect(fill.heightY()).toBe(3)
    expect(fill.lengthZ()).toBe(4)
    expect(fill.getBom().getBlock()).toBe(Blocks.STONE_SLAB)
    expect(fill.inSchematic(1, 2, 3, null)).toBe(true)

    expect(fill.desiredState(0, 0, 0, topSlab, [])).toBe(topSlab)
    // non-matching current state, matching approxPlaceable is preferred
    expect(fill.desiredState(0, 0, 0, bottomSlab, [stone, quartzTop, topSlab])).toBe(topSlab)
    const dryTopSlab = state('stone_slab', { type: 'top', waterlogged: false })
    expect(fill.desiredState(0, 0, 0, bottomSlab, [stone, quartzTop, dryTopSlab])).toBe(dryTopSlab)
    // fallback is the first matching state when no placeable matches
    const fallback = fill.desiredState(0, 0, 0, bottomSlab, [stone, quartzTop])
    expect(fill.getBom().matches(fallback)).toBe(true)
    expect(fallback.getValue('type')).toBe('top')
    expect(fill.desiredState(0, 0, 0, null, [])).toBe(fallback)
  })

  it('accepts a BlockState and matches the whole block like upstream', () => {
    const bottomSlab = state('stone_slab', { type: 'bottom', waterlogged: false })
    const topSlab = state('stone_slab', { type: 'top', waterlogged: false })
    const fill = new FillSchematic(1, 1, 1, topSlab)
    expect(fill.getBom().getBlock()).toBe(Blocks.STONE_SLAB)
    expect(fill.desiredState(0, 0, 0, bottomSlab, [])).toBe(bottomSlab)
  })
})

describe('CompositeSchematic', () => {
  it('tracks dimensions, delegates to first matching entry, and resets children', () => {
    const composite = new CompositeSchematic(0, 0, 0)
    expect([composite.widthX(), composite.heightY(), composite.lengthZ()]).toEqual([0, 0, 0])

    const stoneFill = new FillSchematic(2, 2, 2, stone)
    const dirtFill = new FillSchematic(2, 2, 2, dirt)
    composite.put(stoneFill, 0, 0, 0)
    expect([composite.widthX(), composite.heightY(), composite.lengthZ()]).toEqual([2, 2, 2])
    composite.put(dirtFill, 1, 1, 1)
    expect([composite.widthX(), composite.heightY(), composite.lengthZ()]).toEqual([3, 3, 3])

    expect(composite.inSchematic(0, 0, 0, air)).toBe(true)
    expect(composite.inSchematic(1, 1, 1, air)).toBe(true)
    expect(composite.inSchematic(2, 2, 2, air)).toBe(true)
    expect(composite.inSchematic(0, 2, 1, air)).toBe(false)
    expect(composite.desiredState(1, 1, 1, air, [])).toBe(stone)
    expect(composite.desiredState(2, 2, 2, air, [])).toBe(dirt)
    expect(() => composite.desiredState(0, 2, 1, air, [])).toThrow("couldn't find schematic for this position")

    const recA = new RecordingSchematic(1, 1, 1)
    const recB = new RecordingSchematic(1, 1, 1)
    const composite2 = new CompositeSchematic(5, 6, 7)
    composite2.put(recA, 0, 0, 0)
    composite2.put(recB, 2, 0, 0)
    expect([composite2.widthX(), composite2.heightY(), composite2.lengthZ()]).toEqual([5, 6, 7])
    expect(composite2.desiredState(2, 0, 0, stone, [dirt])).toBe(stone)
    expect(recB.lastDesired).toEqual({ x: 0, y: 0, z: 0, current: stone, approxPlaceable: [dirt] })
    composite2.reset()
    expect(recA.resets).toBe(1)
    expect(recB.resets).toBe(1)
  })

  it('exposes CompositeSchematicEntry fields', () => {
    const entry = new CompositeSchematicEntry(stoneFill(), 1, 2, 3)
    expect(entry.x).toBe(1)
    expect(entry.y).toBe(2)
    expect(entry.z).toBe(3)
    expect(entry.schematic.widthX()).toBe(1)
  })
})

function stoneFill (): FillSchematic {
  return new FillSchematic(1, 1, 1, stone)
}

describe('MaskSchematic and masks', () => {
  it('subclasses and create() apply partOfMask within the underlying schematic bounds', () => {
    class EvenXMask extends MaskSchematic {
      protected override partOfMask (x: number, _y: number, _z: number): boolean {
        return x % 2 === 0
      }
    }
    const fill = new FillSchematic(4, 2, 2, stone)
    const masked = new EvenXMask(fill)
    expect(masked.widthX()).toBe(4)
    expect(masked.inSchematic(0, 0, 0, air)).toBe(true)
    expect(masked.inSchematic(1, 0, 0, air)).toBe(false)
    expect(masked.inSchematic(2, 1, 1, air)).toBe(true)
    expect(masked.inSchematic(4, 0, 0, air)).toBe(false)
    expect(masked.inSchematic(-2, 0, 0, air)).toBe(false)
    expect(masked.desiredState(1, 0, 0, stone, [])).toBe(stone)

    const created = MaskSchematic.create(fill, new SphereMask(4, 2, 2, true).compute())
    expect(created.inSchematic(1, 0, 0, air)).toBe(new SphereMask(4, 2, 2, true).partOfMask(1, 0, 0))
    expect(created.inSchematic(0, 0, 0, air)).toBe(new SphereMask(4, 2, 2, true).partOfMask(0, 0, 0))
  })

  it('SphereMask and CylinderMask implement the upstream ellipse equations', () => {
    const filledSphere = new SphereMask(5, 5, 5, true)
    const hollowSphere = new SphereMask(5, 5, 5, false)
    expect(filledSphere.widthX()).toBe(5)
    expect(filledSphere.heightY()).toBe(5)
    expect(filledSphere.lengthZ()).toBe(5)
    expect(filledSphere.partOfMask(2, 2, 2)).toBe(true)
    expect(filledSphere.partOfMask(0, 1, 2)).toBe(true)
    expect(filledSphere.partOfMask(0, 0, 0)).toBe(false)
    expect(hollowSphere.partOfMask(2, 2, 2)).toBe(false)
    expect(hollowSphere.partOfMask(0, 1, 2)).toBe(true)
    expect(hollowSphere.partOfMask(1, 1, 2)).toBe(false)
    expect(hollowSphere.partOfMask(4, 1, 2)).toBe(true)

    const cylinderY = new CylinderMask(5, 7, 5, true, DirectionAxis.Y)
    expect(cylinderY.partOfMask(2, 0, 2)).toBe(true)
    expect(cylinderY.partOfMask(2, 6, 2)).toBe(true)
    expect(cylinderY.partOfMask(1, 3, 2)).toBe(true)
    expect(cylinderY.partOfMask(0, 3, 2)).toBe(false)
    expect(cylinderY.partOfMask(4, 3, 2)).toBe(false)
    const hollowY = new CylinderMask(5, 7, 5, false, DirectionAxis.Y)
    expect(hollowY.partOfMask(2, 3, 2)).toBe(false)
    expect(hollowY.partOfMask(1, 3, 2)).toBe(true)

    const cylinderX = new CylinderMask(7, 5, 5, true, DirectionAxis.X)
    expect(cylinderX.partOfMask(0, 2, 2)).toBe(true)
    expect(cylinderX.partOfMask(6, 2, 2)).toBe(true)
    expect(cylinderX.partOfMask(3, 1, 2)).toBe(true)
    expect(cylinderX.partOfMask(3, 0, 2)).toBe(false)
    expect(cylinderX.partOfMask(3, 2, 0)).toBe(false)

    const cylinderZ = new CylinderMask(5, 5, 7, true, DirectionAxis.Z)
    expect(cylinderZ.partOfMask(2, 2, 0)).toBe(true)
    expect(cylinderZ.partOfMask(2, 2, 6)).toBe(true)
    expect(cylinderZ.partOfMask(1, 2, 3)).toBe(true)
    expect(cylinderZ.partOfMask(0, 2, 3)).toBe(false)
    expect(cylinderZ.partOfMask(2, 0, 3)).toBe(false)
  })

  it('computes static masks and supports not/union/intersection/xor with max dimensions', () => {
    const sphere = new SphereMask(5, 5, 5, true)
    const computed = sphere.compute()
    expect(computed).toBeInstanceOf(PreComputedMask)
    expect(computed.widthX()).toBe(5)
    for (let y = 0; y < 5; y++) {
      for (let z = 0; z < 5; z++) {
        for (let x = 0; x < 5; x++) {
          expect(computed.partOfMask(x, y, z)).toBe(sphere.partOfMask(x, y, z))
        }
      }
    }

    const inverted = sphere.not()
    expect(inverted).toBeInstanceOf(NotMask.Static)
    expect(inverted.partOfMask(2, 2, 2)).toBe(false)
    expect(inverted.partOfMask(0, 0, 0)).toBe(true)

    class AllMask extends AbstractStaticMask {
      override partOfMask (): boolean {
        return true
      }
    }
    const small = new AllMask(1, 1, 1)
    const large = new AllMask(3, 3, 3)
    const union = small.union(large)
    const intersection = small.intersection(large)
    const xor = small.xor(large)
    expect(union.widthX()).toBe(3)
    expect(union.heightY()).toBe(3)
    expect(union.lengthZ()).toBe(3)
    // Out-of-bounds positions of one operand count as false.
    expect(union.partOfMask(2, 2, 2)).toBe(true)
    expect(intersection.partOfMask(2, 2, 2)).toBe(false)
    expect(xor.partOfMask(2, 2, 2)).toBe(true)
    expect(intersection.partOfMask(0, 0, 0)).toBe(true)
    expect(xor.partOfMask(0, 0, 0)).toBe(false)
    expect(union.not().partOfMask(0, 0, 0)).toBe(false)
    expect(new BinaryOperatorMask(small, large, BooleanBinaryOperators.OR).partOfMask(2, 2, 2)).toBe(true)
    expect(new BinaryOperatorMask(small, large, BooleanBinaryOperators.AND).partOfMask(0, 0, 0)).toBe(true)
    expect(new BinaryOperatorMask.Static(small, large, BooleanBinaryOperators.XOR).partOfMask(2, 2, 2)).toBe(true)
    expect(large.compute()).toBeInstanceOf(PreComputedMask)
  })

  it('passes currentState through dynamic masks', () => {
    class IsAirMask extends AbstractMask {
      constructor () {
        super(1, 1, 1)
      }

      override partOfMask (_x: number, _y: number, _z: number, currentState?: BlockState | null): boolean {
        return currentState !== null && currentState !== undefined && currentState.isAir()
      }
    }
    const mask = new IsAirMask()
    expect(mask.partOfMask(0, 0, 0, air)).toBe(true)
    expect(mask.partOfMask(0, 0, 0, stone)).toBe(false)
    const notAir = new NotMask(mask)
    expect(notAir.partOfMask(0, 0, 0, air)).toBe(false)
    expect(notAir.partOfMask(0, 0, 0, stone)).toBe(true)
    const and = mask.intersection(notAir)
    expect(and.partOfMask(0, 0, 0, air)).toBe(false)
    expect(and.partOfMask(0, 0, 0, stone)).toBe(false)
  })
})

describe('RotatedSchematic and MirroredSchematic', () => {
  const stairsNorth = state('oak_stairs', { facing: 'north', half: 'bottom', shape: 'straight', waterlogged: false })
  const fenceNorth = state('oak_fence', { north: true, east: false, south: false, west: false, waterlogged: false })
  const logX = state('oak_log', { axis: 'x' })
  const sign0 = state('oak_sign', { rotation: '0', waterlogged: false })
  const doorNorthLeft = state('oak_door', {
    facing: 'north', half: 'lower', hinge: 'left', open: false, powered: false
  })
  const base = new StaticSchematic([
    [
      [stairsNorth],
      [logX],
      [doorNorthLeft]
    ],
    [
      [fenceNorth],
      [sign0],
      [stone]
    ]
  ])

  function rotateCoord (
    x: number,
    z: number,
    width: number,
    length: number,
    rotation: 'NONE' | 'CLOCKWISE_90' | 'CLOCKWISE_180' | 'COUNTERCLOCKWISE_90'
  ): [number, number] {
    switch (rotation) {
      case 'NONE':
        return [x, z]
      case 'CLOCKWISE_90':
        return [length - 1 - z, x]
      case 'CLOCKWISE_180':
        return [width - 1 - x, length - 1 - z]
      case 'COUNTERCLOCKWISE_90':
        return [z, width - 1 - x]
    }
  }

  function mirrorCoord (
    x: number,
    z: number,
    width: number,
    length: number,
    mirror: 'NONE' | 'LEFT_RIGHT' | 'FRONT_BACK'
  ): [number, number] {
    switch (mirror) {
      case 'NONE':
        return [x, z]
      case 'LEFT_RIGHT':
        return [x, length - 1 - z]
      case 'FRONT_BACK':
        return [width - 1 - x, z]
    }
  }

  it('rotates dimensions, coordinates and block states for all four rotations', () => {
    for (const rotation of ['NONE', 'CLOCKWISE_90', 'CLOCKWISE_180', 'COUNTERCLOCKWISE_90'] as const) {
      const rotated = new RotatedSchematic(base, rotation)
      const flips = rotation === 'CLOCKWISE_90' || rotation === 'COUNTERCLOCKWISE_90'
      expect(rotated.widthX()).toBe(flips ? base.lengthZ() : base.widthX())
      expect(rotated.heightY()).toBe(base.heightY())
      expect(rotated.lengthZ()).toBe(flips ? base.widthX() : base.lengthZ())
      for (let x = 0; x < base.widthX(); x++) {
        for (let z = 0; z < base.lengthZ(); z++) {
          const expected = base.getDirect(x, 0, z).rotate(rotation)
          const [nx, nz] = rotateCoord(x, z, base.widthX(), base.lengthZ(), rotation)
          expect(rotated.inSchematic(nx, 0, nz, null)).toBe(true)
          expect(rotated.inSchematic(nx, 1, nz, null)).toBe(false)
          expect(rotated.desiredState(nx, 0, nz, null, [])).toBe(expected)
        }
      }
    }
  })

  it('mirrors dimensions, coordinates and block states for NONE, LEFT_RIGHT and FRONT_BACK', () => {
    for (const mirror of ['NONE', 'LEFT_RIGHT', 'FRONT_BACK'] as const) {
      const mirrored = new MirroredSchematic(base, mirror)
      expect(mirrored.widthX()).toBe(base.widthX())
      expect(mirrored.heightY()).toBe(base.heightY())
      expect(mirrored.lengthZ()).toBe(base.lengthZ())
      for (let x = 0; x < base.widthX(); x++) {
        for (let z = 0; z < base.lengthZ(); z++) {
          const expected = base.getDirect(x, 0, z).mirror(mirror)
          const [nx, nz] = mirrorCoord(x, z, base.widthX(), base.lengthZ(), mirror)
          expect(mirrored.inSchematic(nx, 0, nz, null)).toBe(true)
          expect(mirrored.inSchematic(nx, 1, nz, null)).toBe(false)
          expect(mirrored.desiredState(nx, 0, nz, null, [])).toBe(expected)
        }
      }
    }
  })

  it('undoes rotation and mirroring when composed with their inverses', () => {
    const undoRotation = new RotatedSchematic(
      new RotatedSchematic(base, 'CLOCKWISE_90'),
      'COUNTERCLOCKWISE_90'
    )
    expect(undoRotation.widthX()).toBe(base.widthX())
    expect(undoRotation.lengthZ()).toBe(base.lengthZ())
    for (let x = 0; x < base.widthX(); x++) {
      for (let z = 0; z < base.lengthZ(); z++) {
        expect(undoRotation.desiredState(x, 0, z, null, [])).toBe(base.getDirect(x, 0, z))
      }
    }

    for (const mirror of ['LEFT_RIGHT', 'FRONT_BACK'] as const) {
      const undoMirror = new MirroredSchematic(new MirroredSchematic(base, mirror), mirror)
      for (let x = 0; x < base.widthX(); x++) {
        for (let z = 0; z < base.lengthZ(); z++) {
          expect(undoMirror.desiredState(x, 0, z, null, [])).toBe(base.getDirect(x, 0, z))
        }
      }
    }
  })

  it('rotates/mirrors coordinates, current state, approxPlaceable and result in the right direction', () => {
    const current = state('oak_stairs', { facing: 'north', half: 'bottom', shape: 'straight', waterlogged: false })
    const approx = [logX, fenceNorth]
    const result = state('oak_stairs', { facing: 'north', half: 'bottom', shape: 'straight', waterlogged: false })

    const rec = new RecordingSchematic(2, 5, 3, result)
    const rotated = new RotatedSchematic(rec, 'CLOCKWISE_90')
    const desired = rotated.desiredState(2, 3, 0, current, approx)
    expect(desired).toBe(result.rotate('CLOCKWISE_90'))
    expect(rec.lastDesired).toEqual({
      x: 0,
      y: 3,
      z: 0,
      current: current.rotate('COUNTERCLOCKWISE_90'),
      approxPlaceable: approx.map(s => s.rotate('COUNTERCLOCKWISE_90'))
    })
    expect(rotated.inSchematic(2, 3, 0, current)).toBe(true)
    expect(rec.lastInSchematic).toEqual({
      x: 0, y: 3, z: 0, currentState: current.rotate('COUNTERCLOCKWISE_90')
    })
    rotated.reset()
    expect(rec.resets).toBe(1)

    const recMirror = new RecordingSchematic(2, 5, 3, result)
    const mirrored = new MirroredSchematic(recMirror, 'LEFT_RIGHT')
    expect(mirrored.desiredState(1, 2, 0, current, approx)).toBe(result.mirror('LEFT_RIGHT'))
    expect(recMirror.lastDesired).toEqual({
      x: 1,
      y: 2,
      z: 2,
      current: current.mirror('LEFT_RIGHT'),
      approxPlaceable: approx.map(s => s.mirror('LEFT_RIGHT'))
    })
    expect(mirrored.widthX()).toBe(2)
    expect(mirrored.heightY()).toBe(5)
    expect(mirrored.lengthZ()).toBe(3)
  })
})

describe('ReplaceSchematic', () => {
  it('masks positions by the filter lookup and delegates desiredState', () => {
    const base = new FillSchematic(3, 1, 1, stone)
    const filter = new BlockOptionalMetaLookup(['dirt', 'oak_stairs[facing=north]'])
    const replace = new ReplaceSchematic(base, filter)
    const stairsNorth = state('oak_stairs', { facing: 'north', half: 'bottom', shape: 'straight', waterlogged: false })
    const stairsEast = state('oak_stairs', { facing: 'east', half: 'bottom', shape: 'straight', waterlogged: false })

    expect(replace.widthX()).toBe(3)
    expect(replace.inSchematic(1, 0, 0, dirt)).toBe(true)
    // The mask caches the first result per position until reset (upstream behavior).
    expect(replace.inSchematic(1, 0, 0, stone)).toBe(true)

    replace.reset()
    expect(replace.inSchematic(1, 0, 0, stone)).toBe(false)
    replace.reset()
    expect(replace.inSchematic(1, 0, 0, stairsNorth)).toBe(true)
    replace.reset()
    expect(replace.inSchematic(1, 0, 0, stairsEast)).toBe(false)
    replace.reset()
    expect(replace.inSchematic(1, 0, 0, null)).toBe(false)
    replace.reset()
    expect(replace.inSchematic(1, 0, 0, dirt)).toBe(true)
    expect(replace.inSchematic(3, 0, 0, dirt)).toBe(false)
    expect(replace.inSchematic(-1, 0, 0, dirt)).toBe(false)
    expect(replace.desiredState(0, 0, 0, stone, [])).toBe(stone)
  })
})

describe('SubstituteSchematic', () => {
  const stairsEastTop = state('oak_stairs', {
    facing: 'east', half: 'top', shape: 'outer_left', waterlogged: true
  })
  const slabTop = state('stone_slab', { type: 'top', waterlogged: true })
  const base = makeStatic(5, 1, 1, (x) => [stone, dirt, stairsEastTop, state('gold_block'), slabTop][x]!)

  function makeSubstitute (): SubstituteSchematic {
    const substitutions = new Map<BlockDef, readonly BlockDef[]>([
      [block('stone'), [block('dirt'), block('glass')]],
      [block('oak_stairs'), [block('stone_stairs')]],
      [block('gold_block'), [block('air'), block('dirt')]],
      [block('stone_slab'), [block('oak_stairs')]]
    ])
    return new SubstituteSchematic(base, substitutions)
  }

  it('preserves current substitutes (except air), prefers placeables, then falls back to first substitute', () => {
    const sub = makeSubstitute()
    expect([sub.widthX(), sub.heightY(), sub.lengthZ()]).toEqual([5, 1, 1])
    expect(sub.inSchematic(0, 0, 0, stone)).toBe(true)
    expect(sub.inSchematic(5, 0, 0, stone)).toBe(false)

    // current is one of the substitutes and not air -> keep it
    const glass = state('glass')
    expect(sub.desiredState(0, 0, 0, glass, [dirt, stone])).toBe(glass)

    // current air is never preserved, and is not matched as a substitute
    expect(sub.desiredState(0, 0, 0, air, [stone, dirt])).toBe(dirt)
    expect(sub.desiredState(0, 0, 0, air, [stone, stone, glass])).toBe(glass)
    expect(sub.desiredState(0, 0, 0, air, [stone])).toBe(dirt)
    expect(sub.desiredState(0, 0, 0, null, [dirt])).toBe(dirt)

    // unmapped desired block is returned unchanged
    expect(sub.desiredState(1, 0, 0, stone, [glass])).toBe(dirt)

    // property copying onto a block that shares the property set
    const stoneStairs = state('stone_stairs')
    const mappedStairs = sub.desiredState(2, 0, 0, null, [stoneStairs])
    const expectedStairs = state('stone_stairs', {
      facing: 'east', half: 'top', shape: 'outer_left', waterlogged: true
    })
    expect(mappedStairs).toBe(expectedStairs)
    expect(sub.desiredState(2, 0, 0, null, [stoneStairs])).toBe(mappedStairs)
    // no placeable match -> first substitute's default state (properties are not copied)
    expect(sub.desiredState(2, 0, 0, null, [])).toBe(state('stone_stairs'))
    // preserving current block copies desired properties onto that block
    expect(sub.desiredState(2, 0, 0, stoneStairs, [])).toBe(expectedStairs)

    // air substitute: return current air state or default air, before checking placeables
    expect(sub.desiredState(3, 0, 0, air, [dirt])).toBe(air)
    const caveAir = state('cave_air')
    expect(sub.desiredState(3, 0, 0, caveAir, [dirt])).toBe(caveAir)
    expect(sub.desiredState(3, 0, 0, stone, [dirt])).toBe(air)

    // properties that do not exist on the substitute block are skipped
    const mappedSlab = sub.desiredState(4, 0, 0, null, [state('oak_stairs')])
    expect(mappedSlab).toBe(state('oak_stairs', {
      facing: 'north', half: 'bottom', shape: 'straight', waterlogged: true
    }))
    expect(sub.desiredState(4, 0, 0, null, [])).toBe(state('oak_stairs'))
  })

  it('copies properties only when the target block shares the same Property definition', () => {
    const source = makeStatic(3, 1, 1, () => state('observer', { facing: 'east', powered: true }))
    const sub = new SubstituteSchematic(source, new Map<BlockDef, readonly BlockDef[]>([
      [block('observer'), [block('oak_stairs'), block('furnace'), block('wheat')]]
    ]))
    // observer facing is 6-way FACING; stairs facing is 4-way HORIZONTAL_FACING -> not the same
    // Property instance in vanilla, so setValue skips it and the default (north) remains.
    const toStairs = sub.desiredState(0, 0, 0, null, [state('oak_stairs')])
    expect(toStairs).toBe(state('oak_stairs', { facing: 'north', half: 'bottom', shape: 'straight' }))
    // furnace shares the 4-way horizontal facing property with stairs (same value set)
    const furnaceEast = makeStatic(2, 1, 1, () => state('furnace', { facing: 'east', lit: false }))
    const sub2 = new SubstituteSchematic(furnaceEast, new Map<BlockDef, readonly BlockDef[]>([
      [block('furnace'), [block('oak_stairs')]]
    ]))
    expect(sub2.desiredState(0, 0, 0, null, [state('oak_stairs')])).toBe(state('oak_stairs', {
      facing: 'east', half: 'bottom', shape: 'straight'
    }))
    // observer powered (bool) exists on stairs? no: stairs has no powered. age/values differ:
    const cocoa = makeStatic(2, 1, 1, () => state('cocoa', { age: 2, facing: 'east' }))
    const sub3 = new SubstituteSchematic(cocoa, new Map<BlockDef, readonly BlockDef[]>([
      [block('cocoa'), [block('wheat')]]
    ]))
    // cocoa age has 3 values, wheat age has 8 -> different Property definitions, age skipped
    expect(sub3.desiredState(0, 0, 0, null, [state('wheat')])).toBe(state('wheat', { age: 0 }))
    // unplaceable fallback still returns the substitute's default state
    expect(sub.desiredState(0, 0, 0, null, [])).toBe(state('oak_stairs'))
  })
})

describe('ShellSchematic and WallsSchematic', () => {
  const base = solid(3, 3, 3, stone)
  const shell = new ShellSchematic(base)
  const walls = new WallsSchematic(base)

  it('ShellSchematic keeps only the outer boundary of the box', () => {
    expect(shell.widthX()).toBe(3)
    expect(shell.inSchematic(0, 0, 0, air)).toBe(true)
    expect(shell.inSchematic(1, 0, 0, air)).toBe(true)
    expect(shell.inSchematic(0, 1, 0, air)).toBe(true)
    expect(shell.inSchematic(0, 0, 1, air)).toBe(true)
    expect(shell.inSchematic(2, 2, 2, air)).toBe(true)
    expect(shell.inSchematic(1, 1, 0, air)).toBe(true)
    expect(shell.inSchematic(1, 1, 2, air)).toBe(true)
    expect(shell.inSchematic(0, 1, 1, air)).toBe(true)
    expect(shell.inSchematic(2, 1, 1, air)).toBe(true)
    expect(shell.inSchematic(1, 1, 1, air)).toBe(false)
    expect(shell.inSchematic(-1, 0, 0, air)).toBe(false)
    expect(shell.inSchematic(3, 0, 0, air)).toBe(false)
    expect(shell.desiredState(1, 1, 1, air, [])).toBe(stone)
  })

  it('WallsSchematic keeps the four side walls and excludes both interior and top/bottom centers', () => {
    expect(walls.widthX()).toBe(3)
    expect(walls.inSchematic(0, 1, 1, air)).toBe(true)
    expect(walls.inSchematic(2, 1, 1, air)).toBe(true)
    expect(walls.inSchematic(1, 1, 0, air)).toBe(true)
    expect(walls.inSchematic(1, 1, 2, air)).toBe(true)
    expect(walls.inSchematic(0, 0, 0, air)).toBe(true)
    expect(walls.inSchematic(1, 1, 1, air)).toBe(false)
    expect(walls.inSchematic(1, 0, 1, air)).toBe(false)
    expect(walls.inSchematic(1, 2, 1, air)).toBe(false)
    expect(walls.inSchematic(-1, 1, 1, air)).toBe(false)
    expect(walls.inSchematic(3, 1, 1, air)).toBe(false)
    expect(walls.desiredState(1, 0, 1, air, [])).toBe(stone)
  })
})

describe('MapArtSchematic', () => {
  const glass = state('glass')
  const base = makeStatic(2, 3, 2, (x, y, z) => {
    if (x === 0 && z === 0) return y === 0 ? stone : air
    if (x === 1 && z === 0) return y === 0 ? stone : y === 1 ? dirt : air
    if (x === 0 && z === 1) return air
    return y === 2 ? glass : air
  })

  it('masks only positions at or above each column top block', () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      const mapArt = new MapArtSchematic(base)
      expect(spy).toHaveBeenCalledWith('1 columns had no block despite being in a map art, letting them be whatever')
      expect(mapArt.widthX()).toBe(2)
      expect(mapArt.heightY()).toBe(3)
      expect(mapArt.lengthZ()).toBe(2)

      expect(mapArt.inSchematic(0, 0, 0, air)).toBe(true)
      expect(mapArt.inSchematic(0, 1, 0, air)).toBe(true)
      expect(mapArt.inSchematic(0, 2, 0, air)).toBe(true)
      expect(mapArt.inSchematic(1, 0, 0, air)).toBe(false)
      expect(mapArt.inSchematic(1, 1, 0, air)).toBe(true)
      expect(mapArt.inSchematic(1, 2, 0, air)).toBe(true)
      expect(mapArt.inSchematic(0, 0, 1, air)).toBe(false)
      expect(mapArt.inSchematic(0, 2, 1, air)).toBe(false)
      expect(mapArt.inSchematic(1, 0, 1, air)).toBe(false)
      expect(mapArt.inSchematic(1, 1, 1, air)).toBe(false)
      expect(mapArt.inSchematic(1, 2, 1, air)).toBe(true)
      expect(mapArt.inSchematic(2, 2, 0, air)).toBe(false)
      expect(mapArt.inSchematic(-1, 0, 0, air)).toBe(false)

      // desiredState always delegates, even for ignored positions
      expect(mapArt.desiredState(0, 0, 0, air, [])).toBe(stone)
      expect(mapArt.desiredState(0, 0, 1, air, [])).toBe(air)
      expect(mapArt.desiredState(1, 2, 1, air, [])).toBe(glass)
    } finally {
      spy.mockRestore()
    }
  })

  it('does not log when every column has a block', () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      new MapArtSchematic(solid(2, 2, 2, stone))
      expect(spy).not.toHaveBeenCalled()
    } finally {
      spy.mockRestore()
    }
  })
})

describe('Direction helper sanity', () => {
  it('uses Direction axes in masks', () => {
    expect(Direction.Axis.X).toBe(DirectionAxis.X)
  })
})
