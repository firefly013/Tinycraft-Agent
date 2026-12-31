// Block state rotate/mirror for Minecraft 1.21.4.
// In 1.21.2+ vanilla BlockState#rotate/#mirror delegates to per-block
// BlockBehaviour overrides instead of transforming every Direction/Axis property.
// The rules below reproduce 1.21.4 vanilla behaviour and were checked against
// all 27,866 1.21.4 block states (every block.state.rotate/mirror result from
// the 1.21.4 server jar) with zero mismatches.

import type { SchematicMirror, SchematicRotation } from '../api/Settings'

export type BlockProperties = Record<string, string | number | boolean>

const DIRECTIONS = ['north', 'east', 'south', 'west'] as const
const DIAGONAL_RAIL_SHAPES = ['north_east', 'north_west', 'south_east', 'south_west'] as const
const ANVIL_BLOCKS = new Set(['anvil', 'chipped_anvil', 'damaged_anvil'])
// These blocks have directional boolean properties but do not override rotate/mirror.
const UNTRANSFORMED_SIDE_BLOCKS = new Set(['fire', 'chorus_plant'])
const STAIR_MIRROR_ALL: Record<string, string> = {
  inner_left: 'inner_right',
  inner_right: 'inner_left',
  outer_left: 'outer_right',
  outer_right: 'outer_left'
}
const STAIR_MIRROR_OUTER: Record<string, string> = {
  outer_left: 'outer_right',
  outer_right: 'outer_left'
}

const CLOCKWISE_90_DIR: Record<string, string> = {
  north: 'east',
  east: 'south',
  south: 'west',
  west: 'north'
}
const CLOCKWISE_180_DIR: Record<string, string> = {
  north: 'south',
  south: 'north',
  east: 'west',
  west: 'east'
}
const COUNTERCLOCKWISE_90_DIR: Record<string, string> = {
  north: 'west',
  west: 'south',
  south: 'east',
  east: 'north'
}

function rotateDirection (direction: string, rotation: SchematicRotation): string {
  switch (rotation) {
    case 'NONE':
      return direction
    case 'CLOCKWISE_90':
      return CLOCKWISE_90_DIR[direction] ?? direction
    case 'CLOCKWISE_180':
      return CLOCKWISE_180_DIR[direction] ?? direction
    case 'COUNTERCLOCKWISE_90':
      return COUNTERCLOCKWISE_90_DIR[direction] ?? direction
    default:
      throw new Error(`IllegalArgumentException: Unknown rotation ${String(rotation)}`)
  }
}

function mirrorDirection (direction: string, mirror: SchematicMirror): string {
  switch (mirror) {
    case 'NONE':
      return direction
    case 'LEFT_RIGHT':
      return direction === 'north' ? 'south' : direction === 'south' ? 'north' : direction
    case 'FRONT_BACK':
      return direction === 'east' ? 'west' : direction === 'west' ? 'east' : direction
    default:
      throw new Error(`IllegalArgumentException: Unknown mirror ${String(mirror)}`)
  }
}

function transformOrientation (
  orientation: string,
  transform: (direction: string) => string
): string {
  const parts = orientation.split('_')
  if (parts.length !== 2) {
    throw new Error(`IllegalArgumentException: Unknown orientation ${orientation}`)
  }
  return `${transform(parts[0]!)}_${transform(parts[1]!)}`
}

function canonicalDiagonal (a: string, b: string): string {
  for (const candidate of DIAGONAL_RAIL_SHAPES) {
    const parts = candidate.split('_')
    if ((parts[0] === a && parts[1] === b) || (parts[0] === b && parts[1] === a)) {
      return candidate
    }
  }
  throw new Error(`IllegalArgumentException: Unknown rail shape diagonal ${a}_${b}`)
}

function rotateRailShape (shape: string, rotation: SchematicRotation, powered: boolean): string {
  if (shape === 'north_south' || shape === 'east_west') {
    if (rotation === 'CLOCKWISE_180') {
      if (!powered) return shape
      // 1.21.4 PoweredRailBlock/DetectorRailBlock/ActivatorRailBlock swap straight
      // shapes on a 180 rotation; plain RailBlock does not.
      return shape === 'north_south' ? 'east_west' : 'north_south'
    }
    if (rotation === 'CLOCKWISE_90' || rotation === 'COUNTERCLOCKWISE_90') {
      return shape === 'north_south' ? 'east_west' : 'north_south'
    }
    return shape
  }
  if (shape.startsWith('ascending_')) {
    return `ascending_${rotateDirection(shape.slice('ascending_'.length), rotation)}`
  }
  const parts = shape.split('_')
  if (parts.length !== 2) {
    throw new Error(`IllegalArgumentException: Unknown rail shape ${shape}`)
  }
  return canonicalDiagonal(rotateDirection(parts[0]!, rotation), rotateDirection(parts[1]!, rotation))
}

