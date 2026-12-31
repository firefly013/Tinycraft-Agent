// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/elytra/pathfinder/Raytracer.java
import { BlockPos } from '../../../api/utils/BlockPos'
import { Chunk } from './Chunk'
import { Mth } from '../../../utils/Mth'
import { CacheMiss, type NetherPathfinder } from './NetherPathfinder'
import { Vec3 } from 'vec3'

/**
 * A ray through the chunk octrees: "An efficient parametric algorithm for octree traversal"
 * (Revelles, Urena, Lastra), as the native Refiner.cpp had it. The traversal only walks positive
 * directions, so the ray is reflected around each x16 node's centre and the child indices are
 * flipped back with {@code a}.
 */
export class Raytracer {
  static readonly MISS = 0
  static readonly FINISHED = 1
  static readonly HIT = 2

  static readonly PLANE_YZ = 0
  static readonly PLANE_XZ = 1
  static readonly PLANE_XY = 2

  private constructor () {}

  private static reflect (x: number, target: number): number {
    return target - (x - target)
  }

  private static max (x: number, y: number): number {
    if (Number.isNaN(y)) {
      return x
    }
    return x > y ? x : y
  }

  private static min (x: number, y: number): number {
    if (Number.isNaN(y)) {
      return x
    }
    return x < y ? x : y
  }

  private static exitPlane (tx1: number, ty1: number, tz1: number): number {
    if (tx1 < ty1) {
      if (tx1 < tz1) return Raytracer.PLANE_YZ
    } else {
      if (ty1 < tz1) return Raytracer.PLANE_XZ
    }
    return Raytracer.PLANE_XY
  }

  private static firstNode (tx0: number, ty0: number, tz0: number, txm: number, tym: number, tzm: number): number {
    let answer = 0
    if (tx0 > ty0) {
      if (tx0 > tz0) { // plane YZ
        if (tym < tx0) answer |= 2
        if (tzm < tx0) answer |= 1
        return answer
      }
    } else {
      if (ty0 > tz0) { // plane XZ
        if (txm < ty0) answer |= 4
        if (tzm < ty0) answer |= 1
        return answer
      }
    }
    // plane XY
    if (txm < tz0) answer |= 4
    if (tym < tz0) answer |= 2
    return answer
  }

  private static newNode (txm: number, x: number, tym: number, y: number, tzm: number, z: number): number {
    let out = z // XY plane
    if (txm < tym) {
      out = txm < tzm ? x : out // YZ plane
    } else {
      out = tym < tzm ? y : out // XZ plane
    }
    return out
  }

  private static m (origin: number, nodeMin: number, nodeMax: number, t0: number, t1: number): number {
    if (t0 === Number.POSITIVE_INFINITY || t1 === Number.POSITIVE_INFINITY) {
      // 3.3
      const center = Math.trunc((nodeMin + nodeMax) / 2)
      return origin < center ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY
    }
    return 0.5 * (t0 + t1)
  }

  /** Bytes of a child of a node at each level: x16 (4) has x8 children of 64 bytes, and so on. x2's children are bits. */
  private static readonly CHILD_BYTES = [0, 0, 1, 8, 64]

  private static emptyNode (section: Uint32Array, filled: number, off: number, level: number): boolean {
    switch (level) {
      case 4: return filled === 0
      case 3: return (filled & (1 << (off >>> 6))) === 0 // the x8 at byte offset off is x8 number off / 64
      case 2: return section[(off >>> 3) * 2] === 0 && section[(off >>> 3) * 2 + 1] === 0
      default: return Chunk.byteAt(section, off) === 0
    }
  }

