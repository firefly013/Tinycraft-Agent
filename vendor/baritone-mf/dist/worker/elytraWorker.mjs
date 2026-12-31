import {
  Direction,
  Mth
} from "../chunk-XJ35T4EN.mjs";
import {
  BlockPos
} from "../chunk-AY6SANSI.mjs";

// src/process/elytra/elytraWorker.ts
import { parentPort, workerData } from "worker_threads";

// src/process/elytra/pathfinder/BaritoneRegion.ts
import { readFileSync, statSync } from "fs";
import { basename, dirname, join } from "path";
import { gunzipSync } from "zlib";

// src/process/elytra/pathfinder/Size.ts
var Size = class _Size {
  constructor(index) {
    this.index = index;
  }
  index;
  static X1 = new _Size(0);
  static X2 = new _Size(1);
  static X4 = new _Size(2);
  static X8 = new _Size(3);
  static X16 = new _Size(4);
  ordinal() {
    return this.index;
  }
  shift() {
    return this.index;
  }
  width() {
    return 1 << this.index;
  }
  smaller() {
    return SIZE_VALUES[this.index - 1];
  }
  larger() {
    return SIZE_VALUES[this.index + 1];
  }
};
var SIZE_VALUES = [Size.X1, Size.X2, Size.X4, Size.X8, Size.X16];

// src/process/elytra/pathfinder/Chunk.ts
var Chunk = class _Chunk {
  static HEIGHT = 384;
  static SECTIONS = 24;
  static SECTION_LONGS = 64;
  // 512 bytes
  static X8_BYTES = 64;
  static X4_BYTES = 8;
  /** A chunk with no blocks. Shared; writes to it throw. */
  static AIR = new _Chunk(false);
  /** A chunk with every block solid. Shared; writes to it throw. */
  static SOLID = new _Chunk(true);
  sections = new Array(_Chunk.SECTIONS).fill(null);
  /** Bit i of entry s says whether x8 cube i of section s holds a block; a section that is null has 0. */
  filledBytes = new Uint8Array(_Chunk.SECTIONS);
  shared;
  constructor(solid) {
    if (solid === void 0) {
      this.shared = false;
      return;
    }
    this.shared = true;
    if (solid) {
      for (let i = 0; i < _Chunk.SECTIONS; i++) {
        const section = new Uint32Array(_Chunk.SECTION_LONGS * 2);
        section.fill(4294967295);
        this.sections[i] = section;
        this.filledBytes[i] = 255;
      }
    }
  }
  // index math, the same as the native Chunk.h
  static x8Index(x, y, z) {
    return (x & 8) >> 1 | (y & 8) >> 2 | (z & 8) >> 3;
  }
  static x4Index(x, y, z) {
    return x & 4 | (y & 4) >> 1 | (z & 4) >> 2;
  }
  static x2Index(x, y, z) {
    return (x & 2) << 1 | y & 2 | (z & 2) >> 1;
  }
  static bitIndex(x, y, z) {
    return (x & 1) << 2 | (y & 1) << 1 | z & 1;
  }
  /** Byte offset, within its section, of the x2 cube that holds (x, y, z). */
  static x2Offset(x, y, z) {
    return _Chunk.x8Index(x, y, z) * _Chunk.X8_BYTES + _Chunk.x4Index(x, y, z) * _Chunk.X4_BYTES + _Chunk.x2Index(x, y, z);
  }
  /** The byte at {@code off} in a section. */
  static byteAt(section, off) {
    return section[off >>> 2] >>> ((off & 3) << 3) & 255;
  }
  static allZero(section, fromWord, words) {
    let acc = 0;
    for (let i = 0; i < words; i++) {
      acc |= section[fromWord + i];
    }
    return acc === 0;
  }
  /** The section holding y, or null if nothing has been set in it (or y is outside the chunk). */
  section(y) {
    const i = y >> 4;
    return i >= 0 && i < _Chunk.SECTIONS ? this.sections[i] ?? null : null;
  }
  /** Which x8 cubes of the section holding y hold a block, one bit each in x8Index order; 0 outside the chunk. */
  filled(y) {
    const i = y >> 4;
    return i >= 0 && i < _Chunk.SECTIONS ? this.filledBytes[i] & 255 : 0;
  }
  /** Coordinates are chunk relative: x and z in 0..15, y in 0..383. */
  isSolid(x, y, z) {
    const s = this.sections[y >> 4];
    if (s == null) {
      return false;
    }
    const off = _Chunk.x2Offset(x, y, z);
    const bit = ((off & 3) << 3) + _Chunk.bitIndex(x, y, z);
    return (s[off >>> 2] >>> bit & 1) !== 0;
  }
  /**
   * Coordinates are chunk relative: x and z in 0..15, y in 0..383. A clear that empties its x8
   * cube also clears the cube's bit in filled, which costs a scan of the cube's eight longs; the
   * callers that fill a whole chunk only ever set blocks, so they never pay it.
   */
  setBlock(x, y, z, solid) {
    if (this.shared) {
      throw new Error("the shared air and solid chunks are read only");
    }
    const sectionIndex = y >> 4;
    let s = this.sections[sectionIndex] ?? null;
    if (s === null) {
      if (!solid) {
        return;
      }
      s = new Uint32Array(_Chunk.SECTION_LONGS * 2);
      this.sections[sectionIndex] = s;
    }
    const off = _Chunk.x2Offset(x, y, z);
    const bit = ((off & 3) << 3) + _Chunk.bitIndex(x, y, z);
    const word = off >>> 2;
    const mask = 1 << bit;
    const x8 = _Chunk.x8Index(x, y, z);
    if (solid) {
      this.filledBytes[sectionIndex] = this.filledBytes[sectionIndex] | 1 << x8;
      s[word] = s[word] | mask;
    } else {
      s[word] = s[word] & ~mask;
      if (_Chunk.allZero(s, x8 * (_Chunk.X8_BYTES / 4), _Chunk.X8_BYTES / 4)) {
        this.filledBytes[sectionIndex] = this.filledBytes[sectionIndex] & ~(1 << x8);
      }
    }
  }
  /**
   * Replaces this chunk's contents from the 12288 bytes {@link toBytes} produces (the native
   * layout). Used by the worker boundary.
   */
  loadBytes(data) {
    if (this.shared) {
      throw new Error("the shared air and solid chunks are read only");
    }
    const expected = _Chunk.SECTIONS * _Chunk.SECTION_LONGS * 8;
    if (data.length !== expected) {
      throw new RangeError(`Invalid chunk bytes length: ${data.length} (expected ${expected})`);
    }
    for (let i = 0; i < _Chunk.SECTIONS; i++) {
      const section = new Uint32Array(_Chunk.SECTION_LONGS * 2);
      let any = false;
      let filled = 0;
      for (let j = 0; j < _Chunk.SECTION_LONGS; j++) {
        const base = (i * _Chunk.SECTION_LONGS + j) * 8;
        const lo = (data[base] | data[base + 1] << 8 | data[base + 2] << 16 | data[base + 3] << 24) >>> 0;
        const hi = (data[base + 4] | data[base + 5] << 8 | data[base + 6] << 16 | data[base + 7] << 24) >>> 0;
        section[j * 2] = lo;
        section[j * 2 + 1] = hi;
        if (lo !== 0 || hi !== 0) {
          any = true;
          filled |= 1 << (j >>> 3);
        }
      }
      if (any) {
        this.sections[i] = section;
        this.filledBytes[i] = filled;
      } else {
        this.sections[i] = null;
        this.filledBytes[i] = 0;
      }
    }
  }
  /** Sets every block of one 16x16x16 section (0..23) at once. */
  fillSection(section, solid) {
    if (this.shared) {
      throw new Error("the shared air and solid chunks are read only");
    }
    if (!solid) {
      this.filledBytes[section] = 0;
      this.sections[section] = null;
      return;
    }
    let s = this.sections[section] ?? null;
    if (s === null) {
      s = new Uint32Array(_Chunk.SECTION_LONGS * 2);
      this.sections[section] = s;
    }
    this.filledBytes[section] = 255;
    s.fill(4294967295);
  }
  isEmpty(size, x, y, z) {
    if (size === Size.X1) return !this.isSolid(x, y, z);
    if (size === Size.X2) return this.isEmptyX2(x, y, z);
    if (size === Size.X4) return this.isEmptyX4(x, y, z);
    if (size === Size.X8) return this.isEmptyX8(x, y, z);
    return this.isEmptyX16(y);
  }
  isEmptyX16(y) {
    return this.filledBytes[y >> 4] === 0;
  }
  isEmptyX8(x, y, z) {
    return (this.filledBytes[y >> 4] & 1 << _Chunk.x8Index(x, y, z)) === 0;
  }
  isEmptyX4(x, y, z) {
    const s = this.sections[y >> 4];
    if (s == null) {
      return true;
    }
    const longIndex = _Chunk.x8Index(x, y, z) * (_Chunk.X8_BYTES / 8) + _Chunk.x4Index(x, y, z);
    return s[longIndex * 2] === 0 && s[longIndex * 2 + 1] === 0;
  }
  isEmptyX2(x, y, z) {
    const s = this.sections[y >> 4];
    return s == null || _Chunk.byteAt(s, _Chunk.x2Offset(x, y, z)) === 0;
  }
  /** The chunk's 12288 bytes in the native layout (little endian words), for hashing in tests. */
  toBytes() {
    const out = new Uint8Array(_Chunk.SECTIONS * _Chunk.SECTION_LONGS * 8);
    for (let i = 0; i < _Chunk.SECTIONS; i++) {
      const s = this.sections[i];
      if (s == null) {
        continue;
      }
      for (let j = 0; j < _Chunk.SECTION_LONGS; j++) {
        const lo = s[j * 2];
        const hi = s[j * 2 + 1];
        const base = (i * _Chunk.SECTION_LONGS + j) * 8;
        out[base] = lo & 255;
        out[base + 1] = lo >>> 8 & 255;
        out[base + 2] = lo >>> 16 & 255;
        out[base + 3] = lo >>> 24 & 255;
        out[base + 4] = hi & 255;
        out[base + 5] = hi >>> 8 & 255;
        out[base + 6] = hi >>> 16 & 255;
        out[base + 7] = hi >>> 24 & 255;
      }
    }
    return out;
  }
};