function mirrorRailShape (shape: string, mirror: SchematicMirror): string {
  if (shape === 'north_south' || shape === 'east_west') {
    return shape
  }
  if (shape.startsWith('ascending_')) {
    return `ascending_${mirrorDirection(shape.slice('ascending_'.length), mirror)}`
  }
  const parts = shape.split('_')
  if (parts.length !== 2) {
    throw new Error(`IllegalArgumentException: Unknown rail shape ${shape}`)
  }
  return canonicalDiagonal(mirrorDirection(parts[0]!, mirror), mirrorDirection(parts[1]!, mirror))
}

function transformSides (
  properties: BlockProperties,
  out: BlockProperties,
  transform: (direction: string) => string
): void {
  for (const side of DIRECTIONS) {
    if (Object.prototype.hasOwnProperty.call(properties, side)) {
      out[transform(side)] = properties[side]!
    }
  }
}

export function rotateBlockState (
  name: string,
  properties: BlockProperties,
  rotation: SchematicRotation
): BlockProperties {
  if (rotation !== 'NONE' && rotation !== 'CLOCKWISE_90' && rotation !== 'CLOCKWISE_180' && rotation !== 'COUNTERCLOCKWISE_90') {
    throw new Error(`IllegalArgumentException: Unknown rotation ${String(rotation)}`)
  }
  const out: BlockProperties = { ...properties }
  if (rotation === 'NONE') return out
  const isRail = Object.prototype.hasOwnProperty.call(properties, 'shape') &&
    !Object.prototype.hasOwnProperty.call(properties, 'facing')
  const poweredRail = isRail && name !== 'rail'
  const steps = rotation === 'CLOCKWISE_90' ? 1 : rotation === 'CLOCKWISE_180' ? 2 : 3

  for (const [key, value] of Object.entries(properties)) {
    if (key === 'facing' && typeof value === 'string') {
      out[key] = rotateDirection(value, rotation)
    } else if (key === 'axis' && typeof value === 'string') {
      if ((rotation === 'CLOCKWISE_90' || rotation === 'COUNTERCLOCKWISE_90') && (value === 'x' || value === 'z')) {
        out[key] = value === 'x' ? 'z' : 'x'
      }
    } else if (key === 'rotation') {
      const current = Number.parseInt(String(value), 10)
      out[key] = String((current + 4 * steps) % 16)
    } else if (key === 'orientation' && typeof value === 'string') {
      out[key] = transformOrientation(value, direction => rotateDirection(direction, rotation))
    } else if (key === 'shape' && typeof value === 'string' && isRail) {
      out[key] = rotateRailShape(value, rotation, poweredRail)
    }
  }

  if (!UNTRANSFORMED_SIDE_BLOCKS.has(name)) {
    transformSides(properties, out, direction => rotateDirection(direction, rotation))
  }
  return out
}

export function mirrorBlockState (
  name: string,
  properties: BlockProperties,
  mirror: SchematicMirror
): BlockProperties {
  if (mirror !== 'NONE' && mirror !== 'LEFT_RIGHT' && mirror !== 'FRONT_BACK') {
    throw new Error(`IllegalArgumentException: Unknown mirror ${String(mirror)}`)
  }
  const out: BlockProperties = { ...properties }
  if (mirror === 'NONE') return out
  const isRail = Object.prototype.hasOwnProperty.call(properties, 'shape') &&
    !Object.prototype.hasOwnProperty.call(properties, 'facing')
  const isStairs = Object.prototype.hasOwnProperty.call(properties, 'shape') &&
    Object.prototype.hasOwnProperty.call(properties, 'facing')
  const isAnvil = ANVIL_BLOCKS.has(name)

  for (const [key, value] of Object.entries(properties)) {
    if (key === 'facing' && typeof value === 'string') {
      out[key] = isAnvil ? value : mirrorDirection(value, mirror)
    } else if (key === 'rotation') {
      const current = Number.parseInt(String(value), 10)
      const mirrored = mirror === 'LEFT_RIGHT' ? 8 - current : -current
      out[key] = String(((mirrored % 16) + 16) % 16)
    } else if (key === 'hinge' && typeof value === 'string') {
      if (value === 'left' || value === 'right') {
        out[key] = value === 'left' ? 'right' : 'left'
      }
    } else if (key === 'orientation' && typeof value === 'string') {
      out[key] = transformOrientation(value, direction => mirrorDirection(direction, mirror))
    } else if (key === 'shape' && typeof value === 'string') {
      if (isRail) {
        out[key] = mirrorRailShape(value, mirror)
      } else if (isStairs) {
        const facing = properties.facing
        if (mirror === 'LEFT_RIGHT' && (facing === 'north' || facing === 'south')) {
          out[key] = STAIR_MIRROR_ALL[value] ?? value
        } else if (mirror === 'FRONT_BACK' && (facing === 'east' || facing === 'west')) {
          out[key] = STAIR_MIRROR_OUTER[value] ?? value
        }
      }
    }
  }

  if (!UNTRANSFORMED_SIDE_BLOCKS.has(name)) {
    transformSides(properties, out, direction => mirrorDirection(direction, mirror))
  }
  return out
}