  /**
   * Walks the ray through one node. level 4 is an x16 (the whole section), 0 a block; a node is
   * the section plus a byte offset, and at level 0 {@code bit} says which bit of the byte. {@code
   * filled} is the section's summary of which of its x8 cubes hold a block, see {@link Chunk.filled}.
   * Returns NaN for a miss, positive infinity when the ray ended inside without hitting, and
   * otherwise the length along the ray at which it hit.
   */
  private static procSubtree (a: number, ox: number, oy: number, oz: number, targetLen: number,
    tx0: number, ty0: number, tz0: number, tx1: number, ty1: number, tz1: number,
    level: number, nx: number, ny: number, nz: number, section: Uint32Array | null, filled: number, off: number, bit: number): number {
    // if this node is behind us
    if (tx1 < 0.0 || ty1 < 0.0 || tz1 < 0.0) {
      return Number.NaN
    }
    if (tx0 >= targetLen || ty0 >= targetLen || tz0 >= targetLen) {
      return Number.POSITIVE_INFINITY
    }
    if (level === 0) { // leaf
      if (((Chunk.byteAt(section!, off) >> bit) & 1) === 0) {
        return Number.NaN
      }
      if (tx0 > ty0 && tx0 > tz0) {
        return tx0 // plane YZ
      } else if (ty0 > tz0) {
        return ty0 // plane XZ
      } else {
        return tz0 // plane XY
      }
    }
    if (section === null || Raytracer.emptyNode(section, filled, off, level)) {
      // we know that all the leafs are empty
      return Number.NaN
    }
    const w = 1 << level
    const txm = Raytracer.m(ox, nx, nx + w, tx0, tx1)
    const tym = Raytracer.m(oy, ny, ny + w, ty0, ty1)
    const tzm = Raytracer.m(oz, nz, nz + w, tz0, tz1)

    const half = w >> 1
    const childLevel = level - 1
    const childBytes = Raytracer.CHILD_BYTES[level]!
    let currNode = Raytracer.firstNode(tx0, ty0, tz0, txm, tym, tzm)
    do {
      // Child currNode of this node in the reflected frame; xor with a gives the real octant,
      // i. Its origin is the node's, moved by half the width along each axis whose bit is set
      // in i (4 is x, 2 is y, 1 is z), and its bytes start i children in from the node's --
      // except below an x2, whose children are the bits of one byte, which i indexes instead.
      const i = currNode ^ a
      const cx = nx + ((i & 4) !== 0 ? half : 0)
      const cy = ny + ((i & 2) !== 0 ? half : 0)
      const cz = nz + ((i & 1) !== 0 ? half : 0)
      const childOff = level === 1 ? off : off + i * childBytes
      let r: number
      switch (currNode) {
        case 0:
          r = Raytracer.procSubtree(a, ox, oy, oz, targetLen, tx0, ty0, tz0, txm, tym, tzm, childLevel, cx, cy, cz, section, filled, childOff, i)
          if (!Number.isNaN(r)) return r
          currNode = Raytracer.newNode(txm, 4, tym, 2, tzm, 1)
          break
        case 1:
          r = Raytracer.procSubtree(a, ox, oy, oz, targetLen, tx0, ty0, tzm, txm, tym, tz1, childLevel, cx, cy, cz, section, filled, childOff, i)
          if (!Number.isNaN(r)) return r
          currNode = Raytracer.newNode(txm, 5, tym, 3, tz1, 8)
          break
        case 2:
          r = Raytracer.procSubtree(a, ox, oy, oz, targetLen, tx0, tym, tz0, txm, ty1, tzm, childLevel, cx, cy, cz, section, filled, childOff, i)
          if (!Number.isNaN(r)) return r
          currNode = Raytracer.newNode(txm, 6, ty1, 8, tzm, 3)
          break
        case 3:
          r = Raytracer.procSubtree(a, ox, oy, oz, targetLen, tx0, tym, tzm, txm, ty1, tz1, childLevel, cx, cy, cz, section, filled, childOff, i)
          if (!Number.isNaN(r)) return r
          currNode = Raytracer.newNode(txm, 7, ty1, 8, tz1, 8)
          break
        case 4:
          r = Raytracer.procSubtree(a, ox, oy, oz, targetLen, txm, ty0, tz0, tx1, tym, tzm, childLevel, cx, cy, cz, section, filled, childOff, i)
          if (!Number.isNaN(r)) return r
          currNode = Raytracer.newNode(tx1, 8, tym, 6, tzm, 5)
          break
        case 5:
          r = Raytracer.procSubtree(a, ox, oy, oz, targetLen, txm, ty0, tzm, tx1, tym, tz1, childLevel, cx, cy, cz, section, filled, childOff, i)
          if (!Number.isNaN(r)) return r
          currNode = Raytracer.newNode(tx1, 8, tym, 7, tz1, 8)
          break
        case 6:
          r = Raytracer.procSubtree(a, ox, oy, oz, targetLen, txm, tym, tz0, tx1, ty1, tzm, childLevel, cx, cy, cz, section, filled, childOff, i)
          if (!Number.isNaN(r)) return r
          currNode = Raytracer.newNode(tx1, 8, ty1, 8, tzm, 7)
          break
        default:
          r = Raytracer.procSubtree(a, ox, oy, oz, targetLen, txm, tym, tzm, tx1, ty1, tz1, childLevel, cx, cy, cz, section, filled, childOff, i)
          if (!Number.isNaN(r)) return r
          return Number.NaN
      }
    } while (currNode < 8)
    return Number.NaN
  }

