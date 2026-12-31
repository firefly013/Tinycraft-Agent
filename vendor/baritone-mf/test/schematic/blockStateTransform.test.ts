import { describe, expect, it } from 'vitest'
import { BlockState } from '../../src/utils/BlockState'

function state (name: string, props?: Record<string, string | number | boolean>): BlockState {
  return BlockState.fromName(name, props)
}

describe('BlockState.rotate / BlockState.mirror (1.21.4 semantics)', () => {
  it('returns identity for NONE and caches repeated calls', () => {
    const stone = state('stone')
    expect(stone.rotate('NONE')).toBe(stone)
    expect(stone.mirror('NONE')).toBe(stone)

    const stairs = state('oak_stairs', { facing: 'north', half: 'bottom', shape: 'straight', waterlogged: false })
    const rotated = stairs.rotate('CLOCKWISE_90')
    expect(rotated).toBe(stairs.rotate('CLOCKWISE_90'))
    expect(rotated).toBe(state('oak_stairs', { facing: 'east', half: 'bottom', shape: 'straight', waterlogged: false }))
  })

  it('rotates pillar axes and leaves them unchanged under mirror', () => {
    const log = state('oak_log', { axis: 'x' })
    expect(log.rotate('CLOCKWISE_90').getValue('axis')).toBe('z')
    expect(log.rotate('CLOCKWISE_180').getValue('axis')).toBe('x')
    expect(log.rotate('COUNTERCLOCKWISE_90').getValue('axis')).toBe('z')
    expect(log.mirror('LEFT_RIGHT').getValue('axis')).toBe('x')
    expect(log.mirror('FRONT_BACK').getValue('axis')).toBe('x')
  })

  it('rotates horizontal facings and mirrors stairs like 1.21.4 StairBlock', () => {
    const north = state('oak_stairs', { facing: 'north', half: 'bottom', shape: 'inner_left', waterlogged: false })
    expect(north.rotate('CLOCKWISE_90').getValue('facing')).toBe('east')
    expect(north.rotate('CLOCKWISE_90').getValue('shape')).toBe('inner_left')
    expect(north.rotate('CLOCKWISE_180').getValue('facing')).toBe('south')
    expect(north.rotate('COUNTERCLOCKWISE_90').getValue('facing')).toBe('west')

    const northMirrorLr = north.mirror('LEFT_RIGHT')
    expect(northMirrorLr.getValue('facing')).toBe('south')
    expect(northMirrorLr.getValue('shape')).toBe('inner_right')
    expect(north.mirror('FRONT_BACK')).toBe(north)

    const outer = state('oak_stairs', { facing: 'north', half: 'top', shape: 'outer_left', waterlogged: true })
    expect(outer.mirror('LEFT_RIGHT').getValue('shape')).toBe('outer_right')

    // Facing east/west: FRONT_BACK flips facing and swaps outer corners only;
    // LEFT_RIGHT does not affect axis X facing at all (1.21.4 quirk).
    const eastInner = state('oak_stairs', { facing: 'east', half: 'bottom', shape: 'inner_left', waterlogged: false })
    expect(eastInner.mirror('LEFT_RIGHT')).toBe(eastInner)
    const eastMirrorFb = eastInner.mirror('FRONT_BACK')
    expect(eastMirrorFb.getValue('facing')).toBe('west')
    expect(eastMirrorFb.getValue('shape')).toBe('inner_left')

    const eastOuter = state('oak_stairs', { facing: 'east', half: 'bottom', shape: 'outer_left', waterlogged: false })
    const eastOuterMirrorFb = eastOuter.mirror('FRONT_BACK')
    expect(eastOuterMirrorFb.getValue('facing')).toBe('west')
    expect(eastOuterMirrorFb.getValue('shape')).toBe('outer_right')
  })

  it('transforms rail shapes including the 1.21.4 powered rail 180-degree quirk', () => {
    const rail = state('rail', { shape: 'north_south', waterlogged: false })
    expect(rail.rotate('CLOCKWISE_90').getValue('shape')).toBe('east_west')
    expect(rail.rotate('CLOCKWISE_180').getValue('shape')).toBe('north_south')
    expect(rail.mirror('LEFT_RIGHT').getValue('shape')).toBe('north_south')
    expect(rail.mirror('FRONT_BACK').getValue('shape')).toBe('north_south')

    const powered = state('powered_rail', { shape: 'north_south', powered: false, waterlogged: false })
    expect(powered.rotate('CLOCKWISE_180').getValue('shape')).toBe('east_west')
    expect(powered.rotate('CLOCKWISE_90').getValue('shape')).toBe('east_west')

    const ascending = state('rail', { shape: 'ascending_east', waterlogged: false })
    expect(ascending.rotate('CLOCKWISE_90').getValue('shape')).toBe('ascending_south')
    expect(ascending.rotate('CLOCKWISE_180').getValue('shape')).toBe('ascending_west')
    expect(ascending.mirror('LEFT_RIGHT').getValue('shape')).toBe('ascending_east')
    expect(ascending.mirror('FRONT_BACK').getValue('shape')).toBe('ascending_west')

    const diagonal = state('rail', { shape: 'south_east', waterlogged: false })
    expect(diagonal.rotate('CLOCKWISE_90').getValue('shape')).toBe('south_west')
    expect(diagonal.rotate('CLOCKWISE_180').getValue('shape')).toBe('north_west')
    expect(diagonal.rotate('COUNTERCLOCKWISE_90').getValue('shape')).toBe('north_east')
    expect(diagonal.mirror('LEFT_RIGHT').getValue('shape')).toBe('north_east')
    expect(diagonal.mirror('FRONT_BACK').getValue('shape')).toBe('south_west')
  })

  it('transforms doors: rotation moves facing, mirror swaps hinge', () => {
    const door = state('oak_door', {
      facing: 'north', half: 'lower', hinge: 'left', open: false, powered: false
    })
    expect(door.rotate('CLOCKWISE_90').getValue('facing')).toBe('east')
    expect(door.rotate('CLOCKWISE_90').getValue('hinge')).toBe('left')

    const mirrorLr = door.mirror('LEFT_RIGHT')
    expect(mirrorLr.getValue('facing')).toBe('south')
    expect(mirrorLr.getValue('hinge')).toBe('right')

    const mirrorFb = door.mirror('FRONT_BACK')
    expect(mirrorFb.getValue('facing')).toBe('north')
    expect(mirrorFb.getValue('hinge')).toBe('right')
  })

  it('rotates and mirrors side booleans and wall connection states', () => {
    const fence = state('oak_fence', { north: true, east: false, south: false, west: false, waterlogged: false })
    expect(fence.rotate('CLOCKWISE_90').getValue('east')).toBe(true)
    expect(fence.rotate('CLOCKWISE_90').getValue('north')).toBe(false)
    expect(fence.rotate('COUNTERCLOCKWISE_90').getValue('west')).toBe(true)
    expect(fence.mirror('LEFT_RIGHT').getValue('south')).toBe(true)
    expect(fence.mirror('FRONT_BACK').getValue('north')).toBe(true)

    const wall = state('mossy_cobblestone_wall', {
      north: 'none', east: 'none', south: 'none', west: 'low', up: true, waterlogged: false
    })
    expect(wall.rotate('CLOCKWISE_90').getValue('north')).toBe('low')
    expect(wall.rotate('CLOCKWISE_90').getValue('west')).toBe('none')
    expect(wall.rotate('CLOCKWISE_180').getValue('east')).toBe('low')
    expect(wall.mirror('LEFT_RIGHT').getValue('west')).toBe('low')
    expect(wall.mirror('FRONT_BACK').getValue('east')).toBe('low')
    expect(wall.rotate('CLOCKWISE_90').getValue('up')).toBe(true)
  })

  it('transforms 16-way rotation properties for signs and heads', () => {
    const sign = state('oak_sign', { rotation: '3', waterlogged: false })
    expect(sign.rotate('CLOCKWISE_90').getValue('rotation')).toBe('7')
    expect(sign.rotate('CLOCKWISE_180').getValue('rotation')).toBe('11')
    expect(sign.rotate('COUNTERCLOCKWISE_90').getValue('rotation')).toBe('15')
    expect(sign.mirror('LEFT_RIGHT').getValue('rotation')).toBe('5')
    expect(sign.mirror('FRONT_BACK').getValue('rotation')).toBe('13')

    const zero = state('oak_sign', { rotation: '0', waterlogged: false })
    expect(zero.mirror('LEFT_RIGHT').getValue('rotation')).toBe('8')
    expect(zero.mirror('FRONT_BACK').getValue('rotation')).toBe('0')
  })

  it('transforms front/top orientations of jigsaw and crafter', () => {
    const jigsaw = state('jigsaw', { orientation: 'north_up' })
    expect(jigsaw.rotate('CLOCKWISE_90').getValue('orientation')).toBe('east_up')
    expect(jigsaw.rotate('CLOCKWISE_180').getValue('orientation')).toBe('south_up')
    expect(jigsaw.mirror('LEFT_RIGHT').getValue('orientation')).toBe('south_up')
    expect(jigsaw.mirror('FRONT_BACK').getValue('orientation')).toBe('north_up')

    const crafter = state('crafter', {
      orientation: 'down_east', crafting: true, triggered: false
    })
    expect(crafter.rotate('CLOCKWISE_90').getValue('orientation')).toBe('down_south')
    expect(crafter.mirror('LEFT_RIGHT').getValue('orientation')).toBe('down_east')
    expect(crafter.mirror('FRONT_BACK').getValue('orientation')).toBe('down_west')
    expect(crafter.rotate('CLOCKWISE_90').getValue('crafting')).toBe(true)
  })

  it('keeps vanilla anvil and fire/chorus_plant quirks', () => {
    const anvil = state('anvil', { facing: 'north' })
    expect(anvil.rotate('CLOCKWISE_90').getValue('facing')).toBe('east')
    expect(anvil.mirror('LEFT_RIGHT').getValue('facing')).toBe('north')
    expect(anvil.mirror('FRONT_BACK').getValue('facing')).toBe('north')

    const fire = state('fire', {
      age: '0', north: true, east: false, south: true, west: false, up: false
    })
    expect(fire.rotate('CLOCKWISE_90')).toBe(fire)
    expect(fire.mirror('LEFT_RIGHT')).toBe(fire)

    const chorus = state('chorus_plant', {
      north: true, east: false, south: false, west: true, up: true, down: false
    })
    expect(chorus.rotate('CLOCKWISE_90')).toBe(chorus)
    expect(chorus.mirror('FRONT_BACK')).toBe(chorus)
  })

  it('rejects unknown transformation names at runtime', () => {
    const stone = state('stone')
    expect(() => stone.rotate('SIDEWAYS' as never)).toThrow('Unknown rotation')
    expect(() => stone.mirror('UPSIDE_DOWN' as never)).toThrow('Unknown mirror')
  })
})
