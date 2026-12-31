import { Vec3 } from 'vec3';
export { Vec3 } from 'vec3';
import { EventEmitter } from 'node:events';
import { Bot, Plugin } from 'mineflayer';

declare class DirectionAxis {
    static readonly X: DirectionAxis;
    static readonly Y: DirectionAxis;
    static readonly Z: DirectionAxis;
    private static readonly VALUES;
    readonly name: string;
    private constructor();
    getName(): string;
    isVertical(): boolean;
    isHorizontal(): boolean;
    choose(x: number, y: number, z: number): number;
    toString(): string;
    static values(): readonly DirectionAxis[];
    static byName(name: string): DirectionAxis | null;
}
declare class Direction {
    static readonly DOWN: Direction;
    static readonly UP: Direction;
    static readonly NORTH: Direction;
    static readonly SOUTH: Direction;
    static readonly WEST: Direction;
    static readonly EAST: Direction;
    static readonly Axis: typeof DirectionAxis;
    private static readonly VALUES;
    private static readonly BY_2D_DATA;
    readonly name: string;
    private readonly data3D;
    private readonly oppositeData;
    private readonly stepX;
    private readonly stepY;
    private readonly stepZ;
    private constructor();
    getName(): string;
    getStepX(): number;
    getStepY(): number;
    getStepZ(): number;
    getOpposite(): Direction;
    get3DDataValue(): number;
    get2DDataValue(): number;
    getAxis(): Direction.Axis;
    getClockWise(): Direction;
    getCounterClockWise(): Direction;
    getUnitVec3i(): BlockPos;
    toString(): string;
    static values(): readonly Direction[];
    static byName(name: string): Direction | null;
    /** Mirrors Java's enum `valueOf` (case-sensitive constant name). */
    static valueOf(name: string): Direction;
    static from3DDataValue(value: number): Direction;
    static from2DDataValue(value: number): Direction;
    /**
     * Mirrors net.minecraft.core.Direction#fromYRot: the horizontal direction an entity with the
     * given yaw (Minecraft Notchian degrees) is facing.
     */
    static fromYRot(yRot: number): Direction;
}
declare namespace Direction {
    type Axis = DirectionAxis;
}

declare class BlockPos {
    static readonly ZERO: BlockPos;
    readonly x: number;
    readonly y: number;
    readonly z: number;
    constructor(x: number, y: number, z: number);
    constructor(pos: BlockPos);
    static fromVec3(v: Vec3): BlockPos;
    static asLong(x: number, y: number, z: number): bigint;
    static fromLong(packed: bigint): BlockPos;
    getX(): number;
    getY(): number;
    getZ(): number;
    above(n?: number): BlockPos;
    below(n?: number): BlockPos;
    north(n?: number): BlockPos;
    south(n?: number): BlockPos;
    east(n?: number): BlockPos;
    west(n?: number): BlockPos;
    offset(x: number, y: number, z: number): BlockPos;
    offset(vec: BlockPos): BlockPos;
    subtract(vec: BlockPos): BlockPos;
    relative(dir: Direction, n?: number): BlockPos;
    cross(vec: BlockPos): BlockPos;
    distSqr(other: BlockPos): number;
    getCenter(): Vec3;
    immutable(): BlockPos;
    asLong(): bigint;
    equals(o: BlockPos): boolean;
    toString(): string;
}

/**
 * A better BlockPos that has fewer hash collisions (and slightly more performant offsets)
 *
 * Is it really faster to subclass BlockPos and calculate a hash in the constructor like this, taking everything into account?
 * Yes. 20% faster actually. It's called BETTER BlockPos for a reason.
 */
declare class BetterBlockPos extends BlockPos {
    static readonly ORIGIN: BetterBlockPos;
    constructor(x: number, y: number, z: number);
    constructor(pos: BlockPos);
    /**
     * Like constructor but returns null if pos is null, good if you just need to possibly censor coordinates
     */
    static from(pos: BlockPos | null): BetterBlockPos | null;
    static longHash(pos: BetterBlockPos): bigint;
    static longHash(x: number, y: number, z: number): bigint;
    private static longHashRaw;
    equals(o: BlockPos): boolean;
    above(n?: number): BetterBlockPos;
    below(n?: number): BetterBlockPos;
    relative(dir: Direction, dist?: number): BetterBlockPos;
    north(n?: number): BetterBlockPos;
    south(n?: number): BetterBlockPos;
    east(n?: number): BetterBlockPos;
    west(n?: number): BetterBlockPos;
    distanceSq(to: BetterBlockPos): number;
    distanceTo(to: BetterBlockPos): number;
    toString(): string;
    static serializeToLong(x: number, y: number, z: number): bigint;
    static deserializeFromLong(serialized: bigint): BetterBlockPos;
}

/**
 * @author Brady
 * @since 9/25/2018
 */
declare class Rotation {
    /** The yaw angle of this Rotation */
    private readonly yaw;
    /** The pitch angle of this Rotation */
    private readonly pitch;
    constructor(yaw: number, pitch: number);
    /**
     * @return The yaw of this rotation
     */
    getYaw(): number;
    /**
     * @return The pitch of this rotation
     */
    getPitch(): number;
    /**
     * Adds the yaw/pitch of the specified rotations to this
     * rotation's yaw/pitch, and returns the result.
     */
    add(other: Rotation): Rotation;
    /**
     * Subtracts the yaw/pitch of the specified rotations from this
     * rotation's yaw/pitch, and returns the result.
     */
    subtract(other: Rotation): Rotation;
    /**
     * @return A copy of this rotation with the pitch clamped
     */
    clamp(): Rotation;
    /**
     * @return A copy of this rotation with the yaw normalized
     */
    normalize(): Rotation;
    /**
     * @return A copy of this rotation with the pitch clamped and the yaw normalized
     */
    normalizeAndClamp(): Rotation;
    withYaw(yaw: number): Rotation;
    withPitch(pitch: number): Rotation;
    /**
     * Is really close to
     *
     * @param other another rotation
     * @return are they really close
     */
    isReallyCloseTo(other: Rotation): boolean;
    yawIsReallyClose(other: Rotation): boolean;
    equals(o: Rotation): boolean;
    /**
     * Clamps the specified pitch value between -90 and 90.
     *
     * @param pitch The input pitch
     * @return The clamped pitch
     */
    static clampPitch(pitch: number): number;
    /**
     * Normalizes the specified yaw value between -180 and 180.
     *
     * @param yaw The input yaw
     * @return The normalized yaw
     */
    static normalizeYaw(yaw: number): number;
    /**
     * Gets the distance between a starting yaw and an offset yaw.
     * Distance can be negative if the offset yaw is behind of the starting yaw.
     *
     * @param yaw The initial yaw
     * @param offsetYaw The offset yaw
     * @return The distance between the yaws
     */
    static yawDistanceFromOffset(yaw: number, offsetYaw: number): number;
    toString(): string;
}

declare class AABB {
    readonly minX: number;
    readonly minY: number;
    readonly minZ: number;
    readonly maxX: number;
    readonly maxY: number;
    readonly maxZ: number;
    constructor(minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number);
    intersects(other: AABB): boolean;
    contains(x: number, y: number, z: number): boolean;
    getCenter(): Vec3;
    /** Vanilla AABB#inflate(dx, dy, dz) (with Java's one-argument and Vec3 overloads). */
    inflate(dx: number, dy?: number, dz?: number): AABB;
    inflate(vec: Vec3): AABB;
    /** Vanilla AABB#expandTowards: directional swept volume that handles negative motion. */
    expandTowards(x: number, y: number, z: number): AABB;
    expandTowards(vec: Vec3): AABB;
    /** Vanilla AABB#move. */
    move(x: number, y: number, z: number): AABB;
    move(vec: Vec3): AABB;
    /** Value equality matching Java AABB#equals (for SolverContext comparison). */
    equals(other: AABB): boolean;
}

interface ItemLike {
    readonly type: number;
    readonly name: string;
    readonly count: number;
    readonly nbt?: unknown;
    readonly enchantments?: readonly {
        name: string;
        level: number;
    }[];
    isEmpty(): boolean;
    /** Damage taken (vanilla ItemStack#getDamageValue); 0 when the item has no durability. */
    getDamageValue?(): number;
    /** Max durability (vanilla ItemStack#getMaxDamage); 0 when the item has no durability. */
    getMaxDamage?(): number;
    /**
     * Vanilla ItemStack#get(DataComponents): component data by name (e.g. 'fireworks').
     * Adapters over 1.21.4 component-based item stacks expose the parsed component data;
     * items that do not have the component return undefined.
     */
    getComponent?(name: string): unknown;
}
interface InventoryLike {
    readonly items: readonly ItemLike[];
    selected: number;
    readonly offhand: readonly ItemLike[];
    getItem(slot: number): ItemLike;
}
type EquipmentSlot = 'mainhand' | 'offhand' | 'feet' | 'legs' | 'chest' | 'head';
interface FoodDataLike {
    getFoodLevel(): number;
}
interface AbilitiesLike {
    flying: boolean;
    mayfly?: boolean;
    instabuild?: boolean;
}
interface EffectInstanceLike {
    getAmplifier(): number;
}
/**
 * Effect identifiers are the mineflayer/minecraft-data effect names
 * (e.g. 'haste', 'mining_fatigue', 'jump_boost', 'slow_falling', 'levitation',
 * 'dolphins_grace', 'conduit_power'), matching the MobEffects constants used
 * upstream.
 */
interface PlayerLike {
    /** Vanilla Entity#getId; used to match attached firework rockets. */
    getId?(): number;
    position(): Vec3;
    getX(): number;
    getY(): number;
    getZ(): number;
    getDeltaMovement(): Vec3;
    onGround(): boolean;
    isInWater(): boolean;
    isInLava(): boolean;
    isSwimming(): boolean;
    isUnderWater(): boolean;
    isFallFlying(): boolean;
    isCrouching(): boolean;
    isSprinting(): boolean;
    setSprinting(sprinting: boolean): void;
    getYRot(): number;
    getXRot(): number;
    /** Vanilla LivingEntity#getYHeadRot; adapters without separate head yaw fall back to getYRot. */
    getYHeadRot?(): number;
    setYRot(yRot: number): void;
    setXRot(xRot: number): void;
    yRotO: number;
    xRotO: number;
    getEyeHeight(pose?: string): number;
    getEyePosition(partialTicks?: number): Vec3;
    getFoodData(): FoodDataLike;
    getAirSupply(): number;
    getMaxAirSupply(): number;
    getAbilities(): AbilitiesLike;
    getInventory(): InventoryLike;
    onClimbable(): boolean;
    isInWall(): boolean;
    getBoundingBox(): AABB;
    getFluidHeight(fluid: string): number;
    horizontalCollision: boolean;
    /** Vanilla LivingEntity#verticalCollision (optional for fakes). */
    verticalCollision?: boolean;
    blockPosition(): BlockPos;
    getBlockX(): number;
    getBlockY(): number;
    getBlockZ(): number;
    hasEffect(effect: string): boolean;
    getEffect(effect: string): EffectInstanceLike | null;
    getAttributeValue(attribute: string): number;
    /** Vanilla LocalPlayer#getSpeed: MOVEMENT_SPEED attribute value, including the sprinting boost. */
    getSpeed(): number;
    getItemInHand(): ItemLike;
    /** Upstream LocalPlayer#getItemBySlot(EquipmentSlot); adapters supply armor/offhand equipment. */
    getItemBySlot?(slot: EquipmentSlot): ItemLike | null;
    isHandsBusy(): boolean;
    swing(): void;
    isCreative(): boolean;
    inventoryMenu: {
        containerId: number;
    };
    containerMenu: {
        containerId: number;
    };
    /** Entity#getId, used to compare the player entity against world entities. */
    getId?(): number;
    isAlive?(): boolean;
    isSpectator?(): boolean;
}

interface EntityLike {
    readonly position: Vec3;
    getX(): number;
    getY(): number;
    getZ(): number;
    blockPosition(): BlockPos;
    getEyePosition(partialTicks?: number): Vec3;
    getEyeHeight(pose?: string): number;
    getBoundingBox(): AABB;
    getName(): string;
    /**
     * Optional adapter classification adapting `entity instanceof net.minecraft.world.entity.Mob`
     * (hostile and passive mobs; excludes players, items, projectiles, vehicles and immobile
     * entities). Mineflayer adapters map the minecraft-data entity category/type here; return
     * undefined when the adapter cannot classify the entity so callers can fall back to names.
     */
    isMob?(): boolean | undefined;
    /**
     * Optional adapter hook adapting EnderMan#isCreepy() (mineflayer stores the 1.21.4 `creepy`
     * metadata entry at index 17). undefined when the adapter has no metadata for the entity.
     */
    isCreepy?(): boolean | undefined;
    /** Registry id of this entity's type (vanilla EntityType key), e.g. "minecraft:zombie". */
    getType?(): string;
    /** Adapter category (mineflayer entity.kind, e.g. "Hostile mobs"); optional. */
    getCategory?(): string | undefined;
    /** Mirrors `entity instanceof LivingEntity` (players and mobs). */
    isLiving?(): boolean;
    isSneaking?(): boolean;
    getWidth?(): number;
    getHeight?(): number;
    /** Entity#isAlive; adapters supply it, minimal test doubles default to alive. */
    isAlive?(): boolean;
    onGround?(): boolean;
    distanceToSqr?(other: EntityLike | PlayerLike): number;
    equals?(other: unknown): boolean;
    getId?(): number;
    /** ItemEntity#getItem; present on dropped item entities only (null otherwise). */
    getItem?(): ItemLike | null;
    isSpectator?(): boolean;
    /** Vanilla ArmorStand#isMarker() (DATA_CLIENT_FLAGS bit 0x10): marker armor stands do not block building. */
    isMarker?(): boolean;
    /** Vanilla Entity#tickCount when the adapter tracks it. */
    getTickCount?(): number | null;
    /**
     * For firework rocket entities: the entity id this rocket is attached to (vanilla
     * FireworkRocketEntity#getBoostedEntity), or null when not attached.
     */
    getAttachedToTargetId?(): number | null;
}

declare enum HitResultType {
    MISS = "MISS",
    BLOCK = "BLOCK",
    ENTITY = "ENTITY"
}
interface HitResult {
    getType(): HitResultType;
}
declare class BlockHitResult implements HitResult {
    private readonly location;
    private readonly direction;
    private readonly blockPos;
    private readonly inside;
    private readonly miss;
    constructor(location: Vec3, direction: Direction, blockPos: BlockPos, inside?: boolean, miss?: boolean);
    getType(): HitResultType;
    getLocation(): Vec3;
    getDirection(): Direction;
    getBlockPos(): BlockPos;
    isInside(): boolean;
    isMiss(): boolean;
}

interface WorldBorderLike {
    getMinX(): number;
    getMaxX(): number;
    getMinZ(): number;
    getMaxZ(): number;
}

/** Java type names as exposed by SettingsUtil.settingTypeToString. */
type SettingType = "Boolean" | "List<Block>" | "Integer" | "Double" | "List<Item>" | "Map<Block, List<Block>>" | "List<String>" | "Float" | "Long" | "String" | "Vec3i" | "Rotation" | "Mirror" | "Consumer<Component>" | "BiConsumer<String, Boolean>" | "BiConsumer<Component, Component>" | "Color" | "Block" | "Item";
type SchematicRotation = 'NONE' | 'CLOCKWISE_90' | 'CLOCKWISE_180' | 'COUNTERCLOCKWISE_90';
type SchematicMirror = 'NONE' | 'LEFT_RIGHT' | 'FRONT_BACK';
/** Mirrors java.awt.Color immutable RGB value. */
declare class Color {
    readonly r: number;
    readonly g: number;
    readonly b: number;
    static readonly RED: Color;
    static readonly MAGENTA: Color;
    static readonly GREEN: Color;
    static readonly BLUE: Color;
    static readonly CYAN: Color;
    static readonly BLACK: Color;
    static readonly ORANGE: Color;
    constructor(r: number, g: number, b: number);
    getRed(): number;
    getGreen(): number;
    getBlue(): number;
    toString(): string;
}
/** Mirrors net.minecraft.core.Vec3i for the settings that use it (buildRepeat). */
declare class Vec3i {
    readonly x: number;
    readonly y: number;
    readonly z: number;
    constructor(x: number, y: number, z: number);
    getX(): number;
    getY(): number;
    getZ(): number;
    toString(): string;
}
interface SettingOptions<T> {
    validator?: (v: T) => boolean;
    consumer?: (v: T) => void;
    javaOnly?: boolean;
}
declare class Setting<T> {
    private _value;
    readonly defaultValue: T;
    readonly description: string;
    private readonly _validator?;
    private readonly _consumer?;
    private readonly _javaOnly;
    constructor(value: T, description?: string, opts?: SettingOptions<T>);
    get value(): T;
    set value(newValue: T);
    /** Deprecated upstream; use .value directly. */
    get(): T;
    getName(): string;
    getType(): SettingType;
    isJavaOnly(): boolean;
    /** Reset this setting to its default value. */
    reset(): void;
    toString(): string;
}
/**
 * Baritone's settings. Settings apply to all Baritone instances.
 *
 * @author leijurv
 */