  /** One x16 node. The ray is already reflected. */
  private static raytrace16 (a: number, rox: number, roy: number, roz: number, rdx: number, rdy: number, rdz: number, targetLen: number,
    nx: number, ny: number, nz: number, section: Uint32Array | null, filled: number, step: Step): number {
    // IEEE stability fix
    const divx = 1 / rdx
    const divy = 1 / rdy
    const divz = 1 / rdz

    const tx0 = (nx - rox) * divx
    const tx1 = (nx + 16 - rox) * divx
    const ty0 = (ny - roy) * divy
    const ty1 = (ny + 16 - roy) * divy
    const tz0 = (nz - roz) * divz
    const tz1 = (nz + 16 - roz) * divz

    // condition 10
    const tmin = Raytracer.max(Raytracer.max(tx0, ty0), tz0)
    const tmax = Raytracer.min(Raytracer.min(tx1, ty1), tz1)
    if (tmin <= tmax) {
      const r = Raytracer.procSubtree(a, rox, roy, roz, targetLen, tx0, ty0, tz0, tx1, ty1, tz1, 4, nx, ny, nz, section, filled, 0, 0)
      if (r === Number.POSITIVE_INFINITY) {
        return Raytracer.FINISHED
      }
      if (!Number.isNaN(r)) {
        step.hitLen = r
        return Raytracer.HIT
      }
      step.exitPlane = Raytracer.exitPlane(tx1, ty1, tz1)
      return Raytracer.MISS
    }
    // The ray only touches this node along an edge or at a corner, and rounding made the
    // interval empty. Either the ray ends there, or it continues into the node on the other
    // side of that edge; either way there is nothing to test in this node.
    if (tmin >= targetLen) {
      return Raytracer.FINISHED
    }
    step.exitPlane = Raytracer.exitPlane(tx1, ty1, tz1)
    return Raytracer.MISS
  }