// src/process/elytra/pathfinder/BaritoneRegion.ts
var BaritoneRegion = class _BaritoneRegion {
  static CACHED_REGION_MAGIC = 456022911;
  constructor() {
  }
  /**
   * The dimension of a Baritone cache directory such as {@code .../the_nether_128/cache},
   * or null if the directory is not one.
   */
  static dimensionOf(dir) {
    const parent = dirname(dir);
    const name = basename(parent);
    switch (name) {
      case "the_nether_128":
        return "NETHER" /* NETHER */;
      case "overworld_384":
        return "OVERWORLD" /* OVERWORLD */;
      case "the_end_256":
        return "END" /* END */;
      default:
        return null;
    }
  }
  static regionFile(dir, regionX, regionZ) {
    return join(dir, `r.${regionX}.${regionZ}.bcr`);
  }
  /** Reads the region file for (regionX, regionZ) under dir, if there is one. Returns whether a file was read. */
  static load(dir, regionX, regionZ, sink) {
    const dim = _BaritoneRegion.dimensionOf(dir);
    if (dim === null) {
      return false;
    }
    const file = _BaritoneRegion.regionFile(dir, regionX, regionZ);
    let isFile = false;
    try {
      isFile = statSync(file).isFile();
    } catch {
      isFile = false;
    }
    if (!isFile) {
      return false;
    }
    try {
      _BaritoneRegion.parse(gunzipSync(readFileSync(file)), regionX, regionZ, dim, sink);
    } catch (e) {
      process.stderr.write(`[nether-pathfinder] exception thrown parsing region ${regionX},${regionZ}: ${String(e)}
`);
    }
    return true;
  }
  /** Parses an already decompressed region stream. */
  static parse(raw, regionX, regionZ, dimension, sink) {
    const buf = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
    let offset = 0;
    const magic = buf.readInt32BE(offset);
    offset += 4;
    if (magic !== _BaritoneRegion.CACHED_REGION_MAGIC) {
      process.stderr.write(`[nether-pathfinder] bad magic for baritone region ${regionX},${regionZ}
`);
      return;
    }
    const height = dimension === "OVERWORLD" /* OVERWORLD */ ? 384 : 256;
    const dataLength = 2 * 16 * 16 * height / 8;
    for (let x = 0; x < 32; x++) {
      for (let z = 0; z < 32; z++) {
        const present = buf.readUInt8(offset);
        offset += 1;
        if (present === 1) {
          const data = buf.subarray(offset, offset + dataLength);
          if (data.length !== dataLength) {
            throw new RangeError("unexpected end of region file");
          }
          offset += dataLength;
          sink(x + 32 * regionX, z + 32 * regionZ, _BaritoneRegion.parseChunk(height, data));
        }
      }
    }
  }
  static positionIndex(x, y, z) {
    return x << 1 | z << 5 | y << 9;
  }
  /**
   * The two bits at bit index i, as {@code BitSet.toByteArray()} lays them out: bit n is in byte
   * n / 8 at position n % 8, the lowest bit first. The native reader took a byte's bits from the
   * top down, which mirrored every aligned run of four blocks along x.
   */
  static get2Bits(i, data) {
    return data[i >> 3] >> (i & 7) & 3;
  }
  static parseChunk(height, data) {
    const chunk = new Chunk();
    for (let y = 0; y < height; y++) {
      for (let z = 0; z < 16; z++) {
        for (let x = 0; x < 16; x++) {
          if (_BaritoneRegion.get2Bits(_BaritoneRegion.positionIndex(x, y, z), data) !== 0) {
            chunk.setBlock(x, y, z, true);
          }
        }
      }
    }
    return chunk;
  }
};

// src/process/elytra/seed.ts
function seedToBigInt(seed) {
  if (typeof seed === "bigint") {
    return BigInt.asIntN(64, seed);
  }
  if (!Number.isSafeInteger(seed)) {
    throw new RangeError(`Seed ${String(seed)} is outside the safe integer range; pass a bigint`);
  }
  return BigInt(seed);
}

// src/process/elytra/pathfinder/JavaRandom.ts
var JavaRandom = class {
  seed;
  constructor(seed) {
    this.seed = BigInt.asUintN(48, seedToBigInt(seed) ^ 0x5deece66dn);
  }
  next(bits) {
    this.seed = BigInt.asUintN(48, this.seed * 0x5deece66dn + 0xbn);
    return Number(this.seed >> BigInt(48 - bits));
  }
  nextInt(bound) {
    if (bound <= 0) {
      throw new RangeError("bound must be positive");
    }
    if ((bound & -bound) === bound) {
      return Number(BigInt(bound) * BigInt(this.next(31)) >> 31n);
    }
    let bits;
    let val;
    do {
      bits = this.next(31);
      val = bits % bound;
    } while ((bits - val + (bound - 1) | 0) < 0);
    return val;
  }
  nextDouble() {
    return (this.next(26) * 134217728 + this.next(27)) / 9007199254740992;
  }
};

// src/process/elytra/pathfinder/NoiseGeneratorImproved.ts
var NoiseGeneratorImproved = class _NoiseGeneratorImproved {
  static GRAD_X = [1, -1, 1, -1, 1, -1, 1, -1, 0, 0, 0, 0, 1, 0, -1, 0];
  static GRAD_Y = [1, 1, -1, -1, 0, 0, 0, 0, 1, -1, 1, -1, 1, -1, 1, -1];
  static GRAD_Z = [0, 0, 0, 0, 1, 1, -1, -1, 1, 1, -1, -1, 0, 1, 0, -1];
  permutations = new Uint8Array(512);
  xCoord;
  yCoord;
  zCoord;
  constructor(random) {
    this.xCoord = random.nextDouble() * 256;
    this.yCoord = random.nextDouble() * 256;
    this.zCoord = random.nextDouble() * 256;
    for (let i = 0; i < 256; i++) {
      this.permutations[i] = i;
    }
    for (let l = 0; l < 256; ++l) {
      const j = random.nextInt(256 - l) + l;
      const k = this.permutations[l];
      this.permutations[l] = this.permutations[j];
      this.permutations[j] = k;
      this.permutations[l + 256] = this.permutations[l];
    }
  }
  static lerp(a, b, c) {
    return b + a * (c - b);
  }
  static grad(hash, x, y, z) {
    const i = hash & 15;
    return _NoiseGeneratorImproved.GRAD_X[i] * x + _NoiseGeneratorImproved.GRAD_Y[i] * y + _NoiseGeneratorImproved.GRAD_Z[i] * z;
  }
  populateNoiseArray(noiseArray, xOffset, yOffset, zOffset, xSize, ySize, zSize, xScale, yScale, zScale, noiseScale) {
    if (ySize === 1) {
      throw new RangeError("ySize == 1 uses a code path the native library did not keep");
    }
    const p = this.permutations;
    let i = 0;
    const d0 = 1 / noiseScale;
    let k = -1;
    let d1 = 0;
    let d2 = 0;
    let d3 = 0;
    let d4 = 0;
    for (let l2 = 0; l2 < xSize; ++l2) {
      let d5 = xOffset + l2 * xScale + this.xCoord;
      let i3 = Math.trunc(d5);
      if (d5 < i3) {
        --i3;
      }
      const j3 = i3 & 255;
      d5 = d5 - i3;
      const d6 = d5 * d5 * d5 * (d5 * (d5 * 6 - 15) + 10);
      for (let k3 = 0; k3 < zSize; ++k3) {
        let d7 = zOffset + k3 * zScale + this.zCoord;
        let l3 = Math.trunc(d7);
        if (d7 < l3) {
          --l3;
        }
        const i4 = l3 & 255;
        d7 = d7 - l3;
        const d8 = d7 * d7 * d7 * (d7 * (d7 * 6 - 15) + 10);
        for (let j4 = 0; j4 < ySize; ++j4) {
          let d9 = yOffset + j4 * yScale + this.yCoord;
          let k4 = Math.trunc(d9);
          if (d9 < k4) {
            --k4;
          }
          const l4 = k4 & 255;
          d9 = d9 - k4;
          const d10 = d9 * d9 * d9 * (d9 * (d9 * 6 - 15) + 10);
          if (j4 === 0 || l4 !== k) {
            k = l4;
            const l = p[j3] + l4;
            const i1 = p[l] + i4;
            const j1 = p[l + 1] + i4;
            const k1 = p[j3 + 1] + l4;
            const l1 = p[k1] + i4;
            const i2 = p[k1 + 1] + i4;
            d1 = _NoiseGeneratorImproved.lerp(d6, _NoiseGeneratorImproved.grad(p[i1], d5, d9, d7), _NoiseGeneratorImproved.grad(p[l1], d5 - 1, d9, d7));
            d2 = _NoiseGeneratorImproved.lerp(d6, _NoiseGeneratorImproved.grad(p[j1], d5, d9 - 1, d7), _NoiseGeneratorImproved.grad(p[i2], d5 - 1, d9 - 1, d7));
            d3 = _NoiseGeneratorImproved.lerp(d6, _NoiseGeneratorImproved.grad(p[i1 + 1], d5, d9, d7 - 1), _NoiseGeneratorImproved.grad(p[l1 + 1], d5 - 1, d9, d7 - 1));
            d4 = _NoiseGeneratorImproved.lerp(d6, _NoiseGeneratorImproved.grad(p[j1 + 1], d5, d9 - 1, d7 - 1), _NoiseGeneratorImproved.grad(p[i2 + 1], d5 - 1, d9 - 1, d7 - 1));
          }
          const d11 = _NoiseGeneratorImproved.lerp(d10, d1, d2);
          const d12 = _NoiseGeneratorImproved.lerp(d10, d3, d4);
          const d13 = _NoiseGeneratorImproved.lerp(d8, d11, d12);
          noiseArray[i] = noiseArray[i] + d13 * d0;
          i++;
        }
      }
    }
  }
};