declare class Settings {
    /** Allow Baritone to break blocks */
    readonly allowBreak: Setting<boolean>;
    /** Blocks that baritone will be allowed to break even with allowBreak set to false */
    readonly allowBreakAnyway: Setting<string[]>;
    /** Allow Baritone to sprint */
    readonly allowSprint: Setting<boolean>;
    /** Allow Baritone to place blocks */
    readonly allowPlace: Setting<boolean>;
    /** Allow Baritone to place blocks in fluid source blocks */
    readonly allowPlaceInFluidsSource: Setting<boolean>;
    /** Allow Baritone to place blocks in flowing fluid */
    readonly allowPlaceInFluidsFlow: Setting<boolean>;
    /** Allow Baritone to move items in your inventory to your hotbar */
    readonly allowInventory: Setting<boolean>;
    /** Wait this many ticks between InventoryBehavior moving inventory items */
    readonly ticksBetweenInventoryMoves: Setting<number>;
    /** Come to a halt before doing any inventory moves. Intended for anticheat such as 2b2t */
    readonly inventoryMoveOnlyIfStationary: Setting<boolean>;
    /** Disable baritone's auto-tool at runtime, but still assume that another mod will provide auto tool functionality
  <p>
  Specifically, path calculation will still assume that an auto tool will run at execution time, even though
  Baritone itself will not do that. */
    readonly assumeExternalAutoTool: Setting<boolean>;
    /** Automatically select the best available tool */
    readonly autoTool: Setting<boolean>;
    /** It doesn't actually take twenty ticks to place a block, this cost is so high
  because we want to generally conserve blocks which might be limited.
  <p>
  Decrease to make Baritone more often consider paths that would require placing blocks */
    readonly blockPlacementPenalty: Setting<number>;
    /** This is just a tiebreaker to make it less likely to break blocks if it can avoid it.
  For example, fire has a break cost of 0, this makes it nonzero, so all else being equal
  it will take an otherwise equivalent route that doesn't require it to put out fire. */
    readonly blockBreakAdditionalPenalty: Setting<number>;
    /** Additional penalty for hitting the space bar (ascend, diagonal ascend, pillar, or parkour) because it uses hunger */
    readonly jumpPenalty: Setting<number>;
    /** Walking on water uses up hunger really quick, so penalize it */
    readonly walkOnWaterOnePenalty: Setting<number>;
    /** Additional path cost for any movement that enters, stays in, or leaves a water block.
  0 preserves upstream behavior. Set it very high (e.g. 1000000) to strongly prefer dry routes while still allowing water when no dry route exists.
  Values above 500000 are capped to 500000 so one penalized movement stays below the COST_INF sentinel. */
    readonly waterPathCost: Setting<number>;
    /** Don't allow breaking blocks next to liquids.
  <p>
  Enable if you have mods adding custom fluid physics. */
    readonly strictLiquidCheck: Setting<boolean>;
    /** Allow Baritone to fall arbitrary distances and place a water bucket beneath it.
  Reliability: questionable. */
    readonly allowWaterBucketFall: Setting<boolean>;
    /** Allow Baritone to assume it can walk on still water just like any other block.
  This functionality is assumed to be provided by a separate library that might have imported Baritone.
  <p>
  Note: This will prevent some usage of the frostwalker enchantment, like pillaring up from water. */
    readonly assumeWalkOnWater: Setting<boolean>;
    /** If you have Fire Resistance and Jesus then I guess you could turn this on lol */
    readonly assumeWalkOnLava: Setting<boolean>;
    /** Assume step functionality; don't jump on an Ascend. */
    readonly assumeStep: Setting<boolean>;
    /** Assume safe walk functionality; don't sneak on a backplace traverse.
  <p>
  Warning: if you do something janky like sneak-backplace from an ender chest, if this is true
  it won't sneak right click, it'll just right click, which means it'll open the chest instead of placing
  against it. That's why this defaults to off. */
    readonly assumeSafeWalk: Setting<boolean>;
    /** If true, parkour is allowed to make jumps when standing on blocks at the maximum height, so player feet is y=256
  <p>
  Defaults to false because this fails on constantiam. Please let me know if this is ever disabled. Please. */
    readonly allowJumpAtBuildLimit: Setting<boolean>;
    /** Just here so mods that use the API don't break. Does nothing. */
    readonly allowJumpAt256: Setting<boolean>;
    /** This should be monetized it's so good
  <p>
  Defaults to true, but only actually takes effect if allowParkour is also true */
    readonly allowParkourAscend: Setting<boolean>;
    /** Allow descending diagonally
  <p>
  Safer than allowParkour yet still slightly unsafe, can make contact with unchecked adjacent blocks, so it's unsafe in the nether.
  <p>
  For a generic "take some risks" mode I'd turn on this one, parkour, and parkour place. */
    readonly allowDiagonalDescend: Setting<boolean>;
    /** Allow diagonal ascending
  <p>
  Actually pretty safe, much safer than diagonal descend tbh */
    readonly allowDiagonalAscend: Setting<boolean>;
    /** Allow mining the block directly beneath its feet
  <p>
  Turn this off to force it to make more staircases and less shafts */
    readonly allowDownward: Setting<boolean>;
    /** Blocks that Baritone is allowed to place (as throwaway, for sneak bridging, pillaring, etc.) */
    readonly acceptableThrowawayItems: Setting<string[]>;
    /** Blocks that Baritone will attempt to avoid (Used in avoidance) */
    readonly blocksToAvoid: Setting<string[]>;
    /** Blocks that Baritone is not allowed to break */
    readonly blocksToDisallowBreaking: Setting<string[]>;
    /** blocks that baritone shouldn't break, but can if it needs to. */
    readonly blocksToAvoidBreaking: Setting<string[]>;
    /** this multiplies the break speed, if set above 1 it's "encourage breaking" instead */
    readonly avoidBreakingMultiplier: Setting<number>;
    /** A list of blocks to be treated as if they're air.
  <p>
  If a schematic asks for air at a certain position, and that position currently contains a block on this list, it will be treated as correct. */
    readonly buildIgnoreBlocks: Setting<string[]>;
    /** A list of blocks to be treated as correct.
  <p>
  If a schematic asks for any block on this list at a certain position, it will be treated as correct, regardless of what it currently is. */
    readonly buildSkipBlocks: Setting<string[]>;
    /** A mapping of blocks to blocks treated as correct in their position
  <p>
  If a schematic asks for a block on this mapping, all blocks on the mapped list will be accepted at that location as well
  <p>
  Syntax same as {@link #buildSubstitutes} */
    readonly buildValidSubstitutes: Setting<Map<string, string[]>>;
    /** A mapping of blocks to blocks to be built instead
  <p>
  If a schematic asks for a block on this mapping, Baritone will place the first placeable block in the mapped list
  <p>
  Usage Syntax:
  <pre>
       sourceblockA->blockToSubstituteA1,blockToSubstituteA2,...blockToSubstituteAN,sourceBlockB->blockToSubstituteB1,blockToSubstituteB2,...blockToSubstituteBN,...sourceBlockX->blockToSubstituteX1,blockToSubstituteX2...blockToSubstituteXN
  </pre>
  Example:
  <pre>
      stone->cobblestone,andesite,oak_planks->birch_planks,acacia_planks,glass
  </pre> */
    readonly buildSubstitutes: Setting<Map<string, string[]>>;
    /** A list of blocks to become air
  <p>
  If a schematic asks for a block on this list, only air will be accepted at that location (and nothing on buildIgnoreBlocks) */
    readonly okIfAir: Setting<string[]>;
    /** If this is true, the builder will treat all non-air blocks as correct. It will only place new blocks. */
    readonly buildIgnoreExisting: Setting<boolean>;
    /** If this is true, the builder will ignore directionality of certain blocks like glazed terracotta. */
    readonly buildIgnoreDirection: Setting<boolean>;
    /** A list of names of block properties the builder will ignore. */
    readonly buildIgnoreProperties: Setting<string[]>;
    /** If this setting is true, Baritone will never break a block that is adjacent to an unsupported falling block.
  <p>
  I.E. it will never trigger cascading sand / gravel falls */
    readonly avoidUpdatingFallingBlocks: Setting<boolean>;
    /** Enables some more advanced vine features. They're honestly just gimmicks and won't ever be needed in real
  pathing scenarios. And they can cause Baritone to get trapped indefinitely in a strange scenario.
  <p>
  Almost never turn this on lol */
    readonly allowVines: Setting<boolean>;
    /** Slab behavior is complicated, disable this for higher path reliability. Leave enabled if you have bottom slabs
  everywhere in your base. */
    readonly allowWalkOnBottomSlab: Setting<boolean>;
    /** You know what it is
  <p>
  But it's very unreliable and falls off when cornering like all the time so.
  <p>
  It also overshoots the landing pretty much always (making contact with the next block over), so be careful */
    readonly allowParkour: Setting<boolean>;
    /** Actually pretty reliable.
  <p>
  Doesn't make it any more dangerous compared to just normal allowParkour th */
    readonly allowParkourPlace: Setting<boolean>;
    /** For example, if you have Mining Fatigue or Haste, adjust the costs of breaking blocks accordingly. */
    readonly considerPotionEffects: Setting<boolean>;
    /** Sprint and jump a block early on ascends wherever possible */
    readonly sprintAscends: Setting<boolean>;
    /** Sprint jump in 1x2 corridors and whenever walking under a low ceiling, bonking our head on it.
  <p>
  The sprint jump speed boost applies before we hit the ceiling, making this faster than just sprinting. */
    readonly headHitters: Setting<boolean>;
    /** Also sprint jump under low ceilings on flat diagonal movements when {@link #headHitters} is enabled.
  Enabled by default. Disable this to limit head hitters to straight movements. */
    readonly headHittersDiagonal: Setting<boolean>;
    /** Sprint jump along straight stretches of path, up single block steps and down small hills. Every jump is simulated
  first and only happens if it lands back on the path without fall damage. */
    readonly sprintJumping: Setting<boolean>;
    /** Also sprint jump along flat diagonal stretches of path when {@link #sprintJumping} is enabled. */
    readonly sprintJumpingDiagonals: Setting<boolean>;
    /** If we overshoot a traverse and end up one block beyond the destination, mark it as successful anyway.
  <p>
  This helps with speed exceeding 20m/s */
    readonly overshootTraverse: Setting<boolean>;
    /** When breaking blocks for a movement, wait until all falling blocks have settled before continuing */
    readonly pauseMiningForFallingBlocks: Setting<boolean>;
    /** How many ticks between right clicks are allowed. Default in game is 4 */
    readonly rightClickSpeed: Setting<number>;
    /** How many degrees to randomize the yaw every tick. Set to 0 to disable */
    readonly randomLooking113: Setting<number>;
    /** Block reach distance */
    readonly blockReachDistance: Setting<number>;
    /** How many ticks between breaking a block and starting to break the next block. Default in game is 6 ticks.
  Values under 1 will be clamped. The delay only applies to non-instant (1-tick) breaks. */
    readonly blockBreakSpeed: Setting<number>;
    /** How many degrees to randomize the pitch and yaw every tick. Set to 0 to disable */
    readonly randomLooking: Setting<number>;
    /** This is the big A* setting.
  As long as your cost heuristic is an *underestimate*, it's guaranteed to find you the best path.
  3.5 is always an underestimate, even if you are sprinting.
  If you're walking only (with allowSprint off) 4.6 is safe.
  Any value below 3.5 is never worth it. It's just more computation to find the same path, guaranteed.
  (specifically, it needs to be strictly slightly less than ActionCosts.WALK_ONE_BLOCK_COST, which is about 3.56)
  <p>
  Setting it at 3.57 or above with sprinting, or to 4.64 or above without sprinting, will result in
  faster computation, at the cost of a suboptimal path. Any value above the walk / sprint cost will result
  in it going straight at its goal, and not investigating alternatives, because the combined cost / heuristic
  metric gets better and better with each block, instead of slightly worse.
  <p>
  Finding the optimal path is worth it, so it's the default. */
    readonly costHeuristic: Setting<number>;
    /** The maximum number of times it will fetch outside loaded or cached chunks before assuming that
  pathing has reached the end of the known area, and should therefore stop. */
    readonly pathingMaxChunkBorderFetch: Setting<number>;
    /** Set to 1.0 to effectively disable this feature
  
  @see <a href="https://github.com/cabaletta/baritone/issues/18">Issue #18</a> */
    readonly backtrackCostFavoringCoefficient: Setting<number>;
    /** Toggle the following 4 settings
  <p>
  They have a noticeable performance impact, so they default off
  <p>
  Specifically, building up the avoidance map on the main thread before pathing starts actually takes a noticeable
  amount of time, especially when there are a lot of mobs around, and your game jitters for like 200ms while doing so */
    readonly avoidance: Setting<boolean>;
    /** Set to 1.0 to effectively disable this feature
  <p>
  Set below 1.0 to go out of your way to walk near mob spawners */
    readonly mobSpawnerAvoidanceCoefficient: Setting<number>;
    /** Distance to avoid mob spawners. */
    readonly mobSpawnerAvoidanceRadius: Setting<number>;
    /** Set to 1.0 to effectively disable this feature
  <p>
  Set below 1.0 to go out of your way to walk near mobs */
    readonly mobAvoidanceCoefficient: Setting<number>;
    /** Distance to avoid mobs. */
    readonly mobAvoidanceRadius: Setting<number>;
    /** When running a goto towards a container block (chest, ender chest, furnace, etc),
  right click and open it once you arrive. */
    readonly rightClickContainerOnArrival: Setting<boolean>;
    /** When running a goto towards a nether portal block, walk all the way into the portal
  instead of stopping one block before. */
    readonly enterPortal: Setting<boolean>;
    /** Don't repropagate cost improvements below 0.01 ticks. They're all just floating point inaccuracies,
  and there's no point. */
    readonly minimumImprovementRepropagation: Setting<boolean>;
    /** After calculating a path (potentially through cached chunks), artificially cut it off to just the part that is
  entirely within currently loaded chunks. Improves path safety because cached chunks are heavily simplified.
  <p>
  This is much safer to leave off now, and makes pathing more efficient. More explanation in the issue.
  
  @see <a href="https://github.com/cabaletta/baritone/issues/114">Issue #114</a> */
    readonly cutoffAtLoadBoundary: Setting<boolean>;
    /** If a movement's cost increases by more than this amount between calculation and execution (due to changes
  in the environment / world), cancel and recalculate */
    readonly maxCostIncrease: Setting<number>;
    /** Stop 5 movements before anything that made the path COST_INF.
  For example, if lava has spread across the path, don't walk right up to it then recalculate, it might
  still be spreading lol */
    readonly costVerificationLookahead: Setting<number>;
    /** Static cutoff factor. 0.9 means cut off the last 10% of all paths, regardless of chunk load state */
    readonly pathCutoffFactor: Setting<number>;
    /** Only apply static cutoff for paths of at least this length (in terms of number of movements) */
    readonly pathCutoffMinimumLength: Setting<number>;
    /** Start planning the next path once the remaining movements tick estimates sum up to less than this value */
    readonly planningTickLookahead: Setting<number>;
    /** Default size of the Long2ObjectOpenHashMap used in pathing */
    readonly pathingMapDefaultSize: Setting<number>;
    /** Load factor coefficient for the Long2ObjectOpenHashMap used in pathing
  <p>
  Decrease for faster map operations, but higher memory usage */
    readonly pathingMapLoadFactor: Setting<number>;
    /** How far are you allowed to fall onto solid ground (without a water bucket)?
  3 won't deal any damage. But if you just want to get down the mountain quickly and you have
  Feather Falling IV, you might set it a bit higher, like 4 or 5. */
    readonly maxFallHeightNoWater: Setting<number>;
    /** How far are you allowed to fall onto solid ground (with a water bucket)?
  It's not that reliable, so I've set it below what would kill an unarmored player (23) */
    readonly maxFallHeightBucket: Setting<number>;
    /** Is it okay to sprint through a descend followed by a diagonal?
  The player overshoots the landing, but not enough to fall off. And the diagonal ensures that there isn't
  lava or anything that's !canWalkInto in that space, so it's technically safe, just a little sketchy.
  <p>
  Note: this is *not* related to the allowDiagonalDescend setting, that is a completely different thing. */
    readonly allowOvershootDiagonalDescend: Setting<boolean>;
    /** If your goal is a GoalBlock in an unloaded chunk, assume it's far enough away that the Y coord
  doesn't matter yet, and replace it with a GoalXZ to the same place before calculating a path.
  Once a segment ends within chunk load range of the GoalBlock, it will go back to normal behavior
  of considering the Y coord. The reasoning is that if your X and Z are 10,000 blocks away,
  your Y coordinate's accuracy doesn't matter at all until you get much much closer. */
    readonly simplifyUnloadedYCoord: Setting<boolean>;
    /** Whenever a block changes, repack the whole chunk that it's in */
    readonly repackOnAnyBlockChange: Setting<boolean>;
    /** If a movement takes this many ticks more than its initial cost estimate, cancel it */
    readonly movementTimeoutTicks: Setting<number>;
    /** Pathing ends after this amount of time, but only if a path has been found
  <p>
  If no valid path (length above the minimum) has been found, pathing continues up until the failure timeout */
    readonly primaryTimeoutMS: Setting<number>;
    /** Pathing can never take longer than this, even if that means failing to find any path at all */
    readonly failureTimeoutMS: Setting<number>;
    /** Planning ahead while executing a segment ends after this amount of time, but only if a path has been found
  <p>
  If no valid path (length above the minimum) has been found, pathing continues up until the failure timeout */
    readonly planAheadPrimaryTimeoutMS: Setting<number>;
    /** Planning ahead while executing a segment can never take longer than this, even if that means failing to find any path at all */
    readonly planAheadFailureTimeoutMS: Setting<number>;
    /** For debugging, consider nodes much much slower */
    readonly slowPath: Setting<boolean>;
    /** Milliseconds between each node */
    readonly slowPathTimeDelayMS: Setting<number>;
    /** The alternative timeout number when slowPath is on */
    readonly slowPathTimeoutMS: Setting<number>;
    /** allows baritone to save bed waypoints when interacting with beds */
    readonly doBedWaypoints: Setting<boolean>;
    /** allows baritone to save death waypoints */
    readonly doDeathWaypoints: Setting<boolean>;
    /** The big one. Download all chunks in simplified 2-bit format and save them for better very-long-distance pathing. */
    readonly chunkCaching: Setting<boolean>;
    /** On save, delete from RAM any cached regions that are more than 1024 blocks away from the player
  <p>
  Temporarily disabled
  <p>
  Temporarily reenabled
  
  @see <a href="https://github.com/cabaletta/baritone/issues/248">Issue #248</a> */
    readonly pruneRegionsFromRAM: Setting<boolean>;
    /** The chunk packer queue can never grow to larger than this, if it does, the oldest chunks are discarded
  <p>
  The newest chunks are kept, so that if you're moving in a straight line quickly then stop, your immediate render distance is still included */
    readonly chunkPackerQueueMaxSize: Setting<number>;
    /** Fill in blocks behind you */
    readonly backfill: Setting<boolean>;
    /** Shows popup message in the upper right corner, similarly to when you make an advancement */
    readonly logAsToast: Setting<boolean>;
    /** Print all the debug messages to chat */
    readonly chatDebug: Setting<boolean>;
    /** Allow chat based control of Baritone. Most likely should be disabled when Baritone is imported for use in
  something else */
    readonly chatControl: Setting<boolean>;
    /** Some clients like Impact try to force chatControl to off, so here's a second setting to do it anyway */
    readonly chatControlAnyway: Setting<boolean>;
    /** Render the path */
    readonly renderPath: Setting<boolean>;
    /** Render the path as a line instead of a frickin thingy */
    readonly renderPathAsLine: Setting<boolean>;
    /** Render the goal */
    readonly renderGoal: Setting<boolean>;
    /** Render the goal as a sick animated thingy instead of just a box
  (also controls animation of GoalXZ if {@link #renderGoalXZBeacon} is enabled) */
    readonly renderGoalAnimated: Setting<boolean>;
    /** Render selection boxes */
    readonly renderSelectionBoxes: Setting<boolean>;
    /** Ignore depth when rendering the goal */
    readonly renderGoalIgnoreDepth: Setting<boolean>;
    /** Renders X/Z type Goals with the vanilla beacon beam effect. Combining this with
  {@link #renderGoalIgnoreDepth} will cause strange render clipping. */
    readonly renderGoalXZBeacon: Setting<boolean>;
    /** Ignore depth when rendering the selection boxes (to break, to place, to walk into) */
    readonly renderSelectionBoxesIgnoreDepth: Setting<boolean>;
    /** Ignore depth when rendering the path */
    readonly renderPathIgnoreDepth: Setting<boolean>;
    /** Line width of the path when rendered, in pixels */
    readonly pathRenderLineWidthPixels: Setting<number>;
    /** Line width of the goal when rendered, in pixels */
    readonly goalRenderLineWidthPixels: Setting<number>;
    /** Start fading out the path at 20 movements ahead, and stop rendering it entirely 30 movements ahead.
  Improves FPS. */
    readonly fadePath: Setting<boolean>;
    /** Move without having to force the client-sided rotations */
    readonly freeLook: Setting<boolean>;
    /** Break and place blocks without having to force the client-sided rotations. Requires {@link #freeLook}. */
    readonly blockFreeLook: Setting<boolean>;
    /** Automatically elytra fly without having to force the client-sided rotations. */
    readonly elytraFreeLook: Setting<boolean>;
    /** Forces the client-sided yaw rotation to an average of the last {@link #smoothLookTicks} of server-sided rotations. */
    readonly smoothLook: Setting<boolean>;
    /** Same as {@link #smoothLook} but for elytra flying. */
    readonly elytraSmoothLook: Setting<boolean>;
    /** The number of ticks to average across for {@link #smoothLook}; */
    readonly smoothLookTicks: Setting<number>;
    /** When true, the player will remain with its existing look direction as often as possible.
  Although, in some cases this can get it stuck, hence this setting to disable that behavior. */
    readonly remainWithExistingLookDirection: Setting<boolean>;
    /** Will cause some minor behavioral differences to ensure that Baritone works on anticheats.
  <p>
  At the moment this will silently set the player's rotations when using freeLook so you're not sprinting in
  directions other than forward, which is picken up by more "advanced" anticheats like AAC, but not NCP. */
    readonly antiCheatCompatibility: Setting<boolean>;
    /** Exclusively use cached chunks for pathing
  <p>
  Never turn this on */
    readonly pathThroughCachedOnly: Setting<boolean>;
    /** Continue sprinting while in water */
    readonly sprintInWater: Setting<boolean>;
    /** Actually swim through water instead of bobbing along the bottom of it
  <p>
  Swimming works the same way it does for a player: hold sprint (ctrl) while in water to enter the swim
  state, then steer with yaw and pitch towards the goal. Since sprinting is what keeps the swim state
  alive, this requires {@link #allowSprint} and enough hunger to sprint; without it, baritone falls back
  to the normal walk-on-the-bottom behavior.
  <p>
  Water traversal is also costed at swim speed when this is on, unless depth strider makes walking the
  bottom the faster option. */
    readonly allowSwimming: Setting<boolean>;
    /** When GetToBlockProcess or MineProcess fails to calculate a path, instead of just giving up, mark the closest instance
  of that block as "unreachable" and go towards the next closest. GetToBlock expands this search to the whole "vein"; MineProcess does not.
  This is because MineProcess finds individual impossible blocks (like one block in a vein that has gravel on top then lava, so it can't break)
  Whereas GetToBlock should blacklist the whole "vein" if it can't get to any of them. */
    readonly blacklistClosestOnFailure: Setting<boolean>;
    /** 😎 Render cached chunks as semitransparent. Doesn't work with OptiFine 😭 Rarely randomly crashes, see <a href="https://github.com/cabaletta/baritone/issues/327">this issue</a>.
  <p>
  Can be very useful on servers with low render distance. After enabling, you may need to reload the world in order for it to have an effect
  (e.g. disconnect and reconnect, enter then exit the nether, die and respawn, etc). This may literally kill your FPS and CPU because
  every chunk gets recompiled twice as much as normal, since the cached version comes into range, then the normal one comes from the server for real.
  <p>
  Note that flowing water is cached as AVOID, which is rendered as lava. As you get closer, you may therefore see lava falls being replaced with water falls.
  <p>
  SOLID is rendered as stone in the overworld, netherrack in the nether, and end stone in the end */
    readonly renderCachedChunks: Setting<boolean>;
    /** 0.0f = not visible, fully transparent (instead of setting this to 0, turn off renderCachedChunks)
  1.0f = fully opaque */
    readonly cachedChunksOpacity: Setting<number>;
    /** Whether or not to allow you to run Baritone commands with the prefix */
    readonly prefixControl: Setting<boolean>;
    /** The command prefix for chat control */
    readonly prefix: Setting<string>;
    /** Use a short Baritone prefix [B] instead of [Baritone] when logging to chat */
    readonly shortBaritonePrefix: Setting<boolean>;
    /** Use a modern message tag instead of a prefix when logging to chat */
    readonly useMessageTag: Setting<boolean>;
    /** Echo commands to chat when they are run */
    readonly echoCommands: Setting<boolean>;
    /** Censor coordinates in goals and block positions */
    readonly censorCoordinates: Setting<boolean>;
    /** Censor arguments to ran commands, to hide, for example, coordinates to #goal */
    readonly censorRanCommands: Setting<boolean>;
    /** Stop using tools just before they are going to break. */
    readonly itemSaver: Setting<boolean>;
    /** Durability to leave on the tool when using itemSaver */
    readonly itemSaverThreshold: Setting<number>;
    /** Always prefer silk touch tools over regular tools. This will not sacrifice speed, but it will always prefer silk
  touch tools over other tools of the same speed. This includes always choosing ANY silk touch tool over your hand. */
    readonly preferSilkTouch: Setting<boolean>;
    /** Don't stop walking forward when you need to break blocks in your way */
    readonly walkWhileBreaking: Setting<boolean>;
    /** When a new segment is calculated that doesn't overlap with the current one, but simply begins where the current segment ends,
  splice it on and make a longer combined path. If this setting is off, any planned segment will not be spliced and will instead
  be the "next path" in PathingBehavior, and will only start after this one ends. Turning this off hurts planning ahead,
  because the next segment will exist even if it's very short.
  
  @see #planningTickLookahead */
    readonly splicePath: Setting<boolean>;
    /** If we are more than 300 movements into the current path, discard the oldest segments, as they are no longer useful */
    readonly maxPathHistoryLength: Setting<number>;
    /** If the current path is too long, cut off this many movements from the beginning. */
    readonly pathHistoryCutoffAmount: Setting<number>;
    /** Rescan for the goal once every 5 ticks.
  Set to 0 to disable. */
    readonly mineGoalUpdateInterval: Setting<number>;
    /** After finding this many instances of the target block in the cache, it will stop expanding outward the chunk search. */
    readonly maxCachedWorldScanCount: Setting<number>;
    /** Mine will not scan for or remember more than this many target locations.
  Note that the number of locations retrieved from cache is additionaly
  limited by {@link #maxCachedWorldScanCount}. */
    readonly mineMaxOreLocationsCount: Setting<number>;
    /** Sets the minimum y level whilst mining - set to 0 to turn off.
  if world has negative y values, subtract the min world height to get the value to put here */
    readonly minYLevelWhileMining: Setting<number>;
    /** Sets the maximum y level to mine ores at. */
    readonly maxYLevelWhileMining: Setting<number>;
    /** This will only allow baritone to mine exposed ores, can be used to stop ore obfuscators on servers that use them. */
    readonly allowOnlyExposedOres: Setting<boolean>;
    /** When allowOnlyExposedOres is enabled this is the distance around to search.
  <p>
  It is recommended to keep this value low, as it dramatically increases calculation times. */
    readonly allowOnlyExposedOresDistance: Setting<number>;
    /** When GetToBlock or non-legit Mine doesn't know any locations for the desired block, explore randomly instead of giving up. */
    readonly exploreForBlocks: Setting<boolean>;
    /** While exploring the world, offset the closest unloaded chunk by this much in both axes.
  <p>
  This can result in more efficient loading, if you set this to the render distance. */
    readonly worldExploringChunkOffset: Setting<number>;
    /** Take the 10 closest chunks, even if they aren't strictly tied for distance metric from origin. */
    readonly exploreChunkSetMinimumSize: Setting<number>;
    /** Attempt to maintain Y coordinate while exploring
  <p>
  -1 to disable */
    readonly exploreMaintainY: Setting<number>;
    /** Replant normal Crops while farming and leave cactus and sugarcane to regrow */
    readonly replantCrops: Setting<boolean>;
    /** Replant nether wart while farming. This setting only has an effect when replantCrops is also enabled */
    readonly replantNetherWart: Setting<boolean>;
    /** Farming will scan for at most this many blocks that can be harvested, planted or bonemealed. */
    readonly farmMaxScanSize: Setting<number>;
    /** Keep the farm process active when crops are present but none are mature
  enough to harvest yet. Disabled by default to preserve legacy behavior. */
    readonly farmWaitForGrowth: Setting<boolean>;
    /** When the cache scan gives less blocks than the maximum threshold (but still above zero), scan the main world too.
  <p>
  Only if you have a beefy CPU and automatically mine blocks that are in cache */
    readonly extendCacheOnThreshold: Setting<boolean>;
    /** Don't consider the next layer in builder until the current one is done */
    readonly buildInLayers: Setting<boolean>;
    /** false = build from bottom to top
  <p>
  true = build from top to bottom */
    readonly layerOrder: Setting<boolean>;
    /** How high should the individual layers be? */
    readonly layerHeight: Setting<number>;
    /** Start building the schematic at a specific layer.
  Can help on larger builds when schematic wants to break things its already built */
    readonly startAtLayer: Setting<number>;
    /** If a layer is unable to be constructed, just skip it. */
    readonly skipFailedLayers: Setting<boolean>;
    /** Only build the selected part of schematics */
    readonly buildOnlySelection: Setting<boolean>;
    /** How far to move before repeating the build. 0 to disable repeating on a certain axis, 0,0,0 to disable entirely */
    readonly buildRepeat: Setting<Vec3i>;
    /** How many times to buildrepeat. -1 for infinite. */
    readonly buildRepeatCount: Setting<number>;
    /** Don't notify schematics that they are moved.
  e.g. replacing will replace the same spots for every repetition
  Mainly for backward compatibility. */
    readonly buildRepeatSneaky: Setting<boolean>;
    /** Allow standing above a block while mining it, in BuilderProcess
  <p>
  Experimental */
    readonly breakFromAbove: Setting<boolean>;
    /** As well as breaking from above, set a goal to up and to the side of all blocks to break.
  <p>
  Never turn this on without also turning on breakFromAbove. */
    readonly goalBreakFromAbove: Setting<boolean>;
    /** Build in map art mode, which makes baritone only care about the top block in each column */
    readonly mapArtMode: Setting<boolean>;
    /** Override builder's behavior to not attempt to correct blocks that are currently water */
    readonly okIfWater: Setting<boolean>;
    /** The set of incorrect blocks can never grow beyond this size */
    readonly incorrectSize: Setting<number>;
    /** Multiply the cost of breaking a block that's correct in the builder's schematic by this coefficient */
    readonly breakCorrectBlockPenaltyMultiplier: Setting<number>;
    /** Multiply the cost of placing a block that's incorrect in the builder's schematic by this coefficient */
    readonly placeIncorrectBlockPenaltyMultiplier: Setting<number>;
    /** When this setting is true, build a schematic with the highest X coordinate being the origin, instead of the lowest */
    readonly schematicOrientationX: Setting<boolean>;
    /** When this setting is true, build a schematic with the highest Y coordinate being the origin, instead of the lowest */
    readonly schematicOrientationY: Setting<boolean>;
    /** When this setting is true, build a schematic with the highest Z coordinate being the origin, instead of the lowest */
    readonly schematicOrientationZ: Setting<boolean>;
    /** Rotates the schematic before building it.
  Possible values are
  <ul>
   <li> NONE - No rotation </li>
   <li> CLOCKWISE_90 - Rotate 90° clockwise </li>
   <li> CLOCKWISE_180 - Rotate 180° clockwise </li>
   <li> COUNTERCLOCKWISE_90 - Rotate 270° clockwise </li>
  </ul> */
    readonly buildSchematicRotation: Setting<SchematicRotation>;
    /** Mirrors the schematic before building it.
  Possible values are
  <ul>
   <li> FRONT_BACK - mirror the schematic along its local x axis </li>
   <li> LEFT_RIGHT - mirror the schematic along its local z axis </li>
  </ul> */
    readonly buildSchematicMirror: Setting<SchematicMirror>;
    /** The fallback used by the build command when no extension is specified. This may be useful if schematics of a
  particular format are used often, and the user does not wish to have to specify the extension with every usage. */
    readonly schematicFallbackExtension: Setting<string>;
    /** Distance to scan every tick for updates. Expanding this beyond player reach distance (i.e. setting it to 6 or above)
  is only necessary in very large schematics where rescanning the whole thing is costly. */
    readonly builderTickScanRadius: Setting<number>;
    /** While mining, should it also consider dropped items of the correct type as a pathing destination. */
    readonly mineScanDroppedItems: Setting<boolean>;
    /** While mining, should it also consider dropped items of the correct type as if they were broken with silk touch as a pathing destination. */
    readonly mineDropsConsiderSilkTouch: Setting<boolean>;
    /** While mining, wait this number of milliseconds after mining an ore to see if it will drop an item
  instead of immediately going onto the next one
  <p>
  Thanks Louca */
    readonly mineDropLoiterDurationMSThanksLouca: Setting<number>;
    /** Trim incorrect positions too far away, helps performance but hurts reliability in very large schematics */
    readonly distanceTrim: Setting<boolean>;
    /** Cancel the current path if the goal has changed, and the path originally ended in the goal but doesn't anymore.
  <p>
  Currently only runs when either MineBehavior or FollowBehavior is active.
  <p>
  For example, if Baritone is doing "mine iron_ore", the instant it breaks the ore (and it becomes air), that location
  is no longer a goal. This means that if this setting is true, it will stop there. If this setting were off, it would
  continue with its path, and walk into that location. The tradeoff is if this setting is true, it mines ores much faster
  since it doesn't waste any time getting into locations that no longer contain ores, but on the other hand, it misses
  some drops, and continues on without ever picking them up.
  <p>
  Also on cosmic prisons this should be set to true since you don't actually mine the ore it just gets replaced with stone. */
    readonly cancelOnGoalInvalidation: Setting<boolean>;
    /** The "axis" command (aka GoalAxis) will go to a axis, or diagonal axis, at this Y level. */
    readonly axisHeight: Setting<number>;
    /** Disconnect from the server upon arriving at your goal */
    readonly disconnectOnArrival: Setting<boolean>;
    /** Disallow MineBehavior from using X-Ray to see where the ores are. Turn this option on to force it to mine "legit"
  where it will only mine an ore once it can actually see it, so it won't do or know anything that a normal player
  couldn't. If you don't want it to look like you're X-Raying, turn this on
  This will always explore, regardless of exploreForBlocks */
    readonly legitMine: Setting<boolean>;
    /** What Y level to go to for legit strip mining */
    readonly legitMineYLevel: Setting<number>;
    /** Magically see ores that are separated diagonally from existing ores. Basically like mining around the ores that it finds
  in case there's one there touching it diagonally, except it checks it un-legit-ly without having the mine blocks to see it.
  You can decide whether this looks plausible or not.
  <p>
  This is disabled because it results in some weird behavior. For example, it can """see""" the top block of a vein of iron_ore
  through a lava lake. This isn't an issue normally since it won't consider anything touching lava, so it just ignores it.
  However, this setting expands that and allows it to see the entire vein so it'll mine under the lava lake to get the iron that
  it can reach without mining blocks adjacent to lava. This really defeats the purpose of legitMine since a player could never
  do that lol, so thats one reason why its disabled */
    readonly legitMineIncludeDiagonals: Setting<boolean>;
    /** When mining block of a certain type, try to mine two at once instead of one.
  If the block above is also a goal block, set GoalBlock instead of GoalTwoBlocks
  If the block below is also a goal block, set GoalBlock to the position one down instead of GoalTwoBlocks */
    readonly forceInternalMining: Setting<boolean>;
    /** Modification to the previous setting, only has effect if forceInternalMining is true
  If true, only apply the previous setting if the block adjacent to the goal isn't air. */
    readonly internalMiningAirException: Setting<boolean>;
    /** The actual GoalNear is set this distance away from the entity you're following
  <p>
  For example, set followOffsetDistance to 5 and followRadius to 0 to always stay precisely 5 blocks north of your follow target. */
    readonly followOffsetDistance: Setting<number>;
    /** The actual GoalNear is set in this direction from the entity you're following. This value is in degrees. */
    readonly followOffsetDirection: Setting<number>;
    /** The radius (for the GoalNear) of how close to your target position you actually have to be */
    readonly followRadius: Setting<number>;
    /** The maximum distance to the entity you're following */
    readonly followTargetMaxDistance: Setting<number>;
    /** Turn this on if your exploration filter is enormous, you don't want it to check if it's done,
  and you are just fine with it just hanging on completion */
    readonly disableCompletionCheck: Setting<boolean>;
    /** Cached chunks (regardless of if they're in RAM or saved to disk) expire and are deleted after this number of seconds
  -1 to disable
  <p>
  I would highly suggest leaving this setting disabled (-1).
  <p>
  The only valid reason I can think of enable this setting is if you are extremely low on disk space and you play on multiplayer,
  and can't take (average) 300kb saved for every 512x512 area. (note that more complicated terrain is less compressible and will take more space)
  <p>
  However, simply discarding old chunks because they are old is inadvisable. Baritone is extremely good at correcting
  itself and its paths as it learns new information, as new chunks load. There is no scenario in which having an
  incorrect cache can cause Baritone to get stuck, take damage, or perform any action it wouldn't otherwise, everything
  is rechecked once the real chunk is in range.
  <p>
  Having a robust cache greatly improves long distance pathfinding, as it's able to go around large scale obstacles
  before they're in render distance. In fact, when the chunkCaching setting is disabled and Baritone starts anew
  every time, or when you enter a completely new and very complicated area, it backtracks far more often because it
  has to build up that cache from scratch. But after it's gone through an area just once, the next time will have zero
  backtracking, since the entire area is now known and cached. */
    readonly cachedChunksExpirySeconds: Setting<number>;
    /** The function that is called when Baritone will log to chat. This function can be added to
  via {@link Consumer#andThen(Consumer)} or it can completely be overriden via setting
  {@link Setting#value}; */
    readonly logger: Setting<(msg: unknown) => void>;
    /** The function that is called when Baritone will send a desktop notification. This function can be added to
  via {@link Consumer#andThen(Consumer)} or it can completely be overriden via setting
  {@link Setting#value}; */
    readonly notifier: Setting<(msg: string, important: boolean) => void>;
    /** The function that is called when Baritone will show a toast. This function can be added to
  via {@link Consumer#andThen(Consumer)} or it can completely be overriden via setting
  {@link Setting#value}; */
    readonly toaster: Setting<(title: unknown, subtitle: unknown) => void>;
    /** Print out ALL command exceptions as a stack trace to stdout, even simple syntax errors */
    readonly verboseCommandExceptions: Setting<boolean>;
    /** The size of the box that is rendered when the current goal is a GoalYLevel */
    readonly yLevelBoxSize: Setting<number>;
    /** The color of the current path */
    readonly colorCurrentPath: Setting<Color>;
    /** The color of the next path */
    readonly colorNextPath: Setting<Color>;
    /** The color of the blocks to break */
    readonly colorBlocksToBreak: Setting<Color>;
    /** The color of the blocks to place */
    readonly colorBlocksToPlace: Setting<Color>;
    /** The color of the blocks to walk into */
    readonly colorBlocksToWalkInto: Setting<Color>;
    /** The color of the best path so far */
    readonly colorBestPathSoFar: Setting<Color>;
    /** The color of the path to the most recent considered node */
    readonly colorMostRecentConsidered: Setting<Color>;
    /** The color of the goal box */
    readonly colorGoalBox: Setting<Color>;
    /** The color of the goal box when it's inverted */
    readonly colorInvertedGoalBox: Setting<Color>;
    /** The color of all selections */
    readonly colorSelection: Setting<Color>;
    /** The color of the selection pos 1 */
    readonly colorSelectionPos1: Setting<Color>;
    /** The color of the selection pos 2 */
    readonly colorSelectionPos2: Setting<Color>;
    /** The opacity of the selection. 0 is completely transparent, 1 is completely opaque */
    readonly selectionOpacity: Setting<number>;
    /** Line width of the goal when rendered, in pixels */
    readonly selectionLineWidth: Setting<number>;
    /** Render selections */
    readonly renderSelection: Setting<boolean>;
    /** Ignore depth when rendering selections */
    readonly renderSelectionIgnoreDepth: Setting<boolean>;
    /** Render selection corners */
    readonly renderSelectionCorners: Setting<boolean>;
    /** Use sword to mine. */
    readonly useSwordToMine: Setting<boolean>;
    /** Desktop notifications */
    readonly desktopNotifications: Setting<boolean>;
    /** Desktop notification on path complete */
    readonly notificationOnPathComplete: Setting<boolean>;
    /** Desktop notification on farm fail */
    readonly notificationOnFarmFail: Setting<boolean>;
    /** Desktop notification on build finished */
    readonly notificationOnBuildFinished: Setting<boolean>;
    /** Desktop notification on explore finished */
    readonly notificationOnExploreFinished: Setting<boolean>;
    /** Desktop notification on mine fail */
    readonly notificationOnMineFail: Setting<boolean>;
    /** The number of ticks of elytra movement to simulate while firework boost is not active. Higher values are
  computationally more expensive. */
    readonly elytraSimulationTicks: Setting<number>;
    /** The maximum allowed deviation in pitch from a direct line-of-sight to the flight target. Higher values are
  computationally more expensive. */
    readonly elytraPitchRange: Setting<number>;
    /** The minimum speed that the player can drop to (in blocks/tick) before a firework is automatically deployed. */
    readonly elytraFireworkSpeed: Setting<number>;
    /** The delay after the player's position is set-back by the server that a firework may be automatically deployed.
  Value is in ticks. */
    readonly elytraFireworkSetbackUseDelay: Setting<number>;
    /** The minimum padding value that is added to the player's hitbox when considering which point to fly to on the
  path, and when simulating the flight there. High values can result in points not being considered which are
  otherwise safe to fly to. Low values can result in flight paths which are extremely tight, and there's the
  possibility of crashing due to getting too low to the ground. */
    readonly elytraMinimumAvoidance: Setting<number>;
    /** If enabled, avoids using fireworks when descending along the flight path. */
    readonly elytraConserveFireworks: Setting<boolean>;
    /** Renders the raytraces that are performed by the elytra fly calculation. */
    readonly elytraRenderRaytraces: Setting<boolean>;
    /** Renders the raytraces that are used in the hitbox part of the elytra fly calculation.
  Requires {@link #elytraRenderRaytraces}. */
    readonly elytraRenderHitboxRaytraces: Setting<boolean>;
    /** Renders the best elytra flight path that was simulated each tick. */
    readonly elytraRenderSimulation: Setting<boolean>;
    /** Automatically path to and jump off of ledges to initiate elytra flight when grounded. */
    readonly elytraAutoJump: Setting<boolean>;
    /** The seed used to generate chunks for long distance elytra path-finding in the nether.
  Defaults to 2b2t's nether seed. */
    readonly elytraNetherSeed: Setting<number | bigint>;
    /** Whether nether-pathfinder should generate terrain based on {@link #elytraNetherSeed}.
  If false all chunks that haven't been loaded are assumed to be air. */
    readonly elytraPredictTerrain: Setting<boolean>;
    /** Automatically swap the current elytra with a new one when the durability gets too low */
    readonly elytraAutoSwap: Setting<boolean>;
    /** The minimum durability an elytra can have before being swapped */
    readonly elytraMinimumDurability: Setting<number>;
    /** The minimum fireworks before landing early for safety */
    readonly elytraMinFireworksBeforeLanding: Setting<number>;
    /** Automatically land when elytra is almost out of durability, or almost out of fireworks */
    readonly elytraAllowEmergencyLand: Setting<boolean>;
    /** Time between culling far away chunks from the nether pathfinder chunk cache */
    readonly elytraTimeBetweenCacheCullSecs: Setting<number>;
    /** Maximum distance chunks can be before being culled from the nether pathfinder chunk cache */
    readonly elytraCacheCullDistance: Setting<number>;
    /** Should elytra consider nether brick a valid landing block */
    readonly elytraAllowLandOnNetherFortress: Setting<boolean>;
    /** Has the user read and understood the elytra terms and conditions */
    readonly elytraTermsAccepted: Setting<boolean>;
    /** Verbose chat logging in elytra mode */
    readonly elytraChatSpam: Setting<boolean>;
    /** Allow the pathfinder to attempt flight in tighter spaces, useful in caves but can be dangerous. */
    readonly elytraAllowTightSpaces: Setting<boolean>;
    /** Allow the pathfinder to fly above y 128 in the nether. */
    readonly elytraAllowAboveRoof: Setting<boolean>;
    /** Allow the pathfinder to access the baritone cache to improve pathing */
    readonly elytraUseCache: Setting<boolean>;
    /** Allow the pathfinder to fly above the build limit in the overworld and end. */
    readonly elytraAllowAboveBuildLimit: Setting<boolean>;
    /** Minimum distance in blocks of an elytra trip before the pathfinder will try to fly above build limit. (Minimum: 32). Requires {@link #elytraAllowAboveBuildLimit} to be enabled. */
    readonly elytraLongDistanceThreshold: Setting<number>;
    /** Sneak when magma blocks are under feet */
    readonly allowWalkOnMagmaBlocks: Setting<boolean>;
    /** A map of lowercase setting field names to their respective setting */
    readonly byLowerName: ReadonlyMap<string, Setting<unknown>>;
    /** A list of all settings */
    readonly allSettings: Setting<unknown>[];
    constructor();
    getAllValuesByType<T>(type: SettingType): Setting<T>[];
}

