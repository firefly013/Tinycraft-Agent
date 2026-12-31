import {
  BlockPos
} from "./chunk-AY6SANSI.mjs";

// src/utils/Mth.ts
var SIN_SCALE = Math.fround(10430.378);
var COS_OFFSET = Math.fround(16384);
var sinTable;
function table() {
  if (sinTable === void 0) {
    sinTable = new Float32Array(65536);
    for (let i = 0; i < sinTable.length; i++) {
      sinTable[i] = Math.sin(i * Math.PI * 2 / 65536);
    }
  }
  return sinTable;
}
var Mth = {
  /** net.minecraft.util.Mth.sin(float) */
  sin(value) {
    const scaled = Math.fround(Math.fround(value) * SIN_SCALE);
    return table()[Math.trunc(scaled) & 65535];
  },
  /** net.minecraft.util.Mth.cos(float) */
  cos(value) {
    const product = Math.fround(Math.fround(value) * SIN_SCALE);
    const scaled = Math.fround(product + COS_OFFSET);
    return table()[Math.trunc(scaled) & 65535];
  },
  floor(value) {
    let i;
    if (Number.isNaN(value)) {
      i = 0;
    } else if (value <= -2147483648) {
      i = -2147483648;
    } else if (value >= 2147483647) {
      i = 2147483647;
    } else {
      i = Math.trunc(value);
    }
    return value < i ? i - 1 : i;
  }
};

// src/api/utils/Direction.ts
var DirectionAxis = class _DirectionAxis {
  static X = new _DirectionAxis("x");
  static Y = new _DirectionAxis("y");
  static Z = new _DirectionAxis("z");
  static VALUES = [_DirectionAxis.X, _DirectionAxis.Y, _DirectionAxis.Z];
  name;
  constructor(name) {
    this.name = name;
  }
  getName() {
    return this.name;
  }
  isVertical() {
    return this === _DirectionAxis.Y;
  }
  isHorizontal() {
    return this === _DirectionAxis.X || this === _DirectionAxis.Z;
  }
  choose(x, y, z) {
    if (this === _DirectionAxis.X) {
      return x;
    }
    if (this === _DirectionAxis.Y) {
      return y;
    }
    return z;
  }
  toString() {
    return this.name;
  }
  static values() {
    return _DirectionAxis.VALUES;
  }
  static byName(name) {
    for (const axis of _DirectionAxis.VALUES) {
      if (axis.name === name) {
        return axis;
      }
    }
    return null;
  }
};
var Direction = class _Direction {
  // Declaration order matches Minecraft's Direction enum and 3D data values.
  static DOWN = new _Direction(0, 1, "down", 0, -1, 0);
  static UP = new _Direction(1, 0, "up", 0, 1, 0);
  static NORTH = new _Direction(2, 3, "north", 0, 0, -1);
  static SOUTH = new _Direction(3, 2, "south", 0, 0, 1);
  static WEST = new _Direction(4, 5, "west", -1, 0, 0);
  static EAST = new _Direction(5, 4, "east", 1, 0, 0);
  static Axis = DirectionAxis;
  static VALUES = [
    _Direction.DOWN,
    _Direction.UP,
    _Direction.NORTH,
    _Direction.SOUTH,
    _Direction.WEST,
    _Direction.EAST
  ];
  // BY_2D_DATA[get2DDataValue(dir)] -> dir (south=0, west=1, north=2, east=3)
  static BY_2D_DATA = [
    _Direction.SOUTH,
    _Direction.WEST,
    _Direction.NORTH,
    _Direction.EAST
  ];
  name;
  data3D;
  oppositeData;
  stepX;
  stepY;
  stepZ;
  constructor(data3D, oppositeData, name, stepX, stepY, stepZ) {
    this.data3D = data3D;
    this.oppositeData = oppositeData;
    this.name = name;
    this.stepX = stepX;
    this.stepY = stepY;
    this.stepZ = stepZ;
  }
  getName() {
    return this.name;
  }
  getStepX() {
    return this.stepX;
  }
  getStepY() {
    return this.stepY;
  }
  getStepZ() {
    return this.stepZ;
  }
  getOpposite() {
    return _Direction.from3DDataValue(this.oppositeData);
  }
  get3DDataValue() {
    return this.data3D;
  }
  get2DDataValue() {
    switch (this) {
      case _Direction.SOUTH:
        return 0;
      case _Direction.WEST:
        return 1;
      case _Direction.NORTH:
        return 2;
      case _Direction.EAST:
        return 3;
      default:
        return -1;
    }
  }
  getAxis() {
    switch (this) {
      case _Direction.DOWN:
      case _Direction.UP:
        return _Direction.Axis.Y;
      case _Direction.EAST:
      case _Direction.WEST:
        return _Direction.Axis.X;
      default:
        return _Direction.Axis.Z;
    }
  }
  getClockWise() {
    switch (this) {
      case _Direction.NORTH:
        return _Direction.EAST;
      case _Direction.EAST:
        return _Direction.SOUTH;
      case _Direction.SOUTH:
        return _Direction.WEST;
      case _Direction.WEST:
        return _Direction.NORTH;
      default:
        throw new Error(`Unable to get Y-rotated facing of ${this}`);
    }
  }
  getCounterClockWise() {
    switch (this) {
      case _Direction.NORTH:
        return _Direction.WEST;
      case _Direction.WEST:
        return _Direction.SOUTH;
      case _Direction.SOUTH:
        return _Direction.EAST;
      case _Direction.EAST:
        return _Direction.NORTH;
      default:
        throw new Error(`Unable to get Y-rotated facing of ${this}`);
    }
  }
  getUnitVec3i() {
    return new BlockPos(this.stepX, this.stepY, this.stepZ);
  }
  toString() {
    return this.name;
  }
  static values() {
    return _Direction.VALUES;
  }
  static byName(name) {
    for (const direction of _Direction.VALUES) {
      if (direction.name === name) {
        return direction;
      }
    }
    return null;
  }
  /** Mirrors Java's enum `valueOf` (case-sensitive constant name). */
  static valueOf(name) {
    for (const direction of _Direction.VALUES) {
      if (direction.name.toUpperCase() === name) {
        return direction;
      }
    }
    throw new Error(`No enum constant Direction.${name}`);
  }
  static from3DDataValue(value) {
    return _Direction.VALUES[Math.abs(value % 6)];
  }
  static from2DDataValue(value) {
    return _Direction.BY_2D_DATA[Math.abs(value % 4)];
  }
  /**
   * Mirrors net.minecraft.core.Direction#fromYRot: the horizontal direction an entity with the
   * given yaw (Minecraft Notchian degrees) is facing.
   */
  static fromYRot(yRot) {
    return _Direction.BY_2D_DATA[Mth.floor(yRot / 90 + 0.5) & 3];
  }
};

export {
  Mth,
  Direction
};
//# sourceMappingURL=chunk-XJ35T4EN.mjs.map