// src/process/elytra/pathfinder/NoiseGeneratorOctaves.ts
var NoiseGeneratorOctaves = class _NoiseGeneratorOctaves {
  generators;
  constructor(random, octaves) {
    this.generators = new Array(octaves);
    for (let i = 0; i < octaves; i++) {
      this.generators[i] = new NoiseGeneratorImproved(random);
    }
  }
  static lfloor(value) {
    const i = Math.trunc(value);
    return value < i ? i - 1 : i;
  }
  generateNoiseOctaves(xOffset, yOffset, zOffset, xSize, ySize, zSize, xScale, yScale, zScale) {
    const noiseArray = new Float64Array(xSize * ySize * zSize);
    let d3 = 1;
    for (let j = 0; j < this.generators.length; ++j) {
      let d0 = xOffset * d3 * xScale;
      const d1 = yOffset * d3 * yScale;
      let d2 = zOffset * d3 * zScale;
      let k = _NoiseGeneratorOctaves.lfloor(d0);
      let l = _NoiseGeneratorOctaves.lfloor(d2);
      d0 = d0 - k;
      d2 = d2 - l;
      k = k % 16777216;
      l = l % 16777216;
      d0 = d0 + k;
      d2 = d2 + l;
      this.generators[j].populateNoiseArray(noiseArray, d0, d1, d2, xSize, ySize, zSize, xScale * d3, yScale * d3, zScale * d3, d3);
      d3 /= 2;
    }
    return noiseArray;
  }
};

// src/process/elytra/pathfinder/ChunkGeneratorHell.ts
var ChunkGeneratorHell = class _ChunkGeneratorHell {
  constructor(lperlinNoise1, lperlinNoise2, perlinNoise1) {
    this.lperlinNoise1 = lperlinNoise1;
    this.lperlinNoise2 = lperlinNoise2;
    this.perlinNoise1 = perlinNoise1;
  }
  lperlinNoise1;
  lperlinNoise2;
  perlinNoise1;
  static fromSeed(seed) {
    const rand = new JavaRandom(seed);
    const a = new NoiseGeneratorOctaves(rand, 16);
    const b = new NoiseGeneratorOctaves(rand, 16);
    const c = new NoiseGeneratorOctaves(rand, 8);
    return new _ChunkGeneratorHell(a, b, c);
  }
  generateChunk(x, z, chunk) {
    if (chunk !== void 0) {
      this.prepareHeights(x, z, chunk);
      return;
    }
    const made = new Chunk();
    this.prepareHeights(x, z, made);
    return made;
  }
  static X_SIZE = 5;
  static Y_SIZE = 17;
  static Z_SIZE = 5;
  getHeights(xOffset, yOffset, zOffset) {
    const buffer = new Float64Array(_ChunkGeneratorHell.X_SIZE * _ChunkGeneratorHell.Y_SIZE * _ChunkGeneratorHell.Z_SIZE);
    const ar = this.lperlinNoise1.generateNoiseOctaves(xOffset, yOffset, zOffset, _ChunkGeneratorHell.X_SIZE, _ChunkGeneratorHell.Y_SIZE, _ChunkGeneratorHell.Z_SIZE, 684.412, 2053.236, 684.412);
    const br = this.lperlinNoise2.generateNoiseOctaves(xOffset, yOffset, zOffset, _ChunkGeneratorHell.X_SIZE, _ChunkGeneratorHell.Y_SIZE, _ChunkGeneratorHell.Z_SIZE, 684.412, 2053.236, 684.412);
    const pnr = this.perlinNoise1.generateNoiseOctaves(xOffset, yOffset, zOffset, _ChunkGeneratorHell.X_SIZE, _ChunkGeneratorHell.Y_SIZE, _ChunkGeneratorHell.Z_SIZE, 8.555150000000001, 34.2206, 8.555150000000001);
    let i = 0;
    const adouble = new Float64Array(_ChunkGeneratorHell.Y_SIZE);
    for (let j = 0; j < _ChunkGeneratorHell.Y_SIZE; ++j) {
      adouble[j] = Math.cos(j * Math.PI * 6 / _ChunkGeneratorHell.Y_SIZE) * 2;
      let d2 = j;
      if (j > _ChunkGeneratorHell.Y_SIZE / 2) {
        d2 = _ChunkGeneratorHell.Y_SIZE - 1 - j;
      }
      if (d2 < 4) {
        d2 = 4 - d2;
        adouble[j] = adouble[j] - d2 * d2 * d2 * 10;
      }
    }
    for (let l = 0; l < _ChunkGeneratorHell.X_SIZE; ++l) {
      for (let i1 = 0; i1 < _ChunkGeneratorHell.Z_SIZE; ++i1) {
        for (let k = 0; k < _ChunkGeneratorHell.Y_SIZE; ++k) {
          const d4 = adouble[k];
          const d5 = ar[i] / 512;
          const d6 = br[i] / 512;
          const d7 = (pnr[i] / 10 + 1) / 2;
          let d8;
          if (d7 < 0) {
            d8 = d5;
          } else if (d7 > 1) {
            d8 = d6;
          } else {
            d8 = d5 + (d6 - d5) * d7;
          }
          d8 = d8 - d4;
          if (k > _ChunkGeneratorHell.Y_SIZE - 4) {
            const d9 = Math.fround((k - (_ChunkGeneratorHell.Y_SIZE - 4)) / 3);
            d8 = d8 * (1 - d9) + -10 * d9;
          }
          buffer[i] = d8;
          ++i;
        }
      }
    }
    return buffer;
  }
  prepareHeights(x, z, primer) {
    const buffer = this.getHeights(x * 4, 0, z * 4);
    const j = 64 / 2 + 1;
    for (let j1 = 0; j1 < 4; ++j1) {
      for (let k1 = 0; k1 < 4; ++k1) {
        for (let l1 = 0; l1 < 16; ++l1) {
          let d1 = buffer[((j1 + 0) * 5 + k1 + 0) * 17 + l1 + 0];
          let d2 = buffer[((j1 + 0) * 5 + k1 + 1) * 17 + l1 + 0];
          let d3 = buffer[((j1 + 1) * 5 + k1 + 0) * 17 + l1 + 0];
          let d4 = buffer[((j1 + 1) * 5 + k1 + 1) * 17 + l1 + 0];
          const d5 = (buffer[((j1 + 0) * 5 + k1 + 0) * 17 + l1 + 1] - d1) * 0.125;
          const d6 = (buffer[((j1 + 0) * 5 + k1 + 1) * 17 + l1 + 1] - d2) * 0.125;
          const d7 = (buffer[((j1 + 1) * 5 + k1 + 0) * 17 + l1 + 1] - d3) * 0.125;
          const d8 = (buffer[((j1 + 1) * 5 + k1 + 1) * 17 + l1 + 1] - d4) * 0.125;
          for (let i2 = 0; i2 < 8; ++i2) {
            let d10 = d1;
            let d11 = d2;
            const d12 = (d3 - d1) * 0.25;
            const d13 = (d4 - d2) * 0.25;
            for (let j2 = 0; j2 < 4; ++j2) {
              let d15 = d10;
              const d16 = (d11 - d10) * 0.25;
              for (let k2 = 0; k2 < 4; ++k2) {
                let solid = false;
                if (l1 * 8 + i2 < j) {
                  solid = true;
                }
                if (d15 > 0) {
                  solid = true;
                }
                if (solid) {
                  primer.setBlock(j2 + j1 * 4, i2 + l1 * 8, k2 + k1 * 4, true);
                }
                d15 += d16;
              }
              d10 += d12;
              d11 += d13;
            }
            d1 += d5;
            d2 += d6;
            d3 += d7;
            d4 += d8;
          }
        }
      }
    }
  }
};