declare const BARITONE_BLOCK_NAMES: readonly ["AIR", "ANVIL", "BAMBOO", "BARRIER", "BASALT", "BEACON", "BEDROCK", "BEETROOTS", "BIG_DRIPLEAF", "BLACK_BED", "BLACK_SHULKER_BOX", "BLACKSTONE", "BLAST_FURNACE", "BLUE_BED", "BLUE_SHULKER_BOX", "BREWING_STAND", "BROWN_BED", "BROWN_MUSHROOM", "BROWN_SHULKER_BOX", "BUBBLE_COLUMN", "CACTUS", "CARROTS", "CAVE_AIR", "CHEST", "COBBLESTONE", "COBWEB", "COCOA", "CRAFTING_TABLE", "CREEPER_HEAD", "CREEPER_WALL_HEAD", "CRIMSON_NYLIUM", "CYAN_BED", "CYAN_SHULKER_BOX", "DARK_OAK_LEAVES", "DEEPSLATE", "DIRT", "DIRT_PATH", "DRAGON_EGG", "DRAGON_HEAD", "DRAGON_WALL_HEAD", "ENCHANTING_TABLE", "ENDER_CHEST", "END_GATEWAY", "END_PORTAL", "END_PORTAL_FRAME", "END_ROD", "END_STONE", "FARMLAND", "FURNACE", "GLASS", "GRASS_BLOCK", "GRAVEL", "GRAY_BED", "GRAY_SHULKER_BOX", "GREEN_BED", "GREEN_SHULKER_BOX", "HONEY_BLOCK", "HOPPER", "ICE", "JUKEBOX", "JUNGLE_LEAVES", "JUNGLE_LOG", "LADDER", "LARGE_FERN", "LAVA", "LIGHT_BLUE_BED", "LIGHT_BLUE_SHULKER_BOX", "LIGHT_GRAY_BED", "LIGHT_GRAY_SHULKER_BOX", "LILY_PAD", "LIME_BED", "LIME_SHULKER_BOX", "MAGENTA_BED", "MAGENTA_SHULKER_BOX", "MAGMA_BLOCK", "MELON", "MYCELIUM", "NETHER_BRICKS", "NETHER_PORTAL", "NETHERRACK", "NETHER_WART", "OBSERVER", "OBSIDIAN", "ORANGE_BED", "ORANGE_SHULKER_BOX", "PINK_BED", "PINK_SHULKER_BOX", "PLAYER_HEAD", "PLAYER_WALL_HEAD", "PODZOL", "POINTED_DRIPSTONE", "POTATOES", "POWDER_SNOW", "PUMPKIN", "PURPLE_BED", "PURPLE_SHULKER_BOX", "QUARTZ_SLAB", "RED_BED", "RED_MUSHROOM", "RED_SAND", "RED_SHULKER_BOX", "SAND", "SCAFFOLDING", "SKELETON_SKULL", "SKELETON_WALL_SKULL", "SNOW", "SOUL_SAND", "SOUL_SOIL", "SPAWNER", "STONE", "STONE_SLAB", "SUGAR_CANE", "SWEET_BERRY_BUSH", "TALL_GRASS", "TERRACOTTA", "TRAPPED_CHEST", "TRIPWIRE", "TWISTING_VINES", "TWISTING_VINES_PLANT", "VINE", "WARPED_NYLIUM", "WATER", "WEEPING_VINES", "WEEPING_VINES_PLANT", "WHEAT", "WHITE_BED", "WHITE_SHULKER_BOX", "WITHER_ROSE", "WITHER_SKELETON_SKULL", "WITHER_SKELETON_WALL_SKULL", "YELLOW_BED", "YELLOW_SHULKER_BOX", "ZOMBIE_HEAD", "ZOMBIE_WALL_HEAD"];
type BlockField = typeof BARITONE_BLOCK_NAMES[number];
declare const Blocks: Record<BlockField, BlockDef> & Record<string, BlockDef>;

interface BlockDef {
    readonly id: number;
    readonly name: string;
}
interface FluidState {
    isEmpty(): boolean;
    isWater(): boolean;
    isLava(): boolean;
}
/**
 * Immutable view of a 1.21.4 block state. Instances are cached per stateId;
 * BlockDef values are singletons per block id.
 */
declare class BlockState {
    private static readonly instances;
    private static readonly rotateCache;
    private static readonly mirrorCache;
    readonly stateId: number;
    private readonly blockName;
    private readonly blockDef;
    private readonly properties;
    private readonly shapes;
    private readonly outlineShapes;
    private readonly boundingBox;
    private readonly hardness;
    private readonly diggable;
    private readonly waterlogged;
    private readonly fluid;
    private readonly air;
    private constructor();
    static fromStateId(stateId: number): BlockState;
    static fromName(name: string, properties?: Record<string, string | number | boolean>): BlockState;
    private static getOrCreate;
    getName(): string;
    getBlock(): BlockDef;
    is(block: BlockDef): boolean;
    isAir(): boolean;
    isLiquid(): boolean;
    isWaterlogged(): boolean;
    getValue(prop: string): string | number | boolean | undefined;
    hasProperty(prop: string): boolean;
    getProperties(): Readonly<Record<string, string | number | boolean>>;
    /** Mirrors net.minecraft.world.level.block.state.BlockState#rotate. */
    rotate(rotation: SchematicRotation): BlockState;
    /** Mirrors net.minecraft.world.level.block.state.BlockState#mirror. */
    mirror(mirror: SchematicMirror): BlockState;
    getFluidState(): FluidState;
    /** Collision shape (BlockState#getCollisionShape, ClipContext.Block.COLLIDER). */
    getShapes(): number[][];
    /**
     * Outline shape (BlockState#getShape, ClipContext.Block.OUTLINE) evaluated in vanilla's empty
     * world with CollisionContext.empty(), as used by vanilla ray traces and objectMouseOver.
     * Falls back to the prismarine collision shape table for states where the two coincide.
     */
    getOutlineShapes(): readonly (readonly number[])[];
    getBoundingBox(): string;
    getHardness(): number;
    isDiggable(): boolean;
    /** Mirrors vanilla StateHolder#toString: Block{minecraft:name}[prop=value,...]. */
    toString(): string;
}

interface ChunkSnapshot {
    chunkX: number;
    chunkZ: number;
    minY: number;
    height: number;
    /** index = ((y - minY) * 256) + (z * 16) + x, local x,z in [0,15] */
    states: Uint16Array;
}
interface LoadedChunkSource {
    readonly minY: number;
    readonly height: number;
    /**
     * Optional monotonic revision of the block contents visible through this source (incremented
     * on chunk load/unload and block updates). Used as BreakGuardWorld.revision when present.
     */
    readonly revision?: number;
    /** Block state at world coordinates, or null when the chunk is not loaded / out of range. */
    getState(x: number, y: number, z: number): BlockState | null;
    hasChunk(chunkX: number, chunkZ: number): boolean;
}

interface ClipOptions {
    block: 'outline' | 'collider' | 'none';
    fluid: 'none' | 'source' | 'any';
}
interface WorldLike extends LoadedChunkSource {
    getBlockState(pos: BlockPos): BlockState;
    getMinY(): number;
    getMaxY(): number;
    getHeight(): number;
    /** Upstream Level#getSeaLevel(): actual dimension sea level from the server's level data. */
    getSeaLevel?(): number;
    isLoaded(x: number, z: number): boolean;
    clip(start: Vec3, end: Vec3, options: ClipOptions): HitResult;
    getWorldBorder?(): WorldBorderLike;
    /** Upstream Level#dimensionType(); `ultraWarm()` is true in the nether. */
    dimensionType?(): {
        ultraWarm(): boolean;
    };
    /** Disconnect from the server (used by disconnectOnArrival). */
    disconnect?(): void;
    /** Loaded chunk column snapshot (upstream Level#getChunk(ChunkPos)); null when not loaded. */
    getChunk?(chunkX: number, chunkZ: number): ChunkSnapshot | null;
}

type GameMode = 'survival' | 'creative' | 'adventure' | 'spectator';
/** Mirrors Minecraft's ClickType enum's serialized names. */
type ClickType = 'PICKUP' | 'QUICK_MOVE' | 'SWAP' | 'CLONE' | 'THROW' | 'QUICK_CRAFT' | 'PICKUP_ALL';
/** Mirrors Minecraft's InteractionResult. */
type InteractionResult = 'SUCCESS' | 'CONSUME' | 'PASS' | 'FAIL';
type InteractionHand = 'main_hand' | 'off_hand';
interface IPlayerController {
    syncHeldItem(): void;
    hasBrokenBlock(): boolean;
    onPlayerDamageBlock(pos: BlockPos, side: Direction): boolean;
    resetBlockRemoving(): void;
    windowClick(windowId: number, slotId: number, mouseButton: number, clickType: ClickType, player: PlayerLike): void;
    getGameType(): GameMode;
    processRightClickBlock(player: PlayerLike, world: WorldLike, hand: InteractionHand, result: BlockHitResult): InteractionResult;
    processRightClick(player: PlayerLike, world: WorldLike, hand: InteractionHand): InteractionResult;
    clickBlock(loc: BlockPos, face: Direction): boolean;
    setHittingBlock(hittingBlock: boolean): void;
    setDestroyDelay(delay: number): void;
    getBlockReachDistance(): number;
}

interface IBlockTypeAccess {
    getBlock(x: number, y: number, z: number): BlockState | null;
    getBlockPos(pos: BlockPos): BlockState | null;
}

interface ICachedRegion extends IBlockTypeAccess {
    /** Block coordinates are on a 0..511 scale (regions are 512x512 blocks). */
    isCached(blockX: number, blockZ: number): boolean;
    getX(): number;
    getZ(): number;
}

interface ICachedWorld {
    getRegion(regionX: number, regionZ: number): ICachedRegion | null;
    /** Queue a chunk snapshot for 2-bit packing and storage in this cached world. */
    queueForPacking(chunk: ChunkSnapshot): void;
    isCached(blockX: number, blockZ: number): boolean;
    getLocationsOf(block: string, maximum: number, centerX: number, centerZ: number, maxRegionDistanceSq: number): BlockPos[];
    reloadAllFromDisk(): void;
    save(): void;
}

interface IWaypoint {
    getName(): string;
    getTag(): WaypointTag;
    getCreationTimestamp(): number;
    getLocation(): BetterBlockPos;
}
/**
 * Tag indicating the source of a waypoint.
 */
declare class WaypointTag {
    static readonly HOME: WaypointTag;
    static readonly DEATH: WaypointTag;
    static readonly BED: WaypointTag;
    static readonly USER: WaypointTag;
    private static readonly VALUES;
    readonly name: string;
    readonly names: readonly string[];
    private constructor();
    /** A name that can be passed to getByName to retrieve this tag. */
    getName(): string;
    static values(): readonly WaypointTag[];
    static getByName(name: string): WaypointTag | null;
    static getAllNames(): string[];
    toString(): string;
}

interface IWaypointCollection {
    addWaypoint(waypoint: IWaypoint): void;
    removeWaypoint(waypoint: IWaypoint): void;
    getMostRecentByTag(tag: WaypointTag): IWaypoint | null;
    getByTag(tag: WaypointTag): Set<IWaypoint>;
    getAllWaypoints(): Set<IWaypoint>;
}

interface IWorldData {
    getCachedWorld(): ICachedWorld;
    getWaypoints(): IWaypointCollection;
}

interface ITickableAimProcessor extends IAimProcessor {
    tick(): void;
    advance(ticks: number): void;
    nextRotation(rotation: Rotation): Rotation;
}

interface IAimProcessor {
    peekRotation(desired: Rotation): Rotation;
    fork(): ITickableAimProcessor;
}

declare abstract class IPlayerContext$1 {
    abstract player(): PlayerLike;
    abstract playerController(): IPlayerController;
    abstract world(): WorldLike;
    abstract worldData(): IWorldData;
    abstract objectMouseOver(): HitResult | null;
    abstract viewerPos(): BetterBlockPos;
    /** Entities visible to the player (upstream world().entitiesForRendering()). */
    abstract entities(): Iterable<EntityLike>;
    /** Optional per-bot settings accessor (upstream uses the static BaritoneAPI settings). */
    settings?(): Settings;
    /** Optional adapter hook for Minecraft#getCurrentServer().ip (used by ElytraCommand's 2b2t detection). */
    currentServerIp?(): string | null;
    /** Optional aim processor accessor used by RotationUtils (wired to LookBehavior in the adapters). */
    aimProcessor?(): IAimProcessor;
    entitiesStream(): Iterable<EntityLike>;
    playerFeet(): BetterBlockPos;
    playerFeetAsVec(): Vec3;
    playerHead(): Vec3;
    playerMotion(): Vec3;
    playerRotations(): Rotation;
    getSelectedBlock(): BlockPos | null;
    isLookingAt(pos: BlockPos): boolean;
}

type WorkerName = 'pathWorker' | 'packerWorker' | 'elytraWorker';
/**
 * Locate a bundled worker entry (always emitted as ESM `.mjs` next to the
 * dual CJS/ESM main entry). Works from both build formats.
 */
declare function resolveWorkerEntry(name: WorkerName): URL;

/**
 * @author Brady
 * @since 8/2/2018
 */
declare enum EventState {
    /** Before the dispatching of what the event is targetting */
    PRE = "PRE",
    /** After the dispatching of what the event is targetting */
    POST = "POST"
}

declare enum TickType {
    /**
     * When guarantees can be made about
     * the game state and in-game variables.
     */
    IN = "IN",
    /**
     * No guarantees can be made about the game state.
     * This probably means we are at the main menu.
     */
    OUT = "OUT"
}
/**
 * Called on and after each game tick and dispatched to all Baritone
 * instances.
 *
 * When {@link #state} is {@link EventState#PRE}, the event is being called just prior to when
 * the current in-game screen is ticked. When {@link #state} is {@link EventState#POST}, the
 * event is being called at the very end of the tick.
 */
declare class TickEvent {
    static readonly Type: typeof TickType;
    private static overallTickCount;
    private readonly state;
    private readonly type;
    private readonly count;
    constructor(state: EventState, type: TickType, count: number);
    getCount(): number;
    getType(): TickType;
    getState(): EventState;
    static createNextProvider(): (state: EventState, type: TickType) => TickEvent;
}
declare namespace TickEvent {
    type Type = TickType;
}

/**
 * @author Brady
 * @since 8/21/2018
 */
declare class PlayerUpdateEvent {
    /** The state of the event */
    private readonly state;
    constructor(state: EventState);
    /** @return The state of the event */
    getState(): EventState;
}

/**
 * @author Brady
 * @since 10/11/2018
 */
interface ICancellable {
    /** Cancels this event */
    cancel(): void;
    /** @return Whether or not this event has been cancelled */
    isCancelled(): boolean;
}

/**
 * @author Brady
 * @since 8/1/2018
 */
declare class Cancellable implements ICancellable {
    /** Whether or not this event has been cancelled */
    private cancelled;
    cancel(): void;
    isCancelled(): boolean;
}

/**
 * @author Brady
 * @since 8/1/2018
 */
declare class ChatEvent extends Cancellable {
    /** The message being sent */
    private readonly message;
    constructor(message: string);
    /** @return The message being sent */
    getMessage(): string;
}

declare enum ChunkEventType {
    /** When the chunk is constructed. */
    LOAD = "LOAD",
    /** When the chunk is deconstructed. */
    UNLOAD = "UNLOAD",
    /**
     * When the chunk is being populated with blocks, tile entities, etc.
     * And it's a full chunk
     */
    POPULATE_FULL = "POPULATE_FULL",
    /**
     * When the chunk is being populated with blocks, tile entities, etc.
     * And it's a partial chunk
     */
    POPULATE_PARTIAL = "POPULATE_PARTIAL"
}
/**
 * @author Brady
 * @since 8/2/2018
 */
declare class ChunkEvent {
    static readonly Type: typeof ChunkEventType;
    /** The state of the event */
    private readonly state;
    /** The type of chunk event that occurred */
    private readonly type;
    /** The Chunk X position. */
    private readonly x;
    /** The Chunk Z position. */
    private readonly z;
    constructor(state: EventState, type: ChunkEventType, x: number, z: number);
    getState(): EventState;
    getType(): ChunkEventType;
    getX(): number;
    getZ(): number;
    /** @return {@code true} if the event was fired after a chunk population */
    isPostPopulate(): boolean;
    static isPopulate(type: ChunkEventType): boolean;
}
declare namespace ChunkEvent {
    type Type = ChunkEventType;
}

/**
 * @author Brady
 */
declare class Pair<A, B> {
    private readonly a;
    private readonly b;
    constructor(a: A, b: B);
    first(): A;
    second(): B;
    equals(o: unknown): boolean;
}

interface ChunkPosLike {
    readonly x: number;
    readonly z: number;
}
/**
 * @author Brady
 */
declare class BlockChangeEvent {
    private readonly chunk;
    private readonly blocks;
    constructor(pos: ChunkPosLike, blocks: readonly Pair<BlockPos, BlockState>[]);
    getChunkPos(): ChunkPosLike;
    getBlocks(): readonly Pair<BlockPos, BlockState>[];
}

/**
 * @author Brady
 * @since 8/4/2018
 */
declare class WorldEvent {
    /** The new world that is being loaded. {@code null} if being unloaded. */
    private readonly world;
    /** The state of the event */
    private readonly state;
    constructor(world: unknown, state: EventState);
    /** @return The new world that is being loaded. {@code null} if being unloaded. */
    getWorld(): unknown;
    /** @return The state of the event */
    getState(): EventState;
}

/**
 * @author Brady
 * @since 8/6/2018
 */
declare class PacketEvent<T = unknown> {
    private readonly networkManager;
    private readonly state;
    private readonly packet;
    constructor(networkManager: unknown, state: EventState, packet: T);
    getNetworkManager(): unknown;
    getState(): EventState;
    getPacket(): T;
    cast<U>(): U;
}

declare enum RotationMoveEventType {
    /** Called when the player's motion is updated. */
    MOTION_UPDATE = "MOTION_UPDATE",
    /** Called when the player jumps. */
    JUMP = "JUMP"
}
/**
 * @author Brady
 * @since 8/21/2018
 */
declare class RotationMoveEvent {
    static readonly Type: typeof RotationMoveEventType;
    /** The type of event */
    private readonly type;
    private readonly original;
    /** The yaw rotation */
    private yaw;
    /** The pitch rotation */
    private pitch;
    constructor(type: RotationMoveEventType, yaw: number, pitch: number);
    getOriginal(): Rotation;
    /** Set the yaw movement rotation */
    setYaw(yaw: number): void;
    /** @return The yaw rotation */
    getYaw(): number;
    /** Set the pitch movement rotation */
    setPitch(pitch: number): void;
    /** @return The pitch rotation */
    getPitch(): number;
    /** @return The type of the event */
    getType(): RotationMoveEventType;
}
declare namespace RotationMoveEvent {
    type Type = RotationMoveEventType;
}

/**
 * @author Brady
 * @since 1/18/2019
 */
declare class SprintStateEvent {
    private state;
    setState(state: boolean): void;
    getState(): boolean | null;
}

declare enum BlockInteractEventType {
    /** We're starting to break the target block. */
    START_BREAK = "START_BREAK",
    /** We're right clicking on the target block. Either placing or interacting with. */
    USE = "USE"
}
/**
 * Called when the local player interacts with a block, can be either {@link Type#START_BREAK} or {@link Type#USE}.
 *
 * @author Brady
 * @since 8/22/2018
 */
declare class BlockInteractEvent {
    static readonly Type: typeof BlockInteractEventType;
    /** The position of the block interacted with */
    private readonly pos;
    /** The type of interaction that occurred */
    private readonly type;
    constructor(pos: BlockPos, type: BlockInteractEventType);
    /** @return The position of the block interacted with */
    getPos(): BlockPos;
    /** @return The type of interaction with the target block */
    getType(): BlockInteractEventType;
}
declare namespace BlockInteractEvent {
    type Type = BlockInteractEventType;
}

declare enum PathEvent {
    CALC_STARTED = "CALC_STARTED",
    CALC_FINISHED_NOW_EXECUTING = "CALC_FINISHED_NOW_EXECUTING",
    CALC_FAILED = "CALC_FAILED",
    NEXT_SEGMENT_CALC_STARTED = "NEXT_SEGMENT_CALC_STARTED",
    NEXT_SEGMENT_CALC_FINISHED = "NEXT_SEGMENT_CALC_FINISHED",
    CONTINUING_ONTO_PLANNED_NEXT = "CONTINUING_ONTO_PLANNED_NEXT",
    SPLICING_ONTO_NEXT_EARLY = "SPLICING_ONTO_NEXT_EARLY",
    AT_GOAL = "AT_GOAL",
    PATH_FINISHED_NEXT_STILL_CALCULATING = "PATH_FINISHED_NEXT_STILL_CALCULATING",
    NEXT_CALC_FAILED = "NEXT_CALC_FAILED",
    DISCARD_NEXT = "DISCARD_NEXT",
    CANCELED = "CANCELED"
}

/**
 * @author Brady
 * @since 7/31/2018
 */
interface IGameEventListener {
    /** Run once per game tick before screen input is handled. */
    onTick?(event: TickEvent): void;
    /** Run once per game tick after the tick is completed */
    onPostTick?(event: TickEvent): void;
    /** Run once per game tick from before and after the player rotation is sent to the server. */
    onPlayerUpdate?(event: PlayerUpdateEvent): void;
    /** Runs whenever the client player sends a message to the server. */
    onSendChatMessage?(event: ChatEvent): void;
    /** Runs before and after whenever a chunk is either loaded, unloaded, or populated. */
    onChunkEvent?(event: ChunkEvent): void;
    /** Runs after a single or multi block change packet is received and processed. */
    onBlockChange?(event: BlockChangeEvent): void;
    /** Runs before and after whenever a new world is loaded */
    onWorldEvent?(event: WorldEvent): void;
    /** Runs before an outbound packet is sent */
    onSendPacket?(event: PacketEvent): void;
    /** Runs before an inbound packet is processed */
    onReceivePacket?(event: PacketEvent): void;
    /** Run once per game tick from before and after the player's moveRelative method is called and before and after the player jumps. */
    onPlayerRotationMove?(event: RotationMoveEvent): void;
    /** Called whenever the sprint keybind state is checked */
    onPlayerSprintState?(event: SprintStateEvent): void;
    /** Called when the local player interacts with a block, whether it is breaking or opening/placing. */
    onBlockInteract?(event: BlockInteractEvent): void;
    /** Called when the local player dies */
    onPlayerDeath?(): void;
    /** When the pathfinder's state changes */
    onPathEvent?(event: PathEvent): void;
}

/**
 * An implementation of {@link IGameEventListener} that has all methods
 * overridden with empty bodies, allowing inheritors of this class to choose
 * which events they would like to listen in on.
 *
 * @author Brady
 * @see IGameEventListener
 * @since 8/1/2018
 */
declare abstract class AbstractGameEventListener implements IGameEventListener {
    onTick(_event: TickEvent): void;
    onPostTick(_event: TickEvent): void;
    onPlayerUpdate(_event: PlayerUpdateEvent): void;
    onSendChatMessage(_event: ChatEvent): void;
    onChunkEvent(_event: ChunkEvent): void;
    onBlockChange(_event: BlockChangeEvent): void;
    onWorldEvent(_event: WorldEvent): void;
    onSendPacket(_event: PacketEvent): void;
    onReceivePacket(_event: PacketEvent): void;
    onPlayerRotationMove(_event: RotationMoveEvent): void;
    onPlayerSprintState(_event: SprintStateEvent): void;
    onBlockInteract(_event: BlockInteractEvent): void;
    onPlayerDeath(): void;
    onPathEvent(_event: PathEvent): void;
}

interface IGoalRenderPos {
    getGoalPos(): BlockPos;
}

/**
 * A specific BlockPos goal
 *
 * @author leijurv
 */
declare class GoalBlock implements Goal, IGoalRenderPos {
    /** The X block position of this goal */
    readonly x: number;
    /** The Y block position of this goal */
    readonly y: number;
    /** The Z block position of this goal */
    readonly z: number;
    constructor(pos: BlockPos);
    constructor(x: number, y: number, z: number);
    isInGoal(x: number | BlockPos, y?: number, z?: number): boolean;
    heuristic(x: number | BlockPos, y?: number, z?: number): number;
    equals(o: unknown): boolean;
    toString(): string;
    heuristicAtGoal(): number;
    getGoalPos(): BlockPos;
    toJSON(): GoalJSON;
    static calculate(xDiff: number, yDiff: number, zDiff: number): number;
}

/**
 * Useful if the goal is just to mine a block. This goal will be satisfied if the specified
 * BlockPos is at to or above the specified position for this goal.
 *
 * @author leijurv
 */
declare class GoalTwoBlocks implements Goal, IGoalRenderPos {
    /** The X block position of this goal */
    protected readonly x: number;
    /** The Y block position of this goal */
    protected readonly y: number;
    /** The Z block position of this goal */
    protected readonly z: number;
    constructor(pos: BlockPos);
    constructor(x: number, y: number, z: number);
    isInGoal(x: number | BlockPos, y?: number, z?: number): boolean;
    heuristic(x: number | BlockPos, y?: number, z?: number): number;
    heuristicAtGoal(): number;
    getGoalPos(): BlockPos;
    equals(o: unknown): boolean;
    toString(): string;
    toJSON(): GoalJSON;
}

/**
 * Useful for long-range goals that don't have a specific Y level.
 *
 * @author leijurv
 */
declare class GoalXZ implements Goal {
    /** The X block position of this goal */
    private readonly x;
    /** The Z block position of this goal */
    private readonly z;
    constructor(x: number, z: number);
    constructor(pos: BlockPos);
    isInGoal(x: number | BlockPos, y?: number, z?: number): boolean;
    heuristic(x: number | BlockPos, y?: number, z?: number): number;
    heuristicAtGoal(): number;
    equals(o: unknown): boolean;
    toString(): string;
    toJSON(): GoalJSON;
    static calculate(xDiff: number, zDiff: number): number;
    static fromDirection(origin: Vec3, yaw: number, distance: number): GoalXZ;
    getX(): number;
    getZ(): number;
}

/**
 * Useful for mining (getting to diamond / iron level)
 *
 * @author leijurv
 */
declare class GoalYLevel implements Goal {
    /** The target Y level */
    readonly level: number;
    constructor(level: number);
    isInGoal(x: number | BlockPos, y?: number, z?: number): boolean;
    heuristic(x: number | BlockPos, y?: number, z?: number): number;
    heuristicAtGoal(): number;
    equals(o: unknown): boolean;
    toString(): string;
    toJSON(): GoalJSON;
    static calculate(goalY: number, currentY: number): number;
}

declare class GoalNear implements Goal, IGoalRenderPos {
    private readonly x;
    private readonly y;
    private readonly z;
    private readonly rangeSq;
    constructor(pos: BlockPos, range: number);
    constructor(x: number, y: number, z: number, range: number);
    isInGoal(x: number | BlockPos, y?: number, z?: number): boolean;
    heuristic(x: number | BlockPos, y?: number, z?: number): number;
    heuristicAtGoal(): number;
    getGoalPos(): BlockPos;
    equals(o: unknown): boolean;
    toString(): string;
    toJSON(): GoalJSON;
}

declare class GoalAxis implements Goal {
    isInGoal(x: number | BlockPos, y?: number, z?: number): boolean;
    heuristic(x0: number | BlockPos, y?: number, z0?: number): number;
    heuristicAtGoal(): number;
    equals(o: unknown): boolean;
    toString(): string;
    toJSON(): GoalJSON;
}

/**
 * Don't get into the block, but get directly adjacent to it. Useful for chests.
 *
 * @author avecowa
 */
declare class GoalGetToBlock implements Goal, IGoalRenderPos {
    readonly x: number;
    readonly y: number;
    readonly z: number;
    constructor(pos: BlockPos);
    constructor(x: number, y: number, z: number);
    heuristicAtGoal(): number;
    getGoalPos(): BlockPos;
    isInGoal(x: number | BlockPos, y?: number, z?: number): boolean;
    heuristic(x: number | BlockPos, y?: number, z?: number): number;
    equals(o: unknown): boolean;
    toString(): string;
    toJSON(): GoalJSON;
}

/**
 * A composite of many goals, any one of which satisfies the composite.
 * For example, a GoalComposite of block goals for every oak log in loaded chunks
 * would result in it pathing to the easiest oak log to get to
 *
 * @author avecowa
 */
declare class GoalComposite implements Goal {
    /** An array of goals that any one of must be satisfied */
    private readonly goalList;
    constructor(...goals: Goal[]);
    constructor(goals: Goal[]);
    isInGoal(x: number | BlockPos, y?: number, z?: number): boolean;
    isInGoalWithWorld(x: number, y: number, z: number, world: WorldLike): boolean;
    heuristic(x: number | BlockPos, y?: number, z?: number): number;
    heuristicAtGoal(): number;
    equals(o: unknown): boolean;
    toString(): string;
    toJSON(): GoalJSON;
    goals(): Goal[];
}

/**
 * Invert any goal.
 * <p>
 * In the old chat control system, #invert just tried to pick a {@link GoalRunAway} that <i>effectively</i> inverted the
 * current goal. This goal just reverses the heuristic to act as a TRUE invert. Inverting a Y level? Baritone tries to
 * get away from that Y level. Inverting a GoalBlock? Baritone will try to make distance whether it's in the X, Y or Z
 * directions. And of course, you can always invert a GoalXZ.
 *
 * @author LoganDark
 */
declare class GoalInverted implements Goal {
    readonly origin: Goal;
    constructor(origin: Goal);
    isInGoal(x: number | BlockPos, y?: number, z?: number): boolean;
    heuristic(x: number | BlockPos, y?: number, z?: number): number;
    heuristicAtGoal(): number;
    equals(o: unknown): boolean;
    toString(): string;
    toJSON(): GoalJSON;
}

/**
 * Useful for automated combat (retreating specifically)
 *
 * @author leijurv
 */
declare class GoalRunAway implements Goal {
    private readonly distance;
    private readonly from;
    private readonly distanceSq;
    private readonly maintainY;
    constructor(distance: number, ...from: BlockPos[]);
    constructor(distance: number, maintainY: number | null, ...from: BlockPos[]);
    constructor(distance: number, from: BlockPos[]);
    constructor(distance: number, maintainY: number | null, from: BlockPos[]);
    isInGoal(x: number | BlockPos, y?: number, z?: number): boolean;
    heuristic(x: number | BlockPos, y?: number, z?: number): number;
    heuristicAtGoal(): number;
    equals(o: unknown): boolean;
    toString(): string;
    toJSON(): GoalJSON;
}

/**
 * Dig a tunnel in a certain direction, but if you have to deviate from the path, go back to where you started
 */
declare class GoalStrictDirection implements Goal {
    readonly x: number;
    readonly y: number;
    readonly z: number;
    readonly dx: number;
    readonly dz: number;
    constructor(origin: BlockPos, direction: Direction);
    constructor(x: number, y: number, z: number, direction: Direction);
    isInGoal(x: number | BlockPos, y?: number, z?: number): boolean;
    heuristic(x: number | BlockPos, y?: number, z?: number): number;
    heuristicAtGoal(): number;
    equals(o: unknown): boolean;
    toString(): string;
    toJSON(): GoalJSON;
    private directionName;
}