  /**
   * Traces the segment from (fx, fy, fz) to (tx, ty, tz). Returns where it hit a solid block, or
   * null if it reached its end.
   * The two points must be inside 0 <= y < 384, as must be the segment between them. A segment
   * of no length is a point, which is a hit if it is inside a block; a coordinate that is not a
   * finite number is refused.
   */
  static raytrace (ctx: NetherPathfinder, fx: number, fy: number, fz: number, tx: number, ty: number, tz: number, fakeChunkMode: CacheMiss): Vec3 | null {
    const vx = tx - fx
    const vy = ty - fy
    const vz = tz - fz
    const targetLen = Math.sqrt(vx * vx + vy * vy + vz * vz)
    if (!(targetLen < Number.POSITIVE_INFINITY)) {
      // NaN, or an infinite coordinate: dividing by it would make the direction NaN and the
      // walk below would step from node to node for ever. The native library did just that.
      throw new RangeError('ray with a coordinate that is not a finite number: ('
        + `${fx}, ${fy}, ${fz}) to (${tx}, ${ty}, ${tz})`)
    }
    if (targetLen === 0.0) {
      // A point. The same division would make the direction NaN here too, and the native
      // library exited the process. A ray that starts inside a block reports a hit at its
      // origin, so a point does the same, and one in the air hits nothing.
      const bx = Mth.floor(fx)
      const by = Mth.floor(fy)
      const bz = Mth.floor(fz)
      const chunk = ctx.getRealChunkFromCacheOrFakeChunkMaybeGen(bx >> 4, bz >> 4, fakeChunkMode)
      if (by < 0 || by >= Chunk.HEIGHT || !chunk.isSolid(bx & 15, by, bz & 15)) {
        return null
      }
      return new Vec3(fx, fy, fz)
    }
    const dx = vx / targetLen
    const dy = vy / targetLen
    const dz = vz / targetLen
    let a = 0
    if (dx < 0.0) a |= 4
    if (dy < 0.0) a |= 2
    if (dz < 0.0) a |= 1

    let nx = Mth.floor(fx) & ~15
    let ny = Mth.floor(fy) & ~15
    let nz = Mth.floor(fz) & ~15
    const step = new Step()
    while (true) {
      const chunk = ctx.getRealChunkFromCacheOrFakeChunkMaybeGen(nx >> 4, nz >> 4, fakeChunkMode)
      const section = chunk.section(ny)
      // reflect around the node's centre so the traversal only has to walk positive directions
      let rox = fx
      let roy = fy
      let roz = fz
      let rdx = dx
      let rdy = dy
      let rdz = dz
      if ((a & 4) !== 0) { rox = Raytracer.reflect(fx, nx + 8); rdx = -dx }
      if ((a & 2) !== 0) { roy = Raytracer.reflect(fy, ny + 8); rdy = -dy }
      if ((a & 1) !== 0) { roz = Raytracer.reflect(fz, nz + 8); rdz = -dz }
      const result = Raytracer.raytrace16(a, rox, roy, roz, rdx, rdy, rdz, targetLen, nx, ny, nz, section, chunk.filled(ny), step)
      if (result === Raytracer.FINISHED) {
        return null
      }
      if (result === Raytracer.HIT) {
        if (step.hitLen < 0.0) {
          // the origin was inside an occupied block, so the hit is the origin
          return new Vec3(fx, fy, fz)
        }
        return new Vec3(fx + dx * step.hitLen, fy + dy * step.hitLen, fz + dz * step.hitLen)
      }
      switch (step.exitPlane) {
        case Raytracer.PLANE_XY:
          nz += (a & 1) !== 0 ? -16 : 16
          break
        case Raytracer.PLANE_XZ:
          ny += (a & 2) !== 0 ? -16 : 16
          break
        default:
          nx += (a & 4) !== 0 ? -16 : 16
          break
      }
    }
  }

  private static lastVisibleNode (ctx: NetherPathfinder, path: BlockPos[], currentNode: number): number {
    if (currentNode === path.length - 1) {
      return currentNode
    }
    const fromBlock = path[currentNode]!
    let lastVisible = currentNode + 1 // can assume that the next node is always visible from the previous
    for (let i = lastVisible + 1; i < path.length; i++) {
      const currentBlock = path[i]!
      if (fromBlock.equals(currentBlock)) continue // the pathfinder can produce 2 consecutive equal points and that breaks the raytracer
      if (Raytracer.raytrace(ctx, fromBlock.getX(), fromBlock.getY(), fromBlock.getZ(), currentBlock.getX(), currentBlock.getY(), currentBlock.getZ(), CacheMiss.GENERATE) !== null) {
        return lastVisible
      }
      lastVisible = i
    }
    return lastVisible
  }

  /** Drops the points of a path that are visible from an earlier one. */
  static refine (ctx: NetherPathfinder, path: BlockPos[]): BlockPos[] {
    const out: BlockPos[] = []
    for (let i = 0; i < path.length; i = Raytracer.lastVisibleNode(ctx, path, i)) {
      out.push(path[i]!)
      if (i === path.length - 1) break
    }
    return out
  }
}

/** What one x16 step reported, beyond its return code. */
class Step {
  exitPlane = 0
  hitLen = 0
}