// src/process/elytra/pathfinder/BinaryHeapOpenSet.ts
var BinaryHeapOpenSet = class _BinaryHeapOpenSet {
  static INITIAL_CAPACITY = 1024;
  array = new Array(_BinaryHeapOpenSet.INITIAL_CAPACITY).fill(null);
  size = 0;
  getSize() {
    return this.size;
  }
  isEmpty() {
    return this.size === 0;
  }
  insert(value) {
    if (this.size >= this.array.length - 1) {
      const old = this.array;
      this.array = new Array(old.length << 1).fill(null);
      for (let i = 0; i < old.length; i++) {
        this.array[i] = old[i] ?? null;
      }
    }
    this.size++;
    value.heapPosition = this.size;
    this.array[this.size] = value;
    this.update(value);
  }
  update(val) {
    let index = val.heapPosition;
    const cost = val.combinedCost;
    while (index > 1) {
      const parentIndex = index >>> 1;
      const parentNode = this.array[parentIndex];
      if (parentNode.combinedCost <= cost) {
        break;
      }
      this.array[index] = parentNode;
      this.array[parentIndex] = val;
      val.heapPosition = parentIndex;
      parentNode.heapPosition = index;
      index = parentIndex;
    }
  }
  removeLowest() {
    if (this.size === 0) {
      throw new Error("empty");
    }
    const result = this.array[1];
    const val = this.array[this.size];
    this.array[1] = val;
    val.heapPosition = 1;
    this.array[this.size] = null;
    this.size--;
    result.heapPosition = -1;
    if (this.size < 2) {
      return result;
    }
    let index = 1;
    let smallerChild = 2;
    const cost = val.combinedCost;
    do {
      let smallerChildNode = this.array[smallerChild];
      let smallerChildCost = smallerChildNode.combinedCost;
      if (smallerChild < this.size) {
        const rightChildNode = this.array[smallerChild + 1];
        const rightChildCost = rightChildNode.combinedCost;
        if (smallerChildCost > rightChildCost) {
          smallerChild++;
          smallerChildCost = rightChildCost;
          smallerChildNode = rightChildNode;
        }
      }
      if (cost <= smallerChildCost) {
        break;
      }
      this.array[index] = smallerChildNode;
      this.array[smallerChild] = val;
      val.heapPosition = smallerChild;
      smallerChildNode.heapPosition = index;
      index = smallerChild;
    } while ((smallerChild <<= 1) <= this.size);
    return result;
  }
};

// src/process/elytra/pathfinder/NodePos.ts
var NodePos = class _NodePos {
  size;
  /** absolute position divided by the width */
  x;
  y;
  z;
  /** The cube of the given size that holds the block at (x, y, z). */
  constructor(size, x, y, z) {
    this.size = size;
    const shift = size.shift();
    this.x = x >> shift;
    this.y = y >> shift;
    this.z = z >> shift;
  }
  /** The absolute coordinates of the cube's lowest corner. */
  minX() {
    return this.x << this.size.shift();
  }
  minY() {
    return this.y << this.size.shift();
  }
  minZ() {
    return this.z << this.size.shift();
  }
  /** The block at the cube's centre, which is what a path is made of. */
  absolutePosCenter() {
    const half = this.size.width() / 2;
    return new BlockPos(this.minX() + half, this.minY() + half, this.minZ() + half);
  }
  /** The squared distance from the block at the cube's centre to pos, as BlockPos.distSqr has it. */
  centerDistSqr(pos) {
    const half = this.size.width() / 2;
    const dx = this.minX() + half - pos.getX();
    const dy = this.minY() + half - pos.getY();
    const dz = this.minZ() + half - pos.getZ();
    return dx * dx + dy * dy + dz * dz;
  }
  /** String key with the same equality as Java equals/hashCode; for JS maps and sets. */
  key() {
    return `${this.size.ordinal()}:${this.x}:${this.y}:${this.z}`;
  }
  equals(o) {
    if (!(o instanceof _NodePos)) {
      return false;
    }
    return o.size === this.size && o.x === this.x && o.y === this.y && o.z === this.z;
  }
  hashCode() {
    let hash = 3241n;
    hash = BigInt.asIntN(64, 6406146n * hash + BigInt(this.size.ordinal()));
    hash = BigInt.asIntN(64, 3457689n * hash + BigInt(this.x));
    hash = BigInt.asIntN(64, 8734625n * hash + BigInt(this.y));
    hash = BigInt.asIntN(64, 2873465n * hash + BigInt(this.z));
    const unsigned = BigInt.asUintN(64, hash);
    return Number(BigInt.asIntN(32, unsigned ^ unsigned >> 32n));
  }
};

// src/process/elytra/pathfinder/PathNode.ts
var PathNode = class _PathNode {
  static COST_INF = 1e6;
  pos;
  estimatedCostToGoal;
  cost = _PathNode.COST_INF;
  combinedCost = 0;
  previous = null;
  heapPosition = -1;
  constructor(pos, goal) {
    this.pos = pos;
    this.estimatedCostToGoal = _PathNode.heuristic(pos, goal);
  }
  isOpen() {
    return this.heapPosition !== -1;
  }
  static heuristic(pos, goal) {
    return Math.sqrt(pos.centerDistSqr(goal)) - pos.size.width() * 4;
  }
};