declare class GoalThreeBlocks extends GoalTwoBlocks {
    constructor(pos: BlockPos);
    constructor(x: number, y: number, z: number);
    isInGoal(x: number | BlockPos, y?: number, z?: number): boolean;
    heuristic(x: number | BlockPos, y?: number, z?: number): number;
    equals(o: unknown): boolean;
    toString(): string;
    toJSON(): GoalJSON;
}

declare class GoalRunAwayNoGoal extends GoalRunAway {
    constructor(distance: number, ...from: BlockPos[]);
    constructor(distance: number, maintainY: number | null, ...from: BlockPos[]);
    constructor(distance: number, from: BlockPos[]);
    constructor(distance: number, maintainY: number | null, from: BlockPos[]);
    isInGoal(_x: number | BlockPos, _y?: number, _z?: number): boolean;
    heuristicAtGoal(): number;
    toJSON(): GoalJSON;
}

declare class GoalBreak extends GoalGetToBlock {
    constructor(pos: BlockPos);
    isInGoal(x: number | BlockPos, y?: number, z?: number): boolean;
    toString(): string;
    toJSON(): GoalJSON;
}

declare class GoalAdjacent extends GoalGetToBlock {
    private readonly allowSameLevel;
    private readonly no;
    constructor(pos: BlockPos, no: BlockPos, allowSameLevel: boolean);
    isInGoal(x: number | BlockPos, y?: number, z?: number): boolean;
    heuristic(x: number | BlockPos, y?: number, z?: number): number;
    equals(o: unknown): boolean;
    toString(): string;
    toJSON(): GoalJSON;
}

declare class GoalPlace extends GoalBlock {
    constructor(placeAt: BlockPos);
    heuristic(x: number | BlockPos, y?: number, z?: number): number;
    toString(): string;
    toJSON(): GoalJSON;
}

declare class GoalBreakFromAbove extends GoalGetToBlock {
    isInGoal(x: number | BlockPos, y?: number, z?: number): boolean;
    toJSON(): GoalJSON;
}

declare class JankyGoalComposite implements Goal {
    readonly primary: Goal;
    readonly fallback: Goal;
    constructor(primary: Goal, fallback: Goal);
    isInGoal(x: number, y: number, z: number): boolean;
    isInGoalWithWorld(x: number, y: number, z: number, world: WorldLike): boolean;
    heuristic(x: number, y: number, z: number): number;
    heuristicAtGoal(): number;
    equals(o: unknown): boolean;
    toString(): string;
    toJSON(): GoalJSON;
}

declare class GoalXZMaintainY extends GoalXZ {
    heuristic(x: number | BlockPos, y?: number, z?: number): number;
    toString(): string;
    toJSON(): GoalJSON;
}

interface GoalPlaceBlockOptions {
    /** Maximum block distance from the feet (node) to the target block. Default 3. */
    range?: number;
    /** Directions from the target to adjacent reference blocks to consider. Default all six. */
    faces?: Direction[];
    /** Require line of sight to the placement face. Default true. */
    LOS?: boolean;
    /** Optional bound world for direct isInGoal calls; A* / arrival checks pass the world explicitly. */
    world?: WorldLike;
}
declare class GoalPlaceBlock implements Goal, IGoalRenderPos {
    readonly x: number;
    readonly y: number;
    readonly z: number;
    readonly range: number;
    readonly rangeSq: number;
    readonly LOS: boolean;
    readonly faces: Direction[];
    private readonly boundWorld;
    constructor(pos: BlockPos, options?: GoalPlaceBlockOptions);
    constructor(pos: BlockPos, world: WorldLike, options?: GoalPlaceBlockOptions);
    constructor(x: number, y: number, z: number, options?: GoalPlaceBlockOptions);
    getGoalPos(): BlockPos;
    private withinRange;
    isInGoal(x: number | BlockPos, y?: number, z?: number): boolean;
    isInGoalWithWorld(x: number, y: number, z: number, world: WorldLike): boolean;
    heuristic(x: number | BlockPos, y?: number, z?: number): number;
    heuristicAtGoal(): number;
    equals(o: unknown): boolean;
    toString(): string;
    toJSON(): GoalJSON;
}

/** Optional extension for goals whose isInGoal depends on the world (LOS, placement faces...). */
interface WorldAwareGoal extends Goal {
    isInGoalWithWorld(x: number, y: number, z: number, world: WorldLike): boolean;
}
/** Evaluates a goal against a world when it supports world-aware evaluation. */
declare function goalIsInGoal(goal: Goal, x: number, y: number, z: number, world?: WorldLike | null): boolean;
type GoalCodec = (json: GoalJSON) => Goal;
declare function registerGoalCodec(type: string, fromJSON: GoalCodec): void;
declare function goalFromJSON(json: GoalJSON): Goal;
/**
 * Sets the settings instance consulted by goal heuristics (GoalXZ costHeuristic, GoalAxis
 * axisHeight, and coordinate censoring in toString). Upstream reads BaritoneAPI.getSettings();
 * the TypeScript port keeps Settings per Baritone instance, so the owning instance sets it here.
 */
declare function setGoalSettings(settings: Settings): void;
declare function getGoalSettings(): Settings;
/**
 * Runs `fn` with `settings` as the goal settings, restoring the previous binding afterwards.
 * The port keeps Settings per Baritone instance while upstream Goal methods read the global
 * BaritoneAPI settings (frozen Goal contract). The main thread wraps every Baritone entry point
 * (tick handler, command execution) in withGoalSettings, and each path worker sets its own
 * settings once at startup (one worker per Baritone), so goal heuristics and censoring always
 * see the owning bot's settings.
 */
declare function withGoalSettings<T>(settings: Settings, fn: () => T): T;

/**
 * An abstract Goal for pathing, can be anything from a specific block to just a Y coordinate.
 *
 * @author leijurv
 */
interface Goal {
    /**
     * Returns whether or not the specified position meets the requirement for this goal.
     */
    isInGoal(x: number, y: number, z: number): boolean;
    /**
     * Estimate the number of ticks it will take to get to the goal.
     */
    heuristic(x: number, y: number, z: number): number;
    /**
     * Returns the heuristic at the goal, i.e. {@code heuristic() == heuristic(x,y,z)} when
     * {@code isInGoal(x,y,z) == true}. Corresponds to Java's no-arg {@code Goal#heuristic()},
     * whose default is 0.
     */
    heuristicAtGoal?(): number;
    toString(): string;
    toJSON(): GoalJSON;
}
interface GoalJSON {
    type: string;
    [k: string]: unknown;
}

declare class MovementStatus {
    static readonly PREPPING: MovementStatus;
    static readonly WAITING: MovementStatus;
    static readonly RUNNING: MovementStatus;
    static readonly SUCCESS: MovementStatus;
    static readonly UNREACHABLE: MovementStatus;
    static readonly FAILED: MovementStatus;
    static readonly CANCELED: MovementStatus;
    private static readonly VALUES;
    readonly name: string;
    private readonly complete;
    private constructor();
    isComplete(): boolean;
    toString(): string;
    static values(): readonly MovementStatus[];
}

interface IMovement {
    getCost(): number;
    update(): MovementStatus;
    reset(): void;
    resetBlockCache(): void;
    safeToCancel(): boolean;
    calculatedWhileLoaded(): boolean;
    getSrc(): BetterBlockPos;
    getDest(): BetterBlockPos;
    getDirection(): BlockPos;
}

/**
 * An abstract path. TS abstract class so the upstream default methods exist with
 * the same names; upstream Optional<IPath> becomes IPath | null.
 */
declare abstract class IPath {
    abstract movements(): IMovement[];
    abstract positions(): BetterBlockPos[];
    postProcess(): IPath;
    length(): number;
    abstract getGoal(): Goal;
    abstract getNumNodesConsidered(): number;
    getSrc(): BetterBlockPos;
    getDest(): BetterBlockPos;
    ticksRemainingFrom(pathPosition: number): number;
    cutoffAtLoadedChunks(_bsi: unknown): IPath;
    staticCutoff(_destination: Goal): IPath;
    sanityCheck(): void;
}

interface IPathExecutor {
    getPath(): IPath;
    getPosition(): number;
}

declare enum PathCalculationResultType {
    SUCCESS_TO_GOAL = "SUCCESS_TO_GOAL",
    SUCCESS_SEGMENT = "SUCCESS_SEGMENT",
    FAILURE = "FAILURE",
    CANCELLATION = "CANCELLATION",
    EXCEPTION = "EXCEPTION"
}
/**
 * Why a search did not produce a path:
 * - exhausted: the search space was exhausted (proven no path under the current world view)
 * - timeout: the search stopped on its primary/failure timeout without exhausting the graph;
 *   non-terminal and retryable
 * - exception: the search/worker failed with an error (engine exception, malformed result,
 *   worker promise rejection / worker error / exit). The error text is exposed through
 *   PathingBehavior#getLastCalcError().
 */
type PathFailureReason = 'exhausted' | 'timeout' | 'exception';
declare class PathCalculationResult {
    static readonly Type: typeof PathCalculationResultType;
    private readonly path;
    private readonly type;
    private readonly failureReason;
    constructor(type: PathCalculationResultType, path?: IPath | null, failureReason?: PathFailureReason | null);
    getPath(): IPath | null;
    getType(): PathCalculationResultType;
    /** Set when getType() === FAILURE; null for other result types. */
    getFailureReason(): PathFailureReason | null;
}

interface IPathFinder {
    getGoal(): Goal;
    calculate(primaryTimeout: number, failureTimeout: number): PathCalculationResult;
    isFinished(): boolean;
    pathToMostRecentNodeConsidered(): IPath | null;
    bestPathSoFar(): IPath | null;
}

interface IBehavior extends AbstractGameEventListener {
}

/**
 * Abstract class (not interface) so the upstream default methods exist with the same names.
 * Upstream Optional<T> becomes T | null.
 */
declare abstract class IPathingBehavior extends AbstractGameEventListener implements IBehavior {
    ticksRemainingInSegment(includeCurrentMovement?: boolean): number | null;
    abstract estimatedTicksToGoal(): number | null;
    abstract getGoal(): Goal | null;
    abstract isPathing(): boolean;
    hasPath(): boolean;
    abstract cancelEverything(): boolean;
    abstract forceCancel(): void;
    getPath(): IPath | null;
    abstract getInProgress(): IPathFinder | null;
    abstract getCurrent(): IPathExecutor | null;
    abstract getNext(): IPathExecutor | null;
    /**
     * Starting block of the current path (see PathingBehavior#pathStart). On the concrete
     * upstream class rather than IPathingBehavior, but processes call it through
     * IBaritone#getPathingBehavior().
     */
    abstract pathStart(): BetterBlockPos;
    /**
     * Last failed search reason (proven exhausted, non-terminal timeout, or engine exception);
     * null when unavailable / after a successful search or a new session reset.
     */
    getLastCalcFailureReason(): PathFailureReason | null;
    /** Error text for a search failure with reason 'exception'; null otherwise. */
    getLastCalcError(): string | null;
    /**
     * Monotonic goal-session epoch. Incremented whenever a new goal/search session begins (new
     * goal request, direct search request for a new goal) and on explicit cancellation;
     * continuation/plan-ahead searches and automatic timeout retries of an in-flight goal keep
     * the same epoch. Failures record the epoch at which they happened (see
     * getLastCalcFailureEpoch): listeners or pollers can compare that with the current epoch (or
     * with the epoch captured right after starting their goto) to ignore stale failures.
     */
    getGoalEpoch(): number;
    /** Epoch in which the last recorded calc failure happened; 0 when no failure is recorded. */
    getLastCalcFailureEpoch(): number;
    /**
     * Start a new goal/search session: advances getGoalEpoch() and clears stale failure/timeout
     * state and queued failure events. Concrete PathingBehavior implements; default no-op for
     * minimal test doubles.
     */
    beginGoalSession(): number;
    /** Whether the latest search tick ended in a retryable timeout. */
    calcTimedOutLastTick(): boolean;
}

/**
 * A selection is an immutable object representing the current selection. The selection is commonly used for certain
 * types of build commands, however it can be used for anything.
 */
interface ISelection {
    /**
     * @return The first corner of this selection. This is meant to preserve the user's original first corner.
     */
    pos1(): BetterBlockPos;
    /**
     * @return The second corner of this selection. This is meant to preserve the user's original second corner.
     */
    pos2(): BetterBlockPos;
    /**
     * @return The {@link BetterBlockPos} with the lowest x, y, and z position in the selection.
     */
    min(): BetterBlockPos;
    /**
     * @return The opposite corner from the {@link #min()}.
     */
    max(): BetterBlockPos;
    /**
     * @return The size of this ISelection.
     */
    size(): Vec3i;
    /**
     * @return An {@link AABB} encompassing all blocks in this selection.
     */
    aabb(): AABB;
    /**
     * Returns a new {@link ISelection} expanded in the specified direction by the specified number of blocks.
     */
    expand(direction: Direction, blocks: number): ISelection;
    /**
     * Returns a new {@link ISelection} contracted in the specified direction by the specified number of blocks.
     *
     * Note that, for example, if the direction specified is UP, the bottom of the selection will be shifted up. If it
     * is DOWN, the top of the selection will be shifted down.
     */
    contract(direction: Direction, blocks: number): ISelection;
    /**
     * Returns a new {@link ISelection} shifted in the specified direction by the specified number of blocks. This moves
     * the whole selection.
     */
    shift(direction: Direction, blocks: number): ISelection;
}

/**
 * The selection manager handles setting Baritone's selections. You can set the selection here, as well as retrieving
 * the current selection.
 */
interface ISelectionManager {
    /**
     * Adds a new selection. The added selection is returned.
     */
    addSelection(selection: ISelection): ISelection;
    /**
     * Adds a new {@link ISelection} constructed from the given block positions. The new selection is returned.
     */
    addSelection(pos1: BetterBlockPos, pos2: BetterBlockPos): ISelection;
    /**
     * Removes the selection from the current selections.
     * @return The removed selection.
     */
    removeSelection(selection: ISelection): ISelection;
    /**
     * Removes all selections.
     * @return The selections that were removed, sorted from oldest to newest.
     */
    removeAllSelections(): ISelection[];
    /**
     * @return The current selections, sorted from oldest to newest.
     */
    getSelections(): ISelection[];
    /**
     * For anything expecting only one selection, this method is provided. However, to enforce multi-selection support,
     * this method will only return a selection if there is ONLY one.
     * @return The only selection, or null if there isn't only one.
     */
    getOnlySelection(): ISelection | null;
    /**
     * This method will always return the last selection. ONLY use this if you want to, for example, modify the most
     * recent selection based on user input. ALWAYS use {@link #getOnlySelection()} or, ideally,
     * {@link #getSelections()} for retrieving the content of selections.
     * @return The last selection, or null if it doesn't exist.
     */
    getLastSelection(): ISelection | null;
    /**
     * Replaces the specified {@link ISelection} with one expanded in the specified direction by the specified number of
     * blocks. Returns the new selection.
     */
    expand(selection: ISelection, direction: Direction, blocks: number): ISelection | null;
    /**
     * Replaces the specified {@link ISelection} with one contracted in the specified direction by the specified number
     * of blocks. Returns the new selection.
     */
    contract(selection: ISelection, direction: Direction, blocks: number): ISelection | null;
    /**
     * Replaces the specified {@link ISelection} with one shifted in the specified direction by the specified number of
     * blocks. Returns the new selection.
     */
    shift(selection: ISelection, direction: Direction, blocks: number): ISelection | null;
}

interface ILookBehavior extends IBehavior {
    /**
     * Updates the current target to aim at the specified rotation on the next tick.
     * `blockInteract` should be true when a block interaction needs the rotation.
     */
    updateTarget(rotation: Rotation, blockInteract: boolean): void;
    getAimProcessor(): IAimProcessor;
}

/**
 * An enum representing the inputs that control the player's behavior.
 * This includes moving, interacting with blocks, jumping, sneaking, and sprinting.
 */
declare enum Input {
    MOVE_FORWARD = "MOVE_FORWARD",
    MOVE_BACK = "MOVE_BACK",
    MOVE_LEFT = "MOVE_LEFT",
    MOVE_RIGHT = "MOVE_RIGHT",
    CLICK_LEFT = "CLICK_LEFT",
    CLICK_RIGHT = "CLICK_RIGHT",
    JUMP = "JUMP",
    SNEAK = "SNEAK",
    SPRINT = "SPRINT"
}

interface IInputOverrideHandler extends IBehavior {
    isInputForcedDown(input: Input): boolean;
    setInputForceState(input: Input, forced: boolean): void;
    clearAllKeys(): void;
    /** Concrete InputOverrideHandler exposes this; used by PathExecutor#cancel. */
    getBlockBreakHelper?(): {
        stopBreakingBlock(): void;
    };
}

interface IWorldProvider {
    getCurrentWorld(): IWorldData | null;
    ifWorldLoaded(callback: (worldData: IWorldData) => void): void;
}

declare enum PathingCommandType {
    /** Set the goal and path. With a null goal, continue along the current path and goal. */
    SET_GOAL_AND_PATH = "SET_GOAL_AND_PATH",
    /** Has no effect on the current goal or path, just requests a pause. */
    REQUEST_PAUSE = "REQUEST_PAUSE",
    /** Set the goal (regardless of null), and request a cancel of the current path (when safe). */
    CANCEL_AND_SET_GOAL = "CANCEL_AND_SET_GOAL",
    /** Set the goal and path; revalidate and cancel if no longer valid when cancelOnGoalInvalidation is true. */
    REVALIDATE_GOAL_AND_PATH = "REVALIDATE_GOAL_AND_PATH",
    /** Set the goal and path; cancel the current path if the goals are not equal. */
    FORCE_REVALIDATE_GOAL_AND_PATH = "FORCE_REVALIDATE_GOAL_AND_PATH",
    /** Go and ask the next process what to do. */
    DEFER = "DEFER",
    /** Sets the goal and calculates a path, but pauses instead of immediately starting the path. */
    SET_GOAL_AND_PAUSE = "SET_GOAL_AND_PAUSE"
}

declare class PathingCommand {
    readonly goal: Goal | null;
    readonly commandType: PathingCommandType;
    constructor(goal: Goal | null, commandType: PathingCommandType);
    toString(): string;
}

interface IBaritoneProcess {
    isActive(): boolean;
    onTick(calcFailed: boolean, isSafeToCancel: boolean): PathingCommand | null;
    isTemporary(): boolean;
    onLostControl(): void;
    priority(): number;
    displayName(): string;
    displayName0(): string;
}

interface IPathingControlManager {
    registerProcess(process: IBaritoneProcess): void;
    mostRecentInControl(): IBaritoneProcess | null;
    mostRecentCommand(): PathingCommand | null;
}

interface ICustomGoalProcess extends IBaritoneProcess {
    setGoal(goal: Goal | null): void;
    path(): void;
    getGoal(): Goal | null;
    mostRecentGoal(): Goal | null;
    setGoalAndPath(goal: Goal | null): void;
}

declare class BlockOptionalMeta {
    private readonly block;
    private readonly propertiesDescription;
    private readonly blockstates;
    private readonly stateIds;
    private readonly stackHashSet;
    constructor(block: BlockDef);
    constructor(block: BlockDef, considerSilkTouch: boolean);
    constructor(selector: string);
    constructor(selector: BlockOptionalMeta, considerSilkTouch: boolean);
    getBlock(): BlockDef;
    matches(block: BlockDef): boolean;
    matches(state: BlockState): boolean;
    matches(stack: ItemLike): boolean;
    getAnyBlockState(): BlockState | null;
    getAllBlockStates(): Set<BlockState>;
    stateHashes(): ReadonlySet<number>;
    stackHashes(): ReadonlySet<number>;
    toString(): string;
}

/**
 * but it rescans the world every once in a while so it doesn't get fooled by its cache
 */
interface IGetToBlockProcess extends IBaritoneProcess {
    getToBlock(block: BlockOptionalMeta): void;
    getToBlock(block: BlockDef): void;
    blacklistClosest(): boolean;
}

type BlockOptionalMetaLookupInput = BlockOptionalMeta | BlockDef | string;
/**
 * @author Brady
 * @since 9/23/2018
 */
declare class BlockOptionalMetaLookup {
    private readonly blockSet;
    private readonly blockStateSet;
    private readonly stackHashes;
    private readonly boms;
    constructor(boms: readonly BlockOptionalMeta[], considerSilkTouch: boolean);
    constructor(elements: readonly BlockOptionalMetaLookupInput[]);
    constructor(...elements: BlockOptionalMetaLookupInput[]);
    has(block: BlockDef): boolean;
    has(state: BlockState): boolean;
    has(stack: ItemLike): boolean;
    /** Fast state-id membership used by the world scanners (same set as has(BlockState)). */
    hasStateId(stateId: number): boolean;
    blocks(): BlockOptionalMeta[];
    toString(): string;
}

/**
 * @author Brady
 * @since 9/23/2018
 */
interface IMineProcess extends IBaritoneProcess {
    /**
     * Begin to search for and mine the specified blocks until
     * the number of specified items to get from the blocks that
     * are mined.
     *
     * @param quantity The total number of items to get
     * @param blocks   The blocks to mine
     */
    mineByName(quantity: number, ...blocks: string[]): void;
    /**
     * Begin to search for and mine the specified blocks.
     *
     * @param blocks The blocks to mine
     */
    mineByName(...blocks: string[]): void;
    /**
     * Begin to search for and mine the specified blocks until
     * the number of specified items to get from the blocks that
     * are mined. This is based on the first target block to mine.
     *
     * @param quantity The number of items to get from blocks mined
     * @param filter   The blocks to mine
     */
    mine(quantity: number, filter: BlockOptionalMetaLookup): void;
    /**
     * Begin to search for and mine the specified blocks.
     *
     * @param filter The blocks to mine
     */
    mine(filter: BlockOptionalMetaLookup): void;
    /**
     * Begin to search for and mine the specified blocks.
     *
     * @param quantity The total number of items to get
     * @param boms     The blocks to mine
     */
    mine(quantity: number, ...boms: Array<BlockOptionalMeta | BlockDef>): void;
    /**
     * Begin to search for and mine the specified blocks.
     *
     * @param boms The blocks to mine
     */
    mine(...boms: Array<BlockOptionalMeta | BlockDef>): void;
    /**
     * Cancels the current mining task
     */
    cancel(): void;
}

type EntityPredicate = (entity: EntityLike) => boolean;
type ItemPredicate = (stack: ItemLike) => boolean;
interface IFollowProcess extends IBaritoneProcess {
    /**
     * Set the follow target to any entities matching this predicate
     *
     * @param filter the predicate
     */
    follow(filter: EntityPredicate): void;
    /**
     * Try to pick up any items matching this predicate
     *
     * @param filter the predicate
     */
    pickup(filter: ItemPredicate): void;
    /**
     * @return The entities that are currently being followed. null if not currently following, empty if nothing matches the predicate
     */
    following(): EntityLike[] | null;
    currentFilter(): EntityPredicate | null;
    /**
     * Cancels the follow behavior, this will clear the current follow target.
     */
    cancel(): void;
}

interface IFarmProcess extends IBaritoneProcess {
    /**
     * Begin to search for crops to farm with in specified aria
     * from specified location.
     *
     * @param range The distance from center to farm from
     * @param pos   The center position to base the range from
     */
    farm(range: number, pos: BlockPos | null): void;
    /**
     * Begin to search for nearby crops to farm.
     * Upstream default `farm()` calls `farm(0, null)`.
     */
    farm(): void;
    /**
     * Begin to search for crops to farm with in specified aria
     * from the position the command was executed.
     *
     * @param range The distance to search for crops to farm
     */
    farm(range: number): void;
}

interface IExploreProcess extends IBaritoneProcess {
    explore(centerX: number, centerZ: number): void;
    applyJsonFilter(path: string, invert: boolean): void;
}

/**
 * Basic representation of a schematic. Provides the dimensions and the desired state for a given position relative to
 * the origin.
 */
interface ISchematic {
    /**
     * Does the block at this coordinate matter to the schematic?
     */
    inSchematic(x: number, y: number, z: number, currentState: BlockState | null): boolean;
    size(axis: DirectionAxis): number;
    /**
     * Returns the desired block state at a given (X, Y, Z) position relative to the origin (0, 0, 0).
     */
    desiredState(x: number, y: number, z: number, current: BlockState | null, approxPlaceable: BlockState[]): BlockState;
    /** Resets possible caches to avoid wrong behavior when moving the schematic around. */
    reset(): void;
    /** The width (X axis length) of this schematic. */
    widthX(): number;
    /** The height (Y axis length) of this schematic. */
    heightY(): number;
    /** The length (Z axis length) of this schematic. */
    lengthZ(): number;
}

/**
 * @author Brady
 * @since 1/15/2019
 */
interface IBuilderProcess extends IBaritoneProcess {
    /**
     * Requests a build for the specified schematic, labeled as specified, with the specified origin.
     *
     * @param name      A user-friendly name for the schematic
     * @param schematic The object representation of the schematic
     * @param origin    The origin position of the schematic being built
     */
    build(name: string, schematic: ISchematic, origin: Vec3i): void;
    /**
     * Requests a build for the specified schematic, labeled as specified, with the specified origin.
     *
     * @param name      A user-friendly name for the schematic
     * @param schematic The file path of the schematic
     * @param origin    The origin position of the schematic being built
     * @return Whether or not the schematic was able to load from file
     */
    build(name: string, schematic: string, origin: Vec3i): boolean;
    /**
     * @deprecated Use build(name, file, origin) with the schematic file path.
     */
    build(schematicFile: string, origin: BlockPos): boolean;
    buildOpenSchematic(): void;
    buildOpenLitematic(i: number): void;
    pause(): void;
    isPaused(): boolean;
    resume(): void;
    clearArea(corner1: BlockPos, corner2: BlockPos): void;
    /**
     * @return A list of block states that are estimated to be placeable by this builder process. You can use this in
     * schematics, for example, to pick a state that the builder process will be happy with, because any variation will
     * cause it to give up. This is updated every tick, but only while the builder process is active.
     */
    getApproxPlaceable(): BlockState[];
    /**
     * Returns the lower bound of the current mining layer if buildInLayers is true.
     * If buildInLayers is false, this will return null.
     * @return The lower bound of the current mining layer
     */
    getMinLayer(): number | null;
    /**
     * Returns the upper bound of the current mining layer if buildInLayers is true.
     * If buildInLayers is false, this will return null.
     * @return The upper bound of the current mining layer
     */
    getMaxLayer(): number | null;
}

/**
 * A type of {@link IGameEventListener} that can have additional listeners
 * registered so that they receive the events that are dispatched to this
 * listener.
 *
 * @author Brady
 * @since 11/14/2018
 */
interface IEventBus extends IGameEventListener {
    /**
     * Registers the specified {@link IGameEventListener} to this event bus
     *
     * @param listener The listener
     */
    registerEventListener(listener: IGameEventListener): void;
}

/**
 * Registry class allowing registration and unregistration of entries. Newly registered entries are
 * encountered first during iteration (so they can override older ones); `descendingStream` returns
 * entries in registration order.
 */
declare class Registry<V> {
    private readonly list;
    private readonly registeredSet;
    /** The entries currently in this registry, newest first (live, read-only view). */
    get entries(): readonly V[];
    registered(entry: V): boolean;
    register(entry: V): boolean;
    unregister(entry: V): void;
    [Symbol.iterator](): Iterator<V>;
    /** Newest entries first (iteration order). */
    stream(): V[];
    /** Oldest entries first (registration order). */
    descendingStream(): V[];
}

declare const ChatFormatting: {
    readonly RED: "RED";
    readonly GRAY: "GRAY";
    readonly DARK_GRAY: "DARK_GRAY";
    readonly WHITE: "WHITE";
};
type ChatFormatting = typeof ChatFormatting[keyof typeof ChatFormatting];

interface IBaritoneCommandHost extends IBaritone {
    getCommandManager(): ICommandManager;
    /** Mirrors Helper.logDirect(String, ChatFormatting) after the multiline split. */
    logDirect(message: string, color?: ChatFormatting): void;
    /** Mirrors Helper.logNotification(String, boolean). */
    logNotification(message: string, error?: boolean): void;
    /** Resolves `<dataDir>/<name>` for settings load/save (default: SETTINGS_DEFAULT_NAME). */
    settingsFile(name?: string): string;
    /** Persists the current settings to the default settings file via SettingsUtil.save. */
    saveSettings(): void;
    /** Phase 2 hook: upstream IBaritone.openClick() used by `click`. */
    openClick?(): void;
    /** Phase 2 hook: upstream Minecraft.gameDirectory used by `explorefilter`. */
    getGameDirectory?(): string | undefined;
    /** Phase 2 hook: upstream BaritoneAPI.getProvider().getWorldScanner() used by `path` and `mine`. */
    getWorldScanner?(): {
        repack(ctx: IPlayerContext$1): number;
    } | undefined;
}

declare class ArgType<T> {
    static readonly Integer: ArgType<number>;
    static readonly Long: ArgType<number>;
    static readonly Float: ArgType<number>;
    static readonly Double: ArgType<number>;
    static readonly Boolean: ArgType<boolean>;
    readonly name: string;
    readonly _type: T;
    constructor(name: string);
    getName(): string;
    toString(): string;
}

interface IDatatypeContext {
    getBaritone(): IBaritone;
    getConsumer(): IArgConsumer;
}

interface IDatatype {
    tabComplete(ctx: IDatatypeContext): string[];
}

interface IDatatypeFor<T> extends IDatatype {
    get(ctx: IDatatypeContext): T;
}

interface IDatatypePost<T, O> extends IDatatype {
    apply(ctx: IDatatypeContext, original: O | null): T;
}

/** Mirrors a Java enum class: matched case-insensitively by constant name (and string value). */
type EnumLike<E> = {
    readonly [key: string]: E;
};
interface ICommandArgument {
    getIndex(): number;
    getValue(): string;
    getRawRest(): string;
    getEnum<E>(enumClass: EnumLike<E>): E;
    getAs<T>(type: ArgType<T>): T;
    is<T>(type: ArgType<T>): boolean;
    getAs<T, S>(type: ArgType<T>, stateType: ArgType<S>, state: S): T;
    is<T, S>(type: ArgType<T>, stateType: ArgType<S>, state: S): boolean;
}

