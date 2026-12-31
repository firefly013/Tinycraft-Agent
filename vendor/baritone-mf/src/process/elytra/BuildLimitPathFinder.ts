// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/elytra/BuildLimitPathFinder.java

import { BlockPos } from '../../api/utils/BlockPos'
import { BetterBlockPos } from '../../api/utils/BetterBlockPos'
import { Pair } from '../../api/utils/Pair'
import type { IPlayerContext } from '../../api/utils/IPlayerContext'
import type { NetherPathfinderContext } from './NetherPathfinderContext'
import type { IElytraPathFinder } from './IElytraPathFinder'
import { UnpackedSegment } from './UnpackedSegment'
import { getHeightMotionBlocking, javaInt } from './elytraWorld'

class ChunkPos {
  constructor (readonly x: number, readonly z: number) {}

  getMiddleBlockX (): number {
    return (this.x << 4) + 8
  }

  getMiddleBlockZ (): number {
    return (this.z << 4) + 8
  }

  getMiddleBlockPosition (y: number): BlockPos {
    return new BlockPos(this.getMiddleBlockX(), y, this.getMiddleBlockZ())
  }

  getBlockAt (x: number, y: number, z: number): BlockPos {
    return new BlockPos((this.x << 4) + x, y, (this.z << 4) + z)
  }
}

export class BuildLimitPathFinder implements IElytraPathFinder {
  readonly flightLevel: number
  readonly playerCtx: IPlayerContext
  readonly netherCtx: NetherPathfinderContext

  constructor (ctx: IPlayerContext, netherCtx: NetherPathfinderContext) {
    if (ctx === null || ctx === undefined) {
      throw new Error('IPlayerContext cannot be null')
    }
    this.playerCtx = ctx
    if (netherCtx === null || netherCtx === undefined) {
      throw new Error('NetherPathfinderContext cannot be null')
    }
    const world = ctx.world()
    const maxY = world.getMaxY()
    this.flightLevel = maxY + 16
    this.netherCtx = netherCtx

    if (netherCtx.getMaxHeight() + world.getMinY() < maxY) {
      throw new Error('Nether pathfinder max height is below world build limit, cannot proceed')
    }
  }

  /**
   * Generates a direct path from the start to the destination at a fixed y-level above build limit
   */
  generateDirectPath (
    start: BetterBlockPos,
    destination: BetterBlockPos,
    bufferDistance: number,
    maxPathSize: number
  ): Pair<BetterBlockPos[], boolean> {
    const path: BetterBlockPos[] = []
    const stepDistance = 32

    const startFixed = start.y === this.flightLevel
      ? start
      : new BetterBlockPos(start.getX(), this.flightLevel, start.getZ())
    const destinationFixed = destination.y === this.flightLevel
      ? destination
      : new BetterBlockPos(destination.getX(), this.flightLevel, destination.getZ())

    let cur = startFixed
    path.push(cur)

    while (path.length < maxPathSize) {
      const deltaX = destinationFixed.getX() - cur.getX()
      const deltaZ = destinationFixed.getZ() - cur.getZ()
      const remainingDistance = Math.sqrt(deltaX * deltaX + deltaZ * deltaZ)
      const remainingDistanceSq = deltaX * deltaX + deltaZ * deltaZ

      if (remainingDistanceSq <= bufferDistance * bufferDistance) {
        // We are within the buffer distance, so we can stop here
        return new Pair(path, true)
      } else if (remainingDistance <= stepDistance) {
        path.push(destinationFixed)
        return new Pair(path, true)
      }

      const stepRatio = stepDistance / remainingDistance
      const nextX = Math.round(cur.getX() + deltaX * stepRatio)
      const nextZ = Math.round(cur.getZ() + deltaZ * stepRatio)

      cur = new BetterBlockPos(nextX, this.flightLevel, nextZ)
      path.push(cur)
    }

    return new Pair(path, false)
  }

  /**
   * Attempts to find an open spot in the sky to transition up above the build limit so a simple direct path can be followed
   */
  generateTransitionUp (
    start: BetterBlockPos,
    destination: BetterBlockPos
  ): Pair<BetterBlockPos[], boolean> {
    const deltaX = destination.getX() - start.getX()
    const deltaZ = destination.getZ() - start.getZ()
    const distance = Math.sqrt(deltaX * deltaX + deltaZ * deltaZ)

    const scale = 8 / distance
    const stepX = deltaX * scale
    const stepZ = deltaZ * scale

    const netherMaxHeight = this.netherCtx.getMaxHeight() + this.playerCtx.world().getMinY() - 1

    const startChunk = new ChunkPos(start.x >> 4, start.z >> 4)

    if (!this.isSkyClear(startChunk, start.y)) {
      return new Pair([], false)
    }

    const path: BetterBlockPos[] = []

    // Start with the middle block so the transition doesn't leave the only chunk we can confirm is clear
    const middlePos = startChunk.getMiddleBlockPosition(netherMaxHeight + 4)

    for (let i = 2; i <= 2; i++) {
      const next = new BetterBlockPos(
        javaInt(middlePos.getX() + (stepX * i)),
        netherMaxHeight + (i * 8),
        javaInt(middlePos.getZ() + (stepZ * i))
      )
      path.push(next)
    }

    return new Pair(path, true)
  }