// src/process/elytra/pathfinder/PathFinder.ts
var PathFinder = class _PathFinder {
  static MIN_DIST_PATH = 5;
  // might want to increase this
  // The native PathFinder.cpp's order rather than Direction.values(), so the search expands
  // neighbours as it always has.
  static ALL_FACES = [Direction.UP, Direction.DOWN, Direction.NORTH, Direction.SOUTH, Direction.EAST, Direction.WEST];
  constructor() {
  }
  static createPath(end, startPos, goal, type) {
    const blocks = [];
    for (let current = end; current !== null; current = current.previous) {
      blocks.push(current.pos.absolutePosCenter());
    }
    blocks.reverse();
    return new Path(type, startPos, goal, blocks);
  }
  static isInBounds(worldHeight, y) {
    return y >= 0 && y < worldHeight;
  }
  static closeToGoal(node, goal) {
    return node.centerDistSqr(goal) <= 16 * 16;
  }
  static inGoal(node, goal) {
    if (!_PathFinder.closeToGoal(node, goal)) return false;
    const x = node.minX();
    const y = node.minY();
    const z = node.minZ();
    const w = node.size.width();
    return goal.getX() >= x && goal.getX() <= x + w && goal.getY() >= y && goal.getY() <= y + w && goal.getZ() >= z && goal.getZ() <= z + w;
  }
  static bestPathSoFar(end, startPos, goal) {
    const distSq = end.pos.centerDistSqr(startPos);
    if (distSq > _PathFinder.MIN_DIST_PATH * _PathFinder.MIN_DIST_PATH) {
      return _PathFinder.createPath(end, startPos, goal, "SEGMENT" /* SEGMENT */);
    }
    return null;
  }
  // ---- neighbour expansion ----
  static forEachSubCube(chunk, fromCaller, x, y, z, face, sz, minSize, callback) {
    const w = sz.width();
    let ax = 0;
    let ay = 0;
    let az = 0;
    let bx = 0;
    let by = 0;
    let bz = 0;
    if (face === Direction.UP) {
      ax = w;
      bz = w;
    } else if (face === Direction.DOWN) {
      y += w;
      ax = w;
      bz = w;
    } else if (face === Direction.NORTH) {
      z += w;
      ax = w;
      by = w;
    } else if (face === Direction.SOUTH) {
      ax = w;
      by = w;
    } else if (face === Direction.EAST) {
      az = w;
      by = w;
    } else {
      x += w;
      az = w;
      by = w;
    }
    _PathFinder.forEachNeighborInCube(chunk, fromCaller, new NodePos(sz, x, y, z), face, sz, false, minSize, callback);
    _PathFinder.forEachNeighborInCube(chunk, fromCaller, new NodePos(sz, x + ax, y + ay, z + az), face, sz, false, minSize, callback);
    _PathFinder.forEachNeighborInCube(chunk, fromCaller, new NodePos(sz, x + bx, y + by, z + bz), face, sz, false, minSize, callback);
    _PathFinder.forEachNeighborInCube(chunk, fromCaller, new NodePos(sz, x + ax + bx, y + ay + by, z + az + bz), face, sz, false, minSize, callback);
  }
  static forEachNeighborInCube(chunk, fromCaller, neighborNode, face, size, sizeChange, minSize, callback) {
    if (sizeChange) {
      callback.accept(neighborNode, chunk, fromCaller);
      return;
    }
    const x = neighborNode.minX();
    const y = neighborNode.minY();
    const z = neighborNode.minZ();
    if (chunk.isEmpty(size, x & 15, y, z & 15)) {
      callback.accept(neighborNode, chunk, fromCaller);
      return;
    }
    if (size !== Size.X1) {
      const nextSize = size.smaller();
      if (nextSize.ordinal() < minSize.ordinal()) return;
      _PathFinder.forEachSubCube(chunk, fromCaller, x, y, z, face, nextSize, minSize, callback);
    }
  }
  /** Grows the neighbour to the largest empty cube it is in, then iterates what is on the face. */
  static growThenIterate(chunk, fromCaller, pos, face, minSize, callback) {
    const originalSize = pos.size;
    const x = pos.minX();
    const y = pos.minY();
    const z = pos.minZ();
    let s = originalSize;
    while (true) {
      if (s === Size.X16 || !chunk.isEmpty(s.larger(), x & 15, y, z & 15)) {
        _PathFinder.forEachNeighborInCube(chunk, fromCaller, new NodePos(s, x, y, z), face, s, originalSize !== s, minSize, callback);
        return;
      }
      s = s.larger();
    }
  }
  // ---- the search ----
  /**
   * One segment of a path from start towards goal. Returns a FINISHED path if it reached the
   * goal, a SEGMENT if it ran out of time but got somewhere, and null if it got nowhere or was
   * cancelled.
   */
  static findPathSegment(ctx, start, goal, x4Min, timeoutMs, airIfFake, fakeChunkCost) {
    const fakeChunkMode = airIfFake ? "AIR" /* AIR */ : "GENERATE" /* GENERATE */;
    const minSize = x4Min ? Size.X4 : Size.X2;
    const goalCenter = goal.absolutePosCenter();
    const startCenter = start.absolutePosCenter();
    const s = new Search(goalCenter, startCenter, fakeChunkCost);
    const doneFull = /* @__PURE__ */ new Set();
    const startNode = getNodeAtPosition(s.map, start, new BlockPos(goal.minX(), goal.minY(), goal.minZ()));
    ctx.tryLoadRegion(start.minX() >> 4, start.minZ() >> 4);
    let lastRegion = NetherPathfinder.key(start.minX() >> 9, start.minZ() >> 9);
    startNode.cost = 0;
    startNode.combinedCost = startNode.estimatedCostToGoal;
    s.openSet.insert(startNode);
    ctx.getRealChunkFromCacheOrFakeChunkMaybeGen(start.minX() >> 4, start.minZ() >> 4, fakeChunkMode);
    s.bestSoFar = startNode;
    s.bestHeuristicSoFar = startNode.estimatedCostToGoal;
    const startTime = Date.now();
    const primaryTimeoutTime = startTime + 500;
    const timeout = timeoutMs !== 0 ? timeoutMs : 3e4;
    const failureTimeout = startTime + timeout;
    let timeDoingIO = 0;
    let numNodes = 0;
    let fakeChunkVisits = 0;
    while (!s.openSet.isEmpty()) {
      if ((numNodes & 63) === 0) {
        const now = Date.now() - timeDoingIO;
        if (now >= failureTimeout || !s.failing && now >= primaryTimeoutTime) {
          break;
        } else if (ctx.isCancelled()) {
          return null;
        }
      }
      numNodes++;
      const currentNode = s.openSet.removeLowest();
      s.currentNode = currentNode;
      if (_PathFinder.inGoal(currentNode.pos, goalCenter)) {
        return _PathFinder.createPath(currentNode, startCenter, goalCenter, "FINISHED" /* FINISHED */);
      }
      const pos = currentNode.pos;
      const size = pos.size;
      const x = pos.minX();
      const y = pos.minY();
      const z = pos.minZ();
      const w = size.width();
      const cx = x >> 4;
      const cz = z >> 4;
      const currentChunk = ctx.getChunkOrAir(cx, cz);
      if (!currentChunk.fromCaller) {
        fakeChunkVisits++;
      } else {
        fakeChunkVisits = 0;
      }
      if (fakeChunkVisits >= 100 && airIfFake) {
        return _PathFinder.bestPathSoFar(s.bestSoFar, startCenter, goalCenter);
      }
      if (!airIfFake) {
        const key = NetherPathfinder.key(cx, cz);
        if (!doneFull.has(key)) {
          doneFull.add(key);
          _PathFinder.generateMissingNeighbours(ctx, cx, cz);
        }
      }
      for (const face of _PathFinder.ALL_FACES) {
        const nx = x + face.getStepX() * w;
        const ny = y + face.getStepY() * w;
        const nz = z + face.getStepZ() * w;
        if (face === Direction.UP || face === Direction.DOWN) {
          if (!_PathFinder.isInBounds(ctx.maxHeight, ny)) continue;
        }
        const neighborCx = nx >> 4;
        const neighborCz = nz >> 4;
        const region = NetherPathfinder.key(neighborCx >> 5, neighborCz >> 5);
        if (region !== lastRegion) {
          timeDoingIO += ctx.tryLoadRegion(neighborCx, neighborCz);
          lastRegion = region;
        }
        const entry = neighborCx === cx && neighborCz === cz ? currentChunk : ctx.getChunkOrAir(neighborCx, neighborCz);
        _PathFinder.growThenIterate(entry.chunk, entry.fromCaller, new NodePos(size, nx, ny, nz), face, minSize, s);
      }
    }
    return _PathFinder.bestPathSoFar(s.bestSoFar, startCenter, goalCenter);
  }
  static NEIGHBOUR_OFFSETS = [0, -1, 0, 1, 1, 0, -1, 0];
  // north, south, east, west
  /**
   * Generates those of the four chunks around (cx, cz) that the table does not have yet, all at
   * once: the first on this thread and the others on the common pool, as the native library did
   * on its worker threads. A chunk the table has costs one probe. The native library handed all
   * four to its threads whether they existed or not, and its threads were idle workers of its own;
   * a task on the common pool costs more than the probe, and a search over terrain that is all
   * there, which is what a flight over loaded chunks runs, would pay it for every chunk it enters.
   */
  static generateMissingNeighbours(ctx, cx, cz) {
    let missing = null;
    for (let i = 0; i < _PathFinder.NEIGHBOUR_OFFSETS.length; i += 2) {
      const nx = cx + _PathFinder.NEIGHBOUR_OFFSETS[i];
      const nz = cz + _PathFinder.NEIGHBOUR_OFFSETS[i + 1];
      if (ctx.hasChunk(nx, nz)) {
        continue;
      }
      if (missing === null) {
        missing = [];
      }
      missing.push([nx, nz]);
    }
    if (missing !== null) {
      for (const [nx, nz] of missing) {
        ctx.getOrGenChunk(nx, nz);
      }
    }
  }
  /** Segment after segment until the goal, generating terrain. What the native main.cpp ran. */
  static findPathFull(ctx, start, goal, fakeChunkCost) {
    if (!_PathFinder.isInBounds(ctx.maxHeight, start.absolutePosCenter().getY())) {
      throw new RangeError("start is out of bounds");
    }
    const segments = [];
    while (true) {
      let lastPathEnd;
      if (segments.length > 0) {
        const lastEnd = segments[segments.length - 1].getEndPos();
        lastPathEnd = new NodePos(Size.X2, lastEnd.getX(), lastEnd.getY(), lastEnd.getZ());
      } else {
        lastPathEnd = start;
      }
      const path = _PathFinder.findPathSegment(ctx, lastPathEnd, goal, true, 0, false, fakeChunkCost);
      if (path === null) {
        if (ctx.clearCancelled()) {
          return null;
        }
        break;
      }
      const end = path.getEndPos();
      ctx.cullFarChunks(end.getX() >> 4, end.getZ() >> 4, 200);
      segments.push(path);
      if (path.type === "FINISHED" /* FINISHED */) break;
    }
    if (segments.length === 0) {
      return null;
    }
    const blocks = [];
    for (const segment of segments) {
      for (const block of segment.blocks) {
        blocks.push(block);
      }
    }
    const first = segments[0];
    return new Path(segments[segments.length - 1].type, first.start, first.goal, blocks);
  }
  /** The nearest cube of the given size around block (x, y, z) that is all air, searching outwards. */
  static findAir(ctx, size, x, y, z, airIfFake) {
    if (!_PathFinder.isInBounds(ctx.maxHeight, y)) {
      throw new RangeError(`position is out of bounds: ${x}, ${y}, ${z}`);
    }
    const start = new NodePos(size, x, y, z);
    const queue = [];
    const visited = /* @__PURE__ */ new Set();
    queue.push(start);
    visited.add(start.key());
    const w = size.width();
    let head = 0;
    while (head < queue.length) {
      const node = queue[head++];
      const nx = node.minX();
      const ny = node.minY();
      const nz = node.minZ();
      if (_PathFinder.isInBounds(ctx.maxHeight, ny)) {
        const chunk = airIfFake ? ctx.getChunkOrAir(nx >> 4, nz >> 4).chunk : ctx.getOrGenChunk(nx >> 4, nz >> 4);
        if (chunk.isEmpty(size, nx & 15, ny, nz & 15)) {
          return node;
        }
        _PathFinder.push(queue, visited, new NodePos(size, nx - w, ny, nz));
        _PathFinder.push(queue, visited, new NodePos(size, nx + w, ny, nz));
        _PathFinder.push(queue, visited, new NodePos(size, nx, ny, nz - w));
        _PathFinder.push(queue, visited, new NodePos(size, nx, ny, nz + w));
        _PathFinder.push(queue, visited, new NodePos(size, nx, ny + w, nz));
        _PathFinder.push(queue, visited, new NodePos(size, nx, ny - w, nz));
      }
    }
    throw new Error(`no air anywhere around ${x}, ${y}, ${z}`);
  }
  static push(queue, visited, pos) {
    const key = pos.key();
    if (!visited.has(key)) {
      visited.add(key);
      queue.push(pos);
    }
  }
};
var MIN_IMPROVEMENT = 0.01;
function getNodeAtPosition(map, pos, goal) {
  const key = pos.key();
  let node = map.get(key);
  if (node === void 0) {
    node = new PathNode(pos, goal);
    map.set(key, node);
  }
  return node;
}
var Path = class {
  constructor(type, start, goal, blocks) {
    this.type = type;
    this.start = start;
    this.goal = goal;
    this.blocks = blocks;
  }
  type;
  start;
  goal;
  blocks;
  getEndPos() {
    return this.blocks.length !== 0 ? this.blocks[this.blocks.length - 1] : this.start;
  }
};
var Search = class {
  map = /* @__PURE__ */ new Map();
  openSet = new BinaryHeapOpenSet();
  goalCenter;
  startCenter;
  fakeChunkCost;
  currentNode;
  bestSoFar = null;
  bestHeuristicSoFar = 0;
  failing = true;
  constructor(goalCenter, startCenter, fakeChunkCost) {
    this.goalCenter = goalCenter;
    this.startCenter = startCenter;
    this.fakeChunkCost = fakeChunkCost;
  }
  accept(neighborPos, chunk, fromCaller) {
    const neighborNode = getNodeAtPosition(this.map, neighborPos, this.goalCenter);
    const cost = fromCaller ? 1 : this.fakeChunkCost;
    const tentativeCost = this.currentNode.cost + cost;
    if (neighborNode.cost - tentativeCost > MIN_IMPROVEMENT) {
      neighborNode.previous = this.currentNode;
      neighborNode.cost = tentativeCost;
      neighborNode.combinedCost = tentativeCost + neighborNode.estimatedCostToGoal;
      if (neighborNode.isOpen()) {
        this.openSet.update(neighborNode);
      } else {
        this.openSet.insert(neighborNode);
      }
      const heuristic = neighborNode.combinedCost;
      if (this.bestHeuristicSoFar - heuristic > MIN_IMPROVEMENT) {
        this.bestHeuristicSoFar = heuristic;
        this.bestSoFar = neighborNode;
        if (this.failing && neighborPos.centerDistSqr(this.startCenter) > PathFinder.MIN_DIST_PATH * PathFinder.MIN_DIST_PATH) {
          this.failing = false;
        }
      }
    }
  }
};