interface IArgConsumer {
    getArgs(): ICommandArgument[];
    getConsumed(): ICommandArgument[];
    has(num: number): boolean;
    hasAny(): boolean;
    hasAtMost(num: number): boolean;
    hasAtMostOne(): boolean;
    hasExactly(num: number): boolean;
    hasExactlyOne(): boolean;
    peek(index?: number): ICommandArgument;
    is<T>(type: ArgType<T>, index?: number): boolean;
    peekString(index?: number): string;
    peekEnum<E>(enumClass: EnumLike<E>, index?: number): E;
    peekEnumOrNull<E>(enumClass: EnumLike<E>, index?: number): E | null;
    peekAs<T>(type: ArgType<T>, index?: number): T;
    peekAsOrDefault<T>(type: ArgType<T>, def: T, index?: number): T;
    peekAsOrNull<T>(type: ArgType<T>, index?: number): T | null;
    peekDatatype<T>(datatype: IDatatypeFor<T>): T;
    peekDatatype<T, O>(datatype: IDatatypePost<T, O>, original?: O | null): T;
    peekDatatypeOrNull<T>(datatype: IDatatypeFor<T>): T | null;
    peekDatatypeOrNull<T, O>(datatype: IDatatypePost<T, O>, original?: O | null): T | null;
    peekDatatypePost<T, O>(datatype: IDatatypePost<T, O>, original: O | null): T;
    peekDatatypePostOrDefault<T, O>(datatype: IDatatypePost<T, O>, original: O | null, def: T): T;
    peekDatatypePostOrNull<T, O>(datatype: IDatatypePost<T, O>, original: O | null): T | null;
    peekDatatypeFor<T>(datatype: IDatatypeFor<T>): T;
    peekDatatypeForOrDefault<T>(datatype: IDatatypeFor<T>, def: T): T;
    peekDatatypeForOrNull<T>(datatype: IDatatypeFor<T>): T | null;
    get(): ICommandArgument;
    getString(): string;
    getEnum<E>(enumClass: EnumLike<E>): E;
    getEnumOrDefault<E>(enumClass: EnumLike<E>, def: E): E;
    getEnumOrNull<E>(enumClass: EnumLike<E>): E | null;
    getAs<T>(type: ArgType<T>): T;
    getAsOrDefault<T>(type: ArgType<T>, def: T): T;
    getAsOrNull<T>(type: ArgType<T>): T | null;
    getDatatypePost<T, O>(datatype: IDatatypePost<T, O>, original: O | null): T;
    getDatatypePostOrDefault<T, O>(datatype: IDatatypePost<T, O>, original: O | null, def: T): T;
    getDatatypePostOrNull<T, O>(datatype: IDatatypePost<T, O>, original: O | null): T | null;
    getDatatypeFor<T>(datatype: IDatatypeFor<T>): T;
    getDatatypeForOrDefault<T>(datatype: IDatatypeFor<T>, def: T): T;
    getDatatypeForOrNull<T>(datatype: IDatatypeFor<T>): T | null;
    tabCompleteDatatype(datatype: IDatatype): string[];
    rawRest(): string;
    requireMin(min: number): void;
    requireMax(max: number): void;
    requireExactly(args: number): void;
    hasConsumed(): boolean;
    consumed(): ICommandArgument;
    consumedString(): string;
    copy(): IArgConsumer;
}

interface ICommand {
    execute(label: string, args: IArgConsumer): void;
    tabComplete(label: string, args: IArgConsumer): string[];
    getShortDesc(): string;
    getLongDesc(): string[];
    getNames(): readonly string[];
    hiddenFromHelp(): boolean;
}

interface ICommandManager {
    getBaritone(): IBaritoneCommandHost;
    getRegistry(): Registry<ICommand>;
    getCommand(name: string): ICommand | null;
    execute(input: string): ICommand | null;
    executeArgs(args: readonly string[]): ICommand | null;
    executeExpanded(label: string, args: ICommandArgument[]): ICommand | null;
    tabComplete(prefix: string): string[];
    tabCompleteExpanded(label: string, args: ICommandArgument[]): string[];
}

/**
 * Essentially, a "rule" for the path finder, prevents proposed movements from attempting to venture
 * into the world border, and prevents actual movements from placing blocks in the world border.
 */
declare class BetterWorldBorder {
    private readonly minX;
    private readonly maxX;
    private readonly minZ;
    private readonly maxZ;
    constructor(border: WorldBorderLike);
    entirelyContains(x: number, z: number): boolean;
    canPlaceAt(x: number, z: number): boolean;
}

interface BlockStateInterfaceOptions {
    /** When false, reads only the cached 2-bit world (upstream `pathThroughCachedOnly`). */
    useTheRealWorld?: boolean;
    /** Upstream BlockStateInterface#worldBorder; defaults to the vanilla world border. */
    worldBorder?: WorldBorderLike;
}
declare class BlockStateInterface {
    readonly minY: number;
    readonly maxY: number;
    readonly height: number;
    readonly worldBorder: BetterWorldBorder;
    private readonly loaded;
    private readonly worldData;
    private readonly useTheRealWorld;
    private prevRegion;
    private cache;
    constructor(loaded: LoadedChunkSource, worldData?: IWorldData | null, options?: BlockStateInterfaceOptions);
    /** Start memoizing block lookups for the current search (upstream claimCache). */
    claimCache(): void;
    releaseCache(): void;
    get0(x: number, y: number, z: number): BlockState;
    get0Pos(pos: BlockPos): BlockState;
    protected getUncached(x: number, y: number, z: number): BlockState;
    worldContainsLoadedChunk(blockX: number, blockZ: number): boolean;
    isLoaded(x: number, z: number): boolean;
    private getRegion;
    /** Fresh interface over the player's current world (upstream `new BlockStateInterface(ctx)`). */
    static get(ctx: IPlayerContext$1, pos: BlockPos): BlockState;
    static getBlock(ctx: IPlayerContext$1, pos: BlockPos): BlockDef;
}

interface IElytraProcess extends IBaritoneProcess {
    repackChunks(): void;
    /**
     * @return Where it is currently flying to, null if not active
     */
    currentDestination(): BlockPos | null;
    /**
     * @return Current active path, empty if not active or no path has been calculated yet
     */
    getPath(): BetterBlockPos[];
    pathTo(destination: BlockPos): void;
    pathTo(destination: Goal | null): void;
    /**
     * Resets the state of the process but will maintain the same destination and will try to keep flying
     */
    resetState(): void;
    /**
     * @return true if the pathfinder is loaded and elytra is actually usable
     */
    isLoaded(): boolean;
    isSafeToCancel(): boolean;
}

/**
 * A type of game event listener that is given Baritone instance context.
 *
 * @author Brady
 * @since 8/1/2018
 */
declare class Behavior extends AbstractGameEventListener implements IBehavior {
    readonly baritone: IBaritone;
    readonly ctx: IPlayerContext$1;
    constructor(baritone: IBaritone);
}

declare class InventoryBehavior extends Behavior {
    ticksSinceLastInventoryMove: number;
    lastTickRequestedMove: [number, number] | null;
    constructor(baritone: IBaritone);
    onTick(event: TickEvent): void;
    attemptToPutOnHotbar(inMainInvy: number, disallowedHotbar: (i: number) => boolean): boolean;
    getTempHotbarSlot(disallowedHotbar: (i: number) => boolean): number | null;
    private requestSwapWithHotBar;
    private stationaryForInventoryMove;
    private firstValidThrowaway;
    private bestToolAgainst;
    hasGenericThrowaway(): boolean;
    selectThrowawayForLocation(select: boolean, x: number, y: number, z: number): boolean;
    throwaway(select: boolean, desired: (stack: ItemLike) => boolean): boolean;
    throwawayWithInventory(select: boolean, desired: (stack: ItemLike) => boolean, allowInventory: boolean): boolean;
}

interface BreakGuardWorld {
    /**
     * Monotonically increasing revision of this world view's block contents. It increments whenever
     * block states visible through the view may have changed: chunk load/unload, block update,
     * cached-chunk update/eviction or dimension reset. Within one revision getBlockState/isLoaded
     * answers are stable, so a guard may cache world reads/results keyed by this revision.
     */
    readonly revision: number;
    /** Block state at world coordinates in this guard's view, or null when the chunk is not loaded. */
    getBlockState(x: number, y: number, z: number): BlockState | null;
    isLoaded(x: number, z: number): boolean;
}
interface BreakGuardBlockInfo {
    readonly name: string;
    readonly stateId: number;
    readonly state: BlockState;
}
/**
 * Returns true when the block may be broken, false to treat it as protected/unbreakable.
 */
type BreakGuard = (pos: BlockPos, blockInfo: BreakGuardBlockInfo, world: BreakGuardWorld) => boolean;
/** Register (or clear with null) the process/thread-wide break guard. */
declare function registerBreakGuard(guard: BreakGuard | null): void;
declare function getRegisteredBreakGuard(): BreakGuard | null;

type DimensionName = 'overworld' | 'nether' | 'end';
interface DimensionInfo {
    readonly name: DimensionName;
    /**
     * DimensionType#logicalHeight(): the height used in the world data directory name
     * and the nether roof check in CachedChunk.
     */
    readonly logicalHeight: number;
    /** DimensionType#minY(): the world y of the bottom block layer. */
    readonly minY: number;
}

type BlockCoord = [number, number, number];
type SettingsSnapshot = Record<string, unknown>;
interface ItemLikeSnapshot {
    type: number;
    name: string;
    count: number;
    enchantments?: {
        name: string;
        level: number;
    }[];
    /** Damage taken (vanilla ItemStack#getDamageValue) when the item exposes durability. */
    damage?: number;
    /** Max durability (vanilla ItemStack#getMaxDamage) when the item exposes durability. */
    maxDamage?: number;
}
interface WorkerPlayerSnapshot {
    effects: {
        name: string;
        amplifier: number;
    }[];
    /** Player entity position at snapshot time (x, y, z); used by worker-side world scans. */
    position?: BlockCoord;
    attributes: Record<string, number>;
    inventory: {
        items: ItemLikeSnapshot[];
        selected: number;
        offhand: ItemLikeSnapshot[];
    };
    creative: boolean;
    foodLevel: number;
    equipment?: Partial<Record<EquipmentSlot, ItemLikeSnapshot>>;
}
interface WorldBorderSnapshot {
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
}
/**
 * Worker-side snapshot of BuilderCalculationContext's schematic and placement/breaking costs.
 * Reconstructed into a builder-flavoured CalculationContext by pathWorker.createCalculationContext.
 */
interface BuilderContextSnapshot {
    origin: BlockCoord;
    widthX: number;
    heightY: number;
    lengthZ: number;
    /**
     * Desired block state id for each local schematic cell, indexed
     * `(y * lengthZ + z) * widthX + x`; -1 when the schematic does not include the cell.
     */
    schematicStates: Int32Array;
    /** State ids in BuilderCalculationContext.placeable (approxPlaceable(9)). */
    placeableStateIds: number[];
    placeBlockCost: number;
    hasThrowaway: boolean;
    breakCorrectBlockPenaltyMultiplier: number;
    placeIncorrectBlockPenaltyMultiplier: number;
}
interface CalculationContextSnapshot {
    settings: SettingsSnapshot;
    player: WorkerPlayerSnapshot;
    worldBorder: WorldBorderSnapshot;
    minY: number;
    maxY: number;
    dimensionName: string;
    /** Optional custom CalculationContext overrides (ElytraProcess#WalkOffCalculationContext). */
    allowFallIntoLava?: boolean;
    minFallHeight?: number;
    maxFallHeightNoWater?: number;
    /** True when costOfPlacingAt / breakCostMultiplierAt / placeBucketCost must return COST_INF. */
    forbidBlockChanges?: boolean;
    /** Custom CalculationContext jumpPenalty override (BuilderCalculationContext: +10). */
    jumpPenalty?: number;
    /** Custom CalculationContext backtrackCostFavoringCoefficient override (Builder: 1). */
    backtrackCostFavoringCoefficient?: number;
    /** Present when the search uses BuilderCalculationContext. */
    builder?: BuilderContextSnapshot;
}
/** Entity snapshot used by worker-side Avoidance.create (mirrors the main-thread entity filters). */
interface AvoidanceEntitySnapshot {
    name: string;
    /** Namespaced entity type (EntityLike.getType), when the adapter exposes it. */
    type: string | null;
    /** Adapter category/kind (mineflayer entity.kind), when available. */
    category: string | null;
    /** Adapter Mob classification (EntityLike.isMob); null means unknown (fall back to registry name). */
    mob: boolean | null;
    /** EntityLike.isLiving result, when exposed. */
    living: boolean | null;
    alive: boolean;
    /** EnderMan#isCreepy result; null means metadata unknown. */
    creepy: boolean | null;
    x: number;
    y: number;
    z: number;
}
/**
 * Main-thread avoidance inputs captured at path request time (upstream PathingBehavior creates
 * Favoring + Avoidance.create on the main thread before submitting the search).
 */
interface AvoidanceSnapshot {
    /** Spawner block positions from the main cached world around the player feet. */
    spawners: BlockCoord[];
    /** Entity snapshots passed to worker-side Avoidance.create. */
    entities: AvoidanceEntitySnapshot[];
}
/** Worker-serializable block filter entry (BlockOptionalMeta state set + tracked block name). */
interface ScanFilterEntry {
    /** Block name as registered (e.g. "diamond_ore"). */
    block: string;
    /** Matching block state ids (BlockOptionalMeta#stateHashes). */
    stateIds: number[];
}
/**
 * A packed 2-bit cached chunk sent to the path worker so its BlockStateInterface
 * can fall back to the cached world for unloaded chunks.
 */
interface CacheChunkMessage {
    type: 'cacheChunk';
    x: number;
    z: number;
    height: number;
    /** BitSet.toByteArray() of the PathingBlockType data. */
    bytes: Uint8Array;
    /** Surface overview block state ids (256 entries, index (z << 4) | x). */
    overviewStateIds: Uint16Array;
    /** Tracked block locations: [name, [[x, y, z], ...]]. */
    special: [string, BlockCoord[]][];
    cacheTimestamp: number;
}
/** Concrete movement class of a worker path step, so the main thread can reconstruct it without world access. */
type PathStepKind = 'DOWNWARD' | 'PILLAR' | 'TRAVERSE' | 'ASCEND' | 'DESCEND' | 'FALL' | 'DIAGONAL' | 'PARKOUR';
/**
 * One path step as reported by the worker. `move` is the Moves enum entry name that produced
 * the edge on the worker's snapshot context, `kind` is the concrete movement class actually in
 * the post-processed path, and `src`/`dest`/`cost`/`calculatedWhileLoaded` are worker-authoritative.
 * The main thread reconstructs the Movement from this descriptor without consulting the world.
 */
interface PathStepDescriptor {
    move: string;
    kind: PathStepKind;
    src: BlockCoord;
    dest: BlockCoord;
    /** Cost of the movement as overridden by Path.postProcess (min of calculated and node cost diff). */
    cost: number;
    /** Whether the destination chunk was loaded in the worker snapshot context (Path#postProcess). */
    calculatedWhileLoaded: boolean;
}
/** Worker startup config passed via workerData. */
interface PathWorkerInitData {
    minY: number;
    height: number;
    dimension: DimensionInfo;
    workerSetupModule?: string;
}

interface PathWorkerLike {
    postMessage(value: unknown): void;
    on(event: 'message', listener: (value: unknown) => void): this | unknown;
    on(event: 'error', listener: (err: Error) => void): this | unknown;
    on(event: 'exit', listener: (code: number) => void): this | unknown;
    terminate(): Promise<number> | unknown;
}
interface PathWorkerClientInit {
    minY: number;
    height: number;
    dimension: DimensionInfo;
    workerSetupModule?: string;
    createWorker?: (data: PathWorkerInitData) => PathWorkerLike;
    /** Injectable worker factory for the dedicated scan thread (defaults to pathWorker entry). */
    createScanWorker?: (data: PathWorkerInitData) => PathWorkerLike;
    /** Injectable worker factory for the dedicated read-only preflight thread. */
    createPreflightWorker?: (data: PathWorkerInitData) => PathWorkerLike;
}
interface PathSearchRequest {
    start: {
        x: number;
        y: number;
        z: number;
    };
    /** Upstream createPathfinder realStart (player feet within 1 block at start Y); defaults to start. */
    realStart?: {
        x: number;
        y: number;
        z: number;
    };
    goal: Goal;
    context: CalculationContextSnapshot;
    previousPath: {
        x: number;
        y: number;
        z: number;
    }[] | null;
    primaryTimeoutMS: number;
    failureTimeoutMS: number;
    /** Main-thread avoidance inputs for Favoring (spawners + entities). */
    avoidance?: AvoidanceSnapshot;
}
interface ScanPositionLike {
    x: number;
    y: number;
    z: number;
}
/** Main-thread world scan request (filter may be a lookup or its serialized descriptor). */
interface PathScanRequest {
    filter: BlockOptionalMetaLookup | readonly ScanFilterEntry[];
    max: number;
    alreadyKnown: readonly ScanPositionLike[];
    blacklist: readonly ScanPositionLike[];
    dropped: readonly ScanPositionLike[];
    context: CalculationContextSnapshot;
    /** Cache directory used by the scan worker to load uncached regions off-thread. */
    cacheDirectory?: string;
    /** Constant breakCostMultiplierAt override (GetToBlockCalculationContext = 1). */
    breakCostMultiplier?: number;
}
interface PathScanOutcome {
    locations: BlockPos[];
    /** Dropped positions still valid after upstream prune mutation. */
    dropped: BlockPos[];
}
interface SearchProgress {
    positions: BlockCoord[];
    steps: PathStepDescriptor[];
}
interface PathSearchHandlers {
    onProgress?: (progress: SearchProgress) => void;
}
interface SearchOutcome {
    status: 'success' | 'failure' | 'cancelled' | 'exception';
    positions: BlockCoord[] | null;
    steps: PathStepDescriptor[] | null;
    numNodesConsidered: number;
    /** Present on failure: 'exhausted' (proven no path) vs 'timeout' (search deadline). */
    failureReason?: PathFailureReason;
    /** Present on success: final path position satisfies the goal. */
    reachedGoal?: boolean;
    error?: string;
}
interface PathPreflightHandlers {
    /** Cancels the preflight search; the outcome resolves with status 'canceled'. */
    signal?: AbortSignal;
    onProgress?: (progress: SearchProgress) => void;
}
interface PathPreflightOutcome {
    status: 'success' | 'noPath' | 'timeout' | 'canceled' | 'error';
    positions: BlockCoord[] | null;
    steps: PathStepDescriptor[] | null;
    numNodesConsidered: number;
    /** True only when the search reached the goal (successful result type SUCCESS_TO_GOAL). */
    reachedGoal: boolean;
    error?: string;
}
interface PreflightWorkerLike {
    preflight(request: PathSearchRequest, handlers?: PathPreflightHandlers): Promise<PathPreflightOutcome>;
}
declare class PathWorkerClient {
    private readonly minY;
    private readonly height;
    private readonly dimension;
    private readonly workerSetupModule;
    private readonly createWorker;
    private readonly createScanWorker;
    private readonly createPreflightWorker;
    private worker;
    private workerReady;
    /**
     * Fatal worker startup/initialization failure (create threw, worker errored/exited before its
     * ready handshake, setup module import failed). Latched: no automatic respawn loop; only a new
     * PathWorkerClient (e.g. dimension switch) resets it.
     */
    private fatalError;
    /**
     * Last recoverable worker error (error/exit after the worker had reported ready). Cleared when
     * the next worker reaches ready; a fresh worker is created on the next search.
     */
    private lastWorkerError;
    private scanWorker;
    private scanReady;
    private scanStarting;
    private readonly scanWaiters;
    /** Live scan-worker messages queued while its initial mirror replay is streaming. */
    private scanMessageQueue;
    private preflightWorker;
    private preflightReady;
    private preflightStarting;
    private readonly preflightWaiters;
    private preflightMessageQueue;
    private activePreflight;
    private readonly preflightQueue;
    private terminated;
    private nextId;
    private nextScanId;
    private nextPreflightId;
    private active;
    private readonly pendingScans;
    /** Replay state for the lazily created scan worker (kept in sync with world updates). */
    private readonly replayChunks;
    private readonly replayCacheChunks;
    constructor(init: PathWorkerClientInit);
    private initData;
    private ensureWorker;
    /**
     * Handle a worker thread error/exit. Before the worker's ready handshake this is a fatal
     * initialization failure (latched so searches fail fast instead of respawning forever);
     * after ready it is recoverable — the worker is discarded and the next search creates a fresh
     * one, whose ready handshake clears lastWorkerError.
     */
    private onWorkerFailure;
    /** Fatal worker initialization error, or null when healthy (latches until client replaced). */
    getFatalError(): string | null;
    /** Last recoverable post-ready worker error, or null (cleared once a new worker reports ready). */
    getLastWorkerError(): string | null;
    private markWorkerReady;
    private handleMessage;
    private handleScanMessage;
    private failPendingScans;
    private ensureScanWorker;
    private beginScanWorker;
    private onScanWorkerFailure;
    private settleScanWaiters;
    private failScanWaiters;
    private streamReplayToMirrorWorker;
    private streamReplayToScanWorker;
    private forwardToScanWorker;
    private ensurePreflightWorker;
    private beginPreflightWorker;
    private onPreflightWorkerFailure;
    private settlePreflightWaiters;
    private failPreflightWaiters;
    private forwardToPreflightWorker;
    private settlePreflight;
    private pumpPreflight;
    private startPreflightTask;
    private handlePreflightMessage;
    private failActive;
    private postToPathWorker;
    chunkLoad(snapshot: ChunkSnapshot): void;
    chunkUnload(chunkX: number, chunkZ: number): void;
    blockUpdate(x: number, y: number, z: number, stateId: number): void;
    cacheChunk(message: CacheChunkMessage): void;
    /** Propagates a main CachedWorld chunk expiry to both workers and drops it from replay state. */
    cacheChunkEvict(chunkX: number, chunkZ: number): void;
    /** Propagates a main CachedWorld region prune to both workers and drops it from replay state. */
    cacheRegionEvict(regionX: number, regionZ: number): void;
    /**
     * Run a world scan on the dedicated scan worker thread. Nothing is sent to the A* worker, so a
     * long synchronous path search cannot block or delay the scan. The scan worker is created and
     * fed asynchronously in batches; the returned promise waits for its mirror to catch up first.
     */
    scan(request: PathScanRequest): Promise<PathScanOutcome>;
    /**
     * Read-only route preflight: runs A* on a dedicated replay worker using the same world mirror
     * snapshot semantics, without setting a goal, touching the main path search/process/input, or
     * mutating any current path. Returns success/noPath/timeout/canceled (plus error for engine
     * failures, never masquerading as noPath). Requests are serialized among themselves; an
     * AbortSignal cancels its request (queued or running) via the shared cancel flag.
     */
    preflight(request: PathSearchRequest, handlers?: PathPreflightHandlers): Promise<PathPreflightOutcome>;
    search(request: PathSearchRequest, handlers?: PathSearchHandlers): Promise<SearchOutcome>;
    /** Cancel the active search by setting its shared flag (no-op when nothing is active). */
    cancel(): void;
    terminate(): Promise<void>;
}

type PreflightPathResult = PathPreflightOutcome;
interface PreflightPathOptions {
    /**
     * Explicit settings snapshot or Settings instance for this preflight (defaults to the current
     * baritone settings snapshot). Does not mutate the live Settings.
     */
    settings?: Settings | SettingsSnapshot;
    /** Cancels the preflight; resolves with status 'canceled'. */
    signal?: AbortSignal;
    /** Defaults to settings.primaryTimeoutMS. */
    primaryTimeoutMS?: number;
    /** Defaults to settings.failureTimeoutMS. */
    failureTimeoutMS?: number;
    /** Defaults to PathingBehavior.pathStart() (feet / supporting block). */
    start?: {
        x: number;
        y: number;
        z: number;
    };
    /** Optional previous path for favoring; read-only, does not modify any live path. */
    previousPath?: ReadonlyArray<{
        x: number;
        y: number;
        z: number;
    }> | null;
}
declare function preflightPath(baritone: IBaritone, goal: Goal, options?: PreflightPathOptions): Promise<PathPreflightOutcome>;

interface IBaritone {
    getPathingBehavior(): IPathingBehavior;
    getLookBehavior(): ILookBehavior;
    getCustomGoalProcess(): ICustomGoalProcess;
    getWorldProvider(): IWorldProvider;
    getPathingControlManager(): IPathingControlManager;
    getInputOverrideHandler(): IInputOverrideHandler;
    getPlayerContext(): IPlayerContext$1;
    getGameEventHandler(): IEventBus;
    getCommandManager(): ICommandManager;
    /** Main-thread BlockStateInterface refreshed at TickEvent IN (upstream Baritone#bsi). */
    bsi: BlockStateInterface | null;
    /** Per-bot settings (upstream's static Baritone.settings()). */
    settings(): Settings;
    /** Optional pre-break guard for this instance (falls back to registerBreakGuard on main thread). */
    getBreakGuard?(): BreakGuard | null;
    /** Fatal path-worker initialization/startup error, or null when the worker is healthy. */
    getFatalError?(): string | null;
    /** Optional read-only route preflight (concrete Baritone exposes this). */
    preflightPath?(goal: Goal, options?: PreflightPathOptions): Promise<PreflightPathResult>;
    /** Logging hooks replacing upstream Helper's static chat/console logging. */
    logDirect(message: string): void;
    logNotification(message: string, error?: boolean): void;
    logDebug(message: string): void;
    /**
     * InventoryBehavior for this bot (wired by the concrete Baritone; optional so minimal test
     * doubles without inventory behavior still satisfy IBaritone). Callers fail loudly when absent.
     */
    getInventoryBehavior?(): InventoryBehavior;
    /** The selection manager for this Baritone instance. */
    getSelectionManager(): ISelectionManager;
    getGetToBlockProcess(): IGetToBlockProcess;
    /** Mine process (Phase 2). */
    getMineProcess(): IMineProcess;
    getFollowProcess(): IFollowProcess;
    getFarmProcess(): IFarmProcess;
    getExploreProcess(): IExploreProcess;
    getElytraProcess(): IElytraProcess;
    /** Concrete Baritone exposes this like upstream (InventoryBehavior's stationary-move hook). */
    getInventoryPauserProcess?(): {
        stationaryForInventoryMove(): boolean;
    };
    /**
     * BuilderProcess (Phase 3B). Optional until T18/core Baritone wires the process; once wired
     * there, the implementation should implement this method and the optional marker can be
     * removed.
     */
    getBuilderProcess(): IBuilderProcess;
}

/**
 * @author Brady
 * @since 7/31/2018
 */
declare class GameEventHandler implements IEventBus {
    private readonly baritone;
    private readonly listeners;
    constructor(baritone: IBaritone);
    onTick(event: TickEvent): void;
    onPostTick(event: TickEvent): void;
    onPlayerUpdate(event: PlayerUpdateEvent): void;
    onSendChatMessage(event: ChatEvent): void;
    /**
     * @param chunkSnapshot pre-captured snapshot for post-populate/unload events, so the
     *   mineflayer chunk adapter can capture the column once and share it with the path worker.
     *   When omitted the world is read directly (upstream world.getChunk).
     */
    onChunkEvent(event: ChunkEvent, chunkSnapshot?: ChunkSnapshot | null): void;
    onBlockChange(event: BlockChangeEvent): void;
    onWorldEvent(event: WorldEvent): void;
    onSendPacket(event: PacketEvent): void;
    onReceivePacket(event: PacketEvent): void;
    onPlayerRotationMove(event: RotationMoveEvent): void;
    onPlayerSprintState(event: SprintStateEvent): void;
    onBlockInteract(event: BlockInteractEvent): void;
    onPlayerDeath(): void;
    onPathEvent(event: PathEvent): void;
    registerEventListener(listener: IGameEventListener): void;
    private dispatch;
}

declare const TargetMode: {
    /**
     * Rotation will be set client-side and is visual to the player
     */
    readonly CLIENT: "CLIENT";
    /**
     * Rotation will be set server-side and is silent to the player
     */
    readonly SERVER: "SERVER";
    /**
     * Rotation will remain unaffected on both the client and server
     */
    readonly NONE: "NONE";
};
type TargetMode = typeof TargetMode[keyof typeof TargetMode];
declare class Target {
    readonly rotation: Rotation;
    readonly mode: TargetMode;
    constructor(rotation: Rotation, mode: TargetMode);
    static resolve(ctx: IPlayerContext$1, blockInteract: boolean, settings: Settings): TargetMode;
}
/**
 * Implementation of Xoroshiro256++, extended to produce double-precision floating point numbers,
 * and allow copies to be spawned via fork(), which start from the same state as the source object.
 *
 * @author Brady
 */
declare class ForkableRandom {
    private static readonly DOUBLE_UNIT;
    private static readonly MASK64;
    private static readonly SIGN64;
    private static i64;
    private static u64;
    private static rotl;
    private readonly s;
    constructor(seedIn?: bigint | number);
    private static fromState;
    nextDouble(): number;
    next(): bigint;
    fork(): ForkableRandom;
}
declare abstract class AbstractAimProcessor implements ITickableAimProcessor {
    protected readonly ctx: IPlayerContext$1;
    protected readonly settingsProvider: () => Settings;
    protected readonly rand: ForkableRandom;
    protected randomYawOffset: number;
    protected randomPitchOffset: number;
    protected constructor(ctx: IPlayerContext$1, settingsProvider: () => Settings, rand: ForkableRandom, randomYawOffset: number, randomPitchOffset: number);
    peekRotation(rotation: Rotation): Rotation;
    tick(): void;
    advance(ticks: number): void;
    nextRotation(rotation: Rotation): Rotation;
    fork(): ITickableAimProcessor;
    protected abstract getPrevRotation(): Rotation;
    /**
     * Nudges the player's pitch to a regular level. (Between -20 and 10, increments are by 1)
     */
    private nudgeToLevel;
    private calculateMouseMove;
    private angleToMouse;
    private mouseToAngle;
    private sensitivity;
}
declare class AimProcessor extends AbstractAimProcessor {
    constructor(ctx: IPlayerContext$1, settingsProvider?: () => Settings);
    protected getPrevRotation(): Rotation;
}
/**
 * Entity-rotation sink implemented by the mineflayer physics extension. Keeps LookBehavior
 * independent from mineflayer while allowing force-sent rotations and the single-channel restore.
 */
interface LookEntityOutput {
    /** Set the entity rotation that will go out with this tick's packet (bypassing mineflayer's yaw clamp). */
    setEntityRotation(yaw: number, pitch: number): void;
    /** Set the entity rotation after the packet was sent (SERVER restore / smoothLook write-back). */
    setEntityRotationDirect(yaw: number, pitch: number): void;
    /** Rotation used to steer the next physics simulation (equivalent to RotationMoveEvent). */
    setMovementTarget(rotation: Rotation | null): void;
}
interface LookBaritoneLike {
    getPlayerContext(): IPlayerContext$1;
    settings(): Settings;
}
declare class LookBehavior extends AbstractGameEventListener implements ILookBehavior {
    readonly baritone: LookBaritoneLike;
    readonly ctx: IPlayerContext$1;
    /**
     * The current look target, may be null.
     */
    private target;
    /**
     * The rotation known to the server. Returned by getEffectiveRotation() for use in IPlayerContext.
     */
    private serverRotation;
    /**
     * The last player rotation. Used to restore the player's angle when using free look.
     */
    private prevRotation;
    private readonly processor;
    private readonly smoothYawBuffer;
    private readonly smoothPitchBuffer;
    private output;
    constructor(baritone: LookBaritoneLike);
    /** Wire the mineflayer physics extension so rotations bypass mineflayer's clamp and steer physics. */
    attachPhysicsExtension(output: LookEntityOutput | null): void;
    updateTarget(rotation: Rotation, blockInteract: boolean): void;
    getAimProcessor(): AimProcessor;
    getTarget(): Target | null;
    onTick(event: TickEvent): void;
    onPlayerUpdate(event: PlayerUpdateEvent): void;
    onSendPacket(event: PacketEvent): void;
    onWorldEvent(_event: WorldEvent): void;
    pig(): void;
    getEffectiveRotation(): Rotation | null;
    onPlayerRotationMove(event: RotationMoveEvent): void;
    private setEntityRotation;
    private setEntityRotationDirect;
}

type ToolSetPlayer = Pick<PlayerLike, 'getInventory' | 'hasEffect' | 'getEffect'>;
type ToolSetSettings = Pick<Settings, 'considerPotionEffects' | 'autoTool' | 'useSwordToMine' | 'itemSaver' | 'itemSaverThreshold' | 'blocksToAvoidBreaking' | 'avoidBreakingMultiplier'>;
/**
 * A cached list of the best tools on the hotbar for any block
 *
 * @author Avery, Brady, leijurv
 */
