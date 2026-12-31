// src/api/utils/BlockPos.ts
import { Vec3 } from "vec3";
var NUM_X_BITS = 26;
var NUM_Z_BITS = NUM_X_BITS;
var NUM_Y_BITS = 64 - NUM_X_BITS - NUM_Z_BITS;
var Z_SHIFT = NUM_Y_BITS;
var X_SHIFT = NUM_Y_BITS + NUM_Z_BITS;
var X_MASK = (1n << BigInt(NUM_X_BITS)) - 1n;
var Y_MASK = (1n << BigInt(NUM_Y_BITS)) - 1n;
var Z_MASK = (1n << BigInt(NUM_Z_BITS)) - 1n;
var BlockPos = class _BlockPos {
  static ZERO = new _BlockPos(0, 0, 0);
  x;
  y;
  z;
  constructor(x, y, z) {
    if (x instanceof _BlockPos) {
      this.x = x.x;
      this.y = x.y;
      this.z = x.z;
    } else {
      this.x = Math.floor(x);
      this.y = Math.floor(y);
      this.z = Math.floor(z);
    }
  }
  static fromVec3(v) {
    return new _BlockPos(Math.floor(v.x), Math.floor(v.y), Math.floor(v.z));
  }
  static asLong(x, y, z) {
    const packed = (BigInt(x) & X_MASK) << BigInt(X_SHIFT) | (BigInt(z) & Z_MASK) << BigInt(Z_SHIFT) | BigInt(y) & Y_MASK;
    return BigInt.asIntN(64, packed);
  }
  static fromLong(packed) {
    const signed = BigInt.asIntN(64, packed);
    const x = Number(BigInt.asIntN(NUM_X_BITS, signed >> BigInt(X_SHIFT)));
    const y = Number(BigInt.asIntN(NUM_Y_BITS, signed));
    const z = Number(BigInt.asIntN(NUM_Z_BITS, signed >> BigInt(Z_SHIFT)));
    return new _BlockPos(x, y, z);
  }
  getX() {
    return this.x;
  }
  getY() {
    return this.y;
  }
  getZ() {
    return this.z;
  }
  above(n = 1) {
    return n === 0 ? this : new _BlockPos(this.x, this.y + n, this.z);
  }
  below(n = 1) {
    return n === 0 ? this : new _BlockPos(this.x, this.y - n, this.z);
  }
  north(n = 1) {
    return n === 0 ? this : new _BlockPos(this.x, this.y, this.z - n);
  }
  south(n = 1) {
    return n === 0 ? this : new _BlockPos(this.x, this.y, this.z + n);
  }
  east(n = 1) {
    return n === 0 ? this : new _BlockPos(this.x + n, this.y, this.z);
  }
  west(n = 1) {
    return n === 0 ? this : new _BlockPos(this.x - n, this.y, this.z);
  }
  offset(x, y, z) {
    if (x instanceof _BlockPos) {
      return new _BlockPos(this.x + x.x, this.y + x.y, this.z + x.z);
    }
    return new _BlockPos(this.x + x, this.y + y, this.z + z);
  }
  subtract(vec) {
    return new _BlockPos(this.x - vec.x, this.y - vec.y, this.z - vec.z);
  }
  relative(dir, n = 1) {
    if (n === 0) {
      return this;
    }
    return new _BlockPos(
      this.x + dir.getStepX() * n,
      this.y + dir.getStepY() * n,
      this.z + dir.getStepZ() * n
    );
  }
  cross(vec) {
    return new _BlockPos(
      this.y * vec.z - this.z * vec.y,
      this.z * vec.x - this.x * vec.z,
      this.x * vec.y - this.y * vec.x
    );
  }
  distSqr(other) {
    const dx = this.x - other.x;
    const dy = this.y - other.y;
    const dz = this.z - other.z;
    return dx * dx + dy * dy + dz * dz;
  }
  getCenter() {
    return new Vec3(this.x + 0.5, this.y + 0.5, this.z + 0.5);
  }
  immutable() {
    return this;
  }
  asLong() {
    return _BlockPos.asLong(this.x, this.y, this.z);
  }
  equals(o) {
    if (this === o) {
      return true;
    }
    if (!(o instanceof _BlockPos)) {
      return false;
    }
    return o.x === this.x && o.y === this.y && o.z === this.z;
  }
  toString() {
    return `BlockPos{x=${this.x}, y=${this.y}, z=${this.z}}`;
  }
};

export {
  BlockPos
};
//# sourceMappingURL=chunk-AY6SANSI.mjs.map