// src/process/elytra/pathfinder/PathSegment.ts
var PathSegment = class {
  constructor(finished, blocks) {
    this.finished = finished;
    this.blocks = blocks;
  }
  finished;
  blocks;
};

// src/process/elytra/pathfinder/Raytracer.ts
import { Vec3 } from "vec3";
var Raytracer = class _Raytracer {
  static MISS = 0;
  static FINISHED = 1;
  static HIT = 2;
  static PLANE_YZ = 0;
  static PLANE_XZ = 1;
  static PLANE_XY = 2;
  constructor() {
  }
  static reflect(x, target) {
    return target - (x - target);
  }
  static max(x, y) {
    if (Number.isNaN(y)) {
      return x;
    }
    return x > y ? x : y;
  }
  static min(x, y) {
    if (Number.isNaN(y)) {
      return x;
    }
    return x < y ? x : y;
  }
  static exitPlane(tx1, ty1, tz1) {
    if (tx1 < ty1) {
      if (tx1 < tz1) return _Raytracer.PLANE_YZ;
    } else {
      if (ty1 < tz1) return _Raytracer.PLANE_XZ;
    }
    return _Raytracer.PLANE_XY;
  }
  static firstNode(tx0, ty0, tz0, txm, tym, tzm) {
    let answer = 0;
    if (tx0 > ty0) {
      if (tx0 > tz0) {
        if (tym < tx0) answer |= 2;
        if (tzm < tx0) answer |= 1;
        return answer;
      }
    } else {
      if (ty0 > tz0) {
        if (txm < ty0) answer |= 4;
        if (tzm < ty0) answer |= 1;
        return answer;
      }
    }
    if (txm < tz0) answer |= 4;
    if (tym < tz0) answer |= 2;
    return answer;
  }
  static newNode(txm, x, tym, y, tzm, z) {
    let out = z;
    if (txm < tym) {
      out = txm < tzm ? x : out;
    } else {
      out = tym < tzm ? y : out;
    }
    return out;
  }
  static m(origin, nodeMin, nodeMax, t0, t1) {
    if (t0 === Number.POSITIVE_INFINITY || t1 === Number.POSITIVE_INFINITY) {
      const center = Math.trunc((nodeMin + nodeMax) / 2);
      return origin < center ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
    }
    return 0.5 * (t0 + t1);
  }
  /** Bytes of a child of a node at each level: x16 (4) has x8 children of 64 bytes, and so on. x2's children are bits. */
  static CHILD_BYTES = [0, 0, 1, 8, 64];
  static emptyNode(section, filled, off, level) {
    switch (level) {
      case 4:
        return filled === 0;
      case 3:
        return (filled & 1 << (off >>> 6)) === 0;
      // the x8 at byte offset off is x8 number off / 64
      case 2:
        return section[(off >>> 3) * 2] === 0 && section[(off >>> 3) * 2 + 1] === 0;
      default:
        return Chunk.byteAt(section, off) === 0;
    }
  }
  /**
   * Walks the ray through one node. level 4 is an x16 (the whole section), 0 a block; a node is
   * the section plus a byte offset, and at level 0 {@code bit} says which bit of the byte. {@code
   * filled} is the section's summary of which of its x8 cubes hold a block, see {@link Chunk.filled}.
   * Returns NaN for a miss, positive infinity when the ray ended inside without hitting, and
   * otherwise the length along the ray at which it hit.
   */
  static procSubtree(a, ox, oy, oz, targetLen, tx0, ty0, tz0, tx1, ty1, tz1, level, nx, ny, nz, section, filled, off, bit) {
    if (tx1 < 0 || ty1 < 0 || tz1 < 0) {
      return Number.NaN;
    }
    if (tx0 >= targetLen || ty0 >= targetLen || tz0 >= targetLen) {
      return Number.POSITIVE_INFINITY;
    }
    if (level === 0) {
      if ((Chunk.byteAt(section, off) >> bit & 1) === 0) {
        return Number.NaN;
      }
      if (tx0 > ty0 && tx0 > tz0) {
        return tx0;
      } else if (ty0 > tz0) {
        return ty0;
      } else {
        return tz0;
      }
    }
    if (section === null || _Raytracer.emptyNode(section, filled, off, level)) {
      return Number.NaN;
    }
    const w = 1 << level;
    const txm = _Raytracer.m(ox, nx, nx + w, tx0, tx1);
    const tym = _Raytracer.m(oy, ny, ny + w, ty0, ty1);
    const tzm = _Raytracer.m(oz, nz, nz + w, tz0, tz1);
    const half = w >> 1;
    const childLevel = level - 1;
    const childBytes = _Raytracer.CHILD_BYTES[level];
    let currNode = _Raytracer.firstNode(tx0, ty0, tz0, txm, tym, tzm);
    do {
      const i = currNode ^ a;
      const cx = nx + ((i & 4) !== 0 ? half : 0);
      const cy = ny + ((i & 2) !== 0 ? half : 0);
      const cz = nz + ((i & 1) !== 0 ? half : 0);
      const childOff = level === 1 ? off : off + i * childBytes;
      let r;
      switch (currNode) {
        case 0:
          r = _Raytracer.procSubtree(a, ox, oy, oz, targetLen, tx0, ty0, tz0, txm, tym, tzm, childLevel, cx, cy, cz, section, filled, childOff, i);
          if (!Number.isNaN(r)) return r;
          currNode = _Raytracer.newNode(txm, 4, tym, 2, tzm, 1);
          break;
        case 1:
          r = _Raytracer.procSubtree(a, ox, oy, oz, targetLen, tx0, ty0, tzm, txm, tym, tz1, childLevel, cx, cy, cz, section, filled, childOff, i);
          if (!Number.isNaN(r)) return r;
          currNode = _Raytracer.newNode(txm, 5, tym, 3, tz1, 8);
          break;
        case 2:
          r = _Raytracer.procSubtree(a, ox, oy, oz, targetLen, tx0, tym, tz0, txm, ty1, tzm, childLevel, cx, cy, cz, section, filled, childOff, i);
          if (!Number.isNaN(r)) return r;
          currNode = _Raytracer.newNode(txm, 6, ty1, 8, tzm, 3);
          break;
        case 3:
          r = _Raytracer.procSubtree(a, ox, oy, oz, targetLen, tx0, tym, tzm, txm, ty1, tz1, childLevel, cx, cy, cz, section, filled, childOff, i);
          if (!Number.isNaN(r)) return r;
          currNode = _Raytracer.newNode(txm, 7, ty1, 8, tz1, 8);
          break;
        case 4:
          r = _Raytracer.procSubtree(a, ox, oy, oz, targetLen, txm, ty0, tz0, tx1, tym, tzm, childLevel, cx, cy, cz, section, filled, childOff, i);
          if (!Number.isNaN(r)) return r;
          currNode = _Raytracer.newNode(tx1, 8, tym, 6, tzm, 5);
          break;
        case 5:
          r = _Raytracer.procSubtree(a, ox, oy, oz, targetLen, txm, ty0, tzm, tx1, tym, tz1, childLevel, cx, cy, cz, section, filled, childOff, i);
          if (!Number.isNaN(r)) return r;
          currNode = _Raytracer.newNode(tx1, 8, tym, 7, tz1, 8);
          break;
        case 6:
          r = _Raytracer.procSubtree(a, ox, oy, oz, targetLen, txm, tym, tz0, tx1, ty1, tzm, childLevel, cx, cy, cz, section, filled, childOff, i);
          if (!Number.isNaN(r)) return r;
          currNode = _Raytracer.newNode(tx1, 8, ty1, 8, tzm, 7);
          break;
        default:
          r = _Raytracer.procSubtree(a, ox, oy, oz, targetLen, txm, tym, tzm, tx1, ty1, tz1, childLevel, cx, cy, cz, section, filled, childOff, i);
          if (!Number.isNaN(r)) return r;
          return Number.NaN;
      }
    } while (currNode < 8);
    return Number.NaN;
  }
  /** One x16 node. The ray is already reflected. */
  static raytrace16(a, rox, roy, roz, rdx, rdy, rdz, targetLen, nx, ny, nz, section, filled, step) {
    const divx = 1 / rdx;
    const divy = 1 / rdy;
    const divz = 1 / rdz;
    const tx0 = (nx - rox) * divx;
    const tx1 = (nx + 16 - rox) * divx;
    const ty0 = (ny - roy) * divy;
    const ty1 = (ny + 16 - roy) * divy;
    const tz0 = (nz - roz) * divz;
    const tz1 = (nz + 16 - roz) * divz;
    const tmin = _Raytracer.max(_Raytracer.max(tx0, ty0), tz0);
    const tmax = _Raytracer.min(_Raytracer.min(tx1, ty1), tz1);
    if (tmin <= tmax) {
      const r = _Raytracer.procSubtree(a, rox, roy, roz, targetLen, tx0, ty0, tz0, tx1, ty1, tz1, 4, nx, ny, nz, section, filled, 0, 0);
      if (r === Number.POSITIVE_INFINITY) {
        return _Raytracer.FINISHED;
      }
      if (!Number.isNaN(r)) {
        step.hitLen = r;
        return _Raytracer.HIT;
      }
      step.exitPlane = _Raytracer.exitPlane(tx1, ty1, tz1);
      return _Raytracer.MISS;
    }
    if (tmin >= targetLen) {
      return _Raytracer.FINISHED;
    }
    step.exitPlane = _Raytracer.exitPlane(tx1, ty1, tz1);
    return _Raytracer.MISS;
  }
  /**
   * Traces the segment from (fx, fy, fz) to (tx, ty, tz). Returns where it hit a solid block, or
   * null if it reached its end.
   * The two points must be inside 0 <= y < 384, as must be the segment between them. A segment
   * of no length is a point, which is a hit if it is inside a block; a coordinate that is not a
   * finite number is refused.
   */
  static raytrace(ctx, fx, fy, fz, tx, ty, tz, fakeChunkMode) {
    const vx = tx - fx;
    const vy = ty - fy;
    const vz = tz - fz;
    const targetLen = Math.sqrt(vx * vx + vy * vy + vz * vz);
    if (!(targetLen < Number.POSITIVE_INFINITY)) {
      throw new RangeError(`ray with a coordinate that is not a finite number: (${fx}, ${fy}, ${fz}) to (${tx}, ${ty}, ${tz})`);
    }
    if (targetLen === 0) {
      const bx = Mth.floor(fx);
      const by = Mth.floor(fy);
      const bz = Mth.floor(fz);
      const chunk = ctx.getRealChunkFromCacheOrFakeChunkMaybeGen(bx >> 4, bz >> 4, fakeChunkMode);
      if (by < 0 || by >= Chunk.HEIGHT || !chunk.isSolid(bx & 15, by, bz & 15)) {
        return null;
      }
      return new Vec3(fx, fy, fz);
    }
    const dx = vx / targetLen;
    const dy = vy / targetLen;
    const dz = vz / targetLen;
    let a = 0;
    if (dx < 0) a |= 4;
    if (dy < 0) a |= 2;
    if (dz < 0) a |= 1;
    let nx = Mth.floor(fx) & ~15;
    let ny = Mth.floor(fy) & ~15;
    let nz = Mth.floor(fz) & ~15;
    const step = new Step();
    while (true) {
      const chunk = ctx.getRealChunkFromCacheOrFakeChunkMaybeGen(nx >> 4, nz >> 4, fakeChunkMode);
      const section = chunk.section(ny);
      let rox = fx;
      let roy = fy;
      let roz = fz;
      let rdx = dx;
      let rdy = dy;
      let rdz = dz;
      if ((a & 4) !== 0) {
        rox = _Raytracer.reflect(fx, nx + 8);
        rdx = -dx;
      }
      if ((a & 2) !== 0) {
        roy = _Raytracer.reflect(fy, ny + 8);
        rdy = -dy;
      }
      if ((a & 1) !== 0) {
        roz = _Raytracer.reflect(fz, nz + 8);
        rdz = -dz;
      }
      const result = _Raytracer.raytrace16(a, rox, roy, roz, rdx, rdy, rdz, targetLen, nx, ny, nz, section, chunk.filled(ny), step);
      if (result === _Raytracer.FINISHED) {
        return null;
      }
      if (result === _Raytracer.HIT) {
        if (step.hitLen < 0) {
          return new Vec3(fx, fy, fz);
        }
        return new Vec3(fx + dx * step.hitLen, fy + dy * step.hitLen, fz + dz * step.hitLen);
      }
      switch (step.exitPlane) {
        case _Raytracer.PLANE_XY:
          nz += (a & 1) !== 0 ? -16 : 16;
          break;
        case _Raytracer.PLANE_XZ:
          ny += (a & 2) !== 0 ? -16 : 16;
          break;
        default:
          nx += (a & 4) !== 0 ? -16 : 16;
          break;
      }
    }
  }
  static lastVisibleNode(ctx, path, currentNode) {
    if (currentNode === path.length - 1) {
      return currentNode;
    }
    const fromBlock = path[currentNode];
    let lastVisible = currentNode + 1;
    for (let i = lastVisible + 1; i < path.length; i++) {
      const currentBlock = path[i];
      if (fromBlock.equals(currentBlock)) continue;
      if (_Raytracer.raytrace(ctx, fromBlock.getX(), fromBlock.getY(), fromBlock.getZ(), currentBlock.getX(), currentBlock.getY(), currentBlock.getZ(), "GENERATE" /* GENERATE */) !== null) {
        return lastVisible;
      }
      lastVisible = i;
    }
    return lastVisible;
  }
  /** Drops the points of a path that are visible from an earlier one. */
  static refine(ctx, path) {
    const out = [];
    for (let i = 0; i < path.length; i = _Raytracer.lastVisibleNode(ctx, path, i)) {
      out.push(path[i]);
      if (i === path.length - 1) break;
    }
    return out;
  }
};
var Step = class {
  exitPlane = 0;
  hitLen = 0;
};