declare class ToolSet {
    /**
     * A cache mapping a {@link BlockDef} to how long it will take to break
     * with this toolset, given the optimum tool is used.
     */
    private readonly breakStrengthCache;
    /**
     * My buddy leijurv owned me so we have this to not create a new lambda instance.
     */
    private readonly backendCalculation;
    private readonly player;
    private readonly settings;
    constructor(player: ToolSetPlayer, settings?: ToolSetSettings);
    /**
     * Using the best tool on the hotbar, how fast we can mine this block
     *
     * @param state the blockstate to be mined
     * @return the speed of how fast we'll mine it. 1/(time in ticks)
     */
    getStrVsBlock(state: BlockState): number;
    /**
     * Evaluate the material cost of a possible tool.
     * If all else is equal, we want to prefer the tool with the lowest material cost.
     * i.e. we want to prefer a wooden pickaxe over a stone pickaxe, if all else is equal.
     * @param itemStack a possibly empty ItemStack
     * @return values from 0 up
     */
    getMaterialCost(itemStack: ItemLike): number;
    hasSilkTouch(stack: ItemLike): boolean;
    /**
     * Calculate which tool on the hotbar is best for mining, depending on an override setting,
     * related to auto tool movement cost, it will either return current selected slot, or the best slot.
     *
     * @param b the blockstate to be mined
     * @return An int containing the index in the tools array that worked best
     */
    getBestSlot(b: BlockDef, preferSilkTouch: boolean, pathingCalculation?: boolean): number;
    private getDamageValue;
    private getMaxDamage;
    private shouldSaveItem;
    /**
     * Calculate how effectively a block can be destroyed
     *
     * @param b the blockstate to be mined
     * @return A double containing the destruction ticks with the best tool
     */
    getBestDestructionTime(b: BlockDef): number;
    avoidanceMultiplier(b: BlockDef): number;
    /**
     * Calculates how long would it take to mine the specified block given the best tool
     * in this toolset is used. A negative value is returned if the specified block is unbreakable.
     *
     * @param item  the item to mine it with
     * @param state the blockstate to be mined
     * @return how long it would take in ticks
     */
    static calculateSpeedVsBlock(item: ItemLike | null, state: BlockState): number;
    /**
     * Calculates any modifier to breaking time based on status effects.
     *
     * @return a double to scale block breaking speed.
     */
    potionAmplifier(): number;
}

declare class PrecomputedData {
    private readonly settings;
    private readonly flagsCache;
    private readonly allowWalkOnMagmaBlocks;
    private readonly allowVines;
    private readonly assumeWalkOnLava;
    private readonly allowWalkOnBottomSlab;
    private readonly blocksToAvoid;
    private readonly blocksToDisallowBreaking;
    constructor(settings: Settings);
    /** Upstream PrecomputedData.forCurrentSettings() with the bot's settings instance. */
    static forCurrentSettings(settings: Settings): PrecomputedData;
    private matchesCurrentSettings;
    private fillData;
    private flags;
    canWalkOn(bsi: BlockStateInterface, x: number, y: number, z: number, state: BlockState): boolean;
    canWalkThrough(bsi: BlockStateInterface, x: number, y: number, z: number, state: BlockState): boolean;
    fullyPassable(bsi: BlockStateInterface, x: number, y: number, z: number, state: BlockState): boolean;
    canPlaceAgainst(_bsi: BlockStateInterface, state: BlockState): boolean;
    neverBreak(_bsi: BlockStateInterface, state: BlockState): boolean;
}

/**
 * @author Brady
 * @since 8/7/2018
 */
declare class CalculationContext {
    static readonly MINING_CACHE_BITS = 16;
    readonly safeForThreadedUse: boolean;
    readonly baritone: IBaritone;
    readonly settings: Settings;
    readonly world: WorldLike;
    readonly worldData: IWorldData;
    readonly bsi: BlockStateInterface;
    readonly toolSet: ToolSet;
    readonly hasWaterBucket: boolean;
    readonly hasThrowaway: boolean;
    readonly canSprint: boolean;
    readonly placeBlockCost: number;
    readonly allowBreak: boolean;
    readonly allowBreakAnyway: readonly string[];
    readonly allowParkour: boolean;
    readonly allowParkourPlace: boolean;
    readonly allowJumpAtBuildLimit: boolean;
    readonly allowParkourAscend: boolean;
    readonly assumeWalkOnWater: boolean;
    allowFallIntoLava: boolean;
    readonly frostWalker: number;
    readonly allowDiagonalDescend: boolean;
    readonly allowDiagonalAscend: boolean;
    readonly allowDownward: boolean;
    minFallHeight: number;
    maxFallHeightNoWater: number;
    readonly maxFallHeightBucket: number;
    readonly waterWalkSpeed: number;
    readonly waterPathCost: number;
    readonly breakGuard: BreakGuard | null;
    readonly breakGuardWorld: BreakGuardWorld;
    readonly breakBlockAdditionalCost: number;
    backtrackCostFavoringCoefficient: number;
    jumpPenalty: number;
    readonly walkOnWaterOnePenalty: number;
    readonly allowWalkOnMagmaBlocks: boolean;
    readonly worldBorder: BetterWorldBorder;
    readonly minY: number;
    readonly maxY: number;
    readonly precomputedData: PrecomputedData;
    miningKeys: BigInt64Array | null;
    miningKeysFalling: BigInt64Array | null;
    miningVals: Float64Array | null;
    miningValsFalling: Float64Array | null;
    miningOwner: object | null;
    constructor(baritone: IBaritone, forUseOnAnotherThread?: boolean);
    private static frostWalkerLevel;
    private static waterSpeedMultiplier;
    claimSearchCaches(): void;
    releaseSearchCaches(): void;
    getBaritone(): IBaritone;
    get(x: number, y: number, z: number): BlockState;
    get(pos: BlockPos): BlockState;
    isLoaded(x: number, z: number): boolean;
    getBlock(x: number, y: number, z: number): BlockDef;
    costOfPlacingAt(x: number, y: number, z: number, current: BlockState): number;
    breakCostMultiplierAt(x: number, y: number, z: number, current: BlockState): number;
    placeBucketCost(): number;
    /** Extra cost for a movement entering, staying in, or leaving a water block. */
    waterPathPenalty(x: number, y: number, z: number, destX: number, destY: number, destZ: number): number;
    /** Whether the configured break guard allows breaking the given block in this context's world. */
    canBreakAt(x: number, y: number, z: number, state: BlockState): boolean;
    isPossiblyProtected(_x: number, _y: number, _z: number): boolean;
}

/**
 * The in-progress search surface PathingBehavior exposes: upstream AbstractNodeCostSearch on the
 * main thread, WorkerSearch (the path worker adapter) in this port.
 */
interface InProgressSearch extends IPathFinder {
    getStart(): BetterBlockPos;
    cancel(): void;
}
/**
 * Minimal surface PathExecutor needs from PathingBehavior.
 */
interface PathingBehaviorLike {
    readonly baritone: IBaritone;
    readonly ctx: IPlayerContext$1;
    getInProgress(): InProgressSearch | null;
    secretInternalGetCalculationContext(): CalculationContext;
}
/**
 * Behavior to execute a precomputed path
 *
 * @author leijurv
 */
declare class PathExecutor implements IPathExecutor {
    private static readonly MAX_MAX_DIST_FROM_PATH;
    private static readonly MAX_DIST_FROM_PATH;
    /**
     * Default value is equal to 10 seconds. It's find to decrease it, but it must be at least 5.5s (110 ticks).
     * For more information, see issue #102.
     */
    private static readonly MAX_TICKS_AWAY;
    private readonly path;
    private pathPosition;
    private ticksAway;
    private ticksOnCurrent;
    private currentMovementOriginalCostEstimate;
    private costEstimateIndex;
    private isFailed;
    private recalcBP;
    private toBreakSet;
    private toPlaceSet;
    private toWalkIntoSet;
    private readonly behavior;
    private readonly ctx;
    private sprintNextTick;
    private flight;
    constructor(behavior: PathingBehaviorLike, path: IPath);
    /**
     * Tick this executor
     *
     * @return True if a movement just finished (and the player is therefore in a "stable" state, like,
     * not sneaking out over lava), false otherwise
     */
    onTick(): boolean;
    private closestPathPos;
    private shouldPause;
    private possiblyOffPath;
    /**
     * Regardless of current path position, snap to the current player feet if possible
     *
     * @return Whether or not it was possible to snap to the current player feet
     */
    snipsnapifpossible(): boolean;
    private shouldSprintNextTick;
    /**
     * @return true if we're still in the air and this tick is handled
     */
    private fly;
    private steer;
    /**
     * Sprint jump into a low ceiling (1x2 corridors, overhangs, etc.) for a bit of extra speed.
     * The sprint jump boost applies on the first ticks of the jump, before we bonk our head on the ceiling.
     * This runs after movement.update() has cleared and reasserted the forced inputs,
     * so a jump forced here lasts exactly one tick.
     */
    private headHitJump;
    private canStartHeadHitting;
    private underHeadBonkCeiling;
    private clearOfCeilingEntrance;
    private clearOfLedgesAhead;
    private overrideFall;
    private static skipNow;
    private sprintableAscend;
    private canSprintFromDescendInto;
    private onChangeInPathPosition;
    private clearKeys;
    cancel(): void;
    private logDebug;
    getPosition(): number;
    trySplice(next: PathExecutor | null): PathExecutor;
    private cutIfTooLong;
    getPath(): IPath;
    failed(): boolean;
    finished(): boolean;
    toBreak(): Set<BlockPos>;
    toPlace(): Set<BlockPos>;
    toWalkInto(): Set<BlockPos>;
    isSprinting(): boolean;
}

declare abstract class PathBase extends IPath {
    /** Per-bot settings replacing upstream's static BaritoneAPI.getSettings(). */
    protected abstract settings(): Settings | null;
    /** World view for world-aware goal checks when this path has one. */
    protected goalWorld(): WorldLike | null;
    cutoffAtLoadedChunks(bsi0: unknown): IPath;
    staticCutoff(destination: Goal): IPath;
}

/**
 * The concrete PathingBehavior methods PathingControlManager calls in upstream Java
 * (the Java manager holds the concrete PathingBehavior type).
 */
interface PathingBehaviorControl extends IPathingBehavior {
    secretInternalSetGoal(goal: Goal | null): void;
    secretInternalSetGoalAndPath(command: PathingCommand): boolean;
    isSafeToCancel(): boolean;
    cancelSegmentIfSafe(): boolean;
    softCancelIfSafe(): void;
    requestPause(): void;
    calcFailedLastTick(): boolean;
}
declare class PathingControlManager implements IPathingControlManager {
    private readonly baritone;
    private readonly behavior;
    private readonly processes;
    private readonly active;
    private inControlLastTick;
    private inControlThisTick;
    private command;
    constructor(baritone: IBaritone);
    registerProcess(process: IBaritoneProcess): void;
    cancelEverything(): void;
    mostRecentInControl(): IBaritoneProcess | null;
    mostRecentCommand(): PathingCommand | null;
    preTick(): void;
    private postTick;
    private goalWorld;
    forceRevalidate(newGoal: Goal): boolean;
    revalidateGoal(newGoal: Goal): boolean;
    private goalsEqual;
    executeProcesses(): PathingCommand | null;
}

/**
 * The search client surface PathingBehavior needs. PathWorkerClient satisfies it; tests inject
 * a fake implementation.
 */
interface PathWorkerSearchLike {
    search(request: PathSearchRequest, handlers?: PathSearchHandlers): Promise<SearchOutcome>;
    cancel(): void;
}
interface PathingBehaviorOptions {
    /** Injected worker client for tests; defaults to `(baritone as Baritone).pathWorker`. */
    worker?: PathWorkerSearchLike | null;
}
/**
 * A path segment built from a successful worker result: positions plus movement descriptors
 * (worker-authoritative move kind/enum/src/dest/cost/calculatedWhileLoaded). Movements are
 * reconstructed directly from those descriptors without re-deriving them against the live world.
 */
declare class RemotePath extends PathBase {
    private readonly start;
    private readonly end;
    private readonly path;
    private readonly movementsList;
    private readonly goal;
    private readonly numNodes;
    private readonly context;
    constructor(positions: readonly BlockCoord[], steps: readonly PathStepDescriptor[], goal: Goal, numNodes: number, context: CalculationContext);
    protected settings(): Settings | null;
    protected goalWorld(): WorldLike;
    movements(): IMovement[];
    positions(): BetterBlockPos[];
    getGoal(): Goal;
    getNumNodesConsidered(): number;
    getSrc(): BetterBlockPos;
    getDest(): BetterBlockPos;
}
/**
 * Behavior to execute a precomputed path
 *
 * @author leijurv
 */
declare class PathingBehavior extends Behavior implements IPathingBehavior, PathingBehaviorControl {
    private current;
    private next;
    private goal;
    private context;
    private ticksElapsedSoFar;
    private startPosition;
    private safeToCancel;
    private pauseRequestedLastTick;
    private unpausedLastTick;
    private pausedThisTick;
    private cancelRequested;
    private calcFailedLastTickValue;
    private calcTimedOutLastTickValue;
    private pendingCalcTimeout;
    private lastCalcFailureReasonValue;
    private lastCalcErrorValue;
    private lastCalcFailureEpochValue;
    /**
     * Monotonic goal-session epoch. Advances whenever a new goal/search session begins
     * (CustomGoalProcess#setGoal/setGoalAndPath/path, direct search requests for a new goal) and
     * on explicit cancellation. Continuation/plan-ahead searches and automatic timeout retries of
     * an in-flight goal reuse the current epoch. Outcomes from searches whose epoch no longer
     * matches are dropped; failures record this epoch so old queued CALC_FAILED events and
     * residual failure state can never be attributed to a newer goal/search.
     */
    private goalEpochValue;
    /**
     * True after CustomGoalProcess synchronously began a session (beginGoalSession): the next
     * actual search start belongs to that epoch instead of starting yet another one.
     */
    private goalEpochPrepared;
    private inProgress;
    private expectedSegmentStart;
    private toDispatch;
    private readonly injectedWorker;
    constructor(baritone: IBaritone, options?: PathingBehaviorOptions);
    private controlManager;
    private requireContext;
    private requireExpectedSegmentStart;
    private resolveWorker;
    private queuePathEvent;
    private dispatchEvents;
    /**
     * Advance the goal/search session epoch and clear all failure/timeout/error state from the
     * previous session, including queued failure events that have not been dispatched yet.
     */
    private resetGoalSessionState;
    /**
     * Begin a new goal/path session on behalf of CustomGoalProcess (synchronous with the caller's
     * setGoal/setGoalAndPath/path call). The next search started for this goal reuses this epoch
     * instead of bumping it again. Any in-flight search from the previous session is cancelled and
     * dropped so its late outcome cannot be mistaken for the new session.
     */
    beginGoalSession(): number;
    private clearCalcFailureState;
    private purgeStaleFailureEvents;
    onTick(event: TickEvent): void;
    onPlayerSprintState(event: SprintStateEvent): void;
    /**
     * Upstream toggles Minecraft's autoJump option around the player update while a path is
     * executing. Mineflayer has no autoJump client option, so there is nothing to toggle.
     */
    onPlayerUpdate(_event: PlayerUpdateEvent): void;
    private tickPath;
    secretInternalSetGoal(goal: Goal | null): void;
    secretInternalSetGoalAndPath(command: PathingCommand): boolean;
    getGoal(): Goal | null;
    isPathing(): boolean;
    getCurrent(): PathExecutor | null;
    getNext(): PathExecutor | null;
    getInProgress(): InProgressSearch | null;
    ticksRemainingInSegment(includeCurrentMovement?: boolean): number | null;
    hasPath(): boolean;
    getPath(): IPath | null;
    isSafeToCancel(): boolean;
    requestPause(): void;
    cancelSegmentIfSafe(): boolean;
    cancelEverything(): boolean;
    calcFailedLastTick(): boolean;
    /**
     * Why the last failed search stopped: 'exhausted' (proven no path), 'timeout' (search
     * deadline; non-terminal and retryable) or 'exception' (engine/worker error or malformed
     * result). Null after a successful search, before any failure, or after a new session reset.
     */
    getLastCalcFailureReason(): PathFailureReason | null;
    /** Error text for a search failure with reason 'exception'; null otherwise / after reset. */
    getLastCalcError(): string | null;
    /** Current monotonic goal/search session epoch (starts at 0; first session is 1). */
    getGoalEpoch(): number;
    /**
     * Epoch of the last recorded calc failure (exhausted/timeout/exception); 0 when no failure is
     * recorded. A failure is attributed only to the search that ran in that epoch; starting a new
     * goal/search or cancelling clears it to 0.
     */
    getLastCalcFailureEpoch(): number;
    /** True after a search timed out, until the next tick's event dispatch consumes it. */
    calcTimedOutLastTick(): boolean;
    softCancelIfSafe(): void;
    secretInternalSegmentCancel(): void;
    /**
     * Executor-side break guard rejected the block currently being mined. Stop the active
     * movement (failed executor makes tickPath start a fresh search) without emitting CANCELED or
     * dropping the goal process. When no executor is active, only stop the forced dig input.
     */
    cancelForBreakGuard(): void;
    forceCancel(): void;
    secretInternalGetCalculationContext(): CalculationContext;
    estimatedTicksToGoal(): number | null;
    private resetEstimatedTicksToGoal;
    /**
     * See issue #209
     *
     * @return The starting block for a new path
     */
    pathStart(): BetterBlockPos;
    /**
     * Start an asynchronous path search in the path worker to target blockpos.
     * This must be called when inProgress is null.
     */
    private findPathInNewThread;
    private recordCalcSuccess;
    private recordCalcFailure;
    private handleSearchOutcome;
}

declare class WaypointBehavior extends Behavior {
    constructor(baritone: IBaritone);
    onBlockInteract(event: BlockInteractEvent): void;
    onPlayerDeath(): void;
}

interface BlockBreakHelperHooks {
    /** Guard provider; defaults to the process/thread registered guard. */
    getGuard?(): BreakGuard | null;
    /** Called after a denied dig attempt has stopped the current break. */
    onGuardDenied?(pos: BlockPos): void;
}
/**
 * @author Brady
 * @since 8/25/2018
 */
declare class BlockBreakHelper {
    private static readonly BASE_BREAK_DELAY;
    private readonly ctx;
    private readonly settings?;
    private readonly hooks;
    private wasHitting;
    private breakDelayTimer;
    constructor(ctx: IPlayerContext$1, settings?: Settings, hooks?: BlockBreakHelperHooks);
    private resolveGuard;
    private guardWorld;
    /**
     * Re-evaluates the guard against the live world immediately before a dig action. A guard error
     * fails closed (the block is treated as protected).
     */
    private canDigAt;
    private denyBreak;
    stopBreakingBlock(): void;
    tick(isLeftClick: boolean): void;
}

declare class BlockPlaceHelper {
    private static readonly BASE_PLACE_DELAY;
    private readonly ctx;
    private readonly settings?;
    private rightClickTimer;
    constructor(playerContext: IPlayerContext$1, settings?: Settings);
    tick(rightClickRequested: boolean): void;
}

type ControlKey = 'forward' | 'back' | 'left' | 'right' | 'jump' | 'sprint' | 'sneak';
interface InputBotLike {
    setControlState(control: ControlKey, state: boolean): void;
    getControlState?(control: ControlKey): boolean;
    controlState?: Partial<Record<ControlKey, boolean>>;
}
interface InputBaritoneLike {
    getPlayerContext(): IPlayerContext$1;
    settings(): Settings;
    getPathingBehavior(): {
        isPathing(): boolean;
        cancelForBreakGuard?(): void;
    };
    getBreakGuard?(): BreakGuard | null;
    logDebug?(message: string): void;
}
/**
 * An interface with the game's control system allowing the ability to
 * force down certain controls, having the same effect as if we were actually
 * physically forcing down the assigned key.
 *
 * @author Brady
 * @since 7/31/2018
 */
declare class InputOverrideHandler extends AbstractGameEventListener implements IInputOverrideHandler {
    readonly baritone: InputBaritoneLike;
    readonly ctx: IPlayerContext$1;
    private explicitBot;
    /**
     * Maps inputs to whether or not we are forcing their state down.
     */
    private readonly inputForceStateMap;
    /**
     * The mineflayer controlState keys this handler has set. Only these keys are ever cleared, so
     * keys held by another plugin or the user are left untouched.
     */
    private readonly ownedControls;
    private readonly blockBreakHelper;
    private readonly blockPlaceHelper;
    /**
     * When true, onTick(TickEvent IN) only applies forced control states and records the click
     * inputs; the actual block break/place ticks are deferred to tickBlockActions(), which
     * tickDriver runs in process.nextTick after mineflayer's updatePosition has sent this tick's
     * rotation packet. This prevents block_dig/block_place/use_item from preceding look/position.
     */
    private deferredBlockActions;
    constructor(baritone: InputBaritoneLike, bot?: InputBotLike);
    private handleGuardDenied;
    /** Late-bind the mineflayer bot (tickDriver calls this during wiring). */
    setBot(bot: InputBotLike): void;
    /** Split block action ticking out of onTick into tickBlockActions() (used by tickDriver). */
    setDeferredBlockActions(enabled: boolean): void;
    private resolveBot;
    private getControlState;
    /**
     * Writes a control key only if Baritone owns it (or is claiming it from the off state).
     * Keys already held by someone else are never stolen or released.
     */
    setControlState(control: ControlKey, state: boolean): void;
    /** Releases controlState keys owned by this handler (shutdown / non-control ticks). */
    releaseOwnedControls(): void;
    private applyForcedControls;
    /**
     * Returns whether or not we are forcing down the specified {@link Input}.
     *
     * @param input The input
     * @return Whether or not it is being forced down
     */
    isInputForcedDown(input: Input | null): boolean;
    /**
     * Sets whether or not the specified {@link Input} is being forced down.
     *
     * @param input  The {@link Input}
     * @param forced Whether or not the state is being forced
     */
    setInputForceState(input: Input, forced: boolean): void;
    /**
     * Clears the override state for all keys
     */
    clearAllKeys(): void;
    onTick(event: TickEvent): void;
    /**
     * Tick the block break/place helpers (including objectMouseOver raycasting) for the forced
     * click inputs. Called by tickDriver in the POST phase after the rotation packet is out.
     */
    tickBlockActions(): void;
    inControl(): boolean;
    getBlockBreakHelper(): BlockBreakHelper;
    getBlockPlaceHelper(): BlockPlaceHelper;
}

/**
 * Base class for Baritone processes: holds the baritone and player context, and supplies the
 * upstream interface defaults (isTemporary -> false, priority -> DEFAULT_PRIORITY, displayName).
 */
declare abstract class BaritoneProcessHelper implements IBaritoneProcess {
    protected readonly baritone: IBaritone;
    protected readonly ctx: IPlayerContext$1;
    constructor(baritone: IBaritone);
    abstract isActive(): boolean;
    abstract onTick(calcFailed: boolean, isSafeToCancel: boolean): ReturnType<IBaritoneProcess['onTick']>;
    isTemporary(): boolean;
    abstract onLostControl(): void;
    priority(): number;
    displayName(): string;
    abstract displayName0(): string;
    protected logDirect(message: string): void;
    protected logNotification(message: string, error?: boolean): void;
    protected logDebug(message: string): void;
}

/**
 * As set by ExampleBaritoneControl or something idk
 *
 * @author leijurv
 */
declare class CustomGoalProcess extends BaritoneProcessHelper implements ICustomGoalProcess {
    private goal;
    private mostRecent;
    private state;
    constructor(baritone: IBaritone);
    setGoal(goal: Goal | null): void;
    path(): void;
    setGoalAndPath(goal: Goal | null): void;
    /**
     * Notify PathingBehavior that a new goal/path session starts now (synchronously, before any
     * later tick): advances the goal epoch and clears failure/timeout/error state left over from
     * the previous session. A later automatic retry of the same goal is a new search epoch too.
     */
    private beginGoalSession;
    private applyGoal;
    getGoal(): Goal | null;
    mostRecentGoal(): Goal | null;
    isActive(): boolean;
    onTick(_calcFailed: boolean, _isSafeToCancel: boolean): PathingCommand;
    onLostControl(): void;
    displayName0(): string;
}

/**
 * Follow an entity
 *
 * @author leijurv
 */
declare class FollowProcess extends BaritoneProcessHelper implements IFollowProcess {
    private filter;
    private cache;
    private into;
    constructor(baritone: IBaritone);
    onTick(_calcFailed: boolean, _isSafeToCancel: boolean): PathingCommand;
    private towards;
    private followable;
    private scanWorld;
    isActive(): boolean;
    onLostControl(): void;
    displayName0(): string;
    follow(filter: EntityPredicate): void;
    pickup(filter: ItemPredicate): void;
    following(): EntityLike[] | null;
    currentFilter(): EntityPredicate | null;
    cancel(): void;
}

/** Minimal lookup surface shared by BlockOptionalMetaLookup and worker-side scan filters. */
interface WorldScanFilter {
    blocks(): readonly {
        getBlock(): BlockDef;
    }[];
    hasStateId(stateId: number): boolean;
}

/** Minimal lookup surface used by searchWorld/prune, satisfied by BlockOptionalMetaLookup and worker descriptors. */
interface MineScanFilter extends WorldScanFilter {
    has(state: BlockState): boolean;
}
/**
 * Mine blocks of a certain type
 *
 * @author leijurv
 */
declare class MineProcess extends BaritoneProcessHelper implements IMineProcess {
    private filter;
    private knownOreLocations;
    private blacklist;
    private anticipatedDrops;
    private branchPoint;
    private branchPointRunaway;
    private desiredQuantity;
    private tickCount;
    /** Cancels results from superseded mine()/cancel() calls. */
    private scanToken;
    private scanInFlight;
    private scanFailureLogged;
    /** True until the initial worker scan started by mine() has produced its first result. */
    private initialScanPending;
    private pendingRescan;
    constructor(baritone: IBaritone);
    isActive(): boolean;
    onTick(calcFailed: boolean, isSafeToCancel: boolean): PathingCommand | null;
    private scheduleRescan;
    private newBsi;
    private updateLoucaSystem;
    onLostControl(): void;
    displayName0(): string;
    private updateGoal;
    private rescan;
    private dispatchScan;
    private continuePendingScan;
    private applyScanResult;
    private internalMiningGoal;
    private coalesce;
    droppedItemsScan(): BlockPos[];
    private static scannerFor;
    static searchWorld(ctx: CalculationContext, filter: MineScanFilter, max: number, alreadyKnown: readonly BlockPos[], blacklist: readonly BlockPos[], dropped: BlockPos[]): BlockPos[];
    private addNearby;
    private static prune;
    static isNextToAir(ctx: CalculationContext, pos: BlockPos): boolean;
    static plausibleToBreak(ctx: CalculationContext, pos: BlockPos): boolean;
    mineByName(quantity: number, ...blocks: string[]): void;
    mineByName(...blocks: string[]): void;
    mine(quantity: number, filter: BlockOptionalMetaLookup | null): void;
    mine(filter: BlockOptionalMetaLookup | null): void;
    mine(quantity: number, ...boms: Array<BlockOptionalMeta | BlockDef>): void;
    mine(...boms: Array<BlockOptionalMeta | BlockDef>): void;
    cancel(): void;
    private filterFilter;
}

declare class GetToBlockProcess extends BaritoneProcessHelper implements IGetToBlockProcess {
    private gettingTo;
    private knownLocations;
    private blacklist;
    private start;
    private tickCount;
    private arrivalTickCount;
    /** Cancels results from scans for a superseded/cancelled getToBlock target. */
    private scanToken;
    private scanInFlight;
    private scanFailureLogged;
    private pendingRescan;
    constructor(baritone: IBaritone);
    getToBlock(block: BlockOptionalMeta): void;
    getToBlock(block: BlockDef): void;
    isActive(): boolean;
    onTick(calcFailed: boolean, isSafeToCancel: boolean): PathingCommand;
    blacklistClosest(): boolean;
    onLostControl(): void;
    displayName0(): string;
    private rescan;
    private dispatchScan;
    private continuePendingScan;
    private createGoal;
    private blockStateAt;
    private rightClick;
    private walkIntoInsteadOfAdjacent;
    private rightClickOnArrival;
    private blockOnTopMustBeRemoved;
}

declare enum Status {
    EXPLORED = 0,
    NOT_EXPLORED = 1,
    UNKNOWN = 2
}
interface IChunkFilter {
    isAlreadyExplored(chunkX: number, chunkZ: number): Status;
    countRemain(): number;
}
declare class ExploreProcess extends BaritoneProcessHelper implements IExploreProcess {
    private explorationOrigin;
    private filter;
    private distanceCompleted;
    constructor(baritone: IBaritone);
    isActive(): boolean;
    explore(centerX: number, centerZ: number): void;
    applyJsonFilter(path: string, invert: boolean): void;
    calcFilter(): IChunkFilter;
    onTick(calcFailed: boolean, _isSafeToCancel: boolean): PathingCommand | null;
    private closestUncachedChunks;
    private createGoal;
    onLostControl(): void;
    displayName0(): string;
}

declare class FarmProcess extends BaritoneProcessHelper implements IFarmProcess {
    private active;
    private locations;
    private tickCount;
    private range;
    private center;
    constructor(baritone: IBaritone);
    isActive(): boolean;
    farm(): void;
    farm(range: number): void;
    farm(range: number, pos: BlockPos | null): void;
    private inventory;
    private worldScanner;
    private readyForHarvest;
    private isPlantable;
    private isBoneMeal;
    private isNetherWart;
    private isCocoa;
    private hasWork;
    private scanFarm;
    onTick(calcFailed: boolean, isSafeToCancel: boolean): PathingCommand;
    onLostControl(): void;
    displayName0(): string;
}

declare class InventoryPauserProcess extends BaritoneProcessHelper {
    pauseRequestedLastTick: boolean;
    safeToCancelLastTick: boolean;
    ticksOfStationary: number;
    constructor(baritone: IBaritone);
    isActive(): boolean;
    private motion;
    private stationaryNow;
    stationaryForInventoryMove(): boolean;
    onTick(_calcFailed: boolean, isSafeToCancel: boolean): PathingCommand;
    onLostControl(): void;
    displayName0(): string;
    priority(): number;
    isTemporary(): boolean;
}

declare class BlockPosMap<V> {
    private readonly map;
    get size(): number;
    get(key: BlockPos): V | undefined;
    set(key: BlockPos, value: V): this;
    has(key: BlockPos): boolean;
    delete(key: BlockPos): boolean;
    clear(): void;
    keys(): IterableIterator<BlockPos>;
    values(): IterableIterator<V>;
    entries(): IterableIterator<[BlockPos, V]>;
    forEach(callback: (value: V, key: BlockPos, map: this) => void): void;
    [Symbol.iterator](): IterableIterator<[BlockPos, V]>;
}

declare class BackfillProcess extends BaritoneProcessHelper {
    blocksToReplace: BlockPosMap<BlockState>;
    constructor(baritone: IBaritone);
    isActive(): boolean;
    onTick(_calcFailed: boolean, isSafeToCancel: boolean): PathingCommand;
    private amIBreakingABlockHMMMMMMM;
    toFillIn(): BlockPos[];
    private placementPlausible;
    private partOfCurrentMovement;
    onLostControl(): void;
    displayName0(): string;
    isTemporary(): boolean;
    priority(): number;
}

