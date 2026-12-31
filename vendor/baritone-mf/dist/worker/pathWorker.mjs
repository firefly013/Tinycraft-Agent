import {
  BitSet,
  BlockState,
  Blocks,
  CachedChunk,
  ChunkPacker,
  Settings,
  applySettingsSnapshot,
  avoidWalkingInto,
  blockByName,
  cacheMessageToChunk,
  createBlockForStateId,
  fluidAmount,
  getBlockDefForName,
  getRegistryBlock,
  isAmethystClusterBlock,
  isAzaleaBlock,
  isBaseFireBlock,
  isBlockNormalCube,
  isBottomSlab,
  isCarpetBlock,
  isCauldronBlockName,
  isCollisionShapeFullBlock,
  isFluidSource,
  isInfestedBlockName,
  isLava,
  isPathfindableLand,
  isShulkerBoxBlock,
  isSkullBlockName,
  isUltraWarm,
  isWater,
  isWaterloggedSolidTop,
  normalizeBlockName,
  possiblyFlowing,
  registry,
  snapshotSettings,
  worldHeight
} from "../chunk-CXX6TP6Y.mjs";
import {
  Direction,
  Mth
} from "../chunk-XJ35T4EN.mjs";
import {
  BlockPos
} from "../chunk-AY6SANSI.mjs";

// src/worker/pathWorker.ts
import { parentPort, workerData } from "worker_threads";

// src/cache/CachedRegion.ts
import { mkdirSync, existsSync, readFileSync, writeFileSync } from "fs";
import { gunzipSync, gzipSync } from "zlib";
import { join } from "path";

// src/cache/CacheFiles.ts
import { copyFileSync, renameSync, unlinkSync } from "fs";
var CacheFiles = class {
  constructor() {
  }
  /**
   * Replaces `target` with a fully written `source` in one step where the file system allows it, so a
   * save that gets cut off (a crash, or the process exiting while a write is still running) leaves the
   * previous file intact instead of a truncated one.
   */
  static moveIntoPlace(source, target) {
    try {
      renameSync(source, target);
    } catch (error) {
      const code = error.code;
      if (code === "EXDEV" || code === "EPERM" || code === "EACCES" || code === "EEXIST") {
        copyFileSync(source, target);
        unlinkSync(source);
        return;
      }
      throw error;
    }
  }
};
function encodeModifiedUTF8(value) {
  const bytes = [];
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c >= 1 && c <= 127) {
      bytes.push(c);
    } else if (c === 0 || c >= 128 && c <= 2047) {
      bytes.push(192 | c >> 6 & 31, 128 | c & 63);
    } else {
      bytes.push(224 | c >> 12 & 15, 128 | c >> 6 & 63, 128 | c & 63);
    }
  }
  return Buffer.from(bytes);
}
function decodeModifiedUTF8(bytes) {
  const units = [];
  let i = 0;
  while (i < bytes.length) {
    const b1 = bytes[i++];
    if ((b1 & 128) === 0) {
      units.push(b1);
    } else if ((b1 & 224) === 192) {
      if (i >= bytes.length) throw new Error("Malformed modified UTF-8 input");
      const b2 = bytes[i++];
      if ((b2 & 192) !== 128) throw new Error("Malformed modified UTF-8 input");
      units.push((b1 & 31) << 6 | b2 & 63);
    } else if ((b1 & 240) === 224) {
      if (i + 1 >= bytes.length) throw new Error("Malformed modified UTF-8 input");
      const b2 = bytes[i++];
      const b3 = bytes[i++];
      if ((b2 & 192) !== 128 || (b3 & 192) !== 128) {
        throw new Error("Malformed modified UTF-8 input");
      }
      units.push((b1 & 15) << 12 | (b2 & 63) << 6 | b3 & 63);
    } else {
      throw new Error("Malformed modified UTF-8 input");
    }
  }
  let result = "";
  for (let start = 0; start < units.length; start += 8192) {
    result += String.fromCharCode(...units.slice(start, start + 8192));
  }
  return result;
}
var ByteWriter = class {
  buffer;
  position = 0;
  constructor(initialCapacity = 1024) {
    this.buffer = Buffer.allocUnsafe(Math.max(16, initialCapacity));
  }
  ensure(extra) {
    const needed = this.position + extra;
    if (needed <= this.buffer.length) return;
    let capacity = this.buffer.length * 2;
    while (capacity < needed) capacity *= 2;
    const next = Buffer.allocUnsafe(capacity);
    this.buffer.copy(next, 0, 0, this.position);
    this.buffer = next;
  }
  writeByte(value) {
    this.ensure(1);
    this.buffer[this.position++] = value & 255;
  }
  /** Java DataOutputStream.writeShort writes the low 16 bits (including 65536 -> 0). */
  writeShort(value) {
    this.ensure(2);
    this.buffer.writeUInt16BE(value & 65535, this.position);
    this.position += 2;
  }
  writeInt(value) {
    this.ensure(4);
    this.buffer.writeInt32BE(value | 0, this.position);
    this.position += 4;
  }
  writeLong(value) {
    this.ensure(8);
    this.buffer.writeBigInt64BE(BigInt.asIntN(64, BigInt(value)), this.position);
    this.position += 8;
  }
  writeUTF(value) {
    const encoded = encodeModifiedUTF8(value);
    if (encoded.length > 65535) {
      throw new RangeError(`encoded string too long: ${encoded.length} bytes`);
    }
    this.writeShort(encoded.length);
    this.writeBytes(encoded);
  }
  writeBytes(bytes) {
    this.ensure(bytes.length);
    this.buffer.set(bytes, this.position);
    this.position += bytes.length;
  }
  writeZeros(count) {
    if (count <= 0) return;
    this.ensure(count);
    this.buffer.fill(0, this.position, this.position + count);
    this.position += count;
  }
  toBuffer() {
    return this.buffer.subarray(0, this.position);
  }
};
var ByteReader = class {
  buffer;
  position = 0;
  constructor(buffer) {
    this.buffer = buffer;
  }
  require(count) {
    if (this.position + count > this.buffer.length) {
      throw new Error("Unexpected end of stream");
    }
  }
  readByte() {
    this.require(1);
    const value = this.buffer.readInt8(this.position);
    this.position += 1;
    return value;
  }
  readUnsignedByte() {
    this.require(1);
    const value = this.buffer.readUInt8(this.position);
    this.position += 1;
    return value;
  }
  readShort() {
    this.require(2);
    const value = this.buffer.readInt16BE(this.position);
    this.position += 2;
    return value;
  }
  readInt() {
    this.require(4);
    const value = this.buffer.readInt32BE(this.position);
    this.position += 4;
    return value;
  }
  readLong() {
    this.require(8);
    const value = this.buffer.readBigInt64BE(this.position);
    this.position += 8;
    return value;
  }
  readUTF() {
    const length = this.readShort() & 65535;
    const bytes = this.readBytes(length);
    return decodeModifiedUTF8(bytes);
  }
  readBytes(length) {
    this.require(length);
    const bytes = this.buffer.subarray(this.position, this.position + length);
    this.position += length;
    return bytes;
  }
};

// src/cache/CachedRegion.ts
var CachedRegion = class _CachedRegion {
  static CHUNK_NOT_PRESENT = 0;
  static CHUNK_PRESENT = 1;
  /**
   * Magic value to detect invalid cache files, or incompatible cache files saved in an old version of Baritone
   */
  static CACHED_REGION_MAGIC = 456022911;
  /** All of the chunks in this region: A 32x32 array of them. */
  chunks = Array.from(
    { length: 32 },
    () => new Array(32).fill(null)
  );
  /** The region x coordinate */
  x;
  /** The region z coordinate */
  z;
  dimension;
  settings;
  /** Has this region been modified since its most recent load or save */
  hasUnsavedChanges;
  constructor(x, z, dimension, settings) {
    this.x = x;
    this.z = z;
    this.hasUnsavedChanges = false;
    this.dimension = dimension;
    this.settings = settings ?? new Settings();
  }
  getBlock(x, y, z) {
    const adjY = y - this.dimension.minY;
    const chunk = this.chunks[x >> 4]?.[z >> 4] ?? null;
    if (chunk !== null) {
      return chunk.getBlock(x & 15, adjY, z & 15, this.dimension);
    }
    return null;
  }
  getBlockPos(pos) {
    return this.getBlock(pos.x, pos.y, pos.z);
  }
  isCached(x, z) {
    return (this.chunks[x >> 4]?.[z >> 4] ?? null) !== null;
  }
  getLocationsOf(block) {
    const res = [];
    for (let chunkX = 0; chunkX < 32; chunkX++) {
      for (let chunkZ = 0; chunkZ < 32; chunkZ++) {
        const chunk = this.chunks[chunkX][chunkZ];
        if (chunk === null || chunk === void 0) {
          continue;
        }
        const locs = chunk.getAbsoluteBlocks(block);
        if (locs !== null) {
          res.push(...locs);
        }
      }
    }
    return res;
  }
  /** All chunks currently held in this region (used to notify the worker mirror on load). */
  allChunks() {
    const res = [];
    for (let x = 0; x < 32; x++) {
      for (let z = 0; z < 32; z++) {
        const chunk = this.chunks[x][z];
        if (chunk !== null && chunk !== void 0) {
          res.push(chunk);
        }
      }
    }
    return res;
  }
  /**
   * Returns the chunk at the given absolute chunk coordinates, or null if it
   * is not cached or belongs to a different region.
   */
  getChunk(chunkX, chunkZ) {
    if (chunkX >> 5 !== this.x || chunkZ >> 5 !== this.z) {
      return null;
    }
    return this.chunks[chunkX & 31]?.[chunkZ & 31] ?? null;
  }
  /** Packs a snapshot with ChunkPacker and stores it in this region. */
  packChunk(snapshot, dimension = this.dimension) {
    if (snapshot.chunkX >> 5 !== this.x || snapshot.chunkZ >> 5 !== this.z) {
      throw new Error(
        `Chunk (${snapshot.chunkX},${snapshot.chunkZ}) does not belong to region (${this.x},${this.z})`
      );
    }
    const chunk = ChunkPacker.packChunk(snapshot, dimension, this.settings);
    this.updateCachedChunk(snapshot.chunkX & 31, snapshot.chunkZ & 31, chunk);
    return chunk;
  }
  updateCachedChunk(chunkX, chunkZ, chunk) {
    this.chunks[chunkX][chunkZ] = chunk;
    this.hasUnsavedChanges = true;
  }
  save(directory) {
    if (!this.hasUnsavedChanges) {
      return;
    }
    this.removeExpired();
    try {
      mkdirSync(directory, { recursive: true });
      const regionFile = _CachedRegion.getRegionFile(directory, this.x, this.z);
      const tempFile = `${regionFile}.tmp`;
      const out = new ByteWriter(65536);
      out.writeInt(_CachedRegion.CACHED_REGION_MAGIC);
      for (let x = 0; x < 32; x++) {
        for (let z = 0; z < 32; z++) {
          const chunk = this.chunks[x][z] ?? null;
          if (chunk === null) {
            out.writeByte(_CachedRegion.CHUNK_NOT_PRESENT);
          } else {
            out.writeByte(_CachedRegion.CHUNK_PRESENT);
            const chunkBytes = chunk.toByteArray();
            out.writeBytes(chunkBytes);
            out.writeZeros(chunk.sizeInBytes - chunkBytes.length);
          }
        }
      }
      for (let x = 0; x < 32; x++) {
        for (let z = 0; z < 32; z++) {
          const chunk = this.chunks[x][z] ?? null;
          if (chunk !== null) {
            const overview = chunk.getOverview();
            for (let i = 0; i < 256; i++) {
              out.writeUTF(overview[i].getBlock().name);
            }
          }
        }
      }
      for (let x = 0; x < 32; x++) {
        for (let z = 0; z < 32; z++) {
          const chunk = this.chunks[x][z] ?? null;
          if (chunk === null) {
            continue;
          }
          const locs = chunk.getRelativeBlocks();
          out.writeShort(locs.size);
          for (const [name, positions] of locs.entries()) {
            out.writeUTF(name);
            out.writeShort(positions.length);
            for (const pos of positions) {
              out.writeByte((pos.z << 4 | pos.x) & 255);
              out.writeInt(pos.y - this.dimension.minY);
            }
          }
        }
      }
      for (let x = 0; x < 32; x++) {
        for (let z = 0; z < 32; z++) {
          const chunk = this.chunks[x][z] ?? null;
          if (chunk !== null) {
            out.writeLong(chunk.cacheTimestamp);
          }
        }
      }
      writeFileSync(tempFile, gzipSync(out.toBuffer()));
      CacheFiles.moveIntoPlace(tempFile, regionFile);
      this.hasUnsavedChanges = false;
    } catch (error) {
      console.error(`Failed to save region ${this.x},${this.z}: ${String(error)}`);
    }
  }
  /** Loads the region, returning chunks that were dropped as expired during load. */
  load(directory) {
    try {
      mkdirSync(directory, { recursive: true });
      const regionFile = _CachedRegion.getRegionFile(directory, this.x, this.z);
      if (!existsSync(regionFile)) {
        return [];
      }
      const payload = gunzipSync(readFileSync(regionFile));
      const input = new ByteReader(payload);
      const magic = input.readInt();
      if (magic !== _CachedRegion.CACHED_REGION_MAGIC) {
        throw new Error(`Bad magic value ${magic}`);
      }
      const present = Array.from({ length: 32 }, () => new Array(32).fill(false));
      const bitSets = Array.from({ length: 32 }, () => new Array(32).fill(null));
      const location = Array.from(
        { length: 32 },
        () => new Array(32).fill(null)
      );
      const overview = Array.from(
        { length: 32 },
        () => new Array(32).fill(null)
      );
      const cacheTimestamp = Array.from({ length: 32 }, () => new Array(32).fill(0));
      const height = worldHeight(this.dimension);
      const chunkSizeInBytes = CachedChunk.sizeInBytes(CachedChunk.size(height));
      for (let x = 0; x < 32; x++) {
        for (let z = 0; z < 32; z++) {
          const isChunkPresent = input.readUnsignedByte();
          switch (isChunkPresent) {
            case _CachedRegion.CHUNK_PRESENT: {
              const bytes = input.readBytes(chunkSizeInBytes);
              bitSets[x][z] = BitSet.valueOf(bytes);
              location[x][z] = /* @__PURE__ */ new Map();
              overview[x][z] = new Array(256);
              present[x][z] = true;
              break;
            }
            case _CachedRegion.CHUNK_NOT_PRESENT:
              break;
            default:
              throw new Error("Malformed stream");
          }
        }
      }
      for (let x = 0; x < 32; x++) {
        for (let z = 0; z < 32; z++) {
          if (present[x][z]) {
            const columnOverview = overview[x][z];
            for (let i = 0; i < 256; i++) {
              columnOverview[i] = BlockState.fromName(input.readUTF());
            }
          }
        }
      }
      for (let x = 0; x < 32; x++) {
        for (let z = 0; z < 32; z++) {
          if (present[x][z]) {
            const locsByType = location[x][z];
            const numSpecialBlockTypes = input.readShort() & 65535;
            for (let i = 0; i < numSpecialBlockTypes; i++) {
              const blockName2 = input.readUTF();
              blockByName(blockName2);
              const locs = [];
              locsByType.set(blockName2, locs);
              let numLocations = input.readShort() & 65535;
              if (numLocations === 0) {
                numLocations = 65536;
              }
              for (let j = 0; j < numLocations; j++) {
                const xz = input.readUnsignedByte();
                const X = xz & 15;
                const Z = xz >>> 4 & 15;
                const Y = input.readInt();
                locs.push(new BlockPos(X, Y + this.dimension.minY, Z));
              }
            }
          }
        }
      }
      for (let x = 0; x < 32; x++) {
        for (let z = 0; z < 32; z++) {
          if (present[x][z]) {
            cacheTimestamp[x][z] = Number(input.readLong());
          }
        }
      }
      for (let x = 0; x < 32; x++) {
        for (let z = 0; z < 32; z++) {
          if (present[x][z]) {
            const chunkX = x + 32 * this.x;
            const chunkZ = z + 32 * this.z;
            this.chunks[x][z] = new CachedChunk(
              chunkX,
              chunkZ,
              height,
              bitSets[x][z],
              overview[x][z],
              location[x][z],
              cacheTimestamp[x][z]
            );
          }
        }
      }
      const removed = this.removeExpired();
      this.hasUnsavedChanges = false;
      return removed;
    } catch (error) {
      console.error(`Failed to load region ${this.x},${this.z}: ${String(error)}`);
      return [];
    }
  }
  /** Removes chunks older than cachedChunksExpirySeconds and returns them in grid order. */
  removeExpired() {
    const expiry = this.settings.cachedChunksExpirySeconds.value;
    if (expiry < 0) {
      return [];
    }
    const now = Date.now();
    const oldestAcceptableAge = now - expiry * 1e3;
    const removed = [];
    for (let x = 0; x < 32; x++) {
      for (let z = 0; z < 32; z++) {
        const chunk = this.chunks[x][z];
        if (chunk !== null && chunk !== void 0 && chunk.cacheTimestamp < oldestAcceptableAge) {
          this.chunks[x][z] = null;
          removed.push(chunk);
        }
      }
    }
    return removed;
  }
  mostRecentlyModified() {
    let recent = null;
    for (let x = 0; x < 32; x++) {
      for (let z = 0; z < 32; z++) {
        const chunk = this.chunks[x][z] ?? null;
        if (chunk === null) {
          continue;
        }
        if (recent === null || chunk.cacheTimestamp > recent.cacheTimestamp) {
          recent = chunk;
        }
      }
    }
    return recent;
  }
  getX() {
    return this.x;
  }
  getZ() {
    return this.z;
  }
  static getRegionFile(cacheDir, regionX, regionZ) {
    return join(cacheDir, `r.${regionX}.${regionZ}.bcr`);
  }
};

// src/api/pathing/goals/goalSupport.ts
function goalIsInGoal(goal, x, y, z, world) {
  if (world !== void 0 && world !== null) {
    const aware = goal;
    if (typeof aware.isInGoalWithWorld === "function") {
      return aware.isInGoalWithWorld(x, y, z, world);
    }
  }
  return goal.isInGoal(x, y, z);
}
var CODECS_KEY = /* @__PURE__ */ Symbol.for("baritone-mf.goalCodecs");
function goalCodecs() {
  const host2 = globalThis;
  const existing = host2[CODECS_KEY];
  if (existing instanceof Map) {
    return existing;
  }
  if (existing !== void 0) {
    throw new Error("Global goal codec registry is not a Map");
  }
  const codecs = /* @__PURE__ */ new Map();
  host2[CODECS_KEY] = codecs;
  return codecs;
}
function registerGoalCodec(type, fromJSON) {
  if (typeof type !== "string" || type.length === 0) {
    throw new Error("Goal codec type must be a non-empty string");
  }
  goalCodecs().set(type, fromJSON);
}
function goalFromJSON(json) {
  if (json === null || typeof json !== "object" || Array.isArray(json) || typeof json.type !== "string") {
    throw new Error("Invalid goal JSON: expected an object with a string type");
  }
  const codec = goalCodecs().get(json.type);
  if (codec === void 0) {
    throw new Error(`Unknown goal type: ${json.type}`);
  }
  return codec(json);
}
var activeSettings;
function setGoalSettings(settings) {
  activeSettings = settings;
}
function getGoalSettings() {
  return activeSettings ??= new Settings();
}
function maybeCensor(coord) {
  if (getGoalSettings().censorCoordinates.value) {
    return "<censored>";
  }
  return String(coord);
}
function resolvePosition(x, y, z) {
  if (typeof x === "number") {
    return [x, y, z];
  }
  return [x.x, x.y, x.z];
}
function goalEquals(a, b) {
  const equals = a.equals;
  if (typeof equals === "function") {
    return equals.call(a, b);
  }
  return a === b;
}
function jsonNumber(json, key) {
  const value = json[key];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`Invalid ${json.type} JSON: ${key} must be a finite number`);
  }
  return value;
}
function jsonNullableNumber(json, key) {
  const value = json[key];
  if (value === null) {
    return null;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`Invalid ${json.type} JSON: ${key} must be a finite number or null`);
  }
  return value;
}
function jsonString(json, key) {
  const value = json[key];
  if (typeof value !== "string") {
    throw new Error(`Invalid ${json.type} JSON: ${key} must be a string`);
  }
  return value;
}
function jsonArray(json, key) {
  const value = json[key];
  if (!Array.isArray(value)) {
    throw new Error(`Invalid ${json.type} JSON: ${key} must be an array`);
  }
  return value;
}
function readBlockPos(value, context) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Invalid ${context}: expected a BlockPos object`);
  }
  const pos = value;
  if (typeof pos.x !== "number" || !Number.isFinite(pos.x) || typeof pos.y !== "number" || !Number.isFinite(pos.y) || typeof pos.z !== "number" || !Number.isFinite(pos.z)) {
    throw new Error(`Invalid ${context}: expected numeric x, y and z`);
  }
  return new BlockPos(pos.x, pos.y, pos.z);
}
function jsonBlockPositions(json, key) {
  return jsonArray(json, key).map(
    (value, index) => readBlockPos(value, `${json.type}.${key}[${index}]`)
  );
}
function jsonGoal(json, key) {
  const value = json[key];
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Invalid ${json.type} JSON: ${key} must be a goal object`);
  }
  return goalFromJSON(value);
}
function jsonGoals(json, key) {
  return jsonArray(json, key).map((value, index) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      throw new Error(`Invalid ${json.type} JSON: ${key}[${index}] must be a goal object`);
    }
    return goalFromJSON(value);
  });
}

// src/api/pathing/goals/GoalXZ.ts
var SQRT_2 = Math.sqrt(2);
var MTH_SIN_SCALE = Math.fround(10430.378);
var MTH_COS_OFFSET = Math.fround(16384);
var mthSinTable;
function sinTable() {
  if (mthSinTable === void 0) {
    const table = new Float32Array(65536);
    for (let i = 0; i < table.length; i++) {
      table[i] = Math.sin(i * Math.PI * 2 / 65536);
    }
    mthSinTable = table;
  }
  return mthSinTable;
}
function mthSin(value) {
  const scaled = Math.fround(Math.fround(value) * MTH_SIN_SCALE);
  return sinTable()[Math.trunc(scaled) & 65535];
}
function mthCos(value) {
  const product = Math.fround(Math.fround(value) * MTH_SIN_SCALE);
  const scaled = Math.fround(product + MTH_COS_OFFSET);
  return sinTable()[Math.trunc(scaled) & 65535];
}
var GoalXZ = class _GoalXZ {
  /** The X block position of this goal */
  x;
  /** The Z block position of this goal */
  z;
  constructor(a, b) {
    if (typeof a === "number") {
      this.x = a;
      this.z = b;
    } else {
      this.x = a.x;
      this.z = a.z;
    }
  }
  isInGoal(x, y, z) {
    const [px, , pz] = resolvePosition(x, y, z);
    return px === this.x && pz === this.z;
  }
  heuristic(x, y, z) {
    const [px, , pz] = resolvePosition(x, y, z);
    const xDiff = px - this.x;
    const zDiff = pz - this.z;
    return _GoalXZ.calculate(xDiff, zDiff);
  }
  heuristicAtGoal() {
    return 0;
  }
  equals(o) {
    if (this === o) {
      return true;
    }
    if (!(o instanceof _GoalXZ) || o.constructor !== this.constructor) {
      return false;
    }
    return this.x === o.x && this.z === o.z;
  }
  toString() {
    return `GoalXZ{x=${maybeCensor(this.x)},z=${maybeCensor(this.z)}}`;
  }
  toJSON() {
    return { type: "GoalXZ", x: this.x, z: this.z };
  }
  static calculate(xDiff, zDiff) {
    const x = Math.abs(xDiff);
    const z = Math.abs(zDiff);
    let straight;
    let diagonal;
    if (x < z) {
      straight = z - x;
      diagonal = x;
    } else {
      straight = x - z;
      diagonal = z;
    }
    diagonal *= SQRT_2;
    return (diagonal + straight) * getGoalSettings().costHeuristic.value;
  }
  static fromDirection(origin, yaw, distance) {
    const theta = Math.fround(Math.fround(yaw) / 180 * Math.PI);
    const x = origin.x - mthSin(theta) * distance;
    const z = origin.z + mthCos(theta) * distance;
    return new _GoalXZ(Mth.floor(x), Mth.floor(z));
  }
  getX() {
    return this.x;
  }
  getZ() {
    return this.z;
  }
};
registerGoalCodec("GoalXZ", (json) => {
  return new GoalXZ(jsonNumber(json, "x"), jsonNumber(json, "z"));
});

// src/api/pathing/movement/ActionCosts.ts
var WALK_ONE_BLOCK_COST = 20 / 4.317;
var WALK_ONE_IN_WATER_COST = 20 / 2.2;
var SWIM_ONE_BLOCK_COST = 20 / 2.86;
var WALK_ONE_OVER_SOUL_SAND_COST = WALK_ONE_BLOCK_COST * 2;
var LADDER_UP_ONE_COST = 20 / 2.35;
var LADDER_DOWN_ONE_COST = 20 / 3;
var SNEAK_ONE_BLOCK_COST = 20 / 1.3;
var SPRINT_ONE_BLOCK_COST = 20 / 5.612;
var SPRINT_MULTIPLIER = SPRINT_ONE_BLOCK_COST / WALK_ONE_BLOCK_COST;
var WALK_OFF_BLOCK_COST = WALK_ONE_BLOCK_COST * 0.8;
var CENTER_AFTER_FALL_COST = WALK_ONE_BLOCK_COST - WALK_OFF_BLOCK_COST;
var COST_INF = 1e6;
function velocity(ticks) {
  return (Math.pow(0.98, ticks) - 1) * -3.92;
}
function distanceToTicks(distance) {
  if (distance === 0) {
    return 0;
  }
  let tmpDistance = distance;
  let tickCount = 0;
  for (; ; ) {
    const fallDistance = velocity(tickCount);
    if (tmpDistance <= fallDistance) {
      return tickCount + tmpDistance / fallDistance;
    }
    tmpDistance -= fallDistance;
    tickCount++;
  }
}
function generateFallNBlocksCost() {
  const costs = new Array(4097);
  for (let i = 0; i < 4097; i++) {
    costs[i] = distanceToTicks(i);
  }
  return costs;
}
var FALL_N_BLOCKS_COST = generateFallNBlocksCost();
var FALL_1_25_BLOCKS_COST = distanceToTicks(1.25);
var FALL_0_25_BLOCKS_COST = distanceToTicks(0.25);
var JUMP_ONE_BLOCK_COST = FALL_1_25_BLOCKS_COST - FALL_0_25_BLOCKS_COST;

// src/api/pathing/goals/GoalYLevel.ts
var GoalYLevel = class _GoalYLevel {
  /** The target Y level */
  level;
  constructor(level) {
    this.level = level;
  }
  isInGoal(x, y, z) {
    const [, py] = resolvePosition(x, y, z);
    return py === this.level;
  }
  heuristic(x, y, z) {
    const [, py] = resolvePosition(x, y, z);
    return _GoalYLevel.calculate(this.level, py);
  }
  heuristicAtGoal() {
    return 0;
  }
  equals(o) {
    if (this === o) {
      return true;
    }
    if (!(o instanceof _GoalYLevel) || o.constructor !== this.constructor) {
      return false;
    }
    return this.level === o.level;
  }
  toString() {
    return `GoalYLevel{y=${maybeCensor(this.level)}}`;
  }
  toJSON() {
    return { type: "GoalYLevel", level: this.level };
  }
  static calculate(goalY, currentY) {
    if (currentY > goalY) {
      return FALL_N_BLOCKS_COST[2] / 2 * (currentY - goalY);
    }
    if (currentY < goalY) {
      return (goalY - currentY) * JUMP_ONE_BLOCK_COST;
    }
    return 0;
  }
};
registerGoalCodec("GoalYLevel", (json) => {
  return new GoalYLevel(jsonNumber(json, "level"));
});

// src/api/pathing/goals/GoalBlock.ts
var GoalBlock = class _GoalBlock {
  /** The X block position of this goal */
  x;
  /** The Y block position of this goal */
  y;
  /** The Z block position of this goal */
  z;
  constructor(a, b, c) {
    if (typeof a === "number") {
      this.x = a;
      this.y = b;
      this.z = c;
    } else {
      this.x = a.x;
      this.y = a.y;
      this.z = a.z;
    }
  }
  isInGoal(x, y, z) {
    const [px, py, pz] = resolvePosition(x, y, z);
    return px === this.x && py === this.y && pz === this.z;
  }
  heuristic(x, y, z) {
    const [px, py, pz] = resolvePosition(x, y, z);
    const xDiff = px - this.x;
    const yDiff = py - this.y;
    const zDiff = pz - this.z;
    return _GoalBlock.calculate(xDiff, yDiff, zDiff);
  }
  equals(o) {
    if (this === o) {
      return true;
    }
    if (!(o instanceof _GoalBlock) || o.constructor !== this.constructor) {
      return false;
    }
    return this.x === o.x && this.y === o.y && this.z === o.z;
  }
  toString() {
    return `GoalBlock{x=${maybeCensor(this.x)},y=${maybeCensor(this.y)},z=${maybeCensor(this.z)}}`;
  }
  heuristicAtGoal() {
    return 0;
  }
  getGoalPos() {
    return new BlockPos(this.x, this.y, this.z);
  }
  toJSON() {
    return { type: "GoalBlock", x: this.x, y: this.y, z: this.z };
  }
  static calculate(xDiff, yDiff, zDiff) {
    let heuristic = 0;
    heuristic += GoalYLevel.calculate(0, yDiff);
    heuristic += GoalXZ.calculate(xDiff, zDiff);
    return heuristic;
  }
};
registerGoalCodec("GoalBlock", (json) => {
  return new GoalBlock(jsonNumber(json, "x"), jsonNumber(json, "y"), jsonNumber(json, "z"));
});

// src/api/pathing/goals/GoalTwoBlocks.ts
var GoalTwoBlocks = class _GoalTwoBlocks {
  /** The X block position of this goal */
  x;
  /** The Y block position of this goal */
  y;
  /** The Z block position of this goal */
  z;
  constructor(a, b, c) {
    if (typeof a === "number") {
      this.x = a;
      this.y = b;
      this.z = c;
    } else {
      this.x = a.x;
      this.y = a.y;
      this.z = a.z;
    }
  }
  isInGoal(x, y, z) {
    const [px, py, pz] = resolvePosition(x, y, z);
    return px === this.x && (py === this.y || py === this.y - 1) && pz === this.z;
  }
  heuristic(x, y, z) {
    const [px, py, pz] = resolvePosition(x, y, z);
    const xDiff = px - this.x;
    const yDiff = py - this.y;
    const zDiff = pz - this.z;
    return GoalBlock.calculate(xDiff, yDiff < 0 ? yDiff + 1 : yDiff, zDiff);
  }
  heuristicAtGoal() {
    return 0;
  }
  getGoalPos() {
    return new BlockPos(this.x, this.y, this.z);
  }
  equals(o) {
    if (this === o) {
      return true;
    }
    if (!(o instanceof _GoalTwoBlocks) || o.constructor !== this.constructor) {
      return false;
    }
    return this.x === o.x && this.y === o.y && this.z === o.z;
  }
  toString() {
    return `GoalTwoBlocks{x=${maybeCensor(this.x)},y=${maybeCensor(this.y)},z=${maybeCensor(this.z)}}`;
  }
  toJSON() {
    return { type: "GoalTwoBlocks", x: this.x, y: this.y, z: this.z };
  }
};
registerGoalCodec("GoalTwoBlocks", (json) => {
  return new GoalTwoBlocks(jsonNumber(json, "x"), jsonNumber(json, "y"), jsonNumber(json, "z"));
});

// src/api/pathing/goals/GoalNear.ts
var GoalNear = class _GoalNear {
  x;
  y;
  z;
  rangeSq;
  constructor(a, b, c, d) {
    if (typeof a === "number") {
      this.x = a;
      this.y = b;
      this.z = c;
      this.rangeSq = d * d;
    } else {
      this.x = a.x;
      this.y = a.y;
      this.z = a.z;
      this.rangeSq = b * b;
    }
  }
  isInGoal(x, y, z) {
    const [px, py, pz] = resolvePosition(x, y, z);
    const xDiff = px - this.x;
    const yDiff = py - this.y;
    const zDiff = pz - this.z;
    return xDiff * xDiff + yDiff * yDiff + zDiff * zDiff <= this.rangeSq;
  }
  heuristic(x, y, z) {
    const [px, py, pz] = resolvePosition(x, y, z);
    const xDiff = px - this.x;
    const yDiff = py - this.y;
    const zDiff = pz - this.z;
    return GoalBlock.calculate(xDiff, yDiff, zDiff);
  }
  heuristicAtGoal() {
    const range = Math.ceil(Math.sqrt(this.rangeSq));
    const maybeAlwaysInside = /* @__PURE__ */ new Set();
    let minOutside = Number.POSITIVE_INFINITY;
    for (let dx = -range; dx <= range; dx++) {
      for (let dy = -range; dy <= range; dy++) {
        for (let dz = -range; dz <= range; dz++) {
          const h = this.heuristic(this.x + dx, this.y + dy, this.z + dz);
          if (h < minOutside && this.isInGoal(this.x + dx, this.y + dy, this.z + dz)) {
            maybeAlwaysInside.add(h);
          } else {
            minOutside = Math.min(minOutside, h);
          }
        }
      }
    }
    let maxInside = Number.NEGATIVE_INFINITY;
    for (const inside of maybeAlwaysInside) {
      if (inside < minOutside) {
        maxInside = Math.max(maxInside, inside);
      }
    }
    return maxInside;
  }
  getGoalPos() {
    return new BlockPos(this.x, this.y, this.z);
  }
  equals(o) {
    if (this === o) {
      return true;
    }
    if (!(o instanceof _GoalNear) || o.constructor !== this.constructor) {
      return false;
    }
    return this.x === o.x && this.y === o.y && this.z === o.z && this.rangeSq === o.rangeSq;
  }
  toString() {
    return `GoalNear{x=${maybeCensor(this.x)}, y=${maybeCensor(this.y)}, z=${maybeCensor(this.z)}, rangeSq=${this.rangeSq}}`;
  }
  toJSON() {
    return { type: "GoalNear", x: this.x, y: this.y, z: this.z, range: Math.sqrt(this.rangeSq) };
  }
};
registerGoalCodec("GoalNear", (json) => {
  return new GoalNear(
    new BlockPos(jsonNumber(json, "x"), jsonNumber(json, "y"), jsonNumber(json, "z")),
    jsonNumber(json, "range")
  );
});

// src/api/pathing/goals/GoalAxis.ts
var SQRT_2_OVER_2 = Math.sqrt(2) / 2;
var GoalAxis = class _GoalAxis {
  isInGoal(x, y, z) {
    const [px, py, pz] = resolvePosition(x, y, z);
    return py === getGoalSettings().axisHeight.value && (px === 0 || pz === 0 || Math.abs(px) === Math.abs(pz));
  }
  heuristic(x0, y, z0) {
    const [px, py, pz] = resolvePosition(x0, y, z0);
    const x = Math.abs(px);
    const z = Math.abs(pz);
    const shrt = Math.min(x, z);
    const lng = Math.max(x, z);
    const diff = lng - shrt;
    const flatAxisDistance = Math.min(x, Math.min(z, diff * SQRT_2_OVER_2));
    const settings = getGoalSettings();
    return flatAxisDistance * settings.costHeuristic.value + GoalYLevel.calculate(settings.axisHeight.value, py);
  }
  heuristicAtGoal() {
    return 0;
  }
  equals(o) {
    return o !== null && o !== void 0 && o instanceof _GoalAxis && o.constructor === _GoalAxis;
  }
  toString() {
    return "GoalAxis";
  }
  toJSON() {
    return { type: "GoalAxis" };
  }
};
registerGoalCodec("GoalAxis", () => new GoalAxis());

// src/api/pathing/goals/GoalGetToBlock.ts
var GoalGetToBlock = class _GoalGetToBlock {
  x;
  y;
  z;
  constructor(a, b, c) {
    if (typeof a === "number") {
      this.x = a;
      this.y = b;
      this.z = c;
    } else {
      this.x = a.x;
      this.y = a.y;
      this.z = a.z;
    }
  }
  heuristicAtGoal() {
    return 0;
  }
  getGoalPos() {
    return new BlockPos(this.x, this.y, this.z);
  }
  isInGoal(x, y, z) {
    const [px, py, pz] = resolvePosition(x, y, z);
    const xDiff = px - this.x;
    const yDiff = py - this.y;
    const zDiff = pz - this.z;
    return Math.abs(xDiff) + Math.abs(yDiff < 0 ? yDiff + 1 : yDiff) + Math.abs(zDiff) <= 1;
  }
  heuristic(x, y, z) {
    const [px, py, pz] = resolvePosition(x, y, z);
    const xDiff = px - this.x;
    const yDiff = py - this.y;
    const zDiff = pz - this.z;
    return GoalBlock.calculate(xDiff, yDiff < 0 ? yDiff + 1 : yDiff, zDiff);
  }
  equals(o) {
    if (this === o) {
      return true;
    }
    if (!(o instanceof _GoalGetToBlock) || o.constructor !== this.constructor) {
      return false;
    }
    return this.x === o.x && this.y === o.y && this.z === o.z;
  }
  toString() {
    return `GoalGetToBlock{x=${maybeCensor(this.x)},y=${maybeCensor(this.y)},z=${maybeCensor(this.z)}}`;
  }
  toJSON() {
    return { type: "GoalGetToBlock", x: this.x, y: this.y, z: this.z };
  }
};
registerGoalCodec("GoalGetToBlock", (json) => {
  return new GoalGetToBlock(jsonNumber(json, "x"), jsonNumber(json, "y"), jsonNumber(json, "z"));
});

// src/api/pathing/goals/GoalComposite.ts
var GoalComposite = class _GoalComposite {
  /** An array of goals that any one of must be satisfied */
  goalList;
  constructor(...args) {
    if (args.length === 1 && Array.isArray(args[0])) {
      this.goalList = args[0];
    } else {
      this.goalList = args;
    }
  }
  isInGoal(x, y, z) {
    const [px, py, pz] = resolvePosition(x, y, z);
    for (const goal of this.goalList) {
      if (goal.isInGoal(px, py, pz)) {
        return true;
      }
    }
    return false;
  }
  isInGoalWithWorld(x, y, z, world) {
    return this.goalList.some((goal) => goalIsInGoal(goal, x, y, z, world));
  }
  heuristic(x, y, z) {
    const [px, py, pz] = resolvePosition(x, y, z);
    let min = Number.MAX_VALUE;
    for (const g of this.goalList) {
      min = Math.min(min, g.heuristic(px, py, pz));
    }
    return min;
  }
  heuristicAtGoal() {
    let min = Number.MAX_VALUE;
    for (const g of this.goalList) {
      min = Math.min(min, g.heuristicAtGoal?.() ?? 0);
    }
    return min;
  }
  equals(o) {
    if (this === o) {
      return true;
    }
    if (!(o instanceof _GoalComposite) || o.constructor !== this.constructor) {
      return false;
    }
    if (this.goalList.length !== o.goalList.length) {
      return false;
    }
    for (let i = 0; i < this.goalList.length; i++) {
      if (!goalEquals(this.goalList[i], o.goalList[i])) {
        return false;
      }
    }
    return true;
  }
  toString() {
    return "GoalComposite[" + this.goalList.map((goal) => goal.toString()).join(", ") + "]";
  }
  toJSON() {
    return { type: "GoalComposite", goals: this.goalList.map((goal) => goal.toJSON()) };
  }
  goals() {
    return this.goalList;
  }
};
registerGoalCodec("GoalComposite", (json) => {
  return new GoalComposite(jsonGoals(json, "goals"));
});

// src/api/pathing/goals/GoalInverted.ts
var GoalInverted = class _GoalInverted {
  origin;
  constructor(origin) {
    this.origin = origin;
  }
  isInGoal(x, y, z) {
    return false;
  }
  heuristic(x, y, z) {
    const [px, py, pz] = resolvePosition(x, y, z);
    return -this.origin.heuristic(px, py, pz);
  }
  heuristicAtGoal() {
    return Number.NEGATIVE_INFINITY;
  }
  equals(o) {
    if (this === o) {
      return true;
    }
    if (!(o instanceof _GoalInverted) || o.constructor !== this.constructor) {
      return false;
    }
    return goalEquals(this.origin, o.origin);
  }
  toString() {
    return `GoalInverted{${this.origin.toString()}}`;
  }
  toJSON() {
    return { type: "GoalInverted", origin: this.origin.toJSON() };
  }
};
registerGoalCodec("GoalInverted", (json) => {
  return new GoalInverted(jsonGoal(json, "origin"));
});

// src/api/pathing/goals/GoalRunAway.ts
var GoalRunAway = class _GoalRunAway {
  // Kept so toJSON can reproduce the upstream (int)(distance * distance) truncation exactly.
  distance;
  from;
  distanceSq;
  maintainY;
  constructor(distance, ...args) {
    let maintainY = null;
    let items = args;
    const first = args[0];
    if (typeof first === "number" || first === null) {
      maintainY = first;
      items = args.slice(1);
    }
    const from = [];
    for (const item of items) {
      const positions = Array.isArray(item) ? item : [item];
      for (const pos of positions) {
        if (!(pos instanceof BlockPos)) {
          throw new TypeError("GoalRunAway positions must be BlockPos instances");
        }
        from.push(pos);
      }
    }
    if (from.length === 0) {
      throw new Error("Positions to run away from must not be empty");
    }
    this.distance = distance;
    this.from = from;
    this.distanceSq = Math.trunc(distance * distance);
    this.maintainY = maintainY;
  }
  isInGoal(x, y, z) {
    const [px, py, pz] = resolvePosition(x, y, z);
    if (this.maintainY !== null && this.maintainY !== py) {
      return false;
    }
    for (const p of this.from) {
      const diffX = px - p.x;
      const diffZ = pz - p.z;
      const distSq = diffX * diffX + diffZ * diffZ;
      if (distSq < this.distanceSq) {
        return false;
      }
    }
    return true;
  }
  heuristic(x, y, z) {
    const [px, py, pz] = resolvePosition(x, y, z);
    let min = Number.MAX_VALUE;
    for (const p of this.from) {
      const h = GoalXZ.calculate(p.x - px, p.z - pz);
      if (h < min) {
        min = h;
      }
    }
    min = -min;
    if (this.maintainY !== null) {
      min = min * 0.6 + GoalYLevel.calculate(this.maintainY, py) * 1.5;
    }
    return min;
  }
  heuristicAtGoal() {
    const distance = Math.ceil(Math.sqrt(this.distanceSq));
    let minX = Number.MAX_VALUE;
    let minY = Number.MAX_VALUE;
    let minZ = Number.MAX_VALUE;
    let maxX = -Number.MAX_VALUE;
    let maxY = -Number.MAX_VALUE;
    let maxZ = -Number.MAX_VALUE;
    for (const p of this.from) {
      minX = Math.min(minX, p.x - distance);
      minY = Math.min(minY, p.y - distance);
      minZ = Math.min(minZ, p.z - distance);
      maxX = Math.max(maxX, p.x + distance);
      maxY = Math.max(maxY, p.y + distance);
      maxZ = Math.max(maxZ, p.z + distance);
    }
    const maybeAlwaysInside = /* @__PURE__ */ new Set();
    let minOutside = Number.POSITIVE_INFINITY;
    for (let x = minX; x <= maxX; x++) {
      for (let y = minY; y <= maxY; y++) {
        for (let z = minZ; z <= maxZ; z++) {
          const h = this.heuristic(x, y, z);
          if (h < minOutside && this.isInGoal(x, y, z)) {
            maybeAlwaysInside.add(h);
          } else {
            minOutside = Math.min(minOutside, h);
          }
        }
      }
    }
    let maxInside = Number.NEGATIVE_INFINITY;
    for (const inside of maybeAlwaysInside) {
      if (inside < minOutside) {
        maxInside = Math.max(maxInside, inside);
      }
    }
    return maxInside;
  }
  equals(o) {
    if (this === o) {
      return true;
    }
    if (!(o instanceof _GoalRunAway) || o.constructor !== this.constructor) {
      return false;
    }
    if (this.distanceSq !== o.distanceSq) {
      return false;
    }
    if (!(this.maintainY === null ? o.maintainY === null : this.maintainY === o.maintainY)) {
      return false;
    }
    if (this.from.length !== o.from.length) {
      return false;
    }
    for (let i = 0; i < this.from.length; i++) {
      if (!this.from[i].equals(o.from[i])) {
        return false;
      }
    }
    return true;
  }
  toString() {
    const positions = "[" + this.from.map((pos) => pos.toString()).join(", ") + "]";
    if (this.maintainY !== null) {
      return `GoalRunAwayFromMaintainY y=${maybeCensor(this.maintainY)}, ${positions}`;
    } else {
      return "GoalRunAwayFrom" + positions;
    }
  }
  toJSON() {
    return {
      type: "GoalRunAway",
      distance: this.distance,
      maintainY: this.maintainY,
      from: this.from.map((pos) => ({ x: pos.x, y: pos.y, z: pos.z }))
    };
  }
};
registerGoalCodec("GoalRunAway", (json) => {
  return new GoalRunAway(
    jsonNumber(json, "distance"),
    jsonNullableNumber(json, "maintainY"),
    jsonBlockPositions(json, "from")
  );
});

// src/api/pathing/goals/GoalStrictDirection.ts
var GoalStrictDirection = class _GoalStrictDirection {
  x;
  y;
  z;
  dx;
  dz;
  constructor(a, b, c, d) {
    let origin;
    let direction;
    if (typeof a === "number") {
      origin = new BlockPos(a, b, c);
      direction = d;
    } else {
      origin = a;
      direction = b;
    }
    this.x = origin.x;
    this.y = origin.y;
    this.z = origin.z;
    this.dx = direction.getStepX();
    this.dz = direction.getStepZ();
    if (this.dx === 0 && this.dz === 0) {
      throw new Error(`Invalid GoalStrictDirection direction: ${direction.toString()}`);
    }
  }
  isInGoal(x, y, z) {
    return false;
  }
  heuristic(x, y, z) {
    const [px, py, pz] = resolvePosition(x, y, z);
    const distanceFromStartInDesiredDirection = (px - this.x) * this.dx + (pz - this.z) * this.dz;
    const distanceFromStartInIncorrectDirection = Math.abs((px - this.x) * this.dz) + Math.abs((pz - this.z) * this.dx);
    const verticalDistanceFromStart = Math.abs(py - this.y);
    let heuristic = -distanceFromStartInDesiredDirection * 100;
    heuristic += distanceFromStartInIncorrectDirection * 1e3;
    heuristic += verticalDistanceFromStart * 1e3;
    return heuristic;
  }
  heuristicAtGoal() {
    return Number.NEGATIVE_INFINITY;
  }
  equals(o) {
    if (this === o) {
      return true;
    }
    if (!(o instanceof _GoalStrictDirection) || o.constructor !== this.constructor) {
      return false;
    }
    return this.x === o.x && this.y === o.y && this.z === o.z && this.dx === o.dx && this.dz === o.dz;
  }
  toString() {
    return `GoalStrictDirection{x=${maybeCensor(this.x)}, y=${maybeCensor(this.y)}, z=${maybeCensor(this.z)}, dx=${maybeCensor(this.dx)}, dz=${maybeCensor(this.dz)}}`;
  }
  toJSON() {
    return {
      type: "GoalStrictDirection",
      x: this.x,
      y: this.y,
      z: this.z,
      direction: this.directionName()
    };
  }
  directionName() {
    if (this.dx === 0) {
      return this.dz < 0 ? Direction.NORTH.name : Direction.SOUTH.name;
    }
    return this.dx > 0 ? Direction.EAST.name : Direction.WEST.name;
  }
};
registerGoalCodec("GoalStrictDirection", (json) => {
  const name = jsonString(json, "direction");
  const direction = Direction.byName(name.toLowerCase());
  if (direction === null) {
    throw new Error(`Invalid GoalStrictDirection JSON: unknown direction ${name}`);
  }
  return new GoalStrictDirection(
    new BlockPos(jsonNumber(json, "x"), jsonNumber(json, "y"), jsonNumber(json, "z")),
    direction
  );
});

// src/api/pathing/goals/GoalThreeBlocks.ts
var GoalThreeBlocks = class extends GoalTwoBlocks {
  constructor(a, b, c) {
    if (typeof a === "number") {
      super(a, b, c);
    } else {
      super(a);
    }
  }
  isInGoal(x, y, z) {
    const [px, py, pz] = resolvePosition(x, y, z);
    return px === this.x && (py === this.y || py === this.y - 1 || py === this.y - 2) && pz === this.z;
  }
  heuristic(x, y, z) {
    const [px, py, pz] = resolvePosition(x, y, z);
    const xDiff = px - this.x;
    const yDiff = py - this.y;
    const zDiff = pz - this.z;
    return GoalBlock.calculate(xDiff, yDiff < -1 ? yDiff + 2 : yDiff === -1 ? 0 : yDiff, zDiff);
  }
  equals(o) {
    return super.equals(o);
  }
  toString() {
    return `GoalThreeBlocks{x=${maybeCensor(this.x)},y=${maybeCensor(this.y)},z=${maybeCensor(this.z)}}`;
  }
  toJSON() {
    return { type: "GoalThreeBlocks", x: this.x, y: this.y, z: this.z };
  }
};
registerGoalCodec("GoalThreeBlocks", (json) => {
  return new GoalThreeBlocks(jsonNumber(json, "x"), jsonNumber(json, "y"), jsonNumber(json, "z"));
});

// src/api/pathing/goals/GoalRunAwayNoGoal.ts
function flattenPositions(args) {
  const positions = [];
  for (const arg of args) {
    if (Array.isArray(arg)) {
      positions.push(...arg);
    } else if (arg instanceof BlockPos) {
      positions.push(arg);
    }
  }
  return positions;
}
var GoalRunAwayNoGoal = class extends GoalRunAway {
  constructor(distance, ...args) {
    const first = args[0];
    if (typeof first === "number" || first === null) {
      super(distance, first, ...flattenPositions(args.slice(1)));
    } else {
      super(distance, ...flattenPositions(args));
    }
  }
  isInGoal(_x, _y, _z) {
    return false;
  }
  heuristicAtGoal() {
    return Number.NEGATIVE_INFINITY;
  }
  toJSON() {
    return { ...super.toJSON(), type: "GoalRunAwayNoGoal" };
  }
};
registerGoalCodec("GoalRunAwayNoGoal", (json) => {
  return new GoalRunAwayNoGoal(
    jsonNumber(json, "distance"),
    jsonNullableNumber(json, "maintainY"),
    jsonBlockPositions(json, "from")
  );
});

// src/api/pathing/goals/GoalBreak.ts
var GoalBreak = class extends GoalGetToBlock {
  constructor(pos) {
    super(pos);
  }
  isInGoal(x, y, z) {
    const py = typeof x === "number" ? y : x.y;
    if (py > this.y) {
      return false;
    }
    return super.isInGoal(x, y, z);
  }
  toString() {
    return `GoalBreak{x=${maybeCensor(this.x)},y=${maybeCensor(this.y)},z=${maybeCensor(this.z)}}`;
  }
  toJSON() {
    return { type: "GoalBreak", x: this.x, y: this.y, z: this.z };
  }
};
registerGoalCodec("GoalBreak", (json) => {
  return new GoalBreak(new BlockPos(jsonNumber(json, "x"), jsonNumber(json, "y"), jsonNumber(json, "z")));
});

// src/api/pathing/goals/GoalAdjacent.ts
var GoalAdjacent = class _GoalAdjacent extends GoalGetToBlock {
  allowSameLevel;
  no;
  constructor(pos, no, allowSameLevel) {
    super(pos);
    this.no = no;
    this.allowSameLevel = allowSameLevel;
  }
  isInGoal(x, y, z) {
    const [px, py, pz] = resolvePosition(x, y, z);
    if (px === this.x && py === this.y && pz === this.z) {
      return false;
    }
    if (px === this.no.getX() && py === this.no.getY() && pz === this.no.getZ()) {
      return false;
    }
    if (!this.allowSameLevel && py === this.y - 1) {
      return false;
    }
    if (py < this.y - 1) {
      return false;
    }
    return super.isInGoal(px, py, pz);
  }
  heuristic(x, y, z) {
    const [px, py, pz] = resolvePosition(x, y, z);
    return this.y * 100 + super.heuristic(px, py, pz);
  }
  equals(o) {
    if (!super.equals(o)) {
      return false;
    }
    if (!(o instanceof _GoalAdjacent)) {
      return false;
    }
    return this.allowSameLevel === o.allowSameLevel && this.no.getX() === o.no.getX() && this.no.getY() === o.no.getY() && this.no.getZ() === o.no.getZ();
  }
  toString() {
    return `GoalAdjacent{x=${maybeCensor(this.x)},y=${maybeCensor(this.y)},z=${maybeCensor(this.z)}}`;
  }
  toJSON() {
    return {
      type: "GoalAdjacent",
      x: this.x,
      y: this.y,
      z: this.z,
      no: { x: this.no.getX(), y: this.no.getY(), z: this.no.getZ() },
      allowSameLevel: this.allowSameLevel
    };
  }
};
registerGoalCodec("GoalAdjacent", (json) => {
  const no = json.no;
  if (no === null || typeof no !== "object" || Array.isArray(no)) {
    throw new Error("Invalid GoalAdjacent JSON: no must be a BlockPos object");
  }
  const rawNo = no;
  if (typeof rawNo.x !== "number" || !Number.isFinite(rawNo.x) || typeof rawNo.y !== "number" || !Number.isFinite(rawNo.y) || typeof rawNo.z !== "number" || !Number.isFinite(rawNo.z)) {
    throw new Error("Invalid GoalAdjacent JSON: no must have numeric x, y and z");
  }
  if (typeof json.allowSameLevel !== "boolean") {
    throw new Error("Invalid GoalAdjacent JSON: allowSameLevel must be a boolean");
  }
  return new GoalAdjacent(
    new BlockPos(jsonNumber(json, "x"), jsonNumber(json, "y"), jsonNumber(json, "z")),
    new BlockPos(rawNo.x, rawNo.y, rawNo.z),
    json.allowSameLevel
  );
});

// src/api/pathing/goals/GoalPlace.ts
var GoalPlace = class extends GoalBlock {
  constructor(placeAt) {
    super(placeAt.above());
  }
  heuristic(x, y, z) {
    const [px, py, pz] = resolvePosition(x, y, z);
    return this.y * 100 + super.heuristic(px, py, pz);
  }
  toString() {
    return `GoalPlace{x=${maybeCensor(this.x)},y=${maybeCensor(this.y)},z=${maybeCensor(this.z)}}`;
  }
  toJSON() {
    return { type: "GoalPlace", x: this.x, y: this.y, z: this.z };
  }
};
registerGoalCodec("GoalPlace", (json) => {
  return new GoalPlace(new BlockPos(jsonNumber(json, "x"), jsonNumber(json, "y"), jsonNumber(json, "z")).below());
});

// src/api/pathing/goals/GoalBreakFromAbove.ts
var GoalBreakFromAbove = class extends GoalGetToBlock {
  isInGoal(x, y, z) {
    const [px, py, pz] = resolvePosition(x, y, z);
    if (py > this.y || px === this.x && py === this.y && pz === this.z) {
      return false;
    }
    return super.isInGoal(px, py, pz);
  }
  toJSON() {
    return { type: "GoalBreakFromAbove", x: this.x, y: this.y, z: this.z };
  }
};
registerGoalCodec("GoalBreakFromAbove", (json) => {
  return new GoalBreakFromAbove(new BlockPos(jsonNumber(json, "x"), jsonNumber(json, "y"), jsonNumber(json, "z")));
});

// src/api/pathing/goals/JankyGoalComposite.ts
var JankyGoalComposite = class _JankyGoalComposite {
  primary;
  fallback;
  constructor(primary, fallback) {
    this.primary = primary;
    this.fallback = fallback;
  }
  isInGoal(x, y, z) {
    return this.primary.isInGoal(x, y, z) || this.fallback.isInGoal(x, y, z);
  }
  isInGoalWithWorld(x, y, z, world) {
    return goalIsInGoal(this.primary, x, y, z, world) || goalIsInGoal(this.fallback, x, y, z, world);
  }
  heuristic(x, y, z) {
    const [px, py, pz] = resolvePosition(x, y, z);
    return this.primary.heuristic(px, py, pz);
  }
  heuristicAtGoal() {
    return 0;
  }
  equals(o) {
    if (this === o) {
      return true;
    }
    if (!(o instanceof _JankyGoalComposite)) {
      return false;
    }
    return goalEquals(this.primary, o.primary) && goalEquals(this.fallback, o.fallback);
  }
  toString() {
    return `JankyComposite Primary: ${String(this.primary)} Fallback: ${String(this.fallback)}`;
  }
  toJSON() {
    return {
      type: "JankyGoalComposite",
      primary: this.primary.toJSON(),
      fallback: this.fallback.toJSON()
    };
  }
};
registerGoalCodec("JankyGoalComposite", (json) => {
  return new JankyGoalComposite(
    jsonGoal(json, "primary"),
    jsonGoal(json, "fallback")
  );
});

// src/api/pathing/goals/GoalXZMaintainY.ts
var GoalXZMaintainY = class extends GoalXZ {
  heuristic(x, y, z) {
    const [, py] = resolvePosition(x, y, z);
    return super.heuristic(x, y, z) + GoalYLevel.calculate(getGoalSettings().exploreMaintainY.value, py);
  }
  toString() {
    return `GoalXZ{x=${maybeCensor(this.getX())},z=${maybeCensor(this.getZ())}}`;
  }
  toJSON() {
    return { type: "GoalXZMaintainY", x: this.getX(), z: this.getZ() };
  }
};
registerGoalCodec("GoalXZMaintainY", (json) => {
  return new GoalXZMaintainY(jsonNumber(json, "x"), jsonNumber(json, "z"));
});

// src/api/pathing/goals/GoalPlaceBlock.ts
import { Vec3 } from "vec3";

// src/api/utils/HitResult.ts
var BlockHitResult = class {
  constructor(location, direction, blockPos, inside = false, miss = false) {
    this.location = location;
    this.direction = direction;
    this.blockPos = blockPos;
    this.inside = inside;
    this.miss = miss;
  }
  location;
  direction;
  blockPos;
  inside;
  miss;
  getType() {
    return "BLOCK" /* BLOCK */;
  }
  getLocation() {
    return this.location;
  }
  getDirection() {
    return this.direction;
  }
  getBlockPos() {
    return this.blockPos;
  }
  isInside() {
    return this.inside;
  }
  isMiss() {
    return this.miss;
  }
};
var MissHitResult = class {
  constructor(location) {
    this.location = location;
  }
  location;
  getType() {
    return "MISS" /* MISS */;
  }
  getLocation() {
    return this.location;
  }
};

// src/api/pathing/goals/GoalPlaceBlock.ts
var DEFAULT_RANGE = 3;
var HEAD_HEIGHT = 1.62;
function faceDirections(options) {
  if (options.faces === void 0) {
    return [...Direction.values()];
  }
  return [...options.faces];
}
function shapeFaceCenters(state, faceDir) {
  const centers = [];
  for (const shape of state.getShapes()) {
    if (shape.length !== 6) {
      continue;
    }
    const x1 = shape[0];
    const y1 = shape[1];
    const z1 = shape[2];
    const x2 = shape[3];
    const y2 = shape[4];
    const z2 = shape[5];
    const halfX = (x2 - x1) / 2;
    const halfY = (y2 - y1) / 2;
    const halfZ = (z2 - z1) / 2;
    const cx = (x1 + x2) / 2 + halfX * faceDir.getStepX();
    const cy = (y1 + y2) / 2 + halfY * faceDir.getStepY();
    const cz = (z1 + z2) / 2 + halfZ * faceDir.getStepZ();
    centers.push(new Vec3(cx, cy, cz));
  }
  return centers;
}
var GoalPlaceBlock = class _GoalPlaceBlock {
  x;
  y;
  z;
  range;
  rangeSq;
  LOS;
  faces;
  boundWorld;
  constructor(a, b, c, d) {
    let options;
    if (typeof a === "number") {
      this.x = Math.floor(a);
      this.y = Math.floor(b);
      this.z = Math.floor(c);
      options = d ?? {};
    } else {
      this.x = a.x;
      this.y = a.y;
      this.z = a.z;
      if (b !== void 0 && typeof b.getBlockState === "function") {
        const world = b;
        const explicit = c ?? {};
        options = { ...explicit, world: explicit.world ?? world };
      } else {
        options = b ?? {};
      }
    }
    const range = options.range ?? DEFAULT_RANGE;
    if (!Number.isFinite(range) || range < 0) {
      throw new Error(`Invalid GoalPlaceBlock range: ${String(range)}`);
    }
    this.range = range;
    this.rangeSq = range * range;
    this.LOS = options.LOS ?? true;
    this.faces = faceDirections(options);
    this.boundWorld = options.world ?? null;
  }
  getGoalPos() {
    return new BlockPos(this.x, this.y, this.z);
  }
  withinRange(px, py, pz) {
    const dx = px - this.x;
    const dy = py - this.y;
    const dz = pz - this.z;
    if (dx * dx + dy * dy + dz * dz > this.rangeSq) {
      return false;
    }
    return !(Math.abs(dx) + Math.abs(dy < 0 ? dy + 1 : dy) + Math.abs(dz) < 1);
  }
  isInGoal(x, y, z) {
    const [px, py, pz] = resolvePosition(x, y, z);
    if (this.boundWorld !== null) {
      return this.isInGoalWithWorld(px, py, pz, this.boundWorld);
    }
    return this.withinRange(px, py, pz);
  }
  isInGoalWithWorld(x, y, z, world) {
    if (!this.withinRange(x, y, z)) {
      return false;
    }
    const head = new Vec3(x + 0.5, y + HEAD_HEIGHT, z + 0.5);
    const reach = getGoalSettings().blockReachDistance.value;
    for (const dir of this.faces) {
      const ref = new BlockPos(this.x + dir.getStepX(), this.y + dir.getStepY(), this.z + dir.getStepZ());
      const refState = world.getState(ref.x, ref.y, ref.z);
      if (refState === null || refState.isAir()) {
        continue;
      }
      const faceDir = dir.getOpposite();
      const centers = shapeFaceCenters(refState, faceDir);
      for (const localCenter of centers) {
        const faceCenter = new Vec3(
          ref.x + localCenter.x,
          ref.y + localCenter.y,
          ref.z + localCenter.z
        );
        const delta = faceCenter.minus(head);
        const dist = delta.norm();
        if (dist < 1e-6 || dist > reach) {
          continue;
        }
        if (!this.LOS) {
          return true;
        }
        const endpoint = head.plus(delta.scaled(reach / dist));
        const hit = world.clip(head, endpoint, { block: "outline", fluid: "none" });
        if (hit.getType() !== "BLOCK" /* BLOCK */) {
          continue;
        }
        const blockHit = hit;
        if (blockHit.getBlockPos().equals(ref) && blockHit.getDirection() === faceDir) {
          return true;
        }
      }
    }
    return false;
  }
  heuristic(x, y, z) {
    const [px, py, pz] = resolvePosition(x, y, z);
    const xDiff = px - this.x;
    const yDiff = py - this.y;
    const zDiff = pz - this.z;
    return GoalBlock.calculate(xDiff, yDiff < 0 ? yDiff + 1 : yDiff, zDiff);
  }
  heuristicAtGoal() {
    return 0;
  }
  equals(o) {
    if (this === o) {
      return true;
    }
    if (!(o instanceof _GoalPlaceBlock) || o.constructor !== this.constructor) {
      return false;
    }
    if (this.x !== o.x || this.y !== o.y || this.z !== o.z || this.range !== o.range || this.LOS !== o.LOS || this.faces.length !== o.faces.length) {
      return false;
    }
    for (let i = 0; i < this.faces.length; i++) {
      if (this.faces[i] !== o.faces[i]) {
        return false;
      }
    }
    return true;
  }
  toString() {
    return `GoalPlaceBlock{x=${maybeCensor(this.x)},y=${maybeCensor(this.y)},z=${maybeCensor(this.z)},range=${this.range}}`;
  }
  toJSON() {
    return {
      type: "GoalPlaceBlock",
      x: this.x,
      y: this.y,
      z: this.z,
      range: this.range,
      LOS: this.LOS,
      faces: this.faces.map((face) => face.name)
    };
  }
};
registerGoalCodec("GoalPlaceBlock", (json) => {
  const rawFaces = json.faces;
  let faces;
  if (rawFaces !== void 0) {
    if (!Array.isArray(rawFaces) || rawFaces.some((face) => typeof face !== "string")) {
      throw new Error("Invalid GoalPlaceBlock JSON: faces must be an array of direction names");
    }
    faces = rawFaces.map((name) => {
      const direction = Direction.byName(name);
      if (direction === null) {
        throw new Error(`Invalid GoalPlaceBlock JSON: unknown face direction ${String(name)}`);
      }
      return direction;
    });
  }
  const los = json.LOS;
  if (los !== void 0 && typeof los !== "boolean") {
    throw new Error("Invalid GoalPlaceBlock JSON: LOS must be a boolean");
  }
  const range = json.range === void 0 ? DEFAULT_RANGE : jsonNumber(json, "range");
  return new GoalPlaceBlock(
    new BlockPos(jsonNumber(json, "x"), jsonNumber(json, "y"), jsonNumber(json, "z")),
    {
      range,
      ...los === void 0 ? {} : { LOS: los },
      ...faces === void 0 ? {} : { faces }
    }
  );
});

// src/api/pathing/calc/IPath.ts
var IPath = class {
  postProcess() {
    throw new Error("UnsupportedOperationException");
  }
  length() {
    return this.positions().length;
  }
  getSrc() {
    return this.positions()[0];
  }
  getDest() {
    const pos = this.positions();
    return pos[pos.length - 1];
  }
  ticksRemainingFrom(pathPosition) {
    let sum = 0;
    const movements = this.movements();
    for (let i = pathPosition; i < movements.length; i++) {
      sum += movements[i].getCost();
    }
    return sum;
  }
  cutoffAtLoadedChunks(_bsi) {
    throw new Error("UnsupportedOperationException");
  }
  staticCutoff(_destination) {
    throw new Error("UnsupportedOperationException");
  }
  sanityCheck() {
    const path = this.positions();
    const movements = this.movements();
    if (!this.getSrc().equals(path[0])) {
      throw new Error("Start node does not equal first path element");
    }
    if (!this.getDest().equals(path[path.length - 1])) {
      throw new Error("End node does not equal last path element");
    }
    if (path.length !== movements.length + 1) {
      throw new Error("Size of path array is unexpected");
    }
    const seenSoFar = /* @__PURE__ */ new Set();
    for (let i = 0; i < path.length - 1; i++) {
      const src = path[i];
      const dest = path[i + 1];
      const movement = movements[i];
      if (!src.equals(movement.getSrc())) {
        throw new Error("Path source is not equal to the movement source");
      }
      if (!dest.equals(movement.getDest())) {
        throw new Error("Path destination is not equal to the movement destination");
      }
      const key = `${src.x},${src.y},${src.z}`;
      if (seenSoFar.has(key)) {
        throw new Error("Path doubles back on itself, making a loop");
      }
      seenSoFar.add(key);
    }
  }
};

// src/pathing/path/CutoffPath.ts
var CutoffPath = class extends IPath {
  path;
  movementsList;
  numNodes;
  goal;
  prev;
  constructor(prev, firstPositionToInclude, lastPositionToInclude) {
    super();
    let from = firstPositionToInclude;
    let to = lastPositionToInclude;
    if (to === void 0) {
      from = 0;
      to = firstPositionToInclude;
    }
    this.prev = prev;
    this.path = prev.positions().slice(from, to + 1);
    this.movementsList = prev.movements().slice(from, to);
    this.numNodes = prev.getNumNodesConsidered();
    this.goal = prev.getGoal();
    this.sanityCheck();
  }
  cutoffAtLoadedChunks(bsi) {
    return this.prev.cutoffAtLoadedChunks(bsi);
  }
  staticCutoff(destination) {
    return this.prev.staticCutoff(destination);
  }
  getGoal() {
    return this.goal;
  }
  movements() {
    return this.movementsList;
  }
  positions() {
    return this.path;
  }
  getNumNodesConsidered() {
    return this.numNodes;
  }
};

// src/utils/pathing/PathBase.ts
var PathBase = class extends IPath {
  /** World view for world-aware goal checks when this path has one. */
  goalWorld() {
    return null;
  }
  cutoffAtLoadedChunks(bsi0) {
    const settings = this.settings();
    if (settings === null || !settings.cutoffAtLoadBoundary.value) {
      return this;
    }
    const bsi = bsi0;
    const positions = this.positions();
    for (let i = 0; i < positions.length; i++) {
      const pos = positions[i];
      if (!bsi.worldContainsLoadedChunk(pos.x, pos.z)) {
        return new CutoffPath(this, i);
      }
    }
    return this;
  }
  staticCutoff(destination) {
    const settings = this.settings();
    if (settings === null) {
      return this;
    }
    const min = settings.pathCutoffMinimumLength.value;
    if (this.length() < min) {
      return this;
    }
    if (destination === null || goalIsInGoal(destination, this.getDest().x, this.getDest().y, this.getDest().z, this.goalWorld())) {
      return this;
    }
    const factor = settings.pathCutoffFactor.value;
    const newLength = Math.trunc((this.length() - min) * factor) + min - 1;
    return new CutoffPath(this, newLength);
  }
};

// src/pathing/calc/PathNode.ts
var PathNode = class {
  /** The position of this node */
  x;
  y;
  z;
  /** Cached, should always be equal to goal.heuristic(pos) */
  estimatedCostToGoal;
  /** Total cost of getting from start to here. Mutable and changed by PathFinder */
  cost;
  /** Should always be equal to estimatedCosttoGoal + cost. Mutable and changed by PathFinder */
  combinedCost;
  /** In the graph search, what previous node contributed to the cost */
  previous;
  /** Where is this node in the array flattenization of the binary heap? Needed for decrease-key operations. */
  heapPosition;
  /**
   * The favoring multiplier for edges INTO this node (favoring is keyed on destination only),
   * looked up once when the node is first reached instead of once per incoming edge. 0 means
   * not looked up yet.
   */
  favor;
  constructor(x, y, z, goal) {
    this.previous = null;
    this.cost = Number.POSITIVE_INFINITY;
    this.estimatedCostToGoal = goal.heuristic(x, y, z);
    if (Number.isNaN(this.estimatedCostToGoal)) {
      throw new Error(
        `${String(goal)} calculated implausible heuristic NaN at ${maybeCensor(x)} ${maybeCensor(y)} ${maybeCensor(z)}`
      );
    }
    this.combinedCost = 0;
    this.heapPosition = -1;
    this.favor = 0;
    this.x = x;
    this.y = y;
    this.z = z;
  }
  isOpen() {
    return this.heapPosition !== -1;
  }
  equals(other) {
    return this.x === other.x && this.y === other.y && this.z === other.z;
  }
};

// src/api/utils/BetterBlockPos.ts
var NUM_X_BITS = 26;
var NUM_Z_BITS = NUM_X_BITS;
var NUM_Y_BITS = 64 - NUM_X_BITS - NUM_Z_BITS;
var Y_SHIFT = NUM_Z_BITS;
var X_SHIFT = Y_SHIFT + NUM_Y_BITS;
var X_MASK = (1n << BigInt(NUM_X_BITS)) - 1n;
var Y_MASK = (1n << BigInt(NUM_Y_BITS)) - 1n;
var Z_MASK = (1n << BigInt(NUM_Z_BITS)) - 1n;
var BetterBlockPos = class _BetterBlockPos extends BlockPos {
  static ORIGIN = new _BetterBlockPos(0, 0, 0);
  constructor(x, y, z) {
    super(x, y, z);
  }
  /**
   * Like constructor but returns null if pos is null, good if you just need to possibly censor coordinates
   */
  static from(pos) {
    if (pos === null) {
      return null;
    }
    return new _BetterBlockPos(pos);
  }
  static longHash(posOrX, y, z) {
    if (posOrX instanceof _BetterBlockPos) {
      return _BetterBlockPos.longHashRaw(posOrX.x, posOrX.y, posOrX.z);
    }
    return _BetterBlockPos.longHashRaw(posOrX, y, z);
  }
  static longHashRaw(x, y, z) {
    let hash = 3241n;
    hash = 3457689n * hash + BigInt(x);
    hash = 8734625n * hash + BigInt(y);
    hash = 2873465n * hash + BigInt(z);
    return BigInt.asIntN(64, hash);
  }
  equals(o) {
    if (o === null || o === void 0) {
      return false;
    }
    if (o instanceof _BetterBlockPos) {
      return o.x === this.x && o.y === this.y && o.z === this.z;
    }
    if (!(o instanceof BlockPos)) {
      return false;
    }
    return o.getX() === this.x && o.getY() === this.y && o.getZ() === this.z;
  }
  above(n = 1) {
    return n === 0 ? this : new _BetterBlockPos(this.x, this.y + n, this.z);
  }
  below(n = 1) {
    return n === 0 ? this : new _BetterBlockPos(this.x, this.y - n, this.z);
  }
  relative(dir, dist = 1) {
    if (dist === 0) {
      return this;
    }
    return new _BetterBlockPos(
      this.x + dir.getStepX() * dist,
      this.y + dir.getStepY() * dist,
      this.z + dir.getStepZ() * dist
    );
  }
  north(n = 1) {
    return n === 0 ? this : new _BetterBlockPos(this.x, this.y, this.z - n);
  }
  south(n = 1) {
    return n === 0 ? this : new _BetterBlockPos(this.x, this.y, this.z + n);
  }
  east(n = 1) {
    return n === 0 ? this : new _BetterBlockPos(this.x + n, this.y, this.z);
  }
  west(n = 1) {
    return n === 0 ? this : new _BetterBlockPos(this.x - n, this.y, this.z);
  }
  distanceSq(to) {
    const dx = this.x - to.x;
    const dy = this.y - to.y;
    const dz = this.z - to.z;
    return dx * dx + dy * dy + dz * dz;
  }
  distanceTo(to) {
    const dx = this.x - to.x;
    const dy = this.y - to.y;
    const dz = this.z - to.z;
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }
  toString() {
    return `BetterBlockPos{x=${this.x},y=${this.y},z=${this.z}}`;
  }
  static serializeToLong(x, y, z) {
    const packed = (BigInt(x) & X_MASK) << BigInt(X_SHIFT) | (BigInt(y) & Y_MASK) << BigInt(Y_SHIFT) | BigInt(z) & Z_MASK;
    return BigInt.asIntN(64, packed);
  }
  static deserializeFromLong(serialized) {
    const signed = BigInt.asIntN(64, serialized);
    const x = Number(BigInt.asIntN(NUM_X_BITS, signed >> BigInt(X_SHIFT)));
    const y = Number(BigInt.asIntN(NUM_Y_BITS, signed >> BigInt(Y_SHIFT)));
    const z = Number(BigInt.asIntN(NUM_Z_BITS, signed));
    return new _BetterBlockPos(x, y, z);
  }
};

// src/utils/pathing/MutableMoveResult.ts
var MutableMoveResult = class {
  x = 0;
  y = 0;
  z = 0;
  cost = COST_INF;
  constructor() {
    this.reset();
  }
  reset() {
    this.x = 0;
    this.y = 0;
    this.z = 0;
    this.cost = COST_INF;
  }
};

// src/api/pathing/movement/MovementStatus.ts
var MovementStatus = class _MovementStatus {
  static PREPPING = new _MovementStatus("PREPPING", false);
  static WAITING = new _MovementStatus("WAITING", false);
  static RUNNING = new _MovementStatus("RUNNING", false);
  static SUCCESS = new _MovementStatus("SUCCESS", true);
  static UNREACHABLE = new _MovementStatus("UNREACHABLE", true);
  static FAILED = new _MovementStatus("FAILED", true);
  static CANCELED = new _MovementStatus("CANCELED", true);
  static VALUES = [
    _MovementStatus.PREPPING,
    _MovementStatus.WAITING,
    _MovementStatus.RUNNING,
    _MovementStatus.SUCCESS,
    _MovementStatus.UNREACHABLE,
    _MovementStatus.FAILED,
    _MovementStatus.CANCELED
  ];
  name;
  complete;
  constructor(name, complete) {
    this.name = name;
    this.complete = complete;
  }
  isComplete() {
    return this.complete;
  }
  toString() {
    return this.name;
  }
  static values() {
    return _MovementStatus.VALUES;
  }
};

// src/pathing/movement/MovementState.ts
var MovementTarget = class {
  /**
   * Yaw and pitch angles that must be matched
   */
  rotation;
  /**
   * Whether or not this target must force rotations.
   * true if we're trying to place or break blocks, false if we're trying to look at the movement location
   */
  forceRotations;
  constructor(rotation = null, forceRotations = false) {
    this.rotation = rotation;
    this.forceRotations = forceRotations;
  }
  getRotation() {
    return this.rotation;
  }
  hasToForceRotations() {
    return this.forceRotations;
  }
};
var MovementState = class {
  static MovementTarget = MovementTarget;
  status;
  target = new MovementTarget();
  inputState = /* @__PURE__ */ new Map();
  setStatus(status) {
    this.status = status;
    return this;
  }
  getStatus() {
    return this.status;
  }
  getTarget() {
    return this.target;
  }
  setTarget(target) {
    this.target = target;
    return this;
  }
  setInput(input, forced) {
    this.inputState.set(input, forced);
    return this;
  }
  getInputStates() {
    return this.inputState;
  }
};

// src/api/utils/Rotation.ts
var Rotation = class _Rotation {
  /** The yaw angle of this Rotation */
  yaw;
  /** The pitch angle of this Rotation */
  pitch;
  constructor(yaw, pitch) {
    this.yaw = yaw;
    this.pitch = pitch;
    if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) {
      throw new Error(`${yaw} ${pitch}`);
    }
  }
  /**
   * @return The yaw of this rotation
   */
  getYaw() {
    return this.yaw;
  }
  /**
   * @return The pitch of this rotation
   */
  getPitch() {
    return this.pitch;
  }
  /**
   * Adds the yaw/pitch of the specified rotations to this
   * rotation's yaw/pitch, and returns the result.
   */
  add(other) {
    return new _Rotation(this.yaw + other.yaw, this.pitch + other.pitch);
  }
  /**
   * Subtracts the yaw/pitch of the specified rotations from this
   * rotation's yaw/pitch, and returns the result.
   */
  subtract(other) {
    return new _Rotation(this.yaw - other.yaw, this.pitch - other.pitch);
  }
  /**
   * @return A copy of this rotation with the pitch clamped
   */
  clamp() {
    return new _Rotation(this.yaw, _Rotation.clampPitch(this.pitch));
  }
  /**
   * @return A copy of this rotation with the yaw normalized
   */
  normalize() {
    return new _Rotation(_Rotation.normalizeYaw(this.yaw), this.pitch);
  }
  /**
   * @return A copy of this rotation with the pitch clamped and the yaw normalized
   */
  normalizeAndClamp() {
    return new _Rotation(_Rotation.normalizeYaw(this.yaw), _Rotation.clampPitch(this.pitch));
  }
  withYaw(yaw) {
    return new _Rotation(yaw, this.pitch);
  }
  withPitch(pitch) {
    return new _Rotation(this.yaw, pitch);
  }
  /**
   * Is really close to
   *
   * @param other another rotation
   * @return are they really close
   */
  isReallyCloseTo(other) {
    return this.yawIsReallyClose(other) && Math.abs(this.pitch - other.pitch) < 0.01;
  }
  yawIsReallyClose(other) {
    const yawDiff = Math.abs(_Rotation.normalizeYaw(this.yaw) - _Rotation.normalizeYaw(other.yaw));
    return yawDiff < 0.01 || yawDiff > 359.99;
  }
  equals(o) {
    if (this === o) {
      return true;
    }
    if (!(o instanceof _Rotation)) {
      return false;
    }
    return this.yaw === o.yaw && this.pitch === o.pitch;
  }
  /**
   * Clamps the specified pitch value between -90 and 90.
   *
   * @param pitch The input pitch
   * @return The clamped pitch
   */
  static clampPitch(pitch) {
    return Math.max(-90, Math.min(90, pitch));
  }
  /**
   * Normalizes the specified yaw value between -180 and 180.
   *
   * @param yaw The input yaw
   * @return The normalized yaw
   */
  static normalizeYaw(yaw) {
    let newYaw = yaw % 360;
    if (newYaw < -180) {
      newYaw += 360;
    }
    if (newYaw > 180) {
      newYaw -= 360;
    }
    return newYaw;
  }
  /**
   * Gets the distance between a starting yaw and an offset yaw.
   * Distance can be negative if the offset yaw is behind of the starting yaw.
   *
   * @param yaw The initial yaw
   * @param offsetYaw The offset yaw
   * @return The distance between the yaws
   */
  static yawDistanceFromOffset(yaw, offsetYaw) {
    if (yaw > 0 !== offsetYaw > 0 && (yaw > 90 || yaw < -90) !== (offsetYaw > 90 || offsetYaw < -90)) {
      if (yaw < 0) {
        return 360 + (yaw - offsetYaw);
      } else {
        return 360 - (yaw - offsetYaw);
      }
    } else {
      return yaw - offsetYaw;
    }
  }
  toString() {
    return `Yaw: ${this.yaw}, Pitch: ${this.pitch}`;
  }
};

// src/utils/RotationUtils.ts
import { Vec3 as Vec34 } from "vec3";

// src/utils/RayTraceUtils.ts
import { Vec3 as Vec32 } from "vec3";
function worldOfEntity(entity) {
  if (typeof entity.level === "function") return entity.level();
  if (typeof entity.getLevel === "function") return entity.getLevel();
  if (typeof entity.getWorld === "function") return entity.getWorld();
  if (entity.world !== void 0) return entity.world;
  throw new Error("RayTraceUtils.rayTraceTowards: entity does not expose its world; use the (ctx, ...) or (world, entity, ...) overload");
}
var RayTraceUtils = class _RayTraceUtils {
  constructor() {
  }
  static rayTraceTowards(source, entityOrRotation, rotationOrReach, blockReachDistanceOrSneak, maybeWouldSneak) {
    let world;
    let entity;
    let rotation;
    let blockReachDistance;
    let wouldSneak;
    const maybeContext = source;
    if (typeof maybeContext.player === "function" && typeof maybeContext.world === "function") {
      const ctx = source;
      world = ctx.world();
      entity = ctx.player();
      rotation = entityOrRotation;
      blockReachDistance = rotationOrReach;
      wouldSneak = typeof blockReachDistanceOrSneak === "boolean" ? blockReachDistanceOrSneak : false;
    } else if (typeof source.getEyePosition === "function") {
      entity = source;
      world = worldOfEntity(entity);
      rotation = entityOrRotation;
      blockReachDistance = rotationOrReach;
      wouldSneak = typeof blockReachDistanceOrSneak === "boolean" ? blockReachDistanceOrSneak : false;
    } else {
      world = source;
      entity = entityOrRotation;
      rotation = rotationOrReach;
      blockReachDistance = blockReachDistanceOrSneak;
      wouldSneak = maybeWouldSneak ?? false;
    }
    const start = wouldSneak ? _RayTraceUtils.inferSneakingEyePosition(entity) : entity.getEyePosition(1);
    const direction = RotationUtils.calcLookDirectionFromRotation(rotation);
    const end = start.offset(
      direction.x * blockReachDistance,
      direction.y * blockReachDistance,
      direction.z * blockReachDistance
    );
    return world.clip(start, end, { block: "outline", fluid: "none" });
  }
  static inferSneakingEyePosition(entity) {
    return new Vec32(entity.getX(), entity.getY() + entity.getEyeHeight("crouching"), entity.getZ());
  }
};

// src/utils/VecUtils.ts
import { Vec3 as Vec33 } from "vec3";
function positionOf(entity) {
  const value = entity.position;
  return typeof value === "function" ? value.call(entity) : value;
}
var VecUtils = class _VecUtils {
  constructor() {
  }
  /**
   * Calculates the center of the block at the specified position's bounding box
   *
   * @param world The world that the block is in, used to provide the bounding box
   * @param pos   The block position
   * @return The center of the block's bounding box
   * @see #getBlockPosCenter(BlockPos)
   */
  static calculateBlockCenter(world, pos) {
    if (pos instanceof BetterBlockPos) {
      pos = new BlockPos(pos.getX(), pos.getY(), pos.getZ());
    }
    const state = world.getBlockState(pos);
    const shape = state.getShapes();
    if (shape.length === 0) {
      return _VecUtils.getBlockPosCenter(pos);
    }
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let minZ = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    let maxZ = Number.NEGATIVE_INFINITY;
    for (const box of shape) {
      if (box.length !== 6) {
        throw new Error(`Invalid shape box ${state} ${pos} ${JSON.stringify(shape)}`);
      }
      minX = Math.min(minX, box[0], box[3]);
      minY = Math.min(minY, box[1], box[4]);
      minZ = Math.min(minZ, box[2], box[5]);
      maxX = Math.max(maxX, box[0], box[3]);
      maxY = Math.max(maxY, box[1], box[4]);
      maxZ = Math.max(maxZ, box[2], box[5]);
    }
    let xDiff = (minX + maxX) / 2;
    let yDiff = (minY + maxY) / 2;
    let zDiff = (minZ + maxZ) / 2;
    if (Number.isNaN(xDiff) || Number.isNaN(yDiff) || Number.isNaN(zDiff)) {
      throw new Error(`IllegalStateException: ${state.getName()}#${state.stateId} ${pos} ${JSON.stringify(shape)}`);
    }
    if (isBaseFireBlock(state)) {
      yDiff = 0;
    }
    return new Vec33(
      pos.getX() + xDiff,
      pos.getY() + yDiff,
      pos.getZ() + zDiff
    );
  }
  /**
   * Gets the assumed center position of the given block position.
   * This is done by adding 0.5 to the X, Y, and Z axes.
   *
   * @param pos The block position
   * @return The assumed center of the position
   * @see #calculateBlockCenter(WorldLike, BlockPos)
   */
  static getBlockPosCenter(pos) {
    return new Vec33(pos.getX() + 0.5, pos.getY() + 0.5, pos.getZ() + 0.5);
  }
  /**
   * Gets the distance from the specified position to the assumed center of the specified block position.
   *
   * @param pos The block position
   * @param x   The x pos
   * @param y   The y pos
   * @param z   The z pos
   * @return The distance from the assumed block center to the position
   * @see #getBlockPosCenter(BlockPos)
   */
  static distanceToCenter(pos, x, y, z) {
    const xdiff = pos.getX() + 0.5 - x;
    const ydiff = pos.getY() + 0.5 - y;
    const zdiff = pos.getZ() + 0.5 - z;
    return Math.sqrt(xdiff * xdiff + ydiff * ydiff + zdiff * zdiff);
  }
  /**
   * Gets the distance from the specified entity's position to the assumed
   * center of the specified block position.
   *
   * @param entity The entity
   * @param pos    The block position
   * @return The distance from the entity to the block's assumed center
   * @see #getBlockPosCenter(BlockPos)
   */
  static entityDistanceToCenter(entity, pos) {
    const position = positionOf(entity);
    return _VecUtils.distanceToCenter(pos, position.x, position.y, position.z);
  }
  /**
   * Gets the distance from the specified entity's position to the assumed
   * center of the specified block position, ignoring the Y axis.
   *
   * @param entity The entity
   * @param pos    The block position
   * @return The horizontal distance from the entity to the block's assumed center
   * @see #getBlockPosCenter(BlockPos)
   */
  static entityFlatDistanceToCenter(entity, pos) {
    const position = positionOf(entity);
    return _VecUtils.distanceToCenter(pos, position.x, pos.getY() + 0.5, position.z);
  }
};

// src/utils/RotationUtils.ts
function settingsFor(ctx) {
  return ctx.settings?.() ?? new Settings();
}
function peekRotation(ctx, rotation) {
  const provider = ctx;
  if (typeof provider.aimProcessor === "function") {
    return provider.aimProcessor().peekRotation(rotation);
  }
  return rotation;
}
var RotationUtils = class _RotationUtils {
  /**
   * Constant that a degree value is multiplied by to get the equivalent radian value
   */
  static DEG_TO_RAD = Math.PI / 180;
  static DEG_TO_RAD_F = Math.PI / 180;
  /**
   * Constant that a radian value is multiplied by to get the equivalent degree value
   */
  static RAD_TO_DEG = 180 / Math.PI;
  static RAD_TO_DEG_F = 180 / Math.PI;
  /**
   * Offsets from the root block position to the center of each side.
   */
  static BLOCK_SIDE_MULTIPLIERS = [
    new Vec34(0.5, 0, 0.5),
    // Down
    new Vec34(0.5, 1, 0.5),
    // Up
    new Vec34(0.5, 0.5, 0),
    // North
    new Vec34(0.5, 0.5, 1),
    // South
    new Vec34(0, 0.5, 0.5),
    // West
    new Vec34(1, 0.5, 0.5)
    // East
  ];
  constructor() {
  }
  /**
   * Calculates the rotation from BlockPos<sub>dest</sub> to BlockPos<sub>orig</sub>
   *
   * @param orig The origin position
   * @param dest The destination position
   * @return The rotation from the origin to the destination
   */
  static calcRotationFromCoords(orig, dest) {
    return _RotationUtils.calcRotationFromVec3d(
      new Vec34(orig.getX(), orig.getY(), orig.getZ()),
      new Vec34(dest.getX(), dest.getY(), dest.getZ())
    );
  }
  /**
   * Wraps the target angles to a relative value from the current angles. This is done by
   * subtracting the current from the target, normalizing it, and then adding the current
   * angles back to it.
   *
   * @param current The current angles
   * @param target  The target angles
   * @return The wrapped angles
   */
  static wrapAnglesToRelative(current, target) {
    if (current.yawIsReallyClose(target)) {
      return new Rotation(current.getYaw(), target.getPitch());
    }
    return target.subtract(current).normalize().add(current);
  }
  static calcRotationFromVec3d(orig, dest, current) {
    const delta = [orig.x - dest.x, orig.y - dest.y, orig.z - dest.z];
    const yaw = Math.atan2(delta[0], -delta[2]);
    const dist = Math.sqrt(delta[0] * delta[0] + delta[2] * delta[2]);
    const pitch = Math.atan2(delta[1], dist);
    const raw = new Rotation(
      yaw * _RotationUtils.RAD_TO_DEG,
      pitch * _RotationUtils.RAD_TO_DEG
    );
    if (current === void 0) {
      return raw;
    }
    return _RotationUtils.wrapAnglesToRelative(current, raw);
  }
  /**
   * Calculates the look vector for the specified yaw/pitch rotations.
   *
   * @param rotation The input rotation
   * @return Look vector for the rotation
   */
  static calcLookDirectionFromRotation(rotation) {
    const flatZ = Math.cos(-rotation.getYaw() * _RotationUtils.DEG_TO_RAD_F - Math.PI);
    const flatX = Math.sin(-rotation.getYaw() * _RotationUtils.DEG_TO_RAD_F - Math.PI);
    const pitchBase = -Math.cos(-rotation.getPitch() * _RotationUtils.DEG_TO_RAD_F);
    const pitchHeight = Math.sin(-rotation.getPitch() * _RotationUtils.DEG_TO_RAD_F);
    return new Vec34(flatX * pitchBase, pitchHeight, flatZ * pitchBase);
  }
  /** @deprecated use calcLookDirectionFromRotation */
  static calcVec3dFromRotation(rotation) {
    return _RotationUtils.calcLookDirectionFromRotation(rotation);
  }
  static reachable(ctx, pos, distanceOrSneak, wouldSneakArg) {
    if (typeof distanceOrSneak === "boolean") {
      return _RotationUtils.reachableInternal(
        ctx,
        pos,
        ctx.playerController().getBlockReachDistance(),
        distanceOrSneak
      );
    }
    const blockReachDistance = distanceOrSneak ?? ctx.playerController().getBlockReachDistance();
    return _RotationUtils.reachableInternal(ctx, pos, blockReachDistance, wouldSneakArg ?? false);
  }
  static reachableInternal(ctx, pos, blockReachDistance, wouldSneak) {
    if (pos instanceof BetterBlockPos) {
      pos = new BlockPos(pos.getX(), pos.getY(), pos.getZ());
    }
    if (settingsFor(ctx).remainWithExistingLookDirection.value && ctx.isLookingAt(pos)) {
      const hypothetical = ctx.playerRotations().add(new Rotation(0, 1e-4));
      if (_RotationUtils.staysOnBlock(ctx, pos, hypothetical, blockReachDistance, wouldSneak)) {
        return hypothetical;
      }
    }
    let possibleRotation = _RotationUtils.reachableCenter(ctx, pos, blockReachDistance, wouldSneak);
    if (possibleRotation !== null) {
      return possibleRotation;
    }
    const state = ctx.world().getBlockState(pos);
    let shapes = state.getOutlineShapes();
    if (shapes.length === 0) {
      shapes = [[0, 0, 0, 1, 1, 1]];
    }
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let minZ = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    let maxZ = Number.NEGATIVE_INFINITY;
    for (const box of shapes) {
      minX = Math.min(minX, box[0], box[3]);
      minY = Math.min(minY, box[1], box[4]);
      minZ = Math.min(minZ, box[2], box[5]);
      maxX = Math.max(maxX, box[0], box[3]);
      maxY = Math.max(maxY, box[1], box[4]);
      maxZ = Math.max(maxZ, box[2], box[5]);
    }
    for (const sideOffset of _RotationUtils.BLOCK_SIDE_MULTIPLIERS) {
      const xDiff = minX * sideOffset.x + maxX * (1 - sideOffset.x);
      const yDiff = minY * sideOffset.y + maxY * (1 - sideOffset.y);
      const zDiff = minZ * sideOffset.z + maxZ * (1 - sideOffset.z);
      possibleRotation = _RotationUtils.reachableOffset(
        ctx,
        pos,
        new Vec34(pos.getX() + xDiff, pos.getY() + yDiff, pos.getZ() + zDiff),
        blockReachDistance,
        wouldSneak
      );
      if (possibleRotation !== null) {
        return possibleRotation;
      }
    }
    return null;
  }
  /**
   * Determines if the specified entity is able to reach the specified block with
   * the given offsetted position. The return type will be null if the entity is
   * unable to reach the block with the offset applied.
   *
   * @param ctx                Context for the viewing entity
   * @param pos                The target block position
   * @param offsetPos          The position of the block with the offset applied.
   * @param blockReachDistance The block reach distance of the entity
   * @return The optional rotation
   */
  static reachableOffset(ctx, pos, offsetPos, blockReachDistance, wouldSneak) {
    const eyes = wouldSneak ? RayTraceUtils.inferSneakingEyePosition(ctx.player()) : ctx.player().getEyePosition(1);
    const rotation = _RotationUtils.calcRotationFromVec3d(eyes, offsetPos, ctx.playerRotations());
    return _RotationUtils.staysOnBlock(ctx, pos, rotation, blockReachDistance, wouldSneak) ? rotation : null;
  }
  /**
   * Aiming at the edge of a block, or at one that's only just in range, random looking makes us hit it on some ticks and
   * miss it on others, and breaking it starts over every time we miss. So don't only check the rotation we'd get this
   * tick, but also the furthest random looking can turn us to either side.
   */
  static staysOnBlock(ctx, pos, rotation, blockReachDistance, wouldSneak) {
    const actualRotation = peekRotation(ctx, rotation);
    const settings = settingsFor(ctx);
    const maxOffset = new Rotation(
      (settings.randomLooking.value + settings.randomLooking113.value) / 2,
      0
    );
    return _RotationUtils.hitsBlock(ctx, pos, actualRotation, blockReachDistance, wouldSneak) && _RotationUtils.hitsBlock(ctx, pos, rotation.add(maxOffset), blockReachDistance, wouldSneak) && _RotationUtils.hitsBlock(ctx, pos, rotation.subtract(maxOffset), blockReachDistance, wouldSneak);
  }
  static hitsBlock(ctx, pos, rotation, blockReachDistance, wouldSneak) {
    const result = RayTraceUtils.rayTraceTowards(ctx, rotation, blockReachDistance, wouldSneak);
    if (result.getType() !== "BLOCK" /* BLOCK */) {
      return false;
    }
    const hit = result.getBlockPos();
    return hit.equals(pos) || isBaseFireBlock(ctx.world().getBlockState(pos)) && hit.equals(pos.below());
  }
  /**
   * Determines if the specified entity is able to reach the specified block where it is
   * looking at the direct center of it's hitbox.
   *
   * @param ctx                Context for the viewing entity
   * @param pos                The target block position
   * @param blockReachDistance The block reach distance of the entity
   * @return The optional rotation
   */
  static reachableCenter(ctx, pos, blockReachDistance, wouldSneak) {
    return _RotationUtils.reachableOffset(
      ctx,
      pos,
      VecUtils.calculateBlockCenter(ctx.world(), pos),
      blockReachDistance,
      wouldSneak
    );
  }
};

// src/utils/BetterWorldBorder.ts
var BetterWorldBorder = class {
  minX;
  maxX;
  minZ;
  maxZ;
  constructor(border) {
    this.minX = border.getMinX();
    this.maxX = border.getMaxX();
    this.minZ = border.getMinZ();
    this.maxZ = border.getMaxZ();
  }
  entirelyContains(x, z) {
    return x >= this.minX && x + 1 <= this.maxX && z >= this.minZ && z + 1 <= this.maxZ;
  }
  canPlaceAt(x, z) {
    return x > this.minX && x + 1 < this.maxX && z > this.minZ && z + 1 < this.maxZ;
  }
};

// src/utils/BlockStateInterface.ts
var AIR = BlockState.fromStateId(0);
var CACHE_LIMIT = 65536;
var VANILLA_DEFAULT_WORLD_BORDER = {
  getMinX: () => -29999984,
  getMaxX: () => 29999984,
  getMinZ: () => -29999984,
  getMaxZ: () => 29999984
};
var BlockStateInterface = class _BlockStateInterface {
  minY;
  maxY;
  height;
  worldBorder;
  loaded;
  worldData;
  useTheRealWorld;
  prevRegion = null;
  cache = null;
  constructor(loaded, worldData = null, options = {}) {
    this.loaded = loaded;
    this.worldData = worldData;
    this.useTheRealWorld = options.useTheRealWorld ?? true;
    this.worldBorder = new BetterWorldBorder(options.worldBorder ?? VANILLA_DEFAULT_WORLD_BORDER);
    this.minY = loaded.minY;
    this.height = loaded.height;
    this.maxY = this.minY + this.height - 1;
  }
  /** Start memoizing block lookups for the current search (upstream claimCache). */
  claimCache() {
    if (this.cache === null) {
      this.cache = /* @__PURE__ */ new Map();
    }
  }
  releaseCache() {
    this.cache = null;
  }
  get0(x, y, z) {
    if (y < this.minY || y > this.maxY) {
      return AIR;
    }
    const cache = this.cache;
    if (cache !== null) {
      const key = BlockPos.asLong(x, y, z);
      const hit = cache.get(key);
      if (hit !== void 0) {
        return hit;
      }
      const state = this.getUncached(x, y, z);
      if (cache.size < CACHE_LIMIT) {
        cache.set(key, state);
      }
      return state;
    }
    return this.getUncached(x, y, z);
  }
  get0Pos(pos) {
    return this.get0(pos.x, pos.y, pos.z);
  }
  getUncached(x, y, z) {
    if (this.useTheRealWorld) {
      const state2 = this.loaded.getState(x, y, z);
      if (state2 !== null) {
        return state2;
      }
    }
    const region = this.getRegion(x >> 9, z >> 9);
    if (region === null) {
      return AIR;
    }
    const state = region.getBlock(x & 511, y, z & 511);
    return state ?? AIR;
  }
  worldContainsLoadedChunk(blockX, blockZ) {
    return this.loaded.hasChunk(blockX >> 4, blockZ >> 4);
  }
  isLoaded(x, z) {
    if (this.loaded.hasChunk(x >> 4, z >> 4)) {
      return true;
    }
    const region = this.getRegion(x >> 9, z >> 9);
    return region !== null && region.isCached(x & 511, z & 511);
  }
  getRegion(regionX, regionZ) {
    const prev = this.prevRegion;
    if (prev !== null && prev.getX() === regionX && prev.getZ() === regionZ) {
      return prev;
    }
    if (this.worldData === null) {
      return null;
    }
    const region = this.worldData.getCachedWorld().getRegion(regionX, regionZ);
    if (region !== null) {
      this.prevRegion = region;
    }
    return region;
  }
  /** Fresh interface over the player's current world (upstream `new BlockStateInterface(ctx)`). */
  static get(ctx, pos) {
    return new _BlockStateInterface(ctx.world(), ctx.worldData(), {
      useTheRealWorld: !(ctx.settings?.().pathThroughCachedOnly?.value ?? false),
      worldBorder: ctx.world().getWorldBorder?.()
    }).get0(pos.x, pos.y, pos.z);
  }
  static getBlock(ctx, pos) {
    return _BlockStateInterface.get(ctx, pos).getBlock();
  }
};

// src/api/utils/AABB.ts
import { Vec3 as Vec35 } from "vec3";
var AABB = class _AABB {
  constructor(minX, minY, minZ, maxX, maxY, maxZ) {
    this.minX = minX;
    this.minY = minY;
    this.minZ = minZ;
    this.maxX = maxX;
    this.maxY = maxY;
    this.maxZ = maxZ;
  }
  minX;
  minY;
  minZ;
  maxX;
  maxY;
  maxZ;
  intersects(other) {
    return this.minX < other.maxX && this.maxX > other.minX && this.minY < other.maxY && this.maxY > other.minY && this.minZ < other.maxZ && this.maxZ > other.minZ;
  }
  contains(x, y, z) {
    return x >= this.minX && x <= this.maxX && y >= this.minY && y <= this.maxY && z >= this.minZ && z <= this.maxZ;
  }
  getCenter() {
    return new Vec35(
      (this.minX + this.maxX) / 2,
      (this.minY + this.maxY) / 2,
      (this.minZ + this.maxZ) / 2
    );
  }
  inflate(dxOrVec, dy, dz) {
    const x = typeof dxOrVec === "number" ? dxOrVec : dxOrVec.x;
    const y = typeof dxOrVec === "number" ? dy ?? dxOrVec : dxOrVec.y;
    const z = typeof dxOrVec === "number" ? dz ?? dxOrVec : dxOrVec.z;
    return new _AABB(
      this.minX - x,
      this.minY - y,
      this.minZ - z,
      this.maxX + x,
      this.maxY + y,
      this.maxZ + z
    );
  }
  expandTowards(xOrVec, y, z) {
    const dx = typeof xOrVec === "number" ? xOrVec : xOrVec.x;
    const dy = typeof xOrVec === "number" ? y : xOrVec.y;
    const dz = typeof xOrVec === "number" ? z : xOrVec.z;
    let minX = this.minX;
    let minY = this.minY;
    let minZ = this.minZ;
    let maxX = this.maxX;
    let maxY = this.maxY;
    let maxZ = this.maxZ;
    if (dx < 0) minX += dx;
    else if (dx > 0) maxX += dx;
    if (dy < 0) minY += dy;
    else if (dy > 0) maxY += dy;
    if (dz < 0) minZ += dz;
    else if (dz > 0) maxZ += dz;
    return new _AABB(minX, minY, minZ, maxX, maxY, maxZ);
  }
  move(xOrVec, y, z) {
    const dx = typeof xOrVec === "number" ? xOrVec : xOrVec.x;
    const dy = typeof xOrVec === "number" ? y : xOrVec.y;
    const dz = typeof xOrVec === "number" ? z : xOrVec.z;
    return new _AABB(
      this.minX + dx,
      this.minY + dy,
      this.minZ + dz,
      this.maxX + dx,
      this.maxY + dy,
      this.maxZ + dz
    );
  }
  /** Value equality matching Java AABB#equals (for SolverContext comparison). */
  equals(other) {
    return this.minX === other.minX && this.minY === other.minY && this.minZ === other.minZ && this.maxX === other.maxX && this.maxY === other.maxY && this.maxZ === other.maxZ;
  }
};

// src/pathing/movement/MovementHelper.ts
import { Vec3 as Vec36 } from "vec3";

// src/api/utils/MobEffects.ts
var MobEffects = {
  DIG_SPEED: "Haste",
  DIG_SLOWDOWN: "MiningFatigue",
  JUMP: "JumpBoost",
  SLOW_FALLING: "SlowFalling",
  LEVITATION: "Levitation",
  CONDUIT_POWER: "ConduitPower",
  DOLPHINS_GRACE: "DolphinsGrace",
  SPEED: "Speed",
  SLOWNESS: "Slowness"
};

// src/utils/ToolSet.ts
var diggableBlockCache = /* @__PURE__ */ new Map();
var registryItemsByName = null;
function getDiggableBlock(state) {
  const cached = diggableBlockCache.get(state.stateId);
  if (cached !== void 0) {
    return cached;
  }
  const block = createBlockForStateId(state.stateId);
  diggableBlockCache.set(state.stateId, block);
  return block;
}
function maxDurabilityFromRegistry(itemName) {
  if (registryItemsByName === null) {
    registryItemsByName = registry.itemsByName;
  }
  return registryItemsByName[normalizeBlockName(itemName)]?.maxDurability ?? 0;
}
function normalizeEnchantmentName(name) {
  const colon = name.lastIndexOf(":");
  return (colon >= 0 ? name.slice(colon + 1) : name).toLowerCase();
}
function isSword(item) {
  return normalizeBlockName(item.name).endsWith("_sword");
}
var MATERIAL_COST_PREFIXES = [
  "wooden_",
  "stone_",
  "iron_",
  "golden_",
  "diamond_",
  "netherite_"
];
var TOOL_TIERS = [
  { prefix: "wooden_", speed: 2 },
  { prefix: "stone_", speed: 4 },
  { prefix: "iron_", speed: 6 },
  { prefix: "golden_", speed: 12 },
  { prefix: "diamond_", speed: 8 },
  { prefix: "netherite_", speed: 9 }
];
var SWORD_EFFICIENT_MATERIAL_PARTS = /* @__PURE__ */ new Set([
  "plant",
  "gourd",
  "leaves",
  "vine_or_glow_lichen"
]);
function parseTool(item) {
  if (item === null || item.isEmpty()) {
    return { kind: null, tierSpeed: 1 };
  }
  const name = normalizeBlockName(item.name).toLowerCase();
  if (name === "shears") {
    return { kind: "shears", tierSpeed: 1 };
  }
  for (const tier of TOOL_TIERS) {
    if (!name.startsWith(tier.prefix)) {
      continue;
    }
    const suffix = name.slice(tier.prefix.length);
    switch (suffix) {
      case "pickaxe":
      case "axe":
      case "shovel":
      case "hoe":
        return { kind: suffix, tierSpeed: tier.speed };
      case "sword":
        return { kind: "sword", tierSpeed: 1 };
      default:
        return { kind: null, tierSpeed: 1 };
    }
  }
  return { kind: null, tierSpeed: 1 };
}
function materialParts(block) {
  return (block.material ?? "").split(";").filter((part) => part.length > 0);
}
function isEffectiveForToolClass(kind, parts) {
  if (kind === "pickaxe") {
    return parts.includes("mineable/pickaxe") || parts.some((part) => part.startsWith("incorrect_for_"));
  }
  return parts.includes(`mineable/${kind}`);
}
function swordDestroySpeed(parts) {
  if (parts.includes("coweb")) {
    return 15;
  }
  if (parts.some((part) => SWORD_EFFICIENT_MATERIAL_PARTS.has(part))) {
    return 1.5;
  }
  return 1;
}
function shearsDestroySpeed(parts) {
  if (parts.includes("coweb")) {
    return 15;
  }
  if (parts.includes("leaves")) {
    return 15;
  }
  if (parts.includes("wool")) {
    return 5;
  }
  if (parts.includes("vine_or_glow_lichen")) {
    return 2;
  }
  return 1;
}
function efficiencyLevel(item) {
  if (item === null || item.isEmpty()) {
    return 0;
  }
  let level = 0;
  for (const enchant of item.enchantments ?? []) {
    if (normalizeEnchantmentName(enchant.name) === "efficiency" && enchant.level > level) {
      level = enchant.level;
    }
  }
  return level;
}
var ToolSet = class _ToolSet {
  /**
   * A cache mapping a {@link BlockDef} to how long it will take to break
   * with this toolset, given the optimum tool is used.
   */
  breakStrengthCache = /* @__PURE__ */ new Map();
  /**
   * My buddy leijurv owned me so we have this to not create a new lambda instance.
   */
  backendCalculation;
  player;
  settings;
  constructor(player, settings = new Settings()) {
    this.player = player;
    this.settings = settings;
    if (settings.considerPotionEffects.value) {
      const amplifier = this.potionAmplifier();
      this.backendCalculation = (b) => amplifier * this.getBestDestructionTime(b);
    } else {
      this.backendCalculation = (b) => this.getBestDestructionTime(b);
    }
  }
  /**
   * Using the best tool on the hotbar, how fast we can mine this block
   *
   * @param state the blockstate to be mined
   * @return the speed of how fast we'll mine it. 1/(time in ticks)
   */
  getStrVsBlock(state) {
    const block = state.getBlock();
    const cached = this.breakStrengthCache.get(block);
    if (cached !== void 0) {
      return cached;
    }
    const value = this.backendCalculation(block);
    this.breakStrengthCache.set(block, value);
    return value;
  }
  /**
   * Evaluate the material cost of a possible tool.
   * If all else is equal, we want to prefer the tool with the lowest material cost.
   * i.e. we want to prefer a wooden pickaxe over a stone pickaxe, if all else is equal.
   * @param itemStack a possibly empty ItemStack
   * @return values from 0 up
   */
  getMaterialCost(itemStack) {
    const name = normalizeBlockName(itemStack.name);
    for (let i = 0; i < MATERIAL_COST_PREFIXES.length; i++) {
      if (name.startsWith(MATERIAL_COST_PREFIXES[i])) {
        return i;
      }
    }
    return -1;
  }
  hasSilkTouch(stack) {
    for (const enchant of stack.enchantments ?? []) {
      if (normalizeEnchantmentName(enchant.name) === "silk_touch" && enchant.level > 0) {
        return true;
      }
    }
    return false;
  }
  /**
   * Calculate which tool on the hotbar is best for mining, depending on an override setting,
   * related to auto tool movement cost, it will either return current selected slot, or the best slot.
   *
   * @param b the blockstate to be mined
   * @return An int containing the index in the tools array that worked best
   */
  getBestSlot(b, preferSilkTouch, pathingCalculation = false) {
    if (!this.settings.autoTool.value && pathingCalculation) {
      return this.player.getInventory().selected;
    }
    let best = 0;
    let highestSpeed = Number.NEGATIVE_INFINITY;
    let lowestCost = -2147483648;
    let bestSilkTouch = false;
    const blockState = BlockState.fromName(b.name);
    const inventory = this.player.getInventory();
    for (let i = 0; i < 9; i++) {
      const itemStack = inventory.getItem(i);
      if (!this.settings.useSwordToMine.value && isSword(itemStack)) {
        continue;
      }
      if (this.settings.itemSaver.value && this.shouldSaveItem(itemStack)) {
        continue;
      }
      const speed = _ToolSet.calculateSpeedVsBlock(itemStack, blockState);
      const silkTouch = this.hasSilkTouch(itemStack);
      if (speed > highestSpeed) {
        highestSpeed = speed;
        best = i;
        lowestCost = this.getMaterialCost(itemStack);
        bestSilkTouch = silkTouch;
      } else if (speed === highestSpeed) {
        const cost = this.getMaterialCost(itemStack);
        if (cost < lowestCost && (silkTouch || !bestSilkTouch) || preferSilkTouch && !bestSilkTouch && silkTouch) {
          highestSpeed = speed;
          best = i;
          lowestCost = cost;
          bestSilkTouch = silkTouch;
        }
      }
    }
    return best;
  }
  getDamageValue(itemStack) {
    const stack = itemStack;
    if (typeof stack.getDamageValue === "function") {
      return stack.getDamageValue();
    }
    if (typeof stack.durabilityUsed === "number") {
      return stack.durabilityUsed;
    }
    if (typeof stack.damage === "number") {
      return stack.damage;
    }
    return 0;
  }
  getMaxDamage(itemStack) {
    const stack = itemStack;
    if (typeof stack.getMaxDamage === "function") {
      return stack.getMaxDamage();
    }
    if (typeof stack.maxDurability === "number" && stack.maxDurability > 0) {
      return stack.maxDurability;
    }
    if (typeof stack.maxDamage === "number" && stack.maxDamage > 0) {
      return stack.maxDamage;
    }
    return maxDurabilityFromRegistry(itemStack.name);
  }
  shouldSaveItem(itemStack) {
    const maxDamage = this.getMaxDamage(itemStack);
    return maxDamage > 1 && this.getDamageValue(itemStack) + this.settings.itemSaverThreshold.value >= maxDamage;
  }
  /**
   * Calculate how effectively a block can be destroyed
   *
   * @param b the blockstate to be mined
   * @return A double containing the destruction ticks with the best tool
   */
  getBestDestructionTime(b) {
    const stack = this.player.getInventory().getItem(this.getBestSlot(b, false, true));
    return _ToolSet.calculateSpeedVsBlock(stack, BlockState.fromName(b.name)) * this.avoidanceMultiplier(b);
  }
  avoidanceMultiplier(b) {
    const matches = this.settings.blocksToAvoidBreaking.value.some((name) => normalizeBlockName(name) === b.name);
    return matches ? this.settings.avoidBreakingMultiplier.value : 1;
  }
  /**
   * Calculates how long would it take to mine the specified block given the best tool
   * in this toolset is used. A negative value is returned if the specified block is unbreakable.
   *
   * @param item  the item to mine it with
   * @param state the blockstate to be mined
   * @return how long it would take in ticks
   */
  static calculateSpeedVsBlock(item, state) {
    const hardness = state.getHardness();
    if (!Number.isFinite(hardness) || hardness < 0) {
      return -1;
    }
    const block = getDiggableBlock(state);
    const parts = materialParts(block);
    const tool = parseTool(item);
    const heldItemType = item === null || item.isEmpty() ? null : item.type;
    const requiresCorrectTool = block.harvestTools !== void 0;
    const canHarvest = requiresCorrectTool ? Boolean(block.canHarvest(heldItemType)) : true;
    let destroySpeed;
    if (tool.kind === "sword") {
      destroySpeed = swordDestroySpeed(parts);
    } else if (tool.kind === "shears") {
      destroySpeed = shearsDestroySpeed(parts);
    } else if (tool.kind !== null) {
      destroySpeed = isEffectiveForToolClass(tool.kind, parts) ? tool.tierSpeed : 1;
    } else {
      destroySpeed = 1;
    }
    let speed = destroySpeed;
    if (speed > 1) {
      const level = efficiencyLevel(item);
      if (level > 0) {
        speed += level * level + 1;
      }
    }
    speed /= hardness;
    if (!requiresCorrectTool || canHarvest) {
      return speed / 30;
    } else {
      return speed / 100;
    }
  }
  /**
   * Calculates any modifier to breaking time based on status effects.
   *
   * @return a double to scale block breaking speed.
   */
  potionAmplifier() {
    let speed = 1;
    if (this.player.hasEffect(MobEffects.DIG_SPEED)) {
      const effect = this.player.getEffect(MobEffects.DIG_SPEED);
      if (effect !== null) {
        speed *= 1 + (effect.getAmplifier() + 1) * 0.2;
      }
    }
    if (this.player.hasEffect(MobEffects.DIG_SLOWDOWN)) {
      const effect = this.player.getEffect(MobEffects.DIG_SLOWDOWN);
      if (effect !== null) {
        switch (effect.getAmplifier()) {
          case 0:
            speed *= 0.3;
            break;
          case 1:
            speed *= 0.09;
            break;
          case 2:
            speed *= 27e-4;
            break;
          default:
            speed *= 81e-5;
            break;
        }
      }
    }
    return speed;
  }
};

// src/pathing/movement/MovementOption.ts
var SPRINT_MULTIPLIER2 = 1.3;
var MovementOption = class _MovementOption {
  constructor(input1, input2, motionX, motionZ) {
    this.input1 = input1;
    this.input2 = input2;
    this.motionX = motionX;
    this.motionZ = motionZ;
  }
  input1;
  input2;
  motionX;
  motionZ;
  setInputs(movementState) {
    if (this.input1 !== null) {
      movementState.setInput(this.input1, true);
    }
    if (this.input2 !== null) {
      movementState.setInput(this.input2, true);
    }
  }
  distanceToSq(otherX, otherZ) {
    return Math.abs(this.motionX - otherX) + Math.abs(this.motionZ - otherZ);
  }
  static getOptions(motionX, motionZ, canSprint) {
    const sprintX = canSprint ? motionX * SPRINT_MULTIPLIER2 : motionX;
    const sprintZ = canSprint ? motionZ * SPRINT_MULTIPLIER2 : motionZ;
    return [
      new _MovementOption("MOVE_FORWARD" /* MOVE_FORWARD */, null, sprintX, sprintZ),
      new _MovementOption("MOVE_BACK" /* MOVE_BACK */, null, -motionX, -motionZ),
      new _MovementOption("MOVE_LEFT" /* MOVE_LEFT */, null, -motionZ, motionX),
      new _MovementOption("MOVE_RIGHT" /* MOVE_RIGHT */, null, motionZ, -motionX),
      new _MovementOption("MOVE_FORWARD" /* MOVE_FORWARD */, "MOVE_LEFT" /* MOVE_LEFT */, sprintX - motionZ, sprintZ + motionX),
      new _MovementOption("MOVE_FORWARD" /* MOVE_FORWARD */, "MOVE_RIGHT" /* MOVE_RIGHT */, sprintX + motionZ, sprintZ - motionX),
      new _MovementOption("MOVE_BACK" /* MOVE_BACK */, "MOVE_LEFT" /* MOVE_LEFT */, -motionX - motionZ, -motionZ + motionX),
      new _MovementOption("MOVE_BACK" /* MOVE_BACK */, "MOVE_RIGHT" /* MOVE_RIGHT */, -motionX + motionZ, -motionZ - motionX)
    ];
  }
};

// src/pathing/movement/InventoryHelper.ts
function normalize(name) {
  return name.startsWith("minecraft:") ? name.slice(10) : name;
}
function isHotbarSlot(slot) {
  return slot >= 0 && slot < 9;
}
function findSlotMatchingItem(player, itemName) {
  const target = normalize(itemName);
  const items = player.getInventory().items;
  for (let i = 0; i < items.length; i++) {
    const stack = items[i];
    if (!stack.isEmpty() && normalize(stack.name) === target) {
      return i;
    }
  }
  return -1;
}
function getInventoryBehavior(baritone) {
  const behavior = baritone.getInventoryBehavior?.();
  if (behavior === void 0) {
    throw new Error("Baritone.getInventoryBehavior() is not available");
  }
  return behavior;
}

// src/pathing/movement/MovementHelper.ts
var PlaceResult = /* @__PURE__ */ ((PlaceResult2) => {
  PlaceResult2["READY_TO_PLACE"] = "READY_TO_PLACE";
  PlaceResult2["ATTEMPTING"] = "ATTEMPTING";
  PlaceResult2["NO_OPTION"] = "NO_OPTION";
  return PlaceResult2;
})(PlaceResult || {});
var FALLBACK_CTX_SETTINGS = new Settings();
var DIRECTION_VALUES = Direction.values();
var HORIZONTALS_BUT_ALSO_DOWN_____SO_EVERY_DIRECTION_EXCEPT_UP = [
  Direction.NORTH,
  Direction.SOUTH,
  Direction.EAST,
  Direction.WEST,
  Direction.DOWN
];
function blockName(b) {
  return typeof b.getName === "function" ? b.getName() : b.name;
}
function normalizeName(name) {
  return name.startsWith("minecraft:") ? name.slice(10) : name;
}
function settingsForCtx(ctx) {
  return ctx.settings?.() ?? FALLBACK_CTX_SETTINGS;
}
function bsiForCtx(ctx) {
  return new BlockStateInterface(ctx.world(), ctx.worldData(), {
    useTheRealWorld: !settingsForCtx(ctx).pathThroughCachedOnly.value,
    worldBorder: ctx.world().getWorldBorder?.()
  });
}
function isContext(x) {
  return typeof x === "object" && x !== null && "precomputedData" in x;
}
function isBsi(x) {
  return typeof x === "object" && x !== null && typeof x.get0 === "function";
}
function isSettings(x) {
  return typeof x === "object" && x !== null && "allSettings" in x && "blocksToAvoid" in x;
}
var NON_WOODEN_DOORS = /* @__PURE__ */ new Set(["iron_door"]);
var SKULL_BLOCK_NAMES = /* @__PURE__ */ new Set([
  "skeleton_skull",
  "wither_skeleton_skull",
  "player_head",
  "zombie_head",
  "creeper_head",
  "dragon_head",
  "piglin_head"
]);
var WATERLILY_NAMES = /* @__PURE__ */ new Set(["lily_pad"]);
var FALLING_BLOCK_NAMES = /* @__PURE__ */ new Set([
  "sand",
  "red_sand",
  "gravel",
  "anvil",
  "chipped_anvil",
  "damaged_anvil",
  "dragon_egg",
  "white_concrete_powder",
  "orange_concrete_powder",
  "magenta_concrete_powder",
  "light_blue_concrete_powder",
  "yellow_concrete_powder",
  "lime_concrete_powder",
  "pink_concrete_powder",
  "gray_concrete_powder",
  "light_gray_concrete_powder",
  "cyan_concrete_powder",
  "purple_concrete_powder",
  "blue_concrete_powder",
  "brown_concrete_powder",
  "green_concrete_powder",
  "red_concrete_powder",
  "black_concrete_powder"
]);
var REPLACEABLE_NAMES = /* @__PURE__ */ new Set([
  "air",
  "water",
  "lava",
  "short_grass",
  "fern",
  "dead_bush",
  "seagrass",
  "tall_seagrass",
  "fire",
  "soul_fire",
  "snow",
  "vine",
  "glow_lichen",
  "resin_clump",
  "light",
  "tall_grass",
  "large_fern",
  "structure_void",
  "void_air",
  "cave_air",
  "bubble_column",
  "warped_roots",
  "nether_sprouts",
  "crimson_roots",
  "hanging_roots"
]);
var CLIMBABLE_NAMES = /* @__PURE__ */ new Set([
  "ladder",
  "vine",
  "weeping_vines",
  "weeping_vines_plant",
  "twisting_vines",
  "twisting_vines_plant"
]);
var MovementHelper = class _MovementHelper {
  static PlaceResult = PlaceResult;
  constructor() {
  }
  // -------------------------------------------------------------------------
  // Block class / state helpers (replace Java instanceof checks)
  // -------------------------------------------------------------------------
  static isBlockNormalCube(state) {
    return isBlockNormalCube(state);
  }
  static isWater(stateOrCtx, bp) {
    if (bp !== void 0) {
      return _MovementHelper.isWater(BlockStateInterface.get(stateOrCtx, bp));
    }
    return isWater(stateOrCtx);
  }
  static isLava(state) {
    return isLava(state);
  }
  static isLiquid(first, p) {
    if (p !== void 0) {
      return _MovementHelper.isLiquid(BlockStateInterface.get(first, p));
    }
    return !first.getFluidState().isEmpty();
  }
  static isWaterloggedSolidTop(state) {
    return isWaterloggedSolidTop(state);
  }
  static isBottomSlab(state) {
    return isBottomSlab(state);
  }
  static isClimbable(block) {
    return CLIMBABLE_NAMES.has(blockName(block));
  }
  static isAirBlock(block) {
    if (block instanceof BlockState) return block.isAir();
    return block.name === "air" || block.name === "cave_air" || block.name === "void_air";
  }
  static canBeReplaced(state) {
    return REPLACEABLE_NAMES.has(state.getName());
  }
  static isFallingBlock(block) {
    return FALLING_BLOCK_NAMES.has(blockName(block));
  }
  static isFenceGate(block) {
    return blockName(block).endsWith("_fence_gate");
  }
  static isDoor(block) {
    return blockName(block).endsWith("_door");
  }
  static isWoodenDoor(block) {
    const name = blockName(block);
    return name.endsWith("_door") && !NON_WOODEN_DOORS.has(name);
  }
  static isCarpet(block) {
    return isCarpetBlock(blockName(block));
  }
  static isSlab(block) {
    return blockName(block).endsWith("_slab");
  }
  static isStair(block) {
    return blockName(block).endsWith("_stairs");
  }
  static isTrapDoor(block) {
    return blockName(block).endsWith("_trapdoor");
  }
  static isAzalea(block) {
    return isAzaleaBlock(blockName(block));
  }
  static isShulkerBox(block) {
    return isShulkerBoxBlock(blockName(block));
  }
  static isAmethystCluster(block) {
    return isAmethystClusterBlock(blockName(block));
  }
  static isStainedGlass(block) {
    return blockName(block).endsWith("_stained_glass");
  }
  static isAbstractSkull(block) {
    return isSkullBlockName(blockName(block));
  }
  static isSkullBlock(block) {
    return SKULL_BLOCK_NAMES.has(blockName(block));
  }
  static isCauldron(block) {
    return isCauldronBlockName(blockName(block));
  }
  static isWaterlily(block) {
    return WATERLILY_NAMES.has(blockName(block));
  }
  static isLiquidBlock(block) {
    const name = blockName(block);
    return name === "water" || name === "lava";
  }
  static isBucketPickup(state) {
    const name = state.getName();
    return name === "water" || name === "lava" || name === "bubble_column" || name === "powder_snow" || state.hasProperty("waterlogged");
  }
  static isLiquidBlockContainerAcceptingWater(state) {
    return state.hasProperty("waterlogged");
  }
  static isTransparent(block) {
    return block.name === "air" || block.name === "cave_air" || block.name === "void_air" || block.name === "lava" || block.name === "water";
  }
  static isFluidSource(state) {
    return isFluidSource(state);
  }
  static possiblyFlowing(state) {
    return possiblyFlowing(state);
  }
  static isFlowing(x, y, z, state, bsi) {
    if (state.getFluidState().isEmpty()) return false;
    if (fluidAmount(state) !== 8) return true;
    return _MovementHelper.possiblyFlowing(bsi.get0(x + 1, y, z)) || _MovementHelper.possiblyFlowing(bsi.get0(x - 1, y, z)) || _MovementHelper.possiblyFlowing(bsi.get0(x, y, z + 1)) || _MovementHelper.possiblyFlowing(bsi.get0(x, y, z - 1));
  }
  static isFallingFree(state) {
    const name = state.getName();
    return state.isAir() || name === "fire" || name === "soul_fire" || name === "water" || name === "lava" || name === "bubble_column" || _MovementHelper.canBeReplaced(state);
  }
  static avoidBreaking(first, x, y, z, state, settingsArg) {
    if (isContext(first)) {
      const context = first;
      const bsi2 = context.bsi;
      return !bsi2.worldBorder.canPlaceAt(x, z) || context.precomputedData.neverBreak(bsi2, state) || _MovementHelper.avoidAdjacentBreaking(bsi2, x, y + 1, z, true, context.settings) || _MovementHelper.avoidAdjacentBreaking(bsi2, x + 1, y, z, false, context.settings) || _MovementHelper.avoidAdjacentBreaking(bsi2, x - 1, y, z, false, context.settings) || _MovementHelper.avoidAdjacentBreaking(bsi2, x, y, z + 1, false, context.settings) || _MovementHelper.avoidAdjacentBreaking(bsi2, x, y, z - 1, false, context.settings);
    }
    const bsi = first;
    if (!isSettings(settingsArg)) {
      throw new Error("MovementHelper.avoidBreaking(bsi, ...) requires an explicit Settings argument");
    }
    const settings = settingsArg;
    if (!bsi.worldBorder.canPlaceAt(x, z)) {
      return true;
    }
    const block = state.getBlock();
    return settings.blocksToDisallowBreaking.value.some((name) => normalizeName(name) === block.name) || block.name === "ice" || isInfestedBlockName(block.name) || _MovementHelper.avoidAdjacentBreaking(bsi, x, y + 1, z, true, settings) || _MovementHelper.avoidAdjacentBreaking(bsi, x + 1, y, z, false, settings) || _MovementHelper.avoidAdjacentBreaking(bsi, x - 1, y, z, false, settings) || _MovementHelper.avoidAdjacentBreaking(bsi, x, y, z + 1, false, settings) || _MovementHelper.avoidAdjacentBreaking(bsi, x, y, z - 1, false, settings);
  }
  static avoidAdjacentBreaking(bsi, x, y, z, directlyAbove, settings) {
    const state = bsi.get0(x, y, z);
    const block = state.getBlock();
    if (!directlyAbove && _MovementHelper.isFallingBlock(block) && settings.avoidUpdatingFallingBlocks.value && _MovementHelper.isFallingFree(bsi.get0(x, y - 1, z))) {
      return true;
    }
    if (_MovementHelper.isLiquidBlock(block)) {
      if (directlyAbove || settings.strictLiquidCheck.value) {
        return true;
      }
      const level = Number(state.getValue("level") ?? 0);
      if (level === 0) {
        return true;
      }
      return !_MovementHelper.isLiquidBlock(bsi.get0(x, y - 1, z).getBlock());
    }
    return !state.getFluidState().isEmpty();
  }
  static canWalkThrough(first, a, b, c, d, e) {
    if (isContext(first)) {
      const x = a;
      return first.precomputedData.canWalkThrough(first.bsi, x, b, c, d ?? first.get(x, b, c));
    }
    if (isBsi(first)) {
      const x = a;
      let state;
      let settings;
      if (isSettings(d)) {
        state = first.get0(x, b, c);
        settings = d;
      } else {
        if (!isSettings(e)) {
          throw new Error("MovementHelper.canWalkThrough(bsi, ...) requires an explicit Settings argument");
        }
        state = d ?? first.get0(x, b, c);
        settings = e;
      }
      const ternary = _MovementHelper.canWalkThroughBlockState(state, settings);
      if (ternary === "YES" /* YES */) return true;
      if (ternary === "NO" /* NO */) return false;
      return _MovementHelper.canWalkThroughPosition(first, x, b, c, state, settings);
    }
    const ctx = first;
    const pos = a;
    return _MovementHelper.canWalkThrough(bsiForCtx(ctx), pos.x, pos.y, pos.z, settingsForCtx(ctx));
  }
  static canWalkThroughBlockState(state, settings) {
    const block = state.getBlock();
    const name = block.name;
    if (state.isAir()) {
      return "YES" /* YES */;
    }
    if (isBaseFireBlock(state) || name === "cobweb" || name === "end_portal" || name === "cocoa" || _MovementHelper.isAbstractSkull(block) || name === "bubble_column" || _MovementHelper.isShulkerBox(block) || _MovementHelper.isSlab(block) || _MovementHelper.isTrapDoor(block) || name === "honey_block" || name === "end_rod" || name === "sweet_berry_bush" || name === "wither_rose" || name === "pointed_dripstone" || _MovementHelper.isAmethystCluster(block) || _MovementHelper.isAzalea(block)) {
      return "NO" /* NO */;
    }
    if (name === "big_dripleaf") {
      return "NO" /* NO */;
    }
    if (name === "powder_snow") {
      return "NO" /* NO */;
    }
    if (settings.blocksToAvoid.value.some((b) => normalizeName(b) === name)) {
      return "NO" /* NO */;
    }
    if (_MovementHelper.isDoor(block)) {
      return _MovementHelper.isWoodenDoor(block) ? "YES" /* YES */ : "NO" /* NO */;
    }
    if (_MovementHelper.isFenceGate(block)) {
      return "YES" /* YES */;
    }
    if (_MovementHelper.isCarpet(block)) {
      return "MAYBE" /* MAYBE */;
    }
    if (name === "snow") {
      return "MAYBE" /* MAYBE */;
    }
    if (!state.getFluidState().isEmpty()) {
      if (fluidAmount(state) !== 8) {
        return "NO" /* NO */;
      } else {
        return "MAYBE" /* MAYBE */;
      }
    }
    if (_MovementHelper.isCauldron(block)) {
      return "NO" /* NO */;
    }
    return isPathfindableLand(state) ? "YES" /* YES */ : "NO" /* NO */;
  }
  static canWalkThroughPosition(bsi, x, y, z, state, settings) {
    const block = state.getBlock();
    if (_MovementHelper.isCarpet(block)) {
      return _MovementHelper.canWalkOn(bsi, x, y - 1, z, settings);
    }
    if (state.getName() === "snow") {
      if (!bsi.worldContainsLoadedChunk(x, z)) {
        return true;
      }
      if (Number(state.getValue("layers") ?? 0) >= 3) {
        return false;
      }
      return _MovementHelper.canWalkOn(bsi, x, y - 1, z, settings);
    }
    if (!state.getFluidState().isEmpty()) {
      if (_MovementHelper.isFlowing(x, y, z, state, bsi)) {
        return false;
      }
      if (settings.assumeWalkOnWater.value) {
        return false;
      }
      const up = bsi.get0(x, y + 1, z);
      if (!up.getFluidState().isEmpty() || _MovementHelper.isWaterlily(up.getBlock())) {
        return false;
      }
      return state.getFluidState().isWater();
    }
    return isPathfindableLand(state);
  }
  static fullyPassableBlockState(state) {
    const block = state.getBlock();
    const name = block.name;
    if (state.isAir()) {
      return "YES" /* YES */;
    }
    if (isBaseFireBlock(state) || name === "tripwire" || name === "cobweb" || name === "vine" || name === "ladder" || name === "cocoa" || _MovementHelper.isAzalea(block) || _MovementHelper.isDoor(block) || _MovementHelper.isFenceGate(block) || name === "snow" || !state.getFluidState().isEmpty() || _MovementHelper.isTrapDoor(block) || name === "end_portal" || _MovementHelper.isSkullBlock(block) || name === "honey_block" || name === "sweet_berry_bush" || name === "wither_rose" || name === "big_dripleaf" || _MovementHelper.isAmethystCluster(block) || _MovementHelper.isShulkerBox(block)) {
      return "NO" /* NO */;
    }
    return isPathfindableLand(state) ? "YES" /* YES */ : "NO" /* NO */;
  }
  static fullyPassable(first, a, b, c, stateArg) {
    if (isContext(first)) {
      const x = a;
      return first.precomputedData.fullyPassable(first.bsi, x, b, c, stateArg ?? first.get(x, b, c));
    }
    const ctx = first;
    const pos = a;
    const state = ctx.world().getBlockState(pos);
    const ternary = _MovementHelper.fullyPassableBlockState(state);
    if (ternary === "YES" /* YES */) return true;
    if (ternary === "NO" /* NO */) return false;
    return _MovementHelper.fullyPassablePosition(bsiForCtx(ctx), pos.x, pos.y, pos.z, state);
  }
  static fullyPassablePosition(_bsi, _x, _y, _z, state) {
    return isPathfindableLand(state);
  }
  // -------------------------------------------------------------------------
  // isReplaceable
  // -------------------------------------------------------------------------
  static isReplaceable(x, y, z, state, bsi) {
    const block = state.getBlock();
    if (state.isAir()) {
      return true;
    }
    if (block.name === "snow") {
      if (!bsi.worldContainsLoadedChunk(x, z)) {
        return true;
      }
      return Number(state.getValue("layers") ?? 0) === 1;
    }
    if (block.name === "large_fern" || block.name === "tall_grass") {
      return true;
    }
    return _MovementHelper.canBeReplaced(state);
  }
  // -------------------------------------------------------------------------
  // Doors / gates
  // -------------------------------------------------------------------------
  static isDoorPassable(state, side) {
    const open = state.getValue("open") === true;
    const facingName = String(state.getValue("facing"));
    const closedFacing = Direction.byName(facingName);
    if (closedFacing === null) throw new Error(`Unknown door facing ${facingName}`);
    const openFacing = state.getValue("hinge") === "left" ? closedFacing.getClockWise() : closedFacing.getCounterClockWise();
    return side !== (open ? openFacing : closedFacing);
  }
  static isGatePassable(ctx, gatePos, playerPos) {
    if (playerPos.equals(gatePos)) {
      return false;
    }
    const state = BlockStateInterface.get(ctx, gatePos);
    if (!_MovementHelper.isFenceGate(state.getBlock())) {
      return true;
    }
    return state.getValue("open") === true;
  }
  // -------------------------------------------------------------------------
  // avoidWalkingInto
  // -------------------------------------------------------------------------
  static avoidWalkingInto(state, settings) {
    return avoidWalkingInto(state, settings.allowWalkOnMagmaBlocks.value);
  }
  static canWalkOn(first, a, b, c, d, e) {
    if (isContext(first)) {
      const x = a;
      return first.precomputedData.canWalkOn(first.bsi, x, b, c, d ?? first.get(x, b, c));
    }
    if (isBsi(first)) {
      const x = a;
      let state2;
      let settings;
      if (isSettings(d)) {
        state2 = first.get0(x, b, c);
        settings = d;
      } else {
        if (!isSettings(e)) {
          throw new Error("MovementHelper.canWalkOn(bsi, ...) requires an explicit Settings argument");
        }
        state2 = d ?? first.get0(x, b, c);
        settings = e;
      }
      const ternary = _MovementHelper.canWalkOnBlockState(state2, settings);
      if (ternary === "YES" /* YES */) return true;
      if (ternary === "NO" /* NO */) return false;
      return _MovementHelper.canWalkOnPosition(first, x, b, c, state2, settings);
    }
    const ctx = first;
    const pos = a;
    const bsi = bsiForCtx(ctx);
    const state = b ?? bsi.get0(pos.x, pos.y, pos.z);
    return _MovementHelper.canWalkOn(bsi, pos.x, pos.y, pos.z, state, settingsForCtx(ctx));
  }
  static canWalkOnBlockState(state, settings) {
    const block = state.getBlock();
    const name = block.name;
    if (_MovementHelper.isBlockNormalCube(state) && (name !== "magma_block" || settings.allowWalkOnMagmaBlocks.value) && name !== "bubble_column" && name !== "honey_block") {
      return "YES" /* YES */;
    }
    if (_MovementHelper.isAzalea(block)) {
      return "YES" /* YES */;
    }
    if (name === "ladder" || _MovementHelper.isClimbable(block) && settings.allowVines.value) {
      return "YES" /* YES */;
    }
    if (name === "farmland" || name === "dirt_path" || name === "soul_sand") {
      return "YES" /* YES */;
    }
    if (name === "ender_chest" || name === "chest" || name === "trapped_chest") {
      return "YES" /* YES */;
    }
    if (name === "glass" || _MovementHelper.isStainedGlass(block)) {
      return "YES" /* YES */;
    }
    if (_MovementHelper.isStair(block)) {
      return "YES" /* YES */;
    }
    if (_MovementHelper.isWater(state) && !_MovementHelper.isWaterloggedSolidTop(state) && !_MovementHelper.isSlab(block)) {
      return "MAYBE" /* MAYBE */;
    }
    if (_MovementHelper.isLava(state) && settings.assumeWalkOnLava.value) {
      return "MAYBE" /* MAYBE */;
    }
    if (_MovementHelper.isSlab(block)) {
      if (!settings.allowWalkOnBottomSlab.value) {
        if (state.getValue("type") !== "bottom") {
          return "YES" /* YES */;
        }
        return "NO" /* NO */;
      }
      return "YES" /* YES */;
    }
    return "NO" /* NO */;
  }
  static canWalkOnPosition(bsi, x, y, z, state, settings) {
    const block = state.getBlock();
    if (_MovementHelper.isWater(state)) {
      const upState = bsi.get0(x, y + 1, z);
      const up = upState.getBlock();
      if (_MovementHelper.isWaterlily(up) || _MovementHelper.isCarpet(up)) {
        return true;
      }
      if (_MovementHelper.isFlowing(x, y, z, state, bsi) || _MovementHelper.isWater(upState) && _MovementHelper.possiblyFlowing(upState)) {
        return _MovementHelper.isWater(upState) && !settings.assumeWalkOnWater.value;
      }
      return _MovementHelper.isWater(upState) !== settings.assumeWalkOnWater.value;
    }
    if (_MovementHelper.isLava(state) && !_MovementHelper.isFlowing(x, y, z, state, bsi) && settings.assumeWalkOnLava.value) {
      return true;
    }
    return false;
  }
  // -------------------------------------------------------------------------
  // Frost walker
  // -------------------------------------------------------------------------
  static equipmentItem(player, slot) {
    if (typeof player.getItemBySlot === "function") {
      return player.getItemBySlot(slot);
    }
    if (slot === "mainhand") return player.getItemInHand();
    if (slot === "offhand") return player.getInventory().offhand[0] ?? null;
    return null;
  }
  static hasFrostWalker(ctx) {
    const slots = ["mainhand", "offhand", "feet", "legs", "chest", "head"];
    for (const slot of slots) {
      const stack = _MovementHelper.equipmentItem(ctx.player(), slot);
      if (stack === null) continue;
      for (const enchant of stack.enchantments ?? []) {
        if (normalizeName(enchant.name) === "frost_walker" && slot === "feet") {
          return true;
        }
      }
    }
    return false;
  }
  static isFrostedIceMeltTarget(state) {
    return state.getName() === "water" && Number(state.getValue("level") ?? 0) === 0;
  }
  static canUseFrostWalker(first, arg) {
    if (isContext(first)) {
      return first.frostWalker !== 0 && _MovementHelper.isFrostedIceMeltTarget(arg);
    }
    const ctx = first;
    const pos = arg;
    const hasFrostWalker = _MovementHelper.hasFrostWalker(ctx);
    const state = BlockStateInterface.get(ctx, pos);
    return hasFrostWalker && _MovementHelper.isFrostedIceMeltTarget(state);
  }
  // -------------------------------------------------------------------------
  // mustBeSolidToWalkOn
  // -------------------------------------------------------------------------
  static mustBeSolidToWalkOn(context, x, y, z, state) {
    const block = state.getBlock();
    if (_MovementHelper.isClimbable(block)) {
      return false;
    }
    if (!state.getFluidState().isEmpty()) {
      if (_MovementHelper.isSlab(block)) {
        if (state.getValue("type") !== "bottom") {
          return true;
        }
      } else if (_MovementHelper.isStair(block)) {
        if (state.getValue("half") === "top") {
          return true;
        }
        const shape = state.getValue("shape");
        if (shape === "inner_left" || shape === "inner_right") {
          return true;
        }
      } else if (_MovementHelper.isTrapDoor(block)) {
        if (state.getValue("open") !== true && state.getValue("half") === "top") {
          return true;
        }
      } else if (block.name === "scaffolding") {
        return true;
      } else if (block.name.endsWith("_leaves")) {
        return true;
      }
      if (context.assumeWalkOnWater) {
        return false;
      }
      const blockAbove = context.getBlock(x, y + 1, z);
      if (blockAbove.name === "water" || blockAbove.name === "lava") {
        return false;
      }
    }
    return true;
  }
  static canPlaceAgainst(first, a, b, c, stateArg) {
    if (isContext(first)) {
      const x = a;
      const state = stateArg ?? first.get(x, b, c);
      return first.bsi.worldBorder.canPlaceAt(x, c) && first.precomputedData.canPlaceAgainst(first.bsi, state);
    }
    if (isBsi(first)) {
      if (typeof a !== "number") {
        return _MovementHelper.canPlaceAgainst(first, a.x, a.y, a.z);
      }
      const state = stateArg ?? first.get0(a, b, c);
      if (!first.worldBorder.canPlaceAt(a, c)) {
        return false;
      }
      return _MovementHelper.canPlaceAgainstBlockState(state);
    }
    const ctx = first;
    const pos = a;
    return _MovementHelper.canPlaceAgainst(bsiForCtx(ctx), pos);
  }
  static canPlaceAgainstBlockState(state) {
    return _MovementHelper.isBlockNormalCube(state) || state.getBlock().name === "glass" || _MovementHelper.isStainedGlass(state.getBlock());
  }
  // -------------------------------------------------------------------------
  // Mining duration
  // -------------------------------------------------------------------------
  static getMiningDurationTicks(context, x, y, z, stateOrIncludeFalling, includeFallingArg) {
    let state;
    let includeFalling;
    if (typeof stateOrIncludeFalling === "boolean") {
      state = context.get(x, y, z);
      includeFalling = stateOrIncludeFalling;
    } else {
      state = stateOrIncludeFalling;
      includeFalling = includeFallingArg ?? false;
    }
    const keys = includeFalling ? context.miningKeysFalling : context.miningKeys;
    if (keys === null || context.miningOwner === null) {
      return _MovementHelper.getMiningDurationTicks0(context, x, y, z, state, includeFalling);
    }
    const key = BigInt.asIntN(
      64,
      (BigInt(x) & 0x3FFFFFFn) << 38n | (BigInt(z) & 0x3FFFFFFn) << 12n | BigInt(y - context.minY & 4095)
    );
    const slot = Number(BigInt.asUintN(64, key * 0x9E3779B97F4A7C15n) >> 48n);
    const vals = includeFalling ? context.miningValsFalling : context.miningVals;
    if (keys[slot] === key) {
      return vals[slot];
    }
    const result = _MovementHelper.getMiningDurationTicks0(context, x, y, z, state, includeFalling);
    keys[slot] = key;
    vals[slot] = result;
    return result;
  }
  static getMiningDurationTicks0(context, x, y, z, state, includeFalling) {
    if (!_MovementHelper.canWalkThrough(context, x, y, z, state)) {
      if (!state.getFluidState().isEmpty()) {
        return COST_INF;
      }
      const mult = context.breakCostMultiplierAt(x, y, z, state);
      if (mult >= COST_INF) {
        return COST_INF;
      }
      if (!context.canBreakAt(x, y, z, state)) {
        return COST_INF;
      }
      if (_MovementHelper.avoidBreaking(context, x, y, z, state)) {
        return COST_INF;
      }
      const strVsBlock = context.toolSet.getStrVsBlock(state);
      if (strVsBlock <= 0) {
        return COST_INF;
      }
      let result = 1 / strVsBlock;
      result += context.breakBlockAdditionalCost;
      result *= mult;
      if (includeFalling) {
        const above = context.get(x, y + 1, z);
        if (_MovementHelper.isFallingBlock(above.getBlock())) {
          result += _MovementHelper.getMiningDurationTicks(context, x, y + 1, z, above, true);
        }
      }
      return result;
    }
    return 0;
  }
  // -------------------------------------------------------------------------
  // Style / movement helpers
  // -------------------------------------------------------------------------
  static switchToBestToolFor(ctx, b, ts, preferSilkTouchArg) {
    const settings = settingsForCtx(ctx);
    const toolSet = ts ?? new ToolSet(ctx.player(), settings);
    const preferSilkTouch = preferSilkTouchArg ?? settings.preferSilkTouch.value;
    if (settings.autoTool.value && !settings.assumeExternalAutoTool.value) {
      ctx.player().getInventory().selected = toolSet.getBestSlot(b.getBlock(), preferSilkTouch);
    }
  }
  static moveTowards(ctx, state, pos) {
    state.setTarget(new MovementTarget(
      RotationUtils.calcRotationFromVec3d(
        ctx.playerHead(),
        VecUtils.getBlockPosCenter(pos),
        ctx.playerRotations()
      ).withPitch(ctx.playerRotations().getPitch()),
      false
    )).setInput("MOVE_FORWARD" /* MOVE_FORWARD */, true);
  }
  static moveTowardsWithoutRotation(ctx, state, idealYawOrDest) {
    let idealYaw;
    if (typeof idealYawOrDest === "number") {
      idealYaw = idealYawOrDest;
    } else {
      idealYaw = RotationUtils.calcRotationFromVec3d(
        ctx.playerHead(),
        VecUtils.getBlockPosCenter(idealYawOrDest),
        ctx.playerRotations()
      ).getYaw();
    }
    const settings = settingsForCtx(ctx);
    const yaw = ctx.playerRotations().getYaw();
    const options = MovementOption.getOptions(
      Math.sin(yaw * RotationUtils.DEG_TO_RAD_F),
      Math.cos(yaw * RotationUtils.DEG_TO_RAD_F),
      settings.allowSprint.value
    );
    const targetX = Math.sin(idealYaw * RotationUtils.DEG_TO_RAD_F);
    const targetZ = Math.cos(idealYaw * RotationUtils.DEG_TO_RAD_F);
    let best = options[0];
    let bestDist = best.distanceToSq(targetX, targetZ);
    for (let i = 1; i < options.length; i++) {
      const option = options[i];
      const dist = option.distanceToSq(targetX, targetZ);
      if (dist < bestDist) {
        best = option;
        bestDist = dist;
      }
    }
    best.setInputs(state);
  }
  static moveTowardsWithSlightRotation(ctx, state, dest) {
    const idealYaw = RotationUtils.calcRotationFromVec3d(
      ctx.playerHead(),
      VecUtils.getBlockPosCenter(dest),
      ctx.playerRotations()
    ).getYaw();
    const distance = Rotation.yawDistanceFromOffset(ctx.playerRotations().getYaw(), idealYaw) % 45;
    const newYaw = distance > 0 ? distance > 22.5 ? distance - 45 : distance : distance < -22.5 ? distance + 45 : distance;
    state.setTarget(new MovementTarget(new Rotation(
      ctx.playerRotations().getYaw() - newYaw,
      ctx.playerRotations().getPitch()
    ), true));
    _MovementHelper.moveTowardsWithoutRotation(ctx, state, idealYaw);
  }
  static openDoors(ctx, state, from, to) {
    const direction = DIRECTION_VALUES.find((d) => from.relative(d).equals(to));
    if (direction === void 0) {
      throw new Error("NoSuchElementException: no direction from to");
    }
    for (const pos of [from, to, from.above(), to.above()]) {
      const side = pos.equals(to) || pos.equals(to.above()) ? direction : direction.getOpposite();
      const door = BlockStateInterface.get(ctx, pos);
      if (_MovementHelper.isWoodenDoor(door) && !_MovementHelper.isDoorPassable(door, side)) {
        state.setTarget(new MovementTarget(
          RotationUtils.calcRotationFromVec3d(
            ctx.playerHead(),
            VecUtils.calculateBlockCenter(ctx.world(), pos),
            ctx.playerRotations()
          ),
          true
        )).setInput("CLICK_RIGHT" /* CLICK_RIGHT */, true);
        return false;
      }
    }
    return true;
  }
  static attemptToPlaceABlock(state, baritone, placeAt, preferDown, wouldSneak) {
    const ctx = baritone.getPlayerContext();
    const direct = RotationUtils.reachable(ctx, placeAt, wouldSneak);
    let found = false;
    if (direct !== null) {
      state.setTarget(new MovementTarget(direct, true));
      found = true;
    }
    for (let i = 0; i < 5; i++) {
      const against1 = placeAt.relative(HORIZONTALS_BUT_ALSO_DOWN_____SO_EVERY_DIRECTION_EXCEPT_UP[i]);
      if (_MovementHelper.canPlaceAgainst(ctx, against1)) {
        if (!getInventoryBehavior(baritone).selectThrowawayForLocation(false, placeAt.getX(), placeAt.getY(), placeAt.getZ())) {
          baritone.logDebug("bb pls get me some blocks. dirt, netherrack, cobble");
          state.setStatus(MovementStatus.UNREACHABLE);
          return "NO_OPTION" /* NO_OPTION */;
        }
        const faceX = (placeAt.getX() + against1.getX() + 1) * 0.5;
        const faceY = (placeAt.getY() + against1.getY() + 0.5) * 0.5;
        const faceZ = (placeAt.getZ() + against1.getZ() + 1) * 0.5;
        const place = RotationUtils.calcRotationFromVec3d(
          wouldSneak ? RayTraceUtils.inferSneakingEyePosition(ctx.player()) : ctx.playerHead(),
          new Vec36(faceX, faceY, faceZ),
          ctx.playerRotations()
        );
        const actual = baritone.getLookBehavior().getAimProcessor().peekRotation(place);
        const res = RayTraceUtils.rayTraceTowards(
          ctx.world(),
          ctx.player(),
          actual,
          ctx.playerController().getBlockReachDistance(),
          wouldSneak
        );
        if (res.getType() === "BLOCK" /* BLOCK */) {
          const hit = res;
          if (hit.getBlockPos().equals(against1) && hit.getBlockPos().relative(hit.getDirection()).equals(placeAt)) {
            state.setTarget(new MovementTarget(place, true));
            found = true;
            if (!preferDown) {
              break;
            }
          }
        }
      }
    }
    const selectedBlock = ctx.getSelectedBlock();
    if (selectedBlock !== null) {
      const side = ctx.objectMouseOver().getDirection();
      if (selectedBlock.equals(placeAt) || _MovementHelper.canPlaceAgainst(ctx, selectedBlock) && selectedBlock.relative(side).equals(placeAt)) {
        if (wouldSneak) {
          state.setInput("SNEAK" /* SNEAK */, true);
        }
        getInventoryBehavior(baritone).selectThrowawayForLocation(true, placeAt.getX(), placeAt.getY(), placeAt.getZ());
        return "READY_TO_PLACE" /* READY_TO_PLACE */;
      }
    }
    if (found) {
      if (wouldSneak) {
        state.setInput("SNEAK" /* SNEAK */, true);
      }
      getInventoryBehavior(baritone).selectThrowawayForLocation(true, placeAt.getX(), placeAt.getY(), placeAt.getZ());
      return "ATTEMPTING" /* ATTEMPTING */;
    }
    return "NO_OPTION" /* NO_OPTION */;
  }
  static steppingOnBlocks(ctx) {
    const blocks = [];
    const player = ctx.player();
    const bp = player.blockPosition();
    const playerBox = player.getBoundingBox();
    for (let x = -1; x <= 1; x++) {
      for (let z = -1; z <= 1; z++) {
        const box = new AABB(
          bp.x + x,
          bp.y,
          bp.z + z,
          bp.x + x + 1,
          bp.y + 1,
          bp.z + z + 1
        );
        if (playerBox.intersects(box)) {
          blocks.push(new BetterBlockPos(player.getBlockX() + x, player.getBlockY() - 1, player.getBlockZ() + z));
        }
      }
    }
    return blocks;
  }
};

// src/pathing/movement/Movement.ts
var ValidPositions = class extends Set {
  has(value) {
    if (super.has(value)) return true;
    for (const pos of this) {
      if (pos.equals(value)) return true;
    }
    return false;
  }
  add(value) {
    if (!this.has(value)) {
      super.add(value);
    }
    return this;
  }
};
function validPositionSet(...positions) {
  const set = new ValidPositions();
  for (const pos of positions) set.add(pos);
  return set;
}
var Movement = class _Movement {
  static HORIZONTALS_BUT_ALSO_DOWN_____SO_EVERY_DIRECTION_EXCEPT_UP = HORIZONTALS_BUT_ALSO_DOWN_____SO_EVERY_DIRECTION_EXCEPT_UP;
  baritone;
  ctx;
  currentState = new MovementState().setStatus(MovementStatus.PREPPING);
  src;
  dest;
  /**
   * The positions that need to be broken before this movement can ensue
   */
  positionsToBreak;
  /**
   * The position where we need to place a block before this movement can ensue
   */
  positionToPlace;
  cost = null;
  toBreakCached = null;
  toPlaceCached = null;
  toWalkIntoCached = null;
  validPositionsCached = null;
  calculatedWhileLoadedFlag = null;
  /** The Moves enum entry name that created this movement (set by Moves#apply0). */
  movesName = null;
  constructor(baritone, src, dest, toBreak, toPlace = null) {
    this.baritone = baritone;
    this.ctx = baritone.getPlayerContext();
    this.src = src;
    this.dest = dest;
    this.positionsToBreak = toBreak;
    this.positionToPlace = toPlace;
  }
  /** Upstream throws NullPointerException when called before calculateCost; preserved. */
  getCost(context) {
    if (context !== void 0) {
      if (this.cost === null) {
        this.cost = this.calculateCost(context);
      }
      return this.cost;
    }
    if (this.cost === null) {
      throw new Error("NullPointerException: movement cost accessed before calculation");
    }
    return this.cost;
  }
  recalculateCost(context) {
    this.cost = null;
    return this.getCost(context);
  }
  override(cost) {
    this.cost = cost;
  }
  getValidPositions() {
    if (this.validPositionsCached === null) {
      this.validPositionsCached = this.calculateValidPositions();
      if (this.validPositionsCached === null || this.validPositionsCached === void 0) {
        throw new Error("NullPointerException: calculateValidPositions returned null");
      }
    }
    return this.validPositionsCached;
  }
  playerInValidPosition() {
    return this.getValidPositions().has(this.ctx.playerFeet()) || this.getValidPositions().has(this.baritone.getPathingBehavior().pathStart());
  }
  /**
   * Handles the execution of the latest Movement State, and offers a Status to the calling class.
   */
  update() {
    this.ctx.player().getAbilities().flying = false;
    this.currentState = this.updateState(this.currentState);
    const feet = this.ctx.playerFeet();
    const onSlab = this.ctx.player().onGround() && (MovementHelper.isSlab(BlockStateInterface.get(this.ctx, feet).getBlock()) || MovementHelper.isSlab(BlockStateInterface.get(this.ctx, feet.below()).getBlock()));
    if (MovementHelper.isLiquid(this.ctx, this.ctx.playerFeet()) || this.ctx.player().isInWater()) {
      if (this.shouldSwim()) {
        this.currentState.setInput("SPRINT" /* SPRINT */, true);
        this.ctx.player().setSprinting(true);
        if (this.currentState.getStatus() === MovementStatus.RUNNING && this.ctx.player().isSwimming() && !this.ctx.player().onGround()) {
          this.holdWaterline();
          this.preTurnIntoTheBend();
        } else if (!this.ctx.player().isSwimming() && this.ctx.player().onGround() && !onSlab && this.ctx.player().position().y < this.dest.y + 0.6) {
          this.currentState.setInput("JUMP" /* JUMP */, true);
        }
      } else {
        if (this.baritone.settings().allowSwimming.value && this.ctx.player().isSwimming()) {
          this.currentState.setInput("SPRINT" /* SPRINT */, false);
          this.ctx.player().setSprinting(false);
        }
        if (!onSlab && this.ctx.player().position().y < this.dest.y + 0.6) {
          this.currentState.setInput("JUMP" /* JUMP */, true);
        }
      }
    }
    if (this.currentState.getStatus() === MovementStatus.PREPPING && this.baritone.settings().allowWalkOnMagmaBlocks.value && MovementHelper.steppingOnBlocks(this.ctx).some((block) => this.ctx.world().getBlockState(block).getBlock().name === "magma_block") && !MovementHelper.hasFrostWalker(this.ctx)) {
      this.currentState.setInput("SNEAK" /* SNEAK */, true);
    }
    if (this.ctx.player().isInWall()) {
      const selected = this.ctx.getSelectedBlock();
      if (selected !== null) {
        MovementHelper.switchToBestToolFor(this.ctx, BlockStateInterface.get(this.ctx, selected));
      }
      this.currentState.setInput("CLICK_LEFT" /* CLICK_LEFT */, true);
    }
    const rotation = this.currentState.getTarget().getRotation();
    if (rotation !== null) {
      this.baritone.getLookBehavior().updateTarget(rotation, this.currentState.getTarget().hasToForceRotations());
    }
    this.baritone.getInputOverrideHandler().clearAllKeys();
    this.currentState.getInputStates().forEach((forced, input) => {
      this.baritone.getInputOverrideHandler().setInputForceState(input, forced);
    });
    this.currentState.getInputStates().clear();
    if (this.currentState.getStatus().isComplete()) {
      this.baritone.getInputOverrideHandler().clearAllKeys();
    }
    return this.currentState.getStatus();
  }
  // Where the feet sit below the water surface while swimming along it (see upstream comment).
  static WATERLINE_DEPTH = 0.15;
  static DEST_CLEARANCE = 0.3;
  static SURFACE_AT_AIR = 100;
  static SWIM_JUMP_BOOST = 0.04;
  static SWIM_PULL = 0.06;
  static SWIM_PULL_STEEP = 0.085;
  static SWIM_STEEP_LOOK = -0.2;
  static WATER_DRAG_Y = 0.8;
  static WATERLINE_GAIN = 0.3;
  static WATERLINE_DAMPING = 0.9;
  static WATER_COAST_TICKS = 5;
  shouldSwim() {
    if (!this.baritone.settings().allowSwimming.value || !this.ctx.player().isInWater() || !this.baritone.settings().allowSprint.value || this.ctx.player().getFoodData().getFoodLevel() <= 6) {
      return false;
    }
    if (this.currentState.getStatus() === MovementStatus.PREPPING) {
      return false;
    }
    if (!this.ctx.player().onGround()) {
      return true;
    }
    const air = this.ctx.player().getAirSupply();
    if (this.ctx.player().isUnderWater()) {
      return air >= _Movement.SURFACE_AT_AIR;
    }
    return this.ctx.player().isSwimming() || air >= this.ctx.player().getMaxAirSupply();
  }
  holdWaterline() {
    const feetY = this.ctx.player().position().y;
    const surfaceY = feetY + this.ctx.player().getFluidHeight("water");
    const targetY = Math.max(surfaceY - _Movement.WATERLINE_DEPTH, this.dest.y + _Movement.DEST_CLEARANCE);
    const wanted = _Movement.WATERLINE_GAIN * (targetY - feetY) - _Movement.WATERLINE_DAMPING * this.ctx.player().getDeltaMovement().y;
    let pitch = _Movement.pitchForSwimVelocity(wanted);
    if (pitch === this.ctx.playerRotations().getPitch()) {
      pitch += 1e-4;
    }
    const swimPitch = pitch;
    const rotation = this.currentState.getTarget().getRotation();
    if (rotation !== null) {
      this.currentState.setTarget(new MovementTarget(rotation.withPitch(swimPitch), false));
    }
    this.currentState.setInput("JUMP" /* JUMP */, true);
  }
  preTurnIntoTheBend() {
    if (!MovementHelper.isWater(BlockStateInterface.get(this.ctx, this.dest))) {
      return;
    }
    if (this.dest.x === this.src.x && this.dest.z === this.src.z) {
      return;
    }
    const current = this.baritone.getPathingBehavior().getCurrent();
    if (current === null) {
      return;
    }
    const positions = current.getPath().positions();
    const pos = current.getPosition();
    if (pos + 2 >= positions.length) {
      return;
    }
    const next = positions[pos + 2];
    const ax = this.dest.x - this.src.x;
    const az = this.dest.z - this.src.z;
    const bx = next.x - this.dest.x;
    const bz = next.z - this.dest.z;
    if (bx === 0 && bz === 0) {
      return;
    }
    if (ax * bx + az * bz >= 0.99 * Math.hypot(ax, az) * Math.hypot(bx, bz)) {
      return;
    }
    const delta = this.ctx.player().getDeltaMovement();
    const speed = Math.hypot(delta.x, delta.z);
    const p = this.ctx.player().position();
    const dist = Math.hypot(this.dest.x + 0.5 - p.x, this.dest.z + 0.5 - p.z);
    if (dist < speed * _Movement.WATER_COAST_TICKS) {
      const yaw = RotationUtils.calcRotationFromVec3d(
        this.ctx.playerHead(),
        VecUtils.getBlockPosCenter(next),
        this.ctx.playerRotations()
      ).getYaw();
      const rotation = this.currentState.getTarget().getRotation();
      if (rotation !== null) {
        this.currentState.setTarget(new MovementTarget(new Rotation(yaw, rotation.getPitch()), false));
      }
    }
  }
  static pitchForSwimVelocity(velocity2) {
    let look = _Movement.lookForSwimVelocity(velocity2, _Movement.SWIM_PULL);
    if (look < _Movement.SWIM_STEEP_LOOK) {
      look = Math.min(_Movement.SWIM_STEEP_LOOK, _Movement.lookForSwimVelocity(velocity2, _Movement.SWIM_PULL_STEEP));
    }
    look = Math.max(-1, Math.min(1, look));
    return -Math.asin(look) * (180 / Math.PI);
  }
  static lookForSwimVelocity(velocity2, pull) {
    const carry = _Movement.WATER_DRAG_Y * (1 - pull);
    return (velocity2 * (1 - carry) - carry * _Movement.SWIM_JUMP_BOOST) / (_Movement.WATER_DRAG_Y * pull);
  }
  prepared(state) {
    if (state.getStatus() === MovementStatus.WAITING) {
      return true;
    }
    let somethingInTheWay = false;
    for (const blockPos of this.positionsToBreak) {
      if (this.hasFallingBlockEntityAt(blockPos) && this.baritone.settings().pauseMiningForFallingBlocks.value) {
        return false;
      }
      if (!MovementHelper.canWalkThrough(this.ctx, blockPos)) {
        somethingInTheWay = true;
        MovementHelper.switchToBestToolFor(this.ctx, BlockStateInterface.get(this.ctx, blockPos));
        const reachable = RotationUtils.reachable(this.ctx, blockPos, this.ctx.playerController().getBlockReachDistance());
        if (reachable !== null) {
          state.setTarget(new MovementTarget(reachable, true));
          if (this.ctx.isLookingAt(blockPos) || this.ctx.playerRotations().isReallyCloseTo(reachable)) {
            state.setInput("CLICK_LEFT" /* CLICK_LEFT */, true);
          }
          return false;
        }
        state.setTarget(new MovementTarget(RotationUtils.calcRotationFromVec3d(
          this.ctx.playerHead(),
          VecUtils.getBlockPosCenter(blockPos),
          this.ctx.playerRotations()
        ), true));
        state.setInput("CLICK_LEFT" /* CLICK_LEFT */, true);
        return false;
      }
    }
    if (somethingInTheWay) {
      state.setStatus(MovementStatus.UNREACHABLE);
      return true;
    }
    return true;
  }
  hasFallingBlockEntityAt(blockPos) {
    const aabb = new AABB(blockPos.x, blockPos.y, blockPos.z, blockPos.x + 1, blockPos.y + 1.1, blockPos.z + 1);
    for (const entity of this.ctx.entities()) {
      if (entity.getName() === "falling_block" && entity.getBoundingBox().intersects(aabb)) {
        return true;
      }
    }
    return false;
  }
  safeToCancel() {
    return this.safeToCancelState(this.currentState);
  }
  safeToCancelState(_currentState) {
    return true;
  }
  getSrc() {
    return this.src;
  }
  getDest() {
    return this.dest;
  }
  reset() {
    this.currentState = new MovementState().setStatus(MovementStatus.PREPPING);
  }
  /**
   * Calculate latest movement state. Gets called once a tick.
   */
  updateState(state) {
    if (!this.prepared(state)) {
      return state.setStatus(MovementStatus.PREPPING);
    } else if (state.getStatus() === MovementStatus.PREPPING) {
      state.setStatus(MovementStatus.WAITING);
    }
    if (state.getStatus() === MovementStatus.WAITING) {
      state.setStatus(MovementStatus.RUNNING);
    }
    return state;
  }
  getDirection() {
    return this.getDest().subtract(this.getSrc());
  }
  checkLoadedChunk(context) {
    this.calculatedWhileLoadedFlag = context.bsi.worldContainsLoadedChunk(this.dest.x, this.dest.z);
  }
  /** Worker-path reconstruction: sets the flag captured by Path#postProcess on the worker snapshot. */
  setCalculatedWhileLoaded(loaded) {
    this.calculatedWhileLoadedFlag = loaded;
  }
  calculatedWhileLoaded() {
    if (this.calculatedWhileLoadedFlag === null) {
      throw new Error("NullPointerException: calculatedWhileLoaded checked before checkLoadedChunk");
    }
    return this.calculatedWhileLoadedFlag;
  }
  resetBlockCache() {
    this.toBreakCached = null;
    this.toPlaceCached = null;
    this.toWalkIntoCached = null;
  }
  toBreak(bsi) {
    if (this.toBreakCached !== null) {
      return this.toBreakCached;
    }
    const result = [];
    for (const positionToBreak of this.positionsToBreak) {
      if (!MovementHelper.canWalkThrough(bsi, positionToBreak.x, positionToBreak.y, positionToBreak.z, this.baritone.settings())) {
        result.push(positionToBreak);
      }
    }
    this.toBreakCached = result;
    return result;
  }
  toPlace(bsi) {
    if (this.toPlaceCached !== null) {
      return this.toPlaceCached;
    }
    const result = [];
    if (this.positionToPlace !== null && !MovementHelper.canWalkOn(bsi, this.positionToPlace.x, this.positionToPlace.y, this.positionToPlace.z, this.baritone.settings())) {
      result.push(this.positionToPlace);
    }
    this.toPlaceCached = result;
    return result;
  }
  toWalkInto(_bsi) {
    if (this.toWalkIntoCached === null) {
      this.toWalkIntoCached = [];
    }
    return this.toWalkIntoCached;
  }
  toBreakAll() {
    return this.positionsToBreak;
  }
};

// src/pathing/movement/movements/MovementDownward.ts
var MovementDownward = class _MovementDownward extends Movement {
  numTicks = 0;
  constructor(baritone, start, end) {
    super(baritone, start, end, [end]);
  }
  reset() {
    super.reset();
    this.numTicks = 0;
  }
  calculateCost(context) {
    return _MovementDownward.cost(context, this.src.x, this.src.y, this.src.z);
  }
  calculateValidPositions() {
    return validPositionSet(this.src, this.dest);
  }
  static cost(context, x, y, z) {
    if (!context.allowDownward) {
      return COST_INF;
    }
    if (!MovementHelper.canWalkOn(context, x, y - 2, z)) {
      return COST_INF;
    }
    const down = context.get(x, y - 1, z);
    const downBlock = down.getBlock();
    const waterPenalty = context.waterPathPenalty(x, y, z, x, y - 1, z);
    if (downBlock.name === "ladder" || downBlock.name === "vine") {
      return LADDER_DOWN_ONE_COST + waterPenalty;
    } else {
      return FALL_N_BLOCKS_COST[1] + MovementHelper.getMiningDurationTicks(context, x, y - 1, z, down, false) + waterPenalty;
    }
  }
  updateState(state) {
    super.updateState(state);
    if (state.getStatus() !== MovementStatus.RUNNING) {
      return state;
    }
    if (this.ctx.playerFeet().equals(this.dest)) {
      return state.setStatus(MovementStatus.SUCCESS);
    } else if (!this.playerInValidPosition()) {
      return state.setStatus(MovementStatus.UNREACHABLE);
    }
    const diffX = this.ctx.player().position().x - (this.dest.getX() + 0.5);
    const diffZ = this.ctx.player().position().z - (this.dest.getZ() + 0.5);
    const ab = Math.sqrt(diffX * diffX + diffZ * diffZ);
    if (this.numTicks++ < 10 && ab < 0.2) {
      return state;
    }
    MovementHelper.moveTowards(this.ctx, state, this.positionsToBreak[0]);
    return state;
  }
};

// src/pathing/movement/movements/MovementPillar.ts
var MovementPillar = class _MovementPillar extends Movement {
  constructor(baritone, start, end) {
    super(baritone, start, end, [start.above(2)], start);
  }
  calculateCost(context) {
    return _MovementPillar.cost(context, this.src.x, this.src.y, this.src.z);
  }
  calculateValidPositions() {
    return validPositionSet(this.src, this.dest);
  }
  static cost(context, x, y, z) {
    const fromState = context.get(x, y, z);
    const from = fromState.getBlock();
    const ladder = MovementHelper.isClimbable(from);
    const fromDown = context.get(x, y - 1, z);
    if (!ladder) {
      if (MovementHelper.isClimbable(fromDown.getBlock())) {
        return COST_INF;
      }
      if (MovementHelper.isSlab(fromDown.getBlock()) && fromDown.getValue("type") === "bottom") {
        return COST_INF;
      }
    }
    const toBreak = context.get(x, y + 2, z);
    const toBreakBlock = toBreak.getBlock();
    if (MovementHelper.isFenceGate(toBreakBlock)) {
      return COST_INF;
    }
    const waterPenalty = context.waterPathPenalty(x, y, z, x, y + 1, z);
    let srcUp = null;
    if (MovementHelper.isWater(toBreak) && MovementHelper.isWater(fromState)) {
      srcUp = context.get(x, y + 1, z);
      if (MovementHelper.isWater(srcUp)) {
        return LADDER_UP_ONE_COST + waterPenalty;
      }
    }
    let placeCost = 0;
    if (!ladder) {
      placeCost = context.costOfPlacingAt(x, y, z, fromState);
      if (placeCost >= COST_INF) {
        return COST_INF;
      }
      if (MovementHelper.isAirBlock(fromDown.getBlock())) {
        placeCost += 0.1;
      }
    }
    if (MovementHelper.isLiquid(fromState) && !MovementHelper.canPlaceAgainst(context, x, y - 1, z, fromDown) || MovementHelper.isLiquid(fromDown) && !MovementHelper.isWaterloggedSolidTop(fromDown) && context.assumeWalkOnWater) {
      return COST_INF;
    }
    if ((from.name === "lily_pad" || MovementHelper.isCarpet(from)) && !fromDown.getFluidState().isEmpty()) {
      return COST_INF;
    }
    let hardness = MovementHelper.getMiningDurationTicks(context, x, y + 2, z, toBreak, true);
    if (hardness >= COST_INF) {
      return COST_INF;
    }
    if (hardness !== 0) {
      if (MovementHelper.isClimbable(toBreakBlock)) {
        hardness = 0;
      } else {
        const check = context.get(x, y + 3, z);
        if (MovementHelper.isFallingBlock(check.getBlock())) {
          if (srcUp === null) {
            srcUp = context.get(x, y + 1, z);
          }
          if (!MovementHelper.isFallingBlock(toBreakBlock) || !MovementHelper.isFallingBlock(srcUp.getBlock())) {
            return COST_INF;
          }
        }
      }
    }
    if (ladder) {
      return LADDER_UP_ONE_COST + hardness * 5 + waterPenalty;
    } else {
      return JUMP_ONE_BLOCK_COST + placeCost + context.jumpPenalty + hardness + waterPenalty;
    }
  }
  updateState(state) {
    super.updateState(state);
    if (state.getStatus() !== MovementStatus.RUNNING) {
      return state;
    }
    if (this.ctx.playerFeet().y < this.src.y) {
      return state.setStatus(MovementStatus.UNREACHABLE);
    }
    const fromDown = BlockStateInterface.get(this.ctx, this.src);
    if (MovementHelper.isWater(fromDown) && MovementHelper.isWater(this.ctx, this.dest)) {
      state.setTarget(new MovementTarget(RotationUtils.calcRotationFromVec3d(
        this.ctx.playerHead(),
        VecUtils.getBlockPosCenter(this.dest),
        this.ctx.playerRotations()
      ), false));
      const destCenter = VecUtils.getBlockPosCenter(this.dest);
      if (Math.abs(this.ctx.player().position().x - destCenter.x) > 0.2 || Math.abs(this.ctx.player().position().z - destCenter.z) > 0.2) {
        state.setInput("MOVE_FORWARD" /* MOVE_FORWARD */, true);
      }
      if (this.ctx.playerFeet().equals(this.dest)) {
        return state.setStatus(MovementStatus.SUCCESS);
      }
      return state;
    }
    const ladder = MovementHelper.isClimbable(fromDown.getBlock());
    const rotation = RotationUtils.calcRotationFromVec3d(
      this.ctx.playerHead(),
      VecUtils.getBlockPosCenter(this.positionToPlace),
      this.ctx.playerRotations()
    );
    if (!ladder) {
      state.setTarget(new MovementTarget(this.ctx.playerRotations().withPitch(rotation.getPitch()), true));
    }
    let blockIsThere = MovementHelper.canWalkOn(this.ctx, this.src) || ladder;
    if (ladder) {
      if (this.ctx.playerFeet().equals(this.dest)) {
        return state.setStatus(MovementStatus.SUCCESS);
      }
      MovementHelper.moveTowards(this.ctx, state, this.dest);
      state.setInput("JUMP" /* JUMP */, true);
      return state;
    } else {
      if (!getInventoryBehavior(this.baritone).selectThrowawayForLocation(true, this.src.x, this.src.y, this.src.z)) {
        return state.setStatus(MovementStatus.UNREACHABLE);
      }
      state.setInput("SNEAK" /* SNEAK */, true);
      const diffX = this.ctx.player().position().x - (this.dest.getX() + 0.5);
      const diffZ = this.ctx.player().position().z - (this.dest.getZ() + 0.5);
      const dist = Math.sqrt(diffX * diffX + diffZ * diffZ);
      const delta = this.ctx.player().getDeltaMovement();
      const flatMotion = Math.sqrt(delta.x * delta.x + delta.z * delta.z);
      if (dist > 0.17) {
        state.setInput("MOVE_FORWARD" /* MOVE_FORWARD */, true);
        state.setTarget(new MovementTarget(rotation, true));
      } else if (flatMotion < 0.05) {
        state.setInput("JUMP" /* JUMP */, this.ctx.player().position().y < this.dest.getY());
      }
      if (!blockIsThere) {
        const frState = BlockStateInterface.get(this.ctx, this.src);
        const fr = frState.getBlock();
        if (!(MovementHelper.isAirBlock(fr) || MovementHelper.canBeReplaced(frState))) {
          const reach = RotationUtils.reachable(
            this.ctx,
            this.src,
            this.ctx.playerController().getBlockReachDistance()
          );
          if (reach !== null) {
            state.setTarget(new MovementTarget(reach, true));
          }
          state.setInput("JUMP" /* JUMP */, false);
          state.setInput("CLICK_LEFT" /* CLICK_LEFT */, true);
          blockIsThere = false;
        } else if (this.ctx.player().isCrouching() && (this.ctx.isLookingAt(this.src.below()) || this.ctx.isLookingAt(this.src)) && this.ctx.player().position().y > this.dest.getY() + 0.1) {
          state.setInput("CLICK_RIGHT" /* CLICK_RIGHT */, true);
        }
      }
    }
    if (this.ctx.playerFeet().equals(this.dest) && blockIsThere) {
      return state.setStatus(MovementStatus.SUCCESS);
    }
    return state;
  }
  prepared(state) {
    if (this.ctx.playerFeet().equals(this.src) || this.ctx.playerFeet().equals(this.src.below())) {
      const block = BlockStateInterface.getBlock(this.ctx, this.src.below());
      if (MovementHelper.isClimbable(block)) {
        state.setInput("SNEAK" /* SNEAK */, true);
      }
    }
    if (MovementHelper.isWater(this.ctx, this.dest.above())) {
      return true;
    }
    return super.prepared(state);
  }
};

// src/pathing/movement/movements/MovementTraverse.ts
import { Vec3 as Vec37 } from "vec3";
var MovementTraverse = class _MovementTraverse extends Movement {
  /**
   * Did we have to place a bridge block or was it always there
   */
  wasTheBridgeBlockAlwaysThere = true;
  constructor(baritone, from, to) {
    super(baritone, from, to, [to.above(), to], to.below());
  }
  reset() {
    super.reset();
    this.wasTheBridgeBlockAlwaysThere = true;
  }
  calculateCost(context) {
    return _MovementTraverse.cost(context, this.src.x, this.src.y, this.src.z, this.dest.x, this.dest.z);
  }
  calculateValidPositions() {
    return validPositionSet(this.src, this.dest);
  }
  static cost(context, x, y, z, destX, destZ) {
    const waterPenalty = context.waterPathPenalty(x, y, z, destX, y, destZ);
    const pb0 = context.get(destX, y + 1, destZ);
    const pb1 = context.get(destX, y, destZ);
    const destOn = context.get(destX, y - 1, destZ);
    const srcDown = context.get(x, y - 1, z);
    const srcDownBlock = srcDown.getBlock();
    const standingOnABlock = MovementHelper.mustBeSolidToWalkOn(context, x, y - 1, z, srcDown);
    const frostWalker = standingOnABlock && !context.assumeWalkOnWater && MovementHelper.canUseFrostWalker(context, destOn);
    if (frostWalker || MovementHelper.canWalkOn(context, destX, y - 1, destZ, destOn)) {
      let WC = WALK_ONE_BLOCK_COST;
      let water = false;
      let sneaking = false;
      if (MovementHelper.isWater(pb0) || MovementHelper.isWater(pb1)) {
        WC = context.waterWalkSpeed;
        water = true;
      } else {
        if (destOn.getBlock().name === "soul_sand") {
          WC += (WALK_ONE_OVER_SOUL_SAND_COST - WALK_ONE_BLOCK_COST) / 2;
        } else if (frostWalker) {
        } else if (destOn.getBlock().name === "water") {
          WC += context.walkOnWaterOnePenalty;
        }
        if (srcDownBlock.name === "soul_sand") {
          WC += (WALK_ONE_OVER_SOUL_SAND_COST - WALK_ONE_BLOCK_COST) / 2;
        } else if (context.allowWalkOnMagmaBlocks && srcDownBlock.name === "magma_block") {
          if (context.frostWalker === 0) {
            sneaking = true;
          }
          WC += sneaking ? (SNEAK_ONE_BLOCK_COST - WALK_ONE_BLOCK_COST) / 2 : 0;
        }
      }
      let hardness1 = MovementHelper.getMiningDurationTicks(context, destX, y, destZ, pb1, false);
      if (hardness1 >= COST_INF) {
        return COST_INF;
      }
      let hardness2 = MovementHelper.getMiningDurationTicks(context, destX, y + 1, destZ, pb0, true);
      if (hardness1 === 0 && hardness2 === 0) {
        if (!water && !sneaking && context.canSprint) {
          WC *= SPRINT_MULTIPLIER;
        }
        return WC + waterPenalty;
      }
      if (MovementHelper.isClimbable(srcDownBlock)) {
        hardness1 *= 5;
        hardness2 *= 5;
      }
      return WC + hardness1 + hardness2 + waterPenalty;
    } else {
      if (MovementHelper.isClimbable(srcDownBlock)) {
        return COST_INF;
      }
      if (MovementHelper.isReplaceable(destX, y - 1, destZ, destOn, context.bsi)) {
        const throughWater = MovementHelper.isWater(pb0) || MovementHelper.isWater(pb1);
        if (MovementHelper.isWater(destOn) && throughWater) {
          return COST_INF;
        }
        const placeCost = context.costOfPlacingAt(destX, y - 1, destZ, destOn);
        if (placeCost >= COST_INF) {
          return COST_INF;
        }
        let hardness1 = MovementHelper.getMiningDurationTicks(context, destX, y, destZ, pb1, false);
        if (hardness1 >= COST_INF) {
          return COST_INF;
        }
        let hardness2 = MovementHelper.getMiningDurationTicks(context, destX, y + 1, destZ, pb0, true);
        let WC = throughWater ? context.waterWalkSpeed : WALK_ONE_BLOCK_COST;
        for (let i = 0; i < 5; i++) {
          const dir = Movement.HORIZONTALS_BUT_ALSO_DOWN_____SO_EVERY_DIRECTION_EXCEPT_UP[i];
          const againstX = destX + dir.getStepX();
          const againstY = y - 1 + dir.getStepY();
          const againstZ = destZ + dir.getStepZ();
          if (againstX === x && againstZ === z) {
            continue;
          }
          if (MovementHelper.canPlaceAgainst(context, againstX, againstY, againstZ)) {
            return WC + placeCost + hardness1 + hardness2 + waterPenalty;
          }
        }
        if (srcDownBlock.name === "soul_sand" || MovementHelper.isSlab(srcDownBlock) && srcDown.getValue("type") !== "double") {
          return COST_INF;
        }
        if (!standingOnABlock) {
          return COST_INF;
        }
        const blockSrc = context.getBlock(x, y, z);
        if ((blockSrc.name === "lily_pad" || MovementHelper.isCarpet(blockSrc)) && !srcDown.getFluidState().isEmpty()) {
          return COST_INF;
        }
        WC = WC * (SNEAK_ONE_BLOCK_COST / WALK_ONE_BLOCK_COST);
        return WC + placeCost + hardness1 + hardness2 + waterPenalty;
      }
      return COST_INF;
    }
  }
  updateState(state) {
    super.updateState(state);
    const settings = this.baritone.settings();
    const pb0 = BlockStateInterface.get(this.ctx, this.positionsToBreak[0]);
    const pb1 = BlockStateInterface.get(this.ctx, this.positionsToBreak[1]);
    if (state.getStatus() !== MovementStatus.RUNNING) {
      if (!settings.walkWhileBreaking.value) {
        return state;
      }
      if (state.getStatus() !== MovementStatus.PREPPING) {
        return state;
      }
      if (MovementHelper.avoidWalkingInto(pb0, settings)) {
        return state;
      }
      if (MovementHelper.avoidWalkingInto(pb1, settings)) {
        return state;
      }
      const pos = this.ctx.player().position();
      const dist = Math.max(Math.abs(pos.x - (this.dest.getX() + 0.5)), Math.abs(pos.z - (this.dest.getZ() + 0.5)));
      if (dist < 0.83) {
        return state;
      }
      if (state.getTarget().getRotation() === null) {
        return state;
      }
      const yawToDest = RotationUtils.calcRotationFromVec3d(
        this.ctx.playerHead(),
        VecUtils.calculateBlockCenter(this.ctx.world(), this.dest),
        this.ctx.playerRotations()
      ).getYaw();
      let pitchToBreak = state.getTarget().getRotation().getPitch();
      if (MovementHelper.isBlockNormalCube(pb0) || MovementHelper.isAirBlock(pb0) && (MovementHelper.isBlockNormalCube(pb1) || MovementHelper.isAirBlock(pb1))) {
        pitchToBreak = 26;
      }
      return state.setTarget(new MovementTarget(new Rotation(yawToDest, pitchToBreak), true)).setInput("MOVE_FORWARD" /* MOVE_FORWARD */, true).setInput("SPRINT" /* SPRINT */, true);
    }
    const fd = BlockStateInterface.get(this.ctx, this.src.below()).getBlock();
    const ladder = MovementHelper.isClimbable(fd);
    state.setInput(
      "SNEAK" /* SNEAK */,
      settings.allowWalkOnMagmaBlocks.value && MovementHelper.steppingOnBlocks(this.ctx).some((block) => this.ctx.world().getBlockState(block).getBlock().name === "magma_block") && !MovementHelper.hasFrostWalker(this.ctx)
    );
    if (!MovementHelper.openDoors(this.ctx, state, this.src, this.dest)) {
      return state;
    }
    if (MovementHelper.isFenceGate(pb0.getBlock()) || MovementHelper.isFenceGate(pb1.getBlock())) {
      const blocked = !MovementHelper.isGatePassable(this.ctx, this.positionsToBreak[0], this.src.above()) ? this.positionsToBreak[0] : !MovementHelper.isGatePassable(this.ctx, this.positionsToBreak[1], this.src) ? this.positionsToBreak[1] : null;
      if (blocked !== null) {
        const rotation = RotationUtils.reachable(this.ctx, blocked);
        if (rotation !== null) {
          state.setTarget(new MovementTarget(rotation, true));
          if (this.ctx.isLookingAt(blocked)) {
            state.setInput("CLICK_RIGHT" /* CLICK_RIGHT */, true);
          }
          return state;
        }
      }
    }
    const positionToPlace = this.positionToPlace;
    const isTheBridgeBlockThere = MovementHelper.canWalkOn(this.ctx, positionToPlace) || ladder || MovementHelper.canUseFrostWalker(this.ctx, positionToPlace);
    const feet = this.ctx.playerFeet();
    if (feet.getY() !== this.dest.getY() && !ladder) {
      this.baritone.logDebug("Wrong Y coordinate");
      if (feet.getY() < this.dest.getY()) {
        console.log("In movement traverse");
        return state.setInput("JUMP" /* JUMP */, true);
      }
      return state;
    }
    if (isTheBridgeBlockThere) {
      if (feet.equals(this.dest)) {
        return state.setStatus(MovementStatus.SUCCESS);
      }
      if (settings.overshootTraverse.value && (feet.equals(this.dest.offset(this.getDirection())) || feet.equals(this.dest.offset(this.getDirection()).offset(this.getDirection())))) {
        return state.setStatus(MovementStatus.SUCCESS);
      }
      const low = BlockStateInterface.get(this.ctx, this.src).getBlock();
      const high = BlockStateInterface.get(this.ctx, this.src.above()).getBlock();
      if (this.ctx.player().position().y > this.src.y + 0.1 && !this.ctx.player().onGround() && !this.ctx.player().isInWater() && (MovementHelper.isClimbable(low) || MovementHelper.isClimbable(high))) {
        return state;
      }
      const into = this.dest.subtract(this.src).offset(this.dest);
      const intoBelow = BlockStateInterface.get(this.ctx, into);
      const intoAbove = BlockStateInterface.get(this.ctx, into.above());
      if (this.wasTheBridgeBlockAlwaysThere && (!MovementHelper.isLiquid(this.ctx, feet) || settings.sprintInWater.value) && (!MovementHelper.avoidWalkingInto(intoBelow, settings) || MovementHelper.isWater(intoBelow)) && !MovementHelper.avoidWalkingInto(intoAbove, settings)) {
        state.setInput("SPRINT" /* SPRINT */, true);
      }
      const destDown = BlockStateInterface.get(this.ctx, this.dest.below());
      if (feet.getY() !== this.dest.getY() && ladder && MovementHelper.isClimbable(destDown.getBlock())) {
        state.setInput("JUMP" /* JUMP */, true);
      }
      MovementHelper.moveTowards(this.ctx, state, this.positionsToBreak[0]);
      return state;
    } else {
      this.wasTheBridgeBlockAlwaysThere = false;
      const standingOn = BlockStateInterface.get(this.ctx, feet.below()).getBlock();
      if (standingOn.name === "soul_sand" || MovementHelper.isSlab(standingOn)) {
        const pos2 = this.ctx.player().position();
        const dist = Math.max(Math.abs(this.dest.getX() + 0.5 - pos2.x), Math.abs(this.dest.getZ() + 0.5 - pos2.z));
        if (dist < 0.85) {
          MovementHelper.moveTowards(this.ctx, state, this.dest);
          return state.setInput("MOVE_FORWARD" /* MOVE_FORWARD */, false).setInput("MOVE_BACK" /* MOVE_BACK */, true);
        }
      }
      const pos = this.ctx.player().position();
      const dist1 = Math.max(Math.abs(pos.x - (this.dest.getX() + 0.5)), Math.abs(pos.z - (this.dest.getZ() + 0.5)));
      const p = MovementHelper.attemptToPlaceABlock(
        state,
        this.baritone,
        this.dest.below(),
        false,
        !settings.assumeSafeWalk.value
      );
      if ((p === "READY_TO_PLACE" /* READY_TO_PLACE */ || dist1 < 0.6) && !settings.assumeSafeWalk.value) {
        state.setInput("SNEAK" /* SNEAK */, true);
      }
      switch (p) {
        case "READY_TO_PLACE" /* READY_TO_PLACE */: {
          if (this.ctx.player().isCrouching() || settings.assumeSafeWalk.value) {
            state.setInput("CLICK_RIGHT" /* CLICK_RIGHT */, true);
          }
          return state;
        }
        case "ATTEMPTING" /* ATTEMPTING */: {
          if (dist1 > 0.83) {
            const yaw = RotationUtils.calcRotationFromVec3d(
              this.ctx.playerHead(),
              VecUtils.getBlockPosCenter(this.dest),
              this.ctx.playerRotations()
            ).getYaw();
            const targetRotation = state.getTarget().rotation;
            if (targetRotation !== null && Math.abs(targetRotation.getYaw() - yaw) < 0.1) {
              return state.setInput("MOVE_FORWARD" /* MOVE_FORWARD */, true);
            }
          } else if (state.getTarget().rotation !== null && this.ctx.playerRotations().isReallyCloseTo(state.getTarget().rotation)) {
            return state.setInput("CLICK_LEFT" /* CLICK_LEFT */, true);
          }
          return state;
        }
        default:
          break;
      }
      if (feet.equals(this.dest)) {
        const faceX = (this.dest.getX() + this.src.getX() + 1) * 0.5;
        const faceY = (this.dest.getY() + this.src.getY() - 1) * 0.5;
        const faceZ = (this.dest.getZ() + this.src.getZ() + 1) * 0.5;
        const goalLook = this.src.below();
        const backToFace = RotationUtils.calcRotationFromVec3d(
          this.ctx.playerHead(),
          new Vec37(faceX, faceY, faceZ),
          this.ctx.playerRotations()
        );
        const pitch = backToFace.getPitch();
        const dist2 = Math.max(Math.abs(pos.x - faceX), Math.abs(pos.z - faceZ));
        if (dist2 < 0.29) {
          const yaw = RotationUtils.calcRotationFromVec3d(
            VecUtils.getBlockPosCenter(this.dest),
            this.ctx.playerHead(),
            this.ctx.playerRotations()
          ).getYaw();
          state.setTarget(new MovementTarget(new Rotation(yaw, pitch), true));
          state.setInput("MOVE_BACK" /* MOVE_BACK */, true);
        } else {
          state.setTarget(new MovementTarget(backToFace, true));
        }
        if (this.ctx.isLookingAt(goalLook)) {
          return state.setInput("CLICK_RIGHT" /* CLICK_RIGHT */, true);
        }
        if (state.getTarget().rotation !== null && this.ctx.playerRotations().isReallyCloseTo(state.getTarget().rotation)) {
          state.setInput("CLICK_LEFT" /* CLICK_LEFT */, true);
        }
        return state;
      }
      MovementHelper.moveTowardsWithSlightRotation(this.ctx, state, this.dest);
      return state;
    }
  }
  safeToCancelState(state) {
    return state.getStatus() !== MovementStatus.RUNNING || MovementHelper.canWalkOn(this.ctx, this.dest.below());
  }
  prepared(state) {
    if (this.ctx.playerFeet().equals(this.src) || this.ctx.playerFeet().equals(this.src.below())) {
      const block = BlockStateInterface.getBlock(this.ctx, this.src.below());
      if (MovementHelper.isClimbable(block)) {
        state.setInput("SNEAK" /* SNEAK */, true);
      }
    }
    return super.prepared(state);
  }
};

// src/pathing/movement/movements/MovementAscend.ts
var MovementAscend = class _MovementAscend extends Movement {
  ticksWithoutPlacement = 0;
  constructor(baritone, src, dest) {
    super(baritone, src, dest, [dest, src.above(2), dest.above()], dest.below());
  }
  reset() {
    super.reset();
    this.ticksWithoutPlacement = 0;
  }
  calculateCost(context) {
    return _MovementAscend.cost(context, this.src.x, this.src.y, this.src.z, this.dest.x, this.dest.z);
  }
  calculateValidPositions() {
    const prior = new BetterBlockPos(this.src.subtract(this.getDirection()).above());
    return validPositionSet(this.src, this.src.above(), this.dest, prior, prior.above());
  }
  static cost(context, x, y, z, destX, destZ) {
    const toPlace = context.get(destX, y, destZ);
    let additionalPlacementCost = 0;
    if (!MovementHelper.canWalkOn(context, destX, y, destZ, toPlace)) {
      additionalPlacementCost = context.costOfPlacingAt(destX, y, destZ, toPlace);
      if (additionalPlacementCost >= COST_INF) {
        return COST_INF;
      }
      if (!MovementHelper.isReplaceable(destX, y, destZ, toPlace, context.bsi)) {
        return COST_INF;
      }
      let foundPlaceOption = false;
      for (let i = 0; i < 5; i++) {
        const dir = Movement.HORIZONTALS_BUT_ALSO_DOWN_____SO_EVERY_DIRECTION_EXCEPT_UP[i];
        const againstX = destX + dir.getStepX();
        const againstY = y + dir.getStepY();
        const againstZ = destZ + dir.getStepZ();
        if (againstX === x && againstZ === z) {
          continue;
        }
        if (MovementHelper.canPlaceAgainst(context, againstX, againstY, againstZ)) {
          foundPlaceOption = true;
          break;
        }
      }
      if (!foundPlaceOption) {
        return COST_INF;
      }
    }
    const srcUp2 = context.get(x, y + 2, z);
    if (MovementHelper.isFallingBlock(context.get(x, y + 3, z).getBlock()) && (MovementHelper.canWalkThrough(context, x, y + 1, z) || !MovementHelper.isFallingBlock(srcUp2.getBlock()))) {
      return COST_INF;
    }
    const srcDown = context.get(x, y - 1, z);
    if (MovementHelper.isClimbable(srcDown.getBlock())) {
      return COST_INF;
    }
    const jumpingFromBottomSlab = MovementHelper.isBottomSlab(srcDown);
    const jumpingToBottomSlab = MovementHelper.isBottomSlab(toPlace);
    if (jumpingFromBottomSlab && !jumpingToBottomSlab && !MovementHelper.isWater(context.get(x, y, z))) {
      return COST_INF;
    }
    let walk;
    if (jumpingToBottomSlab) {
      if (jumpingFromBottomSlab) {
        walk = Math.max(JUMP_ONE_BLOCK_COST, WALK_ONE_BLOCK_COST);
        walk += context.jumpPenalty;
      } else {
        walk = WALK_ONE_BLOCK_COST;
      }
    } else {
      if (toPlace.getBlock().name === "soul_sand") {
        walk = WALK_ONE_OVER_SOUL_SAND_COST;
      } else if (toPlace.getBlock().name === "magma_block") {
        if (context.frostWalker === 0) {
          walk = SNEAK_ONE_BLOCK_COST;
        } else {
          walk = WALK_ONE_BLOCK_COST;
        }
      } else {
        walk = Math.max(JUMP_ONE_BLOCK_COST, WALK_ONE_BLOCK_COST);
      }
      walk += context.jumpPenalty;
    }
    let totalCost = walk + additionalPlacementCost;
    totalCost += MovementHelper.getMiningDurationTicks(context, x, y + 2, z, srcUp2, false);
    if (totalCost >= COST_INF) {
      return COST_INF;
    }
    totalCost += MovementHelper.getMiningDurationTicks(context, destX, y + 1, destZ, false);
    if (totalCost >= COST_INF) {
      return COST_INF;
    }
    totalCost += MovementHelper.getMiningDurationTicks(context, destX, y + 2, destZ, true);
    totalCost += context.waterPathPenalty(x, y, z, destX, y + 1, destZ);
    return totalCost;
  }
  updateState(state) {
    if (this.ctx.playerFeet().y < this.src.y) {
      return state.setStatus(MovementStatus.UNREACHABLE);
    }
    super.updateState(state);
    if (state.getStatus() !== MovementStatus.RUNNING) {
      return state;
    }
    if (this.ctx.playerFeet().equals(this.dest) || this.ctx.playerFeet().equals(this.dest.offset(this.getDirection().below()))) {
      return state.setStatus(MovementStatus.SUCCESS);
    }
    if (!MovementHelper.openDoors(this.ctx, state, this.src.above(), this.dest)) {
      return state;
    }
    const positionToPlace = this.positionToPlace;
    const jumpingOnto = BlockStateInterface.get(this.ctx, positionToPlace);
    if (!MovementHelper.canWalkOn(this.ctx, positionToPlace, jumpingOnto)) {
      this.ticksWithoutPlacement++;
      if (MovementHelper.attemptToPlaceABlock(state, this.baritone, this.dest.below(), false, true) === "READY_TO_PLACE" /* READY_TO_PLACE */) {
        state.setInput("SNEAK" /* SNEAK */, true);
        if (this.ctx.player().isCrouching()) {
          state.setInput("CLICK_RIGHT" /* CLICK_RIGHT */, true);
        }
      }
      if (this.ticksWithoutPlacement > 10) {
        state.setInput("MOVE_BACK" /* MOVE_BACK */, true);
      }
      return state;
    }
    MovementHelper.moveTowards(this.ctx, state, this.dest);
    state.setInput(
      "SNEAK" /* SNEAK */,
      this.baritone.settings().allowWalkOnMagmaBlocks.value && jumpingOnto.getBlock().name === "magma_block" && !MovementHelper.hasFrostWalker(this.ctx)
    );
    if (MovementHelper.isBottomSlab(jumpingOnto) && !MovementHelper.isBottomSlab(BlockStateInterface.get(this.ctx, this.src.below()))) {
      return state;
    }
    if (this.baritone.settings().assumeStep.value || this.ctx.playerFeet().equals(this.src.above())) {
      return state;
    }
    const xAxis = Math.abs(this.src.getX() - this.dest.getX());
    const zAxis = Math.abs(this.src.getZ() - this.dest.getZ());
    const pos = this.ctx.player().position();
    const flatDistToNext = xAxis * Math.abs(this.dest.getX() + 0.5 - pos.x) + zAxis * Math.abs(this.dest.getZ() + 0.5 - pos.z);
    const sideDist = zAxis * Math.abs(this.dest.getX() + 0.5 - pos.x) + xAxis * Math.abs(this.dest.getZ() + 0.5 - pos.z);
    const lateralMotion = xAxis * this.ctx.player().getDeltaMovement().z + zAxis * this.ctx.player().getDeltaMovement().x;
    if (Math.abs(lateralMotion) > 0.1) {
      return state;
    }
    if (this.headBonkClear()) {
      return state.setInput("JUMP" /* JUMP */, true);
    }
    if (flatDistToNext > 1.2 || sideDist > 0.2) {
      return state;
    }
    return state.setInput("JUMP" /* JUMP */, true);
  }
  headBonkClear() {
    const startUp = this.src.above(2);
    for (let i = 0; i < 4; i++) {
      const check = startUp.relative(Direction.from2DDataValue(i));
      if (!MovementHelper.canWalkThrough(this.ctx, check)) {
        return false;
      }
    }
    return true;
  }
  safeToCancelState(state) {
    return state.getStatus() !== MovementStatus.RUNNING || this.ticksWithoutPlacement === 0;
  }
};

// src/pathing/movement/movements/MovementDescend.ts
import { Vec3 as Vec38 } from "vec3";
var MovementDescend = class _MovementDescend extends Movement {
  numTicks = 0;
  forceSafeModeFlag = false;
  constructor(baritone, start, end) {
    super(baritone, start, end, [end.above(2), end.above(), end], end.below());
  }
  reset() {
    super.reset();
    this.numTicks = 0;
    this.forceSafeModeFlag = false;
  }
  /**
   * Called by PathExecutor if needing safeMode can only be detected with knowledge about the next movement
   */
  forceSafeMode() {
    this.forceSafeModeFlag = true;
  }
  calculateCost(context) {
    const result = new MutableMoveResult();
    _MovementDescend.cost(context, this.src.x, this.src.y, this.src.z, this.dest.x, this.dest.z, result);
    if (result.y !== this.dest.y) {
      return COST_INF;
    }
    return result.cost;
  }
  calculateValidPositions() {
    return validPositionSet(this.src, this.dest.above(), this.dest);
  }
  static cost(context, x, y, z, destX, destZ, res) {
    let totalCost = 0;
    const destDown = context.get(destX, y - 1, destZ);
    totalCost += MovementHelper.getMiningDurationTicks(context, destX, y - 1, destZ, destDown, false);
    if (totalCost >= COST_INF) {
      return;
    }
    totalCost += MovementHelper.getMiningDurationTicks(context, destX, y, destZ, false);
    if (totalCost >= COST_INF) {
      return;
    }
    totalCost += MovementHelper.getMiningDurationTicks(context, destX, y + 1, destZ, true);
    if (totalCost >= COST_INF) {
      return;
    }
    const fromDown = context.get(x, y - 1, z).getBlock();
    if (MovementHelper.isClimbable(fromDown)) {
      return;
    }
    const below = context.get(destX, y - 2, destZ);
    if (!MovementHelper.canWalkOn(context, destX, y - 2, destZ, below)) {
      _MovementDescend.dynamicFallCost(context, x, y, z, destX, destZ, totalCost, below, res);
      return;
    }
    if (destDown.getBlock().name === "ladder" || destDown.getBlock().name === "vine") {
      return;
    }
    if (MovementHelper.canUseFrostWalker(context, destDown)) {
      return;
    }
    let walk = WALK_OFF_BLOCK_COST;
    if (fromDown.name === "soul_sand") {
      walk *= WALK_ONE_OVER_SOUL_SAND_COST / WALK_ONE_BLOCK_COST;
    }
    totalCost += walk + Math.max(FALL_N_BLOCKS_COST[1], CENTER_AFTER_FALL_COST);
    res.x = destX;
    res.y = y - 1;
    res.z = destZ;
    res.cost = totalCost + context.waterPathPenalty(x, y, z, destX, y - 1, destZ);
  }
  static dynamicFallCost(context, x, y, z, destX, destZ, frontBreak, below, res) {
    if (frontBreak !== 0 && MovementHelper.isFallingBlock(context.get(destX, y + 2, destZ).getBlock())) {
      return false;
    }
    if (!MovementHelper.canWalkThrough(context, destX, y - 2, destZ, below)) {
      return false;
    }
    let costSoFar = 0;
    let effectiveStartHeight = y;
    for (let fallHeight = 3; ; fallHeight++) {
      const newY = y - fallHeight;
      if (newY < context.minY) {
        return false;
      }
      const reachedMinimum = fallHeight >= context.minFallHeight;
      const ontoBlock = context.get(destX, newY, destZ);
      const unprotectedFallHeight = fallHeight - (y - effectiveStartHeight);
      const tentativeCost = WALK_OFF_BLOCK_COST + FALL_N_BLOCKS_COST[unprotectedFallHeight] + frontBreak + costSoFar;
      if (reachedMinimum && MovementHelper.isWater(ontoBlock) && !MovementHelper.isWaterloggedSolidTop(ontoBlock)) {
        if (unprotectedFallHeight > context.maxFallHeightNoWater + 1) {
          return false;
        }
        if (!MovementHelper.canWalkThrough(context, destX, newY, destZ, ontoBlock)) {
          return false;
        }
        if (context.assumeWalkOnWater) {
          return false;
        }
        if (MovementHelper.isFlowing(destX, newY, destZ, ontoBlock, context.bsi)) {
          return false;
        }
        if (!MovementHelper.canWalkOn(context, destX, newY - 1, destZ)) {
          return false;
        }
        res.x = destX;
        res.y = newY;
        res.z = destZ;
        res.cost = tentativeCost + context.waterPathPenalty(x, y, z, destX, newY, destZ);
        return false;
      }
      if (reachedMinimum && context.allowFallIntoLava && MovementHelper.isLava(ontoBlock)) {
        res.x = destX;
        res.y = newY;
        res.z = destZ;
        res.cost = tentativeCost + context.waterPathPenalty(x, y, z, destX, newY, destZ);
        return false;
      }
      if (unprotectedFallHeight <= 11 && MovementHelper.isClimbable(ontoBlock.getBlock())) {
        costSoFar += FALL_N_BLOCKS_COST[unprotectedFallHeight - 1];
        costSoFar += LADDER_DOWN_ONE_COST;
        effectiveStartHeight = newY;
        continue;
      }
      if (MovementHelper.canWalkThrough(context, destX, newY, destZ, ontoBlock)) {
        continue;
      }
      if (!MovementHelper.canWalkOn(context, destX, newY, destZ, ontoBlock)) {
        return false;
      }
      if (MovementHelper.isBottomSlab(ontoBlock)) {
        return false;
      }
      if (reachedMinimum && unprotectedFallHeight <= context.maxFallHeightNoWater + 1) {
        res.x = destX;
        res.y = newY + 1;
        res.z = destZ;
        res.cost = tentativeCost + context.waterPathPenalty(x, y, z, destX, newY + 1, destZ);
        return false;
      }
      if (reachedMinimum && context.hasWaterBucket && unprotectedFallHeight <= context.maxFallHeightBucket + 1) {
        if (MovementHelper.isLiquidBlockContainerAcceptingWater(ontoBlock)) {
          return false;
        }
        res.x = destX;
        res.y = newY + 1;
        res.z = destZ;
        res.cost = tentativeCost + context.placeBucketCost() + context.waterPathPenalty(x, y, z, destX, newY + 1, destZ);
        return true;
      } else {
        return false;
      }
    }
  }
  updateState(state) {
    super.updateState(state);
    if (state.getStatus() !== MovementStatus.RUNNING) {
      return state;
    }
    const playerFeet = this.ctx.playerFeet();
    const fakeDest = new BlockPos(
      this.dest.getX() * 2 - this.src.getX(),
      this.dest.getY(),
      this.dest.getZ() * 2 - this.src.getZ()
    );
    if ((playerFeet.equals(this.dest) || playerFeet.equals(fakeDest)) && (MovementHelper.isLiquid(this.ctx, this.dest) || this.ctx.player().position().y - this.dest.getY() < 0.5)) {
      return state.setStatus(MovementStatus.SUCCESS);
    }
    if (!MovementHelper.openDoors(this.ctx, state, this.src, this.dest.above())) {
      return state;
    }
    if (this.safeMode()) {
      const destX = (this.src.getX() + 0.5) * 0.17 + (this.dest.getX() + 0.5) * 0.83;
      const destZ = (this.src.getZ() + 0.5) * 0.17 + (this.dest.getZ() + 0.5) * 0.83;
      state.setTarget(new MovementTarget(
        RotationUtils.calcRotationFromVec3d(
          this.ctx.playerHead(),
          new Vec38(destX, this.dest.getY(), destZ),
          this.ctx.playerRotations()
        ).withPitch(this.ctx.playerRotations().getPitch()),
        false
      )).setInput("MOVE_FORWARD" /* MOVE_FORWARD */, true);
      return state;
    }
    const pos = this.ctx.player().position();
    const diffX = pos.x - (this.dest.getX() + 0.5);
    const diffZ = pos.z - (this.dest.getZ() + 0.5);
    const ab = Math.sqrt(diffX * diffX + diffZ * diffZ);
    const x = pos.x - (this.src.getX() + 0.5);
    const z = pos.z - (this.src.getZ() + 0.5);
    const fromStart = Math.sqrt(x * x + z * z);
    state.setInput(
      "SNEAK" /* SNEAK */,
      this.baritone.settings().allowWalkOnMagmaBlocks.value && this.ctx.world().getBlockState(this.ctx.player().blockPosition().below()).getBlock().name === "magma_block" && !MovementHelper.hasFrostWalker(this.ctx)
    );
    if (!playerFeet.equals(this.dest) || ab > 0.25) {
      if (this.numTicks++ < 20 && fromStart < 1.25) {
        MovementHelper.moveTowards(this.ctx, state, fakeDest);
      } else {
        MovementHelper.moveTowards(this.ctx, state, this.dest);
      }
    }
    return state;
  }
  safeMode() {
    if (this.forceSafeModeFlag) {
      return true;
    }
    const into = this.dest.subtract(this.src.below()).offset(this.dest);
    if (this.skipToAscend()) {
      return true;
    }
    for (let y = 0; y <= 2; y++) {
      if (MovementHelper.avoidWalkingInto(BlockStateInterface.get(this.ctx, into.above(y)), this.baritone.settings())) {
        return true;
      }
    }
    return false;
  }
  skipToAscend() {
    const into = this.dest.subtract(this.src.below()).offset(this.dest);
    return !MovementHelper.canWalkThrough(this.ctx, new BetterBlockPos(into)) && MovementHelper.canWalkThrough(this.ctx, new BetterBlockPos(into).above()) && MovementHelper.canWalkThrough(this.ctx, new BetterBlockPos(into).above(2));
  }
};

// src/pathing/movement/movements/MovementFall.ts
import { Vec3 as Vec3Class } from "vec3";

// src/pathing/precompute/PrecomputedData.ts
var COMPLETED_MASK = 1;
var FULLY_PASSABLE_MAYBE_MASK = 1 << 1;
var FULLY_PASSABLE_MASK = 1 << 2;
var CAN_WALK_THROUGH_MAYBE_MASK = 1 << 3;
var CAN_WALK_THROUGH_MASK = 1 << 4;
var CAN_WALK_ON_MAYBE_MASK = 1 << 5;
var CAN_WALK_ON_MASK = 1 << 6;
var CAN_PLACE_AGAINST_MASK = 1 << 7;
var NEVER_BREAK_MASK = 1 << 8;
var sharedBySettings = /* @__PURE__ */ new WeakMap();
var PrecomputedData = class _PrecomputedData {
  settings;
  flagsCache = /* @__PURE__ */ new WeakMap();
  // if any of these change the table is garbage, so remember what it was built with
  allowWalkOnMagmaBlocks;
  allowVines;
  assumeWalkOnLava;
  allowWalkOnBottomSlab;
  blocksToAvoid;
  blocksToDisallowBreaking;
  constructor(settings) {
    this.settings = settings;
    this.allowWalkOnMagmaBlocks = settings.allowWalkOnMagmaBlocks.value;
    this.allowVines = settings.allowVines.value;
    this.assumeWalkOnLava = settings.assumeWalkOnLava.value;
    this.allowWalkOnBottomSlab = settings.allowWalkOnBottomSlab.value;
    this.blocksToAvoid = [...settings.blocksToAvoid.value];
    this.blocksToDisallowBreaking = [...settings.blocksToDisallowBreaking.value];
  }
  /** Upstream PrecomputedData.forCurrentSettings() with the bot's settings instance. */
  static forCurrentSettings(settings) {
    let existing = sharedBySettings.get(settings);
    if (existing === void 0 || !existing.matchesCurrentSettings()) {
      existing = new _PrecomputedData(settings);
      sharedBySettings.set(settings, existing);
    }
    return existing;
  }
  matchesCurrentSettings() {
    const s = this.settings;
    return this.allowWalkOnMagmaBlocks === s.allowWalkOnMagmaBlocks.value && this.allowVines === s.allowVines.value && this.assumeWalkOnLava === s.assumeWalkOnLava.value && this.allowWalkOnBottomSlab === s.allowWalkOnBottomSlab.value && arraysEqual(this.blocksToAvoid, s.blocksToAvoid.value) && arraysEqual(this.blocksToDisallowBreaking, s.blocksToDisallowBreaking.value);
  }
  fillData(state) {
    let blockData = 0;
    const canWalkOnState = MovementHelper.canWalkOnBlockState(state, this.settings);
    switch (canWalkOnState) {
      case "YES" /* YES */:
        blockData |= CAN_WALK_ON_MASK;
        break;
      case "MAYBE" /* MAYBE */:
        blockData |= CAN_WALK_ON_MAYBE_MASK;
        break;
      default:
        break;
    }
    const canWalkThroughState = MovementHelper.canWalkThroughBlockState(state, this.settings);
    switch (canWalkThroughState) {
      case "YES" /* YES */:
        blockData |= CAN_WALK_THROUGH_MASK;
        break;
      case "MAYBE" /* MAYBE */:
        blockData |= CAN_WALK_THROUGH_MAYBE_MASK;
        break;
      default:
        break;
    }
    const fullyPassableState = MovementHelper.fullyPassableBlockState(state);
    switch (fullyPassableState) {
      case "YES" /* YES */:
        blockData |= FULLY_PASSABLE_MASK;
        break;
      case "MAYBE" /* MAYBE */:
        blockData |= FULLY_PASSABLE_MAYBE_MASK;
        break;
      default:
        break;
    }
    const block = state.getBlock();
    if (MovementHelper.isBlockNormalCube(state) || block.name === "glass" || MovementHelper.isStainedGlass(block)) {
      blockData |= CAN_PLACE_AGAINST_MASK;
    }
    if (this.blocksToDisallowBreaking.some((name) => normalize2(name) === block.name) || block.name === "ice" || isInfestedBlockName(block.name)) {
      blockData |= NEVER_BREAK_MASK;
    }
    blockData |= COMPLETED_MASK;
    return blockData;
  }
  flags(state) {
    const cached = this.flagsCache.get(state);
    if (cached !== void 0) {
      return cached;
    }
    const blockData = this.fillData(state);
    this.flagsCache.set(state, blockData);
    return blockData;
  }
  canWalkOn(bsi, x, y, z, state) {
    const blockData = this.flags(state);
    if ((blockData & CAN_WALK_ON_MAYBE_MASK) !== 0) {
      return MovementHelper.canWalkOnPosition(bsi, x, y, z, state, this.settings);
    } else {
      return (blockData & CAN_WALK_ON_MASK) !== 0;
    }
  }
  canWalkThrough(bsi, x, y, z, state) {
    const blockData = this.flags(state);
    if ((blockData & CAN_WALK_THROUGH_MAYBE_MASK) !== 0) {
      return MovementHelper.canWalkThroughPosition(bsi, x, y, z, state, this.settings);
    } else {
      return (blockData & CAN_WALK_THROUGH_MASK) !== 0;
    }
  }
  fullyPassable(bsi, x, y, z, state) {
    const blockData = this.flags(state);
    if ((blockData & FULLY_PASSABLE_MAYBE_MASK) !== 0) {
      return MovementHelper.fullyPassablePosition(bsi, x, y, z, state);
    } else {
      return (blockData & FULLY_PASSABLE_MASK) !== 0;
    }
  }
  canPlaceAgainst(_bsi, state) {
    return (this.flags(state) & CAN_PLACE_AGAINST_MASK) !== 0;
  }
  neverBreak(_bsi, state) {
    return (this.flags(state) & NEVER_BREAK_MASK) !== 0;
  }
};
function normalize2(name) {
  return name.startsWith("minecraft:") ? name.slice(10) : name;
}
function arraysEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

// src/behavior/InventoryBehavior.ts
import { Vec3 as Vec39 } from "vec3";

// src/api/event/listener/AbstractGameEventListener.ts
var AbstractGameEventListener = class {
  onTick(_event) {
  }
  onPostTick(_event) {
  }
  onPlayerUpdate(_event) {
  }
  onSendChatMessage(_event) {
  }
  onChunkEvent(_event) {
  }
  onBlockChange(_event) {
  }
  onWorldEvent(_event) {
  }
  onSendPacket(_event) {
  }
  onReceivePacket(_event) {
  }
  onPlayerRotationMove(_event) {
  }
  onPlayerSprintState(_event) {
  }
  onBlockInteract(_event) {
  }
  onPlayerDeath() {
  }
  onPathEvent(_event) {
  }
};

// src/behavior/Behavior.ts
var Behavior = class extends AbstractGameEventListener {
  baritone;
  ctx;
  constructor(baritone) {
    super();
    this.baritone = baritone;
    this.ctx = baritone.getPlayerContext();
  }
};

// src/utils/BlockPlacement.ts
var EPS = 1e-7;
var DEG_TO_RAD = Math.PI / 180;
var BLOCK_ITEM_ALIASES = /* @__PURE__ */ new Map([
  ["redstone", "redstone_wire"],
  ["string", "tripwire"],
  ["wheat_seeds", "wheat"],
  ["cocoa_beans", "cocoa"],
  ["pumpkin_seeds", "pumpkin_stem"],
  ["melon_seeds", "melon_stem"],
  ["carrot", "carrots"],
  ["potato", "potatoes"],
  ["torchflower_seeds", "torchflower_crop"],
  ["pitcher_pod", "pitcher_crop"],
  ["beetroot_seeds", "beetroots"],
  ["sweet_berries", "sweet_berry_bush"],
  ["glow_berries", "cave_vines"]
]);
var NON_BLOCK_ITEM_BLOCK_NAME_COLLISIONS = /* @__PURE__ */ new Set(["wheat"]);
function hasRegistryBlock(name) {
  const data = registry;
  return Object.prototype.hasOwnProperty.call(data.blocksByName, name);
}
function blockForBlockItem(item) {
  const raw = typeof item === "string" ? item : item.name ?? "";
  const name = normalizeBlockName(raw);
  if (name.length === 0 || NON_BLOCK_ITEM_BLOCK_NAME_COLLISIONS.has(name)) {
    return null;
  }
  const blockName2 = BLOCK_ITEM_ALIASES.get(name) ?? name;
  if (!hasRegistryBlock(blockName2)) {
    return null;
  }
  return getBlockDefForName(blockName2);
}
var DIRT_TAG = /* @__PURE__ */ new Set([
  "dirt",
  "grass_block",
  "podzol",
  "coarse_dirt",
  "mycelium",
  "rooted_dirt",
  "moss_block",
  "pale_moss_block",
  "mud",
  "muddy_mangrove_roots"
]);
var SAND_TAG = /* @__PURE__ */ new Set(["sand", "red_sand", "suspicious_sand"]);
var JUNGLE_LOGS = /* @__PURE__ */ new Set([
  "jungle_log",
  "jungle_wood",
  "stripped_jungle_log",
  "stripped_jungle_wood"
]);
var BAMBOO_PLANTABLE_ON = /* @__PURE__ */ new Set([
  ...SAND_TAG,
  ...DIRT_TAG,
  "bamboo",
  "bamboo_sapling",
  "gravel",
  "suspicious_gravel"
]);
function isFenceGateName(name) {
  return name.endsWith("_fence_gate");
}
function isFenceName(name) {
  return name.endsWith("_fence");
}
function isWoodenFenceName(name) {
  return isFenceName(name) && name !== "nether_brick_fence";
}
function isPaneName(name) {
  return name.endsWith("_pane") || name === "iron_bars";
}
function isWallBlockName(name) {
  return name.endsWith("_wall");
}
function isMultifaceBlockName(name) {
  return name === "glow_lichen" || name === "sculk_vein" || name === "resin_clump";
}
function isLeavesName(name) {
  return name.endsWith("_leaves");
}
function isExceptionForConnection(state) {
  const name = state.getBlock().name;
  return isLeavesName(name) || name === "barrier" || name === "carved_pumpkin" || name === "jack_o_lantern" || name === "melon" || name === "pumpkin" || name === "shulker_box" || name.endsWith("_shulker_box");
}
function isStairsName(name) {
  return name.endsWith("_stairs");
}
function isSlabName(name) {
  return name.endsWith("_slab");
}
function isTrapdoorName(name) {
  return name.endsWith("_trapdoor");
}
function isDoorName(name) {
  return name.endsWith("_door");
}
function isBedName(name) {
  return name.endsWith("_bed");
}
function isWallTorchName(name) {
  return name === "wall_torch" || name.endsWith("_wall_torch");
}
function isTorchName(name) {
  return name === "torch" || name === "soul_torch" || name === "redstone_torch" || isWallTorchName(name);
}
function isWallSignName(name) {
  return name.endsWith("_wall_sign");
}
function isWallHangingSignName(name) {
  return name.endsWith("_wall_hanging_sign");
}
function isWallBannerName(name) {
  return name.endsWith("_wall_banner");
}
function isWallSkullName(name) {
  return name.endsWith("_wall_skull") || name.endsWith("_wall_head");
}
function isSkullName(name) {
  return name.endsWith("_skull") || name.endsWith("_head");
}
function defaultStateOf(name) {
  return BlockState.fromName(name);
}
function withProps(name, props) {
  return BlockState.fromName(name, props);
}
function supportShapes(state) {
  if (state.isAir()) return [];
  const name = state.getName();
  if (isLeavesName(name) || name === "scaffolding") return [];
  return state.getShapes();
}
function toBox(raw) {
  if (raw.length !== 6) return null;
  const x1 = raw[0];
  const y1 = raw[1];
  const z1 = raw[2];
  const x2 = raw[3];
  const y2 = raw[4];
  const z2 = raw[5];
  if (![x1, y1, z1, x2, y2, z2].every(Number.isFinite)) return null;
  return [Math.min(x1, x2), Math.min(y1, y2), Math.min(z1, z2), Math.max(x1, x2), Math.max(y1, y2), Math.max(z1, z2)];
}
function faceProjections(shapes, dir) {
  const projections = [];
  for (const raw of shapes) {
    const box = toBox(raw);
    if (box === null) continue;
    const [x1, y1, z1, x2, y2, z2] = box;
    if (dir === Direction.UP) {
      if (y2 >= 1 - EPS) projections.push([x1, z1, x2, z2]);
    } else if (dir === Direction.DOWN) {
      if (y1 <= EPS) projections.push([x1, z1, x2, z2]);
    } else if (dir === Direction.NORTH) {
      if (z1 <= EPS) projections.push([x1, y1, x2, y2]);
    } else if (dir === Direction.SOUTH) {
      if (z2 >= 1 - EPS) projections.push([x1, y1, x2, y2]);
    } else if (dir === Direction.WEST) {
      if (x1 <= EPS) projections.push([z1, y1, z2, y2]);
    } else {
      if (x2 >= 1 - EPS) projections.push([z1, y1, z2, y2]);
    }
  }
  return projections;
}
function rectCovered(rects, target) {
  const [tu1, tv1, tu2, tv2] = target;
  if (tu2 - tu1 <= EPS || tv2 - tv1 <= EPS) return false;
  if (rects.length === 0) return false;
  const us = /* @__PURE__ */ new Set([tu1, tu2]);
  const vs = /* @__PURE__ */ new Set([tv1, tv2]);
  for (const [u1, v1, u2, v2] of rects) {
    us.add(Math.min(tu2, Math.max(tu1, u1)));
    us.add(Math.min(tu2, Math.max(tu1, u2)));
    vs.add(Math.min(tv2, Math.max(tv1, v1)));
    vs.add(Math.min(tv2, Math.max(tv1, v2)));
  }
  const uSorted = [...us].sort((a, b) => a - b);
  const vSorted = [...vs].sort((a, b) => a - b);
  for (let i = 0; i < uSorted.length - 1; i++) {
    const u0 = uSorted[i];
    const u1 = uSorted[i + 1];
    if (u1 - u0 <= EPS) continue;
    const umid = (u0 + u1) / 2;
    for (let j = 0; j < vSorted.length - 1; j++) {
      const v0 = vSorted[j];
      const v1 = vSorted[j + 1];
      if (v1 - v0 <= EPS) continue;
      const vmid = (v0 + v1) / 2;
      let covered = false;
      for (const [ru1, rv1, ru2, rv2] of rects) {
        if (umid >= ru1 - EPS && umid <= ru2 + EPS && vmid >= rv1 - EPS && vmid <= rv2 + EPS) {
          covered = true;
          break;
        }
      }
      if (!covered) return false;
    }
  }
  return true;
}
var FULL_FACE = [0, 0, 1, 1];
var CENTER_FACE = [7 / 16, 7 / 16, 9 / 16, 9 / 16];
var RIGID_FACE = [2 / 16, 2 / 16, 14 / 16, 14 / 16];
function isFaceSturdy(state, dir, type = "full") {
  if (state.isAir()) return false;
  const projections = faceProjections(supportShapes(state), dir);
  const target = type === "full" ? FULL_FACE : type === "center" ? CENTER_FACE : RIGID_FACE;
  return rectCovered(projections, target);
}
function isFaceSturdyAt(world, pos, dir, type = "full") {
  return isFaceSturdy(world.getBlockState(pos), dir, type);
}
function canSupportCenter(world, pos, dir) {
  const state = world.getBlockState(pos);
  if (dir === Direction.DOWN && isFenceGateName(state.getName())) {
    return false;
  }
  return isFaceSturdy(state, dir, "center");
}
function canAttachTo(world, pos, dir, type = "full") {
  const supportPos = pos.relative(dir);
  return isFaceSturdyAt(world, supportPos, dir.getOpposite(), type);
}
function isShapeFaceFull(shapes, dir) {
  return rectCovered(faceProjections(shapes, dir), FULL_FACE);
}
function isCollisionFaceFull(state, dir) {
  const shapes = state.getShapes();
  return shapes.length > 0 && isShapeFaceFull(shapes, dir);
}
function isSupportOrCollisionFaceFull(state, dir) {
  const support = supportShapes(state);
  if (support.length > 0 && isShapeFaceFull(support, dir)) return true;
  const collision = state.getShapes();
  return collision.length > 0 && isShapeFaceFull(collision, dir);
}
function isSolidRender(world, pos) {
  const state = world.getBlockState(pos);
  if (state.isAir()) return false;
  const name = state.getName();
  if (isLeavesName(name) || name === "glass" || name.includes("_stained_glass") || name === "barrier" || name === "light") {
    return false;
  }
  return isCollisionShapeFullBlock(state);
}
function isWaterFluid(state) {
  return state.getFluidState().isWater();
}
function isSignalSourceState(state) {
  const name = state.getName();
  if (name === "redstone_block") return true;
  if (name === "redstone_torch" || name === "redstone_wall_torch") {
    return state.getValue("lit") === true;
  }
  if (name === "lever" || name.endsWith("_button")) {
    return state.getValue("powered") === true;
  }
  if (name === "repeater" || name === "comparator") {
    return state.getValue("powered") === true;
  }
  if (name === "redstone_wire") {
    return Number(state.getValue("power") ?? 0) > 0;
  }
  if (name === "powered_rail" || name === "detector_rail" || name === "activator_rail") {
    return state.getValue("powered") === true;
  }
  return false;
}
var REDSTONE_NON_CONDUCTORS = /* @__PURE__ */ new Set([
  "glass",
  "tinted_glass",
  "piston",
  "sticky_piston",
  "moving_piston",
  "tnt",
  "ice",
  "frosted_ice",
  "glowstone",
  "beacon",
  "redstone_block",
  "sea_lantern",
  "chorus_flower",
  "observer",
  "bamboo",
  "scaffolding",
  "powder_snow",
  "pointed_dripstone",
  // Blocks.<clinit> registers trial_spawner and vault with isRedstoneConductor(Blocks::never)
  "trial_spawner",
  "vault"
]);
var REDSTONE_ALWAYS_CONDUCTORS = /* @__PURE__ */ new Set([
  "soul_sand",
  "mud"
]);
function isRedstoneConductor(state) {
  const name = state.getName();
  if (REDSTONE_ALWAYS_CONDUCTORS.has(name)) return true;
  if (!isCollisionShapeFullBlock(state)) return false;
  if (isLeavesName(name) || name.endsWith("_stained_glass") || name === "copper_grate" || name.endsWith("_copper_grate") || name === "copper_bulb" || name.endsWith("_copper_bulb")) {
    return false;
  }
  return !REDSTONE_NON_CONDUCTORS.has(name);
}
function isSignalSourceCapability(state) {
  const name = state.getName();
  if (name === "daylight_detector" || name === "detector_rail" || name === "repeater" || name === "comparator" || name === "jukebox" || name === "lectern" || name === "lever" || name === "lightning_rod" || name === "observer" || name === "redstone_block" || name === "redstone_wire" || name === "redstone_torch" || name === "redstone_wall_torch" || name === "sculk_sensor" || name === "calibrated_sculk_sensor" || name === "target" || name === "trapped_chest" || name === "tripwire_hook") {
    return true;
  }
  return name.endsWith("_button") || name.endsWith("_pressure_plate");
}
function redstoneWireShouldConnectTo(state, direction) {
  const name = state.getName();
  if (name === "redstone_wire") return true;
  if (name === "repeater") {
    const facing = Direction.byName(String(state.getValue("facing")));
    return facing !== null && direction !== null && (facing === direction || facing.getOpposite() === direction);
  }
  if (name === "observer") {
    const facing = Direction.byName(String(state.getValue("facing")));
    return facing !== null && direction !== null && facing === direction;
  }
  return direction !== null && isSignalSourceCapability(state);
}
function redstoneWireSide(world, pos, dir, canConnectUp) {
  const neighborPos = pos.relative(dir);
  const neighbor = world.getBlockState(neighborPos);
  if (canConnectUp) {
    const neighborName = neighbor.getBlock().name;
    const hasTopSupport = isTrapdoorName(neighborName) || isFaceSturdy(neighbor, Direction.UP, "full") || neighborName === "hopper";
    if (hasTopSupport && world.getBlockState(neighborPos.above()).getName() === "redstone_wire") {
      return isFaceSturdy(neighbor, dir.getOpposite(), "full") ? "up" : "side";
    }
  }
  if (redstoneWireShouldConnectTo(neighbor, dir) || !isRedstoneConductor(neighbor) && world.getBlockState(neighborPos.below()).getName() === "redstone_wire") {
    return "side";
  }
  return "none";
}
function redstoneWireState(name, context) {
  const world = context.getLevel();
  const pos = context.getClickedPos();
  const canConnectUp = !isRedstoneConductor(world.getBlockState(pos.above()));
  const northSide = redstoneWireSide(world, pos, Direction.NORTH, canConnectUp);
  const eastSide = redstoneWireSide(world, pos, Direction.EAST, canConnectUp);
  const southSide = redstoneWireSide(world, pos, Direction.SOUTH, canConnectUp);
  const westSide = redstoneWireSide(world, pos, Direction.WEST, canConnectUp);
  const northConnected = northSide !== "none";
  const eastConnected = eastSide !== "none";
  const southConnected = southSide !== "none";
  const westConnected = westSide !== "none";
  const noNorthSouth = !northConnected && !southConnected;
  const noEastWest = !eastConnected && !westConnected;
  let north = northSide;
  let east = eastSide;
  let south = southSide;
  let west = westSide;
  if (!westConnected && noNorthSouth) west = "side";
  if (!eastConnected && noNorthSouth) east = "side";
  if (!northConnected && noEastWest) north = "side";
  if (!southConnected && noEastWest) south = "side";
  return withProps(name, { north, east, south, west, power: 0 });
}
function hasNeighborSignal(world, pos) {
  const hook = world.hasNeighborSignal;
  if (typeof hook === "function") {
    return hook.call(world, pos);
  }
  for (const dir of Direction.values()) {
    const neighbor = world.getBlockState(pos.relative(dir));
    if (isSignalSourceState(neighbor)) {
      return true;
    }
  }
  return false;
}
function orderedByNearest(player) {
  const xRot = player.getXRot() * DEG_TO_RAD;
  const yRot = -player.getYRot() * DEG_TO_RAD;
  const sinPitch = Math.sin(xRot);
  const cosPitch = Math.cos(xRot);
  const sinYaw = Math.sin(yRot);
  const cosYaw = Math.cos(yRot);
  const east = sinYaw > 0;
  const up = sinPitch < 0;
  const south = cosYaw > 0;
  const f6 = east ? sinYaw : -sinYaw;
  const f7 = up ? -sinPitch : sinPitch;
  const f8 = south ? cosYaw : -cosYaw;
  const f9 = f6 * cosPitch;
  const f10 = f8 * cosPitch;
  const dirX = east ? Direction.EAST : Direction.WEST;
  const dirY = up ? Direction.UP : Direction.DOWN;
  const dirZ = south ? Direction.SOUTH : Direction.NORTH;
  const order = (a, b, c) => [
    a,
    b,
    c,
    c.getOpposite(),
    b.getOpposite(),
    a.getOpposite()
  ];
  if (f6 > f8) {
    if (f7 > f9) return order(dirY, dirX, dirZ);
    if (f10 > f7) return order(dirX, dirZ, dirY);
    return order(dirX, dirY, dirZ);
  }
  if (f7 > f10) return order(dirY, dirZ, dirX);
  if (f9 > f7) return order(dirZ, dirX, dirY);
  return order(dirZ, dirY, dirX);
}
function stackIsBlockItemOfState(stack, state) {
  if (stack === null || stack.isEmpty()) return false;
  const block = blockForBlockItem(stack);
  return block !== null && block.id === state.getBlock().id;
}
function defaultCanBeReplaced(state, context) {
  if (!MovementHelper.canBeReplaced(state)) return false;
  const stack = context.getItemInHand();
  return stack === null || stack.isEmpty() || !stackIsBlockItemOfState(stack, state);
}
var GROWING_PLANT_HEAD_BY_BODY = /* @__PURE__ */ new Map([
  ["cave_vines_plant", "cave_vines"],
  ["twisting_vines_plant", "twisting_vines"],
  ["weeping_vines_plant", "weeping_vines"]
]);
function countVineFaces(state) {
  let count = 0;
  for (const dir of Direction.values()) {
    if (dir === Direction.DOWN) continue;
    if (state.hasProperty(dir.name) && state.getValue(dir.name) === true) count++;
  }
  return count;
}
function blockCanBeReplacedWithContext(state, context) {
  const name = state.getName();
  const stack = context.getItemInHand();
  const sameItem = stackIsBlockItemOfState(stack, state);
  if (isSlabName(name)) {
    const type = String(state.getValue("type") ?? "bottom");
    if (type === "double" || !sameItem) return false;
    if (context.replacingClickedOnBlock()) {
      const clickedTop = context.getClickLocation().y - context.getClickedPos().y > 0.5;
      const face = context.getClickedFace();
      if (type === "bottom") {
        return face === Direction.UP || clickedTop && face.getAxis().isHorizontal();
      }
      return face === Direction.DOWN || !clickedTop && face.getAxis().isHorizontal();
    }
    return true;
  }
  if (name === "snow") {
    const layers = Number(state.getValue("layers") ?? 1);
    if (sameItem && layers < 8) {
      if (context.replacingClickedOnBlock()) {
        return context.getClickedFace() === Direction.UP;
      }
      return true;
    }
    return layers === 1;
  }
  if (name === "pink_petals") {
    const amount = Number(state.getValue("flower_amount") ?? 1);
    if (!context.isSecondaryUseActive() && sameItem && amount < 4) return true;
    return defaultCanBeReplaced(state, context);
  }
  if (name === "scaffolding") {
    return sameItem;
  }
  if (name === "candle" || name.endsWith("_candle")) {
    if (!context.isSecondaryUseActive() && sameItem && Number(state.getValue("candles") ?? 1) < 4) {
      return true;
    }
    return defaultCanBeReplaced(state, context);
  }
  if (name === "sea_pickle") {
    if (!context.isSecondaryUseActive() && sameItem && Number(state.getValue("pickles") ?? 1) < 4) {
      return true;
    }
    return defaultCanBeReplaced(state, context);
  }
  if (name === "turtle_egg") {
    if (!context.isSecondaryUseActive() && sameItem && Number(state.getValue("eggs") ?? 1) < 4) {
      return true;
    }
    return defaultCanBeReplaced(state, context);
  }
  if (isMultifaceBlockName(name)) {
    if (!sameItem) return true;
    for (const dir of Direction.values()) {
      if (state.hasProperty(dir.name) && state.getValue(dir.name) !== true) return true;
    }
    return false;
  }
  if (name === "vine") {
    const existing = context.getLevel().getBlockState(context.getClickedPos());
    if (existing.getBlock().name === "vine") {
      return countVineFaces(existing) < 5;
    }
    return defaultCanBeReplaced(state, context);
  }
  if (name === "pitcher_crop") {
    return false;
  }
  const headName = GROWING_PLANT_HEAD_BY_BODY.get(name);
  if (headName !== void 0) {
    const superValue = defaultCanBeReplaced(state, context);
    if (superValue && stack !== null && !stack.isEmpty() && blockForBlockItem(stack)?.name === headName) {
      return false;
    }
    return superValue;
  }
  return defaultCanBeReplaced(state, context);
}
var BlockPlaceContext = class {
  world;
  player;
  hand;
  itemStack;
  hitResult;
  relativePos;
  replaceClicked;
  constructor(world, player, hand, itemStack, hitResult) {
    this.world = world;
    this.player = player;
    this.hand = hand;
    this.itemStack = itemStack;
    this.hitResult = hitResult;
    this.relativePos = hitResult.getBlockPos().relative(hitResult.getDirection());
    this.replaceClicked = true;
    this.replaceClicked = blockCanBeReplacedWithContext(world.getBlockState(hitResult.getBlockPos()), this);
  }
  getClickedPos() {
    return this.replaceClicked ? this.hitResult.getBlockPos() : this.relativePos;
  }
  canPlace() {
    return this.replaceClicked || blockCanBeReplacedWithContext(this.world.getBlockState(this.getClickedPos()), this);
  }
  replacingClickedOnBlock() {
    return this.replaceClicked;
  }
  getNearestLookingDirection() {
    return orderedByNearest(this.player)[0];
  }
  getNearestLookingVerticalDirection() {
    return this.player.getXRot() < 0 ? Direction.UP : Direction.DOWN;
  }
  getNearestLookingDirections() {
    const directions = orderedByNearest(this.player);
    if (this.replaceClicked) {
      return directions;
    }
    const opposite = this.getClickedFace().getOpposite();
    const index = directions.indexOf(opposite);
    if (index > 0) {
      directions.splice(index, 1);
      directions.unshift(opposite);
    }
    return directions;
  }
  getClickedFace() {
    return this.hitResult.getDirection();
  }
  getClickLocation() {
    return this.hitResult.getLocation();
  }
  isInside() {
    return this.hitResult.isInside();
  }
  getItemInHand() {
    return this.itemStack;
  }
  getPlayer() {
    return this.player;
  }
  getHand() {
    return this.hand;
  }
  getLevel() {
    return this.world;
  }
  getHorizontalDirection() {
    return Direction.fromYRot(this.player.getYRot());
  }
  getRotation() {
    return this.player.getYRot();
  }
  isSecondaryUseActive() {
    return this.player.isCrouching();
  }
};
function yawRotation(yRot) {
  return Math.floor(yRot * (16 / 360) + 0.5) & 15;
}
function signRotation(yRot) {
  return yawRotation(yRot + 180);
}
function directionToRotation(dir) {
  if (dir.getAxis().isVertical()) return 0;
  return dir.get2DDataValue() << 2;
}
function slabState(name, context, sourceWater) {
  const pos = context.getClickedPos();
  const existing = context.getLevel().getBlockState(pos);
  if (existing.getBlock().name === name && existing.hasProperty("type")) {
    return withProps(name, { type: "double", waterlogged: false });
  }
  const clickedFace = context.getClickedFace();
  const top = clickedFace === Direction.DOWN || clickedFace !== Direction.UP && context.getClickLocation().y - pos.y > 0.5;
  return withProps(name, {
    type: top ? "top" : "bottom",
    waterlogged: sourceWater
  });
}
function stairsShape(state, world, pos) {
  const facing = Direction.byName(String(state.getValue("facing")));
  const half = state.getValue("half");
  const behindPos = pos.relative(facing);
  const behind = world.getBlockState(behindPos);
  if (isStairsName(behind.getBlock().name) && behind.getValue("half") === half) {
    const behindFacing = Direction.byName(String(behind.getValue("facing")));
    if (behindFacing !== null && behindFacing.getAxis() !== facing.getAxis() && stairsCanTakeShape(state, world, pos, behindFacing.getOpposite())) {
      return behindFacing === facing.getCounterClockWise() ? "outer_left" : "outer_right";
    }
  }
  const forwardPos = pos.relative(facing.getOpposite());
  const forward = world.getBlockState(forwardPos);
  if (isStairsName(forward.getBlock().name) && forward.getValue("half") === half) {
    const forwardFacing = Direction.byName(String(forward.getValue("facing")));
    if (forwardFacing !== null && forwardFacing.getAxis() !== facing.getAxis() && stairsCanTakeShape(state, world, pos, forwardFacing)) {
      return forwardFacing === facing.getCounterClockWise() ? "inner_left" : "inner_right";
    }
  }
  return "straight";
}
function stairsCanTakeShape(state, world, pos, dir) {
  const other = world.getBlockState(pos.relative(dir));
  return !isStairsName(other.getBlock().name) || other.getValue("facing") !== state.getValue("facing") || other.getValue("half") !== state.getValue("half");
}
function stairsState(name, context, sourceWater) {
  const clickedFace = context.getClickedFace();
  const pos = context.getClickedPos();
  const top = clickedFace === Direction.DOWN || clickedFace !== Direction.UP && context.getClickLocation().y - pos.y > 0.5;
  const facing = context.getHorizontalDirection();
  const base = withProps(name, {
    facing: facing.name,
    half: top ? "top" : "bottom",
    waterlogged: sourceWater
  });
  const shape = stairsShape(base, context.getLevel(), pos);
  return withProps(name, {
    facing: facing.name,
    half: top ? "top" : "bottom",
    shape,
    waterlogged: sourceWater
  });
}
function trapdoorState(name, context, sourceWater) {
  const clickedFace = context.getClickedFace();
  const pos = context.getClickedPos();
  let facing;
  let half;
  if (context.replacingClickedOnBlock() || clickedFace.getAxis().isVertical()) {
    facing = context.getHorizontalDirection().getOpposite().name;
    half = clickedFace === Direction.UP ? "bottom" : "top";
  } else {
    facing = clickedFace.name;
    half = context.getClickLocation().y - pos.y > 0.5 ? "top" : "bottom";
  }
  const powered = hasNeighborSignal(context.getLevel(), pos);
  return withProps(name, {
    facing,
    half,
    open: powered,
    powered,
    waterlogged: sourceWater
  });
}
function doorHinge(context) {
  const world = context.getLevel();
  const pos = context.getClickedPos();
  const facing = context.getHorizontalDirection();
  const above = pos.above();
  const ccw = facing.getCounterClockWise();
  const cw = facing.getClockWise();
  const ccwPos = pos.relative(ccw);
  const ccwAbove = above.relative(ccw);
  const cwPos = pos.relative(cw);
  const cwAbove = above.relative(cw);
  const ccwState = world.getBlockState(ccwPos);
  const ccwAboveState = world.getBlockState(ccwAbove);
  const cwState = world.getBlockState(cwPos);
  const cwAboveState = world.getBlockState(cwAbove);
  const solid = (p) => isSolidRender(world, p) ? 1 : 0;
  const delta = -solid(ccwPos) - solid(ccwAbove) + solid(cwPos) + solid(cwAbove);
  const ccwDoor = isDoorName(ccwState.getBlock().name) && ccwState.getValue("half") === "lower";
  const cwDoor = isDoorName(cwState.getBlock().name) && cwState.getValue("half") === "lower";
  if (ccwDoor && !cwDoor || delta > 0) {
    return "right";
  }
  if (cwDoor && !ccwDoor || delta < 0) {
    return "left";
  }
  const stepX = facing.getStepX();
  const stepZ = facing.getStepZ();
  const click = context.getClickLocation();
  const dx = click.x - pos.x;
  const dz = click.z - pos.z;
  return stepX < 0 && dz < 0.5 || stepX > 0 && dz > 0.5 || stepZ < 0 && dx > 0.5 || stepZ > 0 && dx < 0.5 ? "right" : "left";
}
function doorState(name, context) {
  const world = context.getLevel();
  const pos = context.getClickedPos();
  if (pos.y >= world.getMaxY() || !blockCanBeReplacedWithContext(world.getBlockState(pos.above()), context)) {
    return null;
  }
  const powered = hasNeighborSignal(world, pos) || hasNeighborSignal(world, pos.above());
  return withProps(name, {
    facing: context.getHorizontalDirection().name,
    half: "lower",
    hinge: doorHinge(context),
    open: powered,
    powered
  });
}
function bedState(name, context) {
  const world = context.getLevel();
  const facing = context.getHorizontalDirection();
  const pos = context.getClickedPos();
  const headPos = pos.relative(facing);
  const head = world.getBlockState(headPos);
  if (!blockCanBeReplacedWithContext(head, context)) return null;
  const border = world.getWorldBorder?.();
  if (border !== void 0) {
    const within = (v, min, max) => v + 1 > min && v < max;
    if (!within(headPos.x, border.getMinX(), border.getMaxX()) || !within(headPos.z, border.getMinZ(), border.getMaxZ())) {
      return null;
    }
  }
  return withProps(name, { facing: facing.name });
}
function faceAttachedCanSurvive(state, world, pos) {
  const face = String(state.getValue("face"));
  const facing = Direction.byName(String(state.getValue("facing")));
  if (facing === null) return false;
  const supportDir = face === "ceiling" ? Direction.DOWN : face === "floor" ? Direction.UP : facing.getOpposite();
  return canAttachTo(world, pos, supportDir);
}
function faceAttachedState(name, context) {
  for (const direction of context.getNearestLookingDirections()) {
    let state;
    if (direction.getAxis().isVertical()) {
      state = withProps(name, {
        face: direction === Direction.UP ? "ceiling" : "floor",
        facing: context.getHorizontalDirection().name
      });
    } else {
      state = withProps(name, {
        face: "wall",
        facing: direction.getOpposite().name
      });
    }
    if (faceAttachedCanSurvive(state, context.getLevel(), context.getClickedPos())) {
      return state;
    }
  }
  return null;
}
function wallAttachmentState(name, context, prop = "facing") {
  for (const direction of context.getNearestLookingDirections()) {
    if (!direction.getAxis().isHorizontal()) continue;
    const state = withProps(name, { [prop]: direction.getOpposite().name });
    if (wallAttachmentCanSurvive(state, context.getLevel(), context.getClickedPos())) {
      return state;
    }
  }
  return null;
}
function wallAttachmentCanSurvive(state, world, pos) {
  const facing = Direction.byName(String(state.getValue("facing")));
  if (facing === null) return false;
  return canAttachTo(world, pos, facing.getOpposite());
}
function ladderState(name, context, sourceWater) {
  const world = context.getLevel();
  const clickedFace = context.getClickedFace();
  if (!context.replacingClickedOnBlock()) {
    const neighbor = world.getBlockState(context.getClickedPos().relative(clickedFace.getOpposite()));
    if (neighbor.getBlock().name === name && neighbor.getValue("facing") === clickedFace.name) {
      return null;
    }
  }
  const pos = context.getClickedPos();
  for (const direction of context.getNearestLookingDirections()) {
    if (!direction.getAxis().isHorizontal()) continue;
    const state = withProps(name, { facing: direction.getOpposite().name, waterlogged: sourceWater });
    if (canAttachTo(world, pos, direction)) {
      return state;
    }
  }
  return null;
}
function fenceConnectionState(name, context, sourceWater) {
  const world = context.getLevel();
  const pos = context.getClickedPos();
  const props = { waterlogged: sourceWater };
  const connects = (dir, prop) => {
    const neighborPos = pos.relative(dir);
    const neighbor = world.getBlockState(neighborPos);
    const sturdy = isFaceSturdy(neighbor, dir.getOpposite(), "full");
    const blockName2 = neighbor.getBlock().name;
    const sameFence = isFenceName(blockName2) && isWoodenFenceName(name) === isWoodenFenceName(blockName2);
    const gateConnect = isFenceGateName(blockName2) && connectsToDirection(neighbor, dir.getOpposite());
    props[prop] = !isExceptionForConnection(neighbor) && sturdy || sameFence || gateConnect;
    return props[prop];
  };
  connects(Direction.NORTH, "north");
  connects(Direction.EAST, "east");
  connects(Direction.SOUTH, "south");
  connects(Direction.WEST, "west");
  return withProps(name, props);
}
function fenceGateState(name, context, sourceWater) {
  const world = context.getLevel();
  const pos = context.getClickedPos();
  const facing = context.getHorizontalDirection();
  const powered = hasNeighborSignal(world, pos);
  const inWall = facing.getAxis() === Direction.Axis.Z ? isWallBlockName(world.getBlockState(pos.east()).getBlock().name) || isWallBlockName(world.getBlockState(pos.west()).getBlock().name) : isWallBlockName(world.getBlockState(pos.north()).getBlock().name) || isWallBlockName(world.getBlockState(pos.south()).getBlock().name);
  return withProps(name, {
    facing: facing.name,
    open: powered,
    powered,
    in_wall: inWall
  });
}
function connectsToDirection(gateState, direction) {
  const facing = Direction.byName(String(gateState.getValue("facing")));
  return facing !== null && facing.getAxis() === direction.getClockWise().getAxis();
}
function paneConnectionState(name, context, sourceWater) {
  const world = context.getLevel();
  const pos = context.getClickedPos();
  const props = { waterlogged: sourceWater };
  const connects = (dir, prop) => {
    const neighborPos = pos.relative(dir);
    const neighbor = world.getBlockState(neighborPos);
    const sturdy = isFaceSturdy(neighbor, dir.getOpposite(), "full");
    const neighborName = neighbor.getBlock().name;
    const result = !isExceptionForConnection(neighbor) && sturdy || isPaneName(neighborName) || isWallBlockName(neighborName);
    props[prop] = result;
    return result;
  };
  connects(Direction.NORTH, "north");
  connects(Direction.EAST, "east");
  connects(Direction.SOUTH, "south");
  connects(Direction.WEST, "west");
  return withProps(name, props);
}
var WALL_TEST_SHAPES = {
  north: [7 / 16, 0, 9 / 16, 9 / 16],
  east: [7 / 16, 7 / 16, 1, 9 / 16],
  south: [7 / 16, 7 / 16, 9 / 16, 1],
  west: [0, 7 / 16, 9 / 16, 9 / 16],
  post: [7 / 16, 7 / 16, 9 / 16, 9 / 16]
};
function isWallPostOverride(state) {
  const name = state.getBlock().name;
  if (name === "torch" || name === "soul_torch" || name === "redstone_torch") return true;
  if (name === "tripwire") return true;
  if (name.endsWith("_sign") && !name.endsWith("_hanging_sign")) return true;
  if (name.endsWith("_banner")) return true;
  return name.endsWith("_pressure_plate");
}
function wallSideForConnection(connected, aboveFaceRects, testRect) {
  if (!connected) return "none";
  return rectCovered(aboveFaceRects, testRect) ? "tall" : "low";
}
function wallConnectionState(name, context, sourceWater) {
  const world = context.getLevel();
  const pos = context.getClickedPos();
  const connect = (dir) => {
    const neighborPos = pos.relative(dir);
    const neighbor = world.getBlockState(neighborPos);
    const sturdy = isFaceSturdy(neighbor, dir.getOpposite(), "full");
    const neighborName = neighbor.getBlock().name;
    const gateConnect = isFenceGateName(neighborName) && connectsToDirection(neighbor, dir.getOpposite());
    return isWallBlockName(neighborName) || !isExceptionForConnection(neighbor) && sturdy || isPaneName(neighborName) || gateConnect;
  };
  const northConnected = connect(Direction.NORTH);
  const eastConnected = connect(Direction.EAST);
  const southConnected = connect(Direction.SOUTH);
  const westConnected = connect(Direction.WEST);
  const abovePos = pos.above();
  const above = world.getBlockState(abovePos);
  const aboveFaceRects = faceProjections(above.getShapes(), Direction.DOWN);
  const north = wallSideForConnection(northConnected, aboveFaceRects, WALL_TEST_SHAPES.north);
  const east = wallSideForConnection(eastConnected, aboveFaceRects, WALL_TEST_SHAPES.east);
  const south = wallSideForConnection(southConnected, aboveFaceRects, WALL_TEST_SHAPES.south);
  const west = wallSideForConnection(westConnected, aboveFaceRects, WALL_TEST_SHAPES.west);
  let up;
  if (isWallBlockName(above.getBlock().name) && above.getValue("up") === true) {
    up = true;
  } else {
    const northNone = north === "none";
    const southNone = south === "none";
    const eastNone = east === "none";
    const westNone = west === "none";
    if (northNone && southNone && eastNone && westNone || northNone !== southNone || westNone !== eastNone) {
      up = true;
    } else if (north === "tall" && south === "tall" || east === "tall" && west === "tall") {
      up = false;
    } else {
      up = isWallPostOverride(above) || rectCovered(aboveFaceRects, WALL_TEST_SHAPES.post);
    }
  }
  return withProps(name, {
    up,
    north,
    east,
    south,
    west,
    waterlogged: sourceWater
  });
}
function canAttachMultiface(world, pos, direction) {
  const neighbor = world.getBlockState(pos.relative(direction));
  return isSupportOrCollisionFaceFull(neighbor, direction.getOpposite());
}
function multifaceState(name, context, sourceWater) {
  const world = context.getLevel();
  const pos = context.getClickedPos();
  const existing = world.getBlockState(pos);
  const isExisting = existing.getBlock().name === name;
  if (isExisting) {
    for (const direction of context.getNearestLookingDirections()) {
      const prop = direction.name;
      if (!existing.hasProperty(prop) || existing.getValue(prop) === true) continue;
      if (canAttachMultiface(world, pos, direction)) {
        return withProps(name, {
          ...existing.getProperties(),
          [prop]: true
        });
      }
    }
    return null;
  }
  for (const direction of context.getNearestLookingDirections()) {
    const prop = direction.name;
    if (!defaultStateOf(name).hasProperty(prop)) continue;
    if (!canAttachMultiface(world, pos, direction)) continue;
    return withProps(name, {
      [prop]: true,
      ...defaultStateOf(name).hasProperty("waterlogged") ? { waterlogged: sourceWater } : {}
    });
  }
  return null;
}
function vineCanAttach(world, pos, direction) {
  if (direction === Direction.DOWN) return false;
  const neighbor = world.getBlockState(pos.relative(direction));
  if (isSupportOrCollisionFaceFull(neighbor, direction.getOpposite())) return true;
  if (direction.getAxis() !== Direction.Axis.Y) {
    const above = world.getBlockState(pos.above());
    return above.getBlock().name === "vine" && above.getValue(direction.name) === true;
  }
  return false;
}
function vineState(name, context) {
  const world = context.getLevel();
  const pos = context.getClickedPos();
  const existing = world.getBlockState(pos);
  const isExisting = existing.getBlock().name === name;
  const base = isExisting ? existing : defaultStateOf(name);
  for (const direction of context.getNearestLookingDirections()) {
    if (direction === Direction.DOWN) continue;
    const prop = direction.name;
    if (!defaultStateOf(name).hasProperty(prop)) continue;
    const already = isExisting && existing.getValue(prop) === true;
    if (already) continue;
    if (vineCanAttach(world, pos, direction)) {
      return withProps(name, {
        ...base.getProperties(),
        [prop]: true
      });
    }
  }
  return isExisting ? base : null;
}
function chestState(name, context, sourceWater) {
  const world = context.getLevel();
  const pos = context.getClickedPos();
  let facing = context.getHorizontalDirection().getOpposite();
  let type = "single";
  const secondary = context.isSecondaryUseActive();
  const clickedFace = context.getClickedFace();
  const getNeighborFacing = (dir) => {
    const neighbor = world.getBlockState(pos.relative(dir));
    if (neighbor.getBlock().name !== name || !neighbor.hasProperty("type")) return null;
    if (neighbor.getValue("type") !== "single") return null;
    const neighborFacing = Direction.byName(String(neighbor.getValue("facing")));
    return neighborFacing;
  };
  if (clickedFace.getAxis().isHorizontal() && secondary) {
    const neighbor = getNeighborFacing(clickedFace.getOpposite());
    if (neighbor !== null && neighbor.getAxis() !== clickedFace.getAxis()) {
      facing = neighbor;
      type = facing.getCounterClockWise() === clickedFace.getOpposite() ? "right" : "left";
    }
  }
  if (type === "single" && !secondary) {
    if (facing === getNeighborFacing(facing.getClockWise())) {
      type = "left";
    } else if (facing === getNeighborFacing(facing.getCounterClockWise())) {
      type = "right";
    }
  }
  return withProps(name, {
    facing: facing.name,
    type,
    waterlogged: sourceWater
  });
}
function bellState(name, context) {
  const world = context.getLevel();
  const pos = context.getClickedPos();
  const clickedFace = context.getClickedFace();
  const axis = clickedFace.getAxis();
  if (axis === Direction.Axis.Y) {
    const state2 = withProps(name, {
      attachment: clickedFace === Direction.DOWN ? "ceiling" : "floor",
      facing: context.getHorizontalDirection().name
    });
    if (bellCanSurvive(state2, world, pos)) return state2;
    return null;
  }
  const doubleWall = axis === Direction.Axis.X ? isFaceSturdyAt(world, pos.north(), Direction.SOUTH, "full") && isFaceSturdyAt(world, pos.south(), Direction.NORTH, "full") : isFaceSturdyAt(world, pos.west(), Direction.EAST, "full") && isFaceSturdyAt(world, pos.east(), Direction.WEST, "full");
  let state = withProps(name, {
    attachment: doubleWall ? "double_wall" : "single_wall",
    facing: clickedFace.getOpposite().name
  });
  if (bellCanSurvive(state, world, pos)) return state;
  const supportBelow = isFaceSturdyAt(world, pos.below(), Direction.UP, "full");
  state = withProps(name, {
    ...state.getProperties(),
    attachment: supportBelow ? "floor" : "ceiling"
  });
  if (bellCanSurvive(state, world, pos)) return state;
  return null;
}
function bellCanSurvive(state, world, pos) {
  const attachment = String(state.getValue("attachment"));
  if (attachment === "floor") return canSupportCenter(world, pos.below(), Direction.UP);
  if (attachment === "ceiling") return canSupportCenter(world, pos.above(), Direction.DOWN);
  const facing = Direction.byName(String(state.getValue("facing")));
  if (facing === null) return false;
  return canAttachTo(world, pos, facing.getOpposite());
}
function railState(name, context, sourceWater) {
  const facing = context.getHorizontalDirection();
  const eastWest = facing === Direction.EAST || facing === Direction.WEST;
  return withProps(name, {
    shape: eastWest ? "east_west" : "north_south",
    waterlogged: sourceWater
  });
}
function leafState(name, context, sourceWater) {
  void context;
  return withProps(name, { distance: 1, waterlogged: sourceWater });
}
function scaffoldingDistance(world, pos) {
  const below = world.getBlockState(pos.below());
  let distance = 7;
  if (below.getBlock().name === "scaffolding") {
    distance = Number(below.getValue("distance") ?? 7);
  } else if (isFaceSturdy(below, Direction.UP, "full")) {
    return 0;
  }
  const base = pos.below();
  for (const dir of [Direction.NORTH, Direction.EAST, Direction.SOUTH, Direction.WEST]) {
    const neighbor = world.getBlockState(base.relative(dir));
    if (neighbor.getBlock().name === "scaffolding") {
      distance = Math.min(distance, Number(neighbor.getValue("distance") ?? 7) + 1);
      if (distance === 1) break;
    }
  }
  return distance;
}
function scaffoldingState(name, context, sourceWater) {
  const world = context.getLevel();
  const pos = context.getClickedPos();
  const distance = scaffoldingDistance(world, pos);
  const below = world.getBlockState(pos.below());
  return withProps(name, {
    distance,
    bottom: distance > 0 && below.getBlock().name !== "scaffolding",
    waterlogged: sourceWater
  });
}
function rotationSegmentDirection(rotation) {
  switch ((rotation % 16 + 16) % 16) {
    case 0:
      return Direction.NORTH;
    case 4:
      return Direction.EAST;
    case 8:
      return Direction.SOUTH;
    case 12:
      return Direction.WEST;
    default:
      return null;
  }
}
function isHangingSignName(name) {
  return name.endsWith("_hanging_sign");
}
function wallHangingSignCanPlace(state, world, pos) {
  const facing = Direction.byName(String(state.getValue("facing")));
  if (facing === null) return false;
  const clockWise = facing.getClockWise();
  const counterClockWise = facing.getCounterClockWise();
  const attachTo = (neighborPos, face) => {
    const neighbor = world.getBlockState(neighborPos);
    if (isWallHangingSignName(neighbor.getBlock().name)) {
      const neighborFacing = Direction.byName(String(neighbor.getValue("facing")));
      return neighborFacing !== null && neighborFacing.getAxis() === facing.getAxis();
    }
    return isFaceSturdy(neighbor, face, "full");
  };
  return attachTo(pos.relative(clockWise), counterClockWise) || attachTo(pos.relative(counterClockWise), clockWise);
}
function hugeMushroomState(name, block, world, pos) {
  const same = (neighborPos) => {
    const neighbor = world.getBlockState(neighborPos).getBlock();
    return neighbor.id === block.id && neighbor.name === block.name;
  };
  return withProps(name, {
    down: !same(pos.below()),
    up: !same(pos.above()),
    north: !same(pos.north()),
    south: !same(pos.south()),
    east: !same(pos.east()),
    west: !same(pos.west())
  });
}
var HUGE_MUSHROOM_BLOCKS = /* @__PURE__ */ new Set([
  "brown_mushroom_block",
  "red_mushroom_block",
  "mushroom_stem"
]);
var PALE_OAK_LOGS = /* @__PURE__ */ new Set([
  "pale_oak_log",
  "pale_oak_wood",
  "stripped_pale_oak_log",
  "stripped_pale_oak_wood"
]);
function creakingHeartState(name, context) {
  const world = context.getLevel();
  const pos = context.getClickedPos();
  const axis = context.getClickedFace().getAxis();
  const axisDirections = axis === Direction.Axis.X ? [Direction.WEST, Direction.EAST] : axis === Direction.Axis.Y ? [Direction.DOWN, Direction.UP] : [Direction.NORTH, Direction.SOUTH];
  let active = true;
  for (const dir of axisDirections) {
    const neighbor = world.getBlockState(pos.relative(dir));
    if (PALE_OAK_LOGS.has(neighbor.getBlock().name) && String(neighbor.getValue("axis")) === axis.getName()) {
      continue;
    }
    active = false;
    break;
  }
  return withProps(name, { axis: axis.getName(), active, natural: false });
}
function isPointedDripstoneWithDirection(state, dir) {
  return state.getBlock().name === "pointed_dripstone" && String(state.getValue("vertical_direction")) === dir.name;
}
function isValidPointedDripstonePlacement(world, pos, dir) {
  const supportPos = pos.relative(dir.getOpposite());
  const support = world.getBlockState(supportPos);
  return isFaceSturdy(support, dir, "full") || isPointedDripstoneWithDirection(support, dir);
}
function calculateTipDirection(world, pos, dir) {
  if (isValidPointedDripstonePlacement(world, pos, dir)) return dir;
  const opposite = dir.getOpposite();
  return isValidPointedDripstonePlacement(world, pos, opposite) ? opposite : null;
}
function calculateDripstoneThickness(world, pos, tipDirection, isStart) {
  const opposite = tipDirection.getOpposite();
  const front = world.getBlockState(pos.relative(tipDirection));
  if (isPointedDripstoneWithDirection(front, opposite)) {
    if (isStart || String(front.getValue("thickness")) === "tip_merge") return "tip_merge";
    return "tip";
  }
  if (!isPointedDripstoneWithDirection(front, tipDirection)) return "tip";
  const frontThickness = String(front.getValue("thickness"));
  if (frontThickness === "tip" || frontThickness === "tip_merge") return "frustum";
  const back = world.getBlockState(pos.relative(opposite));
  if (!isPointedDripstoneWithDirection(back, tipDirection)) return "base";
  return "middle";
}
function getStateForPlacement(block, context) {
  const name = block.name;
  const world = context.getLevel();
  const pos = context.getClickedPos();
  const clickedFace = context.getClickedFace();
  const defaultState = defaultStateOf(name);
  const sourceWater = defaultState.hasProperty("waterlogged") ? isWaterFluid(world.getBlockState(pos)) : false;
  const present = new Set(Object.keys(defaultState.getProperties()));
  if (isStairsName(name)) {
    return stairsState(name, context, sourceWater);
  }
  if (isSlabName(name)) {
    return slabState(name, context, sourceWater);
  }
  if (isTrapdoorName(name)) {
    return trapdoorState(name, context, sourceWater);
  }
  if (isDoorName(name)) {
    return doorState(name, context);
  }
  if (isFenceGateName(name)) {
    return fenceGateState(name, context, sourceWater);
  }
  if (isFenceName(name)) {
    return fenceConnectionState(name, context, sourceWater);
  }
  if (isWallBlockName(name)) {
    return wallConnectionState(name, context, sourceWater);
  }
  if (isPaneName(name)) {
    return paneConnectionState(name, context, sourceWater);
  }
  if (isWallHangingSignName(name)) {
    for (const direction of context.getNearestLookingDirections()) {
      if (!direction.getAxis().isHorizontal()) continue;
      if (direction.getAxis() === clickedFace.getAxis()) continue;
      const state = withProps(name, {
        facing: direction.getOpposite().name,
        waterlogged: sourceWater
      });
      if (wallHangingSignCanPlace(state, world, pos)) return state;
    }
    return null;
  }
  if (isHangingSignName(name)) {
    const above = world.getBlockState(pos.above());
    const yaw = context.getRotation();
    const playerDir = context.getHorizontalDirection();
    let attached = !isCollisionFaceFull(above, Direction.DOWN) || context.isSecondaryUseActive();
    if (isHangingSignName(above.getBlock().name) && !context.isSecondaryUseActive()) {
      if (above.hasProperty("facing")) {
        const aboveFacing = Direction.byName(String(above.getValue("facing")));
        if (aboveFacing !== null && aboveFacing.getAxis() === playerDir.getAxis()) {
          attached = false;
        }
      } else if (above.hasProperty("rotation")) {
        const aboveDir = rotationSegmentDirection(Number(above.getValue("rotation") ?? 0));
        if (aboveDir !== null && aboveDir.getAxis() === playerDir.getAxis()) {
          attached = false;
        }
      }
    }
    const rotation = attached ? signRotation(yaw) : directionToRotation(playerDir.getOpposite());
    return withProps(name, { attached, rotation, waterlogged: sourceWater });
  }
  if (name.endsWith("_coral_wall_fan")) {
    for (const direction of context.getNearestLookingDirections()) {
      if (!direction.getAxis().isHorizontal()) continue;
      const state = withProps(name, {
        facing: direction.getOpposite().name,
        ...defaultState.hasProperty("waterlogged") ? { waterlogged: sourceWater } : {}
      });
      if (wallAttachmentCanSurvive(state, world, pos)) return state;
    }
    return null;
  }
  if (isWallSignName(name)) {
    for (const direction of context.getNearestLookingDirections()) {
      if (!direction.getAxis().isHorizontal()) continue;
      const state = withProps(name, {
        facing: direction.getOpposite().name,
        waterlogged: sourceWater
      });
      if (wallAttachmentCanSurvive(state, world, pos)) return state;
    }
    return null;
  }
  if (name.endsWith("_sign")) {
    return withProps(name, {
      rotation: signRotation(context.getRotation()),
      waterlogged: sourceWater
    });
  }
  if (isWallBannerName(name)) {
    return wallAttachmentState(name, context);
  }
  if (name.endsWith("_banner")) {
    return withProps(name, { rotation: signRotation(context.getRotation()) });
  }
  if (isWallSkullName(name)) {
    for (const direction of context.getNearestLookingDirections()) {
      if (!direction.getAxis().isHorizontal()) continue;
      const state = withProps(name, {
        facing: direction.getOpposite().name,
        powered: hasNeighborSignal(world, pos)
      });
      if (wallAttachmentCanSurvive(state, world, pos)) return state;
    }
    return null;
  }
  if (isSkullName(name)) {
    return withProps(name, {
      rotation: yawRotation(context.getRotation()),
      powered: hasNeighborSignal(world, pos)
    });
  }
  if (isWallTorchName(name)) {
    for (const direction of context.getNearestLookingDirections()) {
      if (!direction.getAxis().isHorizontal()) continue;
      const state = withProps(name, { facing: direction.getOpposite().name });
      if (wallAttachmentCanSurvive(state, world, pos)) return state;
    }
    return null;
  }
  if (isTorchName(name)) {
    return withProps(name, {});
  }
  if (name === "ladder") {
    return ladderState(name, context, sourceWater);
  }
  if (name === "lever" || name.endsWith("_button") || name === "grindstone") {
    return faceAttachedState(name, context);
  }
  if (name === "cocoa") {
    for (const direction of context.getNearestLookingDirections()) {
      if (!direction.getAxis().isHorizontal()) continue;
      const state = withProps(name, { facing: direction.name });
      if (JUNGLE_LOGS.has(world.getBlockState(pos.relative(direction)).getBlock().name)) {
        return state;
      }
    }
    return null;
  }
  if (isBedName(name)) {
    return bedState(name, context);
  }
  if (name.endsWith("_glazed_terracotta")) {
    return withProps(name, { facing: context.getHorizontalDirection().getOpposite().name });
  }
  if (name === "anvil" || name === "chipped_anvil" || name === "damaged_anvil") {
    return withProps(name, { facing: context.getHorizontalDirection().getOpposite().name });
  }
  if (name === "end_portal_frame") {
    return withProps(name, { facing: context.getHorizontalDirection().getOpposite().name, eye: false });
  }
  if (name === "carved_pumpkin" || name === "jack_o_lantern") {
    return withProps(name, { facing: context.getHorizontalDirection().getOpposite().name });
  }
  if (name === "command_block" || name === "repeating_command_block" || name === "chain_command_block") {
    return withProps(name, { facing: context.getNearestLookingDirection().getOpposite().name });
  }
  if (name === "barrel" || name === "dispenser" || name === "dropper") {
    return withProps(name, { facing: context.getNearestLookingDirection().getOpposite().name });
  }
  if (name === "observer") {
    return withProps(name, {
      facing: context.getNearestLookingDirection().getOpposite().getOpposite().name,
      powered: hasNeighborSignal(world, pos)
    });
  }
  if (name === "piston" || name === "sticky_piston") {
    return withProps(name, {
      facing: context.getNearestLookingDirection().getOpposite().name,
      extended: false
    });
  }
  if (name === "hopper") {
    const opposite = clickedFace.getOpposite();
    const facing = opposite.getAxis().isVertical() ? Direction.DOWN : opposite;
    return withProps(name, { facing: facing.name, enabled: true });
  }
  if (name === "chest" || name === "trapped_chest") {
    return chestState(name, context, sourceWater);
  }
  if (name === "ender_chest") {
    return withProps(name, {
      facing: context.getHorizontalDirection().getOpposite().name,
      waterlogged: sourceWater
    });
  }
  if (name === "furnace" || name === "blast_furnace" || name === "smoker" || name === "beehive" || name === "bee_nest" || name === "loom" || name === "stonecutter" || name === "chiseled_bookshelf" || name === "vault") {
    return withProps(name, { facing: context.getHorizontalDirection().getOpposite().name });
  }
  if (name === "lectern") {
    return withProps(name, {
      facing: context.getHorizontalDirection().getOpposite().name,
      powered: false,
      has_book: false
    });
  }
  if (name === "decorated_pot") {
    return withProps(name, {
      facing: context.getHorizontalDirection().name,
      cracked: false,
      waterlogged: sourceWater
    });
  }
  if (name === "campfire" || name === "soul_campfire") {
    const waterlogged = sourceWater;
    const below = world.getBlockState(pos.below());
    const signalFire = below.getBlock().name === "hay_block";
    return withProps(name, {
      facing: context.getHorizontalDirection().name,
      signal_fire: signalFire,
      lit: !waterlogged,
      waterlogged
    });
  }
  if (name === "bell") {
    return bellState(name, context);
  }
  if (name === "shulker_box" || name.endsWith("_shulker_box")) {
    return withProps(name, { facing: clickedFace.name });
  }
  if (name === "chain") {
    return withProps(name, { axis: clickedFace.getAxis().getName(), waterlogged: sourceWater });
  }
  if (HUGE_MUSHROOM_BLOCKS.has(name)) {
    return hugeMushroomState(name, block, world, pos);
  }
  if (name === "creaking_heart") {
    return creakingHeartState(name, context);
  }
  if (present.has("axis")) {
    return withProps(name, {
      axis: clickedFace.getAxis().getName(),
      ...present.has("waterlogged") ? { waterlogged: sourceWater } : {}
    });
  }
  if (name === "jigsaw") {
    const top = clickedFace.getAxis().isVertical() ? context.getHorizontalDirection().getOpposite() : Direction.UP;
    return withProps(name, { orientation: frontAndTop(clickedFace, top) });
  }
  if (name === "crafter") {
    const facing = context.getNearestLookingDirection().getOpposite();
    let top;
    switch (facing) {
      case Direction.DOWN:
        top = context.getHorizontalDirection().getOpposite();
        break;
      case Direction.UP:
        top = context.getHorizontalDirection();
        break;
      default:
        top = Direction.UP;
    }
    return withProps(name, {
      orientation: frontAndTop(facing, top),
      crafting: hasNeighborSignal(world, pos),
      triggered: false
    });
  }
  if (name === "calibrated_sculk_sensor") {
    return withProps(name, {
      facing: context.getHorizontalDirection().name,
      waterlogged: sourceWater
    });
  }
  if (name === "sculk_sensor") {
    return withProps(name, { waterlogged: sourceWater });
  }
  if (name === "sculk_shrieker") {
    return withProps(name, { waterlogged: sourceWater });
  }
  if (name === "end_rod") {
    const neighbor = world.getBlockState(pos.relative(clickedFace.getOpposite()));
    const opposite = neighbor.getBlock().name === name && neighbor.getValue("facing") === clickedFace.name;
    return withProps(name, { facing: opposite ? clickedFace.getOpposite().name : clickedFace.name });
  }
  if (name === "lightning_rod") {
    return withProps(name, { facing: clickedFace.name, waterlogged: sourceWater });
  }
  if (name === "heavy_core") {
    return withProps(name, { waterlogged: isWaterFluid(world.getBlockState(pos)) });
  }
  if (name === "lantern" || name === "soul_lantern") {
    for (const direction of context.getNearestLookingDirections()) {
      if (!direction.getAxis().isVertical()) continue;
      const hanging = direction === Direction.UP;
      const state = withProps(name, { hanging, waterlogged: sourceWater });
      if (lanternCanSurvive(state, world, pos)) return state;
    }
    return null;
  }
  if (name === "amethyst_cluster" || name.endsWith("_amethyst_bud")) {
    return withProps(name, {
      facing: clickedFace.name,
      waterlogged: sourceWater
    });
  }
  if (name === "hanging_roots") {
    const above = world.getBlockState(pos.above());
    if (!isFaceSturdy(above, Direction.DOWN, "full")) return null;
    return withProps(name, { waterlogged: sourceWater });
  }
  if (name === "sea_pickle") {
    const existing = world.getBlockState(pos);
    if (existing.getBlock().name === name) {
      return withProps(name, {
        ...existing.getProperties(),
        pickles: Math.min(4, Number(existing.getValue("pickles") ?? 1) + 1)
      });
    }
    return withProps(name, { pickles: 1, waterlogged: sourceWater });
  }
  if (name === "turtle_egg") {
    const existing = world.getBlockState(pos);
    if (existing.getBlock().name === name) {
      return withProps(name, {
        ...existing.getProperties(),
        eggs: Math.min(4, Number(existing.getValue("eggs") ?? 1) + 1)
      });
    }
    return withProps(name, { eggs: 1 });
  }
  if (name === "pink_petals") {
    const existing = world.getBlockState(pos);
    if (existing.getBlock().name === name) {
      return withProps(name, {
        ...existing.getProperties(),
        flower_amount: Math.min(4, Number(existing.getValue("flower_amount") ?? 1) + 1)
      });
    }
    return withProps(name, { facing: context.getHorizontalDirection().getOpposite().name, flower_amount: 1 });
  }
  if (name === "snow") {
    const existing = world.getBlockState(pos);
    if (existing.getBlock().name === name) {
      return withProps(name, {
        ...existing.getProperties(),
        layers: Math.min(8, Number(existing.getValue("layers") ?? 1) + 1)
      });
    }
    return withProps(name, { layers: 1 });
  }
  if (name === "vine") {
    return vineState(name, context);
  }
  if (isMultifaceBlockName(name)) {
    return multifaceState(name, context, sourceWater);
  }
  if (name === "tripwire") {
    return withProps(name, {
      north: tripwireConnects(world, pos, Direction.NORTH),
      east: tripwireConnects(world, pos, Direction.EAST),
      south: tripwireConnects(world, pos, Direction.SOUTH),
      west: tripwireConnects(world, pos, Direction.WEST),
      attached: false,
      disarmed: false,
      powered: false
    });
  }
  if (name === "tripwire_hook") {
    for (const direction of context.getNearestLookingDirections()) {
      if (!direction.getAxis().isHorizontal()) continue;
      const state = withProps(name, {
        facing: direction.getOpposite().name,
        attached: false,
        powered: false
      });
      if (wallAttachmentCanSurvive(state, world, pos)) return state;
    }
    return null;
  }
  if (name === "rail" || name === "powered_rail" || name === "detector_rail" || name === "activator_rail") {
    return railState(name, context, sourceWater);
  }
  if (name === "repeater" || name === "comparator") {
    const facing = context.getHorizontalDirection().getOpposite().name;
    if (name === "repeater") {
      return withProps(name, {
        facing,
        delay: 1,
        locked: false,
        powered: hasNeighborSignal(world, pos)
      });
    }
    return withProps(name, { facing, mode: "compare", powered: hasNeighborSignal(world, pos) });
  }
  if (name === "redstone_wire") {
    return redstoneWireState(name, context);
  }
  if (name === "redstone_lamp") {
    return withProps(name, { lit: hasNeighborSignal(world, pos) });
  }
  if (name === "redstone_torch" || name === "redstone_wall_torch") {
    return defaultState;
  }
  if (name === "candle" || name.endsWith("_candle")) {
    const existing = world.getBlockState(pos);
    if (existing.getBlock().name === name) {
      return withProps(name, {
        ...existing.getProperties(),
        candles: Math.min(4, Number(existing.getValue("candles") ?? 1) + 1)
      });
    }
    return withProps(name, { candles: 1, lit: false, waterlogged: sourceWater });
  }
  if (name === "scaffolding") {
    return scaffoldingState(name, context, sourceWater);
  }
  if (name === "pointed_dripstone") {
    const lookVertical = context.getNearestLookingVerticalDirection();
    const tipDirection = calculateTipDirection(world, pos, lookVertical.getOpposite());
    if (tipDirection === null) return null;
    const thickness = calculateDripstoneThickness(
      world,
      pos,
      tipDirection,
      !context.isSecondaryUseActive()
    );
    return withProps(name, {
      vertical_direction: tipDirection.name,
      thickness,
      waterlogged: sourceWater
    });
  }
  if (name === "mangrove_propagule") {
    const hanging = context.isSecondaryUseActive() || !isFaceSturdy(world.getBlockState(pos.below()), Direction.UP, "full");
    if (hanging && !isFaceSturdy(world.getBlockState(pos.above()), Direction.DOWN, "full")) return null;
    return withProps(name, { hanging, stage: 0, waterlogged: sourceWater });
  }
  if (name === "big_dripleaf") {
    const above = world.getBlockState(pos.above());
    const aboveIsBig = above.getBlock().name === "big_dripleaf" || above.getBlock().name === "big_dripleaf_stem";
    const facing = aboveIsBig && above.hasProperty("facing") ? String(above.getValue("facing")) : context.getHorizontalDirection().getOpposite().name;
    return withProps(name, { facing, waterlogged: sourceWater });
  }
  if (name === "small_dripleaf") {
    return withProps(name, { half: "lower", facing: context.getHorizontalDirection().getOpposite().name, waterlogged: sourceWater });
  }
  if (name === "bamboo") {
    if (!world.getBlockState(pos).getFluidState().isEmpty()) return null;
    const below = world.getBlockState(pos.below());
    if (!BAMBOO_PLANTABLE_ON.has(below.getBlock().name)) return null;
    if (below.getBlock().name === "bamboo_sapling") {
      return withProps(name, { age: "0" });
    }
    if (below.getBlock().name === "bamboo") {
      const age = Number(below.getValue("age") ?? 0) > 0 ? "1" : "0";
      return withProps(name, { age });
    }
    const below2 = world.getBlockState(pos.below(2));
    if (below2.getBlock().name === "bamboo") {
      return withProps(name, { age: String(below2.getValue("age") ?? "0") });
    }
    return BlockState.fromName("bamboo_sapling");
  }
  if (name === "kelp") {
    const stateAtPos = world.getBlockState(pos);
    if (!(stateAtPos.getFluidState().isWater() && isFluidSource(stateAtPos))) {
      return null;
    }
    return defaultState;
  }
  if (name === "grass_block" || name === "podzol" || name === "mycelium") {
    const aboveName = world.getBlockState(pos.above()).getBlock().name;
    return withProps(name, {
      snowy: aboveName === "snow" || aboveName === "snow_block" || aboveName === "powder_snow"
    });
  }
  if (name.endsWith("_concrete_powder")) {
    const stateAtPos = world.getBlockState(pos);
    let touchesWater = stateAtPos.getFluidState().isWater();
    if (!touchesWater) {
      for (const dir of Direction.values()) {
        const neighbor = world.getBlockState(pos.relative(dir));
        if (dir === Direction.DOWN) {
          if (!isFaceSturdy(neighbor, Direction.UP, "full")) {
            if (neighbor.getFluidState().isWater()) {
              touchesWater = true;
              break;
            }
          }
          continue;
        }
        if (neighbor.getFluidState().isWater()) {
          touchesWater = true;
          break;
        }
      }
    }
    if (touchesWater) {
      return BlockState.fromName(name.replace(/_concrete_powder$/, "_concrete"));
    }
    return defaultState;
  }
  if (name === "leaves" || isLeavesName(name)) {
    return leafState(name, context, sourceWater);
  }
  if (name === "note_block") {
    return defaultState;
  }
  if (present.has("facing") && !hasSixWayFacing(name)) {
    if (name === "ladder") {
      return ladderState(name, context, sourceWater);
    }
    if (name === "lightning_rod" || name === "end_rod") {
      return defaultState;
    }
    if (name === "campfire" || name === "soul_campfire") {
      return defaultState;
    }
  }
  if (present.has("waterlogged")) {
    return withProps(name, { waterlogged: sourceWater });
  }
  return defaultState;
}
function tripwireConnects(world, pos, dir) {
  const neighbor = world.getBlockState(pos.relative(dir));
  const name = neighbor.getBlock().name;
  if (name === "tripwire_hook") {
    const facing = Direction.byName(String(neighbor.getValue("facing")));
    return facing !== null && facing === dir.getOpposite();
  }
  return name === "tripwire";
}
function hasSixWayFacing(name) {
  return name === "dispenser" || name === "dropper" || name === "observer" || name === "piston" || name === "sticky_piston" || name === "barrel" || name === "command_block" || name === "repeating_command_block" || name === "chain_command_block" || name === "end_rod" || name === "lightning_rod" || name === "jigsaw" || name === "crafter" || name === "hopper";
}
function frontAndTop(front, top) {
  if (front.getAxis().isVertical()) {
    switch (front) {
      case Direction.DOWN:
        return `down_${top.name}`;
      case Direction.UP:
        return `up_${top.name}`;
      default:
        break;
    }
  }
  return `${front.name}_${top.name}`;
}
function lanternCanSurvive(state, world, pos) {
  const hanging = state.getValue("hanging") === true;
  if (hanging) {
    return canSupportCenter(world, pos.above(), Direction.DOWN);
  }
  return canSupportCenter(world, pos.below(), Direction.UP);
}

// src/behavior/InventoryBehavior.ts
function normalize3(name) {
  return name.startsWith("minecraft:") ? name.slice(10) : name;
}
function isPickaxeItem(item) {
  return normalize3(item.name).endsWith("_pickaxe");
}
var InventoryBehavior = class extends Behavior {
  ticksSinceLastInventoryMove = 0;
  lastTickRequestedMove = null;
  constructor(baritone) {
    super(baritone);
  }
  onTick(event) {
    if (!this.baritone.settings().allowInventory.value) {
      return;
    }
    if (event.getType() === "OUT" /* OUT */) {
      return;
    }
    if (this.ctx.player().containerMenu.containerId !== this.ctx.player().inventoryMenu.containerId) {
      return;
    }
    this.ticksSinceLastInventoryMove++;
    if (this.baritone.getPathingBehavior().isPathing()) {
      const throwaway = this.firstValidThrowaway();
      if (throwaway >= 9) {
        this.requestSwapWithHotBar(throwaway, 8);
      }
      const pick = this.bestToolAgainst(Blocks.STONE, isPickaxeItem);
      if (pick >= 9) {
        this.requestSwapWithHotBar(pick, 0);
      }
    }
    if (this.lastTickRequestedMove !== null) {
      this.baritone.logDebug("Remembering to move " + this.lastTickRequestedMove[0] + " " + this.lastTickRequestedMove[1] + " from a previous tick");
      this.requestSwapWithHotBar(this.lastTickRequestedMove[0], this.lastTickRequestedMove[1]);
    }
  }
  attemptToPutOnHotbar(inMainInvy, disallowedHotbar) {
    const destination = this.getTempHotbarSlot(disallowedHotbar);
    if (destination !== null) {
      if (!this.requestSwapWithHotBar(inMainInvy, destination)) {
        return false;
      }
    }
    return true;
  }
  getTempHotbarSlot(disallowedHotbar) {
    const candidates = [];
    const items = this.ctx.player().getInventory().items;
    for (let i = 1; i < 8; i++) {
      if (items[i].isEmpty() && !disallowedHotbar(i)) {
        candidates.push(i);
      }
    }
    if (candidates.length === 0) {
      for (let i = 1; i < 8; i++) {
        if (!disallowedHotbar(i)) {
          candidates.push(i);
        }
      }
    }
    if (candidates.length === 0) {
      return null;
    }
    return candidates[Math.floor(Math.random() * candidates.length)];
  }
  requestSwapWithHotBar(inInventory, inHotbar) {
    this.lastTickRequestedMove = [inInventory, inHotbar];
    const settings = this.baritone.settings();
    if (this.ticksSinceLastInventoryMove < settings.ticksBetweenInventoryMoves.value) {
      this.baritone.logDebug("Inventory move requested but delaying " + this.ticksSinceLastInventoryMove + " " + settings.ticksBetweenInventoryMoves.value);
      return false;
    }
    if (settings.inventoryMoveOnlyIfStationary.value && !this.stationaryForInventoryMove()) {
      this.baritone.logDebug("Inventory move requested but delaying until stationary");
      return false;
    }
    this.ctx.playerController().windowClick(
      this.ctx.player().inventoryMenu.containerId,
      inInventory < 9 ? inInventory + 36 : inInventory,
      inHotbar,
      "SWAP",
      this.ctx.player()
    );
    this.ticksSinceLastInventoryMove = 0;
    this.lastTickRequestedMove = null;
    return true;
  }
  stationaryForInventoryMove() {
    const host2 = this.baritone;
    const pauser = typeof host2.getInventoryPauserProcess === "function" ? host2.getInventoryPauserProcess() : void 0;
    return pauser !== void 0 ? pauser.stationaryForInventoryMove() : false;
  }
  firstValidThrowaway() {
    const items = this.ctx.player().getInventory().items;
    const acceptable = this.baritone.settings().acceptableThrowawayItems.value.map(normalize3);
    for (let i = 0; i < items.length; i++) {
      if (acceptable.includes(normalize3(items[i].name))) {
        return i;
      }
    }
    return -1;
  }
  bestToolAgainst(against, isClass) {
    const items = this.ctx.player().getInventory().items;
    const settings = this.baritone.settings();
    const againstState = BlockState.fromName(against.name);
    let bestInd = -1;
    let bestSpeed = -1;
    for (let i = 0; i < items.length; i++) {
      const stack = items[i];
      if (stack.isEmpty()) {
        continue;
      }
      const maxDamage = stack.getMaxDamage?.() ?? 0;
      if (settings.itemSaver.value && (stack.getDamageValue?.() ?? 0) + settings.itemSaverThreshold.value >= maxDamage && maxDamage > 1) {
        continue;
      }
      if (isClass(stack)) {
        const speed = ToolSet.calculateSpeedVsBlock(stack, againstState);
        if (speed > bestSpeed) {
          bestSpeed = speed;
          bestInd = i;
        }
      }
    }
    return bestInd;
  }
  hasGenericThrowaway() {
    for (const itemName of this.baritone.settings().acceptableThrowawayItems.value) {
      const target = normalize3(itemName);
      if (this.throwaway(false, (stack) => normalize3(stack.name) === target)) {
        return true;
      }
    }
    return false;
  }
  selectThrowawayForLocation(select, x, y, z) {
    const host2 = this.baritone;
    const builder = typeof host2.getBuilderProcess === "function" ? host2.getBuilderProcess() : void 0;
    let maybe = null;
    if (builder !== void 0) {
      const existing = this.baritone.bsi?.get0(x, y, z) ?? BlockStateInterface.get(this.ctx, new BlockPos(x, y, z));
      maybe = builder.placeAt(x, y, z, existing);
    }
    const player = this.ctx.player();
    const placementContext = (stack) => {
      const pos = player.position();
      const hit = new BlockHitResult(
        new Vec39(pos.x, pos.y, pos.z),
        Direction.UP,
        this.ctx.playerFeet(),
        false
      );
      return new BlockPlaceContext(this.ctx.world(), player, "main_hand", stack, hit);
    };
    if (maybe !== null && this.throwaway(select, (stack) => {
      const block = blockForBlockItem(stack);
      if (block === null) return false;
      const wouldBePlaced = getStateForPlacement(block, placementContext(stack));
      return wouldBePlaced !== null && wouldBePlaced.stateId === maybe.stateId;
    })) {
      return true;
    }
    if (maybe !== null && this.throwaway(select, (stack) => {
      const block = blockForBlockItem(stack);
      return block !== null && block.id === maybe.getBlock().id;
    })) {
      return true;
    }
    for (const itemName of this.baritone.settings().acceptableThrowawayItems.value) {
      const target = normalize3(itemName);
      if (this.throwaway(select, (stack) => normalize3(stack.name) === target)) {
        return true;
      }
    }
    return false;
  }
  throwaway(select, desired) {
    return this.throwawayWithInventory(select, desired, this.baritone.settings().allowInventory.value);
  }
  throwawayWithInventory(select, desired, allowInventory) {
    const p = this.ctx.player();
    const inventory = p.getInventory();
    const inv = inventory.items;
    for (let i = 0; i < 9; i++) {
      const item = inv[i];
      if (desired(item)) {
        if (select) {
          inventory.selected = i;
        }
        return true;
      }
    }
    const offhand = inventory.offhand[0];
    if (offhand !== void 0 && desired(offhand)) {
      for (let i = 0; i < 9; i++) {
        const item = inv[i];
        if (item.isEmpty() || isPickaxeItem(item)) {
          if (select) {
            inventory.selected = i;
          }
          return true;
        }
      }
    }
    if (allowInventory) {
      for (let i = 9; i < 36; i++) {
        if (desired(inv[i])) {
          if (select) {
            this.requestSwapWithHotBar(i, 7);
            inventory.selected = 7;
          }
          return true;
        }
      }
    }
    return false;
  }
};

// src/pathing/BreakGuard.ts
var REGISTRY_KEY = /* @__PURE__ */ Symbol.for("baritone-mf.breakGuard");
function host() {
  return globalThis;
}
function getRegisteredBreakGuard() {
  const value = host()[REGISTRY_KEY];
  if (value === void 0 || value === null) {
    return null;
  }
  if (typeof value !== "function") {
    throw new Error("Global break guard registry is not a function");
  }
  return value;
}

// src/pathing/movement/CalculationContext.ts
var MINING_CACHE_BITS = 16;
var MINING_CACHE_SIZE = 1 << MINING_CACHE_BITS;
var EQUIPMENT_SLOTS = ["mainhand", "offhand", "feet", "legs", "chest", "head"];
function normalize4(name) {
  return name.startsWith("minecraft:") ? name.slice(10) : name;
}
function equipmentItem(player, slot) {
  if (typeof player.getItemBySlot === "function") {
    return player.getItemBySlot(slot);
  }
  if (slot === "mainhand") return player.getItemInHand();
  if (slot === "offhand") return player.getInventory().offhand[0] ?? null;
  return null;
}
function worldIsUltraWarm(ctx) {
  const data = ctx.worldData();
  if (data !== null && data !== void 0 && data.dimension !== void 0) {
    return isUltraWarm(data.dimension);
  }
  const dimensionType = ctx.world().dimensionType?.();
  if (dimensionType !== void 0) {
    return dimensionType.ultraWarm();
  }
  throw new Error(
    "Cannot determine ultraWarm: provide WorldData.dimension or WorldLike.dimensionType() (upstream Level#dimensionType())"
  );
}
var CalculationContext = class _CalculationContext {
  static MINING_CACHE_BITS = MINING_CACHE_BITS;
  safeForThreadedUse;
  baritone;
  settings;
  world;
  worldData;
  bsi;
  toolSet;
  hasWaterBucket;
  hasThrowaway;
  canSprint;
  placeBlockCost;
  allowBreak;
  allowBreakAnyway;
  allowParkour;
  allowParkourPlace;
  allowJumpAtBuildLimit;
  allowParkourAscend;
  assumeWalkOnWater;
  allowFallIntoLava;
  frostWalker;
  allowDiagonalDescend;
  allowDiagonalAscend;
  allowDownward;
  minFallHeight;
  maxFallHeightNoWater;
  maxFallHeightBucket;
  waterWalkSpeed;
  waterPathCost;
  breakGuard;
  breakGuardWorld;
  breakBlockAdditionalCost;
  backtrackCostFavoringCoefficient;
  jumpPenalty;
  walkOnWaterOnePenalty;
  allowWalkOnMagmaBlocks;
  worldBorder;
  minY;
  maxY;
  precomputedData;
  // memo for getMiningDurationTicks by position; only exists while a search has claimed it
  miningKeys = null;
  miningKeysFalling = null;
  miningVals = null;
  miningValsFalling = null;
  miningOwner = null;
  constructor(baritone, forUseOnAnotherThread = false) {
    const settings = baritone.settings();
    const ctx = baritone.getPlayerContext();
    const world = ctx.world();
    const worldData = ctx.worldData();
    const bsi = new BlockStateInterface(world, worldData, {
      useTheRealWorld: !settings.pathThroughCachedOnly.value,
      worldBorder: world.getWorldBorder?.()
    });
    const player = ctx.player();
    const toolSet = new ToolSet(player, settings);
    const inventoryBehavior = baritone.getInventoryBehavior?.() ?? new InventoryBehavior(baritone);
    const hasThrowaway = settings.allowPlace.value && inventoryBehavior.hasGenericThrowaway();
    const waterBucketSlot = findSlotMatchingItem(player, "water_bucket");
    const hasWaterBucket = settings.allowWaterBucketFall.value && isHotbarSlot(waterBucketSlot) && !worldIsUltraWarm(ctx);
    const canSprint = settings.allowSprint.value && player.getFoodData().getFoodLevel() > 6;
    const frostWalker = _CalculationContext.frostWalkerLevel(player);
    const waterSpeedMultiplier = _CalculationContext.waterSpeedMultiplier(player);
    this.settings = settings;
    this.precomputedData = PrecomputedData.forCurrentSettings(settings);
    this.safeForThreadedUse = forUseOnAnotherThread;
    this.baritone = baritone;
    this.world = world;
    this.worldData = worldData;
    this.bsi = bsi;
    this.toolSet = toolSet;
    this.hasThrowaway = hasThrowaway;
    this.hasWaterBucket = hasWaterBucket;
    this.canSprint = canSprint;
    this.minY = bsi.minY;
    this.maxY = bsi.maxY;
    this.placeBlockCost = settings.blockPlacementPenalty.value;
    this.allowBreak = settings.allowBreak.value;
    this.allowBreakAnyway = settings.allowBreakAnyway.value.map(normalize4);
    this.allowParkour = settings.allowParkour.value;
    this.allowParkourPlace = settings.allowParkourPlace.value;
    this.allowJumpAtBuildLimit = settings.allowJumpAtBuildLimit.value;
    this.allowParkourAscend = settings.allowParkourAscend.value;
    this.assumeWalkOnWater = settings.assumeWalkOnWater.value;
    this.allowFallIntoLava = false;
    this.frostWalker = frostWalker;
    this.allowDiagonalDescend = settings.allowDiagonalDescend.value;
    this.allowDiagonalAscend = settings.allowDiagonalAscend.value;
    this.allowDownward = settings.allowDownward.value;
    this.minFallHeight = 3;
    this.maxFallHeightNoWater = settings.maxFallHeightNoWater.value;
    this.maxFallHeightBucket = settings.maxFallHeightBucket.value;
    let waterSpeed = WALK_ONE_IN_WATER_COST * (1 - waterSpeedMultiplier) + WALK_ONE_BLOCK_COST * waterSpeedMultiplier;
    if (settings.allowSwimming.value && this.canSprint) {
      waterSpeed = Math.min(waterSpeed, SWIM_ONE_BLOCK_COST);
    }
    this.waterWalkSpeed = waterSpeed;
    this.waterPathCost = settings.waterPathCost.value;
    this.breakGuard = baritone.getBreakGuard?.() ?? getRegisteredBreakGuard();
    const worldRevision = () => {
      const revision = world.revision;
      return typeof revision === "number" ? revision : 0;
    };
    this.breakGuardWorld = {
      get revision() {
        return worldRevision();
      },
      getBlockState: (x, y, z) => world.getState(x, y, z),
      isLoaded: (x, z) => world.isLoaded(x, z)
    };
    this.breakBlockAdditionalCost = settings.blockBreakAdditionalPenalty.value;
    this.backtrackCostFavoringCoefficient = settings.backtrackCostFavoringCoefficient.value;
    this.jumpPenalty = settings.jumpPenalty.value;
    this.walkOnWaterOnePenalty = settings.walkOnWaterOnePenalty.value;
    this.allowWalkOnMagmaBlocks = settings.allowWalkOnMagmaBlocks.value;
    this.worldBorder = bsi.worldBorder;
  }
  static frostWalkerLevel(player) {
    let frostWalkerLevel = 0;
    for (const slot of EQUIPMENT_SLOTS) {
      const stack = equipmentItem(player, slot);
      if (stack === null) continue;
      for (const enchant of stack.enchantments ?? []) {
        if (normalize4(enchant.name) === "frost_walker" && slot === "feet") {
          frostWalkerLevel = enchant.level;
        }
      }
    }
    return frostWalkerLevel;
  }
  static waterSpeedMultiplier(player) {
    for (const slot of EQUIPMENT_SLOTS) {
      const stack = equipmentItem(player, slot);
      if (stack === null) continue;
      for (const enchant of stack.enchantments ?? []) {
        if (normalize4(enchant.name) === "depth_strider" && slot === "feet") {
          return enchant.level / 3;
        }
      }
    }
    return 0;
  }
  claimSearchCaches() {
    if (this.miningOwner !== null) {
      return;
    }
    this.miningKeys = new BigInt64Array(MINING_CACHE_SIZE).fill(-1n);
    this.miningKeysFalling = new BigInt64Array(MINING_CACHE_SIZE).fill(-1n);
    this.miningVals = new Float64Array(MINING_CACHE_SIZE);
    this.miningValsFalling = new Float64Array(MINING_CACHE_SIZE);
    this.miningOwner = {};
    this.bsi.claimCache();
  }
  releaseSearchCaches() {
    if (this.miningOwner === null) {
      return;
    }
    this.miningOwner = null;
    this.miningKeys = null;
    this.miningKeysFalling = null;
    this.miningVals = null;
    this.miningValsFalling = null;
    this.bsi.releaseCache();
  }
  getBaritone() {
    return this.baritone;
  }
  get(xOrPos, y, z) {
    if (typeof xOrPos === "number") {
      return this.bsi.get0(xOrPos, y, z);
    }
    return this.bsi.get0(xOrPos.x, xOrPos.y, xOrPos.z);
  }
  isLoaded(x, z) {
    return this.bsi.isLoaded(x, z);
  }
  getBlock(x, y, z) {
    return this.get(x, y, z).getBlock();
  }
  costOfPlacingAt(x, y, z, current) {
    if (!this.hasThrowaway) {
      return COST_INF;
    }
    if (this.isPossiblyProtected(x, y, z)) {
      return COST_INF;
    }
    if (!this.worldBorder.canPlaceAt(x, z)) {
      return COST_INF;
    }
    const settings = this.baritone.settings();
    if (!settings.allowPlaceInFluidsSource.value && MovementHelper.isFluidSource(current)) {
      return COST_INF;
    }
    if (!settings.allowPlaceInFluidsFlow.value && !current.getFluidState().isEmpty() && !MovementHelper.isFluidSource(current)) {
      return COST_INF;
    }
    return this.placeBlockCost;
  }
  breakCostMultiplierAt(x, y, z, current) {
    if (!this.allowBreak && !this.allowBreakAnyway.includes(current.getBlock().name)) {
      return COST_INF;
    }
    if (this.isPossiblyProtected(x, y, z)) {
      return COST_INF;
    }
    return 1;
  }
  placeBucketCost() {
    return this.placeBlockCost;
  }
  /** Extra cost for a movement entering, staying in, or leaving a water block. */
  waterPathPenalty(x, y, z, destX, destY, destZ) {
    if (!(this.waterPathCost > 0)) {
      return 0;
    }
    if (!MovementHelper.isWater(this.get(x, y, z)) && !MovementHelper.isWater(this.get(destX, destY, destZ))) {
      return 0;
    }
    return Math.min(this.waterPathCost, COST_INF / 2);
  }
  /** Whether the configured break guard allows breaking the given block in this context's world. */
  canBreakAt(x, y, z, state) {
    const guard = this.breakGuard;
    if (guard === null) {
      return true;
    }
    const pos = new BlockPos(x, y, z);
    try {
      return guard(pos, {
        name: state.getBlock().name,
        stateId: state.stateId,
        state
      }, this.breakGuardWorld) !== false;
    } catch (error) {
      console.error("Break guard threw; treating block at " + pos.toString() + " as protected: " + String(error));
      return false;
    }
  }
  isPossiblyProtected(_x, _y, _z) {
    return false;
  }
};

// src/pathing/movement/movements/MovementFall.ts
var MovementFall = class _MovementFall extends Movement {
  constructor(baritone, src, dest) {
    super(baritone, src, dest, _MovementFall.buildPositionsToBreak(src, dest));
  }
  calculateCost(context) {
    const result = new MutableMoveResult();
    MovementDescend.cost(context, this.src.x, this.src.y, this.src.z, this.dest.x, this.dest.z, result);
    if (result.y !== this.dest.y) {
      return COST_INF;
    }
    return result.cost;
  }
  calculateValidPositions() {
    const positions = [this.src];
    for (let y = this.src.y - this.dest.y; y >= 0; y--) {
      positions.push(this.dest.above(y));
    }
    return validPositionSet(...positions);
  }
  willPlaceBucket() {
    if (!this.baritone.settings().allowWaterBucketFall.value) {
      return false;
    }
    const context = new CalculationContext(this.baritone);
    const result = new MutableMoveResult();
    return MovementDescend.dynamicFallCost(
      context,
      this.src.x,
      this.src.y,
      this.src.z,
      this.dest.x,
      this.dest.z,
      0,
      context.get(this.dest.x, this.src.y - 2, this.dest.z),
      result
    );
  }
  /** Whether this dry landing is valid under the current settings without using a bucket. */
  canLandWithoutBucket() {
    const context = new CalculationContext(this.baritone);
    const result = new MutableMoveResult();
    const bucket = MovementDescend.dynamicFallCost(
      context,
      this.src.x,
      this.src.y,
      this.src.z,
      this.dest.x,
      this.dest.z,
      0,
      context.get(this.dest.x, this.src.y - 2, this.dest.z),
      result
    );
    return !bucket && result.cost < COST_INF && result.x === this.dest.x && result.y === this.dest.y && result.z === this.dest.z;
  }
  updateState(state) {
    super.updateState(state);
    if (state.getStatus() !== MovementStatus.RUNNING) {
      return state;
    }
    const playerFeet = this.ctx.playerFeet();
    const toDest = RotationUtils.calcRotationFromVec3d(
      this.ctx.playerHead(),
      VecUtils.getBlockPosCenter(this.dest),
      this.ctx.playerRotations()
    );
    let targetRotation = null;
    const destState = this.ctx.world().getBlockState(this.dest);
    if (this.ctx.world().getBlockState(this.dest.below()).getBlock().name === "magma_block" && !MovementHelper.hasFrostWalker(this.ctx) && MovementHelper.steppingOnBlocks(this.ctx).every((block) => MovementHelper.canWalkThrough(this.ctx, block))) {
      state.setInput("SNEAK" /* SNEAK */, true);
    }
    const isWater2 = MovementHelper.isWater(destState);
    if (!isWater2 && !playerFeet.equals(this.dest)) {
      const needsBucket = this.willPlaceBucket();
      if (!needsBucket && !this.canLandWithoutBucket()) {
        return state.setStatus(MovementStatus.UNREACHABLE);
      }
      if (needsBucket) {
        const bucketSlot = findSlotMatchingItem(this.ctx.player(), "water_bucket");
        if (!isHotbarSlot(bucketSlot) || worldIsUltraWarm(this.ctx)) {
          return state.setStatus(MovementStatus.UNREACHABLE);
        }
        if (this.ctx.player().position().y - this.dest.getY() < this.ctx.playerController().getBlockReachDistance() && !this.ctx.player().onGround()) {
          this.ctx.player().getInventory().selected = bucketSlot;
          targetRotation = new Rotation(toDest.getYaw(), 90);
          if (this.ctx.isLookingAt(this.dest) || this.ctx.isLookingAt(this.dest.below())) {
            state.setInput("CLICK_RIGHT" /* CLICK_RIGHT */, true);
          }
        }
      }
    }
    if (!MovementHelper.openDoors(this.ctx, state, this.src, new BetterBlockPos(this.dest.x, this.src.y, this.dest.z))) {
      return state;
    }
    if (targetRotation !== null) {
      state.setTarget(new MovementTarget(targetRotation, true));
    } else {
      state.setTarget(new MovementTarget(toDest, false));
    }
    if (playerFeet.equals(this.dest) && (this.ctx.player().position().y - playerFeet.getY() < 0.094 || isWater2)) {
      if (isWater2) {
        const emptyBucketSlot = findSlotMatchingItem(this.ctx.player(), "bucket");
        if (MovementHelper.isBucketPickup(destState) && MovementHelper.isFluidSource(destState) && isHotbarSlot(emptyBucketSlot)) {
          this.ctx.player().getInventory().selected = emptyBucketSlot;
          if (this.ctx.player().getDeltaMovement().y >= 0) {
            return state.setInput("CLICK_RIGHT" /* CLICK_RIGHT */, true);
          } else {
            return state;
          }
        } else {
          if (this.ctx.player().getDeltaMovement().y >= 0) {
            return state.setStatus(MovementStatus.SUCCESS);
          }
        }
      } else {
        return state.setStatus(MovementStatus.SUCCESS);
      }
    }
    const destCenter = VecUtils.getBlockPosCenter(this.dest);
    const delta = this.ctx.player().getDeltaMovement();
    const pos = this.ctx.player().position();
    if (Math.abs(pos.x + delta.x - destCenter.x) > 0.1 || Math.abs(pos.z + delta.z - destCenter.z) > 0.1) {
      if (!this.ctx.player().onGround() && Math.abs(delta.y) > 0.4) {
        state.setInput("SNEAK" /* SNEAK */, true);
      }
      state.setInput("MOVE_FORWARD" /* MOVE_FORWARD */, true);
    }
    let avoid = this.avoidDirection();
    if (avoid === null) {
      avoid = this.src.subtract(this.dest);
    } else {
      const dist = Math.abs(avoid.x * (destCenter.x - avoid.x / 2 - pos.x)) + Math.abs(avoid.z * (destCenter.z - avoid.z / 2 - pos.z));
      if (dist < 0.6) {
        state.setInput("MOVE_FORWARD" /* MOVE_FORWARD */, true);
      } else if (!this.ctx.player().onGround()) {
        state.setInput("SNEAK" /* SNEAK */, false);
      }
    }
    if (targetRotation === null) {
      const destCenterOffset = new Vec3Class(
        destCenter.x + 0.125 * avoid.x,
        destCenter.y,
        destCenter.z + 0.125 * avoid.z
      );
      state.setTarget(new MovementTarget(
        RotationUtils.calcRotationFromVec3d(this.ctx.playerHead(), destCenterOffset, this.ctx.playerRotations()),
        false
      ));
    }
    return state;
  }
  avoidDirection() {
    for (let i = 0; i < 15; i++) {
      const state = this.ctx.world().getBlockState(this.ctx.playerFeet().below(i));
      if (state.getBlock().name === "ladder") {
        const facing = Direction.byName(String(state.getValue("facing")));
        return facing === null ? null : facing.getUnitVec3i();
      }
    }
    return null;
  }
  safeToCancelState(state) {
    return this.ctx.playerFeet().equals(this.src) || state.getStatus() !== MovementStatus.RUNNING;
  }
  static buildPositionsToBreak(src, dest) {
    const diffX = src.getX() - dest.getX();
    const diffZ = src.getZ() - dest.getZ();
    const diffY = Math.abs(src.getY() - dest.getY());
    const toBreak = new Array(diffY + 2);
    for (let i = 0; i < toBreak.length; i++) {
      toBreak[i] = new BetterBlockPos(src.getX() - diffX, src.getY() + 1 - i, src.getZ() - diffZ);
    }
    return toBreak;
  }
  prepared(state) {
    if (state.getStatus() === MovementStatus.WAITING) {
      return true;
    }
    for (let i = 0; i < 4 && i < this.positionsToBreak.length; i++) {
      if (!MovementHelper.canWalkThrough(this.ctx, this.positionsToBreak[i])) {
        return super.prepared(state);
      }
    }
    return true;
  }
};

// src/pathing/movement/movements/MovementDiagonal.ts
var SQRT_22 = Math.sqrt(2);
var MovementDiagonal = class _MovementDiagonal extends Movement {
  constructor(baritone, start, dir1, dir2, dy) {
    const pos1 = start.relative(dir1);
    const pos2 = start.relative(dir2);
    const end = pos1.relative(dir2).above(dy);
    super(baritone, start, end, [pos1, pos1.above(), pos2, pos2.above(), end, end.above()]);
  }
  safeToCancelState(_state) {
    const player = this.ctx.player();
    const offset = 0.25;
    const x = player.position().x;
    const y = player.position().y - 1;
    const z = player.position().z;
    if (this.ctx.playerFeet().equals(this.src)) {
      return true;
    }
    if (MovementHelper.canWalkOn(this.ctx, new BlockPos(this.src.x, this.src.y - 1, this.dest.z)) && MovementHelper.canWalkOn(this.ctx, new BlockPos(this.dest.x, this.src.y - 1, this.src.z))) {
      return true;
    }
    if (this.ctx.playerFeet().equals(new BetterBlockPos(this.src.x, this.src.y, this.dest.z)) || this.ctx.playerFeet().equals(new BetterBlockPos(this.dest.x, this.src.y, this.src.z))) {
      return MovementHelper.canWalkOn(this.ctx, new BetterBlockPos(x + offset, y, z + offset)) || MovementHelper.canWalkOn(this.ctx, new BetterBlockPos(x + offset, y, z - offset)) || MovementHelper.canWalkOn(this.ctx, new BetterBlockPos(x - offset, y, z + offset)) || MovementHelper.canWalkOn(this.ctx, new BetterBlockPos(x - offset, y, z - offset));
    }
    return true;
  }
  calculateCost(context) {
    const result = new MutableMoveResult();
    _MovementDiagonal.cost(context, this.src.x, this.src.y, this.src.z, this.dest.x, this.dest.z, result);
    if (result.y !== this.dest.y) {
      return COST_INF;
    }
    return result.cost;
  }
  calculateValidPositions() {
    const diagA = new BetterBlockPos(this.src.x, this.src.y, this.dest.z);
    const diagB = new BetterBlockPos(this.dest.x, this.src.y, this.src.z);
    if (this.dest.y < this.src.y) {
      return validPositionSet(this.src, this.dest.above(), diagA, diagB, this.dest, diagA.below(), diagB.below());
    }
    if (this.dest.y > this.src.y) {
      return validPositionSet(this.src, this.src.above(), diagA, diagB, this.dest, diagA.above(), diagB.above());
    }
    return validPositionSet(this.src, this.dest, diagA, diagB);
  }
  static cost(context, x, y, z, destX, destZ, res) {
    const settings = context.settings;
    const destIntoUpper = context.get(destX, y + 1, destZ);
    if (!MovementHelper.canWalkThrough(context, destX, y + 1, destZ, destIntoUpper)) {
      return;
    }
    const destInto = context.get(destX, y, destZ);
    let fromDown;
    let ascend = false;
    let destWalkOn;
    let descend = false;
    let frostWalker = false;
    let sneaking = false;
    if (!MovementHelper.canWalkThrough(context, destX, y, destZ, destInto)) {
      ascend = true;
      if (!context.allowDiagonalAscend || !MovementHelper.canWalkThrough(context, x, y + 2, z) || !MovementHelper.canWalkOn(context, destX, y, destZ, destInto) || !MovementHelper.canWalkThrough(context, destX, y + 2, destZ)) {
        return;
      }
      destWalkOn = destInto;
      fromDown = context.get(x, y - 1, z);
    } else {
      destWalkOn = context.get(destX, y - 1, destZ);
      fromDown = context.get(x, y - 1, z);
      const standingOnABlock = MovementHelper.mustBeSolidToWalkOn(context, x, y - 1, z, fromDown);
      frostWalker = standingOnABlock && MovementHelper.canUseFrostWalker(context, destWalkOn);
      if (!frostWalker && !MovementHelper.canWalkOn(context, destX, y - 1, destZ, destWalkOn)) {
        descend = true;
        if (!context.allowDiagonalDescend || !MovementHelper.canWalkOn(context, destX, y - 2, destZ) || !MovementHelper.canWalkThrough(context, destX, y - 1, destZ, destWalkOn)) {
          return;
        }
      }
      frostWalker &&= !context.assumeWalkOnWater;
    }
    const startState = context.get(x, y, z);
    if (_MovementDiagonal.isBlockingDoor(startState, x, z, destX, destZ) || _MovementDiagonal.isBlockingDoor(ascend ? destIntoUpper : destInto, destX, destZ, x, z)) {
      return;
    }
    let multiplier = WALK_ONE_BLOCK_COST;
    if (destWalkOn.getBlock().name === "soul_sand") {
      multiplier += (WALK_ONE_OVER_SOUL_SAND_COST - WALK_ONE_BLOCK_COST) / 2;
    } else if (context.allowWalkOnMagmaBlocks && destWalkOn.getBlock().name === "magma_block") {
      if (context.frostWalker === 0) {
        sneaking = true;
      }
      multiplier += sneaking ? (SNEAK_ONE_BLOCK_COST - WALK_ONE_BLOCK_COST) / 2 : 0;
    } else if (frostWalker) {
    } else if (destWalkOn.getBlock().name === "water") {
      multiplier += context.walkOnWaterOnePenalty * SQRT_22;
    }
    const fromDownBlock = fromDown.getBlock();
    if (MovementHelper.isClimbable(fromDownBlock)) {
      return;
    }
    if (fromDownBlock.name === "soul_sand") {
      multiplier += (WALK_ONE_OVER_SOUL_SAND_COST - WALK_ONE_BLOCK_COST) / 2;
    } else if (context.allowWalkOnMagmaBlocks && fromDownBlock.name === "magma_block") {
      if (context.frostWalker === 0) {
        sneaking = true;
      }
      multiplier += sneaking ? (SNEAK_ONE_BLOCK_COST - WALK_ONE_BLOCK_COST) / 2 : 0;
    }
    const cuttingOver1 = context.get(x, y - 1, destZ);
    if (!context.allowWalkOnMagmaBlocks && cuttingOver1.getBlock().name === "magma_block" || MovementHelper.isLava(cuttingOver1)) {
      return;
    }
    const cuttingOver2 = context.get(destX, y - 1, z);
    if (!context.allowWalkOnMagmaBlocks && cuttingOver2.getBlock().name === "magma_block" || MovementHelper.isLava(cuttingOver2)) {
      return;
    }
    let water = false;
    const startIn = startState.getBlock();
    if (MovementHelper.isWater(startState) || MovementHelper.isWater(destInto)) {
      if (ascend) {
        return;
      }
      multiplier = context.waterWalkSpeed;
      water = true;
    }
    const pb0 = context.get(x, y, destZ);
    const pb2 = context.get(destX, y, z);
    if (ascend) {
      const ATop = MovementHelper.canWalkThrough(context, x, y + 2, destZ);
      const AMid = MovementHelper.canWalkThrough(context, x, y + 1, destZ);
      let ALow = MovementHelper.canWalkThrough(context, x, y, destZ, pb0);
      const BTop = MovementHelper.canWalkThrough(context, destX, y + 2, z);
      const BMid = MovementHelper.canWalkThrough(context, destX, y + 1, z);
      let BLow = MovementHelper.canWalkThrough(context, destX, y, z, pb2);
      ALow &&= !_MovementDiagonal.isBlockingDoor(pb0, x, destZ, destX, z);
      BLow &&= !_MovementDiagonal.isBlockingDoor(pb2, destX, z, x, destZ);
      const pb1Ascend = context.get(x, y + 1, destZ);
      const pb3Ascend = context.get(destX, y + 1, z);
      if (!(ATop && AMid && ALow) && !(BTop && BMid && BLow) || MovementHelper.avoidWalkingInto(pb0, settings) || MovementHelper.avoidWalkingInto(pb2, settings) || MovementHelper.avoidWalkingInto(pb1Ascend, settings) || MovementHelper.avoidWalkingInto(pb3Ascend, settings) || ATop && AMid && MovementHelper.canWalkOn(context, x, y, destZ, pb0) || BTop && BMid && MovementHelper.canWalkOn(context, destX, y, z, pb2) || !ATop && AMid && ALow || !BTop && BMid && BLow) {
        return;
      }
      res.cost = multiplier * SQRT_22 + JUMP_ONE_BLOCK_COST + context.jumpPenalty + context.waterPathPenalty(x, y, z, destX, y + 1, destZ);
      res.x = destX;
      res.z = destZ;
      res.y = y + 1;
      return;
    }
    let optionA = MovementHelper.getMiningDurationTicks(context, x, y, destZ, pb0, false);
    let optionB = MovementHelper.getMiningDurationTicks(context, destX, y, z, pb2, false);
    optionA += _MovementDiagonal.isBlockingDoor(pb0, x, destZ, destX, z) ? 1 : 0;
    optionB += _MovementDiagonal.isBlockingDoor(pb2, destX, z, x, destZ) ? 1 : 0;
    if (optionA !== 0 && optionB !== 0) {
      return;
    }
    const pb1 = context.get(x, y + 1, destZ);
    optionA += MovementHelper.getMiningDurationTicks(context, x, y + 1, destZ, pb1, true);
    if (optionA !== 0 && optionB !== 0) {
      return;
    }
    const pb3 = context.get(destX, y + 1, z);
    if (optionA === 0 && (MovementHelper.avoidWalkingInto(pb2, settings) && pb2.getBlock().name !== "water" || MovementHelper.avoidWalkingInto(pb3, settings))) {
      return;
    }
    optionB += MovementHelper.getMiningDurationTicks(context, destX, y + 1, z, pb3, true);
    if (optionA !== 0 && optionB !== 0) {
      return;
    }
    if (optionB === 0 && (MovementHelper.avoidWalkingInto(pb0, settings) && pb0.getBlock().name !== "water" || MovementHelper.avoidWalkingInto(pb1, settings))) {
      return;
    }
    if (optionA !== 0 || optionB !== 0) {
      multiplier *= SQRT_22 - 1e-3;
      if (MovementHelper.isClimbable(startIn)) {
        return;
      }
    } else {
      if (context.canSprint && !water && !sneaking) {
        multiplier *= SPRINT_MULTIPLIER;
      }
    }
    res.cost = multiplier * SQRT_22;
    if (descend) {
      res.cost += Math.max(FALL_N_BLOCKS_COST[1], CENTER_AFTER_FALL_COST);
      res.y = y - 1;
    } else {
      res.y = y;
    }
    res.x = destX;
    res.z = destZ;
    res.cost += context.waterPathPenalty(x, y, z, res.x, res.y, res.z);
  }
  updateState(state) {
    super.updateState(state);
    if (state.getStatus() !== MovementStatus.RUNNING) {
      return state;
    }
    if (this.ctx.playerFeet().equals(this.dest)) {
      return state.setStatus(MovementStatus.SUCCESS);
    } else if (!this.playerInValidPosition() && !(MovementHelper.isLiquid(this.ctx, this.src) && this.getValidPositions().has(this.ctx.playerFeet().above()))) {
      return state.setStatus(MovementStatus.UNREACHABLE);
    }
    if (!_MovementDiagonal.isBlockingDoor(
      BlockStateInterface.get(this.ctx, new BetterBlockPos(this.src.x, this.src.y, this.dest.z)),
      this.src.x,
      this.dest.z,
      this.dest.x,
      this.src.z
    ) && (!MovementHelper.openDoors(this.ctx, state, this.src, new BetterBlockPos(this.src.x, this.src.y, this.dest.z)) || !MovementHelper.openDoors(this.ctx, state, new BetterBlockPos(this.src.x, this.dest.y, this.dest.z), this.dest))) {
      return state;
    }
    if (!_MovementDiagonal.isBlockingDoor(
      BlockStateInterface.get(this.ctx, new BetterBlockPos(this.dest.x, this.src.y, this.src.z)),
      this.dest.x,
      this.src.z,
      this.src.x,
      this.dest.z
    ) && (!MovementHelper.openDoors(this.ctx, state, this.src, new BetterBlockPos(this.dest.x, this.src.y, this.src.z)) || !MovementHelper.openDoors(this.ctx, state, new BetterBlockPos(this.dest.x, this.dest.y, this.src.z), this.dest))) {
      return state;
    }
    if (this.dest.y > this.src.y && this.ctx.player().position().y < this.src.y + 0.1 && this.ctx.player().horizontalCollision) {
      state.setInput("JUMP" /* JUMP */, true);
    }
    if (this.sprint()) {
      state.setInput("SPRINT" /* SPRINT */, true);
    }
    state.setInput(
      "SNEAK" /* SNEAK */,
      this.baritone.settings().allowWalkOnMagmaBlocks.value && MovementHelper.steppingOnBlocks(this.ctx).some((block) => this.ctx.world().getBlockState(block).getBlock().name === "magma_block") && !MovementHelper.hasFrostWalker(this.ctx)
    );
    MovementHelper.moveTowards(this.ctx, state, this.dest);
    return state;
  }
  sprint() {
    if (MovementHelper.isLiquid(this.ctx, this.ctx.playerFeet()) && !this.baritone.settings().sprintInWater.value) {
      return false;
    }
    for (let i = 0; i < 4; i++) {
      if (!MovementHelper.canWalkThrough(this.ctx, this.positionsToBreak[i])) {
        return false;
      }
    }
    return true;
  }
  prepared(_state) {
    return true;
  }
  toBreak(bsi) {
    if (this.toBreakCached !== null) {
      return this.toBreakCached;
    }
    const result = [];
    for (let i = 4; i < 6; i++) {
      const pos = this.positionsToBreak[i];
      if (!MovementHelper.canWalkThrough(bsi, pos.x, pos.y, pos.z, this.baritone.settings())) {
        result.push(pos);
      }
    }
    this.toBreakCached = result;
    return result;
  }
  toWalkInto(bsi) {
    if (this.toWalkIntoCached === null) {
      this.toWalkIntoCached = [];
    }
    const result = [];
    for (let i = 0; i < 4; i++) {
      const pos = this.positionsToBreak[i];
      if (!MovementHelper.canWalkThrough(bsi, pos.x, pos.y, pos.z, this.baritone.settings())) {
        result.push(pos);
      }
    }
    this.toWalkIntoCached = result;
    return this.toWalkIntoCached;
  }
  /**
   * We can always pass wooden doors in src or dest and we can also pass wooden doors in the A or B
   * columns, unless their hinge points towards the other column.
   */
  static isBlockingDoor(state, doorX, doorZ, otherX, otherZ) {
    if (!MovementHelper.isDoor(state)) {
      return false;
    }
    const facingName = String(state.getValue("facing"));
    const facing = Direction.byName(facingName);
    if (facing === null) throw new Error(`Unknown door facing ${facingName}`);
    const ox = facing.getStepX();
    const oz = facing.getStepZ();
    let nbrX;
    let nbrZ;
    if (state.getValue("hinge") === "left") {
      nbrX = doorX - ox + oz;
      nbrZ = doorZ - oz - ox;
    } else {
      nbrX = doorX - ox - oz;
      nbrZ = doorZ - oz + ox;
    }
    return nbrX === otherX && nbrZ === otherZ;
  }
};

// src/pathing/movement/movements/MovementParkour.ts
var EMPTY = [];
var MovementParkour = class _MovementParkour extends Movement {
  direction;
  dist;
  ascend;
  constructor(baritone, src, dist, dir, ascend) {
    super(
      baritone,
      src,
      src.relative(dir, dist).above(ascend ? 1 : 0),
      EMPTY,
      src.relative(dir, dist).below(ascend ? 0 : 1)
    );
    this.direction = dir;
    this.dist = dist;
    this.ascend = ascend;
  }
  /**
   * Reconstructs the exact parkour movement from a worker path step (no world access).
   * dist/ascend come from the worker-authoritative src/dest; direction from the Moves entry.
   */
  static recreate(baritone, src, dist, direction, ascend) {
    return new _MovementParkour(baritone, src, dist, direction, ascend);
  }
  static cost(context, a, b, c, d, e) {
    if (typeof a === "number") {
      _MovementParkour.costInternal(context, a, b, c, d, e);
      return;
    }
    const src = a;
    const direction = b;
    const res = new MutableMoveResult();
    _MovementParkour.costInternal(context, src.x, src.y, src.z, direction, res);
    const dist = Math.abs(res.x - src.x) + Math.abs(res.z - src.z);
    return new _MovementParkour(context.getBaritone(), src, dist, direction, res.y > src.y);
  }
  static costInternal(context, x, y, z, dir, res) {
    if (!context.allowParkour) {
      return;
    }
    if (!context.allowJumpAtBuildLimit && y >= context.maxY) {
      return;
    }
    const settings = context.settings;
    const xDiff = dir.getStepX();
    const zDiff = dir.getStepZ();
    if (!MovementHelper.fullyPassable(context, x + xDiff, y, z + zDiff)) {
      return;
    }
    const adj = context.get(x + xDiff, y - 1, z + zDiff);
    if (MovementHelper.canWalkOn(context, x + xDiff, y - 1, z + zDiff, adj)) {
      return;
    }
    if (MovementHelper.avoidWalkingInto(adj, settings) && !MovementHelper.isWater(adj)) {
      return;
    }
    if (!MovementHelper.fullyPassable(context, x + xDiff, y + 1, z + zDiff)) {
      return;
    }
    if (!MovementHelper.fullyPassable(context, x + xDiff, y + 2, z + zDiff)) {
      return;
    }
    if (!MovementHelper.fullyPassable(context, x, y + 2, z)) {
      return;
    }
    const standingOn = context.get(x, y - 1, z);
    if (MovementHelper.isClimbable(standingOn.getBlock()) || MovementHelper.isStair(standingOn.getBlock()) || MovementHelper.isBottomSlab(standingOn)) {
      return;
    }
    if (context.assumeWalkOnWater && !standingOn.getFluidState().isEmpty() && !MovementHelper.isWaterloggedSolidTop(standingOn)) {
      return;
    }
    if (!context.get(x, y, z).getFluidState().isEmpty()) {
      return;
    }
    let maxJump;
    if (context.allowWalkOnMagmaBlocks && context.frostWalker === 0 && standingOn.getBlock().name === "magma_block") {
      maxJump = 2;
    } else if (standingOn.getBlock().name === "soul_sand") {
      maxJump = 2;
    } else if (context.canSprint) {
      maxJump = 4;
    } else {
      maxJump = 3;
    }
    let verifiedMaxJump = 1;
    for (let i = 2; i <= maxJump; i++) {
      const destX = x + xDiff * i;
      const destZ = z + zDiff * i;
      if (!MovementHelper.fullyPassable(context, destX, y + 1, destZ)) {
        break;
      }
      if (!MovementHelper.fullyPassable(context, destX, y + 2, destZ)) {
        break;
      }
      const destInto = context.bsi.get0(destX, y, destZ);
      if (!MovementHelper.fullyPassable(context, destX, y, destZ, destInto)) {
        if (i <= 3 && context.allowParkourAscend && context.canSprint && MovementHelper.canWalkOn(context, destX, y, destZ, destInto) && _MovementParkour.checkOvershootSafety(context.bsi, destX + xDiff, y + 1, destZ + zDiff, settings)) {
          res.x = destX;
          res.y = y + 1;
          res.z = destZ;
          res.cost = i * SPRINT_ONE_BLOCK_COST + context.jumpPenalty + context.waterPathPenalty(x, y, z, res.x, res.y, res.z);
          return;
        }
        break;
      }
      const landingOn = context.bsi.get0(destX, y - 1, destZ);
      if (landingOn.getBlock().name !== "farmland" && MovementHelper.canWalkOn(context, destX, y - 1, destZ, landingOn) || Math.min(16, context.frostWalker + 2) >= i && MovementHelper.canUseFrostWalker(context, landingOn)) {
        if (_MovementParkour.checkOvershootSafety(context.bsi, destX + xDiff, y, destZ + zDiff, settings)) {
          res.x = destX;
          res.y = y;
          res.z = destZ;
          res.cost = _MovementParkour.costFromJumpDistance(i) + context.jumpPenalty + context.waterPathPenalty(x, y, z, res.x, res.y, res.z);
          return;
        }
        break;
      }
      if (!MovementHelper.fullyPassable(context, destX, y + 3, destZ)) {
        break;
      }
      verifiedMaxJump = i;
    }
    if (!context.allowParkourPlace) {
      return;
    }
    for (let i = verifiedMaxJump; i > 1; i--) {
      const destX = x + i * xDiff;
      const destZ = z + i * zDiff;
      const toReplace = context.get(destX, y - 1, destZ);
      const placeCost = context.costOfPlacingAt(destX, y - 1, destZ, toReplace);
      if (placeCost >= COST_INF) {
        continue;
      }
      if (!MovementHelper.isReplaceable(destX, y - 1, destZ, toReplace, context.bsi)) {
        continue;
      }
      if (!_MovementParkour.checkOvershootSafety(context.bsi, destX + xDiff, y, destZ + zDiff, settings)) {
        continue;
      }
      for (let j = 0; j < 5; j++) {
        const againstDir = Movement.HORIZONTALS_BUT_ALSO_DOWN_____SO_EVERY_DIRECTION_EXCEPT_UP[j];
        const againstX = destX + againstDir.getStepX();
        const againstY = y - 1 + againstDir.getStepY();
        const againstZ = destZ + againstDir.getStepZ();
        if (againstX === destX - xDiff && againstZ === destZ - zDiff) {
          continue;
        }
        if (MovementHelper.canPlaceAgainst(context, againstX, againstY, againstZ)) {
          res.x = destX;
          res.y = y;
          res.z = destZ;
          res.cost = _MovementParkour.costFromJumpDistance(i) + placeCost + context.jumpPenalty + context.waterPathPenalty(x, y, z, res.x, res.y, res.z);
          return;
        }
      }
    }
  }
  static checkOvershootSafety(bsi, x, y, z, settings) {
    return !MovementHelper.avoidWalkingInto(bsi.get0(x, y, z), settings) && !MovementHelper.avoidWalkingInto(bsi.get0(x, y + 1, z), settings);
  }
  static costFromJumpDistance(dist) {
    switch (dist) {
      case 2:
        return WALK_ONE_BLOCK_COST * 2;
      // IDK LOL
      case 3:
        return WALK_ONE_BLOCK_COST * 3;
      case 4:
        return SPRINT_ONE_BLOCK_COST * 4;
      default:
        throw new Error("IllegalStateException: LOL " + dist);
    }
  }
  calculateCost(context) {
    const res = new MutableMoveResult();
    _MovementParkour.costInternal(context, this.src.x, this.src.y, this.src.z, this.direction, res);
    if (res.x !== this.dest.x || res.y !== this.dest.y || res.z !== this.dest.z) {
      return COST_INF;
    }
    return res.cost;
  }
  calculateValidPositions() {
    const positions = [];
    for (let i = 0; i <= this.dist; i++) {
      for (let y = 0; y < 2; y++) {
        positions.push(this.src.relative(this.direction, i).above(y));
      }
    }
    return validPositionSet(...positions);
  }
  safeToCancelState(state) {
    return state.getStatus() !== MovementStatus.RUNNING;
  }
  updateState(state) {
    super.updateState(state);
    if (state.getStatus() !== MovementStatus.RUNNING) {
      return state;
    }
    if (this.ctx.playerFeet().y < this.src.y) {
      this.baritone.logDebug("sorry");
      return state.setStatus(MovementStatus.UNREACHABLE);
    }
    if (!MovementHelper.openDoors(this.ctx, state, this.src, this.src.relative(this.direction))) {
      return state;
    }
    if (this.dist >= 4 || this.ascend) {
      state.setInput("SPRINT" /* SPRINT */, true);
    }
    if (this.baritone.settings().allowWalkOnMagmaBlocks.value && !MovementHelper.hasFrostWalker(this.ctx) && this.ctx.world().getBlockState(this.ctx.playerFeet().below()).getBlock().name === "magma_block") {
      state.setInput("SNEAK" /* SNEAK */, true);
    }
    MovementHelper.moveTowards(this.ctx, state, this.dest);
    if (this.ctx.playerFeet().equals(this.dest)) {
      const d = BlockStateInterface.getBlock(this.ctx, this.dest);
      if (d.name === "vine" || d.name === "ladder") {
        return state.setStatus(MovementStatus.SUCCESS);
      }
      if (this.ctx.player().position().y - this.ctx.playerFeet().getY() < 0.094) {
        state.setStatus(MovementStatus.SUCCESS);
      }
    } else if (!this.ctx.playerFeet().equals(this.src)) {
      if (this.ctx.playerFeet().equals(this.src.relative(this.direction)) || this.ctx.player().position().y - this.src.y > 1e-4) {
        if (this.baritone.settings().allowPlace.value && getInventoryBehavior(this.baritone).hasGenericThrowaway() && !MovementHelper.canWalkOn(this.ctx, this.dest.below()) && !this.ctx.player().onGround() && MovementHelper.attemptToPlaceABlock(state, this.baritone, this.dest.below(), true, false) === "READY_TO_PLACE" /* READY_TO_PLACE */) {
          state.setInput("CLICK_RIGHT" /* CLICK_RIGHT */, true);
        }
        if (this.dist === 3 && !this.ascend) {
          const xDiff = this.src.x + 0.5 - this.ctx.player().position().x;
          const zDiff = this.src.z + 0.5 - this.ctx.player().position().z;
          const distFromStart = Math.max(Math.abs(xDiff), Math.abs(zDiff));
          if (distFromStart < 0.7) {
            return state;
          }
        }
        state.setInput("JUMP" /* JUMP */, true);
      } else if (!this.ctx.playerFeet().equals(this.dest.relative(this.direction, -1))) {
        state.setInput("SPRINT" /* SPRINT */, false);
        if (this.ctx.playerFeet().equals(this.src.relative(this.direction, -1))) {
          MovementHelper.moveTowards(this.ctx, state, this.src);
        } else {
          MovementHelper.moveTowards(this.ctx, state, this.src.relative(this.direction, -1));
        }
      }
    }
    return state;
  }
};

// src/pathing/movement/Moves.ts
var Moves = class _Moves {
  static DOWNWARD = new _Moves("DOWNWARD", 0, -1, 0, false, false);
  static PILLAR = new _Moves("PILLAR", 0, 1, 0, false, false);
  static TRAVERSE_NORTH = new _Moves("TRAVERSE_NORTH", 0, 0, -1, false, false);
  static TRAVERSE_SOUTH = new _Moves("TRAVERSE_SOUTH", 0, 0, 1, false, false);
  static TRAVERSE_EAST = new _Moves("TRAVERSE_EAST", 1, 0, 0, false, false);
  static TRAVERSE_WEST = new _Moves("TRAVERSE_WEST", -1, 0, 0, false, false);
  static ASCEND_NORTH = new _Moves("ASCEND_NORTH", 0, 1, -1, false, false);
  static ASCEND_SOUTH = new _Moves("ASCEND_SOUTH", 0, 1, 1, false, false);
  static ASCEND_EAST = new _Moves("ASCEND_EAST", 1, 1, 0, false, false);
  static ASCEND_WEST = new _Moves("ASCEND_WEST", -1, 1, 0, false, false);
  static DESCEND_EAST = new _Moves("DESCEND_EAST", 1, -1, 0, false, true);
  static DESCEND_WEST = new _Moves("DESCEND_WEST", -1, -1, 0, false, true);
  static DESCEND_NORTH = new _Moves("DESCEND_NORTH", 0, -1, -1, false, true);
  static DESCEND_SOUTH = new _Moves("DESCEND_SOUTH", 0, -1, 1, false, true);
  static DIAGONAL_NORTHEAST = new _Moves("DIAGONAL_NORTHEAST", 1, 0, -1, false, true);
  static DIAGONAL_NORTHWEST = new _Moves("DIAGONAL_NORTHWEST", -1, 0, -1, false, true);
  static DIAGONAL_SOUTHEAST = new _Moves("DIAGONAL_SOUTHEAST", 1, 0, 1, false, true);
  static DIAGONAL_SOUTHWEST = new _Moves("DIAGONAL_SOUTHWEST", -1, 0, 1, false, true);
  static PARKOUR_NORTH = new _Moves("PARKOUR_NORTH", 0, 0, -4, true, true);
  static PARKOUR_SOUTH = new _Moves("PARKOUR_SOUTH", 0, 0, 4, true, true);
  static PARKOUR_EAST = new _Moves("PARKOUR_EAST", 4, 0, 0, true, true);
  static PARKOUR_WEST = new _Moves("PARKOUR_WEST", -4, 0, 0, true, true);
  static VALUES = [
    _Moves.DOWNWARD,
    _Moves.PILLAR,
    _Moves.TRAVERSE_NORTH,
    _Moves.TRAVERSE_SOUTH,
    _Moves.TRAVERSE_EAST,
    _Moves.TRAVERSE_WEST,
    _Moves.ASCEND_NORTH,
    _Moves.ASCEND_SOUTH,
    _Moves.ASCEND_EAST,
    _Moves.ASCEND_WEST,
    _Moves.DESCEND_EAST,
    _Moves.DESCEND_WEST,
    _Moves.DESCEND_NORTH,
    _Moves.DESCEND_SOUTH,
    _Moves.DIAGONAL_NORTHEAST,
    _Moves.DIAGONAL_NORTHWEST,
    _Moves.DIAGONAL_SOUTHEAST,
    _Moves.DIAGONAL_SOUTHWEST,
    _Moves.PARKOUR_NORTH,
    _Moves.PARKOUR_SOUTH,
    _Moves.PARKOUR_EAST,
    _Moves.PARKOUR_WEST
  ];
  static BY_NAME = new Map(_Moves.VALUES.map((m) => [m.name, m]));
  name;
  xOffset;
  yOffset;
  zOffset;
  dynamicXZ;
  dynamicY;
  constructor(name, x, y, z, dynamicXZ, dynamicY) {
    this.name = name;
    this.xOffset = x;
    this.yOffset = y;
    this.zOffset = z;
    this.dynamicXZ = dynamicXZ;
    this.dynamicY = dynamicY;
  }
  static values() {
    return _Moves.VALUES;
  }
  static byName(name) {
    return _Moves.BY_NAME.get(name) ?? null;
  }
  static valueOf(name) {
    const move = _Moves.BY_NAME.get(name);
    if (move === void 0) {
      throw new Error(`No enum constant Moves.${name}`);
    }
    return move;
  }
  apply0(context, src) {
    const move = this.apply0Raw(context, src);
    move.movesName = this.name;
    return move;
  }
  apply0Raw(context, src) {
    const baritone = context.getBaritone();
    switch (this) {
      case _Moves.DOWNWARD:
        return new MovementDownward(baritone, src, src.below());
      case _Moves.PILLAR:
        return new MovementPillar(baritone, src, src.above());
      case _Moves.TRAVERSE_NORTH:
        return new MovementTraverse(baritone, src, src.north());
      case _Moves.TRAVERSE_SOUTH:
        return new MovementTraverse(baritone, src, src.south());
      case _Moves.TRAVERSE_EAST:
        return new MovementTraverse(baritone, src, src.east());
      case _Moves.TRAVERSE_WEST:
        return new MovementTraverse(baritone, src, src.west());
      case _Moves.ASCEND_NORTH:
        return new MovementAscend(baritone, src, new BetterBlockPos(src.x, src.y + 1, src.z - 1));
      case _Moves.ASCEND_SOUTH:
        return new MovementAscend(baritone, src, new BetterBlockPos(src.x, src.y + 1, src.z + 1));
      case _Moves.ASCEND_EAST:
        return new MovementAscend(baritone, src, new BetterBlockPos(src.x + 1, src.y + 1, src.z));
      case _Moves.ASCEND_WEST:
        return new MovementAscend(baritone, src, new BetterBlockPos(src.x - 1, src.y + 1, src.z));
      case _Moves.DESCEND_EAST:
      case _Moves.DESCEND_WEST:
      case _Moves.DESCEND_NORTH:
      case _Moves.DESCEND_SOUTH: {
        const res = new MutableMoveResult();
        this.apply(context, src.x, src.y, src.z, res);
        if (res.y === src.y - 1) {
          return new MovementDescend(baritone, src, new BetterBlockPos(res.x, res.y, res.z));
        } else {
          return new MovementFall(baritone, src, new BetterBlockPos(res.x, res.y, res.z));
        }
      }
      case _Moves.DIAGONAL_NORTHEAST:
      case _Moves.DIAGONAL_NORTHWEST:
      case _Moves.DIAGONAL_SOUTHEAST:
      case _Moves.DIAGONAL_SOUTHWEST: {
        const res = new MutableMoveResult();
        this.apply(context, src.x, src.y, src.z, res);
        if (this === _Moves.DIAGONAL_NORTHEAST) {
          return new MovementDiagonal(baritone, src, Direction.NORTH, Direction.EAST, res.y - src.y);
        }
        if (this === _Moves.DIAGONAL_NORTHWEST) {
          return new MovementDiagonal(baritone, src, Direction.NORTH, Direction.WEST, res.y - src.y);
        }
        if (this === _Moves.DIAGONAL_SOUTHEAST) {
          return new MovementDiagonal(baritone, src, Direction.SOUTH, Direction.EAST, res.y - src.y);
        }
        return new MovementDiagonal(baritone, src, Direction.SOUTH, Direction.WEST, res.y - src.y);
      }
      case _Moves.PARKOUR_NORTH:
        return MovementParkour.cost(context, src, Direction.NORTH);
      case _Moves.PARKOUR_SOUTH:
        return MovementParkour.cost(context, src, Direction.SOUTH);
      case _Moves.PARKOUR_EAST:
        return MovementParkour.cost(context, src, Direction.EAST);
      case _Moves.PARKOUR_WEST:
        return MovementParkour.cost(context, src, Direction.WEST);
      default:
        throw new Error(`Unhandled move ${this.name}`);
    }
  }
  apply(context, x, y, z, result) {
    switch (this) {
      case _Moves.DESCEND_EAST:
        MovementDescend.cost(context, x, y, z, x + 1, z, result);
        return;
      case _Moves.DESCEND_WEST:
        MovementDescend.cost(context, x, y, z, x - 1, z, result);
        return;
      case _Moves.DESCEND_NORTH:
        MovementDescend.cost(context, x, y, z, x, z - 1, result);
        return;
      case _Moves.DESCEND_SOUTH:
        MovementDescend.cost(context, x, y, z, x, z + 1, result);
        return;
      case _Moves.DIAGONAL_NORTHEAST:
        MovementDiagonal.cost(context, x, y, z, x + 1, z - 1, result);
        return;
      case _Moves.DIAGONAL_NORTHWEST:
        MovementDiagonal.cost(context, x, y, z, x - 1, z - 1, result);
        return;
      case _Moves.DIAGONAL_SOUTHEAST:
        MovementDiagonal.cost(context, x, y, z, x + 1, z + 1, result);
        return;
      case _Moves.DIAGONAL_SOUTHWEST:
        MovementDiagonal.cost(context, x, y, z, x - 1, z + 1, result);
        return;
      case _Moves.PARKOUR_NORTH:
        MovementParkour.cost(context, x, y, z, Direction.NORTH, result);
        return;
      case _Moves.PARKOUR_SOUTH:
        MovementParkour.cost(context, x, y, z, Direction.SOUTH, result);
        return;
      case _Moves.PARKOUR_EAST:
        MovementParkour.cost(context, x, y, z, Direction.EAST, result);
        return;
      case _Moves.PARKOUR_WEST:
        MovementParkour.cost(context, x, y, z, Direction.WEST, result);
        return;
      default:
        break;
    }
    if (this.dynamicXZ || this.dynamicY) {
      throw new Error("UnsupportedOperationException: Movements with dynamic offset must override `apply`");
    }
    result.x = x + this.xOffset;
    result.y = y + this.yOffset;
    result.z = z + this.zOffset;
    result.cost = this.cost(context, x, y, z);
  }
  cost(context, x, y, z) {
    switch (this) {
      case _Moves.DOWNWARD:
        return MovementDownward.cost(context, x, y, z);
      case _Moves.PILLAR:
        return MovementPillar.cost(context, x, y, z);
      case _Moves.TRAVERSE_NORTH:
        return MovementTraverse.cost(context, x, y, z, x, z - 1);
      case _Moves.TRAVERSE_SOUTH:
        return MovementTraverse.cost(context, x, y, z, x, z + 1);
      case _Moves.TRAVERSE_EAST:
        return MovementTraverse.cost(context, x, y, z, x + 1, z);
      case _Moves.TRAVERSE_WEST:
        return MovementTraverse.cost(context, x, y, z, x - 1, z);
      case _Moves.ASCEND_NORTH:
        return MovementAscend.cost(context, x, y, z, x, z - 1);
      case _Moves.ASCEND_SOUTH:
        return MovementAscend.cost(context, x, y, z, x, z + 1);
      case _Moves.ASCEND_EAST:
        return MovementAscend.cost(context, x, y, z, x + 1, z);
      case _Moves.ASCEND_WEST:
        return MovementAscend.cost(context, x, y, z, x - 1, z);
      default:
        throw new Error("UnsupportedOperationException: Movements must override `cost` or `apply`");
    }
  }
  toString() {
    return this.name;
  }
};

// src/pathing/calc/Path.ts
var Path = class extends PathBase {
  /** The start position of this path */
  start;
  /** The end position of this path */
  end;
  /**
   * The blocks on the path. Guaranteed that path.get(0) equals start and
   * path.get(path.size()-1) equals end
   */
  path;
  movementsList = [];
  nodes;
  goal;
  numNodes;
  context;
  verified = false;
  constructor(realStart, start, end, numNodes, goal, context) {
    super();
    this.end = new BetterBlockPos(end.x, end.y, end.z);
    this.numNodes = numNodes;
    this.goal = goal;
    this.context = context;
    let current = end;
    const tempPath = [];
    const tempNodes = [];
    while (current !== null) {
      tempNodes.push(current);
      tempPath.push(new BetterBlockPos(current.x, current.y, current.z));
      current = current.previous;
    }
    const startNodePos = new BetterBlockPos(start.x, start.y, start.z);
    if (!realStart.equals(startNodePos) && start.equals(end)) {
      this.start = realStart;
      const fakeNode = new PathNode(realStart.x, realStart.y, realStart.z, goal);
      fakeNode.cost = 0;
      tempNodes.push(fakeNode);
      tempPath.push(realStart);
    } else {
      this.start = startNodePos;
    }
    this.path = tempPath.reverse();
    this.nodes = tempNodes.reverse();
  }
  settings() {
    return this.context.settings;
  }
  goalWorld() {
    return this.context.world;
  }
  getGoal() {
    return this.goal;
  }
  assembleMovements() {
    if (this.path.length === 0 || this.movementsList.length !== 0) {
      throw new Error("Path must not be empty");
    }
    for (let i = 0; i < this.path.length - 1; i++) {
      const cost = this.nodes[i + 1].cost - this.nodes[i].cost;
      const move = this.runBackwards(this.path[i], this.path[i + 1], cost);
      if (move === null) {
        return true;
      } else {
        this.movementsList.push(move);
      }
    }
    return false;
  }
  runBackwards(src, dest, cost) {
    for (const moves of Moves.values()) {
      const move = moves.apply0(this.context, src);
      if (move.getDest().equals(dest)) {
        move.override(Math.min(move.calculateCost(this.context), cost));
        return move;
      }
    }
    if (this.context.settings.chatDebug.value) {
      console.debug("Movement became impossible during calculation " + String(src) + " " + String(dest));
    }
    return null;
  }
  postProcess() {
    if (this.verified) {
      throw new Error("Path must not be verified twice");
    }
    this.verified = true;
    const failed = this.assembleMovements();
    for (const move of this.movementsList) {
      ;
      move.checkLoadedChunk(this.context);
    }
    if (failed) {
      const res = new CutoffPath(this, this.movements().length);
      if (res.movements().length !== this.movementsList.length) {
        throw new Error("Path has wrong size after cutoff");
      }
      return res;
    }
    this.sanityCheck();
    return this;
  }
  movements() {
    if (!this.verified) {
      throw new Error("Path not yet verified");
    }
    return this.movementsList;
  }
  positions() {
    return this.path;
  }
  getNumNodesConsidered() {
    return this.numNodes;
  }
  getSrc() {
    return this.start;
  }
  getDest() {
    return this.end;
  }
};

// src/api/utils/PathCalculationResult.ts
var PathCalculationResultType = /* @__PURE__ */ ((PathCalculationResultType2) => {
  PathCalculationResultType2["SUCCESS_TO_GOAL"] = "SUCCESS_TO_GOAL";
  PathCalculationResultType2["SUCCESS_SEGMENT"] = "SUCCESS_SEGMENT";
  PathCalculationResultType2["FAILURE"] = "FAILURE";
  PathCalculationResultType2["CANCELLATION"] = "CANCELLATION";
  PathCalculationResultType2["EXCEPTION"] = "EXCEPTION";
  return PathCalculationResultType2;
})(PathCalculationResultType || {});
var PathCalculationResult = class {
  static Type = PathCalculationResultType;
  path;
  type;
  failureReason;
  constructor(type, path = null, failureReason = null) {
    if (type === null || type === void 0) {
      throw new Error("NullPointerException: type");
    }
    this.path = path;
    this.type = type;
    this.failureReason = failureReason;
  }
  getPath() {
    return this.path;
  }
  getType() {
    return this.type;
  }
  /** Set when getType() === FAILURE; null for other result types. */
  getFailureReason() {
    return this.failureReason;
  }
};

// src/pathing/calc/AbstractNodeCostSearch.ts
var AbstractNodeCostSearch = class _AbstractNodeCostSearch {
  realStart;
  startX;
  startY;
  startZ;
  goal;
  context;
  /**
   * nodes live in 16x8x16 cells and only the cells go in the map
   * one big position to node map meant every single lookup was a cache miss into like 8 megs of keys
   * the next node is basically always right next to the last one so it's in the cell we just had. computers love that
   */
  cells = /* @__PURE__ */ new Map();
  prevCell = null;
  prevCellKey = null;
  numNodesCreated = 0;
  static CELL_BITS_X = 4;
  static CELL_BITS_Y = 3;
  static CELL_BITS_Z = 4;
  static CELL_SIZE = 1 << _AbstractNodeCostSearch.CELL_BITS_X + _AbstractNodeCostSearch.CELL_BITS_Y + _AbstractNodeCostSearch.CELL_BITS_Z;
  startNode = null;
  mostRecentConsidered = null;
  bestSoFar;
  isFinishedFlag = false;
  cancelRequested = false;
  /** Set by calculate0 when a search stops without a path: exhausted vs timeout. */
  failureReason = null;
  /**
   * Optional shared cancellation flag (Int32Array of length 1 over a SharedArrayBuffer),
   * polled by the search loop so the main thread can cancel a synchronous worker search.
   */
  cancelFlag;
  /**
   * Optional progress notification hook. AStarPathFinder invokes it when the best-so-far
   * node for coefficient[0] improves, batched by its 64-node time-check interval.
   */
  progressCallback;
  lastErrorValue = null;
  /** @see <a href="https://docs.google.com/document/d/1WVHHXKXFdCR1Oz__KtK8sFqyvSwJN_H4lftkHFgmzlc/edit">here</a> */
  static COEFFICIENTS = [1.5, 2, 2.5, 3, 4, 5, 10];
  // 1 / COEFFICIENTS. dividing seven times per node is for people who want slow code
  static INVERSE_COEFFICIENTS = _AbstractNodeCostSearch.COEFFICIENTS.map((c) => 1 / c);
  /** If a path goes less than 5 blocks and doesn't make it to its goal, it's not worth considering. */
  static MIN_DIST_PATH = 5;
  /**
   * there are floating point errors caused by random combinations of traverse and diagonal over a flat area
   * that means that sometimes there's a cost improvement of like 10 ^ -16
   * it's not worth the time to update the costs, decrease-key the heap, potentially repropagate, etc
   */
  static MIN_IMPROVEMENT = 0.01;
  constructor(realStart, startX, startY, startZ, goal, context) {
    this.realStart = realStart;
    this.startX = startX;
    this.startY = startY;
    this.startZ = startZ;
    this.goal = goal;
    this.context = context;
    this.bestSoFar = new Array(_AbstractNodeCostSearch.COEFFICIENTS.length).fill(null);
  }
  cancel() {
    this.cancelRequested = true;
  }
  isCancelledExternally() {
    return this.cancelFlag !== void 0 && Atomics.load(this.cancelFlag, 0) !== 0;
  }
  /** Message of the exception that caused the last calculate() to return EXCEPTION, if any. */
  getLastError() {
    return this.lastErrorValue;
  }
  calculate(primaryTimeout, failureTimeout) {
    if (this.isFinishedFlag) {
      throw new Error("Path finder cannot be reused!");
    }
    this.cancelRequested = false;
    this.context.claimSearchCaches();
    try {
      let path = this.calculate0(primaryTimeout, failureTimeout)?.postProcess() ?? null;
      if (this.cancelRequested) {
        return new PathCalculationResult("CANCELLATION" /* CANCELLATION */);
      }
      if (path === null) {
        return new PathCalculationResult(
          "FAILURE" /* FAILURE */,
          null,
          this.failureReason ?? "exhausted"
        );
      }
      let previousLength = path.length();
      path = path.cutoffAtLoadedChunks(this.context.bsi);
      if (path.length() < previousLength) {
        this.logDebug("Cutting off path at edge of loaded chunks");
        this.logDebug("Length decreased by " + (previousLength - path.length()));
      } else {
        this.logDebug("Path ends within loaded chunks");
      }
      previousLength = path.length();
      path = path.staticCutoff(this.goal);
      if (path.length() < previousLength) {
        this.logDebug("Static cutoff " + previousLength + " to " + path.length());
      }
      const dest = path.getDest();
      if (goalIsInGoal(this.goal, dest.x, dest.y, dest.z, this.context.world)) {
        return new PathCalculationResult("SUCCESS_TO_GOAL" /* SUCCESS_TO_GOAL */, path);
      } else {
        return new PathCalculationResult("SUCCESS_SEGMENT" /* SUCCESS_SEGMENT */, path);
      }
    } catch (e) {
      this.lastErrorValue = e instanceof Error ? e.message : String(e);
      console.error("Pathing exception: " + String(e));
      if (e instanceof Error && e.stack !== void 0) {
        console.error(e.stack);
      }
      return new PathCalculationResult("EXCEPTION" /* EXCEPTION */);
    } finally {
      this.isFinishedFlag = true;
      this.context.releaseSearchCaches();
    }
  }
  logDebug(message) {
    if (this.context.settings.chatDebug.value) {
      console.debug(message);
    }
  }
  /**
   * Determines the distance squared from the specified node to the start
   * node. Intended for use in distance comparison, rather than anything that
   * considers the real distance value, hence the "sq".
   */
  getDistFromStartSq(n) {
    const xDiff = n.x - this.startX;
    const yDiff = n.y - this.startY;
    const zDiff = n.z - this.startZ;
    return xDiff * xDiff + yDiff * yDiff + zDiff * zDiff;
  }
  /**
   * Attempts to search the block position map for the node mapped to the
   * specified pos. If no node is found, a new node is created.
   */
  getNodeAtPosition(x, y, z) {
    const cellKey = BigInt(x >> _AbstractNodeCostSearch.CELL_BITS_X & 268435455) << 36n | BigInt(z >> _AbstractNodeCostSearch.CELL_BITS_Z & 268435455) << 8n | BigInt(y >> _AbstractNodeCostSearch.CELL_BITS_Y & 255);
    let cell;
    if (cellKey === this.prevCellKey && this.prevCell !== null) {
      cell = this.prevCell;
    } else {
      let existing = this.cells.get(cellKey);
      if (existing === void 0) {
        existing = new Array(_AbstractNodeCostSearch.CELL_SIZE).fill(null);
        this.cells.set(cellKey, existing);
      }
      cell = existing;
      this.prevCell = cell;
      this.prevCellKey = cellKey;
    }
    const index = (y & (1 << _AbstractNodeCostSearch.CELL_BITS_Y) - 1) << _AbstractNodeCostSearch.CELL_BITS_X + _AbstractNodeCostSearch.CELL_BITS_Z | (z & (1 << _AbstractNodeCostSearch.CELL_BITS_Z) - 1) << _AbstractNodeCostSearch.CELL_BITS_X | x & (1 << _AbstractNodeCostSearch.CELL_BITS_X) - 1;
    let node = cell[index];
    if (node === null || node === void 0) {
      node = new PathNode(x, y, z, this.goal);
      cell[index] = node;
      this.numNodesCreated++;
    }
    return node;
  }
  pathToMostRecentNodeConsidered() {
    if (this.mostRecentConsidered === null || this.startNode === null) {
      return null;
    }
    return new Path(this.realStart, this.startNode, this.mostRecentConsidered, 0, this.goal, this.context);
  }
  bestPathSoFar() {
    return this.bestSoFarPath(false, 0);
  }
  bestSoFarPath(logInfo, numNodes) {
    if (this.startNode === null) {
      return null;
    }
    let bestDist = 0;
    for (let i = 0; i < _AbstractNodeCostSearch.COEFFICIENTS.length; i++) {
      const node = this.bestSoFar[i];
      if (node === null || node === void 0) {
        continue;
      }
      const dist = this.getDistFromStartSq(node);
      if (dist > bestDist) {
        bestDist = dist;
      }
      if (dist > _AbstractNodeCostSearch.MIN_DIST_PATH * _AbstractNodeCostSearch.MIN_DIST_PATH) {
        if (logInfo) {
          if (_AbstractNodeCostSearch.COEFFICIENTS[i] >= 3) {
            this.logDebug("Warning: cost coefficient is greater than three! Probably means that");
            this.logDebug("the path I found is pretty terrible (like sneak-bridging for dozens of blocks)");
            this.logDebug("But I'm going to do it anyway, because yolo");
          }
          this.logDebug("Path goes for " + Math.sqrt(dist) + " blocks");
          this.logDebug("A* cost coefficient " + _AbstractNodeCostSearch.COEFFICIENTS[i]);
        }
        return new Path(this.realStart, this.startNode, node, numNodes, this.goal, this.context);
      }
    }
    if (logInfo) {
      this.logDebug("Even with a cost coefficient of " + _AbstractNodeCostSearch.COEFFICIENTS[_AbstractNodeCostSearch.COEFFICIENTS.length - 1] + ", I couldn't get more than " + Math.sqrt(bestDist) + " blocks");
      this.logDebug("No path found =(");
      this.logDebug("No path found =(");
    }
    return null;
  }
  isFinished() {
    return this.isFinishedFlag;
  }
  getGoal() {
    return this.goal;
  }
  getStart() {
    return new BetterBlockPos(this.startX, this.startY, this.startZ);
  }
  mapSize() {
    return this.numNodesCreated;
  }
};

// src/pathing/calc/openset/BinaryHeapOpenSet.ts
var BinaryHeapOpenSet = class _BinaryHeapOpenSet {
  /** The initial capacity of the heap (2^10) */
  static INITIAL_CAPACITY = 1024;
  /** The array backing the heap (1-indexed; slot 0 unused) */
  array;
  // keys[i] is always array[i].combinedCost
  keys;
  /** The size of the heap */
  sizeValue;
  constructor(size = _BinaryHeapOpenSet.INITIAL_CAPACITY) {
    this.sizeValue = 0;
    this.array = new Array(size).fill(null);
    this.keys = new Array(size).fill(0);
  }
  size() {
    return this.sizeValue;
  }
  insert(value) {
    if (this.sizeValue >= this.array.length - 1) {
      const newLength = this.array.length << 1;
      const newArray = new Array(newLength).fill(null);
      const newKeys = new Array(newLength).fill(0);
      for (let i = 0; i < this.array.length; i++) {
        newArray[i] = this.array[i];
        newKeys[i] = this.keys[i];
      }
      this.array = newArray;
      this.keys = newKeys;
    }
    this.sizeValue++;
    this.siftUp(this.sizeValue, value, value.combinedCost);
  }
  update(val) {
    this.siftUp(val.heapPosition, val, val.combinedCost);
  }
  siftUp(index, val, cost) {
    const array = this.array;
    const keys = this.keys;
    let parentInd = index >>> 1;
    while (index > 1 && keys[parentInd] > cost) {
      const parentNode = array[parentInd];
      array[index] = parentNode;
      keys[index] = keys[parentInd];
      parentNode.heapPosition = index;
      index = parentInd;
      parentInd = index >>> 1;
    }
    array[index] = val;
    keys[index] = cost;
    val.heapPosition = index;
  }
  isEmpty() {
    return this.sizeValue === 0;
  }
  removeLowest() {
    if (this.sizeValue === 0) {
      throw new Error("Cannot remove from empty heap");
    }
    const array = this.array;
    const keys = this.keys;
    const result = array[1];
    result.heapPosition = -1;
    const val = array[this.sizeValue];
    const cost = keys[this.sizeValue];
    array[this.sizeValue] = null;
    this.sizeValue--;
    if (this.sizeValue === 0) {
      return result;
    }
    let index = 1;
    let child = 2;
    while (child <= this.sizeValue) {
      let childCost = keys[child];
      if (child < this.sizeValue && keys[child + 1] < childCost) {
        child++;
        childCost = keys[child];
      }
      if (cost <= childCost) {
        break;
      }
      const childNode = array[child];
      array[index] = childNode;
      keys[index] = childCost;
      childNode.heapPosition = index;
      index = child;
      child = index << 1;
    }
    array[index] = val;
    keys[index] = cost;
    val.heapPosition = index;
    return result;
  }
};

// src/pathing/calc/AStarPathFinder.ts
var AStarPathFinder = class extends AbstractNodeCostSearch {
  favoring;
  calcContext;
  // how much the last calculate0 chewed through. written at the end because the loop likes its locals
  numNodesConsidered = 0;
  numMovementsConsidered = 0;
  constructor(realStart, startX, startY, startZ, goal, favoring, context) {
    super(realStart, startX, startY, startZ, goal, context);
    this.favoring = favoring;
    this.calcContext = context;
  }
  calculate0(primaryTimeout, failureTimeout) {
    const settings = this.calcContext.settings;
    const minY = this.calcContext.minY;
    const maxY = this.calcContext.maxY;
    const startNode = this.getNodeAtPosition(this.startX, this.startY, this.startZ);
    this.startNode = startNode;
    startNode.cost = 0;
    startNode.combinedCost = startNode.estimatedCostToGoal;
    const openSet = new BinaryHeapOpenSet();
    openSet.insert(startNode);
    const bestHeuristicSoFar = new Array(AbstractNodeCostSearch.COEFFICIENTS.length);
    for (let i = 0; i < bestHeuristicSoFar.length; i++) {
      bestHeuristicSoFar[i] = startNode.estimatedCostToGoal;
      this.bestSoFar[i] = startNode;
    }
    const res = new MutableMoveResult();
    const worldBorder = this.calcContext.worldBorder;
    const startTime = Date.now();
    const slowPath = settings.slowPath.value;
    if (slowPath) {
      this.logDebug("slowPath is on, path timeout will be " + settings.slowPathTimeoutMS.value + "ms instead of " + primaryTimeout + "ms");
    }
    const primaryTimeoutTime = startTime + (slowPath ? settings.slowPathTimeoutMS.value : primaryTimeout);
    const failureTimeoutTime = startTime + (slowPath ? settings.slowPathTimeoutMS.value : failureTimeout);
    let failing = true;
    let timedOut = false;
    let progressDirty = false;
    let numNodes = 0;
    let numMovementsConsidered = 0;
    let numEmptyChunk = 0;
    const isFavoring = !this.favoring.isEmpty();
    const timeCheckInterval = 1 << 6;
    const pathingMaxChunkBorderFetch = settings.pathingMaxChunkBorderFetch.value;
    const minimumImprovement = settings.minimumImprovementRepropagation.value ? AbstractNodeCostSearch.MIN_IMPROVEMENT : 0;
    const allMoves = Moves.values();
    while (!openSet.isEmpty() && numEmptyChunk < pathingMaxChunkBorderFetch && !this.cancelRequested && !this.isCancelledExternally()) {
      if ((numNodes & timeCheckInterval - 1) === 0) {
        if (progressDirty) {
          progressDirty = false;
          this.progressCallback?.();
        }
        const now = Date.now();
        if (now - failureTimeoutTime >= 0 || !failing && now - primaryTimeoutTime >= 0) {
          timedOut = true;
          break;
        }
      }
      if (slowPath) {
        sleepSync(settings.slowPathTimeDelayMS.value);
      }
      const currentNode = openSet.removeLowest();
      this.mostRecentConsidered = currentNode;
      numNodes++;
      if (goalIsInGoal(this.goal, currentNode.x, currentNode.y, currentNode.z, this.calcContext.world)) {
        this.numNodesConsidered = numNodes;
        this.numMovementsConsidered = numMovementsConsidered;
        this.logDebug("Took " + (Date.now() - startTime) + "ms, " + numMovementsConsidered + " movements considered");
        return new Path(this.realStart, startNode, currentNode, numNodes, this.goal, this.calcContext);
      }
      for (const moves of allMoves) {
        const newX = currentNode.x + moves.xOffset;
        const newZ = currentNode.z + moves.zOffset;
        if ((newX >> 4 !== currentNode.x >> 4 || newZ >> 4 !== currentNode.z >> 4) && !this.calcContext.isLoaded(newX, newZ)) {
          if (!moves.dynamicXZ) {
            numEmptyChunk++;
          }
          continue;
        }
        if (!moves.dynamicXZ && !worldBorder.entirelyContains(newX, newZ)) {
          continue;
        }
        if (currentNode.y + moves.yOffset > maxY || currentNode.y + moves.yOffset < minY) {
          continue;
        }
        res.reset();
        moves.apply(this.calcContext, currentNode.x, currentNode.y, currentNode.z, res);
        numMovementsConsidered++;
        let actionCost = res.cost;
        if (actionCost >= COST_INF) {
          continue;
        }
        if (actionCost <= 0 || Number.isNaN(actionCost)) {
          throw new Error(
            `${String(moves)} from ${maybeCensor(currentNode.x)} ${maybeCensor(currentNode.y)} ${maybeCensor(currentNode.z)} calculated implausible cost ${actionCost}`
          );
        }
        if (moves.dynamicXZ && !worldBorder.entirelyContains(res.x, res.z)) {
          continue;
        }
        if (!moves.dynamicXZ && (res.x !== newX || res.z !== newZ)) {
          throw new Error(
            `${String(moves)} from ${maybeCensor(currentNode.x)} ${maybeCensor(currentNode.y)} ${maybeCensor(currentNode.z)} ended at x z ${maybeCensor(res.x)} ${maybeCensor(res.z)} instead of ${maybeCensor(newX)} ${maybeCensor(newZ)}`
          );
        }
        if (!moves.dynamicY && res.y !== currentNode.y + moves.yOffset) {
          throw new Error(
            `${String(moves)} from ${maybeCensor(currentNode.x)} ${maybeCensor(currentNode.y)} ${maybeCensor(currentNode.z)} ended at y ${maybeCensor(res.y)} instead of ${maybeCensor(currentNode.y + moves.yOffset)}`
          );
        }
        const hashCode = BetterBlockPos.longHash(res.x, res.y, res.z);
        const neighbor = this.getNodeAtPosition(res.x, res.y, res.z);
        if (isFavoring) {
          if (neighbor.favor === 0) {
            neighbor.favor = this.favoring.calculate(hashCode);
          }
          actionCost *= neighbor.favor;
        }
        const tentativeCost = currentNode.cost + actionCost;
        if (neighbor.cost - tentativeCost > minimumImprovement) {
          neighbor.previous = currentNode;
          neighbor.cost = tentativeCost;
          neighbor.combinedCost = tentativeCost + neighbor.estimatedCostToGoal;
          if (neighbor.isOpen()) {
            openSet.update(neighbor);
          } else {
            openSet.insert(neighbor);
          }
          for (let i = 0; i < AbstractNodeCostSearch.COEFFICIENTS.length; i++) {
            const heuristic = neighbor.estimatedCostToGoal + neighbor.cost * AbstractNodeCostSearch.INVERSE_COEFFICIENTS[i];
            if (bestHeuristicSoFar[i] - heuristic > minimumImprovement) {
              bestHeuristicSoFar[i] = heuristic;
              this.bestSoFar[i] = neighbor;
              if (i === 0) {
                progressDirty = true;
              }
              if (failing && this.getDistFromStartSq(neighbor) > AbstractNodeCostSearch.MIN_DIST_PATH * AbstractNodeCostSearch.MIN_DIST_PATH) {
                failing = false;
              }
            }
          }
        }
      }
    }
    this.numNodesConsidered = numNodes;
    this.numMovementsConsidered = numMovementsConsidered;
    if (this.cancelRequested || this.isCancelledExternally()) {
      this.cancelRequested = true;
      return null;
    }
    this.failureReason = timedOut ? "timeout" : "exhausted";
    this.logDebug(numMovementsConsidered + " movements considered");
    this.logDebug("Open set size: " + openSet.size());
    this.logDebug("PathNode map size: " + this.mapSize());
    const elapsed = Date.now() - startTime;
    this.logDebug(Math.trunc(numNodes * 1 / (elapsed / 1e3)) + " nodes per second");
    const result = this.bestSoFarPath(true, numNodes);
    if (result !== null) {
      this.logDebug("Took " + elapsed + "ms, " + numMovementsConsidered + " movements considered");
    }
    return result;
  }
};
function sleepSync(ms) {
  if (ms <= 0) return;
  const shared = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(shared, 0, 0, ms);
}

// src/worker/worldMirror.ts
function chunkKey(chunkX, chunkZ) {
  return `${chunkX},${chunkZ}`;
}
var WorldMirror = class {
  minY;
  height;
  chunks = /* @__PURE__ */ new Map();
  revisionValue = 0;
  constructor(minY, height) {
    this.minY = minY;
    this.height = height;
  }
  /** Monotonic revision of the mirrored loaded-chunk block states (BreakGuardWorld.revision). */
  get revision() {
    return this.revisionValue;
  }
  get loadedChunkCount() {
    return this.chunks.size;
  }
  applyChunkLoad(message) {
    this.chunks.set(chunkKey(message.chunkX, message.chunkZ), message);
    this.revisionValue++;
  }
  applyChunkUnload(message) {
    this.chunks.delete(chunkKey(message.chunkX, message.chunkZ));
    this.revisionValue++;
  }
  applyBlockUpdate(message) {
    this.revisionValue++;
    const chunk = this.chunks.get(chunkKey(message.x >> 4, message.z >> 4));
    if (chunk === void 0) {
      return;
    }
    const ly = message.y - chunk.minY;
    if (ly < 0 || ly >= chunk.height) {
      return;
    }
    const index = ly * 256 + (message.z & 15) * 16 + (message.x & 15);
    chunk.states[index] = message.stateId;
  }
  hasChunk(chunkX, chunkZ) {
    return this.chunks.has(chunkKey(chunkX, chunkZ));
  }
  /** Loaded chunk snapshot for the scanners, or null when unloaded. */
  getChunk(chunkX, chunkZ) {
    const chunk = this.chunks.get(chunkKey(chunkX, chunkZ));
    if (chunk === void 0) {
      return null;
    }
    return { chunkX: chunk.chunkX, chunkZ: chunk.chunkZ, minY: chunk.minY, height: chunk.height, states: chunk.states };
  }
  getState(x, y, z) {
    const chunk = this.chunks.get(chunkKey(x >> 4, z >> 4));
    if (chunk === void 0) {
      return null;
    }
    const ly = y - chunk.minY;
    if (ly < 0 || ly >= chunk.height) {
      return null;
    }
    const index = ly * 256 + (z & 15) * 16 + (x & 15);
    const stateId = chunk.states[index];
    if (stateId === void 0) {
      return null;
    }
    return BlockState.fromStateId(stateId);
  }
};

// src/worker/workerContext.ts
import { Vec3 as Vec312 } from "vec3";

// src/cache/worldScannerHelpers.ts
var AIR_STATE_IDS = /* @__PURE__ */ new Set([
  BlockState.fromName("air").stateId,
  BlockState.fromName("cave_air").stateId,
  BlockState.fromName("void_air").stateId
]);
function isAirStateId(stateId) {
  return AIR_STATE_IDS.has(stateId);
}
function isChunkSnapshotEmpty(snapshot) {
  const states = snapshot.states;
  for (let i = 0; i < states.length; i++) {
    if (!AIR_STATE_IDS.has(states[i])) {
      return false;
    }
  }
  return true;
}
function captureLoadedChunk(world, chunkX, chunkZ) {
  if (!world.hasChunk(chunkX, chunkZ)) {
    return null;
  }
  if (typeof world.getChunk === "function") {
    return world.getChunk(chunkX, chunkZ) ?? null;
  }
  const minY = world.minY;
  const height = world.height;
  const states = new Uint16Array(256 * height);
  const baseX = chunkX << 4;
  const baseZ = chunkZ << 4;
  let index = 0;
  for (let y = 0; y < height; y++) {
    const worldY = minY + y;
    for (let z = 0; z < 16; z++) {
      for (let x = 0; x < 16; x++) {
        const state = world.getState(baseX + x, worldY, baseZ + z);
        states[index++] = state === null ? 0 : state.stateId & 65535;
      }
    }
  }
  return { chunkX, chunkZ, minY, height, states };
}
function repackLoadedChunks(ctx, range) {
  const world = ctx.world();
  const cachedWorld = ctx.worldData().getCachedWorld();
  const playerPos = ctx.playerFeet();
  const playerChunkX = playerPos.x >> 4;
  const playerChunkZ = playerPos.z >> 4;
  const minX = playerChunkX - range;
  const minZ = playerChunkZ - range;
  const maxX = playerChunkX + range;
  const maxZ = playerChunkZ + range;
  let queued = 0;
  for (let x = minX; x <= maxX; x++) {
    for (let z = minZ; z <= maxZ; z++) {
      const snapshot = captureLoadedChunk(world, x, z);
      if (snapshot !== null && !isChunkSnapshotEmpty(snapshot)) {
        queued++;
        cachedWorld.queueForPacking(snapshot);
      }
    }
  }
  return queued;
}

// src/cache/FasterWorldScanner.ts
var SECTION_SIZE = 16 * 16 * 16;
var DEFAULT_REPACK_RANGE = 40;
var FasterWorldScanner = class _FasterWorldScanner {
  static INSTANCE = new _FasterWorldScanner();
  constructor() {
  }
  scanChunkRadius(ctx, filter, max, _yLevelThreshold, maxSearchRadius) {
    if (maxSearchRadius < 0) {
      throw new Error("chunkRange must be >= 0");
    }
    const feet = ctx.playerFeet();
    const chunkPositions = _FasterWorldScanner.getChunkRange(feet.x >> 4, feet.z >> 4, maxSearchRadius);
    return this.scanChunksInternal(ctx, filter, chunkPositions, max);
  }
  scanChunk(ctx, filter, pos, max, _yLevelThreshold) {
    const blocks = this.scanChunkInternal(ctx, filter, pos, max);
    return max >= 0 && blocks.length > max ? blocks.slice(0, max) : blocks;
  }
  repack(ctx, range = DEFAULT_REPACK_RANGE) {
    return repackLoadedChunks(ctx, range);
  }
  // ordered in a way that the closest blocks are generally first
  static getChunkRange(centerX, centerZ, chunkRadius) {
    const chunks = [];
    chunks.push({ x: centerX, z: centerZ });
    for (let i = 1; i < chunkRadius; i++) {
      for (let j = 0; j <= i; j++) {
        chunks.push({ x: centerX - j, z: centerZ - i });
        if (j !== 0) {
          chunks.push({ x: centerX + j, z: centerZ - i });
          chunks.push({ x: centerX - j, z: centerZ + i });
        }
        chunks.push({ x: centerX + j, z: centerZ + i });
        if (j !== i) {
          chunks.push({ x: centerX - i, z: centerZ - j });
          chunks.push({ x: centerX + i, z: centerZ - j });
          if (j !== 0) {
            chunks.push({ x: centerX - i, z: centerZ + j });
            chunks.push({ x: centerX + i, z: centerZ + j });
          }
        }
      }
    }
    return chunks;
  }
  scanChunksInternal(ctx, lookup, chunkPositions, maxBlocks) {
    const result = [];
    for (const pos of chunkPositions) {
      if (maxBlocks >= 0 && result.length >= maxBlocks) {
        break;
      }
      const found = this.scanChunkInternal(ctx, lookup, pos, maxBlocks);
      for (const blockPos of found) {
        if (maxBlocks >= 0 && result.length >= maxBlocks) {
          break;
        }
        result.push(blockPos);
      }
    }
    return result;
  }
  // max < 0 means no limit
  scanChunkInternal(ctx, lookup, pos, max) {
    const snapshot = captureLoadedChunk(ctx.world(), pos.x, pos.z);
    if (snapshot === null) {
      return [];
    }
    const chunkX = pos.x << 4;
    const chunkZ = pos.z << 4;
    const playerSectionY = ctx.playerFeet().y - snapshot.minY >> 4;
    const maxBlocks = max < 0 ? Number.POSITIVE_INFINITY : max;
    return this.collectChunkSections(lookup, snapshot, chunkX, chunkZ, playerSectionY, maxBlocks);
  }
  collectChunkSections(lookup, snapshot, chunkX, chunkZ, playerSection, max) {
    const blocks = [];
    const sections = Math.floor(snapshot.height / 16);
    let i = playerSection - 1;
    let j = playerSection;
    for (; (i >= 0 || j < sections) && blocks.length < max; ++j, --i) {
      if (j >= 0 && j < sections) {
        this.visitSection(lookup, snapshot, chunkX, j, chunkZ, blocks, max);
      }
      if (i >= 0 && i < sections && blocks.length < max) {
        this.visitSection(lookup, snapshot, chunkX, i, chunkZ, blocks, max);
      }
    }
    return blocks;
  }
  visitSection(lookup, snapshot, chunkX, sectionIndex, chunkZ, blocks, max) {
    const states = snapshot.states;
    const base = sectionIndex * SECTION_SIZE;
    const end = Math.min(base + SECTION_SIZE, states.length);
    if (base >= end) {
      return;
    }
    const sectionY = snapshot.minY + sectionIndex * 16;
    let firstStateId = states[base];
    let allSame = true;
    let allAir = true;
    for (let idx = base; idx < end; idx++) {
      const stateId = states[idx];
      if (stateId !== firstStateId) {
        allSame = false;
      }
      if (allAir && !isAirStateId(stateId)) {
        allAir = false;
      }
    }
    if (allAir) {
      return;
    }
    if (allSame) {
      if (lookup.hasStateId(firstStateId)) {
        for (let x = 0; x < 16; x++) {
          for (let y = 0; y < 16; y++) {
            for (let z = 0; z < 16; z++) {
              if (blocks.length >= max) {
                return;
              }
              blocks.push(new BlockPos(chunkX + x, sectionY + y, chunkZ + z));
            }
          }
        }
      }
      return;
    }
    const count = end - base;
    for (let idx = 0; idx < count; idx++) {
      const stateId = states[base + idx];
      if (!lookup.hasStateId(stateId)) {
        continue;
      }
      if (blocks.length >= max) {
        return;
      }
      const x = idx & 15;
      const z = idx >> 4 & 15;
      const y = idx >> 8;
      blocks.push(new BlockPos(chunkX + x, sectionY + y, chunkZ + z));
    }
  }
};

// src/utils/BuilderStateMatch.ts
var ORIENTATION_PROPS = /* @__PURE__ */ new Set([
  "axis",
  "facing",
  "half",
  "shape",
  "north",
  "east",
  "south",
  "west",
  "up",
  "open"
]);
function statesEqual(a, b) {
  return a.stateId === b.stateId;
}
function sameBlockstate(settings, first, second) {
  if (first.getBlock().id !== second.getBlock().id) {
    return false;
  }
  const ignoreDirection = settings.buildIgnoreDirection.value;
  const ignoredProps = settings.buildIgnoreProperties.value;
  if (!ignoreDirection && ignoredProps.length === 0) {
    return statesEqual(first, second);
  }
  const map1 = first.getProperties();
  const map2 = second.getProperties();
  for (const prop of Object.keys(map1)) {
    if (map1[prop] !== map2[prop] && !(ignoreDirection && ORIENTATION_PROPS.has(prop)) && !ignoredProps.includes(prop)) {
      return false;
    }
  }
  return true;
}
function valid(settings, current, desired, itemVerify) {
  if (desired === null) {
    return true;
  }
  if (MovementHelper.isLiquidBlock(current) && settings.okIfWater.value) {
    return true;
  }
  if (current.isAir() && desired.isAir()) {
    return true;
  }
  if (current.isAir() && settings.okIfAir.value.includes(desired.getBlock().name)) {
    return true;
  }
  if (desired.isAir() && settings.buildIgnoreBlocks.value.includes(current.getBlock().name)) {
    return true;
  }
  if (!current.isAir() && settings.buildIgnoreExisting.value && !itemVerify) {
    return true;
  }
  const substitutes = settings.buildValidSubstitutes.value.get(desired.getBlock().name) ?? [];
  if (substitutes.includes(current.getBlock().name) && !itemVerify) {
    return true;
  }
  if (statesEqual(current, desired)) {
    return true;
  }
  return sameBlockstate(settings, current, desired);
}

// src/worker/builderCalculationContext.ts
var WorkerBuilderCalculationContext = class extends CalculationContext {
  builder;
  placeableStateIds;
  constructor(baritone, builder) {
    super(baritone, true);
    this.builder = builder;
    this.placeableStateIds = new Set(builder.placeableStateIds);
  }
  getSchematic(x, y, z, _current) {
    const localX = x - this.builder.origin[0];
    const localY = y - this.builder.origin[1];
    const localZ = z - this.builder.origin[2];
    if (localX < 0 || localX >= this.builder.widthX || localY < 0 || localY >= this.builder.heightY || localZ < 0 || localZ >= this.builder.lengthZ) {
      return null;
    }
    const stateId = this.builder.schematicStates[(localY * this.builder.lengthZ + localZ) * this.builder.widthX + localX];
    if (stateId < 0) {
      return null;
    }
    return BlockState.fromStateId(stateId);
  }
  costOfPlacingAt(x, y, z, current) {
    if (this.isPossiblyProtected(x, y, z) || !this.worldBorder.canPlaceAt(x, z)) {
      return COST_INF;
    }
    const sch = this.getSchematic(x, y, z, current);
    if (sch !== null) {
      if (sch.isAir()) {
        return this.builder.placeBlockCost * this.builder.placeIncorrectBlockPenaltyMultiplier;
      }
      if (this.placeableStateIds.has(sch.stateId)) {
        return 0;
      }
      if (!this.builder.hasThrowaway) {
        return COST_INF;
      }
      return this.builder.placeBlockCost * 1.5 * this.builder.placeIncorrectBlockPenaltyMultiplier;
    }
    return this.builder.hasThrowaway ? this.builder.placeBlockCost : COST_INF;
  }
  breakCostMultiplierAt(x, y, z, current) {
    if (!this.allowBreak && !this.allowBreakAnyway.includes(current.getBlock().name) || this.isPossiblyProtected(x, y, z)) {
      return COST_INF;
    }
    const sch = this.getSchematic(x, y, z, current);
    if (sch !== null) {
      if (sch.isAir()) {
        return 1;
      }
      if (valid(this.settings, this.bsi.get0(x, y, z), sch, false)) {
        return this.builder.breakCorrectBlockPenaltyMultiplier;
      }
      return 1;
    }
    return 1;
  }
};

// src/api/utils/IPlayerContext.ts
import { Vec3 as Vec310 } from "vec3";
var IPlayerContext = class {
  entitiesStream() {
    return this.entities();
  }
  playerFeet() {
    const feet = new BetterBlockPos(this.player().position().x, this.player().position().y + 0.1251, this.player().position().z);
    try {
      if (this.world().getBlockState(feet).getName().endsWith("_slab")) {
        return feet.above();
      }
    } catch (ignored) {
    }
    return feet;
  }
  playerFeetAsVec() {
    return this.player().position();
  }
  playerHead() {
    const p = this.player().position();
    return new Vec310(p.x, p.y + this.player().getEyeHeight(), p.z);
  }
  playerMotion() {
    return this.player().getDeltaMovement();
  }
  playerRotations() {
    return new Rotation(this.player().getYRot(), this.player().getXRot());
  }
  getSelectedBlock() {
    const result = this.objectMouseOver();
    if (result !== null && result.getType() === "BLOCK" /* BLOCK */) {
      return result.getBlockPos();
    }
    return null;
  }
  isLookingAt(pos) {
    const selected = this.getSelectedBlock();
    return selected !== null && selected.equals(pos);
  }
};

// src/utils/BlockClip.ts
import { Vec3 as Vec311 } from "vec3";
var FLOAT_MIN_VALUE = 1401298464324817e-60;
var CLIP_EPSILON = 1e-7;
function lerp(t, start, end) {
  return start + t * (end - start);
}
function sign(value) {
  if (value === 0) return 0;
  return value > 0 ? 1 : -1;
}
function frac(value) {
  return value - Mth.floor(value);
}
function toBox2(raw) {
  return [raw[0], raw[1], raw[2], raw[3], raw[4], raw[5]];
}
function nearestDirection(delta) {
  const fx = Math.fround(delta.x);
  const fy = Math.fround(delta.y);
  const fz = Math.fround(delta.z);
  let result = Direction.NORTH;
  let best = FLOAT_MIN_VALUE;
  for (const direction of Direction.values()) {
    const dot = Math.fround(
      Math.fround(
        Math.fround(fx * direction.getStepX()) + Math.fround(fy * direction.getStepY())
      ) + Math.fround(fz * direction.getStepZ())
    );
    if (dot > best) {
      best = dot;
      result = direction;
    }
  }
  return result;
}
function shapeContains(boxes, x, y, z) {
  for (const box of boxes) {
    if (box[0] <= x && x < box[3] && box[1] <= y && y < box[4] && box[2] <= z && z < box[5]) {
      return true;
    }
  }
  return false;
}
function clipFace(bestT, current, dCoord, dPerp1, dPerp2, plane, min1, max1, min2, max2, direction, startCoord, startPerp1, startPerp2) {
  const t = (plane - startCoord) / dCoord;
  const hit1 = startPerp1 + t * dPerp1;
  const hit2 = startPerp2 + t * dPerp2;
  if (0 < t && t < bestT.value && min1 - CLIP_EPSILON < hit1 && hit1 < max1 + CLIP_EPSILON && min2 - CLIP_EPSILON < hit2 && hit2 < max2 + CLIP_EPSILON) {
    bestT.value = t;
    return direction;
  }
  return current;
}
function clipBoxes(boxes, start, end, pos, delta) {
  const dx = delta.x;
  const dy = delta.y;
  const dz = delta.z;
  const bestT = { value: 1 };
  let hitDirection = null;
  for (const box of boxes) {
    const minX = box[0] + pos.x;
    const minY = box[1] + pos.y;
    const minZ = box[2] + pos.z;
    const maxX = box[3] + pos.x;
    const maxY = box[4] + pos.y;
    const maxZ = box[5] + pos.z;
    if (dx > CLIP_EPSILON) {
      hitDirection = clipFace(bestT, hitDirection, dx, dy, dz, minX, minY, maxY, minZ, maxZ, Direction.WEST, start.x, start.y, start.z);
    } else if (dx < -CLIP_EPSILON) {
      hitDirection = clipFace(bestT, hitDirection, dx, dy, dz, maxX, minY, maxY, minZ, maxZ, Direction.EAST, start.x, start.y, start.z);
    }
    if (dy > CLIP_EPSILON) {
      hitDirection = clipFace(bestT, hitDirection, dy, dz, dx, minY, minZ, maxZ, minX, maxX, Direction.DOWN, start.y, start.z, start.x);
    } else if (dy < -CLIP_EPSILON) {
      hitDirection = clipFace(bestT, hitDirection, dy, dz, dx, maxY, minZ, maxZ, minX, maxX, Direction.UP, start.y, start.z, start.x);
    }
    if (dz > CLIP_EPSILON) {
      hitDirection = clipFace(bestT, hitDirection, dz, dx, dy, minZ, minX, maxX, minY, maxY, Direction.NORTH, start.z, start.x, start.y);
    } else if (dz < -CLIP_EPSILON) {
      hitDirection = clipFace(bestT, hitDirection, dz, dx, dy, maxZ, minX, maxX, minY, maxY, Direction.SOUTH, start.z, start.x, start.y);
    }
  }
  if (hitDirection === null) {
    return null;
  }
  const t = bestT.value;
  return new BlockHitResult(
    new Vec311(start.x + t * dx, start.y + t * dy, start.z + t * dz),
    hitDirection,
    pos,
    false
  );
}
function clipShape(boxes, start, end, pos, delta) {
  if (boxes.length === 0) {
    return null;
  }
  if (delta.x * delta.x + delta.y * delta.y + delta.z * delta.z < CLIP_EPSILON) {
    return null;
  }
  const vec32 = new Vec311(
    start.x + delta.x * 1e-3,
    start.y + delta.y * 1e-3,
    start.z + delta.z * 1e-3
  );
  if (shapeContains(boxes, vec32.x - pos.x, vec32.y - pos.y, vec32.z - pos.z)) {
    return new BlockHitResult(vec32, nearestDirection(delta), pos, true);
  }
  return clipBoxes(boxes, start, end, pos, delta);
}
function sameFluidKind(a, b) {
  const fa = a.getFluidState();
  const fb = b.getFluidState();
  if (fa.isEmpty() || fb.isEmpty()) return false;
  return fa.isWater() && fb.isWater() || fa.isLava() && fb.isLava();
}
function isFluidSourceBlock(state) {
  const name = state.getName();
  if (name === "water" || name === "lava") {
    return Number(state.getValue("level") ?? 0) === 0;
  }
  return !state.getFluidState().isEmpty();
}
function fluidShape(world, state, pos) {
  const name = state.getName();
  let amount;
  if (name === "water" || name === "lava") {
    const level = Number(state.getValue("level") ?? 0);
    if (!Number.isFinite(level) || level <= 0 || level >= 8) {
      amount = 8;
    } else {
      amount = 8 - level;
    }
  } else {
    amount = 8;
  }
  const above = world.getBlockState(pos.above());
  const height = sameFluidKind(state, above) ? 1 : amount / 9;
  return [[0, 0, 0, 1, height, 1]];
}
function fluidShapeAt(world, state, pos, mode) {
  if (mode === "none") return [];
  if (state.getFluidState().isEmpty()) return [];
  if (mode === "source" && !isFluidSourceBlock(state)) return [];
  return fluidShape(world, state, pos);
}
function clip(world, start, end, options) {
  const miss = () => new MissHitResult(end);
  if (start.x === end.x && start.y === end.y && start.z === end.z) {
    return miss();
  }
  const d0 = lerp(-1e-7, end.x, start.x);
  const d1 = lerp(-1e-7, end.y, start.y);
  const d2 = lerp(-1e-7, end.z, start.z);
  const d3 = lerp(-1e-7, start.x, end.x);
  const d4 = lerp(-1e-7, start.y, end.y);
  const d5 = lerp(-1e-7, start.z, end.z);
  let i = Mth.floor(d3);
  let j = Mth.floor(d4);
  let k = Mth.floor(d5);
  const delta = new Vec311(end.x - start.x, end.y - start.y, end.z - start.z);
  const tester = (pos) => {
    const state = world.getBlockState(pos);
    let blockHit = null;
    if (options.block !== "none") {
      const rawShapes = options.block === "outline" ? state.getOutlineShapes() : state.getShapes();
      if (rawShapes.length > 0) {
        blockHit = clipShape(rawShapes.map(toBox2), start, end, pos, delta);
      }
    }
    const rawFluidShape = fluidShapeAt(world, state, pos, options.fluid);
    let fluidHit = null;
    if (rawFluidShape.length > 0) {
      fluidHit = clipShape(rawFluidShape, start, end, pos, delta);
    }
    const blockDistance = blockHit === null ? Number.MAX_VALUE : start.distanceSquared(blockHit.getLocation());
    const fluidDistance = fluidHit === null ? Number.MAX_VALUE : start.distanceSquared(fluidHit.getLocation());
    return blockDistance <= fluidDistance ? blockHit : fluidHit;
  };
  let result = tester(new BlockPos(i, j, k));
  if (result !== null) {
    return result;
  }
  const f0 = d0 - d3;
  const f1 = d1 - d4;
  const f2 = d2 - d5;
  const stepX = sign(f0);
  const stepY = sign(f1);
  const stepZ = sign(f2);
  const tDeltaX = stepX === 0 ? Number.MAX_VALUE : stepX / f0;
  const tDeltaY = stepY === 0 ? Number.MAX_VALUE : stepY / f1;
  const tDeltaZ = stepZ === 0 ? Number.MAX_VALUE : stepZ / f2;
  let tMaxX = tDeltaX * (stepX > 0 ? 1 - frac(d3) : frac(d3));
  let tMaxY = tDeltaY * (stepY > 0 ? 1 - frac(d4) : frac(d4));
  let tMaxZ = tDeltaZ * (stepZ > 0 ? 1 - frac(d5) : frac(d5));
  while (tMaxX <= 1 || tMaxY <= 1 || tMaxZ <= 1) {
    if (tMaxX < tMaxY) {
      if (tMaxX < tMaxZ) {
        i += stepX;
        tMaxX += tDeltaX;
      } else {
        k += stepZ;
        tMaxZ += tDeltaZ;
      }
    } else if (tMaxY < tMaxZ) {
      j += stepY;
      tMaxY += tDeltaY;
    } else {
      k += stepZ;
      tMaxZ += tDeltaZ;
    }
    result = tester(new BlockPos(i, j, k));
    if (result !== null) {
      return result;
    }
  }
  return miss();
}

// src/worker/mirrorCachedWorld.ts
var MirrorCachedRegion = class {
  /** 32x32 chunk grid matching CachedRegion's iteration order for deterministic locations. */
  chunks = Array.from(
    { length: 32 },
    () => new Array(32).fill(null)
  );
  x;
  z;
  dimension;
  count = 0;
  constructor(x, z, dimension) {
    this.x = x;
    this.z = z;
    this.dimension = dimension;
  }
  get chunkCount() {
    return this.count;
  }
  putChunk(message) {
    this.putCachedChunk(cacheMessageToChunk(message));
  }
  putCachedChunk(chunk) {
    const keyX = chunk.x & 31;
    const keyZ = chunk.z & 31;
    if (this.chunks[keyX][keyZ] === null) {
      this.count++;
    }
    this.chunks[keyX][keyZ] = chunk;
  }
  removeChunk(chunkX, chunkZ) {
    const keyX = chunkX & 31;
    const keyZ = chunkZ & 31;
    if (this.chunks[keyX][keyZ] === null) {
      return false;
    }
    this.chunks[keyX][keyZ] = null;
    this.count--;
    return true;
  }
  /** x and z are region-local (0..511); y is a world y coordinate (as ICachedRegion consumers pass). */
  getBlock(x, y, z) {
    const adjY = y - this.dimension.minY;
    const chunk = this.chunks[x >> 4]?.[z >> 4] ?? null;
    if (chunk === null) {
      return null;
    }
    return chunk.getBlock(x & 15, adjY, z & 15, this.dimension);
  }
  getBlockPos(pos) {
    return this.getBlock(pos.x, pos.y, pos.z);
  }
  isCached(blockX, blockZ) {
    return (this.chunks[blockX >> 4]?.[blockZ >> 4] ?? null) !== null;
  }
  getLocationsOf(block) {
    const res = [];
    for (let chunkX = 0; chunkX < 32; chunkX++) {
      for (let chunkZ = 0; chunkZ < 32; chunkZ++) {
        const chunk = this.chunks[chunkX][chunkZ];
        if (chunk === null || chunk === void 0) {
          continue;
        }
        const locs = chunk.getAbsoluteBlocks(block);
        if (locs !== null) {
          res.push(...locs);
        }
      }
    }
    return res;
  }
  getX() {
    return this.x;
  }
  getZ() {
    return this.z;
  }
};
var MirrorCachedWorld = class {
  regions = /* @__PURE__ */ new Map();
  dimension;
  revisionValue = 0;
  constructor(dimension) {
    this.dimension = dimension;
  }
  /** Monotonic revision of the cached-chunk mirror contents (included in BreakGuardWorld.revision). */
  get revision() {
    return this.revisionValue;
  }
  getDimension() {
    return this.dimension;
  }
  get chunkCount() {
    let count = 0;
    for (const region of this.regions.values()) {
      count += region.chunkCount;
    }
    return count;
  }
  get regionCount() {
    return this.regions.size;
  }
  regionFor(chunkX, chunkZ) {
    const regionX = chunkX >> 5;
    const regionZ = chunkZ >> 5;
    const key = `${regionX},${regionZ}`;
    let region = this.regions.get(key);
    if (region === void 0) {
      region = new MirrorCachedRegion(regionX, regionZ, this.dimension);
      this.regions.set(key, region);
    }
    return region;
  }
  putChunk(message) {
    this.regionFor(message.x, message.z).putChunk(message);
    this.revisionValue++;
  }
  /** Used by the scan worker when loading an uncached region from disk off the main thread. */
  putCachedChunk(chunk) {
    this.regionFor(chunk.x, chunk.z).putCachedChunk(chunk);
    this.revisionValue++;
  }
  evictChunk(chunkX, chunkZ) {
    this.revisionValue++;
    const regionX = chunkX >> 5;
    const regionZ = chunkZ >> 5;
    const key = `${regionX},${regionZ}`;
    const region = this.regions.get(key);
    if (region === void 0) {
      return;
    }
    region.removeChunk(chunkX, chunkZ);
    if (region.chunkCount === 0) {
      this.regions.delete(key);
    }
  }
  evictRegion(regionX, regionZ) {
    this.revisionValue++;
    const key = `${regionX},${regionZ}`;
    this.regions.delete(key);
  }
  getRegion(regionX, regionZ) {
    return this.regions.get(`${regionX},${regionZ}`) ?? null;
  }
  isCached(blockX, blockZ) {
    const region = this.regions.get(`${blockX >> 9},${blockZ >> 9}`);
    return region !== void 0 && region.isCached(blockX & 511, blockZ & 511);
  }
  // The mirror is read-only on the worker thread; write-path methods are unreachable by design.
  queueForPacking() {
    throw new Error("MirrorCachedWorld is read-only");
  }
  getLocationsOf(block, maximum, centerX, centerZ, maxRegionDistanceSq) {
    const res = [];
    const centerRegionX = centerX >> 9;
    const centerRegionZ = centerZ >> 9;
    let searchRadius = 0;
    while (searchRadius <= maxRegionDistanceSq) {
      for (let xoff = -searchRadius; xoff <= searchRadius; xoff++) {
        for (let zoff = -searchRadius; zoff <= searchRadius; zoff++) {
          const distance = xoff * xoff + zoff * zoff;
          if (distance !== searchRadius) {
            continue;
          }
          const region = this.regions.get(`${xoff + centerRegionX},${zoff + centerRegionZ}`);
          if (region !== void 0) {
            res.push(...region.getLocationsOf(block));
          }
        }
      }
      if (res.length >= maximum) {
        return res;
      }
      searchRadius++;
    }
    return res;
  }
  reloadAllFromDisk() {
  }
  save() {
  }
};
var EmptyWaypointCollection = class {
  addWaypoint() {
  }
  removeWaypoint() {
  }
  getMostRecentByTag() {
    return null;
  }
  getByTag() {
    return /* @__PURE__ */ new Set();
  }
  getAllWaypoints() {
    return /* @__PURE__ */ new Set();
  }
};
function mirrorWorldData(cachedWorld) {
  const waypoints = new EmptyWaypointCollection();
  return {
    getCachedWorld: () => cachedWorld,
    getWaypoints: () => waypoints
  };
}

// src/worker/workerContext.ts
var AIR2 = BlockState.fromStateId(0);
var EMPTY_ITEM = {
  type: 0,
  name: "air",
  count: 0,
  enchantments: [],
  isEmpty: () => true
};
function itemFromSnapshot(snapshot) {
  const damage = snapshot.damage;
  const maxDamage = snapshot.maxDamage;
  return {
    type: snapshot.type,
    name: snapshot.name,
    count: snapshot.count,
    enchantments: snapshot.enchantments?.map((e) => ({ name: e.name, level: e.level })) ?? [],
    isEmpty: () => snapshot.count <= 0,
    ...damage === void 0 ? {} : { getDamageValue: () => damage },
    ...maxDamage === void 0 ? {} : { getMaxDamage: () => maxDamage }
  };
}
var WorkerInventory = class {
  items;
  selected;
  offhand;
  constructor(inventory) {
    this.items = inventory.items.map(itemFromSnapshot);
    this.selected = inventory.selected;
    this.offhand = inventory.offhand.map(itemFromSnapshot);
  }
  getItem(slot) {
    return this.items[slot] ?? EMPTY_ITEM;
  }
};
var WorkerPlayer = class {
  inventory;
  equipment;
  effects;
  attributes;
  foodLevel;
  creative;
  pos;
  constructor(snapshot) {
    this.inventory = new WorkerInventory(snapshot.inventory);
    this.equipment = {};
    if (snapshot.equipment !== void 0) {
      for (const [slot, item] of Object.entries(snapshot.equipment)) {
        if (item !== void 0) {
          this.equipment[slot] = itemFromSnapshot(item);
        }
      }
    }
    this.effects = new Map(snapshot.effects.map((e) => [e.name, e.amplifier]));
    this.attributes = snapshot.attributes;
    this.foodLevel = snapshot.foodLevel;
    this.creative = snapshot.creative;
    const position = snapshot.position;
    this.pos = position === void 0 ? new Vec312(0, 0, 0) : new Vec312(position[0], position[1], position[2]);
  }
  position() {
    return this.pos;
  }
  getX() {
    return this.pos.x;
  }
  getY() {
    return this.pos.y;
  }
  getZ() {
    return this.pos.z;
  }
  getDeltaMovement() {
    return new Vec312(0, 0, 0);
  }
  onGround() {
    return false;
  }
  isInWater() {
    return false;
  }
  isInLava() {
    return false;
  }
  isSwimming() {
    return false;
  }
  isUnderWater() {
    return false;
  }
  isFallFlying() {
    return false;
  }
  isCrouching() {
    return false;
  }
  isSprinting() {
    return false;
  }
  setSprinting(_sprinting) {
  }
  getYRot() {
    return 0;
  }
  getXRot() {
    return 0;
  }
  setYRot(_yRot) {
  }
  setXRot(_xRot) {
  }
  yRotO = 0;
  xRotO = 0;
  // SprintJump (the only getSpeed consumer) runs on the main thread; worker pathfinding never reads it.
  getSpeed() {
    return 0.13;
  }
  getEyeHeight(_pose) {
    return 1.62;
  }
  getEyePosition(_partialTicks) {
    return new Vec312(this.pos.x, this.pos.y + 1.62, this.pos.z);
  }
  getFoodData() {
    return { getFoodLevel: () => this.foodLevel };
  }
  getAirSupply() {
    return 300;
  }
  getMaxAirSupply() {
    return 300;
  }
  getAbilities() {
    return { flying: false };
  }
  getInventory() {
    return this.inventory;
  }
  onClimbable() {
    return false;
  }
  isInWall() {
    return false;
  }
  getBoundingBox() {
    return new AABB(0, 0, 0, 0.6, 1.8, 0.6);
  }
  getFluidHeight(_fluid) {
    return 0;
  }
  horizontalCollision = false;
  blockPosition() {
    return BlockPos.fromVec3(this.pos);
  }
  getBlockX() {
    return Math.floor(this.pos.x);
  }
  getBlockY() {
    return Math.floor(this.pos.y);
  }
  getBlockZ() {
    return Math.floor(this.pos.z);
  }
  hasEffect(effect) {
    return this.effects.has(effect);
  }
  getEffect(effect) {
    const amplifier = this.effects.get(effect);
    return amplifier === void 0 ? null : { getAmplifier: () => amplifier };
  }
  getAttributeValue(attribute) {
    return this.attributes[attribute] ?? 0;
  }
  getItemInHand() {
    return this.inventory.getItem(this.inventory.selected);
  }
  getItemBySlot(slot) {
    const captured = this.equipment[slot];
    if (captured !== void 0) return captured;
    if (slot === "mainhand") return this.getItemInHand();
    if (slot === "offhand") return this.inventory.offhand[0] ?? EMPTY_ITEM;
    return EMPTY_ITEM;
  }
  isHandsBusy() {
    return false;
  }
  swing() {
  }
  isCreative() {
    return this.creative;
  }
  inventoryMenu = { containerId: 0 };
  containerMenu = { containerId: 0 };
};
var WorkerWorld = class {
  minY;
  height;
  mirror;
  cachedWorld;
  border;
  dimension;
  constructor(mirror, border, dimension, cachedWorld = null) {
    this.mirror = mirror;
    this.cachedWorld = cachedWorld;
    this.minY = mirror.minY;
    this.height = mirror.height;
    this.border = border;
    this.dimension = dimension;
  }
  /**
   * Combined monotonic revision of the loaded mirror and cached-chunk mirror; advances whenever
   * either view may have changed so BreakGuardWorld caches invalidate on chunk/block/cache updates.
   */
  get revision() {
    return this.mirror.revision + (this.cachedWorld?.revision ?? 0);
  }
  getState(x, y, z) {
    return this.mirror.getState(x, y, z);
  }
  hasChunk(chunkX, chunkZ) {
    return this.mirror.hasChunk(chunkX, chunkZ);
  }
  getBlockState(pos) {
    return this.mirror.getState(pos.x, pos.y, pos.z) ?? AIR2;
  }
  getChunk(chunkX, chunkZ) {
    return this.mirror.getChunk(chunkX, chunkZ);
  }
  getMinY() {
    return this.minY;
  }
  getMaxY() {
    return this.minY + this.height - 1;
  }
  getHeight() {
    return this.height;
  }
  isLoaded(x, z) {
    return this.mirror.hasChunk(x >> 4, z >> 4);
  }
  clip(start, end, options) {
    return clip(this, start, end, options);
  }
  getWorldBorder() {
    return this.border;
  }
  dimensionType() {
    return { ultraWarm: () => isUltraWarm(this.dimension) };
  }
};
var WorkerPlayerController = class {
  setDestroyDelay(_delay) {
  }
  settings;
  constructor(settings) {
    this.settings = settings;
  }
  unsupported(name) {
    throw new Error(`WorkerPlayerController.${name} is not available in the path worker`);
  }
  syncHeldItem() {
    this.unsupported("syncHeldItem");
  }
  hasBrokenBlock() {
    return this.unsupported("hasBrokenBlock");
  }
  onPlayerDamageBlock(_pos, _side) {
    return this.unsupported("onPlayerDamageBlock");
  }
  resetBlockRemoving() {
    this.unsupported("resetBlockRemoving");
  }
  windowClick(_windowId, _slotId, _mouseButton, _clickType, _player) {
    this.unsupported("windowClick");
  }
  getGameType() {
    return this.unsupported("getGameType");
  }
  processRightClickBlock(_player, _world, _hand, _result) {
    return this.unsupported("processRightClickBlock");
  }
  processRightClick(_player, _world, _hand) {
    return this.unsupported("processRightClick");
  }
  clickBlock(_loc, _face) {
    return this.unsupported("clickBlock");
  }
  setHittingBlock(_hittingBlock) {
    this.unsupported("setHittingBlock");
  }
  getBlockReachDistance() {
    return this.settings.blockReachDistance.value;
  }
};
var WorkerAvoidanceEntity = class {
  snapshot;
  positionVec;
  constructor(snapshot) {
    this.snapshot = snapshot;
    this.positionVec = new Vec312(snapshot.x, snapshot.y, snapshot.z);
  }
  get position() {
    return this.positionVec;
  }
  getX() {
    return this.snapshot.x;
  }
  getY() {
    return this.snapshot.y;
  }
  getZ() {
    return this.snapshot.z;
  }
  blockPosition() {
    return new BlockPos(this.snapshot.x, this.snapshot.y, this.snapshot.z);
  }
  getName() {
    return this.snapshot.name;
  }
  getType() {
    return this.snapshot.type ?? (this.snapshot.name.includes(":") ? this.snapshot.name : `minecraft:${this.snapshot.name}`);
  }
  getCategory() {
    return this.snapshot.category ?? void 0;
  }
  isMob() {
    if (this.snapshot.mob !== null) {
      return this.snapshot.mob;
    }
    if (this.snapshot.category !== null) {
      return this.snapshot.category === "Hostile mobs" || this.snapshot.category === "Passive mobs";
    }
    return void 0;
  }
  isCreepy() {
    return this.snapshot.creepy === null ? void 0 : this.snapshot.creepy;
  }
  isLiving() {
    return this.snapshot.living === true;
  }
  isAlive() {
    return this.snapshot.alive;
  }
};
var WorkerPlayerContext = class extends IPlayerContext {
  settingsImpl;
  playerImpl;
  worldImpl;
  worldDataImpl;
  controllerImpl;
  entitiesList;
  constructor(settings, player, world, worldData, entities = []) {
    super();
    this.settingsImpl = settings;
    this.playerImpl = player;
    this.worldImpl = world;
    this.worldDataImpl = worldData;
    this.controllerImpl = new WorkerPlayerController(settings);
    this.entitiesList = entities;
  }
  player() {
    return this.playerImpl;
  }
  playerController() {
    return this.controllerImpl;
  }
  world() {
    return this.worldImpl;
  }
  worldData() {
    return this.worldDataImpl;
  }
  objectMouseOver() {
    return null;
  }
  viewerPos() {
    return new BetterBlockPos(0, 0, 0);
  }
  entities() {
    return this.entitiesList;
  }
  settings() {
    return this.settingsImpl;
  }
};
function avoidanceWorldData(state, dimension, spawners) {
  const base = mirrorWorldData(state.cachedWorld);
  const baseCache = base.getCachedWorld();
  const cached = {
    getRegion: (regionX, regionZ) => baseCache.getRegion(regionX, regionZ),
    queueForPacking: () => {
      throw new Error("MirrorCachedWorld is read-only");
    },
    isCached: (blockX, blockZ) => baseCache.isCached(blockX, blockZ),
    // The main thread already queried spawners around the real player feet with upstream args;
    // return exactly those (ignoring the worker player's placeholder position).
    getLocationsOf: (block, maximum, centerX, centerZ, maxRegionDistanceSq) => block === "spawner" ? spawners.map(([x, y, z]) => new BlockPos(x, y, z)) : baseCache.getLocationsOf(block, maximum, centerX, centerZ, maxRegionDistanceSq),
    reloadAllFromDisk: () => {
    },
    save: () => {
    }
  };
  return {
    getCachedWorld: () => cached,
    getWaypoints: () => base.getWaypoints(),
    dimension
  };
}
function createCalculationContext(input, state) {
  const snapshot = input.context;
  applySettingsSnapshot(state.settings, snapshot.settings);
  const border = snapshot.worldBorder;
  const worldBorder = {
    getMinX: () => border.minX,
    getMaxX: () => border.maxX,
    getMinZ: () => border.minZ,
    getMaxZ: () => border.maxZ
  };
  const world = new WorkerWorld(state.mirror, worldBorder, input.dimension, state.cachedWorld);
  const entities = (input.avoidance?.entities ?? []).map((entity) => new WorkerAvoidanceEntity(entity));
  const worldData = input.worldData ?? avoidanceWorldData(state, input.dimension, input.avoidance?.spawners ?? []);
  const player = new WorkerPlayer(snapshot.player);
  const playerContext = new WorkerPlayerContext(state.settings, player, world, worldData, entities);
  const baritone = {
    settings: () => state.settings,
    getPlayerContext: () => playerContext,
    // Worker scans use the same upstream default scanner as Baritone.getWorldScanner(); custom
    // main-thread getWorldScanner host overrides cannot cross the worker boundary and apply only
    // to the main-thread fallback scan.
    getWorldScanner: () => FasterWorldScanner.INSTANCE,
    logDirect: () => {
    },
    logNotification: () => {
    },
    logDebug: () => {
    }
  };
  const context = snapshot.builder !== void 0 ? new WorkerBuilderCalculationContext(baritone, snapshot.builder) : new CalculationContext(baritone, true);
  if (snapshot.allowFallIntoLava !== void 0) {
    context.allowFallIntoLava = snapshot.allowFallIntoLava;
  }
  if (snapshot.minFallHeight !== void 0) {
    context.minFallHeight = snapshot.minFallHeight;
  }
  if (snapshot.maxFallHeightNoWater !== void 0) {
    context.maxFallHeightNoWater = snapshot.maxFallHeightNoWater;
  }
  if (snapshot.jumpPenalty !== void 0) {
    context.jumpPenalty = snapshot.jumpPenalty;
  }
  if (snapshot.backtrackCostFavoringCoefficient !== void 0) {
    context.backtrackCostFavoringCoefficient = snapshot.backtrackCostFavoringCoefficient;
  }
  if (snapshot.forbidBlockChanges === true) {
    context.costOfPlacingAt = () => COST_INF;
    context.breakCostMultiplierAt = () => COST_INF;
    context.placeBucketCost = () => COST_INF;
  }
  return { context, playerContext };
}

// src/api/process/IBaritoneProcess.ts
var DEFAULT_PRIORITY = -1;

// src/utils/BaritoneProcessHelper.ts
var BaritoneProcessHelper = class {
  baritone;
  ctx;
  constructor(baritone) {
    this.baritone = baritone;
    this.ctx = baritone.getPlayerContext();
  }
  isTemporary() {
    return false;
  }
  priority() {
    return DEFAULT_PRIORITY;
  }
  displayName() {
    if (!this.isActive()) {
      return "INACTIVE";
    }
    return this.displayName0();
  }
  logDirect(message) {
    this.baritone.logDirect(message);
  }
  logNotification(message, error = false) {
    this.baritone.logNotification(message, error);
  }
  logDebug(message) {
    this.baritone.logDebug(message);
  }
};

// src/api/process/PathingCommand.ts
var PathingCommand = class {
  goal;
  commandType;
  constructor(goal, commandType) {
    if (commandType === null || commandType === void 0) {
      throw new Error("NullPointerException: commandType");
    }
    this.goal = goal;
    this.commandType = commandType;
  }
  toString() {
    return `${this.commandType} ${this.goal}`;
  }
};

// src/utils/ResourceLocation.ts
var NAMESPACE_PATTERN = /^[a-z0-9_.-]*$/;
var PATH_PATTERN = /^[a-z0-9/._-]*$/;
var ResourceLocation = class _ResourceLocation {
  namespace;
  path;
  constructor(namespace, path) {
    if (!NAMESPACE_PATTERN.test(namespace)) {
      throw new Error(`Non [a-z0-9_.-] character in namespace of location: ${namespace}`);
    }
    if (!PATH_PATTERN.test(path)) {
      throw new Error(`Non [a-z0-9/._-] character in path of location: ${path}`);
    }
    this.namespace = namespace;
    this.path = path;
  }
  static parse(location) {
    const colon = location.indexOf(":");
    if (colon === -1) {
      return new _ResourceLocation("minecraft", location);
    }
    const namespace = location.slice(0, colon);
    const path = location.slice(colon + 1);
    return new _ResourceLocation(namespace === "" ? "minecraft" : namespace, path);
  }
  static tryParse(location) {
    try {
      return _ResourceLocation.parse(location);
    } catch {
      return null;
    }
  }
  toString() {
    return `${this.namespace}:${this.path}`;
  }
};

// src/api/utils/blockDrops.generated.ts
var BLOCK_DROPS = {
  "acacia_button": { normal: [711], silk: [711] },
  "acacia_door": { normal: [740], silk: [740] },
  "acacia_fence": { normal: [329], silk: [329] },
  "acacia_fence_gate": { normal: [781], silk: [781] },
  "acacia_hanging_sign": { normal: [933], silk: [933] },
  "acacia_leaves": { normal: [], silk: [186] },
  "acacia_log": { normal: [138], silk: [138] },
  "acacia_planks": { normal: [40], silk: [40] },
  "acacia_pressure_plate": { normal: [727], silk: [727] },
  "acacia_sapling": { normal: [53], silk: [53] },
  "acacia_sign": { normal: [921], silk: [921] },
  "acacia_slab": { normal: [268], silk: [268] },
  "acacia_stairs": { normal: [409], silk: [409] },
  "acacia_trapdoor": { normal: [761], silk: [761] },
  "acacia_wall_hanging_sign": { normal: [933], silk: [933] },
  "acacia_wall_sign": { normal: [921], silk: [921] },
  "acacia_wood": { normal: [175], silk: [175] },
  "activator_rail": { normal: [792], silk: [792] },
  "air": { normal: [], silk: [] },
  "allium": { normal: [230], silk: [230] },
  "amethyst_block": { normal: [88], silk: [88] },
  "amethyst_cluster": { normal: [840], silk: [840, 1314] },
  "ancient_debris": { normal: [82], silk: [82] },
  "andesite": { normal: [6], silk: [6] },
  "andesite_slab": { normal: [671], silk: [671] },
  "andesite_stairs": { normal: [654], silk: [654] },
  "andesite_wall": { normal: [430], silk: [430] },
  "anvil": { normal: [442], silk: [442] },
  "attached_melon_stem": { normal: [1036], silk: [1036] },
  "attached_pumpkin_stem": { normal: [1035], silk: [1035] },
  "azalea": { normal: [204], silk: [204] },
  "azalea_leaves": { normal: [], silk: [191] },
  "azure_bluet": { normal: [231], silk: [231] },
  "bamboo": { normal: [263], silk: [263] },
  "bamboo_block": { normal: [147], silk: [147] },
  "bamboo_button": { normal: [716], silk: [716] },
  "bamboo_door": { normal: [745], silk: [745] },
  "bamboo_fence": { normal: [334], silk: [334] },
  "bamboo_fence_gate": { normal: [786], silk: [786] },
  "bamboo_hanging_sign": { normal: [938], silk: [938] },
  "bamboo_mosaic": { normal: [48], silk: [48] },
  "bamboo_mosaic_slab": { normal: [274], silk: [274] },
  "bamboo_mosaic_stairs": { normal: [415], silk: [415] },
  "bamboo_planks": { normal: [45], silk: [45] },
  "bamboo_pressure_plate": { normal: [732], silk: [732] },
  "bamboo_sapling": { normal: [263], silk: [263] },
  "bamboo_sign": { normal: [926], silk: [926] },
  "bamboo_slab": { normal: [273], silk: [273] },
  "bamboo_stairs": { normal: [414], silk: [414] },
  "bamboo_trapdoor": { normal: [766], silk: [766] },
  "bamboo_wall_hanging_sign": { normal: [938], silk: [938] },
  "bamboo_wall_sign": { normal: [926], silk: [926] },
  "barrel": { normal: [1258], silk: [1258] },
  "barrier": { normal: [], silk: [] },
  "basalt": { normal: [343], silk: [343] },
  "beacon": { normal: [419], silk: [419] },
  "bedrock": { normal: [], silk: [] },
  "bee_nest": { normal: [], silk: [1275] },
  "beehive": { normal: [1276], silk: [1276] },
  "beetroots": { normal: [1207], silk: [1207] },
  "bell": { normal: [1266], silk: [1266] },
  "big_dripleaf": { normal: [261], silk: [261] },
  "big_dripleaf_stem": { normal: [261], silk: [261] },
  "birch_button": { normal: [709], silk: [709] },
  "birch_door": { normal: [738], silk: [738] },
  "birch_fence": { normal: [327], silk: [327] },
  "birch_fence_gate": { normal: [779], silk: [779] },
  "birch_hanging_sign": { normal: [931], silk: [931] },
  "birch_leaves": { normal: [], silk: [184] },
  "birch_log": { normal: [136], silk: [136] },
  "birch_planks": { normal: [38], silk: [38] },
  "birch_pressure_plate": { normal: [725], silk: [725] },
  "birch_sapling": { normal: [51], silk: [51] },
  "birch_sign": { normal: [919], silk: [919] },
  "birch_slab": { normal: [266], silk: [266] },
  "birch_stairs": { normal: [407], silk: [407] },
  "birch_trapdoor": { normal: [759], silk: [759] },
  "birch_wall_hanging_sign": { normal: [931], silk: [931] },
  "birch_wall_sign": { normal: [919], silk: [919] },
  "birch_wood": { normal: [173], silk: [173] },
  "black_banner": { normal: [1200], silk: [1200] },
  "black_bed": { normal: [], silk: [] },
  "black_candle": { normal: [1310], silk: [1310] },
  "black_candle_cake": { normal: [1310], silk: [1310] },
  "black_carpet": { normal: [484], silk: [484] },
  "black_concrete": { normal: [593], silk: [593] },
  "black_concrete_powder": { normal: [609], silk: [609] },
  "black_glazed_terracotta": { normal: [577], silk: [577] },
  "black_shulker_box": { normal: [561], silk: [561] },
  "black_stained_glass": { normal: [], silk: [509] },
  "black_stained_glass_pane": { normal: [], silk: [525] },
  "black_terracotta": { normal: [465], silk: [465] },
  "black_wall_banner": { normal: [1200], silk: [1200] },
  "black_wool": { normal: [224], silk: [224] },
  "blackstone": { normal: [1281], silk: [1281] },
  "blackstone_slab": { normal: [1282], silk: [1282] },
  "blackstone_stairs": { normal: [1283], silk: [1283] },
  "blackstone_wall": { normal: [435], silk: [435] },
  "blast_furnace": { normal: [1260], silk: [1260] },
  "blue_banner": { normal: [1196], silk: [1196] },
  "blue_bed": { normal: [], silk: [] },
  "blue_candle": { normal: [1306], silk: [1306] },
  "blue_candle_cake": { normal: [1306], silk: [1306] },
  "blue_carpet": { normal: [480], silk: [480] },
  "blue_concrete": { normal: [589], silk: [589] },
  "blue_concrete_powder": { normal: [605], silk: [605] },
  "blue_glazed_terracotta": { normal: [573], silk: [573] },
  "blue_ice": { normal: [], silk: [642] },
  "blue_orchid": { normal: [229], silk: [229] },
  "blue_shulker_box": { normal: [557], silk: [557] },
  "blue_stained_glass": { normal: [], silk: [505] },
  "blue_stained_glass_pane": { normal: [], silk: [521] },
  "blue_terracotta": { normal: [461], silk: [461] },
  "blue_wall_banner": { normal: [1196], silk: [1196] },
  "blue_wool": { normal: [220], silk: [220] },
  "bone_block": { normal: [543], silk: [543] },
  "bookshelf": { normal: [958], silk: [299, 958] },
  "brain_coral": { normal: [], silk: [623] },
  "brain_coral_block": { normal: [613], silk: [613, 618] },
  "brain_coral_fan": { normal: [], silk: [633] },
  "brain_coral_wall_fan": { normal: [], silk: [633] },
  "brewing_stand": { normal: [1053], silk: [1053] },
  "brick_slab": { normal: [283], silk: [283] },
  "brick_stairs": { normal: [383], silk: [383] },
  "brick_wall": { normal: [422], silk: [422] },
  "bricks": { normal: [298], silk: [298] },
  "brown_banner": { normal: [1197], silk: [1197] },
  "brown_bed": { normal: [], silk: [] },
  "brown_candle": { normal: [1307], silk: [1307] },
  "brown_candle_cake": { normal: [1307], silk: [1307] },
  "brown_carpet": { normal: [481], silk: [481] },
  "brown_concrete": { normal: [590], silk: [590] },
  "brown_concrete_powder": { normal: [606], silk: [606] },
  "brown_glazed_terracotta": { normal: [574], silk: [574] },
  "brown_mushroom": { normal: [243], silk: [243] },
  "brown_mushroom_block": { normal: [243], silk: [243, 367] },
  "brown_shulker_box": { normal: [558], silk: [558] },
  "brown_stained_glass": { normal: [], silk: [506] },
  "brown_stained_glass_pane": { normal: [], silk: [522] },
  "brown_terracotta": { normal: [462], silk: [462] },
  "brown_wall_banner": { normal: [1197], silk: [1197] },
  "brown_wool": { normal: [221], silk: [221] },
  "bubble_column": { normal: [], silk: [] },
  "bubble_coral": { normal: [], silk: [624] },
  "bubble_coral_block": { normal: [614], silk: [614, 619] },
  "bubble_coral_fan": { normal: [], silk: [634] },
  "bubble_coral_wall_fan": { normal: [], silk: [634] },
  "budding_amethyst": { normal: [], silk: [] },
  "cactus": { normal: [322], silk: [322] },
  "cake": { normal: [], silk: [] },
  "calcite": { normal: [11], silk: [11] },
  "calibrated_sculk_sensor": { normal: [], silk: [699] },
  "campfire": { normal: [835], silk: [835, 1271] },
  "candle": { normal: [1294], silk: [1294] },
  "candle_cake": { normal: [1294], silk: [1294] },
  "carrots": { normal: [1148], silk: [1148] },
  "cartography_table": { normal: [1261], silk: [1261] },
  "carved_pumpkin": { normal: [338], silk: [338] },
  "cauldron": { normal: [1054], silk: [1054] },
  "cave_air": { normal: [], silk: [] },
  "cave_vines": { normal: [], silk: [] },
  "cave_vines_plant": { normal: [], silk: [] },
  "chain": { normal: [371], silk: [371] },
  "chain_command_block": { normal: [], silk: [] },
  "cherry_button": { normal: [712], silk: [712] },
  "cherry_door": { normal: [741], silk: [741] },
  "cherry_fence": { normal: [330], silk: [330] },
  "cherry_fence_gate": { normal: [782], silk: [782] },
  "cherry_hanging_sign": { normal: [934], silk: [934] },
  "cherry_leaves": { normal: [], silk: [187] },
  "cherry_log": { normal: [139], silk: [139] },
  "cherry_planks": { normal: [41], silk: [41] },
  "cherry_pressure_plate": { normal: [728], silk: [728] },
  "cherry_sapling": { normal: [54], silk: [54] },
  "cherry_sign": { normal: [922], silk: [922] },
  "cherry_slab": { normal: [269], silk: [269] },
  "cherry_stairs": { normal: [410], silk: [410] },
  "cherry_trapdoor": { normal: [762], silk: [762] },
  "cherry_wall_hanging_sign": { normal: [934], silk: [934] },
  "cherry_wall_sign": { normal: [922], silk: [922] },
  "cherry_wood": { normal: [176], silk: [176] },
  "chest": { normal: [313], silk: [313] },
  "chipped_anvil": { normal: [443], silk: [443] },
  "chiseled_bookshelf": { normal: [], silk: [300] },
  "chiseled_copper": { normal: [98], silk: [98] },
  "chiseled_deepslate": { normal: [365], silk: [365] },
  "chiseled_nether_bricks": { normal: [390], silk: [390] },
  "chiseled_polished_blackstone": { normal: [1288], silk: [1288] },
  "chiseled_quartz_block": { normal: [445], silk: [445] },
  "chiseled_red_sandstone": { normal: [534], silk: [534] },
  "chiseled_resin_bricks": { normal: [382], silk: [382] },
  "chiseled_sandstone": { normal: [199], silk: [199] },
  "chiseled_stone_bricks": { normal: [358], silk: [358] },
  "chiseled_tuff": { normal: [16], silk: [16] },
  "chiseled_tuff_bricks": { normal: [25], silk: [25] },
  "chorus_flower": { normal: [], silk: [] },
  "chorus_plant": { normal: [1202], silk: [1202] },
  "clay": { normal: [955], silk: [323, 955] },
  "closed_eyeblossom": { normal: [227], silk: [227] },
  "coal_block": { normal: [83], silk: [83] },
  "coal_ore": { normal: [834], silk: [64, 834] },
  "coarse_dirt": { normal: [29], silk: [29] },
  "cobbled_deepslate": { normal: [9], silk: [9] },
  "cobbled_deepslate_slab": { normal: [675], silk: [675] },
  "cobbled_deepslate_stairs": { normal: [658], silk: [658] },
  "cobbled_deepslate_wall": { normal: [438], silk: [438] },
  "cobblestone": { normal: [35], silk: [35] },
  "cobblestone_slab": { normal: [282], silk: [282] },
  "cobblestone_stairs": { normal: [318], silk: [318] },
  "cobblestone_wall": { normal: [420], silk: [420] },
  "cobweb": { normal: [881], silk: [201, 881] },
  "cocoa": { normal: [992], silk: [992] },
  "command_block": { normal: [], silk: [] },
  "comparator": { normal: [684], silk: [684] },
  "composter": { normal: [1257], silk: [1257] },
  "conduit": { normal: [643], silk: [643] },
  "copper_block": { normal: [91], silk: [91] },
  "copper_bulb": { normal: [1372], silk: [1372] },
  "copper_door": { normal: [748], silk: [748] },
  "copper_grate": { normal: [1364], silk: [1364] },
  "copper_ore": { normal: [843], silk: [68, 843] },
  "copper_trapdoor": { normal: [769], silk: [769] },
  "cornflower": { normal: [237], silk: [237] },
  "cracked_deepslate_bricks": { normal: [362], silk: [362] },
  "cracked_deepslate_tiles": { normal: [364], silk: [364] },
  "cracked_nether_bricks": { normal: [389], silk: [389] },
  "cracked_polished_blackstone_bricks": { normal: [1292], silk: [1292] },
  "cracked_stone_bricks": { normal: [357], silk: [357] },
  "crafter": { normal: [1030], silk: [1030] },
  "crafting_table": { normal: [314], silk: [314] },
  "creaking_heart": { normal: [376], silk: [312, 376] },
  "creeper_head": { normal: [1158], silk: [1158] },
  "creeper_wall_head": { normal: [1158], silk: [1158] },
  "crimson_button": { normal: [717], silk: [717] },
  "crimson_door": { normal: [746], silk: [746] },
  "crimson_fence": { normal: [335], silk: [335] },
  "crimson_fence_gate": { normal: [787], silk: [787] },
  "crimson_fungus": { normal: [245], silk: [245] },
  "crimson_hanging_sign": { normal: [939], silk: [939] },
  "crimson_hyphae": { normal: [180], silk: [180] },
  "crimson_nylium": { normal: [340], silk: [33, 340] },
  "crimson_planks": { normal: [46], silk: [46] },
  "crimson_pressure_plate": { normal: [733], silk: [733] },
  "crimson_roots": { normal: [247], silk: [247] },
  "crimson_sign": { normal: [927], silk: [927] },
  "crimson_slab": { normal: [275], silk: [275] },
  "crimson_stairs": { normal: [416], silk: [416] },
  "crimson_stem": { normal: [145], silk: [145] },
  "crimson_trapdoor": { normal: [767], silk: [767] },
  "crimson_wall_hanging_sign": { normal: [939], silk: [939] },
  "crimson_wall_sign": { normal: [927], silk: [927] },
  "crying_obsidian": { normal: [1280], silk: [1280] },
  "cut_copper": { normal: [102], silk: [102] },
  "cut_copper_slab": { normal: [110], silk: [110] },
  "cut_copper_stairs": { normal: [106], silk: [106] },
  "cut_red_sandstone": { normal: [535], silk: [535] },
  "cut_red_sandstone_slab": { normal: [289], silk: [289] },
  "cut_sandstone": { normal: [200], silk: [200] },
  "cut_sandstone_slab": { normal: [280], silk: [280] },
  "cyan_banner": { normal: [1194], silk: [1194] },
  "cyan_bed": { normal: [], silk: [] },
  "cyan_candle": { normal: [1304], silk: [1304] },
  "cyan_candle_cake": { normal: [1304], silk: [1304] },
  "cyan_carpet": { normal: [478], silk: [478] },
  "cyan_concrete": { normal: [587], silk: [587] },
  "cyan_concrete_powder": { normal: [603], silk: [603] },
  "cyan_glazed_terracotta": { normal: [571], silk: [571] },
  "cyan_shulker_box": { normal: [555], silk: [555] },
  "cyan_stained_glass": { normal: [], silk: [503] },
  "cyan_stained_glass_pane": { normal: [], silk: [519] },
  "cyan_terracotta": { normal: [459], silk: [459] },
  "cyan_wall_banner": { normal: [1194], silk: [1194] },
  "cyan_wool": { normal: [218], silk: [218] },
  "damaged_anvil": { normal: [444], silk: [444] },
  "dandelion": { normal: [225], silk: [225] },
  "dark_oak_button": { normal: [713], silk: [713] },
  "dark_oak_door": { normal: [742], silk: [742] },
  "dark_oak_fence": { normal: [331], silk: [331] },
  "dark_oak_fence_gate": { normal: [783], silk: [783] },
  "dark_oak_hanging_sign": { normal: [935], silk: [935] },
  "dark_oak_leaves": { normal: [], silk: [188] },
  "dark_oak_log": { normal: [141], silk: [141] },
  "dark_oak_planks": { normal: [42], silk: [42] },
  "dark_oak_pressure_plate": { normal: [729], silk: [729] },
  "dark_oak_sapling": { normal: [55], silk: [55] },
  "dark_oak_sign": { normal: [923], silk: [923] },
  "dark_oak_slab": { normal: [270], silk: [270] },
  "dark_oak_stairs": { normal: [411], silk: [411] },
  "dark_oak_trapdoor": { normal: [763], silk: [763] },
  "dark_oak_wall_hanging_sign": { normal: [935], silk: [935] },
  "dark_oak_wall_sign": { normal: [923], silk: [923] },
  "dark_oak_wood": { normal: [178], silk: [178] },
  "dark_prismarine": { normal: [528], silk: [528] },
  "dark_prismarine_slab": { normal: [293], silk: [293] },
  "dark_prismarine_stairs": { normal: [531], silk: [531] },
  "daylight_detector": { normal: [697], silk: [697] },
  "dead_brain_coral": { normal: [], silk: [627] },
  "dead_brain_coral_block": { normal: [613], silk: [613] },
  "dead_brain_coral_fan": { normal: [], silk: [638] },
  "dead_brain_coral_wall_fan": { normal: [], silk: [638] },
  "dead_bubble_coral": { normal: [], silk: [628] },
  "dead_bubble_coral_block": { normal: [614], silk: [614] },
  "dead_bubble_coral_fan": { normal: [], silk: [639] },
  "dead_bubble_coral_wall_fan": { normal: [], silk: [639] },
  "dead_bush": { normal: [879], silk: [879] },
  "dead_fire_coral": { normal: [], silk: [629] },
  "dead_fire_coral_block": { normal: [615], silk: [615] },
  "dead_fire_coral_fan": { normal: [], silk: [640] },
  "dead_fire_coral_wall_fan": { normal: [], silk: [640] },
  "dead_horn_coral": { normal: [], silk: [630] },
  "dead_horn_coral_block": { normal: [616], silk: [616] },
  "dead_horn_coral_fan": { normal: [], silk: [641] },
  "dead_horn_coral_wall_fan": { normal: [], silk: [641] },
  "dead_tube_coral": { normal: [], silk: [631] },
  "dead_tube_coral_block": { normal: [612], silk: [612] },
  "dead_tube_coral_fan": { normal: [], silk: [637] },
  "dead_tube_coral_wall_fan": { normal: [], silk: [637] },
  "decorated_pot": { normal: [301], silk: [301] },
  "deepslate": { normal: [9], silk: [8, 9] },
  "deepslate_brick_slab": { normal: [677], silk: [677] },
  "deepslate_brick_stairs": { normal: [660], silk: [660] },
  "deepslate_brick_wall": { normal: [440], silk: [440] },
  "deepslate_bricks": { normal: [361], silk: [361] },
  "deepslate_coal_ore": { normal: [834], silk: [65, 834] },
  "deepslate_copper_ore": { normal: [843], silk: [69, 843] },
  "deepslate_diamond_ore": { normal: [836], silk: [79, 836] },
  "deepslate_emerald_ore": { normal: [837], silk: [75, 837] },
  "deepslate_gold_ore": { normal: [845], silk: [71, 845] },
  "deepslate_iron_ore": { normal: [841], silk: [67, 841] },
  "deepslate_lapis_ore": { normal: [838], silk: [77, 838] },
  "deepslate_redstone_ore": { normal: [680], silk: [73, 680] },
  "deepslate_tile_slab": { normal: [678], silk: [678] },
  "deepslate_tile_stairs": { normal: [661], silk: [661] },
  "deepslate_tile_wall": { normal: [441], silk: [441] },
  "deepslate_tiles": { normal: [363], silk: [363] },
  "detector_rail": { normal: [790], silk: [790] },
  "diamond_block": { normal: [93], silk: [93] },
  "diamond_ore": { normal: [836], silk: [78, 836] },
  "diorite": { normal: [4], silk: [4] },
  "diorite_slab": { normal: [674], silk: [674] },
  "diorite_stairs": { normal: [657], silk: [657] },
  "diorite_wall": { normal: [434], silk: [434] },
  "dirt": { normal: [28], silk: [28] },
  "dirt_path": { normal: [28], silk: [28] },
  "dispenser": { normal: [691], silk: [691] },
  "dragon_egg": { normal: [401], silk: [401] },
  "dragon_head": { normal: [1159], silk: [1159] },
  "dragon_wall_head": { normal: [1159], silk: [1159] },
  "dried_kelp_block": { normal: [956], silk: [956] },
  "dripstone_block": { normal: [26], silk: [26] },
  "dropper": { normal: [692], silk: [692] },
  "emerald_block": { normal: [404], silk: [404] },
  "emerald_ore": { normal: [837], silk: [74, 837] },
  "enchanting_table": { normal: [397], silk: [397] },
  "end_gateway": { normal: [], silk: [] },
  "end_portal": { normal: [], silk: [] },
  "end_portal_frame": { normal: [], silk: [] },
  "end_rod": { normal: [305], silk: [305] },
  "end_stone": { normal: [399], silk: [399] },
  "end_stone_brick_slab": { normal: [667], silk: [667] },
  "end_stone_brick_stairs": { normal: [649], silk: [649] },
  "end_stone_brick_wall": { normal: [433], silk: [433] },
  "end_stone_bricks": { normal: [400], silk: [400] },
  "ender_chest": { normal: [303], silk: [303, 403] },
  "exposed_chiseled_copper": { normal: [99], silk: [99] },
  "exposed_copper": { normal: [95], silk: [95] },
  "exposed_copper_bulb": { normal: [1373], silk: [1373] },
  "exposed_copper_door": { normal: [749], silk: [749] },
  "exposed_copper_grate": { normal: [1365], silk: [1365] },
  "exposed_copper_trapdoor": { normal: [770], silk: [770] },
  "exposed_cut_copper": { normal: [103], silk: [103] },
  "exposed_cut_copper_slab": { normal: [111], silk: [111] },
  "exposed_cut_copper_stairs": { normal: [107], silk: [107] },
  "farmland": { normal: [28], silk: [28] },
  "fern": { normal: [], silk: [] },
  "fire": { normal: [], silk: [] },
  "fire_coral": { normal: [], silk: [625] },
  "fire_coral_block": { normal: [615], silk: [615, 620] },
  "fire_coral_fan": { normal: [], silk: [635] },
  "fire_coral_wall_fan": { normal: [], silk: [635] },
  "fletching_table": { normal: [1262], silk: [1262] },
  "flower_pot": { normal: [1147], silk: [1147] },
  "flowering_azalea": { normal: [205], silk: [205] },
  "flowering_azalea_leaves": { normal: [], silk: [192] },
  "frogspawn": { normal: [], silk: [] },
  "frosted_ice": { normal: [], silk: [] },
  "furnace": { normal: [316], silk: [316] },
  "gilded_blackstone": { normal: [1284], silk: [1284] },
  "glass": { normal: [], silk: [195] },
  "glass_pane": { normal: [], silk: [372] },
  "glow_lichen": { normal: [], silk: [] },
  "glowstone": { normal: [983], silk: [347, 983] },
  "gold_block": { normal: [92], silk: [92] },
  "gold_ore": { normal: [845], silk: [70, 845] },
  "granite": { normal: [2], silk: [2] },
  "granite_slab": { normal: [670], silk: [670] },
  "granite_stairs": { normal: [653], silk: [653] },
  "granite_wall": { normal: [426], silk: [426] },
  "grass_block": { normal: [28], silk: [27, 28] },
  "gravel": { normal: [63], silk: [63] },
  "gray_banner": { normal: [1192], silk: [1192] },
  "gray_bed": { normal: [], silk: [] },
  "gray_candle": { normal: [1302], silk: [1302] },
  "gray_candle_cake": { normal: [1302], silk: [1302] },
  "gray_carpet": { normal: [476], silk: [476] },
  "gray_concrete": { normal: [585], silk: [585] },
  "gray_concrete_powder": { normal: [601], silk: [601] },
  "gray_glazed_terracotta": { normal: [569], silk: [569] },
  "gray_shulker_box": { normal: [553], silk: [553] },
  "gray_stained_glass": { normal: [], silk: [501] },
  "gray_stained_glass_pane": { normal: [], silk: [517] },
  "gray_terracotta": { normal: [457], silk: [457] },
  "gray_wall_banner": { normal: [1192], silk: [1192] },
  "gray_wool": { normal: [216], silk: [216] },
  "green_banner": { normal: [1198], silk: [1198] },
  "green_bed": { normal: [], silk: [] },
  "green_candle": { normal: [1308], silk: [1308] },
  "green_candle_cake": { normal: [1308], silk: [1308] },
  "green_carpet": { normal: [482], silk: [482] },
  "green_concrete": { normal: [591], silk: [591] },
  "green_concrete_powder": { normal: [607], silk: [607] },
  "green_glazed_terracotta": { normal: [575], silk: [575] },
  "green_shulker_box": { normal: [559], silk: [559] },
  "green_stained_glass": { normal: [], silk: [507] },
  "green_stained_glass_pane": { normal: [], silk: [523] },
  "green_terracotta": { normal: [463], silk: [463] },
  "green_wall_banner": { normal: [1198], silk: [1198] },
  "green_wool": { normal: [222], silk: [222] },
  "grindstone": { normal: [1263], silk: [1263] },
  "hanging_roots": { normal: [], silk: [] },
  "hay_block": { normal: [468], silk: [468] },
  "heavy_core": { normal: [87], silk: [87] },
  "heavy_weighted_pressure_plate": { normal: [722], silk: [722] },
  "honey_block": { normal: [688], silk: [688] },
  "honeycomb_block": { normal: [1278], silk: [1278] },
  "hopper": { normal: [690], silk: [690] },
  "horn_coral": { normal: [], silk: [626] },
  "horn_coral_block": { normal: [616], silk: [616, 621] },
  "horn_coral_fan": { normal: [], silk: [636] },
  "horn_coral_wall_fan": { normal: [], silk: [636] },
  "ice": { normal: [], silk: [320] },
  "infested_chiseled_stone_bricks": { normal: [], silk: [358] },
  "infested_cobblestone": { normal: [], silk: [35] },
  "infested_cracked_stone_bricks": { normal: [], silk: [357] },
  "infested_deepslate": { normal: [], silk: [8] },
  "infested_mossy_stone_bricks": { normal: [], silk: [356] },
  "infested_stone": { normal: [], silk: [1] },
  "infested_stone_bricks": { normal: [], silk: [355] },
  "iron_bars": { normal: [370], silk: [370] },
  "iron_block": { normal: [90], silk: [90] },
  "iron_door": { normal: [735], silk: [735] },
  "iron_ore": { normal: [841], silk: [66, 841] },
  "iron_trapdoor": { normal: [756], silk: [756] },
  "jack_o_lantern": { normal: [339], silk: [339] },
  "jigsaw": { normal: [], silk: [] },
  "jukebox": { normal: [324], silk: [324] },
  "jungle_button": { normal: [710], silk: [710] },
  "jungle_door": { normal: [739], silk: [739] },
  "jungle_fence": { normal: [328], silk: [328] },
  "jungle_fence_gate": { normal: [780], silk: [780] },
  "jungle_hanging_sign": { normal: [932], silk: [932] },
  "jungle_leaves": { normal: [], silk: [185] },
  "jungle_log": { normal: [137], silk: [137] },
  "jungle_planks": { normal: [39], silk: [39] },
  "jungle_pressure_plate": { normal: [726], silk: [726] },
  "jungle_sapling": { normal: [52], silk: [52] },
  "jungle_sign": { normal: [920], silk: [920] },
  "jungle_slab": { normal: [267], silk: [267] },
  "jungle_stairs": { normal: [408], silk: [408] },
  "jungle_trapdoor": { normal: [760], silk: [760] },
  "jungle_wall_hanging_sign": { normal: [932], silk: [932] },
  "jungle_wall_sign": { normal: [920], silk: [920] },
  "jungle_wood": { normal: [174], silk: [174] },
  "kelp": { normal: [253], silk: [253] },
  "kelp_plant": { normal: [253], silk: [253] },
  "ladder": { normal: [317], silk: [317] },
  "lantern": { normal: [1267], silk: [1267] },
  "lapis_block": { normal: [197], silk: [197] },
  "lapis_ore": { normal: [838], silk: [76, 838] },
  "large_amethyst_bud": { normal: [], silk: [1313] },
  "large_fern": { normal: [], silk: [] },
  "lava": { normal: [], silk: [] },
  "lava_cauldron": { normal: [1054], silk: [1054] },
  "lectern": { normal: [693], silk: [693] },
  "lever": { normal: [695], silk: [695] },
  "light": { normal: [], silk: [] },
  "light_blue_banner": { normal: [1188], silk: [1188] },
  "light_blue_bed": { normal: [], silk: [] },
  "light_blue_candle": { normal: [1298], silk: [1298] },
  "light_blue_candle_cake": { normal: [1298], silk: [1298] },
  "light_blue_carpet": { normal: [472], silk: [472] },
  "light_blue_concrete": { normal: [581], silk: [581] },
  "light_blue_concrete_powder": { normal: [597], silk: [597] },
  "light_blue_glazed_terracotta": { normal: [565], silk: [565] },
  "light_blue_shulker_box": { normal: [549], silk: [549] },
  "light_blue_stained_glass": { normal: [], silk: [497] },
  "light_blue_stained_glass_pane": { normal: [], silk: [513] },
  "light_blue_terracotta": { normal: [453], silk: [453] },
  "light_blue_wall_banner": { normal: [1188], silk: [1188] },
  "light_blue_wool": { normal: [212], silk: [212] },
  "light_gray_banner": { normal: [1193], silk: [1193] },
  "light_gray_bed": { normal: [], silk: [] },
  "light_gray_candle": { normal: [1303], silk: [1303] },
  "light_gray_candle_cake": { normal: [1303], silk: [1303] },
  "light_gray_carpet": { normal: [477], silk: [477] },
  "light_gray_concrete": { normal: [586], silk: [586] },
  "light_gray_concrete_powder": { normal: [602], silk: [602] },
  "light_gray_glazed_terracotta": { normal: [570], silk: [570] },
  "light_gray_shulker_box": { normal: [554], silk: [554] },
  "light_gray_stained_glass": { normal: [], silk: [502] },
  "light_gray_stained_glass_pane": { normal: [], silk: [518] },
  "light_gray_terracotta": { normal: [458], silk: [458] },
  "light_gray_wall_banner": { normal: [1193], silk: [1193] },
  "light_gray_wool": { normal: [217], silk: [217] },
  "light_weighted_pressure_plate": { normal: [721], silk: [721] },
  "lightning_rod": { normal: [696], silk: [696] },
  "lilac": { normal: [489], silk: [489] },
  "lily_of_the_valley": { normal: [238], silk: [238] },
  "lily_pad": { normal: [387], silk: [387] },
  "lime_banner": { normal: [1190], silk: [1190] },
  "lime_bed": { normal: [], silk: [] },
  "lime_candle": { normal: [1300], silk: [1300] },
  "lime_candle_cake": { normal: [1300], silk: [1300] },
  "lime_carpet": { normal: [474], silk: [474] },
  "lime_concrete": { normal: [583], silk: [583] },
  "lime_concrete_powder": { normal: [599], silk: [599] },
  "lime_glazed_terracotta": { normal: [567], silk: [567] },
  "lime_shulker_box": { normal: [551], silk: [551] },
  "lime_stained_glass": { normal: [], silk: [499] },
  "lime_stained_glass_pane": { normal: [], silk: [515] },
  "lime_terracotta": { normal: [455], silk: [455] },
  "lime_wall_banner": { normal: [1190], silk: [1190] },
  "lime_wool": { normal: [214], silk: [214] },
  "lodestone": { normal: [1279], silk: [1279] },
  "loom": { normal: [1245], silk: [1245] },
  "magenta_banner": { normal: [1187], silk: [1187] },
  "magenta_bed": { normal: [], silk: [] },
  "magenta_candle": { normal: [1297], silk: [1297] },
  "magenta_candle_cake": { normal: [1297], silk: [1297] },
  "magenta_carpet": { normal: [471], silk: [471] },
  "magenta_concrete": { normal: [580], silk: [580] },
  "magenta_concrete_powder": { normal: [596], silk: [596] },
  "magenta_glazed_terracotta": { normal: [564], silk: [564] },
  "magenta_shulker_box": { normal: [548], silk: [548] },
  "magenta_stained_glass": { normal: [], silk: [496] },
  "magenta_stained_glass_pane": { normal: [], silk: [512] },
  "magenta_terracotta": { normal: [452], silk: [452] },
  "magenta_wall_banner": { normal: [1187], silk: [1187] },
  "magenta_wool": { normal: [211], silk: [211] },
  "magma_block": { normal: [539], silk: [539] },
  "mangrove_button": { normal: [715], silk: [715] },
  "mangrove_door": { normal: [744], silk: [744] },
  "mangrove_fence": { normal: [333], silk: [333] },
  "mangrove_fence_gate": { normal: [785], silk: [785] },
  "mangrove_hanging_sign": { normal: [937], silk: [937] },
  "mangrove_leaves": { normal: [], silk: [190] },
  "mangrove_log": { normal: [142], silk: [142] },
  "mangrove_planks": { normal: [44], silk: [44] },
  "mangrove_pressure_plate": { normal: [731], silk: [731] },
  "mangrove_propagule": { normal: [], silk: [] },
  "mangrove_roots": { normal: [143], silk: [143] },
  "mangrove_sign": { normal: [925], silk: [925] },
  "mangrove_slab": { normal: [272], silk: [272] },
  "mangrove_stairs": { normal: [413], silk: [413] },
  "mangrove_trapdoor": { normal: [765], silk: [765] },
  "mangrove_wall_hanging_sign": { normal: [937], silk: [937] },
  "mangrove_wall_sign": { normal: [925], silk: [925] },
  "mangrove_wood": { normal: [179], silk: [179] },
  "medium_amethyst_bud": { normal: [], silk: [1312] },
  "melon": { normal: [1033], silk: [373, 1033] },
  "melon_stem": { normal: [1036], silk: [1036] },
  "moss_block": { normal: [256], silk: [256] },
  "moss_carpet": { normal: [255], silk: [255] },
  "mossy_cobblestone": { normal: [302], silk: [302] },
  "mossy_cobblestone_slab": { normal: [666], silk: [666] },
  "mossy_cobblestone_stairs": { normal: [648], silk: [648] },
  "mossy_cobblestone_wall": { normal: [421], silk: [421] },
  "mossy_stone_brick_slab": { normal: [664], silk: [664] },
  "mossy_stone_brick_stairs": { normal: [646], silk: [646] },
  "mossy_stone_brick_wall": { normal: [425], silk: [425] },
  "mossy_stone_bricks": { normal: [356], silk: [356] },
  "moving_piston": { normal: [], silk: [] },
  "mud": { normal: [32], silk: [32] },
  "mud_brick_slab": { normal: [285], silk: [285] },
  "mud_brick_stairs": { normal: [385], silk: [385] },
  "mud_brick_wall": { normal: [428], silk: [428] },
  "mud_bricks": { normal: [360], silk: [360] },
  "muddy_mangrove_roots": { normal: [144], silk: [144] },
  "mushroom_stem": { normal: [], silk: [369] },
  "mycelium": { normal: [28], silk: [28, 386] },
  "nether_brick_fence": { normal: [391], silk: [391] },
  "nether_brick_slab": { normal: [286], silk: [286] },
  "nether_brick_stairs": { normal: [392], silk: [392] },
  "nether_brick_wall": { normal: [429], silk: [429] },
  "nether_bricks": { normal: [388], silk: [388] },
  "nether_gold_ore": { normal: [1045], silk: [80, 1045] },
  "nether_portal": { normal: [], silk: [] },
  "nether_quartz_ore": { normal: [839], silk: [81, 839] },
  "nether_sprouts": { normal: [], silk: [] },
  "nether_wart": { normal: [1046], silk: [1046] },
  "nether_wart_block": { normal: [540], silk: [540] },
  "netherite_block": { normal: [94], silk: [94] },
  "netherrack": { normal: [340], silk: [340] },
  "note_block": { normal: [704], silk: [704] },
  "oak_button": { normal: [707], silk: [707] },
  "oak_door": { normal: [736], silk: [736] },
  "oak_fence": { normal: [325], silk: [325] },
  "oak_fence_gate": { normal: [777], silk: [777] },
  "oak_hanging_sign": { normal: [929], silk: [929] },
  "oak_leaves": { normal: [], silk: [182] },
  "oak_log": { normal: [134], silk: [134] },
  "oak_planks": { normal: [36], silk: [36] },
  "oak_pressure_plate": { normal: [723], silk: [723] },
  "oak_sapling": { normal: [49], silk: [49] },
  "oak_sign": { normal: [917], silk: [917] },
  "oak_slab": { normal: [264], silk: [264] },
  "oak_stairs": { normal: [405], silk: [405] },
  "oak_trapdoor": { normal: [757], silk: [757] },
  "oak_wall_hanging_sign": { normal: [929], silk: [929] },
  "oak_wall_sign": { normal: [917], silk: [917] },
  "oak_wood": { normal: [171], silk: [171] },
  "observer": { normal: [689], silk: [689] },
  "obsidian": { normal: [303], silk: [303] },
  "ochre_froglight": { normal: [1316], silk: [1316] },
  "open_eyeblossom": { normal: [226], silk: [226] },
  "orange_banner": { normal: [1186], silk: [1186] },
  "orange_bed": { normal: [], silk: [] },
  "orange_candle": { normal: [1296], silk: [1296] },
  "orange_candle_cake": { normal: [1296], silk: [1296] },
  "orange_carpet": { normal: [470], silk: [470] },
  "orange_concrete": { normal: [579], silk: [579] },
  "orange_concrete_powder": { normal: [595], silk: [595] },
  "orange_glazed_terracotta": { normal: [563], silk: [563] },
  "orange_shulker_box": { normal: [547], silk: [547] },
  "orange_stained_glass": { normal: [], silk: [495] },
  "orange_stained_glass_pane": { normal: [], silk: [511] },
  "orange_terracotta": { normal: [451], silk: [451] },
  "orange_tulip": { normal: [233], silk: [233] },
  "orange_wall_banner": { normal: [1186], silk: [1186] },
  "orange_wool": { normal: [210], silk: [210] },
  "oxeye_daisy": { normal: [236], silk: [236] },
  "oxidized_chiseled_copper": { normal: [101], silk: [101] },
  "oxidized_copper": { normal: [97], silk: [97] },
  "oxidized_copper_bulb": { normal: [1375], silk: [1375] },
  "oxidized_copper_door": { normal: [751], silk: [751] },
  "oxidized_copper_grate": { normal: [1367], silk: [1367] },
  "oxidized_copper_trapdoor": { normal: [772], silk: [772] },
  "oxidized_cut_copper": { normal: [105], silk: [105] },
  "oxidized_cut_copper_slab": { normal: [113], silk: [113] },
  "oxidized_cut_copper_stairs": { normal: [109], silk: [109] },
  "packed_ice": { normal: [], silk: [486] },
  "packed_mud": { normal: [359], silk: [359] },
  "pale_hanging_moss": { normal: [], silk: [258] },
  "pale_moss_block": { normal: [259], silk: [259] },
  "pale_moss_carpet": { normal: [257], silk: [257] },
  "pale_oak_button": { normal: [714], silk: [714] },
  "pale_oak_door": { normal: [743], silk: [743] },
  "pale_oak_fence": { normal: [332], silk: [332] },
  "pale_oak_fence_gate": { normal: [784], silk: [784] },
  "pale_oak_hanging_sign": { normal: [936], silk: [936] },
  "pale_oak_leaves": { normal: [], silk: [189] },
  "pale_oak_log": { normal: [140], silk: [140] },
  "pale_oak_planks": { normal: [43], silk: [43] },
  "pale_oak_pressure_plate": { normal: [730], silk: [730] },
  "pale_oak_sapling": { normal: [56], silk: [56] },
  "pale_oak_sign": { normal: [924], silk: [924] },
  "pale_oak_slab": { normal: [271], silk: [271] },
  "pale_oak_stairs": { normal: [412], silk: [412] },
  "pale_oak_trapdoor": { normal: [764], silk: [764] },
  "pale_oak_wall_hanging_sign": { normal: [936], silk: [936] },
  "pale_oak_wall_sign": { normal: [924], silk: [924] },
  "pale_oak_wood": { normal: [177], silk: [177] },
  "pearlescent_froglight": { normal: [1318], silk: [1318] },
  "peony": { normal: [491], silk: [491] },
  "petrified_oak_slab": { normal: [281], silk: [281] },
  "piglin_head": { normal: [1160], silk: [1160] },
  "piglin_wall_head": { normal: [1160], silk: [1160] },
  "pink_banner": { normal: [1191], silk: [1191] },
  "pink_bed": { normal: [], silk: [] },
  "pink_candle": { normal: [1301], silk: [1301] },
  "pink_candle_cake": { normal: [1301], silk: [1301] },
  "pink_carpet": { normal: [475], silk: [475] },
  "pink_concrete": { normal: [584], silk: [584] },
  "pink_concrete_powder": { normal: [600], silk: [600] },
  "pink_glazed_terracotta": { normal: [568], silk: [568] },
  "pink_petals": { normal: [254], silk: [254] },
  "pink_shulker_box": { normal: [552], silk: [552] },
  "pink_stained_glass": { normal: [], silk: [500] },
  "pink_stained_glass_pane": { normal: [], silk: [516] },
  "pink_terracotta": { normal: [456], silk: [456] },
  "pink_tulip": { normal: [235], silk: [235] },
  "pink_wall_banner": { normal: [1191], silk: [1191] },
  "pink_wool": { normal: [215], silk: [215] },
  "piston": { normal: [685], silk: [685] },
  "piston_head": { normal: [], silk: [] },
  "pitcher_crop": { normal: [1205], silk: [1205] },
  "pitcher_plant": { normal: [241], silk: [241] },
  "player_head": { normal: [1156], silk: [1156] },
  "player_wall_head": { normal: [1156], silk: [1156] },
  "podzol": { normal: [28], silk: [28, 30] },
  "pointed_dripstone": { normal: [1315], silk: [1315] },
  "polished_andesite": { normal: [7], silk: [7] },
  "polished_andesite_slab": { normal: [673], silk: [673] },
  "polished_andesite_stairs": { normal: [656], silk: [656] },
  "polished_basalt": { normal: [344], silk: [344] },
  "polished_blackstone": { normal: [1285], silk: [1285] },
  "polished_blackstone_brick_slab": { normal: [1290], silk: [1290] },
  "polished_blackstone_brick_stairs": { normal: [1291], silk: [1291] },
  "polished_blackstone_brick_wall": { normal: [437], silk: [437] },
  "polished_blackstone_bricks": { normal: [1289], silk: [1289] },
  "polished_blackstone_button": { normal: [706], silk: [706] },
  "polished_blackstone_pressure_plate": { normal: [720], silk: [720] },
  "polished_blackstone_slab": { normal: [1286], silk: [1286] },
  "polished_blackstone_stairs": { normal: [1287], silk: [1287] },
  "polished_blackstone_wall": { normal: [436], silk: [436] },
  "polished_deepslate": { normal: [10], silk: [10] },
  "polished_deepslate_slab": { normal: [676], silk: [676] },
  "polished_deepslate_stairs": { normal: [659], silk: [659] },
  "polished_deepslate_wall": { normal: [439], silk: [439] },
  "polished_diorite": { normal: [5], silk: [5] },
  "polished_diorite_slab": { normal: [665], silk: [665] },
  "polished_diorite_stairs": { normal: [647], silk: [647] },
  "polished_granite": { normal: [3], silk: [3] },
  "polished_granite_slab": { normal: [662], silk: [662] },
  "polished_granite_stairs": { normal: [644], silk: [644] },
  "polished_tuff": { normal: [17], silk: [17] },
  "polished_tuff_slab": { normal: [18], silk: [18] },
  "polished_tuff_stairs": { normal: [19], silk: [19] },
  "polished_tuff_wall": { normal: [20], silk: [20] },
  "poppy": { normal: [228], silk: [228] },
  "potatoes": { normal: [1149], silk: [1149] },
  "potted_acacia_sapling": { normal: [53, 1147], silk: [53, 1147] },
  "potted_allium": { normal: [230, 1147], silk: [230, 1147] },
  "potted_azalea_bush": { normal: [204, 1147], silk: [204, 1147] },
  "potted_azure_bluet": { normal: [231, 1147], silk: [231, 1147] },
  "potted_bamboo": { normal: [263, 1147], silk: [263, 1147] },
  "potted_birch_sapling": { normal: [51, 1147], silk: [51, 1147] },
  "potted_blue_orchid": { normal: [229, 1147], silk: [229, 1147] },
  "potted_brown_mushroom": { normal: [243, 1147], silk: [243, 1147] },
  "potted_cactus": { normal: [322, 1147], silk: [322, 1147] },
  "potted_cherry_sapling": { normal: [54, 1147], silk: [54, 1147] },
  "potted_closed_eyeblossom": { normal: [227, 1147], silk: [227, 1147] },
  "potted_cornflower": { normal: [237, 1147], silk: [237, 1147] },
  "potted_crimson_fungus": { normal: [245, 1147], silk: [245, 1147] },
  "potted_crimson_roots": { normal: [247, 1147], silk: [247, 1147] },
  "potted_dandelion": { normal: [225, 1147], silk: [225, 1147] },
  "potted_dark_oak_sapling": { normal: [55, 1147], silk: [55, 1147] },
  "potted_dead_bush": { normal: [206, 1147], silk: [206, 1147] },
  "potted_fern": { normal: [203, 1147], silk: [203, 1147] },
  "potted_flowering_azalea_bush": { normal: [205, 1147], silk: [205, 1147] },
  "potted_jungle_sapling": { normal: [52, 1147], silk: [52, 1147] },
  "potted_lily_of_the_valley": { normal: [238, 1147], silk: [238, 1147] },
  "potted_mangrove_propagule": { normal: [57, 1147], silk: [57, 1147] },
  "potted_oak_sapling": { normal: [49, 1147], silk: [49, 1147] },
  "potted_open_eyeblossom": { normal: [226, 1147], silk: [226, 1147] },
  "potted_orange_tulip": { normal: [233, 1147], silk: [233, 1147] },
  "potted_oxeye_daisy": { normal: [236, 1147], silk: [236, 1147] },
  "potted_pale_oak_sapling": { normal: [56, 1147], silk: [56, 1147] },
  "potted_pink_tulip": { normal: [235, 1147], silk: [235, 1147] },
  "potted_poppy": { normal: [228, 1147], silk: [228, 1147] },
  "potted_red_mushroom": { normal: [244, 1147], silk: [244, 1147] },
  "potted_red_tulip": { normal: [232, 1147], silk: [232, 1147] },
  "potted_spruce_sapling": { normal: [50, 1147], silk: [50, 1147] },
  "potted_torchflower": { normal: [240, 1147], silk: [240, 1147] },
  "potted_warped_fungus": { normal: [246, 1147], silk: [246, 1147] },
  "potted_warped_roots": { normal: [248, 1147], silk: [248, 1147] },
  "potted_white_tulip": { normal: [234, 1147], silk: [234, 1147] },
  "potted_wither_rose": { normal: [239, 1147], silk: [239, 1147] },
  "powder_snow": { normal: [], silk: [] },
  "powder_snow_cauldron": { normal: [1054], silk: [1054] },
  "powered_rail": { normal: [789], silk: [789] },
  "prismarine": { normal: [526], silk: [526] },
  "prismarine_brick_slab": { normal: [292], silk: [292] },
  "prismarine_brick_stairs": { normal: [530], silk: [530] },
  "prismarine_bricks": { normal: [527], silk: [527] },
  "prismarine_slab": { normal: [291], silk: [291] },
  "prismarine_stairs": { normal: [529], silk: [529] },
  "prismarine_wall": { normal: [423], silk: [423] },
  "pumpkin": { normal: [337], silk: [337] },
  "pumpkin_stem": { normal: [1035], silk: [1035] },
  "purple_banner": { normal: [1195], silk: [1195] },
  "purple_bed": { normal: [], silk: [] },
  "purple_candle": { normal: [1305], silk: [1305] },
  "purple_candle_cake": { normal: [1305], silk: [1305] },
  "purple_carpet": { normal: [479], silk: [479] },
  "purple_concrete": { normal: [588], silk: [588] },
  "purple_concrete_powder": { normal: [604], silk: [604] },
  "purple_glazed_terracotta": { normal: [572], silk: [572] },
  "purple_shulker_box": { normal: [556], silk: [556] },
  "purple_stained_glass": { normal: [], silk: [504] },
  "purple_stained_glass_pane": { normal: [], silk: [520] },
  "purple_terracotta": { normal: [460], silk: [460] },
  "purple_wall_banner": { normal: [1195], silk: [1195] },
  "purple_wool": { normal: [219], silk: [219] },
  "purpur_block": { normal: [308], silk: [308] },
  "purpur_pillar": { normal: [309], silk: [309] },
  "purpur_slab": { normal: [290], silk: [290] },
  "purpur_stairs": { normal: [310], silk: [310] },
  "quartz_block": { normal: [446], silk: [446] },
  "quartz_bricks": { normal: [447], silk: [447] },
  "quartz_pillar": { normal: [448], silk: [448] },
  "quartz_slab": { normal: [287], silk: [287] },
  "quartz_stairs": { normal: [449], silk: [449] },
  "rail": { normal: [791], silk: [791] },
  "raw_copper_block": { normal: [85], silk: [85] },
  "raw_gold_block": { normal: [86], silk: [86] },
  "raw_iron_block": { normal: [84], silk: [84] },
  "red_banner": { normal: [1199], silk: [1199] },
  "red_bed": { normal: [], silk: [] },
  "red_candle": { normal: [1309], silk: [1309] },
  "red_candle_cake": { normal: [1309], silk: [1309] },
  "red_carpet": { normal: [483], silk: [483] },
  "red_concrete": { normal: [592], silk: [592] },
  "red_concrete_powder": { normal: [608], silk: [608] },
  "red_glazed_terracotta": { normal: [576], silk: [576] },
  "red_mushroom": { normal: [244], silk: [244] },
  "red_mushroom_block": { normal: [244], silk: [244, 368] },
  "red_nether_brick_slab": { normal: [672], silk: [672] },
  "red_nether_brick_stairs": { normal: [655], silk: [655] },
  "red_nether_brick_wall": { normal: [431], silk: [431] },
  "red_nether_bricks": { normal: [542], silk: [542] },
  "red_sand": { normal: [62], silk: [62] },
  "red_sandstone": { normal: [533], silk: [533] },
  "red_sandstone_slab": { normal: [288], silk: [288] },
  "red_sandstone_stairs": { normal: [536], silk: [536] },
  "red_sandstone_wall": { normal: [424], silk: [424] },
  "red_shulker_box": { normal: [560], silk: [560] },
  "red_stained_glass": { normal: [], silk: [508] },
  "red_stained_glass_pane": { normal: [], silk: [524] },
  "red_terracotta": { normal: [464], silk: [464] },
  "red_tulip": { normal: [232], silk: [232] },
  "red_wall_banner": { normal: [1199], silk: [1199] },
  "red_wool": { normal: [223], silk: [223] },
  "redstone_block": { normal: [682], silk: [682] },
  "redstone_lamp": { normal: [703], silk: [703] },
  "redstone_ore": { normal: [680], silk: [72, 680] },
  "redstone_torch": { normal: [681], silk: [681] },
  "redstone_wall_torch": { normal: [681], silk: [681] },
  "redstone_wire": { normal: [680], silk: [680] },
  "reinforced_deepslate": { normal: [], silk: [] },
  "repeater": { normal: [683], silk: [683] },
  "repeating_command_block": { normal: [], silk: [] },
  "resin_block": { normal: [377], silk: [377] },
  "resin_brick_slab": { normal: [380], silk: [380] },
  "resin_brick_stairs": { normal: [379], silk: [379] },
  "resin_brick_wall": { normal: [381], silk: [381] },
  "resin_bricks": { normal: [378], silk: [378] },
  "resin_clump": { normal: [376], silk: [376] },
  "respawn_anchor": { normal: [1293], silk: [1293] },
  "rooted_dirt": { normal: [31], silk: [31] },
  "rose_bush": { normal: [490], silk: [490] },
  "sand": { normal: [59], silk: [59] },
  "sandstone": { normal: [198], silk: [198] },
  "sandstone_slab": { normal: [279], silk: [279] },
  "sandstone_stairs": { normal: [402], silk: [402] },
  "sandstone_wall": { normal: [432], silk: [432] },
  "scaffolding": { normal: [679], silk: [679] },
  "sculk": { normal: [], silk: [393] },
  "sculk_catalyst": { normal: [], silk: [395] },
  "sculk_sensor": { normal: [], silk: [698] },
  "sculk_shrieker": { normal: [], silk: [396] },
  "sculk_vein": { normal: [], silk: [394] },
  "sea_lantern": { normal: [1169], silk: [532, 1169] },
  "sea_pickle": { normal: [208], silk: [208] },
  "seagrass": { normal: [], silk: [] },
  "short_grass": { normal: [], silk: [] },
  "shroomlight": { normal: [1273], silk: [1273] },
  "shulker_box": { normal: [545], silk: [545] },
  "skeleton_skull": { normal: [1154], silk: [1154] },
  "skeleton_wall_skull": { normal: [1154], silk: [1154] },
  "slime_block": { normal: [687], silk: [687] },
  "small_amethyst_bud": { normal: [], silk: [1311] },
  "small_dripleaf": { normal: [], silk: [] },
  "smithing_table": { normal: [1264], silk: [1264] },
  "smoker": { normal: [1259], silk: [1259] },
  "smooth_basalt": { normal: [345], silk: [345] },
  "smooth_quartz": { normal: [294], silk: [294] },
  "smooth_quartz_slab": { normal: [669], silk: [669] },
  "smooth_quartz_stairs": { normal: [652], silk: [652] },
  "smooth_red_sandstone": { normal: [295], silk: [295] },
  "smooth_red_sandstone_slab": { normal: [663], silk: [663] },
  "smooth_red_sandstone_stairs": { normal: [645], silk: [645] },
  "smooth_sandstone": { normal: [296], silk: [296] },
  "smooth_sandstone_slab": { normal: [668], silk: [668] },
  "smooth_sandstone_stairs": { normal: [651], silk: [651] },
  "smooth_stone": { normal: [297], silk: [297] },
  "smooth_stone_slab": { normal: [278], silk: [278] },
  "sniffer_egg": { normal: [611], silk: [611] },
  "snow": { normal: [], silk: [] },
  "snow_block": { normal: [945], silk: [321, 945] },
  "soul_campfire": { normal: [342], silk: [342, 1272] },
  "soul_fire": { normal: [], silk: [] },
  "soul_lantern": { normal: [1268], silk: [1268] },
  "soul_sand": { normal: [341], silk: [341] },
  "soul_soil": { normal: [342], silk: [342] },
  "soul_torch": { normal: [346], silk: [346] },
  "soul_wall_torch": { normal: [346], silk: [346] },
  "spawner": { normal: [], silk: [] },
  "sponge": { normal: [193], silk: [193] },
  "spore_blossom": { normal: [242], silk: [242] },
  "spruce_button": { normal: [708], silk: [708] },
  "spruce_door": { normal: [737], silk: [737] },
  "spruce_fence": { normal: [326], silk: [326] },
  "spruce_fence_gate": { normal: [778], silk: [778] },
  "spruce_hanging_sign": { normal: [930], silk: [930] },
  "spruce_leaves": { normal: [], silk: [183] },
  "spruce_log": { normal: [135], silk: [135] },
  "spruce_planks": { normal: [37], silk: [37] },
  "spruce_pressure_plate": { normal: [724], silk: [724] },
  "spruce_sapling": { normal: [50], silk: [50] },
  "spruce_sign": { normal: [918], silk: [918] },
  "spruce_slab": { normal: [265], silk: [265] },
  "spruce_stairs": { normal: [406], silk: [406] },
  "spruce_trapdoor": { normal: [758], silk: [758] },
  "spruce_wall_hanging_sign": { normal: [930], silk: [930] },
  "spruce_wall_sign": { normal: [918], silk: [918] },
  "spruce_wood": { normal: [172], silk: [172] },
  "sticky_piston": { normal: [686], silk: [686] },
  "stone": { normal: [35], silk: [1, 35] },
  "stone_brick_slab": { normal: [284], silk: [284] },
  "stone_brick_stairs": { normal: [384], silk: [384] },
  "stone_brick_wall": { normal: [427], silk: [427] },
  "stone_bricks": { normal: [355], silk: [355] },
  "stone_button": { normal: [705], silk: [705] },
  "stone_pressure_plate": { normal: [719], silk: [719] },
  "stone_slab": { normal: [277], silk: [277] },
  "stone_stairs": { normal: [650], silk: [650] },
  "stonecutter": { normal: [1265], silk: [1265] },
  "stripped_acacia_log": { normal: [152], silk: [152] },
  "stripped_acacia_wood": { normal: [163], silk: [163] },
  "stripped_bamboo_block": { normal: [170], silk: [170] },
  "stripped_birch_log": { normal: [150], silk: [150] },
  "stripped_birch_wood": { normal: [161], silk: [161] },
  "stripped_cherry_log": { normal: [153], silk: [153] },
  "stripped_cherry_wood": { normal: [164], silk: [164] },
  "stripped_crimson_hyphae": { normal: [168], silk: [168] },
  "stripped_crimson_stem": { normal: [157], silk: [157] },
  "stripped_dark_oak_log": { normal: [154], silk: [154] },
  "stripped_dark_oak_wood": { normal: [165], silk: [165] },
  "stripped_jungle_log": { normal: [151], silk: [151] },
  "stripped_jungle_wood": { normal: [162], silk: [162] },
  "stripped_mangrove_log": { normal: [156], silk: [156] },
  "stripped_mangrove_wood": { normal: [167], silk: [167] },
  "stripped_oak_log": { normal: [148], silk: [148] },
  "stripped_oak_wood": { normal: [159], silk: [159] },
  "stripped_pale_oak_log": { normal: [155], silk: [155] },
  "stripped_pale_oak_wood": { normal: [166], silk: [166] },
  "stripped_spruce_log": { normal: [149], silk: [149] },
  "stripped_spruce_wood": { normal: [160], silk: [160] },
  "stripped_warped_hyphae": { normal: [169], silk: [169] },
  "stripped_warped_stem": { normal: [158], silk: [158] },
  "structure_block": { normal: [], silk: [] },
  "structure_void": { normal: [], silk: [] },
  "sugar_cane": { normal: [252], silk: [252] },
  "sunflower": { normal: [488], silk: [488] },
  "suspicious_gravel": { normal: [], silk: [] },
  "suspicious_sand": { normal: [], silk: [] },
  "sweet_berry_bush": { normal: [], silk: [] },
  "tall_grass": { normal: [], silk: [] },
  "tall_seagrass": { normal: [], silk: [] },
  "target": { normal: [694], silk: [694] },
  "terracotta": { normal: [485], silk: [485] },
  "tinted_glass": { normal: [196], silk: [196] },
  "tnt": { normal: [702], silk: [702] },
  "torch": { normal: [304], silk: [304] },
  "torchflower": { normal: [240], silk: [240] },
  "torchflower_crop": { normal: [1204], silk: [1204] },
  "trapped_chest": { normal: [701], silk: [701] },
  "trial_spawner": { normal: [], silk: [] },
  "tripwire": { normal: [881], silk: [881] },
  "tripwire_hook": { normal: [700], silk: [700] },
  "tube_coral": { normal: [], silk: [622] },
  "tube_coral_block": { normal: [612], silk: [612, 617] },
  "tube_coral_fan": { normal: [], silk: [632] },
  "tube_coral_wall_fan": { normal: [], silk: [632] },
  "tuff": { normal: [12], silk: [12] },
  "tuff_brick_slab": { normal: [22], silk: [22] },
  "tuff_brick_stairs": { normal: [23], silk: [23] },
  "tuff_brick_wall": { normal: [24], silk: [24] },
  "tuff_bricks": { normal: [21], silk: [21] },
  "tuff_slab": { normal: [13], silk: [13] },
  "tuff_stairs": { normal: [14], silk: [14] },
  "tuff_wall": { normal: [15], silk: [15] },
  "turtle_egg": { normal: [], silk: [610] },
  "twisting_vines": { normal: [], silk: [251] },
  "twisting_vines_plant": { normal: [], silk: [251] },
  "vault": { normal: [], silk: [] },
  "verdant_froglight": { normal: [1317], silk: [1317] },
  "vine": { normal: [], silk: [] },
  "void_air": { normal: [], silk: [] },
  "wall_torch": { normal: [304], silk: [304] },
  "warped_button": { normal: [718], silk: [718] },
  "warped_door": { normal: [747], silk: [747] },
  "warped_fence": { normal: [336], silk: [336] },
  "warped_fence_gate": { normal: [788], silk: [788] },
  "warped_fungus": { normal: [246], silk: [246] },
  "warped_hanging_sign": { normal: [940], silk: [940] },
  "warped_hyphae": { normal: [181], silk: [181] },
  "warped_nylium": { normal: [340], silk: [34, 340] },
  "warped_planks": { normal: [47], silk: [47] },
  "warped_pressure_plate": { normal: [734], silk: [734] },
  "warped_roots": { normal: [248], silk: [248] },
  "warped_sign": { normal: [928], silk: [928] },
  "warped_slab": { normal: [276], silk: [276] },
  "warped_stairs": { normal: [417], silk: [417] },
  "warped_stem": { normal: [146], silk: [146] },
  "warped_trapdoor": { normal: [768], silk: [768] },
  "warped_wall_hanging_sign": { normal: [940], silk: [940] },
  "warped_wall_sign": { normal: [928], silk: [928] },
  "warped_wart_block": { normal: [541], silk: [541] },
  "water": { normal: [], silk: [] },
  "water_cauldron": { normal: [1054], silk: [1054] },
  "waxed_chiseled_copper": { normal: [118], silk: [118] },
  "waxed_copper_block": { normal: [114], silk: [114] },
  "waxed_copper_bulb": { normal: [1376], silk: [1376] },
  "waxed_copper_door": { normal: [752], silk: [752] },
  "waxed_copper_grate": { normal: [1368], silk: [1368] },
  "waxed_copper_trapdoor": { normal: [773], silk: [773] },
  "waxed_cut_copper": { normal: [122], silk: [122] },
  "waxed_cut_copper_slab": { normal: [130], silk: [130] },
  "waxed_cut_copper_stairs": { normal: [126], silk: [126] },
  "waxed_exposed_chiseled_copper": { normal: [119], silk: [119] },
  "waxed_exposed_copper": { normal: [115], silk: [115] },
  "waxed_exposed_copper_bulb": { normal: [1377], silk: [1377] },
  "waxed_exposed_copper_door": { normal: [753], silk: [753] },
  "waxed_exposed_copper_grate": { normal: [1369], silk: [1369] },
  "waxed_exposed_copper_trapdoor": { normal: [774], silk: [774] },
  "waxed_exposed_cut_copper": { normal: [123], silk: [123] },
  "waxed_exposed_cut_copper_slab": { normal: [131], silk: [131] },
  "waxed_exposed_cut_copper_stairs": { normal: [127], silk: [127] },
  "waxed_oxidized_chiseled_copper": { normal: [121], silk: [121] },
  "waxed_oxidized_copper": { normal: [117], silk: [117] },
  "waxed_oxidized_copper_bulb": { normal: [1379], silk: [1379] },
  "waxed_oxidized_copper_door": { normal: [755], silk: [755] },
  "waxed_oxidized_copper_grate": { normal: [1371], silk: [1371] },
  "waxed_oxidized_copper_trapdoor": { normal: [776], silk: [776] },
  "waxed_oxidized_cut_copper": { normal: [125], silk: [125] },
  "waxed_oxidized_cut_copper_slab": { normal: [133], silk: [133] },
  "waxed_oxidized_cut_copper_stairs": { normal: [129], silk: [129] },
  "waxed_weathered_chiseled_copper": { normal: [120], silk: [120] },
  "waxed_weathered_copper": { normal: [116], silk: [116] },
  "waxed_weathered_copper_bulb": { normal: [1378], silk: [1378] },
  "waxed_weathered_copper_door": { normal: [754], silk: [754] },
  "waxed_weathered_copper_grate": { normal: [1370], silk: [1370] },
  "waxed_weathered_copper_trapdoor": { normal: [775], silk: [775] },
  "waxed_weathered_cut_copper": { normal: [124], silk: [124] },
  "waxed_weathered_cut_copper_slab": { normal: [132], silk: [132] },
  "waxed_weathered_cut_copper_stairs": { normal: [128], silk: [128] },
  "weathered_chiseled_copper": { normal: [100], silk: [100] },
  "weathered_copper": { normal: [96], silk: [96] },
  "weathered_copper_bulb": { normal: [1374], silk: [1374] },
  "weathered_copper_door": { normal: [750], silk: [750] },
  "weathered_copper_grate": { normal: [1366], silk: [1366] },
  "weathered_copper_trapdoor": { normal: [771], silk: [771] },
  "weathered_cut_copper": { normal: [104], silk: [104] },
  "weathered_cut_copper_slab": { normal: [112], silk: [112] },
  "weathered_cut_copper_stairs": { normal: [108], silk: [108] },
  "weeping_vines": { normal: [], silk: [250] },
  "weeping_vines_plant": { normal: [], silk: [250] },
  "wet_sponge": { normal: [194], silk: [194] },
  "wheat": { normal: [884], silk: [884] },
  "white_banner": { normal: [1185], silk: [1185] },
  "white_bed": { normal: [], silk: [] },
  "white_candle": { normal: [1295], silk: [1295] },
  "white_candle_cake": { normal: [1295], silk: [1295] },
  "white_carpet": { normal: [469], silk: [469] },
  "white_concrete": { normal: [578], silk: [578] },
  "white_concrete_powder": { normal: [594], silk: [594] },
  "white_glazed_terracotta": { normal: [562], silk: [562] },
  "white_shulker_box": { normal: [546], silk: [546] },
  "white_stained_glass": { normal: [], silk: [494] },
  "white_stained_glass_pane": { normal: [], silk: [510] },
  "white_terracotta": { normal: [450], silk: [450] },
  "white_tulip": { normal: [234], silk: [234] },
  "white_wall_banner": { normal: [1185], silk: [1185] },
  "white_wool": { normal: [209], silk: [209] },
  "wither_rose": { normal: [239], silk: [239] },
  "wither_skeleton_skull": { normal: [1155], silk: [1155] },
  "wither_skeleton_wall_skull": { normal: [1155], silk: [1155] },
  "yellow_banner": { normal: [1189], silk: [1189] },
  "yellow_bed": { normal: [], silk: [] },
  "yellow_candle": { normal: [1299], silk: [1299] },
  "yellow_candle_cake": { normal: [1299], silk: [1299] },
  "yellow_carpet": { normal: [473], silk: [473] },
  "yellow_concrete": { normal: [582], silk: [582] },
  "yellow_concrete_powder": { normal: [598], silk: [598] },
  "yellow_glazed_terracotta": { normal: [566], silk: [566] },
  "yellow_shulker_box": { normal: [550], silk: [550] },
  "yellow_stained_glass": { normal: [], silk: [498] },
  "yellow_stained_glass_pane": { normal: [], silk: [514] },
  "yellow_terracotta": { normal: [454], silk: [454] },
  "yellow_wall_banner": { normal: [1189], silk: [1189] },
  "yellow_wool": { normal: [213], silk: [213] },
  "zombie_head": { normal: [1157], silk: [1157] },
  "zombie_wall_head": { normal: [1157], silk: [1157] }
};

// src/api/utils/BlockOptionalMeta.ts
var PATTERN = /^(?<id>.+?)(?:\[(?<properties>.+?)?\])?$/;
function registryExtras() {
  return registry;
}
function fallbackItemHash(name) {
  let hash = 2166136261;
  for (let i = 0; i < name.length; i++) {
    hash ^= name.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return -(Math.abs(hash | 0) + 1);
}
function itemStackHash(stack) {
  const name = normalizeBlockName(stack.name ?? "");
  if (name.length > 0 && name !== "unknown") {
    const item = registryExtras().itemsByName[name];
    if (item !== void 0) {
      return item.id;
    }
    return fallbackItemHash(name);
  }
  return stack.type;
}
function stackHashesForBlock(block, considerSilkTouch) {
  const blockName2 = normalizeBlockName(block.name);
  const entry = BLOCK_DROPS[blockName2];
  if (entry === void 0) {
    throw new Error(`No generated block drops for ${blockName2}`);
  }
  return new Set(considerSilkTouch ? entry.silk : entry.normal);
}
function javaSplit(raw, separator) {
  if (raw === "") {
    return [""];
  }
  const parts = raw.split(separator);
  while (parts.length > 0 && parts[parts.length - 1] === "") {
    parts.pop();
  }
  return parts;
}
function propertyValueEquals(expected, actual) {
  if (typeof expected === "boolean" || typeof actual === "boolean") {
    return expected === actual;
  }
  if (typeof expected === "number" || typeof actual === "number") {
    return Number(expected) === Number(actual);
  }
  return expected === actual;
}
function resolveBlock(id) {
  const location = ResourceLocation.tryParse(id);
  if (location === null || location.namespace !== "minecraft") {
    throw new Error(`Invalid block name ${id}`);
  }
  try {
    return getBlockDefForName(location.path);
  } catch {
    throw new Error(`Invalid block name ${id}`);
  }
}
function parseProperties(block, raw) {
  const rawProperties = /* @__PURE__ */ new Map();
  for (const pair of javaSplit(raw, ",")) {
    const parts = javaSplit(pair, "=");
    if (parts.length !== 2) {
      throw new Error(`"${pair}" is not a valid property-value pair`);
    }
    const [rawKey, rawValue] = parts;
    if (rawProperties.has(rawKey)) {
      throw new Error(`Multiple entries with same key: ${rawKey}`);
    }
    rawProperties.set(rawKey, rawValue);
  }
  const validated = BlockState.fromName(block.name, Object.fromEntries(rawProperties));
  const normalized = /* @__PURE__ */ new Map();
  for (const key of rawProperties.keys()) {
    const value = validated.getValue(key);
    if (value === void 0) {
      throw new Error(`"${key}" is not a valid property on ${block.name}`);
    }
    normalized.set(key, value);
  }
  return normalized;
}
function statesForProperties(block, properties) {
  const states = /* @__PURE__ */ new Set();
  const registryBlock = getRegistryBlock(block.name);
  for (let stateId = registryBlock.minStateId; stateId <= registryBlock.maxStateId; stateId++) {
    const state = BlockState.fromStateId(stateId);
    let matches = true;
    for (const [key, value] of properties) {
      if (!propertyValueEquals(value, state.getValue(key))) {
        matches = false;
        break;
      }
    }
    if (matches) {
      states.add(state);
    }
  }
  return states;
}
var BlockOptionalMeta = class _BlockOptionalMeta {
  block;
  propertiesDescription;
  blockstates;
  stateIds;
  stackHashSet;
  constructor(blockOrSelector, considerSilkTouch = false) {
    if (blockOrSelector instanceof _BlockOptionalMeta) {
      this.block = blockOrSelector.block;
      this.propertiesDescription = blockOrSelector.propertiesDescription;
      this.blockstates = blockOrSelector.blockstates;
      this.stateIds = blockOrSelector.stateIds;
      this.stackHashSet = stackHashesForBlock(this.block, considerSilkTouch);
      return;
    }
    if (typeof blockOrSelector === "string") {
      const matcher = PATTERN.exec(blockOrSelector);
      if (matcher === null) {
        throw new Error("invalid block selector");
      }
      const selectorId = matcher.groups?.id ?? "";
      const rawProperties = matcher.groups?.properties;
      this.block = resolveBlock(selectorId);
      const properties = rawProperties === void 0 || rawProperties === "" ? /* @__PURE__ */ new Map() : parseProperties(this.block, rawProperties);
      this.propertiesDescription = rawProperties === void 0 ? "{}" : `{${rawProperties.replaceAll("=", ":")}}`;
      this.blockstates = statesForProperties(this.block, properties);
      this.stateIds = new Set([...this.blockstates].map((state) => state.stateId));
      this.stackHashSet = stackHashesForBlock(this.block, false);
    } else {
      this.block = blockOrSelector;
      this.propertiesDescription = "{}";
      this.blockstates = statesForProperties(this.block, /* @__PURE__ */ new Map());
      this.stateIds = new Set([...this.blockstates].map((state) => state.stateId));
      this.stackHashSet = stackHashesForBlock(this.block, considerSilkTouch);
    }
  }
  getBlock() {
    return this.block;
  }
  matches(value) {
    if (value instanceof BlockState) {
      return value.getBlock().id === this.block.id && this.stateIds.has(value.stateId);
    }
    if ("count" in value) {
      return this.stackHashSet.has(itemStackHash(value));
    }
    return value.id === this.block.id;
  }
  getAnyBlockState() {
    const first = this.blockstates.values().next();
    return first.done ? null : first.value;
  }
  getAllBlockStates() {
    return this.blockstates;
  }
  stateHashes() {
    return this.stateIds;
  }
  stackHashes() {
    return this.stackHashSet;
  }
  toString() {
    return `BlockOptionalMeta{block=Block{minecraft:${this.block.name}},properties=${this.propertiesDescription}}`;
  }
};

// src/api/utils/BlockOptionalMetaLookup.ts
function toBlockOptionalMeta(input) {
  if (input instanceof BlockOptionalMeta) {
    return input;
  }
  return typeof input === "string" ? new BlockOptionalMeta(input) : new BlockOptionalMeta(input);
}
var BlockOptionalMetaLookup = class {
  blockSet;
  blockStateSet;
  stackHashes;
  boms;
  constructor(first, second, ...rest) {
    if (Array.isArray(first) && (second !== void 0 && typeof second !== "boolean" || rest.length > 0)) {
      throw new Error("IllegalArgumentException: Expected a single list of entries or variadic entries");
    }
    let boms;
    if (Array.isArray(first) && typeof second === "boolean") {
      boms = first.map(
        (bom) => new BlockOptionalMeta(bom, second)
      );
    } else {
      const elements = [];
      if (first !== void 0) {
        if (Array.isArray(first)) {
          elements.push(...first);
        } else {
          elements.push(first);
        }
      }
      if (second !== void 0 && typeof second !== "boolean") {
        elements.push(second);
      }
      elements.push(...rest);
      boms = elements.map(toBlockOptionalMeta);
    }
    const blockSet = /* @__PURE__ */ new Set();
    const blockStateSet = /* @__PURE__ */ new Set();
    const stackHashes = /* @__PURE__ */ new Set();
    for (const bom of boms) {
      blockSet.add(bom.getBlock().id);
      for (const stateHash of bom.stateHashes()) {
        blockStateSet.add(stateHash);
      }
      for (const stackHash of bom.stackHashes()) {
        stackHashes.add(stackHash);
      }
    }
    this.boms = boms;
    this.blockSet = blockSet;
    this.blockStateSet = blockStateSet;
    this.stackHashes = stackHashes;
  }
  has(value) {
    if (value instanceof BlockState) {
      return this.blockStateSet.has(value.stateId);
    }
    if ("count" in value) {
      return this.stackHashes.has(itemStackHash(value));
    }
    return this.blockSet.has(value.id);
  }
  /** Fast state-id membership used by the world scanners (same set as has(BlockState)). */
  hasStateId(stateId) {
    return this.blockStateSet.has(stateId);
  }
  blocks() {
    return [...this.boms];
  }
  toString() {
    return `BlockOptionalMetaLookup{[${this.boms.map((bom) => bom.toString()).join(", ")}]}`;
  }
};

// src/api/utils/BlockUtils.ts
var BlockUtils = class _BlockUtils {
  constructor() {
  }
  static blockToString(block) {
    const colon = block.name.indexOf(":");
    if (colon !== -1 && !block.name.startsWith("minecraft:")) {
      return block.name;
    }
    return normalizeBlockName(block.name);
  }
  static stringToBlockRequired(name) {
    const block = _BlockUtils.stringToBlockNullable(name);
    if (block === null) {
      throw new Error(`Invalid block name ${name}`);
    }
    return block;
  }
  static stringToBlockNullable(name) {
    if (_BlockUtils.resourceCache.has(name)) {
      return _BlockUtils.resourceCache.get(name) ?? null;
    }
    let block;
    const colon = name.indexOf(":");
    if (colon !== -1 && name.slice(0, colon) !== "minecraft") {
      block = null;
    } else {
      try {
        block = getBlockDefForName(name);
      } catch {
        block = null;
      }
    }
    _BlockUtils.resourceCache.set(name, block);
    return block;
  }
  static resourceCache = /* @__PURE__ */ new Map();
};

// src/worker/contextSnapshot.ts
var EQUIPMENT_SLOTS2 = ["head", "chest", "legs", "feet", "mainhand", "offhand"];
var EFFECT_NAMES = [...new Set(Object.values(MobEffects))];
function toItemSnapshot(item) {
  const snapshot = {
    type: item.type,
    name: item.name,
    count: item.count
  };
  if (item.enchantments !== void 0 && item.enchantments.length > 0) {
    snapshot.enchantments = item.enchantments.map((e) => ({ name: e.name, level: e.level }));
  }
  const damage = item.getDamageValue?.();
  if (damage !== void 0) {
    snapshot.damage = damage;
  }
  const maxDamage = item.getMaxDamage?.();
  if (maxDamage !== void 0) {
    snapshot.maxDamage = maxDamage;
  }
  return snapshot;
}
function buildCalculationContextSnapshot(baritone, worldBorder, customContext) {
  const settings = baritone.settings();
  const ctx = baritone.getPlayerContext();
  const player = ctx.player();
  const world = ctx.world();
  const worldData = ctx.worldData();
  const dimension = worldData.dimension;
  if (dimension === void 0) {
    throw new Error("buildCalculationContextSnapshot requires worldData.dimension (the active WorldData dimension)");
  }
  const inventory = player.getInventory();
  const equipment = {};
  const getItemBySlot = player.getItemBySlot;
  if (typeof getItemBySlot === "function") {
    for (const slot of EQUIPMENT_SLOTS2) {
      const item = getItemBySlot.call(player, slot);
      if (item !== null && !item.isEmpty()) {
        equipment[slot] = toItemSnapshot(item);
      }
    }
  } else {
    const mainhand = player.getItemInHand();
    if (!mainhand.isEmpty()) {
      equipment.mainhand = toItemSnapshot(mainhand);
    }
    const offhand = inventory.offhand[0];
    if (offhand !== void 0 && !offhand.isEmpty()) {
      equipment.offhand = toItemSnapshot(offhand);
    }
  }
  const effects = [];
  for (const name of EFFECT_NAMES) {
    if (!player.hasEffect(name)) {
      continue;
    }
    const effect = player.getEffect(name);
    effects.push({ name, amplifier: effect?.getAmplifier() ?? 0 });
  }
  const position = player.position();
  const playerSnapshot = {
    effects,
    position: [position.x, position.y, position.z],
    attributes: {},
    inventory: {
      items: inventory.items.map(toItemSnapshot),
      selected: inventory.selected,
      offhand: inventory.offhand.map(toItemSnapshot)
    },
    creative: player.isCreative(),
    foodLevel: player.getFoodData().getFoodLevel(),
    equipment
  };
  const snapshot = {
    settings: snapshotSettings(settings),
    player: playerSnapshot,
    worldBorder,
    minY: world.getMinY(),
    maxY: world.getMaxY(),
    dimensionName: dimension.name
  };
  if (customContext !== void 0) {
    snapshot.allowFallIntoLava = customContext.allowFallIntoLava;
    snapshot.minFallHeight = customContext.minFallHeight;
    snapshot.maxFallHeightNoWater = customContext.maxFallHeightNoWater;
    snapshot.jumpPenalty = customContext.jumpPenalty;
    snapshot.backtrackCostFavoringCoefficient = customContext.backtrackCostFavoringCoefficient;
    const builderSource = customContext;
    if (typeof builderSource.snapshotBuilder === "function") {
      snapshot.builder = builderSource.snapshotBuilder();
    }
    if (customContext.forbidBlockChanges === true) {
      snapshot.forbidBlockChanges = true;
    }
  }
  return snapshot;
}

// src/worker/scanFilter.ts
function serializeScanFilter(filter) {
  return filter.blocks().map((bom) => ({
    block: bom.getBlock().name,
    stateIds: [...bom.stateHashes()]
  }));
}

// src/worker/scanRequest.ts
function toPosition(pos) {
  return { x: pos.x, y: pos.y, z: pos.z };
}
function scanWorldBorderSnapshot(baritone) {
  const border = baritone.getPlayerContext().world().getWorldBorder?.() ?? VANILLA_DEFAULT_WORLD_BORDER;
  return {
    minX: border.getMinX(),
    maxX: border.getMaxX(),
    minZ: border.getMinZ(),
    maxZ: border.getMaxZ()
  };
}
function resolveScanWorker(baritone) {
  const host2 = baritone;
  const worker = host2.pathWorker;
  if (worker === void 0 || worker === null || typeof worker.scan !== "function") {
    return null;
  }
  return worker;
}
function buildWorldScanRequest(baritone, context, params) {
  const filter = serializeScanFilter(params.filter);
  const snapshot = buildCalculationContextSnapshot(baritone, scanWorldBorderSnapshot(baritone), context);
  const cachedWorld = baritone.getPlayerContext().worldData().getCachedWorld();
  const cacheDirectory = typeof cachedWorld.getDirectory === "function" ? cachedWorld.getDirectory() : void 0;
  return {
    filter,
    max: params.max,
    alreadyKnown: params.alreadyKnown.map(toPosition),
    blacklist: params.blacklist.map(toPosition),
    dropped: params.dropped.map(toPosition),
    context: snapshot,
    ...cacheDirectory === void 0 ? {} : { cacheDirectory },
    ...params.breakCostMultiplier === void 0 ? {} : { breakCostMultiplier: params.breakCostMultiplier }
  };
}

// src/process/MineProcess.ts
function positionKey(pos) {
  return `${pos.x},${pos.y},${pos.z}`;
}
function samePosition(a, b) {
  return a.x === b.x && a.y === b.y && a.z === b.z;
}
function containsPosition(list, pos) {
  for (const candidate of list) {
    if (samePosition(candidate, pos)) {
      return true;
    }
  }
  return false;
}
var MineProcess = class _MineProcess extends BaritoneProcessHelper {
  filter = null;
  knownOreLocations = [];
  blacklist = [];
  anticipatedDrops = /* @__PURE__ */ new Map();
  branchPoint = null;
  branchPointRunaway = null;
  desiredQuantity = 0;
  tickCount = 0;
  /** Cancels results from superseded mine()/cancel() calls. */
  scanToken = 0;
  scanInFlight = false;
  scanFailureLogged = false;
  /** True until the initial worker scan started by mine() has produced its first result. */
  initialScanPending = false;
  pendingRescan = null;
  constructor(baritone) {
    super(baritone);
  }
  isActive() {
    return this.filter !== null;
  }
  onTick(calcFailed, isSafeToCancel) {
    const settings = this.baritone.settings();
    if (this.desiredQuantity > 0) {
      const filter = this.filter;
      if (filter === null) {
        return null;
      }
      let curr2 = 0;
      for (const stack of this.ctx.player().getInventory().items) {
        if (filter.has(stack)) {
          curr2 += stack.count;
        }
      }
      if (curr2 >= this.desiredQuantity) {
        this.logDirect("Have " + curr2 + " valid items");
        this.cancel();
        return null;
      }
    }
    if (calcFailed) {
      if (this.knownOreLocations.length === 0 && this.scanInFlight) {
        return new PathingCommand(null, "REQUEST_PAUSE" /* REQUEST_PAUSE */);
      }
      const filterString = String(this.filter);
      if (this.knownOreLocations.length > 0 && settings.blacklistClosestOnFailure.value) {
        const message = "Unable to find any path to " + filterString + ", blacklisting presumably unreachable closest instance...";
        this.logDirect(message);
        if (settings.notificationOnMineFail.value) {
          this.logNotification(message, true);
        }
        const feet2 = this.ctx.playerFeet();
        let closest = null;
        let closestDist = Number.POSITIVE_INFINITY;
        for (const pos of this.knownOreLocations) {
          const dist = feet2.distSqr(pos);
          if (dist < closestDist) {
            closestDist = dist;
            closest = pos;
          }
        }
        if (closest !== null) {
          this.blacklist.push(closest);
        }
        this.knownOreLocations = this.knownOreLocations.filter(
          (pos) => !containsPosition(this.blacklist, pos)
        );
      } else {
        const message = "Unable to find any path to " + filterString + ", canceling mine";
        this.logDirect(message);
        if (settings.notificationOnMineFail.value) {
          this.logNotification(message, true);
        }
        this.cancel();
        return null;
      }
    }
    this.updateLoucaSystem();
    const mineGoalUpdateInterval = settings.mineGoalUpdateInterval.value;
    const curr = [...this.knownOreLocations];
    if (mineGoalUpdateInterval !== 0 && this.tickCount++ % mineGoalUpdateInterval === 0 && !settings.legitMine.value && !(this.scanInFlight && curr.length === 0)) {
      const context = new CalculationContext(this.baritone, true);
      this.scheduleRescan(() => this.rescan(curr, context));
    }
    if (settings.legitMine.value) {
      if (!this.addNearby()) {
        this.cancel();
        return null;
      }
    }
    const feet = this.ctx.playerFeet();
    let shaft = null;
    {
      const bsi = this.newBsi();
      let shaftDist = Number.POSITIVE_INFINITY;
      for (const pos of curr) {
        if (pos.x !== feet.x || pos.z !== feet.z) {
          continue;
        }
        if (pos.y < feet.y) {
          continue;
        }
        if (bsi.get0(pos.x, pos.y, pos.z).isAir()) {
          continue;
        }
        const dist = feet.above().distSqr(pos);
        if (dist < shaftDist) {
          shaftDist = dist;
          shaft = pos;
        }
      }
    }
    this.baritone.getInputOverrideHandler().clearAllKeys();
    if (shaft !== null && this.ctx.player().onGround()) {
      const pos = shaft;
      const bsi = this.newBsi();
      const state = bsi.get0(pos.x, pos.y, pos.z);
      if (!MovementHelper.avoidBreaking(bsi, pos.x, pos.y, pos.z, state, settings)) {
        const rot = RotationUtils.reachable(this.ctx, pos);
        if (rot !== null && isSafeToCancel) {
          this.baritone.getLookBehavior().updateTarget(rot, true);
          MovementHelper.switchToBestToolFor(this.ctx, this.ctx.world().getBlockState(pos));
          if (this.ctx.isLookingAt(pos) || this.ctx.playerRotations().isReallyCloseTo(rot)) {
            this.baritone.getInputOverrideHandler().setInputForceState("CLICK_LEFT" /* CLICK_LEFT */, true);
          }
          return new PathingCommand(null, "REQUEST_PAUSE" /* REQUEST_PAUSE */);
        }
      }
    }
    if (this.knownOreLocations.length === 0 && this.initialScanPending) {
      return new PathingCommand(null, "REQUEST_PAUSE" /* REQUEST_PAUSE */);
    }
    const command = this.updateGoal();
    if (command === null) {
      if (this.scanInFlight) {
        return new PathingCommand(null, "REQUEST_PAUSE" /* REQUEST_PAUSE */);
      }
      this.cancel();
      return null;
    }
    return command;
  }
  scheduleRescan(task) {
    const host2 = this.baritone;
    if (typeof host2.getExecutor === "function") {
      host2.getExecutor().execute(task);
      return;
    }
    queueMicrotask(() => {
      try {
        task();
      } catch (error) {
        console.error("MineProcess rescan failed: " + String(error));
      }
    });
  }
  newBsi() {
    return new BlockStateInterface(this.ctx.world(), this.ctx.worldData(), {
      useTheRealWorld: !this.baritone.settings().pathThroughCachedOnly.value,
      worldBorder: this.ctx.world().getWorldBorder?.()
    });
  }
  updateLoucaSystem() {
    const settings = this.baritone.settings();
    const copy = new Map(this.anticipatedDrops);
    const selected = this.ctx.getSelectedBlock();
    if (selected !== null && containsPosition(this.knownOreLocations, selected)) {
      copy.set(positionKey(selected), {
        pos: selected,
        expires: Date.now() + settings.mineDropLoiterDurationMSThanksLouca.value
      });
    }
    for (const key of this.anticipatedDrops.keys()) {
      const entry = copy.get(key);
      if (entry === void 0 || entry.expires < Date.now()) {
        copy.delete(key);
      }
    }
    this.anticipatedDrops = copy;
  }
  onLostControl() {
    this.mine(0, null);
  }
  displayName0() {
    return "Mine " + String(this.filter);
  }
  updateGoal() {
    const settings = this.baritone.settings();
    const filter = this.filterFilter();
    if (filter === null) {
      return null;
    }
    const legit = settings.legitMine.value;
    const locs = this.knownOreLocations;
    if (locs.length > 0) {
      const context = new CalculationContext(this.baritone);
      const locs2 = _MineProcess.prune(
        context,
        [...locs],
        filter,
        settings.mineMaxOreLocationsCount.value,
        this.blacklist,
        this.droppedItemsScan()
      );
      const goal = new GoalComposite(locs2.map((loc) => this.coalesce(loc, locs2, context)));
      this.knownOreLocations = locs2;
      if (locs2.length > 0) {
        return new PathingCommand(
          goal,
          legit ? "FORCE_REVALIDATE_GOAL_AND_PATH" /* FORCE_REVALIDATE_GOAL_AND_PATH */ : "REVALIDATE_GOAL_AND_PATH" /* REVALIDATE_GOAL_AND_PATH */
        );
      }
    }
    if (!legit && !settings.exploreForBlocks.value) {
      return null;
    }
    const y = settings.legitMineYLevel.value;
    if (this.branchPoint === null) {
      this.branchPoint = this.ctx.playerFeet();
    }
    if (this.branchPointRunaway === null) {
      this.branchPointRunaway = new GoalRunAwayNoGoal(1, y, this.branchPoint);
    }
    return new PathingCommand(this.branchPointRunaway, "REVALIDATE_GOAL_AND_PATH" /* REVALIDATE_GOAL_AND_PATH */);
  }
  rescan(already, context) {
    const settings = this.baritone.settings();
    const filter = this.filterFilter();
    if (filter === null) {
      this.initialScanPending = false;
      return;
    }
    if (settings.legitMine.value) {
      this.initialScanPending = false;
      return;
    }
    const worker = resolveScanWorker(this.baritone);
    if (worker === null) {
      const dropped = this.droppedItemsScan();
      const locs = _MineProcess.searchWorld(
        context,
        filter,
        settings.mineMaxOreLocationsCount.value,
        already,
        this.blacklist,
        dropped
      );
      locs.push(...dropped);
      this.initialScanPending = false;
      this.applyScanResult(locs);
      return;
    }
    const pending = { token: this.scanToken, already: [...already], context };
    if (this.scanInFlight) {
      this.pendingRescan = pending;
      return;
    }
    this.dispatchScan(pending, worker);
  }
  dispatchScan(pending, worker) {
    const settings = this.baritone.settings();
    const filter = this.filterFilter();
    if (filter === null || settings.legitMine.value) {
      return;
    }
    const dropped = this.droppedItemsScan();
    const blacklistSnapshot = [...this.blacklist];
    const max = settings.mineMaxOreLocationsCount.value;
    this.scanInFlight = true;
    let scanPromise;
    try {
      const request = buildWorldScanRequest(this.baritone, pending.context, {
        filter,
        max,
        alreadyKnown: pending.already,
        blacklist: blacklistSnapshot,
        dropped
      });
      scanPromise = worker.scan(request);
    } catch (error) {
      scanPromise = Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    void scanPromise.then((outcome) => {
      if (pending.token !== this.scanToken) {
        return;
      }
      this.scanFailureLogged = false;
      this.initialScanPending = false;
      const locs = [...outcome.locations];
      locs.push(...outcome.dropped);
      this.applyScanResult(locs);
    }).catch(async (error) => {
      if (pending.token !== this.scanToken) {
        return;
      }
      if (!this.scanFailureLogged) {
        this.scanFailureLogged = true;
        this.logDebug("MineProcess worker scan failed, falling back to main-thread scan: " + String(error));
      }
      await new Promise((resolve) => setImmediate(resolve));
      if (pending.token !== this.scanToken) {
        return;
      }
      try {
        const locs = _MineProcess.searchWorld(
          pending.context,
          filter,
          max,
          pending.already,
          blacklistSnapshot,
          dropped
        );
        locs.push(...dropped);
        this.initialScanPending = false;
        this.applyScanResult(locs);
      } catch (fallbackError) {
        this.initialScanPending = false;
        console.error("MineProcess main-thread scan fallback failed: " + String(fallbackError));
      }
    }).finally(() => {
      this.scanInFlight = false;
      this.continuePendingScan();
    });
  }
  continuePendingScan() {
    const next = this.pendingRescan;
    this.pendingRescan = null;
    if (next !== null && next.token === this.scanToken) {
      this.rescan(next.already, next.context);
    }
  }
  applyScanResult(locs) {
    const settings = this.baritone.settings();
    const currentBlacklist = this.blacklist;
    const filtered = currentBlacklist.length === 0 ? locs : locs.filter((pos) => !currentBlacklist.some((b) => samePosition(b, pos)));
    if (filtered.length === 0 && !settings.exploreForBlocks.value) {
      const filter = this.filterFilter() ?? this.filter;
      const message = "No locations for " + String(filter) + " known, cancelling";
      this.logDirect(message);
      if (settings.notificationOnMineFail.value) {
        this.logNotification(message, true);
      }
      this.cancel();
      return;
    }
    this.knownOreLocations = filtered;
  }
  internalMiningGoal(pos, context, locs) {
    if (containsPosition(locs, pos)) {
      return true;
    }
    const state = context.bsi.get0(pos.x, pos.y, pos.z);
    if (this.baritone.settings().internalMiningAirException.value && state.isAir()) {
      return true;
    }
    const filter = this.filter;
    return filter !== null && filter.has(state) && _MineProcess.plausibleToBreak(context, pos);
  }
  coalesce(loc, locs, context) {
    const settings = this.baritone.settings();
    const assumeVerticalShaftMine = !MovementHelper.isFallingBlock(context.bsi.get0(loc.x, loc.y + 1, loc.z).getBlock());
    if (!settings.forceInternalMining.value) {
      if (assumeVerticalShaftMine) {
        return new GoalThreeBlocks(loc);
      } else {
        return new GoalTwoBlocks(loc);
      }
    }
    const upwardGoal = this.internalMiningGoal(loc.above(), context, locs);
    const downwardGoal = this.internalMiningGoal(loc.below(), context, locs);
    const doubleDownwardGoal = this.internalMiningGoal(loc.below(2), context, locs);
    if (upwardGoal === downwardGoal) {
      if (doubleDownwardGoal && assumeVerticalShaftMine) {
        return new GoalThreeBlocks(loc);
      } else {
        return new GoalTwoBlocks(loc);
      }
    }
    if (upwardGoal) {
      return new GoalBlock(loc);
    }
    if (doubleDownwardGoal && assumeVerticalShaftMine) {
      return new GoalTwoBlocks(loc.below());
    }
    return new GoalBlock(loc.below());
  }
  droppedItemsScan() {
    const settings = this.baritone.settings();
    if (!settings.mineScanDroppedItems.value) {
      return [];
    }
    const filter = this.filter;
    if (filter === null) {
      return [];
    }
    const ret = [];
    for (const entity of this.ctx.entities()) {
      const item = entity.getItem?.() ?? null;
      if (item !== null && filter.has(item)) {
        ret.push(entity.blockPosition());
      }
    }
    for (const entry of this.anticipatedDrops.values()) {
      ret.push(entry.pos);
    }
    return ret;
  }
  static scannerFor(baritone) {
    const host2 = baritone;
    if (typeof host2.getWorldScanner === "function") {
      return host2.getWorldScanner();
    }
    return FasterWorldScanner.INSTANCE;
  }
  static searchWorld(ctx, filter, max, alreadyKnown, blacklist, dropped) {
    let locs = [];
    const untracked = [];
    const settings = ctx.settings;
    for (const bom of filter.blocks()) {
      const block = bom.getBlock();
      if (CachedChunk.BLOCKS_TO_KEEP_TRACK_OF.has(block)) {
        const pf = ctx.baritone.getPlayerContext().playerFeet();
        locs.push(...ctx.worldData.getCachedWorld().getLocationsOf(
          BlockUtils.blockToString(block),
          settings.maxCachedWorldScanCount.value,
          pf.x,
          pf.z,
          2
        ));
      } else {
        untracked.push(block);
      }
    }
    locs = _MineProcess.prune(ctx, locs, filter, max, blacklist, dropped);
    if (untracked.length > 0 || settings.extendCacheOnThreshold.value && locs.length < max) {
      locs.push(..._MineProcess.scannerFor(ctx.getBaritone()).scanChunkRadius(
        ctx.getBaritone().getPlayerContext(),
        filter,
        max,
        10,
        32
      ));
    }
    locs.push(...alreadyKnown);
    return _MineProcess.prune(ctx, locs, filter, max, blacklist, dropped);
  }
  addNearby() {
    const settings = this.baritone.settings();
    const dropped = this.droppedItemsScan();
    this.knownOreLocations.push(...dropped);
    const playerFeet = this.ctx.playerFeet();
    const bsi = this.newBsi();
    const filter = this.filterFilter();
    if (filter === null) {
      return false;
    }
    const searchDist = 10;
    const fakedBlockReachDistance = 20;
    const alreadyKnown = /* @__PURE__ */ new Set();
    for (const known of this.knownOreLocations) {
      alreadyKnown.add(positionKey(known));
    }
    for (let x = playerFeet.x - searchDist; x <= playerFeet.x + searchDist; x++) {
      for (let y = playerFeet.y - searchDist; y <= playerFeet.y + searchDist; y++) {
        for (let z = playerFeet.z - searchDist; z <= playerFeet.z + searchDist; z++) {
          if (filter.has(bsi.get0(x, y, z)) && !alreadyKnown.has(positionKey(new BlockPos(x, y, z)))) {
            const pos = new BlockPos(x, y, z);
            if (settings.legitMineIncludeDiagonals.value && this.knownOreLocations.some(
              (ore) => ore.distSqr(pos) <= 2
              /* sq means this is pytha dist <= sqrt(2) */
            ) || RotationUtils.reachable(this.ctx, pos, fakedBlockReachDistance) !== null) {
              this.knownOreLocations.push(pos);
            }
          }
        }
      }
    }
    this.knownOreLocations = _MineProcess.prune(
      new CalculationContext(this.baritone),
      this.knownOreLocations,
      filter,
      settings.mineMaxOreLocationsCount.value,
      this.blacklist,
      dropped
    );
    return true;
  }
  static prune(ctx, locs2, filter, max, blacklist, dropped) {
    const settings = ctx.settings;
    let write = 0;
    for (let read = 0; read < dropped.length; read++) {
      const drop = dropped[read];
      let remove = false;
      for (const pos of locs2) {
        if (pos.distSqr(drop) <= 9 && filter.has(ctx.get(pos.x, pos.y, pos.z)) && _MineProcess.plausibleToBreak(ctx, pos)) {
          remove = true;
          break;
        }
      }
      if (!remove) {
        dropped[write++] = drop;
      }
    }
    dropped.length = write;
    const droppedKeys = /* @__PURE__ */ new Set();
    for (const drop of dropped) {
      droppedKeys.add(positionKey(drop));
    }
    const blacklistKeys = /* @__PURE__ */ new Set();
    for (const pos of blacklist) {
      blacklistKeys.add(positionKey(pos));
    }
    const seen = /* @__PURE__ */ new Set();
    const locs = [];
    for (const pos of locs2) {
      const key = positionKey(pos);
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      if (ctx.bsi.worldContainsLoadedChunk(pos.x, pos.z) && !filter.has(ctx.get(pos.x, pos.y, pos.z)) && !droppedKeys.has(key)) {
        continue;
      }
      if (!_MineProcess.plausibleToBreak(ctx, pos)) {
        continue;
      }
      if (settings.allowOnlyExposedOres.value && !_MineProcess.isNextToAir(ctx, pos)) {
        continue;
      }
      if (pos.y < settings.minYLevelWhileMining.value + ctx.world.getMinY()) {
        continue;
      }
      if (pos.y > settings.maxYLevelWhileMining.value) {
        continue;
      }
      if (blacklistKeys.has(key)) {
        continue;
      }
      locs.push(pos);
    }
    const playerPos = ctx.baritone.getPlayerContext().player().blockPosition();
    locs.sort((a, b) => a.distSqr(playerPos) - b.distSqr(playerPos));
    if (locs.length > max) {
      return locs.slice(0, max);
    }
    return locs;
  }
  static isNextToAir(ctx, pos) {
    const radius = ctx.settings.allowOnlyExposedOresDistance.value;
    for (let dx = -radius; dx <= radius; dx++) {
      for (let dy = -radius; dy <= radius; dy++) {
        for (let dz = -radius; dz <= radius; dz++) {
          if (Math.abs(dx) + Math.abs(dy) + Math.abs(dz) <= radius && MovementHelper.isTransparent(ctx.getBlock(pos.x + dx, pos.y + dy, pos.z + dz))) {
            return true;
          }
        }
      }
    }
    return false;
  }
  static plausibleToBreak(ctx, pos) {
    const state = ctx.bsi.get0(pos.x, pos.y, pos.z);
    if (MovementHelper.getMiningDurationTicks(ctx, pos.x, pos.y, pos.z, state, true) >= COST_INF) {
      return false;
    }
    if (MovementHelper.avoidBreaking(ctx.bsi, pos.x, pos.y, pos.z, state, ctx.settings)) {
      return false;
    }
    const above = ctx.bsi.get0(pos.x, pos.y + 1, pos.z).getBlock();
    const below = ctx.bsi.get0(pos.x, pos.y - 1, pos.z).getBlock();
    return !(above.id === Blocks.BEDROCK.id && below.id === Blocks.BEDROCK.id);
  }
  mineByName(quantityOrBlock, ...blocks) {
    if (typeof quantityOrBlock === "number") {
      this.mine(quantityOrBlock, new BlockOptionalMetaLookup(blocks));
    } else if (quantityOrBlock === void 0) {
      this.mine(0, new BlockOptionalMetaLookup([]));
    } else {
      this.mine(0, new BlockOptionalMetaLookup([quantityOrBlock, ...blocks]));
    }
  }
  mine(quantityOrFilterOrBom, ...rest) {
    let quantity = 0;
    let filter;
    if (quantityOrFilterOrBom === void 0) {
      if (rest.length > 0) {
        throw new TypeError("undefined cannot be combined with other mine arguments");
      }
      filter = new BlockOptionalMetaLookup([]);
    } else if (typeof quantityOrFilterOrBom === "number") {
      quantity = quantityOrFilterOrBom;
      const first = rest[0];
      if (rest.length === 1 && (first instanceof BlockOptionalMetaLookup || first === null)) {
        filter = first;
      } else {
        for (const item of rest) {
          if (item instanceof BlockOptionalMetaLookup || item === null) {
            throw new TypeError("BlockOptionalMetaLookup cannot be passed alongside other blocks");
          }
        }
        filter = new BlockOptionalMetaLookup(
          rest.length === 0 ? [] : rest
        );
      }
    } else if (quantityOrFilterOrBom instanceof BlockOptionalMetaLookup || quantityOrFilterOrBom === null) {
      if (rest.length > 0) {
        throw new TypeError("BlockOptionalMetaLookup cannot be combined with other arguments");
      }
      filter = quantityOrFilterOrBom;
    } else {
      for (const item of rest) {
        if (item instanceof BlockOptionalMetaLookup || item === null) {
          throw new TypeError("BlockOptionalMetaLookup cannot be passed alongside other blocks");
        }
      }
      filter = new BlockOptionalMetaLookup(
        [quantityOrFilterOrBom, ...rest]
      );
    }
    this.filter = filter;
    if (this.filterFilter() === null) {
      this.filter = null;
    }
    this.scanToken++;
    this.pendingRescan = null;
    this.desiredQuantity = quantity;
    this.knownOreLocations = [];
    this.blacklist = [];
    this.branchPoint = null;
    this.branchPointRunaway = null;
    this.anticipatedDrops = /* @__PURE__ */ new Map();
    this.initialScanPending = this.filter !== null && !this.baritone.settings().legitMine.value;
    if (filter !== null) {
      this.rescan([], new CalculationContext(this.baritone));
    }
  }
  cancel() {
    this.onLostControl();
  }
  filterFilter() {
    if (this.filter === null) {
      return null;
    }
    const settings = this.baritone.settings();
    if (!settings.allowBreak.value) {
      const allowBreakAnyway = settings.allowBreakAnyway.value.map((name) => normalizeBlockName(name));
      const f = new BlockOptionalMetaLookup(
        this.filter.blocks().filter((e) => allowBreakAnyway.includes(normalizeBlockName(e.getBlock().name)))
      );
      if (f.blocks().length === 0) {
        this.logDirect("Unable to mine when allowBreak is false and target block is not in allowBreakAnyway!");
        return null;
      }
      return f;
    }
    return this.filter;
  }
};

// src/worker/worldScan.ts
var DescriptorScanFilter = class {
  entries;
  stateIds;
  constructor(entries) {
    const stateIds = /* @__PURE__ */ new Set();
    this.entries = entries.map((entry) => {
      const block = blockByName(entry.block);
      const filterBlock = { block, getBlock: () => block };
      for (const stateId of entry.stateIds) {
        stateIds.add(stateId);
      }
      return filterBlock;
    });
    this.stateIds = stateIds;
  }
  blocks() {
    return this.entries;
  }
  has(state) {
    return this.stateIds.has(state.stateId);
  }
  hasStateId(stateId) {
    return this.stateIds.has(stateId);
  }
};
function toBlockPos([x, y, z]) {
  return new BlockPos(x, y, z);
}
function toBlockCoord(pos) {
  return [pos.x, pos.y, pos.z];
}
function scanWorldData(state, dimension) {
  const base = mirrorWorldData(state.cachedWorld);
  return {
    getCachedWorld: () => state.cachedWorld,
    getWaypoints: () => base.getWaypoints(),
    dimension
  };
}
function loadTrackedRegionsFromDisk(message, state, playerContext) {
  const directory = message.cacheDirectory;
  if (directory === void 0) {
    return [];
  }
  const tracked = message.filter.some((entry) => CachedChunk.BLOCKS_TO_KEEP_TRACK_OF.has(blockByName(entry.block)));
  if (!tracked) {
    return [];
  }
  const feet = playerContext.playerFeet();
  const centerRegionX = feet.x >> 9;
  const centerRegionZ = feet.z >> 9;
  const loaded = [];
  for (let searchRadius = 0; searchRadius <= 2; searchRadius++) {
    for (let xoff = -searchRadius; xoff <= searchRadius; xoff++) {
      for (let zoff = -searchRadius; zoff <= searchRadius; zoff++) {
        if (xoff * xoff + zoff * zoff !== searchRadius) {
          continue;
        }
        const regionX = centerRegionX + xoff;
        const regionZ = centerRegionZ + zoff;
        if (state.cachedWorld.getRegion(regionX, regionZ) !== null) {
          continue;
        }
        const region = new CachedRegion(regionX, regionZ, message.dimension, state.settings);
        region.load(directory);
        const chunks = region.allChunks();
        if (chunks.length === 0) {
          continue;
        }
        for (const chunk of chunks) {
          state.cachedWorld.putCachedChunk(chunk);
        }
        loaded.push([regionX, regionZ]);
      }
    }
  }
  return loaded;
}
function handleScanRequest(message, state) {
  try {
    const { context, playerContext } = createCalculationContext({
      context: message.context,
      dimension: message.dimension,
      worldData: scanWorldData(state, message.dimension)
    }, state);
    if (message.breakCostMultiplier !== void 0) {
      const multiplier = message.breakCostMultiplier;
      context.breakCostMultiplierAt = () => multiplier;
    }
    const filter = new DescriptorScanFilter(message.filter);
    const alreadyKnown = message.alreadyKnown.map(toBlockPos);
    const blacklist = message.blacklist.map(toBlockPos);
    const dropped = message.dropped.map(toBlockPos);
    const ephemeralRegions = loadTrackedRegionsFromDisk(message, state, playerContext);
    let locations;
    try {
      locations = MineProcess.searchWorld(
        context,
        filter,
        message.max,
        alreadyKnown,
        blacklist,
        dropped
      );
    } finally {
      for (const [regionX, regionZ] of ephemeralRegions) {
        state.cachedWorld.evictRegion(regionX, regionZ);
      }
    }
    return {
      type: "scanResult",
      id: message.id,
      locations: locations.map(toBlockCoord),
      dropped: dropped.map(toBlockCoord),
      ...ephemeralRegions.length === 0 ? {} : { preloadedRegions: ephemeralRegions.map(([regionX, regionZ]) => [regionX, regionZ]) }
    };
  } catch (error) {
    return {
      type: "scanError",
      id: message.id,
      error: error instanceof Error ? error.message : String(error)
    };
  }
}

// src/utils/pathing/Avoidance.ts
import registryLoader from "prismarine-registry";
var MOB_CATEGORIES = /* @__PURE__ */ new Set(["Hostile mobs", "Passive mobs"]);
var mobEntityNames = null;
function getMobEntityNames() {
  if (mobEntityNames === null) {
    const registry2 = registryLoader("1.21.4");
    mobEntityNames = new Set(
      Object.values(registry2.entitiesByName).filter((entry) => entry.category !== void 0 && MOB_CATEGORIES.has(entry.category)).map((entry) => entry.name)
    );
  }
  return mobEntityNames;
}
function normalizeEntityName(name) {
  return name.startsWith("minecraft:") ? name.slice("minecraft:".length) : name;
}
function isMobLike(entity) {
  const adapterClassification = entity.isMob?.();
  if (adapterClassification !== void 0) {
    return adapterClassification;
  }
  return getMobEntityNames().has(normalizeEntityName(entity.getName()));
}
var ENDERMAN_NAMES = /* @__PURE__ */ new Set(["enderman"]);
var Avoidance = class _Avoidance {
  centerX;
  centerY;
  centerZ;
  coefficientValue;
  radius;
  radiusSq;
  constructor(centerXOrCenter, centerYOrCoefficient, centerZOrRadius, coefficient, radius) {
    if (typeof centerXOrCenter === "number") {
      this.centerX = centerXOrCenter;
      this.centerY = centerYOrCoefficient;
      this.centerZ = centerZOrRadius;
      this.coefficientValue = coefficient;
      this.radius = radius;
    } else {
      this.centerX = centerXOrCenter.getX();
      this.centerY = centerXOrCenter.getY();
      this.centerZ = centerXOrCenter.getZ();
      this.coefficientValue = centerYOrCoefficient;
      this.radius = centerZOrRadius;
    }
    this.radiusSq = this.radius * this.radius;
  }
  coefficient(x, y, z) {
    const xDiff = x - this.centerX;
    const yDiff = y - this.centerY;
    const zDiff = z - this.centerZ;
    return xDiff * xDiff + yDiff * yDiff + zDiff * zDiff <= this.radiusSq ? this.coefficientValue : 1;
  }
  static create(ctx, settingsOverride, context) {
    const settings = settingsOverride ?? ctx.settings?.() ?? context?.baritone?.settings?.();
    if (settings === void 0) {
      throw new Error("Avoidance.create requires settings: implement IPlayerContext.settings(), provide context.baritone.settings(), or pass settings explicitly");
    }
    if (!settings.avoidance.value) {
      return [];
    }
    const res = [];
    const mobSpawnerCoeff = settings.mobSpawnerAvoidanceCoefficient.value;
    const mobCoeff = settings.mobAvoidanceCoefficient.value;
    if (mobSpawnerCoeff !== 1) {
      const feet = ctx.playerFeet();
      ctx.worldData().getCachedWorld().getLocationsOf("spawner", 1, feet.x, feet.z, 2).forEach((mobspawner) => res.push(new _Avoidance(mobspawner, mobSpawnerCoeff, settings.mobSpawnerAvoidanceRadius.value)));
    }
    if (mobCoeff !== 1) {
      for (const entity of ctx.entitiesStream()) {
        if (!isMobLike(entity)) {
          continue;
        }
        if (ENDERMAN_NAMES.has(normalizeEntityName(entity.getName()))) {
          if (entity.isCreepy?.() === false) {
            continue;
          }
        }
        res.push(new _Avoidance(entity.blockPosition(), mobCoeff, settings.mobAvoidanceRadius.value));
      }
    }
    return res;
  }
  applySpherical(map) {
    for (let x = -this.radius; x <= this.radius; x++) {
      for (let y = -this.radius; y <= this.radius; y++) {
        for (let z = -this.radius; z <= this.radius; z++) {
          if (x * x + y * y + z * z <= this.radiusSq) {
            const hash = BetterBlockPos.longHash(this.centerX + x, this.centerY + y, this.centerZ + z);
            map.set(hash, (map.get(hash) ?? 1) * this.coefficientValue);
          }
        }
      }
    }
  }
};

// src/utils/pathing/Favoring.ts
var Favoring = class {
  favorings = /* @__PURE__ */ new Map();
  constructor(ctxOrPrevious, previousOrContext, context, settings) {
    if (context === void 0) {
      this.applyPreviousPath(ctxOrPrevious, previousOrContext);
      return;
    }
    const ctx = ctxOrPrevious;
    this.applyPreviousPath(previousOrContext, context);
    for (const avoid of Avoidance.create(ctx, settings, context)) {
      avoid.applySpherical(this.favorings);
    }
    context.baritone?.logDebug("Favoring size: " + this.favorings.size);
  }
  applyPreviousPath(previous, context) {
    const coeff = context.backtrackCostFavoringCoefficient;
    if (coeff !== 1 && previous !== null) {
      for (const pos of previous.positions()) {
        this.favorings.set(BetterBlockPos.longHash(pos), coeff);
      }
    }
  }
  isEmpty() {
    return this.favorings.size === 0;
  }
  calculate(hash) {
    return this.favorings.get(hash) ?? 1;
  }
};

// src/worker/pathWorker.ts
var PROGRESS_THROTTLE_MS = 50;
var SnapshotPath = class extends IPath {
  path;
  goal;
  constructor(path, goal) {
    super();
    this.path = path;
    this.goal = goal;
  }
  movements() {
    throw new Error("SnapshotPath has no movements");
  }
  positions() {
    return this.path;
  }
  getGoal() {
    return this.goal;
  }
  getNumNodesConsidered() {
    return 0;
  }
};
function toBlockCoord2(pos) {
  return [pos.x, pos.y, pos.z];
}
function movementStepKind(movement) {
  if (movement instanceof MovementDownward) return "DOWNWARD";
  if (movement instanceof MovementPillar) return "PILLAR";
  if (movement instanceof MovementTraverse) return "TRAVERSE";
  if (movement instanceof MovementAscend) return "ASCEND";
  if (movement instanceof MovementDescend) return "DESCEND";
  if (movement instanceof MovementFall) return "FALL";
  if (movement instanceof MovementDiagonal) return "DIAGONAL";
  if (movement instanceof MovementParkour) return "PARKOUR";
  throw new Error(`Unsupported movement class ${movement.constructor?.name ?? "unknown"}`);
}
function describePathSteps(movements, context) {
  return movements.map((movement) => {
    const src = movement.getSrc();
    const dest = movement.getDest();
    let moveName = movement.movesName ?? null;
    if (moveName === null) {
      for (const moves of Moves.values()) {
        if (moves.apply0(context, src).getDest().equals(dest)) {
          moveName = moves.name;
          break;
        }
      }
    }
    if (moveName === null) {
      throw new Error(`No Moves entry reproduces ${src.toString()} -> ${dest.toString()}`);
    }
    return {
      move: moveName,
      kind: movementStepKind(movement),
      src: toBlockCoord2(src),
      dest: toBlockCoord2(dest),
      cost: movement.getCost(),
      calculatedWhileLoaded: movement.calculatedWhileLoaded()
    };
  });
}
function exceptionResult(id, error, numNodesConsidered) {
  return {
    type: "result",
    id,
    status: "exception",
    positions: null,
    steps: null,
    numNodesConsidered,
    error
  };
}
function buildResult(id, result, finder, context) {
  const numNodesConsidered = finder.numNodesConsidered;
  switch (result.getType()) {
    case "SUCCESS_TO_GOAL" /* SUCCESS_TO_GOAL */:
    case "SUCCESS_SEGMENT" /* SUCCESS_SEGMENT */: {
      const path = result.getPath();
      if (path === null) {
        return exceptionResult(id, "PathCalculationResult reported success without a path", numNodesConsidered);
      }
      const positions = path.positions().map(toBlockCoord2);
      const steps = describePathSteps(path.movements(), context);
      return {
        type: "result",
        id,
        status: "success",
        positions,
        steps,
        numNodesConsidered,
        reachedGoal: result.getType() === "SUCCESS_TO_GOAL" /* SUCCESS_TO_GOAL */
      };
    }
    case "CANCELLATION" /* CANCELLATION */:
      return { type: "result", id, status: "cancelled", positions: null, steps: null, numNodesConsidered };
    case "EXCEPTION" /* EXCEPTION */:
      return exceptionResult(
        id,
        finder.getLastError() ?? "Path calculation failed with an exception",
        numNodesConsidered
      );
    case "FAILURE" /* FAILURE */:
    default:
      return {
        type: "result",
        id,
        status: "failure",
        positions: null,
        steps: null,
        numNodesConsidered,
        failureReason: result.getFailureReason() ?? "exhausted"
      };
  }
}
function handleSearchRequest(message, state) {
  try {
    applySettingsSnapshot(state.settings, message.context.settings);
    setGoalSettings(state.settings);
    const goal = goalFromJSON(message.goal);
    const { context, playerContext } = createCalculationContext(message, state);
    const [startX, startY, startZ] = message.start;
    const start = new BetterBlockPos(startX, startY, startZ);
    const realStart = message.realStart === void 0 ? start : new BetterBlockPos(message.realStart[0], message.realStart[1], message.realStart[2]);
    const previousPath = message.previousPath === null ? null : new SnapshotPath(
      message.previousPath.map(([x, y, z]) => new BetterBlockPos(x, y, z)),
      goal
    );
    const favoring = new Favoring(playerContext, previousPath, context, state.settings);
    const finder = new AStarPathFinder(realStart, startX, startY, startZ, goal, favoring, context);
    if (message.cancelBuffer !== void 0) {
      finder.cancelFlag = new Int32Array(message.cancelBuffer);
    }
    let lastProgressAt = 0;
    finder.progressCallback = () => {
      const post = state.postMessage;
      if (post === void 0) return;
      const now = Date.now();
      if (now - lastProgressAt < PROGRESS_THROTTLE_MS) return;
      const best = finder.bestPathSoFar();
      if (best === null) return;
      lastProgressAt = now;
      post({
        type: "progress",
        id: message.id,
        positions: best.positions().map(toBlockCoord2),
        steps: []
      });
    };
    const result = finder.calculate(message.primaryTimeoutMS, message.failureTimeoutMS);
    return buildResult(message.id, result, finder, context);
  } catch (err) {
    return exceptionResult(message.id, err instanceof Error ? err.message : String(err), 0);
  }
}
function handleWorkerMessage(message, state) {
  switch (message.type) {
    case "chunkLoad":
      state.mirror.applyChunkLoad(message);
      return null;
    case "chunkUnload":
      state.mirror.applyChunkUnload(message);
      return null;
    case "blockUpdate":
      state.mirror.applyBlockUpdate(message);
      return null;
    case "cacheChunk":
      state.cachedWorld.putChunk(message);
      return null;
    case "cacheChunkEvict":
      state.cachedWorld.evictChunk(message.chunkX, message.chunkZ);
      return null;
    case "cacheRegionEvict":
      state.cachedWorld.evictRegion(message.regionX, message.regionZ);
      return null;
    case "cacheRegionLoad": {
      if (state.cachedWorld.getRegion(message.regionX, message.regionZ) !== null) {
        return null;
      }
      const region = new CachedRegion(
        message.regionX,
        message.regionZ,
        state.cachedWorld.getDimension(),
        state.settings
      );
      region.load(message.cacheDirectory);
      for (const chunk of region.allChunks()) {
        state.cachedWorld.putCachedChunk(chunk);
      }
      return null;
    }
    case "search":
      return handleSearchRequest(message, state);
    case "scan":
      return handleScanRequest(message, state);
    case "cancel":
      return null;
  }
}
var port = parentPort;
if (port !== null) {
  const init = workerData;
  const pending = [];
  let handler = null;
  port.on("message", (raw) => {
    const message = raw;
    if (handler === null) {
      pending.push(message);
    } else {
      handler(message);
    }
  });
  void (async () => {
    if (init.workerSetupModule !== void 0) {
      await import(init.workerSetupModule);
    }
    const state = {
      mirror: new WorldMirror(init.minY, init.height),
      cachedWorld: new MirrorCachedWorld(init.dimension),
      settings: new Settings(),
      postMessage: (message) => port.postMessage(message)
    };
    port.postMessage({ type: "ready" });
    handler = (message) => {
      const result = handleWorkerMessage(message, state);
      if (result !== null) {
        port.postMessage(result);
      }
    };
    for (const message of pending.splice(0)) {
      handler(message);
    }
  })().catch((error) => {
    setTimeout(() => {
      throw error;
    }, 0);
  });
}
export {
  createCalculationContext,
  handleSearchRequest,
  handleWorkerMessage
};
//# sourceMappingURL=pathWorker.mjs.map