// src/process/elytra/pathfinder/NetherPathfinder.ts
var CacheMiss = /* @__PURE__ */ ((CacheMiss2) => {
  CacheMiss2["GENERATE"] = "GENERATE";
  CacheMiss2["AIR"] = "AIR";
  CacheMiss2["SOLID"] = "SOLID";
  return CacheMiss2;
})(CacheMiss || {});
var Dimension = /* @__PURE__ */ ((Dimension3) => {
  Dimension3["OVERWORLD"] = "OVERWORLD";
  Dimension3["NETHER"] = "NETHER";
  Dimension3["END"] = "END";
  return Dimension3;
})(Dimension || {});
var Entry = class {
  constructor(fromCaller, chunk, x, z) {
    this.fromCaller = fromCaller;
    this.chunk = chunk;
    this.x = x;
    this.z = z;
  }
  fromCaller;
  chunk;
  x;
  z;
};
var NetherPathfinder = class _NetherPathfinder {
  static CacheMiss = CacheMiss;
  static Dimension = Dimension;
  static AIR_ENTRY = new Entry(false, Chunk.AIR, 0, 0);
  chunks = /* @__PURE__ */ new Map();
  checkedRegions = /* @__PURE__ */ new Set();
  cancelFlag = new Int32Array(new SharedArrayBuffer(4));
  regionLoadedListener = null;
  chunkGeneratedListener = null;
  generator;
  baritoneCache;
  seed;
  dimension;
  maxHeight;
  /**
   * @param seed                      the world seed, for generating terrain where no chunk is known
   * @param baritoneCacheDirCanBeNull Baritone's region directory for the dimension, whose chunks a search loads as it reaches them; or null
   * @param dimension                 the dimension the chunks are from, which decides their height
   * @param maxHeight                 the height the search and rays stay under, 1 to 384
   */
  constructor(seed, baritoneCacheDirCanBeNull, dimension, maxHeight) {
    if (dimension == null) {
      throw new TypeError("dimension");
    }
    if (maxHeight <= 0 || maxHeight > Chunk.HEIGHT) {
      throw new RangeError("Invalid max height (must be between 0 and 384)");
    }
    this.seed = seed;
    this.baritoneCache = baritoneCacheDirCanBeNull;
    this.dimension = dimension;
    this.maxHeight = maxHeight;
    this.generator = ChunkGeneratorHell.fromSeed(seedToBigInt(seed));
  }
  getSeed() {
    return this.seed;
  }
  /**
   * Uses an externally shared cancellation flag (the worker boundary cannot deliver a message
   * while a synchronous search is running). The flag is cleared on the way out of a search,
   * matching the built-in flag's semantics.
   */
  setCancelFlag(flag) {
    if (flag.length < 1) {
      throw new RangeError("cancelFlag must have at least one element");
    }
    this.cancelFlag = flag;
  }
  /** Reports each Baritone cache region read from disk (the worker mirrors these into the main context). */
  setRegionLoadedListener(listener) {
    this.regionLoadedListener = listener;
  }
  /** Reports each terrain chunk generated from the seed (the worker mirrors these into the main context). */
  setChunkGeneratedListener(listener) {
    this.chunkGeneratedListener = listener;
  }
  getDimension() {
    return this.dimension;
  }
  getMaxHeight() {
    return this.maxHeight;
  }
  close() {
    this.cancel();
    this.chunks.clear();
    this.checkedRegions.clear();
  }
  /**
   * The table's key for chunk (x, z). The pair packed into a long would do, but the table hashes a
   * Long to its upper half xor its lower half, x ^ z, which over the chunks around a player takes
   * a few dozen values and turns the table's bins into trees that every lookup then walks; so the
   * packed pair is multiplied by an odd constant, a bijection that spreads every bit of both
   * halves over the upper one. The key is not decoded anywhere: an entry knows its own position.
   */
  static key(x, z) {
    return BigInt.asIntN(64, (BigInt(x) << 32n | BigInt(z) & 0xffffffffn) * 0x9e3779b97f4a7c15n);
  }
  static inBounds(y) {
    return y >= 0 && y < Chunk.HEIGHT;
  }
  // ---- the chunk table ----
  /** Inserts a new, empty chunk from the game at (x, z), replacing any chunk there, and returns it to be filled. */
  allocateAndInsertChunk(x, z) {
    const chunk = new Chunk();
    this.chunks.set(_NetherPathfinder.key(x, z), new Entry(true, chunk, x, z));
    return chunk;
  }
  /** The chunk at (x, z), or the shared all-solid or all-air chunk if there is none. Do not write to the shared ones. */
  getChunkOrDefault(x, z, solid) {
    const e = this.chunks.get(_NetherPathfinder.key(x, z));
    return e !== void 0 ? e.chunk : solid ? Chunk.SOLID : Chunk.AIR;
  }
  /**
   * Inserts a chunk that was generated elsewhere (not given by the game) without replacing an
   * existing caller/cache chunk, matching getOrGenChunk's race handling.
   */
  insertGeneratedChunk(x, z, chunk) {
    const key = _NetherPathfinder.key(x, z);
    if (!this.chunks.has(key)) {
      this.chunks.set(key, new Entry(false, chunk, x, z));
    }
  }
  /** The chunk at (x, z), or null. */
  getChunk(x, z) {
    const e = this.chunks.get(_NetherPathfinder.key(x, z));
    return e !== void 0 ? e.chunk : null;
  }
  hasChunkFromCaller(x, z) {
    const e = this.chunks.get(_NetherPathfinder.key(x, z));
    return e !== void 0 && e.fromCaller;
  }
  /** Whether the table holds chunk (x, z), whichever way it got there. */
  hasChunk(x, z) {
    return this.chunks.has(_NetherPathfinder.key(x, z));
  }
  /**
   * Forgets every chunk more than maxDistanceBlocks (in whole chunks) from (chunkX, chunkZ), and that the Baritone
   * regions they were in have been read, so a search that comes back this way reads those regions again.
   */
  cullFarChunks(chunkX, chunkZ, maxDistanceBlocks) {
    const distChunks = Math.trunc(maxDistanceBlocks / 16);
    const distSq = distChunks * distChunks;
    const culledRegions = /* @__PURE__ */ new Set();
    for (const [key, entry] of this.chunks) {
      const dx = entry.x - chunkX;
      const dz = entry.z - chunkZ;
      if (dx * dx + dz * dz > distSq) {
        culledRegions.add(_NetherPathfinder.key(entry.x >> 5, entry.z >> 5));
        this.chunks.delete(key);
      }
    }
    for (const region of culledRegions) {
      this.checkedRegions.delete(region);
    }
  }
  /** How many chunks the table holds. */
  chunkCount() {
    return this.chunks.size;
  }
  // ---- searching ----
  /**
   * A path from (x1, y1, z1) towards (x2, y2, z2), or null if none was found in time or the
   * search was cancelled. The segment is finished if it reached the goal.
   *
   * @param atLeastX4               do not squeeze through cubes smaller than 4 blocks
   * @param refine                  drop points that are visible from an earlier one
   * @param failTimeoutInMillis     give up after this long with nothing; 0 for 30 seconds
   * @param defaultAirElseGenerate  treat unknown chunks as air, instead of generating them from the seed
   * @param fakeChunkCost           the cost of a step through a chunk that was not given by the game, against 1 for one that was
   */
  pathFind(x1, y1, z1, x2, y2, z2, atLeastX4, refine, failTimeoutInMillis, defaultAirElseGenerate, fakeChunkCost) {
    if (!_NetherPathfinder.inBounds(y1) || !_NetherPathfinder.inBounds(y2)) {
      throw new RangeError("Invalid y1 or y2");
    }
    try {
      const size = atLeastX4 ? Size.X4 : Size.X2;
      const start = PathFinder.findAir(this, size, x1, y1, z1, defaultAirElseGenerate);
      const goal = PathFinder.findAir(this, size, x2, y2, z2, defaultAirElseGenerate);
      const path = PathFinder.findPathSegment(this, start, goal, atLeastX4, failTimeoutInMillis, defaultAirElseGenerate, fakeChunkCost);
      if (path === null) {
        return null;
      }
      return new PathSegment(path.type === "FINISHED" /* FINISHED */, refine ? Raytracer.refine(this, path.blocks) : path.blocks);
    } finally {
      Atomics.store(this.cancelFlag, 0, 0);
    }
  }
  /** Asks a running search to stop. Returns whether it had already been asked. */
  cancel() {
    return Atomics.exchange(this.cancelFlag, 0, 1) !== 0;
  }
  isCancelled() {
    return Atomics.load(this.cancelFlag, 0) !== 0;
  }
  clearCancelled() {
    return Atomics.exchange(this.cancelFlag, 0, 0) !== 0;
  }
  // ---- for the search and the rays ----
  getChunkOrAir(cx, cz) {
    const e = this.chunks.get(_NetherPathfinder.key(cx, cz));
    return e !== void 0 ? e : _NetherPathfinder.AIR_ENTRY;
  }
  getRealChunkOrDefault(cx, cz, solid) {
    const e = this.chunks.get(_NetherPathfinder.key(cx, cz));
    if (e === void 0 || !e.fromCaller) {
      return solid ? Chunk.SOLID : Chunk.AIR;
    }
    return e.chunk;
  }
  /** The chunk at (cx, cz), generated from the seed and inserted if there is none. */
  getOrGenChunk(cx, cz) {
    const key = _NetherPathfinder.key(cx, cz);
    const e = this.chunks.get(key);
    if (e !== void 0) {
      return e.chunk;
    }
    const chunk = this.generator.generateChunk(cx, cz);
    const previous = this.chunks.get(key);
    if (previous !== void 0) {
      return previous.chunk;
    }
    this.chunks.set(key, new Entry(false, chunk, cx, cz));
    this.chunkGeneratedListener?.(cx, cz, chunk);
    return chunk;
  }
  getRealChunkFromCacheOrFakeChunkMaybeGen(cx, cz, fakeChunkMode) {
    if (fakeChunkMode === "GENERATE" /* GENERATE */) {
      return this.getOrGenChunk(cx, cz);
    }
    return this.getRealChunkOrDefault(cx, cz, fakeChunkMode === "SOLID" /* SOLID */);
  }
  /**
   * Loads the Baritone region holding chunk (cx, cz) the first time it is asked about. A chunk
   * that is already in the table wins over the file's. Returns the milliseconds spent on the file.
   */
  tryLoadRegion(cx, cz) {
    if (this.baritoneCache === null) {
      return 0;
    }
    const regionX = cx >> 5;
    const regionZ = cz >> 5;
    const regionKey = _NetherPathfinder.key(regionX, regionZ);
    if (this.checkedRegions.has(regionKey)) {
      return 0;
    }
    this.checkedRegions.add(regionKey);
    const t1 = Date.now();
    const read = BaritoneRegion.load(
      this.baritoneCache,
      regionX,
      regionZ,
      (x, z, chunk) => {
        const k = _NetherPathfinder.key(x, z);
        if (!this.chunks.has(k)) {
          this.chunks.set(k, new Entry(true, chunk, x, z));
        }
      }
    );
    if (read) {
      this.regionLoadedListener?.(regionX, regionZ);
    }
    return read ? Date.now() - t1 : 0;
  }
};