declare class Placement {
    readonly hotbarSelection: number;
    readonly placeAgainst: BlockPos;
    readonly side: Direction;
    readonly rot: Rotation;
    constructor(hotbarSelection: number, placeAgainst: BlockPos, side: Direction, rot: Rotation);
}
interface BuilderSnapshotRegion {
    schematic: ISchematic;
    originX: number;
    originY: number;
    originZ: number;
    yStart: number;
    yCount: number;
    widthX: number;
    lengthZ: number;
    approxPlaceable: BlockState[];
    approxSignature: string;
    skipSignature: string;
    /** Canonical desired-state grid (compact y slice); only replaced, never mutated after return. */
    states: Int32Array;
    /** Last immutable snapshot array returned to callers; equals `states` after each change. */
    materialized: Int32Array;
    /**
     * Cell indices (within the compact grid) dirtied by block-change events since the last
     * snapshot. Bounded by the compact region size; large batches fold into `pendingAll`.
     */
    pendingCells: Set<number>;
    /** When true, the next snapshot rescans the whole compact region instead of patching cells. */
    pendingAll: boolean;
}
interface BlockChangePairLike {
    first(): BlockPos;
}
/**
 * Caches the worker BuilderContextSnapshot desired-state grid for the active schematic/origin/
 * layer/approx-placeable configuration. World block changes inside the compact region are marked
 * as pending cells (out-of-region changes are ignored; large batches fold into a full-region
 * rescan so pending state stays bounded while idle), then patched on the next snapshot from the
 * request-time BSI. Chunk/world events clear the cache. Snapshot arrays are immutable to callers:
 * a changed cell produces a fresh Int32Array so earlier snapshots remain frozen; unchanged
 * requests reuse the same array.
 */
declare class BuilderSnapshotCache {
    private enabled;
    private region;
    enableEventTracking(): void;
    isEnabled(): boolean;
    clear(): void;
    recordBlockChanges(blocks: readonly BlockChangePairLike[]): void;
    resolve(schematic: ISchematic, origin: Vec3i, bsi: {
        get0(x: number, y: number, z: number): BlockState;
    }, approxPlaceable: BlockState[], skipSignature: string): BuilderSnapshotRegion;
    private scanRegion;
    private applyPending;
}
/**
 * BuilderCalculationContext (BuilderProcess.BuilderCalculationContext upstream) extends the
 * pathing CalculationContext with builder-specific block placement/breaking costs.
 */
declare class BuilderCalculationContext extends CalculationContext {
    private readonly placeable;
    private readonly schematic;
    private readonly originX;
    private readonly originY;
    private readonly originZ;
    private readonly approxPlaceableProvider;
    private readonly snapshotCache;
    private readonly skipSignatureProvider;
    constructor(baritone: IBaritone, schematic: ISchematic, origin: Vec3i, placeable: BlockState[], approxPlaceableProvider: () => BlockState[], snapshotCache?: BuilderSnapshotCache | null, skipSignatureProvider?: () => string);
    getSchematic(x: number, y: number, z: number, current: BlockState): BlockState | null;
    costOfPlacingAt(x: number, y: number, z: number, current: BlockState): number;
    breakCostMultiplierAt(x: number, y: number, z: number, current: BlockState): number;
    /**
     * Freezes the schematic answers of getSchematic for the path worker's CalculationContext.
     * The path worker has no ISchematic instance or main-thread block-state cache; the snapshot
     * stores the desired state id for every schematic cell (or -1 when inSchematic is false).
     */
    snapshotBuilder(): BuilderContextSnapshot;
}
declare class BuilderProcess extends BaritoneProcessHelper implements IBuilderProcess {
    private incorrectPositions;
    private observedCompleted;
    private name;
    private realSchematic;
    private schematic;
    private layerSchematic;
    private origin;
    private ticks;
    private paused;
    private layer;
    private numRepeats;
    private approxPlaceable;
    private readonly snapshotCache;
    stopAtHeight: number;
    constructor(baritone: IBaritone);
    build(name: string, schematic: ISchematic, origin: Vec3i): void;
    build(name: string, schematic: string, origin: Vec3i): boolean;
    build(schematicFile: string, origin: BlockPos): boolean;
    resume(): void;
    pause(): void;
    isPaused(): boolean;
    private applyMapArtAndSelection;
    buildOpenSchematic(): void;
    buildOpenLitematic(i: number): void;
    clearArea(corner1: BlockPos, corner2: BlockPos): void;
    getApproxPlaceable(): BlockState[];
    isActive(): boolean;
    placeAt(x: number, y: number, z: number, current: BlockState): BlockState | null;
    private toBreakNearPlayer;
    private searchForPlacables;
    placementPlausible(pos: BlockPos, state: BlockState): boolean;
    private possibleToPlace;
    private hasAnyItemThatWouldPlace;
    onTick(calcFailed: boolean, isSafeToCancel: boolean): PathingCommand | null;
    private onTickInternal;
    private recalc;
    private trim;
    private recalcNearby;
    private fullRecalc;
    private assemble;
    private placementGoal;
    private breakGoal;
    onLostControl(): void;
    displayName0(): string;
    getMinLayer(): number | null;
    getMaxLayer(): number | null;
    private computeApproxPlaceable;
}

declare class SelectionManager implements ISelectionManager {
    private readonly selections;
    private selectionsArr;
    constructor(_baritone?: IBaritone);
    private resetSelectionsArr;
    addSelection(selection: ISelection): ISelection;
    addSelection(pos1: BetterBlockPos, pos2: BetterBlockPos): ISelection;
    removeSelection(selection: ISelection): ISelection;
    removeAllSelections(): ISelection[];
    getSelections(): ISelection[];
    getOnlySelection(): ISelection | null;
    getLastSelection(): ISelection | null;
    expand(selection: ISelection, direction: Direction, blocks: number): ISelection | null;
    contract(selection: ISelection, direction: Direction, blocks: number): ISelection | null;
    shift(selection: ISelection, direction: Direction, blocks: number): ISelection | null;
    private replaceSelection;
}

interface ChunkPos {
    readonly x: number;
    readonly z: number;
}
/**
 * @author Brady
 * @since 10/6/2018
 */
interface IWorldScanner {
    /**
     * Scans the world, up to the specified max chunk radius, for the specified blocks.
     *
     * @param ctx             The {@link IPlayerContext} containing player and world info that the scan is based upon
     * @param filter          The blocks to scan for
     * @param max             The maximum number of blocks to scan before cutoff
     * @param yLevelThreshold If a block is found within this Y level, the current result will be returned, if the value
     *                        is negative, then this condition doesn't apply.
     * @param maxSearchRadius The maximum chunk search radius
     * @return The matching block positions
     */
    scanChunkRadius(ctx: IPlayerContext$1, filter: BlockOptionalMetaLookup, max: number, yLevelThreshold: number, maxSearchRadius: number): BlockPos[];
    /**
     * Scans a single chunk for the specified blocks.
     *
     * @param ctx             The {@link IPlayerContext} containing player and world info that the scan is based upon
     * @param filter          The blocks to scan for
     * @param pos             The position of the target chunk
     * @param max             The maximum number of blocks to scan before cutoff
     * @param yLevelThreshold If a block is found within this Y level, the current result will be returned, if the value
     *                        is negative, then this condition doesn't apply.
     * @return The matching block positions
     */
    scanChunk(ctx: IPlayerContext$1, filter: BlockOptionalMetaLookup, pos: ChunkPos, max: number, yLevelThreshold: number): BlockPos[];
    /**
     * Overload of {@link #repack(IPlayerContext, int)} where the value of the {@code range} parameter is {@code 40}.
     *
     * @param ctx The player, describing the origin
     * @return The amount of chunks successfully queued for repacking
     */
    repack(ctx: IPlayerContext$1): number;
    /**
     * Queues the chunks in a square formation around the specified player, using the specified
     * range, which represents 1/2 the square's dimensions, where the player is in the center.
     *
     * @param ctx   The player, describing the origin
     * @param range The range to repack
     * @return The amount of chunks successfully queued for repacking
     */
    repack(ctx: IPlayerContext$1, range: number): number;
}

declare class FasterWorldScanner implements IWorldScanner {
    static readonly INSTANCE: FasterWorldScanner;
    private constructor();
    scanChunkRadius(ctx: IPlayerContext$1, filter: WorldScanFilter, max: number, _yLevelThreshold: number, maxSearchRadius: number): BlockPos[];
    scanChunk(ctx: IPlayerContext$1, filter: WorldScanFilter, pos: ChunkPos, max: number, _yLevelThreshold: number): BlockPos[];
    repack(ctx: IPlayerContext$1): number;
    repack(ctx: IPlayerContext$1, range: number): number;
    static getChunkRange(centerX: number, centerZ: number, chunkRadius: number): ChunkPos[];
    private scanChunksInternal;
    private scanChunkInternal;
    private collectChunkSections;
    private visitSection;
}

/**
 * The default, internal implementation of {@link ICommandManager}
 */
declare class CommandManager implements ICommandManager {
    private readonly registry;
    private readonly baritone;
    constructor(baritone: IBaritoneCommandHost);
    getBaritone(): IBaritoneCommandHost;
    getRegistry(): Registry<ICommand>;
    getCommand(name: string): ICommand | null;
    execute(input: string): ICommand | null;
    executeArgs(args: readonly string[]): ICommand | null;
    executeExpanded(label: string, args: ICommandArgument[]): ICommand | null;
    tabComplete(prefix: string): string[];
    tabCompleteExpanded(label: string, args: ICommandArgument[]): string[];
    private dispatch;
    static expand(string: string, preserveEmptyLast?: boolean): [string, ICommandArgument[]];
}

/**
 * Minimal java.util.BitSet replacement using 32-bit little-endian words.
 * Bit n lives in word n >>> 5 at bit position n & 31, matching Java's
 * BitSet.toByteArray()/valueOf(byte[]) layout bit for bit.
 */
declare class BitSet {
    private words;
    constructor(nbits?: number);
    private ensureWord;
    set(index: number, value?: boolean): void;
    get(index: number): boolean;
    /** Java BitSet#size: allocated bits (words.length * word width). */
    size(): number;
    /** Java BitSet#length: index of the highest set bit plus one, or 0 if empty. */
    length(): number;
    wordCount(): number;
    wordAt(index: number): number;
    /** Java BitSet#toByteArray: little-endian bits, trailing zero bytes trimmed. */
    toByteArray(): Uint8Array;
    /** Java BitSet#valueOf(byte[]): little-endian bits. */
    static valueOf(bytes: Uint8Array): BitSet;
}
/**
 * @author Brady
 * @since 8/3/2018
 */
declare class CachedChunk {
    static readonly BLOCKS_TO_KEEP_TRACK_OF: ReadonlySet<BlockDef>;
    readonly height: number;
    /**
     * The size of the chunk data in bits. Equal to 16 KiB for 256 height.
     *
     * Chunks are 16x16xH, each block requires 2 bits.
     */
    readonly size: number;
    /** The size of the chunk data in bytes. */
    readonly sizeInBytes: number;
    /** The chunk x coordinate */
    readonly x: number;
    /** The chunk z coordinate */
    readonly z: number;
    /** The actual raw data of this packed chunk. */
    private readonly data;
    private readonly special;
    /** The block states of each surface level block for generating an overview */
    private readonly overview;
    private readonly heightMap;
    private readonly specialBlockLocations;
    readonly cacheTimestamp: number;
    constructor(x: number, z: number, height: number, data: BitSet, overview: BlockState[], specialBlockLocations: Map<string, BlockPos[]>, cacheTimestamp: number);
    static size(dimensionHeight: number): number;
    static sizeInBytes(size: number): number;
    private setSpecial;
    getBlock(x: number, y: number, z: number, dimension: DimensionInfo): BlockState;
    private getType;
    private calculateHeightMap;
    /**
     * Highest non-air y of every column (z << 4 | x), 0 if the whole column is air.
     *
     * A y layer is 512 bits = 16 32-bit words, one word per z row with 2 bits per x column,
     * so a whole row is resolved with word-wide bit operations instead of two BitSet.get
     * calls per block per column from the top down.
     */
    static calculateHeightMap(data: BitSet, height: number, heightMap: Int32Array | number[]): void;
    getOverview(): BlockState[];
    getRelativeBlocks(): Map<string, BlockPos[]>;
    getAbsoluteBlocks(blockType: string): BlockPos[] | null;
    /**
     * @return Returns the raw packed chunk data as a byte array
     */
    toByteArray(): Uint8Array;
    /**
     * Returns the raw bit index of the specified position
     *
     * @param x The x position
     * @param y The y position
     * @param z The z position
     * @return The bit index
     */
    static getPositionIndex(x: number, y: number, z: number): number;
    /**
     * Validates the size of an input BitSet containing the raw packed chunk data.
     * Sizes that exceed CachedChunk#size are considered invalid.
     */
    private validateSize;
}

/**
 * @author Brady
 * @since 8/3/2018
 */
declare class CachedRegion implements ICachedRegion {
    private static readonly CHUNK_NOT_PRESENT;
    private static readonly CHUNK_PRESENT;
    /**
     * Magic value to detect invalid cache files, or incompatible cache files saved in an old version of Baritone
     */
    static readonly CACHED_REGION_MAGIC = 456022911;
    /** All of the chunks in this region: A 32x32 array of them. */
    private readonly chunks;
    /** The region x coordinate */
    private readonly x;
    /** The region z coordinate */
    private readonly z;
    private readonly dimension;
    private readonly settings;
    /** Has this region been modified since its most recent load or save */
    private hasUnsavedChanges;
    constructor(x: number, z: number, dimension: DimensionInfo, settings?: Settings);
    getBlock(x: number, y: number, z: number): BlockState | null;
    getBlockPos(pos: BlockPos): BlockState | null;
    isCached(x: number, z: number): boolean;
    getLocationsOf(block: string): BlockPos[];
    /** All chunks currently held in this region (used to notify the worker mirror on load). */
    allChunks(): CachedChunk[];
    /**
     * Returns the chunk at the given absolute chunk coordinates, or null if it
     * is not cached or belongs to a different region.
     */
    getChunk(chunkX: number, chunkZ: number): CachedChunk | null;
    /** Packs a snapshot with ChunkPacker and stores it in this region. */
    packChunk(snapshot: ChunkSnapshot, dimension?: DimensionInfo): CachedChunk;
    updateCachedChunk(chunkX: number, chunkZ: number, chunk: CachedChunk): void;
    save(directory: string): void;
    /** Loads the region, returning chunks that were dropped as expired during load. */
    load(directory: string): CachedChunk[];
    /** Removes chunks older than cachedChunksExpirySeconds and returns them in grid order. */
    removeExpired(): CachedChunk[];
    mostRecentlyModified(): CachedChunk | null;
    getX(): number;
    getZ(): number;
    private static getRegionFile;
}

/** Eviction events emitted when CachedWorld drops chunks or whole regions from memory. */
type CachedWorldEviction = {
    type: 'chunk';
    chunkX: number;
    chunkZ: number;
} | {
    type: 'region';
    regionX: number;
    regionZ: number;
};
/** Packer contract used by CachedWorld. Inline implementations may return synchronously. */
interface CachedWorldPacker {
    pack(snapshot: ChunkSnapshot): CacheChunkMessage | Promise<CacheChunkMessage>;
    terminate?(): Promise<void> | void;
}
interface CachedWorldOptions {
    /**
     * Packer for queueForPacking(). Defaults to a worker-backed PackerClient; tests may inject an
     * InlineChunkPacker for deterministic synchronous packing.
     */
    packer?: CachedWorldPacker | null;
}
/**
 * @author Brady
 * @since 8/4/2018
 */
declare class CachedWorld implements ICachedWorld {
    /**
     * The maximum number of regions in any direction from (0,0)
     */
    private static readonly REGION_MAX;
    /** A map of all of the cached regions. */
    private readonly cachedRegions;
    /** Regions with a background load already on the way, see tryLoadFromDiskAsync */
    private readonly pendingLoads;
    /** The directory that the cached region files are saved to */
    private readonly directory;
    /** Queue of chunk keys to pack; every element is also a key in toPackMap. */
    private readonly toPackQueue;
    /** All chunk snapshots pending packing; updated in place if a newer snapshot arrives. */
    private readonly toPackMap;
    private readonly dimension;
    private readonly settings;
    /** Optional provider for the player's position used by prune(); upstream reads it from BaritoneAPI. */
    private positionProvider;
    /**
     * Called whenever a chunk is cached (fresh pack, tracked-block repack, repack command) or a
     * region is loaded from disk. Baritone forwards these CachedChunks to the path worker mirror.
     */
    private chunkListener;
    /** Called when prune/expiry drops chunks or regions from memory (Baritone mirrors evictions). */
    private evictionListener;
    private packer;
    /** True when the current packer was created/owned by this CachedWorld and must be terminated by close(). */
    private ownsPacker;
    /** Owned packers retired by setPacker() while pending work was still draining. */
    private readonly retiredOwnedPackers;
    /** True while the drain loop is running (including while awaiting an async pack). */
    private draining;
    private readonly idleResolvers;
    /** Set when save() runs while packs are still pending; the drain loop saves again. */
    private pendingSave;
    constructor(directory: string, dimension: DimensionInfo, settings?: Settings, options?: CachedWorldOptions);
    /**
     * Lets the owner of this world supply the player position used by guessPosition()
     * (upstream scans BaritoneAPI.getProvider().getAllBaritones() for it).
     */
    setPositionProvider(provider: (() => BlockPos | null) | null): void;
    /** Register a listener for newly packed or disk-loaded chunks (null to clear). */
    setChunkListener(listener: ((chunk: CachedChunk) => void) | null): void;
    /** Register a listener for prune/expiry evictions (null to clear). */
    setEvictionListener(listener: ((event: CachedWorldEviction) => void) | null): void;
    private notifyEviction;
    /**
     * Replace the packer used for pending/future packs (Baritone attaches its per-world
     * PackerClient). The new packer is owned by the caller; an owned previous packer is terminated
     * after any in-flight/queued packs finish so nothing leaks.
     */
    setPacker(packer: CachedWorldPacker | null): void;
    private terminatePacker;
    /**
     * Drains pending packs, saves completed chunks, and terminates the packer owned by this
     * CachedWorld (the default worker client or a constructor-injected packer). External packers
     * attached through setPacker() are not terminated here. The synchronous fast path saves before
     * returning so WorldData.onClose keeps its synchronous save behavior when idle.
     */
    close(): Promise<void>;
    queueForPacking(chunk: ChunkSnapshot): void;
    /** Resolves after every snapshot queued so far has been packed (or dropped by queue overflow). */
    whenIdle(): Promise<void>;
    /** Alias of whenIdle(): drains pending packer work before a save or teardown. */
    flush(): Promise<void>;
    /** True while queued or in-flight packs remain. */
    hasPendingWork(): boolean;
    private pump;
    private drainLoop;
    private finishIdle;
    isCached(blockX: number, blockZ: number): boolean;
    regionLoaded(blockX: number, blockZ: number): boolean;
    getLocationsOf(block: string, maximum: number, centerX: number, centerZ: number, maxRegionDistanceSq: number): BlockPos[];
    /** Stores a packed chunk in its region (used by the main thread when a pack result arrives). */
    updateCachedChunk(chunk: CachedChunk): void;
    /** Directory of the region files (used by the scan worker to load cached regions off-thread). */
    getDirectory(): string;
    /** All cached chunks currently in memory (used to seed a freshly created worker mirror). */
    getAllCachedChunks(): CachedChunk[];
    getCachedChunk(chunkX: number, chunkZ: number): CachedChunk | null;
    save(): void;
    private saveRegions;
    /**
     * Delete regions that are too far from the player
     */
    private prune;
    /**
     * If we are still in this world and dimension, return player feet, otherwise return most recently modified chunk
     */
    private guessPosition;
    private allRegions;
    reloadAllFromDisk(): void;
    getRegion(regionX: number, regionZ: number): CachedRegion | null;
    /**
     * Returns the region at the specified region coordinates. If a
     * region is not found, then a new one is created and loaded from disk.
     */
    private getOrCreateRegion;
    tryLoadFromDisk(regionX: number, regionZ: number): void;
    tryLoadFromDiskAsync(regionX: number, regionZ: number): void;
    /**
     * Returns the region ID based on the region coordinates. 0 will be
     * returned if the specified region coordinates are out of bounds.
     */
    private getRegionID;
    private isRegionInWorld;
}

/**
 * Data about a world, from baritone's point of view. Includes cached chunks, waypoints, and map data.
 *
 * @author leijurv
 */
declare class WorldData implements IWorldData {
    readonly cache: CachedWorld;
    private readonly waypoints;
    readonly directory: string;
    readonly dimension: DimensionInfo;
    constructor(directory: string, dimension: DimensionInfo, settings?: Settings);
    onClose(): void;
    getCachedWorld(): ICachedWorld;
    getWaypoints(): IWaypointCollection;
}

interface InitWorldOptions {
    /** Server host:port (or any stable per-server folder key). */
    serverKey: string;
    /** Dimension id such as "overworld", "the_nether", "the_end" or "minecraft:the_nether". */
    dimensionName: string;
    /** DimensionType#logicalHeight(): directory suffix and nether roof height (384, 128, 256). */
    dimensionHeight: number;
    /** DimensionType#minY(): lowest block y (-64 in the overworld, 0 elsewhere). */
    minY: number;
    /** Root data directory; the world lives in <dataDir>/<serverKey>/<namespace>/<path>_<logicalHeight>/. */
    dataDir: string;
}
/**
 * @author Brady
 * @since 8/4/2018
 */
declare class WorldProvider implements IWorldProvider {
    /** Per-provider cache (each bot owns its WorldProvider, so Settings/positionProvider do not leak across bots). */
    private readonly worldCache;
    private readonly settings;
    private currentWorld;
    constructor(settings?: Settings);
    getCurrentWorld(): WorldData | null;
    ifWorldLoaded(callback: (worldData: IWorldData) => void): void;
    initWorld(options: InitWorldOptions): void;
    closeWorld(): void;
}

interface MineflayerPlayerContextOptions {
    getWorldBorder?: () => WorldBorderLike;
}
declare class MineflayerPlayerContext extends IPlayerContext$1 {
    private readonly baritone;
    private readonly bot;
    private readonly playerImpl;
    private readonly worldImpl;
    private readonly controllerImpl;
    constructor(baritone: IBaritone, bot: Bot, options?: MineflayerPlayerContextOptions);
    player(): PlayerLike;
    playerController(): IPlayerController;
    world(): WorldLike;
    worldData(): IWorldData;
    objectMouseOver(): HitResult | null;
    viewerPos(): BetterBlockPos;
    entities(): Iterable<EntityLike>;
    currentServerIp(): string | null;
    settings(): Settings;
    aimProcessor(): IAimProcessor;
    playerRotations(): Rotation;
}

interface WorldBorderPacketSource {
    _client: {
        on(event: string, listener: (packet: any) => void): void;
        removeListener?(event: string, listener: (packet: any) => void): void;
    };
}
/**
 * Tracks the vanilla WorldBorder: center, size, and linear size lerp.
 * Packet fields are from the 1.21.4 protocol (initialize_world_border,
 * world_border_center, world_border_size, world_border_lerp_size).
 */
declare class WorldBorderTracker implements WorldBorderLike {
    private centerX;
    private centerZ;
    private oldSize;
    private newSize;
    private lerpStart;
    private lerpDuration;
    private readonly now;
    private packetSource;
    private readonly handlers;
    constructor(now?: () => number);
    attach(bot: WorldBorderPacketSource): void;
    /** Removes the packet listeners added by attach (called on plugin shutdown). */
    detach(): void;
    handleInitialize(packet: {
        x: number;
        z: number;
        oldDiameter: number;
        newDiameter: number;
        speed: number;
    }): void;
    setCenter(x: number, z: number): void;
    setSize(size: number): void;
    setSizeBetween(oldSize: number, newSize: number, lerpTime: number): void;
    getSize(): number;
    getCenterX(): number;
    getCenterZ(): number;
    getMinX(): number;
    getMaxX(): number;
    getMinZ(): number;
    getMaxZ(): number;
}

type LogLevel = 'direct' | 'notification' | 'error' | 'debug';
interface LogRecord {
    level: LogLevel;
    message: string;
}
type LoggerListener = (record: LogRecord) => void;
type LoggerSink = (level: LogLevel, message: string) => void;
/**
 * Fans log records out to listeners (for `baritone.on('log', ...)`) and a sink.
 * Upstream's logDebug gating on chatDebug happens in the Baritone facade.
 */
declare class BaritoneLogger {
    private readonly listeners;
    private readonly sink;
    constructor(sink?: LoggerSink);
    onLog(listener: LoggerListener): () => void;
    emit(level: LogLevel, message: string): void;
    direct(message: string): void;
    notification(message: string, error?: boolean): void;
    debug(message: string): void;
}

interface BaritonePluginOptions {
    /** Root data directory (settings.txt, per-server world cache and waypoints). Default: <cwd>/baritone */
    dataDir?: string;
    /** Optional log sink. Default: writes to console. */
    logger?: LoggerSink;
    /**
     * Intercept outbound bot.chat messages as Baritone ChatEvents (prefix/chat control handled by
     * ExampleBaritoneControl per settings). Default: false (programmatic command entry only).
     */
    chatControl?: boolean;
    /** Module specifier imported by the path worker at startup (for custom goal codecs / break guard). */
    workerSetupModule?: string;
    /**
     * Main-thread pre-break guard used by main-thread search contexts and by actual block-break
     * execution. The path worker reads a guard registered by `workerSetupModule` through
     * registerBreakGuard (functions cannot cross workerData).
     */
    canBreak?: BreakGuard;
}
interface ResolvedBaritonePluginOptions {
    dataDir: string;
    logger?: LoggerSink;
    chatControl: boolean;
    workerSetupModule?: string;
    canBreak?: BreakGuard;
}

interface PackerWorkerLike {
    postMessage(value: unknown): void;
    on(event: 'message', listener: (value: unknown) => void): this | unknown;
    on(event: 'error', listener: (err: Error) => void): this | unknown;
    on(event: 'exit', listener: (code: number) => void): this | unknown;
    terminate(): Promise<number> | unknown;
}
declare class PackerClient {
    private readonly dimension;
    private readonly createWorker;
    private readonly settings;
    private worker;
    private terminated;
    private nextId;
    private readonly pending;
    constructor(dimension: DimensionInfo, createWorker?: (dimension: DimensionInfo) => PackerWorkerLike, settings?: Settings);
    private ensureWorker;
    private failAll;
    pack(snapshot: ChunkSnapshot): Promise<CacheChunkMessage>;
    terminate(): Promise<void>;
}

declare class Baritone extends EventEmitter implements IBaritone, IBaritoneCommandHost {
    readonly bot: Bot;
    readonly options: ResolvedBaritonePluginOptions;
    readonly logger: BaritoneLogger;
    readonly settingsInstance: Settings;
    /** Main-thread BlockStateInterface refreshed at TickEvent IN; null outside a tick. */
    bsi: BlockStateInterface | null;
    readonly worldBorder: WorldBorderTracker;
    readonly playerContext: MineflayerPlayerContext;
    readonly gameEventHandler: GameEventHandler;
    readonly lookBehavior: LookBehavior;
    readonly pathingBehavior: PathingBehavior;
    readonly inventoryBehavior: InventoryBehavior;
    readonly inputOverrideHandler: InputOverrideHandler;
    readonly waypointBehavior: WaypointBehavior;
    readonly pathingControlManager: PathingControlManager;
    readonly followProcess: FollowProcess;
    readonly mineProcess: MineProcess;
    readonly customGoalProcess: CustomGoalProcess;
    readonly getToBlockProcess: GetToBlockProcess;
    readonly builderProcess: BuilderProcess;
    readonly exploreProcess: ExploreProcess;
    readonly farmProcess: FarmProcess;
    readonly inventoryPauserProcess: InventoryPauserProcess;
    readonly elytraProcess: IElytraProcess;
    readonly backfillProcess: BackfillProcess;
    readonly worldProvider: WorldProvider;
    readonly selectionManager: SelectionManager;
    readonly commandManager: CommandManager;
    /** Path calculation worker for the current dimension; replaced on world/dimension change. */
    pathWorker: PathWorkerClient | null;
    /**
     * Packer worker client for the current dimension. Attached to the current CachedWorld via
     * setPacker(), drained on world change/shutdown and terminated per dimension.
     */
    packerClient: PackerClient | null;
    private readonly shutdownHooks;
    private readonly unsubscribeLog;
    private isShutdown;
    private cachedWorldListenerTarget;
    constructor(bot: Bot, options?: BaritonePluginOptions);
    getPathingBehavior(): PathingBehavior;
    getLookBehavior(): LookBehavior;
    getCustomGoalProcess(): CustomGoalProcess;
    getFollowProcess(): FollowProcess;
    getMineProcess(): MineProcess;
    getGetToBlockProcess(): GetToBlockProcess;
    getBuilderProcess(): BuilderProcess;
    getExploreProcess(): ExploreProcess;
    getFarmProcess(): FarmProcess;
    getInventoryPauserProcess(): InventoryPauserProcess;
    getElytraProcess(): IElytraProcess;
    getSelectionManager(): SelectionManager;
    /** Upstream BaritoneAPI.getProvider().getWorldScanner(). */
    getWorldScanner(): FasterWorldScanner;
    /** Upstream Minecraft.gameDirectory (the data directory lives in <gameDirectory>/baritone). */
    getGameDirectory(): string;
    getWorldProvider(): WorldProvider;
    getPathingControlManager(): PathingControlManager;
    getInputOverrideHandler(): InputOverrideHandler;
    getPlayerContext(): MineflayerPlayerContext;
    getGameEventHandler(): GameEventHandler;
    getCommandManager(): CommandManager;
    getInventoryBehavior(): InventoryBehavior;
    getWaypointBehavior(): WaypointBehavior;
    settings(): Settings;
    /** Pre-break guard configured for this instance, falling back to the registered guard. */
    getBreakGuard(): BreakGuard | null;
    /**
     * Fatal path-worker initialization error (worker failed before ready / setup module failed),
     * or null when healthy. Delegates to the current per-dimension worker client; a dimension
     * switch replaces the client and thereby resets the state.
     */
    getFatalError(): string | null;
    /** Bump the main-thread world view revision (chunk/block/cache changes invalidate guard caches). */
    private bumpWorldRevision;
    /**
     * Read-only route preflight using the path worker/A* without touching the live goal, path,
     * process or inputs. Defaults to the current settings snapshot; see PreflightPathOptions.
     */
    preflightPath(goal: Goal, options?: PreflightPathOptions): Promise<PreflightPathResult>;
    private registerProcess;
    settingsFile(name?: string): string;
    saveSettings(): void;
    logDirect(message: string, _color?: ChatFormatting): void;
    logNotification(message: string, error?: boolean): void;
    logDebug(message: string): void;
    /** Convenience entry point wrapping command execution with the bot's goal settings binding. */
    executeCommand(text: string): ICommand | null;
    /**
     * Called from wireBotEvents' onWorldChanged hook after GameEventHandler.onWorldEvent POST
     * closed the old world cache and initialized the new one.
     */
    handleWorldChanged(descriptor: InitWorldOptions): void;
    /**
     * Called with the snapshot captured once for a chunkColumnLoad event, before GameEventHandler
     * queues it for packing; the CachedWorld listener mirrors the packed chunk into the path
     * worker when the packer finishes (asynchronously in production).
     */
    handleChunkColumnLoad(snapshot: ChunkSnapshot | null, _chunkX: number, _chunkZ: number): void;
    handleChunkColumnUnload(chunkX: number, chunkZ: number): void;
    handleBlockUpdate(x: number, y: number, z: number, stateId: number): void;
    /** Registers a cleanup hook run by shutdown() (used by the plugin for its bot wiring). */
    onShutdown(handler: () => void): void;
    shutdown(): void;
}

