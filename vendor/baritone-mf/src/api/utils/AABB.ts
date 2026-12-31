// Minimal TS replacement for Minecraft's net.minecraft.world.phys.AABB.

import { Vec3 } from 'vec3'

export class AABB {
  constructor (
    readonly minX: number,
    readonly minY: number,
    readonly minZ: number,
    readonly maxX: number,
    readonly maxY: number,
    readonly maxZ: number
  ) {}

  intersects (other: AABB): boolean {
    return this.minX < other.maxX && this.maxX > other.minX &&
      this.minY < other.maxY && this.maxY > other.minY &&
      this.minZ < other.maxZ && this.maxZ > other.minZ
  }

  contains (x: number, y: number, z: number): boolean {
    return x >= this.minX && x <= this.maxX && y >= this.minY && y <= this.maxY && z >= this.minZ && z <= this.maxZ
  }

  getCenter (): Vec3 {
    return new Vec3(
      (this.minX + this.maxX) / 2,
      (this.minY + this.maxY) / 2,
      (this.minZ + this.maxZ) / 2
    )
  }

  /** Vanilla AABB#inflate(dx, dy, dz) (with Java's one-argument and Vec3 overloads). */
  inflate (dx: number, dy?: number, dz?: number): AABB
  inflate (vec: Vec3): AABB
  inflate (dxOrVec: number | Vec3, dy?: number, dz?: number): AABB {
    const x = typeof dxOrVec === 'number' ? dxOrVec : dxOrVec.x
    const y = typeof dxOrVec === 'number' ? (dy ?? dxOrVec) : dxOrVec.y
    const z = typeof dxOrVec === 'number' ? (dz ?? dxOrVec) : dxOrVec.z
    return new AABB(
      this.minX - x,
      this.minY - y,
      this.minZ - z,
      this.maxX + x,
      this.maxY + y,
      this.maxZ + z
    )
  }

  /** Vanilla AABB#expandTowards: directional swept volume that handles negative motion. */
  expandTowards (x: number, y: number, z: number): AABB
  expandTowards (vec: Vec3): AABB
  expandTowards (xOrVec: number | Vec3, y?: number, z?: number): AABB {
    const dx = typeof xOrVec === 'number' ? xOrVec : xOrVec.x
    const dy = typeof xOrVec === 'number' ? y! : xOrVec.y
    const dz = typeof xOrVec === 'number' ? z! : xOrVec.z
    let minX = this.minX
    let minY = this.minY
    let minZ = this.minZ
    let maxX = this.maxX
    let maxY = this.maxY
    let maxZ = this.maxZ
    if (dx < 0) minX += dx
    else if (dx > 0) maxX += dx
    if (dy < 0) minY += dy
    else if (dy > 0) maxY += dy
    if (dz < 0) minZ += dz
    else if (dz > 0) maxZ += dz
    return new AABB(minX, minY, minZ, maxX, maxY, maxZ)
  }

  /** Vanilla AABB#move. */
  move (x: number, y: number, z: number): AABB
  move (vec: Vec3): AABB
  move (xOrVec: number | Vec3, y?: number, z?: number): AABB {
    const dx = typeof xOrVec === 'number' ? xOrVec : xOrVec.x
    const dy = typeof xOrVec === 'number' ? y! : xOrVec.y
    const dz = typeof xOrVec === 'number' ? z! : xOrVec.z
    return new AABB(
      this.minX + dx,
      this.minY + dy,
      this.minZ + dz,
      this.maxX + dx,
      this.maxY + dy,
      this.maxZ + dz
    )
  }

  /** Value equality matching Java AABB#equals (for SolverContext comparison). */
  equals (other: AABB): boolean {
    return this.minX === other.minX && this.minY === other.minY && this.minZ === other.minZ &&
      this.maxX === other.maxX && this.maxY === other.maxY && this.maxZ === other.maxZ
  }
}