// src/process/elytra/elytraWorker.ts
function createElytraWorkerState(init) {
  const pathfinder = new NetherPathfinder(init.seed, init.cacheDir, init.dimension, init.maxHeight);
  if (init.cancelBuffer !== void 0) {
    pathfinder.setCancelFlag(new Int32Array(init.cancelBuffer));
  }
  const state = {
    pathfinder,
    minY: init.minY,
    post: () => {
    }
  };
  pathfinder.setRegionLoadedListener((regionX, regionZ) => {
    state.post({ type: "regionLoaded", regionX, regionZ });
  });
  pathfinder.setChunkGeneratedListener((chunkX, chunkZ, chunk) => {
    state.post({ type: "chunkGenerated", chunkX, chunkZ, bytes: chunk.toBytes() });
  });
  return state;
}
function handleElytraWorkerMessage(message, state) {
  switch (message.type) {
    case "chunkPacked": {
      const chunk = state.pathfinder.allocateAndInsertChunk(message.chunkX, message.chunkZ);
      chunk.loadBytes(message.bytes);
      return;
    }
    case "blockUpdate": {
      const chunk = state.pathfinder.getChunk(message.chunkX, message.chunkZ);
      if (chunk === null) {
        return;
      }
      chunk.setBlock(message.x & 15, message.y, message.z & 15, message.solid);
      return;
    }
    case "cacheCull": {
      state.pathfinder.cullFarChunks(message.chunkX, message.chunkZ, message.maxDistanceBlocks);
      return;
    }
    case "pathFind": {
      try {
        const segment = state.pathfinder.pathFind(
          message.x1,
          message.y1,
          message.z1,
          message.x2,
          message.y2,
          message.z2,
          message.atLeastX4,
          message.refine,
          message.failTimeoutInMillis,
          message.defaultAirElseGenerate,
          message.fakeChunkCost
        );
        if (segment === null) {
          state.post({ type: "pathFindResult", id: message.id, segment: null });
        } else {
          state.post({
            type: "pathFindResult",
            id: message.id,
            segment: {
              finished: segment.finished,
              blocks: segment.blocks.map((pos) => [pos.x, pos.y, pos.z])
            }
          });
        }
      } catch (error) {
        state.post({
          type: "pathFindResult",
          id: message.id,
          segment: null,
          error: error instanceof Error ? error.message : String(error)
        });
      }
      return;
    }
    default:
      throw new Error(`Unknown elytra worker message: ${String(message.type)}`);
  }
}
var port = parentPort;
if (port !== null) {
  const init = workerData;
  const state = createElytraWorkerState(init);
  state.post = (message) => port.postMessage(message);
  port.on("message", (raw) => {
    handleElytraWorkerMessage(raw, state);
  });
}
export {
  createElytraWorkerState,
  handleElytraWorkerMessage
};
//# sourceMappingURL=elytraWorker.mjs.map