declare function createBaritonePlugin(options?: BaritonePluginOptions): Plugin;
/** Default plugin (default options): `bot.loadPlugin(baritone)`. */
declare const baritone: Plugin;
/** Returns the Baritone instance loaded on the bot, or throws when the plugin is not loaded. */
declare function getBaritone(bot: Bot): Baritone;
declare module 'mineflayer' {
    interface Bot {
        baritone: Baritone;
    }
}

declare const SETTINGS_DEFAULT_NAME = "settings.txt";
type SettingsLog = (message: string) => void;
declare class SettingsUtil {
    static readonly SETTINGS_DEFAULT_NAME = "settings.txt";
    static readAndApply(settings: Settings, filePath: string, log?: SettingsLog): void;
    static save(settings: Settings, filePath: string, log?: SettingsLog): void;
    static modifiedSettings(settings: Settings): Setting<unknown>[];
    static settingTypeToString(setting: Setting<unknown>): string;
    static settingValueToString<T>(setting: Setting<T>, value?: T): string;
    static settingDefaultToString(setting: Setting<unknown>): string;
    static settingToString(setting: Setting<unknown>): string;
    static parseAndApply(settings: Settings, settingName: string, settingValue: string): void;
    static parseValue(setting: Setting<unknown>, raw: string): unknown;
    /** Deprecated upstream; use Setting.isJavaOnly() instead. */
    static javaOnlySetting(setting: Setting<unknown>): boolean;
}

declare abstract class AbstractSchematic implements ISchematic {
    protected x: number;
    protected y: number;
    protected z: number;
    constructor();
    constructor(x: number, y: number, z: number);
    inSchematic(x: number, y: number, z: number, _currentState: BlockState | null): boolean;
    size(axis: DirectionAxis): number;
    abstract desiredState(x: number, y: number, z: number, current: BlockState | null, approxPlaceable: BlockState[]): BlockState;
    reset(): void;
    widthX(): number;
    heightY(): number;
    lengthZ(): number;
}

interface Mask {
    /**
     * @param x The relative x position of the block
     * @param y The relative y position of the block
     * @param z The relative z position of the block
     * @param currentState The current state of that block in the world, may be null
     * @return Whether the given position is included in this mask
     */
    partOfMask(x: number, y: number, z: number, currentState?: BlockState | null): boolean;
    widthX(): number;
    heightY(): number;
    lengthZ(): number;
    not(): Mask;
    union(other: Mask): Mask;
    intersection(other: Mask): Mask;
    xor(other: Mask): Mask;
}

declare abstract class MaskSchematic extends AbstractSchematic {
    private readonly schematic;
    constructor(schematic: ISchematic);
    protected abstract partOfMask(x: number, y: number, z: number, currentState: BlockState | null): boolean;
    inSchematic(x: number, y: number, z: number, currentState: BlockState | null): boolean;
    desiredState(x: number, y: number, z: number, current: BlockState | null, approxPlaceable: BlockState[]): BlockState;
    static create(schematic: ISchematic, fn: Mask): MaskSchematic;
}

declare class SelectionSchematic extends MaskSchematic {
    private readonly selections;
    constructor(schematic: ISchematic, origin: Vec3i, selections: readonly ISelection[]);
    protected partOfMask(x: number, y: number, z: number, _currentState: BlockState | null): boolean;
}

/** The edge length of a cube in the octree, as a power of two. */
declare class Size {
    private readonly index;
    static readonly X1: Size;
    static readonly X2: Size;
    static readonly X4: Size;
    static readonly X8: Size;
    static readonly X16: Size;
    private constructor();
    ordinal(): number;
    shift(): number;
    width(): number;
    smaller(): Size;
    larger(): Size;
}

/**
 * A 16 by 384 by 16 column of blocks, one bit each, laid out as an octree so that a cube of 2, 4,
 * 8 or 16 blocks can be tested for emptiness with a few long reads. The layout is the native
 * library's: 24 sections of 16x16x16 blocks (512 bytes each); a section is 8 x8 cubes of 64 bytes; an
 * x8 is 8 x4 cubes of 8 bytes; an x4 is 8 x2 cubes of one byte; the 8 bits of that byte are the
 * blocks. A section in which no block has been set is not allocated. Beside the sections, one byte per
 * section says which of its x8 cubes hold a block, so that the question a search asks first and a ray
 * asks of every x16 and x8 it enters, whether a cube that big is empty, is a bit test rather than a
 * scan of 64 or 8 longs.
 * <p>
 * Sections are stored here as 128 little-endian 32-bit words rather than 64 Java longs; the bit
 * layout and the bytes {@link toBytes} produces are the same.
 */
declare class Chunk {
    static readonly HEIGHT = 384;
    static readonly SECTIONS = 24;
    static readonly SECTION_LONGS = 64;
    static readonly X8_BYTES = 64;
    static readonly X4_BYTES = 8;
    /** A chunk with no blocks. Shared; writes to it throw. */
    static readonly AIR: Chunk;
    /** A chunk with every block solid. Shared; writes to it throw. */
    static readonly SOLID: Chunk;
    private readonly sections;
    /** Bit i of entry s says whether x8 cube i of section s holds a block; a section that is null has 0. */
    private readonly filledBytes;
    private readonly shared;
    constructor(solid?: boolean);
    static x8Index(x: number, y: number, z: number): number;
    static x4Index(x: number, y: number, z: number): number;
    static x2Index(x: number, y: number, z: number): number;
    static bitIndex(x: number, y: number, z: number): number;
    /** Byte offset, within its section, of the x2 cube that holds (x, y, z). */
    static x2Offset(x: number, y: number, z: number): number;
    /** The byte at {@code off} in a section. */
    static byteAt(section: Uint32Array, off: number): number;
    private static allZero;
    /** The section holding y, or null if nothing has been set in it (or y is outside the chunk). */
    section(y: number): Uint32Array | null;
    /** Which x8 cubes of the section holding y hold a block, one bit each in x8Index order; 0 outside the chunk. */
    filled(y: number): number;
    /** Coordinates are chunk relative: x and z in 0..15, y in 0..383. */
    isSolid(x: number, y: number, z: number): boolean;
    /**
     * Coordinates are chunk relative: x and z in 0..15, y in 0..383. A clear that empties its x8
     * cube also clears the cube's bit in filled, which costs a scan of the cube's eight longs; the
     * callers that fill a whole chunk only ever set blocks, so they never pay it.
     */
    setBlock(x: number, y: number, z: number, solid: boolean): void;
    /**
     * Replaces this chunk's contents from the 12288 bytes {@link toBytes} produces (the native
     * layout). Used by the worker boundary.
     */
    loadBytes(data: Uint8Array): void;
    /** Sets every block of one 16x16x16 section (0..23) at once. */
    fillSection(section: number, solid: boolean): void;
    isEmpty(size: Size, x: number, y: number, z: number): boolean;
    isEmptyX16(y: number): boolean;
    isEmptyX8(x: number, y: number, z: number): boolean;
    isEmptyX4(x: number, y: number, z: number): boolean;
    isEmptyX2(x: number, y: number, z: number): boolean;
    /** The chunk's 12288 bytes in the native layout (little endian words), for hashing in tests. */
    toBytes(): Uint8Array;
}

declare class PathSegment {
    readonly finished: boolean;
    readonly blocks: BlockPos[];
    constructor(finished: boolean, blocks: BlockPos[]);
}

declare enum CacheMiss {
    GENERATE = "GENERATE",
    AIR = "AIR",
    SOLID = "SOLID"
}
declare enum Dimension {
    OVERWORLD = "OVERWORLD",
    NETHER = "NETHER",
    END = "END"
}
/** A chunk in the table, where it is, and whether it came from the game or was made up. */
declare class Entry {
    readonly fromCaller: boolean;
    readonly chunk: Chunk;
    readonly x: number;
    readonly z: number;
    constructor(fromCaller: boolean, chunk: Chunk, x: number, z: number);
}
/**
 * A pathfinder and raytracer over a cache of one-bit-per-block chunks, for flying the nether by
 * elytra. One instance is what the native library called a context: a world's seed and dimension,
 * the chunks it has been given or has generated, and a search that can be cancelled.
 */
declare class NetherPathfinder {
    static readonly CacheMiss: typeof CacheMiss;
    static readonly Dimension: typeof Dimension;
    private static readonly AIR_ENTRY;
    private readonly chunks;
    private readonly checkedRegions;
    private cancelFlag;
    private regionLoadedListener;
    private chunkGeneratedListener;
    private readonly generator;
    private readonly baritoneCache;
    private readonly seed;
    private readonly dimension;
    readonly maxHeight: number;
    /**
     * @param seed                      the world seed, for generating terrain where no chunk is known
     * @param baritoneCacheDirCanBeNull Baritone's region directory for the dimension, whose chunks a search loads as it reaches them; or null
     * @param dimension                 the dimension the chunks are from, which decides their height
     * @param maxHeight                 the height the search and rays stay under, 1 to 384
     */
    constructor(seed: number | bigint, baritoneCacheDirCanBeNull: string | null, dimension: Dimension, maxHeight: number);
    getSeed(): number | bigint;
    /**
     * Uses an externally shared cancellation flag (the worker boundary cannot deliver a message
     * while a synchronous search is running). The flag is cleared on the way out of a search,
     * matching the built-in flag's semantics.
     */
    setCancelFlag(flag: Int32Array): void;
    /** Reports each Baritone cache region read from disk (the worker mirrors these into the main context). */
    setRegionLoadedListener(listener: ((regionX: number, regionZ: number) => void) | null): void;
    /** Reports each terrain chunk generated from the seed (the worker mirrors these into the main context). */
    setChunkGeneratedListener(listener: ((chunkX: number, chunkZ: number, chunk: Chunk) => void) | null): void;
    getDimension(): Dimension;
    getMaxHeight(): number;
    close(): void;
    /**
     * The table's key for chunk (x, z). The pair packed into a long would do, but the table hashes a
     * Long to its upper half xor its lower half, x ^ z, which over the chunks around a player takes
     * a few dozen values and turns the table's bins into trees that every lookup then walks; so the
     * packed pair is multiplied by an odd constant, a bijection that spreads every bit of both
     * halves over the upper one. The key is not decoded anywhere: an entry knows its own position.
     */
    static key(x: number, z: number): bigint;
    private static inBounds;
    /** Inserts a new, empty chunk from the game at (x, z), replacing any chunk there, and returns it to be filled. */
    allocateAndInsertChunk(x: number, z: number): Chunk;
    /** The chunk at (x, z), or the shared all-solid or all-air chunk if there is none. Do not write to the shared ones. */
    getChunkOrDefault(x: number, z: number, solid: boolean): Chunk;
    /**
     * Inserts a chunk that was generated elsewhere (not given by the game) without replacing an
     * existing caller/cache chunk, matching getOrGenChunk's race handling.
     */
    insertGeneratedChunk(x: number, z: number, chunk: Chunk): void;
    /** The chunk at (x, z), or null. */
    getChunk(x: number, z: number): Chunk | null;
    hasChunkFromCaller(x: number, z: number): boolean;
    /** Whether the table holds chunk (x, z), whichever way it got there. */
    hasChunk(x: number, z: number): boolean;
    /**
     * Forgets every chunk more than maxDistanceBlocks (in whole chunks) from (chunkX, chunkZ), and that the Baritone
     * regions they were in have been read, so a search that comes back this way reads those regions again.
     */
    cullFarChunks(chunkX: number, chunkZ: number, maxDistanceBlocks: number): void;
    /** How many chunks the table holds. */
    chunkCount(): number;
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
    pathFind(x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, atLeastX4: boolean, refine: boolean, failTimeoutInMillis: number, defaultAirElseGenerate: boolean, fakeChunkCost: number): PathSegment | null;
    /** Asks a running search to stop. Returns whether it had already been asked. */
    cancel(): boolean;
    isCancelled(): boolean;
    clearCancelled(): boolean;
    getChunkOrAir(cx: number, cz: number): Entry;
    getRealChunkOrDefault(cx: number, cz: number, solid: boolean): Chunk;
    /** The chunk at (cx, cz), generated from the seed and inserted if there is none. */
    getOrGenChunk(cx: number, cz: number): Chunk;
    getRealChunkFromCacheOrFakeChunkMaybeGen(cx: number, cz: number, fakeChunkMode: CacheMiss): Chunk;
    /**
     * Loads the Baritone region holding chunk (cx, cz) the first time it is asked about. A chunk
     * that is already in the table wins over the file's. Returns the milliseconds spent on the file.
     */
    tryLoadRegion(cx: number, cz: number): number;
}

/**
 * @author Brady
 */
declare class BlockStateOctreeInterface {
    private readonly context;
    private readonly pathfinder;
    private readonly minY;
    private chunk;
    private prevChunkX;
    private prevChunkZ;
    constructor(context: NetherPathfinderContext);
    /**
     * The caller must hold the context read lock and have exclusive access
     * to this BlockStateOctreeInterface. Has an internal cache which
     * may go stale when releasing the read lock.
     */
    get0(x: number, y: number, z: number): boolean;
}

/**
 * @author Brady
 */
declare class UnpackedSegment {
    private readonly path;
    private readonly finished;
    constructor(path: Iterable<BetterBlockPos>, finished: boolean);
    append(other: Iterable<BetterBlockPos>, otherFinished: boolean): UnpackedSegment;
    prepend(other: Iterable<BetterBlockPos>): UnpackedSegment;
    collect(): BetterBlockPos[];
    isFinished(): boolean;
    static from(segment: PathSegment): UnpackedSegment;
}

interface ElytraWorkerInitData {
    seed: number | bigint;
    cacheDir: string | null;
    dimension: Dimension;
    maxHeight: number;
    minY: number;
    /** Shared 4-byte cancellation flag; Atomics.store 1 from the main thread. */
    cancelBuffer: SharedArrayBuffer;
}

interface ElytraWorkerLike {
    postMessage(value: unknown, transferList?: readonly ArrayBuffer[]): void;
    on(event: 'message', listener: (value: unknown) => void): this | unknown;
    on(event: 'error', listener: (err: Error) => void): this | unknown;
    on(event: 'exit', listener: (code: number) => void): this | unknown;
    terminate(): Promise<number> | unknown;
}

interface IElytraPathFinder {
    pathFindAsync(src: BlockPos, dst: BlockPos): Promise<UnpackedSegment>;
}

interface NetherPathfinderContextOptions {
    settings?: Settings;
    dimension?: DimensionInfo;
    worldData?: IWorldData | null;
    /** Test hook: replace the node:worker_threads Worker. */
    createWorker?: (data: ElytraWorkerInitData) => ElytraWorkerLike;
}
/**
 * @author Brady
 */
declare class NetherPathfinderContext implements IElytraPathFinder {
    static readonly Visibility: Readonly<{
        ALL: 0;
        NONE: 1;
        ANY: 2;
    }>;
    readonly minY: number;
    private readonly maxHeight;
    readonly context: NetherPathfinder;
    private readonly seed;
    private readonly dimension;
    private readonly settings;
    private readonly worker;
    private readonly writeQueue;
    private drainScheduled;
    private drainWaiters;
    private destroyed;
    constructor(seed: number | bigint, cache: string | null, world: WorldLike, options?: NetherPathfinderContextOptions);
    /** Access for BlockStateOctreeInterface (package-private field in upstream). */
    getPathfinderContext(): NetherPathfinder;
    hasChunk(pos: {
        readonly x: number;
        readonly z: number;
    }): boolean;
    private enqueueWrite;
    private scheduleDrain;
    private drainBatch;
    private resolveDrainWaiters;
    /** Resolves once all currently queued mirror/worker writes have been processed (tests and path barriers). */
    whenWritesDrained(): Promise<void>;
    queueCacheCulling(chunkX: number, chunkZ: number, maxDistanceBlocks: number): void;
    /**
     * Queues a loaded chunk for packing. Accepts either an already captured snapshot (the chunk
     * event path) or a lazy provider (repackChunks reads the chunk when the write runs, matching
     * upstream's SoftReference to LevelChunk).
     */
    queueForPacking(chunk: ChunkSnapshot | (() => ChunkSnapshot | null)): void;
    queueBlockUpdate(event: BlockChangeEvent): void;
    pathFindAsync(src: BlockPos, dst: BlockPos): Promise<UnpackedSegment>;
    raytrace(startX: number, startY: number, startZ: number, endX: number, endY: number, endZ: number): boolean;
    raytrace(start: Vec3, end: Vec3): boolean;
    raytrace(count: number, src: number[], dst: number[], visibility: number): boolean;
    raytrace(count: number, src: number[], dst: number[], hitsOut: boolean[], hitPosOut: number[] | null): void;
    /** Whether ray i of a batch already in the pathfinder's y range reaches its end. */
    private clearRay;
    private raytracePoint;
    getBoi(): BlockStateOctreeInterface;
    cancel(): void;
    destroy(): void;
    getSeed(): bigint;
    /**
     * No-op on the main thread: mirror updates run between ticks, and the worker has its own
     * copy (see the header comment). Kept so ElytraBehavior/ElytraProcess match upstream's lock
     * usage.
     */
    acquireReadLock(): void;
    tryAcquireReadLock(): boolean;
    releaseReadLock(): void;
    getMaxHeight(): number;
}

/**
 * @author Brady
 */
declare class NetherPath implements Iterable<BetterBlockPos> {
    private static readonly EMPTY_PATH;
    private readonly backing;
    constructor(backing: readonly BetterBlockPos[]);
    get(index: number): BetterBlockPos;
    size(): number;
    isEmpty(): boolean;
    /**
     * @return The last position in the path, or null if empty
     */
    getLast(): BetterBlockPos | null;
    getVec(index: number): Vec3;
    subList(fromIndex: number, toIndex: number): NetherPath;
    toArray(): BetterBlockPos[];
    [Symbol.iterator](): Iterator<BetterBlockPos>;
    static emptyPath(): NetherPath;
}

declare class PathManager {
    path: NetherPath;
    completePath: boolean;
    recalculating: boolean;
    maxPlayerNear: number;
    ticksNearUnchanged: number;
    playerNear: number;
    private readonly behavior;
    constructor(behavior: ElytraBehavior);
    private get ctx();
    tick(): void;
    pathToDestination(): Promise<void>;
    pathToDestination(from: BlockPos): Promise<void>;
    pathRecalcSegment(upToIncl: number | null): Promise<void>;
    pathNextSegment(afterIncl: number): void;
    clear(): void;
    setPath(segment: UnpackedSegment): void;
    getPath(): NetherPath;
    getNear(): number;
    private path0;
    private pathfindAroundObstacles;
    private attemptNextSegment;
    updatePlayerNear(): void;
    isComplete(): boolean;
}
declare class ElytraBehavior {
    readonly baritone: IBaritone;
    readonly ctx: IPlayerContext$1;
    readonly clearLines: Pair<Vec3, Vec3>[];
    readonly blockedLines: Pair<Vec3, Vec3>[];
    simulationLine: Vec3[] | null;
    aimPos: BlockPos | null;
    visiblePath: BetterBlockPos[] | null;
    npfContext: NetherPathfinderContext;
    pathFinder: IElytraPathFinder;
    readonly pathManager: PathManager;
    readonly process: ElytraProcess;
    remainingFireworkTicks: number;
    remainingSetBackTicks: number;
    landingMode: boolean;
    minimumBoostTicks: number;
    bsi: BlockStateInterface | null;
    readonly destination: BetterBlockPos;
    readonly appendDestination: boolean;
    timeLastCacheCull: number;
    invTickCountdown: number;
    readonly invTransactionQueue: Array<() => void>;
    private fireworkTickAges;
    constructor(baritone: IBaritone, process: ElytraProcess, npf: NetherPathfinderContext, destination: BlockPos, appendDestination: boolean);
    onChunkEvent(event: ChunkEvent): void;
    onBlockChange(event: BlockChangeEvent): void;
    onReceivePacket(event: PacketEvent): void;
    pathTo(): void;
    destroy(): void;
    onTick(): void;
    private onTick0;
    /**
     * Called by ElytraProcess#onTick when the process is in control and the player is flying
     */
    tick(): void;
    onPostTick(event: TickEvent): void;
    private solveAngles;
    private tickUseFireworks;
    static isFireworks(itemStack: ItemLike): boolean;
    static isBoostingFireworks(itemStack: ItemLike): boolean;
    static getFireworkBoost(itemStack: ItemLike): number | null;
    private entityKey;
    private playerEntityId;
    private updateFireworkAges;
    getAttachedFirework(): {
        tickCount: number;
    } | null;
    private isHitboxClear;
    clearView(start: Vec3, dest: Vec3, ignoreLava: boolean): boolean;
    private pitchesToSolveFor;
    private solvePitch;
    private solvePitchWithin;
    private simulate;
    private static step;
    passable(boi: ReturnType<NetherPathfinderContext['getBoi']>, x: number, y: number, z: number, ignoreLava: boolean): boolean;
    private tickInventoryTransactions;
    private queueWindowClick;
    private findGoodElytra;
    private trySwapElytra;
    logVerbose(message: string): void;
    logDirect(message: string): void;
    logDebug(message: string): void;
    logUnhandledException(error: unknown): void;
    fixDestination(dst: BetterBlockPos): BetterBlockPos;
    destinationFixed(): BetterBlockPos;
    raytrace(startX: number, startY: number, startZ: number, endX: number, endY: number, endZ: number): boolean;
    raytrace(start: Vec3, end: Vec3): boolean;
    raytrace(count: number, src: number[], dst: number[], visibility: number): boolean;
    private raytracePoint;
}

declare enum State {
    LOCATE_JUMP = "LOCATE_JUMP",
    PAUSE = "PAUSE",
    GET_TO_JUMP = "GET_TO_JUMP",
    START_FLYING = "START_FLYING",
    FLYING = "FLYING",
    LANDING = "LANDING"
}

interface ElytraProcessOptions {
    /** Test hook: replace the node:worker_threads worker used by NetherPathfinderContext. */
    createWorker?: (data: ElytraWorkerInitData) => ElytraWorkerLike;
}
declare class ElytraProcess extends BaritoneProcessHelper implements IBaritoneProcess, IElytraProcess {
    static readonly State: typeof State;
    static readonly AUTO_JUMP_FAILURE_MSG = "Failed to compute a walking path to a spot to jump off from. Consider starting from a higher location, near an overhang. Or, you can disable elytraAutoJump and just manually begin gliding.";
    state: State;
    goingToLandingSpot: boolean;
    landingSpot: BetterBlockPos | null;
    reachedGoal: boolean;
    goal: Goal | null;
    behavior: ElytraBehavior | null;
    npfContext: NetherPathfinderContext | null;
    predictingTerrain: boolean;
    allowTight: boolean;
    allowAboveBuildLimit: boolean;
    allowAboveRoof: boolean;
    landingColumnHeight: number;
    badLandingSpots: Map<string, BetterBlockPos>;
    landingSearch: LandingSearch | null;
    landingSearchPause: number;
    landingSearchCameUpEmpty: boolean;
    landingApproach: ElytraBehavior | null;
    private readonly options;
    private constructor();
    static create(baritone: IBaritone, options?: ElytraProcessOptions): IElytraProcess;
    onLostControl(destroyNpf?: boolean): void;
    isActive(): boolean;
    resetState(): void;
    onTick(calcFailed: boolean, isSafeToCancel: boolean): PathingCommand | null;
    landingSpotIsBad(endPos: BetterBlockPos): void;
    /**
     * Starts working out how to fly to a landing spot. The path we have keeps being flown until that is known: a
     * behavior with no path yet does not steer, and a tick that does not steer flies wherever the camera points.
     */
    approachLandingSpot(spot: BetterBlockPos): void;
    abandonLandingApproach(): void;
    destroyBehaviorAsync(): void;
    priority(): number;
    displayName0(): string;
    repackChunks(): void;
    currentDestination(): BlockPos | null;
    getPath(): BetterBlockPos[];
    pathTo(destination: BlockPos): void;
    pathTo(destination: Goal | null): void;
    pathToBlockPos(destination: BlockPos): void;
    private pathTo0;
    private isSupportedPos;
    shouldLandForSafety(): boolean;
    isLoaded(): boolean;
    isSafeToCancel(): boolean;
    onWorldEvent(event: WorldEvent): void;
    onChunkEvent(event: ChunkEvent): void;
    onBlockChange(event: BlockChangeEvent): void;
    onReceivePacket(event: PacketEvent): void;
    onPostTick(event: TickEvent): void;
    get playerContext(): IPlayerContext$1;
    private logDirectColored;
    isInBounds(pos: BlockPos): boolean;
    isSafeBlockName(name: string): boolean;
    isSafeBlock(stateOrBlock: BlockPos | {
        name: string;
    }): boolean;
    private isSafeBlockState;
    isAtEdge(pos: BlockPos): boolean;
    /**
     * How far out from the middle of its column a descent has to have room, by how far below the aim point it has
     * sunk.
     */
    static descentRadius(depth: number): number;
    /**
     * Anything in the way down gets landed on instead of the block we picked, and then slid off of.
     */
    isDescentClear(pos: BlockPos, height: number): boolean;
    findSafeLandingSpot(start: BetterBlockPos): BetterBlockPos | null;
    /**
     * A spot we couldn't get to, or that we missed, is usually one of many in the same cave or on the same ledge.
     */
    isNearBadLandingSpot(aim: BetterBlockPos): boolean;
    isChunkLoaded(pos: BetterBlockPos): boolean;
    private getNpfContext;
    private destroyNpfContextAsync;
}
declare class LandingSearch {
    readonly center: BetterBlockPos;
    readonly aboveTerrain: boolean;
    readonly skyFloors: boolean;
    ring: number;
    index: number;
    ringLoaded: boolean;
    exhausted: boolean;
    columnHeight: number;
    chunk: ChunkSnapshot | null;
    lookedClosely: boolean;
    private readonly process;
    constructor(process: ElytraProcess, center: BetterBlockPos, aboveTerrain: boolean);
    isCompatible(aboveTerrain: boolean): boolean;
    advance(): BetterBlockPos | null;
    scanColumn(x: number, z: number): BetterBlockPos | null;
    /**
     * @param sky      whether there is only air above this block, which is one that is safe to stand on
     * @param airAbove how many blocks of air are right above it, as far as the top of the world
     */
    checkLandingSpot(x: number, y: number, z: number, sky: boolean, airAbove: number): BetterBlockPos | null;
}

declare class PathingCommandContext extends PathingCommand {
    readonly desiredCalcContext: CalculationContext;
    constructor(goal: Goal | null, commandType: PathingCommandType, context: CalculationContext);
}

declare class Selection implements ISelection {
    private readonly firstCorner;
    private readonly secondCorner;
    private readonly minPos;
    private readonly maxPos;
    private readonly sizeVec;
    private readonly aabbBox;
    constructor(pos1: BetterBlockPos, pos2: BetterBlockPos);
    pos1(): BetterBlockPos;
    pos2(): BetterBlockPos;
    min(): BetterBlockPos;
    max(): BetterBlockPos;
    size(): Vec3i;
    aabb(): AABB;
    hashCode(): number;
    toString(): string;
    /**
     * Since it might not be immediately obvious what this does, let me explain.
     *
     * Let's say you specify Direction.UP, this function returns if pos2 is the highest BlockPos.
     * If you specify Direction.DOWN, it returns if pos2 is the lowest BlockPos.
     */
    private isPos2;
    expand(direction: Direction, blocks: number): Selection;
    contract(direction: Direction, blocks: number): Selection;
    shift(direction: Direction, blocks: number): Selection;
    /**
     * Returns whether the given block position (or every block of the given selection) is within this selection,
     * inclusive of the min and max corners.
     */
    contains(pos: BlockPos): boolean;
    contains(x: number, y: number, z: number): boolean;
    contains(selection: ISelection): boolean;
    /**
     * Returns whether this selection shares at least one block with the other selection.
     */
    intersects(other: ISelection): boolean;
    /**
     * Returns whether the given position (or the whole of the given selection) lies within this selection.
     */
    withIn(pos: BlockPos): boolean;
    withIn(x: number, y: number, z: number): boolean;
    withIn(selection: ISelection): boolean;
    /**
     * Returns the given block position relative to this selection's min corner.
     */
    relativePos(pos: BlockPos): BetterBlockPos;
    private containsCoords;
    private containsBounds;
}

declare class DefaultCommands {
    private constructor();
    static createAll(baritone: IBaritoneCommandHost): ICommand[];
}

declare abstract class Command implements ICommand {
    protected readonly baritone: IBaritoneCommandHost;
    protected readonly ctx: IPlayerContext$1;
    protected readonly names: readonly string[];
    protected constructor(baritone: IBaritoneCommandHost, ...names: string[]);
    getNames(): readonly string[];
    hiddenFromHelp(): boolean;
    protected logDirect(message: string, color?: ChatFormatting): void;
    protected logNotification(message: string, error?: boolean): void;
    protected logNotificationDirect(message: string, error?: boolean): void;
    protected logDebug(message: string): void;
    abstract execute(label: string, args: IArgConsumer): void;
    abstract tabComplete(label: string, args: IArgConsumer): string[];
    abstract getShortDesc(): string;
    abstract getLongDesc(): string[];
}

declare const VERSION = "0.1.0";

type IPlayerContext = IPlayerContext$1;

export { BackfillProcess, Baritone, type BaritonePluginOptions, BetterBlockPos, BlockOptionalMeta, BlockOptionalMetaLookup, BlockPos, BlockState, Blocks, type BreakGuard, type BreakGuardBlockInfo, type BreakGuardWorld, BuilderCalculationContext, BuilderProcess, CachedChunk, CachedRegion, CachedWorld, Color, Command, CommandManager, CustomGoalProcess, DefaultCommands, ElytraProcess, ExploreProcess, FarmProcess, FollowProcess, GameEventHandler, GetToBlockProcess, type Goal, GoalAdjacent, GoalAxis, GoalBlock, GoalBreak, GoalBreakFromAbove, GoalComposite, GoalGetToBlock, GoalInverted, type GoalJSON, GoalNear, GoalPlace, GoalPlaceBlock, type GoalPlaceBlockOptions, GoalRunAway, GoalRunAwayNoGoal, GoalStrictDirection, GoalThreeBlocks, GoalTwoBlocks, GoalXZ, GoalXZMaintainY, GoalYLevel, type IBaritone, type IBuilderProcess, type IElytraProcess, type IExploreProcess, type IFarmProcess, type IFollowProcess, type IGameEventListener, type IGetToBlockProcess, type IMineProcess, type IPlayerContext, type ISchematic, InventoryBehavior, InventoryPauserProcess, JankyGoalComposite, type LogLevel, type LogRecord, type LoggerListener, type LoggerSink, LookBehavior, MineProcess, PathEvent, type PathFailureReason, type PathPreflightHandlers, type PathPreflightOutcome, type PathWorkerSearchLike, PathingBehavior, type PathingBehaviorOptions, PathingCommand, PathingCommandContext, PathingCommandType, Placement, type PreflightPathOptions, type PreflightPathResult, type PreflightWorkerLike, RemotePath, type ResolvedBaritonePluginOptions, SETTINGS_DEFAULT_NAME, type SchematicMirror, type SchematicRotation, Selection, SelectionManager, SelectionSchematic, Setting, type SettingOptions, type SettingType, Settings, SettingsUtil, TickEvent, TickType, VERSION, Vec3i, WaypointBehavior, type WorkerName, type WorldAwareGoal, WorldProvider, baritone, createBaritonePlugin, getBaritone, getGoalSettings, getRegisteredBreakGuard, goalFromJSON, goalIsInGoal, preflightPath, registerBreakGuard, registerGoalCodec, resolveWorkerEntry, setGoalSettings, withGoalSettings };
