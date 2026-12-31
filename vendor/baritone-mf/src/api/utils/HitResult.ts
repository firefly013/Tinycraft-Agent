// Minimal TS replacement for Minecraft's net.minecraft.world.phys.HitResult family.

import type { Vec3 } from 'vec3'
import type { BlockPos } from './BlockPos'
import type { Direction } from './Direction'
import type { EntityLike } from './EntityLike'

export enum HitResultType {
  MISS = 'MISS',
  BLOCK = 'BLOCK',
  ENTITY = 'ENTITY'
}

export interface HitResult {
  getType(): HitResultType
}

export class BlockHitResult implements HitResult {
  constructor (
    private readonly location: Vec3,
    private readonly direction: Direction,
    private readonly blockPos: BlockPos,
    private readonly inside: boolean = false,
    private readonly miss: boolean = false
  ) {}

  getType (): HitResultType {
    return HitResultType.BLOCK
  }

  getLocation (): Vec3 {
    return this.location
  }

  getDirection (): Direction {
    return this.direction
  }

  getBlockPos (): BlockPos {
    return this.blockPos
  }

  isInside (): boolean {
    return this.inside
  }

  isMiss (): boolean {
    return this.miss
  }
}

export class EntityHitResult implements HitResult {
  constructor (
    private readonly entity: EntityLike,
    private readonly location?: Vec3
  ) {}

  getType (): HitResultType {
    return HitResultType.ENTITY
  }

  getEntity (): EntityLike {
    return this.entity
  }

  getLocation (): Vec3 | undefined {
    return this.location
  }
}

export class MissHitResult implements HitResult {
  constructor (
    private readonly location?: Vec3
  ) {}

  getType (): HitResultType {
    return HitResultType.MISS
  }

  getLocation (): Vec3 | undefined {
    return this.location
  }
}