  /**
   * Attempts to find an open spot in the sky to transition down to a flight level the nether pathfinder can navigate at.
   */
  generateTransitionDown (start: BetterBlockPos): Pair<BetterBlockPos[], boolean> {
    const netherMaxHeight = this.netherCtx.getMaxHeight() + this.playerCtx.world().getMinY() - 1
    const startChunk = new ChunkPos(start.x >> 4, start.z >> 4)

    const path: BetterBlockPos[] = []

    if (!this.isSkyClear(new ChunkPos(start.x >> 4, start.z >> 4), netherMaxHeight - 16)) {
      return new Pair([], false)
    }

    path.push(new BetterBlockPos(startChunk.getMiddleBlockPosition(netherMaxHeight - 8)))
    return new Pair(path, true)
  }

  isSkyClear (pos: ChunkPos, y: number): boolean {
    const world = this.playerCtx.world()
    if (!world.hasChunk(pos.x, pos.z)) {
      return false
    }

    for (let x = 0; x < 16; x++) {
      for (let z = 0; z < 16; z++) {
        const blockX = (pos.x << 4) + x
        const blockZ = (pos.z << 4) + z
        const height = getHeightMotionBlocking(world, blockX, blockZ)
        if (height > y) {
          return false
        }
      }
    }
    return true
  }

  async pathFindAsync (src: BlockPos, dst: BlockPos): Promise<UnpackedSegment> {
    const netherMaxHeight = this.netherCtx.getMaxHeight() + this.playerCtx.world().getMinY() - 1
    const maxDirectPathSize = 500

    // There can be some navigation issues around failed transitions if the threshold distance isn't large enough
    const threshold = this.playerCtx.settings?.().elytraLongDistanceThreshold.value
    // Upstream reads Baritone.settings(); per-bot settings live on the context when available.
    const thresholdValue = threshold ?? 500
    const maxDistance = thresholdValue >= 32 ? thresholdValue : Number.POSITIVE_INFINITY

    const dx = src.getX() - dst.getX()
    const dz = src.getZ() - dst.getZ()
    const distanceXZ = dx * dx + dz * dz
    const isLongDistance = distanceXZ > maxDistance * maxDistance
    const srcAboveSupportedHeight = src.getY() >= netherMaxHeight
    const dstAboveSupportedHeight = dst.getY() >= netherMaxHeight

    if (srcAboveSupportedHeight && dstAboveSupportedHeight) {
      const path = this.generateDirectPath(new BetterBlockPos(src), new BetterBlockPos(dst), 0, maxDirectPathSize)
      return new UnpackedSegment(path.first(), path.second())
    }

    if (isLongDistance) {
      if (srcAboveSupportedHeight) {
        const directPath = this.generateDirectPath(
          new BetterBlockPos(src), new BetterBlockPos(dst), javaInt(maxDistance), maxDirectPathSize
        )
        return new UnpackedSegment(
          directPath.first(),
          dstAboveSupportedHeight ? directPath.second() : false
        )
      } else {
        const transition = this.generateTransitionUp(new BetterBlockPos(src), new BetterBlockPos(dst))
        const path = transition.first()
        const success = transition.second()

        if (success) {
          const directPath = this.generateDirectPath(
            path[path.length - 1]!, new BetterBlockPos(dst), javaInt(maxDistance), maxDirectPathSize
          )
          path.push(...directPath.first())
          return new UnpackedSegment(
            path,
            dstAboveSupportedHeight ? directPath.second() : false
          )
        }
      }

      // Failed to find a transition point so navigate a bit in the right direction and try
      const deltaX = dst.getX() - src.getX()
      const deltaZ = dst.getZ() - src.getZ()
      const scale = (maxDistance / 2) / Math.sqrt(deltaX * deltaX + deltaZ * deltaZ)
      const stepX = deltaX * scale
      const stepZ = deltaZ * scale
      const midDst = new BlockPos(
        javaInt(src.getX() + stepX),
        netherMaxHeight,
        javaInt(src.getZ() + stepZ)
      )
      return this.incompletePathfind(src, midDst)
    } else {
      if (srcAboveSupportedHeight) {
        const transition = this.generateTransitionDown(new BetterBlockPos(src))
        const path = transition.first()
        const success = transition.second()

        if (!success) {
          const newDest = distanceXZ > 32
            ? new BetterBlockPos(dst)
            : new BetterBlockPos(dst.getX(), this.playerCtx.world().getMaxY(), dst.getZ())
          const directPath = this.generateDirectPath(new BetterBlockPos(src), newDest, 0, 2)
          return new UnpackedSegment(directPath.first(), directPath.second())
        }

        const np = await this.blockingPathFind(path[path.length - 1]!, dst)
        path.push(...np.collect())
        return new UnpackedSegment(path, np.isFinished())
      }

      if (dstAboveSupportedHeight) {
        const transition = this.generateTransitionUp(new BetterBlockPos(src), new BetterBlockPos(dst))
        const path = transition.first()
        const success = transition.second()

        if (success) {
          const directPath = this.generateDirectPath(
            path[path.length - 1]!, new BetterBlockPos(dst), 0, maxDirectPathSize
          )
          path.push(...directPath.first())
          return new UnpackedSegment(path, directPath.second())
        }

        return this.netherCtx.pathFindAsync(src, new BetterBlockPos(dst.getX(), netherMaxHeight, dst.getZ()))
      }

      return this.netherCtx.pathFindAsync(src, dst)
    }
  }

  /**
   * A wrapper for a nether pathfinder call but the returned path will always indicate it is incomplete
   */
  private async incompletePathfind (src: BlockPos, dst: BlockPos): Promise<UnpackedSegment> {
    const packed = await this.blockingPathFind(src, dst)
    return new UnpackedSegment(packed.collect(), false)
  }

  private async blockingPathFind (src: BlockPos, dst: BlockPos): Promise<UnpackedSegment> {
    return await this.netherCtx.pathFindAsync(src, dst)
  }
}
